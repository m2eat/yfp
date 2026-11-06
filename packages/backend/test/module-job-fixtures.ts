import { builtinModuleJobContracts, type ModuleJobKey } from '@yfp/contracts';
import { moduleJobs, MODULE_JOB_BROKER_HEARTBEAT_SECONDS, type ModuleJobRecord, type Runtime } from '@yfp/database';
import { and, eq, sql } from 'drizzle-orm';
import type { JobWithMetadata } from 'pg-boss';
import { tenantTransaction, type ModuleAuthority } from '../src/tenant-transaction.js';
import { executeModuleJob, finalizeModuleJob, type ModuleJobWorkerDefinition } from '../src/module-job-worker.js';
import { enqueueModuleJob, isPendingModuleJob, publishModuleJobTransport, type EnqueueModuleJobInput } from '../src/module-jobs.js';
import { createBackend, type BackendAssembly } from '../src/modules.js';

type NativeTransport = {
  id: string;
  name: string;
  data: unknown;
  retryCount: number;
  expireInSeconds: number;
  heartbeatSeconds: number | null;
};

/**
 * Explicitly drives one existing job intent in a service test without publishing Worker readiness.
 * It claims only the matching native row, so it cannot consume another test's queue work.
 */
export async function runModuleJobForTest(
  runtime: Runtime,
  key: ModuleJobKey,
  payload: Record<string, unknown>,
  execute?: () => Promise<void>,
  backend?: BackendAssembly,
  jobId?: string,
): Promise<void> {
  const assembly = backend ?? createBackend(runtime);
  const fixtureRuntime = assembly.runtime;
  if (fixtureRuntime.db !== runtime.db || fixtureRuntime.boss !== runtime.boss) {
    throw new Error('Module job fixture backend must share the supplied runtime database and broker');
  }
  const worker = assembly.workers.find(candidate => candidate.name === key);
  if (!worker) throw new Error(`Module job fixture has no registered worker for ${key}`);

  const matches = await fixtureRuntime.db.select().from(moduleJobs).where(and(
    eq(moduleJobs.key, key),
    ...(jobId ? [eq(moduleJobs.id, jobId)] : []),
    sql`${moduleJobs.payload} = ${JSON.stringify(payload)}::jsonb`,
  ));
  if (matches.length === 0) throw new Error(`Module job fixture requires an existing ${key} intent with the exact payload`);
  if (matches.length !== 1) throw new Error(`Module job fixture found multiple ${key} intents with the exact payload`);
  const candidate = matches[0]!;
  if (!isPendingModuleJob(candidate)) return finalizeModuleJob(fixtureRuntime, worker, candidate);
  await fixtureRuntime.boss.createQueue(worker.queueName, {
    retryLimit: worker.contract.retryLimit,
    retryDelay: worker.contract.retryDelaySeconds,
    expireInSeconds: worker.contract.expireSeconds,
    heartbeatSeconds: MODULE_JOB_BROKER_HEARTBEAT_SECONDS,
  });

  const prepared = await prepareTransport(fixtureRuntime, candidate, worker);
  if (!prepared) return;
  const broker = await claimTransport(fixtureRuntime, prepared);
  const fixtureWorker: ModuleJobWorkerDefinition = {
    ...worker,
    execute: async (data, signal) => {
      if (execute) return execute();
      return worker.execute(data, signal);
    },
  };

  try {
    await executeModuleJob(fixtureRuntime, fixtureWorker, broker);
    await fixtureRuntime.boss.complete(broker.name, { id: broker.id, retryCount: broker.retryCount });
    const [settled] = await fixtureRuntime.db.select().from(moduleJobs).where(eq(moduleJobs.id, candidate.id));
    if (settled) await finalizeModuleJob(fixtureRuntime, fixtureWorker, settled);
  } catch (error) {
    await fixtureRuntime.boss.fail(broker.name, { id: broker.id, retryCount: broker.retryCount });
    throw error;
  }
}

/** Creates an intent through the same source admission and enqueue path as production producers. */
export async function enqueueJobForTest(
  runtime: Runtime,
  sourceAuthority: ModuleAuthority,
  input: EnqueueModuleJobInput,
): Promise<ModuleJobRecord> {
  const contract = builtinModuleJobContracts[input.key];
  return tenantTransaction(
    runtime,
    sourceAuthority,
    input.source.owner,
    'test.enqueue_module_job',
    tx => enqueueModuleJob(runtime, tx, input),
    { participants: [...new Set([contract.owner, ...input.participants ?? []])] },
  );
}

async function prepareTransport(
  runtime: Runtime,
  candidate: ModuleJobRecord,
  worker: ModuleJobWorkerDefinition,
): Promise<ModuleJobRecord | null> {
  return runtime.db.transaction(async tx => {
    const [locked] = await tx.select().from(moduleJobs).where(and(
      eq(moduleJobs.id, candidate.id),
      eq(moduleJobs.tenantId, candidate.tenantId),
    )).for('update');
    if (!locked || !isPendingModuleJob(locked)) return null;
    if (locked.status === 'running') {
      throw new Error(`Module job fixture intent ${locked.id} is already claimed`);
    }


    const availableAt = sql`clock_timestamp()`;
    const [available] = await tx.update(moduleJobs).set({ availableAt, updatedAt: availableAt }).where(eq(moduleJobs.id, locked.id)).returning();
    if (!available) throw new Error('Module job fixture intent disappeared while preparing transport');

    if (available.transportId) {
      const native = await tx.execute<{ state: string }>(sql`
        select state::text from pgboss.job where name=${available.queueName} and id=${available.transportId}::uuid
      `);
      const state = native.rows[0]?.state;
      if (state === 'created' || state === 'retry') return available;
      if (state === 'active') throw new Error(`Module job fixture transport ${available.transportId} is already active`);
    }

    return publishModuleJobTransport(runtime, tx, available, worker.contract);
  });
}

async function claimTransport(runtime: Runtime, job: ModuleJobRecord): Promise<JobWithMetadata<unknown>> {
  if (!job.transportId) throw new Error('Module job fixture transport was not published');
  const claimed = await runtime.pool.query<NativeTransport>(`
    update pgboss.job
    set state='active',
      started_on=clock_timestamp(),
      heartbeat_on=clock_timestamp(),
      retry_count=case when started_on is null then retry_count else retry_count + 1 end
    where name=$1 and id=$2 and state in ('created', 'retry')
    returning id, name, data, retry_count as "retryCount", expire_seconds as "expireInSeconds", heartbeat_seconds as "heartbeatSeconds"
  `, [job.queueName, job.transportId]);
  const native = claimed.rows[0];
  if (!native) throw new Error(`Module job fixture could not claim transport ${job.transportId}`);
  return {
    ...native,
    signal: new AbortController().signal,
  } as JobWithMetadata<unknown>;
}
