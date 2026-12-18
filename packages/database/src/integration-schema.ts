import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import type { NotificationSource } from '@yfp/contracts';
import { notifications, people, projects, tenants } from './schema.js';
export const directorySyncStates = pgTable('directory_sync_states', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  jobId: uuid('job_id'),
  appId: text('app_id'),
  status: text().$type<'never' | 'queued' | 'running' | 'succeeded' | 'incomplete' | 'failed' | 'not_configured'>().notNull().default('never'),
  coverageComplete: boolean('coverage_complete').notNull().default(false),
  scopeDepartmentIds: text('scope_department_ids').array().notNull().default(sql`'{}'::text[]`),
  scopeUserIds: text('scope_user_ids').array().notNull().default(sql`'{}'::text[]`),
  observedDepartments: integer('observed_departments').notNull().default(0),
  observedUsers: integer('observed_users').notNull().default(0),
  error: text(),
  lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true, mode: 'string' }),
  lastSuccessAt: timestamp('last_success_at', { withTimezone: true, mode: 'string' }),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  check('directory_sync_status', sql`${table.status} in ('never','queued','running','succeeded','incomplete','failed','not_configured')`),
]);

export const directoryProfiles = pgTable('directory_profiles', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  personId: uuid('person_id').notNull(),
  providerTenantKey: text('provider_tenant_key').notNull(),
  appId: text('app_id').notNull(),
  feishuUserId: text('feishu_user_id').notNull(),
  openId: text('open_id').notNull(),
  displayName: text('display_name').notNull(),
  jobTitle: text('job_title').notNull().default(''),
  avatarUrl: text('avatar_url'),
  departmentIds: text('department_ids').array().notNull().default(sql`'{}'::text[]`),
  leaderUserId: text('leader_user_id'),
  employmentStatus: text('employment_status').$type<'active' | 'inactive' | 'unknown'>().notNull().default('unknown'),
  sourceUpdatedAt: timestamp('source_updated_at', { withTimezone: true, mode: 'string' }),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.providerTenantKey, table.appId, table.feishuUserId),
  unique().on(table.tenantId, table.personId, table.appId),
  foreignKey({ columns: [table.tenantId, table.personId], foreignColumns: [people.tenantId, people.id] }),
  check('directory_profile_employment_status', sql`${table.employmentStatus} in ('active','inactive','unknown')`),
]);

export const feishuChatSyncStates = pgTable('feishu_chat_sync_states', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  jobId: uuid('job_id'),
  appId: text('app_id'),
  status: text().$type<'never' | 'queued' | 'running' | 'succeeded' | 'failed' | 'not_configured'>().notNull().default('never'),
  error: text(),
  lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true, mode: 'string' }),
  lastSuccessAt: timestamp('last_success_at', { withTimezone: true, mode: 'string' }),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  check('feishu_chat_sync_status', sql`${table.status} in ('never','queued','running','succeeded','failed','not_configured')`),
]);

export const feishuChats = pgTable('feishu_chats', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  appId: text('app_id').notNull(),
  chatId: text('chat_id').notNull(),
  name: text().notNull(),
  chatMode: text('chat_mode').$type<'group' | 'topic'>().notNull().default('group'),
  botVisible: boolean('bot_visible').notNull().default(true),
  active: boolean().notNull().default(true),
  lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.appId, table.chatId),
  foreignKey({ columns: [table.tenantId], foreignColumns: [tenants.id] }),
  check('feishu_chat_mode', sql`${table.chatMode} in ('group','topic')`),
]);

export const projectChatBindings = pgTable('project_chat_bindings', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  projectId: uuid('project_id').notNull(),
  appId: text('app_id').notNull(),
  chatId: text('chat_id').notNull(),
  purpose: text().$type<'coordination' | 'milestone' | 'review'>().notNull(),
  allowedEventKinds: text('allowed_event_kinds').array().notNull(),
  enabled: boolean().notNull().default(true),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.projectId, table.chatId),
  foreignKey({ columns: [table.tenantId, table.projectId], foreignColumns: [projects.tenantId, projects.id] }),
  foreignKey({ columns: [table.tenantId, table.createdBy], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [table.tenantId, table.appId, table.chatId], foreignColumns: [feishuChats.tenantId, feishuChats.appId, feishuChats.chatId] }),
  check('project_chat_binding_purpose', sql`${table.purpose} in ('coordination','milestone','review')`),
  check('project_chat_binding_events', sql`array_length(${table.allowedEventKinds}, 1) between 1 and 4 and ${table.allowedEventKinds} <@ array['milestone','review_requested','blocked','manual']::text[]`),
]);

