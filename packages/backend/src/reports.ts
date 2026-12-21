import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import {
  amendReportSchema,
  confirmReportSchema,
  idSchema,
  moveReportSchema,
  prepareReportSchema,
  reportCalendarQuerySchema,
  reportListQuerySchema,
  reportSettingsInputSchema,
  reportVersionSchema,
  teamReportQuerySchema,
  updateReportSchema,
  type Actor,
  type AmendReportInput,
  type MoveReportInput,
  type ConfirmReportInput,
  type PrepareReportInput,
  type ReportCalendarCell,
  type ReportCalendarQuery,
  type ReportCalendarView,
  type ReportContent,
  type ReportContextView,
  type ReportDetailView,
  type ReportDraftView,
  type ReportKind,
  type ReportListItem,
  type ReportListQuery,
  type ReportListView,
  type ReportPerson,
  type ReportPolicyRules,
  type ReportReference,
  type ReportReferenceInput,
  type ReportRevisionView,
  type ReportSettingsInput,
  type ReportSettingsView,
  type ReportSubmissionStatus,
  type TeamReportRow,
  type TeamReportView,
  type ReportSections,
  type TeamReportQuery,
  type UpdateReportInput,
  type ManagementEventScanScheduler,
} from '@yfp/contracts';
import {
  auditEvents,
  people,
  reportFeishuChecks,
  reportRevisions,
  reportTeamPolicies,
  reports,
  roleGrants,
  teams,
  tenants,
  type Runtime,
} from '@yfp/database';
import { advanceAuthorizationVersion, hasOrganizationAdmin } from './grants.js';
import { DomainError } from './errors.js';
import { recordDomainEvent } from './domain-events.js';
import { moduleReadDatabase, tenantTransaction, readModuleAvailability, withTenantInvocation, type ModuleTransaction } from './tenant-transaction.js';
import { enqueueModuleJob } from './module-jobs.js';
import { WorkService } from './work.js';

type Transaction = ModuleTransaction;
type Executor = Runtime['db'] | Transaction;
type ReportRecord = typeof reports.$inferSelect;
type RevisionRecord = typeof reportRevisions.$inferSelect;
type PolicyRecord = typeof reportTeamPolicies.$inferSelect;
type PolicyWithManagers = PolicyRecord & { managerIds: string[] };
type PersonRecord = typeof people.$inferSelect;

export type ReportAuthorizationAction = 'query' | 'single' | 'write' | 'reference' | 'history';
export type ReportAuthorizationPolicyScope = {
  teamId: string;
  teamName: string;
  scopeVersion: number;
  effectiveFrom: string;
  label: string;
  status: 'current' | 'scheduled' | 'historical';
};
type Period = { start: string; end: string; timezone: string };
type DeadlineSchedule = { required: boolean; deadlineDate: string | null; deadlineTime: string | null; reminderMinutes: number | null };
type LegacyAudience = Array<{ personId: string; blockIds: string[] }>;
type ReportSourceReadContext = { work: WorkService; projectNames: Map<string, string> };
type RenderedReportContent = { content: ReportContent; sourceAvailable: boolean };
type LegacyBlock = {
  id?: string; projectId?: string | null; projectName?: string | null; sections?: Partial<ReportSections>;
  evidence?: unknown[]; sharing?: 'private' | 'project_managers' | 'recipients'; recipientIds?: string[];
};

export type ReportTeamPeriodMember = {
  id: string;
  name: string;
  active: boolean;
  required: boolean;
  status: Exclude<ReportSubmissionStatus, 'draft'>;
  reportId: string | null;
  revision: number | null;
  deadlineAt: string | null;
};

export type ReportTeamPeriodState = {
  tenantId: string;
  teamId: string;
  teamName: string;
  kind: ReportKind;
  /** Normalized anchor, always the inclusive period start. */
  date: string;
  periodStart: string;
  periodEnd: string;
  timezone: string;
  policyVersion: number | null;
  policy: { effectiveFrom: string; memberIds: string[]; managerIds: string[]; rules: ReportPolicyRules } | null;
  /** Current configuration for notification authorization, independent of historical eligibility. */
  currentPolicy: { effectiveFrom: string; memberIds: string[]; managerIds: string[]; rules: ReportPolicyRules } | null;
  rules: ReportPolicyRules | null;
  managerIds: string[];
  members: ReportTeamPeriodMember[];
  deadlineAt: string | null;
  reminderAt: string | null;
  dueAt: string | null;
  feishuReady: boolean;
};

const EMPTY_SECTIONS: ReportSections = { progress: '', outcomes: '', blockers: '', next: '', changes: '' };
const EMPTY_PROJECT_NAMES: ReadonlyMap<string, string> = new Map();
const DEFAULT_RULES: ReportPolicyRules = {
  workdays: [1, 2, 3, 4, 5], skipDates: [], extraDates: [],
  daily: { enabled: false, deadlineTime: '18:00', reminderMinutes: null },
  weekly: { enabled: false, deadlineTime: '18:00', reminderMinutes: null, weekday: 5 },
  monthly: { enabled: false, deadlineTime: '18:00', reminderMinutes: null, day: 'last_workday' },
  exemptions: [], notifyOnSubmit: false, managerDigest: false, feishuEnabled: false,
};

function dateParts(value: string): [number, number, number] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new DomainError(400, 'REPORT_DATE_INVALID', '报告日期格式无效');
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const instant = new Date(Date.UTC(year, month - 1, day));
  if (instant.getUTCFullYear() !== year || instant.getUTCMonth() !== month - 1 || instant.getUTCDate() !== day) {
    throw new DomainError(400, 'REPORT_DATE_INVALID', '报告日期无效');
  }
  return [year, month, day];
}

function addDays(value: string, days: number): string {
  const [year, month, day] = dateParts(value);
  const instant = new Date(Date.UTC(year, month - 1, day + days));
  return `${String(instant.getUTCFullYear()).padStart(4, '0')}-${String(instant.getUTCMonth() + 1).padStart(2, '0')}-${String(instant.getUTCDate()).padStart(2, '0')}`;
}

function firstOfMonth(value: string): string {
  const [year, month] = dateParts(value);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
}

