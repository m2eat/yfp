import { sql } from 'drizzle-orm';
import { bigserial, boolean, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { CodeEvidenceSnapshot, CodePlatformId, CodeRepository, CodeRequiredCheck } from '@yfp/contracts';
import { issues, people, projects, tenants } from './schema.js';

export type CodeDecisionEvidenceReference = {
  linkId: string;
  connectionId: string;
  observationId: string;
  connectionName: string;
  provider: CodePlatformId;
  number: number;
  targetBranch: string;
  requiredChecks: CodeRequiredCheck[];
  checksExemptionReason: string;
};

/** Tenant-owned repository credentials and immutable provider identity. */
export const codeConnections = pgTable('code_connections', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  projectId: uuid('project_id').notNull(),
  provider: text().$type<CodePlatformId>().notNull(),
  name: text().notNull(),
  instanceUrl: text('instance_url').notNull(),
  repository: text().notNull(),
  credentialEncrypted: text('credential_encrypted').notNull(),
  readerIds: uuid('reader_ids').array().notNull(),
  targetBranch: text('target_branch').notNull(),
  requiredChecks: jsonb('required_checks').$type<CodeRequiredCheck[]>().notNull().default(sql`'[]'::jsonb`),
  checksExemptionReason: text('checks_exemption_reason').notNull().default(''),
  repositoryInfo: jsonb('repository_info').$type<CodeRepository | null>(),
  enabled: boolean().notNull().default(true),
  rowVersion: integer('row_version').notNull().default(1),
  checkedAt: timestamp('checked_at', { withTimezone: true, mode: 'string' }),
  checkError: text('check_error'),
  /** Shared secret for incoming webhooks, encrypted like the access token; null until webhooks are set up. */
  webhookSecretEncrypted: text('webhook_secret_encrypted'),
  /** Move linked work items when their PR opens (author is the assignee) — off by default. */
  autoAdvance: boolean('auto_advance').notNull().default(false),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.id),
  foreignKey({ columns: [table.tenantId], foreignColumns: [tenants.id], name: 'code_connections_tenant_fk' }),
  foreignKey({ columns: [table.tenantId, table.projectId], foreignColumns: [projects.tenantId, projects.id], name: 'code_connections_project_fk' }),
  foreignKey({ columns: [table.tenantId, table.createdBy], foreignColumns: [people.tenantId, people.id], name: 'code_connections_creator_fk' }),
  check('code_connection_provider', sql`${table.provider} in ('github','gitlab','gitea')`),
  check('code_connection_name', sql`length(${table.name}) between 1 and 200`),
  check('code_connection_instance_url', sql`length(${table.instanceUrl}) between 1 and 2048`),
  check('code_connection_repository', sql`length(${table.repository}) between 1 and 500`),
  check('code_connection_readers', sql`cardinality(${table.readerIds}) between 1 and 500`),
  check('code_connection_target_branch', sql`length(${table.targetBranch}) between 1 and 500`),
  check('code_connection_required_checks', sql`jsonb_typeof(${table.requiredChecks}) = 'array'`),
  check('code_connection_checks_policy', sql`(jsonb_array_length(${table.requiredChecks}) > 0 and length(${table.checksExemptionReason}) = 0)
    or (jsonb_array_length(${table.requiredChecks}) = 0 and length(${table.checksExemptionReason}) between 1 and 2000)`),
  check('code_connection_repository_info', sql`${table.repositoryInfo} is null or jsonb_typeof(${table.repositoryInfo}) = 'object'`),
  check('code_connection_version', sql`${table.rowVersion} > 0`),
  index('code_connections_project_idx').on(table.tenantId, table.projectId),
]);

/** A link persists across removal; refresh state is mutable but every captured provider fact is immutable. */
export const codePullLinks = pgTable('code_pull_links', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  issueId: uuid('issue_id').notNull(),
  connectionId: uuid('connection_id').notNull(),
  number: integer().notNull(),
  active: boolean().notNull().default(true),
  linkedAt: timestamp('linked_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  linkedBy: uuid('linked_by').notNull(),
  removedAt: timestamp('removed_at', { withTimezone: true, mode: 'string' }),
  removedBy: uuid('removed_by'),
  removalReason: text('removal_reason'),
  refreshGeneration: integer('refresh_generation').notNull().default(0),
  observationGeneration: integer('observation_generation').notNull().default(0),
  lastError: text('last_error'),
  lastObservedAt: timestamp('last_observed_at', { withTimezone: true, mode: 'string' }),
}, table => [
  unique().on(table.tenantId, table.id),
  foreignKey({ columns: [table.tenantId], foreignColumns: [tenants.id], name: 'code_pull_links_tenant_fk' }),
  foreignKey({ columns: [table.tenantId, table.issueId], foreignColumns: [issues.tenantId, issues.id], name: 'code_pull_links_issue_fk' }),
  foreignKey({ columns: [table.tenantId, table.connectionId], foreignColumns: [codeConnections.tenantId, codeConnections.id], name: 'code_pull_links_connection_fk' }),
  foreignKey({ columns: [table.tenantId, table.linkedBy], foreignColumns: [people.tenantId, people.id], name: 'code_pull_links_linked_by_fk' }),
  foreignKey({ columns: [table.tenantId, table.removedBy], foreignColumns: [people.tenantId, people.id], name: 'code_pull_links_removed_by_fk' }),
  check('code_pull_link_number', sql`${table.number} > 0`),
  check('code_pull_link_generation', sql`${table.refreshGeneration} >= ${table.observationGeneration} and ${table.observationGeneration} >= 0`),
  check('code_pull_link_removal', sql`(${table.active} and ${table.removedAt} is null and ${table.removedBy} is null and ${table.removalReason} is null)
    or (not ${table.active} and ${table.removedAt} is not null and ${table.removedBy} is not null and length(${table.removalReason}) between 1 and 2000)`),
  uniqueIndex('code_pull_links_active_identity_unique').on(table.tenantId, table.issueId, table.connectionId, table.number).where(sql`${table.active}`),
  index('code_pull_links_issue_idx').on(table.tenantId, table.issueId, table.active),
]);

