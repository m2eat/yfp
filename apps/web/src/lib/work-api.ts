import type {
  IssueMoveInput,
  IssueMoveOptions,
  IssueMovePreview,
  IssueMoveResult,
  IssueCopyInput,
  IssueCopyResult,
  IssueFreezeInput,
  IssueNudgeInput,
  IssueNudgeResult,
  IssueNudgeStatusView,
  IssueUnfreezeInput,
  IssueWatchView,
  CodeLinkPreview,
  CodeLinkPreviewInput,
  ClaimIssueInput,
  FlowMetricsView,
  ProjectOverviewView,
  ProjectHandlerRuleInput,
  ProjectHandlerRuleUpdateInput,
  ProjectStatusRuleDeleteInput,
  ProjectStatusRuleInput,
  ProjectStatusRuleReorderInput,
  ProjectStatusRuleUpdateInput,
  ProjectStatusColor,
  ProjectLabelCreateInput,
  ProjectLabelLibraryView,
  ProjectLabelMergeInput,
  ProjectLabelSettingsInput,
  ProjectHandlerScopeInput,
  ProjectHandlerScopeView,
  MemberDutiesAddInput,
  ProjectLabelUpdateInput,
  ProjectLabelVersionInput,
  IssueSeverity,
  ProjectSeverityUpdateInput,
  ProjectKindUpdateInput,
  SendBackIssueInput,
  SetIssueParentInput,
  Duty,
  IssueRole,
  ProjectRoleUpdateInput,
  BlockInput,
  CodeConnectionList,
  CodeConnectionView,
  CodeProjectRepositoryList,
  CodeCheckCandidateList,
  CodeCheckCandidatesInput,
  CodeDecisionEvidenceView,
  CommitmentView,
  CreateCodeConnectionInput,
  DecideCodeReviewInput,
  DependencySetInput,
  DependencySummary,
  IntakeAcceptInput as ContractIntakeAcceptInput,
  IntakeInput as ContractIntakeInput,
  IntakeRejectInput as ContractIntakeRejectInput,
  IntakeView,
  IssueCodeReviewView,
  IssueInput,
  IssueKind,
  IssueStatus,
  IssueView,
  IssueWorkflowMigrationInput,
  IssueUpdateInput as ContractIssueUpdateInput,
  LinkCodePullInput,
  MembershipInput,
  PersonView,
  PersonalWorkBucketsQuery,
  PersonalWorkBucketsView,
  PersonalWorkQuery,
  PersonalWorkQueryView,
  PersonalWorkSummaryQuery,
  PersonalWorkSummaryView,
  PlanBaselineApproveInput,
  PlanBaselineCompareInput,
  PlanBaselineComparison,
  PlanBaselinePreview,
  PlanBaselinePreviewInput,
  PlanBaselineScopeInput,
  PlanBaselineSummary,
  ProjectMemberView,
  ProjectTreeNode as ContractProjectTreeNode,
  ProjectWorkSummariesView,
  ProposalInput,
  ProposalView,
  ReopenInput,
  ResponseInput,
  ReturnInput,
  SimpleIssueAssignmentInput,
  TransitionInput,
  UnlinkCodePullInput,
  UpdateCodeConnectionInput,
  WorkAnalysisInput,
  WorkAnalysisView,
  WorkContextView,
  WorkQueryView,
  WorkScenarioUpdateInput,
  WorkScenarioView,
  WorkSummaryView,
  WorkItemVersionView, MilestoneInput, MilestoneUpdateInput, MilestoneView, ProjectCandidateView, ProjectModuleInput, ProjectModuleUpdateInput, ProjectModuleView,
  BoardPreferencesView, IssuePriority, IssueTransitionsView, PersonalBoardPreferencesInput, ProjectCardFieldsInput, MoveIssueStatusInput, ReorderIssueInput, ProjectPriorityUpdateInput, ProjectStageUpdateInput, ProjectStatusArchiveInput, ProjectStatusCreateInput,
  ProjectStatusReorderInput, ProjectStatusRestoreInput, ProjectStatusUpdateInput, ProjectWorkflowView,
  SavedViewView, IssueBatchInput, IssueBatchResult, ViewPinInput, ViewRunInput, ViewRunResult, ViewSaveInput, ViewSort, ViewUpdateInput, TransitionCheckView, IssueTimelineView, IssueActivityView,
  DeliverableSlotCreateInput, DeliverableSlotUpdateInput, DeliverableSlotReorderInput, DeliverableSlotDeleteInput, IssueDeliverablesView } from "@yfp/contracts";

