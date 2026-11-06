import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeRuntime, createRuntime, memberships, people, projects, roleGrants, teams, tenants, type Runtime } from '@yfp/database';
import type { Actor, IssueView, ThreadCommentView } from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import { projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

let runtime: Runtime;
let backend: BackendAssembly;
const fixtureTenants = new Set<string>();
const cleanupTables = [
  'command_activities', 'collaboration_audit_events', 'thread_comment_revisions', 'thread_subscriptions', 'thread_comments', 'threads',
  'notification_deliveries', 'notifications', 'plan_changes', 'audit_events', 'issues', 'role_grants', 'memberships', 'projects', 'people', 'teams',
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
    expect(await work().getIssue(manager, created.id)).toMatchObject({ title: '原标题', priority: 'normal' });

    const { result: again, activity: second } = await commands().execute<IssueView>(manager, 'work.update_issue', {
      issueId: updated.id, changes: { version: updated.rowVersion + 1, body: 'Agent 写入' },
    }, agent());
    await work().updateIssue(manager, again.id, { version: again.rowVersion, body: '人工随后修改' });
    await expect(commands().undo(manager, second.id)).rejects.toMatchObject({ code: 'COMMAND_UNDO_STALE' });
    expect(await work().getIssue(manager, created.id)).toMatchObject({ body: '人工随后修改' });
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
