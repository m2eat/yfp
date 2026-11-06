import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import type {
  DeploymentControlMode,
  DeploymentInstanceRole,
  DeploymentManifestEvidence,
  DeploymentReleaseStatus,
  DeploymentReleaseStepKind,
  DeploymentReleaseStepStatus,
} from '@yfp/contracts';

export const deploymentControls = pgTable('deployment_controls', {
  id: text().primaryKey().default('global'),
  mode: text().$type<DeploymentControlMode>().notNull().default('enrollment'),
  generation: integer().notNull().default(0),
  activeReleaseId: uuid('active_release_id'),
  pendingReleaseId: uuid('pending_release_id'),
  activeManifestHash: text('active_manifest_hash'),
  currentSchemaVersion: text('current_schema_version'),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  check('deployment_control_singleton', sql`${table.id} = 'global'`),
  check('deployment_control_generation', sql`${table.generation} >= 0`),
  check('deployment_control_mode', sql`${table.mode} in ('enrollment','active','maintenance')`),
  check('deployment_control_active', sql`(${table.mode} = 'enrollment' and ${table.activeReleaseId} is null and ${table.pendingReleaseId} is null and ${table.activeManifestHash} is null) or (${table.mode} = 'active' and ${table.activeReleaseId} is not null and ${table.activeManifestHash} is not null and ${table.pendingReleaseId} is null) or (${table.mode} = 'maintenance' and ${table.pendingReleaseId} is not null)`),
]);

export const deploymentManifests = pgTable('deployment_manifests', {
  hash: text().primaryKey(),
  preset: text().$type<DeploymentManifestEvidence['preset']>().notNull(),
  publisher: text().notNull(),
  source: text().notNull(),
  modules: jsonb().$type<DeploymentManifestEvidence['modules']>().notNull(),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  check('deployment_manifest_hash', sql`${table.hash} ~ '^[a-f0-9]{64}$'`),
  check('deployment_manifest_preset', sql`${table.preset} in ('standard','core','reports','without-work','without-business','custom')`),
  check('deployment_manifest_source', sql`${table.publisher} = 'yfp' and ${table.source} = 'builtin:yfp'`),
  check('deployment_manifest_modules', sql`jsonb_typeof(${table.modules}) = 'array' and jsonb_array_length(${table.modules}) > 0`),
]);

export const deploymentReleases = pgTable('deployment_releases', {
  id: uuid().defaultRandom().primaryKey(),
  requestId: uuid('request_id').notNull(),
  status: text().$type<DeploymentReleaseStatus>().notNull().default('draft'),
  strategy: text().$type<'maintenance'>().notNull().default('maintenance'),
  targetManifestHash: text('target_manifest_hash').notNull().references(() => deploymentManifests.hash),
  previousManifestHash: text('previous_manifest_hash'),
  removedModuleIds: text('removed_module_ids').array().notNull().default(sql`'{}'::text[]`),
  generation: integer(),
  operatorTenantId: uuid('operator_tenant_id').notNull(),
  operatorPersonId: uuid('operator_person_id').notNull(),
  summary: text().notNull(),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true, mode: 'string' }),
  activatedAt: timestamp('activated_at', { withTimezone: true, mode: 'string' }),
  failureCode: text('failure_code'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.requestId),
  check('deployment_release_status', sql`${table.status} in ('draft','reviewed','executing','active','failed','retired')`),
  check('deployment_release_strategy', sql`${table.strategy} = 'maintenance'`),
  check('deployment_release_generation', sql`${table.generation} is null or ${table.generation} > 0`),
  check('deployment_release_summary', sql`length(${table.summary}) between 1 and 500`),
  check('deployment_release_ids', sql`${table.operatorTenantId} is not null and ${table.operatorPersonId} is not null`),
  index('deployment_releases_created_idx').on(table.createdAt),
]);

