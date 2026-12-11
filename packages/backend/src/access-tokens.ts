import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  accessTokenCreateInputSchema,
  oauthAuthorizeDecisionSchema,
  oauthAuthorizeRequestSchema,
  type AccessTokenAccess,
  type AccessTokenCreateInput,
  type AccessTokenCreatedView,
  type AccessTokenView,
  type Actor,
  type OAuthAuthorizeDecision,
  type OAuthAuthorizePreview,
  type OAuthAuthorizeRequest,
  type OAuthAuthorizeResult,
} from '@yfp/contracts';
import { accessTokens, auditEvents, oauthAuthorizationCodes, oauthClients, people, type Runtime } from '@yfp/database';
import { DomainError } from './errors.js';
import { tenantTransaction } from './tenant-transaction.js';

/**
 * Access tokens for external Agents (F1.5): personal tokens generated in personal settings, and OAuth 2.1 tokens
 * (authorization code with PKCE, dynamic client registration) issued after the person grants a client on the consent
 * page. Both are one stored grant — a person, read or write access, an expiry, revocable at once — and only the
 * secret's SHA-256 is kept. Issuing and revoking are audited; secrets never are.
 */

const PERSONAL_PREFIX = 'yfp_pat_';
const OAUTH_PREFIX = 'yfp_oat_';
const OAUTH_TOKEN_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const AUTHORIZATION_CODE_LIFETIME_MS = 10 * 60 * 1000;
const LAST_USED_RESOLUTION = '1 minute';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Who an access token speaks for, as the MCP server sees it. */
export type AccessTokenPrincipal = {
  actor: Actor;
  tokenId: string;
  access: AccessTokenAccess;
  /** The token's name or OAuth client's name, shown as "经由 MCP · …". */
  clientName: string;
};

/** An RFC 6749 error the token, registration and revocation endpoints answer with. */
export class OAuthError extends Error {
  constructor(readonly status: number, readonly code: string, readonly description: string) {
    super(description);
    this.name = 'OAuthError';
  }
}

const registrationSchema = z.object({
  client_name: z.string().trim().max(100).optional(),
  redirect_uris: z.array(z.string().trim().min(1).max(2_000)).min(1).max(10),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
  token_endpoint_auth_method: z.string().optional(),
}).passthrough();

const tokenRequestSchema = z.object({
  grant_type: z.string(),
  code: z.string().min(1).max(200).optional(),
  redirect_uri: z.string().max(2_000).optional(),
  client_id: z.string().min(1).max(200).optional(),
  code_verifier: z.string().optional(),
  resource: z.string().max(2_000).optional(),
}).passthrough();

export type OAuthClientRegistration = {
  client_id: string;
  client_id_issued_at: number;
  client_name: string;
  redirect_uris: string[];
  grant_types: ['authorization_code'];
  response_types: ['code'];
  token_endpoint_auth_method: 'none';
};

export type OAuthTokenResponse = { access_token: string; token_type: 'Bearer'; expires_in: number; scope: string };

export class AccessTokenService {
  constructor(private readonly runtime: Runtime, private readonly origin: () => string | null = () => validOrigin(process.env.APP_ORIGIN)) {}

