import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  closeRuntime,
  createRuntime,
  decryptFeishuUserCredential,
  encryptFeishuUserCredential,
  feishuUserCredentials,
  people,
  roleGrants,
  tenants,
  type Runtime,
} from '@yfp/database';
import type { Actor } from '@yfp/contracts';
import { FeishuDocumentMetadataResolver, parseFeishuDocumentUrl } from '../src/feishu-document-metadata.js';
import { clearTestModuleState, provisionTestModules } from './module-fixtures.js';

const environmentNames = ['FEISHU_TOKEN_ENCRYPTION_KEY', 'FEISHU_APP_ID', 'FEISHU_APP_SECRET'] as const;
type EnvironmentName = typeof environmentNames[number];

let runtime: Runtime;
const fixtureTenants = new Set<string>();
let originalEnvironment: Partial<Record<EnvironmentName, string | undefined>> = {};

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
}, 30_000);

beforeEach(() => {
  originalEnvironment = Object.fromEntries(environmentNames.map(name => [name, process.env[name]]));
  process.env.FEISHU_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 19).toString('base64url');
  process.env.FEISHU_APP_ID = 'cli_metadata_test';
  process.env.FEISHU_APP_SECRET = 'metadata-test-secret';
});

afterEach(async () => {
  for (const name of environmentNames) {
    const value = originalEnvironment[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  for (const tenantId of fixtureTenants) {
    await runtime.db.delete(feishuUserCredentials).where(eq(feishuUserCredentials.tenantId, tenantId));
    await runtime.db.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
    await clearTestModuleState(runtime.db, tenantId);
    await runtime.db.delete(people).where(eq(people.tenantId, tenantId));
    await runtime.db.delete(tenants).where(eq(tenants.id, tenantId));
  }
  fixtureTenants.clear();
});

afterAll(async () => {
  if (runtime) await closeRuntime(runtime);
});

type Fixture = { tenantId: string; permitted: Actor; denied: Actor };

async function fixture(): Promise<Fixture> {
  const tenantId = randomUUID();
  const permitted: Actor = { tenantId, personId: randomUUID() };
  const denied: Actor = { tenantId, personId: randomUUID() };
  fixtureTenants.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '飞书元数据测试', feishuTenantKey: `metadata_${tenantId}` });
  await provisionTestModules(runtime, tenantId);
  await runtime.db.insert(people).values([
    { id: permitted.personId, tenantId, name: '已授权成员' },
    { id: denied.personId, tenantId, name: '未授权成员' },
  ]);
  return { tenantId, permitted, denied };
}

async function saveCredential(actor: Actor, values: {
  accessToken?: string;
  accessTokenExpiresAt?: string;
  refreshToken?: string | null;
  refreshTokenExpiresAt?: string | null;
} = {}): Promise<void> {
  const accessToken = values.accessToken ?? 'viewer-access-token';
  const refreshToken = values.refreshToken === undefined ? 'viewer-refresh-token' : values.refreshToken;
  await runtime.db.insert(feishuUserCredentials).values({
    tenantId: actor.tenantId,
    personId: actor.personId,
    accessTokenEncrypted: encryptFeishuUserCredential(accessToken),
    accessTokenExpiresAt: values.accessTokenExpiresAt ?? new Date(Date.now() + 60_000).toISOString(),
    refreshTokenEncrypted: refreshToken ? encryptFeishuUserCredential(refreshToken) : null,
    refreshTokenExpiresAt: values.refreshTokenExpiresAt ?? new Date(Date.now() + 60_000).toISOString(),
  });
}

