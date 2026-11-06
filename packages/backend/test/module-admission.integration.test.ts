import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { applyTenantModuleCommand, auditEvents, capacityWindows, closeRuntime, createModuleManifest, createRuntime, issues, lockTenantModuleGraph, memberships, moduleJobs, people, projects, roleGrants, teams, tenants, type Runtime } from '@yfp/database';
import { builtinModuleCatalog, type Actor } from '@yfp/contracts';
import { WorkService } from '../src/work.js';
import { AdministrationService } from '../src/administration.js';
import { TenantModuleService } from '../src/tenant-modules.js';
import { moduleTransaction, withModuleInvocation, type ModuleTransaction } from '../src/module-admission.js';
import { createBackend } from '../src/modules.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState, provisionTestModules } from './module-fixtures.js';

let runtime: Runtime;
let work: WorkService;
const tenantIds = new Set<string>();
const issueInput = { title: '准入次序验证任务', body: '', acceptance: '', priority: 'normal' as const, estimateHours: 1, targetDate: null };
const manifest = createModuleManifest(Object.values(builtinModuleCatalog), 'standard');
const closeInput = (moduleIds = ['work'], includeDependents = true) => ({
  moduleIds, includeDependents, requestId: randomUUID(), expectedVersion: 1, expectedManifestHash: manifest.hash,
});

function barrier<T = void>() {
  return Promise.withResolvers<T>();
}

async function connectionId(tx: ModuleTransaction): Promise<number> {
  return Number((await tx.execute(sql`select pg_backend_pid() as pid`)).rows[0]!.pid);
}

async function waitForBlockedConnection(blockerPid: number): Promise<number> {
  let pid = 0;
  await expect.poll(async () => {
    const { rows } = await runtime.pool.query(
      'select pid from pg_stat_activity where datname=current_database() and $1=any(pg_blocking_pids(pid)) order by query_start limit 1', [blockerPid],
    );
    pid = Number(rows[0]?.pid ?? 0);
    return pid;
  }, { timeout: 3000 }).toBeGreaterThan(0);
  return pid;
}

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') throw new Error('Admission tests require isolated /yfp_test');
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  work = new WorkService(runtime);
});
afterEach(async () => {
  for (const tenantId of tenantIds) {
    await runtime.db.transaction(async tx => {
      await clearTestModuleState(tx, tenantId);
      await tx.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
      await tx.delete(issues).where(eq(issues.tenantId, tenantId));
      await tx.delete(capacityWindows).where(eq(capacityWindows.tenantId, tenantId));
      await tx.delete(memberships).where(eq(memberships.tenantId, tenantId));
      await tx.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
      await tx.delete(projects).where(eq(projects.tenantId, tenantId));
      await tx.delete(people).where(eq(people.tenantId, tenantId));
      await tx.delete(teams).where(eq(teams.tenantId, tenantId));
      await tx.delete(tenants).where(eq(tenants.id, tenantId));
    });
  }
  tenantIds.clear();
});
afterAll(async () => { if (runtime) await closeRuntime(runtime); });

async function fixture() {
  const tenantId = randomUUID(), teamId = randomUUID(), projectId = randomUUID();
  const actor: Actor = { tenantId, personId: randomUUID() };
  const administrator: Actor = { tenantId, personId: randomUUID() };
  tenantIds.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '事务准入租户', feishuTenantKey: `admission_${tenantId}` });
  await provisionTestModules(runtime, tenantId);
  await runtime.db.insert(people).values([
    { id: actor.personId, tenantId, name: '组织及项目管理员' },
    { id: administrator.personId, tenantId, name: '另一位组织及项目管理员' },
  ]);
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '事务准入团队' });
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '事务准入项目' });
  await runtime.db.insert(memberships).values([actor, administrator].map(person => ({ tenantId, projectId, personId: person.personId })));
  await runtime.db.insert(roleGrants).values([actor, administrator].flatMap(person => [
    organizationAdminGrant(tenantId, person.personId), projectGrant(tenantId, person.personId, projectId, 'manager'),
  ]));
  return { tenantId, projectId, actor, administrator };
}