function nextMonth(value: string): string {
  const [year, month] = dateParts(value);
  const instant = new Date(Date.UTC(year, month, 1));
  return `${String(instant.getUTCFullYear()).padStart(4, '0')}-${String(instant.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

function mondayOf(value: string): string {
  const [year, month, day] = dateParts(value);
  return addDays(value, -((new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7));
}

function isoWeekday(value: string): number {
  const [year, month, day] = dateParts(value);
  return ((new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7) + 1;
}

function localDate(timezone: string, value = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(value);
    const part = (type: string) => parts.find(item => item.type === type)?.value;
    const year = part('year'), month = part('month'), day = part('day');
    if (!year || !month || !day) throw new Error('missing date part');
    return `${year}-${month}-${day}`;
  } catch {
    throw new DomainError(409, 'TENANT_TIMEZONE_INVALID', '租户业务时区无效，不能计算报告周期');
  }
}

/** Converts a tenant wall-clock deadline to an ISO instant without relying on host timezone. */
function zonedInstant(date: string, clock: string, timezone: string): string {
  const [year, month, day] = dateParts(date);
  const [hour, minute] = clock.split(':').map(Number);
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  const offsetAt = (value: number): number => {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(value));
    const part = (type: string) => parts.find(item => item.type === type)?.value;
    const rendered = Date.UTC(Number(part('year')), Number(part('month')) - 1, Number(part('day')), Number(part('hour')), Number(part('minute')), Number(part('second')));
    return rendered - value;
  };
  try {
    let value = targetUtc - offsetAt(targetUtc);
    value = targetUtc - offsetAt(value);
    return new Date(value).toISOString();
  } catch {
    throw new DomainError(409, 'TENANT_TIMEZONE_INVALID', '租户业务时区无效，不能计算报告截止时间');
  }
}

function periodFor(kind: ReportKind, date: string, timezone: string): Period {
  dateParts(date);
  const start = kind === 'daily' ? date : kind === 'weekly' ? mondayOf(date) : firstOfMonth(date);
  return { start, end: kind === 'daily' ? addDays(start, 1) : kind === 'weekly' ? addDays(start, 7) : nextMonth(start), timezone };
}

const kindName: Record<ReportKind, string> = { daily: '日报', weekly: '周报', monthly: '月报' };

/** How a period is named in messages: `2026-12-21`, or `2026-12-15 至 2026-12-21` (its end is exclusive). */
function periodName(kind: ReportKind, period: Period): string {
  return kind === 'daily' ? period.start : `${period.start} 至 ${addDays(period.end, -1)}`;
}

function cloneContent(content: ReportContent): ReportContent {
  return {
    sections: { ...content.sections }, projectIds: [...content.projectIds],
    references: content.references.map(reference => ({ ...reference })), asOf: content.asOf, notes: [...content.notes],
  };
}

/** Confirmation binds the saved snapshot, not live source metadata. */
function contentHash(content: ReportContent): string {
  const canonical = {
    sections: content.sections,
    projectIds: [...content.projectIds].sort(),
    references: content.references.map(reference => ({
      id: reference.id, kind: reference.kind, title: reference.title, url: reference.url, issueId: reference.issueId,
      projectId: reference.projectId, sourceVersion: reference.sourceVersion, summary: reference.summary,
    })).sort((left, right) => left.id.localeCompare(right.id)),
    asOf: content.asOf,
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}



export class ReportService {
  private managementScanScheduler: ManagementEventScanScheduler | null = null;

  constructor(
    private readonly runtime: Runtime,
    private readonly work?: WorkService,
  ) {}

  setManagementScanScheduler(scheduler: ManagementEventScanScheduler): void {
    this.managementScanScheduler = scheduler;
  }

  withCommand<T>(actor: Actor, action: string, command: () => Promise<T>): Promise<T> {
    return withTenantInvocation(this.runtime, actor, 'reports', action, command);
  }

  async context(actor: Actor): Promise<ReportContextView> {
    const db = moduleReadDatabase(this.runtime);
    const availability = await readModuleAvailability(this.runtime, actor.tenantId, db);
    const enabled = availability.items.some(item => item.id === 'reports' && item.available);
    const workReferencesAvailable = Boolean(this.work && availability.items.some(item => item.id === 'work' && item.available));
    const feishuAvailable = availability.items.some(item => item.id === 'feishu' && item.available);
    const [timezone, , isAdmin, visibleProjects, teamRows] = await Promise.all([
      this.tenantTimezone(actor.tenantId, db),
      this.activePerson(actor, db),
      hasOrganizationAdmin(db, actor),
      workReferencesAvailable ? this.work!.listProjects(actor) : Promise.resolve([]),
      db.select().from(teams).where(eq(teams.tenantId, actor.tenantId)).orderBy(asc(teams.name), asc(teams.id)),
    ]);
    const today = localDate(timezone);
    const readable: Array<{ id: string; name: string; canRead: boolean; canConfigure: boolean }> = [];
    const viewers = new Map<string, ReportPerson>();
    for (const team of teamRows) {
      const policy = await this.policyAt(actor.tenantId, team.id, today, db);
      const canRead = Boolean(policy?.managerIds.includes(actor.personId));
      readable.push({ id: team.id, name: team.name, canRead, canConfigure: enabled && isAdmin });
      if (policy?.memberIds.includes(actor.personId)) {
        for (const manager of await this.peopleByIds(actor.tenantId, policy.managerIds, db)) {
          if (manager.active) viewers.set(manager.id, { id: manager.id, name: manager.name });
        }
      }
    }
    return {
      timezone,
      today,
      projects: visibleProjects.map(project => ({ id: project.id, name: project.name })),
      teams: readable,
      viewers: [...viewers.values()].sort(this.personCompare),
      canConfigure: enabled && isAdmin,
      enabled,
      workReferencesAvailable,
      feishuAvailable,
    };
  }

  async listMine(actor: Actor, input: Partial<ReportListQuery> = {}): Promise<ReportListView> {
    const parsed = reportListQuerySchema.parse(input);
    const db = moduleReadDatabase(this.runtime);
    await this.activePerson(actor, db);
    const timezone = await this.tenantTimezone(actor.tenantId, db);
    const predicates = [eq(reports.tenantId, actor.tenantId), eq(reports.authorId, actor.personId)];
    if (parsed.kind) predicates.push(eq(reports.kind, parsed.kind));
    if (parsed.date) {
      if (parsed.kind) predicates.push(eq(reports.periodStart, periodFor(parsed.kind, parsed.date, timezone).start));
      else predicates.push(sql`(${reports.periodStart} = ${parsed.date} or ${reports.periodStart} = ${mondayOf(parsed.date)} or ${reports.periodStart} = ${firstOfMonth(parsed.date)})`);
    }
    const rows = await db.select().from(reports).where(and(...predicates)).orderBy(desc(reports.updatedAt), desc(reports.id));
    const author = await this.personById(actor.tenantId, actor.personId, db);
    const selected = new Map<string, { content: ReportContent; revision: RevisionRecord | undefined }>();
    for (const report of rows) {
      if (!report.legacy) selected.set(report.id, await this.currentContent(report, db));
    }
    const sources = [...selected.values()].some(item => this.contentUsesWorkSources(item.content))
      ? await this.sourceReadContext(actor, db)
      : null;
    const projectNames = sources?.projectNames ?? EMPTY_PROJECT_NAMES;
    const items: ReportListItem[] = [];
    for (const report of rows) {
      if (report.legacy) {
        const revision = report.currentRevision ? await this.revisionByNumber(report, report.currentRevision, db) : undefined;
        const archive = revision?.legacyContent ?? revision?.content;
        const content = archive ? this.flattenLegacy(report, archive, this.legacyBlocks(archive, report.legacyProjectId)) : this.emptyContent();
        items.push(this.listItem(report, author, content, revision, false, projectNames));
        continue;
      }
      const current = selected.get(report.id);
      if (!current) throw new DomainError(409, 'REPORT_CONTENT_MISSING', '报告正文不可用，请刷新后重试');
      const content = await this.renderContentForActor(actor, current.content, sources);
      items.push(this.listItem(report, author, content.content, current.revision, Boolean(report.draft), projectNames));
    }
    const offset = (parsed.page - 1) * parsed.pageSize;
    return { items: items.slice(offset, offset + parsed.pageSize), total: items.length, asOf: new Date().toISOString() };
  }

  async prepareDraft(actor: Actor, input: PrepareReportInput): Promise<ReportDetailView> {
    const parsed = prepareReportSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'reports', 'reports.prepare-draft', async tx => {
      await this.activePerson(actor, tx);
      const timezone = await this.tenantTimezone(actor.tenantId, tx);
      const period = periodFor(parsed.kind, parsed.date, timezone);
      if (period.start > periodFor(parsed.kind, localDate(timezone), timezone).start) {
        throw new DomainError(400, 'REPORT_PERIOD_FUTURE', '不能准备未来周期的报告');
      }
      const [existing] = await tx.select().from(reports).where(and(
        eq(reports.tenantId, actor.tenantId), eq(reports.authorId, actor.personId), eq(reports.kind, parsed.kind),
        eq(reports.periodStart, period.start), eq(reports.legacy, false),
      )).for('update');
      if (existing) return this.detailForActor(actor, existing, tx);
      const draft: ReportContent = { sections: { ...EMPTY_SECTIONS }, projectIds: [], references: [], asOf: new Date().toISOString(), notes: [] };
      const [report] = await tx.insert(reports).values({
        tenantId: actor.tenantId, legacy: false, legacyProjectId: null, authorId: actor.personId,
        kind: parsed.kind, periodStart: period.start, periodEnd: period.end, timezone, status: 'draft', draft,
      }).onConflictDoNothing().returning();
      const created = report ?? (await tx.select().from(reports).where(and(
        eq(reports.tenantId, actor.tenantId), eq(reports.authorId, actor.personId), eq(reports.kind, parsed.kind),
        eq(reports.periodStart, period.start), eq(reports.legacy, false),
      )).limit(1))[0];
      if (!created) throw new DomainError(409, 'REPORT_PREPARE_CONFLICT', '报告已由并发请求创建，请刷新后重试');
      if (report) await this.audit(tx, actor, 'report.draft_prepared', report.id, { kind: report.kind, periodStart: report.periodStart });
      return this.detailForActor(actor, created, tx);
    });
  }

  async getReport(actor: Actor, id: string): Promise<ReportDetailView> {
    id = idSchema.parse(id);
    const report = await this.reportById(actor.tenantId, id, moduleReadDatabase(this.runtime));
    return this.detailForActor(actor, report, moduleReadDatabase(this.runtime));
  }

  async updateDraft(actor: Actor, id: string, input: UpdateReportInput): Promise<ReportDetailView> {
    const parsed = updateReportSchema.parse(input);
    id = idSchema.parse(id);
    const initial = await this.reportById(actor.tenantId, id, moduleReadDatabase(this.runtime));
    this.requireNewFormatOwner(actor, initial);
    const needsWork = this.contentUsesWorkSources(initial.draft)
      || parsed.projectIds.length > 0
      || parsed.references.some(reference => reference.kind === 'task');
    if (needsWork) this.requireWorkService();
    return tenantTransaction(this.runtime, actor, 'reports', 'reports.update-draft', async tx => {
      await this.activePerson(actor, tx);
      const report = await this.lockReport(actor.tenantId, id, tx);
      this.requireNewFormatOwner(actor, report);
      this.requireDraftVersion(report, parsed.version);
      if (this.contentUsesWorkSources(report.draft) && !needsWork) {
        throw new DomainError(409, 'REPORT_SOURCES_CHANGED', '草稿引用已变化，请刷新后重试');
      }
      if (this.contentUsesWorkSources(report.draft)) await this.validateStoredSources(actor, report.draft!, tx);
      const draft = await this.validateDraft(actor, parsed, tx);
      const updated = await this.updateDraftLocked(report, draft, tx);
      await this.audit(tx, actor, 'report.draft_updated', report.id, {
        version: parsed.version, projectCount: draft.projectIds.length, referenceCount: draft.references.length,
      });
      return this.detailForActor(actor, updated, tx);
    });
  }

  async refreshEvidence(actor: Actor, id: string, input: { version: number }): Promise<ReportDetailView> {
    const parsed = reportVersionSchema.parse(input);
    id = idSchema.parse(id);
    const initial = await this.reportById(actor.tenantId, id, moduleReadDatabase(this.runtime));
    this.requireNewFormatOwner(actor, initial);
    const needsWork = this.contentUsesWorkSources(initial.draft);
    if (needsWork) this.requireWorkService();
    return tenantTransaction(this.runtime, actor, 'reports', 'reports.refresh-evidence', async tx => {
      await this.activePerson(actor, tx);
      const report = await this.lockReport(actor.tenantId, id, tx);
      this.requireNewFormatOwner(actor, report);
      this.requireDraftVersion(report, parsed.version);
      const draft = report.draft!;
      if (this.contentUsesWorkSources(draft) && !needsWork) {
        throw new DomainError(409, 'REPORT_SOURCES_CHANGED', '草稿引用已变化，请刷新后重试');
      }
      const refreshed = await this.validateStoredSources(actor, draft, tx);
      const updated = await this.updateDraftLocked(report, { ...refreshed, asOf: new Date().toISOString() }, tx);
      await this.audit(tx, actor, 'report.references_refreshed', report.id, { version: parsed.version, referenceCount: refreshed.references.length });
      return this.detailForActor(actor, updated, tx);
    });
  }

  async confirmRevision(actor: Actor, id: string, input: ConfirmReportInput): Promise<ReportDetailView> {
    const parsed = confirmReportSchema.parse(input);
    id = idSchema.parse(id);
    const initial = await this.reportById(actor.tenantId, id, moduleReadDatabase(this.runtime));
    this.requireNewFormatOwner(actor, initial);
    const needsWork = this.contentUsesWorkSources(initial.draft);
    if (needsWork) this.requireWorkService();
    const confirmed = await tenantTransaction(this.runtime, actor, 'reports', 'reports.confirm-revision', async tx => {
      await this.activePerson(actor, tx);
      const report = await this.lockReport(actor.tenantId, id, tx);
      this.requireNewFormatOwner(actor, report);
      if (!report.draft || report.rowVersion !== parsed.version || contentHash(report.draft) !== parsed.contentHash) {
        throw new DomainError(409, 'REPORT_CONFIRMATION_STALE', '草稿已变化，请刷新后重新确认');
      }
      if (this.contentUsesWorkSources(report.draft) && !needsWork) {
        throw new DomainError(409, 'REPORT_SOURCES_CHANGED', '草稿引用已变化，请刷新后重新确认');
      }
      await this.authorizeStoredSources(actor, report.draft, tx);
      const content = report.draft;
      const revision = report.currentRevision + 1;
      const submittedAt = new Date().toISOString();
      const late = await this.isLate(actor.tenantId, actor.personId, report.kind, report.periodStart, submittedAt, tx);
      await tx.insert(reportRevisions).values({
        tenantId: actor.tenantId, reportId: report.id, revision, content, contentHash: parsed.contentHash,
        audience: [], confirmedBy: actor.personId, reason: report.draftReason, submittedAt, late,
      });
      const [updated] = await tx.update(reports).set({
        status: 'submitted', currentRevision: revision, draft: null, draftReason: null, withdrawalReason: null,
        withdrawnAt: null, rowVersion: report.rowVersion + 1, updatedAt: submittedAt,
      }).where(and(eq(reports.tenantId, actor.tenantId), eq(reports.id, report.id), eq(reports.rowVersion, report.rowVersion))).returning();
      if (!updated) throw new DomainError(409, 'REPORT_VERSION_CONFLICT', '报告已被其他操作修改，请刷新后重试');
      await this.audit(tx, actor, 'report.revision_confirmed', report.id, { revision, contentHash: parsed.contentHash, late });
      await recordDomainEvent(tx, {
        tenantId: actor.tenantId, type: 'reports.submitted', actorId: actor.personId, via: 'ui',
        subject: { owner: 'reports', type: 'report', id: report.id },
        payload: { revision, late, kind: report.kind, period: report.periodStart ?? null, projectIds: content.projectIds },
      });
      await enqueueModuleJob(this.runtime, tx, {
        key: 'report-submitted',
        authority: { tenantId: actor.tenantId, system: 'report-submitted' },
        source: { owner: 'reports', key: `report:${report.id}:revision:${revision}` },
        payload: { reportId: report.id, revision },
        dedupeKey: `report-submitted:${report.id}:${revision}`,
        participants: ['notifications'],
      });
      return { detail: await this.detailForActor(actor, updated, tx), projectIds: content.projectIds, revision };
    });
    await this.requestManagementScan(actor, confirmed.projectIds, `report:${id}:revision:${confirmed.revision}`);
    return confirmed.detail;
  }

  async startAmendment(actor: Actor, id: string, input: AmendReportInput): Promise<ReportDetailView> {
    const parsed = amendReportSchema.parse(input);
    id = idSchema.parse(id);
    const initial = await this.reportById(actor.tenantId, id, moduleReadDatabase(this.runtime));
    this.requireNewFormatOwner(actor, initial);
    const initialContent = await this.currentContent(initial, moduleReadDatabase(this.runtime));
    const needsWork = this.contentUsesWorkSources(initialContent.content);
    if (needsWork) this.requireWorkService();
    return tenantTransaction(this.runtime, actor, 'reports', 'reports.start-amendment', async tx => {
      await this.activePerson(actor, tx);
      const report = await this.lockReport(actor.tenantId, id, tx);
      this.requireNewFormatOwner(actor, report);
      if (!report.currentRevision || report.draft || !['submitted', 'withdrawn'].includes(report.status)) {
        throw new DomainError(409, 'REPORT_AMENDMENT_UNAVAILABLE', '当前报告不能创建修订草稿');
      }
      if (report.rowVersion !== parsed.version) throw new DomainError(409, 'REPORT_VERSION_CONFLICT', '报告已被其他操作修改，请刷新后重试');
      const revision = await this.revisionByNumber(report, report.currentRevision, tx);
      if (!revision) throw new DomainError(409, 'REPORT_REVISION_MISSING', '当前修订缺失，不能创建草稿');
      if (this.contentUsesWorkSources(revision.content) && !needsWork) {
        throw new DomainError(409, 'REPORT_SOURCES_CHANGED', '报告引用已变化，请刷新后重试');
      }
      const draft = await this.validateStoredSources(actor, revision.content, tx);
      const [updated] = await tx.update(reports).set({
        draft, draftReason: parsed.reason, rowVersion: report.rowVersion + 1, updatedAt: new Date().toISOString(),
      }).where(and(eq(reports.tenantId, actor.tenantId), eq(reports.id, id), eq(reports.rowVersion, report.rowVersion))).returning();
      if (!updated) throw new DomainError(409, 'REPORT_VERSION_CONFLICT', '报告已被其他操作修改，请刷新后重试');
      await this.audit(tx, actor, 'report.amendment_started', report.id, { version: parsed.version, fromRevision: report.currentRevision });
      return this.detailForActor(actor, updated, tx);
    });
  }

  async discardDraft(actor: Actor, id: string, input: { version: number }): Promise<{ deleted: boolean }> {
    const parsed = reportVersionSchema.parse(input);
    id = idSchema.parse(id);
    return tenantTransaction(this.runtime, actor, 'reports', 'reports.discard-draft', async tx => {
      await this.activePerson(actor, tx);
      const report = await this.lockReport(actor.tenantId, id, tx);
      this.requireNewFormatOwner(actor, report);
      this.requireDraftVersion(report, parsed.version);
      if (!report.currentRevision) {
        await tx.delete(reports).where(and(eq(reports.tenantId, actor.tenantId), eq(reports.id, id), eq(reports.rowVersion, report.rowVersion)));
        await this.audit(tx, actor, 'report.draft_discarded', id, { version: parsed.version, deleted: true });
        return { deleted: true };
      }
      const [updated] = await tx.update(reports).set({
        draft: null, draftReason: null, rowVersion: report.rowVersion + 1, updatedAt: new Date().toISOString(),
      }).where(and(eq(reports.tenantId, actor.tenantId), eq(reports.id, id), eq(reports.rowVersion, report.rowVersion))).returning();
      if (!updated) throw new DomainError(409, 'REPORT_VERSION_CONFLICT', '报告已被其他操作修改，请刷新后重试');
      await this.audit(tx, actor, 'report.draft_discarded', id, { version: parsed.version, deleted: false });
      return { deleted: false };
    });
  }

  async withdraw(actor: Actor, id: string, input: AmendReportInput): Promise<ReportDetailView> {
    const parsed = amendReportSchema.parse(input);
    id = idSchema.parse(id);
    return tenantTransaction(this.runtime, actor, 'reports', 'reports.withdraw', async tx => {
      await this.activePerson(actor, tx);
      const report = await this.lockReport(actor.tenantId, id, tx);
      if (report.authorId !== actor.personId) throw new DomainError(403, 'REPORT_OWNER_REQUIRED', '只有报告作者可以撤回报告');
      if (report.status !== 'submitted' || !report.currentRevision || report.draft) {
        throw new DomainError(409, 'REPORT_WITHDRAWAL_UNAVAILABLE', '当前报告不能撤回；请先处理修订草稿');
      }
      if (report.rowVersion !== parsed.version) throw new DomainError(409, 'REPORT_VERSION_CONFLICT', '报告已被其他操作修改，请刷新后重试');
      const now = new Date().toISOString();
      const [updated] = await tx.update(reports).set({
        status: 'withdrawn', withdrawalReason: parsed.reason, withdrawnAt: now, rowVersion: report.rowVersion + 1, updatedAt: now,
      }).where(and(eq(reports.tenantId, actor.tenantId), eq(reports.id, id), eq(reports.rowVersion, report.rowVersion))).returning();
      if (!updated) throw new DomainError(409, 'REPORT_VERSION_CONFLICT', '报告已被其他操作修改，请刷新后重试');
      await this.audit(tx, actor, 'report.withdrawn', id, { version: parsed.version, reasonLength: parsed.reason.length });
      return this.detailForActor(actor, updated, tx);
    });
  }

  /**
   * Fixes a report written under the wrong period. A report never submitted moves as it is.
   * A submitted one keeps its record: it is withdrawn (reason names the new period) and its
   * latest content (the pending draft, else the current revision) becomes a draft in the
   * target period, to be submitted there. Returns the report now in the target period.
   */
  async moveReport(actor: Actor, id: string, input: MoveReportInput): Promise<ReportDetailView> {
    const parsed = moveReportSchema.parse(input);
    id = idSchema.parse(id);
    const initial = await this.reportById(actor.tenantId, id, moduleReadDatabase(this.runtime));
    this.requireNewFormatOwner(actor, initial);
    const needsWork = this.contentUsesWorkSources((await this.currentContent(initial, moduleReadDatabase(this.runtime))).content);
    if (needsWork) this.requireWorkService();
    return tenantTransaction(this.runtime, actor, 'reports', 'reports.move', async tx => {
      await this.activePerson(actor, tx);
      const report = await this.lockReport(actor.tenantId, id, tx);
      this.requireNewFormatOwner(actor, report);
      if (report.rowVersion !== parsed.version) throw new DomainError(409, 'REPORT_VERSION_CONFLICT', '报告已被其他操作修改，请刷新后重试');
      const target = periodFor(report.kind, parsed.date, report.timezone);
      if (target.start === report.periodStart) throw new DomainError(400, 'REPORT_PERIOD_UNCHANGED', '报告已经在这个周期');
      if (target.start > periodFor(report.kind, localDate(report.timezone), report.timezone).start) {
        throw new DomainError(400, 'REPORT_PERIOD_FUTURE', '不能移到未来周期');
      }
      const [taken] = await tx.select({ id: reports.id }).from(reports).where(and(
        eq(reports.tenantId, actor.tenantId), eq(reports.authorId, actor.personId), eq(reports.kind, report.kind),
        eq(reports.periodStart, target.start), eq(reports.legacy, false),
      )).limit(1);
      if (taken) throw new DomainError(409, 'REPORT_PERIOD_TAKEN', `${periodName(report.kind, target)}已有你的${kindName[report.kind]}，请直接在那份报告里修改`);
      const now = new Date().toISOString();
      const from = { periodStart: report.periodStart, revision: report.currentRevision };
      if (!report.currentRevision) {
        const [moved] = await tx.update(reports).set({
          periodStart: target.start, periodEnd: target.end, rowVersion: report.rowVersion + 1, updatedAt: now,
        }).where(and(eq(reports.tenantId, actor.tenantId), eq(reports.id, id), eq(reports.rowVersion, report.rowVersion))).returning();
        if (!moved) throw new DomainError(409, 'REPORT_VERSION_CONFLICT', '报告已被其他操作修改，请刷新后重试');
        await this.audit(tx, actor, 'report.period_moved', id, { ...from, toPeriodStart: target.start });
        return this.detailForActor(actor, moved, tx);
      }
      const { content: source } = await this.currentContent(report, tx);
      if (this.contentUsesWorkSources(source) && !needsWork) throw new DomainError(409, 'REPORT_SOURCES_CHANGED', '报告引用已变化，请刷新后重试');
      const draft = { ...await this.validateStoredSources(actor, source, tx), asOf: now };
      const withdrawing = report.status === 'submitted';
      const [left] = await tx.update(reports).set({
        draft: null, draftReason: null, rowVersion: report.rowVersion + 1, updatedAt: now,
        ...withdrawing ? { status: 'withdrawn' as const, withdrawalReason: `填错周期，已移到 ${periodName(report.kind, target)}`, withdrawnAt: now } : {},
      }).where(and(eq(reports.tenantId, actor.tenantId), eq(reports.id, id), eq(reports.rowVersion, report.rowVersion))).returning();
      if (!left) throw new DomainError(409, 'REPORT_VERSION_CONFLICT', '报告已被其他操作修改，请刷新后重试');
      const [created] = await tx.insert(reports).values({
        tenantId: actor.tenantId, legacy: false, legacyProjectId: null, authorId: actor.personId,
        kind: report.kind, periodStart: target.start, periodEnd: target.end, timezone: report.timezone, status: 'draft', draft,
      }).onConflictDoNothing().returning();
      if (!created) throw new DomainError(409, 'REPORT_PERIOD_TAKEN', `${periodName(report.kind, target)}已有你的${kindName[report.kind]}，请刷新后重试`);
      if (withdrawing) await this.audit(tx, actor, 'report.withdrawn', id, { version: parsed.version, movedTo: created.id });
      await this.audit(tx, actor, 'report.period_moved', created.id, { ...from, fromReportId: id, toPeriodStart: target.start });
      return this.detailForActor(actor, created, tx);
    });
  }

  async listTeam(actor: Actor, input: TeamReportQuery): Promise<TeamReportView> {
    const parsed = teamReportQuerySchema.parse(input);
    const db = moduleReadDatabase(this.runtime);
    await this.requireTeamReader(actor, parsed.teamId, db);
    const state = await this.resolveTeamPeriod(actor.tenantId, parsed.teamId, parsed.kind, parsed.date, new Date(), db);
    const filteredMembers = state.members.filter(member =>
      (!parsed.personId || parsed.personId === member.id) && (!parsed.status || parsed.status === member.status),
    );
    const offset = (parsed.page - 1) * parsed.pageSize;
    const pageMembers = filteredMembers.slice(offset, offset + parsed.pageSize);
    let sourceContext: ReportSourceReadContext | null = null;
    let sourceContextRead = false;
    const rows: TeamReportRow[] = [];
    for (const member of pageMembers) {
      let report: (ReportListItem & { content: ReportRevisionView }) | null = null;
      if (member.reportId && member.revision) {
        const source = await this.reportById(actor.tenantId, member.reportId, db);
        const revision = await this.revisionByNumber(source, member.revision, db);
        const author = await this.personById(actor.tenantId, member.id, db);
        if (revision) {
          if (this.contentUsesWorkSources(revision.content) && !sourceContextRead) {
            sourceContext = await this.sourceReadContext(actor, db);
            sourceContextRead = true;
          }
          const content = await this.renderContentForActor(actor, revision.content, sourceContext);
          const item = this.listItem(source, author, content.content, revision, false, sourceContext?.projectNames ?? EMPTY_PROJECT_NAMES);
          report = {
            ...item,
            rowVersion: revision.revision,
            updatedAt: revision.submittedAt,
            content: this.revisionView(revision, content.content, false),
          };
        }
      }
      rows.push({
        person: { id: member.id, name: member.name }, required: member.required, status: member.status,
        deadlineAt: member.deadlineAt, report,
      });
    }
    const counts = this.periodCounts(state.members);
    return {
      kind: state.kind, periodStart: state.periodStart, periodEnd: state.periodEnd, timezone: state.timezone,
      teamId: state.teamId, teamName: state.teamName, rows, total: filteredMembers.length,
      ...counts, asOf: new Date().toISOString(), policyVersion: state.policyVersion,
    };
  }

  async calendar(actor: Actor, input: ReportCalendarQuery): Promise<ReportCalendarView> {
    const parsed = reportCalendarQuerySchema.parse(input);
    const db = moduleReadDatabase(this.runtime);
    const timezone = await this.tenantTimezone(actor.tenantId, db);
    await this.activePerson(actor, db);
    if (parsed.view === 'team') await this.requireTeamReader(actor, parsed.teamId!, db);
    const periods = this.calendarPeriods(parsed.kind, parsed.date, timezone);
    const cells: ReportCalendarCell[] = [];
    if (parsed.view === 'team') {
      for (const period of periods) {
        const state = await this.resolveTeamPeriod(actor.tenantId, parsed.teamId!, parsed.kind, period.start, new Date(), db);
        const counts = this.periodCounts(state.members);
        cells.push({
          kind: state.kind, periodStart: state.periodStart, periodEnd: state.periodEnd, timezone: state.timezone,
          status: this.aggregateStatus(state.members), reportId: null, deadlineAt: state.deadlineAt, ...counts,
        });
      }
    } else {
      const teamRows = await db.select({ id: teams.id }).from(teams).where(eq(teams.tenantId, actor.tenantId));
      for (const period of periods) {
        const states = await Promise.all(teamRows.map(team => this.resolveTeamPeriod(actor.tenantId, team.id, parsed.kind, period.start, new Date(), db)));
        const memberships = states.map(state => state.members.find(member => member.id === actor.personId)).filter((member): member is ReportTeamPeriodMember => Boolean(member));
        const [own] = await db.select().from(reports).where(and(
          eq(reports.tenantId, actor.tenantId), eq(reports.authorId, actor.personId), eq(reports.kind, parsed.kind),
          eq(reports.periodStart, period.start), eq(reports.legacy, false),
        ));
        const submitted = memberships.find(member => member.status === 'submitted');
        const required = memberships.some(member => member.required);
        const deadlineAt = memberships.filter(member => member.deadlineAt).map(member => member.deadlineAt!).sort()[0] ?? null;
        const status: ReportSubmissionStatus = own?.draft ? 'draft'
          : submitted ? 'submitted'
            : !required ? 'not_required'
              : memberships.some(member => member.status === 'overdue') ? 'overdue' : 'pending';
        cells.push({
          kind: parsed.kind, periodStart: period.start, periodEnd: period.end, timezone, status,
          reportId: own?.id ?? null, required: required ? 1 : 0, submitted: submitted ? 1 : 0,
          pending: required && status === 'pending' ? 1 : 0, overdue: required && status === 'overdue' ? 1 : 0, deadlineAt,
        });
      }
    }
    return { view: parsed.view, kind: parsed.kind, cells, asOf: new Date().toISOString() };
  }

  async getSettings(actor: Actor, teamId: string): Promise<ReportSettingsView> {
    teamId = idSchema.parse(teamId);
    const db = moduleReadDatabase(this.runtime);
    const [timezone, , isAdmin, availability] = await Promise.all([
      this.tenantTimezone(actor.tenantId, db),
      this.activePerson(actor, db),
      hasOrganizationAdmin(db, actor),
      readModuleAvailability(this.runtime, actor.tenantId, db),
    ]);
    const team = await this.teamById(actor.tenantId, teamId, db);
    const activePolicy = await this.policyAt(actor.tenantId, teamId, localDate(timezone), db);
    if (!isAdmin && !activePolicy?.managerIds.includes(actor.personId)) {
      throw new DomainError(403, 'REPORT_READER_REQUIRED', '只有当前配置的报告管理员可以查看团队报告设置');
    }
    const [check, policies] = await Promise.all([
      this.feishuCheck(actor.tenantId, teamId, db),
      db.select().from(reportTeamPolicies).where(and(
        eq(reportTeamPolicies.tenantId, actor.tenantId), eq(reportTeamPolicies.teamId, teamId),
      )).orderBy(desc(reportTeamPolicies.version)).limit(1),
    ]);
    const current = policies[0] ? (await this.withManagers(actor.tenantId, [policies[0]], db))[0] : null;
    const members = current ? await this.peopleByIds(actor.tenantId, current.memberIds, db) : [];
    const managers = current ? await this.peopleByIds(actor.tenantId, current.managerIds, db) : [];
    return {
      teamId, teamName: team.name, version: current?.version ?? 0, effectiveFrom: current?.effectiveFrom ?? localDate(timezone),
      members: members.map(this.personView), managers: managers.map(this.personView), rules: current ? current.rules : { ...DEFAULT_RULES },
      canEdit: isAdmin && availability.items.some(item => item.id === 'reports' && item.available),
      feishuReady: Boolean(check), feishuTestedAt: check?.testedAt ?? null,
    };
  }

  async saveSettings(actor: Actor, teamId: string, input: ReportSettingsInput): Promise<ReportSettingsView> {
    teamId = idSchema.parse(teamId);
    const parsed = reportSettingsInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'reports', 'reports.save-settings', async tx => {
      const [timezone, admin, team] = await Promise.all([
        this.tenantTimezone(actor.tenantId, tx), this.activeAdmin(actor, tx), this.lockTeam(actor.tenantId, teamId, tx),
      ]);
      const today = localDate(timezone);
      if (parsed.effectiveFrom < today) throw new DomainError(409, 'REPORT_POLICY_RETROACTIVE', '报告策略生效日期不能早于今天');
      this.requireDistinct(parsed.memberIds, 'REPORT_ROSTER_DUPLICATE', '报告成员不能重复');
      this.requireDistinct(parsed.managerIds, 'REPORT_MANAGER_DUPLICATE', '报告管理员不能重复');
      await this.requireActivePeople(actor.tenantId, [...new Set([...parsed.memberIds, ...parsed.managerIds])], tx);
      const existing = await tx.select().from(reportTeamPolicies).where(and(
        eq(reportTeamPolicies.tenantId, actor.tenantId), eq(reportTeamPolicies.teamId, teamId),
      )).orderBy(desc(reportTeamPolicies.version));
      const latest = existing[0];
      if ((latest?.version ?? 0) !== parsed.version) throw new DomainError(409, 'REPORT_POLICY_VERSION_CONFLICT', '团队报告设置已被其他操作更新，请刷新后重试');
      // A version that has not taken effect yet can be superseded by a newer one for the same date; once in effect it is fixed.
      if (parsed.effectiveFrom <= today && existing.some(policy => policy.effectiveFrom === parsed.effectiveFrom)) {
        throw new DomainError(409, 'REPORT_POLICY_EFFECTIVE_CONFLICT', '该生效日期的报告策略已生效，请选择之后的日期');
      }
      const test = await this.feishuCheck(actor.tenantId, teamId, tx);
      if (parsed.rules.feishuEnabled && !test) throw new DomainError(409, 'REPORT_FEISHU_TEST_REQUIRED', '启用飞书通知前必须完成并确认测试发送');
      const [created] = await tx.insert(reportTeamPolicies).values({
        tenantId: actor.tenantId, teamId, version: (latest?.version ?? 0) + 1, effectiveFrom: parsed.effectiveFrom,
        memberIds: parsed.memberIds, rules: parsed.rules, createdBy: admin.id,
      }).returning();
      if (!created) throw new DomainError(409, 'REPORT_POLICY_CREATE_CONFLICT', '团队报告策略未能创建，请刷新后重试');
      if (parsed.managerIds.length) {
        await tx.insert(roleGrants).values(parsed.managerIds.map(personId => ({
          tenantId: actor.tenantId,
          personId,
          roleKey: 'reports.team-manager',
          resourceType: 'reports.team-policy',
          resourceId: teamId,
          scopeVersion: created.version,
          includeDescendants: false,
          validUntil: null,
        })));
      }
      await advanceAuthorizationVersion(tx, actor.tenantId);
      await this.audit(tx, actor, 'report.policy_saved', team.id, { version: created.version, effectiveFrom: created.effectiveFrom });
      const createdPolicy = (await this.withManagers(actor.tenantId, [created], tx))[0];
      if (!createdPolicy) throw new DomainError(409, 'REPORT_POLICY_MISSING', '团队报告策略已不可用，请刷新后重试');
      const members = await this.peopleByIds(actor.tenantId, createdPolicy.memberIds, tx);
      const managers = await this.peopleByIds(actor.tenantId, createdPolicy.managerIds, tx);
      return {
        teamId, teamName: team.name, version: createdPolicy.version, effectiveFrom: createdPolicy.effectiveFrom,
        members: members.map(this.personView), managers: managers.map(this.personView), rules: createdPolicy.rules,
        canEdit: true, feishuReady: Boolean(test), feishuTestedAt: test?.testedAt ?? null,
      };
    }, { authorization: 'write' });
  }

  /** The teams whose reports the person may read today: those whose current report policy lists them as a manager. */
  async readableTeams(actor: Actor, db: Executor = moduleReadDatabase(this.runtime)): Promise<Array<{ id: string; name: string }>> {
    const [timezone] = await Promise.all([this.tenantTimezone(actor.tenantId, db), this.activePerson(actor, db)]);
    const today = localDate(timezone);
    const teamRows = await db.select().from(teams).where(eq(teams.tenantId, actor.tenantId)).orderBy(asc(teams.name), asc(teams.id));
    const readable: Array<{ id: string; name: string }> = [];
    for (const team of teamRows) {
      const policy = await this.policyAt(actor.tenantId, team.id, today, db);
      if (policy?.managerIds.includes(actor.personId)) readable.push({ id: team.id, name: team.name });
    }
    return readable;
  }

  async requireTeamReader(actor: Actor, teamId: string, db: Executor = moduleReadDatabase(this.runtime)): Promise<void> {
    teamId = idSchema.parse(teamId);
    const timezone = await this.tenantTimezone(actor.tenantId, db);
    await this.activePerson(actor, db);
    await this.teamById(actor.tenantId, teamId, db);
    const policy = await this.policyAt(actor.tenantId, teamId, localDate(timezone), db);
    if (!policy?.managerIds.includes(actor.personId)) {
      throw new DomainError(403, 'REPORT_READER_REQUIRED', '只有当前配置的报告管理员可以查看团队报告');
    }
  }

  async listAuthorizationPolicies(tenantId: string): Promise<ReportAuthorizationPolicyScope[]> {
    const [timezone, rows] = await Promise.all([
      this.tenantTimezone(tenantId, moduleReadDatabase(this.runtime)),
      moduleReadDatabase(this.runtime).select({ policy: reportTeamPolicies, teamName: teams.name }).from(reportTeamPolicies).innerJoin(teams, and(
        eq(teams.tenantId, reportTeamPolicies.tenantId),
        eq(teams.id, reportTeamPolicies.teamId),
      )).where(eq(reportTeamPolicies.tenantId, tenantId))
        .orderBy(asc(teams.name), asc(teams.id), asc(reportTeamPolicies.effectiveFrom), asc(reportTeamPolicies.version)),
    ]);
    const today = localDate(timezone);
    const currentByTeam = new Map<string, number>();
    const winnerByDate = new Map<string, number>();
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const policy = rows[index]!.policy;
      if (policy.effectiveFrom <= today && !currentByTeam.has(policy.teamId)) currentByTeam.set(policy.teamId, policy.version);
      const dateKey = `${policy.teamId}:${policy.effectiveFrom}`;
      if (!winnerByDate.has(dateKey)) winnerByDate.set(dateKey, policy.version);
    }
    return rows.map(({ policy, teamName }) => ({
      teamId: policy.teamId,
      teamName,
      scopeVersion: policy.version,
      effectiveFrom: policy.effectiveFrom,
      label: `${teamName} · ${policy.effectiveFrom}`,
      status: winnerByDate.get(`${policy.teamId}:${policy.effectiveFrom}`) !== policy.version ? 'historical'
        : policy.effectiveFrom > today ? 'scheduled'
          : currentByTeam.get(policy.teamId) === policy.version ? 'current' : 'historical',
    }));
  }

  async authorizationPolicyReference(tenantId: string, teamId: string, scopeVersion: number): Promise<ReportAuthorizationPolicyScope | null> {
    const [timezone, row] = await Promise.all([
      this.tenantTimezone(tenantId, moduleReadDatabase(this.runtime)),
      moduleReadDatabase(this.runtime).select({ policy: reportTeamPolicies, teamName: teams.name }).from(reportTeamPolicies).innerJoin(teams, and(
        eq(teams.tenantId, reportTeamPolicies.tenantId),
        eq(teams.id, reportTeamPolicies.teamId),
      )).where(and(
        eq(reportTeamPolicies.tenantId, tenantId),
        eq(reportTeamPolicies.teamId, teamId),
        eq(reportTeamPolicies.version, scopeVersion),
      )).limit(1),
    ]);
    const match = row[0];
    if (!match) return null;
    const today = localDate(timezone);
    const [[current], [winner]] = await Promise.all([
      moduleReadDatabase(this.runtime).select({ version: reportTeamPolicies.version }).from(reportTeamPolicies).where(and(
        eq(reportTeamPolicies.tenantId, tenantId),
        eq(reportTeamPolicies.teamId, teamId),
        lte(reportTeamPolicies.effectiveFrom, today),
      )).orderBy(desc(reportTeamPolicies.effectiveFrom), desc(reportTeamPolicies.version)).limit(1),
      moduleReadDatabase(this.runtime).select({ version: reportTeamPolicies.version }).from(reportTeamPolicies).where(and(
        eq(reportTeamPolicies.tenantId, tenantId),
        eq(reportTeamPolicies.teamId, teamId),
        eq(reportTeamPolicies.effectiveFrom, match.policy.effectiveFrom),
      )).orderBy(desc(reportTeamPolicies.version)).limit(1),
    ]);
    const superseded = winner?.version !== match.policy.version;
    return {
      teamId: match.policy.teamId,
      teamName: match.teamName,
      scopeVersion: match.policy.version,
      effectiveFrom: match.policy.effectiveFrom,
      label: `${match.teamName} · ${match.policy.effectiveFrom}`,
      status: superseded ? 'historical'
        : match.policy.effectiveFrom > today ? 'scheduled'
          : current?.version === match.policy.version ? 'current' : 'historical',
    };
  }

  async authorizePolicyAction(actor: Actor, teamId: string, scopeVersion: number, action: ReportAuthorizationAction): Promise<void> {
    teamId = idSchema.parse(teamId);
    if (!['query', 'single', 'write', 'reference', 'history'].includes(action)) {
      throw new DomainError(403, 'REPORT_POLICY_ACTION_DENIED', '报告策略操作不受支持');
    }
    const scope = await this.authorizationPolicyReference(actor.tenantId, teamId, scopeVersion);
    if (!scope) throw new DomainError(404, 'REPORT_POLICY_NOT_FOUND', '报告策略不存在');
    if (action === 'write') {
      if (!await hasOrganizationAdmin(moduleReadDatabase(this.runtime), actor)) {
        throw new DomainError(403, 'ADMIN_REQUIRED', '只有在职组织管理员可以修改报告设置');
      }
      return;
    }
    await this.activePerson(actor, moduleReadDatabase(this.runtime));
    const timezone = await this.tenantTimezone(actor.tenantId, moduleReadDatabase(this.runtime));
    const policy = await this.policyAt(actor.tenantId, teamId, localDate(timezone), moduleReadDatabase(this.runtime));
    if (policy?.version !== scopeVersion || !policy.managerIds.includes(actor.personId)) {
      throw new DomainError(403, 'REPORT_READER_REQUIRED', '只有当前配置的报告管理员可以访问团队报告');
    }
  }

  async authorizeReportResource(
    actor: Actor,
    reportId: string,
    teamId: string | null | undefined,
    scopeVersion: number,
    action: ReportAuthorizationAction,
  ): Promise<ReportDetailView> {
    reportId = idSchema.parse(reportId);
    const report = await this.reportById(actor.tenantId, reportId, moduleReadDatabase(this.runtime));
    if (scopeVersion === 0 && (teamId === null || teamId === undefined)) {
      if (!['single', 'write', 'history'].includes(action)) {
        throw new DomainError(403, 'REPORT_PERSONAL_ACTION_DENIED', '个人报告上下文不支持该操作');
      }
      // Legacy reports use their archived sharing rules and current source access,
      // not a new team-policy grant. getReport remains the authority for both.
      if (!report.legacy && report.authorId !== actor.personId) {
        throw new DomainError(403, 'REPORT_OWNER_REQUIRED', '个人报告上下文仅限报告作者');
      }
      const detail = await this.getReport(actor, reportId);
      if (action === 'write' && !detail.canEdit) throw new DomainError(403, 'REPORT_OWNER_REQUIRED', '个人报告不可编辑');
      return detail;
    }
    if (scopeVersion <= 0 || !teamId) {
      throw new DomainError(403, 'REPORT_POLICY_SCOPE_DENIED', '团队报告策略范围无效');
    }
    if (action === 'write') {
      throw new DomainError(403, 'REPORT_OWNER_REQUIRED', '团队报告策略不能授予他人报告编辑权限');
    }
    teamId = idSchema.parse(teamId);
    if (report.legacy || report.status !== 'submitted' || !report.currentRevision) {
      throw new DomainError(403, 'REPORT_READ_DENIED', '该报告不能通过团队报告策略访问');
    }
    await this.authorizePolicyAction(actor, teamId, scopeVersion, action);
    const timezone = await this.tenantTimezone(actor.tenantId, moduleReadDatabase(this.runtime));
    const today = localDate(timezone);
    const currentPolicy = await this.policyAt(actor.tenantId, teamId, today, moduleReadDatabase(this.runtime));
    const rosterDate = report.periodEnd <= today ? addDays(report.periodEnd, -1) : today;
    const rosterPolicy = currentPolicy?.memberIds.includes(report.authorId)
      ? currentPolicy
      : await this.policyAt(actor.tenantId, teamId, rosterDate, moduleReadDatabase(this.runtime));
    if (!rosterPolicy?.memberIds.includes(report.authorId)) {
      throw new DomainError(403, 'REPORT_READ_DENIED', '报告作者不在该团队报告策略的适用花名册中');
    }
    return this.getReport(actor, reportId);
  }

  async requireFeishuTestAdministrator(actor: Actor, teamId: string, tx: ModuleTransaction): Promise<void> {
    teamId = idSchema.parse(teamId);
    await this.activeAdmin(actor, tx);
    await this.teamById(actor.tenantId, teamId, tx);
  }

  async recordFeishuTest(actor: Actor, teamId: string): Promise<void> {
    teamId = idSchema.parse(teamId);
    await tenantTransaction(this.runtime, actor, 'reports', 'reports.record-feishu-test', async tx => {
      await this.requireFeishuTestAdministrator(actor, teamId, tx);
      await tx.insert(reportFeishuChecks).values({ tenantId: actor.tenantId, teamId, testedBy: actor.personId })
        .onConflictDoUpdate({ target: [reportFeishuChecks.tenantId, reportFeishuChecks.teamId], set: { testedBy: actor.personId, testedAt: new Date().toISOString() } });
      await this.audit(tx, actor, 'report.feishu_test_accepted', teamId, {});
    });
  }

  /** Shared scheduler/calendar resolver. It deliberately never authorizes a caller. */
  async resolveTeamPeriod(
    tenantId: string,
    teamId: string,
    kind: ReportKind,
    date: string,
    now = new Date(),
    db: Executor = moduleReadDatabase(this.runtime),
  ): Promise<ReportTeamPeriodState> {
    teamId = idSchema.parse(teamId);
    const timezone = await this.tenantTimezone(tenantId, db);
    const team = await this.teamById(tenantId, teamId, db);
    const period = periodFor(kind, date, timezone);
    const schedule = await this.scheduleForPeriod(tenantId, teamId, kind, period, now, db);
    const policy = schedule.policy;
    const [check, memberPeople, currentPolicy] = await Promise.all([
      this.feishuCheck(tenantId, teamId, db),
      policy ? this.peopleByIds(tenantId, policy.memberIds, db) : Promise.resolve([]),
      this.policyAt(tenantId, teamId, localDate(timezone, now), db),
    ]);
    const peopleById = new Map(memberPeople.map(person => [person.id, person]));
    const memberIds = policy?.memberIds ?? [];
    const matchingReports = memberIds.length ? await db.select().from(reports).where(and(
      eq(reports.tenantId, tenantId), inArray(reports.authorId, memberIds), eq(reports.kind, kind),
      eq(reports.periodStart, period.start), eq(reports.legacy, false), eq(reports.status, 'submitted'),
    )) : [];
    const submitted = new Map(matchingReports.map(report => [report.authorId, report]));
    const members: ReportTeamPeriodMember[] = memberIds.map(memberId => {
      const person = peopleById.get(memberId);
      const required = Boolean(policy && schedule.required && !this.isExempt(policy.rules, memberId, period));
      const report = submitted.get(memberId);
      const status: Exclude<ReportSubmissionStatus, 'draft'> = report ? 'submitted'
        : !required ? 'not_required'
          : schedule.deadlineAt && Date.parse(now.toISOString()) >= Date.parse(schedule.deadlineAt) ? 'overdue' : 'pending';
      return {
        id: memberId, name: person?.name ?? '已删除成员', active: person?.active ?? false, required, status,
        reportId: report?.id ?? null, revision: report?.currentRevision ?? null, deadlineAt: required ? schedule.deadlineAt : null,
      };
    }).sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
    return {
      tenantId, teamId, teamName: team.name, kind, date: period.start, periodStart: period.start, periodEnd: period.end, timezone,
      policyVersion: policy?.version ?? null,
      policy: policy ? { effectiveFrom: policy.effectiveFrom, memberIds: [...policy.memberIds], managerIds: [...policy.managerIds], rules: policy.rules } : null,
      currentPolicy: currentPolicy ? { effectiveFrom: currentPolicy.effectiveFrom, memberIds: [...currentPolicy.memberIds], managerIds: [...currentPolicy.managerIds], rules: currentPolicy.rules } : null,
      rules: policy?.rules ?? null, managerIds: policy ? [...policy.managerIds] : [], members,
      deadlineAt: schedule.deadlineAt, reminderAt: schedule.reminderAt, dueAt: schedule.deadlineAt, feishuReady: Boolean(check),
    };
  }

  private async detailForActor(actor: Actor, report: ReportRecord, db: Executor): Promise<ReportDetailView> {
    const author = await this.personById(actor.tenantId, report.authorId, db);
    const isAuthor = report.authorId === actor.personId;
    if (isAuthor && !author.active) throw new DomainError(403, 'ACTOR_INACTIVE', '停用人员不能使用报告功能');
    if (!isAuthor) await this.activePerson(actor, db);
    if (report.legacy) return this.legacyDetailForActor(actor, report, author, db);
    if (!isAuthor) {
      if (report.status !== 'submitted' || !report.currentRevision || !await this.canReadNewReport(actor, report, db)) {
        throw new DomainError(403, 'REPORT_READ_DENIED', '您未获配置为该报告作者的报告阅读人');
      }
    }
    const revisions = await db.select().from(reportRevisions).where(and(
      eq(reportRevisions.tenantId, report.tenantId), eq(reportRevisions.reportId, report.id),
    )).orderBy(asc(reportRevisions.revision));
    const selected = isAuthor
      ? await this.currentContent(report, db)
      : { revision: revisions.at(-1), content: revisions.at(-1)?.content ?? this.emptyContent() };
    const sources = [selected.content, ...revisions.map(revision => revision.content)].some(content => this.contentUsesWorkSources(content))
      ? await this.sourceReadContext(actor, db)
      : null;
    const selectedContent = await this.renderContentForActor(actor, selected.content, sources);
    const availability = await readModuleAvailability(this.runtime, actor.tenantId, db);
    const enabled = availability.items.some(item => item.id === 'reports' && item.available);
    const canEdit = isAuthor && enabled && selectedContent.sourceAvailable;
    const item = this.listItem(
      report,
      author,
      selectedContent.content,
      selected.revision,
      isAuthor && Boolean(report.draft),
      sources?.projectNames ?? EMPTY_PROJECT_NAMES,
    );
    const renderedItem = !isAuthor && selected.revision
      ? { ...item, rowVersion: selected.revision.revision, updatedAt: selected.revision.submittedAt }
      : item;
    const viewers = await this.viewersForAuthor(report, db);
    const renderedRevisions = await Promise.all(revisions.map(async revision => {
      const content = await this.renderContentForActor(actor, revision.content, sources);
      return this.revisionView(revision, content.content, isAuthor);
    }));
    return {
      ...renderedItem,
      draft: isAuthor && report.draft ? this.draftView(selectedContent.content, report.draftReason) : null,
      revisions: renderedRevisions,
      canEdit,
      withdrawalReason: isAuthor ? report.withdrawalReason : null,
      candidates: canEdit && report.draft ? selectedContent.content.references.map(reference => ({ ...reference })) : [],
      viewers,
    };
  }

  private async legacyDetailForActor(actor: Actor, report: ReportRecord, author: PersonRecord, db: Executor): Promise<ReportDetailView> {
    const revisions = await db.select().from(reportRevisions).where(and(
      eq(reportRevisions.tenantId, report.tenantId), eq(reportRevisions.reportId, report.id),
    )).orderBy(asc(reportRevisions.revision));
    const isAuthor = report.authorId === actor.personId;
    if (!isAuthor && report.status !== 'submitted') {
      throw new DomainError(403, 'REPORT_READ_DENIED', '已撤回的历史报告仅作者可继续查看');
    }
    const visible = [] as Array<{ revision: RevisionRecord; content: ReportContent }>;
    for (const revision of revisions) {
      const archive = revision.legacyContent ?? revision.content;
      const legacyBlocks = this.legacyBlocks(archive, report.legacyProjectId);
      const allowed = isAuthor ? legacyBlocks : await this.visibleLegacyBlocks(actor, report, revision.audience as LegacyAudience, legacyBlocks, db);
      if (isAuthor || allowed.length) visible.push({ revision, content: this.flattenLegacy(report, archive, allowed) });
    }
    if (!isAuthor && !visible.length) throw new DomainError(403, 'REPORT_READ_DENIED', '您没有历史报告的既有阅读权限');
    const sources = visible.some(({ content }) => this.contentUsesWorkSources(content))
      ? await this.sourceReadContext(actor, db)
      : null;
    const latest = visible.at(-1);
    const latestContent = latest
      ? await this.renderContentForActor(actor, latest.content, sources)
      : { content: this.emptyContent(), sourceAvailable: true };
    const item = this.listItem(report, author, latestContent.content, latest?.revision, false, sources?.projectNames ?? EMPTY_PROJECT_NAMES);
    const renderedRevisions = await Promise.all(visible.map(async ({ revision, content }) => {
      const rendered = await this.renderContentForActor(actor, content, sources);
      return { ...this.revisionView(revision, rendered.content, isAuthor), contentHash: revision.legacyContentHash ?? revision.contentHash };
    }));
    return {
      ...item,
      draft: null,
      revisions: renderedRevisions,
      canEdit: false, withdrawalReason: isAuthor ? report.withdrawalReason : null, candidates: [], viewers: [],
    };
  }

  private async validateDraft(actor: Actor, input: UpdateReportInput, tx: Transaction): Promise<ReportContent> {
    this.requireDistinct(input.projectIds, 'REPORT_PROJECT_DUPLICATE', '项目标签不能重复');
    for (const projectId of input.projectIds) await this.requireProjectAccess(actor, projectId, tx);
    const references = await this.resolveReferences(actor, input.references);
    return { sections: { ...input.sections }, projectIds: [...input.projectIds], references, asOf: new Date().toISOString(), notes: [] };
  }

  private async authorizeStoredSources(actor: Actor, content: ReportContent, tx: Transaction): Promise<void> {
    for (const projectId of content.projectIds) await this.requireProjectAccess(actor, projectId, tx);
    for (const reference of content.references) {
      if (reference.kind === 'task') await this.requireWorkService().getIssue(actor, reference.issueId!);
    }
  }

  private async validateStoredSources(actor: Actor, content: ReportContent, tx: Transaction): Promise<ReportContent> {
    this.requireDistinct(content.projectIds, 'REPORT_PROJECT_DUPLICATE', '项目标签不能重复');
    for (const projectId of content.projectIds) await this.requireProjectAccess(actor, projectId, tx);
    const references = await this.resolveReferences(actor, content.references);
    return { ...cloneContent(content), references, notes: [] };
  }

  private async resolveReferences(actor: Actor, references: Array<ReportReferenceInput | ReportReference>): Promise<ReportReference[]> {
    this.requireDistinct(references.map(reference => reference.id), 'REPORT_REFERENCE_DUPLICATE', '成果引用不能重复');
    const result: ReportReference[] = [];
    for (const reference of references) {
      if (reference.kind !== 'task') {
        result.push({ ...reference, projectId: null, sourceVersion: null, summary: null, available: true });
        continue;
      }
      const issue = await this.requireWorkService().getIssue(actor, reference.issueId!);
      result.push({ ...reference, projectId: issue.projectId, sourceVersion: issue.rowVersion, summary: issue.title, available: true });
    }
    return result;
  }

  private contentUsesWorkSources(content: ReportContent | null | undefined): boolean {
    return Boolean(content && (content.projectIds.length > 0 || content.references.some(reference => reference.kind === 'task')));
  }

  private requireWorkService(): WorkService {
    if (!this.work) {
      throw new DomainError(409, 'REPORT_WORK_REFERENCES_UNAVAILABLE', '当前企业未启用项目协作，不能使用项目或工作项引用');
    }
    return this.work;
  }

  private async sourceReadContext(actor: Actor, db: Executor): Promise<ReportSourceReadContext | null> {
    const work = this.work;
    if (!work) return null;
    const availability = await readModuleAvailability(this.runtime, actor.tenantId, db);
    if (!availability.items.some(item => item.id === 'work' && item.available)) return null;
    const projects = await work.listProjects(actor);
    return { work, projectNames: new Map(projects.map(project => [project.id, project.name])) };
  }

  private async renderContentForActor(
    actor: Actor,
    content: ReportContent,
    sources: ReportSourceReadContext | null,
  ): Promise<RenderedReportContent> {
    const rendered = cloneContent(content);
    if (!this.contentUsesWorkSources(content)) return { content: rendered, sourceAvailable: true };
    if (!sources) {
      return {
        content: { ...rendered, projectIds: [], references: rendered.references.filter(reference => reference.kind !== 'task') },
        sourceAvailable: false,
      };
    }
    rendered.projectIds = rendered.projectIds.filter(projectId => sources.projectNames.has(projectId));
    let sourceAvailable = rendered.projectIds.length === content.projectIds.length;
    const references: ReportReference[] = [];
    for (const reference of rendered.references) {
      if (reference.kind !== 'task') {
        references.push(reference);
        continue;
      }
      try {
        await sources.work.getIssue(actor, reference.issueId!);
        references.push(reference);
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        sourceAvailable = false;
      }
    }
    rendered.references = references;
    return { content: rendered, sourceAvailable };
  }

  private async canReadNewReport(actor: Actor, report: ReportRecord, db: Executor): Promise<boolean> {
    const timezone = await this.tenantTimezone(actor.tenantId, db);
    const today = localDate(timezone);
    const current = await db.select().from(reportTeamPolicies).where(and(
      eq(reportTeamPolicies.tenantId, actor.tenantId), lte(reportTeamPolicies.effectiveFrom, today),
    )).orderBy(desc(reportTeamPolicies.effectiveFrom), desc(reportTeamPolicies.version));
    const currentByTeam = new Map<string, PolicyRecord>();
    for (const policy of current) if (!currentByTeam.has(policy.teamId)) currentByTeam.set(policy.teamId, policy);
    const rosterDate = report.periodEnd <= today ? addDays(report.periodEnd, -1) : today;
    for (const policy of await this.withManagers(actor.tenantId, [...currentByTeam.values()], db)) {
      if (!policy.managerIds.includes(actor.personId)) continue;
      if (policy.memberIds.includes(report.authorId)) return true;
      const historical = await this.policyAt(actor.tenantId, policy.teamId, rosterDate, db);
      if (historical?.memberIds.includes(report.authorId)) return true;
    }
    return false;
  }

  private async viewersForAuthor(report: ReportRecord, db: Executor): Promise<ReportPerson[]> {
    const timezone = await this.tenantTimezone(report.tenantId, db);
    const today = localDate(timezone);
    const policies = await db.select().from(reportTeamPolicies).where(and(
      eq(reportTeamPolicies.tenantId, report.tenantId), lte(reportTeamPolicies.effectiveFrom, today),
    )).orderBy(desc(reportTeamPolicies.effectiveFrom), desc(reportTeamPolicies.version));
    const currentByTeam = new Map<string, PolicyRecord>();
    for (const policy of policies) if (!currentByTeam.has(policy.teamId)) currentByTeam.set(policy.teamId, policy);
    const rosterDate = report.periodEnd <= today ? addDays(report.periodEnd, -1) : today;
    const viewerIds = new Set<string>();
    for (const policy of await this.withManagers(report.tenantId, [...currentByTeam.values()], db)) {
      const historical = policy.memberIds.includes(report.authorId) ? policy : await this.policyAt(report.tenantId, policy.teamId, rosterDate, db);
      if (historical?.memberIds.includes(report.authorId)) policy.managerIds.forEach(id => viewerIds.add(id));
    }
    return (await this.peopleByIds(report.tenantId, [...viewerIds], db)).filter(person => person.active).map(this.personView).sort(this.personCompare);
  }

  private async scheduleForPeriod(tenantId: string, teamId: string, kind: ReportKind, period: Period, now: Date, db: Executor): Promise<{ policy: PolicyWithManagers | null; required: boolean; deadlineAt: string | null; reminderAt: string | null }> {
    const today = localDate(period.timezone, now);
    const lastDay = addDays(period.end, -1);
    const policyRows = await db.select().from(reportTeamPolicies).where(and(
      eq(reportTeamPolicies.tenantId, tenantId),
      eq(reportTeamPolicies.teamId, teamId),
      lte(reportTeamPolicies.effectiveFrom, period.end),
    )).orderBy(asc(reportTeamPolicies.effectiveFrom), asc(reportTeamPolicies.version));
    const policies = await this.withManagers(tenantId, policyRows, db);
    const policyAtDate = (date: string): PolicyWithManagers | undefined => {
      let selected: PolicyWithManagers | undefined;
      for (const candidate of policies) {
        if (candidate.effectiveFrom > date) break;
        selected = candidate;
      }
      return selected;
    };
    const anchor = period.end <= today ? lastDay : today;
    let policy = policyAtDate(anchor);
    if (!policy) return { policy: null, required: false, deadlineAt: null, reminderAt: null };

    let frozen: { policy: PolicyWithManagers; schedule: DeadlineSchedule; deadlineAt: string } | undefined;
    for (const candidate of policies) {
      if (candidate.effectiveFrom > anchor) break;
      const candidateSchedule = this.deadlineFor(candidate.rules, kind, period);
      if (!candidateSchedule.required || !candidateSchedule.deadlineDate || !candidateSchedule.deadlineTime) continue;
      const candidateDeadlineAt = zonedInstant(candidateSchedule.deadlineDate, candidateSchedule.deadlineTime, period.timezone);
      if (Date.parse(candidateDeadlineAt) > now.getTime()) continue;
      if (policyAtDate(candidateSchedule.deadlineDate)?.version !== candidate.version) continue;
      if (!frozen || candidateDeadlineAt < frozen.deadlineAt) {
        frozen = { policy: candidate, schedule: candidateSchedule, deadlineAt: candidateDeadlineAt };
      }
    }
    if (frozen) {
      const reminderAt = frozen.schedule.reminderMinutes === null ? null
        : new Date(Date.parse(frozen.deadlineAt) - frozen.schedule.reminderMinutes * 60_000).toISOString();
      return { policy: frozen.policy, required: true, deadlineAt: frozen.deadlineAt, reminderAt };
    }

    let schedule = this.deadlineFor(policy.rules, kind, period);
    let stable = false;
    for (let attempt = 0; attempt <= policies.length; attempt += 1) {
      if (!schedule.required || !schedule.deadlineDate || !schedule.deadlineTime) {
        return { policy, required: false, deadlineAt: null, reminderAt: null };
      }
      const effectiveAtDeadline = policyAtDate(schedule.deadlineDate);
      if (!effectiveAtDeadline) return { policy: null, required: false, deadlineAt: null, reminderAt: null };
      if (effectiveAtDeadline.version === policy.version) {
        stable = true;
        break;
      }
      policy = effectiveAtDeadline;
      schedule = this.deadlineFor(policy.rules, kind, period);
    }
    if (!stable) return { policy: null, required: false, deadlineAt: null, reminderAt: null };
    if (!schedule.required || !schedule.deadlineDate || !schedule.deadlineTime) {
      return { policy, required: false, deadlineAt: null, reminderAt: null };
    }
    const deadlineAt = zonedInstant(schedule.deadlineDate, schedule.deadlineTime, period.timezone);
    const reminderAt = schedule.reminderMinutes === null
      ? null
      : new Date(Date.parse(deadlineAt) - schedule.reminderMinutes * 60_000).toISOString();
    return { policy, required: true, deadlineAt, reminderAt };
  }


  private deadlineFor(rules: ReportPolicyRules, kind: ReportKind, period: Period): DeadlineSchedule {
    const cycle = rules[kind];
    if (!cycle.enabled) return { required: false, deadlineDate: null, deadlineTime: null, reminderMinutes: null };
    const working = (date: string) => rules.extraDates.includes(date) || (!rules.skipDates.includes(date) && rules.workdays.includes(isoWeekday(date)));
    let required = false;
    let deadlineDate: string | null = null;
    if (kind === 'daily') {
      required = working(period.start);
      deadlineDate = period.start;
    } else if (kind === 'weekly') {
      const weekly = rules.weekly;
      required = Array.from({ length: 7 }, (_, index) => addDays(period.start, index)).some(working);
      deadlineDate = addDays(period.start, weekly.weekday - 1);
    } else {
      const monthly = rules.monthly;
      const days: string[] = [];
      for (let day = period.start; day < period.end; day = addDays(day, 1)) days.push(day);
      required = days.some(working);
      if (monthly.day === 'last_day') deadlineDate = addDays(period.end, -1);
      else if (monthly.day === 'last_workday') deadlineDate = [...days].reverse().find(working) ?? null;
      else deadlineDate = `${period.start.slice(0, 7)}-${String(monthly.day).padStart(2, '0')}`;
    }
    return { required, deadlineDate, deadlineTime: cycle.deadlineTime, reminderMinutes: cycle.reminderMinutes };
  }

  private isExempt(rules: ReportPolicyRules, personId: string, period: Period): boolean {
    return rules.exemptions.some(exemption => exemption.personId === personId && exemption.startDate < period.end && exemption.endDate >= period.start);
  }

  /** Daily and weekly calendars end at the period containing `date`; the monthly one shows its year. */
  private calendarPeriods(kind: ReportKind, date: string, timezone: string): Period[] {
    const anchor = periodFor(kind, date, timezone);
    if (kind === 'daily') return Array.from({ length: 30 }, (_, index) => periodFor(kind, addDays(anchor.start, index - 29), timezone));
    if (kind === 'weekly') return Array.from({ length: 12 }, (_, index) => periodFor(kind, addDays(anchor.start, (index - 11) * 7), timezone));
    const year = anchor.start.slice(0, 4);
    return Array.from({ length: 12 }, (_, index) => periodFor(kind, `${year}-${String(index + 1).padStart(2, '0')}-01`, timezone));
  }

  private aggregateStatus(members: ReportTeamPeriodMember[]): ReportSubmissionStatus {
    if (members.some(member => member.status === 'overdue')) return 'overdue';
    if (members.some(member => member.status === 'pending')) return 'pending';
    if (members.some(member => member.status === 'submitted')) return 'submitted';
    return 'not_required';
  }

  private periodCounts(members: ReportTeamPeriodMember[]) {
    return {
      required: members.filter(member => member.required).length,
      submitted: members.filter(member => member.status === 'submitted').length,
      pending: members.filter(member => member.status === 'pending').length,
      overdue: members.filter(member => member.status === 'overdue').length,
    };
  }

  private draftView(content: ReportContent, reason: string | null): ReportDraftView {
    return { ...cloneContent(content), notes: [], contentHash: contentHash(content), reason };
  }

  private revisionView(revision: RevisionRecord, content: ReportContent, includeReason: boolean): ReportRevisionView {
    return {
      ...cloneContent(content), notes: [], revision: revision.revision, contentHash: revision.contentHash,
      reason: includeReason ? revision.reason : null, submittedAt: revision.submittedAt, late: revision.late, confirmedBy: revision.confirmedBy,
    };
  }

  private listItem(
    report: ReportRecord,
    author: PersonRecord,
    content: ReportContent,
    revision: RevisionRecord | undefined,
    hasDraft: boolean,
    projectNames: ReadonlyMap<string, string>,
  ): ReportListItem {
    return {
      id: report.id, authorId: report.authorId, authorName: author.name, kind: report.kind,
      periodStart: report.periodStart, periodEnd: report.periodEnd, timezone: report.timezone, status: report.status,
      currentRevision: report.currentRevision, rowVersion: report.rowVersion, legacy: report.legacy, hasDraft,
      projects: content.projectIds.map(id => ({ id, name: projectNames.get(id) ?? '已删除项目' })), updatedAt: report.updatedAt,
      submittedAt: revision?.submittedAt ?? null, late: revision?.late ?? false,
    };
  }

  private async currentContent(report: ReportRecord, db: Executor): Promise<{ content: ReportContent; revision: RevisionRecord | undefined }> {
    if (report.draft) return { content: cloneContent(report.draft), revision: undefined };
    const revision = report.currentRevision ? await this.revisionByNumber(report, report.currentRevision, db) : undefined;
    return { content: revision?.content ? cloneContent(revision.content) : this.emptyContent(), revision };
  }

  private emptyContent(): ReportContent {
    return { sections: { ...EMPTY_SECTIONS }, projectIds: [], references: [], asOf: new Date().toISOString(), notes: [] };
  }

  private legacyBlocks(value: unknown, fallbackProjectId: string | null): LegacyBlock[] {
    if (!value || typeof value !== 'object') return [];
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.blocks)) return record.blocks.filter((block): block is LegacyBlock => Boolean(block && typeof block === 'object'));
    if (record.sections && typeof record.sections === 'object') return [{ projectId: fallbackProjectId, sections: record.sections as Partial<ReportSections>, evidence: Array.isArray(record.evidence) ? record.evidence : [] }];
    return [];
  }

  private async visibleLegacyBlocks(actor: Actor, report: ReportRecord, audience: LegacyAudience, blocks: LegacyBlock[], db: Executor): Promise<LegacyBlock[]> {
    const allowed: LegacyBlock[] = [];
    for (const block of blocks) {
      if (!block.projectId || !await this.hasProjectManagerAccess(actor, block.projectId)) continue;
      const inAudience = audience.some(entry => entry.personId === actor.personId && (!block.id || entry.blockIds.includes(block.id)));
      const inheritedManager = block.sharing === 'project_managers' || (audience.length === 0 && block.projectId === report.legacyProjectId);
      if (inAudience || inheritedManager) allowed.push(block);
    }
    return allowed;
  }

  private flattenLegacy(report: ReportRecord, archive: unknown, blocks: LegacyBlock[]): ReportContent {
    const section = (key: keyof ReportSections) => blocks.map(block => {
      const heading = block.projectName ? `【${block.projectName}】\n` : '';
      return `${heading}${block.sections?.[key] ?? ''}`.trim();
    }).filter(Boolean).join('\n\n');
    const ids = [...new Set(blocks.map(block => block.projectId).filter((id): id is string => Boolean(id)))];
    return {
      sections: { progress: section('progress'), outcomes: section('outcomes'), blockers: section('blockers'), next: section('next'), changes: section('changes') },
      projectIds: ids, references: [], asOf: report.updatedAt,
      notes: ['历史单项目/汇总报告：原始正文、引用和确认哈希保持受限归档，只读展示不会公开原始引用元数据。'],
    };
  }

  private async updateDraftLocked(report: ReportRecord, draft: ReportContent, tx: Transaction): Promise<ReportRecord> {
    const [updated] = await tx.update(reports).set({ draft, rowVersion: report.rowVersion + 1, updatedAt: new Date().toISOString() })
      .where(and(eq(reports.tenantId, report.tenantId), eq(reports.id, report.id), eq(reports.rowVersion, report.rowVersion))).returning();
    if (!updated) throw new DomainError(409, 'REPORT_VERSION_CONFLICT', '报告已被其他操作修改，请刷新后重试');
    return updated;
  }

  private requireNewFormatOwner(actor: Actor, report: ReportRecord): void {
    if (report.legacy) throw new DomainError(409, 'LEGACY_REPORT_READ_ONLY', '历史报告保持只读；请新建个人报告继续填写');
    if (report.authorId !== actor.personId) throw new DomainError(403, 'REPORT_OWNER_REQUIRED', '只有报告作者可以执行该操作');
  }

  private requireDraftVersion(report: ReportRecord, version: number): void {
    if (!report.draft) throw new DomainError(409, 'REPORT_DRAFT_MISSING', '当前报告没有可编辑草稿');
    if (report.rowVersion !== version) throw new DomainError(409, 'REPORT_VERSION_CONFLICT', '报告已被其他操作修改，请刷新后重试');
  }

  private async isLate(tenantId: string, personId: string, kind: ReportKind, date: string, submittedAt: string, db: Executor): Promise<boolean> {
    const rows = await db.select({ id: teams.id }).from(teams).where(eq(teams.tenantId, tenantId));
    for (const team of rows) {
      const state = await this.resolveTeamPeriod(tenantId, team.id, kind, date, new Date(submittedAt), db);
      const member = state.members.find(candidate => candidate.id === personId);
      if (member?.required && member.deadlineAt && Date.parse(submittedAt) > Date.parse(member.deadlineAt)) return true;
    }
    return false;
  }

  private async requireProjectAccess(actor: Actor, projectId: string, tx: Transaction): Promise<void> {
    try {
      await this.requireWorkService().requireProject(actor, projectId, false, tx);
    } catch (error) {
      if (error instanceof DomainError) throw new DomainError(403, 'REPORT_PROJECT_ACCESS_DENIED', '项目标签和工作项引用需要当前项目访问权限');
      throw error;
    }
  }

  private async hasProjectManagerAccess(actor: Actor, projectId: string): Promise<boolean> {
    const work = this.work;
    if (!work) return false;
    const availability = await readModuleAvailability(this.runtime, actor.tenantId, moduleReadDatabase(this.runtime));
    if (!availability.items.some(item => item.id === 'work' && item.available)) return false;
    try {
      await work.requireProject(actor, projectId, true);
      return true;
    } catch (error) {
      if (error instanceof DomainError) return false;
      throw error;
    }
  }

  private async policyAt(tenantId: string, teamId: string, date: string, db: Executor): Promise<PolicyWithManagers | undefined> {
    const [policy] = await db.select().from(reportTeamPolicies).where(and(
      eq(reportTeamPolicies.tenantId, tenantId), eq(reportTeamPolicies.teamId, teamId), lte(reportTeamPolicies.effectiveFrom, date),
    )).orderBy(desc(reportTeamPolicies.effectiveFrom), desc(reportTeamPolicies.version)).limit(1);
    if (!policy) return undefined;
    return (await this.withManagers(tenantId, [policy], db))[0];
  }

  private async withManagers(tenantId: string, policies: PolicyRecord[], db: Executor): Promise<PolicyWithManagers[]> {
    if (!policies.length) return [];
    const scopeKey = (teamId: string, version: number) => `${teamId}:${version}`;
    const requestedScopes = new Set(policies.map(policy => scopeKey(policy.teamId, policy.version)));
    const teamIds = [...new Set(policies.map(policy => policy.teamId))];
    const versions = [...new Set(policies.map(policy => policy.version))];
    const grants = await db.select({
      personId: roleGrants.personId,
      teamId: roleGrants.resourceId,
      version: roleGrants.scopeVersion,
    }).from(roleGrants).innerJoin(people, and(
      eq(people.tenantId, roleGrants.tenantId),
      eq(people.id, roleGrants.personId),
      eq(people.active, true),
    )).where(and(
      eq(roleGrants.tenantId, tenantId),
      eq(roleGrants.roleKey, 'reports.team-manager'),
      eq(roleGrants.resourceType, 'reports.team-policy'),
      eq(roleGrants.includeDescendants, false),
      inArray(roleGrants.resourceId, teamIds),
      inArray(roleGrants.scopeVersion, versions),
      sql`(${roleGrants.validUntil} is null or ${roleGrants.validUntil} > now())`,
    )).orderBy(asc(roleGrants.personId));
    const managerIdsByScope = new Map<string, string[]>();
    for (const grant of grants) {
      const key = scopeKey(grant.teamId, grant.version);
      if (!requestedScopes.has(key)) continue;
      const managerIds = managerIdsByScope.get(key);
      if (managerIds) managerIds.push(grant.personId);
      else managerIdsByScope.set(key, [grant.personId]);
    }
    return policies.map(policy => ({
      ...policy,
      managerIds: managerIdsByScope.get(scopeKey(policy.teamId, policy.version)) ?? [],
    }));
  }

  private async tenantTimezone(tenantId: string, db: Executor): Promise<string> {
    const [tenant] = await db.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId));
    if (!tenant) throw new DomainError(404, 'TENANT_NOT_FOUND', '租户不存在');
    localDate(tenant.timezone);
    return tenant.timezone;
  }

  private async teamById(tenantId: string, teamId: string, db: Executor): Promise<typeof teams.$inferSelect> {
    const [team] = await db.select().from(teams).where(and(eq(teams.tenantId, tenantId), eq(teams.id, teamId)));
    if (!team) throw new DomainError(404, 'TEAM_NOT_FOUND', '团队不存在');
    return team;
  }

  private async lockTeam(tenantId: string, teamId: string, tx: Transaction): Promise<typeof teams.$inferSelect> {
    const [team] = await tx.select().from(teams).where(and(eq(teams.tenantId, tenantId), eq(teams.id, teamId))).for('update');
    if (!team) throw new DomainError(404, 'TEAM_NOT_FOUND', '团队不存在');
    return team;
  }

  private async reportById(tenantId: string, id: string, db: Executor): Promise<ReportRecord> {
    const [report] = await db.select().from(reports).where(and(eq(reports.tenantId, tenantId), eq(reports.id, id)));
    if (!report) throw new DomainError(404, 'REPORT_NOT_FOUND', '报告不存在');
    return report;
  }

  private async lockReport(tenantId: string, id: string, tx: Transaction): Promise<ReportRecord> {
    const [report] = await tx.select().from(reports).where(and(eq(reports.tenantId, tenantId), eq(reports.id, id))).for('update');
    if (!report) throw new DomainError(404, 'REPORT_NOT_FOUND', '报告不存在');
    return report;
  }

  private async revisionByNumber(report: ReportRecord, revision: number, db: Executor): Promise<RevisionRecord | undefined> {
    const [row] = await db.select().from(reportRevisions).where(and(
      eq(reportRevisions.tenantId, report.tenantId), eq(reportRevisions.reportId, report.id), eq(reportRevisions.revision, revision),
    ));
    return row;
  }

  private async personById(tenantId: string, personId: string, db: Executor): Promise<PersonRecord> {
    const [person] = await db.select().from(people).where(and(eq(people.tenantId, tenantId), eq(people.id, personId)));
    if (!person) throw new DomainError(409, 'REPORT_AUTHOR_MISSING', '报告作者已不可用');
    return person;
  }

  private async peopleByIds(tenantId: string, ids: string[], db: Executor): Promise<PersonRecord[]> {
    if (!ids.length) return [];
    const rows = await db.select().from(people).where(and(eq(people.tenantId, tenantId), inArray(people.id, ids)));
    const byId = new Map(rows.map(person => [person.id, person]));
    return ids.map(id => byId.get(id)).filter((person): person is PersonRecord => Boolean(person));
  }


  private async activePerson(actor: Actor, db: Executor): Promise<PersonRecord> {
    const person = await this.personById(actor.tenantId, actor.personId, db);
    if (!person.active) throw new DomainError(403, 'ACTOR_INACTIVE', '停用人员不能使用报告功能');
    return person;
  }

  private async activeAdmin(actor: Actor, db: Executor): Promise<PersonRecord> {
    const person = await this.activePerson(actor, db);
    if (!await hasOrganizationAdmin(db, actor)) {
      throw new DomainError(403, 'ADMIN_REQUIRED', '只有在职组织管理员可以修改报告设置');
    }
    return person;
  }

  private async requireActivePeople(tenantId: string, ids: string[], db: Executor): Promise<void> {
    const rows = await this.peopleByIds(tenantId, ids, db);
    if (rows.length !== ids.length || rows.some(person => !person.active)) {
      throw new DomainError(409, 'REPORT_PERSON_INACTIVE', '报告成员和管理员必须是当前在职人员');
    }
  }

  private async feishuCheck(tenantId: string, teamId: string, db: Executor) {
    const [row] = await db.select().from(reportFeishuChecks).where(and(
      eq(reportFeishuChecks.tenantId, tenantId), eq(reportFeishuChecks.teamId, teamId),
    ));
    return row;
  }

  private requireDistinct(ids: string[], code: string, message: string): void {
    if (new Set(ids).size !== ids.length) throw new DomainError(400, code, message);
  }

  private personView = (person: PersonRecord): ReportPerson => ({ id: person.id, name: person.name });
  private personCompare = (left: ReportPerson, right: ReportPerson) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id);

  private async audit(tx: Transaction, actor: Actor, action: string, entityId: string, details: Record<string, unknown>): Promise<void> {
    await tx.insert(auditEvents).values({ tenantId: actor.tenantId, actorId: actor.personId, action, entityId, details });
  }
  private async requestManagementScan(actor: Actor, projectIds: string[], eventKey: string): Promise<void> {
    if (!this.managementScanScheduler) return;
    for (const projectId of [...new Set(projectIds)]) {
      await this.managementScanScheduler.requestEventScan({ tenantId: actor.tenantId, projectId, eventKey, sourceOwner: 'reports' });
    }
  }
}
