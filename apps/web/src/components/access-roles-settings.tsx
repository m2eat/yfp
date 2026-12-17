import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconDelete, IconEditStroked, IconPlus, IconSearch } from "@douyinfe/semi-icons";
import { Banner, Button, Checkbox, Form, Input, Modal, Pagination, Select, Tag, Toast, Tooltip } from "@douyinfe/semi-ui";
import { accessCapabilityLabels, type AccessCapability, type AccessRoleSource, type AccessRoleView, type AgentPolicyView, type AuthorizationRoleAction } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { ApiClientError, api } from "@/lib/api";
import { resourceTypeLabel } from "@/lib/audit-labels";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import { PolicyDialog, PolicySummary, ResetButton } from "@/components/agent-policy-settings";
import "@/components/access-roles-settings.css";

const capabilities = Object.keys(accessCapabilityLabels) as AccessCapability[];
const sourceLabels: Record<AccessRoleSource, { label: string; color: "blue" | "green" | "grey" | "violet" }> = {
  grant: { label: "授权获得", color: "blue" },
  derived: { label: "随组织资料", color: "green" },
  baseline: { label: "全员", color: "grey" },
  custom: { label: "自定义", color: "violet" },
};
const dialogWidth = "min(560px, calc(100vw - 32px))";
const actionLabels: Record<AuthorizationRoleAction, string> = {
  manage: "管理", query: "查询全部", single: "读取", write: "修改", reference: "引用", history: "查看历史",
};

/** Where a grant-held role applies and what it allows there, e.g. "项目内：查询全部、读取、修改". */
function grantText(grant: NonNullable<AccessRoleView["grant"]>) {
  return `${resourceTypeLabel(grant.resourceType)}内：${grant.actions.map((action) => actionLabels[action]).join("、")}`;
}

function errorText(error: unknown, fallback: string) {
  if (error instanceof ApiClientError && error.status === 409) return `${error.message}`;
  return error instanceof Error ? error.message : fallback;
}

function useRoleKeys() {
  const { session } = useWorkspace();
  return ["accessRoles", session.tenant.id] as const;
}

/** Capability checkboxes for one role; changes save immediately. */
function CapabilityCell({ role, capability }: { role: AccessRoleView; capability: AccessCapability }) {
  const { refreshSession, session } = useWorkspace();
  const queryClient = useQueryClient();
  const key = useRoleKeys();
  const save = useMutation({
    mutationFn: (next: AccessCapability[]) => api.updateAccessRole(role.key, session.csrfToken, { version: role.version, capabilities: next }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: key });
      await refreshSession();
    },
    onError: (error) => Toast.error(errorText(error, "保存失败")),
  });
  const checked = role.capabilities.includes(capability);
  return <Checkbox
    aria-label={`${role.name}：${accessCapabilityLabels[capability].name}`}
    checked={checked}
    disabled={!role.editable || role.archived || save.isPending}
    onChange={(event) => save.mutate(event.target.checked ? [...role.capabilities, capability] : role.capabilities.filter((item) => item !== capability))}
  />;
}

function CustomRoleDialog({ role }: { role?: AccessRoleView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const key = useRoleKeys();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (values: { name?: string; description?: string; capabilities?: AccessCapability[]; archived?: boolean }) => {
      const input = { name: String(values.name ?? "").trim(), description: String(values.description ?? "").trim(), capabilities: values.capabilities ?? [] };
      return role
        ? api.updateAccessRole(role.key, session.csrfToken, { ...input, archived: Boolean(values.archived), version: role.version })
        : api.createAccessRole(session.csrfToken, input);
    },
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: key });
      setOpen(false);
      Toast.success(role ? `已更新角色“${saved.name}”` : `已创建角色“${saved.name}”`);
    },
    onError: (error) => setFormError(errorText(error, "保存角色失败")),
  });
  return <>
    {role
      ? <Button aria-label={`编辑 ${role.name}`} icon={<IconEditStroked />} onClick={() => { setFormError(null); setOpen(true); }} size="small" theme="borderless" type="tertiary" />
      : <Button icon={<IconPlus />} onClick={() => { setFormError(null); setOpen(true); }} theme="solid">新建角色</Button>}
    <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) setOpen(false); }} title={role ? `编辑角色 ${role.name}` : "新建角色"} visible={open} width={dialogWidth}>
      <div className="administration-dialog">
        <p className="administration-dialog__intro">自定义角色用于给特定人员开通跨模块能力，如 HRBP 查看全员组织资料。项目、工作项和报告内容仍按各自授权决定。</p>
        <Form
          autoScrollToError
          className="administration-dialog__form"
          initValues={{ name: role?.name ?? "", description: role?.description ?? "", capabilities: role?.capabilities ?? [], archived: role?.archived ?? false }}
          key={`${role?.version ?? "new"}:${open ? "open" : "closed"}`}
          onSubmit={(values) => { setFormError(null); save.mutate(values); }}
          onSubmitFail={focusFirstInvalidField}
        >
          <Form.Input field="name" label="角色名称" maxLength={40} rules={[{ message: "请输入角色名称。", required: true }]} />
          <Form.TextArea field="description" label="说明" maxLength={300} rows={2} />
          <Form.CheckboxGroup field="capabilities" label="能力" options={capabilities.map((capability) => ({ label: accessCapabilityLabels[capability].name, value: capability }))} />
          {role ? <Form.Switch extraText="停用后该角色的能力立即失效，成员名单保留。" field="archived" label="停用" /> : null}
          {formError ? <Banner bordered description={formError} fullMode={false} title="无法保存角色" type="danger" /> : null}
          <div className="administration-dialog__actions">
            <Button disabled={save.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button>
            <Button disabled={save.isPending} htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
          </div>
        </Form>
      </div>
    </Modal>
  </>;
}

