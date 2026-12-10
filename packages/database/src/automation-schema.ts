import { sql } from 'drizzle-orm';
import { bigint, boolean, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { AutomationAction, AutomationConditions, AutomationTrigger } from '@yfp/contracts';
import { people, projects } from './schema.js';

/** A rule that runs as its owner: a trigger (schedule or events), optional conditions and one to five actions run in order. */
export const automations = pgTable('automations', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  ownerId: uuid('owner_id').notNull(),
  name: text().notNull(),
  projectId: uuid('project_id'),
  trigger: jsonb().$type<AutomationTrigger>().notNull(),
  conditions: jsonb().$type<AutomationConditions>().notNull(),
  actions: jsonb().$type<AutomationAction[]>().notNull(),
  enabled: boolean().notNull().default(true),
  pausedReason: text('paused_reason'),
  /** The administrator who stopped this automation; while set, its owner cannot turn it back on. */
  lockedBy: uuid('locked_by'),
  nextRunAt: timestamp('next_run_at', { withTimezone: true, mode: 'string' }),
  lastRunAt: timestamp('last_run_at', { withTimezone: true, mode: 'string' }),
  failures: integer().notNull().default(0),
  /** The Agent conversation that collects this automation's Agent runs. */
  sessionId: uuid('session_id'),
  rowVersion: integer('row_version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  foreignKey({ columns: [table.tenantId, table.ownerId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [table.tenantId, table.projectId], foreignColumns: [projects.tenantId, projects.id] }),
  foreignKey({ columns: [table.tenantId, table.lockedBy], foreignColumns: [people.tenantId, people.id] }),
  index('automations_due_idx').on(table.enabled, table.nextRunAt),
  index('automations_owner_idx').on(table.tenantId, table.ownerId),
  check('automations_actions', sql`jsonb_typeof(${table.actions}) = 'array' and jsonb_array_length(${table.actions}) between 1 and 5`),
]);

export const automationRuns = pgTable('automation_runs', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  automationId: uuid('automation_id').notNull().references(() => automations.id, { onDelete: 'cascade' }),
  trigger: text().$type<'schedule' | 'event' | 'manual'>().notNull(),
  eventId: bigint('event_id', { mode: 'number' }),
  /** The Agent run this started; the row stays `running` until that run settles. */
  runId: uuid('run_id'),
  status: text().$type<'running' | 'succeeded' | 'failed' | 'cancelled' | 'skipped'>().notNull(),
  detail: text().notNull().default(''),
  startedAt: timestamp('started_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  check('automation_runs_status', sql`${table.status} in ('running','succeeded','failed','cancelled','skipped')`),
  index('automation_runs_recent_idx').on(table.automationId, table.startedAt),
  index('automation_runs_agent_run_idx').on(table.runId).where(sql`${table.runId} is not null`),
]);
