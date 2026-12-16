import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Tag, Toast } from "@douyinfe/semi-ui";
import type {
  ExternalOperationControlView,
  ExternalOperationView,
  ModuleJobControlView,
} from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { formatDateTime } from "@/lib/format";
import { isApiClientError } from "@/lib/api";
import { moduleControlApi } from "@/lib/module-api";
import "@/components/module-control.css";

const pageSize = 10;
const serverRowLimit = 50;
type ModuleJob = ModuleJobControlView["jobs"][number];
type ExternalCredentialBinding = ExternalOperationControlView["credentialBindings"][number];
const jobStateLabels: Record<ModuleJob["status"], string> = {
  queued: "排队中",
  running: "执行中",
  retry_wait: "重试等待",
  completed: "已完成",
  failed: "已失败",
  cancelled: "已取消",
  quarantined: "已隔离",
};

const jobStateColors: Record<ModuleJob["status"], "blue" | "green" | "grey" | "orange" | "red"> = {
  queued: "blue",
  running: "blue",
  retry_wait: "orange",
  completed: "green",
  failed: "red",
  cancelled: "grey",
  quarantined: "red",
};

const externalOperationStatusLabels: Record<ExternalOperationView["status"], string> = {
  unknown_external: "外部结果未知",
  accepted: "提供方已接受",
  rejected: "提供方已拒绝",
};

const externalOperationStatusColors: Record<ExternalOperationView["status"], "green" | "grey" | "orange" | "red"> = {
  unknown_external: "orange",
  accepted: "green",
  rejected: "red",
};

const externalOperationActionLabels: Record<ExternalOperationView["action"], string> = {
  "feishu.message.create": "飞书消息创建",
  "feishu.message.update": "飞书卡片更新",
  "feishu.image.create": "飞书图片上传",
  "feishu.file.create": "飞书文件上传",
};

const externalOperationSourceLabels: Record<ExternalOperationView["sourceKind"], string> = {
  notification_delivery: "通知投递",
  feishu_self_message: "飞书自测消息",
  feishu_bot_reply: "飞书机器人回复",
  feishu_daily_digest: "晨间摘要",
};

function ids(values: readonly string[], fallback = "无") {
  return values.length > 0 ? values.join("、") : fallback;
}

function Fingerprint({ value }: { value: string | null }) {
  return value ? <code className="module-control-panel__fingerprint">{value}</code> : <span>尚未登记</span>;
}

function ClientPager({ currentPage, itemCount, label, onPageChange }: {
  currentPage: number;
  itemCount: number;
  label: string;
  onPageChange: (page: number) => void;
}) {
  const pageCount = Math.max(1, Math.ceil(itemCount / pageSize));
  const page = Math.min(currentPage, pageCount);
  return <footer className="module-control-panel__pager">
    <span>已载入 {itemCount} 条{label}；服务端最多返回 {serverRowLimit} 条，并不表示全部历史。第 {page} / {pageCount} 页。</span>
    {itemCount > pageSize ? <div>
      <Button disabled={page <= 1} onClick={() => onPageChange(page - 1)} size="small" theme="outline">上一页</Button>
      <Button disabled={page >= pageCount} onClick={() => onPageChange(page + 1)} size="small" theme="outline">下一页</Button>
    </div> : null}
  </footer>;
}

function pagedRows<T>(rows: readonly T[], page: number) {
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(page, pages);
  return rows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
}

