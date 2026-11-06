import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { Actor, ModuleInvocationStamp, ModuleJobKey, TenantModuleAvailabilityView } from '@yfp/contracts';
import {
  assertRuntimeDeploymentExecution, DeploymentRuntimeError, invalidateModuleJobs, moduleInvocations, moduleJobs,
  MODULE_JOB_LEASE_SECONDS, people, tenantModuleBindings, tenantModuleGraphs, tenants, type ModuleJobRecord, type Runtime,
} from '@yfp/database';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { DomainError } from './errors.js';

export type ModuleTransaction = Parameters<Parameters<Runtime['db']['transaction']>[0]>[0];
export type ModuleAuthority = Actor | { tenantId: string; system: string };
export type ModuleTransactionOptions = {
  authorization?: 'read' | 'write'; participants?: readonly string[];
  expectedModuleEpochs?: Readonly<Record<string, number>>;
};
export type ModuleJobExecution = Readonly<{
  id: string; tenantId: string; key: ModuleJobKey; authority: ModuleAuthority;
  sourceOwner: string; sourceKey: string; sourceActorId: string | null;
  payload: Record<string, unknown>; token: string; fence: number; attempt: number;
  workerId: string; queueName: string; transportId: string; brokerRetryCount: number; signal: AbortSignal;
}>;
export type ClaimedModuleJob = { job: ModuleJobRecord; invocation: typeof moduleInvocations.$inferSelect; execution: ModuleJobExecution };
export type ModuleInvocationSource = {
  authority: ModuleAuthority; invocationId: string; authorizationVersion: number;
  epochs: ModuleInvocationStamp[]; sourceActorId: string | null; parentJobId: string | null;
  bindings: ReadonlyMap<string, typeof tenantModuleBindings.$inferSelect>;
  sourceOwner: string; sourceKey: string; jobFence: number | null; usedModuleIds: readonly string[];
};
type Binding = typeof tenantModuleBindings.$inferSelect;
type Invocation = typeof moduleInvocations.$inferSelect;
type Admission = {
  tenantId: string;
  authorization: 'read' | 'write';
  authorizationVersion: number;
  bindings: Map<string, Binding>;
  usedModuleIds: string[];
  snapshot: ModuleInvocationStamp[];
};
type Context = {
  runtime: Runtime;
  invocation: Invocation;
  expected: Map<string, ModuleInvocationStamp>;
  authorizationVersion: number;
  job?: ModuleJobExecution;
  transaction?: ModuleTransaction;
  admission?: Admission;
};
const invocations = new AsyncLocalStorage<Context>();
const transactions = new WeakMap<ModuleTransaction, Admission>();
const settlementDatabases = new AsyncLocalStorage<{ runtime: Runtime; tx: ModuleTransaction; job?: ModuleJobExecution; exclusive?: boolean }>();
const claimedJobs = new WeakMap<ClaimedModuleJob, Runtime>();

/** Reuse an admitted SQL connection for nested reads; this does not grant owner authority. */
export function moduleReadDatabase(runtime: Runtime): Runtime['db'] | ModuleTransaction {
  const settlement = settlementDatabases.getStore();
  if (settlement && sameRuntime(settlement.runtime, runtime)) return settlement.tx;
  const context = invocations.getStore();
  return context && sameRuntime(context.runtime, runtime) ? context.transaction ?? runtime.db : runtime.db;
}

