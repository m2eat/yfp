import type { IssueSeverity } from "@yfp/contracts";
import type { WorkKind, WorkPriority, WorkScopeMode, WorkStatus } from "@/lib/work-api";

export const workStatuses = ["triage", "backlog", "planned", "active", "review", "done", "cancelled"] as const satisfies readonly WorkStatus[];
export const openWorkStatuses = ["triage", "backlog", "planned", "active", "review"] as const satisfies readonly WorkStatus[];

const statusLookup: Record<string, true> = { triage: true, backlog: true, planned: true, active: true, review: true, done: true, cancelled: true };
const priorityLookup: Record<WorkPriority, true> = { urgent: true, high: true, medium: true, low: true, none: true };
const kindLookup: Record<WorkKind, true> = { feature: true, task: true, bug: true };
const severityLookup: Record<IssueSeverity, true> = { blocker: true, critical: true, major: true, minor: true };
const assignmentLookup: Record<NonNullable<WorkUrlState["assignmentStatus"]>, true> = { pending_ack: true, accepted: true, conflict: true };

export type WorkViewKind = "table" | "board" | "gantt";
/** `created`: newest first; `manual`: the project's shared manual order, which board cards can be dragged into. */
export type WorkSort = "created" | "manual";
export type GanttScale = "week" | "month";

export type WorkUrlState = {
  mode: WorkScopeMode;
  includeDescendants: boolean;
  statuses: WorkStatus[];
  assigneeId: string | null;
  assignmentStatus: "pending_ack" | "accepted" | "conflict" | null;
  overdue: boolean;
  priority: WorkPriority | null;
  kind: WorkKind | null;
  severity: IssueSeverity | null;
  label: string | null;
  labelGroup: string | null;
  search: string;
  sort: WorkSort;
  /** List only: children right after their parent, indented. */
  nested: boolean;
  view: WorkViewKind;
  page: number;
  windowStart: string;
  windowEnd: string;
  scale: GanttScale;
};

export type WorkUrlParseResult = {
  state: WorkUrlState;
  normalized: boolean;
  corrections: string[];
};

