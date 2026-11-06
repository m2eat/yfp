import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import {
  allocations, auditEvents, baselineItems, capacityWindows, closeRuntime, createRuntime,
  issueCommitments, issueDependencies, issues, memberships, notificationDeliveries, notifications,
  people, planBaselines, planChanges, projects, proposals, roleGrants, teams, tenants,
  tenantModuleBindings, tenantHistoryPolicies, tenantPurgePlans, type Runtime,
} from '@yfp/database';
import { workScenarioDefaults, type Actor, type PlanBaselineScopeInput } from '@yfp/contracts';
import { WorkService } from '../src/work.js';
import { NotificationService } from '../src/notifications.js';
import { ModuleRetentionService } from '../src/module-retention.js';
import { AdministrationService } from '../src/administration.js';
import { createWorkNotificationSourceOwner } from '../src/notification-source-owners.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState, provisionTestModules } from './module-fixtures.js';

let runtime: Runtime;
let work: WorkService;
const fixtureTenants = new Set<string>();
const weekStart = '2026-02-02';
const nextWeek = '2026-02-09';
type Fixture = {
  tenantId: string; teamId: string; rootId: string; childId: string; hiddenId: string;
  manager: Actor; member: Actor; administrator: Actor;
};
beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') throw new Error('Use isolated /yfp_test');
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  const notifications = new NotificationService(runtime);
  work = new WorkService(runtime, notifications);
  notifications.registerSourceOwner(createWorkNotificationSourceOwner(work));
  notifications.sealSourceOwners();
}, 30_000);
afterEach(async () => {
  for (const tenantId of fixtureTenants) await runtime.db.transaction(async tx => {
    await tx.delete(tenantPurgePlans).where(eq(tenantPurgePlans.tenantId, tenantId));
    await tx.delete(tenantHistoryPolicies).where(eq(tenantHistoryPolicies.tenantId, tenantId));
    await clearTestModuleState(tx, tenantId);
    await tx.delete(notificationDeliveries).where(eq(notificationDeliveries.tenantId, tenantId));
    await tx.delete(notifications).where(eq(notifications.tenantId, tenantId));
    await tx.delete(planChanges).where(eq(planChanges.tenantId, tenantId));
    await tx.delete(baselineItems).where(eq(baselineItems.tenantId, tenantId));
    await tx.delete(planBaselines).where(eq(planBaselines.tenantId, tenantId));
    await tx.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
    await tx.delete(proposals).where(eq(proposals.tenantId, tenantId));
    await tx.delete(issueDependencies).where(eq(issueDependencies.tenantId, tenantId));
    await tx.delete(issueCommitments).where(eq(issueCommitments.tenantId, tenantId));
    await tx.delete(allocations).where(eq(allocations.tenantId, tenantId));
    await tx.delete(issues).where(eq(issues.tenantId, tenantId));
    await tx.delete(capacityWindows).where(eq(capacityWindows.tenantId, tenantId));
    await tx.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
    await tx.delete(memberships).where(eq(memberships.tenantId, tenantId));
    await tx.delete(projects).where(eq(projects.tenantId, tenantId));
    await tx.delete(people).where(eq(people.tenantId, tenantId));
    await tx.delete(teams).where(eq(teams.tenantId, tenantId));
    await tx.delete(tenants).where(eq(tenants.id, tenantId));
  });
  fixtureTenants.clear();
});
afterAll(async () => { if (runtime) await closeRuntime(runtime); });

