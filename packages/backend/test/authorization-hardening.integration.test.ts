import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  auditEvents, closeRuntime, createRuntime, memberships, people, projectModules, projects, roleGrants, teams, tenants, type Runtime,
} from '@yfp/database';
import type { Actor } from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import { OrganizationDirectoryService } from '../src/org-directory.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

let runtime: Runtime;
let backend: BackendAssembly;
const tenantsToClean = new Set<string>();

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  backend = createBackend(runtime);
}, 30_000);

afterEach(async () => {
  for (const tenantId of tenantsToClean) {
    await clearTestModuleState(runtime.db, tenantId);
    await runtime.db.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
    await runtime.db.delete(projectModules).where(eq(projectModules.tenantId, tenantId));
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

/** One project with a manager, a member and a member whose grant has lapsed; `admins` organization admins outside it. */
async function fixture(admins: number) {
  const tenantId = randomUUID();
  const teamId = randomUUID();
  const projectId = randomUUID();
  const actor = (): Actor => ({ tenantId, personId: randomUUID() });
  const adminActors = Array.from({ length: admins }, actor);
  const manager = actor();
  const member = actor();
  const lapsed = actor();
  tenantsToClean.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '授权租户', feishuTenantKey: `test_hardening_${tenantId}` });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '团队' });
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '项目' });
  await runtime.db.insert(people).values([
    ...adminActors.map((admin, index) => ({ id: admin.personId, tenantId, name: `管理员${index + 1}` })),
    { id: manager.personId, tenantId, name: '负责人' },
    { id: member.personId, tenantId, name: '成员' },
    { id: lapsed.personId, tenantId, name: '已过期成员' },
  ]);
  await runtime.db.insert(memberships).values([manager, member, lapsed].map(person => ({ tenantId, projectId, personId: person.personId })));
  await runtime.db.insert(roleGrants).values([
    ...adminActors.map(admin => organizationAdminGrant(tenantId, admin.personId)),
    projectGrant(tenantId, manager.personId, projectId, 'manager'),
    projectGrant(tenantId, member.personId, projectId, 'member'),
    projectGrant(tenantId, lapsed.personId, projectId, 'member', { validUntil: new Date(Date.now() - 60_000).toISOString() }),
  ]);
  return { tenantId, projectId, admins: adminActors, manager, member, lapsed };
}

describe('organization admins granting themselves project access', () => {
  it('refuses while another admin could grant it, and grants others as before', async () => {
    const f = await fixture(2);
    const [admin, other] = f.admins as [Actor, Actor];
    const administration = backend.get('administration');
    await expect(administration.setMember(admin, f.projectId, { personId: admin.personId, role: 'manager', expectedVersion: null }))
      .rejects.toMatchObject({ code: 'ADMIN_SELF_GRANT_DENIED', status: 403 });

    const added = await administration.setMember(admin, f.projectId, { personId: other.personId, role: 'manager', expectedVersion: null });
    // Once a project manager, the other admin changes their own membership as a manager would.
    await administration.setMember(other, f.projectId, {
      personId: other.personId, role: 'manager', expectedVersion: added.membershipVersion!, duties: ['executor', 'reviewer'],
    });
    await expect(backend.get('work').requireProject(admin, f.projectId)).rejects.toMatchObject({ code: 'PROJECT_ACCESS_DENIED' });
    expect((await backend.get('auth').session(admin, 'csrf')).soleAdmin).toBe(false);
  });

  it('lets the sole admin grant themselves and audits it as a self-grant', async () => {
    const f = await fixture(1);
    const [admin] = f.admins as [Actor];
    const administration = backend.get('administration');
    await expect(administration.setMember(admin, f.projectId, { personId: admin.personId, role: 'member', expectedVersion: null, selfGrantReason: '  ' }))
      .rejects.toMatchObject({ code: 'SELF_GRANT_REASON_REQUIRED', status: 400 });
    await administration.setMember(admin, f.projectId, {
      personId: admin.personId, role: 'member', expectedVersion: null, selfGrantReason: '排查线上故障',
    });
    await backend.get('work').requireProject(admin, f.projectId);
    expect((await backend.get('auth').session(admin, 'csrf')).soleAdmin).toBe(true);
    const [event] = await runtime.db.select().from(auditEvents)
      .where(and(eq(auditEvents.tenantId, f.tenantId), eq(auditEvents.action, 'project.member_added')));
    expect(event?.details).toMatchObject({ projectId: f.projectId, selfGrant: true, selfGrantReason: '排查线上故障' });
  });
});

describe('members whose project grant has lapsed', () => {
  it('cannot own a module', async () => {
    const f = await fixture(1);
    const work = backend.get('work');
    await expect(work.createModule(f.manager, f.projectId, { name: '支付', ownerId: f.lapsed.personId }))
      .rejects.toMatchObject({ code: 'MODULE_PERSON_NOT_MEMBER' });
    await expect(work.createModule(f.manager, f.projectId, { name: '支付', ownerId: f.member.personId }))
      .resolves.toMatchObject({ ownerId: f.member.personId });
  });

  it('no longer make each other visible in the directory', async () => {
    const f = await fixture(1);
    const directory = new OrganizationDirectoryService(runtime, backend.get('work'), backend.get('access'));
    const visible = (await directory.listPeople(f.member)).map(person => person.id);
    expect(visible).toContain(f.manager.personId);
    expect(visible).not.toContain(f.lapsed.personId);
  });
});
