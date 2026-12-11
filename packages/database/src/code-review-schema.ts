import { sql } from 'drizzle-orm';
import { bigserial, boolean, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { CodeEvidenceSnapshot, CodePlatformId, CodePullEventKind, CodeRepository, CodeRequiredCheck } from '@yfp/contracts';
import { issues, people, projects, tenants } from './schema.js';

export type CodeDecisionEvidenceReference = {
  linkId: string;
  connectionId: string;
  observationId: string;
  connectionName: string;
  provider: CodePlatformId;
  number: number;
  /** The one branch required before delivery branches; references frozen since carry `deliveryBranches`. */
  targetBranch?: string;
  deliveryBranches?: string[];
  requiredChecks: CodeRequiredCheck[];
  checksExemptionReason: string;
};

/**
 * A code platform instance the organization admin registered: address, optional shared token and one webhook secret
 * for every repository on it. Project connections pick an instance and copy its provider and address.
 */
export const codePlatformInstances = pgTable('code_platform_instances', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  provider: text().$type<CodePlatformId>().notNull(),
  name: text().notNull(),
  instanceUrl: text('instance_url').notNull(),
  /** Organization token, encrypted; null when projects must bring their own. */
  credentialEncrypted: text('credential_encrypted'),
  /** Lets project connections without their own token read with the organization token. */
  shareCredential: boolean('share_credential').notNull().default(false),
  webhookSecretEncrypted: text('webhook_secret_encrypted'),
  enabled: boolean().notNull().default(true),
  rowVersion: integer('row_version').notNull().default(1),
  checkedAt: timestamp('checked_at', { withTimezone: true, mode: 'string' }),
  checkedAccount: text('checked_account'),
  checkError: text('check_error'),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.id),
  unique('code_platform_instances_identity').on(table.tenantId, table.provider, table.instanceUrl),
  foreignKey({ columns: [table.tenantId], foreignColumns: [tenants.id], name: 'code_platform_instances_tenant_fk' }),
  foreignKey({ columns: [table.tenantId, table.createdBy], foreignColumns: [people.tenantId, people.id], name: 'code_platform_instances_creator_fk' }),
  check('code_platform_instance_provider', sql`${table.provider} in ('github','gitlab','gitea')`),
  check('code_platform_instance_name', sql`length(${table.name}) between 1 and 200`),
  check('code_platform_instance_url', sql`length(${table.instanceUrl}) between 1 and 2048`),
  check('code_platform_instance_share', sql`not ${table.shareCredential} or ${table.credentialEncrypted} is not null`),
  check('code_platform_instance_version', sql`${table.rowVersion} > 0`),
]);

/**
 * A repository on an instance, identified by the platform's own id so renames and transfers keep connections and
 * assignments. Rows created from a name alone get that id once a read of the repository supplies it.
 */
export const codeRepositories = pgTable('code_repositories', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  instanceId: uuid('instance_id').notNull(),
  /** The platform's repository id (GitHub/Gitea repository id, GitLab project id); null until first read. */
  externalId: text('external_id'),
  /** Current `owner/name`, updated when the platform reports a rename. */
  name: text().notNull(),
  url: text(),
  defaultBranch: text('default_branch'),
  syncedAt: timestamp('synced_at', { withTimezone: true, mode: 'string' }),
  syncError: text('sync_error'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.id),
  foreignKey({ columns: [table.tenantId, table.instanceId], foreignColumns: [codePlatformInstances.tenantId, codePlatformInstances.id], name: 'code_repositories_instance_fk' }),
  check('code_repository_name', sql`length(${table.name}) between 1 and 500`),
  uniqueIndex('code_repositories_external_identity').on(table.tenantId, table.instanceId, table.externalId).where(sql`${table.externalId} is not null`),
  index('code_repositories_name_idx').on(table.tenantId, table.instanceId, sql`lower(${table.name})`),
]);

/**
 * A repository the organization admin assigned to a project on an instance. Only assigned repositories may be read
 * with the instance's shared organization token; connections with their own token need no assignment.
 */
