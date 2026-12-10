import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeRuntime, createRuntime, memberships, notifications, people, projects, roleGrants, teams, tenants, type Runtime } from '@yfp/database';
import { and, eq } from 'drizzle-orm';
import {
  transitionInputSchema, workScenarioDefaults,
  type Actor, type IssueBatchResult, type IssueCopyResult, type IssueNudgeResult, type IssueView, type IssueWatchView,
} from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import { projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

let runtime: Runtime;
let backend: BackendAssembly;
const fixtureTenants = new Set<string>();
const cleanupTables = [
  'command_activities', 'collaboration_audit_events', 'thread_comment_revisions', 'thread_subscriptions', 'thread_comments', 'threads',
  'notification_deliveries', 'notifications', 'plan_changes', 'audit_events', 'issue_dependencies', 'issues', 'role_grants', 'memberships', 'projects', 'people', 'teams',
];

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') throw new Error('Use isolated /yfp_test');
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  backend = createBackend(runtime);
}, 30_000);
afterEach(async () => {
  for (const tenantId of fixtureTenants) {
    await clearTestModuleState(runtime.db, tenantId);
    for (const table of cleanupTables) await runtime.pool.query(`delete from ${table} where tenant_id=$1`, [tenantId]);
    await runtime.pool.query('delete from tenants where id=$1', [tenantId]);
  }
  fixtureTenants.clear();
});
afterAll(async () => { if (runtime) await closeRuntime(runtime); });

const ui = { kind: 'ui' as const };
const agent = () => ({ kind: 'agent' as const, run: { id: randomUUID(), token: randomUUID() } });
const commands = () => backend.get('commands');
const work = () => backend.get('work');

/** A project with a manager and a member, both able to do the work. */
async function fixture() {
  const tenantId = randomUUID(), teamId = randomUUID(), projectId = randomUUID();
  const manager: Actor = { tenantId, personId: randomUUID() };
  const member: Actor = { tenantId, personId: randomUUID() };
  fixtureTenants.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '生命周期测试', feishuTenantKey: `lifecycle_${tenantId}`, timezone: 'Asia/Shanghai' });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '生命周期团队' });
  await runtime.db.insert(people).values([{ id: manager.personId, tenantId, name: '项目负责人' }, { id: member.personId, tenantId, name: '执行成员' }]);
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '生命周期项目' });
  await runtime.db.insert(memberships).values([
    { tenantId, projectId, personId: manager.personId, duties: ['executor', 'reviewer', 'acceptor'] },
    { tenantId, projectId, personId: member.personId, duties: ['executor'] },
  ]);
  await runtime.db.insert(roleGrants).values([projectGrant(tenantId, manager.personId, projectId, 'manager'), projectGrant(tenantId, member.personId, projectId, 'member')]);
  const create = async (title: string, extra: Record<string, unknown> = {}, actor: Actor = manager) => (await commands().execute<IssueView>(actor, 'work.create_issue', {
    projectId, issue: { title, ...extra },
  }, ui)).result;
  return { tenantId, projectId, manager, member, create };
}

async function noticesFor(actor: Actor, kind: string) {
  return runtime.db.select().from(notifications).where(and(eq(notifications.tenantId, actor.tenantId), eq(notifications.personId, actor.personId), eq(notifications.kind, kind)));
}

