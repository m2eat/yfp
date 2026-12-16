import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconEditStroked, IconPlus } from "@douyinfe/semi-icons";
import { Banner, Button, Form, Input, InputNumber, Modal, Table, Tag, Toast } from "@douyinfe/semi-ui";
import type { ColumnProps } from "@douyinfe/semi-ui/lib/es/table/interface";
import { useNavigate } from "react-router-dom";
import { DEFAULT_SITE_NAME, type AdminPersonUpdateInput, type AdminPersonView, type TeamInput, type TeamUpdateInput, type TeamView } from "@yfp/contracts";

import { api } from "@/lib/api";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { DirectorySettings } from "@/components/directory-settings";
import { CodeAccountsEditor } from "@/components/people/code-accounts-editor";
import { SkillsEditor, skillsValue, type SkillsValue } from "@/components/people/skills-editor";

const wideModalWidth = "min(640px, calc(100vw - 32px))";
const compactModalWidth = "min(520px, calc(100vw - 32px))";
const directoryPageSize = 25;

type PersonUpdateValues = {
  acknowledgeOutstanding?: "acknowledged" | "unacknowledged";
  active?: "active" | "inactive";
  gradeId?: string;
  isAdmin?: "admin" | "member";
  jobTitle?: string;
  manager?: string;
  name?: string;
  positionId?: string;
  responsibilities?: string;
  weeklyHours?: number | null;
};
type TeamValues = { name?: string; leaderId?: string; departmentId?: string };

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function scopeFor(tenantId: string, personId: string) {
  return [tenantId, personId] as const;
}

/** Position and grade when set, otherwise the synced job title. */
function personRole(person: AdminPersonView) {
  const role = [person.positionName, person.gradeName].filter(Boolean).join(" · ");
  return role || person.jobTitle || "未设置岗位";
}

function PersonStatus({ person }: { person: AdminPersonView }) {
  return (
    <div className="flex flex-wrap gap-1">
      <Tag color={person.active ? "green" : "grey"} size="small" type={person.active ? "light" : "ghost"}>{person.active ? "在职" : "已停用"}</Tag>
      <Tag color={person.isAdmin ? "green" : "grey"} size="small" type={person.isAdmin ? "light" : "ghost"}>{person.isAdmin ? "组织管理员" : "普通成员"}</Tag>
    </div>
  );
}

/** Manager choices besides a specific person. */
const FOLLOW_DIRECTORY = "__directory__";
const NO_MANAGER = "__none__";
/** "Not set" for position and grade. */
const NONE = "__none__";

function managerValue(person: AdminPersonView) {
  if (person.managerSource !== "manual") return FOLLOW_DIRECTORY;
  return person.managerId ?? NO_MANAGER;
}

function managerInput(value: string | undefined): AdminPersonUpdateInput["manager"] {
  if (!value || value === FOLLOW_DIRECTORY) return { mode: "directory" };
  return { mode: "manual", personId: value === NO_MANAGER ? null : value };
}