export const notificationPreviews = pgTable('notification_previews', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  createdBy: uuid('created_by').notNull(),
  source: jsonb().$type<NotificationSource>().notNull(),
  moduleEpochs: jsonb('module_epochs').$type<Record<string, number>>(),
  action: text().$type<'open' | 'respond_assignment' | 'review'>(),
  content: text().notNull(),
  contentHash: text('content_hash').notNull(),
  confirmationHash: text('confirmation_hash').notNull(),
  attachmentIds: uuid('attachment_ids').array().notNull().default(sql`'{}'::uuid[]`),
  attachmentNames: text('attachment_names').array().notNull().default(sql`'{}'::text[]`),
  personIds: uuid('person_ids').array().notNull().default(sql`'{}'::uuid[]`),
  bindingIds: uuid('binding_ids').array().notNull().default(sql`'{}'::uuid[]`),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true, mode: 'string' }),
  status: text().$type<'ready' | 'confirmed' | 'expired' | 'cancelled'>().notNull().default('ready'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  foreignKey({ columns: [table.tenantId, table.createdBy], foreignColumns: [people.tenantId, people.id] }),
  check('notification_preview_source_object', sql`jsonb_typeof(${table.source}) = 'object'`),
  check('notification_preview_epochs', sql`${table.moduleEpochs} is null or jsonb_typeof(${table.moduleEpochs}) = 'object'`),
  check('notification_preview_action', sql`${table.action} is null or ${table.action} in ('open','respond_assignment','review')`),
  check('notification_preview_status', sql`${table.status} in ('ready','confirmed','expired','cancelled')`),
  check('notification_preview_attachments', sql`cardinality(${table.attachmentIds}) = cardinality(${table.attachmentNames}) and cardinality(${table.attachmentIds}) <= 10`),
  check('notification_preview_hashes', sql`${table.contentHash} ~ '^[a-f0-9]{64}$' and ${table.confirmationHash} ~ '^[a-f0-9]{64}$'`),
]);

export const notificationDeliveries = pgTable('notification_deliveries', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  jobId: uuid('job_id'),
  notificationId: uuid('notification_id'),
  source: jsonb().$type<NotificationSource>().notNull(),
  eventKey: text('event_key').notNull(),
  deliveryPart: text('delivery_part').notNull().default('message'),
  initiatedBy: uuid('initiated_by'),
  sourceAttachmentId: uuid('source_attachment_id'),
  targetType: text('target_type').$type<'person' | 'group'>().notNull(),
  targetKey: text('target_key').notNull(),
  targetPersonId: uuid('target_person_id'),
  bindingId: uuid('binding_id'),
  content: text().notNull(),
  contentHash: text('content_hash').notNull(),
  action: text().$type<'open' | 'respond_assignment' | 'review' | 'accept_review' | 'pass_handoff'>(),
  sendUuid: text('send_uuid').notNull(),
  status: text().$type<'queued' | 'accepted' | 'not_configured' | 'failed' | 'unknown_external' | 'cancelled' | 'expired'>().notNull().default('queued'),
  attemptCount: integer('attempt_count').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, mode: 'string' }),
  attemptedAt: timestamp('attempted_at', { withTimezone: true, mode: 'string' }),
  acceptedAt: timestamp('accepted_at', { withTimezone: true, mode: 'string' }),
  externalId: text('external_id'),
  error: text(),
  /**
   * What later notices about the same thing may be folded into while this delivery waits to go out (per person and
   * work item); null when nothing merges into it.
   */
  mergeKey: text('merge_key'),
  /** How many notices this delivery carries, and the latest few of their lines. */
  mergedCount: integer('merged_count').notNull().default(1),
  mergedMessages: text('merged_messages').array().notNull().default(sql`'{}'::text[]`),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.eventKey, table.targetType, table.targetKey, table.deliveryPart),
  index('notification_deliveries_merge_idx').on(table.tenantId, table.targetPersonId, table.mergeKey).where(sql`${table.mergeKey} is not null`),
  check('notification_delivery_merged', sql`${table.mergedCount} >= 1 and cardinality(${table.mergedMessages}) <= 5`),
  foreignKey({ columns: [table.notificationId], foreignColumns: [notifications.id] }),
  foreignKey({ columns: [table.tenantId, table.initiatedBy], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [table.tenantId, table.targetPersonId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [table.bindingId], foreignColumns: [projectChatBindings.id] }),
  check('notification_delivery_source_object', sql`jsonb_typeof(${table.source}) = 'object'`),
  check('notification_delivery_target_type', sql`(${table.targetType} = 'person' and ${table.targetPersonId} is not null and ${table.bindingId} is null) or (${table.targetType} = 'group' and ${table.targetPersonId} is null and ${table.bindingId} is not null)`),
  check('notification_delivery_part', sql`(${table.deliveryPart} = 'message' and ${table.sourceAttachmentId} is null) or (${table.deliveryPart} like 'attachment:%' and ${table.sourceAttachmentId} is not null and ${table.initiatedBy} is not null and ${table.targetType} = 'person')`),
  check('notification_delivery_action', sql`${table.action} is null or ${table.action} in ('open','respond_assignment','review','accept_review','pass_handoff')`),
  check('notification_delivery_status', sql`${table.status} in ('queued','accepted','not_configured','failed','unknown_external','cancelled','expired')`),
  check('notification_delivery_hash', sql`${table.contentHash} ~ '^[a-f0-9]{64}$'`),
  check('notification_delivery_uuid', sql`length(${table.sendUuid}) between 1 and 50`),
  index('notification_deliveries_pending_idx').on(table.status, table.nextAttemptAt),
]);