function JobCard({ job }: { job: ModuleJob }) {
  const terminal = !["queued", "running", "retry_wait"].includes(job.status);
  const status = job.status === "quarantined" && job.reason === "JOB_CONTRACT_UNSUPPORTED"
    ? "已隔离：作业合约不受当前 Worker 支持"
    : job.status === "quarantined" && job.reason === "JOB_DEPLOYMENT_UNSUPPORTED"
      ? "已隔离：当前部署不能解释此作业"
      : jobStateLabels[job.status];
  return <article className="module-control-panel__record">
    <header className="module-control-panel__record-heading">
      <div><h4>{job.owner} / {job.action}</h4><p>{formatDateTime(job.createdAt)}</p></div>
      <div className="module-control-panel__tags">
        <Tag color={jobStateColors[job.status]} size="small" type="light">{status}</Tag>
        {job.awaitingWorker ? <Tag color="orange" size="small" type="light">等待兼容 Worker</Tag> : null}
        {terminal && job.finalizationPending ? <Tag color="orange" size="small" type="light">收尾待记录</Tag> : null}
      </div>
    </header>
    <details className="module-control-panel__details">
      <summary>作业技术详情</summary>
      <dl>
        <div><dt>作业 ID</dt><dd><code>{job.id}</code></dd></div>
        <div><dt>作业键</dt><dd><code>{job.key}</code></dd></div>
        <div><dt>来源模块</dt><dd>{job.sourceOwner}</dd></div>
        <div><dt>合约</dt><dd>v{job.contractVersion} · 模块 {job.moduleVersion}</dd></div>
        <div><dt>持久路由队列</dt><dd><code>{job.queueName}</code></dd></div>
        <div><dt>部署清单</dt><dd><Fingerprint value={job.deploymentHash} /></dd></div>
        <div><dt>认领与失败</dt><dd>尝试 {job.attempt} · 失败 {job.failureCount} · 栅栏 {job.fence}</dd></div>
        <div><dt>可执行时间</dt><dd>{formatDateTime(job.availableAt)}</dd></div>
        <div><dt>当前租约</dt><dd>{job.leaseUntil ? formatDateTime(job.leaseUntil) : "无活动租约"}</dd></div>
        <div><dt>终态时间</dt><dd>{job.completedAt ? formatDateTime(job.completedAt) : "尚未进入终态"}</dd></div>
        <div><dt>终态原因</dt><dd>{job.reason ? <code>{job.reason}</code> : "无"}</dd></div>
      </dl>
    </details>
  </article>;
}

function QuarantineCard({ quarantine }: { quarantine: ModuleJobControlView["quarantines"][number] }) {
  return <article className="module-control-panel__record">
    <header className="module-control-panel__record-heading">
      <div><h4>隔离传输记录</h4><p>{formatDateTime(quarantine.createdAt)}</p></div>
      <Tag color="red" size="small" type="light">已隔离</Tag>
    </header>
    <details className="module-control-panel__details">
      <summary>隔离详情</summary>
      <dl>
        <div><dt>记录 ID</dt><dd><code>{quarantine.id}</code></dd></div>
        <div><dt>持久路由队列</dt><dd><code>{quarantine.queueName}</code></dd></div>
        <div><dt>隔离原因</dt><dd><code>{quarantine.reason}</code></dd></div>
      </dl>
    </details>
  </article>;
}

