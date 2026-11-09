import { z } from 'zod';
import { issuePrioritySchema, type IssuePriority } from './priorities.js';
import type { ProjectStatusColor } from './project-statuses.js';
import type { AssignmentStatus, IssueStatus } from './index.js';
import type { IssueKind, IssueSeverity } from './issue-kinds.js';

export const workAnalysisMetricSchema = z.enum([
  'all', 'open', 'triage', 'overdue', 'targetRisk', 'pendingConfirmation', 'conflicts',
  'review', 'blocked', 'stale', 'completed', 'reopened', 'cancelled',
]);
export type WorkAnalysisMetric = z.infer<typeof workAnalysisMetricSchema>;
export const workAnalysisQuerySchema = z.object({
  scope: z.enum(['managed', 'team', 'project']).default('managed'),
  projectId: z.uuid().optional(),
  teamId: z.uuid().optional(),
  includeDescendants: z.boolean().default(false),
  weekStart: z.iso.date().refine(value => new Date(`${value}T00:00:00Z`).getUTCDay() === 1, '统计窗口必须从周一开始'),
  personId: z.uuid().optional(),
  kind: z.enum(['feature', 'task', 'bug']).optional(),
  severity: z.enum(['blocker', 'critical', 'major', 'minor']).optional(),
  priority: issuePrioritySchema.optional(),
  status: z.enum(['triage', 'backlog', 'planned', 'active', 'review', 'done', 'cancelled']).optional(),
  search: z.string().trim().max(200).default(''),
  metric: workAnalysisMetricSchema.default('all'),
  page: z.number().int().positive().max(100_000).default(1),
  pageSize: z.number().int().min(1).max(100).default(20),
}).strict().superRefine((input, context) => {
  if ((input.scope === 'project') !== Boolean(input.projectId)) context.addIssue({ code: 'custom', path: ['projectId'], message: '项目范围必须且只能指定一个项目' });
  if ((input.scope === 'team') !== Boolean(input.teamId)) context.addIssue({ code: 'custom', path: ['teamId'], message: '团队范围必须且只能指定一个团队' });
  if (input.includeDescendants && input.scope !== 'project') context.addIssue({ code: 'custom', path: ['includeDescendants'], message: '仅项目范围支持子树汇总' });
});
export type WorkAnalysisInput = z.input<typeof workAnalysisQuerySchema>;
export type WorkAnalysisQuery = z.output<typeof workAnalysisQuerySchema>;
export type WorkAnalysisPerson = { id: string; name: string; active: boolean };
export type WorkAnalysisProject = { id: string; name: string; teamId: string; parentId: string | null };
export type WorkAnalysisWait = {
  since: string | null;
  seconds: number | null;
  sourceEventId: string | null;
};
export type WorkAnalysisIssue = {
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  kind: IssueKind;
  severity: IssueSeverity | null;
  priority: IssuePriority;
  status: IssueStatus;
  /** How the issue's project names its status and priority. */
  statusId: string;
  statusName: string;
  statusColor: ProjectStatusColor;
  priorityLabel: string;
  priorityColor: ProjectStatusColor;
  assignmentStatus: AssignmentStatus | null;
  assignee: WorkAnalysisPerson | null;
  reviewer: WorkAnalysisPerson | null;
  acceptor: WorkAnalysisPerson | null;
  targetDate: string | null;
  committedDueAt: string | null;
  updatedAt: string;
  rowVersion: number;
  estimateHours: number | null;
  ageSeconds: number | null;
  completionSeconds: number | null;
  reviewWait: WorkAnalysisWait | null;
  blockedWait: WorkAnalysisWait | null;
  periodReviewSeconds: number | null;
  periodBlockedSeconds: number | null;
  periodEvents: Array<{ id: string; action: string; at: string }>;
  nextAction: string;
};
export type WorkAnalysisLoad = {
  person: WorkAnalysisPerson;
  grossHours: number | null;
  unavailableHours: number | null;
  fixedHours: number | null;
  bufferHours: number | null;
  availableHours: number | null;
  confirmedHours: number;
  tentativeHours: number;
  otherAuthorizedHours: number;
  remainingAfterKnownHours: number | null;
  remainingHours: number | null;
  reviewCount: number;
  reviewHours: number | null;
  unestimatedCount: number;
  unscheduledCount: number;
  capacityUpdatedAt: string | null;
  capacityState: 'fresh' | 'stale' | 'missing';
  unknownReasons: string[];
};
export type WorkAnalysisView = {
  asOf: string;
  timezone: string;
  window: { start: string; endExclusive: string; weekStart: string };
  query: WorkAnalysisQuery;
  scope: { projects: WorkAnalysisProject[]; coverage: 'authorized_only'; notice: string };
  options: { projects: WorkAnalysisProject[]; teams: Array<{ id: string; name: string }>; people: WorkAnalysisPerson[] };
  rules: { issueStaleDays: number; capacityStaleDays: number; targetRiskDays: number; notes: string[] };
  counts: Record<WorkAnalysisMetric, number>;
  byStatus: Record<IssueStatus, number>;
  byPriority: Record<IssuePriority, number>;
  /** Defects by severity. */
  bySeverity: Record<IssueSeverity, number>;
  /** Counts per project status, in stage order; statuses without work are left out. */
  byProjectStatus: Array<{ projectId: string; statusId: string; name: string; stage: IssueStatus; color: ProjectStatusColor; count: number }>;
  durations: {
    averageAgeSeconds: number | null;
    ageKnownCount: number;
    ageUnknownCount: number;
    averageCompletionSeconds: number | null;
    completionKnownCount: number;
    completionUnknownCount: number;
    currentReviewSeconds: number | null;
    currentReviewUnknownCount: number;
    currentBlockedSeconds: number | null;
    currentBlockedUnknownCount: number;
    periodReviewSeconds: number | null;
    periodReviewUnknownCount: number;
    periodBlockedSeconds: number | null;
    periodBlockedUnknownCount: number;
  };
  completeness: { missingEstimates: number; staleIssues: number; unknownReviewStarts: number; unknownBlockStarts: number; sourceWatermark: string | null; notes: string[] };
  loads: WorkAnalysisLoad[];
  total: number;
  items: WorkAnalysisIssue[];
};
