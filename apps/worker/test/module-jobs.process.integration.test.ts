import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assistantModels,
  closeRuntime,
  createRuntime,
  encryptAssistantModelApiKey,
  memberships,
  people,
  projects,
  roleGrants,
  teams,
  tenants,
  type Runtime,
} from '@yfp/database';
import type { Actor, ModuleInvocationStamp } from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '@yfp/backend/modules';
import { LocalCompletionProvider } from '../../../packages/backend/test/local-completion-provider.js';
import { provisionTestModules } from '../../../packages/backend/test/module-fixtures.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import {
  assertIsolatedDatabaseUrl,
  assertLoopbackHttpUrl,
  CapturedProcess,
  migrateIsolatedDatabase,
  reactivateDrainingBindingsForTest,
  startCompiledWorker,
  startIsolatedPostgres,
  type IsolatedPostgres,
  waitForCondition,
} from './process-fixtures.js';

type ModuleJobRow = {
  id: string;
  tenantId: string;
  key: string;
  status: string;
  reason: string | null;
  payload: { runId?: string };
  sourceActorId: string | null;
  transportId: string | null;
  queueName: string;
  fence: number;
  workerId: string | null;
  attempt: number;
  failureCount: number;
  authorizationVersion: number;
  epochs: ModuleInvocationStamp[];
};

type RunRow = { status: string; resultText: string | null; jobId: string | null; error: string | null };
type BindingRow = { state: string; epoch: number };
type BrokerJobRow = { id: string; state: string; retryCount: number };
type QuarantineRow = { jobId: string | null; transportId: string; queueName: string; reason: string; tenantId: string | null };

type AgentFixture = {
  tenantId: string;
  manager: Actor;
  runId: string;
  jobId: string;
  backend: BackendAssembly;
};

let postgres: IsolatedPostgres | undefined;
let runtime: Runtime | undefined;
let provider: LocalCompletionProvider | undefined;
let databaseUrl = '';
let encryptionKey = '';
let originalEncryptionKey: string | undefined;
let originalLoopbackModels: string | undefined;
const workers = new Set<CapturedProcess>();

beforeAll(async () => {
  originalEncryptionKey = process.env.ASSISTANT_MODEL_ENCRYPTION_KEY;
  originalLoopbackModels = process.env.ASSISTANT_ALLOW_LOOPBACK_MODEL_URLS;
  encryptionKey = randomBytes(32).toString('base64url');
  process.env.ASSISTANT_MODEL_ENCRYPTION_KEY = encryptionKey;
  process.env.ASSISTANT_ALLOW_LOOPBACK_MODEL_URLS = 'true';
  try {
    postgres = await startIsolatedPostgres();
    databaseUrl = postgres.databaseUrl;
    assertIsolatedDatabaseUrl(databaseUrl);
    await migrateIsolatedDatabase(databaseUrl);
    runtime = await createRuntime(databaseUrl);
    provider = new LocalCompletionProvider();
    await provider.start();
    assertLoopbackHttpUrl(provider.baseUrl);
  } catch (error) {
    await cleanupProcessSuite();
    throw error;
  }
}, 120_000);

afterAll(async () => {
  await cleanupProcessSuite();
}, 120_000);

