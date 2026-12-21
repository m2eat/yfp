import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import {
  allocations,
  auditEvents,
  commandActivities,
  capacityWindows,
  closeRuntime,
  createRuntime,
  externalIdentities,
  issueCommitments,
  issueDependencies,
  issueFeatureHistories,
  issueFeatureHistoryLinks,
  issueStatusChanges,
  issues,
  memberships,
  moduleJobs,
  notificationDeliveries,
  notifications,
  people,
  roleGrants,
  projectHandlerRules,
  projectModules,
  projects,
  projectStatuses,
  proposals,
  runEvents,
  runs,
  sessions,
  teams,
  tenants,
  workIntakes,
  type Runtime,
} from '@yfp/database';
import type { Actor, Duty, HandoffInput, ProposalView } from '@yfp/contracts';
import { workScenarioDefaults } from '@yfp/contracts';
import { failModuleJob, requireModuleJob } from '../src/module-jobs.js';
import { createBackend } from '../src/modules.js';
import { NotificationService } from '../src/notifications.js';
import { WorkService } from '../src/work.js';
import { createWorkNotificationSourceOwner } from '../src/notification-source-owners.js';

import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { enqueueJobForTest, runModuleJobForTest } from './module-job-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

/** These tests exercise strict arrangement; new projects default to simple collaboration. */
const strictScenario = { ...workScenarioDefaults('strict'), version: 1 };

let runtime: Runtime;
let work: WorkService;
let inbox: NotificationService;
const fixtureTenants = new Set<string>();
const monday = new Date();
monday.setUTCHours(0, 0, 0, 0);
monday.setUTCDate(monday.getUTCDate() + ((8 - monday.getUTCDay()) % 7 || 7));
const weekStart = monday.toISOString().slice(0, 10);
const dueAt = new Date(monday.getTime() + 4 * 86400000 + 9 * 3600000).toISOString();
const issueInput = { title: '交付可验收功能', body: '实现既定接口与页面', acceptance: '业务路径完成且权限检查通过', priority: 'medium' as const, estimateHours: 12, targetDate: null };

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  const notifications = new NotificationService(runtime);
  inbox = notifications;
  work = new WorkService(runtime, notifications);
  notifications.registerSourceOwner(createWorkNotificationSourceOwner(work));
  notifications.sealSourceOwners();
}, 30000);
afterEach(async () => {
  const tenantIds = [...fixtureTenants];
  fixtureTenants.clear();
  for (const tenantId of tenantIds) await cleanupTenant(tenantId);
});
afterAll(async () => { if (runtime) await closeRuntime(runtime); });

type Fixture = { tenantId: string; projectId: string; privateProjectId: string; manager: Actor; employee: Actor; outsider: Actor };
async function fixture(withCapacity = true): Promise<Fixture> {
  const tenantId = randomUUID(), teamId = randomUUID(), projectId = randomUUID(), privateProjectId = randomUUID();
  const manager: Actor = { tenantId, personId: randomUUID() };
  const employee: Actor = { tenantId, personId: randomUUID() };
  const outsider: Actor = { tenantId, personId: randomUUID() };
  await runtime.db.insert(tenants).values({ id: tenantId, name: '集成验证租户', feishuTenantKey: `test_${tenantId}` });
  fixtureTenants.add(tenantId);
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '研发团队' });
  await runtime.db.insert(projects).values([
    // Most tests here pin the duty rules; the open scope has its own describe block.
    { scenario: strictScenario, id: projectId, tenantId, teamId, name: '当前项目', handlerScope: 'duty' },
    { scenario: strictScenario, id: privateProjectId, tenantId, teamId, name: '无资格项目' },
  ]);
  await runtime.db.insert(people).values([
    { id: manager.personId, tenantId, name: '管理者' },
    { id: employee.personId, tenantId, name: '工程师', skills: ['TypeScript'] },
    { id: outsider.personId, tenantId, name: '其他项目管理员' },
  ]);
  await runtime.db.insert(memberships).values([
    { tenantId, projectId, personId: manager.personId },
    { tenantId, projectId, personId: employee.personId },
    { tenantId, projectId: privateProjectId, personId: outsider.personId },
  ]);
  await runtime.db.insert(roleGrants).values([
    organizationAdminGrant(tenantId, manager.personId),
    organizationAdminGrant(tenantId, outsider.personId),
    projectGrant(tenantId, manager.personId, projectId, 'manager'),
    projectGrant(tenantId, employee.personId, projectId, 'member'),
    projectGrant(tenantId, outsider.personId, privateProjectId, 'manager'),
  ]);
  if (withCapacity) await work.setCapacity(manager, projectId, { personId: employee.personId, weekStart, grossHours: 24, unavailableHours: 0, fixedHours: 4, bufferHours: 4, expectedVersion: null });
  return { tenantId, projectId, privateProjectId, manager, employee, outsider };
}
async function assignment(f: Fixture, title = issueInput.title) {
  const issue = await work.createIssue(f.manager, f.projectId, { ...issueInput, title });
  const proposal = await work.createProposal(f.manager, f.projectId, { issueId: issue.id, personId: f.employee.personId, weekStart, hours: 12, dueAt, rationale: '资格及本周容量符合；保留固定职责与缓冲' });
  return { issue, proposal };
}
const approval = (proposal: ProposalView) => ({ version: proposal.version, contentHash: proposal.contentHash });
/** A transition refused for exactly these unmet conditions, in this order. */
const blockedBy = (...codes: string[]) => ({ code: 'TRANSITION_BLOCKED', status: 409, details: { blockers: codes.map(code => expect.objectContaining({ code })) } });

async function cleanupTenant(tenantId: string): Promise<void> {
  await runtime.db.transaction(async tx => {
    await clearTestModuleState(tx, tenantId);
    await tx.delete(notificationDeliveries).where(eq(notificationDeliveries.tenantId, tenantId));
    await tx.delete(notifications).where(eq(notifications.tenantId, tenantId));
    await tx.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
    await tx.delete(runEvents).where(eq(runEvents.tenantId, tenantId));
    await tx.delete(proposals).where(eq(proposals.tenantId, tenantId));
    await tx.delete(workIntakes).where(eq(workIntakes.tenantId, tenantId));
    await tx.delete(issueDependencies).where(eq(issueDependencies.tenantId, tenantId));
    await tx.delete(issueFeatureHistoryLinks).where(eq(issueFeatureHistoryLinks.tenantId, tenantId));
    await tx.delete(issueFeatureHistories).where(eq(issueFeatureHistories.tenantId, tenantId));
    await tx.delete(issueCommitments).where(eq(issueCommitments.tenantId, tenantId));
    await tx.delete(allocations).where(eq(allocations.tenantId, tenantId));
    await tx.delete(issues).where(eq(issues.tenantId, tenantId));
    await tx.delete(runs).where(eq(runs.tenantId, tenantId));
    await tx.delete(capacityWindows).where(eq(capacityWindows.tenantId, tenantId));
    await tx.delete(sessions).where(eq(sessions.tenantId, tenantId));
    await tx.delete(externalIdentities).where(eq(externalIdentities.tenantId, tenantId));
    await tx.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
    await tx.delete(memberships).where(eq(memberships.tenantId, tenantId));
    // Default handler rules go with their project or module; modules have to go before their project.
    await tx.delete(projectHandlerRules).where(eq(projectHandlerRules.tenantId, tenantId));
    await tx.delete(projectModules).where(eq(projectModules.tenantId, tenantId));
    await tx.delete(projects).where(eq(projects.tenantId, tenantId));
    await tx.delete(people).where(eq(people.tenantId, tenantId));
    await tx.delete(teams).where(eq(teams.tenantId, tenantId));
    await tx.delete(tenants).where(eq(tenants.id, tenantId));
  });
}

