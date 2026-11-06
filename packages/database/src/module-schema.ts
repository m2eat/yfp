import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { ModuleInvocationStamp } from '@yfp/contracts';
import { tenants } from './schema.js';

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