describe('Module admission at the business transaction seam', () => {
  it('rejects direct owner writes when its persisted binding is not enabled', async () => {
    const f = await fixture();
    await runtime.pool.query("update tenant_module_bindings set state='disabled',epoch=2,row_version=2 where tenant_id=$1 and module_id='work'", [f.tenantId]);
    await expect(work.createIssue(f.actor, f.projectId, issueInput)).rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED' });
    expect(await work.listIssues(f.actor, f.projectId)).toEqual([]);
  });

  it('admits the owner only while its actual hard dependencies also remain enabled', async () => {
    const f = await fixture();
    await runtime.pool.query("update tenant_module_bindings set state='maintenance',epoch=2,row_version=2 where tenant_id=$1 and module_id='notifications'", [f.tenantId]);
    await expect(work.createIssue(f.actor, f.projectId, issueInput)).rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED' });
    expect(await work.listIssues(f.actor, f.projectId)).toEqual([]);
  });

  it('commits a business write before a concurrent close that waits for its shared admission locks', async () => {
    const f = await fixture(), held = barrier<number>(), release = barrier();
    const control = new TenantModuleService(runtime, manifest);
    const writing = moduleTransaction(runtime, f.actor, 'work', 'work.barrier_write', async tx => {
      held.resolve(await connectionId(tx));
      await release.promise;
      return work.createIssue(f.actor, f.projectId, issueInput);
    });
    void writing.catch(held.reject);
    const pid = await held.promise;
    const closing = control.closeAdmission(f.administrator, closeInput());
    try {
      await waitForBlockedConnection(pid);
      expect(await work.listIssues(f.actor, f.projectId)).toEqual([]);
    } finally { release.resolve(); }
    const [issue, operation] = await Promise.all([writing, closing]);
    expect(operation).toMatchObject({ kind: 'close_admission', status: 'succeeded', beforeVersion: 1, afterVersion: 2 });
    expect((await work.getIssue(f.actor, issue.id)).title).toBe(issueInput.title);
    await expect(work.createIssue(f.actor, f.projectId, issueInput)).rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED' });
    const actions = (await runtime.db.select({ action: auditEvents.action }).from(auditEvents).where(eq(auditEvents.tenantId, f.tenantId))).map(row => row.action);
    expect(actions).toContain('issue.created');
    expect(actions).toContain('tenant.modules.operation');
  });

  it('rejects the competing writer when the closing transaction acquires control locks first', async () => {
    const f = await fixture(), held = barrier<number>(), release = barrier();
    const closing = runtime.db.transaction(async tx => {
      await lockTenantModuleGraph(tx, f.tenantId);
      const operation = await applyTenantModuleCommand(tx, {
        tenantId: f.tenantId, actorId: f.administrator.personId, source: 'administrator', manifest,
        input: { kind: 'close_admission', ...closeInput() },
      });
      held.resolve(await connectionId(tx));
      await release.promise;
      return operation;
    });
    void closing.catch(held.reject);
    const pid = await held.promise;
    const writing = work.createIssue(f.actor, f.projectId, issueInput);
    const refusal = expect(writing).rejects.toMatchObject({ status: 409 });
    try { await waitForBlockedConnection(pid); }
    finally { release.resolve(); }
    await closing;
    await refusal;
    expect(await work.listIssues(f.actor, f.projectId)).toEqual([]);
    expect((await runtime.db.select().from(auditEvents).where(eq(auditEvents.tenantId, f.tenantId))).some(row => row.action === 'issue.created')).toBe(false);
  });

  it('serializes role revocation behind a writer and denies all later writes from that former manager', async () => {
    const f = await fixture(), held = barrier<number>(), release = barrier();
    const administration = new AdministrationService(runtime);
    const writing = moduleTransaction(runtime, f.actor, 'work', 'work.authority_barrier', async tx => {
      held.resolve(await connectionId(tx));
      await release.promise;
      return work.createIssue(f.actor, f.projectId, issueInput);
    });
    void writing.catch(held.reject);
    const pid = await held.promise;
    const revoking = administration.removeMember(f.administrator, f.projectId, f.actor.personId, 1);
    try { await waitForBlockedConnection(pid); }
    finally { release.resolve(); }
    const [issue] = await Promise.all([writing, revoking]);
    expect((await work.getIssue(f.administrator, issue.id)).title).toBe(issueInput.title);
    await expect(work.createIssue(f.actor, f.projectId, issueInput)).rejects.toMatchObject({ status: 403 });
  });

  it('rechecks the owner role after waiting for an already-running revocation transaction', async () => {
    const f = await fixture(), held = barrier<number>(), release = barrier();
    const administration = new AdministrationService(runtime);
    const revoking = moduleTransaction(runtime, f.administrator, 'work', 'work.revoke_barrier', async tx => {
      await administration.removeMember(f.administrator, f.projectId, f.actor.personId, 1);
      held.resolve(await connectionId(tx));
      await release.promise;
    }, { authorization: 'write' });
    void revoking.catch(held.reject);
    const pid = await held.promise;
    const writing = work.createIssue(f.actor, f.projectId, issueInput);
    const refusal = expect(writing).rejects.toMatchObject({ status: 403 });
    try { await waitForBlockedConnection(pid); }
    finally { release.resolve(); }
    await revoking;
    await refusal;
    expect(await work.listIssues(f.administrator, f.projectId)).toEqual([]);
  });

  it('never refreshes the epoch of an invocation paused outside its SQL transactions', async () => {
    const f = await fixture(), started = barrier(), resume = barrier();
    const execution = withModuleInvocation(runtime, f.actor, 'work', 'work.paused_external_step', async () => {
      started.resolve();
      await resume.promise;
      return work.createIssue(f.actor, f.projectId, issueInput);
    });
    void execution.catch(started.reject);
    await started.promise;
    try { await new TenantModuleService(runtime, manifest).closeAdmission(f.administrator, closeInput()); }
    finally { resume.resolve(); }
    await expect(execution).rejects.toMatchObject({ code: 'MODULE_EPOCH_CHANGED' });
    expect(await work.listIssues(f.administrator, f.projectId)).toEqual([]);
    const { rows } = await runtime.pool.query('select status,failure_code from module_invocations where tenant_id=$1', [f.tenantId]);
    expect(rows).toEqual([{ status: 'invalidated', failure_code: 'MODULE_ADMISSION_CLOSED' }]);
  });

  it('invalidates a paused invocation on current-role revocation, even though its actor remains active', async () => {
    const f = await fixture(), started = barrier(), resume = barrier();
    const execution = withModuleInvocation(runtime, f.actor, 'work', 'work.paused_authority', async () => {
      started.resolve();
      await resume.promise;
      return work.createIssue(f.actor, f.projectId, issueInput);
    });
    void execution.catch(started.reject);
    await started.promise;
    try { await new AdministrationService(runtime).removeMember(f.administrator, f.projectId, f.actor.personId, 1); }
    finally { resume.resolve(); }
    await expect(execution).rejects.toMatchObject({ code: 'AUTHORIZATION_VERSION_CHANGED' });
    expect(await work.listIssues(f.administrator, f.projectId)).toEqual([]);
    const { rows } = await runtime.pool.query("select status,failure_code from module_invocations where tenant_id=$1 and action='work.paused_authority'", [f.tenantId]);
    expect(rows).toEqual([{ status: 'invalidated', failure_code: 'AUTHORIZATION_VERSION_CHANGED' }]);
  });

  it('protects foundations and requires explicit dependency coordination without affecting another tenant', async () => {
    const f = await fixture(), other = await fixture();
    const control = new TenantModuleService(runtime, manifest);
    await expect(control.closeAdmission(f.actor, closeInput(['identity'], false))).rejects.toMatchObject({ code: 'MODULE_PROTECTED' });
    await expect(control.closeAdmission(f.actor, closeInput(['notifications'], false))).rejects.toMatchObject({ code: 'MODULE_HAS_ENABLED_DEPENDENTS' });
    const operation = await control.closeAdmission(f.actor, closeInput(['notifications'], true));
    expect(operation.changedModuleIds).toEqual(['collaboration', 'feishu', 'management', 'notifications', 'reports', 'work']);
    const view = await control.overview(f.actor);
    expect(view.modules.filter(module => module.binding?.state === 'draining').map(module => module.id)).toEqual(operation.changedModuleIds);
    for (const id of ['identity', 'models', 'agent']) {
      expect(view.modules.find(module => module.id === id)?.binding).toMatchObject({ state: 'enabled', epoch: 1 });
    }
    expect((await work.createIssue(other.actor, other.projectId, issueInput)).projectId).toBe(other.projectId);
    await expect(control.command(f.actor, {
      kind: 'disable', moduleId: 'management', requestId: randomUUID(), expectedVersion: 2, expectedManifestHash: manifest.hash,
    })).rejects.toMatchObject({ code: 'INVALID_MODULE_STATE' });
  });

  it('rolls back business facts, their audit, invocation and nested management outbox together', async () => {
    const f = await fixture();
    const composedWork = createBackend(runtime).get('work');
    await expect(moduleTransaction(runtime, f.actor, 'work', 'work.rollback', async () => {
      await composedWork.createIssue(f.actor, f.projectId, issueInput);
      throw new Error('Deliberate business rollback');
    })).rejects.toThrow('Deliberate business rollback');
    expect(await work.listIssues(f.actor, f.projectId)).toEqual([]);
    expect((await runtime.pool.query('select count(*)::int count from module_invocations where tenant_id=$1', [f.tenantId])).rows[0].count).toBe(0);
    expect(await runtime.db.select().from(auditEvents).where(eq(auditEvents.tenantId, f.tenantId))).toEqual([]);
    expect(await runtime.db.select().from(moduleJobs).where(eq(moduleJobs.tenantId, f.tenantId))).toEqual([]);
  });

  it('retains immutable admission evidence after a successful business commit', async () => {
    const f = await fixture();
    await work.createIssue(f.actor, f.projectId, issueInput);
    const { rows } = await runtime.pool.query('select id,status from module_invocations where tenant_id=$1', [f.tenantId]);
    expect(rows).toEqual([expect.objectContaining({ status: 'completed' })]);
    await expect(runtime.pool.query("update module_invocations set status='active',completed_at=null where id=$1", [rows[0].id])).rejects.toMatchObject({ code: '23514' });
    await expect(runtime.pool.query('update module_invocations set authorization_version=authorization_version+1 where id=$1', [rows[0].id])).rejects.toMatchObject({ code: '23514' });
  });

  it('does not reacquire the lifecycle graph through invocation insertion after the authorization lock', async () => {
    const f = await fixture(), blocker = await runtime.pool.connect();
    let changing: Promise<unknown> | undefined, closing: Promise<unknown> | undefined;
    try {
      await blocker.query('begin');
      const pid = Number((await blocker.query('select pg_backend_pid() as pid')).rows[0].pid);
      await blocker.query("select module_id from tenant_module_bindings where tenant_id=$1 and module_id='identity' for update", [f.tenantId]);
      changing = new AdministrationService(runtime).updateProject(f.actor, f.projectId, { name: '并发授权事务中的项目更新', description: '', version: 1, parentId: null, archived: false });
      void changing.catch(() => {});
      const changingPid = await waitForBlockedConnection(pid);
      closing = new TenantModuleService(runtime, manifest).closeAdmission(f.administrator, closeInput());
      void closing.catch(() => {});
      await waitForBlockedConnection(changingPid);
    } finally {
      await blocker.query('rollback');
      blocker.release();
    }
    const outcomes = await Promise.allSettled([changing!, closing!]);
    for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
    expect((await work.requireProject(f.actor, f.projectId)).project.name).toBe('并发授权事务中的项目更新');
    expect((await new TenantModuleService(runtime, manifest).overview(f.actor)).version).toBe(2);
  });

  it('does not lock the invocation actor ahead of the project and capacity business rows', async () => {
    const f = await fixture(), blocker = await runtime.pool.connect();
    const monday = new Date();
    monday.setUTCHours(0, 0, 0, 0);
    monday.setUTCDate(monday.getUTCDate() + ((8 - monday.getUTCDay()) % 7 || 7));
    let capacity: Promise<unknown> | undefined, writing: Promise<unknown> | undefined;
    try {
      await blocker.query('begin');
      const pid = Number((await blocker.query('select pg_backend_pid() as pid')).rows[0].pid);
      await blocker.query('select id from projects where tenant_id=$1 and id=$2 for update', [f.tenantId, f.projectId]);
      capacity = work.setCapacity(f.administrator, f.projectId, {
        personId: f.actor.personId, weekStart: monday.toISOString().slice(0, 10),
        grossHours: 40, unavailableHours: 0, fixedHours: 0, bufferHours: 0, expectedVersion: null,
      });
      void capacity.catch(() => {});
      const capacityPid = await waitForBlockedConnection(pid);
      writing = work.createIssue(f.actor, f.projectId, issueInput);
      void writing.catch(() => {});
      await waitForBlockedConnection(capacityPid);
    } finally {
      await blocker.query('rollback');
      blocker.release();
    }
    const outcomes = await Promise.allSettled([capacity!, writing!]);
    for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
    expect((await work.listIssues(f.actor, f.projectId)).map(issue => issue.title)).toEqual([issueInput.title]);
    expect((await work.listCapacity(f.actor, f.projectId, monday.toISOString().slice(0, 10))).find(capacity => capacity.person.id === f.actor.personId)?.grossHours).toBe(40);
  });
});