describe('真实数据库中的派单和员工反馈', () => {
  it('后台直接调用也拒绝越项目、普通成员写入和跨租户身份', async () => {
    const f = await fixture();
    await expect(work.listIssues(f.manager, f.privateProjectId)).rejects.toMatchObject({ status: 403 });
    await expect(work.createIssue(f.outsider, f.projectId, issueInput)).rejects.toMatchObject({ status: 403 });
    await expect(work.listPeople(f.outsider, f.projectId)).rejects.toMatchObject({ status: 403 });
    await expect(work.listIssues({ ...f.manager, tenantId: randomUUID() }, f.projectId)).rejects.toMatchObject({ status: 403 });
  });

  it('同一授权集合的统计和排期窗口返回完整真实计数', async () => {
    const f = await fixture();
    const first = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '窗口左边界任务' });
    const last = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '窗口右边界任务' });
    const unscheduled = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '无完整排期任务' });
    const overdueAt = new Date(Date.now() - 60_000).toISOString();
    await runtime.db.update(issues).set({
      status: 'active', assigneeId: f.employee.personId, assignmentStatus: 'pending_ack',
      committedDueAt: overdueAt, plannedStart: '2040-05-01', plannedEnd: '2040-05-03',
    }).where(eq(issues.id, first.id));
    await runtime.db.update(issues).set({
      status: 'review', assigneeId: f.employee.personId, assignmentStatus: 'conflict',
      plannedStart: '2040-05-05', plannedEnd: '2040-05-07',
    }).where(eq(issues.id, last.id));
    await runtime.db.update(issues).set({
      status: 'backlog', assigneeId: f.manager.personId, assignmentStatus: 'accepted',
      plannedStart: '2040-05-08', plannedEnd: null,
    }).where(eq(issues.id, unscheduled.id));

    const scheduled = await work.queryIssues(f.manager, f.projectId, {
      mode: 'project', schedule: 'scheduled', windowStart: '2040-05-03', windowEnd: '2040-05-05', pageSize: 100,
    });
    expect(scheduled.total).toBe(2);
    expect(scheduled.items.map(issue => issue.id).sort()).toEqual([first.id, last.id].sort());
    expect((await work.queryIssues(f.manager, f.projectId, {
      mode: 'project', schedule: 'unscheduled', pageSize: 100,
    })).items.map(issue => issue.id)).toEqual([unscheduled.id]);

    const summary = await work.summarizeIssues(f.manager, f.projectId, { mode: 'project', includeDescendants: false, status: [] });
    expect(summary).toMatchObject({
      total: 3,
      byStatus: { triage: 0, backlog: 1, planned: 0, active: 1, review: 1, done: 0, cancelled: 0 },
      pendingConfirmation: 1,
      conflicts: 1,
      overdue: 1,
      scheduled: 2,
      unscheduled: 1,
      earliestPlannedStart: '2040-05-01',
    });

    await expect(work.projectWorkSummaries(f.manager, [f.projectId, f.privateProjectId]))
      .rejects.toMatchObject({ status: 403, code: 'PROJECT_SCOPE_DENIED' });
    // Every member reads all of the project; `personal` is only the "mine" filter.
    await expect(work.summarizeIssues(f.employee, f.projectId, { mode: 'project', status: [] })).resolves.toMatchObject({ total: 3 });
    await expect(work.summarizeIssues(f.employee, f.projectId, { mode: 'personal', status: [] })).resolves.toMatchObject({ total: 2 });
    await expect(work.queryIssues(f.manager, f.projectId, { mode: 'project', includeDescendants: true }))
      .rejects.toMatchObject({ status: 403, code: 'DESCENDANT_SCOPE_DENIED' });
    await expect(work.projectWorkSummaries(f.manager, [f.projectId])).resolves.toMatchObject({
      items: [{ projectId: f.projectId, open: 3, active: 1, overdue: 1 }],
    });
    await expect(work.projectWorkSummaries(f.employee, [f.projectId])).resolves.toMatchObject({
      items: [{ projectId: f.projectId, open: 3, active: 1, overdue: 1 }],
    });
  });

  it('容量只作参考：同一人员同周可以超额批准，超出部分记在提案上，重复批准不重复占用或通知', async () => {
    const f = await fixture();
    const a = await assignment(f, '任务 A');
    const b = await assignment(f, '任务 B');
    expect(a.proposal.content).toMatchObject({ capacityKnown: true, capacityRemaining: 16, overCapacityHours: 0 });
    await Promise.all([
      work.approveProposal(f.manager, a.proposal.id, approval(a.proposal)),
      work.approveProposal(f.manager, b.proposal.id, approval(b.proposal)),
    ]);
    const applied = (await work.listProposals(f.manager, f.projectId)).filter(proposal => proposal.status === 'applied');
    expect(applied).toHaveLength(2);
    const replay = await work.approveProposal(f.manager, applied[0]!.id, approval(applied[0]!));
    expect(replay.id).toBe(applied[0]!.id);
    const capacity = (await work.listCapacity(f.manager, f.projectId, weekStart)).find(row => row.person.id === f.employee.personId)!;
    expect(capacity.allocatedHours).toBe(24);
    expect(capacity.remainingHours).toBe(-8);
    expect(await work.listNotifications(f.employee)).toHaveLength(2);
    const c = await assignment(f, '任务 C');
    expect(c.proposal.content).toMatchObject({ capacityKnown: true, capacityRemaining: -8, overCapacityHours: 20 });
  });

  it('通知收件箱按游标分页、可只看未读和搜索，未读数只计仍可读的通知', async () => {
    const f = await fixture();
    for (const title of ['分页一', '分页二', '分页三', '分页四', '分页五']) {
      const item = await assignment(f, title);
      await work.approveProposal(f.manager, item.proposal.id, approval(item.proposal));
    }
    const all = await inbox.listNotifications(f.employee);
    expect(all).toHaveLength(5);
    const paged: string[] = [];
    let cursor: { beforeAt: string; beforeId: string } | undefined;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await inbox.pageNotifications(f.employee, { limit: 2, ...cursor });
      expect(page.unreadCount).toBe(5);
      paged.push(...page.items.map(item => item.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(paged).toEqual(all.map(item => item.id));
    await inbox.markRead(f.employee, all[0]!.id);
    const unread = await inbox.pageNotifications(f.employee, { unread: '1' });
    expect(unread.items.map(item => item.id)).toEqual(all.slice(1).map(item => item.id));
    expect(unread.unreadCount).toBe(4);
    expect(unread.nextCursor).toBeNull();
    const term = all[2]!.message.slice(0, 6);
    const searched = await inbox.pageNotifications(f.employee, { q: term });
    expect(searched.items.length).toBeGreaterThan(0);
    expect(searched.items.every(item => item.message.includes(term))).toBe(true);
  });

  it('排期提案按游标分页、按状态与关键词筛选，可按编号精确读取，计数不随筛选变化', async () => {
    const f = await fixture();
    const made = [];
    for (const title of ['提案甲', '提案乙', '提案丙', '提案丁']) made.push(await assignment(f, title));
    await work.approveProposal(f.manager, made[0]!.proposal.id, approval(made[0]!.proposal));
    const all = await work.listProposals(f.manager, f.projectId);
    const newest = [...all].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).map(proposal => proposal.id);
    const paged: string[] = [];
    let cursor: { beforeAt: string; beforeId: string } | undefined;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await work.pageProposals(f.manager, f.projectId, { limit: 3, ...cursor });
      expect(page.counts).toEqual({ all: 4, pending: 3, applied: 1, rejected: 0 });
      paged.push(...page.items.map(proposal => proposal.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(paged).toEqual(newest);
    const pending = await work.pageProposals(f.manager, f.projectId, { status: 'pending' });
    expect(pending.items.map(proposal => proposal.status)).toEqual(['pending', 'pending', 'pending']);
    const byTitle = await work.pageProposals(f.manager, f.projectId, { q: '提案丙' });
    expect(byTitle.items.map(proposal => proposal.content.issueTitle)).toEqual(['提案丙']);
    const exact = await work.pageProposals(f.manager, f.projectId, { ids: [made[1]!.proposal.id, made[3]!.proposal.id].join(',') });
    expect(exact.items.map(proposal => proposal.id).sort()).toEqual([made[1]!.proposal.id, made[3]!.proposal.id].sort());
    await expect(work.pageProposals(f.manager, f.projectId, { ids: 'not-an-id' })).rejects.toMatchObject({ code: 'INVALID_PROPOSAL_IDS' });
  });

  it('错误内容哈希和过期提案均不能消耗批准', async () => {
    const f = await fixture();
    const a = await assignment(f);
    await expect(work.approveProposal(f.manager, a.proposal.id, { version: 1, contentHash: '0'.repeat(64) })).rejects.toMatchObject({ status: 409 });
    const b = await assignment(f, '过期提案');
    await runtime.db.update(proposals).set({ expiresAt: new Date(Date.now() - 60000).toISOString() }).where(eq(proposals.id, b.proposal.id));
    await expect(work.approveProposal(f.manager, b.proposal.id, approval(b.proposal))).rejects.toMatchObject({ status: 409 });
    expect((await work.listIssues(f.manager, f.projectId)).every(issue => issue.status === 'backlog')).toBe(true);
    expect((await work.listCapacity(f.manager, f.projectId, weekStart)).find(row => row.person.id === f.employee.personId)?.allocatedHours).toBe(0);
    expect(await work.listNotifications(f.employee)).toEqual([]);
  });

  it('冲突反馈释放暂定容量且不自动承诺，其他人及旧版本不能代替确认', async () => {
    const f = await fixture();
    const { proposal } = await assignment(f);
    await work.approveProposal(f.manager, proposal.id, approval(proposal));
    const [issue] = await work.listIssues(f.employee, f.projectId);
    await expect(work.respondToIssue(f.manager, issue.id, { version: issue.rowVersion, response: 'accept', note: '' })).rejects.toMatchObject({ status: 403 });
    const conflict = await work.respondToIssue(f.employee, issue.id, { version: issue.rowVersion, response: 'conflict', note: '与已确认上线值班冲突，需要协调' });
    expect(conflict.assignmentStatus).toBe('conflict');
    expect(conflict.committedDueAt).toBeNull();
    expect((await work.listCapacity(f.manager, f.projectId, weekStart)).find(row => row.person.id === f.employee.personId)?.allocatedHours).toBe(0);
    await expect(work.respondToIssue(f.employee, issue.id, { version: issue.rowVersion, response: 'accept', note: '' })).rejects.toMatchObject({ status: 409 });
    await work.transitionIssue(f.manager, issue.id, { version: conflict.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } });
    expect((await work.listCommitments(f.manager, issue.id))[0]).toMatchObject({ state: 'cancelled' });
  });

  it('本人确认才形成承诺，员工不能替管理者完成验收，验收后释放容量', async () => {
    const f = await fixture();
    const { proposal } = await assignment(f);
    await work.approveProposal(f.manager, proposal.id, approval(proposal));
    const [issue] = await work.listIssues(f.employee, f.projectId);
    expect(issue.committedDueAt).toBeNull();
    expect(new Date(issue.proposedDueAt!).toISOString()).toBe(dueAt);
    const accepted = await work.respondToIssue(f.employee, issue.id, { version: issue.rowVersion, response: 'accept', note: '确认' });
    expect(new Date(accepted.committedDueAt!).toISOString()).toBe(dueAt);
    const active = await work.transitionIssue(f.employee, issue.id, { version: accepted.rowVersion, status: 'active' });
    const review = await work.transitionIssue(f.employee, issue.id, { version: active.rowVersion, status: 'review' });
    await expect(work.transitionIssue(f.employee, issue.id, { version: review.rowVersion, status: 'done' })).rejects.toMatchObject(blockedBy('ISSUE_ACCEPTANCE_REQUIRED'));
    const done = await work.transitionIssue(f.manager, issue.id, { version: review.rowVersion, status: 'done' });
    expect(done.status).toBe('done');
    expect((await work.listCapacity(f.manager, f.projectId, weekStart)).find(row => row.person.id === f.employee.personId)?.remainingHours).toBe(16);
  });

  it('缺失或陈旧容量不是空闲：按每周默认工时估算并在提案上标明，不拒绝', async () => {
    const f = await fixture();
    const issue = await work.createIssue(f.manager, f.projectId, issueInput);
    const missing = await work.createProposal(f.manager, f.projectId, { issueId: issue.id, personId: f.manager.personId, weekStart, hours: 12, dueAt, rationale: '没有容量记录' });
    expect(missing.content).toMatchObject({ capacityKnown: false, capacityVersion: null, capacityRemaining: 40, overCapacityHours: 0 });
    await runtime.db.update(capacityWindows).set({ updatedAt: new Date(Date.now() - 15 * 86400000).toISOString() }).where(eq(capacityWindows.personId, f.employee.personId));
    const other = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '另一项' });
    const stale = await work.createProposal(f.manager, f.projectId, { issueId: other.id, personId: f.employee.personId, weekStart, hours: 50, dueAt, rationale: '容量已过期且超出' });
    expect(stale.content).toMatchObject({ capacityKnown: false, capacityRemaining: 40, overCapacityHours: 10 });
    expect((await work.listCapacity(f.manager, f.projectId, weekStart)).find(row => row.person.id === f.employee.personId)?.known).toBe(false);
    await work.approveProposal(f.manager, stale.id, approval(stale));
  });

  it('候选人汇总保留项目授权、资格原因与所选周容量', async () => {
    const f = await fixture();
    const candidates = await work.listProjectCandidates(f.manager, f.projectId, { duty: 'executor', weekStart });
    const employee = candidates.find(candidate => candidate.person.id === f.employee.personId)!;
    expect(employee).toMatchObject({
      person: { skills: ['TypeScript'], active: true },
      membership: { role: 'member', duties: ['executor'], acceptingWork: true },
      capacity: { weekStart, known: true, availableHours: 16, allocatedHours: 0, remainingHours: 16 },
      eligible: true,
      reasons: [],
    });

    await runtime.db.update(memberships).set({
      acceptingWork: false,
      duties: ['reviewer'],
    }).where(and(
      eq(memberships.tenantId, f.tenantId),
      eq(memberships.projectId, f.projectId),
      eq(memberships.personId, f.employee.personId),
    ));
    await runtime.db.update(roleGrants).set({
      validUntil: new Date(Date.now() - 1_000).toISOString(),
    }).where(and(
      eq(roleGrants.tenantId, f.tenantId),
      eq(roleGrants.personId, f.employee.personId),
      eq(roleGrants.resourceType, 'work.project'),
      eq(roleGrants.resourceId, f.projectId),
    ));
    const ineligible = (await work.listProjectCandidates(f.manager, f.projectId, { duty: 'executor', weekStart }))
      .find(candidate => candidate.person.id === f.employee.personId)!;
    expect(ineligible).toMatchObject({ eligible: false, capacity: { known: true, remainingHours: 16 } });
    expect(ineligible.reasons).toEqual(['membership_expired', 'not_accepting_work', 'duty_not_assigned']);
    await expect(work.listProjectCandidates(f.outsider, f.projectId, { weekStart })).rejects.toMatchObject({ status: 403 });

    const childProjectId = randomUUID();
    const [project] = await runtime.db.select({ teamId: projects.teamId }).from(projects).where(eq(projects.id, f.projectId));
    await runtime.db.update(roleGrants).set({ includeDescendants: true }).where(and(
      eq(roleGrants.tenantId, f.tenantId),
      eq(roleGrants.personId, f.manager.personId),
      eq(roleGrants.resourceType, 'work.project'),
      eq(roleGrants.resourceId, f.projectId),
    ));
    await runtime.db.insert(projects).values({
      scenario: strictScenario,
      id: childProjectId,
      tenantId: f.tenantId,
      teamId: project!.teamId,
      parentId: f.projectId,
      name: '继承管理范围子项目',
    });
    await runtime.db.insert(memberships).values({
      tenantId: f.tenantId,
      projectId: childProjectId,
      personId: f.employee.personId,
    });
    await runtime.db.insert(roleGrants).values(projectGrant(
      f.tenantId, f.employee.personId, childProjectId, 'member',
    ));
    const inheritedCandidates = await work.listProjectCandidates(f.manager, childProjectId, { weekStart });
    expect(inheritedCandidates.map(candidate => candidate.person.id)).toContain(f.employee.personId);
  });

  it('移除项目资格后，历史通知也不能继续泄露项目任务', async () => {
    const f = await fixture();
    const { proposal } = await assignment(f);
    await work.approveProposal(f.manager, proposal.id, approval(proposal));
    expect((await work.listNotifications(f.employee))[0].source.resource).toEqual({
      owner: 'work', type: 'issue', contractVersion: 1, id: proposal.content.issueId,
    });
    await runtime.db.delete(memberships).where(and(
      eq(memberships.tenantId, f.tenantId), eq(memberships.projectId, f.projectId),
      eq(memberships.personId, f.employee.personId),
    ));
    await runtime.db.delete(roleGrants).where(and(
      eq(roleGrants.tenantId, f.tenantId), eq(roleGrants.resourceType, 'work.project'),
      eq(roleGrants.resourceId, f.projectId), eq(roleGrants.personId, f.employee.personId),
    ));
    expect(await work.listNotifications(f.employee)).toEqual([]);
  });

  it('关联的功能历史可在子项目工作项读取，但不会授予父项目工作项访问', async () => {
    const f = await fixture();
    const childId = randomUUID();
    const siblingId = randomUUID();
    const childExecutor: Actor = { tenantId: f.tenantId, personId: randomUUID() };
    const [project] = await runtime.db.select({ teamId: projects.teamId }).from(projects).where(eq(projects.id, f.projectId));
    await runtime.db.insert(projects).values([
      { scenario: strictScenario, id: childId, tenantId: f.tenantId, teamId: project!.teamId, parentId: f.projectId, name: '后端执行' },
      { scenario: strictScenario, id: siblingId, tenantId: f.tenantId, teamId: project!.teamId, parentId: f.projectId, name: '前端执行' },
    ]);
    await runtime.db.insert(people).values({ id: childExecutor.personId, tenantId: f.tenantId, name: '子项目执行者' });
    await runtime.db.insert(memberships).values({ tenantId: f.tenantId, projectId: childId, personId: childExecutor.personId });
    await runtime.db.insert(roleGrants).values(projectGrant(f.tenantId, childExecutor.personId, childId, 'member'));
    await expect(work.createIssue(f.manager, childId, issueInput)).rejects.toMatchObject({ status: 403 });
    await runtime.db.update(roleGrants).set({ includeDescendants: true }).where(and(
      eq(roleGrants.tenantId, f.tenantId),
      eq(roleGrants.personId, f.manager.personId),
      eq(roleGrants.resourceType, 'work.project'),
      eq(roleGrants.resourceId, f.projectId),
    ));
    const feature = await work.createIssue(f.manager, f.projectId, {
      ...issueInput,
      kind: 'feature',
      title: '优惠券业务规则',
      body: '跨前后端保持相同折扣计算',
      acceptance: '三个执行项目均遵循验收标准',
    });
    const childIssue = await work.createIssue(f.manager, childId, { ...issueInput, kind: 'bug' });
    const historyId = randomUUID();
    await runtime.db.insert(issueFeatureHistories).values({
      id: historyId,
      tenantId: f.tenantId,
      issueId: feature.id,
      version: 2,
      title: feature.title,
      body: '保留的历史功能文本',
      acceptance: feature.acceptance,
      createdBy: f.manager.personId,
      approvedBy: f.manager.personId,
      approvedAt: new Date().toISOString(),
      wasCurrent: true,
    });
    await runtime.db.insert(issueFeatureHistoryLinks).values({
      tenantId: f.tenantId,
      issueId: childIssue.id,
      featureIssueId: feature.id,
      featureHistoryId: historyId,
    });
    await work.setDependencies(f.manager, childIssue.id, {
      version: childIssue.rowVersion,
      dependencies: [{ dependsOnIssueId: feature.id, kind: 'relates' }],
    });
    await expect(work.getIssue(childExecutor, feature.id)).rejects.toMatchObject({ status: 403 });
    await expect(work.getIssue(childExecutor, childIssue.id)).resolves.toMatchObject({
      id: childIssue.id,
      dependencySummaries: [],
    });
    await expect(work.listWorkItemVersions(childExecutor, childIssue.id)).resolves.toEqual([
      expect.objectContaining({
        id: historyId,
        issueId: feature.id,
        version: 2,
        body: '保留的历史功能文本',
        wasCurrent: true,
      }),
    ]);
    await expect(work.createIssue(childExecutor, siblingId, issueInput)).rejects.toMatchObject({ status: 403 });
  });

  it('分诊接纳保留选定的 Feature 类型且拒绝重复接纳', async () => {
    const f = await fixture();
    const intake = await work.createIntake(f.employee, f.projectId, { title: '新增导出能力', body: '团队需要导出交付记录' });
    const accepted = await work.acceptIntake(f.manager, intake.id, {
      version: intake.rowVersion,
      issue: { ...issueInput, title: intake.title, kind: 'feature' },
    });
    expect(await work.getIssue(f.manager, accepted.id)).toMatchObject({ kind: 'feature', status: 'backlog' });
    await expect(work.acceptIntake(f.manager, intake.id, {
      version: intake.rowVersion,
      issue: { ...issueInput, kind: 'bug' },
    })).rejects.toMatchObject({ status: 409 });
  });

  it('硬前置依赖阻止成环', async () => {
    const f = await fixture();
    const first = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '先完成的任务' });
    const second = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '后完成的任务' });
    await work.setDependencies(f.manager, first.id, {
      version: first.rowVersion,
      dependencies: [{ dependsOnIssueId: second.id, kind: 'blocks' }],
    });
    await expect(work.setDependencies(f.manager, second.id, {
      version: second.rowVersion,
      dependencies: [{ dependsOnIssueId: first.id, kind: 'blocks' }],
    })).rejects.toMatchObject({ status: 409 });
  });

  it('改派改期只经提案批准，替换当前容量且保留旧承诺', async () => {
    const f = await fixture();
    const { proposal } = await assignment(f);
    await work.approveProposal(f.manager, proposal.id, approval(proposal));
    const assigned = (await work.listIssues(f.employee, f.projectId))[0]!;
    const accepted = await work.respondToIssue(f.employee, assigned.id, {
      version: assigned.rowVersion,
      response: 'accept',
      note: '确认初始承诺',
    });
    const revisedDueAt = new Date(monday.getTime() + 3 * 86400000 + 9 * 3600000).toISOString();
    const replan = await work.createProposal(f.manager, f.projectId, {
      issueId: accepted.id,
      personId: f.employee.personId,
      weekStart,
      hours: 8,
      dueAt: revisedDueAt,
      plannedStart: weekStart,
      plannedEnd: revisedDueAt.slice(0, 10),
      rationale: '范围未变，更早可交付，需重新确认承诺',
    });
    await work.approveProposal(f.manager, replan.id, approval(replan));
    const pending = await work.getIssue(f.employee, accepted.id);
    expect(pending.assignmentStatus).toBe('pending_ack');
    expect(pending.committedDueAt).toBeNull();
    const history = await work.listCommitments(f.manager, accepted.id);
    expect(history.map(item => item.state).sort()).toEqual(['pending_ack', 'superseded']);
    expect((await work.listCapacity(f.manager, f.projectId, weekStart)).find(item => item.person.id === f.employee.personId)?.allocatedHours).toBe(8);
    const recommitted = await work.respondToIssue(f.employee, pending.id, {
      version: pending.rowVersion,
      response: 'accept',
      note: '确认修订承诺',
    });
    expect(new Date(recommitted.committedDueAt!).toISOString()).toBe(revisedDueAt);
    expect((await work.listCommitments(f.manager, accepted.id)).map(item => item.state).sort()).toEqual(['committed', 'superseded']);
  });

  it('keeps a failed job terminal when owner settlement rolls back and retries only the bounded settlement', async () => {
    const f = await fixture();
    const runId = randomUUID();
    const job = await enqueueJobForTest(runtime, f.manager, {
      key: 'agent-run', source: { owner: 'agent', key: `run:${runId}` },
      payload: { runId }, dedupeKey: `run:${runId}`, participants: ['work'],
    });
    await runtime.db.insert(runs).values({
      id: runId, tenantId: f.tenantId, actorId: f.manager.personId, jobId: job.id, prompt: 'bounded settlement regression',
    });
    const backend = createBackend(runtime);
    const unavailable = new Error('Owner settlement unavailable');
    let failSettlement = true;
    const assembly = {
      ...backend,
      workers: backend.workers.map(worker => worker.name !== 'agent-run' ? worker : {
        ...worker,
        settle: async (...args: Parameters<NonNullable<typeof worker.settle>>) => {
          await worker.settle!(...args);
          if (failSettlement) throw unavailable;
        },
      }),
    };
    const execute = async () => {
      await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '已提交的作业业务事实' });
      failModuleJob('OWNER_ACTION_REJECTED');
    };
    await expect(runModuleJobForTest(runtime, 'agent-run', { runId }, execute, assembly)).rejects.toBe(unavailable);
    const [terminal] = await runtime.db.select().from(moduleJobs).where(eq(moduleJobs.id, job.id));
    expect(terminal).toMatchObject({ status: 'failed', reason: 'OWNER_ACTION_REJECTED', finalizedAt: null, attempt: 1 });
    expect((await runtime.db.select().from(runs).where(eq(runs.id, runId)))[0]).toMatchObject({ status: 'queued' });

    failSettlement = false;
    await runModuleJobForTest(runtime, 'agent-run', { runId }, execute, assembly);
    const [finalized] = await runtime.db.select().from(moduleJobs).where(eq(moduleJobs.id, job.id));
    expect(finalized).toMatchObject({ status: 'failed', reason: 'OWNER_ACTION_REJECTED', attempt: 1 });
    expect(finalized!.finalizedAt).not.toBeNull();
    expect((await runtime.db.select().from(runs).where(eq(runs.id, runId)))[0]).toMatchObject({ status: 'cancelled' });
    expect((await work.listIssues(f.manager, f.projectId)).map(issue => issue.title)).toEqual(['已提交的作业业务事实']);
  });

  it('只允许当前已认领作业写入提案，并对重放和旧 token 维持围栏', async () => {
    const f = await fixture();
    const issue = await work.createIssue(f.manager, f.projectId, issueInput);
    const runId = randomUUID();
    const scope = {
      owner: 'work',
      type: 'project',
      contractVersion: 1,
      data: { projectId: f.projectId, managerOnly: true },
    };
    const target = { owner: 'work', type: 'project', id: f.projectId, contractVersion: 1 };
    const job = await enqueueJobForTest(runtime, f.manager, {
      key: 'agent-run',
      source: { owner: 'agent', key: `run:${runId}` },
      payload: { runId },
      dedupeKey: `run:${runId}`,
      participants: ['work'],
    });
    await runtime.db.insert(runs).values({
      id: runId,
      tenantId: f.tenantId,
      jobId: job.id,
      scope,
      target,
      artifacts: [],
      actorId: f.manager.personId,
      prompt: '安排当前任务',
      status: 'queued',
    });
    const input = { issueId: issue.id, personId: f.employee.personId, weekStart, hours: 12, dueAt, rationale: '按当前容量安排' };
    let proposal: ProposalView | undefined;
    let token = '';
    await runModuleJobForTest(runtime, 'agent-run', { runId }, async () => {
      const execution = requireModuleJob(runtime, 'agent-run');
      token = execution.token;
      await runtime.db.update(runs).set({
        status: 'running',
        attempt: execution.attempt,
        executionToken: execution.token,
      }).where(and(eq(runs.tenantId, f.tenantId), eq(runs.id, runId), eq(runs.jobId, execution.id)));
      const saved = await work.createProposal(f.manager, f.projectId, input, { id: runId, token: execution.token });
      proposal = saved;
      await expect(work.createProposal(f.manager, f.projectId, input, { id: runId, token: execution.token })).resolves.toMatchObject({ id: saved.id });
      await expect(work.createProposal(
        f.manager,
        f.projectId,
        { ...input, rationale: '不同输入' },
        { id: runId, token: randomUUID() },
      )).rejects.toMatchObject({ status: 409, code: 'RUN_NOT_WRITABLE' });
    });
    if (!proposal) throw new Error('Expected the claimed Agent run to save its proposal');
    expect(await work.listProposals(f.manager, f.projectId)).toHaveLength(1);
    expect((await work.listIssues(f.manager, f.projectId))[0].assigneeId).toBeNull();
    await expect(work.createProposal(f.manager, f.projectId, input, { id: runId, token })).rejects.toMatchObject({
      status: 409,
      code: 'JOB_EXECUTION_REQUIRED',
    });
  });
  it('个人工作跨项目汇总四类真实关联，按项目授权排除越权和归档项目', async () => {
    const f = await fixture();
    await runtime.db.update(memberships).set({ duties: ['executor', 'reviewer', 'acceptor'] })
      .where(and(eq(memberships.projectId, f.projectId), eq(memberships.personId, f.employee.personId)));
    const secondProjectId = randomUUID();
    const archivedProjectId = randomUUID();
    const [project] = await runtime.db.select({ teamId: projects.teamId }).from(projects).where(eq(projects.id, f.projectId));
    await runtime.db.insert(projects).values([
      { scenario: strictScenario, id: secondProjectId, tenantId: f.tenantId, teamId: project!.teamId, name: '第二个可访问项目' },
      { scenario: strictScenario, id: archivedProjectId, tenantId: f.tenantId, teamId: project!.teamId, name: '已归档项目', archived: true },
    ]);
    await runtime.db.insert(memberships).values([
      { tenantId: f.tenantId, projectId: secondProjectId, personId: f.manager.personId },
      { tenantId: f.tenantId, projectId: secondProjectId, personId: f.employee.personId, duties: ['executor', 'reviewer', 'acceptor'] },
      { tenantId: f.tenantId, projectId: archivedProjectId, personId: f.employee.personId },
    ]);
    await runtime.db.insert(roleGrants).values([
      projectGrant(f.tenantId, f.manager.personId, secondProjectId, 'manager'),
      projectGrant(f.tenantId, f.employee.personId, secondProjectId, 'member'),
      projectGrant(f.tenantId, f.employee.personId, archivedProjectId, 'member'),
    ]);

    const assignedAndReviewing = await work.createIssue(f.manager, f.projectId, {
      ...issueInput, title: '本人执行且评审', reviewerId: f.employee.personId,
    });
    const owned = await work.createIssue(f.manager, secondProjectId, { ...issueInput, title: '本人发起的任务' });
    await runtime.db.update(issues).set({ ownerId: f.employee.personId }).where(eq(issues.id, owned.id));
    const intake = await work.createIntake(f.employee, secondProjectId, { title: '本人发起的需求', body: '需要真实受理' });
    const requested = await work.acceptIntake(f.manager, intake.id, {
      version: intake.rowVersion,
      issue: { ...issueInput, title: '受理本人需求' },
    });
    const accepting = await work.createIssue(f.manager, secondProjectId, {
      ...issueInput, title: '本人验收的任务', acceptorId: f.employee.personId,
    });
    await runtime.db.update(issues).set({
      assigneeId: f.employee.personId, assignmentStatus: 'accepted', status: 'active',
    }).where(eq(issues.id, assignedAndReviewing.id));

    await runtime.db.insert(issues).values([
      {
        id: randomUUID(), tenantId: f.tenantId, projectId: f.privateProjectId, teamId: project!.teamId,
        title: '普通成员无资格的本人任务', body: '', acceptance: '', ownerId: f.employee.personId,
        priority: 'medium', kind: 'feature', status: 'backlog',
      },
      {
        id: randomUUID(), tenantId: f.tenantId, projectId: f.projectId, teamId: project!.teamId,
        title: '管理员无资格的本人任务', body: '', acceptance: '', ownerId: f.outsider.personId,
        priority: 'medium', kind: 'feature', status: 'backlog',
      },
      {
        id: randomUUID(), tenantId: f.tenantId, projectId: archivedProjectId, teamId: project!.teamId,
        title: '归档项目的本人任务', body: '', acceptance: '', ownerId: f.employee.personId,
        priority: 'medium', kind: 'feature', status: 'backlog',
      },
    ]);

    const all = await work.queryPersonalWork(f.employee, { pageSize: 100 });
    expect(all.total).toBe(4);
    expect(all.items.map(item => item.id).sort()).toEqual([assignedAndReviewing.id, owned.id, requested.id, accepting.id].sort());
    // The assignee also handles the work while it is planned or active.
    expect(all.items.find(item => item.id === assignedAndReviewing.id)?.relations).toEqual(['assigned', 'reviewing', 'handling']);
    expect(all.items.find(item => item.id === owned.id)?.relations).toEqual(['created']);
    expect(all.items.find(item => item.id === requested.id)?.relations).toEqual(['created']);
    expect(all.items.find(item => item.id === accepting.id)?.relations).toEqual(['accepting']);
    expect((await work.queryPersonalWork(f.employee, { relation: 'assigned', pageSize: 100 })).items.map(item => item.id))
      .toEqual([assignedAndReviewing.id]);
    expect((await work.queryPersonalWork(f.employee, { relation: 'created', pageSize: 100 })).items.map(item => item.id).sort())
      .toEqual([owned.id, requested.id].sort());
    await expect(work.queryPersonalWork(f.employee, { projectId: archivedProjectId })).rejects
      .toMatchObject({ status: 409, code: 'PROJECT_ARCHIVED' });
    await expect(work.queryPersonalWork(f.outsider, { pageSize: 100 })).resolves.toMatchObject({ total: 0, items: [] });
  });

  it('个人工作动作筛选和摘要只统计本人待确认、评审、冲突及有效逾期承诺', async () => {
    const f = await fixture();
    await runtime.db.update(memberships).set({ duties: ['executor', 'reviewer', 'acceptor'] })
      .where(and(eq(memberships.projectId, f.projectId), eq(memberships.personId, f.employee.personId)));
    const pending = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '待本人确认' });
    const reviewing = await work.createIssue(f.manager, f.projectId, {
      ...issueInput, title: '待本人评审', reviewerId: f.employee.personId,
    });
    const conflict = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '本人安排冲突' });
    const otherPending = await work.createIssue(f.manager, f.projectId, {
      ...issueInput, title: '他人待确认', reviewerId: f.employee.personId,
    });
    const overdue = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '本人已逾期承诺' });
    const completedOverdue = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '已完成的历史逾期' });
    const overdueAt = new Date(Date.now() - 60_000).toISOString();
    await Promise.all([
      runtime.db.update(issues).set({
        assigneeId: f.employee.personId, assignmentStatus: 'pending_ack', status: 'planned',
      }).where(eq(issues.id, pending.id)),
      runtime.db.update(issues).set({ status: 'review' }).where(eq(issues.id, reviewing.id)),
      runtime.db.update(issues).set({
        assigneeId: f.employee.personId, assignmentStatus: 'conflict', status: 'planned',
      }).where(eq(issues.id, conflict.id)),
      runtime.db.update(issues).set({
        assigneeId: f.manager.personId, assignmentStatus: 'pending_ack', status: 'planned',
      }).where(eq(issues.id, otherPending.id)),
      runtime.db.update(issues).set({
        assigneeId: f.employee.personId, assignmentStatus: 'accepted', status: 'active', committedDueAt: overdueAt,
      }).where(eq(issues.id, overdue.id)),
      runtime.db.update(issues).set({
        assigneeId: f.employee.personId, assignmentStatus: 'accepted', status: 'done', committedDueAt: overdueAt,
      }).where(eq(issues.id, completedOverdue.id)),
    ]);

    const idsFor = async (focus: 'pending' | 'review' | 'conflict' | 'overdue') =>
      (await work.queryPersonalWork(f.employee, { focus, pageSize: 100 })).items.map(item => item.id);
    expect(await idsFor('pending')).toEqual([pending.id]);
    expect(await idsFor('review')).toEqual([reviewing.id]);
    expect(await idsFor('conflict')).toEqual([conflict.id]);
    expect(await idsFor('overdue')).toEqual([overdue.id]);
    await expect(work.summarizePersonalWork(f.employee, {})).resolves.toMatchObject({
      total: 6,
      byStatus: { triage: 0, backlog: 0, planned: 3, active: 1, review: 1, done: 1, cancelled: 0 },
      counts: { open: 5, pendingConfirmation: 1, review: 1, conflicts: 1, overdue: 1 },
    });
  });

  it('个人工作超过单页时稳定分页，摘要仍统计完整授权关联集合', async () => {
    const f = await fixture();
    const [project] = await runtime.db.select({ teamId: projects.teamId }).from(projects).where(eq(projects.id, f.projectId));
    await runtime.db.insert(issues).values(Array.from({ length: 101 }, (_, index) => ({
      id: randomUUID(), tenantId: f.tenantId, projectId: f.projectId, teamId: project!.teamId,
      title: `分页个人任务 ${index}`, body: '', acceptance: '', ownerId: f.employee.personId,
      priority: 'medium' as const, kind: 'feature' as const, status: 'backlog' as const,
    })));

    const first = await work.queryPersonalWork(f.employee, { search: '分页个人任务', page: 1, pageSize: 100 });
    const second = await work.queryPersonalWork(f.employee, { search: '分页个人任务', page: 2, pageSize: 100 });
    expect(first.total).toBe(101);
    expect(first.items).toHaveLength(100);
    expect(second.items).toHaveLength(1);
    expect(new Set([...first.items, ...second.items].map(item => item.id))).toHaveLength(101);
    await expect(work.summarizePersonalWork(f.employee, { search: '分页个人任务' })).resolves.toMatchObject({
      total: 101,
      byStatus: { triage: 0, backlog: 101, planned: 0, active: 0, review: 0, done: 0, cancelled: 0 },
      counts: { open: 101, pendingConfirmation: 0, review: 0, conflicts: 0, overdue: 0 },
    });
  });

  it('行政活动协作无需工时或评审，但仍要求真实负责人确认、依赖解除和本人完成', async () => {
    const f = await fixture(false);
    const scenario = await work.updateScenario(f.manager, f.projectId, {
      expectedVersion: 1, settings: workScenarioDefaults('simple'), reason: '行政活动筹备不使用工时安排',
    });
    const issue = await work.createIssue(f.manager, f.projectId, { title: '确认活动场地', scenarioVersion: scenario.version });
    const prerequisite = await work.createIssue(f.manager, f.projectId, { title: '确认活动预算', scenarioVersion: scenario.version });
    const linked = await work.setDependencies(f.manager, issue.id, {
      version: issue.rowVersion, dependencies: [{ dependsOnIssueId: prerequisite.id, kind: 'blocks' }],
    });
    const assigned = await work.assignSimpleIssue(f.manager, linked.id, {
      version: linked.rowVersion, personId: f.employee.personId, reason: '由行政联系人确认场地',
    });
    expect(assigned).toMatchObject({ status: 'planned', assignmentStatus: 'pending_ack', estimateHours: null, reviewerId: null, acceptorId: null, workflow: { preset: 'simple', scenarioVersion: 2 } });
    await expect(work.transitionIssue(f.employee, assigned.id, { version: assigned.rowVersion, status: 'active' })).rejects.toMatchObject({ code: 'INVALID_ISSUE_TRANSITION' });
    const accepted = await work.respondToIssue(f.employee, assigned.id, { version: assigned.rowVersion, response: 'accept', note: '确认负责，不承诺工时或截止' });
    expect(accepted.committedDueAt).toBeNull();
    await expect(work.transitionIssue(f.employee, accepted.id, { version: accepted.rowVersion, status: 'active' })).rejects.toMatchObject({ status: 409 });
    const unlinked = await work.setDependencies(f.manager, accepted.id, { version: accepted.rowVersion, dependencies: [] });
    const active = await work.transitionIssue(f.employee, unlinked.id, { version: unlinked.rowVersion, status: 'active' });
    await expect(work.transitionIssue(f.employee, active.id, { version: active.rowVersion, status: 'review' })).rejects.toMatchObject(blockedBy('WORKFLOW_REVIEW_NOT_SUPPORTED'));
    await expect(work.transitionIssue(f.manager, active.id, { version: active.rowVersion, status: 'done' })).rejects.toMatchObject({ code: 'ISSUE_ASSIGNEE_COMPLETION_REQUIRED' });
    const blocked = await work.blockIssue(f.employee, active.id, { version: active.rowVersion, reason: '场地方尚未确认' });
    await expect(work.transitionIssue(f.employee, blocked.id, { version: blocked.rowVersion, status: 'done' })).rejects.toMatchObject(blockedBy('ISSUE_BLOCKED'));
    const cleared = await work.blockIssue(f.employee, blocked.id, { version: blocked.rowVersion, reason: null });
    const done = await work.transitionIssue(f.employee, cleared.id, { version: cleared.rowVersion, status: 'done' });
    expect(done).toMatchObject({ status: 'done', estimateHours: null, committedDueAt: null });
    expect(await work.listCommitments(f.employee, done.id)).toEqual([]);
    expect((await work.listCapacity(f.manager, f.projectId, weekStart)).find(row => row.person.id === f.employee.personId))
      .toMatchObject({ known: false, availableHours: null, remainingHours: null, allocatedHours: 0 });
  });

  it('标为紧急时通知负责人，仍为紧急的后续修改不重复通知', async () => {
    const f = await fixture(false);
    const scenario = await work.updateScenario(f.manager, f.projectId, {
      expectedVersion: 1, settings: workScenarioDefaults('simple'), reason: '直接分派',
    });
    const issue = await work.createIssue(f.manager, f.projectId, { title: '修复线上支付回调', scenarioVersion: scenario.version });
    expect(issue.priority).toBe('medium');
    const urgentNotices = async () => (await runtime.db.select({ personId: notifications.personId }).from(notifications)
      .where(and(eq(notifications.tenantId, f.tenantId), eq(notifications.kind, 'issue_urgent')))).map(row => row.personId);
    const unassigned = await work.updateIssue(f.manager, issue.id, { version: issue.rowVersion, priority: 'urgent' });
    expect(await urgentNotices()).toEqual([]);
    const normal = await work.updateIssue(f.manager, unassigned.id, { version: unassigned.rowVersion, priority: 'high' });
    const assigned = await work.assignSimpleIssue(f.manager, normal.id, { version: normal.rowVersion, personId: f.employee.personId, reason: '熟悉支付回调' });
    const urgent = await work.updateIssue(f.manager, assigned.id, { version: assigned.rowVersion, priority: 'urgent' });
    expect(await urgentNotices()).toEqual([f.employee.personId]);
    const retitled = await work.updateIssue(f.manager, urgent.id, { version: urgent.rowVersion, title: '修复线上支付回调超时' });
    expect(await urgentNotices()).toHaveLength(1);
    const lowered = await work.updateIssue(f.manager, retitled.id, { version: retitled.rowVersion, priority: 'none' });
    await work.updateIssue(f.manager, lowered.id, { version: lowered.rowVersion, priority: 'urgent' });
    expect(await urgentNotices()).toEqual([f.employee.personId, f.employee.personId]);
  });

  it('协作人：只能是项目在职成员，自动关注并出现在我的工作中，不承担负责人；成员新建时只能填自己', async () => {
    const f = await fixture(false);
    const issue = await work.createIssue(f.manager, f.projectId, { ...issueInput, collaboratorIds: [f.employee.personId, f.employee.personId] });
    expect(issue.collaboratorIds).toEqual([f.employee.personId]);
    expect(issue.collaborators.map(person => person.name)).toEqual(['工程师']);
    expect(issue.assigneeId).toBeNull();
    const added = await runtime.db.select({ personId: notifications.personId }).from(notifications)
      .where(and(eq(notifications.tenantId, f.tenantId), eq(notifications.kind, 'issue_collaborator_added')));
    expect(added.map(row => row.personId)).toEqual([f.employee.personId]);
    expect(await work.getIssueWatch(f.employee, issue.id)).toMatchObject({ watching: true, implicit: ['collaborator'] });
    const mine = await work.queryPersonalWork(f.employee, { relation: 'collaborating' });
    expect(mine.items.map(item => [item.id, item.relations])).toEqual([[issue.id, ['collaborating']]]);
    expect((await work.queryPersonalWork(f.employee, {})).items.map(item => item.id)).toContain(issue.id);

    await expect(work.updateIssue(f.manager, issue.id, { version: issue.rowVersion, collaboratorIds: [f.outsider.personId] }))
      .rejects.toMatchObject({ code: 'COLLABORATOR_NOT_ELIGIBLE', status: 409 });
    await expect(work.createIssue(f.employee, f.projectId, { ...issueInput, collaboratorIds: [f.manager.personId] }))
      .rejects.toMatchObject({ code: 'ISSUE_CREATE_ASSIGNMENT_RESTRICTED', status: 403 });
    const own = await work.createIssue(f.employee, f.projectId, { ...issueInput, collaboratorIds: [f.employee.personId] });
    expect(own.collaboratorIds).toEqual([f.employee.personId]);

    const cleared = await work.updateIssue(f.manager, issue.id, { version: issue.rowVersion, collaboratorIds: [] });
    expect(cleared.collaborators).toEqual([]);
    expect(await work.getIssueWatch(f.employee, issue.id)).toMatchObject({ watching: false, implicit: [] });
    expect((await work.queryPersonalWork(f.employee, { relation: 'collaborating' })).items.map(item => item.id)).toEqual([own.id]);
  });

  it('项目模板更新不改变已确认严格承诺，仅显式迁移未安排事项并拒绝旧场景版本', async () => {
    const f = await fixture();
    const { issue, proposal } = await assignment(f);
    await work.approveProposal(f.manager, proposal.id, approval(proposal));
    const pending = await work.getIssue(f.employee, issue.id);
    const committed = await work.respondToIssue(f.employee, issue.id, { version: pending.rowVersion, response: 'accept', note: '按严格计划交付' });
    const untouched = await work.createIssue(f.manager, f.projectId, { title: '尚未安排的活动事项' });
    const commitmentsBefore = await work.listCommitments(f.manager, issue.id);
    const scenario = await work.updateScenario(f.manager, f.projectId, {
      expectedVersion: 1, settings: workScenarioDefaults('simple'), reason: '后续新增事项采用简洁协作，历史保持不变',
    });
    expect(await work.getIssue(f.manager, committed.id)).toMatchObject({ rowVersion: committed.rowVersion, workflow: { preset: 'strict', scenarioVersion: 1 }, committedDueAt: committed.committedDueAt });
    expect(await work.listCommitments(f.manager, issue.id)).toEqual(commitmentsBefore);
    expect((await work.listProposals(f.manager, f.projectId)).find(row => row.id === proposal.id))
      .toMatchObject({ status: 'applied', contentHash: proposal.contentHash, content: proposal.content });
    await expect(work.createIssue(f.manager, f.projectId, { title: '旧规则下的草稿', scenarioVersion: 1 })).rejects.toMatchObject({ code: 'WORK_SCENARIO_CHANGED' });
    await expect(work.migrateIssueWorkflow(f.manager, committed.id, { version: committed.rowVersion, scenarioVersion: scenario.version, reason: '不可迁移在途承诺' }))
      .rejects.toMatchObject({ code: 'WORKFLOW_MIGRATION_BLOCKED' });
    const migrated = await work.migrateIssueWorkflow(f.manager, untouched.id, { version: untouched.rowVersion, scenarioVersion: scenario.version, reason: '明确采用当前活动协作流程' });
    expect(migrated).toMatchObject({ title: untouched.title, status: 'backlog', workflow: { preset: 'simple', scenarioVersion: 2 } });
    await expect(work.createProposal(f.manager, f.projectId, { issueId: migrated.id, personId: f.employee.personId, weekStart, hours: 4, dueAt, rationale: '简洁事项不得走工时旁路' }))
      .rejects.toMatchObject({ code: 'SIMPLE_ASSIGNMENT_REQUIRED' });
    const active = await work.transitionIssue(f.employee, committed.id, { version: committed.rowVersion, status: 'active' });
    await expect(work.transitionIssue(f.employee, active.id, { version: active.rowVersion, status: 'done' })).rejects.toMatchObject({ code: 'ISSUE_ACCEPTANCE_REQUIRED' });
    const review = await work.transitionIssue(f.employee, active.id, { version: active.rowVersion, status: 'review' });
    expect((await work.transitionIssue(f.manager, review.id, { version: review.rowVersion, status: 'done' })).status).toBe('done');
  });

  it('场景配置和直接分派不能绕过项目资格或版本，容量未知的严格安排在提案上标明', async () => {
    const f = await fixture(false);
    const update = { expectedVersion: 1, settings: workScenarioDefaults('simple'), reason: '项目管理员选择场景' };
    await expect(work.updateScenario(f.employee, f.projectId, update)).rejects.toMatchObject({ code: 'MANAGER_ROLE_REQUIRED' });
    await expect(work.updateScenario(f.outsider, f.projectId, update)).rejects.toMatchObject({ status: 403 });
    const strict = await work.createIssue(f.manager, f.projectId, issueInput);
    await expect(work.assignSimpleIssue(f.manager, strict.id, { version: strict.rowVersion, personId: f.employee.personId, reason: '禁止绕过严格批准' }))
      .rejects.toMatchObject({ code: 'STRICT_ASSIGNMENT_REQUIRED' });
    expect((await work.createProposal(f.manager, f.projectId, { issueId: strict.id, personId: f.employee.personId, weekStart, hours: 4, dueAt, rationale: '未知容量不算空闲' })).content)
      .toMatchObject({ capacityKnown: false, capacityVersion: null });
    const results = await Promise.allSettled([
      work.updateScenario(f.manager, f.projectId, update),
      work.updateScenario(f.manager, f.projectId, { ...update, settings: { ...update.settings, defaultView: 'table' } }),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'WORK_SCENARIO_CHANGED' } });
    const simple = await work.createIssue(f.manager, f.projectId, { title: '对外活动联络', scenarioVersion: 2 });
    await expect(work.assignSimpleIssue(f.employee, simple.id, { version: simple.rowVersion, personId: f.employee.personId, reason: '成员不能给自己派单' }))
      .rejects.toMatchObject({ code: 'MANAGER_ROLE_REQUIRED' });
    await expect(work.assignSimpleIssue(f.manager, simple.id, { version: simple.rowVersion, personId: f.outsider.personId, reason: '无项目资格不得分派' }))
      .rejects.toMatchObject({ status: 409 });
    const assigned = await work.assignSimpleIssue(f.manager, simple.id, { version: simple.rowVersion, personId: f.employee.personId, reason: '负责人选择有效执行人' });
    const conflict = await work.respondToIssue(f.employee, assigned.id, { version: assigned.rowVersion, response: 'conflict', note: '活动时间冲突' });
    await expect(work.transitionIssue(f.employee, conflict.id, { version: conflict.rowVersion, status: 'active' })).rejects.toMatchObject({ code: 'INVALID_ISSUE_TRANSITION' });
    await expect(work.assignSimpleIssue(f.manager, simple.id, { version: simple.rowVersion, personId: f.employee.personId, reason: '拒绝旧版本重放' }))
      .rejects.toMatchObject({ code: 'ISSUE_VERSION_CONFLICT' });
  });

  it('待批安排仍绑定旧严格流程，模板变化不能改写批准内容或借迁移消除责任', async () => {
    const f = await fixture();
    const { issue, proposal } = await assignment(f);
    await work.updateScenario(f.manager, f.projectId, { expectedVersion: 1, settings: workScenarioDefaults('simple'), reason: '只调整新事项' });
    await expect(work.migrateIssueWorkflow(f.manager, issue.id, { version: issue.rowVersion, scenarioVersion: 2, reason: '不得抹去待批准义务' }))
      .rejects.toMatchObject({ code: 'WORKFLOW_MIGRATION_BLOCKED' });
    const approved = await work.approveProposal(f.manager, proposal.id, approval(proposal));
    expect(approved).toMatchObject({ status: 'applied', contentHash: proposal.contentHash, content: proposal.content });
    expect(await work.getIssue(f.manager, issue.id)).toMatchObject({ workflow: { preset: 'strict', scenarioVersion: 1 }, assignmentStatus: 'pending_ack' });
  });
});

