import type {
  AssistantCapabilitiesView,
  ResourceRef,
  AssistantScope,
  AssistantScopeInput,
  ReportsAssistantScopeData,
  WorkAssistantScopeData,
} from '@yfp/contracts';

export type AssistantScopeValue = AssistantScope | AssistantScopeInput;

export const assistantScopeKinds = {
  personal: { owner: 'identity', type: 'personal', contractVersion: 1 },
  reportsTeam: { owner: 'reports', type: 'team', contractVersion: 1 },
  workProject: { owner: 'work', type: 'project', contractVersion: 1 },
} as const;

export function personalAssistantScope(): AssistantScopeInput {
  return { ...assistantScopeKinds.personal, data: {} };
}

export function workProjectAssistantScope(projectId: string, issueId?: string): AssistantScopeInput {
  return {
    ...assistantScopeKinds.workProject,
    data: { projectId, issueId: issueId ?? null },
  };
}

export function reportsTeamAssistantScope(data: ReportsAssistantScopeData): AssistantScopeInput {
  return {
    ...assistantScopeKinds.reportsTeam,
    data: {
      teamId: data.teamId,
      reportKind: data.reportKind,
      date: data.date,
      personId: data.personId ?? null,
    },
  };
}

export function isScope(scope: AssistantScopeValue | null | undefined, expected: { owner: string; type: string; contractVersion: number }): boolean {
  return Boolean(scope
    && scope.owner === expected.owner
    && scope.type === expected.type
    && scope.contractVersion === expected.contractVersion);
}

function scopeData(scope: AssistantScopeValue | null | undefined): Record<string, unknown> | null {
  if (!scope || !scope.data || typeof scope.data !== 'object' || Array.isArray(scope.data)) return null;
  return scope.data;
}

export function workProjectScopeData(scope: AssistantScopeValue | null | undefined): WorkAssistantScopeData | null {
  if (!isScope(scope, assistantScopeKinds.workProject)) return null;
  const data = scopeData(scope);
  if (!data || typeof data.projectId !== 'string') return null;
  const issueId = data.issueId;
  if (issueId !== undefined && issueId !== null && typeof issueId !== 'string') return null;
  const managerOnly = data.managerOnly;
  if (managerOnly !== undefined && typeof managerOnly !== 'boolean') return null;
  return {
    projectId: data.projectId,
    ...(issueId === undefined ? {} : { issueId: issueId as string | null }),
    ...(managerOnly === undefined ? {} : { managerOnly }),
  };
}

export function reportsTeamScopeData(scope: AssistantScopeValue | null | undefined): ReportsAssistantScopeData | null {
  if (!isScope(scope, assistantScopeKinds.reportsTeam)) return null;
  const data = scopeData(scope);
  if (!data
    || typeof data.teamId !== 'string'
    || (data.reportKind !== 'daily' && data.reportKind !== 'weekly' && data.reportKind !== 'monthly')
    || typeof data.date !== 'string') return null;
  const personId = data.personId;
  if (personId !== undefined && personId !== null && typeof personId !== 'string') return null;
  return {
    teamId: data.teamId,
    reportKind: data.reportKind,
    date: data.date,
    ...(personId === undefined ? {} : { personId: personId as string | null }),
  };
}

export function isPersonalScope(scope: AssistantScopeValue | null | undefined): boolean {
  return isScope(scope, assistantScopeKinds.personal);
}

export function isWorkProjectRef(ref: ResourceRef | null | undefined): ref is ResourceRef {
  return Boolean(ref
    && ref.owner === assistantScopeKinds.workProject.owner
    && ref.type === assistantScopeKinds.workProject.type
    && ref.contractVersion === assistantScopeKinds.workProject.contractVersion);
}

export function isWorkProposalRef(ref: ResourceRef | null | undefined): ref is ResourceRef {
  return Boolean(ref
    && ref.owner === assistantScopeKinds.workProject.owner
    && ref.type === 'proposal'
    && ref.contractVersion === assistantScopeKinds.workProject.contractVersion);
}

export function isReportsRef(ref: ResourceRef | null | undefined): ref is ResourceRef {
  return Boolean(ref
    && ref.owner === assistantScopeKinds.reportsTeam.owner
    && ref.type === 'report'
    && ref.contractVersion === assistantScopeKinds.reportsTeam.contractVersion);
}

export function scopeHasInstalledCapabilities(capabilities: AssistantCapabilitiesView | undefined, scope: AssistantScopeValue | null | undefined): boolean {
  if (!capabilities || !scope) return false;
  return capabilities.scopes.some(candidate => candidate.available
    && candidate.owner === scope.owner
    && candidate.type === scope.type
    && candidate.contractVersion === scope.contractVersion);
}

export function scopesEqual(left: AssistantScopeValue, right: AssistantScopeValue): boolean {
  const leftWorkScope = workProjectScopeData(left);
  const rightWorkScope = workProjectScopeData(right);
  if (leftWorkScope && rightWorkScope) {
    return leftWorkScope.projectId === rightWorkScope.projectId
      && (leftWorkScope.issueId ?? null) === (rightWorkScope.issueId ?? null)
      && Boolean(leftWorkScope.managerOnly) === Boolean(rightWorkScope.managerOnly);
  }
  const leftReportsScope = reportsTeamScopeData(left);
  const rightReportsScope = reportsTeamScopeData(right);
  if (leftReportsScope && rightReportsScope) {
    return leftReportsScope.teamId === rightReportsScope.teamId
      && leftReportsScope.reportKind === rightReportsScope.reportKind
      && leftReportsScope.date === rightReportsScope.date
      && (leftReportsScope.personId ?? null) === (rightReportsScope.personId ?? null);
  }
  if (isPersonalScope(left) && isPersonalScope(right)) return true;
  return left.owner === right.owner
    && left.type === right.type
    && left.contractVersion === right.contractVersion
    && deeplyEqual(left.data, right.data);
}

function deeplyEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left)
      && Array.isArray(right)
      && left.length === right.length
      && left.every((value, index) => deeplyEqual(value, right[index]));
  }
  const leftEntries = Object.entries(left as Record<string, unknown>);
  const rightRecord = right as Record<string, unknown>;
  return leftEntries.length === Object.keys(rightRecord).length
    && leftEntries.every(([key, value]) => Object.prototype.hasOwnProperty.call(rightRecord, key) && deeplyEqual(value, rightRecord[key]));
}