/** Current capability hints only. Business writes must still enter moduleTransaction. */
export async function readModuleAvailability(
  runtime: Runtime, tenantId: string, db: Runtime['db'] | ModuleTransaction = moduleReadDatabase(runtime),
): Promise<TenantModuleAvailabilityView> {
  const rows = await db.select({ binding: tenantModuleBindings, version: tenantModuleGraphs.version }).from(tenantModuleGraphs)
    .leftJoin(tenantModuleBindings, eq(tenantModuleBindings.tenantId, tenantModuleGraphs.tenantId))
    .where(eq(tenantModuleGraphs.tenantId, tenantId));
  const bindings = new Map(rows.flatMap(row => row.binding ? [[row.binding.moduleId, row.binding] as const] : []));
  const definitions = new Map(runtime.moduleManifest.modules.map(definition => [definition.id, definition]));
  const available = new Map<string, boolean>();
  const visiting = new Set<string>();
  const enabled = (id: string): boolean => {
    const known = available.get(id);
    if (known !== undefined) return known;
    const definition = definitions.get(id), binding = bindings.get(id);
    if (!definition || !binding || binding.retiredAt || binding.state !== 'enabled' || visiting.has(id)
      || binding.installedVersion !== definition.version || binding.contractVersion !== definition.contractVersion
      || binding.protected !== definition.protected || !sameIds(binding.dependencies, definition.dependencies)) return false;
    visiting.add(id);
    const result = definition.dependencies.every(enabled);
    visiting.delete(id);
    available.set(id, result);
    return result;
  };
  return {
    version: rows[0]?.version ?? 0,
    items: runtime.moduleManifest.modules.map(definition => {
      const binding = bindings.get(definition.id);
      return {
        id: definition.id, state: binding?.state ?? 'not_provisioned',
        epoch: binding?.epoch ?? 0, available: enabled(definition.id),
      };
    }),
  };
}

export async function isModuleEnabled(
  runtime: Runtime, tenantId: string, moduleId: string, db?: Runtime['db'] | ModuleTransaction,
): Promise<boolean> {
  return (await readModuleAvailability(runtime, tenantId, db)).items.some(item => item.id === moduleId && item.available);
}

/** Deployment generation is held shared before tenant authorization/module locks. */
export async function assertDeploymentExecution(
  runtime: Runtime,
  db: Runtime['db'] | ModuleTransaction = runtime.db,
): Promise<void> {
  try {
    await assertRuntimeDeploymentExecution(runtime, db);
  } catch (error) {
    if (error instanceof DeploymentRuntimeError) {
      throw new DomainError(409, error.code, error.message);
    }
    throw error;
  }
}

/** The callback owns business qualification and facts; this Module owns their lock/epoch lifetime. */
export async function moduleTransaction<T>(
  runtime: Runtime,
  authority: ModuleAuthority,
  owner: string,
  action: string,
  callback: (tx: ModuleTransaction) => Promise<T>,
  options: ModuleTransactionOptions = {},
): Promise<T> {
  if (sameRuntime(settlementDatabases.getStore()?.runtime, runtime)) throw new DomainError(409, 'JOB_SETTLEMENT_SCOPE', '作业结算不能发起普通业务写入');
  const ambient = invocations.getStore();
  if (ambient) requireSameAuthority(ambient, runtime, authority);
  if (ambient?.transaction && !ambient.admission) throw new DomainError(409, 'JOB_SETTLEMENT_SCOPE', '作业结算不能发起普通业务写入');
  const roots = ['identity', owner, ...options.participants ?? [], ...Object.keys(options.expectedModuleEpochs ?? {})];
  if (ambient?.transaction && ambient.admission) {
    if (options.authorization === 'write' && ambient.admission.authorization !== 'write') {
      throw new DomainError(409, 'AUTHORIZATION_LOCK_UPGRADE', '授权变更必须在事务开始时取得排他锁');
    }
    for (const id of dependencyClosure(roots, ambient.admission.bindings)) {
      assertModuleTransaction(ambient.transaction, authority.tenantId, id);
    }
    assertExpectedEpochs(ambient.admission, options.expectedModuleEpochs);
    return callback(ambient.transaction);
  }
  return runtime.db.transaction(async tx => {
    const admission = await lockAdmission(tx, runtime, authority, roots, options.authorization ?? 'read', ambient);
    assertExpectedEpochs(admission, options.expectedModuleEpochs);
    if (ambient?.job) await lockModuleJobLease(tx, runtime, ambient.job, ambient.invocation.id);
    const invocation = ambient
      ? await lockInvocation(tx, ambient, admission.usedModuleIds)
      : await insertInvocation(tx, authority, owner, action, admission);
    const context: Context = {
      runtime, invocation, expected: ambient?.expected ?? stampsById(invocation.epochs),
      authorizationVersion: invocation.authorizationVersion, job: ambient?.job,
      transaction: tx, admission,
    };
    transactions.set(tx, admission);
    try {
      return await invocations.run(context, async () => {
        const result = await callback(tx);
        if (admission.authorization === 'write') {
          const [current] = await tx.select({ version: tenants.authorizationVersion }).from(tenants).where(eq(tenants.id, authority.tenantId));
          if (current && current.version !== admission.authorizationVersion) {
            await invalidateModuleJobs(tx, authority.tenantId, 'AUTHORIZATION_VERSION_CHANGED', { excludeJobId: ambient?.job?.id });
            await tx.update(moduleInvocations).set({
              status: 'invalidated', failureCode: 'AUTHORIZATION_VERSION_CHANGED', completedAt: new Date().toISOString(),
            }).where(and(eq(moduleInvocations.tenantId, authority.tenantId), eq(moduleInvocations.status, 'active'), ne(moduleInvocations.id, invocation.id)));
          }
        }
        if (!ambient) await completeInvocation(tx, invocation.id);
        return result;
      });
    } finally {
      transactions.delete(tx);
    }
  });
}

