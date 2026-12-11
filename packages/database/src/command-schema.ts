import { sql } from 'drizzle-orm';
import { check, foreignKey, index, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { ActivityChange, ChangeSetUndoResult, CommandActivityStatus, CommandVia, ResourceRef } from '@yfp/contracts';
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
  /**
   * The change set the activity belongs to (F2.1): an Agent run (its id) or one MCP tool call; a batch's items share
   * their batch's. Null for the person's own UI changes and automations, which are never undone as a set.
   */
  changeSetId: uuid('change_set_id'),
  /** The batch activity an item of a batch was recorded under. */
  batchActivityId: uuid('batch_activity_id'),
  /** What the command changed, field by field, as the actor saw it then; empty when only the summary says it. */
  changes: jsonb().$type<ActivityChange[]>(),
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
  check('command_activity_change_set', sql`${t.changeSetId} is null or ${t.via} in ('agent','mcp') or ${t.batchActivityId} is not null`),
  index('command_activities_actor_idx').on(t.tenantId, t.actorId, t.createdAt),
  index('command_activities_change_set_idx').on(t.tenantId, t.changeSetId),
  /** An item's operation history (`subject` names the item). */
  index('command_activities_subject_idx').on(t.tenantId, sql`(${t.subject}->>'type')`, sql`(${t.subject}->>'id')`),
]);

/**
 * A change set being, or having been, undone as a whole (F2.1). The row is the claim: inserting it is what stops the
 * same set from being undone twice, and it keeps the outcome to show again later.
 */
export const commandChangeSetUndos = pgTable('command_change_set_undos', {
  tenantId: uuid('tenant_id').notNull(),
  changeSetId: uuid('change_set_id').notNull(),
  actorId: uuid('actor_id').notNull(),
  status: text().$type<'undoing' | 'finished'>().notNull().default('undoing'),
  result: jsonb().$type<ChangeSetUndoResult>(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'string' }),
}, t => [
  primaryKey({ columns: [t.tenantId, t.changeSetId] }),
  check('command_change_set_undo_status', sql`${t.status} in ('undoing','finished')`),
  check('command_change_set_undo_result', sql`(${t.status} = 'finished') = (${t.result} is not null and ${t.finishedAt} is not null)`),
]);
