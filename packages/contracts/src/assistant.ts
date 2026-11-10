import { z } from 'zod';
import type { RunView } from './index.js';
import { reportKindSchema } from './reports.js';
import { resourceRefSchema, type ResourceRef } from './resources.js';

const id = z.uuid();
const maxImageBytes = 4 * 1024 * 1024;
const maxImageTotalBytes = 12 * 1024 * 1024;
const maxEncodedImageBytes = Math.ceil(maxImageBytes / 3) * 4;
const maxDocumentBytes = 8 * 1024 * 1024;
/** Images and documents share one budget so a message stays under the API's JSON body limit. */
const maxAttachmentTotalBytes = 12 * 1024 * 1024;
const maxEncodedDocumentBytes = Math.ceil(maxDocumentBytes / 3) * 4;

function decodedBase64ByteLength(value: string): number {
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

function isBase64(value: string): boolean {
  if (value.length < 4 || value.length % 4 !== 0) return false;
  let paddingStart = value.length;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x3d) {
      paddingStart = index;
      break;
    }
    const alphaNumeric = (code >= 0x41 && code <= 0x5a)
      || (code >= 0x61 && code <= 0x7a)
      || (code >= 0x30 && code <= 0x39);
    if (!alphaNumeric && code !== 0x2b && code !== 0x2f) return false;
  }
  if (paddingStart === value.length) return true;
  const paddingLength = value.length - paddingStart;
  if (paddingLength > 2 || paddingStart === 0) return false;
  for (let index = paddingStart; index < value.length; index += 1) {
    if (value.charCodeAt(index) !== 0x3d) return false;
  }
  return paddingLength === 1 ? paddingStart % 4 === 3 : paddingStart % 4 === 2;
}

const contributionKey = z.string().regex(/^[a-z][a-z0-9-]*$/).max(100);
export const personalAssistantScopeDataSchema = z.object({}).strict();
export const workAssistantScopeDataSchema = z.object({
  projectId: id,
  issueId: id.nullable().optional(),
  managerOnly: z.boolean().optional(),
}).strict();
export const reportsAssistantScopeDataSchema = z.object({
  teamId: id,
  reportKind: reportKindSchema,
  date: z.iso.date(),
  personId: id.nullable().optional(),
}).strict();
export const assistantScopeInputSchema = z.object({
  owner: contributionKey,
  type: contributionKey,
  contractVersion: z.number().int().positive(),
  data: z.record(z.string(), z.unknown()),
}).strict();


export const assistantSessionInputSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  scope: assistantScopeInputSchema,
}).strict();