export const codeRepositoryAssignments = pgTable('code_repository_assignments', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  instanceId: uuid('instance_id').notNull(),
  repositoryId: uuid('repository_id').notNull(),
  /** The repository's name when it was assigned; the repository row holds the current one. */
  repository: text().notNull(),
  projectId: uuid('project_id').notNull(),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  foreignKey({ columns: [table.tenantId, table.instanceId], foreignColumns: [codePlatformInstances.tenantId, codePlatformInstances.id], name: 'code_repository_assignments_instance_fk' }),
  foreignKey({ columns: [table.tenantId, table.repositoryId], foreignColumns: [codeRepositories.tenantId, codeRepositories.id], name: 'code_repository_assignments_repository_fk' }),
  foreignKey({ columns: [table.tenantId, table.projectId], foreignColumns: [projects.tenantId, projects.id], name: 'code_repository_assignments_project_fk' }),
  foreignKey({ columns: [table.tenantId, table.createdBy], foreignColumns: [people.tenantId, people.id], name: 'code_repository_assignments_creator_fk' }),
  check('code_repository_assignment_repository', sql`length(${table.repository}) between 1 and 500`),
  uniqueIndex('code_repository_assignments_identity').on(table.tenantId, table.repositoryId, table.projectId),
  index('code_repository_assignments_project_idx').on(table.tenantId, table.projectId),
]);

/** Tenant-owned repository credentials and immutable provider identity. */
export const codeConnections = pgTable('code_connections', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  projectId: uuid('project_id').notNull(),
  instanceId: uuid('instance_id').notNull(),
  repositoryId: uuid('repository_id').notNull(),
  provider: text().$type<CodePlatformId>().notNull(),
  name: text().notNull(),
  instanceUrl: text('instance_url').notNull(),
  /** The repository's name when connected; reads use the repository row's current name. */
  repository: text().notNull(),
  /** Empty when the connection reads with its instance's shared organization token. */
  credentialEncrypted: text('credential_encrypted').notNull(),
  readerIds: uuid('reader_ids').array().notNull(),
  /** Branches (exact names or `*` patterns) a merged PR counts as delivered into; empty means any branch. */
  deliveryBranches: text('delivery_branches').array().notNull().default(sql`'{}'::text[]`),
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
  foreignKey({ columns: [table.tenantId, table.instanceId], foreignColumns: [codePlatformInstances.tenantId, codePlatformInstances.id], name: 'code_connections_instance_fk' }),
  foreignKey({ columns: [table.tenantId, table.repositoryId], foreignColumns: [codeRepositories.tenantId, codeRepositories.id], name: 'code_connections_repository_fk' }),
  foreignKey({ columns: [table.tenantId, table.createdBy], foreignColumns: [people.tenantId, people.id], name: 'code_connections_creator_fk' }),
  check('code_connection_provider', sql`${table.provider} in ('github','gitlab','gitea')`),
  check('code_connection_name', sql`length(${table.name}) between 1 and 200`),
  check('code_connection_instance_url', sql`length(${table.instanceUrl}) between 1 and 2048`),
  check('code_connection_repository', sql`length(${table.repository}) between 1 and 500`),
  check('code_connection_readers', sql`cardinality(${table.readerIds}) between 1 and 500`),
  check('code_connection_delivery_branches', sql`cardinality(${table.deliveryBranches}) <= 20`),
  check('code_connection_required_checks', sql`jsonb_typeof(${table.requiredChecks}) = 'array'`),
  // No checks and no reason: checks not configured yet. No checks with a reason: explicitly exempt.
  check('code_connection_checks_policy', sql`(jsonb_array_length(${table.requiredChecks}) > 0 and length(${table.checksExemptionReason}) = 0)
    or (jsonb_array_length(${table.requiredChecks}) = 0 and length(${table.checksExemptionReason}) between 0 and 2000)`),
  check('code_connection_repository_info', sql`${table.repositoryInfo} is null or jsonb_typeof(${table.repositoryInfo}) = 'object'`),
  check('code_connection_version', sql`${table.rowVersion} > 0`),
  index('code_connections_project_idx').on(table.tenantId, table.projectId),
  index('code_connections_instance_idx').on(table.tenantId, table.instanceId),
  index('code_connections_repository_idx').on(table.tenantId, table.repositoryId),
]);

