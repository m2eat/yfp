import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import * as lark from '@larksuiteoapi/node-sdk';

export type FeishuProtocolRequest = {
  method: string;
  path: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
};

export type FeishuProtocolResponse = {
  body?: unknown;
  disconnect?: boolean;
  headers?: Record<string, string>;
  status?: number;
};

type RequestMatcher = { method: string; path: string };
type PlannedResponse = FeishuProtocolResponse | ((request: FeishuProtocolRequest) => FeishuProtocolResponse | Promise<FeishuProtocolResponse>);

export class FeishuProtocolHold {
  private released: FeishuProtocolResponse | null = null;
  private request: FeishuProtocolRequest | null = null;
  private readonly requestReady = Promise.withResolvers<FeishuProtocolRequest>();
  private readonly responseReady = Promise.withResolvers<FeishuProtocolResponse>();

  constructor(readonly matcher: RequestMatcher) {}

  waitForRequest(): Promise<FeishuProtocolRequest> {
    return this.request ? Promise.resolve(this.request) : this.requestReady.promise;
  }

  release(response: FeishuProtocolResponse): void {
    if (this.released) throw new Error(`Feishu protocol hold ${this.matcher.method} ${this.matcher.path} was already released`);
    this.released = response;
    this.responseReady.resolve(response);
  }

  async waitForResponse(request: FeishuProtocolRequest): Promise<FeishuProtocolResponse> {
    if (this.request) throw new Error(`Feishu protocol hold ${this.matcher.method} ${this.matcher.path} received more than one request`);
    this.request = request;
    this.requestReady.resolve(request);
    return this.released ?? this.responseReady.promise;
  }
}

/** A loopback-only Feishu protocol endpoint for exercising the real SDK HTTP flow. */
export class FeishuProtocolServer {
  readonly requests: FeishuProtocolRequest[] = [];
  readonly fetcher: typeof fetch;
  private readonly upstreamFetcher: typeof fetch;
  private readonly plans = new Map<string, PlannedResponse[]>();
  private readonly holds = new Map<string, FeishuProtocolHold[]>();
  private readonly server: Server;
  private port: number | null = null;

  private constructor(fetcher: typeof fetch) {
    this.upstreamFetcher = fetcher;
    this.fetcher = (input, init) => this.loopbackFetch(input, init);
    this.server = createServer(async (request, response) => {
      const body = await readRequestBody(request);
      const url = request.url ?? '/';
      const received: FeishuProtocolRequest = {
        method: request.method?.toUpperCase() ?? 'GET',
        path: new URL(url, 'http://loopback.invalid').pathname,
        url,
        headers: request.headers,
        body,
      };
      this.requests.push(received);
      const result = await this.nextResponse(received);
      if (result.disconnect) {
        request.socket.destroy();
        return;
      }
      const status = result.status ?? 200;
      const payload = result.body === undefined ? {} : result.body;
      const encoded = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload), 'utf8');
      response.writeHead(status, {
        'content-type': Buffer.isBuffer(payload) ? 'application/octet-stream' : 'application/json; charset=utf-8',
        'content-length': encoded.byteLength,
        ...result.headers,
      });
      response.end(encoded);
    });
  }

  static async start(fetcher: typeof fetch = fetch): Promise<FeishuProtocolServer> {
    const server = new FeishuProtocolServer(fetcher);
    const started = Promise.withResolvers<void>();
    server.server.once('error', started.reject);
    server.server.listen(0, '127.0.0.1', () => {
      server.server.off('error', started.reject);
      const address = server.server.address();
      if (!address || typeof address === 'string') {
        started.reject(new Error('Feishu protocol server did not bind a TCP port'));
        return;
      }
      server.port = address.port;
      started.resolve();
    });
    await started.promise;
    return server;
  }

  get baseUrl(): string {
    if (!this.port) throw new Error('Feishu protocol server is not listening');
    return `http://127.0.0.1:${this.port}`;
  }

  url(path: string): string {
    return new URL(path, this.baseUrl).toString();
  }

  plan(method: string, path: string, response: PlannedResponse): void {
    const key = requestKey(method, path);
    const queue = this.plans.get(key) ?? [];
    queue.push(response);
    this.plans.set(key, queue);
  }

  hold(method: string, path: string): FeishuProtocolHold {
    const key = requestKey(method, path);
    const hold = new FeishuProtocolHold({ method: method.toUpperCase(), path });
    const queue = this.holds.get(key) ?? [];
    queue.push(hold);
    this.holds.set(key, queue);
    return hold;
  }

  httpInstance(timeoutMs = 30_000): lark.HttpInstance {
    const instance = lark.defaultHttpInstance.create({ maxRedirects: 0, timeout: timeoutMs });
    instance.interceptors.request.use(config => {
      const original = new URL(config.url!);
      if (original.protocol !== 'https:' || original.hostname !== 'open.feishu.cn') throw new Error('Unexpected Feishu protocol host');
      config.baseURL = undefined;
      config.url = this.url(original.pathname + original.search);
      return config;
    }, undefined, { synchronous: true });
    instance.interceptors.response.use(response => '$return_headers' in response.config && response.config.$return_headers
      ? { data: response.data, headers: response.headers }
      : response.data);
    // Preserve the real Axios multipart serializer; its types do not model the SDK response interceptor.
    const transport = instance as unknown as lark.HttpInstance;
    return transport;
  }

  async close(): Promise<void> {
    if (!this.port) return;
    const closed = Promise.withResolvers<void>();
    this.server.close(error => error ? closed.reject(error) : closed.resolve());
    await closed.promise;
    this.port = null;
  }

  private loopbackFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const requested = input instanceof Request ? new URL(input.url) : new URL(input.toString());
    if (requested.protocol !== 'https:' || requested.hostname !== 'open.feishu.cn') throw new Error('Unexpected Feishu protocol host');
    const target = this.url(`${requested.pathname}${requested.search}`);
    if (input instanceof Request && init === undefined) return this.upstreamFetcher(new Request(target, input));
    return this.upstreamFetcher(target, init);
  }

  private async nextResponse(request: FeishuProtocolRequest): Promise<FeishuProtocolResponse> {
    const key = requestKey(request.method, request.path);
    const hold = this.holds.get(key)?.shift();
    if (hold) return hold.waitForResponse(request);
    const plan = this.plans.get(key)?.shift();
    if (plan) return typeof plan === 'function' ? plan(request) : plan;
    if (request.method === 'POST' && request.path === '/open-apis/auth/v3/tenant_access_token/internal') {
      return { body: { code: 0, expire: 3600, tenant_access_token: 'loopback-tenant-token' } };
    }
    return { status: 404, body: { code: 404, msg: `No planned Feishu protocol response for ${request.method} ${request.path}` } };
  }

}

function requestKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${path}`;
}

async function readRequestBody(request: NodeJS.ReadableStream): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of request) parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(parts);
}

