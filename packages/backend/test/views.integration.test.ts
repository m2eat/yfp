import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeRuntime, createRuntime, issues, memberships, people, projects, roleGrants, savedViews, teams, tenants, type Runtime } from '@yfp/database';
import { and, eq, sql } from 'drizzle-orm';
import { issueFiltersFromViewQuery, viewQuerySchema, type Actor, type IssueView, type SavedViewView } from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import { projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

let runtime: Runtime;
let backend: BackendAssembly;
const fixtureTenants = new Set<string>();
const cleanupTables = [
  'command_activities', 'saved_views', 'audit_events', 'issue_status_changes', 'issue_dependencies', 'issues', 'milestones', 'project_modules',
  'role_grants', 'memberships', 'projects', 'people', 'teams',
];

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') throw new Error('Use isolated /yfp_test');
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  backend = createBackend(runtime);
}, 30_000);
afterEach(async () => {
  for (const tenantId of fixtureTenants) {
    await clearTestModuleState(runtime.db, tenantId);
    for (const table of cleanupTables) await runtime.pool.query(`delete from ${table} where tenant_id=$1`, [tenantId]).catch(() => undefined);
    await runtime.pool.query('delete from tenants where id=$1', [tenantId]).catch(() => undefined);
  }
  fixtureTenants.clear();
});
afterAll(async () => { if (runtime) await closeRuntime(runtime); });

const work = () => backend.get('work');
const views = () => backend.get('views');
const commands = () => backend.get('commands');
const agent = () => ({ kind: 'agent' as const, run: { id: randomUUID(), token: randomUUID() } });
const ui = { kind: 'ui' as const };

async function fixture() {
  const tenantId = randomUUID(), teamId = randomUUID();
  fixtureTenants.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '视图测试', feishuTenantKey: `views_${tenantId}`, timezone: 'Asia/Shanghai' });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '视图团队' });
  const person = async (name: string): Promise<Actor> => {
    const personId = randomUUID();
    await runtime.db.insert(people).values({ id: personId, tenantId, name });
    return { tenantId, personId };
  };
  const manager = await person('项目负责人');
  const member = await person('项目成员');
  const outsider = await person('其他人');
  const project = async (name: string) => {
    const projectId = randomUUID();
    await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name });
    await join(manager, projectId, 'manager');
    return projectId;
  };
  const join = async (actor: Actor, projectId: string, role: 'manager' | 'member') => {
    await runtime.db.insert(memberships).values({ tenantId, projectId, personId: actor.personId, duties: ['executor', 'reviewer', 'acceptor'] });
    await runtime.db.insert(roleGrants).values(projectGrant(tenantId, actor.personId, projectId, role));
  };
  const leave = async (actor: Actor, projectId: string) => {
    await runtime.db.delete(roleGrants).where(and(eq(roleGrants.tenantId, tenantId), eq(roleGrants.personId, actor.personId), eq(roleGrants.resourceId, projectId)));
  };
  const alpha = await project('支付');
  const beta = await project('结算');
  await join(member, alpha, 'member');
  const issue = (projectId: string, title: string, extra: Record<string, unknown> = {}) => work().createIssue(manager, projectId, { title, ...extra });
  return { tenantId, manager, member, outsider, alpha, beta, join, leave, issue };
}

const ids = (items: IssueView[]) => items.map(item => item.id).sort();
const save = (actor: Actor, view: Record<string, unknown>, via: Parameters<ReturnType<typeof commands>['execute']>[3] = ui) =>
  commands().execute<SavedViewView>(actor, 'views.save', { view }, via);

