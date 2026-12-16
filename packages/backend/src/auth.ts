import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { siteView, type Actor, type SessionView, type SiteView } from '@yfp/contracts';
import type { Runtime } from '@yfp/database';
import {
  assistantModelProviders,
  assistantModels,
  encryptFeishuUserCredential,
  externalIdentities,
  feishuTokenEncryptionAvailable,
  feishuUserCredentials,
  oauthStates,
  people,
  sessions,
  tenants,
} from '@yfp/database';
import { DomainError } from './errors.js';
import type { AccessService } from './access.js';
import type { AgentPolicyService } from './agent-policy.js';
import { activeOrganizationAdminCount, organizationAdminPredicate } from './grants.js';
import { tenantTransaction, readModuleAvailability } from './tenant-transaction.js';

const SESSION_COOKIE = 'yfp_session';
const OAUTH_STATE_COOKIE = 'yfp_oauth_state';
/** Where to land after signing in, such as the consent page an external Agent sent the person to. */
const RETURN_TO_COOKIE = 'yfp_return_to';
const SESSION_LIFETIME_MS = 8 * 60 * 60 * 1000;
const OAUTH_STATE_LIFETIME_MS = 10 * 60 * 1000;

const oauthTokenResponseSchema = z.object({
  code: z.number().optional(),
  access_token: z.string().optional(),
  expires_in: z.number().int().positive().optional(),
  refresh_token: z.string().optional(),
  refresh_token_expires_in: z.number().int().positive().optional(),
}).passthrough();
const oauthUserResponseSchema = z.object({
  code: z.number().optional(),
  data: z.object({ open_id: z.string().optional(), tenant_key: z.string().optional() }).optional(),
}).passthrough();

export type SessionAuthentication = { actor: Actor; csrfToken: string };
export type AuthenticatedRequest = { headers: unknown; auth?: SessionAuthentication };
export type OAuthStart = { authorizationUrl: string; stateCookie: string; returnToCookie?: string };
export type OAuthCompletion = { sessionCookie: string; clearStateCookie: string; redirectUrl: string; clearReturnToCookie?: string };
export type AuthServiceOptions = { fetcher?: typeof fetch };


export class AuthService {
  private readonly fetcher: typeof fetch;
  private access: AccessService | null = null;

  /** Session views list the person's capabilities once role governance is wired. */
  setAccess(access: AccessService, agentPolicy?: AgentPolicyService): void {
    this.access = access;
    this.agentPolicy = agentPolicy ?? null;
  }

  private agentPolicy: AgentPolicyService | null = null;

  constructor(
    private readonly runtime: Runtime,
    options: AuthServiceOptions = {},
  ) {
    this.fetcher = options.fetcher ?? fetch;
  }

  async authenticate(req: { headers: unknown }): Promise<SessionAuthentication | null> {
    const sessionToken = readCookie(cookieHeader(req.headers), SESSION_COOKIE);
    if (!sessionToken) return null;

    const now = new Date().toISOString();
    const [record] = await this.runtime.db
      .select({
        tenantId: sessions.tenantId,
        personId: sessions.personId,
        csrfToken: sessions.csrfToken,
        active: people.active,
      })
      .from(sessions)
      .innerJoin(people, and(eq(people.tenantId, sessions.tenantId), eq(people.id, sessions.personId)))
      .where(and(eq(sessions.tokenHash, hash(sessionToken)), gt(sessions.expiresAt, now)));

    if (!record || !record.active) return null;
    return { actor: { tenantId: record.tenantId, personId: record.personId }, csrfToken: record.csrfToken };
  }

  requireActor(req: AuthenticatedRequest): Actor {
    if (!req.auth) throw new DomainError(401, 'unauthenticated', '请先登录');
    return req.auth.actor;
  }

  private async agentSummary(actor: Actor): Promise<SessionView['agent']> {
    if (!this.agentPolicy) return { enabled: true, scopes: ['personal', 'project', 'team'], modelIds: [], blockedReason: null };
    const policy = await this.agentPolicy.effective(actor);
    return { enabled: policy.enabled, scopes: policy.scopes, modelIds: policy.modelIds, blockedReason: policy.blockedReason };
  }

