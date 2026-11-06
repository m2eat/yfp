import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Modal, Tag, Toast } from "@douyinfe/semi-ui";
import type {
  ExternalOperationControlView,
  ExternalOperationView,
  ModuleBindingSnapshot,
  ModuleControlView,
  ModuleJobControlView,
  ModuleOperationView,
  TenantModuleState,
} from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { formatDateTime } from "@/lib/format";
import { isApiClientError } from "@/lib/api";
import { getModuleUiSummary } from "@/lib/ui-contributions";
import { moduleControlApi } from "@/lib/module-api";
import "@/components/module-control.css";

const pageSize = 10;
const serverRowLimit = 50;
const publicLifecycleModules = { work: true, reports: true } as const;
const applicationOrder: Record<string, number> = { work: 0, reports: 1, feishu: 2, models: 3 };

type ModuleRecord = ModuleControlView["modules"][number];
type ModuleJob = ModuleJobControlView["jobs"][number];
type ExternalCredentialBinding = ExternalOperationControlView["credentialBindings"][number];
type LifecycleRequest = {
  action: "enable" | "disable";
  expectedManifestHash: string;
  expectedVersion: number;
  module: ModuleRecord;
};

const stateLabels: Record<TenantModuleState, string> = {
  not_provisioned: "未登记",
  disabled: "已停用",
  enabling: "启用中",
  enabled: "已启用",
  draining: "停用中",
  maintenance: "维护中",
};

const stateColors: Record<TenantModuleState, "blue" | "green" | "grey" | "orange" | "red"> = {
  not_provisioned: "grey",
  disabled: "grey",
  enabling: "blue",
  enabled: "green",
  draining: "orange",
  maintenance: "orange",
};

const moduleDescriptions: Record<string, string> = {
  identity: "组织身份、成员目录与权限判断的基础能力。",
  models: "助手使用的模型与凭据配置边界。",
  notifications: "业务通知的记录、授权和受理衔接。",
  work: "项目、工作项与团队协作。",
  collaboration: "讨论、评论和附件协作。",
  feishu: "飞书组织能力、回调与已授权连接。",
  reports: "工作报告、提交与提醒流程。",
  agent: "助手会话与受控工具运行。",
  management: "项目管理检查与规则扫描。",
};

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
  "feishu.image.create": "飞书图片上传",
  "feishu.file.create": "飞书文件上传",
};

const externalOperationSourceLabels: Record<ExternalOperationView["sourceKind"], string> = {
  notification_delivery: "通知投递",
  feishu_self_message: "飞书自测消息",
};

function presetLabel(preset: ModuleControlView["preset"] | null) {
  if (preset === "standard") return "标准部署";
  if (preset === "core") return "核心部署";
  if (preset === "reports") return "报告部署";
  if (preset === "without-work") return "不含项目协作";
  if (preset === "without-business") return "不含业务模块";
  if (preset === "custom") return "自定义部署";
  return "尚未登记";
}

function ids(values: readonly string[], fallback = "无") {
  return values.length > 0 ? values.join("、") : fallback;
}

function bindingSummary(binding: ModuleBindingSnapshot | null) {
  if (!binding) return "无控制记录";
  const retired = binding.retiredAt ? `；退役保留于 ${formatDateTime(binding.retiredAt)}` : "";
  return `${stateLabels[binding.state]}；epoch ${binding.epoch}；配置 v${binding.configurationVersion}；记录 v${binding.rowVersion}${retired}`;
}

function Fingerprint({ value }: { value: string | null }) {
  return value ? <code className="module-control-panel__fingerprint">{value}</code> : <span>尚未登记</span>;
}

function ModuleStateTag({ binding }: { binding: ModuleBindingSnapshot | null }) {
  if (!binding) return <Tag color="grey" size="small" type="light">未登记</Tag>;
  if (binding.retiredAt) return <Tag color="red" size="small" type="light">已退役保留</Tag>;
  return <Tag color={stateColors[binding.state]} size="small" type="light">{stateLabels[binding.state]}</Tag>;
}

