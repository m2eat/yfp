import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconDelete, IconLink, IconRefresh, IconTickCircle } from "@douyinfe/semi-icons";
import { Banner, Button, Form, Modal, Tag, Toast } from "@douyinfe/semi-ui";
import type { CodeConnectionList, CodeEvidenceSnapshot, CodePullEventView, CodePullLinkView, CodeReviewDecisionView, IssueCodeReviewView } from "@yfp/contracts";

import { ErrorPanel, LoadingPanel } from "@/components/states";
import { useWorkspace } from "@/components/workspace";
import { invalidateWorkData } from "@/components/work-view";
import { formatDateTime } from "@/lib/format";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import { codeReviewBlockerText } from "@/lib/code-review";
import { workApi } from "@/lib/work-api";
import "@/components/code-review.css";

const modalWidth = "min(560px, calc(100vw - 32px))";
const evidenceModalWidth = "min(980px, calc(100vw - 32px))";

type LinkValues = { connectionId?: string; number?: string };
type RemoveValues = { reason?: string };
type DecisionValues = { acknowledgedLimitations?: boolean; decision?: "approved" | "changes_requested"; reason?: string };

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}


function checkTagColor(state: CodeEvidenceSnapshot["checks"][number]["state"]): "green" | "red" | "orange" | "grey" {
  if (state === "success") return "green";
  if (state === "failure") return "red";
  if (state === "pending") return "orange";
  return "grey";
}

function reviewTagColor(state: CodeEvidenceSnapshot["reviews"][number]["state"]): "green" | "red" | "blue" | "grey" | "orange" {
  if (state === "approved") return "green";
  if (state === "changes_requested") return "red";
  if (state === "commented") return "blue";
  if (state === "pending") return "orange";
  return "grey";
}


