import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  collaborationAuditEvents,
  closeRuntime,
  createRuntime,
  externalIdentities,
  externalOperations,
  issues,
  memberships,
  notificationDeliveries,
  notificationPreviews,
  notificationTargetRates,
  notifications,
  people,
  projects,
  roleGrants,
  teams,
  tenantModuleBindings,
  tenants,
  threadAttachments,
  threadCommentRevisions,
  threadComments,
  threadDocumentReferences,
  threadSubscriptions,
  threads,
  type Runtime,
} from '@yfp/database';
import type { Actor } from '@yfp/contracts';
import {
  authorizeExternalOperation,
  dispatchExternalOperation,
  projectExternalOperation,
  type ExternalAuthorization,
} from '../src/external-operations.js';
import { moduleTransaction, withModuleInvocation } from '../src/module-admission.js';
import { CollaborationService } from '../src/collaboration.js';
import { NotificationService } from '../src/notifications.js';
import { WorkService } from '../src/work.js';
import { createWorkNotificationSourceOwner } from '../src/notification-source-owners.js';
import { createCollaborationResourceContribution } from '../src/collaboration-resources.js';
import { ResourceOwnerRegistry } from '../src/resource-owners.js';
import { createWorkResourceContribution, WorkResourceOwnerAdapter, workIssueResource } from '../src/work-resources.js';


import { projectGrant } from '../../../test/authorization-fixtures.js';
import { enqueueJobForTest, runModuleJobForTest } from './module-job-fixtures.js';
import { clearTestModuleState, provisionTestModules } from './module-fixtures.js';
import { FeishuProtocolServer } from './feishu-protocol-server.js';
import { backendModuleDefinitions, createBackend } from '../src/modules.js';

const appId = 'cli_notification_dispatch_m08';
const appSecret = 'notification-dispatch-secret';
const appOrigin = 'https://notifications.test';
const tenantKey = `notification_dispatch_${randomUUID()}`;
const environmentNames = ['APP_ORIGIN', 'FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TENANT_KEY'] as const;
type EnvironmentName = typeof environmentNames[number];

type Fixture = {
  issueId: string;
  manager: Actor;
  projectId: string;
  recipient: Actor;
  tenantId: string;
};
type Delivery = { id: string; jobId: string; sendUuid: string };

let runtime: Runtime;
let work: WorkService;
let notificationService: NotificationService;
let protocol: FeishuProtocolServer;
const fixtureTenants = new Set<string>();
const originalEnvironment: Partial<Record<EnvironmentName, string | undefined>> = {};

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Notification dispatch tests require the isolated /yfp_test database');
  }
  for (const name of environmentNames) originalEnvironment[name] = process.env[name];
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
}, 30_000);

beforeEach(async () => {
  process.env.APP_ORIGIN = appOrigin;
  process.env.FEISHU_APP_ID = appId;
  process.env.FEISHU_APP_SECRET = appSecret;
  process.env.FEISHU_TENANT_KEY = tenantKey;
  protocol = await FeishuProtocolServer.start();
  notificationService = new NotificationService(runtime, { httpInstance: protocol.httpInstance() });
  work = new WorkService(runtime, notificationService);
  notificationService.registerSourceOwner(createWorkNotificationSourceOwner(work));
  notificationService.sealSourceOwners();
});

