import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconEditStroked, IconUserAdd, IconUserGroup } from "@douyinfe/semi-icons";
import { Banner, Button, Form, Input, Modal, Tag, Toast } from "@douyinfe/semi-ui";
import type { CapacityInput, CapacityView, PersonInput, PersonProfileView, ProjectMemberView, ProjectView, TeamView } from "@yfp/contracts";

import { api } from "@/lib/api";
import { workApi } from "@/lib/work-api";
import { formatDateTime, formatHours, mondayFor } from "@/lib/format";
import { useWorkContext, useWorkspace } from "@/components/workspace";
import { EmptyPanel, ErrorPanel, LoadingPanel, PageHeader } from "@/components/states";
import { modalBodyStyle } from "@/lib/form";
import { SkillTags } from "@/components/people/skills-editor";
import "@/pages/people-page.css";

const wideModalWidth = "min(640px, calc(100vw - 32px))";

const compactModalWidth = "min(520px, calc(100vw - 32px))";



type PersonFormValues = {
  jobTitle?: string;
  name?: string;
  openId?: string;
  responsibilities?: string;
  skills?: string;
};

type CapacityFormValues = {
  bufferHours?: string;
  fixedHours?: string;
  grossHours?: string;
  unavailableHours?: string;
};

type CapacityWeekValues = {
  weekStart?: Date | string | null;
};