function JobDiagnostics({ data }: { data: ModuleJobControlView }) {
  const [jobsPage, setJobsPage] = useState(1);
  const [quarantinesPage, setQuarantinesPage] = useState(1);
  const readyWorkers = data.readiness.filter((readiness) => readiness.ready).length;
  const awaitingWorkers = data.jobs.filter((job) => job.awaitingWorker).length;
  const finalizationPending = data.jobs.filter((job) => job.finalizationPending).length;

  return <>
    <section className="module-control-panel__section" aria-labelledby="module-job-readiness-title">
      <div className="module-control-panel__section-heading">
        <div><h3 id="module-job-readiness-title">兼容 Worker 就绪情况</h3><p>只有已注册当前合约持久路由队列的 Worker 才被视为就绪；没有兼容 Worker 的作业会保留，不会被当作已执行。</p></div>
        <Tag color={data.readiness.length > 0 && readyWorkers === data.readiness.length ? "green" : "orange"} type="light">{readyWorkers}/{data.readiness.length} 个已就绪</Tag>
      </div>
      {data.readiness.length === 0 ? <div className="module-control-panel__empty"><strong>当前部署没有注册作业合约</strong><p>这里只显示当前部署的已注册作业合约。</p></div> : <details className="module-control-panel__readiness" open={data.readiness.length - readyWorkers > 0 && data.readiness.length - readyWorkers <= 6}>
        {/* Not-ready contracts first; a long list stays folded behind its count, so a down Worker is one line, not sixteen. */}
        <summary>{readyWorkers === data.readiness.length ? `全部 ${data.readiness.length} 个作业合约已就绪` : `${data.readiness.length - readyWorkers} 个作业合约没有兼容 Worker`}，查看明细</summary>
        <ul className="module-control-panel__readiness-list">
        {[...data.readiness].sort((a, b) => Number(a.ready) - Number(b.ready)).map((readiness) => <li key={readiness.queueName}>
          <span>{readiness.owner} / {readiness.key} · 合约 v{readiness.contractVersion}</span>
          <Tag color={readiness.ready ? "green" : "orange"} size="small" type="light">{readiness.ready ? "Worker 已就绪" : "没有兼容 Worker"}</Tag>
          <details><summary>队列与合约指纹</summary><code>{readiness.queueName}</code><Fingerprint value={readiness.contractHash} /></details>
        </li>)}
        </ul>
      </details>}
    </section>

    <section className="module-control-panel__section" aria-labelledby="module-jobs-title">
      <div className="module-control-panel__section-heading">
        <div><h3 id="module-jobs-title">租户持久作业</h3><p>仅显示已载入的作业元数据；不显示载荷、凭据、来源业务键或调用链。</p></div>
        <div className="module-control-panel__tags"><Tag color="blue" type="light">{data.jobs.length} 条已载入</Tag>{awaitingWorkers > 0 ? <Tag color="orange" type="light">{awaitingWorkers} 条等待 Worker</Tag> : null}{finalizationPending > 0 ? <Tag color="orange" type="light">{finalizationPending} 条收尾待记录</Tag> : null}</div>
      </div>
      {data.jobs.length === 0 ? <div className="module-control-panel__empty"><strong>尚无已载入的持久作业</strong><p>创建后的真实队列与执行状态会在此出现。</p></div> : <>
        <div className="module-control-panel__records">{pagedRows(data.jobs, jobsPage).map((job) => <JobCard job={job} key={job.id} />)}</div>
        <ClientPager currentPage={jobsPage} itemCount={data.jobs.length} label="作业" onPageChange={setJobsPage} />
      </>}
    </section>

    <section className="module-control-panel__section" aria-labelledby="module-quarantines-title">
      <div className="module-control-panel__section-heading">
        <div><h3 id="module-quarantines-title">作业隔离记录</h3><p>只显示能够证明属于当前租户的隔离元数据，不显示原始传输载荷。</p></div>
        <Tag color={data.quarantines.length > 0 ? "red" : "grey"} type="light">{data.quarantines.length} 条已载入</Tag>
      </div>
      {data.quarantines.length === 0 ? <div className="module-control-panel__empty"><strong>尚无已载入的隔离记录</strong><p>无法归属当前租户的传输异常不会出现在这里。</p></div> : <>
        <div className="module-control-panel__records">{pagedRows(data.quarantines, quarantinesPage).map((quarantine) => <QuarantineCard key={quarantine.id} quarantine={quarantine} />)}</div>
        <ClientPager currentPage={quarantinesPage} itemCount={data.quarantines.length} label="隔离记录" onPageChange={setQuarantinesPage} />
      </>}
    </section>
  </>;
}

function externalReconcileBlocker(operation: ExternalOperationView): string | null {
  if (!operation.handlerAvailable) return "原始处理器当前不可用，不能补记归属方状态或核对已知消息。";
  if (operation.projectionPending) return null;
  if (operation.action === "feishu.message.update") return "卡片更新没有可核对的结果查询；没更新成功只是卡片停在原样，不影响工作本身。";
  if (operation.action !== "feishu.message.create") return "媒体操作没有可用的已知消息只读查询；上传不会生成可核对的消息引用。";
  if (!operation.externalId) return "没有已知的提供方消息引用，不能核对，也绝不会因此重新发送。";
  if (!operation.credentialsAvailable) return "原始凭据命名空间当前不可用，不能核对已知消息。";
  return null;
}