import { request } from "@/lib/api";

export type WorkStatus = IssueStatus;
export type WorkPriority = NonNullable<IssueInput["priority"]>;
export type WorkScopeMode = "project" | "personal";
export type WorkKind = IssueKind;
export type WorkPerson = Pick<PersonView, "id" | "name" | "jobTitle" | "active">;
export type WorkItem = IssueView;
export type WorkDependencyReference = DependencySummary;
export type WorkItemVersion = WorkItemVersionView;
export type ScheduleProposal = ProposalView;
export type Commitment = CommitmentView;
export type Intake = IntakeView;
export type IntakeInput = ContractIntakeInput;
export type IntakeAcceptInput = ContractIntakeAcceptInput;
export type IntakeRejectInput = ContractIntakeRejectInput;
export type ProjectMemberDuty = ProjectMemberView;
export type MembershipDutyInput = MembershipInput;
export type ProjectTreeNode = ContractProjectTreeNode;
export type WorkSummary = WorkSummaryView;
export type ProjectWorkSummaries = ProjectWorkSummariesView;

export type WorkSchedule = "all" | "scheduled" | "unscheduled";

export type WorkQuery = {
  projectId: string;
  mode: WorkScopeMode;
  includeDescendants: boolean;
  status: WorkStatus[];
  /** Project statuses, for board columns. */
  statusId?: string[];
  assigneeId: string | null;
  assignmentStatus: WorkItem["assignmentStatus"] | null;
  overdue: boolean;
  priority: WorkPriority | null;
  kind: WorkKind | null;
  severity?: IssueSeverity | null;
  label?: string | null;
  labelGroup?: string | null;
  search: string;
  schedule: WorkSchedule;
  sort?: ViewSort;
  handlerId?: string | null;
  creatorId?: string | null;
  moduleId?: string | null;
  milestoneId?: string | null;
  /** Inclusive dates of one of the item's dates; either end may be open. */
  date?: { field: "created" | "updated" | "target" | "committed" | "planned"; from: string | null; to: string | null } | null;
  /** Children right after their parent. */
  nested?: boolean;
  parentId?: string | null;
  hasChildren?: boolean | null;
  windowStart?: string;
  windowEnd?: string;
  page?: number;
  pageSize?: number;
};

export type WorkQueryResult = WorkQueryView;
export type IssueCreateInput = IssueInput;
export type IssueUpdateInput = ContractIssueUpdateInput;
export type IssueTransitionInput = TransitionInput;
export type IssueResponseInput = ResponseInput;
export type IssueBlockInput = BlockInput;
export type IssueDependenciesInput = DependencySetInput;
export type ScheduleChangeInput = ProposalInput;

type WorkSummaryQuery = Omit<WorkQuery, "schedule" | "windowStart" | "windowEnd" | "page" | "pageSize">;

function appendBaseQuery(params: URLSearchParams, query: WorkSummaryQuery) {
  params.set("mode", query.mode);
  params.set("includeDescendants", String(query.includeDescendants));
  if (query.status.length) params.set("status", query.status.join(","));
  if (query.statusId?.length) params.set("statusId", query.statusId.join(","));
  if (query.assigneeId) params.set("assigneeId", query.assigneeId);
  if (query.assignmentStatus) params.set("assignmentStatus", query.assignmentStatus);
  if (query.overdue) params.set("overdue", "true");
  if (query.priority) params.set("priority", query.priority);
  if (query.kind) params.set("kind", query.kind);
  if (query.severity) params.set("severity", query.severity);
  if (query.label) params.set("label", query.label);
  if (query.labelGroup) params.set("labelGroup", query.labelGroup);
  if (query.search.trim()) params.set("search", query.search.trim());
  if (query.parentId) params.set("parentId", query.parentId);
  if (query.handlerId) params.set("handlerId", query.handlerId);
  if (query.creatorId) params.set("creatorId", query.creatorId);
  if (query.moduleId) params.set("moduleId", query.moduleId);
  if (query.milestoneId) params.set("milestoneId", query.milestoneId);
  if (query.date) {
    params.set("dateField", query.date.field);
    if (query.date.from) params.set("dateFrom", query.date.from);
    if (query.date.to) params.set("dateTo", query.date.to);
  }
  if (typeof query.hasChildren === "boolean") params.set("hasChildren", String(query.hasChildren));
}

