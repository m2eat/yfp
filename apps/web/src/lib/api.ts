import type {
  IssueKind,
  IssuePriority,
  CodeInstanceRepositoryList,
  CodePlatformInstanceView,
  CodeRepositoryAssignmentInput,
  CodeRepositoryAssignmentView,
  CodePlatformSettingsView,
  CodeWebhookDeliveryView,
  CreateCodePlatformInstanceInput,
  UpdateCodePlatformInstanceInput,
  AdminPersonUpdateInput,
  AdminPersonView,
  ApiError,
  AuthorizationCommand,
  AuthorizationCommandResult,
  AuthorizationOverview,
  ApproveInput,
  CapacityInput,
  CapacityView,
  DirectoryPage,
  MembershipInput,
  NotificationPageView,
  NotificationView,
  PersonInput,
  PersonView,
  ProfileSettingsView,
  ProfileUpdateInput,
  ProjectCreateInput,
  ProjectMemberView,
  ProjectRecordView,
  ProjectUpdateInput,
  ProposalInput,
  ProposalView,
  SessionView,
  TeamInput,
  TeamUpdateInput,
  TeamView,
  WorkbenchView,
  AccessRoleCreateInput,
  AccessRoleHolderView,
  AccessRoleUpdateInput,
  AccessRoleView,
  AgentCustomCommandInput,
  AgentCustomCommandView,
  AutomationInput,
  AutomationView,
  AdminAutomationView, AdminManagementPolicyView,
  AutomationAdminAction,
  AutomationRunPage,
  AutomationDryRunView,
  ScheduledJobSettingsInput,
  ScheduledJobView,
  AgentOrganizationSettings,
  AgentPolicyInput,
  AgentPolicyView,
  AgentUsageRowView,
  EffectiveAgentPolicyView,
  CodeAccountInput,
  CodeAccountView,
  DepartmentView,
  GradeInput,
  GradeUpdateInput,
  GradeView,
  PositionInput,
  PositionUpdateInput,
  NotificationPreferencesInput,
  NotificationPreferencesView,
  PersonProfileView,
  PositionView,
  WorkCalendarInput,
  WorkCalendarView,
  SiteSettingsInput,
  SiteView,
} from "@yfp/contracts";

const API_BASE = (import.meta.env.VITE_API_BASE ?? "/api/v1").replace(/\/$/, "");

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  /** Structured facts about the refusal, such as `blockers` of a refused transition. */
  readonly details: Record<string, unknown> | undefined;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type RequestOptions = Omit<RequestInit, "body"> & {
  body?: unknown;
  csrfToken?: string;
};

export function endpoint(path: string) {
  return `${API_BASE}${path}`;
}

async function parseError(response: Response): Promise<ApiClientError> {
  const fallback = `请求失败（HTTP ${response.status}）`;

  try {
    const payload = (await response.json()) as ApiError;
    return new ApiClientError(
      response.status,
      payload.error?.code ?? "HTTP_ERROR",
      payload.error?.message ?? fallback,
      payload.error?.details,
    );
  } catch {
    return new ApiClientError(response.status, "HTTP_ERROR", fallback);
  }
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set("Accept", "application/json");

  if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  if (options.csrfToken) {
    headers.set("x-csrf-token", options.csrfToken);
  }

  const response = await fetch(endpoint(path), {
    ...options,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    credentials: "include",
  });

  if (!response.ok) {
    const error = await parseError(response);
    if (response.status === 401 && path !== "/session") {
      window.dispatchEvent(new Event("yfp:session-expired"));
      window.location.replace("/");
    } else if (path !== "/session" && (response.status === 403 || error.code === "PROJECT_ARCHIVED")) {
      window.dispatchEvent(new Event("yfp:authorization-changed"));
    }
    throw error;
  }
  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

function write<T>(
  method: "POST" | "PUT",
  path: string,
  csrfToken: string,
  body?: unknown,
): Promise<T> {
  return request<T>(path, { method, csrfToken, body });
}

function workWrite<T>(
  method: "POST" | "PUT" | "DELETE",
  path: string,
  csrfToken: string,
  body?: unknown,
): Promise<T> {
  return request<T>(path, { method, csrfToken, body });
}

export type OutboundWebhookView = {
  id: string; name: string; url: string; eventTypes: string[]; enabled: boolean;
  recent: Array<{ eventId: number; eventType: string; status: string; httpStatus: number | null; error: string | null; attemptedAt: string }>;
};
type OutboundWebhookInput = { name: string; url: string; eventTypes: string[]; enabled: boolean };

/** Optional query parameters as a `?…` string, skipping empty ones. */
function searchOf(query: Record<string, string | number | boolean | undefined | null>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== "" && value !== false) params.set(key, String(value));
  const text = params.toString();
  return text ? `?${text}` : "";
}
export type PageCursor = { beforeAt: string; beforeId: string };
export type NotificationPageRequest = Partial<PageCursor> & { limit?: number; unread?: boolean; q?: string };
export type ProposalPageRequest = Partial<PageCursor> & { limit?: number; status?: ProposalView["status"]; q?: string; ids?: string };
export type ProposalPageView = { items: ProposalView[]; nextCursor: PageCursor | null; counts: Record<ProposalView["status"] | "all", number> };