function ExternalOperationCard({ operation, onReconcile, reconciling }: {
  operation: ExternalOperationView;
  onReconcile: (operationId: string) => void;
  reconciling: boolean;
}) {
  const reconciliationBlocker = externalReconcileBlocker(operation);
  const blockers = reconciliationBlocker ? [...operation.blockers, reconciliationBlocker] : operation.blockers;
  const verificationLabel = operation.verificationStatus === "verified"
    ? "已核对存储的消息引用"
    : operation.verificationStatus === "deleted"
      ? "提供方记录已删除"
      : operation.verificationStatus === "unavailable"
        ? "只读查询不可用"
        : "尚未进行只读核对";
  const verificationColor: "green" | "grey" | "orange" | "red" = operation.verificationStatus === "verified"
    ? "green" : operation.verificationStatus === "deleted" ? "red" : operation.verificationStatus === "unavailable" ? "orange" : "grey";
  const outcomeExplanation = operation.status === "accepted"
    ? "提供方已接受请求，不表示已投递、送达或阅读。"
    : operation.status === "rejected"
      ? "提供方已拒绝请求，不表示曾完成投递。"
      : "请求可能已到达提供方，但结果未知；不能据此重发或推断投递。";

  return <article className="module-control-panel__record">
    <header className="module-control-panel__record-heading">
      <div><h4>{externalOperationActionLabels[operation.action]}</h4><p>{externalOperationSourceLabels[operation.sourceKind]} · {formatDateTime(operation.authorizedAt)}</p></div>
      <div className="module-control-panel__tags">
        <Tag color={externalOperationStatusColors[operation.status]} size="small" type="light">{externalOperationStatusLabels[operation.status]}</Tag>
        <Tag color={operation.projectionPending ? "orange" : "green"} size="small" type="light">{operation.projectionPending ? "归属方状态待补记" : "归属方状态已记录"}</Tag>
        <Tag color={verificationColor} size="small" type="light">{verificationLabel}</Tag>
      </div>
    </header>
    <p className="module-control-panel__record-summary">{outcomeExplanation}</p>
    {blockers.length > 0 ? <div className="module-control-panel__external-warning"><strong>当前不能安全补记或核对</strong><ul>{blockers.map((blocker, index) => <li key={`${blocker}:${index}`}>{blocker}</li>)}</ul></div> : null}
    {reconciliationBlocker === null ? <div className="module-control-panel__actions">
      <Button disabled={reconciling} loading={reconciling} onClick={() => onReconcile(operation.id)} theme="borderless">{operation.projectionPending ? "补记已知归属方状态" : "核对已知消息"}</Button>
      <span className="module-control-panel__muted">只使用保存的外部结果或进行提供方只读查询；不会重发、取消或创建新消息。</span>
    </div> : null}
    <details className="module-control-panel__details">
      <summary>外部操作技术详情</summary>
      <dl>
        <div><dt>操作 ID</dt><dd><code>{operation.id}</code></dd></div>
        <div><dt>外部结果理由</dt><dd>{operation.reason ?? "未提供理由"}</dd></div>
        <div><dt>已知外部引用</dt><dd>{operation.externalId ? <code>{operation.externalId}</code> : "没有已知引用"}</dd></div>
        <div><dt>归属方记录</dt><dd>{operation.projectedAt ? formatDateTime(operation.projectedAt) : "尚未记录"}</dd></div>
        <div><dt>归属方记录异常</dt><dd>{operation.projectionError ?? "无"}</dd></div>
        <div><dt>原始处理器</dt><dd>{operation.handlerAvailable ? "当前部署可以解释" : "当前不可用；需要保留原始处理器"}</dd></div>
        <div><dt>凭据命名空间</dt><dd>{operation.credentialsAvailable ? "当前可用" : "当前不可用；不能假定其他命名空间"}</dd></div>
        <div><dt>请求指纹</dt><dd><Fingerprint value={operation.requestHash} /></dd></div>
        <div><dt>外部阅读证据</dt><dd>{operation.externalReadAt ? formatDateTime(operation.externalReadAt) : "尚无经过验证的阅读回执"}</dd></div>
        <div><dt>最近只读核对</dt><dd>{operation.lastVerifiedAt ? formatDateTime(operation.lastVerifiedAt) : "尚未核对"}</dd></div>
        <div><dt>核对说明</dt><dd>{operation.verificationReason ?? "无"}</dd></div>
        <div><dt>操作合约</dt><dd>v{operation.contractVersion} · {operation.moduleVersion}</dd></div>
        <div><dt>来源</dt><dd>{operation.sourceOwner}{operation.sourceJobId ? ` · 作业 ${operation.sourceJobId}` : ""}</dd></div>
        <div><dt>结算时间</dt><dd>{operation.settledAt ? formatDateTime(operation.settledAt) : "尚未记录确定结论"}</dd></div>
      </dl>
    </details>
  </article>;
}