async function fixture(): Promise<Fixture> {
  const tenantId = randomUUID(), teamId = randomUUID(), rootId = randomUUID(), childId = randomUUID(), hiddenId = randomUUID();
  const manager = { tenantId, personId: randomUUID() }, member = { tenantId, personId: randomUUID() }, administrator = { tenantId, personId: randomUUID() };
  fixtureTenants.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '基线隔离测试', feishuTenantKey: `baseline_${tenantId}`, timezone: 'Asia/Shanghai' });
  await provisionTestModules(runtime, tenantId);
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '计划团队' });
  await runtime.db.insert(people).values([
    { id: manager.personId, tenantId, name: '管理者' }, { id: member.personId, tenantId, name: '执行者' }, { id: administrator.personId, tenantId, name: '组织管理员' },
  ]);
  await runtime.db.insert(projects).values({ id: rootId, tenantId, teamId, name: '原始范围' });
  await runtime.db.insert(projects).values([
    { id: childId, tenantId, teamId, parentId: rootId, name: '独立获准子项目' },
    { id: hiddenId, tenantId, teamId, parentId: rootId, name: '隐藏项目不可泄露' },
  ]);
  await runtime.db.insert(memberships).values([rootId, childId].flatMap(projectId => [manager, member].map(actor => ({ tenantId, projectId, personId: actor.personId, duties: ['executor', 'reviewer', 'acceptor'] as Array<'executor' | 'reviewer' | 'acceptor'> }))));
  await runtime.db.insert(roleGrants).values([
    ...[rootId, childId].flatMap(projectId => [projectGrant(tenantId, manager.personId, projectId, 'manager'), projectGrant(tenantId, member.personId, projectId, 'member')]),
    organizationAdminGrant(tenantId, administrator.personId),
  ]);
  return { tenantId, teamId, rootId, childId, hiddenId, manager, member, administrator };
}
function scope(f: Fixture, extra: Partial<PlanBaselineScopeInput> = {}): PlanBaselineScopeInput {
  return { scope: 'project', projectId: f.rootId, weekStart, ...extra };
}
async function freeze(f: Fixture, previousBaselineId: string | null = null, extra: Partial<PlanBaselineScopeInput> = {}) {
  const input = { scope: scope(f, extra), expectedBaselineId: previousBaselineId, reason: previousBaselineId ? '批准变更后的新基线，保留原版本' : '周期启动批准原始计划' };
  const preview = await work.previewPlanBaseline(f.manager, input);
  return work.approvePlanBaseline(f.manager, { ...input, contentHash: preview.contentHash });
}
async function create(f: Fixture, title = '原计划交付', projectId = f.rootId) {
  return work.createIssue(f.manager, projectId, { title, body: '原范围正文', acceptance: '原验收条款', estimateHours: 4, targetDate: null });
}
async function capacity(f: Fixture, week = weekStart) {
  return work.setCapacity(f.manager, f.rootId, { personId: f.member.personId, weekStart: week, grossHours: 40, unavailableHours: 0, fixedHours: 4, bufferHours: 4, expectedVersion: null });
}