describe('saved views', () => {
  it('runs a saved view to the same result as the same filters unsaved, and again after a refresh', async () => {
    const f = await fixture();
    const milestone = await work().createMilestone(f.manager, f.alpha, { name: '十二月版本', dueDate: '2026-12-31' });
    const module = await work().createModule(f.manager, f.alpha, { name: '收银台' });
    const hit = await f.issue(f.alpha, '收银台崩溃', { kind: 'bug', priority: 'urgent', milestoneId: milestone.id, moduleId: module.id });
    await f.issue(f.alpha, '收银台文案', { kind: 'feature', priority: 'urgent', milestoneId: milestone.id, moduleId: module.id });
    await f.issue(f.alpha, '其他缺陷', { kind: 'bug', priority: 'urgent' });
    const query = { kind: 'bug', priority: 'urgent', milestoneId: milestone.id, moduleId: module.id, creatorId: 'me', stages: ['triage', 'backlog'] };
    const source = { projectIds: [f.alpha], includeChildren: false };

    const adhoc = await views().run(f.manager, { source, query });
    expect(ids(adhoc.items)).toEqual([hit.id]);
    const { result: saved } = await save(f.manager, { scope: 'project', projectId: f.alpha, name: 'P0 缺陷', source, query });
    const first = await views().run(f.manager, { viewId: saved.id });
    const again = await views().run(f.manager, { viewId: saved.id });
    expect(ids(first.items)).toEqual(ids(adhoc.items));
    expect(ids(again.items)).toEqual(ids(adhoc.items));
    expect(first.view).toMatchObject({ id: saved.id, name: 'P0 缺陷', canEdit: true });

    // The same filters through the work item list of the project.
    const listed = await work().queryIssues(f.manager, f.alpha, issueFiltersFromViewQuery(viewQuerySchema.parse(query), f.manager.personId));
    expect(ids(listed.items)).toEqual(ids(adhoc.items));
  });

  it('filters by creator and date range, and sorts by priority', async () => {
    const f = await fixture();
    const own = await work().createIssue(f.member, f.alpha, { title: '成员提的问题', kind: 'bug' });
    const mine = await f.issue(f.alpha, '负责人建的', { priority: 'urgent', targetDate: '2026-11-15' });
    await f.issue(f.alpha, '十月的', { priority: 'low', targetDate: '2026-10-01' });
    const source = { projectIds: [f.alpha] };
    expect(ids((await views().run(f.manager, { source, query: { creatorId: f.member.personId } })).items)).toEqual([own.id]);
    expect(ids((await views().run(f.manager, { source, query: { date: { field: 'target', from: '2026-11-01', to: '2026-11-30' } } })).items)).toEqual([mine.id]);
    const today = new Date().toISOString().slice(0, 10);
    expect((await views().run(f.manager, { source, query: { date: { field: 'created', from: today } } })).total).toBe(3);
    const sorted = await views().run(f.manager, { source, query: { sort: 'priority' } });
    expect(sorted.items[0]!.id).toBe(mine.id);
  });

  it('reads each project with the viewer’s current right and names the projects it left out', async () => {
    const f = await fixture();
    const alphaIssue = await f.issue(f.alpha, '支付项');
    const betaIssue = await f.issue(f.beta, '结算项');
    const { result: view } = await save(f.manager, { scope: 'personal', name: '全景', source: { projectIds: [f.alpha, f.beta] } });
    expect(ids((await views().run(f.manager, { viewId: view.id })).items)).toEqual([alphaIssue.id, betaIssue.id].sort());

    await f.leave(f.manager, f.beta);
    const narrowed = await views().run(f.manager, { viewId: view.id });
    expect(ids(narrowed.items)).toEqual([alphaIssue.id]);
    expect(narrowed.skippedProjects).toEqual([{ projectId: f.beta, name: '结算', reason: 'no_access' }]);

    // A member reads all of the project, their own and others' work; "mine" is a filter. A project they are not in is skipped.
    await runtime.db.update(issues).set({ assigneeId: f.member.personId }).where(eq(issues.id, alphaIssue.id));
    const others = await f.issue(f.alpha, '别人的');
    const triage = await work().createIssue(f.member, f.alpha, { title: '成员提的待分诊', kind: 'bug' });
    const memberRun = await views().run(f.member, { source: { projectIds: [f.alpha, f.beta] }, query: {} });
    expect(ids(memberRun.items)).toEqual([alphaIssue.id, others.id, triage.id].sort());
    expect(memberRun.projects).toEqual([{ projectId: f.alpha, name: '支付' }]);
    expect(memberRun.skippedProjects.map(project => project.projectId)).toEqual([f.beta]);
    expect(ids((await views().run(f.member, { source: { projectIds: [f.alpha] }, query: { assigneeId: 'me' } })).items)).toEqual([alphaIssue.id]);

    // Saving a personal view over a project one cannot read is refused.
    await expect(save(f.member, { scope: 'personal', name: '越权', source: { projectIds: [f.beta] } })).rejects.toMatchObject({ code: 'VIEW_SOURCE_DENIED' });
  });

  it('lets only the owner change a personal view, and the creator or a project manager change a project view', async () => {
    const f = await fixture();
    const { result: personal } = await save(f.member, { scope: 'personal', name: '我的', source: { projectIds: [f.alpha] } });
    await expect(views().get(f.manager, personal.id)).rejects.toMatchObject({ code: 'VIEW_NOT_FOUND' });
    await expect(commands().execute(f.manager, 'views.update', { viewId: personal.id, changes: { version: 1, name: '改名' } }, ui))
      .rejects.toMatchObject({ code: 'VIEW_NOT_FOUND' });
    expect((await views().list(f.manager, { projectId: f.alpha })).map(view => view.id)).not.toContain(personal.id);

    const { result: shared } = await save(f.manager, { scope: 'project', projectId: f.alpha, name: '本迭代', source: { projectIds: [f.alpha] } });
    const seen = (await views().list(f.member, { projectId: f.alpha })).find(view => view.id === shared.id);
    expect(seen).toMatchObject({ canEdit: false, ownerName: '项目负责人' });
    await expect(commands().execute(f.member, 'views.update', { viewId: shared.id, changes: { version: 1, name: '成员改' } }, ui))
      .rejects.toMatchObject({ code: 'VIEW_EDIT_DENIED' });
    await expect(views().get(f.outsider, shared.id)).rejects.toMatchObject({ code: 'PROJECT_ACCESS_DENIED' });

    const { result: byMember } = await save(f.member, { scope: 'project', projectId: f.alpha, name: '成员建的', source: { projectIds: [f.alpha] } });
    const { result: renamed } = await commands().execute<SavedViewView>(f.member, 'views.update', { viewId: byMember.id, changes: { version: 1, name: '成员改名' } }, ui);
    const { result: byManager } = await commands().execute<SavedViewView>(f.manager, 'views.update', { viewId: byMember.id, changes: { version: renamed.rowVersion, description: '负责人补充' } }, ui);
    expect(byManager).toMatchObject({ name: '成员改名', description: '负责人补充', rowVersion: 3 });
    await expect(commands().execute(f.manager, 'views.update', { viewId: byMember.id, changes: { version: 1, name: '旧版本' } }, ui))
      .rejects.toMatchObject({ code: 'VIEW_VERSION_CONFLICT' });

    await expect(save(f.manager, { scope: 'project', projectId: f.alpha, name: '跨项目', source: { projectIds: [f.alpha, f.beta] } })).rejects.toThrow();
    await expect(commands().execute(f.manager, 'views.delete', { viewId: 'preset:open', delete: { version: 1 } }, ui)).rejects.toThrow();
    await expect(views().pin(f.manager, 'preset:open', { version: 1, pinned: false })).rejects.toMatchObject({ code: 'VIEW_PRESET_READONLY' });
  });

  it("shows on a project's view bar only the personal views reading that project alone", async () => {
    const f = await fixture();
    const { result: alone } = await save(f.manager, { scope: 'personal', name: '只看支付', source: { projectIds: [f.alpha] } });
    const { result: across } = await save(f.manager, { scope: 'personal', name: '跨项目全景', source: { projectIds: [f.alpha, f.beta] } });
    const onBar = (await views().list(f.manager, { projectId: f.alpha })).map(view => view.id);
    expect(onBar).toContain(alone.id);
    expect(onBar).not.toContain(across.id);
    expect((await views().list(f.manager)).map(view => view.id)).toEqual(expect.arrayContaining([alone.id, across.id]));
  });

  it('runs the built-in views for the viewer', async () => {
    const f = await fixture();
    const assigned = await f.issue(f.alpha, '分给成员');
    await runtime.db.update(issues).set({ assigneeId: f.member.personId, handlerRole: 'assignee', handlerId: f.member.personId }).where(eq(issues.id, assigned.id));
    await f.issue(f.alpha, '其他');
    const list = await views().list(f.member, { projectId: f.alpha });
    expect(list.slice(0, 3).map(view => view.name)).toEqual(['全部未结束', '我负责的', '待我处理']);
    expect(ids((await views().run(f.manager, { viewId: 'preset:mine', projectIds: [f.alpha] })).items)).toEqual([]);
    expect(ids((await views().run(f.member, { viewId: 'preset:handling', projectIds: [f.alpha] })).items)).toEqual([assigned.id]);
    expect((await views().run(f.manager, { viewId: 'preset:open' })).total).toBe(2);
  });

  it('undoes an Agent save, change, pin and delete', async () => {
    const f = await fixture();
    const source = { projectIds: [f.alpha] };
    const { result: created, activity: saved } = await save(f.manager, { scope: 'project', projectId: f.alpha, name: 'Agent 视图', source }, agent());
    expect(saved).toMatchObject({ command: 'views.save', undoable: true, summary: '保存项目视图「Agent 视图」' });
    await commands().undo(f.manager, saved.id);
    await expect(views().get(f.manager, created.id)).rejects.toMatchObject({ code: 'VIEW_NOT_FOUND' });

    const { result: view } = await save(f.manager, { scope: 'project', projectId: f.alpha, name: '原名', source, query: { kind: 'bug' } });
    const { activity: changed } = await commands().execute<SavedViewView>(f.manager, 'views.update', {
      viewId: view.id, changes: { version: view.rowVersion, name: '新名', query: { kind: 'task' } },
    }, agent());
    await commands().undo(f.manager, changed.id);
    expect(await views().get(f.manager, view.id)).toMatchObject({ name: '原名', query: { kind: 'bug' } });

    const current = await views().get(f.manager, view.id);
    const { result: pinned, activity: pin } = await commands().execute<SavedViewView>(f.manager, 'views.pin', {
      viewId: view.id, pin: { version: current.rowVersion, pinned: true, rank: 5 },
    }, agent());
    expect(pinned).toMatchObject({ pinned: true, rank: 5 });
    await commands().undo(f.manager, pin.id);
    expect(await views().get(f.manager, view.id)).toMatchObject({ pinned: false, rank: 0 });

    const before = await views().get(f.manager, view.id);
    const { activity: deleted } = await commands().execute(f.manager, 'views.delete', { viewId: view.id, delete: { version: before.rowVersion } }, agent());
    await expect(views().get(f.manager, view.id)).rejects.toMatchObject({ code: 'VIEW_NOT_FOUND' });
    await commands().undo(f.manager, deleted.id);
    expect(await views().get(f.manager, view.id)).toMatchObject({ name: '原名', query: { kind: 'bug' } });

    // A change made after the Agent's makes its undo stale.
    const latest = await views().get(f.manager, view.id);
    const { activity: renamed } = await commands().execute<SavedViewView>(f.manager, 'views.update', { viewId: view.id, changes: { version: latest.rowVersion, name: 'Agent 改' } }, agent());
    await commands().execute(f.manager, 'views.update', { viewId: view.id, changes: { version: latest.rowVersion + 1, name: '人工改' } }, ui);
    await expect(commands().undo(f.manager, renamed.id)).rejects.toMatchObject({ code: 'COMMAND_UNDO_STALE' });
    const [row] = await runtime.db.select().from(savedViews).where(eq(savedViews.id, view.id));
    expect(row).toMatchObject({ name: '人工改' });
  });

  it('keeps a fixed view to its listed items within its projects', async () => {
    const f = await fixture();
    const first = await f.issue(f.alpha, '第一项');
    await f.issue(f.alpha, '第二项');
    const other = await f.issue(f.beta, '别的项目');
    const { result: fixed } = await save(f.manager, { scope: 'personal', name: '手选', kind: 'fixed', source: { projectIds: [f.alpha] }, fixedIssueIds: [first.id] });
    expect(ids((await views().run(f.manager, { viewId: fixed.id })).items)).toEqual([first.id]);
    await expect(save(f.manager, { scope: 'personal', name: '越界', kind: 'fixed', source: { projectIds: [f.alpha] }, fixedIssueIds: [other.id] }))
      .rejects.toMatchObject({ code: 'VIEW_FIXED_ISSUE_OUTSIDE_SOURCE' });
    expect(await runtime.db.select({ count: sql<number>`count(*)::int` }).from(savedViews).where(eq(savedViews.tenantId, f.tenantId))).toEqual([{ count: 1 }]);
  });
});