export const assistantModelProviderSchema = z.enum(['openai', 'openai-compatible', 'anthropic', 'google']);
export const assistantModelApiSchema = z.enum([
  'openai-responses',
  'openai-completions',
  'anthropic-messages',
  'google-generative-ai',
]);
export const assistantReasoningSchema = z.enum(['default', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
/** `native` asks the model provider to compact history and falls back to `summary` when it cannot. */
export const assistantContextStrategySchema = z.enum(['summary', 'truncate', 'native']);
export const assistantRunInputKindSchema = z.enum(['steer', 'follow_up']);
export const assistantRunInputStatusSchema = z.enum(['queued', 'consumed', 'cancelled']);
export const assistantImageMimeTypeSchema = z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
export const assistantImageInputSchema = z.object({
  name: z.string().trim().min(1).max(255),
  mimeType: assistantImageMimeTypeSchema,
  data: z.string().max(maxEncodedImageBytes).refine(isBase64, '图片数据必须为 base64 编码').refine(
    value => decodedBase64ByteLength(value) <= maxImageBytes,
    '单张图片不能超过 4 MiB',
  ),
}).strict();
/** A file the user hands the Agent to read; only its extracted text is kept. */
export const assistantDocumentInputSchema = z.object({
  name: z.string().trim().min(1).max(255).regex(/\.(docx|xlsx|pptx|pdf|txt|md|csv|tsv|json|log)$/i, '仅支持 Word、Excel、PowerPoint、PDF 和文本文件'),
  data: z.string().max(maxEncodedDocumentBytes).refine(isBase64, '文件数据必须为 base64 编码').refine(
    value => decodedBase64ByteLength(value) <= maxDocumentBytes,
    '单个文件不能超过 8 MiB',
  ),
}).strict();
export const assistantDocumentKindSchema = z.enum(['docx', 'xlsx', 'pptx', 'pdf', 'text']);
export const assistantMessageInputSchema = z.object({
  content: z.string().trim().max(8_000),
  modelId: id.optional(),
  /** Per-message overrides of the model's reasoning level and speed mode; null mode means the standard mode. */
  reasoning: assistantReasoningSchema.optional(),
  mode: z.string().trim().min(1).max(40).nullable().optional(),
  images: z.array(assistantImageInputSchema).max(4).optional(),
  documents: z.array(assistantDocumentInputSchema).max(3).optional(),
  clientMessageId: id,
  expectedScopeVersion: z.number().int().positive(),
}).strict().superRefine((input, context) => {
  if (!input.content && !input.images?.length && !input.documents?.length) {
    context.addIssue({ code: 'custom', path: ['content'], message: '消息内容、图片或文件至少需要一项' });
  }
  const totalImageBytes = (input.images ?? []).reduce((total, image) => total + decodedBase64ByteLength(image.data), 0);
  if (totalImageBytes > maxImageTotalBytes) {
    context.addIssue({ code: 'custom', path: ['images'], message: '图片总大小不能超过 12 MiB' });
  }
  const totalDocumentBytes = (input.documents ?? []).reduce((total, document) => total + decodedBase64ByteLength(document.data), 0);
  if (totalImageBytes + totalDocumentBytes > maxAttachmentTotalBytes) {
    context.addIssue({ code: 'custom', path: ['documents'], message: '图片与文件总大小不能超过 12 MiB' });
  }
});
/** A provider holds the endpoint and credential shared by its models (provider / model). */
export const assistantProviderInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: assistantModelProviderSchema,
  catalogId: z.string().trim().min(1).max(100).nullable().default(null),
  baseUrl: z.string().trim().url().max(2_048).nullable().default(null),
  /** Required on create; omitted or blank on update keeps the stored key. */
  apiKey: z.string().max(4_096).optional(),
  version: z.number().int().positive().optional(),
}).strict();
/** Models chosen from a provider sync; parameters are filled from the models.dev catalog where matched. */
export const assistantProviderModelsInputSchema = z.object({
  models: z.array(z.object({
    modelId: z.string().trim().min(1).max(200),
    name: z.string().trim().min(1).max(120).optional(),
  }).strict()).min(1).max(100).refine(models => new Set(models.map(model => model.modelId)).size === models.length, '模型不能重复'),
}).strict();
export const assistantModelLookupInputSchema = z.object({ query: z.string().trim().min(1).max(200) }).strict();
export const assistantModelInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  modelId: z.string().trim().min(1).max(200),
  supportsImages: z.boolean(),
  contextWindow: z.number().int().min(2_048).max(2_000_000).optional(),
  /** Input limit when the provider caps prompts below the context window (e.g. 272K of a 400K window). */
  maxInputTokens: z.number().int().min(1_024).max(2_000_000).nullable().optional(),
  maxOutputTokens: z.number().int().min(1).max(2_000_000).optional(),
  reasoning: assistantReasoningSchema.optional(),
  /** A speed or service mode from the catalog, such as `fast` or `flex`; null for the standard mode. */
  mode: z.string().trim().min(1).max(40).nullable().optional(),
  maxSteps: z.number().int().min(1).max(100).optional(),
  timeoutMs: z.number().int().min(1_000).max(600_000).optional(),
  contextStrategy: assistantContextStrategySchema.optional(),
  compressionThreshold: z.number().min(0.1).max(0.95).optional(),
  maxCostUsd: z.number().positive().max(10_000).nullable().optional(),
  enabled: z.boolean(),
  isDefault: z.boolean(),
  version: z.number().int().positive().optional(),
}).strict();
export const assistantSettingsInputSchema = z.object({
  instructions: z.string().trim().max(8_000),
  stylePrompt: z.string().trim().max(4_000),
  version: z.number().int().nonnegative(),
}).strict();
export const assistantRunInputSchema = z.object({
  kind: assistantRunInputKindSchema,
  content: z.string().trim().min(1).max(8_000),
  clientMessageId: id,
}).strict();
export const assistantSourceRefSchema = resourceRefSchema.extend({
  data: z.record(z.string(), z.unknown()),
}).strict();
export const assistantCapabilitySnapshotSchema = z.object({
  contractVersion: z.literal(1),
  origin: z.enum(['created', 'migrated']),
  tools: z.array(z.object({
    owner: contributionKey,
    name: z.string().regex(/^[a-z][a-z0-9_]*$/),
    contractVersion: z.number().int().positive(),
    action: z.string().min(1),
    schemaHash: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict()),
  skills: z.array(z.object({
    owner: contributionKey,
    key: z.string().min(1),
    contractVersion: z.number().int().positive(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict()),
}).strict();
export const assistantTaskInputSchema = assistantScopeInputSchema;

export type AssistantScopeInput = z.infer<typeof assistantScopeInputSchema>;
export type AssistantSessionInput = z.infer<typeof assistantSessionInputSchema>;
export type AssistantMessageInput = z.input<typeof assistantMessageInputSchema>;
export type AssistantModelProvider = z.infer<typeof assistantModelProviderSchema>;
export type AssistantModelApi = z.infer<typeof assistantModelApiSchema>;
export type AssistantReasoning = z.infer<typeof assistantReasoningSchema>;
export type AssistantContextStrategy = z.infer<typeof assistantContextStrategySchema>;
export type AssistantRunInputKind = z.infer<typeof assistantRunInputKindSchema>;
export type AssistantRunInputStatus = z.infer<typeof assistantRunInputStatusSchema>;
export type AssistantImageMimeType = z.infer<typeof assistantImageMimeTypeSchema>;
export type AssistantImageInput = z.infer<typeof assistantImageInputSchema>;
export type AssistantDocumentInput = z.infer<typeof assistantDocumentInputSchema>;
export type AssistantDocumentKind = z.infer<typeof assistantDocumentKindSchema>;
/** What a message shows about a file it carried; the extracted text stays server side. */
export type AssistantDocumentView = { name: string; kind: AssistantDocumentKind; size: number; characters: number; truncated: boolean };
/** A file an Agent run generated for its requester. */
export type AgentFileView = { id: string; runId: string; name: string; mimeType: string; size: number; createdAt: string; downloadPath: string };
/** A carried file as stored: the view plus the text the model reads. */
export type AssistantDocumentRecord = AssistantDocumentView & { text: string };
export type AssistantModelInput = z.input<typeof assistantModelInputSchema>;
export type AssistantProviderInput = z.input<typeof assistantProviderInputSchema>;
export type AssistantProviderModelsInput = z.input<typeof assistantProviderModelsInputSchema>;
export type AssistantModelLookupInput = z.input<typeof assistantModelLookupInputSchema>;
export type AssistantSettingsInput = z.input<typeof assistantSettingsInputSchema>;
export type AssistantRunInput = z.input<typeof assistantRunInputSchema>;
export type WorkAssistantScopeData = z.infer<typeof workAssistantScopeDataSchema>;
export type ReportsAssistantScopeData = z.infer<typeof reportsAssistantScopeDataSchema>;
export type AssistantSourceRef = z.infer<typeof assistantSourceRefSchema>;
export type AssistantScope = AssistantScopeInput;
export type AssistantCapabilitySnapshot = z.infer<typeof assistantCapabilitySnapshotSchema>;
export type AssistantTaskInput = z.infer<typeof assistantTaskInputSchema>;
export type AssistantArtifactView = { reference: ResourceRef; label: string; href: string };
export type AssistantCapabilitiesView = {
  scopes: Array<{ owner: string; type: string; contractVersion: number; title: string; available: boolean }>;
};
export type AssistantModelView = {
  id: string;
  name: string;
  provider: AssistantModelProvider;
  providerId: string;
  providerName: string;
  /** The provider's models.dev id, when it was added from the catalog. */
  providerCatalogId: string | null;
  /** Reasoning levels the catalog lists for the model; null when unknown. */
  reasoningLevels: AssistantReasoning[] | null;
  modes: AssistantModelModeView[];
  modelId: string;
  supportsImages: boolean;
  isDefault: boolean;
  contextWindow: number;
  maxInputTokens: number | null;
  maxOutputTokens: number;
  reasoning: AssistantReasoning;
  mode: string | null;
  maxSteps: number;
  timeoutMs: number;
  contextStrategy: AssistantContextStrategy;
  compressionThreshold: number;
  maxCostUsd: number | null;
};
/** A catalog speed/service mode; prices are USD per million tokens. */
export type AssistantModelModeView = { name: string; costInputPerMtok: number | null; costOutputPerMtok: number | null };
export type AssistantModelAdminView = AssistantModelView & {
  api: AssistantModelApi;
  catalogModelId: string | null;
  costInputPerMtok: number | null;
  costOutputPerMtok: number | null;
  /** Tokens at which history is compressed: the threshold applied to the input budget. */
  compressionAtTokens: number;
  enabled: boolean;
  version: number;
};
export type AssistantProviderView = {
  id: string;
  name: string;
  kind: AssistantModelProvider;
  catalogId: string | null;
  baseUrl: string | null;
  hasApiKey: boolean;
  version: number;
  models: AssistantModelAdminView[];
};
/** A models.dev provider that maps onto a supported protocol. */
export type ModelCatalogProviderView = {
  id: string;
  name: string;
  kind: AssistantModelProvider;
  baseUrl: string | null;
  doc: string | null;
  modelCount: number;
};
export type DiscoveredModelView = {
  modelId: string;
  name: string;
  /**
   * `provider` when listed by the provider's own API, `catalog` when only known from models.dev, `manual` when typed by
   * an administrator.
   */
  source: 'provider' | 'catalog' | 'manual';
  catalogModelId: string | null;
  added: boolean;
  supportsImages: boolean;
  contextWindow: number;
  maxInputTokens: number | null;
  maxOutputTokens: number;
  reasoning: boolean;
  reasoningLevels: AssistantReasoning[] | null;
  modes: string[];
  toolCall: boolean | null;
  costInputPerMtok: number | null;
  costOutputPerMtok: number | null;
};
export type ModelDiscoveryView = {
  models: DiscoveredModelView[];
  /** Set when the provider's model list could not be read and the catalog was used instead. */
  providerError: string | null;
  catalogAvailable: boolean;
};
/** A model id typed by hand, with what models.dev knows about it, and catalog models whose id or name contains it. */
export type ModelLookupView = {
  model: DiscoveredModelView;
  suggestions: DiscoveredModelView[];
  catalogAvailable: boolean;
};
export type AssistantModelCheckView = {
  ok: boolean;
  message: string;
  latencyMs: number;
  provider: AssistantModelProvider;
  modelId: string;
};
export type AssistantSettingsView = {
  instructions: string;
  stylePrompt: string;
  version: number;
};
export type AssistantRunInputView = {
  id: string;
  runId: string;
  kind: AssistantRunInputKind;
  content: string;
  clientMessageId: string;
  status: AssistantRunInputStatus;
  createdAt: string;
  consumedAt: string | null;
};
export type AssistantCompactionView = {
  id: string;
  sessionId: string;
  summary: string;
  sourceMessageCount: number;
  tokenCount: number;
  createdAt: string;
};
export type AssistantMessageView = {
  id: string;
  sessionId: string;
  runId: string;
  role: 'user' | 'assistant';
  content: string;
  images: AssistantImageInput[];
  documents: AssistantDocumentView[];
  modelId: string | null;
  sourceRefs: AssistantSourceRef[];
  createdAt: string;
};
export type AssistantSessionView = {
  id: string;
  title: string;
  scope: AssistantScope;
  scopeVersion: number;
  modelId: string | null;
  createdAt: string;
  updatedAt: string;
};
/** `@` candidates for the composer, searched on the server with each owner's own access checks. */
export const assistantMentionSearchSchema = z.object({
  query: z.string().max(100).default(''),
  scope: assistantScopeInputSchema,
}).strict();
export type AssistantMentionGroup = 'people' | 'projects' | 'issues' | 'repositories';
export type AssistantMentionView = { id: string; type: string; label: string; detail: string | null; group: AssistantMentionGroup };
/** A `/` command the person can add to a message; the server expands it into an instruction for the model. */
export type AssistantCommandView = { key: string; label: string; description: string; owner: string };
/** `[@名称](mention:owner.type/uuid)` references an object; `[/名称](command:key)` invokes a command. */
export const assistantMentionTokenPattern = /\[@([^\]\n]{1,120})\]\(mention:([a-z][a-z0-9-]*\.[a-z][a-z0-9-]*)\/([0-9a-f-]{36})\)/g;
export const assistantCommandTokenPattern = /\[\/([^\]\n]{1,60})\]\(command:([a-z][a-z0-9-]*)\)/g;
export function assistantMentionToken(label: string, type: string, id: string): string {
  return `[@${label.replace(/[[\]\n]/g, ' ').trim().slice(0, 120)}](mention:${type}/${id})`;
}
/** Message text with mention and command tokens shown as `@名称` and `/名称`, for titles and previews. */
export function assistantPlainText(content: string): string {
  return content
    .replace(new RegExp(assistantMentionTokenPattern.source, 'g'), (_token, label: string) => `@${label}`)
    .replace(new RegExp(assistantCommandTokenPattern.source, 'g'), (_token, label: string) => `/${label}`);
}
export function assistantCommandToken(label: string, key: string): string {
  return `[/${label.replace(/[[\]\n]/g, ' ').trim().slice(0, 60)}](command:${key})`;
}
export type AssistantSessionDetailView = AssistantSessionView & {
  messages: AssistantMessageView[];
  runs: RunView[];
};
export type AssistantMessageSubmission = {
  message: AssistantMessageView;
  run: RunView;
  session: AssistantSessionView;
};

export const agentCustomCommandScopes = ['identity.personal', 'work.project', 'reports.team'] as const;
export const agentCustomCommandInputSchema = z.object({
  label: z.string().trim().min(1).max(20).refine(value => !/[\]\n/]/.test(value), '名称不能包含 ] / 或换行'),
  description: z.string().trim().max(60).default(''),
  instruction: z.string().trim().min(1).max(2000),
  scopes: z.array(z.enum(agentCustomCommandScopes)).min(1).max(3),
}).strict();
export type AgentCustomCommandInput = z.input<typeof agentCustomCommandInputSchema>;
export type AgentCustomCommandView = {
  id: string; key: string; label: string; description: string; instruction: string;
  scopes: Array<typeof agentCustomCommandScopes[number]>; updatedAt: string;
};
/** Custom command keys are `my-` plus the row id without dashes, so they never collide with built-in keys. */
export function agentCustomCommandKey(id: string): string {
  return `my-${id.replaceAll('-', '')}`;
}
