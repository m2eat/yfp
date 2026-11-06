import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  closeRuntime,
  createRuntime,
  externalIdentities,
  issues,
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
import { FeishuProtocolServer, type FeishuProtocolHold, type FeishuProtocolRequest } from '../../../packages/backend/test/feishu-protocol-server.js';
import { provisionTestModules } from '../../../packages/backend/test/module-fixtures.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import {
  assertIsolatedDatabaseUrl,
  CapturedProcess,
  migrateIsolatedDatabase,
  startCompiledWorker,
  startIsolatedPostgres,
  type IsolatedPostgres,
  waitForCondition,
} from './process-fixtures.js';

type JobRow = {
  id: string;
  status: string;
  reason: string | null;
  transportId: string | null;
  fence: number;
  attempt: number;
  workerId: string | null;
  sourceInvocationId: string;
  sourceActorId: string | null;
  authorizationVersion: number;
  epochs: ModuleInvocationStamp[];
  requiredModuleIds: string[];
};
type DeliveryRow = {
  id: string;
  jobId: string | null;
  status: string;
  error: string | null;
  externalId: string | null;
  sendUuid: string;
  attemptedAt: string | null;
};
type ExternalOperationRow = {
  id: string;
  status: string;
  reason: string | null;
  externalId: string | null;
  providerAppId: string;
  providerTenantKey: string;
  sourceInvocationId: string;
  sourceJobId: string | null;
  sourceJobFence: number | null;
  sourceActorId: string | null;
  authorizationVersion: number;
  epochs: ModuleInvocationStamp[];
  requiredModuleIds: string[];
  request: Record<string, unknown>;
  requestHash: string;
  idempotencyKey: string;
};
type QuarantineRow = { jobId: string | null; reason: string; transportId: string };
type BindingRow = { state: string; epoch: number };
type NotificationFixture = {
  tenantId: string;
  tenantKey: string;
  manager: Actor;
  recipientOpenId: string;
  deliveryId: string;
  jobId: string;
  backend: BackendAssembly;
};
type NotificationState = {
  job: JobRow | null;
  delivery: DeliveryRow | null;
  operation: ExternalOperationRow | null;
  quarantine: QuarantineRow | null;
  messageRequests: number;
};

const appId = 'cli_worker_process_external_operation';
const appSecret = 'worker-process-fixture-secret';
const appOrigin = 'https://worker-process.test';
const environmentNames = ['APP_ORIGIN', 'FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TENANT_KEY', 'YFP_MODULE_PRESET'] as const;
const workers = new Set<CapturedProcess>();
const servers = new Set<FeishuProtocolServer>();
let postgres: IsolatedPostgres | undefined;
let runtime: Runtime | undefined;
let databaseUrl = '';
let encryptionKey = '';
const originalEnvironment = new Map<string, string | undefined>();

beforeAll(async () => {
  for (const name of environmentNames) originalEnvironment.set(name, process.env[name]);
  process.env.APP_ORIGIN = appOrigin;
  process.env.FEISHU_APP_ID = appId;
  process.env.FEISHU_APP_SECRET = appSecret;
  process.env.YFP_MODULE_PRESET = 'standard';
  encryptionKey = randomBytes(32).toString('base64url');
  try {
    postgres = await startIsolatedPostgres();
    databaseUrl = postgres.databaseUrl;
    assertIsolatedDatabaseUrl(databaseUrl);
    await migrateIsolatedDatabase(databaseUrl);
    runtime = await createRuntime(databaseUrl);
  } catch (error) {
    await cleanupProcessSuite();
    throw error;
  }
}, 120_000);

afterAll(async () => {
  await cleanupProcessSuite();
}, 120_000);

