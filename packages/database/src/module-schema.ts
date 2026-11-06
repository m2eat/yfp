import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import type { ModuleBindingChange, ModuleBlocker, ModuleDeploymentPreset, ModuleInvocationStamp, ModuleOperationKind, TenantModuleState } from '@yfp/contracts';
import { auditEvents, people, tenants } from './schema.js';

export const tenantModuleGraphs = pgTable('tenant_module_graphs', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  version: integer().notNull().default(0),
  preset: text().$type<ModuleDeploymentPreset | null>(),
  manifestHash: text('manifest_hash'),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  check('tenant_module_graph_version', sql`${table.version} >= 0`),
  check('tenant_module_graph_preset', sql`${table.preset} is null or ${table.preset} in ('standard','core','reports','without-work','without-business','custom')`),
  check('tenant_module_graph_initialized', sql`(${table.version} = 0 and ${table.preset} is null and ${table.manifestHash} is null) or (${table.version} > 0 and ${table.preset} is not null and ${table.manifestHash} is not null and ${table.manifestHash} ~ '^[a-f0-9]{64}$')`),
]);

export const tenantModuleBindings = pgTable('tenant_module_bindings', {
  tenantId: uuid('tenant_id').notNull().references(() => tenantModuleGraphs.tenantId),
  moduleId: text('module_id').notNull(),
  state: text().$type<TenantModuleState>().notNull().default('enabled'),
  epoch: integer().notNull().default(1),
  configurationVersion: integer('configuration_version').notNull().default(1),
  rowVersion: integer('row_version').notNull().default(1),
  installedVersion: text('installed_version').notNull(),
  contractVersion: integer('contract_version').notNull(),
  protected: boolean().notNull(),
  dependencies: text().array().notNull().default(sql`'{}'::text[]`),
  retiredAt: timestamp('retired_at', { withTimezone: true, mode: 'string' }),
  updatedBy: uuid('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.moduleId] }),
  foreignKey({ columns: [table.tenantId, table.updatedBy], foreignColumns: [people.tenantId, people.id] }),
  check('tenant_module_binding_identity', sql`${table.moduleId} ~ '^[a-z][a-z0-9-]*$' and length(${table.moduleId}) <= 100 and length(${table.installedVersion}) > 0`),
  check('tenant_module_binding_state', sql`${table.state} in ('not_provisioned','disabled','enabling','enabled','draining','maintenance')`),
  check('tenant_module_binding_versions', sql`${table.epoch} > 0 and ${table.configurationVersion} > 0 and ${table.rowVersion} > 0 and ${table.contractVersion} > 0`),
  check('tenant_module_binding_protected', sql`not ${table.protected} or (${table.state} = 'enabled' and ${table.retiredAt} is null)`),
  check('tenant_module_binding_retired', sql`${table.retiredAt} is null or ${table.state} = 'disabled'`),
  check('tenant_module_binding_no_self_dependency', sql`not (${table.moduleId} = any(${table.dependencies}))`),
  index('tenant_module_bindings_state_idx').on(table.moduleId, table.state),
]);

export const tenantModuleOperations = pgTable('tenant_module_operations', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenantModuleGraphs.tenantId),
  requestId: uuid('request_id').notNull().defaultRandom(),
  kind: text().$type<ModuleOperationKind>().notNull(),
  moduleId: text('module_id'),
  source: text().$type<'administrator' | 'bootstrap' | 'migration'>().notNull(),
  actorId: uuid('actor_id'),
  payloadHash: text('payload_hash'),
  manifestHash: text('manifest_hash').notNull(),
  status: text().$type<'succeeded' | 'failed'>().notNull(),
  expectedVersion: integer('expected_version').notNull(),
  beforeVersion: integer('before_version').notNull(),
  afterVersion: integer('after_version').notNull(),
  changedModuleIds: text('changed_module_ids').array().notNull().default(sql`'{}'::text[]`),
  blockers: jsonb().$type<ModuleBlocker[]>().notNull().default(sql`'[]'::jsonb`),
  changes: jsonb().$type<ModuleBindingChange[]>().notNull().default(sql`'[]'::jsonb`),
  auditEventId: uuid('audit_event_id').references(() => auditEvents.id),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.requestId),
  foreignKey({ columns: [table.tenantId, table.actorId], foreignColumns: [people.tenantId, people.id] }),
  check('tenant_module_operation_kind', sql`${table.kind} in ('provision','enable','disable','retire','close_admission')`),
  check('tenant_module_operation_target', sql`(${table.kind} in ('provision','close_admission') and ${table.moduleId} is null) or (${table.kind} in ('enable','disable','retire') and ${table.moduleId} is not null)`),
  check('tenant_module_operation_source', sql`${table.source} in ('administrator','bootstrap','migration')`),
  check('tenant_module_operation_actor', sql`(${table.source} = 'migration' and ${table.actorId} is null and ${table.auditEventId} is null and ${table.payloadHash} is null) or (${table.source} <> 'migration' and ${table.actorId} is not null and ${table.auditEventId} is not null and ${table.payloadHash} is not null and ${table.payloadHash} ~ '^[a-f0-9]{64}$')`),
  check('tenant_module_operation_manifest', sql`${table.manifestHash} ~ '^[a-f0-9]{64}$'`),
  check('tenant_module_operation_versions', sql`${table.expectedVersion} >= 0 and ${table.beforeVersion} >= 0 and ${table.afterVersion} >= ${table.beforeVersion} and ${table.afterVersion} - ${table.beforeVersion} <= 1`),
  check('tenant_module_operation_arrays', sql`jsonb_typeof(${table.blockers}) = 'array' and jsonb_typeof(${table.changes}) = 'array'`),
  check('tenant_module_operation_outcome', sql`(${table.status} = 'succeeded' and jsonb_array_length(${table.blockers}) = 0) or (${table.status} = 'failed' and jsonb_array_length(${table.blockers}) > 0 and ${table.beforeVersion} = ${table.afterVersion})`),
  index('tenant_module_operations_history_idx').on(table.tenantId, table.createdAt),
]);

