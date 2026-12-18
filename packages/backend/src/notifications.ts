import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Readable } from 'node:stream';
import * as lark from '@larksuiteoapi/node-sdk';
import { and, desc, eq, ilike, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import {
  externalOperationRequests,
  manualNotificationPreviewInputSchema,
  notificationPreviewConfirmInputSchema,
  notificationPageQuerySchema,
  notificationSourceSchema,
  resourceRefSchema,
  sameResource,
  type Actor,
  type ManualNotificationPreviewInput,
  type NotificationDeliveryView,
  type NotificationPageQuery,
  type NotificationPageView,
  type NotificationPreviewView,
  type NotificationSource,
  type NotificationView,
} from '@yfp/contracts';
import type { Runtime } from '@yfp/database';
import {
  externalIdentities,
  externalOperations,
  feishuCallbackEvents,
  notificationDeliveries,
  notificationPreviews,
  notificationTargetRates,
  notifications,
  people,
  tenants,
} from '@yfp/database';
import { DomainError } from './errors.js';
import { NotificationPreferenceService } from './notification-preferences.js';
import {
  authorizeExternalOperation,
  dispatchExternalOperation,
  type AuthorizedExternalOperation,
  type ExternalAuthorization,
  type ExternalOperationProjection,
  type ExternalOutcome,
} from './external-operations.js';
import { enqueueNotification, type NotificationEventInput } from './notification-events.js';
import { captureModuleInvocationSource, tenantTransaction, type ModuleTransaction, withTenantInvocation } from './tenant-transaction.js';
import {
  deferModuleJob,
  enqueueModuleJob,
  moduleJobOutcomeTransaction,
  quarantineModuleJob,
  requireModuleJob,
  type ModuleJobExecution,
} from './module-jobs.js';
import { cardDoneText, cardElementIds, cardInState, notificationCard, openButton, type CardState } from './notification-card.js';
import { notificationSourceParticipants } from './notification-source-owners.js';
import type {
  NotificationDispatchAccess,
  NotificationSourceOwner,
  NotificationTarget,
} from './notification-source-owners.js';

type Transaction = ModuleTransaction;
type NotificationConfig = { appId: string; appSecret: string; appOrigin: string; tenantKey: string };
type DeliveryRecord = typeof notificationDeliveries.$inferSelect;
type PreviewRecord = typeof notificationPreviews.$inferSelect;
type JobRecord = { id: string; tenantId: string; payload: Record<string, unknown> };
type CardContext = { kind: string | null; initiatorName: string | null };

export type NotificationServiceOptions = { httpInstance?: lark.HttpInstance };
type ForwardableAttachmentMetadata = {
  byteSize: number;
  filename: string;
  id: string;
  mimeType: string;
  objectKey: string;
  resource: NotificationSource['resource'];
  sha256: string;
  threadId: string;
};
export type AttachmentForwarder = {
  authorizeForwardableAttachment(actor: Actor, resource: NotificationSource['resource'], attachmentId: string, tx: ModuleTransaction): Promise<ForwardableAttachmentMetadata>;
  forwardableAttachment(actor: Actor, resource: NotificationSource['resource'], attachmentId: string): Promise<{ body: Readable; filename: string; mimeType: string; resource: NotificationSource['resource']; threadId: string }>;
  openForwardableAttachment(metadata: ForwardableAttachmentMetadata): Promise<{ body: Readable; filename: string; mimeType: string; resource: NotificationSource['resource']; threadId: string }>;
};
type FeishuMediaResponse = { code?: number; data?: { file_key?: string; image_key?: string; message_id?: string } };
type DispatchRequest =
  | { kind: 'media' }
  | { kind: 'message'; media?: { action: 'image' | 'file'; externalId: string; parentOperationId: string } };
type DispatchGate = {
  access: NotificationDispatchAccess | null;
  attachment: ForwardableAttachmentMetadata | null;
  authorization: ExternalAuthorization | null;
  delayedUntil: Date | null;
};

/** How long a card waits for its clicked action to finish before it is left as it is. */
const cardUpdateWaitMs = 15 * 60_000;
const privateTargetIntervalMs = 200;
const groupTargetIntervalMs = 200;

function createNotificationHttpInstance(): lark.HttpInstance {
  const instance = lark.defaultHttpInstance.create({ maxRedirects: 0, timeout: 30_000 });
  instance.interceptors.response.use(
    response => '$return_headers' in response.config && response.config.$return_headers ? { data: response.data, headers: response.headers } : response.data,
    error => { throw Object.assign(new Error('Feishu transport request failed'), { response: providerErrorResponse(error) }); },
  );
  return instance as unknown as lark.HttpInstance;
}

export class NotificationService {
  readonly preferences: NotificationPreferenceService;
  private attachmentForwarder: AttachmentForwarder | null = null;
  private client: { appId: string; appSecret: string; instance: lark.Client } | null = null;
  private readonly httpInstance?: lark.HttpInstance;
  private readonly sourceOwners = new Map<string, NotificationSourceOwner>();
  private sourceOwnersSealed = false;

  constructor(private readonly runtime: Runtime, options: NotificationServiceOptions = {}) {
    this.preferences = new NotificationPreferenceService(runtime);
    this.httpInstance = options.httpInstance;
  }

  registerSourceOwner(owner: NotificationSourceOwner): void {
    if (this.sourceOwnersSealed || !owner.owner || this.sourceOwners.has(owner.owner)) throw new Error('Invalid or duplicate notification source owner');
    this.sourceOwners.set(owner.owner, owner);
  }

  sealSourceOwners(): void { this.sourceOwnersSealed = true; }

  setAttachmentForwarder(attachmentForwarder: AttachmentForwarder): void { this.attachmentForwarder = attachmentForwarder; }

  async enqueueEvent(tx: Transaction, input: NotificationEventInput): Promise<void> {
    await enqueueNotification(this.runtime, tx, input, this.sourceOwner(input.source));
  }

  withCommand<T>(actor: Actor, action: string, command: () => Promise<T>): Promise<T> {
    return withTenantInvocation(this.runtime, actor, 'notifications', action, command);
  }

  async listNotifications(actor: Actor): Promise<NotificationView[]> {
    await this.requireActivePerson(actor);
    const rows = await this.runtime.db.select({ notification: notifications, delivery: notificationDeliveries }).from(notifications)
      .leftJoin(notificationDeliveries, and(eq(notificationDeliveries.notificationId, notifications.id), eq(notificationDeliveries.targetPersonId, actor.personId)))
      .where(and(eq(notifications.tenantId, actor.tenantId), eq(notifications.personId, actor.personId)))
      .orderBy(desc(notifications.createdAt));
    const views = new Map<string, NotificationView>();
    for (const row of rows) {
      let source: NotificationSource;
      let access: { objectPath: string };
      try {
        source = this.parseSource(row.notification.source);
        access = await this.sourceOwner(source).qualifyRead(actor, source);
      } catch {
        continue;
      }
      const delivery: NotificationDeliveryView | null = row.delivery ? {
        error: row.delivery.error,
        deliveryPart: row.delivery.deliveryPart === 'message' ? 'message' : 'attachment',
        status: row.delivery.status,
        targetType: row.delivery.targetType,
        updatedAt: row.delivery.updatedAt,
      } : null;
      const existing = views.get(row.notification.id);
      if (existing) {
        if (delivery) existing.deliveries.push(delivery);
        continue;
      }
      views.set(row.notification.id, {
        id: row.notification.id,
        source,
        kind: row.notification.kind,
        message: row.notification.message,
        objectPath: access.objectPath,
        readAt: row.notification.readAt,
        createdAt: row.notification.createdAt,
        deliveries: delivery ? [delivery] : [],
      });
    }
    return [...views.values()];
  }

  /**
   * One page of the inbox, newest first, continuing after `beforeAt`/`beforeId`. Notifications whose source the person
   * can no longer read are skipped, so a page may hold fewer than `limit`; the cursor follows the last row scanned, not
   * the last one shown, and a page stops after a bounded scan so an inbox of mostly unreadable rows still answers fast.
   * `unreadCount` counts readable unread notifications (scanning at most the newest 1000 unread).
   */
  async pageNotifications(actor: Actor, input: NotificationPageQuery): Promise<NotificationPageView> {
    const query = notificationPageQuerySchema.parse(input);
    await this.requireActivePerson(actor);
    const db = this.runtime.db;
    const mine = and(eq(notifications.tenantId, actor.tenantId), eq(notifications.personId, actor.personId));
    const unreadOnly = query.unread !== undefined;
    const pattern = query.q ? `%${query.q.replace(/[\\%_]/g, '\\$&')}%` : null;
    const filters = and(mine, unreadOnly ? isNull(notifications.readAt) : undefined, pattern ? ilike(notifications.message, pattern) : undefined);
    const qualify = async (raw: unknown): Promise<{ source: NotificationSource; objectPath: string } | null> => {
      try {
        const source = this.parseSource(raw);
        return { source, objectPath: (await this.sourceOwner(source).qualifyRead(actor, source)).objectPath };
      } catch {
        return null;
      }
    };

    const picked: { row: typeof notifications.$inferSelect; source: NotificationSource; objectPath: string }[] = [];
    let cursor = query.beforeAt && query.beforeId ? { beforeAt: query.beforeAt, beforeId: query.beforeId } : null;
    let exhausted = false;
    const batchSize = Math.min(200, query.limit * 2);
    for (let batch = 0; batch < 5 && picked.length < query.limit && !exhausted; batch += 1) {
      const rows = await db.select().from(notifications).where(and(filters, cursor
        ? or(lt(notifications.createdAt, cursor.beforeAt), and(eq(notifications.createdAt, cursor.beforeAt), lt(notifications.id, cursor.beforeId)))
        : undefined)).orderBy(desc(notifications.createdAt), desc(notifications.id)).limit(batchSize);
      if (rows.length < batchSize) exhausted = true;
      for (const row of rows) {
        cursor = { beforeAt: row.createdAt, beforeId: row.id };
        const access = await qualify(row.source);
        if (access) picked.push({ row, ...access });
        if (picked.length === query.limit) {
          // Rows after this one in the batch were not shown; the next page starts right after it.
          if (row !== rows.at(-1)) exhausted = false;
          break;
        }
      }
    }

    const deliveries = picked.length === 0 ? [] : await db.select().from(notificationDeliveries).where(and(
      inArray(notificationDeliveries.notificationId, picked.map(entry => entry.row.id)),
      eq(notificationDeliveries.targetPersonId, actor.personId),
    ));
    const byNotification = new Map<string, NotificationDeliveryView[]>();
    for (const delivery of deliveries) {
      if (!delivery.notificationId) continue;
      const list = byNotification.get(delivery.notificationId) ?? [];
      list.push({
        error: delivery.error,
        deliveryPart: delivery.deliveryPart === 'message' ? 'message' : 'attachment',
        status: delivery.status,
        targetType: delivery.targetType,
        updatedAt: delivery.updatedAt,
      });
      byNotification.set(delivery.notificationId, list);
    }

    const unreadRows = await db.select({ source: notifications.source }).from(notifications)
      .where(and(mine, isNull(notifications.readAt))).orderBy(desc(notifications.createdAt)).limit(1000);
    let unreadCount = 0;
    for (const row of unreadRows) if (await qualify(row.source)) unreadCount += 1;

    return {
      items: picked.map(({ row, source, objectPath }) => ({
        id: row.id, source, kind: row.kind, message: row.message, objectPath,
        readAt: row.readAt, createdAt: row.createdAt, deliveries: byNotification.get(row.id) ?? [],
      })),
      nextCursor: exhausted ? null : cursor,
      unreadCount,
    };
  }

  async markRead(actor: Actor, notificationId: string): Promise<void> {
    const [hint] = await this.runtime.db.select({ source: notifications.source }).from(notifications).where(and(
      eq(notifications.id, notificationId), eq(notifications.tenantId, actor.tenantId), eq(notifications.personId, actor.personId),
    ));
    if (!hint) throw notificationNotFound();
    const source = this.parseSource(hint.source);
    const owner = this.sourceOwner(source);
    const participants = await notificationSourceParticipants(owner, actor.tenantId, source.resource);
    await tenantTransaction(this.runtime, actor, 'notifications', 'notification.mark-read', async tx => {
      await this.requireActivePerson(actor, tx);
      const [notification] = await tx.select().from(notifications).where(and(
        eq(notifications.id, notificationId), eq(notifications.tenantId, actor.tenantId), eq(notifications.personId, actor.personId),
      )).for('share');
      if (!notification) throw notificationNotFound();
      const currentSource = this.parseSource(notification.source);
      await this.sourceOwner(currentSource).qualifyRead(actor, currentSource, tx);
      await tx.update(notifications).set({ readAt: sql`coalesce(${notifications.readAt}, now())` }).where(and(
        eq(notifications.id, notificationId), eq(notifications.tenantId, actor.tenantId), eq(notifications.personId, actor.personId),
      ));
    });
  }

  async createPreview(actor: Actor, input: ManualNotificationPreviewInput): Promise<NotificationPreviewView> {
    const parsed = manualNotificationPreviewInputSchema.parse(input);
    const config = this.requireConfig();
    const owner = this.sourceOwnerForResource(parsed.resource);
    if (!owner.qualifyPreview) throw new DomainError(403, 'NOTIFICATION_SOURCE_FORBIDDEN', '当前资源不支持手动通知预览。');
    const participants = await notificationSourceParticipants(owner, actor.tenantId, parsed.resource);
    if (parsed.attachmentIds.length > 0 && parsed.bindingIds.length > 0) {
      throw new DomainError(409, 'ATTACHMENT_GROUP_FORWARDING_FORBIDDEN', '显式附件只能发送给选定的私聊人员。');
    }
    return withTenantInvocation(this.runtime, actor, 'feishu', 'notification.create-preview', async () => {
      const prepared = await tenantTransaction(this.runtime, actor, 'feishu', 'notification.create-preview.prepare', tx => owner.qualifyPreview!(actor, parsed.resource, {
        action: parsed.action,
        bindingIds: [...new Set(parsed.bindingIds)],
        personIds: [...new Set(parsed.personIds)],
        providerAppId: config.appId,
      }, tx));
      const attachments = await this.resolveForwardableAttachments(actor, prepared.source.resource, parsed.attachmentIds);
      return tenantTransaction(this.runtime, actor, 'feishu', 'notification.create-preview', async tx => {
        await this.assertConfiguredTenant(actor.tenantId, config, tx);
        const current = await owner.qualifyPreview!(actor, parsed.resource, {
          action: parsed.action, bindingIds: [...new Set(parsed.bindingIds)], personIds: [...new Set(parsed.personIds)], providerAppId: config.appId,
        }, tx);
        if (!sameSource(prepared.source, current.source)) throw previewStale();
        await this.assertExternalPeople(actor.tenantId, current.persons.map(person => person.id), config, tx);
        const invocation = captureModuleInvocationSource(this.runtime, tx, 'feishu');
        const moduleEpochs = Object.fromEntries(invocation.usedModuleIds.map(moduleId => [moduleId, invocation.bindings.get(moduleId)!.epoch]));
        const [preview] = await tx.insert(notificationPreviews).values({
          id: randomUUID(), tenantId: actor.tenantId, createdBy: actor.personId, source: current.source,
          moduleEpochs,
          action: parsed.action ?? null, content: parsed.content, contentHash: hash(parsed.content), confirmationHash: hash(randomBytes(32).toString('hex')),
          attachmentIds: parsed.attachmentIds, attachmentNames: attachments.map(attachment => attachment.filename),
          personIds: current.persons.map(person => person.id), bindingIds: current.bindings.map(binding => binding.id),
          expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(), status: 'ready',
        }).returning();
        if (!preview) throw new DomainError(500, 'NOTIFICATION_PREVIEW_WRITE_FAILED', '通知预览未能保存。');
        return this.previewView(preview, current, config.appOrigin);
      });
    });
  }

  async confirmPreview(actor: Actor, previewId: string, confirmationHash: string): Promise<NotificationPreviewView> {
    const input = notificationPreviewConfirmInputSchema.parse({ confirmationHash });
    const config = this.requireConfig();
    const [hint] = await this.runtime.db.select().from(notificationPreviews).where(and(
      eq(notificationPreviews.id, previewId), eq(notificationPreviews.tenantId, actor.tenantId), eq(notificationPreviews.createdBy, actor.personId),
    ));
    if (!hint) throw new DomainError(404, 'NOTIFICATION_PREVIEW_NOT_FOUND', '通知预览不存在或不属于当前操作者。');
    const source = this.parseSource(hint.source);
    const owner = this.sourceOwner(source);
    if (!owner.qualifyPreview) throw new DomainError(403, 'NOTIFICATION_SOURCE_FORBIDDEN', '当前资源不支持手动通知预览。');
    const participants = await notificationSourceParticipants(owner, actor.tenantId, source.resource);
    if (hint.moduleEpochs === null) throw previewStale();
    return withTenantInvocation(this.runtime, actor, 'feishu', 'notification.confirm-preview', async () => {
      const prepared = await tenantTransaction(this.runtime, actor, 'feishu', 'notification.confirm-preview.prepare', async tx => {
        const [preview] = await tx.select().from(notificationPreviews).where(and(eq(notificationPreviews.id, previewId), eq(notificationPreviews.tenantId, actor.tenantId))).for('share');
        if (!preview || preview.createdBy !== actor.personId) throw new DomainError(404, 'NOTIFICATION_PREVIEW_NOT_FOUND', '通知预览不存在或不属于当前操作者。');
        const current = await owner.qualifyPreview!(actor, this.parseSource(preview.source).resource, {
          action: preview.action, bindingIds: preview.bindingIds, personIds: preview.personIds, providerAppId: config.appId,
        }, tx);
        return { preview, current };
      });
      const attachments = prepared.preview.status === 'ready' && sameSource(this.parseSource(prepared.preview.source), prepared.current.source)
        ? await this.resolveForwardableAttachments(actor, prepared.current.source.resource, prepared.preview.attachmentIds) : [];
      const outcome = await tenantTransaction<NotificationPreviewView | DomainError>(this.runtime, actor, 'feishu', 'notification.confirm-preview', async tx => {
        await this.assertConfiguredTenant(actor.tenantId, config, tx);
        const [preview] = await tx.select().from(notificationPreviews).where(and(eq(notificationPreviews.id, previewId), eq(notificationPreviews.tenantId, actor.tenantId))).for('update');
        if (!preview || preview.createdBy !== actor.personId) throw new DomainError(404, 'NOTIFICATION_PREVIEW_NOT_FOUND', '通知预览不存在或不属于当前操作者。');
        const current = await owner.qualifyPreview!(actor, this.parseSource(preview.source).resource, {
          action: preview.action, bindingIds: preview.bindingIds, personIds: preview.personIds, providerAppId: config.appId,
        }, tx);
        if (!sameSource(this.parseSource(preview.source), current.source)) {
          await tx.update(notificationPreviews).set({ status: 'cancelled' }).where(eq(notificationPreviews.id, preview.id));
          return previewStale();
        }
        if (preview.status === 'confirmed') return this.previewView(preview, current, config.appOrigin);
        if (preview.status !== 'ready') throw new DomainError(409, 'NOTIFICATION_PREVIEW_UNAVAILABLE', '此通知预览当前不能确认。');
        if (Date.parse(preview.expiresAt) <= Date.now()) {
          await tx.update(notificationPreviews).set({ status: 'expired' }).where(eq(notificationPreviews.id, preview.id));
          return new DomainError(409, 'NOTIFICATION_PREVIEW_EXPIRED', '通知预览已过期；请重新预览。');
        }
        if (!sameSecret(preview.confirmationHash, input.confirmationHash)) throw new DomainError(409, 'NOTIFICATION_CONFIRMATION_MISMATCH', '通知预览已变化；请重新确认。');
        await this.assertExternalPeople(actor.tenantId, current.persons.map(person => person.id), config, tx);
        if (preview.attachmentIds.length > 0 && current.bindings.length > 0) {
          await tx.update(notificationPreviews).set({ status: 'cancelled' }).where(eq(notificationPreviews.id, preview.id));
          return new DomainError(409, 'ATTACHMENT_GROUP_FORWARDING_FORBIDDEN', '附件不能发送到项目群。');
        }
        if (!sameList(preview.attachmentNames, attachments.map(attachment => attachment.filename))) {
          await tx.update(notificationPreviews).set({ status: 'cancelled' }).where(eq(notificationPreviews.id, preview.id));
          return previewStale();
        }
        const eventKey = `manual:${preview.id}`;
        const targetUrl = new URL(current.objectPath, config.appOrigin).toString();
        for (const person of current.persons) {
          const [notification] = await tx.insert(notifications).values({
            id: randomUUID(), tenantId: actor.tenantId, personId: person.id, source: current.source, eventKey,
            kind: 'manual_reminder', message: preview.content,
          }).onConflictDoNothing().returning({ id: notifications.id });
          if (!notification) continue;
          const [delivery] = await tx.insert(notificationDeliveries).values({
            id: randomUUID(), tenantId: actor.tenantId, notificationId: notification.id, source: current.source, eventKey,
            initiatedBy: actor.personId, targetType: 'person', targetKey: person.id, targetPersonId: person.id,
            content: `${preview.content}\n\n打开：${targetUrl}`, contentHash: hash(`${preview.content}\n\n打开：${targetUrl}`), action: preview.action,
            sendUuid: randomUUID(), status: 'queued',
          }).onConflictDoNothing().returning({ id: notificationDeliveries.id });
          if (delivery) await this.enqueueDeliveryJob(tx, actor.tenantId, delivery.id, eventKey, owner.owner, participants, preview.attachmentIds.length > 0);
          for (const attachment of attachments) {
            const content = `附件：${attachment.filename}`;
            const [attachmentDelivery] = await tx.insert(notificationDeliveries).values({
              id: randomUUID(), tenantId: actor.tenantId, notificationId: notification.id, source: current.source, eventKey,
              deliveryPart: `attachment:${attachment.id}`, initiatedBy: actor.personId, sourceAttachmentId: attachment.id,
              targetType: 'person', targetKey: person.id, targetPersonId: person.id, content, contentHash: hash(content), sendUuid: randomUUID(), status: 'queued',
            }).onConflictDoNothing().returning({ id: notificationDeliveries.id });
            if (attachmentDelivery) await this.enqueueDeliveryJob(tx, actor.tenantId, attachmentDelivery.id, eventKey, owner.owner, participants, true);
          }
        }
        for (const binding of current.bindings) {
          const content = `协作提醒：有一项工作需要获权查看。\n${targetUrl}`;
          const [delivery] = await tx.insert(notificationDeliveries).values({
            id: randomUUID(), tenantId: actor.tenantId, source: current.source, eventKey, initiatedBy: actor.personId,
            targetType: 'group', targetKey: binding.id, bindingId: binding.id, content, contentHash: hash(content), action: 'open', sendUuid: randomUUID(), status: 'queued',
          }).onConflictDoNothing().returning({ id: notificationDeliveries.id });
          if (delivery) await this.enqueueDeliveryJob(tx, actor.tenantId, delivery.id, eventKey, owner.owner, participants, false);
        }
        await tx.update(notificationPreviews).set({ confirmedAt: new Date().toISOString(), status: 'confirmed' }).where(and(eq(notificationPreviews.id, preview.id), eq(notificationPreviews.status, 'ready')));
        return this.previewView(preview, current, config.appOrigin);
      });
      if (outcome instanceof DomainError) throw outcome;
      return outcome;
    });
  }

  async processNotification(): Promise<void> {
    const execution = requireModuleJob(this.runtime, 'notification');
    const deliveryId = stringPayload(execution.payload, 'deliveryId');
    if (!deliveryId) quarantineModuleJob('通知任务缺少有效的投递标识。');
    const [row] = await this.runtime.db.select({ delivery: notificationDeliveries }).from(notificationDeliveries).where(eq(notificationDeliveries.id, deliveryId));
    if (!row || row.delivery.tenantId !== execution.tenantId || row.delivery.jobId !== execution.id) quarantineModuleJob('通知任务与投递记录绑定不匹配。');
    const record = row.delivery;
    const source = this.parseSource(record.source);
    const owner = this.sourceOwner(source);
    if (execution.sourceOwner !== owner.owner || execution.sourceKey !== `${record.eventKey}:${record.id}` || execution.sourceActorId !== record.initiatedBy) quarantineModuleJob('通知投递未保留原始来源或发起人。');
    if (record.status === 'unknown_external') quarantineModuleJob('投递已经处于外部结果未知状态，不能重发。');
    if (record.status !== 'queued') return;
    const config = notificationConfig();
    if (!config) { await this.setQueuedTerminal(execution, record, 'not_configured', '飞书通知尚未配置；应用内通知仍保留。'); return; }
    if (record.sourceAttachmentId) {
      const uploadGate = await this.authorizeDeliveryDispatch(execution, record, source, owner, config, { kind: 'media' });
      if (uploadGate.delayedUntil) deferModuleJob(uploadGate.delayedUntil, '按目标限频排队中。');
      if (!uploadGate.authorization || !uploadGate.attachment) return;
      const upload = await dispatchExternalOperation(this.runtime, uploadGate.authorization, operation => this.uploadAttachment(operation.request, config, uploadGate.attachment!), this.settleExternalOperation);
      if (upload.status !== 'accepted' || !upload.externalId) return;
      const messageGate = await this.authorizeDeliveryDispatch(execution, record, source, owner, config, { kind: 'message', media: { action: upload.action === 'feishu.image.create' ? 'image' : 'file', externalId: upload.externalId, parentOperationId: upload.id } });
      if (messageGate.delayedUntil) deferModuleJob(messageGate.delayedUntil, '按目标限频排队中。');
      if (!messageGate.authorization) return;
      await dispatchExternalOperation(this.runtime, messageGate.authorization, operation => this.sendAuthorizedMessage(operation.request, config), this.settleExternalOperation);
      return;
    }
    const gate = await this.authorizeDeliveryDispatch(execution, record, source, owner, config, { kind: 'message' });
    if (gate.delayedUntil) deferModuleJob(gate.delayedUntil, '按目标限频排队中。');
    if (!gate.authorization) return;
    await dispatchExternalOperation(this.runtime, gate.authorization, operation => this.sendAuthorizedMessage(operation.request, config), this.settleExternalOperation);
  }

  readonly settleExternalOperation: ExternalOperationProjection = async (tx, operation) => {
    // A card update changes nothing the delivery records; the ledger row is the whole fact.
    if (operation.action === 'feishu.message.update' && operation.owner === 'notifications' && operation.sourceKind === 'notification_delivery') return;
    if (operation.owner !== 'notifications' || operation.sourceKind !== 'notification_delivery' || !['feishu.message.create', 'feishu.image.create', 'feishu.file.create'].includes(operation.action) || operation.provider !== 'feishu' || !operation.providerAppId || !operation.providerTenantKey) throw projectionMismatch();
    const [delivery] = await tx.select().from(notificationDeliveries).where(and(eq(notificationDeliveries.id, operation.sourceId), eq(notificationDeliveries.tenantId, operation.tenantId))).for('update');
    const source = delivery ? this.parseSource(delivery.source) : null;
    if (!delivery || !source || !operation.sourceJobId || delivery.jobId !== operation.sourceJobId || delivery.sendUuid !== operation.idempotencyKey || operation.sourceOwner !== source.resource.owner || operation.sourceKey !== `${delivery.eventKey}:${delivery.id}` || operation.sourceActorId !== delivery.initiatedBy) throw projectionMismatch();
    if (operation.action === 'feishu.message.create') {
      const request = externalOperationRequests['feishu.message.create'].parse(operation.request);
      if (request.uuid !== operation.idempotencyKey) throw projectionMismatch();
      await this.settleMessageDelivery(tx, delivery, operation);
      return;
    }
    if (operation.action !== 'feishu.image.create' && operation.action !== 'feishu.file.create') throw projectionMismatch();
    const request = externalOperationRequests[operation.action].parse(operation.request);
    if (!delivery.sourceAttachmentId || request.attachmentId !== delivery.sourceAttachmentId) throw projectionMismatch();
    await this.settleMediaDelivery(tx, delivery, operation);
  };

  /** The card a delivery sent and the Feishu message holding it; null when no card went out. */
  async deliveredCard(tenantId: string, deliveryId: string): Promise<{ messageId: string; card: Record<string, unknown> } | null> {
    const [operation] = await this.runtime.db.select({ externalId: externalOperations.externalId, request: externalOperations.request, status: externalOperations.status })
      .from(externalOperations).where(and(
        eq(externalOperations.tenantId, tenantId), eq(externalOperations.sourceKind, 'notification_delivery'),
        eq(externalOperations.sourceId, deliveryId), eq(externalOperations.action, 'feishu.message.create'),
      ));
    if (!operation || operation.status !== 'accepted' || !operation.externalId) return null;
    const request = externalOperationRequests['feishu.message.create'].safeParse(operation.request);
    if (!request.success || request.data.msgType !== 'interactive') return null;
    return { messageId: operation.externalId, card: request.data.content };
  }

  /**
   * Rewrites the card whose button was clicked once the action is done or refused, so it shows the outcome instead of
   * buttons that no longer apply. Waits while the action is still being carried out; gives up on one left that way.
   */
  async processCardUpdate(): Promise<void> {
    const execution = requireModuleJob(this.runtime, 'notification-card');
    const deliveryId = stringPayload(execution.payload, 'deliveryId');
    const eventId = stringPayload(execution.payload, 'eventId');
    if (!deliveryId || !eventId) quarantineModuleJob('卡片更新任务缺少投递或回调标识。');
    const [event] = await this.runtime.db.select().from(feishuCallbackEvents)
      .where(and(eq(feishuCallbackEvents.eventId, eventId), eq(feishuCallbackEvents.tenantId, execution.tenantId)));
    if (!event || event.deliveryId !== deliveryId) quarantineModuleJob('卡片更新任务与卡片动作记录不匹配。');
    if (event.status === 'queued' || event.status === 'processing') {
      if (Date.now() - Date.parse(event.createdAt) > cardUpdateWaitMs) return;
      deferModuleJob(new Date(Date.now() + 3_000), '等待卡片动作处理完成。');
    }
    const config = notificationConfig();
    if (!config) return;
    const sent = await this.deliveredCard(execution.tenantId, deliveryId);
    if (!sent) return;
    const [tenant] = await this.runtime.db.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, execution.tenantId));
    const state: CardState = event.status === 'accepted'
      ? { kind: 'done', text: cardDoneText(event.action, sent.card, new Date(), tenant?.timezone ?? 'Asia/Shanghai') }
      : { kind: 'failed', text: `没能完成：${event.error?.trim() || '请在详情页查看当前状态。'}` };
    const content = cardInState(sent.card, state);
    let authorization: ExternalAuthorization;
    try {
      authorization = await tenantTransaction(this.runtime, execution.authority, 'notifications', 'notification.card.authorize', async tx => {
        const [tenantRow] = await tx.select({ tenantKey: tenants.feishuTenantKey }).from(tenants).where(eq(tenants.id, execution.tenantId)).for('share');
        if (tenantRow?.tenantKey !== config.tenantKey) throw new DomainError(409, 'NOTIFICATION_NOT_CONFIGURED', '当前飞书租户未配置同一通知应用。');
        return authorizeExternalOperation(this.runtime, tx, {
          action: 'feishu.message.update', source: { kind: 'notification_delivery', id: deliveryId },
          provider: { appId: config.appId, tenantKey: config.tenantKey },
          request: { messageId: sent.messageId, content }, idempotencyKey: `card-update:${deliveryId}`,
        });
      });
    } catch (error) {
      // A card is rewritten once; a later click's outcome does not replace the first.
      if (error instanceof DomainError && (error.code === 'EXTERNAL_IDEMPOTENCY_CONFLICT' || error.code === 'NOTIFICATION_NOT_CONFIGURED')) return;
      throw error;
    }
    if (authorization.kind !== 'dispatch') return;
    await dispatchExternalOperation(this.runtime, authorization, operation => this.patchCard(operation.request, config));
  }

  private async patchCard(request: Record<string, unknown>, config: NotificationConfig): Promise<ExternalOutcome> {
    const update = externalOperationRequests['feishu.message.update'].parse(request);
    try {
      const response = await this.clientFor(config).im.message.patch({ path: { message_id: update.messageId }, data: { content: JSON.stringify(update.content) } });
      if (response.code === 0) return { status: 'accepted', externalId: update.messageId, code: response.code };
      return this.providerOutcome(response, '卡片更新');
    } catch (error) { return this.providerFailure(error, '卡片更新'); }
  }

  async settleJob(tx: ModuleTransaction, job: JobRecord, reason: string): Promise<void> {
    const deliveryId = stringPayload(job.payload, 'deliveryId');
    if (!deliveryId) return;
    await tx.update(notificationDeliveries).set({ error: reason, status: 'cancelled', updatedAt: new Date().toISOString() }).where(and(eq(notificationDeliveries.id, deliveryId), eq(notificationDeliveries.tenantId, job.tenantId), eq(notificationDeliveries.jobId, job.id), eq(notificationDeliveries.status, 'queued')));
  }

  private async enqueueDeliveryJob(tx: Transaction, tenantId: string, deliveryId: string, eventKey: string, sourceOwner: string, participants: readonly string[], attachment: boolean): Promise<void> {
    const job = await enqueueModuleJob(this.runtime, tx, {
      key: 'notification', authority: { tenantId, system: 'notifications.dispatch' }, source: { owner: sourceOwner, key: `${eventKey}:${deliveryId}` }, payload: { deliveryId }, dedupeKey: `notification:${deliveryId}`,
      participants: ['notifications', 'feishu', ...participants, ...(attachment ? ['collaboration'] : [])],
    });
    await tx.update(notificationDeliveries).set({ jobId: job.id }).where(and(eq(notificationDeliveries.id, deliveryId), eq(notificationDeliveries.tenantId, tenantId)));
  }

  private async authorizeDeliveryDispatch(execution: ModuleJobExecution, record: DeliveryRecord, source: NotificationSource, owner: NotificationSourceOwner, config: NotificationConfig, dispatch: DispatchRequest): Promise<DispatchGate> {
    const participants = await notificationSourceParticipants(owner, execution.tenantId, source.resource);
    return tenantTransaction(this.runtime, execution.authority, 'notifications', `notification.dispatch.authorize-${dispatch.kind}`, async tx => {
      const [locked] = await tx.select().from(notificationDeliveries).where(and(eq(notificationDeliveries.id, record.id), eq(notificationDeliveries.tenantId, execution.tenantId), eq(notificationDeliveries.jobId, execution.id), eq(notificationDeliveries.status, 'queued'))).for('update');
      if (!locked) return { access: null, attachment: null, authorization: null, delayedUntil: null };
      const [tenant] = await tx.select({ tenantKey: tenants.feishuTenantKey }).from(tenants).where(eq(tenants.id, locked.tenantId)).for('share');
      if (!tenant || tenant.tenantKey !== config.tenantKey) { await this.terminalQueuedDelivery(tx, locked, 'not_configured', '当前飞书租户未配置同一通知应用。'); return { access: null, attachment: null, authorization: null, delayedUntil: null }; }
      const target: NotificationTarget = { targetType: locked.targetType, targetPersonId: locked.targetPersonId, bindingId: locked.bindingId };
      const sourceAuthority = locked.initiatedBy
        ? { tenantId: locked.tenantId, personId: locked.initiatedBy }
        : execution.authority;
      let access: NotificationDispatchAccess;
      try {
        access = await owner.qualifyDispatch(sourceAuthority, source, target, { action: locked.action, eventKey: locked.eventKey, providerAppId: config.appId }, tx);
      } catch (error) {
        await this.terminalQueuedDelivery(tx, locked, 'cancelled', error instanceof DomainError ? error.message : '通知来源或收件人当前不可用。');
        return { access: null, attachment: null, authorization: null, delayedUntil: null };
      }
      const receiveId = await this.currentTarget(locked, access, config, tx);
      if (!receiveId) { await this.terminalQueuedDelivery(tx, locked, 'cancelled', '目标人员或群组当前没有通过来源资格校验。'); return { access: null, attachment: null, authorization: null, delayedUntil: null }; }
      let attachment: ForwardableAttachmentMetadata | null = null;
      if (dispatch.kind === 'media') {
        if (!locked.sourceAttachmentId || locked.targetType !== 'person' || !locked.initiatedBy) { await this.terminalQueuedDelivery(tx, locked, 'cancelled', '附件投递只允许原发起人选定的私聊人员。'); return { access: null, attachment: null, authorization: null, delayedUntil: null }; }
        const forwarder = this.attachmentForwarder;
        if (!forwarder) { await this.terminalQueuedDelivery(tx, locked, 'not_configured', '附件转发服务尚未注册。'); return { access: null, attachment: null, authorization: null, delayedUntil: null }; }
        attachment = await forwarder.authorizeForwardableAttachment({ tenantId: execution.tenantId, personId: locked.initiatedBy }, source.resource, locked.sourceAttachmentId, tx);
        if (!sameResource(attachment.resource, source.resource) || !attachment.filename.trim()) { await this.terminalQueuedDelivery(tx, locked, 'cancelled', '所选附件不属于当前通知来源。'); return { access: null, attachment: null, authorization: null, delayedUntil: null }; }
      }
      const action = dispatch.kind === 'media' ? attachment!.mimeType.toLowerCase().startsWith('image/') ? 'feishu.image.create' as const : 'feishu.file.create' as const : 'feishu.message.create' as const;
      const [prior] = await tx.select({ id: externalOperations.id }).from(externalOperations).where(and(eq(externalOperations.tenantId, locked.tenantId), eq(externalOperations.sourceKind, 'notification_delivery'), eq(externalOperations.sourceId, locked.id), eq(externalOperations.action, action)));
      const now = new Date();
      if (!prior) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`feishu-target:${locked.tenantId}:${locked.targetType}:${locked.targetKey}`}, 0))`);
        const [rate] = await tx.select().from(notificationTargetRates).where(and(eq(notificationTargetRates.tenantId, locked.tenantId), eq(notificationTargetRates.targetType, locked.targetType), eq(notificationTargetRates.targetKey, locked.targetKey))).for('update');
        const availableAt = rate ? new Date(rate.availableAt) : null;
        if (availableAt && availableAt > now) {
          await tx.update(notificationDeliveries).set({ error: '按目标限频排队中。', nextAttemptAt: availableAt.toISOString(), updatedAt: now.toISOString() }).where(and(eq(notificationDeliveries.id, locked.id), eq(notificationDeliveries.tenantId, locked.tenantId), eq(notificationDeliveries.status, 'queued')));
          return { access: null, attachment: null, authorization: null, delayedUntil: availableAt };
        }
        await tx.insert(notificationTargetRates).values({ tenantId: locked.tenantId, targetType: locked.targetType, targetKey: locked.targetKey, availableAt: new Date(now.getTime() + (locked.targetType === 'group' ? groupTargetIntervalMs : privateTargetIntervalMs)).toISOString() }).onConflictDoUpdate({ target: [notificationTargetRates.tenantId, notificationTargetRates.targetType, notificationTargetRates.targetKey], set: { availableAt: new Date(now.getTime() + (locked.targetType === 'group' ? groupTargetIntervalMs : privateTargetIntervalMs)).toISOString() } });
      }
      const request = dispatch.kind === 'media'
        ? { attachmentId: attachment!.id, byteSize: attachment!.byteSize, filename: attachment!.filename, mimeType: attachment!.mimeType, sha256: attachment!.sha256 }
        : dispatch.media
          ? { receiveIdType: 'open_id' as const, receiveId, msgType: dispatch.media.action, content: dispatch.media.action === 'image' ? { image_key: dispatch.media.externalId } : { file_key: dispatch.media.externalId }, uuid: locked.sendUuid }
          : this.messageRequest(locked, receiveId, access, config, await this.cardContext(tx, locked));
      const authorization = await authorizeExternalOperation(this.runtime, tx, { action, source: { kind: 'notification_delivery', id: locked.id }, provider: { appId: config.appId, tenantKey: config.tenantKey }, request, idempotencyKey: locked.sendUuid, ...(dispatch.kind === 'message' && dispatch.media ? { parentOperationId: dispatch.media.parentOperationId } : {}) });
      if (dispatch.kind === 'message' && authorization.kind === 'dispatch') await tx.update(notificationDeliveries).set({ attemptCount: sql`${notificationDeliveries.attemptCount} + 1`, attemptedAt: now.toISOString(), error: '飞书投递已发起，正在等待平台确认。', nextAttemptAt: null, status: 'unknown_external', updatedAt: now.toISOString() }).where(and(eq(notificationDeliveries.id, locked.id), eq(notificationDeliveries.tenantId, locked.tenantId), eq(notificationDeliveries.jobId, execution.id), eq(notificationDeliveries.status, 'queued')));
      return { access, attachment, authorization, delayedUntil: null };
    });
  }

  /** The notification's kind and who caused it, as the card names them; the recipient is never named as the cause. */
  private async cardContext(tx: Transaction, record: DeliveryRecord): Promise<CardContext> {
    const [notification] = record.notificationId ? await tx.select({ kind: notifications.kind }).from(notifications)
      .where(and(eq(notifications.id, record.notificationId), eq(notifications.tenantId, record.tenantId))) : [];
    // A merged notice gathers several people's doings; naming the last of them as its cause would mislead.
    const [initiator] = record.mergedCount === 1 && record.initiatedBy && record.initiatedBy !== record.targetPersonId
      ? await tx.select({ name: people.name }).from(people).where(and(eq(people.id, record.initiatedBy), eq(people.tenantId, record.tenantId))) : [];
    return { kind: notification?.kind ?? null, initiatorName: initiator?.name ?? null };
  }

  private async currentTarget(record: DeliveryRecord, access: NotificationDispatchAccess, config: NotificationConfig, tx: Transaction): Promise<string | null> {
    if (record.targetType === 'group') return access.groupReceiveId;
    if (!record.targetPersonId) return null;
    const [target] = await tx.select({ openId: externalIdentities.openId }).from(people).innerJoin(externalIdentities, and(eq(externalIdentities.tenantId, people.tenantId), eq(externalIdentities.personId, people.id), eq(externalIdentities.appId, config.appId), eq(externalIdentities.providerTenantKey, config.tenantKey))).where(and(eq(people.tenantId, record.tenantId), eq(people.id, record.targetPersonId), eq(people.active, true))).for('share');
    return target?.openId ?? null;
  }

  private messageRequest(record: DeliveryRecord, receiveId: string, access: NotificationDispatchAccess, config: NotificationConfig, card: CardContext): Record<string, unknown> {
    const targetUrl = new URL(access.objectPath, config.appOrigin).toString();
    const payload = this.messagePayload(record.content, record, access, targetUrl, config.appId, card);
    return { receiveIdType: record.targetType === 'person' ? 'open_id' : 'chat_id', receiveId, msgType: payload.msgType, content: payload.content, uuid: record.sendUuid };
  }

  private messagePayload(text: string, record: DeliveryRecord, access: NotificationDispatchAccess, targetUrl: string, appId: string, card: CardContext): { content: Record<string, unknown>; msgType: 'interactive' | 'text' } {
    const elements: Record<string, unknown>[] = [];
    const detail = openInFeishu(targetUrl, appId);
    const callback = (action: string, elementId: string, label: string) => ({
      behaviors: [{ type: 'callback', value: { action, idempotencyKey: record.id, objectId: access.assignment!.objectId, version: access.assignment!.version } }],
      element_id: elementId, tag: 'button', text: { content: label, tag: 'plain_text' }, type: 'primary_filled',
    });
    const openWith = (url: string, elementId: string, label: string) => ({
      behaviors: [{ default_url: openInFeishu(url, appId), type: 'open_url' }], element_id: elementId, tag: 'button', text: { content: label, tag: 'plain_text' }, type: 'default',
    });
    // Cards that act from the card keep a way into the page beside their actions: some things need a look first.
    if (record.targetType === 'person' && record.action === 'accept_review' && access.assignment) {
      elements.push(callback('accept_review', 'acceptReview', '验收通过'));
      elements.push(openWith(this.intentUrl(targetUrl, access.assignment.version, 'send-back'), 'sendBack', '退回'));
      elements.push(openButton(detail, '查看详情', false));
    } else if (record.targetType === 'person' && record.action === 'pass_handoff' && access.assignment) {
      // Passing needs nothing more than the click; sending back needs a reason, so it opens the page.
      if (access.pass) elements.push(callback('pass_handoff', cardElementIds.pass, `通过，移到「${access.pass.statusName}」`));
      elements.push(openWith(this.intentUrl(targetUrl, access.assignment.version, 'send-back'), 'sendBack', '打回'));
      elements.push(openButton(detail, access.pass ? '查看详情' : '打开详情', !access.pass));
    } else if (record.targetType === 'person' && record.action === 'respond_assignment' && access.assignment) {
      elements.push(callback('accept_assignment', 'acceptTask', '确认接受任务'));
      elements.push(openWith(this.intentUrl(targetUrl, access.assignment.version, 'report-conflict'), 'reportConflict', '反馈冲突'));
      elements.push(openButton(detail, '查看详情', false));
    } else if (record.action === 'review') {
      elements.push({ ...openWith(this.intentUrl(targetUrl, null, 'submit-review'), 'submitReview', '提交审核'), type: 'primary_filled' });
      elements.push(openButton(detail, '查看详情', false));
    } else {
      elements.push(openButton(detail, '打开详情', true));
    }
    return { msgType: 'interactive', content: notificationCard({ kind: card.kind, text, brief: access.brief ?? null, initiatorName: card.initiatorName, link: detail, buttons: elements }) };
  }

  private intentUrl(targetUrl: string, version: number | null, intent: 'report-conflict' | 'submit-review' | 'send-back'): string {
    const url = new URL(targetUrl);
    url.searchParams.set('intent', intent);
    if (version !== null) url.searchParams.set('version', String(version));
    return url.toString();
  }

  private async resolveForwardableAttachments(actor: Actor, resource: NotificationSource['resource'], attachmentIds: string[]): Promise<Array<{ id: string; filename: string }>> {
    const forwarder = this.attachmentForwarder;
    if (!forwarder && attachmentIds.length > 0) throw new DomainError(503, 'FILE_FORWARDING_NOT_READY', '附件转发服务尚未注册。');
    const resolved: Array<{ id: string; filename: string }> = [];
    for (const attachmentId of attachmentIds) {
      const attachment = await forwarder!.forwardableAttachment(actor, resource, attachmentId);
      try {
        if (!sameResource(attachment.resource, resource) || !attachment.filename.trim()) throw new DomainError(403, 'NOTIFICATION_ATTACHMENT_FORBIDDEN', '所选附件不属于当前通知来源。');
        resolved.push({ id: attachmentId, filename: attachment.filename.trim() });
      } finally { attachment.body.destroy(); }
    }
    return resolved;
  }

  private async uploadAttachment(request: Record<string, unknown>, config: NotificationConfig, metadata: ForwardableAttachmentMetadata): Promise<ExternalOutcome> {
    const image = metadata.mimeType.toLowerCase().startsWith('image/');
    const expected = externalOperationRequests[image ? 'feishu.image.create' : 'feishu.file.create'].parse(request);
    if (expected.attachmentId !== metadata.id || expected.sha256 !== metadata.sha256 || expected.byteSize !== metadata.byteSize || expected.filename !== metadata.filename || expected.mimeType !== metadata.mimeType) throw new DomainError(409, 'ATTACHMENT_DELIVERY_INVALID', '上传请求不再匹配已授权附件。');
    const forwarder = this.attachmentForwarder;
    if (!forwarder) throw new DomainError(503, 'FILE_FORWARDING_NOT_READY', '附件转发服务尚未注册。');
    const attachment = await forwarder.openForwardableAttachment(metadata);
    try {
      if (!sameResource(attachment.resource, metadata.resource) || attachment.filename !== metadata.filename || attachment.mimeType !== metadata.mimeType || attachment.threadId !== metadata.threadId) throw new DomainError(409, 'ATTACHMENT_DELIVERY_INVALID', '附件在授权后发生变化。');
      const response = await this.clientFor(config).request<FeishuMediaResponse>({ url: `open-apis/im/v1/${image ? 'images' : 'files'}`, method: 'POST', headers: { 'Content-Type': 'multipart/form-data' }, data: image ? { image: attachment.body, image_type: 'message' } : { file: attachment.body, file_name: attachment.filename, file_type: 'stream' } });
      const externalId = image ? response.data?.image_key : response.data?.file_key;
      if (response.code === 0 && typeof externalId === 'string' && externalId) return { status: 'accepted', externalId, code: response.code };
      return this.providerOutcome(response, image ? '图片上传' : '文件上传');
    } catch (error) { return this.providerFailure(error, image ? '图片上传' : '文件上传'); } finally { attachment.body.destroy(); }
  }

  /** Sends an already-authorized text message with the app identity; no request is made without credentials. */
  async sendAppMessage(operation: AuthorizedExternalOperation): Promise<ExternalOutcome> {
    const config = notificationConfig();
    if (!config) return { status: 'rejected', reason: '飞书应用凭据未配置，未发送消息。' };
    return this.sendAuthorizedMessage(operation.request, config);
  }

  private async sendAuthorizedMessage(request: Record<string, unknown>, config: NotificationConfig): Promise<ExternalOutcome> {
    const message = externalOperationRequests['feishu.message.create'].parse(request);
    try {
      const response = await this.clientFor(config).im.message.create({ params: { receive_id_type: message.receiveIdType }, data: { receive_id: message.receiveId, msg_type: message.msgType, content: JSON.stringify(message.content), uuid: message.uuid } });
      if (response.code === 0 && typeof response.data?.message_id === 'string' && response.data.message_id) return { status: 'accepted', externalId: response.data.message_id, code: response.code };
      return this.providerOutcome(response, '通知请求');
    } catch (error) { return this.providerFailure(error, '通知请求'); }
  }

  private providerOutcome(response: FeishuMediaResponse, operation: string): ExternalOutcome {
    if (typeof response.code === 'number' && response.code !== 230049 && response.code !== 0) return { status: 'rejected', reason: `飞书拒绝了${operation}（代码 ${response.code}）。`, code: response.code };
    return { status: 'unknown_external', reason: response.code === 230049 ? 'FEISHU_REQUEST_IN_PROGRESS' : 'FEISHU_RESPONSE_UNCONFIRMED', ...(typeof response.code === 'number' ? { code: response.code } : {}) };
  }

  private providerFailure(error: unknown, operation: string): ExternalOutcome {
    const response = providerErrorResponse(error);
    return response && response.status >= 400 && response.status < 500 && response.data.code !== undefined ? this.providerOutcome({ code: response.data.code }, operation) : { status: 'unknown_external', reason: 'EXTERNAL_TRANSPORT_UNCERTAIN' };
  }

  private async settleMessageDelivery(tx: Transaction, delivery: DeliveryRecord, operation: ExternalAuthorization['operation']): Promise<void> {
    const now = new Date().toISOString();
    if (operation.status === 'accepted') {
      if (!operation.externalId) throw projectionMismatch();
      if (delivery.status === 'accepted') { if (delivery.externalId === operation.externalId && delivery.error === null) return; throw projectionMismatch(); }
      if (delivery.status !== 'unknown_external') throw projectionMismatch();
      await tx.update(notificationDeliveries).set({ acceptedAt: operation.settledAt ?? now, error: null, externalId: operation.externalId, status: 'accepted', updatedAt: now }).where(and(eq(notificationDeliveries.id, delivery.id), eq(notificationDeliveries.tenantId, delivery.tenantId)));
      return;
    }
    if (operation.status === 'rejected') {
      if (!operation.reason) throw projectionMismatch();
      if (delivery.status === 'failed') { if (delivery.error === operation.reason) return; throw projectionMismatch(); }
      if (delivery.status !== 'unknown_external') throw projectionMismatch();
      await tx.update(notificationDeliveries).set({ error: operation.reason, status: 'failed', updatedAt: now }).where(and(eq(notificationDeliveries.id, delivery.id), eq(notificationDeliveries.tenantId, delivery.tenantId)));
      return;
    }
    const reason = operation.reason ?? '飞书未提供可确认的投递结果，投递状态保持为外部结果未知。';
    if (delivery.status !== 'unknown_external') throw projectionMismatch();
    if (delivery.error !== reason) await tx.update(notificationDeliveries).set({ error: reason, updatedAt: now }).where(and(eq(notificationDeliveries.id, delivery.id), eq(notificationDeliveries.tenantId, delivery.tenantId)));
  }

  private async settleMediaDelivery(tx: Transaction, delivery: DeliveryRecord, operation: ExternalAuthorization['operation']): Promise<void> {
    if (operation.status === 'accepted') return;
    const reason = operation.reason ?? '飞书未提供可确认的媒体上传结果。';
    if (operation.status === 'unknown_external') {
      if (delivery.status === 'queued') { if (delivery.error !== reason) await tx.update(notificationDeliveries).set({ error: reason, updatedAt: new Date().toISOString() }).where(and(eq(notificationDeliveries.id, delivery.id), eq(notificationDeliveries.tenantId, delivery.tenantId))); return; }
      if (delivery.status === 'accepted' || delivery.status === 'unknown_external') return;
      throw projectionMismatch();
    }
    if (delivery.status === 'failed') { if (delivery.error === reason) return; throw projectionMismatch(); }
    if (delivery.status !== 'queued') throw projectionMismatch();
    await tx.update(notificationDeliveries).set({ error: reason, status: 'failed', updatedAt: new Date().toISOString() }).where(and(eq(notificationDeliveries.id, delivery.id), eq(notificationDeliveries.tenantId, delivery.tenantId)));
  }

  private async terminalQueuedDelivery(tx: Transaction, record: DeliveryRecord, status: 'cancelled' | 'expired' | 'failed' | 'not_configured', error: string): Promise<void> {
    await tx.update(notificationDeliveries).set({ error, status, updatedAt: new Date().toISOString() }).where(and(eq(notificationDeliveries.id, record.id), eq(notificationDeliveries.tenantId, record.tenantId), eq(notificationDeliveries.status, 'queued')));
  }

  private async setQueuedTerminal(execution: ModuleJobExecution, record: DeliveryRecord, status: 'cancelled' | 'expired' | 'failed' | 'not_configured', error: string): Promise<void> {
    await moduleJobOutcomeTransaction(this.runtime, async tx => { await tx.update(notificationDeliveries).set({ error, status, updatedAt: new Date().toISOString() }).where(and(eq(notificationDeliveries.id, record.id), eq(notificationDeliveries.tenantId, execution.tenantId), eq(notificationDeliveries.jobId, execution.id), eq(notificationDeliveries.status, 'queued'))); });
  }

  private async assertExternalPeople(tenantId: string, personIds: readonly string[], config: NotificationConfig, tx: Transaction): Promise<void> {
    if (personIds.length === 0) return;
    const rows = await tx.select({ id: people.id }).from(people).innerJoin(externalIdentities, and(eq(externalIdentities.tenantId, people.tenantId), eq(externalIdentities.personId, people.id), eq(externalIdentities.appId, config.appId), eq(externalIdentities.providerTenantKey, config.tenantKey))).where(and(eq(people.tenantId, tenantId), eq(people.active, true), inArray(people.id, [...new Set(personIds)])));
    if (rows.length !== new Set(personIds).size) throw new DomainError(409, 'NOTIFICATION_RECIPIENTS_CHANGED', '有人员已停用、失去飞书身份或不再属于当前通知受众。');
  }

  private previewView(preview: PreviewRecord, current: { source: NotificationSource; objectPath: string; persons: Array<{ id: string; name: string }>; bindings: Array<{ id: string; name: string }> }, appOrigin: string): NotificationPreviewView {
    return { id: preview.id, source: current.source, action: preview.action, content: preview.content, attachments: preview.attachmentIds.map((id, index) => ({ id, label: preview.attachmentNames[index] ?? '已选附件' })), groupContent: current.bindings.length > 0 ? `协作提醒：有一项工作需要获权查看。\n${new URL(current.objectPath, appOrigin).toString()}` : null, confirmationHash: preview.confirmationHash, expiresAt: preview.expiresAt, targets: [...current.persons.map(person => ({ id: person.id, label: person.name, targetType: 'person' as const })), ...current.bindings.map(binding => ({ id: binding.id, label: binding.name, targetType: 'group' as const }))] };
  }

  private sourceOwner(source: NotificationSource): NotificationSourceOwner {
    const owner = this.sourceOwners.get(source.resource.owner);
    if (!owner || owner.owner !== source.resource.owner) throw new DomainError(403, 'NOTIFICATION_SOURCE_FORBIDDEN', '通知来源未注册当前读取和投递资格规则。');
    return owner;
  }

  private sourceOwnerForResource(resource: NotificationSource['resource']): NotificationSourceOwner { return this.sourceOwner({ resource: resourceRefSchema.parse(resource), version: null, data: {} }); }

  private parseSource(source: unknown): NotificationSource {
    const parsed = notificationSourceSchema.safeParse(source);
    if (!parsed.success) throw new DomainError(403, 'NOTIFICATION_SOURCE_FORBIDDEN', '通知未保留有效的来源协议。');
    return parsed.data;
  }

  private requireConfig(): NotificationConfig {
    const config = notificationConfig();
    if (!config) throw new DomainError(503, 'FEISHU_NOT_CONFIGURED', '飞书通知尚未配置。');
    return config;
  }

  private async assertConfiguredTenant(tenantId: string, config: NotificationConfig, tx: Transaction): Promise<void> {
    const [tenant] = await tx.select({ tenantKey: tenants.feishuTenantKey }).from(tenants).where(eq(tenants.id, tenantId));
    if (!tenant || tenant.tenantKey !== config.tenantKey) throw new DomainError(503, 'FEISHU_NOT_CONFIGURED', '当前租户未配置同一飞书应用。');
  }

  private async requireActivePerson(actor: Actor, tx?: Transaction): Promise<void> {
    const db = tx ?? this.runtime.db;
    const [person] = await db.select({ id: people.id }).from(people).where(and(eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId), eq(people.active, true)));
    if (!person) throw new DomainError(403, 'ACTOR_INACTIVE', '当前身份无效或已停用。');
  }

  private clientFor(config: NotificationConfig): lark.Client {
    if (!this.client || this.client.appId !== config.appId || this.client.appSecret !== config.appSecret) this.client = { appId: config.appId, appSecret: config.appSecret, instance: new lark.Client({ appId: config.appId, appSecret: config.appSecret, appType: lark.AppType.SelfBuild, domain: lark.Domain.Feishu, httpInstance: this.httpInstance ?? createNotificationHttpInstance(), loggerLevel: lark.LoggerLevel.fatal }) };
    return this.client.instance;
  }
}

function notificationConfig(): NotificationConfig | null {
  const appId = process.env.FEISHU_APP_ID?.trim();
  const appSecret = process.env.FEISHU_APP_SECRET?.trim();
  const tenantKey = process.env.FEISHU_TENANT_KEY?.trim();
  const appOrigin = validOrigin(process.env.APP_ORIGIN);
  return appId && appSecret && tenantKey && appOrigin ? { appId, appSecret, tenantKey, appOrigin } : null;
}
function providerErrorResponse(error: unknown): { status: number; data: { code?: number } } | undefined {
  if (!error || typeof error !== 'object' || !('response' in error)) return undefined;
  const response = error.response;
  if (!response || typeof response !== 'object' || !('status' in response) || typeof response.status !== 'number') return undefined;
  const body = 'data' in response ? response.data : undefined;
  return { status: response.status, data: body && typeof body === 'object' && 'code' in body && typeof body.code === 'number' ? { code: body.code } : {} };
}
function validOrigin(value: string | undefined): string | null { try { const origin = value ? new URL(value).origin : 'null'; return origin === 'null' ? null : origin; } catch { return null; } }
function sameList(left: string[], right: string[]): boolean { return left.length === right.length && left.every((value, index) => value === right[index]); }
function sameSecret(left: string, right: string): boolean { const a = Buffer.from(left); const b = Buffer.from(right); return a.length === b.length && timingSafeEqual(a, b); }
function hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
function stringPayload(payload: Record<string, unknown>, key: string): string | null { const value = payload[key]; return typeof value === 'string' && value.length > 0 ? value : null; }
function sameSource(left: NotificationSource, right: NotificationSource): boolean { return sameResource(left.resource, right.resource) && left.version === right.version && stableJson(left.data) === stableJson(right.data); }
function stableJson(value: unknown): string { if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`; if (value && typeof value === 'object') return `{${Object.keys(value as Record<string, unknown>).sort().map(key => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(',')}}`; return JSON.stringify(value); }
function notificationNotFound(): DomainError { return new DomainError(404, 'NOTIFICATION_NOT_FOUND', '通知不存在或已不在你的当前范围内。'); }
function previewStale(): DomainError { return new DomainError(409, 'NOTIFICATION_PREVIEW_STALE', '通知来源或收件人已变化；请重新预览。'); }
function projectionMismatch(): DomainError { return new DomainError(409, 'EXTERNAL_PROJECTION_SOURCE_MISMATCH', '原外部操作不再匹配其通知投递来源。'); }

/**
 * A card button's link that opens the page inside Feishu, as this site's web app, rather than in an outside browser:
 * there the page signs in on its own. `lk_target_url` carries the whole URL, query included, which `path` cannot.
 */
export function openInFeishu(url: string, appId: string): string {
  const link = new URL('https://applink.feishu.cn/client/web_app/open');
  link.searchParams.set('appId', appId);
  link.searchParams.set('lk_target_url', url);
  return link.toString();
}
