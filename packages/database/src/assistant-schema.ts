import { sql } from 'drizzle-orm';
import { check, customType, doublePrecision, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid, boolean, bigserial } from 'drizzle-orm/pg-core';
import type {
  AssistantContextStrategy,
  AssistantDocumentRecord,
  AssistantImageInput,
  AssistantModelApi,
  AssistantModelProvider,
  AssistantReasoning,
  AssistantRunInputKind,
  AssistantRunInputStatus,
  AssistantScope,
  AssistantSourceRef,
} from '@yfp/contracts';
import { people, runs, tenants } from './schema.js';

export type AssistantRunUsage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  costUsd: number | null;
};

export type AssistantPromptSnapshot = {
  instructions: string;
  stylePrompt: string;
  settingsVersion: number;
  systemPrompt: string;
};

export type AssistantTranscriptEntry = {
  type: 'provider_state' | 'summary' | 'tool';
  payload: Record<string, unknown>;
};

export type AssistantRunModelConfig = {
  id: string;
  provider: AssistantModelProvider;
  api: AssistantModelApi;
  modelId: string;
  baseUrl: string | null;
  apiKeyEncrypted: string;
  supportsImages: boolean;
  contextWindow: number;
  maxOutputTokens: number;
  reasoning: AssistantReasoning;
  maxSteps: number;
  timeoutMs: number;
  contextStrategy: AssistantContextStrategy;
  compressionThreshold: number;
  maxCostUsd: number | null;
  version: number;
  /** Absent on runs snapshotted before these were configurable. */
  maxInputTokens?: number | null;
  cost?: AssistantModelCost | null;
  mode?: (AssistantModelMode & { name: string }) | null;
};

/** USD per million tokens. */
export type AssistantModelCost = { input: number; output: number; cacheRead: number; cacheWrite: number };
/** Request changes for a catalog mode (e.g. `fast` → `service_tier: priority`), limited to known fields. */
export type AssistantModelMode = { body: Record<string, unknown>; headers: Record<string, string>; cost: AssistantModelCost | null };

/** Opaque compacted history from the provider, replayed only to the same model at the same endpoint. */
export type NativeCompaction = { api: 'openai-responses' | 'anthropic-messages'; modelId: string; baseUrl: string; items: unknown[] };

/** Endpoint and credential shared by a provider's models. */
export const assistantModelProviders = pgTable('assistant_model_providers', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  name: text().notNull(),
  kind: text().$type<AssistantModelProvider>().notNull(),
  catalogId: text('catalog_id'),
  baseUrl: text('base_url'),
  apiKeyEncrypted: text('api_key_encrypted').notNull(),
  version: integer().notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.id),
  unique().on(table.tenantId, table.name),
  foreignKey({ columns: [table.tenantId], foreignColumns: [tenants.id] }),
  check('assistant_model_providers_kind', sql`${table.kind} in ('openai','openai-compatible','anthropic','google')`),
  check('assistant_model_providers_version', sql`${table.version} > 0`),
]);

export const assistantModels = pgTable('assistant_models', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  name: text().notNull(),
  providerId: uuid('provider_id').notNull(),
  api: text().$type<AssistantModelApi>().notNull().default('openai-responses'),
  modelId: text('model_id').notNull(),
  catalogModelId: text('catalog_model_id'),
  supportsImages: boolean('supports_images').notNull().default(false),
  contextWindow: integer('context_window').notNull().default(128_000),
  maxInputTokens: integer('max_input_tokens'),
  maxOutputTokens: integer('max_output_tokens').notNull().default(4_096),
  reasoning: text().$type<AssistantReasoning>().notNull().default('default'),
  reasoningLevels: jsonb('reasoning_levels').$type<AssistantReasoning[]>(),
  modes: jsonb().$type<Record<string, AssistantModelMode>>().notNull().default({}),
  mode: text(),
  cost: jsonb().$type<AssistantModelCost>(),
  maxSteps: integer('max_steps').notNull().default(8),
  timeoutMs: integer('timeout_ms').notNull().default(90_000),
  contextStrategy: text('context_strategy').$type<AssistantContextStrategy>().notNull().default('summary'),
  compressionThreshold: doublePrecision('compression_threshold').notNull().default(0.75),
  maxCostUsd: doublePrecision('max_cost_usd'),
  enabled: boolean().notNull().default(true),
  isDefault: boolean('is_default').notNull().default(false),
  version: integer().notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.id),
  unique().on(table.tenantId, table.name),
  unique('assistant_models_provider_model_unique').on(table.tenantId, table.providerId, table.modelId),
  foreignKey({ columns: [table.tenantId], foreignColumns: [tenants.id] }),
  foreignKey({ columns: [table.tenantId, table.providerId], foreignColumns: [assistantModelProviders.tenantId, assistantModelProviders.id] }),
  check('assistant_models_api', sql`${table.api} in ('openai-responses','openai-completions','anthropic-messages','google-generative-ai')`),
  check('assistant_models_context_window', sql`${table.contextWindow} between 2048 and 2000000`),
  check('assistant_models_max_output_tokens', sql`${table.maxOutputTokens} between 1 and 2000000`),
  check('assistant_models_max_input_tokens', sql`${table.maxInputTokens} is null or ${table.maxInputTokens} between 1024 and 2000000`),
  check('assistant_models_mode', sql`${table.mode} is null or jsonb_exists(${table.modes}, ${table.mode})`),
  check('assistant_models_reasoning', sql`${table.reasoning} in ('default','off','minimal','low','medium','high','xhigh','max')`),
  check('assistant_models_max_steps', sql`${table.maxSteps} between 1 and 100`),
  check('assistant_models_timeout', sql`${table.timeoutMs} between 1000 and 600000`),
  check('assistant_models_context_strategy', sql`${table.contextStrategy} in ('summary','truncate','native')`),
  check('assistant_models_compression_threshold', sql`${table.compressionThreshold} between 0.1 and 0.95`),
  check('assistant_models_max_cost', sql`${table.maxCostUsd} is null or ${table.maxCostUsd} > 0 and ${table.maxCostUsd} <= 10000`),
  check('assistant_models_version', sql`${table.version} > 0`),
  check('assistant_models_default_enabled', sql`not ${table.isDefault} or ${table.enabled}`),
  uniqueIndex('assistant_models_default_idx').on(table.tenantId).where(sql`${table.isDefault}`),
  index('assistant_models_enabled_idx').on(table.tenantId, table.enabled, table.name),
]);

