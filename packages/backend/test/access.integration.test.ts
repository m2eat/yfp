import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  accessRoleMembers, accessRoles, auditEvents, closeRuntime, createRuntime, departments, memberships, people, projects,
  roleGrants, teams, tenants, type Runtime,
} from '@yfp/database';
import type { Actor } from '@yfp/contracts';
import { createBackend } from '../src/modules.js';
import type { AccessService } from '../src/access.js';
import type { AdministrationService } from '../src/administration.js';
import type { AuthService } from '../src/auth.js';
import type { AuthorizationService } from '../src/authorization.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

let runtime: Runtime;
let access: AccessService;
let administration: AdministrationService;
let auth: AuthService;
let authorization: AuthorizationService;
const tenantsToClean = new Set<string>();

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  const backend = createBackend(runtime);
  authorization = backend.get('authorization');
  access = backend.get('access');
  administration = backend.get('administration');
  auth = backend.get('auth');
}, 30_000);

afterEach(async () => {
  for (const tenantId of tenantsToClean) {
    await clearTestModuleState(runtime.db, tenantId);
    await runtime.db.delete(accessRoleMembers).where(eq(accessRoleMembers.tenantId, tenantId));
    await runtime.db.delete(accessRoles).where(eq(accessRoles.tenantId, tenantId));
    await runtime.db.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
    await runtime.db.update(people).set({ departmentId: null, managerId: null }).where(eq(people.tenantId, tenantId));
    await runtime.db.update(teams).set({ leaderId: null }).where(eq(teams.tenantId, tenantId));
    await runtime.db.delete(departments).where(eq(departments.tenantId, tenantId));
    await runtime.db.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
    await runtime.db.delete(memberships).where(eq(memberships.tenantId, tenantId));
    await runtime.db.delete(projects).where(eq(projects.tenantId, tenantId));
    await runtime.db.delete(people).where(eq(people.tenantId, tenantId));
    await runtime.db.delete(teams).where(eq(teams.tenantId, tenantId));
    await runtime.db.delete(tenants).where(eq(tenants.id, tenantId));
  }
  tenantsToClean.clear();
});

afterAll(async () => {
  if (runtime) await closeRuntime(runtime);
});

async function fixture() {
  const tenantId = randomUUID();
  const teamId = randomUUID();
  const projectId = randomUUID();
  const actor = (): Actor => ({ tenantId, personId: randomUUID() });
  const admin = actor(); const manager = actor(); const member = actor(); const head = actor(); const outsider = actor();
  tenantsToClean.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '角色租户', feishuTenantKey: `test_access_${tenantId}` });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '交付团队' });
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '支付项目' });
  await runtime.db.insert(people).values([
    { id: admin.personId, tenantId, name: '管理员' },
    { id: manager.personId, tenantId, name: '经理' },
    { id: member.personId, tenantId, name: '成员' },
    { id: head.personId, tenantId, name: '部门负责人' },
    { id: outsider.personId, tenantId, name: '外部门同事' },
  ]);
  await runtime.db.insert(memberships).values([
    { tenantId, projectId, personId: manager.personId },
    { tenantId, projectId, personId: member.personId },
  ]);
  await runtime.db.insert(roleGrants).values([
    organizationAdminGrant(tenantId, admin.personId),
    projectGrant(tenantId, manager.personId, projectId, 'manager'),
    projectGrant(tenantId, member.personId, projectId, 'member'),
  ]);
  const [rnd] = await runtime.db.insert(departments).values({ tenantId, appId: 'cli_test', feishuDepartmentId: 'od-rnd', name: '研发部', leaderId: head.personId }).returning();
  const [fe] = await runtime.db.insert(departments).values({ tenantId, appId: 'cli_test', feishuDepartmentId: 'od-fe', name: '前端组', parentId: rnd!.id }).returning();
  await runtime.db.update(people).set({ departmentId: fe!.id }).where(eq(people.id, member.personId));
  return { tenantId, teamId, projectId, admin, manager, member, head, outsider };
}

