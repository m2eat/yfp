import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { Avatar, Banner, Button, Checkbox, DatePicker, Dropdown, Form, Input, Modal, Pagination, Select, Table, Tag, TextArea, Toast } from "@douyinfe/semi-ui";
import type { ColumnProps } from "@douyinfe/semi-ui/lib/es/table/interface";
import { issueCancelReasonLabels, viewDateFieldLabels, viewDateFields, viewGroupLabels, viewGroups, viewSortLabels, viewSorts, type ViewColumn, type ViewDateField, type ViewGroup, type ViewSort, editableSwimlanes, swimlanes, type IssueUpdateInput, issueKindLabels, issueKinds, issueSeverities, swimlaneLabels, type IssueSeverity, type Swimlane, issuePriorities, issuePriorityLabels, issueStageLabels, type CardField, type IssueTransitionsView, type ProjectStatusColor, type ProjectWorkflowStatusView, type ProjectWorkflowView, type WorkScenarioField, type WorkSummaryView } from "@yfp/contracts";
import { MoveMenu, useBoardMoves } from "@/components/board-moves";
import { WorkBatchBar, WorkBatchOutcome, type BatchOutcome } from "@/components/work-batch";
import { BoardSettingsDialog } from "@/components/board-settings";
import { kindName, priorityName, severityName, useLabelLibrary, stageName, useBoardPreferences, useProjectWorkflow } from "@/lib/work-workflow";
import { IconCalendarClock, IconChevronLeft, IconChevronRight, IconRefresh } from "@douyinfe/semi-icons";

import { GanttView } from "@/components/gantt-view";
import { ErrorPanel, IssueKey, LoadingPanel } from "@/components/states";
import { formatDate, formatDateTime, formatHours, mondayFor, toShanghaiIso } from "@/lib/format";
import { openWorkStatuses, workFiltersKey, workStatuses, type WorkUrlState } from "@/lib/work-query";
import {
  type ScheduleProposal,
  type WorkItem,
  type WorkKind,
  type WorkPerson,
  type WorkPriority,
  type WorkQuery,
  type WorkQueryResult,
  type WorkStatus,
  workApi,
} from "@/lib/work-api";
import { useWorkspace } from "@/components/workspace";
import { usePanelDraft } from "@/components/workspace-panel";
import { api } from "@/lib/api";
import { focusFirstInvalidField } from "@/lib/form";

import "@/components/workbench.css";

export const workStatusMeta: Record<WorkStatus, { label: string; color: "grey" | "blue" | "cyan" | "orange" | "purple" | "green" | "red" }> = {
  triage: { label: issueStageLabels.triage, color: "grey" },
  backlog: { label: issueStageLabels.backlog, color: "grey" },
  planned: { label: issueStageLabels.planned, color: "blue" },
  active: { label: issueStageLabels.active, color: "cyan" },
  review: { label: issueStageLabels.review, color: "purple" },
  done: { label: issueStageLabels.done, color: "green" },
  cancelled: { label: issueStageLabels.cancelled, color: "red" },
};

export const workPriorityMeta: Record<WorkPriority, { label: string; color: "red" | "orange" | "blue" | "grey" | "white" }> = {
  urgent: { label: issuePriorityLabels.urgent, color: "red" },
  high: { label: issuePriorityLabels.high, color: "orange" },
  medium: { label: issuePriorityLabels.medium, color: "blue" },
  low: { label: issuePriorityLabels.low, color: "grey" },
  none: { label: issuePriorityLabels.none, color: "white" },
};

export const workKindMeta: Record<WorkKind, string> = issueKindLabels;


type WorkFilters = Omit<WorkUrlState, "view" | "page" | "windowStart" | "windowEnd" | "scale" | "viewId" | "swimlane" | "columns">;
type ScheduleDates = { start: string; end: string };