describe('项目状态与状态历史', () => {
  async function simpleProject(f: Fixture) {
    return work.updateScenario(f.manager, f.projectId, { expectedVersion: 1, settings: workScenarioDefaults('simple'), reason: '直接分派' });
  }
  async function addStatus(f: Fixture, name: string, stage: 'active' | 'done' | 'cancelled', position: number, archived = false) {
    const [row] = await runtime.db.insert(projectStatuses).values({ tenantId: f.tenantId, projectId: f.projectId, name, stage, color: 'teal', position, archived }).returning();
    return row!;
  }
  const simpleVersions = new Map<string, number>();
  async function started(f: Fixture, title: string, statusId?: string) {
    if (!simpleVersions.has(f.projectId)) simpleVersions.set(f.projectId, (await simpleProject(f)).version);
    const issue = await work.createIssue(f.manager, f.projectId, { title, scenarioVersion: simpleVersions.get(f.projectId)! });
    const assigned = await work.assignSimpleIssue(f.manager, issue.id, { version: issue.rowVersion, personId: f.employee.personId, reason: '负责实现' });
    const accepted = await work.respondToIssue(f.employee, assigned.id, { version: assigned.rowVersion, response: 'accept', note: '' });
    return work.transitionIssue(f.employee, accepted.id, { version: accepted.rowVersion, status: 'active', ...(statusId ? { statusId } : {}) });
  }

  async function addMember(f: Fixture, name: string, duties: Duty[]): Promise<Actor> {
    const member: Actor = { tenantId: f.tenantId, personId: randomUUID() };
    await runtime.db.insert(people).values({ id: member.personId, tenantId: f.tenantId, name });
    await runtime.db.insert(memberships).values({ tenantId: f.tenantId, projectId: f.projectId, personId: member.personId, duties });
    await runtime.db.insert(roleGrants).values(projectGrant(f.tenantId, member.personId, f.projectId, 'member'));
    return member;
  }

  it('进入状态时按处理角色算出当前处理人，角色换人时跟随，修改状态的处理角色不影响已在其中的工作', async () => {
    const f = await fixture(false);
    const tester = await addMember(f, '测试工程师', ['tester']);
    const statuses = await work.listStatuses(f.manager, f.projectId);
    expect(Object.fromEntries(statuses.map(status => [status.stage, status.handlerRole]))).toEqual({
      triage: null, backlog: null, planned: 'assignee', active: 'assignee', review: 'acceptor', done: null, cancelled: null,
    });
    await expect(work.createStatus(f.manager, f.projectId, { name: '已上线', stage: 'done', color: 'green', handlerRole: 'releaser' }))
      .rejects.toMatchObject({ code: 'HANDLER_ROLE_CLOSED_STAGE' });
    const testing = (await work.createStatus(f.manager, f.projectId, { name: '测试中', stage: 'active', color: 'teal', handlerRole: 'tester', claimable: true }))
      .statuses.find(status => status.name === '测试中')!;
    const developing = statuses.find(status => status.stage === 'active')!;
    const issue = await started(f, '移交测试');
    expect(issue).toMatchObject({ handlerRole: 'assignee', handlerId: f.employee.personId, awaitingClaim: false });
    const moved = await work.moveIssueStatus(f.employee, issue.id, { version: issue.rowVersion, statusId: testing.id });
    expect(moved).toMatchObject({ handlerRole: 'tester', handlerId: null, handler: null, awaitingClaim: true });
    const staffed = await work.updateIssue(f.manager, moved.id, { version: moved.rowVersion, testerId: tester.personId });
    expect(staffed).toMatchObject({ handlerId: tester.personId, handler: { name: '测试工程师' }, awaitingClaim: false });
    await expect(work.moveIssueStatus(f.employee, staffed.id, { version: staffed.rowVersion, statusId: developing.id })).rejects.toMatchObject({ code: 'STATUS_MOVE_DENIED' });
    expect((await work.listTransitions(f.employee, staffed.id)).options.find(option => option.statusId === developing.id))
      .toMatchObject({ action: 'move', available: false, reason: '仅当前处理人或项目管理员可以移动状态' });
    await work.updateStatus(f.manager, f.projectId, testing.id, { version: testing.rowVersion, handlerRole: 'releaser' });
    expect(await work.getIssue(f.manager, staffed.id)).toMatchObject({ handlerRole: 'tester', handlerId: tester.personId });
    expect((await work.queryIssues(f.manager, f.projectId, { handlerId: tester.personId })).items.map(item => item.id)).toEqual([staffed.id]);
    const returned = await work.moveIssueStatus(tester, staffed.id, { version: staffed.rowVersion, statusId: developing.id });
    expect(returned).toMatchObject({ handlerRole: 'assignee', handlerId: f.employee.personId });
    expect((await work.listStatusChanges(f.manager, issue.id)).slice(-2)).toMatchObject([
      { toStatusId: testing.id, fromHandlerId: f.employee.personId, toHandlerId: null },
      { toStatusId: developing.id, fromHandlerId: tester.personId, toHandlerId: f.employee.personId },
    ]);
  });

  it('当前处理人可以完成简洁协作的工作项，完成后没有处理人', async () => {
    const f = await fixture(false);
    const tester = await addMember(f, '测试工程师', ['tester']);
    const testing = (await work.createStatus(f.manager, f.projectId, { name: '测试中', stage: 'active', color: 'teal', handlerRole: 'tester' }))
      .statuses.find(status => status.name === '测试中')!;
    const issue = await started(f, '测完即完成');
    const staffed = await work.updateIssue(f.manager, issue.id, { version: issue.rowVersion, testerId: tester.personId });
    const moved = await work.moveIssueStatus(f.employee, staffed.id, { version: staffed.rowVersion, statusId: testing.id });
    expect((await work.listTransitions(tester, moved.id)).options.find(option => option.stage === 'done')).toMatchObject({ action: 'complete', available: true });
    const done = await work.transitionIssue(tester, moved.id, { version: moved.rowVersion, status: 'done' });
    expect(done).toMatchObject({ status: 'done', handlerRole: null, handlerId: null, awaitingClaim: false });
  });

  const notices = async (f: Fixture, kind: string) => (await runtime.db.select({ personId: notifications.personId, message: notifications.message })
    .from(notifications).where(and(eq(notifications.tenantId, f.tenantId), eq(notifications.kind, kind))));

  it('移交检查附言、必填信息与处理人，记入状态历史并通知新处理人', async () => {
    const f = await fixture(false);
    const tester = await addMember(f, '测试工程师', ['tester']);
    const testing = (await work.createStatus(f.manager, f.projectId, {
      name: '测试中', stage: 'active', color: 'teal', handlerRole: 'tester', requiresNote: true, entryFields: ['测试说明'],
    })).statuses.find(status => status.name === '测试中')!;
    expect(testing).toMatchObject({ claimable: false, requiresNote: true, entryFields: ['测试说明'] });
    const issue = await started(f, '移交测试');
    expect((await work.listTransitions(f.employee, issue.id)).options.find(option => option.statusId === testing.id)).toMatchObject({
      action: 'move', available: true, handoff: { role: 'tester', personId: null, mustChoose: true, claimable: false }, requiresNote: true, entryFields: ['测试说明'],
    });
    const move = (handoff: HandoffInput) => work.moveIssueStatus(f.employee, issue.id, { version: issue.rowVersion, statusId: testing.id, handoff });
    // Every missing piece is listed at once.
    await expect(move({})).rejects.toMatchObject({
      ...blockedBy('HANDOFF_NOTE_REQUIRED', 'HANDOFF_FIELDS_REQUIRED', 'HANDLER_REQUIRED'),
      message: '进入「测试中」需要填写附言；进入「测试中」需要填写：测试说明；进入「测试中」需要指定测试人',
    });
    await expect(move({ note: '已自测' })).rejects.toMatchObject({ ...blockedBy('HANDOFF_FIELDS_REQUIRED', 'HANDLER_REQUIRED'), details: { blockers: [{ message: '进入「测试中」需要填写：测试说明', resolution: '填写测试说明' }, {}] } });
    await expect(move({ note: '已自测', fields: { 测试说明: '登录与支付', 版本: '1.2' } })).rejects.toMatchObject({ code: 'HANDOFF_FIELD_UNKNOWN' });
    await expect(move({ note: '已自测', fields: { 测试说明: '登录与支付' } })).rejects.toMatchObject({ ...blockedBy('HANDLER_REQUIRED'), message: '进入「测试中」需要指定测试人' });
    await expect(move({ note: '已自测', fields: { 测试说明: '登录与支付' }, handlerId: f.employee.personId })).rejects.toMatchObject({ code: 'ASSIGNEE_NOT_ELIGIBLE' });
    const moved = await move({ note: '已自测', fields: { 测试说明: '登录与支付' }, handlerId: tester.personId });
    expect(moved).toMatchObject({ testerId: tester.personId, handlerId: tester.personId, rowVersion: issue.rowVersion + 1 });
    expect((await work.listStatusChanges(f.manager, issue.id)).at(-1)).toMatchObject({
      toStatusId: testing.id, toHandlerId: tester.personId, note: '已自测', fields: [{ label: '测试说明', value: '登录与支付' }],
    });
    expect(await notices(f, 'issue_handed_off')).toEqual([{ personId: tester.personId, message: '移交测试 已移交给你（测试中）。附言：已自测' }]);
    const developing = (await work.listStatuses(f.manager, f.projectId)).find(status => status.name === '进行中')!;
    await expect(work.moveIssueStatus(tester, moved.id, { version: moved.rowVersion, statusId: developing.id, handoff: { handlerId: tester.personId } }))
      .rejects.toMatchObject({ code: 'HANDOFF_HANDLER_FIXED' });
    const back = await work.moveIssueStatus(tester, moved.id, { version: moved.rowVersion, statusId: developing.id });
    expect(await notices(f, 'issue_handed_off')).toHaveLength(2);
    // Undo puts the work back without asking for the note and fields again.
    expect(await work.moveIssueStatus(tester, back.id, { version: back.rowVersion, statusId: testing.id }, undefined, { undo: true })).toMatchObject({ statusId: testing.id });
  });

  it('允许待认领的状态可以不指定处理人，进入后通知有对应职责的成员', async () => {
    const f = await fixture(false);
    const tester = await addMember(f, '测试工程师', ['tester']);
    await addMember(f, '前端工程师', ['executor']);
    const queue = (await work.createStatus(f.manager, f.projectId, { name: '待测试', stage: 'active', color: 'teal', handlerRole: 'tester', claimable: true }))
      .statuses.find(status => status.name === '待测试')!;
    const issue = await started(f, '等待认领');
    expect((await work.listTransitions(f.employee, issue.id)).options.find(option => option.statusId === queue.id)!.handoff)
      .toEqual({ role: 'tester', personId: null, mustChoose: false, claimable: true });
    const moved = await work.moveIssueStatus(f.employee, issue.id, { version: issue.rowVersion, statusId: queue.id });
    expect(moved).toMatchObject({ handlerRole: 'tester', handlerId: null, awaitingClaim: true });
    expect(await notices(f, 'issue_claimable')).toEqual([{ personId: tester.personId, message: '等待认领 进入「待测试」，等待测试人认领' }]);
    expect(await notices(f, 'issue_handed_off')).toEqual([]);
  });

  it('待认领的工作项只能由有对应职责的成员认领，同时认领只有一人成功，认领可撤回', async () => {
    const f = await fixture(false);
    const first = await addMember(f, '测试一', ['tester']);
    const second = await addMember(f, '测试二', ['tester']);
    const queue = (await work.createStatus(f.manager, f.projectId, { name: '待测试', stage: 'active', color: 'teal', handlerRole: 'tester', claimable: true }))
      .statuses.find(status => status.name === '待测试')!;
    const started_ = await started(f, '认领测试');
    const waiting = await work.moveIssueStatus(f.employee, started_.id, { version: started_.rowVersion, statusId: queue.id });
    expect((await work.listTransitions(f.employee, waiting.id)).claim).toEqual({ role: 'tester', available: false, reason: '本项目只有设为可担任「测试人」的成员可以认领' });
    expect((await work.listTransitions(first, waiting.id)).claim).toEqual({ role: 'tester', available: true, reason: null });
    await expect(work.claimIssue(f.employee, waiting.id, { version: waiting.rowVersion })).rejects.toMatchObject({ code: 'CLAIM_NOT_ELIGIBLE' });
    const results = await Promise.allSettled([
      work.claimIssue(first, waiting.id, { version: waiting.rowVersion }), work.claimIssue(second, waiting.id, { version: waiting.rowVersion }),
    ]);
    const claimed = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    expect(claimed).toHaveLength(1);
    const winner = claimed[0]!.testerId === first.personId ? first : second;
    expect(claimed[0]).toMatchObject({ testerId: winner.personId, handlerId: winner.personId, awaitingClaim: false });
    await expect(work.claimIssue(winner, waiting.id, { version: claimed[0]!.rowVersion })).rejects.toMatchObject({ code: 'ISSUE_NOT_CLAIMABLE' });
    await work.releaseClaim(winner, waiting.id, claimed[0]!.rowVersion);
    expect(await work.getIssue(f.manager, waiting.id)).toMatchObject({ testerId: null, handlerId: null, awaitingClaim: true });
  });

  it('打回回到进入当前状态之前的状态与处理人，记入次数；只能在阶段内或从验收打回', async () => {
    const f = await fixture(false);
    const tester = await addMember(f, '测试工程师', ['tester']);
    const other = await addMember(f, '旁观成员', ['executor']);
    const testing = (await work.createStatus(f.manager, f.projectId, { name: '测试中', stage: 'active', color: 'teal', handlerRole: 'tester' }))
      .statuses.find(status => status.name === '测试中')!;
    const issue = await started(f, '打回测试');
    expect((await work.listTransitions(f.employee, issue.id)).sendBack).toBeNull();
    await expect(work.sendBackIssue(f.employee, issue.id, { version: issue.rowVersion, reason: '不该打回' }))
      .rejects.toMatchObject({ code: 'SEND_BACK_UNAVAILABLE', message: '只能在同一阶段内打回，或从待验收打回进行中；更早的步骤请使用流转' });
    const handed = await work.moveIssueStatus(f.employee, issue.id, { version: issue.rowVersion, statusId: testing.id, handoff: { handlerId: tester.personId } });
    expect((await work.listTransitions(tester, handed.id)).sendBack).toMatchObject({ statusId: issue.statusId, stage: 'active', available: true });
    await expect(work.sendBackIssue(other, handed.id, { version: handed.rowVersion, reason: '想打回' })).rejects.toMatchObject({ code: 'SEND_BACK_DENIED' });
    const sent = await work.sendBackIssue(tester, handed.id, { version: handed.rowVersion, reason: '登录失败' });
    expect(sent).toMatchObject({ statusId: issue.statusId, handlerId: f.employee.personId, testerId: tester.personId, sendBackCount: 1 });
    expect((await work.listStatusChanges(f.manager, issue.id)).at(-1)).toMatchObject({ sentBack: true, note: '登录失败', fromHandlerId: tester.personId, toHandlerId: f.employee.personId });
    expect(await notices(f, 'issue_returned')).toEqual([{ personId: f.employee.personId, message: '打回测试 被打回到「进行中」：登录失败' }]);
    await expect(work.sendBackIssue(f.employee, sent.id, { version: sent.rowVersion, reason: '再打回' }))
      .rejects.toMatchObject({ code: 'SEND_BACK_UNAVAILABLE', message: '刚被打回的工作项不能再打回' });
  });

  it('个人工作的“待我处理”只含我当前处理的未结束工作，“等待认领”只给有对应职责的人', async () => {
    const f = await fixture(false);
    const tester = await addMember(f, '测试工程师', ['tester']);
    const queue = (await work.createStatus(f.manager, f.projectId, { name: '待测试', stage: 'active', color: 'teal', handlerRole: 'tester', claimable: true }))
      .statuses.find(status => status.name === '待测试')!;
    const developing = await started(f, '仍在开发');
    const issue = await started(f, '等待测试');
    const waiting = await work.moveIssueStatus(f.employee, issue.id, { version: issue.rowVersion, statusId: queue.id });
    expect((await work.summarizePersonalWork(f.employee, {})).counts).toMatchObject({ handling: 1, claimable: 0 });
    expect((await work.queryPersonalWork(f.employee, { focus: 'handling' })).items.map(item => item.id)).toEqual([developing.id]);
    expect((await work.summarizePersonalWork(tester, {})).counts).toMatchObject({ handling: 0, claimable: 1 });
    expect((await work.queryPersonalWork(tester, { focus: 'claimable' })).items.map(item => item.id)).toEqual([waiting.id]);
    expect((await work.queryPersonalWork(f.employee, { focus: 'claimable' })).items).toEqual([]);
    const claimed = await work.claimIssue(tester, waiting.id, { version: waiting.rowVersion });
    expect((await work.summarizePersonalWork(tester, {})).counts).toMatchObject({ handling: 1, claimable: 0 });
    expect((await work.queryPersonalWork(tester, { relation: 'handling' })).items.map(item => [item.id, item.relations])).toEqual([[claimed.id, ['handling']]]);
  });

  it('我的工作分桶：按组织时区把每项未结束工作归入唯一的桶，标出阻塞与前序处理人，红点数与列表一致', async () => {
    const f = await fixture(false);
    const tester = await addMember(f, '测试工程师', ['tester']);
    // Friday 2026-11-06 09:30 in Shanghai.
    const now = new Date('2026-11-06T01:30:00Z');
    const [project] = await runtime.db.select({ teamId: projects.teamId }).from(projects).where(eq(projects.id, f.projectId));
    const row = (title: string, values: Partial<typeof issues.$inferInsert>) => ({
      id: randomUUID(), tenantId: f.tenantId, projectId: f.projectId, teamId: project!.teamId, title, body: '', acceptance: '',
      priority: 'medium' as const, kind: 'feature' as const, status: 'active' as const, assigneeId: f.employee.personId, assignmentStatus: 'accepted' as const, ...values,
    });
    const rows = {
      // 11-05 23:00 in Shanghai: overdue there, but still "today" in New York (11-05 10:00 there, now 11-05 20:30).
      overdue: row('昨晚到期', { committedDueAt: '2026-11-05T15:00:00Z' }),
      // 11-06 00:30 in Shanghai: today, although the UTC date is 11-05.
      today: row('今天到期', { committedDueAt: '2026-11-05T16:30:00Z', assigneeId: f.manager.personId, reviewerId: f.employee.personId }),
      // The earlier of the two dates counts: the target date 11-08 (Sunday) beats the commitment on 11-12.
      thisWeek: row('周日前', { targetDate: '2026-11-08', committedDueAt: '2026-11-12T02:00:00Z' }),
      later: row('下周一', { targetDate: '2026-11-09', blockedReason: '等外部接口', assigneeId: f.manager.personId, reviewerId: f.employee.personId }),
      unscheduled: row('没排期', { status: 'planned', assignmentStatus: 'pending_ack' }),
      done: row('已完成的旧事', { status: 'done', targetDate: '2026-10-01' }),
      predecessor: row('前序接口', { assigneeId: tester.personId, ownerId: tester.personId }),
    };
    await runtime.db.insert(issues).values(Object.values(rows));
    await runtime.db.insert(issueDependencies).values({ tenantId: f.tenantId, issueId: rows.thisWeek.id, dependsOnIssueId: rows.predecessor.id, kind: 'blocks' });

    const view = await work.personalWorkBuckets(f.employee, {}, { now });
    expect(view).toMatchObject({ today: '2026-11-06', weekEnd: '2026-11-08', timeZone: 'Asia/Shanghai', truncated: false });
    expect(view.items.map(item => [item.title, item.bucket, item.dueDate, item.blocked])).toEqual([
      ['昨晚到期', 'overdue', '2026-11-05', false],
      ['今天到期', 'today', '2026-11-06', false],
      ['周日前', 'this_week', '2026-11-08', true],
      ['下周一', 'later', '2026-11-09', true],
      ['没排期', 'unscheduled', null, false],
    ]);
    expect(view.counts).toMatchObject({ overdue: 1, today: 1, this_week: 1, later: 1, unscheduled: 1, total: 5, pendingConfirmation: 1, blocked: 2, handling: 3 });
    expect(view.items.find(item => item.id === rows.thisWeek.id)).toMatchObject({
      predecessors: [{ id: rows.predecessor.id, title: '前序接口', status: 'active', handlerId: tester.personId, handlerName: '测试工程师' }], hiddenPredecessors: 0,
    });

    // The navigation count (the summary's "handling") is the list's own: the items the person handles now (the assignee
    // while planned or active; the reviewer does not handle an active item).
    const summary = await work.summarizePersonalWork(f.employee, {});
    expect(summary.counts.handling).toBe(view.counts.handling);
    expect(view.items.filter(item => item.handlerId === f.employee.personId).map(item => item.id).sort()).toEqual([rows.overdue.id, rows.thisWeek.id, rows.unscheduled.id].sort());

    const onlyToday = await work.personalWorkBuckets(f.employee, { bucket: 'today' }, { now });
    expect(onlyToday.items.map(item => item.id)).toEqual([rows.today.id]);
    expect(onlyToday.counts.total).toBe(5);
    const limited = await work.personalWorkBuckets(f.employee, { limit: 2 }, { now });
    expect(limited).toMatchObject({ truncated: true, items: [{ id: rows.overdue.id }, { id: rows.today.id }] });
    // 首页的“已延期”与我的工作的“已延期”卡片读同一个分桶计数：它覆盖全部未结束工作，不随 limit 或桶筛选变化，
    // 且等于“已延期”一组列出的条目数（不是摘要里按承诺截止时刻算的“承诺已逾期”）。
    const onlyOverdue = await work.personalWorkBuckets(f.employee, { bucket: 'overdue' }, { now });
    expect(onlyOverdue.items.map(item => item.id)).toEqual([rows.overdue.id]);
    expect([limited.counts.overdue, onlyToday.counts.overdue, onlyOverdue.counts.overdue, onlyOverdue.items.length]).toEqual(Array(4).fill(view.counts.overdue));

    // The organization's time zone decides the day: in New York it is still 11-05, so last night's commitment is today.
    await runtime.db.update(tenants).set({ timezone: 'America/New_York' }).where(eq(tenants.id, f.tenantId));
    const newYork = await work.personalWorkBuckets(f.employee, {}, { now });
    expect(newYork).toMatchObject({ today: '2026-11-05', weekEnd: '2026-11-08' });
    expect(newYork.items.find(item => item.id === rows.overdue.id)?.bucket).toBe('today');
    expect(newYork.items.find(item => item.id === rows.today.id)?.bucket).toBe('today');
    await expect(work.personalWorkBuckets(f.outsider, {}, { now })).resolves.toMatchObject({ counts: { total: 0 }, items: [] });
  });

  it('状态规则按顺序取第一条匹配的执行，以保存人的身份推进，免去执行人要求但保留门禁', async () => {
    const f = await fixture(false);
    const statuses = await work.listStatuses(f.manager, f.projectId);
    const developing = statuses.find(status => status.stage === 'active')!;
    const done = statuses.find(status => status.stage === 'done')!;
    const testing = (await work.createStatus(f.manager, f.projectId, { name: '测试中', stage: 'active', color: 'teal', handlerRole: 'tester', claimable: true }))
      .statuses.find(status => status.name === '测试中')!;
    await expect(work.createStatusRule(f.manager, f.projectId, { trigger: 'pr_merged', toStatusId: done.id })).rejects.toMatchObject({ code: 'RULE_TARGET_INVALID' });
    await expect(work.createStatusRule(f.manager, f.projectId, { trigger: 'pr_merged', toStatusId: testing.id, environment: 'prod' })).rejects.toMatchObject({ code: 'RULE_ENVIRONMENT_INVALID' });
    await expect(work.createStatusRule(f.employee, f.projectId, { trigger: 'pr_merged', toStatusId: testing.id })).rejects.toMatchObject({ status: 403 });
    let workflow = await work.createStatusRule(f.manager, f.projectId, { trigger: 'pr_merged', fromStatusIds: [testing.id], toStatusId: developing.id, requireAuthorAssignee: false });
    workflow = await work.createStatusRule(f.manager, f.projectId, { trigger: 'pr_merged', fromStatusIds: [developing.id], toStatusId: testing.id, requireAuthorAssignee: false });
    expect(workflow.statusRules.map(rule => [rule.position, rule.savedByName])).toEqual([[0, '管理者'], [1, '管理者']]);
    const issue = await started(f, '合并后提测');
    expect(await work.applyStatusRules(f.tenantId, issue.id, 'pr_opened', {})).toBeNull();
    expect(await work.applyStatusRules(f.tenantId, issue.id, 'pr_merged', {})).toBe(`${issue.key} 已按规则「PR 合并 → 测试中」推进`);
    const moved = await work.getIssue(f.manager, issue.id);
    expect(moved).toMatchObject({ statusId: testing.id, handlerRole: 'tester', awaitingClaim: true });
    expect((await work.listStatusChanges(f.manager, issue.id)).at(-1)).toMatchObject({ actorId: f.manager.personId, via: 'webhook', note: '状态规则：PR 合并 → 测试中' });
    // A rule that asks for the assignee's own PR leaves other authors' PRs alone.
    const blocked = await work.blockIssue(f.manager, moved.id, { version: moved.rowVersion, reason: '等待接口' });
    await work.updateStatusRule(f.manager, f.projectId, workflow.statusRules[0]!.id, {
      version: workflow.statusRules[0]!.rowVersion, trigger: 'pr_merged', environment: null, fromStatusIds: [testing.id], toStatusId: workflow.statusRules[0]!.toStatusId, requireAuthorAssignee: true,
    });
    expect(await work.applyStatusRules(f.tenantId, blocked.id, 'pr_merged', { authorPersonId: f.manager.personId })).toBe(`${issue.key} 未按规则「PR 合并 → 进行中」推进：PR 作者不是负责人`);
    workflow = await work.reorderStatusRules(f.manager, f.projectId, { ruleIds: [workflow.statusRules[1]!.id, workflow.statusRules[0]!.id] });
    const second = workflow.statusRules[1]!;
    await work.deleteStatusRule(f.manager, f.projectId, second.id, { version: second.rowVersion });
    expect((await work.getWorkflow(f.manager, f.projectId)).statusRules.map(rule => rule.toStatusId)).toEqual([testing.id]);
  });

  it('默认处理人规则在角色没有人、移交也没指定时按模块等条件带出处理人', async () => {
    const f = await fixture(false);
    const payTester = await addMember(f, '支付测试', ['tester']);
    const anyTester = await addMember(f, '通用测试', ['tester']);
    const pay = await work.createModule(f.manager, f.projectId, { name: '支付' });
    const statuses = await work.listStatuses(f.manager, f.projectId);
    const testing = (await work.createStatus(f.manager, f.projectId, { name: '测试中', stage: 'active', color: 'teal', handlerRole: 'tester' }))
      .statuses.find(status => status.name === '测试中')!;
    await expect(work.createHandlerRule(f.manager, f.projectId, { statusId: statuses.find(status => status.stage === 'active')!.id, personId: payTester.personId }))
      .rejects.toMatchObject({ code: 'HANDLER_RULE_ROLE' });
    await expect(work.createHandlerRule(f.manager, f.projectId, { statusId: testing.id, personId: f.employee.personId })).rejects.toMatchObject({ code: 'ASSIGNEE_NOT_ELIGIBLE' });
    await work.createHandlerRule(f.manager, f.projectId, { statusId: testing.id, moduleId: pay.id, personId: payTester.personId });
    const workflow = await work.createHandlerRule(f.manager, f.projectId, { statusId: testing.id, personId: anyTester.personId });
    expect(workflow.handlerRules.map(rule => [rule.personName, rule.moduleId])).toEqual([['支付测试', pay.id], ['通用测试', null]]);
    const started_ = await started(f, '支付回调');
    const payIssue = await work.updateIssue(f.manager, started_.id, { version: started_.rowVersion, moduleId: pay.id });
    expect((await work.listTransitions(f.employee, payIssue.id)).options.find(option => option.statusId === testing.id)!.handoff)
      .toEqual({ role: 'tester', personId: payTester.personId, mustChoose: false, claimable: false });
    expect(await work.moveIssueStatus(f.employee, payIssue.id, { version: payIssue.rowVersion, statusId: testing.id }))
      .toMatchObject({ testerId: payTester.personId, handlerId: payTester.personId });
    const other = await started(f, '其他工作');
    expect((await work.moveIssueStatus(f.employee, other.id, { version: other.rowVersion, statusId: testing.id })).testerId).toBe(anyTester.personId);
    const named = await started(f, '指定测试');
    expect((await work.moveIssueStatus(f.employee, named.id, { version: named.rowVersion, statusId: testing.id, handoff: { handlerId: payTester.personId } })).testerId)
      .toBe(payTester.personId);
  });

  it('流动度量读取项目的状态历史，项目外的人不能读取', async () => {
    const f = await fixture(false);
    const testing = (await work.createStatus(f.manager, f.projectId, { name: '测试中', stage: 'active', color: 'teal', handlerRole: 'tester', claimable: true }))
      .statuses.find(status => status.name === '测试中')!;
    const issue = await started(f, '度量');
    await work.moveIssueStatus(f.employee, issue.id, { version: issue.rowVersion, statusId: testing.id });
    await expect(work.flowMetrics(f.outsider, f.projectId)).rejects.toMatchObject({ status: 403 });
    const metrics = await work.flowMetrics(f.employee, f.projectId, { weeks: 2 });
    expect(metrics.weeks).toBe(2);
    expect(metrics.statuses.find(status => status.statusId === testing.id)).toMatchObject({ current: 1, currentUnknown: 0, entries: 1 });
    expect(metrics.statuses.find(status => status.name === '进行中')).toMatchObject({ current: 0, entries: 1, stay: { count: 1 } });
    expect(metrics.throughput).toHaveLength(2);
  });

  it('时间线与状态历史一致：重新打开后再次进入的阶段列出两次；操作记录列出状态历史与操作；项目外的人都不能读取', async () => {
    const f = await fixture(false);
    const issue = await started(f, '时间线');
    const finished = await work.transitionIssue(f.employee, issue.id, { version: issue.rowVersion, status: 'done' });
    const reopened = await work.reopenIssue(f.manager, finished.id, { version: finished.rowVersion, reason: '验收未通过' });
    const history = await work.listStatusChanges(f.manager, issue.id);
    expect(history.map(change => change.toStage)).toEqual(['backlog', 'planned', 'active', 'done', 'backlog']);
    await expect(work.getIssueTimeline(f.outsider, issue.id)).rejects.toMatchObject({ status: 403 });
    await expect(work.getIssueActivity(f.outsider, issue.id)).rejects.toMatchObject({ status: 403 });

    const timeline = await work.getIssueTimeline(f.employee, issue.id);
    expect(timeline).toMatchObject({ issueId: issue.id, historyComplete: true, historySince: history[0]!.createdAt, current: { stage: 'backlog', statusId: reopened.statusId, enteredAt: history[4]!.createdAt } });
    const byStage = Object.fromEntries(timeline.stages.map(stage => [stage.stage, stage]));
    expect(byStage.backlog!.visits.map(visit => [visit.enteredAt, visit.leftAt])).toEqual([[history[0]!.createdAt, history[1]!.createdAt], [history[4]!.createdAt, null]]);
    expect(byStage.active).toMatchObject({ state: 'passed', visits: [{ enteredAt: history[2]!.createdAt, leftAt: history[3]!.createdAt }] });
    expect(byStage.active!.visits[0]!.handler).toMatchObject({ role: 'assignee', personId: f.employee.personId, personName: '工程师' });
    expect(byStage.done).toMatchObject({ state: 'passed', visits: [{ enteredAt: history[3]!.createdAt, leftAt: history[4]!.createdAt }] });
    expect(byStage.triage!.state).toBe('skipped');
    expect(byStage.backlog!.state).toBe('current');

    await runtime.db.insert(commandActivities).values({
      tenantId: f.tenantId, actorId: f.manager.personId, command: 'work.update_issue', via: 'ui',
      subject: { owner: 'work', type: 'issue', id: issue.id }, summary: '修改工作项「时间线」的 标题',
    });
    const activity = await work.getIssueActivity(f.employee, issue.id);
    expect(activity.statusChanges.map(change => change.toStage)).toEqual(['backlog', 'done', 'active', 'planned', 'backlog']);
    expect(activity.statusChanges[0]).toMatchObject({ actorName: '管理者', toStatusName: '待规划', fromStatusName: '已完成', note: '验收未通过' });
    expect(activity.commands).toEqual([expect.objectContaining({ command: 'work.update_issue', actorName: '管理者', summary: '修改工作项「时间线」的 标题' })]);
  });

  it('每个项目有七个默认状态，工作项创建时落在所属阶段的第一个状态并记入历史', async () => {
    const f = await fixture(false);
    const statuses = await work.listStatuses(f.employee, f.projectId);
    expect(statuses.map(status => [status.stage, status.name])).toEqual([
      ['triage', '待分诊'], ['backlog', '待规划'], ['planned', '已计划'], ['active', '进行中'], ['review', '待验收'], ['done', '已完成'], ['cancelled', '已取消'],
    ]);
    await expect(work.listStatuses(f.outsider, f.projectId)).rejects.toMatchObject({ status: 403 });
    const issue = await work.createIssue(f.manager, f.projectId, { title: '建立状态模型' });
    expect(issue.statusId).toBe(statuses.find(status => status.stage === 'backlog')!.id);
    expect(await work.listStatusChanges(f.manager, issue.id)).toMatchObject([
      { fromStatusId: null, fromStage: null, toStatusId: issue.statusId, toStage: 'backlog', actorId: f.manager.personId, via: 'ui' },
    ]);
  });

  it('流转可指定目标阶段的状态，未指定时落在阶段的第一个未停用状态', async () => {
    const f = await fixture(false);
    await addStatus(f, '开发中', 'active', -1, true);
    const testing = await addStatus(f, '测试中', 'active', 1);
    const other = await work.listStatuses(f.manager, f.projectId);
    const defaultActive = other.find(status => status.stage === 'active' && status.name === '进行中')!;
    const plain = await started(f, '默认状态');
    expect(plain.statusId).toBe(defaultActive.id);
    const chosen = await started(f, '指定状态', testing.id);
    expect(chosen.statusId).toBe(testing.id);
    const done = other.find(status => status.stage === 'done')!;
    await expect(work.transitionIssue(f.employee, plain.id, { version: plain.rowVersion, status: 'done', statusId: testing.id }))
      .rejects.toMatchObject({ code: 'STATUS_STAGE_MISMATCH' });
    const finished = await work.transitionIssue(f.employee, plain.id, { version: plain.rowVersion, status: 'done', statusId: done.id });
    expect(finished).toMatchObject({ status: 'done', statusId: done.id });
    expect((await work.listStatusChanges(f.manager, plain.id)).map(change => change.toStage)).toEqual(['backlog', 'planned', 'active', 'done']);
  });

  it('阶段内移动只限负责人或项目管理员，已结束工作项的结论只有项目管理员能改', async () => {
    const f = await fixture(false);
    const testing = await addStatus(f, '测试中', 'active', 1);
    const archived = await addStatus(f, '已废弃', 'active', 2, true);
    const duplicate = await addStatus(f, '重复', 'cancelled', 1);
    const issue = await started(f, '阶段内移动');
    await expect(work.moveIssueStatus(f.manager, issue.id, { version: issue.rowVersion - 1, statusId: testing.id })).rejects.toMatchObject({ code: 'ISSUE_VERSION_CONFLICT' });
    await expect(work.moveIssueStatus(f.employee, issue.id, { version: issue.rowVersion, statusId: archived.id })).rejects.toMatchObject({ code: 'STATUS_ARCHIVED' });
    await expect(work.moveIssueStatus(f.employee, issue.id, { version: issue.rowVersion, statusId: duplicate.id })).rejects.toMatchObject({ code: 'STATUS_STAGE_MISMATCH' });
    await expect(work.moveIssueStatus(f.employee, issue.id, { version: issue.rowVersion, statusId: issue.statusId })).rejects.toMatchObject({ code: 'STATUS_UNCHANGED' });
    await expect(work.moveIssueStatus(f.outsider, issue.id, { version: issue.rowVersion, statusId: testing.id })).rejects.toMatchObject({ status: 403 });
    const moved = await work.moveIssueStatus(f.employee, issue.id, { version: issue.rowVersion, statusId: testing.id, note: '提测' });
    expect(moved).toMatchObject({ status: 'active', statusId: testing.id, rowVersion: issue.rowVersion + 1 });
    expect((await work.listStatusChanges(f.manager, issue.id)).at(-1)).toMatchObject({
      fromStatusId: issue.statusId, toStatusId: testing.id, fromStage: 'active', toStage: 'active', actorId: f.employee.personId, note: '提测',
    });
    const cancelled = await work.transitionIssue(f.manager, moved.id, { version: moved.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } });
    await expect(work.moveIssueStatus(f.employee, cancelled.id, { version: cancelled.rowVersion, statusId: duplicate.id })).rejects.toMatchObject({ code: 'STATUS_MOVE_DENIED' });
    expect(await work.moveIssueStatus(f.manager, cancelled.id, { version: cancelled.rowVersion, statusId: duplicate.id })).toMatchObject({ statusId: duplicate.id });
  });

  it('数据库拒绝其他项目或其他阶段的状态，并拒绝改动仍在使用的状态所属阶段', async () => {
    const f = await fixture(false);
    const issue = await work.createIssue(f.manager, f.projectId, { title: '一致性' });
    const [foreign] = await runtime.db.select().from(projectStatuses).where(and(eq(projectStatuses.projectId, f.privateProjectId), eq(projectStatuses.stage, 'backlog')));
    await expect(runtime.db.update(issues).set({ statusId: foreign!.id }).where(eq(issues.id, issue.id))).rejects.toThrow();
    const [active] = await runtime.db.select().from(projectStatuses).where(and(eq(projectStatuses.projectId, f.projectId), eq(projectStatuses.stage, 'active')));
    await expect(runtime.db.update(issues).set({ statusId: active!.id }).where(eq(issues.id, issue.id))).rejects.toThrow();
    await expect(runtime.db.update(projectStatuses).set({ stage: 'planned' }).where(eq(projectStatuses.id, issue.statusId))).rejects.toThrow();
    const [raw] = await runtime.db.insert(issues).values({ tenantId: f.tenantId, projectId: f.projectId, teamId: (await runtime.db.select().from(projects).where(eq(projects.id, f.projectId)))[0]!.teamId, title: '直接写入', status: 'triage' }).returning();
    expect(raw!.statusId).toBe((await work.listStatuses(f.manager, f.projectId)).find(status => status.stage === 'triage')!.id);
    expect(await runtime.db.select().from(issueStatusChanges).where(eq(issueStatusChanges.issueId, raw!.id))).toEqual([]);
  });

  describe('处理人范围', () => {
    const open = async (f: Fixture) => work.updateHandlerScope(f.manager, f.projectId, { handlerScope: 'open' });
    const pause = (f: Fixture, personId: string) => runtime.db.update(memberships).set({ acceptingWork: false })
      .where(and(eq(memberships.tenantId, f.tenantId), eq(memberships.projectId, f.projectId), eq(memberships.personId, personId)));

    it('不限时项目的有效成员都能担任任意角色，项目外的人仍然不能', async () => {
      const f = await fixture(false);
      await expect(work.createIssue(f.manager, f.projectId, { ...issueInput, testerId: f.employee.personId })).rejects.toMatchObject({ code: 'ASSIGNEE_NOT_ELIGIBLE' });
      expect((await open(f)).handlerScope).toBe('open');
      expect((await work.listProjects(f.manager)).find(project => project.id === f.projectId)!.handlerScope).toBe('open');
      const issue = await work.createIssue(f.manager, f.projectId, { ...issueInput, testerId: f.employee.personId, reviewerId: f.manager.personId });
      expect(issue).toMatchObject({ testerId: f.employee.personId, reviewerId: f.manager.personId });
      await expect(work.updateIssue(f.manager, issue.id, { version: issue.rowVersion, releaserId: f.outsider.personId }))
        .rejects.toMatchObject({ code: 'ASSIGNEE_NOT_ELIGIBLE', details: { refused: [{ role: 'releaser', reason: 'not_member' }] } });
      const testing = (await work.createStatus(f.manager, f.projectId, { name: '测试中', stage: 'active', color: 'teal', handlerRole: 'tester' }))
        .statuses.find(status => status.name === '测试中')!;
      const started_ = await started(f, '不限范围的移交');
      expect(await work.moveIssueStatus(f.employee, started_.id, { version: started_.rowVersion, statusId: testing.id, handoff: { handlerId: f.manager.personId } }))
        .toMatchObject({ testerId: f.manager.personId, handlerId: f.manager.personId });
      const candidates = await work.listProjectCandidates(f.manager, f.projectId, { duty: 'tester', weekStart });
      expect(candidates.find(candidate => candidate.person.id === f.employee.personId)).toMatchObject({ eligible: true, reasons: [], hints: ['duty_not_assigned'] });
      await expect(work.updateHandlerScope(f.employee, f.projectId, { handlerScope: 'duty' })).rejects.toMatchObject({ status: 403 });
    });

    it('暂停接单只挡住推荐与带出：项目管理员可以指定，成员移交不能指定，本人可以认领', async () => {
      const f = await fixture(false);
      await open(f);
      const tester = await addMember(f, '测试工程师', ['tester']);
      await pause(f, tester.personId);
      const testing = (await work.createStatus(f.manager, f.projectId, { name: '测试中', stage: 'active', color: 'teal', handlerRole: 'tester', claimable: true }))
        .statuses.find(status => status.name === '测试中')!;
      // A rule may name them; it does not apply while they pause.
      await work.createHandlerRule(f.manager, f.projectId, { statusId: testing.id, personId: tester.personId });
      const first = await started(f, '暂停的人');
      await expect(work.moveIssueStatus(f.employee, first.id, { version: first.rowVersion, statusId: testing.id, handoff: { handlerId: tester.personId } }))
        .rejects.toMatchObject({ code: 'ASSIGNEE_NOT_ELIGIBLE', message: '测试工程师不能担任测试人：已暂停接单，只有项目管理员可以指定。' });
      const waiting = await work.moveIssueStatus(f.employee, first.id, { version: first.rowVersion, statusId: testing.id });
      expect(waiting).toMatchObject({ testerId: null, awaitingClaim: true });
      const staffed = await work.updateIssue(f.manager, waiting.id, { version: waiting.rowVersion, testerId: tester.personId });
      expect(staffed).toMatchObject({ testerId: tester.personId, handlerId: tester.personId });
      const second = await started(f, '本人认领');
      const queued = await work.moveIssueStatus(f.employee, second.id, { version: second.rowVersion, statusId: testing.id });
      expect(await work.claimIssue(tester, queued.id, { version: queued.rowVersion })).toMatchObject({ testerId: tester.personId });
    });

    it('不限时待认领提醒发给可担任的人；无人可担任时发给全部接单成员', async () => {
      const f = await fixture(false);
      await open(f);
      const queue = (await work.createStatus(f.manager, f.projectId, { name: '待测试', stage: 'active', color: 'teal', handlerRole: 'tester', claimable: true }))
        .statuses.find(status => status.name === '待测试')!;
      const first = await started(f, '无人可担任');
      await work.moveIssueStatus(f.employee, first.id, { version: first.rowVersion, statusId: queue.id });
      expect((await notices(f, 'issue_claimable')).map(notice => notice.personId)).toEqual([f.manager.personId]);
      expect((await work.summarizePersonalWork(f.manager, {})).counts).toMatchObject({ claimable: 1 });
      const tester = await addMember(f, '测试工程师', ['tester']);
      const second = await started(f, '有人可担任');
      await work.moveIssueStatus(f.employee, second.id, { version: second.rowVersion, statusId: queue.id });
      expect((await notices(f, 'issue_claimable')).map(notice => notice.personId).sort()).toEqual([f.manager.personId, tester.personId].sort());
      expect((await work.summarizePersonalWork(f.manager, {})).counts).toMatchObject({ claimable: 0 });
      expect((await work.summarizePersonalWork(tester, {})).counts).toMatchObject({ claimable: 2 });
      // Anyone in an open project may still claim.
      const waiting = await work.getIssue(f.manager, second.id);
      expect(await work.claimIssue(f.manager, waiting.id, { version: waiting.rowVersion })).toMatchObject({ testerId: f.manager.personId });
    });

    it('改为按可担任角色限定时列出缺口，可以一并补上；也可以单独给成员补上', async () => {
      const f = await fixture(false);
      await open(f);
      const issue = await work.createIssue(f.manager, f.projectId, { ...issueInput, testerId: f.employee.personId, reviewerId: f.manager.personId });
      const before = await work.getHandlerScope(f.manager, f.projectId);
      expect(before.handlerScope).toBe('open');
      expect(before.gaps).toHaveLength(2);
      expect(before.gaps).toEqual(expect.arrayContaining([
        { personId: f.manager.personId, name: '管理者', duties: ['reviewer'] },
        { personId: f.employee.personId, name: '工程师', duties: ['tester'] },
      ]));
      const switched = await work.updateHandlerScope(f.manager, f.projectId, { handlerScope: 'duty', grantMissingDuties: true });
      expect(switched).toEqual({ handlerScope: 'duty', gaps: [] });
      const [member] = await runtime.db.select().from(memberships)
        .where(and(eq(memberships.tenantId, f.tenantId), eq(memberships.projectId, f.projectId), eq(memberships.personId, f.employee.personId)));
      expect(member!.duties).toEqual(['executor', 'tester']);
      // Work already in someone's hands stays there; new appointments need the duty.
      await expect(work.updateIssue(f.manager, issue.id, { version: issue.rowVersion, releaserId: f.employee.personId })).rejects.toMatchObject({ code: 'ASSIGNEE_NOT_ELIGIBLE' });
      expect(await work.addMemberDuties(f.manager, f.projectId, { personId: f.employee.personId, duties: ['releaser', 'tester'] })).toEqual(['executor', 'tester', 'releaser']);
      expect(await work.updateIssue(f.manager, issue.id, { version: issue.rowVersion, releaserId: f.employee.personId })).toMatchObject({ releaserId: f.employee.personId });
      await expect(work.addMemberDuties(f.employee, f.projectId, { personId: f.employee.personId, duties: ['acceptor'] })).rejects.toMatchObject({ status: 403 });
      await expect(work.addMemberDuties(f.manager, f.projectId, { personId: f.outsider.personId, duties: ['acceptor'] })).rejects.toMatchObject({ code: 'MEMBER_NOT_FOUND' });
      const audits = await runtime.db.select({ action: auditEvents.action }).from(auditEvents)
        .where(and(eq(auditEvents.tenantId, f.tenantId), inArray(auditEvents.action, ['project.handler_scope_updated', 'project.member_duties_added'])));
      expect(audits.map(audit => audit.action).sort()).toEqual(['project.handler_scope_updated', 'project.handler_scope_updated', 'project.member_duties_added']);
    });
  });

});