function workQueryString(query: WorkQuery): string {
  const params = new URLSearchParams();
  appendBaseQuery(params, query);
  if (query.schedule !== "all") params.set("schedule", query.schedule);
  if (query.sort && query.sort !== "created") params.set("sort", query.sort);
  if (query.nested) params.set("nested", "true");
  if (query.schedule === "scheduled" && query.windowStart && query.windowEnd) {
    params.set("windowStart", query.windowStart);
    params.set("windowEnd", query.windowEnd);
  }
  if (query.page) params.set("page", String(query.page));
  if (query.pageSize) params.set("pageSize", String(query.pageSize));
  return params.toString();
}

function summaryQueryString(query: WorkSummaryQuery): string {
  const params = new URLSearchParams();
  appendBaseQuery(params, query);
  return params.toString();
}

function personalWorkQueryString(query: Partial<PersonalWorkQuery> | Partial<PersonalWorkBucketsQuery>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query) as Array<[string, unknown]>) {
    if (value !== undefined && value !== "") params.set(key, Array.isArray(value) ? value.join(",") : String(value));
  }
  return params.toString();
}

function analysisQueryString(input: WorkAnalysisInput): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  return params.toString();
}

function planBaselineScopeQuery(scope: PlanBaselineScopeInput): string {
  const params = new URLSearchParams({
    scope: scope.scope,
    includeDescendants: String(Boolean(scope.includeDescendants)),
    weekStart: scope.weekStart,
  });
  if (scope.projectId) params.set("projectId", scope.projectId);
  if (scope.teamId) params.set("teamId", scope.teamId);
  return params.toString();
}

function planBaselineComparisonQuery(query: PlanBaselineCompareInput): string {
  const params = new URLSearchParams();
  if (query.page !== undefined) params.set("page", String(query.page));
  if (query.pageSize !== undefined) params.set("pageSize", String(query.pageSize));
  if (query.changedOnly !== undefined) params.set("changedOnly", String(query.changedOnly));
  return params.toString();
}

/** Webhook settings and recent deliveries of a code connection. */
export type CodeWebhookView = {
  configured: boolean;
  path: string;
  autoAdvance: boolean;
  instanceWebhookConfigured: boolean;
  deliveries: Array<{ id: string; event: string; action: string | null; pullNumber: number | null; status: string; result: string | null; receivedAt: string }>;
};

export const viewApi = {
  list: (projectId?: string) => request<SavedViewView[]>(`/views${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`),
  get: (viewId: string) => request<SavedViewView>(`/views/${encodeURIComponent(viewId)}`),
  run: (input: ViewRunInput, csrfToken: string) => request<ViewRunResult>("/views/run", { method: "POST", csrfToken, body: input }),
  save: (input: ViewSaveInput, csrfToken: string) => request<SavedViewView>("/views", { method: "POST", csrfToken, body: input }),
  update: (viewId: string, input: ViewUpdateInput, csrfToken: string) => request<SavedViewView>(`/views/${viewId}`, { method: "PUT", csrfToken, body: input }),
  pin: (viewId: string, input: ViewPinInput, csrfToken: string) => request<SavedViewView>(`/views/${viewId}/pin`, { method: "POST", csrfToken, body: input }),
  remove: (viewId: string, version: number, csrfToken: string) => request<{ id: string }>(`/views/${viewId}/delete`, { method: "POST", csrfToken, body: { version } }),
};