describe('termination', () => {
  it('needs a reason, records it in the status history, leaves throughput alone, shows in the termination pool and can be restored', async () => {
    const f = await fixture();
    const issue = await f.create('不再需要的需求');
    expect(transitionInputSchema.safeParse({ version: 1, status: 'cancelled' }).success).toBe(false);
    expect(transitionInputSchema.safeParse({ version: 1, status: 'cancelled', cancellation: { reason: 'other' } }).success).toBe(false);
    expect(transitionInputSchema.safeParse({ version: 1, status: 'active', cancellation: { reason: 'wont_do' } }).success).toBe(false);

    const { result: cancelled, activity } = await commands().execute<IssueView>(f.manager, 'work.transition_issue', {
      issueId: issue.id, transition: { version: issue.rowVersion, status: 'cancelled', cancellation: { reason: 'duplicate', note: '与 PAY-1 重复' } },
    }, ui);
    expect(activity.summary).toContain('原因：重复，与 PAY-1 重复');
    expect(cancelled).toMatchObject({ status: 'cancelled', cancellation: { reason: 'duplicate', note: '与 PAY-1 重复' } });
    expect((await work().listStatusChanges(f.manager, issue.id)).at(-1)).toMatchObject({ toStage: 'cancelled', cancelReason: 'duplicate', note: '与 PAY-1 重复' });

    const metrics = await work().flowMetrics(f.manager, f.projectId, { weeks: 2 });
    expect(metrics.throughput.reduce((sum, week) => sum + week.done, 0)).toBe(0);
    expect(metrics.cycle.count).toBe(0);
    const pool = await backend.get('views').run(f.manager, { viewId: 'preset:terminated', projectIds: [f.projectId] });
    expect(pool.items.map(item => item.id)).toEqual([issue.id]);
    expect((await backend.get('views').run(f.manager, { viewId: 'preset:open', projectIds: [f.projectId] })).items).toEqual([]);

    await expect(commands().execute(f.member, 'work.reopen_issue', { issueId: issue.id, reopen: { version: cancelled.rowVersion, reason: '还要做' } }, ui))
      .rejects.toMatchObject({ code: 'MANAGER_ROLE_REQUIRED' });
    const { result: restored, activity: restoring } = await commands().execute<IssueView>(f.manager, 'work.reopen_issue', {
      issueId: issue.id, reopen: { version: cancelled.rowVersion, reason: '客户又提了' },
    }, ui);
    expect(restored).toMatchObject({ status: 'backlog', statusName: '待规划', cancellation: null });
    expect(restoring.summary).toBe('恢复工作项「不再需要的需求」到「待规划」：客户又提了');
    expect((await work().listStatusChanges(f.manager, issue.id)).at(-1)).toMatchObject({ fromStage: 'cancelled', toStage: 'backlog', note: '客户又提了', cancelReason: null });
    const history = await work().getIssueActivity(f.manager, issue.id);
    expect(history.commands.map(command => command.command)).toEqual(['work.reopen_issue', 'work.transition_issue', 'work.create_issue']);
  });

  it('is confirmed first when the Agent asks, and children terminated with their parent say so', async () => {
    const f = await fixture();
    const parent = await f.create('父项');
    const child = await f.create('子项', { parentId: parent.id });
    const input = { issueId: parent.id, transition: { version: parent.rowVersion, status: 'cancelled', cancellation: { reason: 'superseded' }, cascadeChildren: true } };
    await expect(commands().execute(f.manager, 'work.transition_issue', input, agent())).rejects.toMatchObject({ code: 'COMMAND_CONFIRMATION_REQUIRED' });
    const pending = await commands().prepare(f.manager, 'work.transition_issue', input, agent());
    expect(pending).toMatchObject({ status: 'pending', summary: '终止工作项「父项」（原因：被替代），并终止其未结束的子项' });
    expect(await work().getIssue(f.manager, parent.id)).toMatchObject({ status: 'backlog' });
    // Other moves stay direct for the Agent.
    await expect(commands().prepare(f.manager, 'work.transition_issue', { issueId: parent.id, transition: { version: parent.rowVersion, status: 'active' } }, agent()))
      .rejects.toMatchObject({ code: 'COMMAND_NOT_CONFIRMABLE' });

    await commands().confirm(f.manager, pending.id);
    expect(await work().getIssue(f.manager, parent.id)).toMatchObject({ status: 'cancelled', cancellation: { reason: 'superseded' } });
    expect(await work().getIssue(f.manager, child.id)).toMatchObject({
      status: 'cancelled', cancellation: { reason: 'other', note: `随父项 ${parent.key} 一并终止（父项原因：被替代）` },
    });
  });
});