/** Searches active colleagues for the manager field; the current manager stays selectable before any search. */
function useManagerOptions(person: AdminPersonView) {
  const [query, setQuery] = useState("");
  const candidates = useQuery({
    queryKey: ["adminPeopleManagerSearch", person.id, query],
    queryFn: () => api.adminPeople(1, query),
    staleTime: 30_000,
  });
  const followLabel = person.managerSource === "manual" ? "跟随飞书直属上级" : `跟随飞书直属上级${person.managerName ? `（${person.managerName}）` : "（无）"}`;
  const options = [
    { label: followLabel, value: FOLLOW_DIRECTORY },
    { label: "无直属上级", value: NO_MANAGER },
  ];
  const seen = new Set<string>();
  if (person.managerSource === "manual" && person.managerId && person.managerName) {
    options.push({ label: person.managerName, value: person.managerId });
    seen.add(person.managerId);
  }
  for (const candidate of candidates.data?.items ?? []) {
    if (candidate.id === person.id || !candidate.active || seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    options.push({ label: candidate.jobTitle ? `${candidate.name} · ${candidate.jobTitle}` : candidate.name, value: candidate.id });
  }
  return { options, loading: candidates.isFetching, search: setQuery };
}

function EditAdminPersonDialog({ person }: { person: AdminPersonView }) {
  const { refreshSession, session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const scope = scopeFor(session.tenant.id, session.person.id);
  const updatePerson = useMutation({
    mutationFn: (input: AdminPersonUpdateInput) => api.updateAdminPerson(person.id, session.csrfToken, input),
    onSuccess: async (updated) => {
      queryClient.invalidateQueries({ queryKey: ["adminPeople", ...scope] });
      queryClient.invalidateQueries({ queryKey: ["profile", ...scope] });
      queryClient.invalidateQueries({ queryKey: ["projects", ...scope] });
      queryClient.invalidateQueries({ queryKey: ["authorization", ...scope] });
      await refreshSession();
      setOpen(false);
      Toast.success(`已更新 ${updated.name}`);
    },
    onError: (error) => setFormError(errorMessage(error, "更新人员失败")),
  });
  const managerOptions = useManagerOptions(person);
  const [skills, setSkills] = useState<SkillsValue>(() => skillsValue(person));
  const positionsQuery = useQuery({ queryKey: ["positions", session.tenant.id], queryFn: api.positions, enabled: open });
  const gradesQuery = useQuery({ queryKey: ["grades", session.tenant.id], queryFn: api.grades, enabled: open });
  const catalogOptions = (items: Array<{ id: string; name: string; archived: boolean }> | undefined, current: string | null) => [
    { label: "未设置", value: NONE },
    ...(items ?? []).filter((item) => !item.archived || item.id === current)
      .map((item) => ({ label: item.archived ? `${item.name}（已停用）` : item.name, value: item.id })),
  ];

  function submit(values: PersonUpdateValues) {
    const active = values.active !== "inactive";
    const acknowledged = values.acknowledgeOutstanding === "acknowledged";
    if (!active && person.outstandingIssueCount > 0 && !acknowledged) {
      setFormError("该人员仍有未完成工作。请确认已知悉后再停用。");
      return;
    }
    setFormError(null);
    const managerChanged = (values.manager ?? FOLLOW_DIRECTORY) !== managerValue(person);
    const catalogValue = (value: string | undefined) => !value || value === NONE ? null : value;
    updatePerson.mutate({
      positionId: catalogValue(values.positionId),
      gradeId: catalogValue(values.gradeId),
      ...(managerChanged ? { manager: managerInput(values.manager) } : {}),
      acknowledgeOutstanding: acknowledged,
      active,
      isAdmin: values.isAdmin === "admin",
      jobTitle: String(values.jobTitle ?? "").trim(),
      name: String(values.name ?? "").trim(),
      responsibilities: String(values.responsibilities ?? "").trim(),
      skills: skills.skills,
      skillLevels: skills.levels,
      weeklyHours: typeof values.weeklyHours === "number" ? values.weeklyHours : null,
      version: person.rowVersion,
    });
  }

  return <>
    <Button icon={<IconEditStroked />} onClick={() => { setFormError(null); setSkills(skillsValue(person)); setOpen(true); }} size="small" theme="outline">编辑</Button>
    <Modal
      bodyStyle={modalBodyStyle}
      centered
      closable={!updatePerson.isPending}
      footer={null}
      maskClosable={!updatePerson.isPending}
      onCancel={() => { if (!updatePerson.isPending) setOpen(false); }}
      title={`编辑 ${person.name}`}
      visible={open}
      width={wideModalWidth}
    >
      <div className="administration-dialog administration-dialog--person">
        <p className="administration-dialog__intro">不能在此重绑身份。停用会立即撤销会话并保留历史；服务端会保护最后一位在职组织管理员。</p>
        <Form<PersonUpdateValues>
          autoScrollToError
          className="administration-dialog__form"
          initValues={{
            acknowledgeOutstanding: "unacknowledged",
            active: person.active ? "active" : "inactive",
            isAdmin: person.isAdmin ? "admin" : "member",
            jobTitle: person.jobTitle,
            manager: managerValue(person),
            positionId: person.positionId ?? NONE,
            gradeId: person.gradeId ?? NONE,
            name: person.name,
            responsibilities: person.responsibilities,
            weeklyHours: person.weeklyHours,
          }}
          key={`${person.rowVersion}:${open ? "open" : "closed"}`}
          onSubmit={submit}
          onSubmitFail={focusFirstInvalidField}
        >
          <Form.Input field="name" label="姓名" maxLength={100} rules={[{ message: "请输入姓名。", required: true }]} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Form.Input extraText="随飞书同步，仅作展示。" field="jobTitle" label="职位名称" maxLength={100} />
            <Form.Select field="positionId" label="岗位" loading={positionsQuery.isPending} optionList={catalogOptions(positionsQuery.data, person.positionId)} />
            <Form.Select field="gradeId" label="职级" loading={gradesQuery.isPending} optionList={catalogOptions(gradesQuery.data, person.gradeId)} />
            <Form.Select field="isAdmin" label="组织角色" optionList={[{ label: "普通成员", value: "member" }, { label: "组织管理员", value: "admin" }]} />
            <Form.Select field="active" label="账号状态" optionList={[{ label: "在职", value: "active" }, { label: "停用", value: "inactive" }]} />
            <Form.Select
              extraText="默认随飞书同步；指定后不再被同步覆盖。"
              field="manager"
              filter
              label="直属上级"
              loading={managerOptions.loading}
              onSearch={managerOptions.search}
              optionList={managerOptions.options}
            />
          </div>
          <Form.Slot label="技能与熟练度"><SkillsEditor onChange={setSkills} value={skills} /></Form.Slot>
          <Form.InputNumber extraText="留空则使用组织默认值，用于预填每周容量。" field="weeklyHours" label="每周可工作时长（小时）" max={168} min={0} step={0.5} style={{ width: 200 }} />
          <Form.TextArea field="responsibilities" label="职责与经验" maxLength={2000} rows={4} />
          <Form.Slot label="代码平台账号">{open ? <CodeAccountsEditor csrfToken={session.csrfToken} personId={person.id} /> : null}</Form.Slot>
          {person.outstandingIssueCount > 0 ? <>
            <Banner bordered description={`该人员有 ${person.outstandingIssueCount} 项未完成工作。若停用，请确认已知悉，具体工作交接需先在相应项目中处理。`} fullMode={false} title="存在未完成工作" type="warning" />
            <Form.Select field="acknowledgeOutstanding" label="停用确认" optionList={[{ label: "尚未确认", value: "unacknowledged" }, { label: "我已知悉未完成工作", value: "acknowledged" }]} />
          </> : null}
          {formError ? <Banner bordered description={formError} fullMode={false} title="无法更新人员" type="danger" /> : null}
          <div className="administration-dialog__actions">
            <Button disabled={updatePerson.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button>
            <Button disabled={updatePerson.isPending} htmlType="submit" loading={updatePerson.isPending} theme="solid">保存更改</Button>
          </div>
        </Form>
      </div>
    </Modal>
  </>;
}

function DirectoryPanel() {
  const { session } = useWorkspace();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [searchDraft, setSearchDraft] = useState("");
  const scope = scopeFor(session.tenant.id, session.person.id);
  const peopleQuery = useQuery({
    queryKey: ["adminPeople", ...scope, page, search],
    queryFn: () => api.adminPeople(page, search),
  });
  const columns = useMemo<ColumnProps<AdminPersonView>[]>(() => [
    {
      dataIndex: "name",
      render: (_value: unknown, person: AdminPersonView) => <div className="flex flex-col"><span className="font-medium">{person.name}</span><span className="text-xs text-muted-foreground">{personRole(person)}</span></div>,
      title: "人员",
      width: 180,
    },
    {
      dataIndex: "departmentName",
      render: (_value: unknown, person: AdminPersonView) => <div className="flex flex-col text-sm">
        <span>{person.departmentName ?? <span className="text-muted-foreground">未分配部门</span>}</span>
        <span className="text-xs text-muted-foreground">{person.managerName ? `上级：${person.managerName}${person.managerSource === "manual" ? "（手动）" : ""}` : "无直属上级"}</span>
      </div>,
      title: "部门与上级",
      width: 180,
    },
    {
      dataIndex: "isAdmin",
      render: (_value: unknown, person: AdminPersonView) => <PersonStatus person={person} />,
      title: "身份与状态",
      width: 220,
    },
    {
      dataIndex: "skills",
      render: (_skills: string[], person: AdminPersonView) => person.skills.length > 0 ? <div className="flex flex-wrap gap-1">{person.skills.map((skill) => <Tag color={person.skillLevels[skill] === 3 ? "blue" : "grey"} key={skill} size="small" type="ghost">{skill}{person.skillLevels[skill] === 3 ? " · 精通" : person.skillLevels[skill] === 1 ? " · 了解" : ""}</Tag>)}</div> : <span className="text-sm text-muted-foreground">未填写</span>,
      title: "技能",
      width: 260,
    },
    {
      dataIndex: "outstandingIssueCount",
      render: (count: number) => count > 0 ? <Tag color="orange" size="small">{count} 项未完成</Tag> : <Tag color="green" size="small" type="ghost">无未完成</Tag>,
      title: "工作状态",
      width: 120,
    },
    {
      align: "right",
      fixed: "right",
      render: (_value: unknown, person: AdminPersonView) => <EditAdminPersonDialog person={person} />,
      title: "操作",
      width: 110,
    },
  ], []);

  if (peopleQuery.isPending) return <LoadingPanel rows={5} />;
  if (peopleQuery.isError) return <ErrorPanel error={peopleQuery.error} onRetry={() => peopleQuery.refetch()} title="无法加载人员目录" />;

  const { items, total } = peopleQuery.data;
  const pageCount = Math.max(1, Math.ceil(total / directoryPageSize));
  function submitSearch() {
    setSearch(searchDraft.trim());
    setPage(1);
  }

  return <section aria-labelledby="administration-directory-title" className="administration-directory">
    <header className="administration-directory__header">
      <div className="administration-directory__heading">
        <h2 id="administration-directory-title">人员目录</h2>
        <p>仅显示目录运营状态，不显示其他项目的工作项内容。</p>
      </div>
      <div className="administration-directory__toolbar">
        <form className="administration-directory__search-form" onSubmit={(event) => { event.preventDefault(); submitSearch(); }}>
          <Input aria-label="搜索人员" className="administration-directory__search" maxLength={100} onChange={setSearchDraft} placeholder="姓名、职位或技能" showClear value={searchDraft} />
          <Button htmlType="submit">搜索</Button>
          {search || searchDraft ? <Button htmlType="button" onClick={() => { setSearch(""); setSearchDraft(""); setPage(1); }} theme="outline">清除</Button> : null}
        </form>
        <span className="administration-directory__result-count">共 {total} 人</span>
      </div>
    </header>
    {items.length === 0 ? <div className="administration-directory__empty"><strong>{search ? "没有匹配的人员" : "没有人员"}</strong><p>{search ? "可调整搜索条件后重试。" : "可使用上方飞书同步导入通讯录授权范围内的人员。"}</p></div> : <>
      <div className="administration-directory__table hidden md:block"><Table key={`${page}:${search}`} columns={columns} dataSource={items} pagination={false} rowKey="id" scroll={{ x: 1080, y: "var(--yfp-table-body-max-height)" }} /></div>
      <div className="administration-directory__mobile-list grid gap-3 md:hidden">
        {items.map((person) => <article className="administration-directory__mobile-item" key={person.id}>
          <div className="administration-directory__mobile-heading">
            <div><h3>{person.name}</h3><p>{[personRole(person), person.departmentName, person.managerName ? `上级：${person.managerName}` : null].filter(Boolean).join(" · ")}</p></div>
            <PersonStatus person={person} />
          </div>
          {person.skills.length > 0 ? <div className="flex flex-wrap gap-1">{person.skills.map((skill) => <Tag color="grey" key={skill} size="small" type="ghost">{skill}</Tag>)}</div> : null}
          <div className="administration-directory__mobile-actions">
            <span className={person.outstandingIssueCount > 0 ? "administration-directory__work-state administration-directory__work-state--warning" : "administration-directory__work-state"}>{person.outstandingIssueCount > 0 ? `${person.outstandingIssueCount} 项未完成工作` : "无未完成工作"}</span>
            <EditAdminPersonDialog person={person} />
          </div>
        </article>)}
      </div>
    </>}
    <footer className="administration-directory__pagination">
      <span>第 {page} / {pageCount} 页</span>
      <div className="flex gap-2"><Button disabled={page <= 1} onClick={() => setPage((current) => current - 1)} theme="outline">上一页</Button><Button disabled={page >= pageCount} onClick={() => setPage((current) => current + 1)} theme="outline">下一页</Button></div>
    </footer>
  </section>;
}

/** Organization default weekly hours, used to prefill capacity for people without their own value. */
function WorkCalendarSettings() {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const calendar = useQuery({ queryKey: ["workCalendar", session.tenant.id], queryFn: api.workCalendar });
  const [hours, setHours] = useState<number | null>(null);
  const save = useMutation({
    mutationFn: (defaultWeeklyHours: number) => api.updateWorkCalendar(session.csrfToken, { defaultWeeklyHours }),
    onSuccess: (saved) => {
      queryClient.setQueryData(["workCalendar", session.tenant.id], saved);
      setHours(null);
      Toast.success(`默认每周工时已设为 ${saved.defaultWeeklyHours} 小时`);
    },
    onError: (error) => Toast.error(errorMessage(error, "保存失败")),
  });
  if (!calendar.data) return null;
  const value = hours ?? calendar.data.defaultWeeklyHours;
  return <section className="administration-surface administration-work-calendar" aria-labelledby="administration-work-calendar-title">
    <header className="administration-surface__header">
      <div className="administration-surface__heading">
        <h2 id="administration-work-calendar-title">工作日历</h2>
        <p>组织默认的每周可工作时长，用于预填成员的每周容量；成员可单独设置。</p>
      </div>
      <div className="administration-surface__header-actions">
        <InputNumber aria-label="默认每周工时" max={168} min={0} onChange={(next) => setHours(typeof next === "number" ? next : null)} step={0.5} style={{ width: 120 }} suffix="小时" value={value} />
        <Button disabled={hours === null || hours === calendar.data.defaultWeeklyHours} loading={save.isPending} onClick={() => save.mutate(value)} theme="solid">保存</Button>
      </div>
    </header>
  </section>;
}

/** The site's name in its title, sign-in screen and sidebar, for everyone; cleared, the default comes back. */
export function SiteSettings() {
  const { session, refreshSession } = useWorkspace();
  const [draft, setDraft] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (siteName: string | null) => api.updateSite(session.csrfToken, { siteName }),
    onSuccess: async (saved) => {
      setDraft(null);
      await refreshSession();
      Toast.success(saved.custom ? `系统名称已改为「${saved.name}」` : `已恢复默认名称「${saved.name}」`);
    },
    onError: (error) => Toast.error(errorMessage(error, "保存失败")),
  });
  const current = session.site.custom ? session.site.name : "";
  const value = draft ?? current;
  const trimmed = value.trim();
  return <div className="administration-page__people">
    <section className="administration-surface" aria-labelledby="administration-site-title">
      <header className="administration-surface__header">
        <div className="administration-surface__heading">
          <h2 id="administration-site-title">系统名称</h2>
          <p>显示在浏览器与飞书窗口标题、登录页和左上角；留空则使用默认名称「{DEFAULT_SITE_NAME}」。</p>
        </div>
        <div className="administration-surface__header-actions">
          <Input aria-label="系统名称" maxLength={20} onChange={setDraft} placeholder={DEFAULT_SITE_NAME} showClear style={{ width: 220 }} value={value} />
          <Button disabled={trimmed === current} loading={save.isPending} onClick={() => save.mutate(trimmed || null)} theme="solid">保存</Button>
        </div>
      </header>
    </section>
  </div>;
}

export function OrganizationPeopleSettings() {
  const navigate = useNavigate();
  return <div className="administration-page__people">
    <DirectorySettings onOpenSettings={() => navigate("/admin?tab=feishu")} />
    <WorkCalendarSettings />
    <DirectoryPanel />
  </div>;
}

/** Active people to pick as a team lead, searched by name; the current lead stays selectable. */
function useLeaderOptions(current: { id: string | null; name: string | null }, enabled: boolean) {
  const [query, setQuery] = useState("");
  const candidates = useQuery({ queryKey: ["adminPeopleLeaderSearch", query], queryFn: () => api.adminPeople(1, query), enabled, staleTime: 30_000 });
  const options = [{ label: "未设置", value: NONE }];
  const seen = new Set<string>();
  if (current.id && current.name) {
    options.push({ label: current.name, value: current.id });
    seen.add(current.id);
  }
  for (const person of candidates.data?.items ?? []) {
    if (!person.active || seen.has(person.id)) continue;
    seen.add(person.id);
    options.push({ label: personRole(person) ? `${person.name} · ${personRole(person)}` : person.name, value: person.id });
  }
  return { options, loading: candidates.isFetching, search: setQuery };
}

/** Departments synced from Feishu, indented by depth; inactive ones only when currently chosen. */
function useDepartmentOptions(currentId: string | null, enabled: boolean) {
  const departments = useQuery({ queryKey: ["departments"], queryFn: api.departments, enabled, staleTime: 60_000 });
  const rows = departments.data ?? [];
  const children = new Map<string | null, typeof rows>();
  for (const row of rows) {
    const parent = row.parentId && rows.some((candidate) => candidate.id === row.parentId) ? row.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), row]);
  }
  const options = [{ label: "未设置", value: NONE }];
  const walk = (parent: string | null, depth: number) => {
    for (const row of children.get(parent) ?? []) {
      if (row.active || row.id === currentId) options.push({ label: `${"　".repeat(depth)}${row.name}${row.active ? "" : "（已不在通讯录）"}`, value: row.id });
      walk(row.id, depth + 1);
    }
  };
  walk(null, 0);
  return { options, loading: departments.isPending && enabled, empty: departments.isSuccess && rows.length === 0 };
}

