import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  allocations, auditEvents, capacityWindows, closeRuntime, createRuntime, issueCommitments,
  issues, memberships, notificationDeliveries, notifications, people, projects, proposals,
  roleGrants, teams, tenants, moduleInvocations, type Runtime,
} from '@yfp/database';
import type { Actor, WorkAnalysisInput } from '@yfp/contracts';
import { WorkService } from '../src/work.js';
import { NotificationService } from '../src/notifications.js';
import { createWorkNotificationSourceOwner } from '../src/notification-source-owners.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

let runtime: Runtime;
let work: WorkService;
const fixtureTenants = new Set<string>();
const weekStart = '2026-02-02';
type Fixture = {
  tenantId: string;
  manager: Actor;
  member: Actor;
  administrator: Actor;
  teamId: string;
  otherTeamId: string;
  rootId: string;
  childId: string;
  hiddenId: string;
  outsideId: string;
};

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  const notifications = new NotificationService(runtime);
  work = new WorkService(runtime, notifications);
  notifications.registerSourceOwner(createWorkNotificationSourceOwner(work));
  notifications.sealSourceOwners();
}, 30_000);

afterEach(async () => {
  for (const tenantId of fixtureTenants) {
    await runtime.db.transaction(async tx => {
      await clearTestModuleState(tx, tenantId);
      await tx.delete(notificationDeliveries).where(eq(notificationDeliveries.tenantId, tenantId));
      await tx.delete(notifications).where(eq(notifications.tenantId, tenantId));
      await tx.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
      await tx.delete(proposals).where(eq(proposals.tenantId, tenantId));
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
  }
  fixtureTenants.clear();
});
afterAll(async () => { if (runtime) await closeRuntime(runtime); });

async function fixture(): Promise<Fixture> {
  const tenantId = randomUUID();
  fixtureTenants.add(tenantId);
  const manager: Actor = { tenantId, personId: randomUUID() };
  const member: Actor = { tenantId, personId: randomUUID() };
  const administrator: Actor = { tenantId, personId: randomUUID() };
  const teamId = randomUUID(), otherTeamId = randomUUID();
  const rootId = randomUUID(), childId = randomUUID(), hiddenId = randomUUID(), outsideId = randomUUID();
  await runtime.db.insert(tenants).values({ id: tenantId, name: '分析隔离租户', feishuTenantKey: `analysis_${tenantId}`, timezone: 'Asia/Shanghai' });
  await runtime.db.insert(teams).values([
    { id: teamId, tenantId, name: '获准团队' }, { id: otherTeamId, tenantId, name: '第二获准团队' },
  ]);
  await runtime.db.insert(projects).values([
    { id: rootId, tenantId, teamId, name: '根项目' },
    { id: outsideId, tenantId, teamId: otherTeamId, name: '另一个根项目' },
  ]);
  await runtime.db.insert(projects).values([
    { id: childId, tenantId, teamId, parentId: rootId, name: '独立授权子项目' },
    { id: hiddenId, tenantId, teamId, parentId: rootId, name: '不得泄露的子项目' },
  ]);
  await runtime.db.insert(people).values([
    { id: manager.personId, tenantId, name: '当前管理者' },
    { id: member.personId, tenantId, name: '执行兼审核人员' },
    { id: administrator.personId, tenantId, name: '仅组织管理资格' },
  ]);
  await runtime.db.insert(memberships).values([rootId, childId, outsideId].flatMap(projectId => [
    { tenantId, projectId, personId: manager.personId },
    { tenantId, projectId, personId: member.personId, duties: ['executor', 'reviewer', 'acceptor'] as Array<'executor' | 'reviewer' | 'acceptor'> },
  ]));
  await runtime.db.insert(roleGrants).values([
    ...[rootId, childId, outsideId].flatMap(projectId => [
      projectGrant(tenantId, manager.personId, projectId, 'manager'),
      projectGrant(tenantId, member.personId, projectId, 'member'),
    ]),
    organizationAdminGrant(tenantId, administrator.personId),
  ]);
  return { tenantId, manager, member, administrator, teamId, otherTeamId, rootId, childId, hiddenId, outsideId };
}

async function seedIssue(f: Fixture, values: Partial<typeof issues.$inferInsert> = {}) {
  const projectId = values.projectId ?? f.rootId;
  const [issue] = await runtime.db.insert(issues).values({
    tenantId: f.tenantId, projectId, teamId: projectId === f.outsideId ? f.otherTeamId : f.teamId,
    title: '获准工作', status: 'backlog', ownerId: f.manager.personId, estimateHours: 4,
    createdAt: '2026-01-01T00:00:00Z', ...values,
  }).returning();
  return issue!;
}

async function seedEvents(f: Fixture, issueId: string, entries: Array<{ action: string; at: string; details?: Record<string, unknown> }>) {
  return runtime.db.insert(auditEvents).values(entries.map(entry => ({
    tenantId: f.tenantId, actorId: f.manager.personId, entityId: issueId, action: entry.action,
    details: entry.details ?? {}, createdAt: entry.at,
  }))).returning();
}

function query(f: Fixture, input: Partial<WorkAnalysisInput> = {}) {
  return work.queryAnalysis(f.manager, { scope: 'project', projectId: f.rootId, weekStart, ...input });
}

describe('D03.2 authorized management analysis', () => {
  it('names each item status and priority as its project does and counts work per project status', async () => {
    const f = await fixture();
    const workflow = await work.createStatus(f.manager, f.rootId, { name: '需求池', stage: 'backlog', color: 'amber' });
    const pool = workflow.statuses.find(status => status.name === '需求池')!;
    await work.updatePriorityLevel(f.manager, f.rootId, 'medium', { label: 'P2', color: 'blue', description: '', enabled: true });
    await seedIssue(f, { title: '默认', priority: 'medium' });
    await seedIssue(f, { title: '池中', statusId: pool.id });
    const view = await query(f);
    expect(view.byProjectStatus.filter(entry => entry.projectId === f.rootId).map(entry => [entry.name, entry.stage, entry.count])).toEqual([['待规划', 'backlog', 1], ['需求池', 'backlog', 1]]);
    expect(view.items.find(item => item.title === '池中')).toMatchObject({ statusId: pool.id, statusName: '需求池', statusColor: 'amber', priorityLabel: 'P2' });
  });

  it('uses one authorized unique collection for hierarchy counts and paginated drilldowns', async () => {
    const f = await fixture();
    const own = await work.createIssue(f.manager, f.rootId, { title: '实际业务创建', body: '', acceptance: '可下钻', estimateHours: 4, targetDate: null });
    const child = await seedIssue(f, { projectId: f.childId, title: '独立授权子项', status: 'active' });
    await seedIssue(f, { projectId: f.hiddenId, title: '机密工作不能出现在任何字段', status: 'review' });
    await seedIssue(f, { projectId: f.outsideId, title: '范围外但获准', status: 'done' });
    await runtime.db.insert(issues).values(Array.from({ length: 23 }, (_, index) => ({
      tenantId: f.tenantId, projectId: f.rootId, teamId: f.teamId, title: `分页工作 ${index}`, status: 'backlog' as const,
    })));
    const current = await query(f);
    expect(current.counts).toMatchObject({ all: 24, open: 24, review: 0 });
    const tree = await query(f, { includeDescendants: true, pageSize: 10, metric: 'open' });
    expect(tree.total).toBe(25);
    expect(tree.counts.open).toBe(25);
    expect(tree.scope.projects.map(project => project.id).sort()).toEqual([f.rootId, f.childId].sort());
    const second = await query(f, { includeDescendants: true, pageSize: 10, page: 2, metric: 'open' });
    const third = await query(f, { includeDescendants: true, pageSize: 10, page: 3, metric: 'open' });
    const ids = [...tree.items, ...second.items, ...third.items].map(issue => issue.id);
    expect(ids).toHaveLength(25);
    expect(new Set(ids).size).toBe(25);
    expect(ids).toEqual(expect.arrayContaining([own.id, child.id]));
    expect(JSON.stringify(tree)).not.toContain('机密');
    expect(JSON.stringify(tree)).not.toContain(f.hiddenId);
    const managed = await work.queryAnalysis(f.manager, { scope: 'managed', weekStart });
    expect(managed.counts).toMatchObject({ all: 26, open: 25 });
    const team = await work.queryAnalysis(f.manager, { scope: 'team', teamId: f.teamId, weekStart });
    expect(team.counts.all).toBe(25);
    const filtered = await query(f, { includeDescendants: true, search: '独立授权', status: 'active', metric: 'open' });
    expect(filtered.counts.all).toBe(1);
    expect(filtered.total).toBe(1);
    expect(filtered.items.map(issue => issue.id)).toEqual([child.id]);
  });

  it('rechecks grants without treating administrator, navigation or expired grants as business authority', async () => {
    const f = await fixture();
    const foreign = await fixture();
    await seedIssue(f, { projectId: f.hiddenId, title: '没有授权的正文' });
    for (const actor of [f.member, f.administrator]) {
      await expect(work.queryAnalysis(actor, { scope: 'project', projectId: f.rootId, weekStart })).rejects.toMatchObject({ status: 403 });
    }
    await expect(query(f, { projectId: foreign.rootId })).rejects.toMatchObject({ status: 403 });
    await expect(query(f, { personId: foreign.member.personId })).rejects.toMatchObject({ status: 403 });
    await runtime.db.update(roleGrants).set({ includeDescendants: true }).where(and(
      eq(roleGrants.tenantId, f.tenantId), eq(roleGrants.personId, f.manager.personId), eq(roleGrants.resourceId, f.rootId),
    ));
    expect((await query(f, { includeDescendants: true })).counts.all).toBe(1);
    await runtime.db.insert(roleGrants).values(projectGrant(f.tenantId, f.manager.personId, f.hiddenId, 'member'));
    expect((await query(f, { includeDescendants: true })).counts.all).toBe(0);
    await runtime.db.update(roleGrants).set({ validUntil: '2020-01-01T00:00:00Z' }).where(and(
      eq(roleGrants.tenantId, f.tenantId), eq(roleGrants.personId, f.manager.personId), eq(roleGrants.resourceId, f.rootId),
    ));
    await expect(query(f)).rejects.toMatchObject({ status: 403 });
    await runtime.db.update(people).set({ active: false }).where(eq(people.id, f.manager.personId));
    await expect(work.queryAnalysis(f.manager, { scope: 'managed', weekStart })).rejects.toMatchObject({ status: 403 });
  });

  it('counts period outcomes once with timezone boundaries while retaining reopens and current status', async () => {
    const f = await fixture();
    const repeated = await seedIssue(f, { title: '两次完成后重开', status: 'backlog', actualStartedAt: '2026-02-02T00:00:00Z' });
    await seedEvents(f, repeated.id, [
      { action: 'issue.transitioned', at: '2026-02-02T02:00:00Z', details: { from: 'review', to: 'done' } },
      { action: 'issue.reopened', at: '2026-02-03T00:00:00Z' },
      { action: 'issue.transitioned', at: '2026-02-03T02:00:00Z', details: { from: 'review', to: 'done' } },
      { action: 'issue.reopened', at: '2026-02-04T00:00:00Z' },
    ]);
    const included = await seedIssue(f, { title: '周一零点完成', status: 'done', actualStartedAt: '2026-02-01T14:00:00Z', actualCompletedAt: '2026-02-01T16:00:00Z' });
    await seedEvents(f, included.id, [{ action: 'issue.transitioned', at: '2026-02-01T16:00:00Z', details: { from: 'review', to: 'done' } }]);
    const excluded = await seedIssue(f, { title: '下周零点完成', status: 'done' });
    await seedEvents(f, excluded.id, [{ action: 'issue.transitioned', at: '2026-02-08T16:00:00Z', details: { from: 'review', to: 'done' } }]);
    const cancelled = await seedIssue(f, { title: '本周取消', status: 'cancelled' });
    await seedEvents(f, cancelled.id, [{ action: 'issue.transitioned', at: '2026-02-04T08:00:00Z', details: { from: 'backlog', to: 'cancelled' } }]);
    const result = await query(f, { metric: 'completed' });
    expect(result.window).toMatchObject({ start: '2026-02-01T16:00:00.000Z', endExclusive: '2026-02-08T16:00:00.000Z' });
    expect(result.counts).toMatchObject({ completed: 2, reopened: 1, cancelled: 1 });
    expect(result.total).toBe(2);
    expect(result.items.find(issue => issue.id === repeated.id)).toMatchObject({ status: 'backlog', completionSeconds: null });
    expect(result.items.find(issue => issue.id === included.id)).toMatchObject({ completionSeconds: 7200 });
    expect((await query(f, { metric: 'reopened' })).items.map(issue => issue.id)).toEqual([repeated.id]);
    expect((await query(f, { metric: 'cancelled' })).items.map(issue => issue.id)).toEqual([cancelled.id]);
  });

  it('derives nonoverlapping waits from actual events and leaves legacy starts unknown', async () => {
    const f = await fixture();
    const issue = await seedIssue(f, { title: '多段审核和阻塞', status: 'review', reviewerId: f.manager.personId, acceptorId: f.member.personId, blockedReason: '仍在等协作' });
    const events = await seedEvents(f, issue.id, [
      { action: 'issue.transitioned', at: '2026-02-02T00:00:00Z', details: { from: 'active', to: 'review' } },
      { action: 'issue.returned', at: '2026-02-02T02:00:00Z' },
      { action: 'issue.transitioned', at: '2026-02-08T14:00:00Z', details: { from: 'active', to: 'review' } },
      { action: 'issue.blocked', at: '2026-02-02T00:00:00Z' },
      { action: 'issue.blocked', at: '2026-02-02T01:00:00Z' },
      { action: 'issue.unblocked', at: '2026-02-02T03:00:00Z' },
      { action: 'issue.blocked', at: '2026-02-08T15:00:00Z' },
    ]);
    const legacy = await seedIssue(f, { title: '历史起点未知', status: 'review', blockedReason: '旧阻塞', updatedAt: '2026-01-01T00:00:00Z' });
    const result = await query(f);
    const row = result.items.find(item => item.id === issue.id)!;
    expect(row.periodReviewSeconds).toBe(14400);
    expect(row.periodBlockedSeconds).toBe(14400);
    expect(row.reviewWait).toMatchObject({ since: '2026-02-08T14:00:00.000Z', sourceEventId: events[2]!.id });
    expect(row.blockedWait).toMatchObject({ since: '2026-02-08T15:00:00.000Z', sourceEventId: events[6]!.id });
    expect(row.reviewer?.id).toBe(f.manager.personId);
    expect(row.acceptor?.id).toBe(f.member.personId);
    expect(result.items.find(item => item.id === legacy.id)).toMatchObject({
      reviewWait: { since: null, seconds: null }, blockedWait: { since: null, seconds: null },
      periodReviewSeconds: null, periodBlockedSeconds: null,
    });
    expect(result.completeness).toMatchObject({ unknownReviewStarts: 1, unknownBlockStarts: 1 });
    expect(result.durations).toMatchObject({ currentReviewUnknownCount: 1, currentBlockedUnknownCount: 1 });
  });

  it('does not reuse closed review starts or invent blocking history for unblocked reopens', async () => {
    const f = await fixture();
    const review = await seedIssue(f, { status: 'review' });
    await seedEvents(f, review.id, [
      { action: 'issue.transitioned', at: '2026-02-02T00:00:00Z', details: { from: 'active', to: 'review' } },
      { action: 'issue.returned', at: '2026-02-02T02:00:00Z' },
    ]);
    const reopened = await seedIssue(f, { title: '没有阻塞的重开' });
    await seedEvents(f, reopened.id, [{ action: 'issue.reopened', at: '2026-02-03T00:00:00Z' }]);
    const result = await query(f);
    expect(result.durations).toMatchObject({
      currentReviewSeconds: null, currentReviewUnknownCount: 1, periodReviewSeconds: null,
      periodReviewUnknownCount: 1, periodBlockedSeconds: 0, periodBlockedUnknownCount: 0,
    });
    expect(result.items.find(item => item.id === review.id)?.reviewWait?.seconds).toBeNull();
    expect(result.items.find(item => item.id === reopened.id)?.periodBlockedSeconds).toBe(0);
  });

  it('closes blocking waits at cancellation and keeps aggregate durations equal to source rows', async () => {
    const f = await fixture();
    const cancelled = await seedIssue(f, { status: 'cancelled', blockedReason: '取消前的阻塞' });
    await seedEvents(f, cancelled.id, [
      { action: 'issue.blocked', at: '2026-02-02T00:00:00.250Z' },
      { action: 'issue.transitioned', at: '2026-02-02T02:00:00.750Z', details: { from: 'active', to: 'cancelled' } },
    ]);
    const review = await seedIssue(f, { status: 'review' });
    const events = await seedEvents(f, review.id, [
      { action: 'issue.transitioned', at: '2026-02-08T14:00:00.250Z', details: { from: 'active', to: 'review' } },
      { action: 'issue.transitioned', at: '2026-02-08T15:00:00.250Z', details: { from: 'active', to: 'review' } },
    ]);
    const result = await query(f);
    const cancelledRow = result.items.find(item => item.id === cancelled.id)!;
    const reviewRow = result.items.find(item => item.id === review.id)!;
    expect(result.counts.blocked).toBe(0);
    expect((await query(f, { metric: 'blocked' })).total).toBe(0);
    expect(cancelledRow).toMatchObject({ blockedWait: null, periodBlockedSeconds: 7200 });
    expect(reviewRow.reviewWait?.sourceEventId).toBe(events[0]!.id);
    expect(result.durations).toMatchObject({
      currentBlockedSeconds: 0, periodBlockedSeconds: cancelledRow.periodBlockedSeconds,
      currentReviewSeconds: reviewRow.reviewWait!.seconds, periodReviewSeconds: reviewRow.periodReviewSeconds,
    });
  });

  it('keeps analytics reads free of business invocation writes', async () => {
    const f = await fixture();
    const before = await runtime.db.select().from(moduleInvocations).where(eq(moduleInvocations.tenantId, f.tenantId));
    await query(f);
    const after = await runtime.db.select().from(moduleInvocations).where(eq(moduleInvocations.tenantId, f.tenantId));
    expect(after).toEqual(before);
  });

  it('retains actual responsibility and occupancy after a project membership is removed', async () => {
    const f = await fixture();
    const assigned = await seedIssue(f, { status: 'review', reviewerId: f.member.personId, acceptorId: f.member.personId });
    await runtime.db.delete(memberships).where(and(eq(memberships.tenantId, f.tenantId), eq(memberships.personId, f.member.personId)));
    const result = await query(f, { personId: f.member.personId });
    expect(result.items.map(item => item.id)).toEqual([assigned.id]);
    expect(result.loads.find(load => load.person.id === f.member.personId)).toMatchObject({ reviewCount: 1, reviewHours: null, remainingHours: null });
  });

  it('separates target risk from commitments and reflects real source changes without inventing fresh activity', async () => {
    const f = await fixture();
    const created = await work.createIssue(f.manager, f.rootId, { title: '只有目标日期', body: '', acceptance: '真实事实', estimateHours: null, targetDate: '2020-01-01' });
    const overdue = await seedIssue(f, { title: '正式承诺逾期', committedDueAt: '2020-01-01T00:00:00Z', updatedAt: '2020-01-01T00:00:00Z' });
    await seedIssue(f, { title: '未分诊不算当前未完成', status: 'triage' });
    await seedIssue(f, { title: '已完成不再逾期', status: 'done', committedDueAt: '2020-01-01T00:00:00Z' });
    const before = await query(f);
    expect(before.counts).toMatchObject({ open: 2, triage: 1, overdue: 1, targetRisk: 1, stale: 1 });
    expect(before.completeness.missingEstimates).toBe(1);
    expect((await query(f, { metric: 'overdue' })).items.map(issue => issue.id)).toEqual([overdue.id]);
    const blocked = await work.blockIssue(f.manager, created.id, { version: created.rowVersion, reason: '等待确认' });
    const during = await query(f, { metric: 'blocked' });
    expect(during.total).toBe(1);
    expect(during.items[0]).toMatchObject({ id: created.id, rowVersion: blocked.rowVersion });
    expect(during.items[0]!.blockedWait?.sourceEventId).toEqual(expect.any(String));
    await work.blockIssue(f.manager, created.id, { version: blocked.rowVersion, reason: null });
    expect((await query(f, { metric: 'blocked' })).total).toBe(0);
  });

  it('separates confirmed and tentative load, preserves negative known capacity, and hides restricted occupancy', async () => {
    const f = await fixture();
    await runtime.db.insert(capacityWindows).values({ tenantId: f.tenantId, personId: f.member.personId, weekStart,
      grossHours: 40, unavailableHours: 8, fixedHours: 4, bufferHours: 4 });
    const confirmed = await seedIssue(f, { title: '已确认占用', assigneeId: f.member.personId, assignmentStatus: 'accepted', status: 'active', plannedStart: weekStart, plannedEnd: '2026-02-08' });
    const tentative = await seedIssue(f, { title: '暂定占用', assigneeId: f.member.personId, assignmentStatus: 'pending_ack', status: 'planned', plannedStart: weekStart, plannedEnd: '2026-02-08' });
    const outside = await seedIssue(f, { projectId: f.outsideId, title: '获准其他项目占用', assigneeId: f.member.personId, assignmentStatus: 'accepted', plannedStart: weekStart, plannedEnd: '2026-02-08' });
    await runtime.db.insert(allocations).values([
      { tenantId: f.tenantId, personId: f.member.personId, issueId: confirmed.id, weekStart, hours: 20, state: 'confirmed' },
      { tenantId: f.tenantId, personId: f.member.personId, issueId: tentative.id, weekStart, hours: 10, state: 'tentative' },
      { tenantId: f.tenantId, personId: f.member.personId, issueId: outside.id, weekStart, hours: 2, state: 'confirmed' },
    ]);
    const before = await query(f);
    expect(before.loads.find(load => load.person.id === f.member.personId)).toMatchObject({
      availableHours: 24, confirmedHours: 20, tentativeHours: 10, otherAuthorizedHours: 2, remainingAfterKnownHours: -8,
    });
    await seedIssue(f, { title: '同一人评审兼验收只算一项', status: 'review', reviewerId: f.member.personId, acceptorId: f.member.personId });
    const hidden = await seedIssue(f, { projectId: f.hiddenId, title: '禁止暴露的占用标题', assigneeId: f.member.personId, assignmentStatus: 'accepted' });
    await runtime.db.insert(allocations).values({ tenantId: f.tenantId, personId: f.member.personId, issueId: hidden.id, weekStart, hours: 13, state: 'confirmed' });
    const after = await query(f, { search: '不存在的查询结果', metric: 'overdue' });
    expect(after.total).toBe(0);
    const load = after.loads.find(item => item.person.id === f.member.personId)!;
    expect(load).toMatchObject({ confirmedHours: 20, tentativeHours: 10, otherAuthorizedHours: 2, remainingAfterKnownHours: -8, remainingHours: null, reviewCount: 1, reviewHours: null });
    expect(JSON.stringify(after)).not.toContain(hidden.title);
    expect(JSON.stringify(after)).not.toContain(hidden.id);
    await runtime.db.update(capacityWindows).set({ updatedAt: '2020-01-01T00:00:00Z' }).where(eq(capacityWindows.tenantId, f.tenantId));
    expect((await query(f)).loads.find(item => item.person.id === f.member.personId)).toMatchObject({ capacityState: 'stale', remainingHours: null });
    expect(before.loads.find(item => item.person.id === f.manager.personId)).toMatchObject({ capacityState: 'missing', grossHours: null, remainingHours: null });
  });
});
