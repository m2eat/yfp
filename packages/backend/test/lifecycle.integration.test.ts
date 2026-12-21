import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  closeRuntime, createRuntime, issues, memberships, moduleJobs, notificationDeliveries, notifications, people, projects, roleGrants, teams, tenants,
  type Runtime,
} from '@yfp/database';
import { and, eq } from 'drizzle-orm';
import {
  markdownResourceLink, transitionInputSchema, workScenarioDefaults,
  type Actor, type IssueBatchResult, type IssueCopyResult, type IssueNudgeResult, type IssueView, type IssueWatchView, type ThreadCommentView,
} from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import { NotificationPreferenceService } from '../src/notification-preferences.js';
import { projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

/** These tests exercise strict arrangement; new projects default to simple collaboration. */
const strictScenario = { ...workScenarioDefaults('strict'), version: 1 };

let runtime: Runtime;
let backend: BackendAssembly;
const fixtureTenants = new Set<string>();
const cleanupTables = [
  'command_activities', 'collaboration_audit_events', 'thread_comment_revisions', 'thread_subscriptions', 'thread_comments', 'threads',
  'notification_deliveries', 'notifications', 'notification_preferences', 'issue_feishu_mutes', 'issue_watchers', 'plan_changes', 'audit_events', 'issue_dependencies', 'issues', 'role_grants', 'memberships', 'projects', 'people', 'teams',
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
  await runtime.db.insert(people).values([{ id: manager.personId, tenantId, name: '项目管理员' }, { id: member.personId, tenantId, name: '执行成员' }]);
  await runtime.db.insert(projects).values({ scenario: strictScenario, id: projectId, tenantId, teamId, name: '生命周期项目' });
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

/** The Feishu deliveries queued for the person's notices of `kind`, with when their job may run. */
async function feishuFor(actor: Actor, kind: string) {
  return runtime.db.select({ eventKey: notificationDeliveries.eventKey, status: notificationDeliveries.status, availableAt: moduleJobs.availableAt })
    .from(notificationDeliveries)
    .innerJoin(notifications, eq(notifications.id, notificationDeliveries.notificationId))
    .leftJoin(moduleJobs, eq(moduleJobs.id, notificationDeliveries.jobId))
    .where(and(eq(notificationDeliveries.tenantId, actor.tenantId), eq(notificationDeliveries.targetPersonId, actor.personId), eq(notifications.kind, kind)));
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
    expect(frozen.frozen).toMatchObject({ reason: '等待客户确认', byId: f.manager.personId, byName: '项目管理员' });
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

describe('silencing on Feishu', () => {
  const mention = (actor: Actor, name: string) => markdownResourceLink({ owner: 'identity', type: 'person', contractVersion: 1, id: actor.personId }, name);

  it('keeps one work item off Feishu but for mentions, leaves the inbox and other items alone, and can be undone', async () => {
    const f = await fixture();
    const issue = await f.create('静音对象');
    const other = await f.create('照常通知');
    const resource = { owner: 'work', type: 'issue', id: issue.id, contractVersion: 1 };
    await work().setIssueWatch(f.member, issue.id, true);
    await work().setIssueWatch(f.member, other.id, true);
    const { result: muted, activity } = await commands().execute<IssueWatchView>(f.member, 'work.mute_issue_feishu', { issueId: issue.id }, agent());
    expect(muted).toMatchObject({ watching: true, feishuMuted: true });
    expect(await work().getIssueWatch(f.member, other.id)).toMatchObject({ feishuMuted: false });

    // Comments, replies and status changes on the silenced item stay in the inbox only.
    const { result: comment } = await commands().execute<{ id: string }>(f.manager, 'collaboration.publish_comment', { resource, content: { version: 2, markdown: '我先看看' } }, ui);
    await commands().execute(f.manager, 'collaboration.publish_comment', { resource, parentId: comment.id, content: { version: 2, markdown: '补充一下' } }, ui);
    await work().transitionIssue(f.manager, issue.id, { version: issue.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } });
    expect(await noticesFor(f.member, 'issue_watch_comment')).toHaveLength(2);
    expect(await noticesFor(f.member, 'issue_watch_status')).toHaveLength(1);
    expect(await feishuFor(f.member, 'issue_watch_comment')).toEqual([]);
    expect(await feishuFor(f.member, 'issue_watch_status')).toEqual([]);

    // Being mentioned still comes through, and the other item is not silenced.
    await commands().execute(f.manager, 'collaboration.publish_comment', { resource, content: { version: 2, markdown: `${mention(f.member, '执行成员')} 请拍板` } }, ui);
    expect(await feishuFor(f.member, 'mention')).toHaveLength(1);
    await commands().execute(f.manager, 'collaboration.publish_comment', { resource: { ...resource, id: other.id }, content: { version: 2, markdown: '这边正常' } }, ui);
    expect(await feishuFor(f.member, 'issue_watch_comment')).toHaveLength(1);

    await commands().undo(f.member, activity.id);
    expect(await work().getIssueWatch(f.member, issue.id)).toMatchObject({ feishuMuted: false });
    await commands().execute(f.manager, 'collaboration.publish_comment', { resource, content: { version: 2, markdown: '恢复了吗' } }, ui);
    expect(await feishuFor(f.member, 'issue_watch_comment')).toHaveLength(2);
  });
});

describe('merging on Feishu', () => {
  /** The person's Feishu deliveries about anything, oldest first, with when each may go out. */
  async function deliveriesFor(actor: Actor) {
    return runtime.db.select({ id: notificationDeliveries.id, status: notificationDeliveries.status, content: notificationDeliveries.content, count: notificationDeliveries.mergedCount, availableAt: moduleJobs.availableAt })
      .from(notificationDeliveries).leftJoin(moduleJobs, eq(moduleJobs.id, notificationDeliveries.jobId))
      .where(and(eq(notificationDeliveries.tenantId, actor.tenantId), eq(notificationDeliveries.targetPersonId, actor.personId)))
      .orderBy(notificationDeliveries.createdAt);
  }

  it('folds what goes on around a work item into one waiting push, and holds the next one to the end of the window', async () => {
    const f = await fixture();
    const issue = await f.create('合并推送');
    const other = await f.create('另一个');
    const resource = { owner: 'work', type: 'issue', id: issue.id, contractVersion: 1 };
    const say = (markdown: string, on = resource) => commands().execute(f.member, 'collaboration.publish_comment', { resource: on, content: { version: 2, markdown } }, ui);

    await say('第一条');
    await say('第二条');
    await work().transitionIssue(f.manager, issue.id, { version: issue.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } });
    await say('第三条');
    await say('别的工作项', { ...resource, id: other.id });
    // Every notice stays in the inbox; on Feishu one push carries those about the item, the other item has its own.
    expect(await noticesFor(f.manager, 'issue_watch_comment')).toHaveLength(4);
    const waiting = (await deliveriesFor(f.manager)).filter(row => row.status === 'queued');
    expect(waiting).toHaveLength(2);
    expect(waiting[0]).toMatchObject({ count: 3 });
    expect(waiting[0]!.content.split('\n')[0]).toBe('共 3 条新动态：');
    expect(waiting[0]!.content).toContain('第三条');
    expect(waiting[1]).toMatchObject({ count: 1 });
    expect(waiting[1]!.content).toContain('别的工作项');
    expect((await deliveriesFor(f.manager)).filter(row => row.status === 'cancelled')).toHaveLength(2);

    // Once it has gone out, the next push about the item waits out the window and gathers what comes meanwhile.
    const sentAt = new Date();
    await runtime.db.update(notificationDeliveries).set({ status: 'accepted', attemptedAt: sentAt.toISOString() }).where(eq(notificationDeliveries.id, waiting[0]!.id));
    await say('第四条');
    await say('第五条');
    const held = (await deliveriesFor(f.manager)).filter(row => row.status === 'queued' && row.id !== waiting[1]!.id);
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ count: 2 });
    expect(new Date(held[0]!.availableAt!).getTime()).toBeGreaterThanOrEqual(sentAt.getTime() + 10 * 60_000 - 1_000);
  });

  it('never merges a mention', async () => {
    const f = await fixture();
    const issue = await f.create('提及不合并');
    const resource = { owner: 'work', type: 'issue', id: issue.id, contractVersion: 1 };
    const mention = markdownResourceLink({ owner: 'identity', type: 'person', contractVersion: 1, id: f.manager.personId }, '项目管理员');
    await commands().execute(f.member, 'collaboration.publish_comment', { resource, content: { version: 2, markdown: '先说一句' } }, ui);
    await commands().execute(f.member, 'collaboration.publish_comment', { resource, content: { version: 2, markdown: `${mention} 请看` } }, ui);
    await commands().execute(f.member, 'collaboration.publish_comment', { resource, content: { version: 2, markdown: `${mention} 再看` } }, ui);
    expect(await feishuFor(f.manager, 'mention')).toHaveLength(2);
  });
});

