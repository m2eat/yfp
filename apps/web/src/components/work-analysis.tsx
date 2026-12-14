import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Banner, Button, Checkbox, Input, Pagination, Select, Tag } from "@douyinfe/semi-ui";
import { issueKinds, issuePriorities, type FlowDurations, type IssuePriority } from "@yfp/contracts";
import type {
  PlanBaselineScopeInput,
  WorkAnalysisIssue,
  WorkAnalysisLoad,
  WorkAnalysisMetric,
  WorkAnalysisQuery,
  WorkAnalysisView,
  WorkAnalysisWait,
} from "@yfp/contracts";
import { IconRefresh } from "@douyinfe/semi-icons";

import { PlanBaselinePanel } from "@/components/plan-baseline";
import { ItemStatusTag, WorkStatusTag, workKindMeta, workPriorityMeta, workStatusMeta } from "@/components/work-view";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { useWorkspace } from "@/components/workspace";
import { formatDate, formatHours } from "@/lib/format";
import { workApi } from "@/lib/work-api";

import "./work-analysis.css";

type AnalysisScope = WorkAnalysisQuery["scope"];
type AnalysisFilters = WorkAnalysisQuery;

type ParsedAnalysisFilters = { query: AnalysisFilters; invalidReason: string | null };
type AnalysisOptions = WorkAnalysisView["options"];

type WorkAnalysisSurfaceProps = {
  currentProject: { id: string; name: string };
  onOpenDetail: (issueId: string, source: "analysis" | "baseline") => void;
  onLoadedItems: (items: { id: string }[]) => void;
};

const metricCards: Array<{ metric: WorkAnalysisMetric; label: string; description: string }> = [
  { metric: "all", label: "全部", description: "当前查询集合" },
  { metric: "open", label: "未终结", description: "不含待分诊" },
  { metric: "triage", label: "待分诊", description: "当前待处理请求" },
  { metric: "overdue", label: "承诺逾期", description: "仅已承诺截止" },
  { metric: "targetRisk", label: "目标风险", description: "当前风险窗口" },
  { metric: "pendingConfirmation", label: "待确认", description: "当前安排反馈" },
  { metric: "conflicts", label: "安排冲突", description: "当前安排反馈" },
  { metric: "review", label: "待评审", description: "当前评审状态" },
  { metric: "blocked", label: "已阻塞", description: "有实际阻塞原因" },
  { metric: "stale", label: "记录陈旧", description: "当前陈旧规则" },
  { metric: "completed", label: "周期完成", description: "统计周内事件去重" },
  { metric: "reopened", label: "周期重开", description: "统计周内事件去重" },
  { metric: "cancelled", label: "周期取消", description: "统计周内事件去重" },
];

const statusOptions = Object.entries(workStatusMeta).map(([value, metadata]) => ({ value, label: metadata.label }));

const baselineScopeParameters: Record<string, true> = {
  analysisScope: true,
  analysisProject: true,
  analysisTeam: true,
  analysisDescendants: true,
  analysisWeek: true,
};
const priorityOptions = Object.entries(workPriorityMeta).map(([value, metadata]) => ({ value, label: metadata.label }));
const kindOptions = Object.entries(workKindMeta).map(([value, label]) => ({ value, label }));
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isUuid(value: string | null): value is string {
  return Boolean(value && uuidPattern.test(value));
}

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isMonday(value: string): boolean {
  return isDate(value) && new Date(`${value}T00:00:00Z`).getUTCDay() === 1;
}

function mondayForDate(value: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

function currentWeek(timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)!.value;
  return mondayForDate(`${part("year")}-${part("month")}-${part("day")}`);
}

type FormatTime = (timestamp: string) => string;

function positiveInteger(value: string | null, maximum: number): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= maximum ? parsed : null;
}

function oneOf<T extends string>(value: string | null, values: readonly T[]): value is T {
  return Boolean(value && values.includes(value as T));
}