describe('role catalog and effective access', () => {
  it('derives roles from grants and organization facts without changing project access', async () => {
    const f = await fixture();
    expect((await access.effective(f.member)).roles.map(role => role.key)).toEqual(['work.project-member', 'identity.everyone']);
    expect(await access.effective(f.member)).toMatchObject({ capabilities: [] });
    expect((await access.effective(f.manager)).capabilities).toEqual(['automation.create', 'data.export', 'code.repository.connect']);
    expect((await access.effective(f.admin)).capabilities).toHaveLength(6);

    const head = await access.effective(f.head);
    expect(head.roles.find(role => role.key === 'identity.department-head')?.scopes).toEqual([{ type: 'identity.department', id: expect.any(String), name: '研发部' }]);
    expect(head.capabilities).toEqual(['agent.usage.read', 'data.export']);
    // A department head sees the people of the department and its sub-departments, nobody else.
    expect((await administration.directoryPeople(f.head, {})).map(person => person.name).sort()).toEqual(['成员', '部门负责人'].sort());

    await runtime.db.update(teams).set({ leaderId: f.member.personId }).where(eq(teams.id, f.teamId));
    expect((await access.effective(f.member)).roles.find(role => role.key === 'identity.team-lead')?.scopes[0]?.name).toBe('交付团队');
    expect((await auth.session(f.member, 'csrf')).capabilities).toEqual(['automation.create']);
  });

  it('shows each grant-held role the same way on the roles page and the authorization page', async () => {
    const f = await fixture();
    const catalog = (await access.listRoles(f.admin)).filter(role => role.grant);
    const registry = (await authorization.overview(f.admin)).roles;
    expect(catalog.map(role => ({ key: role.key, name: role.name, description: role.description, ...role.grant })))
      .toEqual(registry.map(role => ({ key: role.key, name: role.name, description: role.description, resourceType: role.resourceType, actions: role.actions })));
    expect(catalog.map(role => role.key)).toEqual(['identity.organization-admin', 'work.project-manager', 'work.project-member', 'reports.team-manager']);
  });

  it('lists each role\'s holders exactly as their own effective roles say', async () => {
    const f = await fixture();
    await runtime.db.update(teams).set({ leaderId: f.manager.personId }).where(eq(teams.id, f.teamId));
    // An expired grant and an archived project hold nothing.
    const archivedId = randomUUID();
    await runtime.db.insert(projects).values({ id: archivedId, tenantId: f.tenantId, teamId: f.teamId, name: '归档项目', archived: true });
    await runtime.db.insert(roleGrants).values([
      projectGrant(f.tenantId, f.outsider.personId, f.projectId, 'manager', { validUntil: new Date(Date.now() - 60_000).toISOString() }),
      projectGrant(f.tenantId, f.outsider.personId, archivedId, 'member'),
    ]);
    const custom = await access.createRole(f.admin, { name: '审计员', description: '', capabilities: ['audit.read'] });
    await access.addMember(f.admin, custom.key, { personId: f.outsider.personId });

    const everyone = [f.admin, f.manager, f.member, f.head, f.outsider];
    const effective = await Promise.all(everyone.map(async person => ({ person, roles: (await access.effective(person)).roles })));
    for (const role of await access.listRoles(f.admin)) {
      const expected = effective.flatMap(({ person, roles }) => {
        const held = roles.find(candidate => candidate.key === role.key);
        return held ? [{ personId: person.personId, scopes: held.scopes.map(scope => scope.name).sort() }] : [];
      }).sort((left, right) => left.personId.localeCompare(right.personId));
      const actual = (await access.roleHolders(f.admin, role.key))
        .map(holder => ({ personId: holder.personId, scopes: [...holder.scopes].sort() }))
        .sort((left, right) => left.personId.localeCompare(right.personId));
      expect(actual, role.key).toEqual(expected);
    }
  });

  it('lets administrators tune built-in roles and assign custom roles', async () => {
    const f = await fixture();
    await expect(access.updateRole(f.admin, 'identity.organization-admin', { version: 0, capabilities: [] }))
      .rejects.toMatchObject({ code: 'ACCESS_ROLE_FIXED' });
    await expect(access.updateRole(f.manager, 'identity.everyone', { version: 0, capabilities: ['data.export'] }))
      .rejects.toMatchObject({ code: 'ORG_ADMIN_REQUIRED' });
    const everyone = await access.updateRole(f.admin, 'identity.everyone', { version: 0, capabilities: ['data.export'] });
    expect(everyone).toMatchObject({ version: 1, capabilities: ['data.export'] });
    await expect(access.updateRole(f.admin, 'identity.everyone', { version: 0, capabilities: [] }))
      .rejects.toMatchObject({ code: 'ACCESS_ROLE_VERSION_CONFLICT' });
    expect((await access.effective(f.outsider)).capabilities).toEqual(['data.export']);

    const directoryRole = await access.createRole(f.admin, { name: 'HRBP', description: '人事伙伴', capabilities: ['directory.read_all'] });
    await expect(access.createRole(f.admin, { name: 'HRBP', description: '', capabilities: [] })).rejects.toMatchObject({ code: 'ACCESS_ROLE_NAME_TAKEN' });
    await expect(access.addMember(f.admin, 'identity.everyone', { personId: f.outsider.personId })).rejects.toMatchObject({ code: 'ACCESS_ROLE_NOT_ASSIGNABLE' });
    expect((await administration.directoryPeople(f.outsider, {})).map(person => person.name)).toEqual(['外部门同事']);
    await access.addMember(f.admin, directoryRole.key, { personId: f.outsider.personId });
    expect((await administration.directoryPeople(f.outsider, {}))).toHaveLength(5);
    expect((await access.roleHolders(f.admin, directoryRole.key)).map(holder => holder.name)).toEqual(['外部门同事']);

    await access.updateRole(f.admin, directoryRole.key, { version: directoryRole.version, archived: true, capabilities: ['directory.read_all'] });
    expect((await access.effective(f.outsider)).roles.map(role => role.key)).not.toContain(directoryRole.key);
    const roles = await access.listRoles(f.admin);
    expect(roles.find(role => role.key === directoryRole.key)).toMatchObject({ archived: true, holderCount: 1 });
    expect(roles.find(role => role.key === 'work.project-manager')).toMatchObject({ holderCount: 1, editable: true });
  });
});
