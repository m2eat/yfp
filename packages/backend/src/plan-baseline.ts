import { createHash } from 'node:crypto';
import {
  planBaselineApproveInputSchema,
  planBaselineCompareQuerySchema,
  planBaselinePreviewInputSchema,
  planBaselineScopeSchema,
  stableJson,
  type Actor,
  type PlanBaselineApproveInput,
  type PlanBaselineComparison,
  type PlanBaselineComparisonItem,
  type PlanBaselineCompareInput,
  type PlanBaselinePerson,
  type PlanBaselinePreview,
  type PlanBaselinePreviewInput,
  type PlanBaselineProject,
  type PlanBaselineScope,
  type PlanBaselineScopeInput,
  type PlanBaselineSummary,
  type PlanChangeView,
  type PlanDifferenceKind,
  type PlanItemSnapshot,
} from '@yfp/contracts';
import {
  allocations,
  auditEvents,
  baselineItems,
  issueDependencies,
  issues,
  people,
  planBaselines,
  planChanges,
  projects,
  tenants,
  type Runtime,
} from '@yfp/database';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { requireRetainedHistory } from './module-retention.js';
import {
  assertModuleTransaction,
  captureModuleInvocationSource,
  moduleReadDatabase,
  moduleTransaction,
  readModuleAvailability,
  withResultSettlementDatabase,
  type ModuleTransaction,
} from './module-admission.js';
import type { WorkService } from './work.js';

type BaselineDatabase = Runtime['db'] | ModuleTransaction;
type ScopeProjects = { scope: PlanBaselineScope; projects: PlanBaselineProject[] };
type CapturedScope = ScopeProjects & { items: PlanItemSnapshot[] };
type ChangeRow = {
  id: string;
  issueId: string;
  action: string;
  actorId: string;
  actorName: string | null;
  sourceEventId: string;
  occurredAt: string | Date;
  snapshot: PlanItemSnapshot;
};
type LifecycleEvents = {
  cancellations: Array<{ id: string; at: string }>;
  reopenings: Array<{ id: string; at: string }>;
  completions: Array<{ id: string; at: string }>;
};
type LifecycleEvidenceRow = {
  issueId: string;
  kind: 'cancellation' | 'reopening' | 'completion';
  sourceEventId: string;
  occurredAt: string | Date;
};
type ChangeStats = {
  changeCount: number;
  cancellationCount: number;
  reopeningCount: number;
  completionCount: number;
};
type ChangeStatsRow = {
  issueId: string;
  changeCount: unknown;
  cancellationCount: unknown;
  reopeningCount: unknown;
  completionCount: unknown;
};
type ComparisonCandidate = {
  issueId: string;
  original: PlanItemSnapshot | null;
  current: PlanItemSnapshot | null;
  changes: ChangeStats;
  differences: PlanDifferenceKind[];
};
type BaselineHeader = typeof planBaselines.$inferSelect;

const maxProjects = 200;
const maxItems = 2_000;
const maxVersions = 100;
const maxChangesPerItem = 100;
const differenceKinds: readonly PlanDifferenceKind[] = [
  'added', 'removed', 'scope', 'reassigned', 'rescheduled', 'allocation', 'estimate', 'review',
  'dependencies', 'acceptance', 'workflow', 'commitment', 'cancelled', 'reopened', 'completed',
];

/** Produces an approval candidate from the current, authorized ledger without retaining a client-supplied snapshot. */
export async function previewPlanBaseline(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  input: PlanBaselinePreviewInput,
): Promise<PlanBaselinePreview> {
  const parsed = planBaselinePreviewInputSchema.parse(input);
  return runtime.db.transaction(tx => withResultSettlementDatabase(runtime, tx, async () => {
    const db = moduleReadDatabase(runtime);
    const availability = await readModuleAvailability(runtime, actor.tenantId, db);
    const workModule = availability.items.find(item => item.id === 'work');
    if (!workModule || !workModule.available || !Number.isSafeInteger(workModule.epoch) || workModule.epoch < 1) {
      throw new DomainError(409, 'MODULE_NOT_AVAILABLE', '工作模块当前不可用');
    }

    const captured = await captureCurrentScope(work, actor, parsed.scope, db);
    const previous = await currentBaseline(db, actor.tenantId, scopeKey(captured.scope, actor.personId));
    assertExpectedBaseline(parsed.expectedBaselineId, previous?.id ?? null);
    const contentHash = baselineHash({
      scope: captured.scope,
      projects: captured.projects,
      items: captured.items,
      previousBaselineId: previous?.id ?? null,
      reason: parsed.reason,
      moduleEpoch: workModule.epoch,
    });
    const { asOf, timezone } = await clock(actor.tenantId, db);
    const visibleProjectIds = await readableProjectIds(work, actor);

    return {
      scope: captured.scope,
      expectedBaselineId: parsed.expectedBaselineId,
      reason: parsed.reason,
      contentHash,
      asOf,
      timezone,
      projects: captured.projects,
      total: captured.items.length,
      items: captured.items.map(item => redactSnapshot(item, visibleProjectIds)),
      notes: baselineNotes(captured.items.length),
    };
  }), { isolationLevel: 'repeatable read' });
}

