import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconDelete } from "@douyinfe/semi-icons";
import { Banner, Button, Input, Modal, Popconfirm, Select, Tabs, Tag, TextArea, Toast } from "@douyinfe/semi-ui";
import type { AdminAutomationView, AutomationAdminAction } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { api } from "@/lib/api";
import { AutomationRunsDialog } from "@/components/automation-runs-dialog";
import { actionsText, runStatus, triggerText, usageText } from "@/lib/automation-format";
import { formatDateTime } from "@/lib/format";
import { modalBodyStyle } from "@/lib/form";
import { ManagementPolicyAdmin } from "@/components/management-policy-admin";

type StatusFilter = "all" | "enabled" | "paused" | "locked" | "owner-inactive";
const statusFilters: Array<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "enabled", label: "启用中" },
  { value: "paused", label: "已暂停" },
  { value: "locked", label: "管理员已停用" },
  { value: "owner-inactive", label: "所有者已停用" },
];

function matchesStatus(automation: AdminAutomationView, filter: StatusFilter): boolean {
  if (filter === "enabled") return automation.enabled;
  if (filter === "paused") return !automation.enabled && !automation.locked;
  if (filter === "locked") return automation.locked;
  if (filter === "owner-inactive") return !automation.owner.active;
  return true;
}

function StatusTag({ automation }: { automation: AdminAutomationView }) {
  if (automation.locked) return <Tag color="red" size="small">管理员已停用</Tag>;
  if (!automation.enabled) return <Tag color="orange" size="small">已暂停</Tag>;
  return <Tag color="green" size="small">启用中</Tag>;
}