/** Capture once before long work; every later SQL transaction reuses, rather than refreshes, these epochs. */
export async function withModuleInvocation<T>(
  runtime: Runtime,
  authority: ModuleAuthority,
  owner: string,
  action: string,
  callback: () => Promise<T>,
  options: Pick<ModuleTransactionOptions, 'participants' | 'expectedModuleEpochs'> = {},
): Promise<T> {
  if (sameRuntime(settlementDatabases.getStore()?.runtime, runtime)) throw new DomainError(409, 'JOB_SETTLEMENT_SCOPE', '作业结算不能创建业务执行');
  const ambient = invocations.getStore();
  if (ambient) {
    requireSameAuthority(ambient, runtime, authority);
    if (ambient.transaction) throw new DomainError(409, 'INVOCATION_INSIDE_TRANSACTION', '异步业务执行不能持有数据库事务');
    await moduleTransaction(runtime, authority, owner, action, async () => {}, options);
    return callback();
  }
  const invocation = await runtime.db.transaction(async tx => {
    const admission = await lockAdmission(tx, runtime, authority,
      ['identity', owner, ...options.participants ?? [], ...Object.keys(options.expectedModuleEpochs ?? {})], 'read', undefined, true);
    assertExpectedEpochs(admission, options.expectedModuleEpochs);
    return insertInvocation(tx, authority, owner, action, admission);
  });
  const context: Context = { runtime, invocation, authorizationVersion: invocation.authorizationVersion, expected: stampsById(invocation.epochs) };
  try {
    return await invocations.run(context, async () => {
      const result = await callback();
      await runtime.db.transaction(tx => completeInvocation(tx, invocation.id));
      return result;
    });
  } catch (error) {
    const failureCode = error instanceof DomainError ? error.code : 'INVOCATION_FAILED';
    const invalidated = failureCode.startsWith('MODULE_') || failureCode.startsWith('AUTHORIZATION_');
    // Only this execution outcome is settled here. No business callback or permission bypass is exposed.
    await runtime.db.update(moduleInvocations).set({
      status: invalidated ? 'invalidated' : 'failed', failureCode, completedAt: new Date().toISOString(),
    }).where(and(eq(moduleInvocations.id, invocation.id), eq(moduleInvocations.tenantId, authority.tenantId), eq(moduleInvocations.status, 'active')));
    throw error;
  }
}

function assertExpectedEpochs(admission: Admission, expected: Readonly<Record<string, number>> | undefined): void {
  for (const [moduleId, epoch] of Object.entries(expected ?? {})) {
    if (!Number.isSafeInteger(epoch) || epoch <= 0 || admission.bindings.get(moduleId)?.epoch !== epoch) {
      throw new DomainError(409, 'MODULE_EPOCH_CHANGED', `模块 ${moduleId} 已启停或更新；旧页面内容尚未提交，请重新核对后再操作`);
    }
  }
}

