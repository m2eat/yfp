import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Input, Modal, Select, Tag, TextArea, Toast } from "@douyinfe/semi-ui";
import type { AdminManagementPolicyView } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { api } from "@/lib/api";
import { formatCost } from "@/lib/automation-format";
import { formatDateTime } from "@/lib/format";
import { modalBodyStyle } from "@/lib/form";

const analysisLabels: Record<AdminManagementPolicyView["lastAnalysisStatus"], string> = {
  disabled: "未开启", not_granted: "仅规则检查", ready: "等待分析", queued: "分析排队中", unavailable: "分析不可用", completed: "分析完成", failed: "分析失败",
};

function interval(minutes: number): string {
  return minutes % 60 === 0 ? `每 ${minutes / 60} 小时` : `每 ${minutes} 分钟`;
}

function StopDialog({ policy }: { policy: AdminManagementPolicyView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const stop = useMutation({
    mutationFn: () => api.stopManagementPolicy(policy.id, session.csrfToken, reason.trim()),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ["adminManagementPolicies"] }); setOpen(false); Toast.success("已关闭"); },
    onError: (failure) => Toast.error(failure instanceof Error ? failure.message : "操作失败"),
  });
  return <>
    <Button onClick={() => { setReason(""); setOpen(true); }} size="small" type="danger">关闭</Button>
    <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={() => setOpen(false)} title={`关闭「${policy.project.name}」的管理检查`} visible={open} width="min(480px, calc(100vw - 32px))">
      <div className="grid gap-3">
        <p className="text-sm">关闭后不再定时扫描，模型分析授权一并撤销。{policy.owner.name}可在 Agent 工作台重新开启；操作会记入审计。</p>
        <TextArea autosize maxCount={200} maxLength={200} onChange={setReason} placeholder="关闭原因，如：分析费用过高" value={reason} />
        <div className="flex justify-end gap-2">
          <Button onClick={() => setOpen(false)} theme="borderless">取消</Button>
          <Button disabled={!reason.trim()} loading={stop.isPending} onClick={() => stop.mutate()} theme="solid" type="danger">关闭</Button>
        </div>
      </div>
    </Modal>
  </>;
}

function PolicyRow({ policy }: { policy: AdminManagementPolicyView }) {
  return <article className="grid gap-2 rounded-lg border p-3" style={{ borderColor: "var(--semi-color-border)" }}>
    <div className="flex flex-wrap items-center gap-2">
      <strong>{policy.project.name}</strong>
      {policy.enabled ? <Tag color="green" size="small">开启</Tag> : <Tag size="small">已关闭</Tag>}
      {policy.project.archived ? <Tag color="grey" size="small" type="ghost">项目已归档</Tag> : policy.project.status !== "active" ? <Tag color="orange" size="small" type="ghost">项目未在进行中，暂不扫描</Tag> : null}
      <span className="flex-1" />
      <Link className="text-sm" to={`/agent?project=${policy.project.id}`}>在 Agent 工作台查看</Link>
      {policy.enabled ? <StopDialog policy={policy} /> : null}
    </div>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span>负责人 {policy.owner.name}</span>
      {!policy.owner.active ? <Tag color="red" size="small" type="ghost">已停用</Tag> : null}
      <span>{interval(policy.intervalMinutes)}扫描</span>
      <span>模型分析：{policy.analysisGranted ? analysisLabels[policy.lastAnalysisStatus] : "未授权"}</span>
      {policy.analysisBudgetUsd !== null ? <span>分析预算 {formatCost(policy.analysisBudgetUsd)}</span> : null}
      <span>上次扫描 {policy.lastScannedAt ? formatDateTime(policy.lastScannedAt) : "—"}</span>
      {policy.enabled && policy.nextScanAt ? <span>下次 {formatDateTime(policy.nextScanAt)}</span> : null}
    </div>
  </article>;
}

/** Each project's Agent management checks (scheduled risk scans) across the organization. */
export function ManagementPolicyAdmin() {
  const policies = useQuery({ queryKey: ["adminManagementPolicies"], queryFn: api.adminManagementPolicies, refetchInterval: 60_000 });
  const [status, setStatus] = useState<"all" | "enabled" | "off">("all");
  const [keyword, setKeyword] = useState("");
  const items = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    return (policies.data ?? []).filter((policy) => (status === "all" || (status === "enabled") === policy.enabled)
      && (!needle || policy.project.name.toLowerCase().includes(needle) || policy.owner.name.toLowerCase().includes(needle)));
  }, [keyword, policies.data, status]);
  if (policies.isPending) return <LoadingPanel rows={3} />;
  if (policies.isError) return <ErrorPanel error={policies.error} onRetry={() => policies.refetch()} title="无法加载项目管理检查" />;
  return <div className="grid gap-3">
    <p className="text-sm text-muted-foreground">项目负责人在 Agent 工作台的项目「管理」页签中开启，按设定间隔扫描逾期、阻塞、未分派等风险；授权后还会用模型分析，费用计入负责人本人。</p>
    <div className="flex flex-wrap gap-2">
      <Select onChange={(value) => setStatus(value as typeof status)} optionList={[{ value: "all", label: "全部" }, { value: "enabled", label: "开启" }, { value: "off", label: "已关闭" }]} style={{ width: 120 }} value={status} />
      <Input onChange={setKeyword} placeholder="项目或负责人" showClear style={{ width: 220, maxWidth: "100%" }} value={keyword} />
    </div>
    {items.length === 0
      ? <div className="administration-surface__empty"><strong>{policies.data.length === 0 ? "还没有项目开启管理检查" : "没有匹配的项目"}</strong></div>
      : items.map((policy) => <PolicyRow key={policy.id} policy={policy} />)}
  </div>;
}