afterEach(async () => {
  for (const tenantId of fixtureTenants) await cleanup(tenantId);
  fixtureTenants.clear();
  await protocol.close();
  for (const name of environmentNames) {
    const value = originalEnvironment[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

afterAll(async () => {
  if (runtime) await closeRuntime(runtime);
});

async function fixture(): Promise<Fixture> {
  const tenantId = randomUUID();
  const teamId = randomUUID();
  const projectId = randomUUID();
  const issueId = randomUUID();
  const manager: Actor = { tenantId, personId: randomUUID() };
  const recipient: Actor = { tenantId, personId: randomUUID() };
  fixtureTenants.add(tenantId);

  await runtime.db.insert(tenants).values({ id: tenantId, name: '通知发送测试租户', feishuTenantKey: tenantKey });
  await provisionTestModules(runtime, tenantId);
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '通知发送测试团队' });
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '通知发送项目' });
  await runtime.db.insert(people).values([
    { id: manager.personId, tenantId, name: '项目经理' },
    { id: recipient.personId, tenantId, name: '收件人' },
  ]);
  await runtime.db.insert(memberships).values([
    { tenantId, projectId, personId: manager.personId },
    { tenantId, projectId, personId: recipient.personId },
  ]);
  await runtime.db.insert(roleGrants).values([
    projectGrant(tenantId, manager.personId, projectId, 'manager'),
    projectGrant(tenantId, recipient.personId, projectId, 'member'),
  ]);
  await runtime.db.insert(externalIdentities).values({
    id: randomUUID(), tenantId, personId: recipient.personId, appId, providerTenantKey: tenantKey,
    openId: `ou_${randomUUID().replaceAll('-', '')}`,
  });
  await runtime.db.insert(issues).values({
    id: issueId,
    tenantId,
    projectId,
    teamId,
    title: '可发送提醒的任务',
    body: '通知发送真实 SDK 协议测试。',
    acceptance: '真实外部操作记录准确保存。',
    estimateHours: 1,
    priority: 'normal',
    status: 'backlog',
  });
  return { issueId, manager, projectId, recipient, tenantId };
}

async function createDelivery(f: Fixture, attachmentId?: string): Promise<Delivery> {
  const id = randomUUID();
  const sendUuid = randomUUID();
  const eventKey = `notification-dispatch:${id}`;
  const job = await enqueueJobForTest(runtime, f.manager, {
    key: 'notification',
    authority: { tenantId: f.tenantId, system: 'notifications.dispatch' },
    source: { owner: 'work', key: `${eventKey}:${id}` },
    payload: { deliveryId: id },
    dedupeKey: `notification:${id}`,
    participants: ['work', 'feishu', ...(attachmentId ? ['collaboration'] : [])],
  });
  const notificationId = randomUUID();
  const content = attachmentId ? '附件：evidence.log' : '请查看当前任务。';
  const source = {
    resource: { owner: 'work', type: 'issue', contractVersion: 1, id: f.issueId },
    version: 1,
    data: {},
  };
  await runtime.db.insert(notifications).values({
    id: notificationId,
    tenantId: f.tenantId,
    personId: f.recipient.personId,
    source,
    eventKey,
    kind: 'assignment_pending',
    message: content,
  });
  await runtime.db.insert(notificationDeliveries).values({
    id,
    tenantId: f.tenantId,
    notificationId,
    source,
    eventKey,
    initiatedBy: f.manager.personId,
    targetType: 'person',
    targetKey: f.recipient.personId,
    targetPersonId: f.recipient.personId,
    content,
    contentHash: createHash('sha256').update(content).digest('hex'),
    action: 'open',
    sourceAttachmentId: attachmentId ?? null,
    deliveryPart: attachmentId ? `attachment:${attachmentId}` : 'message',
    jobId: job.id,
    sendUuid,
    status: 'queued',
  });
  return { id, jobId: job.id, sendUuid };
}

async function runDelivery(delivery: Delivery): Promise<void> {
  await runModuleJobForTest(
    runtime,
    'notification',
    { deliveryId: delivery.id },
    () => notificationService.processNotification(),
    undefined,
    delivery.jobId,
  );
}

async function closeWork(f: Fixture): Promise<void> {
  await runtime.db.update(tenantModuleBindings).set({ state: 'draining', epoch: 2, rowVersion: 2 }).where(and(
    eq(tenantModuleBindings.tenantId, f.tenantId),
    eq(tenantModuleBindings.moduleId, 'work'),
  ));
}

function requests(path: string): number {
  return protocol.requests.filter(request => request.method === 'POST' && request.path === path).length;
}