describe('M07 compiled Worker process protocol', () => {
  it('persists a tenant-bound job before Worker readiness and publishes it to the compatible Worker', async () => {
    const fixture = await createQueuedAgentRun('queue-before-worker');
    const initial = await moduleJob(fixture.jobId);
    expect(initial).toMatchObject({
      id: fixture.jobId,
      tenantId: fixture.tenantId,
      key: 'agent-run',
      status: 'queued',
      transportId: null,
      sourceActorId: fixture.manager.personId,
      payload: { runId: fixture.runId },
    });

    let worker: CapturedProcess | undefined;
    let incompatibleWorker: CapturedProcess | undefined;
    try {
      incompatibleWorker = (await startWorker('core')).process;
      expect(await moduleJob(fixture.jobId)).toMatchObject({ status: 'queued', transportId: null });
      expect(completionProvider().requests).toHaveLength(0);
      const started = await startWorker();
      worker = started.process;
      await waitForModelRequests(fixture, 1, worker);
      const completed = await waitForCondition(
        'the Worker-published job completion',
        () => moduleJob(fixture.jobId),
        job => job?.status === 'completed' && job.transportId !== null,
        30_000,
      );
      const run = await waitForCondition(
        'the persisted agent result',
        () => runRecord(fixture.runId),
        value => value?.status === 'succeeded',
        30_000,
      );
      expect(completed).toMatchObject({ workerId: started.ready.instanceId, tenantId: fixture.tenantId });
      expect(run).toMatchObject({ jobId: fixture.jobId, resultText: '这是本地 Pi 兼容提供方的受限回复。' });
      expect(completionProvider().requests).toHaveLength(1);
    } finally {
      await stopWorker(worker);
      await stopWorker(incompatibleWorker);
    }
  }, 60_000);

  it('normal-ACKs a delayed stale transport after close and test-only epoch reactivation without calling the provider', async () => {
    const fixture = await createQueuedAgentRun('closed-stale-job');
    const queued = await moduleJob(fixture.jobId);
    if (!queued) throw new Error('The source intent was not persisted');
    // Fixture the original broker publication while no consumer is running; retain its canonical pointer across close.
    const delayedTransport = await activeRuntime().boss.send(queued.queueName, { jobId: fixture.jobId }, {
      startAfter: new Date(Date.now() + 250),
    });
    if (!delayedTransport) throw new Error('The stale test transport was not created');
    await activeRuntime().pool.query('update module_jobs set transport_id=$1 where id=$2', [delayedTransport, fixture.jobId]);
    const tenantModules = fixture.backend.get('tenantModules');
    await tenantModules.closeAdmission(fixture.manager, {
      moduleIds: ['work'],
      includeDependents: true,
      requestId: randomUUID(),
      expectedVersion: 1,
      expectedManifestHash: fixture.backend.moduleManifest.hash,
    });
    const cancelled = await waitForCondition(
      'the closed source job cancellation',
      () => moduleJob(fixture.jobId),
      job => job?.status === 'cancelled',
    );
    const closedBinding = await binding(fixture.tenantId, 'work');
    await reactivateDrainingBindingsForTest(activeRuntime().pool, databaseUrl, fixture.tenantId);
    const reactivatedBinding = await binding(fixture.tenantId, 'work');
    expect(closedBinding).toMatchObject({ state: 'draining' });
    expect(reactivatedBinding).toMatchObject({ state: 'enabled', epoch: closedBinding!.epoch + 1 });
    expect(cancelled).toMatchObject({
      id: fixture.jobId,
      reason: expect.any(String),
      sourceActorId: fixture.manager.personId,
      transportId: delayedTransport,
    });

    let worker: CapturedProcess | undefined;
    try {
      worker = (await startWorker()).process;
      const completedTransport = await waitForCondition(
        'normal completion of the stale transport',
        () => brokerJob(delayedTransport),
        transport => transport?.state === 'completed',
        30_000,
      );
      expect(completedTransport).toMatchObject({ retryCount: 0 });
      expect(await moduleJob(fixture.jobId)).toMatchObject({
        status: 'cancelled',
        reason: cancelled!.reason,
        sourceActorId: fixture.manager.personId,
      });
      expect(completionProvider().requests).toHaveLength(0);
    } finally {
      await stopWorker(worker);
    }
  }, 60_000);

  it('fences a stopped Worker after lease recovery so only the replacement Worker can publish the agent result', async () => {
    const fixture = await createQueuedAgentRun('lease-recovery');
    completionProvider().queueText('stale Worker result');
    completionProvider().queueText('replacement Worker result');
    completionProvider().holdNextResponse();
    let first: CapturedProcess | undefined;
    let second: CapturedProcess | undefined;
    try {
      const startedFirst = await startWorker();
      first = startedFirst.process;
      await waitForModelRequests(fixture, 1, first);
      const firstClaim = await waitForCondition(
        'the first Worker claim',
        () => moduleJob(fixture.jobId),
        job => job?.status === 'running' && job.workerId === startedFirst.ready.instanceId && job.fence > 0,
        30_000,
      );
      first.send('SIGSTOP');
      completionProvider().releaseResponse();

      completionProvider().holdNextResponse();
      const startedSecond = await startWorker();
      second = startedSecond.process;
      const recovered = await waitForCondition(
        'the second Worker recovery of the expired lease',
        () => moduleJob(fixture.jobId),
        job => job?.status === 'running'
          && job.workerId === startedSecond.ready.instanceId
          && job.fence > firstClaim!.fence,
        100_000,
      );
      await waitForModelRequests(fixture, 2, second);
      first.send('SIGCONT');
      completionProvider().releaseResponse();

      const completed = await waitForCondition(
        'the replacement Worker durable result',
        () => moduleJob(fixture.jobId),
        job => job?.status === 'completed' && job.workerId === startedSecond.ready.instanceId,
        30_000,
      );
      const run = await waitForCondition(
        'one durable agent result',
        () => runRecord(fixture.runId),
        value => value?.status === 'succeeded',
        30_000,
      );
      expect(recovered).toMatchObject({ workerId: startedSecond.ready.instanceId });
      expect(completed).toMatchObject({ workerId: startedSecond.ready.instanceId });
      expect(completed!.fence).toBeGreaterThan(recovered!.fence);
      expect(run).toMatchObject({ resultText: 'replacement Worker result', jobId: fixture.jobId });
      expect(completionProvider().requests).toHaveLength(2);
      expect(await countRows('agent_messages', 'run_id=$1 and role=$2', [fixture.runId, 'assistant'])).toBe(1);
      expect(await assistantMessageContents(fixture.runId)).toEqual(['replacement Worker result']);
      expect(await countRows('agent_transcript_entries', 'run_id=$1', [fixture.runId])).toBe(1);
      expect(await transcriptContains(fixture.runId, 'stale Worker result')).toBe(false);
      expect(await countRows('run_events', "run_id=$1 and type='completed'", [fixture.runId])).toBe(1);
    } finally {
      completionProvider().releaseResponse();
      await stopWorker(second);
      await stopWorker(first);
    }
  }, 150_000);

  it('resumes the same intent after graceful process exit without spending its failure budget or refreshing authority', async () => {
    const fixture = await createQueuedAgentRun('graceful-restart');
    const original = await moduleJob(fixture.jobId);
    completionProvider().queueText('interrupted response');
    completionProvider().queueText('resumed response');
    completionProvider().holdNextResponse();
    let first: CapturedProcess | undefined;
    let replacement: CapturedProcess | undefined;
    try {
      first = (await startWorker()).process;
      await waitForModelRequests(fixture, 1, first);
      const claimed = await moduleJob(fixture.jobId);
      await stopWorker(first);
      expect(await first.waitForExit()).toMatchObject({ code: 0 });
      completionProvider().releaseResponse();
      const released = await moduleJob(fixture.jobId);
      expect(released).toMatchObject({ status: 'retry_wait', failureCount: 0, transportId: null });
      const started = await startWorker();
      replacement = started.process;
      const completed = await waitForCondition('graceful restart result', () => moduleJob(fixture.jobId),
        job => job?.status === 'completed', 30_000);
      expect(completed).toMatchObject({
        id: fixture.jobId, workerId: started.ready.instanceId, failureCount: 0,
        epochs: original!.epochs, authorizationVersion: original!.authorizationVersion,
        sourceActorId: original!.sourceActorId, attempt: claimed!.attempt + 1,
      });
      expect(await runRecord(fixture.runId)).toMatchObject({ status: 'succeeded', resultText: 'resumed response' });
      expect(await assistantMessageContents(fixture.runId)).toEqual(['resumed response']);
    } finally {
      completionProvider().releaseResponse();
      await stopWorker(replacement);
      await stopWorker(first);
    }
  }, 90_000);

  it('quarantines malformed and incompatible contracts durably while normal-ACKing both broker jobs', async () => {
    const fixture = await createQueuedAgentRun('quarantine-transport');
    const queued = await moduleJob(fixture.jobId);
    if (!queued) throw new Error('The process fixture did not persist its source job');
    const malformedTransport = await activeRuntime().boss.send(queued.queueName, {});
    const incompatibleJobId = randomUUID();
    const incompatibleTransport = await activeRuntime().boss.send(queued.queueName, { jobId: incompatibleJobId });
    if (!malformedTransport || !incompatibleTransport) throw new Error('The quarantine test transports were not created');
    await insertIncompatibleContractFixture(fixture.jobId, incompatibleJobId, incompatibleTransport);

    let worker: CapturedProcess | undefined;
    try {
      worker = (await startWorker()).process;
      const [malformedBroker, incompatibleBroker, malformedQuarantine, incompatibleQuarantine, incompatibleJob] = await Promise.all([
        waitForCondition('malformed transport completion', () => brokerJob(malformedTransport), value => value?.state === 'completed'),
        waitForCondition('incompatible transport completion', () => brokerJob(incompatibleTransport), value => value?.state === 'completed'),
        waitForCondition('malformed transport quarantine', () => quarantine(malformedTransport, queued.queueName), value => value !== null),
        waitForCondition('incompatible contract quarantine', () => quarantine(incompatibleTransport, queued.queueName), value => value !== null),
        waitForCondition('incompatible job quarantine', () => moduleJob(incompatibleJobId), value => value?.status === 'quarantined'),
      ]);
      await waitForCondition('the valid job completion', () => moduleJob(fixture.jobId), value => value?.status === 'completed');
      expect(malformedBroker).toMatchObject({ retryCount: 0 });
      expect(incompatibleBroker).toMatchObject({ retryCount: 0 });
      expect(malformedQuarantine).toMatchObject({
        jobId: null,
        transportId: malformedTransport,
        queueName: queued.queueName,
        tenantId: null,
        reason: expect.any(String),
      });
      expect(incompatibleQuarantine).toMatchObject({
        jobId: incompatibleJobId,
        transportId: incompatibleTransport,
        queueName: queued.queueName,
        tenantId: fixture.tenantId,
        reason: expect.any(String),
      });
      expect(incompatibleJob).toMatchObject({ id: incompatibleJobId, status: 'quarantined', transportId: incompatibleTransport });
      expect(completionProvider().requests).toHaveLength(1);
    } finally {
      await stopWorker(worker);
    }
  }, 60_000);
});

