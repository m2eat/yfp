import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  auditEvents, closeRuntime, createRuntime, departments, directoryProfiles, directorySyncStates, externalIdentities,
  people, roleGrants, tenants, type Runtime,
} from '@yfp/database';
import type { Actor } from '@yfp/contracts';
import { DirectoryService } from '../src/directory.js';
import { AdministrationService } from '../src/administration.js';
import { NotificationService } from '../src/notifications.js';
import { WorkService } from '../src/work.js';
import { organizationAdminGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';
import { runModuleJobForTest } from './module-job-fixtures.js';

const sdk = vi.hoisted(() => ({ scope: vi.fn(), departmentUsers: vi.fn(), user: vi.fn(), department: vi.fn(), children: vi.fn() }));
vi.mock('@larksuiteoapi/node-sdk', async importOriginal => {
  const actual = await importOriginal<typeof import('@larksuiteoapi/node-sdk')>();
  return {
    ...actual,
    Client: class {
      contact = {
        scope: { list: sdk.scope },
        department: { get: sdk.department, children: sdk.children },
        user: { findByDepartment: sdk.departmentUsers, get: sdk.user },
      };
    },
  };
});

let runtime: Runtime;
let directory: DirectoryService;
let administration: AdministrationService;
let actor: Actor;

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
}, 30_000);

beforeEach(async () => {
  vi.resetAllMocks();
  const tenantKey = `directory_${randomUUID()}`;
  vi.stubEnv('FEISHU_APP_ID', 'cli_directory_regression');
  vi.stubEnv('FEISHU_APP_SECRET', 'directory-regression-secret');
  vi.stubEnv('FEISHU_TENANT_KEY', tenantKey);
  actor = { tenantId: randomUUID(), personId: randomUUID() };
  await runtime.db.insert(tenants).values({ id: actor.tenantId, name: 'Directory regression', feishuTenantKey: tenantKey });
  await runtime.db.insert(people).values({ id: actor.personId, tenantId: actor.tenantId, name: 'Directory administrator', active: true });
  await runtime.db.insert(roleGrants).values(organizationAdminGrant(actor.tenantId, actor.personId));
  const work = new WorkService(runtime, new NotificationService(runtime));
  directory = new DirectoryService(runtime);
  administration = new AdministrationService(runtime, work);
});

afterEach(async () => {
  if (actor && runtime) {
    await runtime.db.update(people).set({ departmentId: null, managerId: null }).where(eq(people.tenantId, actor.tenantId));
    await runtime.db.delete(departments).where(eq(departments.tenantId, actor.tenantId));
    await runtime.db.delete(auditEvents).where(eq(auditEvents.tenantId, actor.tenantId));
    await runtime.db.delete(directoryProfiles).where(eq(directoryProfiles.tenantId, actor.tenantId));
    await runtime.db.delete(directorySyncStates).where(eq(directorySyncStates.tenantId, actor.tenantId));
    await runtime.db.delete(externalIdentities).where(eq(externalIdentities.tenantId, actor.tenantId));
    await runtime.db.delete(roleGrants).where(eq(roleGrants.tenantId, actor.tenantId));
    await clearTestModuleState(runtime.db, actor.tenantId);
    await runtime.db.delete(people).where(eq(people.tenantId, actor.tenantId));
    await runtime.db.delete(tenants).where(eq(tenants.id, actor.tenantId));
  }
  vi.unstubAllEnvs();
});

afterAll(async () => {
  if (runtime) await closeRuntime(runtime);
});

async function runRequestedDirectoryJob(): Promise<void> {
  const [state] = await runtime.db.select({ jobId: directorySyncStates.jobId }).from(directorySyncStates)
    .where(eq(directorySyncStates.tenantId, actor.tenantId));
  if (!state?.jobId) throw new Error('Directory request did not persist its job identity');
  await runModuleJobForTest(runtime, 'directory-sync', {}, () => directory.processDirectorySync(), undefined, state.jobId);
}

