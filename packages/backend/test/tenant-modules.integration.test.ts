import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  auditEvents,
  closeRuntime,
  createModuleManifest,
  createRuntime,
  moduleJobs,
  externalOperations,
  issues,
  memberships,
  people,
  projects,
  roleGrants,
  reports,
  reportRevisions,
  teams,
  tenantModuleBindings,
  tenantModuleGraphs,
  tenantModuleOperations,
  tenants,
  type Runtime,
} from '@yfp/database';
import { builtinModuleCatalog, modulePresetIds, type Actor, type ModuleControlCommand, type ModuleControlView, type ModuleOperationView } from '@yfp/contracts';
import { TenantModuleService } from '../src/tenant-modules.js';
import { WorkService } from '../src/work.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { backendModuleDefinitions, createBackend, createBackendManifest } from '../src/modules.js';
import { moduleTransaction, withModuleInvocation } from '../src/module-admission.js';
import { finalizeModuleJob } from '../src/module-job-worker.js';
import { authorizeExternalOperation, dispatchExternalOperation } from '../src/external-operations.js';
import { clearTestModuleState } from './module-fixtures.js';

const standardManifest = createBackendManifest(backendModuleDefinitions);
let runtime: Runtime;
let tenantModules: TenantModuleService;
const fixtureTenantIds = new Set<string>();
const ownedRuntimes = new Set<Runtime>();

type Fixture = {
  tenantId: string;
  admin: Actor;
  member: Actor;
};

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Tenant module tests require the isolated /yfp_test database');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL, { moduleManifest: standardManifest });
  tenantModules = new TenantModuleService(runtime, standardManifest);
}, 30_000);

async function createOwnedRuntime(moduleManifest: Runtime['moduleManifest']): Promise<Runtime> {
  const ownedRuntime = await createRuntime(process.env.TEST_DATABASE_URL, { moduleManifest });
  ownedRuntimes.add(ownedRuntime);
  return ownedRuntime;
}

afterEach(async () => {
  const runtimes = [...ownedRuntimes];
  ownedRuntimes.clear();
  for (const ownedRuntime of runtimes) await closeRuntime(ownedRuntime);
  const tenantIds = [...fixtureTenantIds];
  fixtureTenantIds.clear();
  for (const tenantId of tenantIds) await cleanupTenant(tenantId);
});

afterAll(async () => {
  if (runtime) await closeRuntime(runtime);
});

async function fixture(): Promise<Fixture> {
  const tenantId = randomUUID();
  const admin: Actor = { tenantId, personId: randomUUID() };
  const member: Actor = { tenantId, personId: randomUUID() };
  fixtureTenantIds.add(tenantId);
  await runtime.db.insert(tenants).values({
    id: tenantId,
    name: '模块控制验证租户',
    feishuTenantKey: `tenant_modules_${tenantId}`,
  });
  await runtime.db.insert(people).values([
    { id: admin.personId, tenantId, name: '组织管理员' },
    { id: member.personId, tenantId, name: '普通成员' },
  ]);
  await runtime.db.insert(roleGrants).values(organizationAdminGrant(tenantId, admin.personId));
  return { tenantId, admin, member };
}

async function cleanupTenant(tenantId: string): Promise<void> {
  await runtime.db.transaction(async tx => {
    await clearTestModuleState(tx, tenantId);
    await tx.delete(reportRevisions).where(eq(reportRevisions.tenantId, tenantId));
    await tx.delete(reports).where(eq(reports.tenantId, tenantId));
    await tx.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
    await tx.delete(issues).where(eq(issues.tenantId, tenantId));
    await tx.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
    await tx.delete(memberships).where(eq(memberships.tenantId, tenantId));
    await tx.delete(projects).where(eq(projects.tenantId, tenantId));
    await tx.delete(people).where(eq(people.tenantId, tenantId));
    await tx.delete(teams).where(eq(teams.tenantId, tenantId));
    await tx.delete(tenants).where(eq(tenants.id, tenantId));
  });
}

function provision(expectedVersion: number, requestId = randomUUID()): ModuleControlCommand {
  return { kind: 'provision', requestId, expectedVersion, expectedManifestHash: standardManifest.hash };
}

function lifecycleCommand(
  kind: 'enable' | 'disable' | 'retire',
  moduleId: string,
  expectedVersion: number,
  requestId = randomUUID(),
): ModuleControlCommand {
  return { kind, moduleId, requestId, expectedVersion, expectedManifestHash: standardManifest.hash };
}