async function createQueuedAgentRun(label: string): Promise<AgentFixture> {
  completionProvider().releaseResponse();
  completionProvider().reset();
  const tenantId = randomUUID();
  const teamId = randomUUID();
  const projectId = randomUUID();
  const manager: Actor = { tenantId, personId: randomUUID() };
  await activeRuntime().db.insert(tenants).values({ id: tenantId, name: `Worker process ${label}`, feishuTenantKey: `worker_${tenantId}` });
  await provisionTestModules(activeRuntime(), tenantId);
  await activeRuntime().db.insert(people).values({ id: manager.personId, tenantId, name: 'Worker process manager' });
  await activeRuntime().db.insert(teams).values({ id: teamId, tenantId, name: 'Worker process team' });
  await activeRuntime().db.insert(projects).values({ id: projectId, tenantId, teamId, name: 'Worker process project' });
  await activeRuntime().db.insert(memberships).values({ tenantId, projectId, personId: manager.personId });
  await activeRuntime().db.insert(roleGrants).values([
    organizationAdminGrant(tenantId, manager.personId),
    projectGrant(tenantId, manager.personId, projectId, 'manager'),
  ]);
  await activeRuntime().db.insert(assistantModels).values({
    tenantId,
    name: `worker-process-model-${label}`,
    provider: 'openai-compatible',
    api: 'openai-completions',
    modelId: 'fixture-model',
    baseUrl: completionProvider().baseUrl,
    apiKeyEncrypted: encryptAssistantModelApiKey('fixture-key'),
    supportsImages: false,
    contextWindow: 16_384,
    maxOutputTokens: 64,
    reasoning: 'off',
    maxSteps: 4,
    timeoutMs: 15_000,
    contextStrategy: 'summary',
    compressionThreshold: 0.75,
    enabled: true,
    isDefault: true,
  });
  const backend = createBackend(activeRuntime());
  const agent = backend.get('agent');
  const session = await agent.createSession(manager, {
    scope: { owner: 'work', type: 'project', contractVersion: 1, data: { projectId } },
    title: `Worker process ${label}`,
  });
  const submission = await agent.sendMessage(manager, session.id, {
    content: `Process worker request ${label}`,
    clientMessageId: randomUUID(),
    expectedScopeVersion: session.scopeVersion,
  });
  const run = await runRecord(submission.run.id);
  if (!run?.jobId) throw new Error(`Agent producer did not bind a module job for ${submission.run.id}`);
  return { tenantId, manager, runId: submission.run.id, jobId: run.jobId, backend };
}

