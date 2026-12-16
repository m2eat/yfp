import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  closeRuntime,
  createRuntime,
  decryptFeishuUserCredential,
  encryptFeishuUserCredential,
  externalIdentities,
  feishuUserCredentials,
  people,
  roleGrants,
  sessions,
  tenants,
  type Runtime,
} from '@yfp/database';
import { AuthService } from '../src/auth.js';
import { clearTestModuleState } from './module-fixtures.js';

const appId = 'cli_auth_metadata_test';
const tenantKey = 'tenant_auth_metadata_test';
const openId = 'ou_auth_metadata_test';
const environmentNames = ['APP_ORIGIN', 'FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TENANT_KEY', 'FEISHU_TOKEN_ENCRYPTION_KEY'] as const;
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
  process.env.APP_ORIGIN = 'https://metadata-auth.example.test';
  process.env.FEISHU_APP_ID = appId;
  process.env.FEISHU_APP_SECRET = 'auth-metadata-secret';
  process.env.FEISHU_TENANT_KEY = tenantKey;
  process.env.FEISHU_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 23).toString('base64url');
});

afterEach(async () => {
  for (const name of environmentNames) {
    const value = originalEnvironment[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  for (const tenantId of fixtureTenants) {
    await clearTestModuleState(runtime.db, tenantId);
    await runtime.db.delete(sessions).where(eq(sessions.tenantId, tenantId));
    await runtime.db.delete(feishuUserCredentials).where(eq(feishuUserCredentials.tenantId, tenantId));
    await runtime.db.delete(externalIdentities).where(eq(externalIdentities.tenantId, tenantId));
    await runtime.db.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
    await runtime.db.delete(people).where(eq(people.tenantId, tenantId));
    await runtime.db.delete(tenants).where(eq(tenants.id, tenantId));
  }
  fixtureTenants.clear();
});

afterAll(async () => {
  if (runtime) await closeRuntime(runtime);
});

async function fixture(): Promise<{ tenantId: string; personId: string }> {
  const tenantId = randomUUID();
  const personId = randomUUID();
  fixtureTenants.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '授权凭据测试', feishuTenantKey: tenantKey });
  await runtime.db.insert(people).values({ id: personId, tenantId, name: '已预置成员' });
  await runtime.db.insert(externalIdentities).values({
    id: randomUUID(),
    tenantId,
    personId,
    providerTenantKey: tenantKey,
    appId,
    openId,
  });
  return { tenantId, personId };
}

function feishuOAuthFetcher(): typeof fetch {
  return async (input, init) => {
    if (String(input) === 'https://accounts.feishu.cn/oauth/v3/token') {
      expect(init?.method).toBe('POST');
      expect(String(init?.body)).toContain('grant_type=authorization_code');
      return new Response(JSON.stringify({
        code: 0,
        access_token: 'oauth-user-access-token',
        expires_in: 7_200,
        refresh_token: 'oauth-user-refresh-token',
        refresh_token_expires_in: 604_800,
      }), { status: 200 });
    }
    expect(String(input)).toBe('https://open.feishu.cn/open-apis/authen/v1/user_info');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer oauth-user-access-token');
    return new Response(JSON.stringify({ code: 0, data: { open_id: openId, tenant_key: tenantKey } }), { status: 200 });
  };
}