function uniqueBlockers(blockers: ModuleRecord["blockers"]) {
  const seen = new Set<string>();
  return blockers.filter((blocker) => {
    const key = `${blocker.code}:${blocker.moduleIds.join(":")}:${blocker.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function ReadableBlockers({ blockers }: { blockers: ModuleRecord["blockers"] }) {
  if (blockers.length === 0) return null;
  return <section className="module-control-panel__blockers" aria-label="当前限制" role="status">
    <strong>需要先处理</strong>
    <ul>{blockers.map((blocker, index) => <li key={`${blocker.code}:${index}`}>
      <span>{blocker.message}</span>
      {blocker.moduleIds.length > 0 ? <small>涉及：{ids(blocker.moduleIds)}</small> : null}
    </li>)}</ul>
  </section>;
}

function TechnicalBlockers({ blockers }: { blockers: ModuleRecord["blockers"] }) {
  if (blockers.length === 0) return <p className="module-control-panel__muted">没有服务端返回的限制代码。</p>;
  return <ul className="module-control-panel__technical-blockers">{blockers.map((blocker, index) => <li key={`${blocker.code}:${index}`}>
    <code>{blocker.code}</code>
    <span>{blocker.message}</span>
    {blocker.moduleIds.length > 0 ? <small>模块：{ids(blocker.moduleIds)}</small> : null}
  </li>)}</ul>;
}

function navigationFor(moduleId: string) {
  if (moduleId === "work") return { href: "/tasks", label: "打开项目协作" };
  if (moduleId === "reports") return { href: "/reports", label: "打开工作报告" };
  return null;
}

function ModuleCard({
  lifecyclePending,
  module,
  onLifecycle,
  confirmationOpen,
}: {
  lifecyclePending: "enable" | "disable" | null;
  module: ModuleRecord;
  onLifecycle: (module: ModuleRecord, action: "enable" | "disable") => void;
  confirmationOpen: boolean;
}) {
  const { binding, definition } = module;
  const ui = getModuleUiSummary(module.id);
  const technicalBlockers = uniqueBlockers([...module.blockers, ...module.lifecycle.blockers]);
  const isPublicLifecycle = Object.hasOwn(publicLifecycleModules, module.id);
  const protectedModule = definition?.protected === true || binding?.protected === true;
  const visibleBlockers = module.deployed && isPublicLifecycle && !protectedModule ? module.lifecycle.blockers : [];
  const configurationHref = module.deployed ? ui.settingsHref : undefined;
  const navigation = module.deployed && ui.navigation > 0 ? navigationFor(module.id) : null;
  const actions = module.deployed && !protectedModule && isPublicLifecycle ? module.lifecycle.actions : [];
  const lifecycleUnavailable = !module.deployed
    ? "当前部署未包含此能力，不能在此启停。"
    : protectedModule
      ? "系统必需，不能在此启停。"
      : !isPublicLifecycle
        ? "暂不支持在此启停。"
        : actions.length === 0
          ? "当前没有可提交的启停命令；请先处理限制或等待状态稳定。"
          : null;

  return <article className="module-control-panel__module" aria-labelledby={`module-control-${module.id}`}>
    <header className="module-control-panel__module-heading">
      <div>
        <h3 id={`module-control-${module.id}`}>{module.name}</h3>
        <p>{moduleDescriptions[module.id] ?? "已随当前部署登记为受审核的系统能力。"}</p>
      </div>
      <div className="module-control-panel__tags">
        <ModuleStateTag binding={binding} />
        {!module.deployed ? <Tag color="orange" size="small" type="light">当前未部署</Tag> : null}
        {binding?.retiredAt ? <Tag color="red" size="small" type="light">保留记录</Tag> : null}
      </div>
    </header>

    {configurationHref || navigation ? <div className="module-control-panel__registrations">
      {configurationHref ? <Link to={configurationHref}>配置</Link> : null}
      {navigation ? <Link to={navigation.href}>{navigation.label}</Link> : null}
    </div> : null}

    {lifecycleUnavailable ? <p className="module-control-panel__lifecycle-note">{lifecycleUnavailable}</p> : null}
    {actions.length > 0 ? <div className="module-control-panel__actions" aria-label={`${module.name} 生命周期操作`}>
      {actions.map((action) => <Button
        disabled={confirmationOpen || lifecyclePending !== null}
        key={action}
        loading={lifecyclePending === action}
        onClick={() => onLifecycle(module, action)}
        theme={action === "enable" ? "solid" : "outline"}
        type={action === "disable" ? "danger" : "primary"}
      >{action === "enable" ? `启用${module.name}` : binding?.state === "draining" ? "重新检查停用" : `停用${module.name}`}</Button>)}
      {lifecyclePending !== null ? <span className="module-control-panel__muted" role="status">正在提交命令并等待服务端返回实际状态。</span> : null}
    </div> : null}

    <ReadableBlockers blockers={visibleBlockers} />

    <details className="module-control-panel__details">
      <summary>技术与版本详情</summary>
      <p>已注册：{ui.pages} 个路由、{ui.navigation} 项导航、{ui.settings} 项设置、{ui.slots} 个业务插槽。</p>
      <dl>
        <div><dt>模块标识</dt><dd><code>{module.id}</code></dd></div>
        <div><dt>当前部署</dt><dd>{definition ? `${definition.version} · 合约 v${definition.contractVersion}` : "当前部署未包含"}</dd></div>
        <div><dt>已登记版本</dt><dd>{binding ? `${binding.installedVersion} · 合约 v${binding.contractVersion}` : "无控制记录"}</dd></div>
        <div><dt>控制记录</dt><dd>{bindingSummary(binding)}</dd></div>
        <div><dt>当前部署依赖</dt><dd>{definition ? ids(definition.dependencies) : "不适用"}</dd></div>
        <div><dt>已登记依赖</dt><dd>{binding ? ids(binding.dependencies) : "无控制记录"}</dd></div>
        <div><dt>活动依赖方</dt><dd>{ids(module.enabledDependents)}</dd></div>
        <div><dt>保护状态</dt><dd>{protectedModule ? "系统必需" : "非系统必需"}</dd></div>
      </dl>
      <div className="module-control-panel__technical-limitations">
        <strong>服务端限制代码</strong>
        <TechnicalBlockers blockers={technicalBlockers} />
      </div>
    </details>
  </article>;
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
      {data.readiness.length === 0 ? <div className="module-control-panel__empty"><strong>当前部署没有注册作业合约</strong><p>这里只显示当前部署的已注册作业合约。</p></div> : <ul className="module-control-panel__readiness-list">
        {data.readiness.map((readiness) => <li key={readiness.queueName}>
          <span>{readiness.owner} / {readiness.key} · 合约 v{readiness.contractVersion}</span>
          <Tag color={readiness.ready ? "green" : "orange"} size="small" type="light">{readiness.ready ? "Worker 已就绪" : "没有兼容 Worker"}</Tag>
          <details><summary>队列与合约指纹</summary><code>{readiness.queueName}</code><Fingerprint value={readiness.contractHash} /></details>
        </li>)}
      </ul>}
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

function OperationCard({ operation }: { operation: ModuleOperationView }) {
  const failed = operation.status === "failed";
  return <article className="module-control-panel__record">
    <header className="module-control-panel__record-heading">
      <div><h4>{operation.kind === "provision" ? "登记当前部署" : operation.kind === "close_admission" ? "关闭事务准入（内部协调）" : operation.kind === "enable" ? "启用业务能力" : "停用业务能力"}</h4><p>{formatDateTime(operation.completedAt)} · {operation.source === "administrator" ? "组织管理员" : operation.source === "bootstrap" ? "初始化" : "迁移"}</p></div>
      <Tag color={failed ? "red" : "green"} size="small" type="light">{failed ? "已拒绝" : "已完成"}</Tag>
    </header>
    {failed && operation.blockers.length > 0 ? <div className="module-control-panel__external-warning"><strong>服务端拒绝原因</strong><ul>{operation.blockers.map((blocker, index) => <li key={`${blocker.code}:${index}`}>{blocker.message}</li>)}</ul></div> : null}
    <details className="module-control-panel__details">
      <summary>操作与版本详情</summary>
      <dl>
        <div><dt>操作 ID</dt><dd><code>{operation.id}</code></dd></div>
        <div><dt>请求 ID</dt><dd><code>{operation.requestId}</code></dd></div>
        <div><dt>执行者</dt><dd>{operation.actorId ?? "系统"}</dd></div>
        <div><dt>目标模块</dt><dd>{operation.moduleId ?? "整个当前部署"}</dd></div>
        <div><dt>控制版本</dt><dd>期望 v{operation.expectedVersion}；执行前 v{operation.beforeVersion}；执行后 v{operation.afterVersion}</dd></div>
        <div><dt>目标部署清单</dt><dd><Fingerprint value={operation.manifestHash} /></dd></div>
        <div><dt>变更模块</dt><dd>{ids(operation.changedModuleIds)}</dd></div>
      </dl>
      {operation.blockers.length > 0 ? <div className="module-control-panel__technical-limitations"><strong>服务端限制代码</strong><TechnicalBlockers blockers={operation.blockers} /></div> : null}
      {operation.changes.length > 0 ? <div className="module-control-panel__technical-limitations"><strong>控制记录变更</strong><ul className="module-control-panel__technical-blockers">{operation.changes.map((change) => <li key={change.moduleId}><code>{change.moduleId}</code><span>{bindingSummary(change.before)} → {bindingSummary(change.after)}</span></li>)}</ul></div> : null}
    </details>
  </article>;
}

function OperationHistory({ overview }: { overview: ModuleControlView }) {
  const [page, setPage] = useState(1);
  return <section className="module-control-panel__section" aria-labelledby="module-history-title">
    <div className="module-control-panel__section-heading">
      <div><h3 id="module-history-title">最近控制变更</h3><p>只显示服务端已载入的最近控制操作。完整发布、历史封存与数据清理请进入治理页。</p></div>
      <Tag color="grey" type="light">{overview.operations.length} 条已载入</Tag>
    </div>
    {overview.operations.length === 0 ? <div className="module-control-panel__empty"><strong>尚无已载入的控制操作</strong><p>登记或业务启停后，服务器返回的操作结果会保留在这里。</p></div> : <>
      <div className="module-control-panel__records">{pagedRows(overview.operations, page).map((operation) => <OperationCard key={operation.id} operation={operation} />)}</div>
      <ClientPager currentPage={page} itemCount={overview.operations.length} label="控制操作" onPageChange={setPage} />
    </>}
  </section>;
}

function failureMessage(error: unknown) {
  if (!isApiClientError(error)) return error instanceof Error ? error.message : "控制请求未完成，请稍后重试。";
  if (error.code.includes("VERSION") || error.code.includes("MANIFEST")) {
    return `检测到控制版本或当前部署清单冲突：${error.message} 已重新读取控制记录与操作历史。`;
  }
  return `${error.message} 已重新读取控制记录与操作历史；若服务端已记录拒绝原因，可在运行与变更记录中查看。`;
}

function LifecycleConfirmation({ command, pending, error, onCancel, onConfirm }: {
  command: LifecycleRequest | null;
  pending: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!command) return null;
  const disabling = command.action === "disable";
  return <Modal
    closable={!pending}
    footer={<div className="module-control-panel__modal-actions"><Button disabled={pending} onClick={onCancel} theme="borderless">返回核对</Button><Button disabled={pending} loading={pending} onClick={onConfirm} theme="solid" type={disabling ? "danger" : "primary"}>{disabling ? "确认停用并开始排空" : "确认启用"}</Button></div>}
    maskClosable={!pending}
    onCancel={onCancel}
    title={disabling ? `停用${command.module.name}并开始排空？` : `启用${command.module.name}？`}
    visible
    width="min(560px, calc(100vw - 32px))"
  >
    <div className="module-control-panel__confirmation">
      {disabling ? <p>这会先关闭该能力的新业务写入，并提交停用请求。已有业务记录、持久作业和外部结果不会被删除；服务端可能保留为“停用中”，直到相关责任得到明确处理。不会执行发布移除、历史封存、退役或数据清理。</p> : <p>这会提交启用请求，使该业务能力在服务端重新接受新的业务写入。服务端会再次核对当前部署、依赖、控制版本和权限；不会安装代码、修改角色或恢复已退役的数据。</p>}
      <p>本次请求固定使用控制版本 v{command.expectedVersion} 与当前部署清单；如期间发生变化，服务器会拒绝旧请求并保留真实状态。</p>
      {error ? <Banner description={error} fullMode={false} title="命令未完成" type="danger" /> : null}
    </div>
  </Modal>;
}

function ApplicationCenter({
  commandError,
  confirmation,
  lifecycleBusy,
  lifecyclePending,
  onCancelConfirmation,
  onConfirmLifecycle,
  onLifecycle,
  onProvision,
  overview,
  provisionBusy,
}: {
  commandError: string | null;
  confirmation: LifecycleRequest | null;
  lifecycleBusy: boolean;
  lifecyclePending: "enable" | "disable" | null;
  onCancelConfirmation: () => void;
  onConfirmLifecycle: () => void;
  onLifecycle: (module: ModuleRecord, action: "enable" | "disable") => void;
  onProvision: (overview: ModuleControlView) => void;
  overview: ModuleControlView;
  provisionBusy: boolean;
}) {
  const deploymentChanged = overview.configuredManifestHash !== overview.manifestHash || overview.configuredPreset !== overview.preset;
  const retainedCount = overview.modules.filter((module) => !module.deployed && module.binding !== null).length;
  const tombstoneCount = overview.modules.filter((module) => module.binding?.retiredAt).length;

  return <section aria-labelledby="application-center-title" className="module-control-panel">
    <header className="module-control-panel__header">
      <div><h2 id="application-center-title">应用状态</h2><p>启用表示允许使用此能力；飞书、模型等外部连接是否可用，请进入配置查看实际检查结果。</p></div>
    </header>

    {deploymentChanged ? <section className="module-control-panel__drift" aria-label="部署配置不同">
      <div><strong>当前部署与已登记配置不同</strong><p>当前运行的预设或清单已变化。登记只记录当前部署的版本、依赖和保护信息；不会安装模块、改变角色或复活退役记录。</p></div>
      <Button disabled={provisionBusy} loading={provisionBusy} onClick={() => onProvision(overview)} theme="outline">登记当前部署</Button>
    </section> : null}
    {commandError ? <Banner className="module-control-panel__banner" description={commandError} fullMode={false} title="控制命令未完成" type="danger" /> : null}

    <section className="module-control-panel__summary" aria-label="应用中心概览">
      <div><span>应用与基础能力</span><strong>{overview.modules.length} 个</strong></div>
      <div><span>已启用</span><strong>{overview.modules.filter(module => module.deployed && module.binding?.state === "enabled" && !module.binding.retiredAt).length} 个</strong></div>
      <div><span>停用中</span><strong>{overview.modules.filter(module => module.binding?.state === "draining").length} 个</strong></div>
      <div><span>未部署 / 已退役</span><strong>{retainedCount} / {tombstoneCount} 个</strong></div>
    </section>

    <section className="module-control-panel__section" aria-labelledby="application-module-list-title">
      <div className="module-control-panel__section-heading"><div><h3 id="application-module-list-title">业务应用与系统能力</h3><p>业务数据在停用后保留，仍按原有权限提供历史查询。</p></div></div>
      <div className="module-control-panel__modules">{[...overview.modules].sort((left, right) => (applicationOrder[left.id] ?? 4) - (applicationOrder[right.id] ?? 4)).map((module) => <ModuleCard
        confirmationOpen={confirmation !== null}
        key={module.id}
        lifecyclePending={lifecyclePending}
        module={module}
        onLifecycle={onLifecycle}
      />)}</div>
    </section>

    <LifecycleConfirmation command={confirmation} error={commandError} onCancel={onCancelConfirmation} onConfirm={onConfirmLifecycle} pending={lifecycleBusy} />
  </section>;
}

function OperationsCenter({
  commandError,
  controlError,
  controlLoading,
  externalError,
  externalLoading,
  externalOperationError,
  externalOperations,
  jobs,
  jobsError,
  jobsLoading,
  onProvision,
  onReconcile,
  onRetryControl,
  onRetryExternal,
  onRetryJobs,
  overview,
  provisionBusy,
  reconciling,
  reconcilingId,
}: {
  commandError: string | null;
  controlError: unknown | null;
  controlLoading: boolean;
  externalError: unknown | null;
  externalLoading: boolean;
  externalOperationError: string | null;
  externalOperations: ExternalOperationControlView | undefined;
  jobs: ModuleJobControlView | undefined;
  jobsError: unknown | null;
  jobsLoading: boolean;
  onProvision: (overview: ModuleControlView) => void;
  onReconcile: (id: string) => void;
  onRetryControl: () => void;
  onRetryExternal: () => void;
  onRetryJobs: () => void;
  overview: ModuleControlView | undefined;
  provisionBusy: boolean;
  reconciling: boolean;
  reconcilingId: string | undefined;
}) {
  return <section aria-labelledby="module-operations-title" className="module-control-panel">
    <header className="module-control-panel__header">
      <div><h2 id="module-operations-title">运行与变更记录</h2><p>作业、外部结果和控制变更按各自的数据源加载；其中一项不可用不会遮蔽其他真实状态。</p></div>
      <div className="module-control-panel__header-actions"><Link className="text-primary" to="/governance">发布、历史与数据清理</Link></div>
    </header>

    {commandError ? <Banner className="module-control-panel__banner" description={commandError} fullMode={false} title="控制命令未完成" type="danger" /> : null}

    <section className="module-control-panel__section" aria-labelledby="advanced-deployment-title">
      <details className="module-control-panel__details module-control-panel__advanced">
        <summary id="advanced-deployment-title">高级：登记当前部署配置</summary>
        <p>只在需要核对或解决配置漂移时使用。该操作记录当前部署的版本、依赖和保护信息；不安装代码、不改变角色、不触发退役或数据清理。</p>
        {controlLoading ? <LoadingPanel rows={2} /> : controlError ? <ErrorPanel error={controlError} onRetry={onRetryControl} title="无法读取当前部署配置" /> : overview ? <div className="module-control-panel__actions"><span>当前：{presetLabel(overview.preset)} · 控制版本 v{overview.version}</span><Button disabled={provisionBusy} loading={provisionBusy} onClick={() => onProvision(overview)} theme="outline">登记/同步当前部署</Button></div> : null}
      </details>
    </section>

    {jobsLoading ? <section className="module-control-panel__section"><LoadingPanel rows={4} /></section> : jobsError ? <section className="module-control-panel__section"><ErrorPanel error={jobsError} onRetry={onRetryJobs} title="无法加载持久作业记录" /></section> : jobs ? <JobDiagnostics data={jobs} /> : null}
    {externalLoading ? <section className="module-control-panel__section"><LoadingPanel rows={4} /></section> : externalError ? <section className="module-control-panel__section"><ErrorPanel error={externalError} onRetry={onRetryExternal} title="无法加载外部操作证据" /></section> : externalOperations ? <ExternalDiagnostics data={externalOperations} externalOperationError={externalOperationError} onReconcile={onReconcile} reconciling={reconciling} reconcilingId={reconcilingId} /> : null}
    {controlLoading ? <section className="module-control-panel__section"><LoadingPanel rows={3} /></section> : controlError ? <section className="module-control-panel__section"><ErrorPanel error={controlError} onRetry={onRetryControl} title="无法加载控制变更记录" /></section> : overview ? <OperationHistory overview={overview} /> : null}
  </section>;
}

export function ModuleControlPanel({ view = "applications" }: { view?: "applications" | "operations" }) {
  const { refreshSession, session } = useWorkspace();
  const queryClient = useQueryClient();
  const [commandError, setCommandError] = useState<string | null>(null);
  const [externalOperationError, setExternalOperationError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<LifecycleRequest | null>(null);
  const controlQueryKey = useMemo(() => ["module-control", session.tenant.id, session.person.id] as const, [session.person.id, session.tenant.id]);
  const jobsQueryKey = useMemo(() => ["module-job-control", session.tenant.id, session.person.id] as const, [session.person.id, session.tenant.id]);
  const externalOperationsQueryKey = useMemo(() => ["external-operation-control", session.tenant.id, session.person.id] as const, [session.person.id, session.tenant.id]);
  const controlQuery = useQuery({ queryKey: controlQueryKey, queryFn: moduleControlApi.overview });
  const jobsQuery = useQuery({ enabled: view === "operations", queryKey: jobsQueryKey, queryFn: moduleControlApi.jobs });
  const externalOperationsQuery = useQuery({ enabled: view === "operations", queryKey: externalOperationsQueryKey, queryFn: moduleControlApi.externalOperations });
  const invalidateControl = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: controlQueryKey }),
      queryClient.invalidateQueries({ queryKey: jobsQueryKey }),
      queryClient.invalidateQueries({ queryKey: externalOperationsQueryKey }),
    ]);
  }, [controlQueryKey, externalOperationsQueryKey, jobsQueryKey, queryClient]);

  const provision = useMutation({
    mutationFn: ({ manifestHash, version }: Pick<ModuleControlView, "manifestHash" | "version">) => moduleControlApi.provision(session.csrfToken, {
      kind: "provision",
      requestId: crypto.randomUUID(),
      expectedVersion: version,
      expectedManifestHash: manifestHash,
    }),
    onMutate: () => setCommandError(null),
    onSuccess: (operation) => Toast.success(operation.changedModuleIds.length > 0 ? "已记录当前部署配置。请核对变更记录。" : "当前部署已与租户控制记录一致。"),
    onError: (error) => setCommandError(failureMessage(error)),
    onSettled: invalidateControl,
  });

  const lifecycle = useMutation({
    mutationFn: ({ action, expectedManifestHash, expectedVersion, module }: LifecycleRequest) => moduleControlApi.command(session.csrfToken, {
      kind: action,
      moduleId: module.id,
      requestId: crypto.randomUUID(),
      expectedVersion,
      expectedManifestHash,
    }),
    onMutate: () => setCommandError(null),
    onSuccess: async (_operation, variables) => {
      setConfirmation(null);
      queryClient.removeQueries({ predicate: (query) => ["agent-work-context", "assistant", "reports", "work", "work-context"].includes(String(query.queryKey[0])) });
      window.dispatchEvent(new Event("yfp:modules-changed"));
      if ("BroadcastChannel" in window) {
        const channel = new BroadcastChannel("yfp:module-lifecycle");
        channel.postMessage({ tenantId: session.tenant.id });
        channel.close();
      }
      await refreshSession();
      Toast.info(variables.action === "disable"
        ? `${variables.module.name}的停用请求已记录。请查看当前状态与限制；若仍在停用中，需在责任处理后重新检查。`
        : `${variables.module.name}的启用请求已记录，已刷新模块状态和可用能力。`);
    },
    onError: (error) => setCommandError(failureMessage(error)),
    onSettled: invalidateControl,
  });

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
    onSettled: invalidateControl,
  });

  const requestLifecycle = useCallback((module: ModuleRecord, action: "enable" | "disable") => {
    if (lifecycle.isPending || confirmation) return;
    const overview = controlQuery.data;
    if (!overview) return;
    setCommandError(null);
    setConfirmation({ action, module, expectedManifestHash: overview.manifestHash, expectedVersion: overview.version });
  }, [confirmation, controlQuery.data, lifecycle.isPending]);

  const confirmLifecycle = useCallback(() => {
    if (!confirmation || lifecycle.isPending) return;
    lifecycle.mutate(confirmation);
  }, [confirmation, lifecycle]);

  const provisionCurrentDeployment = useCallback((overview: ModuleControlView) => {
    if (!provision.isPending) provision.mutate({ manifestHash: overview.manifestHash, version: overview.version });
  }, [provision]);

  if (view === "applications") {
    if (controlQuery.isPending) return <LoadingPanel rows={6} />;
    if (controlQuery.isError) return <ErrorPanel error={controlQuery.error} onRetry={() => { void controlQuery.refetch(); }} title="无法加载应用中心" />;
    return <ApplicationCenter
      commandError={commandError}
      confirmation={confirmation}
      lifecycleBusy={lifecycle.isPending}
      onCancelConfirmation={() => { if (!lifecycle.isPending) setConfirmation(null); }}
      onConfirmLifecycle={confirmLifecycle}
      onLifecycle={requestLifecycle}
      onProvision={provisionCurrentDeployment}
      overview={controlQuery.data}
      lifecyclePending={lifecycle.isPending ? lifecycle.variables?.action ?? null : null}
      provisionBusy={provision.isPending}
    />;
  }

  return <OperationsCenter
    commandError={commandError}
    controlError={controlQuery.isError ? controlQuery.error : null}
    controlLoading={controlQuery.isPending}
    externalError={externalOperationsQuery.isError ? externalOperationsQuery.error : null}
    externalLoading={externalOperationsQuery.isPending}
    externalOperationError={externalOperationError}
    externalOperations={externalOperationsQuery.data}
    jobs={jobsQuery.data}
    jobsError={jobsQuery.isError ? jobsQuery.error : null}
    jobsLoading={jobsQuery.isPending}
    onProvision={provisionCurrentDeployment}
    onReconcile={(operationId) => reconcileExternalOperation.mutate(operationId)}
    onRetryControl={() => { void controlQuery.refetch(); }}
    onRetryExternal={() => { void externalOperationsQuery.refetch(); }}
    onRetryJobs={() => { void jobsQuery.refetch(); }}
    overview={controlQuery.data}
    provisionBusy={provision.isPending}
    reconciling={reconcileExternalOperation.isPending}
    reconcilingId={reconcileExternalOperation.variables}
  />;
}
