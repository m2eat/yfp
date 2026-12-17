import { createHash, randomUUID } from 'node:crypto';
import {
  appointedIssueRoles,
  approveInputSchema,
  blockInputSchema,
  capacityInputSchema,
  projectCandidatesQuerySchema,
  dependencySetInputSchema,
  idSchema,
  intakeAcceptInputSchema,
  intakeInputSchema,
  intakeRejectInputSchema,
  personInputSchema,
  issueInputSchema,
  projectModuleInputSchema,
  projectModuleUpdateInputSchema,
  milestoneInputSchema,
  milestoneUpdateInputSchema,
  issueQuerySchema,
  issueUpdateInputSchema,
  personalWorkBucketsQuerySchema,
  personalWorkQuerySchema,
  personalWorkSummaryQuerySchema,
  projectWorkSummariesQuerySchema,
  proposalInputSchema,
  workSummaryQuerySchema,
  reopenInputSchema,
  responseInputSchema,
  returnInputSchema,
  transitionInputSchema,
  workbenchFocusSchema,
  workScenarioUpdateInputSchema,
  issueWorkflowMigrationInputSchema,
  simpleIssueAssignmentInputSchema,
  setIssueParentInputSchema,
  type SetIssueParentInput,
  type WorkScenarioView,
  type WorkScenarioUpdateInput,
  type IssueWorkflowMigrationInput,
  type SimpleIssueAssignmentInput,
  type IssueWorkflow,
  type Actor,
  type ManualNotificationPreviewInput,
  type NotificationAction,
  type NotificationSource,
  type ResourceRef,
  type ApproveInput,
  type BlockInput,
  type CapacityInput,
  type CapacityView,
  type CommitmentView,
  type ProjectCandidateView,
  type DependencySetInput,
  type IntakeAcceptInput,
  type IntakeInput,
  type IntakeRejectInput,
  type IntakeView,
  type IssueInput,
  type IssueQuery,
  type IssueUpdateInput,
  type IssueView,
  type NotificationView,
  type PersonalWorkBucketsQuery,
  type PersonalWorkBucketsView,
  type PersonalWorkItemView,
  type PersonalWorkQuery,
  type PersonalWorkQueryView,
  type PersonalWorkSummaryQuery,
  type PersonalWorkSummaryView,
  type ProjectCandidatesQuery,
  type PersonInput,
  type PersonView,
  type MilestoneInput,
  type MilestoneUpdateInput,
  type MilestoneView,
  type ProjectModuleInput,
  type ProjectModuleUpdateInput,
  type ProjectModuleView,
  type ProjectProfileView,
  type ProjectView,
  type ProjectAncestorView,
  type ProposalContent,
  type ProposalInput,
  type ProposalView,
  type ProposalPageQuery,
  proposalPageQuerySchema,
  type ListCursor,
  type WorkItemVersionView,
  type ResponseInput,
  type ReturnInput,
  type ReopenInput,
  type TransitionInput,
  type WorkbenchFocus,
  type WorkbenchView,
  type WorkContextView,
  type WorkQueryView,
  type ProjectWorkCounts,
  type ProjectWorkSummariesView,
  type WorkSummaryQuery,
  type ManagementEventScanScheduler,
  type WorkSummaryView,
  type WorkAnalysisInput,
  type WorkAnalysisView,
  type PlanBaselineScopeInput,
  type PlanBaselinePreviewInput,
  type PlanBaselineApproveInput,
  type PlanBaselineCompareInput,
  type AccessCapability,
  type CodeConnectionList,
  type CodeLinkPreview,
  type CodeProjectRepositoryList,
  type CodeCheckCandidateList,
  type CodeCheckCandidatesInput,
  type CodeConnectionView,
  type CreateCodeConnectionInput,
  type DecideCodeReviewInput,
  type IssueCodeReviewView,
  type CodeDecisionEvidenceView,
  type LinkCodePullInput,
  type UnlinkCodePullInput,
  type UpdateCodeConnectionInput,
  issuePriorityLabels,
  defaultPriorityColors,
  issuePriorities,
  issuePrioritySchema,
  issueStageLabels,
  issueStatusSchema,
  workWorkflowDefinitions,
  moveIssueStatusInputSchema,
  personalBoardPreferencesInputSchema,
  projectCardFieldsInputSchema,
  reorderIssueInputSchema,
  type BoardPreferencesView,
  type CardField,
  type PersonalBoardPreferencesInput,
  type ProjectCardFieldsInput,
  type ReorderIssueInput,
  optionalStages,
  projectPriorityUpdateInputSchema,
  projectStageUpdateInputSchema,
  projectStatusArchiveInputSchema,
  projectStatusCreateInputSchema,
  projectStatusReorderInputSchema,
  projectStatusRestoreInputSchema,
  projectStatusUpdateInputSchema,
  type IssuePriority,
  type IssueStatus,
  type ProjectPriorityUpdateInput,
  type ProjectStageUpdateInput,
  type ProjectStatusArchiveInput,
  type ProjectStatusCreateInput,
  type ProjectStatusReorderInput,
  type ProjectStatusRestoreInput,
  type ProjectStatusUpdateInput,
  type ProjectWorkflowView,
  type ProjectWorkflowStatusView,
  type IssueTransitionAction,
  type IssueTransitionOption,
  type IssueTransitionsView,
  type IssueStatusChangeView,
  type IssueActivityView,
  type IssueTimelineView,
  type IssueDeliverablesView,
  type DeliverableSlotCreateInput,
  type DeliverableSlotUpdateInput,
  type DeliverableSlotReorderInput,
  type DeliverableSlotDeleteInput,
  type ProjectDeliverableSlotView,
  type StageGates,
  type TransitionBlocker,
  type TransitionBlockerItem,
  type TransitionCheck,
  type TransitionCheckQuery,
  type TransitionCheckView,
  gatedStages,
  transitionCheckQuerySchema,
  type MoveIssueStatusInput,
  type ProjectStatusView,
  type StatusChangeVia,
  claimIssueInputSchema,
  defaultHandlerRoles,
  defaultKindColors,
  flowMetricsQuerySchema,
  type FlowMetricsQuery,
  type FlowMetricsView,
  type ProjectOverviewScope,
  type ProjectOverviewView,
  projectStatusRuleDeleteInputSchema,
  projectStatusRuleInputSchema,
  projectStatusRuleReorderInputSchema,
  projectStatusRuleUpdateInputSchema,
  statusRuleTriggerLabels,
  type ProjectStatusRuleDeleteInput,
  projectHandlerRuleInputSchema,
  projectHandlerRuleUpdateInputSchema,
  type ProjectHandlerRuleInput,
  type ProjectHandlerRuleUpdateInput,
  type ProjectStatusRuleInput,
  type ProjectStatusRuleReorderInput,
  type ProjectStatusRuleUpdateInput,
  type StatusRuleTrigger,
  defaultSeverityColors,
  issueSeverities,
  issueSeverityLabels,
  issueSeveritySchema,
  projectSeverityUpdateInputSchema,
  type IssueSeverity,
  type ProjectSeverityUpdateInput,
  issueKindLabels,
  issueKinds,
  issueKindSchema,
  projectKindUpdateInputSchema,
  type IssueKind,
  type ProjectKindUpdateInput,
  type ProjectStatusColor,
  projectLabelCreateInputSchema,
  projectLabelMergeInputSchema,
  projectLabelSettingsInputSchema,
  projectHandlerScopeInputSchema,
  memberDutiesAddInputSchema,
  duties,
  type ProjectHandlerScopeInput,
  type ProjectHandlerScopeView,
  type HandlerScopeGapView,
  type MemberDutiesAddInput,
  projectLabelUpdateInputSchema,
  projectLabelVersionInputSchema,
  type ProjectLabelCreateInput,
  type ProjectLabelLibraryView,
  type ProjectLabelMergeInput,
  type ProjectLabelSettingsInput,
  type ProjectLabelUpdateInput,
  type ProjectLabelVersionInput,
  handoffInputSchema,
  sendBackIssueInputSchema,
  type ClaimIssueInput,
  type SendBackIssueInput,
  type HandoffInput,
  issueRoleLabels,
  issueRoleSchema,
  issueRoles,
  projectRoleUpdateInputSchema,
  type AppointedIssueRole,
  type Duty,
  type IssueRole,
  type ProjectRoleUpdateInput,
  issueCancelReasonLabels,
  issueCopyInputSchema,
  issueMoveInputSchema,
  issueMoveOptionsSchema,
  stableJson,
  type IssueMoveInput,
  type IssueMoveOptions,
  type IssueMovePreview,
  type IssueMoveResult,
  issueFreezeInputSchema,
  issueNudgeInputSchema,
  issueUnfreezeInputSchema,
  ISSUE_NUDGE_INTERVAL_HOURS,
  type IssueCancellationInput,
  type IssueCancelReason,
  type IssueCopyInput,
  type IssueCopyResult,
  type IssueFreezeInput,
  type IssueNudgeInput,
  type IssueNudgeResult,
  type IssueNudgeStatusView,
  type IssueUnfreezeInput,
  type IssueWatchView,
  issueWatchRoles,
  type IssueWatchRole,
  type IssueWatchReason,
  markdownPlainText,
  markdownResources,
} from '@yfp/contracts';
import {
  allocations,
  auditEvents,
  capacityWindows,
  externalIdentities,
  feishuChats,
  issueCommitments,
  issueDependencies,
  issueStatusChanges,
  issueNudges,
  issueWatchers,
  issueFeishuMutes,
  issueMoves,
  codeCommitRefs,
  codePullLinks,
  issueFeatureHistories,
  issueFeatureHistoryLinks,
  issues,
  personBoardPreferences,
  projectKindSettings,
  projectLabels,
  projectPrioritySettings,
  projectSeveritySettings,
  projectStatusRules,
  projectHandlerRules,
  projectRoleSettings,
  projectStageSettings,
  projectStatuses,
  memberships,
  people,
  projectChatBindings,
  projects,
  projectModules,
  milestones,
  positions,
  grades,
  proposals,
  roleGrants,
  runs,
  tenants,
  workIntakes,
  commandActivities,
  type Runtime,
} from '@yfp/database';
import { and, asc, desc, eq, ilike, inArray, lt, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { z } from 'zod';
import { DomainError } from './errors.js';
import type { NotificationBrief } from './notification-card.js';
import { recordDomainEvent } from './domain-events.js';
import { advanceAuthorizationVersion } from './grants.js';
import {
  assertModuleTransaction,
  beforeCommit,
  captureModuleInvocationSource,
  moduleReadDatabase,
  tenantTransaction,
  readModuleAvailability,
  withTenantInvocation,
  type ModuleTransaction,
} from './tenant-transaction.js';
import { computeFlowMetrics } from './flow-metrics.js';
import { computeIssueTimeline } from './issue-timeline.js';
import { bucketCalendar, bucketOf, calendarFor, compareBucketed, dueDateOf, emptyBucketCounts } from './personal-work-buckets.js';
import type { NotificationEventInput } from './notification-events.js';
import { requireModuleJob } from './module-jobs.js';
import {
  currentMembershipGrant,
  type EffectiveProjectMembership,
  isCurrentWorkGrant,
  toEffectiveProjectMembership,
  workProjectGrantPredicate,
  workProjectManagerRoleKey,
  workProjectMemberRoleKey,
  workProjectResourceType,
  workProjectScopeVersion,
} from './work-memberships.js';
import type {
  NotificationDispatchAccess,
  NotificationPreviewQualification,
  NotificationSourceAccess,
  NotificationTarget,
} from './notification-source-owners.js';
import { queryWorkAnalysis } from './work-analysis.js';
import { queryProjectOverview, type ProjectOverviewDecisionReader } from './project-overview.js';
import { previewPlanBaseline, approvePlanBaseline, listPlanBaselines, comparePlanBaseline, recordPlanChange } from './plan-baseline.js';
import {
  checkCodeConnection as checkCodeConnectionCommand,
  createCodeConnection as createCodeConnectionCommand,
  decideCodeReview as decideCodeReviewCommand,
  codeCompletionCheck,
  enforceCodeCompletion,
  getCodeReview as getCodeReviewQuery,
  getCodeDecisionEvidence as getCodeDecisionEvidenceQuery,
  linkCodePull as linkCodePullCommand,
  listCodeConnections as listCodeConnectionsQuery,
  listProjectCodeRepositories as listProjectCodeRepositoriesQuery,
  listCodeCheckCandidates as listCodeCheckCandidatesQuery,
  refreshCodeReview as refreshCodeReviewCommand,
  refreshCodeReviewForCompletion,
  unlinkCodePull as unlinkCodePullCommand,
  updateCodeConnection as updateCodeConnectionCommand,
} from './code-review.js';
import {
  createDeliverableSlot, deleteDeliverableSlot, deliverableBlocker, issueDeliverables, listDeliverableSlots, reorderDeliverableSlots,
  restoreDeliverableSlot, updateDeliverableSlot,
} from './deliverables.js';
import { previewCodeLinks } from './code-links.js';
import { assertIssueNotFrozen, assertIssuesNotFrozen } from './issue-guards.js';


type Transaction = Parameters<Parameters<Runtime['db']['transaction']>[0]>[0];
type Executor = Runtime['db'] | Transaction;
type ProjectRecord = typeof projects.$inferSelect;
type IssueRecord = typeof issues.$inferSelect;
type ProjectStatusRecord = typeof projectStatuses.$inferSelect;

/** One item as a move writes it: number, stage and status, labels, module, milestone, type, people, workflow. */
type IssueRewrite = Pick<IssueRecord, 'id' | 'number' | 'status' | 'statusId' | 'rank' | 'labels' | 'moduleId' | 'milestoneId' | 'kind' | 'severity'
  | 'reviewerId' | 'testerId' | 'acceptorId' | 'releaserId' | 'collaboratorIds' | 'workflow'>;
type MovePlanRow = {
  issue: IssueRecord; depth: number; toStage: IssueStatus; toStatusId: string; toStatusName: string;
  labels: string[]; addedLabels: string[]; moduleId: string | null; milestoneId: string | null; kind: IssueKind;
  roles: Pick<IssueRecord, 'reviewerId' | 'testerId' | 'acceptorId' | 'releaserId'>; collaboratorIds: string[];
};
type NotificationReader = {
  enqueueEvent(tx: Transaction, input: NotificationEventInput): Promise<void>;
  listNotifications(actor: Actor): Promise<NotificationView[]>;
};

type ProjectAuthorization = {
  project: ProjectRecord;
  membership: EffectiveProjectMembership;
  inherited: boolean;
  canManageDescendants: boolean;
};

export type WorkIssueAuthorizationAction = 'query' | 'single' | 'write' | 'reference' | 'history';

type CapacityRecord = typeof capacityWindows.$inferSelect;

/** The database guards the work item tree (migration 0094); its refusals become the errors people see. */
function hierarchyError(error: unknown): DomainError | null {
  const cause = (error as { cause?: { code?: string; constraint?: string } })?.cause ?? (error as { code?: string; constraint?: string });
  if (cause?.code === '23514' && cause.constraint === 'issue_parent_cycle') {
    return new DomainError(409, 'ISSUE_PARENT_CYCLE', '不能把工作项挂到它自己或它的子项下面');
  }
  if (cause?.code === '23514' && cause.constraint === 'issue_parent_depth') {
    return new DomainError(409, 'ISSUE_PARENT_TOO_DEEP', '子项最多 3 层，挂上后会超过');
  }
  if (cause?.code === '23514' && cause.constraint === 'issue_parent_not_self') {
    return new DomainError(409, 'ISSUE_PARENT_CYCLE', '不能把工作项挂到它自己下面');
  }
  if (cause?.code === '23503' && cause.constraint === 'issues_parent_fk') {
    return new DomainError(409, 'ISSUE_PARENT_PROJECT_MISMATCH', '父项必须是同一项目中的工作项');
  }
  return null;
}

const proposalTtlMilliseconds = 24 * 60 * 60 * 1000;
const capacityFreshnessMilliseconds = 14 * 24 * 60 * 60 * 1000;
function agentIntakeId(runId: string, draftKey: string): string {
  const bytes = createHash('sha256').update(`${runId}:${draftKey}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const value = bytes.toString('hex');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}
function issueNotificationSource(id: string, version: number): NotificationSource {
  return {
    resource: { owner: 'work', type: 'issue', contractVersion: 1, id },
    version,
    data: {},
  };
}


type WritableRun = { id: string; jobId: string; artifacts: ResourceRef[] };


const toPersonView = (person: typeof people.$inferSelect): PersonView => ({
  id: person.id,
  name: person.name,
  jobTitle: person.jobTitle,
  skills: person.skills,
  skillLevels: person.skillLevels,
  responsibilities: person.responsibilities,
  active: person.active,
});

const toProposalView = (proposal: typeof proposals.$inferSelect): ProposalView => ({
  id: proposal.id,
  projectId: proposal.projectId,
  createdBy: proposal.createdBy,
  runId: proposal.runId,
  content: proposal.content,
  contentHash: proposal.contentHash,
  version: proposal.version,
  status: proposal.status,
  expiresAt: proposal.expiresAt,
  approvedBy: proposal.approvedBy,
  approvedAt: proposal.approvedAt,
  executedAt: proposal.executedAt,
  createdAt: proposal.createdAt,
});

const toIntakeView = (intake: typeof workIntakes.$inferSelect): IntakeView => ({
  id: intake.id,
  projectId: intake.projectId,
  title: intake.title,
  body: intake.body,
  requestedDate: intake.requestedDate,
  createdBy: intake.createdBy,
  status: intake.status,
  issueId: intake.issueId,
  responseNote: intake.responseNote,
  rowVersion: intake.rowVersion,
  createdAt: intake.createdAt,
});

type IssueScopeInput = Pick<IssueQuery,
  'mode' | 'includeDescendants' | 'status' | 'assigneeId' | 'assignmentStatus' | 'overdue' | 'kind' | 'priority' | 'search' | 'label'
> & Partial<Pick<IssueQuery, 'schedule' | 'windowStart' | 'windowEnd' | 'statusId' | 'handlerId' | 'severity' | 'labelGroup' | 'parentId' | 'hasChildren'
  | 'creatorId' | 'moduleId' | 'milestoneId' | 'dateField' | 'dateFrom' | 'dateTo'>>;


/** Order of a filtered set for `IssueQuery['sort']`, as SQL. */
function issueOrder(sort: IssueQuery['sort']) {
  switch (sort) {
    case 'manual': return sql`${issues.rank} asc, ${issues.id} asc`;
    case 'updated': return sql`${issues.updatedAt} desc, ${issues.id} desc`;
    case 'priority': return sql`array_position(array['urgent','high','medium','low','none']::text[], ${issues.priority}) asc, ${issues.createdAt} desc, ${issues.id} desc`;
    case 'due': return sql`coalesce(${issues.committedDueAt}::date, ${issues.targetDate}) asc nulls last, ${issues.createdAt} desc, ${issues.id} desc`;
    default: return sql`${issues.createdAt} desc, ${issues.id} desc`;
  }
}

type PersonalWorkScopeInput = Pick<PersonalWorkSummaryQuery, 'projectId' | 'relation' | 'focus' | 'search'> & {
  status?: PersonalWorkQuery['status'];
};

const SKILL_LEVEL_NAMES = { 1: '了解', 2: '熟练', 3: '精通' } as const;

/**
 * Scores how well a person fits a piece of work, with the reasons in words: module ownership, matching skills
 * (weighted by level), position, remaining capacity against the estimate, seniority for urgent work, and current load.
 */
function candidateFit(input: {
  person: typeof people.$inferSelect;
  issue: typeof issues.$inferSelect | undefined;
  module: typeof projectModules.$inferSelect | undefined;
  duty: string | undefined;
  position: { name: string; skills: string[] } | undefined;
  grade: { name: string; rank: number } | undefined;
  capacity: CapacityView;
  openAssigned: number;
}): { score: number; reasons: string[] } {
  const { person, issue, module, position, grade, capacity, openAssigned } = input;
  let score = 0;
  const reasons: string[] = [];
  if (module?.ownerId === person.id) { score += 40; reasons.push(`负责模块「${module.name}」`); }
  if (module?.reviewerId === person.id && input.duty === 'reviewer') { score += 30; reasons.push(`模块「${module.name}」默认评审人`); }
  if (issue) {
    const text = `${issue.title}\n${issue.body}\n${issue.labels.join(' ')}`.toLocaleLowerCase();
    const labels = issue.labels.map(label => label.toLocaleLowerCase());
    for (const skill of person.skills) {
      const name = skill.toLocaleLowerCase();
      if (name.length < 2 || !(labels.includes(name) || text.includes(name))) continue;
      const level = person.skillLevels[skill] ?? 2;
      score += level * 6;
      reasons.push(`技能 ${skill}（${SKILL_LEVEL_NAMES[level]}）与工作相关`);
    }
    if (position && position.skills.some(skill => skill.length >= 2 && text.includes(skill.toLocaleLowerCase()))) {
      score += 6;
      reasons.push(`岗位「${position.name}」相关`);
    }
    if ((issue.priority === 'urgent' || issue.priority === 'high') && grade) {
      score += Math.min(10, Math.max(0, grade.rank));
      reasons.push(`${issuePriorityLabels[issue.priority]}优先级工作，职级 ${grade.name}`);
    }
  }
  const estimate = issue?.estimateHours ?? null;
  if (capacity.known && capacity.remainingHours !== null) {
    if (estimate !== null && capacity.remainingHours >= estimate) { score += 15; reasons.push(`本周剩余 ${capacity.remainingHours} 小时，足够 ${estimate} 小时估算`); }
    else if (estimate !== null) { score -= 20; reasons.push(`本周剩余 ${capacity.remainingHours} 小时，不足 ${estimate} 小时估算`); }
    else if (capacity.remainingHours > 0) { score += 5; reasons.push(`本周剩余 ${capacity.remainingHours} 小时`); }
  } else {
    reasons.push('本周容量未知');
  }
  if (openAssigned > 0) {
    score -= Math.min(20, openAssigned * 2);
    reasons.push(`手上未完成 ${openAssigned} 项`);
  }
  return { score, reasons };
}

/** Project lifecycle fields; lead names are filled in by {@link withProjectLeadNames}. */
export function projectProfile(project: typeof projects.$inferSelect): ProjectProfileView {
  return {
    key: project.key, status: project.status, leadId: project.leadId, leadName: null,
    startDate: project.startDate, endDate: project.endDate, goal: project.goal, handlerScope: project.handlerScope,
  };
}

export async function withProjectLeadNames<T extends ProjectProfileView>(db: Executor | ReturnType<typeof moduleReadDatabase>, tenantId: string, views: T[]): Promise<T[]> {
  const leadIds = [...new Set(views.flatMap(view => view.leadId ? [view.leadId] : []))];
  if (leadIds.length === 0) return views;
  const names = new Map((await db.select({ id: people.id, name: people.name }).from(people)
    .where(and(eq(people.tenantId, tenantId), inArray(people.id, leadIds)))).map(row => [row.id, row.name]));
  return views.map(view => view.leadId ? { ...view, leadName: names.get(view.leadId) ?? null } : view);
}

/** Who moves work along on the assignee's behalf: its handler, or the assignee while nobody handles it. */
function drivesIssue(issue: Pick<IssueRecord, 'handlerId' | 'assigneeId'>, personId: string): boolean {
  return issue.handlerId ? issue.handlerId === personId : issue.assigneeId === personId;
}

type HandoffPlan = { roles: Partial<Record<`${AppointedIssueRole}Id`, string>>; note: string | null; fields: Array<{ label: string; value: string }> | null };

/** Where a transition takes the issue and what it carries, as `checkTransition` judges it. */
export type TransitionTarget = {
  status: TargetStatus;
  /** The actor manages the project: a manager may accept work in review. */
  manager: boolean;
  /** What the move carries. Null leaves out the entry note, fields and handler, which the move's form asks for. */
  input: { handoff?: HandoffInput; note?: string | null; via: StatusChangeVia } | null;
  /** Judged on the code evidence stored now, without the refresh a completion makes first. */
  storedEvidence?: boolean;
};

/** What a transition needs to know of the status it enters. */
type TargetStatus = Pick<ProjectStatusRecord, 'id' | 'name' | 'stage' | 'handlerRole' | 'claimable' | 'requiresNote' | 'entryFields'>;

const noGates: StageGates = { childrenClosed: false, linkedBugsClosed: false };

/** The refusal of a transition whose conditions are not all met; the message names every one of them. */
export function transitionBlockedError(blockers: TransitionBlocker[]): DomainError {
  return new DomainError(409, 'TRANSITION_BLOCKED', blockers.map(blocker => blocker.message).join('；'), { blockers });
}

/** Roles a handoff can name a person for; the assignee comes from assignment and the creator from creation. */
function appointedRole(role: IssueRole | null): AppointedIssueRole | null {
  return role && (appointedIssueRoles as readonly IssueRole[]).includes(role) ? role as AppointedIssueRole : null;
}

/** Whom a move into `status` can name to handle it, and whether it must, as a transition option shows it. */
function handoffNeed(issue: IssueRecord, status: Pick<ProjectStatusView, 'handlerRole' | 'claimable'>, defaultPerson: string | null): IssueTransitionOption['handoff'] {
  const role = appointedRole(status.handlerRole);
  if (!role) return null;
  const personId = issue[`${role}Id`] ?? defaultPerson;
  return { role, personId, mustChoose: personId === null && !status.claimable, claimable: status.claimable };
}

/**
 * The severity to store: only defects have one. A defect keeps its own unless one is named; null lets the database start
 * a new defect at `major`.
 */
function severityFor(kind: IssueKind, requested: IssueSeverity | undefined, current: IssueSeverity | null): IssueSeverity | null {
  if (kind !== 'bug') {
    if (requested) throw new DomainError(400, 'SEVERITY_NOT_DEFECT', '只有缺陷有严重程度');
    return null;
  }
  return requested ?? current;
}

/** A status rule's settings after parsing; `version` and order are handled apart. */
type StatusRuleFields = { trigger: StatusRuleTrigger; environment: string | null; fromStatusIds: string[]; toStatusId: string; requireAuthorAssignee: boolean };

/** Finished work has nobody to hand it to. */
/** A moment as Shanghai wall-clock time, `12月10日 14:05`, for messages. */
function formatShanghaiTime(iso: string): string {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}

function assertHandlerRoleFits(stage: IssueStatus, role: IssueRole | null): void {
  if (role && (stage === 'done' || stage === 'cancelled')) throw new DomainError(409, 'HANDLER_ROLE_CLOSED_STAGE', '已结束阶段的状态没有处理人');
}

/** Role capabilities as the access service resolves them; work only asks, it does not own them. */
export type CapabilityReader = { hasCapability(actor: Actor, capability: AccessCapability, db?: Runtime['db'] | ModuleTransaction): Promise<boolean> };

type IssueRoleField = 'ownerId' | 'assigneeId' | 'reviewerId' | 'testerId' | 'acceptorId' | 'releaserId' | 'handlerId' | 'collaboratorIds';
const issueRoleFields: Record<Exclude<IssueWatchRole, 'collaborator'>, Exclude<IssueRoleField, 'collaboratorIds'>> = {
  creator: 'ownerId', assignee: 'assigneeId', reviewer: 'reviewerId', tester: 'testerId', acceptor: 'acceptorId', releaser: 'releaserId', handler: 'handlerId',
};
/** Who holds `role` on the issue now; collaborators are several, every other role one person or nobody. */
function issueRoleHolders(issue: Pick<IssueRecord, IssueRoleField>, role: IssueWatchRole): string[] {
  if (role === 'collaborator') return issue.collaboratorIds;
  const holder = issue[issueRoleFields[role]];
  return holder ? [holder] : [];
}

/** Given every project's parent, the ids of a project and all projects under it, the project first. */
function subtreeOf(rows: Array<{ id: string; parentId: string | null }>): (rootId: string) => string[] {
  const children = new Map<string | null, string[]>();
  for (const row of rows) children.set(row.parentId, [...children.get(row.parentId) ?? [], row.id]);
  return rootId => {
    const result = [rootId];
    for (let index = 0; index < result.length; index += 1) result.push(...children.get(result[index]!) ?? []);
    return result;
  };
}

/** Whether some active member of the project taking work, with a membership in force, holds the duty of `role`. */
function dutyHolderExists(tenantId: SQLWrapper, projectId: SQLWrapper, role: SQLWrapper) {
  return sql<boolean>`exists (
    select 1 from memberships h
    inner join people hp on hp.tenant_id = h.tenant_id and hp.id = h.person_id and hp.active
    inner join role_grants hg on hg.tenant_id = h.tenant_id and hg.person_id = h.person_id
      and hg.resource_type = ${workProjectResourceType} and hg.resource_id = h.project_id and hg.scope_version = ${workProjectScopeVersion}
      and hg.role_key in (${workProjectManagerRoleKey}, ${workProjectMemberRoleKey})
      and (hg.valid_until is null or hg.valid_until > now())
    where h.tenant_id = ${tenantId} and h.project_id = ${projectId} and h.accepting_work and ${role} = any(h.duties)
  )`;
}

/** Why someone may not hold a role on a project's work; see `WorkService.roleEligibility`. */
type RoleRefusal = 'person_missing' | 'person_inactive' | 'not_member' | 'duty_not_held' | 'not_accepting_work';
/** What a role is being filled for: naming the person, their own claim, a default handler rule applying or being saved. */
type RolePurpose = 'appoint' | 'claim' | 'default' | 'rule';

function roleRefusalText(reason: RoleRefusal, label: string): string {
  switch (reason) {
    case 'person_missing': return '人员不存在';
    case 'person_inactive': return '已离职或停用';
    case 'not_member': return '不是本项目的有效成员';
    case 'duty_not_held': return `本项目按可担任角色限定处理人，此人未设为可担任「${label}」`;
    case 'not_accepting_work': return '已暂停接单，只有项目管理员可以指定';
  }
}

export class WorkService {
  private managementScanScheduler: ManagementEventScanScheduler | null = null;
  /** Per transaction and issue, who has been sent a notice about it; their watch notice is left out. */
  private readonly toldInTransaction = new WeakMap<Transaction, Map<string, Set<string>>>();
  private capabilities: CapabilityReader | null = null;
  private overviewDecisions: ProjectOverviewDecisionReader | null = null;

  constructor(
    private readonly runtime: Runtime,
    private readonly notifications?: NotificationReader,
  ) {}

  setManagementScanScheduler(scheduler: ManagementEventScanScheduler): void {
    this.managementScanScheduler = scheduler;
  }

  setCapabilityReader(reader: CapabilityReader): void {
    this.capabilities = reader;
  }

  /** Where the project overview reads decision items from; without one, managers see that section as unavailable. */
  setOverviewDecisionReader(reader: ProjectOverviewDecisionReader): void {
    this.overviewDecisions = reader;
  }

  /** The project at a glance; see `queryProjectOverview`. */
  projectOverview(actor: Actor, projectId: string, now?: Date, scope?: ProjectOverviewScope): Promise<ProjectOverviewView> {
    return queryProjectOverview(this.runtime, this, this.overviewDecisions, actor, projectId, now, scope);
  }

  /** Whether the actor holds the role capability; false until the access service is wired in. */
  hasCapability(actor: Actor, capability: AccessCapability, db?: Runtime['db'] | ModuleTransaction): Promise<boolean> {
    return this.capabilities ? this.capabilities.hasCapability(actor, capability, db) : Promise.resolve(false);
  }

  withCommand<T>(actor: Actor, action: string, command: () => Promise<T>): Promise<T> {
    return withTenantInvocation(this.runtime, actor, 'work', action, command);
  }

  queryAnalysis(actor: Actor, input: WorkAnalysisInput): Promise<WorkAnalysisView> {
    return queryWorkAnalysis(this.runtime, this, actor, input);
  }

  previewPlanBaseline(actor: Actor, input: PlanBaselinePreviewInput) {
    return previewPlanBaseline(this.runtime, this, actor, input);
  }

  approvePlanBaseline(actor: Actor, input: PlanBaselineApproveInput) {
    return approvePlanBaseline(this.runtime, this, actor, input);
  }

  listPlanBaselines(actor: Actor, scope: PlanBaselineScopeInput) {
    return listPlanBaselines(this.runtime, this, actor, scope);
  }

  comparePlanBaseline(actor: Actor, baselineId: string, query: PlanBaselineCompareInput) {
    return comparePlanBaseline(this.runtime, this, actor, baselineId, query);
  }

  listCodeConnections(actor: Actor, projectId: string): Promise<CodeConnectionList> {
    return listCodeConnectionsQuery(this.runtime, this, actor, projectId);
  }

  /** Cards for code platform addresses, read through connections the person may read. */
  previewCodeLinks(actor: Actor, input: unknown): Promise<CodeLinkPreview[]> {
    return previewCodeLinks(this.runtime, this, actor, input);
  }

  listProjectCodeRepositories(actor: Actor, projectId: string, instanceId: string, search: string): Promise<CodeProjectRepositoryList> {
    return listProjectCodeRepositoriesQuery(this.runtime, this, actor, projectId, instanceId, search);
  }

  listCodeCheckCandidates(actor: Actor, projectId: string, input: CodeCheckCandidatesInput): Promise<CodeCheckCandidateList> {
    return listCodeCheckCandidatesQuery(this.runtime, this, actor, projectId, input);
  }

  createCodeConnection(actor: Actor, projectId: string, input: CreateCodeConnectionInput): Promise<CodeConnectionView> {
    return createCodeConnectionCommand(this.runtime, this, actor, projectId, input);
  }

  updateCodeConnection(actor: Actor, connectionId: string, input: UpdateCodeConnectionInput): Promise<CodeConnectionView> {
    return updateCodeConnectionCommand(this.runtime, this, actor, connectionId, input);
  }

  checkCodeConnection(actor: Actor, connectionId: string, input: unknown): Promise<CodeConnectionView> {
    return checkCodeConnectionCommand(this.runtime, this, actor, connectionId, input);
  }

  getCodeReview(actor: Actor, issueId: string): Promise<IssueCodeReviewView> {
    return getCodeReviewQuery(this.runtime, this, actor, issueId);
  }

  getCodeDecisionEvidence(actor: Actor, issueId: string, decisionId: string): Promise<CodeDecisionEvidenceView> {
    return getCodeDecisionEvidenceQuery(this.runtime, this, actor, issueId, decisionId);
  }

  linkCodePull(actor: Actor, issueId: string, input: LinkCodePullInput): Promise<IssueCodeReviewView> {
    return linkCodePullCommand(this.runtime, this, actor, issueId, input);
  }

  unlinkCodePull(actor: Actor, issueId: string, linkId: string, input: UnlinkCodePullInput): Promise<IssueCodeReviewView> {
    return unlinkCodePullCommand(this.runtime, this, actor, issueId, linkId, input);
  }

  refreshCodeReview(actor: Actor, issueId: string, input: unknown): Promise<IssueCodeReviewView> {
    return refreshCodeReviewCommand(this.runtime, this, actor, issueId, input);
  }

  decideCodeReview(actor: Actor, issueId: string, input: DecideCodeReviewInput): Promise<IssueCodeReviewView> {
    return decideCodeReviewCommand(this.runtime, this, actor, issueId, input);
  }

  async requireProject(actor: Actor, projectId: string, manager = false, tx?: Transaction): Promise<ProjectAuthorization> {
    const db: Executor = tx ?? moduleReadDatabase(this.runtime);
    await this.requireActivePerson(actor, db);
    const [project] = await db.select().from(projects).where(and(
      eq(projects.tenantId, actor.tenantId),
      eq(projects.id, projectId),
    ));
    if (!project) throw new DomainError(404, 'PROJECT_NOT_FOUND', '项目不存在');

    let current: ProjectRecord | undefined = project;
    let inherited = false;
    const visited = new Set<string>();
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      const [row] = await db.select({ grant: roleGrants, businessMembership: memberships }).from(roleGrants)
        .leftJoin(memberships, and(
          eq(memberships.tenantId, actor.tenantId),
          eq(memberships.projectId, current.id),
          eq(memberships.personId, actor.personId),
        ))
        .where(workProjectGrantPredicate(actor.tenantId, current.id, actor.personId, true));
      const membership = row ? toEffectiveProjectMembership(row.grant, row.businessMembership) : null;
      if (membership && (!inherited || (membership.role === 'manager' && membership.includeDescendants))) {
        if (manager && membership.role !== 'manager') {
          throw new DomainError(403, 'MANAGER_ROLE_REQUIRED', '该操作需要项目管理员权限');
        }
        return {
          project,
          membership,
          inherited,
          canManageDescendants: membership.role === 'manager' && membership.includeDescendants,
        };
      }
      if (!current.parentId) break;
      const [parent] = await db.select().from(projects).where(and(
        eq(projects.tenantId, actor.tenantId),
        eq(projects.id, current.parentId),
      ));
      current = parent;
      inherited = true;
    }
    throw new DomainError(403, 'PROJECT_ACCESS_DENIED', '您无权访问该项目');
  }

  async requireWritableProject(actor: Actor, projectId: string, manager = false, tx?: Transaction): Promise<ProjectAuthorization> {
    if (tx) assertModuleTransaction(tx, actor.tenantId, 'work');
    const authorization = await this.requireProject(actor, projectId, manager, tx);
    const [project] = tx
      ? await tx.select().from(projects).where(and(
        eq(projects.tenantId, actor.tenantId),
        eq(projects.id, projectId),
      )).for('update')
      : await moduleReadDatabase(this.runtime).select().from(projects).where(and(
        eq(projects.tenantId, actor.tenantId),
        eq(projects.id, projectId),
      ));
    if (!project || project.archived) {
      throw new DomainError(409, 'PROJECT_ARCHIVED', '项目已归档，恢复后才能继续修改业务数据');
    }
    return { ...authorization, project };
  }
  async readNotificationSource(actor: Actor, source: NotificationSource, tx?: Transaction): Promise<NotificationSourceAccess> {
    if (
      source.resource.owner === 'work'
      && source.resource.type === 'project'
      && source.resource.contractVersion === 1
      && idSchema.safeParse(source.resource.id).success
      && source.version === null
      && source.data
      && typeof source.data === 'object'
      && !Array.isArray(source.data)
      && Object.keys(source.data).length === 0
    ) {
      await this.requireProject(actor, source.resource.id, false, tx);
      return { objectPath: `/projects/${source.resource.id}` };
    }
    const issue = await this.notificationIssue(actor.tenantId, source, tx, false);
    await this.requireProject(actor, issue.projectId, false, tx);
    return { objectPath: `/tasks/${issue.id}` };
  }

  async authorizeNotificationRecipients(
    actor: Actor,
    source: NotificationSource,
    personIds: readonly string[],
    action: NotificationAction,
    tx: Transaction,
  ): Promise<Array<{ id: string; name: string }>> {
    const issue = await this.notificationIssue(actor.tenantId, source, tx, true);
    await this.requireProject(actor, issue.projectId, false, tx);
    const requestedIds = [...new Set(personIds)];
    if (requestedIds.length === 0) return [];
    const candidates = await tx.select({ id: people.id, name: people.name }).from(people).where(and(
      eq(people.tenantId, actor.tenantId),
      eq(people.active, true),
      inArray(people.id, requestedIds),
    ));
    if (candidates.length !== requestedIds.length) {
      throw new DomainError(409, 'NOTIFICATION_RECIPIENTS_CHANGED', '有人员已停用或不再可作为当前通知的受众。');
    }
    for (const candidate of candidates) {
      await this.requireProject({ tenantId: actor.tenantId, personId: candidate.id }, issue.projectId, false, tx);
    }
    if (
      action === 'respond_assignment'
      && (requestedIds.length !== 1 || issue.assigneeId !== requestedIds[0] || issue.assignmentStatus !== 'pending_ack')
    ) {
      throw new DomainError(409, 'ASSIGNMENT_NOTIFICATION_TARGET_INVALID', '待确认工作项通知只能发送给当前唯一待确认负责人。');
    }
    if (
      action === 'accept_review'
      && (requestedIds.length !== 1 || issue.acceptorId !== requestedIds[0] || issue.status !== 'review' || issue.workflow.preset !== 'strict')
    ) {
      throw new DomainError(409, 'REVIEW_NOTIFICATION_TARGET_INVALID', '验收卡只能发送给审核中工作项的当前验收人。');
    }
    if (action === 'pass_handoff' && (requestedIds.length !== 1 || issue.handlerId !== requestedIds[0])) {
      throw new DomainError(409, 'HANDOFF_NOTIFICATION_TARGET_INVALID', '移交卡只能发送给工作项的当前处理人。');
    }
    const byId = new Map(candidates.map(candidate => [candidate.id, candidate]));
    return requestedIds.map(id => byId.get(id)!);
  }

  async prepareNotificationPreview(
    actor: Actor,
    resource: ResourceRef,
    input: Pick<ManualNotificationPreviewInput, 'action' | 'bindingIds' | 'personIds'> & { providerAppId: string },
    tx: Transaction,
  ): Promise<NotificationPreviewQualification> {
    const issue = await this.notificationResourceIssue(actor.tenantId, resource, tx);
    await this.requireWritableProject(actor, issue.projectId, true, tx);
    const source: NotificationSource = {
      resource: { owner: 'work', type: 'issue', contractVersion: 1, id: issue.id },
      version: issue.rowVersion,
      data: {},
    };
    const persons = await this.authorizeNotificationRecipients(actor, source, input.personIds, input.action ?? null, tx);
    if (input.bindingIds.length === 0) {
      return { source, objectPath: `/tasks/${issue.id}`, persons, bindings: [] };
    }
    if (input.action === 'respond_assignment') {
      throw new DomainError(409, 'ASSIGNMENT_NOTIFICATION_TARGET_INVALID', '工作项确认卡不能发送到项目群。');
    }
    const bindingIds = [...new Set(input.bindingIds)];
    const bindings = await tx.select({ id: projectChatBindings.id, name: feishuChats.name }).from(projectChatBindings)
      .innerJoin(feishuChats, and(
        eq(feishuChats.tenantId, projectChatBindings.tenantId),
        eq(feishuChats.appId, projectChatBindings.appId),
        eq(feishuChats.chatId, projectChatBindings.chatId),
      ))
      .where(and(
        eq(projectChatBindings.tenantId, actor.tenantId),
        eq(projectChatBindings.projectId, issue.projectId),
        eq(projectChatBindings.appId, input.providerAppId),
        eq(projectChatBindings.enabled, true),
        eq(feishuChats.active, true),
        eq(feishuChats.botVisible, true),
        eq(feishuChats.chatMode, 'group'),
        sql`'manual' = any(${projectChatBindings.allowedEventKinds})`,
        inArray(projectChatBindings.id, bindingIds),
      ))
      .orderBy(asc(projectChatBindings.id));
    if (bindings.length !== bindingIds.length) {
      throw new DomainError(409, 'NOTIFICATION_RECIPIENTS_CHANGED', '有项目群不再由当前飞书应用验证或无法接收手动提醒。');
    }
    const byId = new Map(bindings.map(binding => [binding.id, binding]));
    return {
      source,
      objectPath: `/tasks/${issue.id}`,
      persons,
      bindings: bindingIds.map(id => byId.get(id)!),
    };
  }

  async authorizeNotificationDispatch(
    authority: Actor | { tenantId: string; system: string },
    source: NotificationSource,
    target: NotificationTarget,
    input: { action: NotificationAction; eventKey: string; providerAppId: string },
    tx: Transaction,
  ): Promise<NotificationDispatchAccess> {
    if (!('personId' in authority)) {
      throw new DomainError(403, 'NOTIFICATION_SOURCE_FORBIDDEN', '工作通知必须保留原始发起人，不能使用系统身份重新发送。');
    }
    const issue = await this.notificationIssue(authority.tenantId, source, tx, true);
    await this.requireProject(authority, issue.projectId, input.eventKey.startsWith('manual:'), tx);
    if (target.targetType === 'person' && target.targetPersonId && target.bindingId === null) {
      await this.authorizeNotificationRecipients(authority, source, [target.targetPersonId], input.action, tx);
      const pass = input.action === 'pass_handoff' ? await this.nextHandoffStatus(tx, issue) : null;
      return {
        objectPath: `/tasks/${issue.id}`,
        assignment: input.action === 'respond_assignment' || input.action === 'accept_review' || input.action === 'pass_handoff'
          ? { objectId: issue.id, version: issue.rowVersion } : null,
        groupReceiveId: null,
        pass: pass ? { statusName: pass.name } : null,
        brief: await this.notificationBrief(tx, issue),
      };
    }
    if (
      target.targetType !== 'group'
      || !target.bindingId
      || target.targetPersonId !== null
      || !input.eventKey.startsWith('manual:')
      || input.action === 'respond_assignment'
    ) {
      throw new DomainError(403, 'NOTIFICATION_RECIPIENTS_CHANGED', '通知目标不再符合当前工作资源和投递规则。');
    }
    const [binding] = await tx.select({ chatId: feishuChats.chatId }).from(projectChatBindings)
      .innerJoin(feishuChats, and(
        eq(feishuChats.tenantId, projectChatBindings.tenantId),
        eq(feishuChats.appId, projectChatBindings.appId),
        eq(feishuChats.chatId, projectChatBindings.chatId),
      ))
      .where(and(
        eq(projectChatBindings.id, target.bindingId),
        eq(projectChatBindings.tenantId, authority.tenantId),
        eq(projectChatBindings.projectId, issue.projectId),
        eq(projectChatBindings.appId, input.providerAppId),
        eq(projectChatBindings.enabled, true),
        eq(feishuChats.active, true),
        eq(feishuChats.botVisible, true),
        eq(feishuChats.chatMode, 'group'),
        sql`'manual' = any(${projectChatBindings.allowedEventKinds})`,
      )).for('share');
    if (!binding) throw new DomainError(403, 'NOTIFICATION_RECIPIENTS_CHANGED', '项目群不再由当前飞书应用验证或无法接收手动提醒。');
    return { objectPath: `/tasks/${issue.id}`, assignment: null, groupReceiveId: binding.chatId, brief: await this.notificationBrief(tx, issue) };
  }


  async context(actor: Actor): Promise<WorkContextView> {
    const projects = await this.listProjects(actor);
    const projectAncestors = await this.projectAncestors(actor, projects);
    return { projects, projectAncestors };
  }

  async listProjects(actor: Actor): Promise<ProjectView[]> {
    await this.requireActivePerson(actor, moduleReadDatabase(this.runtime));
    const [projectRows, membershipRows, grantRows] = await Promise.all([
      moduleReadDatabase(this.runtime).select().from(projects).where(eq(projects.tenantId, actor.tenantId)),
      moduleReadDatabase(this.runtime).select().from(memberships).where(and(
        eq(memberships.tenantId, actor.tenantId),
        eq(memberships.personId, actor.personId),
      )),
      moduleReadDatabase(this.runtime).select().from(roleGrants).where(and(
        eq(roleGrants.tenantId, actor.tenantId),
        eq(roleGrants.personId, actor.personId),
        eq(roleGrants.resourceType, workProjectResourceType),
        eq(roleGrants.scopeVersion, workProjectScopeVersion),
        inArray(roleGrants.roleKey, [workProjectManagerRoleKey, workProjectMemberRoleKey]),
        or(sql`${roleGrants.validUntil} is null`, sql`${roleGrants.validUntil} > now()`),
      )),
    ]);
    const membershipsByProject = new Map(membershipRows.map(membership => [membership.projectId, membership]));
    const grantsByProject = new Map(grantRows.map(grant => [grant.resourceId, grant]));
    const projectsById = new Map(projectRows.map(project => [project.id, project]));
    const result: ProjectView[] = [];
    for (const project of projectRows) {
      let current: ProjectRecord | undefined = project;
      let grant = grantsByProject.get(project.id);
      let inherited = false;
      const visited = new Set<string>();
      while (!grant && current?.parentId && !visited.has(current.id)) {
        visited.add(current.id);
        current = projectsById.get(current.parentId);
        inherited = true;
        const candidate = current ? grantsByProject.get(current.id) : undefined;
        if (candidate?.roleKey === workProjectManagerRoleKey && candidate.includeDescendants) grant = candidate;
      }
      if (!grant) continue;
      const membership = toEffectiveProjectMembership(grant, membershipsByProject.get(grant.resourceId) ?? null);
      if (!membership) continue;
      if (inherited && !(membership.role === 'manager' && membership.includeDescendants)) continue;
      result.push({
        id: project.id,
        teamId: project.teamId,
        parentId: project.parentId,
        name: project.name,
        description: project.description,
        archived: project.archived,
        rowVersion: project.rowVersion,
        role: membership.role,
        membershipVersion: membership.rowVersion,
        includeDescendants: membership.includeDescendants,
        scenario: project.scenario,
        ...projectProfile(project),
      });
    }
    return (await withProjectLeadNames(moduleReadDatabase(this.runtime), actor.tenantId, result))
      .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  }

  async listManagedProjects(actor: Actor): Promise<ProjectView[]> {
    return (await this.listProjects(actor)).filter(project => project.role === 'manager');
  }

  async projectScopeName(tenantId: string, projectId: string): Promise<string | null> {
    const [project] = await moduleReadDatabase(this.runtime).select({ name: projects.name }).from(projects).where(and(
      eq(projects.tenantId, tenantId),
      eq(projects.id, projectId),
    ));
    return project?.name ?? null;
  }

  async listProjectAncestors(actor: Actor): Promise<ProjectAncestorView[]> {
    return this.projectAncestors(actor, await this.listProjects(actor));
  }

  private async projectAncestors(actor: Actor, visible: ProjectView[]): Promise<ProjectAncestorView[]> {
    const projectRows = await moduleReadDatabase(this.runtime).select().from(projects).where(eq(projects.tenantId, actor.tenantId));
    const visibleIds = new Set(visible.map(project => project.id));
    const projectsById = new Map(projectRows.map(project => [project.id, project]));
    const ancestors = new Map<string, ProjectAncestorView>();
    for (const project of visible) {
      let parentId = project.parentId;
      const visited = new Set<string>();
      while (parentId && !visited.has(parentId)) {
        visited.add(parentId);
        const parent = projectsById.get(parentId);
        if (!parent) break;
        if (!visibleIds.has(parent.id)) {
          ancestors.set(parent.id, { id: parent.id, parentId: parent.parentId, name: parent.name, archived: parent.archived });
        }
        parentId = parent.parentId;
      }
    }
    return [...ancestors.values()].sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  }

  async listPeople(actor: Actor, projectId: string): Promise<PersonView[]> {
    await this.requireProject(actor, projectId);
    const rows = await moduleReadDatabase(this.runtime).select({ person: people }).from(people)
      .innerJoin(memberships, and(
        eq(memberships.tenantId, people.tenantId),
        eq(memberships.personId, people.id),
      ))
      .innerJoin(roleGrants, workProjectGrantPredicate(
        actor.tenantId,
        memberships.projectId,
        memberships.personId,
        true,
      ))
      .where(and(
        eq(people.tenantId, actor.tenantId),
        eq(people.active, true),
        eq(memberships.projectId, projectId),
      ));
    return rows.map(row => toPersonView(row.person));
  }

  async addPerson(actor: Actor, projectId: string, input: PersonInput): Promise<PersonView> {
    const parsed = personInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.add_person', async tx => {
      const authorization = await this.requireWritableProject(actor, projectId, true, tx);
      const appId = process.env.FEISHU_APP_ID;
      if (!appId) throw new DomainError(503, 'FEISHU_NOT_CONFIGURED', '飞书应用尚未配置，无法预置身份');
      const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, actor.tenantId));
      if (!tenant) throw new DomainError(403, 'TENANT_NOT_FOUND', '当前租户不可用');
      const [identity] = await tx.select({ person: people }).from(externalIdentities)
        .innerJoin(people, and(eq(people.tenantId, externalIdentities.tenantId), eq(people.id, externalIdentities.personId)))
        .where(and(
          eq(externalIdentities.tenantId, actor.tenantId),
          eq(externalIdentities.providerTenantKey, tenant.feishuTenantKey),
          eq(externalIdentities.appId, appId),
          eq(externalIdentities.openId, parsed.openId),
        ));
      if (identity) {
        if (!identity.person.active) throw new DomainError(409, 'PERSON_INACTIVE', '停用人员不能加入项目');
        await tx.insert(memberships).values({
          tenantId: actor.tenantId,
          projectId: authorization.project.id,
          personId: identity.person.id,
        }).onConflictDoNothing();
        const addedGrant = await tx.insert(roleGrants).values({
          tenantId: actor.tenantId,
          personId: identity.person.id,
          roleKey: workProjectMemberRoleKey,
          resourceType: workProjectResourceType,
          resourceId: authorization.project.id,
          scopeVersion: workProjectScopeVersion,
          validUntil: authorization.membership.validUntil,
        }).onConflictDoNothing().returning({ id: roleGrants.id });
        if (addedGrant.length > 0) {
          await advanceAuthorizationVersion(tx, actor.tenantId);
          await this.audit(tx, actor, 'project.member_added', identity.person.id, {
            projectId: authorization.project.id,
            role: 'member',
          });
        }
        return toPersonView(identity.person);
      }
      const personId = randomUUID();
      const [person] = await tx.insert(people).values({
        id: personId, tenantId: actor.tenantId, name: parsed.name, jobTitle: parsed.jobTitle,
        skills: parsed.skills, responsibilities: parsed.responsibilities, active: true,
      }).returning();
      await tx.insert(externalIdentities).values({
        id: randomUUID(), tenantId: actor.tenantId, personId, providerTenantKey: tenant.feishuTenantKey, appId, openId: parsed.openId,
      });
      await tx.insert(memberships).values({ tenantId: actor.tenantId, projectId: authorization.project.id, personId });
      await tx.insert(roleGrants).values({
        tenantId: actor.tenantId,
        personId,
        roleKey: workProjectMemberRoleKey,
        resourceType: workProjectResourceType,
        resourceId: authorization.project.id,
        scopeVersion: workProjectScopeVersion,
        validUntil: authorization.membership.validUntil,
      });
      await advanceAuthorizationVersion(tx, actor.tenantId);
      await this.audit(tx, actor, 'person.provisioned', personId, { projectId: authorization.project.id });
      return toPersonView(person);
    }, { authorization: 'write' });
  }

  async listCapacity(actor: Actor, projectId: string, weekStart: string): Promise<CapacityView[]> {
    await this.requireProject(actor, projectId);
    const memberRows = await moduleReadDatabase(this.runtime).select({ person: people }).from(people)
      .innerJoin(memberships, and(eq(memberships.tenantId, people.tenantId), eq(memberships.personId, people.id)))
      .innerJoin(roleGrants, workProjectGrantPredicate(
        actor.tenantId,
        memberships.projectId,
        memberships.personId,
        true,
      ))
      .where(and(
        eq(people.tenantId, actor.tenantId),
        eq(people.active, true),
        eq(memberships.projectId, projectId),
      ));
    return this.capacityViews(actor.tenantId, weekStart, memberRows.map(row => row.person));
  }

  async listProjectCandidates(
    actor: Actor,
    projectId: string,
    input: ProjectCandidatesQuery = {},
  ): Promise<ProjectCandidateView[]> {
    const parsed = projectCandidatesQuerySchema.parse(input);
    await this.requireProject(actor, projectId);
    const weekStart = parsed.weekStart ?? this.currentWeekStart();
    const rows = await moduleReadDatabase(this.runtime).select({ person: people, membership: memberships, grant: roleGrants }).from(memberships)
      .innerJoin(people, and(
        eq(people.tenantId, memberships.tenantId),
        eq(people.id, memberships.personId),
      ))
      .innerJoin(roleGrants, workProjectGrantPredicate(
        actor.tenantId,
        memberships.projectId,
        memberships.personId,
      ))
      .where(and(
        eq(memberships.tenantId, actor.tenantId),
        eq(memberships.projectId, projectId),
      ))
      .orderBy(asc(people.name), asc(people.id));
    const capacityByPerson = new Map(
      (await this.capacityViews(actor.tenantId, weekStart, rows.map(row => row.person)))
        .map(capacity => [capacity.person.id, capacity]),
    );
    const now = Date.now();
    const db = moduleReadDatabase(this.runtime);
    const [issue] = parsed.issueId ? await db.select().from(issues)
      .where(and(eq(issues.tenantId, actor.tenantId), eq(issues.projectId, projectId), eq(issues.id, parsed.issueId))) : [];
    if (parsed.issueId && !issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在或不属于该项目');
    const [module] = issue?.moduleId ? await db.select().from(projectModules)
      .where(and(eq(projectModules.tenantId, actor.tenantId), eq(projectModules.id, issue.moduleId))) : [];
    const personIds = rows.map(row => row.person.id);
    const [positionRows, gradeRows, loadRows] = await Promise.all([
      db.select({ id: positions.id, name: positions.name, skills: positions.skills }).from(positions).where(eq(positions.tenantId, actor.tenantId)),
      db.select({ id: grades.id, name: grades.name, rank: grades.rank }).from(grades).where(eq(grades.tenantId, actor.tenantId)),
      personIds.length === 0 ? [] : db.select({ personId: issues.assigneeId, total: sql<number>`count(*)` }).from(issues).where(and(
        eq(issues.tenantId, actor.tenantId), inArray(issues.assigneeId, personIds), sql`${issues.status} not in ('done', 'cancelled')`,
      )).groupBy(issues.assigneeId),
    ]);
    const positionById = new Map(positionRows.map(row => [row.id, row]));
    const gradeById = new Map(gradeRows.map(row => [row.id, row]));
    const loadByPerson = new Map(loadRows.map(row => [row.personId, Number(row.total)]));

    const [scope] = await db.select({ handlerScope: projects.handlerScope }).from(projects)
      .where(and(eq(projects.tenantId, actor.tenantId), eq(projects.id, projectId)));
    const openScope = scope?.handlerScope === 'open';
    const candidates = rows.map(({ person, membership, grant }): ProjectCandidateView => {
      const reasons: ProjectCandidateView['reasons'] = [];
      if (!person.active) reasons.push('person_inactive');
      if (!isCurrentWorkGrant(grant, now)) reasons.push('membership_expired');
      const hints: ProjectCandidateView['hints'] = [];
      if (!membership.acceptingWork) reasons.push('not_accepting_work');
      if (parsed.duty && !membership.duties.includes(parsed.duty)) (openScope ? hints : reasons).push('duty_not_assigned');
      const capacity = capacityByPerson.get(person.id)!;
      const position = person.positionId ? positionById.get(person.positionId) : undefined;
      const grade = person.gradeId ? gradeById.get(person.gradeId) : undefined;
      const openAssigned = loadByPerson.get(person.id) ?? 0;
      const fit = candidateFit({ person, issue, module, duty: parsed.duty, position, grade, capacity, openAssigned });

      return {
        profile: { positionName: position?.name ?? null, gradeName: grade?.name ?? null, gradeRank: grade?.rank ?? null, openAssigned },
        fit,
        person: capacity.person,
        membership: {
          role: grant.roleKey === workProjectManagerRoleKey ? 'manager' : 'member',
          duties: membership.duties,
          responsibleModules: membership.responsibleModules,
          acceptingWork: membership.acceptingWork,
          validUntil: grant.validUntil,
        },
        capacity,
        eligible: reasons.length === 0,
        reasons,
        hints,
      };
    });
    return candidates.sort((left, right) => Number(right.eligible) - Number(left.eligible) || right.fit.score - left.fit.score);
  }

  async setCapacity(actor: Actor, projectId: string, input: CapacityInput): Promise<CapacityView> {
    const parsed = capacityInputSchema.parse(input);
    await tenantTransaction(this.runtime, actor, 'work', 'work.set_capacity', async tx => {
      await this.requireWritableProject(actor, projectId, actor.personId !== parsed.personId, tx);
      const [member] = await tx.select({ person: people }).from(people)
        .innerJoin(memberships, and(eq(memberships.tenantId, people.tenantId), eq(memberships.personId, people.id)))
        .innerJoin(roleGrants, workProjectGrantPredicate(
          actor.tenantId,
          memberships.projectId,
          memberships.personId,
          true,
        ))
        .where(and(
          eq(people.tenantId, actor.tenantId),
          eq(people.id, parsed.personId),
          eq(people.active, true),
          eq(memberships.projectId, projectId),
        )).for('update');
      if (!member) throw new DomainError(404, 'PROJECT_PERSON_NOT_FOUND', '项目中不存在可用人员');
      const [current] = await tx.select().from(capacityWindows).where(and(
        eq(capacityWindows.tenantId, actor.tenantId), eq(capacityWindows.personId, parsed.personId), eq(capacityWindows.weekStart, parsed.weekStart),
      )).for('update');
      if (current) {
        if (current.rowVersion !== parsed.expectedVersion) throw new DomainError(409, 'CAPACITY_VERSION_CONFLICT', '容量已被其他操作更新，请刷新后重试');
        const updated = await tx.update(capacityWindows).set({
          grossHours: parsed.grossHours, unavailableHours: parsed.unavailableHours, fixedHours: parsed.fixedHours, bufferHours: parsed.bufferHours,
          rowVersion: sql`${capacityWindows.rowVersion} + 1`, updatedAt: new Date().toISOString(),
        }).where(and(
          eq(capacityWindows.tenantId, actor.tenantId), eq(capacityWindows.personId, parsed.personId), eq(capacityWindows.weekStart, parsed.weekStart),
          eq(capacityWindows.rowVersion, parsed.expectedVersion),
        )).returning();
        if (updated.length === 0) throw new DomainError(409, 'CAPACITY_VERSION_CONFLICT', '容量已被其他操作更新，请刷新后重试');
      } else {
        if (parsed.expectedVersion !== null) throw new DomainError(409, 'CAPACITY_VERSION_CONFLICT', '容量记录不存在，请刷新后重试');
        const inserted = await tx.insert(capacityWindows).values({
          tenantId: actor.tenantId, personId: parsed.personId, weekStart: parsed.weekStart, grossHours: parsed.grossHours,
          unavailableHours: parsed.unavailableHours, fixedHours: parsed.fixedHours, bufferHours: parsed.bufferHours, updatedAt: new Date().toISOString(),
        }).onConflictDoNothing().returning();
        if (inserted.length === 0) throw new DomainError(409, 'CAPACITY_VERSION_CONFLICT', '容量已被其他操作创建，请刷新后重试');
      }
      await this.audit(tx, actor, 'capacity.updated', parsed.personId, { projectId, ...parsed });
    });
    await this.requestManagementScan(actor, projectId, `capacity:${parsed.personId}:${parsed.weekStart}:${parsed.expectedVersion ?? 'new'}`);
    const capacity = (await this.listCapacity(actor, projectId, parsed.weekStart)).find(view => view.person.id === parsed.personId);
    if (!capacity) throw new DomainError(404, 'PROJECT_PERSON_NOT_FOUND', '项目中不存在可用人员');
    return capacity;
  }

  async listIssues(actor: Actor, projectId: string): Promise<IssueView[]> {
    const result = await this.queryIssues(actor, projectId, {
      mode: 'project',
      includeDescendants: false,
      status: [],
      page: 1,
      pageSize: 100,
    });
    return result.items;
  }

  async queryIssues(actor: Actor, projectId: string, input: Partial<IssueQuery>): Promise<WorkQueryView> {
    const parsed = issueQuerySchema.parse(input);
    const resolved = await this.resolveIssueScope(actor, projectId, parsed);
    const [[count], rows] = await Promise.all([
      moduleReadDatabase(this.runtime).select({ total: sql<number>`count(*)` }).from(issues).where(resolved.predicate),
      parsed.nested
        ? this.nestedIssuePage(resolved.predicate, parsed)
        : moduleReadDatabase(this.runtime).select().from(issues).where(resolved.predicate)
          .orderBy(issueOrder(parsed.sort))
          .limit(parsed.pageSize).offset((parsed.page - 1) * parsed.pageSize),
    ]);
    const visibleProjectIds = await this.authorizedProjectIds(actor);
    return {
      asOf: new Date().toISOString(),
      scope: resolved.scope,
      filters: parsed,
      total: Number(count?.total ?? 0),
      items: await this.toIssueViews(actor, rows, visibleProjectIds),
    };
  }

  /**
   * One page of work across several projects, all of each read; the caller has settled that the reader is a member
   * of each now. `fixedIssueIds` limits the set to those items.
   */
  async queryIssuesInProjects(
    actor: Actor, projectIds: string[], input: Partial<IssueQuery>, fixedIssueIds?: string[],
  ): Promise<{ total: number; items: IssueView[] }> {
    const parsed = issueQuerySchema.parse(input);
    if (projectIds.length === 0 || fixedIssueIds?.length === 0) return { total: 0, items: [] };
    const predicate = and(
      this.issuePredicate(actor, projectIds, parsed),
      fixedIssueIds ? inArray(issues.id, fixedIssueIds) : undefined,
    )!;
    const db = moduleReadDatabase(this.runtime);
    const [[count], rows] = await Promise.all([
      db.select({ total: sql<number>`count(*)` }).from(issues).where(predicate),
      parsed.nested
        ? this.nestedIssuePage(predicate, parsed)
        : db.select().from(issues).where(predicate).orderBy(issueOrder(parsed.sort))
          .limit(parsed.pageSize).offset((parsed.page - 1) * parsed.pageSize),
    ]);
    return { total: Number(count?.total ?? 0), items: await this.toIssueViews(actor, rows, await this.authorizedProjectIds(actor)) };
  }

  /**
   * Whether one work item is among what a query over these projects finds: the query's filters plus the item's id, so
   * a view condition costs one count instead of reading the view's results. The caller settles the reader's right.
   */
  async issueMatchesQuery(actor: Actor, projectIds: string[], input: Partial<IssueQuery>, issueId: string, fixedIssueIds?: string[]): Promise<boolean> {
    if (projectIds.length === 0 || (fixedIssueIds && !fixedIssueIds.includes(issueId))) return false;
    const parsed = issueQuerySchema.parse(input);
    const [row] = await moduleReadDatabase(this.runtime).select({ total: sql<number>`count(*)` }).from(issues)
      .where(and(this.issuePredicate(actor, projectIds, parsed), eq(issues.id, issueId)));
    return Number(row?.total ?? 0) > 0;
  }

  /**
   * Whom the project's default handler rules name for a role of the work item: rules of the item's own status first,
   * then of the other statuses that role handles, in workflow order; null when none names someone who holds the duty.
   */
  async defaultRolePerson(actor: Actor, issueId: string, role: AppointedIssueRole): Promise<string | null> {
    const issue = await this.getIssue(actor, issueId);
    const db = moduleReadDatabase(this.runtime);
    const [record] = await db.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id)));
    if (!record) return null;
    const statuses = await db.select({ id: projectStatuses.id }).from(projectStatuses).where(and(
      eq(projectStatuses.tenantId, actor.tenantId), eq(projectStatuses.projectId, record.projectId), eq(projectStatuses.handlerRole, role),
      eq(projectStatuses.archived, false),
    )).orderBy(asc(projectStatuses.position));
    const ordered = [...statuses.filter(status => status.id === record.statusId), ...statuses.filter(status => status.id !== record.statusId)];
    for (const status of ordered) {
      const person = await this.defaultHandler(db, record, status.id, role);
      if (person) return person;
    }
    return null;
  }

  /** The source projects and, with `includeChildren`, every project below them. */
  async expandProjectIds(actor: Actor, projectIds: string[], includeChildren: boolean): Promise<string[]> {
    if (!includeChildren) return [...new Set(projectIds)];
    const result = new Set<string>();
    for (const projectId of projectIds) {
      for (const id of await this.subtreeProjectIds(actor.tenantId, projectId, moduleReadDatabase(this.runtime))) result.add(id);
    }
    return [...result];
  }

  /**
   * One page of the filtered set with children right after their parent. Siblings keep the set's order: each item's
   * position in that order is appended to its parent's path, and the page is cut from the paths in order.
   */
  private async nestedIssuePage(predicate: SQL | undefined, query: Pick<IssueQuery, 'sort' | 'page' | 'pageSize'>): Promise<IssueRecord[]> {
    const db = moduleReadDatabase(this.runtime);
    const order = issueOrder(query.sort);
    const page = await db.execute<{ id: string }>(sql`
      with recursive filtered as (
        select ${issues.id} as id, ${issues.parentId} as parent_id, row_number() over (order by ${order}) as ord
        from ${issues} where ${predicate}
      ), tree(id, path) as (
        select f.id, array[f.ord] from filtered f
        where f.parent_id is null or not exists (select 1 from filtered p where p.id = f.parent_id)
        union all
        select c.id, t.path || c.ord from filtered c join tree t on c.parent_id = t.id where cardinality(t.path) < 3
      )
      select id from tree order by path limit ${query.pageSize} offset ${(query.page - 1) * query.pageSize}
    `);
    const ids = page.rows.map(row => row.id);
    if (ids.length === 0) return [];
    const rows = await db.select().from(issues).where(inArray(issues.id, ids));
    const byId = new Map(rows.map(row => [row.id, row]));
    return ids.map(id => byId.get(id)).filter((row): row is IssueRecord => row !== undefined);
  }

  async summarizeIssues(actor: Actor, projectId: string, input: Partial<WorkSummaryQuery>): Promise<WorkSummaryView> {
    const parsed = workSummaryQuerySchema.parse(input);
    const resolved = await this.resolveIssueScope(actor, projectId, parsed);
    const [summary] = await moduleReadDatabase(this.runtime).select({
      asOf: sql<string>`now()`,
      total: sql<number>`count(*)`,
      triage: sql<number>`count(*) filter (where ${issues.status} = 'triage')`,
      backlog: sql<number>`count(*) filter (where ${issues.status} = 'backlog')`,
      planned: sql<number>`count(*) filter (where ${issues.status} = 'planned')`,
      active: sql<number>`count(*) filter (where ${issues.status} = 'active')`,
      review: sql<number>`count(*) filter (where ${issues.status} = 'review')`,
      done: sql<number>`count(*) filter (where ${issues.status} = 'done')`,
      cancelled: sql<number>`count(*) filter (where ${issues.status} = 'cancelled')`,
      pendingConfirmation: sql<number>`count(*) filter (where ${issues.assignmentStatus} = 'pending_ack')`,
      conflicts: sql<number>`count(*) filter (where ${issues.assignmentStatus} = 'conflict')`,
      overdue: sql<number>`count(*) filter (where ${issues.status} not in ('done', 'cancelled') and ${issues.committedDueAt} < now())`,
      scheduled: sql<number>`count(*) filter (where ${issues.plannedStart} is not null and ${issues.plannedEnd} is not null)`,
      unscheduled: sql<number>`count(*) filter (where ${issues.plannedStart} is null or ${issues.plannedEnd} is null)`,
      earliestPlannedStart: sql<string | null>`min(${issues.plannedStart}) filter (where ${issues.plannedStart} is not null and ${issues.plannedEnd} is not null)`,
    }).from(issues).where(resolved.predicate);
    const [statusCounts, severityCounts] = await Promise.all([
      moduleReadDatabase(this.runtime).select({ statusId: issues.statusId, count: sql<number>`count(*)` })
        .from(issues).where(resolved.predicate).groupBy(issues.statusId),
      moduleReadDatabase(this.runtime).select({ severity: issues.severity, count: sql<number>`count(*)` })
        .from(issues).where(and(resolved.predicate, sql`${issues.severity} is not null`)).groupBy(issues.severity),
    ]);
    return {
      asOf: new Date(summary!.asOf).toISOString(),
      scope: resolved.scope,
      total: Number(summary?.total ?? 0),
      byStatusId: Object.fromEntries(statusCounts.map(row => [row.statusId, Number(row.count)])),
      bySeverity: Object.fromEntries(issueSeverities.map(level => [level, Number(severityCounts.find(row => row.severity === level)?.count ?? 0)])) as Record<IssueSeverity, number>,
      byStatus: {
        triage: Number(summary?.triage ?? 0),
        backlog: Number(summary?.backlog ?? 0),
        planned: Number(summary?.planned ?? 0),
        active: Number(summary?.active ?? 0),
        review: Number(summary?.review ?? 0),
        done: Number(summary?.done ?? 0),
        cancelled: Number(summary?.cancelled ?? 0),
      },
      pendingConfirmation: Number(summary?.pendingConfirmation ?? 0),
      conflicts: Number(summary?.conflicts ?? 0),
      overdue: Number(summary?.overdue ?? 0),
      scheduled: Number(summary?.scheduled ?? 0),
      unscheduled: Number(summary?.unscheduled ?? 0),
      earliestPlannedStart: summary?.earliestPlannedStart ?? null,
    };
  }

  async queryPersonalWork(actor: Actor, input: Partial<PersonalWorkQuery>): Promise<PersonalWorkQueryView> {
    const parsed = personalWorkQuerySchema.parse(input);
    const resolved = await this.resolvePersonalWorkScope(actor, parsed);
    const scheduleDate = sql<string | null>`coalesce(${issues.plannedStart}, ${issues.plannedEnd}, ${issues.committedDueAt}::date, ${issues.targetDate})`;
    const order = parsed.sort === 'schedule'
      ? [asc(sql`case when ${scheduleDate} is null then 1 else 0 end`), asc(scheduleDate), desc(issues.id)]
      : [desc(issues.updatedAt), desc(issues.id)];
    const [[count], rows] = await Promise.all([
      moduleReadDatabase(this.runtime).select({ total: sql<number>`count(*)` }).from(issues).where(resolved.predicate),
      moduleReadDatabase(this.runtime).select().from(issues).where(resolved.predicate).orderBy(...order)
        .limit(parsed.pageSize).offset((parsed.page - 1) * parsed.pageSize),
    ]);
    return {
      asOf: new Date().toISOString(),
      filters: parsed,
      total: Number(count?.total ?? 0),
      items: await this.toPersonalWorkItemViews(actor, rows, resolved.visibleProjectIds),
    };
  }

  async summarizePersonalWork(actor: Actor, input: Partial<PersonalWorkSummaryQuery>): Promise<PersonalWorkSummaryView> {
    const parsed = personalWorkSummaryQuerySchema.parse(input);
    const resolved = await this.resolvePersonalWorkScope(actor, parsed);
    const [summary] = await moduleReadDatabase(this.runtime).select({
      asOf: sql<string>`now()`,
      total: sql<number>`count(*)`,
      triage: sql<number>`count(*) filter (where ${issues.status} = 'triage')`,
      backlog: sql<number>`count(*) filter (where ${issues.status} = 'backlog')`,
      planned: sql<number>`count(*) filter (where ${issues.status} = 'planned')`,
      active: sql<number>`count(*) filter (where ${issues.status} = 'active')`,
      reviewStatus: sql<number>`count(*) filter (where ${issues.status} = 'review')`,
      done: sql<number>`count(*) filter (where ${issues.status} = 'done')`,
      cancelled: sql<number>`count(*) filter (where ${issues.status} = 'cancelled')`,
      open: sql<number>`count(*) filter (where ${issues.status} not in ('done', 'cancelled'))`,
      pendingConfirmation: sql<number>`count(*) filter (where ${issues.status} not in ('done', 'cancelled') and ${issues.assigneeId} = ${actor.personId} and ${issues.assignmentStatus} = 'pending_ack')`,
      review: sql<number>`count(*) filter (where ${issues.status} = 'review' and (${issues.reviewerId} = ${actor.personId} or ${issues.acceptorId} = ${actor.personId}))`,
      conflicts: sql<number>`count(*) filter (where ${issues.status} not in ('done', 'cancelled') and ${issues.assigneeId} = ${actor.personId} and ${issues.assignmentStatus} = 'conflict')`,
      overdue: sql<number>`count(*) filter (where ${issues.status} not in ('done', 'cancelled') and ${issues.committedDueAt} < now())`,
      handling: sql<number>`count(*) filter (where ${issues.status} not in ('done', 'cancelled') and ${issues.handlerId} = ${actor.personId})`,
    }).from(issues).where(resolved.predicate);
    // The claim queue is outside the person's own relations, so it is counted on its own.
    const [queue] = await moduleReadDatabase(this.runtime).select({ claimable: sql<number>`count(*)` }).from(issues)
      .where(this.personalWorkPredicate(actor, resolved.visibleProjectIds, { ...parsed, focus: 'claimable' }));
    return {
      asOf: new Date(summary!.asOf).toISOString(),
      total: Number(summary?.total ?? 0),
      byStatus: {
        triage: Number(summary?.triage ?? 0),
        backlog: Number(summary?.backlog ?? 0),
        planned: Number(summary?.planned ?? 0),
        active: Number(summary?.active ?? 0),
        review: Number(summary?.reviewStatus ?? 0),
        done: Number(summary?.done ?? 0),
        cancelled: Number(summary?.cancelled ?? 0),
      },
      counts: {
        open: Number(summary?.open ?? 0),
        pendingConfirmation: Number(summary?.pendingConfirmation ?? 0),
        review: Number(summary?.review ?? 0),
        conflicts: Number(summary?.conflicts ?? 0),
        overdue: Number(summary?.overdue ?? 0),
        handling: Number(summary?.handling ?? 0),
        claimable: Number(queue?.claimable ?? 0),
      },
    };
  }

  /**
   * The person's open work (the same relations as 我的工作, so including what they handle now) sorted into one bucket
   * each by its due date, read in the organization's time zone (projects carry none of their own), with whether it is
   * blocked and by which unfinished hard predecessors.
   */
  async personalWorkBuckets(
    actor: Actor, input: Partial<PersonalWorkBucketsQuery>, at: { now?: Date; today?: string } = {},
  ): Promise<PersonalWorkBucketsView> {
    const now = at.now ?? new Date();
    const parsed = personalWorkBucketsQuerySchema.parse(input);
    const resolved = await this.resolvePersonalWorkScope(actor, { ...parsed, relation: 'all', focus: 'all', status: ['triage', 'backlog', 'planned', 'active', 'review'] });
    const db = moduleReadDatabase(this.runtime);
    const [rows, [tenant]] = await Promise.all([
      db.select({
        id: issues.id, committedDueAt: issues.committedDueAt, targetDate: issues.targetDate, blockedReason: issues.blockedReason,
        handlerId: issues.handlerId, assigneeId: issues.assigneeId, assignmentStatus: issues.assignmentStatus,
        priority: issues.priority, updatedAt: issues.updatedAt,
      }).from(issues).where(resolved.predicate),
      db.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, actor.tenantId)),
    ]);
    const timeZone = tenant?.timezone ?? 'Asia/Shanghai';
    // A caller that already knows the local day (the morning digest) passes it, so the buckets match the day it is for.
    const calendar = at.today ? calendarFor(at.today, timeZone) : bucketCalendar(now, timeZone);
    const predecessorRows = rows.length === 0 ? [] : await db.select({
      issueId: issueDependencies.issueId, id: issues.id, key: issues.key, title: issues.title, projectId: issues.projectId,
      status: issues.status, statusId: issues.statusId, handlerId: issues.handlerId,
    }).from(issueDependencies)
      .innerJoin(issues, and(eq(issues.tenantId, issueDependencies.tenantId), eq(issues.id, issueDependencies.dependsOnIssueId)))
      .where(and(
        eq(issueDependencies.tenantId, actor.tenantId), inArray(issueDependencies.issueId, rows.map(row => row.id)),
        eq(issueDependencies.kind, 'blocks'), sql`${issues.status} <> 'done'`,
      ));
    const predecessorsOf = new Map<string, typeof predecessorRows>();
    for (const row of predecessorRows) predecessorsOf.set(row.issueId, [...predecessorsOf.get(row.issueId) ?? [], row]);
    const counts = { ...emptyBucketCounts(), total: rows.length, pendingConfirmation: 0, handling: 0, blocked: 0 };
    const sorted = rows.map(row => {
      const dueDate = dueDateOf(row, calendar.timeZone);
      const bucket = bucketOf(dueDate, calendar);
      const blocked = Boolean(row.blockedReason) || predecessorsOf.has(row.id);
      counts[bucket] += 1;
      if (blocked) counts.blocked += 1;
      if (row.handlerId === actor.personId) counts.handling += 1;
      if (row.assigneeId === actor.personId && row.assignmentStatus === 'pending_ack') counts.pendingConfirmation += 1;
      return { ...row, dueDate, bucket, blocked };
    }).sort(compareBucketed);
    const selected = sorted.filter(row => !parsed.bucket || row.bucket === parsed.bucket);
    const shown = selected.slice(0, parsed.limit);
    const records = shown.length === 0 ? [] : await db.select().from(issues)
      .where(and(eq(issues.tenantId, actor.tenantId), inArray(issues.id, shown.map(row => row.id))));
    const recordOf = new Map(records.map(record => [record.id, record]));
    const ordered = shown.map(row => recordOf.get(row.id)).filter((record): record is IssueRecord => record !== undefined);
    const views = await this.toPersonalWorkItemViews(actor, ordered, resolved.visibleProjectIds);
    // Predecessors the person may not read are only counted, as on the detail page.
    const visible = new Set(resolved.visibleProjectIds);
    const shownPredecessors = predecessorRows.filter(row => visible.has(row.projectId) && shown.some(item => item.id === row.issueId));
    const statusIds = [...new Set(shownPredecessors.map(row => row.statusId))];
    const handlerIds = [...new Set(shownPredecessors.map(row => row.handlerId).filter((id): id is string => id !== null))];
    const [statusNames, handlerNames] = await Promise.all([
      statusIds.length ? db.select({ id: projectStatuses.id, name: projectStatuses.name }).from(projectStatuses)
        .where(and(eq(projectStatuses.tenantId, actor.tenantId), inArray(projectStatuses.id, statusIds))) : Promise.resolve([]),
      handlerIds.length ? db.select({ id: people.id, name: people.name }).from(people)
        .where(and(eq(people.tenantId, actor.tenantId), inArray(people.id, handlerIds))) : Promise.resolve([]),
    ]);
    const statusName = new Map(statusNames.map(row => [row.id, row.name]));
    const handlerName = new Map(handlerNames.map(row => [row.id, row.name]));
    const shownById = new Map(shown.map(row => [row.id, row]));
    return {
      asOf: now.toISOString(),
      today: calendar.today, weekEnd: calendar.weekEnd, timeZone: calendar.timeZone,
      filters: parsed,
      counts,
      items: views.map(view => {
        const row = shownById.get(view.id)!;
        const all = predecessorsOf.get(view.id) ?? [];
        const predecessors = all.filter(predecessor => visible.has(predecessor.projectId)).map(predecessor => ({
          id: predecessor.id, key: predecessor.key, title: predecessor.title, projectId: predecessor.projectId, status: predecessor.status,
          statusName: statusName.get(predecessor.statusId) ?? '', handlerId: predecessor.handlerId,
          handlerName: predecessor.handlerId ? handlerName.get(predecessor.handlerId) ?? null : null,
        }));
        return { ...view, bucket: row.bucket, dueDate: row.dueDate, blocked: row.blocked, predecessors, hiddenPredecessors: all.length - predecessors.length };
      }),
      truncated: selected.length > shown.length,
    };
  }

  async projectWorkSummaries(actor: Actor, projectIds: string[]): Promise<ProjectWorkSummariesView> {
    const parsed = projectWorkSummariesQuerySchema.parse({ projectIds });
    const visibleProjects = new Map<string, ProjectView>();
    for (const project of await this.listProjects(actor)) visibleProjects.set(project.id, project);
    for (const projectId of parsed.projectIds) {
      if (!visibleProjects.has(projectId)) throw new DomainError(403, 'PROJECT_SCOPE_DENIED', '请求的项目范围无效或无权访问');
    }
    const db = moduleReadDatabase(this.runtime);
    // Sub-projects roll up only for managers who may manage them, the same scope as the work list's 包含获授权子项目.
    const rolledUp = parsed.projectIds.filter(projectId => {
      const project = visibleProjects.get(projectId)!;
      return project.role === 'manager' && project.includeDescendants;
    });
    const trees = new Map<string, string[]>();
    if (rolledUp.length > 0) {
      const subtree = subtreeOf(await db.select({ id: projects.id, parentId: projects.parentId }).from(projects).where(eq(projects.tenantId, actor.tenantId)));
      for (const projectId of rolledUp) {
        const ids = subtree(projectId);
        if (ids.length > 1) trees.set(projectId, ids);
      }
    }
    const counted = [...new Set([...parsed.projectIds, ...[...trees.values()].flat()])];
    const asOf = new Date().toISOString();
    const rows = await db.select({
      projectId: issues.projectId,
      open: sql<number>`count(*) filter (where ${issues.status} not in ('done', 'cancelled'))`,
      active: sql<number>`count(*) filter (where ${issues.status} = 'active')`,
      overdue: sql<number>`count(*) filter (where ${issues.status} not in ('done', 'cancelled') and ${issues.committedDueAt} < ${asOf})`,
    }).from(issues).where(and(eq(issues.tenantId, actor.tenantId), inArray(issues.projectId, counted))).groupBy(issues.projectId);
    const countsByProjectId = new Map<string, ProjectWorkCounts>();
    for (const row of rows) countsByProjectId.set(row.projectId, { open: Number(row.open), active: Number(row.active), overdue: Number(row.overdue) });
    const countsOf = (projectId: string): ProjectWorkCounts => countsByProjectId.get(projectId) ?? { open: 0, active: 0, overdue: 0 };
    return {
      asOf,
      items: parsed.projectIds.map(projectId => {
        const tree = trees.get(projectId);
        return {
          projectId,
          ...countsOf(projectId),
          tree: tree ? {
            projects: tree.length,
            ...tree.map(countsOf).reduce((sum, counts) => ({ open: sum.open + counts.open, active: sum.active + counts.active, overdue: sum.overdue + counts.overdue })),
          } : null,
        };
      }),
    };
  }

  /**
   * The projects a roll-up over `projectId` covers: the project and all its sub-projects when the actor may manage
   * them (the same scope as the work list's 包含获授权子项目); null when they may not, or there are none.
   */
  async descendantScope(actor: Actor, projectId: string): Promise<string[] | null> {
    const authorization = await this.requireProject(actor, projectId);
    if (!authorization.canManageDescendants) return null;
    const ids = await this.subtreeProjectIds(actor.tenantId, projectId, moduleReadDatabase(this.runtime));
    return ids.length > 1 ? ids : null;
  }

  private async resolveIssueScope(actor: Actor, projectId: string, input: IssueScopeInput) {
    const authorization = await this.requireProject(actor, projectId);
    if (input.includeDescendants && !authorization.canManageDescendants) {
      throw new DomainError(403, 'DESCENDANT_SCOPE_DENIED', '仅显式获授子项目管理范围的负责人可以汇总后代项目');
    }
    const projectIds = input.includeDescendants
      ? await this.subtreeProjectIds(actor.tenantId, projectId, moduleReadDatabase(this.runtime))
      : [projectId];
    return {
      scope: { projectId, includeDescendants: input.includeDescendants, mode: input.mode },
      predicate: this.issuePredicate(actor, projectIds, input),
    };
  }

  private async resolvePersonalWorkScope(actor: Actor, input: PersonalWorkScopeInput) {
    const accessibleProjects = await this.listProjects(actor);
    if (input.projectId) {
      const project = accessibleProjects.find(candidate => candidate.id === input.projectId);
      if (!project) throw new DomainError(403, 'PROJECT_SCOPE_DENIED', '请求的项目范围无效或无权访问');
      if (project.archived) throw new DomainError(409, 'PROJECT_ARCHIVED', '项目已归档，无法查看个人工作');
      return {
        predicate: this.personalWorkPredicate(actor, [project.id], input),
        visibleProjectIds: [project.id],
      };
    }
    const visibleProjectIds = accessibleProjects.filter(project => !project.archived).map(project => project.id);
    return {
      predicate: this.personalWorkPredicate(actor, visibleProjectIds, input),
      visibleProjectIds,
    };
  }

  private personalWorkPredicate(actor: Actor, projectIds: string[], input: PersonalWorkScopeInput) {
    if (projectIds.length === 0) return sql`false`;
    const assigned = eq(issues.assigneeId, actor.personId);
    const created = or(
      eq(issues.ownerId, actor.personId),
      sql<boolean>`exists (
        select 1 from ${workIntakes}
        where ${workIntakes.tenantId} = ${issues.tenantId}
          and ${workIntakes.issueId} = ${issues.id}
          and ${workIntakes.createdBy} = ${actor.personId}
          and ${workIntakes.status} = 'accepted'
      )`,
    );
    const reviewing = eq(issues.reviewerId, actor.personId);
    const accepting = eq(issues.acceptorId, actor.personId);
    const handling = eq(issues.handlerId, actor.personId);
    const collaborating = sql<boolean>`${actor.personId}::uuid = any(${issues.collaboratorIds})`;
    const relation = input.relation === 'assigned'
      ? assigned
      : input.relation === 'created'
        ? created
        : input.relation === 'reviewing'
          ? reviewing
          : input.relation === 'accepting'
            ? accepting
            : input.relation === 'handling'
              ? handling
              : input.relation === 'collaborating'
                ? collaborating
                : or(assigned, created, reviewing, accepting, handling, collaborating);
    const open = sql`${issues.status} not in ('done', 'cancelled')`;
    const focus = input.focus === 'pending'
      ? and(open, assigned, eq(issues.assignmentStatus, 'pending_ack'))
      : input.focus === 'review'
        ? and(eq(issues.status, 'review'), or(reviewing, accepting))
        : input.focus === 'conflict'
          ? and(open, assigned, eq(issues.assignmentStatus, 'conflict'))
          : input.focus === 'overdue'
            ? and(open, sql`${issues.committedDueAt} < now()`)
            : input.focus === 'handling'
              ? and(open, handling)
              : input.focus === 'claimable'
                ? this.claimablePredicate(actor)
                : undefined;
    return and(
      eq(issues.tenantId, actor.tenantId),
      inArray(issues.projectId, projectIds),
      // Work waiting for a claim is nobody's yet, so no relation to the person applies.
      input.focus === 'claimable' ? undefined : relation,
      input.status && input.status.length > 0 ? inArray(issues.status, input.status) : undefined,
      input.search ? this.issueSearch(input.search) : undefined,
      focus,
    );
  }

  /**
   * Open work waiting for a claim that the person, a current member taking work in its project, is offered: in a role
   * whose duty they hold, or, in an open project where no member taking work holds that duty, in any role.
   */
  private claimablePredicate(actor: Actor) {
    return sql<boolean>`${issues.status} not in ('done', 'cancelled') and ${issues.handlerId} is null
      and ${issues.handlerRole} in ('reviewer', 'tester', 'acceptor', 'releaser')
      and exists (
        select 1 from ${memberships}
        inner join ${roleGrants} on ${currentMembershipGrant(issues.tenantId)}
        where ${memberships.tenantId} = ${issues.tenantId} and ${memberships.projectId} = ${issues.projectId}
          and ${memberships.personId} = ${actor.personId} and ${memberships.acceptingWork}
          and (${issues.handlerRole} = any(${memberships.duties}) or (
            exists (select 1 from projects p where p.tenant_id = ${issues.tenantId} and p.id = ${issues.projectId} and p.handler_scope = 'open')
            and not ${dutyHolderExists(issues.tenantId, issues.projectId, issues.handlerRole)}
          ))
      )`;
  }


  private issuePredicate(actor: Actor, projectIds: string[], input: IssueScopeInput) {
    const schedulePredicate = input.schedule === 'scheduled'
      ? and(
        sql`${issues.plannedStart} is not null and ${issues.plannedEnd} is not null`,
        input.windowStart && input.windowEnd
          ? and(sql`${issues.plannedStart} <= ${input.windowEnd}`, sql`${issues.plannedEnd} >= ${input.windowStart}`)
          : undefined,
      )
      : input.schedule === 'unscheduled'
        ? or(sql`${issues.plannedStart} is null`, sql`${issues.plannedEnd} is null`)
        : undefined;
    return and(
      eq(issues.tenantId, actor.tenantId),
      inArray(issues.projectId, projectIds),
      // `personal` is the "mine" filter: work the reader is the assignee of. Every member reads all of the project.
      input.mode === 'personal' ? eq(issues.assigneeId, actor.personId) : undefined,
      input.status.length > 0 ? inArray(issues.status, input.status) : undefined,
      input.statusId?.length ? inArray(issues.statusId, input.statusId) : undefined,
      input.handlerId ? eq(issues.handlerId, input.handlerId) : undefined,
      input.assigneeId ? eq(issues.assigneeId, input.assigneeId) : undefined,
      input.assignmentStatus ? eq(issues.assignmentStatus, input.assignmentStatus) : undefined,
      input.overdue ? and(
        sql`${issues.status} not in ('done', 'cancelled')`,
        sql`${issues.committedDueAt} < now()`,
      ) : undefined,
      input.kind ? eq(issues.kind, input.kind) : undefined,
      input.severity ? eq(issues.severity, input.severity) : undefined,
      input.priority ? eq(issues.priority, input.priority) : undefined,
      input.label ? sql`${input.label} = any(${issues.labels})` : undefined,
      input.labelGroup ? sql`exists (
        select 1 from ${projectLabels} where ${projectLabels.tenantId} = ${issues.tenantId} and ${projectLabels.projectId} = ${issues.projectId}
          and ${projectLabels.groupName} = ${input.labelGroup} and not ${projectLabels.archived}
          and lower(${projectLabels.name}) in (select lower(label) from unnest(${issues.labels}) as label)
      )` : undefined,
      input.search ? this.issueSearch(input.search) : undefined,
      input.parentId ? eq(issues.parentId, input.parentId) : undefined,
      input.creatorId ? eq(issues.ownerId, input.creatorId) : undefined,
      input.moduleId ? eq(issues.moduleId, input.moduleId) : undefined,
      input.milestoneId ? eq(issues.milestoneId, input.milestoneId) : undefined,
      input.dateField ? this.issueDatePredicate(input.dateField, input.dateFrom, input.dateTo) : undefined,
      input.hasChildren === undefined ? undefined : input.hasChildren
        ? sql`exists (select 1 from issues child where child.tenant_id = ${issues.tenantId} and child.parent_id = ${issues.id})`
        : sql`not exists (select 1 from issues child where child.tenant_id = ${issues.tenantId} and child.parent_id = ${issues.id})`,
      schedulePredicate,
    );
  }

  /** The item's date within `from`–`to`, both inclusive; timestamps count by their Shanghai calendar day. */
  private issueDatePredicate(field: NonNullable<IssueQuery['dateField']>, from: string | undefined, to: string | undefined) {
    if (field === 'planned') {
      return and(
        sql`${issues.plannedStart} is not null and ${issues.plannedEnd} is not null`,
        to ? sql`${issues.plannedStart} <= ${to}::date` : undefined,
        from ? sql`${issues.plannedEnd} >= ${from}::date` : undefined,
      );
    }
    const value = field === 'created' ? sql`(${issues.createdAt} at time zone 'Asia/Shanghai')::date`
      : field === 'updated' ? sql`(${issues.updatedAt} at time zone 'Asia/Shanghai')::date`
        : field === 'committed' ? sql`(${issues.committedDueAt} at time zone 'Asia/Shanghai')::date`
          : sql`${issues.targetDate}`;
    return and(
      sql`${value} is not null`,
      from ? sql`${value} >= ${from}::date` : undefined,
      to ? sql`${value} <= ${to}::date` : undefined,
    );
  }

  /**
   * Title, body or key (`PAY-12`, also under earlier project prefixes), and the keys a moved item had in the projects it
   * left, under those projects' prefixes now and before.
   */
  private issueSearch(search: string) {
    const pattern = `%${this.escapeLike(search)}%`;
    return or(
      ilike(issues.title, pattern),
      ilike(issues.body, pattern),
      ilike(issues.key, pattern),
      sql`exists (select 1 from project_key_aliases alias where alias.tenant_id = ${issues.tenantId}
        and alias.project_id = ${issues.projectId} and (alias.key || '-' || ${issues.number}) ilike ${pattern})`,
      sql`exists (select 1 from issue_moves moved where moved.tenant_id = ${issues.tenantId} and moved.issue_id = ${issues.id} and (
        exists (select 1 from projects left_project where left_project.tenant_id = moved.tenant_id and left_project.id = moved.from_project_id
          and (left_project.key || '-' || moved.from_number) ilike ${pattern})
        or exists (select 1 from project_key_aliases alias where alias.tenant_id = moved.tenant_id and alias.project_id = moved.from_project_id
          and (alias.key || '-' || moved.from_number) ilike ${pattern})))`,
    );
  }

  async getIssue(actor: Actor, issueId: string): Promise<IssueView> {
    await this.requireActivePerson(actor, moduleReadDatabase(this.runtime));
    const [issue] = await moduleReadDatabase(this.runtime).select().from(issues).where(and(
      eq(issues.tenantId, actor.tenantId),
      eq(issues.id, issueId),
    ));
    if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
    await this.requireProject(actor, issue.projectId);
    const views = await this.toIssueViews(actor, [issue], await this.authorizedProjectIds(actor));
    return views[0]!;
  }

  async authorizeIssueAction(
    actor: Actor,
    issueId: string,
    scopeVersion: number,
    action: WorkIssueAuthorizationAction,
  ): Promise<boolean> {
    if (!idSchema.safeParse(issueId).success || !Number.isInteger(scopeVersion) || scopeVersion <= 0) return false;
    const [scopedIssue] = await moduleReadDatabase(this.runtime).select({ projectId: issues.projectId }).from(issues).where(and(
      eq(issues.tenantId, actor.tenantId),
      eq(issues.id, issueId),
      eq(issues.rowVersion, scopeVersion),
    ));
    if (!scopedIssue) return false;
    try {
      if (action === 'write') {
        await this.requireWritableProject(actor, scopedIssue.projectId, true);
        return true;
      }
      if (action !== 'query' && action !== 'single' && action !== 'reference' && action !== 'history') return false;
      const issue = await this.getIssue(actor, issueId);
      if (issue.rowVersion !== scopeVersion) return false;
      if (action === 'history') await this.listWorkItemVersions(actor, issueId);
      return true;
    } catch (error) {
      if (error instanceof DomainError) return false;
      throw error;
    }
  }

  async getScenario(actor: Actor, projectId: string, tx?: Transaction): Promise<WorkScenarioView> {
    const { project, membership } = await this.requireProject(actor, projectId, false, tx);
    return { ...project.scenario, projectId, canEdit: membership.role === 'manager' && !project.archived };
  }

  async updateScenario(actor: Actor, projectId: string, input: WorkScenarioUpdateInput): Promise<WorkScenarioView> {
    const parsed = workScenarioUpdateInputSchema.parse(input);
    const result = await tenantTransaction(this.runtime, actor, 'work', 'work.update_scenario', async tx => {
      const { project } = await this.requireWritableProject(actor, projectId, true, tx);
      if (project.scenario.version !== parsed.expectedVersion) {
        throw new DomainError(409, 'WORK_SCENARIO_CHANGED', '项目场景配置已变更，请重新核对当前版本');
      }
      const scenario = { ...parsed.settings, version: project.scenario.version + 1 };
      await tx.update(projects).set({ scenario, rowVersion: sql`${projects.rowVersion} + 1` })
        .where(and(eq(projects.tenantId, actor.tenantId), eq(projects.id, projectId)));
      await this.audit(tx, actor, 'project.scenario_changed', projectId, {
        before: project.scenario, after: scenario, reason: parsed.reason, existingItems: 'retain_pinned_workflow',
      });
      if (project.scenario.preset !== scenario.preset) await this.alignStagesWithPreset(tx, actor.tenantId, projectId, scenario.preset);
      return { ...scenario, projectId, canEdit: true };
    });
    await this.requestManagementScan(actor, projectId, `scenario:${result.version}`);
    return result;
  }

  async migrateIssueWorkflow(actor: Actor, issueId: string, input: IssueWorkflowMigrationInput): Promise<IssueView> {
    const parsed = issueWorkflowMigrationInputSchema.parse(input);
    const result = await tenantTransaction(this.runtime, actor, 'work', 'work.migrate_issue_workflow', async tx => {
      const issue = await this.lockIssue(tx, actor.tenantId, issueId);
      const { project } = await this.requireWritableProject(actor, issue.projectId, true, tx);
      if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已变更，请刷新后重试');
      const workflow = this.captureIssueWorkflow(project, parsed.scenarioVersion);
      if (!['triage', 'backlog'].includes(issue.status) || issue.assigneeId || issue.assignmentStatus
        || issue.actualStartedAt || issue.actualCompletedAt || issue.proposedDueAt || issue.committedDueAt
        || issue.plannedStart || issue.plannedEnd) {
        throw new DomainError(409, 'WORKFLOW_MIGRATION_BLOCKED', '只能显式迁移未开始、未分派且没有安排历史的工作项');
      }
      await this.requireNoArrangementHistory(tx, actor.tenantId, issue.id);
      const [updated] = await tx.update(issues).set({
        workflow, status: issue.status === 'triage' && workflow.preset === 'simple' ? 'backlog' : issue.status,
        rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: new Date().toISOString(),
      }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id))).returning();
      await this.recordStatusChange(tx, actor, issue, updated!);
      await this.audit(tx, actor, 'issue.workflow_migrated', issue.id, {
        before: issue.workflow, after: workflow, previousStatus: issue.status, reason: parsed.reason,
      });
      return (await this.toIssueViews(actor, [updated], await this.authorizedProjectIds(actor), tx))[0]!;
    });
    await this.requestManagementScan(actor, result.projectId, `workflow:${result.id}:${result.rowVersion}`);
    return result;
  }

  async assignSimpleIssue(actor: Actor, issueId: string, input: SimpleIssueAssignmentInput): Promise<IssueView> {
    const parsed = simpleIssueAssignmentInputSchema.parse(input);
    const result = await tenantTransaction(this.runtime, actor, 'work', 'work.assign_simple_issue', async tx => {
      const issue = await this.lockIssue(tx, actor.tenantId, issueId);
      await this.requireWritableProject(actor, issue.projectId, true, tx);
      if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已变更，请刷新后重试');
      if (issue.workflow.preset !== 'simple') throw new DomainError(409, 'STRICT_ASSIGNMENT_REQUIRED', '严格安排必须通过容量提案及批准，不能直接分派');
      if (issue.status !== 'backlog' && issue.status !== 'planned') throw new DomainError(409, 'ISSUE_NOT_ASSIGNABLE', '仅待安排或尚未开始的简洁协作事项可以分派');
      await this.requireNoArrangementHistory(tx, actor.tenantId, issue.id);
      await this.requireRoleHolder(tx, actor.tenantId, issue.projectId, parsed.personId, 'executor', 'appoint', true);
      const [updated] = await tx.update(issues).set({
        status: 'planned', assigneeId: parsed.personId, assignmentStatus: 'pending_ack',
        responseNote: null, rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: new Date().toISOString(),
      }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id))).returning();
      await this.recordStatusChange(tx, actor, issue, updated!);
      await this.audit(tx, actor, 'issue.simple_assigned', issue.id, {
        priorAssigneeId: issue.assigneeId, assigneeId: parsed.personId, reason: parsed.reason, workflow: issue.workflow,
      });
      await this.enqueueNotification(tx, {
        actor, source: issueNotificationSource(issue.id, updated.rowVersion),
        eventKey: `issue:${issue.id}:simple-assignment:${updated.rowVersion}`, kind: 'assignment_pending',
        message: `您有一项待确认协作事项：${issue.title}`, personIds: [parsed.personId],
      });
      return (await this.toIssueViews(actor, [updated], await this.authorizedProjectIds(actor), tx))[0]!;
    });
    await this.requestManagementScan(actor, result.projectId, `assignment:${result.id}:${result.rowVersion}`);
    return result;
  }

  /**
   * Tells the work item's assignee that checks of its linked code started failing. Sent as `actor` (the code
   * connection's creator), so it reaches the assignee unless they are that person.
   */
  async notifyCodeChecksFailed(actor: Actor, issueId: string, checks: string[]): Promise<void> {
    await tenantTransaction(this.runtime, actor, 'work', 'work.code_checks_failed', async tx => {
      const [issue] = await tx.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
      if (!issue?.assigneeId) return;
      await this.enqueueNotification(tx, {
        actor,
        source: issueNotificationSource(issue.id, issue.rowVersion),
        eventKey: `issue:${issue.id}:checks-failed:${checks.join(',').slice(0, 200)}`,
        kind: 'code_checks_failed',
        message: `${issue.key} ${issue.title} 的代码检查失败：${checks.join('、')}`.slice(0, 1000),
        personIds: [issue.assigneeId],
      });
    });
  }

  /** A notification an automation sends about a work item, as the automation's owner. */
  async notifyAutomation(actor: Actor, issueId: string, personIds: string[], message: string, eventKey: string): Promise<void> {
    await tenantTransaction(this.runtime, actor, 'work', 'work.automation_notice', async tx => {
      const [issue] = await tx.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
      if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
      await this.enqueueNotification(tx, {
        actor,
        source: issueNotificationSource(issue.id, issue.rowVersion),
        eventKey: eventKey.slice(0, 300),
        kind: 'automation_notice',
        message: `${message}（${issue.key} ${issue.title}）`.slice(0, 2000),
        personIds,
      });
    });
  }

  /** A message from the actor to people about a work item they can all see; recipients outside the project are refused. */
  async messageAboutIssue(actor: Actor, issueId: string, personIds: string[], message: string): Promise<{ issue: IssueView; recipientNames: string[] }> {
    const issue = await this.getIssue(actor, issueId);
    const members = new Map((await this.listPeople(actor, issue.projectId)).map(person => [person.id, person.name]));
    const outside = personIds.filter(personId => !members.has(personId));
    if (outside.length > 0) throw new DomainError(409, 'RECIPIENT_NOT_MEMBER', '收件人必须是该项目的成员');
    const recipients = [...new Set(personIds)].filter(personId => personId !== actor.personId);
    if (recipients.length === 0) throw new DomainError(400, 'RECIPIENT_REQUIRED', '请至少选择一位其他成员');
    const sender = (await this.listPeople(actor, issue.projectId)).find(person => person.id === actor.personId)?.name ?? '同事';
    await tenantTransaction(this.runtime, actor, 'work', 'work.issue_message', async tx => {
      await this.enqueueNotification(tx, {
        actor,
        source: issueNotificationSource(issue.id, issue.rowVersion),
        eventKey: `issue-message:${randomUUID()}`,
        kind: 'issue_message',
        message: `${sender}：${message}（${issue.key} ${issue.title}）`.slice(0, 2000),
        personIds: recipients,
      });
    });
    return { issue, recipientNames: recipients.map(personId => members.get(personId)!) };
  }

  /** Active labels of the project's library, most used first, for choosing and filtering. */
  async listLabels(actor: Actor, projectId: string): Promise<Array<{ label: string; count: number; color: ProjectStatusColor; description: string; group: string | null }>> {
    await this.requireProject(actor, projectId);
    const library = await this.labelLibraryView(moduleReadDatabase(this.runtime), actor.tenantId, projectId, false);
    return library.labels.filter(label => !label.archived)
      .sort((left, right) => right.issueCount - left.issueCount || left.name.localeCompare(right.name))
      .map(label => ({ label: label.name, count: label.issueCount, color: label.color, description: label.description, group: label.group }));
  }

  async getLabelLibrary(actor: Actor, projectId: string): Promise<ProjectLabelLibraryView> {
    const authorization = await this.requireProject(actor, projectId);
    const canEdit = authorization.membership.role === 'manager' && !authorization.project.archived;
    return this.labelLibraryView(moduleReadDatabase(this.runtime), actor.tenantId, projectId, canEdit);
  }

  async createLabel(actor: Actor, projectId: string, input: ProjectLabelCreateInput): Promise<ProjectLabelLibraryView> {
    const parsed = projectLabelCreateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.create_label', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      await this.assertLabelNameFree(tx, actor.tenantId, projectId, parsed.name, null);
      const { group, ...fields } = parsed;
      const [row] = await tx.insert(projectLabels).values({ tenantId: actor.tenantId, projectId, ...fields, groupName: group }).returning();
      await this.audit(tx, actor, 'label.created', row!.id, { projectId, name: row!.name });
      return this.labelLibraryView(tx, actor.tenantId, projectId, true);
    });
  }

  /** Changes a label; a new name is written onto every work item carrying the label, which updates their versions. */
  async updateLabel(actor: Actor, projectId: string, labelId: string, input: ProjectLabelUpdateInput): Promise<ProjectLabelLibraryView> {
    const { version, ...changes } = projectLabelUpdateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_label', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const label = await this.lockLabel(tx, actor.tenantId, projectId, labelId, version);
      const renamed = changes.name !== undefined && changes.name !== label.name;
      if (renamed && !label.archived) await this.assertLabelNameFree(tx, actor.tenantId, projectId, changes.name!, label.id);
      const { group, ...fields } = changes;
      await tx.update(projectLabels).set({ ...fields, ...(group !== undefined ? { groupName: group } : {}), rowVersion: sql`${projectLabels.rowVersion} + 1` })
        .where(and(eq(projectLabels.tenantId, actor.tenantId), eq(projectLabels.id, label.id)));
      const rewritten = renamed ? await this.rewriteLabel(tx, actor.tenantId, projectId, label.name, changes.name!) : 0;
      await this.audit(tx, actor, 'label.updated', label.id, {
        projectId, before: { name: label.name, color: label.color, description: label.description, group: label.groupName }, after: changes, rewrittenIssues: rewritten,
      });
      return this.labelLibraryView(tx, actor.tenantId, projectId, true);
    });
  }

  /** Stops a label from being chosen; work items keep it under the same name. */
  async archiveLabel(actor: Actor, projectId: string, labelId: string, input: ProjectLabelVersionInput): Promise<ProjectLabelLibraryView> {
    return this.setLabelArchived(actor, projectId, labelId, input, true);
  }

  async restoreLabel(actor: Actor, projectId: string, labelId: string, input: ProjectLabelVersionInput): Promise<ProjectLabelLibraryView> {
    return this.setLabelArchived(actor, projectId, labelId, input, false);
  }

  /** Writes the target's name over the label on every work item, then removes the label from the library. */
  async mergeLabel(actor: Actor, projectId: string, labelId: string, input: ProjectLabelMergeInput): Promise<ProjectLabelLibraryView> {
    const parsed = projectLabelMergeInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.merge_label', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      if (parsed.intoLabelId === labelId) throw new DomainError(409, 'LABEL_MERGE_SELF', '不能把标签合并到它自己');
      const source = await this.lockLabel(tx, actor.tenantId, projectId, labelId, parsed.version);
      const [target] = await tx.select().from(projectLabels).where(and(
        eq(projectLabels.tenantId, actor.tenantId), eq(projectLabels.projectId, projectId), eq(projectLabels.id, parsed.intoLabelId),
      )).for('update');
      if (!target) throw new DomainError(404, 'LABEL_NOT_FOUND', '要合并到的标签不存在或不属于该项目');
      if (target.archived) throw new DomainError(409, 'LABEL_ARCHIVED', `标签「${target.name}」已停用，不能合并到它`);
      const rewritten = await this.rewriteLabel(tx, actor.tenantId, projectId, source.name, target.name);
      await tx.delete(projectLabels).where(and(eq(projectLabels.tenantId, actor.tenantId), eq(projectLabels.id, source.id)));
      await this.audit(tx, actor, 'label.merged', source.id, { projectId, from: source.name, into: target.name, intoLabelId: target.id, rewrittenIssues: rewritten });
      return this.labelLibraryView(tx, actor.tenantId, projectId, true);
    });
  }

  async updateLabelSettings(actor: Actor, projectId: string, input: ProjectLabelSettingsInput): Promise<ProjectLabelLibraryView> {
    const parsed = projectLabelSettingsInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_label_settings', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      await tx.update(projects).set({ freeLabels: parsed.freeLabels }).where(and(eq(projects.tenantId, actor.tenantId), eq(projects.id, projectId)));
      await this.audit(tx, actor, 'label.settings_updated', projectId, parsed);
      return this.labelLibraryView(tx, actor.tenantId, projectId, true);
    });
  }

  /** The project's handler scope and who holds a role on its open work without the matching duty. Managers only. */
  async getHandlerScope(actor: Actor, projectId: string): Promise<ProjectHandlerScopeView> {
    return tenantTransaction(this.runtime, actor, 'work', 'work.get_handler_scope', async tx => {
      const { project } = await this.requireWritableProject(actor, projectId, true, tx);
      return { handlerScope: project.handlerScope, gaps: await this.handlerScopeGaps(tx, actor.tenantId, projectId) };
    });
  }

  /**
   * Sets who may hold the project's work-item roles. Work already in someone's hands stays there; switching to `duty`
   * can give the current role holders the duties they lack in the same step.
   */
  async updateHandlerScope(actor: Actor, projectId: string, input: ProjectHandlerScopeInput): Promise<ProjectHandlerScopeView> {
    const parsed = projectHandlerScopeInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_handler_scope', async tx => {
      const { project } = await this.requireWritableProject(actor, projectId, true, tx);
      const granted: HandlerScopeGapView[] = parsed.handlerScope === 'duty' && parsed.grantMissingDuties
        ? await this.handlerScopeGaps(tx, actor.tenantId, projectId) : [];
      for (const gap of granted) await this.addDuties(tx, actor.tenantId, projectId, gap.personId, gap.duties);
      if (project.handlerScope !== parsed.handlerScope) {
        await tx.update(projects).set({ handlerScope: parsed.handlerScope }).where(and(eq(projects.tenantId, actor.tenantId), eq(projects.id, projectId)));
      }
      await this.audit(tx, actor, 'project.handler_scope_updated', projectId, {
        from: project.handlerScope, to: parsed.handlerScope, grantedDuties: granted.map(gap => ({ personId: gap.personId, duties: gap.duties })),
      });
      return { handlerScope: parsed.handlerScope, gaps: await this.handlerScopeGaps(tx, actor.tenantId, projectId) };
    });
  }

  /** Lets a member take more roles in the project, so a refused appointment can be made right away. Managers only. */
  async addMemberDuties(actor: Actor, projectId: string, input: MemberDutiesAddInput): Promise<Duty[]> {
    const parsed = memberDutiesAddInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.add_member_duties', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const duties = await this.addDuties(tx, actor.tenantId, projectId, parsed.personId, parsed.duties);
      if (!duties) throw new DomainError(404, 'MEMBER_NOT_FOUND', '此人不是本项目的有效成员');
      await this.audit(tx, actor, 'project.member_duties_added', parsed.personId, { projectId, duties: parsed.duties });
      return duties;
    });
  }

  /** Adds duties to a current membership; null when the person has none in force. */
  private async addDuties(tx: Transaction, tenantId: string, projectId: string, personId: string, add: readonly Duty[]): Promise<Duty[] | null> {
    const [row] = await tx.select({ duties: memberships.duties }).from(memberships)
      .innerJoin(roleGrants, currentMembershipGrant(tenantId))
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.projectId, projectId), eq(memberships.personId, personId)))
      .for('update', { of: memberships });
    if (!row) return null;
    const next = duties.filter(duty => row.duties.includes(duty) || add.includes(duty));
    if (next.length === row.duties.length) return row.duties;
    await tx.update(memberships).set({ duties: next, rowVersion: sql`${memberships.rowVersion} + 1` })
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.projectId, projectId), eq(memberships.personId, personId)));
    return next;
  }

  /** Current members holding a role on the project's open work without its duty (the assignee needs `executor`). */
  private async handlerScopeGaps(db: Executor, tenantId: string, projectId: string): Promise<HandlerScopeGapView[]> {
    const open = await db.select({
      assigneeId: issues.assigneeId, reviewerId: issues.reviewerId, testerId: issues.testerId, acceptorId: issues.acceptorId, releaserId: issues.releaserId,
    }).from(issues).where(and(eq(issues.tenantId, tenantId), eq(issues.projectId, projectId), sql`${issues.status} not in ('done', 'cancelled')`));
    const needed = new Map<string, Set<Duty>>();
    const need = (personId: string | null, duty: Duty) => { if (personId) needed.set(personId, (needed.get(personId) ?? new Set()).add(duty)); };
    for (const issue of open) {
      need(issue.assigneeId, 'executor');
      for (const role of appointedIssueRoles) need(issue[`${role}Id`], role);
    }
    if (needed.size === 0) return [];
    const members = await db.select({ personId: memberships.personId, duties: memberships.duties, name: people.name }).from(memberships)
      .innerJoin(people, and(eq(people.tenantId, memberships.tenantId), eq(people.id, memberships.personId), eq(people.active, true)))
      .innerJoin(roleGrants, currentMembershipGrant(tenantId))
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.projectId, projectId), inArray(memberships.personId, [...needed.keys()])));
    return members.flatMap(member => {
      const missing = duties.filter(duty => needed.get(member.personId)!.has(duty) && !member.duties.includes(duty));
      return missing.length > 0 ? [{ personId: member.personId, name: member.name, duties: missing }] : [];
    }).sort((left, right) => left.name.localeCompare(right.name));
  }

  /** Milestones of a project by due date, with progress and risk; any project member may read them. */
  async listMilestones(actor: Actor, projectId: string): Promise<MilestoneView[]> {
    await this.requireProject(actor, projectId);
    return this.milestoneViews(moduleReadDatabase(this.runtime), actor.tenantId, projectId);
  }

  async createMilestone(actor: Actor, projectId: string, input: MilestoneInput): Promise<MilestoneView> {
    const parsed = milestoneInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.create_milestone', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const [row] = await tx.insert(milestones).values({ tenantId: actor.tenantId, projectId, ...parsed }).returning();
      await this.audit(tx, actor, 'milestone.created', row!.id, { projectId, dueDate: row!.dueDate });
      return (await this.milestoneViews(tx, actor.tenantId, projectId)).find(view => view.id === row!.id)!;
    });
  }

  async updateMilestone(actor: Actor, projectId: string, milestoneId: string, input: MilestoneUpdateInput): Promise<MilestoneView> {
    const { version, ...parsed } = milestoneUpdateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_milestone', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const [row] = await tx.update(milestones).set({ ...parsed, rowVersion: sql`${milestones.rowVersion} + 1` }).where(and(
        eq(milestones.tenantId, actor.tenantId), eq(milestones.projectId, projectId), eq(milestones.id, milestoneId), eq(milestones.rowVersion, version),
      )).returning();
      if (!row) throw new DomainError(409, 'MILESTONE_VERSION_CONFLICT', '里程碑不存在或已被其他操作更新，请刷新后重试');
      await this.audit(tx, actor, 'milestone.updated', milestoneId, { projectId, version, status: row.status, dueDate: row.dueDate });
      return (await this.milestoneViews(tx, actor.tenantId, projectId)).find(view => view.id === milestoneId)!;
    });
  }

  private async milestoneViews(db: Executor | ReturnType<typeof moduleReadDatabase>, tenantId: string, projectId: string): Promise<MilestoneView[]> {
    const rows = await db.select().from(milestones)
      .where(and(eq(milestones.tenantId, tenantId), eq(milestones.projectId, projectId)))
      .orderBy(asc(milestones.dueDate), asc(milestones.name));
    if (rows.length === 0) return [];
    const counts = await db.select({
      milestoneId: issues.milestoneId,
      total: sql<number>`count(*) filter (where ${issues.status} <> 'cancelled')`,
      done: sql<number>`count(*) filter (where ${issues.status} = 'done')`,
    }).from(issues).where(and(eq(issues.tenantId, tenantId), eq(issues.projectId, projectId), inArray(issues.milestoneId, rows.map(row => row.id))))
      .groupBy(issues.milestoneId);
    const byId = new Map(counts.map(row => [row.milestoneId, { total: Number(row.total), done: Number(row.done) }]));
    const today = this.shanghaiDate(new Date().toISOString());
    const soon = this.shanghaiDate(new Date(Date.now() + 7 * 86_400_000).toISOString());
    return rows.map(row => {
      const { total, done } = byId.get(row.id) ?? { total: 0, done: 0 };
      const open = total - done;
      const risk: MilestoneView['risk'] = row.status !== 'open' ? 'closed'
        : open > 0 && row.dueDate < today ? 'overdue'
          : open > 0 && row.dueDate <= soon && done < total * 0.8 ? 'at_risk'
            : 'on_track';
      return {
        id: row.id, projectId: row.projectId, name: row.name, description: row.description, dueDate: row.dueDate, status: row.status,
        rowVersion: row.rowVersion, totalIssues: total, doneIssues: done, openIssues: open, risk,
      };
    });
  }

  private async requireOpenMilestone(tx: Transaction, tenantId: string, projectId: string, milestoneId: string): Promise<void> {
    const [milestone] = await tx.select({ status: milestones.status }).from(milestones).where(and(
      eq(milestones.tenantId, tenantId), eq(milestones.projectId, projectId), eq(milestones.id, milestoneId),
    ));
    if (milestone?.status !== 'open') throw new DomainError(400, 'MILESTONE_UNAVAILABLE', '里程碑不存在、不属于该项目或已关闭');
  }

  /** Modules of a project, active first; any project member may read them. */
  async listModules(actor: Actor, projectId: string): Promise<ProjectModuleView[]> {
    await this.requireProject(actor, projectId);
    return this.moduleViews(moduleReadDatabase(this.runtime), actor.tenantId, projectId);
  }

  async createModule(actor: Actor, projectId: string, input: ProjectModuleInput): Promise<ProjectModuleView> {
    const parsed = projectModuleInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.create_module', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      await this.assertModulePeople(tx, actor.tenantId, projectId, parsed.ownerId, parsed.reviewerId);
      const [row] = await tx.insert(projectModules).values({ tenantId: actor.tenantId, projectId, ...parsed })
        .onConflictDoNothing({ target: [projectModules.tenantId, projectModules.projectId, projectModules.name] }).returning();
      if (!row) throw new DomainError(409, 'MODULE_NAME_TAKEN', `项目中已有名为“${parsed.name}”的模块`);
      await this.audit(tx, actor, 'module.created', row.id, { projectId, name: row.name });
      return (await this.moduleViews(tx, actor.tenantId, projectId)).find(view => view.id === row.id)!;
    });
  }

  async updateModule(actor: Actor, projectId: string, moduleId: string, input: ProjectModuleUpdateInput): Promise<ProjectModuleView> {
    const { version, ...parsed } = projectModuleUpdateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_module', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      await this.assertModulePeople(tx, actor.tenantId, projectId, parsed.ownerId, parsed.reviewerId);
      const [taken] = await tx.select({ id: projectModules.id }).from(projectModules).where(and(
        eq(projectModules.tenantId, actor.tenantId), eq(projectModules.projectId, projectId), eq(projectModules.name, parsed.name),
      ));
      if (taken && taken.id !== moduleId) throw new DomainError(409, 'MODULE_NAME_TAKEN', `项目中已有名为“${parsed.name}”的模块`);
      const [row] = await tx.update(projectModules).set({ ...parsed, rowVersion: sql`${projectModules.rowVersion} + 1` }).where(and(
        eq(projectModules.tenantId, actor.tenantId), eq(projectModules.projectId, projectId), eq(projectModules.id, moduleId),
        eq(projectModules.rowVersion, version),
      )).returning();
      if (!row) throw new DomainError(409, 'MODULE_VERSION_CONFLICT', '模块不存在或已被其他操作更新，请刷新后重试');
      await this.audit(tx, actor, 'module.updated', moduleId, { projectId, version, archived: row.archived });
      return (await this.moduleViews(tx, actor.tenantId, projectId)).find(view => view.id === moduleId)!;
    });
  }

  private async moduleViews(db: Executor | ReturnType<typeof moduleReadDatabase>, tenantId: string, projectId: string): Promise<ProjectModuleView[]> {
    const rows = await db.select().from(projectModules)
      .where(and(eq(projectModules.tenantId, tenantId), eq(projectModules.projectId, projectId)))
      .orderBy(asc(projectModules.archived), asc(projectModules.name));
    if (rows.length === 0) return [];
    const personIds = [...new Set(rows.flatMap(row => [row.ownerId, row.reviewerId].filter((id): id is string => Boolean(id))))];
    const [names, counts] = await Promise.all([
      personIds.length === 0 ? [] : db.select({ id: people.id, name: people.name }).from(people)
        .where(and(eq(people.tenantId, tenantId), inArray(people.id, personIds))),
      db.select({ moduleId: issues.moduleId, total: sql<number>`count(*)` }).from(issues).where(and(
        eq(issues.tenantId, tenantId), eq(issues.projectId, projectId), sql`${issues.status} not in ('done', 'cancelled')`,
      )).groupBy(issues.moduleId),
    ]);
    const nameById = new Map(names.map(row => [row.id, row.name]));
    const openById = new Map(counts.map(row => [row.moduleId, Number(row.total)]));
    return rows.map(row => ({
      id: row.id, projectId: row.projectId, name: row.name, description: row.description,
      ownerId: row.ownerId, ownerName: row.ownerId ? nameById.get(row.ownerId) ?? null : null,
      reviewerId: row.reviewerId, reviewerName: row.reviewerId ? nameById.get(row.reviewerId) ?? null : null,
      repoPaths: row.repoPaths, archived: row.archived, rowVersion: row.rowVersion, openIssueCount: openById.get(row.id) ?? 0,
    }));
  }

  private async requireActiveModule(tx: Transaction, tenantId: string, projectId: string, moduleId: string) {
    const [module] = await tx.select().from(projectModules).where(and(
      eq(projectModules.tenantId, tenantId), eq(projectModules.projectId, projectId), eq(projectModules.id, moduleId),
    ));
    if (!module || module.archived) throw new DomainError(400, 'MODULE_UNAVAILABLE', '模块不存在、不属于该项目或已停用');
    return module;
  }

  /** The owner must be an active project member; the default reviewer must be able to review in this project. */
  private async assertModulePeople(tx: Transaction, tenantId: string, projectId: string, ownerId: string | null, reviewerId: string | null): Promise<void> {
    if (ownerId) {
      const [member] = await tx.select({ personId: memberships.personId }).from(memberships)
        .innerJoin(people, and(eq(people.tenantId, memberships.tenantId), eq(people.id, memberships.personId), eq(people.active, true)))
        .innerJoin(roleGrants, currentMembershipGrant(tenantId))
        .where(and(eq(memberships.tenantId, tenantId), eq(memberships.projectId, projectId), eq(memberships.personId, ownerId)));
      if (!member) throw new DomainError(400, 'MODULE_PERSON_NOT_MEMBER', '模块负责人必须是项目的在职成员');
    }
    if (reviewerId) await this.requireRoleHolder(tx, tenantId, projectId, reviewerId, 'reviewer', 'appoint', true);
  }

  async createIssue(actor: Actor, projectId: string, input: IssueInput): Promise<IssueView> {
    const parsed = issueInputSchema.parse(input);
    const created = await tenantTransaction(this.runtime, actor, 'work', 'work.create_issue', async tx => {
      const authorization = await this.requireWritableProject(actor, projectId, false, tx);
      const workflow = this.captureIssueWorkflow(authorization.project, parsed.scenarioVersion);
      const manager = authorization.membership.role === 'manager';
      const stage = await this.creationStage(tx, actor.tenantId, projectId, workflow, parsed.stage, manager);
      if (!manager && appointedIssueRoles.some(role => parsed[`${role}Id`] !== null && parsed[`${role}Id`] !== actor.personId)) {
        throw new DomainError(403, 'ISSUE_CREATE_ASSIGNMENT_RESTRICTED', '项目成员新建工作项时，评审、测试、验收、发布等角色只能填自己或留空；由谁来做由项目管理员安排');
      }
      if (!manager && parsed.collaboratorIds.some(personId => personId !== actor.personId)) {
        throw new DomainError(403, 'ISSUE_CREATE_ASSIGNMENT_RESTRICTED', '项目成员新建工作项时，协作人只能填自己或留空；请谁协作由项目管理员安排');
      }
      await this.assertCollaboratorsEligible(tx, actor.tenantId, projectId, parsed.collaboratorIds, []);
      await this.assertPriorityEnabled(tx, actor.tenantId, projectId, parsed.priority);
      await this.assertKindEnabled(tx, actor.tenantId, projectId, parsed.kind);
      const module = parsed.moduleId ? await this.requireActiveModule(tx, actor.tenantId, projectId, parsed.moduleId) : null;
      const reviewerId = parsed.reviewerId ?? module?.reviewerId ?? null;
      await this.assertIssueRolesEligible(tx, actor.tenantId, projectId, { ...parsed, reviewerId }, manager);
      if (parsed.milestoneId) await this.requireOpenMilestone(tx, actor.tenantId, projectId, parsed.milestoneId);
      const mentioned = await this.newDescriptionMentions(tx, actor, projectId, [parsed.body, parsed.acceptance], []);
      if (parsed.parentId) {
        await this.lockIssueTree(tx, actor.tenantId, projectId);
        await this.requireParentCandidate(tx, actor.tenantId, projectId, parsed.parentId);
      }
      const [issue] = await tx.insert(issues).values({
        parentId: parsed.parentId,
        moduleId: module?.id ?? null,
        milestoneId: parsed.milestoneId,
        labels: await this.resolveLabels(tx, actor.tenantId, projectId, parsed.labels, []),
        id: randomUUID(), tenantId: actor.tenantId, projectId: authorization.project.id, teamId: authorization.project.teamId,
        title: parsed.title, body: parsed.body, acceptance: parsed.acceptance, ownerId: actor.personId, priority: parsed.priority, kind: parsed.kind,
        severity: severityFor(parsed.kind, parsed.severity, null),
        estimateHours: parsed.estimateHours, targetDate: parsed.targetDate, reviewerId, testerId: parsed.testerId, acceptorId: parsed.acceptorId,
        releaserId: parsed.releaserId, status: stage, assigneeId: null, assignmentStatus: null,
        collaboratorIds: parsed.collaboratorIds,
        workflow,
      }).returning().catch(error => { throw hierarchyError(error) ?? error; });
      await this.recordStatusChange(tx, actor, null, issue!);
      await this.audit(tx, actor, 'issue.created', issue!.id, { projectId, stage, ...(parsed.parentId ? { parentId: parsed.parentId } : {}) });
      await this.notifyNewCollaborators(tx, actor, issue!, []);
      await this.tellMentioned(tx, actor, issue!, mentioned);
      return (await this.toIssueViews(actor, [issue], await this.authorizedProjectIds(actor), tx))[0]!;
    });
    await this.requestManagementScan(actor, projectId, `issue:${created.id}:created:${created.rowVersion}`);
    return created;
  }

  async updateIssue(actor: Actor, issueId: string, input: IssueUpdateInput): Promise<IssueView> {
    const parsed = issueUpdateInputSchema.parse(input);
    const updatedIssue = await tenantTransaction(this.runtime, actor, 'work', 'work.update_issue', async tx => {
      const [issue] = await tx.select().from(issues).where(and(
        eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId),
      )).for('update');
      if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
      await this.requireWritableProject(actor, issue.projectId, true, tx);
      assertIssueNotFrozen(issue);
      if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      await this.assertIssueValuesAllowed(tx, actor, issue, parsed);
      const mentioned = await this.newDescriptionMentions(tx, actor, issue.projectId,
        [parsed.body ?? issue.body, parsed.acceptance ?? issue.acceptance], [issue.body, issue.acceptance]);
      const [updated] = await tx.update(issues).set({
        moduleId: parsed.moduleId === undefined ? issue.moduleId : parsed.moduleId,
        milestoneId: parsed.milestoneId === undefined ? issue.milestoneId : parsed.milestoneId,
        labels: parsed.labels ? await this.resolveLabels(tx, actor.tenantId, issue.projectId, parsed.labels, issue.labels) : issue.labels,
        title: parsed.title ?? issue.title, body: parsed.body ?? issue.body, acceptance: parsed.acceptance ?? issue.acceptance,
        priority: parsed.priority ?? issue.priority, kind: parsed.kind ?? issue.kind,
        severity: severityFor(parsed.kind ?? issue.kind, parsed.severity, issue.severity),
        estimateHours: parsed.estimateHours === undefined ? issue.estimateHours : parsed.estimateHours,
        targetDate: parsed.targetDate === undefined ? issue.targetDate : parsed.targetDate,
        reviewerId: parsed.reviewerId === undefined ? issue.reviewerId : parsed.reviewerId,
        testerId: parsed.testerId === undefined ? issue.testerId : parsed.testerId,
        acceptorId: parsed.acceptorId === undefined ? issue.acceptorId : parsed.acceptorId,
        releaserId: parsed.releaserId === undefined ? issue.releaserId : parsed.releaserId,
        collaboratorIds: parsed.collaboratorIds ?? issue.collaboratorIds,
        rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: new Date().toISOString(),
      }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId), eq(issues.rowVersion, parsed.version))).returning();
      if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      await this.audit(tx, actor, 'issue.updated', issueId, { version: parsed.version });
      await this.notifyNewCollaborators(tx, actor, updated, issue.collaboratorIds);
      await this.tellMentioned(tx, actor, updated, mentioned);
      if (updated.priority === 'urgent' && issue.priority !== 'urgent' && updated.assigneeId && updated.assigneeId !== actor.personId) {
        await this.enqueueNotification(tx, {
          actor,
          source: issueNotificationSource(issue.id, updated.rowVersion),
          eventKey: `issue:${issue.id}:urgent:${updated.rowVersion}`,
          kind: 'issue_urgent',
          message: `${updated.key} ${updated.title} 已被标为紧急`,
          personIds: [updated.assigneeId],
        });
      }
      return (await this.toIssueViews(actor, [updated], await this.authorizedProjectIds(actor), tx))[0]!;
    });
    await this.requestManagementScan(actor, updatedIssue.projectId, `issue:${updatedIssue.id}:updated:${updatedIssue.rowVersion}`);
    return updatedIssue;
  }

  /** Whether the changed values are allowed now, as `updateIssue` checks them before writing. */
  private async assertIssueValuesAllowed(tx: Transaction, actor: Actor, issue: IssueRecord, parsed: IssueUpdateInput): Promise<void> {
    // Only project managers update work items (both callers require it).
    await this.assertIssueRolesEligible(tx, actor.tenantId, issue.projectId, parsed, true);
    if (parsed.collaboratorIds) await this.assertCollaboratorsEligible(tx, actor.tenantId, issue.projectId, parsed.collaboratorIds, issue.collaboratorIds);
    if (parsed.priority && parsed.priority !== issue.priority) await this.assertPriorityEnabled(tx, actor.tenantId, issue.projectId, parsed.priority);
    if (parsed.kind && parsed.kind !== issue.kind) await this.assertKindEnabled(tx, actor.tenantId, issue.projectId, parsed.kind);
    if (parsed.moduleId && parsed.moduleId !== issue.moduleId) await this.requireActiveModule(tx, actor.tenantId, issue.projectId, parsed.moduleId);
    if (parsed.milestoneId && parsed.milestoneId !== issue.milestoneId) await this.requireOpenMilestone(tx, actor.tenantId, issue.projectId, parsed.milestoneId);
  }

  /**
   * Throws what `updateIssue` would refuse the change for (who may make it, and its values), without the version check.
   * Adding a free label writes it to the project's library, so callers that must change nothing run this in a
   * transaction they roll back (an automation dry run does).
   */
  async checkIssueUpdate(actor: Actor, issueId: string, input: Omit<IssueUpdateInput, 'version'>): Promise<void> {
    const parsed = issueUpdateInputSchema.parse({ ...input, version: 1 });
    await tenantTransaction(this.runtime, actor, 'work', 'work.check_issue_update', async tx => {
      const [issue] = await tx.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
      if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
      await this.requireWritableProject(actor, issue.projectId, true, tx);
      assertIssueNotFrozen(issue);
      await this.assertIssueValuesAllowed(tx, actor, issue, parsed);
      if (parsed.labels) await this.resolveLabels(tx, actor.tenantId, issue.projectId, parsed.labels, issue.labels);
    });
  }

  /**
   * Puts an issue under another one of its project, or with `parentId: null` takes it out from under its parent. Who
   * may do it is who may edit the issue. The database keeps the tree within three levels and free of cycles.
   */
  async setParent(actor: Actor, issueId: string, input: SetIssueParentInput): Promise<IssueView> {
    const parsed = setIssueParentInputSchema.parse(input);
    const moved = await tenantTransaction(this.runtime, actor, 'work', 'work.set_parent', async tx => {
      const [located] = await tx.select({ projectId: issues.projectId }).from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
      if (!located) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
      await this.lockIssueTree(tx, actor.tenantId, located.projectId);
      const issue = await this.lockIssue(tx, actor.tenantId, issueId);
      await this.requireWritableProject(actor, issue.projectId, true, tx);
      if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      if (parsed.parentId === issue.parentId) return (await this.toIssueViews(actor, [issue], await this.authorizedProjectIds(actor), tx))[0]!;
      if (parsed.parentId) await this.requireParentCandidate(tx, actor.tenantId, issue.projectId, parsed.parentId);
      // Taking an item from under a frozen parent changes the parent's children too.
      if (issue.parentId) await assertIssuesNotFrozen(tx, actor.tenantId, [issue.parentId]);
      const [updated] = await tx.update(issues).set({
        parentId: parsed.parentId, rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: new Date().toISOString(),
      }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId), eq(issues.rowVersion, parsed.version)))
        .returning().catch(error => { throw hierarchyError(error) ?? error; });
      if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      await this.audit(tx, actor, 'issue.parent_set', issueId, { from: issue.parentId, to: parsed.parentId, version: parsed.version });
      return (await this.toIssueViews(actor, [updated], await this.authorizedProjectIds(actor), tx))[0]!;
    });
    await this.requestManagementScan(actor, moved.projectId, `issue:${moved.id}:parent:${moved.rowVersion}`);
    return moved;
  }

  /** The direct children of an issue in the order they were created; whoever can read the issue can read them. */
  async listChildren(actor: Actor, issueId: string): Promise<IssueView[]> {
    const parent = await this.getIssue(actor, issueId);
    const rows = await moduleReadDatabase(this.runtime).select().from(issues)
      .where(and(eq(issues.tenantId, actor.tenantId), eq(issues.projectId, parent.projectId), eq(issues.parentId, issueId)))
      .orderBy(asc(issues.number)).limit(200);
    return this.toIssueViews(actor, rows, await this.authorizedProjectIds(actor));
  }

  /**
   * Issues of a project by display key, each with how many levels it already sits at (1 for a top-level item), for
   * imports that name a parent.
   */
  async issueLevelsByKey(actor: Actor, projectId: string, keys: string[]): Promise<Map<string, { id: string; level: number }>> {
    await this.requireProject(actor, projectId);
    const wanted = [...new Set(keys.map(key => key.trim().toUpperCase()).filter(Boolean))];
    if (wanted.length === 0) return new Map();
    const db = moduleReadDatabase(this.runtime);
    const rows = await db.execute<{ key: string; id: string; level: number }>(sql`
      with recursive found as (
        select id, upper(key) as key, parent_id from issues
        where tenant_id = ${actor.tenantId} and project_id = ${projectId} and upper(key) in (${sql.join(wanted.map(key => sql`${key}`), sql`, `)})
      ), up(key, id, parent_id, level) as (
        select key, id, parent_id, 1 from found
        union all
        select up.key, up.id, i.parent_id, up.level + 1 from up join issues i on i.tenant_id = ${actor.tenantId} and i.id = up.parent_id
        where up.level < 4
      )
      select key, id, max(level)::int as level from up group by key, id
    `);
    return new Map(rows.rows.map(row => [row.key, { id: row.id, level: Number(row.level) }]));
  }

  /**
   * The lock the tree guard (migration 0094) takes, taken before any row lock: two moves that each hold one of the
   * rows the other needs would otherwise deadlock instead of one of them being refused.
   */
  private async lockIssueTree(tx: Transaction, tenantId: string, projectId: string): Promise<void> {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`issue_tree:${tenantId}:${projectId}`}, 0))`);
  }

  /** A parent named for an issue of `projectId`: it has to exist and belong to the same project. */
  private async requireParentCandidate(tx: Transaction, tenantId: string, projectId: string, parentId: string): Promise<IssueRecord> {
    const [parent] = await tx.select().from(issues).where(and(eq(issues.tenantId, tenantId), eq(issues.id, parentId)));
    if (!parent) throw new DomainError(404, 'ISSUE_PARENT_NOT_FOUND', '父项不存在');
    if (parent.projectId !== projectId) throw new DomainError(409, 'ISSUE_PARENT_PROJECT_MISMATCH', '父项必须是同一项目中的工作项');
    assertIssueNotFrozen(parent);
    return parent;
  }

  /** Cancels the unfinished items under an issue, every level of them, each as its own cancellation. */
  private async cancelOpenDescendants(
    tx: Transaction, actor: Actor, root: IssueRecord, run: { id: string; token: string } | undefined, via: StatusChangeVia, cancellation: IssueCancellationInput,
    undoCreate: boolean,
  ): Promise<number> {
    const open: IssueRecord[] = [];
    let level = [root.id];
    for (let depth = 0; depth < 3 && level.length > 0; depth += 1) {
      const children = await tx.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), inArray(issues.parentId, level)));
      open.push(...children.filter(child => child.status !== 'done' && child.status !== 'cancelled'));
      level = children.map(child => child.id);
    }
    // Each child is terminated for its parent's sake: the reason says so, with the parent's own reason alongside.
    const note = `随父项 ${root.key} 一并终止（父项原因：${issueCancelReasonLabels[cancellation.reason]}${cancellation.note ? `，${cancellation.note}` : ''}）`.slice(0, 500);
    for (const child of open.reverse()) {
      await this.transitionIssue(actor, child.id, { version: child.rowVersion, status: 'cancelled', cancellation: { reason: 'other', note } }, run, via, { undoCreate });
    }
    return open.length;
  }

  /**
   * `rule` names the status rule making the move: it acts for the project, so who the actor is no longer matters
   * (assignee, handler), while every other gate still applies; the name is the status history note.
   */
  async transitionIssue(
    actor: Actor, issueId: string, input: TransitionInput, run?: { id: string; token: string }, via: StatusChangeVia = run ? 'agent' : 'ui',
    options: { rule?: string; undoCreate?: boolean } = {},
  ): Promise<IssueView> {
    const parsed = transitionInputSchema.parse(input);
    const transition = () => tenantTransaction(this.runtime, actor, 'work', 'work.transition_issue', async tx => {
      const issue = await this.lockIssue(tx, actor.tenantId, issueId);
      if (run) await this.assertWritableRun(tx, actor, issue.projectId, run);
      const authorization = await this.requireWritableProject(actor, issue.projectId, false, tx);
      if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      const target = await this.targetStatus(tx, actor.tenantId, issue.projectId, parsed.status, parsed.statusId);
      const now = new Date().toISOString();
      const manager = authorization.membership.role === 'manager';
      const simple = issue.workflow.preset === 'simple';
      const byRule = options.rule !== undefined;
      // Whether this move exists from here and the actor may make it; the conditions of the move come after.
      if (parsed.status === 'active') {
        if (issue.status !== 'planned' || !(byRule ? issue.assigneeId : issue.assigneeId === actor.personId) || issue.assignmentStatus !== 'accepted') {
          throw new DomainError(409, 'INVALID_ISSUE_TRANSITION', '只有已确认负责人可以开始已计划的工作项');
        }
      } else if (parsed.status === 'review') {
        // Simple work never enters review; that is one of the move's conditions.
        const executor = issue.assigneeId === actor.personId && issue.assignmentStatus === 'accepted';
        const allowed = byRule ? Boolean(issue.assigneeId) && issue.assignmentStatus === 'accepted' : executor || issue.handlerId === actor.personId;
        if (!simple && (issue.status !== 'active' || !allowed)) {
          throw new DomainError(409, 'INVALID_ISSUE_TRANSITION', byRule ? '工作项不在进行中或负责人尚未确认，不能提交验收' : '只有当前负责人或当前处理人可以提交验收');
        }
      } else if (byRule) {
        throw new DomainError(409, 'RULE_TARGET_INVALID', '状态规则只能推进到进行中或待验收');
      } else if (parsed.status === 'backlog') {
        if (issue.status !== 'triage') throw new DomainError(409, 'INVALID_ISSUE_TRANSITION', '只有待分诊的工作项可以转入待规划');
        if (!manager) throw new DomainError(403, 'MANAGER_ROLE_REQUIRED', '仅项目管理员可以完成分诊');
      } else if (parsed.status === 'done') {
        if (simple) {
          const executor = issue.assigneeId === actor.personId && issue.assignmentStatus === 'accepted';
          if (issue.status !== 'active' || !(executor || issue.handlerId === actor.personId)) {
            throw new DomainError(403, 'ISSUE_ASSIGNEE_COMPLETION_REQUIRED', '只有已确认的当前负责人或当前处理人可以完成进行中的协作事项');
          }
        } else if (issue.status !== 'review') {
          throw new DomainError(403, 'ISSUE_ACCEPTANCE_REQUIRED', '仅指定验收人或项目管理员可以完成审核中的工作项');
        }
      } else {
        // Undoing a creation takes back the creator's own item while nothing else has touched it.
        const undoingOwnCreation = options.undoCreate === true && issue.ownerId === actor.personId && !issue.assigneeId
          && (issue.status === 'triage' || issue.status === 'backlog');
        if ((!manager && !undoingOwnCreation) || issue.status === 'done' || issue.status === 'cancelled') {
          throw new DomainError(403, 'MANAGER_ROLE_REQUIRED', '仅项目管理员可以取消未结束的工作项');
        }
      }
      const plan = await this.planHandoff(tx, actor, issue, target, parsed.handoff, null, via, manager);
      const check = await this.checkTransition(tx, actor, issue, { status: target, manager, input: { handoff: parsed.handoff, note: null, via } });
      if (!check.allowed) throw transitionBlockedError(check.blockers);
      if (parsed.status === 'done' && !simple) {
        // Records the acceptance of linked code under its lock; the check above judged the same evidence.
        await enforceCodeCompletion(tx, actor, issue);
        await this.releaseAllocation(tx, actor.tenantId, issue.id);
      } else if (parsed.status === 'cancelled') {
        if (parsed.cascadeChildren) await this.cancelOpenDescendants(tx, actor, issue, run, via, parsed.cancellation!, options.undoCreate === true);
        await this.releaseAllocation(tx, actor.tenantId, issue.id);
        await tx.update(issueCommitments).set({ state: 'cancelled' }).where(and(
          eq(issueCommitments.tenantId, actor.tenantId),
          eq(issueCommitments.issueId, issue.id),
          inArray(issueCommitments.state, ['pending_ack', 'committed', 'conflicted']),
        ));
      }
      const [updated] = await tx.update(issues).set({
        status: parsed.status, statusId: target.id, ...plan.roles,
        actualStartedAt: parsed.status === 'active' ? (issue.actualStartedAt ?? now) : issue.actualStartedAt,
        actualCompletedAt: parsed.status === 'done' ? now : issue.actualCompletedAt,
        rowVersion: sql`${issues.rowVersion} + 1`,
        updatedAt: now,
      }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id), eq(issues.rowVersion, parsed.version))).returning();
      if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      // A termination's explanation leads the note; a note the cancelled status asks for follows it.
      const cancelNote = parsed.cancellation?.note ?? null;
      const note = [cancelNote, plan.note ?? options.rule ?? null].filter((part): part is string => Boolean(part)).join('；') || null;
      await this.recordStatusChange(tx, actor, issue, updated, { via, runId: run?.id ?? null, cancelReason: parsed.cancellation?.reason ?? null }, note, plan.fields);
      await this.audit(tx, actor, 'issue.transitioned', issue.id, {
        from: issue.status, to: parsed.status, version: parsed.version, ...(byRule ? { rule: options.rule } : {}),
        ...(parsed.cancellation ? { cancelReason: parsed.cancellation.reason } : {}),
      });
      if (parsed.status === 'review') {
        await this.enqueueNotification(tx, {
          actor,
          source: issueNotificationSource(issue.id, updated.rowVersion),
          eventKey: `issue:${issue.id}:review:${updated.rowVersion}`,
          kind: 'issue_review_pending',
          message: `${issue.title} 已提交验收`,
          personIds: [updated.reviewerId, updated.acceptorId].filter((personId): personId is string => personId !== null),
          // The acceptor can accept straight from the Feishu card.
          ...(updated.acceptorId && updated.workflow.preset === 'strict' ? { actionByPerson: { [updated.acceptorId]: 'accept_review' } } : {}),
        });
      }
      await this.notifyHandoff(tx, actor, issue, updated, target, plan.note, parsed.status === 'review' ? [updated.reviewerId, updated.acceptorId] : []);
      return (await this.toIssueViews(actor, [updated], await this.authorizedProjectIds(actor), tx))[0]!;
    });
    const transitioned = parsed.status === 'done'
      ? await withTenantInvocation(this.runtime, actor, 'work', 'work.transition_issue.code_refresh', async () => {
        await refreshCodeReviewForCompletion(this.runtime, this, actor, issueId, parsed.version);
        return transition();
      })
      : await transition();
    await this.requestManagementScan(actor, transitioned.projectId, `issue:${transitioned.id}:transition:${transitioned.rowVersion}`);
    return transitioned;
  }

  async blockIssue(actor: Actor, issueId: string, input: BlockInput): Promise<IssueView> {
    const parsed = blockInputSchema.parse(input);
    const blocked = await tenantTransaction(this.runtime, actor, 'work', 'work.block_issue', async tx => {
      const issue = await this.lockIssue(tx, actor.tenantId, issueId);
      const authorization = await this.requireWritableProject(actor, issue.projectId, false, tx);
      if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      if (issue.status === 'done' || issue.status === 'cancelled') throw new DomainError(409, 'ISSUE_CLOSED', '已结束的工作项不能更新阻塞状态');
      if (authorization.membership.role !== 'manager' && issue.assigneeId !== actor.personId) {
        throw new DomainError(403, 'ISSUE_UPDATE_DENIED', '仅负责人或项目管理员可以更新阻塞状态');
      }
      const [updated] = await tx.update(issues).set({
        blockedReason: parsed.reason, rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: new Date().toISOString(),
      }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id), eq(issues.rowVersion, parsed.version))).returning();
      if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      await this.audit(tx, actor, parsed.reason ? 'issue.blocked' : 'issue.unblocked', issue.id, { reason: parsed.reason });
      if (parsed.reason) {
        await this.enqueueNotification(tx, {
          actor,
          source: issueNotificationSource(issue.id, updated.rowVersion),
          eventKey: `issue:${issue.id}:blocked:${updated.rowVersion}`,
          kind: 'issue_blocked',
          message: `${issue.title} 已标记阻塞：${parsed.reason}`,
          personIds: await this.directManagerIds(tx, actor.tenantId, issue.projectId),
        });
      }
      return (await this.toIssueViews(actor, [updated], await this.authorizedProjectIds(actor), tx))[0]!;
    });
    await this.requestManagementScan(actor, blocked.projectId, `issue:${blocked.id}:block:${blocked.rowVersion}`);
    return blocked;
  }

  async returnIssue(actor: Actor, issueId: string, input: ReturnInput): Promise<IssueView> {
    const parsed = returnInputSchema.parse(input);
    const returned = await tenantTransaction(this.runtime, actor, 'work', 'work.return_issue', async tx => {
      const issue = await this.lockIssue(tx, actor.tenantId, issueId);
      const authorization = await this.requireWritableProject(actor, issue.projectId, false, tx);
      if (issue.status !== 'review') throw new DomainError(409, 'INVALID_ISSUE_TRANSITION', '仅审核中的工作项可以退回');
      if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      if (authorization.membership.role !== 'manager' && issue.reviewerId !== actor.personId && issue.acceptorId !== actor.personId) {
        throw new DomainError(403, 'REVIEWER_REQUIRED', '仅指定审核/验收人或项目管理员可以退回工作项');
      }
      if (parsed.statusId && (await this.requireActiveStatus(tx, actor.tenantId, issue.projectId, parsed.statusId)).stage !== 'active') {
        throw new DomainError(409, 'STATUS_STAGE_MISMATCH', '退回只能进入进行中阶段的状态');
      }
      const target = await this.targetStatus(tx, actor.tenantId, issue.projectId, 'active', parsed.statusId);
      const plan = await this.planHandoff(tx, actor, issue, target, parsed.handoff, parsed.reason, 'ui', authorization.membership.role === 'manager');
      const check = await this.checkTransition(tx, actor, issue, {
        status: target, manager: authorization.membership.role === 'manager', input: { handoff: parsed.handoff, note: parsed.reason, via: 'ui' },
      });
      if (!check.allowed) throw transitionBlockedError(check.blockers);
      const [updated] = await tx.update(issues).set({
        status: 'active', statusId: target.id, ...plan.roles, responseNote: parsed.reason, rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: new Date().toISOString(),
      }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id), eq(issues.rowVersion, parsed.version))).returning();
      if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      await this.recordStatusChange(tx, actor, issue, updated, { sentBack: true }, parsed.reason, plan.fields);
      await this.audit(tx, actor, 'issue.returned', issue.id, { reason: parsed.reason });
      if (updated.assigneeId) {
        await this.enqueueNotification(tx, {
          actor,
          source: issueNotificationSource(issue.id, updated.rowVersion),
          eventKey: `issue:${issue.id}:returned:${updated.rowVersion}`,
          kind: 'issue_returned',
          message: `${issue.title} 已被退回：${parsed.reason}`,
          personIds: [updated.assigneeId],
        });
      }
      await this.notifyHandoff(tx, actor, issue, updated, target, parsed.reason, [updated.assigneeId]);
      return (await this.toIssueViews(actor, [updated], await this.authorizedProjectIds(actor), tx))[0]!;
    });
    await this.requestManagementScan(actor, returned.projectId, `issue:${returned.id}:returned:${returned.rowVersion}`);
    return returned;
  }

  /**
   * Freezes an issue (project managers only): it stays visible, but until it is unfrozen every write except comments
   * is refused with `ISSUE_FROZEN`.
   */
  async freezeIssue(actor: Actor, issueId: string, input: IssueFreezeInput): Promise<IssueView> {
    const parsed = issueFreezeInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.freeze_issue', async tx => {
      const issue = await this.lockIssue(tx, actor.tenantId, issueId, { frozen: 'allow' });
      await this.requireWritableProject(actor, issue.projectId, true, tx);
      if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      if (issue.frozenAt) throw new DomainError(409, 'ISSUE_ALREADY_FROZEN', '工作项已经冻结');
      const now = new Date().toISOString();
      const [updated] = await tx.update(issues).set({
        frozenAt: now, frozenBy: actor.personId, frozenReason: parsed.reason, rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: now,
      }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id), eq(issues.rowVersion, parsed.version))).returning();
      if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      await this.audit(tx, actor, 'issue.frozen', issue.id, { reason: parsed.reason, version: parsed.version });
      return (await this.toIssueViews(actor, [updated], await this.authorizedProjectIds(actor), tx))[0]!;
    });
  }

  /** Unfreezes an issue (project managers only); it can be changed again as before. */
  async unfreezeIssue(actor: Actor, issueId: string, input: IssueUnfreezeInput): Promise<IssueView> {
    const parsed = issueUnfreezeInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.unfreeze_issue', async tx => {
      const issue = await this.lockIssue(tx, actor.tenantId, issueId, { frozen: 'allow' });
      await this.requireWritableProject(actor, issue.projectId, true, tx);
      if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      if (!issue.frozenAt) throw new DomainError(409, 'ISSUE_NOT_FROZEN', '工作项没有冻结');
      const [updated] = await tx.update(issues).set({
        frozenAt: null, frozenBy: null, frozenReason: null, rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: new Date().toISOString(),
      }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id), eq(issues.rowVersion, parsed.version))).returning();
      if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      await this.audit(tx, actor, 'issue.unfrozen', issue.id, { reason: issue.frozenReason, version: parsed.version });
      return (await this.toIssueViews(actor, [updated], await this.authorizedProjectIds(actor), tx))[0]!;
    });
  }

  /**
   * A new work item from an existing one: title, text, acceptance criteria, type (and a defect's severity), priority,
   * labels and module; no people, dates or history. It goes where a new item of the actor's would go, under the same
   * parent. With `includeChildren`, the children that were not cancelled are copied too, level by level, under the copy.
   * Labels the library no longer offers and modules no longer in use are left out. All of it is created or none.
   */
  async copyIssue(actor: Actor, issueId: string, input: IssueCopyInput): Promise<IssueCopyResult & { issue: IssueView }> {
    const parsed = issueCopyInputSchema.parse(input);
    const source = await this.getIssue(actor, issueId);
    const copied = await tenantTransaction(this.runtime, actor, 'work', 'work.copy_issue', async tx => {
      const scenario = await this.getScenario(actor, source.projectId, tx);
      const [[project], labelRows, moduleRows] = await Promise.all([
        tx.select({ freeLabels: projects.freeLabels }).from(projects).where(and(eq(projects.tenantId, actor.tenantId), eq(projects.id, source.projectId))),
        tx.select({ name: projectLabels.name, archived: projectLabels.archived }).from(projectLabels)
          .where(and(eq(projectLabels.tenantId, actor.tenantId), eq(projectLabels.projectId, source.projectId))),
        tx.select({ id: projectModules.id }).from(projectModules)
          .where(and(eq(projectModules.tenantId, actor.tenantId), eq(projectModules.projectId, source.projectId), eq(projectModules.archived, false))),
      ]);
      const usableLabel = (label: string) => {
        const row = labelRows.find(entry => entry.name.toLowerCase() === label.toLowerCase());
        return row ? !row.archived : Boolean(project?.freeLabels);
      };
      const activeModules = new Set(moduleRows.map(module => module.id));
      const copyOne = (from: Pick<IssueRecord, 'title' | 'body' | 'acceptance' | 'priority' | 'kind' | 'severity' | 'labels' | 'moduleId'>, parentId: string | null, title: string) =>
        this.createIssue(actor, source.projectId, {
          title, body: from.body, acceptance: from.acceptance, priority: from.priority, kind: from.kind,
          ...(from.severity ? { severity: from.severity } : {}),
          labels: from.labels.filter(usableLabel), moduleId: from.moduleId && activeModules.has(from.moduleId) ? from.moduleId : null,
          scenarioVersion: scenario.version, parentId,
        });
      const title = parsed.title ?? `${source.title}（副本）`.slice(0, 200);
      const root = await copyOne(source, source.parentId, title);
      let childCount = 0;
      let level: Array<{ from: string; to: string }> = parsed.includeChildren ? [{ from: source.id, to: root.id }] : [];
      while (level.length > 0) {
        const next: typeof level = [];
        for (const { from, to } of level) {
          const children = await tx.select().from(issues).where(and(
            eq(issues.tenantId, actor.tenantId), eq(issues.parentId, from), sql`${issues.status} <> 'cancelled'`,
          )).orderBy(asc(issues.number));
          for (const child of children) {
            const copy = await copyOne(child, to, child.title);
            childCount += 1;
            next.push({ from: child.id, to: copy.id });
          }
        }
        level = next;
      }
      await this.audit(tx, actor, 'issue.copied', root.id, { sourceId: source.id, sourceKey: source.key, childCount });
      return { sourceId: source.id, issueId: root.id, key: root.key, title: root.title, childCount, issue: root };
    });
    return copied;
  }

  /**
   * What moving the issue, with every item under it, to another project would do and what stops it; changes nothing.
   * Who may ask is who may move: a manager of the issue's project who may create work in the target.
   */
  async previewIssueMove(actor: Actor, issueId: string, options: IssueMoveOptions): Promise<IssueMovePreview> {
    const parsed = issueMoveOptionsSchema.parse(options);
    return tenantTransaction(this.runtime, actor, 'work', 'work.preview_issue_move', async tx => (await this.planIssueMove(tx, actor, issueId, parsed)).preview);
  }

  /**
   * Moves the issue and every item under it to another project, as previewed: they keep who they are, their discussion,
   * attachments and history, take the target's numbers (or, coming back to a project they left, their numbers there), and
   * their old numbers keep finding them. For the target it is
   * like creating work there: a manager of it keeps the stage, anyone else's lands in triage. Only work not yet arranged
   * moves for now (triage, backlog or cancelled; no assignee, arrangement or linked code).
   */
  async moveIssue(actor: Actor, issueId: string, input: IssueMoveInput, via: StatusChangeVia = 'ui'): Promise<{ result: IssueMoveResult; issue: IssueView }> {
    const parsed = issueMoveInputSchema.parse(input);
    const moved = await tenantTransaction(this.runtime, actor, 'work', 'work.move_issue_to_project', async tx => {
      const [located] = await tx.select({ projectId: issues.projectId }).from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
      if (!located) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
      // Both projects' tree locks, in one order, before any row lock (see lockIssueTree).
      for (const projectId of [...new Set([located.projectId, parsed.targetProjectId])].sort()) await this.lockIssueTree(tx, actor.tenantId, projectId);
      const root = await this.lockIssue(tx, actor.tenantId, issueId, { frozen: 'allow' });
      if (root.projectId !== located.projectId || root.rowVersion !== parsed.version) {
        throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      }
      await this.issueSubtree(tx, actor.tenantId, root, true);
      const plan = await this.planIssueMove(tx, actor, issueId, parsed);
      if (plan.preview.blockers.length > 0) {
        throw new DomainError(409, 'ISSUE_MOVE_BLOCKED', `不能移动：${plan.preview.blockers.map(blocker => `${blocker.key} ${blocker.message}`).join('；')}`.slice(0, 1000), {
          blockers: plan.preview.blockers,
        });
      }
      if (plan.preview.previewHash !== parsed.previewHash) {
        throw new DomainError(409, 'ISSUE_MOVE_PREVIEW_STALE', '核对之后工作项或目标项目有了变化，请重新核对后再移动');
      }
      const n = plan.rows.length;
      // An item coming back to a project it left takes its number there again; the others get the next numbers.
      const fresh = plan.rows.filter(row => !plan.returning.has(row.issue.id)).length;
      const [allocated] = fresh === 0 ? [{ next: plan.target.nextIssueNumber }] : await tx.update(projects)
        .set({ nextIssueNumber: sql`${projects.nextIssueNumber} + ${fresh}` })
        .where(and(eq(projects.tenantId, actor.tenantId), eq(projects.id, plan.target.id)))
        .returning({ next: projects.nextIssueNumber });
      let next = allocated!.next - fresh;
      const numbers = new Map(plan.rows.map(row => [row.issue.id, plan.returning.get(row.issue.id) ?? next++]));
      if (plan.returning.size > 0) {
        await tx.delete(issueMoves).where(and(eq(issueMoves.tenantId, actor.tenantId), eq(issueMoves.fromProjectId, plan.target.id),
          inArray(issueMoves.issueId, [...plan.returning.keys()])));
      }
      const [ranked] = await tx.select({ min: sql<number | null>`min(${issues.rank})` }).from(issues)
        .where(and(eq(issues.tenantId, actor.tenantId), eq(issues.projectId, plan.target.id)));
      const top = Number(ranked?.min ?? 0);
      for (const label of [...new Set(plan.rows.flatMap(row => row.addedLabels))]) {
        await tx.insert(projectLabels).values({ tenantId: actor.tenantId, projectId: plan.target.id, name: label }).onConflictDoNothing();
      }
      const updated = await this.rewriteIssues(tx, actor, plan.target, plan.rows.map((row, index) => ({
        id: row.issue.id, number: numbers.get(row.issue.id)!, status: row.toStage, statusId: row.toStatusId, rank: top - 1024 * (n - index),
        labels: row.labels, moduleId: row.moduleId, milestoneId: row.milestoneId, kind: row.kind, severity: severityFor(row.kind, undefined, row.issue.severity),
        reviewerId: row.roles.reviewerId, testerId: row.roles.testerId, acceptorId: row.roles.acceptorId, releaserId: row.roles.releaserId,
        collaboratorIds: row.collaboratorIds, workflow: plan.workflow,
      })), root.parentId ? root.id : null);
      const byId = new Map(updated.map(issue => [issue.id, issue]));
      await tx.insert(issueMoves).values(plan.rows.map(({ issue }) => ({
        tenantId: actor.tenantId, issueId: issue.id, fromProjectId: plan.source.id, fromNumber: issue.number,
        toProjectId: plan.target.id, toNumber: byId.get(issue.id)!.number, movedBy: actor.personId,
      })));
      for (const { issue } of plan.rows) {
        const after = byId.get(issue.id)!;
        const note = `从「${plan.source.name}」移入「${plan.target.name}」（原编号 ${issue.key}）`.slice(0, 500);
        await this.recordMoveStatusChange(tx, actor, issue, after, note, via);
        await this.audit(tx, actor, 'issue.project_moved', issue.id, {
          from: plan.source.id, to: plan.target.id, fromKey: issue.key, toKey: after.key, rootId: root.id,
          ...(issue.id === root.id ? {
            detachedFrom: root.parentId, droppedLabels: plan.preview.dropped.labels, removedPeople: plan.preview.removedPeople.map(({ issueId, personId, role }) => ({ issueId, personId, role })),
          } : {}),
        });
      }
      const after = byId.get(root.id)!;
      await this.notifyWatchers(tx, actor, after, {
        kind: 'issue_moved', eventKey: `issue:${root.id}:moved:${after.rowVersion}`, skip: [],
        message: `你关注的 ${root.key} ${root.title} 已从「${plan.source.name}」移到「${plan.target.name}」，新编号 ${after.key}`.slice(0, 2000),
      });
      const result: IssueMoveResult = {
        issueId: root.id, key: after.key, previousKey: root.key, movedCount: n,
        source: { id: plan.source.id, name: plan.source.name }, target: { id: plan.target.id, name: plan.target.name },
      };
      return { result, issue: (await this.toIssueViews(actor, [after], await this.authorizedProjectIds(actor), tx))[0]! };
    });
    await this.requestManagementScan(actor, moved.result.source.id, `issue:${issueId}:moved-out:${moved.issue.rowVersion}`);
    await this.requestManagementScan(actor, moved.result.target.id, `issue:${issueId}:moved-in:${moved.issue.rowVersion}`);
    return moved;
  }

  /** The issue and every item under it (three levels at most): the item first, then level by level in number order. */
  private async issueSubtree(tx: Transaction, tenantId: string, root: IssueRecord, lock = false): Promise<Array<{ issue: IssueRecord; depth: number }>> {
    const tree = [{ issue: root, depth: 0 }];
    let level = [root.id];
    for (let depth = 1; depth <= 3 && level.length > 0; depth += 1) {
      const query = tx.select().from(issues).where(and(eq(issues.tenantId, tenantId), inArray(issues.parentId, level))).orderBy(asc(issues.number));
      const children = lock ? await query.for('update') : await query;
      tree.push(...children.map(issue => ({ issue, depth })));
      level = children.map(child => child.id);
    }
    return tree;
  }

  /**
   * Everything a move would change, worked out from the facts as they are: where each item lands, which labels, people,
   * module and milestone it keeps, and every reason it cannot move yet. The hash covers what the person checks.
   */
  private async planIssueMove(tx: Transaction, actor: Actor, issueId: string, options: z.output<typeof issueMoveOptionsSchema>) {
    const tenantId = actor.tenantId;
    const [root] = await tx.select().from(issues).where(and(eq(issues.tenantId, tenantId), eq(issues.id, issueId)));
    if (!root) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
    if (options.targetProjectId === root.projectId) throw new DomainError(409, 'ISSUE_MOVE_SAME_PROJECT', '工作项已经在这个项目中');
    const { project: source } = await this.requireWritableProject(actor, root.projectId, true, tx);
    const targetAuthorization = await this.requireWritableProject(actor, options.targetProjectId, false, tx);
    const target = targetAuthorization.project;
    const targetManager = targetAuthorization.membership.role === 'manager';
    const tree = await this.issueSubtree(tx, tenantId, root);
    const ids = tree.map(entry => entry.issue.id);
    const idList = sql`(${sql.join(ids.map(id => sql`${id}::uuid`), sql`, `)})`;
    const idTexts = sql`(${sql.join(ids.map(id => sql`${id}`), sql`, `)})`;
    const [statusRows, stageRows, kindRows, labelRows, moduleRows, milestoneRows, fromStatuses, arrangedRows, codeRows] = await Promise.all([
      tx.select().from(projectStatuses).where(and(eq(projectStatuses.tenantId, tenantId), eq(projectStatuses.projectId, target.id))).orderBy(asc(projectStatuses.position)),
      tx.select().from(projectStageSettings).where(and(eq(projectStageSettings.tenantId, tenantId), eq(projectStageSettings.projectId, target.id))),
      tx.select().from(projectKindSettings).where(and(eq(projectKindSettings.tenantId, tenantId), eq(projectKindSettings.projectId, target.id))),
      tx.select().from(projectLabels).where(and(eq(projectLabels.tenantId, tenantId), eq(projectLabels.projectId, target.id))),
      tx.select({ id: projectModules.id, name: projectModules.name }).from(projectModules)
        .where(and(eq(projectModules.tenantId, tenantId), eq(projectModules.projectId, target.id), eq(projectModules.archived, false))).orderBy(asc(projectModules.name)),
      tx.select({ id: milestones.id, name: milestones.name }).from(milestones)
        .where(and(eq(milestones.tenantId, tenantId), eq(milestones.projectId, target.id), eq(milestones.status, 'open'))).orderBy(asc(milestones.dueDate)),
      tx.select({ id: projectStatuses.id, name: projectStatuses.name }).from(projectStatuses)
        .where(and(eq(projectStatuses.tenantId, tenantId), inArray(projectStatuses.id, tree.map(entry => entry.issue.statusId)))),
      tx.execute<{ issue_id: string }>(sql`
        select issue_id from ${allocations} where tenant_id = ${tenantId} and issue_id in ${idList}
        union select issue_id from ${issueCommitments} where tenant_id = ${tenantId} and issue_id in ${idList} and state in ('pending_ack','committed','conflicted')
        union select (content->>'issueId')::uuid from ${proposals} where tenant_id = ${tenantId} and status = 'pending' and content->>'issueId' in ${idTexts}
      `),
      tx.execute<{ issue_id: string }>(sql`
        select issue_id from ${codePullLinks} where tenant_id = ${tenantId} and issue_id in ${idList}
        union select issue_id from ${codeCommitRefs} where tenant_id = ${tenantId} and issue_id in ${idList}
      `),
    ]);
    const returning = new Map((await tx.select({ issueId: issueMoves.issueId, number: issueMoves.fromNumber }).from(issueMoves)
      .where(and(eq(issueMoves.tenantId, tenantId), eq(issueMoves.fromProjectId, target.id), inArray(issueMoves.issueId, ids))))
      .map(row => [row.issueId, row.number]));
    const arranged = new Set(arrangedRows.rows.map(row => row.issue_id));
    const coded = new Set(codeRows.rows.map(row => row.issue_id));
    const workflow: IssueWorkflow = { preset: target.scenario.preset, contractVersion: 1, scenarioVersion: target.scenario.version };
    const triage = (workWorkflowDefinitions[workflow.preset].statuses as readonly IssueStatus[]).includes('triage')
      && (stageRows.find(row => row.stage === 'triage')?.enabled ?? true);
    const stageLabel = (stage: IssueStatus) => stageRows.find(row => row.stage === stage)?.label ?? issueStageLabels[stage];
    // As creating work there: a manager of the target keeps the stage, anyone else's waits in triage.
    const landing = (issue: IssueRecord): IssueStatus => issue.status === 'cancelled' ? 'cancelled'
      : triage && (!targetManager || issue.status === 'triage') ? 'triage' : 'backlog';
    const active = statusRows.filter(status => !status.archived);
    let chosen: ProjectStatusRecord | undefined;
    if (options.statusId) {
      chosen = active.find(status => status.id === options.statusId);
      if (!chosen) throw new DomainError(404, 'STATUS_NOT_FOUND', '目标项目中没有这个可用的状态');
      if (chosen.stage !== landing(root)) throw new DomainError(409, 'ISSUE_MOVE_STATUS_STAGE', `移入后处在「${stageLabel(landing(root))}」，只能选择该阶段的状态`);
    }
    const fromName = (issue: IssueRecord) => fromStatuses.find(status => status.id === issue.statusId)?.name ?? '';
    const statusFor = (issue: IssueRecord, stage: IssueStatus) => chosen?.stage === stage ? chosen
      : active.find(status => status.stage === stage && status.name.toLowerCase() === fromName(issue).toLowerCase())
        ?? active.find(status => status.stage === stage);
    const enabledKinds = issueKinds.filter(kind => kindRows.find(row => row.kind === kind)?.enabled ?? true);
    const kindLabel = (kind: IssueKind) => kindRows.find(row => row.kind === kind)?.label ?? issueKindLabels[kind];
    if (options.kind && !enabledKinds.includes(options.kind)) throw new DomainError(409, 'KIND_DISABLED', `类型「${kindLabel(options.kind)}」在目标项目中已停用`);
    if (options.moduleId && !moduleRows.some(module => module.id === options.moduleId)) throw new DomainError(404, 'MODULE_NOT_FOUND', '目标项目中没有这个启用的模块');
    if (options.milestoneId && !milestoneRows.some(milestone => milestone.id === options.milestoneId)) throw new DomainError(404, 'MILESTONE_NOT_FOUND', '目标项目中没有这个未结束的里程碑');

    const blockers: IssueMovePreview['blockers'] = [];
    const block = (issue: IssueRecord, code: string, message: string) => blockers.push({ issueId: issue.id, key: issue.key, title: issue.title, code, message });
    let detachFrom: IssueMovePreview['detachFrom'] = null;
    if (root.parentId) {
      const [parent] = await tx.select().from(issues).where(and(eq(issues.tenantId, tenantId), eq(issues.id, root.parentId)));
      if (parent) {
        detachFrom = { id: parent.id, key: parent.key, title: parent.title };
        if (parent.frozenAt) block(root, 'ISSUE_MOVE_PARENT_FROZEN', `父项 ${parent.key} 已冻结，不能从它下面移走`);
      }
    }
    const eligibleCollaborators = new Set((await tx.select({ id: people.id }).from(people)
      .innerJoin(memberships, and(eq(memberships.tenantId, people.tenantId), eq(memberships.personId, people.id), eq(memberships.projectId, target.id)))
      .innerJoin(roleGrants, workProjectGrantPredicate(tenantId, memberships.projectId, memberships.personId, true))
      .where(and(eq(people.tenantId, tenantId), eq(people.active, true)))).map(row => row.id));
    const removals: Array<Omit<IssueMovePreview['removedPeople'][number], 'name'>> = [];
    const dropped: IssueMovePreview['dropped'] = { labels: [], modules: [], milestones: [] };
    const [sourceModules, sourceMilestones] = await Promise.all([
      tx.select({ id: projectModules.id, name: projectModules.name }).from(projectModules).where(and(eq(projectModules.tenantId, tenantId), eq(projectModules.projectId, source.id))),
      tx.select({ id: milestones.id, name: milestones.name }).from(milestones).where(and(eq(milestones.tenantId, tenantId), eq(milestones.projectId, source.id))),
    ]);
    const rows: MovePlanRow[] = [];
    for (const { issue, depth } of tree) {
      const isRoot = issue.id === root.id;
      if (!(['triage', 'backlog', 'cancelled'] as IssueStatus[]).includes(issue.status)) {
        block(issue, 'ISSUE_MOVE_STAGE', `处在「${issueStageLabels[issue.status]}」；目前只能移动待分诊、待规划或已取消的工作项`);
      }
      if (issue.frozenAt) block(issue, 'ISSUE_FROZEN', '已冻结，解冻后才能移动');
      if (issue.assigneeId && issue.status !== 'cancelled') block(issue, 'ISSUE_MOVE_ASSIGNED', '已分派负责人；目前只能移动未分派的工作项，可先撤回分派');
      if (issue.assigneeId && issue.status === 'cancelled') {
        const check = await this.roleEligibility(tx, tenantId, target.id, issue.assigneeId, 'executor', 'appoint', true);
        if (!check.ok) block(issue, 'ISSUE_MOVE_ASSIGNEE_INELIGIBLE', `负责人在目标项目中不能担任负责人：${roleRefusalText(check.reason, '负责人')}`);
      }
      if (arranged.has(issue.id)) block(issue, 'ISSUE_MOVE_ARRANGED', '有容量安排、承诺或待审批的安排提案；目前只能移动尚未安排的工作项');
      if (coded.has(issue.id)) block(issue, 'ISSUE_MOVE_CODE_LINKED', '已关联代码（PR 或提交）；目前只能移动没有代码关联的工作项');
      const kind = isRoot ? options.kind ?? issue.kind : issue.kind;
      if (!enabledKinds.includes(kind)) block(issue, 'ISSUE_MOVE_KIND_DISABLED', `类型「${kindLabel(kind)}」在目标项目中已停用，${isRoot ? '请为它选择新类型' : '请先修改它的类型'}`);
      const toStage = landing(issue);
      const status = statusFor(issue, toStage);
      if (!status) block(issue, 'ISSUE_MOVE_NO_STATUS', `目标项目的「${stageLabel(toStage)}」没有可用的状态`);

      const kept: string[] = [], lost: string[] = [], added: string[] = [], groups = new Set<string>();
      for (const label of issue.labels) {
        const row = labelRows.find(entry => entry.name.toLowerCase() === label.toLowerCase());
        if (row?.archived) lost.push(label);
        else if (row) {
          if (row.groupName && groups.has(row.groupName)) { lost.push(label); continue; }
          if (row.groupName) groups.add(row.groupName);
          if (!kept.includes(row.name)) kept.push(row.name);
        } else if (target.freeLabels) { if (!kept.includes(label)) { kept.push(label); added.push(label); } } else lost.push(label);
      }
      if (lost.length) dropped.labels.push({ issueId: issue.id, key: issue.key, labels: lost });
      const moduleId = isRoot ? options.moduleId : null;
      const milestoneId = isRoot ? options.milestoneId : null;
      if (issue.moduleId && !moduleId) dropped.modules.push({ issueId: issue.id, key: issue.key, name: sourceModules.find(module => module.id === issue.moduleId)?.name ?? '' });
      if (issue.milestoneId && !milestoneId) dropped.milestones.push({ issueId: issue.id, key: issue.key, name: sourceMilestones.find(milestone => milestone.id === issue.milestoneId)?.name ?? '' });

      const roles = { reviewerId: issue.reviewerId, testerId: issue.testerId, acceptorId: issue.acceptorId, releaserId: issue.releaserId };
      for (const role of appointedIssueRoles) {
        const personId = roles[`${role}Id`];
        if (!personId) continue;
        const check = await this.roleEligibility(tx, tenantId, target.id, personId, role, 'appoint', true);
        if (check.ok) continue;
        roles[`${role}Id`] = null;
        removals.push({ issueId: issue.id, key: issue.key, personId, role, reason: roleRefusalText(check.reason, await this.roleLabel(tx, tenantId, target.id, role)) });
      }
      const collaboratorIds = issue.collaboratorIds.filter(personId => eligibleCollaborators.has(personId));
      for (const personId of issue.collaboratorIds.filter(id => !eligibleCollaborators.has(id))) {
        removals.push({ issueId: issue.id, key: issue.key, personId, role: 'collaborator', reason: '不是目标项目在职且可写的成员' });
      }
      rows.push({ issue, depth, toStage, toStatusId: status?.id ?? '', toStatusName: status?.name ?? '', labels: kept, addedLabels: added, moduleId, milestoneId, kind, roles, collaboratorIds });
    }

    const watcherIds = [...new Set((await Promise.all(tree.map(({ issue }) => this.issueWatcherIds(tx, issue)))).flat())];
    const [sourceReaders, targetReaders] = await Promise.all([
      this.issueReaders(tx, tenantId, source.id, watcherIds), this.issueReaders(tx, tenantId, target.id, watcherIds),
    ]);
    const losingIds = sourceReaders.filter(id => !targetReaders.includes(id));
    const nameIds = [...new Set([...removals.map(removal => removal.personId), ...losingIds])];
    const names = new Map(nameIds.length ? (await tx.select({ id: people.id, name: people.name }).from(people)
      .where(and(eq(people.tenantId, tenantId), inArray(people.id, nameIds)))).map(row => [row.id, row.name]) : []);
    const landingStages = new Set(rows.map(row => row.toStage));
    const previewHash = createHash('sha256').update(stableJson({
      target: target.id, scenarioVersion: target.scenario.version, manager: targetManager,
      detach: root.parentId,
      blockers: blockers.map(blocker => [blocker.issueId, blocker.code]),
      rows: rows.map(row => ({
        id: row.issue.id, version: row.issue.rowVersion, stage: row.toStage, status: row.toStatusId, labels: row.labels,
        module: row.moduleId, milestone: row.milestoneId, kind: row.kind, roles: row.roles, collaborators: row.collaboratorIds,
      })),
    })).digest('hex');
    const preview: IssueMovePreview = {
      issueId: root.id, version: root.rowVersion,
      source: { id: source.id, name: source.name, key: source.key },
      target: { id: target.id, name: target.name, key: target.key, manager: targetManager },
      blockers,
      items: rows.map(row => ({
        issueId: row.issue.id, key: row.issue.key, title: row.issue.title, depth: row.depth,
        fromStage: row.issue.status, fromStatusName: fromName(row.issue), toStage: row.toStage, toStatusId: row.toStatusId, toStatusName: row.toStatusName,
      })),
      expectedKey: `${target.key}-${returning.get(root.id) ?? target.nextIssueNumber}`,
      detachFrom,
      kind: { current: root.kind, next: rows[0]!.kind, enabled: enabledKinds },
      statusOptions: active.filter(status => landingStages.has(status.stage)).map(status => ({ id: status.id, name: status.name, stage: status.stage })),
      modules: moduleRows, milestones: milestoneRows,
      dropped,
      removedPeople: removals.map(removal => ({ ...removal, name: names.get(removal.personId) ?? '' })),
      losingAccess: losingIds.map(personId => ({ personId, name: names.get(personId) ?? '' })),
      previewHash,
    };
    return { preview, rows, source, target, workflow, returning };
  }

  /**
   * Writes the items into `project` in one statement, so parents and children change project together (the parent key
   * is checked at the end of the statement). `detachId` names an item taken from under its parent first.
   */
  private async rewriteIssues(tx: Transaction, actor: Actor, project: ProjectRecord, values: IssueRewrite[], detachId: string | null): Promise<IssueRecord[]> {
    if (detachId) await tx.update(issues).set({ parentId: null }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, detachId)));
    const rows = values.map(value => ({
      id: value.id, number: value.number, key: `${project.key}-${value.number}`, status: value.status, status_id: value.statusId, rank: value.rank,
      labels: value.labels, module_id: value.moduleId, milestone_id: value.milestoneId, kind: value.kind, severity: value.severity,
      reviewer_id: value.reviewerId, tester_id: value.testerId, acceptor_id: value.acceptorId, releaser_id: value.releaserId,
      collaborator_ids: value.collaboratorIds, workflow: value.workflow,
    }));
    await tx.execute(sql`
      update issues as i set project_id = ${project.id}, team_id = ${project.teamId}, number = v.number, key = v.key,
        status = v.status, status_id = v.status_id, rank = v.rank, labels = v.labels, module_id = v.module_id, milestone_id = v.milestone_id,
        kind = v.kind, severity = v.severity, reviewer_id = v.reviewer_id, tester_id = v.tester_id, acceptor_id = v.acceptor_id,
        releaser_id = v.releaser_id, collaborator_ids = v.collaborator_ids, workflow = v.workflow,
        row_version = i.row_version + 1, updated_at = now()
      from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as v(
        id uuid, number integer, key text, status text, status_id uuid, rank double precision, labels text[], module_id uuid,
        milestone_id uuid, kind text, severity text, reviewer_id uuid, tester_id uuid, acceptor_id uuid, releaser_id uuid,
        collaborator_ids uuid[], workflow jsonb
      )
      where i.tenant_id = ${actor.tenantId} and i.id = v.id
    `).catch(error => { throw hierarchyError(error) ?? error; });
    return tx.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), inArray(issues.id, values.map(value => value.id))));
  }

  /** A move's line in the status history: from the old project's status to the new one's, with where it came from. */
  private async recordMoveStatusChange(tx: Transaction, actor: Actor, before: IssueRecord, after: IssueRecord, note: string, via: StatusChangeVia): Promise<void> {
    await tx.insert(issueStatusChanges).values({
      tenantId: after.tenantId, issueId: after.id, fromStatusId: before.statusId, toStatusId: after.statusId,
      fromStage: before.status, toStage: after.status, actorId: actor.personId, via, runId: null, note,
      fields: null, sentBack: false, fromHandlerId: before.handlerId, toHandlerId: after.handlerId, cancelReason: null,
    });
  }

  /** Whether the actor watches the issue, and how many people do; whoever may read the issue may ask. */
  async getIssueWatch(actor: Actor, issueId: string): Promise<IssueWatchView> {
    await this.getIssue(actor, issueId);
    return tenantTransaction(this.runtime, actor, 'work', 'work.get_issue_watch', async tx => {
      const [issue] = await tx.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
      if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
      return this.issueWatchView(tx, actor, issue);
    });
  }

  /**
   * Starts (`true`) or stops (`false`) the actor watching the issue, or with `null` goes back to watching only while
   * holding a role on it. Someone holding a role who watches again goes back to watching because of the role, not by
   * choice, so they stop once replaced. Returns what the actor's own choice was before, for undo. Frozen work may be watched.
   */
  async setIssueWatch(actor: Actor, issueId: string, watching: boolean | null): Promise<{ view: IssueWatchView; previous: boolean | null }> {
    await this.getIssue(actor, issueId);
    return tenantTransaction(this.runtime, actor, 'work', 'work.set_issue_watch', async tx => {
      const [issue] = await tx.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId))).for('share');
      if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
      const where = and(eq(issueWatchers.tenantId, actor.tenantId), eq(issueWatchers.issueId, issueId), eq(issueWatchers.personId, actor.personId));
      const [current] = await tx.select({ watching: issueWatchers.watching }).from(issueWatchers).where(where).for('update');
      // Watching again while holding a role only takes back the opt-out: once replaced in the role, they stop watching.
      const holdsRole = issueWatchRoles.some(role => issueRoleHolders(issue, role).includes(actor.personId));
      if (watching === null || (watching && holdsRole)) await tx.delete(issueWatchers).where(where);
      else {
        await tx.insert(issueWatchers).values({ tenantId: actor.tenantId, issueId, personId: actor.personId, watching, reason: null })
          .onConflictDoUpdate({ target: [issueWatchers.tenantId, issueWatchers.issueId, issueWatchers.personId], set: { watching, reason: null, updatedAt: new Date().toISOString() } });
      }
      return { view: await this.issueWatchView(tx, actor, issue), previous: current?.watching ?? null };
    });
  }

  /**
   * Silences (`true`) or unsilences (`false`) the issue on Feishu for the actor: nothing about it is sent there but
   * mentions, while the inbox keeps everything. Independent of watching. Returns whether it was silenced before, for undo.
   */
  async setIssueFeishuMute(actor: Actor, issueId: string, muted: boolean): Promise<{ view: IssueWatchView; previous: boolean }> {
    await this.getIssue(actor, issueId);
    return tenantTransaction(this.runtime, actor, 'work', 'work.set_issue_feishu_mute', async tx => {
      const [issue] = await tx.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId))).for('share');
      if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
      const where = and(eq(issueFeishuMutes.tenantId, actor.tenantId), eq(issueFeishuMutes.issueId, issueId), eq(issueFeishuMutes.personId, actor.personId));
      const [current] = await tx.select({ personId: issueFeishuMutes.personId }).from(issueFeishuMutes).where(where).for('update');
      if (muted) await tx.insert(issueFeishuMutes).values({ tenantId: actor.tenantId, issueId, personId: actor.personId }).onConflictDoNothing();
      else await tx.delete(issueFeishuMutes).where(where);
      return { view: await this.issueWatchView(tx, actor, issue), previous: Boolean(current) };
    });
  }

  /** Those of `personIds` who silenced the issue on Feishu. */
  async feishuMutedAmong(db: Executor, tenantId: string, issueId: string, personIds: readonly string[]): Promise<string[]> {
    if (personIds.length === 0) return [];
    const rows = await db.select({ personId: issueFeishuMutes.personId }).from(issueFeishuMutes).where(and(
      eq(issueFeishuMutes.tenantId, tenantId), eq(issueFeishuMutes.issueId, issueId), inArray(issueFeishuMutes.personId, [...personIds]),
    ));
    return rows.map(row => row.personId);
  }

  private async issueWatchView(tx: Transaction, actor: Actor, issue: IssueRecord): Promise<IssueWatchView> {
    const watchers = await this.issueWatcherIds(tx, issue);
    const implicit = issueWatchRoles.filter(role => issueRoleHolders(issue, role).includes(actor.personId));
    const [own] = await tx.select({ watching: issueWatchers.watching, reason: issueWatchers.reason }).from(issueWatchers).where(and(
      eq(issueWatchers.tenantId, issue.tenantId), eq(issueWatchers.issueId, issue.id), eq(issueWatchers.personId, actor.personId),
    ));
    return {
      issueId: issue.id, watching: watchers.includes(actor.personId), implicit, choice: own && !own.reason ? own.watching : null,
      reason: own?.reason ?? null, watcherCount: watchers.length,
      feishuMuted: (await this.feishuMutedAmong(tx, issue.tenantId, issue.id, [actor.personId])).length > 0,
    };
  }

  /**
   * Starts the people watching the issue because they were mentioned or took part in its discussion. Someone who chose
   * already (to watch, or not to) keeps that choice; being mentioned again never undoes an opt-out.
   */
  async watchBecause(tx: Executor, tenantId: string, issueId: string, personIds: readonly string[], reason: IssueWatchReason): Promise<void> {
    const ids = [...new Set(personIds)];
    if (ids.length === 0) return;
    await tx.insert(issueWatchers).values(ids.map(personId => ({ tenantId, issueId, personId, watching: true, reason }))).onConflictDoNothing();
  }

  /**
   * The people newly mentioned in the issue's description and acceptance criteria, against what the text mentioned
   * before; each must be an active member who may read the project, as in its discussion.
   */
  private async newDescriptionMentions(tx: Transaction, actor: Actor, projectId: string, after: string[], before: string[]): Promise<string[]> {
    const mentioned = (texts: string[]) => new Set(texts.flatMap(text => markdownResources(text))
      .filter(match => match.resource.owner === 'identity' && match.resource.type === 'person').map(match => match.resource.id));
    const earlier = mentioned(before);
    const added = [...mentioned(after)].filter(id => !earlier.has(id) && id !== actor.personId);
    if (added.length === 0) return [];
    const readers = new Set(await this.issueReaders(tx, actor.tenantId, projectId, added));
    const refused = added.filter(id => !readers.has(id));
    if (refused.length > 0) {
      const names = await tx.select({ name: people.name }).from(people).where(and(eq(people.tenantId, actor.tenantId), inArray(people.id, refused)));
      throw new DomainError(400, 'MENTION_TARGET_INVALID', `只能提及本项目的在职成员：${names.map(row => row.name).join('、') || '所选人员'}不在本项目中`);
    }
    return added;
  }

  /** Tells the people newly mentioned in the description, who then watch the issue. */
  private async tellMentioned(tx: Transaction, actor: Actor, issue: IssueRecord, personIds: string[]): Promise<void> {
    if (personIds.length === 0) return;
    await this.watchBecause(tx, issue.tenantId, issue.id, personIds, 'mentioned');
    if (!this.notifications) return;
    const [author] = await tx.select({ name: people.name }).from(people).where(and(eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId)));
    const text = markdownPlainText(`${issue.body}\n\n${issue.acceptance}`).replace(/\s+/g, ' ').trim();
    await this.enqueueNotification(tx, {
      actor, source: issueNotificationSource(issue.id, issue.rowVersion), eventKey: `issue:${issue.id}:mention:${issue.rowVersion}`, kind: 'mention',
      message: `${author?.name ?? '同事'} 在 ${issue.key}「${issue.title}」的描述中提到了你${text ? `：${text.length > 80 ? `${text.slice(0, 80)}…` : text}` : ''}`.slice(0, 2000),
      personIds,
    });
  }

  /**
   * Nudges whoever handles the issue now (its assignee while nobody handles it), in the inbox and on Feishu, with the
   * sender's name and a line of their own. Any member who may write in the project may; the same person may nudge
   * about the same issue once in 24 hours. The Feishu message goes out once, through the usual delivery.
   */
  async nudgeHandler(actor: Actor, issueId: string, input: IssueNudgeInput): Promise<IssueNudgeResult> {
    const parsed = issueNudgeInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.nudge_handler', async tx => {
      const [issue] = await tx.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
      if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
      await this.requireWritableProject(actor, issue.projectId, false, tx);
      if (issue.status === 'done' || issue.status === 'cancelled') throw new DomainError(409, 'ISSUE_CLOSED', '已结束的工作项不需要催办');
      const recipientId = issue.handlerId ?? issue.assigneeId;
      if (!recipientId) throw new DomainError(409, 'ISSUE_NO_HANDLER', '这个工作项现在没有处理人，无法催办');
      if (recipientId === actor.personId) throw new DomainError(409, 'ISSUE_NUDGE_SELF', '当前处理人是你自己，不需要催办');
      // One nudge at a time per sender and issue, so two at once cannot both pass the 24-hour check.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`issue_nudge:${actor.tenantId}:${issue.id}:${actor.personId}`}, 0))`);
      const last = await this.lastNudge(tx, actor, issue.id);
      if (last && last.nextAllowedAt) {
        throw new DomainError(409, 'ISSUE_NUDGE_TOO_SOON', `同一工作项 ${ISSUE_NUDGE_INTERVAL_HOURS} 小时内只能催办一次，请在 ${formatShanghaiTime(last.nextAllowedAt)} 之后再试`, { nextAllowedAt: last.nextAllowedAt });
      }
      if ((await this.issueReaders(tx, actor.tenantId, issue.projectId, [recipientId])).length === 0) {
        throw new DomainError(409, 'NOTIFICATION_RECIPIENTS_CHANGED', '当前处理人已停用或不再能查看这个工作项');
      }
      const named = await tx.select({ id: people.id, name: people.name }).from(people)
        .where(and(eq(people.tenantId, actor.tenantId), inArray(people.id, [actor.personId, recipientId])));
      const name = (personId: string) => named.find(person => person.id === personId)?.name ?? '同事';
      const [nudge] = await tx.insert(issueNudges).values({
        tenantId: actor.tenantId, issueId: issue.id, senderId: actor.personId, recipientId, message: parsed.message,
      }).returning();
      await this.enqueueNotification(tx, {
        actor, source: issueNotificationSource(issue.id, issue.rowVersion), eventKey: `issue:${issue.id}:nudge:${nudge!.id}`, kind: 'issue_nudge',
        message: `${name(actor.personId)} 催你处理 ${issue.key} ${issue.title}${parsed.message ? `：${parsed.message}` : ''}`.slice(0, 1000),
        personIds: [recipientId],
      });
      await this.audit(tx, actor, 'issue.nudged', issue.id, { recipientId, message: parsed.message });
      const sentAt = nudge!.createdAt;
      return {
        issueId: issue.id, recipientId, recipientName: name(recipientId), sentAt,
        nextAllowedAt: new Date(Date.parse(sentAt) + ISSUE_NUDGE_INTERVAL_HOURS * 3_600_000).toISOString(),
      };
    });
  }

  /** When the actor last nudged about the issue and, while 24 hours have not passed, when they may again. */
  async nudgeStatus(actor: Actor, issueId: string): Promise<IssueNudgeStatusView> {
    await this.getIssue(actor, issueId);
    return tenantTransaction(this.runtime, actor, 'work', 'work.nudge_status', async tx => {
      const last = await this.lastNudge(tx, actor, issueId);
      return { issueId, lastSentAt: last?.sentAt ?? null, nextAllowedAt: last?.nextAllowedAt ?? null };
    });
  }

  private async lastNudge(tx: Transaction, actor: Actor, issueId: string): Promise<{ sentAt: string; nextAllowedAt: string | null } | null> {
    const [row] = await tx.select({ createdAt: issueNudges.createdAt }).from(issueNudges).where(and(
      eq(issueNudges.tenantId, actor.tenantId), eq(issueNudges.issueId, issueId), eq(issueNudges.senderId, actor.personId),
    )).orderBy(desc(issueNudges.createdAt)).limit(1);
    if (!row) return null;
    const next = Date.parse(row.createdAt) + ISSUE_NUDGE_INTERVAL_HOURS * 3_600_000;
    return { sentAt: row.createdAt, nextAllowedAt: next > Date.now() ? new Date(next).toISOString() : null };
  }

  async reopenIssue(actor: Actor, issueId: string, input: ReopenInput): Promise<IssueView> {
    const parsed = reopenInputSchema.parse(input);
    const reopened = await tenantTransaction(this.runtime, actor, 'work', 'work.reopen_issue', async tx => {
      const issue = await this.lockIssue(tx, actor.tenantId, issueId);
      await this.requireWritableProject(actor, issue.projectId, true, tx);
      if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      const target = parsed.statusId ? await this.requireActiveStatus(tx, actor.tenantId, issue.projectId, parsed.statusId) : null;
      if (target && target.stage !== 'backlog') throw new DomainError(409, 'STATUS_STAGE_MISMATCH', '重新打开只能进入待规划阶段的状态');
      await tx.update(issueCommitments).set({ state: 'superseded', supersededAt: new Date().toISOString() }).where(and(
        eq(issueCommitments.tenantId, actor.tenantId), eq(issueCommitments.issueId, issue.id), eq(issueCommitments.state, 'committed'),
      ));
      const [updated] = await tx.update(issues).set({
        status: 'backlog', ...(target ? { statusId: target.id } : {}), assigneeId: null, assignmentStatus: null, proposedDueAt: null, committedDueAt: null,
        plannedStart: null, plannedEnd: null, actualCompletedAt: null, blockedReason: null, responseNote: parsed.reason,
        rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: new Date().toISOString(),
      }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id), eq(issues.rowVersion, parsed.version))).returning();
      if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      await this.recordStatusChange(tx, actor, issue, updated, {}, parsed.reason);
      await this.audit(tx, actor, 'issue.reopened', issue.id, { reason: parsed.reason });
      return (await this.toIssueViews(actor, [updated], await this.authorizedProjectIds(actor), tx))[0]!;
    });
    await this.requestManagementScan(actor, reopened.projectId, `issue:${reopened.id}:reopened:${reopened.rowVersion}`);
    return reopened;
  }

  /**
   * For each stage, which command would take the issue there for the actor and, when the actor may not make that move
   * at all (who they are, or no such move from here), why. The conditions of the move are `checkTransition`'s.
   */
  private async transitionVerdicts(tx: Transaction, actor: Actor, issue: IssueRecord) {
    let denied: string | null = null;
    let deniedCode: string | null = null;
    let manager = false;
    try {
      manager = (await this.requireWritableProject(actor, issue.projectId, false, tx)).membership.role === 'manager';
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      denied = error.message;
      deniedCode = error.code;
    }
    if (denied === null && issue.frozenAt) {
      denied = `工作项 ${issue.key} 已冻结，解冻前只能评论`;
      deniedCode = 'ISSUE_FROZEN';
    }
    const workflow = await this.workflowView(tx, actor.tenantId, issue.projectId, false);
    const stageLabel = (stage: IssueStatus) => workflow.stages.find(entry => entry.stage === stage)!.label;
    const executor = issue.assigneeId === actor.personId && issue.assignmentStatus === 'accepted';
    const handling = issue.handlerId === actor.personId;
    const simple = issue.workflow.preset === 'simple';
    const closed = issue.status === 'done' || issue.status === 'cancelled';
    const verdict = (stage: IssueStatus): { action: IssueTransitionAction | null; reason: string | null } => {
      if (stage === issue.status) {
        return { action: 'move', reason: closed ? manager ? null : '仅项目管理员可以修改已结束工作项的结论' : manager || drivesIssue(issue, actor.personId) ? null : '仅当前处理人或项目管理员可以移动状态' };
      }
      if (closed) {
        if (stage === 'backlog') return { action: 'reopen', reason: manager ? null : '仅项目管理员可以重新打开' };
        return { action: null, reason: '已结束的工作项需先重新打开' };
      }
      if (stage === 'cancelled') return { action: 'cancel', reason: manager ? null : '仅项目管理员可以取消未结束的工作项' };
      if (stage === 'backlog' && issue.status === 'triage') return { action: 'triage', reason: manager ? null : '仅项目管理员可以完成分诊' };
      if (stage === 'active' && issue.status === 'review') {
        return { action: 'return', reason: manager || issue.reviewerId === actor.personId || issue.acceptorId === actor.personId ? null : '仅指定审核/验收人或项目管理员可以退回工作项' };
      }
      if (stage === 'active' && issue.status === 'planned') return { action: 'start', reason: executor ? null : '只有已确认负责人可以开始已计划的工作项' };
      if (stage === 'review' && issue.status === 'active') {
        return { action: 'submit', reason: simple ? '简洁协作由当前负责人直接完成，不进入审核流程' : executor || handling ? null : '只有当前负责人或当前处理人可以提交验收' };
      }
      if (stage === 'done' && simple && issue.status === 'active') {
        return { action: 'complete', reason: executor || handling ? null : '只有已确认的当前负责人或当前处理人可以完成进行中的协作事项' };
      }
      // Who may accept is one of the conditions: the acceptor or a manager, or for linked code the acceptor alone.
      if (stage === 'done' && !simple && issue.status === 'review') return { action: 'complete', reason: null };
      if (stage === 'planned') return { action: null, reason: '工作项经分派进入已计划' };
      return { action: null, reason: `不能从「${stageLabel(issue.status)}」直接进入「${stageLabel(stage)}」` };
    };
    return { denied, deniedCode, manager, workflow, verdict };
  }

  /**
   * Every other active status of the issue's project, with whether the current user could move the issue there now and,
   * if not, why. The rules are those of the commands themselves; the code gate is judged on the evidence stored now.
   */
  async listTransitions(actor: Actor, issueId: string): Promise<IssueTransitionsView> {
    await this.getIssue(actor, issueId);
    return tenantTransaction(this.runtime, actor, 'work', 'work.list_transitions', async tx => {
      const [issue] = await tx.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
      if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
      const { denied, manager, workflow, verdict } = await this.transitionVerdicts(tx, actor, issue);
      const enabled = new Set(workflow.stages.filter(stage => stage.enabled).map(stage => stage.stage));
      const verdicts = new Map(issueStatusSchema.options.map(stage => [stage, verdict(stage)]));
      const active = workflow.statuses.filter(status => !status.archived);
      // The conditions of a move the user could otherwise make depend on its stage only, the form asking for the rest.
      const stageBlockers = new Map<IssueStatus, TransitionBlocker[]>();
      for (const [stage, { action, reason }] of verdicts) {
        const status = active.find(candidate => candidate.stage === stage);
        if (!action || reason !== null || denied !== null || !status) continue;
        stageBlockers.set(stage, (await this.checkTransition(tx, actor, issue, { status, manager, input: null, storedEvidence: true })).blockers);
      }
      const firstOfStage = new Map<IssueStatus, string>();
      for (const status of active) if (!firstOfStage.has(status.stage)) firstOfStage.set(status.stage, status.id);
      // Who the default handler rules would name for each status whose role nobody holds yet.
      const defaults = new Map<string, string | null>();
      for (const status of workflow.statuses) {
        const role = appointedRole(status.handlerRole);
        if (role && !issue[`${role}Id`] && !status.archived) defaults.set(status.id, await this.defaultHandler(tx, issue, status.id, role));
      }
      const claimRole = appointedRole(issue.handlerRole);
      let claim: IssueTransitionsView['claim'] = null;
      if (claimRole && !issue.handlerId) {
        let reason = denied;
        if (!reason) {
          try {
            await this.assertClaimant(tx, actor, issue.projectId, claimRole);
          } catch (error) {
            if (!(error instanceof DomainError)) throw error;
            reason = error.message;
          }
        }
        claim = { role: claimRole, available: reason === null, reason };
      }
      const back = await this.sendBackTarget(tx, issue);
      const sendBackReason = denied ?? this.sendBackDenied(issue, actor, manager);
      return {
        issueId: issue.id, version: issue.rowVersion, claim,
        sendBack: back.status ? {
          statusId: back.status.id, statusName: back.status.name, stage: back.status.stage, available: sendBackReason === null, reason: sendBackReason,
        } : null,
        options: active.filter(status => status.id !== issue.statusId && (enabled.has(status.stage) || status.stage === issue.status)).map(status => {
          const { action, reason: refusal } = verdicts.get(status.stage)!;
          const blockers = stageBlockers.get(status.stage) ?? [];
          const reason = denied ?? refusal ?? (blockers.length > 0 ? blockers.map(blocker => blocker.message).join('；') : null);
          return {
            statusId: status.id, statusName: status.name, statusColor: status.color, stage: status.stage,
            isDefault: firstOfStage.get(status.stage) === status.id, action, blockers,
            available: action !== null && reason === null, reason,
            needsReason: action === 'return' || action === 'reopen',
            handoff: handoffNeed(issue, status, defaults.get(status.id) ?? null), requiresNote: status.requiresNote, entryFields: status.entryFields,
          };
        }),
      };
    });
  }

  /**
   * `work.check_transition`: every unmet condition of moving the issue to a stage (its first status) or a named status
   * now, as `checkTransition` judges it with nothing carried yet, so the entry note, fields and handler show as missing.
   * When the user may not make the move at all, `refusal` says why. Changes nothing; code evidence is as stored.
   */
  async checkIssueTransition(
    actor: Actor, issueId: string, query: TransitionCheckQuery, carry?: { note: string; via: StatusChangeVia },
  ): Promise<TransitionCheckView> {
    const parsed = transitionCheckQuerySchema.parse(query);
    await this.getIssue(actor, issueId);
    return tenantTransaction(this.runtime, actor, 'work', 'work.check_transition', async tx => {
      const [issue] = await tx.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
      if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
      const target = parsed.statusId
        ? await this.requireActiveStatus(tx, actor.tenantId, issue.projectId, parsed.statusId)
        : await this.targetStatus(tx, actor.tenantId, issue.projectId, parsed.status!, undefined);
      if (parsed.status && target.stage !== parsed.status) throw new DomainError(409, 'STATUS_STAGE_MISMATCH', '所选状态不属于目标阶段');
      const { denied, deniedCode, manager, verdict } = await this.transitionVerdicts(tx, actor, issue);
      const { action, reason } = verdict(target.stage);
      const refusal = denied !== null ? { code: deniedCode ?? 'ISSUE_UPDATE_DENIED', message: denied }
        : target.id === issue.statusId ? { code: 'STATUS_UNCHANGED', message: '工作项已处于该状态' }
          : reason !== null || action === null ? { code: 'TRANSITION_REFUSED', message: reason ?? '不能进行这个流转' } : null;
      // `carry`: what a move made elsewhere (an automation) would carry, judged as that move would be.
      const input = carry ? { handoff: { note: carry.note }, note: carry.note, via: carry.via } : { via: 'ui' as const };
      const check = await this.checkTransition(tx, actor, issue, { status: target, manager, input, storedEvidence: true });
      return {
        ...check, issueId: issue.id, version: issue.rowVersion, stage: target.stage, statusId: target.id, statusName: target.name, refusal,
        allowed: check.allowed && refusal === null,
      };
    });
  }

  /**
   * Places an issue between two neighbours in its project's manual order. Any writable member may; the order is shared
   * housekeeping, so the issue's version does not change. Returns the rank before and after for undo.
   */
  async reorderIssue(actor: Actor, issueId: string, input: ReorderIssueInput): Promise<{ issue: IssueView; previousRank: number; rank: number }> {
    const parsed = reorderIssueInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.reorder_issue', async tx => {
      const [located] = await tx.select({ projectId: issues.projectId }).from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
      if (!located) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
      // One reorder at a time per project, so neighbours read here stay neighbours; the project is locked before the issue.
      await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.tenantId, actor.tenantId), eq(projects.id, located.projectId))).for('update');
      const issue = await this.lockIssue(tx, actor.tenantId, issueId);
      await this.requireWritableProject(actor, issue.projectId, false, tx);
      const neighbourRanks = async () => {
        const ids = [parsed.previousId, parsed.nextId].filter((id): id is string => id !== null);
        const rows = await tx.select({ id: issues.id, projectId: issues.projectId, rank: issues.rank }).from(issues)
          .where(and(eq(issues.tenantId, actor.tenantId), inArray(issues.id, ids)));
        if (rows.length !== ids.length || rows.some(row => row.projectId !== issue.projectId) || ids.includes(issue.id)) {
          throw new DomainError(409, 'REORDER_NEIGHBOUR_INVALID', '相邻工作项不存在或不属于同一项目');
        }
        return { low: rows.find(row => row.id === parsed.previousId)?.rank ?? null, high: rows.find(row => row.id === parsed.nextId)?.rank ?? null };
      };
      let { low, high } = await neighbourRanks();
      if (low !== null && high !== null && !(low < high)) throw new DomainError(409, 'REORDER_STALE', '顺序已被其他人调整，请刷新后重试');
      if (low !== null && high !== null && high - low < 1e-6) {
        // Out of room between the two: space the whole project out again, keeping its order.
        await tx.execute(sql`update issues set rank = ordered.position * 1024 from (
          select id, row_number() over (order by rank, id) as position from issues where tenant_id = ${actor.tenantId} and project_id = ${issue.projectId}
        ) ordered where issues.id = ordered.id`);
        ({ low, high } = await neighbourRanks());
      }
      const rank = low !== null && high !== null ? (low + high) / 2 : low !== null ? low + 1024 : high! - 1024;
      const [updated] = await tx.update(issues).set({ rank }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id))).returning();
      return { issue: (await this.toIssueViews(actor, [updated!], await this.authorizedProjectIds(actor), tx))[0]!, previousRank: issue.rank, rank };
    });
  }

  /** Undoes a reorder: puts the issue back at `previousRank` unless its place changed since. */
  async restoreIssueRank(actor: Actor, issueId: string, rank: number, previousRank: number): Promise<void> {
    await tenantTransaction(this.runtime, actor, 'work', 'work.restore_issue_rank', async tx => {
      const issue = await this.lockIssue(tx, actor.tenantId, issueId);
      await this.requireWritableProject(actor, issue.projectId, false, tx);
      if (issue.rank !== rank) throw new DomainError(409, 'COMMAND_UNDO_STALE', '该工作项的顺序在之后已被调整，不能撤销');
      await tx.update(issues).set({ rank: previousRank }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id)));
    });
  }

  /** The project's card fields and the viewer's own board choices. */
  async getBoardPreferences(actor: Actor, projectId: string): Promise<BoardPreferencesView> {
    const { project, membership } = await this.requireProject(actor, projectId);
    return this.boardPreferencesView(moduleReadDatabase(this.runtime), actor, project, membership.role === 'manager' && !project.archived);
  }

  /** Sets which fields the project's cards show by default (project managers). */
  async updateProjectCardFields(actor: Actor, projectId: string, input: ProjectCardFieldsInput): Promise<BoardPreferencesView> {
    const parsed = projectCardFieldsInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_card_fields', async tx => {
      const { project } = await this.requireWritableProject(actor, projectId, true, tx);
      const [updated] = await tx.update(projects).set({ cardFields: parsed.fields })
        .where(and(eq(projects.tenantId, actor.tenantId), eq(projects.id, projectId))).returning();
      await this.audit(tx, actor, 'project.card_fields_changed', projectId, { before: project.cardFields, after: parsed.fields });
      return this.boardPreferencesView(tx, actor, updated!, true);
    });
  }

  /** The viewer's own card fields, hidden or collapsed columns and row grouping; statuses of other projects are dropped. */
  async updatePersonalBoardPreferences(actor: Actor, projectId: string, input: PersonalBoardPreferencesInput): Promise<BoardPreferencesView> {
    const parsed = personalBoardPreferencesInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_board_preferences', async tx => {
      const { project, membership } = await this.requireProject(actor, projectId, false, tx);
      const own = new Set((await tx.select({ id: projectStatuses.id }).from(projectStatuses)
        .where(and(eq(projectStatuses.tenantId, actor.tenantId), eq(projectStatuses.projectId, projectId)))).map(row => row.id));
      const values = {
        cardFields: parsed.fields,
        hiddenStatusIds: [...new Set(parsed.hiddenStatusIds)].filter(id => own.has(id)),
        collapsedStatusIds: [...new Set(parsed.collapsedStatusIds)].filter(id => own.has(id)),
        ...(parsed.swimlane !== undefined ? { swimlane: parsed.swimlane } : {}),
        updatedAt: new Date().toISOString(),
      };
      await tx.insert(personBoardPreferences).values({ tenantId: actor.tenantId, personId: actor.personId, projectId, ...values })
        .onConflictDoUpdate({ target: [personBoardPreferences.tenantId, personBoardPreferences.personId, personBoardPreferences.projectId], set: values });
      return this.boardPreferencesView(tx, actor, project, membership.role === 'manager' && !project.archived);
    });
  }

  /** How work moved through the project over the last weeks, from status history; any project member may read it. */
  /** With `includeDescendants`, over the project and all its sub-projects, for managers who may manage them. */
  async flowMetrics(actor: Actor, projectId: string, input: FlowMetricsQuery = {}, includeDescendants = false): Promise<FlowMetricsView> {
    const parsed = flowMetricsQuerySchema.parse(input);
    let projectIds = [projectId];
    if (includeDescendants) {
      const authorization = await this.requireProject(actor, projectId);
      if (!authorization.canManageDescendants) throw new DomainError(403, 'DESCENDANT_SCOPE_DENIED', '仅显式获授子项目管理范围的负责人可以汇总后代项目');
      projectIds = await this.subtreeProjectIds(actor.tenantId, projectId, moduleReadDatabase(this.runtime));
    } else {
      await this.requireProject(actor, projectId);
    }
    const db = moduleReadDatabase(this.runtime);
    const [statuses, placements, changes] = await Promise.all([
      Promise.all(projectIds.map(id => this.listStatuses(actor, id))).then(lists => lists.flat()),
      db.select({ issueId: issues.id, statusId: issues.statusId }).from(issues)
        .where(and(eq(issues.tenantId, actor.tenantId), inArray(issues.projectId, projectIds))),
      db.select({
        issueId: issueStatusChanges.issueId, fromStatusId: issueStatusChanges.fromStatusId, toStatusId: issueStatusChanges.toStatusId,
        fromStage: issueStatusChanges.fromStage, toStage: issueStatusChanges.toStage, fromHandlerId: issueStatusChanges.fromHandlerId,
        toHandlerId: issueStatusChanges.toHandlerId, sentBack: issueStatusChanges.sentBack, at: issueStatusChanges.createdAt,
      }).from(issueStatusChanges)
        .innerJoin(issues, and(eq(issues.tenantId, issueStatusChanges.tenantId), eq(issues.id, issueStatusChanges.issueId)))
        .where(and(eq(issueStatusChanges.tenantId, actor.tenantId), inArray(issues.projectId, projectIds))),
    ]);
    return computeFlowMetrics(projectId, statuses, changes.map(change => ({ ...change, at: new Date(change.at).toISOString() })), placements, new Date(), parsed.weeks);
  }

  /** A project's statuses, archived ones included, in stage order and then position. */
  async listStatuses(actor: Actor, projectId: string): Promise<ProjectStatusView[]> {
    await this.requireProject(actor, projectId);
    const rows = await moduleReadDatabase(this.runtime).select().from(projectStatuses)
      .where(and(eq(projectStatuses.tenantId, actor.tenantId), eq(projectStatuses.projectId, projectId)))
      .orderBy(asc(projectStatuses.position), asc(projectStatuses.createdAt), asc(projectStatuses.id));
    const stageOrder = issueStatusSchema.options;
    return rows.sort((left, right) => stageOrder.indexOf(left.stage) - stageOrder.indexOf(right.stage)).map(row => ({
      id: row.id, projectId: row.projectId, name: row.name, stage: row.stage, color: row.color, position: row.position,
      description: row.description, archived: row.archived, rowVersion: row.rowVersion, handlerRole: row.handlerRole,
      claimable: row.claimable, requiresNote: row.requiresNote, entryFields: row.entryFields, wipLimit: row.wipLimit,
    }));
  }

  /** How the project names and shows its stages, statuses and priority levels. */
  async getWorkflow(actor: Actor, projectId: string): Promise<ProjectWorkflowView> {
    const { project, membership } = await this.requireProject(actor, projectId);
    return this.workflowView(moduleReadDatabase(this.runtime), actor.tenantId, projectId, membership.role === 'manager' && !project.archived);
  }

  /**
   * Renames a stage or switches an optional one off; a stage still holding work, or review while strict work is open,
   * stays on. Switching off only hides the stage where work is shown and chosen: a reopened strict item may still need review.
   */
  async updateStage(actor: Actor, projectId: string, stage: IssueStatus, input: ProjectStageUpdateInput): Promise<ProjectWorkflowView> {
    const parsed = projectStageUpdateInputSchema.parse(input);
    const target = issueStatusSchema.parse(stage);
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_stage', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      if (!parsed.enabled) {
        if (!(optionalStages as readonly IssueStatus[]).includes(target)) throw new DomainError(409, 'STAGE_REQUIRED', `阶段「${issueStageLabels[target]}」不能停用`);
        const [used] = await tx.select({ id: issues.id }).from(issues)
          .where(and(eq(issues.tenantId, actor.tenantId), eq(issues.projectId, projectId), eq(issues.status, target))).limit(1);
        if (used) throw new DomainError(409, 'STAGE_IN_USE', '该阶段中还有工作项，不能停用');
        if (target === 'review') {
          const [strict] = await tx.select({ id: issues.id }).from(issues).where(and(
            eq(issues.tenantId, actor.tenantId), eq(issues.projectId, projectId), sql`${issues.workflow}->>'preset' = 'strict'`,
            sql`${issues.status} not in ('done', 'cancelled')`,
          )).limit(1);
          const [project] = await tx.select({ scenario: projects.scenario }).from(projects).where(and(eq(projects.tenantId, actor.tenantId), eq(projects.id, projectId)));
          if (strict || project?.scenario.preset === 'strict') throw new DomainError(409, 'STAGE_REQUIRED_BY_WORKFLOW', '严格安排需要验收阶段，不能停用');
        }
      }
      if (parsed.gates && !(gatedStages as readonly IssueStatus[]).includes(target)) {
        throw new DomainError(400, 'STAGE_GATES_UNSUPPORTED', '只有待验收和已完成阶段可以设置门禁');
      }
      const values = { label: parsed.label, enabled: parsed.enabled, ...(parsed.gates ? { gates: parsed.gates } : {}) };
      await tx.insert(projectStageSettings).values({ tenantId: actor.tenantId, projectId, stage: target, ...values })
        .onConflictDoUpdate({ target: [projectStageSettings.tenantId, projectStageSettings.projectId, projectStageSettings.stage], set: values });
      await this.audit(tx, actor, 'workflow.stage_updated', projectId, { stage: target, label: parsed.label, enabled: parsed.enabled, ...(parsed.gates ? { gates: parsed.gates } : {}) });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  /** Changes how a work item type is shown and whether it can be chosen; `feature`, the default, stays enabled. */
  async updateKind(actor: Actor, projectId: string, kind: IssueKind, input: ProjectKindUpdateInput): Promise<ProjectWorkflowView> {
    const parsed = projectKindUpdateInputSchema.parse(input);
    const target = issueKindSchema.parse(kind);
    if (target === 'feature' && !parsed.enabled) throw new DomainError(409, 'KIND_REQUIRED', '“需求”是默认类型，不能停用');
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_kind', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const values = { label: parsed.label, color: parsed.color, enabled: parsed.enabled };
      await tx.insert(projectKindSettings).values({ tenantId: actor.tenantId, projectId, kind: target, ...values })
        .onConflictDoUpdate({ target: [projectKindSettings.tenantId, projectKindSettings.projectId, projectKindSettings.kind], set: values });
      await this.audit(tx, actor, 'workflow.kind_updated', projectId, { kind: target, ...values });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  /** Adds a status rule at the end of the project's rules; the actor becomes the one the rule runs as. */
  async createStatusRule(actor: Actor, projectId: string, input: ProjectStatusRuleInput): Promise<ProjectWorkflowView> {
    const parsed = projectStatusRuleInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.create_status_rule', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const values = await this.statusRuleValues(tx, actor.tenantId, projectId, parsed);
      const [last] = await tx.select({ position: sql<number | null>`max(${projectStatusRules.position})` }).from(projectStatusRules)
        .where(and(eq(projectStatusRules.tenantId, actor.tenantId), eq(projectStatusRules.projectId, projectId)));
      const [row] = await tx.insert(projectStatusRules).values({
        tenantId: actor.tenantId, projectId, ...values, position: last?.position === null || last?.position === undefined ? 0 : Number(last.position) + 1,
        savedBy: actor.personId,
      }).returning();
      await this.audit(tx, actor, 'workflow.status_rule_created', row!.id, { projectId, ...values });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  /** Changes a status rule; whoever saves it is the one it runs as from now on. */
  async updateStatusRule(actor: Actor, projectId: string, ruleId: string, input: ProjectStatusRuleUpdateInput): Promise<ProjectWorkflowView> {
    const { version, ...rule } = projectStatusRuleUpdateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_status_rule', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      await this.lockStatusRule(tx, actor.tenantId, projectId, ruleId, version);
      const values = await this.statusRuleValues(tx, actor.tenantId, projectId, rule);
      await tx.update(projectStatusRules).set({ ...values, savedBy: actor.personId, rowVersion: sql`${projectStatusRules.rowVersion} + 1` })
        .where(and(eq(projectStatusRules.tenantId, actor.tenantId), eq(projectStatusRules.id, ruleId)));
      await this.audit(tx, actor, 'workflow.status_rule_updated', ruleId, { projectId, ...values });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  async deleteStatusRule(actor: Actor, projectId: string, ruleId: string, input: ProjectStatusRuleDeleteInput): Promise<ProjectWorkflowView> {
    const parsed = projectStatusRuleDeleteInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.delete_status_rule', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const rule = await this.lockStatusRule(tx, actor.tenantId, projectId, ruleId, parsed.version);
      await tx.delete(projectStatusRules).where(and(eq(projectStatusRules.tenantId, actor.tenantId), eq(projectStatusRules.id, ruleId)));
      await this.audit(tx, actor, 'workflow.status_rule_deleted', ruleId, { projectId, trigger: rule.trigger, toStatusId: rule.toStatusId });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  async reorderStatusRules(actor: Actor, projectId: string, input: ProjectStatusRuleReorderInput): Promise<ProjectWorkflowView> {
    const parsed = projectStatusRuleReorderInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.reorder_status_rules', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const rows = await tx.select({ id: projectStatusRules.id }).from(projectStatusRules)
        .where(and(eq(projectStatusRules.tenantId, actor.tenantId), eq(projectStatusRules.projectId, projectId))).for('update');
      if (rows.length !== parsed.ruleIds.length || rows.some(row => !parsed.ruleIds.includes(row.id))) {
        throw new DomainError(409, 'STATUS_RULES_CHANGED', '规则已被其他操作修改，请刷新后重试');
      }
      for (const [position, id] of parsed.ruleIds.entries()) {
        await tx.update(projectStatusRules).set({ position }).where(and(eq(projectStatusRules.tenantId, actor.tenantId), eq(projectStatusRules.id, id)));
      }
      await this.audit(tx, actor, 'workflow.status_rules_reordered', projectId, { ruleIds: parsed.ruleIds });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  /** Adds a default handler rule after the status's other rules; the person must hold the status's role duty. */
  async createHandlerRule(actor: Actor, projectId: string, input: ProjectHandlerRuleInput): Promise<ProjectWorkflowView> {
    const parsed = projectHandlerRuleInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.create_handler_rule', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      await this.assertHandlerRule(tx, actor.tenantId, projectId, parsed.statusId, parsed);
      const [last] = await tx.select({ position: sql<number | null>`max(${projectHandlerRules.position})` }).from(projectHandlerRules)
        .where(and(eq(projectHandlerRules.tenantId, actor.tenantId), eq(projectHandlerRules.statusId, parsed.statusId)));
      const [row] = await tx.insert(projectHandlerRules).values({
        tenantId: actor.tenantId, projectId, ...parsed, position: last?.position === null || last?.position === undefined ? 0 : Number(last.position) + 1,
      }).returning();
      await this.audit(tx, actor, 'workflow.handler_rule_created', row!.id, { projectId, ...parsed });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  async updateHandlerRule(actor: Actor, projectId: string, ruleId: string, input: ProjectHandlerRuleUpdateInput): Promise<ProjectWorkflowView> {
    const { version, ...fields } = projectHandlerRuleUpdateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_handler_rule', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const rule = await this.lockHandlerRule(tx, actor.tenantId, projectId, ruleId, version);
      await this.assertHandlerRule(tx, actor.tenantId, projectId, rule.statusId, fields);
      await tx.update(projectHandlerRules).set({ ...fields, rowVersion: sql`${projectHandlerRules.rowVersion} + 1` })
        .where(and(eq(projectHandlerRules.tenantId, actor.tenantId), eq(projectHandlerRules.id, ruleId)));
      await this.audit(tx, actor, 'workflow.handler_rule_updated', ruleId, { projectId, ...fields });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  async deleteHandlerRule(actor: Actor, projectId: string, ruleId: string, input: ProjectStatusRuleDeleteInput): Promise<ProjectWorkflowView> {
    const parsed = projectStatusRuleDeleteInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.delete_handler_rule', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      await this.lockHandlerRule(tx, actor.tenantId, projectId, ruleId, parsed.version);
      await tx.delete(projectHandlerRules).where(and(eq(projectHandlerRules.tenantId, actor.tenantId), eq(projectHandlerRules.id, ruleId)));
      await this.audit(tx, actor, 'workflow.handler_rule_deleted', ruleId, { projectId });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  private async assertHandlerRule(
    tx: Transaction, tenantId: string, projectId: string, statusId: string, rule: { moduleId: string | null; personId: string },
  ): Promise<void> {
    const [status] = await tx.select().from(projectStatuses)
      .where(and(eq(projectStatuses.tenantId, tenantId), eq(projectStatuses.projectId, projectId), eq(projectStatuses.id, statusId)));
    if (!status) throw new DomainError(404, 'STATUS_NOT_FOUND', '状态不存在或不属于该项目');
    const role = appointedRole(status.handlerRole);
    if (!role) throw new DomainError(409, 'HANDLER_RULE_ROLE', `「${status.name}」的处理人不是评审、测试、验收或发布角色，不需要默认处理人`);
    if (rule.moduleId) await this.requireActiveModule(tx, tenantId, projectId, rule.moduleId);
    await this.requireRoleHolder(tx, tenantId, projectId, rule.personId, role, 'rule', true);
  }

  private async lockHandlerRule(tx: Transaction, tenantId: string, projectId: string, ruleId: string, version: number) {
    const [rule] = await tx.select().from(projectHandlerRules).where(and(
      eq(projectHandlerRules.tenantId, tenantId), eq(projectHandlerRules.projectId, projectId), eq(projectHandlerRules.id, ruleId),
    )).for('update');
    if (!rule) throw new DomainError(404, 'HANDLER_RULE_NOT_FOUND', '默认处理人规则不存在或不属于该项目');
    if (rule.rowVersion !== version) throw new DomainError(409, 'HANDLER_RULE_VERSION_CONFLICT', '规则已被其他操作更新，请刷新后重试');
    return rule;
  }

  /**
   * Gives a strict project without status rules the rules that match the old fixed behaviour: an opened, ready or merged
   * PR by the assignee submits the work for review. Called when a code connection starts driving work.
   */
  async ensureDefaultStatusRules(actor: Actor, projectId: string): Promise<void> {
    await tenantTransaction(this.runtime, actor, 'work', 'work.default_status_rules', async tx => {
      const { project } = await this.requireWritableProject(actor, projectId, true, tx);
      if (project.scenario.preset !== 'strict') return;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`status-rules:${projectId}`}))`);
      const [existing] = await tx.select({ id: projectStatusRules.id }).from(projectStatusRules)
        .where(and(eq(projectStatusRules.tenantId, actor.tenantId), eq(projectStatusRules.projectId, projectId))).limit(1);
      if (existing) return;
      const review = await this.targetStatus(tx, actor.tenantId, projectId, 'review', undefined);
      await tx.insert(projectStatusRules).values((['pr_opened', 'pr_ready', 'pr_merged'] as const).map((trigger, position) => ({
        tenantId: actor.tenantId, projectId, trigger, toStatusId: review.id, requireAuthorAssignee: true, position, savedBy: actor.personId,
      })));
      await this.audit(tx, actor, 'workflow.status_rules_defaulted', projectId, { toStatusId: review.id });
    });
  }

  /**
   * Runs the first of the project's rules for `trigger` that matches the work item, as the manager who saved it, and
   * says what happened; null when no rule applies.
   */
  async applyStatusRules(
    tenantId: string, issueId: string, trigger: StatusRuleTrigger, context: { authorPersonId?: string | null; environment?: string | null },
  ): Promise<string | null> {
    const db = this.runtime.db;
    const [issue] = await db.select().from(issues).where(and(eq(issues.tenantId, tenantId), eq(issues.id, issueId)));
    if (!issue) return null;
    const rules = await db.select().from(projectStatusRules).where(and(
      eq(projectStatusRules.tenantId, tenantId), eq(projectStatusRules.projectId, issue.projectId), eq(projectStatusRules.trigger, trigger),
    )).orderBy(asc(projectStatusRules.position), asc(projectStatusRules.createdAt));
    const rule = rules.find(candidate => (candidate.fromStatusIds.length === 0 || candidate.fromStatusIds.includes(issue.statusId))
      && (candidate.environment === null || candidate.environment === context.environment));
    if (!rule) return null;
    const [target] = await db.select().from(projectStatuses).where(and(eq(projectStatuses.tenantId, tenantId), eq(projectStatuses.id, rule.toStatusId)));
    const name = `${statusRuleTriggerLabels[trigger]} → ${target?.name ?? '?'}`;
    if (!target || target.archived) return `${issue.key} 未按规则「${name}」推进：目标状态已停用`;
    if (target.id === issue.statusId) return null;
    if (rule.requireAuthorAssignee && trigger !== 'deployment_succeeded' && (!context.authorPersonId || context.authorPersonId !== issue.assigneeId)) {
      return `${issue.key} 未按规则「${name}」推进：PR 作者不是负责人`;
    }
    const actor: Actor = { tenantId, personId: rule.savedBy };
    const note = `状态规则：${name}`;
    try {
      if (target.stage === issue.status) {
        await this.moveIssueStatus(actor, issue.id, { version: issue.rowVersion, statusId: target.id }, undefined, { via: 'webhook', rule: note });
      } else if ((issue.status === 'planned' && target.stage === 'active') || (issue.status === 'active' && target.stage === 'review')) {
        await this.transitionIssue(actor, issue.id, { version: issue.rowVersion, status: target.stage, statusId: target.id }, undefined, 'webhook', { rule: note });
      } else {
        return `${issue.key} 未按规则「${name}」推进：不能从当前阶段直接进入该状态`;
      }
      return `${issue.key} 已按规则「${name}」推进`;
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      return `${issue.key} 未按规则「${name}」推进：${error.message}`;
    }
  }

  /** Checks a rule against the project's statuses: it targets an active or review status and reads statuses of this project. */
  private async statusRuleValues(tx: Transaction, tenantId: string, projectId: string, input: StatusRuleFields) {
    const ids = [input.toStatusId, ...input.fromStatusIds];
    const rows = await tx.select().from(projectStatuses).where(and(eq(projectStatuses.tenantId, tenantId), eq(projectStatuses.projectId, projectId), inArray(projectStatuses.id, ids)));
    const target = rows.find(row => row.id === input.toStatusId);
    if (!target) throw new DomainError(404, 'STATUS_NOT_FOUND', '目标状态不存在或不属于该项目');
    if (target.archived) throw new DomainError(409, 'STATUS_ARCHIVED', `状态「${target.name}」已停用`);
    if (target.stage !== 'active' && target.stage !== 'review') throw new DomainError(409, 'RULE_TARGET_INVALID', '状态规则只能推进到进行中或待验收阶段的状态');
    if (input.fromStatusIds.some(id => !rows.some(row => row.id === id))) throw new DomainError(404, 'STATUS_NOT_FOUND', '来源状态不存在或不属于该项目');
    const deployment = input.trigger === 'deployment_succeeded';
    if (input.environment && !deployment) throw new DomainError(400, 'RULE_ENVIRONMENT_INVALID', '只有部署规则可以限定环境');
    return {
      trigger: input.trigger, environment: deployment ? input.environment : null, fromStatusIds: input.fromStatusIds, toStatusId: input.toStatusId,
      requireAuthorAssignee: deployment ? false : input.requireAuthorAssignee,
    };
  }

  private async lockStatusRule(tx: Transaction, tenantId: string, projectId: string, ruleId: string, version: number) {
    const [rule] = await tx.select().from(projectStatusRules).where(and(
      eq(projectStatusRules.tenantId, tenantId), eq(projectStatusRules.projectId, projectId), eq(projectStatusRules.id, ruleId),
    )).for('update');
    if (!rule) throw new DomainError(404, 'STATUS_RULE_NOT_FOUND', '状态规则不存在或不属于该项目');
    if (rule.rowVersion !== version) throw new DomainError(409, 'STATUS_RULE_VERSION_CONFLICT', '状态规则已被其他操作更新，请刷新后重试');
    return rule;
  }

  /** Changes how a severity level is shown; the levels are fixed and always available. */
  async updateSeverityLevel(actor: Actor, projectId: string, level: IssueSeverity, input: ProjectSeverityUpdateInput): Promise<ProjectWorkflowView> {
    const parsed = projectSeverityUpdateInputSchema.parse(input);
    const target = issueSeveritySchema.parse(level);
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_severity_level', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const values = { label: parsed.label, color: parsed.color, description: parsed.description };
      await tx.insert(projectSeveritySettings).values({ tenantId: actor.tenantId, projectId, level: target, ...values })
        .onConflictDoUpdate({ target: [projectSeveritySettings.tenantId, projectSeveritySettings.projectId, projectSeveritySettings.level], set: values });
      await this.audit(tx, actor, 'workflow.severity_updated', projectId, { level: target, ...values });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  /** Renames one of the fixed issue roles in the project; an empty label restores the default name. */
  async updateRole(actor: Actor, projectId: string, role: IssueRole, input: ProjectRoleUpdateInput): Promise<ProjectWorkflowView> {
    const parsed = projectRoleUpdateInputSchema.parse(input);
    const target = issueRoleSchema.parse(role);
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_role', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const key = and(eq(projectRoleSettings.tenantId, actor.tenantId), eq(projectRoleSettings.projectId, projectId), eq(projectRoleSettings.role, target));
      if (parsed.label) {
        await tx.insert(projectRoleSettings).values({ tenantId: actor.tenantId, projectId, role: target, label: parsed.label })
          .onConflictDoUpdate({ target: [projectRoleSettings.tenantId, projectRoleSettings.projectId, projectRoleSettings.role], set: { label: parsed.label } });
      } else {
        await tx.delete(projectRoleSettings).where(key);
      }
      await this.audit(tx, actor, 'workflow.role_updated', projectId, { role: target, label: parsed.label });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  /** Changes how a priority level is shown and whether it can be chosen; `medium`, the default, stays enabled. */
  async updatePriorityLevel(actor: Actor, projectId: string, level: IssuePriority, input: ProjectPriorityUpdateInput): Promise<ProjectWorkflowView> {
    const parsed = projectPriorityUpdateInputSchema.parse(input);
    const target = issuePrioritySchema.parse(level);
    if (target === 'medium' && !parsed.enabled) throw new DomainError(409, 'PRIORITY_REQUIRED', '“中”是默认优先级，不能停用');
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_priority_level', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const values = { label: parsed.label, color: parsed.color, description: parsed.description, enabled: parsed.enabled };
      await tx.insert(projectPrioritySettings).values({ tenantId: actor.tenantId, projectId, level: target, ...values })
        .onConflictDoUpdate({ target: [projectPrioritySettings.tenantId, projectPrioritySettings.projectId, projectPrioritySettings.level], set: values });
      await this.audit(tx, actor, 'workflow.priority_updated', projectId, { level: target, ...values });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  async createStatus(actor: Actor, projectId: string, input: ProjectStatusCreateInput): Promise<ProjectWorkflowView> {
    const parsed = projectStatusCreateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.create_status', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const [counts] = await tx.select({
        active: sql<number>`count(*) filter (where not ${projectStatuses.archived})`,
        lastPosition: sql<number | null>`max(${projectStatuses.position}) filter (where ${projectStatuses.stage} = ${parsed.stage})`,
      }).from(projectStatuses).where(and(eq(projectStatuses.tenantId, actor.tenantId), eq(projectStatuses.projectId, projectId)));
      if (Number(counts?.active ?? 0) >= 50) throw new DomainError(409, 'STATUS_LIMIT', '每个项目最多 50 个启用的状态');
      await this.assertStatusNameFree(tx, actor.tenantId, projectId, parsed.name, null);
      const handlerRole = parsed.handlerRole === undefined ? defaultHandlerRoles[parsed.stage] : parsed.handlerRole;
      assertHandlerRoleFits(parsed.stage, handlerRole);
      const [row] = await tx.insert(projectStatuses).values({
        tenantId: actor.tenantId, projectId, name: parsed.name, stage: parsed.stage, color: parsed.color, description: parsed.description, handlerRole,
        claimable: parsed.claimable ?? parsed.stage === 'review', requiresNote: parsed.requiresNote, entryFields: parsed.entryFields, wipLimit: parsed.wipLimit,
        position: counts?.lastPosition === null || counts?.lastPosition === undefined ? 0 : Number(counts.lastPosition) + 1,
      }).returning();
      await this.audit(tx, actor, 'workflow.status_created', row!.id, { projectId, name: row!.name, stage: row!.stage });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  async updateStatus(actor: Actor, projectId: string, statusId: string, input: ProjectStatusUpdateInput): Promise<ProjectWorkflowView> {
    const { version, ...changes } = projectStatusUpdateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_status', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const status = await this.lockStatus(tx, actor.tenantId, projectId, statusId, version);
      if (changes.name !== undefined && !status.archived) await this.assertStatusNameFree(tx, actor.tenantId, projectId, changes.name, status.id);
      if (changes.handlerRole !== undefined) assertHandlerRoleFits(status.stage, changes.handlerRole);
      // Work already in the status keeps its handler; only work entering it later takes the new role.
      await tx.update(projectStatuses).set({ ...changes, rowVersion: sql`${projectStatuses.rowVersion} + 1` })
        .where(and(eq(projectStatuses.tenantId, actor.tenantId), eq(projectStatuses.id, status.id)));
      await this.audit(tx, actor, 'workflow.status_updated', status.id, {
        projectId, before: { name: status.name, color: status.color, description: status.description, handlerRole: status.handlerRole }, after: changes,
      });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  /** Orders the active statuses of a stage; the first one is where work lands when it enters the stage without a named status. */
  async reorderStatuses(actor: Actor, projectId: string, input: ProjectStatusReorderInput): Promise<ProjectWorkflowView> {
    const parsed = projectStatusReorderInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.reorder_statuses', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const rows = await tx.select().from(projectStatuses).where(and(
        eq(projectStatuses.tenantId, actor.tenantId), eq(projectStatuses.projectId, projectId), eq(projectStatuses.stage, parsed.stage),
      )).orderBy(asc(projectStatuses.position), asc(projectStatuses.createdAt), asc(projectStatuses.id)).for('update');
      const active = rows.filter(row => !row.archived);
      if (active.length !== parsed.statusIds.length || active.some(row => !parsed.statusIds.includes(row.id))) {
        throw new DomainError(409, 'STATUS_ORDER_STALE', '该阶段的状态已变化，请刷新后重新排序');
      }
      const order = [...parsed.statusIds, ...rows.filter(row => row.archived).map(row => row.id)];
      for (const [position, id] of order.entries()) {
        await tx.update(projectStatuses).set({ position, rowVersion: sql`${projectStatuses.rowVersion} + 1` })
          .where(and(eq(projectStatuses.tenantId, actor.tenantId), eq(projectStatuses.id, id)));
      }
      await this.audit(tx, actor, 'workflow.statuses_reordered', projectId, { stage: parsed.stage, statusIds: parsed.statusIds });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  /**
   * Archives a status. Work still in it first moves to another active status of the same stage, each move recorded in
   * the issue's history; a stage keeps at least one active status.
   */
  async archiveStatus(actor: Actor, projectId: string, statusId: string, input: ProjectStatusArchiveInput): Promise<ProjectWorkflowView> {
    const parsed = projectStatusArchiveInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.archive_status', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const status = await this.lockStatus(tx, actor.tenantId, projectId, statusId, parsed.version);
      if (status.archived) throw new DomainError(409, 'STATUS_ARCHIVED', `状态「${status.name}」已停用`);
      const siblings = await tx.select({ id: projectStatuses.id }).from(projectStatuses).where(and(
        eq(projectStatuses.tenantId, actor.tenantId), eq(projectStatuses.projectId, projectId), eq(projectStatuses.stage, status.stage),
        eq(projectStatuses.archived, false),
      ));
      if (siblings.length <= 1) throw new DomainError(409, 'STATUS_LAST_IN_STAGE', `阶段「${issueStageLabels[status.stage]}」至少保留一个启用的状态`);
      const held = await tx.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.statusId, status.id))).for('update');
      let target: ProjectStatusRecord | null = null;
      if (held.length > 0) {
        if (!parsed.moveToStatusId) throw new DomainError(409, 'STATUS_IN_USE', `还有 ${held.length} 项工作处于「${status.name}」，请选择迁往的状态`);
        target = await this.requireActiveStatus(tx, actor.tenantId, projectId, parsed.moveToStatusId);
        if (target.id === status.id || target.stage !== status.stage) throw new DomainError(409, 'STATUS_STAGE_MISMATCH', '只能迁往同一阶段的其他启用状态');
        const note = `状态「${status.name}」停用，迁至「${target.name}」`;
        for (const issue of held) {
          const [moved] = await tx.update(issues).set({ statusId: target.id, rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: new Date().toISOString() })
            .where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id))).returning();
          await this.recordStatusChange(tx, actor, issue, moved!, {}, note);
        }
      }
      await tx.update(projectStatuses).set({ archived: true, rowVersion: sql`${projectStatuses.rowVersion} + 1` })
        .where(and(eq(projectStatuses.tenantId, actor.tenantId), eq(projectStatuses.id, status.id)));
      await this.audit(tx, actor, 'workflow.status_archived', status.id, { projectId, name: status.name, movedTo: target?.id ?? null, movedIssueIds: held.map(issue => issue.id) });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  /** Puts an archived status back at the end of its stage. */
  async restoreStatus(actor: Actor, projectId: string, statusId: string, input: ProjectStatusRestoreInput): Promise<ProjectWorkflowView> {
    const parsed = projectStatusRestoreInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.restore_status', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const status = await this.lockStatus(tx, actor.tenantId, projectId, statusId, parsed.version);
      if (!status.archived) throw new DomainError(409, 'STATUS_NOT_ARCHIVED', `状态「${status.name}」未停用`);
      await this.assertStatusNameFree(tx, actor.tenantId, projectId, status.name, status.id);
      const [last] = await tx.select({ position: sql<number | null>`max(${projectStatuses.position})` }).from(projectStatuses).where(and(
        eq(projectStatuses.tenantId, actor.tenantId), eq(projectStatuses.projectId, projectId), eq(projectStatuses.stage, status.stage),
      ));
      await tx.update(projectStatuses).set({ archived: false, position: Number(last?.position ?? 0) + 1, rowVersion: sql`${projectStatuses.rowVersion} + 1` })
        .where(and(eq(projectStatuses.tenantId, actor.tenantId), eq(projectStatuses.id, status.id)));
      await this.audit(tx, actor, 'workflow.status_restored', status.id, { projectId, name: status.name });
      return this.workflowView(tx, actor.tenantId, projectId, true);
    });
  }

  /** The issue's status history, oldest first. */
  async listStatusChanges(actor: Actor, issueId: string): Promise<IssueStatusChangeView[]> {
    await this.getIssue(actor, issueId);
    const rows = await moduleReadDatabase(this.runtime).select().from(issueStatusChanges)
      .where(and(eq(issueStatusChanges.tenantId, actor.tenantId), eq(issueStatusChanges.issueId, issueId)))
      .orderBy(asc(issueStatusChanges.createdAt), asc(issueStatusChanges.id));
    return rows.map(row => ({
      id: row.id, issueId: row.issueId, fromStatusId: row.fromStatusId, toStatusId: row.toStatusId, fromStage: row.fromStage,
      toStage: row.toStage, actorId: row.actorId, via: row.via, runId: row.runId, note: row.note, createdAt: row.createdAt,
      fromHandlerId: row.fromHandlerId, toHandlerId: row.toHandlerId, fields: row.fields, sentBack: row.sentBack, cancelReason: row.cancelReason,
    }));
  }

  /**
   * The issue's way through the seven stages: each stay with its entry, exit and handler, against the plan dates, as
   * `computeIssueTimeline` reads the status history. Whoever may read the issue may read its timeline.
   */
  /** The work item's deliverables by stage; whether each is met for everyone, the PRs behind it for repository readers. */
  async getIssueDeliverables(actor: Actor, issueId: string): Promise<IssueDeliverablesView> {
    await this.getIssue(actor, issueId);
    const [issue] = await moduleReadDatabase(this.runtime).select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
    if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
    return issueDeliverables(this.runtime, actor, issue);
  }

  createDeliverableSlot(actor: Actor, projectId: string, input: DeliverableSlotCreateInput): Promise<ProjectDeliverableSlotView> {
    return createDeliverableSlot(this.runtime, this, actor, projectId, input);
  }

  updateDeliverableSlot(actor: Actor, projectId: string, slotId: string, input: DeliverableSlotUpdateInput) {
    return updateDeliverableSlot(this.runtime, this, actor, projectId, slotId, input);
  }

  reorderDeliverableSlots(actor: Actor, projectId: string, input: DeliverableSlotReorderInput) {
    return reorderDeliverableSlots(this.runtime, this, actor, projectId, input);
  }

  deleteDeliverableSlot(actor: Actor, projectId: string, slotId: string, input: DeliverableSlotDeleteInput): Promise<ProjectDeliverableSlotView> {
    return deleteDeliverableSlot(this.runtime, this, actor, projectId, slotId, input);
  }

  restoreDeliverableSlot(actor: Actor, projectId: string, slot: ProjectDeliverableSlotView): Promise<void> {
    return restoreDeliverableSlot(this.runtime, this, actor, projectId, slot);
  }

  async getIssueTimeline(actor: Actor, issueId: string, now = new Date()): Promise<IssueTimelineView> {
    const issue = await this.getIssue(actor, issueId);
    const db = moduleReadDatabase(this.runtime);
    const [changes, workflow, tenant] = await Promise.all([
      db.select().from(issueStatusChanges)
        .where(and(eq(issueStatusChanges.tenantId, actor.tenantId), eq(issueStatusChanges.issueId, issueId)))
        .orderBy(asc(issueStatusChanges.createdAt), asc(issueStatusChanges.id)),
      this.workflowView(db, actor.tenantId, issue.projectId, false),
      db.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, actor.tenantId)).then(rows => rows[0]),
    ]);
    const known = new Set(workflow.statuses.map(status => status.id));
    const foreign = [...new Set(changes.flatMap(change => [change.fromStatusId, change.toStatusId]))]
      .filter((id): id is string => Boolean(id) && !known.has(id!));
    const elsewhere = foreign.length ? await db.select().from(projectStatuses)
      .where(and(eq(projectStatuses.tenantId, actor.tenantId), inArray(projectStatuses.id, foreign))) : [];
    const roleHolders = {
      creator: issue.ownerId, assignee: issue.assigneeId, reviewer: issue.reviewerId, tester: issue.testerId,
      acceptor: issue.acceptorId, releaser: issue.releaserId,
    };
    const personIds = [...new Set([...Object.values(roleHolders), ...changes.flatMap(change => [change.fromHandlerId, change.toHandlerId])]
      .filter((id): id is string => Boolean(id)))];
    const named = personIds.length ? await db.select({ id: people.id, name: people.name }).from(people)
      .where(and(eq(people.tenantId, actor.tenantId), inArray(people.id, personIds))) : [];
    return computeIssueTimeline({
      issue: {
        id: issue.id, status: issue.status, statusId: issue.statusId, plannedStart: issue.plannedStart, plannedEnd: issue.plannedEnd,
        committedDueAt: issue.committedDueAt, targetDate: issue.targetDate, people: roleHolders,
      },
      changes: changes.map(change => ({
        fromStatusId: change.fromStatusId, toStatusId: change.toStatusId, fromStage: change.fromStage, toStage: change.toStage,
        fromHandlerId: change.fromHandlerId, toHandlerId: change.toHandlerId, sentBack: change.sentBack, at: change.createdAt,
      })),
      statuses: [
        ...workflow.statuses.map(status => ({
          id: status.id, name: status.name, stage: status.stage, handlerRole: status.handlerRole, position: status.position, archived: status.archived,
        })),
        // Statuses of projects the item was moved out of, so its stays there keep their names.
        ...elsewhere.map(status => ({ id: status.id, name: status.name, stage: status.stage, handlerRole: status.handlerRole, position: status.position, archived: true })),
      ],
      stages: workflow.stages.map(stage => ({ stage: stage.stage, label: stage.label, enabled: stage.enabled })),
      roleLabels: Object.fromEntries(workflow.roles.map(role => [role.role, role.label])),
      personNames: new Map(named.map(person => [person.id, person.name])),
      now, timeZone: tenant?.timezone ?? 'Asia/Shanghai',
    });
  }

  /** The issue's status history and the operations recorded on it, newest first; whoever may read the issue may read them. */
  async getIssueActivity(actor: Actor, issueId: string): Promise<IssueActivityView> {
    const issue = await this.getIssue(actor, issueId);
    const db = moduleReadDatabase(this.runtime);
    const [changes, commands, statusRows] = await Promise.all([
      db.select().from(issueStatusChanges)
        .where(and(eq(issueStatusChanges.tenantId, actor.tenantId), eq(issueStatusChanges.issueId, issueId)))
        .orderBy(desc(issueStatusChanges.createdAt), desc(issueStatusChanges.id)).limit(200),
      db.select().from(commandActivities).where(and(
        eq(commandActivities.tenantId, actor.tenantId), eq(commandActivities.status, 'executed'),
        sql`${commandActivities.subject}->>'type' = 'issue'`, sql`${commandActivities.subject}->>'id' = ${issueId}`,
      )).orderBy(desc(sql`coalesce(${commandActivities.decidedAt}, ${commandActivities.createdAt})`), desc(commandActivities.id)).limit(200),
      // The project's statuses, and those of projects the item was moved out of.
      db.select({ id: projectStatuses.id, name: projectStatuses.name }).from(projectStatuses)
        .where(and(eq(projectStatuses.tenantId, actor.tenantId), or(
          eq(projectStatuses.projectId, issue.projectId),
          sql`${projectStatuses.id} in (select from_status_id from issue_status_changes where tenant_id = ${actor.tenantId} and issue_id = ${issueId}
            union select to_status_id from issue_status_changes where tenant_id = ${actor.tenantId} and issue_id = ${issueId})`,
        ))),
    ]);
    const personIds = [...new Set([
      ...changes.flatMap(change => [change.actorId, change.fromHandlerId, change.toHandlerId]), ...commands.map(command => command.actorId),
    ].filter((id): id is string => Boolean(id)))];
    const named = personIds.length ? await db.select({ id: people.id, name: people.name }).from(people)
      .where(and(eq(people.tenantId, actor.tenantId), inArray(people.id, personIds))) : [];
    const name = (id: string | null) => id ? named.find(person => person.id === id)?.name ?? null : null;
    const statusName = (id: string | null) => id ? statusRows.find(status => status.id === id)?.name ?? null : null;
    return {
      issueId,
      statusChanges: changes.map(row => ({
        id: row.id, issueId: row.issueId, fromStatusId: row.fromStatusId, toStatusId: row.toStatusId, fromStage: row.fromStage,
        toStage: row.toStage, actorId: row.actorId, via: row.via, runId: row.runId, note: row.note, createdAt: row.createdAt,
        fromHandlerId: row.fromHandlerId, toHandlerId: row.toHandlerId, fields: row.fields, sentBack: row.sentBack, cancelReason: row.cancelReason,
        actorName: name(row.actorId) ?? '', fromStatusName: statusName(row.fromStatusId), toStatusName: statusName(row.toStatusId) ?? '',
        fromHandlerName: name(row.fromHandlerId), toHandlerName: name(row.toHandlerId),
      })),
      commands: commands.map(row => ({
        id: row.id, command: row.command, via: row.via, client: row.clientName, actorId: row.actorId, actorName: name(row.actorId) ?? '', summary: row.summary,
        createdAt: row.decidedAt ?? row.createdAt, undoneAt: row.undoneAt,
      })),
    };
  }

  /**
   * Moves an issue to another status of its current stage; moving between stages is a transition. The current handler
   * (the assignee while nobody handles it) or a project manager may move open work; for finished work the status is its
   * closing conclusion, which only managers change. `undo` is for the command bus taking back the actor's own move.
   */
  async moveIssueStatus(
    actor: Actor, issueId: string, input: MoveIssueStatusInput, run?: { id: string; token: string }, options: { undo?: boolean; via?: StatusChangeVia; rule?: string } = {},
  ): Promise<IssueView> {
    const parsed = moveIssueStatusInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.move_issue_status', async tx => {
      const issue = await this.lockIssue(tx, actor.tenantId, issueId);
      if (run) await this.assertWritableRun(tx, actor, issue.projectId, run);
      const authorization = await this.requireWritableProject(actor, issue.projectId, false, tx);
      if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      const target = await this.requireActiveStatus(tx, actor.tenantId, issue.projectId, parsed.statusId);
      if (target.stage !== issue.status) throw new DomainError(409, 'STATUS_STAGE_MISMATCH', '只能移到同一阶段的其他状态，跨阶段请使用流转');
      if (target.id === issue.statusId) throw new DomainError(409, 'STATUS_UNCHANGED', '工作项已处于该状态');
      const closed = issue.status === 'done' || issue.status === 'cancelled';
      // Undoing takes back the actor's own move, which may have handed the work to someone else.
      if (authorization.membership.role !== 'manager' && (closed || !(options.undo || options.rule !== undefined || drivesIssue(issue, actor.personId)))) {
        throw new DomainError(403, 'STATUS_MOVE_DENIED', closed ? '仅项目管理员可以修改已结束工作项的结论' : '仅当前处理人或项目管理员可以移动状态');
      }
      // Undoing puts work back where it was; that status's entry requirements were met when it first got there.
      const via: StatusChangeVia = options.undo ? 'system' : options.via ?? (run ? 'agent' : 'ui');
      const plan = await this.planHandoff(tx, actor, issue, target, parsed.handoff, parsed.note ?? null, via, authorization.membership.role === 'manager');
      const check = await this.checkTransition(tx, actor, issue, {
        status: target, manager: authorization.membership.role === 'manager', input: { handoff: parsed.handoff, note: parsed.note ?? null, via },
      });
      if (!check.allowed) throw transitionBlockedError(check.blockers);
      const [updated] = await tx.update(issues).set({
        statusId: target.id, ...plan.roles, rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: new Date().toISOString(),
      }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id), eq(issues.rowVersion, parsed.version))).returning();
      if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      await this.recordStatusChange(tx, actor, issue, updated, { via: via === 'system' ? undefined : via, runId: run?.id ?? null }, plan.note ?? options.rule ?? null, plan.fields);
      await this.audit(tx, actor, 'issue.status_moved', issue.id, { from: issue.statusId, to: target.id, note: plan.note });
      await this.notifyHandoff(tx, actor, issue, updated, target, plan.note, []);
      return (await this.toIssueViews(actor, [updated], await this.authorizedProjectIds(actor), tx))[0]!;
    });
  }

  /**
   * Where "通过" on a handoff card takes the issue: the next active status in workflow order, leaving out cancellation,
   * when moving there asks for nothing more (note, entry fields or a handler to name). Gates are judged on the click.
   */
  private async nextHandoffStatus(tx: Transaction, issue: IssueRecord): Promise<ProjectWorkflowStatusView | null> {
    const workflow = await this.workflowView(tx, issue.tenantId, issue.projectId, false);
    const enabled = new Set(workflow.stages.filter(stage => stage.enabled).map(stage => stage.stage));
    const ordered = workflow.statuses.filter(status => !status.archived && status.stage !== 'cancelled'
      && (enabled.has(status.stage) || status.id === issue.statusId));
    const next = ordered[ordered.findIndex(status => status.id === issue.statusId) + 1];
    if (!next || ordered.every(status => status.id !== issue.statusId)) return null;
    const role = appointedRole(next.handlerRole);
    const defaultPerson = role && !issue[`${role}Id`] ? await this.defaultHandler(tx, issue, next.id, role) : null;
    if (next.requiresNote || next.entryFields.length > 0 || handoffNeed(issue, next, defaultPerson)?.mustChoose) return null;
    return next;
  }

  /** The move "通过" on a handoff card makes for the actor, or why it cannot be made from the card. */
  async handoffPass(actor: Actor, issueId: string, version: number): Promise<IssueTransitionOption> {
    const transitions = await this.listTransitions(actor, issueId);
    if (transitions.version !== version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已有新的变化，卡片已过期，请打开详情处理');
    const next = await tenantTransaction(this.runtime, actor, 'work', 'work.handoff_pass', async tx => {
      const [issue] = await tx.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
      return issue ? this.nextHandoffStatus(tx, issue) : null;
    });
    if (!next) throw new DomainError(409, 'HANDOFF_PASS_UNAVAILABLE', '下一步需要补充信息，请打开详情处理');
    const option = transitions.options.find(candidate => candidate.statusId === next.id);
    if (!option?.action || option.needsReason || !['move', 'start', 'submit', 'complete'].includes(option.action)) {
      throw new DomainError(409, 'HANDOFF_PASS_UNAVAILABLE', option?.reason ?? `不能从卡片推进到「${next.name}」，请打开详情处理`);
    }
    if (!option.available) throw new DomainError(409, 'HANDOFF_PASS_UNAVAILABLE', option.reason ?? `暂不能推进到「${next.name}」`);
    return option;
  }

  /** Moves handed-off work on to the next status from the Feishu card, through the same commands and gates as the page. */
  async passHandoff(actor: Actor, issueId: string, version: number): Promise<IssueView> {
    const option = await this.handoffPass(actor, issueId, version);
    return option.action === 'move'
      ? this.moveIssueStatus(actor, issueId, { version, statusId: option.statusId }, undefined, { via: 'webhook' })
      : this.transitionIssue(actor, issueId, { version, status: option.stage as TransitionInput['status'], statusId: option.statusId }, undefined, 'webhook');
  }

  /**
   * Takes an issue waiting in the claim queue: a writable member holding the duty of the status's handler role becomes
   * that role's person, and so the handler. The issue lock lets only one of two claimers through.
   */
  async claimIssue(actor: Actor, issueId: string, input: ClaimIssueInput, run?: { id: string; token: string }): Promise<IssueView> {
    const parsed = claimIssueInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.claim_issue', async tx => {
      const issue = await this.lockIssue(tx, actor.tenantId, issueId);
      if (run) await this.assertWritableRun(tx, actor, issue.projectId, run);
      await this.requireWritableProject(actor, issue.projectId, false, tx);
      if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      const role = appointedRole(issue.handlerRole);
      if (!role || issue.handlerId) throw new DomainError(409, 'ISSUE_NOT_CLAIMABLE', '该工作项没有在等待认领');
      await this.assertClaimant(tx, actor, issue.projectId, role);
      const [updated] = await tx.update(issues).set({
        [`${role}Id`]: actor.personId, rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: new Date().toISOString(),
      }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id), eq(issues.rowVersion, parsed.version))).returning();
      if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      await this.audit(tx, actor, 'issue.claimed', issue.id, { role });
      return (await this.toIssueViews(actor, [updated], await this.authorizedProjectIds(actor), tx))[0]!;
    });
  }

  /** Undoes the actor's claim while nothing else changed the issue: the role is empty again and the issue waits. */
  async releaseClaim(actor: Actor, issueId: string, version: number): Promise<void> {
    await tenantTransaction(this.runtime, actor, 'work', 'work.release_claim', async tx => {
      const issue = await this.lockIssue(tx, actor.tenantId, issueId);
      const role = appointedRole(issue.handlerRole);
      if (issue.rowVersion !== version || !role || issue[`${role}Id`] !== actor.personId) {
        throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      }
      await tx.update(issues).set({ [`${role}Id`]: null, rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: new Date().toISOString() })
        .where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id)));
      await this.audit(tx, actor, 'issue.claim_released', issue.id, { role });
    });
  }

  /**
   * Sends the issue back to the status it came from, with a reason; the handler there takes it again. Only within a
   * stage, or from review back to active work; earlier steps are reached by transitions. The current handler or a project
   * manager may, and in review also the reviewer and acceptor, as with a return.
   */
  async sendBackIssue(
    actor: Actor, issueId: string, input: SendBackIssueInput, run?: { id: string; token: string }, via: StatusChangeVia = run ? 'agent' : 'ui',
  ): Promise<IssueView> {
    const parsed = sendBackIssueInputSchema.parse(input);
    const sent = await tenantTransaction(this.runtime, actor, 'work', 'work.send_back_issue', async tx => {
      const issue = await this.lockIssue(tx, actor.tenantId, issueId);
      if (run) await this.assertWritableRun(tx, actor, issue.projectId, run);
      const authorization = await this.requireWritableProject(actor, issue.projectId, false, tx);
      if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      const target = await this.sendBackTarget(tx, issue);
      if (!target.status) throw new DomainError(409, 'SEND_BACK_UNAVAILABLE', target.reason);
      const denied = this.sendBackDenied(issue, actor, authorization.membership.role === 'manager');
      if (denied) throw new DomainError(403, 'SEND_BACK_DENIED', denied);
      const [updated] = await tx.update(issues).set({
        status: target.status.stage, statusId: target.status.id, ...(issue.status === 'review' ? { responseNote: parsed.reason } : {}),
        rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: new Date().toISOString(),
      }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id), eq(issues.rowVersion, parsed.version))).returning();
      if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      await this.recordStatusChange(tx, actor, issue, updated, { via, runId: run?.id ?? null, sentBack: true }, parsed.reason);
      await this.audit(tx, actor, 'issue.sent_back', issue.id, { from: issue.statusId, to: target.status.id, reason: parsed.reason });
      if (updated.handlerId && updated.handlerId !== actor.personId) {
        await this.enqueueNotification(tx, {
          actor, source: issueNotificationSource(issue.id, updated.rowVersion), eventKey: `issue:${issue.id}:sent_back:${updated.rowVersion}`,
          kind: 'issue_returned', message: `${issue.title} 被打回到「${target.status.name}」：${parsed.reason}`, personIds: [updated.handlerId],
        });
      }
      await this.notifyHandoff(tx, actor, issue, updated, target.status, parsed.reason, [updated.handlerId]);
      return (await this.toIssueViews(actor, [updated], await this.authorizedProjectIds(actor), tx))[0]!;
    });
    await this.requestManagementScan(actor, sent.projectId, `issue:${sent.id}:sent_back:${sent.rowVersion}`);
    return sent;
  }

  /** The status the issue came from when a send-back can take it there, or why it cannot. */
  private async sendBackTarget(tx: Transaction, issue: IssueRecord): Promise<{ status: ProjectStatusRecord; reason: null } | { status: null; reason: string }> {
    if (issue.status === 'done' || issue.status === 'cancelled') return { status: null, reason: '已结束的工作项需先重新打开' };
    const [last] = await tx.select().from(issueStatusChanges)
      .where(and(eq(issueStatusChanges.tenantId, issue.tenantId), eq(issueStatusChanges.issueId, issue.id)))
      .orderBy(desc(issueStatusChanges.createdAt)).limit(1);
    if (!last || last.toStatusId !== issue.statusId || !last.fromStatusId || !last.fromStage) return { status: null, reason: '没有可打回的上一个状态' };
    // Sending back again would only bounce the work forward to whoever sent it.
    if (last.sentBack) return { status: null, reason: '刚被打回的工作项不能再打回' };
    if (last.fromStage !== issue.status && !(issue.status === 'review' && last.fromStage === 'active')) {
      return { status: null, reason: '只能在同一阶段内打回，或从待验收打回进行中；更早的步骤请使用流转' };
    }
    const [status] = await tx.select().from(projectStatuses).where(and(eq(projectStatuses.tenantId, issue.tenantId), eq(projectStatuses.id, last.fromStatusId)));
    if (!status || status.archived) return { status: null, reason: `上一个状态「${status?.name ?? ''}」已停用` };
    return { status, reason: null };
  }

  private sendBackDenied(issue: IssueRecord, actor: Actor, manager: boolean): string | null {
    const reviewing = issue.status === 'review' && (issue.reviewerId === actor.personId || issue.acceptorId === actor.personId);
    return manager || drivesIssue(issue, actor.personId) || reviewing ? null : '仅当前处理人或项目管理员可以打回';
  }

  private async assertClaimant(tx: Transaction, actor: Actor, projectId: string, role: AppointedIssueRole): Promise<void> {
    const check = await this.roleEligibility(tx, actor.tenantId, projectId, actor.personId, role, 'claim', false);
    if (!check.ok) {
      const label = await this.roleLabel(tx, actor.tenantId, projectId, role);
      throw new DomainError(403, 'CLAIM_NOT_ELIGIBLE', check.reason === 'duty_not_held'
        ? `本项目只有设为可担任「${label}」的成员可以认领`
        : `你不能认领：${roleRefusalText(check.reason, label)}`);
    }
  }

  async listDependencies(actor: Actor, issueId: string): Promise<IssueView['dependencySummaries']> {
    const source = await this.getIssue(actor, issueId);
    const [links, visibleProjectIds] = await Promise.all([
      moduleReadDatabase(this.runtime).select({ dependency: issueDependencies, issue: issues }).from(issueDependencies)
        .innerJoin(issues, and(eq(issues.tenantId, issueDependencies.tenantId), eq(issues.id, issueDependencies.dependsOnIssueId)))
        .where(and(eq(issueDependencies.tenantId, actor.tenantId), eq(issueDependencies.issueId, source.id))),
      this.authorizedProjectIds(actor),
    ]);
    return links.filter(link => visibleProjectIds.includes(link.issue.projectId)).map(link => ({
      id: link.issue.id, title: link.issue.title, status: link.issue.status, kind: link.dependency.kind,
    }));
  }

  async setDependencies(actor: Actor, issueId: string, input: DependencySetInput): Promise<IssueView> {
    const parsed = dependencySetInputSchema.parse(input);
    const dependencyUpdated = await tenantTransaction(this.runtime, actor, 'work', 'work.set_dependencies', async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${actor.tenantId}))`);
      const issue = await this.lockIssue(tx, actor.tenantId, issueId);
      await this.requireWritableProject(actor, issue.projectId, true, tx);
      if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      const ids = parsed.dependencies.map(dependency => dependency.dependsOnIssueId);
      if (new Set(ids).size !== ids.length || ids.includes(issue.id)) throw new DomainError(400, 'INVALID_DEPENDENCY', '依赖不能重复或指向自身');
      if (ids.length > 0) {
        const targets = await tx.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), inArray(issues.id, ids)));
        if (targets.length !== ids.length) throw new DomainError(404, 'DEPENDENCY_NOT_FOUND', '存在不存在的依赖工作项');
        for (const target of targets) await this.requireWritableProject(actor, target.projectId, true, tx);
      }
      await this.assertNoDependencyCycle(tx, actor.tenantId, issue.id, parsed.dependencies.filter(dependency => dependency.kind === 'blocks').map(dependency => dependency.dependsOnIssueId));
      await tx.delete(issueDependencies).where(and(eq(issueDependencies.tenantId, actor.tenantId), eq(issueDependencies.issueId, issue.id)));
      if (parsed.dependencies.length > 0) {
        await tx.insert(issueDependencies).values(parsed.dependencies.map(dependency => ({
          tenantId: actor.tenantId, issueId: issue.id, dependsOnIssueId: dependency.dependsOnIssueId, kind: dependency.kind,
        })));
      }
      const [updated] = await tx.update(issues).set({
        rowVersion: sql`${issues.rowVersion} + 1`,
        updatedAt: new Date().toISOString(),
      }).where(and(
        eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id), eq(issues.rowVersion, parsed.version),
      )).returning();
      if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      await this.audit(tx, actor, 'issue.dependencies_updated', issue.id, { dependencies: parsed.dependencies });
      return (await this.toIssueViews(actor, [updated], await this.authorizedProjectIds(actor), tx))[0]!;
    });
    await this.requestManagementScan(actor, dependencyUpdated.projectId, `issue:${dependencyUpdated.id}:dependencies:${dependencyUpdated.rowVersion}`);
    return dependencyUpdated;
  }

  async createProposal(actor: Actor, projectId: string, input: ProposalInput, run?: { id: string; token: string }): Promise<ProposalView> {
    const parsed = proposalInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.create_proposal', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const workEpoch = this.currentWorkEpoch(tx);
      const writableRun = run ? await this.assertWritableRun(tx, actor, projectId, run) : null;
      if (run && writableRun) {
        const [prior] = await tx.select().from(proposals).where(and(
          eq(proposals.tenantId, actor.tenantId),
          eq(proposals.runId, run.id),
        ));
        if (prior) {
          this.assertCurrentProposalEpoch(prior, workEpoch);
          const sameInput = prior.projectId === projectId
            && prior.content.issueId === parsed.issueId
            && prior.content.personId === parsed.personId
            && prior.content.weekStart === parsed.weekStart
            && prior.content.hours === parsed.hours
            && prior.content.dueAt === parsed.dueAt
            && prior.content.plannedStart === parsed.plannedStart
            && prior.content.plannedEnd === parsed.plannedEnd
            && prior.content.rationale === parsed.rationale;
          if (!sameInput) throw new DomainError(409, 'PROPOSAL_IDEMPOTENCY_CONFLICT', '本次运行已保存不同内容的提案');
          await this.appendRunArtifact(
            tx,
            actor,
            projectId,
            run,
            writableRun,
            { owner: 'work', type: 'proposal', id: prior.id, contractVersion: 1 },
          );
          return toProposalView(prior);
        }
      }
      const issue = await this.lockIssue(tx, actor.tenantId, parsed.issueId);
      if (issue.projectId !== projectId) throw new DomainError(409, 'ISSUE_PROJECT_MISMATCH', '工作项不属于当前项目');
      if (issue.workflow.preset !== 'strict') throw new DomainError(409, 'SIMPLE_ASSIGNMENT_REQUIRED', '简洁协作使用明确分派和负责人确认，不创建工时安排提案');
      if (issue.status === 'done' || issue.status === 'cancelled' || issue.status === 'triage') {
        throw new DomainError(409, 'ISSUE_NOT_ASSIGNABLE', '当前工作项尚未分诊完成或已结束，不能安排');
      }
      if (issue.title.length === 0 || issue.body.length === 0 || issue.acceptance.length === 0 || issue.estimateHours === null) {
        throw new DomainError(409, 'ISSUE_INCOMPLETE', '工作项必须具备范围、验收标准和工作量估计后才能安排');
      }
      const [pending] = await tx.select({ id: proposals.id }).from(proposals).where(and(
        eq(proposals.tenantId, actor.tenantId),
        eq(proposals.projectId, projectId),
        eq(proposals.status, 'pending'),
        eq(proposals.workEpoch, workEpoch),
        sql`${proposals.content}->>'issueId' = ${issue.id}`,
      ));
      if (pending) throw new DomainError(409, 'ISSUE_REPLAN_PENDING', '工作项已有待处理的安排变更提案');
      const assignee = await this.requireRoleHolder(tx, actor.tenantId, projectId, parsed.personId, 'executor', 'appoint', true);
      // Capacity informs the approver; it never blocks. Without a current record the person's weekly hours stand in.
      const [capacity] = await tx.select().from(capacityWindows).where(and(
        eq(capacityWindows.tenantId, actor.tenantId), eq(capacityWindows.personId, parsed.personId), eq(capacityWindows.weekStart, parsed.weekStart),
      )).for('update');
      const capacityKnown = Boolean(capacity && this.isFreshCapacity(capacity));
      const [previousAllocation] = await tx.select().from(allocations).where(and(
        eq(allocations.tenantId, actor.tenantId), eq(allocations.issueId, issue.id),
      )).for('update');
      const capacityUsed = await this.capacityUsed(tx, actor.tenantId, parsed.personId, parsed.weekStart, previousAllocation);
      const available = capacityKnown ? this.availableHours(capacity!) : await this.defaultWeeklyHours(tx, actor.tenantId, assignee);
      const capacityRemaining = available - capacityUsed;
      const overCapacityHours = Math.max(0, parsed.hours - capacityRemaining);
      if (this.shanghaiDate(parsed.dueAt) < parsed.weekStart || this.shanghaiDate(parsed.dueAt) >= this.weekAfter(parsed.weekStart)) {
        throw new DomainError(409, 'DUE_DATE_OUTSIDE_WINDOW', '承诺日期必须位于所选容量周内（亚洲/上海时区）');
      }
      const content: ProposalContent = {
        ...parsed,
        action: issue.assigneeId ? 'replan' : 'assign',
        issueVersion: issue.rowVersion,
        capacityVersion: capacityKnown ? capacity!.rowVersion : null,
        capacityUsed,
        issueTitle: issue.title,
        personName: assignee.name,
        capacityRemaining,
        capacityKnown,
        overCapacityHours,
        priorAssigneeId: issue.assigneeId,
        priorWeekStart: previousAllocation?.weekStart ?? null,
        priorHours: previousAllocation?.hours ?? null,
        priorCommittedDueAt: issue.committedDueAt,
      };
      const contentHash = createHash('sha256').update(JSON.stringify(content)).digest('hex');
      const [proposal] = await tx.insert(proposals).values({
        id: randomUUID(), tenantId: actor.tenantId, projectId, createdBy: actor.personId, runId: run?.id ?? null,
        workEpoch, content, contentHash, version: 1, status: 'pending', expiresAt: new Date(Date.now() + proposalTtlMilliseconds).toISOString(),
      }).returning();
      if (run && writableRun) {
        await this.appendRunArtifact(
          tx,
          actor,
          projectId,
          run,
          writableRun,
          { owner: 'work', type: 'proposal', id: proposal.id, contractVersion: 1 },
        );
      }
      await this.audit(tx, actor, 'proposal.created', proposal.id, { contentHash, issueId: issue.id, action: content.action });
      return toProposalView(proposal);
    });
  }

  async listProposals(actor: Actor, projectId: string): Promise<ProposalView[]> {
    await this.requireProject(actor, projectId, true);
    const rows = await moduleReadDatabase(this.runtime).select().from(proposals).where(and(
      eq(proposals.tenantId, actor.tenantId), eq(proposals.projectId, projectId),
    ));
    return rows.map(proposal => toProposalView(proposal));
  }

  /**
   * A project's proposals a page at a time, newest first, optionally by status, by issue title or person, or exactly the
   * listed ids. `counts` holds the project's totals per status whatever the filter, for the status switch.
   */
  async pageProposals(actor: Actor, projectId: string, input: ProposalPageQuery): Promise<{
    items: ProposalView[]; nextCursor: ListCursor | null; counts: Record<ProposalView['status'] | 'all', number>;
  }> {
    const query = proposalPageQuerySchema.parse(input);
    await this.requireProject(actor, projectId, true);
    const db = moduleReadDatabase(this.runtime);
    const ids = query.ids ? query.ids.split(',').map(id => id.trim()).filter(Boolean) : null;
    if (ids && (ids.length > 100 || ids.some(id => !/^[0-9a-f-]{36}$/i.test(id)))) throw new DomainError(400, 'INVALID_PROPOSAL_IDS', '提案编号无效');
    const pattern = query.q ? `%${query.q.replace(/[\\%_]/g, '\\$&')}%` : null;
    const scope = and(eq(proposals.tenantId, actor.tenantId), eq(proposals.projectId, projectId));
    const rows = await db.select().from(proposals).where(and(
      scope,
      query.status ? eq(proposals.status, query.status) : undefined,
      ids ? (ids.length ? inArray(proposals.id, ids) : sql`false`) : undefined,
      pattern ? or(sql`${proposals.content}->>'issueTitle' ilike ${pattern}`, sql`${proposals.content}->>'personName' ilike ${pattern}`) : undefined,
      query.beforeAt && query.beforeId
        ? or(lt(proposals.createdAt, query.beforeAt), and(eq(proposals.createdAt, query.beforeAt), lt(proposals.id, query.beforeId)))
        : undefined,
    )).orderBy(desc(proposals.createdAt), desc(proposals.id)).limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const totals = await db.select({ status: proposals.status, count: sql<number>`count(*)::int` }).from(proposals).where(scope).groupBy(proposals.status);
    const counts = { all: 0, pending: 0, applied: 0, rejected: 0 };
    for (const total of totals) { counts[total.status] = total.count; counts.all += total.count; }
    return {
      items: page.map(proposal => toProposalView(proposal)),
      nextCursor: rows.length > query.limit && last ? { beforeAt: last.createdAt, beforeId: last.id } : null,
      counts,
    };
  }

  async approveProposal(actor: Actor, proposalId: string, input: ApproveInput): Promise<ProposalView> {
    const parsed = approveInputSchema.parse(input);
    const approved = await tenantTransaction(this.runtime, actor, 'work', 'work.approve_proposal', async tx => {
      const [proposal] = await tx.select().from(proposals).where(and(
        eq(proposals.tenantId, actor.tenantId), eq(proposals.id, proposalId),
      )).for('update');
      if (!proposal) throw new DomainError(404, 'PROPOSAL_NOT_FOUND', '提案不存在');
      await this.requireWritableProject(actor, proposal.projectId, true, tx);
      const workEpoch = this.currentWorkEpoch(tx);
      if (proposal.version !== parsed.version || proposal.contentHash !== parsed.contentHash) throw new DomainError(409, 'PROPOSAL_VERSION_CONFLICT', '提案版本或内容哈希已过期');
      this.assertCurrentProposalEpoch(proposal, workEpoch);
      if (proposal.status === 'applied') return toProposalView(proposal);
      if (proposal.status !== 'pending' || Date.parse(proposal.expiresAt) <= Date.now()) throw new DomainError(409, 'PROPOSAL_NOT_PENDING', '提案当前不能批准');
      const issue = await this.lockIssue(tx, actor.tenantId, proposal.content.issueId);
      if (issue.workflow.preset !== 'strict') throw new DomainError(409, 'SIMPLE_ASSIGNMENT_REQUIRED', '简洁协作不能批准工时安排提案');
      if (issue.projectId !== proposal.projectId || issue.rowVersion !== proposal.content.issueVersion || issue.status === 'done' || issue.status === 'cancelled') {
        throw new DomainError(409, 'ISSUE_CHANGED', '工作项已变更，请重新生成安排提案');
      }
      const assignee = await this.requireRoleHolder(tx, actor.tenantId, proposal.projectId, proposal.content.personId, 'executor', 'appoint', true);
      const [previousAllocation] = await tx.select().from(allocations).where(and(
        eq(allocations.tenantId, actor.tenantId), eq(allocations.issueId, issue.id),
      )).for('update');
      await this.releaseAllocation(tx, actor.tenantId, issue.id);
      await tx.update(issueCommitments).set({ state: 'superseded', supersededAt: new Date().toISOString() }).where(and(
        eq(issueCommitments.tenantId, actor.tenantId), eq(issueCommitments.issueId, issue.id),
        inArray(issueCommitments.state, ['pending_ack', 'committed', 'conflicted']),
      ));
      const now = new Date().toISOString();
      const [updatedIssue] = await tx.update(issues).set({
        status: 'planned', assigneeId: proposal.content.personId, assignmentStatus: 'pending_ack',
        proposedDueAt: proposal.content.dueAt, committedDueAt: null, plannedStart: proposal.content.plannedStart,
        plannedEnd: proposal.content.plannedEnd, responseNote: null, rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: now,
      }).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id), eq(issues.rowVersion, proposal.content.issueVersion))).returning();
      if (!updatedIssue) throw new DomainError(409, 'ISSUE_CHANGED', '工作项已变更，请重新生成安排提案');
      await this.recordStatusChange(tx, actor, issue, updatedIssue);
      await tx.insert(allocations).values({
        id: randomUUID(), tenantId: actor.tenantId, issueId: issue.id, personId: proposal.content.personId,
        weekStart: proposal.content.weekStart, hours: proposal.content.hours, state: 'tentative',
      });
      await tx.insert(issueCommitments).values({
        id: randomUUID(), tenantId: actor.tenantId, issueId: issue.id, personId: proposal.content.personId,
        weekStart: proposal.content.weekStart, hours: proposal.content.hours, dueAt: proposal.content.dueAt,
        plannedStart: proposal.content.plannedStart, plannedEnd: proposal.content.plannedEnd, state: 'pending_ack',
        reason: proposal.content.rationale, approvedBy: actor.personId,
      });
      const [updatedProposal] = await tx.update(proposals).set({
        status: 'applied', approvedBy: actor.personId, approvedAt: now, executedAt: now,
      }).where(and(eq(proposals.tenantId, actor.tenantId), eq(proposals.id, proposal.id), eq(proposals.status, 'pending'))).returning();
      if (!updatedProposal) throw new DomainError(409, 'PROPOSAL_NOT_PENDING', '提案当前不能批准');
      await this.audit(tx, actor, 'proposal.approved', proposal.id, {
        issueId: issue.id, assigneeId: assignee.id, action: proposal.content.action, priorAssigneeId: proposal.content.priorAssigneeId,
      });
      await this.enqueueNotification(tx, {
        actor, source: issueNotificationSource(issue.id, updatedIssue.rowVersion), eventKey: `proposal:${proposal.id}:assignment`,
        kind: 'assignment_pending', message: `您有一项待确认的工作项：${issue.title}`, personIds: [proposal.content.personId],
      });
      return toProposalView(updatedProposal);
    });
    await this.requestManagementScan(actor, approved.projectId, `proposal:${approved.id}:approved`);
    return approved;
  }

  async rejectProposal(actor: Actor, proposalId: string, input: ApproveInput): Promise<ProposalView> {
    const parsed = approveInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.reject_proposal', async tx => {
      const [proposal] = await tx.select().from(proposals).where(and(
        eq(proposals.tenantId, actor.tenantId), eq(proposals.id, proposalId),
      )).for('update');
      if (!proposal) throw new DomainError(404, 'PROPOSAL_NOT_FOUND', '提案不存在');
      await this.requireWritableProject(actor, proposal.projectId, true, tx);
      const workEpoch = this.currentWorkEpoch(tx);
      if (proposal.version !== parsed.version || proposal.contentHash !== parsed.contentHash) {
        throw new DomainError(409, 'PROPOSAL_VERSION_CONFLICT', '提案版本或内容哈希已过期');
      }
      this.assertCurrentProposalEpoch(proposal, workEpoch);
      if (proposal.status !== 'pending') {
        throw new DomainError(409, 'PROPOSAL_NOT_PENDING', '提案当前不能退回');
      }
      const [updated] = await tx.update(proposals).set({ status: 'rejected' }).where(and(
        eq(proposals.tenantId, actor.tenantId), eq(proposals.id, proposal.id), eq(proposals.status, 'pending'),
      )).returning();
      if (!updated) throw new DomainError(409, 'PROPOSAL_NOT_PENDING', '提案当前不能退回');
      await this.audit(tx, actor, 'proposal.rejected', proposal.id, { version: proposal.version, contentHash: proposal.contentHash });
      return toProposalView(updated);
    });
  }

  async respondToIssue(actor: Actor, issueId: string, input: ResponseInput): Promise<IssueView> {
    const parsed = responseInputSchema.parse(input);
    const response = await tenantTransaction(this.runtime, actor, 'work', 'work.respond_to_issue', async tx => {
      const issue = await this.lockIssue(tx, actor.tenantId, issueId);
      await this.requireWritableProject(actor, issue.projectId, false, tx);
      if (issue.assigneeId !== actor.personId) {
        throw new DomainError(403, 'ASSIGNEE_REQUIRED', '只有当前负责人可以反馈分派结果');
      }
      if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      if (issue.assignmentStatus !== 'pending_ack') throw new DomainError(409, 'ASSIGNMENT_NOT_PENDING', '当前安排不再等待确认，请刷新后重试');
      const accepted = parsed.response === 'accept';
      const now = new Date().toISOString();
      let commitmentId: string | null = null;
      if (issue.workflow.preset === 'strict') {
        const commitment = await this.currentCommitment(tx, actor.tenantId, issue.id);
        if (!commitment || commitment.personId !== actor.personId) throw new DomainError(409, 'COMMITMENT_MISSING', '工作项承诺记录不存在或已变更');
        commitmentId = commitment.id;
        if (accepted) {
          const confirmed = await tx.update(allocations).set({ state: 'confirmed' }).where(and(
            eq(allocations.tenantId, actor.tenantId), eq(allocations.issueId, issue.id), eq(allocations.personId, actor.personId), eq(allocations.state, 'tentative'),
          )).returning();
          if (confirmed.length === 0) throw new DomainError(409, 'ALLOCATION_MISSING', '工作项暂定容量记录不存在');
        } else {
          await this.releaseAllocation(tx, actor.tenantId, issue.id);
        }
        await tx.update(issueCommitments).set({
          state: accepted ? 'committed' : 'conflicted', acceptedAt: accepted ? now : null,
        }).where(and(eq(issueCommitments.tenantId, actor.tenantId), eq(issueCommitments.id, commitment.id), eq(issueCommitments.state, 'pending_ack')));
      } else if (issue.status !== 'planned') {
        throw new DomainError(409, 'ASSIGNMENT_NOT_PENDING', '协作事项已不在待确认分派阶段');
      }
      const [updated] = await tx.update(issues).set({
        assignmentStatus: accepted ? 'accepted' : 'conflict', committedDueAt: accepted && issue.workflow.preset === 'strict' ? issue.proposedDueAt : null,
        responseNote: parsed.note, rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: now,
      }).where(and(
        eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id), eq(issues.rowVersion, parsed.version), eq(issues.assignmentStatus, 'pending_ack'),
      )).returning();
      if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
      const managers = await this.directManagerIds(tx, actor.tenantId, issue.projectId);
      await this.enqueueNotification(tx, {
        actor, source: issueNotificationSource(issue.id, updated.rowVersion), eventKey: `issue:${issue.id}:assignment:${updated.rowVersion}`,
        kind: accepted ? 'assignment_accepted' : 'assignment_conflict',
        message: accepted ? `${issue.title} 已确认安排` : `${issue.title} 反馈了安排冲突`,
        personIds: managers,
      });
      await this.audit(tx, actor, 'assignment.responded', issue.id, { response: parsed.response, note: parsed.note, commitmentId, workflow: issue.workflow });
      return (await this.toIssueViews(actor, [updated], await this.authorizedProjectIds(actor), tx))[0]!;
    });
    await this.requestManagementScan(actor, response.projectId, `issue:${response.id}:assignment:${response.rowVersion}`);
    return response;
  }

  async listCommitments(actor: Actor, issueId: string): Promise<CommitmentView[]> {
    await this.getIssue(actor, issueId);
    const rows = await moduleReadDatabase(this.runtime).select().from(issueCommitments).where(and(
      eq(issueCommitments.tenantId, actor.tenantId), eq(issueCommitments.issueId, issueId),
    )).orderBy(desc(issueCommitments.createdAt));
    return rows.map(commitment => ({
      id: commitment.id, issueId: commitment.issueId, personId: commitment.personId, weekStart: commitment.weekStart, hours: commitment.hours,
      dueAt: commitment.dueAt, plannedStart: commitment.plannedStart, plannedEnd: commitment.plannedEnd, state: commitment.state,
      reason: commitment.reason, approvedBy: commitment.approvedBy, acceptedAt: commitment.acceptedAt,
      supersededAt: commitment.supersededAt, createdAt: commitment.createdAt,
    }));
  }


  async listWorkItemVersions(actor: Actor, issueId: string): Promise<WorkItemVersionView[]> {
    await this.getIssue(actor, issueId);
    const [own, linked] = await Promise.all([
      moduleReadDatabase(this.runtime).select().from(issueFeatureHistories).where(and(
        eq(issueFeatureHistories.tenantId, actor.tenantId),
        eq(issueFeatureHistories.issueId, issueId),
      )),
      moduleReadDatabase(this.runtime).select({ history: issueFeatureHistories }).from(issueFeatureHistoryLinks)
        .innerJoin(issueFeatureHistories, and(
          eq(issueFeatureHistories.tenantId, issueFeatureHistoryLinks.tenantId),
          eq(issueFeatureHistories.id, issueFeatureHistoryLinks.featureHistoryId),
        ))
        .where(and(
          eq(issueFeatureHistoryLinks.tenantId, actor.tenantId),
          eq(issueFeatureHistoryLinks.issueId, issueId),
        )),
    ]);
    const versions = new Map(own.map(version => [version.id, version]));
    for (const { history } of linked) versions.set(history.id, history);
    return [...versions.values()]
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.version - left.version || right.id.localeCompare(left.id))
      .map(version => ({
        id: version.id, issueId: version.issueId, version: version.version, title: version.title, body: version.body,
        acceptance: version.acceptance, createdBy: version.createdBy, approvedBy: version.approvedBy,
        approvedAt: version.approvedAt, createdAt: version.createdAt, wasCurrent: version.wasCurrent,
      }));
  }
  async listIntakes(actor: Actor, projectId: string): Promise<IntakeView[]> {
    await this.requireProject(actor, projectId, true);
    const rows = await moduleReadDatabase(this.runtime).select().from(workIntakes).where(and(
      eq(workIntakes.tenantId, actor.tenantId), eq(workIntakes.projectId, projectId),
    )).orderBy(desc(workIntakes.createdAt));
    return rows.map(intake => toIntakeView(intake));
  }

  async createIntake(actor: Actor, projectId: string, input: IntakeInput): Promise<IntakeView> {
    const parsed = intakeInputSchema.parse(input);
    const intake = await tenantTransaction(this.runtime, actor, 'work', 'work.create_intake', async tx => {
      await this.requireWritableProject(actor, projectId, false, tx);
      const [intake] = await tx.insert(workIntakes).values({
        id: randomUUID(), tenantId: actor.tenantId, projectId, title: parsed.title, body: parsed.body,
        requestedDate: parsed.requestedDate, createdBy: actor.personId, status: 'open',
      }).returning();
      await this.audit(tx, actor, 'intake.created', intake.id, { projectId });
      return toIntakeView(intake);
    });
    await this.requestManagementScan(actor, projectId, `intake:${intake.id}:created:${intake.rowVersion}`);
    return intake;
  }
  async createAgentIntake(
    actor: Actor,
    projectId: string,
    input: IntakeInput,
    run: { id: string; token: string },
    draftKey: string,
  ): Promise<IntakeView> {
    const parsed = intakeInputSchema.parse(input);
    idSchema.parse(run.id);
    idSchema.parse(run.token);
    draftKey = draftKey.trim();
    if (draftKey.length === 0 || draftKey.length > 128) {
      throw new DomainError(400, 'AGENT_INTAKE_DRAFT_KEY_INVALID', 'Agent 分诊草稿键无效');
    }
    const intakeId = agentIntakeId(run.id, draftKey);
    const result = await tenantTransaction(this.runtime, actor, 'work', 'work.create_agent_intake', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      await this.assertWritableRun(tx, actor, projectId, run);
      const [existing] = await tx.select().from(workIntakes).where(and(
        eq(workIntakes.tenantId, actor.tenantId),
        eq(workIntakes.id, intakeId),
      )).for('update');
      if (existing) {
        const sameInput = existing.projectId === projectId
          && existing.createdBy === actor.personId
          && existing.title === parsed.title
          && existing.body === parsed.body
          && existing.requestedDate === parsed.requestedDate;
        if (!sameInput) {
          throw new DomainError(409, 'AGENT_INTAKE_IDEMPOTENCY_CONFLICT', '同一运行草稿键已保存不同的分诊输入');
        }
        return { intake: toIntakeView(existing), created: false };
      }
      const [created] = await tx.insert(workIntakes).values({
        id: intakeId,
        tenantId: actor.tenantId,
        projectId,
        title: parsed.title,
        body: parsed.body,
        requestedDate: parsed.requestedDate,
        createdBy: actor.personId,
        status: 'open',
      }).returning();
      if (!created) throw new DomainError(500, 'AGENT_INTAKE_CREATE_FAILED', '无法保存 Agent 分诊输入');
      await this.audit(tx, actor, 'intake.agent_draft_created', created.id, {
        projectId,
        runId: run.id,
        draftKeyHash: createHash('sha256').update(draftKey).digest('hex'),
      });
      return { intake: toIntakeView(created), created: true };
    });
    if (result.created) {
      await this.requestManagementScan(actor, projectId, `intake:${result.intake.id}:agent-draft-created`);
    }
    return result.intake;
  }


  async acceptIntake(actor: Actor, intakeId: string, input: IntakeAcceptInput): Promise<IssueView> {
    const parsed = intakeAcceptInputSchema.parse(input);
    const accepted = await tenantTransaction(this.runtime, actor, 'work', 'work.accept_intake', async tx => {
      const [intake] = await tx.select().from(workIntakes).where(and(
        eq(workIntakes.tenantId, actor.tenantId), eq(workIntakes.id, intakeId),
      )).for('update');
      if (!intake) throw new DomainError(404, 'INTAKE_NOT_FOUND', '分诊输入不存在');
      const { project } = await this.requireWritableProject(actor, intake.projectId, true, tx);
      const workflow = this.captureIssueWorkflow(project, parsed.issue.scenarioVersion);
      if (intake.status !== 'open' || intake.rowVersion !== parsed.version) throw new DomainError(409, 'INTAKE_CHANGED', '分诊输入已被处理，请刷新后重试');
      await this.assertIssueRolesEligible(tx, actor.tenantId, intake.projectId, parsed.issue, true);
      await this.assertPriorityEnabled(tx, actor.tenantId, intake.projectId, parsed.issue.priority);
      await this.assertKindEnabled(tx, actor.tenantId, intake.projectId, parsed.issue.kind);
      const [issue] = await tx.insert(issues).values({
        id: randomUUID(), tenantId: actor.tenantId, projectId: project.id, teamId: project.teamId,
        title: parsed.issue.title, body: parsed.issue.body, acceptance: parsed.issue.acceptance, ownerId: actor.personId, priority: parsed.issue.priority,
        kind: parsed.issue.kind, severity: severityFor(parsed.issue.kind, parsed.issue.severity, null),
        estimateHours: parsed.issue.estimateHours, targetDate: parsed.issue.targetDate,
        reviewerId: parsed.issue.reviewerId, testerId: parsed.issue.testerId, acceptorId: parsed.issue.acceptorId,
        releaserId: parsed.issue.releaserId, status: 'backlog',
        workflow,
      }).returning();
      await tx.update(workIntakes).set({ status: 'accepted', issueId: issue.id, rowVersion: sql`${workIntakes.rowVersion} + 1` }).where(and(
        eq(workIntakes.tenantId, actor.tenantId), eq(workIntakes.id, intake.id), eq(workIntakes.rowVersion, parsed.version),
      ));
      await this.recordStatusChange(tx, actor, null, issue!);
      await this.audit(tx, actor, 'intake.accepted', intake.id, { issueId: issue.id });
      return (await this.toIssueViews(actor, [issue], await this.authorizedProjectIds(actor), tx))[0]!;
    });
    await this.requestManagementScan(actor, accepted.projectId, `intake:${intakeId}:accepted:${accepted.rowVersion}`);
    return accepted;
  }

  async rejectIntake(actor: Actor, intakeId: string, input: IntakeRejectInput): Promise<IntakeView> {
    const parsed = intakeRejectInputSchema.parse(input);
    const rejected = await tenantTransaction(this.runtime, actor, 'work', 'work.reject_intake', async tx => {
      const [intake] = await tx.select().from(workIntakes).where(and(
        eq(workIntakes.tenantId, actor.tenantId), eq(workIntakes.id, intakeId),
      )).for('update');
      if (!intake) throw new DomainError(404, 'INTAKE_NOT_FOUND', '分诊输入不存在');
      await this.requireWritableProject(actor, intake.projectId, true, tx);
      if (intake.status !== 'open' || intake.rowVersion !== parsed.version) throw new DomainError(409, 'INTAKE_CHANGED', '分诊输入已被处理，请刷新后重试');
      const [updated] = await tx.update(workIntakes).set({
        status: 'rejected', responseNote: parsed.reason, rowVersion: sql`${workIntakes.rowVersion} + 1`,
      }).where(and(eq(workIntakes.tenantId, actor.tenantId), eq(workIntakes.id, intake.id), eq(workIntakes.rowVersion, parsed.version))).returning();
      if (!updated) throw new DomainError(409, 'INTAKE_CHANGED', '分诊输入已被处理，请刷新后重试');
      await this.audit(tx, actor, 'intake.rejected', intake.id, { reason: parsed.reason });
      return toIntakeView(updated);
    });
    await this.requestManagementScan(actor, rejected.projectId, `intake:${rejected.id}:rejected:${rejected.rowVersion}`);
    return rejected;
  }

  async workbench(actor: Actor, projectId: string, focus: WorkbenchFocus = 'all'): Promise<WorkbenchView> {
    const parsedFocus = workbenchFocusSchema.parse(focus);
    const authorization = await this.requireProject(actor, projectId);
    // A member's workbench is their own queue: the default focus, not a limit on what they may read.
    const mode = authorization.membership.role === 'manager' ? 'project' : 'personal';
    const result = await this.queryIssues(actor, projectId, {
      mode,
      includeDescendants: false,
      page: 1,
      pageSize: 12,
      status: parsedFocus === 'review' ? ['review'] : ['triage', 'backlog', 'planned', 'active', 'review'],
      assignmentStatus: parsedFocus === 'pending'
        ? 'pending_ack'
        : parsedFocus === 'conflict'
          ? 'conflict'
          : undefined,
      overdue: parsedFocus === 'overdue' ? true : undefined,
    });
    const source = result.items;
    const [counts] = await moduleReadDatabase(this.runtime).select({
      open: sql<number>`count(*) filter (where ${issues.status} not in ('done', 'cancelled'))`,
      pendingConfirmation: sql<number>`count(*) filter (where ${issues.status} not in ('done', 'cancelled') and ${issues.assignmentStatus} = 'pending_ack')`,
      conflicts: sql<number>`count(*) filter (where ${issues.status} not in ('done', 'cancelled') and ${issues.assignmentStatus} = 'conflict')`,
      review: sql<number>`count(*) filter (where ${issues.status} = 'review')`,
      overdue: sql<number>`count(*) filter (where ${issues.status} not in ('done', 'cancelled') and ${issues.committedDueAt} < now())`,
    }).from(issues).where(and(
      eq(issues.tenantId, actor.tenantId),
      eq(issues.projectId, projectId),
      mode === 'personal' ? eq(issues.assigneeId, actor.personId) : undefined,
    ));
    const workEpoch = await this.currentReadWorkEpoch(actor.tenantId);
    const pendingProposals = authorization.membership.role === 'manager' && workEpoch !== null
      ? Number((await moduleReadDatabase(this.runtime).select({ total: sql<number>`count(*)` }).from(proposals).where(and(
        eq(proposals.tenantId, actor.tenantId),
        eq(proposals.projectId, projectId),
        eq(proposals.status, 'pending'),
        eq(proposals.workEpoch, workEpoch),
      )))[0]?.total ?? 0)
      : 0;
    return {
      asOf: result.asOf,
      scope: mode,
      issues: source,
      counts: {
        open: Number(counts?.open ?? 0),
        pendingConfirmation: Number(counts?.pendingConfirmation ?? 0),
        conflicts: Number(counts?.conflicts ?? 0),
        review: Number(counts?.review ?? 0),
        overdue: Number(counts?.overdue ?? 0),
      },
      pendingProposals,
    };
  }

  async listNotifications(actor: Actor): Promise<NotificationView[]> {
    if (!this.notifications) throw new DomainError(503, 'NOTIFICATION_SERVICE_UNAVAILABLE', '通知服务尚未注册');
    return this.notifications.listNotifications(actor);
  }

  private async toIssueViews(actor: Actor, records: IssueRecord[], visibleProjectIds: string[], tx?: Transaction): Promise<IssueView[]> {
    if (records.length === 0) return [];
    const db: Executor = tx ?? moduleReadDatabase(this.runtime);
    const issueIds = records.map(issue => issue.id);
    const assigneeIds = [...new Set(records.flatMap(issue => [issue.assigneeId, issue.handlerId, issue.frozenBy, ...issue.collaboratorIds]).filter((id): id is string => id !== null))];
    const cancelledIds = records.filter(issue => issue.status === 'cancelled').map(issue => issue.id);
    const statusIds = [...new Set(records.map(issue => issue.statusId))];
    const projectIds = [...new Set(records.map(issue => issue.projectId))];
    const parentIds = [...new Set(records.map(issue => issue.parentId).filter((id): id is string => id !== null))];
    const [assignees, dependencies, statusRows, priorityRows, sendBacks, kindRows, severityRows, parentRows, childRows, cancellations] = await Promise.all([
      assigneeIds.length > 0
        ? db.select().from(people).where(and(eq(people.tenantId, actor.tenantId), inArray(people.id, assigneeIds)))
        : Promise.resolve([]),
      db.select({ dependency: issueDependencies, target: issues }).from(issueDependencies)
        .innerJoin(issues, and(eq(issues.tenantId, issueDependencies.tenantId), eq(issues.id, issueDependencies.dependsOnIssueId)))
        .where(and(eq(issueDependencies.tenantId, actor.tenantId), inArray(issueDependencies.issueId, issueIds))),
      db.select({ id: projectStatuses.id, name: projectStatuses.name, color: projectStatuses.color }).from(projectStatuses)
        .where(and(eq(projectStatuses.tenantId, actor.tenantId), inArray(projectStatuses.id, statusIds))),
      db.select().from(projectPrioritySettings)
        .where(and(eq(projectPrioritySettings.tenantId, actor.tenantId), inArray(projectPrioritySettings.projectId, projectIds))),
      db.select({ issueId: issueStatusChanges.issueId, count: sql<number>`count(*)::int` }).from(issueStatusChanges)
        .where(and(eq(issueStatusChanges.tenantId, actor.tenantId), inArray(issueStatusChanges.issueId, issueIds), eq(issueStatusChanges.sentBack, true)))
        .groupBy(issueStatusChanges.issueId),
      db.select().from(projectKindSettings)
        .where(and(eq(projectKindSettings.tenantId, actor.tenantId), inArray(projectKindSettings.projectId, projectIds))),
      db.select().from(projectSeveritySettings)
        .where(and(eq(projectSeveritySettings.tenantId, actor.tenantId), inArray(projectSeveritySettings.projectId, projectIds))),
      parentIds.length > 0
        ? db.select({ id: issues.id, key: issues.key, title: issues.title }).from(issues)
          .where(and(eq(issues.tenantId, actor.tenantId), inArray(issues.id, parentIds)))
        : Promise.resolve([]),
      db.select({
        parentId: issues.parentId,
        total: sql<number>`count(*)::int`,
        closed: sql<number>`(count(*) filter (where ${issues.status} in ('done', 'cancelled')))::int`,
        estimateHours: sql<number>`coalesce(sum(${issues.estimateHours}), 0)::float8`,
      }).from(issues).where(and(eq(issues.tenantId, actor.tenantId), inArray(issues.parentId, issueIds))).groupBy(issues.parentId),
      // The latest entry into the cancelled stage of each cancelled item says why it was terminated.
      cancelledIds.length > 0
        ? db.selectDistinctOn([issueStatusChanges.issueId], { issueId: issueStatusChanges.issueId, reason: issueStatusChanges.cancelReason, note: issueStatusChanges.note })
          .from(issueStatusChanges)
          .where(and(eq(issueStatusChanges.tenantId, actor.tenantId), inArray(issueStatusChanges.issueId, cancelledIds), eq(issueStatusChanges.toStage, 'cancelled'),
            sql`${issueStatusChanges.fromStage} is distinct from 'cancelled'`))
          .orderBy(issueStatusChanges.issueId, desc(issueStatusChanges.createdAt), desc(issueStatusChanges.id))
        : Promise.resolve([]),
    ]);
    const cancellationMap = new Map(cancellations.map(row => [row.issueId, { reason: row.reason, note: row.note }]));
    const parentMap = new Map(parentRows.map(parent => [parent.id, parent]));
    const childMap = new Map(childRows.map(row => [row.parentId, { total: Number(row.total), closed: Number(row.closed), estimateHours: Number(row.estimateHours) }]));
    const kindSetting = (projectId: string, kind: IssueKind) => kindRows.find(row => row.projectId === projectId && row.kind === kind);
    const severitySetting = (projectId: string, level: IssueSeverity) => severityRows.find(row => row.projectId === projectId && row.level === level);
    const sendBackCounts = new Map(sendBacks.map(row => [row.issueId, Number(row.count)]));
    const statusMap = new Map(statusRows.map(status => [status.id, status]));
    const prioritySetting = (projectId: string, level: IssuePriority) => priorityRows.find(row => row.projectId === projectId && row.level === level);
    const assigneeMap = new Map(assignees.map(person => [person.id, person]));
    const dependenciesByIssue = new Map<string, IssueView['dependencySummaries']>();
    for (const row of dependencies) {
      if (!visibleProjectIds.includes(row.target.projectId)) continue;
      const current = dependenciesByIssue.get(row.dependency.issueId) ?? [];
      current.push({ id: row.target.id, title: row.target.title, status: row.target.status, kind: row.dependency.kind });
      dependenciesByIssue.set(row.dependency.issueId, current);
    }
    return records.map(issue => {
      const dependencySummaries = dependenciesByIssue.get(issue.id) ?? [];
      const assignee = issue.assigneeId ? assigneeMap.get(issue.assigneeId) ?? null : null;
      const handler = issue.handlerId ? assigneeMap.get(issue.handlerId) ?? null : null;
      const status = statusMap.get(issue.statusId)!;
      const priority = prioritySetting(issue.projectId, issue.priority);
      const kind = kindSetting(issue.projectId, issue.kind);
      const severity = issue.severity ? severitySetting(issue.projectId, issue.severity) : undefined;
      return {
        kindLabel: kind?.label ?? issueKindLabels[issue.kind], kindColor: kind?.color ?? defaultKindColors[issue.kind],
        severity: issue.severity,
        severityLabel: issue.severity ? severity?.label ?? issueSeverityLabels[issue.severity] : null,
        severityColor: issue.severity ? severity?.color ?? defaultSeverityColors[issue.severity] : null,
        statusName: status.name, statusColor: status.color,
        handlerRole: issue.handlerRole, handlerId: issue.handlerId, handler: handler ? toPersonView(handler) : null,
        awaitingClaim: issue.handlerId === null && appointedRole(issue.handlerRole) !== null, sendBackCount: sendBackCounts.get(issue.id) ?? 0,
        priorityLabel: priority?.label ?? issuePriorityLabels[issue.priority], priorityColor: priority?.color ?? defaultPriorityColors[issue.priority],
        number: issue.number, key: issue.key, moduleId: issue.moduleId, milestoneId: issue.milestoneId, labels: issue.labels,
        id: issue.id, projectId: issue.projectId, teamId: issue.teamId, title: issue.title, body: issue.body, acceptance: issue.acceptance,
        ownerId: issue.ownerId, priority: issue.priority, kind: issue.kind, estimateHours: issue.estimateHours, targetDate: issue.targetDate,
        reviewerId: issue.reviewerId, testerId: issue.testerId, acceptorId: issue.acceptorId, releaserId: issue.releaserId, status: issue.status,
        statusId: issue.statusId, assigneeId: issue.assigneeId,
        assignee: assignee ? toPersonView(assignee) : null, assignmentStatus: issue.assignmentStatus, proposedDueAt: issue.proposedDueAt,
        collaboratorIds: issue.collaboratorIds,
        collaborators: issue.collaboratorIds.flatMap(id => { const person = assigneeMap.get(id); return person ? [toPersonView(person)] : []; }),
        committedDueAt: issue.committedDueAt, responseNote: issue.responseNote, plannedStart: issue.plannedStart, plannedEnd: issue.plannedEnd,
        blockedReason: issue.blockedReason, actualStartedAt: issue.actualStartedAt, actualCompletedAt: issue.actualCompletedAt,
        dependencyIds: dependencySummaries.map(dependency => dependency.id), dependencySummaries,
        parentId: issue.parentId, parent: issue.parentId ? parentMap.get(issue.parentId) ?? null : null,
        children: childMap.get(issue.id) ?? { total: 0, closed: 0, estimateHours: 0 },
        rowVersion: issue.rowVersion, createdAt: issue.createdAt, updatedAt: issue.updatedAt,
        workflow: issue.workflow,
        frozen: issue.frozenAt && issue.frozenBy && issue.frozenReason
          ? { at: issue.frozenAt, byId: issue.frozenBy, byName: assigneeMap.get(issue.frozenBy)?.name ?? '', reason: issue.frozenReason } : null,
        cancellation: issue.status === 'cancelled' ? cancellationMap.get(issue.id) ?? { reason: null, note: null } : null,
      };
    });
  }

  private async toPersonalWorkItemViews(
    actor: Actor,
    records: IssueRecord[],
    visibleProjectIds: string[],
  ): Promise<PersonalWorkItemView[]> {
    if (records.length === 0) return [];
    const issueIds = records.map(issue => issue.id);
    const [views, requesterRows] = await Promise.all([
      this.toIssueViews(actor, records, visibleProjectIds),
      moduleReadDatabase(this.runtime).select({ issueId: workIntakes.issueId }).from(workIntakes).where(and(
        eq(workIntakes.tenantId, actor.tenantId),
        inArray(workIntakes.issueId, issueIds),
        eq(workIntakes.createdBy, actor.personId),
        eq(workIntakes.status, 'accepted'),
      )),
    ]);
    const requesterIssueIds = new Set(requesterRows.map(row => row.issueId));
    return records.map((issue, index) => {
      const relations: PersonalWorkItemView['relations'] = [];
      if (issue.assigneeId === actor.personId) relations.push('assigned');
      if (issue.ownerId === actor.personId || requesterIssueIds.has(issue.id)) relations.push('created');
      if (issue.reviewerId === actor.personId) relations.push('reviewing');
      if (issue.acceptorId === actor.personId) relations.push('accepting');
      if (issue.handlerId === actor.personId) relations.push('handling');
      if (issue.collaboratorIds.includes(actor.personId)) relations.push('collaborating');
      return { ...views[index]!, relations };
    });
  }


  private async authorizedProjectIds(actor: Actor): Promise<string[]> {
    const projectsForActor = await this.listProjects(actor);
    return projectsForActor.map(project => project.id);
  }

  private async subtreeProjectIds(tenantId: string, rootId: string, db: Executor): Promise<string[]> {
    return subtreeOf(await db.select({ id: projects.id, parentId: projects.parentId }).from(projects).where(eq(projects.tenantId, tenantId)))(rootId);
  }


  /**
   * Each appointed role must go to someone who may hold it (`roleEligibility`). Every refused role is reported at once,
   * each with the person and why, so the form can be fixed in one pass.
   */
  private async assertIssueRolesEligible(
    tx: Transaction, tenantId: string, projectId: string, roles: Partial<Record<`${AppointedIssueRole}Id`, string | null>>, manager: boolean,
  ): Promise<void> {
    const refused: Array<{ role: AppointedIssueRole; personId: string; reason: RoleRefusal }> = [];
    for (const role of appointedIssueRoles) {
      const personId = roles[`${role}Id`];
      if (!personId) continue;
      const check = await this.roleEligibility(tx, tenantId, projectId, personId, role, 'appoint', manager);
      if (!check.ok) refused.push({ role, personId, reason: check.reason });
    }
    if (refused.length === 0) return;
    const ids = [...new Set(refused.map(entry => entry.personId))];
    const names = new Map((await tx.select({ id: people.id, name: people.name }).from(people)
      .where(and(eq(people.tenantId, tenantId), inArray(people.id, ids)))).map(row => [row.id, row.name]));
    const reasons: string[] = [];
    for (const { role, personId, reason } of refused) {
      const label = await this.roleLabel(tx, tenantId, projectId, role);
      reasons.push(`${names.get(personId) ?? '该人员'}不能担任${label}：${roleRefusalText(reason, label)}`);
    }
    throw new DomainError(409, 'ASSIGNEE_NOT_ELIGIBLE', `${reasons.join('；')}。`, { refused });
  }

  /**
   * Whether the person may hold `role` on the project's work, for `purpose`:
   * - always: an active person whose membership of the project is in force;
   * - in a `duty` project: holding the role's duty (`executor` for the assignee);
   * - taking work: a person who paused it is skipped by default handler rules (`default`), may still claim (`claim`),
   *   may have a rule saved for them (`rule`), and may be named only by a project manager (`appoint`).
   * The membership row is locked so a concurrent change to it waits for this decision.
   */
  private async roleEligibility(
    tx: Executor, tenantId: string, projectId: string, personId: string, role: Duty, purpose: RolePurpose, manager: boolean,
  ): Promise<{ ok: true; person: typeof people.$inferSelect } | { ok: false; reason: RoleRefusal }> {
    const [project] = await tx.select({ handlerScope: projects.handlerScope }).from(projects)
      .where(and(eq(projects.tenantId, tenantId), eq(projects.id, projectId)));
    const query = tx.select({ person: people, membership: memberships }).from(people)
      .innerJoin(memberships, and(eq(memberships.tenantId, people.tenantId), eq(memberships.personId, people.id), eq(memberships.projectId, projectId)))
      .innerJoin(roleGrants, currentMembershipGrant(tenantId))
      .where(and(eq(people.tenantId, tenantId), eq(people.id, personId), eq(people.active, true)))
      .limit(1);
    const [row] = purpose === 'default' ? await query : await query.for('update', { of: memberships });
    if (!row) {
      const [person] = await tx.select({ active: people.active }).from(people).where(and(eq(people.tenantId, tenantId), eq(people.id, personId)));
      return { ok: false, reason: !person ? 'person_missing' : !person.active ? 'person_inactive' : 'not_member' };
    }
    if (project?.handlerScope !== 'open' && !row.membership.duties.includes(role)) return { ok: false, reason: 'duty_not_held' };
    if (!row.membership.acceptingWork && (purpose === 'default' || (purpose === 'appoint' && !manager))) return { ok: false, reason: 'not_accepting_work' };
    return { ok: true, person: row.person };
  }

  /** `roleEligibility`, refusing with the reason in words. */
  private async requireRoleHolder(
    tx: Transaction, tenantId: string, projectId: string, personId: string, role: Duty, purpose: RolePurpose, manager: boolean,
  ): Promise<typeof people.$inferSelect> {
    const check = await this.roleEligibility(tx, tenantId, projectId, personId, role, purpose, manager);
    if (check.ok) return check.person;
    const label = role === 'executor' ? '负责人' : await this.roleLabel(tx, tenantId, projectId, role);
    const [person] = await tx.select({ name: people.name }).from(people).where(and(eq(people.tenantId, tenantId), eq(people.id, personId)));
    throw new DomainError(409, 'ASSIGNEE_NOT_ELIGIBLE', `${person?.name ?? '该人员'}不能担任${label}：${roleRefusalText(check.reason, label)}。`, {
      refused: [{ role, personId, reason: check.reason }],
    });
  }



  /**
   * Every business condition that moving `issue` into `target` does not meet yet, all of them rather than the first:
   * starting needs no block and finished hard prerequisites; simple work skips review; completing needs the acceptor
   * (or a manager) and, for linked code, the code gate; entering review or done needs the project's switched-on gates
   * (children finished, linked bugs finished); moving forward out of a stage needs its required deliverables; and the target status's entry note, fields and handler when `input` is
   * given. Who may make the move and whether such a move exists are the commands' own checks, thrown as before.
   */
  async checkTransition(tx: Transaction, actor: Actor, issue: IssueRecord, target: TransitionTarget): Promise<TransitionCheck> {
    const stage = target.status.stage;
    const blockers: TransitionBlocker[] = [];
    if (stage !== issue.status) {
      const simple = issue.workflow.preset === 'simple';
      const starting = stage === 'active' && issue.status === 'planned';
      const completing = stage === 'done';
      if (stage === 'review' && simple) {
        blockers.push({ code: 'WORKFLOW_REVIEW_NOT_SUPPORTED', message: '简洁协作由当前负责人直接完成，不进入审核流程', resolution: '由当前负责人直接完成' });
      }
      if (completing && !simple && issue.status === 'review') {
        const code = await codeCompletionCheck(tx, actor, issue);
        if (code.required && code.reason) {
          blockers.push({
            code: code.code ?? 'CODE_REVIEW_GATE', message: target.storedEvidence ? `${code.reason}（依据最近一次读取的代码证据）` : code.reason,
            resolution: '在“代码评审”中关联或刷新实际证据并完成指定评审，再由指定验收人验收',
          });
        } else if (!code.required && issue.acceptorId !== actor.personId && !target.manager) {
          blockers.push({ code: 'ISSUE_ACCEPTANCE_REQUIRED', message: '仅指定验收人或项目管理员可以完成审核中的工作项', resolution: '由指定验收人或项目管理员验收' });
        }
      }
      const blocked = issue.blockedReason && (starting || completing);
      if (blocked && starting) blockers.push({ code: 'ISSUE_BLOCKED', message: '请先解除阻塞后再开始', resolution: '解除阻塞' });
      if (starting || (completing && simple)) {
        const unresolved = await this.gateItems(tx, actor, issue, and(
          sql`${issues.id} in (select depends_on_issue_id from issue_dependencies where tenant_id = ${issue.tenantId} and issue_id = ${issue.id} and kind = 'blocks')`,
          sql`${issues.status} <> 'done'`,
        ));
        if (unresolved) blockers.push({ code: 'HARD_DEPENDENCY_UNRESOLVED', message: '存在尚未完成的硬前置工作项', items: unresolved, resolution: '先完成这些前置工作项' });
      }
      if (blocked && completing) blockers.push({ code: 'ISSUE_BLOCKED', message: '阻塞中的工作项不能完成', resolution: '解除阻塞' });
      if ((gatedStages as readonly IssueStatus[]).includes(stage)) {
        const gates = await this.stageGates(tx, issue, stage);
        const open = sql`${issues.status} not in ('done', 'cancelled')`;
        if (gates.childrenClosed) {
          const children = await this.gateItems(tx, actor, issue, and(eq(issues.parentId, issue.id), open));
          if (children) blockers.push({ code: 'CHILDREN_UNFINISHED', message: `还有 ${children.length} 个子项未结束`, items: children, resolution: '完成或取消这些子项' });
        }
        if (gates.linkedBugsClosed) {
          // `relates` has no direction: a bug linked from either side counts.
          const bugs = await this.gateItems(tx, actor, issue, and(eq(issues.kind, 'bug'), open, sql`${issues.id} in (
            select depends_on_issue_id from issue_dependencies where tenant_id = ${issue.tenantId} and issue_id = ${issue.id} and kind = 'relates'
            union select issue_id from issue_dependencies where tenant_id = ${issue.tenantId} and depends_on_issue_id = ${issue.id} and kind = 'relates')`));
          if (bugs) blockers.push({ code: 'LINKED_BUGS_OPEN', message: `还有 ${bugs.length} 个关联缺陷未结束`, items: bugs, resolution: '修复并关闭这些缺陷，或解除关联' });
        }
      }
      const deliverables = await deliverableBlocker(tx, issue, stage);
      if (deliverables) blockers.push(deliverables);
    }
    if (target.input) blockers.push(...await this.handoffBlockers(tx, actor, issue, target.status, target.input));
    return { allowed: blockers.length === 0, blockers };
  }

  /**
   * The work items matching `condition` that a gate is about, or null when there are none. Items in projects the actor
   * cannot read still count; they show without key or title.
   */
  private async gateItems(tx: Executor, actor: Actor, issue: IssueRecord, condition: SQL | undefined): Promise<TransitionBlockerItem[] | null> {
    const rows = await tx.select({ id: issues.id, key: issues.key, title: issues.title, stage: issues.status, state: projectStatuses.name, projectId: issues.projectId })
      .from(issues)
      .innerJoin(projectStatuses, and(eq(projectStatuses.tenantId, issues.tenantId), eq(projectStatuses.id, issues.statusId)))
      .where(and(eq(issues.tenantId, issue.tenantId), sql`${issues.id} <> ${issue.id}`, condition))
      .orderBy(asc(issues.number)).limit(200);
    if (rows.length === 0) return null;
    const readable = rows.some(row => row.projectId !== issue.projectId) ? new Set(await this.authorizedProjectIds(actor)) : null;
    return rows.map(row => !readable || row.projectId === issue.projectId || readable.has(row.projectId)
      ? { id: row.id, key: row.key, title: row.title, state: row.state, stage: row.stage }
      : { id: row.id, key: '', title: '无权查看的工作项', state: row.state, stage: row.stage });
  }

  private async stageGates(db: Executor, issue: IssueRecord, stage: IssueStatus): Promise<StageGates> {
    const [row] = await db.select({ gates: projectStageSettings.gates }).from(projectStageSettings).where(and(
      eq(projectStageSettings.tenantId, issue.tenantId), eq(projectStageSettings.projectId, issue.projectId), eq(projectStageSettings.stage, stage),
    ));
    return row?.gates ?? noGates;
  }

  /**
   * What entering `target` asks the move to carry and it does not: the note, the entry fields, and a handler when the
   * role is empty, no default handler rule names one and work cannot wait for a claim. Moves made by the code platform
   * or a Feishu card, and undoing a move, carry nothing and skip them.
   */
  private async handoffBlockers(
    tx: Transaction, actor: Actor, issue: IssueRecord, target: TargetStatus, input: NonNullable<TransitionTarget['input']>,
  ): Promise<TransitionBlocker[]> {
    if (input.via === 'webhook' || input.via === 'system') return [];
    const parsed = handoffInputSchema.parse(input.handoff ?? {});
    const blockers: TransitionBlocker[] = [];
    if (target.requiresNote && !(parsed.note ?? input.note)) {
      blockers.push({ code: 'HANDOFF_NOTE_REQUIRED', message: `进入「${target.name}」需要填写附言`, resolution: '填写附言' });
    }
    const given = parsed.fields ?? {};
    const missing = target.entryFields.filter(label => !given[label]);
    if (missing.length > 0) {
      blockers.push({ code: 'HANDOFF_FIELDS_REQUIRED', message: `进入「${target.name}」需要填写：${missing.join('、')}`, resolution: `填写${missing.join('、')}` });
    }
    const role = appointedRole(target.handlerRole);
    if (role && !parsed.handlerId && !issue[`${role}Id`] && !target.claimable && !await this.defaultHandler(tx, issue, target.id, role)) {
      const label = await this.roleLabel(tx, actor.tenantId, issue.projectId, role);
      blockers.push({ code: 'HANDLER_REQUIRED', message: `进入「${target.name}」需要指定${label}`, resolution: `指定${label}` });
    }
    return blockers;
  }

  private async assertNoDependencyCycle(tx: Transaction, tenantId: string, issueId: string, proposedBlockers: string[]): Promise<void> {
    const existing = await tx.select().from(issueDependencies).where(and(
      eq(issueDependencies.tenantId, tenantId), eq(issueDependencies.kind, 'blocks'), sql`${issueDependencies.issueId} <> ${issueId}`,
    ));
    const graph = new Map<string, string[]>();
    for (const edge of existing) {
      const next = graph.get(edge.issueId) ?? [];
      next.push(edge.dependsOnIssueId);
      graph.set(edge.issueId, next);
    }
    for (const blocker of proposedBlockers) {
      const stack = [blocker];
      const visited = new Set<string>();
      while (stack.length > 0) {
        const current = stack.pop()!;
        if (current === issueId) throw new DomainError(409, 'DEPENDENCY_CYCLE', '硬前置依赖不能形成循环');
        if (visited.has(current)) continue;
        visited.add(current);
        stack.push(...(graph.get(current) ?? []));
      }
    }
  }

  /**
   * Records a status change of `after`, or its first status when `before` is null; a save that kept the status records
   * nothing. Everyone watching the issue hears of the change, except the actor and whoever the same change already told
   * about this issue by another notice (a new handler, the reviewer asked to review, …): the watch notice goes out just
   * before the transaction commits, once every other notice is known.
   */
  private async recordStatusChange(
    tx: Transaction, actor: Actor, before: Pick<IssueRecord, 'statusId' | 'status' | 'handlerId'> | null, after: IssueRecord,
    origin: { via?: StatusChangeVia; runId?: string | null; sentBack?: boolean; cancelReason?: IssueCancelReason | null } = {},
    note: string | null = null, fields: HandoffPlan['fields'] = null,
  ): Promise<void> {
    if (before && before.statusId === after.statusId) return;
    const runId = origin.runId ?? null;
    const cancelReason = after.status === 'cancelled' && before?.status !== 'cancelled' ? origin.cancelReason ?? null : null;
    await tx.insert(issueStatusChanges).values({
      tenantId: after.tenantId, issueId: after.id, fromStatusId: before?.statusId ?? null, toStatusId: after.statusId,
      fromStage: before?.status ?? null, toStage: after.status, actorId: actor.personId,
      via: origin.via ?? (runId ? 'agent' : 'ui'), runId, note, fields, sentBack: origin.sentBack ?? false, fromHandlerId: before?.handlerId ?? null, toHandlerId: after.handlerId,
      cancelReason,
    });
    if (!before) return;
    const names = await tx.select({ id: projectStatuses.id, name: projectStatuses.name }).from(projectStatuses)
      .where(and(eq(projectStatuses.tenantId, after.tenantId), inArray(projectStatuses.id, [before.statusId, after.statusId])));
    const name = (id: string) => names.find(status => status.id === id)?.name ?? '';
    const why = cancelReason ? `，原因：${issueCancelReasonLabels[cancelReason]}` : '';
    const message = `你关注的 ${after.key} ${after.title} 从「${name(before.statusId)}」变为「${name(after.statusId)}」${why}${note ? `。说明：${note}` : ''}`.slice(0, 2000);
    const eventKey = `issue:${after.id}:watch-status:${after.rowVersion}`;
    beforeCommit(tx, async () => {
      // Read again at commit: a later step of the same change may have swapped people on the item.
      const [current] = await tx.select().from(issues).where(and(eq(issues.tenantId, after.tenantId), eq(issues.id, after.id)));
      if (current) await this.notifyWatchers(tx, actor, current, { kind: 'issue_watch_status', eventKey, message, skip: [] });
    });
  }

  /**
   * Who watches the issue: the people who chose to, and whoever holds a role on it now (creator, assignee, reviewer,
   * tester, acceptor, releaser, current handler) unless they chose not to. Someone replaced in a role stops watching
   * unless they chose to watch.
   */
  async issueWatcherIds(db: Executor, issue: Pick<IssueRecord, 'tenantId' | 'id' | IssueRoleField>): Promise<string[]> {
    const rows = await db.select({ personId: issueWatchers.personId, watching: issueWatchers.watching }).from(issueWatchers)
      .where(and(eq(issueWatchers.tenantId, issue.tenantId), eq(issueWatchers.issueId, issue.id)));
    const optedOut = new Set(rows.filter(row => !row.watching).map(row => row.personId));
    const watchers = new Set(issueWatchRoles.flatMap(role => issueRoleHolders(issue, role)).filter(id => !optedOut.has(id)));
    for (const row of rows) if (row.watching) watchers.add(row.personId);
    return [...watchers];
  }

  /**
   * Tells the issue's watchers who may still read it, leaving out the actor and `skip`. Watching is best effort: without
   * a notification service nobody is told, and nobody who lost access holds up the change.
   */
  private async notifyWatchers(
    tx: Transaction, actor: Actor, issue: IssueRecord, notice: { kind: string; eventKey: string; message: string; skip: string[] },
  ): Promise<void> {
    if (!this.notifications) return;
    const skip = new Set([actor.personId, ...notice.skip, ...(this.toldInTransaction.get(tx)?.get(issue.id) ?? [])]);
    const candidates = (await this.issueWatcherIds(tx, issue)).filter(personId => !skip.has(personId));
    const readers = await this.issueReaders(tx, actor.tenantId, issue.projectId, candidates);
    if (readers.length === 0) return;
    await this.enqueueNotification(tx, {
      actor, source: issueNotificationSource(issue.id, issue.rowVersion), eventKey: notice.eventKey, kind: notice.kind, message: notice.message, personIds: readers,
    });
  }

  /** Those of `personIds` who are active and may read the project's work now. */
  private async issueReaders(tx: Transaction, tenantId: string, projectId: string, personIds: string[]): Promise<string[]> {
    if (personIds.length === 0) return [];
    const active = await tx.select({ id: people.id }).from(people)
      .where(and(eq(people.tenantId, tenantId), eq(people.active, true), inArray(people.id, personIds)));
    const readers: string[] = [];
    for (const { id } of active) {
      try {
        await this.requireProject({ tenantId, personId: id }, projectId, false, tx);
        readers.push(id);
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
      }
    }
    return readers;
  }

  private async workflowView(db: Executor, tenantId: string, projectId: string, canEdit: boolean): Promise<ProjectWorkflowView> {
    const [statusRows, stageRows, priorityRows, roleRows, kindRows, severityRows, ruleRows, handlerRuleRows, counts, deliverableSlots] = await Promise.all([
      db.select().from(projectStatuses).where(and(eq(projectStatuses.tenantId, tenantId), eq(projectStatuses.projectId, projectId)))
        .orderBy(asc(projectStatuses.position), asc(projectStatuses.createdAt), asc(projectStatuses.id)),
      db.select().from(projectStageSettings).where(and(eq(projectStageSettings.tenantId, tenantId), eq(projectStageSettings.projectId, projectId))),
      db.select().from(projectPrioritySettings).where(and(eq(projectPrioritySettings.tenantId, tenantId), eq(projectPrioritySettings.projectId, projectId))),
      db.select().from(projectRoleSettings).where(and(eq(projectRoleSettings.tenantId, tenantId), eq(projectRoleSettings.projectId, projectId))),
      db.select().from(projectKindSettings).where(and(eq(projectKindSettings.tenantId, tenantId), eq(projectKindSettings.projectId, projectId))),
      db.select().from(projectSeveritySettings).where(and(eq(projectSeveritySettings.tenantId, tenantId), eq(projectSeveritySettings.projectId, projectId))),
      db.select({ rule: projectStatusRules, savedByName: people.name }).from(projectStatusRules)
        .innerJoin(people, and(eq(people.tenantId, projectStatusRules.tenantId), eq(people.id, projectStatusRules.savedBy)))
        .where(and(eq(projectStatusRules.tenantId, tenantId), eq(projectStatusRules.projectId, projectId)))
        .orderBy(asc(projectStatusRules.position), asc(projectStatusRules.createdAt)),
      db.select({ rule: projectHandlerRules, personName: people.name }).from(projectHandlerRules)
        .innerJoin(people, and(eq(people.tenantId, projectHandlerRules.tenantId), eq(people.id, projectHandlerRules.personId)))
        .where(and(eq(projectHandlerRules.tenantId, tenantId), eq(projectHandlerRules.projectId, projectId)))
        .orderBy(asc(projectHandlerRules.position), asc(projectHandlerRules.createdAt)),
      db.select({ statusId: issues.statusId, count: sql<number>`count(*)::int` }).from(issues)
        .where(and(eq(issues.tenantId, tenantId), eq(issues.projectId, projectId))).groupBy(issues.statusId),
      listDeliverableSlots(db, tenantId, projectId),
    ]);
    const [scope] = await db.select({ handlerScope: projects.handlerScope }).from(projects).where(and(eq(projects.tenantId, tenantId), eq(projects.id, projectId)));
    const countByStatus = new Map(counts.map(row => [row.statusId, Number(row.count)]));
    const stageOrder = issueStatusSchema.options;
    const statuses = [...statusRows].sort((left, right) => stageOrder.indexOf(left.stage) - stageOrder.indexOf(right.stage)).map(row => ({
      id: row.id, projectId: row.projectId, name: row.name, stage: row.stage, color: row.color, position: row.position,
      description: row.description, archived: row.archived, rowVersion: row.rowVersion, handlerRole: row.handlerRole,
      claimable: row.claimable, requiresNote: row.requiresNote, entryFields: row.entryFields, wipLimit: row.wipLimit, issueCount: countByStatus.get(row.id) ?? 0,
    }));
    return {
      projectId, canEdit, handlerScope: scope?.handlerScope ?? 'duty',
      stages: stageOrder.map(stage => {
        const setting = stageRows.find(row => row.stage === stage);
        return {
          stage, label: setting?.label ?? issueStageLabels[stage], defaultLabel: issueStageLabels[stage], enabled: setting?.enabled ?? true,
          optional: (optionalStages as readonly IssueStatus[]).includes(stage),
          issueCount: statuses.filter(status => status.stage === stage).reduce((sum, status) => sum + status.issueCount, 0),
          gates: (gatedStages as readonly IssueStatus[]).includes(stage) ? setting?.gates ?? noGates : null,
        };
      }),
      statuses,
      priorities: issuePriorities.map(level => {
        const setting = priorityRows.find(row => row.level === level);
        return {
          level, label: setting?.label ?? issuePriorityLabels[level], defaultLabel: issuePriorityLabels[level],
          color: setting?.color ?? defaultPriorityColors[level], description: setting?.description ?? '', enabled: setting?.enabled ?? true,
          required: level === 'medium',
        };
      }),
      kinds: issueKinds.map(kind => {
        const setting = kindRows.find(row => row.kind === kind);
        return {
          kind, label: setting?.label ?? issueKindLabels[kind], defaultLabel: issueKindLabels[kind], color: setting?.color ?? defaultKindColors[kind],
          enabled: setting?.enabled ?? true, required: kind === 'feature',
        };
      }),
      severities: issueSeverities.map(level => {
        const setting = severityRows.find(row => row.level === level);
        return {
          level, label: setting?.label ?? issueSeverityLabels[level], defaultLabel: issueSeverityLabels[level],
          color: setting?.color ?? defaultSeverityColors[level], description: setting?.description ?? '',
        };
      }),
      statusRules: ruleRows.map(({ rule, savedByName }) => ({
        id: rule.id, projectId: rule.projectId, trigger: rule.trigger, environment: rule.environment, fromStatusIds: rule.fromStatusIds,
        toStatusId: rule.toStatusId, requireAuthorAssignee: rule.requireAuthorAssignee, position: rule.position, savedById: rule.savedBy,
        savedByName, rowVersion: rule.rowVersion,
      })),
      handlerRules: handlerRuleRows.map(({ rule, personName }) => ({
        id: rule.id, statusId: rule.statusId, moduleId: rule.moduleId, kind: rule.kind, label: rule.label, personId: rule.personId, personName,
        position: rule.position, rowVersion: rule.rowVersion,
      })),
      roles: issueRoles.map(role => ({
        role, label: roleRows.find(row => row.role === role)?.label ?? issueRoleLabels[role], defaultLabel: issueRoleLabels[role],
      })),
      deliverableSlots,
    };
  }

  /**
   * Strict work needs the review stage, so switching to strict turns it back on. Switching to simple turns off triage and
   * review where they hold no work and the project never chose for them.
   */
  private async alignStagesWithPreset(tx: Transaction, tenantId: string, projectId: string, preset: 'strict' | 'simple'): Promise<void> {
    if (preset === 'strict') {
      const review = and(eq(projectStageSettings.tenantId, tenantId), eq(projectStageSettings.projectId, projectId), eq(projectStageSettings.stage, 'review'));
      // The row keeps the stage's name and gates.
      await tx.update(projectStageSettings).set({ enabled: true }).where(review);
      return;
    }
    for (const stage of optionalStages) {
      const [used] = await tx.select({ id: issues.id }).from(issues).where(and(
        eq(issues.tenantId, tenantId), eq(issues.projectId, projectId),
        stage === 'review'
          ? sql`(${issues.status} = 'review' or (${issues.workflow}->>'preset' = 'strict' and ${issues.status} not in ('done', 'cancelled')))`
          : eq(issues.status, stage),
      )).limit(1);
      if (used) continue;
      // A row that only carries gates (or a name) has not chosen the stage's use; one the project switched on explicitly
      // cannot be told apart from it and is switched off as well.
      await tx.insert(projectStageSettings).values({ tenantId, projectId, stage, enabled: false })
        .onConflictDoUpdate({
          target: [projectStageSettings.tenantId, projectStageSettings.projectId, projectStageSettings.stage],
          set: { enabled: false }, where: sql`${projectStageSettings.label} is null`,
        });
    }
  }

  private async boardPreferencesView(db: Executor, actor: Actor, project: ProjectRecord, canEditProject: boolean): Promise<BoardPreferencesView> {
    const [row] = await db.select().from(personBoardPreferences).where(and(
      eq(personBoardPreferences.tenantId, actor.tenantId), eq(personBoardPreferences.personId, actor.personId), eq(personBoardPreferences.projectId, project.id),
    ));
    // Until a manager chooses, cards show what they always have: kind, priority where the scenario shows it, assignee and due date.
    const projectFields: CardField[] = project.cardFields ?? ['kind', ...(project.scenario.visibleFields.includes('priority') ? ['priority' as const] : []), 'assignee', 'due'];
    return {
      projectId: project.id, projectFields, personalFields: row?.cardFields ?? null, fields: row?.cardFields ?? projectFields,
      hiddenStatusIds: row?.hiddenStatusIds ?? [], collapsedStatusIds: row?.collapsedStatusIds ?? [], swimlane: row?.swimlane ?? null, canEditProject,
    };
  }

  private async lockStatus(tx: Transaction, tenantId: string, projectId: string, statusId: string, version: number): Promise<ProjectStatusRecord> {
    const [status] = await tx.select().from(projectStatuses).where(and(
      eq(projectStatuses.tenantId, tenantId), eq(projectStatuses.projectId, projectId), eq(projectStatuses.id, statusId),
    )).for('update');
    if (!status) throw new DomainError(404, 'STATUS_NOT_FOUND', '状态不存在或不属于该项目');
    if (status.rowVersion !== version) throw new DomainError(409, 'STATUS_VERSION_CONFLICT', '状态已被其他操作修改，请刷新后重试');
    return status;
  }

  private async assertStatusNameFree(tx: Transaction, tenantId: string, projectId: string, name: string, exceptId: string | null): Promise<void> {
    const [taken] = await tx.select({ id: projectStatuses.id }).from(projectStatuses).where(and(
      eq(projectStatuses.tenantId, tenantId), eq(projectStatuses.projectId, projectId), eq(projectStatuses.archived, false),
      sql`lower(${projectStatuses.name}) = lower(${name})`,
    ));
    if (taken && taken.id !== exceptId) throw new DomainError(409, 'STATUS_NAME_TAKEN', `项目中已有名为「${name}」的状态`);
  }

  /** Disabled levels cannot be chosen; a level the item already has stays until it is changed. */
  private async assertPriorityEnabled(tx: Executor, tenantId: string, projectId: string, level: IssuePriority): Promise<void> {
    const [setting] = await tx.select({ enabled: projectPrioritySettings.enabled, label: projectPrioritySettings.label }).from(projectPrioritySettings)
      .where(and(eq(projectPrioritySettings.tenantId, tenantId), eq(projectPrioritySettings.projectId, projectId), eq(projectPrioritySettings.level, level)));
    if (setting && !setting.enabled) throw new DomainError(409, 'PRIORITY_DISABLED', `优先级「${setting.label ?? issuePriorityLabels[level]}」在该项目中已停用`);
  }

  private async labelLibraryView(db: Executor, tenantId: string, projectId: string, canEdit: boolean): Promise<ProjectLabelLibraryView> {
    const [[project], rows, counts] = await Promise.all([
      db.select({ freeLabels: projects.freeLabels }).from(projects).where(and(eq(projects.tenantId, tenantId), eq(projects.id, projectId))),
      db.select().from(projectLabels).where(and(eq(projectLabels.tenantId, tenantId), eq(projectLabels.projectId, projectId)))
        .orderBy(asc(projectLabels.archived), asc(projectLabels.name)),
      db.execute<{ name: string; count: string }>(sql`
        select lower(label) as name, count(distinct issues.id)::text as count from issues, unnest(issues.labels) as label
        where issues.tenant_id = ${tenantId} and issues.project_id = ${projectId} group by lower(label)
      `),
    ]);
    const countByName = new Map(counts.rows.map(row => [row.name, Number(row.count)]));
    return {
      projectId, canEdit, freeLabels: project?.freeLabels ?? true,
      labels: rows.map(row => ({
        id: row.id, projectId: row.projectId, name: row.name, color: row.color, description: row.description, archived: row.archived,
        rowVersion: row.rowVersion, group: row.groupName, issueCount: countByName.get(row.name.toLowerCase()) ?? 0,
      })),
    };
  }

  /**
   * The labels to store for a work item, spelled as the library spells them. A label the item already had stays even if
   * the library no longer offers it; a new name joins the library when the project allows free labels and is refused
   * otherwise, as is a newly added archived label.
   */
  private async resolveLabels(tx: Transaction, tenantId: string, projectId: string, requested: string[], previous: string[]): Promise<string[]> {
    if (requested.length === 0) return [];
    const [[project], rows] = await Promise.all([
      tx.select({ freeLabels: projects.freeLabels }).from(projects).where(and(eq(projects.tenantId, tenantId), eq(projects.id, projectId))),
      tx.select().from(projectLabels).where(and(eq(projectLabels.tenantId, tenantId), eq(projectLabels.projectId, projectId))),
    ]);
    const had = new Set(previous.map(label => label.toLowerCase()));
    const resolved: string[] = [];
    for (const label of requested) {
      const key = label.toLowerCase();
      const active = rows.find(row => !row.archived && row.name.toLowerCase() === key);
      if (active) resolved.push(active.name);
      else if (had.has(key)) resolved.push(previous.find(entry => entry.toLowerCase() === key)!);
      else if (rows.some(row => row.archived && row.name.toLowerCase() === key)) throw new DomainError(409, 'LABEL_ARCHIVED', `标签「${label}」已停用，不能再添加`);
      else if (!project?.freeLabels) throw new DomainError(409, 'LABEL_NOT_IN_LIBRARY', `项目只允许使用标签库中的标签，「${label}」不在标签库中`);
      else {
        await tx.insert(projectLabels).values({ tenantId, projectId, name: label }).onConflictDoNothing();
        resolved.push(label);
      }
    }
    const labels = [...new Set(resolved)];
    // A group allows one label per work item; what an item already carried is left alone until it gains a label there.
    const groups = new Map<string, string[]>();
    for (const label of labels) {
      const group = rows.find(row => !row.archived && row.name === label)?.groupName;
      if (group) groups.set(group, [...groups.get(group) ?? [], label]);
    }
    for (const [group, members] of groups) {
      if (members.length > 1 && members.some(label => !had.has(label.toLowerCase()))) {
        throw new DomainError(409, 'LABEL_GROUP_CONFLICT', `标签组「${group}」中只能选一个标签：${members.join('、')}`);
      }
    }
    return labels;
  }

  /**
   * Writes `to` over every spelling of `from` on the project's work items (and in its automations' label filters),
   * keeping the order and dropping duplicates; returns how many work items changed.
   */
  private async rewriteLabel(tx: Transaction, tenantId: string, projectId: string, from: string, to: string): Promise<number> {
    const changed = await tx.execute(sql`
      update issues set labels = (
        select coalesce(array_agg(name order by position), '{}'::text[]) from (
          select case when lower(label) = lower(${from}) then ${to} else label end as name, min(position) as position
          from unnest(issues.labels) with ordinality as entry(label, position) group by 1
        ) as renamed
      ), row_version = row_version + 1, updated_at = now()
      where tenant_id = ${tenantId} and project_id = ${projectId}
        and exists (select 1 from unnest(issues.labels) as label where lower(label) = lower(${from}))
    `);
    await tx.execute(sql`
      update automations set conditions = jsonb_set(conditions, '{labels}', (
        select coalesce(jsonb_agg(distinct case when lower(value) = lower(${from}) then ${to} else value end), '[]'::jsonb)
        from jsonb_array_elements_text(conditions->'labels') as value
      ))
      where tenant_id = ${tenantId} and project_id = ${projectId}
        and exists (select 1 from jsonb_array_elements_text(conditions->'labels') as value where lower(value) = lower(${from}))
    `);
    return changed.rowCount ?? 0;
  }

  private async setLabelArchived(
    actor: Actor, projectId: string, labelId: string, input: ProjectLabelVersionInput, archived: boolean,
  ): Promise<ProjectLabelLibraryView> {
    const parsed = projectLabelVersionInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', archived ? 'work.archive_label' : 'work.restore_label', async tx => {
      await this.requireWritableProject(actor, projectId, true, tx);
      const label = await this.lockLabel(tx, actor.tenantId, projectId, labelId, parsed.version);
      if (!archived) await this.assertLabelNameFree(tx, actor.tenantId, projectId, label.name, label.id);
      await tx.update(projectLabels).set({ archived, rowVersion: sql`${projectLabels.rowVersion} + 1` })
        .where(and(eq(projectLabels.tenantId, actor.tenantId), eq(projectLabels.id, label.id)));
      await this.audit(tx, actor, archived ? 'label.archived' : 'label.restored', label.id, { projectId, name: label.name });
      return this.labelLibraryView(tx, actor.tenantId, projectId, true);
    });
  }

  private async lockLabel(tx: Transaction, tenantId: string, projectId: string, labelId: string, version: number) {
    const [label] = await tx.select().from(projectLabels).where(and(
      eq(projectLabels.tenantId, tenantId), eq(projectLabels.projectId, projectId), eq(projectLabels.id, labelId),
    )).for('update');
    if (!label) throw new DomainError(404, 'LABEL_NOT_FOUND', '标签不存在或不属于该项目');
    if (label.rowVersion !== version) throw new DomainError(409, 'LABEL_VERSION_CONFLICT', '标签已被其他操作更新，请刷新后重试');
    return label;
  }

  private async assertLabelNameFree(tx: Transaction, tenantId: string, projectId: string, name: string, exceptId: string | null): Promise<void> {
    const [taken] = await tx.select({ id: projectLabels.id }).from(projectLabels).where(and(
      eq(projectLabels.tenantId, tenantId), eq(projectLabels.projectId, projectId), eq(projectLabels.archived, false),
      sql`lower(${projectLabels.name}) = lower(${name})`, exceptId ? sql`${projectLabels.id} <> ${exceptId}` : undefined,
    ));
    if (taken) throw new DomainError(409, 'LABEL_NAME_TAKEN', `标签库中已有「${name}」，可以改用合并`);
  }

  private async assertKindEnabled(tx: Executor, tenantId: string, projectId: string, kind: IssueKind): Promise<void> {
    const [setting] = await tx.select({ enabled: projectKindSettings.enabled, label: projectKindSettings.label }).from(projectKindSettings)
      .where(and(eq(projectKindSettings.tenantId, tenantId), eq(projectKindSettings.projectId, projectId), eq(projectKindSettings.kind, kind)));
    if (setting && !setting.enabled) throw new DomainError(409, 'KIND_DISABLED', `类型「${setting.label ?? issueKindLabels[kind]}」在该项目中已停用`);
  }

  private async requireActiveStatus(tx: Transaction, tenantId: string, projectId: string, statusId: string): Promise<ProjectStatusRecord> {
    const [status] = await tx.select().from(projectStatuses).where(and(
      eq(projectStatuses.tenantId, tenantId), eq(projectStatuses.projectId, projectId), eq(projectStatuses.id, statusId),
    ));
    if (!status) throw new DomainError(404, 'STATUS_NOT_FOUND', '状态不存在或不属于该项目');
    if (status.archived) throw new DomainError(409, 'STATUS_ARCHIVED', `状态「${status.name}」已停用`);
    return status;
  }

  /** The status a stage change lands on: the named one, or the stage's first active status. */
  private async targetStatus(tx: Transaction, tenantId: string, projectId: string, stage: IssueStatus, statusId: string | undefined): Promise<ProjectStatusRecord> {
    if (statusId) {
      const status = await this.requireActiveStatus(tx, tenantId, projectId, statusId);
      if (status.stage !== stage) throw new DomainError(409, 'STATUS_STAGE_MISMATCH', '所选状态不属于目标阶段');
      return status;
    }
    const [status] = await tx.select().from(projectStatuses).where(and(
      eq(projectStatuses.tenantId, tenantId), eq(projectStatuses.projectId, projectId), eq(projectStatuses.stage, stage), eq(projectStatuses.archived, false),
    )).orderBy(asc(projectStatuses.position), asc(projectStatuses.createdAt), asc(projectStatuses.id)).limit(1);
    if (!status) throw new DomainError(409, 'STATUS_NOT_FOUND', '目标阶段没有启用的状态');
    return status;
  }

  private async roleLabel(tx: Transaction, tenantId: string, projectId: string, role: IssueRole): Promise<string> {
    const [setting] = await tx.select({ label: projectRoleSettings.label }).from(projectRoleSettings).where(and(
      eq(projectRoleSettings.tenantId, tenantId), eq(projectRoleSettings.projectId, projectId), eq(projectRoleSettings.role, role),
    ));
    return setting?.label ?? issueRoleLabels[role];
  }

  /**
   * Checks the handoff given for a move into `target` (a handler the status lets be named, fields it has) and returns
   * the role to fill, the note and the entry fields for the status history. Moves made by the code platform or a Feishu
   * card, and undoing a move, carry nothing.
   */
  private async planHandoff(
    tx: Transaction, actor: Actor, issue: IssueRecord, target: ProjectStatusRecord, handoff: HandoffInput | undefined, note: string | null,
    via: StatusChangeVia, manager: boolean,
  ): Promise<HandoffPlan> {
    const parsed = handoffInputSchema.parse(handoff ?? {});
    const role = appointedRole(target.handlerRole);
    if (parsed.handlerId) {
      if (!role) throw new DomainError(409, 'HANDOFF_HANDLER_FIXED', `「${target.name}」的处理人由流程决定，不能在移交时指定`);
      await this.requireRoleHolder(tx, actor.tenantId, issue.projectId, parsed.handlerId, role, 'appoint', manager);
    }
    // Nobody named and nobody in the role: the status's default handler rules may name someone (not when undoing).
    const chosen = parsed.handlerId ?? (role && !issue[`${role}Id`] && via !== 'system' ? await this.defaultHandler(tx, issue, target.id, role) : null);
    const roles = role && chosen ? { [`${role}Id`]: chosen } : {};
    const effectiveNote = parsed.note ?? note;
    if (via === 'webhook' || via === 'system') return { roles, note: effectiveNote, fields: null };
    const given = parsed.fields ?? {};
    const unknown = Object.keys(given).find(label => !target.entryFields.includes(label));
    if (unknown) throw new DomainError(400, 'HANDOFF_FIELD_UNKNOWN', `「${target.name}」没有名为「${unknown}」的必填信息`);
    // The note, fields and handler the status asks for are conditions of the move: `checkTransition` lists what is missing.
    return { roles, note: effectiveNote, fields: target.entryFields.length > 0 ? target.entryFields.map(label => ({ label, value: given[label] ?? '' })) : null };
  }

  /**
   * The first default handler rule of the status whose module, type and label conditions all match the issue and whose
   * person may still hold the role and is taking work; null when none does.
   */
  private async defaultHandler(tx: Executor, issue: IssueRecord, statusId: string, role: AppointedIssueRole): Promise<string | null> {
    const rules = await tx.select().from(projectHandlerRules)
      .where(and(eq(projectHandlerRules.tenantId, issue.tenantId), eq(projectHandlerRules.statusId, statusId)))
      .orderBy(asc(projectHandlerRules.position), asc(projectHandlerRules.createdAt));
    const labels = issue.labels.map(label => label.toLowerCase());
    for (const rule of rules) {
      if ((rule.moduleId && rule.moduleId !== issue.moduleId) || (rule.kind && rule.kind !== issue.kind)
        || (rule.label && !labels.includes(rule.label.toLowerCase()))) continue;
      if ((await this.roleEligibility(tx, issue.tenantId, issue.projectId, rule.personId, role, 'default', false)).ok) return rule.personId;
    }
    return null;
  }

  /**
   * Each collaborator newly added must be an active project member who may write in it; no duty or taking work is
   * needed, as collaborators own nothing. Those already on the item stay even if they no longer qualify.
   */
  private async assertCollaboratorsEligible(tx: Transaction, tenantId: string, projectId: string, collaboratorIds: string[], current: string[]): Promise<void> {
    const added = collaboratorIds.filter(id => !current.includes(id));
    if (added.length === 0) return;
    const rows = await tx.select({ id: people.id }).from(people)
      .innerJoin(memberships, and(eq(memberships.tenantId, people.tenantId), eq(memberships.personId, people.id), eq(memberships.projectId, projectId)))
      .innerJoin(roleGrants, workProjectGrantPredicate(tenantId, memberships.projectId, memberships.personId, true))
      .where(and(eq(people.tenantId, tenantId), eq(people.active, true), inArray(people.id, added)));
    const eligible = new Set(rows.map(row => row.id));
    const refused = added.filter(id => !eligible.has(id));
    if (refused.length === 0) return;
    const names = await tx.select({ id: people.id, name: people.name }).from(people).where(and(eq(people.tenantId, tenantId), inArray(people.id, refused)));
    const nameById = new Map(names.map(row => [row.id, row.name]));
    throw new DomainError(409, 'COLLABORATOR_NOT_ELIGIBLE',
      `${refused.map(id => nameById.get(id) ?? '该人员').join('、')}不能作为协作人：须是本项目在职且可写的成员。`, { refused });
  }

  /** Tells people just added as collaborators, the actor aside, that the work is shared with them. */
  private async notifyNewCollaborators(tx: Transaction, actor: Actor, issue: IssueRecord, before: string[]): Promise<void> {
    const added = issue.collaboratorIds.filter(id => !before.includes(id) && id !== actor.personId);
    if (added.length === 0 || !this.notifications) return;
    await this.enqueueNotification(tx, {
      actor, source: issueNotificationSource(issue.id, issue.rowVersion), eventKey: `issue:${issue.id}:collaborators:${issue.rowVersion}`,
      kind: 'issue_collaborator_added', message: `你被加为 ${issue.key} ${issue.title} 的协作人`, personIds: added,
    });
  }



  /**
   * Tells the new handler the work is theirs, or, when it waits for a claim, the members holding the role's duty. People
   * already told about this move by another notice (`told`) and the actor are left out.
   */
  private async notifyHandoff(
    tx: Transaction, actor: Actor, before: IssueRecord, after: IssueRecord, target: ProjectStatusRecord, note: string | null, told: Array<string | null>,
  ): Promise<void> {
    const skip = new Set([actor.personId, ...told.filter((id): id is string => id !== null)]);
    const suffix = note ? `。附言：${note}` : '';
    if (after.handlerId && after.handlerId !== before.handlerId) {
      if (skip.has(after.handlerId)) return;
      await this.enqueueNotification(tx, {
        actor, source: issueNotificationSource(after.id, after.rowVersion), eventKey: `issue:${after.id}:handoff:${after.rowVersion}`,
        kind: 'issue_handed_off', message: `${after.title} 已移交给你（${target.name}）${suffix}`, personIds: [after.handlerId],
        // The new handler can move the work on from the Feishu card.
        actionByPerson: { [after.handlerId]: 'pass_handoff' },
      });
      return;
    }
    const role = appointedRole(after.handlerRole);
    if (!role || after.handlerId || after.statusId === before.statusId) return;
    const members = await tx.select({ personId: memberships.personId, duties: memberships.duties }).from(memberships)
      .innerJoin(people, and(eq(people.tenantId, memberships.tenantId), eq(people.id, memberships.personId)))
      .innerJoin(roleGrants, currentMembershipGrant(actor.tenantId))
      .where(and(
        eq(memberships.tenantId, actor.tenantId), eq(memberships.projectId, after.projectId), eq(memberships.acceptingWork, true),
        eq(people.active, true),
      ));
    // Those who may take the role; in an open project where nobody does, everyone taking work, so the claim is not lost.
    const holders = members.filter(member => member.duties.includes(role));
    const [project] = holders.length > 0 ? [] : await tx.select({ handlerScope: projects.handlerScope }).from(projects)
      .where(and(eq(projects.tenantId, actor.tenantId), eq(projects.id, after.projectId)));
    const offered = holders.length > 0 ? holders : project?.handlerScope === 'open' ? members : [];
    const personIds = offered.map(member => member.personId).filter(personId => !skip.has(personId));
    if (personIds.length === 0) return;
    await this.enqueueNotification(tx, {
      actor, source: issueNotificationSource(after.id, after.rowVersion), eventKey: `issue:${after.id}:claimable:${after.rowVersion}`,
      kind: 'issue_claimable', message: `${after.title} 进入「${target.name}」，等待${await this.roleLabel(tx, actor.tenantId, after.projectId, role)}认领${suffix}`, personIds,
    });
  }

  private async enqueueNotification(tx: Transaction, input: NotificationEventInput): Promise<void> {
    if (!this.notifications) {
      throw new DomainError(503, 'NOTIFICATION_SERVICE_UNAVAILABLE', '工作模块尚未连接通知投递服务。');
    }
    await this.notifications.enqueueEvent(tx, input);
    // Remembers who heard about the issue in this transaction, so its watch notice leaves them out.
    if (input.source.resource.owner === 'work' && input.source.resource.type === 'issue') {
      const byIssue = this.toldInTransaction.get(tx) ?? new Map<string, Set<string>>();
      this.toldInTransaction.set(tx, byIssue);
      const told = byIssue.get(input.source.resource.id) ?? new Set<string>();
      byIssue.set(input.source.resource.id, told);
      for (const personId of input.personIds) told.add(personId);
    }
    // The same moment as a domain event (`work.assignment_pending`, `work.issue_blocked`, …) for other subscribers.
    await recordDomainEvent(tx, {
      tenantId: input.actor.tenantId, type: `work.${input.kind}`, actorId: input.actor.personId, via: 'system',
      subject: { owner: input.source.resource.owner, type: input.source.resource.type, id: input.source.resource.id },
      payload: { personIds: [...input.personIds], message: input.message, eventKey: input.eventKey, ...input.source.data },
    });
  }

  /** The work as a notification card shows it: key and title, then project, status, priority and handler. */
  private async notificationBrief(tx: Transaction, issue: IssueRecord): Promise<NotificationBrief> {
    const [place] = await tx.select({ project: projects.name, status: projectStatuses.name }).from(projects)
      .innerJoin(projectStatuses, and(eq(projectStatuses.tenantId, projects.tenantId), eq(projectStatuses.id, issue.statusId)))
      .where(and(eq(projects.tenantId, issue.tenantId), eq(projects.id, issue.projectId)));
    const [priority] = await tx.select({ label: projectPrioritySettings.label }).from(projectPrioritySettings).where(and(
      eq(projectPrioritySettings.tenantId, issue.tenantId), eq(projectPrioritySettings.projectId, issue.projectId), eq(projectPrioritySettings.level, issue.priority),
    ));
    const [handler] = issue.handlerId
      ? await tx.select({ name: people.name }).from(people).where(and(eq(people.tenantId, issue.tenantId), eq(people.id, issue.handlerId))) : [];
    const awaitingClaim = !issue.handlerId && appointedRole(issue.handlerRole) !== null;
    return {
      heading: issue.key ? `${issue.key} ${issue.title}` : issue.title,
      title: issue.title,
      facts: [
        { label: '项目', value: place?.project ?? null },
        { label: '状态', value: place?.status ?? null },
        { label: '优先级', value: issue.priority === 'none' ? null : priority?.label ?? issuePriorityLabels[issue.priority] },
        { label: '处理人', value: handler?.name ?? (awaitingClaim ? '待认领' : null) },
      ],
      urgent: issue.priority === 'urgent',
    };
  }

  private async notificationIssue(
    tenantId: string,
    source: NotificationSource,
    tx: Transaction | undefined,
    requireCurrentVersion: boolean,
  ): Promise<IssueRecord> {
    const resource = source?.resource;
    if (
      !resource
      || resource.owner !== 'work'
      || resource.type !== 'issue'
      || resource.contractVersion !== 1
      || !idSchema.safeParse(resource.id).success
      || source.version === null
      || !Number.isInteger(source.version)
      || source.version < 1
      || !source.data
      || typeof source.data !== 'object'
      || Array.isArray(source.data)
      || Object.keys(source.data).length !== 0
    ) {
      throw new DomainError(403, 'NOTIFICATION_SOURCE_FORBIDDEN', '通知来源不是当前可读取的工作项。');
    }
    const db: Executor = tx ?? moduleReadDatabase(this.runtime);
    const query = db.select().from(issues).where(and(
      eq(issues.tenantId, tenantId),
      eq(issues.id, resource.id),
    ));
    const [issue] = tx ? await query.for('share') : await query;
    if (!issue || requireCurrentVersion && issue.rowVersion !== source.version) {
      throw new DomainError(403, 'NOTIFICATION_SOURCE_FORBIDDEN', '通知来源工作项已更新、删除或不再可读取。');
    }
    return issue;
  }

  private async notificationResourceIssue(tenantId: string, resource: ResourceRef, tx: Transaction): Promise<IssueRecord> {
    if (
      resource.owner !== 'work'
      || resource.type !== 'issue'
      || resource.contractVersion !== 1
      || !idSchema.safeParse(resource.id).success
    ) {
      throw new DomainError(403, 'NOTIFICATION_SOURCE_FORBIDDEN', '通知预览只支持当前可读取的工作项。');
    }
    const [issue] = await tx.select().from(issues).where(and(
      eq(issues.tenantId, tenantId),
      eq(issues.id, resource.id),
    )).for('share');
    if (!issue) throw new DomainError(404, 'NOTIFICATION_SOURCE_NOT_FOUND', '通知预览关联的工作项不存在。');
    return issue;
  }

  /**
   * Where new work starts. A manager's starts in backlog unless they choose triage. A member's waits in triage for a
   * manager to arrange it, or in backlog where the work's workflow or the project has no triage stage.
   */
  private async creationStage(
    tx: Transaction, tenantId: string, projectId: string, workflow: IssueWorkflow, chosen: 'triage' | 'backlog' | undefined, manager: boolean,
  ): Promise<'triage' | 'backlog'> {
    const settings = await tx.select().from(projectStageSettings).where(and(
      eq(projectStageSettings.tenantId, tenantId), eq(projectStageSettings.projectId, projectId), inArray(projectStageSettings.stage, ['triage', 'backlog']),
    ));
    const setting = (stage: 'triage' | 'backlog') => settings.find(row => row.stage === stage);
    const label = (stage: 'triage' | 'backlog') => setting(stage)?.label ?? issueStageLabels[stage];
    const triage = (workWorkflowDefinitions[workflow.preset].statuses as readonly IssueStatus[]).includes('triage') && (setting('triage')?.enabled ?? true);
    if (manager) {
      if (chosen === 'triage' && !triage) throw new DomainError(409, 'ISSUE_STAGE_UNAVAILABLE', `该项目的工作项当前不经过「${label('triage')}」`);
      return chosen ?? 'backlog';
    }
    const entry = triage ? 'triage' : 'backlog';
    if (chosen && chosen !== entry) {
      throw new DomainError(403, 'ISSUE_CREATE_STAGE_RESTRICTED', `项目成员新建的工作项先进入「${label(entry)}」，由项目管理员安排后续阶段`);
    }
    return entry;
  }

  private captureIssueWorkflow(project: ProjectRecord, scenarioVersion: number): IssueWorkflow {
    if (project.scenario.version !== scenarioVersion) {
      throw new DomainError(409, 'WORK_SCENARIO_CHANGED', '项目场景配置已变更，请核对新规则后重新提交；原草稿未自动迁移');
    }
    return { preset: project.scenario.preset, contractVersion: 1, scenarioVersion };
  }

  private async requireNoArrangementHistory(tx: Transaction, tenantId: string, issueId: string): Promise<void> {
    const result = await tx.execute<{ retained: boolean }>(sql`select exists(
      select 1 from ${allocations} where ${allocations.tenantId} = ${tenantId} and ${allocations.issueId} = ${issueId}
      union all select 1 from ${issueCommitments} where ${issueCommitments.tenantId} = ${tenantId} and ${issueCommitments.issueId} = ${issueId}
      union all select 1 from ${proposals} where ${proposals.tenantId} = ${tenantId} and ${proposals.content}->>'issueId' = ${issueId}
      union all select 1 from ${issueFeatureHistories} where ${issueFeatureHistories.tenantId} = ${tenantId} and ${issueFeatureHistories.issueId} = ${issueId}
      union all select 1 from ${issueFeatureHistoryLinks} where ${issueFeatureHistoryLinks.tenantId} = ${tenantId}
        and (${issueFeatureHistoryLinks.issueId} = ${issueId} or ${issueFeatureHistoryLinks.featureIssueId} = ${issueId})
    ) as retained`);
    if (result.rows[0]?.retained) {
      throw new DomainError(409, 'WORKFLOW_MIGRATION_BLOCKED', '工作项已有容量、承诺、批准或版本引用历史，必须保留原流程和解释责任');
    }
  }

  /** Locks the issue for a write; frozen work refuses every write but freezing itself (`frozen: 'allow'`). */
  private async lockIssue(tx: Transaction, tenantId: string, issueId: string, options: { frozen?: 'allow' } = {}): Promise<IssueRecord> {
    const [issue] = await tx.select().from(issues).where(and(eq(issues.tenantId, tenantId), eq(issues.id, issueId))).for('update');
    if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
    if (options.frozen !== 'allow') assertIssueNotFrozen(issue);
    return issue;
  }

  private async releaseAllocation(tx: Transaction, tenantId: string, issueId: string): Promise<void> {
    await tx.delete(allocations).where(and(eq(allocations.tenantId, tenantId), eq(allocations.issueId, issueId)));
  }

  private async currentCommitment(tx: Transaction, tenantId: string, issueId: string) {
    const [commitment] = await tx.select().from(issueCommitments).where(and(
      eq(issueCommitments.tenantId, tenantId), eq(issueCommitments.issueId, issueId), eq(issueCommitments.state, 'pending_ack'),
    )).orderBy(desc(issueCommitments.createdAt)).limit(1).for('update');
    return commitment;
  }

  private currentWorkEpoch(tx: Transaction): number {
    const binding = captureModuleInvocationSource(this.runtime, tx, 'work').bindings.get('work');
    if (!binding || !Number.isSafeInteger(binding.epoch) || binding.epoch <= 0) {
      throw new DomainError(409, 'MODULE_EPOCH_CHANGED', '工作模块当前执行版本不可用；请重新核对后再操作');
    }
    return binding.epoch;
  }

  private assertCurrentProposalEpoch(proposal: typeof proposals.$inferSelect, workEpoch: number): void {
    if (proposal.workEpoch !== workEpoch) {
      throw new DomainError(409, 'PROPOSAL_EPOCH_CHANGED', '派工提案属于此前的工作模块版本，不能作为当前安排依据');
    }
  }

  private async currentReadWorkEpoch(tenantId: string): Promise<number | null> {
    const availability = await readModuleAvailability(this.runtime, tenantId);
    return availability.items.find(item => item.id === 'work')?.epoch ?? null;
  }

  private async capacityUsed(
    tx: Transaction,
    tenantId: string,
    personId: string,
    weekStart: string,
    excluded: typeof allocations.$inferSelect | undefined,
  ): Promise<number> {
    const [total] = await tx.select({ hours: sql<number>`coalesce(sum(${allocations.hours}), 0)` }).from(allocations).where(and(
      eq(allocations.tenantId, tenantId), eq(allocations.personId, personId), eq(allocations.weekStart, weekStart),
    ));
    const all = Number(total?.hours ?? 0);
    const excludedHours = excluded && excluded.personId === personId && excluded.weekStart === weekStart ? excluded.hours : 0;
    return all - excludedHours;
  }

  private async directManagerIds(tx: Transaction, tenantId: string, projectId: string): Promise<string[]> {
    const rows = await tx.select({ personId: roleGrants.personId }).from(roleGrants)
      .innerJoin(people, and(eq(people.tenantId, roleGrants.tenantId), eq(people.id, roleGrants.personId)))
      .where(and(
        eq(roleGrants.tenantId, tenantId),
        eq(roleGrants.resourceType, workProjectResourceType),
        eq(roleGrants.resourceId, projectId),
        eq(roleGrants.scopeVersion, workProjectScopeVersion),
        eq(roleGrants.roleKey, workProjectManagerRoleKey),
        eq(people.active, true),
        or(sql`${roleGrants.validUntil} is null`, sql`${roleGrants.validUntil} > now()`),
      ));
    return rows.map(row => row.personId);
  }

  private async assertWritableRun(
    tx: Transaction,
    actor: Actor,
    projectId: string,
    run: { id: string; token: string },
  ): Promise<WritableRun> {
    const execution = requireModuleJob(this.runtime, 'agent-run');
    const payloadRunId = idSchema.safeParse(execution.payload.runId);
    if (
      !payloadRunId.success
      || payloadRunId.data !== run.id
      || execution.token !== run.token
      || execution.tenantId !== actor.tenantId
      || !('personId' in execution.authority)
      || execution.authority.personId !== actor.personId
      || execution.authority.tenantId !== actor.tenantId
    ) {
      throw new DomainError(409, 'RUN_NOT_WRITABLE', '该运行未绑定当前有效作业，不能保存结果');
    }
    const [authorized] = await tx.select({ id: runs.id, jobId: runs.jobId, artifacts: runs.artifacts }).from(runs).where(and(
      eq(runs.tenantId, actor.tenantId),
      eq(runs.id, run.id),
      eq(runs.jobId, execution.id),
      eq(runs.actorId, actor.personId),
      eq(runs.status, 'running'),
      eq(runs.executionToken, execution.token),
      sql`${runs.target} @> ${
        JSON.stringify({ owner: 'work', type: 'project', id: projectId, contractVersion: 1 })
      }::jsonb`,
    )).for('update');
    if (!authorized || !authorized.jobId) throw new DomainError(409, 'RUN_NOT_WRITABLE', '该运行已失效，不能保存提案');
    return { ...authorized, jobId: authorized.jobId };
  }

  private async appendRunArtifact(
    tx: Transaction,
    actor: Actor,
    projectId: string,
    run: { id: string; token: string },
    writableRun: WritableRun,
    artifact: ResourceRef,
  ): Promise<void> {
    for (const existing of writableRun.artifacts) {
      if (existing.owner === artifact.owner
        && existing.type === artifact.type
        && existing.id === artifact.id
        && existing.contractVersion === artifact.contractVersion) return;
    }
    const [updated] = await tx.update(runs).set({
      artifacts: [...writableRun.artifacts, artifact],
      updatedAt: new Date().toISOString(),
    }).where(and(
      eq(runs.tenantId, actor.tenantId),
      eq(runs.id, run.id),
      eq(runs.jobId, writableRun.jobId),
      eq(runs.actorId, actor.personId),
      eq(runs.status, 'running'),
      eq(runs.executionToken, run.token),
      sql`${runs.target} @> ${
        JSON.stringify({ owner: 'work', type: 'project', id: projectId, contractVersion: 1 })
      }::jsonb`,
    )).returning({ id: runs.id });
    if (!updated) throw new DomainError(409, 'RUN_NOT_WRITABLE', '该运行已失效，不能保存提案');
  }

  private async capacityViews(
    tenantId: string,
    weekStart: string,
    personRows: Array<typeof people.$inferSelect>,
  ): Promise<CapacityView[]> {
    if (personRows.length === 0) return [];
    const personIds = personRows.map(person => person.id);
    const [tenant] = await moduleReadDatabase(this.runtime).select({ defaultWeeklyHours: tenants.defaultWeeklyHours })
      .from(tenants).where(eq(tenants.id, tenantId));
    const defaultGrossHours = (person: typeof people.$inferSelect) => person.weeklyHours ?? tenant?.defaultWeeklyHours ?? 40;
    const [windows, allocated] = await Promise.all([
      moduleReadDatabase(this.runtime).select().from(capacityWindows).where(and(
        eq(capacityWindows.tenantId, tenantId),
        eq(capacityWindows.weekStart, weekStart),
        inArray(capacityWindows.personId, personIds),
      )),
      moduleReadDatabase(this.runtime).select({ personId: allocations.personId, hours: sql<number>`coalesce(sum(${allocations.hours}), 0)` })
        .from(allocations).where(and(
          eq(allocations.tenantId, tenantId),
          eq(allocations.weekStart, weekStart),
          inArray(allocations.personId, personIds),
        )).groupBy(allocations.personId),
    ]);
    const windowsByPerson = new Map(windows.map(window => [window.personId, window]));
    const allocationsByPerson = new Map(allocated.map(row => [row.personId, Number(row.hours)]));

    return personRows.map(person => {
      const window = windowsByPerson.get(person.id);
      const allocatedHours = allocationsByPerson.get(person.id) ?? 0;
      if (!window) {
        return {
          person: toPersonView(person), weekStart, grossHours: null, unavailableHours: null, fixedHours: null, bufferHours: null,
          availableHours: null, allocatedHours, remainingHours: null, version: null, updatedAt: null, known: false,
          defaultGrossHours: defaultGrossHours(person),
        };
      }
      const availableHours = this.availableHours(window);
      const known = this.isFreshCapacity(window);
      return {
        person: toPersonView(person), weekStart, grossHours: window.grossHours, unavailableHours: window.unavailableHours,
        fixedHours: window.fixedHours, bufferHours: window.bufferHours, availableHours, allocatedHours,
        remainingHours: known ? availableHours - allocatedHours : null, version: window.rowVersion, updatedAt: window.updatedAt, known,
        defaultGrossHours: defaultGrossHours(person),
      };
    });
  }

  private currentWeekStart(): string {
    const current = new Date(`${this.shanghaiDate(new Date().toISOString())}T00:00:00.000Z`);
    current.setUTCDate(current.getUTCDate() - ((current.getUTCDay() + 6) % 7));
    return current.toISOString().slice(0, 10);
  }

  private async requireActivePerson(actor: Actor, db: Executor): Promise<void> {
    const [person] = await db.select({ id: people.id }).from(people).where(and(
      eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId), eq(people.active, true),
    ));
    if (!person) throw new DomainError(403, 'ACTOR_INACTIVE', '当前身份无效或已停用');
  }


  private async audit(tx: Transaction, actor: Actor, action: string, entityId: string, details: Record<string, unknown>): Promise<void> {
    const [event] = await tx.insert(auditEvents).values({ tenantId: actor.tenantId, actorId: actor.personId, action, entityId, details }).returning({ id: auditEvents.id });
    await recordPlanChange(tx, actor, action, entityId, details, event!.id);
  }
  private async requestManagementScan(actor: Actor, projectId: string, eventKey: string): Promise<void> {
    if (!this.managementScanScheduler) return;
    await this.managementScanScheduler.requestEventScan({ tenantId: actor.tenantId, projectId, eventKey, sourceOwner: 'work' });
  }


  private availableHours(capacity: CapacityRecord): number {
    return capacity.grossHours - capacity.unavailableHours - capacity.fixedHours - capacity.bufferHours;
  }

  /** The hours a person is taken to have in a week with no current capacity record. */
  private async defaultWeeklyHours(tx: Transaction, tenantId: string, person: typeof people.$inferSelect): Promise<number> {
    if (person.weeklyHours !== null) return person.weeklyHours;
    const [tenant] = await tx.select({ defaultWeeklyHours: tenants.defaultWeeklyHours }).from(tenants).where(eq(tenants.id, tenantId));
    return tenant?.defaultWeeklyHours ?? 40;
  }

  private isFreshCapacity(capacity: CapacityRecord): boolean {
    const updatedAt = Date.parse(capacity.updatedAt);
    return Number.isFinite(updatedAt) && Date.now() - updatedAt <= capacityFreshnessMilliseconds;
  }

  private weekAfter(weekStart: string): string {
    const end = new Date(`${weekStart}T00:00:00.000Z`);
    end.setUTCDate(end.getUTCDate() + 7);
    return end.toISOString().slice(0, 10);
  }

  private shanghaiDate(timestamp: string): string {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date(timestamp));
    const year = parts.find(part => part.type === 'year')?.value;
    const month = parts.find(part => part.type === 'month')?.value;
    const day = parts.find(part => part.type === 'day')?.value;
    if (!year || !month || !day) throw new DomainError(400, 'INVALID_DUE_DATE', '承诺日期无效');
    return `${year}-${month}-${day}`;
  }

  private escapeLike(value: string): string {
    return value.replace(/[\\%_]/g, '\\$&');
  }

}
