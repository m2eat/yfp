import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Checkbox, Input, Pagination, Tag } from "@douyinfe/semi-ui";
import type {
  PlanBaselineComparisonItem,
  PlanBaselinePerson,
  PlanBaselinePreview,
  PlanBaselinePreviewInput,
  PlanBaselineScopeInput,
  PlanBaselineSummary,
  PlanChangeView,
  PlanDifferenceKind,
  PlanItemSnapshot,
} from "@yfp/contracts";

import { ErrorPanel, LoadingPanel } from "@/components/states";
import { useWorkCommandEpoch, useWorkspace } from "@/components/workspace";
import { workStatusMeta } from "@/components/work-view";
import { workApi } from "@/lib/work-api";

import "./plan-baseline.css";

type PlanBaselinePanelProps = {
  comparisonPage: number;
  changedOnly: boolean;
  detailSourceActive: boolean;
  enabled: boolean;
  onChangedOnlyChange: (changedOnly: boolean) => void;
  onComparisonLoadedItems: (items: { id: string }[]) => void;
  onComparisonPageChange: (page: number) => void;
  onOpenDetail: (issueId: string) => void;
  onSelectBaseline: (baselineId: string | null) => void;
  scope: PlanBaselineScopeInput;
  scopeIdentity: string;
  selectedBaselineId: string | null;
};

type PreviewRequest = { input: PlanBaselinePreviewInput; key: string };
type ApprovalRequest = { key: string; preview: PlanBaselinePreview };

const differenceLabels: Record<PlanDifferenceKind, string> = {
  added: "新增",
  removed: "移出范围",
  scope: "范围",
  reassigned: "负责人变更",
  rescheduled: "日期变更",
  allocation: "分配变更",
  estimate: "估算变更",
  review: "评审变更",
  dependencies: "依赖变更",
  acceptance: "验收变更",
  workflow: "流程变更",
  commitment: "承诺变更",
  cancelled: "已取消",
  reopened: "已重开",
  completed: "已完成",
};