describe('Feishu OAuth user credentials', () => {

  it('requests offline/document scopes only after explicit document consent and persists credentials encrypted', async () => {
    const f = await fixture();
    const auth = new AuthService(runtime, { fetcher: feishuOAuthFetcher() });
    const start = await auth.start({ documents: true });
    expect(new URL(start.authorizationUrl).searchParams.get('scope'))
      .toBe('offline_access docx:document:readonly docx:document drive:drive.metadata:readonly wiki:node:read sheets:spreadsheet:readonly base:app:read');
    const state = new URL(start.authorizationUrl).searchParams.get('state');
    if (!state) throw new Error('OAuth state missing from authorization URL');
    await auth.callback({ code: 'one-time-authorization-code', state }, { cookie: start.stateCookie });

    const [credential] = await runtime.db.select().from(feishuUserCredentials).where(and(
      eq(feishuUserCredentials.tenantId, f.tenantId),
      eq(feishuUserCredentials.personId, f.personId),
    ));
    expect(credential?.accessTokenEncrypted).not.toContain('oauth-user-access-token');
    expect(decryptFeishuUserCredential(credential!.accessTokenEncrypted)).toBe('oauth-user-access-token');
    expect(decryptFeishuUserCredential(credential!.refreshTokenEncrypted!)).toBe('oauth-user-refresh-token');
    expect(Date.parse(credential!.accessTokenExpiresAt)).toBeGreaterThan(Date.now());
    expect(Date.parse(credential!.refreshTokenExpiresAt!)).toBeGreaterThan(Date.now());
  });

  it('keeps ordinary login scope-free and preserves an existing document credential', async () => {
    const f = await fixture();
    await runtime.db.insert(feishuUserCredentials).values({
      tenantId: f.tenantId,
      personId: f.personId,
      accessTokenEncrypted: encryptFeishuUserCredential('retained-document-access-token'),
      accessTokenExpiresAt: new Date(Date.now() + 7_200_000).toISOString(),
      refreshTokenEncrypted: encryptFeishuUserCredential('retained-document-refresh-token'),
      refreshTokenExpiresAt: new Date(Date.now() + 604_800_000).toISOString(),
    });
    const auth = new AuthService(runtime, { fetcher: feishuOAuthFetcher() });
    const start = await auth.start();
    expect(new URL(start.authorizationUrl).searchParams.has('scope')).toBe(false);
    const state = new URL(start.authorizationUrl).searchParams.get('state');
    if (!state) throw new Error('OAuth state missing from authorization URL');
    await auth.callback({ code: 'one-time-authorization-code', state }, { cookie: start.stateCookie });

    const [credential] = await runtime.db.select().from(feishuUserCredentials).where(and(
      eq(feishuUserCredentials.tenantId, f.tenantId),
      eq(feishuUserCredentials.personId, f.personId),
    ));
    expect(decryptFeishuUserCredential(credential!.accessTokenEncrypted)).toBe('retained-document-access-token');
    expect(decryptFeishuUserCredential(credential!.refreshTokenEncrypted!)).toBe('retained-document-refresh-token');
  });

  it('keeps normal login working when optional token encryption is absent', async () => {
    const f = await fixture();
    delete process.env.FEISHU_TOKEN_ENCRYPTION_KEY;
    const auth = new AuthService(runtime, { fetcher: feishuOAuthFetcher() });
    const start = await auth.start({ documents: true });
    expect(new URL(start.authorizationUrl).searchParams.has('scope')).toBe(false);
    const state = new URL(start.authorizationUrl).searchParams.get('state');
    if (!state) throw new Error('OAuth state missing from authorization URL');
    await auth.callback({ code: 'one-time-authorization-code', state }, { cookie: start.stateCookie });

    const credentials = await runtime.db.select().from(feishuUserCredentials).where(and(
      eq(feishuUserCredentials.tenantId, f.tenantId),
      eq(feishuUserCredentials.personId, f.personId),
    ));
    expect(credentials).toEqual([]);
    const activeSessions = await runtime.db.select().from(sessions).where(and(
      eq(sessions.tenantId, f.tenantId),
      eq(sessions.personId, f.personId),
    ));
    expect(activeSessions).toHaveLength(1);
  });

  it('signs in inside the Feishu client with the JSSDK code, without a redirect URI or document credentials', async () => {
    const f = await fixture();
    const bodies: string[] = [];
    const recording = feishuOAuthFetcher();
    const auth = new AuthService(runtime, { fetcher: async (input, init) => {
      if (String(input) === 'https://accounts.feishu.cn/oauth/v3/token') bodies.push(String(init?.body));
      return recording(input, init);
    } });
    expect(auth.clientSignInConfig()).toEqual({ appId });

    const { sessionCookie } = await auth.signInWithClientCode('jssdk-one-time-code', { cookie: '' });
    expect(sessionCookie).toMatch(/^yfp_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=28800; Secure$/);
    expect(bodies).toHaveLength(1);
    expect(new URLSearchParams(bodies[0]).get('code')).toBe('jssdk-one-time-code');
    expect(new URLSearchParams(bodies[0]).has('redirect_uri')).toBe(false);

    const token = decodeURIComponent(sessionCookie.split(';')[0]!.slice('yfp_session='.length));
    const signedIn = await auth.authenticate({ headers: { cookie: `yfp_session=${encodeURIComponent(token)}` } });
    expect(signedIn?.actor).toEqual({ tenantId: f.tenantId, personId: f.personId });
    const credentials = await runtime.db.select().from(feishuUserCredentials).where(eq(feishuUserCredentials.tenantId, f.tenantId));
    expect(credentials).toEqual([]);
  });

  it('refuses a JSSDK sign-in for a Feishu person who was never provisioned', async () => {
    await fixture();
    const auth = new AuthService(runtime, { fetcher: async (input, init) => {
      if (String(input) === 'https://accounts.feishu.cn/oauth/v3/token') return feishuOAuthFetcher()(input, init);
      return new Response(JSON.stringify({ code: 0, data: { open_id: 'ou_stranger', tenant_key: tenantKey } }), { status: 200 });
    } });
    await expect(auth.signInWithClientCode('jssdk-one-time-code', { cookie: '' })).rejects.toMatchObject({ status: 403, code: 'identity_not_provisioned' });
  });
});
