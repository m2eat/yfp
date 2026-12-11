import type { Actor } from '@yfp/contracts';
import { invalidateModuleJobs, moduleInvocations, people, roleGrants, tenants, type Runtime, type TenantModuleTransaction } from '@yfp/database';
import { and, eq, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { assertAuthorizationWriteTransaction, type ModuleTransaction } from './tenant-transaction.js';

export type GrantExecutor = Runtime['db'] | Parameters<Parameters<Runtime['db']['transaction']>[0]>[0];

/** Correlated predicate; the caller also checks that the subject is active. */
export function organizationAdminPredicate(tenantId: string | SQLWrapper, personId: string | SQLWrapper): SQL<boolean> {
  return sql<boolean>`exists (
    select 1 from ${roleGrants}
    where ${roleGrants.tenantId} = ${tenantId} and ${roleGrants.personId} = ${personId}
      and ${roleGrants.roleKey} = 'identity.organization-admin'
      and ${roleGrants.resourceType} = 'identity.organization'
      and ${roleGrants.resourceId} = ${tenantId} and ${roleGrants.scopeVersion} = 0
      and (${roleGrants.validUntil} is null or ${roleGrants.validUntil} > now())
  )`;
}

export async function hasOrganizationAdmin(db: GrantExecutor, actor: Actor): Promise<boolean> {
  const [person] = await db.select({ id: people.id }).from(people).where(and(
    eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId), eq(people.active, true),
    organizationAdminPredicate(actor.tenantId, actor.personId),
  ));
  return Boolean(person);
}

/** Active people currently holding the organization admin grant. */
export async function activeOrganizationAdminCount(db: GrantExecutor, tenantId: string): Promise<number> {
  const [count] = await db.select({ total: sql<number>`count(*)` }).from(people).where(and(
    eq(people.tenantId, tenantId),
    eq(people.active, true),
    organizationAdminPredicate(tenantId, people.id),
  ));
  return Number(count?.total ?? 0);
}

/** Callers must hold the tenant authorization write lock before qualification rows. */
export async function setOrganizationAdminGrant(
  db: ModuleTransaction,
  actor: Actor,
  personId: string,
  enabled: boolean,
): Promise<boolean> {
  assertAuthorizationWriteTransaction(db, actor.tenantId);
  if (!await hasOrganizationAdmin(db, actor)) {
    throw new DomainError(403, 'ORG_ADMIN_REQUIRED', '该操作需要组织管理员权限');
  }
  const [target] = await db.select({ active: people.active }).from(people).where(and(
    eq(people.tenantId, actor.tenantId),
    eq(people.id, personId),
  ));
  if (!target) throw new DomainError(404, 'PERSON_NOT_FOUND', '人员不存在');
  const [grant] = await db.select().from(roleGrants).where(and(
    eq(roleGrants.tenantId, actor.tenantId),
    eq(roleGrants.personId, personId),
    eq(roleGrants.roleKey, 'identity.organization-admin'),
    eq(roleGrants.resourceType, 'identity.organization'),
    eq(roleGrants.resourceId, actor.tenantId),
    eq(roleGrants.scopeVersion, 0),
  ));

  if (enabled) {
    if (!grant) {
      await db.insert(roleGrants).values({
        tenantId: actor.tenantId,
        personId,
        roleKey: 'identity.organization-admin',
        resourceType: 'identity.organization',
        resourceId: actor.tenantId,
        scopeVersion: 0,
      });
      return true;
    }
    if (grant.validUntil === null && !grant.includeDescendants) return false;
    const [updated] = await db.update(roleGrants).set({
      includeDescendants: false,
      validUntil: null,
      rowVersion: sql`${roleGrants.rowVersion} + 1`,
    }).where(and(
      eq(roleGrants.tenantId, actor.tenantId),
      eq(roleGrants.id, grant.id),
      eq(roleGrants.rowVersion, grant.rowVersion),
    )).returning({ id: roleGrants.id });
    if (!updated) throw new DomainError(409, 'PERSON_VERSION_CONFLICT', '人员资料已被其他操作更新，请刷新后重试');
    return true;
  }

  if (!grant) return false;
  const currentlyActive = grant.validUntil === null || Date.parse(grant.validUntil) > Date.now();
  if (target.active && currentlyActive) {
    if (await activeOrganizationAdminCount(db, actor.tenantId) <= 1) {
      throw new DomainError(409, 'LAST_ACTIVE_ADMIN', '至少需要保留一名在职组织管理员');
    }
  }
  const [deleted] = await db.delete(roleGrants).where(and(
    eq(roleGrants.tenantId, actor.tenantId),
    eq(roleGrants.id, grant.id),
    eq(roleGrants.rowVersion, grant.rowVersion),
  )).returning({ id: roleGrants.id });
  if (!deleted) throw new DomainError(409, 'PERSON_VERSION_CONFLICT', '人员资料已被其他操作更新，请刷新后重试');
  return true;
}

/** Call inside the same transaction as a scope/role/active-state change. */
export async function advanceAuthorizationVersion(db: ModuleTransaction, tenantId: string): Promise<number> {
  assertAuthorizationWriteTransaction(db, tenantId);
  const [tenant] = await db.update(tenants).set({ authorizationVersion: sql`${tenants.authorizationVersion} + 1` })
    .where(eq(tenants.id, tenantId)).returning({ version: tenants.authorizationVersion });
  if (!tenant) throw new Error('Authorization tenant does not exist');
  return tenant.version;
}

/**
 * Retention and retirement have to change authorization after acquiring the tenant
 * graph lock, even when the owner is no longer normally admissible. The helper
 * preserves the same invalidation evidence as a normal authorization change.
 */
export async function advanceAuthorizationVersionUnderTenantGraphLock(
  tx: TenantModuleTransaction,
  tenantId: string,
  reason: string,
): Promise<number> {
  const [tenant] = await tx.update(tenants).set({ authorizationVersion: sql`${tenants.authorizationVersion} + 1` })
    .where(eq(tenants.id, tenantId)).returning({ version: tenants.authorizationVersion });
  if (!tenant) throw new Error('Authorization tenant does not exist');
  await invalidateModuleJobs(tx, tenantId, reason);
  await tx.update(moduleInvocations).set({
    status: 'invalidated', failureCode: reason, completedAt: new Date().toISOString(),
  }).where(and(eq(moduleInvocations.tenantId, tenantId), eq(moduleInvocations.status, 'active')));
  return tenant.version;
}
