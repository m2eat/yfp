import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
// Retired retention feature (ADR 0001): tables are frozen until the P1.6 cleanup migration.
type HistoryDisposition = 'retain' | 'sealed';
type RetentionReviewOperation = 'seal_history' | 'retire_owner' | 'cancel_inexecutable' | 'retire_external';
type RetentionReviewStatus = 'pending' | 'approved' | 'executed' | 'blocked' | 'cancelled';
type PurgePlanStatus = 'planned' | 'approved' | 'executing' | 'executed' | 'blocked' | 'cancelled' | 'failed';
import { people, tenants } from './schema.js';

export type RetentionBlocker = { code: string; count: number; references: string[] };
export type RetentionReviewPayload = { cancellation?: { proposalIds: string[]; previewIds: string[] } };

/** Absent rows mean the default: original owner qualification remains responsible for history. */
export const tenantHistoryPolicies = pgTable('tenant_history_policies', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  owner: text().$type<'work' | 'reports'>().notNull(),
  disposition: text().$type<HistoryDisposition>().notNull().default('retain'),
  policyVersion: integer('policy_version').notNull().default(1),
  sealedAt: timestamp('sealed_at', { withTimezone: true, mode: 'string' }),
  lastReviewId: uuid('last_review_id'),
  updatedBy: uuid('updated_by').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.owner] }),
  foreignKey({ columns: [table.tenantId, table.updatedBy], foreignColumns: [people.tenantId, people.id] }),
  check('tenant_history_policy_owner', sql`${table.owner} in ('work','reports')`),
  check('tenant_history_policy_disposition', sql`${table.disposition} in ('retain','sealed')`),
  check('tenant_history_policy_version', sql`${table.policyVersion} > 0`),
  check('tenant_history_policy_sealed', sql`(${table.disposition} = 'sealed' and ${table.sealedAt} is not null) or (${table.disposition} = 'retain' and ${table.sealedAt} is null)`),
]);

/** Review records bind an independently reviewable governance reason and exact metadata by hash. */
export const tenantRetentionReviews = pgTable('tenant_retention_reviews', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  requestId: uuid('request_id').notNull(),
  owner: text().$type<'work' | 'reports'>().notNull(),
  operation: text().$type<RetentionReviewOperation>().notNull(),
  status: text().$type<RetentionReviewStatus>().notNull().default('pending'),
  requestHash: text('request_hash').notNull(),
  reason: text().notNull(),
  payload: jsonb().$type<RetentionReviewPayload>().notNull().default(sql`'{}'::jsonb`),
  requesterId: uuid('requester_id').notNull(),
  approverId: uuid('approver_id'),
  policyVersion: integer('policy_version').notNull(),
  graphVersion: integer('graph_version').notNull(),
  authorizationVersion: integer('authorization_version').notNull(),
  rowVersion: integer('row_version').notNull().default(1),
  blockers: jsonb().$type<RetentionBlocker[]>().notNull().default(sql`'[]'::jsonb`),
  failureCode: text('failure_code'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  approvedAt: timestamp('approved_at', { withTimezone: true, mode: 'string' }),
  executedAt: timestamp('executed_at', { withTimezone: true, mode: 'string' }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true, mode: 'string' }),
}, table => [
  unique('tenant_retention_review_request_unique').on(table.tenantId, table.requestId),
  check('tenant_retention_review_reason', sql`length(${table.reason}) between 1 and 2000`),
  foreignKey({ columns: [table.tenantId, table.requesterId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [table.tenantId, table.approverId], foreignColumns: [people.tenantId, people.id] }),
  check('tenant_retention_review_owner', sql`${table.owner} in ('work','reports')`),
  check('tenant_retention_review_operation', sql`${table.operation} in ('seal_history','retire_owner','cancel_inexecutable','retire_external')`),
  check('tenant_retention_review_status', sql`${table.status} in ('pending','approved','executed','blocked','cancelled')`),
  check('tenant_retention_review_hash', sql`${table.requestHash} ~ '^[a-f0-9]{64}$'`),
  check('tenant_retention_review_versions', sql`${table.policyVersion} > 0 and ${table.graphVersion} >= 0 and ${table.authorizationVersion} > 0 and ${table.rowVersion} > 0`),
  check('tenant_retention_review_payload', sql`jsonb_typeof(${table.payload}) = 'object' and jsonb_typeof(${table.blockers}) = 'array'`),
  check('tenant_retention_review_failure', sql`(${table.status} = 'blocked' and ${table.failureCode} is not null) or (${table.status} <> 'blocked' and ${table.failureCode} is null)`),
  check('tenant_retention_review_approval', sql`(${table.status} = 'pending' and ${table.approverId} is null and ${table.approvedAt} is null and ${table.executedAt} is null and ${table.cancelledAt} is null) or (${table.status} = 'approved' and ${table.approverId} is not null and ${table.approvedAt} is not null and ${table.executedAt} is null and ${table.cancelledAt} is null) or (${table.status} = 'executed' and ${table.approverId} is not null and ${table.approvedAt} is not null and ${table.executedAt} is not null and ${table.cancelledAt} is null) or (${table.status} = 'blocked' and ${table.approverId} is not null and ${table.approvedAt} is not null and ${table.executedAt} is null and ${table.cancelledAt} is null) or (${table.status} = 'cancelled' and ${table.cancelledAt} is not null)`),
  index('tenant_retention_reviews_history_idx').on(table.tenantId, table.owner, table.createdAt),
]);

