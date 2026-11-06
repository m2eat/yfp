import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Form, Modal, Tag, Toast } from "@douyinfe/semi-ui";
import type { PurgePlanInput, PurgePlanView, RetentionOverview, RetentionPolicyCommand, RetentionReviewView } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { focusFirstInvalidField } from "@/lib/form";
import { formatDateTime } from "@/lib/format";
import { retentionApi } from "@/lib/retention-api";
import "./governance-panels.css";

const owners = [{ value: "work", label: "项目协作（Work）" }, { value: "reports", label: "工作报告（Reports）" }];
const ownerLabels = { work: "项目协作", reports: "工作报告" } as const;
const operations = {
  seal_history: "封存历史读取",
  retire_owner: "退役租户业务能力",
  cancel_inexecutable: "取消不可执行的旧批准",
  retire_external: "核验外部保留责任",
} as const;
const roles = { manager: "保留治理管理员", approver: "独立批准人", executor: "清理执行人" } as const;
const statuses: Record<string, string> = {
  pending: "待批准",
  planned: "计划已记录",
  approved: "已批准",
  executing: "执行中",
  executed: "已执行",
  blocked: "被阻断",
  failed: "失败，需处理",
  cancelled: "已取消",
};
const required = [{ required: true, message: "此项必须填写。" }];

type PolicyValues = {
  owner: "work" | "reports";
  operation: keyof typeof operations;
  reason: string;
  proposalIds?: string;
  previewIds?: string;
};
type PurgeValues = {
  owner: "work" | "reports";
  objectIds: string;
  retentionBasis: string;
  legalHoldAbsent?: boolean;
  backupRecoveryAcknowledged?: boolean;
  irreversibleAcknowledged?: boolean;
};
type GrantValues = { personId: string; role: keyof typeof roles };

function splitIds(value = "") {
  return value.trim().split(/[\s,，]+/).filter(Boolean);
}

function Blockers({ blockers }: { blockers: RetentionReviewView["blockers"] }) {
  if (!blockers.length) return null;
  return <section className="governance-panel__blockers" role="status">
    <strong>存在阻断项</strong>
    <ul>{blockers.map((item, index) => <li key={`${item.code}:${index}`}>
      {item.code} · {item.count} 项
      {item.references.length ? <details><summary>查看受影响记录</summary><span className="break-all">{item.references.join("、")}</span></details> : null}
    </li>)}</ul>
    <p className="governance-panel__notice">先处理对应责任，再重新提出或继续当前操作；旧批准不会被自动改写。</p>
  </section>;
}

function ReviewCard({ review, overview, busy, command }: {
  review: RetentionReviewView;
  overview: RetentionOverview;
  busy: boolean;
  command: (input: RetentionPolicyCommand) => void;
}) {
  return <article className="governance-panel__record">
    <header className="governance-panel__record-header">
      <div><h3>{ownerLabels[review.owner]} · {operations[review.operation]}</h3><p className="governance-panel__record-copy">提出于 {formatDateTime(review.createdAt)}</p></div>
      <Tag color={review.status === "executed" ? "green" : review.status === "blocked" ? "red" : "orange"}>{statuses[review.status]}</Tag>
    </header>
    <p className="whitespace-pre-wrap">{review.reason}</p>
    {review.objectReferences.length ? <p>已冻结 {review.objectReferences.length} 条对象引用；执行时只处理冻结范围。</p> : null}
    {review.status === "pending" ? <p>独立批准：{review.requesterId === overview.actorId ? "提出人不能批准自己的审阅。" : "需要由另一位合格人员批准。"}</p> : null}
    {review.status === "approved" ? <p>已满足独立批准，执行时仍会再次检查资格、版本和外部责任。</p> : null}
    {review.failureCode ? <Banner fullMode={false} title="审阅当前被阻断" description={`${review.failureCode}。请处理当前责任后重新提出审阅；旧批准不会自动生效。`} type="danger" /> : null}
    <Blockers blockers={review.blockers} />
    <div className="governance-panel__record-actions">
      {overview.canApprove && review.status === "pending" ? <Button disabled={busy || review.requesterId === overview.actorId} onClick={() => command({ kind: "approve_review", reviewId: review.id, reviewHash: review.requestHash, expectedVersion: review.rowVersion })}>独立批准审阅</Button> : null}
      {overview.canExecute && review.status === "approved" ? <Button disabled={busy} theme="solid" onClick={() => Modal.confirm({ title: `执行${operations[review.operation]}？`, content: "仅执行此审阅单冻结的范围。服务器会再次检查资格、版本和外部责任；不会删除未单独批准的数据。", okText: "执行已批准操作", cancelText: "返回核对", onOk: () => command({ kind: "execute_review", reviewId: review.id, reviewHash: review.requestHash, expectedVersion: review.rowVersion }) })}>执行审阅决定</Button> : null}
    </div>
    <details className="governance-panel__technical">
      <summary>查看审阅技术记录</summary>
      <pre>{JSON.stringify({
        reviewId: review.id,
        owner: review.owner,
        operation: review.operation,
        status: review.status,
        requestHash: review.requestHash,
        requesterId: review.requesterId,
        approverId: review.approverId,
        rowVersion: review.rowVersion,
        objectReferences: review.objectReferences,
        blockers: review.blockers,
        createdAt: review.createdAt,
        approvedAt: review.approvedAt,
        executedAt: review.executedAt,
        failureCode: review.failureCode,
      }, null, 2)}</pre>
    </details>
  </article>;
}