function dateValue(value: Date): string {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

function isDateValue(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00`);
  return !Number.isNaN(parsed.getTime()) && dateValue(parsed) === value;
}

function isUuid(value: string | null): value is string {
  return Boolean(value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value));
}

export function defaultGanttWindow(now = new Date()): { start: string; end: string } {
  const start = new Date(now);
  start.setHours(12, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 13);
  return { start: dateValue(start), end: dateValue(end) };
}

export function defaultWorkUrlState(mode: WorkScopeMode, now = new Date(), defaultView: WorkViewKind = "table"): WorkUrlState {
  const window = defaultGanttWindow(now);
  return {
    mode,
    includeDescendants: false,
    statuses: [...openWorkStatuses],
    assigneeId: null,
    assignmentStatus: null,
    overdue: false,
    priority: null,
    kind: null,
    severity: null,
    label: null,
    labelGroup: null,
    search: "",
    sort: "created",
    nested: false,
    view: defaultView,
    page: 1,
    windowStart: window.start,
    windowEnd: window.end,
    scale: "week",
  };
}

function readStatuses(value: string | null, fallback: WorkStatus[]): WorkStatus[] | null {
  if (value === null) return fallback;
  if (value === "open") return [...openWorkStatuses];
  if (value === "all") return [];
  const values = value.split(",");
  if (values.length === 0 || values.some(status => !Object.hasOwn(statusLookup, status))) return null;
  const selected = new Set(values);
  return workStatuses.filter(status => selected.has(status));
}

function readPositiveInteger(value: string | null): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function parseWorkUrlState(params: URLSearchParams, options: {
  canUseManager: boolean;
  canIncludeDescendants: boolean;
  defaultView?: WorkViewKind;
}): WorkUrlParseResult {
  const defaultMode: WorkScopeMode = options.canUseManager ? "project" : "personal";
  let normalized = false;
  const requestedMode = params.get("mode");
  const mode: WorkScopeMode = options.canUseManager && requestedMode === "project"
    ? "project"
    : requestedMode === "personal"
      ? "personal"
      : defaultMode;
  if (requestedMode !== mode) normalized = true;

  const parsedStatuses = readStatuses(params.get("status"), []);
  const statuses = parsedStatuses ?? [];
  if (!parsedStatuses || params.get("status") === null) normalized = true;

  const rawDescendants = params.get("descendants");
  const requestedDescendants = rawDescendants === "1";
  const includeDescendants = mode === "project" && options.canIncludeDescendants && requestedDescendants;
  if (requestedDescendants !== includeDescendants || (rawDescendants !== null && rawDescendants !== "1")) normalized = true;

  const requestedView = params.get("view");
  const view: WorkViewKind = requestedView === "board" || requestedView === "gantt" || requestedView === "table" ? requestedView : options.defaultView ?? "table";
  if (requestedView !== view) normalized = true;

  const rawSearch = params.get("q") ?? "";
  const search = rawSearch.trim().slice(0, 200);
  if (rawSearch !== search) normalized = true;

  const rawPage = params.get("page");
  const page = readPositiveInteger(rawPage) ?? 1;
  if (rawPage !== null && page === 1 && rawPage !== "1") normalized = true;

  const rawPriority = params.get("priority");
  const priority = rawPriority && Object.hasOwn(priorityLookup, rawPriority) ? rawPriority as WorkPriority : null;
  if (rawPriority !== null && !priority) normalized = true;
  const rawKind = params.get("kind");
  const kind = rawKind && Object.hasOwn(kindLookup, rawKind) ? rawKind as WorkKind : null;
  if (rawKind !== null && !kind) normalized = true;
  const rawSeverity = params.get("severity");
  const severity = rawSeverity && Object.hasOwn(severityLookup, rawSeverity) ? rawSeverity as IssueSeverity : null;
  if (rawSeverity !== null && !severity) normalized = true;
  const label = params.get("label")?.trim().slice(0, 30) || null;
  const labelGroup = params.get("labelGroup")?.trim().slice(0, 20) || null;
  const rawAssignment = params.get("assignment");
  const assignmentStatus = rawAssignment && Object.hasOwn(assignmentLookup, rawAssignment)
    ? rawAssignment as WorkUrlState["assignmentStatus"]
    : null;
  if (rawAssignment !== null && !assignmentStatus) normalized = true;
  const rawAssignee = params.get("assignee");
  const assigneeId = mode === "project" && isUuid(rawAssignee) ? rawAssignee : null;
  if ((mode !== "project" && rawAssignee !== null) || (mode === "project" && rawAssignee !== null && !assigneeId)) normalized = true;

  const defaults = defaultGanttWindow();
  const rawStart = params.get("from");
  const rawEnd = params.get("to");
  const windowStart = isDateValue(rawStart) ? rawStart : defaults.start;
  const windowEnd = isDateValue(rawEnd) ? rawEnd : defaults.end;
  const datesValid = isDateValue(rawStart) && isDateValue(rawEnd) && windowStart <= windowEnd;
  if (!datesValid && (rawStart !== null || rawEnd !== null)) normalized = true;
  const rawScale = params.get("scale");
  const scale: GanttScale = rawScale === "month" || rawScale === "week" ? rawScale : "week";
  if (rawScale !== null && rawScale !== scale) normalized = true;
  const rawSort = params.get("sort");
  const sort: WorkSort = rawSort === "manual" ? "manual" : "created";
  if (rawSort !== null && rawSort !== sort) normalized = true;
  const rawNested = params.get("nest");
  const nested = rawNested === "1";
  if (rawNested !== null && rawNested !== "1") normalized = true;
  const rawOverdue = params.get("overdue");
  const overdue = rawOverdue === "1";
  const invalidMode = requestedMode !== null && requestedMode !== "project" && requestedMode !== "personal";
  const invalidDescendants = rawDescendants !== null && rawDescendants !== "1";
  const invalidOverdue = rawOverdue !== null && rawOverdue !== "1";
  if (invalidOverdue) normalized = true;
  const corrections = [
    requestedMode === "project" && !options.canUseManager ? "当前资格只能查看“我负责的”工作项，已改为个人范围。" : null,
    requestedDescendants && !includeDescendants ? "当前没有包含获授权子项目的范围资格，已关闭该条件。" : null,
    (!parsedStatuses && params.get("status") !== null) || invalidMode || invalidDescendants || invalidOverdue || (rawPriority !== null && !priority) || (rawKind !== null && !kind) || (rawAssignment !== null && !assignmentStatus) || (rawAssignee !== null && !assigneeId) || (rawPage !== null && page === 1 && rawPage !== "1") || ((rawStart !== null || rawEnd !== null) && !datesValid) || (requestedView !== null && requestedView !== view) || (rawScale !== null && rawScale !== scale)
      ? "已修正无效的筛选、日期、视图或页码参数。"
      : null,
    rawSearch !== search ? "搜索词已按支持的长度和格式修正。" : null,
  ].filter((message): message is string => message !== null);


  return {
    normalized,
    corrections,
    state: {
      mode,
      includeDescendants,
      statuses,
      assigneeId,
      assignmentStatus,
      overdue,
      priority,
      kind,
      severity,
      label,
      labelGroup,
      search,
      sort,
      nested,
      view,
      page,
      windowStart: datesValid ? windowStart : defaults.start,
      windowEnd: datesValid ? windowEnd : defaults.end,
      scale,
    },
  };
}

function statusParameter(statuses: WorkStatus[]): string {
  if (statuses.length === 0) return "all";
  if (statuses.length === openWorkStatuses.length && openWorkStatuses.every(status => statuses.includes(status))) return "open";
  return workStatuses.filter(status => statuses.includes(status)).join(",");
}

export function serializeWorkUrlState(current: URLSearchParams, state: WorkUrlState): URLSearchParams {
  const next = new URLSearchParams(current);
  for (const key of ["mode", "descendants", "view", "status", "assignee", "assignment", "overdue", "priority", "kind", "severity", "label", "labelGroup", "q", "sort", "nest", "page", "from", "to", "scale"]) next.delete(key);
  next.set("mode", state.mode);
  next.set("view", state.view);
  next.set("status", statusParameter(state.statuses));
  if (state.includeDescendants) next.set("descendants", "1");
  if (state.assigneeId && state.mode === "project") next.set("assignee", state.assigneeId);
  if (state.assignmentStatus) next.set("assignment", state.assignmentStatus);
  if (state.overdue) next.set("overdue", "1");
  if (state.priority) next.set("priority", state.priority);
  if (state.kind) next.set("kind", state.kind);
  if (state.severity) next.set("severity", state.severity);
  if (state.label) next.set("label", state.label);
  if (state.labelGroup) next.set("labelGroup", state.labelGroup);
  if (state.search) next.set("q", state.search);
  if (state.sort === "manual") next.set("sort", "manual");
  if (state.nested) next.set("nest", "1");
  if (state.page > 1) next.set("page", String(state.page));
  if (state.view === "gantt") {
    next.set("from", state.windowStart);
    next.set("to", state.windowEnd);
    next.set("scale", state.scale);
  }
  return next;
}

export function workFiltersKey(
  state: Pick<WorkUrlState, "mode" | "includeDescendants" | "statuses" | "assigneeId" | "assignmentStatus" | "overdue" | "priority" | "kind" | "search">
    & Partial<Pick<WorkUrlState, "severity" | "label" | "labelGroup" | "nested">> & { sort?: WorkSort },
): string {
  return JSON.stringify({
    mode: state.mode,
    includeDescendants: state.includeDescendants,
    statuses: workStatuses.filter(status => state.statuses.includes(status)),
    assigneeId: state.assigneeId,
    assignmentStatus: state.assignmentStatus,
    overdue: state.overdue,
    priority: state.priority,
    kind: state.kind,
    severity: state.severity ?? null,
    label: state.label ?? null,
    labelGroup: state.labelGroup ?? null,
    search: state.search,
    sort: state.sort ?? "created",
    nested: state.nested ?? false,
  });
}