  /** Generates a personal token; the secret is returned this once. */
  async createPersonal(actor: Actor, rawInput: AccessTokenCreateInput): Promise<AccessTokenCreatedView> {
    const input = accessTokenCreateInputSchema.parse(rawInput);
    const secret = `${PERSONAL_PREFIX}${randomBytes(32).toString('base64url')}`;
    const expiresAt = input.expiresInDays === null ? null : new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000).toISOString();
    const row = await tenantTransaction(this.runtime, actor, 'identity', 'identity.create_access_token', async tx => {
      const [created] = await tx.insert(accessTokens).values({
        tenantId: actor.tenantId, personId: actor.personId, kind: 'personal', name: input.name, access: input.access,
        tokenHash: hash(secret), prefix: secret.slice(0, PERSONAL_PREFIX.length + 4), expiresAt,
      }).returning();
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId, actorId: actor.personId, action: 'access_token.issued', entityId: created!.id,
        details: { kind: 'personal', name: input.name, access: input.access, expiresAt },
      });
      return created!;
    });
    return { token: toView(row), secret };
  }

  /** The person's tokens that have not been revoked, newest first; expired ones are kept so they can be cleared. */
  async list(actor: Actor): Promise<AccessTokenView[]> {
    const rows = await this.runtime.db.select().from(accessTokens).where(and(
      eq(accessTokens.tenantId, actor.tenantId), eq(accessTokens.personId, actor.personId), isNull(accessTokens.revokedAt),
    )).orderBy(desc(accessTokens.createdAt)).limit(200);
    return rows.map(toView);
  }

  /** Revokes one of the person's tokens; it stops working on the next request. */
  async revoke(actor: Actor, tokenId: string): Promise<AccessTokenView> {
    return tenantTransaction(this.runtime, actor, 'identity', 'identity.revoke_access_token', async tx => {
      const [row] = await tx.select().from(accessTokens).where(and(
        eq(accessTokens.tenantId, actor.tenantId), eq(accessTokens.id, tokenId), eq(accessTokens.personId, actor.personId),
      )).for('update');
      if (!row) throw new DomainError(404, 'ACCESS_TOKEN_NOT_FOUND', '令牌不存在');
      if (row.revokedAt) return toView(row);
      const [revoked] = await tx.update(accessTokens).set({ revokedAt: new Date().toISOString() }).where(eq(accessTokens.id, row.id)).returning();
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId, actorId: actor.personId, action: 'access_token.revoked', entityId: row.id,
        details: { kind: row.kind, name: row.name, access: row.access },
      });
      return toView(revoked!);
    });
  }

  /** The person a bearer token speaks for, or null when it is unknown, revoked, expired or the person is inactive. */
  async authenticate(authorization: unknown): Promise<AccessTokenPrincipal | null> {
    if (typeof authorization !== 'string') return null;
    const match = /^Bearer\s+(\S+)\s*$/i.exec(authorization);
    const secret = match?.[1];
    if (!secret || !(secret.startsWith(PERSONAL_PREFIX) || secret.startsWith(OAUTH_PREFIX)) || secret.length > 200) return null;
    const now = new Date().toISOString();
    const [row] = await this.runtime.db.select({
      id: accessTokens.id, tenantId: accessTokens.tenantId, personId: accessTokens.personId, access: accessTokens.access, name: accessTokens.name,
    }).from(accessTokens)
      .innerJoin(people, and(eq(people.tenantId, accessTokens.tenantId), eq(people.id, accessTokens.personId)))
      .where(and(
        eq(accessTokens.tokenHash, hash(secret)), isNull(accessTokens.revokedAt), eq(people.active, true),
        or(isNull(accessTokens.expiresAt), gt(accessTokens.expiresAt, now)),
      ));
    if (!row) return null;
    await this.runtime.db.update(accessTokens).set({ lastUsedAt: now }).where(and(
      eq(accessTokens.id, row.id),
      or(isNull(accessTokens.lastUsedAt), lt(accessTokens.lastUsedAt, sql`now() - ${LAST_USED_RESOLUTION}::interval`)),
    ));
    return { actor: { tenantId: row.tenantId, personId: row.personId }, tokenId: row.id, access: row.access, clientName: row.name };
  }

  /** RFC 7591: any client may register; it is public and proves itself with PKCE on every authorization. */
  async registerClient(body: unknown): Promise<OAuthClientRegistration> {
    const parsed = registrationSchema.safeParse(body);
    if (!parsed.success) throw new OAuthError(400, 'invalid_client_metadata', '客户端信息不完整');
    const input = parsed.data;
    if (input.token_endpoint_auth_method && input.token_endpoint_auth_method !== 'none') {
      throw new OAuthError(400, 'invalid_client_metadata', '只支持公开客户端（token_endpoint_auth_method=none）');
    }
    if (input.grant_types && !input.grant_types.includes('authorization_code')) {
      throw new OAuthError(400, 'invalid_client_metadata', '只支持授权码模式');
    }
    for (const uri of input.redirect_uris) {
      if (!acceptableRedirect(uri)) throw new OAuthError(400, 'invalid_redirect_uri', `回调地址不可用：${uri.slice(0, 200)}`);
    }
    const clientId = `yfp_client_${randomBytes(16).toString('base64url')}`;
    const name = input.client_name || '外部客户端';
    const [row] = await this.runtime.db.insert(oauthClients).values({ clientId, name, redirectUris: input.redirect_uris }).returning();
    return {
      client_id: clientId, client_id_issued_at: Math.floor(Date.parse(row!.createdAt) / 1000), client_name: name,
      redirect_uris: input.redirect_uris, grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none',
    };
  }

  /** What the consent page shows; an unknown client or a redirect it did not register is refused without redirecting. */
  async authorizePreview(_actor: Actor, rawRequest: OAuthAuthorizeRequest): Promise<OAuthAuthorizePreview> {
    const { request, client } = await this.checkedRequest(rawRequest);
    return { clientName: client.name, redirectUri: request.redirect_uri, requestedAccess: requestedAccess(request.scope) };
  }

  /** The person's decision on the consent page: a one-time code back to the client, or `access_denied`. */
  async authorize(actor: Actor, rawDecision: OAuthAuthorizeDecision): Promise<OAuthAuthorizeResult> {
    const decision = oauthAuthorizeDecisionSchema.parse(rawDecision);
    const { request, client } = await this.checkedRequest(decision.request);
    const redirect = new URL(request.redirect_uri);
    if (request.state !== undefined) redirect.searchParams.set('state', request.state);
    const origin = this.origin();
    if (origin) redirect.searchParams.set('iss', origin);
    if (decision.access === null) {
      redirect.searchParams.set('error', 'access_denied');
      return { redirectTo: redirect.toString() };
    }
    const [person] = await this.runtime.db.select({ active: people.active }).from(people)
      .where(and(eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId)));
    if (!person?.active) throw new DomainError(403, 'PERSON_INACTIVE', '账号已停用');
    const code = randomBytes(32).toString('base64url');
    await this.runtime.db.insert(oauthAuthorizationCodes).values({
      codeHash: hash(code), clientId: client.clientId, tenantId: actor.tenantId, personId: actor.personId,
      redirectUri: request.redirect_uri, codeChallenge: request.code_challenge, access: decision.access,
      expiresAt: new Date(Date.now() + AUTHORIZATION_CODE_LIFETIME_MS).toISOString(),
    });
    redirect.searchParams.set('code', code);
    return { redirectTo: redirect.toString() };
  }

  /** The token endpoint: exchanges a code once, checking client, redirect and PKCE verifier. */
  async exchange(body: unknown): Promise<OAuthTokenResponse> {
    const parsed = tokenRequestSchema.safeParse(body);
    if (!parsed.success) throw new OAuthError(400, 'invalid_request', '请求参数无效');
    const input = parsed.data;
    if (input.grant_type !== 'authorization_code') throw new OAuthError(400, 'unsupported_grant_type', '只支持 authorization_code');
    if (!input.code || !input.client_id || !input.redirect_uri || !input.code_verifier) {
      throw new OAuthError(400, 'invalid_request', '缺少 code、client_id、redirect_uri 或 code_verifier');
    }
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(input.code_verifier)) throw new OAuthError(400, 'invalid_grant', 'code_verifier 格式无效');
    const [code] = await this.runtime.db.delete(oauthAuthorizationCodes).where(eq(oauthAuthorizationCodes.codeHash, hash(input.code))).returning();
    if (!code || Date.parse(code.expiresAt) <= Date.now()) throw new OAuthError(400, 'invalid_grant', '授权码无效或已过期');
    if (code.clientId !== input.client_id || code.redirectUri !== input.redirect_uri) throw new OAuthError(400, 'invalid_grant', '授权码与客户端不匹配');
    if (!sameSecret(pkceChallenge(input.code_verifier), code.codeChallenge)) throw new OAuthError(400, 'invalid_grant', 'PKCE 校验失败');
    const [client] = await this.runtime.db.select().from(oauthClients).where(eq(oauthClients.clientId, code.clientId));
    if (!client) throw new OAuthError(400, 'invalid_client', '客户端不存在');
    const actor: Actor = { tenantId: code.tenantId, personId: code.personId };
    const secret = `${OAUTH_PREFIX}${randomBytes(32).toString('base64url')}`;
    const expiresAt = new Date(Date.now() + OAUTH_TOKEN_LIFETIME_MS).toISOString();
    await tenantTransaction(this.runtime, actor, 'identity', 'identity.issue_oauth_token', async tx => {
      const [created] = await tx.insert(accessTokens).values({
        tenantId: actor.tenantId, personId: actor.personId, kind: 'oauth', name: client.name, clientId: client.clientId,
        access: code.access, tokenHash: hash(secret), prefix: secret.slice(0, OAUTH_PREFIX.length + 4), expiresAt,
      }).returning();
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId, actorId: actor.personId, action: 'access_token.issued', entityId: created!.id,
        details: { kind: 'oauth', name: client.name, clientId: client.clientId, access: code.access, expiresAt },
      });
    });
    return {
      access_token: secret, token_type: 'Bearer', expires_in: Math.floor(OAUTH_TOKEN_LIFETIME_MS / 1000),
      scope: code.access === 'write' ? 'read write' : 'read',
    };
  }

  /** RFC 7009: revoking a token the caller holds; unknown tokens are answered the same way. */
  async revokeSecret(body: unknown): Promise<void> {
    const token = z.object({ token: z.string().min(1).max(200) }).passthrough().safeParse(body);
    if (!token.success) throw new OAuthError(400, 'invalid_request', '缺少 token');
    const [row] = await this.runtime.db.select().from(accessTokens).where(and(eq(accessTokens.tokenHash, hash(token.data.token)), isNull(accessTokens.revokedAt)));
    if (row) await this.revoke({ tenantId: row.tenantId, personId: row.personId }, row.id);
  }

  private async checkedRequest(rawRequest: OAuthAuthorizeRequest) {
    const parsed = oauthAuthorizeRequestSchema.safeParse(rawRequest);
    if (!parsed.success) throw new DomainError(400, 'OAUTH_REQUEST_INVALID', '授权请求不完整：需要 response_type=code、client_id、redirect_uri 和 S256 的 code_challenge');
    const request = parsed.data;
    const [client] = await this.runtime.db.select().from(oauthClients).where(eq(oauthClients.clientId, request.client_id));
    if (!client) throw new DomainError(400, 'OAUTH_CLIENT_UNKNOWN', '发起授权的客户端未注册，请在客户端中重新连接');
    if (!client.redirectUris.some(registered => redirectMatches(registered, request.redirect_uri))) {
      throw new DomainError(400, 'OAUTH_REDIRECT_MISMATCH', '回调地址与客户端注册的不一致');
    }
    if (request.resource !== undefined) {
      const origin = this.origin();
      let resourceOrigin: string | null = null;
      try { resourceOrigin = new URL(request.resource).origin; } catch { /* reported below */ }
      if (!origin || resourceOrigin !== origin) throw new DomainError(400, 'OAUTH_RESOURCE_INVALID', '授权请求指向的服务不是本站');
    }
    return { request, client };
  }
}

