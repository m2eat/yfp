import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  closeRuntime,
  createRuntime,
  issues,
  memberships,
  moduleJobs,
  people,
  projects,
  reportRevisions,
  reportTeamPolicies,
  roleGrants,
  reports,
  teams,
  tenants,
  type Runtime,
} from '@yfp/database';
import type { Actor, ReportPolicyRules, ReportSections } from '@yfp/contracts';
import { ReportService } from '../src/reports.js';
import { AccessService } from '../src/access.js';
import { ReportExportService } from '../src/data-export.js';
import { extractDocumentText } from '../src/office-text.js';
import { WorkService } from '../src/work.js';
import { clearTestModuleState } from './module-fixtures.js';
import { organizationAdminGrant, projectGrant, reportTeamManagerGrant } from '../../../test/authorization-fixtures.js';

let runtime: Runtime;
let service: ReportService;
type ReportFixture = {
  tenantId: string;
  teamId: string;
  projectId: string;
  employee: Actor;
  projectManager: Actor;
  reportManager: Actor;
  admin: Actor;
};
type ReportsOnlyFixture = Omit<ReportFixture, 'projectId' | 'projectManager'>;

const tenantIds: string[] = [];
const emptySections: ReportSections = { progress: '', outcomes: '', blockers: '', next: '', changes: '' };

function chinaToday() {
  const values = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts();
  const part = (name: string) => values.find(value => value.type === name)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function shiftDate(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function rules(dailyEnabled = false): ReportPolicyRules {
  return {
    workdays: [1, 2, 3, 4, 5], skipDates: [], extraDates: [],
    daily: { enabled: dailyEnabled, deadlineTime: '10:00', reminderMinutes: 30 },
    weekly: { enabled: false, deadlineTime: '10:00', reminderMinutes: null, weekday: 5 },
    monthly: { enabled: false, deadlineTime: '10:00', reminderMinutes: null, day: 'last_workday' },
    exemptions: [], notifyOnSubmit: false, managerDigest: false, feishuEnabled: false,
  };
}

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Report tests require the isolated /yfp_test database');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  service = new ReportService(runtime, new WorkService(runtime));
});

afterAll(async () => {
  if (!runtime) return;
  for (const tenantId of tenantIds) {
    await clearTestModuleState(runtime.db, tenantId);
    for (const table of ['report_feishu_checks', 'report_team_policies', 'role_grants', 'report_revisions', 'reports', 'audit_events', 'issues', 'memberships', 'projects', 'teams', 'people']) {
      await runtime.pool.query(`delete from ${table} where tenant_id = $1`, [tenantId]);
    }
    await runtime.pool.query('delete from tenants where id = $1', [tenantId]);
  }
  await closeRuntime(runtime);
});

async function fixture(): Promise<ReportFixture> {
  const tenantId = randomUUID(), teamId = randomUUID(), projectId = randomUUID();
  const actor = (): Actor => ({ tenantId, personId: randomUUID() });
  const employee = actor(), projectManager = actor(), reportManager = actor(), admin = actor();
  tenantIds.push(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '报告权限测试', feishuTenantKey: tenantId, timezone: 'Asia/Shanghai' });
  await runtime.db.insert(people).values([
    { tenantId, id: employee.personId, name: '报告作者' },
    { tenantId, id: projectManager.personId, name: '仅项目管理员' },
    { tenantId, id: reportManager.personId, name: '显式报告管理员' },
    { tenantId, id: admin.personId, name: '组织管理员' },
  ]);
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '报告团队' });
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '仅作者可见项目' });
  await runtime.db.insert(memberships).values([
    { tenantId, projectId, personId: employee.personId },
    { tenantId, projectId, personId: projectManager.personId },
  ]);
  await runtime.db.insert(roleGrants).values([
    organizationAdminGrant(tenantId, admin.personId),
    projectGrant(tenantId, employee.personId, projectId, 'member'),
    projectGrant(tenantId, projectManager.personId, projectId, 'manager'),
  ]);
  return { tenantId, teamId, projectId, employee, projectManager, reportManager, admin };
}

async function reportsOnlyFixture(): Promise<ReportsOnlyFixture> {
  const tenantId = randomUUID(), teamId = randomUUID();
  const actor = (): Actor => ({ tenantId, personId: randomUUID() });
  const employee = actor(), reportManager = actor(), admin = actor();
  tenantIds.push(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '无项目报告测试', feishuTenantKey: tenantId, timezone: 'Asia/Shanghai' });
  await runtime.db.insert(people).values([
    { tenantId, id: employee.personId, name: '报告作者' },
    { tenantId, id: reportManager.personId, name: '显式报告管理员' },
    { tenantId, id: admin.personId, name: '组织管理员' },
  ]);
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '报告团队' });
  await runtime.db.insert(roleGrants).values(organizationAdminGrant(tenantId, admin.personId));
  return { tenantId, teamId, employee, reportManager, admin };
}