function parseAnalysisFilters(params: URLSearchParams, currentProjectId: string, timezone: string): ParsedAnalysisFilters {
  const rawScope = params.get("analysisScope");
  const scope: AnalysisScope = rawScope === null ? "project" : rawScope === "managed" || rawScope === "team" || rawScope === "project" ? rawScope : "project";
  const invalid: string[] = [];
  if (rawScope !== null && rawScope !== scope) invalid.push("范围");

  const rawProjectId = params.get("analysisProject");
  const rawTeamId = params.get("analysisTeam");
  const projectId = scope === "project" ? rawProjectId ?? currentProjectId : undefined;
  const teamId = scope === "team" ? rawTeamId ?? undefined : undefined;
  if (scope === "project" && !isUuid(projectId ?? null)) invalid.push("项目");
  if (scope === "team" && !isUuid(teamId ?? null)) invalid.push("团队");

  const rawDescendants = params.get("analysisDescendants");
  const includeDescendants = rawDescendants === "1";
  if (rawDescendants !== null && rawDescendants !== "1") invalid.push("子项目范围");
  if (includeDescendants && scope !== "project") invalid.push("子项目范围");

  const rawWeekStart = params.get("analysisWeek");
  const weekStart = rawWeekStart ?? currentWeek(timezone);
  if (!isMonday(weekStart)) invalid.push("统计周");

  const rawPersonId = params.get("analysisPerson");
  if (rawPersonId !== null && !isUuid(rawPersonId)) invalid.push("人员");
  const rawKind = params.get("analysisKind");
  if (rawKind !== null && !oneOf(rawKind, ["feature", "issue"] as const)) invalid.push("类型");
  const rawPriority = params.get("analysisPriority");
  if (rawPriority !== null && !oneOf(rawPriority, issuePriorities)) invalid.push("优先级");
  const rawStatus = params.get("analysisStatus");
  if (rawStatus !== null && !oneOf(rawStatus, ["triage", "backlog", "planned", "active", "review", "done", "cancelled"] as const)) invalid.push("状态");
  const rawMetric = params.get("analysisMetric");
  const metricValues = metricCards.map(card => card.metric);
  if (rawMetric !== null && !oneOf(rawMetric, metricValues)) invalid.push("指标");
  const rawPage = params.get("analysisPage");
  const page = rawPage === null ? 1 : positiveInteger(rawPage, 100_000);
  if (page === null) invalid.push("页码");
  const search = (params.get("analysisQ") ?? "").trim();
  if (search.length > 200) invalid.push("搜索词");

  const query: AnalysisFilters = {
    scope,
    projectId: isUuid(projectId ?? null) ? projectId : undefined,
    teamId: isUuid(teamId ?? null) ? teamId : undefined,
    includeDescendants,
    weekStart,
    personId: isUuid(rawPersonId) ? rawPersonId : undefined,
    kind: oneOf(rawKind, issueKinds) ? rawKind : undefined,
    priority: oneOf(rawPriority, issuePriorities) ? rawPriority : undefined,
    status: oneOf(rawStatus, ["triage", "backlog", "planned", "active", "review", "done", "cancelled"] as const) ? rawStatus : undefined,
    search,
    metric: oneOf(rawMetric, metricValues) ? rawMetric : "all",
    page: page ?? 1,
    pageSize: 20,
  };
  return { query, invalidReason: invalid.length ? `链接中的${invalid.join("、")}参数无效；不会改用其他管理范围。` : null };
}

function uniqueOptions(items: Array<{ id: string; name: string }>) {
  const nameCounts = new Map<string, number>();
  for (const item of items) nameCounts.set(item.name, (nameCounts.get(item.name) ?? 0) + 1);
  return items.map(item => ({
    value: item.id,
    label: nameCounts.get(item.name) === 1 ? item.name : `${item.name} · ${item.id.slice(0, 8)}`,
  }));
}

function secondsValue(seconds: number | null): string {
  if (seconds === null) return "未知";
  if (seconds === 0) return "0 分钟";
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes ? `${hours} 小时 ${remainingMinutes} 分钟` : `${hours} 小时`;
}

function durationValue(seconds: number | null, knownCount: number, unknownCount: number): string {
  if (seconds !== null) return secondsValue(seconds);
  return knownCount === 0 && unknownCount === 0 ? "暂无记录" : "未知";
}

function waitValue(wait: WorkAnalysisWait | null, emptyLabel: string): string {
  if (!wait) return emptyLabel;
  return wait.seconds === null ? "起始时间未知" : `已等待 ${secondsValue(wait.seconds)}`;
}

function personName(person: WorkAnalysisIssue["assignee"], emptyLabel: string): string {
  return person ? `${person.name}${person.active ? "" : "（已停用）"}` : emptyLabel;
}

function optionValue(value: string | number | Array<string | number> | undefined): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function ScopeFacts({ view, formatTime, formatDay }: { view: WorkAnalysisView; formatTime: FormatTime; formatDay: FormatTime }) {
  const projectNames = view.scope.projects.map(project => project.name).join("、");
  return <section className="work-analysis__scope" aria-label="分析覆盖范围">
    <div className="work-analysis__scope-facts">
      <div><span>数据截点</span><strong><time dateTime={view.asOf}>{formatTime(view.asOf)}</time></strong></div>
      <div><span>时区</span><strong>{view.timezone}</strong></div>
      <div><span>统计周</span><strong>{formatDay(view.window.start)} 至 {formatDay(view.window.endExclusive)}（结束日不含）</strong></div>
      <div><span>覆盖项目</span><strong>{projectNames || "当前授权范围内没有可显示项目"}</strong></div>
    </div>
    <Banner bordered closeIcon={null} description={view.scope.notice} fullMode={false} title={view.scope.coverage === "authorized_only" ? "仅统计当前获授权范围" : "统计覆盖范围"} type="info" />
  </section>;
}

function MetricCards({ view, query, onMetric }: { view: WorkAnalysisView; query: AnalysisFilters; onMetric: (metric: WorkAnalysisMetric) => void }) {
  return <section aria-labelledby="work-analysis-metrics-title" className="work-analysis__section">
    <header className="work-analysis__section-heading"><div><h2 id="work-analysis-metrics-title">生命周期指标</h2><p>点击任一指标，以完全相同的服务器筛选条件查看来源工作项。</p></div></header>
    <div className="work-analysis__metric-grid">
      {metricCards.map(card => {
        const description = card.metric === "targetRisk"
          ? `已过期或未来 ${view.rules.targetRiskDays} 天`
          : card.metric === "stale"
            ? `非终结工作项超过 ${view.rules.issueStaleDays} 天未更新`
            : card.description;
        return <Button aria-pressed={query.metric === card.metric} className="work-analysis__metric" data-active={query.metric === card.metric || undefined} key={card.metric} onClick={() => onMetric(card.metric)} theme="borderless">
          <span>{card.label}</span><strong>{view.counts[card.metric]}</strong><small>{description}</small>
        </Button>;
      })}
    </div>
  </section>;
}

