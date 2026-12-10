import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Tag } from "@douyinfe/semi-ui";
import { IconRefresh } from "@douyinfe/semi-icons";
import type { AssistantScopeInput, IssueStatus, ReportsAssistantScopeData } from "@yfp/contracts";

import { projectHref, useWorkspace } from "@/components/workspace";
import { useWorkspacePanel } from "@/components/workspace-panel";
import { ItemStatusTag } from "@/components/work-view";
import { formatDate, formatDateTime } from "@/lib/format";
import { type WorkItem, type WorkQuery, workApi } from "@/lib/work-api";
import { reportApi } from "@/lib/report-api";
import {
  isPersonalScope,
  reportsTeamScopeData,
  workProjectScopeData,
} from "@/lib/assistant-scope";
import "./agent-work-context.css";

const LIST_LIMIT = 5;
const openStatuses: IssueStatus[] = ["triage", "backlog", "planned", "active", "review"];
const assignmentMeta = {
  pending_ack: { color: "orange", label: "待确认安排" },
  accepted: { color: "green", label: "已确认安排" },
  conflict: { color: "red", label: "安排有冲突" },
} as const;

export type AgentWorkContextProps = {
  scope: AssistantScopeInput | null;
  onPrompt: (text: string) => void;
  disabled?: boolean;
  businessAvailable?: boolean;
};

type Metric = {
  label: string;
  value: number | undefined;
  prompt: string;
};

type WorkListProps = {
  empty: string;
  error: unknown;
  items: WorkItem[] | undefined;
  loading: boolean;
  onOpen: (id: string) => void;
  onPrompt: (item: WorkItem) => void;
  onRetry: () => void;
  promptDisabled: boolean;
  total: number | undefined;
  viewMore: string;
};

function scopeTitle(scope: AssistantScopeInput, projectName: string | undefined, issue: WorkItem | undefined): string {
  if (isPersonalScope(scope)) return "我的工作";
  const reports = reportsTeamScopeData(scope);
  if (reports) return "团队报告分析";
  const work = workProjectScopeData(scope);
  if (!work) return `${scope.owner} / ${scope.type}`;
  if (work.issueId) return issue?.title ?? `工作项 ${work.issueId.slice(0, 8)}`;
  return projectName ?? `项目 ${work.projectId.slice(0, 8)}`;
}

function itemPrompt(item: WorkItem, scope: AssistantScopeInput, manager: boolean): string {
  const work = `工作项 #${item.id}《${item.title}》`;
  if (reportsTeamScopeData(scope)) return `结合当前报告范围分析 ${work}；安排工作前核验实际项目权限、候选人与容量。`;
  if (isPersonalScope(scope)) {
    return `请在当前个人工作范围内读取并分析 ${work} 的当前状态、时间安排、阻塞风险和下一步建议。只提供分析，不要修改工作项或安排。`;
  }
  const workScope = workProjectScopeData(scope);
  if (workScope?.issueId) {
    return `请基于当前工作项固定范围，分析 ${work} 的当前状态、待确认事项、阻塞风险和下一步建议。`;
  }
  if (manager) {
    return `请在当前项目固定范围内分析 ${work} 的当前状态、阻塞风险和下一步；如建议派单，先核查候选人资格和容量，提案必须保持待人工审批。`;
  }
  return `请在当前项目固定范围内分析 ${work} 的当前状态、阻塞风险和下一步；仅在我已确认负责时，建议是否开始执行或提交验收。`;
}

function summaryPrompt(scope: AssistantScopeInput, manager: boolean, kind: "open" | "active" | "pending" | "overdue", value: number): string {
  const count = `${value} 项`;
  if (isPersonalScope(scope)) {
    const requests = {
      open: `分析我的未完成工作（当前统计 ${count}）并按优先级给出下一步。`,
      active: `分析我进行中的工作（当前统计 ${count}）的进展、阻塞和下一步。`,
      pending: `分析待我确认的安排（当前统计 ${count}），说明需要我确认或反馈的事项。`,
      overdue: `分析我已逾期的承诺（当前统计 ${count}），说明风险和可行的推进建议。`,
    };
    return `请只在当前个人工作范围内，${requests[kind]}`;
  }
  const requests = {
    open: `分析当前项目未完成工作（当前统计 ${count}）的优先级和推进风险。`,
    active: `分析当前项目进行中的工作（当前统计 ${count}）的进展、阻塞和下一步。`,
    pending: `分析当前项目待确认安排（当前统计 ${count}）的影响和待处理事项。`,
    overdue: `分析当前项目已逾期承诺（当前统计 ${count}）的风险和可行方案。`,
  };
  const managerNote = manager ? "如涉及派单，先核查候选人资格和容量，且仅可创建待人工审批的提案。" : "不要建议改派、改期、完成或取消工作项。";
  return `请只在当前项目固定范围内，${requests[kind]}${managerNote}`;
}

