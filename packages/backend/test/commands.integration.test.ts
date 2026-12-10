import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeRuntime, createRuntime, domainEvents, memberships, people, projects, roleGrants, teams, tenants, type Runtime } from '@yfp/database';
import { and, eq, sql } from 'drizzle-orm';
import { workScenarioDefaults, type Actor, type IssueView, type ThreadCommentView } from '@yfp/contracts';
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

async function fixture(): Promise<{ projectId: string; manager: Actor }> {
  const tenantId = randomUUID(), teamId = randomUUID(), projectId = randomUUID();
  const manager = { tenantId, personId: randomUUID() };
  fixtureTenants.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '命令测试', feishuTenantKey: `commands_${tenantId}`, timezone: 'Asia/Shanghai' });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '命令团队' });
  await runtime.db.insert(people).values({ id: manager.personId, tenantId, name: '项目负责人' });
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '命令项目' });
  await runtime.db.insert(memberships).values({ tenantId, projectId, personId: manager.personId, duties: ['executor', 'reviewer', 'acceptor'] });
  await runtime.db.insert(roleGrants).values(projectGrant(tenantId, manager.personId, projectId, 'manager'));
  return { projectId, manager };
}

/** A simple-workflow project with an eligible member, as used by direct assignment. */
async function simpleFixture() {
  const base = await fixture();
  const member = { tenantId: base.manager.tenantId, personId: randomUUID() };
  await runtime.db.insert(people).values({ id: member.personId, tenantId: member.tenantId, name: '执行成员' });
  await runtime.db.insert(memberships).values({ tenantId: member.tenantId, projectId: base.projectId, personId: member.personId, duties: ['executor'] });
  await runtime.db.insert(roleGrants).values(projectGrant(member.tenantId, member.personId, base.projectId, 'member'));
  const scenario = await work().updateScenario(base.manager, base.projectId, {
    expectedVersion: 1, settings: workScenarioDefaults('simple'), reason: '日常协作不需要工时安排',
  });
  const create = async (title: string) => (await commands().execute<IssueView>(base.manager, 'work.create_issue', {
    projectId: base.projectId, issue: { title, scenarioVersion: scenario.version },
  }, { kind: 'ui' })).result;
  return { ...base, member, create };
}

const agent = () => ({ kind: 'agent' as const, run: { id: randomUUID(), token: randomUUID() } });
const commands = () => backend.get('commands');
const work = () => backend.get('work');

function createIssue(actor: Actor, projectId: string, title: string, via: Parameters<ReturnType<typeof commands>['execute']>[3] = agent()) {
  return commands().execute<IssueView>(actor, 'work.create_issue', { projectId, issue: { title } }, via);
}