function EvidenceSnapshot({ snapshot }: { snapshot: CodeEvidenceSnapshot }) {
  return <div className="code-review-evidence">
    <dl className="code-review-evidence__facts">
      <div><dt>Head SHA</dt><dd><code>{snapshot.headSha}</code></dd></div>
      <div><dt>Base SHA</dt><dd><code>{snapshot.baseSha}</code></dd></div>
      <div><dt>目标分支</dt><dd>{snapshot.targetBranch}</dd></div>
      <div><dt>合并状态</dt><dd><Tag color={snapshot.state === "merged" ? "green" : snapshot.state === "open" ? "orange" : "grey"} size="small" type="light">{snapshot.state === "merged" ? "已合并" : snapshot.state === "open" ? "未合并" : "已关闭未合并"}</Tag>{snapshot.mergedAt ? <span> {formatDateTime(snapshot.mergedAt)}</span> : null}{snapshot.mergeCommitSha ? <code>{snapshot.mergeCommitSha}</code> : null}</dd></div>
      <div><dt>Head 分支</dt><dd>{snapshot.headBranch}</dd></div>
      <div><dt>仓库</dt><dd><a href={snapshot.repository.url} rel="noreferrer" target="_blank">{snapshot.repository.name}</a></dd></div>
      <div><dt>PR/MR</dt><dd><a href={snapshot.url} rel="noreferrer" target="_blank">{snapshot.title} · #{snapshot.number}</a></dd></div>
    </dl>
    <p className="code-review-evidence__notice">PR/MR 合并事实与工作项业务完成分别记录。这里不会自动改变 Work 状态；“验收完成”仍会执行现有的业务命令和代码准入检查。</p>
    <section className="code-review-evidence__section">
      <header><h4>文件与补丁覆盖</h4><Tag color={snapshot.filesComplete ? "green" : "orange"} size="small" type="light">{snapshot.filesComplete ? "文件列表完整" : "文件列表不完整"}</Tag></header>
      {snapshot.files.length ? <ul className="code-review-evidence__list">{snapshot.files.map(file => <li key={`${file.path}:${file.previousPath ?? ""}`}><div><code>{file.path}</code>{file.previousPath ? <span>（原 {file.previousPath}）</span> : null}<Tag color={file.complete ? "green" : "orange"} size="small" type="light">{file.complete ? "补丁完整" : "补丁受限"}</Tag></div><span>{file.status} · +{file.additions ?? "?"} / -{file.deletions ?? "?"}</span>{file.patch ? <details><summary>查看可用补丁</summary><pre>{file.patch}</pre></details> : <p>平台未返回可审阅补丁。</p>}</li>)}</ul> : <p className="code-review-evidence__empty">没有返回文件证据。</p>}
    </section>
    {snapshot.rawDiff ? <section className="code-review-evidence__section code-review-evidence__raw-diff">
      <header><h4>平台原始统一 diff</h4><Tag color="orange" size="small" type="light">不替代文件覆盖</Tag></header>
      <p className="code-review-evidence__notice">这是平台直接返回的原始统一 diff，不保证逐文件覆盖完整，也不保证包含二进制或被平台截断的内容；请结合文件覆盖状态和下方限制核对。</p>
      <details data-testid="code-review-raw-diff"><summary>查看平台原始 diff</summary><pre>{snapshot.rawDiff}</pre></details>
    </section> : null}
    <section className="code-review-evidence__section">
      <header><h4>必需检查与发布者身份</h4><Tag color={snapshot.checksComplete ? "green" : "orange"} size="small" type="light">{snapshot.checksComplete ? "检查证据完整" : "检查证据未知/不完整"}</Tag></header>
      {snapshot.checks.length ? <ul className="code-review-evidence__list">{snapshot.checks.map(check => <li key={check.id}><div><Tag color={checkTagColor(check.state)} size="small" type="light">{check.state}</Tag><strong>{check.name}</strong></div><span>发布者身份：{check.publisher ?? "平台未返回"} · SHA <code>{check.sha}</code>{check.updatedAt ? ` · ${formatDateTime(check.updatedAt)}` : ""}</span>{check.url ? <a href={check.url} rel="noreferrer" target="_blank">打开平台检查</a> : null}</li>)}</ul> : <p className="code-review-evidence__empty">没有返回检查记录；未知、缺失或失败的必需检查都会阻断代码准入。</p>}
    </section>
    <section className="code-review-evidence__section">
      <header><h4>外部平台评审证据</h4><Tag color={snapshot.reviewsComplete ? "green" : "orange"} size="small" type="light">{snapshot.reviewsComplete ? "评审记录完整" : "评审记录不完整"}</Tag></header>
      <p className="code-review-evidence__notice">外部批准仅作为证据，不替代本页由指定技术评审人作出的本地不可变决定。</p>
      {snapshot.reviews.length ? <ul className="code-review-evidence__list">{snapshot.reviews.map(review => <li key={review.id}><div><Tag color={reviewTagColor(review.state)} size="small" type="light">{review.state}</Tag><strong>{review.author}</strong>{review.stale ? <Tag color="orange" size="small" type="light">对当前 Head 已过期</Tag> : null}</div><span>{review.sha ? <>SHA <code>{review.sha}</code> · </> : null}{review.submittedAt ? formatDateTime(review.submittedAt) : "平台未给出提交时间"}</span>{review.url ? <a href={review.url} rel="noreferrer" target="_blank">打开平台评审</a> : null}</li>)}</ul> : <p className="code-review-evidence__empty">平台没有返回外部评审记录。</p>}
    </section>
    {snapshot.limitations.length ? <Banner bordered description={<ul className="code-review-evidence__limitations">{snapshot.limitations.map(limitation => <li key={limitation}>{limitation}</li>)}</ul>} fullMode={false} title="代码证据限制" type="warning" /> : null}
  </div>;
}

const reviewStateText: Record<string, string> = { approved: "批准", changes_requested: "要求修改", commented: "评论" };
const checksStateText: Record<string, string> = { success: "全部通过", failure: "失败", pending: "运行中" };

function pullEventText(event: CodePullEventView): string {
  const short = event.sha ? ` ${event.sha.slice(0, 8)}` : "";
  switch (event.kind) {
    case "opened": return "打开";
    case "ready": return "转为可评审";
    case "pushed": return `推送新提交${short}`;
    case "review_submitted": return `平台评审：${reviewStateText[event.detail.state ?? ""] ?? event.detail.state ?? "未知"}`;
    case "checks_changed": return `检查${checksStateText[event.detail.state ?? ""] ?? event.detail.state ?? ""}${event.detail.failing ? `（${event.detail.failing}）` : ""}${short}`;
    case "merged": return `合并${short}`;
    case "closed": return "关闭未合并";
    case "reopened": return "重新打开";
    case "retitled": return `标题改为「${event.detail.to ?? ""}」`;
  }
}