  async session(actor: Actor, csrfToken: string): Promise<SessionView> {
    const [identity] = await this.runtime.db
      .select({
        id: people.id,
        name: people.name,
        jobTitle: people.jobTitle,
        skills: people.skills,
        skillLevels: people.skillLevels,
        responsibilities: people.responsibilities,
        active: people.active,
        isAdmin: organizationAdminPredicate(people.tenantId, people.id),
        defaultPage: people.defaultPage,
        workBadge: people.workBadge,
        tenantId: tenants.id,
        tenantName: tenants.name,
        timezone: tenants.timezone,
        siteName: tenants.siteName,
      })
      .from(people)
      .innerJoin(tenants, eq(tenants.id, people.tenantId))
      .where(and(eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId), eq(people.active, true)));

    if (!identity) throw new DomainError(401, 'unauthenticated', '会话已失效');

    const [modelConfigured, modules] = await Promise.all([
      this.hasModelConfiguration(actor.tenantId),
      readModuleAvailability(this.runtime, actor.tenantId),
    ]);
    return {
      person: {
        id: identity.id,
        name: identity.name,
        jobTitle: identity.jobTitle,
        skills: identity.skills,
        skillLevels: identity.skillLevels,
        responsibilities: identity.responsibilities,
        active: identity.active,
      },
      tenant: { id: identity.tenantId, name: identity.tenantName, timezone: identity.timezone },
      isAdmin: identity.isAdmin,
      soleAdmin: identity.isAdmin && await activeOrganizationAdminCount(this.runtime.db, actor.tenantId) === 1,
      preferences: { defaultPage: identity.defaultPage, workBadge: identity.workBadge },
      csrfToken,
      integrations: { feishu: this.hasFeishuConfiguration(), model: modelConfigured },
      capabilities: this.access ? (await this.access.effective(actor)).capabilities : [],
      agent: await this.agentSummary(actor),
      modules,
      site: siteView(identity.siteName),
    };
  }

  /** The site's name before anyone signs in: the organization this deployment's Feishu app belongs to names it. */
  async site(): Promise<SiteView> {
    const tenantKey = process.env.FEISHU_TENANT_KEY?.trim();
    if (!tenantKey) return siteView(null);
    const [tenant] = await this.runtime.db.select({ siteName: tenants.siteName }).from(tenants).where(eq(tenants.feishuTenantKey, tenantKey));
    return siteView(tenant?.siteName);
  }

  async start(options: { documents?: boolean; returnTo?: string } = {}): Promise<OAuthStart> {
    const config = this.feishuConfig();
    const documentsRequested = options.documents === true && feishuTokenEncryptionAvailable();
    const state = oauthState(documentsRequested);
    await this.runtime.db.insert(oauthStates).values({
      stateHash: hash(state),
      expiresAt: new Date(Date.now() + OAUTH_STATE_LIFETIME_MS).toISOString(),
    });

    const authorize = new URL('https://accounts.feishu.cn/open-apis/authen/v1/authorize');
    authorize.searchParams.set('client_id', config.appId);
    authorize.searchParams.set('redirect_uri', config.redirectUrl);
    authorize.searchParams.set('response_type', 'code');
    authorize.searchParams.set('state', state);
    if (documentsRequested) {
      authorize.searchParams.set('scope', 'offline_access docx:document:readonly docx:document drive:drive.metadata:readonly wiki:node:read sheets:spreadsheet:readonly base:app:read');
    }

    const returnTo = options.returnTo === undefined ? null : localPath(options.returnTo);
    return {
      authorizationUrl: authorize.toString(),
      stateCookie: this.cookie(OAUTH_STATE_COOKIE, state, OAUTH_STATE_LIFETIME_MS),
      ...(returnTo ? { returnToCookie: this.cookie(RETURN_TO_COOKIE, returnTo, OAUTH_STATE_LIFETIME_MS) } : {}),
    };
  }

  async callback(query: Record<string, unknown>, headers: unknown): Promise<OAuthCompletion> {
    const config = this.feishuConfig();
    const code = queryString(query.code);
    const state = queryString(query.state);
    const cookieState = readCookie(cookieHeader(headers), OAUTH_STATE_COOKIE);

    if (!code || !state || !cookieState || !sameSecret(state, cookieState)) {
      throw new DomainError(400, 'invalid_oauth_state', '飞书授权状态无效或已过期');
    }

    const [storedState] = await this.runtime.db
      .delete(oauthStates)
      .where(eq(oauthStates.stateHash, hash(state)))
      .returning({ expiresAt: oauthStates.expiresAt });

    const stateExpiresAt = storedState ? Date.parse(storedState.expiresAt) : Number.NaN;
    if (!storedState || !Number.isFinite(stateExpiresAt) || stateExpiresAt <= Date.now()) {
      throw new DomainError(400, 'invalid_oauth_state', '飞书授权状态无效或已过期');
    }

    const token = await this.exchangeCode(config, code, config.redirectUrl);
    const sessionCookie = await this.issueSession(config, token, headers, oauthStateRequestsDocuments(state));

    const returnTo = localPath(readCookie(cookieHeader(headers), RETURN_TO_COOKIE));
    return {
      sessionCookie,
      clearStateCookie: this.clearCookie(OAUTH_STATE_COOKIE),
      redirectUrl: returnTo ? new URL(returnTo, config.appOrigin).toString() : config.appOrigin,
      ...(returnTo ? { clearReturnToCookie: this.clearCookie(RETURN_TO_COOKIE) } : {}),
    };
  }

  /**
   * Signs in from inside the Feishu client without leaving the page: the web app's JSSDK hands the page a one-time code
   * for the person already signed in to Feishu, and this exchanges it like an OAuth callback. There is no OAuth state to
   * check, so the caller must make sure the request came from this site's own pages.
   */
  async signInWithClientCode(code: string, headers: unknown): Promise<{ sessionCookie: string }> {
    const config = this.feishuConfig();
    const token = await this.exchangeCode(config, code, null);
    return { sessionCookie: await this.issueSession(config, token, headers, false) };
  }

  /** What the page inside the Feishu client needs to ask the JSSDK for a sign-in code. */
  clientSignInConfig(): { appId: string } {
    return { appId: this.feishuConfig().appId };
  }

  /** Checks the Feishu person behind a user token may use this site and opens a session for them; returns its cookie. */
  private async issueSession(config: FeishuConfig, token: OAuthToken, headers: unknown, documentsGranted: boolean): Promise<string> {
    const user = await this.fetchUser(token.accessToken);
    if (user.tenantKey !== config.tenantKey) {
      throw new DomainError(403, 'unexpected_feishu_tenant', '该飞书租户未获准访问本系统');
    }

    const [provisioned] = await this.runtime.db
      .select({ tenantId: people.tenantId, personId: people.id, active: people.active })
      .from(externalIdentities)
      .innerJoin(people, and(
        eq(people.tenantId, externalIdentities.tenantId),
        eq(people.id, externalIdentities.personId),
      ))
      .innerJoin(tenants, and(eq(tenants.id, people.tenantId), eq(tenants.id, externalIdentities.tenantId)))
      .where(and(
        eq(tenants.feishuTenantKey, config.tenantKey),
        eq(externalIdentities.providerTenantKey, config.tenantKey),
        eq(externalIdentities.appId, config.appId),
        eq(externalIdentities.openId, user.openId),
      ));

    if (!provisioned || !provisioned.active) {
      throw new DomainError(403, 'identity_not_provisioned', '该飞书账号尚未获准访问本系统');
    }

    const priorSession = readCookie(cookieHeader(headers), SESSION_COOKIE);
    const rawSessionToken = randomToken(32);
    const csrfToken = randomToken(24);
    const userCredential = documentsGranted ? this.encryptedUserCredential(token) : null;
    await tenantTransaction(this.runtime, provisioned, 'identity', 'identity.create_session', async tx => {
      if (priorSession) await tx.delete(sessions).where(eq(sessions.tokenHash, hash(priorSession)));
      await tx.insert(sessions).values({
        tokenHash: hash(rawSessionToken),
        tenantId: provisioned.tenantId,
        personId: provisioned.personId,
        csrfToken,
        expiresAt: new Date(Date.now() + SESSION_LIFETIME_MS).toISOString(),
      });
      if (userCredential) await tx.insert(feishuUserCredentials).values({
        tenantId: provisioned.tenantId,
        personId: provisioned.personId,
        ...userCredential,
      }).onConflictDoUpdate({
        target: [feishuUserCredentials.tenantId, feishuUserCredentials.personId],
        set: userCredential,
      });
    });

    return this.cookie(SESSION_COOKIE, rawSessionToken, SESSION_LIFETIME_MS);
  }

  async logout(req: { headers: unknown }): Promise<string> {
    const sessionToken = readCookie(cookieHeader(req.headers), SESSION_COOKIE);
    if (sessionToken) await this.runtime.db.delete(sessions).where(eq(sessions.tokenHash, hash(sessionToken)));
    return this.clearCookie(SESSION_COOKIE);
  }

  /** A code from the JSSDK was not issued for a redirect, so it is exchanged without `redirect_uri`. */
  private async exchangeCode(config: FeishuConfig, code: string, redirectUri: string | null): Promise<OAuthToken> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: config.appId,
      client_secret: config.appSecret,
      code,
      ...(redirectUri ? { redirect_uri: redirectUri } : {}),
    });

    let response: Response;
    try {
      response = await this.fetcher('https://accounts.feishu.cn/oauth/v3/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new DomainError(502, 'feishu_oauth_unavailable', '飞书授权服务暂时不可用');
    }

    const parsed = oauthTokenResponseSchema.safeParse(await jsonBody(response));
    const payload = parsed.success ? parsed.data : null;
    if (!response.ok || payload?.code !== 0 || typeof payload.access_token !== 'string' || payload.access_token.length === 0) {
      const upstreamCode = payload?.code;
      const diagnostic = typeof upstreamCode === 'number' && Number.isSafeInteger(upstreamCode) && upstreamCode !== 0
        ? `飞书错误码 ${upstreamCode}，HTTP ${response.status}`
        : `飞书响应异常，HTTP ${response.status}`;
      throw new DomainError(401, 'feishu_oauth_failed', `飞书授权失败（${diagnostic}），请重新发起登录`);
    }
    return {
      accessToken: payload.access_token,
      accessTokenExpiresAt: payload.expires_in ? tokenExpiresAt(payload.expires_in) : null,
      refreshToken: payload.refresh_token?.trim() || null,
      refreshTokenExpiresAt: payload.refresh_token && payload.refresh_token_expires_in ? tokenExpiresAt(payload.refresh_token_expires_in) : null,
    };
  }

  private async fetchUser(accessToken: string): Promise<{ openId: string; tenantKey: string }> {
    let response: Response;
    try {
      response = await this.fetcher('https://open.feishu.cn/open-apis/authen/v1/user_info', {
        headers: { authorization: `Bearer ${accessToken}` },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new DomainError(502, 'feishu_oauth_unavailable', '飞书授权服务暂时不可用');
    }

    const parsed = oauthUserResponseSchema.safeParse(await jsonBody(response));
    const payload = parsed.success ? parsed.data : null;
    const data = payload?.data;
    if (!response.ok || payload?.code !== 0 || !data || typeof data.open_id !== 'string' || typeof data.tenant_key !== 'string') {
      throw new DomainError(401, 'feishu_oauth_failed', '无法验证飞书登录身份');
    }
    return { openId: data.open_id, tenantKey: data.tenant_key };
  }
  private encryptedUserCredential(token: OAuthToken): {
    accessTokenEncrypted: string;
    accessTokenExpiresAt: string;
    refreshTokenEncrypted: string | null;
    refreshTokenExpiresAt: string | null;
    updatedAt: string;
  } | null {
    if (!token.accessTokenExpiresAt) return null;
    try {
      return {
        accessTokenEncrypted: encryptFeishuUserCredential(token.accessToken),
        accessTokenExpiresAt: token.accessTokenExpiresAt,
        refreshTokenEncrypted: token.refreshToken ? encryptFeishuUserCredential(token.refreshToken) : null,
        refreshTokenExpiresAt: token.refreshTokenExpiresAt,
        updatedAt: new Date().toISOString(),
      };
    } catch {
      return null;
    }
  }


  private hasFeishuConfiguration(): boolean {
    return Boolean(process.env.FEISHU_APP_ID && process.env.FEISHU_APP_SECRET && process.env.FEISHU_TENANT_KEY && validOrigin(process.env.APP_ORIGIN));
  }

  private async hasModelConfiguration(tenantId: string): Promise<boolean> {
    const [model] = await this.runtime.db.select({ id: assistantModels.id }).from(assistantModels)
      .innerJoin(assistantModelProviders, and(
        eq(assistantModelProviders.tenantId, assistantModels.tenantId), eq(assistantModelProviders.id, assistantModels.providerId),
      ))
      .where(and(
        eq(assistantModels.tenantId, tenantId),
        eq(assistantModels.enabled, true),
        eq(assistantModels.isDefault, true),
        sql`${assistantModelProviders.apiKeyEncrypted} <> ''`,
      )).limit(1);
    return Boolean(model);
  }

  private feishuConfig(): FeishuConfig {
    const appId = process.env.FEISHU_APP_ID?.trim();
    const appSecret = process.env.FEISHU_APP_SECRET?.trim();
    const tenantKey = process.env.FEISHU_TENANT_KEY?.trim();
    const appOrigin = validOrigin(process.env.APP_ORIGIN);
    if (!appId || !appSecret || !tenantKey || !appOrigin) {
      throw new DomainError(503, 'feishu_not_configured', '飞书登录尚未配置');
    }
    return {
      appId,
      appSecret,
      tenantKey,
      appOrigin,
      redirectUrl: new URL('/api/v1/auth/feishu/callback', appOrigin).toString(),
    };
  }

  private cookie(name: string, value: string, lifetimeMs: number): string {
    const secure = this.isSecureCookie();
    const attributes = [
      `${name}=${encodeURIComponent(value)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${Math.floor(lifetimeMs / 1000)}`,
    ];
    if (secure) attributes.push('Secure');
    return attributes.join('; ');
  }

  private clearCookie(name: string): string {
    const attributes = [`${name}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
    if (this.isSecureCookie()) attributes.push('Secure');
    return attributes.join('; ');
  }

  private isSecureCookie(): boolean {
    return validOrigin(process.env.APP_ORIGIN)?.startsWith('https://') ?? false;
  }
}

type FeishuConfig = { appId: string; appSecret: string; tenantKey: string; appOrigin: string; redirectUrl: string };
type OAuthToken = {
  accessToken: string;
  accessTokenExpiresAt: string | null;
  refreshToken: string | null;
  refreshTokenExpiresAt: string | null;
};

function tokenExpiresAt(seconds: number): string | null {
  const value = Date.now() + seconds * 1_000;
  return Number.isSafeInteger(value) ? new Date(value).toISOString() : null;
}


function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function randomToken(bytes: number): string {
  return randomBytes(bytes).toString('base64url');
}

function oauthState(documentsRequested: boolean): string {
  return `${randomToken(32)}.${documentsRequested ? 'documents' : 'basic'}`;
}

function oauthStateRequestsDocuments(state: string): boolean {
  return state.endsWith('.documents');
}

function sameSecret(left: string, right: string): boolean {
  const leftDigest = createHash('sha256').update(left).digest();
  const rightDigest = createHash('sha256').update(right).digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

function readCookie(header: unknown, name: string): string | null {
  if (typeof header !== 'string') return null;
  for (const item of header.split(';')) {
    const separator = item.indexOf('=');
    if (separator < 1) continue;
    if (item.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(item.slice(separator + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

/** A path on this site only: no scheme, host or protocol-relative form, so signing in cannot redirect elsewhere. */
function localPath(value: string | null): string | null {
  if (!value || value.length > 2_000 || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return null;
  if (/[\u0000-\u001f\\]/.test(value)) return null;
  return value;
}

function queryString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function cookieHeader(headers: unknown): unknown {
  if (!headers || typeof headers !== 'object' || !('cookie' in headers)) return undefined;
  return headers.cookie;
}

function validOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const origin = new URL(value).origin;
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
}

async function jsonBody(response: Response): Promise<unknown | null> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}