export const workApi = {
  context: () => request<WorkContextView>("/work/context"),
  personalWork: (query: Partial<PersonalWorkQuery>) => request<PersonalWorkQueryView>(`/me/work?${personalWorkQueryString(query)}`),
  personalWorkBuckets: (query: Partial<PersonalWorkBucketsQuery>) => request<PersonalWorkBucketsView>(`/me/work/buckets?${personalWorkQueryString(query)}`),
  personalWorkSummary: (query: Partial<PersonalWorkSummaryQuery>) => request<PersonalWorkSummaryView>(`/me/work/summary?${personalWorkQueryString(query)}`),
  analysis: (input: WorkAnalysisInput) => request<WorkAnalysisView>(`/work/analysis?${analysisQueryString(input)}`),
  planBaselines: (scope: PlanBaselineScopeInput) => request<PlanBaselineSummary[]>(`/work/plan-baselines?${planBaselineScopeQuery(scope)}`),
  previewPlanBaseline: (input: PlanBaselinePreviewInput, csrfToken: string) => request<PlanBaselinePreview>("/work/plan-baselines/preview", { method: "POST", csrfToken, body: input }),
  approvePlanBaseline: (input: PlanBaselineApproveInput, csrfToken: string) => request<PlanBaselineSummary>("/work/plan-baselines/approve", { method: "POST", csrfToken, body: input }),
  comparePlanBaseline: (baselineId: string, query: PlanBaselineCompareInput) => request<PlanBaselineComparison>(`/work/plan-baselines/${baselineId}?${planBaselineComparisonQuery(query)}`),
  workItems: (query: WorkQuery) => request<WorkQueryResult>(`/projects/${query.projectId}/issues?${workQueryString(query)}`),
  workSummary: (query: WorkSummaryQuery) => request<WorkSummary>(`/projects/${query.projectId}/issues/summary?${summaryQueryString(query)}`),
  projectWorkSummaries: (projectIds: string[]) => {
    const unique = [...new Set(projectIds)];
    if (unique.length === 0) throw new Error("请至少选择一个项目查询工作统计。");
    if (unique.length > 50) throw new Error("项目工作统计一次最多查询 50 个项目。");
    return request<ProjectWorkSummaries>(`/projects/work-summaries?${new URLSearchParams({ projectIds: unique.join(",") }).toString()}`);
  },
  scenario: (projectId: string) => request<WorkScenarioView>(`/projects/${projectId}/scenario`),
  updateScenario: (projectId: string, input: WorkScenarioUpdateInput, csrfToken: string) => request<WorkScenarioView>(`/projects/${projectId}/scenario`, { method: "PUT", csrfToken, body: input }),
  codeLinkPreviews: (input: CodeLinkPreviewInput, csrfToken: string) =>
    request<CodeLinkPreview[]>("/code-links/previews", { method: "POST", csrfToken, body: input }),
  listCodeConnections: (projectId: string) => request<CodeConnectionList>(`/projects/${projectId}/code-connections`),
  projectCodeRepositories: (projectId: string, instanceId: string, search: string) =>
    request<CodeProjectRepositoryList>(`/projects/${projectId}/code-connections/instances/${instanceId}/repositories?q=${encodeURIComponent(search)}`),
  codeCheckCandidates: (projectId: string, input: CodeCheckCandidatesInput, csrfToken: string) =>
    request<CodeCheckCandidateList>(`/projects/${projectId}/code-connections/check-candidates`, { method: "POST", csrfToken, body: input }),
  createCodeConnection: (projectId: string, input: CreateCodeConnectionInput, csrfToken: string) => request<CodeConnectionView>(`/projects/${projectId}/code-connections`, { method: "POST", csrfToken, body: input }),
  updateCodeConnection: (connectionId: string, input: UpdateCodeConnectionInput, csrfToken: string) => request<CodeConnectionView>(`/code-connections/${connectionId}`, { method: "PUT", csrfToken, body: input }),
  checkCodeConnection: (connectionId: string, version: number, csrfToken: string) => request<CodeConnectionView>(`/code-connections/${connectionId}/check`, { method: "POST", csrfToken, body: { version } }),
  issue: (issueId: string) => request<WorkItem>(`/issues/${issueId}`),
  issueChildren: (issueId: string) => request<WorkItem[]>(`/issues/${issueId}/children`),
  setIssueParent: (issueId: string, input: SetIssueParentInput, csrfToken: string) => request<WorkItem>(`/issues/${issueId}/parent`, { method: "POST", csrfToken, body: input }),
  issueVersions: (issueId: string) => request<WorkItemVersion[]>(`/issues/${issueId}/versions`),
  getCodeReview: (issueId: string) => request<IssueCodeReviewView>(`/issues/${issueId}/code-review`),
  getCodeDecisionEvidence: (issueId: string, decisionId: string) => request<CodeDecisionEvidenceView>(`/issues/${issueId}/code-review/decisions/${decisionId}/evidence`),
  linkCodePull: (issueId: string, input: LinkCodePullInput, csrfToken: string) => request<IssueCodeReviewView>(`/issues/${issueId}/code-review/links`, { method: "POST", csrfToken, body: input }),
  unlinkCodePull: (issueId: string, linkId: string, input: UnlinkCodePullInput, csrfToken: string) => request<IssueCodeReviewView>(`/issues/${issueId}/code-review/links/${linkId}/remove`, { method: "POST", csrfToken, body: input }),
  refreshCodeReview: (issueId: string, version: number, csrfToken: string) => request<IssueCodeReviewView>(`/issues/${issueId}/code-review/refresh`, { method: "POST", csrfToken, body: { version } }),
  decideCodeReview: (issueId: string, input: DecideCodeReviewInput, csrfToken: string) => request<IssueCodeReviewView>(`/issues/${issueId}/code-review/decisions`, { method: "POST", csrfToken, body: input }),
  createIssue: (projectId: string, input: IssueCreateInput, csrfToken: string) => request<WorkItem>(`/projects/${projectId}/issues`, { method: "POST", csrfToken, body: input }),
  updateIssue: (issueId: string, input: IssueUpdateInput, csrfToken: string) => request<WorkItem>(`/issues/${issueId}`, { method: "PUT", csrfToken, body: input }),
  transitionIssue: (issueId: string, input: IssueTransitionInput, csrfToken: string) => request<WorkItem>(`/issues/${issueId}/transition`, { method: "POST", csrfToken, body: input }),
  batchUpdateIssues: (input: IssueBatchInput, csrfToken: string) => request<IssueBatchResult>("/issues/batch", { method: "POST", csrfToken, body: input }),
  issueTransitions: (issueId: string) => request<IssueTransitionsView>(`/issues/${issueId}/transitions`),
  issueTimeline: (issueId: string) => request<IssueTimelineView>(`/issues/${issueId}/timeline`),
  issueDeliverables: (issueId: string) => request<IssueDeliverablesView>(`/issues/${issueId}/deliverables`),
  issueActivity: (issueId: string) => request<IssueActivityView>(`/issues/${issueId}/activity`),
  checkTransition: (issueId: string, target: { status?: string; statusId?: string }) => request<TransitionCheckView>(`/issues/${issueId}/transition-check?${new URLSearchParams(target as Record<string, string>).toString()}`),
  moveIssueStatus: (issueId: string, input: MoveIssueStatusInput, csrfToken: string) => request<WorkItem>(`/issues/${issueId}/move-status`, { method: "POST", csrfToken, body: input }),
  claimIssue: (issueId: string, input: ClaimIssueInput, csrfToken: string) => request<WorkItem>(`/issues/${issueId}/claim`, { method: "POST", csrfToken, body: input }),
  sendBackIssue: (issueId: string, input: SendBackIssueInput, csrfToken: string) => request<WorkItem>(`/issues/${issueId}/send-back`, { method: "POST", csrfToken, body: input }),
  reorderIssue: (issueId: string, input: ReorderIssueInput, csrfToken: string) => request<WorkItem>(`/issues/${issueId}/reorder`, { method: "POST", csrfToken, body: input }),
  respondToIssue: (issueId: string, input: IssueResponseInput, csrfToken: string) => request<WorkItem>(`/issues/${issueId}/respond`, { method: "POST", csrfToken, body: input }),
  assignSimpleIssue: (issueId: string, input: SimpleIssueAssignmentInput, csrfToken: string) => request<WorkItem>(`/issues/${issueId}/simple-assignment`, { method: "POST", csrfToken, body: input }),
  migrateIssueWorkflow: (issueId: string, input: IssueWorkflowMigrationInput, csrfToken: string) => request<WorkItem>(`/issues/${issueId}/workflow`, { method: "POST", csrfToken, body: input }),
  setIssueBlocked: (issueId: string, input: IssueBlockInput, csrfToken: string) => request<WorkItem>(`/issues/${issueId}/block`, { method: "POST", csrfToken, body: input }),
  returnIssue: (issueId: string, input: ReturnInput, csrfToken: string) => request<WorkItem>(`/issues/${issueId}/return`, { method: "POST", csrfToken, body: input }),
  reopenIssue: (issueId: string, input: ReopenInput, csrfToken: string) => request<WorkItem>(`/issues/${issueId}/reopen`, { method: "POST", csrfToken, body: input }),
  freezeIssue: (issueId: string, input: IssueFreezeInput, csrfToken: string) => request<WorkItem>(`/issues/${issueId}/freeze`, { method: "POST", csrfToken, body: input }),
  unfreezeIssue: (issueId: string, input: IssueUnfreezeInput, csrfToken: string) => request<WorkItem>(`/issues/${issueId}/unfreeze`, { method: "POST", csrfToken, body: input }),
  previewIssueMove: (issueId: string, input: IssueMoveOptions, csrfToken: string) => request<IssueMovePreview>(`/issues/${issueId}/move/preview`, { method: "POST", csrfToken, body: input }),
  moveIssue: (issueId: string, input: IssueMoveInput, csrfToken: string) => request<IssueMoveResult & { issue: WorkItem }>(`/issues/${issueId}/move`, { method: "POST", csrfToken, body: input }),
  copyIssue: (issueId: string, input: IssueCopyInput, csrfToken: string) => request<IssueCopyResult & { issue: WorkItem }>(`/issues/${issueId}/copy`, { method: "POST", csrfToken, body: input }),
  issueWatch: (issueId: string) => request<IssueWatchView>(`/issues/${issueId}/watch`),
  setIssueWatch: (issueId: string, watching: boolean, csrfToken: string) => request<IssueWatchView>(`/issues/${issueId}/watch`, { method: "PUT", csrfToken, body: { watching } }),
  setIssueFeishuMute: (issueId: string, muted: boolean, csrfToken: string) => request<IssueWatchView>(`/issues/${issueId}/feishu-mute`, { method: "PUT", csrfToken, body: { muted } }),
  nudgeStatus: (issueId: string) => request<IssueNudgeStatusView>(`/issues/${issueId}/nudge`),
  nudgeHandler: (issueId: string, input: IssueNudgeInput, csrfToken: string) => request<IssueNudgeResult>(`/issues/${issueId}/nudge`, { method: "POST", csrfToken, body: input }),
  issueDependencies: (issueId: string) => request<WorkDependencyReference[]>(`/issues/${issueId}/dependencies`),
  setIssueDependencies: (issueId: string, input: IssueDependenciesInput, csrfToken: string) => request<WorkItem>(`/issues/${issueId}/dependencies`, { method: "PUT", csrfToken, body: input }),
  createScheduleProposal: (projectId: string, input: ScheduleChangeInput, csrfToken: string) => request<ScheduleProposal>(`/projects/${projectId}/proposals`, { method: "POST", csrfToken, body: input }),
  approveSchedule: (proposalId: string, input: Pick<ScheduleProposal, "version" | "contentHash">, csrfToken: string) => request<ScheduleProposal>(`/proposals/${proposalId}/approve`, { method: "POST", csrfToken, body: input }),
  rejectSchedule: (proposalId: string, input: Pick<ScheduleProposal, "version" | "contentHash">, csrfToken: string) => request<ScheduleProposal>(`/proposals/${proposalId}/reject`, { method: "POST", csrfToken, body: input }),
  intakes: (projectId: string) => request<Intake[]>(`/projects/${projectId}/intakes`),
  createIntake: (projectId: string, input: IntakeInput, csrfToken: string) => request<Intake>(`/projects/${projectId}/intakes`, { method: "POST", csrfToken, body: input }),
  acceptIntake: (intakeId: string, input: IntakeAcceptInput, csrfToken: string) => request<WorkItem>(`/intakes/${intakeId}/accept`, { method: "POST", csrfToken, body: input }),
  commitments: (issueId: string) => request<Commitment[]>(`/issues/${issueId}/commitments`),
  rejectIntake: (intakeId: string, input: IntakeRejectInput, csrfToken: string) => request<Intake>(`/intakes/${intakeId}/reject`, { method: "POST", csrfToken, body: input }),
  projectTree: () => request<ProjectTreeNode[]>("/projects/tree"),
  projectMembers: (projectId: string) => request<ProjectMemberDuty[]>(`/projects/${projectId}/members`),
  codeWebhook: (connectionId: string) => request<CodeWebhookView>(`/code-connections/${connectionId}/webhook`),
  rotateCodeWebhookSecret: (connectionId: string, csrfToken: string) =>
    request<{ secret: string; view: CodeWebhookView }>(`/code-connections/${connectionId}/webhook/secret`, { method: "POST", csrfToken }),
  setCodeWebhookAutoAdvance: (connectionId: string, autoAdvance: boolean, csrfToken: string) =>
    request<CodeWebhookView>(`/code-connections/${connectionId}/webhook`, { method: "PUT", csrfToken, body: { autoAdvance } }),
  candidates: (projectId: string, issueId: string, duty: Duty = "executor") =>
    request<ProjectCandidateView[]>(`/projects/${projectId}/candidates?issueId=${encodeURIComponent(issueId)}&duty=${duty}`),
  labels: (projectId: string) => request<Array<{ label: string; count: number; color: ProjectStatusColor; description: string }>>(`/projects/${projectId}/labels`),
  projectOverview: (projectId: string, scope?: "project" | "tree") => request<ProjectOverviewView>(`/projects/${projectId}/overview${scope ? `?scope=${scope}` : ""}`),
  flowMetrics: (projectId: string, weeks: number) => request<FlowMetricsView>(`/projects/${projectId}/flow?weeks=${weeks}`),
  labelLibrary: (projectId: string) => request<ProjectLabelLibraryView>(`/projects/${projectId}/label-library`),
  createLabel: (projectId: string, input: ProjectLabelCreateInput, csrfToken: string) =>
    request<ProjectLabelLibraryView>(`/projects/${projectId}/label-library`, { method: "POST", csrfToken, body: input }),
  updateLabel: (projectId: string, labelId: string, input: ProjectLabelUpdateInput, csrfToken: string) =>
    request<ProjectLabelLibraryView>(`/projects/${projectId}/label-library/${labelId}`, { method: "PUT", csrfToken, body: input }),
  archiveLabel: (projectId: string, labelId: string, input: ProjectLabelVersionInput, csrfToken: string) =>
    request<ProjectLabelLibraryView>(`/projects/${projectId}/label-library/${labelId}/archive`, { method: "POST", csrfToken, body: input }),
  restoreLabel: (projectId: string, labelId: string, input: ProjectLabelVersionInput, csrfToken: string) =>
    request<ProjectLabelLibraryView>(`/projects/${projectId}/label-library/${labelId}/restore`, { method: "POST", csrfToken, body: input }),
  mergeLabel: (projectId: string, labelId: string, input: ProjectLabelMergeInput, csrfToken: string) =>
    request<ProjectLabelLibraryView>(`/projects/${projectId}/label-library/${labelId}/merge`, { method: "POST", csrfToken, body: input }),
  updateLabelSettings: (projectId: string, input: ProjectLabelSettingsInput, csrfToken: string) =>
    request<ProjectLabelLibraryView>(`/projects/${projectId}/label-library/settings`, { method: "PUT", csrfToken, body: input }),
  handlerScope: (projectId: string) => request<ProjectHandlerScopeView>(`/projects/${projectId}/handler-scope`),
  updateHandlerScope: (projectId: string, input: ProjectHandlerScopeInput, csrfToken: string) =>
    request<ProjectHandlerScopeView>(`/projects/${projectId}/handler-scope`, { method: "PUT", csrfToken, body: input }),
  addMemberDuties: (projectId: string, input: MemberDutiesAddInput, csrfToken: string) =>
    request<Duty[]>(`/projects/${projectId}/member-duties`, { method: "POST", csrfToken, body: input }),
  milestones: (projectId: string) => request<MilestoneView[]>(`/projects/${projectId}/milestones`),
  createMilestone: (projectId: string, input: MilestoneInput, csrfToken: string) =>
    request<MilestoneView>(`/projects/${projectId}/milestones`, { method: "POST", csrfToken, body: input }),
  updateMilestone: (projectId: string, milestoneId: string, input: MilestoneUpdateInput, csrfToken: string) =>
    request<MilestoneView>(`/projects/${projectId}/milestones/${milestoneId}`, { method: "PUT", csrfToken, body: input }),
  modules: (projectId: string) => request<ProjectModuleView[]>(`/projects/${projectId}/modules`),
  workflow: (projectId: string) => request<ProjectWorkflowView>(`/projects/${projectId}/workflow`),
  boardPreferences: (projectId: string) => request<BoardPreferencesView>(`/projects/${projectId}/board-preferences`),
  updateProjectCardFields: (projectId: string, input: ProjectCardFieldsInput, csrfToken: string) =>
    request<BoardPreferencesView>(`/projects/${projectId}/board-preferences/project`, { method: "PUT", csrfToken, body: input }),
  updateBoardPreferences: (projectId: string, input: PersonalBoardPreferencesInput, csrfToken: string) =>
    request<BoardPreferencesView>(`/projects/${projectId}/board-preferences/me`, { method: "PUT", csrfToken, body: input }),
  updateStage: (projectId: string, stage: IssueStatus, input: ProjectStageUpdateInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/stages/${stage}`, { method: "PUT", csrfToken, body: input }),
  createHandlerRule: (projectId: string, input: ProjectHandlerRuleInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/handler-rules`, { method: "POST", csrfToken, body: input }),
  updateHandlerRule: (projectId: string, ruleId: string, input: ProjectHandlerRuleUpdateInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/handler-rules/${ruleId}`, { method: "PUT", csrfToken, body: input }),
  deleteHandlerRule: (projectId: string, ruleId: string, input: ProjectStatusRuleDeleteInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/handler-rules/${ruleId}/delete`, { method: "POST", csrfToken, body: input }),
  createStatusRule: (projectId: string, input: ProjectStatusRuleInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/status-rules`, { method: "POST", csrfToken, body: input }),
  updateStatusRule: (projectId: string, ruleId: string, input: ProjectStatusRuleUpdateInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/status-rules/${ruleId}`, { method: "PUT", csrfToken, body: input }),
  deleteStatusRule: (projectId: string, ruleId: string, input: ProjectStatusRuleDeleteInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/status-rules/${ruleId}/delete`, { method: "POST", csrfToken, body: input }),
  reorderStatusRules: (projectId: string, input: ProjectStatusRuleReorderInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/status-rules/reorder`, { method: "POST", csrfToken, body: input }),
  createDeliverableSlot: (projectId: string, input: DeliverableSlotCreateInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/deliverable-slots`, { method: "POST", csrfToken, body: input }),
  updateDeliverableSlot: (projectId: string, slotId: string, input: DeliverableSlotUpdateInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/deliverable-slots/${slotId}`, { method: "PUT", csrfToken, body: input }),
  reorderDeliverableSlots: (projectId: string, input: DeliverableSlotReorderInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/deliverable-slots/reorder`, { method: "POST", csrfToken, body: input }),
  deleteDeliverableSlot: (projectId: string, slotId: string, input: DeliverableSlotDeleteInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/deliverable-slots/${slotId}/delete`, { method: "POST", csrfToken, body: input }),
  updateSeverityLevel: (projectId: string, level: IssueSeverity, input: ProjectSeverityUpdateInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/severities/${level}`, { method: "PUT", csrfToken, body: input }),
  updateKind: (projectId: string, kind: IssueKind, input: ProjectKindUpdateInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/kinds/${kind}`, { method: "PUT", csrfToken, body: input }),
  updateRole: (projectId: string, role: IssueRole, input: ProjectRoleUpdateInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/roles/${role}`, { method: "PUT", csrfToken, body: input }),
  updatePriorityLevel: (projectId: string, level: IssuePriority, input: ProjectPriorityUpdateInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/priorities/${level}`, { method: "PUT", csrfToken, body: input }),
  createStatus: (projectId: string, input: ProjectStatusCreateInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/statuses`, { method: "POST", csrfToken, body: input }),
  updateStatus: (projectId: string, statusId: string, input: ProjectStatusUpdateInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/statuses/${statusId}`, { method: "PUT", csrfToken, body: input }),
  reorderStatuses: (projectId: string, input: ProjectStatusReorderInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/statuses/reorder`, { method: "POST", csrfToken, body: input }),
  archiveStatus: (projectId: string, statusId: string, input: ProjectStatusArchiveInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/statuses/${statusId}/archive`, { method: "POST", csrfToken, body: input }),
  restoreStatus: (projectId: string, statusId: string, input: ProjectStatusRestoreInput, csrfToken: string) =>
    request<ProjectWorkflowView>(`/projects/${projectId}/workflow/statuses/${statusId}/restore`, { method: "POST", csrfToken, body: input }),
  createModule: (projectId: string, input: ProjectModuleInput, csrfToken: string) =>
    request<ProjectModuleView>(`/projects/${projectId}/modules`, { method: "POST", csrfToken, body: input }),
  updateModule: (projectId: string, moduleId: string, input: ProjectModuleUpdateInput, csrfToken: string) =>
    request<ProjectModuleView>(`/projects/${projectId}/modules/${moduleId}`, { method: "PUT", csrfToken, body: input }),
  setProjectMemberDuty: (projectId: string, input: MembershipDutyInput, csrfToken: string) => request<ProjectMemberDuty>(`/projects/${projectId}/members`, { method: "PUT", csrfToken, body: input }),
};

/**
 * 我的工作's time buckets as one shared query, so the home page's “已延期” and 我的工作's own count read the very same
 * numbers (the counts cover all open work; `limit` only caps the listed items).
 */
export function personalWorkBucketsQuery(projectId: string | undefined, search: string) {
  return {
    queryKey: ["personal-work", "buckets", projectId ?? null, search] as const,
    queryFn: () => workApi.personalWorkBuckets({ projectId, search: search || undefined, limit: 500 }),
  };
}