async function startWorker(preset: 'standard' | 'core' = 'standard') {
  const started = await startCompiledWorker({
    databaseUrl,
    modelBaseUrl: completionProvider().baseUrl,
    encryptionKey,
    preset,
  });
  workers.add(started.process);
  return started;
}

async function stopWorker(worker: CapturedProcess | undefined): Promise<void> {
  if (!worker) return;
  workers.delete(worker);
  await worker.stop();
}

async function moduleJob(id: string): Promise<ModuleJobRow | null> {
  return one<ModuleJobRow>(`
    select id, tenant_id as "tenantId", key, status, reason, payload, source_actor_id as "sourceActorId",
      transport_id as "transportId", queue_name as "queueName", fence, worker_id as "workerId",
      attempt, failure_count as "failureCount", authorization_version as "authorizationVersion", epochs
    from module_jobs where id=$1
  `, [id]);
}

async function waitForModelRequests(fixture: AgentFixture, count: number, worker: CapturedProcess): Promise<void> {
  const observed = await waitForCondition(
    `model request ${count} or terminal run outcome`,
    async () => ({ job: await moduleJob(fixture.jobId), run: await runRecord(fixture.runId), requests: completionProvider().requests.length }),
    state => state.requests >= count || Boolean(state.run && ['succeeded', 'failed', 'cancelled'].includes(state.run.status)),
    30_000,
  ).catch(async error => {
    throw new Error(`Worker did not progress: ${JSON.stringify({ job: await moduleJob(fixture.jobId), run: await runRecord(fixture.runId) })}; ${worker.formatOutput()}`, { cause: error });
  });
  if (observed.requests < count) throw new Error(`Run stopped before model request ${count}: ${JSON.stringify(observed)}; ${worker.formatOutput()}`);
}