function StopDialog({ automation, onAct }: { automation: AdminAutomationView; onAct: (action: AutomationAdminAction) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  return <>
    <Button onClick={() => { setReason(""); setOpen(true); }} size="small" type="danger">停用</Button>
    <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={() => setOpen(false)} title={`停用「${automation.name}」`} visible={open} width="min(480px, calc(100vw - 32px))">
      <div className="grid gap-3">
        <p className="text-sm">停用后不再运行，所有者不能自行重新启用，需由管理员解除。原因会显示给所有者。</p>
        <TextArea autosize maxCount={200} maxLength={200} onChange={setReason} placeholder="停用原因，如：调用过于频繁、内容不合规" value={reason} />
        <div className="flex justify-end gap-2">
          <Button onClick={() => setOpen(false)} theme="borderless">取消</Button>
          <Button disabled={!reason.trim()} loading={pending} onClick={() => {
            setPending(true);
            void onAct({ kind: "stop", reason: reason.trim() }).then(() => setOpen(false)).finally(() => setPending(false));
          }} theme="solid" type="danger">停用</Button>
        </div>
      </div>
    </Modal>
  </>;
}

function TransferDialog({ automation, onAct }: { automation: AdminAutomationView; onAct: (action: AutomationAdminAction) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [ownerId, setOwnerId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const people = useQuery({ queryKey: ["adminPeopleAutomation", query], queryFn: () => api.adminPeople(1, query), enabled: open });
  const options = (people.data?.items ?? [])
    .filter((person) => person.active && person.id !== automation.owner.id)
    .map((person) => ({ value: person.id, label: person.name }));
  return <>
    <Button onClick={() => { setOwnerId(null); setOpen(true); }} size="small">转交</Button>
    <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={() => setOpen(false)} title={`转交「${automation.name}」`} visible={open} width="min(480px, calc(100vw - 32px))">
      <div className="grid gap-3">
        <p className="text-sm">转交后以新所有者的身份和权限运行。规则到达时为暂停状态，由对方检查后自行启用；原 Agent 对话不会转交。</p>
        <Select filter onChange={(value) => setOwnerId(typeof value === "string" ? value : null)} onSearch={setQuery} optionList={options} placeholder="选择新所有者" remote style={{ width: "100%" }} value={ownerId ?? undefined} />
        <div className="flex justify-end gap-2">
          <Button onClick={() => setOpen(false)} theme="borderless">取消</Button>
          <Button disabled={!ownerId} loading={pending} onClick={() => {
            if (!ownerId) return;
            setPending(true);
            void onAct({ kind: "transfer", ownerId }).then(() => setOpen(false)).finally(() => setPending(false));
          }} theme="solid">转交</Button>
        </div>
      </div>
    </Modal>
  </>;
}

function AutomationRow({ automation }: { automation: AdminAutomationView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["adminAutomations"] });
  const onError = (failure: unknown) => Toast.error(failure instanceof Error ? failure.message : "操作失败");
  const act = useMutation({
    mutationFn: (action: AutomationAdminAction) => api.actOnAutomation(automation.id, session.csrfToken, action),
    onSuccess: () => { void refresh(); Toast.success("已保存"); },
    onError,
  });
  const remove = useMutation({ mutationFn: () => api.removeAnyAutomation(automation.id, session.csrfToken), onSuccess: refresh, onError });
  const onAct = (action: AutomationAdminAction) => act.mutateAsync(action).catch(() => undefined);
  const lastRun = automation.lastRun;
  return <article className="grid gap-2 rounded-lg border p-3" style={{ borderColor: "var(--semi-color-border)" }}>
    <div className="flex flex-wrap items-center gap-2">
      <strong>{automation.name}</strong>
      <StatusTag automation={automation} />
      <span className="flex-1" />
      {automation.locked
        ? <Button loading={act.isPending} onClick={() => void onAct({ kind: "unlock" })} size="small">解除停用</Button>
        : <StopDialog automation={automation} onAct={onAct} />}
      <TransferDialog automation={automation} onAct={onAct} />
      <Popconfirm content="删除后不再运行，运行记录一并删除，所有者会看不到它。" onConfirm={() => remove.mutate()} title="删除该自动化？">
        <Button aria-label={`删除 ${automation.name}`} icon={<IconDelete />} size="small" theme="borderless" type="danger" />
      </Popconfirm>
    </div>
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>所有者 {automation.owner.name}</span>
      {!automation.owner.active ? <Tag color="red" size="small" type="ghost">已停用</Tag> : null}
      <Tag size="small">{triggerText(automation.trigger)}</Tag>
      {automation.projectName ? <Tag color="blue" size="small" type="ghost">{automation.projectName}</Tag> : null}
      {automation.enabled && automation.nextRunAt ? <span>下次 {formatDateTime(automation.nextRunAt)}</span> : null}
      {automation.failures > 0 ? <span>连续失败 {automation.failures} 次</span> : null}
      <span>{usageText(automation).text}</span>
    </div>
    <p className="text-sm" style={{ overflowWrap: "anywhere" }}>{actionsText(automation.actions)}</p>
    {automation.pausedReason ? <Banner bordered closeIcon={null} description={automation.pausedReason} fullMode={false} type="warning" /> : null}
    {lastRun ? <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-muted-foreground">最近运行</span>
      <Tag color={runStatus[lastRun.status].color} size="small">{runStatus[lastRun.status].label}</Tag>
      <span>{formatDateTime(lastRun.startedAt)}</span>
      <span className="text-muted-foreground" style={{ overflowWrap: "anywhere" }}>{lastRun.detail}</span>
      <AutomationRunsDialog automationId={automation.id} name={automation.name} />
    </div> : <span className="text-xs text-muted-foreground">还没有运行。</span>}
  </article>;
}

/** Every automation in the organization: who owns it, whether it runs, and administrator controls. */
export function AutomationAdminSettings() {
  const automations = useQuery({ queryKey: ["adminAutomations"], queryFn: api.adminAutomations, refetchInterval: 60_000 });
  const [status, setStatus] = useState<StatusFilter>("all");
  const [keyword, setKeyword] = useState("");
  const items = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    return (automations.data ?? []).filter((automation) => matchesStatus(automation, status)
      && (!needle || automation.name.toLowerCase().includes(needle) || automation.owner.name.toLowerCase().includes(needle)));
  }, [automations.data, keyword, status]);
  if (automations.isPending) return <LoadingPanel rows={4} />;
  if (automations.isError) return <ErrorPanel error={automations.error} onRetry={() => automations.refetch()} title="无法加载自动化" />;
  return <section aria-labelledby="automation-admin-title" className="administration-surface">
    <header className="administration-surface__header">
      <div className="administration-surface__heading">
        <h2 id="automation-admin-title">自动化</h2>
        <p>成员自动化与项目管理检查都以创建者本人的身份和权限运行。谁能创建成员自动化，由「访问授权」中的“创建自动化”能力决定（默认团队负责人与项目负责人）。</p>
      </div>
    </header>
    <Tabs className="px-4" type="line">
      <Tabs.TabPane itemKey="rules" tab={`成员自动化（${automations.data.length}）`}>
        <p className="pt-3 text-sm text-muted-foreground">每次运行前都会检查所有者是否在职、仍有“创建自动化”能力、Agent 策略允许自动化并能访问所属项目，不满足时自动暂停。</p>
        <div className="flex flex-wrap gap-2 pt-3">
          <Select onChange={(value) => setStatus(value as StatusFilter)} optionList={statusFilters} style={{ width: 150 }} value={status} />
          <Input onChange={setKeyword} placeholder="名称或所有者" showClear style={{ width: 220, maxWidth: "100%" }} value={keyword} />
        </div>
        {items.length === 0
          ? <div className="administration-surface__empty"><strong>{automations.data.length === 0 ? "还没有自动化" : "没有匹配的自动化"}</strong><p>{automations.data.length === 0 ? "成员在「自动化」页面或让 Agent 创建后会出现在这里。" : "换个筛选条件试试。"}</p></div>
          : <div className="grid gap-3 py-4">{items.map((automation) => <AutomationRow automation={automation} key={automation.id} />)}</div>}
      </Tabs.TabPane>
      <Tabs.TabPane itemKey="management" tab="项目管理检查">
        <div className="py-3"><ManagementPolicyAdmin /></div>
      </Tabs.TabPane>
    </Tabs>
  </section>;
}