function ExternalCredentialBindingCard({ binding }: { binding: ExternalCredentialBinding }) {
  return <article className="module-control-panel__record">
    <header className="module-control-panel__record-heading">
      <div><h4>原始凭据命名空间</h4><p>未解决操作：{binding.unresolvedCount} 条</p></div>
      <div className="module-control-panel__tags">
        <Tag color={binding.credentialsAvailable ? "green" : "orange"} size="small" type="light">{binding.credentialsAvailable ? "凭据可用" : "凭据不可用"}</Tag>
        <Tag color={binding.callbackVerificationAvailable ? "green" : "orange"} size="small" type="light">{binding.callbackVerificationAvailable ? "回执验证可用" : "回执验证不可用"}</Tag>
      </div>
    </header>
    <details className="module-control-panel__details">
      <summary>命名空间详情</summary>
      <dl>
        <div><dt>应用 / 租户键</dt><dd><code>{binding.appId} / {binding.tenantKey}</code></dd></div>
        <div><dt>可用处理器</dt><dd>{ids(binding.handlerIds, "没有当前可用处理器")}</dd></div>
      </dl>
    </details>
  </article>;
}

function ExternalDiagnostics({ data, externalOperationError, onReconcile, reconciling, reconcilingId }: {
  data: ExternalOperationControlView;
  externalOperationError: string | null;
  onReconcile: (id: string) => void;
  reconciling: boolean;
  reconcilingId: string | undefined;
}) {
  const [operationsPage, setOperationsPage] = useState(1);
  return <>
    <section className="module-control-panel__section" aria-labelledby="external-retention-title">
      <div className="module-control-panel__section-heading">
        <div><h3 id="external-retention-title">外部结果与保留责任</h3><p>外部平台的受理、拒绝或未知结果，与归属方业务状态分别记录。两者都不表示消息已经投递、送达或阅读。</p></div>
        <div className="module-control-panel__tags">
          <Tag color={data.retention.unknownOperationCount > 0 ? "orange" : "grey"} type="light">{data.retention.unknownOperationCount} 条结果未知</Tag>
          <Tag color={data.retention.pendingProjectionCount > 0 ? "orange" : "grey"} type="light">{data.retention.pendingProjectionCount} 条待补记</Tag>
        </div>
      </div>
      <dl className="module-control-panel__retention-summary">
        <div><dt>外部结果未知</dt><dd>{data.retention.unknownOperationCount} 条</dd></div>
        <div><dt>归属方状态待补记</dt><dd>{data.retention.pendingProjectionCount} 条</dd></div>
        <div><dt>未匹配阅读回执</dt><dd>{data.retention.unmatchedReceiptCount} 条</dd></div>
        <div><dt>保留媒体证据</dt><dd>{data.retention.retainedMediaCount} 条</dd></div>
        <div><dt>历史未知投递</dt><dd>{data.retention.legacyUnknownDeliveryCount} 条</dd></div>
        <div><dt>历史未知测试消息</dt><dd>{data.retention.legacyUnknownSelfMessageCount} 条</dd></div>
        <div><dt>保留卡片动作关联</dt><dd>{data.retention.retainedCallbackCount} 条</dd></div>
      </dl>
      {data.retention.blockingReasons.length > 0 ? <div className="module-control-panel__external-warning"><strong>保留限制</strong><ul>{data.retention.blockingReasons.map((reason) => <li key={reason}><code>{reason}</code></li>)}</ul></div> : null}
      {data.credentialBindings.length > 0 ? <details className="module-control-panel__details module-control-panel__credential-details"><summary>原始处理器与凭据命名空间</summary><p>只有原始应用、租户命名空间和当前可用处理器同时匹配，才可进行已知消息的只读核对。</p><div className="module-control-panel__records">{data.credentialBindings.map((binding) => <ExternalCredentialBindingCard key={`${binding.appId}:${binding.tenantKey}`} binding={binding} />)}</div></details> : null}
    </section>

    <section className="module-control-panel__section" aria-labelledby="external-operations-title">
      <div className="module-control-panel__section-heading">
        <div><h3 id="external-operations-title">外部操作证据</h3><p>显示已载入的外部操作元数据与只读核对结果；待补记不触发重发。上方保留计数覆盖全部相关记录。</p></div>
        <Tag color="blue" type="light">{data.operations.length} 条已载入</Tag>
      </div>
      {externalOperationError ? <Banner className="module-control-panel__banner" description={externalOperationError} fullMode={false} title="只读核对或归属方补记未完成" type="danger" /> : null}
      {data.operations.length === 0 ? <div className="module-control-panel__empty"><strong>尚无已载入的外部操作证据</strong><p>这里只保留当前租户已经授权的外部操作元数据和只读核对结果。</p></div> : <>
        <div className="module-control-panel__records">{pagedRows(data.operations, operationsPage).map((operation) => <ExternalOperationCard key={operation.id} operation={operation} onReconcile={onReconcile} reconciling={reconciling && reconcilingId === operation.id} />)}</div>
        <ClientPager currentPage={operationsPage} itemCount={data.operations.length} label="外部操作证据" onPageChange={setOperationsPage} />
      </>}
    </section>
  </>;
}