function dateValueToString(value: Date | string | null | undefined) {
  if (typeof value === "string") {
    return value;
  }
  if (!value) {
    return "";
  }
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${value.getFullYear()}-${month}-${day}`;
}

function CapacityBadge({ capacity }: { capacity: CapacityView }) {
  if (!capacity.known) {
    return <Tag color="grey" size="small" type="ghost">未知或已过期 · 需更新</Tag>;
  }
  if ((capacity.remainingHours ?? 0) < 0) {
    return <Tag color="red" size="small">已超配</Tag>;
  }
  return <Tag color="green" size="small">容量已确认</Tag>;
}

function AddPersonDialog({ project }: { project: ProjectView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const scope = [session.tenant.id, session.person.id] as const;
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const addPerson = useMutation({
    mutationFn: (input: PersonInput) => api.addPerson(project.id, session.csrfToken, input),
    onSuccess: (person) => {
      queryClient.invalidateQueries({ queryKey: ["project-member-duties", project.id] });
      queryClient.invalidateQueries({ queryKey: ["capacity", project.id] });
      queryClient.invalidateQueries({ queryKey: ["authorization", ...scope] });
      setOpen(false);
      Toast.success(`已将 ${person.name} 加入项目`);
    },
    onError: (error) => setFormError(error instanceof Error ? error.message : "添加人员失败"),
  });

  function submit(values: PersonFormValues) {
    setFormError(null);
    addPerson.mutate({
      name: String(values.name ?? "").trim(),
      jobTitle: String(values.jobTitle ?? "").trim(),
      skills: String(values.skills ?? "").split(/[，,\n]/).map((skill) => skill.trim()).filter(Boolean),
      responsibilities: String(values.responsibilities ?? "").trim(),
      openId: String(values.openId ?? "").trim(),
    });
  }

  return (
    <>
      <Button icon={<IconUserAdd />} onClick={() => setOpen(true)}>
        添加人员
      </Button>
      <Modal
        bodyStyle={modalBodyStyle}
        centered
        closable={!addPerson.isPending}
        footer={null}
        maskClosable={!addPerson.isPending}
        onCancel={() => {
          if (!addPerson.isPending) {
            setOpen(false);
          }
        }}
        width={wideModalWidth}
        title="添加项目成员"
        visible={open}
      >
        <div className="flex flex-col gap-5">
          <p className="text-sm text-muted-foreground">系统会使用受配置飞书应用范围约束的 open_id 关联已知身份；不会通过姓名或邮箱猜测身份。</p>
          <Form<PersonFormValues>
            className="flex flex-col gap-5"
            initValues={{ jobTitle: "", name: "", openId: "", responsibilities: "", skills: "" }}
            key={open ? "open" : "closed"}
            onSubmit={submit}
          >
            <Form.Input
              field="name"
              label="姓名"
              maxLength={100}
              rules={[{ message: "请输入姓名。", required: true }]}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Form.Input field="jobTitle" label="职位" maxLength={100} />
              <Form.Input
                extraText="仅接受已在本租户预配置的应用身份。"
                field="openId"
                label="飞书 open_id"
                maxLength={200}
                placeholder="ou_xxx"
                rules={[
                  { message: "请输入飞书 open_id。", required: true },
                  { message: "open_id 格式应为 ou_ 后接字母、数字、下划线或连字符。", pattern: /^ou_[A-Za-z0-9_-]+$/ },
                ]}
              />
            </div>
            <Form.Input
              field="skills"
              label="技能"
              maxLength={2400}
              placeholder="用逗号分隔，例如：TypeScript，PostgreSQL"
            />
            <Form.TextArea field="responsibilities" label="职责与经验" maxLength={2000} rows={4} />
            {formError ? <Banner bordered description={formError} fullMode={false} title="无法添加人员" type="danger" /> : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button disabled={addPerson.isPending} onClick={() => setOpen(false)} theme="borderless">
                取消
              </Button>
              <Button disabled={addPerson.isPending} htmlType="submit" icon={<IconUserAdd />} loading={addPerson.isPending}>
                添加成员
              </Button>
            </div>
          </Form>
        </div>
      </Modal>
    </>
  );
}

function CapacityEditDialog({ capacity, project, weekStart }: { capacity: CapacityView; project: ProjectView; weekStart: string }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const setCapacity = useMutation({
    mutationFn: (input: CapacityInput) => api.setCapacity(project.id, session.csrfToken, input),
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ["capacity", project.id, weekStart] });
      setOpen(false);
      Toast.success(`${updated.person.name} 的容量已更新`);
    },
    onError: (error) => setFormError(error instanceof Error ? error.message : "更新容量失败"),
  });

  function submit(values: CapacityFormValues) {
    const hours = [values.grossHours, values.unavailableHours, values.fixedHours, values.bufferHours].map(Number);
    if (hours.some((value) => !Number.isFinite(value) || value < 0 || value > 168)) {
      setFormError("每项工时必须是 0 到 168 之间的有限数字。");
      return;
    }
    setFormError(null);
    setCapacity.mutate({
      personId: capacity.person.id,
      weekStart,
      grossHours: hours[0],
      unavailableHours: hours[1],
      fixedHours: hours[2],
      bufferHours: hours[3],
      expectedVersion: capacity.version,
    });
  }

  return (
    <>
      <Button
        icon={<IconEditStroked />}
        onClick={() => {
          setFormError(null);
          setOpen(true);
        }}
        size="small"
        theme="outline"
      >
        编辑容量
      </Button>
      <Modal
        bodyStyle={modalBodyStyle}
        centered
        closable={!setCapacity.isPending}
        footer={null}
        maskClosable={!setCapacity.isPending}
        onCancel={() => {
          if (!setCapacity.isPending) {
            setOpen(false);
          }
        }}
        width={compactModalWidth}
        title="编辑每周容量"
        visible={open}
      >
        <div className="flex flex-col gap-5">
          <p className="text-sm text-muted-foreground">{capacity.person.name} · {weekStart} 开始的一周。负的净容量会被保留并明确显示。</p>
          <Form<CapacityFormValues>
            className="flex flex-col gap-5"
            initValues={{
              bufferHours: String(capacity.bufferHours ?? 0),
              fixedHours: String(capacity.fixedHours ?? 0),
              grossHours: String(capacity.grossHours ?? capacity.defaultGrossHours),
              unavailableHours: String(capacity.unavailableHours ?? 0),
            }}
            key={`${capacity.version}:${open ? "open" : "closed"}`}
            onSubmit={submit}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Form.Input allowEmptyString field="grossHours" label="总可工作时长" max="168" min="0" step="0.5" type="number" />
              <Form.Input allowEmptyString field="unavailableHours" label="不可用时长" max="168" min="0" step="0.5" type="number" />
              <Form.Input allowEmptyString field="fixedHours" label="固定职责占用" max="168" min="0" step="0.5" type="number" />
              <Form.Input allowEmptyString field="bufferHours" label="缓冲时长" max="168" min="0" step="0.5" type="number" />
            </div>
            {formError ? <Banner bordered description={formError} fullMode={false} title="无法保存容量" type="danger" /> : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button disabled={setCapacity.isPending} onClick={() => setOpen(false)} theme="borderless">
                取消
              </Button>
              <Button disabled={setCapacity.isPending} htmlType="submit" loading={setCapacity.isPending}>
                保存容量
              </Button>
            </div>
          </Form>
        </div>
      </Modal>
    </>
  );
}

const dutyLabel: Record<ProjectMemberView["duties"][number], string> = {
  executor: "执行",
  reviewer: "审核",
  acceptor: "验收",
  backup: "备援",
};

/** Position, grade and department when set, otherwise the synced job title. */
function profileRole(profile: PersonProfileView | undefined, jobTitle: string) {
  const role = [profile?.positionName, profile?.gradeName, profile?.departmentName].filter(Boolean).join(" · ");
  return role || jobTitle;
}

function OrganizationRows({ profile, jobTitle }: { profile: PersonProfileView | undefined; jobTitle: string }) {
  return <>
    <div><dt>岗位与职级</dt><dd>{[profile?.positionName, profile?.gradeName].filter(Boolean).join(" · ") || "未设置"}</dd></div>
    <div><dt>部门</dt><dd>{profile?.departmentName ?? "未分配部门"}</dd></div>
    <div><dt>直属上级</dt><dd>{profile?.managerName ?? "无"}</dd></div>
    <div><dt>职位名称</dt><dd>{jobTitle || "未填写"}</dd></div>
  </>;
}

function MemberOverviewCard({
  member,
  profile,
  capacity,
  canEditCapacity,
  project,
  showProfileLink,
  weekStart,
}: {
  member: ProjectMemberView;
  profile: PersonProfileView | undefined;
  capacity: CapacityView | undefined;
  canEditCapacity: boolean;
  project: ProjectView;
  showProfileLink: boolean;
  weekStart: string;
}) {
  return (
    <article className="member-card">
      <header className="member-card__header">
        <div className="member-card__identity">
          <IconUserGroup className="member-card__identity-icon" />
          <div className="min-w-0">
            <h3 className="member-card__member-name">{member.name}</h3>
            {profileRole(profile, member.jobTitle) ? <p className="member-card__job-title">{profileRole(profile, member.jobTitle)}</p> : null}
          </div>
        </div>
        <div className="member-card__status">
          <Tag color={member.active ? "green" : "grey"} size="small" type={member.active ? "light" : "ghost"}>{member.active ? "在职" : "停用"}</Tag>
          <Tag color={member.acceptingWork ? "green" : "grey"} size="small" type="ghost">{member.acceptingWork ? "接收新工作" : "暂停接单"}</Tag>
        </div>
      </header>
      <div className="member-card__body">
        <section aria-label={`${member.name} 的项目职责`} className="member-card__assignment">
          <p className="member-card__label">项目职责</p>
          <div className="member-card__duties">
            <Tag color={member.role === "manager" ? "green" : "grey"} size="small">{member.role === "manager" ? "项目管理员" : "项目成员"}</Tag>
            {member.duties.length > 0
              ? member.duties.map(duty => <Tag color="blue" key={duty} size="small" type="ghost">{dutyLabel[duty]}</Tag>)
              : <span className="text-xs text-muted-foreground">未指定职责</span>}
          </div>
          <p className="member-card__scope">{member.responsibleModules ? `负责范围：${member.responsibleModules}` : "未指定负责范围"}</p>
        </section>
        <section aria-label={`${member.name} 的 ${weekStart} 容量`} className="member-card__capacity">
          <div className="member-card__capacity-heading">
            <p className="member-card__label">所选周容量</p>
            {capacity ? <CapacityBadge capacity={capacity} /> : null}
          </div>
          {capacity ? <>
            <div className="member-card__capacity-value">
              <span>剩余容量</span>
              <strong>{capacity.known ? formatHours(capacity.remainingHours) : "未知或已过期"}</strong>
            </div>
            {canEditCapacity ? <div className="member-card__capacity-actions"><CapacityEditDialog capacity={capacity} project={project} weekStart={weekStart} /></div> : null}
          </> : <p className="member-card__capacity-unavailable">仅在职且成员资格仍有效的人员会显示该周容量。</p>}
        </section>
      </div>
      <details className="member-card__details">
        <summary>查看资料与容量明细</summary>
        <div className="member-card__details-content">
          <section className="member-card__detail-section">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4>全局能力资料</h4>
              {showProfileLink ? <Link className="people-page__profile-edit" to="/settings">编辑我的资料</Link> : null}
            </div>
            <dl className="member-card__detail-list">
              <OrganizationRows jobTitle={member.jobTitle} profile={profile} />
              <div><dt>技能</dt><dd><SkillTags levels={member.skillLevels} skills={member.skills} /></dd></div>
              <div><dt>职责与专长</dt><dd>{member.responsibilities || "未填写职责与专长"}</dd></div>
            </dl>
          </section>
          <section className="member-card__detail-section">
            <h4>项目职责补充</h4>
            <dl className="member-card__detail-list">
              <div><dt>有效至</dt><dd>{member.validUntil ? formatDateTime(member.validUntil) : "未设置"}</dd></div>
            </dl>
          </section>
          {capacity ? <section className="member-card__detail-section">
            <h4>容量明细</h4>
            <dl className="member-card__detail-list member-card__detail-list--capacity">
              <div><dt>净可用</dt><dd>{formatHours(capacity.availableHours)}</dd></div>
              <div><dt>已占用（含暂定/确认）</dt><dd>{formatHours(capacity.allocatedHours)}</dd></div>
              <div><dt>最后更新</dt><dd>{formatDateTime(capacity.updatedAt)}</dd></div>
            </dl>
          </section> : null}
        </div>
      </details>
    </article>
  );
}

export function PeoplePage() {
  const { project, session } = useWorkspace();
  const { projects } = useWorkContext();
  const [searchParams] = useSearchParams();
  const [weekStart, setWeekStart] = useState(mondayFor());
  const [projectSearch, setProjectSearch] = useState("");
  const requestedProjectId = searchParams.get("project");
  const selectedProject = requestedProjectId
    ? projects.find(candidate => candidate.id === requestedProjectId) ?? (project?.id === requestedProjectId ? project : null)
    : null;
  const selectedProjectId = selectedProject?.id ?? null;
  const isMonday = new Date(`${weekStart}T00:00:00`).getDay() === 1;
  const profileQuery = useQuery({
    queryKey: ["profile", session.tenant.id, session.person.id],
    queryFn: api.profile,
    enabled: !selectedProjectId,
  });
  const teamsQuery = useQuery({
    queryKey: ["teams", session.tenant.id, session.person.id],
    queryFn: api.teams,
    enabled: !selectedProjectId,
  });
  const membersQuery = useQuery({
    queryKey: ["project-member-duties", selectedProjectId],
    queryFn: () => workApi.projectMembers(selectedProjectId as string),
    enabled: Boolean(selectedProjectId),
  });
  const directoryQuery = useQuery({
    queryKey: ["directoryPeople", session.tenant.id, session.person.id],
    queryFn: api.directoryPeople,
    staleTime: 60_000,
  });
  const profiles = useMemo(() => new Map((directoryQuery.data ?? []).map(profile => [profile.id, profile])), [directoryQuery.data]);
  const capacityQuery = useQuery({
    queryKey: ["capacity", selectedProjectId, weekStart],
    queryFn: () => api.capacity(selectedProjectId as string, weekStart),
    enabled: Boolean(selectedProjectId) && isMonday,
  });
  const projectGroups = useMemo(() => {
    const teamNameById = new Map((teamsQuery.data ?? []).map((team: TeamView) => [team.id, team.name]));
    const groups = new Map<string, { id: string; name: string; projects: ProjectView[] }>();
    for (const candidate of projects) {
      const group = groups.get(candidate.teamId) ?? {
        id: candidate.teamId,
        name: teamNameById.get(candidate.teamId) ?? "团队名称暂不可用",
        projects: [],
      };
      group.projects.push(candidate);
      groups.set(candidate.teamId, group);
    }
    return [...groups.values()]
      .map(group => ({ ...group, projects: [...group.projects].sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id)) }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [projects, teamsQuery.data]);
  const normalizedProjectSearch = projectSearch.trim().toLocaleLowerCase();
  const filteredProjectGroups = useMemo(() => {
    if (!normalizedProjectSearch) {
      return projectGroups;
    }
    return projectGroups
      .map(group => ({ ...group, projects: group.projects.filter(candidate => candidate.name.toLocaleLowerCase().includes(normalizedProjectSearch)) }))
      .filter(group => group.projects.length > 0);
  }, [normalizedProjectSearch, projectGroups]);
  const filteredProjectCount = useMemo(() => filteredProjectGroups.reduce((total, group) => total + group.projects.length, 0), [filteredProjectGroups]);

  if (!selectedProject) {
    return (
      <div className="page-layout people-page">
        <PageHeader
          actions={<Link className="text-sm font-medium text-primary" to="/settings">编辑我的全局资料</Link>}
          description="查看同事的专长、项目分工与工作安排。"
          title="团队"
        />
        {requestedProjectId ? <Banner bordered closeIcon={null} description="所选项目已不可用或当前没有成员资格。请选择下方可访问项目。" fullMode={false} title="无法打开所选项目" type="warning" /> : null}
        <section aria-labelledby="accessible-projects" className="people-page__directory">
          <div className="people-page__section-header">
            <div>
              <h2 id="accessible-projects">可访问项目</h2>
              <p>选择一个项目后查看该项目的成员职责与所选周容量。</p>
            </div>
          </div>
          {projectGroups.length === 0 ? <EmptyPanel description="当前没有可访问项目。获得项目成员资格后可在这里查看团队成员和容量。" title="没有可访问项目" /> : <>
            <div className="people-page__directory-toolbar">
              <Input
                aria-label="按项目名称搜索"
                className="people-page__project-search"
                onChange={setProjectSearch}
                placeholder="搜索可访问项目"
                value={projectSearch}
              />
              <span className="people-page__project-count">共 {filteredProjectCount} 个项目</span>
            </div>
            {filteredProjectGroups.length === 0 ? <EmptyPanel
              action={<Button onClick={() => setProjectSearch("")} size="small" theme="outline">清除搜索</Button>}
              description="尝试其他项目名称，或清除搜索后查看全部项目。"
              title="没有匹配的项目"
            /> : <div className="people-page__project-groups">
              {filteredProjectGroups.map(group => <section className="people-page__team" key={group.id}>
                <div className="people-page__team-heading"><h3>{group.name}</h3></div>
                <div className="people-page__project-grid">
                  {group.projects.map(candidate => <Link className="people-page__project-entry" key={candidate.id} to={`/people?project=${encodeURIComponent(candidate.id)}`}>
                    <span className="people-page__project-name">{candidate.name}</span>
                    <span className="people-page__project-meta">{candidate.archived ? "已归档 · 仅查看历史" : candidate.role === "manager" ? "项目管理员" : "项目成员"}</span>
                  </Link>)}
                </div>
              </section>)}
            </div>}
          </>}
        </section>
        {profileQuery.isPending ? <LoadingPanel rows={1} /> : profileQuery.isError ? <ErrorPanel error={profileQuery.error} onRetry={() => profileQuery.refetch()} title="无法加载我的全局资料" /> : <section aria-labelledby="my-global-profile" className="people-page__profile-summary">
          <div className="people-page__profile-heading">
            <div><h2 id="my-global-profile">我的全局能力资料</h2><p>这些资料用于帮助项目成员了解你的专长；可在个人设置中维护。</p></div>
            <Link className="people-page__profile-edit" to="/settings">编辑资料</Link>
          </div>
          <dl className="people-page__profile-list">
            <OrganizationRows jobTitle={profileQuery.data.person.jobTitle} profile={profiles.get(session.person.id)} />
            <div><dt>技能</dt><dd><SkillTags levels={profileQuery.data.person.skillLevels} skills={profileQuery.data.person.skills} /></dd></div>
            <div><dt>职责与专长</dt><dd>{profileQuery.data.person.responsibilities || "未填写职责与专长"}</dd></div>
          </dl>
        </section>}
      </div>
    );
  }

  if (membersQuery.isPending || (isMonday && capacityQuery.isPending)) return <LoadingPanel rows={5} />;
  if (membersQuery.isError || capacityQuery.isError) {
    const failedQuery = membersQuery.isError ? membersQuery : capacityQuery;
    return <ErrorPanel error={failedQuery.error} onRetry={() => failedQuery.refetch()} />;
  }

  const canManage = selectedProject.role === "manager" && !selectedProject.archived;
  const members = selectedProject.role === "manager"
    ? membersQuery.data
    : membersQuery.data.filter(member => member.id === session.person.id);
  const capacitiesByPerson = new Map((capacityQuery.data ?? []).map(capacity => [capacity.person.id, capacity]));

  return (
    <div className="page-layout people-page">
      <PageHeader
        actions={canManage ? <AddPersonDialog project={selectedProject} /> : <Link className="text-sm font-medium text-primary" to="/settings">编辑我的全局资料</Link>}
        description={selectedProject.role === "manager" ? "了解成员的专长、负责模块与本周可用时间。" : "查看自己的能力资料、项目职责与可用时间。"}
        title={`${selectedProject.name} · 成员`}
      />
      <div className="people-page__week-toolbar">
        <Form<CapacityWeekValues> initValues={{ weekStart }} key={weekStart} layout="horizontal" onValueChange={values => setWeekStart(dateValueToString(values.weekStart))}>
          <Form.DatePicker field="weekStart" format="yyyy-MM-dd" label="容量周" style={{ maxWidth: 220 }} weekStartsOn={1} />
        </Form>
        <p className="people-page__week-note">按周一开始的一周查看 · 未知或超过 14 天未更新的容量需重新确认</p>
        {!isMonday ? <Banner bordered description="请将日期调整为周一后再查看和编辑容量。" fullMode={false} title="请选择周一" type="danger" /> : null}
      </div>
      {!isMonday ? null : members.length === 0 ? <EmptyPanel description="当前项目没有可展示的成员资料。" title="没有成员" /> : <section aria-labelledby="member-overview" className="people-page__members">
        <div className="people-page__section-header"><h2 id="member-overview">成员概况</h2></div>
        <div className="flex flex-col gap-3">
          {members.map(member => <MemberOverviewCard
            canEditCapacity={!selectedProject.archived && (selectedProject.role === "manager" || member.id === session.person.id)}
            capacity={capacitiesByPerson.get(member.id)}
            key={member.id}
            profile={profiles.get(member.id)}
            member={member}
            project={selectedProject}
            showProfileLink={member.id === session.person.id}
            weekStart={weekStart}
          />)}
        </div>
      </section>}
    </div>
  );
}