async function runRecord(id: string): Promise<RunRow | null> {
  return one<RunRow>('select status, result_text as "resultText", job_id as "jobId", error from runs where id=$1', [id]);
}

async function binding(tenantId: string, moduleId: string): Promise<BindingRow | null> {
  return one<BindingRow>('select state, epoch from tenant_module_bindings where tenant_id=$1 and module_id=$2', [tenantId, moduleId]);
}

async function brokerJob(id: string): Promise<BrokerJobRow | null> {
  return one<BrokerJobRow>('select id, state, retry_count as "retryCount" from pgboss.job where id=$1', [id]);
}

async function quarantine(transportId: string, queueName: string): Promise<QuarantineRow | null> {
  return one<QuarantineRow>(`
    select job_id as "jobId", transport_id as "transportId", queue_name as "queueName", reason, tenant_id as "tenantId"
    from module_job_quarantines where transport_id=$1 and queue_name=$2
  `, [transportId, queueName]);
}

async function insertIncompatibleContractFixture(sourceJobId: string, incompatibleJobId: string, transportId: string): Promise<void> {
  const result = await activeRuntime().pool.query(`
    insert into module_jobs (
      id, tenant_id, key, owner, action, contract_version, contract_hash, deployment_hash, module_version, queue_name, purpose,
      actor_id, system_source, source_owner, source_key, source_invocation_id, source_actor_id, parent_job_id,
      authorization_version, epochs, required_module_ids, payload, payload_hash, dedupe_key,
      status, reason, transport_id, available_at, attempt, fence
    )
    select
      $1, tenant_id, key, owner, action, 999, repeat('0', 64), deployment_hash, module_version, queue_name, purpose,
      actor_id, system_source, source_owner, $2, source_invocation_id, source_actor_id, parent_job_id,
      authorization_version, epochs, required_module_ids, payload, payload_hash, $3,
      'queued', null, $4, now(), 0, 0
    from module_jobs where id=$5
  `, [incompatibleJobId, `corrupt:${incompatibleJobId}`, `corrupt:${incompatibleJobId}`, transportId, sourceJobId]);
  if (result.rowCount !== 1) throw new Error(`Unable to create incompatible contract fixture from ${sourceJobId}`);
}

