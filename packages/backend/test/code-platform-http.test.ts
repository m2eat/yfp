import { createServer, type RequestListener, type Server } from 'node:http';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { codePlatformAllowedOrigins, codePlatformAllowsAnyOrigin, createCodeHttp, normalizeCodeInstanceUrl } from '../src/code-platform-http.js';

const servers: Server[] = [];
async function listen(handler: RequestListener) {
  const server = createServer(handler);
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing HTTP test address');
  return `http://127.0.0.1:${address.port}`;
}
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

describe('code platform transport security boundaries', () => {
  it('requires an administrator-approved HTTPS origin or explicit isolated loopback permission', () => {
    vi.stubEnv('CODE_PLATFORM_ALLOWED_ORIGINS', 'https://code.example.test');
    vi.stubEnv('CODE_PLATFORM_ALLOW_LOOPBACK', 'false');
    expect(normalizeCodeInstanceUrl('https://code.example.test/team/')).toBe('https://code.example.test/team');
    for (const url of ['https://other.example.test', 'http://code.example.test', 'http://127.0.0.1:3000', 'https://user:secret@code.example.test', 'https://code.example.test?token=secret']) {
      expect(() => normalizeCodeInstanceUrl(url)).toThrow();
    }
  });

  it('allows any HTTPS instance when the deployment allows `*`, and nothing else besides', () => {
    vi.stubEnv('CODE_PLATFORM_ALLOWED_ORIGINS', '*');
    vi.stubEnv('CODE_PLATFORM_ALLOW_LOOPBACK', 'false');
    expect(codePlatformAllowsAnyOrigin()).toBe(true);
    expect(codePlatformAllowedOrigins()).toEqual(['https://github.com', 'https://gitlab.com']);
    expect(normalizeCodeInstanceUrl('https://code.ylzjxjsf.com/')).toBe('https://code.ylzjxjsf.com');
    expect(normalizeCodeInstanceUrl('https://gitlab.intranet:8443')).toBe('https://gitlab.intranet:8443');
    // Still HTTPS only, no credentials in the address, and loopback only with its own switch.
    for (const url of ['http://code.example.test', 'https://user:secret@code.example.test', 'https://code.example.test?token=secret', 'https://127.0.0.1', 'https://127.0.0.2', 'https://localhost', 'https://git.localhost', 'https://[::1]', 'https://169.254.169.254', 'https://0.0.0.0']) {
      expect(() => normalizeCodeInstanceUrl(url)).toThrow();
    }
  });

  it('never forwards credentials through redirects or paths outside the authorized API root', async () => {
    vi.stubEnv('CODE_PLATFORM_ALLOW_LOOPBACK', 'true');
    let escapedRequests = 0;
    const destination = await listen((_request, response) => { escapedRequests++; response.end('{}'); });
    const origin = await listen((_request, response) => { response.writeHead(302, { location: `${destination}/steal` }); response.end(); });
    const client = createCodeHttp({ instanceUrl: `${origin}/gitea`, repository: 'owner/repo', token: 'private-credential' }, 'gitea');
    for (const path of [`${destination}/steal`, `//127.0.0.1/steal`, '../steal', '/../../../steal']) {
      await expect(client.json(path)).rejects.toMatchObject({ code: 'CODE_PLATFORM_PATH_INVALID' });
    }
    await expect(client.json('repos/owner/repo')).rejects.toMatchObject({ code: 'CODE_PLATFORM_NETWORK_ERROR' });
    expect(escapedRequests).toBe(0);
  });

  it('does not disclose an error body containing credentials or repository data', async () => {
    vi.stubEnv('CODE_PLATFORM_ALLOW_LOOPBACK', 'true');
    const origin = await listen((_request, response) => { response.writeHead(403); response.end('private-credential private-source-code'); });
    const client = createCodeHttp({ instanceUrl: origin, repository: 'owner/repo', token: 'private-credential' }, 'gitea');
    const error = await client.json('repos/owner/repo').catch(error => error);
    expect(error).toMatchObject({ status: 502, code: 'CODE_PLATFORM_HTTP_403' });
    expect(String(error)).not.toMatch(/private-credential|private-source-code/);
  });

  it('rejects oversized evidence and an aborted operation rather than accepting partial facts', async () => {
    vi.stubEnv('CODE_PLATFORM_ALLOW_LOOPBACK', 'true');
    let requests = 0;
    const origin = await listen((_request, response) => { requests++; response.end('x'.repeat(8 * 1024 * 1024 + 1)); });
    const access = { instanceUrl: origin, repository: 'owner/repo', token: 'test-only' };
    await expect(createCodeHttp(access, 'gitea').text('repos/owner/repo')).rejects.toMatchObject({ code: 'CODE_PLATFORM_RESPONSE_LIMIT' });
    const controller = new AbortController();
    controller.abort();
    await expect(createCodeHttp({ ...access, signal: controller.signal }, 'gitea').json('repos/owner/repo')).rejects.toMatchObject({ code: 'CODE_PLATFORM_TIMEOUT' });
    expect(requests).toBe(1);
  });
});
