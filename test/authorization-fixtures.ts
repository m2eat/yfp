export type ProjectRole = 'manager' | 'member';

type ProjectGrantOptions = {
  includeDescendants?: boolean;
  validUntil?: string | null;
};

export function organizationAdminGrant(tenantId: string, personId: string) {
  return {
    tenantId,
    personId,
    roleKey: 'identity.organization-admin',
    resourceType: 'identity.organization',
    resourceId: tenantId,
    scopeVersion: 0,
    includeDescendants: false,
    validUntil: null,
  };
}

export function projectGrant(
  tenantId: string,
  personId: string,
  projectId: string,
  role: ProjectRole,
  options: ProjectGrantOptions = {},
) {
  return {
    tenantId,
    personId,
    roleKey: role === 'manager' ? 'work.project-manager' : 'work.project-member',
    resourceType: 'work.project',
    resourceId: projectId,
    scopeVersion: 0,
    includeDescendants: options.includeDescendants ?? false,
    validUntil: options.validUntil ?? null,
  };
}

export function reportTeamManagerGrant(
  tenantId: string,
  personId: string,
  teamId: string,
  policyVersion: number,
) {
  return {
    tenantId,
    personId,
    roleKey: 'reports.team-manager',
    resourceType: 'reports.team-policy',
    resourceId: teamId,
    scopeVersion: policyVersion,
    includeDescendants: false,
    validUntil: null,
  };
}
