import type {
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
} from "@yfp/contracts";
import { workEpochHeader } from "@/lib/work-epoch";

const API_BASE = (import.meta.env.VITE_API_BASE ?? "/api/v1").replace(/\/$/, "");

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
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
    if (path !== "/session" && (error.code === "MODULE_EPOCH_CHANGED" || error.code === "MODULE_NOT_ENABLED")) {
      window.dispatchEvent(new Event("yfp:work-epoch-changed"));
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
  workEpoch: number,
  body?: unknown,
): Promise<T> {
  return request<T>(path, { method, csrfToken, headers: workEpochHeader(workEpoch), body });
}

export const api = {
  session: () => request<SessionView>("/session"),

  async beginFeishuLogin(): Promise<never> {
    const response = await fetch(endpoint("/auth/feishu/start"), {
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
  createProject: (csrfToken: string, input: ProjectCreateInput, workEpoch: number) =>
    workWrite<ProjectRecordView>("POST", "/projects", csrfToken, workEpoch, input),
  project: (projectId: string) => request<ProjectRecordView>(`/projects/${projectId}`),
  workbench: (
    projectId: string,
    focus: "all" | "pending" | "conflict" | "review" | "overdue" = "all",
  ) => request<WorkbenchView>(`/projects/${projectId}/workbench?focus=${focus}`),
  updateProject: (projectId: string, csrfToken: string, input: ProjectUpdateInput, workEpoch: number) =>
    workWrite<ProjectRecordView>("PUT", `/projects/${projectId}`, csrfToken, workEpoch, input),
  projectMembers: (projectId: string) =>
    request<ProjectMemberView[]>(`/projects/${projectId}/members`),
  setProjectMember: (projectId: string, csrfToken: string, input: MembershipInput, workEpoch: number) =>
    workWrite<ProjectMemberView>("PUT", `/projects/${projectId}/members`, csrfToken, workEpoch, input),
  removeProjectMember: (projectId: string, personId: string, csrfToken: string, version: number, workEpoch: number) =>
    workWrite<void>("DELETE", `/projects/${projectId}/members/${personId}`, csrfToken, workEpoch, { version }),

  teams: () => request<TeamView[]>("/teams"),
  createTeam: (csrfToken: string, input: TeamInput, workEpoch: number) =>
    workWrite<TeamView>("POST", "/teams", csrfToken, workEpoch, input),
  updateTeam: (teamId: string, csrfToken: string, input: TeamUpdateInput, workEpoch: number) =>
    workWrite<TeamView>("PUT", `/teams/${teamId}`, csrfToken, workEpoch, input),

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
  addPerson: (projectId: string, csrfToken: string, input: PersonInput, workEpoch: number) =>
    workWrite<PersonView>("POST", `/projects/${projectId}/people`, csrfToken, workEpoch, input),

  capacity: (projectId: string, weekStart: string) =>
    request<CapacityView[]>(`/projects/${projectId}/capacity?weekStart=${encodeURIComponent(weekStart)}`),
  setCapacity: (projectId: string, csrfToken: string, input: CapacityInput, workEpoch: number) =>
    workWrite<CapacityView>("PUT", `/projects/${projectId}/capacity`, csrfToken, workEpoch, input),


  proposals: (projectId: string) => request<ProposalView[]>(`/projects/${projectId}/proposals`),
  createProposal: (projectId: string, csrfToken: string, input: ProposalInput, workEpoch: number) =>
    workWrite<ProposalView>("POST", `/projects/${projectId}/proposals`, csrfToken, workEpoch, input),
  approveProposal: (proposalId: string, csrfToken: string, input: ApproveInput, workEpoch: number) =>
    workWrite<ProposalView>("POST", `/proposals/${proposalId}/approve`, csrfToken, workEpoch, input),
  rejectProposal: (proposalId: string, csrfToken: string, input: ApproveInput, workEpoch: number) =>
    workWrite<ProposalView>("POST", `/proposals/${proposalId}/reject`, csrfToken, workEpoch, input),

  notifications: () => request<NotificationView[]>("/notifications"),
};

export function isApiClientError(error: unknown): error is ApiClientError {
  return error instanceof ApiClientError;
}
