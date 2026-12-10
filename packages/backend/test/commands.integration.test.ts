import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeRuntime, commandActivities, createRuntime, domainEvents, memberships, people, projects, roleGrants, teams, tenants, type Runtime } from '@yfp/database';
import { and, eq, sql } from 'drizzle-orm';
import { workScenarioDefaults, type Actor, type IssueBatchResult, type IssueView, type ProjectWorkflowView, type ThreadCommentView } from '@yfp/contracts';
import { mergeLabels } from '../src/work-commands.js';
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

  it('names only the fields an edit actually changed, in words', async () => {
    const { projectId, manager } = await fixture();
    const { result: created } = await createIssue(manager, projectId, '原标题', { kind: 'ui' });
    const { activity } = await commands().execute<IssueView>(manager, 'work.update_issue', {
      issueId: created.id, changes: { version: created.rowVersion, title: '原标题', body: created.body, priority: 'high' },
    }, { kind: 'ui' });
    expect(activity.summary).toBe('修改工作项「原标题」的 优先级');
  });

  it('restores only the changed fields and refuses a stale undo after a later edit', async () => {
    const { projectId, manager } = await fixture();
    const { result: created } = await createIssue(manager, projectId, '原标题', { kind: 'ui' });
    const { result: updated, activity } = await commands().execute<IssueView>(manager, 'work.update_issue', {
      issueId: created.id, changes: { version: created.rowVersion, title: '新标题', priority: 'high' },
    }, agent());
    expect(activity.summary).toBe('修改工作项「新标题」的 标题、优先级');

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

  it('sets up deliverable slots as undoable direct commands', async () => {
    const { projectId, manager } = await fixture();
    const slotsOf = async () => (await work().getWorkflow(manager, projectId)).deliverableSlots;
    const { result: created, activity } = await commands().execute<ProjectWorkflowView>(manager, 'work.create_deliverable_slot', {
      projectId, slot: { stage: 'active', name: '代码合并' },
    }, agent());
    expect(activity).toMatchObject({ undoable: true, summary: '添加「进行中」阶段的PR交付物「代码合并」' });
    const slot = created.deliverableSlots[0]!;
    expect(slot).toMatchObject({ stage: 'active', kind: 'pull_request', required: true, issueKinds: null, archived: false });
    await commands().undo(manager, activity.id);
    expect(await slotsOf()).toEqual([]);

    const { result: first } = await commands().execute<ProjectWorkflowView>(manager, 'work.create_deliverable_slot', { projectId, slot: { stage: 'active', name: '一' } }, { kind: 'ui' });
    const { result: both } = await commands().execute<ProjectWorkflowView>(manager, 'work.create_deliverable_slot', { projectId, slot: { stage: 'active', name: '二', required: false } }, { kind: 'ui' });
    const [one, two] = both.deliverableSlots;
    const { activity: renamed } = await commands().execute<ProjectWorkflowView>(manager, 'work.update_deliverable_slot', {
      projectId, slotId: one!.id, changes: { version: one!.rowVersion, name: '合并 PR', archived: true },
    }, agent());
    expect(renamed.summary).toBe('停用「进行中」阶段的PR交付物「合并 PR」');
    await commands().undo(manager, renamed.id);
    expect((await slotsOf())[0]).toMatchObject({ id: one!.id, name: '一', archived: false });

    const { activity: reordered } = await commands().execute<ProjectWorkflowView>(manager, 'work.reorder_deliverable_slots', {
      projectId, order: { stage: 'active', slotIds: [two!.id, one!.id] },
    }, agent());
    expect((await slotsOf()).map(entry => entry.name)).toEqual(['二', '一']);
    await commands().undo(manager, reordered.id);
    expect((await slotsOf()).map(entry => entry.name)).toEqual(['一', '二']);

    const current = (await slotsOf())[1]!;
    const { activity: removed } = await commands().execute<ProjectWorkflowView>(manager, 'work.delete_deliverable_slot', {
      projectId, slotId: current.id, delete: { version: current.rowVersion },
    }, agent());
    expect((await slotsOf()).map(entry => entry.name)).toEqual(['一']);
    await commands().undo(manager, removed.id);
    expect(await slotsOf()).toEqual([expect.objectContaining({ name: '一' }), expect.objectContaining({ id: current.id, name: '二', required: false })]);
    expect(first.deliverableSlots).toHaveLength(1);
    expect(await runtime.db.select().from(domainEvents).where(eq(domainEvents.type, 'work.create_deliverable_slot'))).toEqual([]);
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

  it('applies an Agent batch item by item after confirmation, leaving a stale item as it was', async () => {
    const f = await simpleFixture();
    const first = await f.create('甲'), second = await f.create('乙');
    const items = (a: IssueView, b: IssueView) => [
      { issueId: a.id, version: a.rowVersion, changes: { priority: 'high' } },
      { issueId: b.id, version: b.rowVersion, changes: { priority: 'high' } },
    ];
    await expect(commands().execute(f.manager, 'work.batch_update_issues', { items: items(first, second) }, agent()))
      .rejects.toMatchObject({ code: 'COMMAND_CONFIRMATION_REQUIRED' });
    const pending = await commands().prepare(f.manager, 'work.batch_update_issues', { items: items(first, second) }, agent());
    expect(pending.summary).toBe('批量修改 2 个工作项：「甲」、「乙」。逐项生效，失败的项保持原状');

    await work().updateIssue(f.manager, second.id, { version: second.rowVersion, title: '乙（人工改过）' });
    const { result, activity } = await commands().confirm<IssueBatchResult>(f.manager, pending.id);
    expect(result).toMatchObject({ succeeded: 1, failed: 1, items: [
      { issueId: first.id, ok: true, issue: { priority: 'high' } },
      { issueId: second.id, ok: false, error: { code: 'ISSUE_VERSION_CONFLICT' } },
    ] });
    expect(activity).toMatchObject({ status: 'executed', summary: '批量修改 2 个工作项：1 项成功，1 项未成功' });
    expect(await work().getIssue(f.manager, second.id)).toMatchObject({ priority: 'medium', title: '乙（人工改过）' });
    const [event] = await runtime.db.select().from(domainEvents).where(and(eq(domainEvents.type, 'work.update_issue'), sql`${domainEvents.subject}->>'id' = ${first.id}`));
    expect(event).toMatchObject({ via: 'ui', payload: { batchActivityId: activity.id, confirmedAgentAction: true } });
  });

  it('limits an Agent batch to 20 items and still asks for confirmation, while the UI runs up to 100 directly', async () => {
    const f = await simpleFixture();
    const created: IssueView[] = [];
    for (let index = 0; index < 21; index += 1) created.push(await f.create(`事项 ${index + 1}`));
    const items = created.map(issue => ({ issueId: issue.id, version: issue.rowVersion, changes: { priority: 'low' } }));
    await expect(commands().prepare(f.manager, 'work.batch_update_issues', { items }, agent())).rejects.toMatchObject({ code: 'BATCH_TOO_LARGE' });
    const pending = await commands().prepare(f.manager, 'work.batch_update_issues', { items: items.slice(0, 20) }, agent());
    expect(pending).toMatchObject({ status: 'pending' });
    expect(await work().getIssue(f.manager, created[0]!.id)).toMatchObject({ priority: 'medium' });
    await commands().reject(f.manager, pending.id);
    const tooMany = Array.from({ length: 101 }, () => ({ issueId: randomUUID(), version: 1, changes: { priority: 'low' } }));
    await expect(commands().execute(f.manager, 'work.batch_update_issues', { items: tooMany }, { kind: 'ui' })).rejects.toThrow();
  });

  it('changes 50 items from the UI with one activity and one domain event per item', async () => {
    const f = await simpleFixture();
    const created: IssueView[] = [];
    for (let index = 0; index < 50; index += 1) created.push(await f.create(`批量 ${index + 1}`));
    const tagged = await work().updateIssue(f.manager, created[0]!.id, { version: created[0]!.rowVersion, labels: ['旧标签', '保留'] });
    created[0] = tagged;
    const { result, activity } = await commands().execute<IssueBatchResult>(f.manager, 'work.batch_update_issues', {
      items: created.map(issue => ({ issueId: issue.id, version: issue.rowVersion, changes: { priority: 'high' }, addLabels: ['新标签'], removeLabels: ['旧标签'] })),
    }, { kind: 'ui' });
    expect(result).toMatchObject({ succeeded: 50, failed: 0 });
    expect(activity).toMatchObject({ command: 'work.batch_update_issues', via: 'ui', summary: '批量修改 50 个工作项：50 项成功' });
    expect(await work().getIssue(f.manager, created[0]!.id)).toMatchObject({ priority: 'high', labels: ['保留', '新标签'] });
    expect(await work().getIssue(f.manager, created[1]!.id)).toMatchObject({ priority: 'high', labels: ['新标签'] });

    const records = await runtime.pool.query<{ subject: { id: string }; summary: string; command: string }>(
      "select subject, summary, command from command_activities where tenant_id=$1 and command='work.update_issue'", [f.manager.tenantId],
    );
    expect(records.rows).toHaveLength(50);
    expect(new Set(records.rows.map(row => row.subject.id))).toEqual(new Set(created.map(issue => issue.id)));
    expect(records.rows.find(row => row.subject.id === created[1]!.id)?.summary).toBe('批量修改工作项「批量 2」的 优先级、标签');
    const events = await runtime.db.select().from(domainEvents).where(and(eq(domainEvents.tenantId, f.manager.tenantId), eq(domainEvents.type, 'work.update_issue')));
    expect(events).toHaveLength(50);
    expect(await runtime.db.select().from(domainEvents).where(and(eq(domainEvents.tenantId, f.manager.tenantId), eq(domainEvents.type, 'work.batch_update_issues')))).toEqual([]);
  });

  it('moves several items through their gates one by one, leaving the blocked one where it was with its reasons', async () => {
    const f = await simpleFixture();
    const started: IssueView[] = [];
    for (const title of ['甲', '乙', '丙']) {
      const issue = await f.create(title);
      const assigned = await work().assignSimpleIssue(f.manager, issue.id, { version: issue.rowVersion, personId: f.member.personId, reason: '负责' });
      const accepted = await work().respondToIssue(f.member, assigned.id, { version: assigned.rowVersion, response: 'accept', note: '' });
      started.push(await work().transitionIssue(f.member, accepted.id, { version: accepted.rowVersion, status: 'active' }));
    }
    started[1] = await work().blockIssue(f.member, started[1]!.id, { version: started[1]!.rowVersion, reason: '等待确认' });
    const { result } = await commands().execute<IssueBatchResult>(f.member, 'work.batch_update_issues', {
      items: started.map(issue => ({ issueId: issue.id, version: issue.rowVersion, transition: { status: 'done' } })),
    }, { kind: 'ui' });
    expect(result).toMatchObject({ succeeded: 2, failed: 1, items: [
      { ok: true, issue: { status: 'done' } },
      { ok: false, error: { code: 'TRANSITION_BLOCKED', blockers: [expect.objectContaining({ code: 'ISSUE_BLOCKED' })] } },
      { ok: true, issue: { status: 'done' } },
    ] });
    expect(await work().getIssue(f.member, started[1]!.id)).toMatchObject({ status: 'active', rowVersion: started[1]!.rowVersion });
  });

  it('lists the unmet conditions of a move alongside why the person may not make it', async () => {
    const f = await simpleFixture();
    const issue = await f.create('别人负责的');
    const assigned = await work().assignSimpleIssue(f.manager, issue.id, { version: issue.rowVersion, personId: f.member.personId, reason: '负责' });
    const accepted = await work().respondToIssue(f.member, assigned.id, { version: assigned.rowVersion, response: 'accept', note: '' });
    const started = await work().transitionIssue(f.member, accepted.id, { version: accepted.rowVersion, status: 'active' });
    const blocked = await work().blockIssue(f.member, started.id, { version: started.rowVersion, reason: '等待确认' });
    const { result } = await commands().execute<IssueBatchResult>(f.manager, 'work.batch_update_issues', {
      items: [{ issueId: blocked.id, version: blocked.rowVersion, transition: { status: 'done' } }],
    }, { kind: 'ui' });
    expect(result.items[0]).toMatchObject({ ok: false, error: { blockers: [expect.objectContaining({ code: 'ISSUE_BLOCKED' })] } });
    expect(result.items[0]).not.toMatchObject({ error: { code: 'TRANSITION_BLOCKED' } });
  });

  it('refuses a member item by item when the batch changes fields only a manager may change', async () => {
    const f = await simpleFixture();
    const own = await f.create('成员的');
    const assigned = await work().assignSimpleIssue(f.manager, own.id, { version: own.rowVersion, personId: f.member.personId, reason: '负责' });
    const mine = await work().respondToIssue(f.member, assigned.id, { version: assigned.rowVersion, response: 'accept', note: '' });
    const others = await f.create('他人的');
    const { result } = await commands().execute<IssueBatchResult>(f.member, 'work.batch_update_issues', { items: [
      { issueId: mine.id, version: mine.rowVersion, transition: { status: 'active' } },
      { issueId: others.id, version: others.rowVersion, changes: { priority: 'urgent' } },
    ] }, { kind: 'ui' });
    expect(result).toMatchObject({ succeeded: 1, failed: 1, items: [
      { issueId: mine.id, ok: true, issue: { status: 'active' } },
      { issueId: others.id, ok: false, error: { code: 'MANAGER_ROLE_REQUIRED' } },
    ] });
    expect(await work().getIssue(f.manager, others.id)).toMatchObject({ priority: 'medium', rowVersion: others.rowVersion });
  });

  it('adds and takes off labels without touching the others, and refuses an item that would carry more than ten', () => {
    expect(mergeLabels(['前端', '紧急'], ['后端', '前端'], ['紧急'])).toEqual(['前端', '后端']);
    expect(mergeLabels(['Bug'], ['bug'], [])).toEqual(['Bug']);
    expect(mergeLabels(['甲'], ['乙'], ['乙'])).toEqual(['甲']);
    expect(() => mergeLabels(Array.from({ length: 10 }, (_, index) => `标签${index}`), ['第十一'], [])).toThrow(expect.objectContaining({ code: 'ISSUE_LABELS_TOO_MANY' }));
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
    await work().transitionIssue(manager, finished.id, { version: finished.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } });

    const lone = await create('另一个父项');
    const kept = await create('保留的子项', lone.id);
    await commands().execute(manager, 'work.transition_issue', { issueId: lone.id, transition: { version: lone.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } } }, { kind: 'ui' });
    expect(await work().getIssue(manager, kept.id)).toMatchObject({ status: 'backlog' });

    const { activity } = await commands().execute(manager, 'work.transition_issue', {
      issueId: parent.id, transition: { version: parent.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' }, cascadeChildren: true },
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


describe('change sets', () => {
  /** A second project manager, "someone else" who changes things after the Agent did. */
  async function otherManager(f: { projectId: string; manager: Actor }): Promise<Actor> {
    const other = { tenantId: f.manager.tenantId, personId: randomUUID() };
    await runtime.db.insert(people).values({ id: other.personId, tenantId: other.tenantId, name: '另一位负责人' });
    await runtime.db.insert(memberships).values({ tenantId: other.tenantId, projectId: f.projectId, personId: other.personId, duties: ['executor'] });
    await runtime.db.insert(roleGrants).values(projectGrant(other.tenantId, other.personId, f.projectId, 'manager'));
    return other;
  }

  /** One Agent turn: three children under a parent, then a field of the parent changed. */
  async function turn(f: { projectId: string; manager: Actor }) {
    const { result: parent } = await createIssue(f.manager, f.projectId, '父项', { kind: 'ui' });
    const via = agent();
    const children: IssueView[] = [];
    for (const title of ['子项一', '子项二', '子项三']) {
      children.push((await commands().execute<IssueView>(f.manager, 'work.create_issue', { projectId: f.projectId, issue: { title, parentId: parent.id } }, via)).result);
    }
    await commands().execute<IssueView>(f.manager, 'work.update_issue', { issueId: parent.id, changes: { version: parent.rowVersion, title: '父项（Agent 改名）' } }, via);
    return { parent, children, changeSetId: via.run.id };
  }

  it('undoes a whole turn in reverse order, showing each change before and after', async () => {
    const f = await fixture();
    const { parent, children, changeSetId } = await turn(f);

    const view = await commands().getChangeSet(f.manager, changeSetId);
    expect(view).toMatchObject({ id: changeSetId, undoable: true, undoBlockedReason: null, undo: null });
    expect(view.activities.map(activity => activity.summary)).toEqual([
      '创建工作项「子项一」', '创建工作项「子项二」', '创建工作项「子项三」', '修改工作项「父项（Agent 改名）」的 标题',
    ]);
    expect(view.activities.every(activity => activity.changeSetId === changeSetId)).toBe(true);
    expect(view.activities[0]!.changes).toEqual([
      { label: '新建工作项', before: null, after: `${children[0]!.key}「子项一」` },
      { label: '父项', before: null, after: `${parent.key}「父项」` },
    ]);
    expect(view.activities[3]!.changes).toEqual([{ label: '标题', before: '父项', after: '父项（Agent 改名）' }]);

    const result = await commands().undoChangeSet(f.manager, changeSetId);
    expect(result).toMatchObject({ changeSetId, completed: true, failed: null, remaining: [], skipped: [] });
    expect(result.undone.map(entry => entry.summary)).toEqual([
      '修改工作项「父项（Agent 改名）」的 标题', '创建工作项「子项三」', '创建工作项「子项二」', '创建工作项「子项一」',
    ]);
    expect(await work().getIssue(f.manager, parent.id)).toMatchObject({ title: '父项', children: { total: 3, closed: 3 } });
    for (const child of children) expect(await work().getIssue(f.manager, child.id)).toMatchObject({ status: 'cancelled' });

    // Undone once: a second request is refused, and the set shows how it went.
    await expect(commands().undoChangeSet(f.manager, changeSetId)).rejects.toMatchObject({ code: 'COMMAND_CHANGE_SET_ALREADY_UNDONE' });
    const after = await commands().getChangeSet(f.manager, changeSetId);
    expect(after).toMatchObject({ undoable: false, undoBlockedReason: '这一轮变更已经撤销过', undo: { completed: true } });
    expect(after.activities.every(activity => activity.undoneAt !== null)).toBe(true);
  });

  it('stops at an item someone else changed afterwards, keeping what was already undone', async () => {
    const f = await fixture();
    const { parent, children, changeSetId } = await turn(f);
    const other = await otherManager(f);
    const second = children[1]!;
    await work().updateIssue(other, second.id, { version: second.rowVersion, title: '子项二（他人改过）' });

    const result = await commands().undoChangeSet(f.manager, changeSetId);
    expect(result.completed).toBe(false);
    expect(result.undone.map(entry => entry.summary)).toEqual(['修改工作项「父项（Agent 改名）」的 标题', '创建工作项「子项三」']);
    expect(result.failed).toMatchObject({ summary: '创建工作项「子项二」', code: 'COMMAND_UNDO_STALE', reason: '该工作项在 Agent 操作之后已被修改，不能撤销' });
    expect(result.remaining).toEqual([{ activityId: expect.any(String), summary: '创建工作项「子项一」', reason: '前面一项未能撤销，已停止' }]);

    expect(await work().getIssue(f.manager, parent.id)).toMatchObject({ title: '父项' });
    expect(await work().getIssue(f.manager, children[2]!.id)).toMatchObject({ status: 'cancelled' });
    expect(await work().getIssue(f.manager, second.id)).toMatchObject({ title: '子项二（他人改过）' });
    expect((await work().getIssue(f.manager, second.id)).status).not.toBe('cancelled');
    expect((await work().getIssue(f.manager, children[0]!.id)).status).not.toBe('cancelled');
    await expect(commands().undoChangeSet(f.manager, changeSetId)).rejects.toMatchObject({ code: 'COMMAND_CHANGE_SET_ALREADY_UNDONE' });
    expect((await commands().getChangeSet(f.manager, changeSetId)).undo).toMatchObject({ completed: false, failed: { code: 'COMMAND_UNDO_STALE' } });
  });

  it('skips and lists what cannot be undone: a restore, a confirmed action, one already undone', async () => {
    const f = await simpleFixture();
    const cancelled = await f.create('已终止');
    await work().transitionIssue(f.manager, cancelled.id, { version: cancelled.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } });
    const toAssign = await f.create('待分派');
    const via = agent();
    const { activity: created } = await commands().execute<IssueView>(f.manager, 'work.create_issue', {
      projectId: f.projectId, issue: { title: '本轮新建', scenarioVersion: toAssign.workflow.scenarioVersion },
    }, via);
    const current = await work().getIssue(f.manager, cancelled.id);
    await commands().execute(f.manager, 'work.reopen_issue', { issueId: cancelled.id, reopen: { version: current.rowVersion, reason: '还要做' } }, via);
    const pending = await commands().prepare(f.manager, 'work.assign_simple_issue', {
      issueId: toAssign.id, assignment: { version: toAssign.rowVersion, personId: f.member.personId, reason: '安排' },
    }, via);
    await commands().confirm(f.manager, pending.id);
    const { activity: comment } = await commands().execute(f.manager, 'collaboration.publish_comment', {
      resource: { owner: 'work', type: 'issue', id: toAssign.id, contractVersion: 1 }, content: { version: 2, markdown: '已安排' },
    }, via);
    // The latest single action can still be undone on its own.
    await commands().undo(f.manager, comment.id);

    const result = await commands().undoChangeSet(f.manager, via.run.id);
    expect(result).toMatchObject({ completed: true, failed: null, remaining: [] });
    expect(result.undone.map(entry => entry.activityId)).toEqual([created.id]);
    expect(result.skipped.map(entry => entry.reason)).toEqual([
      '已经单独撤销过', '经你确认后执行的操作不支持撤销', '恢复或重新打开工作项不支持撤销',
    ]);
    expect(await work().getIssue(f.manager, toAssign.id)).toMatchObject({ assigneeId: f.member.personId });
    expect((await work().getIssue(f.manager, cancelled.id)).status).not.toBe('cancelled');
  });

  it('undoes only the person’s own latest change set, and nothing twice when asked at once', async () => {
    const f = await fixture();
    const first = agent(), second = agent();
    await commands().execute(f.manager, 'work.create_issue', { projectId: f.projectId, issue: { title: '较早一轮' } }, first);
    const { activity } = await commands().execute(f.manager, 'work.create_issue', { projectId: f.projectId, issue: { title: '最近一轮' } }, second);

    await expect(commands().undoChangeSet(f.manager, first.run.id)).rejects.toMatchObject({ code: 'COMMAND_UNDO_NOT_LATEST' });
    expect(await commands().getChangeSet(f.manager, first.run.id)).toMatchObject({
      undoable: false, undoBlockedReason: '只能撤销你最近一轮由 Agent（含外部 Agent）执行的变更，之后已有新的变更',
    });
    const stranger = await otherManager(f);
    await expect(commands().undoChangeSet(stranger, second.run.id)).rejects.toMatchObject({ code: 'COMMAND_CHANGE_SET_NOT_FOUND' });
    expect((await commands().getChangeSet(stranger, second.run.id)).activities).toEqual([]);
    // A UI change belongs to no change set.
    expect((await createIssue(f.manager, f.projectId, '界面创建', { kind: 'ui' })).activity.changeSetId).toBeNull();

    const outcomes = await Promise.allSettled([commands().undoChangeSet(f.manager, second.run.id), commands().undoChangeSet(f.manager, second.run.id)]);
    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.find(outcome => outcome.status === 'rejected')).toMatchObject({ reason: { code: 'COMMAND_CHANGE_SET_ALREADY_UNDONE' } });
    const [row] = await runtime.db.select().from(commandActivities).where(eq(commandActivities.id, activity.id));
    expect(row!.undoneAt).not.toBeNull();
  });

  it('makes each MCP tool call a change set of its own', async () => {
    const f = await fixture();
    const mcp = () => ({ kind: 'mcp' as const, client: { tokenId: randomUUID(), name: 'Claude Code' }, changeSetId: randomUUID() });
    const firstCall = mcp(), secondCall = mcp();
    const { result: issue, activity: created } = await commands().execute<IssueView>(f.manager, 'work.create_issue', { projectId: f.projectId, issue: { title: '外部 Agent 新建' } }, firstCall);
    const { activity: updated } = await commands().execute(f.manager, 'work.update_issue', { issueId: issue.id, changes: { version: issue.rowVersion, priority: 'high' } }, secondCall);
    expect([created.changeSetId, updated.changeSetId]).toEqual([firstCall.changeSetId, secondCall.changeSetId]);

    await expect(commands().undoChangeSet(f.manager, firstCall.changeSetId)).rejects.toMatchObject({ code: 'COMMAND_UNDO_NOT_LATEST' });
    const result = await commands().undoChangeSet(f.manager, secondCall.changeSetId);
    expect(result).toMatchObject({ completed: true, undone: [{ activityId: updated.id }] });
    expect(await work().getIssue(f.manager, issue.id)).toMatchObject({ priority: 'medium', status: issue.status });
  });

  it('keeps the items of a batch the Agent prepared in the turn’s change set', async () => {
    const f = await simpleFixture();
    const first = await f.create('甲'), second = await f.create('乙');
    const via = agent();
    const { activity: created } = await commands().execute<IssueView>(f.manager, 'work.create_issue', {
      projectId: f.projectId, issue: { title: '本轮新建', scenarioVersion: first.workflow.scenarioVersion },
    }, via);
    const pending = await commands().prepare(f.manager, 'work.batch_update_issues', {
      items: [first, second].map(issue => ({ issueId: issue.id, version: issue.rowVersion, changes: { priority: 'high' } })),
    }, via);
    await commands().confirm(f.manager, pending.id);

    const view = await commands().getChangeSet(f.manager, via.run.id);
    // Items of one batch are recorded together; their order among themselves is not kept.
    expect(view.activities.map(activity => [activity.summary, activity.batchActivityId]).slice(0, 2)).toEqual([
      ['创建工作项「本轮新建」', null],
      ['批量修改 2 个工作项：2 项成功', null],
    ]);
    const items = view.activities.slice(2);
    expect(items.map(activity => activity.summary).sort()).toEqual(['批量修改工作项「乙」的 优先级', '批量修改工作项「甲」的 优先级']);
    expect(items.every(activity => activity.batchActivityId === pending.id && activity.changeSetId === via.run.id)).toBe(true);
    expect(items[0]!.changes).toEqual([{ label: '优先级', before: first.priorityLabel, after: expect.any(String) }]);
    expect(items[0]!.changes[0]!.after).not.toBe(first.priorityLabel);

    const result = await commands().undoChangeSet(f.manager, via.run.id);
    expect(result.undone.map(entry => entry.activityId)).toEqual([created.id]);
    expect(result.skipped.map(entry => entry.reason)).toEqual([
      '属于批量操作中的一项，批量操作不支持撤销', '属于批量操作中的一项，批量操作不支持撤销', '经你确认后执行的操作不支持撤销',
    ]);
  });
});
