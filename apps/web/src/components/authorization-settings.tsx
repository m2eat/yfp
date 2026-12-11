import { resourceTypeLabel } from "@/lib/audit-labels";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Form, Input, Modal, Table, Tag, Toast } from "@douyinfe/semi-ui";
import type { ColumnProps } from "@douyinfe/semi-ui/lib/es/table/interface";
import type { AuthorizationCommand, AuthorizationGrantView, AuthorizationOverview } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { AccessRolesSettings } from "@/components/access-roles-settings";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { ApiClientError, api } from "@/lib/api";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import { formatDateTime } from "@/lib/format";

import "@/components/authorization-settings.css";
const compactModalWidth = "min(560px, calc(100vw - 32px))";
const directoryPageSize = 25;

type OrganizationRoleValues = { personId?: string };

const grantStatus = {
  current: { color: "green", label: "当前" },
  scheduled: { color: "blue", label: "计划生效" },
  historical: { color: "grey", label: "历史" },
  expired: { color: "orange", label: "已过期" },
  inactive: { color: "grey", label: "人员已停用" },
} as const;


function commandError(error: unknown, fallback: string) {
  if (error instanceof ApiClientError && error.status === 409) {
    return `版本冲突：${error.message}。请刷新后核对当前授权范围再重试。`;
  }
  return error instanceof Error ? error.message : fallback;
}

function GrantStatus({ status }: { status: AuthorizationGrantView["status"] }) {
  const detail = grantStatus[status];
  return <Tag color={detail.color} size="small" type={status === "current" ? "light" : "ghost"}>{detail.label}</Tag>;
}