function toView(row: typeof accessTokens.$inferSelect): AccessTokenView {
  return {
    id: row.id, kind: row.kind, name: row.name, access: row.access, prefix: row.prefix, createdAt: row.createdAt,
    expiresAt: row.expiresAt, lastUsedAt: row.lastUsedAt, revokedAt: row.revokedAt,
  };
}

/** Write when the client asks for it or names no scope; the person may still grant read only. */
function requestedAccess(scope: string | undefined): AccessTokenAccess {
  if (scope === undefined || scope.trim() === '') return 'write';
  const scopes = scope.split(/\s+/);
  return scopes.includes('write') ? 'write' : 'read';
}

/** HTTPS anywhere, or HTTP on the loopback interface for native clients (RFC 8252); no fragments. */
function acceptableRedirect(uri: string): boolean {
  let url: URL;
  try { url = new URL(uri); } catch { return false; }
  if (url.hash) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
}

/** Exact, except that a loopback redirect may use any port (RFC 8252 §7.3). */
function redirectMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  let left: URL;
  let right: URL;
  try { left = new URL(registered); right = new URL(requested); } catch { return false; }
  return left.protocol === 'http:' && right.protocol === 'http:' && LOOPBACK_HOSTS.has(left.hostname) && left.hostname === right.hostname
    && left.pathname === right.pathname && left.search === right.search && !right.hash;
}

export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function sameSecret(left: string, right: string): boolean {
  return timingSafeEqual(createHash('sha256').update(left).digest(), createHash('sha256').update(right).digest());
}

export function validOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const origin = new URL(value).origin;
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
}