function apiError(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function dateValue(value: Date | string | null | undefined): string | null {
  if (typeof value === "string") return value.slice(0, 10) || null;
  if (!value) return null;
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

function effectiveQuery(projectId: string, filters: WorkFilters, extra: Pick<WorkQuery, "schedule" | "page" | "pageSize" | "windowStart" | "windowEnd">): WorkQuery {
  return {
    projectId,
    mode: filters.mode,
    includeDescendants: filters.includeDescendants,
    status: filters.statuses,
    assigneeId: filters.assigneeId,
    assignmentStatus: filters.assignmentStatus,
    overdue: filters.overdue,
    priority: filters.priority,
    kind: filters.kind,
    severity: filters.severity,
    label: filters.label,
    labelGroup: filters.labelGroup,
    search: filters.search,
    sort: filters.sort,
    statusId: filters.statusIds,
    handlerId: filters.handlerId,
    creatorId: filters.creatorId,
    moduleId: filters.moduleId,
    milestoneId: filters.milestoneId,
    parentId: filters.parentId,
    hasChildren: filters.hasChildren,
    date: filters.date,
    ...extra,
  };
}

function queryKey(projectId: string, filters: WorkFilters, extra: Record<string, unknown>) {
  return ["work-items", projectId, workFiltersKey(filters), extra] as const;
}

export function invalidateWorkData(queryClient: QueryClient, projectId: string, issueId?: string) {
  void queryClient.invalidateQueries({ queryKey: ["work-items"] });
  void queryClient.invalidateQueries({ queryKey: ["work-summary"] });
  void queryClient.invalidateQueries({ queryKey: ["project-work-summaries"] });
  void queryClient.invalidateQueries({ queryKey: ["work-analysis"] });
  void queryClient.invalidateQueries({ queryKey: ["personal-work"] });
  void queryClient.invalidateQueries({ queryKey: ["personal-work-summary"] });
  void queryClient.invalidateQueries({ queryKey: ["agent-work-context"] });
  void queryClient.invalidateQueries({ queryKey: ["capacity"] });
  void queryClient.invalidateQueries({ queryKey: ["notifications"] });
  void queryClient.invalidateQueries({ queryKey: issueId ? ["issue-code-review", issueId] : ["issue-code-review"] });
  void queryClient.invalidateQueries({ queryKey: issueId ? ["issue-deliverables", issueId] : ["issue-deliverables"] });
  queryClient.setQueryData<number>(["work-board-refresh"], current => (current ?? 0) + 1);
  if (issueId) {
    void queryClient.invalidateQueries({ queryKey: ["issue", issueId] });
    void queryClient.invalidateQueries({ queryKey: ["commitments", issueId] });
    void queryClient.invalidateQueries({ queryKey: ["issue-versions", issueId] });
    void queryClient.invalidateQueries({ queryKey: ["issue-dependencies", issueId] });
  }
  void queryClient.invalidateQueries({ queryKey: ["proposals", projectId] });
}

/** A stage, under the project's name for it when given. */
export function WorkStatusTag({ status, label }: { status: WorkStatus; label?: string }) {
  const metadata = workStatusMeta[status];
  return <Tag color={metadata.color} size="small" type="light">{label ?? metadata.label}</Tag>;
}

/** An item's status as its project names and colors it; the stage shows on hover. */
export function ItemStatusTag({ item }: { item: { status: WorkStatus; statusName: string; statusColor: ProjectStatusColor } }) {
  return <span title={`阶段：${workStatusMeta[item.status].label}`}><Tag color={item.statusColor} size="small" type="light">{item.statusName}</Tag></span>;
}

/** An item's priority as its project names and colors it. */
export function ItemPriorityTag({ item, suffix = "" }: { item: { priorityLabel: string; priorityColor: ProjectStatusColor }; suffix?: string }) {
  return <Tag color={item.priorityColor} size="small" type="ghost">{item.priorityLabel}{suffix}</Tag>;
}

function DueDate({ item, showTargetDate }: { item: WorkItem; showTargetDate: boolean }) {
  if (item.committedDueAt) return <span><span className="work-date-source">承诺</span>{formatDateTime(item.committedDueAt)}</span>;
  if (showTargetDate && item.targetDate) return <span><span className="work-date-source">目标</span>{formatDate(item.targetDate)}{item.assignmentStatus === "pending_ack" ? <Tag color="orange" size="small" type="ghost">待确认安排</Tag> : null}</span>;
  if (item.assignmentStatus === "pending_ack") return <Tag color="orange" size="small" type="ghost">待确认安排</Tag>;
  return <span className="text-muted-foreground">未设置</span>;
}

/** Selects inside the "更多筛选" dropdown open above it; at their default layer the dropdown panel covers their options. */
const moreFilterLayer = 1100;

function dateText(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Filters that narrow nothing: the clear button resets to these. */
const clearedFilters = {
  assigneeId: null, handlerId: null, creatorId: null, assignmentStatus: null, overdue: false, priority: null, kind: null, severity: null,
  label: null, labelGroup: null, moduleId: null, milestoneId: null, parentId: null, hasChildren: null, date: null, search: "", statuses: [], statusIds: [],
} satisfies Partial<WorkFilters>;

function FilterControls({ value, canUseManager, canIncludeDescendants, people, workflow, onChange }: {
  value: WorkFilters;
  workflow: ProjectWorkflowView | undefined;
  canUseManager: boolean;
  canIncludeDescendants: boolean;
  people: WorkPerson[];
  onChange: (next: WorkFilters) => void;
}) {
  const { session } = useWorkspace();
  const me = session.person.id;
  const [searchDraft, setSearchDraft] = useState(value.search);
  const projectId = workflow?.projectId;
  const library = useLabelLibrary(projectId);
  const modules = useQuery({ queryKey: ["projectModules", projectId], queryFn: () => workApi.modules(projectId!), enabled: Boolean(projectId), staleTime: 30_000 });
  const milestones = useQuery({ queryKey: ["projectMilestones", projectId], queryFn: () => workApi.milestones(projectId!), enabled: Boolean(projectId), staleTime: 30_000 });
  const labelChoices = (library.data?.labels ?? []).filter(label => !label.archived);
  const labelGroups = [...new Set(labelChoices.map(label => label.group).filter((group): group is string => group !== null))];
  const personName = (id: string | null) => id ? people.find(person => person.id === id)?.name ?? "某人" : null;
  const moduleName = (id: string | null) => id ? modules.data?.find(module => module.id === id)?.name ?? "某模块" : null;
  const milestoneName = (id: string | null) => id ? milestones.data?.find(milestone => milestone.id === id)?.name ?? "某里程碑" : null;
  useEffect(() => setSearchDraft(value.search), [value.search]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const search = searchDraft.trim().slice(0, 200);
      if (search !== value.search) onChange({ ...value, search });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [onChange, searchDraft, value]);

  const range = value.date;
  const selectedFilters = [
    value.priority ? { key: "priority", label: `优先级：${priorityName(workflow, value.priority)}`, clear: () => onChange({ ...value, priority: null }) } : null,
    value.kind ? { key: "kind", label: `类型：${kindName(workflow, value.kind)}`, clear: () => onChange({ ...value, kind: null }) } : null,
    value.severity ? { key: "severity", label: `严重程度：${severityName(workflow, value.severity)}`, clear: () => onChange({ ...value, severity: null }) } : null,
    value.label ? { key: "label", label: `标签：${value.label}`, clear: () => onChange({ ...value, label: null }) } : null,
    value.labelGroup ? { key: "labelGroup", label: `标签组：${value.labelGroup}`, clear: () => onChange({ ...value, labelGroup: null }) } : null,
    value.moduleId ? { key: "module", label: `模块：${moduleName(value.moduleId)}`, clear: () => onChange({ ...value, moduleId: null }) } : null,
    value.milestoneId ? { key: "milestone", label: `里程碑：${milestoneName(value.milestoneId)}`, clear: () => onChange({ ...value, milestoneId: null }) } : null,
    value.handlerId ? { key: "handler", label: `当前处理人：${personName(value.handlerId)}`, clear: () => onChange({ ...value, handlerId: null }) } : null,
    value.creatorId ? { key: "creator", label: `创建人：${personName(value.creatorId)}`, clear: () => onChange({ ...value, creatorId: null }) } : null,
    value.parentId ? { key: "parent", label: "某工作项的子项", clear: () => onChange({ ...value, parentId: null }) } : null,
    value.hasChildren !== null ? { key: "children", label: value.hasChildren ? "有子项的" : "没有子项的", clear: () => onChange({ ...value, hasChildren: null }) } : null,
    range ? { key: "date", label: `${viewDateFieldLabels[range.field]}：${range.from ?? "不限"} 至 ${range.to ?? "不限"}`, clear: () => onChange({ ...value, date: null }) } : null,
    value.statusIds.length ? { key: "statusIds", label: `指定状态 ${value.statusIds.length} 个`, clear: () => onChange({ ...value, statusIds: [] }) } : null,
    value.assignmentStatus ? { key: "assignment", label: value.assignmentStatus === "pending_ack" ? "待确认安排" : value.assignmentStatus === "conflict" ? "安排冲突" : "已确认安排", clear: () => onChange({ ...value, assignmentStatus: null }) } : null,
    value.overdue ? { key: "overdue", label: "承诺逾期", clear: () => onChange({ ...value, overdue: false }) } : null,
    value.includeDescendants ? { key: "descendants", label: "含获授权子项目", clear: () => onChange({ ...value, includeDescendants: false }) } : null,
  ].filter((item): item is NonNullable<typeof item> => item !== null);
  const peopleOptions = (empty: string) => [{ value: "", label: empty }, ...people.map(person => ({ value: person.id, label: person.name }))];
  const hasFilters = value.statuses.length > 0 || value.search || selectedFilters.some(filter => filter.key !== "descendants") || value.assigneeId;

  return <div className="work-filters">
    <div className="work-filters__primary">
      <Select aria-label="查看范围" className="work-filters__scope" id="work-scope"
        onChange={next => onChange({ ...value, mode: next === "personal" ? "personal" : "project", assigneeId: null, includeDescendants: next === "descendants" && canIncludeDescendants })}
        optionList={[{ value: "project", label: "仅本项目" }, ...(canIncludeDescendants ? [{ value: "descendants", label: "本项目及子项目" }] : []), { value: "personal", label: "我负责的" }]}
        value={value.includeDescendants ? "descendants" : value.mode} />
      <Input aria-label="搜索标题或说明" className="work-filters__search" maxLength={200} onChange={setSearchDraft} placeholder="搜索标题或说明" showClear value={searchDraft} />
      <Select aria-label="状态筛选" className="work-filters__status" maxTagCount={1} multiple onChange={next => onChange({ ...value, statuses: Array.isArray(next) ? next as WorkStatus[] : [] })} optionList={workStatuses.map(stage => ({ value: stage, label: stageName(workflow, stage) ?? workStatusMeta[stage].label }))} placeholder="全部阶段" showRestTagsPopover value={value.statuses} />
      {value.mode === "project" ? <Select aria-label="负责人筛选" className="work-filters__assignee" filter onChange={next => onChange({ ...value, assigneeId: next ? String(next) : null })} optionList={peopleOptions("全部负责人")} value={value.assigneeId ?? ""} /> : null}
      <Dropdown position="bottomRight" trigger="click" render={<Dropdown.Menu>
        <div className="work-filters__more">
          <Select aria-label="类型筛选" zIndex={moreFilterLayer} onChange={next => onChange({ ...value, kind: next ? next as WorkKind : null })} optionList={[{ value: "", label: "全部类型" }, ...issueKinds.map(kind => ({ value: kind, label: kindName(workflow, kind) }))]} value={value.kind ?? ""} />
          {labelChoices.length > 0 ? <Select aria-label="标签筛选" zIndex={moreFilterLayer} filter onChange={next => onChange({ ...value, label: next ? String(next) : null })} optionList={[{ value: "", label: "全部标签" }, ...labelChoices.map(label => ({ value: label.name, label: label.group ? `${label.group} · ${label.name}` : label.name }))]} value={value.label ?? ""} /> : null}
          {labelGroups.length > 0 ? <Select aria-label="标签组筛选" zIndex={moreFilterLayer} onChange={next => onChange({ ...value, labelGroup: next ? String(next) : null })} optionList={[{ value: "", label: "全部标签组" }, ...labelGroups.map(group => ({ value: group, label: group }))]} value={value.labelGroup ?? ""} /> : null}
          <Select aria-label="严重程度筛选" zIndex={moreFilterLayer} onChange={next => onChange({ ...value, severity: next ? next as IssueSeverity : null })} optionList={[{ value: "", label: "全部严重程度" }, ...issueSeverities.map(level => ({ value: level, label: severityName(workflow, level) }))]} value={value.severity ?? ""} />
          <Select aria-label="优先级筛选" zIndex={moreFilterLayer} onChange={next => onChange({ ...value, priority: next ? next as WorkPriority : null })} optionList={[{ value: "", label: "全部优先级" }, ...issuePriorities.map(level => ({ value: level, label: priorityName(workflow, level) }))]} value={value.priority ?? ""} />
          {(modules.data ?? []).length > 0 ? <Select aria-label="模块筛选" zIndex={moreFilterLayer} filter onChange={next => onChange({ ...value, moduleId: next ? String(next) : null })} optionList={[{ value: "", label: "全部模块" }, ...(modules.data ?? []).filter(module => !module.archived || module.id === value.moduleId).map(module => ({ value: module.id, label: module.name }))]} value={value.moduleId ?? ""} /> : null}
          {(milestones.data ?? []).length > 0 ? <Select aria-label="里程碑筛选" zIndex={moreFilterLayer} filter onChange={next => onChange({ ...value, milestoneId: next ? String(next) : null })} optionList={[{ value: "", label: "全部里程碑" }, ...(milestones.data ?? []).map(milestone => ({ value: milestone.id, label: `${milestone.name} · ${milestone.dueDate}` }))]} value={value.milestoneId ?? ""} /> : null}
          <Select aria-label="父项筛选" zIndex={moreFilterLayer} onChange={next => onChange({ ...value, hasChildren: next === "yes" ? true : next === "no" ? false : null })} optionList={[{ value: "", label: "不限父子" }, { value: "yes", label: "有子项的（父项）" }, { value: "no", label: "没有子项的" }]} value={value.hasChildren === null ? "" : value.hasChildren ? "yes" : "no"} />
          <Select aria-label="当前处理人筛选" zIndex={moreFilterLayer} filter onChange={next => onChange({ ...value, handlerId: next ? String(next) : null })} optionList={peopleOptions("全部处理人")} value={value.handlerId ?? ""} />
          <Select aria-label="创建人筛选" zIndex={moreFilterLayer} filter onChange={next => onChange({ ...value, creatorId: next ? String(next) : null })} optionList={peopleOptions("全部创建人")} value={value.creatorId ?? ""} />
          <Select aria-label="日期字段" zIndex={moreFilterLayer} onChange={next => onChange({ ...value, date: next ? { field: next as ViewDateField, from: range?.from ?? null, to: range?.to ?? null } : null })}
            optionList={[{ value: "", label: "不限日期" }, ...viewDateFields.map(field => ({ value: field, label: `按${viewDateFieldLabels[field]}` }))]} value={range?.field ?? ""} />
          {range ? <DatePicker aria-label="日期范围" type="dateRange" zIndex={moreFilterLayer} density="compact"
            value={[range.from ?? "", range.to ?? ""].filter(Boolean) as string[]}
            onChange={next => {
              const [from, to] = Array.isArray(next) ? next : [];
              const nextFrom = dateText(from);
              const nextTo = dateText(to);
              onChange({ ...value, date: nextFrom || nextTo ? { field: range.field, from: nextFrom, to: nextTo } : { field: range.field, from: null, to: null } });
            }} /> : null}
          <Select aria-label="安排反馈筛选" zIndex={moreFilterLayer} onChange={next => onChange({ ...value, assignmentStatus: next ? next as WorkFilters["assignmentStatus"] : null })} optionList={[{ value: "", label: "全部安排" }, { value: "pending_ack", label: "待确认安排" }, { value: "accepted", label: "已确认安排" }, { value: "conflict", label: "安排冲突" }]} value={value.assignmentStatus ?? ""} />
          <Checkbox checked={value.overdue} onChange={event => onChange({ ...value, overdue: Boolean(event.target.checked) })}>仅承诺逾期</Checkbox>
        </div>
      </Dropdown.Menu>}><Button className="work-filters__more-button" theme="outline">更多筛选{selectedFilters.length ? ` · ${selectedFilters.length}` : ""}</Button></Dropdown>
      <div className="work-filters__quick" role="group" aria-label="快捷筛选">
        <Button aria-pressed={value.statuses.length === 0} className="work-filter-quick" data-active={value.statuses.length === 0 || undefined} onClick={() => onChange({ ...value, statuses: [] })} size="small" theme="borderless">全部</Button>
        <Button aria-pressed={value.statuses.length === openWorkStatuses.length && openWorkStatuses.every(status => value.statuses.includes(status))} className="work-filter-quick" data-active={value.statuses.length === openWorkStatuses.length && openWorkStatuses.every(status => value.statuses.includes(status)) || undefined} onClick={() => onChange({ ...value, statuses: [...openWorkStatuses] })} size="small" theme="borderless">未完成</Button>
        <Button aria-pressed={value.mode === "personal"} className="work-filter-quick" data-active={value.mode === "personal" || undefined} onClick={() => onChange({ ...value, mode: value.mode === "personal" ? "project" : "personal", assigneeId: null, includeDescendants: false })} size="small" theme="borderless">我负责的</Button>
        <Button aria-pressed={value.handlerId === me} className="work-filter-quick" data-active={value.handlerId === me || undefined} onClick={() => onChange({ ...value, handlerId: value.handlerId === me ? null : me })} size="small" theme="borderless">待我处理</Button>
        {value.mode === "personal" ? <Button aria-pressed={value.assignmentStatus === "pending_ack"} className="work-filter-quick" data-active={value.assignmentStatus === "pending_ack" || undefined} onClick={() => onChange({ ...value, assignmentStatus: "pending_ack" })} size="small" theme="borderless">待我确认</Button> : null}
        {canUseManager ? <Button aria-pressed={value.statuses.length === 1 && value.statuses[0] === "review"} className="work-filter-quick" data-active={value.statuses.length === 1 && value.statuses[0] === "review" || undefined} onClick={() => onChange({ ...value, statuses: ["review"] })} size="small" theme="borderless">待审核</Button> : null}
        <Button aria-pressed={value.overdue} className="work-filter-quick" data-active={value.overdue || undefined} onClick={() => onChange({ ...value, overdue: true })} size="small" theme="borderless">承诺逾期</Button>
        {hasFilters ? <Button className="work-filter-clear" onClick={() => onChange({ ...value, ...clearedFilters })} size="small" theme="borderless">清除筛选</Button> : null}
      </div>
    </div>
    {selectedFilters.length ? <div className="work-filters__tags" aria-label="已选筛选条件">{selectedFilters.map(filter => <Tag closable key={filter.key} onClose={filter.clear}>{filter.label}</Tag>)}</div> : null}
  </div>;
}

/** "子项 2/5": finished children of all of them, when the item has any. */
export function ChildCountTag({ item }: { item: Pick<WorkItem, "children"> }) {
  if (item.children.total === 0) return null;
  const done = item.children.closed === item.children.total;
  return <Tag className="work-child-count" color={done ? "green" : "grey"} size="small" type="ghost"><span title={`子项已结束 ${item.children.closed} 个，共 ${item.children.total} 个`}>子项 {item.children.closed}/{item.children.total}</span></Tag>;
}

/** How far each item sits under another item of the same list; the list has parents before their children. */
function nestingDepths(items: WorkItem[]): Map<string, number> {
  const depths = new Map<string, number>();
  for (const item of items) depths.set(item.id, item.parentId && depths.has(item.parentId) ? depths.get(item.parentId)! + 1 : 0);
  return depths;
}

/** What a list groups an item under, and the label of that group. */
export function workGroupOf(groupBy: ViewGroup, item: WorkItem, names: { modules?: Map<string, string>; milestones?: Map<string, string>; projects?: Map<string, string> }): { key: string; label: string; order: number } {
  switch (groupBy) {
    case "stage": return { key: item.status, label: workStatusMeta[item.status].label, order: workStatuses.indexOf(item.status) };
    case "priority": return { key: item.priority, label: item.priorityLabel, order: issuePriorities.indexOf(item.priority) };
    case "kind": return { key: item.kind, label: item.kindLabel, order: issueKinds.indexOf(item.kind) };
    case "assignee": return item.assignee ? { key: item.assignee.id, label: item.assignee.name, order: 0 } : { key: "none", label: "未分配", order: 1 };
    case "handler": return item.handler ? { key: item.handler.id, label: item.handler.name, order: 0 } : { key: "none", label: item.awaitingClaim ? "待认领" : "无处理人", order: 1 };
    case "module": return item.moduleId ? { key: item.moduleId, label: names.modules?.get(item.moduleId) ?? "模块", order: 0 } : { key: "none", label: "无模块", order: 1 };
    case "milestone": return item.milestoneId ? { key: item.milestoneId, label: names.milestones?.get(item.milestoneId) ?? "里程碑", order: 0 } : { key: "none", label: "无里程碑", order: 1 };
    case "project": return { key: item.projectId, label: names.projects?.get(item.projectId) ?? "项目", order: 0 };
    default: return { key: "all", label: "全部", order: 0 };
  }
}

/** Which rows of a list are chosen for a batch; the list offers a check box per row and one for the whole page. */
export type WorkSelection = { selected: ReadonlySet<string>; onChange: (next: Set<string>) => void };

export function WorkTable({ items, nested = false, includeDescendants, canSchedule, visibleFields, onOpenDetail, onSchedule, columns: chosen = null, groupBy = "none", names = {}, selection }: {
  items: WorkItem[];
  nested?: boolean;
  includeDescendants: boolean;
  canSchedule: boolean;
  visibleFields: WorkScenarioField[];
  onOpenDetail: (id: string, intent?: { kind: "schedule"; dates?: ScheduleDates }) => void;
  onSchedule: (item: WorkItem) => void;
  /** The view's columns; without them the list shows the scenario's usual columns. */
  columns?: ViewColumn[] | null;
  groupBy?: ViewGroup;
  names?: { modules?: Map<string, string>; milestones?: Map<string, string>; projects?: Map<string, string> };
  selection?: WorkSelection;
}) {
  const { workContext } = useWorkspace();
  // Shift held on a check box chooses every row from the last one clicked to this one.
  const shiftHeld = useRef(false);
  const lastChosen = useRef<string | null>(null);
  const [compact, setCompact] = useState(() => window.innerWidth <= 620);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 620px)");
    const change = () => setCompact(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  const projectNames = useMemo(() => names.projects ?? new Map((workContext?.projects ?? []).map(project => [project.id, project.name])), [names.projects, workContext?.projects]);
  const grouped = groupBy !== "none";
  const rows = useMemo(() => {
    if (!grouped) return items;
    const lookup = { ...names, projects: projectNames };
    return items.map((item, index) => ({ item, index, group: workGroupOf(groupBy, item, lookup) }))
      .sort((left, right) => left.group.order - right.group.order || left.group.label.localeCompare(right.group.label) || left.index - right.index)
      .map(entry => entry.item);
  }, [groupBy, grouped, items, names, projectNames]);
  const depths = useMemo(() => nested && !grouped ? nestingDepths(items) : new Map<string, number>(), [grouped, items, nested]);
  const columnFor: Record<ViewColumn, ColumnProps<WorkItem>> = useMemo(() => ({
    kind: { dataIndex: "kind", title: "类型", width: 100, render: (_kind: WorkKind, item: WorkItem) => <Tag color={item.kindColor} size="small" type="light">{item.kindLabel}</Tag> },
    status: { dataIndex: "status", title: "状态", width: 110, render: (_value: unknown, item: WorkItem) => <ItemStatusTag item={item} /> },
    assignee: { dataIndex: "assignee", title: "执行负责人", width: 140, render: (_value: unknown, item: WorkItem) => item.assignee?.name ?? "未分配" },
    handler: { dataIndex: "handler", title: "当前处理人", width: 130, render: (_value: unknown, item: WorkItem) => item.handler?.name ?? (item.awaitingClaim ? "待认领" : "—") },
    due: { dataIndex: "due", title: "截止", width: 170, render: (_value: unknown, item: WorkItem) => <DueDate item={item} showTargetDate /> },
    priority: { dataIndex: "priority", title: "优先级", width: 100, render: (_value: unknown, item: WorkItem) => <ItemPriorityTag item={item} /> },
    severity: { dataIndex: "severity", title: "严重程度", width: 100, render: (_value: unknown, item: WorkItem) => item.severity ? <Tag color={item.severityColor ?? "grey"} size="small" type="ghost">{item.severityLabel}</Tag> : "—" },
    module: { dataIndex: "moduleId", title: "模块", width: 120, render: (_value: unknown, item: WorkItem) => item.moduleId ? names.modules?.get(item.moduleId) ?? "已设置" : "—" },
    milestone: { dataIndex: "milestoneId", title: "里程碑", width: 120, render: (_value: unknown, item: WorkItem) => item.milestoneId ? names.milestones?.get(item.milestoneId) ?? "已设置" : "—" },
    labels: { dataIndex: "labels", title: "标签", width: 160, render: (_value: unknown, item: WorkItem) => <LabelTags labels={item.labels} projectId={item.projectId} /> },
    estimate: { dataIndex: "estimateHours", title: "估算", width: 90, render: (_value: unknown, item: WorkItem) => item.estimateHours === null ? "—" : `${item.estimateHours} 小时` },
    project: { dataIndex: "projectId", title: "所属项目", width: 160, render: (_value: unknown, item: WorkItem) => projectNames.get(item.projectId) ?? "—" },
    updated: { dataIndex: "updatedAt", title: "更新时间", width: 150, render: (_value: unknown, item: WorkItem) => formatDateTime(item.updatedAt) },
  }), [names.milestones, names.modules, projectNames]);
  const cancelReasonColumn: ColumnProps<WorkItem> = { dataIndex: "cancellation", title: "终止原因", width: 180, render: (_value: unknown, item: WorkItem) => cancellationText(item) };
  const showsCancellation = items.some(item => item.status === "cancelled");
  const selectColumn = useMemo<ColumnProps<WorkItem> | null>(() => {
    if (!selection) return null;
    const { selected, onChange } = selection;
    const chosenOnPage = rows.filter(item => selected.has(item.id)).length;
    const toggle = (item: WorkItem, checked: boolean) => {
      const next = new Set(selected);
      const from = lastChosen.current ? rows.findIndex(row => row.id === lastChosen.current) : -1;
      const to = rows.findIndex(row => row.id === item.id);
      const range = shiftHeld.current && from >= 0 ? rows.slice(Math.min(from, to), Math.max(from, to) + 1) : [item];
      for (const row of range) if (checked) next.add(row.id); else next.delete(row.id);
      lastChosen.current = item.id;
      onChange(next);
    };
    return {
      key: "select",
      width: 44,
      title: <Checkbox aria-label="全选当前页" checked={rows.length > 0 && chosenOnPage === rows.length} indeterminate={chosenOnPage > 0 && chosenOnPage < rows.length}
        onChange={event => onChange(event.target.checked ? new Set([...selected, ...rows.map(item => item.id)]) : new Set([...selected].filter(id => !rows.some(item => item.id === id))))} />,
      render: (_value: unknown, item: WorkItem) => <span onClickCapture={event => { shiftHeld.current = event.shiftKey; }}>
        <Checkbox aria-label={`选择 ${item.key}`} checked={selected.has(item.id)} onChange={event => toggle(item, Boolean(event.target.checked))} />
      </span>,
    };
  }, [rows, selection]);
  const columns = useMemo<ColumnProps<WorkItem>[]>(() => [
    ...(selectColumn ? [selectColumn] : []),
    {
      dataIndex: "title",
      title: "标题",
      width: 280,
      render: (_value: unknown, item: WorkItem) => {
        const depth = depths.get(item.id) ?? 0;
        return <div className="work-title-cell" style={depth ? { paddingLeft: depth * 20 } : undefined}>
          {depth ? <span aria-hidden className="work-title-cell__branch">└</span> : null}
          <Button className="work-title-button" onClick={() => onOpenDetail(item.id)} type="tertiary" theme="borderless"><span className="work-title-button__text"><IssueKey value={item.key} />{item.title}</span>{item.labels.length || item.children.total ? <span className="work-title-button__labels"><ChildCountTag item={item} /><LabelTags labels={item.labels} projectId={item.projectId} /></span> : null}</Button>
        </div>;
      },
    },
    ...(chosen
      ? chosen.map(column => columnFor[column])
      : [
        columnFor.kind, columnFor.status, columnFor.assignee,
        ...(visibleFields.includes("targetDate") || items.some(item => item.committedDueAt) ? [{ ...columnFor.due, render: (_value: unknown, item: WorkItem) => <DueDate item={item} showTargetDate={visibleFields.includes("targetDate")} /> }] : []),
        ...(visibleFields.includes("priority") ? [columnFor.priority] : []),
        ...(includeDescendants ? [columnFor.project] : []),
      ]),
    ...(showsCancellation ? [cancelReasonColumn] : []),
    // Terminated work is not scheduled; it is restored first.
    ...(canSchedule ? [{ title: "操作", width: 100, render: (_value: unknown, item: WorkItem) => item.status === "cancelled"
      ? <RestoreCancelledButton item={item} size="small" />
      : item.workflow.preset === "strict" ? <Button icon={<IconCalendarClock />} onClick={() => onSchedule(item)} size="small" theme="borderless">安排</Button> : null }] : []),
  ], [canSchedule, chosen, columnFor, depths, includeDescendants, items, onOpenDetail, onSchedule, selectColumn, visibleFields, showsCancellation]);
  const baseWidth = columns.reduce((sum, column) => sum + Number(column.width ?? 120), 0);
  if (compact) return <div className="work-compact-list">{rows.map(item => <section key={item.id}><ItemStatusTag item={item} /><WorkCard canSchedule={canSchedule} item={item} onOpenDetail={onOpenDetail} onSchedule={onSchedule} /></section>)}</div>;
  const lookup = { ...names, projects: projectNames };
  return <div className="work-view-table__scroll"><Table columns={columns} dataSource={rows} pagination={false} rowKey="id"
    {...grouped ? {
      groupBy: (item?: WorkItem) => item ? workGroupOf(groupBy, item, lookup).key : "none",
      expandAllGroupRows: true,
      renderGroupSection: (key?: string | number, group?: (string | number)[]) => {
        const sample = rows.find(item => workGroupOf(groupBy, item, lookup).key === key);
        return <strong>{sample ? workGroupOf(groupBy, sample, lookup).label : String(key)}<span className="ml-2 text-xs text-muted-foreground">{group?.length ?? 0} 项</span></strong>;
      },
    } : {}}
    scroll={{ x: `max(100%, ${baseWidth}px)`, y: "var(--yfp-table-body-max-height)" }} /></div>;
}

type BoardColumnState = { items: WorkItem[]; total: number | null; nextPage: number; loading: boolean; error: unknown | null };
type BoardColumns = Partial<Record<string, BoardColumnState>>;

function emptyColumn(): BoardColumnState {
  return { items: [], total: null, nextPage: 1, loading: false, error: null };
}

const cardDateFormatter = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });

/** Why a terminated work item was terminated, with the note given; a dash for any other. */
export function cancellationText(item: WorkItem): string {
  if (item.status !== "cancelled" || !item.cancellation?.reason) return "—";
  return `${issueCancelReasonLabels[item.cancellation.reason]}${item.cancellation.note ? `（${item.cancellation.note}）` : ""}`;
}

/**
 * Puts a terminated work item back to the backlog, asking for the reason in a dialog of its own. Project managers only;
 * the server checks again.
 */
export function RestoreCancelledButton({ item, onSaved, primary = false, size = "default" }: {
  item: WorkItem; onSaved?: (next: WorkItem) => void; primary?: boolean; size?: "small" | "default";
}) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const reasonId = useId();
  const restore = useMutation({ mutationFn: (text: string) => workApi.reopenIssue(item.id, { version: item.rowVersion, reason: text }, session.csrfToken) });
  const close = () => { if (!restore.isPending) { setOpen(false); setReason(""); setError(null); } };
  function submit() {
    const text = reason.trim();
    if (!text) return setError("请填写恢复原因。");
    restore.mutate(text, {
      onSuccess: updated => {
        setOpen(false); setReason(""); setError(null);
        queryClient.setQueryData(["issue", item.id], updated);
        invalidateWorkData(queryClient, item.projectId, item.id);
        onSaved?.(updated);
        Toast.success(`已恢复 ${item.key} 到「待规划」`);
      },
      onError: failure => setError(failure instanceof Error ? failure.message : "无法恢复，请刷新后重试"),
    });
  }
  return <>
    <Button onClick={() => setOpen(true)} size={size} theme={primary ? "solid" : "borderless"}>{primary ? "恢复到待规划" : "恢复"}</Button>
    <Modal centered closable={!restore.isPending} maskClosable={!restore.isPending} okButtonProps={{ loading: restore.isPending }} okText="确认恢复" onCancel={close} onOk={submit}
      title={`恢复 ${item.key}「${item.title}」`} visible={open} width="min(480px, calc(100vw - 32px))">
      <p className="text-sm text-muted-foreground">恢复后工作项回到「待规划」，需要重新安排。终止原因：{cancellationText(item)}。</p>
      {/* Same label and required mark as the detail page's Form fields. */}
      <label className="semi-form-field-label semi-form-field-label-left semi-form-field-label-required" htmlFor={reasonId} style={{ display: "block", marginTop: 12 }}><div className="semi-form-field-label-text">恢复原因</div></label>
      <TextArea aria-required autoFocus id={reasonId} maxCount={2000} maxLength={2000} onChange={value => { setReason(value); setError(null); }} placeholder="说明为什么恢复" rows={3} validateStatus={error ? "error" : "default"} value={reason} />
      {error ? <p className="text-sm" role="alert" style={{ color: "var(--semi-color-danger)" }}>{error}</p> : null}
    </Modal>
  </>;
}