describe('Feishu directory imports', () => {
  it('fails project integrations closed without Work', async () => {
    await expect(directory.getProjectIntegration(actor, randomUUID()))
      .rejects.toMatchObject({ code: 'WORK_NOT_AVAILABLE', status: 503 });
  });

  it('imports the nested single-user response and updates the same identity without duplicating or promoting it', async () => {
    const source = {
      user_id: 'employee-1', open_id: 'ou_directory_employee', name: 'Synced employee', job_title: 'Engineer',
      department_ids: ['od-team'], status: { is_activated: true }, is_tenant_manager: true,
    };
    sdk.scope.mockResolvedValue({ code: 0, data: { department_ids: ['od-team'], user_ids: [source.user_id], has_more: false } });
    sdk.departmentUsers.mockImplementation(async () => ({ code: 0, data: { items: [source], has_more: false } }));
    sdk.user.mockImplementation(async () => ({ code: 0, data: { user: source } }));

    await directory.requestSync(actor);
    await runRequestedDirectoryJob();
    expect(await directory.getStatus(actor)).toMatchObject({ status: 'succeeded', coverageComplete: true, observedUsers: 1 });
    const imported = await administration.listPeople(actor, 1, 'Synced employee');
    expect(imported.total).toBe(1);
    expect(imported.items[0]).toMatchObject({ name: 'Synced employee', jobTitle: 'Engineer', openId: source.open_id, active: true, isAdmin: false });
    const personId = imported.items[0].id;
    await runtime.db.update(people).set({ skills: ['TypeScript'], responsibilities: 'Keep local responsibilities' }).where(eq(people.id, personId));

    source.name = 'Updated employee';
    source.job_title = 'Senior engineer';
    await directory.requestSync(actor);
    await runRequestedDirectoryJob();
    const updated = await administration.listPeople(actor, 1);
    expect(updated.total).toBe(2);
    expect(updated.items.find(person => person.id === personId)).toMatchObject({
      name: 'Updated employee', jobTitle: 'Senior engineer', openId: source.open_id,
      skills: ['TypeScript'], responsibilities: 'Keep local responsibilities', isAdmin: false,
    });
    expect(updated.items.find(person => person.id === actor.personId)).toMatchObject({ active: true, isAdmin: true });
  });
  it('keeps the imported internal identity when its external directory scope later becomes unavailable', async () => {
    const source = {
      user_id: `employee-${randomUUID()}`,
      open_id: `ou_directory_loss_${randomUUID().replaceAll('-', '')}`,
      name: 'Retained internal employee',
      job_title: 'Engineer',
      department_ids: ['od-team'],
      status: { is_activated: true },
    };
    sdk.scope.mockResolvedValue({ code: 0, data: { department_ids: ['od-team'], user_ids: [source.user_id], has_more: false } });
    sdk.departmentUsers.mockResolvedValue({ code: 0, data: { items: [source], has_more: false } });
    sdk.user.mockResolvedValue({ code: 0, data: { user: source } });

    await directory.requestSync(actor);
    await runRequestedDirectoryJob();
    const [beforeProfile] = await runtime.db.select({
      personId: directoryProfiles.personId,
      lastSeenAt: directoryProfiles.lastSeenAt,
    }).from(directoryProfiles).where(eq(directoryProfiles.openId, source.open_id));
    if (!beforeProfile) throw new Error('Directory import did not retain its profile');
    const [beforePerson] = await runtime.db.select({
      active: people.active,
      name: people.name,
    }).from(people).where(eq(people.id, beforeProfile.personId));

    sdk.scope.mockRejectedValueOnce(new Error('directory scope unavailable'));
    await directory.requestSync(actor);
    await runRequestedDirectoryJob();

    expect(await directory.getStatus(actor)).toMatchObject({ status: 'failed', coverageComplete: false });
    expect(await runtime.db.select({
      personId: directoryProfiles.personId,
      lastSeenAt: directoryProfiles.lastSeenAt,
    }).from(directoryProfiles).where(eq(directoryProfiles.openId, source.open_id))).toEqual([beforeProfile]);
    expect(await runtime.db.select({
      active: people.active,
      name: people.name,
    }).from(people).where(eq(people.id, beforeProfile.personId))).toEqual([beforePerson]);
  });


  describe('department tree and reporting line', () => {
    const user = (userId: string, name: string, departmentIds: string[], leaderUserId?: string) => ({
      user_id: userId, open_id: `ou_${userId}_${randomUUID().replaceAll('-', '')}`, name, job_title: '',
      department_ids: departmentIds, status: { is_activated: true }, ...(leaderUserId ? { leader_user_id: leaderUserId } : {}),
    });
    const head = user('head', 'Head of R&D', ['od-root']);
    const lead = user('lead', 'Frontend lead', ['od-fe'], 'head');
    const dev = user('dev', 'Frontend developer', ['od-fe'], 'lead');

    function mockTree(withChildren: boolean) {
      sdk.scope.mockResolvedValue({ code: 0, data: { department_ids: ['od-root'], user_ids: [], has_more: false } });
      sdk.department.mockResolvedValue({ code: 0, data: { department: { open_department_id: 'od-root', name: 'R&D', leader_user_id: 'head' } } });
      sdk.children.mockResolvedValue({ code: 0, data: { has_more: false, items: withChildren
        ? [{ open_department_id: 'od-fe', name: 'Frontend', parent_department_id: 'od-root', leader_user_id: 'lead', order: '2' }]
        : [] } });
      sdk.departmentUsers.mockImplementation(async ({ params }: { params: { department_id: string } }) => ({
        code: 0,
        data: { has_more: false, items: params.department_id === 'od-root' ? [head] : withChildren ? [lead, dev] : [] },
      }));
    }

    async function sync() {
      await directory.requestSync(actor);
      await runRequestedDirectoryJob();
    }

    async function person(name: string) {
      const page = await administration.listPeople(actor, 1, name);
      const found = page.items.find(item => item.name === name);
      if (!found) throw new Error(`${name} was not imported`);
      return found;
    }

    function updateInput(view: Awaited<ReturnType<typeof person>>, manager: { mode: 'directory' } | { mode: 'manual'; personId: string | null }) {
      return {
        version: view.rowVersion, name: view.name, jobTitle: view.jobTitle, skills: view.skills,
        responsibilities: view.responsibilities, isAdmin: view.isAdmin, active: view.active, acknowledgeOutstanding: false, manager,
      };
    }

    it('imports sub-departments, their leaders and each person\'s direct manager', async () => {
      mockTree(true);
      await sync();
      expect(await directory.getStatus(actor)).toMatchObject({ status: 'succeeded', error: null, observedDepartments: 2, observedUsers: 3 });

      const tree = await administration.listDepartments(actor);
      const root = tree.find(department => department.name === 'R&D');
      expect(tree.find(department => department.name === 'Frontend')).toMatchObject({
        parentId: root?.id, leaderName: 'Frontend lead', memberCount: 2, active: true,
      });
      expect(root).toMatchObject({ parentId: null, leaderName: 'Head of R&D', memberCount: 1 });
      expect(await person('Frontend developer')).toMatchObject({
        departmentName: 'Frontend', managerName: 'Frontend lead', managerSource: 'directory',
      });
      expect(await person('Frontend lead')).toMatchObject({ managerName: 'Head of R&D' });

      mockTree(false);
      await sync();
      expect((await administration.listDepartments(actor)).find(department => department.name === 'Frontend')?.active).toBe(false);
    });

    it('keeps a hand-picked manager across syncs, refuses cycles and can follow Feishu again', async () => {
      mockTree(true);
      await sync();
      const head = await person('Head of R&D');
      const developer = await administration.updatePerson(
        actor, (await person('Frontend developer')).id, updateInput(await person('Frontend developer'), { mode: 'manual', personId: head.id }),
      );
      expect(developer).toMatchObject({ managerName: 'Head of R&D', managerSource: 'manual' });

      await sync();
      expect(await person('Frontend developer')).toMatchObject({ managerName: 'Head of R&D', managerSource: 'manual' });

      await expect(administration.updatePerson(actor, head.id, updateInput(head, { mode: 'manual', personId: developer.id })))
        .rejects.toMatchObject({ code: 'MANAGER_CYCLE' });
      await expect(administration.updatePerson(actor, head.id, updateInput(head, { mode: 'manual', personId: head.id })))
        .rejects.toMatchObject({ code: 'INVALID_MANAGER' });

      const restored = await administration.updatePerson(actor, developer.id, updateInput(await person('Frontend developer'), { mode: 'directory' }));
      expect(restored).toMatchObject({ managerName: 'Frontend lead', managerSource: 'directory' });
    });

    it('still syncs direct members when the department tree cannot be read', async () => {
      mockTree(true);
      sdk.department.mockRejectedValue(new Error('no department scope'));
      await sync();
      expect(await directory.getStatus(actor)).toMatchObject({ status: 'succeeded', observedUsers: 1 });
      expect((await directory.getStatus(actor)).error).toContain('未能读取部门结构');
      expect(await administration.listDepartments(actor)).toEqual([]);
      expect(await person('Head of R&D')).toMatchObject({ departmentName: null, managerName: null });
    });
  });
});
