import {
  defaultViewColumns,
  viewQueryFromSearchParams,
  viewQuerySchema,
  viewQueryToSearchParams,
  type IssueSeverity,
  type SavedViewView,
  type Swimlane,
  type ViewColumn,
  type ViewDisplay,
  type ViewGroup,
  type ViewQuery,
  type ViewSort,
} from "@yfp/contracts";
import type { WorkKind, WorkPriority, WorkScopeMode, WorkStatus } from "@/lib/work-api";

export const workStatuses = ["triage", "backlog", "planned", "active", "review", "done", "cancelled"] as const satisfies readonly WorkStatus[];
export const openWorkStatuses = ["triage", "backlog", "planned", "active", "review"] as const satisfies readonly WorkStatus[];

export type WorkViewKind = "table" | "board" | "gantt";
/** `created`: newest first; `manual`: the project's shared manual order, which board cards can be dragged into. */
export type WorkSort = ViewSort;
export type GanttScale = "week" | "month";

export type WorkUrlState = {
  mode: WorkScopeMode;
  includeDescendants: boolean;
  statuses: WorkStatus[];
  /** Project statuses within the stages. */
  statusIds: string[];
  assigneeId: string | null;
  handlerId: string | null;
  creatorId: string | null;
  assignmentStatus: "pending_ack" | "accepted" | "conflict" | null;
  overdue: boolean;
  priority: WorkPriority | null;
  kind: WorkKind | null;
  severity: IssueSeverity | null;
  label: string | null;
  labelGroup: string | null;
  moduleId: string | null;
  milestoneId: string | null;
  parentId: string | null;
  hasChildren: boolean | null;
  date: ViewQuery["date"];
  search: string;
  sort: WorkSort;
  groupBy: ViewGroup;
  /** List only: children right after their parent, indented. */
  nested: boolean;
  view: WorkViewKind;
  /** Board rows chosen by the view; null follows the viewer's own board setting. */
  swimlane: Swimlane | null;
  /** List columns chosen by the view; null for the page's usual columns. */
  columns: ViewColumn[] | null;
  /** The saved or built-in view the page was opened from (`v`), whose query the filters started as. */
  viewId: string | null;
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

export function defaultGanttWindow(now = new Date()): { start: string; end: string } {
  const start = new Date(now);
  start.setHours(12, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 13);
  return { start: dateValue(start), end: dateValue(end) };
}

function readPositiveInteger(value: string | null): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

const viewKinds: Record<ViewDisplay["mode"], WorkViewKind> = { list: "table", board: "board", gantt: "gantt" };
const displayModes: Record<WorkViewKind, ViewDisplay["mode"]> = { table: "list", board: "board", gantt: "gantt" };

/** The filters of a view query on the page, with `me` read as the viewer and people dropped where the scope has no person filter. */
function filtersFromQuery(query: ViewQuery, mode: WorkScopeMode, me: string | null) {
  const person = (value: string | null) => value === "me" ? me : value;
  return {
    statuses: [...query.stages],
    statusIds: [...query.statusIds],
    assigneeId: mode === "project" ? person(query.assigneeId) : null,
    handlerId: person(query.handlerId),
    creatorId: person(query.creatorId),
    assignmentStatus: query.assignmentStatus,
    overdue: query.overdue,
    priority: query.priority,
    kind: query.kind,
    severity: query.severity,
    label: query.label,
    labelGroup: query.labelGroup,
    moduleId: query.moduleId,
    milestoneId: query.milestoneId,
    parentId: query.parentId,
    hasChildren: query.hasChildren,
    date: query.date,
    search: query.search,
    sort: query.sort,
    groupBy: query.groupBy,
  } satisfies Partial<WorkUrlState>;
}

export function parseWorkUrlState(params: URLSearchParams, options: {
  canUseManager: boolean;
  canIncludeDescendants: boolean;
  defaultView?: WorkViewKind;
  /** The viewer, for views that say `me`. */
  me?: string | null;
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
  if (params.get("status") === null) normalized = true;

  const { query, display, invalid } = viewQueryFromSearchParams(params);
  if (invalid.length) normalized = true;
  const filters = filtersFromQuery(query, mode, options.me ?? null);
  const droppedPerson = ["assignee", "handler", "creator"].some(key => params.get(key) === "me" && !options.me)
    || (mode !== "project" && params.get("assignee") !== null);
  if (droppedPerson) normalized = true;

  const rawDescendants = params.get("descendants");
  const requestedDescendants = rawDescendants === "1";
  const includeDescendants = mode === "project" && options.canIncludeDescendants && requestedDescendants;
  if (requestedDescendants !== includeDescendants || (rawDescendants !== null && rawDescendants !== "1")) normalized = true;

  const view: WorkViewKind = display.mode ? viewKinds[display.mode] : options.defaultView ?? "table";
  if (!display.mode) normalized = true;

  const rawSearch = params.get("q") ?? "";
  if (rawSearch !== filters.search) normalized = true;

  const rawPage = params.get("page");
  const page = readPositiveInteger(rawPage) ?? 1;
  if (rawPage !== null && page === 1 && rawPage !== "1") normalized = true;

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
  const invalidMode = requestedMode !== null && requestedMode !== "project" && requestedMode !== "personal";
  const invalidDescendants = rawDescendants !== null && rawDescendants !== "1";
  const corrections = [
    requestedMode === "project" && !options.canUseManager ? "当前资格只能查看“我负责的”工作项，已改为个人范围。" : null,
    requestedDescendants && !includeDescendants ? "当前没有包含获授权子项目的范围资格，已关闭该条件。" : null,
    invalid.length || invalidMode || invalidDescendants || (rawPage !== null && page === 1 && rawPage !== "1") || ((rawStart !== null || rawEnd !== null) && !datesValid) || (rawScale !== null && rawScale !== scale)
      ? "已修正无效的筛选、日期、视图或页码参数。"
      : null,
    rawSearch.trim().slice(0, 200) !== rawSearch ? "搜索词已按支持的长度和格式修正。" : null,
  ].filter((message): message is string => message !== null);

  return {
    normalized,
    corrections,
    state: {
      mode,
      includeDescendants,
      ...filters,
      nested: display.nested ?? false,
      view,
      swimlane: display.swimlane ?? null,
      columns: display.columns ?? null,
      viewId: params.get("v")?.slice(0, 80) || null,
      page,
      windowStart: datesValid ? windowStart : defaults.start,
      windowEnd: datesValid ? windowEnd : defaults.end,
      scale,
    },
  };
}

/** The page's filters as a view query. */
export function workStateToViewQuery(state: WorkUrlState): ViewQuery {
  return viewQuerySchema.parse({
    stages: state.statuses, statusIds: state.statusIds, kind: state.kind, priority: state.priority, severity: state.severity,
    assigneeId: state.mode === "project" ? state.assigneeId : null, handlerId: state.handlerId, creatorId: state.creatorId,
    assignmentStatus: state.assignmentStatus, label: state.label, labelGroup: state.labelGroup, moduleId: state.moduleId,
    milestoneId: state.milestoneId, parentId: state.parentId, hasChildren: state.hasChildren, date: state.date,
    search: state.search, overdue: state.overdue, groupBy: state.groupBy, sort: state.sort,
  });
}

/** The page's display as a view display. */
export function workStateToViewDisplay(state: WorkUrlState): ViewDisplay {
  return {
    mode: displayModes[state.view], nested: state.nested, swimlane: state.swimlane,
    columns: state.columns ?? defaultViewColumns,
  };
}

/** The page as it shows when `view` is opened from `state`: its query and display, with the scope and paging reset. */
export function applyViewToState(state: WorkUrlState, view: SavedViewView, me: string | null, canIncludeDescendants: boolean): WorkUrlState {
  return {
    ...state,
    ...filtersFromQuery(view.query, state.mode, me),
    includeDescendants: state.mode === "project" && canIncludeDescendants && view.source.includeChildren,
    nested: view.display.nested,
    view: viewKinds[view.display.mode],
    swimlane: view.display.swimlane,
    // The usual columns stay out of the URL, so they read back as none chosen.
    columns: view.preset || sameColumns(view.display.columns, defaultViewColumns) ? null : view.display.columns,
    viewId: view.id,
    page: 1,
  };
}

function sameColumns(left: readonly ViewColumn[], right: readonly ViewColumn[]): boolean {
  return left.length === right.length && left.every((column, index) => column === right[index]);
}

/** Whether the page shows something other than the view it was opened from. */
export function differsFromView(state: WorkUrlState, view: SavedViewView, me: string | null, canIncludeDescendants: boolean): boolean {
  const clean = applyViewToState(state, view, me, canIncludeDescendants);
  return workFiltersKey(state) !== workFiltersKey(clean) || state.view !== clean.view
    || state.swimlane !== clean.swimlane || JSON.stringify(state.columns) !== JSON.stringify(clean.columns);
}

export function serializeWorkUrlState(current: URLSearchParams, state: WorkUrlState): URLSearchParams {
  const next = viewQueryToSearchParams(workStateToViewQuery(state), {
    mode: displayModes[state.view], nested: state.nested, ...(state.swimlane ? { swimlane: state.swimlane } : {}), ...(state.columns ? { columns: state.columns } : {}),
  }, current);
  for (const key of ["mode", "descendants", "page", "from", "to", "scale", "v"]) next.delete(key);
  next.set("mode", state.mode);
  if (state.includeDescendants) next.set("descendants", "1");
  if (state.viewId) next.set("v", state.viewId);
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
    & Partial<Omit<WorkUrlState, "mode" | "includeDescendants" | "statuses" | "assigneeId" | "assignmentStatus" | "overdue" | "priority" | "kind" | "search">>,
): string {
  return JSON.stringify({
    mode: state.mode,
    includeDescendants: state.includeDescendants,
    statuses: workStatuses.filter(status => state.statuses.includes(status)),
    statusIds: [...state.statusIds ?? []].sort(),
    assigneeId: state.assigneeId,
    handlerId: state.handlerId ?? null,
    creatorId: state.creatorId ?? null,
    assignmentStatus: state.assignmentStatus,
    overdue: state.overdue,
    priority: state.priority,
    kind: state.kind,
    severity: state.severity ?? null,
    label: state.label ?? null,
    labelGroup: state.labelGroup ?? null,
    moduleId: state.moduleId ?? null,
    milestoneId: state.milestoneId ?? null,
    parentId: state.parentId ?? null,
    hasChildren: state.hasChildren ?? null,
    date: state.date ?? null,
    search: state.search,
    sort: state.sort ?? "created",
    groupBy: state.groupBy ?? "none",
    nested: state.nested ?? false,
  });
}