describe('replying', () => {
  it('lets a reply be answered, in the same topic, telling whoever wrote it', async () => {
    const f = await fixture();
    const qa: Actor = { tenantId: f.tenantId, personId: randomUUID() };
    await runtime.db.insert(people).values({ id: qa.personId, tenantId: f.tenantId, name: '测试同学' });
    await runtime.db.insert(memberships).values({ tenantId: f.tenantId, projectId: f.projectId, personId: qa.personId, duties: ['tester'] });
    await runtime.db.insert(roleGrants).values(projectGrant(f.tenantId, qa.personId, f.projectId, 'member'));
    const issue = await f.create('回复的回复');
    const resource = { owner: 'work', type: 'issue', id: issue.id, contractVersion: 1 };
    const post = async (actor: Actor, markdown: string, parentId: string | null = null) => (await commands().execute<ThreadCommentView>(actor, 'collaboration.publish_comment', { resource, parentId, content: { version: 2, markdown } }, ui)).result;

    const topic = await post(f.member, '这个方案行吗');
    const first = await post(qa, '我觉得可以', topic.id);
    const second = await post(f.manager, '同意测试同学', first.id);
    const third = await post(qa, '那就这么定', second.id);
    expect(first).toMatchObject({ parentId: topic.id, replyToId: null });
    expect(second).toMatchObject({ parentId: topic.id, replyToId: first.id });
    expect(third).toMatchObject({ parentId: topic.id, replyToId: second.id });
    // The one answered hears of it as a reply, though not otherwise following the discussion.
    expect(await noticesFor(qa, 'thread_reply')).toHaveLength(1);
    expect(await noticesFor(f.manager, 'thread_reply')).toHaveLength(1);
    const replies = await backend.get('collaboration').getThreadReplies(f.member, resource, topic.id, {});
    expect(replies.replies.map(reply => reply.id)).toEqual([first.id, second.id, third.id]);
  });
});