/** Re-captures and hashes server facts under the same project locks that serialize all work writers. */
export async function approvePlanBaseline(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  input: PlanBaselineApproveInput,
): Promise<PlanBaselineSummary> {
  const parsed = planBaselineApproveInputSchema.parse(input);
  return moduleTransaction(runtime, actor, 'work', 'work.plan_baseline.approve', async tx => {
    const capturedInitial = await currentScopeProjects(work, actor, parsed.scope, tx);
    const projectsAfterLock = await lockScopeProjects(work, actor, capturedInitial.projects, tx);

    const key = scopeKey(capturedInitial.scope, actor.personId);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${actor.tenantId}:${key}`}, 0))`);
    const previous = await currentBaseline(tx, actor.tenantId, key, true);
    assertExpectedBaseline(parsed.expectedBaselineId, previous?.id ?? null);

    // The ordered project locks serialize the scoped ledger with normal project and issue writers.
    const captured: CapturedScope = {
      scope: capturedInitial.scope,
      projects: projectsAfterLock,
      items: await captureItems(tx, actor.tenantId, projectsAfterLock),
    };
    const sourceWatermark = await currentSourceWatermark(tx, actor.tenantId);
    const moduleEpoch = workEpoch(runtime, tx);
    const contentHash = baselineHash({
      scope: captured.scope,
      projects: captured.projects,
      items: captured.items,
      previousBaselineId: previous?.id ?? null,
      reason: parsed.reason,
      moduleEpoch,
    });
    if (contentHash !== parsed.contentHash) {
      throw new DomainError(409, 'PLAN_BASELINE_PREVIEW_STALE', '计划基线预览已变化，请重新核对后批准');
    }

    const { asOf: approvedAt } = await clock(actor.tenantId, tx);
    const version = (previous?.version ?? 0) + 1;
    const [baseline] = await tx.insert(planBaselines).values({
      tenantId: actor.tenantId,
      scopeKey: key,
      version,
      previousBaselineId: previous?.id ?? null,
      scope: captured.scope,
      projects: captured.projects,
      contentHash,
      reason: parsed.reason,
      approvedBy: actor.personId,
      approvedAt,
      itemCount: captured.items.length,
      sourceWatermark,
      moduleEpoch,
    }).returning();
    if (!baseline) throw new DomainError(500, 'PLAN_BASELINE_CREATE_FAILED', '计划基线未能保存');
    if (captured.items.length > 0) {
      await tx.insert(baselineItems).values(captured.items.map(snapshot => ({
        tenantId: actor.tenantId,
        baselineId: baseline.id,
        issueId: snapshot.issueId,
        snapshot,
      })));
    }
    await tx.insert(auditEvents).values({
      tenantId: actor.tenantId,
      actorId: actor.personId,
      action: 'baseline.approved',
      entityId: baseline.id,
      details: {
        baselineId: baseline.id,
        version: baseline.version,
        contentHash: baseline.contentHash,
        reason: baseline.reason,
        previousId: baseline.previousBaselineId,
      },
    });
    return summaryFor(baseline, await personFor(tx, actor.tenantId, actor.personId));
  });
}

/** Lists immutable versions for one selector after re-authorizing both the selected and every frozen project. */
export async function listPlanBaselines(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  scopeInput: PlanBaselineScopeInput,
): Promise<PlanBaselineSummary[]> {
  const scope = planBaselineScopeSchema.parse(scopeInput);
  return runtime.db.transaction(tx => withResultSettlementDatabase(runtime, tx, async () => {
    const db = moduleReadDatabase(runtime);
    await requireRetainedHistory(runtime, db, actor.tenantId, 'work');
    const rows = await db.select().from(planBaselines).where(and(
      eq(planBaselines.tenantId, actor.tenantId),
      eq(planBaselines.scopeKey, scopeKey(scope, actor.personId)),
    )).orderBy(desc(planBaselines.version)).limit(maxVersions + 1);
    if (rows.length > maxVersions) {
      throw new DomainError(409, 'PLAN_BASELINE_VERSION_LIMIT', '该范围的基线版本超过可读取上限，请缩小或归档范围');
    }
    if (rows.length === 0) {
      await currentScopeProjects(work, actor, scope, db);
      return [];
    }
    await requireFrozenProjects(work, actor, distinctProjects(rows));
    await currentScopeProjects(work, actor, scope, db, true);
    const approvers = await peopleForIds(db, actor.tenantId, rows.map(row => row.approvedBy));
    return rows.map(row => summaryFor(row, requiredPerson(approvers, row.approvedBy)));
  }), { isolationLevel: 'repeatable read' });
}