describe('freezing', () => {
  it('lets only managers freeze, refuses every write but comments while frozen, and unfreezes', async () => {
    const f = await fixture();
    const issue = await f.create('冻结对象');
    const other = await f.create('另一项');
    await expect(commands().execute(f.member, 'work.freeze_issue', { issueId: issue.id, freeze: { version: issue.rowVersion, reason: '等待客户确认' } }, ui))
      .rejects.toMatchObject({ code: 'MANAGER_ROLE_REQUIRED' });
    const { result: frozen, activity } = await commands().execute<IssueView>(f.manager, 'work.freeze_issue', {
      issueId: issue.id, freeze: { version: issue.rowVersion, reason: '等待客户确认' },
    }, ui);
    expect(activity.summary).toBe('冻结工作项「冻结对象」：等待客户确认');
    expect(frozen.frozen).toMatchObject({ reason: '等待客户确认', byId: f.manager.personId, byName: '项目负责人' });
    const v = frozen.rowVersion;

    const refused = { code: 'ISSUE_FROZEN' };
    await expect(commands().execute(f.manager, 'work.update_issue', { issueId: issue.id, changes: { version: v, title: '改名' } }, ui)).rejects.toMatchObject(refused);
    await expect(work().transitionIssue(f.manager, issue.id, { version: v, status: 'cancelled', cancellation: { reason: 'wont_do' } })).rejects.toMatchObject(refused);
    await expect(work().setDependencies(f.manager, issue.id, { version: v, dependencies: [{ dependsOnIssueId: other.id, kind: 'blocks' }] })).rejects.toMatchObject(refused);
    await expect(work().setParent(f.manager, other.id, { version: other.rowVersion, parentId: issue.id })).rejects.toMatchObject(refused);
    await expect(f.create('冻结项下的新子项', { parentId: issue.id })).rejects.toMatchObject(refused);
    await expect(work().setParent(f.manager, issue.id, { version: v, parentId: other.id })).rejects.toMatchObject(refused);
    const batch = await commands().execute<IssueBatchResult>(f.manager, 'work.batch_update_issues', {
      items: [{ issueId: issue.id, version: v, changes: { priority: 'high' } }, { issueId: other.id, version: other.rowVersion, changes: { priority: 'high' } }],
    }, ui);
    expect(batch.result).toMatchObject({ succeeded: 1, failed: 1, items: [{ ok: false, error: { code: 'ISSUE_FROZEN' } }, { ok: true }] });
    await expect(commands().execute(f.manager, 'work.freeze_issue', { issueId: issue.id, freeze: { version: v, reason: '再冻一次' } }, ui))
      .rejects.toMatchObject({ code: 'ISSUE_ALREADY_FROZEN' });
    const offered = await work().listTransitions(f.manager, issue.id);
    expect(offered.options.length).toBeGreaterThan(0);
    expect(offered.options.every(option => !option.available && option.reason === `工作项 ${issue.key} 已冻结，解冻前只能评论`)).toBe(true);
    expect((await work().checkIssueTransition(f.manager, issue.id, { status: 'cancelled' })).refusal).toMatchObject({ code: 'ISSUE_FROZEN' });

    // Comments, watching and copying still work.
    const resource = { owner: 'work', type: 'issue', id: issue.id, contractVersion: 1 };
    await commands().execute(f.member, 'collaboration.publish_comment', { resource, content: { version: 2, markdown: '客户什么时候回复？' } }, ui);
    await commands().execute(f.member, 'work.watch_issue', { issueId: issue.id }, ui);

    const { result: unfrozen } = await commands().execute<IssueView>(f.manager, 'work.unfreeze_issue', { issueId: issue.id, unfreeze: { version: v } }, ui);
    expect(unfrozen.frozen).toBeNull();
    await expect(commands().execute(f.manager, 'work.update_issue', { issueId: issue.id, changes: { version: unfrozen.rowVersion, title: '改名' } }, ui))
      .resolves.toMatchObject({ result: { title: '改名' } });
    const history = await work().getIssueActivity(f.manager, issue.id);
    expect(history.commands.map(command => command.command)).toEqual(expect.arrayContaining(['work.freeze_issue', 'work.unfreeze_issue', 'work.watch_issue']));
  });

  it('waits for confirmation when the Agent freezes, and an Agent unfreeze can be undone', async () => {
    const f = await fixture();
    const issue = await f.create('Agent 冻结');
    const input = { issueId: issue.id, freeze: { version: issue.rowVersion, reason: '方向待定' } };
    await expect(commands().execute(f.manager, 'work.freeze_issue', input, agent())).rejects.toMatchObject({ code: 'COMMAND_CONFIRMATION_REQUIRED' });
    const pending = await commands().prepare(f.manager, 'work.freeze_issue', input, agent());
    expect(pending.summary).toBe('冻结工作项「Agent 冻结」：方向待定');
    const { result: frozen } = await commands().confirm<IssueView>(f.manager, pending.id);
    expect(frozen.frozen?.reason).toBe('方向待定');

    const { activity } = await commands().execute(f.manager, 'work.unfreeze_issue', { issueId: issue.id, unfreeze: { version: frozen.rowVersion } }, agent());
    expect(activity.undoable).toBe(true);
    await commands().undo(f.manager, activity.id);
    expect((await work().getIssue(f.manager, issue.id)).frozen).toMatchObject({ reason: '方向待定' });
  });
});