function operation(view: ModuleControlView, requestId: string) {
  const result = view.operations.find(candidate => candidate.requestId === requestId);
  if (!result) throw new Error(`Missing persisted operation ${requestId}`);
  return result;
}

function binding(view: ModuleControlView, moduleId: string) {
  const result = view.modules.find(candidate => candidate.id === moduleId)?.binding;
  if (!result) throw new Error(`Missing binding ${moduleId}`);
  return result;
}

async function expectFailure(fixture: Fixture, input: ModuleControlCommand, code: string) {
  await expect(tenantModules.command(fixture.admin, input)).rejects.toMatchObject({ status: 409, code });
  const view = await tenantModules.overview(fixture.admin);
  expect(operation(view, input.requestId)).toMatchObject({
    kind: input.kind,
    status: 'failed',
    expectedVersion: input.expectedVersion,
    beforeVersion: view.version,
    afterVersion: view.version,
    blockers: [expect.objectContaining({ code })],
  });
  return view;
}

describe('TenantModuleService persistent control boundary', () => {
  it('provisions the deployed baseline without granting Work or Reports roles', async () => {
    const f = await fixture();

    const created = await tenantModules.command(f.admin, provision(0));
    expect(created).toMatchObject({
      status: 'succeeded',
      kind: 'provision',
      beforeVersion: 0,
      afterVersion: 1,
      manifestHash: standardManifest.hash,
    });
    expect(created.changedModuleIds.slice().sort()).toEqual(Object.keys(builtinModuleCatalog).sort());

    const view = await tenantModules.overview(f.admin);
    expect(view).toMatchObject({
      preset: 'standard',
      configuredPreset: 'standard',
      manifestHash: standardManifest.hash,
      configuredManifestHash: standardManifest.hash,
      version: 1,
    });
    expect(view.modules).toHaveLength(Object.keys(builtinModuleCatalog).length);
    expect(binding(view, 'identity')).toMatchObject({
      state: 'enabled',
      epoch: 1,
      configurationVersion: 1,
      rowVersion: 1,
      protected: true,
      retiredAt: null,
    });
    expect(operation(view, created.requestId)).toMatchObject({ id: created.id, status: 'succeeded' });

    const grants = await runtime.db.select({
      roleKey: roleGrants.roleKey,
      resourceType: roleGrants.resourceType,
      resourceId: roleGrants.resourceId,
    }).from(roleGrants).where(eq(roleGrants.tenantId, f.tenantId));
    expect(grants).toEqual([{
      roleKey: 'identity.organization-admin',
      resourceType: 'identity.organization',
      resourceId: f.tenantId,
    }]);

    const teamId = randomUUID();
    const projectId = randomUUID();
    const issueId = randomUUID();
    await runtime.db.insert(teams).values({ id: teamId, tenantId: f.tenantId, name: '未授权工作团队' });
    await runtime.db.insert(projects).values({ id: projectId, tenantId: f.tenantId, teamId, name: '未授权工作项目' });
    await runtime.db.insert(issues).values({ id: issueId, tenantId: f.tenantId, teamId, projectId, title: '不能因模块登记而读取的工作正文' });
    await expect(new WorkService(runtime).getIssue(f.admin, issueId)).rejects.toMatchObject({ status: 403 });
  });

  it('serializes competing expectedVersion commands and durably records the stale refusal', async () => {
    const f = await fixture();
    const first = provision(0);
    const second = provision(0);

    const results = await Promise.allSettled([
      tenantModules.command(f.admin, first),
      tenantModules.command(f.admin, second),
    ]);
    const fulfilled = results.filter((result): result is PromiseFulfilledResult<ModuleOperationView> => result.status === 'fulfilled');
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(fulfilled[0]?.value).toMatchObject({ status: 'succeeded', beforeVersion: 0, afterVersion: 1 });
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ status: 409, code: 'MODULE_VERSION_CONFLICT' });

    const view = await tenantModules.overview(f.admin);
    expect(view.version).toBe(1);
    expect(view.operations.filter(candidate => [first.requestId, second.requestId].includes(candidate.requestId))).toHaveLength(2);
    expect(view.operations.filter(candidate => candidate.status === 'succeeded')).toHaveLength(1);
    expect(view.operations.filter(candidate => candidate.status === 'failed')).toEqual([
      expect.objectContaining({
        expectedVersion: 0,
        beforeVersion: 1,
        afterVersion: 1,
        blockers: [expect.objectContaining({ code: 'MODULE_VERSION_CONFLICT' })],
      }),
    ]);
  });

  it('replays an identical request without another graph mutation or operation', async () => {
    const f = await fixture();
    const input = provision(0);

    const first = await tenantModules.command(f.admin, input);
    const replay = await tenantModules.command(f.admin, input);
    expect(replay).toEqual(first);

    const view = await tenantModules.overview(f.admin);
    expect(view.version).toBe(1);
    expect(view.operations.filter(candidate => candidate.requestId === input.requestId)).toEqual([
      expect.objectContaining({ id: first.id, status: 'succeeded', beforeVersion: 0, afterVersion: 1 }),
    ]);
    expect(binding(view, 'identity')).toMatchObject({ epoch: 1, configurationVersion: 1, rowVersion: 1 });
  });

  it('preserves protected and dependent bindings, then rejects an otherwise eligible lifecycle command until owner gates exist', async () => {
    const f = await fixture();
    await tenantModules.command(f.admin, provision(0));

    const protectedCommand = lifecycleCommand('disable', 'identity', 1);
    const protectedView = await expectFailure(f, protectedCommand, 'MODULE_PROTECTED');
    expect(operation(protectedView, protectedCommand.requestId).blockers).toEqual([
      expect.objectContaining({ moduleIds: ['identity'] }),
    ]);

    const dependentCommand = lifecycleCommand('disable', 'notifications', 1);
    await expectFailure(f, dependentCommand, 'MODULE_HAS_ENABLED_DEPENDENTS');
    const view = await expectFailure(f, lifecycleCommand('disable', 'management', 1), 'LIFECYCLE_GATE_NOT_READY');
    expect(operation(await tenantModules.overview(f.admin), dependentCommand.requestId).blockers).toEqual([
      expect.objectContaining({ moduleIds: expect.arrayContaining(['work']) }),
    ]);

    expect(view.version).toBe(1);
    expect(binding(view, 'identity')).toMatchObject({ state: 'enabled', protected: true });
    expect(binding(view, 'notifications')).toMatchObject({ state: 'enabled' });
    expect(binding(view, 'management')).toMatchObject({ state: 'enabled', retiredAt: null });
  });

  it('does not mutate an invalid state or resurrect disabled and retired records during provisioning', async () => {
    const invalid = await fixture();
    await tenantModules.command(invalid.admin, provision(0));
    const invalidUpdatedAt = new Date().toISOString();
    await runtime.db.update(tenantModuleBindings).set({
      state: 'maintenance',
      epoch: 2,
      rowVersion: 2,
      updatedBy: invalid.admin.personId,
      updatedAt: invalidUpdatedAt,
    }).where(and(
      eq(tenantModuleBindings.tenantId, invalid.tenantId),
      eq(tenantModuleBindings.moduleId, 'management'),
    ));

    const invalidView = await expectFailure(invalid, lifecycleCommand('disable', 'management', 1), 'INVALID_MODULE_STATE');
    expect(binding(invalidView, 'management')).toMatchObject({
      state: 'maintenance',
      epoch: 2,
      configurationVersion: 1,
      rowVersion: 2,
      retiredAt: null,
    });

    const disabled = await fixture();
    await tenantModules.command(disabled.admin, provision(0));
    const disabledUpdatedAt = new Date().toISOString();
    await runtime.db.update(tenantModuleBindings).set({
      state: 'disabled',
      epoch: 2,
      rowVersion: 2,
      updatedBy: disabled.admin.personId,
      updatedAt: disabledUpdatedAt,
    }).where(and(
      eq(tenantModuleBindings.tenantId, disabled.tenantId),
      eq(tenantModuleBindings.moduleId, 'management'),
    ));

    const disabledView = await expectFailure(disabled, provision(1), 'MODULE_NOT_ENABLED');
    await expectFailure(disabled, lifecycleCommand('enable', 'management', 1), 'LIFECYCLE_GATE_NOT_READY');
    await expectFailure(disabled, lifecycleCommand('retire', 'management', 1), 'LIFECYCLE_GATE_NOT_READY');
    expect(binding(disabledView, 'management')).toMatchObject({
      state: 'disabled',
      epoch: 2,
      configurationVersion: 1,
      rowVersion: 2,
      retiredAt: null,
    });

    const retired = await fixture();
    await tenantModules.command(retired.admin, provision(0));
    const retiredAt = new Date().toISOString();
    await runtime.db.update(tenantModuleBindings).set({
      state: 'disabled',
      epoch: 2,
      rowVersion: 2,
      retiredAt,
      updatedBy: retired.admin.personId,
      updatedAt: retiredAt,
    }).where(and(
      eq(tenantModuleBindings.tenantId, retired.tenantId),
      eq(tenantModuleBindings.moduleId, 'management'),
    ));

    const retiredView = await expectFailure(retired, provision(1), 'MODULE_RETIRED');
    expect(binding(retiredView, 'management')).toMatchObject({
      state: 'disabled',
      epoch: 2,
      configurationVersion: 1,
      rowVersion: 2,
      retiredAt: expect.any(String),
    });
  });

  it('checks the current tenant role and isolates control history from other tenants', async () => {
    const first = await fixture();
    const second = await fixture();
    const unauthorized = provision(0);

    await expect(tenantModules.overview(first.member)).rejects.toMatchObject({ status: 403, code: 'ORG_ADMIN_REQUIRED' });
    await expect(tenantModules.command(first.member, unauthorized)).rejects.toMatchObject({ status: 403, code: 'ORG_ADMIN_REQUIRED' });
    await tenantModules.command(first.admin, provision(0));

    const firstView = await tenantModules.overview(first.admin);
    const secondView = await tenantModules.overview(second.admin);
    expect(firstView.version).toBe(1);
    expect(firstView.operations).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ requestId: unauthorized.requestId }),
    ]));
    expect(secondView).toMatchObject({ version: 0, operations: [] });
    expect(secondView.modules.every(module => module.binding === null)).toBe(true);
  });

  it('reads the persisted control state through an independent runtime', async () => {
    const f = await fixture();
    await tenantModules.command(f.admin, provision(0));
    const independentRuntime = await createRuntime(process.env.TEST_DATABASE_URL, { moduleManifest: standardManifest });
    try {
      const independentService = new TenantModuleService(independentRuntime, standardManifest);
      const state = await independentService.readTenantState(f.tenantId);
      expect(state.graph).toMatchObject({
        tenantId: f.tenantId,
        version: 1,
        preset: 'standard',
        manifestHash: standardManifest.hash,
      });
      expect(state.bindings).toHaveLength(Object.keys(builtinModuleCatalog).length);
      expect(state.bindings.find(candidate => candidate.moduleId === 'identity')).toMatchObject({
        state: 'enabled',
        epoch: 1,
        configurationVersion: 1,
        rowVersion: 1,
      });
    } finally {
      await closeRuntime(independentRuntime);
    }
  });

  it('advances only changed control configuration and preserves absent deployment bindings', async () => {
    const f = await fixture();
    const original = await tenantModules.command(f.admin, provision(0));
    const upgradedManifest = createModuleManifest(standardManifest.modules.map(module =>
      module.id === 'work' ? { ...module, version: '0.2.0' } : module), 'standard');
    const upgraded = new TenantModuleService(await createOwnedRuntime(upgradedManifest), upgradedManifest);
    await upgraded.command(f.admin, { ...provision(1), expectedManifestHash: upgradedManifest.hash });
    const changed = await upgraded.overview(f.admin);
    expect(changed.version).toBe(2);
    expect(binding(changed, 'work')).toMatchObject({ installedVersion: '0.2.0', epoch: 2, configurationVersion: 2, rowVersion: 2 });
    expect(binding(changed, 'reports')).toMatchObject({ epoch: 1, configurationVersion: 1, rowVersion: 1 });
    const unchanged = await upgraded.command(f.admin, { ...provision(2), expectedManifestHash: upgradedManifest.hash });
    expect(unchanged).toMatchObject({ beforeVersion: 2, afterVersion: 2, changes: [] });
    expect(await tenantModules.command(f.admin, provision(0, original.requestId))).toEqual(original);
    await expect(upgraded.command(f.admin, { ...provision(2, original.requestId), expectedManifestHash: upgradedManifest.hash }))
      .rejects.toMatchObject({ code: 'MODULE_OPERATION_REPLAY_CONFLICT' });

    const coreManifest = createModuleManifest(standardManifest.modules.filter(module => ['identity', 'models', 'agent'].includes(module.id)), 'core');
    const core = new TenantModuleService(await createOwnedRuntime(coreManifest), coreManifest);
    await core.command(f.admin, { ...provision(2), expectedManifestHash: coreManifest.hash });
    const coreView = await core.overview(f.admin);
    expect(coreView).toMatchObject({ version: 3, preset: 'core', configuredPreset: 'core' });
    expect(coreView.modules.find(module => module.id === 'work')).toMatchObject({
      deployed: false, binding: { installedVersion: '0.2.0', epoch: 2, configurationVersion: 2, rowVersion: 2 },
    });
  });

  it('enforces monotonic counters and immutable tombstones and outcomes in the database', async () => {
    const f = await fixture();
    const created = await tenantModules.command(f.admin, provision(0));
    const rejectUpdate = (assignment: string) => expect(runtime.pool.query(
      `update tenant_module_bindings set ${assignment} where tenant_id=$1 and module_id='management'`, [f.tenantId],
    )).rejects.toMatchObject({ code: '23514' });
    await rejectUpdate("installed_version=installed_version || '-changed',row_version=2");
    await rejectUpdate("state='disabled',row_version=2");
    await runtime.pool.query("update tenant_module_bindings set state='disabled',epoch=2,row_version=2,retired_at=now() where tenant_id=$1 and module_id='management'", [f.tenantId]);
    await rejectUpdate('epoch=1,row_version=3');
    await rejectUpdate("retired_at=null,state='enabled',epoch=3,row_version=3");
    await expect(runtime.pool.query('update tenant_module_graphs set version=0,preset=null,manifest_hash=null where tenant_id=$1', [f.tenantId]))
      .rejects.toMatchObject({ code: '23514' });
    await expect(runtime.pool.query("update tenant_module_operations set changed_module_ids='{}' where id=$1", [created.id]))
      .rejects.toMatchObject({ code: '23514' });
    const persisted = await tenantModules.overview(f.admin);
    expect(persisted.version).toBe(1);
    expect(binding(persisted, 'management')).toMatchObject({ epoch: 2, rowVersion: 2, state: 'disabled', retiredAt: expect.any(String) });
    expect(operation(persisted, created.requestId)).toEqual(created);
  });
});

