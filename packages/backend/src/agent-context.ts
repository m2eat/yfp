import { createProvider, createModels, getSupportedThinkingLevels, type Api, type Model, type MutableModels, type ProviderStreams, type SimpleStreamOptions, Type } from '@earendil-works/pi-ai';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { googleGenerativeAIApi } from '@earendil-works/pi-ai/api/google-generative-ai.lazy';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { googleProvider } from '@earendil-works/pi-ai/providers/google';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { AssistantModelApi, AssistantModelProvider } from '@yfp/contracts';
import type { AssistantRunModelConfig } from '@yfp/database';
import { z } from 'zod';

const defaultBaseUrls: Record<AssistantModelProvider, string> = {
  openai: 'https://api.openai.com/v1',
  'openai-compatible': '',
  anthropic: 'https://api.anthropic.com',
  google: 'https://generativelanguage.googleapis.com/v1beta',
};

export type PiRuntime = {
  models: MutableModels;
  model: Model<Api>;
};

export type ZodPiTool<TSchema extends z.ZodType> = {
  name: string;
  label?: string;
  description: string;
  inputSchema: TSchema;
  execute: (input: z.output<TSchema>, signal?: AbortSignal) => Promise<unknown>;
};

export function effectiveModelApi(provider: AssistantModelProvider): AssistantModelApi {
  switch (provider) {
    case 'openai': return 'openai-responses';
    case 'openai-compatible': return 'openai-completions';
    case 'anthropic': return 'anthropic-messages';
    case 'google': return 'google-generative-ai';
  }
}

/** Limits the model library knows for a model, used to keep auto-filled parameters within what it accepts. */
export function knownModelLimits(config: AssistantRunModelConfig): { contextWindow: number; maxOutputTokens: number; supportsImages: boolean } | null {
  const model = catalogModel(config);
  return model ? { contextWindow: model.contextWindow, maxOutputTokens: model.maxTokens, supportsImages: model.input.includes('image') } : null;
}

export function defaultModelBaseUrl(provider: AssistantModelProvider): string | null {
  return defaultBaseUrls[provider] || null;
}

export function validatePiModelCapabilities(config: AssistantRunModelConfig): void {
  const model = catalogModel(config);
  if (!model) return;
  if (config.contextWindow > model.contextWindow || config.maxOutputTokens > model.maxTokens) {
    throw new Error('Configured context or output limit exceeds the selected model capability');
  }
  if (config.supportsImages && !model.input.includes('image')) {
    throw new Error('Selected model does not support image input');
  }
  if (config.reasoning !== 'default' && !getSupportedThinkingLevels(model).includes(config.reasoning)) {
    throw new Error('Selected model does not support the configured reasoning level');
  }
}

/** Prompt tokens a run may use before history is compressed; output keeps at most a quarter of the window. */
export function compressionBudget(config: AssistantRunModelConfig): number {
  const outputReserve = Math.min(config.maxOutputTokens, Math.floor(config.contextWindow / 4));
  const inputLimit = Math.min(config.maxInputTokens ?? Number.POSITIVE_INFINITY, config.contextWindow - outputReserve);
  return Math.max(1, Math.floor(inputLimit * config.compressionThreshold));
}

/**
 * Applies the configured catalog mode (e.g. `service_tier: priority`) and any extra request patch, such as replaying a
 * provider-native compaction. Headers are appended at the transport so library-managed values such as
 * `anthropic-beta` keep their own features.
 */
export function modeRequestOptions(
  config: AssistantRunModelConfig,
  extra?: { transform: (payload: Record<string, unknown>) => Record<string, unknown> | undefined; headers: Record<string, string> },
): Pick<SimpleStreamOptions, 'onPayload' | 'fetch'> {
  const mode = config.mode;
  if (!mode && !extra) return {};
  const headerEntries = [...Object.entries(mode?.headers ?? {}), ...Object.entries(extra?.headers ?? {})];
  return {
    onPayload: payload => {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
      const withMode = mode ? { ...payload as Record<string, unknown>, ...mode.body } : payload as Record<string, unknown>;
      return extra?.transform(withMode) ?? (mode ? withMode : undefined);
    },
    ...(headerEntries.length === 0 ? {} : {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        for (const [name, value] of headerEntries) {
          const existing = headers.get(name);
          headers.set(name, existing && name === 'anthropic-beta' ? [...new Set([...existing.split(','), value].map(item => item.trim()))].join(',') : value);
        }
        return fetch(input, { ...init, headers });
      },
    }),
  };
}

