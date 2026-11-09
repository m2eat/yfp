import { z } from 'zod';
import { projectStatusColors, type ProjectStatusColor } from './project-statuses.js';

/** Fixed work item types; projects may rename, recolor or switch off a type but never add one. */
export const issueKinds = ['feature', 'task', 'bug'] as const;
export const issueKindSchema = z.enum(issueKinds);
export type IssueKind = z.infer<typeof issueKindSchema>;
export const issueKindLabels: Record<IssueKind, string> = { feature: '需求', task: '任务', bug: '缺陷' };
export const defaultKindColors: Record<IssueKind, ProjectStatusColor> = { feature: 'blue', task: 'cyan', bug: 'red' };

/** Records kept from before tasks existed (plan baselines) say `issue`, which is today's `bug`. */
export type RecordedIssueKind = IssueKind | 'issue';
export function currentIssueKind(value: RecordedIssueKind): IssueKind {
  return value === 'issue' ? 'bug' : value;
}

export type ProjectKindView = {
  kind: IssueKind; label: string; defaultLabel: string; color: ProjectStatusColor; enabled: boolean;
  /** `feature` is the default type and stays enabled. */
  required: boolean;
};
/** An empty or null label restores the default name. */
export const projectKindUpdateInputSchema = z.object({
  label: z.string().trim().max(10).nullable().transform(value => value ? value : null),
  color: z.enum(projectStatusColors), enabled: z.boolean(),
}).strict();
export type ProjectKindUpdateInput = z.input<typeof projectKindUpdateInputSchema>;

/** How badly a defect affects use, worst first; only defects have one, and it is independent of priority. */
export const issueSeverities = ['blocker', 'critical', 'major', 'minor'] as const;
export const issueSeveritySchema = z.enum(issueSeverities);
export type IssueSeverity = z.infer<typeof issueSeveritySchema>;
export const issueSeverityLabels: Record<IssueSeverity, string> = { blocker: '致命', critical: '严重', major: '一般', minor: '轻微' };
export const defaultSeverityColors: Record<IssueSeverity, ProjectStatusColor> = { blocker: 'red', critical: 'orange', major: 'blue', minor: 'grey' };
/** New defects, and work changed into a defect, start here. */
export const defaultSeverity: IssueSeverity = 'major';

export type ProjectSeverityView = { level: IssueSeverity; label: string; defaultLabel: string; color: ProjectStatusColor; description: string };
export const projectSeverityUpdateInputSchema = z.object({
  label: z.string().trim().max(10).nullable().transform(value => value ? value : null),
  color: z.enum(projectStatusColors), description: z.string().trim().max(200),
}).strict();
export type ProjectSeverityUpdateInput = z.input<typeof projectSeverityUpdateInputSchema>;
