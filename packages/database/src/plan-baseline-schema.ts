import { sql } from 'drizzle-orm';
import { bigint, bigserial, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import type { PlanBaselineProject, PlanBaselineScope, PlanItemSnapshot } from '@yfp/contracts';
import { issues, people, projects, tenants } from './schema.js';

/** Immutable, approval-bound scope capture. */
export const planBaselines = pgTable('plan_baselines', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  scopeKey: text('scope_key').notNull(),
  version: integer().notNull(),
  previousBaselineId: uuid('previous_baseline_id'),
  scope: jsonb().$type<PlanBaselineScope>().notNull(),
  projects: jsonb().$type<PlanBaselineProject[]>().notNull(),
  contentHash: text('content_hash').notNull(),
  reason: text().notNull(),
  approvedBy: uuid('approved_by').notNull(),
  approvedAt: timestamp('approved_at', { withTimezone: true, mode: 'string' }).notNull(),
  itemCount: integer('item_count').notNull(),
  sourceWatermark: bigint('source_watermark', { mode: 'bigint' }).notNull().default(sql`0`),
  moduleEpoch: integer('module_epoch').notNull(),
}, table => [
  unique().on(table.tenantId, table.id),
  unique().on(table.tenantId, table.scopeKey, table.version),
  foreignKey({ columns: [table.tenantId, table.previousBaselineId], foreignColumns: [table.tenantId, table.id] }),
  foreignKey({ columns: [table.tenantId, table.approvedBy], foreignColumns: [people.tenantId, people.id] }),
  check('plan_baseline_version', sql`${table.version} > 0`),
  check('plan_baseline_hash', sql`${table.contentHash} ~ '^[a-f0-9]{64}$'`),
  check('plan_baseline_reason', sql`length(${table.reason}) between 1 and 2000`),
  check('plan_baseline_item_count', sql`${table.itemCount} >= 0`),
  check('plan_baseline_watermark', sql`${table.sourceWatermark} >= 0`),
  check('plan_baseline_module_epoch', sql`${table.moduleEpoch} > 0`),
  check('plan_baseline_scope', sql`jsonb_typeof(${table.scope}) = 'object'`),
  check('plan_baseline_projects', sql`jsonb_typeof(${table.projects}) = 'array'`),
]);

/** Immutable captured item state; issue deletion is intentionally retained-blocked. */
export const baselineItems = pgTable('baseline_items', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  baselineId: uuid('baseline_id').notNull(),
  issueId: uuid('issue_id').notNull(),
  snapshot: jsonb().$type<PlanItemSnapshot>().notNull(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.baselineId, table.issueId] }),
  foreignKey({ columns: [table.tenantId, table.baselineId], foreignColumns: [planBaselines.tenantId, planBaselines.id] }),
  foreignKey({ columns: [table.tenantId, table.issueId], foreignColumns: [issues.tenantId, issues.id] }),
  check('baseline_item_snapshot', sql`jsonb_typeof(${table.snapshot}) = 'object'`),
]);

/** Immutable, event-deduplicated plan history ordered by the database sequence. */
export const planChanges = pgTable('plan_changes', {
  id: uuid().defaultRandom().primaryKey(),
  sequence: bigserial({ mode: 'bigint' }).notNull(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  issueId: uuid('issue_id').notNull(),
  projectId: uuid('project_id').notNull(),
  sourceEventId: uuid('source_event_id').notNull(),
  action: text().notNull(),
  actorId: uuid('actor_id').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'string' }).notNull(),
  snapshot: jsonb().$type<PlanItemSnapshot>().notNull(),
}, table => [
  unique().on(table.tenantId, table.id),
  unique().on(table.tenantId, table.sourceEventId),
  foreignKey({ columns: [table.tenantId, table.issueId], foreignColumns: [issues.tenantId, issues.id] }),
  foreignKey({ columns: [table.tenantId, table.projectId], foreignColumns: [projects.tenantId, projects.id] }),
  foreignKey({ columns: [table.tenantId, table.actorId], foreignColumns: [people.tenantId, people.id] }),
  check('plan_change_action', sql`length(${table.action}) between 1 and 200`),
  check('plan_change_snapshot', sql`jsonb_typeof(${table.snapshot}) = 'object'`),
  index('plan_changes_issue_sequence_idx').on(table.tenantId, table.issueId, table.sequence),
]);