function pullEventColor(event: CodePullEventView): "green" | "red" | "orange" | "blue" | "grey" {
  if (event.kind === "merged" || (event.kind === "review_submitted" && event.detail.state === "approved") || (event.kind === "checks_changed" && event.detail.state === "success")) return "green";
  if ((event.kind === "review_submitted" && event.detail.state === "changes_requested") || (event.kind === "checks_changed" && event.detail.state === "failure")) return "red";
  if (event.kind === "closed") return "grey";
  if (event.kind === "checks_changed") return "orange";
  return "blue";
}

function PullTimeline({ events }: { events: CodePullEventView[] }) {
  return <details className="code-review-timeline">
    <summary>PR 时间线（{events.length}）</summary>
    <ol>{events.map(event => <li key={event.id}><span className="code-review-timeline__dot" data-color={pullEventColor(event)} /><time>{formatDateTime(event.occurredAt)}</time><span>{pullEventText(event)}</span>{event.actor ? <span className="code-review-timeline__actor">{event.actor}</span> : null}</li>)}</ol>
  </details>;
}

function LinkEvidence({ link, canManage, onRemove }: { link: CodePullLinkView; canManage: boolean; onRemove: (link: CodePullLinkView) => void }) {
  return <article className="code-review-link" data-testid={`code-review-link-${link.id}`}>
    <header className="code-review-link__header">
      <div>
        <div className="code-review-link__tags"><Tag color="blue" size="small" type="light">{link.provider === "github" ? "GitHub" : link.provider === "gitlab" ? "GitLab" : "Gitea"}</Tag><Tag color={link.active ? "green" : "grey"} size="small" type="light">{link.active ? "当前必需链接" : "已移除（历史保留）"}</Tag>{link.restricted ? <Tag color="orange" size="small" type="light">无仓库读取资格</Tag> : null}</div>
        <h3>{link.connectionName} · PR/MR #{link.number}</h3>
        <p>关联于 {formatDateTime(link.linkedAt)}{link.removedAt ? `；移除于 ${formatDateTime(link.removedAt)}：${link.removalReason ?? "未说明"}` : ""}</p>
      </div>
      {canManage && link.active ? <Button data-testid={`code-review-remove-${link.id}`} icon={<IconDelete />} onClick={() => onRemove(link)} size="small" theme="borderless" type="danger">移除关联</Button> : null}
    </header>
    {link.restricted ? <Banner bordered description="当前身份没有此连接的明确仓库读取资格。为避免以项目成员资格越过仓库授权，证据内容不会显示。" fullMode={false} title="证据受限" type="warning" /> : link.error ? <Banner bordered description={`${link.error}。为避免把旧观察当作当前事实，先前证据已隐藏；修复连接或权限后请重新刷新。`} fullMode={false} title="无法确认当前平台证据" type="danger" /> : link.observation ? <>{link.events.length ? <PullTimeline events={link.events} /> : null}<div className="code-review-link__observation"><span>最近确认于 {formatDateTime(link.confirmedAt ?? link.observation.observedAt)}{link.confirmedAt && link.confirmedAt !== link.observation.observedAt ? ` · 内容自 ${formatDateTime(link.observation.observedAt)} 起未变` : ""} · 连接配置 v{link.observation.connectionVersion}</span><code>{link.observation.contentHash}</code></div><EvidenceSnapshot snapshot={link.observation.snapshot} /></> : <Banner bordered description="尚未取得平台观察。请在连接实际检查成功后刷新此工作项的代码证据；没有观察不会通过任何代码准入。" fullMode={false} title="尚无代码证据" type="warning" />}
  </article>;
}