/** Compares original immutable snapshots with a fresh authorized scope and change records ordered by their bigint sequence. */
export async function comparePlanBaseline(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  baselineId: string,
  query: PlanBaselineCompareInput,
): Promise<PlanBaselineComparison> {
  const parsedQuery = planBaselineCompareQuerySchema.parse(query);
  return runtime.db.transaction(tx => withResultSettlementDatabase(runtime, tx, async () => {
    const db = moduleReadDatabase(runtime);
    await requireRetainedHistory(runtime, db, actor.tenantId, 'work');
    const [baseline] = await db.select().from(planBaselines).where(and(
      eq(planBaselines.tenantId, actor.tenantId),
      eq(planBaselines.id, baselineId),
    )).limit(1);
    if (!baseline) throw new DomainError(404, 'PLAN_BASELINE_NOT_FOUND', '计划基线不存在');

    const scope = planBaselineScopeSchema.parse(baseline.scope);
    const frozenProjects = baseline.projects as PlanBaselineProject[];
    await requireFrozenProjects(work, actor, frozenProjects);
    const current = await captureCurrentScope(work, actor, scope, db, true);
    const originalRows = await db.select({ issueId: baselineItems.issueId, snapshot: baselineItems.snapshot }).from(baselineItems)
      .where(and(eq(baselineItems.tenantId, actor.tenantId), eq(baselineItems.baselineId, baseline.id)))
      .orderBy(asc(baselineItems.issueId));
    const original = new Map(originalRows.map(row => [row.issueId, row.snapshot as PlanItemSnapshot]));
    const currentByIssue = new Map(current.items.map(item => [item.issueId, item]));
    const issueIds = [...new Set([...original.keys(), ...currentByIssue.keys()])].sort();
    const changeStats = await changeStatsFor(db, actor.tenantId, issueIds, baseline.sourceWatermark);
    const visibleProjectIds = await readableProjectIds(work, actor);
    const compared = issueIds.map(issueId => compareCandidate(
      issueId,
      original.get(issueId) ?? null,
      currentByIssue.get(issueId) ?? null,
      changeStats.get(issueId) ?? emptyChangeStats(),
    ));
    const counts = comparisonCounts(compared);
    const filtered = parsedQuery.changedOnly ? compared.filter(hasComparisonChange) : compared;
    const start = (parsedQuery.page - 1) * parsedQuery.pageSize;
    const pageCandidates = filtered.slice(start, start + parsedQuery.pageSize);
    const pageIssueIds = pageCandidates.map(item => item.issueId);
    const [changeEvidence, lifecycleEvidence] = await Promise.all([
      changeEvidenceFor(db, actor.tenantId, pageIssueIds, baseline.sourceWatermark),
      lifecycleEvidenceFor(db, actor.tenantId, pageIssueIds, baseline.sourceWatermark),
    ]);
    const page = pageCandidates.map(item => comparisonItem(
      item,
      changeEvidence.get(item.issueId) ?? [],
      lifecycleEvidence.get(item.issueId) ?? emptyLifecycleEvents(),
      visibleProjectIds,
    ));
    const approver = await personFor(db, actor.tenantId, baseline.approvedBy);
    const { asOf, timezone } = await clock(actor.tenantId, db);

    return {
      baseline: summaryFor(baseline, approver),
      asOf,
      timezone,
      currentProjects: current.projects,
      total: filtered.length,
      page: parsedQuery.page,
      pageSize: parsedQuery.pageSize,
      changedOnly: parsedQuery.changedOnly,
      counts,
      items: page,
      notes: [
        '原始数据是已批准的不可变基线；当前范围按本次读取者的项目负责人权限重新解析，不沿用审批人的授权范围。',
        '取消、重开和完成仅列出基线后真实审计事件；总数覆盖全部历史，eventsTruncated 时数组仅为前 100 条生命周期事件证据。',
        '受限依赖以受限标记显示，不能据此推断关联任务或项目标识。',
      ],
    };
  }), { isolationLevel: 'repeatable read' });
}

/** Persists the post-command ledger state only after the source audit event is durably inserted in the same work transaction. */
export async function recordPlanChange(
  tx: ModuleTransaction,
  actor: Actor,
  action: string,
  entityId: string,
  details: Record<string, unknown>,
  sourceEventId: string,
): Promise<void> {
  assertModuleTransaction(tx, actor.tenantId, 'work');
  const issueId = issueForAudit(action, entityId, details);
  if (!issueId) return;
  const [issue] = await tx.select({ id: issues.id, projectId: issues.projectId }).from(issues).where(and(
    eq(issues.tenantId, actor.tenantId),
    eq(issues.id, issueId),
  )).limit(1);
  if (!issue || !await baselineCoversIssue(tx, actor.tenantId, issue.id, issue.projectId)) return;
  const [audit] = await tx.select({
    actorId: auditEvents.actorId,
    action: auditEvents.action,
    entityId: auditEvents.entityId,
    occurredAt: auditEvents.createdAt,
  }).from(auditEvents).where(and(
    eq(auditEvents.tenantId, actor.tenantId),
    eq(auditEvents.id, sourceEventId),
  )).limit(1);
  if (!audit || audit.actorId !== actor.personId || audit.action !== action || audit.entityId !== entityId) {
    throw new DomainError(409, 'PLAN_CHANGE_AUDIT_MISSING', '计划变更必须引用同一事务中已写入的审计事件');
  }

  const [snapshot] = await captureItems(tx, actor.tenantId, [{ id: issue.projectId, name: '', rowVersion: 0 }], issue.id);
  if (!snapshot) throw new DomainError(409, 'PLAN_CHANGE_SNAPSHOT_MISSING', '计划变更缺少当前任务快照');
  await tx.insert(planChanges).values({
    tenantId: actor.tenantId,
    issueId: issue.id,
    projectId: issue.projectId,
    sourceEventId,
    action,
    actorId: audit.actorId,
    occurredAt: audit.occurredAt,
    snapshot,
  }).onConflictDoNothing({ target: [planChanges.tenantId, planChanges.sourceEventId] });
}

