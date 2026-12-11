import { sql } from 'drizzle-orm';
import { bigint, bigserial, boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

export type DomainEventSubject = { owner: string; type: string; id: string };
export type DomainEventVia = 'ui' | 'agent' | 'automation' | 'mcp' | 'webhook' | 'system';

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

/** Organization-configured endpoints that receive domain events as signed JSON. */
export const outboundWebhooks = pgTable('outbound_webhooks', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  name: text().notNull(),
  url: text().notNull(),
  secretEncrypted: text('secret_encrypted').notNull(),
  /** Event types or prefixes (`work.*`, `*`). */
  eventTypes: text('event_types').array().notNull(),
  enabled: boolean().notNull().default(true),
  rowVersion: integer('row_version').notNull().default(1),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [index('outbound_webhooks_tenant_idx').on(table.tenantId)]);

/** One attempt per webhook and event; a delivered pair is never sent again. */
export const outboundWebhookDeliveries = pgTable('outbound_webhook_deliveries', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  webhookId: uuid('webhook_id').notNull().references(() => outboundWebhooks.id, { onDelete: 'cascade' }),
  eventId: bigint('event_id', { mode: 'number' }).notNull(),
  eventType: text('event_type').notNull(),
  status: text().$type<'delivered' | 'failed'>().notNull(),
  httpStatus: integer('http_status'),
  error: text(),
  attempts: integer().notNull().default(1),
  attemptedAt: timestamp('attempted_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  uniqueIndex('outbound_webhook_deliveries_identity').on(table.webhookId, table.eventId),
  index('outbound_webhook_deliveries_recent_idx').on(table.tenantId, table.webhookId, table.attemptedAt),
]);
