import {
  agentFiles, automationDigestItems, automationDueFirings, automationRuns, codeObservations, codeReviewDecisions, codeWebhookDeliveries, domainEventCursors, domainEventFailures, domainEvents, outboundWebhookDeliveries, type Runtime,
} from '@yfp/database';
import { and, inArray, lt, notExists, sql } from 'drizzle-orm';
import type { DomainEventDispatcher } from './domain-events.js';

/**
 * How long operational records are kept, in days. Business data, audit entries and command history are never purged;
 * of code evidence only superseded observations no review decision froze go.
 */
export const retentionDays = { domainEvents: 30, webhookDeliveries: 30, automationRuns: 90, eventFailures: 90, codeObservations: 30, agentFiles: 30 } as const;

const BATCH = 5000;
const DAY_MS = 86_400_000;

export type RetentionResult = Record<'domainEvents' | 'outboundDeliveries' | 'codeDeliveries' | 'automationRuns' | 'eventFailures' | 'codeObservations' | 'agentFiles', number>;

/** Daily cleanup of the event outbox, webhook delivery logs, automation run logs (with time-trigger firings and held reminders), given-up event failures, superseded code evidence and Agent-generated files. */
export class RetentionService {
  constructor(private readonly runtime: Runtime, private readonly dispatcher: DomainEventDispatcher) {}

  async purge(now = new Date()): Promise<RetentionResult> {
    const before = (days: number) => new Date(now.getTime() - days * DAY_MS).toISOString();
    const db = this.runtime.db;
    const result: RetentionResult = { domainEvents: 0, outboundDeliveries: 0, codeDeliveries: 0, automationRuns: 0, eventFailures: 0, codeObservations: 0, agentFiles: 0 };

    // Events go only once every registered subscriber has moved past them; a subscriber without a cursor holds everything.
    const names = this.dispatcher.subscriberNames();
    const cursors = names.length === 0 ? [] : await db.select().from(domainEventCursors).where(inArray(domainEventCursors.subscriber, names));
    if (names.length > 0 && cursors.length === names.length) {
      const slowest = cursors.reduce((low, cursor) => cursor.lastTxid < low.lastTxid || (cursor.lastTxid === low.lastTxid && cursor.lastId < low.lastId) ? cursor : low);
      const eventsBefore = before(retentionDays.domainEvents);
      for (;;) {
        const deleted = await db.delete(domainEvents).where(inArray(domainEvents.id, db.select({ id: domainEvents.id }).from(domainEvents).where(and(
          lt(domainEvents.occurredAt, eventsBefore),
          sql`(${domainEvents.txid}, ${domainEvents.id}) <= (${slowest.lastTxid}, ${slowest.lastId})`,
        )).limit(BATCH))).returning({ id: domainEvents.id });
        result.domainEvents += deleted.length;
        if (deleted.length < BATCH) break;
      }
    }

    // A delivery record guards against sending an event twice, so it stays while its event can still be dispatched.
    result.outboundDeliveries = (await db.delete(outboundWebhookDeliveries).where(and(
      lt(outboundWebhookDeliveries.attemptedAt, before(retentionDays.webhookDeliveries)),
      notExists(db.select({ id: domainEvents.id }).from(domainEvents).where(sql`${domainEvents.id} = ${outboundWebhookDeliveries.eventId}`)),
    )).returning({ id: outboundWebhookDeliveries.id })).length;
    result.codeDeliveries = (await db.delete(codeWebhookDeliveries).where(and(
      lt(codeWebhookDeliveries.receivedAt, before(retentionDays.webhookDeliveries)),
      inArray(codeWebhookDeliveries.status, ['processed', 'ignored', 'failed']),
    )).returning({ id: codeWebhookDeliveries.id })).length;
    result.automationRuns = (await db.delete(automationRuns).where(lt(automationRuns.startedAt, before(retentionDays.automationRuns)))
      .returning({ id: automationRuns.id })).length;
    // A time trigger only checks the moment due today, never one older than its longest repeat (60 days), so older
    // firings are no longer needed; nor are reminders older than that, delivered or not. Counted with the run logs.
    result.automationRuns += (await db.delete(automationDueFirings).where(lt(automationDueFirings.firedAt, before(retentionDays.automationRuns)))
      .returning({ id: automationDueFirings.id })).length;
    result.automationRuns += (await db.delete(automationDigestItems).where(lt(automationDigestItems.createdAt, before(retentionDays.automationRuns)))
      .returning({ id: automationDigestItems.id })).length;
    result.eventFailures = (await db.delete(domainEventFailures).where(lt(domainEventFailures.failedAt, before(retentionDays.eventFailures)))
      .returning({ eventId: domainEventFailures.eventId })).length;

    // The latest observation of a link is its current evidence, and one a decision references is that decision's frozen evidence.
    const observationsBefore = before(retentionDays.codeObservations);
    for (;;) {
      const deleted = await db.delete(codeObservations).where(inArray(codeObservations.id, db.select({ id: codeObservations.id }).from(codeObservations).where(and(
        lt(codeObservations.observedAt, observationsBefore),
        sql`${codeObservations.generation} < (select max(latest.generation) from code_observations latest
          where latest.tenant_id = ${codeObservations.tenantId} and latest.link_id = ${codeObservations.linkId})`,
        notExists(db.select({ id: codeReviewDecisions.id }).from(codeReviewDecisions).where(and(
          sql`${codeReviewDecisions.tenantId} = ${codeObservations.tenantId}`,
          sql`${codeReviewDecisions.evidence} @> jsonb_build_array(jsonb_build_object('observationId', ${codeObservations.id}::text))`,
        ))),
      )).limit(BATCH))).returning({ id: codeObservations.id });
      result.codeObservations += deleted.length;
      if (deleted.length < BATCH) break;
    }

    // Generated files are downloads, not records; the conversation keeps what was asked and answered.
    result.agentFiles = (await db.delete(agentFiles).where(lt(agentFiles.createdAt, before(retentionDays.agentFiles)))
      .returning({ id: agentFiles.id })).length;
    return result;
  }
}