function teamPlacement(values: TeamValues) {
  const pick = (value: string | undefined) => !value || value === NONE ? null : value;
  return { leaderId: pick(values.leaderId), departmentId: pick(values.departmentId) };
}

function TeamPlacementFields({ team, open }: { team?: TeamView; open: boolean }) {
  const leaders = useLeaderOptions({ id: team?.leaderId ?? null, name: team?.leaderName ?? null }, open);
  const departments = useDepartmentOptions(team?.departmentId ?? null, open);
  return <div className="grid gap-4 sm:grid-cols-2">
    <Form.Select extraText="周报汇总、风险升级的默认对象。" field="leaderId" filter label="团队负责人" loading={leaders.loading} onSearch={leaders.search} optionList={leaders.options} />
    <Form.Select extraText={departments.empty ? "尚未同步部门结构，可在飞书同步后设置。" : "团队可跨部门，这里只记录主要归属。"} field="departmentId" filter label="所属部门" loading={departments.loading} optionList={departments.options} />
  </div>;
}

function CreateTeamDialog() {
  const { refreshSession, session, workAvailable } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const scope = scopeFor(session.tenant.id, session.person.id);
  const createTeam = useMutation({
    mutationFn: (input: TeamInput) => api.createTeam(session.csrfToken, input),
    onSuccess: async (team) => {
      queryClient.invalidateQueries({ queryKey: ["teams", ...scope] });
      queryClient.invalidateQueries({ queryKey: ["projects", ...scope] });
      await refreshSession();
      setOpen(false);
      Toast.success(`已创建团队“${team.name}”`);
    },
    onError: (error) => setFormError(errorMessage(error, "创建团队失败")),
  });

  return <>
    <Button icon={<IconPlus />} onClick={() => { setFormError(null); setOpen(true); }} theme="solid">新建团队</Button>
    <Modal bodyStyle={modalBodyStyle} centered closable={!createTeam.isPending} footer={null} maskClosable={!createTeam.isPending} onCancel={() => { if (!createTeam.isPending) setOpen(false); }} title="新建团队" visible={open} width={compactModalWidth}>
      <div className="administration-dialog">
        <p className="administration-dialog__intro">团队用于项目归属。成员、报告管理员和提醒策略会在工作报告中另行配置。</p>
        <Form<TeamValues> autoScrollToError className="administration-dialog__form" initValues={{ name: "", leaderId: NONE, departmentId: NONE }} key={open ? "open" : "closed"} onSubmit={(values) => { setFormError(null); createTeam.mutate({ name: String(values.name ?? "").trim(), ...teamPlacement(values) }); }} onSubmitFail={focusFirstInvalidField}>
          <Form.Input field="name" label="团队名称" maxLength={200} rules={[{ message: "请输入团队名称。", required: true }]} />
          <TeamPlacementFields open={open} />
          {formError ? <Banner bordered description={formError} fullMode={false} title="无法创建团队" type="danger" /> : null}
          <div className="administration-dialog__actions"><Button disabled={createTeam.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button><Button disabled={createTeam.isPending} htmlType="submit" loading={createTeam.isPending} theme="solid">创建团队</Button></div>
        </Form>
      </div>
    </Modal>
  </>;
}

function EditTeamDialog({ team }: { team: TeamView }) {
  const { refreshSession, session, workAvailable } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const scope = scopeFor(session.tenant.id, session.person.id);
  const updateTeam = useMutation({
    mutationFn: (input: TeamUpdateInput) => api.updateTeam(team.id, session.csrfToken, input),
    onSuccess: async (updated) => {
      queryClient.invalidateQueries({ queryKey: ["teams", ...scope] });
      queryClient.invalidateQueries({ queryKey: ["projects", ...scope] });
      await refreshSession();
      setOpen(false);
      Toast.success(`已更新团队“${updated.name}”`);
    },
    onError: (error) => setFormError(errorMessage(error, "更新团队失败")),
  });

  return <>
    <Button icon={<IconEditStroked />} onClick={() => { setFormError(null); setOpen(true); }} size="small" theme="outline">编辑</Button>
    <Modal bodyStyle={modalBodyStyle} centered closable={!updateTeam.isPending} footer={null} maskClosable={!updateTeam.isPending} onCancel={() => { if (!updateTeam.isPending) setOpen(false); }} title={`编辑 ${team.name}`} visible={open} width={compactModalWidth}>
      <div className="administration-dialog">
        <p className="administration-dialog__intro">更名或更换负责人不会改变成员资格、访问权限或报告规则；负责人的管理范围在权限治理中推导。</p>
        <Form<TeamValues> autoScrollToError className="administration-dialog__form" initValues={{ name: team.name, leaderId: team.leaderId ?? NONE, departmentId: team.departmentId ?? NONE }} key={`${team.rowVersion}:${open ? "open" : "closed"}`} onSubmit={(values) => { setFormError(null); updateTeam.mutate({ name: String(values.name ?? "").trim(), ...teamPlacement(values), version: team.rowVersion }); }} onSubmitFail={focusFirstInvalidField}>
          <Form.Input field="name" label="团队名称" maxLength={200} rules={[{ message: "请输入团队名称。", required: true }]} />
          <TeamPlacementFields open={open} team={team} />
          {formError ? <Banner bordered description={formError} fullMode={false} title="无法更新团队" type="danger" /> : null}
          <div className="administration-dialog__actions"><Button disabled={updateTeam.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button><Button disabled={updateTeam.isPending} htmlType="submit" loading={updateTeam.isPending} theme="solid">保存更改</Button></div>
        </Form>
      </div>
    </Modal>
  </>;
}

export function OrganizationTeamSettings() {
  const { session } = useWorkspace();
  const scope = scopeFor(session.tenant.id, session.person.id);
  const teamsQuery = useQuery({
    queryKey: ["teams", ...scope],
    queryFn: api.teams,
  });
  const columns = useMemo<ColumnProps<TeamView>[]>(() => [
    { dataIndex: "name", render: (name: string) => <span className="font-medium">{name}</span>, title: "团队名称" },
    { dataIndex: "leaderName", render: (name: string | null) => name ?? <span className="text-muted-foreground">未设置</span>, title: "负责人", width: 180 },
    { dataIndex: "departmentName", render: (name: string | null) => name ?? <span className="text-muted-foreground">未设置</span>, title: "所属部门", width: 200 },
    { align: "right", fixed: "right", render: (_value: unknown, team: TeamView) => <EditTeamDialog team={team} />, title: "操作", width: 110 },
  ], []);

  if (teamsQuery.isPending) return <LoadingPanel rows={3} />;
  if (teamsQuery.isError) return <ErrorPanel error={teamsQuery.error} onRetry={() => teamsQuery.refetch()} title="无法加载团队" />;

  const teams = teamsQuery.data;
  return <section aria-labelledby="administration-teams-title" className="administration-surface administration-teams">
    <header className="administration-surface__header">
      <div className="administration-surface__heading">
        <h2 id="administration-teams-title">团队列表</h2>
        <p>团队名称用于项目归属。成员、报告管理员和提醒策略在「工作报告」中集中配置，且独立于项目访问权限。</p>
      </div>
      <div className="administration-surface__header-actions">
        <Tag color="grey" type="light">{teams.length} 个团队</Tag>
        <CreateTeamDialog />
      </div>
    </header>
    {teams.length === 0 ? <div className="administration-surface__empty"><strong>还没有团队</strong><p>使用右上角的「新建团队」后，即可在项目管理中选择归属，并在工作报告中配置成员和提交规则。</p></div> : <>
      <div className="administration-teams__table hidden md:block"><Table columns={columns} dataSource={teams} pagination={false} rowKey="id" scroll={{ y: "var(--yfp-table-body-max-height)" }} /></div>
      <div className="administration-teams__mobile-list grid gap-3 md:hidden">
        {teams.map((team) => <article className="administration-teams__mobile-item" key={team.id}><div><strong>{team.name}</strong><p className="text-xs text-muted-foreground">{[team.leaderName ? `负责人：${team.leaderName}` : null, team.departmentName].filter(Boolean).join(" · ") || "未设置负责人"}</p></div><EditTeamDialog team={team} /></article>)}
      </div>
    </>}
  </section>;
}