function PurgeCard({ plan, overview, busy, approve, execute }: {
  plan: PurgePlanView;
  overview: RetentionOverview;
  busy: boolean;
  approve: () => void;
  execute: () => void;
}) {
  const objectLabel = plan.objectType === "issue" ? "工作项" : "报告";
  return <article className="governance-panel__record">
    <header className="governance-panel__record-header">
      <div><h3>{ownerLabels[plan.owner]} · 清理 {plan.objectIds.length} 个{objectLabel}</h3><p className="governance-panel__record-copy">计划提出于 {formatDateTime(plan.createdAt)}</p></div>
      <Tag color={plan.status === "executed" ? "green" : plan.status === "failed" || plan.status === "blocked" ? "red" : "orange"}>{statuses[plan.status]}</Tag>
    </header>
    <p className="whitespace-pre-wrap">清理依据：{plan.disclosures.retentionBasis}</p>
    <p>提出人已声明无未到期保留义务，并确认备份恢复条件和不可逆删除。</p>
    {plan.status === "planned" ? <p>独立批准：{plan.requesterId === overview.actorId ? "提出人不能批准自己的清理计划。" : "需要由另一位合格人员批准。"} 未经批准不会执行。</p> : null}
    {plan.status === "approved" ? <p>已满足独立批准。执行将永久删除已批准范围及列出的从属记录，不能自动回滚。</p> : null}
    {plan.receiptId ? <p>已记录实际删除回执，执行时间为 {formatDateTime(plan.executedAt)}。</p> : null}
    {plan.failureCode ? <Banner fullMode={false} title="清理尚未完成" description={`${plan.failureCode}。没有自动回滚。请核对计划范围、执行回执和当前阻断项后再处理。`} type="danger" /> : null}
    <Blockers blockers={plan.blockers} />
    <div className="governance-panel__record-actions">
      {overview.canApprove && plan.status === "planned" ? <Button disabled={busy || plan.requesterId === overview.actorId || plan.blockers.length > 0} onClick={approve}>独立批准清理</Button> : null}
      {overview.canExecute && ["approved", "failed"].includes(plan.status) ? <Button disabled={busy} type="danger" theme="solid" onClick={() => Modal.confirm({ title: "执行不可逆数据清理？", content: `仅删除已批准的 ${plan.objectIds.length} 个${objectLabel}及列出的从属记录。请先核对租户、对象、保留依据、备份恢复条件与计划摘要；共享表、审计和其他租户不会被删除。`, okText: "执行已批准清理", cancelText: "返回核对", onOk: execute })}>执行已批准清理</Button> : null}
    </div>
    <details className="governance-panel__technical">
      <summary>查看清理技术记录</summary>
      <pre>{JSON.stringify({
        planId: plan.id,
        owner: plan.owner,
        objectType: plan.objectType,
        objectIds: plan.objectIds,
        status: plan.status,
        planHash: plan.planHash,
        requesterId: plan.requesterId,
        approverId: plan.approverId,
        executorId: plan.executorId,
        policyVersion: plan.policyVersion,
        graphVersion: plan.graphVersion,
        authorizationVersion: plan.authorizationVersion,
        rowVersion: plan.rowVersion,
        rowCounts: plan.rowCounts,
        objectVersions: plan.objectVersions,
        blockers: plan.blockers,
        receiptId: plan.receiptId,
        createdAt: plan.createdAt,
        approvedAt: plan.approvedAt,
        executedAt: plan.executedAt,
        failureCode: plan.failureCode,
      }, null, 2)}</pre>
    </details>
  </article>;
}

