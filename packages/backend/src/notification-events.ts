import { createHash, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { Actor, NotificationAction, NotificationSource } from '@yfp/contracts';
import type { Runtime } from '@yfp/database';
import { notificationDeliveries, notifications } from '@yfp/database';
import { DomainError } from './errors.js';
import { deliveryPlan } from './notification-preferences.js';
import { assertModuleTransaction, type ModuleTransaction } from './tenant-transaction.js';
import { enqueueModuleJob } from './module-jobs.js';
import { notificationSourceParticipants, type NotificationSourceOwner } from './notification-source-owners.js';

type Transaction = ModuleTransaction;

export type NotificationEventInput = {
  actor: Actor;
  eventKey: string;
  kind: string;
  message: string;
  personIds: readonly string[];
  source: NotificationSource;
  /** Per-recipient card action (e.g. `accept_review` for the acceptor); others get the kind's default. */
  actionByPerson?: Readonly<Record<string, NotificationAction>>;
};

export async function enqueueNotification(
  runtime: Runtime,
  tx: Transaction,
  input: NotificationEventInput,
  sourceOwner: NotificationSourceOwner,
): Promise<void> {
  assertModuleTransaction(tx, input.actor.tenantId, 'notifications');
  assertModuleTransaction(tx, input.actor.tenantId, sourceOwner.owner);
  if (!input.eventKey.trim() || input.eventKey.length > 300 || !input.kind.trim() || input.kind.length > 100 || !input.message.trim() || input.message.length > 4_000) {
    throw new DomainError(400, 'INVALID_NOTIFICATION_EVENT', '通知事件缺少有效的来源、类型或内容。');
  }
  if (sourceOwner.owner !== input.source.resource.owner || !sourceOwner.qualifyEventRecipients) {
    throw new DomainError(403, 'NOTIFICATION_SOURCE_FORBIDDEN', '通知来源未注册当前收件人资格规则。');
  }
  const recipientIds = [...new Set(input.personIds)].filter(personId => personId !== input.actor.personId);
  if (recipientIds.length === 0) return;
  const action: NotificationAction = input.kind === 'assignment_pending' ? 'respond_assignment' : null;
  const recipients = await sourceOwner.qualifyEventRecipients(input.actor, input.source, recipientIds, action, tx);
  if (recipients.length !== recipientIds.length) {
    throw new DomainError(409, 'NOTIFICATION_RECIPIENTS_CHANGED', '有收件人已失去当前来源的读取资格。');
  }
  const actionFor = new Map<string, NotificationAction>();
  for (const recipient of recipients) {
    const special = input.actionByPerson?.[recipient.id];
    if (special && special !== action) {
      // A per-person action must qualify on its own (e.g. only the current acceptor may accept from a card).
      await sourceOwner.qualifyEventRecipients(input.actor, input.source, [recipient.id], special, tx);
      actionFor.set(recipient.id, special);
    }
  }
  const participants = await notificationSourceParticipants(sourceOwner, input.actor.tenantId, input.source.resource, tx);
  // Someone who silenced what this is about on Feishu hears of it only in the inbox, unless it mentions them.
  const silenced = new Set(input.kind.trim() === 'mention' ? [] : await sourceOwner.feishuMuted?.(input.actor.tenantId, input.source, recipients.map(recipient => recipient.id), tx) ?? []);

  for (const recipient of recipients) {
    const [inbox] = await tx.insert(notifications).values({
      id: randomUUID(),
      tenantId: input.actor.tenantId,
      personId: recipient.id,
      source: input.source,
      eventKey: input.eventKey,
      kind: input.kind.trim(),
      message: input.message.trim(),
    }).onConflictDoNothing().returning({ id: notifications.id });
    if (!inbox) continue;

    // Personal settings decide whether the Feishu copy goes out and when; the inbox entry above always stays.
    const plan = await deliveryPlan(tx, input.actor.tenantId, recipient.id, input.kind.trim());
    if (!plan.send || silenced.has(recipient.id)) continue;
    const [delivery] = await tx.insert(notificationDeliveries).values({
      id: randomUUID(),
      tenantId: input.actor.tenantId,
      notificationId: inbox.id,
      source: input.source,
      eventKey: input.eventKey,
      initiatedBy: input.actor.personId,
      targetType: 'person',
      targetKey: recipient.id,
      targetPersonId: recipient.id,
      content: input.message.trim(),
      contentHash: contentHash(input.message.trim()),
      action: actionFor.get(recipient.id) ?? action,
      sendUuid: randomUUID(),
      status: 'queued',
    }).onConflictDoNothing().returning({ id: notificationDeliveries.id });
    if (!delivery) continue;
    const job = await enqueueModuleJob(runtime, tx, {
      key: 'notification',
      authority: { tenantId: input.actor.tenantId, system: 'notifications.dispatch' },
      source: { owner: sourceOwner.owner, key: `${input.eventKey}:${delivery.id}` },
      payload: { deliveryId: delivery.id },
      dedupeKey: `notification:${delivery.id}`,
      participants: ['notifications', ...participants],
      ...(plan.notBefore ? { notBefore: plan.notBefore } : {}),
    });
    await tx.update(notificationDeliveries).set({ jobId: job.id }).where(and(
      eq(notificationDeliveries.id, delivery.id),
      eq(notificationDeliveries.tenantId, input.actor.tenantId),
    ));
  }
}

export function contentHash(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}
