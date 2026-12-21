import { DomainError } from '../src/errors.js';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  allocations,
  auditEvents,
  capacityWindows,
  closeRuntime,
  createRuntime,
  externalIdentities,
  externalOperationReceipts,
  externalOperations,
  feishuCallbackEvents,
  feishuChats,
  issueCommitments,
  issueStatusChanges,
  issues,
  projectStatuses,
  memberships,
  moduleJobs,
  notificationDeliveries,
  notificationPreviews,
  notificationTargetRates,
  notifications,
  people,
  projectChatBindings,
  projects,
  roleGrants,
  teams,
  tenants,
  type Runtime,
} from '@yfp/database';
import type { Actor } from '@yfp/contracts';
import { ExternalOperationControlService } from '../src/external-operation-control.js';
import { authorizeExternalOperation, dispatchExternalOperation } from '../src/external-operations.js';
import { IntegrationService } from '../src/integrations.js';
import { tenantTransaction } from '../src/tenant-transaction.js';
import { NotificationService } from '../src/notifications.js';
import { WorkService } from '../src/work.js';
import { createWorkNotificationSourceOwner } from '../src/notification-source-owners.js';

import { projectGrant } from '../../../test/authorization-fixtures.js';
import { encryptedFeishuCallback } from './feishu-callback-fixtures.js';
import { FeishuProtocolServer } from './feishu-protocol-server.js';
import { clearTestModuleState } from './module-fixtures.js';
import { enqueueJobForTest, runModuleJobForTest } from './module-job-fixtures.js';
import { workScenarioDefaults } from '@yfp/contracts';

/** These tests exercise strict arrangement; new projects default to simple collaboration. */
const strictScenario = { ...workScenarioDefaults('strict'), version: 1 };
const strictWorkflow = { preset: 'strict', contractVersion: 1, scenarioVersion: 1 } as const;

const appId = 'cli_notification_regression';
const appSecret = 'notification-regression-secret';
const appOrigin = 'https://notifications.test';
const tenantKey = `notification_${randomUUID()}`;
const encryptKey = 'notification-regression-encrypt-key';
const verificationToken = 'notification-regression-token';
const environmentNames = ['APP_ORIGIN', 'FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_ENCRYPT_KEY', 'FEISHU_EVENT_TRANSPORT', 'FEISHU_TENANT_KEY', 'FEISHU_VERIFICATION_TOKEN'] as const;
type EnvironmentName = typeof environmentNames[number];

let runtime: Runtime;
let notificationsService: NotificationService;
let work: WorkService;
let integrations: IntegrationService;
const fixtureTenants = new Set<string>();
const originalEnvironment: Partial<Record<EnvironmentName, string | undefined>> = {};

type Fixture = {
  tenantId: string;
  projectId: string;
  issueId: string;
  manager: Actor;
  recipient: Actor;
  outsider: Actor;
  recipientOpenId: string;
  outsiderOpenId: string;
};

type CallbackAction = {
  action: 'accept_assignment' | 'accept_review' | 'pass_handoff';
  idempotencyKey: string;
  objectId: string;
  version: number;
};

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  for (const name of environmentNames) originalEnvironment[name] = process.env[name];
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  notificationsService = new NotificationService(runtime);
  work = new WorkService(runtime, notificationsService);
  notificationsService.registerSourceOwner(createWorkNotificationSourceOwner(work));
  notificationsService.sealSourceOwners();
  integrations = new IntegrationService(runtime, work);
}, 30_000);

beforeEach(() => {
  process.env.APP_ORIGIN = appOrigin;
  process.env.FEISHU_APP_ID = appId;
  process.env.FEISHU_APP_SECRET = appSecret;
  process.env.FEISHU_ENCRYPT_KEY = encryptKey;
  process.env.FEISHU_TENANT_KEY = tenantKey;
  process.env.FEISHU_VERIFICATION_TOKEN = verificationToken;
  delete process.env.FEISHU_EVENT_TRANSPORT;
});

afterEach(async () => {
  const tenantIds = [...fixtureTenants];
  fixtureTenants.clear();
  for (const tenantId of tenantIds) await cleanupTenant(tenantId);
  restoreEnvironment();
});

afterAll(async () => {
  restoreEnvironment();
  if (runtime) await closeRuntime(runtime);
});

