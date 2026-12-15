import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeRuntime, createRuntime, memberships, people, projects, roleGrants, teams, tenants, type Runtime } from '@yfp/database';
import type { Actor, OrgSetupApplyResultView, OrgSetupManifestInput, OrgSetupPlanView } from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

let runtime: Runtime;
let backend: BackendAssembly;
const fixtureTenants = new Set<string>();

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') throw new Error('Use isolated /yfp_test');
  process.env.FEISHU_APP_ID ??= 'cli_org_setup_test';
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  backend = createBackend(runtime);
}, 30_000);

afterEach(async () => {
  for (const tenantId of fixtureTenants) await cleanupTenant(tenantId);
  fixtureTenants.clear();
});

afterAll(async () => { if (runtime) await closeRuntime(runtime); });

/** Deletes every row of the tenant, retrying tables whose rows other tables still reference. */
async function cleanupTenant(tenantId: string): Promise<void> {
  await clearTestModuleState(runtime.db, tenantId);
  const { rows } = await runtime.pool.query<{ table_name: string }>(
    `select table_name from information_schema.columns where table_schema='public' and column_name='tenant_id' and table_name <> 'tenants'`,
  );
  let pending = rows.map(row => row.table_name);
  for (let pass = 0; pass < 10 && pending.length > 0; pass += 1) {
    const failed: string[] = [];
    for (const table of pending) {
      try { await runtime.pool.query(`delete from "${table}" where tenant_id=$1`, [tenantId]); } catch { failed.push(table); }
    }
    pending = failed;
  }
  await runtime.pool.query('delete from tenants where id=$1', [tenantId]).catch(() => undefined);
}

async function fixture() {
  const tenantId = randomUUID();
  fixtureTenants.add(tenantId);
  const admin: Actor = { tenantId, personId: randomUUID() };
  const colleague: Actor = { tenantId, personId: randomUUID() };
  const outsider: Actor = { tenantId, personId: randomUUID() };
  const teamId = randomUUID();
  const legacyId = randomUUID();
  await runtime.db.insert(tenants).values({ id: tenantId, name: '初始化测试', feishuTenantKey: `org_setup_${tenantId}`, timezone: 'Asia/Shanghai' });
  await runtime.db.insert(people).values([
    { id: admin.personId, tenantId, name: '管理员' },
    { id: colleague.personId, tenantId, name: '王五', jobTitle: '工程师' },
    { id: outsider.personId, tenantId, name: '外部负责人' },
  ]);
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '既有团队' });
  // A project the administrator does not belong to, run by someone else.
  await runtime.db.insert(projects).values({ id: legacyId, tenantId, teamId, name: '既有项目', key: 'OLD' });
  await runtime.db.insert(memberships).values({ tenantId, projectId: legacyId, personId: outsider.personId });
  await runtime.db.insert(roleGrants).values([
    organizationAdminGrant(tenantId, admin.personId),
    projectGrant(tenantId, outsider.personId, legacyId, 'manager'),
  ]);
  return { tenantId, admin, colleague, outsider, legacyId };
}

const commands = () => backend.get('commands');
const plan = (actor: Actor, manifest: OrgSetupManifestInput) => commands().query<OrgSetupPlanView>(actor, 'identity.plan_org_setup', { manifest });
const apply = async (actor: Actor, manifest: OrgSetupManifestInput, planHash: string) =>
  (await commands().execute<OrgSetupApplyResultView>(actor, 'identity.apply_org_setup', { manifest, planHash }, { kind: 'ui' })).result;

const newcomer = 'ou_org_setup_newcomer';

function manifest(): OrgSetupManifestInput {
  return {
    positions: [{ name: '后端工程师', defaultDuties: ['executor', 'reviewer'], skills: ['Go'] }, { name: '测试工程师', defaultDuties: ['tester'] }],
    grades: [{ name: 'P5', rank: 5 }, { name: 'P6', rank: 6, description: '高级' }],
    people: [
      { person: newcomer, name: '新同事', jobTitle: '测试', position: '测试工程师', grade: 'P5', manager: '王五' },
      { person: '王五', position: '后端工程师', grade: 'P6', skills: ['Go', 'PostgreSQL'] },
    ],
    teams: [{ name: '平台组', leader: '王五' }],
    projects: [
      {
        key: 'PAYAPI', name: '支付接口', team: '平台组', parent: 'PAY',
        members: [{ person: '王五', role: 'member', duties: ['executor', 'reviewer'] }],
        modules: [{ name: '网关', owner: '王五', reviewer: '王五', repoPaths: ['services/gateway/'] }],
      },
      {
        key: 'PAY', name: '支付中台', team: '平台组', status: 'planning', lead: '王五', goal: '统一支付',
        members: [
          { person: '王五', role: 'manager', includeDescendants: true },
          { person: newcomer, role: 'member', duties: ['tester'] },
        ],
        freeLabels: false,
        labels: [{ name: 'iOS', color: 'blue', group: '端' }, { name: 'Web', color: 'green', group: '端' }],
        milestones: [{ name: 'V1.0', dueDate: '2027-03-01' }],
      },
    ],
  };
}

