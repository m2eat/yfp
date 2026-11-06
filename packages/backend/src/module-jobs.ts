import { randomUUID } from 'node:crypto';
import {
  builtinModuleJobContracts, type Actor, type ModuleInvocationStamp, type ModuleJobContract,
  type ModuleJobControlView, type ModuleJobKey, type ModuleJobPurpose, type ModuleJobStatus,
} from '@yfp/contracts';
import {
  describeModuleJobContract, moduleInvocations, moduleJobs, moduleJobQuarantines, moduleJobFingerprint,
  people, tenantModuleBindings, tenants, MODULE_JOB_BROKER_HEARTBEAT_SECONDS, type ModuleJobRecord, type Runtime,
} from '@yfp/database';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { fromDrizzle } from 'pg-boss';
import { DomainError } from './errors.js';
import { hasOrganizationAdmin } from './grants.js';
import {
  captureModuleInvocationSource, currentModuleJob, moduleJobOutcomeTransaction,
  withResultSettlementDatabase, type ModuleAuthority, type ModuleJobExecution, type ModuleTransaction,
} from './module-admission.js';

export { moduleJobOutcomeTransaction };
export type { ModuleJobExecution };
export type EnqueueModuleJobInput = {
  key: ModuleJobKey; authority?: ModuleAuthority; source: { owner: string; key: string };
  payload: Record<string, unknown>; dedupeKey: string; participants?: readonly string[];
  notBefore?: Date; purpose?: ModuleJobPurpose;
};
export type ModuleJobTerminalStatus = Extract<ModuleJobStatus, 'completed' | 'failed' | 'cancelled' | 'quarantined'>;
export type ModuleJobFinalizer = (tx: ModuleTransaction, job: ModuleJobRecord, reason: string) => Promise<void>;
const pendingStatuses = ['queued', 'running', 'retry_wait'] as const;

export class ModuleJobDisposition extends DomainError {
  constructor(readonly disposition: 'defer' | 'failed' | 'quarantined', readonly reason: string, readonly until?: Date) {
    super(409, disposition === 'defer' ? 'JOB_DEFERRED' : disposition === 'failed' ? 'JOB_FAILED' : 'JOB_QUARANTINED', reason);
  }
}
export function deferModuleJob(until: Date, reason: string): never {
  if (!Number.isFinite(until.getTime())) throw new DomainError(400, 'JOB_SCHEDULE_INVALID', '作业延期时间无效');
  throw new ModuleJobDisposition('defer', reason, until);
}
export function failModuleJob(reason: string): never { throw new ModuleJobDisposition('failed', reason); }
export function quarantineModuleJob(reason: string): never { throw new ModuleJobDisposition('quarantined', reason); }

export function requireModuleJob(runtime: Runtime, key: ModuleJobKey): ModuleJobExecution {
  const execution = currentModuleJob(runtime);
  if (!execution || execution.key !== key) throw new DomainError(409, 'JOB_EXECUTION_REQUIRED', '消费业务必须绑定当前真实作业认领');
  return execution;
}