function restoreEnvironment(): void {
  for (const name of environmentNames) {
    const value = originalEnvironment[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

async function fixture(): Promise<Fixture> {
  const tenantId = randomUUID();
  const teamId = randomUUID();
  const projectId = randomUUID();
  const issueId = randomUUID();
  const manager: Actor = { tenantId, personId: randomUUID() };
  const recipient: Actor = { tenantId, personId: randomUUID() };
  const outsider: Actor = { tenantId, personId: randomUUID() };
  const recipientOpenId = `ou_${randomUUID().replaceAll('-', '')}`;
  const outsiderOpenId = `ou_${randomUUID().replaceAll('-', '')}`;
  fixtureTenants.add(tenantId);

  await runtime.db.insert(tenants).values({ id: tenantId, name: '通知集成测试租户', feishuTenantKey: tenantKey });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '通知集成团队' });
  await runtime.db.insert(projects).values({ scenario: strictScenario, id: projectId, tenantId, teamId, name: '受控通知项目' });
  await runtime.db.insert(people).values([
    { id: manager.personId, tenantId, name: '项目经理' },
    { id: recipient.personId, tenantId, name: '指定收件人' },
    { id: outsider.personId, tenantId, name: '其他在职人员' },
  ]);
  await runtime.db.insert(memberships).values([
    { tenantId, projectId, personId: manager.personId },
    { tenantId, projectId, personId: recipient.personId },
  ]);
  await runtime.db.insert(roleGrants).values([
    projectGrant(tenantId, manager.personId, projectId, 'manager'),
    projectGrant(tenantId, recipient.personId, projectId, 'member'),
    {
      tenantId,
      personId: manager.personId,
      roleKey: 'identity.organization-admin',
      resourceType: 'identity.organization',
      resourceId: tenantId,
      scopeVersion: 0,
    },
  ]);
  await runtime.db.insert(externalIdentities).values([
    { id: randomUUID(), tenantId, personId: recipient.personId, providerTenantKey: tenantKey, appId, openId: recipientOpenId },
    { id: randomUUID(), tenantId, personId: outsider.personId, providerTenantKey: tenantKey, appId, openId: outsiderOpenId },
  ]);
  await runtime.db.insert(issues).values({
    id: issueId,
    tenantId,
    projectId,
    workflow: strictWorkflow,
    teamId,
    title: '通知边界任务',
    body: '用于验证受控提醒和回调边界。',
    acceptance: '只处理与版本和收件人精确匹配的动作。',
    estimateHours: 8,
    priority: 'medium',
    status: 'backlog',
  });
  return { tenantId, projectId, issueId, manager, recipient, outsider, recipientOpenId, outsiderOpenId };
}

async function cleanupTenant(tenantId: string): Promise<void> {
  await runtime.db.transaction(async tx => {
    await tx.delete(feishuCallbackEvents).where(eq(feishuCallbackEvents.tenantId, tenantId));
    await tx.delete(notificationTargetRates).where(eq(notificationTargetRates.tenantId, tenantId));
    await tx.delete(notificationDeliveries).where(eq(notificationDeliveries.tenantId, tenantId));
    await tx.delete(notificationPreviews).where(eq(notificationPreviews.tenantId, tenantId));
    await tx.delete(projectChatBindings).where(eq(projectChatBindings.tenantId, tenantId));
    await tx.delete(feishuChats).where(eq(feishuChats.tenantId, tenantId));
    await tx.delete(notifications).where(eq(notifications.tenantId, tenantId));
    await clearTestModuleState(tx, tenantId);

    await tx.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
    await tx.delete(issueCommitments).where(eq(issueCommitments.tenantId, tenantId));
    await tx.delete(allocations).where(eq(allocations.tenantId, tenantId));
    await tx.delete(issues).where(eq(issues.tenantId, tenantId));
    await tx.delete(capacityWindows).where(eq(capacityWindows.tenantId, tenantId));
    await tx.delete(externalIdentities).where(eq(externalIdentities.tenantId, tenantId));
    await tx.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
    await tx.delete(memberships).where(eq(memberships.tenantId, tenantId));
    await tx.delete(people).where(eq(people.tenantId, tenantId));
    await tx.delete(projects).where(eq(projects.tenantId, tenantId));
    await tx.delete(teams).where(eq(teams.tenantId, tenantId));
    await tx.delete(tenants).where(eq(tenants.id, tenantId));
  });
}

function weekStart(): string {
  const monday = new Date();
  monday.setUTCHours(0, 0, 0, 0);
  monday.setUTCDate(monday.getUTCDate() + ((8 - monday.getUTCDay()) % 7 || 7));
  return monday.toISOString().slice(0, 10);
}

async function preparePendingAssignment(f: Fixture): Promise<number> {
  const assignedWeek = weekStart();
  const dueAt = new Date(`${assignedWeek}T09:00:00.000Z`);
  dueAt.setUTCDate(dueAt.getUTCDate() + 2);
  await runtime.db.update(issues).set({
    assignmentStatus: 'pending_ack',
    assigneeId: f.recipient.personId,
    proposedDueAt: dueAt.toISOString(),
    status: 'planned',
  }).where(and(eq(issues.tenantId, f.tenantId), eq(issues.id, f.issueId)));
  await runtime.db.insert(capacityWindows).values({
    tenantId: f.tenantId,
    personId: f.recipient.personId,
    weekStart: assignedWeek,
    grossHours: 24,
    unavailableHours: 0,
    fixedHours: 0,
    bufferHours: 0,
  });
  await runtime.db.insert(allocations).values({
    id: randomUUID(),
    tenantId: f.tenantId,
    issueId: f.issueId,
    personId: f.recipient.personId,
    weekStart: assignedWeek,
    hours: 8,
    state: 'tentative',
  });
  await runtime.db.insert(issueCommitments).values({
    id: randomUUID(),
    tenantId: f.tenantId,
    issueId: f.issueId,
    personId: f.recipient.personId,
    weekStart: assignedWeek,
    hours: 8,
    dueAt: dueAt.toISOString(),
    state: 'pending_ack',
    reason: '验证来自卡片的确认只应用一次。',
    approvedBy: f.manager.personId,
  });
  return 1;
}

async function createDelivery(
  f: Fixture,
  input: { action?: 'open' | 'respond_assignment' | 'review' | 'accept_review' | 'pass_handoff' | null; attemptCount?: number; error?: string | null; objectVersion?: number; status: 'accepted' | 'queued' | 'unknown_external' },
): Promise<{ id: string; eventKey: string }> {
  const eventKey = `integration:${randomUUID()}`;
  const notificationId = randomUUID();
  const deliveryId = randomUUID();
  const content = '这是持久化的受控通知内容。';
  const source = {
    resource: { owner: 'work', type: 'issue', contractVersion: 1, id: f.issueId },
    version: input.objectVersion ?? 1,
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
  const job = await enqueueJobForTest(runtime, f.manager, {
    key: 'notification',
    authority: { tenantId: f.tenantId, system: 'notifications.dispatch' },
    source: { owner: 'work', key: `${eventKey}:${deliveryId}` },
    payload: { deliveryId },
    dedupeKey: `notification:${deliveryId}`,
    participants: ['work'],
  });
  await runtime.db.insert(notificationDeliveries).values({
    id: deliveryId,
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
    action: input.action ?? 'respond_assignment',
    attemptCount: input.attemptCount ?? 0,
    error: input.error ?? null,
    jobId: job.id,
    sendUuid: randomUUID(),
    status: input.status,
  });
  return { id: deliveryId, eventKey };
}

function callbackRequest(eventId: string, openId: string, action: CallbackAction): { body: Buffer; headers: Record<string, string> } {
  return encryptedFeishuCallback({
    schema: '2.0',
    header: {
      app_id: appId,
      event_id: eventId,
      event_type: 'card.action.trigger',
      tenant_key: tenantKey,
      token: verificationToken,
    },
    event: {
      action: { value: action },
      operator: { open_id: openId, tenant_key: tenantKey },
    },
  }, encryptKey);
}

function readReceiptRequest(input: {
  eventId: string;
  messageIds: string[];
  openId: string;
  readAt: string;
  headerTenantKey?: string;
  readerTenantKey?: string;
}): { body: Buffer; headers: Record<string, string> } {
  return encryptedFeishuCallback({
    schema: '2.0',
    header: {
      app_id: appId,
      event_id: input.eventId,
      event_type: 'im.message.message_read_v1',
      tenant_key: input.headerTenantKey ?? tenantKey,
      token: verificationToken,
    },
    event: {
      reader: {
        reader_id: { open_id: input.openId },
        read_time: input.readAt,
        tenant_key: input.readerTenantKey ?? tenantKey,
      },
      message_id_list: input.messageIds,
    },
  }, encryptKey);
}


async function authorizeExternalMessage(
  f: Fixture,
  input: { appId?: string; openId?: string },
) {
  const idempotencyKey = randomUUID();
  return tenantTransaction(
    runtime,
    f.manager,
    'notifications',
    'notifications.test-external-evidence',
    tx => authorizeExternalOperation(runtime, tx, {
      action: 'feishu.message.create',
      source: { kind: 'notification_delivery', id: randomUUID() },
      provider: { appId: input.appId ?? appId, tenantKey },
      request: {
        receiveIdType: 'open_id',
        receiveId: input.openId ?? f.recipientOpenId,
        msgType: 'text',
        content: { text: '外部证据回归测试消息。' },
        uuid: idempotencyKey,
      },
      idempotencyKey,
    }),
    { participants: ['feishu'] },
  );
}

async function dispatchAcceptedExternalMessage(
  f: Fixture,
  input: { appId?: string; messageId: string; openId?: string },
): Promise<typeof externalOperations.$inferSelect> {
  const authorization = await authorizeExternalMessage(f, input);
  return dispatchExternalOperation(runtime, authorization, async () => ({ status: 'accepted', externalId: input.messageId }));
}

describe('受控飞书提醒和卡片回调边界', () => {
  it('只预览精确合格收件人，并在源对象版本变化后取消确认', async () => {
    const f = await fixture();
    const input = {
      action: 'open' as const,
      attachmentIds: [],
      bindingIds: [],
      content: '请查看最新任务安排。',
      personIds: [f.recipient.personId, f.outsider.personId],
      resource: { owner: 'work', type: 'issue', contractVersion: 1, id: f.issueId },
    };
    await expect(notificationsService.createPreview(f.manager, input)).rejects.toBeInstanceOf(DomainError);
    expect(await runtime.db.select().from(notificationPreviews).where(eq(notificationPreviews.tenantId, f.tenantId))).toEqual([]);

    const preview = await notificationsService.createPreview(f.manager, { ...input, personIds: [f.recipient.personId] });
    expect(preview.targets).toEqual([{ id: f.recipient.personId, label: '指定收件人', targetType: 'person' }]);
    await runtime.db.update(issues).set({ rowVersion: 2 }).where(and(
      eq(issues.tenantId, f.tenantId),
      eq(issues.id, f.issueId),
    ));

    await expect(notificationsService.confirmPreview(f.manager, preview.id, preview.confirmationHash)).rejects.toMatchObject({ code: 'NOTIFICATION_PREVIEW_STALE' });
    const [stored] = await runtime.db.select({ status: notificationPreviews.status }).from(notificationPreviews)
      .where(and(eq(notificationPreviews.tenantId, f.tenantId), eq(notificationPreviews.id, preview.id)));
    expect(stored?.status).toBe('cancelled');
    expect(await runtime.db.select().from(notificationDeliveries).where(eq(notificationDeliveries.tenantId, f.tenantId))).toEqual([]);
  });

  it('repeated confirmation preserves one recipient inbox entry and one delivery', async () => {
    const f = await fixture();
    const preview = await notificationsService.createPreview(f.manager, {
      action: 'open',
      attachmentIds: [],
      bindingIds: [],
      content: '请确认本周任务安排。',
      personIds: [f.recipient.personId],
      resource: { owner: 'work', type: 'issue', contractVersion: 1, id: f.issueId },
    });

    const confirmed = await notificationsService.confirmPreview(f.manager, preview.id, preview.confirmationHash);
    const replay = await notificationsService.confirmPreview(f.manager, preview.id, preview.confirmationHash);
    expect(replay).toEqual(confirmed);
    const eventKey = `manual:${preview.id}`;
    expect(await runtime.db.select().from(notifications).where(and(
      eq(notifications.tenantId, f.tenantId),
      eq(notifications.personId, f.recipient.personId),
      eq(notifications.eventKey, eventKey),
    ))).toHaveLength(1);
    expect(await runtime.db.select().from(notificationDeliveries).where(and(
      eq(notificationDeliveries.tenantId, f.tenantId),
      eq(notificationDeliveries.eventKey, eventKey),
      eq(notificationDeliveries.targetPersonId, f.recipient.personId),
    ))).toMatchObject([{ deliveryPart: 'message', status: 'queued' }]);
  });

  it('rejects card callbacks with a forged action source, operator, or signature before recording an event', async () => {
    const f = await fixture();
    const delivery = await createDelivery(f, { status: 'accepted' });
    const validAction: CallbackAction = {
      action: 'accept_assignment',
      idempotencyKey: delivery.id,
      objectId: f.issueId,
      version: 1,
    };
    const forgedSource = callbackRequest(randomUUID(), f.recipientOpenId, { ...validAction, objectId: randomUUID() });
    await expect(integrations.handleFeishuCallback(forgedSource.body, forgedSource.headers)).rejects.toMatchObject({ code: 'FEISHU_CALLBACK_REJECTED' });

    const forgedOperator = callbackRequest(randomUUID(), f.outsiderOpenId, validAction);
    await expect(integrations.handleFeishuCallback(forgedOperator.body, forgedOperator.headers)).rejects.toMatchObject({ code: 'FEISHU_CALLBACK_REJECTED' });

    const signed = callbackRequest(randomUUID(), f.recipientOpenId, validAction);
    await expect(integrations.handleFeishuCallback(signed.body, {
      ...signed.headers,
      'x-lark-signature': '0'.repeat(64),
    })).rejects.toMatchObject({ code: 'FEISHU_CALLBACK_REJECTED' });
    expect(await runtime.db.select().from(feishuCallbackEvents).where(eq(feishuCallbackEvents.tenantId, f.tenantId))).toEqual([]);
  });
  it('fails verified project card actions closed without Work', async () => {
    const f = await fixture();
    const delivery = await createDelivery(f, { status: 'accepted' });
    const withoutWork = new IntegrationService(runtime, undefined);
    const request = callbackRequest(randomUUID(), f.recipientOpenId, {
      action: 'accept_assignment',
      idempotencyKey: delivery.id,
      objectId: f.issueId,
      version: 1,
    });

    await expect(withoutWork.handleFeishuCallback(request.body, request.headers))
      .rejects.toMatchObject({ code: 'WORK_NOT_AVAILABLE', status: 503 });
    expect(await runtime.db.select().from(feishuCallbackEvents).where(eq(feishuCallbackEvents.tenantId, f.tenantId))).toEqual([]);
  });


  it('turns a clicked card into progress at once and into the outcome once the action is done', async () => {
    const protocol = await FeishuProtocolServer.start();
    try {
      const sender = new NotificationService(runtime, { httpInstance: protocol.httpInstance() });
      sender.registerSourceOwner(createWorkNotificationSourceOwner(new WorkService(runtime, sender)));
      sender.sealSourceOwners();
      const clicks = new IntegrationService(runtime, work);
      clicks.setCardSource(sender);
      const f = await fixture();
      const version = await preparePendingAssignment(f);
      const delivery = await createDelivery(f, { action: 'respond_assignment', objectVersion: version, status: 'queued' });
      protocol.plan('POST', '/open-apis/im/v1/messages', { body: { code: 0, data: { message_id: 'om_card' } } });
      await runModuleJobForTest(runtime, 'notification', { deliveryId: delivery.id }, () => sender.processNotification());
      const sent = JSON.parse(JSON.parse(protocol.requests.find(request => request.path === '/open-apis/im/v1/messages')!.body.toString()).content);
      const buttons = (sent.body.elements as Array<{ tag: string; text: { content: string } }>).filter(element => element.tag === 'button').map(element => element.text.content);
      expect(buttons).toEqual(['确认接受任务', '反馈冲突', '查看详情']);
      expect(sent.card_link.url).toContain('applink.feishu.cn');

      const eventId = randomUUID();
      const request = callbackRequest(eventId, f.recipientOpenId, { action: 'accept_assignment', idempotencyKey: delivery.id, objectId: f.issueId, version });
      const answer = await clicks.handleFeishuCallback(request.body, request.headers);
      expect(answer.toast?.type).toBe('success');
      const pending = answer.card!.data as typeof sent;
      expect(pending.header.text_tag_list.map((tag: { text: { content: string } }) => tag.text.content)).toEqual(['处理中']);
      expect((pending.body.elements as Array<{ tag: string; text?: { content: string } }>).filter(element => element.tag === 'button').map(element => element.text!.content)).toEqual(['查看详情']);

      // The card waits for the action, then shows how it went.
      await runModuleJobForTest(runtime, 'notification-card', { deliveryId: delivery.id, eventId }, () => sender.processCardUpdate());
      expect(protocol.requests.filter(request => request.method === 'PATCH')).toHaveLength(0);
      await runModuleJobForTest(runtime, 'feishu-callback', { eventId }, () => clicks.processFeishuCallback());
      await runtime.db.update(moduleJobs).set({ availableAt: new Date().toISOString() }).where(eq(moduleJobs.key, 'notification-card'));
      protocol.plan('PATCH', '/open-apis/im/v1/messages/om_card', { body: { code: 0 } });
      await runModuleJobForTest(runtime, 'notification-card', { deliveryId: delivery.id, eventId }, () => sender.processCardUpdate());

      const patch = protocol.requests.find(request => request.method === 'PATCH')!;
      const done = JSON.parse(JSON.parse(patch.body.toString()).content);
      expect(done.header.template).toBe('grey');
      expect(done.header.text_tag_list.map((tag: { text: { content: string } }) => tag.text.content)).toEqual(['已完成']);
      expect(done.body.elements.at(-2).text.content).toMatch(/^✓ 你已确认接受这项工作 · /);
      expect(done.config.update_multi).toBe(true);
      // A repeated run rewrites nothing.
      await runModuleJobForTest(runtime, 'notification-card', { deliveryId: delivery.id, eventId }, () => sender.processCardUpdate());
      expect(protocol.requests.filter(request => request.method === 'PATCH')).toHaveLength(1);
    } finally {
      await protocol.close();
    }
  });

  it('says on the card why a clicked action was not carried out', async () => {
    const protocol = await FeishuProtocolServer.start();
    try {
      const sender = new NotificationService(runtime, { httpInstance: protocol.httpInstance() });
      sender.registerSourceOwner(createWorkNotificationSourceOwner(new WorkService(runtime, sender)));
      sender.sealSourceOwners();
      const clicks = new IntegrationService(runtime, work);
      clicks.setCardSource(sender);
      const f = await fixture();
      const version = await preparePendingAssignment(f);
      const delivery = await createDelivery(f, { action: 'respond_assignment', objectVersion: version, status: 'queued' });
      protocol.plan('POST', '/open-apis/im/v1/messages', { body: { code: 0, data: { message_id: 'om_refused' } } });
      await runModuleJobForTest(runtime, 'notification', { deliveryId: delivery.id }, () => sender.processNotification());
      const eventId = randomUUID();
      const request = callbackRequest(eventId, f.recipientOpenId, { action: 'accept_assignment', idempotencyKey: delivery.id, objectId: f.issueId, version });
      expect((await clicks.handleFeishuCallback(request.body, request.headers)).card).toBeDefined();
      // Someone changes the work before the click is carried out.
      await runtime.db.update(issues).set({ rowVersion: version + 1 }).where(and(eq(issues.tenantId, f.tenantId), eq(issues.id, f.issueId)));
      await runModuleJobForTest(runtime, 'feishu-callback', { eventId }, () => clicks.processFeishuCallback());
      protocol.plan('PATCH', '/open-apis/im/v1/messages/om_refused', { body: { code: 0 } });
      await runModuleJobForTest(runtime, 'notification-card', { deliveryId: delivery.id, eventId }, () => sender.processCardUpdate());

      const done = JSON.parse(JSON.parse(protocol.requests.find(request => request.method === 'PATCH')!.body.toString()).content);
      expect(done.header.text_tag_list.map((tag: { text: { content: string } }) => tag.text.content)).toEqual(['未完成']);
      expect(done.body.elements.at(-2).text.content).toMatch(/^没能完成：/);
      expect(done.body.elements.at(-1)).toMatchObject({ type: 'primary_filled', text: { content: '去详情页处理' } });
    } finally {
      await protocol.close();
    }
  });

  it('applies one verified card confirmation at most once when the platform retries its event', async () => {
    const f = await fixture();
    const version = await preparePendingAssignment(f);
    const delivery = await createDelivery(f, { action: 'respond_assignment', objectVersion: version, status: 'accepted' });
    const eventId = randomUUID();
    const request = callbackRequest(eventId, f.recipientOpenId, {
      action: 'accept_assignment',
      idempotencyKey: delivery.id,
      objectId: f.issueId,
      version,
    });

    expect((await integrations.handleFeishuCallback(request.body, request.headers)).toast?.type).toBe('success');
    expect((await integrations.handleFeishuCallback(request.body, request.headers)).toast?.type).toBe('info');
    await runModuleJobForTest(runtime, 'feishu-callback', { eventId }, () => integrations.processFeishuCallback());
    await runModuleJobForTest(runtime, 'feishu-callback', { eventId }, () => integrations.processFeishuCallback());

    const [issue] = await runtime.db.select({ assignmentStatus: issues.assignmentStatus, rowVersion: issues.rowVersion }).from(issues)
      .where(and(eq(issues.tenantId, f.tenantId), eq(issues.id, f.issueId)));
    expect(issue).toEqual({ assignmentStatus: 'accepted', rowVersion: 2 });
    expect(await runtime.db.select().from(issueCommitments).where(and(
      eq(issueCommitments.tenantId, f.tenantId),
      eq(issueCommitments.issueId, f.issueId),
      eq(issueCommitments.state, 'committed'),
    ))).toHaveLength(1);
    expect(await runtime.db.select().from(auditEvents).where(and(
      eq(auditEvents.tenantId, f.tenantId),
      eq(auditEvents.action, 'assignment.responded'),
      eq(auditEvents.entityId, f.issueId),
    ))).toHaveLength(1);
    expect(await runtime.db.select({ status: feishuCallbackEvents.status }).from(feishuCallbackEvents)
      .where(and(eq(feishuCallbackEvents.tenantId, f.tenantId), eq(feishuCallbackEvents.eventId, eventId)))).toEqual([{ status: 'accepted' }]);
  });

  it('takes card actions over the long connection with only the app secret, checks app and tenant, and closes the webhook', async () => {
    const f = await fixture();
    const version = await preparePendingAssignment(f);
    const delivery = await createDelivery(f, { action: 'respond_assignment', objectVersion: version, status: 'accepted' });
    const pushed = callbackRequest(randomUUID(), f.recipientOpenId, { action: 'accept_assignment', idempotencyKey: delivery.id, objectId: f.issueId, version });
    process.env.FEISHU_EVENT_TRANSPORT = 'long_connection';
    delete process.env.FEISHU_ENCRYPT_KEY;
    delete process.env.FEISHU_VERIFICATION_TOKEN;
    const eventId = randomUUID();
    const envelope = (header: Record<string, unknown>) => ({
      schema: '2.0',
      header: { app_id: appId, event_id: eventId, event_type: 'card.action.trigger', tenant_key: tenantKey, ...header },
      event: {
        action: { value: { action: 'accept_assignment', idempotencyKey: delivery.id, objectId: f.issueId, version } },
        operator: { open_id: f.recipientOpenId, tenant_key: tenantKey },
      },
    });

    await expect(integrations.handleFeishuCallback(pushed.body, pushed.headers)).rejects.toMatchObject({ code: 'FEISHU_CALLBACK_NOT_CONFIGURED' });
    await expect(integrations.handleFeishuLongConnectionEvent(envelope({ app_id: 'cli_other_app' }))).rejects.toMatchObject({ code: 'FEISHU_CALLBACK_REJECTED' });
    await expect(integrations.handleFeishuLongConnectionEvent(envelope({ tenant_key: 'other_tenant' }))).rejects.toMatchObject({ code: 'FEISHU_CALLBACK_REJECTED' });
    expect((await integrations.handleFeishuLongConnectionEvent(envelope({}))).toast?.type).toBe('success');
    expect((await integrations.handleFeishuLongConnectionEvent(envelope({}))).toast?.type).toBe('info');
    await runModuleJobForTest(runtime, 'feishu-callback', { eventId }, () => integrations.processFeishuCallback());

    const [issue] = await runtime.db.select({ assignmentStatus: issues.assignmentStatus }).from(issues)
      .where(and(eq(issues.tenantId, f.tenantId), eq(issues.id, f.issueId)));
    expect(issue).toEqual({ assignmentStatus: 'accepted' });

    process.env.FEISHU_EVENT_TRANSPORT = 'webhook';
    await expect(integrations.handleFeishuLongConnectionEvent(envelope({}))).rejects.toMatchObject({ code: 'FEISHU_CALLBACK_NOT_CONFIGURED' });
  });

  it('lets the acceptor accept a work item in review from the card, once, and refuses mismatched card actions', async () => {
    const f = await fixture();
    await runtime.db.update(issues).set({ status: 'review', acceptorId: f.recipient.personId, rowVersion: 3 })
      .where(and(eq(issues.tenantId, f.tenantId), eq(issues.id, f.issueId)));
    const delivery = await createDelivery(f, { action: 'accept_review', objectVersion: 3, status: 'accepted' });

    const wrongAction = callbackRequest(randomUUID(), f.recipientOpenId, { action: 'accept_assignment', idempotencyKey: delivery.id, objectId: f.issueId, version: 3 });
    await expect(integrations.handleFeishuCallback(wrongAction.body, wrongAction.headers)).rejects.toMatchObject({ code: 'FEISHU_CALLBACK_REJECTED' });

    const eventId = randomUUID();
    const request = callbackRequest(eventId, f.recipientOpenId, { action: 'accept_review', idempotencyKey: delivery.id, objectId: f.issueId, version: 3 });
    expect((await integrations.handleFeishuCallback(request.body, request.headers)).toast).toMatchObject({ type: 'success', content: '已收到验收请求，正在处理。' });
    await runModuleJobForTest(runtime, 'feishu-callback', { eventId }, () => integrations.processFeishuCallback());
    await runModuleJobForTest(runtime, 'feishu-callback', { eventId }, () => integrations.processFeishuCallback());

    const [issue] = await runtime.db.select({ status: issues.status, rowVersion: issues.rowVersion }).from(issues)
      .where(and(eq(issues.tenantId, f.tenantId), eq(issues.id, f.issueId)));
    expect(issue).toEqual({ status: 'done', rowVersion: 4 });
    expect(await runtime.db.select({ status: feishuCallbackEvents.status }).from(feishuCallbackEvents)
      .where(and(eq(feishuCallbackEvents.tenantId, f.tenantId), eq(feishuCallbackEvents.eventId, eventId)))).toEqual([{ status: 'accepted' }]);
  });

  it('lets the handler pass handed-off work to the next status from the card, once, and answers a stale card on the card', async () => {
    const f = await fixture();
    const [testing, staging] = await runtime.db.insert(projectStatuses).values([
      { tenantId: f.tenantId, projectId: f.projectId, name: '测试中', stage: 'active', color: 'teal', position: 1, handlerRole: 'tester' },
      { tenantId: f.tenantId, projectId: f.projectId, name: '测试服部署', stage: 'active', color: 'blue', position: 2, handlerRole: 'assignee' },
    ]).returning();
    await runtime.db.update(issues).set({
      status: 'active', statusId: testing!.id, assigneeId: f.manager.personId, assignmentStatus: 'accepted', testerId: f.recipient.personId, rowVersion: 3,
    }).where(and(eq(issues.tenantId, f.tenantId), eq(issues.id, f.issueId)));
    const delivery = await createDelivery(f, { action: 'pass_handoff', objectVersion: 3, status: 'accepted' });

    const eventId = randomUUID();
    const request = callbackRequest(eventId, f.recipientOpenId, { action: 'pass_handoff', idempotencyKey: delivery.id, objectId: f.issueId, version: 3 });
    expect((await integrations.handleFeishuCallback(request.body, request.headers)).toast).toMatchObject({ type: 'success', content: '已收到，正在推进到下一步。' });
    await runModuleJobForTest(runtime, 'feishu-callback', { eventId }, () => integrations.processFeishuCallback());
    await runModuleJobForTest(runtime, 'feishu-callback', { eventId }, () => integrations.processFeishuCallback());

    const [issue] = await runtime.db.select({ statusId: issues.statusId, rowVersion: issues.rowVersion, handlerId: issues.handlerId }).from(issues)
      .where(and(eq(issues.tenantId, f.tenantId), eq(issues.id, f.issueId)));
    expect(issue).toEqual({ statusId: staging!.id, rowVersion: 4, handlerId: f.manager.personId });
    expect(await runtime.db.select({ actorId: issueStatusChanges.actorId, via: issueStatusChanges.via }).from(issueStatusChanges)
      .where(and(eq(issueStatusChanges.tenantId, f.tenantId), eq(issueStatusChanges.issueId, f.issueId)))).toEqual([{ actorId: f.recipient.personId, via: 'webhook' }]);
    expect(await runtime.db.select({ status: feishuCallbackEvents.status }).from(feishuCallbackEvents)
      .where(and(eq(feishuCallbackEvents.tenantId, f.tenantId), eq(feishuCallbackEvents.eventId, eventId)))).toEqual([{ status: 'accepted' }]);

    const again = callbackRequest(randomUUID(), f.recipientOpenId, { action: 'pass_handoff', idempotencyKey: delivery.id, objectId: f.issueId, version: 3 });
    expect((await integrations.handleFeishuCallback(again.body, again.headers)).toast)
      .toEqual({ type: 'warning', content: '工作项已有新的变化，卡片已过期，请打开详情处理' });
  });

  it('records signed encrypted read evidence without Work, binds only the frozen recipient, and preserves app inbox state', async () => {
    const f = await fixture();
    const feishuWithoutWork = new IntegrationService(runtime, undefined);
    const delivery = await createDelivery(f, { status: 'accepted' });
    const messageId = `om_${randomUUID().replaceAll('-', '')}`;
    const firstReadAt = '1700000000000';
    const earlierReadAt = '1690000000000';
    const beforeOutcome = readReceiptRequest({
      eventId: randomUUID(),
      messageIds: [messageId],
      openId: f.recipientOpenId,
      readAt: firstReadAt,
    });
    await feishuWithoutWork.handleFeishuCallback(beforeOutcome.body, beforeOutcome.headers);
    expect(await runtime.db.select({ operationId: externalOperationReceipts.operationId }).from(externalOperationReceipts)
      .where(and(eq(externalOperationReceipts.tenantId, f.tenantId), eq(externalOperationReceipts.messageId, messageId)))).toEqual([{ operationId: null }]);

    const operation = await dispatchAcceptedExternalMessage(f, { messageId });
    expect(await runtime.db.select({
      operationId: externalOperationReceipts.operationId,
      readerOpenId: externalOperationReceipts.readerOpenId,
    }).from(externalOperationReceipts).where(and(
      eq(externalOperationReceipts.tenantId, f.tenantId),
      eq(externalOperationReceipts.messageId, messageId),
    ))).toEqual([{ operationId: operation.id, readerOpenId: f.recipientOpenId }]);

    await feishuWithoutWork.handleFeishuCallback(beforeOutcome.body, beforeOutcome.headers);
    await runtime.db.update(people).set({ active: false }).where(and(
      eq(people.tenantId, f.tenantId),
      eq(people.id, f.recipient.personId),
    ));
    const earlierEventId = randomUUID();
    const earlier = readReceiptRequest({
      eventId: earlierEventId,
      messageIds: [messageId],
      openId: f.recipientOpenId,
      readAt: earlierReadAt,
    });
    await feishuWithoutWork.handleFeishuCallback(earlier.body, earlier.headers);
    const wrongRecipient = readReceiptRequest({
      eventId: randomUUID(),
      messageIds: [messageId],
      openId: f.outsiderOpenId,
      readAt: earlierReadAt,
    });
    await feishuWithoutWork.handleFeishuCallback(wrongRecipient.body, wrongRecipient.headers);
    const wrongTenant = readReceiptRequest({
      eventId: randomUUID(),
      messageIds: [messageId],
      openId: f.recipientOpenId,
      readAt: earlierReadAt,
      headerTenantKey: `other_${tenantKey}`,
    });
    await expect(feishuWithoutWork.handleFeishuCallback(wrongTenant.body, wrongTenant.headers)).rejects.toMatchObject({ code: 'FEISHU_CALLBACK_REJECTED' });
    const conflictingDuplicate = readReceiptRequest({
      eventId: earlierEventId,
      messageIds: [messageId],
      openId: f.recipientOpenId,
      readAt: firstReadAt,
    });
    await expect(feishuWithoutWork.handleFeishuCallback(conflictingDuplicate.body, conflictingDuplicate.headers)).rejects.toMatchObject({ code: 'FEISHU_RECEIPT_CONFLICT' });

    const [retained] = await runtime.db.select({
      externalReadAt: externalOperations.externalReadAt,
      status: externalOperations.status,
    }).from(externalOperations).where(eq(externalOperations.id, operation.id));
    expect(retained!.status).toBe('accepted');
    expect(Date.parse(retained!.externalReadAt!)).toBe(Number(earlierReadAt));
    expect(await runtime.db.select({ operationId: externalOperationReceipts.operationId }).from(externalOperationReceipts).where(and(
      eq(externalOperationReceipts.tenantId, f.tenantId),
      eq(externalOperationReceipts.messageId, messageId),
      eq(externalOperationReceipts.readerOpenId, f.outsiderOpenId),
    ))).toEqual([{ operationId: null }]);
    expect(await runtime.db.select({ readAt: notifications.readAt }).from(notifications).where(and(
      eq(notifications.tenantId, f.tenantId),
      eq(notifications.eventKey, delivery.eventKey),
    ))).toEqual([{ readAt: null }]);
  });

  it('reconciles only the frozen message namespace after Feishu closes and repairs stored owner projection without resending', async () => {
    const f = await fixture();
    const knownMessageId = `om_${randomUUID().replaceAll('-', '')}`;
    const known = await dispatchAcceptedExternalMessage(f, { messageId: knownMessageId });
    const deletedMessageId = `om_${randomUUID().replaceAll('-', '')}`;
    const deleted = await dispatchAcceptedExternalMessage(f, { messageId: deletedMessageId });
    const unavailableMessageId = `om_${randomUUID().replaceAll('-', '')}`;
    const unavailable = await dispatchAcceptedExternalMessage(f, { messageId: unavailableMessageId });
    const mismatchedNamespace = await dispatchAcceptedExternalMessage(f, {
      appId: 'cli_other_namespace',
      messageId: `om_${randomUUID().replaceAll('-', '')}`,
    });
    const missingReference = (await authorizeExternalMessage(f, {})).operation;
    const rejectedAuthorization = await authorizeExternalMessage(f, {});
    const pendingProjection = await dispatchExternalOperation(
      runtime,
      rejectedAuthorization,
      async () => ({ status: 'rejected', reason: 'provider_rejected' }),
      async () => { throw new Error('owner projection unavailable'); },
    );
    expect(pendingProjection).toMatchObject({
      status: 'rejected',
      projectedAt: null,
      projectionError: 'OWNER_PROJECTION_FAILED',
    });
    const protocol = await FeishuProtocolServer.start();
    try {
      protocol.plan('GET', `/open-apis/im/v1/messages/${knownMessageId}`, {
        body: {
          code: 0,
          data: {
            items: [{
              message_id: knownMessageId,
              deleted: false,
              sender: { id: appId, id_type: 'app_id', sender_type: 'app', tenant_key: tenantKey },
            }],
          },
        },
      });
      protocol.plan('GET', `/open-apis/im/v1/messages/${deletedMessageId}`, {
        body: {
          code: 0,
          data: {
            items: [{
              message_id: deletedMessageId,
              deleted: true,
              sender: { id: appId, id_type: 'app_id', sender_type: 'app', tenant_key: tenantKey },
            }],
          },
        },
      });
      protocol.plan('GET', `/open-apis/im/v1/messages/${unavailableMessageId}`, { disconnect: true });
      const control = new ExternalOperationControlService(runtime, protocol.fetcher);
      const projectedOperationIds: string[] = [];
      control.setOutcomeProjector('notification_delivery', async (_tx, operation) => {
        projectedOperationIds.push(operation.id);
      });
      expect(() => control.setOutcomeProjector('notification_delivery', async () => undefined)).toThrow('already registered');
      const repairedProjection = await control.reconcile(f.manager, pendingProjection.id);
      expect(repairedProjection).toMatchObject({
        status: 'blocked',
        reason: 'missing_external_reference',
        operation: {
          id: pendingProjection.id,
          status: 'rejected',
          externalId: null,
          projectionPending: false,
          projectionError: null,
          projectedAt: expect.any(String),
        },
      });
      expect(projectedOperationIds).toEqual([pendingProjection.id]);
      expect(protocol.requests).toEqual([]);
      expect(await runtime.db.select({
        actorId: auditEvents.actorId,
        entityId: auditEvents.entityId,
        action: auditEvents.action,
        details: auditEvents.details,
      }).from(auditEvents).where(and(
        eq(auditEvents.tenantId, f.tenantId),
        eq(auditEvents.entityId, pendingProjection.id),
        eq(auditEvents.action, 'external.operation.reconcile'),
      ))).toEqual([{
        actorId: f.manager.personId,
        entityId: pendingProjection.id,
        action: 'external.operation.reconcile',
        details: {
          sourceActorId: f.manager.personId,
          providerAppId: appId,
          providerTenantKey: tenantKey,
          status: 'blocked',
          reason: 'missing_external_reference',
        },
      }]);


      const verified = await control.reconcile(f.manager, known.id);
      const deletedResult = await control.reconcile(f.manager, deleted.id);
      const unavailableResult = await control.reconcile(f.manager, unavailable.id);
      const namespaceBlocked = await control.reconcile(f.manager, mismatchedNamespace.id);
      const referenceBlocked = await control.reconcile(f.manager, missingReference.id);

      expect(verified).toMatchObject({
        status: 'verified',
        reason: 'provider_message_verified',
        operation: { id: known.id, status: 'accepted', verificationStatus: 'verified' },
      });
      expect(deletedResult).toMatchObject({
        status: 'verified',
        reason: 'provider_message_deleted',
        operation: { id: deleted.id, status: 'accepted', verificationStatus: 'deleted' },
      });
      expect(unavailableResult).toMatchObject({
        status: 'unavailable',
        reason: 'message_lookup_unavailable',
        operation: { id: unavailable.id, status: 'accepted', externalId: unavailableMessageId, verificationStatus: 'unavailable' },
      });
      expect(namespaceBlocked).toMatchObject({
        status: 'blocked',
        reason: 'original_credential_namespace_unavailable',
        operation: { id: mismatchedNamespace.id, status: 'accepted', verificationStatus: null },
      });
      expect(referenceBlocked).toMatchObject({
        status: 'blocked',
        reason: 'missing_external_reference',
        operation: { id: missingReference.id, status: 'unknown_external', verificationStatus: null },
      });
      expect(protocol.requests.map(request => `${request.method} ${request.path}${new URL(request.url, protocol.baseUrl).search}`)).toEqual([
        'POST /open-apis/auth/v3/tenant_access_token/internal',
        `GET /open-apis/im/v1/messages/${knownMessageId}?user_id_type=open_id&card_msg_content_type=user_card_content`,
        'POST /open-apis/auth/v3/tenant_access_token/internal',
        `GET /open-apis/im/v1/messages/${deletedMessageId}?user_id_type=open_id&card_msg_content_type=user_card_content`,
        'POST /open-apis/auth/v3/tenant_access_token/internal',
        `GET /open-apis/im/v1/messages/${unavailableMessageId}?user_id_type=open_id&card_msg_content_type=user_card_content`,
      ]);
    } finally {
      await protocol.close();
    }
  });

  it('retains accepted media when its only bound message was definitively rejected', async () => {
    const f = await fixture();
    const sourceId = randomUUID();
    const attachmentId = randomUUID();
    const mediaKey = `img_${randomUUID().replaceAll('-', '')}`;
    const mediaIdempotencyKey = randomUUID();
    const mediaAuthorization = await tenantTransaction(
      runtime,
      f.manager,
      'notifications',
      'notifications.test-external-evidence',
      tx => authorizeExternalOperation(runtime, tx, {
        action: 'feishu.image.create',
        source: { kind: 'notification_delivery', id: sourceId },
        provider: { appId, tenantKey },
        request: {
          attachmentId,
          sha256: 'a'.repeat(64),
          byteSize: 1,
          filename: 'retained-image.png',
          mimeType: 'image/png',
        },
        idempotencyKey: mediaIdempotencyKey,
      }),
      { participants: ['feishu'] },
    );
    const uploaded = await dispatchExternalOperation(
      runtime,
      mediaAuthorization,
      async () => ({ status: 'accepted', externalId: mediaKey }),
    );
    const messageIdempotencyKey = randomUUID();
    const messageAuthorization = await tenantTransaction(
      runtime,
      f.manager,
      'notifications',
      'notifications.test-external-evidence',
      tx => authorizeExternalOperation(runtime, tx, {
        action: 'feishu.message.create',
        source: { kind: 'notification_delivery', id: sourceId },
        provider: { appId, tenantKey },
        request: {
          receiveIdType: 'open_id',
          receiveId: f.recipientOpenId,
          msgType: 'image',
          content: { image_key: mediaKey },
          uuid: messageIdempotencyKey,
        },
        idempotencyKey: messageIdempotencyKey,
        parentOperationId: uploaded.id,
      }),
      { participants: ['feishu'] },
    );
    const rejected = await dispatchExternalOperation(
      runtime,
      messageAuthorization,
      async () => ({ status: 'rejected', reason: 'provider_rejected' }),
    );
    expect(rejected.status).toBe('rejected');

    const overview = await new ExternalOperationControlService(runtime).overview(f.manager);

    expect(overview.retention).toMatchObject({
      retainedMediaCount: 1,
      blockingReasons: expect.arrayContaining(['retained_media_without_message']),
    });
    expect(overview.operations.find(operation => operation.id === uploaded.id)?.blockers)
      .toContain('retained_media_without_message');
  });

  it('reports legacy self-message and retained assignment-card evidence without fabricating operations', async () => {
    const f = await fixture();
    await createDelivery(f, { action: 'respond_assignment', status: 'accepted' });
    await createDelivery(f, { status: 'unknown_external' });
    await runtime.db.insert(auditEvents).values({
      id: randomUUID(),
      tenantId: f.tenantId,
      actorId: f.manager.personId,
      entityId: f.manager.personId,
      action: 'feishu.capability.self_message',
      details: { result: { status: 'unknown' } },
    });

    const overview = await new ExternalOperationControlService(runtime).overview(f.manager);

    expect(overview.retention).toMatchObject({
      legacyUnknownDeliveryCount: 1,
      legacyUnknownSelfMessageCount: 1,
      retainedCallbackCount: 1,
      blockingReasons: expect.arrayContaining([
        'legacy_unknown_delivery_without_proven_operation',
        'legacy_unknown_self_message_without_proven_operation',
        'retained_assignment_card_mapping',
      ]),
    });
    expect(overview.operations).toEqual([]);
  });


  it('keeps an unknown external delivery visible without requeueing or resending it', async () => {
    const f = await fixture();
    const delivery = await createDelivery(f, {
      attemptCount: 1,
      error: '连接在平台响应前中断，结果未知。',
      status: 'unknown_external',
    });

    await runModuleJobForTest(runtime, 'notification', { deliveryId: delivery.id }, () => notificationsService.processNotification());
    await runModuleJobForTest(runtime, 'notification', { deliveryId: delivery.id }, () => notificationsService.processNotification());

    const [stored] = await runtime.db.select({
      attemptCount: notificationDeliveries.attemptCount,
      error: notificationDeliveries.error,
      status: notificationDeliveries.status,
    }).from(notificationDeliveries).where(and(
      eq(notificationDeliveries.tenantId, f.tenantId),
      eq(notificationDeliveries.id, delivery.id),
    ));
    expect(stored).toEqual({
      attemptCount: 1,
      error: '连接在平台响应前中断，结果未知。',
      status: 'unknown_external',
    });
    const inbox = await notificationsService.listNotifications(f.recipient);
    expect(inbox).toMatchObject([{ id: expect.any(String), deliveries: [{ status: 'unknown_external' }] }]);
  });

  it('cancels a queued notification when its original initiator no longer has current project access', async () => {
    const f = await fixture();
    const delivery = await createDelivery(f, { status: 'queued' });
    await runtime.db.delete(roleGrants).where(and(
      eq(roleGrants.tenantId, f.tenantId),
      eq(roleGrants.personId, f.manager.personId),
    ));

    await runModuleJobForTest(runtime, 'notification', { deliveryId: delivery.id }, () => notificationsService.processNotification());

    expect(await runtime.db.select({ status: notificationDeliveries.status }).from(notificationDeliveries).where(and(
      eq(notificationDeliveries.tenantId, f.tenantId),
      eq(notificationDeliveries.id, delivery.id),
    ))).toEqual([{ status: 'cancelled' }]);
  });
});