async function captureCurrentScope(
  work: WorkService,
  actor: Actor,
  scopeInput: PlanBaselineScope,
  db: BaselineDatabase,
  allowEmpty = false,
): Promise<CapturedScope> {
  const scopeProjects = await currentScopeProjects(work, actor, scopeInput, db, allowEmpty);
  return { ...scopeProjects, items: await captureItems(db, actor.tenantId, scopeProjects.projects) };
}

async function currentScopeProjects(
  work: WorkService,
  actor: Actor,
  scopeInput: PlanBaselineScope,
  db: BaselineDatabase,
  allowEmpty = false,
): Promise<ScopeProjects> {
  const scope = planBaselineScopeSchema.parse(scopeInput);
  const managed = (await work.listManagedProjects(actor)).filter(project => !project.archived);
  if (scope.scope === 'managed') return { scope, projects: planProjects(managed) };
  if (scope.scope === 'team') {
    const selected = managed.filter(project => project.teamId === scope.teamId);
    if (selected.length === 0 && !allowEmpty) {
      throw new DomainError(403, 'PLAN_BASELINE_TEAM_SCOPE_DENIED', '请求的团队范围无效或无权访问');
    }
    return { scope, projects: planProjects(selected) };
  }
  const root = managed.find(project => project.id === scope.projectId);
  if (!root) {
    if (allowEmpty) return { scope, projects: [] };
    throw new DomainError(403, 'PLAN_BASELINE_PROJECT_SCOPE_DENIED', '请求的项目范围无效或无权访问');
  }
  if (!scope.includeDescendants) return { scope, projects: planProjects([root]) };

  const graph = await db.select({ id: projects.id, parentId: projects.parentId }).from(projects)
    .where(eq(projects.tenantId, actor.tenantId));
  const parents = new Map(graph.map(project => [project.id, project.parentId]));
  return { scope, projects: planProjects(managed.filter(project => isDescendant(project.id, root.id, parents))) };
}

function planProjects(rows: Array<{ id: string; name: string; rowVersion: number }>): PlanBaselineProject[] {
  if (rows.length > maxProjects) throw new DomainError(409, 'PLAN_BASELINE_PROJECT_LIMIT', '计划基线项目数超过 200，不能截断创建');
  return rows.map(row => ({ id: row.id, name: row.name, rowVersion: row.rowVersion })).sort((left, right) => left.id.localeCompare(right.id));
}

function isDescendant(candidate: string, root: string, parents: Map<string, string | null>): boolean {
  let current: string | null | undefined = candidate;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    if (current === root) return true;
    seen.add(current);
    current = parents.get(current);
  }
  return false;
}

async function lockScopeProjects(
  work: WorkService,
  actor: Actor,
  scopeProjects: PlanBaselineProject[],
  tx: ModuleTransaction,
): Promise<PlanBaselineProject[]> {
  const locked: PlanBaselineProject[] = [];
  for (const project of scopeProjects) {
    const authorization = await work.requireWritableProject(actor, project.id, true, tx);
    locked.push({
      id: authorization.project.id,
      name: authorization.project.name,
      rowVersion: authorization.project.rowVersion,
    });
  }
  return locked;
}

async function captureItems(
  db: BaselineDatabase,
  tenantId: string,
  scopeProjects: PlanBaselineProject[],
  onlyIssueId?: string,
): Promise<PlanItemSnapshot[]> {
  const projectIds = scopeProjects.map(project => project.id);
  if (projectIds.length === 0) return [];
  const rows = await db.select({
    issue: issues,
    projectName: projects.name,
    projectParentId: projects.parentId,
    projectArchived: projects.archived,
  }).from(issues)
    .innerJoin(projects, and(eq(projects.tenantId, issues.tenantId), eq(projects.id, issues.projectId)))
    .where(and(
      eq(issues.tenantId, tenantId),
      inArray(issues.projectId, projectIds),
      onlyIssueId ? eq(issues.id, onlyIssueId) : undefined,
    )).orderBy(asc(issues.id)).limit(maxItems + 1);
  if (!onlyIssueId && rows.length > maxItems) {
    throw new DomainError(409, 'PLAN_BASELINE_ITEM_LIMIT', '计划基线任务数超过 2000，不能截断创建');
  }
  if (rows.length === 0) return [];
  const issueIds = rows.map(row => row.issue.id);
  const personIds = [...new Set(rows.flatMap(row => [
    row.issue.ownerId, row.issue.assigneeId, row.issue.reviewerId, row.issue.acceptorId,
  ]).filter((id): id is string => id !== null))];
  const [personRows, allocationRows, dependencyRows] = await Promise.all([
    peopleForIds(db, tenantId, personIds),
    db.select().from(allocations).where(and(eq(allocations.tenantId, tenantId), inArray(allocations.issueId, issueIds))),
    db.select({ issueId: issueDependencies.issueId, issueIdDependency: issueDependencies.dependsOnIssueId, projectId: issues.projectId, kind: issueDependencies.kind })
      .from(issueDependencies).innerJoin(issues, and(
        eq(issues.tenantId, issueDependencies.tenantId),
        eq(issues.id, issueDependencies.dependsOnIssueId),
      )).where(and(eq(issueDependencies.tenantId, tenantId), inArray(issueDependencies.issueId, issueIds))),
  ]);
  const allocationByIssue = new Map(allocationRows.map(row => [row.issueId, row]));
  const dependenciesByIssue = new Map<string, PlanItemSnapshot['dependencies']>();
  for (const dependency of dependencyRows) {
    const list = dependenciesByIssue.get(dependency.issueId) ?? [];
    list.push({ issueId: dependency.issueIdDependency, projectId: dependency.projectId, kind: dependency.kind, restricted: false });
    dependenciesByIssue.set(dependency.issueId, list);
  }
  return rows.map(({ issue, projectName, projectParentId, projectArchived }) => ({
    issueId: issue.id,
    projectId: issue.projectId,
    projectName,
    projectParentId,
    projectParentRestricted: false,
    projectArchived,
    title: issue.title,
    body: issue.body,
    acceptance: issue.acceptance,
    acceptanceVersion: issue.rowVersion,
    acceptanceHash: sha256(issue.acceptance),
    kind: issue.kind,
    priority: issue.priority,
    owner: personForSnapshot(personRows, issue.ownerId),
    assignee: personForSnapshot(personRows, issue.assigneeId),
    reviewer: personForSnapshot(personRows, issue.reviewerId),
    acceptor: personForSnapshot(personRows, issue.acceptorId),
    estimateHours: issue.estimateHours,
    targetDate: issue.targetDate,
    plannedStart: issue.plannedStart,
    plannedEnd: issue.plannedEnd,
    proposedDueAt: issue.proposedDueAt,
    committedDueAt: issue.committedDueAt,
    allocation: allocationByIssue.get(issue.id) ? {
      personId: allocationByIssue.get(issue.id)!.personId,
      weekStart: allocationByIssue.get(issue.id)!.weekStart,
      hours: allocationByIssue.get(issue.id)!.hours,
      state: allocationByIssue.get(issue.id)!.state,
    } : null,
    dependencies: (dependenciesByIssue.get(issue.id) ?? []).sort(dependencyOrder),
    workflow: issue.workflow,
    status: issue.status,
    assignmentStatus: issue.assignmentStatus,
    rowVersion: issue.rowVersion,
    actualStartedAt: issue.actualStartedAt,
    actualCompletedAt: issue.actualCompletedAt,
  }));
}