describe('M08 compiled Worker external-operation recovery', () => {
  it('does not repeat a started message request after a process crash and quarantines the recovered job', async () => {
    let server: FeishuProtocolServer | undefined;
    let response: FeishuProtocolHold | undefined;
    let first: CapturedProcess | undefined;
    let second: CapturedProcess | undefined;
    let released = false;
    try {
      server = await startProtocolServer();
      response = server.hold('POST', '/open-apis/im/v1/messages');
      const fixture = await createNotificationFixture('crash-before-response');
      const started = await startWorker(server);
      first = started.process;
      const request = await waitForMessageRequest('the initial external message request', fixture, server, first);
      const authorized = await waitForState(
        'the persisted unknown external authorization before the response',
        fixture,
        server,
        state => state.job?.status === 'running'
          && state.delivery?.status === 'unknown_external'
          && state.operation?.status === 'unknown_external',
      );
      const originalOperation = authorized.operation!;
      const originalDelivery = authorized.delivery!;
      const originalMetadata = {
        id: originalOperation.id,
        idempotencyKey: originalOperation.idempotencyKey,
        request: originalOperation.request,
        requestHash: originalOperation.requestHash,
        sourceInvocationId: originalOperation.sourceInvocationId,
        sourceJobId: originalOperation.sourceJobId,
        sourceJobFence: originalOperation.sourceJobFence,
        sourceActorId: originalOperation.sourceActorId,
        authorizationVersion: originalOperation.authorizationVersion,
        epochs: originalOperation.epochs,
        requiredModuleIds: originalOperation.requiredModuleIds,
      };

      expect(request).toMatchObject({ method: 'POST', path: '/open-apis/im/v1/messages' });
      expect(JSON.parse(request.body.toString('utf8'))).toMatchObject({
        receive_id: fixture.recipientOpenId,
        uuid: originalDelivery.sendUuid,
      });
      expect(originalOperation).toMatchObject({
        providerAppId: appId,
        providerTenantKey: fixture.tenantKey,
        sourceJobId: fixture.jobId,
        sourceActorId: fixture.manager.personId,
        idempotencyKey: originalDelivery.sendUuid,
        externalId: null,
      });
      expect(originalOperation.sourceJobFence).toBeGreaterThan(0);
      expect(originalOperation.epochs).toEqual(authorized.job!.epochs);
      second = (await startWorker(server)).process;
      const contended = await notificationState(fixture, server);
      expect(contended.job).toMatchObject({ status: 'running', workerId: started.ready.instanceId });
      expect(contended.messageRequests).toBe(1);

      first.send('SIGKILL');
      await first.waitForExit(15_000);
      response.release({ body: { code: 0, data: { message_id: `om_crash_${randomUUID()}` } } });
      released = true;

      const recovered = await waitForState(
        'the replacement Worker quarantine without another external request',
        fixture,
        server,
        state => state.job?.status === 'quarantined'
          && state.delivery?.status === 'unknown_external'
          && state.operation?.status === 'unknown_external'
          && state.quarantine !== null,
        110_000,
      );

      expect(recovered.job).toMatchObject({ id: fixture.jobId, status: 'quarantined', reason: expect.any(String) });
      expect(recovered.quarantine).toMatchObject({ jobId: fixture.jobId, reason: expect.any(String) });
      expect(recovered.delivery).toMatchObject({
        id: originalDelivery.id,
        status: 'unknown_external',
        externalId: null,
        sendUuid: originalDelivery.sendUuid,
      });
      expect(recovered.operation).toMatchObject({
        ...originalMetadata,
        status: 'unknown_external',
        externalId: null,
      });
      expect(recovered.operation!.request).toEqual(originalMetadata.request);
      expect(messageRequests(server)).toHaveLength(1);
    } finally {
      await cleanupProcessCase({ server, response, released, workers: [second, first] });
    }
  }, 150_000);

  it('records an accepted late provider result after module and actor qualification close without resuming the cancelled job', async () => {
    let server: FeishuProtocolServer | undefined;
    let response: FeishuProtocolHold | undefined;
    let worker: CapturedProcess | undefined;
    let closer: Runtime | undefined;
    let released = false;
    try {
      server = await startProtocolServer();
      response = server.hold('POST', '/open-apis/im/v1/messages');
      const fixture = await createNotificationFixture('late-accepted-response');
      worker = (await startWorker(server)).process;
      const request = await waitForMessageRequest('the held external message request', fixture, server, worker);
      const authorized = await waitForState(
        'the original unknown external authorization',
        fixture,
        server,
        state => state.job?.status === 'running'
          && state.delivery?.status === 'unknown_external'
          && state.operation?.status === 'unknown_external',
      );
      const originalOperation = authorized.operation!;
      const originalEpochs = authorized.job!.epochs;
      const originalWorkBinding = await moduleBinding(fixture.tenantId, 'work');
      if (!originalWorkBinding) throw new Error('Fresh notification fixture did not provision the Work module binding');

      closer = await createRuntime(databaseUrl);
      const closingBackend = createBackend(closer);
      const closed = await closingBackend.get('tenantModules').closeAdmission(fixture.manager, {
        moduleIds: ['work'],
        includeDependents: true,
        requestId: randomUUID(),
        expectedVersion: 1,
        expectedManifestHash: fixture.backend.moduleManifest.hash,
      });
      await closer.pool.query('update people set active=false where tenant_id=$1 and id=$2', [fixture.tenantId, fixture.manager.personId]);
      await closeRuntime(closer);
      closer = undefined;

      const cancelled = await waitForState(
        'the cancelled ordinary notification job after qualification close',
        fixture,
        server,
        state => state.job?.status === 'cancelled',
      );
      const workBinding = await moduleBinding(fixture.tenantId, 'work');
      expect(closed.changedModuleIds).toContain('work');
      expect(workBinding).toMatchObject({ state: 'draining' });
      expect(workBinding!.epoch).toBeGreaterThan(originalWorkBinding.epoch);
      expect(originalEpochs.find(stamp => stamp.moduleId === 'work')?.epoch).toBe(originalWorkBinding.epoch);
      expect(cancelled.operation).toMatchObject({
        id: originalOperation.id,
        status: 'unknown_external',
        epochs: originalEpochs,
      });
      expect(request).toMatchObject({ method: 'POST', path: '/open-apis/im/v1/messages' });

      const messageId = `om_late_${randomUUID()}`;
      response.release({ body: { code: 0, data: { message_id: messageId } } });
      released = true;
      const settled = await waitForState(
        'the independent accepted external result after ordinary cancellation',
        fixture,
        server,
        state => state.job?.status === 'cancelled'
          && state.delivery?.status === 'accepted'
          && state.delivery?.externalId === messageId
          && state.operation?.status === 'accepted'
          && state.operation?.externalId === messageId,
      );

      expect(settled.job).toMatchObject({ id: fixture.jobId, status: 'cancelled', reason: expect.any(String) });
      expect(settled.delivery).toMatchObject({ status: 'accepted', externalId: messageId, error: null });
      expect(settled.operation).toMatchObject({
        id: originalOperation.id,
        status: 'accepted',
        externalId: messageId,
        idempotencyKey: originalOperation.idempotencyKey,
        request: originalOperation.request,
        epochs: originalEpochs,
      });
      expect(messageRequests(server)).toHaveLength(1);
    } finally {
      await cleanupProcessCase({ closer, server, response, released, workers: [worker] });
    }
  }, 90_000);
});

