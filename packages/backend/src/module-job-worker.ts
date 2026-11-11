import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { moduleJobTransportSchema, type ModuleJobContract, type ModuleJobKey } from '@yfp/contracts';
import {
  describeModuleJobContract, moduleInvocations, moduleJobs, MODULE_JOB_HEARTBEAT_MS, MODULE_JOB_LEASE_SECONDS,
  MODULE_JOB_BROKER_HEARTBEAT_SECONDS, registerRuntimeWorkerSupport, runtimeDeploymentAllowsExecution,
  tenants, type ModuleJobRecord, type Runtime,
} from '@yfp/database';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { JobWithMetadata } from 'pg-boss';
import { DomainError } from './errors.js';
import { recordScheduledTick } from './scheduled-job-ticks.js';
import {
  claimModuleJobInvocation, moduleJobOutcomeTransaction, runClaimedModuleJob, withResultSettlementDatabase,
  type ModuleJobExecution, type ModuleTransaction,
} from './tenant-transaction.js';
import {
  isPendingModuleJob, ModuleJobDisposition, moduleJobPayloadFingerprint, publishModuleJobTransport,
  readyModuleJobQueues, recordModuleJobQuarantine, terminalizeModuleJob, type ModuleJobFinalizer,
} from './module-jobs.js';

export type ModuleJobWorkerDefinition = {
  name: ModuleJobKey; owner: string; contractVersion: number; contractHash: string; queueName: string;
  localConcurrency: number; contract: ModuleJobContract;
  execute: (payload: unknown, signal: AbortSignal) => Promise<void>;
  settle?: ModuleJobFinalizer;
  /** A scheduled wake; what it returns becomes its one-line summary (a count, or text naming no tenant's data). */
  enqueueScheduled?: (now: Date) => Promise<void | string | number>;
};
type ExecutionHooks = {
  signal?: AbortSignal;
  stopping?: () => boolean;
  active?: (entry: { execution: ModuleJobExecution; stop: () => void }, register: boolean) => void;
  claiming?: (pending: Promise<unknown>) => void;
};
const schedulePayload = z.object({}).strict();
const pulseIntervalMs = 5_000;

