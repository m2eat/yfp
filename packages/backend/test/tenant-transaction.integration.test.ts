import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { auditEvents, capacityWindows, closeRuntime, createModuleManifest, createRuntime, issues, memberships, moduleJobs, people, projects, roleGrants, teams, tenants, type Runtime } from '@yfp/database';
import { builtinModuleCatalog, type Actor } from '@yfp/contracts';
import { WorkService } from '../src/work.js';
import { AdministrationService } from '../src/administration.js';
import { tenantTransaction, withTenantInvocation, type ModuleTransaction } from '../src/tenant-transaction.js';
import { createBackend } from '../src/modules.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState, provisionTestModules } from './module-fixtures.js';

let runtime: Runtime;
let work: WorkService;
const tenantIds = new Set<string>();
const issueInput = { title: '准入次序验证任务', body: '', acceptance: '', priority: 'normal' as const, estimateHours: 1, targetDate: null };
const manifest = createModuleManifest(Object.values(builtinModuleCatalog), 'standard');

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

  it('serializes role revocation behind a writer and denies all later writes from that former manager', async () => {
    const f = await fixture(), held = barrier<number>(), release = barrier();
    const administration = new AdministrationService(runtime);
    const writing = tenantTransaction(runtime, f.actor, 'work', 'work.authority_barrier', async tx => {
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
    const revoking = tenantTransaction(runtime, f.administrator, 'work', 'work.revoke_barrier', async tx => {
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

  it('invalidates a paused invocation on current-role revocation, even though its actor remains active', async () => {
    const f = await fixture(), started = barrier(), resume = barrier();
    const execution = withTenantInvocation(runtime, f.actor, 'work', 'work.paused_authority', async () => {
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

  it('rolls back business facts, their audit, invocation and nested management outbox together', async () => {
    const f = await fixture();
    const composedWork = createBackend(runtime).get('work');
    await expect(tenantTransaction(runtime, f.actor, 'work', 'work.rollback', async () => {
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
