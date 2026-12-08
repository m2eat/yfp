import type { CodePlatformId, CodeRepository, CodeRepositoryPage } from '@yfp/contracts';
import type { CodePlatformAccess } from './code-platform.js';
import { DomainError } from './errors.js';

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
const READ_DEADLINE_MS = 30_000;
const defaultOrigins = ['https://github.com', 'https://gitlab.com'];

function configuredOrigins(): string[] {
  return (process.env.CODE_PLATFORM_ALLOWED_ORIGINS ?? '').split(',').map(origin => origin.trim()).filter(Boolean);
}

/** Instance origins the deployment allows by name: GitHub.com, GitLab.com and `CODE_PLATFORM_ALLOWED_ORIGINS`. */
export function codePlatformAllowedOrigins(): string[] {
  return [...new Set([...defaultOrigins, ...configuredOrigins().filter(origin => origin !== '*')])];
}

/**
 * `CODE_PLATFORM_ALLOWED_ORIGINS=*`: any HTTPS instance, intranet ones included, for a deployment whose administrators
 * may point the server at any code platform. Loopback still needs `CODE_PLATFORM_ALLOW_LOOPBACK`.
 */
export function codePlatformAllowsAnyOrigin(): boolean {
  return configuredOrigins().includes('*');
}

export function codePlatformLoopbackAllowed(): boolean {
  return process.env.CODE_PLATFORM_ALLOW_LOOPBACK === 'true';
}

export function normalizeCodeInstanceUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new DomainError(400, 'CODE_INSTANCE_URL_INVALID', '代码平台实例地址无效'); }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const loopback = host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);
  // Link-local (cloud metadata services among them) and unspecified addresses are never an instance.
  if (/^169\.254\./.test(host) || /^fe[89ab][0-9a-f]:/.test(host) || host === '0.0.0.0' || host === '::') {
    throw new DomainError(400, 'CODE_INSTANCE_URL_INVALID', '实例地址不能使用链路本地或未指定地址');
  }
  const localAllowed = codePlatformLoopbackAllowed() && loopback;
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(localAllowed && url.protocol === 'http:'))) {
    throw new DomainError(400, 'CODE_INSTANCE_URL_INVALID', '实例地址须使用 HTTPS，且不能包含凭据、查询或片段');
  }
  if (loopback && !localAllowed) throw new DomainError(403, 'CODE_INSTANCE_NOT_ALLOWED', '本机地址需由部署管理员开启 CODE_PLATFORM_ALLOW_LOOPBACK 后才能使用');
  if (!codePlatformAllowedOrigins().includes(url.origin) && !codePlatformAllowsAnyOrigin() && !localAllowed) {
    throw new DomainError(403, 'CODE_INSTANCE_NOT_ALLOWED', '该实例未加入部署管理员的代码平台允许名单');
  }
  return url.href.replace(/\/+$/, '');
}

export type CodePlatformHttp = {
  json<T = unknown>(path: string): Promise<{ data: T; headers: Headers }>;
  text(path: string): Promise<{ data: string; headers: Headers }>;
};