describe('项目流程配置', () => {
  it('成员可读流程配置，只有项目管理员可以改；阶段可改名，可选阶段在无工作时可停用', async () => {
    const f = await fixture(false);
    const initial = await work.getWorkflow(f.employee, f.projectId);
    expect(initial.canEdit).toBe(false);
    expect(initial.stages.map(stage => [stage.stage, stage.label, stage.enabled, stage.optional])).toEqual([
      ['triage', '待分诊', true, true], ['backlog', '待规划', true, false], ['planned', '已计划', true, false], ['active', '进行中', true, false],
      ['review', '待验收', true, true], ['done', '已完成', true, false], ['cancelled', '已取消', true, false],
    ]);
    expect(initial.priorities.map(level => [level.level, level.label, level.enabled])).toEqual([
      ['urgent', '紧急', true], ['high', '高', true], ['medium', '中', true], ['low', '低', true], ['none', '无', true],
    ]);
    await expect(work.updateStage(f.employee, f.projectId, 'backlog', { label: '需求池', enabled: true })).rejects.toMatchObject({ status: 403 });
    expect((await work.updateStage(f.manager, f.projectId, 'backlog', { label: '需求池', enabled: true })).stages[1]).toMatchObject({ label: '需求池', defaultLabel: '待规划' });
    expect((await work.updateStage(f.manager, f.projectId, 'backlog', { label: '', enabled: true })).stages[1]).toMatchObject({ label: '待规划' });
    await expect(work.updateStage(f.manager, f.projectId, 'active', { label: null, enabled: false })).rejects.toMatchObject({ code: 'STAGE_REQUIRED' });
    await expect(work.updateStage(f.manager, f.projectId, 'review', { label: null, enabled: false })).rejects.toMatchObject({ code: 'STAGE_REQUIRED_BY_WORKFLOW' });
    const teamId = (await runtime.db.select().from(projects).where(eq(projects.id, f.projectId)))[0]!.teamId;
    const [triaged] = await runtime.db.insert(issues).values({ tenantId: f.tenantId, projectId: f.projectId, teamId, title: '待分诊', status: 'triage' }).returning();
    await expect(work.updateStage(f.manager, f.projectId, 'triage', { label: null, enabled: false })).rejects.toMatchObject({ code: 'STAGE_IN_USE' });
    await runtime.db.delete(issues).where(eq(issues.id, triaged!.id));
    expect((await work.updateStage(f.manager, f.projectId, 'triage', { label: null, enabled: false })).stages[0]!.enabled).toBe(false);
  });

  it('切换到简洁协作时停用空的分诊与验收阶段，切回严格安排时恢复验收阶段', async () => {
    const f = await fixture(false);
    const simple = await work.updateScenario(f.manager, f.projectId, { expectedVersion: 1, settings: workScenarioDefaults('simple'), reason: '简化' });
    expect((await work.getWorkflow(f.manager, f.projectId)).stages.filter(stage => !stage.enabled).map(stage => stage.stage)).toEqual(['triage', 'review']);
    await work.updateScenario(f.manager, f.projectId, { expectedVersion: simple.version, settings: workScenarioDefaults('strict'), reason: '恢复严格' });
    expect((await work.getWorkflow(f.manager, f.projectId)).stages.filter(stage => !stage.enabled).map(stage => stage.stage)).toEqual(['triage']);
  });

  it('状态可新建、改名、排序，排第一的状态是进入阶段时的默认状态', async () => {
    const f = await fixture(false);
    const created = await work.createStatus(f.manager, f.projectId, { name: '测试中', stage: 'active', color: 'teal' });
    const testing = created.statuses.find(status => status.name === '测试中')!;
    const developing = created.statuses.find(status => status.stage === 'active' && status.name === '进行中')!;
    expect(testing).toMatchObject({ stage: 'active', position: 1, issueCount: 0 });
    await expect(work.createStatus(f.manager, f.projectId, { name: '测试中', stage: 'review', color: 'blue' })).rejects.toMatchObject({ code: 'STATUS_NAME_TAKEN' });
    await expect(work.updateStatus(f.manager, f.projectId, developing.id, { version: developing.rowVersion, name: '测试中' })).rejects.toMatchObject({ code: 'STATUS_NAME_TAKEN' });
    const renamed = await work.updateStatus(f.manager, f.projectId, developing.id, { version: developing.rowVersion, name: '开发中' });
    await expect(work.updateStatus(f.manager, f.projectId, developing.id, { version: developing.rowVersion, color: 'red' })).rejects.toMatchObject({ code: 'STATUS_VERSION_CONFLICT' });
    expect(renamed.statuses.find(status => status.id === developing.id)!.name).toBe('开发中');
    await expect(work.reorderStatuses(f.manager, f.projectId, { stage: 'active', statusIds: [testing.id] })).rejects.toMatchObject({ code: 'STATUS_ORDER_STALE' });
    const reordered = await work.reorderStatuses(f.manager, f.projectId, { stage: 'active', statusIds: [testing.id, developing.id] });
    expect(reordered.statuses.filter(status => status.stage === 'active').map(status => status.name)).toEqual(['测试中', '开发中']);
    const scenario = await work.updateScenario(f.manager, f.projectId, { expectedVersion: 1, settings: workScenarioDefaults('simple'), reason: '直接分派' });
    const issue = await work.createIssue(f.manager, f.projectId, { title: '默认落点', scenarioVersion: scenario.version });
    const assigned = await work.assignSimpleIssue(f.manager, issue.id, { version: issue.rowVersion, personId: f.employee.personId, reason: '负责' });
    const accepted = await work.respondToIssue(f.employee, assigned.id, { version: assigned.rowVersion, response: 'accept', note: '' });
    expect((await work.transitionIssue(f.employee, accepted.id, { version: accepted.rowVersion, status: 'active' })).statusId).toBe(testing.id);
  });

  it('停用仍在使用的状态须迁往同阶段的其他状态并记入历史，阶段至少保留一个状态', async () => {
    const f = await fixture(false);
    const issue = await work.createIssue(f.manager, f.projectId, { title: '待迁移' });
    let workflow = await work.createStatus(f.manager, f.projectId, { name: '需求池', stage: 'backlog', color: 'grey' });
    const pool = workflow.statuses.find(status => status.name === '需求池')!;
    const backlog = workflow.statuses.find(status => status.id === issue.statusId)!;
    expect(backlog.issueCount).toBe(1);
    const active = workflow.statuses.find(status => status.stage === 'active')!;
    await expect(work.archiveStatus(f.manager, f.projectId, backlog.id, { version: backlog.rowVersion })).rejects.toMatchObject({ code: 'STATUS_IN_USE' });
    await expect(work.archiveStatus(f.manager, f.projectId, backlog.id, { version: backlog.rowVersion, moveToStatusId: active.id })).rejects.toMatchObject({ code: 'STATUS_STAGE_MISMATCH' });
    workflow = await work.archiveStatus(f.manager, f.projectId, backlog.id, { version: backlog.rowVersion, moveToStatusId: pool.id });
    expect(workflow.statuses.find(status => status.id === backlog.id)).toMatchObject({ archived: true, issueCount: 0 });
    const moved = await work.getIssue(f.manager, issue.id);
    expect(moved).toMatchObject({ statusId: pool.id, rowVersion: issue.rowVersion + 1 });
    expect((await work.listStatusChanges(f.manager, issue.id)).at(-1)).toMatchObject({ fromStatusId: backlog.id, toStatusId: pool.id, note: '状态「待规划」停用，迁至「需求池」' });
    const poolNow = workflow.statuses.find(status => status.id === pool.id)!;
    await expect(work.archiveStatus(f.manager, f.projectId, pool.id, { version: poolNow.rowVersion, moveToStatusId: pool.id })).rejects.toMatchObject({ code: 'STATUS_LAST_IN_STAGE' });
    expect((await work.createIssue(f.manager, f.projectId, { title: '新落点' })).statusId).toBe(pool.id);
    const archived = workflow.statuses.find(status => status.id === backlog.id)!;
    workflow = await work.restoreStatus(f.manager, f.projectId, backlog.id, { version: archived.rowVersion });
    expect(workflow.statuses.filter(status => status.stage === 'backlog').map(status => [status.name, status.archived])).toEqual([['需求池', false], ['待规划', false]]);
  });

  it('工作项带出项目的状态与优先级名称，可按状态筛选并按状态汇总', async () => {
    const f = await fixture(false);
    let workflow = await work.createStatus(f.manager, f.projectId, { name: '需求池', stage: 'backlog', color: 'amber' });
    const pool = workflow.statuses.find(status => status.name === '需求池')!;
    workflow = await work.updatePriorityLevel(f.manager, f.projectId, 'high', { label: 'P1', color: 'orange', description: '', enabled: true });
    const first = await work.createIssue(f.manager, f.projectId, { title: '默认状态', priority: 'high' });
    const second = await work.createIssue(f.manager, f.projectId, { title: '放入需求池' });
    const moved = await work.moveIssueStatus(f.manager, second.id, { version: second.rowVersion, statusId: pool.id });
    expect(first).toMatchObject({ statusName: '待规划', statusColor: 'grey', priorityLabel: 'P1', priorityColor: 'orange' });
    expect(moved).toMatchObject({ statusName: '需求池', statusColor: 'amber', priorityLabel: '中', priorityColor: 'blue' });
    const filtered = await work.queryIssues(f.manager, f.projectId, { statusId: [pool.id] });
    expect(filtered.items.map(item => item.id)).toEqual([second.id]);
    const summary = await work.summarizeIssues(f.manager, f.projectId, {});
    expect(summary.byStatus.backlog).toBe(2);
    expect(summary.byStatusId).toEqual({ [first.statusId]: 1, [pool.id]: 1 });
  });

  it('优先级可改名、配色并停用；停用的档位不能再选，已有的保留，默认档位不能停用', async () => {
    const f = await fixture(false);
    const kept = await work.createIssue(f.manager, f.projectId, { title: '原本为低', priority: 'low' });
    await expect(work.updatePriorityLevel(f.manager, f.projectId, 'medium', { label: null, color: 'blue', description: '', enabled: false })).rejects.toMatchObject({ code: 'PRIORITY_REQUIRED' });
    await work.updatePriorityLevel(f.manager, f.projectId, 'high', { label: 'P1', color: 'amber', description: '本周内处理', enabled: true });
    const workflow = await work.updatePriorityLevel(f.manager, f.projectId, 'low', { label: null, color: 'grey', description: '', enabled: false });
    expect(workflow.priorities.find(level => level.level === 'high')).toMatchObject({ label: 'P1', defaultLabel: '高', color: 'amber', description: '本周内处理' });
    await expect(work.createIssue(f.manager, f.projectId, { title: '不能选低', priority: 'low' })).rejects.toMatchObject({ code: 'PRIORITY_DISABLED' });
    expect(await work.updateIssue(f.manager, kept.id, { version: kept.rowVersion, title: '仍为低', priority: 'low' })).toMatchObject({ priority: 'low' });
    const preview = await createBackend(runtime).get('issueImport').importIssues(f.manager, f.projectId, { csv: '标题,优先级\n甲,P1\n乙,低\n' });
    expect(preview.rows.map(row => [row.priority, row.errors])).toEqual([['high', []], ['low', ['优先级“低”在该项目中已停用']]]);
  });
});