async function readyAttachment(f: Fixture): Promise<string> {
  const objects = new Map<string, Buffer>();
  const resourceOwners = new ResourceOwnerRegistry();
  resourceOwners.register(createWorkResourceContribution(new WorkResourceOwnerAdapter(runtime, work)));
  const collaboration = new CollaborationService(runtime, resourceOwners, {
    storage: {
      async put(key, body, _contentType, length) {
        const chunks: Buffer[] = [];
        for await (const chunk of body) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const bytes = Buffer.concat(chunks);
        if (bytes.byteLength !== length) throw new Error('attachment byte length changed during test upload');
        objects.set(key, bytes);
      },
      async get(key) {
        const bytes = objects.get(key);
        if (!bytes) throw new Error('test attachment object is missing');
        return { body: Readable.from([bytes]), contentType: 'text/plain' };
      },
      async remove(key) { objects.delete(key); },
    },
    scannerFactory: {
      async open() {
        return { async write() {}, async finish() {}, abort() {} };
      },
    },
  });
  resourceOwners.register(createCollaborationResourceContribution(collaboration));
  resourceOwners.seal();
  notificationService.setAttachmentForwarder(collaboration);
  const resource = workIssueResource(f.issueId);
  const bytes = Buffer.from('controlled forwarding evidence\n', 'utf8');
  const upload = await collaboration.startAttachment(f.manager, resource, {
    name: 'evidence.log', size: bytes.byteLength, mimeType: 'text/plain',
  });
  await collaboration.uploadAttachment(f.manager, upload.attachment.id, Readable.from([bytes]));
  await collaboration.publishComment(f.manager, resource, {
    idempotencyKey: randomUUID(),
    parentId: null,
    content: { version: 2, markdown: `[附件](attachment:${upload.attachment.id})` },
  });
  return upload.attachment.id;
}

async function cleanup(tenantId: string): Promise<void> {
  await runtime.db.transaction(async tx => {
    await tx.delete(notificationTargetRates).where(eq(notificationTargetRates.tenantId, tenantId));
    await tx.delete(notificationDeliveries).where(eq(notificationDeliveries.tenantId, tenantId));
    await tx.delete(notificationPreviews).where(eq(notificationPreviews.tenantId, tenantId));
    await tx.delete(notifications).where(eq(notifications.tenantId, tenantId));
    await tx.delete(collaborationAuditEvents).where(eq(collaborationAuditEvents.tenantId, tenantId));
    await tx.delete(threadDocumentReferences).where(eq(threadDocumentReferences.tenantId, tenantId));
    await tx.delete(threadAttachments).where(eq(threadAttachments.tenantId, tenantId));
    await tx.delete(threadSubscriptions).where(eq(threadSubscriptions.tenantId, tenantId));
    await tx.delete(threadCommentRevisions).where(eq(threadCommentRevisions.tenantId, tenantId));
    await tx.delete(threadComments).where(eq(threadComments.tenantId, tenantId));
    await tx.delete(threads).where(eq(threads.tenantId, tenantId));
    await clearTestModuleState(tx, tenantId);
    await tx.delete(issues).where(eq(issues.tenantId, tenantId));
    await tx.delete(externalIdentities).where(eq(externalIdentities.tenantId, tenantId));
    await tx.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
    await tx.delete(memberships).where(eq(memberships.tenantId, tenantId));
    await tx.delete(people).where(eq(people.tenantId, tenantId));
    await tx.delete(projects).where(eq(projects.tenantId, tenantId));
    await tx.delete(teams).where(eq(teams.tenantId, tenantId));
    await tx.delete(tenants).where(eq(tenants.id, tenantId));
  });
}