export async function executeModuleJob(
  runtime: Runtime, worker: ModuleJobWorkerDefinition, broker: JobWithMetadata<unknown>, hooks: ExecutionHooks = {},
): Promise<void> {
  if (hooks.stopping?.()) return;
  if (!await runtimeDeploymentAllowsExecution(runtime)) return;
  const envelope = moduleJobTransportSchema.safeParse(broker.data);
  if (!envelope.success) {
    await recordModuleJobQuarantine(runtime, { queueName: broker.name, transportId: broker.id, payload: broker.data, reason: 'JOB_ENVELOPE_INVALID' });
    return;
  }
  const [candidate] = await runtime.db.select().from(moduleJobs).where(eq(moduleJobs.id, envelope.data.jobId));
  if (!candidate) {
    await recordModuleJobQuarantine(runtime, { queueName: broker.name, transportId: broker.id, payload: broker.data, reason: 'JOB_INTENT_MISSING' });
    return;
  }
  if (candidate.queueName !== broker.name || broker.name !== worker.queueName) {
    await recordModuleJobQuarantine(runtime, { queueName: broker.name, transportId: broker.id, payload: broker.data, job: candidate, reason: 'JOB_ROUTE_MISMATCH' });
    return;
  }
  if (candidate.transportId !== broker.id) return;
  if (!supportsJob(runtime, worker, candidate)) {
    await rejectJob(runtime, candidate, worker, 'quarantined', 'JOB_CONTRACT_UNSUPPORTED', false);
    return;
  }
  const parsed = worker.contract.input.safeParse(candidate.payload);
  if (!parsed.success || moduleJobPayloadFingerprint(candidate) !== candidate.payloadHash) {
    await rejectJob(runtime, candidate, worker, 'quarantined', 'JOB_PAYLOAD_INVALID', false);
    return;
  }
  if (!isPendingModuleJob(candidate)) {
    await finalizeModuleJob(runtime, worker, candidate);
    return;
  }
  const controller = new AbortController();
  const signal = AbortSignal.any([broker.signal, controller.signal, ...(hooks.signal ? [hooks.signal] : [])]);
  let claimed;
  if (hooks.stopping?.()) return;
  try {
    const pending = claimModuleJobInvocation(runtime, candidate, { id: broker.id, name: broker.name, retryCount: broker.retryCount, signal }, worker.contract.retryLimit);
    hooks.claiming?.(pending);
    claimed = await pending;
  } catch (error) {
    if (error instanceof DomainError && error.code === 'DEPLOYMENT_FENCED') return;
    if (error instanceof DomainError && error.code === 'JOB_LEASE_LOST') return;
    if (error instanceof DomainError && error.code === 'JOB_TRANSPORT_MISMATCH') return;
    if (error instanceof DomainError && error.code === 'JOB_RETRY_EXHAUSTED') {
      await rejectJob(runtime, candidate, worker, 'failed', error.code);
      return;
    }
    if (error instanceof DomainError && (error.code === 'JOB_SOURCE_UNVERIFIABLE' || error.code === 'JOB_DEPLOYMENT_UNSUPPORTED')) {
      await rejectJob(runtime, candidate, worker, 'quarantined', error.code, false);
      return;
    }
    if (isAdmissionRejection(error)) {
      await rejectJob(runtime, candidate, worker, 'cancelled', error.code);
      return;
    }
    throw error;
  }
  if (!claimed) return;
  const execution = claimed.execution;
  let renewing = false;
  const timer = setInterval(() => {
    if (renewing || controller.signal.aborted) return;
    renewing = true;
    void renewModuleJobLease(runtime, execution).then(renewed => {
      if (!renewed) controller.abort(new DomainError(409, 'JOB_LEASE_LOST', '作业租约已失效'));
    }).catch(error => {
      controller.abort(new DomainError(409, 'JOB_LEASE_LOST', '无法核验作业租约'));
      console.error(JSON.stringify({ event: 'module_job_heartbeat_failed', jobId: execution.id, kind: error instanceof Error ? error.name : 'unknown' }));
    }).finally(() => { renewing = false; });
  }, MODULE_JOB_HEARTBEAT_MS);
  const active = { execution, stop: () => { clearInterval(timer); controller.abort(new DomainError(409, 'JOB_LEASE_LOST', 'Worker 正在停止')); } };
  hooks.active?.(active, true);
  try {
    if (hooks.stopping?.()) return;
    await runClaimedModuleJob(runtime, claimed, async () => {
      try {
        await worker.execute(parsed.data, signal);
        await finishClaimedJob(runtime, worker, execution.id, 'completed', null);
      } catch (error) {
        if (hooks.stopping?.()) return;
        if (error instanceof DomainError && error.code === 'JOB_LEASE_LOST') return;
        if (error instanceof ModuleJobDisposition && error.disposition === 'defer') {
          await deferClaimedJob(runtime, execution, error.until!, error.reason);
          return;
        }
        if (error instanceof ModuleJobDisposition) {
          await finishClaimedJob(runtime, worker, execution.id, error.disposition === 'quarantined' ? 'quarantined' : 'failed', error.reason);
          return;
        }
        if (isAdmissionRejection(error)) {
          await finishClaimedJob(runtime, worker, execution.id, 'cancelled', error.code);
          return;
        }
        const terminal = await moduleJobOutcomeTransaction(runtime, async tx => {
          const [job] = await tx.select().from(moduleJobs).where(eq(moduleJobs.id, execution.id));
          if (!job) throw new Error('Claimed job disappeared');
          const failures = job.failureCount + 1;
          await tx.update(moduleJobs).set({ failureCount: failures }).where(eq(moduleJobs.id, job.id));
          if (failures > worker.contract.retryLimit) {
            return terminalizeModuleJob(tx, { ...job, failureCount: failures }, 'failed', 'JOB_RETRY_EXHAUSTED');
          }
          await pauseAttempt(tx, job, 'JOB_TRANSIENT_FAILURE', new Date(Date.now() + worker.contract.retryDelaySeconds * 1000), false);
          return null;
        }, true);
        if (!terminal) throw error;
        await finalizeModuleJob(runtime, worker, terminal);
      }
    });
  } catch (error) {
    if (!(error instanceof DomainError && error.code === 'JOB_LEASE_LOST')) throw error;
  } finally {
    clearInterval(timer);
    hooks.active?.(active, false);
  }
}