/**
 * One row per PR (GitLab merge request) of a connected repository, linked to work items or not. Webhooks, polling
 * and refreshes keep it current from platform reads; fields stay null until the first read.
 */
export const codePullRequests = pgTable('code_pull_requests', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  repositoryId: uuid('repository_id').notNull(),
  number: integer().notNull(),
  url: text(),
  title: text(),
  authorLogin: text('author_login'),
  authorPersonId: uuid('author_person_id'),
  headBranch: text('head_branch'),
  baseBranch: text('base_branch'),
  headSha: text('head_sha'),
  draft: boolean().notNull().default(false),
  state: text().$type<'open' | 'closed' | 'merged'>(),
  openedAt: timestamp('opened_at', { withTimezone: true, mode: 'string' }),
  mergedAt: timestamp('merged_at', { withTimezone: true, mode: 'string' }),
  closedAt: timestamp('closed_at', { withTimezone: true, mode: 'string' }),
  mergeCommitSha: text('merge_commit_sha'),
  syncedAt: timestamp('synced_at', { withTimezone: true, mode: 'string' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.id),
  unique('code_pull_requests_identity').on(table.tenantId, table.repositoryId, table.number),
  foreignKey({ columns: [table.tenantId, table.repositoryId], foreignColumns: [codeRepositories.tenantId, codeRepositories.id], name: 'code_pull_requests_repository_fk' }),
  foreignKey({ columns: [table.tenantId, table.authorPersonId], foreignColumns: [people.tenantId, people.id], name: 'code_pull_requests_author_fk' }),
  check('code_pull_request_number', sql`${table.number} > 0`),
  check('code_pull_request_state', sql`${table.state} is null or ${table.state} in ('open','closed','merged')`),
  index('code_pull_requests_state_idx').on(table.tenantId, table.repositoryId, table.state),
]);

/**
 * A PR's timeline, derived by comparing successive reads of the PR (and, for linked PRs, its reviews and checks).
 * Facts with a platform timestamp keep it; changes only seen between two reads are dated when they were seen.
 */
export const codePullEvents = pgTable('code_pull_events', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  pullRequestId: uuid('pull_request_id').notNull(),
  kind: text().$type<CodePullEventKind>().notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'string' }).notNull(),
  actorLogin: text('actor_login'),
  actorPersonId: uuid('actor_person_id'),
  sha: text(),
  detail: jsonb().$type<Record<string, string | null>>().notNull().default({}),
  source: text().$type<'webhook' | 'refresh'>().notNull(),
  dedupeKey: text('dedupe_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique('code_pull_events_dedupe').on(table.tenantId, table.pullRequestId, table.dedupeKey),
  foreignKey({ columns: [table.tenantId, table.pullRequestId], foreignColumns: [codePullRequests.tenantId, codePullRequests.id], name: 'code_pull_events_pull_fk' }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.actorPersonId], foreignColumns: [people.tenantId, people.id], name: 'code_pull_events_actor_fk' }),
  check('code_pull_event_kind', sql`${table.kind} in ('opened','ready','pushed','review_submitted','checks_changed','merged','closed','reopened','retitled')`),
  check('code_pull_event_source', sql`${table.source} in ('webhook','refresh')`),
  index('code_pull_events_timeline_idx').on(table.tenantId, table.pullRequestId, table.occurredAt),
]);

/**
 * A pushed commit whose message names a work item of a project connected to the repository. Informational: taken
 * from the signed push event without reading the platform, never part of any admission rule.
 */