describe('D03.3 immutable approved plan baselines', () => {
  it('rejects changed preview content, changed approval reason, and competing prior versions', async () => {
    const f = await fixture(), issue = await create(f);
    const input = { scope: scope(f), expectedBaselineId: null, reason: '明确批准范围' };
    const preview = await work.previewPlanBaseline(f.manager, input);
    await expect(work.approvePlanBaseline(f.manager, { ...input, reason: '未经预览的不同原因', contentHash: preview.contentHash })).rejects.toMatchObject({ status: 409 });
    await work.updateIssue(f.manager, issue.id, { version: issue.rowVersion, acceptance: '变更验收条款' });
    await expect(work.approvePlanBaseline(f.manager, { ...input, contentHash: preview.contentHash })).rejects.toMatchObject({ status: 409 });
    expect(await work.listPlanBaselines(f.manager, scope(f))).toEqual([]);
    const fresh = await work.previewPlanBaseline(f.manager, input);
    const results = await Promise.allSettled([1, 2].map(() => work.approvePlanBaseline(f.manager, { ...input, contentHash: fresh.contentHash })));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect((await work.listPlanBaselines(f.manager, scope(f))).map(row => row.version)).toEqual([1]);
  });

  it('retains original acceptance and intermediate changes after returning to the original plan and rebasing', async () => {
    const f = await fixture(), issue = await create(f);
    const first = await freeze(f);
    const changed = await work.updateIssue(f.manager, issue.id, { version: issue.rowVersion, acceptance: '临时验收变更', estimateHours: 9 });
    await work.updateIssue(f.manager, issue.id, { version: changed.rowVersion, acceptance: '原验收条款', estimateHours: 4 });
    const compared = await work.comparePlanBaseline(f.manager, first.id, {});
    expect(compared.items[0]!.original).toMatchObject({ acceptance: '原验收条款', estimateHours: 4, acceptanceVersion: issue.rowVersion });
    expect(compared.items[0]!.current).toMatchObject({ acceptance: '原验收条款', estimateHours: 4 });
    expect(compared.items[0]!.changes.map(change => change.snapshot.acceptance)).toEqual(['临时验收变更', '原验收条款']);
    const second = await freeze(f, first.id);
    expect(second).toMatchObject({ version: 2, previousBaselineId: first.id });
    expect((await work.comparePlanBaseline(f.manager, first.id, {})).baseline).toEqual(first);
    expect((await work.comparePlanBaseline(f.manager, second.id, {})).items[0]!.changes).toEqual([]);
    await expect(runtime.db.update(planBaselines).set({ reason: '覆盖历史' }).where(eq(planBaselines.id, first.id))).rejects.toThrow();
    await expect(runtime.db.update(baselineItems).set({ snapshot: compared.items[0]!.current! }).where(eq(baselineItems.baselineId, first.id))).rejects.toThrow();
    await expect(runtime.db.update(planChanges).set({ action: '伪造历史' }).where(eq(planChanges.tenantId, f.tenantId))).rejects.toThrow();
    expect((await work.comparePlanBaseline(f.manager, first.id, {})).items[0]!.original!.acceptanceVersion).toBe(issue.rowVersion);
  });

  it('does not reserve capacity twice or modify confirmed commitments, including cross-period replanning', async () => {
    const f = await fixture();
    await capacity(f); await capacity(f, nextWeek);
    const issue = await create(f);
    const proposal = await work.createProposal(f.manager, f.rootId, { issueId: issue.id, personId: f.member.personId, weekStart, hours: 8, dueAt: '2026-02-06T10:00:00Z', plannedStart: '2026-02-02', plannedEnd: '2026-02-06', rationale: '明确原安排' });
    await work.approveProposal(f.manager, proposal.id, { version: proposal.version, contentHash: proposal.contentHash });
    const pending = await work.getIssue(f.member, issue.id);
    await work.respondToIssue(f.member, issue.id, { version: pending.rowVersion, response: 'accept', note: '确认原承诺' });
    const before = await work.listCommitments(f.manager, issue.id);
    const load = await work.listCapacity(f.manager, f.rootId, weekStart);
    const baseline = await freeze(f);
    expect(await work.listCommitments(f.manager, issue.id)).toEqual(before);
    expect(await work.listCapacity(f.manager, f.rootId, weekStart)).toEqual(load);
    const replan = await work.createProposal(f.manager, f.rootId, { issueId: issue.id, personId: f.member.personId, weekStart: nextWeek, hours: 6, dueAt: '2026-02-13T10:00:00Z', plannedStart: '2026-02-09', plannedEnd: '2026-02-13', rationale: '显式批准跨周期改期' });
    await work.approveProposal(f.manager, replan.id, { version: replan.version, contentHash: replan.contentHash });
    const item = (await work.comparePlanBaseline(f.manager, baseline.id, {})).items[0]!;
    expect(item.original).toMatchObject({ allocation: { weekStart, hours: 8, state: 'confirmed' }, committedDueAt: expect.any(String) });
    expect(item.current).toMatchObject({ allocation: { weekStart: nextWeek, hours: 6, state: 'tentative' }, committedDueAt: null, assignmentStatus: 'pending_ack' });
    expect(item.differences).toEqual(expect.arrayContaining(['rescheduled', 'allocation', 'commitment']));
    expect(item.changes.map(change => change.action)).toEqual(['proposal.approved']);
    expect(await work.listCommitments(f.manager, issue.id)).toEqual(expect.arrayContaining([expect.objectContaining({ id: before[0]!.id, state: 'superseded', dueAt: before[0]!.dueAt })]));
  });

  it('captures only currently authorized projects and redacts inaccessible dependency references everywhere', async () => {
    const f = await fixture(), own = await create(f), child = await create(f, '子项目工作', f.childId);
    const [hidden] = await runtime.db.insert(issues).values({ tenantId: f.tenantId, projectId: f.hiddenId, teamId: f.teamId, title: '绝密依赖工作' }).returning();
    await runtime.db.insert(issueDependencies).values({ tenantId: f.tenantId, issueId: own.id, dependsOnIssueId: hidden!.id, kind: 'blocks' });
    const input = { scope: scope(f, { includeDescendants: true }), expectedBaselineId: null, reason: '授权子树' };
    const preview = await work.previewPlanBaseline(f.manager, input);
    expect(preview.items.map(item => item.issueId).sort()).toEqual([own.id, child.id].sort());
    expect(preview.items.find(item => item.issueId === own.id)!.dependencies).toEqual([{ issueId: null, projectId: null, kind: 'blocks', restricted: true }]);
    expect(JSON.stringify(preview)).not.toContain(hidden!.id);
    const baseline = await work.approvePlanBaseline(f.manager, { ...input, contentHash: preview.contentHash });
    await work.updateIssue(f.manager, own.id, { version: own.rowVersion, body: '改变范围正文' });
    const comparison = await work.comparePlanBaseline(f.manager, baseline.id, {});
    expect(JSON.stringify(comparison)).not.toContain(hidden!.id);
    expect(JSON.stringify(comparison)).not.toContain(f.hiddenId);
    for (const actor of [f.member, f.administrator]) {
      await expect(work.comparePlanBaseline(actor, baseline.id, {})).rejects.toMatchObject({ status: 403 });
      await expect(work.previewPlanBaseline(actor, input)).rejects.toMatchObject({ status: 403 });
    }
    await runtime.db.delete(roleGrants).where(and(eq(roleGrants.tenantId, f.tenantId), eq(roleGrants.personId, f.manager.personId), eq(roleGrants.resourceId, f.childId)));
    await expect(work.comparePlanBaseline(f.manager, baseline.id, {})).rejects.toMatchObject({ status: 403 });
  });

  it('rejects cross-tenant history access and stale module-epoch approvals', async () => {
    const f = await fixture(), foreign = await fixture();
    await create(f); const baseline = await freeze(f);
    await expect(work.comparePlanBaseline(foreign.manager, baseline.id, {})).rejects.toMatchObject({ status: 404 });
    const input = { scope: scope(f), expectedBaselineId: baseline.id, reason: '明确新版本' };
    const preview = await work.previewPlanBaseline(f.manager, input);
    await runtime.db.update(tenantModuleBindings).set({ epoch: sql`${tenantModuleBindings.epoch} + 1`, rowVersion: sql`${tenantModuleBindings.rowVersion} + 1` }).where(and(eq(tenantModuleBindings.tenantId, f.tenantId), eq(tenantModuleBindings.moduleId, 'work')));
    await expect(work.approvePlanBaseline(f.manager, { ...input, contentHash: preview.contentHash })).rejects.toMatchObject({ status: 409 });
    expect((await work.comparePlanBaseline(f.manager, baseline.id, {})).baseline.id).toBe(baseline.id);
  });

  it('shows actual completion, cancellation and reopening separately without replacing actuals with planned dates', async () => {
    const f = await fixture();
    const scenario = await work.updateScenario(f.manager, f.rootId, { expectedVersion: 1, settings: workScenarioDefaults('simple'), reason: '不采用工时的简洁协作' });
    const issue = await work.createIssue(f.manager, f.rootId, { title: '实际交付事实', scenarioVersion: scenario.version });
    const assigned = await work.assignSimpleIssue(f.manager, issue.id, { version: issue.rowVersion, personId: f.member.personId, reason: '明确执行人' });
    const accepted = await work.respondToIssue(f.member, issue.id, { version: assigned.rowVersion, response: 'accept', note: '确认' });
    const baseline = await freeze(f);
    expect((await work.comparePlanBaseline(f.manager, baseline.id, {})).items[0]!.actual.startedAt).toBeNull();
    const active = await work.transitionIssue(f.member, issue.id, { version: accepted.rowVersion, status: 'active' });
    const done = await work.transitionIssue(f.member, issue.id, { version: active.rowVersion, status: 'done' });
    const completed = (await work.comparePlanBaseline(f.manager, baseline.id, {})).items[0]!;
    expect(completed.actual).toMatchObject({ status: 'done', startedAt: expect.any(String), completedAt: expect.any(String), completionVarianceSeconds: null });
    expect(completed.actual.completions).toHaveLength(1);
    const reopened = await work.reopenIssue(f.manager, issue.id, { version: done.rowVersion, reason: '验收后发现需返工' });
    await work.transitionIssue(f.manager, issue.id, { version: reopened.rowVersion, status: 'cancelled' });
    const item = (await work.comparePlanBaseline(f.manager, baseline.id, {})).items[0]!;
    expect(item.actual.status).toBe('cancelled');
    expect(item.actual.completions).toHaveLength(1);
    expect(item.actual.reopenings).toHaveLength(1);
    expect(item.actual.cancellations).toHaveLength(1);
    expect(item.differences).toEqual(expect.arrayContaining(['completed', 'reopened', 'cancelled']));
    expect(item.differences).not.toContain('removed');
  });

  it('uses full-scope membership with stable pagination, additions and explicit unknown planning', async () => {
    const f = await fixture();
    await runtime.db.insert(issues).values(Array.from({ length: 23 }, (_, index) => ({ tenantId: f.tenantId, projectId: f.rootId, teamId: f.teamId, title: `未排期 ${index}`, status: index === 0 ? 'done' as const : 'backlog' as const })));
    const baseline = await freeze(f);
    expect(baseline.itemCount).toBe(23);
    const added = await create(f, '后来纳入范围');
    const first = await work.comparePlanBaseline(f.manager, baseline.id, { pageSize: 10 });
    const second = await work.comparePlanBaseline(f.manager, baseline.id, { page: 2, pageSize: 10 });
    const third = await work.comparePlanBaseline(f.manager, baseline.id, { page: 3, pageSize: 10 });
    expect(first.total).toBe(24);
    expect(new Set([...first.items, ...second.items, ...third.items].map(item => item.issueId)).size).toBe(24);
    const changed = await work.comparePlanBaseline(f.manager, baseline.id, { changedOnly: true });
    expect(changed.items.map(item => item.issueId)).toEqual([added.id]);
    expect(changed.items[0]!.original).toBeNull();
    expect(changed.items[0]!.differences).toContain('added');
    const unknown = [...first.items, ...second.items, ...third.items].find(item => item.original !== null)!;
    expect(unknown.original).toMatchObject({ owner: null, estimateHours: null, plannedStart: null, plannedEnd: null, allocation: null });
    expect(unknown.actual.startedAt).toBeNull();
  });

  it('retains disabled-module history but respects a current history seal', async () => {
    const f = await fixture();
    await create(f);
    const baseline = await freeze(f);
    await runtime.db.update(tenantModuleBindings).set({ state: 'disabled', epoch: 2, rowVersion: 2 }).where(and(eq(tenantModuleBindings.tenantId, f.tenantId), eq(tenantModuleBindings.moduleId, 'work')));
    expect((await work.comparePlanBaseline(f.manager, baseline.id, {})).baseline.id).toBe(baseline.id);
    await expect(work.previewPlanBaseline(f.manager, { scope: scope(f), expectedBaselineId: baseline.id, reason: '停用后禁止创建' })).rejects.toMatchObject({ status: 409 });
    await runtime.db.insert(tenantHistoryPolicies).values({ tenantId: f.tenantId, owner: 'work', disposition: 'sealed', sealedAt: new Date().toISOString(), updatedBy: f.manager.personId });
    await expect(work.comparePlanBaseline(f.manager, baseline.id, {})).rejects.toMatchObject({ code: 'HISTORY_SEALED' });
  });

  it('blocks purging an issue still referenced by immutable baseline dependencies after unlinking current dependencies', async () => {
    const f = await fixture(), source = await create(f), dependency = await create(f, '历史依赖', f.childId);
    const linked = await work.setDependencies(f.manager, source.id, { version: source.rowVersion, dependencies: [{ dependsOnIssueId: dependency.id, kind: 'blocks' }] });
    await freeze(f);
    await work.setDependencies(f.manager, source.id, { version: linked.rowVersion, dependencies: [] });
    await runtime.db.insert(roleGrants).values({ tenantId: f.tenantId, personId: f.manager.personId, roleKey: 'retention.manager', resourceType: 'identity.retention-policy', resourceId: f.tenantId, scopeVersion: 0 });
    const retention = new ModuleRetentionService(runtime);
    const plan = await retention.plan(f.manager, {
      requestId: randomUUID(), scope: { owner: 'work', type: 'issue', objectIds: [dependency.id] }, expectedPolicyVersion: 1,
      legalHoldAbsent: true, retentionBasis: '核对不可变基线的历史引用', backupRecoveryAcknowledged: true, irreversibleAcknowledged: true,
    });
    expect(plan.blockers).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'PLAN_BASELINE_DEPENDENCY_REFERENCE', count: 1 })]));
    expect(await work.getIssue(f.manager, dependency.id)).toMatchObject({ title: '历史依赖' });
  });

  it('preserves a real project move out of a baseline subtree and back into it', async () => {
    const f = await fixture(), childIssue = await create(f, '跨层级范围工作', f.childId);
    await create(f);
    const baseline = await freeze(f, null, { includeDescendants: true });
    const administration = new AdministrationService(runtime, work);
    const moved = await administration.updateProject(f.manager, f.childId, {
      version: 1, name: '独立获准子项目', description: '', archived: false, parentId: null,
    });
    const outside = (await work.comparePlanBaseline(f.manager, baseline.id, {})).items.find(item => item.issueId === childIssue.id)!;
    expect(outside.original!.projectParentId).toBe(f.rootId);
    expect(outside.current).toBeNull();
    expect(outside.differences).toContain('removed');
    await administration.updateProject(f.manager, f.childId, {
      version: moved.rowVersion, name: moved.name, description: '', archived: false, parentId: f.rootId,
    });
    const returned = (await work.comparePlanBaseline(f.manager, baseline.id, {})).items.find(item => item.issueId === childIssue.id)!;
    expect(returned.current!.projectParentId).toBe(f.rootId);
    expect(returned.differences).not.toContain('removed');
    expect(returned.changes.map(change => change.snapshot.projectParentId)).toEqual([null, f.rootId]);
    expect(returned.changes.map(change => change.action)).toEqual(['issue.project_changed', 'issue.project_changed']);
  });

  it('does not collide different managers authorized subtree version streams', async () => {
    const f = await fixture();
    await create(f); await create(f, '仅另一位管理者可见', f.childId);
    const baseline = await freeze(f, null, { includeDescendants: true });
    await runtime.db.insert(roleGrants).values(projectGrant(f.tenantId, f.administrator.personId, f.rootId, 'manager'));
    const input = { scope: scope(f, { includeDescendants: true }), expectedBaselineId: null, reason: '批准我获准的部分范围' };
    const preview = await work.previewPlanBaseline(f.administrator, input);
    expect(preview.total).toBe(1);
    expect(JSON.stringify(preview)).not.toContain(f.childId);
    const separate = await work.approvePlanBaseline(f.administrator, { ...input, contentHash: preview.contentHash });
    expect(separate).toMatchObject({ version: 1, previousBaselineId: null, itemCount: 1 });
    expect((await work.listPlanBaselines(f.manager, input.scope)).map(row => row.id)).toEqual([baseline.id]);
    expect((await work.listPlanBaselines(f.administrator, input.scope)).map(row => row.id)).toEqual([separate.id]);
    await expect(work.comparePlanBaseline(f.administrator, baseline.id, {})).rejects.toMatchObject({ status: 403 });
  });

  it('counts late lifecycle events beyond the bounded change evidence without losing the cancellation', async () => {
    const f = await fixture(), issue = await create(f);
    const baseline = await freeze(f);
    const original = (await work.comparePlanBaseline(f.manager, baseline.id, {})).items[0]!.original!;
    // A populated history fixture exercises pagination independently of command duration.
    await runtime.db.transaction(async tx => {
      const events = await tx.insert(auditEvents).values(Array.from({ length: 105 }, () => ({
        tenantId: f.tenantId, actorId: f.manager.personId, action: 'issue.updated', entityId: issue.id, details: { version: 1 },
      }))).returning();
      await tx.insert(planChanges).values(events.map(event => ({
        tenantId: f.tenantId, issueId: issue.id, projectId: f.rootId, sourceEventId: event.id,
        actorId: f.manager.personId, action: event.action, occurredAt: event.createdAt, snapshot: original,
      })));
    });
    await work.transitionIssue(f.manager, issue.id, { version: issue.rowVersion, status: 'cancelled' });
    const comparison = await work.comparePlanBaseline(f.manager, baseline.id, { changedOnly: true });
    expect(comparison.counts).toMatchObject({ all: 1, changed: 1, cancelled: 1 });
    expect(comparison.items[0]!.actual).toMatchObject({ cancellationCount: 1, reopeningCount: 0, completionCount: 0 });
    expect(comparison.items[0]!.actual.cancellations).toHaveLength(1);
    expect(comparison.items[0]!.differences).toContain('cancelled');
    expect(comparison.items[0]!.changesTruncated).toBe(true);
    expect(comparison.items[0]!.changes).toHaveLength(100);
  });
});