export function assertModuleTransaction(tx: ModuleTransaction, tenantId: string, owner: string): void {
  if (settlementDatabases.getStore()?.tx === tx) throw new DomainError(409, 'JOB_SETTLEMENT_SCOPE', '作业结果结算不能提交新的业务意图');
  const admission = transactions.get(tx);
  if (!admission || admission.tenantId !== tenantId || !admission.usedModuleIds.includes(owner)) {
    throw new DomainError(409, 'MODULE_TRANSACTION_REQUIRED', `模块 ${owner} 的写入必须使用已准入事务`);
  }
}

export function assertAuthorizationWriteTransaction(tx: ModuleTransaction, tenantId: string): void {
  const admission = transactions.get(tx);
  if (!admission || admission.tenantId !== tenantId || admission.authorization !== 'write') {
    throw new DomainError(409, 'AUTHORIZATION_WRITE_TRANSACTION_REQUIRED', '授权变更必须先锁定租户授权版本');
  }
}

export function currentModuleJob(runtime: Runtime): ModuleJobExecution | undefined {
  const settlement = settlementDatabases.getStore();
  if (settlement && sameRuntime(settlement.runtime, runtime)) return settlement.job;
  const context = invocations.getStore();
  return context && sameRuntime(context.runtime, runtime) ? context.job : undefined;
}

export function captureModuleInvocationSource(runtime: Runtime, tx: ModuleTransaction, sourceOwner: string): ModuleInvocationSource {
  const context = invocations.getStore();
  if (!context || !context.admission || context.transaction !== tx || !sameRuntime(context.runtime, runtime)) {
    throw new DomainError(409, 'MODULE_TRANSACTION_REQUIRED', '持久操作必须与已准入的源操作一起创建');
  }
  assertModuleTransaction(tx, context.invocation.tenantId, sourceOwner);
  return {
    authority: authorityFor(context.invocation), invocationId: context.invocation.id,
    authorizationVersion: context.invocation.authorizationVersion, epochs: context.invocation.epochs,
    sourceActorId: context.job?.sourceActorId ?? context.invocation.actorId,
    parentJobId: context.job?.id ?? null,
    bindings: context.admission.bindings,
    sourceOwner: context.job?.sourceOwner ?? context.invocation.owner,
    sourceKey: context.job?.sourceKey ?? context.invocation.action,
    jobFence: context.job?.fence ?? null, usedModuleIds: context.admission.usedModuleIds,
  };
}

export async function withResultSettlementDatabase<T>(runtime: Runtime, tx: ModuleTransaction, callback: () => Promise<T>): Promise<T> {
  return settlementDatabases.run({ runtime, tx }, callback);
}

export function assertExternalDispatchOutsideTransaction(runtime: Runtime): void {
  const context = invocations.getStore();
  if (sameRuntime(settlementDatabases.getStore()?.runtime, runtime) || (context?.transaction && sameRuntime(context.runtime, runtime))) {
    throw new DomainError(409, 'EXTERNAL_DISPATCH_INSIDE_TRANSACTION', '外部请求不能在授权或结果结算事务内执行');
  }
}

/** Bounded outcome writes still require the exact live job and native transport attempt. */
export async function moduleJobOutcomeTransaction<T>(runtime: Runtime, callback: (tx: ModuleTransaction) => Promise<T>, exclusive = false): Promise<T> {
  const settlement = settlementDatabases.getStore();
  if (settlement && sameRuntime(settlement.runtime, runtime) && settlement.job) {
    if (exclusive && !settlement.exclusive) throw new DomainError(409, 'JOB_LOCK_UPGRADE', '作业状态变更必须预先取得排他锁');
    return callback(settlement.tx);
  }
  const context = invocations.getStore();
  if (!context || !sameRuntime(context.runtime, runtime) || !context.job || settlement) {
    throw new DomainError(409, 'JOB_EXECUTION_REQUIRED', '该结果只能由当前持有租约的作业记录');
  }
  if (context.transaction) {
    if (exclusive) throw new DomainError(409, 'JOB_LOCK_UPGRADE', '作业状态变更不能倒序升级执行锁');
    return settlementDatabases.run({ runtime, tx: context.transaction, job: context.job }, () => callback(context.transaction!));
  }
  return runtime.db.transaction(async tx => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, context.job!.tenantId)).for('share');
    await lockModuleJobLease(tx, runtime, context.job!, context.invocation.id, exclusive);
    return settlementDatabases.run({ runtime, tx, job: context.job, exclusive }, () => callback(tx));
  });
}