function LinkDialog({
  disabled,
  issueId,
  issueVersion,
  onLinked,
  projectId,
  scopeKey,
}: {
  disabled: boolean;
  issueId: string;
  issueVersion: number;
  onLinked: (next: IssueCodeReviewView) => void;
  projectId: string;
  scopeKey: string;
}) {
  const { session, workAuthorizationEpoch } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [formEpoch, setFormEpoch] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;
  const connections = useQuery({
    queryKey: ["code-connections", projectId, session.tenant.id, session.person.id, workAuthorizationEpoch],
    queryFn: () => workApi.listCodeConnections(projectId),
    enabled: open,
  });
  const link = useMutation({
    mutationFn: (input: { connectionId: string; number: number }) => workApi.linkCodePull(issueId, { ...input, version: issueVersion }, session.csrfToken),
  });
  const usableConnections = (connections.data as CodeConnectionList | undefined)?.connections.filter(connection => connection.enabled && connection.canManage) ?? [];

  function openDialog() {
    setFormError(null);
    setFormEpoch(value => value + 1);
    setOpen(true);
  }

  function submit(values: LinkValues) {
    const number = Number(values.number);
    if (!values.connectionId || !Number.isInteger(number) || number <= 0 || number > 2_147_483_647) return setFormError("请选择一个已启用连接，并输入正整数 PR/MR 编号。");
    setFormError(null);
    link.mutate({ connectionId: values.connectionId, number }, {
      onSuccess: next => {
        if (scopeRef.current !== scopeKey) return;
        onLinked(next);
        setOpen(false);
        Toast.success("PR/MR 已关联；请刷新实际证据后再进行技术评审。");
      },
      onError: error => {
        if (scopeRef.current !== scopeKey) return;
        setFormError(errorMessage(error, "无法关联 PR/MR；输入已保留，请核对工作项版本与连接权限。"));
      },
    });
  }

  return <>
    <Button data-testid="code-review-link" disabled={disabled} icon={<IconLink />} onClick={openDialog} size="small">关联 PR/MR</Button>
    <Modal bodyStyle={modalBodyStyle} centered closable={!link.isPending} footer={null} maskClosable={!link.isPending} onCancel={() => { if (!link.isPending) setOpen(false); }} title="关联代码 PR/MR" visible={open} width={modalWidth}>
      <div className="code-review-dialog">
        <p>关联会以当前工作项版本 v{issueVersion} 保存。随后请使用“刷新实际证据”读取平台当前状态；保存关联不代表证据读取成功。不会执行平台写入、评论、合并或运行仓库代码。</p>
        {connections.isError ? <Banner bordered description={errorMessage(connections.error, "无法读取可管理代码连接")} fullMode={false} title="连接列表不可用" type="danger" /> : null}
        <Form<LinkValues> autoScrollToError className="code-review-dialog__form" initValues={{ connectionId: undefined, number: "" }} key={`${open ? "open" : "closed"}:${formEpoch}`} onSubmit={submit} onSubmitFail={focusFirstInvalidField}>
          <Form.Select disabled={connections.isPending || link.isPending || usableConnections.length === 0} field="connectionId" label="已启用的代码连接" optionList={usableConnections.map(connection => ({ label: `${connection.name} · ${connection.repository} → ${connection.deliveryBranches.length ? connection.deliveryBranches.join("、") : "任意分支"}`, value: connection.id }))} rules={[{ message: "请选择代码连接。", required: true }]} />
          <Form.Input disabled={link.isPending} field="number" label="PR/MR 编号" maxLength={10} placeholder="例如：318" rules={[{ message: "请输入正整数编号。", required: true }]} />
          {connections.isSuccess && usableConnections.length === 0 ? <Banner bordered description="没有已启用且你可管理的代码连接。请由连接管理员先完成实际检查，或核对自身连接管理资格。" fullMode={false} title="没有可关联连接" type="warning" /> : null}
          {formError ? <Banner bordered description={formError} fullMode={false} title="关联未完成" type="danger" /> : null}
          <div className="code-review-dialog__actions"><Button disabled={link.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button><Button disabled={disabled || connections.isPending || usableConnections.length === 0} htmlType="submit" loading={link.isPending} theme="solid">保存关联</Button></div>
        </Form>
      </div>
    </Modal>
  </>;
}
function HistoricalDecisionEvidenceDialog({ decision, issueId, onClose }: {
  decision: CodeReviewDecisionView | null;
  issueId: string;
  onClose: () => void;
}) {
  const { session, workAuthorizationEpoch } = useWorkspace();
  const evidence = useQuery({
    queryKey: ["code-decision-evidence", issueId, decision?.id ?? "none", session.tenant.id, session.person.id, workAuthorizationEpoch],
    queryFn: () => workApi.getCodeDecisionEvidence(issueId, decision!.id),
    enabled: Boolean(decision),
  });
  return <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={onClose} title={decision ? `当时证据 · ${decision.actor.name} · ${formatDateTime(decision.createdAt)}` : "当时证据"} visible={decision !== null} width={evidenceModalWidth}>
    <div className="code-review-history-evidence">
      <p>以下为该不可变决定冻结时保存的连接策略与平台观察，不会重新读取代码平台或用最新 SHA 覆盖历史。</p>
      {evidence.isPending ? <LoadingPanel rows={5} /> : evidence.isError ? <ErrorPanel error={evidence.error} onRetry={() => evidence.refetch()} title="无法读取冻结的决定证据" /> : evidence.data ? <>
        <dl className="code-review-history-evidence__decision">
          <div><dt>决定</dt><dd>{evidence.data.decision.kind === "approved" ? "本地技术批准" : evidence.data.decision.kind === "changes_requested" ? "本地要求修改" : "业务验收记录"}</dd></div>
          <div><dt>当时工作项版本</dt><dd>v{evidence.data.decision.issueVersion}</dd></div>
          <div><dt>冻结的证据哈希</dt><dd><code>{evidence.data.decision.contentHash}</code></dd></div>
        </dl>
        {evidence.data.links.length ? evidence.data.links.map(link => <article className="code-review-history-evidence__link" key={`${link.connectionName}:${link.number}:${link.observation.id}`}>
          <header><div><Tag color="blue" size="small" type="light">{link.provider === "github" ? "GitHub" : link.provider === "gitlab" ? "GitLab" : "Gitea"}</Tag><h3>{link.connectionName} · PR/MR #{link.number}</h3></div><span>冻结观察：{formatDateTime(link.observation.observedAt)}</span></header>
          <dl className="code-review-history-evidence__policy">
            <div><dt>冻结的交付分支</dt><dd>{link.deliveryBranches.length ? link.deliveryBranches.join("、") : "任意分支"}</dd></div>
            <div><dt>冻结的连接策略</dt><dd>{link.requiredChecks.length ? <ul>{link.requiredChecks.map(check => <li key={`${check.name}:${check.publisher}`}><strong>{check.name}</strong> · 发布者身份 {check.publisher}</li>)}</ul> : link.checksExemptionReason ? <>免检：{link.checksExemptionReason}</> : <>尚未配置必需检查</>}</dd></div>
            <div><dt>连接配置版本</dt><dd>v{link.observation.connectionVersion}</dd></div>
            <div><dt>冻结观察哈希</dt><dd><code>{link.observation.contentHash}</code></dd></div>
          </dl>
          <EvidenceSnapshot snapshot={link.observation.snapshot} />
        </article>) : <p className="code-review-evidence__empty">该决定没有可读取的冻结链接观察。</p>}
      </> : null}
    </div>
  </Modal>;
}


export function CodeReviewSurface({ issueId, projectId, readOnly = false }: { issueId: string; projectId: string; readOnly?: boolean }) {
  const { session, workAuthorizationEpoch } = useWorkspace();
  const queryClient = useQueryClient();
  const scopeKey = `${session.tenant.id}:${session.person.id}:${workAuthorizationEpoch}`;
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;
  const reviewKey = ["issue-code-review", issueId, session.tenant.id, session.person.id, workAuthorizationEpoch] as const;
  const review = useQuery({ queryKey: reviewKey, queryFn: () => workApi.getCodeReview(issueId) });
  const [removeLink, setRemoveLink] = useState<CodePullLinkView | null>(null);
  const [removeFormEpoch, setRemoveFormEpoch] = useState(0);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [decisionEvidence, setDecisionEvidence] = useState<CodeReviewDecisionView | null>(null);
  const unlink = useMutation({
    mutationFn: ({ linkId, version, reason }: { linkId: string; version: number; reason: string }) => workApi.unlinkCodePull(issueId, linkId, { reason, version }, session.csrfToken),
  });
  const refresh = useMutation({
    mutationFn: (version: number) => workApi.refreshCodeReview(issueId, version, session.csrfToken),
  });
  const decide = useMutation({
    mutationFn: (input: { acknowledgedLimitations: true; contentHash: string; decision: "approved" | "changes_requested"; reason: string; version: number }) => workApi.decideCodeReview(issueId, input, session.csrfToken),
  });

  async function acceptReviewResult(next: IssueCodeReviewView) {
    if (scopeRef.current !== scopeKey) return;
    queryClient.setQueryData(reviewKey, next);
    await invalidateWorkData(queryClient, projectId, issueId);
  }

  function openRemove(link: CodePullLinkView) {
    setRemoveError(null);
    setRemoveFormEpoch(value => value + 1);
    setRemoveLink(link);
  }

  function submitRemoval(values: RemoveValues) {
    const reason = String(values.reason ?? "").trim();
    const data = review.data;
    if (!removeLink || !data || !reason) return setRemoveError("请说明移除关联的原因。");
    setRemoveError(null);
    unlink.mutate({ linkId: removeLink.id, reason, version: data.issueVersion }, {
      onSuccess: next => {
        if (scopeRef.current !== scopeKey) return;
        void acceptReviewResult(next);
        setRemoveLink(null);
        Toast.success("PR/MR 关联已移除；不可变历史和移除原因仍保留。");
      },
      onError: error => {
        if (scopeRef.current !== scopeKey) return;
        setRemoveError(errorMessage(error, "无法移除关联；原因已保留，请核对当前工作项版本。"));
      },
    });
  }

  function refreshEvidence(version: number) {
    refresh.mutate(version, {
      onSuccess: next => {
        if (scopeRef.current !== scopeKey) return;
        void acceptReviewResult(next);
        Toast.success("已刷新真实平台代码证据。请核对 Head、检查和覆盖限制后再作技术决定。");
      },
      onError: error => {
        if (scopeRef.current !== scopeKey) return;
        Toast.error(errorMessage(error, "无法刷新平台证据；旧证据不会当作当前事实。"));
        void queryClient.invalidateQueries({ queryKey: reviewKey });
      },
    });
  }

  function submitDecision(values: DecisionValues) {
    const data = review.data;
    const reason = String(values.reason ?? "").trim();
    if (!data?.contentHash) return setDecisionError("当前没有可确认的代码内容哈希；请先刷新真实证据。");
    if (!values.acknowledgedLimitations) return setDecisionError("请明确确认已阅读证据覆盖限制后再作出技术决定。");
    if (!reason) return setDecisionError("请填写技术决定理由。");
    setDecisionError(null);
    decide.mutate({ acknowledgedLimitations: true, contentHash: data.contentHash, decision: values.decision ?? "approved", reason, version: data.issueVersion }, {
      onSuccess: next => {
        if (scopeRef.current !== scopeKey) return;
        void acceptReviewResult(next);
        Toast.success("本地技术决定已记录为不可变历史；服务端已按当前证据哈希复核。");
      },
      onError: error => {
        if (scopeRef.current !== scopeKey) return;
        setDecisionError(errorMessage(error, "无法记录技术决定；输入已保留，可能是证据或工作项版本已更新。"));
        void queryClient.invalidateQueries({ queryKey: reviewKey });
      },
    });
  }

  const currentTechnicalDecision = useMemo(() => review.data?.decisions.find(decision => decision.current && (decision.kind === "approved" || decision.kind === "changes_requested")) ?? null, [review.data?.decisions]);
  if (review.isPending) return <LoadingPanel rows={5} />;
  if (review.isError) return <ErrorPanel error={review.error} onRetry={() => review.refetch()} title="无法读取代码评审证据" />;
  const data = review.data;
  const disabled = readOnly;
  const activeLinks = data.links.filter(link => link.active);
  const hasActiveCodeLinks = activeLinks.length > 0;
  const hasRestrictedEvidence = data.links.some(link => link.restricted);
  return <section aria-labelledby="code-review-heading" className="code-review" data-testid="code-review-surface">
    <header className="code-review__header">
      <div>
        <h2 id="code-review-heading">代码证据与技术评审</h2>
        <p>工作项版本 v{data.issueVersion} · 观察截至 {formatDateTime(data.asOf)}。代码证据、技术评审与业务验收独立：平台和本页按钮都不会自动完成任务。</p>
      </div>
      <div className="code-review__header-actions">
        <Tag color={!hasActiveCodeLinks || hasRestrictedEvidence ? "grey" : data.reviewApproved ? "green" : "orange"} size="small" type="light">{!hasActiveCodeLinks ? "无当前代码关联（不适用）" : hasRestrictedEvidence ? "技术评审证据受限" : data.reviewApproved ? "当前技术评审已批准" : "尚未满足技术评审"}</Tag>
        <Tag color={!hasRestrictedEvidence && data.acceptanceRecorded ? "green" : "grey"} size="small" type="light">{hasRestrictedEvidence ? "业务验收证据受限" : data.acceptanceRecorded ? "已记录业务验收" : "尚未业务验收"}</Tag>
        {data.canManage ? <LinkDialog disabled={disabled} issueId={issueId} issueVersion={data.issueVersion} onLinked={next => { void acceptReviewResult(next); }} projectId={projectId} scopeKey={scopeKey} /> : null}
        <Button data-testid="code-review-refresh" disabled={disabled || refresh.isPending || activeLinks.length === 0} icon={<IconRefresh />} loading={refresh.isPending} onClick={() => refreshEvidence(data.issueVersion)} size="small" theme="outline">刷新实际证据</Button>
      </div>
    </header>
    {readOnly ? <Banner bordered description="项目已归档或 Work 当前只读。历史代码证据仍可查看，但不会读取平台或写入技术决定。" fullMode={false} title="代码评审只读" type="warning" /> : null}
    {!data.canManage ? <Banner bordered description="只有当前项目管理员可以关联或移除 PR/MR。管理员本身仍必须在连接的明确读取者名单中才能查看非受限证据。" fullMode={false} title="关联管理不可用" type="info" /> : null}
    {hasActiveCodeLinks && !data.canReview ? <Banner bordered description="只有此工作项当前指定的技术评审人，并且同时拥有当前项目职责与该连接的明确读取资格，才能记录本地技术决定。" fullMode={false} title="技术决定不可用" type="info" /> : null}
    {hasActiveCodeLinks ? data.contentHash ? <div className="code-review__content-hash"><span>当前代码证据哈希</span><code>{data.contentHash}</code></div> : <Banner bordered description="活动 PR/MR 没有稳定的当前证据哈希。实际刷新失败、缺少观察或证据受限时，不能提交技术决定或通过代码准入。" fullMode={false} title="尚无可评审的当前代码证据" type="warning" /> : <Banner bordered description="当前工作项没有活动 PR/MR 关联，代码门禁和本地技术决定不适用；严格流程的原有评审与业务验收规则保持不变。" fullMode={false} title="无当前代码关联" type="info" />}
    {hasActiveCodeLinks ? data.blockers.length ? <Banner bordered description={<ul className="code-review__blockers">{data.blockers.map(blocker => <li key={blocker}>{codeReviewBlockerText(blocker)}</li>)}</ul>} fullMode={false} title="当前代码准入阻断项" type="danger" /> : <Banner bordered description={data.acceptanceRecorded ? "当前技术批准与指定验收人的业务验收已分别记录，可在下方查看各自冻结的证据。" : "当前活动代码关联没有服务端报告的代码准入阻断项；业务验收仍需由指定验收人使用现有“验收完成”命令明确执行。"} fullMode={false} title="代码准入状态" type="success" /> : null}
    <section aria-label="关联的 PR/MR" className="code-review__links">
      {data.links.length ? data.links.map(link => <LinkEvidence canManage={data.canManage && !disabled} key={link.id} link={link} onRemove={openRemove} />) : <div className="code-review__empty"><IconLink /><p>尚未关联 PR/MR。仅在项目管理员显式关联活动 PR/MR 后，代码门禁与本地技术评审才适用；没有代码关联的严格流程工作项继续使用原有评审和业务验收。</p></div>}
    </section>
    {data.commits.length || data.restrictedCommits ? <section aria-labelledby="code-review-commits-heading" className="code-review__commits">
      <header><h3 id="code-review-commits-heading">提到此工作项的提交</h3><p>推送到仓库、提交信息中写有工作项编号的提交，仅作参考，不影响代码准入。PR 的合并提交不重复列出。</p></header>
      {data.commits.length ? <ul className="code-review-evidence__list">{data.commits.map(commit => <li key={commit.id}><div><code>{commit.sha.slice(0, 8)}</code><strong>{commit.summary}</strong></div><span>{commit.repository} · {commit.branch}{commit.author ? ` · ${commit.author}` : ""}{commit.committedAt ? ` · ${formatDateTime(commit.committedAt)}` : ""}</span>{commit.url ? <a href={commit.url} rel="noreferrer" target="_blank">打开平台提交</a> : null}</li>)}</ul> : null}
      {data.restrictedCommits ? <p className="code-review-evidence__empty">另有 {data.restrictedCommits} 个提交来自你没有读取资格的仓库，内容不显示。</p> : null}
    </section> : null}
    <section aria-labelledby="code-review-decision-heading" className="code-review__decisions">
      <header><div><h3 id="code-review-decision-heading">本地技术决定与不可变历史</h3><p>外部平台评审保持为证据。本地批准或要求修改会固定当前工作项版本、完整证据指纹及理由；之后的 SHA、检查、策略或工作项版本变化都会使旧决定显示为过期。</p></div><Tag color={!hasActiveCodeLinks || hasRestrictedEvidence ? "grey" : currentTechnicalDecision?.kind === "approved" ? "green" : currentTechnicalDecision ? "red" : "orange"} size="small" type="light">{hasRestrictedEvidence ? "历史证据受限" : !hasActiveCodeLinks ? "无代码链接（不适用）" : currentTechnicalDecision ? currentTechnicalDecision.kind === "approved" ? "当前技术批准" : "当前要求修改" : "没有当前技术决定"}</Tag></header>
      {data.decisions.length ? <ol className="code-review__decision-history">{data.decisions.map(decision => <li key={decision.id}><div><Tag color={decision.kind === "approved" ? "green" : decision.kind === "changes_requested" ? "red" : "blue"} size="small" type="light">{decision.kind === "approved" ? "本地技术批准" : decision.kind === "changes_requested" ? "本地要求修改" : "业务验收记录"}</Tag><Tag color={decision.current ? "green" : "orange"} size="small" type="light">{decision.current ? "当前" : "已过期"}</Tag><strong>{decision.actor.name}</strong><span>{formatDateTime(decision.createdAt)} · 工作项 v{decision.issueVersion}</span><Button data-testid={`code-review-decision-evidence-${decision.id}`} onClick={() => setDecisionEvidence(decision)} size="small" theme="borderless">查看当时证据</Button></div><p>{decision.reason}</p><code>{decision.contentHash}</code></li>)}</ol> : <p className="code-review-evidence__empty">{hasRestrictedEvidence ? "当前身份不能读取完整的技术决定和业务验收历史；记录是否存在不可据此判断。" : hasActiveCodeLinks ? "尚无本地技术决定或业务验收记录。" : "当前没有活动代码关联；本地技术决定不适用。业务验收记录会在现有 Work 命令实际完成后保留。"}</p>}
      {hasActiveCodeLinks && data.canReview && !disabled ? <Form<DecisionValues> autoScrollToError className="code-review__decision-form" initValues={{ acknowledgedLimitations: false, decision: "approved", reason: "" }} key={`${data.issueVersion}:${data.contentHash ?? "none"}`} onSubmit={submitDecision} onSubmitFail={focusFirstInvalidField}>
        <Form.Select field="decision" label="本地技术决定" optionList={[{ label: "技术批准", value: "approved" }, { label: "要求修改", value: "changes_requested" }]} rules={[{ required: true }]} />
        <Form.TextArea field="reason" label="技术理由" maxLength={6000} placeholder="说明已核对的代码事实、检查身份、限制和结论。" rows={4} rules={[{ message: "请填写技术理由。", required: true }]} />
        <Form.Checkbox field="acknowledgedLimitations" noLabel>我已阅读文件/补丁、检查与评审证据的限制，并确认此决定仅针对页面显示的当前证据哈希。</Form.Checkbox>
        {decisionError ? <Banner bordered description={decisionError} fullMode={false} title="技术决定未记录" type="danger" /> : null}
        <Button data-testid="code-review-decide" disabled={!data.contentHash || decide.isPending} htmlType="submit" icon={<IconTickCircle />} loading={decide.isPending}>记录本地技术决定</Button>
      </Form> : null}
    </section>
    <HistoricalDecisionEvidenceDialog decision={decisionEvidence} issueId={issueId} onClose={() => setDecisionEvidence(null)} />
    <Modal bodyStyle={modalBodyStyle} centered closable={!unlink.isPending} footer={null} maskClosable={!unlink.isPending} onCancel={() => { if (!unlink.isPending) setRemoveLink(null); }} title={`移除 PR/MR #${removeLink?.number ?? ""} 关联`} visible={removeLink !== null} width={modalWidth}>
      <div className="code-review-dialog"><p>移除会停止该链接对当前代码准入的要求，但会保留历史关联、观察和移除理由。必须按当前工作项版本 v{data.issueVersion} 提交，不能静默覆盖其他人的更新。</p><Form<RemoveValues> autoScrollToError className="code-review-dialog__form" initValues={{ reason: "" }} key={`${removeLink?.id ?? "none"}:${removeFormEpoch}`} onSubmit={submitRemoval} onSubmitFail={focusFirstInvalidField}><Form.TextArea field="reason" label="移除原因" maxLength={2000} rows={4} rules={[{ message: "请说明移除原因。", required: true }]} />{removeError ? <Banner bordered description={removeError} fullMode={false} title="关联未移除" type="danger" /> : null}<div className="code-review-dialog__actions"><Button disabled={unlink.isPending} onClick={() => setRemoveLink(null)} theme="borderless">取消</Button><Button data-testid="code-review-remove-confirm" disabled={disabled} htmlType="submit" loading={unlink.isPending} type="danger">确认移除关联</Button></div></Form></div>
    </Modal>
  </section>;
}