async function createNotificationFixture(label: string): Promise<NotificationFixture> {
  const tenantId = randomUUID();
  const tenantKey = `worker_external_${randomUUID().replaceAll('-', '')}`;
  const teamId = randomUUID();
  const projectId = randomUUID();
  const issueId = randomUUID();
  const manager: Actor = { tenantId, personId: randomUUID() };
  const recipient: Actor = { tenantId, personId: randomUUID() };
  const recipientOpenId = `ou_${randomUUID().replaceAll('-', '')}`;
  process.env.FEISHU_TENANT_KEY = tenantKey;

  await activeRuntime().db.insert(tenants).values({
    id: tenantId,
    name: `Worker external operation ${label}`,
    feishuTenantKey: tenantKey,
  });
  await provisionTestModules(activeRuntime(), tenantId);
  await activeRuntime().db.insert(people).values([
    { id: manager.personId, tenantId, name: 'Worker notification manager' },
    { id: recipient.personId, tenantId, name: 'Worker notification recipient' },
  ]);
  await activeRuntime().db.insert(teams).values({ id: teamId, tenantId, name: 'Worker notification team' });
  await activeRuntime().db.insert(projects).values({ id: projectId, tenantId, teamId, name: 'Worker notification project' });
  await activeRuntime().db.insert(memberships).values([
    { tenantId, projectId, personId: manager.personId },
    { tenantId, projectId, personId: recipient.personId },
  ]);
  await activeRuntime().db.insert(roleGrants).values([
    organizationAdminGrant(tenantId, manager.personId),
    projectGrant(tenantId, manager.personId, projectId, 'manager'),
    projectGrant(tenantId, recipient.personId, projectId, 'member'),
  ]);
  await activeRuntime().db.insert(externalIdentities).values({
    id: randomUUID(),
    tenantId,
    personId: recipient.personId,
    providerTenantKey: tenantKey,
    appId,
    openId: recipientOpenId,
  });
  await activeRuntime().db.insert(issues).values({
    id: issueId,
    tenantId,
    projectId,
    teamId,
    title: `Worker notification ${label}`,
    body: 'A real production notification producer must bind this delivery to its qualified job.',
    acceptance: 'The provider request is emitted only from the compiled Worker process.',
    estimateHours: 1,
    priority: 'normal',
    status: 'backlog',
  });

  const backend = createBackend(activeRuntime());
  const notifications = backend.get('notifications');
  const preview = await notifications.createPreview(manager, {
    action: 'open',
    attachmentIds: [],
    bindingIds: [],
    content: `Worker process external operation ${label}.`,
    personIds: [recipient.personId],
    resource: { owner: 'work', type: 'issue', contractVersion: 1, id: issueId },
  });
  await notifications.confirmPreview(manager, preview.id, preview.confirmationHash);
  const delivery = await deliveryFor(tenantId, recipient.personId);
  if (!delivery?.jobId) throw new Error(`Production notification producer did not bind a delivery job for ${label}`);
  return { tenantId, tenantKey, manager, recipientOpenId, deliveryId: delivery.id, jobId: delivery.jobId, backend };
}

