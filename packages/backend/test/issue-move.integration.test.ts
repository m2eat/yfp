import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  closeRuntime, createRuntime, issueMoves, memberships, notifications, people, projectLabels, projects, roleGrants, teams, tenants,
  type Runtime,
} from '@yfp/database';
import { and, eq } from 'drizzle-orm';
import type { Actor, IssueMovePreview, IssueMoveResult, IssueView } from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import { projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';
import { workScenarioDefaults } from '@yfp/contracts';

/** These tests exercise strict arrangement; new projects default to simple collaboration. */
const strictScenario = { ...workScenarioDefaults('strict'), version: 1 };

let runtime: Runtime;
let backend: BackendAssembly;
const fixtureTenants = new Set<string>();
const cleanupTables = [
  'command_activities', 'collaboration_audit_events', 'thread_comment_revisions', 'thread_subscriptions', 'thread_comments', 'threads',
  'notification_deliveries', 'notifications', 'notification_preferences', 'issue_watchers', 'issue_moves', 'plan_changes', 'audit_events',
  'issue_status_changes', 'issue_dependencies', 'issues', 'project_labels', 'role_grants', 'memberships', 'projects', 'people', 'teams',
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

/**
 * A pool project where work is discussed and a group project it moves to. The pool's manager is a plain member of the
 * group; `dev` is only in the pool; `both` is in both. The group keeps to its label library, which has `UI`.
 */
async function fixture() {
  const tenantId = randomUUID(), teamId = randomUUID(), poolId = randomUUID(), groupId = randomUUID();
  const actor = (): Actor => ({ tenantId, personId: randomUUID() });
  const poolManager = actor(), groupManager = actor(), dev = actor(), both = actor();
  fixtureTenants.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '移动测试', feishuTenantKey: `move_${tenantId}`, timezone: 'Asia/Shanghai' });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '移动团队' });
  await runtime.db.insert(people).values([
    { id: poolManager.personId, tenantId, name: '池管理员' }, { id: groupManager.personId, tenantId, name: '组管理员' },
    { id: dev.personId, tenantId, name: '池成员' }, { id: both.personId, tenantId, name: '两边成员' },
  ]);
  await runtime.db.insert(projects).values([
    { scenario: strictScenario, id: poolId, tenantId, teamId, name: '缺陷池', key: 'POOL' },
    { scenario: strictScenario, id: groupId, tenantId, teamId, name: '支付组', key: 'GRP', freeLabels: false },
  ]);
  const duties = ['executor', 'reviewer', 'tester', 'acceptor', 'releaser'];
  await runtime.db.insert(memberships).values([
    { tenantId, projectId: poolId, personId: poolManager.personId, duties }, { tenantId, projectId: groupId, personId: poolManager.personId, duties },
    { tenantId, projectId: groupId, personId: groupManager.personId, duties },
    { tenantId, projectId: poolId, personId: dev.personId, duties },
    { tenantId, projectId: poolId, personId: both.personId, duties }, { tenantId, projectId: groupId, personId: both.personId, duties },
  ]);
  await runtime.db.insert(roleGrants).values([
    projectGrant(tenantId, poolManager.personId, poolId, 'manager'), projectGrant(tenantId, poolManager.personId, groupId, 'member'),
    projectGrant(tenantId, groupManager.personId, groupId, 'manager'),
    projectGrant(tenantId, dev.personId, poolId, 'member'),
    projectGrant(tenantId, both.personId, poolId, 'member'), projectGrant(tenantId, both.personId, groupId, 'member'),
  ]);
  await runtime.db.insert(projectLabels).values({ tenantId, projectId: groupId, name: 'UI' });
  const create = async (title: string, extra: Record<string, unknown> = {}) => (await commands().execute<IssueView>(poolManager, 'work.create_issue', {
    projectId: poolId, issue: { title, ...extra },
  }, ui)).result;
  const preview = (by: Actor, issueId: string, options: Record<string, unknown> = {}) => work().previewIssueMove(by, issueId, { targetProjectId: groupId, ...options });
  const move = async (by: Actor, issueId: string, options: Record<string, unknown> = {}) => {
    const checked = await preview(by, issueId, options);
    return commands().execute<IssueMoveResult & { issue: IssueView }>(by, 'work.move_issue_to_project', {
      issueId, move: { targetProjectId: groupId, ...options, version: checked.version, previewHash: checked.previewHash },
    }, ui);
  };
  return { tenantId, poolId, groupId, poolManager, groupManager, dev, both, create, preview, move };
}

