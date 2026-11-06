import type { AssistantModelProvider, ModelCatalogProviderView } from '@yfp/contracts';

const DEFAULT_CATALOG_URL = 'https://models.dev/api.json';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 30_000;
const MAX_CATALOG_BYTES = 32 * 1024 * 1024;
/** Defaults applied when a model has no catalog entry; editable afterwards. */
export const DEFAULT_CONTEXT_WINDOW = 128_000;
export const DEFAULT_MAX_OUTPUT_TOKENS = 4_096;
/** Caps the auto-filled output budget; very large catalog limits (e.g. 384k) are rarely wanted per turn. */
const AUTO_MAX_OUTPUT_TOKENS = 32_000;

export type CatalogModel = {
  id: string;
  name: string;
  supportsImages: boolean;
  reasoning: boolean;
  toolCall: boolean;
  contextWindow: number;
  maxOutputTokens: number;
  costInputPerMtok: number | null;
  costOutputPerMtok: number | null;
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
  const cost = record(value.cost);
  const context = positiveNumber(limit?.context);
  const outputLimit = positiveNumber(limit?.output);
  return {
    id,
    name: typeof value.name === 'string' ? value.name : id,
    supportsImages: input.includes('image'),
    reasoning: value.reasoning === true,
    toolCall: value.tool_call === true,
    contextWindow: clamp(context ?? DEFAULT_CONTEXT_WINDOW, 2_048, 2_000_000),
    maxOutputTokens: clamp(Math.min(outputLimit ?? DEFAULT_MAX_OUTPUT_TOKENS, AUTO_MAX_OUTPUT_TOKENS), 1, 200_000),
    costInputPerMtok: typeof cost?.input === 'number' ? cost.input : null,
    costOutputPerMtok: typeof cost?.output === 'number' ? cost.output : null,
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