export async function enqueueModuleJob(runtime: Runtime, tx: ModuleTransaction, input: EnqueueModuleJobInput): Promise<ModuleJobRecord> {
  if (!Object.hasOwn(builtinModuleJobContracts, input.key)) throw new DomainError(400, 'JOB_CONTRACT_UNKNOWN', '未注册的作业动作');
  if (!input.source.key.trim() || input.source.key.length > 500 || !input.dedupeKey.trim() || input.dedupeKey.length > 500) {
    throw new DomainError(400, 'JOB_SOURCE_INVALID', '作业必须保留明确的源操作和去重键');
  }
  const contract = builtinModuleJobContracts[input.key];
  const descriptor = describeModuleJobContract(contract, runtime.moduleManifest.hash);
  const payload = contract.input.parse(input.payload) as Record<string, unknown>;
  const source = captureModuleInvocationSource(runtime, tx, input.source.owner);
  const authority = input.authority ?? source.authority;
  if (authority.tenantId !== source.authority.tenantId) throw new DomainError(403, 'JOB_TENANT_MISMATCH', '作业不能跨租户转移源操作');
  const purpose = input.purpose ?? contract.purposes[0]!;
  if (!contract.purposes.includes(purpose)) throw new DomainError(400, 'JOB_PURPOSE_INVALID', '该动作不支持此执行目的');
  const actorId = 'personId' in authority ? authority.personId : null;
  const systemSource = 'system' in authority ? authority.system : null;
  const immutable = {
    key: input.key, owner: contract.owner, action: contract.action, contractVersion: contract.contractVersion,
    contractHash: descriptor.contractHash, moduleVersion: contract.moduleVersion, purpose,
    tenantId: authority.tenantId, actorId, systemSource, sourceOwner: input.source.owner, sourceKey: input.source.key, payload,
  };
  const payloadHash = moduleJobFingerprint(immutable);
  const findExisting = () => tx.select().from(moduleJobs).where(and(
    eq(moduleJobs.tenantId, authority.tenantId), eq(moduleJobs.key, input.key), eq(moduleJobs.dedupeKey, input.dedupeKey),
  ));
  const [existing] = await findExisting();
  if (existing) return replay(existing, payloadHash);
  const expected = new Map(source.epochs.map(stamp => [stamp.moduleId, stamp]));
  const requiredModuleIds = jobDependencyClosure(['identity', contract.owner, input.source.owner, ...input.participants ?? []], expected);
  const missingLocks = requiredModuleIds.filter(id => !source.bindings.has(id));
  const additional = missingLocks.length ? await tx.select().from(tenantModuleBindings).where(and(
    eq(tenantModuleBindings.tenantId, authority.tenantId), inArray(tenantModuleBindings.moduleId, missingLocks),
  )) : [];
  const additionalById = new Map(additional.map(binding => [binding.moduleId, binding]));
  for (const id of requiredModuleIds) {
    const binding = source.bindings.get(id) ?? additionalById.get(id), stamp = expected.get(id);
    if (!binding || !stamp) throw new DomainError(409, 'MODULE_NOT_PROVISIONED', `作业参与模块 ${id} 尚未登记`);
    if (binding.epoch !== stamp.epoch || binding.configurationVersion !== stamp.configurationVersion) {
      throw new DomainError(409, 'MODULE_EPOCH_CHANGED', '作业来源的执行版本已变化，不能换取新版本入队');
    }
    if (binding.state !== 'enabled' || binding.retiredAt) throw new DomainError(409, 'MODULE_NOT_ENABLED', `模块 ${id} 不接受新的作业意图`);
    const deployed = runtime.moduleManifest.modules.find(module => module.id === id);
    if (!deployed || deployed.version !== binding.installedVersion || deployed.contractVersion !== binding.contractVersion) {
      throw new DomainError(409, 'JOB_DEPLOYMENT_UNSUPPORTED', `当前制品不能解释模块 ${id} 的已登记版本`);
    }
  }
  if (actorId && (!('personId' in source.authority) || source.authority.personId !== actorId)) {
    const [actor] = await tx.select({ active: people.active }).from(people).where(and(eq(people.tenantId, authority.tenantId), eq(people.id, actorId)));
    if (!actor?.active) throw new DomainError(403, 'ACTOR_INACTIVE', '作业执行主体不可用');
  }
  const [tenant] = await tx.select({ version: tenants.authorizationVersion }).from(tenants).where(eq(tenants.id, authority.tenantId));
  if (tenant?.version !== source.authorizationVersion) throw new DomainError(409, 'AUTHORIZATION_VERSION_CHANGED', '源操作不能使用变化后的资格创建新作业');
  const availableAt = input.notBefore ?? new Date();
  if (!Number.isFinite(availableAt.getTime())) throw new DomainError(400, 'JOB_SCHEDULE_INVALID', '作业排队时间无效');
  const [created] = await tx.insert(moduleJobs).values({
    ...immutable, deploymentHash: runtime.moduleManifest.hash, queueName: descriptor.queueName,
    sourceInvocationId: source.invocationId, sourceActorId: source.sourceActorId, parentJobId: source.parentJobId,
    authorizationVersion: source.authorizationVersion, epochs: source.epochs, requiredModuleIds,
    payloadHash, dedupeKey: input.dedupeKey, availableAt: availableAt.toISOString(),
  }).onConflictDoNothing().returning();
  if (!created) {
    const [concurrent] = await findExisting();
    if (!concurrent) throw new Error('Job enqueue conflict returned no intent');
    return replay(concurrent, payloadHash);
  }
  if (!(await readyModuleJobQueues(tx, [created.queueName])).has(created.queueName)) return created;
  return publishModuleJobTransport(runtime, tx, created, contract);
}

export function moduleJobPayloadFingerprint(job: ModuleJobRecord): string {
  return moduleJobFingerprint({
    key: job.key, owner: job.owner, action: job.action, contractVersion: job.contractVersion,
    contractHash: job.contractHash, moduleVersion: job.moduleVersion, purpose: job.purpose,
    tenantId: job.tenantId, actorId: job.actorId, systemSource: job.systemSource,
    sourceOwner: job.sourceOwner, sourceKey: job.sourceKey, payload: job.payload,
  });
}