export function createCodeHttp(access: CodePlatformAccess, provider: CodePlatformId): CodePlatformHttp {
  const instance = normalizeCodeInstanceUrl(access.instanceUrl);
  const base = provider === 'github' && instance === 'https://github.com'
    ? new URL('https://api.github.com/')
    : new URL(`${instance}/${provider === 'github' ? 'api/v3' : provider === 'gitlab' ? 'api/v4' : 'api/v1'}/`);
  const deadline = Date.now() + READ_DEADLINE_MS;
  let totalBytes = 0;

  async function request(path: string): Promise<{ data: string; headers: Headers }> {
    if (/^[a-z][a-z\d+.-]*:/i.test(path) || path.startsWith('//')) {
      throw new DomainError(400, 'CODE_PLATFORM_PATH_INVALID', '代码平台请求必须使用实例内的 API 路径');
    }
    const target = new URL(path.replace(/^\//, ''), base);
    if (target.origin !== base.origin || !target.pathname.startsWith(base.pathname) || target.username || target.password || target.hash) {
      throw new DomainError(400, 'CODE_PLATFORM_PATH_INVALID', '代码平台请求不能离开已授权 API 路径');
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0 || access.signal?.aborted) throw new DomainError(504, 'CODE_PLATFORM_TIMEOUT', '代码平台读取已超时或取消');
    const controller = new AbortController();
    const abort = () => controller.abort();
    access.signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, remaining);
    try {
      const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'yfp-code-review' };
      if (provider === 'github') {
        headers.authorization = `Bearer ${access.token}`;
        headers.accept = 'application/vnd.github+json';
        if (instance === 'https://github.com') headers['x-github-api-version'] = '2022-11-28';
      } else if (provider === 'gitlab') headers['private-token'] = access.token;
      else headers.authorization = `token ${access.token}`;
      const response = await fetch(target, { method: 'GET', headers, redirect: 'error', signal: controller.signal });
      if (!response.ok) {
        await response.body?.cancel();
        const message = response.status === 401 ? '代码平台凭据无效或已过期'
          : response.status === 403 ? '代码平台拒绝访问，请核对仓库权限和令牌范围'
          : response.status === 404 ? '代码平台资源不存在、不可见或该 API 不可用'
          : response.status === 429 ? '代码平台读取受到限流，请稍后重新核对'
          : '代码平台未能返回有效读取结果';
        throw new DomainError(502, `CODE_PLATFORM_HTTP_${response.status}`, message);
      }
      const reader = response.body?.getReader();
      if (!reader) throw new DomainError(502, 'CODE_PLATFORM_EMPTY_RESPONSE', '代码平台未返回响应正文');
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          totalBytes += value.byteLength;
          if (bytes > MAX_RESPONSE_BYTES || totalBytes > MAX_TOTAL_BYTES) {
            await reader.cancel();
            throw new DomainError(502, 'CODE_PLATFORM_RESPONSE_LIMIT', '代码证据超出读取上限，不能视为完整证据');
          }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      return { data: Buffer.concat(chunks).toString('utf8'), headers: response.headers };
    } catch (error) {
      if (error instanceof DomainError) throw error;
      if (controller.signal.aborted) throw new DomainError(504, 'CODE_PLATFORM_TIMEOUT', '代码平台读取已超时或取消');
      throw new DomainError(502, 'CODE_PLATFORM_NETWORK_ERROR', '无法安全读取代码平台；未接受重定向或未知结果');
    } finally {
      clearTimeout(timer);
      access.signal?.removeEventListener('abort', abort);
    }
  }

  return {
    async json<T = unknown>(path: string): Promise<{ data: T; headers: Headers }> {
      const response = await request(path);
      try { return { data: JSON.parse(response.data) as T, headers: response.headers }; }
      catch { throw new DomainError(502, 'CODE_PLATFORM_INVALID_RESPONSE', '代码平台返回了无法解析的证据'); }
    },
    text: request,
  };
}

const REPOSITORY_PAGES = 10;

/**
 * Reads repository list pages until one comes back short, at most `REPOSITORY_PAGES` of them, and keeps those whose
 * name contains `search`. Items the platform returns without a usable identity are skipped.
 */
export async function readRepositoryPages(
  http: CodePlatformHttp,
  pageSize: number,
  path: (page: number) => string,
  items: (data: unknown) => unknown[],
  repository: (item: Record<string, unknown>) => CodeRepository | null,
  search: string,
): Promise<CodeRepositoryPage> {
  const needle = search.trim().toLowerCase();
  const repositories: CodeRepository[] = [];
  for (let page = 1; page <= REPOSITORY_PAGES; page += 1) {
    const batch = items((await http.json<unknown>(path(page))).data);
    for (const item of batch) {
      const parsed = item && typeof item === 'object' ? repository(item as Record<string, unknown>) : null;
      if (parsed && (!needle || parsed.name.toLowerCase().includes(needle))) repositories.push(parsed);
    }
    if (batch.length < pageSize) return { repositories, complete: true };
  }
  return { repositories, complete: false };
}

/** PR (or merge request IID) numbers from a platform's list response, in its order, at most `limit`. */
export function listedPullNumbers(data: unknown, numberField: string, limit: number): number[] {
  if (!Array.isArray(data)) return [];
  const numbers: number[] = [];
  for (const item of data) {
    const value = item && typeof item === 'object' ? (item as Record<string, unknown>)[numberField] : undefined;
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && !numbers.includes(value)) numbers.push(value);
    if (numbers.length >= limit) break;
  }
  return numbers;
}

/** The repository fields the three platforms share in their list responses, under their own names. */
export function listedRepository(item: Record<string, unknown>, nameField: string, urlField: string): CodeRepository | null {
  const id = typeof item.id === 'number' || typeof item.id === 'string' ? String(item.id) : '';
  const name = typeof item[nameField] === 'string' ? item[nameField] as string : '';
  const url = typeof item[urlField] === 'string' && /^https?:\/\//.test(item[urlField] as string) ? item[urlField] as string : '';
  if (!id || !name || !url) return null;
  return { id, name, url, defaultBranch: typeof item.default_branch === 'string' ? item.default_branch : null };
}
