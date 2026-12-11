import { memberships, roleGrants } from '@yfp/database';
import { sql, type SQLWrapper } from 'drizzle-orm';

export const workProjectResourceType = 'work.project';
export const workProjectScopeVersion = 0;
export const workProjectManagerRoleKey = 'work.project-manager';
export const workProjectMemberRoleKey = 'work.project-member';

export type WorkRole = 'manager' | 'member';
export type WorkGrantRecord = typeof roleGrants.$inferSelect;
export type WorkMembershipRecord = typeof memberships.$inferSelect;

export type EffectiveProjectMembership = {
  role: WorkRole;
  rowVersion: number;
  includeDescendants: boolean;
  validUntil: string | null;
  businessMembership: WorkMembershipRecord | null;
  grant: WorkGrantRecord;
};

export function workRoleKey(role: WorkRole): string {
  return role === 'manager' ? workProjectManagerRoleKey : workProjectMemberRoleKey;
}

export function workRoleFromGrant(grant: Pick<WorkGrantRecord, 'roleKey'>): WorkRole | null {
  if (grant.roleKey === workProjectManagerRoleKey) return 'manager';
  if (grant.roleKey === workProjectMemberRoleKey) return 'member';
  return null;
}

export function isCurrentWorkGrant(grant: Pick<WorkGrantRecord, 'validUntil'>, now = Date.now()): boolean {
  return grant.validUntil === null || Date.parse(grant.validUntil) > now;
}

export function workProjectGrantPredicate(
  tenantId: string | SQLWrapper,
  projectId: string | SQLWrapper,
  personId: string | SQLWrapper,
  active = false,
) {
  return sql<boolean>`
    ${roleGrants.tenantId} = ${tenantId}
    and ${roleGrants.personId} = ${personId}
    and ${roleGrants.resourceType} = ${workProjectResourceType}
    and ${roleGrants.resourceId} = ${projectId}
    and ${roleGrants.scopeVersion} = ${workProjectScopeVersion}
    and ${roleGrants.roleKey} in (${workProjectManagerRoleKey}, ${workProjectMemberRoleKey})
    ${active ? sql`and (${roleGrants.validUntil} is null or ${roleGrants.validUntil} > now())` : sql``}
  `;
}

/**
 * Join condition from a `memberships` row to that member's grant on the same project, still in force. A membership row
 * outlives its grant (expiry only touches the grant), so inner-join this wherever "project member" means someone who
 * may act in the project now; read `memberships` alone only to manage the rows themselves.
 */
export function currentMembershipGrant(tenantId: string | SQLWrapper) {
  return workProjectGrantPredicate(tenantId, memberships.projectId, memberships.personId, true);
}

export function toEffectiveProjectMembership(
  grant: WorkGrantRecord,
  businessMembership: WorkMembershipRecord | null,
): EffectiveProjectMembership | null {
  const role = workRoleFromGrant(grant);
  if (!role) return null;
  return {
    role,
    rowVersion: businessMembership?.rowVersion ?? grant.rowVersion,
    includeDescendants: grant.includeDescendants,
    validUntil: grant.validUntil,
    businessMembership,
    grant,
  };
}