/** A work item's labels in the colors of its project's library, with each label's description on hover. */
export function LabelTags({ projectId, labels }: { projectId: string; labels: string[] }) {
  const library = useLabelLibrary(projectId);
  const byName = new Map((library.data?.labels ?? []).map(label => [label.name.toLowerCase(), label]));
  return <>{labels.map(name => {
    const label = byName.get(name.toLowerCase());
    const hint = [label?.group, label?.description].filter(Boolean).join(" · ");
    return <Tag className="work-label" color={label?.color ?? "grey"} key={name} size="small" type="ghost"><span title={hint || undefined}>{name}</span></Tag>;
  })}</>;
}

/** Card fields chosen for a board, with the names of the project's modules and milestones. */
export type CardDisplay = { fields: CardField[]; moduleNames: Map<string, string>; milestoneNames: Map<string, string> };

export function WorkCard({ item, canSchedule = false, onOpenDetail, onSchedule, context, action, display }: {
  item: WorkItem;
  /** Without it the card shows kind, high priorities, assignee and due date as the scenario allows. */
  display?: CardDisplay;
  canSchedule?: boolean;
  onOpenDetail: (id: string, intent?: { kind: "schedule"; dates?: ScheduleDates }) => void;
  onSchedule?: (item: WorkItem) => void;
  context?: ReactNode;
  action?: ReactNode;
}) {
  const { workContext } = useWorkspace();
  const visibleFields = workContext?.projects.find(project => project.id === item.projectId)?.scenario.visibleFields;
  const due = item.committedDueAt ?? (visibleFields?.includes("targetDate") ? item.targetDate : null);
  const overdue = item.status !== "done" && item.status !== "cancelled" && Boolean(item.committedDueAt && new Date(item.committedDueAt).getTime() < Date.now());
  const canScheduleItem = canSchedule && item.workflow.preset === "strict";
  const shows = (field: CardField) => display ? display.fields.includes(field) : field === "kind" || field === "assignee" || field === "due" || field === "priority";
  // The default level (medium) and "none" stay quiet so the levels that matter stand out.
  const showPriority = display ? shows("priority") && item.priority !== "none" && item.priority !== "medium" : visibleFields?.includes("priority") && (item.priority === "urgent" || item.priority === "high");
  const moduleName = shows("module") && item.moduleId ? display?.moduleNames.get(item.moduleId) : undefined;
  const milestoneName = shows("milestone") && item.milestoneId ? display?.milestoneNames.get(item.milestoneId) : undefined;
  return <article className="work-item-card">
    <Button className="work-item-card__title" title={`${item.key} ${item.title}`} onClick={() => onOpenDetail(item.id)} type="tertiary" theme="borderless"><IssueKey value={item.key} />{item.title}</Button>
    {context}
    <div className="work-item-card__tags">
      {shows("kind") ? <Tag color={item.kindColor} size="small" type="light">{item.kindLabel}</Tag> : null}
      {shows("severity") && item.severity ? <Tag color={item.severityColor ?? "grey"} size="small" type="ghost">{item.severityLabel}</Tag> : null}
      {showPriority ? <ItemPriorityTag item={item} suffix="优先级" /> : null}
      {moduleName ? <Tag color="grey" size="small" type="ghost">{moduleName}</Tag> : null}
      {milestoneName ? <Tag color="grey" size="small" type="ghost">◆ {milestoneName}</Tag> : null}
      {shows("labels") ? <LabelTags labels={item.labels} projectId={item.projectId} /> : null}
      {shows("estimate") && item.estimateHours !== null ? <Tag color="grey" size="small" type="ghost">{item.estimateHours} 小时</Tag> : null}
      <ChildCountTag item={item} />
      {item.blockedReason ? <Tag color="red" size="small">已阻塞</Tag> : null}
      {item.assignmentStatus === "pending_ack" ? <Tag color="orange" size="small">待确认</Tag> : null}
      {shows("handler") && item.awaitingClaim ? <Tag color="amber" size="small">待认领</Tag> : null}
      {/* The handler is news only when someone other than the shown assignee holds the work. */}
      {shows("handler") && item.handler && (item.handlerId !== item.assigneeId || !shows("assignee")) ? <Tag color="violet" size="small" type="ghost">处理：{item.handler.name}</Tag> : null}
    </div>
    <div className="work-item-card__footer">
      {shows("assignee") ? <span className="work-item-card__person"><Avatar size="extra-extra-small" color={item.assignee ? "blue" : "grey"}>{item.assignee?.name.slice(0, 1) ?? "?"}</Avatar><span>{item.assignee?.name ?? "未分配"}</span></span> : <span />}
      {shows("due") && due ? <span className={`work-item-card__due${overdue ? " work-item-card__due--overdue" : ""}`} title={`${item.committedDueAt ? "承诺截止" : "目标日期"}：${item.committedDueAt ? formatDateTime(item.committedDueAt) : formatDate(item.targetDate)}`}>
        {overdue ? "逾期 · " : item.committedDueAt ? "承诺 " : "目标 "}{cardDateFormatter.format(new Date(item.committedDueAt ?? `${item.targetDate}T12:00:00`))}
      </span> : null}
    </div>
    {action || (canScheduleItem && onSchedule) ? <div className="work-item-card__action">{action ?? <Button icon={<IconCalendarClock />} onClick={() => onSchedule?.(item)} size="small" theme="borderless">安排</Button>}</div> : null}
  </article>;
}