export async function claimModuleJobInvocation(
  runtime: Runtime,
  candidate: ModuleJobRecord,
  broker: { id: string; name: string; retryCount: number; signal: AbortSignal },
  retryLimit: number,
): Promise<ClaimedModuleJob | null> {
  if (candidate.deploymentHash !== runtime.moduleManifest.hash) throw new DomainError(409, 'JOB_DEPLOYMENT_UNSUPPORTED', '当前部署不能解释该作业的完整能力集合');
  const authority = authorityFor(candidate);
  const expected = { authorizationVersion: candidate.authorizationVersion, expected: stampsById(candidate.epochs) };
  return runtime.db.transaction(async tx => {
    const admission = await lockAdmission(tx, runtime, authority, ['identity', ...candidate.requiredModuleIds], 'read', expected);
    const [proof] = await tx.select({ actorId: moduleInvocations.actorId, jobId: moduleInvocations.jobId }).from(moduleInvocations).where(and(
      eq(moduleInvocations.id, candidate.sourceInvocationId), eq(moduleInvocations.tenantId, candidate.tenantId),
      eq(moduleInvocations.authorizationVersion, candidate.authorizationVersion), eq(moduleInvocations.epochs, candidate.epochs),
      sql`${candidate.sourceOwner} = any(${moduleInvocations.usedModuleIds})`,
    ));
    if (!proof || proof.jobId !== candidate.parentJobId) throw new DomainError(409, 'JOB_SOURCE_UNVERIFIABLE', '作业的原始源操作无法核验');
    if (candidate.parentJobId) {
      const [parent] = await tx.select({ actorId: moduleJobs.sourceActorId }).from(moduleJobs).where(and(
        eq(moduleJobs.id, candidate.parentJobId), eq(moduleJobs.tenantId, candidate.tenantId),
      ));
      if (!parent || parent.actorId !== candidate.sourceActorId) throw new DomainError(409, 'JOB_SOURCE_UNVERIFIABLE', '作业来源链已不可核验');
    } else if (proof.actorId !== candidate.sourceActorId) {
      throw new DomainError(409, 'JOB_SOURCE_UNVERIFIABLE', '作业来源主体与原操作不符');
    }
    if (candidate.sourceActorId && candidate.sourceActorId !== candidate.actorId) {
      const [source] = await tx.select({ active: people.active }).from(people).where(and(
        eq(people.tenantId, candidate.tenantId), eq(people.id, candidate.sourceActorId),
      ));
      if (!source?.active) throw new DomainError(403, 'JOB_SOURCE_ACTOR_INACTIVE', '原作业来源人员已不可用');
    }
    const [current] = await tx.select().from(moduleJobs).where(and(
      eq(moduleJobs.tenantId, candidate.tenantId), eq(moduleJobs.id, candidate.id),
      sql`${moduleJobs.availableAt} <= clock_timestamp()`,
    )).for('update');
    if (!current || !['queued', 'running', 'retry_wait'].includes(current.status)) return null;
    if (current.transportId !== broker.id || current.queueName !== broker.name) {
      throw new DomainError(409, 'JOB_TRANSPORT_MISMATCH', '该投递不再是作业的当前投递');
    }
    await assertBrokerLease(tx, broker.name, broker.id, broker.retryCount);
    if (current.status === 'running' && current.brokerRetryCount === broker.retryCount) return null;
    const failureCount = current.failureCount + (current.status === 'running' ? 1 : 0);
    if (failureCount > retryLimit) throw new DomainError(409, 'JOB_RETRY_EXHAUSTED', '原作业的重试预算已耗尽');
    if (current.currentInvocationId) await tx.update(moduleInvocations).set({
      status: 'invalidated', failureCode: 'JOB_LEASE_SUPERSEDED', completedAt: new Date().toISOString(),
    }).where(and(eq(moduleInvocations.id, current.currentInvocationId), eq(moduleInvocations.status, 'active')));
    const token = randomUUID(), fence = current.fence + 1;
    const [invocation] = await tx.insert(moduleInvocations).values({
      tenantId: current.tenantId, actorId: current.actorId, systemSource: current.systemSource,
      owner: current.owner, action: `job.${current.key}`, authorizationVersion: current.authorizationVersion,
      epochs: current.epochs, usedModuleIds: admission.usedModuleIds, jobId: current.id, jobFence: fence,
    }).returning();
    if (!invocation) throw new Error('Job invocation insertion returned no record');
    const [job] = await tx.update(moduleJobs).set({
      status: 'running', reason: null, attempt: current.attempt + 1, failureCount, fence, workerId: runtime.instanceId,
      leaseToken: token, leaseUntil: sql`clock_timestamp() + ${MODULE_JOB_LEASE_SECONDS} * interval '1 second'`,
      currentInvocationId: invocation.id, brokerRetryCount: broker.retryCount, updatedAt: new Date().toISOString(),
    }).where(eq(moduleJobs.id, current.id)).returning();
    if (!job) throw new Error('Job claim returned no record');
    const execution: ModuleJobExecution = Object.freeze({
      id: job.id, tenantId: job.tenantId, key: job.key, authority: Object.freeze(authority),
      sourceOwner: job.sourceOwner, sourceKey: job.sourceKey, sourceActorId: job.sourceActorId,
      payload: Object.freeze(job.payload), token, fence, attempt: job.attempt,
      workerId: runtime.instanceId, queueName: job.queueName, transportId: broker.id, brokerRetryCount: broker.retryCount, signal: broker.signal,
    });
    const claimed = { job, invocation, execution };
    claimedJobs.set(claimed, runtime);
    return claimed;
  });
}