function DistributionCards({ view, onPriority, onStatus }: { view: WorkAnalysisView; onPriority: (priority: IssuePriority) => void; onStatus: (status: WorkAnalysisIssue["status"]) => void }) {
  return <section aria-label="状态和优先级分布" className="work-analysis__distribution">
    <article><h2>按阶段</h2><div>{Object.entries(workStatusMeta).map(([status, metadata]) => <Button aria-label={`查看${metadata.label}工作项`} key={status} onClick={() => onStatus(status as WorkAnalysisIssue["status"])} theme="borderless"><span>{metadata.label}</span><strong>{view.byStatus[status as WorkAnalysisIssue["status"]]}</strong></Button>)}</div></article>
    {view.byProjectStatus.length > 0 ? <article><h2>按项目状态</h2><div>{view.byProjectStatus.map(entry => {
      const projectName = view.scope.projects.length > 1 ? view.scope.projects.find(project => project.id === entry.projectId)?.name : null;
      return <span className="work-analysis__status-count" key={entry.statusId} title={`阶段：${workStatusMeta[entry.stage].label}`}>
        <Tag color={entry.color} size="small" type="light">{projectName ? `${projectName} · ${entry.name}` : entry.name}</Tag><strong>{entry.count}</strong>
      </span>;
    })}</div></article> : null}
    <article><h2>按优先级</h2><div>{Object.entries(workPriorityMeta).map(([priority, metadata]) => <Button aria-label={`查看${metadata.label}优先级工作项`} key={priority} onClick={() => onPriority(priority as IssuePriority)} theme="borderless"><span>{metadata.label}</span><strong>{view.byPriority[priority as IssuePriority]}</strong></Button>)}</div></article>
  </section>;
}

function DurationFacts({ view }: { view: WorkAnalysisView }) {
  const durations = view.durations;
  const facts = [
    ["当前工作平均年龄", durationValue(durations.averageAgeSeconds, durations.ageKnownCount, durations.ageUnknownCount), durations.ageKnownCount, durations.ageUnknownCount],
    ["当前已完成项平均时长", durationValue(durations.averageCompletionSeconds, durations.completionKnownCount, durations.completionUnknownCount), durations.completionKnownCount, durations.completionUnknownCount],
    ["当前评审等待", durationValue(durations.currentReviewSeconds, view.counts.review - durations.currentReviewUnknownCount, durations.currentReviewUnknownCount), view.counts.review - durations.currentReviewUnknownCount, durations.currentReviewUnknownCount],
    ["当前阻塞等待", durationValue(durations.currentBlockedSeconds, view.counts.blocked - durations.currentBlockedUnknownCount, durations.currentBlockedUnknownCount), view.counts.blocked - durations.currentBlockedUnknownCount, durations.currentBlockedUnknownCount],
    ["统计周评审等待", secondsValue(durations.periodReviewSeconds), null, durations.periodReviewUnknownCount],
    ["统计周阻塞等待", secondsValue(durations.periodBlockedSeconds), null, durations.periodBlockedUnknownCount],
  ] as const;
  return <section aria-labelledby="work-analysis-duration-title" className="work-analysis__section">
    <header className="work-analysis__section-heading"><div><h2 id="work-analysis-duration-title">周期与等待时长</h2><p>只有有实际来源事件的时长才会显示；未知不以 0 代替。</p></div></header>
    <dl className="work-analysis__duration-grid">{facts.map(([label, value, known, unknown]) => <div key={label}><dt>{label}</dt><dd>{value}</dd><small>{known === null ? "窗口内来源区间" : known > 0 ? `已知 ${known} 项` : "暂无已知项"}{unknown > 0 ? ` · 未知 ${unknown} 项` : ""}</small></div>)}</dl>
  </section>;
}

function flowValue(durations: FlowDurations): string {
  return durations.medianSeconds === null ? "暂无" : `${secondsValue(durations.medianSeconds)}（85% ≤ ${secondsValue(durations.p85Seconds!)}）`;
}

