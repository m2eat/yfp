import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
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