export async function renewModuleJobLease(runtime: Runtime, execution: ModuleJobExecution): Promise<boolean> {
  if (!await runtimeDeploymentAllowsExecution(runtime)) return false;
  const renewed = await runtime.db.update(moduleJobs).set({
    leaseUntil: sql`clock_timestamp() + ${MODULE_JOB_LEASE_SECONDS} * interval '1 second'`,
    updatedAt: new Date().toISOString(),
  }).where(and(
    eq(moduleJobs.id, execution.id), eq(moduleJobs.tenantId, execution.tenantId), eq(moduleJobs.status, 'running'),
    eq(moduleJobs.workerId, runtime.instanceId), eq(moduleJobs.fence, execution.fence), eq(moduleJobs.leaseToken, execution.token),
    eq(moduleJobs.transportId, execution.transportId), eq(moduleJobs.brokerRetryCount, execution.brokerRetryCount),
    sql`${moduleJobs.leaseUntil} > clock_timestamp()`,
    sql`exists (select 1 from pgboss.job native where native.id=${execution.transportId}::uuid
      and native.name=${execution.queueName} and native.state='active' and native.retry_count=${execution.brokerRetryCount}
      and native.started_on + native.expire_seconds * interval '1 second' > clock_timestamp())`,
  )).returning({ id: moduleJobs.id });
  return renewed.length === 1;
}


async function finishClaimedJob(runtime: Runtime, worker: ModuleJobWorkerDefinition, id: string, status: 'completed' | 'failed' | 'cancelled' | 'quarantined', reason: string | null): Promise<void> {
  const terminal = await moduleJobOutcomeTransaction(runtime, async tx => {
    const [job] = await tx.select().from(moduleJobs).where(eq(moduleJobs.id, id));
    if (!job) throw new Error('Claimed job disappeared');
    return terminalizeModuleJob(tx, job, status, reason);
  }, true);
  await finalizeModuleJob(runtime, worker, terminal);
}

async function deferClaimedJob(runtime: Runtime, execution: ModuleJobExecution, until: Date, reason: string): Promise<void> {
  await moduleJobOutcomeTransaction(runtime, async tx => {
    const [job] = await tx.select().from(moduleJobs).where(eq(moduleJobs.id, execution.id));
    if (!job) throw new Error('Deferred job disappeared');
    await pauseAttempt(tx, job, reason, until, true);
  }, true);
}

async function pauseAttempt(tx: ModuleTransaction, job: ModuleJobRecord, reason: string, until: Date, replaceTransport: boolean): Promise<void> {
  await tx.update(moduleJobs).set({
    status: 'retry_wait', reason, leaseToken: null, leaseUntil: null, fence: job.fence + 1,
    availableAt: until.toISOString(), ...(replaceTransport ? { transportId: null } : {}), updatedAt: new Date().toISOString(),
  }).where(eq(moduleJobs.id, job.id));
  if (job.currentInvocationId) await tx.update(moduleInvocations).set({
    status: 'invalidated', failureCode: reason, completedAt: new Date().toISOString(),
  }).where(and(eq(moduleInvocations.id, job.currentInvocationId), eq(moduleInvocations.status, 'active')));
}

async function rejectJob(runtime: Runtime, candidate: ModuleJobRecord, worker: ModuleJobWorkerDefinition, status: 'failed' | 'cancelled' | 'quarantined', reason: string, finalize = true): Promise<void> {
  const terminal = await runtime.db.transaction(async tx => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, candidate.tenantId)).for('share');
    const [job] = await tx.select().from(moduleJobs).where(and(eq(moduleJobs.id, candidate.id), eq(moduleJobs.tenantId, candidate.tenantId))).for('update');
    if (!job) return;
    return terminalizeModuleJob(tx, job, status, reason);
  });
  if (terminal && finalize) await finalizeModuleJob(runtime, worker, terminal);
}

export async function finalizeModuleJob(runtime: Runtime, worker: ModuleJobWorkerDefinition, candidate: ModuleJobRecord): Promise<void> {
  if (isPendingModuleJob(candidate) || candidate.finalizedAt || !supportsJob(runtime, worker, candidate)) return;
  if (candidate.reason === 'JOB_CONTRACT_UNSUPPORTED' || candidate.reason === 'JOB_PAYLOAD_INVALID' || candidate.reason === 'JOB_SOURCE_UNVERIFIABLE') return;
  if (!worker.contract.input.safeParse(candidate.payload).success || moduleJobPayloadFingerprint(candidate) !== candidate.payloadHash) return;
  await runtime.db.transaction(async tx => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, candidate.tenantId)).for('share');
    const [job] = await tx.select().from(moduleJobs).where(eq(moduleJobs.id, candidate.id)).for('update');
    if (!job || isPendingModuleJob(job) || job.finalizedAt) return;
    await settleOwner(runtime, worker, tx, job);
  });
}