export const moduleInvocations = pgTable('module_invocations', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  // Historical principal evidence; an FK would lock people before the caller's business rows.
  actorId: uuid('actor_id'),
  systemSource: text('system_source'),
  owner: text().notNull(),
  action: text().notNull(),
  authorizationVersion: integer('authorization_version').notNull(),
  jobId: uuid('job_id'),
  jobFence: integer('job_fence'),
  epochs: jsonb().$type<ModuleInvocationStamp[]>().notNull(),
  usedModuleIds: text('used_module_ids').array().notNull(),
  status: text().$type<'active' | 'completed' | 'failed' | 'invalidated'>().notNull().default('active'),
  failureCode: text('failure_code'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true, mode: 'string' }),
}, table => [
  check('module_invocation_authority', sql`(${table.actorId} is not null and ${table.systemSource} is null) or (${table.actorId} is null and ${table.systemSource} is not null and length(${table.systemSource}) between 1 and 100)`),
  check('module_invocation_job', sql`(${table.jobId} is null and ${table.jobFence} is null) or (${table.jobId} is not null and ${table.jobFence} is not null and ${table.jobFence} > 0)`),
  check('module_invocation_identity', sql`${table.owner} ~ '^[a-z][a-z0-9-]*$' and length(${table.owner}) <= 100 and length(${table.action}) between 1 and 200`),
  check('module_invocation_snapshot', sql`${table.authorizationVersion} > 0 and jsonb_typeof(${table.epochs}) = 'array' and jsonb_array_length(${table.epochs}) > 0 and cardinality(${table.usedModuleIds}) > 0 and ${table.owner} = any(${table.usedModuleIds})`),
  check('module_invocation_outcome', sql`(${table.status} = 'active' and ${table.completedAt} is null and ${table.failureCode} is null) or (${table.status} = 'completed' and ${table.completedAt} is not null and ${table.failureCode} is null) or (${table.status} in ('failed','invalidated') and ${table.completedAt} is not null and ${table.failureCode} is not null and length(${table.failureCode}) > 0)`),
  index('module_invocations_active_idx').on(table.tenantId, table.status),
]);
