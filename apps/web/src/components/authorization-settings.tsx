import { resourceTypeLabel } from "@/lib/audit-labels";
import { createContext, useContext, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Form, Input, Modal, Pagination, Radio, RadioGroup, Select, Table, Tag, Toast } from "@douyinfe/semi-ui";
import { IconChevronRight, IconSearch } from "@douyinfe/semi-icons";
import type { ColumnProps } from "@douyinfe/semi-ui/lib/es/table/interface";
import type { AuthorizationCommand, AuthorizationGrantView, AuthorizationOverview } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { AccessRolesSettings } from "@/components/access-roles-settings";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { ApiClientError, api } from "@/lib/api";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import { formatDateTime } from "@/lib/format";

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

function GrantManagementLink({ grant }: { grant: AuthorizationGrantView }) {
  if (!grant.managementPath.startsWith("/")) return <span className="authorization-grant__unavailable">请联系管理员</span>;
  const label = grant.resourceType === "reports.team-policy" ? "编辑报告策略" : grant.resourceType === "work.project" ? "管理项目成员" : "在本页管理";
  return grant.resourceType === "identity.organization"
    ? <span className="authorization-grant__unavailable">在本页管理</span>
    : <Link className="authorization-grant__link" to={grant.managementPath}>{label}</Link>;
}

type GrantGrouping = "resource" | "person" | "none";
type GrantStatusFilter = "active" | "all" | AuthorizationGrantView["status"];
type GrantGroup = { key: string; title: string; subtitle: string; grants: AuthorizationGrantView[]; manage: AuthorizationGrantView | null };

const GROUPS_PER_PAGE = 10;
const ROWS_PER_PAGE = 20;
const ROWS_PER_GROUP = 8;
const GROUPS_OPEN_BY_DEFAULT = 5;
const statusFilterOptions = [
  { value: "active", label: "当前与计划生效" },
  { value: "all", label: "全部状态" },
  ...Object.entries(grantStatus).map(([value, detail]) => ({ value, label: detail.label })),
];
const statusOrder: Record<AuthorizationGrantView["status"], number> = { current: 0, scheduled: 1, expired: 2, inactive: 3, historical: 4 };

function matchesStatus(grant: AuthorizationGrantView, filter: GrantStatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "active") return grant.status === "current" || grant.status === "scheduled";
  return grant.status === filter;
}

function groupGrants(grants: AuthorizationGrantView[], grouping: Exclude<GrantGrouping, "none">, roleName: (key: string) => string): GrantGroup[] {
  const groups = new Map<string, GrantGroup>();
  for (const grant of grants) {
    const key = grouping === "resource" ? `${grant.resourceType}:${grant.resourceId}` : grant.personId;
    let group = groups.get(key);
    if (!group) {
      group = grouping === "resource"
        ? { key, title: grant.resourceName, subtitle: resourceTypeLabel(grant.resourceType), grants: [], manage: grant }
        : { key, title: grant.personName, subtitle: "", grants: [], manage: null };
      groups.set(key, group);
    }
    group.grants.push(grant);
  }
  const list = [...groups.values()];
  for (const group of list) {
    group.grants.sort((a, b) => statusOrder[a.status] - statusOrder[b.status] || a.personName.localeCompare(b.personName, "zh-CN") || a.resourceName.localeCompare(b.resourceName, "zh-CN"));
    if (grouping === "person") group.subtitle = [...new Set(group.grants.map(grant => roleName(grant.roleKey)))].join("、");
  }
  // The organization comes first, then projects and other scopes by name.
  return list.sort((a, b) => Number(b.key.startsWith("identity.organization")) - Number(a.key.startsWith("identity.organization")) || a.title.localeCompare(b.title, "zh-CN"));
}

function GrantRows({ grants, columns, pageSize }: { grants: AuthorizationGrantView[]; columns: ColumnProps<AuthorizationGrantView>[]; pageSize: number }) {
  return <>
    <div className="authorization-grants__table hidden md:block">
      <Table columns={columns} dataSource={grants} pagination={grants.length > pageSize ? { pageSize, size: "small", showTotal: true } : false} rowKey="id" scroll={{ x: 760 }} size="small" />
    </div>
    <MobileGrantRows grants={grants} pageSize={pageSize} />
  </>;
}

function MobileGrantRows({ grants, pageSize }: { grants: AuthorizationGrantView[]; pageSize: number }) {
  const [page, setPage] = useState(1);
  const visible = grants.slice((page - 1) * pageSize, page * pageSize);
  return <div className="authorization-grants__mobile-list grid gap-2 md:hidden">
    {visible.map(grant => <MobileGrant grant={grant} key={grant.id} />)}
    {grants.length > pageSize ? <Pagination className="authorization-grants__pagination" currentPage={page} onPageChange={setPage} pageSize={pageSize} size="small" total={grants.length} /> : null}
  </div>;
}