/** Caller owns the intent row (or its uncommitted insertion); no source metadata is refreshed here. */
export async function publishModuleJobTransport(runtime: Runtime, tx: ModuleTransaction, job: ModuleJobRecord, contract: ModuleJobContract): Promise<ModuleJobRecord> {
  const transportId = randomUUID();
  const sent = await runtime.boss.send(job.queueName, { jobId: job.id }, {
    id: transportId, startAfter: new Date(job.availableAt), retryLimit: contract.retryLimit,
    retryDelay: contract.retryDelaySeconds, expireInSeconds: contract.expireSeconds,
    heartbeatSeconds: MODULE_JOB_BROKER_HEARTBEAT_SECONDS, db: fromDrizzle(tx, sql),
  });
  if (sent !== transportId) throw new Error('Job transport publication did not retain its identifier');
  const [published] = await tx.update(moduleJobs).set({ transportId, updatedAt: new Date().toISOString() })
    .where(eq(moduleJobs.id, job.id)).returning();
  if (!published) throw new Error('Published job intent disappeared');
  return published;
}

export async function readyModuleJobQueues(db: Runtime['db'] | ModuleTransaction, names: readonly string[]): Promise<Set<string>> {
  if (names.length === 0) return new Set();
  const result = await db.execute<{ queue: string }>(sql`
    select distinct worker->>'queue' as queue from pgboss.instance instance
    cross join lateral jsonb_array_elements(instance.workers) worker
    where instance.name like 'yfp-worker:%' and instance.stopped_on is null
      and instance.heartbeat_on + instance.heartbeat_seconds * 3 * interval '1 second' > clock_timestamp()
      and worker->>'queue' = any(${sql.param([...names])}::text[])
  `);
  return new Set(result.rows.map(row => row.queue));
}

export async function cancelOwnedModuleJob<T>(
  runtime: Runtime, actor: Actor, jobId: string, callback: (tx: ModuleTransaction, job: ModuleJobRecord) => Promise<T>,
): Promise<T> {
  return runtime.db.transaction(async tx => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, actor.tenantId)).for('share');
    const [person] = await tx.select({ active: people.active }).from(people).where(and(eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId)));
    if (!person?.active) throw new DomainError(403, 'ACTOR_INACTIVE', '当前人员不可用');
    let [job] = await tx.select().from(moduleJobs).where(and(eq(moduleJobs.tenantId, actor.tenantId), eq(moduleJobs.id, jobId))).for('update');
    if (!job || job.actorId !== actor.personId) throw new DomainError(403, 'JOB_OWNER_REQUIRED', '只能取消自己的作业');
    if (isPendingModuleJob(job)) job = await terminalizeModuleJob(tx, job, 'cancelled', 'USER_CANCELLED');
    const result = await withResultSettlementDatabase(runtime, tx, () => callback(tx, job!));
    if (job.status === 'cancelled' && !job.finalizedAt) await tx.update(moduleJobs).set({ finalizedAt: new Date().toISOString() }).where(eq(moduleJobs.id, job.id));
    return result;
  });
}

/** Job row must already be locked FOR UPDATE. Finalization never alters the original intent. */
export async function terminalizeModuleJob(tx: ModuleTransaction, job: ModuleJobRecord, status: ModuleJobTerminalStatus, reason: string | null): Promise<ModuleJobRecord> {
  if (!isPendingModuleJob(job)) return job;
  const now = new Date().toISOString();
  const [updated] = await tx.update(moduleJobs).set({
    status, reason: status === 'completed' ? null : reason ?? 'JOB_FAILED',
    fence: job.fence + 1, leaseToken: null, leaseUntil: null,
    completedAt: now, updatedAt: now,
  }).where(eq(moduleJobs.id, job.id)).returning();
  if (!updated) throw new Error('Terminal job transition returned no record');
  if (status === 'quarantined' && job.transportId) {
    await insertModuleJobQuarantine(tx, {
      queueName: job.queueName, transportId: job.transportId, payload: { jobId: job.id }, reason: updated.reason!, job: updated,
    }, job.tenantId);
  }
  if (job.currentInvocationId) await tx.update(moduleInvocations).set({
    status: status === 'completed' ? 'completed' : status === 'failed' ? 'failed' : 'invalidated',
    failureCode: status === 'completed' ? null : reason ?? 'JOB_FAILED', completedAt: now,
  }).where(and(eq(moduleInvocations.id, job.currentInvocationId), eq(moduleInvocations.status, 'active')));
  return updated;
}

export function isPendingModuleJob(job: Pick<ModuleJobRecord, 'status'>): boolean {
  return (pendingStatuses as readonly string[]).includes(job.status);
}

type QuarantineInput = { queueName: string; transportId: string; payload: unknown; reason: string; job?: ModuleJobRecord };