async function readableProjectIds(work: WorkService, actor: Actor): Promise<Set<string>> {
  return new Set((await work.listProjects(actor)).map(project => project.id));
}

async function requireFrozenProjects(
  work: WorkService,
  actor: Actor,
  frozenProjects: PlanBaselineProject[],
): Promise<void> {
  for (const project of [...frozenProjects].sort((left, right) => left.id.localeCompare(right.id))) {
    try {
      await work.requireProject(actor, project.id, true);
    } catch (error) {
      if (error instanceof DomainError && ['PROJECT_NOT_FOUND', 'PROJECT_ACCESS_DENIED', 'MANAGER_ROLE_REQUIRED'].includes(error.code)) {
        throw new DomainError(403, 'PLAN_BASELINE_ORIGINAL_SCOPE_DENIED', '已失去原始计划范围的负责人权限');
      }
      throw error;
    }
  }
}

async function currentBaseline(
  db: BaselineDatabase,
  tenantId: string,
  key: string,
  lock = false,
): Promise<BaselineHeader | null> {
  const query = db.select().from(planBaselines).where(and(
    eq(planBaselines.tenantId, tenantId),
    eq(planBaselines.scopeKey, key),
  )).orderBy(desc(planBaselines.version)).limit(1);
  const [baseline] = lock ? await query.for('update') : await query;
  return baseline ?? null;
}

async function currentSourceWatermark(db: BaselineDatabase, tenantId: string): Promise<bigint> {
  const [row] = await db.select({ value: sql<string>`coalesce(max(${planChanges.sequence}), 0)::text` }).from(planChanges)
    .where(eq(planChanges.tenantId, tenantId));
  return BigInt(row?.value ?? '0');
}

function workEpoch(runtime: Runtime, tx: ModuleTransaction): number {
  const epoch = captureModuleInvocationSource(runtime, tx, 'work').bindings.get('work')?.epoch;
  if (!Number.isSafeInteger(epoch) || !epoch || epoch < 1) {
    throw new DomainError(409, 'MODULE_EPOCH_CHANGED', '工作模块当前执行版本不可用；请重新核对后再操作');
  }
  return epoch;
}

function scopeKey(scope: PlanBaselineScope, approverId: string): string {
  return stableJson({ scope, approverId });
}

