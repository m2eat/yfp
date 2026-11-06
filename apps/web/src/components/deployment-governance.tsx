import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Form, Modal, Tag, Toast } from "@douyinfe/semi-ui";
import type { DeploymentReleaseEnrollInput, DeploymentReleaseView } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { focusFirstInvalidField } from "@/lib/form";
import { deploymentApi } from "@/lib/deployment-api";
import "./governance-panels.css";

const steps = { expand: "扩展检查", migrate: "数据迁移", activate: "激活部署", contract: "收缩与移除" } as const;
const stepStatus = { pending: "等待执行", running: "执行中", completed: "完成", failed: "失败，可恢复", blocked: "阻断，需处理" } as const;
const releaseStatus = { draft: "待审阅", reviewed: "已审阅", executing: "执行中", active: "已激活", failed: "失败", retired: "已退役" } as const;
const modeLabels = { enrollment: "等待登记", active: "已激活", maintenance: "维护中" } as const;
const presetLabels = {
  standard: "标准部署",
  "without-work": "移除 Work",
  "without-business": "移除 Work 和 Reports",
  reports: "最小报告部署",
  core: "最小基础宿主",
  custom: "自定义部署",
} as const;

type ReleaseValues = { preset: DeploymentReleaseEnrollInput["preset"]; summary: string; kind: "release" | "remove" };

function ReleaseCard({ release, operator, busy, review, execute }: {
  release: DeploymentReleaseView;
  operator: boolean;
  busy: boolean;
  review: () => void;
  execute: () => void;
}) {
  const unfinished = release.steps.some((step) => step.status !== "completed");
  const currentStep = release.steps.find((step) => step.status === "running" || step.status === "failed" || step.status === "blocked")
    ?? release.steps.find((step) => step.status === "pending")
    ?? release.steps[release.steps.length - 1];
  const currentBlockerCount = currentStep?.blockers.reduce((count, blocker) => count + blocker.count, 0) ?? 0;

  return <article className="governance-panel__record">
    <header className="governance-panel__record-header">
      <div><h3>{presetLabels[release.target.preset]} · 维护发布</h3><p className="governance-panel__record-copy">当前阶段：{currentStep ? `${steps[currentStep.kind]} · ${stepStatus[currentStep.status]}` : releaseStatus[release.status]}</p></div>
      <Tag color={release.status === "active" ? "green" : release.status === "failed" ? "red" : "orange"}>{releaseStatus[release.status]}</Tag>
    </header>
    <p className="whitespace-pre-wrap">维护依据与恢复安排：{release.summary}</p>
    {currentBlockerCount > 0 ? <p>当前阶段有 {currentBlockerCount} 项阻断，处理后才能继续。</p> : null}
    {release.failureCode ? <Banner type="danger" fullMode={false} title="发布尚未完成" description={`${release.failureCode}。当前阶段和失败状态会保留；系统不会声称已自动回滚。请处理阻断后再续跑。`} /> : null}
    <ol className="governance-panel__stage-list">{release.steps.map((step) => <li key={step.kind}>
      <strong>{steps[step.kind]}</strong><span> · {stepStatus[step.status]}</span>{step.blockers.length ? <span> · {step.blockers.length} 类阻断</span> : null}
    </li>)}</ol>
    {operator && unfinished && release.status !== "retired" ? <div className="governance-panel__record-actions">
      {release.status === "draft" ? <Button disabled={busy} onClick={review}>确认受审发布范围</Button> : null}
      <Button disabled={busy || release.status === "draft"} theme="solid" onClick={() => Modal.confirm({ title: "执行下一发布步骤？", content: "这会改变全平台部署准入，不是单租户开关。请确认维护窗口与备份，并根据当前阻断清单保留兼容 Worker、历史 reader 和收尾处理器。每次只推进已审阅步骤，失败后保留真实进度。", okText: "执行或续跑当前步骤", cancelText: "返回核对", onOk: execute })}>执行或续跑当前步骤</Button>
    </div> : null}
    <details className="governance-panel__technical">
      <summary>查看发布范围与技术记录</summary>
      <pre>{JSON.stringify({
        releaseId: release.id,
        requestId: release.requestId,
        status: release.status,
        strategy: release.strategy,
        target: release.target,
        previousManifestHash: release.previousManifestHash,
        removedModuleIds: release.removedModuleIds,
        generation: release.generation,
        reviewedAt: release.reviewedAt,
        activatedAt: release.activatedAt,
        failureCode: release.failureCode,
        steps: release.steps,
      }, null, 2)}</pre>
    </details>
  </article>;
}