async function startWorker(server: FeishuProtocolServer) {
  const started = await startCompiledWorker({
    databaseUrl,
    modelBaseUrl: server.baseUrl,
    encryptionKey,
    testPreload: {
      path: 'apps/worker/test/feishu-loopback.preload.mjs',
      environment: { YFP_TEST_FEISHU_LOOPBACK_BASE_URL: server.baseUrl },
    },
  });
  workers.add(started.process);
  return started;
}

async function startProtocolServer(): Promise<FeishuProtocolServer> {
  const server = await FeishuProtocolServer.start();
  servers.add(server);
  return server;
}

async function closeProtocolServer(server: FeishuProtocolServer | undefined): Promise<void> {
  if (!server) return;
  await server.close();
  servers.delete(server);
}

async function stopWorker(worker: CapturedProcess | undefined): Promise<void> {
  if (!worker) return;
  await worker.stop();
  workers.delete(worker);
}

async function cleanupProcessCase(input: {
  closer?: Runtime;
  response?: FeishuProtocolHold;
  released: boolean;
  server?: FeishuProtocolServer;
  workers: readonly (CapturedProcess | undefined)[];
}): Promise<void> {
  const results = await Promise.allSettled([
    ...input.workers.map(worker => stopWorker(worker)),
    closeProtocolServer(input.server),
    ...(input.closer ? [closeRuntime(input.closer)] : []),
    ...(input.response && !input.released
      ? [Promise.resolve().then(() => input.response!.release({ body: { code: 0, data: { message_id: `om_cleanup_${randomUUID()}` } } }))]
      : []),
  ]);
  const failures: unknown[] = [];
  for (const result of results) {
    if (result.status === 'rejected') failures.push(result.reason);
  }
  if (failures.length > 0) throw new AggregateError(failures, 'Worker external-operation case cleanup failed');
}

async function waitForMessageRequest(
  label: string,
  fixture: NotificationFixture,
  server: FeishuProtocolServer,
  worker: CapturedProcess,
): Promise<FeishuProtocolRequest> {
  const observed = await waitForCondition(
    label,
    () => notificationState(fixture, server),
    state => state.messageRequests > 0 || Boolean(state.job && ['completed', 'failed', 'cancelled', 'quarantined'].includes(state.job.status)),
    30_000,
  ).catch(async error => {
    throw new Error(`Worker did not reach ${label}: ${describeState(await notificationState(fixture, server))}; ${worker.formatOutput()}`, { cause: error });
  });
  const [request] = messageRequests(server);
  if (!request) throw new Error(`Notification stopped before ${label}: ${describeState(observed)}; ${worker.formatOutput()}`);
  return request;
}

async function waitForState(
  label: string,
  fixture: NotificationFixture,
  server: FeishuProtocolServer,
  matches: (state: NotificationState) => boolean,
  timeoutMs = 30_000,
): Promise<NotificationState> {
  return waitForCondition(label, () => notificationState(fixture, server), matches, timeoutMs).catch(async error => {
    throw new Error(`Timed out waiting for ${label}: ${describeState(await notificationState(fixture, server))}`, { cause: error });
  });
}

async function notificationState(fixture: NotificationFixture, server: FeishuProtocolServer): Promise<NotificationState> {
  const [job, delivery, operation, retainedQuarantine] = await Promise.all([
    moduleJob(fixture.jobId),
    deliveryById(fixture.deliveryId),
    externalOperation(fixture.tenantId, fixture.deliveryId),
    quarantine(fixture.jobId),
  ]);
  return { job, delivery, operation, quarantine: retainedQuarantine, messageRequests: messageRequests(server).length };
}

