import { z } from 'zod';
import type { RecordedIssuePriority } from './priorities.js';
import type { IssueStatus } from './index.js';
import type { RecordedIssueKind } from './issue-kinds.js';

export const planBaselineScopeSchema = z.object({
  scope: z.enum(['managed', 'team', 'project']),
  projectId: z.uuid().optional(),
  teamId: z.uuid().optional(),
  includeDescendants: z.boolean().default(false),
  weekStart: z.iso.date().refine(value => new Date(`${value}T00:00:00Z`).getUTCDay() === 1, '周期必须从周一开始'),
}).strict().superRefine((input, context) => {
  if ((input.scope === 'project') !== Boolean(input.projectId)) context.addIssue({ code: 'custom', path: ['projectId'], message: '项目范围必须且只能指定一个项目' });
  if ((input.scope === 'team') !== Boolean(input.teamId)) context.addIssue({ code: 'custom', path: ['teamId'], message: '团队范围必须且只能指定一个团队' });
  if (input.includeDescendants && input.scope !== 'project') context.addIssue({ code: 'custom', path: ['includeDescendants'], message: '仅项目范围支持子树' });
});
export type PlanBaselineScopeInput = z.input<typeof planBaselineScopeSchema>;
export type PlanBaselineScope = z.output<typeof planBaselineScopeSchema>;
export const planBaselinePreviewInputSchema = z.object({
  scope: planBaselineScopeSchema,
  expectedBaselineId: z.uuid().nullable(),
  reason: z.string().trim().min(1).max(2000),
}).strict();
export type PlanBaselinePreviewInput = z.input<typeof planBaselinePreviewInputSchema>;
export const planBaselineApproveInputSchema = planBaselinePreviewInputSchema.extend({ contentHash: z.string().regex(/^[a-f0-9]{64}$/) });
export type PlanBaselineApproveInput = z.input<typeof planBaselineApproveInputSchema>;
export const planBaselineCompareQuerySchema = z.object({
  page: z.number().int().min(1).max(100_000).default(1),
  pageSize: z.number().int().min(1).max(100).default(20),
  changedOnly: z.boolean().default(false),
}).strict();
export type PlanBaselineCompareInput = z.input<typeof planBaselineCompareQuerySchema>;
export type PlanBaselinePerson = { id: string; name: string };
export type PlanBaselineProject = { id: string; name: string; rowVersion: number };
export type PlanItemSnapshot = {
  issueId: string;
  projectId: string;
  projectName: string;
  projectParentId: string | null;
  projectParentRestricted: boolean;
  projectArchived: boolean;
  title: string;
  body: string;
  acceptance: string;
  acceptanceVersion: number;
  acceptanceHash: string;
  kind: RecordedIssueKind;
  priority: RecordedIssuePriority;
  owner: PlanBaselinePerson | null;
  assignee: PlanBaselinePerson | null;
  reviewer: PlanBaselinePerson | null;
  acceptor: PlanBaselinePerson | null;
  estimateHours: number | null;
  targetDate: string | null;
  plannedStart: string | null;
  plannedEnd: string | null;
  proposedDueAt: string | null;
  committedDueAt: string | null;
  allocation: { personId: string; weekStart: string; hours: number; state: 'tentative' | 'confirmed' } | null;
  dependencies: Array<{ issueId: string | null; projectId: string | null; kind: 'blocks' | 'relates'; restricted: boolean }>;
  workflow: { preset: 'simple' | 'strict'; contractVersion: number; scenarioVersion: number };
  status: IssueStatus;
  assignmentStatus: string | null;
  rowVersion: number;
  actualStartedAt: string | null;
  actualCompletedAt: string | null;
};
export type PlanBaselineSummary = {
  id: string;
  version: number;
  previousBaselineId: string | null;
  scope: PlanBaselineScope;
  projects: PlanBaselineProject[];
  contentHash: string;
  reason: string;
  approvedBy: PlanBaselinePerson;
  approvedAt: string;
  itemCount: number;
};
export type PlanBaselinePreview = {
  scope: PlanBaselineScope;
  expectedBaselineId: string | null;
  reason: string;
  contentHash: string;
  asOf: string;
  timezone: string;
  projects: PlanBaselineProject[];
  total: number;
  items: PlanItemSnapshot[];
  notes: string[];
};
export type PlanDifferenceKind = 'added' | 'removed' | 'scope' | 'reassigned' | 'rescheduled' | 'allocation' | 'estimate' | 'review' | 'dependencies' | 'acceptance' | 'workflow' | 'commitment' | 'cancelled' | 'reopened' | 'completed';
export type PlanChangeView = {
  id: string;
  action: string;
  at: string;
  actor: PlanBaselinePerson | null;
  sourceEventId: string;
  snapshot: PlanItemSnapshot;
};
export type PlanBaselineComparisonItem = {
  issueId: string;
  original: PlanItemSnapshot | null;
  current: PlanItemSnapshot | null;
  differences: PlanDifferenceKind[];
  actual: {
    status: IssueStatus | null;
    startedAt: string | null;
    completedAt: string | null;
    completionVarianceSeconds: number | null;
    cancellations: Array<{ id: string; at: string }>;
    reopenings: Array<{ id: string; at: string }>;
    completions: Array<{ id: string; at: string }>;
    cancellationCount: number;
    reopeningCount: number;
    completionCount: number;
    eventsTruncated: boolean;
  };
  changes: PlanChangeView[];
  changesTruncated: boolean;
};
export type PlanBaselineComparison = {
  baseline: PlanBaselineSummary;
  asOf: string;
  timezone: string;
  currentProjects: PlanBaselineProject[];
  total: number;
  page: number;
  pageSize: number;
  changedOnly: boolean;
  counts: Record<PlanDifferenceKind | 'all' | 'changed', number>;
  items: PlanBaselineComparisonItem[];
  notes: string[];
};
