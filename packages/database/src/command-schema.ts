import { sql } from 'drizzle-orm';
import { check, foreignKey, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { CommandActivityStatus, CommandVia, ResourceRef } from '@yfp/contracts';
import { people } from './schema.js';

/** One executed command and how to undo it; written in the same transaction as the business change. */
export const commandActivities = pgTable('command_activities', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  actorId: uuid('actor_id').notNull(),
  command: text().notNull(),
  via: text().$type<CommandVia>().notNull(),
  status: text().$type<CommandActivityStatus>().notNull().default('executed'),
  runId: uuid('run_id'),
  /** The external client (MCP, F1.5) and the access token it called with. */
  clientName: text('client_name'),
  accessTokenId: uuid('access_token_id'),
  subject: jsonb().$type<ResourceRef>().notNull(),
  summary: text().notNull(),
  undo: jsonb().$type<Record<string, unknown>>(),
  /** Validated command input kept only while a confirmation is pending. */
  input: jsonb().$type<Record<string, unknown>>(),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }),
  decidedAt: timestamp('decided_at', { withTimezone: true, mode: 'string' }),
  undoneAt: timestamp('undone_at', { withTimezone: true, mode: 'string' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [
  foreignKey({ columns: [t.tenantId, t.actorId], foreignColumns: [people.tenantId, people.id] }),
  check('command_activity_via', sql`(${t.via} in ('ui','automation','mcp') and ${t.runId} is null) or (${t.via} = 'agent' and ${t.runId} is not null)`),
  check('command_activity_client', sql`(${t.via} = 'mcp') = (${t.clientName} is not null and ${t.accessTokenId} is not null)`),
  check('command_activity_undo', sql`${t.undoneAt} is null or ${t.undo} is not null`),
  check('command_activity_status', sql`${t.status} in ('executed','pending','confirming','rejected','expired')`),
  check('command_activity_pending', sql`${t.status} not in ('pending','confirming') or (${t.input} is not null and ${t.expiresAt} is not null)`),
  index('command_activities_actor_idx').on(t.tenantId, t.actorId, t.createdAt),
  /** An item's operation history (`subject` names the item). */
  index('command_activities_subject_idx').on(t.tenantId, sql`(${t.subject}->>'type')`, sql`(${t.subject}->>'id')`),
]);