describe('command bus', () => {
  it('records an agent create as undoable and undoes it by cancelling the issue once', async () => {
    const { projectId, manager } = await fixture();
    const { result: issue, activity } = await createIssue(manager, projectId, 'Agent 创建的任务');
    expect(activity).toMatchObject({ command: 'work.create_issue', via: 'agent', undoable: true, summary: '创建工作项「Agent 创建的任务」' });
    expect(activity.subject).toMatchObject({ owner: 'work', type: 'issue', id: issue.id });
    const [event] = await runtime.db.select().from(domainEvents).where(and(eq(domainEvents.type, 'work.create_issue'), sql`${domainEvents.subject}->>'id' = ${issue.id}`));
    expect(event).toMatchObject({ via: 'agent', actorId: manager.personId, payload: { activityId: activity.id } });

    const undone = await commands().undo(manager, activity.id);
    expect(undone).toMatchObject({ id: activity.id, undoable: false, undoneAt: expect.any(String) });
    expect(await work().getIssue(manager, issue.id)).toMatchObject({ status: 'cancelled' });
    await expect(commands().undo(manager, activity.id)).rejects.toMatchObject({ code: 'COMMAND_ALREADY_UNDONE' });
  });

  it('restores only the changed fields and refuses a stale undo after a later edit', async () => {
    const { projectId, manager } = await fixture();
    const { result: created } = await createIssue(manager, projectId, '原标题', { kind: 'ui' });
    const { result: updated, activity } = await commands().execute<IssueView>(manager, 'work.update_issue', {
      issueId: created.id, changes: { version: created.rowVersion, title: '新标题', priority: 'high' },
    }, agent());
    expect(activity.summary).toBe('修改工作项「新标题」的 title、priority');

    await commands().undo(manager, activity.id);
    expect(await work().getIssue(manager, created.id)).toMatchObject({ title: '原标题', priority: 'medium' });

    const { result: again, activity: second } = await commands().execute<IssueView>(manager, 'work.update_issue', {
      issueId: updated.id, changes: { version: updated.rowVersion + 1, body: 'Agent 写入' },
    }, agent());
    await work().updateIssue(manager, again.id, { version: again.rowVersion, body: '人工随后修改' });
    await expect(commands().undo(manager, second.id)).rejects.toMatchObject({ code: 'COMMAND_UNDO_STALE' });
    expect(await work().getIssue(manager, created.id)).toMatchObject({ body: '人工随后修改' });
  });

  it('records a reorder as an activity but never as a domain event, and undoes it while the place is unchanged', async () => {
    const { projectId, manager } = await fixture();
    const { result: first } = await createIssue(manager, projectId, '第一项', { kind: 'ui' });
    const { result: second } = await createIssue(manager, projectId, '第二项', { kind: 'ui' });
    const titles = async () => (await work().queryIssues(manager, projectId, { sort: 'manual' })).items.map(item => item.title);
    expect(await titles()).toEqual(['第二项', '第一项']);
    const { activity } = await commands().execute<IssueView>(manager, 'work.reorder_issue', { issueId: first.id, place: { nextId: second.id } }, agent());
    expect(activity).toMatchObject({ command: 'work.reorder_issue', undoable: true, summary: '调整工作项「第一项」的顺序' });
    expect(await titles()).toEqual(['第一项', '第二项']);
    expect(await runtime.db.select().from(domainEvents).where(eq(domainEvents.type, 'work.reorder_issue'))).toEqual([]);
    await commands().undo(manager, activity.id);
    expect(await titles()).toEqual(['第二项', '第一项']);

    const { activity: again } = await commands().execute<IssueView>(manager, 'work.reorder_issue', { issueId: first.id, place: { nextId: second.id } }, agent());
    await work().reorderIssue(manager, first.id, { previousId: second.id });
    await expect(commands().undo(manager, again.id)).rejects.toMatchObject({ code: 'COMMAND_UNDO_STALE' });
  });

  it('allows undoing only the latest agent activity and never a UI action', async () => {
    const { projectId, manager } = await fixture();
    const first = await createIssue(manager, projectId, '第一项');
    const second = await createIssue(manager, projectId, '第二项');
    await expect(commands().undo(manager, first.activity.id)).rejects.toMatchObject({ code: 'COMMAND_UNDO_NOT_LATEST' });

    const listed = await commands().listActivities(manager);
    expect(listed.map(item => [item.id, item.undoable])).toEqual([[second.activity.id, true], [first.activity.id, false]]);

    await commands().undo(manager, second.activity.id);
    await expect(commands().undo(manager, first.activity.id)).rejects.toMatchObject({ code: 'COMMAND_UNDO_NOT_LATEST' });

    const ui = await createIssue(manager, projectId, '界面创建', { kind: 'ui' });
    expect(ui.activity).toMatchObject({ via: 'ui', undoable: false });
    await expect(commands().undo(manager, ui.activity.id)).rejects.toMatchObject({ code: 'COMMAND_NOT_UNDOABLE' });
  });

  it('undoes an agent comment by deleting it', async () => {
    const { projectId, manager } = await fixture();
    const { result: issue } = await createIssue(manager, projectId, '讨论对象', { kind: 'ui' });
    const resource = { owner: 'work', type: 'issue', id: issue.id, contractVersion: 1 };
    const { result: comment, activity } = await commands().execute<ThreadCommentView>(manager, 'collaboration.publish_comment', {
      resource, content: { version: 2, markdown: 'Agent 的评论' },
    }, agent());
    expect(activity).toMatchObject({ summary: '发表评论', undoable: true });

    await commands().undo(manager, activity.id);
    const thread = await backend.get('collaboration').getThread(manager, resource, {});
    expect(thread.comments.find(item => item.id === comment.id)).toMatchObject({ deleted: true });
  });

  it('does not let another person see or undo the activity', async () => {
    const { projectId, manager } = await fixture();
    const { activity } = await createIssue(manager, projectId, '他人不可撤销');
    const stranger = { tenantId: manager.tenantId, personId: randomUUID() };
    await runtime.db.insert(people).values({ id: stranger.personId, tenantId: manager.tenantId, name: '旁观者' });
    expect(await commands().listActivities(stranger)).toEqual([]);
    await expect(commands().undo(stranger, activity.id)).rejects.toMatchObject({ code: 'COMMAND_ACTIVITY_NOT_FOUND' });
  });
});