export function BackgroundOperationsPanel() {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [externalOperationError, setExternalOperationError] = useState<string | null>(null);
  const jobsQueryKey = useMemo(() => ["module-job-control", session.tenant.id, session.person.id] as const, [session.person.id, session.tenant.id]);
  const externalOperationsQueryKey = useMemo(() => ["external-operation-control", session.tenant.id, session.person.id] as const, [session.person.id, session.tenant.id]);
  const jobsQuery = useQuery({ queryKey: jobsQueryKey, queryFn: moduleControlApi.jobs });
  const externalOperationsQuery = useQuery({ queryKey: externalOperationsQueryKey, queryFn: moduleControlApi.externalOperations });

  const reconcileExternalOperation = useMutation({
    mutationFn: (operationId: string) => moduleControlApi.reconcileExternalOperation(session.csrfToken, operationId),
    onMutate: () => setExternalOperationError(null),
    onSuccess: (result) => {
      if (result.status === "verified") Toast.success("已记录对已知消息的只读核对；这不证明消息已经投递、送达或阅读。");
      else if (!result.operation.projectionPending && result.operation.projectedAt && result.reason === "missing_external_reference") Toast.success("已按保存的外部结果补记归属方状态；没有已知消息引用，因此未进行提供方查询。");
      else Toast.warning(`未执行新的发送：${result.reason}`);
    },
    onError: (error) => {
      const message = isApiClientError(error) ? error.message : error instanceof Error ? error.message : "只读核对或归属方补记请求未完成。";
      setExternalOperationError(`${message} 未执行新的发送；已重新读取外部操作记录。`);
    },
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: jobsQueryKey }),
        queryClient.invalidateQueries({ queryKey: externalOperationsQueryKey }),
      ]);
    },
  });

  return <section aria-labelledby="module-operations-title" className="module-control-panel">
    <header className="module-control-panel__header">
      <div><h2 id="module-operations-title">后台任务与外部结果</h2><p>作业和外部结果按各自的数据源加载；其中一项不可用不会遮蔽其他真实状态。</p></div>
    </header>
    {jobsQuery.isPending ? <section className="module-control-panel__section"><LoadingPanel rows={4} /></section> : jobsQuery.isError ? <section className="module-control-panel__section"><ErrorPanel error={jobsQuery.error} onRetry={() => { void jobsQuery.refetch(); }} title="无法加载持久作业记录" /></section> : <JobDiagnostics data={jobsQuery.data} />}
    {externalOperationsQuery.isPending ? <section className="module-control-panel__section"><LoadingPanel rows={4} /></section> : externalOperationsQuery.isError ? <section className="module-control-panel__section"><ErrorPanel error={externalOperationsQuery.error} onRetry={() => { void externalOperationsQuery.refetch(); }} title="无法加载外部操作证据" /></section> : <ExternalDiagnostics data={externalOperationsQuery.data} externalOperationError={externalOperationError} onReconcile={(operationId) => reconcileExternalOperation.mutate(operationId)} reconciling={reconcileExternalOperation.isPending} reconcilingId={reconcileExternalOperation.variables} />}
  </section>;
}