/** Project scope only: stays, send-backs, handoff waits, throughput and cycle time, from status history. */
function FlowFacts({ projectId }: { projectId: string }) {
  const [weeks, setWeeks] = useState(4);
  const flow = useQuery({ queryKey: ["flow-metrics", projectId, weeks], queryFn: () => workApi.flowMetrics(projectId, weeks), staleTime: 60_000 });
  return <section aria-labelledby="work-analysis-flow-title" className="work-analysis__section">
    <header className="work-analysis__section-heading">
      <div><h2 id="work-analysis-flow-title">流动</h2><p>来自状态历史：每个状态停留多久、在哪里被打回、移交后等多久。状态历史开始之前的工作计为未知。</p></div>
      <Select aria-label="统计周数" onChange={value => setWeeks(Number(value))} optionList={[2, 4, 8, 12].map(value => ({ value, label: `最近 ${value} 周` }))} size="small" value={weeks} />
    </header>
    {flow.isPending ? <p className="text-sm text-muted-foreground">正在计算…</p> : flow.isError ? <ErrorPanel error={flow.error} onRetry={() => flow.refetch()} title="无法读取流动度量" /> : <>
      <dl className="work-analysis__duration-grid">
        <div><dt>周期时间（进入进行中 → 完成）</dt><dd>{flowValue(flow.data.cycle)}</dd><small>已知 {flow.data.cycle.count} 项{flow.data.cycle.unknown ? ` · 未知 ${flow.data.cycle.unknown} 项` : ""}</small></div>
        <div><dt>移交后等待</dt><dd>{flowValue(flow.data.handoffWait)}</dd><small>{flow.data.handoffWait.count} 次移交</small></div>
        <div><dt>每周完成</dt><dd>{flow.data.throughput.map(week => week.done).join(" / ")}</dd><small>自 {flow.data.throughput[0]?.weekStart} 起逐周</small></div>
      </dl>
      <div className="work-analysis__flow-scroll"><table className="work-analysis__flow-table">
        <thead><tr><th>状态</th><th>停留（中位数）</th><th>当前</th><th>最久</th><th>进入 / 打回</th><th>移交等待</th></tr></thead>
        <tbody>{flow.data.statuses.filter(status => status.stage !== "done" && status.stage !== "cancelled").map(status => <tr key={status.statusId}>
          <td><Tag color={status.color} size="small" type="light">{status.name}</Tag></td>
          <td>{flowValue(status.stay)}</td>
          <td>{status.current}</td>
          <td>{status.oldestCurrentSeconds === null ? status.currentUnknown ? "未知" : "—" : secondsValue(status.oldestCurrentSeconds)}
            {status.currentUnknown && status.oldestCurrentSeconds !== null ? <small className="text-muted-foreground">（另有 {status.currentUnknown} 项未知）</small> : null}</td>
          <td>{status.entries} / {status.sentBack}{status.sendBackRate !== null && status.sentBack > 0 ? `（${Math.round(status.sendBackRate * 100)}%）` : ""}</td>
          <td>{flowValue(status.handoffWait)}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
  </section>;
}

function CompletenessFacts({ view, formatTime }: { view: WorkAnalysisView; formatTime: FormatTime }) {
  const completeness = view.completeness;
  const notes = [...view.rules.notes, ...completeness.notes];
  return <section aria-labelledby="work-analysis-completeness-title" className="work-analysis__section">
    <header className="work-analysis__section-heading"><div><h2 id="work-analysis-completeness-title">完整性与来源</h2><p>这些字段说明数据是否完整，不推断缺失的历史、工时或活动。</p></div></header>
    <div className="work-analysis__completeness"><dl>
      <div><dt>缺少估算</dt><dd>{completeness.missingEstimates}</dd></div>
      <div><dt>陈旧工作项</dt><dd>{completeness.staleIssues}</dd></div>
      <div><dt>评审起点未知</dt><dd>{completeness.unknownReviewStarts}</dd></div>
      <div><dt>阻塞起点未知</dt><dd>{completeness.unknownBlockStarts}</dd></div>
      <div><dt>来源水位</dt><dd>{completeness.sourceWatermark ? <time dateTime={completeness.sourceWatermark}>{formatTime(completeness.sourceWatermark)}</time> : "未知 / 未提供"}</dd></div>
    </dl>
    {notes.length ? <ul>{notes.map((note, index) => <li key={`${index}:${note}`}>{note}</li>)}</ul> : <p>服务端未报告额外完整性说明。</p>}
    </div>
  </section>;
}

function capacityStateLabel(state: WorkAnalysisLoad["capacityState"]): string {
  return state === "fresh" ? "容量已更新" : state === "stale" ? "容量已过期" : "容量未提供";
}

function PersonnelLoads({ capacityStaleDays, loads, formatTime, onPerson }: { capacityStaleDays: number; loads: WorkAnalysisLoad[]; formatTime: FormatTime; onPerson: (personId: string) => void }) {
  return <section aria-labelledby="work-analysis-load-title" className="work-analysis__section">
    <header className="work-analysis__section-heading"><div><h2 id="work-analysis-load-title">人员负荷</h2><p>人员负荷始终基于所选管理范围，不随工作项类型、状态、优先级、搜索或指标筛选改变。</p></div></header>
    <Banner bordered closeIcon={null} description={`跨项目占用仅汇总当前获授权的信息；无法披露的外部占用会使最终剩余容量显示为未知。容量超过 ${capacityStaleDays} 天未更新同样需要重新确认。负数表示已知工作已超过可用容量，不是自动修正的 0。`} fullMode={false} title="容量限制" type="info" />
    {loads.length ? <div className="work-analysis__load-grid">{loads.map(load => <article key={load.person.id}>
      <header><div><h3>{load.person.name}</h3><p>{load.person.active ? "在职" : "已停用"}</p></div><Tag size="small" type="light">{capacityStateLabel(load.capacityState)}</Tag></header>
      <dl>
        <div><dt>总容量</dt><dd>{formatHours(load.grossHours)}</dd></div>
        <div><dt>不可用</dt><dd>{formatHours(load.unavailableHours)}</dd></div>
        <div><dt>固定占用</dt><dd>{formatHours(load.fixedHours)}</dd></div>
        <div><dt>缓冲</dt><dd>{formatHours(load.bufferHours)}</dd></div>
        <div><dt>可用容量</dt><dd>{formatHours(load.availableHours)}</dd></div>
        <div><dt>已确认</dt><dd>{formatHours(load.confirmedHours)}</dd></div>
        <div><dt>暂定</dt><dd>{formatHours(load.tentativeHours)}</dd></div>
        <div><dt>其他获授权工作</dt><dd>{formatHours(load.otherAuthorizedHours)}</dd></div>
        <div><dt>已知工作后的剩余</dt><dd>{formatHours(load.remainingAfterKnownHours)}</dd></div>
        <div><dt>最终剩余</dt><dd>{formatHours(load.remainingHours)}</dd></div>
        <div><dt>当前评审数量</dt><dd>{load.reviewCount}</dd></div>
        <div><dt>评审工时</dt><dd>{formatHours(load.reviewHours)}</dd></div>
        <div><dt>未估算工作项</dt><dd>{load.unestimatedCount}</dd></div>
        <div><dt>未排期工作项</dt><dd>{load.unscheduledCount}</dd></div>
        <div><dt>容量更新</dt><dd>{load.capacityUpdatedAt ? <time dateTime={load.capacityUpdatedAt}>{formatTime(load.capacityUpdatedAt)}</time> : "未知 / 未提供"}</dd></div>
      </dl>
      <section className="work-analysis__load-unknown"><h4>未知或受限原因</h4>{load.unknownReasons.length ? <ul>{load.unknownReasons.map(reason => <li key={reason}>{reason}</li>)}</ul> : <p>未报告额外未知原因。</p>}</section>
      <Button onClick={() => onPerson(load.person.id)} size="small" theme="outline">查看此人在当前范围的工作</Button>
    </article>)}</div> : <p className="work-analysis__empty">当前范围没有可显示的人员负荷。</p>}
  </section>;
}

function IssueSourceRows({ items, onOpenDetail, formatTime }: { items: WorkAnalysisIssue[]; onOpenDetail: (issueId: string) => void; formatTime: FormatTime }) {
  if (!items.length) return <p className="work-analysis__empty">当前指标和筛选条件下没有来源工作项。</p>;
  return <div className="work-analysis__issue-list">{items.map(item => <article key={item.id}>
    <header><div><Button aria-label={`打开工作项：${item.title}`} onClick={() => onOpenDetail(item.id)} theme="borderless">{item.title}</Button><p>{item.projectName} · {workKindMeta[item.kind]} · <span className={`work-analysis__priority work-analysis__priority--${item.priority}`}>{item.priorityLabel}</span></p></div><ItemStatusTag item={item} /></header>
    <dl>
      <div><dt>实际负责人</dt><dd>{personName(item.assignee, "未分派")}</dd></div>
      <div><dt>评审 / 验收</dt><dd>{personName(item.reviewer, "未指定评审")}{item.acceptor ? ` / ${personName(item.acceptor, "")}` : ""}</dd></div>
      <div><dt>当前处理</dt><dd>{item.nextAction}</dd></div>
      <div><dt>承诺截止</dt><dd>{item.committedDueAt ? formatTime(item.committedDueAt) : "未承诺"}</dd></div>
      <div><dt>目标日期</dt><dd>{item.targetDate ? formatDate(item.targetDate) : "未设置"}</dd></div>
      <div><dt>工作年龄</dt><dd>{item.ageSeconds === null ? "未知 / 不适用" : secondsValue(item.ageSeconds)}</dd></div>
      <div><dt>完成时长</dt><dd>{item.completionSeconds === null ? "未知 / 不适用" : secondsValue(item.completionSeconds)}</dd></div>
      <div><dt>当前评审等待</dt><dd>{waitValue(item.reviewWait, "当前不在评审中")}</dd></div>
      <div><dt>当前阻塞等待</dt><dd>{waitValue(item.blockedWait, "当前未阻塞")}</dd></div>
      <div><dt>统计周评审 / 阻塞</dt><dd>{item.periodReviewSeconds === null ? "评审未知 / 无记录" : secondsValue(item.periodReviewSeconds)} · {item.periodBlockedSeconds === null ? "阻塞未知 / 无记录" : secondsValue(item.periodBlockedSeconds)}</dd></div>
      <div><dt>最新更新</dt><dd><time dateTime={item.updatedAt}>{formatTime(item.updatedAt)}</time></dd></div>
    </dl>
    <footer><details><summary>查看等待与周期来源</summary>
      {([["当前评审", item.reviewWait], ["当前阻塞", item.blockedWait]] as const).map(([label, wait]) => wait ? <p key={label}>{label}：{wait.since ? formatTime(wait.since) : "起点未知"} · 事件 {wait.sourceEventId ?? "未记录"}</p> : null)}
      {item.periodEvents.length ? item.periodEvents.map(event => <p key={event.id}><time dateTime={event.at}>{formatTime(event.at)}</time> · {event.action} · {event.id}</p>) : <p>本统计周没有可显示的生命周期事件。</p>}
    </details><Button aria-label={`查看来源工作项：${item.title}`} onClick={() => onOpenDetail(item.id)} size="small" theme="outline">查看来源工作项</Button></footer>
  </article>)}</div>;
}

export function WorkAnalysisSurface({ currentProject, onOpenDetail, onLoadedItems }: WorkAnalysisSurfaceProps) {
  const { session, workAuthorizationEpoch, workAvailable } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const [lastOptions, setLastOptions] = useState<{ identity: string; options: AnalysisOptions } | null>(null);
  const scrollToSources = useRef(false);
  const identity = `${session.tenant.id}:${session.person.id}:${workAuthorizationEpoch}`;

  const parsed = useMemo(() => parseAnalysisFilters(params, currentProject.id, session.tenant.timezone), [currentProject.id, params, session.tenant.timezone]);
  const query = parsed.query;

  const baselineScope = useMemo<PlanBaselineScopeInput>(() => ({
    scope: query.scope,
    ...(query.scope === "project" ? { projectId: query.projectId } : query.scope === "team" ? { teamId: query.teamId } : {}),
    includeDescendants: query.scope === "project" && query.includeDescendants,
    weekStart: query.weekStart,
  }), [query.includeDescendants, query.projectId, query.scope, query.teamId, query.weekStart]);
  const baselineScopeIdentity = `${baselineScope.scope}:${baselineScope.projectId ?? ""}:${baselineScope.teamId ?? ""}:${baselineScope.includeDescendants ? "1" : "0"}:${baselineScope.weekStart}`;
  const rawBaselineId = params.get("analysisBaseline");
  const selectedBaselineId = isUuid(rawBaselineId) ? rawBaselineId : null;
  const baselineComparisonPage = positiveInteger(params.get("analysisBaselinePage"), 100_000) ?? 1;
  const baselineChangedOnly = params.get("analysisBaselineChanged") === "1";
  const baselineDetailActive = params.has("detail") && params.get("analysisDetailSource") === "baseline";

  useEffect(() => {
    const next = new URLSearchParams(params);
    let changed = false;
    if (!next.has("analysisScope")) { next.set("analysisScope", "project"); changed = true; }
    const scope = next.get("analysisScope");
    if (scope === "project" && !next.has("analysisProject")) { next.set("analysisProject", currentProject.id); changed = true; }
    if (!next.has("analysisWeek")) { next.set("analysisWeek", currentWeek(session.tenant.timezone)); changed = true; }
    if (!next.has("analysisMetric")) { next.set("analysisMetric", "all"); changed = true; }
    if (!next.has("analysisPage")) { next.set("analysisPage", "1"); changed = true; }
    if (changed) setParams(next, { replace: true });
  }, [currentProject.id, params, session.tenant.timezone, setParams]);

  useEffect(() => {
    if (rawBaselineId === null || isUuid(rawBaselineId)) return;
    const next = new URLSearchParams(params);
    next.delete("analysisBaseline");
    next.delete("analysisBaselineScope");
    next.delete("analysisBaselinePage");
    next.delete("analysisBaselineChanged");
    setParams(next, { replace: true });
  }, [params, rawBaselineId, setParams]);

  const analysis = useQuery({
    queryKey: ["work-analysis", session.tenant.id, session.person.id, workAuthorizationEpoch, query],
    queryFn: () => workApi.analysis(query),
    enabled: workAvailable && !parsed.invalidReason,
    retry: false,
  });

  const openAnalysisDetail = useCallback((issueId: string) => {
    if (analysis.isSuccess) onLoadedItems(analysis.data.items);
    onOpenDetail(issueId, "analysis");
  }, [analysis.data, analysis.isSuccess, onLoadedItems, onOpenDetail]);

  useEffect(() => {
    if (!baselineDetailActive || !workAvailable || parsed.invalidReason || !analysis.isSuccess) {
      onLoadedItems(workAvailable && !parsed.invalidReason && analysis.isSuccess ? analysis.data.items : []);
    }
  }, [analysis.data, analysis.isSuccess, baselineDetailActive, onLoadedItems, parsed.invalidReason, workAvailable]);

  useEffect(() => {
    if (analysis.isSuccess) setLastOptions({ identity, options: analysis.data.options });
    if (!workAvailable || analysis.isError) setLastOptions(null);
  }, [analysis.data, analysis.isError, analysis.isSuccess, identity, workAvailable]);

  useEffect(() => () => onLoadedItems([]), [onLoadedItems]);

  const update = useCallback((changes: Record<string, string | null>, resetPage = true) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    if (Object.keys(changes).some(key => baselineScopeParameters[key])) {
      next.delete("analysisBaseline");
      next.delete("analysisBaselineScope");
      next.delete("analysisBaselinePage");
      next.delete("analysisBaselineChanged");
    }
    if (resetPage) next.set("analysisPage", "1");
    setParams(next);
  }, [params, setParams]);

  const selectBaseline = useCallback((baselineId: string | null) => {
    const next = new URLSearchParams(params);
    if (baselineId === null) {
      next.delete("analysisBaseline");
      next.delete("analysisBaselineScope");
      next.delete("analysisBaselinePage");
      next.delete("analysisBaselineChanged");
    } else {
      next.set("analysisBaseline", baselineId);
      next.delete("analysisBaselineScope");
      next.set("analysisBaselinePage", "1");
      next.delete("analysisBaselineChanged");
    }
    setParams(next);
  }, [params, setParams]);
  const changeBaselineComparisonPage = (page: number) => update({ analysisBaselinePage: String(page) }, false);
  const changeBaselineChangedOnly = (changedOnly: boolean) => update({
    analysisBaselineChanged: changedOnly ? "1" : null,
    analysisBaselinePage: "1",
  }, false);

  const drilldown = (changes: Record<string, string | null>, resetPage = true) => {
    scrollToSources.current = true;
    update(changes, resetPage);
  };
  useEffect(() => {
    if (scrollToSources.current && analysis.isSuccess && !analysis.isFetching) {
      document.getElementById("work-analysis-source-title")?.scrollIntoView({ block: "start" });
      scrollToSources.current = false;
    }
  }, [analysis.data, analysis.isFetching, analysis.isSuccess, query]);

  const visibleOptions = analysis.isError || !workAvailable
    ? null
    : analysis.isSuccess
      ? analysis.data.options
      : lastOptions?.identity === identity
        ? lastOptions.options
        : null;
  const projectOptions = uniqueOptions([{ id: currentProject.id, name: currentProject.name }, ...(visibleOptions?.projects ?? []).filter(project => project.id !== currentProject.id)]);
  const peopleOptions = uniqueOptions(visibleOptions?.people ?? []);
  const teamOptions = uniqueOptions(visibleOptions?.teams ?? []);

  const changeScope = (nextScope: AnalysisScope) => {
    if (nextScope === "project") {
      update({ analysisScope: "project", analysisProject: currentProject.id, analysisTeam: null, analysisDescendants: null });
      return;
    }
    if (nextScope === "team") {
      update({ analysisScope: "team", analysisProject: null, analysisDescendants: null });
      return;
    }
    update({ analysisScope: "managed", analysisProject: null, analysisTeam: null, analysisDescendants: null });
  };

  const controls = <section aria-label="管理分析筛选" className="work-analysis__filters">
    <div className="work-analysis__filter-field"><label htmlFor="analysis-scope">管理范围</label><Select id="analysis-scope" optionList={[
      { value: "project", label: "当前项目" },
      { value: "project-descendants", label: "当前项目及获授权子项目" },
      { value: "team", label: "团队范围" },
      { value: "managed", label: "全部受管理项目" },
    ]} value={query.scope === "project" && query.includeDescendants ? "project-descendants" : query.scope} onChange={value => {
      const next = optionValue(value);
      if (next === "project-descendants") update({ analysisScope: "project", analysisProject: currentProject.id, analysisTeam: null, analysisDescendants: "1" });
      else if (next === "project" || next === "team" || next === "managed") changeScope(next);
    }} /></div>
    {query.scope === "project" ? <div className="work-analysis__filter-field"><label htmlFor="analysis-project">项目</label><Select filter id="analysis-project" optionList={projectOptions} value={query.projectId} onChange={value => update({ analysisProject: optionValue(value) })} /></div> : null}
    {query.scope === "team" ? <div className="work-analysis__filter-field"><label htmlFor="analysis-team">团队</label><Select filter id="analysis-team" optionList={teamOptions} placeholder={teamOptions.length ? "选择团队" : "请先切回当前项目范围"} value={query.teamId} onChange={value => update({ analysisTeam: optionValue(value) })} /></div> : null}
    <div className="work-analysis__filter-field"><label htmlFor="analysis-week">统计周（周一）</label><Input id="analysis-week" type="date" value={query.weekStart} onChange={value => {
      if (!isDate(value)) return;
      update({ analysisWeek: mondayForDate(value) });
    }} /></div>
    <div className="work-analysis__filter-field"><label htmlFor="analysis-person">人员</label><Select filter id="analysis-person" optionList={[{ value: "", label: "所有人员" }, ...peopleOptions]} value={query.personId ?? ""} onChange={value => update({ analysisPerson: optionValue(value) })} /></div>
    <div className="work-analysis__filter-field"><label htmlFor="analysis-kind">类型</label><Select id="analysis-kind" optionList={[{ value: "", label: "全部类型" }, ...kindOptions]} value={query.kind ?? ""} onChange={value => update({ analysisKind: optionValue(value) })} /></div>
    <div className="work-analysis__filter-field"><label htmlFor="analysis-priority">优先级</label><Select id="analysis-priority" optionList={[{ value: "", label: "全部优先级" }, ...priorityOptions]} value={query.priority ?? ""} onChange={value => update({ analysisPriority: optionValue(value) })} /></div>
    <div className="work-analysis__filter-field"><label htmlFor="analysis-status">状态</label><Select id="analysis-status" optionList={[{ value: "", label: "全部状态" }, ...statusOptions]} value={query.status ?? ""} onChange={value => update({ analysisStatus: optionValue(value) })} /></div>
    <div className="work-analysis__filter-field work-analysis__filter-field--search"><label htmlFor="analysis-search">搜索</label><Input id="analysis-search" maxLength={200} onChange={value => update({ analysisQ: value.trim() || null })} placeholder="搜索标题或说明" showClear value={query.search} /></div>
    {query.scope === "project" ? <Checkbox checked={query.includeDescendants} onChange={event => update({ analysisDescendants: event.target.checked ? "1" : null })}>包含获授权子项目</Checkbox> : null}
  </section>;

  if (!workAvailable) return <section className="work-analysis"><Banner bordered closeIcon={null} description="Work 当前不可用，因此不会读取或保留管理分析数据。" fullMode={false} title="管理分析当前不可用" type="warning" /></section>;

  return <section className="work-analysis">
    <header className="work-analysis__header"><div><h1>管理分析</h1><p>只读汇总当前获授权的工作范围。工作项总数、生命周期和人员负荷均由服务端计算。</p></div><div className="work-analysis__header-actions"><Button onClick={() => document.getElementById("plan-baseline-title")?.scrollIntoView({ block: "start" })} theme="borderless">计划基线</Button><Button icon={<IconRefresh />} loading={analysis.isFetching} onClick={() => void analysis.refetch()} theme="borderless">刷新</Button></div></header>
    {controls}
    {parsed.invalidReason ? <Banner bordered closeIcon={null} description={<span>{parsed.invalidReason}<Button onClick={() => update({ analysisScope: "project", analysisProject: currentProject.id, analysisTeam: null, analysisDescendants: null, analysisWeek: currentWeek(session.tenant.timezone), analysisPerson: null, analysisKind: null, analysisPriority: null, analysisStatus: null, analysisQ: null, analysisMetric: "all", analysisPage: "1" }, false)} size="small" theme="borderless">恢复当前项目范围</Button></span>} fullMode={false} title="未读取管理分析" type="warning" /> : null}
    {!parsed.invalidReason && analysis.isPending ? <LoadingPanel rows={8} /> : null}
    {!parsed.invalidReason && analysis.isError ? <ErrorPanel error={analysis.error} onRetry={() => void analysis.refetch()} title="无法读取管理分析；此前数据已隐藏" /> : null}
    {!parsed.invalidReason && analysis.isSuccess ? <><AnalysisView onMetric={metric => drilldown({ analysisMetric: metric })} onOpenDetail={openAnalysisDetail} onPerson={personId => drilldown({ analysisPerson: personId, analysisMetric: "all", analysisStatus: null, analysisKind: null, analysisPriority: null, analysisQ: null })} onPriority={priority => drilldown({ analysisPriority: priority, analysisMetric: "all" })} onStatus={status => drilldown({ analysisStatus: status, analysisMetric: "all" })} query={query} view={analysis.data} onPageChange={page => drilldown({ analysisPage: String(page) }, false)} />
      <PlanBaselinePanel changedOnly={baselineChangedOnly} comparisonPage={baselineComparisonPage} detailSourceActive={baselineDetailActive} enabled={workAvailable && !parsed.invalidReason && analysis.isSuccess} onChangedOnlyChange={changeBaselineChangedOnly} onComparisonLoadedItems={onLoadedItems} onComparisonPageChange={changeBaselineComparisonPage} onOpenDetail={id => onOpenDetail(id, "baseline")} onSelectBaseline={selectBaseline} scope={baselineScope} scopeIdentity={baselineScopeIdentity} selectedBaselineId={selectedBaselineId} />
    </> : null}
  </section>;
}

function AnalysisView({ onMetric, onOpenDetail, onPageChange, onPerson, onPriority, onStatus, query, view }: {
  onMetric: (metric: WorkAnalysisMetric) => void;
  onOpenDetail: (issueId: string) => void;
  onPageChange: (page: number) => void;
  onPerson: (personId: string) => void;
  onPriority: (priority: IssuePriority) => void;
  onStatus: (status: WorkAnalysisIssue["status"]) => void;
  query: AnalysisFilters;
  view: WorkAnalysisView;
}) {
  const formatTime = useMemo(() => {
    const formatter = new Intl.DateTimeFormat("zh-CN", { timeZone: view.timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
    return (timestamp: string) => formatter.format(new Date(timestamp));
  }, [view.timezone]);
  const formatDay = useMemo(() => {
    const formatter = new Intl.DateTimeFormat("zh-CN", { timeZone: view.timezone, year: "numeric", month: "2-digit", day: "2-digit" });
    return (timestamp: string) => formatter.format(new Date(timestamp));
  }, [view.timezone]);
  return <>
    <ScopeFacts view={view} formatTime={formatTime} formatDay={formatDay} />
    <MetricCards onMetric={onMetric} query={query} view={view} />
    <DistributionCards onPriority={onPriority} onStatus={onStatus} view={view} />
    <DurationFacts view={view} />
    {query.scope === "project" && query.projectId ? <FlowFacts projectId={query.projectId} /> : null}
    <CompletenessFacts view={view} formatTime={formatTime} />
    <PersonnelLoads capacityStaleDays={view.rules.capacityStaleDays} loads={view.loads} formatTime={formatTime} onPerson={onPerson} />
    <section aria-labelledby="work-analysis-source-title" className="work-analysis__section">
      <header className="work-analysis__section-heading"><div><h2 id="work-analysis-source-title">来源工作项</h2><p>共 {view.total} 项 · 第 {query.page} 页。点击标题或“查看来源工作项”使用现有工作项详情面板。</p></div></header>
      <IssueSourceRows items={view.items} onOpenDetail={onOpenDetail} formatTime={formatTime} />
      {view.total > query.pageSize ? <div className="work-analysis__pagination"><Pagination currentPage={query.page} onPageChange={onPageChange} pageSize={query.pageSize} showQuickJumper showTotal total={view.total} /></div> : null}
    </section>
  </>;
}