export const deploymentReleaseSteps = pgTable('deployment_release_steps', {
  releaseId: uuid('release_id').notNull().references(() => deploymentReleases.id),
  kind: text().$type<DeploymentReleaseStepKind>().notNull(),
  status: text().$type<DeploymentReleaseStepStatus>().notNull().default('pending'),
  attempt: integer().notNull().default(0),
  executionToken: uuid('execution_token'),
  leaseUntil: timestamp('lease_until', { withTimezone: true, mode: 'string' }),
  failureCode: text('failure_code'),
  blockers: jsonb().$type<readonly { code: string; owner: string | null; tenantId: string | null; count: number; references: readonly string[] }[]>().notNull().default(sql`'[]'::jsonb`),
  startedAt: timestamp('started_at', { withTimezone: true, mode: 'string' }),
  completedAt: timestamp('completed_at', { withTimezone: true, mode: 'string' }),
}, table => [
  primaryKey({ columns: [table.releaseId, table.kind] }),
  check('deployment_release_step_kind', sql`${table.kind} in ('expand','migrate','activate','contract')`),
  check('deployment_release_step_status', sql`${table.status} in ('pending','running','completed','failed','blocked')`),
  check('deployment_release_step_attempt', sql`${table.attempt} >= 0`),
  check('deployment_release_step_lease', sql`(${table.status} = 'running' and ${table.executionToken} is not null and ${table.leaseUntil} is not null and ${table.completedAt} is null) or (${table.status} <> 'running' and ${table.executionToken} is null and ${table.leaseUntil} is null)`),
]);

export const deploymentInstances = pgTable('deployment_instances', {
  id: uuid().primaryKey(),
  role: text().$type<DeploymentInstanceRole>().notNull(),
  manifestHash: text('manifest_hash').notNull().references(() => deploymentManifests.hash),
  releaseId: uuid('release_id').references(() => deploymentReleases.id),
  generation: integer().notNull(),
  fence: integer().notNull().default(1),
  supportedContracts: jsonb('supported_contracts').$type<readonly { key: string; contractVersion: number; contractHash: string; queueName: string }[]>().notNull().default(sql`'[]'::jsonb`),
  heartbeatAt: timestamp('heartbeat_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  heartbeatUntil: timestamp('heartbeat_until', { withTimezone: true, mode: 'string' }).notNull(),
  readyAt: timestamp('ready_at', { withTimezone: true, mode: 'string' }),
  stoppedAt: timestamp('stopped_at', { withTimezone: true, mode: 'string' }),
}, table => [
  check('deployment_instance_role', sql`${table.role} in ('client','worker')`),
  check('deployment_instance_generation', sql`${table.generation} >= 0 and ${table.fence} > 0`),
  check('deployment_instance_manifest', sql`${table.manifestHash} ~ '^[a-f0-9]{64}$'`),
  check('deployment_instance_contracts', sql`jsonb_typeof(${table.supportedContracts}) = 'array'`),
  index('deployment_instances_liveness_idx').on(table.manifestHash, table.heartbeatUntil),
  index('deployment_instances_release_idx').on(table.releaseId, table.heartbeatUntil),
]);

export const deploymentArtifactTombstones = pgTable('deployment_artifact_tombstones', {
  moduleId: text('module_id').primaryKey(),
  source: text().notNull(),
  publisher: text().notNull(),
  removedManifestHash: text('removed_manifest_hash').notNull(),
  retiredReleaseId: uuid('retired_release_id').notNull().references(() => deploymentReleases.id),
  retiredAt: timestamp('retired_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  check('deployment_tombstone_module', sql`${table.moduleId} ~ '^[a-z][a-z0-9-]*$'`),
  check('deployment_tombstone_source', sql`${table.publisher} = 'yfp' and ${table.source} = 'builtin:yfp'`),
  check('deployment_tombstone_manifest', sql`${table.removedManifestHash} ~ '^[a-f0-9]{64}$'`),
]);

