import { sql } from 'drizzle-orm';
import { boolean, check, doublePrecision, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { people, tenants } from './schema.js';

/** Host-owned authority. Resource owners interpret scopeVersion and business eligibility. */
export const roleGrants = pgTable('role_grants', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  personId: uuid('person_id').notNull(),
  roleKey: text('role_key').notNull(),
  resourceType: text('resource_type').notNull(),
  resourceId: uuid('resource_id').notNull(),
  scopeVersion: integer('scope_version').notNull().default(0),
  includeDescendants: boolean('include_descendants').notNull().default(false),
  validUntil: timestamp('valid_until', { withTimezone: true, mode: 'string' }),
  rowVersion: integer('row_version').notNull().default(1),
}, table => [
  unique().on(table.tenantId, table.id),
  unique('role_grants_scope_unique').on(table.tenantId, table.personId, table.resourceType, table.resourceId, table.scopeVersion),
  foreignKey({ columns: [table.tenantId, table.personId], foreignColumns: [people.tenantId, people.id] }),
  check('role_grants_versions', sql`${table.scopeVersion} >= 0 and ${table.rowVersion} > 0`),
  check('role_grants_identity', sql`length(${table.roleKey}) > 0 and length(${table.resourceType}) > 0`),
  index('role_grants_resource_idx').on(table.tenantId, table.resourceType, table.resourceId, table.scopeVersion),
]);

/**
 * Custom roles, and the organization's capability choices for built-in roles (keys without a `custom.` prefix);
 * built-in roles without a row use their code defaults.
 */
export const accessRoles = pgTable('access_roles', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  key: text().notNull(),
  name: text().notNull().default(''),
  description: text().notNull().default(''),
  capabilities: text().array().notNull().default(sql`'{}'::text[]`),
  archived: boolean().notNull().default(false),
  rowVersion: integer('row_version').notNull().default(1),
}, table => [
  primaryKey({ columns: [table.tenantId, table.key] }),
  check('access_roles_key', sql`length(${table.key}) between 1 and 80`),
]);

/** Holders of custom roles; built-in roles come from grants or organization facts. */
export const accessRoleMembers = pgTable('access_role_members', {
  tenantId: uuid('tenant_id').notNull(),
  roleKey: text('role_key').notNull(),
  personId: uuid('person_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.roleKey, table.personId] }),
  foreignKey({ columns: [table.tenantId, table.roleKey], foreignColumns: [accessRoles.tenantId, accessRoles.key] }),
  foreignKey({ columns: [table.tenantId, table.personId], foreignColumns: [people.tenantId, people.id] }),
  index('access_role_members_person_idx').on(table.tenantId, table.personId),
]);

/**
 * Agent policies for a role (`subject_type = 'role'`, role key) or a person (`'person'`, person id). A person's own
 * policy replaces the merge of their roles' policies; roles without a row use built-in defaults.
 */
export const agentPolicies = pgTable('agent_policies', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  subjectType: text('subject_type').$type<'role' | 'person'>().notNull(),
  subjectKey: text('subject_key').notNull(),
  enabled: boolean().notNull(),
  modelIds: uuid('model_ids').array().notNull().default(sql`'{}'::uuid[]`),
  dailyRuns: integer('daily_runs'),
  monthlyRuns: integer('monthly_runs'),
  dailyCostUsd: doublePrecision('daily_cost_usd'),
  monthlyCostUsd: doublePrecision('monthly_cost_usd'),
  scopes: text().array().notNull(),
  toolDomains: text('tool_domains').array().notNull().default(sql`'{}'::text[]`),
  maxRisk: text('max_risk').$type<'read' | 'direct' | 'confirm'>().notNull(),
  channels: text().array().notNull(),
  allowAutomation: boolean('allow_automation').notNull().default(false),
  rowVersion: integer('row_version').notNull().default(1),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.subjectType, table.subjectKey] }),
  check('agent_policies_subject', sql`${table.subjectType} in ('role','person')`),
  check('agent_policies_risk', sql`${table.maxRisk} in ('read','direct','confirm')`),
  check('agent_policies_scopes', sql`${table.scopes} <@ array['personal','project','team']::text[] and cardinality(${table.scopes}) > 0`),
  check('agent_policies_channels', sql`${table.channels} <@ array['web','feishu','mcp']::text[]`),
]);