export function DeploymentGovernancePanel() {
  const { session, refreshSession } = useWorkspace();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const queryKey = ["deployment-governance", session.tenant.id, session.person.id] as const;
  const overview = useQuery({ queryKey, queryFn: deploymentApi.overview });
  const action = useMutation({
    mutationFn: (run: () => Promise<DeploymentReleaseView>) => run(),
    onMutate: () => setError(null),
    onSuccess: (result) => Toast.info(`发布单已记录：${releaseStatus[result.status]}。请查看逐步骤结果。`),
    onError: (failure) => setError(failure instanceof Error ? failure.message : "发布操作未完成。"),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey });
      await refreshSession();
    },
  });
  if (overview.isPending) return <LoadingPanel rows={4} />;
  if (overview.isError) return <ErrorPanel error={overview.error} title="无法读取部署治理状态" onRetry={() => { void overview.refetch(); }} />;

  const data = overview.data;
  const activeRelease = data.releases.find((release) => release.id === data.activeReleaseId);
  const currentReleases = data.releases.filter((release) => release.id === data.activeReleaseId
    || release.id === data.pendingReleaseId
    || !["active", "retired"].includes(release.status));
  const historicalReleases = data.releases.filter((release) => !currentReleases.includes(release));
  const readyInstanceCount = data.instances.filter((instance) => instance.readyAt).length;

  return <section aria-label="平台发布与代码移除" className="governance-panel">
    <div className="governance-panel__status">
      <div className="governance-panel__status-copy"><p>当前生效：{activeRelease ? presetLabels[activeRelease.target.preset] : data.activeManifestHash ? "已登记部署" : "尚未登记"}。共享部署变更只由获授权的发布操作者执行。</p></div>
      <div className="flex flex-wrap gap-2"><Tag>{modeLabels[data.mode]}</Tag><Tag>{data.operator ? "平台发布操作者" : "只读"}</Tag><Button onClick={() => { void overview.refetch(); }}>刷新状态</Button></div>
    </div>
    {error ? <Banner fullMode={false} type="danger" title="发布操作未完成" description={error} /> : null}
    {data.operator ? <details className="governance-panel__action"><summary>提出维护发布或代码移除</summary><p className="governance-panel__notice">仅选择仓库受审预设；不接受包 URL、SQL 或用户迁移脚本。代码移除需证明所有租户、旧实例、批准、外部回调和历史责任均允许收缩。</p>
      <Form<ReleaseValues> initValues={{ preset: "standard", kind: "release", summary: "" }} onSubmit={(values) => action.mutate(() => values.kind === "remove"
        ? deploymentApi.retire(session.csrfToken, { requestId: crypto.randomUUID(), targetPreset: values.preset, summary: values.summary })
        : deploymentApi.enroll(session.csrfToken, { requestId: crypto.randomUUID(), preset: values.preset, summary: values.summary }))} onSubmitFail={focusFirstInvalidField}>
        <Form.Select field="kind" label="发布操作" optionList={[{ value: "release", label: "登记或升级受审部署" }, { value: "remove", label: "收缩部署并移除代码" }]} rules={[{ required: true }]} />
        <Form.Select field="preset" label="目标部署预设" optionList={[
          { value: "standard", label: "标准部署" },
          { value: "without-work", label: "移除 Work，保留报告与共享历史/收尾宿主" },
          { value: "without-business", label: "移除 Work 和 Reports，保留共享历史/收尾宿主" },
          { value: "reports", label: "最小报告部署（不含 Work）" },
          { value: "core", label: "最小基础宿主" },
        ]} rules={[{ required: true }]} extraText="已有标准部署的代码移除使用保留宿主预设；最小预设不会绕过共享能力的历史与收尾责任。" />
        <Form.TextArea field="summary" label="维护依据与恢复安排" maxLength={500} rules={[{ required: true, message: "请填写维护依据和恢复安排。" }]} />
        <Button htmlType="submit" disabled={action.isPending} theme="solid">创建发布审阅单</Button>
      </Form>
    </details> : null}
    <section className="governance-panel__section" aria-label="当前发布进度与失败恢复">
      <header className="governance-panel__section-heading"><div><h2>当前发布进度</h2><p>优先显示当前生效、待处理或失败的发布；每一阶段都保留真实状态。</p></div></header>
      <div className="governance-panel__record-list">{currentReleases.length ? currentReleases.map((release) => <ReleaseCard key={release.id} release={release} operator={data.operator} busy={action.isPending}
        review={() => action.mutate(() => deploymentApi.review(session.csrfToken, release.id))}
        execute={() => action.mutate(() => deploymentApi.execute(session.csrfToken, release.id))}
      />) : <p className="governance-panel__empty">尚无需要处理的发布单。现有租户绑定和历史不会因此被删除。</p>}</div>
      {historicalReleases.length ? <details className="governance-panel__history"><summary>查看已退役的发布记录（{historicalReleases.length}）</summary><div className="governance-panel__record-list">{historicalReleases.map((release) => <ReleaseCard key={release.id} release={release} operator={data.operator} busy={action.isPending}
        review={() => action.mutate(() => deploymentApi.review(session.csrfToken, release.id))}
        execute={() => action.mutate(() => deploymentApi.execute(session.csrfToken, release.id))}
      />)}</div></details> : null}
    </section>
    {data.instances.length ? <details className="governance-panel__technical"><summary>查看部署实例与契约证据（{readyInstanceCount}/{data.instances.length} 已就绪）</summary><pre>{JSON.stringify(data.instances, null, 2)}</pre></details> : null}
    <details className="governance-panel__technical"><summary>查看当前部署技术记录</summary><pre>{JSON.stringify({
      mode: data.mode,
      generation: data.generation,
      activeReleaseId: data.activeReleaseId,
      pendingReleaseId: data.pendingReleaseId,
      activeManifestHash: data.activeManifestHash,
    }, null, 2)}</pre></details>
  </section>;
}
