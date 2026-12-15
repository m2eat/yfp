import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Progress, Radio, RadioGroup, Tag } from "@douyinfe/semi-ui";
import { type FlowDurations, type IssueStatus, type ManagementActionKind, type ManagementSeverity, type ProjectOverviewMilestone, type ProjectOverviewScope, type ProjectOverviewView } from "@yfp/contracts";

import { ErrorPanel, IssueKey, LoadingPanel } from "@/components/states";
import { useWorkspace } from "@/components/workspace";
import { useWorkspacePanel } from "@/components/workspace-panel";
import { formatDate, formatDateTime, issueStatusLabel } from "@/lib/format";
import { workApi } from "@/lib/work-api";
import { stageName, useProjectWorkflow } from "@/lib/work-workflow";

import "./project-overview.css";

const openStages: IssueStatus[] = ["triage", "backlog", "planned", "active", "review"];

const decisionKindLabels: Record<ManagementActionKind, string> = {
  overdue: "承诺逾期", blocked: "阻塞", unassigned: "未分派", intake: "待接收请求", review: "待审核",
  capacity: "容量", dependency: "依赖", report: "工作报告", handoff: "移交待处理", wip: "在制品超限",
};
const severityTags: Record<ManagementSeverity, { label: string; color: "red" | "orange" | "green" | "blue" }> = {
  critical: { label: "严重", color: "red" }, high: { label: "高", color: "orange" }, medium: { label: "中", color: "green" }, low: { label: "低", color: "blue" },
};

/** A link to the project's work list with the given filters, in the URL form the list reads (F0.3). */
export function workListHref(projectId: string, filters: Record<string, string>): string {
  const params = new URLSearchParams({ project: projectId, status: "open", ...filters });
  return `/tasks?${params.toString()}`;
}

/** A work-list link over what the overview counts: with sub-projects rolled in, the list includes them too. */
function scopedHref(view: ProjectOverviewView, filters: Record<string, string>): string {
  return workListHref(view.projectId, view.scope.current === "tree" ? { ...filters, descendants: "1" } : filters);
}

function days(seconds: number): string {
  const value = seconds / 86_400;
  if (value < 1) return `${Math.max(1, Math.round(seconds / 3_600))} 小时`;
  return `${value < 10 ? value.toFixed(1).replace(/\.0$/, "") : Math.round(value)} 天`;
}

function cycleText(cycle: FlowDurations & { unknown: number }): string {
  if (cycle.medianSeconds === null) return cycle.unknown ? `${cycle.unknown} 项缺少开始记录` : "暂无完成";
  return `中位 ${days(cycle.medianSeconds)} · 85% 在 ${days(cycle.p85Seconds!)} 内`;
}

function Card({ title, extra, children, tone }: { title: string; extra?: ReactNode; children: ReactNode; tone?: "alert" }) {
  return <section className="overview-card" data-tone={tone}>
    <header className="overview-card__header"><h2>{title}</h2>{extra}</header>
    {children}
  </section>;
}

function deviationTag(milestone: ProjectOverviewMilestone) {
  if (milestone.deviation === "past_due") return <Tag color="red" size="small">截止已过未达成</Tag>;
  if (milestone.deviation === "late_work") return <Tag color="orange" size="small">{milestone.lateIssues} 项计划晚于截止</Tag>;
  if (milestone.risk === "at_risk") return <Tag color="orange" size="small">有风险</Tag>;
  return <Tag color="blue" size="small">正常</Tag>;
}

function StagesCard({ view }: { view: ProjectOverviewView }) {
  const workflow = useProjectWorkflow(view.projectId);
  const enabled = (stage: IssueStatus) => workflow.data?.stages.find(entry => entry.stage === stage)?.enabled ?? true;
  const shown = openStages.filter(stage => enabled(stage) || view.stages.byStage[stage] > 0);
  const open = shown.reduce((sum, stage) => sum + view.stages.byStage[stage], 0);
  const name = (stage: IssueStatus) => stageName(workflow.data, stage) ?? issueStatusLabel(stage);
  return <Card title="阶段分布" extra={<Link className="overview-card__more" to={scopedHref(view, {})}>全部工作项</Link>}>
    <div className="overview-stack" role="img" aria-label={shown.map(stage => `${name(stage)} ${view.stages.byStage[stage]} 项`).join("，")}>
      {open === 0 ? null : shown.filter(stage => view.stages.byStage[stage] > 0).map(stage =>
        <span data-stage={stage} key={stage} style={{ flexGrow: view.stages.byStage[stage] }} title={`${name(stage)} ${view.stages.byStage[stage]} 项`} />)}
    </div>
    <ul className="overview-legend">
      {shown.map(stage => <li key={stage}>
        <Link data-empty={view.stages.byStage[stage] === 0 || undefined} to={workListHref(view.projectId, { status: stage })}>
          <i data-stage={stage} aria-hidden="true" /><span>{name(stage)}</span><strong>{view.stages.byStage[stage]}</strong>
        </Link>
      </li>)}
    </ul>
  </Card>;
}

