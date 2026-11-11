import { z } from 'zod';
import type { IssueKind } from './issue-kinds.js';
import type { IssuePriority } from './priorities.js';
import type { Actor, CapacityView, IntakeView, IssueView, NotificationPreviewView } from './index.js';
import type { WorkScenario } from './work-scenarios.js';
import type { MarkdownContent } from './markdown.js';
import { resourceRefSchema } from './resources.js';

const id = z.uuid();
const text = (max: number) => z.string().trim().max(max);

export const decisionStatusSchema = z.enum(['open', 'awaiting_input', 'ready', 'executing', 'snoozed', 'closed']);
export const managementActionKindSchema = z.enum([
  'overdue', 'blocked', 'unassigned', 'intake', 'review', 'capacity', 'dependency', 'report', 'handoff', 'wip',
]);
export const managementSeveritySchema = z.enum(['low', 'medium', 'high', 'critical']);
export const managementObjectTypeSchema = z.enum(['issue', 'intake', 'report', 'project']);
const internalPath = z.string().max(2_000).regex(/^\/(?!\/)/, '行动链接必须是站内绝对路径');
export const managementActionUrlsSchema = z.object({
  arrangement: internalPath.nullable(),
  intake: internalPath.nullable(),
  issue: internalPath.nullable(),
  notification: internalPath.nullable(),
  report: internalPath.nullable(),
  review: internalPath.nullable(),
}).strict();
export const managementActionEvidenceSchema = z.object({
  coverage: z.array(text(1_000)).max(20),
  known: z.array(text(1_000)).max(20),
  unavailable: z.array(text(1_000)).max(20),
}).strict();
export const managementModelFindingSchema = z.object({
  dedupeKey: text(300).min(1),
  kind: managementActionKindSchema,
  severity: managementSeveritySchema,
  title: text(300).min(1),
  explanation: text(6_000).min(1),
  objectType: managementObjectTypeSchema,
  objectId: id,
  objectVersion: z.number().int().positive().nullable(),
  ownerId: id.nullable(),
  nextCheckAt: z.iso.datetime().nullable(),
  actionUrls: managementActionUrlsSchema,
  evidence: managementActionEvidenceSchema,
}).strict();
export const managementAnalysisStatusSchema = z.enum(['disabled', 'not_granted', 'ready', 'queued', 'unavailable', 'completed', 'failed']);

