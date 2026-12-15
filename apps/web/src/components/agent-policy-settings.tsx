import { useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconEditStroked, IconPlus, IconRefresh } from "@douyinfe/semi-icons";
import { Banner, Button, Form, Modal, Popconfirm, Radio, RadioGroup, Select, Switch, Table, Tag, Toast, Tooltip } from "@douyinfe/semi-ui";
import type { FormApi } from "@douyinfe/semi-ui/lib/es/form/interface";
import type { ColumnProps } from "@douyinfe/semi-ui/lib/es/table/interface";
import {
  agentPolicyTier, agentPolicyTierLabels, agentPolicyTiers, agentPolicyTierSettings,
  type AgentChannel, type AgentPolicySettings as PolicySettings, type AgentPolicyTier, type AgentPolicyView, type AgentRiskLevel, type AgentScopeKind,
  type AgentToolDomain, type AgentUsageRowView, type EffectiveAgentPolicyView,
} from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { api } from "@/lib/api";
import { assistantApi } from "@/lib/assistant-api";
import { formatDateTime } from "@/lib/format";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import "@/components/agent-policy-settings.css";

const scopeLabels: Record<AgentScopeKind, string> = { personal: "个人", project: "项目", team: "团队" };
const riskLabels: Record<AgentRiskLevel, string> = { read: "只读", direct: "可直接执行", confirm: "可准备待确认操作" };
const riskHints: Record<AgentRiskLevel, string> = {
  read: "只查询，不改动任何数据",
  direct: "可建、改工作项与周报草稿，执行后可撤销",
  confirm: "还可准备派单、批量修改等需他人确认的操作",
};
const channelLabels: Record<AgentChannel, string> = { web: "网页", feishu: "飞书", mcp: "外部 Agent（MCP）" };
const domainLabels: Record<AgentToolDomain, string> = { identity: "人员组织", work: "工作项", reports: "报告", management: "项目管理", feishu: "飞书存档", agent: "文件生成" };
const dialogWidth = "min(640px, calc(100vw - 32px))";

type PolicyValues = {
  enabled?: boolean; scopes?: AgentScopeKind[]; maxRisk?: AgentRiskLevel; channels?: AgentChannel[]; allowAutomation?: boolean;
  allDomains?: boolean; toolDomains?: AgentToolDomain[]; allModels?: boolean; modelIds?: string[];
  dailyRuns?: number | null; monthlyRuns?: number | null; dailyCostUsd?: number | null; monthlyCostUsd?: number | null;
};

