import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  agentManagementPolicies,
  allocations,
  auditEvents,
  capacityWindows,
  closeRuntime,
  codeConnections,
  codePlatformInstances,
  codePullRequests,
  codeRepositories,
  createRuntime,
  decisionEvents,
  decisionItems,
  issueStatusChanges,
  issues,
  memberships,
  milestones,
  notificationDeliveries,
  notifications,
  people,
  projectStatuses,
  projects,
  roleGrants,
  teams,
  tenants,
  type Runtime,
} from '@yfp/database';
import type { Actor, IssueStatus } from '@yfp/contracts';
import { createBackend } from '../src/modules.js';
import { addDays, localDate } from '../src/personal-work-buckets.js';
import type { WorkService } from '../src/work.js';
import type { AgentManagementService } from '../src/agent-management.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

let runtime: Runtime;
let work: WorkService;
let management: AgentManagementService;
const fixtureTenants = new Set<string>();

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  const backend = createBackend(runtime);
  work = backend.get('work');
  management = backend.get('management');
}, 30_000);
afterEach(async () => {
  for (const tenantId of [...fixtureTenants]) {
    await runtime.db.transaction(async tx => {
      await clearTestModuleState(tx, tenantId);
      await tx.delete(notificationDeliveries).where(eq(notificationDeliveries.tenantId, tenantId));
      await tx.delete(notifications).where(eq(notifications.tenantId, tenantId));
      await tx.delete(decisionEvents).where(eq(decisionEvents.tenantId, tenantId));
      await tx.delete(decisionItems).where(eq(decisionItems.tenantId, tenantId));
      await tx.delete(agentManagementPolicies).where(eq(agentManagementPolicies.tenantId, tenantId));
      await tx.delete(codePullRequests).where(eq(codePullRequests.tenantId, tenantId));
      await tx.delete(codeConnections).where(eq(codeConnections.tenantId, tenantId));
      await tx.delete(codeRepositories).where(eq(codeRepositories.tenantId, tenantId));
      await tx.delete(codePlatformInstances).where(eq(codePlatformInstances.tenantId, tenantId));
      await tx.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
      await tx.delete(allocations).where(eq(allocations.tenantId, tenantId));
      await tx.delete(issues).where(eq(issues.tenantId, tenantId));
      await tx.delete(milestones).where(eq(milestones.tenantId, tenantId));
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

type Fixture = { tenantId: string; teamId: string; projectId: string; manager: Actor; member: Actor; outsider: Actor };

async function fixture(): Promise<Fixture> {
  const tenantId = randomUUID(), teamId = randomUUID(), projectId = randomUUID();
  const manager: Actor = { tenantId, personId: randomUUID() };
  const member: Actor = { tenantId, personId: randomUUID() };
  const outsider: Actor = { tenantId, personId: randomUUID() };
  await runtime.db.insert(tenants).values({ id: tenantId, name: '概览测试租户', feishuTenantKey: `overview_${tenantId}` });
  fixtureTenants.add(tenantId);
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '研发' });
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '支付平台' });
  await runtime.db.insert(people).values([
    { id: manager.personId, tenantId, name: '负责人' },
    { id: member.personId, tenantId, name: '工程师' },
    { id: outsider.personId, tenantId, name: '外部' },
  ]);
  await runtime.db.insert(memberships).values([
    { tenantId, projectId, personId: manager.personId },
    { tenantId, projectId, personId: member.personId },
  ]);
  await runtime.db.insert(roleGrants).values([
    organizationAdminGrant(tenantId, manager.personId),
    projectGrant(tenantId, manager.personId, projectId, 'manager'),
    projectGrant(tenantId, member.personId, projectId, 'member'),
  ]);
  return { tenantId, teamId, projectId, manager, member, outsider };
}

/** Puts an issue straight into the first status of a stage, as if it had been moved there earlier. */
async function place(f: Fixture, issueId: string, stage: IssueStatus, values: Partial<typeof issues.$inferInsert> = {}) {
  const [status] = await runtime.db.select().from(projectStatuses)
    .where(and(eq(projectStatuses.tenantId, f.tenantId), eq(projectStatuses.projectId, f.projectId), eq(projectStatuses.stage, stage)))
    .orderBy(projectStatuses.position).limit(1);
  await runtime.db.update(issues).set({ status: stage, statusId: status!.id, ...values }).where(eq(issues.id, issueId));
  return status!;
}

const base = Date.now();
const daysAgo = (days: number) => new Date(base - days * 86_400_000).toISOString();

describe('项目概览', () => {
  it('数字与工作项列表、流动度量、里程碑一致；负责人专属卡片只给负责人', async () => {
    const f = await fixture();
    const today = localDate(new Date(), 'Asia/Shanghai');
    const statuses = await work.listStatuses(f.manager, f.projectId);
    const create = (title: string, extra: Record<string, unknown> = {}) => work.createIssue(f.manager, f.projectId, { title, ...extra });

    const near = await work.createMilestone(f.manager, f.projectId, { name: 'Beta', description: '', dueDate: addDays(today, 10) });
    const late = await work.createMilestone(f.manager, f.projectId, { name: '上一版', description: '', dueDate: addDays(today, -2) });
    const far = await work.createMilestone(f.manager, f.projectId, { name: '正式版', description: '', dueDate: addDays(today, 45) });

    const a1 = await create('接口实现', { milestoneId: near.id });
    const a2 = await create('页面实现', { milestoneId: near.id });
    const r1 = await create('联调', { milestoneId: late.id });
    const d1 = await create('需求评审', { milestoneId: near.id });
    const d2 = await create('旧任务');
    await create('待规划', { milestoneId: far.id });
    const active = await place(f, a1.id, 'active', { committedDueAt: daysAgo(1), plannedStart: today, plannedEnd: addDays(today, 15) });
    await place(f, a2.id, 'active');
    await place(f, r1.id, 'review');
    const done = await place(f, d1.id, 'done');
    await place(f, d2.id, 'done');
    // d1 entered done two days ago after starting five days ago; d2 twenty days ago, outside the recent window.
    const backlog = statuses.find(status => status.stage === 'backlog')!;
    await runtime.db.insert(issueStatusChanges).values([
      { tenantId: f.tenantId, issueId: d1.id, fromStatusId: backlog.id, toStatusId: active.id, fromStage: 'backlog', toStage: 'active', actorId: f.manager.personId, via: 'ui', createdAt: daysAgo(5) },
      { tenantId: f.tenantId, issueId: d1.id, fromStatusId: active.id, toStatusId: done.id, fromStage: 'active', toStage: 'done', actorId: f.manager.personId, via: 'ui', createdAt: daysAgo(2) },
      { tenantId: f.tenantId, issueId: d2.id, fromStatusId: backlog.id, toStatusId: done.id, fromStage: 'backlog', toStage: 'done', actorId: f.manager.personId, via: 'ui', createdAt: daysAgo(20) },
    ]);
    await runtime.db.update(projectStatuses).set({ wipLimit: 1 }).where(eq(projectStatuses.id, active.id));

    // The member's capacity this week is 10 hours, with 14 allocated: overloaded by 4.
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    const weekStart = addDays(today, -((weekday + 6) % 7));
    await work.setCapacity(f.manager, f.projectId, { personId: f.member.personId, weekStart, grossHours: 10, unavailableHours: 0, fixedHours: 0, bufferHours: 0, expectedVersion: null });
    await runtime.db.insert(allocations).values({ tenantId: f.tenantId, issueId: a2.id, personId: f.member.personId, weekStart, hours: 14, state: 'confirmed' });

    await management.createAction(f.manager, f.projectId, { kind: 'blocked', objectType: 'issue', objectId: a1.id, title: '接口实现被阻塞', explanation: '等外部接口', ownerId: f.manager.personId });

    const view = await work.projectOverview(f.manager, f.projectId);

    // Stages and overdue match the work list filtered the same way.
    for (const stage of ['triage', 'backlog', 'planned', 'active', 'review', 'done', 'cancelled'] as const) {
      expect(view.stages.byStage[stage]).toBe((await work.queryIssues(f.manager, f.projectId, { status: [stage] })).total);
    }
    expect(view.stages).toMatchObject({ total: 6, open: 4, overdue: 1 });
    expect(view.stages.overdue).toBe((await work.queryIssues(f.manager, f.projectId, { overdue: true })).total);

    // Throughput and cycle time are the flow metrics' own.
    const flow = await work.flowMetrics(f.manager, f.projectId, { weeks: 4 });
    expect(view.flow).toMatchObject({ weeks: 4, throughput: flow.throughput, cycle: flow.cycle, done: 2 });
    expect(view.flow.cycle).toMatchObject({ count: 1, medianSeconds: 3 * 86_400, unknown: 1 });

    // Milestones within 30 days and past due ones, as the milestone page reports them, with their deviation.
    const page = await work.listMilestones(f.manager, f.projectId);
    expect(view.milestones.until).toBe(addDays(today, 30));
    expect(view.milestones.items.map(item => item.name)).toEqual(['上一版', 'Beta']);
    for (const item of view.milestones.items) expect(item).toMatchObject(page.find(entry => entry.id === item.id)!);
    expect(view.milestones.items).toMatchObject([
      { id: late.id, deviation: 'past_due', risk: 'overdue', totalIssues: 1, doneIssues: 0 },
      { id: near.id, deviation: 'late_work', lateIssues: 1, totalIssues: 3, doneIssues: 1 },
    ]);

    expect(view.wip).toEqual([expect.objectContaining({ statusId: active.id, limit: 1, open: 2 })]);
    expect(view.capacity).toEqual({ weekStart, withCapacity: 1, overloaded: [{ personId: f.member.personId, name: '工程师', availableHours: 10, allocatedHours: 14, overHours: 4 }] });
    expect(view.decisions).toMatchObject({ total: 1, byKind: { blocked: 1 }, top: [{ title: '接口实现被阻塞', objectId: a1.id }] });
    expect(view.recent.completed).toMatchObject({ total: 1, items: [{ id: d1.id, title: '需求评审' }] });
    expect(view.viewer).toEqual({ manager: true });
    expect(view.restrictions).toEqual([]);

    // A member sees the same shared numbers; decision items and overload stay with the manager.
    const memberView = await work.projectOverview(f.member, f.projectId);
    expect(memberView).toMatchObject({ viewer: { manager: false }, decisions: null, capacity: null, stages: view.stages, wip: view.wip, flow: { throughput: view.flow.throughput } });
    expect(memberView.restrictions).toContain('待处理事项和人员负载只对项目负责人显示。');
    await expect(work.projectOverview(f.outsider, f.projectId)).rejects.toMatchObject({ status: 403 });
  });

  it('合并的 PR 只对仓库读者显示内容，其他成员只得到数量', async () => {
    const f = await fixture();
    const [instance] = await runtime.db.insert(codePlatformInstances).values({
      tenantId: f.tenantId, provider: 'github', name: 'GitHub', instanceUrl: 'https://github.example', createdBy: f.manager.personId,
    }).returning();
    const [repository] = await runtime.db.insert(codeRepositories).values({ tenantId: f.tenantId, instanceId: instance!.id, externalId: '1', name: 'acme/pay' }).returning();
    await runtime.db.insert(codeConnections).values({
      tenantId: f.tenantId, projectId: f.projectId, instanceId: instance!.id, repositoryId: repository!.id, provider: 'github', name: 'pay',
      instanceUrl: 'https://github.example', repository: 'acme/pay', credentialEncrypted: '', readerIds: [f.manager.personId], createdBy: f.manager.personId,
    });
    await runtime.db.insert(codePullRequests).values([
      { tenantId: f.tenantId, repositoryId: repository!.id, number: 11, title: '修复对账精度', state: 'merged', mergedAt: daysAgo(1), authorLogin: 'dev' },
      { tenantId: f.tenantId, repositoryId: repository!.id, number: 9, title: '旧的合并', state: 'merged', mergedAt: daysAgo(12) },
      { tenantId: f.tenantId, repositoryId: repository!.id, number: 12, title: '还在评审', state: 'open' },
    ]);

    const reader = await work.projectOverview(f.manager, f.projectId);
    expect(reader.recent.pulls).toEqual({ restricted: 0, items: [expect.objectContaining({ repository: 'acme/pay', number: 11, title: '修复对账精度', author: 'dev' })] });

    const nonReader = await work.projectOverview(f.member, f.projectId);
    expect(nonReader.recent.pulls).toEqual({ items: [], restricted: 1 });
    expect(JSON.stringify(nonReader)).not.toContain('修复对账精度');
    expect(JSON.stringify(nonReader)).not.toContain('acme/pay');
  });

  it('子项目只列出查看者能读取的，看不到的子项目没有数据', async () => {
    const f = await fixture();
    const openId = randomUUID(), closedId = randomUUID();
    await runtime.db.insert(projects).values([
      { id: openId, tenantId: f.tenantId, teamId: f.teamId, parentId: f.projectId, name: '前端' },
      { id: closedId, tenantId: f.tenantId, teamId: f.teamId, parentId: f.projectId, name: '风控' },
    ]);
    await runtime.db.insert(memberships).values([
      { tenantId: f.tenantId, projectId: openId, personId: f.member.personId },
      { tenantId: f.tenantId, projectId: closedId, personId: f.manager.personId },
    ]);
    await runtime.db.insert(roleGrants).values([
      projectGrant(f.tenantId, f.member.personId, openId, 'member'),
      projectGrant(f.tenantId, f.manager.personId, closedId, 'manager'),
    ]);
    await work.createIssue(f.manager, closedId, { title: '风控规则' });
    await work.createIssue(f.manager, closedId, { title: '风控模型' });

    expect((await work.projectOverview(f.member, f.projectId)).subprojects).toEqual([{ id: openId, name: '前端', archived: false, open: 0, active: 0, overdue: 0 }]);
    expect((await work.projectOverview(f.manager, f.projectId)).subprojects).toEqual([{ id: closedId, name: '风控', archived: false, open: 2, active: 0, overdue: 0 }]);
    await expect(work.projectOverview(f.member, closedId)).rejects.toMatchObject({ status: 403 });
    // The parent's own numbers never include a sub-project's work.
    expect((await work.projectOverview(f.manager, f.projectId)).stages.total).toBe(0);
  });

  it('获授子项目管理范围的负责人默认看到含子项目的汇总，可切回仅本项目；其他人只看本项目', async () => {
    const f = await fixture();
    await runtime.db.update(roleGrants).set({ includeDescendants: true })
      .where(and(eq(roleGrants.tenantId, f.tenantId), eq(roleGrants.personId, f.manager.personId), eq(roleGrants.resourceId, f.projectId)));
    const childId = randomUUID(), grandchildId = randomUUID();
    await runtime.db.insert(projects).values([
      { id: childId, tenantId: f.tenantId, teamId: f.teamId, parentId: f.projectId, name: '前端' },
      { id: grandchildId, tenantId: f.tenantId, teamId: f.teamId, parentId: childId, name: '小程序' },
    ]);
    const today = localDate(new Date(), 'Asia/Shanghai');
    await work.createIssue(f.manager, f.projectId, { title: '总体方案' });
    await work.createIssue(f.manager, childId, { title: '首页改版' });
    const deep = await work.createIssue(f.manager, grandchildId, { title: '登录页' });
    const childMilestone = await work.createMilestone(f.manager, childId, { name: '前端提测', description: '', dueDate: addDays(today, 5) });

    const tree = await work.projectOverview(f.manager, f.projectId);
    expect(tree.scope).toEqual({ current: 'tree', treeAvailable: true, projects: [{ id: f.projectId, name: '支付平台' }, { id: childId, name: '前端' }, { id: grandchildId, name: '小程序' }] });
    expect(tree.stages.total).toBe(3);
    expect(tree.stages.total).toBe((await work.queryIssues(f.manager, f.projectId, { includeDescendants: true })).total);
    expect(tree.milestones.items).toEqual([expect.objectContaining({ id: childMilestone.id, projectId: childId, projectName: '前端' })]);
    expect(tree.subprojects).toEqual([{ id: childId, name: '前端', archived: false, open: 2, active: 0, overdue: 0 }]);

    const own = await work.projectOverview(f.manager, f.projectId, undefined, 'project');
    expect(own.scope).toMatchObject({ current: 'project', treeAvailable: true, projects: [{ id: f.projectId }] });
    expect(own.stages.total).toBe(1);
    expect(own.milestones.items).toEqual([]);

    // A member of the parent may not see the sub-projects' work, so asking for them still gives the project alone.
    const member = await work.projectOverview(f.member, f.projectId, undefined, 'tree');
    expect(member.scope).toMatchObject({ current: 'project', treeAvailable: false });
    expect(member.stages.total).toBe(1);
    expect(JSON.stringify(member)).not.toContain(deep.title);

    const summaries = await work.projectWorkSummaries(f.manager, [f.projectId]);
    expect(summaries.items).toEqual([{ projectId: f.projectId, open: 1, active: 0, overdue: 0, tree: { projects: 3, open: 3, active: 0, overdue: 0 } }]);
    expect((await work.projectWorkSummaries(f.member, [f.projectId])).items[0]!.tree).toBeNull();
  });
});
