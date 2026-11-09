import { useQuery } from "@tanstack/react-query";
import { issuePriorities, issuePriorityLabels, issueRoleLabels, type IssuePriority, type IssueRole, type IssueStatus, type ProjectWorkflowView } from "@yfp/contracts";

import { workApi } from "@/lib/work-api";

/** A project's stages, statuses and priority levels; shares its cache with the workflow settings tab. */
export function useProjectWorkflow(projectId: string | null | undefined) {
  return useQuery({
    queryKey: ["projectWorkflow", projectId],
    queryFn: () => workApi.workflow(projectId!),
    enabled: Boolean(projectId),
    staleTime: 60_000,
  });
}

/** Levels that can be chosen, under the project's names; a disabled level stays listed while the item still has it. */
export function priorityChoices(workflow: ProjectWorkflowView | undefined, current?: IssuePriority) {
  if (!workflow) return issuePriorities.map(level => ({ value: level, label: issuePriorityLabels[level] }));
  return workflow.priorities.filter(level => level.enabled || level.level === current).map(level => ({ value: level.level, label: level.label }));
}

export function priorityName(workflow: ProjectWorkflowView | undefined, level: IssuePriority): string {
  return workflow?.priorities.find(entry => entry.level === level)?.label ?? issuePriorityLabels[level];
}

export function roleName(workflow: ProjectWorkflowView | undefined, role: IssueRole): string {
  return workflow?.roles.find(entry => entry.role === role)?.label ?? issueRoleLabels[role];
}

export function stageName(workflow: ProjectWorkflowView | undefined, stage: IssueStatus): string | undefined {
  return workflow?.stages.find(entry => entry.stage === stage)?.label;
}

/** The viewer's card fields and column choices for a project's board. */
export function useBoardPreferences(projectId: string | null | undefined) {
  return useQuery({
    queryKey: ["boardPreferences", projectId],
    queryFn: () => workApi.boardPreferences(projectId!),
    enabled: Boolean(projectId),
    staleTime: 60_000,
  });
}