async function configureCurrentPolicy(f: ReportFixture, dailyEnabled = false) {
  return service.saveSettings(f.admin, f.teamId, {
    version: 0, effectiveFrom: chinaToday(), memberIds: [f.employee.personId], managerIds: [f.reportManager.personId], rules: rules(dailyEnabled),
  });
}

async function submitToday(f: ReportFixture, projectIds: string[] = []) {
  const draft = await service.prepareDraft(f.employee, { kind: 'daily', date: chinaToday() });
  const saved = await service.updateDraft(f.employee, draft.id, {
    version: draft.rowVersion,
    sections: { ...emptySections, progress: '跨项目周报正文' },
    projectIds,
    references: [],
  });
  return service.confirmRevision(f.employee, saved.id, { version: saved.rowVersion, contentHash: saved.draft!.contentHash, confirmed: true });
}

describe('ReportService unified personal reports', () => {
  it('persists the confirmed report revision as an immutable submitted job intent', async () => {
    const f = await fixture();
    const submitted = await submitToday(f);
    const [job] = await runtime.db.select({
      key: moduleJobs.key,
      payload: moduleJobs.payload,
      sourceKey: moduleJobs.sourceKey,
      sourceOwner: moduleJobs.sourceOwner,
      tenantId: moduleJobs.tenantId,
    }).from(moduleJobs).where(and(
      eq(moduleJobs.tenantId, f.tenantId),
      eq(moduleJobs.key, 'report-submitted'),
    ));

    expect(job).toEqual({
      tenantId: f.tenantId,
      key: 'report-submitted',
      sourceOwner: 'reports',
      sourceKey: `report:${submitted.id}:revision:${submitted.currentRevision}`,
      payload: { reportId: submitted.id, revision: submitted.currentRevision },
    });
  });

  it('selects manager grants by effective policy date rather than creation order and revokes old readers', async () => {
    const f = await fixture();
    await runtime.db.insert(reportTeamPolicies).values({
      tenantId: f.tenantId, teamId: f.teamId, version: 1, effectiveFrom: '2000-01-01',
      memberIds: [f.employee.personId], rules: rules(), createdBy: f.admin.personId,
    });
    await runtime.db.insert(roleGrants).values(reportTeamManagerGrant(
      f.tenantId, f.reportManager.personId, f.teamId, 1,
    ));
    const submitted = await submitToday(f);
    await service.saveSettings(f.admin, f.teamId, {
      version: 1, effectiveFrom: '2999-01-01', memberIds: [f.employee.personId],
      managerIds: [f.admin.personId], rules: rules(),
    });
    expect((await service.getReport(f.reportManager, submitted.id)).revisions[0]?.sections.progress).toBe('跨项目周报正文');
    await expect(service.getReport(f.admin, submitted.id)).rejects.toMatchObject({ status: 403 });

    await service.saveSettings(f.admin, f.teamId, {
      version: 2, effectiveFrom: chinaToday(), memberIds: [f.employee.personId],
      managerIds: [f.projectManager.personId], rules: rules(),
    });
    expect((await service.getReport(f.projectManager, submitted.id)).revisions[0]?.sections.progress).toBe('跨项目周报正文');
    await expect(service.getReport(f.reportManager, submitted.id)).rejects.toMatchObject({ status: 403 });
    await expect(service.getReport(f.admin, submitted.id)).rejects.toMatchObject({ status: 403 });
    expect(await service.getSettings(f.admin, f.teamId)).toMatchObject({
      version: 3, effectiveFrom: chinaToday(), managers: [{ id: f.projectManager.personId }],
    });
  });

  it('lets a scheduled policy be superseded on the same date but keeps an effective one fixed', async () => {
    const f = await fixture();
    await configureCurrentPolicy(f);
    await expect(service.saveSettings(f.admin, f.teamId, {
      version: 1, effectiveFrom: chinaToday(), memberIds: [f.employee.personId], managerIds: [f.reportManager.personId], rules: rules(),
    })).rejects.toMatchObject({ status: 409, code: 'REPORT_POLICY_EFFECTIVE_CONFLICT' });

    const future = '2999-01-01';
    await service.saveSettings(f.admin, f.teamId, {
      version: 1, effectiveFrom: future, memberIds: [f.employee.personId], managerIds: [f.admin.personId], rules: rules(),
    });
    const replaced = await service.saveSettings(f.admin, f.teamId, {
      version: 2, effectiveFrom: future, memberIds: [f.employee.personId], managerIds: [f.projectManager.personId], rules: rules(true),
    });
    expect(replaced).toMatchObject({ version: 3, effectiveFrom: future, managers: [{ id: f.projectManager.personId }] });

    const scopes = (await service.listAuthorizationPolicies(f.tenantId)).filter(scope => scope.teamId === f.teamId);
    expect(scopes.map(scope => [scope.scopeVersion, scope.status])).toEqual([[1, 'current'], [2, 'historical'], [3, 'scheduled']]);
    expect(await service.authorizationPolicyReference(f.tenantId, f.teamId, 2)).toMatchObject({ status: 'historical' });
  });

  it('uses explicit report-manager authority instead of project or organization administration', async () => {
    const f = await fixture();
    await configureCurrentPolicy(f);
    const submitted = await submitToday(f, [f.projectId]);

    const reader = await service.getReport(f.reportManager, submitted.id);
    expect(reader.revisions.at(-1)?.sections.progress).toBe('跨项目周报正文');
    await expect(service.getReport(f.projectManager, submitted.id)).rejects.toMatchObject({ status: 403 });
    await expect(service.getReport(f.admin, submitted.id)).rejects.toMatchObject({ status: 403 });
  });

  it('does not let optional project tags create an access grant or duplicate the author-period report', async () => {
    const f = await fixture();
    await configureCurrentPolicy(f);
    const first = await service.prepareDraft(f.employee, { kind: 'daily', date: chinaToday() });
    const saved = await service.updateDraft(f.employee, first.id, {
      version: first.rowVersion,
      sections: { ...emptySections, outcomes: '项目只是标签，不是报告阅读范围' },
      projectIds: [f.projectId],
      references: [],
    });
    const second = await service.prepareDraft(f.employee, { kind: 'daily', date: chinaToday() });
    expect(second.id).toBe(first.id);
    const submitted = await service.confirmRevision(f.employee, saved.id, { version: saved.rowVersion, contentHash: saved.draft!.contentHash, confirmed: true });

    expect((await service.getReport(f.reportManager, submitted.id)).projects).toEqual([]);
    await expect(service.getReport(f.projectManager, submitted.id)).rejects.toMatchObject({ status: 403 });
  });

  it('keeps team views draft-free while allowing the configured reader to see submitted personal content', async () => {
    const f = await fixture();
    await configureCurrentPolicy(f, true);
    const draft = await service.prepareDraft(f.employee, { kind: 'daily', date: chinaToday() });
    await service.updateDraft(f.employee, draft.id, {
      version: draft.rowVersion,
      sections: { ...emptySections, blockers: '不应在团队列表泄露的草稿内容' },
      projectIds: [],
      references: [],
    });

    const team = await service.listTeam(f.reportManager, { teamId: f.teamId, kind: 'daily', date: chinaToday(), page: 1, pageSize: 20 });
    expect(team.rows).toHaveLength(1);
    expect(team.rows[0]!.report).toBeNull();
    expect(JSON.stringify(team)).not.toContain('不应在团队列表泄露的草稿内容');
  });

  it('exports the team period as Excel for report managers, with submitted text only and never drafts', async () => {
    const f = await fixture();
    await configureCurrentPolicy(f, true);
    const draft = await service.prepareDraft(f.employee, { kind: 'daily', date: chinaToday() });
    const saved = await service.updateDraft(f.employee, draft.id, {
      version: draft.rowVersion,
      sections: { ...emptySections, progress: '完成登录改版\n联调支付', blockers: '=SUM(1)' },
      projectIds: [],
      references: [{ id: randomUUID(), kind: 'link', title: '设计稿', url: 'https://example.com/design', issueId: null }],
    });
    const confirmed = await service.confirmRevision(f.employee, saved.id, { version: saved.rowVersion, contentHash: saved.draft!.contentHash, confirmed: true });
    const amendment = await service.startAmendment(f.employee, confirmed.id, { version: confirmed.rowVersion, reason: '补充' });
    await service.updateDraft(f.employee, amendment.id, {
      version: amendment.rowVersion, sections: { ...emptySections, progress: '未提交的修订草稿' }, projectIds: [], references: [],
    });
    const exporter = new ReportExportService(service, new AccessService(runtime, () => service));

    await expect(exporter.teamReportsXlsx(f.employee, { teamId: f.teamId, kind: 'daily', date: chinaToday() })).rejects.toMatchObject({ status: 403 });
    const { filename, content } = await exporter.teamReportsXlsx(f.reportManager, { teamId: f.teamId, kind: 'daily', date: chinaToday() });
    expect(filename).toBe(`报告团队-日报-${chinaToday()}.xlsx`);
    const text = (await extractDocumentText('out.xlsx', content)).text;
    expect(text).toContain('| 成员 | 状态 | 截止时间 | 提交时间 | 逾期提交 | 修订版本 | 关联项目 | 今日推进 | 今日产出 | 阻塞与需要协助 | 下一步 | 变更与风险 | 成果引用 |');
    expect(text).toContain('报告作者');
    expect(text).toContain('完成登录改版');
    expect(text).toContain('=SUM(1)');
    expect(text).toContain('| 报告作者 | 链接 | 设计稿 | https://example.com/design |');
    expect(text).not.toContain('未提交的修订草稿');
  });

  it('moves a never-submitted draft to another period as it is, but never into the future or onto an existing report', async () => {
    const f = await fixture();
    const today = chinaToday(), yesterday = shiftDate(today, -1);
    const draft = await service.prepareDraft(f.employee, { kind: 'daily', date: today });
    const saved = await service.updateDraft(f.employee, draft.id, { version: draft.rowVersion, sections: { ...emptySections, progress: '写错日期的日报' }, projectIds: [], references: [] });

    await expect(service.moveReport(f.employee, saved.id, { version: saved.rowVersion, date: shiftDate(today, 1) })).rejects.toMatchObject({ code: 'REPORT_PERIOD_FUTURE' });
    await expect(service.moveReport(f.employee, saved.id, { version: saved.rowVersion, date: today })).rejects.toMatchObject({ code: 'REPORT_PERIOD_UNCHANGED' });
    await expect(service.moveReport(f.reportManager, saved.id, { version: saved.rowVersion, date: yesterday })).rejects.toMatchObject({ status: 403 });
    const moved = await service.moveReport(f.employee, saved.id, { version: saved.rowVersion, date: yesterday });
    expect(moved).toMatchObject({ id: saved.id, periodStart: yesterday, periodEnd: today, status: 'draft' });
    expect(moved.draft!.sections.progress).toBe('写错日期的日报');

    const other = await service.prepareDraft(f.employee, { kind: 'daily', date: today });
    await expect(service.moveReport(f.employee, other.id, { version: other.rowVersion, date: yesterday })).rejects.toMatchObject({ code: 'REPORT_PERIOD_TAKEN', status: 409 });
  });

  it('moves a submitted report by withdrawing it and copying its content as a draft of the right period', async () => {
    const f = await fixture();
    await configureCurrentPolicy(f, true);
    const today = chinaToday(), yesterday = shiftDate(today, -1);
    const submitted = await submitToday(f);

    const moved = await service.moveReport(f.employee, submitted.id, { version: submitted.rowVersion, date: yesterday });
    expect(moved.id).not.toBe(submitted.id);
    expect(moved).toMatchObject({ periodStart: yesterday, status: 'draft', currentRevision: 0 });
    expect(moved.draft!.sections.progress).toBe('跨项目周报正文');
    const left = await service.getReport(f.employee, submitted.id);
    expect(left).toMatchObject({ status: 'withdrawn', withdrawalReason: `填错周期，已移到 ${yesterday}`, draft: null });
    expect(left.revisions).toHaveLength(1);
    const team = await service.listTeam(f.reportManager, { teamId: f.teamId, kind: 'daily', date: today, page: 1, pageSize: 20 });
    expect(team.rows[0]!.report).toBeNull();
    // The withdrawn original still holds its period, so nothing else moves onto it.
    await expect(service.moveReport(f.employee, moved.id, { version: moved.rowVersion, date: today })).rejects.toMatchObject({ code: 'REPORT_PERIOD_TAKEN' });
  });

  it('shows a future period in the calendar when asked to end there', async () => {
    const f = await fixture();
    const today = chinaToday();
    const weekly = await service.calendar(f.employee, { view: 'mine', kind: 'weekly', date: shiftDate(today, 7) });
    expect(weekly.cells).toHaveLength(12);
    const current = weekly.cells.at(-2)!;
    expect(today >= current.periodStart && today < current.periodEnd).toBe(true);
  });

  it('uses historical policy roster and calendar exceptions without retroactively changing denominators', async () => {
    const f = await fixture();
    const historicalRules = rules(true);
    historicalRules.skipDates = ['2024-02-05'];
    historicalRules.extraDates = ['2024-02-10'];
    await runtime.db.insert(reportTeamPolicies).values([
      { tenantId: f.tenantId, teamId: f.teamId, version: 1, effectiveFrom: '2024-01-01', memberIds: [f.employee.personId], rules: historicalRules, createdBy: f.admin.personId },
      { tenantId: f.tenantId, teamId: f.teamId, version: 2, effectiveFrom: '2024-03-01', memberIds: [], rules: rules(false), createdBy: f.admin.personId },
    ]);
    await runtime.db.insert(roleGrants).values([
      reportTeamManagerGrant(f.tenantId, f.reportManager.personId, f.teamId, 1),
      reportTeamManagerGrant(f.tenantId, f.reportManager.personId, f.teamId, 2),
    ]);
    await runtime.db.update(people).set({ active: false }).where(and(eq(people.tenantId, f.tenantId), eq(people.id, f.employee.personId)));

    const skipped = await service.resolveTeamPeriod(f.tenantId, f.teamId, 'daily', '2024-02-05', new Date('2024-02-06T03:00:00.000Z'));
    const makeup = await service.resolveTeamPeriod(f.tenantId, f.teamId, 'daily', '2024-02-10', new Date('2024-02-12T03:00:00.000Z'));
    expect(skipped.members[0]).toMatchObject({ id: f.employee.personId, active: false, required: false, status: 'not_required' });
    expect(makeup.members[0]).toMatchObject({ id: f.employee.personId, active: false, required: true, status: 'overdue' });
    expect(makeup.deadlineAt).toBe('2024-02-10T02:00:00.000Z');
  });

  it('freezes a weekly roster at an already-passed deadline and never borrows a later policy', async () => {
    const f = await fixture();
    const friday = rules(false);
    friday.weekly = { enabled: true, deadlineTime: '10:00', reminderMinutes: null, weekday: 5 };
    const sunday = rules(false);
    sunday.weekly = { enabled: true, deadlineTime: '10:00', reminderMinutes: null, weekday: 7 };
    await runtime.db.insert(reportTeamPolicies).values([
      { tenantId: f.tenantId, teamId: f.teamId, version: 1, effectiveFrom: '2024-01-01', memberIds: [f.employee.personId], rules: friday, createdBy: f.admin.personId },
      { tenantId: f.tenantId, teamId: f.teamId, version: 2, effectiveFrom: '2024-02-10', memberIds: [], rules: sunday, createdBy: f.admin.personId },
    ]);
    await runtime.db.insert(roleGrants).values([
      reportTeamManagerGrant(f.tenantId, f.reportManager.personId, f.teamId, 1),
      reportTeamManagerGrant(f.tenantId, f.reportManager.personId, f.teamId, 2),
    ]);

    const frozen = await service.resolveTeamPeriod(f.tenantId, f.teamId, 'weekly', '2024-02-05', new Date('2024-02-10T12:00:00.000Z'));
    expect(frozen).toMatchObject({
      policyVersion: 1, deadlineAt: '2024-02-09T02:00:00.000Z',
      currentPolicy: { effectiveFrom: '2024-02-10' },
    });
    expect(frozen.members).toMatchObject([{ id: f.employee.personId, required: true, status: 'overdue' }]);

    const laterOnly = await fixture();
    await runtime.db.insert(reportTeamPolicies).values({
      tenantId: laterOnly.tenantId, teamId: laterOnly.teamId, version: 1, effectiveFrom: '2024-02-06',
      memberIds: [laterOnly.employee.personId], rules: rules(true), createdBy: laterOnly.admin.personId,
    });
    await runtime.db.insert(roleGrants).values(reportTeamManagerGrant(
      laterOnly.tenantId, laterOnly.reportManager.personId, laterOnly.teamId, 1,
    ));
    const noPolicyAtDeadline = await service.resolveTeamPeriod(laterOnly.tenantId, laterOnly.teamId, 'daily', '2024-02-05', new Date('2024-02-07T03:00:00.000Z'));
    expect(noPolicyAtDeadline).toMatchObject({ policy: null, currentPolicy: { effectiveFrom: '2024-02-06' }, members: [] });
  });

  it('keeps legacy confirmed content and hashes bounded by historical sharing plus current project access', async () => {
    const f = await fixture();
    await configureCurrentPolicy(f);
    const reportId = randomUUID();
    const legacyContent = {
      blocks: [{ id: randomUUID(), projectId: f.projectId, projectName: '仅作者可见项目', sharing: 'project_managers', recipientIds: [], evidence: [], sections: { ...emptySections, progress: '历史私有正文' } }],
      asOf: '2024-02-01T00:00:00.000Z', notes: [],
    };
    const hash = 'a'.repeat(64);
    await runtime.db.insert(reports).values({
      id: reportId, tenantId: f.tenantId, legacy: true, legacyProjectId: f.projectId, authorId: f.employee.personId,
      kind: 'monthly', periodStart: '2024-02-01', periodEnd: '2024-03-01', timezone: 'Asia/Shanghai', status: 'submitted', currentRevision: 1,
    });
    await runtime.db.insert(reportRevisions).values({
      tenantId: f.tenantId, reportId, revision: 1, content: legacyContent as never, legacyContent, contentHash: hash, legacyContentHash: hash,
      audience: [], confirmedBy: f.employee.personId, late: false,
    });

    const historicReader = await service.getReport(f.projectManager, reportId);
    expect(historicReader.revisions[0]?.contentHash).toBe(hash);
    expect(JSON.stringify(historicReader)).toContain('历史私有正文');
    await expect(service.getReport(f.reportManager, reportId)).rejects.toMatchObject({ status: 403 });
    const resourceHistory = await service.authorizeReportResource(f.projectManager, reportId, undefined, 0, 'history');
    expect(resourceHistory.revisions[0]?.contentHash).toBe(hash);
    await expect(service.authorizeReportResource(f.reportManager, reportId, undefined, 0, 'history')).rejects.toMatchObject({ status: 403 });
  });

  it('validates task references against the author current authorized source while leaving external evidence unfetched', async () => {
    const f = await fixture();
    const restrictedProject = randomUUID(), restrictedIssue = randomUUID();
    await runtime.db.insert(projects).values({ id: restrictedProject, tenantId: f.tenantId, teamId: f.teamId, name: '受限任务项目' });
    await runtime.db.insert(issues).values({
      id: restrictedIssue, tenantId: f.tenantId, teamId: f.teamId, projectId: restrictedProject, title: '受限任务', status: 'backlog', createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z',
    });
    const draft = await service.prepareDraft(f.employee, { kind: 'daily', date: chinaToday() });
    await expect(service.updateDraft(f.employee, draft.id, {
      version: draft.rowVersion, sections: emptySections, projectIds: [],
      references: [{ id: randomUUID(), kind: 'task', title: '不允许引用', issueId: restrictedIssue, url: null }],
    })).rejects.toMatchObject({ status: 403 });
    const saved = await service.updateDraft(f.employee, draft.id, {
      version: draft.rowVersion, sections: emptySections, projectIds: [],
      references: [{ id: randomUUID(), kind: 'link', title: '只作为证据链接', issueId: null, url: 'https://example.test/evidence' }],
    });
    expect(saved.draft?.references[0]).toMatchObject({ title: '只作为证据链接', available: true, projectId: null });
  });
  it('preserves the previewed task snapshot through confirmation and later source edits', async () => {
    const f = await fixture();
    const issueId = randomUUID();
    await runtime.db.insert(issues).values({
      id: issueId, tenantId: f.tenantId, teamId: f.teamId, projectId: f.projectId, title: '确认前看到的任务',
    });
    const draft = await service.prepareDraft(f.employee, { kind: 'daily', date: chinaToday() });
    const saved = await service.updateDraft(f.employee, draft.id, {
      version: draft.rowVersion, sections: emptySections, projectIds: [],
      references: [{ id: randomUUID(), kind: 'task', title: '任务快照', issueId, url: null }],
    });
    const preview = saved.draft!.references;
    await runtime.db.update(issues).set({ title: '提交前的来源变化', rowVersion: 2 }).where(eq(issues.id, issueId));
    const submitted = await service.confirmRevision(f.employee, saved.id, {
      version: saved.rowVersion, contentHash: saved.draft!.contentHash, confirmed: true,
    });
    expect(submitted.revisions[0]?.references).toEqual(preview);
    await runtime.db.update(issues).set({ title: '提交后的来源变化', rowVersion: 3 }).where(eq(issues.id, issueId));
    expect((await service.getReport(f.employee, saved.id)).revisions[0]?.references).toEqual(preview);
    const amendment = await service.startAmendment(f.employee, submitted.id, {
      version: submitted.rowVersion, reason: '采用最新任务事实',
    });
    expect(amendment.draft?.references[0]).toMatchObject({ summary: '提交后的来源变化', sourceVersion: 3 });
    expect(amendment.revisions[0]?.references).toEqual(preview);
  });

  it('refreshes draft evidence explicitly and rejects the previous snapshot hash', async () => {
    const f = await fixture();
    const issueId = randomUUID();
    await runtime.db.insert(issues).values({
      id: issueId, tenantId: f.tenantId, teamId: f.teamId, projectId: f.projectId, title: '原任务快照',
    });
    const draft = await service.prepareDraft(f.employee, { kind: 'weekly', date: chinaToday() });
    const saved = await service.updateDraft(f.employee, draft.id, {
      version: draft.rowVersion, sections: emptySections, projectIds: [],
      references: [{ id: randomUUID(), kind: 'task', title: '任务快照', issueId, url: null }],
    });
    await runtime.db.update(issues).set({ title: '显式刷新的任务快照', rowVersion: 2 }).where(eq(issues.id, issueId));
    expect((await service.getReport(f.employee, saved.id)).draft?.references).toEqual(saved.draft!.references);
    const refreshed = await service.refreshEvidence(f.employee, saved.id, { version: saved.rowVersion });
    expect(refreshed.draft?.references[0]).toMatchObject({ summary: '显式刷新的任务快照', sourceVersion: 2 });
    await expect(service.confirmRevision(f.employee, saved.id, {
      version: refreshed.rowVersion, contentHash: saved.draft!.contentHash, confirmed: true,
    })).rejects.toMatchObject({ code: 'REPORT_CONFIRMATION_STALE' });
    const submitted = await service.confirmRevision(f.employee, refreshed.id, {
      version: refreshed.rowVersion, contentHash: refreshed.draft!.contentHash, confirmed: true,
    });
    expect(submitted.revisions[0]?.references).toEqual(refreshed.draft!.references);
  });

  it('hides amendment drafts and inaccessible task-source metadata from configured report readers', async () => {
    const f = await fixture();
    await configureCurrentPolicy(f);
    const issueId = randomUUID(), referenceId = randomUUID();
    await runtime.db.insert(issues).values({
      id: issueId, tenantId: f.tenantId, teamId: f.teamId, projectId: f.projectId, title: '仅项目成员可查的任务详情',
      status: 'backlog', createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z',
    });
    const draft = await service.prepareDraft(f.employee, { kind: 'daily', date: chinaToday() });
    const saved = await service.updateDraft(f.employee, draft.id, {
      version: draft.rowVersion, sections: { ...emptySections, progress: '已确认正文' }, projectIds: [],
      references: [{ id: referenceId, kind: 'task', title: '报告中的任务引用', issueId, url: null }],
    });
    const confirmed = await service.confirmRevision(f.employee, saved.id, { version: saved.rowVersion, contentHash: saved.draft!.contentHash, confirmed: true });
    const amendment = await service.startAmendment(f.employee, confirmed.id, { version: confirmed.rowVersion, reason: '补充说明' });
    await service.updateDraft(f.employee, amendment.id, {
      version: amendment.rowVersion, sections: { ...emptySections, progress: '未确认的修订正文' }, projectIds: [],
      references: [{ id: referenceId, kind: 'task', title: '报告中的任务引用', issueId, url: null }],
    });

    const reader = await service.getReport(f.reportManager, confirmed.id);
    expect(reader).toMatchObject({
      status: 'submitted', draft: null, rowVersion: 1, updatedAt: confirmed.revisions.at(-1)?.submittedAt,
    });
    expect(JSON.stringify(reader)).not.toContain('未确认的修订正文');
    expect(reader.revisions.at(-1)?.references).toEqual([]);

    const team = await service.listTeam(f.reportManager, { teamId: f.teamId, kind: 'daily', date: chinaToday(), page: 1, pageSize: 20 });
    const published = team.rows[0]?.report;
    expect(published).toMatchObject({
      hasDraft: false, rowVersion: 1, updatedAt: confirmed.revisions.at(-1)?.submittedAt,
    });
    expect(JSON.stringify(published)).not.toContain('未确认的修订正文');
    expect(published?.content.reason).toBeNull();
    expect(published?.content.references).toEqual([]);
  });

  it('supports personal draft, submission, policy history, and report-reader enforcement without Work', async () => {
    const f = await reportsOnlyFixture();
    const reportsOnly = new ReportService(runtime);
    await reportsOnly.saveSettings(f.admin, f.teamId, {
      version: 0, effectiveFrom: chinaToday(), memberIds: [f.employee.personId], managerIds: [f.reportManager.personId], rules: rules(),
    });
    expect(await reportsOnly.context(f.employee)).toMatchObject({
      enabled: true, workReferencesAvailable: false, projects: [],
    });

    const draft = await reportsOnly.prepareDraft(f.employee, { kind: 'daily', date: chinaToday() });
    const saved = await reportsOnly.updateDraft(f.employee, draft.id, {
      version: draft.rowVersion, sections: { ...emptySections, progress: '无项目依赖的报告正文' }, projectIds: [], references: [],
    });
    const submitted = await reportsOnly.confirmRevision(f.employee, saved.id, {
      version: saved.rowVersion, contentHash: saved.draft!.contentHash, confirmed: true,
    });

    expect((await reportsOnly.listMine(f.employee)).items.map(item => item.id)).toContain(submitted.id);
    expect((await reportsOnly.getReport(f.reportManager, submitted.id)).revisions.at(-1)?.sections.progress).toBe('无项目依赖的报告正文');
    await expect(reportsOnly.getReport(f.admin, submitted.id)).rejects.toMatchObject({ status: 403 });
  });

  it('keeps submitted body but redacts revoked project and task metadata for the author', async () => {
    const f = await fixture();
    const issueId = randomUUID();
    await runtime.db.insert(issues).values({
      id: issueId, tenantId: f.tenantId, teamId: f.teamId, projectId: f.projectId, title: '已撤权的任务标题',
      status: 'backlog', createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z',
    });
    const draft = await service.prepareDraft(f.employee, { kind: 'daily', date: chinaToday() });
    const saved = await service.updateDraft(f.employee, draft.id, {
      version: draft.rowVersion, sections: { ...emptySections, progress: '提交后正文仍可读取' }, projectIds: [f.projectId],
      references: [{ id: randomUUID(), kind: 'task', title: '不应泄露的任务元数据', issueId, url: null }],
    });
    const submitted = await service.confirmRevision(f.employee, saved.id, {
      version: saved.rowVersion, contentHash: saved.draft!.contentHash, confirmed: true,
    });
    await runtime.db.delete(roleGrants).where(and(
      eq(roleGrants.tenantId, f.tenantId),
      eq(roleGrants.personId, f.employee.personId),
    ));

    const redacted = await service.getReport(f.employee, submitted.id);
    expect(redacted).toMatchObject({ canEdit: false, projects: [] });
    expect(redacted.revisions.at(-1)?.sections.progress).toBe('提交后正文仍可读取');
    expect(redacted.revisions.at(-1)?.references).toEqual([]);
    expect(JSON.stringify(redacted)).not.toContain('已撤权的任务标题');
    expect(JSON.stringify(redacted)).not.toContain('不应泄露的任务元数据');
    expect(JSON.stringify(redacted)).not.toContain('仅作者可见项目');
  });

  it('preserves an unsaved redacted draft without returning a submission hash for hidden sources', async () => {
    const f = await fixture();
    const issueId = randomUUID();
    await runtime.db.insert(issues).values({
      id: issueId, tenantId: f.tenantId, teamId: f.teamId, projectId: f.projectId, title: '恢复后仍应存在的任务',
      status: 'backlog', createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z',
    });
    const draft = await service.prepareDraft(f.employee, { kind: 'daily', date: chinaToday() });
    const saved = await service.updateDraft(f.employee, draft.id, {
      version: draft.rowVersion, sections: emptySections, projectIds: [],
      references: [{ id: randomUUID(), kind: 'task', title: '草稿中的任务引用', issueId, url: null }],
    });
    await runtime.db.delete(roleGrants).where(and(
      eq(roleGrants.tenantId, f.tenantId),
      eq(roleGrants.personId, f.employee.personId),
    ));

    const hidden = await service.getReport(f.employee, saved.id);
    expect(hidden).toMatchObject({ canEdit: false, draft: { references: [] } });
    expect(hidden.draft?.contentHash).not.toBe(saved.draft?.contentHash);
    await expect(service.confirmRevision(f.employee, saved.id, {
      version: hidden.rowVersion, contentHash: hidden.draft!.contentHash, confirmed: true,
    })).rejects.toMatchObject({ status: 409 });

    await runtime.db.insert(roleGrants).values(projectGrant(f.tenantId, f.employee.personId, f.projectId, 'member'));
    const restored = await service.getReport(f.employee, saved.id);
    expect(restored).toMatchObject({ canEdit: true, draft: { references: [{ title: '草稿中的任务引用' }] } });
  });

});