describe('Feishu document metadata', () => {
  it('rejects non-HTTPS and non-Feishu hosts before any upstream request', () => {
    for (const url of [
      'http://feishu.cn/docx/doxcn1234567890123456789012',
      'https://feishu.cn.evil.example/docx/doxcn1234567890123456789012',
      'https://user:pass@feishu.cn/docx/doxcn1234567890123456789012',
    ]) {
      try {
        parseFeishuDocumentUrl(url);
        throw new Error('Expected document URL rejection');
      } catch (error) {
        expect(error).toMatchObject({ code: 'DOCUMENT_REFERENCE_UNSUPPORTED' });
      }
    }
  });

  it('returns an explicit unavailable state when token encryption is not configured', async () => {
    const f = await fixture();
    delete process.env.FEISHU_TOKEN_ENCRYPTION_KEY;
    let upstreamCalls = 0;
    const resolver = new FeishuDocumentMetadataResolver(runtime, async () => {
      upstreamCalls += 1;
      return new Response('{}');
    });

    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/docx/doxcn1234567890123456789012'))
      .resolves.toMatchObject({ title: null, sourceAuthorized: false, status: 'unavailable' });
    expect(upstreamCalls).toBe(0);
  });

  it('isolates document titles by viewer credentials and reports missing credentials as reconnect required', async () => {
    const f = await fixture();
    await saveCredential(f.permitted);
    const requestedUrls: string[] = [];
    const resolver = new FeishuDocumentMetadataResolver(runtime, async (input, init) => {
      requestedUrls.push(String(input));
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer viewer-access-token');
      return new Response(JSON.stringify({ code: 0, data: { document: { title: '仅已授权用户可见' } } }), { status: 200 });
    });

    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/docx/doxcn1234567890123456789012'))
      .resolves.toMatchObject({ title: '仅已授权用户可见', sourceAuthorized: true, status: 'linked' });
    await expect(resolver.resolveFeishuDocumentReference(f.denied, 'https://feishu.cn/docx/doxcn1234567890123456789012'))
      .resolves.toMatchObject({ title: null, sourceAuthorized: false, status: 'reconnect_required' });
    expect(requestedUrls).toEqual(['https://open.feishu.cn/open-apis/docx/v1/documents/doxcn1234567890123456789012']);
  });

  it('uses the official title endpoints and exposes Feishu access denial as restricted', async () => {
    const f = await fixture();
    await saveCredential(f.permitted);
    const responses: Record<string, unknown> = {
      'https://open.feishu.cn/open-apis/docx/v1/documents/doxcn1234567890123456789012': { code: 0, data: { document: { title: '文档标题' } } },
      'https://open.feishu.cn/open-apis/wiki/v2/spaces/get_node?token=wikcn1234567890123456789012': { code: 0, data: { node: { title: '知识库标题' } } },
      'https://open.feishu.cn/open-apis/sheets/v3/spreadsheets/shtcn1234567890123456789012': { code: 0, data: { spreadsheet: { title: '表格标题' } } },
      'https://open.feishu.cn/open-apis/bitable/v1/apps/appcn1234567890123456789012': { code: 0, data: { app: { name: '多维表格标题' } } },
    };
    const resolver = new FeishuDocumentMetadataResolver(runtime, async input => {
      const body = responses[String(input)];
      if (!body) return new Response(JSON.stringify({ code: 131006 }), { status: 403 });
      return new Response(JSON.stringify(body), { status: 200 });
    });

    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/docx/doxcn1234567890123456789012')).resolves.toMatchObject({ kind: 'docx', title: '文档标题', status: 'linked' });
    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/wiki/wikcn1234567890123456789012')).resolves.toMatchObject({ kind: 'wiki', title: '知识库标题', status: 'linked' });
    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/sheets/shtcn1234567890123456789012')).resolves.toMatchObject({ kind: 'sheet', title: '表格标题', status: 'linked' });
    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/base/appcn1234567890123456789012')).resolves.toMatchObject({ kind: 'bitable', title: '多维表格标题', status: 'linked' });
    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/docx/doxcnDenied123456789012345678')).resolves.toMatchObject({ title: null, sourceAuthorized: false, status: 'restricted' });
  });
  it('maps documented token and resource errors to reconnect or not-found states', async () => {
    const f = await fixture();
    await saveCredential(f.permitted);
    const responses: Record<string, { body: unknown; status: number }> = {
      'https://open.feishu.cn/open-apis/docx/v1/documents/doxcnTokenInvalid12345678901234': { body: { code: 20005 }, status: 200 },
      'https://open.feishu.cn/open-apis/docx/v1/documents/doxcnTokenExpired12345678901234': { body: { code: 20006 }, status: 200 },
      'https://open.feishu.cn/open-apis/docx/v1/documents/doxcnDeleted12345678901234567': { body: { code: 1770003 }, status: 400 },
      'https://open.feishu.cn/open-apis/wiki/v2/spaces/get_node?token=wikcnMissing12345678901234567': { body: { code: 131005 }, status: 400 },
      'https://open.feishu.cn/open-apis/sheets/v3/spreadsheets/shtcnDeleted12345678901234567': { body: { code: 1310249 }, status: 400 },
      'https://open.feishu.cn/open-apis/bitable/v1/apps/appcnMissing12345678901234567': { body: { code: 1254040 }, status: 200 },
      'https://open.feishu.cn/open-apis/docx/v1/documents/doxcnHttpNotFound12345678901234': { body: { code: 0 }, status: 404 },
    };
    const resolver = new FeishuDocumentMetadataResolver(runtime, async input => {
      const response = responses[String(input)];
      if (!response) throw new Error(`Unexpected metadata URL: ${String(input)}`);
      return new Response(JSON.stringify(response.body), { status: response.status });
    });

    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/docx/doxcnTokenInvalid12345678901234')).resolves.toMatchObject({ title: null, sourceAuthorized: false, status: 'reconnect_required' });
    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/docx/doxcnTokenExpired12345678901234')).resolves.toMatchObject({ title: null, sourceAuthorized: false, status: 'reconnect_required' });
    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/docx/doxcnDeleted12345678901234567')).resolves.toMatchObject({ status: 'not_found' });
    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/wiki/wikcnMissing12345678901234567')).resolves.toMatchObject({ status: 'not_found' });
    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/sheets/shtcnDeleted12345678901234567')).resolves.toMatchObject({ status: 'not_found' });
    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/base/appcnMissing12345678901234567')).resolves.toMatchObject({ status: 'not_found' });
    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/docx/doxcnHttpNotFound12345678901234')).resolves.toMatchObject({ status: 'not_found' });
  });


  it('refreshes only expired credentials, rotates the one-time refresh token, and persists ciphertext', async () => {
    const f = await fixture();
    await saveCredential(f.permitted, {
      accessToken: 'expired-access-token',
      accessTokenExpiresAt: new Date(Date.now() - 1_000).toISOString(),
      refreshToken: 'old-refresh-token',
      refreshTokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const requests: Array<{ url: string; authorization: string | null }> = [];
    const resolver = new FeishuDocumentMetadataResolver(runtime, async (input, init) => {
      requests.push({ url: String(input), authorization: new Headers(init?.headers).get('authorization') });
      if (String(input) === 'https://accounts.feishu.cn/oauth/v3/token') {
        expect(init?.method).toBe('POST');
        expect(String(init?.body)).toContain('grant_type=refresh_token');
        expect(String(init?.body)).toContain('refresh_token=old-refresh-token');
        return new Response(JSON.stringify({
          code: 0,
          access_token: 'renewed-access-token',
          expires_in: 7_200,
          refresh_token: 'renewed-refresh-token',
          refresh_token_expires_in: 604_800,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 0, data: { document: { title: '刷新后的标题' } } }), { status: 200 });
    });

    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/docx/doxcn1234567890123456789012'))
      .resolves.toMatchObject({ title: '刷新后的标题', sourceAuthorized: true, status: 'linked' });
    expect(requests).toEqual([
      { url: 'https://accounts.feishu.cn/oauth/v3/token', authorization: null },
      { url: 'https://open.feishu.cn/open-apis/docx/v1/documents/doxcn1234567890123456789012', authorization: 'Bearer renewed-access-token' },
    ]);
    const [stored] = await runtime.db.select().from(feishuUserCredentials).where(and(
      eq(feishuUserCredentials.tenantId, f.tenantId),
      eq(feishuUserCredentials.personId, f.permitted.personId),
    ));
    expect(stored?.accessTokenEncrypted).not.toContain('renewed-access-token');
    expect(decryptFeishuUserCredential(stored!.accessTokenEncrypted)).toBe('renewed-access-token');
    expect(decryptFeishuUserCredential(stored!.refreshTokenEncrypted!)).toBe('renewed-refresh-token');
  });
  it('never retains a one-time refresh token when a successful refresh omits its replacement', async () => {
    const f = await fixture();
    await saveCredential(f.permitted, {
      accessToken: 'expired-access-token',
      accessTokenExpiresAt: new Date(Date.now() - 1_000).toISOString(),
      refreshToken: 'one-time-refresh-token',
      refreshTokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    let upstreamCalls = 0;
    const resolver = new FeishuDocumentMetadataResolver(runtime, async input => {
      upstreamCalls += 1;
      if (String(input) === 'https://accounts.feishu.cn/oauth/v3/token') {
        return new Response(JSON.stringify({ code: 0, access_token: 'new-access-token', expires_in: 7_200 }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 0, data: { document: { title: '当前令牌仍可读取' } } }), { status: 200 });
    });

    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/docx/doxcn1234567890123456789012'))
      .resolves.toMatchObject({ title: '当前令牌仍可读取', status: 'linked' });
    const [stored] = await runtime.db.select().from(feishuUserCredentials).where(and(
      eq(feishuUserCredentials.tenantId, f.tenantId),
      eq(feishuUserCredentials.personId, f.permitted.personId),
    ));
    expect(stored?.refreshTokenEncrypted).toBeNull();
    expect(stored?.refreshTokenExpiresAt).toBeNull();
    await runtime.db.update(feishuUserCredentials).set({
      accessTokenExpiresAt: new Date(Date.now() - 1_000).toISOString(),
    }).where(and(
      eq(feishuUserCredentials.tenantId, f.tenantId),
      eq(feishuUserCredentials.personId, f.permitted.personId),
    ));

    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/docx/doxcn1234567890123456789012'))
      .resolves.toMatchObject({ title: null, sourceAuthorized: false, status: 'reconnect_required' });
    expect(upstreamCalls).toBe(2);
  });


  it('reports Feishu refresh configuration as unavailable rather than requesting an ineffective reconnect', async () => {
    const f = await fixture();
    await saveCredential(f.permitted, {
      accessTokenExpiresAt: new Date(Date.now() - 1_000).toISOString(),
      refreshToken: 'refresh-requires-console-setting',
      refreshTokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    let upstreamCalls = 0;
    const resolver = new FeishuDocumentMetadataResolver(runtime, async () => {
      upstreamCalls += 1;
      return new Response(JSON.stringify({ code: 20074 }), { status: 400 });
    });

    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/docx/doxcn1234567890123456789012'))
      .resolves.toMatchObject({ title: null, sourceAuthorized: false, status: 'unavailable' });
    expect(upstreamCalls).toBe(1);
  });

  it('does not refresh expired credentials without a valid refresh token', async () => {
    const f = await fixture();
    await saveCredential(f.permitted, {
      accessTokenExpiresAt: new Date(Date.now() - 1_000).toISOString(),
      refreshToken: null,
      refreshTokenExpiresAt: null,
    });
    let upstreamCalls = 0;
    const resolver = new FeishuDocumentMetadataResolver(runtime, async () => {
      upstreamCalls += 1;
      return new Response('{}');
    });

    await expect(resolver.resolveFeishuDocumentReference(f.permitted, 'https://feishu.cn/docx/doxcn1234567890123456789012'))
      .resolves.toMatchObject({ title: null, sourceAuthorized: false, status: 'reconnect_required' });
    expect(upstreamCalls).toBe(0);
  });
});
