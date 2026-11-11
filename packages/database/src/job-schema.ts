import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import type { ModuleInvocationStamp, ModuleJobKey, ModuleJobPurpose, ModuleJobStatus } from '@yfp/contracts';
import { tenants } from './schema.js';

export const moduleJobs = pgTable('module_jobs', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  key: text().$type<ModuleJobKey>().notNull(),
  owner: text().notNull(),
  action: text().notNull(),
  contractVersion: integer('contract_version').notNull(),
  contractHash: text('contract_hash').notNull(),
  moduleVersion: text('module_version').notNull(),
  deploymentHash: text('deployment_hash').notNull(),
  queueName: text('queue_name').notNull(),
  purpose: text().$type<ModuleJobPurpose>().notNull(),
  // Principal/source pointers are evidence; FK locks must not precede business locks.
  actorId: uuid('actor_id'),
  systemSource: text('system_source'),
  sourceOwner: text('source_owner').notNull(),
  sourceKey: text('source_key').notNull(),
  sourceInvocationId: uuid('source_invocation_id').notNull(),
  sourceActorId: uuid('source_actor_id'),
  parentJobId: uuid('parent_job_id'),
  authorizationVersion: integer('authorization_version').notNull(),
  epochs: jsonb().$type<ModuleInvocationStamp[]>().notNull(),
  requiredModuleIds: text('required_module_ids').array().notNull(),
  payload: jsonb().$type<Record<string, unknown>>().notNull(),
  payloadHash: text('payload_hash').notNull(),
  dedupeKey: text('dedupe_key').notNull(),
  status: text().$type<ModuleJobStatus>().notNull().default('queued'),
  reason: text(),
  transportId: uuid('transport_id'),
  availableAt: timestamp('available_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  attempt: integer().notNull().default(0),
  failureCount: integer('failure_count').notNull().default(0),
  fence: integer().notNull().default(0),
  workerId: uuid('worker_id'),
  leaseToken: uuid('lease_token'),
  leaseUntil: timestamp('lease_until', { withTimezone: true, mode: 'string' }),
  currentInvocationId: uuid('current_invocation_id'),
  brokerRetryCount: integer('broker_retry_count'),
  finalizedAt: timestamp('finalized_at', { withTimezone: true, mode: 'string' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true, mode: 'string' }),
}, table => [
  unique().on(table.tenantId, table.key, table.dedupeKey),
  check('module_job_identity', sql`${table.owner} ~ '^[a-z][a-z0-9-]*$' and ${table.sourceOwner} ~ '^[a-z][a-z0-9-]*$' and length(${table.action}) between 1 and 100 and length(${table.key}) between 1 and 100 and length(${table.queueName}) between 1 and 100 and length(${table.moduleVersion}) between 1 and 200`),
  check('module_job_hashes', sql`${table.contractHash} ~ '^[a-f0-9]{64}$' and ${table.payloadHash} ~ '^[a-f0-9]{64}$' and ${table.deploymentHash} ~ '^[a-f0-9]{64}$'`),
  check('module_job_authority', sql`(${table.actorId} is not null and ${table.systemSource} is null) or (${table.actorId} is null and ${table.systemSource} is not null and length(${table.systemSource}) between 1 and 100)`),
  check('module_job_source', sql`length(${table.sourceKey}) between 1 and 500 and length(${table.dedupeKey}) between 1 and 500`),
  check('module_job_versions', sql`${table.contractVersion} > 0 and ${table.authorizationVersion} > 0 and ${table.attempt} >= 0 and ${table.failureCount} >= 0 and ${table.fence} >= ${table.attempt} and (${table.brokerRetryCount} is null or ${table.brokerRetryCount} >= 0)`),
  check('module_job_snapshot', sql`jsonb_typeof(${table.epochs}) = 'array' and jsonb_array_length(${table.epochs}) > 0 and cardinality(${table.requiredModuleIds}) > 0 and ${table.owner} = any(${table.requiredModuleIds}) and ${table.sourceOwner} = any(${table.requiredModuleIds}) and jsonb_typeof(${table.payload}) = 'object'`),
  check('module_job_purpose', sql`${table.purpose} in ('ordinary','schedule','cleanup')`),
  check('module_job_status', sql`${table.status} in ('queued','running','retry_wait','completed','failed','cancelled','quarantined')`),
  check('module_job_lease', sql`(${table.status} = 'running' and ${table.leaseToken} is not null and ${table.leaseUntil} is not null and ${table.workerId} is not null and ${table.currentInvocationId} is not null and ${table.transportId} is not null and ${table.brokerRetryCount} is not null and ${table.attempt} > 0) or (${table.status} <> 'running' and ${table.leaseToken} is null and ${table.leaseUntil} is null)`),
  check('module_job_completion', sql`(${table.status} in ('queued','running','retry_wait') and ${table.completedAt} is null and ${table.finalizedAt} is null) or (${table.status} = 'completed' and ${table.completedAt} is not null and ${table.reason} is null) or (${table.status} in ('failed','cancelled','quarantined') and ${table.completedAt} is not null and ${table.reason} is not null and length(${table.reason}) > 0)`),
  index('module_jobs_tenant_history_idx').on(table.tenantId, table.createdAt),
  index('module_jobs_route_pending_idx').on(table.queueName, table.status, table.availableAt),
  index('module_jobs_lease_idx').on(table.status, table.leaseUntil),
]);

export const moduleJobQuarantines = pgTable('module_job_quarantines', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').references(() => tenants.id),
  jobId: uuid('job_id'),
  transportId: uuid('transport_id').notNull(),
  queueName: text('queue_name').notNull(),
  reason: text().notNull(),
  payload: jsonb().$type<unknown>(),
  payloadHash: text('payload_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.queueName, table.transportId),
  check('module_job_quarantine_reason', sql`length(${table.reason}) > 0 and length(${table.queueName}) > 0 and ${table.payloadHash} ~ '^[a-f0-9]{64}$'`),
  index('module_job_quarantine_tenant_idx').on(table.tenantId, table.createdAt),
]);

/**
 * The last wake of each scheduled job, shared by every tenant of the deployment: when it started and finished,
 * how it went and a one-line summary. A worker that stops waking a job shows up as a stale `startedAt`.
 */
export const scheduledJobTicks = pgTable('scheduled_job_ticks', {
  key: text().$type<ModuleJobKey>().primaryKey(),
  startedAt: timestamp('started_at', { withTimezone: true, mode: 'string' }).notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'string' }),
  status: text().$type<'running' | 'succeeded' | 'failed'>().notNull(),
  detail: text().notNull().default(''),
  error: text(),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  lastSucceededAt: timestamp('last_succeeded_at', { withTimezone: true, mode: 'string' }),
}, table => [check('scheduled_job_ticks_status', sql`${table.status} in ('running','succeeded','failed')`)]);

/** Per-organization settings of built-in scheduled jobs; a job without a row uses its defaults. */
export const scheduledJobSettings = pgTable('scheduled_job_settings', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  key: text().$type<ModuleJobKey>().notNull(),
  enabled: boolean().notNull().default(true),
  /** Local hour the job starts at, for jobs that run once a day. */
  hour: integer(),
  rowVersion: integer('row_version').notNull().default(1),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.key] }),
  check('scheduled_job_settings_hour', sql`${table.hour} is null or ${table.hour} between 0 and 23`),
]);