export function hasKnownPiCost(model: Model<Api>): boolean {
  return Object.values(model.cost).some(value => typeof value === 'number' && value > 0);
}

export function createPiRuntime(config: AssistantRunModelConfig, apiKey: string): PiRuntime {
  const baseUrl = config.baseUrl ?? defaultBaseUrls[config.provider];
  if (!baseUrl) throw new Error('OpenAI-compatible models require a base URL');
  const providerId = `yfp-${config.id}`;
  const catalog = catalogModel(config);
  const model: Model<Api> = {
    id: config.modelId,
    name: catalog?.name ?? config.modelId,
    api: config.api,
    provider: providerId,
    baseUrl,
    reasoning: config.reasoning === 'off' ? false : (catalog?.reasoning ?? config.reasoning !== 'default'),
    input: config.supportsImages ? ['text', 'image'] : ['text'],
    cost: config.mode?.cost ?? catalog?.cost ?? config.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: config.contextWindow,
    maxTokens: config.maxOutputTokens,
    ...(catalog?.thinkingLevelMap ? { thinkingLevelMap: catalog.thinkingLevelMap } : {}),
    ...(catalog?.compat ? { compat: catalog.compat } : {}),
  };
  const models = createModels();
  models.setProvider(createProvider({
    id: providerId,
    name: config.provider,
    baseUrl,
    auth: {
      apiKey: {
        name: 'YFP assistant model key',
        resolve: async ({ signal }) => {
          signal.throwIfAborted();
          return { auth: { apiKey, baseUrl }, source: 'tenant model configuration' };
        },
      },
    },
    models: [model],
    api: providerStreams(config.api),
  }));
  return { models, model };
}

/**
 * A tool's input JSON Schema as sent to the model. `propertyNames` (from a record of free keys) is left out: some
 * OpenAI-compatible providers, DeepSeek among them, refuse the whole request over a keyword they do not support, and the
 * input is checked against the full schema when the tool runs anyway.
 */
export function modelToolParameters(schema: z.ZodType): Record<string, unknown> {
  const strip = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(strip);
    if (!node || typeof node !== 'object') return node;
    return Object.fromEntries(Object.entries(node).filter(([key]) => key !== 'propertyNames').map(([key, value]) => [
      key, key === 'properties' && value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).map(([name, property]) => [name, strip(property)]))
        : strip(value),
    ]));
  };
  return strip(z.toJSONSchema(schema)) as Record<string, unknown>;
}

export function zodPiTool<TSchema extends z.ZodType>(definition: ZodPiTool<TSchema>): AgentTool {
  return {
    name: definition.name,
    label: definition.label ?? definition.name,
    description: definition.description,
    parameters: Type.Unsafe<z.output<TSchema>>(modelToolParameters(definition.inputSchema)),
    executionMode: 'sequential',
    execute: async (_toolCallId, rawInput, signal) => {
      const input = definition.inputSchema.parse(rawInput);
      const details = await definition.execute(input, signal);
      return {
        content: [{ type: 'text', text: JSON.stringify(details) ?? 'null' }],
        details,
      };
    },
  };
}

function catalogModel(config: AssistantRunModelConfig): Model<Api> | undefined {
  const catalog = createModels();
  switch (config.provider) {
    case 'openai':
      catalog.setProvider(openaiProvider());
      return catalog.getModel('openai', config.modelId);
    case 'anthropic':
      catalog.setProvider(anthropicProvider());
      return catalog.getModel('anthropic', config.modelId);
    case 'google':
      catalog.setProvider(googleProvider());
      return catalog.getModel('google', config.modelId);
    case 'openai-compatible':
      return undefined;
  }
}

function providerStreams(api: AssistantModelApi): ProviderStreams {
  switch (api) {
    case 'openai-responses': return openAIResponsesApi();
    case 'openai-completions': return openAICompletionsApi();
    case 'anthropic-messages': return anthropicMessagesApi();
    case 'google-generative-ai': return googleGenerativeAIApi();
  }
}