function ScopePermission({ scope, manager }: { scope: AssistantScopeInput; manager: boolean }) {
  const text = isPersonalScope(scope)
    ? "仅读取你的工作与安排；不会创建、改派或更新工作项。"
    : manager
      ? "可读取候选人与容量，并创建待人工审批的派单提案；不会自动批准。"
      : "仅读取获权内容；只能在已确认负责的工作项上开始工作或提交验收。";
  return <p className="agent-work-context__permission">{text}</p>;
}

function SummaryGrid({ metrics, disabled, onPrompt }: { metrics: Metric[]; disabled: boolean; onPrompt: (text: string) => void }) {
  return <div className="agent-work-context__summary" aria-label="工作统计">
    {metrics.map(metric => <Button
      aria-label={metric.value === undefined ? `${metric.label}统计尚未加载` : `让 Agent 分析${metric.label}，当前 ${metric.value} 项`}
      className="agent-work-context__metric"
      disabled={disabled || metric.value === undefined}
      key={metric.label}
      onClick={() => onPrompt(metric.prompt)}
      theme="borderless"
      type="tertiary"
    >
      <strong>{metric.value === undefined ? "—" : metric.value}</strong>
      <span>{metric.label}</span>
    </Button>)}
  </div>;
}

function QueryError({ error, onRetry, title }: { error: unknown; onRetry: () => void; title: string }) {
  return <Banner
    bordered
    closeIcon={null}
    description={<div className="agent-work-context__error"><span>{error instanceof Error ? error.message : title}</span><Button onClick={onRetry} size="small" theme="borderless" type="tertiary">重试</Button></div>}
    fullMode={false}
    title={title}
    type="danger"
  />;
}

function WorkRow({ item, onOpen, onPrompt, promptDisabled }: {
  item: WorkItem;
  onOpen: (id: string) => void;
  onPrompt: (item: WorkItem) => void;
  promptDisabled: boolean;
}) {
  const assignment = item.assignmentStatus ? assignmentMeta[item.assignmentStatus] : null;
  const dates = [
    item.plannedStart ? `计划开始 ${formatDate(item.plannedStart)}` : null,
    item.plannedEnd ? `计划结束 ${formatDate(item.plannedEnd)}` : null,
    item.committedDueAt ? `承诺截止 ${formatDateTime(item.committedDueAt)}` : item.targetDate ? `目标 ${formatDate(item.targetDate)}` : null,
  ].filter((value): value is string => Boolean(value));

  return <article className="agent-work-context__row">
    <div className="agent-work-context__row-main">
      <Button className="agent-work-context__title" onClick={() => onOpen(item.id)} theme="borderless" type="tertiary">{item.title}</Button>
      <span className="agent-work-context__id" title={item.id}>#{item.id.slice(0, 8)}</span>
      <div className="agent-work-context__tags"><ItemStatusTag item={item} />{assignment ? <Tag color={assignment.color} size="small" type="light">{assignment.label}</Tag> : null}{item.blockedReason ? <Tag color="red" size="small" type="light">已阻塞</Tag> : null}</div>
      {dates.length ? <p className="agent-work-context__dates">{dates.join(" · ")}</p> : null}
      {item.blockedReason ? <p className="agent-work-context__blocked">阻塞：{item.blockedReason}</p> : null}
    </div>
    <div className="agent-work-context__row-actions">
      <Button aria-label={`让 Agent 分析工作项 ${item.title}`} disabled={promptDisabled} onClick={() => onPrompt(item)} size="small">交给 Agent</Button>
      <Button aria-label={`查看工作项 ${item.title}`} onClick={() => onOpen(item.id)} size="small" theme="borderless" type="tertiary">查看</Button>
    </div>
  </article>;
}

function WorkList({ empty, error, items, loading, onOpen, onPrompt, onRetry, promptDisabled, total, viewMore }: WorkListProps) {
  if (loading) return <p className="agent-work-context__state" role="status">正在加载近期未完成工作…</p>;
  if (error) return <QueryError error={error} onRetry={onRetry} title="工作列表暂时无法加载" />;
  if (!items || total === undefined) return null;
  if (items.length === 0) return <p className="agent-work-context__state">{empty}</p>;
  return <>
    <div className="agent-work-context__rows">{items.map(item => <WorkRow item={item} key={item.id} onOpen={onOpen} onPrompt={onPrompt} promptDisabled={promptDisabled} />)}</div>
    <footer className="agent-work-context__list-footer">
      <span>已显示 {items.length} / {total} 项</span>
      {total > items.length ? <Link aria-label={`查看全部 ${total} 项未完成工作`} to={viewMore}>查看全部</Link> : null}
    </footer>
  </>;
}