export type AuditEntryView = {
  id: string; at: string; actorId: string; actorName: string; source: "audit" | "command"; action: string; summary: string;
  via: "ui" | "agent" | "automation" | "mcp" | null; client: string | null; runId: string | null; entityId: string | null; details: Record<string, unknown>;
};

export type IssueImportResult = {
  rows: Array<{
    line: number; title: string; kind: IssueKind; priority: IssuePriority; labels: string[];
    estimateHours: number | null; targetDate: string | null; moduleName: string | null; milestoneName: string | null; parentKey: string | null; errors: string[];
  }>;
  valid: number; invalid: number; created: number; ignoredColumns: string[];
};

export const api = {
  session: () => request<SessionView>("/session"),

  /** Signs in with Feishu; `returnTo` is a path on this site to come back to, such as an external Agent's consent page. */
  async beginFeishuLogin(returnTo?: string): Promise<never> {
    const start = returnTo && returnTo !== "/" ? `/auth/feishu/start?${new URLSearchParams({ returnTo })}` : "/auth/feishu/start";
    const response = await fetch(endpoint(start), {
      credentials: "include",
      redirect: "manual",
    });
    if (response.status >= 400) {
      throw await parseError(response);
    }

    const location = response.headers.get("location") ?? endpoint("/auth/feishu/start");
    window.location.assign(location);
    return new Promise<never>(() => undefined);
  },

  projects: () => request<ProjectRecordView[]>("/projects"),
  createProject: (csrfToken: string, input: ProjectCreateInput) =>
    workWrite<ProjectRecordView>("POST", "/projects", csrfToken, input),
  project: (projectId: string) => request<ProjectRecordView>(`/projects/${projectId}`),
  workbench: (
    projectId: string,
    focus: "all" | "pending" | "conflict" | "review" | "overdue" = "all",
  ) => request<WorkbenchView>(`/projects/${projectId}/workbench?focus=${focus}`),
  updateProject: (projectId: string, csrfToken: string, input: ProjectUpdateInput) =>
    workWrite<ProjectRecordView>("PUT", `/projects/${projectId}`, csrfToken, input),
  projectMembers: (projectId: string) =>
    request<ProjectMemberView[]>(`/projects/${projectId}/members`),
  setProjectMember: (projectId: string, csrfToken: string, input: MembershipInput) =>
    workWrite<ProjectMemberView>("PUT", `/projects/${projectId}/members`, csrfToken, input),
  removeProjectMember: (projectId: string, personId: string, csrfToken: string, version: number) =>
    workWrite<void>("DELETE", `/projects/${projectId}/members/${personId}`, csrfToken, { version }),

  teams: () => request<TeamView[]>("/teams"),
  createTeam: (csrfToken: string, input: TeamInput) =>
    workWrite<TeamView>("POST", "/teams", csrfToken, input),
  updateTeam: (teamId: string, csrfToken: string, input: TeamUpdateInput) =>
    workWrite<TeamView>("PUT", `/teams/${teamId}`, csrfToken, input),

  importIssues: (projectId: string, csrfToken: string, input: { csv: string; dryRun: boolean }) =>
    write<IssueImportResult>("POST", `/projects/${encodeURIComponent(projectId)}/import/issues`, csrfToken, input),
  customCommands: () => request<AgentCustomCommandView[]>("/agent/commands/custom"),
  createCustomCommand: (csrfToken: string, input: AgentCustomCommandInput) => write<AgentCustomCommandView>("POST", "/agent/commands/custom", csrfToken, input),
  updateCustomCommand: (id: string, csrfToken: string, input: AgentCustomCommandInput) =>
    write<AgentCustomCommandView>("PUT", `/agent/commands/custom/${id}`, csrfToken, input),
  removeCustomCommand: (id: string, csrfToken: string) => request<void>(`/agent/commands/custom/${id}`, { method: "DELETE", csrfToken }),
  audit: (query: Record<string, string | number>) =>
    request<AuditEntryView[]>(`/admin/audit?${new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)])).toString()}`),
  automations: () => request<AutomationView[]>("/automations"),
  automationWebhookOptions: () => request<Array<{ id: string; name: string }>>("/automations/webhook-options"),
  createAutomation: (csrfToken: string, input: AutomationInput) => write<AutomationView>("POST", "/automations", csrfToken, input),
  updateAutomation: (id: string, csrfToken: string, input: { version: number; automation: AutomationInput }) =>
    write<AutomationView>("PUT", `/automations/${id}`, csrfToken, input),
  removeAutomation: (id: string, csrfToken: string) => request<void>(`/automations/${id}`, { method: "DELETE", csrfToken }),
  runAutomation: (id: string, csrfToken: string) => write<AutomationView>("POST", `/automations/${id}/run`, csrfToken),
  /** What a rule (saved, or a draft when `id` is null or `automation` is given) would do to one work item; changes nothing. */
  dryRunAutomation: (id: string | null, csrfToken: string, input: { issueId: string | null; automation?: AutomationInput }) =>
    write<AutomationDryRunView>("POST", id ? `/automations/${id}/dry-run` : "/automations/dry-run", csrfToken, input),
  automationRuns: (id: string, query: { status?: string; cursor?: string }) => {
    const params = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => Boolean(entry[1])));
    return request<AutomationRunPage>(`/automations/${id}/runs${params.size > 0 ? `?${params}` : ""}`);
  },
  adminAutomations: () => request<AdminAutomationView[]>("/admin/automations"),
  adminManagementPolicies: () => request<AdminManagementPolicyView[]>("/admin/management-policies"),
  stopManagementPolicy: (id: string, csrfToken: string, reason: string) =>
    write<AdminManagementPolicyView>("POST", `/admin/management-policies/${id}/stop`, csrfToken, { reason }),
  actOnAutomation: (id: string, csrfToken: string, action: AutomationAdminAction) =>
    write<AdminAutomationView>("POST", `/admin/automations/${id}/actions`, csrfToken, action),
  removeAnyAutomation: (id: string, csrfToken: string) => request<void>(`/admin/automations/${id}`, { method: "DELETE", csrfToken }),
  scheduledJobs: () => request<ScheduledJobView[]>("/admin/scheduled-jobs"),
  updateScheduledJobSettings: (key: string, csrfToken: string, input: ScheduledJobSettingsInput) =>
    write<ScheduledJobView>("PUT", `/admin/scheduled-jobs/${key}/settings`, csrfToken, input),
  outboundWebhooks: () => request<OutboundWebhookView[]>("/admin/outbound-webhooks"),
  createOutboundWebhook: (csrfToken: string, input: OutboundWebhookInput) =>
    write<{ secret: string; webhook: OutboundWebhookView }>("POST", "/admin/outbound-webhooks", csrfToken, input),
  updateOutboundWebhook: (id: string, csrfToken: string, input: OutboundWebhookInput) =>
    write<OutboundWebhookView>("PUT", `/admin/outbound-webhooks/${id}`, csrfToken, input),
  removeOutboundWebhook: (id: string, csrfToken: string) => request<void>(`/admin/outbound-webhooks/${id}`, { method: "DELETE", csrfToken }),
  codePlatforms: () => request<CodePlatformSettingsView>("/admin/code-platforms"),
  createCodePlatformInstance: (csrfToken: string, input: CreateCodePlatformInstanceInput) =>
    write<CodePlatformInstanceView>("POST", "/admin/code-platforms", csrfToken, input),
  updateCodePlatformInstance: (id: string, csrfToken: string, input: UpdateCodePlatformInstanceInput) =>
    write<CodePlatformInstanceView>("PUT", `/admin/code-platforms/${id}`, csrfToken, input),
  checkCodePlatformInstance: (id: string, csrfToken: string) => write<CodePlatformInstanceView>("POST", `/admin/code-platforms/${id}/check`, csrfToken),
  rotateCodePlatformWebhookSecret: (id: string, csrfToken: string) =>
    write<{ secret: string; instance: CodePlatformInstanceView }>("POST", `/admin/code-platforms/${id}/webhook-secret`, csrfToken),
  codePlatformRepositories: (id: string, search: string) =>
    request<CodeInstanceRepositoryList>(`/admin/code-platforms/${id}/repositories?q=${encodeURIComponent(search)}`),
  setCodeRepositoryAssignments: (id: string, csrfToken: string, input: CodeRepositoryAssignmentInput) =>
    write<CodeRepositoryAssignmentView[]>("PUT", `/admin/code-platforms/${id}/assignments`, csrfToken, input),
  codePlatformDeliveries: (id: string) => request<CodeWebhookDeliveryView[]>(`/admin/code-platforms/${id}/deliveries`),
  agentOrganization: () => request<AgentOrganizationSettings>("/admin/agent-organization"),
  setAgentOrganization: (csrfToken: string, input: AgentOrganizationSettings) =>
    write<AgentOrganizationSettings>("PUT", "/admin/agent-organization", csrfToken, input),
  agentPolicies: () => request<AgentPolicyView[]>("/admin/agent-policies"),
  setAgentPolicy: (subjectType: "role" | "person", subjectKey: string, csrfToken: string, input: AgentPolicyInput) =>
    write<AgentPolicyView>("PUT", `/admin/agent-policies/${subjectType}/${encodeURIComponent(subjectKey)}`, csrfToken, input),
  resetAgentPolicy: (subjectType: "role" | "person", subjectKey: string, csrfToken: string) =>
    request<void>(`/admin/agent-policies/${subjectType}/${encodeURIComponent(subjectKey)}`, { method: "DELETE", csrfToken }),
  effectiveAgentPolicy: (personId: string) => request<EffectiveAgentPolicyView>(`/admin/agent-policies/effective/${personId}`),
  agentUsage: () => request<AgentUsageRowView[]>("/agent/usage"),
  accessRoles: () => request<AccessRoleView[]>("/admin/access/roles"),
  createAccessRole: (csrfToken: string, input: AccessRoleCreateInput) => write<AccessRoleView>("POST", "/admin/access/roles", csrfToken, input),
  updateAccessRole: (key: string, csrfToken: string, input: AccessRoleUpdateInput) =>
    write<AccessRoleView>("PUT", `/admin/access/roles/${encodeURIComponent(key)}`, csrfToken, input),
  accessRoleHolders: (key: string) => request<AccessRoleHolderView[]>(`/admin/access/roles/${encodeURIComponent(key)}/holders`),
  addAccessRoleMember: (key: string, csrfToken: string, personId: string) =>
    write<void>("POST", `/admin/access/roles/${encodeURIComponent(key)}/members`, csrfToken, { personId }),
  removeAccessRoleMember: (key: string, personId: string, csrfToken: string) =>
    request<void>(`/admin/access/roles/${encodeURIComponent(key)}/members/${personId}`, { method: "DELETE", csrfToken }),
  departments: () => request<DepartmentView[]>("/admin/departments"),
  directoryPeople: () => request<PersonProfileView[]>("/directory/people"),
  notificationPreferences: () => request<NotificationPreferencesView>("/settings/notifications"),
  updateNotificationPreferences: (csrfToken: string, input: NotificationPreferencesInput) =>
    write<NotificationPreferencesView>("PUT", "/settings/notifications", csrfToken, input),
  /** The site's name; answers before anyone signs in. */
  site: () => request<SiteView>("/site"),
  updateSite: (csrfToken: string, input: SiteSettingsInput) => write<SiteView>("PUT", "/admin/site", csrfToken, input),
  workCalendar: () => request<WorkCalendarView>("/work-calendar"),
  updateWorkCalendar: (csrfToken: string, input: WorkCalendarInput) => write<WorkCalendarView>("PUT", "/admin/work-calendar", csrfToken, input),
  ownCodeAccounts: () => request<CodeAccountView[]>("/settings/code-accounts"),
  addOwnCodeAccount: (csrfToken: string, input: CodeAccountInput) => write<CodeAccountView>("POST", "/settings/code-accounts", csrfToken, input),
  removeOwnCodeAccount: (accountId: string, csrfToken: string) =>
    request<void>(`/settings/code-accounts/${accountId}`, { method: "DELETE", csrfToken }),
  personCodeAccounts: (personId: string) => request<CodeAccountView[]>(`/admin/people/${personId}/code-accounts`),
  addPersonCodeAccount: (personId: string, csrfToken: string, input: CodeAccountInput) =>
    write<CodeAccountView>("POST", `/admin/people/${personId}/code-accounts`, csrfToken, input),
  removePersonCodeAccount: (personId: string, accountId: string, csrfToken: string) =>
    request<void>(`/admin/people/${personId}/code-accounts/${accountId}`, { method: "DELETE", csrfToken }),
  positions: () => request<PositionView[]>("/positions"),
  createPosition: (csrfToken: string, input: PositionInput) => write<PositionView>("POST", "/admin/positions", csrfToken, input),
  updatePosition: (positionId: string, csrfToken: string, input: PositionUpdateInput) =>
    write<PositionView>("PUT", `/admin/positions/${positionId}`, csrfToken, input),
  grades: () => request<GradeView[]>("/grades"),
  createGrade: (csrfToken: string, input: GradeInput) => write<GradeView>("POST", "/admin/grades", csrfToken, input),
  updateGrade: (gradeId: string, csrfToken: string, input: GradeUpdateInput) =>
    write<GradeView>("PUT", `/admin/grades/${gradeId}`, csrfToken, input),

  adminPeople: (page: number, search: string) =>
    request<DirectoryPage>(`/admin/people?page=${page}&search=${encodeURIComponent(search)}`),
  updateAdminPerson: (personId: string, csrfToken: string, input: AdminPersonUpdateInput) =>
    write<AdminPersonView>("PUT", `/admin/people/${personId}`, csrfToken, input),

  authorizationOverview: () => request<AuthorizationOverview>("/authorization"),
  authorizationCommand: (csrfToken: string, input: AuthorizationCommand) =>
    write<AuthorizationCommandResult>("POST", "/authorization/commands", csrfToken, input),

  profile: () => request<ProfileSettingsView>("/settings/profile"),
  updateProfile: (csrfToken: string, input: ProfileUpdateInput) =>
    write<ProfileSettingsView>("PUT", "/settings/profile", csrfToken, input),

  logout: (csrfToken: string) => write<void>("POST", "/auth/logout", csrfToken),

  people: (projectId: string) => request<PersonView[]>(`/projects/${projectId}/people`),
  addPerson: (projectId: string, csrfToken: string, input: PersonInput) =>
    workWrite<PersonView>("POST", `/projects/${projectId}/people`, csrfToken, input),

  capacity: (projectId: string, weekStart: string) =>
    request<CapacityView[]>(`/projects/${projectId}/capacity?weekStart=${encodeURIComponent(weekStart)}`),
  setCapacity: (projectId: string, csrfToken: string, input: CapacityInput) =>
    workWrite<CapacityView>("PUT", `/projects/${projectId}/capacity`, csrfToken, input),


  /** A page of a project's proposals; `ids` reads exactly those (an Agent run's own proposals). */
  proposals: (projectId: string, query: ProposalPageRequest = {}) =>
    request<ProposalPageView>(`/projects/${projectId}/proposals${searchOf(query)}`),
  createProposal: (projectId: string, csrfToken: string, input: ProposalInput) =>
    workWrite<ProposalView>("POST", `/projects/${projectId}/proposals`, csrfToken, input),
  approveProposal: (proposalId: string, csrfToken: string, input: ApproveInput) =>
    workWrite<ProposalView>("POST", `/proposals/${proposalId}/approve`, csrfToken, input),
  rejectProposal: (proposalId: string, csrfToken: string, input: ApproveInput) =>
    workWrite<ProposalView>("POST", `/proposals/${proposalId}/reject`, csrfToken, input),

  /** A page of the inbox plus the readable unread count; `{ limit: 1 }` is enough for the navigation badge. */
  notifications: (query: NotificationPageRequest = {}) => request<NotificationPageView>(`/notifications${searchOf(query)}`),
};

export function isApiClientError(error: unknown): error is ApiClientError {
  return error instanceof ApiClientError;
}