/** One column per project status, grouped by stage; cards move by dragging or through their "移动到…" menu. */
function WorkBoard({ projectId, filters, summary, canSchedule, onOpenDetail, onSchedule, onLoadedItems, refreshNonce, swimlaneOverride = null }: {
  projectId: string;
  /** The view's board rows, over the viewer's own setting. */
  swimlaneOverride?: Swimlane | null;
  filters: WorkFilters;
  summary: WorkSummaryView | undefined;
  canSchedule: boolean;
  onOpenDetail: (id: string, intent?: { kind: "schedule"; dates?: ScheduleDates }) => void;
  onSchedule: (item: WorkItem) => void;
  onLoadedItems: (items: WorkItem[]) => void;
  refreshNonce: number;
}) {
  const queryClient = useQueryClient();
  const { session } = useWorkspace();
  const workflow = useProjectWorkflow(projectId);
  const preferences = useBoardPreferences(projectId);
  const fields = preferences.data?.fields;
  const swimlane = swimlaneOverride ?? preferences.data?.swimlane ?? null;
  const modules = useQuery({ queryKey: ["projectModules", projectId], queryFn: () => workApi.modules(projectId), enabled: Boolean(fields?.includes("module")) || swimlane === "module", staleTime: 30_000 });
  const milestones = useQuery({ queryKey: ["projectMilestones", projectId], queryFn: () => workApi.milestones(projectId), enabled: Boolean(fields?.includes("milestone")) || swimlane === "milestone", staleTime: 30_000 });
  const display = useMemo<CardDisplay | undefined>(() => fields ? {
    fields,
    moduleNames: new Map((modules.data ?? []).map(module => [module.id, module.name])),
    milestoneNames: new Map((milestones.data ?? []).map(milestone => [milestone.id, milestone.name])),
  } : undefined, [fields, milestones.data, modules.data]);
  const hiddenIds = preferences.data?.hiddenStatusIds.join(",") ?? "";
  const collapsed = new Set(preferences.data?.collapsedStatusIds ?? []);
  const statuses = useMemo<ProjectWorkflowStatusView[]>(() => {
    if (!workflow.data) return [];
    const enabled = new Set(workflow.data.stages.filter(stage => stage.enabled).map(stage => stage.stage));
    const hidden = new Set(hiddenIds.split(","));
    // A switched-off stage still shows while work sits in it, e.g. a reopened strict item back in review.
    return workflow.data.statuses.filter(status => !status.archived && !hidden.has(status.id)
      && (enabled.has(status.stage) || status.issueCount > 0)
      && (filters.statuses.length === 0 || filters.statuses.includes(status.stage))
      && (filters.statusIds.length === 0 || filters.statusIds.includes(status.id)));
  }, [filters.statuses, filters.statusIds, hiddenIds, workflow.data]);
  const setCollapsed = useMutation({
    mutationFn: ({ statusId, folded }: { statusId: string; folded: boolean }) => {
      const current = preferences.data!;
      const next = new Set(current.collapsedStatusIds);
      if (folded) next.add(statusId); else next.delete(statusId);
      return workApi.updateBoardPreferences(projectId, { fields: current.personalFields, hiddenStatusIds: current.hiddenStatusIds, collapsedStatusIds: [...next] }, session.csrfToken);
    },
    onSuccess: view => queryClient.setQueryData(["boardPreferences", projectId], view),
    onError: error => Toast.error(apiError(error, "无法保存列的折叠状态")),
  });
  const statusIds = statuses.map(status => status.id).join(",");
  const signature = `${projectId}:${workFiltersKey(filters)}:${statusIds}:${refreshNonce}`;
  const generationRef = useRef(0);
  const activeRef = useRef(0);
  const queuedRef = useRef<Array<{ status: ProjectWorkflowStatusView; page: number; generation: number; projectId: string; filters: WorkFilters }>>([]);
  const [columns, setColumns] = useState<BoardColumns>({});
  const [mobileStatus, setMobileStatus] = useState<string | null>(null);
  const mobileChosen = useRef(false);
  const pumpRef = useRef<() => void>(() => undefined);
  const [dragging, setDragging] = useState<{ item: WorkItem; options: IssueTransitionsView | null } | null>(null);
  const draggingOptions = useRef<Promise<IssueTransitionsView> | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [cardTarget, setCardTarget] = useState<{ itemId: string; after: boolean } | null>(null);
  const moves = useBoardMoves(item => invalidateWorkData(queryClient, projectId, item.id));
  const manual = filters.sort === "manual";

  const pump = useCallback(() => {
    while (activeRef.current < 3 && queuedRef.current.length) {
      const request = queuedRef.current.shift();
      if (!request) return;
      activeRef.current += 1;
      const columnFilters = { ...request.filters, statuses: [request.status.stage] };
      const requestQuery = { ...effectiveQuery(request.projectId, columnFilters, { schedule: "all", page: request.page, pageSize: 20 }), statusId: [request.status.id] };
      void queryClient.fetchQuery({
        queryKey: queryKey(request.projectId, columnFilters, { schedule: "all", page: request.page, pageSize: 20, board: true, statusId: request.status.id }),
        queryFn: () => workApi.workItems(requestQuery),
        staleTime: 0,
      }).then((result: WorkQueryResult) => {
        if (generationRef.current !== request.generation) return;
        setColumns(current => {
          const column = current[request.status.id] ?? emptyColumn();
          const ids = new Set(column.items.map(item => item.id));
          const items = [...column.items, ...result.items.filter(item => !ids.has(item.id))];
          return { ...current, [request.status.id]: { items, total: result.total, nextPage: request.page + 1, loading: false, error: null } };
        });
      }).catch(error => {
        if (generationRef.current !== request.generation) return;
        setColumns(current => ({ ...current, [request.status.id]: { ...(current[request.status.id] ?? emptyColumn()), loading: false, error } }));
      }).finally(() => {
        activeRef.current -= 1;
        pumpRef.current();
      });
    }
  }, [queryClient]);
  pumpRef.current = pump;

  const requestPage = useCallback((status: ProjectWorkflowStatusView, page: number) => {
    const generation = generationRef.current;
    setColumns(current => ({ ...current, [status.id]: { ...(current[status.id] ?? emptyColumn()), loading: true, error: null } }));
    queuedRef.current.push({ status, page, generation, projectId, filters });
    pump();
  }, [filters, projectId, pump]);

  useEffect(() => {
    generationRef.current += 1;
    queuedRef.current = [];
    const next: BoardColumns = {};
    for (const status of statuses) next[status.id] = { ...emptyColumn(), loading: true };
    setColumns(next);
    setMobileStatus(current => current && statuses.some(status => status.id === current) ? current : statuses[0]?.id ?? null);
    for (const status of statuses) queuedRef.current.push({ status, page: 1, generation: generationRef.current, projectId, filters });
    pump();
    // `signature` covers the columns, filters and refreshes; refetch only when one of them changes.
  }, [pump, signature]);
  // A phone shows one column at a time: until the person picks one, open the first column that has work in it.
  useEffect(() => {
    if (mobileChosen.current || !summary) return;
    const current = mobileStatus ? summary.byStatusId[mobileStatus] : undefined;
    if (current) return;
    const firstWithWork = statuses.find(status => (summary.byStatusId[status.id] ?? 0) > 0);
    if (firstWithWork && firstWithWork.id !== mobileStatus) setMobileStatus(firstWithWork.id);
  }, [summary, statuses, mobileStatus]);

  useEffect(() => onLoadedItems(statuses.flatMap(status => columns[status.id]?.items ?? [])), [columns, onLoadedItems, statuses]);

  const startDrag = (item: WorkItem) => {
    const request = workApi.issueTransitions(item.id);
    draggingOptions.current = request;
    setDragging({ item, options: null });
    request.then(options => setDragging(current => current?.item.id === item.id ? { item, options } : current), () => undefined);
  };
  const endDrag = () => { setDragging(null); setDropTarget(null); setCardTarget(null); draggingOptions.current = null; };
  /** Within a column in manual order: place the dragged card before or after the card it was dropped on. */
  const reorder = async (status: ProjectWorkflowStatusView, targetId: string, after: boolean) => {
    const current = dragging;
    endDrag();
    if (!current || current.item.id === targetId) return;
    const before = columns[status.id]?.items ?? [];
    const original = before.findIndex(item => item.id === current.item.id);
    const rest = before.filter(item => item.id !== current.item.id);
    const at = rest.findIndex(item => item.id === targetId) + (after ? 1 : 0);
    const place = { previousId: rest[at - 1]?.id ?? null, nextId: rest[at]?.id ?? null };
    const back = { previousId: before[original - 1]?.id ?? null, nextId: before[original + 1]?.id ?? null };
    if (place.previousId === back.previousId && place.nextId === back.nextId) return;
    setColumns(columnsNow => ({ ...columnsNow, [status.id]: { ...(columnsNow[status.id] ?? emptyColumn()), items: [...rest.slice(0, at), current.item, ...rest.slice(at)] } }));
    try {
      await workApi.reorderIssue(current.item.id, place, session.csrfToken);
      Toast.success({ duration: 8, content: <span className="inline-flex items-center gap-2">已调整顺序<Button onClick={() => {
        workApi.reorderIssue(current.item.id, back, session.csrfToken).then(() => invalidateWorkData(queryClient, projectId), error => Toast.error(apiError(error, "撤销失败，顺序可能已被调整")));
      }} size="small" theme="borderless">撤销</Button></span> });
    } catch (error) {
      Toast.error(apiError(error, "无法调整顺序，请刷新后重试"));
    }
    invalidateWorkData(queryClient, projectId);
  };
  const optionFor = (statusId: string) => dragging?.options?.version === dragging?.item.rowVersion
    ? dragging?.options?.options.find(option => option.statusId === statusId) : undefined;
  const drop = async (status: ProjectWorkflowStatusView) => {
    const current = dragging;
    const pending = draggingOptions.current;
    endDrag();
    if (!current || !pending || status.id === current.item.statusId) return;
    let options: IssueTransitionsView;
    try {
      options = await pending;
    } catch (error) {
      Toast.error(apiError(error, "无法读取可移动的状态"));
      return;
    }
    const option = options.options.find(entry => entry.statusId === status.id);
    if (!option) Toast.warning(`不能移到「${status.name}」`);
    else moves.perform(current.item, option);
  };

  const laneOf = (item: WorkItem): Lane => laneFor(swimlane!, item, display?.moduleNames ?? new Map((modules.data ?? []).map(module => [module.id, module.name])),
    new Map((milestones.data ?? []).map(milestone => [milestone.id, milestone.name])));
  /** Into another lane of the same column: the lane's field changes, and can be changed back from the notice. */
  const changeLane = async (item: WorkItem, lane: Lane) => {
    if (!swimlane || !(editableSwimlanes as readonly Swimlane[]).includes(swimlane)) {
      Toast.warning(swimlane === "assignee" ? "负责人只能通过分派改变，不能拖动" : "当前处理人随工作项的角色人员改变，不能拖动");
      return;
    }
    const field = laneField[swimlane as typeof editableSwimlanes[number]];
    const previous = laneOf(item).value;
    try {
      const updated = await workApi.updateIssue(item.id, { version: item.rowVersion, [field]: lane.value } as IssueUpdateInput, session.csrfToken);
      invalidateWorkData(queryClient, projectId, item.id);
      Toast.success({ duration: 8, content: <span className="inline-flex items-center gap-2">「{item.title}」已改为{lane.label}<Button onClick={() => {
        workApi.updateIssue(item.id, { version: updated.rowVersion, [field]: previous } as IssueUpdateInput, session.csrfToken)
          .then(() => invalidateWorkData(queryClient, projectId, item.id), error => Toast.error(apiError(error, "撤销失败，工作项可能已被修改")));
      }} size="small" theme="borderless">撤销</Button></span> });
    } catch (error) {
      Toast.error(apiError(error, "无法修改，请刷新后重试"));
    }
  };
  const dropInLane = (status: ProjectWorkflowStatusView, lane: Lane) => {
    const current = dragging;
    if (!current) return;
    if (status.id !== current.item.statusId) { void drop(status); return; }
    endDrag();
    if (laneOf(current.item).key !== lane.key) void changeLane(current.item, lane);
  };
  const renderCard = (item: WorkItem, status: ProjectWorkflowStatusView) => <div className="workbench-card" data-dragging={dragging?.item.id === item.id || undefined} draggable={!moves.saving}
    data-insert={cardTarget?.itemId === item.id ? cardTarget.after ? "after" : "before" : undefined}
    key={item.id} onDragEnd={endDrag} onDragStart={event => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", item.id); startDrag(item); }}
    onDragOver={event => {
      if (!manual || !dragging || dragging.item.statusId !== status.id || dragging.item.id === item.id) return;
      const box = event.currentTarget.getBoundingClientRect();
      setCardTarget({ itemId: item.id, after: event.clientY > box.top + box.height / 2 });
    }}
    onDrop={event => {
      if (!manual || !dragging || dragging.item.statusId !== status.id) return;
      event.preventDefault();
      event.stopPropagation();
      const box = event.currentTarget.getBoundingClientRect();
      void reorder(status, item.id, event.clientY > box.top + box.height / 2);
    }}>
    <WorkCard display={display} action={<span className="inline-flex items-center gap-1">
      {canSchedule && item.workflow.preset === "strict" ? <Button icon={<IconCalendarClock />} onClick={() => onSchedule(item)} size="small" theme="borderless">安排</Button> : null}
      <MoveMenu item={item} onClaim={() => void moves.claim(item)} onPick={option => moves.perform(item, option)} onSendBack={target => moves.sendBack(item, target)} />
    </span>} canSchedule={canSchedule} item={item} onOpenDetail={onOpenDetail} onSchedule={onSchedule} />
  </div>;

  if (workflow.isPending) return <p className="p-3 text-sm text-muted-foreground">正在加载看板…</p>;
  if (workflow.isError) return <Banner bordered description={apiError(workflow.error, "无法加载项目流程")} fullMode={false} title="看板加载失败" type="danger" />;
  const stageOf = (status: ProjectWorkflowStatusView) => stageName(workflow.data, status.stage) ?? workStatusMeta[status.stage].label;
  const countOf = (status: ProjectWorkflowStatusView) => summary?.byStatusId[status.id] ?? columns[status.id]?.total ?? null;
  return <div className="flex flex-col gap-3">
    <Select className="workbench-mobile-group" aria-label="看板状态分组" onChange={value => { mobileChosen.current = true; setMobileStatus(String(value)); }}
      optionList={statuses.map(status => ({ value: status.id, label: `${stageOf(status)} · ${status.name} · ${countOf(status) ?? "—"}` }))} value={mobileStatus ?? undefined} />
    {swimlane ? <LaneBoard columns={columns} countOf={countOf} dragging={Boolean(dragging)} dropTarget={dropTarget} laneOf={laneOf} onDragLeave={key => setDropTarget(current => current === key ? null : current)}
      onDragOver={key => setDropTarget(key)} onDrop={dropInLane} renderCard={renderCard} requestPage={requestPage} stageOf={stageOf} statuses={statuses} swimlane={swimlane} /> : null}
    {swimlane ? null : <div className="workbench-board" role="region" aria-label="工作项看板">
      {statuses.map((status, index) => {
        const column = columns[status.id] ?? emptyColumn();
        const total = countOf(status);
        const option = dragging && status.id !== dragging.item.statusId ? optionFor(status.id) : undefined;
        const dropState = !dragging || status.id === dragging.item.statusId ? undefined : !dragging.options ? "pending" : option?.available ? "allowed" : "blocked";
        // Name the stage over its first column, unless that column alone already says it.
        const firstOfStage = index === 0 || statuses[index - 1]!.stage !== status.stage;
        const stageAlone = firstOfStage && statuses[index + 1]?.stage !== status.stage && stageOf(status) === status.name;
        const overLimit = status.wipLimit !== null && total !== null && total > status.wipLimit;
        return <section aria-label={`${stageOf(status)} · ${status.name}`} className="workbench-column" data-collapsed={collapsed.has(status.id) || undefined} data-drop={dropState} data-drop-over={dropTarget === status.id || undefined}
          data-over-limit={overLimit || undefined}
          data-mobile-active={mobileStatus === status.id} key={status.id} title={dropState === "blocked" ? option?.reason ?? `不能移到「${status.name}」` : undefined}
          onDragLeave={() => setDropTarget(current => current === status.id ? null : current)}
          onDragOver={event => { if (!dragging) return; event.preventDefault(); setDropTarget(status.id); }}
          onDrop={event => { event.preventDefault(); void drop(status); }}>
          <header className="workbench-column__header">
            <span className="workbench-column__title">
              {firstOfStage && !stageAlone ? <span className="workbench-column__stage">{stageOf(status)}</span> : null}
              <Tag color={status.color} size="small" type="light">{status.name}</Tag>
            </span>
            <span className="inline-flex items-center gap-1" title={status.wipLimit ? `在制品上限 ${status.wipLimit}${overLimit ? "，已超出" : ""}` : undefined}>
              {total === null ? "统计加载中" : status.wipLimit ? `${total} / ${status.wipLimit}` : `${total} 项`}
              {preferences.data ? <Button aria-label={collapsed.has(status.id) ? `展开 ${status.name}` : `折叠 ${status.name}`} disabled={setCollapsed.isPending}
                icon={collapsed.has(status.id) ? <IconChevronRight /> : <IconChevronLeft />} onClick={() => setCollapsed.mutate({ statusId: status.id, folded: !collapsed.has(status.id) })}
                size="small" theme="borderless" type="tertiary" /> : null}
            </span>
          </header>
          {collapsed.has(status.id) ? null : <><div className="workbench-column__cards">{column.items.map(item => renderCard(item, status))}</div>
          {column.error ? <Banner bordered description={<div className="flex flex-wrap items-center gap-2"><span>{apiError(column.error, "无法加载该状态的工作项")}</span><Button onClick={() => requestPage(status, column.nextPage)} size="small" theme="outline">重试</Button></div>} fullMode={false} title="此列加载失败" type="danger" /> : null}
          {column.loading ? <p className="p-3 text-xs text-muted-foreground">正在加载…</p> : null}
          {!column.loading && column.total !== null && column.items.length < column.total ? <Button onClick={() => requestPage(status, column.nextPage)} theme="borderless">加载更多（已加载 {column.items.length} / {column.total}）</Button> : null}
          {!column.loading && !column.error && column.items.length === 0 && column.total === 0 ? <p className="p-3 text-sm text-muted-foreground">此状态暂无工作项。</p> : null}
          </>}
        </section>;
      })}
    </div>}
    {moves.reasonDialog}
  </div>;
}

type Lane = { key: string; label: string; value: string | null; order: number };
const laneField = { priority: "priority", kind: "kind", module: "moduleId", milestone: "milestoneId" } as const;

/** The lane a card sits in when the board is grouped by `swimlane`; `value` is what the lane's field is set to. */
function laneFor(swimlane: Swimlane, item: WorkItem, moduleNames: Map<string, string>, milestoneNames: Map<string, string>): Lane {
  switch (swimlane) {
    case "priority": return { key: item.priority, label: item.priorityLabel, value: item.priority, order: issuePriorities.indexOf(item.priority) };
    case "kind": return { key: item.kind, label: item.kindLabel, value: item.kind, order: issueKinds.indexOf(item.kind) };
    case "module": return item.moduleId ? { key: item.moduleId, label: moduleNames.get(item.moduleId) ?? "模块", value: item.moduleId, order: 0 } : { key: "none", label: "无模块", value: null, order: 1 };
    case "milestone": return item.milestoneId ? { key: item.milestoneId, label: milestoneNames.get(item.milestoneId) ?? "里程碑", value: item.milestoneId, order: 0 } : { key: "none", label: "无里程碑", value: null, order: 1 };
    case "assignee": return item.assignee ? { key: item.assignee.id, label: item.assignee.name, value: item.assignee.id, order: 0 } : { key: "none", label: "未分配", value: null, order: 1 };
    case "handler": return item.handler ? { key: item.handler.id, label: item.handler.name, value: item.handler.id, order: 0 }
      : item.awaitingClaim ? { key: "claim", label: "待认领", value: null, order: 1 } : { key: "none", label: "无处理人", value: null, order: 2 };
  }
}

/** The board as rows of lanes: column headers once, then each lane across every column; loading more stays per column. */
function LaneBoard({ statuses, columns, swimlane, laneOf, stageOf, countOf, renderCard, requestPage, dragging, dropTarget, onDragOver, onDragLeave, onDrop }: {
  statuses: ProjectWorkflowStatusView[]; columns: BoardColumns; swimlane: Swimlane; laneOf: (item: WorkItem) => Lane;
  stageOf: (status: ProjectWorkflowStatusView) => string; countOf: (status: ProjectWorkflowStatusView) => number | null;
  renderCard: (item: WorkItem, status: ProjectWorkflowStatusView) => ReactNode; requestPage: (status: ProjectWorkflowStatusView, page: number) => void;
  dragging: boolean; dropTarget: string | null; onDragOver: (key: string) => void; onDragLeave: (key: string) => void;
  onDrop: (status: ProjectWorkflowStatusView, lane: Lane) => void;
}) {
  const lanes = new Map<string, Lane & { count: number }>();
  for (const status of statuses) for (const item of columns[status.id]?.items ?? []) {
    const lane = laneOf(item);
    lanes.set(lane.key, { ...lane, count: (lanes.get(lane.key)?.count ?? 0) + 1 });
  }
  const ordered = [...lanes.values()].sort((left, right) => left.order - right.order || left.label.localeCompare(right.label));
  return <div className="workbench-lanes" role="region" aria-label={`工作项看板，按${swimlaneLabels[swimlane]}分组`} style={{ gridTemplateColumns: `repeat(${statuses.length}, minmax(220px, 1fr))` }}>
    {statuses.map((status, index) => {
      const total = countOf(status);
      const firstOfStage = index === 0 || statuses[index - 1]!.stage !== status.stage;
      const stageAlone = firstOfStage && statuses[index + 1]?.stage !== status.stage && stageOf(status) === status.name;
      const overLimit = status.wipLimit !== null && total !== null && total > status.wipLimit;
      return <header className="workbench-column__header workbench-lanes__header" data-over-limit={overLimit || undefined} key={status.id}>
        <span className="workbench-column__title">
          {firstOfStage && !stageAlone ? <span className="workbench-column__stage">{stageOf(status)}</span> : null}
          <Tag color={status.color} size="small" type="light">{status.name}</Tag>
        </span>
        <span title={status.wipLimit ? `在制品上限 ${status.wipLimit}${overLimit ? "，已超出" : ""}` : undefined}>
          {total === null ? "—" : status.wipLimit ? `${total} / ${status.wipLimit}` : `${total} 项`}
        </span>
      </header>;
    })}
    {ordered.length === 0 ? <p className="workbench-lanes__label text-sm text-muted-foreground">暂无工作项。</p> : null}
    {ordered.map(lane => <Fragment key={lane.key}>
      <div className="workbench-lanes__label">{lane.label}<span className="text-xs text-muted-foreground">{lane.count} 项</span></div>
      {statuses.map(status => {
        const key = `${status.id}:${lane.key}`;
        return <div className="workbench-lanes__cell" data-drop-over={dropTarget === key || undefined} key={key}
          onDragLeave={() => onDragLeave(key)} onDragOver={event => { if (!dragging) return; event.preventDefault(); onDragOver(key); }}
          onDrop={event => { event.preventDefault(); onDrop(status, lane); }}>
          {(columns[status.id]?.items ?? []).filter(item => laneOf(item).key === lane.key).map(item => renderCard(item, status))}
        </div>;
      })}
    </Fragment>)}
    {statuses.map(status => {
      const column = columns[status.id];
      return <div className="workbench-lanes__footer" key={status.id}>
        {column?.loading ? <p className="text-xs text-muted-foreground">正在加载…</p> : null}
        {column && !column.loading && column.total !== null && column.items.length < column.total
          ? <Button onClick={() => requestPage(status, column.nextPage)} size="small" theme="borderless">加载更多（{column.items.length} / {column.total}）</Button> : null}
      </div>;
    })}
  </div>;
}

type ScheduleFormValues = { personId?: string; weekStart?: string; plannedStart?: Date | string | null; plannedEnd?: Date | string | null; dueAt?: string; hours?: string; rationale?: string };

export function ScheduleProposalSurface({ item, people, canApprove, initialDates, onDone }: {
  item: WorkItem;
  people: WorkPerson[];
  canApprove: boolean;
  initialDates?: ScheduleDates;
  onDone?: () => void;
}) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<ScheduleProposal | null>(null);
  const [dirty, setDirty] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmedVersion, setConfirmedVersion] = useState(item.rowVersion);
  const [initialValues] = useState<ScheduleFormValues>(() => {
    const start = initialDates?.start ?? item.plannedStart ?? "";
    return {
      personId: item.assigneeId ?? undefined,
      weekStart: start ? mondayFor(new Date(`${start}T12:00:00`)) : mondayFor(),
      plannedStart: start || undefined,
      plannedEnd: initialDates?.end ?? item.plannedEnd ?? undefined,
      hours: item.estimateHours === null ? "" : String(item.estimateHours),
      dueAt: "",
      rationale: "",
    };
  });
  const [values, setValues] = useState(initialValues);
  const markClean = usePanelDraft(`schedule:${item.id}`, dirty);
  const weekStart = values.weekStart ?? "";
  const validWeek = /^\d{4}-\d{2}-\d{2}$/.test(weekStart) && new Date(`${weekStart}T12:00:00`).getDay() === 1;
  const capacity = useQuery({
    queryKey: ["capacity", item.projectId, weekStart],
    queryFn: () => api.capacity(item.projectId, weekStart),
    enabled: item.workflow.preset === "strict" && validWeek && !proposal,
  });
  const selectedCapacity = capacity.data?.find(entry => entry.person.id === values.personId);
  const missing = [
    !item.body.trim() ? "说明" : null,
    item.estimateHours === null || item.estimateHours <= 0 ? "估算工时" : null,
    !item.acceptance.trim() ? "验收标准" : null,
  ].filter((field): field is string => field !== null);
  const allowedStatus = item.status !== "triage" && item.status !== "done" && item.status !== "cancelled";
  const changed = confirmedVersion !== item.rowVersion;
  if (item.workflow.preset !== "strict") {
    return <section className="work-schedule-surface"><Banner bordered closeIcon={null} description="简洁协作不使用容量或工时提案。请返回工作项详情，由项目管理者直接分派，再由实际负责人确认、开始并完成。" fullMode={false} title="此工作项固定为简洁协作流程" type="info" /><Button onClick={onDone} theme="outline">返回详情</Button></section>;
  }

  function submit(input: ScheduleFormValues) {
    if (submitting) return;
    if (!allowedStatus || missing.length || changed) return setError("请先核对最新工作项并补齐交付信息。");
    const plannedStart = dateValue(input.plannedStart);
    const plannedEnd = dateValue(input.plannedEnd);
    const dueAt = input.dueAt ?? "";
    const hours = Number(input.hours);
    const rationale = String(input.rationale ?? "").trim();
    if (!validWeek) return setError("容量周必须从周一开始。");
    if (!plannedStart || !plannedEnd || plannedEnd < plannedStart) return setError("请填写有效的计划开始和结束日期。");
    if (!input.personId || !dueAt || !Number.isFinite(hours) || hours <= 0) return setError("请指定负责人、承诺截止时间和大于 0 的计划工时。");
    if (!rationale) return setError("请说明安排理由。");
    setError(null);
    setSubmitting(true);
    void workApi.createScheduleProposal(item.projectId, {
      issueId: item.id, personId: input.personId, weekStart, hours,
      dueAt: toShanghaiIso(dueAt), plannedStart, plannedEnd, rationale,
    }, session.csrfToken).then(created => {
      setProposal(created);
      void queryClient.invalidateQueries({ queryKey: ["proposals", item.projectId] });
      setDirty(false);
      markClean();
    }).catch(reason => setError(apiError(reason, "无法生成安排提案"))).finally(() => setSubmitting(false));
  }

  function approve() {
    if (!proposal || submitting) return;
    setError(null);
    setSubmitting(true);
    void workApi.approveSchedule(proposal.id, { version: proposal.version, contentHash: proposal.contentHash }, session.csrfToken).then(() => {
      invalidateWorkData(queryClient, item.projectId, item.id);
      setDirty(false);
      markClean();
      setProposal(null);
      onDone?.();
    }).catch(reason => setError(apiError(reason, "审批安排提案失败"))).finally(() => setSubmitting(false));
  }

  return <section className="work-schedule-surface">
    {proposal ? <div className="flex flex-col gap-4">
      <Banner bordered closeIcon={null} description="审批会重新核对工作项版本、容量与资格；成员接受后才形成正式承诺。" fullMode={false} title="核对安排提案" type="info" />
      <dl className="work-plan-dates">
        <div><dt>负责人</dt><dd>{proposal.content.personName}</dd></div>
        <div><dt>容量周</dt><dd>{proposal.content.weekStart}</dd></div>
        <div><dt>计划区间</dt><dd>{formatDate(proposal.content.plannedStart)} — {formatDate(proposal.content.plannedEnd)}</dd></div>
        <div><dt>承诺截止</dt><dd>{formatDateTime(proposal.content.dueAt)}</dd></div>
        <div><dt>计划工时 / 可用容量</dt><dd>{formatHours(proposal.content.hours)} / {formatHours(proposal.content.capacityRemaining)}{proposal.content.capacityKnown === false ? "（按每周默认工时估算）" : ""}</dd></div>
      </dl>
      {proposal.content.overCapacityHours ? <Banner bordered closeIcon={null} description={`计划工时超出本周剩余容量 ${formatHours(proposal.content.overCapacityHours)}，仍可批准；请确认这是有意加急。`} fullMode={false} title="超出容量" type="warning" /> : null}
      <p className="whitespace-pre-wrap text-sm">{proposal.content.rationale}</p>
      {error ? <Banner bordered description={error} fullMode={false} title="无法处理安排" type="danger" /> : null}
      <div className="flex flex-wrap gap-2">
        {canApprove ? <Button disabled={submitting} loading={submitting} onClick={approve}>审批并应用</Button> : <span>等待有权管理者审批。</span>}
        <Button disabled={submitting} onClick={onDone} theme="outline">返回详情</Button>
      </div>
    </div> : <Form<ScheduleFormValues> autoScrollToError onSubmitFail={focusFirstInvalidField} initValues={initialValues} onValueChange={next => { setValues({ ...next }); setDirty(true); }} onSubmit={submit}><Banner bordered closeIcon={null} description="先生成提案，核对后批准，再由成员确认；不会自动派单。" fullMode={false} title="安排执行" type="info" />
    {!allowedStatus ? <Banner closeIcon={null} fullMode={false} title="当前状态不能安排" description="待分诊或已结束的工作项不能直接安排。" type="warning" /> : null}
    {missing.length ? <Banner closeIcon={null} fullMode={false} title="安排信息尚不完整" description={`返回详情编辑，补齐：${missing.join("、")}。`} type="warning" /> : null}
    {changed ? <Banner closeIcon={null} fullMode={false} title="工作项已更新" description={<><p>请先返回详情核对最新事实；当前安排输入仍保留。</p><Button onClick={() => setConfirmedVersion(item.rowVersion)} theme="borderless">已核对最新工作项</Button></>} type="warning" /> : null}
    <div className="grid gap-4 sm:grid-cols-2">
      <Form.Select field="personId" filter label="负责人" optionList={people.filter(person => person.active).map(person => ({ value: person.id, label: person.name }))} rules={[{ required: true, message: "请选择负责人。" }]} />
      <Form.Input field="weekStart" label="容量周（周一）" type="date" rules={[{ required: true, message: "请选择容量周。" }]} />
    </div>
    {validWeek && values.personId ? capacity.isPending ? <LoadingPanel rows={1} /> : capacity.isError ? <ErrorPanel error={capacity.error} onRetry={() => capacity.refetch()} title="无法加载容量" /> : <p className="text-sm">{capacityHint(selectedCapacity, Number(values.hours))}<Button theme="borderless" size="small" onClick={() => void capacity.refetch()}>刷新容量</Button></p> : null}
    <div className="grid gap-4 sm:grid-cols-2">
      <Form.DatePicker field="plannedStart" format="yyyy-MM-dd" label="计划开始" rules={[{ required: true, message: "请选择计划开始。" }]} />
      <Form.DatePicker field="plannedEnd" format="yyyy-MM-dd" label="计划结束" rules={[{ required: true, message: "请选择计划结束。" }]} />
      <Form.Input field="dueAt" type="datetime-local" label="提案承诺截止（上海时间）" rules={[{ required: true, message: "请选择承诺截止。" }]} />
      <Form.Input allowEmptyString field="hours" label="计划工时" min="0" step="0.5" type="number" />
    </div>
    <Form.TextArea field="rationale" label="安排理由" maxLength={4000} rows={3} rules={[{ required: true, message: "请填写安排理由。" }]} />
    {error ? <Banner bordered description={error} fullMode={false} title="无法生成提案" type="danger" /> : null}
    <div className="flex gap-2">
      <Button disabled={!allowedStatus || missing.length > 0 || changed || submitting} htmlType="submit" loading={submitting}>生成安排提案</Button>
      <Button disabled={submitting} onClick={onDone} theme="outline">返回详情</Button>
    </div></Form>}
  </section>;
}

