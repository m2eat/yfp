import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Dropdown, Modal, Popover, SideSheet, Tag, Toast, Tooltip } from "@douyinfe/semi-ui";
import {
  IconAlertTriangle, IconCalendarClock, IconArrowLeft, IconChevronDown, IconChevronLeft, IconChevronRight, IconComment, IconCopy, IconLink, IconMore,
} from "@douyinfe/semi-icons";
import { issueCancelReasonLabels, workScenarioDefaults, type IssueActivityView, type IssueRole, type IssueTimelineView, type WorkScenario } from "@yfp/contracts";

import { formatStay, IssueStageBar } from "@/components/issue-stage-bar";
import { CopyDialog, FeishuMuteButton, FreezeDialog, FrozenBanner, MoveDialog, NudgeButton, WatchButton } from "@/components/issue-lifecycle";
import { IssueChildren } from "@/components/issue-children";
import { IssueDeliverables } from "@/components/issue-deliverables";
import { IssueActivityLog } from "@/components/issue-activity";
import { ReminderDialog } from "@/components/project-integrations";
import { ErrorPanel, IssueKey, LoadingPanel } from "@/components/states";
import { ThreadPanel, type ThreadEvent } from "@/components/thread-panel";
import { invalidateWorkData, LabelTags, RestoreCancelledButton, ScheduleProposalSurface, workStatusMeta } from "@/components/work-view";
import { useWorkspace } from "@/components/workspace";
import { type DetailIntent, useWorkspacePanel } from "@/components/workspace-panel";
import { useBoardMoves } from "@/components/board-moves";
import { formatDate, formatDateTime, formatHours } from "@/lib/format";
import { getTaskDetailSlots, isTaskDetailSlotKey } from "@/lib/ui-contributions";
import { parseWorkUrlState } from "@/lib/work-query";
import { kindChoices, priorityChoices, roleName, severityChoices, useProjectWorkflow } from "@/lib/work-workflow";
import { type WorkItem, workApi } from "@/lib/work-api";
import {
  AssignmentResponse, BlockDialog, DependencyDialog, NextStepGate, ReturnOrReopenDialog, SimpleAssignButton, StatusActions, UnblockButton,
  WorkflowMigrationDialog, needsWorkflowMigration, nextSteps, optionLabel, useIssueTransitions, useLifecycleSteps,
} from "./actions";
import { DateEditor, HoursEditor, MarkdownSection, MultiSelectEditor, SelectEditor, useFieldSave } from "./fields";
import { CommitmentHistory, WorkItemHistory } from "./history";
import { collaboratorOptions, issueResource, roleOptions, toPeople, useProjectMilestones, useProjectModules, type RolePerson } from "./shared";
import { DetailHostContext } from "./host";
import "./work-detail.css";


type MainView = "document" | "deliverables" | "activity-log" | string;
type ActivityFilter = "all" | "comments" | "events";

const roleVerbs: Partial<Record<IssueRole, string>> = { assignee: "推进", reviewer: "评审", tester: "测试", acceptor: "验收", releaser: "发布" };

async function copyText(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    Toast.success(done);
  } catch {
    Toast.error("复制没有成功，请手动复制");
  }
}

function remaining(at: string): { text: string; overdue: boolean } {
  const ms = new Date(at).getTime() - Date.now();
  const hours = Math.round(Math.abs(ms) / 3_600_000);
  const span = hours < 1 ? "不到 1 小时" : hours < 48 ? `${hours} 小时` : `${Math.round(hours / 24)} 天`;
  return ms >= 0 ? { text: `剩 ${span}`, overdue: false } : { text: `已逾期 ${span}`, overdue: true };
}

/** The item's people after the assignee, in role order; simple work has no review or acceptance. */
function issueRolePeople(item: WorkItem, simple: boolean): Array<{ role: IssueRole; personId: string | null }> {
  return [
    { role: "creator" as const, personId: item.ownerId },
    ...simple ? [] : [{ role: "reviewer" as const, personId: item.reviewerId }],
    { role: "tester" as const, personId: item.testerId },
    ...simple ? [] : [{ role: "acceptor" as const, personId: item.acceptorId }],
    { role: "releaser" as const, personId: item.releaserId },
  ];
}

/** The title, edited in place by whoever may edit the work item: Enter or leaving the field saves, Escape cancels. */
function InlineTitle({ item, canEdit, onSaved }: { item: WorkItem; canEdit: boolean; onSaved: (next: WorkItem) => void }) {
  const { session } = useWorkspace();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const committing = useRef(false);
  async function commit() {
    if (committing.current || draft === null) return;
    const title = draft.trim();
    if (!title || title === item.title) return setDraft(null);
    committing.current = true;
    setSaving(true);
    try {
      onSaved(await workApi.updateIssue(item.id, { version: item.rowVersion, title }, session.csrfToken));
      setDraft(null);
    } catch (error) {
      Toast.error(error instanceof Error ? error.message : "标题没有保存，请刷新后重试");
    } finally {
      committing.current = false;
      setSaving(false);
    }
  }
  if (draft !== null) {
    return <input aria-label="标题" autoFocus className="wd-title wd-title--input" disabled={saving} maxLength={200} onBlur={() => void commit()}
      onChange={event => setDraft(event.target.value)} onKeyDown={event => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void commit(); }
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setDraft(null); }
      }} value={draft} />;
  }
  return <h1 className="wd-title">
    {canEdit ? <button className="wd-title__edit" onClick={() => setDraft(item.title)} title="点击修改标题" type="button">{item.title}</button> : item.title}
  </h1>;
}