describe('moving a work item to another project', () => {
  it('moves it with its children, maps what the target allows, keeps the old key findable, and moving back restores the keys', async () => {
    const f = await fixture();
    const parent = await f.create('上游需求');
    const root = await f.create('支付页白屏', {
      parentId: parent.id, kind: 'bug', severity: 'critical', labels: ['UI', '临时'], testerId: f.dev.personId, collaboratorIds: [f.both.personId, f.dev.personId],
    });
    const child = await f.create('排查白屏原因', { parentId: root.id });
    await commands().execute(f.dev, 'work.watch_issue', { issueId: root.id }, ui);

    const preview: IssueMovePreview = await f.preview(f.poolManager, root.id, { kind: 'task' });
    expect(preview.blockers).toEqual([]);
    expect(preview).toMatchObject({
      source: { id: f.poolId, key: 'POOL' }, target: { id: f.groupId, key: 'GRP', manager: false },
      expectedKey: 'GRP-1', detachFrom: { id: parent.id, key: parent.key }, kind: { current: 'bug', next: 'task' },
      dropped: { labels: [{ issueId: root.id, labels: ['临时'] }] },
    });
    // The pool manager is only a member of the group: what they move in waits in the group's triage.
    expect(preview.items.map(item => [item.issueId, item.depth, item.fromStage, item.toStage])).toEqual([[root.id, 0, 'backlog', 'triage'], [child.id, 1, 'backlog', 'triage']]);
    expect(preview.removedPeople.map(entry => [entry.role, entry.name])).toEqual([['tester', '池成员'], ['collaborator', '池成员']]);
    expect(preview.losingAccess.map(person => person.name)).toEqual(['池成员']);

    const { result, activity } = await f.move(f.poolManager, root.id, { kind: 'task' });
    expect(result).toMatchObject({ key: 'GRP-1', previousKey: root.key, movedCount: 2, source: { name: '缺陷池' }, target: { name: '支付组' } });
    expect(activity.summary).toBe(`把 ${root.key}「支付页白屏」从「缺陷池」移到「支付组」，新编号 GRP-1，连同 1 个子项`);
    const moved = await work().getIssue(f.groupManager, root.id);
    expect(moved).toMatchObject({
      projectId: f.groupId, key: 'GRP-1', status: 'triage', kind: 'task', severity: null, labels: ['UI'],
      testerId: null, collaboratorIds: [f.both.personId], parentId: null, ownerId: f.poolManager.personId,
    });
    expect(await work().getIssue(f.groupManager, child.id)).toMatchObject({ projectId: f.groupId, key: 'GRP-2', parentId: root.id, status: 'triage' });
    expect((await work().getIssue(f.poolManager, parent.id)).children.total).toBe(0);
    await expect(work().getIssue(f.dev, root.id)).rejects.toMatchObject({ code: 'PROJECT_ACCESS_DENIED' });

    // The old key still finds it in the project it is in now.
    const found = await work().queryIssues(f.groupManager, f.groupId, { search: root.key });
    expect(found.items.map(item => item.id)).toEqual([root.id]);
    expect((await work().listStatusChanges(f.groupManager, root.id)).at(-1)).toMatchObject({
      fromStage: 'backlog', toStage: 'triage', note: `从「缺陷池」移入「支付组」（原编号 ${root.key}）`,
    });
    const history = await work().getIssueActivity(f.groupManager, root.id);
    expect(history.statusChanges[0]).toMatchObject({ fromStatusName: '待规划', toStatusName: '待分诊' });
    await work().getIssueTimeline(f.groupManager, root.id);
    const told = await runtime.db.select().from(notifications).where(and(eq(notifications.tenantId, f.tenantId), eq(notifications.kind, 'issue_moved')));
    expect(told.map(notice => notice.personId)).toEqual([f.both.personId]);

    // Only a manager of where it is now may move it out: a member of the group may not.
    await expect(f.preview(f.poolManager, root.id, { targetProjectId: f.poolId })).rejects.toMatchObject({ code: 'MANAGER_ROLE_REQUIRED' });
    await runtime.db.update(roleGrants).set({ roleKey: 'work.project-manager' }).where(and(
      eq(roleGrants.tenantId, f.tenantId), eq(roleGrants.personId, f.poolManager.personId), eq(roleGrants.resourceId, f.groupId),
    ));
    // Moved back, both take their old numbers again; what the group did not allow stays dropped.
    const { result: returned } = await f.move(f.poolManager, root.id, { targetProjectId: f.poolId });
    expect(returned).toMatchObject({ key: root.key, previousKey: 'GRP-1' });
    expect(await work().getIssue(f.poolManager, root.id)).toMatchObject({ projectId: f.poolId, key: root.key, labels: ['UI'], parentId: null });
    expect(await work().getIssue(f.poolManager, child.id)).toMatchObject({ key: child.key, parentId: root.id });
    const moves = await runtime.db.select().from(issueMoves).where(eq(issueMoves.tenantId, f.tenantId));
    expect(moves.map(row => [row.issueId, row.fromProjectId, row.fromNumber]).sort()).toEqual([[root.id, f.groupId, 1], [child.id, f.groupId, 2]].sort());
    expect((await work().queryIssues(f.poolManager, f.poolId, { search: 'GRP-1' })).items.map(item => item.id)).toEqual([root.id]);
  });

  it('keeps the stage when a manager of the target moves it, and moves back and out again with the same numbers', async () => {
    const f = await fixture();
    await runtime.db.update(roleGrants).set({ roleKey: 'work.project-manager' }).where(and(
      eq(roleGrants.tenantId, f.tenantId), eq(roleGrants.personId, f.poolManager.personId), eq(roleGrants.resourceId, f.groupId),
    ));
    const issue = await f.create('导出账单');
    const { result } = await f.move(f.poolManager, issue.id);
    expect(result.issue).toMatchObject({ status: 'backlog', statusName: '待规划', key: 'GRP-1' });
    // Back and out again: each project gives it the number it had there.
    await f.move(f.poolManager, issue.id, { targetProjectId: f.poolId });
    expect(await work().getIssue(f.poolManager, issue.id)).toMatchObject({ projectId: f.poolId, key: issue.key });
    await f.move(f.poolManager, issue.id);
    expect(await work().getIssue(f.poolManager, issue.id)).toMatchObject({ projectId: f.groupId, key: 'GRP-1' });
    expect((await work().queryIssues(f.poolManager, f.groupId, { search: issue.key })).items.map(item => item.id)).toEqual([issue.id]);
  });

  it('lists every reason it cannot move, refuses who may not move it, and refuses a stale check', async () => {
    const f = await fixture();
    const root = await f.create('待定的需求', { labels: ['UI'] });
    const child = await f.create('子项', { parentId: root.id });
    await work().freezeIssue(f.poolManager, child.id, { version: child.rowVersion, reason: '等待评审' });
    const blocked = await f.preview(f.poolManager, root.id);
    expect(blocked.blockers).toEqual([expect.objectContaining({ issueId: child.id, code: 'ISSUE_FROZEN' })]);
    await expect(f.move(f.poolManager, root.id)).rejects.toMatchObject({ code: 'ISSUE_MOVE_BLOCKED' });
    const frozen = await work().getIssue(f.poolManager, child.id);
    await work().unfreezeIssue(f.poolManager, child.id, { version: frozen.rowVersion });

    await expect(f.preview(f.dev, root.id)).rejects.toMatchObject({ code: 'MANAGER_ROLE_REQUIRED' });
    await expect(f.preview(f.groupManager, root.id)).rejects.toMatchObject({ code: 'PROJECT_ACCESS_DENIED' });
    await expect(work().previewIssueMove(f.poolManager, root.id, { targetProjectId: f.poolId })).rejects.toMatchObject({ code: 'ISSUE_MOVE_SAME_PROJECT' });

    const checked = await f.preview(f.poolManager, root.id);
    expect(checked.blockers).toEqual([]);
    // The target archives the label the item would keep: what was checked no longer holds.
    await runtime.db.update(projectLabels).set({ archived: true }).where(and(eq(projectLabels.tenantId, f.tenantId), eq(projectLabels.projectId, f.groupId)));
    await expect(commands().execute(f.poolManager, 'work.move_issue_to_project', {
      issueId: root.id, move: { targetProjectId: f.groupId, version: checked.version, previewHash: checked.previewHash },
    }, ui)).rejects.toMatchObject({ code: 'ISSUE_MOVE_PREVIEW_STALE' });
    expect(await work().getIssue(f.poolManager, root.id)).toMatchObject({ projectId: f.poolId, key: root.key });
  });

  it('is confirmed first when the Agent asks', async () => {
    const f = await fixture();
    const issue = await f.create('需要转给支付组');
    const checked = await f.preview(f.poolManager, issue.id);
    const input = { issueId: issue.id, move: { targetProjectId: f.groupId, version: checked.version, previewHash: checked.previewHash } };
    await expect(commands().execute(f.poolManager, 'work.move_issue_to_project', input, agent())).rejects.toMatchObject({ code: 'COMMAND_CONFIRMATION_REQUIRED' });
    const pending = await commands().prepare(f.poolManager, 'work.move_issue_to_project', input, agent());
    expect(pending).toMatchObject({ status: 'pending', summary: `把 ${issue.key}「需要转给支付组」从「缺陷池」移到「支付组」，进入「待分诊」` });
    const { result } = await commands().confirm<IssueMoveResult>(f.poolManager, pending.id);
    expect(result).toMatchObject({ key: 'GRP-1' });
  });
});