export async function runClaimedModuleJob<T>(runtime: Runtime, claimed: ClaimedModuleJob, callback: () => Promise<T>): Promise<T> {
  if (!sameRuntime(claimedJobs.get(claimed), runtime) || invocations.getStore()) {
    throw new DomainError(409, 'JOB_EXECUTION_REQUIRED', '作业执行必须来自本进程的真实条件认领');
  }
  claimedJobs.delete(claimed);
  return invocations.run({
    runtime, invocation: claimed.invocation, authorizationVersion: claimed.job.authorizationVersion,
    expected: stampsById(claimed.job.epochs), job: claimed.execution,
  }, callback);
}

export async function lockModuleJobLease(
  tx: ModuleTransaction, runtime: Runtime, execution: ModuleJobExecution, invocationId?: string, exclusive = false,
): Promise<ModuleJobRecord> {
  const [job] = await tx.select().from(moduleJobs).where(and(
    eq(moduleJobs.id, execution.id), eq(moduleJobs.tenantId, execution.tenantId),
    eq(moduleJobs.status, 'running'), eq(moduleJobs.workerId, runtime.instanceId),
    eq(moduleJobs.fence, execution.fence), eq(moduleJobs.leaseToken, execution.token),
    eq(moduleJobs.transportId, execution.transportId), eq(moduleJobs.brokerRetryCount, execution.brokerRetryCount),
    sql`${moduleJobs.leaseUntil} > clock_timestamp()`,
    ...(invocationId ? [eq(moduleJobs.currentInvocationId, invocationId)] : []),
  )).for(exclusive ? 'update' : 'key share');
  if (!job) throw new DomainError(409, 'JOB_LEASE_LOST', '作业执行租约已失效，旧执行不能继续写入');
  await assertBrokerLease(tx, job.queueName, execution.transportId, execution.brokerRetryCount);
  return job;
}

async function assertBrokerLease(tx: ModuleTransaction, queueName: string, transportId: string, retryCount: number): Promise<void> {
  const result = await tx.execute(sql`
    select id from pgboss.job
    where name=${queueName} and id=${transportId}::uuid and state='active' and retry_count=${retryCount}
      and started_on + expire_seconds * interval '1 second' > clock_timestamp()
    for key share
  `);
  if (result.rows.length !== 1) throw new DomainError(409, 'JOB_LEASE_LOST', '投递的原认领已过期或被其他进程替代');
}