/** The status as a pill; when the user can move the item to another status, clicking it lists those moves. */
function StatusPill({ item, canMove, onSaved }: { item: WorkItem; canMove: boolean; onSaved: (next: WorkItem) => void }) {
  const transitions = useIssueTransitions(item);
  const moves = useBoardMoves(onSaved);
  const simple = item.workflow.preset === "simple";
  const { options, main } = nextSteps(item, transitions.data);
  // Cancelling sits in the "···" menu; the main forward step is the bar's button.
  const rest = canMove ? options.filter(option => option.available && option !== main && option.action !== "cancel") : [];
  const meta = workStatusMeta[item.status];
  const pill = <span className={`wd-status wd-status--${item.status}${rest.length ? " is-menu" : ""}`} title={meta.label}>
    {item.statusName ?? meta.label}{rest.length ? <IconChevronDown size="extra-small" /> : null}
  </span>;
  if (!rest.length) return pill;
  return <>
    <Dropdown clickToHide position="bottomLeft" trigger="click" render={<Dropdown.Menu>
      <Dropdown.Title>变更状态</Dropdown.Title>
      {rest.map(option => <Dropdown.Item key={option.statusId} onClick={() => moves.perform(item, option)}>{optionLabel(option, simple)}</Dropdown.Item>)}
    </Dropdown.Menu>}><button className="wd-status-button" disabled={moves.saving} type="button">{pill}</button></Dropdown>
    {moves.reasonDialog}
  </>;
}

/** The stages as a row of small segments; the full stage bar with each stage's history opens on click. */
function StageStrip({ timeline, deliverables, gate }: { timeline: IssueTimelineView; deliverables?: Parameters<typeof IssueStageBar>[0]["deliverables"]; gate: ReactNode }) {
  const stages = timeline.stages.filter(stage => stage.enabled && stage.stage !== "cancelled");
  const index = stages.findIndex(stage => stage.state === "current");
  return <Popover position="bottomLeft" showArrow trigger="click" content={<div className="wd-stage-popover"><IssueStageBar deliverables={deliverables} gate={gate} timeline={timeline} /></div>}>
    <button aria-label="阶段详情" className="wd-stages" type="button">
      <span className="wd-stages__track">{stages.map(stage => <i data-state={stage.state} data-tone={stage.tone} key={stage.stage} title={stage.label} />)}</span>
      <span className="wd-stages__label">{index >= 0 ? `第 ${index + 1}/${stages.length} 阶段` : timeline.current.statusName} · 已停留 {formatStay(timeline.current.seconds)}</span>
    </button>
  </Popover>;
}

type PropertyRow = {
  key: string; label: string; value: ReactNode; empty?: boolean; tone?: "warning" | "danger"; onClick?: () => void;
  /** Editing in place: the control shown instead of the value; it calls `close` when done. */
  editor?: (close: () => void) => ReactNode;
};

/** A property: click an editable one to change it right there; the rest are facts the workflow sets. */
function Property({ row }: { row: PropertyRow }) {
  const [editing, setEditing] = useState(false);
  const editable = Boolean(row.editor);
  const open = () => { if (editable) setEditing(true); else row.onClick?.(); };
  return <div className={`wd-prop${editable ? " is-editable" : row.onClick ? " is-link" : ""}${editing ? " is-editing" : ""}`}
    onClick={editing ? undefined : open} onKeyDown={event => { if (!editing && (event.key === "Enter" || event.key === " ") && event.target === event.currentTarget) { event.preventDefault(); open(); } }}
    role={editable || row.onClick ? "button" : undefined} tabIndex={editable || row.onClick ? 0 : undefined} title={editable && !editing ? `修改${row.label}` : undefined}>
    <dt>{row.label}</dt>
    <dd className={editing ? undefined : row.empty ? "is-empty" : row.tone ? `is-${row.tone}` : undefined}>{editing && row.editor ? row.editor(() => setEditing(false)) : row.value}</dd>
  </div>;
}

function PropertyGroup({ title, rows }: { title: string; rows: PropertyRow[] }) {
  return <section className="wd-props__group" aria-label={title}>
    <h3>{title}</h3>
    <dl>{rows.map(row => <Property key={row.key} row={row} />)}</dl>
  </section>;
}

function Person({ name }: { name: string }) {
  return <span className="wd-person"><span className="wd-person__avatar" aria-hidden>{name.slice(0, 1)}</span>{name}</span>;
}

/** The latest of each kind of change, as one line each in the activity stream. */
function activityEvents(view: IssueActivityView | undefined): ThreadEvent[] {
  if (!view) return [];
  const changes = view.statusChanges.map(change => ({
    id: `status:${change.id}`, at: change.createdAt,
    node: <>
      <span className="wd-event__dot" data-kind={change.sentBack ? "back" : change.toStage} />
      <span><b>{change.actorName || "成员"}</b> {change.fromStatusName ? <>把状态从「{change.fromStatusName}」改为「<b>{change.toStatusName}</b>」</> : <>创建于「{change.toStatusName}」</>}
        {change.toHandlerName && change.toHandlerName !== change.fromHandlerName ? `，交给 ${change.toHandlerName}` : ""}
        {change.sentBack ? "（打回）" : ""}{change.cancelReason ? `，原因：${issueCancelReasonLabels[change.cancelReason]}` : ""}
        {change.note ? <span className="wd-event__note">“{change.note}”</span> : null}</span>
      <time dateTime={change.createdAt}>{formatDateTime(change.createdAt)}</time>
    </>,
  }));
  // A status change is also recorded as the command that made it; the change already says it.
  const statusTimes = view.statusChanges.map(change => ({ actor: change.actorName, at: new Date(change.createdAt).getTime() }));
  const commands = view.commands
    .filter(command => !statusTimes.some(change => change.actor === command.actorName && Math.abs(change.at - new Date(command.createdAt).getTime()) < 5_000))
    .map(command => ({
      id: `command:${command.id}`, at: command.createdAt,
      node: <>
        <span className="wd-event__dot" />
        <span><b>{command.actorName || "成员"}</b> {command.summary}{command.undoneAt ? "（已撤销）" : ""}</span>
        <time dateTime={command.createdAt}>{formatDateTime(command.createdAt)}</time>
      </>,
    }));
  return [...changes, ...commands];
}