describe('confirmation commands', () => {
  it('changes nothing when prepared and assigns only once after the actor confirms', async () => {
    const f = await simpleFixture();
    const issue = await f.create('会场联络');
    const pending = await commands().prepare(f.manager, 'work.assign_simple_issue', {
      issueId: issue.id, assignment: { version: issue.rowVersion, personId: f.member.personId, reason: '熟悉场地' },
    }, agent());
    expect(pending).toMatchObject({ status: 'pending', via: 'agent', undoable: false, summary: '将「会场联络」分派给执行成员', expiresAt: expect.any(String) });
    expect(await work().getIssue(f.manager, issue.id)).toMatchObject({ assigneeId: null, rowVersion: issue.rowVersion });

    const { activity } = await commands().confirm(f.manager, pending.id);
    expect(activity).toMatchObject({ id: pending.id, status: 'executed', undoable: false, decidedAt: expect.any(String) });
    expect(await work().getIssue(f.manager, issue.id)).toMatchObject({ assigneeId: f.member.personId, assignmentStatus: 'pending_ack' });
    await expect(commands().confirm(f.manager, pending.id)).rejects.toMatchObject({ code: 'COMMAND_NOT_PENDING' });
  });

  it('sets dependencies and messages project members only after confirmation', async () => {
    const f = await simpleFixture();
    const issue = await f.create('上线');
    const before = await f.create('压测');
    const dependency = await commands().prepare(f.manager, 'work.set_dependencies', {
      issueId: issue.id, dependencies: { version: issue.rowVersion, dependencies: [{ dependsOnIssueId: before.id, kind: 'blocks' }] },
    }, agent());
    expect(dependency.summary).toBe('设置「上线」的依赖：依赖「压测」');
    expect((await work().getIssue(f.manager, issue.id)).dependencyIds).toEqual([]);
    await commands().confirm(f.manager, dependency.id);
    expect((await work().getIssue(f.manager, issue.id)).dependencyIds).toEqual([before.id]);

    const sent = () => runtime.pool.query("select person_id, kind, message from notifications where tenant_id=$1 and kind='issue_message'", [f.manager.tenantId]);
    const message = await commands().prepare(f.manager, 'work.message_people', {
      issueId: issue.id, personIds: [f.member.personId], message: '压测结果今天能出吗？',
    }, agent());
    expect(message.summary).toBe('就「上线」给执行成员发消息：压测结果今天能出吗？');
    expect((await sent()).rows).toEqual([]);
    const { result } = await commands().confirm(f.manager, message.id);
    expect(result).toEqual({ recipientNames: ['执行成员'] });
    expect((await sent()).rows).toEqual([expect.objectContaining({ person_id: f.member.personId, kind: 'issue_message', message: expect.stringContaining('压测结果今天能出吗？') })]);
    await expect(commands().prepare(f.manager, 'work.message_people', { issueId: issue.id, personIds: [randomUUID()], message: 'x' }, agent()))
      .rejects.toMatchObject({ code: 'RECIPIENT_NOT_MEMBER' });
  });

  it('rejects, expires and refuses agent-side execution without touching the issue', async () => {
    const f = await simpleFixture();
    const issue = await f.create('不应被分派');
    const input = { issueId: issue.id, assignment: { version: issue.rowVersion, personId: f.member.personId, reason: '试探' } };
    await expect(commands().execute(f.manager, 'work.assign_simple_issue', input, agent())).rejects.toMatchObject({ code: 'COMMAND_CONFIRMATION_REQUIRED' });

    const rejected = await commands().reject(f.manager, (await commands().prepare(f.manager, 'work.assign_simple_issue', input, agent())).id);
    expect(rejected).toMatchObject({ status: 'rejected' });
    await expect(commands().confirm(f.manager, rejected.id)).rejects.toMatchObject({ code: 'COMMAND_NOT_PENDING' });

    const stale = await commands().prepare(f.manager, 'work.assign_simple_issue', input, agent());
    await runtime.pool.query("update command_activities set expires_at = now() - interval '1 minute' where id=$1", [stale.id]);
    expect((await commands().listActivities(f.manager)).find(item => item.id === stale.id)).toMatchObject({ status: 'expired' });
    await expect(commands().confirm(f.manager, stale.id)).rejects.toMatchObject({ code: 'COMMAND_CONFIRMATION_EXPIRED' });
    expect(await work().getIssue(f.manager, issue.id)).toMatchObject({ assigneeId: null });

    const stranger = { tenantId: f.manager.tenantId, personId: f.member.personId };
    const another = await commands().prepare(f.manager, 'work.assign_simple_issue', input, agent());
    await expect(commands().confirm(stranger, another.id)).rejects.toMatchObject({ code: 'COMMAND_ACTIVITY_NOT_FOUND' });
  });

  it('applies a batch atomically and returns a failed confirmation to pending', async () => {
    const f = await simpleFixture();
    const first = await f.create('甲'), second = await f.create('乙');
    const pending = await commands().prepare(f.manager, 'work.batch_update_issues', { items: [
      { issueId: first.id, changes: { version: first.rowVersion, priority: 'high' } },
      { issueId: second.id, changes: { version: second.rowVersion, priority: 'high' } },
    ] }, agent());
    expect(pending.summary).toBe('批量修改 2 个工作项：「甲」、「乙」');

    await work().updateIssue(f.manager, second.id, { version: second.rowVersion, title: '乙（人工改过）' });
    await expect(commands().confirm(f.manager, pending.id)).rejects.toMatchObject({ code: 'ISSUE_VERSION_CONFLICT' });
    expect(await work().getIssue(f.manager, first.id)).toMatchObject({ priority: 'medium', rowVersion: first.rowVersion });
    expect((await commands().listActivities(f.manager)).find(item => item.id === pending.id)).toMatchObject({ status: 'pending' });
    await commands().reject(f.manager, pending.id);

    const current = await work().getIssue(f.manager, second.id);
    const retry = await commands().prepare(f.manager, 'work.batch_update_issues', { items: [
      { issueId: first.id, changes: { version: first.rowVersion, priority: 'high' } },
      { issueId: second.id, changes: { version: current.rowVersion, priority: 'high' } },
    ] }, agent());
    const { result } = await commands().confirm<IssueView[]>(f.manager, retry.id);
    expect(result.map(issue => issue.priority)).toEqual(['high', 'high']);
  });

  it('puts an item under a parent and, on undo, back under the one it had while nothing changed since', async () => {
    const { projectId, manager } = await fixture();
    const { result: first } = await createIssue(manager, projectId, '原父项', { kind: 'ui' });
    const { result: second } = await createIssue(manager, projectId, '新父项', { kind: 'ui' });
    const { result: child } = await commands().execute<IssueView>(manager, 'work.create_issue', {
      projectId, issue: { title: '子项', parentId: first.id },
    }, { kind: 'ui' });
    expect(child).toMatchObject({ parentId: first.id, parent: { id: first.id, title: '原父项', key: first.key } });

    const { result: moved, activity } = await commands().execute<IssueView>(manager, 'work.set_parent', {
      issueId: child.id, parent: { version: child.rowVersion, parentId: second.id },
    }, agent());
    expect(activity).toMatchObject({ command: 'work.set_parent', undoable: true, summary: '把工作项「子项」挂到「新父项」下' });
    expect(moved).toMatchObject({ parentId: second.id, rowVersion: child.rowVersion + 1 });
    expect(await work().getIssue(manager, second.id)).toMatchObject({ children: { total: 1, closed: 0 } });

    await commands().undo(manager, activity.id);
    expect(await work().getIssue(manager, child.id)).toMatchObject({ parentId: first.id });
    expect(await work().getIssue(manager, second.id)).toMatchObject({ children: { total: 0 } });

    const { result: detached, activity: detaching } = await commands().execute<IssueView>(manager, 'work.set_parent', {
      issueId: child.id, parent: { version: (await work().getIssue(manager, child.id)).rowVersion, parentId: null },
    }, agent());
    expect(detaching.summary).toBe('把工作项「子项」从「原父项」下移出');
    await work().updateIssue(manager, child.id, { version: detached.rowVersion, title: '子项（人工改过）' });
    await expect(commands().undo(manager, detaching.id)).rejects.toMatchObject({ code: 'COMMAND_UNDO_STALE' });
    expect(await work().getIssue(manager, child.id)).toMatchObject({ parentId: null });
  });

  it('splits an item into several children only after confirmation, all of them or none', async () => {
    const { projectId, manager } = await fixture();
    const { result: parent } = await createIssue(manager, projectId, '支付对账', { kind: 'ui' });
    const items = [{ title: '对账接口', estimateHours: 4 }, { title: '对账页面', estimateHours: 6 }, { title: '对账报表' }];
    await expect(commands().execute(manager, 'work.split_issue', { parentId: parent.id, items }, agent())).rejects.toMatchObject({ code: 'COMMAND_CONFIRMATION_REQUIRED' });
    await expect(commands().prepare(manager, 'work.split_issue', { parentId: parent.id, items: items.slice(0, 1) }, agent())).rejects.toBeTruthy();

    const pending = await commands().prepare(manager, 'work.split_issue', { parentId: parent.id, items }, agent());
    expect(pending).toMatchObject({ status: 'pending', summary: '在「支付对账」下拆出 3 个子项：「对账接口」、「对账页面」、「对账报表」' });
    expect(await work().listChildren(manager, parent.id)).toEqual([]);

    const { result } = await commands().confirm<IssueView[]>(manager, pending.id);
    expect(result.map(issue => issue.parentId)).toEqual([parent.id, parent.id, parent.id]);
    expect((await work().listChildren(manager, parent.id)).map(child => child.title)).toEqual(['对账接口', '对账页面', '对账报表']);
    expect(await work().getIssue(manager, parent.id)).toMatchObject({ children: { total: 3, closed: 0, estimateHours: 10 } });
  });

  it('cancels a parent alone, or with its unfinished children when asked', async () => {
    const { projectId, manager } = await fixture();
    const create = async (title: string, parentId: string | null = null) => (await commands().execute<IssueView>(manager, 'work.create_issue', {
      projectId, issue: { title, parentId },
    }, { kind: 'ui' })).result;
    const parent = await create('父项');
    const open = await create('未结束子项', parent.id);
    const grandchild = await create('孙项', open.id);
    const finished = await create('已取消子项', parent.id);
    await work().transitionIssue(manager, finished.id, { version: finished.rowVersion, status: 'cancelled' });

    const lone = await create('另一个父项');
    const kept = await create('保留的子项', lone.id);
    await commands().execute(manager, 'work.transition_issue', { issueId: lone.id, transition: { version: lone.rowVersion, status: 'cancelled' } }, { kind: 'ui' });
    expect(await work().getIssue(manager, kept.id)).toMatchObject({ status: 'backlog' });

    const { activity } = await commands().execute(manager, 'work.transition_issue', {
      issueId: parent.id, transition: { version: parent.rowVersion, status: 'cancelled', cascadeChildren: true },
    }, { kind: 'ui' });
    expect(activity.summary).toContain('并取消其未结束的子项');
    expect(await work().getIssue(manager, parent.id)).toMatchObject({ status: 'cancelled', children: { total: 2, closed: 2 } });
    expect(await work().getIssue(manager, open.id)).toMatchObject({ status: 'cancelled' });
    expect(await work().getIssue(manager, grandchild.id)).toMatchObject({ status: 'cancelled' });
    expect((await work().getIssue(manager, finished.id)).rowVersion).toBe(finished.rowVersion + 1);
    await expect(commands().execute(manager, 'work.transition_issue', {
      issueId: kept.id, transition: { version: kept.rowVersion, status: 'active', cascadeChildren: true },
    }, { kind: 'ui' })).rejects.toBeTruthy();
  });

  it('keeps an earlier direct action undoable while a confirmation is pending, but not after it executes', async () => {
    const f = await simpleFixture();
    const issue = await f.create('待分派');
    const { activity: created } = await commands().execute<IssueView>(f.manager, 'work.create_issue', {
      projectId: f.projectId, issue: { title: 'Agent 直接创建', scenarioVersion: issue.workflow.scenarioVersion },
    }, agent());
    const pending = await commands().prepare(f.manager, 'work.assign_simple_issue', {
      issueId: issue.id, assignment: { version: issue.rowVersion, personId: f.member.personId, reason: '安排' },
    }, agent());
    expect((await commands().listActivities(f.manager)).find(item => item.id === created.id)).toMatchObject({ undoable: true });

    await commands().confirm(f.manager, pending.id);
    expect((await commands().listActivities(f.manager)).find(item => item.id === created.id)).toMatchObject({ undoable: false });
    await expect(commands().undo(f.manager, created.id)).rejects.toMatchObject({ code: 'COMMAND_UNDO_NOT_LATEST' });
  });
});

