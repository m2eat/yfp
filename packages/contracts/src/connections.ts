import { z } from 'zod';

/**
 * Connecting external Agents (F1.5): access tokens a person issues for the MCP server, either by hand (personal
 * tokens) or through OAuth. Both are the same stored kind of grant; only a hash of the secret is kept.
 */

/** `read` lists and calls read-only tools; `write` also calls tools that change work (and prepares confirmations). */
export const accessTokenAccessSchema = z.enum(['read', 'write']);
export type AccessTokenAccess = z.infer<typeof accessTokenAccessSchema>;

/** How long a new personal token stays valid; `null` means until it is revoked. */
export const accessTokenLifetimeDays = [7, 30, 90, 365] as const;

export const accessTokenCreateInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  access: accessTokenAccessSchema,
  expiresInDays: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365)]).nullable(),
}).strict();
export type AccessTokenCreateInput = z.input<typeof accessTokenCreateInputSchema>;

export type AccessTokenView = {
  id: string;
  /** `personal`: generated in personal settings; `oauth`: issued to a client the person authorized. */
  kind: 'personal' | 'oauth';
  /** The token's name, or the OAuth client's name. */
  name: string;
  access: AccessTokenAccess;
  /** The first characters of the secret, enough to recognize it. */
  prefix: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

/** The only time the secret is shown. */
export type AccessTokenCreatedView = { token: AccessTokenView; secret: string };

/** The OAuth authorization request the consent page shows, as the authorization endpoint received it. */
export const oauthAuthorizeRequestSchema = z.object({
  response_type: z.literal('code'),
  client_id: z.string().trim().min(1).max(200),
  redirect_uri: z.string().trim().min(1).max(2_000),
  code_challenge: z.string().trim().min(43).max(128),
  code_challenge_method: z.literal('S256'),
  state: z.string().max(2_000).optional(),
  scope: z.string().max(200).optional(),
  resource: z.string().max(2_000).optional(),
}).strip();
export type OAuthAuthorizeRequest = z.input<typeof oauthAuthorizeRequestSchema>;

export type OAuthAuthorizePreview = {
  clientName: string;
  redirectUri: string;
  /** What the client asked for; the person may grant less. */
  requestedAccess: AccessTokenAccess;
};

export const oauthAuthorizeDecisionSchema = z.object({
  request: oauthAuthorizeRequestSchema,
  /** `null` denies the request. */
  access: accessTokenAccessSchema.nullable(),
}).strict();
export type OAuthAuthorizeDecision = z.input<typeof oauthAuthorizeDecisionSchema>;

/** Where the browser goes next: back to the client with a code, or with `error=access_denied`. */
export type OAuthAuthorizeResult = { redirectTo: string };