/** Provider observations are append-only evidence, fenced by a per-link generation. */
export const codeObservations = pgTable('code_observations', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  linkId: uuid('link_id').notNull(),
  generation: integer().notNull(),
  connectionVersion: integer('connection_version').notNull(),
  snapshot: jsonb().$type<CodeEvidenceSnapshot>().notNull(),
  contentHash: text('content_hash').notNull(),
  observedAt: timestamp('observed_at', { withTimezone: true, mode: 'string' }).notNull(),
  observedBy: uuid('observed_by').notNull(),
}, table => [
  unique().on(table.tenantId, table.id),
  unique().on(table.tenantId, table.linkId, table.generation),
  foreignKey({ columns: [table.tenantId], foreignColumns: [tenants.id], name: 'code_observations_tenant_fk' }),
  foreignKey({ columns: [table.tenantId, table.linkId], foreignColumns: [codePullLinks.tenantId, codePullLinks.id], name: 'code_observations_link_fk' }),
  foreignKey({ columns: [table.tenantId, table.observedBy], foreignColumns: [people.tenantId, people.id], name: 'code_observations_observed_by_fk' }),
  check('code_observation_generation', sql`${table.generation} > 0`),
  check('code_observation_connection_version', sql`${table.connectionVersion} > 0`),
  check('code_observation_hash', sql`${table.contentHash} ~ '^[a-f0-9]{64}$'`),
  check('code_observation_snapshot', sql`jsonb_typeof(${table.snapshot}) = 'object'`),
  index('code_observations_link_idx').on(table.tenantId, table.linkId, table.generation),
]);

/** Local technical review and business acceptance decisions remain immutable even after evidence changes. */
export const codeReviewDecisions = pgTable('code_review_decisions', {
  id: uuid().defaultRandom().primaryKey(),
  sequence: bigserial({ mode: 'number' }).notNull(),
  tenantId: uuid('tenant_id').notNull(),
  issueId: uuid('issue_id').notNull(),
  kind: text().$type<'approved' | 'changes_requested' | 'accepted'>().notNull(),
  actorId: uuid('actor_id').notNull(),
  issueVersion: integer('issue_version').notNull(),
  contentHash: text('content_hash').notNull(),
  evidence: jsonb().$type<CodeDecisionEvidenceReference[]>().notNull(),
  reason: text().notNull(),
  acknowledgedLimitations: boolean('acknowledged_limitations').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.id),
  foreignKey({ columns: [table.tenantId], foreignColumns: [tenants.id], name: 'code_review_decisions_tenant_fk' }),
  foreignKey({ columns: [table.tenantId, table.issueId], foreignColumns: [issues.tenantId, issues.id], name: 'code_review_decisions_issue_fk' }),
  foreignKey({ columns: [table.tenantId, table.actorId], foreignColumns: [people.tenantId, people.id], name: 'code_review_decisions_actor_fk' }),
  check('code_review_decision_kind', sql`${table.kind} in ('approved','changes_requested','accepted')`),
  check('code_review_decision_issue_version', sql`${table.issueVersion} > 0`),
  check('code_review_decision_hash', sql`${table.contentHash} ~ '^[a-f0-9]{64}$'`),
  check('code_review_decision_reason', sql`length(${table.reason}) between 1 and 6000`),
  check('code_review_decision_evidence', sql`jsonb_typeof(${table.evidence}) = 'array' and jsonb_array_length(${table.evidence}) between 1 and 100`),
  index('code_review_decisions_issue_sequence_idx').on(table.tenantId, table.issueId, table.sequence),
]);

/** Incoming webhook deliveries, one per provider delivery id, kept for inspection and replay. */
export const codeWebhookDeliveries = pgTable('code_webhook_deliveries', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  connectionId: uuid('connection_id').notNull(),
  deliveryId: text('delivery_id').notNull(),
  event: text().notNull(),
  action: text(),
  pullNumber: integer('pull_number'),
  payload: jsonb().$type<Record<string, unknown>>().notNull(),
  status: text().$type<'received' | 'processed' | 'ignored' | 'failed'>().notNull().default('received'),
  result: text(),
  receivedAt: timestamp('received_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  processedAt: timestamp('processed_at', { withTimezone: true, mode: 'string' }),
}, table => [
  unique().on(table.tenantId, table.id),
  unique('code_webhook_deliveries_identity').on(table.connectionId, table.deliveryId),
  foreignKey({ columns: [table.tenantId, table.connectionId], foreignColumns: [codeConnections.tenantId, codeConnections.id], name: 'code_webhook_deliveries_connection_fk' }),
  check('code_webhook_delivery_status', sql`${table.status} in ('received','processed','ignored','failed')`),
  index('code_webhook_deliveries_recent_idx').on(table.tenantId, table.connectionId, table.receivedAt),
]);