export const notificationTargetRates = pgTable('notification_target_rates', {
  tenantId: uuid('tenant_id').notNull(),
  targetType: text('target_type').$type<'person' | 'group'>().notNull(),
  targetKey: text('target_key').notNull(),
  availableAt: timestamp('available_at', { withTimezone: true, mode: 'string' }).notNull(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.targetType, table.targetKey] }),
  check('notification_target_rate_type', sql`${table.targetType} in ('person','group')`),
]);

export const feishuCallbackEvents = pgTable('feishu_callback_events', {
  eventId: text('event_id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  jobId: uuid('job_id'),
  personId: uuid('person_id').notNull(),
  operatorOpenId: text('operator_open_id').notNull(),
  deliveryId: uuid('delivery_id').notNull().references(() => notificationDeliveries.id),
  action: text().notNull(),
  objectId: uuid('object_id').notNull(),
  objectVersion: integer('object_version').notNull(),
  status: text().$type<'queued' | 'processing' | 'accepted' | 'rejected'>().notNull().default('queued'),
  error: text(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  foreignKey({ columns: [table.tenantId, table.personId], foreignColumns: [people.tenantId, people.id] }),
  check('feishu_callback_event_status', sql`${table.status} in ('queued','processing','accepted','rejected')`),
  index('feishu_callback_events_pending_idx').on(table.status, table.createdAt),
]);

export type FeishuBotMessageStatus = 'received' | 'running' | 'replying' | 'replied' | 'failed';
/** One direct message to the bot; Feishu redelivers events, so the provider message id is unique. */
export const feishuBotMessages = pgTable('feishu_bot_messages', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  personId: uuid('person_id').notNull(),
  appId: text('app_id').notNull(),
  messageId: text('message_id').notNull(),
  senderOpenId: text('sender_open_id').notNull(),
  text: text().notNull(),
  status: text().$type<FeishuBotMessageStatus>().notNull().default('received'),
  sessionId: uuid('session_id'),
  runId: uuid('run_id'),
  replyText: text('reply_text'),
  replyJobId: uuid('reply_job_id'),
  replyOperationId: uuid('reply_operation_id'),
  error: text(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique('feishu_bot_message_provider_unique').on(table.appId, table.messageId),
  foreignKey({ columns: [table.tenantId, table.personId], foreignColumns: [people.tenantId, people.id] }),
  check('feishu_bot_message_status', sql`${table.status} in ('received','running','replying','replied','failed')`),
  index('feishu_bot_messages_person_idx').on(table.tenantId, table.personId, table.createdAt),
  index('feishu_bot_messages_run_idx').on(table.tenantId, table.runId),
]);

export type FeishuDailyDigestStatus = 'sending' | 'sent' | 'failed' | 'skipped';
/** At most one morning digest per person and local date, pushed through the Feishu bot. */
export const feishuDailyDigests = pgTable('feishu_daily_digests', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  personId: uuid('person_id').notNull(),
  date: text().notNull(),
  text: text().notNull(),
  status: text().$type<FeishuDailyDigestStatus>().notNull(),
  operationId: uuid('operation_id'),
  error: text(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique('feishu_daily_digest_person_date_unique').on(table.tenantId, table.personId, table.date),
  foreignKey({ columns: [table.tenantId, table.personId], foreignColumns: [people.tenantId, people.id] }),
  check('feishu_daily_digest_status', sql`${table.status} in ('sending','sent','failed','skipped')`),
  check('feishu_daily_digest_date', sql`${table.date} ~ '^\\d{4}-\\d{2}-\\d{2}$'`),
]);

/** A person's notification choices; without a row, everything is on and there are no quiet hours. */
export const notificationPreferences = pgTable('notification_preferences', {
  tenantId: uuid('tenant_id').notNull(),
  personId: uuid('person_id').notNull(),
  feishuEnabled: boolean('feishu_enabled').notNull().default(true),
  /** Local `HH:MM` in the tenant's time zone; a window may cross midnight. */
  quietStart: text('quiet_start'),
  quietEnd: text('quiet_end'),
  /** Notification kinds that skip Feishu; they still reach the in-app inbox. */
  mutedKinds: text('muted_kinds').array().notNull().default(sql`'{}'::text[]`),
  rowVersion: integer('row_version').notNull().default(1),
}, table => [
  primaryKey({ columns: [table.tenantId, table.personId] }),
  foreignKey({ columns: [table.tenantId, table.personId], foreignColumns: [people.tenantId, people.id] }),
  check('notification_preferences_quiet', sql`(${table.quietStart} is null) = (${table.quietEnd} is null)
    and (${table.quietStart} is null or (${table.quietStart} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and ${table.quietEnd} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'))`),
]);