describe('工作项类型', () => {
  it('三种类型可改名、配色，停用的类型不能再选，已有的保留，需求不能停用', async () => {
    const f = await fixture(false);
    expect((await work.getWorkflow(f.employee, f.projectId)).kinds.map(kind => [kind.kind, kind.label, kind.enabled])).toEqual([
      ['feature', '需求', true], ['task', '任务', true], ['bug', '缺陷', true],
    ]);
    await expect(work.updateKind(f.employee, f.projectId, 'bug', { label: 'Bug', color: 'red', enabled: true })).rejects.toMatchObject({ status: 403 });
    await expect(work.updateKind(f.manager, f.projectId, 'feature', { label: null, color: 'blue', enabled: false })).rejects.toMatchObject({ code: 'KIND_REQUIRED' });
    const task = await work.createIssue(f.manager, f.projectId, { ...issueInput, kind: 'task' });
    await work.updateKind(f.manager, f.projectId, 'bug', { label: 'Bug', color: 'orange', enabled: true });
    expect(await work.createIssue(f.manager, f.projectId, { ...issueInput, kind: 'bug' })).toMatchObject({ kind: 'bug', kindLabel: 'Bug', kindColor: 'orange' });
    await work.updateKind(f.manager, f.projectId, 'task', { label: null, color: 'cyan', enabled: false });
    await expect(work.createIssue(f.manager, f.projectId, { ...issueInput, kind: 'task' })).rejects.toMatchObject({ code: 'KIND_DISABLED', message: '类型「任务」在该项目中已停用' });
    expect(await work.updateIssue(f.manager, task.id, { version: task.rowVersion, title: '仍是任务' })).toMatchObject({ kind: 'task', title: '仍是任务' });
  });
});