async function settleOwner(runtime: Runtime, worker: ModuleJobWorkerDefinition, tx: ModuleTransaction, job: ModuleJobRecord): Promise<void> {
  if (job.finalizedAt) return;
  if (job.status !== 'completed' && worker.settle) {
    await withResultSettlementDatabase(runtime, tx, () => worker.settle!(tx, job, job.reason ?? 'JOB_FAILED'));
  }
  await tx.update(moduleJobs).set({ finalizedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }).where(eq(moduleJobs.id, job.id));
}

function supportsJob(runtime: Runtime, worker: ModuleJobWorkerDefinition, job: ModuleJobRecord): boolean {
  const descriptor = describeModuleJobContract(worker.contract, runtime.moduleManifest.hash);
  return job.key === worker.name && job.owner === worker.owner && job.action === worker.contract.action
    && job.contractVersion === worker.contractVersion && job.contractHash === worker.contractHash
    && job.moduleVersion === worker.contract.moduleVersion && job.deploymentHash === runtime.moduleManifest.hash
    && job.queueName === descriptor.queueName && worker.contract.purposes.includes(job.purpose);
}

function isAdmissionRejection(error: unknown): error is DomainError {
  return error instanceof DomainError && (error.status === 401 || error.status === 403
    || error.code.startsWith('MODULE_') || error.code.startsWith('AUTHORIZATION_'));
}

export class ModuleJobWorkerHost {
  private readonly controller = new AbortController();
  private readonly registrations: Array<{ name: string; id: string }> = [];
  private readonly active = new Map<string, { execution: ModuleJobExecution; stop: () => void }>();
  private readonly claiming = new Set<Promise<unknown>>();
  private timer?: ReturnType<typeof setInterval>;
  private pulsePromise?: Promise<void>;
  private stopping = false;
  private stopped?: Promise<void>;
  private started?: Promise<void>;

  constructor(private readonly runtime: Runtime, private readonly workers: readonly ModuleJobWorkerDefinition[]) {}

  start(): Promise<void> {
    this.started ??= this.startOnce();
    return this.started;
  }

  private async startOnce(): Promise<void> {
    if (this.runtime.role !== 'worker') throw new Error('A real Worker runtime is required');
    await this.runtime.db.select().from(moduleJobs).limit(0);
    for (const worker of this.workers) {
      if (this.stopping) return;
      const descriptor = describeModuleJobContract(worker.contract, this.runtime.moduleManifest.hash);
      if (descriptor.queueName !== worker.queueName || descriptor.contractHash !== worker.contractHash) throw new Error('Worker contract routing mismatch');
      await this.runtime.boss.createQueue(worker.queueName, {
        retryLimit: worker.contract.retryLimit, retryDelay: worker.contract.retryDelaySeconds,
        expireInSeconds: worker.contract.expireSeconds, heartbeatSeconds: MODULE_JOB_BROKER_HEARTBEAT_SECONDS,
      });
      const id = await this.runtime.boss.work(worker.queueName, {
        includeMetadata: true, batchSize: 1, localConcurrency: worker.localConcurrency, pollingIntervalSeconds: 0.5,
      }, async ([job]) => {
        if (!job || this.stopping) return;
        await executeModuleJob(this.runtime, worker, job, {
          signal: this.controller.signal, stopping: () => this.stopping,
          active: (entry, register) => {
            if (register) this.active.set(entry.execution.token, entry);
            else if (!this.stopping) this.active.delete(entry.execution.token);
          },
          claiming: pending => {
            this.claiming.add(pending);
            void pending.then(() => this.claiming.delete(pending), () => this.claiming.delete(pending));
          },
        });
      });
      this.registrations.push({ name: worker.queueName, id });
      if (worker.contract.schedule && worker.enqueueScheduled) {
        await this.runtime.boss.createQueue(descriptor.scheduleQueueName, {
          retryLimit: 2, retryDelay: 5, expireInSeconds: 60, heartbeatSeconds: MODULE_JOB_BROKER_HEARTBEAT_SECONDS,
        });
        const scheduleId = await this.runtime.boss.work<unknown>(descriptor.scheduleQueueName, { includeMetadata: true, batchSize: 1, localConcurrency: 1 }, async ([job]) => {
          if (!job || this.stopping) return;
          if (!schedulePayload.safeParse(job.data).success) {
            await recordModuleJobQuarantine(this.runtime, { queueName: job.name, transportId: job.id, payload: job.data, reason: 'SCHEDULE_ENVELOPE_INVALID' });
            return;
          }
          // A global wake is not a tenant intent and never replays a missed historical period.
          await recordScheduledTick(this.runtime, worker.name, () => worker.enqueueScheduled!(new Date()));
        });
        this.registrations.push({ name: descriptor.scheduleQueueName, id: scheduleId });
        await this.runtime.boss.schedule(descriptor.scheduleQueueName, worker.contract.schedule.cron, {}, { tz: worker.contract.schedule.tz });
      }
    }
    const deadline = Date.now() + 30_000;
    while (!this.stopping) {
      const ready = await readyModuleJobQueues(this.runtime.db, this.workers.map(worker => worker.queueName));
      if (this.workers.every(worker => ready.has(worker.queueName))) break;
      if (Date.now() >= deadline) throw new Error('Worker capability heartbeat did not become ready');
      await delay(100);
    }
    await registerRuntimeWorkerSupport(this.runtime, this.workers.map(worker => ({
      key: worker.name,
      contractVersion: worker.contractVersion,
      contractHash: worker.contractHash,
      queueName: worker.queueName,
    })));
    if (this.stopping) return;
    await this.pulse();
    this.timer = setInterval(() => {
      void this.pulse().catch(error => console.error(JSON.stringify({ event: 'module_job_dispatch_failed', kind: error instanceof Error ? error.name : 'unknown' })));
    }, pulseIntervalMs);
  }