export const agentSessions = pgTable('agent_sessions', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  ownerId: uuid('owner_id').notNull(),
  title: text().notNull(),
  scope: jsonb().$type<AssistantScope>().notNull(),
  scopeVersion: integer('scope_version').notNull().default(1),
  modelId: uuid('model_id'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.id),
  foreignKey({ columns: [table.tenantId, table.ownerId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [table.tenantId, table.modelId], foreignColumns: [assistantModels.tenantId, assistantModels.id] }),
  check('agent_sessions_scope_version', sql`${table.scopeVersion} > 0`),
  index('agent_sessions_owner_updated_idx').on(table.tenantId, table.ownerId, table.updatedAt),
]);

export const agentRunLinks = pgTable('agent_run_links', {
  tenantId: uuid('tenant_id').notNull(),
  runId: uuid('run_id').notNull(),
  sessionId: uuid('session_id').notNull(),
  modelId: uuid('model_id'),
  modelConfig: jsonb('model_config').$type<AssistantRunModelConfig | null>(),
  promptSnapshot: jsonb('prompt_snapshot').$type<AssistantPromptSnapshot | null>(),
  usage: jsonb().$type<AssistantRunUsage | null>(),
  endReason: text('end_reason'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.runId] }),
  foreignKey({ columns: [table.tenantId, table.runId], foreignColumns: [runs.tenantId, runs.id] }),
  foreignKey({ columns: [table.tenantId, table.sessionId], foreignColumns: [agentSessions.tenantId, agentSessions.id] }),
  foreignKey({ columns: [table.tenantId, table.modelId], foreignColumns: [assistantModels.tenantId, assistantModels.id] }),
  index('agent_run_links_session_created_idx').on(table.tenantId, table.sessionId, table.createdAt),
]);

export const agentMessages = pgTable('agent_messages', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  sessionId: uuid('session_id').notNull(),
  runId: uuid('run_id').notNull(),
  clientMessageId: uuid('client_message_id'),
  role: text().$type<'user' | 'assistant'>().notNull(),
  content: text().notNull(),
  images: jsonb('images').$type<AssistantImageInput[]>().notNull().default(sql`'[]'::jsonb`),
  documents: jsonb('documents').$type<AssistantDocumentRecord[]>().notNull().default(sql`'[]'::jsonb`),
  modelId: uuid('model_id'),
  sourceRefs: jsonb('source_refs').$type<AssistantSourceRef[]>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.id),
  unique().on(table.tenantId, table.sessionId, table.clientMessageId),
  foreignKey({ columns: [table.tenantId, table.sessionId], foreignColumns: [agentSessions.tenantId, agentSessions.id] }),
  foreignKey({ columns: [table.tenantId, table.runId], foreignColumns: [runs.tenantId, runs.id] }),
  check('agent_messages_role', sql`${table.role} in ('user', 'assistant')`),
  foreignKey({ columns: [table.tenantId, table.modelId], foreignColumns: [assistantModels.tenantId, assistantModels.id] }),
  index('agent_messages_session_created_idx').on(table.tenantId, table.sessionId, table.createdAt),
]);

