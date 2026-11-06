import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssistantRunModelConfig } from '@yfp/database';
import { compressionBudget, createPiRuntime, modeRequestOptions } from '../src/agent-context.js';
import { LocalCompletionProvider } from './local-completion-provider.js';

let provider: LocalCompletionProvider;

beforeAll(async () => {
  provider = new LocalCompletionProvider();
  await provider.start();
});

afterAll(async () => {
  await provider?.close();
});

function config(overrides: Partial<AssistantRunModelConfig> = {}): AssistantRunModelConfig {
  return {
    id: 'mode-fixture', provider: 'openai-compatible', api: 'openai-completions', modelId: 'fixture-model', baseUrl: provider.baseUrl,
    apiKeyEncrypted: '', supportsImages: false, contextWindow: 400_000, maxOutputTokens: 128_000, reasoning: 'off', maxSteps: 4,
    timeoutMs: 15_000, contextStrategy: 'summary', compressionThreshold: 0.75, maxCostUsd: null, version: 1, ...overrides,
  };
}

describe('catalog model modes', () => {
  it('adds the mode body fields and appends mode headers to the request', async () => {
    const fast = config({
      mode: { name: 'fast', body: { service_tier: 'priority' }, headers: { 'anthropic-beta': 'fast-mode-2026-02-01' }, cost: { input: 3.5, output: 28, cacheRead: 0, cacheWrite: 0 } },
    });
    const runtime = createPiRuntime(fast, 'fixture-key');
    expect(runtime.model.cost.output).toBe(28);
    provider.queueText('OK');
    await runtime.models.completeSimple(runtime.model, { messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }] }, {
      ...modeRequestOptions(fast), maxTokens: 16, maxRetries: 0,
    });
    expect(provider.requests.at(-1)).toMatchObject({ service_tier: 'priority', model: 'fixture-model' });
    expect(provider.requestHeaders.at(-1)?.['anthropic-beta']).toBe('fast-mode-2026-02-01');
    expect(provider.requestHeaders.at(-1)?.authorization).toBe('Bearer fixture-key');
  });

  it('leaves standard requests unchanged', async () => {
    const standard = config();
    expect(modeRequestOptions(standard)).toEqual({});
    const runtime = createPiRuntime(standard, 'fixture-key');
    provider.queueText('OK');
    await runtime.models.completeSimple(runtime.model, { messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }] }, { maxTokens: 16, maxRetries: 0 });
    expect(provider.requests.at(-1)).not.toHaveProperty('service_tier');
  });

  it('compresses against the input limit and keeps at most a quarter of the window for output', () => {
    expect(compressionBudget(config({ maxInputTokens: 272_000 }))).toBe(204_000);
    expect(compressionBudget(config({ contextWindow: 128_000, maxOutputTokens: 128_000 }))).toBe(72_000);
    expect(compressionBudget(config({ contextWindow: 200_000, maxOutputTokens: 8_192 }))).toBe(143_856);
  });
});