function MobileGrant({ grant }: { grant: AuthorizationGrantView }) {
  const { roleName } = useGrantNames();
  return <article className="authorization-grant">
    <div className="authorization-grant__mobile-heading"><div><h4>{grant.personName}</h4><p>{roleName(grant.roleKey)} · {grant.resourceName}</p></div><GrantStatus status={grant.status} /></div>
    <dl><div><dt>层级</dt><dd>{grant.includeDescendants ? "包含子项目" : "仅当前范围"}</dd></div><div><dt>有效至</dt><dd>{grant.validUntil ? formatDateTime(grant.validUntil) : "持续有效"}</dd></div>{grant.scopeVersion > 0 ? <div><dt>策略版本</dt><dd>{grant.scopeVersion}</dd></div> : null}</dl>
    <GrantManagementLink grant={grant} />
  </article>;
}

const GrantNamesContext = createContext<{ roleName: (key: string) => string }>({ roleName: key => key });
function useGrantNames() { return useContext(GrantNamesContext); }

/**
 * Every real grant, grouped by the scope it covers (or by person), searchable and filtered to what is in force by
 * default. Groups page ten at a time and collapse; a group with many grants pages within itself.
 */
function GrantList({ overview }: { overview: AuthorizationOverview }) {
  const roleNames = useMemo(() => new Map(overview.roles.map(role => [role.key, role.name])), [overview.roles]);
  const names = useMemo(() => ({ roleName: (key: string) => roleNames.get(key) ?? key }), [roleNames]);
  const [query, setQuery] = useState("");
  const [grouping, setGrouping] = useState<GrantGrouping>("resource");
  const [status, setStatus] = useState<GrantStatusFilter>("active");
  const [resourceType, setResourceType] = useState<string>("all");
  const [page, setPage] = useState(1);
  // Groups the person opened or closed by hand; the rest follow the default (open only when there are few).
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const resourceTypes = useMemo(() => [...new Set(overview.grants.map(grant => grant.resourceType))], [overview.grants]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return overview.grants.filter(grant => matchesStatus(grant, status)
      && (resourceType === "all" || grant.resourceType === resourceType)
      && (!needle || [grant.personName, grant.resourceName, names.roleName(grant.roleKey)].some(text => text.toLowerCase().includes(needle))));
  }, [overview.grants, query, status, resourceType, names]);
  const groups = useMemo(() => grouping === "none" ? [] : groupGrants(filtered, grouping, names.roleName), [filtered, grouping, names]);
  const pageCount = Math.max(1, Math.ceil(groups.length / GROUPS_PER_PAGE));
  const currentPage = Math.min(page, pageCount);
  const visibleGroups = groups.slice((currentPage - 1) * GROUPS_PER_PAGE, currentPage * GROUPS_PER_PAGE);
  const reset = () => setPage(1);

  const columns = useMemo<ColumnProps<AuthorizationGrantView>[]>(() => [
    ...(grouping === "person" ? [] : [{
      dataIndex: "personName",
      render: (name: string, grant: AuthorizationGrantView) => <div className="authorization-grant__person"><strong>{name}</strong><span>{names.roleName(grant.roleKey)}</span></div>,
      title: "人员 / 角色",
      width: 200,
    }]),
    ...(grouping === "resource" ? [{
      dataIndex: "includeDescendants",
      render: (value: boolean, grant: AuthorizationGrantView) => <span className="authorization-grant__scope-cell">{value ? <Tag color="blue" size="small" type="ghost">包含子项目</Tag> : "仅当前范围"}{grant.scopeVersion > 0 ? ` · 策略版本 ${grant.scopeVersion}` : ""}</span>,
      title: "层级",
      width: 160,
    }] : [{
      dataIndex: "resourceName",
      render: (name: string, grant: AuthorizationGrantView) => <div className="authorization-grant__scope"><strong>{name}</strong><span>{grouping === "person" ? `${names.roleName(grant.roleKey)} · ` : ""}{resourceTypeLabel(grant.resourceType)}{grant.scopeVersion > 0 ? ` · 策略版本 ${grant.scopeVersion}` : ""}{grant.includeDescendants ? " · 包含子项目" : ""}</span></div>,
      title: "授权范围",
      width: 260,
    }]),
    { dataIndex: "validUntil", render: (value: string | null) => value ? formatDateTime(value) : "持续有效", title: "有效至", width: 150 },
    { dataIndex: "status", render: (value: AuthorizationGrantView["status"]) => <GrantStatus status={value} />, title: "状态", width: 110 },
    ...(grouping === "resource" ? [] : [{ align: "right" as const, render: (_value: unknown, grant: AuthorizationGrantView) => <GrantManagementLink grant={grant} />, title: "管理", width: 120 }]),
  ], [grouping, names]);

  function toggle(key: string) {
    setToggled(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  return <GrantNamesContext.Provider value={names}><section aria-labelledby="authorization-grants-title" className="authorization-grants">
    <header className="authorization-section__header">
      <div>
        <h3 id="authorization-grants-title">实际授权范围</h3>
        <p>默认只显示当前与计划生效的授权；历史、已过期和因人员停用而失效的授权可按状态筛选查看。</p>
      </div>
      <Tag color="grey" type="light">{filtered.length === overview.grants.length ? `${overview.grants.length} 条授权` : `${filtered.length} / ${overview.grants.length} 条`}</Tag>
    </header>
    {overview.grants.length === 0 ? <div className="authorization-grants__empty"><strong>没有可管理的授权</strong><p>组织管理员可从上方授予组织管理员；项目成员和报告管理员请通过对应的真实管理入口维护。</p></div> : <>
      <div className="authorization-grants__toolbar">
        <Input aria-label="搜索授权" className="authorization-grants__search" onChange={value => { setQuery(value); reset(); }} placeholder="搜索人员、项目或角色" prefix={<IconSearch />} showClear value={query} />
        <Select aria-label="授权状态" className="authorization-grants__filter" onChange={value => { setStatus(value as GrantStatusFilter); reset(); }} optionList={statusFilterOptions} value={status} />
        {resourceTypes.length > 1 ? <Select aria-label="范围类型" className="authorization-grants__filter" onChange={value => { setResourceType(String(value)); reset(); }} optionList={[{ value: "all", label: "全部范围类型" }, ...resourceTypes.map(type => ({ value: type, label: resourceTypeLabel(type) }))]} value={resourceType} /> : null}
        <RadioGroup aria-label="分组方式" buttonSize="middle" className="authorization-grants__grouping" onChange={event => { setGrouping(event.target.value as GrantGrouping); reset(); setToggled(new Set()); }} type="button" value={grouping}>
          <Radio value="resource">按范围</Radio>
          <Radio value="person">按人员</Radio>
          <Radio value="none">不分组</Radio>
        </RadioGroup>
      </div>
      {filtered.length === 0 ? <div className="authorization-grants__empty"><strong>没有符合条件的授权</strong><p>换个关键词，或把状态改为「全部状态」。</p></div>
        : grouping === "none" ? <GrantRows columns={columns} grants={[...filtered].sort((a, b) => statusOrder[a.status] - statusOrder[b.status] || a.personName.localeCompare(b.personName, "zh-CN"))} pageSize={ROWS_PER_PAGE} />
        : <>
          <div className="authorization-groups">
            {visibleGroups.map(group => {
              const open = (groups.length <= GROUPS_OPEN_BY_DEFAULT) !== toggled.has(group.key);
              return <section className="authorization-group" key={group.key}>
                <header className="authorization-group__header">
                  <button aria-expanded={open} className="authorization-group__toggle" onClick={() => toggle(group.key)} type="button">
                    <IconChevronRight className="authorization-group__chevron" size="small" />
                    <strong>{group.title}</strong>
                    {group.subtitle ? <span>{group.subtitle}</span> : null}
                    {!open ? <span className="authorization-group__summary">{[...new Set(group.grants.map(grant => grouping === "resource" ? grant.personName : grant.resourceName))].slice(0, 4).join("、")}{group.grants.length > 4 ? " 等" : ""}</span> : null}
                    <Tag color="grey" size="small" type="light">{group.grants.length}</Tag>
                  </button>
                  {group.manage ? <GrantManagementLink grant={group.manage} /> : null}
                </header>
                {open ? <GrantRows columns={columns} grants={group.grants} pageSize={ROWS_PER_GROUP} /> : null}
              </section>;
            })}
          </div>
          {groups.length > GROUPS_PER_PAGE ? <Pagination className="authorization-grants__pagination" currentPage={currentPage} onPageChange={setPage} pageSize={GROUPS_PER_PAGE} showTotal total={groups.length} /> : null}
        </>}
    </>}
  </section></GrantNamesContext.Provider>;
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
    <Banner bordered closeIcon={null} description="组织管理员只在本页授予或撤销。项目成员资格、后代项目范围和有效期请到对应项目的“成员与可担任角色”页维护；报告管理员请从报告设置保存新策略版本。历史报告策略授权不会在此直接删除。" fullMode={false} title="授权按资源范围生效" type="info" />
  </section>;
}