export function TaskDetailSurface({ taskId, initialIntent, embedded = false }: { taskId: string; initialIntent?: DetailIntent; embedded?: boolean }) {
  const detail = useQuery({ queryKey: ["issue", taskId], queryFn: () => workApi.issue(taskId), enabled: Boolean(taskId) });
  if (detail.isPending) return <LoadingPanel rows={5} />;
  if (detail.isError) return <ErrorPanel error={detail.error} onRetry={() => detail.refetch()} title="无法打开工作项" />;
  return <WorkDetail embedded={embedded} initialIntent={initialIntent} item={detail.data} />;
}

function WorkDetail({ item, initialIntent, embedded }: { item: WorkItem; initialIntent?: DetailIntent; embedded: boolean }) {
  const { project, projectId: collectionProjectId, session, workAvailable, workContext } = useWorkspace();
  const host = useContext(DetailHostContext);
  const panel = useWorkspacePanel();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const documentRef = useRef<HTMLDivElement>(null);
  const activityRef = useRef<HTMLElement>(null);

  const requestedTab = params.get("detailTab");
  const view: MainView = requestedTab === "deliverables" || requestedTab === "activity-log" || (requestedTab && isTaskDetailSlotKey(requestedTab)) ? requestedTab : "document";
  const setView = (next: MainView) => {
    const search = new URLSearchParams(params);
    if (next === "document") search.delete("detailTab"); else search.set("detailTab", next);
    setParams(search, { replace: true, state: location.state });
  };
  const [filter, setFilter] = useState<ActivityFilter>(requestedTab === "activity" ? "events" : "all");
  const requestedSchedule = initialIntent?.kind === "schedule" || params.get("intent") === "schedule";
  const [scheduleOpen, setScheduleOpen] = useState(requestedSchedule);
  const [dialog, setDialog] = useState<null | "block" | "dependencies" | "migrate" | "return" | "reopen" | "freeze" | "copy" | "move" | "commitments" | "versions">(
    params.get("version") && !params.get("intent") ? "versions" : null);
  const [allProps, setAllProps] = useState(false);

  const members = useQuery({ queryKey: ["project-members", item.projectId], queryFn: () => workApi.projectMembers(item.projectId), enabled: workAvailable });
  const commitments = useQuery({ queryKey: ["commitments", item.id], queryFn: () => workApi.commitments(item.id), enabled: dialog === "commitments" });
  const workflow = useProjectWorkflow(item.projectId);
  const timeline = useQuery({ queryKey: ["issue-timeline", item.id, item.rowVersion], queryFn: () => workApi.issueTimeline(item.id), placeholderData: previous => previous });
  // Met by code signals that move without the work item changing, so read afresh rather than by version.
  const deliverables = useQuery({ queryKey: ["issue-deliverables", item.id], queryFn: () => workApi.issueDeliverables(item.id) });
  const activity = useQuery({ queryKey: ["issue-activity", item.id, item.rowVersion], queryFn: () => workApi.issueActivity(item.id), enabled: filter !== "comments" });
  const modules = useProjectModules(item.projectId);
  const milestones = useProjectMilestones(item.projectId);
  const transitions = useIssueTransitions(item);
  const intent = params.get("intent");
  const expectedVersion = Number(params.get("version"));
  const saved = (updated: WorkItem) => {
    queryClient.setQueryData(["issue", item.id], updated);
    invalidateWorkData(queryClient, item.projectId, item.id);
  };
  const lifecycle = useLifecycleSteps(item, saved, intent === "send-back" && expectedVersion === item.rowVersion);
  const fields = useFieldSave(item, saved);
  const labelLibrary = useQuery({ queryKey: ["labelLibrary", item.projectId], queryFn: () => workApi.labelLibrary(item.projectId), staleTime: 30_000 });

  useEffect(() => { if (requestedSchedule) setScheduleOpen(true); }, [requestedSchedule, item.id]);
  // Links into the former discussion tab, or to one comment, land on the activity below the description.
  useEffect(() => {
    if (requestedTab !== "discussion" && requestedTab !== "activity" && !params.get("comment") && !location.hash.startsWith("#comment-")) return;
    const frame = requestAnimationFrame(() => activityRef.current?.scrollIntoView({ block: "start" }));
    return () => cancelAnimationFrame(frame);
  }, [requestedTab, params, location.hash]);

  const people: RolePerson[] = members.data ? toPeople(members.data) : [];
  const membersReady = members.isSuccess;
  const projects = workContext?.projects ?? [];
  const detailProject = project?.id === item.projectId ? project : projects.find(candidate => candidate.id === item.projectId) ?? null;
  const archived = Boolean(detailProject?.archived);
  const readOnly = !workAvailable || archived;
  const canManage = detailProject?.role === "manager" && !archived;
  const canMove = !archived && Boolean(detailProject) && workAvailable;
  const frozen = Boolean(item.frozen);
  const canAct = canMove && !frozen;
  const canBlock = canAct && (canManage || item.assigneeId === session.person.id) && item.status !== "done" && item.status !== "cancelled";
  const simple = item.workflow.preset === "simple";
  const scenario: WorkScenario = detailProject?.scenario.preset === item.workflow.preset
    ? detailProject.scenario
    : { ...workScenarioDefaults(item.workflow.preset), version: item.workflow.scenarioVersion };
  const slotContext = { issueId: item.id, projectId: item.projectId, readOnly, workflow: { codeReviewEligible: !simple, preset: item.workflow.preset } } as const;
  const slots = getTaskDetailSlots(slotContext);

  // The project path of the item as far as the viewer knows it.
  const knownProjects = [...(workContext?.projectAncestors ?? []), ...projects];
  const path: string[] = [];
  const seen = new Set<string>();
  for (let id: string | null = item.projectId; id && !seen.has(id);) {
    seen.add(id);
    const node = knownProjects.find(candidate => candidate.id === id);
    if (!node) break;
    path.unshift(node.name);
    id = node.parentId;
  }
  const projectLabel = path.length ? path.join(" / ") : detailProject?.name ?? "";
  const collection = parseWorkUrlState(params, { canIncludeDescendants: Boolean(project?.includeDescendants), defaultView: detailProject?.scenario.defaultView, me: session.person.id }).state;
  const inCollection = embedded && location.pathname === "/tasks";
  const outsideFilter = inCollection && params.get("analysis") !== "1" && (
    Boolean(collectionProjectId && collectionProjectId !== item.projectId && !(collection.includeDescendants && seen.has(collectionProjectId)))
    || (collection.statuses.length > 0 && !collection.statuses.includes(item.status))
    || Boolean(collection.assigneeId && collection.assigneeId !== item.assigneeId));

  const personName = (id: string | null) => id ? people.find(person => person.id === id)?.name ?? "已无法显示" : null;
  const roleLabel = (role: IssueRole) => roleName(workflow.data, role);

  // ---- 下一步: who it waits on, and what the current user can do ----
  const handlerName = item.handler?.name ?? null;
  const mine = item.handlerId === session.person.id;
  const waiting = (() => {
    if (item.status === "done") return <>已完成</>;
    if (item.status === "cancelled") return <>已终止{item.cancellation?.reason ? `：${issueCancelReasonLabels[item.cancellation.reason]}${item.cancellation.note ? `（${item.cancellation.note}）` : ""}` : ""}</>;
    if (item.assignmentStatus === "pending_ack" && item.assignee) return item.assigneeId === session.person.id ? <><b>轮到你</b>确认安排</> : <>等 <b>{item.assignee.name}</b> 确认安排</>;
    if (item.assignmentStatus === "conflict") return <><b>{item.assignee?.name ?? "负责人"}</b> 反馈了安排冲突，等项目管理员重新安排</>;
    if (item.awaitingClaim && item.handlerRole) return <>等待认领 · {roleLabel(item.handlerRole)}</>;
    if (item.handlerRole && handlerName) {
      const verb = roleVerbs[item.handlerRole] ?? "处理";
      return mine ? <><b>轮到你</b>{verb}</> : <>等 <b>{handlerName}</b> {verb}</>;
    }
    if (item.status === "triage") return <>待分诊，等项目管理员确认</>;
    if (item.status === "backlog") return <>待规划，还没有安排执行</>;
    return <>{item.statusName ?? workStatusMeta[item.status].label}</>;
  })();
  const due = item.committedDueAt && item.status !== "done" && item.status !== "cancelled" ? remaining(item.committedDueAt) : null;
  const notices: Array<{ key: string; tone: "info" | "warning" | "danger"; node: ReactNode }> = [];
  if (readOnly) notices.push({ key: "readonly", tone: "warning", node: workAvailable ? "项目已归档：可以查看，不能修改或安排。" : "工作模块已停用：可以查看，不能修改或安排。" });
  if (item.frozen) notices.push({ key: "frozen", tone: "warning", node: <FrozenBanner canManage={canManage && canMove} item={item} onSaved={saved} /> });
  if (item.blockedReason) notices.push({ key: "blocked", tone: "danger", node: <>已阻塞：{item.blockedReason}{canBlock ? <UnblockButton item={item} onSaved={saved} /> : null}</> });
  if (item.responseNote) notices.push({ key: "response", tone: "warning", node: <>成员反馈：{item.responseNote}</> });
  if (intent && ["schedule", "report-conflict", "submit-review", "send-back"].includes(intent) && expectedVersion > 0 && expectedVersion !== item.rowVersion) {
    notices.push({ key: "intent", tone: "warning", node: "链接里的操作已过期：工作项后来有过变化，请按当前状态重新选择，打开链接不会自动执行。" });
  }
  if (outsideFilter) notices.push({ key: "filter", tone: "info", node: `不在当前筛选里：位于 ${projectLabel}，按实际项目权限显示。` });
  if (members.isError) notices.push({ key: "members", tone: "danger", node: <>成员资料暂时读不到，人员相关操作已暂停。<Button onClick={() => members.refetch()} size="small" theme="borderless">重试</Button></> });
  const [noticesOpen, setNoticesOpen] = useState(false);
  const shownNotices = noticesOpen ? notices : notices.slice(0, 1);

  const canSchedule = canManage && !simple && membersReady;
  const primary = canAct ? <>
    <AssignmentResponse item={item} onSaved={saved} />
    <StatusActions item={item} onSaved={saved} primary />
    {canManage && simple && membersReady && (item.status === "backlog" || item.status === "planned") && item.assignmentStatus !== "accepted" ? <SimpleAssignButton item={item} onSaved={saved} people={members.data} /> : null}
    {canManage && item.status === "cancelled" ? <RestoreCancelledButton item={item} onSaved={saved} primary /> : null}
    {canSchedule && (item.status === "backlog" || item.assignmentStatus === "conflict") ? <Button onClick={() => { setScheduleOpen(true); }} theme="solid">安排执行</Button> : null}
  </> : null;
  const secondary: Array<{ key: string; label: string; danger?: boolean; onClick: () => void }> = canAct ? [
    ...canSchedule && !["backlog", "triage", "done", "cancelled"].includes(item.status) ? [{ key: "schedule", label: "调整安排", onClick: () => { setScheduleOpen(true); } }] : [],
    ...lifecycle.returnable ? [{ key: "return", label: "退回返工", danger: true, onClick: () => setDialog("return") }] : [],
    ...lifecycle.reopenable ? [{ key: "reopen", label: "重新打开", onClick: () => setDialog("reopen") }] : [],
    ...canBlock && !item.blockedReason ? [{ key: "block", label: "记录阻塞", onClick: () => setDialog("block") }] : [],
    ...canManage ? [{ key: "dependencies", label: "调整依赖", onClick: () => setDialog("dependencies") }] : [],
    ...canManage && detailProject && needsWorkflowMigration(item, detailProject.scenario) ? [{ key: "migrate", label: "迁移至当前流程", onClick: () => setDialog("migrate") }] : [],
  ] : [];

  const nextBar = <section className={`wd-next${due?.overdue || item.blockedReason ? " is-alert" : ""}`} aria-label="下一步">
    <div className="wd-next__row">
      <span className="wd-next__text">{waiting}{due ? <span className={due.overdue ? "wd-next__due is-overdue" : "wd-next__due"}> · 承诺 {formatDateTime(item.committedDueAt!)} 截止（{due.text}）</span> : null}</span>
      {canMove ? <NextStepGate item={item} /> : null}
      <span className="wd-next__actions">
        {lifecycle.back && canAct ? <Button onClick={lifecycle.sendBack} type="danger">打回到「{lifecycle.back.statusName}」</Button> : null}
        {secondary.length ? <Dropdown clickToHide position="bottomRight" trigger="click" render={<Dropdown.Menu>
          {secondary.map(entry => <Dropdown.Item key={entry.key} onClick={entry.onClick} type={entry.danger ? "danger" : undefined}>{entry.label}</Dropdown.Item>)}
        </Dropdown.Menu>}><Button icon={<IconChevronDown />} iconPosition="right">更多操作</Button></Dropdown> : null}
        {primary}
      </span>
    </div>
    {shownNotices.map(notice => <div className={`wd-next__notice is-${notice.tone}`} key={notice.key}>{notice.tone === "info" ? null : <IconAlertTriangle size="small" />}<span>{notice.node}</span></div>)}
    {notices.length > 1 && !noticesOpen ? <button className="wd-next__more" onClick={() => setNoticesOpen(true)} type="button">还有 {notices.length - 1} 条提示</button> : null}
    {lifecycle.dialogs}
  </section>;

  // ---- 页头 ----
  const index = (embedded || Boolean((location.state as { workspaceDetailOrigin?: unknown } | null)?.workspaceDetailOrigin)) ? panel.loadedItems.findIndex(entry => entry.id === item.id) : -1;
  const previous = index > 0 ? panel.loadedItems[index - 1] : undefined;
  const following = index >= 0 ? panel.loadedItems[index + 1] : undefined;
  const cancels = canAct ? nextSteps(item, transitions.data).options.filter(option => option.action === "cancel" && option.available) : [];
  const moves = useBoardMoves(saved);
  const header = <header className="wd-header">
    <div className="wd-header__bar">
      <span className="wd-crumb" title={projectLabel}>{projectLabel ? <span className="wd-crumb__path">{projectLabel}</span> : null}<IssueKey value={item.key} /></span>
      <span className="wd-header__spacer" />
      {index >= 0 ? <span className="wd-header__nav">
        <Button aria-label="上一条" disabled={!previous} icon={<IconChevronLeft />} onClick={() => previous && panel.openDetail(previous.id)} size="small" theme="borderless" title="上一条" />
        <Button aria-label="下一条" disabled={!following} icon={<IconChevronRight />} onClick={() => following && panel.openDetail(following.id)} size="small" theme="borderless" title="下一条" />
      </span> : null}
      <WatchButton compact item={item} />
      <FeishuMuteButton item={item} />
      {canMove ? <NudgeButton item={item} /> : null}
      {canManage ? <ReminderDialog projectId={item.projectId} source={{ resource: issueResource(item.id), label: item.title }} trigger={<Button aria-label="设置提醒" icon={<IconCalendarClock />} size="small" theme="borderless" title="设置提醒" />} /> : null}
      <Button aria-label="让助手帮忙" icon={<IconComment />} onClick={panel.openAgent} size="small" theme="borderless" title="让助手帮忙" />
      <Button aria-label="复制链接" icon={<IconLink />} onClick={() => void copyText(`${window.location.origin}/tasks/${encodeURIComponent(item.id)}`, "已复制链接")} size="small" theme="borderless" title="复制链接" />
      <Dropdown clickToHide position="bottomRight" trigger="click" render={<Dropdown.Menu>
        <Dropdown.Item icon={<IconCopy />} onClick={() => void copyText(item.key, `已复制编号 ${item.key}`)}>复制编号</Dropdown.Item>
        {canMove ? <Dropdown.Item onClick={() => setDialog("copy")}>复制工作项</Dropdown.Item> : null}
        {canMove && canManage ? <Dropdown.Item onClick={() => setDialog("move")}>移动到其他项目…</Dropdown.Item> : null}
        {canManage && canAct ? <Dropdown.Item onClick={() => setDialog("freeze")}>冻结</Dropdown.Item> : null}
        <Dropdown.Item onClick={() => setDialog("commitments")}>承诺记录</Dropdown.Item>
        <Dropdown.Item onClick={() => setDialog("versions")}>历史版本</Dropdown.Item>
        <Dropdown.Item onClick={() => setView("activity-log")}>完整操作记录</Dropdown.Item>
        {cancels.length ? <Dropdown.Divider /> : null}
        {cancels.map(option => <Dropdown.Item key={option.statusId} onClick={() => moves.perform(item, option)} type="danger">{optionLabel(option, simple)}</Dropdown.Item>)}
      </Dropdown.Menu>}><Button aria-label="更多" icon={<IconMore />} size="small" theme="borderless" title="更多" /></Dropdown>
      {host.controls ? <><span className="wd-header__divider" />{host.controls}</> : null}
    </div>
    {moves.reasonDialog}
    {item.parent ? <button className="wd-parent" onClick={() => panel.openDetail(item.parent!.id)} type="button">父项 <IssueKey value={item.parent.key} /> {item.parent.title}</button> : null}
    <InlineTitle canEdit={canManage && workAvailable && !frozen} item={item} onSaved={saved} />
    <div className="wd-header__meta">
      <StatusPill canMove={canAct} item={item} onSaved={saved} />
      {timeline.data?.issueId === item.id ? <StageStrip deliverables={deliverables.data?.issueId === item.id ? deliverables.data.stages : undefined} gate={canMove ? <NextStepGate item={item} /> : null} timeline={timeline.data} /> : null}
      <span className="wd-header__tags">
        <Tag color={item.kindColor} size="small" type="light">{item.kindLabel}</Tag>
        {item.severity ? <Tag color={item.severityColor ?? "grey"} size="small" type="ghost">{item.severityLabel}</Tag> : null}
        {scenario.visibleFields.includes("priority") ? <Tag color={item.priorityColor ?? "grey"} size="small" type="light">{item.priorityLabel}优先级</Tag> : null}
        {item.labels.length ? <LabelTags labels={item.labels} projectId={item.projectId} /> : null}
        {item.assignmentStatus === "pending_ack" ? <Tag color="orange" size="small">待确认安排</Tag> : null}
        {item.blockedReason ? <Tag color="red" size="small">已阻塞</Tag> : null}
        {item.frozen ? <Tag color="blue" size="small">已冻结</Tag> : null}
      </span>
    </div>
  </header>;

  // ---- 属性 ----
  const canEditFields = canManage && workAvailable && !frozen;
  const editPeople = canEditFields && membersReady;
  const scope = workflow.data?.handlerScope;
  const roleEditor = (role: "reviewer" | "tester" | "acceptor" | "releaser", current: string | null) => editPeople
    ? (close: () => void) => <SelectEditor filter onClose={close} onSave={value => void fields.save({ [`${role}Id`]: value || null })} options={roleOptions(people, role, current, scope, true)} value={current ?? ""} />
    : undefined;
  const moduleName = item.moduleId ? modules.data?.find(entry => entry.id === item.moduleId)?.name ?? "已无法显示" : null;
  const milestone = item.milestoneId ? milestones.data?.find(entry => entry.id === item.milestoneId) : null;
  const deliverableItems = deliverables.data?.issueId === item.id ? deliverables.data.items : [];
  const peopleRows: PropertyRow[] = [
    { key: "assignee", label: roleLabel("assignee"), value: item.assignee ? <Person name={item.assignee.name} /> : "未分配", empty: !item.assignee },
    ...item.handlerRole ? [{ key: "handler", label: "当前处理人", value: item.awaitingClaim ? `待认领（${roleLabel(item.handlerRole)}）` : handlerName ? <><Person name={handlerName} /><small>{roleLabel(item.handlerRole)}</small></> : "未指定" }] : [],
    ...issueRolePeople(item, simple).map(({ role, personId }) => {
      const name = personName(personId);
      return { key: role, label: roleLabel(role), value: name ? <Person name={name} /> : "未指定", empty: !name, editor: role === "creator" || role === "assignee" ? undefined : roleEditor(role, personId) };
    }),
    { key: "collaborators", label: "协作人", value: item.collaborators.length ? item.collaborators.map(person => person.name).join("、") : "未指定", empty: !item.collaborators.length,
      editor: editPeople ? close => <MultiSelectEditor max={10} onClose={close} onSave={value => void fields.save({ collaboratorIds: value })} options={collaboratorOptions(people, item.collaboratorIds)} value={item.collaboratorIds} /> : undefined },
  ];
  const timeRows: PropertyRow[] = [
    ...item.committedDueAt ? [{ key: "due", label: "承诺截止", value: <>{formatDateTime(item.committedDueAt)}{due ? <small>{due.text}</small> : null}</>, tone: due?.overdue ? "danger" as const : undefined }] : [],
    ...scenario.visibleFields.includes("targetDate") ? [{ key: "target", label: "目标日期", value: item.targetDate ? formatDate(item.targetDate) : "未设置", empty: !item.targetDate,
      editor: canEditFields ? (close: () => void) => <DateEditor onClose={close} onSave={value => void fields.save({ targetDate: value })} value={item.targetDate} /> : undefined }] : [],
    { key: "planned", label: "计划区间", value: item.plannedStart || item.plannedEnd ? `${formatDate(item.plannedStart)} — ${formatDate(item.plannedEnd)}` : "未安排", empty: !item.plannedStart && !item.plannedEnd },
    ...!simple ? [{ key: "estimate", label: "估算工时", value: item.estimateHours === null ? "未估算" : formatHours(item.estimateHours), empty: item.estimateHours === null,
      editor: canEditFields ? (close: () => void) => <HoursEditor onClose={close} onSave={value => void fields.save({ estimateHours: value })} value={item.estimateHours} /> : undefined }] : [],
    ...item.sendBackCount > 0 ? [{ key: "sendback", label: "打回次数", value: `${item.sendBackCount} 次`, tone: "warning" as const }] : [],
  ];
  const library = labelLibrary.data;
  const labelOptions = (library?.labels ?? []).filter(label => !label.archived || item.labels.includes(label.name))
    .map(label => ({ value: label.name, label: <Tag color={label.color} size="small" type="light">{label.group ? `${label.group} · ${label.name}` : label.name}</Tag> }));
  const moduleOptions = [{ value: "", label: "不指定" }, ...(modules.data ?? []).filter(entry => !entry.archived || entry.id === item.moduleId).map(entry => ({ value: entry.id, label: entry.name }))];
  const milestoneOptions = [{ value: "", label: "不指定" }, ...(milestones.data ?? []).filter(entry => entry.status === "open" || entry.id === item.milestoneId).map(entry => ({ value: entry.id, label: `${entry.name} · ${entry.dueDate}` }))];
  const classRows: PropertyRow[] = [
    { key: "kind", label: "类型", value: item.kindLabel,
      editor: canEditFields ? close => <SelectEditor onClose={close} onSave={value => void fields.save({ kind: value as WorkItem["kind"] })} options={kindChoices(workflow.data, item.kind)} value={item.kind} /> : undefined },
    ...item.kind === "bug" ? [{ key: "severity", label: "严重程度", value: item.severityLabel ?? "未设置", empty: !item.severity,
      editor: canEditFields ? (close: () => void) => <SelectEditor onClose={close} onSave={value => void fields.save({ severity: value as NonNullable<WorkItem["severity"]> })} options={severityChoices(workflow.data)} value={item.severity ?? ""} /> : undefined }] : [],
    ...scenario.visibleFields.includes("priority") ? [{ key: "priority", label: "优先级", value: item.priorityLabel,
      editor: canEditFields ? (close: () => void) => <SelectEditor onClose={close} onSave={value => void fields.save({ priority: value as WorkItem["priority"] })} options={priorityChoices(workflow.data, item.priority)} value={item.priority} /> : undefined }] : [],
    { key: "labels", label: "标签", value: item.labels.length ? <LabelTags labels={item.labels} projectId={item.projectId} /> : "无", empty: !item.labels.length,
      editor: canEditFields && library ? close => <MultiSelectEditor allowCreate={library.freeLabels} max={10} onClose={close} onSave={value => void fields.save({ labels: value })} options={labelOptions} value={item.labels} /> : undefined },
    { key: "module", label: "模块", value: moduleName ?? "未指定", empty: !moduleName,
      editor: canEditFields && modules.data?.length ? close => <SelectEditor onClose={close} onSave={value => void fields.save({ moduleId: value || null })} options={moduleOptions} value={item.moduleId ?? ""} /> : undefined },
    { key: "milestone", label: "里程碑", value: milestone ? `${milestone.name} · ${milestone.dueDate}` : "未指定", empty: !milestone,
      editor: canEditFields && milestones.data?.length ? close => <SelectEditor onClose={close} onSave={value => void fields.save({ milestoneId: value || null })} options={milestoneOptions} value={item.milestoneId ?? ""} /> : undefined },
  ];
  const linkRows: PropertyRow[] = [
    { key: "dependencies", label: "依赖", value: item.dependencySummaries.length ? <span className="wd-links">{item.dependencySummaries.map(dependency => <button key={dependency.id} onClick={event => { event.stopPropagation(); panel.openDetail(dependency.id); }} type="button">{dependency.kind === "blocks" ? "被阻塞：" : "相关："}{dependency.title}<small>{workStatusMeta[dependency.status].label}</small></button>)}</span> : "无", empty: !item.dependencySummaries.length },
    { key: "deliverables", label: "交付物", value: deliverableItems.length ? `${deliverableItems.filter(entry => entry.satisfied).length}/${deliverableItems.length} 已满足` : "无要求", empty: !deliverableItems.length, onClick: () => setView("deliverables") },
    ...slots.map(slot => ({ key: slot.id, label: typeof slot.tab === "string" ? slot.tab : "扩展", value: "查看", onClick: () => setView(slot.tabKey) })),
  ];
  const recordRows: PropertyRow[] = [
    { key: "project", label: "项目", value: projectLabel || "—" },
    { key: "created", label: "创建", value: `${personName(item.ownerId) ?? "—"} · ${formatDateTime(item.createdAt)}` },
    { key: "updated", label: "更新", value: formatDateTime(item.updatedAt) },
    { key: "workflow", label: "流程", value: `${simple ? "简洁协作" : "严格安排"} · 契约 v${item.workflow.contractVersion} · 配置 v${item.workflow.scenarioVersion}` },
  ];
  const propertyPanel = (compact: boolean) => compact && !allProps
    ? <section className="wd-props wd-props--compact" aria-label="主要属性">
      <dl>{[peopleRows[0], peopleRows.find(row => row.key === "handler"), timeRows[0], classRows.find(row => row.key === "milestone")].filter((row): row is PropertyRow => Boolean(row)).map(row => <Property key={row.key} row={row} />)}</dl>
      <button className="wd-props__all" onClick={() => setAllProps(true)} type="button">全部属性</button>
    </section>
    : <div className={`wd-props${compact ? " wd-props--inline" : ""}`}>
      <PropertyGroup rows={peopleRows} title="人员" />
      <PropertyGroup rows={timeRows} title="时间" />
      <PropertyGroup rows={classRows} title="分类" />
      <PropertyGroup rows={linkRows} title="关联" />
      <PropertyGroup rows={recordRows} title="记录" />
      {compact ? <button className="wd-props__all" onClick={() => setAllProps(false)} type="button">收起属性</button> : null}
    </div>;

  // ---- 正文 ----
  const source = issueResource(item.id);
  const events = useMemo(() => activityEvents(activity.data?.issueId === item.id ? activity.data : undefined), [activity.data, item.id]);
  const documentView = <div className="wd-doc__inner">
    {propertyPanel(true)}
    <MarkdownSection canEdit={canEditFields} draftKey={`issue-body:${item.id}`} empty="尚未补充描述" maxLength={12000} onSave={body => fields.save({ body })} source={source} title="描述" value={item.body} />
    {scenario.visibleFields.includes("acceptance") ? <MarkdownSection canEdit={canEditFields} draftKey={`issue-acceptance:${item.id}`} empty="尚未补充验收标准" maxLength={6000} onSave={acceptance => fields.save({ acceptance })} source={source} title="验收标准" value={item.acceptance} /> : null}
    <section className="wd-section wd-section--children" aria-label="子项">
      <h2 className="wd-section__title">子项{item.children.total ? ` ${item.children.closed}/${item.children.total}` : ""}</h2>
      <IssueChildren compact canCreate={!readOnly && (detailProject?.role === "manager" || detailProject?.role === "member")} canManage={canManage && workAvailable} item={item} scenarioVersion={detailProject?.scenario.version ?? null} />
    </section>
    <section className="wd-activity" aria-label="动态" ref={activityRef}>
      <ThreadPanel
        events={events}
        projectId={item.projectId}
        readOnly={readOnly}
        renderHeader={subscribe => <div className="wd-activity__header">
          <h2>动态</h2>
          <span className="wd-segment" role="group" aria-label="动态筛选">
            {(["all", "comments", "events"] as const).map(value => <button aria-pressed={filter === value} key={value} onClick={() => setFilter(value)} type="button">{value === "all" ? "全部" : value === "comments" ? "仅讨论" : "仅变更"}</button>)}
          </span>
          <span className="wd-header__spacer" />
          {subscribe}
        </div>}
        resource={source}
        show={filter}
        variant="stream"
      />
    </section>
  </div>;
  const slot = slots.find(candidate => candidate.tabKey === view);
  const subView = view === "document" ? null : <div className="wd-subview">
    <button className="wd-subview__back" onClick={() => setView("document")} type="button"><IconArrowLeft size="small" /> 返回工作项</button>
    {view === "deliverables" ? <><h2 className="wd-subview__title">交付物</h2><IssueDeliverables error={deliverables.error} onRetry={() => deliverables.refetch()} pending={deliverables.isPending} projectId={item.projectId} stages={workflow.data?.stages} view={deliverables.data} /></>
      : view === "activity-log" ? <><h2 className="wd-subview__title">完整操作记录</h2><IssueActivityLog issueId={item.id} version={item.rowVersion} /></>
      : slot ? <><h2 className="wd-subview__title">{slot.tab}</h2>{slot.render(slotContext)}</>
      : null}
  </div>;

  const body = subView ?? documentView;

  return <div className={`wd wd--${host.kind}`}>
    {header}
    {nextBar}
    <div className="wd-body">
      <div className="wd-doc" ref={documentRef}>{body}</div>
      <aside className="wd-side" aria-label="属性">{propertyPanel(false)}</aside>
    </div>

    <SideSheet bodyStyle={{ padding: "16px 20px" }} onCancel={() => setScheduleOpen(false)} title={item.status === "backlog" || item.assignmentStatus === "conflict" ? "安排执行" : "调整安排"} visible={scheduleOpen && canSchedule} width="min(640px, 100vw)">
      {scheduleOpen && canSchedule ? <ScheduleProposalSurface key={`${item.id}:${initialIntent?.dates?.start ?? ""}:${initialIntent?.dates?.end ?? ""}`} canApprove initialDates={initialIntent?.dates} item={item} onDone={() => setScheduleOpen(false)}
        people={toPeople(members.data.filter(member => member.active && (workflow.data?.handlerScope === "open" || member.duties.includes("executor"))))} /> : null}
    </SideSheet>
    {fields.refusal}
    {dialog === "block" ? <BlockDialog item={item} onClose={() => setDialog(null)} onSaved={saved} /> : null}
    {dialog === "dependencies" ? <DependencyDialog item={item} onClose={() => setDialog(null)} onSaved={saved} /> : null}
    {dialog === "migrate" && detailProject ? <WorkflowMigrationDialog item={item} onClose={() => setDialog(null)} onSaved={saved} scenario={detailProject.scenario} /> : null}
    {dialog === "return" || dialog === "reopen" ? <ReturnOrReopenDialog item={item} kind={dialog} onClose={() => setDialog(null)} onSaved={saved} /> : null}
    {dialog === "freeze" ? <FreezeDialog item={item} onClose={() => setDialog(null)} onSaved={saved} /> : null}
    {dialog === "copy" ? <CopyDialog item={item} onClose={() => setDialog(null)} /> : null}
    {dialog === "move" ? <MoveDialog item={item} onClose={() => setDialog(null)} onMoved={saved} /> : null}
    <Modal footer={null} onCancel={() => setDialog(null)} title="承诺记录" visible={dialog === "commitments"} width="min(720px, calc(100vw - 32px))">
      {dialog === "commitments" ? commitments.isPending ? <LoadingPanel rows={2} /> : commitments.isError ? <ErrorPanel error={commitments.error} onRetry={() => commitments.refetch()} title="无法加载承诺记录" /> : <CommitmentHistory commitments={commitments.data} people={people} /> : null}
    </Modal>
    <Modal footer={null} onCancel={() => setDialog(null)} title="历史版本" visible={dialog === "versions"} width="min(820px, calc(100vw - 32px))">
      {dialog === "versions" ? <WorkItemHistory item={item} /> : null}
    </Modal>
  </div>;
}