function quota(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function quotaText(policy: PolicySettings) {
  const parts = [
    policy.dailyRuns !== null ? `每日 ${policy.dailyRuns} 次` : null,
    policy.monthlyRuns !== null ? `每月 ${policy.monthlyRuns} 次` : null,
    policy.dailyCostUsd !== null ? `每日 $${policy.dailyCostUsd}` : null,
    policy.monthlyCostUsd !== null ? `每月 $${policy.monthlyCostUsd}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "不限";
}

const tierHints: Record<AgentPolicyTier | "custom", string> = {
  off: "不能使用 Agent。",
  basic: "可查询，并直接执行可撤销的操作（建、改工作项与周报草稿）；不能准备需确认的操作，不能建自动化。",
  full: "还可以准备派单、批量修改等需确认的操作，并可创建自动化。",
  custom: "操作级别、渠道、模型或工具领域与预设不同，详见高级设置。",
};

/** The preset the form's values match. */
function tierOf(values: PolicyValues): AgentPolicyTier | "custom" {
  return agentPolicyTier({
    enabled: Boolean(values.enabled), maxRisk: values.maxRisk ?? "read", channels: values.channels ?? [], allowAutomation: Boolean(values.allowAutomation),
    modelIds: values.allModels ? [] : values.modelIds ?? [], toolDomains: values.allDomains ? [] : values.toolDomains ?? [],
  });
}

export function PolicySummary({ policy, compact = false }: { policy: PolicySettings; compact?: boolean }) {
  if (!policy.enabled) return <Tag color="grey" size="small">已关闭</Tag>;
  const tier = agentPolicyTier(policy);
  if (compact) {
    return <Tooltip content={<PolicySummary policy={policy} />}>
      <span className="agent-policy__compact"><Tag color={tier === "custom" ? "orange" : "green"} size="small">{agentPolicyTierLabels[tier]}</Tag>{policy.scopes.map((scope) => scopeLabels[scope]).join("、")}</span>
    </Tooltip>;
  }
  return <div className="agent-policy__summary">
    <span><Tag color={tier === "custom" ? "orange" : "green"} size="small">{agentPolicyTierLabels[tier]}</Tag>{policy.scopes.map((scope) => scopeLabels[scope]).join("、")}范围</span>
    <span>{riskLabels[policy.maxRisk]} · {policy.channels.map((channel) => channelLabels[channel]).join("、") || "无渠道"}</span>
    <span className="agent-policy__muted">配额：{quotaText(policy)}{policy.modelIds.length > 0 ? ` · 限 ${policy.modelIds.length} 个模型` : ""}{policy.toolDomains.length > 0 ? ` · 仅${policy.toolDomains.map((domain) => domainLabels[domain]).join("、")}` : ""}</span>
  </div>;
}

/** Edits the policy of a role or a person; the initial values are the current (or inherited) policy. */
export function PolicyDialog({ subjectType, subjectKey, title, initial, version, trigger }: {
  subjectType: "role" | "person"; subjectKey: string; title: string; initial: PolicySettings; version: number; trigger: (open: () => void) => ReactNode;
}) {
  const { refreshSession, session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const formApi = useRef<FormApi<PolicyValues> | null>(null);
  const models = useQuery({ queryKey: ["assistant", "models"], queryFn: assistantApi.models, enabled: open });
  const applyTier = (tier: AgentPolicyTier | "custom") => {
    if (tier === "custom") { setAdvanced(true); return; }
    const preset = agentPolicyTierSettings[tier];
    const api = formApi.current;
    if (!api) return;
    api.setValues({ ...api.getValues(), ...preset, allModels: true, modelIds: [], allDomains: true, toolDomains: [] }, { isOverride: true });
  };
  const save = useMutation({
    mutationFn: (values: PolicyValues) => api.setAgentPolicy(subjectType, subjectKey, session.csrfToken, {
      version,
      enabled: Boolean(values.enabled),
      scopes: values.scopes?.length ? values.scopes : ["personal"],
      maxRisk: values.maxRisk ?? "read",
      channels: values.channels ?? [],
      allowAutomation: Boolean(values.allowAutomation),
      toolDomains: values.allDomains ? [] : values.toolDomains ?? [],
      modelIds: values.allModels ? [] : values.modelIds ?? [],
      dailyRuns: quota(values.dailyRuns),
      monthlyRuns: quota(values.monthlyRuns),
      dailyCostUsd: quota(values.dailyCostUsd),
      monthlyCostUsd: quota(values.monthlyCostUsd),
    }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["agentPolicies"] });
      await queryClient.invalidateQueries({ queryKey: ["agentPolicyEffective"] });
      await refreshSession();
      setOpen(false);
      Toast.success(`已保存“${title}”的 Agent 策略`);
    },
    onError: (error) => setFormError(error instanceof Error ? error.message : "保存失败"),
  });
  return <>
    {trigger(() => { setFormError(null); setAdvanced(agentPolicyTier(initial) === "custom"); setOpen(true); })}
    <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) setOpen(false); }} title={`Agent 策略 · ${title}`} visible={open} width={dialogWidth}>
      <div className="administration-dialog">
        <p className="administration-dialog__intro">{subjectType === "person"
          ? "个人例外会完全替代此人所有角色的策略合并结果。"
          : "持有多个角色的人按最宽松的组合生效：任一角色开启即开启，配额取最大值。"} Agent 始终以本人权限代执行，策略只会收窄，不会扩大业务权限。</p>
        <Form<PolicyValues>
          className="administration-dialog__form"
          getFormApi={(api) => { formApi.current = api; }}
          initValues={{
            ...initial,
            allDomains: initial.toolDomains.length === 0,
            allModels: initial.modelIds.length === 0,
          }}
          key={`${subjectKey}:${version}:${open ? "open" : "closed"}`}
          onSubmit={(values) => { setFormError(null); save.mutate(values); }}
          onSubmitFail={focusFirstInvalidField}
        >
          {({ formState }) => {
            const values = formState.values ?? {};
            const tier = tierOf(values);
            return <>
            <div className="agent-policy__tier">
              <span className="agent-policy__tier-label">档位</span>
              <RadioGroup aria-label="Agent 档位" onChange={(event) => applyTier(event.target.value as AgentPolicyTier | "custom")} type="button" value={tier}>
                {[...agentPolicyTiers, "custom" as const].map((value) => <Radio key={value} value={value}>{agentPolicyTierLabels[value]}</Radio>)}
              </RadioGroup>
              <p className="agent-policy__muted">{tierHints[tier]}{tier === "off" ? " 首页改为“我的工作”，飞书机器人回复未开通。" : ""}</p>
            </div>
            {values.enabled ? <>
              <Form.CheckboxGroup direction="horizontal" field="scopes" label="可用范围" options={(Object.keys(scopeLabels) as AgentScopeKind[]).map((value) => ({ label: scopeLabels[value], value }))} rules={[{ required: true, message: "至少选择一个范围。" }]} />
              <div className="agent-policy__grid">
                <Form.InputNumber field="dailyCostUsd" label="每日费用上限（美元）" min={0.01} placeholder="不限" step={0.5} />
                <Form.InputNumber field="monthlyCostUsd" label="每月费用上限（美元）" min={0.01} placeholder="不限" step={1} />
              </div>
              <Button className="agent-policy__advanced-toggle" onClick={() => setAdvanced((current) => !current)} size="small" theme="borderless">{advanced ? "收起高级设置" : "高级设置"}</Button>
              <div hidden={!advanced}>
                <div className="agent-policy__grid">
                  <Form.InputNumber field="dailyRuns" label="每日次数上限" min={1} placeholder="不限" />
                  <Form.InputNumber field="monthlyRuns" label="每月次数上限" min={1} placeholder="不限" />
                </div>
                <Form.RadioGroup direction="vertical" field="maxRisk" label="最高操作级别" options={(Object.keys(riskLabels) as AgentRiskLevel[]).map((value) => ({ label: `${riskLabels[value]}（${riskHints[value]}）`, value }))} />
                <Form.CheckboxGroup direction="horizontal" field="channels" label="使用渠道" options={(Object.keys(channelLabels) as AgentChannel[]).map((value) => ({ label: channelLabels[value], value }))} />
                <Form.Switch field="allModels" label="可用全部模型" />
                {!values.allModels ? <Form.Select field="modelIds" filter label="可用模型" loading={models.isPending} multiple optionList={(models.data ?? []).map((model) => ({ label: `${model.providerName} · ${model.name}`, value: model.id }))} placeholder="选择允许的模型" rules={[{ required: true, message: "至少选择一个模型，或打开“可用全部模型”。" }]} style={{ width: "100%" }} /> : null}
                <Form.Switch field="allDomains" label="可用全部工具领域" />
                {!values.allDomains ? <Form.CheckboxGroup direction="horizontal" field="toolDomains" label="工具领域" options={(Object.keys(domainLabels) as AgentToolDomain[]).map((value) => ({ label: domainLabels[value], value }))} /> : null}
                <Form.Switch field="allowAutomation" label="可创建自动化" />
              </div>
            </> : null}
            {formError ? <Banner bordered description={formError} fullMode={false} title="无法保存策略" type="danger" /> : null}
            <div className="administration-dialog__actions">
              <Button disabled={save.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button>
              <Button disabled={save.isPending} htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
            </div>
          </>;
          }}
        </Form>
      </div>
    </Modal>
  </>;
}

export function ResetButton({ policy }: { policy: AgentPolicyView }) {
  const { refreshSession, session } = useWorkspace();
  const queryClient = useQueryClient();
  const reset = useMutation({
    mutationFn: () => api.resetAgentPolicy(policy.subjectType, policy.subjectKey, session.csrfToken),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["agentPolicies"] });
      await refreshSession();
      Toast.success(policy.subjectType === "person" ? `已移除 ${policy.subjectName} 的个人例外` : `${policy.subjectName} 已恢复默认策略`);
    },
    onError: (error) => Toast.error(error instanceof Error ? error.message : "操作失败"),
  });
  if (!policy.configured) return null;
  return <Popconfirm content={policy.subjectType === "person" ? "此人将按其角色合并后的策略使用 Agent。" : "该角色将使用内置默认策略。"} onConfirm={() => reset.mutate()} title={policy.subjectType === "person" ? "移除个人例外？" : "恢复默认策略？"}>
    <Button aria-label="恢复" icon={<IconRefresh />} loading={reset.isPending} size="small" theme="borderless" type="tertiary" />
  </Popconfirm>;
}

/** Picks a person, then opens the editor prefilled with their current effective policy. */
function AddPersonOverride({ existing }: { existing: Set<string> }) {
  const [query, setQuery] = useState("");
  const [personId, setPersonId] = useState<string | null>(null);
  const people = useQuery({ queryKey: ["adminPeopleAgentPolicy", query], queryFn: () => api.adminPeople(1, query) });
  const effective = useQuery({ queryKey: ["agentPolicyEffective", personId], queryFn: () => api.effectiveAgentPolicy(personId!), enabled: Boolean(personId) });
  const person = people.data?.items.find((candidate) => candidate.id === personId);
  return <div className="agent-policy__add">
    <Select
      filter
      onChange={(value) => setPersonId(typeof value === "string" ? value : null)}
      onSearch={setQuery}
      optionList={(people.data?.items ?? []).filter((candidate) => candidate.active && !existing.has(candidate.id)).map((candidate) => ({ label: candidate.name, value: candidate.id }))}
      placeholder="选择人员添加例外"
      style={{ width: 220 }}
      value={personId ?? undefined}
    />
    {personId && effective.data && person
      ? <PolicyDialog initial={effective.data} subjectKey={personId} subjectType="person" title={person.name} trigger={(open) => <Button icon={<IconPlus />} onClick={open} theme="solid">设置例外</Button>} version={0} />
      : <Button disabled icon={<IconPlus />} theme="solid">设置例外</Button>}
  </div>;
}

function EffectivePreview() {
  const [query, setQuery] = useState("");
  const [personId, setPersonId] = useState<string | null>(null);
  const people = useQuery({ queryKey: ["adminPeopleAgentPreview", query], queryFn: () => api.adminPeople(1, query) });
  const effective = useQuery({ queryKey: ["agentPolicyEffective", personId], queryFn: () => api.effectiveAgentPolicy(personId!), enabled: Boolean(personId) });
  const policy: EffectiveAgentPolicyView | undefined = effective.data;
  return <section className="agent-policy__section" aria-labelledby="agent-policy-preview-title">
    <header className="authorization-section__header">
      <div><h3 id="agent-policy-preview-title">查看生效策略</h3><p>按角色合并（或个人例外）后的实际策略，以及本人今日、本月用量。</p></div>
      <Select filter onChange={(value) => setPersonId(typeof value === "string" ? value : null)} onSearch={setQuery} optionList={(people.data?.items ?? []).map((candidate) => ({ label: candidate.name, value: candidate.id }))} placeholder="选择人员" style={{ width: 220 }} value={personId ?? undefined} />
    </header>
    {policy ? <div className="agent-policy__preview">
      <PolicySummary policy={policy} />
      <p className="agent-policy__muted">来源：{policy.source.kind === "person" ? "个人例外" : policy.source.roles.map((role) => role.name).join("、") || "无开启的角色"}</p>
      <p className="agent-policy__muted">用量：今日 {policy.usage.todayRuns} 次 / ${policy.usage.todayCostUsd.toFixed(2)}，本月 {policy.usage.monthRuns} 次 / ${policy.usage.monthCostUsd.toFixed(2)}</p>
      {policy.blockedReason ? <Banner bordered closeIcon={null} description={policy.blockedReason} fullMode={false} type="warning" /> : null}
    </div> : null}
  </section>;
}

/** The organization-wide switch: off stops every Agent conversation, MCP call and Agent automation. */
function OrganizationSwitch() {
  const { refreshSession, session } = useWorkspace();
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ["agentOrganization"], queryFn: api.agentOrganization });
  const save = useMutation({
    mutationFn: (enabled: boolean) => api.setAgentOrganization(session.csrfToken, { enabled }),
    onSuccess: async (result) => {
      queryClient.setQueryData(["agentOrganization"], result);
      await queryClient.invalidateQueries({ queryKey: ["agentPolicyEffective"] });
      await refreshSession();
      Toast.success(result.enabled ? "已恢复全组织 Agent" : "已暂停全组织 Agent");
    },
    onError: (error) => Toast.error(error instanceof Error ? error.message : "保存失败"),
  });
  const enabled = settings.data?.enabled ?? true;
  return <section className="agent-policy__section" aria-labelledby="agent-organization-title">
    <header className="authorization-section__header">
      <div><h3 id="agent-organization-title">全组织开关</h3><p>关闭后所有人都不能使用 Agent（网页、飞书、外部 Agent 与 Agent 自动化），角色和个人策略保留，重新开启后恢复。</p></div>
      {enabled
        ? <Popconfirm content="所有人将立即无法发起新的 Agent 对话或调用。" onConfirm={() => save.mutate(false)} title="暂停全组织 Agent？">
          <Switch aria-label="全组织 Agent" checked disabled={settings.isPending} loading={save.isPending} />
        </Popconfirm>
        : <Switch aria-label="全组织 Agent" checked={false} loading={save.isPending} onChange={() => save.mutate(true)} />}
    </header>
    {!enabled ? <Banner bordered closeIcon={null} description="全组织 Agent 已暂停，下面的策略暂不生效。" fullMode={false} type="warning" /> : null}
  </section>;
}

function UsageSection() {
  const usage = useQuery({ queryKey: ["agentUsage"], queryFn: api.agentUsage });
  const columns: ColumnProps<AgentUsageRowView>[] = [
    { dataIndex: "name", title: "人员" },
    { dataIndex: "runs", title: "本月对话次数", width: 140 },
    { dataIndex: "costUsd", render: (value: number) => `$${value.toFixed(2)}`, title: "本月费用", width: 120 },
    { dataIndex: "lastRunAt", render: (value: string | null) => value ? formatDateTime(value) : "—", title: "最近使用", width: 180 },
  ];
  return <section className="agent-policy__section" aria-labelledby="agent-usage-title">
    <header className="authorization-section__header"><div><h3 id="agent-usage-title">本月用量</h3><p>按租户时区自然月统计；费用来自模型价格估算，后台任务只计费用不计次数。</p></div></header>
    {usage.isPending ? <LoadingPanel rows={2} /> : usage.isError ? <ErrorPanel error={usage.error} onRetry={() => usage.refetch()} title="无法加载用量" /> : usage.data.length === 0
      ? <p className="agent-policy__muted">本月还没有人使用 Agent。</p>
      : <Table scroll={{ x: 720 }} columns={columns} dataSource={usage.data} pagination={false} rowKey="personId" size="small" />}
  </section>;
}

export function AgentPolicySettings() {
  const policies = useQuery({ queryKey: ["agentPolicies"], queryFn: api.agentPolicies });
  const roleColumns = useMemo<ColumnProps<AgentPolicyView>[]>(() => [
    {
      dataIndex: "subjectName",
      render: (name: string, policy) => <div className="agent-policy__name"><strong>{name}</strong>{policy.configured ? <Tag color="blue" size="small" type="ghost">已自定义</Tag> : <Tag color="grey" size="small" type="ghost">默认</Tag>}</div>,
      title: "角色",
      width: 200,
    },
    { render: (_value: unknown, policy) => <PolicySummary policy={policy} />, title: "策略" },
    {
      align: "right",
      render: (_value: unknown, policy) => <div className="agent-policy__actions">
        <PolicyDialog initial={policy} subjectKey={policy.subjectKey} subjectType="role" title={policy.subjectName} trigger={(open) => <Button aria-label={`编辑 ${policy.subjectName}`} icon={<IconEditStroked />} onClick={open} size="small" theme="borderless" type="tertiary" />} version={policy.version} />
        <ResetButton policy={policy} />
      </div>,
      title: "",
      width: 96,
    },
  ], []);
  const personColumns = useMemo<ColumnProps<AgentPolicyView>[]>(() => [
    { dataIndex: "subjectName", render: (name: string) => <strong>{name}</strong>, title: "人员", width: 200 },
    { render: (_value: unknown, policy) => <PolicySummary policy={policy} />, title: "策略" },
    {
      align: "right",
      render: (_value: unknown, policy) => <div className="agent-policy__actions">
        <PolicyDialog initial={policy} subjectKey={policy.subjectKey} subjectType="person" title={policy.subjectName} trigger={(open) => <Button aria-label={`编辑 ${policy.subjectName}`} icon={<IconEditStroked />} onClick={open} size="small" theme="borderless" type="tertiary" />} version={policy.version} />
        <ResetButton policy={policy} />
      </div>,
      title: "",
      width: 96,
    },
  ], []);
  if (policies.isPending) return <LoadingPanel rows={5} />;
  if (policies.isError) return <ErrorPanel error={policies.error} onRetry={() => policies.refetch()} title="无法加载 Agent 策略" />;
  const roles = policies.data.filter((policy) => policy.subjectType === "role");
  const persons = policies.data.filter((policy) => policy.subjectType === "person");
  return <section aria-labelledby="agent-policy-title" className="administration-surface agent-policy">
    <header className="administration-surface__header">
      <div className="administration-surface__heading">
        <h2 id="agent-policy-title">使用规则</h2>
        <p>每个角色选一个档位（关闭 / 基础 / 完整），再定可用范围和费用上限；渠道、模型、工具领域等放在高级设置。普通员工默认是“基础”档、只在个人范围使用，并有每日次数和每日、每月费用上限。</p>
      </div>
    </header>
    <OrganizationSwitch />
    <section className="agent-policy__section" aria-labelledby="agent-policy-roles-title">
      <header className="authorization-section__header"><div><h3 id="agent-policy-roles-title">默认档位</h3><p>“全员”的档位是每个在职人员的起点；其他角色的档位在「访问授权」的角色表里与能力一起设置。持有多个角色的人按最宽松的组合生效。</p></div></header>
      <Table scroll={{ x: 720 }} columns={roleColumns} dataSource={roles.filter((policy) => policy.subjectKey === "identity.everyone")} pagination={false} rowKey="subjectKey" />
    </section>
    <section className="agent-policy__section" aria-labelledby="agent-policy-persons-title">
      <header className="authorization-section__header">
        <div><h3 id="agent-policy-persons-title">个人例外</h3><p>为个别人员单独开通、关闭或调整配额。</p></div>
        <AddPersonOverride existing={new Set(persons.map((policy) => policy.subjectKey))} />
      </header>
      {persons.length === 0 ? <p className="agent-policy__muted">暂无个人例外。</p> : <Table scroll={{ x: 720 }} columns={personColumns} dataSource={persons} pagination={false} rowKey="subjectKey" />}
    </section>
    <EffectivePreview />
    <UsageSection />
  </section>;
}
