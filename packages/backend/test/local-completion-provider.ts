import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export type LocalCompletionToolInput = Record<string, unknown>;
export type LocalCompletionPlannedReply =
  | { type: 'text'; content: string; finishReason?: 'stop' | 'length' }
  | { type: 'tool'; name: string; input: LocalCompletionToolInput | ((request: Record<string, unknown>) => LocalCompletionToolInput) };


function asRecord(value: unknown, context: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${context} must be an object`);
  }
  return value as Record<string, unknown>;
}

/** Returns function names from the OpenAI chat-completions tool declarations. */
export function exposedToolNames(request: Record<string, unknown>): string[] {
  if (!Array.isArray(request.tools)) throw new Error('OpenAI request is missing tools');
  return request.tools.map((value, index) => {
    const tool = asRecord(value, `tools[${index}]`);
    if (tool.type !== 'function') throw new Error(`tools[${index}] is not a function declaration`);
    const declaration = asRecord(tool.function, `tools[${index}].function`);
    if (typeof declaration.name !== 'string') throw new Error(`tools[${index}].function.name is missing`);
    return declaration.name;
  });
}

/** Parses the most recent OpenAI chat-completions tool result as its JSON object payload. */
export function latestToolResult(request: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(request.messages)) throw new Error('OpenAI request is missing messages');
  for (let index = request.messages.length - 1; index >= 0; index -= 1) {
    const message = asRecord(request.messages[index], `messages[${index}]`);
    if (message.role !== 'tool') continue;
    if (typeof message.tool_call_id !== 'string') throw new Error(`messages[${index}].tool_call_id is missing`);
    if (typeof message.content !== 'string') throw new Error(`messages[${index}].content is not text`);
    return asRecord(JSON.parse(message.content), `messages[${index}].content`);
  }
  throw new Error('OpenAI request has no tool result');
}
/** A controllable OpenAI-compatible streaming provider for backend and Worker process tests. */
export class LocalCompletionProvider {
  private readonly server: Server;
  private address = '';
  readonly requests: Array<Record<string, unknown>> = [];
  readonly requestHeaders: IncomingMessage['headers'][] = [];
  private readonly replies: LocalCompletionPlannedReply[] = [];
  private nextRequestResolver: (() => void) | null = null;
  private hold = false;
  private releaseHold: (() => void) | null = null;
  finishReason: 'stop' | 'length' = 'stop';

  constructor() {
    this.server = createServer((request, response) => {
      void this.handleRequest(request, response).catch(() => {
        if (response.headersSent) {
          response.destroy();
          return;
        }
        response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: 'Local completion provider request failed' }));
      });
    });
  }

  get baseUrl(): string {
    return `${this.address}/v1`;
  }

  queueToolCall(name: string, input: LocalCompletionToolInput | ((request: Record<string, unknown>) => LocalCompletionToolInput)): void {
    this.replies.push({ type: 'tool', name, input });
  }

  queueText(content: string, finishReason: 'stop' | 'length' = 'stop'): void {
    this.replies.push({ type: 'text', content, finishReason });
  }

  reset(): void {
    this.requests.length = 0;
    this.requestHeaders.length = 0;
    this.replies.length = 0;
    this.finishReason = 'stop';
  }

  async start(): Promise<void> {
    const started = Promise.withResolvers<void>();
    this.server.listen(0, '127.0.0.1', started.resolve);
    await started.promise;
    const address = this.server.address();
    if (!address || typeof address === 'string') throw new Error('Local provider did not bind TCP');
    this.address = `http://127.0.0.1:${address.port}`;
  }

  async close(): Promise<void> {
    const closed = Promise.withResolvers<void>();
    this.server.close(error => error ? closed.reject(error) : closed.resolve());
    await closed.promise;
  }

  waitForRequest(): Promise<void> {
    const requested = Promise.withResolvers<void>();
    this.nextRequestResolver = requested.resolve;
    return requested.promise;
  }

  holdNextResponse(): void {
    this.hold = true;
  }

  releaseResponse(): void {
    this.hold = false;
    this.releaseHold?.();
    this.releaseHold = null;
  }

  private async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.statusCode = 404;
      response.end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
    this.requests.push(payload);
    this.requestHeaders.push(request.headers);
    this.nextRequestResolver?.();
    this.nextRequestResolver = null;
    const reply = this.replies.shift() ?? {
      type: 'text',
      content: '这是本地 Pi 兼容提供方的受限回复。',
      finishReason: this.finishReason,
    };
    if (this.hold) {
      this.hold = false;
      const gate = Promise.withResolvers<void>();
      this.releaseHold = gate.resolve;
      await gate.promise;
    }
    this.writeReply(response, reply, payload);
  }

  private writeReply(response: ServerResponse, reply: LocalCompletionPlannedReply, request: Record<string, unknown>): void {
    let input: LocalCompletionToolInput | null = null;
    if (reply.type === 'tool') {
      input = typeof reply.input === 'function' ? reply.input(request) : reply.input;
    }
    const id = `chatcmpl-${randomUUID()}`;
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
    if (reply.type === 'tool') {
      this.writeChunk(response, id, {
        index: 0,
        delta: {
          role: 'assistant',
          tool_calls: [{
            index: 0,
            id: `call-${randomUUID()}`,
            type: 'function',
            function: { name: reply.name, arguments: JSON.stringify(input) },
          }],
        },
        finish_reason: null,
      });
      this.writeChunk(response, id, {
        index: 0,
        delta: {},
        finish_reason: 'tool_calls',
      }, true);
    } else {
      this.writeChunk(response, id, {
        index: 0,
        delta: { role: 'assistant', content: reply.content },
        finish_reason: null,
      });
      this.writeChunk(response, id, {
        index: 0,
        delta: {},
        finish_reason: reply.finishReason ?? this.finishReason,
      }, true);
    }
    response.end('data: [DONE]\n\n');
  }

  private writeChunk(
    response: ServerResponse,
    id: string,
    choice: Record<string, unknown>,
    includeUsage = false,
  ): void {
    response.write(`data: ${JSON.stringify({
      id,
      object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000),
      model: 'fixture-model',
      choices: [choice],
      ...(includeUsage ? { usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 } } : {}),
    })}\n\n`);
  }
}