/** Retirement changes responsibility only; it deliberately never deletes owner data, roles, or credentials. */
export const tenantRetirementTombstones = pgTable('tenant_retirement_tombstones', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  owner: text().$type<'work' | 'reports'>().notNull(),
  historyDisposition: text('history_disposition').$type<HistoryDisposition>().notNull(),
  retirementReviewId: uuid('retirement_review_id').notNull().references(() => tenantRetentionReviews.id),
  retiredBy: uuid('retired_by').notNull(),
  externalDisposition: text('external_disposition').$type<'retained' | 'verified_settled'>().notNull().default('retained'),
  retiredAt: timestamp('retired_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.owner] }),
  foreignKey({ columns: [table.tenantId, table.retiredBy], foreignColumns: [people.tenantId, people.id] }),
  check('tenant_retirement_tombstone_owner', sql`${table.owner} in ('work','reports')`),
  check('tenant_retirement_tombstone_history', sql`${table.historyDisposition} = 'sealed'`),
  check('tenant_retirement_tombstone_external', sql`${table.externalDisposition} in ('retained','verified_settled')`),
]);

/** A purge plan binds exact tenant-owned IDs and disclosures before an independent approval. */
export const tenantPurgePlans = pgTable('tenant_purge_plans', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  requestId: uuid('request_id').notNull(),
  owner: text().$type<'work' | 'reports'>().notNull(),
  objectType: text('object_type').$type<'issue' | 'report'>().notNull(),
  objectIds: uuid('object_ids').array().notNull(),
  status: text().$type<PurgePlanStatus>().notNull().default('planned'),
  planHash: text('plan_hash').notNull(),
  requesterId: uuid('requester_id').notNull(),
  approverId: uuid('approver_id'),
  executorId: uuid('executor_id'),
  policyVersion: integer('policy_version').notNull(),
  graphVersion: integer('graph_version').notNull(),
  authorizationVersion: integer('authorization_version').notNull(),
  rowVersion: integer('row_version').notNull().default(1),
  rowCounts: jsonb('row_counts').$type<Record<string, number>>().notNull().default(sql`'{}'::jsonb`),
  objectVersions: jsonb('object_versions').$type<Record<string, number>>().notNull().default(sql`'{}'::jsonb`),
  blockers: jsonb().$type<RetentionBlocker[]>().notNull().default(sql`'[]'::jsonb`),
  disclosures: jsonb().$type<{ legalHoldAbsent: true; retentionBasis: string; backupRecoveryAcknowledged: true; irreversibleAcknowledged: true }>().notNull(),
  failureCode: text('failure_code'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  approvedAt: timestamp('approved_at', { withTimezone: true, mode: 'string' }),
  executedAt: timestamp('executed_at', { withTimezone: true, mode: 'string' }),
}, table => [
  unique('tenant_purge_plan_request_unique').on(table.tenantId, table.requestId),
  foreignKey({ columns: [table.tenantId, table.requesterId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [table.tenantId, table.approverId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [table.tenantId, table.executorId], foreignColumns: [people.tenantId, people.id] }),
  check('tenant_purge_plan_owner', sql`(${table.owner} = 'work' and ${table.objectType} = 'issue') or (${table.owner} = 'reports' and ${table.objectType} = 'report')`),
  check('tenant_purge_plan_status', sql`${table.status} in ('planned','approved','executing','executed','blocked','cancelled','failed')`),
  check('tenant_purge_plan_hash', sql`${table.planHash} ~ '^[a-f0-9]{64}$'`),
  check('tenant_purge_plan_scope', sql`cardinality(${table.objectIds}) between 1 and 100`),
  check('tenant_purge_plan_versions', sql`${table.policyVersion} > 0 and ${table.graphVersion} >= 0 and ${table.authorizationVersion} > 0 and ${table.rowVersion} > 0`),
  check('tenant_purge_plan_metadata', sql`jsonb_typeof(${table.rowCounts}) = 'object' and jsonb_typeof(${table.objectVersions}) = 'object' and jsonb_typeof(${table.blockers}) = 'array' and jsonb_typeof(${table.disclosures}) = 'object'`),
  check('tenant_purge_plan_approval', sql`(${table.status} = 'planned' and ${table.approverId} is null and ${table.executorId} is null and ${table.approvedAt} is null and ${table.executedAt} is null and ${table.failureCode} is null) or (${table.status} = 'approved' and ${table.approverId} is not null and ${table.approvedAt} is not null and ${table.executorId} is null and ${table.executedAt} is null and ${table.failureCode} is null) or (${table.status} = 'executing' and ${table.approverId} is not null and ${table.approvedAt} is not null and ${table.executorId} is not null and ${table.executedAt} is null and ${table.failureCode} is null) or (${table.status} = 'executed' and ${table.approverId} is not null and ${table.approvedAt} is not null and ${table.executorId} is not null and ${table.executedAt} is not null and ${table.failureCode} is null) or (${table.status} = 'blocked' and ${table.approverId} is not null and ${table.approvedAt} is not null and ${table.executorId} is null and ${table.executedAt} is null and ${table.failureCode} is not null) or (${table.status} in ('cancelled','failed') and ${table.executedAt} is null and ${table.failureCode} is not null)`),
  index('tenant_purge_plans_history_idx').on(table.tenantId, table.createdAt),
]);

/** Immutable receipt/tombstone for physical rows that were actually deleted. */
export const tenantPurgeReceipts = pgTable('tenant_purge_receipts', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  planId: uuid('plan_id').notNull().references(() => tenantPurgePlans.id),
  owner: text().$type<'work' | 'reports'>().notNull(),
  objectType: text('object_type').$type<'issue' | 'report'>().notNull(),
  objectIds: uuid('object_ids').array().notNull(),
  rowCounts: jsonb('row_counts').$type<Record<string, number>>().notNull(),
  planHash: text('plan_hash').notNull(),
  executedBy: uuid('executed_by').notNull(),
  executedAt: timestamp('executed_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique('tenant_purge_receipt_plan_unique').on(table.planId),
  foreignKey({ columns: [table.tenantId, table.executedBy], foreignColumns: [people.tenantId, people.id] }),
  check('tenant_purge_receipt_owner', sql`(${table.owner} = 'work' and ${table.objectType} = 'issue') or (${table.owner} = 'reports' and ${table.objectType} = 'report')`),
  check('tenant_purge_receipt_scope', sql`cardinality(${table.objectIds}) between 1 and 100`),
  check('tenant_purge_receipt_hash', sql`${table.planHash} ~ '^[a-f0-9]{64}$'`),
  check('tenant_purge_receipt_counts', sql`jsonb_typeof(${table.rowCounts}) = 'object'`),
  index('tenant_purge_receipts_history_idx').on(table.tenantId, table.executedAt),
]);