function baselineHash(input: {
  scope: PlanBaselineScope;
  projects: PlanBaselineProject[];
  items: PlanItemSnapshot[];
  previousBaselineId: string | null;
  reason: string;
  moduleEpoch: number;
}): string {
  return sha256(stableJson({
    scope: input.scope,
    projects: input.projects,
    items: input.items,
    previousBaselineId: input.previousBaselineId,
    reason: input.reason,
    moduleEpoch: input.moduleEpoch,
  }));
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function assertExpectedBaseline(expected: string | null, actual: string | null): void {
  if (expected !== actual) {
    throw new DomainError(409, 'PLAN_BASELINE_VERSION_CONFLICT', '基线版本已变化，请重新生成预览');
  }
}

function personForSnapshot(rows: Map<string, PlanBaselinePerson>, id: string | null): PlanBaselinePerson | null {
  if (id === null) return null;
  const person = rows.get(id);
  if (!person) throw new DomainError(409, 'PLAN_BASELINE_PERSON_MISSING', '计划快照引用的人员已不可用');
  return person;
}

async function peopleForIds(db: BaselineDatabase, tenantId: string, ids: string[]): Promise<Map<string, PlanBaselinePerson>> {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return new Map();
  const rows = await db.select({ id: people.id, name: people.name }).from(people).where(and(
    eq(people.tenantId, tenantId), inArray(people.id, uniqueIds),
  ));
  return new Map(rows.map(person => [person.id, person]));
}

async function personFor(db: BaselineDatabase, tenantId: string, id: string): Promise<PlanBaselinePerson> {
  return requiredPerson(await peopleForIds(db, tenantId, [id]), id);
}

function requiredPerson(peopleById: Map<string, PlanBaselinePerson>, id: string): PlanBaselinePerson {
  const person = peopleById.get(id);
  if (!person) throw new DomainError(409, 'PLAN_BASELINE_PERSON_MISSING', '计划基线审批人已不可用');
  return person;
}


function summaryFor(row: BaselineHeader, approvedBy: PlanBaselinePerson): PlanBaselineSummary {
  return {
    id: row.id,
    version: row.version,
    previousBaselineId: row.previousBaselineId,
    scope: planBaselineScopeSchema.parse(row.scope),
    projects: row.projects as PlanBaselineProject[],
    contentHash: row.contentHash,
    reason: row.reason,
    approvedBy,
    approvedAt: toIso(row.approvedAt),
    itemCount: row.itemCount,
  };
}

function distinctProjects(rows: BaselineHeader[]): PlanBaselineProject[] {
  const byId = new Map<string, PlanBaselineProject>();
  for (const row of rows) {
    for (const project of row.projects as PlanBaselineProject[]) byId.set(project.id, project);
  }
  return [...byId.values()];
}

function redactSnapshot(snapshot: PlanItemSnapshot, readableProjectIds: Set<string>): PlanItemSnapshot {
  const projectParentRestricted = snapshot.projectParentRestricted
    || Boolean(snapshot.projectParentId && !readableProjectIds.has(snapshot.projectParentId));
  return {
    ...snapshot,
    projectParentId: projectParentRestricted ? null : snapshot.projectParentId,
    projectParentRestricted,
    dependencies: snapshot.dependencies.map(dependency => {
      if (dependency.restricted || !dependency.projectId || !readableProjectIds.has(dependency.projectId)) {
        return { issueId: null, projectId: null, kind: dependency.kind, restricted: true };
      }
      return { ...dependency, restricted: false };
    }),
  };
}

function dependencyOrder(left: PlanItemSnapshot['dependencies'][number], right: PlanItemSnapshot['dependencies'][number]): number {
  return left.kind.localeCompare(right.kind) || (left.projectId ?? '').localeCompare(right.projectId ?? '') || (left.issueId ?? '').localeCompare(right.issueId ?? '');
}

async function clock(tenantId: string, db: BaselineDatabase): Promise<{ asOf: string; timezone: string }> {
  const [row] = await db.select({ asOf: sql<string>`now()`, timezone: tenants.timezone }).from(tenants)
    .where(eq(tenants.id, tenantId));
  if (!row) throw new DomainError(403, 'TENANT_UNAVAILABLE', '当前租户不可用');
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: row.timezone }).format();
  } catch {
    throw new DomainError(409, 'TENANT_TIMEZONE_INVALID', '租户业务时区无效，不能读取计划基线');
  }
  return { asOf: new Date(row.asOf).toISOString(), timezone: row.timezone };
}

function baselineNotes(itemCount: number): string[] {
  return [
    `预览包含当前授权范围内的全部 ${itemCount} 个任务；分析筛选条件不会缩小基线范围。`,
    '批准时会在同一事务内重新读取任务、分配、依赖和承诺；任何变化都会要求重新预览。',
    '受限依赖不会出现在返回快照的标识字段中，但批准哈希始终按完整服务器快照计算。',
  ];
}

function issueForAudit(action: string, entityId: string, details: Record<string, unknown>): string | null {
  if (action.startsWith('issue.') || action === 'assignment.responded' || action === 'code_review.linked' || action === 'code_review.unlinked') return entityId;
  if (action === 'proposal.approved' || action === 'intake.accepted') {
    return typeof details.issueId === 'string' ? details.issueId : null;
  }
  return null;
}

async function baselineCoversIssue(db: BaselineDatabase, tenantId: string, issueId: string, projectId: string): Promise<boolean> {
  const [itemMatch, projectMatch] = await Promise.all([
    db.select({ baselineId: baselineItems.baselineId }).from(baselineItems).where(and(
      eq(baselineItems.tenantId, tenantId), eq(baselineItems.issueId, issueId),
    )).limit(1),
    db.select({ id: planBaselines.id }).from(planBaselines).where(and(
      eq(planBaselines.tenantId, tenantId),
      sql`${planBaselines.projects} @> ${JSON.stringify([{ id: projectId }])}::jsonb`,
    )).limit(1),
  ]);
  return itemMatch.length > 0 || projectMatch.length > 0;
}