describe('严重程度', () => {
  it('只有缺陷有严重程度：新缺陷默认一般，改为其他类型时清空，改回时恢复默认', async () => {
    const f = await fixture(false);
    await expect(work.createIssue(f.manager, f.projectId, { ...issueInput, kind: 'feature', severity: 'critical' })).rejects.toMatchObject({ code: 'SEVERITY_NOT_DEFECT' });
    const bug = await work.createIssue(f.manager, f.projectId, { ...issueInput, kind: 'bug' });
    expect(bug).toMatchObject({ severity: 'major', severityLabel: '一般', severityColor: 'blue' });
    const blocker = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '支付失败', kind: 'bug', severity: 'blocker' });
    expect(blocker.severity).toBe('blocker');
    const task = await work.updateIssue(f.manager, bug.id, { version: bug.rowVersion, kind: 'task' });
    expect(task).toMatchObject({ kind: 'task', severity: null, severityLabel: null });
    await expect(work.updateIssue(f.manager, task.id, { version: task.rowVersion, severity: 'minor' })).rejects.toMatchObject({ code: 'SEVERITY_NOT_DEFECT' });
    expect((await work.updateIssue(f.manager, task.id, { version: task.rowVersion, kind: 'bug' })).severity).toBe('major');
    const teamId = (await runtime.db.select().from(projects).where(eq(projects.id, f.projectId)))[0]!.teamId;
    const [direct] = await runtime.db.insert(issues).values({ tenantId: f.tenantId, projectId: f.projectId, teamId, title: '直接写入的缺陷', kind: 'bug' }).returning();
    expect(direct!.severity).toBe('major');
    await work.updateSeverityLevel(f.manager, f.projectId, 'blocker', { label: 'S1', color: 'red', description: '核心流程不可用' });
    expect((await work.getIssue(f.manager, blocker.id)).severityLabel).toBe('S1');
    const summary = await work.summarizeIssues(f.manager, f.projectId, {});
    expect(summary.bySeverity).toEqual({ blocker: 1, critical: 0, major: 2, minor: 0 });
    expect((await work.queryIssues(f.manager, f.projectId, { severity: 'blocker' })).items.map(item => item.id)).toEqual([blocker.id]);
  });
});

describe('标签库', () => {
  it('新标签自动进入标签库；不允许随手新增时只能用库中启用的标签，按库里的写法保存', async () => {
    const f = await fixture(false);
    const issue = await work.createIssue(f.manager, f.projectId, { ...issueInput, labels: ['Frontend', '支付'] });
    let library = await work.getLabelLibrary(f.employee, f.projectId);
    expect(library).toMatchObject({ canEdit: false, freeLabels: true });
    expect(library.labels.map(label => [label.name, label.issueCount])).toEqual([['Frontend', 1], ['支付', 1]]);
    await expect(work.updateLabelSettings(f.employee, f.projectId, { freeLabels: false })).rejects.toMatchObject({ status: 403 });
    await work.updateLabelSettings(f.manager, f.projectId, { freeLabels: false });
    await expect(work.createIssue(f.manager, f.projectId, { ...issueInput, labels: ['后端'] }))
      .rejects.toMatchObject({ code: 'LABEL_NOT_IN_LIBRARY', message: '项目只允许使用标签库中的标签，「后端」不在标签库中' });
    expect((await work.createIssue(f.manager, f.projectId, { ...issueInput, labels: ['frontend'] })).labels).toEqual(['Frontend']);
    library = await work.getLabelLibrary(f.manager, f.projectId);
    const pay = library.labels.find(label => label.name === '支付')!;
    await work.archiveLabel(f.manager, f.projectId, pay.id, { version: pay.rowVersion });
    await expect(work.createIssue(f.manager, f.projectId, { ...issueInput, labels: ['支付'] })).rejects.toMatchObject({ code: 'LABEL_ARCHIVED' });
    // An item keeps an archived label it already has.
    expect((await work.updateIssue(f.manager, issue.id, { version: issue.rowVersion, labels: ['Frontend', '支付'] })).labels).toEqual(['Frontend', '支付']);
  });

  it('改名与合并改写所有带该标签的工作项并更新版本，合并后来源标签移除', async () => {
    const f = await fixture(false);
    const both = await work.createIssue(f.manager, f.projectId, { ...issueInput, labels: ['FE', '前端'] });
    const short = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '只有 FE', labels: ['FE', '支付'] });
    let library = await work.getLabelLibrary(f.manager, f.projectId);
    const fe = library.labels.find(label => label.name === 'FE')!;
    const front = library.labels.find(label => label.name === '前端')!;
    await expect(work.updateLabel(f.manager, f.projectId, fe.id, { version: fe.rowVersion, name: '前端' })).rejects.toMatchObject({ code: 'LABEL_NAME_TAKEN' });
    library = await work.updateLabel(f.manager, f.projectId, front.id, { version: front.rowVersion, name: '前端页面', color: 'blue' });
    expect(await work.getIssue(f.manager, both.id)).toMatchObject({ labels: ['FE', '前端页面'], rowVersion: both.rowVersion + 1 });
    const renamed = library.labels.find(label => label.name === '前端页面')!;
    library = await work.mergeLabel(f.manager, f.projectId, fe.id, { version: fe.rowVersion, intoLabelId: renamed.id });
    expect(library.labels.map(label => [label.name, label.issueCount])).toEqual([['前端页面', 2], ['支付', 1]]);
    expect((await work.getIssue(f.manager, both.id)).labels).toEqual(['前端页面']);
    expect((await work.getIssue(f.manager, short.id)).labels).toEqual(['前端页面', '支付']);
    expect((await runtime.db.select().from(auditEvents).where(and(eq(auditEvents.tenantId, f.tenantId), eq(auditEvents.action, 'label.merged'))))[0]!.details)
      .toMatchObject({ from: 'FE', into: '前端页面', rewrittenIssues: 2 });
  });
});

describe('标签组', () => {
  it('同组标签互斥，只在新加入组内标签时检查；可按标签组筛选', async () => {
    const f = await fixture(false);
    await work.createLabel(f.manager, f.projectId, { name: 'iOS', color: 'blue', group: '端' });
    const android = (await work.createLabel(f.manager, f.projectId, { name: 'Android', color: 'green', group: ' 端 ' })).labels.find(label => label.name === 'Android')!;
    expect(android.group).toBe('端');
    await expect(work.createIssue(f.manager, f.projectId, { ...issueInput, labels: ['iOS', 'Android'] }))
      .rejects.toMatchObject({ code: 'LABEL_GROUP_CONFLICT', message: '标签组「端」中只能选一个标签：iOS、Android' });
    const ios = await work.createIssue(f.manager, f.projectId, { ...issueInput, labels: ['iOS', '支付'] });
    await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '不分端', labels: ['支付'] });
    expect((await work.queryIssues(f.manager, f.projectId, { labelGroup: '端' })).items.map(item => item.id)).toEqual([ios.id]);
    // Grouping labels an item already carries together does not block later edits that add nothing to the group.
    const web = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '两端', labels: ['Web', 'H5'] });
    const library = await work.getLabelLibrary(f.manager, f.projectId);
    for (const name of ['Web', 'H5']) {
      const label = library.labels.find(entry => entry.name === name)!;
      await work.updateLabel(f.manager, f.projectId, label.id, { version: label.rowVersion, group: '端' });
    }
    expect((await work.updateIssue(f.manager, web.id, { version: web.rowVersion, labels: ['Web', 'H5', '支付'] })).labels).toEqual(['Web', 'H5', '支付']);
  });
});

