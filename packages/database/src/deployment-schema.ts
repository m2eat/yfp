import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { DeploymentInstanceRole, DeploymentManifestEvidence } from '@yfp/contracts';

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

export const deploymentInstances = pgTable('deployment_instances', {
  id: uuid().primaryKey(),
  role: text().$type<DeploymentInstanceRole>().notNull(),
  manifestHash: text('manifest_hash').notNull().references(() => deploymentManifests.hash),
  fence: integer().notNull().default(1),
  supportedContracts: jsonb('supported_contracts').$type<readonly { key: string; contractVersion: number; contractHash: string; queueName: string }[]>().notNull().default(sql`'[]'::jsonb`),
  heartbeatAt: timestamp('heartbeat_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  heartbeatUntil: timestamp('heartbeat_until', { withTimezone: true, mode: 'string' }).notNull(),
  readyAt: timestamp('ready_at', { withTimezone: true, mode: 'string' }),
  stoppedAt: timestamp('stopped_at', { withTimezone: true, mode: 'string' }),
}, table => [
  check('deployment_instance_role', sql`${table.role} in ('client','worker')`),
  check('deployment_instance_fence', sql`${table.fence} > 0`),
  check('deployment_instance_manifest', sql`${table.manifestHash} ~ '^[a-f0-9]{64}$'`),
  check('deployment_instance_contracts', sql`jsonb_typeof(${table.supportedContracts}) = 'array'`),
  index('deployment_instances_liveness_idx').on(table.manifestHash, table.heartbeatUntil),
]);
