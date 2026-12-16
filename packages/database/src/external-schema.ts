import { check, index, jsonb, pgTable, text, timestamp, integer, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { ExternalOperationAction, ExternalOperationSourceKind, ExternalOperationStatus, ExternalVerificationStatus, ModuleInvocationStamp } from '@yfp/contracts';
import { tenants } from './schema.js';

export const externalOperations = pgTable('external_operations', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  owner: text().notNull(), action: text().$type<ExternalOperationAction>().notNull(),
  contractVersion: integer('contract_version').notNull(), contractHash: text('contract_hash').notNull(),
  moduleVersion: text('module_version').notNull(), deploymentHash: text('deployment_hash').notNull(),
  provider: text().$type<'feishu'>().notNull().default('feishu'),
  providerAppId: text('provider_app_id').notNull(), providerTenantKey: text('provider_tenant_key').notNull(),
  sourceKind: text('source_kind').$type<ExternalOperationSourceKind>().notNull(), sourceId: uuid('source_id').notNull(),
  sourceOwner: text('source_owner').notNull(), sourceKey: text('source_key').notNull(),
  sourceInvocationId: uuid('source_invocation_id').notNull(), sourceJobId: uuid('source_job_id'), sourceJobFence: integer('source_job_fence'),
  sourceActorId: uuid('source_actor_id'), actorId: uuid('actor_id'), systemSource: text('system_source'),
  authorizationVersion: integer('authorization_version').notNull(), epochs: jsonb().$type<ModuleInvocationStamp[]>().notNull(),
  requiredModuleIds: text('required_module_ids').array().notNull(),
  request: jsonb().$type<Record<string, unknown>>().notNull(), requestHash: text('request_hash').notNull(),
  idempotencyKey: text('idempotency_key').notNull(), parentOperationId: uuid('parent_operation_id'),
  status: text().$type<ExternalOperationStatus>().notNull().default('unknown_external'), reason: text(),
  externalId: text('external_id'), responseCode: integer('response_code'), responseHash: text('response_hash'),
  authorizedAt: timestamp('authorized_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  settledAt: timestamp('settled_at', { withTimezone: true, mode: 'string' }),
  externalReadAt: timestamp('external_read_at', { withTimezone: true, mode: 'string' }),
  lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true, mode: 'string' }),
  verificationStatus: text('verification_status').$type<ExternalVerificationStatus>(), verificationReason: text('verification_reason'),
  projectedAt: timestamp('projected_at', { withTimezone: true, mode: 'string' }), projectionError: text('projection_error'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique('external_operation_source_action_unique').on(table.tenantId, table.sourceKind, table.sourceId, table.action),
  unique('external_operation_provider_key_unique').on(table.tenantId, table.providerAppId, table.providerTenantKey, table.action, table.idempotencyKey),
  index('external_operation_tenant_history_idx').on(table.tenantId, table.authorizedAt),
  index('external_operation_reference_idx').on(table.providerAppId, table.providerTenantKey, table.externalId),
  uniqueIndex('external_operation_message_reference_unique').on(table.providerAppId, table.providerTenantKey, table.externalId)
    .where(sql`${table.action} = 'feishu.message.create' and ${table.externalId} is not null`),
  index('external_operation_parent_idx').on(table.tenantId, table.parentOperationId),
  check('external_operation_identity', sql`${table.owner} in ('notifications','feishu') and ${table.sourceOwner} ~ '^[a-z][a-z0-9-]*$' and ${table.provider} = 'feishu' and length(${table.providerAppId}) between 1 and 200 and length(${table.providerTenantKey}) between 1 and 200 and length(${table.sourceKey}) between 1 and 500 and length(${table.idempotencyKey}) between 1 and 500`),
  check('external_operation_action', sql`${table.action} in ('feishu.message.create','feishu.message.update','feishu.image.create','feishu.file.create') and ${table.sourceKind} in ('notification_delivery','feishu_self_message','feishu_bot_reply','feishu_daily_digest') and (${table.sourceKind} not in ('feishu_self_message','feishu_bot_reply','feishu_daily_digest') or (${table.action} = 'feishu.message.create' and ${table.owner} = 'feishu')) and (${table.sourceKind} <> 'notification_delivery' or ${table.owner} = 'notifications') and (${table.action} <> 'feishu.message.update' or ${table.sourceKind} = 'notification_delivery')`),
  check('external_operation_authority', sql`(${table.actorId} is not null and ${table.systemSource} is null) or (${table.actorId} is null and ${table.systemSource} is not null and length(${table.systemSource}) between 1 and 100)`),
  check('external_operation_job', sql`(${table.sourceJobId} is null and ${table.sourceJobFence} is null) or (${table.sourceJobId} is not null and ${table.sourceJobFence} is not null and ${table.sourceJobFence} > 0)`),
  check('external_operation_snapshot', sql`${table.authorizationVersion} > 0 and ${table.contractVersion} > 0 and jsonb_typeof(${table.epochs}) = 'array' and jsonb_array_length(${table.epochs}) > 0 and cardinality(${table.requiredModuleIds}) > 0 and ${table.owner} = any(${table.requiredModuleIds}) and ${table.sourceOwner} = any(${table.requiredModuleIds}) and 'feishu' = any(${table.requiredModuleIds}) and jsonb_typeof(${table.request}) = 'object'`),
  check('external_operation_hashes', sql`${table.contractHash} ~ '^[a-f0-9]{64}$' and ${table.deploymentHash} ~ '^[a-f0-9]{64}$' and ${table.requestHash} ~ '^[a-f0-9]{64}$' and (${table.responseHash} is null or ${table.responseHash} ~ '^[a-f0-9]{64}$')`),
  check('external_operation_outcome', sql`(${table.status} = 'unknown_external' and ${table.settledAt} is null and ${table.externalId} is null) or (${table.status} = 'accepted' and ${table.settledAt} is not null and ${table.externalId} is not null and length(${table.externalId}) between 1 and 500 and ${table.reason} is null) or (${table.status} = 'rejected' and ${table.settledAt} is not null and ${table.externalId} is null and ${table.reason} is not null and length(${table.reason}) > 0)`),
  check('external_operation_receipt', sql`${table.externalReadAt} is null or (${table.status} = 'accepted' and ${table.action} = 'feishu.message.create')`),
  check('external_operation_verification', sql`(${table.verificationStatus} is null and ${table.lastVerifiedAt} is null and ${table.verificationReason} is null) or (${table.verificationStatus} is not null and ${table.verificationStatus} in ('verified','unavailable','deleted') and ${table.lastVerifiedAt} is not null and ${table.verificationReason} is not null)`),
  check('external_operation_projection', sql`(${table.projectedAt} is null or (${table.responseHash} is not null and ${table.projectionError} is null)) and (${table.projectionError} is null or (${table.responseHash} is not null and ${table.projectedAt} is null and length(${table.projectionError}) > 0))`),
]);

export const externalOperationReceipts = pgTable('external_operation_receipts', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  providerAppId: text('provider_app_id').notNull(), providerTenantKey: text('provider_tenant_key').notNull(),
  eventId: text('event_id').notNull(), messageId: text('message_id').notNull(), readerOpenId: text('reader_open_id').notNull(),
  readAt: timestamp('read_at', { withTimezone: true, mode: 'string' }).notNull(), receiptHash: text('receipt_hash').notNull(),
  operationId: uuid('operation_id'), receivedAt: timestamp('received_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique('external_receipt_provider_event_message_unique').on(table.providerAppId, table.providerTenantKey, table.eventId, table.messageId),
  index('external_receipt_reference_idx').on(table.tenantId, table.providerAppId, table.providerTenantKey, table.messageId),
  check('external_receipt_identity', sql`length(${table.providerAppId}) between 1 and 200 and length(${table.providerTenantKey}) between 1 and 200 and length(${table.eventId}) between 1 and 200 and length(${table.messageId}) between 1 and 500 and length(${table.readerOpenId}) between 1 and 200 and ${table.receiptHash} ~ '^[a-f0-9]{64}$'`),
]);

export type ExternalOperationRecord = typeof externalOperations.$inferSelect;
