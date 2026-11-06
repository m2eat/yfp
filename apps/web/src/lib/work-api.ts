import type {
  BlockInput,
  CodeConnectionList,
  CodeConnectionView,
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
  WorkItemVersionView,
} from "@yfp/contracts";

import { request } from "@/lib/api";
import { workEpochHeader } from "@/lib/work-epoch";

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
  assigneeId: string | null;
  assignmentStatus: WorkItem["assignmentStatus"] | null;
  overdue: boolean;
  priority: WorkPriority | null;
  kind: WorkKind | null;
  search: string;
  schedule: WorkSchedule;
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
  if (query.assigneeId) params.set("assigneeId", query.assigneeId);
  if (query.assignmentStatus) params.set("assignmentStatus", query.assignmentStatus);
  if (query.overdue) params.set("overdue", "true");
  if (query.priority) params.set("priority", query.priority);
  if (query.kind) params.set("kind", query.kind);
  if (query.search.trim()) params.set("search", query.search.trim());
}

function workQueryString(query: WorkQuery): string {
  const params = new URLSearchParams();
  appendBaseQuery(params, query);
  if (query.schedule !== "all") params.set("schedule", query.schedule);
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

function personalWorkQueryString(query: Partial<PersonalWorkQuery>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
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

export const workApi = {
  context: () => request<WorkContextView>("/work/context"),
  personalWork: (query: Partial<PersonalWorkQuery>) => request<PersonalWorkQueryView>(`/me/work?${personalWorkQueryString(query)}`),
  personalWorkSummary: (query: Partial<PersonalWorkSummaryQuery>) => request<PersonalWorkSummaryView>(`/me/work/summary?${personalWorkQueryString(query)}`),
  analysis: (input: WorkAnalysisInput) => request<WorkAnalysisView>(`/work/analysis?${analysisQueryString(input)}`),
  planBaselines: (scope: PlanBaselineScopeInput) => request<PlanBaselineSummary[]>(`/work/plan-baselines?${planBaselineScopeQuery(scope)}`),
  previewPlanBaseline: (input: PlanBaselinePreviewInput, csrfToken: string) => request<PlanBaselinePreview>("/work/plan-baselines/preview", { method: "POST", csrfToken, body: input }),
  approvePlanBaseline: (input: PlanBaselineApproveInput, csrfToken: string, workEpoch: number) => request<PlanBaselineSummary>("/work/plan-baselines/approve", { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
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
  updateScenario: (projectId: string, input: WorkScenarioUpdateInput, csrfToken: string, workEpoch: number) => request<WorkScenarioView>(`/projects/${projectId}/scenario`, { method: "PUT", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  listCodeConnections: (projectId: string) => request<CodeConnectionList>(`/projects/${projectId}/code-connections`),
  createCodeConnection: (projectId: string, input: CreateCodeConnectionInput, csrfToken: string, workEpoch: number) => request<CodeConnectionView>(`/projects/${projectId}/code-connections`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  updateCodeConnection: (connectionId: string, input: UpdateCodeConnectionInput, csrfToken: string, workEpoch: number) => request<CodeConnectionView>(`/code-connections/${connectionId}`, { method: "PUT", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  checkCodeConnection: (connectionId: string, version: number, csrfToken: string, workEpoch: number) => request<CodeConnectionView>(`/code-connections/${connectionId}/check`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: { version } }),
  issue: (issueId: string) => request<WorkItem>(`/issues/${issueId}`),
  issueVersions: (issueId: string) => request<WorkItemVersion[]>(`/issues/${issueId}/versions`),
  getCodeReview: (issueId: string) => request<IssueCodeReviewView>(`/issues/${issueId}/code-review`),
  getCodeDecisionEvidence: (issueId: string, decisionId: string) => request<CodeDecisionEvidenceView>(`/issues/${issueId}/code-review/decisions/${decisionId}/evidence`),
  linkCodePull: (issueId: string, input: LinkCodePullInput, csrfToken: string, workEpoch: number) => request<IssueCodeReviewView>(`/issues/${issueId}/code-review/links`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  unlinkCodePull: (issueId: string, linkId: string, input: UnlinkCodePullInput, csrfToken: string, workEpoch: number) => request<IssueCodeReviewView>(`/issues/${issueId}/code-review/links/${linkId}/remove`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  refreshCodeReview: (issueId: string, version: number, csrfToken: string, workEpoch: number) => request<IssueCodeReviewView>(`/issues/${issueId}/code-review/refresh`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: { version } }),
  decideCodeReview: (issueId: string, input: DecideCodeReviewInput, csrfToken: string, workEpoch: number) => request<IssueCodeReviewView>(`/issues/${issueId}/code-review/decisions`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  createIssue: (projectId: string, input: IssueCreateInput, csrfToken: string, workEpoch: number) => request<WorkItem>(`/projects/${projectId}/issues`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  updateIssue: (issueId: string, input: IssueUpdateInput, csrfToken: string, workEpoch: number) => request<WorkItem>(`/issues/${issueId}`, { method: "PUT", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  transitionIssue: (issueId: string, input: IssueTransitionInput, csrfToken: string, workEpoch: number) => request<WorkItem>(`/issues/${issueId}/transition`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  respondToIssue: (issueId: string, input: IssueResponseInput, csrfToken: string, workEpoch: number) => request<WorkItem>(`/issues/${issueId}/respond`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  assignSimpleIssue: (issueId: string, input: SimpleIssueAssignmentInput, csrfToken: string, workEpoch: number) => request<WorkItem>(`/issues/${issueId}/simple-assignment`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  migrateIssueWorkflow: (issueId: string, input: IssueWorkflowMigrationInput, csrfToken: string, workEpoch: number) => request<WorkItem>(`/issues/${issueId}/workflow`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  setIssueBlocked: (issueId: string, input: IssueBlockInput, csrfToken: string, workEpoch: number) => request<WorkItem>(`/issues/${issueId}/block`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  returnIssue: (issueId: string, input: ReturnInput, csrfToken: string, workEpoch: number) => request<WorkItem>(`/issues/${issueId}/return`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  reopenIssue: (issueId: string, input: ReopenInput, csrfToken: string, workEpoch: number) => request<WorkItem>(`/issues/${issueId}/reopen`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  issueDependencies: (issueId: string) => request<WorkDependencyReference[]>(`/issues/${issueId}/dependencies`),
  setIssueDependencies: (issueId: string, input: IssueDependenciesInput, csrfToken: string, workEpoch: number) => request<WorkItem>(`/issues/${issueId}/dependencies`, { method: "PUT", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  createScheduleProposal: (projectId: string, input: ScheduleChangeInput, csrfToken: string, workEpoch: number) => request<ScheduleProposal>(`/projects/${projectId}/proposals`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  approveSchedule: (proposalId: string, input: Pick<ScheduleProposal, "version" | "contentHash">, csrfToken: string, workEpoch: number) => request<ScheduleProposal>(`/proposals/${proposalId}/approve`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  rejectSchedule: (proposalId: string, input: Pick<ScheduleProposal, "version" | "contentHash">, csrfToken: string, workEpoch: number) => request<ScheduleProposal>(`/proposals/${proposalId}/reject`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  intakes: (projectId: string) => request<Intake[]>(`/projects/${projectId}/intakes`),
  createIntake: (projectId: string, input: IntakeInput, csrfToken: string, workEpoch: number) => request<Intake>(`/projects/${projectId}/intakes`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  acceptIntake: (intakeId: string, input: IntakeAcceptInput, csrfToken: string, workEpoch: number) => request<WorkItem>(`/intakes/${intakeId}/accept`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  commitments: (issueId: string) => request<Commitment[]>(`/issues/${issueId}/commitments`),
  rejectIntake: (intakeId: string, input: IntakeRejectInput, csrfToken: string, workEpoch: number) => request<Intake>(`/intakes/${intakeId}/reject`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  projectTree: () => request<ProjectTreeNode[]>("/projects/tree"),
  projectMembers: (projectId: string) => request<ProjectMemberDuty[]>(`/projects/${projectId}/members`),
  setProjectMemberDuty: (projectId: string, input: MembershipDutyInput, csrfToken: string, workEpoch: number) => request<ProjectMemberDuty>(`/projects/${projectId}/members`, { method: "PUT", csrfToken, headers: workEpochHeader(workEpoch), body: input }),
};