describe('organization setup manifests', () => {
  it('plans, applies once and then has nothing left to do; its own export plans clean', async () => {
    const { admin, colleague } = await fixture();
    const first = await plan(admin, manifest());
    expect(first.problems).toEqual([]);
    expect(first.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(first.counts).toMatchObject({
      position: { create: 2 }, grade: { create: 2 }, person: { create: 1, update: 2 }, team: { create: 1 }, project: { create: 2 },
      label: { create: 2 }, label_settings: { update: 1 }, milestone: { create: 1 }, module: { create: 1 },
    });
    // The parent comes first although the manifest lists the child first.
    const projectSteps = first.steps.filter(step => step.entity === 'project').map(step => step.key);
    expect(projectSteps).toEqual(['PAY', 'PAYAPI']);

    const result = await apply(admin, manifest(), first.planHash!);
    expect(result).toMatchObject({ status: 'applied', done: first.steps.length, failed: null });

    const administration = backend.get('administration');
    const projectsNow = await administration.listProjects(admin);
    const pay = projectsNow.find(project => project.key === 'PAY')!;
    const child = projectsNow.find(project => project.key === 'PAYAPI')!;
    expect(pay).toMatchObject({ name: '支付中台', status: 'planning', leadId: colleague.personId, goal: '统一支付' });
    expect(child.parentId).toBe(pay.id);
    const members = await administration.listMembers(admin, pay.id);
    expect(members.map(member => [member.name, member.role]).sort()).toEqual([['新同事', 'member'], ['王五', 'manager'], ['管理员', 'manager']]);
    const work = backend.get('work');
    expect((await work.getLabelLibrary(admin, pay.id)).labels.map(label => [label.name, label.group])).toEqual(expect.arrayContaining([['iOS', '端'], ['Web', '端']]));
    expect((await work.getLabelLibrary(admin, pay.id)).freeLabels).toBe(false);
    expect((await work.listModules(admin, child.id))[0]).toMatchObject({ name: '网关', ownerId: colleague.personId, reviewerId: colleague.personId });
    const people = await administration.listPeople(admin, 1);
    expect(people.items.find(person => person.openId === newcomer)).toMatchObject({ name: '新同事', positionName: '测试工程师', gradeName: 'P5', managerId: colleague.personId });

    const again = await plan(admin, manifest());
    expect(again.steps).toEqual([]);
    expect(again.summary).toContain('无需变更');

    const exported = await commands().query<OrgSetupManifestInput>(admin, 'identity.export_org_setup', {});
    expect(exported.projects!.find(project => project.key === 'PAY')!.labels).toHaveLength(2);
    // The existing project the administrator cannot open comes without its configuration.
    expect(exported.projects!.find(project => project.key === 'OLD')!.labels).toBeUndefined();
    const roundTrip = await plan(admin, exported);
    expect(roundTrip.problems).toEqual([]);
    expect(roundTrip.steps).toEqual([]);
  });

  it('refuses a plan the organization has moved away from', async () => {
    const { admin } = await fixture();
    const reviewed = await plan(admin, { positions: [{ name: '前端工程师' }] });
    await backend.get('administration').createPosition(admin, { name: '前端工程师', description: '', defaultDuties: [], skills: [], sortOrder: 0 });
    await expect(apply(admin, { positions: [{ name: '前端工程师' }] }, reviewed.planHash!)).rejects.toMatchObject({ code: 'ORG_SETUP_PLAN_STALE' });
  });

  it('lists every problem and cannot be applied while it has any', async () => {
    const { admin, tenantId } = await fixture();
    await runtime.db.insert(people).values({ tenantId, name: '王五' });
    const result = await plan(admin, {
      people: [{ person: '王五', jobTitle: '重名' }, { person: '查无此人', jobTitle: 'x' }, { person: 'ou_brand_new' }],
      projects: [
        { key: 'NEW', name: '缺团队' },
        { key: 'NEW2', name: '新项目', team: '不存在的团队' },
        { key: 'OLD', labels: [{ name: '无权修改' }] },
      ],
    });
    expect(result.planHash).toBeNull();
    expect(result.problems.map(problem => problem.path)).toEqual([
      'people[2].name', 'people[0].person', 'people[1].person', 'projects[0]', 'projects[1].team', 'projects[2]',
    ]);
    expect(result.problems.find(problem => problem.path === 'projects[2]')!.message).toContain('项目管理员');
    await expect(apply(admin, { projects: [{ key: 'NEW', name: '缺团队' }] }, '0'.repeat(64))).rejects.toMatchObject({ code: 'ORG_SETUP_INVALID' });
  });

  it('stops an administrator from adding themselves while another administrator could', async () => {
    const { tenantId, admin, colleague } = await fixture();
    await runtime.db.insert(roleGrants).values(organizationAdminGrant(tenantId, colleague.personId));
    const manifest: OrgSetupManifestInput = { projects: [{ key: 'OLD', members: [{ person: '管理员', role: 'manager' }], milestones: [{ name: '上线', dueDate: '2027-01-15' }] }] };
    const reviewed = await plan(admin, manifest);
    expect(reviewed.planHash).toBeNull();
    expect(reviewed.problems.map(problem => problem.path)).toEqual(['projects[0].members[0].person', 'projects[0]']);
    expect(reviewed.problems[0]!.message).toContain('不能给自己授予项目权限');
  });

  it('lets the administrator take a project over in the same manifest before configuring it', async () => {
    const { admin, legacyId } = await fixture();
    const manifest: OrgSetupManifestInput = { projects: [{ key: 'OLD', members: [{ person: '管理员', role: 'manager' }], milestones: [{ name: '上线', dueDate: '2027-01-15' }] }] };
    const reviewed = await plan(admin, manifest);
    expect(reviewed.problems).toEqual([]);
    expect(await apply(admin, manifest, reviewed.planHash!)).toMatchObject({ status: 'applied', done: 2 });
    expect((await backend.get('work').listMilestones(admin, legacyId)).map(milestone => milestone.name)).toEqual(['上线']);
  });

  it('is only for organization administrators', async () => {
    const { colleague } = await fixture();
    expect(await backend.get('orgSetup').available(colleague)).toBe(false);
    await expect(plan(colleague, {})).rejects.toMatchObject({ code: 'ORG_ADMIN_REQUIRED' });
    await expect(commands().query(colleague, 'identity.export_org_setup', {})).rejects.toMatchObject({ code: 'ORG_ADMIN_REQUIRED' });
  });

  it('is only prepared when an Agent asks, and runs once the administrator confirms', async () => {
    const { admin } = await fixture();
    const input = { positions: [{ name: '产品经理' }], grades: [{ name: 'M1', rank: 20 }] };
    const reviewed = await plan(admin, input);
    const via = { kind: 'agent' as const, run: { id: randomUUID(), token: randomUUID() } };
    await expect(commands().execute(admin, 'identity.apply_org_setup', { manifest: input, planHash: reviewed.planHash }, via))
      .rejects.toMatchObject({ code: 'COMMAND_CONFIRMATION_REQUIRED' });
    const pending = await commands().prepare(admin, 'identity.apply_org_setup', { manifest: input, planHash: reviewed.planHash }, via);
    expect(pending.status).toBe('pending');
    expect(pending.summary).toContain('新建岗位「产品经理」');
    expect((await backend.get('administration').listPositions(admin)).map(position => position.name)).not.toContain('产品经理');
    const { result } = await commands().confirm<OrgSetupApplyResultView>(admin, pending.id);
    expect(result).toMatchObject({ status: 'applied', done: 2 });
    expect((await backend.get('administration').listPositions(admin)).map(position => position.name)).toContain('产品经理');
  });

  it('stops at the first failing step and reports how far it got', async () => {
    const { admin } = await fixture();
    // Demoting the only manager is refused by the membership rules, after the position before it was created.
    const input: OrgSetupManifestInput = { positions: [{ name: '运维工程师' }], projects: [{ key: 'OLD', members: [{ person: '外部负责人', role: 'member' }] }] };
    const reviewed = await plan(admin, input);
    expect(reviewed.problems).toEqual([]);
    const result = await apply(admin, input, reviewed.planHash!);
    expect(result).toMatchObject({ status: 'partial', done: 1, total: 2, failed: { step: { entity: 'member', project: 'OLD' } } });
    expect(result.summary).toContain('完成 1/2 步后停止');
    expect((await plan(admin, input)).steps.map(step => step.entity)).toEqual(['member']);
  });
});