function FlowCard({ view, analysisHref }: { view: ProjectOverviewView; analysisHref: string | null }) {
  const peak = Math.max(1, ...view.flow.throughput.map(week => week.done));
  return <Card title={`近 ${view.flow.weeks} 周吞吐`} extra={analysisHref ? <Link className="overview-card__more" to={analysisHref}>管理分析</Link> : null}>
    {view.flow.done === 0 ? <p className="overview-card__empty">近 {view.flow.weeks} 周没有完成的工作项。</p> : <ol className="overview-chart" aria-label="每周完成数">
      {view.flow.throughput.map(week => <li key={week.weekStart} title={`${formatDate(week.weekStart)} 起一周完成 ${week.done} 项`}>
        <div className="overview-chart__track">
          <small data-zero={week.done === 0 || undefined}>{week.done}</small>
          {week.done > 0 ? <span className="overview-chart__bar" style={{ height: `${week.done / peak * 100}%` }} /> : null}
        </div>
        <span className="overview-chart__label">{week.weekStart.slice(5).replace("-", "/")}</span>
      </li>)}
    </ol>}
    {view.flow.done === 0 ? null : <p className="overview-card__foot"><span>共完成 {view.flow.done} 项 · 周期时间 {cycleText(view.flow.cycle)}</span></p>}
  </Card>;
}

/** The handful of numbers someone checks first, each opening the list behind it. */
function Summary({ view, analysisHref }: { view: ProjectOverviewView; analysisHref: string | null }) {
  const median = view.flow.cycle.medianSeconds;
  const items: Array<{ label: string; value: ReactNode; to?: string; alert?: boolean; hint?: string }> = [
    { label: "未结束", value: view.stages.open, to: scopedHref(view, {}) },
    { label: "进行中", value: view.stages.byStage.active, to: scopedHref(view, { status: "active" }) },
    { label: "已延期", value: view.stages.overdue, to: scopedHref(view, { overdue: "1" }), alert: view.stages.overdue > 0 },
    { label: "近 7 天完成", value: view.recent.completed.total, to: scopedHref(view, { status: "done", sort: "updated" }) },
    { label: "周期时间中位", value: median === null ? "—" : days(median), hint: median === null ? cycleText(view.flow.cycle) : undefined },
  ];
  if (view.decisions) items.push({ label: "待处理事项", value: view.decisions.total, alert: view.decisions.total > 0 });
  return <div className="overview-summary">
    <dl>
      {items.map(item => {
        const body = <><dt>{item.label}</dt><dd data-alert={item.alert || undefined}>{item.value}</dd></>;
        return item.to ? <Link className="overview-summary__item" key={item.label} title={item.hint} to={item.to}>{body}</Link>
          : <div className="overview-summary__item" key={item.label} title={item.hint}>{body}</div>;
      })}
    </dl>
    {analysisHref ? <Link className="overview-summary__action" to={analysisHref}>打开管理分析</Link> : null}
  </div>;
}

/** The card stays the height of its neighbours; the full list lives on the milestones tab. */
const OVERVIEW_MILESTONE_LIMIT = 5;