const decisionCommand = {
  version: z.number().int().positive(),
  objectVersion: z.number().int().positive().nullable(),
  reason: text(6_000).min(1),
};
export const decisionDispositionInputSchema = z.discriminatedUnion('operation', [
  z.object({ ...decisionCommand, operation: z.literal('clarify'), nextCheckAt: z.iso.datetime() }).strict(),
  z.object({ ...decisionCommand, operation: z.literal('prepare') }).strict(),
  z.object({ ...decisionCommand, operation: z.literal('transfer'), ownerId: id }).strict(),
  z.object({ ...decisionCommand, operation: z.literal('snooze'), nextCheckAt: z.iso.datetime() }).strict(),
  z.object({ ...decisionCommand, operation: z.literal('resume') }).strict(),
  z.object({ ...decisionCommand, operation: z.literal('adopt_proposal'), proposalId: id, contentHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  z.object({ ...decisionCommand, operation: z.literal('verify') }).strict(),
  z.object({ ...decisionCommand, operation: z.literal('reject') }).strict(),
  z.object({ ...decisionCommand, operation: z.literal('accept_risk'), ownerId: id, scope: text(2_000).min(1), nextCheckAt: z.iso.datetime() }).strict(),
]);

export const decisionCreateInputSchema = z.object({
  kind: managementActionKindSchema,
  objectType: managementObjectTypeSchema,
  objectId: id,
  title: text(300).min(1),
  explanation: text(6_000).min(1),
  ownerId: id,
}).strict();
export type DecisionCreateInput = z.input<typeof decisionCreateInputSchema>;

export const managementPolicyUpdateInputSchema = z.object({
  version: z.number().int().positive(),
  enabled: z.boolean(),
  analysisGranted: z.boolean(),
  intervalMinutes: z.number().int().min(5).max(24 * 60),
  cooldownMinutes: z.number().int().min(1).max(24 * 60),
  analysisBudgetUsd: z.number().finite().positive().max(1_000).nullable(),
}).strict().refine(input => !input.analysisGranted || input.enabled, '启用模型分析前必须先启用项目管理扫描');

export const managementArrangementCompareInputSchema = z.object({
  issueId: id,
  weekStart: z.iso.date(),
  hours: z.number().finite().positive().max(168).optional(),
}).strict();

export const managementNotificationPreviewInputSchema = z.object({
  action: z.enum(['open', 'respond_assignment', 'review']).nullable().optional(),
  attachmentIds: z.array(id).max(10).default([]),
  bindingIds: z.array(id).max(20).default([]),
  content: text(2_000).min(1),
  personIds: z.array(id).max(100).default([]),
  resource: resourceRefSchema,
}).strict().refine(value => value.personIds.length + value.bindingIds.length > 0, '至少选择一个已授权的人员或项目群');

export type ManagementEventScanInput = { tenantId: string; projectId: string; eventKey: string; sourceOwner: 'work' | 'reports' | 'collaboration' };
export type ManagementEventScanScheduler = {
  requestEventScan(input: ManagementEventScanInput): Promise<void>;
};

export const managementNotificationPreviewConfirmInputSchema = z.object({
  confirmationHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

export type DecisionStatus = z.infer<typeof decisionStatusSchema>;
export type ManagementActionKind = z.infer<typeof managementActionKindSchema>;
export type ManagementSeverity = z.infer<typeof managementSeveritySchema>;
export type ManagementObjectType = z.infer<typeof managementObjectTypeSchema>;
export type ManagementAnalysisStatus = z.infer<typeof managementAnalysisStatusSchema>;
export type DecisionDispositionInput = z.input<typeof decisionDispositionInputSchema>;
export type ManagementPolicyUpdateInput = z.input<typeof managementPolicyUpdateInputSchema>;
export type ManagementArrangementCompareInput = z.input<typeof managementArrangementCompareInputSchema>;
export type ManagementNotificationPreviewInput = z.input<typeof managementNotificationPreviewInputSchema>;
export type ManagementNotificationPreviewConfirmInput = z.input<typeof managementNotificationPreviewConfirmInputSchema>;

export type ManagementActionUrls = z.infer<typeof managementActionUrlsSchema>;
export type ManagementActionEvidence = z.infer<typeof managementActionEvidenceSchema>;

export type DecisionClosure = {
  kind: 'fact_verified' | 'rejected' | 'risk_accepted' | 'legacy_unknown';
  reason: string;
  actorId: string | null;
  verifiedAt: string;
  objectVersion: number | null;
  sourceRefs: string[];
  riskScope: string | null;
  reviewAt: string | null;
  proposalId: string | null;
};

export type DecisionEventView = {
  id: string;
  itemId: string;
  itemVersion: number;
  type: string;
  actorId: string | null;
  fromStatus: DecisionStatus | null;
  toStatus: DecisionStatus;
  reason: string;
  details: Record<string, unknown>;
  createdAt: string;
};

export type DecisionItemView = {
  id: string;
  projectId: string;
  dedupeKey: string;
  status: DecisionStatus;
  kind: ManagementActionKind;
  severity: ManagementSeverity;
  title: string;
  explanation: string;
  objectType: ManagementObjectType;
  objectId: string;
  objectVersion: number | null;
  ownerId: string | null;
  nextCheckAt: string | null;
  actionUrls: ManagementActionUrls;
  evidence: ManagementActionEvidence;
  source: 'rule' | 'model' | 'manual';
  cycle: number;
  previousItemId: string | null;
  lastObservedAt: string;
  closedAt: string | null;
  closure: DecisionClosure | null;
  proposalId: string | null;
  proposalHash: string | null;
  rowVersion: number;
  createdAt: string;
  updatedAt: string;
};

export type DecisionItemDetailView = {
  item: DecisionItemView;
  checkEnabled: boolean;
  events: DecisionEventView[];
  eligibleOwners: Array<{ id: string; name: string }>;
  proposals: Array<{ id: string; contentHash: string; status: string; issueTitle: string }>;
};

export type ManagementPolicyView = {
  id: string;
  tenantId: string;
  projectId: string;
  actorId: string;
  version: number;
  enabled: boolean;
  analysisGranted: boolean;
  intervalMinutes: number;
  cooldownMinutes: number;
  analysisBudgetUsd: number | null;
  nextScanAt: string | null;
  lastScannedAt: string | null;
  lastAnalysisAt: string | null;
  lastAnalysisStatus: ManagementAnalysisStatus;
  lastAnalysisRunId: string | null;
};

/** One project's management check, as organization administrators see it across all projects. */
export type AdminManagementPolicyView = ManagementPolicyView & {
  project: { id: string; name: string; status: string; archived: boolean };
  owner: { id: string; name: string; active: boolean };
  updatedAt: string;
};

export type ManagementFactCoverage = {
  issues: { total: number; loaded: number; complete: boolean };
  intakes: { total: number; loaded: number; complete: boolean };
  reviews: { total: number; loaded: number; complete: boolean };
  reports: { status: 'unavailable' | 'known'; reason: string | null };
};

export type ManagementFactsSummary = {
  asOf: string;
  coverage: ManagementFactCoverage;
  counts: {
    openIssues: number;
    overdueIssues: number;
    blockedIssues: number;
    unassignedIssues: number;
    openIntakes: number;
    reviewIssues: number;
    unknownCapacity: number;
    dependencyBlockedIssues: number;
  };
  externalStatus: {
    reports: 'unavailable' | 'known';
    discussionEvidence: 'unavailable' | 'known';
  };
};

export type ManagementOverviewView = {
  projectId: string;
  generatedAt: string;
  policy: ManagementPolicyView;
  actions: DecisionItemView[];
  facts: ManagementFactsSummary;
  analysis: { status: ManagementAnalysisStatus; reason: string | null; runId: string | null };
};

export type ManagementIssueFact = {
  id: string;
  version: number;
  title: string;
  status: IssueView['status'];
  priority: IssueView['priority'];
  assigneeId: string | null;
  reviewerId: string | null;
  workflow: IssueView['workflow'];
  acceptorId: string | null;
  estimateHours: number | null;
  plannedStart: string | null;
  plannedEnd: string | null;
  committedDueAt: string | null;
  blockedReason: string | null;
  dependencyIds: string[];
  dependencySummaries: IssueView['dependencySummaries'];
  /** The current status, its handler, and when the issue entered it (null before status history began). */
  statusId: string;
  statusName: string;
  handlerRole: IssueView['handlerRole'];
  handlerId: string | null;
  enteredStatusAt: string | null;
};

/** A status with a work-in-progress limit and how much open work it holds. */
export type ManagementStatusLimitFact = { statusId: string; name: string; limit: number; open: number };

export type ManagementIntakeFact = {
  id: string;
  version: number;
  title: string;
  requestedDate: string | null;
  status: IntakeView['status'];
};

export type ManagementCapacityFact = {
  personId: string;
  weekStart: string;
  known: boolean;
  remainingHours: number | null;
  updatedAt: string | null;
};

export type ManagementProjectFacts = {
  projectId: string;
  projectVersion: number;
  scenario: WorkScenario;
  asOf: string;
  coverage: ManagementFactCoverage;
  issues: ManagementIssueFact[];
  intakes: ManagementIntakeFact[];
  capacities: ManagementCapacityFact[];
  statusLimits: ManagementStatusLimitFact[];
  summary: ManagementFactsSummary;
};

export type ManagementAnalysisRequest = {
  actor: Actor;
  policyId: string;
  projectId: string;
  facts: ManagementProjectFacts;
  factsFingerprint: string;
  budgetUsd: number | null;
};

export type ManagementModelFinding = z.infer<typeof managementModelFindingSchema>;

export type IntakePreparationView = {
  intake: IntakeView;
  draft: {
    title: string;
    body: string;
    acceptance: string;
    priority: IssuePriority;
    kind: IssueKind;
    estimateHours: number | null;
    targetDate: string | null;
    reviewerId: string | null;
    acceptorId: string | null;
  };
  missing: Array<'acceptance' | 'estimateHours' | 'reviewer' | 'acceptor'>;
  warning: string | null;
};

export type ArrangementComparisonView = {
  issue: IssueView;
  weekStart: string;
  requestedHours: number | null;
  blockingDependencies: Array<{ id: string; title: string; status: IssueView['status'] }>;
  candidates: Array<{
    person: CapacityView['person'];
    eligible: boolean;
    available: boolean;
    remainingHours: number | null;
    reasons: string[];
  }>;
  proposalPath: string | null;
};

export type ReviewAssistanceView = {
  issue: IssueView;
  acceptance: string;
  discussion: Array<{
    id: string;
    authorId: string;
    content: MarkdownContent;
    rowVersion: number;
    createdAt: string;
  }>;
  attachments: Array<{ id: string; name: string; state: 'pending' | 'scanning' | 'ready' | 'rejected' | 'failed'; failureReason: string | null }>;
  documents: Array<{ id: string; title: string | null; status: 'linked' | 'unverified' | 'restricted' | 'reconnect_required' | 'unavailable' | 'not_found'; sourceAuthorized: boolean }>;
  unavailableEvidence: string[];
};

export type ReportToActionView = {
  reportId: string;
  available: boolean;
  reason: string | null;
  actions: Array<{ issueId: string; title: string; sourceVersion: number | null; path: string }>;
};

export type ManagementNotificationPreviewer = {
  createPreview(actor: Actor, input: ManagementNotificationPreviewInput): Promise<NotificationPreviewView>;
  confirmPreview(actor: Actor, previewId: string, confirmationHash: string): Promise<NotificationPreviewView>;
};