describe('mentioning', () => {
  const mention = (actor: Actor, name: string) => markdownResourceLink({ owner: 'identity', type: 'person', contractVersion: 1, id: actor.personId }, name);

  it('tells people mentioned in the description, once, who then watch it; only project members can be mentioned', async () => {
    const f = await fixture();
    const outsider: Actor = { tenantId: f.tenantId, personId: randomUUID() };
    await runtime.db.insert(people).values({ id: outsider.personId, tenantId: f.tenantId, name: '外部人员' });
    const issue = await f.create('支付页白屏', { kind: 'bug', body: `请 ${mention(f.member, '执行成员')} 看下复现条件` });
    const [notice] = await noticesFor(f.member, 'mention');
    expect(notice?.message).toBe(`项目管理员 在 ${issue.key}「支付页白屏」的描述中提到了你：请 @执行成员 看下复现条件`);
    expect(await work().getIssueWatch(f.member, issue.id)).toMatchObject({ watching: true, reason: 'mentioned', choice: null });

    const edited = await work().updateIssue(f.manager, issue.id, { version: issue.rowVersion, body: `${issue.body}，附上日志` });
    expect(await noticesFor(f.member, 'mention')).toHaveLength(1);
    await expect(work().updateIssue(f.manager, issue.id, { version: edited.rowVersion, body: `${mention(outsider, '外部人员')} 也看看` }))
      .rejects.toMatchObject({ code: 'MENTION_TARGET_INVALID' });
  });

  it('tells people mentioned in a comment that they were, has them and the author watch, and respects an opt-out', async () => {
    const f = await fixture();
    const qa: Actor = { tenantId: f.tenantId, personId: randomUUID() };
    await runtime.db.insert(people).values({ id: qa.personId, tenantId: f.tenantId, name: '测试同学' });
    await runtime.db.insert(memberships).values({ tenantId: f.tenantId, projectId: f.projectId, personId: qa.personId, duties: ['tester'] });
    await runtime.db.insert(roleGrants).values(projectGrant(f.tenantId, qa.personId, f.projectId, 'member'));
    const issue = await f.create('导出账单缺列');
    const resource = { owner: 'work', type: 'issue', id: issue.id, contractVersion: 1 };

    const { result: comment } = await commands().execute<{ id: string; revision: number }>(f.member, 'collaboration.publish_comment', {
      resource, content: { version: 2, markdown: `${mention(qa, '测试同学')} 帮忙确认下是否必现` },
    }, ui);
    expect((await noticesFor(qa, 'mention')).map(row => row.message)).toEqual(['执行成员 在「导出账单缺列」的讨论中提到了你：@测试同学 帮忙确认下是否必现']);
    expect(await noticesFor(qa, 'thread_comment')).toEqual([]);
    expect(await work().getIssueWatch(qa, issue.id)).toMatchObject({ watching: true, reason: 'mentioned' });
    expect(await work().getIssueWatch(f.member, issue.id)).toMatchObject({ watching: true, reason: 'commented' });

    // Everyone who took part hears of the next comment.
    await commands().execute(f.manager, 'collaboration.publish_comment', { resource, content: { version: 2, markdown: '已确认，必现' } }, ui);
    expect(await noticesFor(qa, 'issue_watch_comment')).toHaveLength(1);
    expect(await noticesFor(f.member, 'issue_watch_comment')).toHaveLength(1);

    // Mentioned again after opting out: told of the mention, but still not watching.
    await work().setIssueWatch(qa, issue.id, false);
    const edited = await backend.get('collaboration').updateComment(f.member, comment.id, {
      expectedRevision: comment.revision, content: { version: 2, markdown: `${mention(qa, '测试同学')} 帮忙确认下是否必现，${mention(f.manager, '项目管理员')}` },
    });
    expect(edited.revision).toBe(comment.revision + 1);
    expect(await noticesFor(f.manager, 'mention')).toHaveLength(1);
    expect(await noticesFor(qa, 'mention')).toHaveLength(1);
    expect(await work().getIssueWatch(qa, issue.id)).toMatchObject({ watching: false, choice: false, reason: null });
  });
});