describe('角色人员', () => {
  it('测试人与发布人只能指定有对应职责的项目成员', async () => {
    const f = await fixture(false);
    await expect(work.createIssue(f.manager, f.projectId, { ...issueInput, testerId: f.employee.personId })).rejects.toMatchObject({ code: 'ASSIGNEE_NOT_ELIGIBLE' });
    await runtime.db.update(memberships).set({ duties: ['executor', 'tester'] })
      .where(and(eq(memberships.tenantId, f.tenantId), eq(memberships.projectId, f.projectId), eq(memberships.personId, f.employee.personId)));
    const issue = await work.createIssue(f.manager, f.projectId, { ...issueInput, testerId: f.employee.personId });
    expect(issue).toMatchObject({ testerId: f.employee.personId, releaserId: null });
    await expect(work.updateIssue(f.manager, issue.id, { version: issue.rowVersion, releaserId: f.employee.personId })).rejects.toMatchObject({ code: 'ASSIGNEE_NOT_ELIGIBLE' });
    await expect(work.updateIssue(f.manager, issue.id, { version: issue.rowVersion, testerId: f.outsider.personId })).rejects.toMatchObject({ code: 'ASSIGNEE_NOT_ELIGIBLE' });
    await runtime.db.update(memberships).set({ duties: ['executor', 'tester', 'releaser'] })
      .where(and(eq(memberships.tenantId, f.tenantId), eq(memberships.projectId, f.projectId), eq(memberships.personId, f.employee.personId)));
    const updated = await work.updateIssue(f.manager, issue.id, { version: issue.rowVersion, releaserId: f.employee.personId });
    expect(updated).toMatchObject({ testerId: f.employee.personId, releaserId: f.employee.personId });
    expect((await work.updateIssue(f.manager, issue.id, { version: updated.rowVersion, testerId: null })).testerId).toBeNull();
  });

  it('一次列出所有不能担任的角色，并说明是谁、为什么', async () => {
    const f = await fixture(false);
    await runtime.db.update(memberships).set({ duties: ['executor', 'tester'], acceptingWork: false })
      .where(and(eq(memberships.tenantId, f.tenantId), eq(memberships.projectId, f.projectId), eq(memberships.personId, f.employee.personId)));
    const refusal = work.createIssue(f.manager, f.projectId, {
      ...issueInput, reviewerId: f.manager.personId, testerId: f.employee.personId, releaserId: f.outsider.personId,
    });
    await expect(refusal).rejects.toMatchObject({
      code: 'ASSIGNEE_NOT_ELIGIBLE',
      // A manager may name someone who paused taking work, so only the other two are refused.
      message: '管理者不能担任评审人：本项目按可担任角色限定处理人，此人未设为可担任「评审人」；其他项目管理员不能担任发布人：不是本项目的有效成员。',
      details: { refused: [
        { role: 'reviewer', personId: f.manager.personId, reason: 'duty_not_held' },
        { role: 'releaser', personId: f.outsider.personId, reason: 'not_member' },
      ] },
    });
  });

  it('项目管理员可以修改角色的显示名，留空恢复默认名', async () => {
    const f = await fixture(false);
    expect((await work.getWorkflow(f.employee, f.projectId)).roles.map(role => role.label)).toEqual(['创建人', '负责人', '评审人', '测试人', '验收人', '发布人']);
    await expect(work.updateRole(f.employee, f.projectId, 'tester', { label: 'QA' })).rejects.toMatchObject({ status: 403 });
    const renamed = await work.updateRole(f.manager, f.projectId, 'tester', { label: 'QA' });
    expect(renamed.roles.find(role => role.role === 'tester')).toEqual({ role: 'tester', label: 'QA', defaultLabel: '测试人' });
    expect((await work.updateRole(f.manager, f.projectId, 'tester', { label: '' })).roles.find(role => role.role === 'tester')!.label).toBe('测试人');
  });
});

describe('可执行流转', () => {
  type Options = Awaited<ReturnType<WorkService['listTransitions']>>['options'];
  const byName = (options: Options, name: string) => options.find(option => option.statusName === name)!;
  /** The offered verdict must match what the real command does. */
  async function agrees(option: Options[number], run: () => Promise<unknown>) {
    if (option.available) await expect(run()).resolves.toBeTruthy();
    else await expect(run()).rejects.toMatchObject({ message: option.reason });
  }

  it('严格安排：选项与命令的实际结果一致，并给出不可执行的原因', async () => {
    const f = await fixture();
    await work.createStatus(f.manager, f.projectId, { name: '作废', stage: 'cancelled', color: 'grey' });
    const { proposal } = await assignment(f);
    await work.approveProposal(f.manager, proposal.id, approval(proposal));
    const [planned] = await work.listIssues(f.employee, f.projectId);
    const accepted = await work.respondToIssue(f.employee, planned!.id, { version: planned!.rowVersion, response: 'accept', note: '确认' });

    const managerView = await work.listTransitions(f.manager, accepted.id);
    expect(managerView.version).toBe(accepted.rowVersion);
    expect(byName(managerView.options, '进行中')).toMatchObject({ action: 'start', available: false, reason: '只有已确认负责人可以开始已计划的工作项' });
    expect(byName(managerView.options, '待验收')).toMatchObject({ action: null, available: false, reason: '不能从「已计划」直接进入「待验收」' });
    expect(byName(managerView.options, '作废')).toMatchObject({ action: 'cancel', available: true, isDefault: false });
    expect(byName(managerView.options, '已取消')).toMatchObject({ action: 'cancel', available: true, isDefault: true });
    expect(managerView.options.some(option => option.statusId === accepted.statusId)).toBe(false);
    await agrees(byName(managerView.options, '进行中'), () => work.transitionIssue(f.manager, accepted.id, { version: accepted.rowVersion, status: 'active' }));

    const employeeView = await work.listTransitions(f.employee, accepted.id);
    expect(byName(employeeView.options, '已取消')).toMatchObject({ available: false, reason: '仅项目管理员可以取消未结束的工作项' });
    await agrees(byName(employeeView.options, '已取消'), () => work.transitionIssue(f.employee, accepted.id, { version: accepted.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } }));
    const start = byName(employeeView.options, '进行中');
    expect(start).toMatchObject({ action: 'start', available: true });
    const active = await work.transitionIssue(f.employee, accepted.id, { version: accepted.rowVersion, status: 'active', statusId: start.statusId });

    const submit = byName((await work.listTransitions(f.employee, active.id)).options, '待验收');
    expect(submit).toMatchObject({ action: 'submit', available: true });
    const review = await work.transitionIssue(f.employee, active.id, { version: active.rowVersion, status: 'review' });

    const employeeReview = await work.listTransitions(f.employee, review.id);
    expect(byName(employeeReview.options, '已完成')).toMatchObject({ action: 'complete', available: false, reason: '仅指定验收人或项目管理员可以完成审核中的工作项' });
    expect(byName(employeeReview.options, '进行中')).toMatchObject({ action: 'return', needsReason: true, available: false });
    await agrees(byName(employeeReview.options, '已完成'), () => work.transitionIssue(f.employee, review.id, { version: review.rowVersion, status: 'done' }));
    await agrees(byName(employeeReview.options, '进行中'), () => work.returnIssue(f.employee, review.id, { version: review.rowVersion, reason: '返工' }));
    const managerReview = await work.listTransitions(f.manager, review.id);
    expect(byName(managerReview.options, '进行中')).toMatchObject({ action: 'return', available: true });
    const complete = byName(managerReview.options, '已完成');
    expect(complete).toMatchObject({ action: 'complete', available: true });
    const done = await work.transitionIssue(f.manager, review.id, { version: review.rowVersion, status: 'done' });

    const closed = await work.listTransitions(f.employee, done.id);
    expect(byName(closed.options, '待规划')).toMatchObject({ action: 'reopen', available: false, reason: '仅项目管理员可以重新打开' });
    expect(byName(closed.options, '进行中')).toMatchObject({ action: null, reason: '已结束的工作项需先重新打开' });
    const reopen = byName((await work.listTransitions(f.manager, done.id)).options, '待规划');
    expect(reopen).toMatchObject({ action: 'reopen', available: true, needsReason: true });
    expect(await work.reopenIssue(f.manager, done.id, { version: done.rowVersion, reason: '回归失败', statusId: reopen.statusId })).toMatchObject({ status: 'backlog', statusId: reopen.statusId });
  });

  it('简洁协作：阻塞与依赖使开始不可执行，阶段内移动只限负责人，停用的阶段不列出', async () => {
    const f = await fixture(false);
    const scenario = await work.updateScenario(f.manager, f.projectId, { expectedVersion: 1, settings: workScenarioDefaults('simple'), reason: '直接分派' });
    await work.createStatus(f.manager, f.projectId, { name: '测试中', stage: 'active', color: 'teal' });
    const issue = await work.createIssue(f.manager, f.projectId, { title: '简洁事项', scenarioVersion: scenario.version });
    const assigned = await work.assignSimpleIssue(f.manager, issue.id, { version: issue.rowVersion, personId: f.employee.personId, reason: '负责' });
    const accepted = await work.respondToIssue(f.employee, assigned.id, { version: assigned.rowVersion, response: 'accept', note: '' });
    const blocked = await work.blockIssue(f.employee, accepted.id, { version: accepted.rowVersion, reason: '等待场地' });
    const blockedStart = byName((await work.listTransitions(f.employee, blocked.id)).options, '进行中');
    expect(blockedStart).toMatchObject({ action: 'start', available: false, reason: '请先解除阻塞后再开始' });
    await agrees(blockedStart, () => work.transitionIssue(f.employee, blocked.id, { version: blocked.rowVersion, status: 'active' }));
    const cleared = await work.blockIssue(f.employee, blocked.id, { version: blocked.rowVersion, reason: null });
    const active = await work.transitionIssue(f.employee, cleared.id, { version: cleared.rowVersion, status: 'active' });

    const options = (await work.listTransitions(f.employee, active.id)).options;
    expect(options.some(option => option.stage === 'review' || option.stage === 'triage')).toBe(false);
    expect(byName(options, '测试中')).toMatchObject({ action: 'move', available: true });
    expect(byName(options, '已完成')).toMatchObject({ action: 'complete', available: true });
    await expect(work.listTransitions(f.outsider, active.id)).rejects.toMatchObject({ status: 403 });
    const moved = await work.moveIssueStatus(f.employee, active.id, { version: active.rowVersion, statusId: byName(options, '测试中').statusId });
    expect(byName((await work.listTransitions(f.manager, moved.id)).options, '进行中')).toMatchObject({ action: 'move', available: true });
  });
});

describe('手动排序', () => {
  const order = async (f: Fixture) => (await work.queryIssues(f.manager, f.projectId, { sort: 'manual' })).items.map(item => item.title);

  it('新工作项排在最上面，按相邻项插入，不改变工作项版本', async () => {
    const f = await fixture(false);
    const a = await work.createIssue(f.manager, f.projectId, { title: 'A' });
    const b = await work.createIssue(f.manager, f.projectId, { title: 'B' });
    const c = await work.createIssue(f.manager, f.projectId, { title: 'C' });
    expect(await order(f)).toEqual(['C', 'B', 'A']);
    const moved = await work.reorderIssue(f.employee, a.id, { previousId: c.id, nextId: b.id });
    expect(moved.issue.rowVersion).toBe(a.rowVersion);
    expect(await order(f)).toEqual(['C', 'A', 'B']);
    await work.reorderIssue(f.manager, c.id, { previousId: b.id });
    expect(await order(f)).toEqual(['A', 'B', 'C']);
    await expect(work.reorderIssue(f.manager, b.id, { previousId: c.id, nextId: a.id })).rejects.toMatchObject({ code: 'REORDER_STALE' });
    await expect(work.reorderIssue(f.outsider, b.id, { nextId: a.id })).rejects.toMatchObject({ status: 403 });
    const teamId = (await runtime.db.select().from(projects).where(eq(projects.id, f.privateProjectId)))[0]!.teamId;
    const [foreign] = await runtime.db.insert(issues).values({ tenantId: f.tenantId, projectId: f.privateProjectId, teamId, title: '别处' }).returning();
    await expect(work.reorderIssue(f.manager, b.id, { nextId: foreign!.id })).rejects.toMatchObject({ code: 'REORDER_NEIGHBOUR_INVALID' });
  });

  it('相邻两项之间没有空间时重新拉开整个项目的顺序', async () => {
    const f = await fixture(false);
    const a = await work.createIssue(f.manager, f.projectId, { title: 'A' });
    const b = await work.createIssue(f.manager, f.projectId, { title: 'B' });
    const c = await work.createIssue(f.manager, f.projectId, { title: 'C' });
    await runtime.db.update(issues).set({ rank: 1 }).where(eq(issues.id, b.id));
    await runtime.db.update(issues).set({ rank: 1 + 1e-9 }).where(eq(issues.id, a.id));
    await runtime.db.update(issues).set({ rank: 5 }).where(eq(issues.id, c.id));
    expect(await order(f)).toEqual(['B', 'A', 'C']);
    await work.reorderIssue(f.manager, c.id, { previousId: b.id, nextId: a.id });
    expect(await order(f)).toEqual(['B', 'C', 'A']);
  });
});

describe('泳道', () => {
  it('泳道是个人偏好，修改其他列偏好时保留，可以清除', async () => {
    const f = await fixture(false);
    expect((await work.getBoardPreferences(f.employee, f.projectId)).swimlane).toBeNull();
    const set = await work.updatePersonalBoardPreferences(f.employee, f.projectId, { fields: null, hiddenStatusIds: [], collapsedStatusIds: [], swimlane: 'priority' });
    expect(set.swimlane).toBe('priority');
    expect((await work.getBoardPreferences(f.manager, f.projectId)).swimlane).toBeNull();
    const kept = await work.updatePersonalBoardPreferences(f.employee, f.projectId, { fields: ['kind'], hiddenStatusIds: [], collapsedStatusIds: [] });
    expect(kept).toMatchObject({ swimlane: 'priority', personalFields: ['kind'] });
    expect((await work.updatePersonalBoardPreferences(f.employee, f.projectId, { fields: ['kind'], hiddenStatusIds: [], collapsedStatusIds: [], swimlane: null })).swimlane).toBeNull();
  });
});

describe('卡片配置与列偏好', () => {
  it('项目默认取自场景，负责人可改；个人覆盖只影响自己，可恢复跟随项目；列偏好只接受本项目的状态', async () => {
    const f = await fixture(false);
    expect(await work.getBoardPreferences(f.employee, f.projectId)).toMatchObject({
      projectFields: ['kind', 'priority', 'assignee', 'due'], personalFields: null, fields: ['kind', 'priority', 'assignee', 'due'], canEditProject: false,
    });
    await expect(work.updateProjectCardFields(f.employee, f.projectId, { fields: ['kind'] })).rejects.toMatchObject({ status: 403 });
    expect(await work.updateProjectCardFields(f.manager, f.projectId, { fields: ['priority', 'labels', 'module'] })).toMatchObject({ canEditProject: true, fields: ['priority', 'labels', 'module'] });
    expect((await work.getBoardPreferences(f.employee, f.projectId)).fields).toEqual(['priority', 'labels', 'module']);

    const statuses = await work.listStatuses(f.manager, f.projectId);
    const foreign = (await work.listStatuses(f.outsider, f.privateProjectId))[0]!;
    const mine = await work.updatePersonalBoardPreferences(f.employee, f.projectId, {
      fields: ['assignee', 'estimate'], hiddenStatusIds: [statuses[0]!.id, foreign.id], collapsedStatusIds: [statuses.at(-1)!.id],
    });
    expect(mine).toMatchObject({ personalFields: ['assignee', 'estimate'], fields: ['assignee', 'estimate'], hiddenStatusIds: [statuses[0]!.id], collapsedStatusIds: [statuses.at(-1)!.id] });
    expect(await work.getBoardPreferences(f.manager, f.projectId)).toMatchObject({ fields: ['priority', 'labels', 'module'], hiddenStatusIds: [] });
    const reset = await work.updatePersonalBoardPreferences(f.employee, f.projectId, { fields: null, hiddenStatusIds: [], collapsedStatusIds: [] });
    expect(reset).toMatchObject({ personalFields: null, fields: ['priority', 'labels', 'module'] });
    await expect(work.getBoardPreferences(f.outsider, f.projectId)).rejects.toMatchObject({ status: 403 });
  });
});

describe('成员可见项目工作', () => {
  it('成员能读到他人负责的与自己新建的待分诊工作项，“我负责的”只是筛选', async () => {
    const f = await fixture(false);
    const others = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '负责人自己负责的' });
    await runtime.db.update(issues).set({ assigneeId: f.manager.personId, assignmentStatus: 'accepted' }).where(eq(issues.id, others.id));
    const mine = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '成员负责的' });
    await runtime.db.update(issues).set({ assigneeId: f.employee.personId, assignmentStatus: 'accepted' }).where(eq(issues.id, mine.id));
    const triage = await work.createIssue(f.employee, f.projectId, { title: '成员提的问题', kind: 'bug' });
    expect(triage).toMatchObject({ status: 'triage', assigneeId: null });
    const all = [others.id, mine.id, triage.id].sort();

    expect((await work.queryIssues(f.employee, f.projectId, {})).items.map(issue => issue.id).sort()).toEqual(all);
    expect((await work.queryIssues(f.employee, f.projectId, { mode: 'project', status: ['triage'] })).items.map(issue => issue.id)).toEqual([triage.id]);
    expect((await work.listIssues(f.employee, f.projectId)).map(issue => issue.id).sort()).toEqual(all);
    expect((await work.summarizeIssues(f.employee, f.projectId, {})).total).toBe(3);
    expect((await work.queryIssues(f.employee, f.projectId, { mode: 'personal' })).items.map(issue => issue.id)).toEqual([mine.id]);
    expect((await work.getIssue(f.employee, others.id)).title).toBe('负责人自己负责的');
    // Descendant projects stay for managers granted them; outsiders still read nothing.
    await expect(work.queryIssues(f.employee, f.projectId, { includeDescendants: true })).rejects.toMatchObject({ code: 'DESCENDANT_SCOPE_DENIED' });
    await expect(work.queryIssues(f.outsider, f.projectId, {})).rejects.toMatchObject({ status: 403 });

    // Reading is not writing: the member still cannot change work someone else is responsible for.
    const { rowVersion } = await work.getIssue(f.employee, others.id);
    await expect(work.updateIssue(f.employee, others.id, { version: rowVersion, title: '成员改他人的' })).rejects.toMatchObject({ status: 403 });
    await expect(work.blockIssue(f.employee, others.id, { version: rowVersion, reason: '成员替他人阻塞' }))
      .rejects.toMatchObject({ status: 403, code: 'ISSUE_UPDATE_DENIED' });
    expect((await work.getIssue(f.manager, others.id)).title).toBe('负责人自己负责的');
  });
});