function MilestonesCard({ view }: { view: ProjectOverviewView }) {
  const all = view.milestones.items;
  const items = all.slice(0, OVERVIEW_MILESTONE_LIMIT);
  return <Card title="近期里程碑" tone={all.some(item => item.deviation) ? "alert" : undefined}
    extra={<Link className="overview-card__more" to={`/projects/${encodeURIComponent(view.projectId)}/milestones`}>全部里程碑</Link>}>
    {items.length === 0 ? <p className="overview-card__empty">未来 30 天没有到期的里程碑。</p> : <ul className="overview-list overview-list--divided">
      {items.map(item => {
        const percent = item.totalIssues === 0 ? 0 : Math.round(item.doneIssues / item.totalIssues * 100);
        return <li className="overview-milestone" key={item.id}>
          <div className="overview-milestone__head">
            <Link to={workListHref(item.projectId, { milestone: item.id })}>{item.name}</Link>
            {view.scope.current === "tree" ? <Tag className="overview-project-tag" size="small" type="ghost">{item.projectName}</Tag> : null}
            {deviationTag(item)}
          </div>
          <div className="overview-milestone__meta">
            <span>截止 {formatDate(item.dueDate)}</span>
            <span>{item.totalIssues ? `完成 ${item.doneIssues}/${item.totalIssues}` : "未关联工作项"}</span>
          </div>
          {item.totalIssues ? <Progress aria-label={`${item.name} 完成 ${percent}%`} percent={percent} showInfo={false} size="small" /> : null}
        </li>;
      })}
    </ul>}
    {all.length > items.length ? <p className="overview-card__foot"><Link to={`/projects/${encodeURIComponent(view.projectId)}/milestones`}>还有 {all.length - items.length} 个里程碑，查看全部</Link></p> : null}
  </Card>;
}

function DecisionsCard({ view }: { view: ProjectOverviewView }) {
  const { session } = useWorkspace();
  const panel = useWorkspacePanel();
  const decisions = view.decisions;
  if (!decisions) return null;
  const href = session.agent.enabled ? `/agent?project=${encodeURIComponent(view.projectId)}&panel=management` : null;
  return <Card title="待处理事项" tone={decisions.total ? "alert" : undefined} extra={href ? <Link className="overview-card__more" to={href}>去处置</Link> : null}>
    {decisions.total === 0 ? <p className="overview-card__empty">没有待处理事项。</p> : <>
      <div className="overview-tags">
        {(Object.entries(decisions.byKind) as Array<[ManagementActionKind, number]>).map(([kind, count]) => <Tag key={kind} size="small" type="light">{decisionKindLabels[kind]} {count}</Tag>)}
      </div>
      <ul className="overview-list">
        {decisions.top.map(item => <li className="overview-row" key={item.id}>
          <Tag color={severityTags[item.severity].color} size="small" type="light">{severityTags[item.severity].label}</Tag>
          {item.objectType === "issue"
            ? <button className="overview-row__title" onClick={() => panel.openDetail(item.objectId)} type="button">{item.title}</button>
            : <span className="overview-row__title">{item.title}</span>}
        </li>)}
      </ul>
      {decisions.total > decisions.top.length ? <p className="overview-card__foot"><span>共 {decisions.total} 项，按严重程度显示前 {decisions.top.length} 项</span></p> : null}
    </>}
  </Card>;
}

function WipCard({ view }: { view: ProjectOverviewView }) {
  if (view.wip.length === 0) return null;
  return <Card title="超出在制品上限" tone="alert">
    <ul className="overview-list">
      {view.wip.map(status => <li className="overview-row" key={status.statusId}>
        <Link className="overview-row__title" to={workListHref(status.projectId, { status: status.stage, statusId: status.statusId })}>{view.scope.current === "tree" ? `${status.projectName} · ` : ""}{status.name}</Link>
        <span className="overview-row__value" data-alert>{status.open} / 上限 {status.limit}</span>
      </li>)}
    </ul>
  </Card>;
}

function CapacityCard({ view }: { view: ProjectOverviewView }) {
  const capacity = view.capacity;
  if (!capacity || capacity.withCapacity === 0) return null;
  return <Card title="本周过载的人" tone={capacity.overloaded.length ? "alert" : undefined}>
    {capacity.overloaded.length === 0 ? <p className="overview-card__empty">已登记容量的 {capacity.withCapacity} 人本周都没有超出。</p> : <ul className="overview-list">
      {capacity.overloaded.map(person => <li className="overview-row" key={person.personId}>
        <Link className="overview-row__title" to={scopedHref(view, { assignee: person.personId })}>{person.name}</Link>
        <span className="overview-row__value" data-alert>已排 {person.allocatedHours} 小时 / 可用 {person.availableHours} 小时</span>
      </li>)}
    </ul>}
    <p className="overview-card__foot"><span>按 {formatDate(capacity.weekStart)} 起一周的容量计算，没有登记容量的人不计入。</span></p>
  </Card>;
}

