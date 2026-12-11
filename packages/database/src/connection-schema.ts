import { sql } from 'drizzle-orm';
import { bigserial, boolean, check, foreignKey, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { AccessTokenAccess } from '@yfp/contracts';
import { people } from './schema.js';

/**
 * External Agents connected through the MCP server (F1.5). A personal token and an OAuth-issued token are the same
 * grant: one person, read or write access, an optional expiry, revocable; only the secret's hash is stored.
 */
export const accessTokens = pgTable('access_tokens', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  personId: uuid('person_id').notNull(),
  kind: text().$type<'personal' | 'oauth'>().notNull(),
  /** The person's name for a personal token; the client's registered name for an OAuth token. */
  name: text().notNull(),
  clientId: text('client_id'),
  access: text().$type<AccessTokenAccess>().notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  /** The first characters of the secret, shown so the person can recognize it. */
  prefix: text().notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true, mode: 'string' }),
  revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'string' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [
  foreignKey({ columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }),
  check('access_tokens_kind', sql`(${t.kind} = 'personal' and ${t.clientId} is null) or (${t.kind} = 'oauth' and ${t.clientId} is not null)`),
  check('access_tokens_access', sql`${t.access} in ('read','write')`),
  index('access_tokens_person_idx').on(t.tenantId, t.personId, t.createdAt),
]);

/** A client that registered itself (RFC 7591). Public clients only: they prove possession with PKCE, not a secret. */
export const oauthClients = pgTable('oauth_clients', {
  clientId: text('client_id').primaryKey(),
  name: text().notNull(),
  redirectUris: jsonb('redirect_uris').$type<string[]>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
});

/** A one-time authorization code the person granted on the consent page, bound to the client's PKCE challenge. */
export const oauthAuthorizationCodes = pgTable('oauth_authorization_codes', {
  codeHash: text('code_hash').primaryKey(),
  clientId: text('client_id').notNull().references(() => oauthClients.clientId, { onDelete: 'cascade' }),
  tenantId: uuid('tenant_id').notNull(),
  personId: uuid('person_id').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  access: text().$type<AccessTokenAccess>().notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [
  foreignKey({ columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }),
  check('oauth_authorization_codes_access', sql`${t.access} in ('read','write')`),
]);

/**
 * One MCP tool call, counted toward the person's Agent quota when it changes work (or prepares a confirmation); reads
 * are recorded but not counted. MCP calls have no model cost.
 */
export const mcpToolCalls = pgTable('mcp_tool_calls', {
  id: bigserial({ mode: 'number' }).primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  personId: uuid('person_id').notNull(),
  tokenId: uuid('token_id').notNull().references(() => accessTokens.id),
  tool: text().notNull(),
  risk: text().$type<'read' | 'direct' | 'confirm'>().notNull(),
  counted: boolean().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [
  index('mcp_tool_calls_person_idx').on(t.tenantId, t.personId, t.createdAt),
]);