/** Who holds a role; members of custom roles can be added or removed here. */
const HOLDERS_PER_PAGE = 20;

function RoleHoldersDialog({ role }: { role: AccessRoleView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const roleKey = useRoleKeys();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<{ id: string; name: string }[]>([]);
  const [holderQuery, setHolderQuery] = useState("");
  const [holderPage, setHolderPage] = useState(1);
  const holdersKey = ["accessRoleHolders", role.key];
  const holders = useQuery({ queryKey: holdersKey, queryFn: () => api.accessRoleHolders(role.key), enabled: open });
  const people = useQuery({ queryKey: ["adminPeopleRoleSearch", query], queryFn: () => api.adminPeople(1, query), enabled: open && role.source === "custom" });
  const refresh = async () => {
    await Promise.all([queryClient.invalidateQueries({ queryKey: holdersKey }), queryClient.invalidateQueries({ queryKey: roleKey })]);
  };
  const add = useMutation({
    mutationFn: async (people: { id: string; name: string }[]) => {
      const failed: { person: { id: string; name: string }; error: unknown }[] = [];
      for (const person of people) {
        try {
          await api.addAccessRoleMember(role.key, session.csrfToken, person.id);
        } catch (error) {
          failed.push({ person, error });
        }
      }
      return { added: people.length - failed.length, failed };
    },
    onSuccess: async ({ added, failed }) => {
      setCandidates(failed.map(item => item.person));
      if (added > 0) {
        await refresh();
        Toast.success(`已添加 ${added} 位持有人`);
      }
      for (const item of failed) Toast.error(`${item.person.name}：${errorText(item.error, "添加失败")}`);
    },
  });
  const remove = useMutation({
    mutationFn: (personId: string) => api.removeAccessRoleMember(role.key, personId, session.csrfToken),
    onSuccess: refresh,
    onError: (error) => Toast.error(errorText(error, "移除失败")),
  });
  const holderIds = new Set((holders.data ?? []).map((holder) => holder.personId));
  const searchable = (people.data?.items ?? []).filter((person) => person.active && !holderIds.has(person.id)).map((person) => ({ id: person.id, name: person.name }));
  const holderNeedle = holderQuery.trim().toLowerCase();
  const filteredHolders = (holders.data ?? []).filter(holder => !holderNeedle || holder.name.toLowerCase().includes(holderNeedle) || holder.scopes.join(" ").toLowerCase().includes(holderNeedle));
  const holderCurrentPage = Math.min(holderPage, Math.max(1, Math.ceil(filteredHolders.length / HOLDERS_PER_PAGE)));
  const pagedHolders = filteredHolders.slice((holderCurrentPage - 1) * HOLDERS_PER_PAGE, holderCurrentPage * HOLDERS_PER_PAGE);
  const how = role.source === "derived"
    ? "该角色随组织资料自动获得（飞书部门负责人、团队负责人），请在对应资料中调整。"
    : role.source === "grant"
      ? "该角色随授权获得，请在下方授权记录对应的项目、报告设置或组织管理员入口调整。"
      : role.source === "baseline" ? "所有在职人员都拥有该角色。" : "可直接添加或移除成员。";
  return <>
    <Button onClick={() => { setCandidates([]); setOpen(true); }} size="small" theme="borderless">{role.holderCount} 人</Button>
    <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={() => setOpen(false)} title={`${role.name} · 持有人`} visible={open} width={dialogWidth}>
      <div className="access-holders">
        <p className="administration-dialog__intro">{how}</p>
        {role.source === "custom" && !role.archived ? <div className="access-holders__add">
          <Select
            filter
            multiple
            maxTagCount={3}
            onChange={(value) => {
              const ids = Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
              const known = new Map([...candidates, ...searchable].map((person) => [person.id, person]));
              setCandidates(ids.flatMap((id) => known.has(id) ? [known.get(id) as { id: string; name: string }] : []));
            }}
            onSearch={setQuery}
            optionList={[...candidates.filter((person) => !searchable.some((item) => item.id === person.id)), ...searchable].map((person) => ({ label: person.name, value: person.id }))}
            placeholder="搜索并选择人员（可多选）"
            style={{ flex: 1 }}
            value={candidates.map((person) => person.id)}
          />
          <Button disabled={candidates.length === 0 || add.isPending} loading={add.isPending} onClick={() => add.mutate(candidates)} theme="solid">{candidates.length > 1 ? `添加 ${candidates.length} 人` : "添加"}</Button>
        </div> : null}
        {(holders.data ?? []).length > HOLDERS_PER_PAGE ? <Input aria-label="搜索持有人" onChange={value => { setHolderQuery(value); setHolderPage(1); }} placeholder="搜索持有人或范围" prefix={<IconSearch />} showClear value={holderQuery} /> : null}
        {holders.isPending ? <LoadingPanel rows={2} /> : (holders.data ?? []).length === 0 ? <p className="access-holders__empty">暂无持有人</p> : filteredHolders.length === 0 ? <p className="access-holders__empty">没有匹配的持有人</p> : <ul className="access-holders__list">
          {pagedHolders.map((holder) => <li key={holder.personId}>
            <span className="access-holders__name">{holder.name}</span>
            <span className="access-holders__scopes">{holder.scopes.join("、")}</span>
            {role.source === "custom" ? <Button aria-label={`移除 ${holder.name}`} icon={<IconDelete />} loading={remove.isPending && remove.variables === holder.personId} onClick={() => remove.mutate(holder.personId)} size="small" theme="borderless" type="tertiary" /> : null}
          </li>)}
        </ul>}
        {filteredHolders.length > HOLDERS_PER_PAGE ? <Pagination className="access-holders__pagination" currentPage={holderCurrentPage} onPageChange={setHolderPage} pageSize={HOLDERS_PER_PAGE} showTotal size="small" total={filteredHolders.length} /> : null}
      </div>
    </Modal>
  </>;
}

/** The role's Agent preset, editable in place; roles without a policy entry (custom ones before setup) show none. */
function RoleAgentCell({ policy }: { policy: AgentPolicyView | undefined }) {
  if (!policy) return <span className="text-xs text-muted-foreground">—</span>;
  return <>
    <PolicySummary compact policy={policy} />
    <PolicyDialog initial={policy} subjectKey={policy.subjectKey} subjectType="role" title={policy.subjectName}
      trigger={(open) => <Button aria-label={`编辑 ${policy.subjectName} 的 Agent 策略`} icon={<IconEditStroked />} onClick={open} size="small" theme="borderless" type="tertiary" />} version={policy.version} />
    <ResetButton policy={policy} />
  </>;
}

/** Role catalog: who gets each role and which cross-cutting capabilities it switches on. */
export function AccessRolesSettings() {
  const key = useRoleKeys();
  const roles = useQuery({ queryKey: key, queryFn: api.accessRoles });
  const policies = useQuery({ queryKey: ["agentPolicies"], queryFn: api.agentPolicies });
  const policyByRole = new Map((policies.data ?? []).filter((policy) => policy.subjectType === "role").map((policy) => [policy.subjectKey, policy]));
  if (roles.isPending) return <LoadingPanel rows={4} />;
  if (roles.isError) return <ErrorPanel error={roles.error} onRetry={() => roles.refetch()} title="无法加载角色" />;
  return <section aria-labelledby="access-roles-title" className="access-roles">
    <header className="authorization-section__header">
      <div>
        <h3 id="access-roles-title">角色与能力</h3>
        <p>一个角色的全部设置都在这一行：获得方式与资源范围、Agent 档位、跨模块能力（如查看全员资料、创建自动化）。项目、工作项与报告内容仍按下方授权范围生效。能力勾选后立即保存。</p>
      </div>
      <CustomRoleDialog />
    </header>
    <div className="access-roles__table" role="table" aria-label="角色能力">
      <div className="access-roles__row access-roles__row--head" role="row">
        <span role="columnheader">角色</span>
        <span role="columnheader">持有人</span>
        <span role="columnheader">Agent</span>
        {capabilities.map((capability) => <Tooltip content={accessCapabilityLabels[capability].description} key={capability}><span className="access-roles__capability" role="columnheader">{accessCapabilityLabels[capability].name}</span></Tooltip>)}
        <span role="columnheader" />
      </div>
      {roles.data.map((role) => <div className={`access-roles__row${role.archived ? " is-archived" : ""}`} key={role.key} role="row">
        <span className="access-roles__role" role="cell">
          <strong>{role.name}</strong>
          <span className="access-roles__meta">
            <Tag color={sourceLabels[role.source].color} size="small" type="light">{sourceLabels[role.source].label}</Tag>
            {role.archived ? <Tag color="grey" size="small" type="ghost">已停用</Tag> : null}
            {!role.editable ? <span>固定拥有全部能力</span> : null}
          </span>
          {role.description ? <small>{role.description}</small> : null}
          {role.grant ? <small className="access-roles__grant">{grantText(role.grant)}</small> : null}
        </span>
        <span role="cell"><RoleHoldersDialog role={role} /></span>
        <span className="access-roles__agent" role="cell"><RoleAgentCell policy={policyByRole.get(role.key)} /></span>
        {capabilities.map((capability) => <span className="access-roles__check" key={capability} role="cell"><CapabilityCell capability={capability} role={role} /></span>)}
        <span role="cell">{role.source === "custom" ? <CustomRoleDialog role={role} /> : null}</span>
      </div>)}
    </div>
  </section>;
}