describe('watching by role', () => {
  /** HH:MM in Shanghai, `offset` minutes from now. */
  const shanghai = (offset: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(new Date(Date.now() + offset * 60_000));

  it('has everyone holding a role watch, in the inbox and on Feishu, once per change, until replaced or opted out', async () => {
    const f = await fixture();
    const person = async (name: string, duties: Array<'reviewer' | 'tester' | 'acceptor' | 'releaser'>): Promise<Actor> => {
      const actor = { tenantId: f.tenantId, personId: randomUUID() };
      await runtime.db.insert(people).values({ id: actor.personId, tenantId: f.tenantId, name });
      await runtime.db.insert(memberships).values({ tenantId: f.tenantId, projectId: f.projectId, personId: actor.personId, duties });
      await runtime.db.insert(roleGrants).values(projectGrant(f.tenantId, actor.personId, f.projectId, 'member'));
      return actor;
    };
    const reviewer = await person('评审人', ['reviewer']), tester = await person('测试人', ['tester']);
    const acceptor = await person('验收人', ['acceptor']), releaser = await person('发布人', ['releaser']);
    const newReviewer = await person('新评审人', ['reviewer']);
    const roles = [reviewer, tester, acceptor, releaser];
    // The releaser's quiet hours are now: their Feishu copy waits until the window ends; the inbox does not.
    await new NotificationPreferenceService(runtime).update(releaser, {
      version: 0, feishuEnabled: true, quietHours: { start: shanghai(-60), end: shanghai(60) }, mutedKinds: [],
    });

    const issue = await f.create('多角色工作项', {
      reviewerId: reviewer.personId, testerId: tester.personId, acceptorId: acceptor.personId, releaserId: releaser.personId,
    });
    expect(await work().getIssueWatch(reviewer, issue.id)).toEqual({ issueId: issue.id, watching: true, implicit: ['reviewer'], choice: null, reason: null, watcherCount: 5, feishuMuted: false });
    expect(await work().getIssueWatch(acceptor, issue.id)).toMatchObject({ watching: true, implicit: ['acceptor'] });
    expect(await work().getIssueWatch(f.member, issue.id)).toMatchObject({ watching: false, implicit: [], choice: null });

    // A status change reaches every role holder in the inbox and as one queued Feishu message each.
    const planned = (await work().getWorkflow(f.manager, f.projectId)).statuses.find(status => status.stage === 'planned')!;
    await runtime.db.update(issues).set({ assigneeId: f.member.personId, assignmentStatus: 'accepted', status: 'planned', statusId: planned.id }).where(eq(issues.id, issue.id));
    const started = await work().transitionIssue(f.member, issue.id, { version: issue.rowVersion, status: 'active' });
    for (const actor of roles) {
      expect(await noticesFor(actor, 'issue_watch_status')).toHaveLength(1);
      expect(await feishuFor(actor, 'issue_watch_status')).toEqual([expect.objectContaining({ eventKey: `issue:${issue.id}:watch-status:${started.rowVersion}`, status: 'queued' })]);
    }
    const [quiet] = await feishuFor(releaser, 'issue_watch_status');
    expect(new Date(quiet!.availableAt!).getTime()).toBeGreaterThan(Date.now() + 30 * 60_000);
    expect(new Date((await feishuFor(tester, 'issue_watch_status'))[0]!.availableAt!).getTime()).toBeLessThanOrEqual(Date.now());
    // The creator hears of it too; the assignee who made the change does not.
    expect(await noticesFor(f.manager, 'issue_watch_status')).toHaveLength(1);
    expect(await noticesFor(f.member, 'issue_watch_status')).toEqual([]);

    // So does a comment.
    const resource = { owner: 'work', type: 'issue', id: issue.id, contractVersion: 1 };
    await commands().execute(f.manager, 'collaboration.publish_comment', { resource, content: { version: 2, markdown: '大家看一下' } }, ui);
    for (const actor of roles) {
      expect(await noticesFor(actor, 'issue_watch_comment')).toHaveLength(1);
      expect(await feishuFor(actor, 'issue_watch_comment')).toHaveLength(1);
    }

    // Submitting for review tells the reviewer and the acceptor as such, not a second time as watchers.
    const review = await work().transitionIssue(f.member, issue.id, { version: started.rowVersion, status: 'review' });
    for (const actor of [reviewer, acceptor]) {
      expect(await noticesFor(actor, 'issue_review_pending')).toHaveLength(1);
      expect((await noticesFor(actor, 'issue_watch_status')).filter(row => row.eventKey.endsWith(`:${review.rowVersion}`))).toEqual([]);
      expect((await feishuFor(actor, 'issue_watch_status')).filter(row => row.eventKey.endsWith(`:${review.rowVersion}`))).toEqual([]);
    }
    expect((await noticesFor(tester, 'issue_watch_status')).filter(row => row.eventKey.endsWith(`:${review.rowVersion}`))).toHaveLength(1);
    // The member who submitted is the assignee: as the actor they are not told of their own change.
    expect((await noticesFor(f.member, 'issue_watch_status')).filter(row => row.eventKey.endsWith(`:${review.rowVersion}`))).toEqual([]);

    // A new reviewer watches from now on; the one replaced stops, unless they chose to watch.
    const swapped = await work().updateIssue(f.manager, issue.id, { version: review.rowVersion, reviewerId: newReviewer.personId });
    expect(await work().getIssueWatch(reviewer, issue.id)).toMatchObject({ watching: false, implicit: [] });
    expect(await work().getIssueWatch(newReviewer, issue.id)).toMatchObject({ watching: true, implicit: ['reviewer'] });
    // The tester opts out, and the acceptor opts out and back in.
    await commands().execute(tester, 'work.unwatch_issue', { issueId: issue.id }, ui);
    expect(await work().getIssueWatch(tester, issue.id)).toMatchObject({ watching: false, implicit: ['tester'], choice: false });
    await work().setIssueWatch(acceptor, issue.id, false);
    // In review the acceptor also handles the item.
    expect((await work().setIssueWatch(acceptor, issue.id, true)).view).toMatchObject({ watching: true, implicit: ['acceptor', 'handler'], choice: null });

    const returned = await work().returnIssue(f.manager, issue.id, { version: swapped.rowVersion, reason: '补充测试' });
    const latest = (actor: Actor) => noticesFor(actor, 'issue_watch_status').then(rows => rows.filter(row => row.eventKey.endsWith(`:${returned.rowVersion}`)));
    expect(await latest(newReviewer)).toHaveLength(1);
    expect(await latest(acceptor)).toHaveLength(1);
    expect(await latest(reviewer)).toEqual([]);
    expect(await latest(tester)).toEqual([]);
    // The assignee hears that the work came back once, as such.
    expect(await noticesFor(f.member, 'issue_returned')).toHaveLength(1);
    expect(await latest(f.member)).toEqual([]);

    // Someone without a role who chooses to watch does so by choice.
    await work().setIssueWatch(reviewer, issue.id, true);
    expect(await work().getIssueWatch(reviewer, issue.id)).toMatchObject({ watching: true, implicit: [], choice: true });
    await commands().execute(f.manager, 'collaboration.publish_comment', { resource, content: { version: 2, markdown: '再看看' } }, ui);
    expect(await noticesFor(reviewer, 'issue_watch_comment')).toHaveLength(2);
    expect(await noticesFor(tester, 'issue_watch_comment')).toHaveLength(1);
    expect(await feishuFor(tester, 'issue_watch_comment')).toHaveLength(1);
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
    expect(notice?.message).toBe(`项目管理员 催你处理 ${issue.key} 催办对象：今天能给个进展吗`);

    await expect(commands().execute(f.manager, 'work.nudge_handler', { issueId: issue.id, nudge: {} }, ui))
      .rejects.toMatchObject({ code: 'ISSUE_NUDGE_TOO_SOON', details: { nextAllowedAt: result.nextAllowedAt } });
    expect(await work().nudgeStatus(f.manager, issue.id)).toMatchObject({ nextAllowedAt: result.nextAllowedAt });
    expect(await noticesFor(f.member, 'issue_nudge')).toHaveLength(1);
    await runtime.pool.query("update issue_nudges set created_at = now() - interval '25 hours' where tenant_id=$1", [f.tenantId]);
    await expect(commands().execute(f.manager, 'work.nudge_handler', { issueId: issue.id, nudge: {} }, ui)).resolves.toBeTruthy();
  });
});