async function countRows(table: 'agent_messages' | 'agent_transcript_entries' | 'run_events', where: string, values: readonly unknown[]): Promise<number> {
  const result = await activeRuntime().pool.query(`select count(*) as count from ${table} where ${where}`, values);
  return Number(result.rows[0]?.count ?? 0);
}

async function assistantMessageContents(runId: string): Promise<string[]> {
  const result = await activeRuntime().pool.query('select content from agent_messages where run_id=$1 and role=$2 order by created_at, id', [runId, 'assistant']);
  return result.rows.map(row => String(row.content));
}

async function transcriptContains(runId: string, text: string): Promise<boolean> {
  const result = await activeRuntime().pool.query('select payload::text as payload from agent_transcript_entries where run_id=$1', [runId]);
  return result.rows.some(row => String(row.payload).includes(text));
}

async function one<T>(query: string, values: readonly unknown[]): Promise<T | null> {
  const result = await activeRuntime().pool.query(query, values);
  return result.rows[0] ? result.rows[0] as T : null;
}

function activeRuntime(): Runtime {
  if (!runtime) throw new Error('Worker process runtime is unavailable');
  return runtime;
}

function completionProvider(): LocalCompletionProvider {
  if (!provider) throw new Error('Local completion provider is unavailable');
  return provider;
}

async function cleanupProcessSuite(): Promise<void> {
  const failures: unknown[] = [];
  for (const worker of [...workers]) {
    workers.delete(worker);
    try { await worker.stop(); } catch (error) { failures.push(error); }
  }
  if (provider) {
    provider.releaseResponse();
    try { await provider.close(); } catch (error) { failures.push(error); }
    provider = undefined;
  }
  if (runtime) {
    try { await closeRuntime(runtime); } catch (error) { failures.push(error); }
    runtime = undefined;
  }
  if (postgres) {
    try { await postgres.dispose(); } catch (error) { failures.push(error); }
    postgres = undefined;
  }
  if (originalEncryptionKey === undefined) delete process.env.ASSISTANT_MODEL_ENCRYPTION_KEY;
  else process.env.ASSISTANT_MODEL_ENCRYPTION_KEY = originalEncryptionKey;
  if (originalLoopbackModels === undefined) delete process.env.ASSISTANT_ALLOW_LOOPBACK_MODEL_URLS;
  else process.env.ASSISTANT_ALLOW_LOOPBACK_MODEL_URLS = originalLoopbackModels;
  if (failures.length > 0) throw new AggregateError(failures, 'Worker process suite cleanup failed');
}