describe('copying', () => {
  it('copies the fields and the children level by level, not people or dates, and undoing terminates the copy', async () => {
    const f = await fixture();
    const source = await f.create('支付对账', {
      body: '每日对账', acceptance: '差异为零', priority: 'high', kind: 'bug', severity: 'critical', labels: ['财务'], targetDate: '2026-12-31',
      reviewerId: f.manager.personId,
    });
    const child = await f.create('对账接口', { parentId: source.id });
    const grandchild = await f.create('接口签名', { parentId: child.id });
    const dropped = await f.create('已放弃的子项', { parentId: source.id });
    await work().transitionIssue(f.manager, dropped.id, { version: dropped.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } });

    const { result, activity } = await commands().execute<IssueCopyResult & { issue: IssueView }>(f.member, 'work.copy_issue', {
      issueId: source.id, copy: { includeChildren: true },
    }, agent());
    expect(result).toMatchObject({ sourceId: source.id, title: '支付对账（副本）', childCount: 2 });
    expect(result.issue).toMatchObject({
      title: '支付对账（副本）', body: '每日对账', acceptance: '差异为零', priority: 'high', kind: 'bug', severity: 'critical', labels: ['财务'],
      targetDate: null, reviewerId: null, ownerId: f.member.personId, status: 'triage', parentId: null,
    });
    expect(activity.summary).toBe(`从 ${source.key}「支付对账」复制出 ${result.key}「支付对账（副本）」，连同 2 个子项`);
    const [childCopy] = await work().listChildren(f.member, result.issueId);
    expect(childCopy).toMatchObject({ title: '对账接口', parentId: result.issueId });
    expect(await work().listChildren(f.member, childCopy!.id)).toEqual([expect.objectContaining({ title: '接口签名', parentId: childCopy!.id })]);
    expect(grandchild.parentId).toBe(child.id);
    expect(await work().listChildren(f.member, source.id)).toHaveLength(2);

    await commands().undo(f.member, activity.id);
    expect(await work().getIssue(f.member, result.issueId)).toMatchObject({ status: 'cancelled', cancellation: { reason: 'other', note: '撤销复制' } });
    expect(await work().getIssue(f.member, childCopy!.id)).toMatchObject({ status: 'cancelled' });
  });
});