describe('NotificationService external operation dispatch', () => {
  it('does not restore an old preview after Work is disabled and re-enabled with unchanged issue content', async () => {
    const f = await fixture();
    const input = {
      action: 'open' as const, attachmentIds: [], bindingIds: [],
      content: '停用前保存的提醒不能在重新启用后恢复发送权限。',
      personIds: [f.recipient.personId], resource: workIssueResource(f.issueId),
    };
    const old = await notificationService.createPreview(f.manager, input);
    await closeWork(f);
    await runtime.db.update(tenantModuleBindings).set({ state: 'enabled', epoch: 3, rowVersion: 3 }).where(and(
      eq(tenantModuleBindings.tenantId, f.tenantId), eq(tenantModuleBindings.moduleId, 'work'),
    ));
    await expect(notificationService.confirmPreview(f.manager, old.id, old.confirmationHash))
      .rejects.toMatchObject({ code: 'MODULE_EPOCH_CHANGED' });
    expect(await runtime.db.select().from(notificationDeliveries).where(eq(notificationDeliveries.tenantId, f.tenantId))).toEqual([]);
    expect(requests('/open-apis/im/v1/messages')).toBe(0);
    const fresh = await notificationService.createPreview(f.manager, input);
    await notificationService.confirmPreview(f.manager, fresh.id, fresh.confirmationHash);
    expect(await runtime.db.select({ eventKey: notificationDeliveries.eventKey }).from(notificationDeliveries)
      .where(eq(notificationDeliveries.tenantId, f.tenantId))).toEqual([{ eventKey: `manual:${fresh.id}` }]);
  });

  it('fails closed for inbox reads and dispatch when no source owner is registered', async () => {
    const f = await fixture();
    const delivery = await createDelivery(f);
    const unqualified = new NotificationService(runtime, { httpInstance: protocol.httpInstance() });
    unqualified.sealSourceOwners();

    await expect(unqualified.listNotifications(f.recipient)).resolves.toEqual([]);
    await runModuleJobForTest(
      runtime,
      'notification',
      { deliveryId: delivery.id },
      () => unqualified.processNotification(),
      undefined,
      delivery.jobId,
    );
    expect(await runtime.db.select({ status: notificationDeliveries.status }).from(notificationDeliveries)
      .where(eq(notificationDeliveries.id, delivery.id))).toEqual([{ status: 'cancelled' }]);
    expect(requests('/open-apis/im/v1/messages')).toBe(0);
  });
  it('fences a comment notification when its underlying resource owner closes', async () => {
    const f = await fixture();
    const backend = createBackend(runtime, backendModuleDefinitions.map(definition => definition.id === 'notifications'
      ? { ...definition, create: composedRuntime => ({ notifications: new NotificationService(composedRuntime, { httpInstance: protocol.httpInstance() }) }) }
      : definition));
    await backend.get('collaboration').publishComment(f.manager, workIssueResource(f.issueId), {
      content: { version: 2, markdown: `Resource owner must remain current [recipient](mention:${f.recipient.personId})` },
      parentId: null, idempotencyKey: randomUUID(),
    });
    const [delivery] = await runtime.db.select().from(notificationDeliveries).where(eq(notificationDeliveries.tenantId, f.tenantId));
    expect(delivery?.jobId).toBeTruthy();
    protocol.plan('POST', '/open-apis/im/v1/messages', { body: { code: 0, data: { message_id: 'om_must_not_send' } } });
    await closeWork(f);
    await runModuleJobForTest(runtime, 'notification', { deliveryId: delivery!.id }, undefined, backend, delivery!.jobId!);
    expect(requests('/open-apis/im/v1/messages')).toBe(0);
    expect(await runtime.db.select({ status: notificationDeliveries.status }).from(notificationDeliveries)
      .where(eq(notificationDeliveries.id, delivery!.id))).toEqual([{ status: 'cancelled' }]);
  });


  it('settles a held accepted response after Work closes without losing the actual message fact', async () => {
    const f = await fixture();
    const delivery = await createDelivery(f);
    const hold = protocol.hold('POST', '/open-apis/im/v1/messages');
    const dispatch = runDelivery(delivery);
    await hold.waitForRequest();
    await closeWork(f);
    hold.release({ body: { code: 0, data: { message_id: 'om_late_after_close' } } });
    await dispatch;

    expect(requests('/open-apis/im/v1/messages')).toBe(1);
    expect(await runtime.db.select({ status: externalOperations.status, externalId: externalOperations.externalId })
      .from(externalOperations).where(eq(externalOperations.sourceId, delivery.id)))
      .toEqual([{ status: 'accepted', externalId: 'om_late_after_close' }]);
    expect(await runtime.db.select({ status: notificationDeliveries.status, externalId: notificationDeliveries.externalId })
      .from(notificationDeliveries).where(eq(notificationDeliveries.id, delivery.id)))
      .toEqual([{ status: 'accepted', externalId: 'om_late_after_close' }]);
  });

  it('retains an accepted provider message when its delivery projection fails, then repairs without a second POST', async () => {
    const f = await fixture();
    const delivery = await createDelivery(f);
    const hold = protocol.hold('POST', '/open-apis/im/v1/messages');
    const dispatch = runDelivery(delivery);
    await hold.waitForRequest();
    await runtime.db.update(notificationDeliveries).set({ sendUuid: randomUUID() }).where(and(
      eq(notificationDeliveries.tenantId, f.tenantId),
      eq(notificationDeliveries.id, delivery.id),
    ));
    hold.release({ body: { code: 0, data: { message_id: 'om_projection_pending' } } });
    await dispatch;

    const [pending] = await runtime.db.select().from(externalOperations).where(and(
      eq(externalOperations.tenantId, f.tenantId),
      eq(externalOperations.sourceId, delivery.id),
    ));
    if (!pending) throw new Error('Expected the accepted external operation');
    expect(pending).toMatchObject({
      status: 'accepted',
      externalId: 'om_projection_pending',
      projectedAt: null,
      projectionError: 'OWNER_PROJECTION_FAILED',
    });
    expect(await runtime.db.select({
      externalId: notificationDeliveries.externalId,
      status: notificationDeliveries.status,
    }).from(notificationDeliveries).where(eq(notificationDeliveries.id, delivery.id)))
      .toEqual([{ externalId: null, status: 'unknown_external' }]);

    await runtime.db.update(notificationDeliveries).set({ sendUuid: delivery.sendUuid }).where(and(
      eq(notificationDeliveries.tenantId, f.tenantId),
      eq(notificationDeliveries.id, delivery.id),
    ));
    const repaired = await projectExternalOperation(
      runtime,
      f.tenantId,
      pending.id,
      notificationService.settleExternalOperation,
    );

    expect(repaired).toMatchObject({
      status: 'accepted',
      externalId: 'om_projection_pending',
      projectedAt: expect.any(String),
      projectionError: null,
    });
    expect(requests('/open-apis/im/v1/messages')).toBe(1);
    expect(await runtime.db.select({
      externalId: notificationDeliveries.externalId,
      status: notificationDeliveries.status,
    }).from(notificationDeliveries).where(eq(notificationDeliveries.id, delivery.id)))
      .toEqual([{ externalId: 'om_projection_pending', status: 'accepted' }]);
  });

  it('keeps operation and source identities immutable when a repair attempts to target another delivery', async () => {
    const f = await fixture();
    const original = await createDelivery(f);
    const other = await createDelivery(f);
    protocol.plan('POST', '/open-apis/im/v1/messages', { body: { code: 0, data: { message_id: 'om_original' } } });
    await runDelivery(original);
    const [operation] = await runtime.db.select().from(externalOperations).where(and(
      eq(externalOperations.tenantId, f.tenantId),
      eq(externalOperations.sourceId, original.id),
    ));
    if (!operation) throw new Error('Expected the original external operation');
    await expect(runtime.db.update(externalOperations).set({ sourceId: other.id })
      .where(eq(externalOperations.id, operation.id))).rejects.toMatchObject({ cause: { code: '23514' } });
    await expect(runtime.db.update(externalOperations).set({ id: randomUUID() })
      .where(eq(externalOperations.id, operation.id))).rejects.toMatchObject({ cause: { code: '23514' } });

    const repaired = await projectExternalOperation(
      runtime,
      f.tenantId,
      operation.id,
      notificationService.settleExternalOperation,
    );

    expect(repaired).toMatchObject({
      status: 'accepted',
      externalId: 'om_original',
      sourceId: original.id,
      projectedAt: operation.projectedAt,
      projectionError: null,
    });
    expect(requests('/open-apis/im/v1/messages')).toBe(1);
    expect(await runtime.db.select({
      externalId: notificationDeliveries.externalId,
      status: notificationDeliveries.status,
    }).from(notificationDeliveries).where(eq(notificationDeliveries.id, other.id)))
      .toEqual([{ externalId: null, status: 'queued' }]);
  });

  it('rejects a rolled-back authorization before its provider performer can run', async () => {
    const f = await fixture();
    const requestId = randomUUID();
    const sourceId = randomUUID();
    let authorization: ExternalAuthorization | undefined;
    await expect(withModuleInvocation(
      runtime,
      f.manager,
      'notifications',
      'notification.test-rollback-permit',
      async () => {
        await moduleTransaction(
          runtime,
          f.manager,
          'notifications',
          'notification.test-rollback-permit',
          async tx => {
            authorization = await authorizeExternalOperation(runtime, tx, {
              action: 'feishu.message.create',
              source: { kind: 'notification_delivery', id: sourceId },
              provider: { appId, tenantKey },
              request: {
                receiveIdType: 'open_id',
                receiveId: 'ou_rollback_permit',
                msgType: 'text',
                content: { text: 'rolled back permits cannot send' },
                uuid: requestId,
              },
              idempotencyKey: requestId,
            });
            throw new Error('deliberate authorization rollback');
          },
          { participants: ['feishu'] },
        );
      },
      { participants: ['feishu'] },
    )).rejects.toThrow('deliberate authorization rollback');
    if (!authorization) throw new Error('Expected an opaque authorization before the rollback');
    let performed = false;
    await expect(dispatchExternalOperation(runtime, authorization, async () => {
      performed = true;
      return { status: 'accepted', externalId: 'must-not-dispatch' };
    })).rejects.toMatchObject({ code: 'EXTERNAL_AUTHORIZATION_NOT_COMMITTED' });
    expect(performed).toBe(false);
    expect(await runtime.db.select({ id: externalOperations.id }).from(externalOperations).where(and(
      eq(externalOperations.tenantId, f.tenantId),
      eq(externalOperations.sourceId, sourceId),
    ))).toEqual([]);
  });

  it('rejects forged permits and dispatch attempts nested inside SQL', async () => {
    const f = await fixture();
    const forged = { kind: 'dispatch', operation: {} } as unknown as ExternalAuthorization;
    let performed = false;
    await expect(Promise.resolve().then(() => dispatchExternalOperation(runtime, forged, async () => {
      performed = true;
      return { status: 'accepted', externalId: 'must-not-dispatch' };
    }))).rejects.toMatchObject({ code: 'EXTERNAL_AUTHORIZATION_REQUIRED' });
    expect(performed).toBe(false);

    await withModuleInvocation(
      runtime,
      f.manager,
      'notifications',
      'notification.test-nested-dispatch',
      async () => {
        await moduleTransaction(
          runtime,
          f.manager,
          'notifications',
          'notification.test-nested-dispatch',
          async () => {
            await expect(Promise.resolve().then(() => dispatchExternalOperation(runtime, forged, async () => {
              performed = true;
              return { status: 'accepted', externalId: 'must-not-dispatch' };
            }))).rejects.toMatchObject({ code: 'EXTERNAL_DISPATCH_INSIDE_TRANSACTION' });
          },
          { participants: ['feishu'] },
        );
      },
      { participants: ['feishu'] },
    );
    expect(performed).toBe(false);
  });

  it('keeps a disconnected message unknown and never posts the same operation again', async () => {
    const f = await fixture();
    const delivery = await createDelivery(f);
    protocol.plan('POST', '/open-apis/im/v1/messages', { disconnect: true });
    await runDelivery(delivery);
    await runDelivery(delivery);

    expect(requests('/open-apis/im/v1/messages')).toBe(1);
    expect(await runtime.db.select({ status: externalOperations.status }).from(externalOperations)
      .where(eq(externalOperations.sourceId, delivery.id))).toEqual([{ status: 'unknown_external' }]);
    expect(await runtime.db.select({ status: notificationDeliveries.status }).from(notificationDeliveries)
      .where(eq(notificationDeliveries.id, delivery.id))).toEqual([{ status: 'unknown_external' }]);
  });

  it('retains an unknown outcome after a real HTTP timeout and does not retry the issued request', async () => {
    const f = await fixture();
    const delivery = await createDelivery(f);
    const hold = protocol.hold('POST', '/open-apis/im/v1/messages');
    const sender = new NotificationService(runtime, { httpInstance: protocol.httpInstance(1_000) });
    sender.registerSourceOwner(createWorkNotificationSourceOwner(work));
    sender.sealSourceOwners();
    const running = runModuleJobForTest(runtime, 'notification', { deliveryId: delivery.id }, () => sender.processNotification(), undefined, delivery.jobId);
    try {
      await Promise.race([
        hold.waitForRequest(),
        running.then(() => { throw new Error('The dispatch ended before a provider request was observed'); }),
      ]);
      await running;
      await runDelivery(delivery);
      expect(requests('/open-apis/im/v1/messages')).toBe(1);
      const [operation] = await runtime.db.select().from(externalOperations).where(eq(externalOperations.sourceId, delivery.id));
      expect(operation).toMatchObject({
        status: 'unknown_external', externalId: null, idempotencyKey: delivery.sendUuid,
      });
      expect(await runtime.db.select({ status: notificationDeliveries.status }).from(notificationDeliveries)
        .where(eq(notificationDeliveries.id, delivery.id))).toEqual([{ status: 'unknown_external' }]);
    } finally {
      hold.release({ body: { code: 0, data: { message_id: 'om_after_client_timeout' } } });
      await Promise.allSettled([running]);
    }
  });

  it('retains accepted upload evidence and sends no message when Work closes before the message gate', async () => {
    const f = await fixture();
    const attachmentId = await readyAttachment(f);
    const delivery = await createDelivery(f, attachmentId);
    const hold = protocol.hold('POST', '/open-apis/im/v1/files');
    const dispatch = runDelivery(delivery);
    await hold.waitForRequest();
    const uploadedRequest = protocol.requests.find(request => request.path === '/open-apis/im/v1/files')!;
    expect(uploadedRequest.headers['content-type']).toContain('multipart/form-data; boundary=');
    expect(uploadedRequest.body.includes(Buffer.from('controlled forwarding evidence\n', 'utf8'))).toBe(true);
    await closeWork(f);
    hold.release({ body: { code: 0, data: { file_key: 'file_retained_after_close' } } });
    await dispatch.catch(() => undefined);

    expect(requests('/open-apis/im/v1/files')).toBe(1);
    expect(requests('/open-apis/im/v1/messages')).toBe(0);
    expect(await runtime.db.select({ action: externalOperations.action, externalId: externalOperations.externalId, status: externalOperations.status })
      .from(externalOperations).where(eq(externalOperations.sourceId, delivery.id)))
      .toEqual([{ action: 'feishu.file.create', externalId: 'file_retained_after_close', status: 'accepted' }]);
    expect(await runtime.db.select({
      externalId: notificationDeliveries.externalId,
      status: notificationDeliveries.status,
    }).from(notificationDeliveries).where(eq(notificationDeliveries.id, delivery.id)))
      .toEqual([{ externalId: null, status: 'cancelled' }]);
  });

  it('never replays an upload whose provider response was disconnected', async () => {
    const f = await fixture();
    const attachmentId = await readyAttachment(f);
    const delivery = await createDelivery(f, attachmentId);
    protocol.plan('POST', '/open-apis/im/v1/files', { disconnect: true });
    await runDelivery(delivery);
    await runDelivery(delivery);

    expect(requests('/open-apis/im/v1/files')).toBe(1);
    expect(requests('/open-apis/im/v1/messages')).toBe(0);
    expect(await runtime.db.select({ action: externalOperations.action, status: externalOperations.status })
      .from(externalOperations).where(eq(externalOperations.sourceId, delivery.id)))
      .toEqual([{ action: 'feishu.file.create', status: 'unknown_external' }]);
    expect(await runtime.db.select({
      error: notificationDeliveries.error,
      externalId: notificationDeliveries.externalId,
      status: notificationDeliveries.status,
    }).from(notificationDeliveries).where(eq(notificationDeliveries.id, delivery.id)))
      .toEqual([{
        error: 'EXTERNAL_TRANSPORT_UNCERTAIN',
        externalId: null,
        status: 'queued',
      }]);
  });

  it('fails only the still-queued delivery when the provider rejects its media upload', async () => {
    const f = await fixture();
    const attachmentId = await readyAttachment(f);
    const delivery = await createDelivery(f, attachmentId);
    protocol.plan('POST', '/open-apis/im/v1/files', { status: 400, body: { code: 230001, msg: 'upload rejected' } });

    await runDelivery(delivery);

    expect(requests('/open-apis/im/v1/files')).toBe(1);
    expect(requests('/open-apis/im/v1/messages')).toBe(0);
    expect(await runtime.db.select({
      action: externalOperations.action,
      status: externalOperations.status,
    }).from(externalOperations).where(eq(externalOperations.sourceId, delivery.id)))
      .toEqual([{ action: 'feishu.file.create', status: 'rejected' }]);
    expect(await runtime.db.select({
      error: notificationDeliveries.error,
      externalId: notificationDeliveries.externalId,
      status: notificationDeliveries.status,
    }).from(notificationDeliveries).where(eq(notificationDeliveries.id, delivery.id)))
      .toEqual([{
        error: '飞书拒绝了文件上传（代码 230001）。',
        externalId: null,
        status: 'failed',
      }]);
  });
});
