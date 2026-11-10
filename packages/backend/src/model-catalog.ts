import type { AssistantModelProvider, AssistantReasoning, ModelCatalogProviderView } from '@yfp/contracts';
import type { AssistantModelCost, AssistantModelMode } from '@yfp/database';

const DEFAULT_CATALOG_URL = 'https://models.dev/api.json';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 30_000;
const MAX_CATALOG_BYTES = 32 * 1024 * 1024;
/** Defaults applied when a model has no catalog entry; editable afterwards. */
export const DEFAULT_CONTEXT_WINDOW = 128_000;
export const DEFAULT_MAX_OUTPUT_TOKENS = 4_096;
const REASONING_LEVELS: readonly AssistantReasoning[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
/** Only these request fields may come from catalog modes; anything else in a mode is ignored. */
const MODE_BODY_FIELDS = new Set(['service_tier', 'speed']);
const MODE_HEADERS = new Set(['anthropic-beta']);

export type CatalogModel = {
  id: string;
  name: string;
  supportsImages: boolean;
  reasoning: boolean;
  toolCall: boolean;
  contextWindow: number;
  maxInputTokens: number | null;
  maxOutputTokens: number;
  /** Levels from the catalog's effort options (`none` → `off`); null when the catalog does not say. */
  reasoningLevels: AssistantReasoning[] | null;
  modes: Record<string, AssistantModelMode>;
  cost: AssistantModelCost | null;
};
export type CatalogProvider = {
  id: string;
  name: string;
  kind: AssistantModelProvider;
  baseUrl: string | null;
  doc: string | null;
  models: Map<string, CatalogModel>;
};
type Catalog = { providers: Map<string, CatalogProvider>; fetchedAt: number };

/**
 * Reads the public models.dev catalog (https://models.dev) to fill model parameters. Only providers that map onto a
 * supported protocol are kept; non-chat models (speech, image, realtime…) are dropped.
 */
export class ModelCatalogService {
  private cache: Catalog | null = null;
  private pending: Promise<Catalog> | null = null;

  constructor(private readonly url = process.env.MODEL_CATALOG_URL?.trim() || DEFAULT_CATALOG_URL) {}

  async providers(): Promise<ModelCatalogProviderView[]> {
    const catalog = await this.load();
    return [...catalog.providers.values()]
      .map(provider => ({ id: provider.id, name: provider.name, kind: provider.kind, baseUrl: provider.baseUrl, doc: provider.doc, modelCount: provider.models.size }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  async provider(id: string): Promise<CatalogProvider | null> {
    return (await this.load()).providers.get(id) ?? null;
  }

  /** Finds the catalog entry for a provider-reported model id, preferring the provider's own catalog section. */
  async match(modelId: string, catalogId: string | null): Promise<CatalogModel | null> {
    const catalog = await this.load();
    const candidates = matchKeys(modelId);
    const own = catalogId ? catalog.providers.get(catalogId) : undefined;
    for (const key of candidates) {
      const hit = own?.models.get(key);
      if (hit) return hit;
    }
    for (const key of candidates) {
      for (const provider of catalog.providers.values()) {
        const hit = provider.models.get(key);
        if (hit) return hit;
      }
    }
    return null;
  }

  /**
   * Catalog models whose id or name contains `query`, ignoring case: exact ids first, then ids starting with it, the
   * provider's own section ahead of the rest; one entry per model id.
   */
  async search(query: string, catalogId: string | null, limit = 10): Promise<CatalogModel[]> {
    const catalog = await this.load();
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const own = catalogId ? catalog.providers.get(catalogId) : undefined;
    const sections = [...(own ? [own] : []), ...[...catalog.providers.values()].filter(provider => provider !== own)];
    const found = new Map<string, { model: CatalogModel; rank: number }>();
    sections.forEach((provider, section) => {
      for (const model of provider.models.values()) {
        const id = model.id.toLowerCase();
        if (found.has(model.id) || (!id.includes(needle) && !model.name.toLowerCase().includes(needle))) continue;
        const closeness = id === needle ? 0 : id.startsWith(needle) ? 1 : 2;
        found.set(model.id, { model, rank: closeness * 2 + (section === 0 && own ? 0 : 1) });
      }
    });
    return [...found.values()]
      .sort((left, right) => left.rank - right.rank || left.model.id.localeCompare(right.model.id))
      .slice(0, limit)
      .map(entry => entry.model);
  }

  private async load(): Promise<Catalog> {
    if (this.cache && Date.now() - this.cache.fetchedAt < CACHE_TTL_MS) return this.cache;
    this.pending ??= this.fetchCatalog().then(catalog => {
      this.cache = catalog;
      return catalog;
    }).finally(() => { this.pending = null; });
    return this.pending;
  }

  /** Starts loading in the background so the first catalog view does not wait on the download. */
  warm(): void {
    this.load().catch(() => undefined);
  }

  private async fetchCatalog(): Promise<Catalog> {
    try {
      return await this.downloadCatalog();
    } catch {
      return this.downloadCatalog();
    }
  }

  private async downloadCatalog(): Promise<Catalog> {
    const response = await fetch(this.url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'error' });
    if (!response.ok) throw new Error(`Model catalog responded ${response.status}`);
    const text = await response.text();
    if (text.length > MAX_CATALOG_BYTES) throw new Error('Model catalog is unexpectedly large');
    return { providers: parseCatalog(JSON.parse(text) as unknown), fetchedAt: Date.now() };
  }
}

export function parseCatalog(raw: unknown): Map<string, CatalogProvider> {
  const providers = new Map<string, CatalogProvider>();
  if (!raw || typeof raw !== 'object') return providers;
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    const entry = record(value);
    if (!entry) continue;
    const baseUrl = typeof entry.api === 'string' && !entry.api.includes('${') ? entry.api.replace(/\/$/, '') : null;
    const kind = providerKind(typeof entry.npm === 'string' ? entry.npm : '', baseUrl);
    if (!kind) continue;
    const models = new Map<string, CatalogModel>();
    for (const [modelId, modelValue] of Object.entries(record(entry.models) ?? {})) {
      const model = catalogModel(modelId, record(modelValue));
      if (model) models.set(modelId, model);
    }
    if (models.size === 0) continue;
    providers.set(id, {
      id, name: typeof entry.name === 'string' ? entry.name : id, kind, baseUrl,
      doc: typeof entry.doc === 'string' ? entry.doc : null, models,
    });
  }
  return providers;
}

function providerKind(npm: string, baseUrl: string | null): AssistantModelProvider | null {
  if (npm === '@ai-sdk/openai') return 'openai';
  if (npm === '@ai-sdk/anthropic') return 'anthropic';
  if (npm === '@ai-sdk/google') return 'google';
  return baseUrl ? 'openai-compatible' : null;
}

function catalogModel(id: string, value: Record<string, unknown> | null): CatalogModel | null {
  if (!value || typeof value.type === 'string') return null;
  const modalities = record(value.modalities);
  const input = Array.isArray(modalities?.input) ? modalities.input : [];
  const output = Array.isArray(modalities?.output) ? modalities.output : ['text'];
  if (!output.includes('text')) return null;
  const limit = record(value.limit);
  const context = clamp(positiveNumber(limit?.context) ?? DEFAULT_CONTEXT_WINDOW, 2_048, 2_000_000);
  const inputLimit = positiveNumber(limit?.input);
  return {
    id,
    name: typeof value.name === 'string' ? value.name : id,
    supportsImages: input.includes('image'),
    reasoning: value.reasoning === true,
    toolCall: value.tool_call === true,
    contextWindow: context,
    maxInputTokens: inputLimit && inputLimit < context ? Math.max(inputLimit, 1_024) : null,
    maxOutputTokens: clamp(positiveNumber(limit?.output) ?? DEFAULT_MAX_OUTPUT_TOKENS, 1, 2_000_000),
    reasoningLevels: value.reasoning === true ? reasoningLevels(value.reasoning_options) : ['off'],
    modes: catalogModes(record(record(value.experimental)?.modes)),
    cost: modelCost(record(value.cost)),
  };
}

function reasoningLevels(options: unknown): AssistantReasoning[] | null {
  if (!Array.isArray(options)) return null;
  const effort = options.map(record).find(option => option?.type === 'effort');
  if (!effort || !Array.isArray(effort.values)) return null;
  const levels = new Set(effort.values.map(level => level === 'none' ? 'off' : level));
  const known = REASONING_LEVELS.filter(level => levels.has(level));
  return known.length > 0 ? known : null;
}

function catalogModes(raw: Record<string, unknown> | null): Record<string, AssistantModelMode> {
  const modes: Record<string, AssistantModelMode> = {};
  for (const [name, value] of Object.entries(raw ?? {})) {
    const provider = record(record(value)?.provider);
    const body = Object.fromEntries(Object.entries(record(provider?.body) ?? {})
      .filter(([key, field]) => MODE_BODY_FIELDS.has(key) && typeof field === 'string'));
    const headers = Object.fromEntries(Object.entries(record(provider?.headers) ?? {})
      .filter((entry): entry is [string, string] => MODE_HEADERS.has(entry[0].toLowerCase()) && typeof entry[1] === 'string')
      .map(([key, field]) => [key.toLowerCase(), field]));
    if (Object.keys(body).length === 0 || name.length > 40) continue;
    modes[name] = { body, headers, cost: modelCost(record(record(value)?.cost)) };
  }
  return modes;
}

function modelCost(cost: Record<string, unknown> | null): AssistantModelCost | null {
  if (typeof cost?.input !== 'number' || typeof cost.output !== 'number') return null;
  return {
    input: cost.input,
    output: cost.output,
    cacheRead: typeof cost.cache_read === 'number' ? cost.cache_read : 0,
    cacheWrite: typeof cost.cache_write === 'number' ? cost.cache_write : 0,
  };
}

/** Provider ids vary: "models/gemini-2.5-pro", "deepseek/deepseek-v4-pro", "gpt-4.1-2025-04-14". */
function matchKeys(modelId: string): string[] {
  const keys = new Set<string>();
  const add = (value: string) => { if (value) keys.add(value); };
  const trimmed = modelId.trim();
  add(trimmed);
  add(trimmed.replace(/^models\//, ''));
  const lastSegment = trimmed.split('/').at(-1) ?? trimmed;
  add(lastSegment);
  add(lastSegment.replace(/-\d{4}-\d{2}-\d{2}$/, '').replace(/-\d{8}$/, ''));
  // Relays often spell catalog ids with capitals.
  for (const key of [...keys]) add(key.toLowerCase());
  return [...keys];
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function positiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