describe('watching', () => {
  it('tells watchers, and the creator without asking, of status changes and comments until they stop watching', async () => {
    const f = await fixture();
    const issue = await f.create('关注对象');
    const { result: watched } = await commands().execute<IssueWatchView>(f.member, 'work.watch_issue', { issueId: issue.id }, ui);
    expect(watched).toMatchObject({ watching: true, implicit: [], watcherCount: 2 });
    expect(await work().getIssueWatch(f.manager, issue.id)).toMatchObject({ watching: true, implicit: ['creator'] });

    const moved = await work().transitionIssue(f.manager, issue.id, { version: issue.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } });
    const [notice] = await noticesFor(f.member, 'issue_watch_status');
    expect(notice?.message).toContain('从「待规划」变为「已取消」，原因：不做');
    expect(await noticesFor(f.manager, 'issue_watch_status')).toEqual([]);

    const resource = { owner: 'work', type: 'issue', id: issue.id, contractVersion: 1 };
    await commands().execute(f.manager, 'collaboration.publish_comment', { resource, content: { version: 2, markdown: '先放一放' } }, ui);
    expect(await noticesFor(f.member, 'issue_watch_comment')).toHaveLength(1);

    const { activity } = await commands().execute(f.member, 'work.unwatch_issue', { issueId: issue.id }, agent());
    await work().reopenIssue(f.manager, issue.id, { version: moved.rowVersion, reason: '再看看' });
    expect(await noticesFor(f.member, 'issue_watch_status')).toHaveLength(1);
    await commands().undo(f.member, activity.id);
    expect(await work().getIssueWatch(f.member, issue.id)).toMatchObject({ watching: true });

    // A member's own item: they hear of it as its creator, unless they opt out.
    const own = await f.create('成员自己的', {}, f.member);
    await work().transitionIssue(f.manager, own.id, { version: own.rowVersion, status: 'backlog' });
    expect((await noticesFor(f.member, 'issue_watch_status')).map(row => row.message).join()).toContain('成员自己的');
    await work().setIssueWatch(f.member, own.id, false);
    expect(await work().getIssueWatch(f.member, own.id)).toMatchObject({ watching: false, implicit: ['creator'] });
  });
});

describe('nudging', () => {
  it('tells the current handler once in 24 hours per person and item', async () => {
    const f = await fixture();
    const scenario = await work().updateScenario(f.manager, f.projectId, { expectedVersion: 1, settings: workScenarioDefaults('simple'), reason: '日常协作' });
    const issue = await f.create('催办对象', { scenarioVersion: scenario.version });
    await expect(commands().execute(f.manager, 'work.nudge_handler', { issueId: issue.id, nudge: {} }, ui)).rejects.toMatchObject({ code: 'ISSUE_NO_HANDLER' });
    await commands().execute(f.manager, 'work.assign_simple_issue', { issueId: issue.id, assignment: { version: issue.rowVersion, personId: f.member.personId, reason: '熟悉' } }, ui);
    await expect(commands().execute(f.member, 'work.nudge_handler', { issueId: issue.id, nudge: {} }, ui)).rejects.toMatchObject({ code: 'ISSUE_NUDGE_SELF' });

    const { result, activity } = await commands().execute<IssueNudgeResult>(f.manager, 'work.nudge_handler', { issueId: issue.id, nudge: { message: '今天能给个进展吗' } }, agent());
    expect(result).toMatchObject({ recipientId: f.member.personId, recipientName: '执行成员' });
    expect(activity).toMatchObject({ summary: '催办 执行成员 处理「催办对象」：今天能给个进展吗', undoable: false });
    const [notice] = await noticesFor(f.member, 'issue_nudge');
    expect(notice?.message).toBe(`项目负责人 催你处理 ${issue.key} 催办对象：今天能给个进展吗`);

    await expect(commands().execute(f.manager, 'work.nudge_handler', { issueId: issue.id, nudge: {} }, ui))
      .rejects.toMatchObject({ code: 'ISSUE_NUDGE_TOO_SOON', details: { nextAllowedAt: result.nextAllowedAt } });
    expect(await work().nudgeStatus(f.manager, issue.id)).toMatchObject({ nextAllowedAt: result.nextAllowedAt });
    expect(await noticesFor(f.member, 'issue_nudge')).toHaveLength(1);
    await runtime.pool.query("update issue_nudges set created_at = now() - interval '25 hours' where tenant_id=$1", [f.tenantId]);
    await expect(commands().execute(f.manager, 'work.nudge_handler', { issueId: issue.id, nudge: {} }, ui)).resolves.toBeTruthy();
  });
});
