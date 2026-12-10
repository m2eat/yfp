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


/** The short form of a commit id people recognise; the full one shows on hover. */
function shortSha(sha: string): string {
  return sha.slice(0, 8);
}

function EvidenceSnapshot({ snapshot }: { snapshot: CodeEvidenceSnapshot }) {
  return <div className="code-review-evidence">
    <dl className="code-review-evidence__facts">
      <div><dt>最新提交</dt><dd><code title={snapshot.headSha}>{shortSha(snapshot.headSha)}</code></dd></div>
      <div><dt>基准提交</dt><dd><code title={snapshot.baseSha}>{shortSha(snapshot.baseSha)}</code></dd></div>
      <div><dt>目标分支</dt><dd>{snapshot.targetBranch}</dd></div>
      <div><dt>合并状态</dt><dd><Tag color={snapshot.state === "merged" ? "green" : snapshot.state === "open" ? "orange" : "grey"} size="small" type="light">{snapshot.state === "merged" ? "已合并" : snapshot.state === "open" ? "未合并" : "已关闭未合并"}</Tag>{snapshot.mergedAt ? <span> {formatDateTime(snapshot.mergedAt)}</span> : null}{snapshot.mergeCommitSha ? <code title={snapshot.mergeCommitSha}>{shortSha(snapshot.mergeCommitSha)}</code> : null}</dd></div>
      <div><dt>来源分支</dt><dd>{snapshot.headBranch}</dd></div>
      <div><dt>仓库</dt><dd><a href={snapshot.repository.url} rel="noreferrer" target="_blank">{snapshot.repository.name}</a></dd></div>
      <div><dt>PR/MR</dt><dd><a href={snapshot.url} rel="noreferrer" target="_blank">{snapshot.title} · #{snapshot.number}</a></dd></div>
    </dl>
    <p className="code-review-evidence__notice">PR/MR 合并只说明代码已经合入，不会自动改变工作项的状态；业务验收仍由验收人点“验收完成”。</p>
    <section className="code-review-evidence__section">
      <header><h4>改动的文件</h4><Tag color={snapshot.filesComplete ? "green" : "orange"} size="small" type="light">{snapshot.filesComplete ? "文件列表完整" : "文件列表不完整"}</Tag></header>
      {snapshot.files.length ? <ul className="code-review-evidence__list">{snapshot.files.map(file => <li key={`${file.path}:${file.previousPath ?? ""}`}><div><code>{file.path}</code>{file.previousPath ? <span>（原 {file.previousPath}）</span> : null}<Tag color={file.complete ? "green" : "orange"} size="small" type="light">{file.complete ? "改动完整" : "改动不完整"}</Tag></div><span>{file.status} · +{file.additions ?? "?"} / -{file.deletions ?? "?"}</span>{file.patch ? <details><summary>查看改动</summary><pre>{file.patch}</pre></details> : <p>代码平台没有返回这个文件的改动内容。</p>}</li>)}</ul> : <p className="code-review-evidence__empty">代码平台没有返回改动的文件。</p>}
    </section>
    {snapshot.rawDiff ? <section className="code-review-evidence__section code-review-evidence__raw-diff">
      <header><h4>完整代码差异</h4><Tag color="orange" size="small" type="light">平台原文</Tag></header>
      <p className="code-review-evidence__notice">代码平台直接返回的差异原文，可能不完整（例如二进制文件或被平台截断的内容），请结合上面的文件列表核对。</p>
      <details data-testid="code-review-raw-diff"><summary>查看差异原文</summary><pre>{snapshot.rawDiff}</pre></details>
    </section> : null}
    <section className="code-review-evidence__section">
      <header><h4>自动检查</h4><Tag color={snapshot.checksComplete ? "green" : "orange"} size="small" type="light">{snapshot.checksComplete ? "检查结果完整" : "检查结果不完整"}</Tag></header>
      {snapshot.checks.length ? <ul className="code-review-evidence__list">{snapshot.checks.map(check => <li key={check.id}><div><Tag color={checkTagColor(check.state)} size="small" type="light">{check.state}</Tag><strong>{check.name}</strong></div><span>来源：{check.publisher ?? "平台未返回"} · 提交 <code title={check.sha}>{shortSha(check.sha)}</code>{check.updatedAt ? ` · ${formatDateTime(check.updatedAt)}` : ""}</span>{check.url ? <a href={check.url} rel="noreferrer" target="_blank">打开平台检查</a> : null}</li>)}</ul> : <p className="code-review-evidence__empty">没有读到检查结果；必需检查没有结果、缺失或失败时，工作项过不了代码这一关。</p>}
    </section>
    <section className="code-review-evidence__section">
      <header><h4>代码平台上的评审</h4><Tag color={snapshot.reviewsComplete ? "green" : "orange"} size="small" type="light">{snapshot.reviewsComplete ? "评审记录完整" : "评审记录不完整"}</Tag></header>
      <p className="code-review-evidence__notice">代码平台上的批准仅供参考，技术评审以本页指定评审人记录的结论为准。</p>
      {snapshot.reviews.length ? <ul className="code-review-evidence__list">{snapshot.reviews.map(review => <li key={review.id}><div><Tag color={reviewTagColor(review.state)} size="small" type="light">{review.state}</Tag><strong>{review.author}</strong>{review.stale ? <Tag color="orange" size="small" type="light">针对的是旧提交</Tag> : null}</div><span>{review.sha ? <>提交 <code title={review.sha}>{shortSha(review.sha)}</code> · </> : null}{review.submittedAt ? formatDateTime(review.submittedAt) : "平台未给出提交时间"}</span>{review.url ? <a href={review.url} rel="noreferrer" target="_blank">打开平台评审</a> : null}</li>)}</ul> : <p className="code-review-evidence__empty">平台没有返回外部评审记录。</p>}
    </section>
    {snapshot.limitations.length ? <Banner bordered description={<ul className="code-review-evidence__limitations">{snapshot.limitations.map(limitation => <li key={limitation}>{limitation}</li>)}</ul>} fullMode={false} title="没有读全的地方" type="warning" /> : null}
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
        <div className="code-review-link__tags"><Tag color="blue" size="small" type="light">{link.provider === "github" ? "GitHub" : link.provider === "gitlab" ? "GitLab" : "Gitea"}</Tag><Tag color={link.active ? "green" : "grey"} size="small" type="light">{link.active ? "当前关联" : "已移除"}</Tag>{link.restricted ? <Tag color="orange" size="small" type="light">无权查看仓库</Tag> : null}</div>
        <h3>{link.connectionName} · PR/MR #{link.number}</h3>
        <p>关联于 {formatDateTime(link.linkedAt)}{link.removedAt ? `；移除于 ${formatDateTime(link.removedAt)}：${link.removalReason ?? "未说明"}` : ""}</p>
      </div>
      {canManage && link.active ? <Button data-testid={`code-review-remove-${link.id}`} icon={<IconDelete />} onClick={() => onRemove(link)} size="small" theme="borderless" type="danger">移除关联</Button> : null}
    </header>
    {link.restricted ? <Banner bordered description="你不在这个代码连接的读者名单里，PR 的内容不显示。" fullMode={false} title="无权查看" type="warning" /> : link.error ? <Banner bordered description={`${link.error}。为避免把过时的信息当成现状，之前读到的内容已隐藏；修复连接或权限后请重新刷新。`} fullMode={false} title="暂时读不到代码平台" type="danger" /> : link.observation ? <>{link.events.length ? <PullTimeline events={link.events} /> : null}<div className="code-review-link__observation"><span>最近确认于 {formatDateTime(link.confirmedAt ?? link.observation.observedAt)}{link.confirmedAt && link.confirmedAt !== link.observation.observedAt ? ` · 内容自 ${formatDateTime(link.observation.observedAt)} 起未变` : ""} </span></div><EvidenceSnapshot snapshot={link.observation.snapshot} /></> : <Banner bordered description="请点“刷新”从代码平台读取这个 PR 的最新情况；读取之前，工作项过不了代码这一关。" fullMode={false} title="还没有读取 PR 信息" type="warning" />}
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
        Toast.success("PR/MR 已关联；请点“刷新”读取最新情况后再做技术评审。");
      },
      onError: error => {
        if (scopeRef.current !== scopeKey) return;
        setFormError(errorMessage(error, "无法关联 PR/MR；输入已保留，请刷新页面后重试，或确认你可以管理这个代码连接。"));
      },
    });
  }

  return <>
    <Button data-testid="code-review-link" disabled={disabled} icon={<IconLink />} onClick={openDialog} size="small">关联 PR/MR</Button>
    <Modal bodyStyle={modalBodyStyle} centered closable={!link.isPending} footer={null} maskClosable={!link.isPending} onCancel={() => { if (!link.isPending) setOpen(false); }} title="关联代码 PR/MR" visible={open} width={modalWidth}>
      <div className="code-review-dialog">
        <p>关联后请点“刷新”从代码平台读取这个 PR 的最新情况。这里只读取，不会在代码平台上评论、合并或运行代码。</p>
        {connections.isError ? <Banner bordered description={errorMessage(connections.error, "无法读取可管理代码连接")} fullMode={false} title="连接列表不可用" type="danger" /> : null}
        <Form<LinkValues> autoScrollToError className="code-review-dialog__form" initValues={{ connectionId: undefined, number: "" }} key={`${open ? "open" : "closed"}:${formEpoch}`} onSubmit={submit} onSubmitFail={focusFirstInvalidField}>
          <Form.Select disabled={connections.isPending || link.isPending || usableConnections.length === 0} field="connectionId" label="已启用的代码连接" optionList={usableConnections.map(connection => ({ label: `${connection.name} · ${connection.repository} → ${connection.deliveryBranches.length ? connection.deliveryBranches.join("、") : "任意分支"}`, value: connection.id }))} rules={[{ message: "请选择代码连接。", required: true }]} />
          <Form.Input disabled={link.isPending} field="number" label="PR/MR 编号" maxLength={10} placeholder="例如：318" rules={[{ message: "请输入正整数编号。", required: true }]} />
          {connections.isSuccess && usableConnections.length === 0 ? <Banner bordered description="没有已启用、且你可以管理的代码连接。请项目负责人先在“成员与设置 → 集成”中连接代码仓库。" fullMode={false} title="没有可关联连接" type="warning" /> : null}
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
  return <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={onClose} title={decision ? `当时的代码 · ${decision.actor.name} · ${formatDateTime(decision.createdAt)}` : "当时的代码"} visible={decision !== null} width={evidenceModalWidth}>
    <div className="code-review-history-evidence">
      <p>以下是记录这条结论时保存下来的代码情况和检查要求，不会被之后的提交或配置变化覆盖。</p>
      {evidence.isPending ? <LoadingPanel rows={5} /> : evidence.isError ? <ErrorPanel error={evidence.error} onRetry={() => evidence.refetch()} title="无法读取当时的代码情况" /> : evidence.data ? <>
        <dl className="code-review-history-evidence__decision">
          <div><dt>结论</dt><dd>{evidence.data.decision.kind === "approved" ? "技术评审通过" : evidence.data.decision.kind === "changes_requested" ? "要求修改" : "业务验收"}</dd></div>
          <div><dt>当时工作项版本</dt><dd>v{evidence.data.decision.issueVersion}</dd></div>
        </dl>
        {evidence.data.links.length ? evidence.data.links.map(link => <article className="code-review-history-evidence__link" key={`${link.connectionName}:${link.number}:${link.observation.id}`}>
          <header><div><Tag color="blue" size="small" type="light">{link.provider === "github" ? "GitHub" : link.provider === "gitlab" ? "GitLab" : "Gitea"}</Tag><h3>{link.connectionName} · PR/MR #{link.number}</h3></div><span>读取于 {formatDateTime(link.observation.observedAt)}</span></header>
          <dl className="code-review-history-evidence__policy">
            <div><dt>算作交付的分支</dt><dd>{link.deliveryBranches.length ? link.deliveryBranches.join("、") : "任意分支"}</dd></div>
            <div><dt>必需检查</dt><dd>{link.requiredChecks.length ? <ul>{link.requiredChecks.map(check => <li key={`${check.name}:${check.publisher}`}><strong>{check.name}</strong> · 来源 {check.publisher}</li>)}</ul> : link.checksExemptionReason ? <>免检：{link.checksExemptionReason}</> : <>尚未配置必需检查</>}</dd></div>
          </dl>
          <EvidenceSnapshot snapshot={link.observation.snapshot} />
        </article>) : <p className="code-review-evidence__empty">这条结论没有保存可查看的 PR 信息。</p>}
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
        Toast.success("PR/MR 关联已移除；关联记录和移除原因仍会保留。");
      },
      onError: error => {
        if (scopeRef.current !== scopeKey) return;
        setRemoveError(errorMessage(error, "无法移除关联；原因已保留，请刷新后重试。"));
      },
    });
  }

  function refreshEvidence(version: number) {
    refresh.mutate(version, {
      onSuccess: next => {
        if (scopeRef.current !== scopeKey) return;
        void acceptReviewResult(next);
        Toast.success("已从代码平台刷新。请核对最新提交和检查结果后再做技术评审。");
      },
      onError: error => {
        if (scopeRef.current !== scopeKey) return;
        Toast.error(errorMessage(error, "无法从代码平台刷新；之前读到的内容不会被当成现状。"));
        void queryClient.invalidateQueries({ queryKey: reviewKey });
      },
    });
  }

  function submitDecision(values: DecisionValues) {
    const data = review.data;
    const reason = String(values.reason ?? "").trim();
    if (!data?.contentHash) return setDecisionError("还没有可评审的代码信息；请先刷新。");
    if (!values.acknowledgedLimitations) return setDecisionError("请先勾选已了解没有读全的地方。");
    if (!reason) return setDecisionError("请填写理由。");
    setDecisionError(null);
    decide.mutate({ acknowledgedLimitations: true, contentHash: data.contentHash, decision: values.decision ?? "approved", reason, version: data.issueVersion }, {
      onSuccess: next => {
        if (scopeRef.current !== scopeKey) return;
        void acceptReviewResult(next);
        Toast.success("技术评审结论已记录。");
      },
      onError: error => {
        if (scopeRef.current !== scopeKey) return;
        setDecisionError(errorMessage(error, "无法记录结论；输入已保留。代码或工作项可能刚有更新，请刷新后重试。"));
        void queryClient.invalidateQueries({ queryKey: reviewKey });
      },
    });
  }

  const currentTechnicalDecision = useMemo(() => review.data?.decisions.find(decision => decision.current && (decision.kind === "approved" || decision.kind === "changes_requested")) ?? null, [review.data?.decisions]);
  if (review.isPending) return <LoadingPanel rows={5} />;
  if (review.isError) return <ErrorPanel error={review.error} onRetry={() => review.refetch()} title="无法读取代码信息" />;
  const data = review.data;
  const disabled = readOnly;
  const activeLinks = data.links.filter(link => link.active);
  const hasActiveCodeLinks = activeLinks.length > 0;
  const hasRestrictedEvidence = data.links.some(link => link.restricted);
  return <section aria-labelledby="code-review-heading" className="code-review" data-testid="code-review-surface">
    <header className="code-review__header">
      <div>
        <h2 id="code-review-heading">代码与技术评审</h2>
        <p>读取于 {formatDateTime(data.asOf)}。代码合并、技术评审和业务验收各自记录，代码平台和本页的操作都不会自动完成工作项。</p>
      </div>
      <div className="code-review__header-actions">
        <Tag color={!hasActiveCodeLinks || hasRestrictedEvidence ? "grey" : data.reviewApproved ? "green" : "orange"} size="small" type="light">{!hasActiveCodeLinks ? "未关联 PR" : hasRestrictedEvidence ? "技术评审无权查看" : data.reviewApproved ? "技术评审已通过" : "技术评审未通过"}</Tag>
        <Tag color={!hasRestrictedEvidence && data.acceptanceRecorded ? "green" : "grey"} size="small" type="light">{hasRestrictedEvidence ? "业务验收无权查看" : data.acceptanceRecorded ? "已业务验收" : "尚未业务验收"}</Tag>
        {data.canManage ? <LinkDialog disabled={disabled} issueId={issueId} issueVersion={data.issueVersion} onLinked={next => { void acceptReviewResult(next); }} projectId={projectId} scopeKey={scopeKey} /> : null}
        <Button data-testid="code-review-refresh" disabled={disabled || refresh.isPending || activeLinks.length === 0} icon={<IconRefresh />} loading={refresh.isPending} onClick={() => refreshEvidence(data.issueVersion)} size="small" theme="outline">刷新</Button>
      </div>
    </header>
    {readOnly ? <Banner bordered description="项目已归档或当前只读。可以查看已有记录，但不会读取代码平台，也不能记录结论。" fullMode={false} title="只读" type="warning" /> : null}
    {!data.canManage ? <Banner bordered description="只有项目负责人可以关联或移除 PR/MR；查看 PR 的内容还需要在代码连接的读者名单里。" fullMode={false} title="不能关联 PR/MR" type="info" /> : null}
    {hasActiveCodeLinks && !data.canReview ? <Banner bordered description="只有这个工作项指定的技术评审人（且在代码连接的读者名单里）可以记录技术评审结论。" fullMode={false} title="不能记录技术评审" type="info" /> : null}
    {hasActiveCodeLinks ? data.contentHash ? null : <Banner bordered description="刷新失败、还没读取或无权查看时，不能记录技术评审结论，工作项也过不了代码这一关。" fullMode={false} title="还没有可评审的代码信息" type="warning" /> : <Banner bordered description="这个工作项还没有关联 PR，技术评审不适用，评审和验收按原流程进行。但如果项目在流程里设置了 PR 交付物，没有合并的 PR 就无法满足，详见“交付物”页签。" fullMode={false} title="未关联 PR" type="info" />}
    {hasActiveCodeLinks ? data.blockers.length ? <Banner bordered description={<ul className="code-review__blockers">{data.blockers.map(blocker => <li key={blocker}>{codeReviewBlockerText(blocker)}</li>)}</ul>} fullMode={false} title="代码这一关还差" type="danger" /> : <Banner bordered description={data.acceptanceRecorded ? "技术评审和业务验收都已记录，可在下方查看当时的代码。" : "代码这一关已经通过；业务验收仍需验收人点“验收完成”。"} fullMode={false} title="代码检查通过" type="success" /> : null}
    <section aria-label="关联的 PR/MR" className="code-review__links">
      {data.links.length ? data.links.map(link => <LinkEvidence canManage={data.canManage && !disabled} key={link.id} link={link} onRemove={openRemove} />) : <div className="code-review__empty"><IconLink /><p>尚未关联 PR/MR。项目负责人关联后，这里会显示它的合并、检查和评审情况，技术评审也随之适用。PR 交付物是否满足见“交付物”页签。</p></div>}
    </section>
    {data.commits.length || data.restrictedCommits ? <section aria-labelledby="code-review-commits-heading" className="code-review__commits">
      <header><h3 id="code-review-commits-heading">提到此工作项的提交</h3><p>推送到仓库、提交信息中写有工作项编号的提交，仅作参考，不影响代码这一关。PR 的合并提交不重复列出。</p></header>
      {data.commits.length ? <ul className="code-review-evidence__list">{data.commits.map(commit => <li key={commit.id}><div><code>{commit.sha.slice(0, 8)}</code><strong>{commit.summary}</strong></div><span>{commit.repository} · {commit.branch}{commit.author ? ` · ${commit.author}` : ""}{commit.committedAt ? ` · ${formatDateTime(commit.committedAt)}` : ""}</span>{commit.url ? <a href={commit.url} rel="noreferrer" target="_blank">打开平台提交</a> : null}</li>)}</ul> : null}
      {data.restrictedCommits ? <p className="code-review-evidence__empty">另有 {data.restrictedCommits} 个提交来自你没有读取资格的仓库，内容不显示。</p> : null}
    </section> : null}
    <section aria-labelledby="code-review-decision-heading" className="code-review__decisions">
      <header><div><h3 id="code-review-decision-heading">技术评审记录</h3><p>代码平台上的评审仅供参考。评审人在这里记录的结论针对当时的代码；之后有新提交、检查结果或连接配置变化时，旧结论会显示为“已过期”。</p></div><Tag color={!hasActiveCodeLinks || hasRestrictedEvidence ? "grey" : currentTechnicalDecision?.kind === "approved" ? "green" : currentTechnicalDecision ? "red" : "orange"} size="small" type="light">{hasRestrictedEvidence ? "无权查看" : !hasActiveCodeLinks ? "未关联 PR" : currentTechnicalDecision ? currentTechnicalDecision.kind === "approved" ? "已通过" : "要求修改" : "还没有结论"}</Tag></header>
      {data.decisions.length ? <ol className="code-review__decision-history">{data.decisions.map(decision => <li key={decision.id}><div><Tag color={decision.kind === "approved" ? "green" : decision.kind === "changes_requested" ? "red" : "blue"} size="small" type="light">{decision.kind === "approved" ? "技术评审通过" : decision.kind === "changes_requested" ? "要求修改" : "业务验收"}</Tag><Tag color={decision.current ? "green" : "orange"} size="small" type="light">{decision.current ? "当前" : "已过期"}</Tag><strong>{decision.actor.name}</strong><span>{formatDateTime(decision.createdAt)}</span><Button data-testid={`code-review-decision-evidence-${decision.id}`} onClick={() => setDecisionEvidence(decision)} size="small" theme="borderless">查看当时的代码</Button></div><p>{decision.reason}</p></li>)}</ol> : <p className="code-review-evidence__empty">{hasRestrictedEvidence ? "你无权查看完整的评审和验收记录。" : hasActiveCodeLinks ? "还没有技术评审或业务验收记录。" : "还没有关联 PR，技术评审不适用；业务验收完成后会记在这里。"}</p>}
      {hasActiveCodeLinks && data.canReview && !disabled ? <Form<DecisionValues> autoScrollToError className="code-review__decision-form" initValues={{ acknowledgedLimitations: false, decision: "approved", reason: "" }} key={`${data.issueVersion}:${data.contentHash ?? "none"}`} onSubmit={submitDecision} onSubmitFail={focusFirstInvalidField}>
        <Form.Select field="decision" label="技术评审结论" optionList={[{ label: "通过", value: "approved" }, { label: "要求修改", value: "changes_requested" }]} rules={[{ required: true }]} />
        <Form.TextArea field="reason" label="理由" maxLength={6000} placeholder="说明看了哪些改动、检查结果如何，以及结论。" rows={4} rules={[{ message: "请填写理由。", required: true }]} />
        <Form.Checkbox field="acknowledgedLimitations" noLabel>我已了解上面列出的没有读全的地方，此结论只针对当前显示的代码。</Form.Checkbox>
        {decisionError ? <Banner bordered description={decisionError} fullMode={false} title="结论未记录" type="danger" /> : null}
        <Button data-testid="code-review-decide" disabled={!data.contentHash || decide.isPending} htmlType="submit" icon={<IconTickCircle />} loading={decide.isPending}>记录结论</Button>
      </Form> : null}
    </section>
    <HistoricalDecisionEvidenceDialog decision={decisionEvidence} issueId={issueId} onClose={() => setDecisionEvidence(null)} />
    <Modal bodyStyle={modalBodyStyle} centered closable={!unlink.isPending} footer={null} maskClosable={!unlink.isPending} onCancel={() => { if (!unlink.isPending) setRemoveLink(null); }} title={`移除 PR/MR #${removeLink?.number ?? ""} 关联`} visible={removeLink !== null} width={modalWidth}>
      <div className="code-review-dialog"><p>移除后，这个 PR 不再计入代码这一关；关联记录和移除原因会保留。</p><Form<RemoveValues> autoScrollToError className="code-review-dialog__form" initValues={{ reason: "" }} key={`${removeLink?.id ?? "none"}:${removeFormEpoch}`} onSubmit={submitRemoval} onSubmitFail={focusFirstInvalidField}><Form.TextArea field="reason" label="移除原因" maxLength={2000} rows={4} rules={[{ message: "请说明移除原因。", required: true }]} />{removeError ? <Banner bordered description={removeError} fullMode={false} title="关联未移除" type="danger" /> : null}<div className="code-review-dialog__actions"><Button disabled={unlink.isPending} onClick={() => setRemoveLink(null)} theme="borderless">取消</Button><Button data-testid="code-review-remove-confirm" disabled={disabled} htmlType="submit" loading={unlink.isPending} type="danger">确认移除关联</Button></div></Form></div>
    </Modal>
  </section>;
}