function formatTimestamp(value: string | null, timezone: string): string {
  if (value === null) return "未知";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "未知";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function knownText(value: string): string {
  return value.trim() ? value : "空（已明确未填写）";
}

function unknownValue(value: string | number | null): string {
  return value === null ? "未知" : String(value);
}

function personValue(person: PlanBaselinePerson | null): string {
  return person?.name ?? "未知";
}

function statusValue(status: PlanItemSnapshot["status"] | null): string {
  return status === null ? "未知" : workStatusMeta[status].label;
}

function scopeLabel(scope: PlanBaselineScopeInput): string {
  if (scope.scope === "managed") return "全部受管理项目";
  if (scope.scope === "team") return "团队范围";
  return scope.includeDescendants ? "项目及获授权子项目" : "项目范围";
}


function DependencyValue({ snapshot }: { snapshot: PlanItemSnapshot }) {
  if (snapshot.dependencies.length === 0) return <p>无（已明确未设置依赖）</p>;
  return <ul>{snapshot.dependencies.map((dependency, index) => <li key={`${dependency.issueId ?? "restricted"}:${dependency.projectId ?? "restricted"}:${dependency.kind}:${index}`}>
    {dependency.restricted ? "受限关联（标识已脱敏）" : `${dependency.kind === "blocks" ? "阻塞" : "关联"} · 需求 ${dependency.issueId ?? "未知"} · 项目 ${dependency.projectId ?? "未知"}`}
  </li>)}</ul>;
}

function SnapshotDetails({ label, snapshot, timezone }: { label: string; snapshot: PlanItemSnapshot; timezone: string }) {
  const allocation = snapshot.allocation;
  return <details className="plan-baseline__snapshot-details">
    <summary>查看{label}快照、来源字段与未知项</summary>
    <div className="plan-baseline__snapshot-content">
      <dl className="plan-baseline__facts">
        <div><dt>项目</dt><dd>{snapshot.projectName}</dd></div>
        <div><dt>上级项目 / 根项目</dt><dd>{snapshot.projectParentRestricted ? "受限上级项目（标识已脱敏）" : snapshot.projectParentId ?? "无（根项目）"}</dd></div>
        <div><dt>项目归档状态</dt><dd>{snapshot.projectArchived ? "已归档" : "未归档"}</dd></div>
        <div><dt>状态</dt><dd>{statusValue(snapshot.status)}</dd></div>
        <div><dt>类型 / 优先级</dt><dd>{snapshot.kind} / {snapshot.priority}</dd></div>
        <div><dt>需求负责人</dt><dd>{personValue(snapshot.owner)}</dd></div>
        <div><dt>执行负责人</dt><dd>{personValue(snapshot.assignee)}</dd></div>
        <div><dt>评审 / 验收</dt><dd>{personValue(snapshot.reviewer)} / {personValue(snapshot.acceptor)}</dd></div>
        <div><dt>估算工时</dt><dd>{unknownValue(snapshot.estimateHours)}</dd></div>
        <div><dt>目标日期</dt><dd>{unknownValue(snapshot.targetDate)}</dd></div>
        <div><dt>计划开始</dt><dd>{unknownValue(snapshot.plannedStart)}</dd></div>
        <div><dt>计划结束</dt><dd>{unknownValue(snapshot.plannedEnd)}</dd></div>
        <div><dt>提议截止</dt><dd>{formatTimestamp(snapshot.proposedDueAt, timezone)}</dd></div>
        <div><dt>承诺截止</dt><dd>{formatTimestamp(snapshot.committedDueAt, timezone)}</dd></div>
        <div><dt>当前分配</dt><dd>{allocation ? `${allocation.hours} 小时 · ${allocation.weekStart} · ${allocation.state === "confirmed" ? "已确认" : "暂定"}` : "未知"}</dd></div>
        <div><dt>分配人员 ID</dt><dd>{allocation?.personId ?? "未知"}</dd></div>
        <div><dt>工作流</dt><dd>{snapshot.workflow.preset} · 合约 v{snapshot.workflow.contractVersion} · 场景 v{snapshot.workflow.scenarioVersion}</dd></div>
        <div><dt>分派状态</dt><dd>{snapshot.assignmentStatus ?? "未知"}</dd></div>
        <div><dt>实际开始</dt><dd>{formatTimestamp(snapshot.actualStartedAt, timezone)}</dd></div>
        <div><dt>实际完成</dt><dd>{formatTimestamp(snapshot.actualCompletedAt, timezone)}</dd></div>
        <div><dt>需求行版本</dt><dd>v{snapshot.rowVersion}</dd></div>
        <div><dt>验收版本 / 内容指纹</dt><dd>v{snapshot.acceptanceVersion} / <code>{snapshot.acceptanceHash}</code></dd></div>
      </dl>
      <section className="plan-baseline__snapshot-text"><h5>需求说明</h5><p>{knownText(snapshot.body)}</p></section>
      <section className="plan-baseline__snapshot-text"><h5>验收标准</h5><p>{knownText(snapshot.acceptance)}</p></section>
      <section className="plan-baseline__dependencies"><h5>依赖快照</h5><DependencyValue snapshot={snapshot} /></section>
    </div>
  </details>;
}

function SnapshotCard({ label, snapshot, timezone }: { label: string; snapshot: PlanItemSnapshot | null; timezone: string }) {
  if (snapshot === null) return <section className="plan-baseline__snapshot-card plan-baseline__snapshot-card--missing" aria-label={`${label}快照不可用`}>
    <h4>{label}</h4><p>{label === "原始基线" ? "基线中未包含此需求。" : "当前快照不可用：已移出当前范围或当前不可读取；不会从缺失数据推断原因。"}</p>
  </section>;
  return <section className="plan-baseline__snapshot-card" aria-label={`${label}快照`}>
    <header><div><h4>{label}</h4><p>{snapshot.projectName} · {statusValue(snapshot.status)}</p></div><Tag size="small" type="light">v{snapshot.rowVersion}</Tag></header>
    <strong>{snapshot.title}</strong>
    <dl className="plan-baseline__snapshot-summary">
      <div><dt>执行负责人</dt><dd>{personValue(snapshot.assignee)}</dd></div>
      <div><dt>估算</dt><dd>{unknownValue(snapshot.estimateHours)}</dd></div>
      <div><dt>计划结束</dt><dd>{unknownValue(snapshot.plannedEnd)}</dd></div>
      <div><dt>承诺截止</dt><dd>{formatTimestamp(snapshot.committedDueAt, timezone)}</dd></div>
    </dl>
    <SnapshotDetails label={label} snapshot={snapshot} timezone={timezone} />
  </section>;
}

function EventEvidence({ label, events, total, timezone }: { label: string; events: Array<{ id: string; at: string }>; total: number; timezone: string }) {
  return <section className="plan-baseline__event-evidence">
    <h5>{label}（共 {total} 条）</h5>
    {events.length ? <ol>{events.map(event => <li key={event.id}><time dateTime={event.at}>{formatTimestamp(event.at, timezone)}</time><code>{event.id}</code></li>)}</ol> : total > 0 ? <p>此类事件总数已计入，但当前返回的有界证据窗口未包含该事件。</p> : <p>没有此类事件。</p>}
  </section>;
}

function ActualCard({ item, timezone }: { item: PlanBaselineComparisonItem; timezone: string }) {
  const actual = item.actual;
  return <section className="plan-baseline__actual-card" aria-label="实际结果与事件证据">
    <h4>实际</h4>
    <dl className="plan-baseline__snapshot-summary">
      <div><dt>当前状态</dt><dd>{statusValue(actual.status)}</dd></div>
      <div><dt>实际开始</dt><dd>{formatTimestamp(actual.startedAt, timezone)}</dd></div>
      <div><dt>实际完成</dt><dd>{formatTimestamp(actual.completedAt, timezone)}</dd></div>
      <div><dt>相对原承诺偏差</dt><dd>{actual.completionVarianceSeconds === null ? "未知" : `${Math.round(actual.completionVarianceSeconds / 60)} 分钟`}</dd></div>
    </dl>
    <div className="plan-baseline__event-grid">
      <EventEvidence events={actual.cancellations} label="取消记录" timezone={timezone} total={actual.cancellationCount} />
      <EventEvidence events={actual.reopenings} label="重开记录" timezone={timezone} total={actual.reopeningCount} />
      <EventEvidence events={actual.completions} label="完成记录" timezone={timezone} total={actual.completionCount} />
    </div>
    {actual.eventsTruncated ? <Banner bordered closeIcon={null} description="取消、重开和完成的总数完整计算；以下仅为三类事件合计的前 100 条返回证据，列表不是完整历史。" fullMode={false} title="实际历史证据已截断" type="warning" /> : null}
  </section>;
}

function ChangeHistory({ changes, changesTruncated, timezone }: { changes: PlanChangeView[]; changesTruncated: boolean; timezone: string }) {
  return <details className="plan-baseline__change-history">
    <summary>查看基线后的变更快照{changesTruncated ? "（已截断）" : ""}</summary>
    {changes.length ? <ol>{changes.map(change => <li key={change.id}>
      <header><strong>{change.action}</strong><time dateTime={change.at}>{formatTimestamp(change.at, timezone)}</time></header>
      <p>操作人：{personValue(change.actor)} · 来源事件 <code>{change.sourceEventId}</code></p>
      <SnapshotDetails label="该次变更" snapshot={change.snapshot} timezone={timezone} />
    </li>)}</ol> : <p>基线后没有可显示的变更快照；不会将此解释为不存在未知历史。</p>}
    {changesTruncated ? <Banner bordered closeIcon={null} description="本页仅展示基线后的前 100 条变更快照；其余历史仍保留，列表并非完整历史。" fullMode={false} title="变更历史已截断" type="warning" /> : null}
  </details>;
}

function ComparisonItemCard({ item, onOpenDetail, timezone }: { item: PlanBaselineComparisonItem; onOpenDetail: (issueId: string) => void; timezone: string }) {
  const hasHistoricalChanges = item.changes.length > 0 || item.changesTruncated;
  const changeSummary = item.differences.length ? `${item.differences.length} 项变化` : hasHistoricalChanges ? "有历史变更 / 当前已恢复" : "无字段变化";
  const title = item.current?.title ?? item.original?.title ?? "未命名需求";
  return <article className="plan-baseline__comparison-item">
    <header>
      <div><Button aria-label={`打开需求：${title}`} onClick={() => onOpenDetail(item.issueId)} theme="borderless">{title}</Button><p><code>{item.issueId}</code></p></div>
      <Tag size="small" type={item.differences.length || hasHistoricalChanges ? "light" : "ghost"}>{changeSummary}</Tag>
    </header>
    <div className="plan-baseline__difference-tags">{item.differences.length ? item.differences.map(difference => <Tag key={difference} size="small" type="light">{differenceLabels[difference]}</Tag>) : hasHistoricalChanges ? <Tag size="small" type="light">有历史变更 / 当前已恢复</Tag> : <span>没有可显示的字段差异。</span>}</div>
    <div className="plan-baseline__comparison-columns">
      <SnapshotCard label="原始基线" snapshot={item.original} timezone={timezone} />
      <SnapshotCard label="当前" snapshot={item.current} timezone={timezone} />
      <ActualCard item={item} timezone={timezone} />
    </div>
    <footer><ChangeHistory changes={item.changes} changesTruncated={item.changesTruncated} timezone={timezone} /><Button onClick={() => onOpenDetail(item.issueId)} size="small" theme="outline">查看来源需求</Button></footer>
  </article>;
}

function PreviewContent({ preview }: { preview: PlanBaselinePreview }) {
  return <section className="plan-baseline__preview" aria-label="待批准的完整基线预览">
    <Banner bordered closeIcon={null} description={`预览在 ${formatTimestamp(preview.asOf, preview.timezone)}（${preview.timezone}）生成，含 ${preview.total} 项。批准时服务端会原子复核该内容指纹；任何当前范围或内容变化都必须重新预览。`} fullMode={false} title="完整冻结预览" type="info" />
    <dl className="plan-baseline__preview-facts">
      <div><dt>覆盖项目</dt><dd>{preview.projects.map(project => project.name).join("、") || "当前授权范围内没有项目"}</dd></div>
      <div><dt>前序基线</dt><dd>{preview.expectedBaselineId ?? "无（首次建立）"}</dd></div>
      <div><dt>内容指纹</dt><dd><code>{preview.contentHash}</code></dd></div>
    </dl>
    {preview.notes.length ? <section className="plan-baseline__notes"><h4>服务端范围与完整性说明</h4><ul>{preview.notes.map((note, index) => <li key={`${index}:${note}`}>{note}</li>)}</ul></section> : null}
    <section className="plan-baseline__preview-items"><h4>完整冻结清单（{preview.items.length} 项）</h4>{preview.items.length ? <div>{preview.items.map(snapshot => <article key={snapshot.issueId}>
      <header><div><strong>{snapshot.title}</strong><p>{snapshot.projectName} · {statusValue(snapshot.status)}</p></div><code>{snapshot.issueId}</code></header>
      <SnapshotDetails label="待冻结" snapshot={snapshot} timezone={preview.timezone} />
    </article>)}</div> : <p>当前范围没有需求；空范围也会作为明确的基线内容复核。</p>}</section>
  </section>;
}

function VersionList({ baselines, selectedBaselineId, timezone, onSelect }: { baselines: PlanBaselineSummary[]; selectedBaselineId: string | null; timezone: string; onSelect: (id: string) => void }) {
  if (baselines.length === 0) return <p className="plan-baseline__empty">当前范围尚未建立基线。先输入原因并生成完整预览。</p>;
  return <div className="plan-baseline__versions" aria-label="基线版本列表">{baselines.map(baseline => <Button aria-pressed={baseline.id === selectedBaselineId} data-active={baseline.id === selectedBaselineId || undefined} key={baseline.id} onClick={() => onSelect(baseline.id)} theme="borderless">
    <span><strong>v{baseline.version}</strong><small>{formatTimestamp(baseline.approvedAt, timezone)} · {baseline.approvedBy.name}</small></span><span>{baseline.itemCount} 项</span><small>{baseline.reason}</small>
  </Button>)}</div>;
}

export function PlanBaselinePanel({ comparisonPage, changedOnly, detailSourceActive, enabled, onChangedOnlyChange, onComparisonLoadedItems, onComparisonPageChange, onOpenDetail, onSelectBaseline, scope, scopeIdentity, selectedBaselineId }: PlanBaselinePanelProps) {
  const { session, workAuthorizationEpoch } = useWorkspace();
  const workCommand = useWorkCommandEpoch();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<PlanBaselinePreview | null>(null);
  const [previewSourceKey, setPreviewSourceKey] = useState<string | null>(null);
  const [approvalConfirmed, setApprovalConfirmed] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const previewKey = `${session.tenant.id}:${session.person.id}:${workAuthorizationEpoch}:${workCommand.capturedEpoch}:${workCommand.currentEpoch}:${scopeIdentity}:${reason}`;
  const previewKeyRef = useRef(previewKey);
  previewKeyRef.current = previewKey;

  const baselineList = useQuery({
    queryKey: ["plan-baselines", session.tenant.id, session.person.id, workAuthorizationEpoch, scopeIdentity],
    queryFn: () => workApi.planBaselines(scope),
    enabled,
    retry: false,
  });
  const baselines = useMemo(() => baselineList.isSuccess
    ? [...baselineList.data].sort((left, right) => right.version - left.version || right.approvedAt.localeCompare(left.approvedAt))
    : [], [baselineList.data, baselineList.isSuccess]);
  const latestBaselineId = baselines[0]?.id ?? null;
  const selectedBaseline = selectedBaselineId ? baselines.find(baseline => baseline.id === selectedBaselineId) ?? null : null;

  useEffect(() => {
    if (enabled && baselineList.isSuccess && selectedBaselineId === null && baselines[0]) onSelectBaseline(baselines[0].id);
  }, [baselineList.isSuccess, baselines, enabled, onSelectBaseline, selectedBaselineId]);
  const comparison = useQuery({
    queryKey: ["plan-baseline-comparison", session.tenant.id, session.person.id, workAuthorizationEpoch, selectedBaselineId, comparisonPage, changedOnly],
    queryFn: () => workApi.comparePlanBaseline(selectedBaselineId!, { page: comparisonPage, pageSize: 20, changedOnly }),
    enabled: enabled && selectedBaselineId !== null,
    retry: false,
  });

  useEffect(() => {
    if (detailSourceActive) onComparisonLoadedItems(enabled && selectedBaselineId !== null && comparison.isSuccess
      ? comparison.data.items.map(item => ({ id: item.issueId }))
      : []);
  }, [comparison.data, comparison.isSuccess, detailSourceActive, enabled, onComparisonLoadedItems, selectedBaselineId]);

  function openComparisonDetail(issueId: string) {
    if (!comparison.isSuccess) return;
    onComparisonLoadedItems(comparison.data.items.map(item => ({ id: item.issueId })));
    onOpenDetail(issueId);
  }


  useEffect(() => {
    setPreview(null);
    setPreviewSourceKey(null);
    setApprovalConfirmed(false);
    setActionError(null);
  }, [previewKey]);
  useEffect(() => {
    if (!enabled || baselineList.isError) {
      setPreview(null);
      setPreviewSourceKey(null);
      setApprovalConfirmed(false);
    }
  }, [baselineList.isError, enabled]);

  const previewBaseline = useMutation({
    mutationFn: ({ input }: PreviewRequest) => workApi.previewPlanBaseline(input, session.csrfToken),
    onSuccess: (next, request) => {
      if (request.key !== previewKeyRef.current) return;
      setPreview(next);
      setPreviewSourceKey(request.key);
      setApprovalConfirmed(false);
      setActionError(null);
    },
    onError: (error, request) => {
      if (request.key === previewKeyRef.current) setActionError(error instanceof Error ? error.message : "无法生成完整基线预览；此前预览不会保留。");
    },
  });
  const approveBaseline = useMutation({
    mutationFn: ({ preview: next }: ApprovalRequest) => workApi.approvePlanBaseline({
      scope: next.scope,
      expectedBaselineId: next.expectedBaselineId,
      reason: next.reason,
      contentHash: next.contentHash,
    }, session.csrfToken, workCommand.requireCurrent()),
    onSuccess: (approved, request) => {
      if (request.key !== previewKeyRef.current) return;
      setPreview(null);
      setPreviewSourceKey(null);
      setApprovalConfirmed(false);
      setActionError(null);
      onSelectBaseline(approved.id);
      void queryClient.invalidateQueries({ queryKey: ["plan-baselines"] });
    },
    onError: (error, request) => {
      if (request.key !== previewKeyRef.current) return;
      setPreview(null);
      setPreviewSourceKey(null);
      setApprovalConfirmed(false);
      setActionError(error instanceof Error ? error.message : "无法批准基线；请重新读取当前范围后核对。");
    },
  });

  const currentPreview = preview !== null && previewSourceKey === previewKey ? preview : null;
  const previewCurrent = currentPreview !== null;
  const canPreview = enabled && baselineList.isSuccess && Boolean(reason.trim()) && !workCommand.stale && !previewBaseline.isPending && !approveBaseline.isPending;
  const canApprove = previewCurrent && approvalConfirmed && !workCommand.stale && !approveBaseline.isPending && !previewBaseline.isPending;
  const timezone = comparison.isSuccess ? comparison.data.timezone : session.tenant.timezone;
  const comparisonVersion = comparison.isSuccess ? comparison.data.baseline.version : selectedBaseline?.version ?? null;

  function requestPreview() {
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      setActionError("请先填写建立或重新建立基线的原因。");
      return;
    }
    setActionError(null);
    previewBaseline.mutate({
      key: previewKey,
      input: { scope, expectedBaselineId: latestBaselineId, reason: trimmedReason },
    });
  }

  return <section className="plan-baseline" aria-labelledby="plan-baseline-title">
    <header className="plan-baseline__header"><div><h2 id="plan-baseline-title">计划基线与实际对比</h2><p>版本固定完整工作台账，而非当前分析列表的筛选结果。</p></div></header>
    <Banner bordered closeIcon={null} description={`基线范围采用当前“${scopeLabel(scope)}”和统计周 ${scope.weekStart}；它忽略人员、类型、优先级、状态、搜索、指标和分析分页。统计周只是版本周期标签，不筛掉不在该周的需求。空值会显示为“未知”，不会由缺失历史推算预测。`} fullMode={false} title="完整范围说明" type="info" />
    {workCommand.stale ? <Banner bordered closeIcon={null} description="Work 能力已在本页载入后变更。预览和批准已暂停，当前预览不会被批准；请重新读取当前范围。" fullMode={false} title="基线当前只读" type="warning" /> : null}
    {!enabled ? <Banner bordered closeIcon={null} description="管理分析范围尚未有效读取，因此不会读取、保留或创建计划基线。" fullMode={false} title="未读取计划基线" type="warning" /> : null}
    {enabled && baselineList.isPending ? <LoadingPanel rows={3} /> : null}
    {enabled && baselineList.isError ? <ErrorPanel error={baselineList.error} onRetry={() => void baselineList.refetch()} title="无法读取我的范围基线版本列表；此前列表数据已隐藏" /> : null}
    {enabled && baselineList.isSuccess ? <>
      <section className="plan-baseline__creation" aria-labelledby="plan-baseline-create-title">
        <header><div><h3 id="plan-baseline-create-title">建立新版本</h3><p>{latestBaselineId ? "重新建立会保留所有已批准版本，并以当前最新版本为前序。" : "首次建立会固定当前完整范围。"}</p></div></header>
        <label htmlFor="plan-baseline-reason">建立原因</label>
        <Input disabled={previewBaseline.isPending || approveBaseline.isPending || workCommand.stale} id="plan-baseline-reason" maxLength={2000} onChange={setReason} placeholder="说明为何建立或重新建立此完整范围的基线" showClear value={reason} />
        {actionError ? <Banner bordered closeIcon={null} description={actionError} fullMode={false} title="基线操作未完成" type="danger" /> : null}
        {currentPreview ? <>
          <PreviewContent preview={currentPreview} />
          <Checkbox checked={approvalConfirmed} disabled={approveBaseline.isPending || workCommand.stale} onChange={event => setApprovalConfirmed(event.target.checked === true)}>我已核对完整预览、范围、未知字段和内容指纹，并明确批准建立此不可变版本。</Checkbox>
          <div className="plan-baseline__actions"><Button disabled={previewBaseline.isPending || approveBaseline.isPending} onClick={() => { setPreview(null); setPreviewSourceKey(null); setApprovalConfirmed(false); setActionError(null); }} theme="borderless">返回修改原因</Button><Button disabled={!canApprove} loading={approveBaseline.isPending} onClick={() => approveBaseline.mutate({ key: previewKey, preview: currentPreview })}>明确批准并建立版本</Button></div>
        </> : <div className="plan-baseline__actions"><Button disabled={!canPreview} loading={previewBaseline.isPending} onClick={requestPreview}>生成完整预览</Button></div>}
      </section>
      <section className="plan-baseline__version-section" aria-labelledby="plan-baseline-versions-title">
        <header><div><h3 id="plan-baseline-versions-title">我的范围基线版本</h3><p>版本按批准人及范围分别保留；获准管理者可通过基线链接读取。选择版本会写入链接；对比始终将该冻结版本与最新授权范围的当前实际状态并列显示。</p></div></header>
        <VersionList baselines={baselines} onSelect={onSelectBaseline} selectedBaselineId={selectedBaselineId} timezone={timezone} />
      </section>
    </> : null}
    {enabled && selectedBaselineId !== null ? <section className="plan-baseline__comparison" aria-labelledby="plan-baseline-comparison-title">
      <header><div><h3 id="plan-baseline-comparison-title">{comparisonVersion === null ? "链接中的基线版本：原始、当前与实际" : `版本 v${comparisonVersion}：原始、当前与实际`}</h3><p>原始是冻结快照；当前是本次读取的新鲜授权范围；实际事件与变更快照单独列示，取消、重开和完成不会相互替代。</p></div></header>
      {comparison.isPending ? <LoadingPanel rows={6} /> : null}
      {comparison.isError ? <ErrorPanel error={comparison.error} onRetry={() => void comparison.refetch()} title="无法读取此版本比较；此前比较数据已隐藏" /> : null}
      {comparison.isSuccess ? <>
        <Banner bordered closeIcon={null} description={`当前读取截点：${formatTimestamp(comparison.data.asOf, comparison.data.timezone)}（${comparison.data.timezone}）。总计 ${comparison.data.counts.all} 项，有差异或变更历史 ${comparison.data.counts.changed} 项。`} fullMode={false} title="比较读取说明" type="info" />
        {comparison.data.notes.length ? <section className="plan-baseline__notes"><h4>服务端比较说明</h4><ul>{comparison.data.notes.map((note, index) => <li key={`${index}:${note}`}>{note}</li>)}</ul></section> : null}
        <div className="plan-baseline__comparison-controls"><Checkbox checked={changedOnly} onChange={event => onChangedOnlyChange(event.target.checked === true)}>仅显示有差异或基线后变更历史的项（{comparison.data.counts.changed}）</Checkbox><span>共 {comparison.data.total} 项 · 第 {comparison.data.page} 页</span></div>
        <div className="plan-baseline__comparison-list">{comparison.data.items.length ? comparison.data.items.map(item => <ComparisonItemCard item={item} key={item.issueId} onOpenDetail={openComparisonDetail} timezone={comparison.data.timezone} />) : <p className="plan-baseline__empty">当前页没有可显示的比较项。</p>}</div>
        {comparison.data.total > comparison.data.pageSize ? <div className="plan-baseline__pagination"><Pagination currentPage={comparison.data.page} onPageChange={onComparisonPageChange} pageSize={comparison.data.pageSize} showQuickJumper showTotal total={comparison.data.total} /></div> : null}
      </> : null}
    </section> : null}
  </section>;
}