function authorityFor(record: { tenantId: string; actorId: string | null; systemSource: string | null }): ModuleAuthority {
  if (record.actorId) return { tenantId: record.tenantId, personId: record.actorId };
  if (record.systemSource) return { tenantId: record.tenantId, system: record.systemSource };
  throw new DomainError(409, 'JOB_AUTHORITY_INVALID', '执行记录缺少可核验的主体');
}

async function lockAdmission(
  tx: ModuleTransaction,
  runtime: Runtime,
  authority: ModuleAuthority,
  roots: string[],
  authorization: 'read' | 'write',
  context?: { authorizationVersion: number; expected: ReadonlyMap<string, ModuleInvocationStamp> },
  snapshotAll = false,
): Promise<Admission> {
  await assertDeploymentExecution(runtime, tx);
  const [tenant] = await tx.select({ authorizationVersion: tenants.authorizationVersion }).from(tenants)
    .where(eq(tenants.id, authority.tenantId)).for(authorization === 'write' ? 'update' : 'share');
  if (!tenant) throw new DomainError(403, 'TENANT_NOT_FOUND', '当前租户不可用');
  if (context && context.authorizationVersion !== tenant.authorizationVersion) {
    throw new DomainError(409, 'AUTHORIZATION_VERSION_CHANGED', '执行期间授权已变化，请重新发起操作');
  }
  if ('personId' in authority) {
    const [person] = await tx.select({ active: people.active }).from(people)
      .where(and(eq(people.tenantId, authority.tenantId), eq(people.id, authority.personId)));
    if (!person?.active) throw new DomainError(403, 'ACTOR_INACTIVE', '当前人员不可用或已停用');
  } else if (!authority.system || authority.system.length > 100) {
    throw new DomainError(403, 'SYSTEM_SOURCE_REQUIRED', '后台执行必须有明确的来源');
  }
  const initial = await tx.select().from(tenantModuleBindings).where(eq(tenantModuleBindings.tenantId, authority.tenantId));
  const initialById = new Map(initial.map(binding => [binding.moduleId, binding]));
  const usedModuleIds = dependencyClosure(roots, initialById);
  const lockIds = snapshotAll ? initial.map(binding => binding.moduleId).sort() : usedModuleIds;
  const locked = await tx.select().from(tenantModuleBindings).where(and(
    eq(tenantModuleBindings.tenantId, authority.tenantId), inArray(tenantModuleBindings.moduleId, lockIds),
  )).orderBy(sql`${tenantModuleBindings.moduleId} collate "C"`).for('share');
  const bindings = new Map(locked.map(binding => [binding.moduleId, binding]));
  for (const id of usedModuleIds) {
    const binding = bindings.get(id);
    if (!binding) throw new DomainError(409, 'MODULE_NOT_PROVISIONED', `模块 ${id} 尚未登记`);
    const expected = context?.expected.get(id) ?? initialById.get(id);
    if ((context && !context.expected.has(id)) || !expected || !sameConfiguration(binding, expected)) {
      throw new DomainError(409, 'MODULE_EPOCH_CHANGED', `模块 ${id} 的执行版本已变化，请重新发起操作`);
    }
    if (binding.retiredAt || binding.state !== 'enabled') {
      throw new DomainError(409, 'MODULE_NOT_ENABLED', `模块 ${id} 当前不接受普通业务写入`);
    }
    const definition = runtime.moduleManifest.modules.find(module => module.id === id);
    if (!definition || binding.installedVersion !== definition.version || binding.contractVersion !== definition.contractVersion
      || binding.protected !== definition.protected || !sameIds(binding.dependencies, definition.dependencies)) {
      throw new DomainError(409, 'MODULE_CONFIGURATION_STALE', `模块 ${id} 的登记配置与当前部署不兼容，请同步部署后重试`);
    }
  }
  // A provider added during the lock acquisition must not be acquired after business/lower-ID locks.
  const currentClosure = dependencyClosure(roots, bindings);
  if (!sameIds(currentClosure, usedModuleIds)) throw new DomainError(409, 'MODULE_DEPENDENCIES_CHANGED', '模块依赖已变化，请重新发起操作');
  const snapshot = initial.map(binding => {
    const current = bindings.get(binding.moduleId) ?? binding;
    return { moduleId: current.moduleId, epoch: current.epoch, configurationVersion: current.configurationVersion, dependencies: [...current.dependencies] };
  });
  return { tenantId: authority.tenantId, authorization, authorizationVersion: tenant.authorizationVersion, bindings, usedModuleIds, snapshot };
}

