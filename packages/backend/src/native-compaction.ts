import type { AssistantRunModelConfig, NativeCompaction } from '@yfp/database';
import { defaultModelBaseUrl } from './agent-context.js';

/** Stands in for the compacted history until the request payload is built, then is replaced by the provider's items. */
export const NATIVE_COMPACTION_MARKER = '[[yfp:native-compaction]]';
const ANTHROPIC_COMPACTION_BETA = 'compact-2026-09-04';
const COMPACTION_TIMEOUT_MS = 120_000;

type HistoryMessage = { role: 'user' | 'assistant'; content: string };
type PayloadPatch = { transform: (payload: Record<string, unknown>) => Record<string, unknown> | undefined; headers: Record<string, string> };

export function supportsNativeCompaction(config: AssistantRunModelConfig): boolean {
  return config.api === 'openai-responses' || config.api === 'anthropic-messages';
}

/** Opaque provider state is only meaningful to the same model at the same endpoint. */
export function nativeCompactionUsable(config: AssistantRunModelConfig, native: NativeCompaction | null): native is NativeCompaction {
  return Boolean(native && native.api === config.api && native.modelId === config.modelId && native.baseUrl === endpointBase(config));
}

/**
 * Asks the provider to compact the history (OpenAI `POST /responses/compact`, Anthropic on-demand `compaction`).
 * Returns the opaque items to replay and, when the provider exposes one, a readable summary.
 */
export async function requestNativeCompaction(
  config: AssistantRunModelConfig,
  apiKey: string,
  history: HistoryMessage[],
): Promise<{ native: NativeCompaction; summary: string | null }> {
  const base = endpointBase(config);
  if (config.api === 'openai-responses') {
    const body = await post(`${base}/responses/compact`, { authorization: `Bearer ${apiKey}` }, {
      model: config.modelId,
      input: history.map(message => ({ type: 'message', role: message.role, content: message.content })),
    });
    const output = Array.isArray(body.output) ? body.output : [];
    if (!output.some(item => isRecord(item) && item.type === 'compaction')) throw new Error('Provider returned no compaction item');
    return { native: { api: config.api, modelId: config.modelId, baseUrl: base, items: output }, summary: null };
  }
  if (config.api === 'anthropic-messages') {
    const root = base.endsWith('/v1') ? base : `${base}/v1`;
    const body = await post(`${root}/messages`, {
      'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'anthropic-beta': ANTHROPIC_COMPACTION_BETA,
    }, {
      model: config.modelId,
      max_tokens: Math.min(Math.max(config.maxOutputTokens, 4_096), 16_000),
      messages: alternating(history),
      compaction: { type: 'summarize' },
    });
    const block = Array.isArray(body.content) ? body.content.find(item => isRecord(item) && item.type === 'compaction') : undefined;
    if (body.stop_reason !== 'compaction' || !isRecord(block) || typeof block.content !== 'string') {
      throw new Error('Provider returned no compaction block');
    }
    return { native: { api: config.api, modelId: config.modelId, baseUrl: base, items: [block] }, summary: block.content };
  }
  throw new Error('Native compaction is not available for this model protocol');
}

/** Replaces the marker message in the built request with the stored provider items. */
export function nativeCompactionPatch(native: NativeCompaction): PayloadPatch {
  if (native.api === 'anthropic-messages') {
    return {
      headers: { 'anthropic-beta': ANTHROPIC_COMPACTION_BETA },
      transform: payload => replaceMarker(payload, 'messages', rest => [
        { role: 'assistant', content: native.items },
        ...(rest ? [{ role: 'user', content: rest }] : []),
      ]),
    };
  }
  return {
    headers: {},
    transform: payload => replaceMarker(payload, 'input', rest => [
      ...native.items,
      ...(rest ? [{ type: 'message', role: 'user', content: rest }] : []),
    ]),
  };
}

function replaceMarker(
  payload: Record<string, unknown>,
  field: 'messages' | 'input',
  replacement: (rest: unknown[] | null) => unknown[],
): Record<string, unknown> | undefined {
  const entries = payload[field];
  if (!Array.isArray(entries)) return undefined;
  const index = entries.findIndex(entry => isRecord(entry) && entry.role === 'user' && containsMarker(entry.content));
  if (index < 0) return undefined;
  const content = (entries[index] as Record<string, unknown>).content;
  const rest = Array.isArray(content) ? content.filter(part => !containsMarker(part)) : [];
  return { ...payload, [field]: [...entries.slice(0, index), ...replacement(rest.length > 0 ? rest : null), ...entries.slice(index + 1)] };
}

function containsMarker(value: unknown): boolean {
  if (typeof value === 'string') return value.includes(NATIVE_COMPACTION_MARKER);
  if (Array.isArray(value)) return value.some(containsMarker);
  return isRecord(value) && typeof value.text === 'string' && value.text.includes(NATIVE_COMPACTION_MARKER);
}

/** Anthropic expects alternating roles; adjacent turns of one role are joined. */
function alternating(history: HistoryMessage[]): HistoryMessage[] {
  const merged: HistoryMessage[] = [];
  for (const message of history) {
    const last = merged.at(-1);
    if (last?.role === message.role) last.content = `${last.content}\n\n${message.content}`;
    else merged.push({ ...message });
  }
  if (merged[0]?.role === 'assistant') merged.unshift({ role: 'user', content: '（会话开始）' });
  return merged;
}

function endpointBase(config: AssistantRunModelConfig): string {
  return (config.baseUrl ?? defaultModelBaseUrl(config.provider) ?? '').replace(/\/$/, '');
}

async function post(url: string, headers: Record<string, string>, body: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(COMPACTION_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Provider compaction responded ${response.status}`);
  const parsed = await response.json() as unknown;
  if (!isRecord(parsed)) throw new Error('Provider compaction returned an invalid body');
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