export function AgentWorkContext({ scope, onPrompt, disabled = false, businessAvailable = true }: AgentWorkContextProps) {
  const { workContext } = useWorkspace();
  const projects = workContext?.projects ?? [];
  const panel = useWorkspacePanel();
  const queryClient = useQueryClient();
  const personalScope = isPersonalScope(scope);
  const workScope = workProjectScopeData(scope);
  const reportsScope = reportsTeamScopeData(scope);
  const isIssueScope = Boolean(workScope?.issueId);
  const isProjectScope = Boolean(workScope && !workScope.issueId);
  const projectId = workScope?.projectId ?? null;
  const project = projects.find(candidate => candidate.id === projectId);
  const manager = project?.role === "manager";
  // Every member reads all of the project's work.
  const projectMode: WorkQuery["mode"] = "project";

  const projectBaseQuery = useMemo<Omit<WorkQuery, "schedule" | "page" | "pageSize">>(() => ({
    projectId: projectId ?? "",
    mode: projectMode,
    includeDescendants: false,
    status: [],
    assigneeId: null,
    assignmentStatus: null,
    overdue: false,
    priority: null,
    kind: null,
    search: "",
  }), [projectId, projectMode]);

  const personalSummary = useQuery({
    queryKey: ["agent-work-context", "personal", "summary"] as const,
    queryFn: () => workApi.personalWorkSummary({}),
    enabled: businessAvailable && personalScope,
  });
  const personalItems = useQuery({
    queryKey: ["agent-work-context", "personal", "items", "open"] as const,
    queryFn: () => workApi.personalWork({ relation: "all", status: openStatuses, sort: "updated", page: 1, pageSize: LIST_LIMIT }),
    enabled: businessAvailable && personalScope,
  });
  const projectSummary = useQuery({
    queryKey: ["agent-work-context", "project", projectId, "summary", projectMode] as const,
    queryFn: () => workApi.workSummary(projectBaseQuery),
    enabled: businessAvailable && isProjectScope && Boolean(projectId),
  });
  const projectItems = useQuery({
    queryKey: ["agent-work-context", "project", projectId, "items", "open", projectMode] as const,
    queryFn: () => workApi.workItems({ ...projectBaseQuery, status: openStatuses, schedule: "all", page: 1, pageSize: LIST_LIMIT }),
    enabled: businessAvailable && isProjectScope && Boolean(projectId),
  });
  const issue = useQuery({
    queryKey: ["agent-work-context", "issue", workScope?.issueId ?? null] as const,
    queryFn: () => workApi.issue(workScope?.issueId ?? ""),
    enabled: businessAvailable && isIssueScope,
  });

  const issueMatchesScope = !isIssueScope || !issue.data || issue.data.projectId === projectId;
  const title = scope ? scopeTitle(scope, project?.name, issueMatchesScope ? issue.data : undefined) : "未选择会话";
  const projectOpen = projectSummary.data ? projectSummary.data.total - projectSummary.data.byStatus.done - projectSummary.data.byStatus.cancelled : undefined;
  const personalMetrics: Metric[] = [
    { label: "未完成", value: personalSummary.data?.counts.open, prompt: scope ? summaryPrompt(scope, manager, "open", personalSummary.data?.counts.open ?? 0) : "" },
    { label: "进行中", value: personalSummary.data?.byStatus.active, prompt: scope ? summaryPrompt(scope, manager, "active", personalSummary.data?.byStatus.active ?? 0) : "" },
    { label: "待确认", value: personalSummary.data?.counts.pendingConfirmation, prompt: scope ? summaryPrompt(scope, manager, "pending", personalSummary.data?.counts.pendingConfirmation ?? 0) : "" },
    { label: "已逾期", value: personalSummary.data?.counts.overdue, prompt: scope ? summaryPrompt(scope, manager, "overdue", personalSummary.data?.counts.overdue ?? 0) : "" },
  ];
  const projectMetrics: Metric[] = [
    { label: "未完成", value: projectOpen, prompt: scope ? summaryPrompt(scope, manager, "open", projectOpen ?? 0) : "" },
    { label: "进行中", value: projectSummary.data?.byStatus.active, prompt: scope ? summaryPrompt(scope, manager, "active", projectSummary.data?.byStatus.active ?? 0) : "" },
    { label: "待确认", value: projectSummary.data?.pendingConfirmation, prompt: scope ? summaryPrompt(scope, manager, "pending", projectSummary.data?.pendingConfirmation ?? 0) : "" },
    { label: "已逾期", value: projectSummary.data?.overdue, prompt: scope ? summaryPrompt(scope, manager, "overdue", projectSummary.data?.overdue ?? 0) : "" },
  ];

  function prompt(text: string) {
    if (!disabled && businessAvailable) onPrompt(text);
  }

  if (!scope) {
    return <section className="agent-work-context" aria-label="Agent 工作上下文">
      <header className="agent-work-context__header"><div><p className="agent-work-context__eyebrow">工作上下文</p><h2>{title}</h2></div></header>
      <p className="agent-work-context__state">选择一个会话后，将显示该会话固定范围内的真实工作数据。</p>
    </section>;
  }

  if (!businessAvailable) {
    return <section className="agent-work-context" aria-label="Agent 工作上下文">
      <header className="agent-work-context__header"><div><p className="agent-work-context__eyebrow">工作上下文</p><h2>{title}</h2></div></header>
      <p className="agent-work-context__disabled" role="status">当前部署未提供此范围的业务能力；会话、历史和设置仍可使用。</p>
    </section>;
  }
  if (reportsScope) return <ReportAnalysisContext data={reportsScope} disabled={disabled} onPrompt={onPrompt} />;
  if (!personalScope && !workScope) {
    return <section className="agent-work-context" aria-label="Agent 工作上下文">
      <header className="agent-work-context__header"><div><p className="agent-work-context__eyebrow">工作上下文</p><h2>{title}</h2></div></header>
      <p className="agent-work-context__state">此固定范围不提供工作数据面板。</p>
    </section>;
  }

  const metrics = personalScope ? personalMetrics : projectMetrics;
  const summary = personalScope ? personalSummary : projectSummary;
  const items = personalScope ? personalItems : projectItems;
  const shortcuts = personalScope
    ? [
      { label: "分析我的待办", text: "请在当前个人工作范围内，汇总我需要推进、确认或评审的工作，并给出下一步建议。" },
      { label: "识别安排风险", text: "请在当前个人工作范围内，查看我的承诺安排，指出冲突或逾期风险。" },
    ]
    : workScope?.issueId
      ? [{ label: "分析当前工作项", text: `请基于当前工作项固定范围，分析 #${workScope.issueId} 的进展、待确认事项、阻塞风险和下一步。` }]
      : manager
        ? [
          { label: "分析项目风险", text: "请在当前项目固定范围内，分析未完成工作、阻塞和逾期风险，并给出推进建议。" },
          { label: "建议派单", text: "请在当前项目固定范围内，基于候选人资格与容量，为合适的未分配 backlog 工作建议派单；如创建提案，必须保持待人工审批，不得自动批准。" },
        ]
        : [{ label: "分析可推进工作", text: "请在当前项目固定范围内，分析我已确认负责或可推进的工作，并建议下一步；不要改派、改期、完成或取消工作项。" }];

  return <section className="agent-work-context" aria-label="Agent 工作上下文">
    <header className="agent-work-context__header">
      <div><p className="agent-work-context__eyebrow">工作上下文</p><h2 title={title}>{title}</h2></div>
      <Button aria-label="刷新工作上下文" icon={<IconRefresh />} onClick={() => void queryClient.invalidateQueries({ queryKey: ["agent-work-context"] })} size="small" theme="borderless" type="tertiary" />
    </header>
    <ScopePermission manager={manager} scope={scope} />
    {disabled ? <p className="agent-work-context__disabled" role="status">Agent 当前不可用；仍可查看工作上下文。</p> : null}

    {isIssueScope ? <section className="agent-work-context__section" aria-label="当前工作项">
      <div className="agent-work-context__section-heading"><h3>当前工作项</h3></div>
      {issue.isPending ? <p className="agent-work-context__state" role="status">正在加载当前工作项…</p> : issue.isError ? <QueryError error={issue.error} onRetry={() => void issue.refetch()} title="当前工作项暂时无法加载" /> : !issueMatchesScope ? <Banner bordered closeIcon={null} description="当前工作项不属于选定项目，无法在此范围显示。" fullMode={false} type="warning" /> : issue.data ? <WorkRow item={issue.data} onOpen={panel.openDetail} onPrompt={item => prompt(itemPrompt(item, scope, manager))} promptDisabled={disabled} /> : <p className="agent-work-context__state">当前工作项没有可显示的数据。</p>}
    </section> : <>
      <section className="agent-work-context__section" aria-label="工作统计">
        <div className="agent-work-context__section-heading"><h3>工作统计</h3><span>{summary.data ? `共 ${summary.data.total} 项` : null}</span></div>
        <SummaryGrid disabled={disabled} metrics={metrics} onPrompt={prompt} />
        {summary.isPending ? <p className="agent-work-context__summary-note" role="status">正在加载统计…</p> : null}
        {summary.isError ? <QueryError error={summary.error} onRetry={() => void summary.refetch()} title="工作统计暂时无法加载" /> : null}
      </section>
      <section className="agent-work-context__section" aria-label="近期未完成工作">
        <div className="agent-work-context__section-heading"><h3>近期未完成</h3>{items.data ? <span>共 {items.data.total} 项</span> : null}</div>
        <WorkList
          empty="当前范围暂无未完成工作。"
          error={items.isError ? items.error : null}
          items={items.data?.items}
          loading={items.isPending}
          onOpen={panel.openDetail}
          onPrompt={item => prompt(itemPrompt(item, scope, manager))}
          onRetry={() => void items.refetch()}
          promptDisabled={disabled}
          total={items.data?.total}
          viewMore={personalScope ? "/workbench" : projectHref("/tasks", workScope!.projectId)}
        />
      </section>
    </>}
    <section className="agent-work-context__shortcuts" aria-label="Agent 快捷提示">
      <span>快捷提示</span>
      <div>{shortcuts.map(shortcut => <Button disabled={disabled} key={shortcut.label} onClick={() => prompt(shortcut.text)} size="small" theme="borderless" type="tertiary">{shortcut.label}</Button>)}</div>
    </section>
  </section>;
}