async function insertInvocation(
  tx: ModuleTransaction, authority: ModuleAuthority, owner: string, action: string, admission: Admission,
): Promise<Invocation> {
  const [invocation] = await tx.insert(moduleInvocations).values({
    tenantId: authority.tenantId, actorId: 'personId' in authority ? authority.personId : null,
    systemSource: 'system' in authority ? authority.system : null, owner, action,
    authorizationVersion: admission.authorizationVersion,
    epochs: admission.snapshot,
    usedModuleIds: admission.usedModuleIds,
  }).returning();
  if (!invocation) throw new Error('Invocation insertion returned no record');
  return invocation;
}

async function lockInvocation(tx: ModuleTransaction, context: Context, required: string[]): Promise<Invocation> {
  const [current] = await tx.select().from(moduleInvocations).where(and(
    eq(moduleInvocations.id, context.invocation.id), eq(moduleInvocations.tenantId, context.invocation.tenantId),
  )).for('update');
  if (!current || current.status !== 'active') throw new DomainError(409, 'MODULE_INVOCATION_INVALIDATED', '原执行已结束或被关闭，不能继续提交业务');
  if (required.some(id => !current.usedModuleIds.includes(id))) {
    const usedModuleIds = [...new Set([...current.usedModuleIds, ...required])].sort();
    await tx.update(moduleInvocations).set({ usedModuleIds }).where(eq(moduleInvocations.id, current.id));
    return { ...current, usedModuleIds };
  }
  return current;
}

async function completeInvocation(tx: ModuleTransaction, id: string): Promise<void> {
  const [completed] = await tx.update(moduleInvocations).set({ status: 'completed', completedAt: new Date().toISOString() })
    .where(and(eq(moduleInvocations.id, id), eq(moduleInvocations.status, 'active'))).returning({ id: moduleInvocations.id });
  if (!completed) throw new DomainError(409, 'MODULE_INVOCATION_INVALIDATED', '原执行已失效，不能标记为完成');
}

function requireSameAuthority(context: Context, runtime: Runtime, authority: ModuleAuthority): void {
  const actorId = 'personId' in authority ? authority.personId : null;
  if (!sameRuntime(context.runtime, runtime) || context.invocation.tenantId !== authority.tenantId || context.invocation.actorId !== actorId) {
    throw new DomainError(403, 'MODULE_INVOCATION_AUTHORITY_MISMATCH', '嵌套业务执行不能切换租户或执行主体');
  }
}

function sameRuntime(left: Runtime | undefined, right: Runtime): boolean {
  return left === right || Boolean(left && left.db === right.db && left.boss === right.boss
    && left.moduleManifest && left.moduleManifest.hash === right.moduleManifest.hash);
}

function dependencyClosure(roots: readonly string[], bindings: Map<string, Binding>): string[] {
  const done = new Set<string>(), visiting = new Set<string>();
  const visit = (id: string): void => {
    if (done.has(id)) return;
    if (visiting.has(id)) throw new DomainError(409, 'MODULE_DEPENDENCY_CYCLE', '持久模块依赖包含循环');
    const binding = bindings.get(id);
    if (!binding) throw new DomainError(409, 'MODULE_NOT_PROVISIONED', `模块 ${id} 或其依赖尚未登记`);
    visiting.add(id);
    for (const dependency of binding.dependencies) visit(dependency);
    visiting.delete(id);
    done.add(id);
  };
  for (const root of roots) visit(root);
  return [...done].sort();
}

function stampsById(stamps: ModuleInvocationStamp[]): Map<string, ModuleInvocationStamp> {
  return new Map(stamps.map(stamp => [stamp.moduleId, stamp]));
}

function sameConfiguration(binding: Binding, expected: ModuleInvocationStamp): boolean {
  return binding.epoch === expected.epoch && binding.configurationVersion === expected.configurationVersion
    && sameIds(binding.dependencies, expected.dependencies);
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every(id => right.includes(id));
}