export const codeCommitRefs = pgTable('code_commit_refs', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  repositoryId: uuid('repository_id').notNull(),
  issueId: uuid('issue_id').notNull(),
  sha: text().notNull(),
  branch: text().notNull(),
  summary: text().notNull(),
  url: text(),
  authorLogin: text('author_login'),
  authorName: text('author_name'),
  authorPersonId: uuid('author_person_id'),
  committedAt: timestamp('committed_at', { withTimezone: true, mode: 'string' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique('code_commit_refs_identity').on(table.tenantId, table.repositoryId, table.sha, table.issueId),
  foreignKey({ columns: [table.tenantId, table.repositoryId], foreignColumns: [codeRepositories.tenantId, codeRepositories.id], name: 'code_commit_refs_repository_fk' }),
  foreignKey({ columns: [table.tenantId, table.issueId], foreignColumns: [issues.tenantId, issues.id], name: 'code_commit_refs_issue_fk' }),
  foreignKey({ columns: [table.tenantId, table.authorPersonId], foreignColumns: [people.tenantId, people.id], name: 'code_commit_refs_author_fk' }),
  index('code_commit_refs_issue_idx').on(table.tenantId, table.issueId, table.committedAt),
]);

/** A link persists across removal; refresh state is mutable but every captured provider fact is immutable. */
export const codePullLinks = pgTable('code_pull_links', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  issueId: uuid('issue_id').notNull(),
  connectionId: uuid('connection_id').notNull(),
  pullRequestId: uuid('pull_request_id').notNull(),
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
  foreignKey({ columns: [table.tenantId, table.pullRequestId], foreignColumns: [codePullRequests.tenantId, codePullRequests.id], name: 'code_pull_links_pull_request_fk' }),
  foreignKey({ columns: [table.tenantId, table.linkedBy], foreignColumns: [people.tenantId, people.id], name: 'code_pull_links_linked_by_fk' }),
  foreignKey({ columns: [table.tenantId, table.removedBy], foreignColumns: [people.tenantId, people.id], name: 'code_pull_links_removed_by_fk' }),
  check('code_pull_link_number', sql`${table.number} > 0`),
  check('code_pull_link_generation', sql`${table.refreshGeneration} >= ${table.observationGeneration} and ${table.observationGeneration} >= 0`),
  check('code_pull_link_removal', sql`(${table.active} and ${table.removedAt} is null and ${table.removedBy} is null and ${table.removalReason} is null)
    or (not ${table.active} and ${table.removedAt} is not null and ${table.removedBy} is not null and length(${table.removalReason}) between 1 and 2000)`),
  uniqueIndex('code_pull_links_active_identity_unique').on(table.tenantId, table.issueId, table.connectionId, table.number).where(sql`${table.active}`),
  index('code_pull_links_issue_idx').on(table.tenantId, table.issueId, table.active),
  index('code_pull_links_pull_request_idx').on(table.tenantId, table.pullRequestId),
]);

/**
 * Provider observations are append-only evidence, fenced by a per-link generation. The latest one per link is
 * current; a refresh seeing unchanged content confirms it rather than adding a copy, and superseded ones no review
 * decision froze are purged by retention.
 */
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

/**
 * Incoming webhook deliveries, one per provider delivery id and connection, kept for inspection and replay. Deliveries
 * to an instance webhook carry the instance; one naming no connected repository is kept without a connection.
 */
export const codeWebhookDeliveries = pgTable('code_webhook_deliveries', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  connectionId: uuid('connection_id'),
  instanceId: uuid('instance_id'),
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
  foreignKey({ columns: [table.tenantId, table.instanceId], foreignColumns: [codePlatformInstances.tenantId, codePlatformInstances.id], name: 'code_webhook_deliveries_instance_fk' }),
  check('code_webhook_delivery_status', sql`${table.status} in ('received','processed','ignored','failed')`),
  check('code_webhook_delivery_target', sql`${table.connectionId} is not null or ${table.instanceId} is not null`),
  uniqueIndex('code_webhook_deliveries_unrouted_identity').on(table.instanceId, table.deliveryId).where(sql`${table.connectionId} is null`),
  index('code_webhook_deliveries_recent_idx').on(table.tenantId, table.connectionId, table.receivedAt),
  index('code_webhook_deliveries_instance_recent_idx').on(table.tenantId, table.instanceId, table.receivedAt),
]);
