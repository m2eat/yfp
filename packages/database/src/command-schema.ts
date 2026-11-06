import { sql } from 'drizzle-orm';
import { check, foreignKey, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { CommandVia, ResourceRef } from '@yfp/contracts';
import { people } from './schema.js';

/** One executed command and how to undo it; written in the same transaction as the business change. */
export const commandActivities = pgTable('command_activities', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  actorId: uuid('actor_id').notNull(),
  command: text().notNull(),
  via: text().$type<CommandVia>().notNull(),
  runId: uuid('run_id'),
  subject: jsonb().$type<ResourceRef>().notNull(),
  summary: text().notNull(),
  undo: jsonb().$type<Record<string, unknown>>(),
  undoneAt: timestamp('undone_at', { withTimezone: true, mode: 'string' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [
  foreignKey({ columns: [t.tenantId, t.actorId], foreignColumns: [people.tenantId, people.id] }),
  check('command_activity_via', sql`(${t.via} = 'ui' and ${t.runId} is null) or (${t.via} = 'agent' and ${t.runId} is not null)`),
  check('command_activity_undo', sql`${t.undoneAt} is null or ${t.undo} is not null`),
  index('command_activities_actor_idx').on(t.tenantId, t.actorId, t.createdAt),
]);