export function WorkSurface({ projectId, value, onChange, canUseManager, canIncludeDescendants, canSchedule, visibleFields, people, onOpenDetail, onLoadedItems }: {
  projectId: string;
  value: WorkUrlState;
  onChange: (next: WorkUrlState) => void;
  canUseManager: boolean;
  canIncludeDescendants: boolean;
  canSchedule: boolean;
  visibleFields: WorkScenarioField[];
  people: WorkPerson[];
  onOpenDetail: (id: string, intent?: { kind: "schedule"; dates?: ScheduleDates }) => void;
  onLoadedItems: (items: WorkItem[]) => void;
}) {
  const queryClient = useQueryClient();
  const workflow = useProjectWorkflow(projectId);
  const boardPreferences = useBoardPreferences(value.view === "board" ? projectId : null);
  const [boardSettingsOpen, setBoardSettingsOpen] = useState(false);
  const { session } = useWorkspace();
  const setSwimlane = useMutation({
    mutationFn: (swimlane: Swimlane | null) => {
      const current = boardPreferences.data!;
      return workApi.updateBoardPreferences(projectId, { fields: current.personalFields, hiddenStatusIds: current.hiddenStatusIds, collapsedStatusIds: current.collapsedStatusIds, swimlane }, session.csrfToken);
    },
    onSuccess: view => queryClient.setQueryData(["boardPreferences", projectId], view),
    onError: error => Toast.error(apiError(error, "无法保存泳道设置")),
  });
  const boardRefresh = useQuery({ queryKey: ["work-board-refresh"], queryFn: () => 0, initialData: 0, staleTime: Infinity });
  const [refreshNonce, setRefreshNonce] = useState(0);
  const filters: WorkFilters = value;
  const summary = useQuery({ queryKey: ["work-summary", projectId, workFiltersKey(filters)], queryFn: () => workApi.workSummary(effectiveQuery(projectId, filters, { schedule: "all" })), enabled: Boolean(projectId) });
  const table = useQuery({ queryKey: queryKey(projectId, filters, { schedule: "all", page: value.page, pageSize: 50, nested: value.nested }), queryFn: () => workApi.workItems({ ...effectiveQuery(projectId, filters, { schedule: "all", page: value.page, pageSize: 50 }), nested: value.nested }), enabled: value.view === "table" && Boolean(projectId) });
  const scheduled = useQuery({ queryKey: queryKey(projectId, filters, { schedule: "scheduled", page: value.page, pageSize: 50, windowStart: value.windowStart, windowEnd: value.windowEnd }), queryFn: () => workApi.workItems(effectiveQuery(projectId, filters, { schedule: "scheduled", page: value.page, pageSize: 50, windowStart: value.windowStart, windowEnd: value.windowEnd })), enabled: value.view === "gantt" && Boolean(projectId) });
  const ganttMilestones = useQuery({ queryKey: ["projectMilestones", projectId], queryFn: () => workApi.milestones(projectId), enabled: value.view === "gantt" && Boolean(projectId), staleTime: 30_000 });
  const [unscheduledPage, setUnscheduledPage] = useState(1);
  const needsNames = value.view === "table" && (value.groupBy === "module" || value.groupBy === "milestone" || Boolean(value.columns?.some(column => column === "module" || column === "milestone")));
  const tableModules = useQuery({ queryKey: ["projectModules", projectId], queryFn: () => workApi.modules(projectId), enabled: needsNames, staleTime: 30_000 });
  const tableMilestones = useQuery({ queryKey: ["projectMilestones", projectId], queryFn: () => workApi.milestones(projectId), enabled: needsNames, staleTime: 30_000 });
  const tableNames = useMemo(() => ({
    modules: new Map((tableModules.data ?? []).map(module => [module.id, module.name])),
    milestones: new Map((tableMilestones.data ?? []).map(milestone => [milestone.id, milestone.name])),
  }), [tableMilestones.data, tableModules.data]);
  const unscheduled = useQuery({ queryKey: queryKey(projectId, filters, { schedule: "unscheduled", page: unscheduledPage, pageSize: 50 }), queryFn: () => workApi.workItems(effectiveQuery(projectId, filters, { schedule: "unscheduled", page: unscheduledPage, pageSize: 50 })), enabled: value.view === "gantt" && Boolean(projectId) });

  useEffect(() => setUnscheduledPage(1), [projectId, workFiltersKey(filters)]);
  useEffect(() => { if (table.data) onLoadedItems(table.data.items); }, [onLoadedItems, table.data]);
  useEffect(() => { if (value.view === "gantt" && scheduled.data) onLoadedItems([...scheduled.data.items, ...unscheduled.data?.items ?? []]); }, [onLoadedItems, scheduled.data, unscheduled.data, value.view]);
  useEffect(() => {
    if (value.view === "gantt" && scheduled.data && value.page > Math.max(1, Math.ceil(scheduled.data.total / 50))) {
      onChange({ ...value, page: Math.max(1, Math.ceil(scheduled.data.total / 50)) });
    }
  }, [onChange, scheduled.data, value]);

  // Chosen rows belong to the page they were chosen on; another page, filter or project starts afresh.
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [batchOutcome, setBatchOutcome] = useState<BatchOutcome | null>(null);
  const pageKey = `${projectId}:${workFiltersKey(filters)}:${value.page}:${value.view}`;
  useEffect(() => { setSelected(new Set()); }, [pageKey]);
  const selectedItems = useMemo(() => (table.data?.items ?? []).filter(item => selected.has(item.id)), [selected, table.data]);
  const selection = useMemo<WorkSelection>(() => ({ selected, onChange: setSelected }), [selected]);

  const updateFilters = useCallback((next: WorkFilters) => onChange({ ...value, ...next, page: 1 }), [onChange, value]);
  const schedule = useCallback((item: WorkItem) => onOpenDetail(item.id, { kind: "schedule", dates: item.plannedStart && item.plannedEnd ? { start: item.plannedStart, end: item.plannedEnd } : undefined }), [onOpenDetail]);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["work-items", projectId] });
    void queryClient.invalidateQueries({ queryKey: ["work-summary", projectId] });
    setRefreshNonce(current => current + 1);
  };
  const scopeLabel = value.mode === "project" ? value.includeDescendants ? "含获授权子项目" : "项目全部" : "我负责的";

  return <section className="workbench-surface">
    <div className="work-view-toolbar">
      <div className="work-view-toolbar__main">
        <div className="work-view-tabs" role="group" aria-label="工作项视图">
          <Button aria-pressed={value.view === "table"} className="work-view-tab" data-active={value.view === "table" || undefined} onClick={() => onChange({ ...value, view: "table", page: 1 })} theme="borderless">列表</Button>
          <Button aria-pressed={value.view === "board"} className="work-view-tab" data-active={value.view === "board" || undefined} onClick={() => onChange({ ...value, view: "board", page: 1 })} theme="borderless">看板</Button>
          <Button aria-pressed={value.view === "gantt"} className="work-view-tab" data-active={value.view === "gantt" || undefined} onClick={() => onChange({ ...value, view: "gantt", page: 1 })} theme="borderless">排期</Button>
        </div>
        {value.view === "board" && workflow.data && boardPreferences.data ? <Button onClick={() => setBoardSettingsOpen(true)} size="small" theme="borderless">卡片配置</Button> : null}
        {value.view === "board" && boardPreferences.data ? <Select aria-label="泳道" disabled={setSwimlane.isPending} onChange={next => {
          const lane = next ? next as Swimlane : null;
          // A view's own lanes change with the view; otherwise the choice is the viewer's board setting.
          if (value.swimlane) onChange({ ...value, swimlane: lane });
          else setSwimlane.mutate(lane);
        }} size="small"
          optionList={[{ value: "", label: "不分泳道" }, ...swimlanes.map(lane => ({ value: lane, label: `按${swimlaneLabels[lane]}分泳道` }))]} value={value.swimlane ?? boardPreferences.data.swimlane ?? ""} /> : null}
        {value.view !== "gantt" ? <Select aria-label="排序" className="work-view-sort" onChange={next => onChange({ ...value, sort: next as ViewSort, page: 1 })}
          optionList={viewSorts.map(sort => ({ value: sort, label: viewSortLabels[sort] }))} size="small" value={value.sort} /> : null}
        {value.view === "table" ? <Select aria-label="分组" className="work-view-sort" onChange={next => onChange({ ...value, groupBy: next as ViewGroup, page: 1 })}
          optionList={viewGroups.filter(group => group !== "project" || value.includeDescendants).map(group => ({ value: group, label: group === "none" ? "不分组" : `按${viewGroupLabels[group]}分组` }))} size="small" value={value.groupBy} /> : null}
        {value.view === "table" ? <Select aria-label="父子显示" className="work-view-sort" onChange={next => onChange({ ...value, nested: next === "nested", page: 1 })}
          optionList={[{ value: "flat", label: "平铺" }, { value: "nested", label: "按父子缩进" }]} size="small" value={value.nested ? "nested" : "flat"} /> : null}
        <div className="work-view-toolbar__facts" aria-live="polite">
          <span>{scopeLabel}</span>
          {summary.isError ? <Button onClick={() => void summary.refetch()} size="small" theme="borderless">统计加载失败，重试</Button> : <span>{summary.data ? `共 ${summary.data.total} 项` : "正在统计…"}</span>}
        </div>
      </div>
      <Button icon={<IconRefresh />} loading={summary.isFetching || table.isFetching || scheduled.isFetching || unscheduled.isFetching} onClick={refresh} theme="borderless">刷新</Button>
    </div>
    <FilterControls canIncludeDescendants={canIncludeDescendants} canUseManager={canUseManager} onChange={updateFilters} people={people} value={filters} workflow={workflow.data} />
    <div className="work-view-content">
      {value.view === "table" ? table.isPending ? <LoadingPanel rows={5} /> : table.isError ? <ErrorPanel error={table.error} onRetry={() => table.refetch()} title="无法加载工作项列表" /> : <>{table.data.items.length === 0 ? <div className="work-empty">没有符合当前筛选条件的工作项。可清除筛选或改变范围。</div> : <WorkTable key={`${projectId}:${workFiltersKey(filters)}:${value.page}`} selection={selection} canSchedule={canSchedule} columns={value.columns} groupBy={value.groupBy} names={tableNames} nested={value.nested} includeDescendants={value.includeDescendants} items={table.data.items} onOpenDetail={onOpenDetail} onSchedule={schedule} visibleFields={visibleFields} />}{table.data.total > 0 ? <div className="work-pagination"><Pagination currentPage={value.page} onPageChange={page => onChange({ ...value, page })} pageSize={50} showQuickJumper showTotal total={table.data.total} /></div> : null}{table.data.items.length === 0 && table.data.total > 0 ? <Banner bordered description="当前页已超出可用范围；请返回最后一个有效页。" fullMode={false} title="当前页无结果" type="warning" /> : null}</> : null}
      {value.view === "table" && batchOutcome ? <WorkBatchOutcome onClose={() => setBatchOutcome(null)} outcome={batchOutcome} /> : null}
      {value.view === "table" && selectedItems.length > 0 ? <WorkBatchBar items={selectedItems} onClear={() => setSelected(new Set())} onDone={(outcome, failedIds) => {
        setBatchOutcome(outcome);
        setSelected(new Set(failedIds));
        invalidateWorkData(queryClient, projectId);
      }} people={people} projectId={projectId} /> : null}
      {value.view === "board" ? <WorkBoard canSchedule={canSchedule} filters={filters} swimlaneOverride={value.swimlane} onLoadedItems={onLoadedItems} onOpenDetail={onOpenDetail} onSchedule={schedule} projectId={projectId} refreshNonce={refreshNonce + (boardRefresh.data ?? 0)} summary={summary.data} /> : null}
      {boardSettingsOpen && workflow.data && boardPreferences.data ? <BoardSettingsDialog onClose={() => setBoardSettingsOpen(false)} preferences={boardPreferences.data} projectId={projectId} workflow={workflow.data} /> : null}
      {value.view === "gantt" ? (
        scheduled.isPending || unscheduled.isPending ? <LoadingPanel rows={5} /> : scheduled.isError || unscheduled.isError ? <ErrorPanel error={scheduled.error ?? unscheduled.error} onRetry={() => { void scheduled.refetch(); void unscheduled.refetch(); }} title="无法加载排期" /> : <GanttView
          canSchedule={canSchedule}
          earliestPlannedStart={summary.data?.earliestPlannedStart ?? null}
          milestones={ganttMilestones.data}
          onOpenDetail={onOpenDetail}
          onSchedule={schedule}
          onScheduledPageChange={page => onChange({ ...value, page })}
          onToday={() => {
            const today = new Date();
            const end = new Date(today);
            end.setDate(end.getDate() + (value.scale === "month" ? 30 : 13));
            onChange({ ...value, page: 1, windowStart: dateValue(today) ?? value.windowStart, windowEnd: dateValue(end) ?? value.windowEnd });
          }}
          onUnscheduledPageChange={setUnscheduledPage}
          onWindowChange={(windowStart, windowEnd, scale) => onChange({ ...value, page: 1, windowStart, windowEnd, scale })}
          scale={value.scale}
          scheduled={scheduled.data}
          scheduledPage={value.page}
          unscheduled={unscheduled.data}
          unscheduledPage={unscheduledPage}
          window={{ start: value.windowStart, end: value.windowEnd }}
        />
      ) : null}
    </div>
  </section>;
}

/** What the schedule form says about the chosen person's week: remaining hours, any overrun, or the estimate used. */
function capacityHint(capacity: { known: boolean; remainingHours: number | null; allocatedHours: number; defaultGrossHours: number } | undefined, hours: number): string {
  if (!capacity) return "";
  const remaining = capacity.known && capacity.remainingHours !== null ? capacity.remainingHours : capacity.defaultGrossHours - capacity.allocatedHours;
  const basis = capacity.known ? `本周剩余 ${formatHours(remaining)}` : `容量未填写或已过期，按每周 ${formatHours(capacity.defaultGrossHours)} 估算剩余 ${formatHours(remaining)}`;
  const over = Number.isFinite(hours) && hours > remaining ? `；超出 ${formatHours(hours - remaining)}，可以提交，审批人会看到提示` : "";
  return `${basis}${over}。容量只作参考，不阻止安排。`;
}