export function ModuleRetentionPanel() {
  const { session, refreshSession } = useWorkspace();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const queryKey = ["module-retention", session.tenant.id, session.person.id] as const;
  const overview = useQuery({ queryKey, queryFn: retentionApi.overview });
  const action = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onMutate: () => setError(null),
    onSuccess: () => Toast.success("操作结果已记录，请核对最新状态与阻断项。"),
    onError: (failure) => setError(failure instanceof Error ? failure.message : "治理操作未完成。"),
    onSettled: async () => {
      await Promise.all([queryClient.invalidateQueries({ queryKey }), queryClient.invalidateQueries({ queryKey: ["module-control"] })]);
      window.dispatchEvent(new Event("yfp:modules-changed"));
      await refreshSession();
    },
  });
  if (overview.isPending) return <LoadingPanel rows={4} />;
  if (overview.isError) return <ErrorPanel error={overview.error} title="无法访问保留与清理治理" onRetry={() => { void overview.refetch(); }} />;

  const data = overview.data;
  const activeReviews = data.reviews.filter((review) => review.status !== "executed" && review.status !== "cancelled");
  const historicalReviews = data.reviews.filter((review) => review.status === "executed" || review.status === "cancelled");
  const activePurgePlans = data.purgePlans.filter((plan) => plan.status !== "executed" && plan.status !== "cancelled");
  const historicalPurgePlans = data.purgePlans.filter((plan) => plan.status === "executed" || plan.status === "cancelled");
  const policyVersion = (owner: "work" | "reports") => data.policies.find((policy) => policy.owner === owner)?.policyVersion ?? 1;
  const command = (input: RetentionPolicyCommand) => action.mutate(() => retentionApi.policy(session.csrfToken, input));

  function propose(values: PolicyValues) {
    command({
      kind: "request_review",
      requestId: crypto.randomUUID(),
      owner: values.owner,
      operation: values.operation,
      expectedPolicyVersion: policyVersion(values.owner),
      reason: values.reason,
      ...(values.operation === "cancel_inexecutable" ? { cancellation: { proposalIds: splitIds(values.proposalIds), previewIds: splitIds(values.previewIds) } } : {}),
    });
  }

  function plan(values: PurgeValues) {
    if (!values.legalHoldAbsent || !values.backupRecoveryAcknowledged || !values.irreversibleAcknowledged) {
      setError("必须逐项确认保留义务、备份恢复条件与不可逆删除。没有执行清理。");
      return;
    }
    const input: PurgePlanInput = {
      requestId: crypto.randomUUID(),
      scope: values.owner === "work"
        ? { owner: "work", type: "issue", objectIds: splitIds(values.objectIds) }
        : { owner: "reports", type: "report", objectIds: splitIds(values.objectIds) },
      expectedPolicyVersion: policyVersion(values.owner),
      retentionBasis: values.retentionBasis,
      legalHoldAbsent: true,
      backupRecoveryAcknowledged: true,
      irreversibleAcknowledged: true,
    };
    action.mutate(() => retentionApi.plan(session.csrfToken, input));
  }

  return <section aria-label="历史保留与独立数据清理" className="governance-panel">
    <Banner fullMode={false} type="warning" title="清理必须独立批准，且不可自动回滚" description="封存停止历史读取但不删数据；退役保留墓碑；实际清理必须指定对象、独立批准并再次核验。不会删除共享表或重置原凭据。" />
    <div className="governance-panel__status">
      <div className="governance-panel__status-copy"><p>{session.tenant.name} · 当前权限只影响可见操作，不授予业务正文读取权。</p></div>
      <div className="flex flex-wrap gap-2"><Tag>提出：{data.canManage ? "有权限" : "未授权"}</Tag><Tag>批准：{data.canApprove ? "有权限" : "未授权"}</Tag><Tag>执行：{data.canExecute ? "有权限" : "未授权"}</Tag><Button onClick={() => { void overview.refetch(); }}>刷新状态</Button></div>
    </div>
    {error ? <Banner type="danger" fullMode={false} title="操作未完成" description={error} /> : null}
    <section className="governance-panel__section" aria-label="当前历史责任">
      <header className="governance-panel__section-heading"><div><h2>当前历史责任</h2><p>封存、退役和恢复历史读取分别受当前策略与资格检查约束。</p></div></header>
      <div className="governance-panel__policy-grid">{data.policies.map((policy) => <article className="governance-panel__record" key={policy.owner}>
        <header className="governance-panel__record-header">
          <div><h3>{ownerLabels[policy.owner]}历史</h3><p className="governance-panel__record-copy">{policy.disposition === "sealed" ? "已封存：历史读取已停止，数据仍保留。" : "历史读取仍按原 owner 的资格检查执行。"}</p></div>
          <Tag color={policy.disposition === "sealed" ? "orange" : "green"}>{policy.disposition === "sealed" ? "已封存" : "保留读取"}</Tag>
        </header>
        {data.tombstones.some((tombstone) => tombstone.owner === policy.owner) ? <p>该业务能力已退役；外部保留责任必须按已记录结论处理。</p> : null}
        {data.canManage && policy.disposition === "sealed" && !data.tombstones.some((tombstone) => tombstone.owner === policy.owner) ? <details className="governance-panel__action"><summary>恢复原 owner 历史读取</summary>
          <Form<{ reason: string }> onSubmit={(values) => Modal.confirm({ title: "恢复历史读取？", content: "恢复后仍执行原 owner 的资格检查，不恢复普通执行、不重新启用模块，也不撤销已完成的数据清理。", okText: "恢复历史读取", cancelText: "返回核对", onOk: () => command({ kind: "reopen_history", owner: policy.owner, expectedPolicyVersion: policy.policyVersion, reason: values.reason }) })} onSubmitFail={focusFirstInvalidField}>
            <Form.TextArea field="reason" label="恢复依据" rules={required} maxLength={2000} />
            <Button htmlType="submit" disabled={action.isPending}>核对并恢复读取</Button>
          </Form>
        </details> : null}
        <details className="governance-panel__technical"><summary>查看策略技术记录</summary><pre>{JSON.stringify({
          owner: policy.owner,
          disposition: policy.disposition,
          policyVersion: policy.policyVersion,
          sealedAt: policy.sealedAt,
          lastReviewId: policy.lastReviewId,
          updatedAt: policy.updatedAt,
          tombstone: data.tombstones.find((tombstone) => tombstone.owner === policy.owner) ?? null,
        }, null, 2)}</pre></details>
      </article>)}</div>
    </section>
    {data.canGrant ? <details className="governance-panel__action"><summary>管理独立治理权限</summary><p className="governance-panel__notice">只能授予另一位在职人员；组织管理员自身不自动获得提出、批准或执行权限。</p>
      <Form<GrantValues> onSubmit={(values) => command({ kind: "grant", personId: values.personId.trim(), role: values.role, enabled: true, expectedVersion: data.grants.find((grant) => grant.personId === values.personId.trim() && grant.role === values.role)?.rowVersion ?? null })} onSubmitFail={focusFirstInvalidField} initValues={{ role: "manager", personId: "" }}>
        <Form.Input field="personId" label="目标人员 ID" rules={required} extraText="从人员目录核对目标人员；不能填写其他租户人员。" />
        <Form.Select field="role" label="治理角色" optionList={Object.entries(roles).map(([value, label]) => ({ value, label }))} rules={required} />
        <Button htmlType="submit" disabled={action.isPending} theme="solid">授予治理角色</Button>
      </Form>
      <div className="governance-panel__grant-list">{data.grants.map((grant) => <div className="governance-panel__grant" key={`${grant.personId}:${grant.role}`}><code>{grant.personId}</code><span>{roles[grant.role]}</span><Tag>{grant.active ? "有效" : "无效"}</Tag><Button disabled={action.isPending || grant.personId === data.actorId} onClick={() => command({ kind: "grant", personId: grant.personId, role: grant.role, enabled: false, expectedVersion: grant.rowVersion })}>撤销角色</Button></div>)}</div>
    </details> : null}
    {data.canManage ? <details className="governance-panel__action"><summary>提出历史与退役审阅</summary>
      <Form<PolicyValues> initValues={{ owner: "work", operation: "seal_history", reason: "" }} onSubmit={propose} onSubmitFail={focusFirstInvalidField}>
        <Form.Select field="owner" label="业务范围" optionList={owners} rules={required} />
        <Form.Select field="operation" label="审阅操作" optionList={Object.entries(operations).map(([value, label]) => ({ value, label }))} rules={required} />
        <Form.TextArea field="reason" label="审阅依据" rules={required} maxLength={2000} />
        <Form.TextArea field="proposalIds" label="待取消提案 ID" extraText="仅取消旧批准时使用；按空格或换行分隔，最多 100 个。" />
        <Form.TextArea field="previewIds" label="待取消预览 ID" extraText="仅取消旧批准时使用；不接受已应用提案或已确认预览。" />
        <Button htmlType="submit" disabled={action.isPending} theme="solid">提交独立审阅</Button>
      </Form>
    </details> : null}
    <section className="governance-panel__section" aria-label="当前历史与退役审阅">
      <header className="governance-panel__section-heading"><div><h2>当前历史与退役审阅</h2><p>优先显示仍需处理的审阅；已结束记录保留在下方折叠区。</p></div></header>
      <div className="governance-panel__record-list">{activeReviews.length ? activeReviews.map((review) => <ReviewCard key={review.id} review={review} overview={data} busy={action.isPending} command={command} />) : <p className="governance-panel__empty">没有待处理的历史或退役审阅。</p>}</div>
      {historicalReviews.length ? <details className="governance-panel__history"><summary>查看已完成或已取消的审阅（{historicalReviews.length}）</summary><div className="governance-panel__record-list">{historicalReviews.map((review) => <ReviewCard key={review.id} review={review} overview={data} busy={action.isPending} command={command} />)}</div></details> : null}
    </section>
    {data.canManage ? <details className="governance-panel__action"><summary>提出精确数据清理计划</summary><p className="governance-panel__notice">最多 100 个 Work 工作项或 Reports 报告。附件、引用或未结责任会阻断；不接受表名、SQL 或整租户删除。</p>
      <Form<PurgeValues> initValues={{ owner: "reports", objectIds: "", retentionBasis: "" }} onSubmit={plan} onSubmitFail={focusFirstInvalidField}>
        <Form.Select field="owner" label="清理业务范围" optionList={owners} rules={required} />
        <Form.TextArea field="objectIds" label="精确对象 ID" rules={required} extraText="每行一个对象 ID；对象必须属于当前租户。" />
        <Form.TextArea field="retentionBasis" label="保留期限与清理依据" rules={required} maxLength={2000} />
        <Form.Checkbox field="legalHoldAbsent" noLabel>已核实不存在法律保留或其他未到期保留义务</Form.Checkbox>
        <Form.Checkbox field="backupRecoveryAcknowledged" noLabel>已核对备份与恢复条件</Form.Checkbox>
        <Form.Checkbox field="irreversibleAcknowledged" noLabel>理解这是不可逆删除，不提供自动回滚</Form.Checkbox>
        <Button htmlType="submit" disabled={action.isPending} theme="solid">生成待批准清理计划</Button>
      </Form>
    </details> : null}
    <section className="governance-panel__section" aria-label="当前数据清理计划">
      <header className="governance-panel__section-heading"><div><h2>当前数据清理计划</h2><p>优先显示尚未结束的计划；不可逆影响和独立批准要求始终明确说明。</p></div></header>
      <div className="governance-panel__record-list">{activePurgePlans.length ? activePurgePlans.map((plan) => <PurgeCard key={plan.id} plan={plan} overview={data} busy={action.isPending}
        approve={() => action.mutate(() => retentionApi.approve(session.csrfToken, { planId: plan.id, planHash: plan.planHash, expectedVersion: plan.rowVersion }))}
        execute={() => action.mutate(() => retentionApi.execute(session.csrfToken, { planId: plan.id, planHash: plan.planHash, expectedVersion: plan.rowVersion }))}
      />) : <p className="governance-panel__empty">没有待处理的数据清理计划。停用和退役不会隐式创建清理任务。</p>}</div>
      {historicalPurgePlans.length ? <details className="governance-panel__history"><summary>查看已完成或已取消的清理计划（{historicalPurgePlans.length}）</summary><div className="governance-panel__record-list">{historicalPurgePlans.map((plan) => <PurgeCard key={plan.id} plan={plan} overview={data} busy={action.isPending}
        approve={() => action.mutate(() => retentionApi.approve(session.csrfToken, { planId: plan.id, planHash: plan.planHash, expectedVersion: plan.rowVersion }))}
        execute={() => action.mutate(() => retentionApi.execute(session.csrfToken, { planId: plan.id, planHash: plan.planHash, expectedVersion: plan.rowVersion }))}
      />)}</div></details> : null}
    </section>
  </section>;
}