  pulse(): Promise<void> {
    this.pulsePromise ??= this.dispatch().finally(() => { this.pulsePromise = undefined; });
    return this.pulsePromise;
  }

  private async dispatch(): Promise<void> {
    if (this.stopping || this.workers.length === 0) return;
    if (!await runtimeDeploymentAllowsExecution(this.runtime)) return;
    const byQueue = new Map(this.workers.map(worker => [worker.queueName, worker]));
    const supportedTerminal = or(...this.workers.map(worker => and(
      eq(moduleJobs.queueName, worker.queueName), eq(moduleJobs.contractHash, worker.contractHash),
      eq(moduleJobs.contractVersion, worker.contractVersion), eq(moduleJobs.key, worker.name),
      eq(moduleJobs.owner, worker.owner), eq(moduleJobs.action, worker.contract.action),
      eq(moduleJobs.moduleVersion, worker.contract.moduleVersion), eq(moduleJobs.deploymentHash, this.runtime.moduleManifest.hash),
    )))!;
    const rows = await this.runtime.db.select().from(moduleJobs).where(and(
      inArray(moduleJobs.queueName, [...byQueue.keys()]),
      or(
        sql`(${moduleJobs.status} in ('queued','retry_wait') and not exists (
          select 1 from pgboss.job native where native.id=${moduleJobs.transportId} and native.name=${moduleJobs.queueName}
          and native.state in ('created','retry','active')))`,
        sql`(${moduleJobs.status}='running' and (${moduleJobs.leaseUntil} <= clock_timestamp() or not exists (
          select 1 from pgboss.job native where native.id=${moduleJobs.transportId} and native.name=${moduleJobs.queueName}
          and native.state='active' and native.retry_count=${moduleJobs.brokerRetryCount})))`,
        and(sql`${moduleJobs.status} in ('completed','failed','cancelled','quarantined') and ${moduleJobs.finalizedAt} is null
          and (${moduleJobs.reason} is null or ${moduleJobs.reason} not in ('JOB_CONTRACT_UNSUPPORTED','JOB_PAYLOAD_INVALID','JOB_SOURCE_UNVERIFIABLE'))`, supportedTerminal),
      ),
    )).orderBy(moduleJobs.createdAt, moduleJobs.id).limit(100);
    const ready = await readyModuleJobQueues(this.runtime.db, [...byQueue.keys()]);
    for (const candidate of rows) {
      if (this.stopping) return;
      const worker = byQueue.get(candidate.queueName)!;
      let terminal: ModuleJobRecord | undefined;
      await this.runtime.db.transaction(async tx => {
        await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, candidate.tenantId)).for('share');
        let [job] = await tx.select().from(moduleJobs).where(eq(moduleJobs.id, candidate.id)).for('update', { skipLocked: true });
        if (!job) return;
        if (!supportsJob(this.runtime, worker, job)) {
          await terminalizeModuleJob(tx, job, 'quarantined', 'JOB_CONTRACT_UNSUPPORTED');
          return;
        }
        if (!isPendingModuleJob(job)) { terminal = job; return; }
        if (!worker.contract.input.safeParse(job.payload).success || moduleJobPayloadFingerprint(job) !== job.payloadHash) {
          await terminalizeModuleJob(tx, job, 'quarantined', 'JOB_PAYLOAD_INVALID');
          return;
        }
        const native = job.transportId ? await tx.execute<{ state: string; retry_count: number; start_after: string }>(sql`
          select state::text, retry_count, start_after::text from pgboss.job where name=${job.queueName} and id=${job.transportId}::uuid
        `) : null;
        const transport = native?.rows[0];
        if (transport?.state === 'failed') {
          await tx.update(moduleJobs).set({ failureCount: Math.max(job.failureCount + 1, worker.contract.retryLimit + 1) }).where(eq(moduleJobs.id, job.id));
          terminal = await terminalizeModuleJob(tx, job, 'failed', 'JOB_RETRY_EXHAUSTED');
          return;
        }
        if (transport?.state === 'cancelled') {
          terminal = await terminalizeModuleJob(tx, job, 'cancelled', 'TRANSPORT_CANCELLED');
          return;
        }
        if (job.status === 'running') {
          const timing = await tx.execute<{ expired: boolean }>(sql`select ${job.leaseUntil}::timestamptz <= clock_timestamp() as expired`);
          if (transport?.state === 'active' && transport.retry_count === job.brokerRetryCount && !timing.rows[0]?.expired) return;
          if (transport?.state === 'active' && transport.retry_count !== job.brokerRetryCount) return;
          const failureCount = job.failureCount + 1;
          await tx.update(moduleJobs).set({ failureCount }).where(eq(moduleJobs.id, job.id));
          if (failureCount > worker.contract.retryLimit) {
            terminal = await terminalizeModuleJob(tx, { ...job, failureCount }, 'failed', 'JOB_RETRY_EXHAUSTED');
            return;
          }
          const reuseNativeRetry = transport?.state === 'retry';
          await pauseAttempt(tx, job, 'JOB_LEASE_EXPIRED', reuseNativeRetry ? new Date(transport.start_after) : new Date(Date.now() + worker.contract.retryDelaySeconds * 1000), !reuseNativeRetry);
          [job] = await tx.select().from(moduleJobs).where(eq(moduleJobs.id, job.id));
          if (!job) return;
          if (reuseNativeRetry) return;
        } else if (transport && ['created', 'retry', 'active'].includes(transport.state)) {
          return;
        }
        if (!ready.has(job.queueName)) return;
        await publishModuleJobTransport(this.runtime, tx, job, worker.contract);
      });
      if (terminal) await finalizeModuleJob(this.runtime, worker, terminal);
    }
  }

  stop(): Promise<void> {
    this.stopped ??= this.stopOnce();
    return this.stopped;
  }

  private async stopOnce(): Promise<void> {
    this.stopping = true;
    await this.started?.catch(() => undefined);
    clearInterval(this.timer);
    for (const registration of this.registrations) await this.runtime.boss.offWork(registration.name, { id: registration.id, wait: false });
    await Promise.allSettled([...this.claiming]);
    if (this.pulsePromise) await this.pulsePromise;
    const active = [...this.active.values()];
    for (const entry of active) await releaseModuleJobLease(this.runtime, entry.execution);
    for (const entry of active) entry.stop();
    this.controller.abort(new Error('Worker stopping'));
    this.active.clear();
  }
}

async function releaseModuleJobLease(runtime: Runtime, execution: ModuleJobExecution): Promise<void> {
  await runtime.db.transaction(async tx => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, execution.tenantId)).for('share');
    const [job] = await tx.select().from(moduleJobs).where(and(
      eq(moduleJobs.id, execution.id), eq(moduleJobs.workerId, runtime.instanceId), eq(moduleJobs.status, 'running'),
      eq(moduleJobs.fence, execution.fence), eq(moduleJobs.leaseToken, execution.token),
    )).for('update');
    if (job) await pauseAttempt(tx, job, 'WORKER_STOPPING', new Date(), true);
  });
}
