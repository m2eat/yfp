import { createHash, randomUUID } from 'node:crypto';
import { and, desc, eq, gt, isNotNull, sql } from 'drizzle-orm';
import type { Actor, NotificationAction, NotificationSource } from '@yfp/contracts';
import type { Runtime } from '@yfp/database';
import { moduleJobs, notificationDeliveries, notifications } from '@yfp/database';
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

/** Notices about what goes on around a work item, rather than asking anything of the person; these merge on Feishu. */
export const mergeableNotificationKinds: ReadonlySet<string> = new Set(['thread_comment', 'thread_reply', 'issue_watch_comment', 'issue_watch_status']);
/** After a merged notice goes out for a work item, the next one for it waits this long, gathering what comes meanwhile. */
export const FEISHU_MERGE_WINDOW_MS = 10 * 60_000;
const MERGED_LINES_KEPT = 5;
const MERGED_LINES_SHOWN = 3;

/** The text of a delivery carrying `count` notices, of which `lines` are the latest. */
export function mergedContent(count: number, lines: readonly string[]): string {
  if (count <= 1) return lines.at(-1) ?? '';
  const shown = lines.slice(-MERGED_LINES_SHOWN);
  const earlier = count - shown.length;
  return [`共 ${count} 条新动态${earlier > 0 ? `，以下是最近 ${shown.length} 条` : ''}：`, ...shown].join('\n').slice(0, 4_000);
}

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
  const kind = input.kind.trim();
  const message = input.message.trim();
  const subject = mergeableNotificationKinds.has(kind) ? await sourceOwner.subject?.(input.actor.tenantId, input.source, tx) ?? null : null;
  const mergeKey = subject ? `${subject.owner}:${subject.type}:${subject.id}` : null;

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
    let notBefore = plan.notBefore;
    const merged = mergeKey ? await takeOverPending(tx, input.actor.tenantId, recipient.id, mergeKey, message) : null;
    if (merged?.heldUntil && (!notBefore || merged.heldUntil > notBefore)) notBefore = merged.heldUntil;
    const content = merged ? mergedContent(merged.count, merged.lines) : message;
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
      content,
      contentHash: contentHash(content),
      action: actionFor.get(recipient.id) ?? action,
      sendUuid: randomUUID(),
      status: 'queued',
      mergeKey,
      mergedCount: merged?.count ?? 1,
      mergedMessages: merged?.lines ?? [],
    }).onConflictDoNothing().returning({ id: notificationDeliveries.id });
    if (!delivery) continue;
    const job = await enqueueModuleJob(runtime, tx, {
      key: 'notification',
      authority: { tenantId: input.actor.tenantId, system: 'notifications.dispatch' },
      source: { owner: sourceOwner.owner, key: `${input.eventKey}:${delivery.id}` },
      payload: { deliveryId: delivery.id },
      dedupeKey: `notification:${delivery.id}`,
      participants: ['notifications', ...participants],
      ...(notBefore ? { notBefore } : {}),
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

/**
 * Takes over the person's Feishu delivery about the same work item that has not gone out yet: that one is closed as
 * merged and the new notice carries its count and lines, at the time it was due, so the card links to the latest and
 * an edit to an earlier comment cannot drop the lot. With none waiting, a new one goes out at once, unless one went out
 * within the merge window: then it is held to the window's end, so a busy discussion reaches the person at most once
 * per window per work item.
 */
async function takeOverPending(tx: Transaction, tenantId: string, personId: string, mergeKey: string, message: string): Promise<{ count: number; lines: string[]; heldUntil?: Date }> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`feishu-merge:${tenantId}:${personId}:${mergeKey}`}, 0))`);
  const same = and(eq(notificationDeliveries.tenantId, tenantId), eq(notificationDeliveries.targetPersonId, personId), eq(notificationDeliveries.mergeKey, mergeKey));
  const now = new Date();
  // A delivery being sent leaves `queued` under its row lock, so a waiting one found here has not gone out.
  const [pending] = await tx.select({ id: notificationDeliveries.id, count: notificationDeliveries.mergedCount, lines: notificationDeliveries.mergedMessages, dueAt: moduleJobs.availableAt })
    .from(notificationDeliveries).leftJoin(moduleJobs, eq(moduleJobs.id, notificationDeliveries.jobId))
    .where(and(same, eq(notificationDeliveries.status, 'queued'), eq(notificationDeliveries.attemptCount, 0)))
    .orderBy(desc(notificationDeliveries.createdAt)).limit(1).for('update', { of: notificationDeliveries });
  if (pending) {
    await tx.update(notificationDeliveries).set({ status: 'cancelled', error: '已并入之后的飞书推送。', nextAttemptAt: null, updatedAt: now.toISOString() })
      .where(and(eq(notificationDeliveries.id, pending.id), eq(notificationDeliveries.tenantId, tenantId)));
    const dueAt = pending.dueAt ? new Date(pending.dueAt) : null;
    return { count: pending.count + 1, lines: [...pending.lines, message].slice(-MERGED_LINES_KEPT), ...(dueAt && dueAt > now ? { heldUntil: dueAt } : {}) };
  }
  const since = new Date(now.getTime() - FEISHU_MERGE_WINDOW_MS).toISOString();
  const [recent] = await tx.select({ at: notificationDeliveries.attemptedAt }).from(notificationDeliveries)
    .where(and(same, isNotNull(notificationDeliveries.attemptedAt), gt(notificationDeliveries.attemptedAt, since)))
    .orderBy(desc(notificationDeliveries.attemptedAt)).limit(1);
  return { count: 1, lines: [message], ...(recent?.at ? { heldUntil: new Date(new Date(recent.at).getTime() + FEISHU_MERGE_WINDOW_MS) } : {}) };
}