export const assistantSettings = pgTable('assistant_settings', {
  tenantId: uuid('tenant_id').notNull(),
  personId: uuid('person_id').notNull(),
  instructions: text().notNull().default(''),
  stylePrompt: text('style_prompt').notNull().default(''),
  version: integer().notNull().default(1),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.personId] }),
  foreignKey({ columns: [table.tenantId, table.personId], foreignColumns: [people.tenantId, people.id] }),
  check('assistant_settings_version', sql`${table.version} > 0`),
]);

export const agentRunInputs = pgTable('agent_run_inputs', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  runId: uuid('run_id').notNull(),
  kind: text().$type<AssistantRunInputKind>().notNull(),
  content: text().notNull(),
  clientMessageId: uuid('client_message_id').notNull(),
  status: text().$type<AssistantRunInputStatus>().notNull().default('queued'),
  consumedAt: timestamp('consumed_at', { withTimezone: true, mode: 'string' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.id),
  unique().on(table.tenantId, table.runId, table.clientMessageId),
  foreignKey({ columns: [table.tenantId, table.runId], foreignColumns: [runs.tenantId, runs.id] }),
  check('agent_run_inputs_kind', sql`${table.kind} in ('steer','follow_up')`),
  check('agent_run_inputs_status', sql`${table.status} in ('queued','consumed','cancelled')`),
  index('agent_run_inputs_queue_idx').on(table.tenantId, table.runId, table.status, table.createdAt),
]);

export const agentTranscriptEntries = pgTable('agent_transcript_entries', {
  id: bigserial({ mode: 'number' }).primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  sessionId: uuid('session_id').notNull(),
  runId: uuid('run_id').notNull(),
  kind: text().$type<AssistantTranscriptEntry['type']>().notNull(),
  payload: jsonb().$type<AssistantTranscriptEntry['payload']>().notNull(),
  tokenCount: integer('token_count').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  foreignKey({ columns: [table.tenantId, table.sessionId], foreignColumns: [agentSessions.tenantId, agentSessions.id] }),
  foreignKey({ columns: [table.tenantId, table.runId], foreignColumns: [runs.tenantId, runs.id] }),
  check('agent_transcript_entries_kind', sql`${table.kind} in ('provider_state','summary','tool')`),
  check('agent_transcript_entries_token_count', sql`${table.tokenCount} >= 0`),
  index('agent_transcript_entries_session_idx').on(table.tenantId, table.sessionId, table.id),
  index('agent_transcript_entries_run_idx').on(table.tenantId, table.runId, table.id),
]);

export const agentSessionCompactions = pgTable('agent_session_compactions', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  sessionId: uuid('session_id').notNull(),
  createdBy: uuid('created_by').notNull(),
  sourceThroughMessageId: uuid('source_through_message_id').notNull(),
  sourceMessageCount: integer('source_message_count').notNull(),
  sourceRefs: jsonb('source_refs').$type<AssistantSourceRef[]>().notNull(),
  summary: text().notNull(),
  native: jsonb().$type<NativeCompaction>(),
  tokenCount: integer('token_count').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.id),
  foreignKey({ columns: [table.tenantId, table.sessionId], foreignColumns: [agentSessions.tenantId, agentSessions.id] }),
  foreignKey({ columns: [table.tenantId, table.createdBy], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [table.tenantId, table.sourceThroughMessageId], foreignColumns: [agentMessages.tenantId, agentMessages.id] }),
  check('agent_session_compactions_source_count', sql`${table.sourceMessageCount} > 0`),
  check('agent_session_compactions_token_count', sql`${table.tokenCount} > 0`),
  index('agent_session_compactions_latest_idx').on(table.tenantId, table.sessionId, table.createdAt),
]);

/** A person's own `/` command: a saved instruction offered in the chosen Agent scopes, visible only to them. */
export const agentCustomCommands = pgTable('agent_custom_commands', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  ownerId: uuid('owner_id').notNull(),
  label: text().notNull(),
  description: text().notNull().default(''),
  instruction: text().notNull(),
  scopes: text().array().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.ownerId, table.label),
  foreignKey({ columns: [table.tenantId, table.ownerId], foreignColumns: [people.tenantId, people.id] }).onDelete('cascade'),
]);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

/** Files an Agent run produced for its requester (Word, Excel); private to that person and kept for a limited time. */
export const agentFiles = pgTable('agent_files', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  runId: uuid('run_id').notNull(),
  ownerId: uuid('owner_id').notNull(),
  name: text().notNull(),
  mimeType: text('mime_type').notNull(),
  byteSize: integer('byte_size').notNull(),
  content: bytea('content').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.id),
  foreignKey({ columns: [table.tenantId, table.runId], foreignColumns: [runs.tenantId, runs.id] }),
  foreignKey({ columns: [table.tenantId, table.ownerId], foreignColumns: [people.tenantId, people.id] }),
  index('agent_files_run_idx').on(table.tenantId, table.runId),
  index('agent_files_created_idx').on(table.createdAt),
]);