async function changeStatsFor(
  db: BaselineDatabase,
  tenantId: string,
  issueIds: string[],
  sourceWatermark: bigint,
): Promise<Map<string, ChangeStats>> {
  if (issueIds.length === 0) return new Map();
  const result = await db.execute<ChangeStatsRow>(sql`
    select c.issue_id as "issueId",
      count(*) as "changeCount",
      count(*) filter (where c.action = 'issue.transitioned' and c.snapshot ->> 'status' = 'cancelled') as "cancellationCount",
      count(*) filter (where c.action = 'issue.reopened') as "reopeningCount",
      count(*) filter (where c.action = 'issue.transitioned' and c.snapshot ->> 'status' = 'done') as "completionCount"
    from plan_changes c
    where c.tenant_id = ${tenantId}
      and c.issue_id = any(${sql.param(issueIds)}::uuid[])
      and c.sequence > ${sourceWatermark}::bigint
    group by c.issue_id
  `);
  return new Map(result.rows.map(row => [row.issueId, {
    changeCount: databaseCount(row.changeCount),
    cancellationCount: databaseCount(row.cancellationCount),
    reopeningCount: databaseCount(row.reopeningCount),
    completionCount: databaseCount(row.completionCount),
  }]));
}

function emptyChangeStats(): ChangeStats {
  return { changeCount: 0, cancellationCount: 0, reopeningCount: 0, completionCount: 0 };
}

function databaseCount(value: unknown): number {
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new DomainError(500, 'PLAN_CHANGE_COUNT_INVALID', '计划变更计数无效');
  }
  return count;
}

async function changeEvidenceFor(
  db: BaselineDatabase,
  tenantId: string,
  issueIds: string[],
  sourceWatermark: bigint,
): Promise<Map<string, ChangeRow[]>> {
  if (issueIds.length === 0) return new Map();
  const result = await db.execute<ChangeRow>(sql`
    with ranked as (
      select c.id, c.issue_id as "issueId", c.action, c.actor_id as "actorId", p.name as "actorName",
        c.source_event_id as "sourceEventId", c.occurred_at as "occurredAt", c.snapshot, c.sequence,
        row_number() over (partition by c.issue_id order by c.sequence asc) as ordinal
      from plan_changes c
      inner join people p on p.tenant_id = c.tenant_id and p.id = c.actor_id
      where c.tenant_id = ${tenantId}
        and c.issue_id = any(${sql.param(issueIds)}::uuid[])
        and c.sequence > ${sourceWatermark}::bigint
    )
    select id, "issueId", action, "actorId", "actorName", "sourceEventId", "occurredAt", snapshot
    from ranked where ordinal <= ${maxChangesPerItem}
    order by "issueId", sequence asc
  `);
  const byIssue = new Map<string, ChangeRow[]>();
  for (const row of result.rows) {
    const list = byIssue.get(row.issueId) ?? [];
    list.push(row);
    byIssue.set(row.issueId, list);
  }
  return byIssue;
}

async function lifecycleEvidenceFor(
  db: BaselineDatabase,
  tenantId: string,
  issueIds: string[],
  sourceWatermark: bigint,
): Promise<Map<string, LifecycleEvents>> {
  if (issueIds.length === 0) return new Map();
  const result = await db.execute<LifecycleEvidenceRow>(sql`
    with lifecycle as (
      select c.issue_id as "issueId",
        case
          when c.action = 'issue.transitioned' and c.snapshot ->> 'status' = 'cancelled' then 'cancellation'
          when c.action = 'issue.reopened' then 'reopening'
          when c.action = 'issue.transitioned' and c.snapshot ->> 'status' = 'done' then 'completion'
        end as kind,
        c.source_event_id as "sourceEventId", c.occurred_at as "occurredAt", c.sequence
      from plan_changes c
      where c.tenant_id = ${tenantId}
        and c.issue_id = any(${sql.param(issueIds)}::uuid[])
        and c.sequence > ${sourceWatermark}::bigint
        and (
          (c.action = 'issue.transitioned' and c.snapshot ->> 'status' in ('cancelled', 'done'))
          or c.action = 'issue.reopened'
        )
    ), ranked as (
      select *, row_number() over (partition by "issueId" order by sequence asc) as ordinal
      from lifecycle
    )
    select "issueId", kind, "sourceEventId", "occurredAt"
    from ranked where ordinal <= ${maxChangesPerItem}
    order by "issueId", sequence asc
  `);
  const byIssue = new Map<string, LifecycleEvents>();
  for (const row of result.rows) {
    const events = byIssue.get(row.issueId) ?? emptyLifecycleEvents();
    const event = { id: row.sourceEventId, at: toIso(row.occurredAt) };
    if (row.kind === 'cancellation') events.cancellations.push(event);
    if (row.kind === 'reopening') events.reopenings.push(event);
    if (row.kind === 'completion') events.completions.push(event);
    byIssue.set(row.issueId, events);
  }
  return byIssue;
}

function emptyLifecycleEvents(): LifecycleEvents {
  return { cancellations: [], reopenings: [], completions: [] };
}

function compareCandidate(
  issueId: string,
  original: PlanItemSnapshot | null,
  current: PlanItemSnapshot | null,
  changes: ChangeStats,
): ComparisonCandidate {
  return { issueId, original, current, changes, differences: differencesFor(original, current, changes) };
}