describe('Work public lifecycle', () => {
  it('closes only the selected tenant Work, preserves qualified history and fences old invocations after resume', async () => {
    const f = await fixture(), other = await fixture(), backend = createBackend(runtime);
    const control = backend.get('tenantModules'), work = backend.get('work');
    for (const actor of [f.admin, other.admin]) await control.command(actor, {
      kind: 'provision', requestId: randomUUID(), expectedVersion: 0, expectedManifestHash: backend.moduleManifest.hash,
    });
    const teamId = randomUUID(), projectId = randomUUID(), issueId = randomUUID();
    await runtime.db.insert(teams).values({ id: teamId, tenantId: f.tenantId, name: '生命周期团队' });
    await runtime.db.insert(projects).values({ id: projectId, tenantId: f.tenantId, teamId, name: '生命周期项目' });
    await runtime.db.insert(memberships).values({ tenantId: f.tenantId, projectId, personId: f.member.personId });
    await runtime.db.insert(roleGrants).values(projectGrant(f.tenantId, f.member.personId, projectId, 'member'));
    await runtime.db.insert(issues).values({ id: issueId, tenantId: f.tenantId, teamId, projectId, title: '保留的历史工作' });
    const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    const old = withModuleInvocation(backend.runtime, f.member, 'work', 'work.held-command', async () => {
      entered.resolve();
      await resume.promise;
      return moduleTransaction(backend.runtime, f.member, 'work', 'work.late-write', async () => 'must not run');
    }).then(value => ({ value }), error => ({ error }));
    await entered.promise;
    const command = async (kind: 'enable' | 'disable') => control.command(f.admin, {
      kind, moduleId: 'work', requestId: randomUUID(), expectedVersion: (await control.overview(f.admin)).version,
      expectedManifestHash: backend.moduleManifest.hash,
    });
    try {
      expect((await command('disable')).changes).toMatchObject([{ after: { state: 'disabled', epoch: 2 } }]);
      expect(await work.getIssue(f.member, issueId)).toMatchObject({ id: issueId, title: '保留的历史工作' });
      await expect(work.withCommandEpoch(f.member, '1', 'work.disabled', async () => 'must not run'))
        .rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED' });
      const closed = await control.overview(f.admin);
      for (const id of ['reports', 'management', 'agent', 'identity']) expect(binding(closed, id).state).toBe('enabled');
      expect((await backend.get('reports').context(f.member)).enabled).toBe(true);
      expect(binding(await control.overview(other.admin), 'work')).toMatchObject({ state: 'enabled', epoch: 1 });
      expect((await command('enable')).changes).toMatchObject([{ after: { state: 'enabled', epoch: 3 } }]);
      await expect(work.withCommandEpoch(f.member, '1', 'work.stale-form', async () => 'must not run'))
        .rejects.toMatchObject({ code: 'MODULE_EPOCH_CHANGED' });
    } finally {
      resume.resolve();
    }
    expect(await old).toMatchObject({ error: { code: 'MODULE_EPOCH_CHANGED' } });
    expect(await work.getIssue(f.member, issueId)).toMatchObject({ id: issueId, rowVersion: 1 });
  });

  it('serializes Work enable against dependency closure instead of leaving an enabled dependent', async () => {
    const f = await fixture(), backend = createBackend(runtime), control = backend.get('tenantModules');
    const expectedManifestHash = backend.moduleManifest.hash;
    await control.command(f.admin, { kind: 'provision', requestId: randomUUID(), expectedVersion: 0, expectedManifestHash });
    await control.command(f.admin, { kind: 'disable', moduleId: 'work', requestId: randomUUID(), expectedVersion: 1, expectedManifestHash });
    const results = await Promise.allSettled([
      control.command(f.admin, { kind: 'enable', moduleId: 'work', requestId: randomUUID(), expectedVersion: 2, expectedManifestHash }),
      control.closeAdmission(f.admin, {
        requestId: randomUUID(), expectedVersion: 2, expectedManifestHash, moduleIds: ['notifications'], includeDependents: true,
      }),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toEqual([
      expect.objectContaining({ reason: expect.objectContaining({ code: 'MODULE_VERSION_CONFLICT' }) }),
    ]);
    const view = await control.overview(f.admin);
    const pair = [binding(view, 'work').state, binding(view, 'notifications').state];
    expect([['enabled', 'enabled'], ['disabled', 'draining']]).toContainEqual(pair);
  });
});

async function reportsFixture() {
  const f = await fixture();
  const ids = new Set<string>(modulePresetIds('reports'));
  const definitions = backendModuleDefinitions.filter(definition => ids.has(definition.id));
  const reportsRuntime = await createOwnedRuntime(createBackendManifest(definitions));
  const backend = createBackend(reportsRuntime, definitions);
  const control = backend.get('tenantModules');
  await control.command(f.admin, {
    kind: 'provision', requestId: randomUUID(), expectedVersion: 0, expectedManifestHash: backend.moduleManifest.hash,
  });
  const command = async (kind: 'enable' | 'disable', requestId = randomUUID()) => control.command(f.admin, {
    kind, moduleId: 'reports', requestId, expectedVersion: (await control.overview(f.admin)).version,
    expectedManifestHash: backend.moduleManifest.hash,
  });
  return { ...f, backend, control, command };
}

describe('Reports public lifecycle', () => {
  it('closes and resumes Reports without Work, preserves roles, isolates tenants, and keeps request replay immutable', async () => {
    const f = await reportsFixture(), other = await reportsFixture();
    const grants = await runtime.db.select().from(roleGrants).where(eq(roleGrants.tenantId, f.tenantId));
    const input: ModuleControlCommand = {
      kind: 'disable', moduleId: 'reports', requestId: randomUUID(), expectedVersion: 1, expectedManifestHash: f.backend.moduleManifest.hash,
    };
    await expect(f.control.command(f.member, input)).rejects.toMatchObject({ status: 403 });
    const closed = await f.control.command(f.admin, input);
    expect(closed.changes).toMatchObject([{ moduleId: 'reports', before: { epoch: 1 }, after: { state: 'disabled', epoch: 2 } }]);
    await expect(f.backend.get('reports').prepareDraft(f.member, { kind: 'daily', date: new Date().toISOString().slice(0, 10) }))
      .rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED' });
    const resumed = await f.command('enable');
    expect(resumed.changes).toMatchObject([{ after: { state: 'enabled', epoch: 3 } }]);
    expect(await f.control.command(f.admin, input)).toEqual(closed);
    expect(binding(await f.control.overview(f.admin), 'reports').state).toBe('enabled');
    expect(binding(await other.control.overview(other.admin), 'reports')).toMatchObject({ state: 'enabled', epoch: 1 });
    expect(await runtime.db.select().from(roleGrants).where(eq(roleGrants.tenantId, f.tenantId))).toEqual(grants);
    expect((await f.control.overview(f.admin)).modules.some(module => module.id === 'work')).toBe(false);
  });

  it('fences queued jobs, waits for owner finalization, and never revives an old invocation after resume', async () => {
    const f = await reportsFixture();
    const reportService = f.backend.get('reports');
    const date = (await reportService.context(f.member)).today;
    const prepared = await reportService.prepareDraft(f.member, { kind: 'daily', date });
    const draft = await reportService.updateDraft(f.member, prepared.id, {
      version: prepared.rowVersion, sections: { progress: '独立报告已完成', outcomes: '', blockers: '', next: '', changes: '' },
      projectIds: [], references: [],
    });
    await reportService.confirmRevision(f.member, draft.id, {
      version: draft.rowVersion, contentHash: draft.draft!.contentHash, confirmed: true,
    });
    const [queued] = await runtime.db.select().from(moduleJobs).where(and(eq(moduleJobs.tenantId, f.tenantId), eq(moduleJobs.key, 'report-submitted')));
    if (!queued) throw new Error('Submitted report did not create its atomic job');
    const entered = Promise.withResolvers<void>(), continueOld = Promise.withResolvers<void>();
    const old = withModuleInvocation(f.backend.runtime, f.member, 'reports', 'reports.agent-draft', async () => {
      entered.resolve();
      await continueOld.promise;
      return reportService.prepareDraft(f.member, { kind: 'weekly', date });
    });
    const oldOutcome = old.then(value => ({ value }), error => ({ error }));
    await entered.promise;
    try {
      const closed = await f.command('disable');
      expect(closed.changes).toMatchObject([{ after: { state: 'draining', epoch: 2 } }]);
      expect((await f.control.overview(f.admin)).modules.find(module => module.id === 'reports')?.lifecycle.blockers)
        .toEqual([expect.objectContaining({ code: 'MODULE_JOB_FINALIZATION_PENDING' })]);
      const [cancelled] = await runtime.db.select().from(moduleJobs).where(eq(moduleJobs.id, queued.id));
      expect(cancelled).toMatchObject({ status: 'cancelled', fence: queued.fence + 1, reason: 'MODULE_ADMISSION_CLOSED' });
      const worker = f.backend.workers.find(candidate => candidate.name === queued.key)!;
      await finalizeModuleJob(f.backend.runtime, worker, cancelled!);
      expect((await f.command('disable')).changes).toMatchObject([{ after: { state: 'disabled', epoch: 3 } }]);
      await f.command('enable');
      expect(await runtime.db.select({ status: moduleJobs.status }).from(moduleJobs).where(eq(moduleJobs.id, queued.id)))
        .toEqual([{ status: 'cancelled' }]);
    } finally {
      continueOld.resolve();
    }
    expect(await oldOutcome).toMatchObject({ error: { code: 'MODULE_EPOCH_CHANGED' } });
    expect((await reportService.prepareDraft(f.member, { kind: 'weekly', date })).canEdit).toBe(true);
    await runtime.db.update(people).set({ active: false }).where(eq(people.id, f.member.personId));
    await expect(reportService.getReport(f.member, draft.id)).rejects.toMatchObject({ code: 'ACTOR_INACTIVE' });
  });

  it('retains unknown external responsibility, blocks uncovered credentials, and accepts only the original late outcome', async () => {
    const f = await reportsFixture();
    const original = { app: process.env.FEISHU_APP_ID, secret: process.env.FEISHU_APP_SECRET, tenant: process.env.FEISHU_TENANT_KEY };
    const tenantKey = `tenant_modules_${f.tenantId}`, appId = 'cli_reports_lifecycle';
    const key = randomUUID();
    process.env.FEISHU_APP_ID = appId;
    process.env.FEISHU_APP_SECRET = 'isolated-test-secret';
    process.env.FEISHU_TENANT_KEY = tenantKey;
    try {
      const authorized = await moduleTransaction(f.backend.runtime, f.admin, 'reports', 'reports.test-feishu', tx =>
        authorizeExternalOperation(f.backend.runtime, tx, {
          action: 'feishu.message.create', source: { kind: 'feishu_self_message', id: key },
          provider: { appId, tenantKey }, idempotencyKey: key,
          request: { receiveIdType: 'open_id', receiveId: 'ou_isolated', msgType: 'text', content: { text: 'reports lifecycle' }, uuid: key },
        }), { participants: ['feishu'] });
      delete process.env.FEISHU_APP_SECRET;
      expect((await f.command('disable')).changes).toMatchObject([{ after: { state: 'draining' } }]);
      expect((await f.control.overview(f.admin)).modules.find(module => module.id === 'reports')?.lifecycle.blockers)
        .toEqual([expect.objectContaining({ code: 'EXTERNAL_CREDENTIALS_UNAVAILABLE' })]);
      process.env.FEISHU_APP_SECRET = 'isolated-test-secret';
      expect((await f.command('disable')).changes).toMatchObject([{ after: { state: 'disabled' } }]);
      expect(await runtime.db.select({ status: externalOperations.status }).from(externalOperations).where(eq(externalOperations.id, authorized.operation.id)))
        .toEqual([{ status: 'unknown_external' }]);
      const late = await dispatchExternalOperation(f.backend.runtime, authorized, async () => ({ status: 'accepted', externalId: 'om_original_after_disable' }));
      expect(late).toMatchObject({ status: 'accepted', externalId: 'om_original_after_disable' });
      expect(binding(await f.control.overview(f.admin), 'reports').state).toBe('disabled');
      await f.command('enable');
      expect(await runtime.db.select({ status: externalOperations.status }).from(externalOperations).where(eq(externalOperations.id, authorized.operation.id)))
        .toEqual([{ status: 'accepted' }]);
    } finally {
      for (const [name, value] of Object.entries({ FEISHU_APP_ID: original.app, FEISHU_APP_SECRET: original.secret, FEISHU_TENANT_KEY: original.tenant })) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
    }
  });

  it('does not complete draining when an unattributed legacy self-message outcome remains unknown', async () => {
    const f = await reportsFixture();
    await runtime.db.insert(auditEvents).values({
      tenantId: f.tenantId, actorId: f.admin.personId, entityId: f.admin.personId,
      action: 'feishu.capability.self_message', details: { result: { status: 'unknown' } },
    });
    expect((await f.command('disable')).changes).toMatchObject([{ after: { state: 'draining' } }]);
    await expect(f.command('disable')).rejects.toMatchObject({ code: 'LEGACY_EXTERNAL_RESPONSIBILITY_UNCOVERED' });
    expect(binding(await f.control.overview(f.admin), 'reports').state).toBe('draining');
  });

  it('rejects an old HTTP form epoch after resume without consuming the preserved draft', async () => {
    const f = await reportsFixture(), service = f.backend.get('reports');
    const date = (await service.context(f.member)).today;
    const draft = await service.prepareDraft(f.member, { kind: 'daily', date });
    const input = { version: draft.rowVersion, sections: { progress: '旧页面保留的本地文字', outcomes: '', blockers: '', next: '', changes: '' }, projectIds: [], references: [] };
    await f.command('disable');
    await f.command('enable');
    await expect(service.withCommandEpoch(f.member, '1', 'reports.update-draft', () => service.updateDraft(f.member, draft.id, input)))
      .rejects.toMatchObject({ code: 'MODULE_EPOCH_CHANGED' });
    expect((await service.getReport(f.member, draft.id)).draft?.sections.progress).toBe('');
    const updated = await service.withCommandEpoch(f.member, '3', 'reports.update-draft', () => service.updateDraft(f.member, draft.id, input));
    expect(updated.draft?.sections.progress).toBe(input.sections.progress);
  });

  it('rejects incompatible deployment bindings before Report writes and before advertising enable', async () => {
    const f = await reportsFixture(), service = f.backend.get('reports');
    await runtime.db.update(tenantModuleBindings).set({
      dependencies: ['identity', 'notifications', 'feishu'], epoch: 2, configurationVersion: 2, rowVersion: 2,
    }).where(and(eq(tenantModuleBindings.tenantId, f.tenantId), eq(tenantModuleBindings.moduleId, 'reports')));
    await expect(service.prepareDraft(f.member, { kind: 'daily', date: new Date().toISOString().slice(0, 10) }))
      .rejects.toMatchObject({ code: 'MODULE_CONFIGURATION_STALE' });
    expect((await service.context(f.member)).enabled).toBe(false);
    const other = await reportsFixture();
    await other.command('disable');
    await runtime.db.update(tenantModuleBindings).set({
      installedVersion: '9.0.0', epoch: 2, configurationVersion: 2, rowVersion: 2,
    }).where(and(eq(tenantModuleBindings.tenantId, other.tenantId), eq(tenantModuleBindings.moduleId, 'notifications')));
    const entry = (await other.control.overview(other.admin)).modules.find(module => module.id === 'reports');
    expect(entry?.lifecycle).toMatchObject({ actions: [], blockers: [{ code: 'DEPENDENCY_NOT_ENABLED', moduleIds: ['notifications'] }] });
    await expect(other.command('enable')).rejects.toMatchObject({ code: 'DEPENDENCY_NOT_ENABLED' });
  });
});
