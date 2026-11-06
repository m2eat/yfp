import { sql } from 'drizzle-orm';
import { bigint, bigserial, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export type DomainEventSubject = { owner: string; type: string; id: string };
export type DomainEventVia = 'ui' | 'agent' | 'automation' | 'webhook' | 'system';

/**
 * Outbox of business facts, written in the same transaction as the change. `txid` lets the dispatcher read only
 * events of transactions that have finished, so a slow transaction can never be skipped.
 */
export const domainEvents = pgTable('domain_events', {
  id: bigserial({ mode: 'number' }).primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  txid: bigint({ mode: 'number' }).notNull().default(sql`(pg_current_xact_id()::text::bigint)`),
  type: text().notNull(),
  subject: jsonb().$type<DomainEventSubject>().notNull(),
  actorId: uuid('actor_id'),
  via: text().$type<DomainEventVia>().notNull(),
  payload: jsonb().$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  index('domain_events_order_idx').on(table.txid, table.id),
  index('domain_events_tenant_idx').on(table.tenantId, table.occurredAt),
]);

/** Each subscriber's position in the event order, and the event it is stuck on. */
export const domainEventCursors = pgTable('domain_event_cursors', {
  subscriber: text().primaryKey(),
  lastTxid: bigint('last_txid', { mode: 'number' }).notNull().default(0),
  lastId: bigint('last_id', { mode: 'number' }).notNull().default(0),
  failures: integer().notNull().default(0),
  lastError: text('last_error'),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
});

/** Events a subscriber gave up on after repeated failures, kept for inspection. */
export const domainEventFailures = pgTable('domain_event_failures', {
  subscriber: text().notNull(),
  eventId: bigint('event_id', { mode: 'number' }).notNull(),
  error: text().notNull(),
  failedAt: timestamp('failed_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [index('domain_event_failures_idx').on(table.subscriber, table.failedAt)]);