function comparisonItem(
  candidate: ComparisonCandidate,
  changeRows: ChangeRow[],
  lifecycle: LifecycleEvents,
  readableProjectIds: Set<string>,
): PlanBaselineComparisonItem {
  const { original, current, changes } = candidate;
  return {
    issueId: candidate.issueId,
    original: original ? redactSnapshot(original, readableProjectIds) : null,
    current: current ? redactSnapshot(current, readableProjectIds) : null,
    differences: candidate.differences,
    actual: {
      status: current?.status ?? null,
      startedAt: current?.actualStartedAt ?? null,
      completedAt: current?.actualCompletedAt ?? null,
      completionVarianceSeconds: completionVariance(original, current),
      cancellations: lifecycle.cancellations,
      reopenings: lifecycle.reopenings,
      completions: lifecycle.completions,
      cancellationCount: changes.cancellationCount,
      reopeningCount: changes.reopeningCount,
      completionCount: changes.completionCount,
      eventsTruncated: changes.cancellationCount !== lifecycle.cancellations.length
        || changes.reopeningCount !== lifecycle.reopenings.length
        || changes.completionCount !== lifecycle.completions.length,
    },
    changes: changeRows.map(row => changeView(row, readableProjectIds)),
    changesTruncated: changes.changeCount > maxChangesPerItem,
  };
}

function differencesFor(
  original: PlanItemSnapshot | null,
  current: PlanItemSnapshot | null,
  changes: ChangeStats,
): PlanDifferenceKind[] {
  const differences: PlanDifferenceKind[] = [];
  if (!original && current) {
    differences.push('added');
  } else if (original && !current) {
    differences.push('removed');
  } else if (original && current) {
    if (
      original.projectId !== current.projectId
      || original.projectName !== current.projectName
      || original.projectParentId !== current.projectParentId
      || original.projectArchived !== current.projectArchived
      || !sameValues(original, current, ['title', 'body', 'kind', 'priority'])
    ) differences.push('scope');
    if (!samePerson(original.owner, current.owner) || !samePerson(original.assignee, current.assignee)) differences.push('reassigned');
    if (!sameValues(original, current, ['targetDate', 'plannedStart', 'plannedEnd', 'proposedDueAt'])) differences.push('rescheduled');
    if (!sameValue(original.allocation, current.allocation)) differences.push('allocation');
    if (original.estimateHours !== current.estimateHours) differences.push('estimate');
    if (!samePerson(original.reviewer, current.reviewer) || !samePerson(original.acceptor, current.acceptor)) differences.push('review');
    if (!sameDependencies(original.dependencies, current.dependencies)) differences.push('dependencies');
    if (original.acceptanceHash !== current.acceptanceHash) differences.push('acceptance');
    if (!sameValue(original.workflow, current.workflow)) differences.push('workflow');
    if (!sameValues(original, current, ['committedDueAt', 'assignmentStatus'])) differences.push('commitment');
  }
  if (changes.cancellationCount > 0) differences.push('cancelled');
  if (changes.reopeningCount > 0) differences.push('reopened');
  if (changes.completionCount > 0) differences.push('completed');
  return differences;
}

function samePerson(left: PlanBaselinePerson | null, right: PlanBaselinePerson | null): boolean {
  return left?.id === right?.id;
}

function sameValues(
  left: PlanItemSnapshot,
  right: PlanItemSnapshot,
  keys: readonly (keyof PlanItemSnapshot)[],
): boolean {
  return keys.every(key => left[key] === right[key]);
}

function sameValue(left: unknown, right: unknown): boolean {
  return stableJson(left) === stableJson(right);
}

function sameDependencies(left: PlanItemSnapshot['dependencies'], right: PlanItemSnapshot['dependencies']): boolean {
  return stableJson([...left].sort(dependencyOrder)) === stableJson([...right].sort(dependencyOrder));
}

function changeView(row: ChangeRow, readableProjectIds: Set<string>): PlanChangeView {
  return {
    id: row.id,
    action: row.action,
    at: toIso(row.occurredAt),
    actor: row.actorName === null ? null : { id: row.actorId, name: row.actorName },
    sourceEventId: row.sourceEventId,
    snapshot: redactSnapshot(row.snapshot, readableProjectIds),
  };
}

function toIso(value: string | Date): string {
  const timestamp = new Date(value instanceof Date ? value.getTime() : value);
  if (!Number.isFinite(timestamp.getTime())) {
    throw new DomainError(500, 'PLAN_HISTORY_TIMESTAMP_INVALID', '计划历史时间无效');
  }
  return timestamp.toISOString();
}

function completionVariance(original: PlanItemSnapshot | null, current: PlanItemSnapshot | null): number | null {
  if (!original?.committedDueAt || !current?.actualCompletedAt) return null;
  const completed = Date.parse(current.actualCompletedAt);
  const due = Date.parse(original.committedDueAt);
  return Number.isFinite(completed) && Number.isFinite(due) ? Math.floor((completed - due) / 1_000) : null;
}

function comparisonCounts(items: ComparisonCandidate[]): Record<PlanDifferenceKind | 'all' | 'changed', number> {
  const counts = Object.fromEntries(['all', 'changed', ...differenceKinds].map(kind => [kind, 0])) as Record<PlanDifferenceKind | 'all' | 'changed', number>;
  counts.all = items.length;
  for (const item of items) {
    if (hasComparisonChange(item)) counts.changed += 1;
    for (const difference of item.differences) counts[difference] += 1;
  }
  return counts;
}

function hasComparisonChange(item: ComparisonCandidate): boolean {
  return item.differences.length > 0 || item.changes.changeCount > 0;
}