function ReportAnalysisContext({ data, onPrompt, disabled }: {
  data: ReportsAssistantScopeData; onPrompt: (text: string) => void; disabled: boolean;
}) {
  const query = useQuery({
    queryKey: ["agent-work-context", "reports", data],
    queryFn: () => reportApi.team({
      teamId: data.teamId, kind: data.reportKind, date: data.date,
      ...(data.personId ? { personId: data.personId } : {}), page: 1, pageSize: LIST_LIMIT,
    }),
  });
  return <section className="agent-work-context" aria-label="报告分析上下文">
    <header className="agent-work-context__header"><div><p className="agent-work-context__eyebrow">固定分析范围</p><h2>{query.data?.teamName ?? "团队报告"}</h2></div><Button aria-label="刷新报告上下文" icon={<IconRefresh />} onClick={() => void query.refetch()} theme="borderless" /></header>
    <p className="agent-work-context__report-meta">{data.date} · {{ daily: "日报", weekly: "周报", monthly: "月报" }[data.reportKind]} · {data.personId ? "指定人员" : "全体授权人员"}</p>
    <p className="agent-work-context__permission">仅分析已提交正文；报告权限不等于派工权限，派工仍需项目管理权限与人工审批。</p>
    {query.isPending ? <p role="status">正在读取报告…</p> : query.error ? <QueryError error={query.error} onRetry={() => void query.refetch()} title="报告范围不可用" /> : query.data ? <>
      <p className="agent-work-context__report-summary">应提交 {query.data.required} · 已提交 {query.data.submitted} · 待提交 {query.data.pending} · 已逾期 {query.data.overdue}</p>
      <div className="agent-work-context__rows">{query.data.rows.map(row => <article className="agent-work-context__row" key={row.person.id}>
        <div><strong>{row.person.name}</strong><p>{row.report?.content.sections.progress || (row.status === "submitted" ? "已提交，查看完整正文" : row.status === "overdue" ? "逾期未提交" : row.status === "pending" ? "待提交" : "无需提交")}</p>
          {row.report ? <Link to={`/reports?report=${row.report.id}`}>查看报告</Link> : null}</div>
      </article>)}</div>
      <div className="agent-work-context__report-actions"><Button disabled={disabled} onClick={() => onPrompt("读取当前固定范围全部分页的已提交报告，归纳实际进展、阻塞与下一步，保留来源，不推断未提交人员没有工作。")}>分析工作内容</Button>
      <Link to={`/reports?view=team&team=${data.teamId}&kind=${data.reportKind}&date=${data.date}`}>返回团队报告</Link></div>
    </> : null}
  </section>;
}
