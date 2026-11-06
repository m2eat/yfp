import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AssistantRunModelConfig } from '@yfp/database';
import { createPiRuntime, modeRequestOptions } from '../src/agent-context.js';
import {
  NATIVE_COMPACTION_MARKER, nativeCompactionPatch, nativeCompactionUsable, requestNativeCompaction,
} from '../src/native-compaction.js';

type Captured = { path: string; headers: IncomingHttpHeaders; body: Record<string, unknown> };
let server: Server;
let baseUrl: string;
const captured: Captured[] = [];
const compactionBlock = { type: 'compaction', content: '用户在规划支付系统迁移，已确认分两期上线。', signature: 'sig-abc' };

beforeAll(async () => {
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
    captured.push({ path: request.url ?? '', headers: request.headers, body });
    const reply = (status: number, payload: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
    if (request.url === '/v1/responses/compact') {
      return reply(200, { object: 'response.compaction', output: [
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: '迁移支付系统' }] },
        { type: 'compaction', id: 'cmp_1', encrypted_content: 'gAAAA-opaque' },
      ] });
    }
    if (request.url === '/v1/messages' && body.compaction) {
      return reply(200, { type: 'message', role: 'assistant', stop_reason: 'compaction', content: [compactionBlock] });
    }
    // The follow-up model request only needs to be captured.
    reply(400, { error: { type: 'invalid_request_error', message: 'captured' } });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise(resolve => server?.close(resolve));
});

beforeEach(() => {
  captured.length = 0;
});

function config(overrides: Partial<AssistantRunModelConfig>): AssistantRunModelConfig {
  return {
    id: 'native-fixture', provider: 'openai', api: 'openai-responses', modelId: 'gpt-fixture', baseUrl: `${baseUrl}/v1`,
    apiKeyEncrypted: '', supportsImages: false, contextWindow: 200_000, maxOutputTokens: 8_000, reasoning: 'off', maxSteps: 4,
    timeoutMs: 15_000, contextStrategy: 'native', compressionThreshold: 0.75, maxCostUsd: null, version: 1, ...overrides,
  };
}

const history = [
  { role: 'user' as const, content: '我们要迁移支付系统' },
  { role: 'assistant' as const, content: '建议分两期上线。' },
];

async function sendWithMarker(model: AssistantRunModelConfig, native: Parameters<typeof nativeCompactionPatch>[0]) {
  const runtime = createPiRuntime(model, 'fixture-key');
  await runtime.models.completeSimple(runtime.model, {
    messages: [
      { role: 'user', content: NATIVE_COMPACTION_MARKER, timestamp: 0 },
      { role: 'user', content: '接下来做什么？', timestamp: Date.now() },
    ],
  }, { ...modeRequestOptions(model, nativeCompactionPatch(native)), maxTokens: 64, maxRetries: 0 });
  return captured.at(-1)!;
}

describe('provider-native compaction', () => {
  it('compacts through OpenAI /responses/compact and replays the window in place of the marker', async () => {
    const model = config({});
    const { native, summary } = await requestNativeCompaction(model, 'fixture-key', history);
    expect(summary).toBeNull();
    expect(captured[0]).toMatchObject({
      path: '/v1/responses/compact',
      body: { model: 'gpt-fixture', input: [{ type: 'message', role: 'user', content: '我们要迁移支付系统' }, { type: 'message', role: 'assistant', content: '建议分两期上线。' }] },
    });
    expect(captured[0]!.headers.authorization).toBe('Bearer fixture-key');
    expect(nativeCompactionUsable(model, native)).toBe(true);
    expect(nativeCompactionUsable(config({ modelId: 'other-model' }), native)).toBe(false);

    const request = await sendWithMarker(model, native);
    expect(request.path).toBe('/v1/responses');
    const input = request.body.input as Array<Record<string, unknown>>;
    expect(JSON.stringify(input)).not.toContain(NATIVE_COMPACTION_MARKER);
    expect(input).toContainEqual({ type: 'compaction', id: 'cmp_1', encrypted_content: 'gAAAA-opaque' });
    expect(JSON.stringify(input.at(-1))).toContain('接下来做什么？');
  });

  it('compacts through Anthropic on-demand compaction and starts later requests with the signed block', async () => {
    const model = config({ provider: 'anthropic', api: 'anthropic-messages', modelId: 'claude-fixture', baseUrl });
    const { native, summary } = await requestNativeCompaction(model, 'fixture-key', history);
    expect(summary).toBe(compactionBlock.content);
    expect(captured[0]).toMatchObject({ path: '/v1/messages', body: { model: 'claude-fixture', compaction: { type: 'summarize' } } });
    expect(captured[0]!.headers['anthropic-beta']).toBe('compact-2026-09-04');

    const request = await sendWithMarker(model, native);
    const messages = request.body.messages as Array<Record<string, unknown>>;
    expect(messages[0]).toEqual({ role: 'assistant', content: [compactionBlock] });
    expect(JSON.stringify(messages)).not.toContain(NATIVE_COMPACTION_MARKER);
    expect(JSON.stringify(messages.slice(1))).toContain('接下来做什么？');
    expect(String(request.headers['anthropic-beta'])).toContain('compact-2026-09-04');
  });

  it('reports a provider failure so the caller can fall back to a text summary', async () => {
    await expect(requestNativeCompaction(config({ baseUrl: `${baseUrl}/missing` }), 'fixture-key', history)).rejects.toThrow();
  });
});