export async function recordModuleJobQuarantine(
  runtime: Runtime, input: QuarantineInput,
): Promise<void> {
  await runtime.db.transaction(async tx => {
    let tenantId: string | null = null;
    if (input.job) {
      const [tenant] = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, input.job.tenantId)).for('share');
      tenantId = tenant?.id ?? null;
    }
    await insertModuleJobQuarantine(tx, input, tenantId);
  });
  console.error(JSON.stringify({ event: 'module_job_quarantined', jobId: input.job?.id ?? null, transportId: input.transportId, queue: input.queueName, reason: input.reason }));
}

async function insertModuleJobQuarantine(tx: ModuleTransaction, input: QuarantineInput, tenantId: string | null): Promise<void> {
  const payload = input.payload ?? null;
  const serialized = JSON.stringify(payload);
  await tx.insert(moduleJobQuarantines).values({
    tenantId, jobId: input.job?.id ?? null, transportId: input.transportId, queueName: input.queueName,
    payload: Buffer.byteLength(serialized) <= 65_536 ? payload : null,
    payloadHash: moduleJobFingerprint(payload), reason: input.reason,
  }).onConflictDoNothing();
}

export async function inspectModuleJobs(runtime: Runtime, actor: Actor): Promise<ModuleJobControlView> {
  return runtime.db.transaction(async tx => {
    if (!await hasOrganizationAdmin(tx, actor)) throw new DomainError(403, 'ORG_ADMIN_REQUIRED', '该操作需要组织管理员权限');
    const jobs = await tx.select().from(moduleJobs).where(eq(moduleJobs.tenantId, actor.tenantId)).orderBy(desc(moduleJobs.createdAt), desc(moduleJobs.id)).limit(50);
    const deployed = new Set(runtime.moduleManifest.modules.map(module => module.id));
    const descriptors = Object.values(builtinModuleJobContracts).filter(contract => deployed.has(contract.owner))
      .map(contract => describeModuleJobContract(contract, runtime.moduleManifest.hash));
    const ready = await readyModuleJobQueues(tx, [...new Set([...descriptors.map(descriptor => descriptor.queueName), ...jobs.map(job => job.queueName)])]);
    const quarantines = await tx.select({ id: moduleJobQuarantines.id, queueName: moduleJobQuarantines.queueName, reason: moduleJobQuarantines.reason, createdAt: moduleJobQuarantines.createdAt })
      .from(moduleJobQuarantines).where(eq(moduleJobQuarantines.tenantId, actor.tenantId)).orderBy(desc(moduleJobQuarantines.createdAt)).limit(50);
    return {
      jobs: jobs.map(job => ({
        id: job.id, key: job.key, owner: job.owner, action: job.action, contractVersion: job.contractVersion,
        contractHash: job.contractHash, moduleVersion: job.moduleVersion, purpose: job.purpose, status: job.status, reason: job.reason,
        queueName: job.queueName, deploymentHash: job.deploymentHash, failureCount: job.failureCount,
        finalizationPending: !isPendingModuleJob(job) && job.finalizedAt === null,
        actorId: job.actorId, sourceOwner: job.sourceOwner, sourceKey: job.sourceKey, sourceInvocationId: job.sourceInvocationId,
        parentJobId: job.parentJobId, attempt: job.attempt, fence: job.fence, leaseUntil: job.leaseUntil, availableAt: job.availableAt,
        awaitingWorker: ['queued', 'retry_wait'].includes(job.status) && !ready.has(job.queueName), createdAt: job.createdAt, completedAt: job.completedAt,
      })),
      readiness: descriptors.map(descriptor => ({ key: descriptor.key, owner: descriptor.owner, contractVersion: descriptor.contractVersion,
        contractHash: descriptor.contractHash, queueName: descriptor.queueName, ready: ready.has(descriptor.queueName) })),
      quarantines,
    };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

function replay(job: ModuleJobRecord, payloadHash: string): ModuleJobRecord {
  if (job.payloadHash !== payloadHash) throw new DomainError(409, 'JOB_IDEMPOTENCY_CONFLICT', '同一作业去重键对应了不同的业务意图');
  return job;
}

function jobDependencyClosure(roots: readonly string[], stamps: ReadonlyMap<string, ModuleInvocationStamp>): string[] {
  const seen = new Set<string>(), visiting = new Set<string>();
  const visit = (id: string): void => {
    if (seen.has(id)) return;
    if (visiting.has(id)) throw new DomainError(409, 'MODULE_DEPENDENCY_CYCLE', '原作业依赖包含循环');
    const stamp = stamps.get(id);
    if (!stamp) throw new DomainError(409, 'MODULE_NOT_PROVISIONED', `源操作没有模块 ${id} 的原始执行版本`);
    visiting.add(id);
    for (const dependency of stamp.dependencies) visit(dependency);
    visiting.delete(id);
    seen.add(id);
  };
  for (const root of roots) visit(root);
  return [...seen].sort();
}