function messageRequests(server: FeishuProtocolServer): FeishuProtocolRequest[] {
  return server.requests.filter(request => request.method === 'POST' && request.path === '/open-apis/im/v1/messages');
}

function describeState(state: NotificationState): string {
  return JSON.stringify({
    job: state.job && { status: state.job.status, reason: state.job.reason, fence: state.job.fence },
    delivery: state.delivery && { status: state.delivery.status, error: state.delivery.error, externalId: state.delivery.externalId },
    operation: state.operation && { status: state.operation.status, reason: state.operation.reason, externalId: state.operation.externalId },
    quarantine: state.quarantine,
    messageRequests: state.messageRequests,
  });
}

async function moduleJob(id: string): Promise<JobRow | null> {
  return one<JobRow>(`
    select id, status, reason, transport_id as "transportId", fence, attempt, worker_id as "workerId",
      source_invocation_id as "sourceInvocationId", source_actor_id as "sourceActorId",
      authorization_version as "authorizationVersion", epochs, required_module_ids as "requiredModuleIds"
    from module_jobs where id=$1
  `, [id]);
}

async function deliveryFor(tenantId: string, personId: string): Promise<DeliveryRow | null> {
  return one<DeliveryRow>(`
    select id, job_id as "jobId", status, error, external_id as "externalId", send_uuid as "sendUuid", attempted_at as "attemptedAt"
    from notification_deliveries
    where tenant_id=$1 and target_person_id=$2 and delivery_part='message'
    order by created_at, id
  `, [tenantId, personId]);
}

async function deliveryById(id: string): Promise<DeliveryRow | null> {
  return one<DeliveryRow>(`
    select id, job_id as "jobId", status, error, external_id as "externalId", send_uuid as "sendUuid", attempted_at as "attemptedAt"
    from notification_deliveries where id=$1
  `, [id]);
}

async function externalOperation(tenantId: string, deliveryId: string): Promise<ExternalOperationRow | null> {
  return one<ExternalOperationRow>(`
    select id, status, reason, external_id as "externalId", provider_app_id as "providerAppId",
      provider_tenant_key as "providerTenantKey", source_invocation_id as "sourceInvocationId",
      source_job_id as "sourceJobId", source_job_fence as "sourceJobFence", source_actor_id as "sourceActorId",
      authorization_version as "authorizationVersion", epochs, required_module_ids as "requiredModuleIds",
      request, request_hash as "requestHash", idempotency_key as "idempotencyKey"
    from external_operations
    where tenant_id=$1 and source_kind='notification_delivery' and source_id=$2 and action='feishu.message.create'
  `, [tenantId, deliveryId]);
}

async function quarantine(jobId: string): Promise<QuarantineRow | null> {
  return one<QuarantineRow>(`
    select job_id as "jobId", reason, transport_id as "transportId"
    from module_job_quarantines where job_id=$1 order by created_at desc limit 1
  `, [jobId]);
}

async function moduleBinding(tenantId: string, moduleId: string): Promise<BindingRow | null> {
  return one<BindingRow>('select state, epoch from tenant_module_bindings where tenant_id=$1 and module_id=$2', [tenantId, moduleId]);
}

async function one<T>(query: string, values: readonly unknown[]): Promise<T | null> {
  const result = await activeRuntime().pool.query(query, values);
  return result.rows[0] ? result.rows[0] as T : null;
}

function activeRuntime(): Runtime {
  if (!runtime) throw new Error('Worker external-operation process runtime is unavailable');
  return runtime;
}

async function cleanupProcessSuite(): Promise<void> {
  const failures: unknown[] = [];
  for (const worker of [...workers]) {
    try { await stopWorker(worker); } catch (error) { failures.push(error); }
  }
  for (const server of [...servers]) {
    try { await closeProtocolServer(server); } catch (error) { failures.push(error); }
  }
  if (runtime) {
    try { await closeRuntime(runtime); } catch (error) { failures.push(error); }
    runtime = undefined;
  }
  if (postgres) {
    try { await postgres.dispose(); } catch (error) { failures.push(error); }
    postgres = undefined;
  }
  for (const name of environmentNames) {
    const value = originalEnvironment.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (failures.length > 0) throw new AggregateError(failures, 'Worker external-operation process suite cleanup failed');
}