describe('成员建单', () => {
  const setDuties = (f: Fixture, personId: string, duties: Duty[]) => runtime.db.update(memberships).set({ duties })
    .where(and(eq(memberships.tenantId, f.tenantId), eq(memberships.projectId, f.projectId), eq(memberships.personId, personId)));

  it('成员新建的缺陷落在待分诊，没有负责人，创建人是本人', async () => {
    const f = await fixture(false);
    const issue = await work.createIssue(f.employee, f.projectId, { title: '导出按钮无响应', kind: 'bug', severity: 'critical' });
    expect(issue).toMatchObject({ status: 'triage', statusName: '待分诊', assigneeId: null, assignmentStatus: null, ownerId: f.employee.personId, kind: 'bug', severity: 'critical' });
    expect(await work.listStatusChanges(f.employee, issue.id)).toEqual([expect.objectContaining({ fromStage: null, toStage: 'triage', actorId: f.employee.personId })]);
  });

  it('成员只能把其他角色填为自己或留空，指定他人时被拒绝并说明原因', async () => {
    const f = await fixture(false);
    await setDuties(f, f.employee.personId, ['executor', 'tester']);
    await setDuties(f, f.manager.personId, ['executor', 'reviewer']);
    await expect(work.createIssue(f.employee, f.projectId, { title: '请管理者评审', reviewerId: f.manager.personId }))
      .rejects.toMatchObject({ status: 403, code: 'ISSUE_CREATE_ASSIGNMENT_RESTRICTED', message: expect.stringContaining('只能填自己或留空') });
    const own = await work.createIssue(f.employee, f.projectId, { title: '我来测', testerId: f.employee.personId });
    expect(own).toMatchObject({ status: 'triage', testerId: f.employee.personId, reviewerId: null, assigneeId: null });
    // There is no way to name an assignee when creating; assigning stays a separate, confirmed decision.
    await expect(work.createIssue(f.employee, f.projectId, { title: '指派给管理者', assigneeId: f.manager.personId } as never)).rejects.toThrow();
  });

  it('成员不能指定待分诊以外的阶段', async () => {
    const f = await fixture(false);
    await expect(work.createIssue(f.employee, f.projectId, { title: '直接进待规划', stage: 'backlog' }))
      .rejects.toMatchObject({ status: 403, code: 'ISSUE_CREATE_STAGE_RESTRICTED', message: expect.stringContaining('待分诊') });
    await expect(work.createIssue(f.employee, f.projectId, { title: '明确进待分诊', stage: 'triage' })).resolves.toMatchObject({ status: 'triage' });
  });

  it('项目不经过待分诊时，成员新建的工作项落在待规划', async () => {
    const f = await fixture(false);
    await work.updateStage(f.manager, f.projectId, 'triage', { label: null, enabled: false });
    expect(await work.createIssue(f.employee, f.projectId, { title: '待分诊已停用' })).toMatchObject({ status: 'backlog', assigneeId: null });
    const scenario = await work.updateScenario(f.manager, f.projectId, { expectedVersion: 1, settings: workScenarioDefaults('simple'), reason: '改为简洁协作' });
    await work.updateStage(f.manager, f.projectId, 'triage', { label: null, enabled: true });
    expect(await work.createIssue(f.employee, f.projectId, { title: '简洁协作', scenarioVersion: scenario.version })).toMatchObject({ status: 'backlog', workflow: { preset: 'simple' } });
    await expect(work.createIssue(f.manager, f.projectId, { title: '简洁协作进待分诊', scenarioVersion: scenario.version, stage: 'triage' }))
      .rejects.toMatchObject({ code: 'ISSUE_STAGE_UNAVAILABLE' });
  });

  it('项目管理员建单的行为不变，也可以选择放进待分诊', async () => {
    const f = await fixture(false);
    await setDuties(f, f.employee.personId, ['executor', 'reviewer', 'tester']);
    const issue = await work.createIssue(f.manager, f.projectId, { ...issueInput, reviewerId: f.employee.personId, testerId: f.employee.personId });
    expect(issue).toMatchObject({ status: 'backlog', statusName: '待规划', reviewerId: f.employee.personId, testerId: f.employee.personId, assigneeId: null, ownerId: f.manager.personId });
    expect(await work.createIssue(f.manager, f.projectId, { title: '先分诊', stage: 'triage' })).toMatchObject({ status: 'triage' });
  });

  it('只有项目管理员可以完成分诊，转入待规划后可以安排', async () => {
    const f = await fixture(false);
    const issue = await work.createIssue(f.employee, f.projectId, { title: '补充导入模板' });
    const offered = (await work.listTransitions(f.employee, issue.id)).options.find(option => option.stage === 'backlog')!;
    expect(offered).toMatchObject({ action: 'triage', available: false, reason: '仅项目管理员可以完成分诊' });
    await expect(work.transitionIssue(f.employee, issue.id, { version: issue.rowVersion, status: 'backlog' })).rejects.toMatchObject({ code: 'MANAGER_ROLE_REQUIRED' });
    await expect(work.transitionIssue(f.employee, issue.id, { version: issue.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } })).rejects.toMatchObject({ code: 'MANAGER_ROLE_REQUIRED' });
    expect((await work.listTransitions(f.manager, issue.id)).options.find(option => option.stage === 'backlog')).toMatchObject({ action: 'triage', available: true });
    const triaged = await work.transitionIssue(f.manager, issue.id, { version: issue.rowVersion, status: 'backlog' });
    expect(triaged).toMatchObject({ status: 'backlog', statusName: '待规划' });
    await expect(work.transitionIssue(f.manager, issue.id, { version: triaged.rowVersion, status: 'backlog' })).rejects.toMatchObject({ code: 'INVALID_ISSUE_TRANSITION' });
  });

  it('归档项目仍不能建单', async () => {
    const f = await fixture(false);
    await runtime.db.update(projects).set({ archived: true }).where(and(eq(projects.tenantId, f.tenantId), eq(projects.id, f.projectId)));
    await expect(work.createIssue(f.employee, f.projectId, { title: '归档后新建' })).rejects.toMatchObject({ code: 'PROJECT_ARCHIVED' });
    await expect(work.createIssue(f.manager, f.projectId, { title: '归档后新建' })).rejects.toMatchObject({ code: 'PROJECT_ARCHIVED' });
  });
});

describe('子项', () => {
  it('父子只能在同一项目内，最多 3 层，不能成环（服务与数据库都拒绝）', async () => {
    const f = await fixture(false);
    const top = await work.createIssue(f.manager, f.projectId, { title: '第一层' });
    const middle = await work.createIssue(f.manager, f.projectId, { title: '第二层', parentId: top.id });
    const bottom = await work.createIssue(f.manager, f.projectId, { title: '第三层', parentId: middle.id });
    expect(bottom).toMatchObject({ parentId: middle.id, parent: { id: middle.id, key: middle.key, title: '第二层' } });

    await expect(work.createIssue(f.manager, f.projectId, { title: '第四层', parentId: bottom.id })).rejects.toMatchObject({ code: 'ISSUE_PARENT_TOO_DEEP' });
    await expect(work.setParent(f.manager, top.id, { version: top.rowVersion, parentId: bottom.id })).rejects.toMatchObject({ code: 'ISSUE_PARENT_CYCLE' });
    await expect(work.setParent(f.manager, top.id, { version: top.rowVersion, parentId: top.id })).rejects.toMatchObject({ code: 'ISSUE_PARENT_CYCLE' });
    // A two-level tree under a second-level item would make four levels.
    const other = await work.createIssue(f.manager, f.projectId, { title: '另一棵' });
    await work.createIssue(f.manager, f.projectId, { title: '另一棵的子项', parentId: other.id });
    await expect(work.setParent(f.manager, other.id, { version: other.rowVersion, parentId: middle.id })).rejects.toMatchObject({ code: 'ISSUE_PARENT_TOO_DEEP' });
    expect(await work.setParent(f.manager, other.id, { version: other.rowVersion, parentId: top.id })).toMatchObject({ parentId: top.id });

    const foreign = await work.createIssue(f.outsider, f.privateProjectId, { title: '别的项目' });
    await expect(work.createIssue(f.manager, f.projectId, { title: '跨项目子项', parentId: foreign.id })).rejects.toMatchObject({ code: 'ISSUE_PARENT_PROJECT_MISMATCH' });
    await expect(work.createIssue(f.manager, f.projectId, { title: '不存在的父项', parentId: randomUUID() })).rejects.toMatchObject({ code: 'ISSUE_PARENT_NOT_FOUND' });

    // Straight to the database, past the service.
    const pgCode = (error: unknown) => {
      const cause = (error as { cause?: { code?: string; constraint?: string } }).cause ?? error as { code?: string; constraint?: string };
      return `${cause.code}:${cause.constraint}`;
    };
    const raw = (childId: string, parentId: string) => runtime.db.update(issues).set({ parentId }).where(eq(issues.id, childId)).then(() => 'ok', pgCode);
    expect(await raw(bottom.id, foreign.id)).toBe('23503:issues_parent_fk');
    expect(await raw(top.id, bottom.id)).toBe('23514:issue_parent_cycle');
    const loose = await work.createIssue(f.manager, f.projectId, { title: '散项' });
    expect(await raw(loose.id, bottom.id)).toBe('23514:issue_parent_depth');
  });

  it('同时挂接不会绕过成环检查', async () => {
    const f = await fixture(false);
    const left = await work.createIssue(f.manager, f.projectId, { title: '甲' });
    const right = await work.createIssue(f.manager, f.projectId, { title: '乙' });
    const results = await Promise.allSettled([
      work.setParent(f.manager, left.id, { version: left.rowVersion, parentId: right.id }),
      work.setParent(f.manager, right.id, { version: right.rowVersion, parentId: left.id }),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'ISSUE_PARENT_CYCLE' } });
  });

  it('父项汇总子项的已结束数、总数和估算，不覆盖自己的估算', async () => {
    const f = await fixture(false);
    const parent = await work.createIssue(f.manager, f.projectId, { title: '支付对账', estimateHours: 2 });
    // Typing one title after another under the same parent, as the children tab does.
    const titles = ['接口', '页面', '报表', '权限', '文档'];
    const created = [];
    for (const [index, title] of titles.entries()) {
      created.push(await work.createIssue(f.manager, f.projectId, { title, parentId: parent.id, estimateHours: index < 3 ? 4 : null }));
    }
    await work.transitionIssue(f.manager, created[4]!.id, { version: created[4]!.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } });
    const grandchild = await work.createIssue(f.manager, f.projectId, { title: '接口的子项', parentId: created[0]!.id, estimateHours: 1 });

    expect(await work.getIssue(f.manager, parent.id)).toMatchObject({ estimateHours: 2, children: { total: 5, closed: 1, estimateHours: 12 } });
    expect(await work.getIssue(f.manager, created[0]!.id)).toMatchObject({ children: { total: 1, closed: 0, estimateHours: 1 } });
    expect(await work.getIssue(f.manager, grandchild.id)).toMatchObject({ children: { total: 0, closed: 0, estimateHours: 0 } });
    expect((await work.listChildren(f.employee, parent.id)).map(child => child.title)).toEqual(titles);

    const byParent = await work.queryIssues(f.manager, f.projectId, { mode: 'project', parentId: parent.id });
    expect(byParent.total).toBe(5);
    const withChildren = await work.queryIssues(f.manager, f.projectId, { mode: 'project', hasChildren: true });
    expect(withChildren.items.map(item => item.title).sort()).toEqual(['接口', '支付对账'].sort());
    const leaves = await work.queryIssues(f.manager, f.projectId, { mode: 'project', hasChildren: false });
    expect(leaves.total).toBe(5);
    expect((await work.summarizeIssues(f.manager, f.projectId, { mode: 'project', parentId: parent.id })).total).toBe(5);
  });

  it('按父子缩进时子项紧跟在父项后面，兄弟之间仍按所选顺序', async () => {
    const f = await fixture(false);
    const first = await work.createIssue(f.manager, f.projectId, { title: 'A' });
    const firstChild = await work.createIssue(f.manager, f.projectId, { title: 'A-1', parentId: first.id });
    const second = await work.createIssue(f.manager, f.projectId, { title: 'B' });
    await work.createIssue(f.manager, f.projectId, { title: 'A-2', parentId: first.id });
    await work.createIssue(f.manager, f.projectId, { title: 'A-1-a', parentId: firstChild.id });
    await work.createIssue(f.manager, f.projectId, { title: 'B-1', parentId: second.id });

    const flat = await work.queryIssues(f.manager, f.projectId, { mode: 'project' });
    expect(flat.items.map(item => item.title)).toEqual(['B-1', 'A-1-a', 'A-2', 'B', 'A-1', 'A']);
    const nested = await work.queryIssues(f.manager, f.projectId, { mode: 'project', nested: true });
    expect(nested.items.map(item => item.title)).toEqual(['B', 'B-1', 'A', 'A-2', 'A-1', 'A-1-a']);
    const paged = await work.queryIssues(f.manager, f.projectId, { mode: 'project', nested: true, page: 2, pageSize: 4 });
    expect(paged).toMatchObject({ total: 6 });
    expect(paged.items.map(item => item.title)).toEqual(['A-1', 'A-1-a']);
    // A child whose parent is filtered out stands at the top level.
    const leaves = await work.queryIssues(f.manager, f.projectId, { mode: 'project', nested: true, hasChildren: false });
    expect(leaves.items.map(item => item.title)).toEqual(['B-1', 'A-1-a', 'A-2']);
  });

  it('成员建子项遵循成员建单规则，挂接和移出父项只有负责人可以做', async () => {
    const f = await fixture(false);
    const parent = await work.createIssue(f.manager, f.projectId, { title: '需求' });
    const child = await work.createIssue(f.employee, f.projectId, { title: '成员拆出的子项', parentId: parent.id });
    expect(child).toMatchObject({ status: 'triage', parentId: parent.id, ownerId: f.employee.personId, assigneeId: null });
    await expect(work.setParent(f.employee, child.id, { version: child.rowVersion, parentId: null })).rejects.toMatchObject({ status: 403 });
    expect(await work.setParent(f.manager, child.id, { version: child.rowVersion, parentId: null })).toMatchObject({ parentId: null, parent: null });
  });
});

describe('门禁与阻塞原因', () => {
  const gates = (childrenClosed: boolean, linkedBugsClosed: boolean) => ({ label: null, enabled: true, gates: { childrenClosed, linkedBugsClosed } });

  /** Simple work the employee has started, in a project switched to simple collaboration. */
  async function simpleStarted(f: Fixture, title: string) {
    const scenario = await work.updateScenario(f.manager, f.projectId, { expectedVersion: 1, settings: workScenarioDefaults('simple'), reason: '直接分派' });
    const issue = await work.createIssue(f.manager, f.projectId, { title, scenarioVersion: scenario.version });
    const assigned = await work.assignSimpleIssue(f.manager, issue.id, { version: issue.rowVersion, personId: f.employee.personId, reason: '负责实现' });
    const accepted = await work.respondToIssue(f.employee, assigned.id, { version: assigned.rowVersion, response: 'accept', note: '' });
    return { scenario, issue: await work.transitionIssue(f.employee, accepted.id, { version: accepted.rowVersion, status: 'active' }) };
  }

  /** Strict work the employee has accepted and started. */
  async function strictStarted(f: Fixture, title: string) {
    const { proposal } = await assignment(f, title);
    await work.approveProposal(f.manager, proposal.id, approval(proposal));
    const planned = (await work.listIssues(f.employee, f.projectId)).find(issue => issue.title === title)!;
    const accepted = await work.respondToIssue(f.employee, planned.id, { version: planned.rowVersion, response: 'accept', note: '确认' });
    return work.transitionIssue(f.employee, accepted.id, { version: accepted.rowVersion, status: 'active' });
  }

  it('存量项目默认关闭门禁；开启后子项与关联缺陷都未结束时两项都列出，关闭开关后不再拦截', async () => {
    const f = await fixture(false);
    const workflow = await work.getWorkflow(f.manager, f.projectId);
    expect(Object.fromEntries(workflow.stages.map(stage => [stage.stage, stage.gates]))).toEqual({
      triage: null, backlog: null, planned: null, active: null, cancelled: null,
      review: { childrenClosed: false, linkedBugsClosed: false }, done: { childrenClosed: false, linkedBugsClosed: false },
    });
    const { scenario, issue: parent } = await simpleStarted(f, '支付对账');
    const child = await work.createIssue(f.manager, f.projectId, { title: '对账接口', parentId: parent.id, scenarioVersion: scenario.version });
    const bug = await work.createIssue(f.manager, f.projectId, { title: '金额四舍五入错误', kind: 'bug', scenarioVersion: scenario.version });
    // The bug names the parent: `relates` counts from either side.
    await work.setDependencies(f.manager, bug.id, { version: bug.rowVersion, dependencies: [{ dependsOnIssueId: parent.id, kind: 'relates' }] });
    expect(await work.checkIssueTransition(f.employee, parent.id, { status: 'done' })).toMatchObject({ allowed: true, blockers: [], refusal: null });

    await expect(work.updateStage(f.employee, f.projectId, 'done', gates(true, true))).rejects.toMatchObject({ status: 403 });
    await expect(work.updateStage(f.manager, f.projectId, 'active', gates(true, true))).rejects.toMatchObject({ code: 'STAGE_GATES_UNSUPPORTED' });
    expect((await work.updateStage(f.manager, f.projectId, 'done', gates(true, true))).stages.find(stage => stage.stage === 'done'))
      .toMatchObject({ enabled: true, gates: { childrenClosed: true, linkedBugsClosed: true } });
    const check = await work.checkIssueTransition(f.employee, parent.id, { status: 'done' });
    expect(check).toMatchObject({
      allowed: false, refusal: null, stage: 'done', version: parent.rowVersion,
      blockers: [
        { code: 'CHILDREN_UNFINISHED', message: '还有 1 个子项未结束', resolution: '完成或取消这些子项', items: [{ id: child.id, key: child.key, title: '对账接口', state: '待规划', stage: 'backlog' }] },
        { code: 'LINKED_BUGS_OPEN', message: '还有 1 个关联缺陷未结束', resolution: '修复并关闭这些缺陷，或解除关联', items: [{ id: bug.id, key: bug.key, title: '金额四舍五入错误' }] },
      ],
    });
    expect((await work.listTransitions(f.employee, parent.id)).options.find(option => option.stage === 'done')).toMatchObject({
      action: 'complete', available: false, reason: '还有 1 个子项未结束；还有 1 个关联缺陷未结束', blockers: [{ code: 'CHILDREN_UNFINISHED' }, { code: 'LINKED_BUGS_OPEN' }],
    });
    await expect(work.transitionIssue(f.employee, parent.id, { version: parent.rowVersion, status: 'done' }))
      .rejects.toMatchObject({ ...blockedBy('CHILDREN_UNFINISHED', 'LINKED_BUGS_OPEN'), message: '还有 1 个子项未结束；还有 1 个关联缺陷未结束' });
    // A blocked transition can carry other unmet conditions too, all listed together.
    const marked = await work.blockIssue(f.employee, parent.id, { version: parent.rowVersion, reason: '等待财务确认' });
    await expect(work.transitionIssue(f.employee, parent.id, { version: marked.rowVersion, status: 'done' }))
      .rejects.toMatchObject(blockedBy('ISSUE_BLOCKED', 'CHILDREN_UNFINISHED', 'LINKED_BUGS_OPEN'));
    const unmarked = await work.blockIssue(f.employee, parent.id, { version: marked.rowVersion, reason: null });

    await work.transitionIssue(f.manager, child.id, { version: child.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } });
    await expect(work.transitionIssue(f.employee, parent.id, { version: unmarked.rowVersion, status: 'done' })).rejects.toMatchObject(blockedBy('LINKED_BUGS_OPEN'));
    await work.updateStage(f.manager, f.projectId, 'done', gates(true, false));
    expect(await work.transitionIssue(f.employee, parent.id, { version: unmarked.rowVersion, status: 'done' })).toMatchObject({ status: 'done' });
    expect(await work.getIssue(f.manager, bug.id)).toMatchObject({ status: 'backlog' });
  });

  it('子项未结束时不能提交待验收，状态规则被拒时写明全部原因', async () => {
    const f = await fixture();
    const issue = await strictStarted(f, '导出报表');
    const child = await work.createIssue(f.manager, f.projectId, { title: '导出接口', parentId: issue.id });
    const bug = await work.createIssue(f.manager, f.projectId, { title: '导出乱码', kind: 'bug' });
    const linked = await work.setDependencies(f.manager, issue.id, { version: issue.rowVersion, dependencies: [{ dependsOnIssueId: bug.id, kind: 'relates' }] });
    // Gates off: nothing stops the submission; checking it changes nothing.
    expect(await work.checkIssueTransition(f.employee, linked.id, { status: 'review' })).toMatchObject({ allowed: true, blockers: [] });
    await work.updateStage(f.manager, f.projectId, 'review', gates(true, false));
    await expect(work.transitionIssue(f.employee, linked.id, { version: linked.rowVersion, status: 'review' })).rejects.toMatchObject(blockedBy('CHILDREN_UNFINISHED'));
    // Who may not make the move is still refused as before, not listed as a condition.
    await expect(work.transitionIssue(f.manager, linked.id, { version: linked.rowVersion, status: 'review' })).rejects.toMatchObject({ code: 'INVALID_ISSUE_TRANSITION' });
    expect(await work.checkIssueTransition(f.manager, linked.id, { status: 'review' })).toMatchObject({
      allowed: false, refusal: { code: 'TRANSITION_REFUSED', message: '只有当前负责人或当前处理人可以提交验收' }, blockers: [{ code: 'CHILDREN_UNFINISHED' }],
    });

    await work.updateStage(f.manager, f.projectId, 'review', gates(true, true));
    const review = (await work.listStatuses(f.manager, f.projectId)).find(status => status.stage === 'review')!;
    await work.createStatusRule(f.manager, f.projectId, { trigger: 'pr_merged', toStatusId: review.id, requireAuthorAssignee: false });
    expect(await work.applyStatusRules(f.tenantId, linked.id, 'pr_merged', {}))
      .toBe(`${linked.key} 未按规则「PR 合并 → 待验收」推进：还有 1 个子项未结束；还有 1 个关联缺陷未结束`);
    expect(await work.getIssue(f.manager, linked.id)).toMatchObject({ status: 'active', rowVersion: linked.rowVersion });

    await work.transitionIssue(f.manager, child.id, { version: child.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } });
    await work.transitionIssue(f.manager, bug.id, { version: bug.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } });
    expect(await work.applyStatusRules(f.tenantId, linked.id, 'pr_merged', {})).toBe(`${linked.key} 已按规则「PR 合并 → 待验收」推进`);
  });
});