function RecentCard({ view }: { view: ProjectOverviewView }) {
  const panel = useWorkspacePanel();
  const { pulls, completed } = view.recent;
  return <Card title="最近 7 天交付">
    <h3 className="overview-card__subhead">完成的工作项 {completed.total}</h3>
    {completed.items.length === 0 ? <p className="overview-card__empty">最近 7 天没有完成的工作项。</p> : <ul className="overview-list">
      {completed.items.slice(0, 5).map(item => <li className="overview-row" key={item.id}>
        <button className="overview-row__title" onClick={() => panel.openDetail(item.id)} type="button"><IssueKey value={item.key} />{item.title}</button>
        <span className="overview-row__value">{formatDate(item.completedAt)}</span>
      </li>)}
    </ul>}
    <h3 className="overview-card__subhead">合并的 PR {pulls.items.length + pulls.restricted}</h3>
    {pulls.items.length === 0 && pulls.restricted === 0 ? <p className="overview-card__empty">最近 7 天没有合并的 PR。</p> : <ul className="overview-list">
      {pulls.items.slice(0, 5).map(pull => <li className="overview-row" key={pull.id}>
        {pull.url ? <a className="overview-row__title" href={pull.url} rel="noreferrer" target="_blank">{pull.repository}#{pull.number} {pull.title ?? ""}</a>
          : <span className="overview-row__title">{pull.repository}#{pull.number} {pull.title ?? ""}</span>}
        <span className="overview-row__value">{formatDateTime(pull.mergedAt)}</span>
      </li>)}
      {pulls.restricted ? <li className="overview-row overview-row--muted">另有 {pulls.restricted} 个来自你没有读取权限的仓库</li> : null}
    </ul>}
  </Card>;
}

/**
 * The project at a glance for its overview tab: stages, flow, near milestones, delivery, and for managers decision
 * items and overload. Every number opens the work list filtered to it.
 */
export function ProjectOverviewPanel({ projectId }: { projectId: string }) {
  const { project } = useWorkspace();
  // Unset lets the server choose: sub-projects rolled in whenever the viewer may see them.
  const [scope, setScope] = useState<ProjectOverviewScope | undefined>(undefined);
  const overview = useQuery({ queryKey: ["project-overview", projectId, scope ?? "default"], queryFn: () => workApi.projectOverview(projectId, scope), staleTime: 30_000, placeholderData: previous => previous?.projectId === projectId ? previous : undefined });
  if (overview.isPending) return <LoadingPanel rows={4} />;
  if (overview.isError) return <ErrorPanel error={overview.error} onRetry={() => overview.refetch()} title="无法加载项目概览" />;
  const view = overview.data;
  // 管理分析 lives on the work list; only managers of a project that is still open may use it.
  const analysisHref = view.viewer.manager && !(project?.id === projectId && project.archived)
    ? `/tasks?${new URLSearchParams({ project: projectId, analysis: "1" }).toString()}` : null;
  const subprojects = view.scope.projects.slice(1).map(entry => entry.name);
  return <section className="project-overview" aria-label="项目概览">
    {view.scope.treeAvailable ? <div className="project-overview__scope">
      <RadioGroup aria-label="统计范围" onChange={event => setScope(event.target.value as ProjectOverviewScope)} type="button" value={view.scope.current}>
        <Radio value="tree">含子项目</Radio>
        <Radio value="project">仅本项目</Radio>
      </RadioGroup>
      <span className="project-overview__scope-note" title={subprojects.join("、")}>
        {view.scope.current === "tree" ? `统计本项目及 ${subprojects.length} 个子项目：${subprojects.join("、")}` : "只统计本项目自己的工作项"}
      </span>
    </div> : null}
    <Summary analysisHref={analysisHref} view={view} />
    {view.restrictions.length ? <p className="project-overview__note">{view.restrictions.join(" ")}</p> : null}
    <div className="project-overview__grid">
      <StagesCard view={view} />
      <FlowCard analysisHref={analysisHref} view={view} />
      <MilestonesCard view={view} />
      <DecisionsCard view={view} />
      <WipCard view={view} />
      <CapacityCard view={view} />
      <RecentCard view={view} />
    </div>
  </section>;
}