function OrganizationRoleDialog({ overview, onAuthorizationChanged }: {
  overview: AuthorizationOverview;
  onAuthorizationChanged: () => Promise<void>;
}) {
  const { session } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [formError, setFormError] = useState<string | null>(null);
  const directory = useQuery({
    queryKey: ["adminPeople", session.tenant.id, session.person.id, page, search],
    queryFn: () => api.adminPeople(page, search),
    enabled: open,
  });
  const organizationAdmins = useMemo(() => new Set(overview.grants
    .filter(grant => grant.resourceType === "identity.organization" && grant.roleKey === "identity.organization-admin" && (grant.status === "current" || grant.status === "inactive"))
    .map(grant => grant.personId)), [overview.grants]);
  const command = useMutation({
    mutationFn: (input: AuthorizationCommand) => api.authorizationCommand(session.csrfToken, input),
  });

  function submit(values: OrganizationRoleValues) {
    const person = (directory.data?.items ?? []).find(candidate => candidate.id === values.personId) ?? null;
    if (!person) {
      setFormError("请选择当前页中的组织成员。");
      return;
    }
    const enabled = !organizationAdmins.has(person.id);
    if (enabled && !person.active) {
      setFormError("已停用人员不能授予组织管理员。请先在人员目录恢复在职状态。");
      return;
    }
    setFormError(null);
    command.mutate({ kind: "organization", personId: person.id, enabled, expectedVersion: person.rowVersion }, {
      onSuccess: async () => {
        await onAuthorizationChanged();
        setOpen(false);
        Toast.success(enabled ? `已授予 ${person.name} 组织管理员` : `已撤销 ${person.name} 的组织管理员`);
      },
      onError: error => setFormError(commandError(error, "无法更新组织管理员")),
    });
  }

  return <>
    <Button onClick={() => { setFormError(null); setSearch(""); setPage(1); setOpen(true); }} theme="solid">管理组织管理员</Button>
    <Modal bodyStyle={modalBodyStyle} centered closable={!command.isPending} footer={null} maskClosable={!command.isPending} onCancel={() => { if (!command.isPending) setOpen(false); }} title="管理组织管理员" visible={open} width={compactModalWidth}>
      <div className="authorization-dialog">
        <p>仅在此处授予或撤销组织后台管理资格；选择标注「已配置组织管理员」的人员将撤销，其他在职人员将授予。组织管理员不会自动获得项目工作项、团队报告或任何业务内容的阅读权限。</p>
        <Input aria-label="搜索组织成员" disabled={command.isPending} onChange={value => { setSearch(value); setPage(1); setFormError(null); }} placeholder="按姓名、职位或技能搜索" showClear value={search} />
        {directory.isError ? <Banner bordered description={commandError(directory.error, "无法读取人员目录")} fullMode={false} title="无法选择人员" type="danger" /> : null}
        {directory.isPending || directory.isFetching ? <p className="authorization-dialog__state">正在加载组织成员…</p> : <Form<OrganizationRoleValues> autoScrollToError initValues={{ personId: undefined }} key={`${page}:${search}:${overview.authorizationVersion}:${open ? "open" : "closed"}`} onSubmit={submit} onSubmitFail={focusFirstInvalidField}>
          <Form.Select
            field="personId"
            label="组织成员"
            optionList={(directory.data?.items ?? []).map(person => ({
              label: `${person.name}${person.jobTitle ? ` · ${person.jobTitle}` : ""}${organizationAdmins.has(person.id) ? " · 已配置组织管理员" : ""}${person.active ? "" : " · 已停用"}`,
              value: person.id,
            }))}
            placeholder="选择成员"
            rules={[{ message: "请选择组织成员。", required: true }]}
          />
          <div className="authorization-dialog__pagination">
            <Button disabled={page === 1 || command.isPending} onClick={() => setPage(current => current - 1)} size="small" theme="outline">上一页</Button>
            <span>第 {page} 页 · 共 {directory.data?.total ?? 0} 位成员</span>
            <Button disabled={page * directoryPageSize >= (directory.data?.total ?? 0) || command.isPending} onClick={() => setPage(current => current + 1)} size="small" theme="outline">下一页</Button>
          </div>
          {formError ? <Banner bordered description={formError} fullMode={false} title="授权未更新" type="danger" /> : null}
          <div className="authorization-dialog__actions">
            <Button disabled={command.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button>
            <Button disabled={command.isPending || (directory.data?.items.length ?? 0) === 0} htmlType="submit" loading={command.isPending} theme="solid">按所选成员更新角色</Button>
          </div>
        </Form>}
      </div>
    </Modal>
  </>;
}

function RoleCatalog({ overview }: { overview: AuthorizationOverview }) {
  return <section aria-labelledby="authorization-roles-title" className="authorization-catalog">
    <details>
      <summary id="authorization-roles-title">查看角色模板与技术策略</summary>
      <div className="authorization-section__header">
        <div>
          <h3>角色模板</h3>
          <p>模板定义最小权限和技术作用域；实际人员、角色与业务范围以上方授权记录为准。</p>
        </div>
      </div>
      <div className="authorization-catalog__grid">
        {overview.roles.map(role => <article className="authorization-role" key={role.key}>
          <div className="authorization-role__heading"><h4>{role.name}</h4><Tag color="blue" size="small" type="ghost">{role.owner}</Tag></div>
          <p>{role.description}</p>
          <dl>
            <div><dt>技术作用域</dt><dd>{role.resourceType}</dd></div>
            <div><dt>允许操作</dt><dd>{role.actions.length ? role.actions.join("、") : "无"}</dd></div>
          </dl>
        </article>)}
      </div>
    </details>
  </section>;
}

function GrantManagementLink({ grant }: { grant: AuthorizationGrantView }) {
  if (!grant.managementPath.startsWith("/")) return <span className="authorization-grant__unavailable">请联系管理员</span>;
  const label = grant.resourceType === "reports.team-policy" ? "编辑报告策略" : grant.resourceType === "work.project" ? "管理项目成员" : "在本页管理";
  return grant.resourceType === "identity.organization"
    ? <span className="authorization-grant__unavailable">在本页管理</span>
    : <Link className="authorization-grant__link" to={grant.managementPath}>{label}</Link>;
}

function GrantList({ overview }: { overview: AuthorizationOverview }) {
  const roleNames = useMemo(() => new Map(overview.roles.map(role => [role.key, role.name])), [overview.roles]);
  const columns = useMemo<ColumnProps<AuthorizationGrantView>[]>(() => [
    {
      dataIndex: "personName",
      render: (name: string, grant) => <div className="authorization-grant__person"><strong>{name}</strong><span>{roleNames.get(grant.roleKey) ?? grant.roleKey}</span></div>,
      title: "人员 / 角色",
      width: 240,
    },
    {
      dataIndex: "resourceName",
      render: (name: string, grant) => <div className="authorization-grant__scope"><strong>{name}</strong><span>{resourceTypeLabel(grant.resourceType)}{grant.scopeVersion > 0 ? ` · 策略版本 ${grant.scopeVersion}` : ""}</span>{grant.includeDescendants ? <Tag color="blue" size="small" type="ghost">包含子项目</Tag> : <span>仅当前范围</span>}</div>,
      title: "授权范围",
      width: 260,
    },
    { dataIndex: "validUntil", render: (value: string | null) => value ? formatDateTime(value) : "持续有效", title: "有效至", width: 150 },
    { dataIndex: "status", render: (status: AuthorizationGrantView["status"]) => <GrantStatus status={status} />, title: "状态", width: 105 },
    { align: "right", fixed: "right", render: (_value: unknown, grant) => <GrantManagementLink grant={grant} />, title: "管理", width: 136 },
  ], [roleNames]);

  return <section aria-labelledby="authorization-grants-title" className="authorization-grants">
    <header className="authorization-section__header">
      <div>
        <h3 id="authorization-grants-title">实际授权范围</h3>
        <p>显示当前、计划生效、历史、已过期和因人员停用而失效的真实授权。包含子项目、有效期和报告策略版本均按实际范围显示。</p>
      </div>
      <Tag color="grey" type="light">{overview.grants.length} 条授权</Tag>
    </header>
    {overview.grants.length === 0 ? <div className="authorization-grants__empty"><strong>没有可管理的授权</strong><p>组织管理员可从上方授予组织管理员；项目成员和报告管理员请通过对应的真实管理入口维护。</p></div> : <>
      <div className="authorization-grants__table hidden md:block"><Table columns={columns} dataSource={overview.grants} pagination={false} rowKey="id" scroll={{ x: 980, y: "var(--yfp-table-body-max-height)" }} /></div>
      <div className="authorization-grants__mobile-list grid gap-3 md:hidden">{overview.grants.map(grant => <article className="authorization-grant" key={grant.id}>
        <div className="authorization-grant__mobile-heading"><div><h4>{grant.personName}</h4><p>{roleNames.get(grant.roleKey) ?? grant.roleKey}</p></div><GrantStatus status={grant.status} /></div>
        <dl><div><dt>范围</dt><dd>{grant.resourceName}</dd></div><div><dt>层级</dt><dd>{grant.includeDescendants ? "包含子项目" : "仅当前范围"}</dd></div><div><dt>有效至</dt><dd>{grant.validUntil ? formatDateTime(grant.validUntil) : "持续有效"}</dd></div>{grant.scopeVersion > 0 ? <div><dt>策略版本</dt><dd>{grant.scopeVersion}</dd></div> : null}</dl>
        <GrantManagementLink grant={grant} />
      </article>)}</div>
    </>}
  </section>;
}

export function AuthorizationSettings() {
  const { refreshSession, session } = useWorkspace();
  const queryClient = useQueryClient();
  const scope = [session.tenant.id, session.person.id] as const;
  const overviewQuery = useQuery({ queryKey: ["authorization", ...scope], queryFn: api.authorizationOverview });

  async function authorizationChanged() {
    await refreshSession();
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["authorization", ...scope] }),
      queryClient.invalidateQueries({ queryKey: ["adminPeople", ...scope] }),
      queryClient.invalidateQueries({ queryKey: ["projects", ...scope] }),
      queryClient.invalidateQueries({ queryKey: ["projectMembers"] }),
      queryClient.invalidateQueries({ queryKey: ["project-member-duties"] }),
      queryClient.invalidateQueries({ queryKey: ["reports"] }),
    ]);
  }

  if (overviewQuery.isPending) return <LoadingPanel rows={6} />;
  if (overviewQuery.isError) return <ErrorPanel error={overviewQuery.error} onRetry={() => overviewQuery.refetch()} title="无法加载授权范围" />;
  const overview = overviewQuery.data;

  return <section aria-labelledby="authorization-title" className="administration-surface authorization-settings">
    <header className="administration-surface__header">
      <div className="administration-surface__heading">
        <h2 id="authorization-title">角色与授权</h2>
        <p>先核对人员实际拥有的业务范围；组织管理员只能管理后台，不自动获得项目、工作项或报告内容读取权限。</p>
      </div>
      <div className="administration-surface__header-actions"><Tag color="blue" type="light">授权版本 {overview.authorizationVersion}</Tag><OrganizationRoleDialog onAuthorizationChanged={authorizationChanged} overview={overview} /></div>
    </header>
    <AccessRolesSettings />
    <GrantList overview={overview} />
    <Banner bordered closeIcon={null} description="组织管理员只在本页授予或撤销。项目成员资格、后代项目范围和有效期请到对应项目的成员/职责页维护；报告管理员请从报告设置保存新策略版本。历史报告策略授权不会在此直接删除。" fullMode={false} title="授权按资源范围生效" type="info" />
    <RoleCatalog overview={overview} />
  </section>;
}
