import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconEditStroked, IconFolderOpenStroked, IconPlus, IconSearch, IconUserAdd } from "@douyinfe/semi-icons";
import { Banner, Button, Card, Form, Input, Modal, Pagination, Select, Table, Tabs, Tag, TextArea, Toast } from "@douyinfe/semi-ui";
import type { ColumnProps } from "@douyinfe/semi-ui/lib/es/table/interface";
import { duties, dutyLabels } from "@yfp/contracts";
import type { MembershipInput, PersonInput, SessionView, ProjectCreateInput, ProjectMemberView, ProjectRecordView, ProjectStatus, ProjectUpdateInput, ProjectView, TeamView, WorkScenarioCheck, WorkScenarioField, WorkScenarioUpdateInput } from "@yfp/contracts";

import { getProjectIntegrationSlots } from "@/lib/ui-contributions";
import { projectHref, useWorkContext, useWorkspace } from "@/components/workspace";
import { EmptyPanel, ErrorPanel, LoadingPanel, PageHeader } from "@/components/states";
import { type MembershipDutyInput, type ProjectMemberDuty, type ProjectTreeNode, workApi } from "@/lib/work-api";
import { api } from "@/lib/api";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import { ProjectModulesPanel } from "@/components/project-modules";
import { ProjectWorkflowPanel } from "@/components/project-workflow";
import { ProjectLabelsPanel } from "@/components/project-labels";
import { ProjectMilestonesPanel } from "@/components/project-milestones";
import { ProjectOverviewPanel } from "@/components/project-overview";
import "@/pages/projects-page.css";



const wideModalWidth = "min(640px, calc(100vw - 32px))";
const compactModalWidth = "min(520px, calc(100vw - 32px))";

type ProjectFormValues = {
  /** A working status, or "archived" for 已结项. */
  archived?: ProjectStatus | "archived";
  description?: string;
  goal?: string;
  key?: string;
  leadId?: string;
  dates?: [Date | string, Date | string] | null;
  name?: string;
  teamId?: string;
};
type MemberRoleValues = { role?: ProjectMemberView["role"]; selfGrantReason?: string };
type PersonFormValues = {
  jobTitle?: string;
  name?: string;
  openId?: string;
  responsibilities?: string;
  skills?: string;
};
type ScenarioFormValues = {
  preset?: ProjectRecordView["scenario"]["preset"];
  defaultView?: ProjectRecordView["scenario"]["defaultView"];
  visibleFields?: WorkScenarioField[];
  enabledChecks?: WorkScenarioCheck[];
  reason?: string;
};

const scenarioFieldLabels: Record<WorkScenarioField, string> = {
  priority: "优先级",
  targetDate: "目标日期",
  acceptance: "验收标准",
};
const scenarioCheckLabels: Record<WorkScenarioCheck, string> = {
  overdue: "承诺逾期",
  blocked: "阻塞",
  unassigned: "未分派",
  intake: "待接收请求",
  review: "待审核",
  capacity: "容量",
  dependency: "依赖",
  report: "工作报告",
  handoff: "移交待处理",
  wip: "在制品超限",
};


function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function scopeFor(tenantId: string, personId: string) {
  return [tenantId, personId] as const;
}

function withBusinessScope<T extends ProjectRecordView>(record: T, projects: ProjectView[]): T {
  const effective = projects.find(project => project.id === record.id);
  return { ...record, role: effective?.role ?? null, membershipVersion: effective?.membershipVersion ?? null, includeDescendants: effective?.includeDescendants ?? null };
}

type CreateProjectDialogProps = {
  teams?: TeamView[];
  parentProject?: ProjectRecordView;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
  triggerTheme?: "borderless" | "light" | "outline" | "solid";
};

function ProjectRoleTag({ project }: { project: ProjectRecordView }) {
  if (project.role === "manager") {
    return <span className="project-card__role">项目管理员</span>;
  }
  if (project.role === "member") {
    return <span className="project-card__role">项目成员</span>;
  }
  return <span className="project-card__role">仅目录可见</span>;
}


function CreateProjectDialog({ teams = [], parentProject, open, onOpenChange, hideTrigger = false, triggerTheme = "solid" }: CreateProjectDialogProps) {
  const { projectLineage, refreshSession, session } = useWorkspace();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const visible = open ?? uncontrolledOpen;
  const scope = scopeFor(session.tenant.id, session.person.id);
  const parentIndex = parentProject ? projectLineage.findIndex((project) => project.id === parentProject.id) : -1;
  const parentPath = parentProject
    ? parentIndex >= 0 ? projectLineage.slice(0, parentIndex + 1).map((project) => project.name).join(" / ") : parentProject.name
    : "";
  const setDialogOpen = (next: boolean) => {
    if (open === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  const createProject = useMutation({
    mutationFn: (input: ProjectCreateInput) => api.createProject(session.csrfToken, input),
    onSuccess: async (created) => {
      queryClient.invalidateQueries({ queryKey: ["projects", ...scope] });
      queryClient.invalidateQueries({ queryKey: ["project", ...scope, created.id] });
      queryClient.invalidateQueries({ queryKey: ["project-tree"] });
      queryClient.invalidateQueries({ queryKey: ["authorization", ...scope] });
      await refreshSession();
      setDialogOpen(false);
      Toast.success(`已创建项目“${created.name}”`);
      navigate(parentProject
        ? created.role ? projectHref("/tasks", created.id) : `/projects/${encodeURIComponent(created.id)}`
        : `/projects?project=${encodeURIComponent(created.id)}`);
    },
    onError: (error) => setFormError(errorMessage(error, parentProject ? "创建子项目失败" : "创建项目失败")),
  });

  function submit(values: ProjectFormValues) {
    setFormError(null);
    createProject.mutate({
      description: String(values.description ?? "").trim(),
      name: String(values.name ?? "").trim(),
      parentId: parentProject?.id ?? null,
      teamId: parentProject?.teamId ?? String(values.teamId ?? ""),
    });
  }

  const creatingChild = Boolean(parentProject);
  return (
    <>
      {!hideTrigger ? <Button disabled={!creatingChild && teams.length === 0} icon={<IconPlus />} onClick={() => setDialogOpen(true)} theme={triggerTheme} type="primary">
        {creatingChild ? "新建子项目" : "创建顶级项目"}
      </Button> : null}
      <Modal
        bodyStyle={modalBodyStyle}
        centered
        closable={!createProject.isPending}
        footer={null}
        maskClosable={!createProject.isPending}
        onCancel={() => {
          if (!createProject.isPending) setDialogOpen(false);
        }}
        title={parentProject ? `在“${parentProject.name}”下新建子项目` : "创建顶级项目"}
        visible={visible}
        width={wideModalWidth}
      >
        <div className="project-dialog">
          <p className="project-dialog__intro">{creatingChild ? "子项目归属当前项目，成员资格和访问范围独立管理。" : "创建者将成为项目管理员；顶级项目会出现在项目选择器中。"}</p>
          <Form<ProjectFormValues> autoScrollToError onSubmitFail={focusFirstInvalidField} className="project-dialog__form"
          initValues={{ description: "", name: "", teamId: parentProject?.teamId ?? teams[0]?.id ?? "" }}
          key={`${parentProject?.id ?? "root"}:${visible ? "open" : "closed"}`}
          onSubmit={submit}><Form.Input field="name" label="项目名称" maxLength={200} rules={[{ message: "请输入项目名称。", required: true }]} />
          {parentProject ? <div className="project-dialog__context"><div className="project-dialog__context-label">父项目路径</div><div className="project-dialog__context-value">{parentPath}</div></div> : <Form.Select
            field="teamId"
            label="所属团队"
            optionList={teams.map((team) => ({ label: team.name, value: team.id }))}
            rules={[{ message: "请选择所属团队。", required: true }]}
          />}
          <Form.TextArea field="description" label="项目说明" maxLength={4000} placeholder="说明项目目标、范围和约束" rows={4} />
          {formError ? <Banner bordered description={formError} fullMode={false} title={creatingChild ? "无法创建子项目" : "无法创建项目"} type="danger" /> : null}
          <div className="project-dialog__actions">
            <Button disabled={createProject.isPending} onClick={() => setDialogOpen(false)} theme="borderless">取消</Button>
            <Button disabled={createProject.isPending} htmlType="submit" loading={createProject.isPending}>{creatingChild ? "创建子项目" : "创建顶级项目"}</Button>
          </div></Form>
        </div>
      </Modal>
    </>
  );
}

const projectStatusLabels: Record<ProjectStatus, string> = { planning: "规划中", active: "进行中", paused: "暂停" };

/** 已结项 for archived projects, otherwise the working status. */
export function projectStatusLabel(project: { archived: boolean; status: ProjectStatus }) {
  return project.archived ? "已结项" : projectStatusLabels[project.status];
}

function isoDate(value: Date | string | undefined) {
  if (!value) return null;
  if (typeof value === "string") return value.slice(0, 10);
  const local = new Date(value.getTime() - value.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

function ProjectEditDialog({ project, triggerLabel = "编辑项目" }: { project: ProjectRecordView; triggerLabel?: string }) {
  const { refreshSession, session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingArchiveStateChange, setPendingArchiveStateChange] = useState<ProjectFormValues | null>(null);
  const scope = scopeFor(session.tenant.id, session.person.id);
  const members = useQuery({ queryKey: ["project-member-duties", project.id], queryFn: () => workApi.projectMembers(project.id), enabled: open });
  const updateProject = useMutation({
    mutationFn: (input: ProjectUpdateInput) => api.updateProject(project.id, session.csrfToken, input),
    onSuccess: async (updated) => {
      queryClient.invalidateQueries({ queryKey: ["projects", ...scope] });
      queryClient.invalidateQueries({ queryKey: ["project", ...scope, project.id] });
      queryClient.invalidateQueries({ queryKey: ["projectMembers", ...scope, project.id] });
      queryClient.invalidateQueries({ queryKey: ["authorization", ...scope] });
      await refreshSession();
      setOpen(false);
      setPendingArchiveStateChange(null);
      Toast.success(updated.archived ? `“${updated.name}”已归档` : project.archived ? `“${updated.name}”已恢复` : `“${updated.name}”已保存`);
    },
    onError: (error) => setFormError(errorMessage(error, "保存项目失败")),
  });

  function submit(values: ProjectFormValues, stateChangeConfirmed = false) {
    const requestedArchived = values.archived === "archived";
    setFormError(null);
    if (requestedArchived !== project.archived && !stateChangeConfirmed) {
      setPendingArchiveStateChange(values);
      return;
    }
    setPendingArchiveStateChange(null);
    const [start, end] = values.dates ?? [];
    updateProject.mutate({
      archived: requestedArchived,
      description: String(values.description ?? "").trim(),
      name: String(values.name ?? "").trim(),
      version: project.rowVersion,
      ...(requestedArchived || values.archived === undefined ? {} : { status: values.archived as ProjectStatus }),
      ...(requestedArchived ? {} : {
        goal: String(values.goal ?? "").trim(),
        key: String(values.key ?? project.key).trim().toUpperCase(),
        leadId: values.leadId && values.leadId !== "__none__" ? values.leadId : null,
        startDate: isoDate(start),
        endDate: isoDate(end),
      }),
    });
  }

  return (
    <>
      <Button icon={<IconEditStroked />} onClick={() => { setFormError(null); setPendingArchiveStateChange(null); setOpen(true); }} size="small" theme="outline">
        {triggerLabel}
      </Button>
      <Modal
        bodyStyle={modalBodyStyle}
        centered
        closable={!updateProject.isPending}
        footer={null}
        maskClosable={!updateProject.isPending}
        onCancel={() => {
          if (!updateProject.isPending) {
            setOpen(false);
          }
        }}
        title={project.archived ? "恢复或编辑项目" : "编辑或归档项目"}
        visible={open}
        width={wideModalWidth}
      >
        <div className="project-dialog">
          <p className="project-dialog__intro">归档会阻止新的业务写入；服务端会在存在未完成工作项、待审批提案或运行中的后台作业时拒绝归档。</p>
          <Form<ProjectFormValues> autoScrollToError onSubmitFail={focusFirstInvalidField} className="project-dialog__form"
          initValues={{
            archived: project.archived ? "archived" : project.status,
            description: project.description,
            goal: project.goal,
            key: project.key,
            leadId: project.leadId ?? "__none__",
            dates: project.startDate && project.endDate ? [project.startDate, project.endDate] : null,
            name: project.name,
          }}
          key={`${project.rowVersion}:${open ? "open" : "closed"}`}
          onSubmit={values => submit(values)}><Form.Input field="name" label="项目名称" maxLength={200} rules={[{ message: "请输入项目名称。", required: true }]} />
          <div className="grid gap-4 sm:grid-cols-[160px_1fr]">
            <Form.Input extraText={`工作项编号如 ${project.key}-12；修改后旧编号仍可检索。`} field="key" label="编号前缀" maxLength={10} rules={[{ pattern: /^[A-Za-z][A-Za-z0-9]{1,9}$/, message: "2–10 位字母或数字，以字母开头。" }]} />
            <Form.Input extraText="一句话说明这个项目要达成什么，Agent 汇总与风险判断会参考。" field="goal" label="项目目标" maxLength={500} />
          </div>
          <Form.TextArea field="description" label="项目说明" maxLength={4000} rows={4} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Form.Select
              extraText="只有进行中的项目参与后台风险扫描。"
              field="archived"
              label="项目状态"
              optionList={[
                { label: "规划中", value: "planning" },
                { label: "进行中", value: "active" },
                { label: "暂停", value: "paused" },
                { label: "已结项（归档只读）", value: "archived" },
              ]}
            />
            <Form.Select
              field="leadId"
              filter
              label="项目负责人"
              loading={members.isPending}
              optionList={[
                { label: "未设置", value: "__none__" },
                ...(project.leadId && project.leadName && !(members.data ?? []).some(member => member.id === project.leadId) ? [{ label: project.leadName, value: project.leadId }] : []),
                ...(members.data ?? []).filter(member => member.active).map(member => ({ label: member.name, value: member.id })),
              ]}
            />
          </div>
          <Form.DatePicker field="dates" label="计划周期" style={{ width: "100%" }} type="dateRange" />
          {formError ? <Banner bordered description={formError} fullMode={false} title="无法保存项目" type="danger" /> : null}
          <div className="project-dialog__actions">
            <Button disabled={updateProject.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button>
            <Button disabled={updateProject.isPending} htmlType="submit" loading={updateProject.isPending}>保存更改</Button>
          </div></Form>
        </div>
      </Modal>
      {pendingArchiveStateChange ? <Modal
        bodyStyle={modalBodyStyle}
        centered
        closable={!updateProject.isPending}
        footer={null}
        maskClosable={!updateProject.isPending}
        onCancel={() => {
          if (!updateProject.isPending) setPendingArchiveStateChange(null);
        }}
        title={pendingArchiveStateChange.archived === "archived" ? "确认归档项目" : "确认恢复项目"}
        visible
        width={compactModalWidth}
      >
        <div className="flex flex-col gap-5">
          <p className="text-sm text-muted-foreground">{pendingArchiveStateChange.archived === "archived" ? "归档后，新的工作项、成员、可担任角色和集成写入将保持关闭；服务端仍会检查未完成工作项、待审批提案和运行中的后台作业。" : "恢复项目只会解除该项目自身的只读状态，不会自动恢复成员资格、安排或任何未提交的编辑。"}</p>
          <div className="flex justify-end gap-2">
            <Button disabled={updateProject.isPending} onClick={() => setPendingArchiveStateChange(null)} theme="borderless">取消</Button>
            <Button disabled={updateProject.isPending} loading={updateProject.isPending} onClick={() => submit(pendingArchiveStateChange, true)} type={pendingArchiveStateChange.archived === "archived" ? "danger" : "primary"}>确认{pendingArchiveStateChange.archived === "archived" ? "归档" : "恢复"}</Button>
          </div>
        </div>
      </Modal> : null}
    </>
  );
}

function InviteMemberDialog({ project }: { project: ProjectRecordView }) {
  const { refreshSession, session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const scope = scopeFor(session.tenant.id, session.person.id);
  const invite = useMutation({
    mutationFn: (input: PersonInput) => api.addPerson(project.id, session.csrfToken, input),
    onSuccess: async (person) => {
      queryClient.invalidateQueries({ queryKey: ["projectMembers", ...scope, project.id] });
      queryClient.invalidateQueries({ queryKey: ["projects", ...scope] });
      queryClient.invalidateQueries({ queryKey: ["authorization", ...scope] });
      await refreshSession();
      setOpen(false);
      Toast.success(`已将 ${person.name} 邀请为项目成员`);
    },
    onError: (error) => setFormError(errorMessage(error, "邀请项目成员失败")),
  });

  function submit(values: PersonFormValues) {
    setFormError(null);
    invite.mutate({
      jobTitle: String(values.jobTitle ?? "").trim(),
      name: String(values.name ?? "").trim(),
      openId: String(values.openId ?? "").trim(),
      responsibilities: String(values.responsibilities ?? "").trim(),
      skills: String(values.skills ?? "").split(/[，,\n]/).map((skill) => skill.trim()).filter(Boolean),
    });
  }

  return (
    <>
      <Button icon={<IconUserAdd />} onClick={() => setOpen(true)}>邀请成员</Button>
      <Modal
        bodyStyle={modalBodyStyle}
        centered
        closable={!invite.isPending}
        footer={null}
        maskClosable={!invite.isPending}
        onCancel={() => {
          if (!invite.isPending) {
            setOpen(false);
          }
        }}
        title="邀请项目成员"
        visible={open}
        width={wideModalWidth}
      >
        <div className="project-dialog">
          <p className="project-dialog__intro">使用受配置飞书应用范围约束的 open_id 邀请成员。若身份已存在，系统不会改写其全局资料或重置现有角色。</p>
          <Form<PersonFormValues> autoScrollToError onSubmitFail={focusFirstInvalidField} className="project-dialog__form"
          initValues={{ jobTitle: "", name: "", openId: "", responsibilities: "", skills: "" }}
          key={open ? "open" : "closed"}
          onSubmit={submit}><Form.Input field="name" label="姓名" maxLength={100} rules={[{ message: "请输入姓名。", required: true }]} />
          <div className="project-dialog__field-grid">
            <Form.Input field="jobTitle" label="职位" maxLength={100} />
            <Form.Input
              extraText="仅接受本租户预配置的应用身份。"
              field="openId"
              label="飞书 open_id"
              maxLength={200}
              placeholder="ou_xxx"
              rules={[{ message: "请输入飞书 open_id。", required: true }, { message: "open_id 格式应为 ou_ 后接字母、数字、下划线或连字符。", pattern: /^ou_[A-Za-z0-9_-]+$/ }]}
            />
          </div>
          <Form.Input field="skills" label="技能" maxLength={2400} placeholder="用逗号分隔，例如：TypeScript，PostgreSQL" />
          <Form.TextArea field="responsibilities" label="职责与经验" maxLength={2000} rows={4} />
          {formError ? <Banner bordered description={formError} fullMode={false} title="无法邀请成员" type="danger" /> : null}
          <div className="project-dialog__actions">
            <Button disabled={invite.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button>
            <Button disabled={invite.isPending} htmlType="submit" loading={invite.isPending}>发送邀请</Button>
          </div></Form>
        </div>
      </Modal>
    </>
  );
}

const SELF_GRANT_DENIED_HINT = "组织管理员不能给自己授予项目权限，请由其他组织管理员或该项目管理员操作。";

/**
 * How an organization admin who does not manage this project may change their own access to it: not at all while
 * another admin could do it, or, as the only admin, with a reason the audit keeps. Null when ordinary rules apply.
 */
function selfGrantRule(session: SessionView, project: ProjectRecordView): "denied" | "reason" | null {
  if (!session.isAdmin || project.role === "manager") return null;
  return session.soleAdmin ? "reason" : "denied";
}

function MemberRoleDialog({ member, project }: { member: ProjectMemberView; project: ProjectRecordView }) {
  const { refreshSession, session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const scope = scopeFor(session.tenant.id, session.person.id);
  const saveRole = useMutation({
    mutationFn: (input: MembershipInput) => api.setProjectMember(project.id, session.csrfToken, input),
    onSuccess: async (updated) => {
      queryClient.invalidateQueries({ queryKey: ["projectMembers", ...scope, project.id] });
      queryClient.invalidateQueries({ queryKey: ["project", ...scope, project.id] });
      queryClient.invalidateQueries({ queryKey: ["projects", ...scope] });
      queryClient.invalidateQueries({ queryKey: ["authorization", ...scope] });
      await refreshSession();
      setOpen(false);
      Toast.success(`${updated.name} 的项目角色已更新`);
    },
    onError: (error) => setFormError(errorMessage(error, "更新项目角色失败")),
  });

  const selfRule = member.id === session.person.id ? selfGrantRule(session, project) : null;

  function submit(values: MemberRoleValues) {
    const role = values.role ?? member.role;
    setFormError(null);
    saveRole.mutate({
      ...(selfRule === "reason" ? { selfGrantReason: values.selfGrantReason?.trim() } : {}),
      expectedVersion: member.membershipVersion,
      personId: member.id,
      role,
      includeDescendants: role === "manager" && member.includeDescendants,
      duties: member.duties,
      responsibleModules: member.responsibleModules,
      acceptingWork: member.acceptingWork,
      validUntil: member.validUntil,
    });
  }

  return (
    <>
      <Button onClick={() => { setFormError(null); setOpen(true); }} size="small" theme="outline">更改角色</Button>
      <Modal
        bodyStyle={modalBodyStyle}
        centered
        closable={!saveRole.isPending}
        footer={null}
        maskClosable={!saveRole.isPending}
        onCancel={() => {
          if (!saveRole.isPending) {
            setOpen(false);
          }
        }}
        title={`更改 ${member.name} 的项目角色`}
        visible={open}
        width={compactModalWidth}
      >
        <Form<MemberRoleValues> autoScrollToError onSubmitFail={focusFirstInvalidField} className="project-dialog__form"
        initValues={{ role: member.role }}
        key={`${member.membershipVersion}:${open ? "open" : "closed"}`}
        onSubmit={submit}><p className="project-dialog__intro">至少保留一位在职项目管理员。服务端会拒绝会造成最后一位活跃管理员降级的并发更改。</p>
        <Form.Select disabled={selfRule === "denied"} field="role" label="项目角色" optionList={[{ label: "项目管理员", value: "manager" }, { label: "项目成员", value: "member" }]} />
        {selfRule === "denied" ? <Banner bordered closeIcon={null} description={SELF_GRANT_DENIED_HINT} fullMode={false} type="info" /> : null}
        {selfRule === "reason" ? <Form.TextArea field="selfGrantReason" label="理由（你是唯一的组织管理员，调整自己的项目权限会记入审计）" maxLength={300} rows={2}
          rules={[{ required: true, whitespace: true, message: "请填写理由。" }]} /> : null}
        {formError ? <Banner bordered description={formError} fullMode={false} title="无法更改角色" type="danger" /> : null}
        <div className="project-dialog__actions">
          <Button disabled={saveRole.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button>
          <Button disabled={saveRole.isPending || selfRule === "denied"} htmlType="submit" loading={saveRole.isPending}>保存角色</Button>
        </div></Form>
      </Modal>
    </>
  );
}

function RemoveMemberDialog({ member, project }: { member: ProjectMemberView; project: ProjectRecordView }) {
  const { refreshSession, session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const scope = scopeFor(session.tenant.id, session.person.id);
  const removeMember = useMutation({
    mutationFn: () => api.removeProjectMember(project.id, member.id, session.csrfToken, member.membershipVersion),
    onSuccess: async () => {
      queryClient.invalidateQueries({ queryKey: ["projectMembers", ...scope, project.id] });
      queryClient.invalidateQueries({ queryKey: ["project", ...scope, project.id] });
      queryClient.invalidateQueries({ queryKey: ["projects", ...scope] });
      queryClient.invalidateQueries({ queryKey: ["authorization", ...scope] });
      await refreshSession();
      setOpen(false);
      Toast.success(`已移除 ${member.name}`);
    },
    onError: (error) => setFormError(errorMessage(error, "移除成员失败")),
  });

  return (
    <>
      <Button onClick={() => { setFormError(null); setOpen(true); }} size="small" theme="outline">移除</Button>
      <Modal
        bodyStyle={modalBodyStyle}
        centered
        closable={!removeMember.isPending}
        footer={null}
        maskClosable={!removeMember.isPending}
        onCancel={() => {
          if (!removeMember.isPending) {
            setOpen(false);
          }
        }}
        title={`移除 ${member.name}`}
        visible={open}
        width={compactModalWidth}
      >
        <div className="project-dialog">
          <p className="project-dialog__intro">有已分配工作项或待处理工作时，服务端会拒绝移除并说明需要先处理的工作。最后一位在职项目管理员也不能被移除。</p>
          {formError ? <Banner bordered description={formError} fullMode={false} title="无法移除成员" type="danger" /> : null}
          <div className="project-dialog__actions">
            <Button disabled={removeMember.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button>
            <Button disabled={removeMember.isPending} loading={removeMember.isPending} onClick={() => removeMember.mutate()} type="danger">确认移除</Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

type DirectoryCandidate = { id: string; name: string; jobTitle: string | null };

function candidateLabel(person: DirectoryCandidate) {
  return `${person.name}${person.jobTitle ? ` · ${person.jobTitle}` : ""}`;
}

function AddDirectoryMemberDialog({ project, members }: { project: ProjectRecordView; members: ProjectMemberView[] }) {
  const { session, refreshSession } = useWorkspace();
  const queryClient = useQueryClient();
  const scope = scopeFor(session.tenant.id, session.person.id);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<DirectoryCandidate[]>([]);
  const [role, setRole] = useState<"manager" | "member">("member");
  const [reason, setReason] = useState("");
  const [failures, setFailures] = useState<string[]>([]);
  const selfRule = selfGrantRule(session, project);
  const choosingSelf = selfRule === "reason" && selected.some(person => person.id === session.person.id);
  const directory = useQuery({
    queryKey: ["adminPeople", session.tenant.id, session.person.id, page, search],
    queryFn: () => api.adminPeople(page, search), enabled: open,
  });
  const add = useMutation({
    mutationFn: async (people: DirectoryCandidate[]) => {
      const added: string[] = [];
      const failed: { person: DirectoryCandidate; error: unknown }[] = [];
      for (const person of people) {
        try {
          await api.setProjectMember(project.id, session.csrfToken, {
            personId: person.id,
            role,
            expectedVersion: null,
            includeDescendants: false,
            duties: ["executor"],
            responsibleModules: "",
            acceptingWork: true,
            validUntil: null,
            ...(choosingSelf && person.id === session.person.id ? { selfGrantReason: reason.trim() } : {}),
          });
          added.push(person.id);
        } catch (error) {
          failed.push({ person, error });
        }
      }
      return { added, failed };
    },
    onSuccess: async ({ added, failed }) => {
      if (added.length > 0) {
        queryClient.invalidateQueries({ queryKey: ["projectMembers", ...scope, project.id] });
        queryClient.invalidateQueries({ queryKey: ["project", ...scope, project.id] });
        queryClient.invalidateQueries({ queryKey: ["projects", ...scope] });
        queryClient.invalidateQueries({ queryKey: ["authorization", ...scope] });
        await refreshSession();
      }
      if (failed.length === 0) {
        setOpen(false);
        Toast.success(`已添加 ${added.length} 位项目成员`);
        return;
      }
      setSelected(failed.map(item => item.person));
      setFailures(failed.map(item => `${item.person.name}：${errorMessage(item.error, "无法添加成员")}`));
      if (added.length > 0) Toast.success(`已添加 ${added.length} 位项目成员`);
    },
  });
  const available = (directory.data?.items ?? []).filter(person => person.active && !members.some(member => member.id === person.id)
    && !(selfRule === "denied" && person.id === session.person.id));
  const optionList = [
    ...selected.filter(person => !available.some(candidate => candidate.id === person.id)),
    ...available,
  ].map(person => ({ label: candidateLabel(person), value: person.id }));
  function choose(ids: string[]) {
    const known = new Map<string, DirectoryCandidate>([...selected, ...available].map(person => [person.id, person]));
    setSelected(ids.flatMap(id => known.has(id) ? [known.get(id) as DirectoryCandidate] : []));
  }
  return <>
    <Button icon={<IconUserAdd />} onClick={() => { add.reset(); setSearch(""); setPage(1); setSelected([]); setFailures([]); setReason(""); setOpen(true); }}>添加组织成员</Button>
    <Modal title="添加组织成员" visible={open} width={wideModalWidth} bodyStyle={modalBodyStyle} centered
      closable={!add.isPending} maskClosable={!add.isPending} footer={null} onCancel={() => { if (!add.isPending) setOpen(false); }}>
      <div className="project-dialog">
        <p className="project-dialog__intro">选择已有的在职人员并授予项目角色，可一次选择多人，翻页或搜索时已选人员会保留。未预置人员请先到后台管理中添加；组织管理员本身不自动获得项目业务权限。</p>
        {selfRule === "denied" ? <Banner bordered closeIcon={null} description={`${SELF_GRANT_DENIED_HINT}候选中已隐藏你自己。`} fullMode={false} type="info" /> : null}
        <Input aria-label="搜索组织成员" placeholder="按姓名搜索" value={search} onChange={value => { setSearch(value); setPage(1); }} />
        {directory.isError ? <ErrorPanel error={directory.error} onRetry={() => directory.refetch()} /> : <>
          <Select aria-label="选择组织成员" placeholder="选择在职且未加入项目的成员（可多选）" loading={directory.isFetching} multiple
            optionList={optionList} value={selected.map(person => person.id)}
            onChange={value => choose(Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [])} style={{ width: "100%" }} />
          <div className="project-dialog__pagination">
            <Button theme="outline" disabled={page === 1 || directory.isFetching} onClick={() => setPage(page - 1)}>上一页</Button>
            <span>第 {page} 页 · 共 {directory.data?.total ?? 0} 位人员（隐藏已加入与停用人员）</span>
            <Button theme="outline" disabled={page * 25 >= (directory.data?.total ?? 0) || directory.isFetching} onClick={() => setPage(page + 1)}>下一页</Button>
          </div>
        </>}
        <Select aria-label="授予项目角色" value={role} onChange={value => setRole(value as "manager" | "member")}
          optionList={[{ label: "项目成员", value: "member" }, { label: "项目管理员", value: "manager" }]} style={{ width: "100%" }} />
        {choosingSelf ? <>
          <Banner bordered closeIcon={null} description="你是唯一的组织管理员，可以把自己加入项目，但需要填写理由，理由会记入审计记录。" fullMode={false} type="warning" />
          <TextArea aria-label="授权理由" maxLength={300} placeholder="例如：排查线上故障需要查看该项目工作项" rows={2} value={reason} onChange={setReason} />
        </> : null}
        {failures.length > 0 ? <Banner type="danger" fullMode={false} title={`${failures.length} 位成员未添加`} description={failures.join("；")} /> : null}
        <div className="project-dialog__actions">
          <Button theme="borderless" disabled={add.isPending} onClick={() => setOpen(false)}>取消</Button>
          <Button disabled={selected.length === 0 || directory.isFetching || add.isPending || (choosingSelf && !reason.trim())} loading={add.isPending}
            onClick={() => { setFailures([]); add.mutate(selected); }}>{selected.length > 1 ? `添加 ${selected.length} 位成员` : "添加成员"}</Button>
        </div>
      </div>
    </Modal>
  </>;
}

const MEMBERS_PER_PAGE = 20;

function ProjectMembers({ project }: { project: ProjectRecordView }) {
  const { session } = useWorkspace();
  const scope = scopeFor(session.tenant.id, session.person.id);
  const membersQuery = useQuery({
    queryKey: ["projectMembers", ...scope, project.id],
    queryFn: () => api.projectMembers(project.id),
  });
  const canManage = !project.archived && (session.isAdmin || project.role === "manager");
  const [memberQuery, setMemberQuery] = useState("");
  const [memberRole, setMemberRole] = useState<"all" | ProjectMemberView["role"]>("all");
  const [memberPage, setMemberPage] = useState(1);
  const columns = useMemo<ColumnProps<ProjectMemberView>[]>(() => [
    {
      dataIndex: "name",
      render: (_value: unknown, member: ProjectMemberView) => (
        <div className="flex flex-col"><span className="font-medium">{member.name}</span><span className="text-xs text-muted-foreground">{member.jobTitle || "未填写职位"}</span></div>
      ),
      title: "成员",
      width: 200,
    },
    {
      dataIndex: "role",
      render: (role: ProjectMemberView["role"]) => <Tag color={role === "manager" ? "green" : "grey"} size="small" type={role === "manager" ? "light" : "ghost"}>{role === "manager" ? "项目管理员" : "项目成员"}</Tag>,
      title: "角色",
      width: 140,
    },
    {
      dataIndex: "skills",
      render: (skills: string[]) => skills.length > 0 ? <div className="flex flex-wrap gap-1">{skills.map((skill) => <Tag color="grey" key={skill} size="small" type="ghost">{skill}</Tag>)}</div> : <span className="text-sm text-muted-foreground">未填写</span>,
      title: "技能",
      width: 200,
    },
    {
      dataIndex: "responsibilities",
      render: (value: string) => value || <span className="text-sm text-muted-foreground">未填写</span>,
      title: "职责与专长",
      width: 200,
    },
    {
      align: "right",
      fixed: "right",
      render: (_value: unknown, member: ProjectMemberView) => canManage ? <div className="flex justify-end gap-2"><MemberRoleDialog member={member} project={project} /><RemoveMemberDialog member={member} project={project} /></div> : null,
      title: "操作",
      width: canManage ? 200 : 1,
    },
  ], [canManage, project]);

  if (membersQuery.isPending) {
    return <LoadingPanel rows={4} />;
  }
  if (membersQuery.isError) {
    return <ErrorPanel error={membersQuery.error} onRetry={() => membersQuery.refetch()} title="无法加载项目成员" />;
  }
  if (membersQuery.data.length === 0) {
    return <EmptyPanel action={canManage ? session.isAdmin ? <AddDirectoryMemberDialog project={project} members={[]} /> : <InviteMemberDialog project={project} /> : undefined} description="当前项目尚未显示任何成员。" title="没有项目成员" />;
  }

  const needle = memberQuery.trim().toLowerCase();
  const filteredMembers = membersQuery.data.filter(member => (memberRole === "all" || member.role === memberRole)
    && (!needle || [member.name, member.jobTitle ?? "", member.responsibilities ?? "", ...member.skills].some(text => text.toLowerCase().includes(needle))));
  const memberPageCount = Math.max(1, Math.ceil(filteredMembers.length / MEMBERS_PER_PAGE));
  const pagedMembers = filteredMembers.slice((Math.min(memberPage, memberPageCount) - 1) * MEMBERS_PER_PAGE, Math.min(memberPage, memberPageCount) * MEMBERS_PER_PAGE);

  return (
    <section aria-labelledby="project-members-heading" className="project-manage-section project-members">
      <div className="project-manage-section__header">
        <div className="project-manage-section__copy">
          <h2 id="project-members-heading">项目成员</h2>
          <p>{project.archived ? "归档项目保留成员资料，不能再调整成员资格。" : "职位、技能和职责与专长来自成员的全局资料；当前项目可担任的角色请在“可担任角色”中维护。"}</p>
        </div>
        <div className="project-manage-section__actions">
          <Link className="project-manage-section__link" to="/settings">我的全局资料</Link>
          {(session.isAdmin || project.role === "manager") ? <Link className="project-manage-section__link" to={`/projects/${encodeURIComponent(project.id)}/manage?tab=duties`}>可担任角色、范围与有效期</Link> : null}
          {canManage ? session.isAdmin ? <AddDirectoryMemberDialog project={project} members={membersQuery.data} /> : <InviteMemberDialog project={project} /> : null}
        </div>
      </div>
      <div className="project-members__toolbar">
        <Input aria-label="搜索项目成员" className="project-members__search" onChange={value => { setMemberQuery(value); setMemberPage(1); }} placeholder="搜索姓名、职位或技能" prefix={<IconSearch />} showClear value={memberQuery} />
        <Select aria-label="成员角色" className="project-members__role" onChange={value => { setMemberRole(value as typeof memberRole); setMemberPage(1); }} optionList={[{ value: "all", label: "全部角色" }, { value: "manager", label: "项目管理员" }, { value: "member", label: "项目成员" }]} value={memberRole} />
        <span className="project-members__count">{filteredMembers.length === membersQuery.data.length ? `共 ${membersQuery.data.length} 人` : `${filteredMembers.length} / ${membersQuery.data.length} 人`}</span>
      </div>
      {filteredMembers.length === 0 ? <p className="project-members__none">没有符合条件的成员。</p> : null}
      <div className="project-members__table"><Table columns={columns} dataSource={pagedMembers} pagination={false} rowKey="id" scroll={{ x: "max(100%, 940px)", y: "var(--yfp-table-body-max-height)" }} /></div>
      <div className="project-members__mobile-list">
        {pagedMembers.map((member) => (
          <article className="project-member-row" key={member.id}>
            <div className="project-member-row__header">
              <div>
                <h3>{member.name}</h3>
                <p>{member.jobTitle || "未填写职位"}</p>
              </div>
              <Tag color={member.role === "manager" ? "green" : "grey"} size="small" type={member.role === "manager" ? "light" : "ghost"}>{member.role === "manager" ? "项目管理员" : "项目成员"}</Tag>
            </div>
            <div className="project-member-row__details">
              <div>
                <span>技能</span>
                {member.skills.length > 0 ? <div className="flex flex-wrap gap-1">{member.skills.map((skill) => <Tag color="grey" key={skill} size="small" type="ghost">{skill}</Tag>)}</div> : <p>未填写技能</p>}
              </div>
              <div>
                <span>职责与专长</span>
                <p>{member.responsibilities || "未填写职责与专长"}</p>
              </div>
            </div>
            {canManage ? <div className="project-member-row__actions"><MemberRoleDialog member={member} project={project} /><RemoveMemberDialog member={member} project={project} /></div> : null}
          </article>
        ))}
      </div>
      {filteredMembers.length > MEMBERS_PER_PAGE ? <Pagination className="project-members__pagination" currentPage={Math.min(memberPage, Math.ceil(filteredMembers.length / MEMBERS_PER_PAGE))} onPageChange={setMemberPage} pageSize={MEMBERS_PER_PAGE} showTotal total={filteredMembers.length} /> : null}
    </section>
  );
}

function findProjectTreeNode(nodes: ProjectTreeNode[], projectId: string): ProjectTreeNode | null {
  for (const node of nodes) {
    if (node.id === projectId) return node;
    const descendant = findProjectTreeNode(node.children, projectId);
    if (descendant) return descendant;
  }
  return null;
}

const directoryPageSize = 24;

type ProjectCardSummary = {
  open: number;
  active: number;
  overdue: number;
  /** With all sub-projects, for managers who may manage them. */
  tree: { open: number; active: number; overdue: number; projects: number } | null;
};


function ProjectSummaryCounts({
  pending,
  summary,
  unavailable,
}: {
  pending: boolean;
  summary: ProjectCardSummary | undefined;
  unavailable: boolean;
}) {
  if (pending) return <span className="project-card__summary-state">概况加载中…</span>;
  if (unavailable || !summary) return <span className="project-card__summary-state">概况暂不可用</span>;
  return <dl className="project-card__counts">
    <div><dt>未完成</dt><dd>{summary.open}</dd></div>
    <div><dt>进行中</dt><dd>{summary.active}</dd></div>
    <div><dt>承诺逾期</dt><dd>{summary.overdue}</dd></div>
    {summary.tree ? <p className="project-card__tree" title={`本项目及 ${summary.tree.projects - 1} 个子项目合计`}>
      含子项目：未完成 {summary.tree.open} · 进行中 {summary.tree.active} · <span data-alert={summary.tree.overdue > 0 || undefined}>逾期 {summary.tree.overdue}</span>
    </p> : null}
  </dl>;
}

function ProjectCard({
  entryLabel,
  entryTo,
  project,
  summary,
  summaryPending,
  summaryUnavailable,
}: {
  entryLabel: string;
  entryTo: string;
  project: ProjectRecordView;
  summary: ProjectCardSummary | undefined;
  summaryPending: boolean;
  summaryUnavailable: boolean;
}) {
  const { session } = useWorkspace();
  const canOpenManagement = session.isAdmin || project.role !== null;
  return <Card className="project-card">
    <div className="project-card__content">
      <div className="project-card__header">
        <span aria-hidden className="project-card__icon"><IconFolderOpenStroked size="large" /></span>
        <div className="project-card__heading">
          <Link className="project-card__title" to={entryTo}>{project.name}</Link>
          <div className="project-card__meta">
            <span className={`project-card__status is-${project.archived ? "closed" : project.status}`}>{projectStatusLabel(project)}</span>
            {project.leadName ? <span className="project-card__lead">负责人 {project.leadName}</span> : null}
            <ProjectRoleTag project={project} />
          </div>
        </div>
      </div>
      <p className="project-card__description">{project.description || "尚未补充项目说明。"}</p>
      {project.role === null
        ? <span className="project-card__summary-state">仅可浏览下级项目</span>
        : <ProjectSummaryCounts pending={summaryPending} summary={summary} unavailable={summaryUnavailable} />}
      <div className="project-card__actions">
        <Link className="project-card__entry" to={entryTo}>{entryLabel}</Link>
        {canOpenManagement ? <Link aria-label={`管理项目 ${project.name}`} className="project-card__manage" to={`/projects/${encodeURIComponent(project.id)}/manage`}>管理</Link> : null}
      </div>
    </div>
  </Card>;
}

function ProjectDirectoryCards({
  emptyAction,
  emptyDescription,
  emptyTitle,
  projects,
  rootEntries = false,
}: {
  emptyAction?: ReactNode;
  emptyDescription: string;
  emptyTitle: string;
  projects: ProjectTreeNode[];
  rootEntries?: boolean;
}) {
  const { session } = useWorkspace();
  const { projects: businessProjects } = useWorkContext();
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [page, setPage] = useState(1);
  const scope = scopeFor(session.tenant.id, session.person.id);
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const matchingProjects = useMemo(() => [...projects]
    .filter((project) => project.name.toLocaleLowerCase().includes(normalizedSearch))
    .map(project => withBusinessScope(project, businessProjects))
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id)), [normalizedSearch, projects, businessProjects]);
  const activeProjects = matchingProjects.filter((project) => !project.archived);
  const archivedProjects = matchingProjects.filter((project) => project.archived);
  const displayedProjects = showArchived ? matchingProjects : activeProjects;
  const totalPages = Math.max(1, Math.ceil(displayedProjects.length / directoryPageSize));
  const currentPage = Math.min(page, totalPages);
  const pageProjects = displayedProjects.slice((currentPage - 1) * directoryPageSize, currentPage * directoryPageSize);
  const pageActiveProjects = pageProjects.filter((project) => !project.archived);
  const pageArchivedProjects = pageProjects.filter((project) => project.archived);
  const summaryIds = pageProjects.filter((project) => project.role !== null).map((project) => project.id).sort();
  const summariesQuery = useQuery({
    queryKey: ["project-work-summaries", ...scope, summaryIds],
    queryFn: () => workApi.projectWorkSummaries(summaryIds),
    enabled: summaryIds.length > 0,
  });
  const summaryByProjectId = useMemo(() => new Map<string, ProjectCardSummary>(
    (summariesQuery.data?.items ?? []).map((summary): [string, ProjectCardSummary] => [summary.projectId, summary]),
  ), [summariesQuery.data]);
  const emptyStateAction = normalizedSearch
    ? <Button onClick={() => { setSearch(""); setPage(1); }} size="small" theme="outline">清除搜索</Button>
    : !showArchived && archivedProjects.length > 0
      ? <Button onClick={() => { setShowArchived(true); setPage(1); }} size="small" theme="outline">显示已归档项目</Button>
      : emptyAction;
  const pageGroups = [
    { archived: false, items: pageActiveProjects },
    { archived: true, items: pageArchivedProjects },
  ].filter((group) => group.items.length > 0);

  if (displayedProjects.length === 0) {
    return <EmptyPanel action={emptyStateAction} description={normalizedSearch ? "尝试其他项目名称，或清除搜索后查看全部项目。" : emptyDescription} title={normalizedSearch ? "没有匹配的项目" : emptyTitle} />;
  }

  return <div className="project-directory">
    <div className="project-directory__toolbar">
      <Input
        aria-label="按项目名称搜索"
        className="project-directory__search"
        onChange={(value) => { setSearch(value); setPage(1); }}
        placeholder="搜索项目名称"
        value={search}
      />
      <span className="project-directory__result-count">共 {displayedProjects.length} 个项目</span>
      {archivedProjects.length > 0 ? <Button
        onClick={() => { setShowArchived((visible) => !visible); setPage(1); }}
        size="small"
        theme="outline"
      >
        {showArchived ? `隐藏已归档（${archivedProjects.length}）` : `显示已归档（${archivedProjects.length}）`}
      </Button> : null}
    </div>
    {pageGroups.map((group) => <section
      aria-label={group.archived ? "已归档项目" : "进行中的项目"}
      className={group.archived ? "project-directory__archived" : undefined}
      key={group.archived ? "archived" : "active"}
    >
      {group.archived ? <h3>已归档</h3> : null}
      <div className="project-card-grid">
        {group.items.map((project) => {
          const summary = summaryByProjectId.get(project.id);
          const entryTo = rootEntries
            ? `/projects?project=${encodeURIComponent(project.id)}`
            : project.role !== null ? projectHref("/tasks", project.id) : `/projects/${encodeURIComponent(project.id)}`;
          return <ProjectCard
            entryLabel={rootEntries || project.role === null ? "查看子项目" : "查看工作项"}
            entryTo={entryTo}
            key={project.id}
            project={project}
            summary={summary}
            summaryPending={project.role !== null && summariesQuery.isPending}
            summaryUnavailable={project.role !== null && (summariesQuery.isError || (!summariesQuery.isPending && !summary))}
          />;
        })}
      </div>
    </section>)}
    {displayedProjects.length > directoryPageSize ? <div className="project-directory__pagination">
      <Pagination
        currentPage={currentPage}
        onPageChange={setPage}
        pageSize={directoryPageSize}
        showTotal
        size="small"
        total={displayedProjects.length}
      />
    </div> : null}
  </div>;
}


type DutyValues = {
  role?: "manager" | "member";
  includeDescendants?: "yes" | "no";
  duties?: MembershipDutyInput["duties"];
  responsibleModules?: string;
  acceptingWork?: "yes" | "no";
  validUntil?: Date | string | null;
};


function ProjectDutyDialog({ member, project, onSaved }: { member: ProjectMemberDuty; project: ProjectRecordView; onSaved: () => void }) {
  const { session, refreshSession } = useWorkspace();
  const queryClient = useQueryClient();
  const scope = scopeFor(session.tenant.id, session.person.id);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (input: MembershipDutyInput) => workApi.setProjectMemberDuty(project.id, input, session.csrfToken),
  });

  function submit(values: DutyValues) {
    const role = values.role ?? member.role;
    const validUntilDate = values.validUntil instanceof Date
      ? `${values.validUntil.getFullYear()}-${String(values.validUntil.getMonth() + 1).padStart(2, "0")}-${String(values.validUntil.getDate()).padStart(2, "0")}`
      : String(values.validUntil ?? "").slice(0, 10);
    setError(null);
    save.mutate({
      personId: member.id,
      role,
      expectedVersion: member.membershipVersion,
      includeDescendants: role === "manager" && values.includeDescendants === "yes",
      duties: values.duties ?? member.duties,
      responsibleModules: String(values.responsibleModules ?? "").trim(),
      acceptingWork: values.acceptingWork === "yes",
      validUntil: validUntilDate ? `${validUntilDate}T23:59:59+08:00` : null,
    }, {
      onSuccess: async () => {
        queryClient.invalidateQueries({ queryKey: ["authorization", ...scope] });
        await refreshSession();
        setOpen(false);
        onSaved();
        Toast.success(`${member.name} 的可担任角色已保存`);
      },
      onError: reason => setError(errorMessage(reason, "无法保存可担任角色")),
    });
  }

  return (
    <>
      <Button disabled={project.archived} onClick={() => { setError(null); setOpen(true); }} size="small" theme="outline">编辑可担任角色</Button>
      <Modal
        bodyStyle={modalBodyStyle}
        centered
        closable={!save.isPending}
        footer={null}
        maskClosable={!save.isPending}
        onCancel={() => { if (!save.isPending) setOpen(false); }}
        title={`编辑 ${member.name} 的可担任角色`}
        visible={open}
        width={wideModalWidth}
      >
        <Form<DutyValues>
          autoScrollToError
          className="project-dialog__form project-duty-dialog__form"
          initValues={{
            role: member.role,
            includeDescendants: member.includeDescendants ? "yes" : "no",
            duties: member.duties,
            responsibleModules: member.responsibleModules,
            acceptingWork: member.acceptingWork ? "yes" : "no",
            validUntil: member.validUntil?.slice(0, 10) ?? "",
          }}
          key={`${member.membershipVersion}:${open ? "open" : "closed"}`}
          onSubmit={submit}
          onSubmitFail={focusFirstInvalidField}
        >
          <p className="project-dialog__intro">这些设置只作用于当前项目；成员的职位、技能和职责与专长请在个人资料中维护。</p>
          <Form.Section text="角色与范围">
            <div className="project-dialog__field-grid">
              <Form.Select
                extraText="角色决定项目内的管理权限。"
                field="role"
                label="项目角色"
                optionList={[{ label: "项目成员", value: "member" }, { label: "项目管理员", value: "manager" }]}
              />
              <Form.Select
                extraText="仅项目管理员可包含获授权子项目。"
                field="includeDescendants"
                label="管理后代范围"
                optionList={[{ label: "仅当前项目", value: "no" }, { label: "包含获授权子项目", value: "yes" }]}
              />
            </div>
          </Form.Section>
          <Form.Section text="可担任角色与协作范围">
            <div className="project-dialog__form-stack">
              <Form.Select
                extraText="用于推荐人选和待认领提醒；项目按可担任角色限定时，也决定能否担任对应角色。"
                field="duties"
                label="可担任"
                maxTagCount={6}
                multiple
                optionList={duties.map(duty => ({ label: dutyLabels[duty], value: duty }))}
              />
              <Form.Input
                extraText="仅作协作说明，不会形成硬性派单资格。"
                field="responsibleModules"
                label="负责模块"
                maxLength={1000}
                placeholder="例如：前端结算、服务端规则"
              />
            </div>
          </Form.Section>
          <Form.Section text="接单与有效期">
            <div className="project-dialog__field-grid">
              <Form.Select
                extraText="暂停接单的成员不会成为新安排候选人。"
                field="acceptingWork"
                label="接收新工作"
                optionList={[{ label: "接收新工作", value: "yes" }, { label: "暂不接收", value: "no" }]}
              />
              <Form.DatePicker
                extraText="留空表示成员资格持续有效。"
                field="validUntil"
                format="yyyy-MM-dd"
                label="成员有效至"
              />
            </div>
          </Form.Section>
          {error ? <Banner bordered description={error} fullMode={false} title="无法保存可担任角色" type="danger" /> : null}
          <div className="project-dialog__actions">
            <Button disabled={save.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button>
            <Button disabled={save.isPending} htmlType="submit" loading={save.isPending} type="primary">保存</Button>
          </div>
        </Form>
      </Modal>
    </>
  );
}

function ProjectDutiesPanel({ project }: { project: ProjectRecordView }) {
  const { session } = useWorkspace();
  const duties = useQuery({ queryKey: ["project-member-duties", project.id], queryFn: () => workApi.projectMembers(project.id) });
  const canManage = (session.isAdmin || project.role === "manager") && !project.archived;
  if (duties.isPending) return <LoadingPanel rows={4} />;
  if (duties.isError) return <ErrorPanel error={duties.error} onRetry={() => duties.refetch()} title="无法加载可担任角色" />;

  return (
    <section aria-labelledby="project-duties-heading" className="project-manage-section project-duties">
      <div className="project-manage-section__header">
        <div className="project-manage-section__copy">
          <h2 id="project-duties-heading">成员可担任角色</h2>
          <p>全局能力资料用于了解成员专长；以下设置决定其在当前项目可担任的角色、协作范围和接单状态。</p>
        </div>
      </div>
      <p className="project-manage-section__note">负责范围仅作协作说明，不会替代可担任角色、接单状态或有效期的资格校验。</p>
      <div className="project-duty-list">
        {duties.data.map(member => (
          <article className="project-duty-row" key={member.id}>
            <div className="project-duty-row__header">
              <div>
                <h3>{member.name}</h3>
                <p>{member.jobTitle || "未填写职位"}</p>
              </div>
              <div className="project-duty-row__status">
                <Tag color={member.active ? "green" : "grey"} size="small" type="ghost">{member.active ? "在职" : "停用"}</Tag>
                <Tag color={member.acceptingWork ? "green" : "grey"} size="small" type="ghost">{member.acceptingWork ? "接收新工作" : "暂停接单"}</Tag>
              </div>
            </div>
            <div className="project-duty-row__content">
              <div className="project-duty-row__profile">
                <span className="project-duty-row__label">能力资料</span>
                {member.skills.length ? <div className="flex flex-wrap gap-1">{member.skills.map(skill => <Tag color="grey" key={skill} size="small" type="ghost">{skill}</Tag>)}</div> : <p>未填写技能</p>}
                <p>{member.responsibilities || "未填写职责与专长"}</p>
              </div>
              <dl className="project-duty-row__facts">
                <div>
                  <dt>项目角色</dt>
                  <dd><Tag color={member.role === "manager" ? "green" : "grey"} size="small" type={member.role === "manager" ? "light" : "ghost"}>{member.role === "manager" ? "项目管理员" : "项目成员"}</Tag>{member.role === "manager" ? <Tag color={member.includeDescendants ? "blue" : "grey"} size="small" type="ghost">{member.includeDescendants ? "包含子项目" : "仅当前项目"}</Tag> : null}</dd>
                </div>
                <div>
                  <dt>可担任</dt>
                  <dd>{member.duties.length ? member.duties.map(duty => <Tag color="blue" key={duty} size="small" type="ghost">{dutyLabels[duty]}</Tag>) : <span>未设置</span>}</dd>
                </div>
                <div><dt>负责范围</dt><dd>{member.responsibleModules || "未指定"}</dd></div>
                <div><dt>成员有效至</dt><dd>{member.validUntil ?? "未设置"}</dd></div>
              </dl>
            </div>
            {canManage ? <div className="project-duty-row__actions"><ProjectDutyDialog member={member} onSaved={() => duties.refetch()} project={project} /></div> : null}
          </article>
        ))}
      </div>
    </section>
  );
}
function ProjectScenarioSettings({ project }: { project: ProjectRecordView }) {
  const { refreshSession, session } = useWorkspace();
  const queryClient = useQueryClient();
  const scope = scopeFor(session.tenant.id, session.person.id);
  const [formError, setFormError] = useState<string | null>(null);
  const scenarioQuery = useQuery({ queryKey: ["work-scenario", project.id], queryFn: () => workApi.scenario(project.id) });
  const save = useMutation({
    mutationFn: (input: WorkScenarioUpdateInput) => workApi.updateScenario(project.id, input, session.csrfToken),
  });

  if (scenarioQuery.isPending) return <section aria-label="协作流程配置" className="project-manage-section"><LoadingPanel rows={3} /></section>;
  if (scenarioQuery.isError) return <section aria-label="协作流程配置" className="project-manage-section"><ErrorPanel error={scenarioQuery.error} onRetry={() => scenarioQuery.refetch()} title="无法读取协作流程配置" /></section>;

  const scenario = scenarioQuery.data;
  const canEdit = scenario.canEdit && !project.archived;
  function submit(values: ScenarioFormValues) {
    const preset = values.preset ?? scenario.preset;
    const defaultView = values.defaultView ?? scenario.defaultView;
    const visibleFields = values.visibleFields ?? [];
    const enabledChecks = values.enabledChecks ?? [];
    const reason = String(values.reason ?? "").trim();
    if (!reason) return setFormError("请说明本次配置调整的原因。");
    if (preset === "strict" && !visibleFields.includes("acceptance")) return setFormError("严格安排必须显示验收标准。");
    setFormError(null);
    save.mutate({ expectedVersion: scenario.version, settings: { preset, defaultView, visibleFields, enabledChecks }, reason }, {
      onSuccess: async updated => {
        queryClient.setQueryData(["work-scenario", project.id], updated);
        void queryClient.invalidateQueries({ queryKey: ["work-context"] });
        void queryClient.invalidateQueries({ queryKey: ["work-items", project.id] });
        void queryClient.invalidateQueries({ queryKey: ["work-summary", project.id] });
        void queryClient.invalidateQueries({ queryKey: ["project-work-summaries"] });
        void queryClient.invalidateQueries({ queryKey: ["project", ...scope, project.id] });
        void queryClient.invalidateQueries({ queryKey: ["projects", ...scope] });
        void queryClient.invalidateQueries({ queryKey: ["project-tree", ...scope] });
        await refreshSession();
        Toast.success("协作流程配置已保存；只影响后续新建或显式迁移的工作项。");
      },
      onError: failure => setFormError(errorMessage(failure, "无法保存协作流程配置；当前输入已保留。")),
    });
  }

  return <section aria-labelledby="project-scenario-heading" className="project-manage-section project-scenario-settings">
    <div className="project-manage-section__header">
      <div className="project-manage-section__copy">
        <h2 id="project-scenario-heading">协作流程配置</h2>
        <p>当前版本 v{scenario.version}。流程变更只用于后续新建或显式迁移的工作项；既有工作项继续按其固定流程和版本显示与执行。默认视图与字段显示会在打开工作区时应用。</p>
      </div>
      <Tag color={scenario.preset === "simple" ? "cyan" : "purple"} type="light">{scenario.preset === "simple" ? "简洁协作" : "严格安排"}</Tag>
    </div>
    {!scenario.canEdit ? <Banner bordered closeIcon={null} description="当前身份可以查看配置，但只有该项目管理者可以保存变更。" fullMode={false} title="协作流程只读" type="info" /> : null}
    {project.archived ? <Banner bordered closeIcon={null} description="项目已归档，协作流程配置保持只读。" fullMode={false} title="项目已归档" type="warning" /> : null}
    <Form<ScenarioFormValues> autoScrollToError className="project-dialog__form project-scenario-settings__form" initValues={{ preset: scenario.preset, defaultView: scenario.defaultView, visibleFields: scenario.visibleFields, enabledChecks: scenario.enabledChecks, reason: "" }} key={`${project.id}:${scenario.version}`} onSubmit={submit} onSubmitFail={focusFirstInvalidField}>
      <div className="project-dialog__field-grid">
        <Form.Select disabled={!canEdit} field="preset" label="流程模板" optionList={[{ value: "strict", label: "严格安排（容量、评审、验收）" }, { value: "simple", label: "简洁协作（确认后开始与完成）" }]} />
        <Form.Select disabled={!canEdit} field="defaultView" label="默认工作项视图" optionList={[{ value: "table", label: "列表" }, { value: "board", label: "看板" }, { value: "gantt", label: "排期" }]} />
      </div>
      <Form.CheckboxGroup disabled={!canEdit} direction="horizontal" field="visibleFields" label="工作项字段显示">
        {(Object.keys(scenarioFieldLabels) as WorkScenarioField[]).map(field => <Form.Checkbox key={field} value={field}>{scenarioFieldLabels[field]}</Form.Checkbox>)}
      </Form.CheckboxGroup>
      <Form.CheckboxGroup disabled={!canEdit} direction="horizontal" field="enabledChecks" label="启用的管理检查">
        {(Object.keys(scenarioCheckLabels) as WorkScenarioCheck[]).map(check => <Form.Checkbox key={check} value={check}>{scenarioCheckLabels[check]}</Form.Checkbox>)}
      </Form.CheckboxGroup>
      <Form.TextArea disabled={!canEdit} field="reason" label="调整原因" maxLength={2000} rows={3} rules={[{ required: true, message: "请说明调整原因。" }]} />
      {formError ? <Banner bordered description={formError} fullMode={false} title="配置未保存" type="danger" /> : null}
      <div className="project-dialog__actions"><Button disabled={!canEdit || save.isPending} htmlType="submit" loading={save.isPending} type="primary">保存协作流程配置</Button></div>
    </Form>
  </section>;
}


const projectManageTabs = {
  settings: true,
  members: true,
  duties: true,
  modules: true,
  workflow: true,
  labels: true,
  integrations: true,
} as const satisfies Record<string, true>;

type ProjectManageTab = keyof typeof projectManageTabs;

function isProjectManageTab(tab: string | null): tab is ProjectManageTab {
  return tab !== null && tab in projectManageTabs;
}

export function ProjectsPage() {
  const { session } = useWorkspace();
  const { projects: businessProjects } = useWorkContext();
  const [params, setParams] = useSearchParams();
  const scope = scopeFor(session.tenant.id, session.person.id);
  const requestedRootId = params.get("project");
  const createOpen = params.get("create") === "1";
  const treeQuery = useQuery({
    queryKey: ["project-tree", ...scope],
    queryFn: workApi.projectTree,
  });
  const teamsQuery = useQuery({
    queryKey: ["teams", ...scope],
    queryFn: api.teams,
    enabled: session.isAdmin,
  });
  const rootProjects = useMemo(
    () => (treeQuery.data ?? [])
      .filter((project) => project.parentId === null)
      .map(project => withBusinessScope(project, businessProjects))
      .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id)),
    [treeQuery.data, businessProjects],
  );
  const activeRoots = useMemo(() => rootProjects.filter(project => !project.archived), [rootProjects]);
  const teams = teamsQuery.data ?? [];

  useEffect(() => {
    if (requestedRootId || activeRoots.length !== 1) return;
    const next = new URLSearchParams(params);
    next.set("project", activeRoots[0].id);
    setParams(next, { replace: true });
  }, [params, requestedRootId, activeRoots, setParams]);

  const setCreateOpen = (open: boolean) => {
    const next = new URLSearchParams(params);
    if (open) next.set("create", "1");
    else next.delete("create");
    setParams(next, { replace: true });
  };

  if (treeQuery.isPending || (session.isAdmin && teamsQuery.isPending)) {
    return <LoadingPanel rows={5} />;
  }
  if (treeQuery.isError || (session.isAdmin && teamsQuery.isError)) {
    const failedQuery = treeQuery.isError ? treeQuery : teamsQuery;
    return <ErrorPanel error={failedQuery.error} onRetry={() => failedQuery.refetch()} title="无法加载项目目录" />;
  }

  const rootCreateDialog = session.isAdmin
    ? <CreateProjectDialog hideTrigger onOpenChange={setCreateOpen} open={createOpen} teams={teams} />
    : undefined;
  if (!requestedRootId) {
    return <div className="page-layout">
      {rootCreateDialog}
      <PageHeader
        actions={session.isAdmin ? <Button disabled={teams.length === 0} icon={<IconPlus />} onClick={() => setCreateOpen(true)} theme="solid">创建顶级项目</Button> : undefined}
        description="选择顶级项目后查看其直接子项目。项目目录不会改变你的访问范围。"
        title="项目"
      />
      {session.isAdmin && teams.length === 0 ? <Banner bordered description="请先在管理页创建团队，才能创建顶级项目。" fullMode={false} title="尚未创建团队" type="warning" /> : null}
      <ProjectDirectoryCards
        emptyDescription={session.isAdmin ? "创建顶级项目后即可建立子项目或直接处理本项目工作项。" : "尚未加入可导航的项目，请联系项目管理员。"}
        emptyTitle={session.isAdmin ? "还没有顶级项目" : "没有可访问的项目"}
        projects={rootProjects}
        rootEntries
      />
    </div>;
  }

  const rootProject = rootProjects.find((project) => project.id === requestedRootId);
  if (!rootProject) {
    return <ErrorPanel error={new Error("指定的顶级项目不存在或已无权访问。")} title="无法打开顶级项目" />;
  }

  const canUseRootBusiness = rootProject.role !== null;
  const canManageRootMetadata = session.isAdmin || rootProject.role === "manager";
  const canCreateRootChild = canManageRootMetadata && !rootProject.archived;
  return <div className="page-layout">
    {rootCreateDialog}
    <PageHeader
      actions={<div className="flex flex-wrap gap-2">
        {canCreateRootChild ? <CreateProjectDialog parentProject={rootProject} /> : null}
        {canUseRootBusiness ? <Link className="project-page__action-link" to={projectHref("/tasks", rootProject.id)}>本项目工作项</Link> : null}
        {(session.isAdmin || rootProject.role !== null) ? <Link className="project-page__action-link project-page__action-link--secondary" to={`/projects/${encodeURIComponent(rootProject.id)}/manage`}>项目管理</Link> : null}
      </div>}
      description={rootProject.role === null ? "当前节点仅用于目录导航；可继续查看子项目。" : rootProject.archived ? "项目已归档，可继续查看历史子项目和工作项。" : "选择子项目进入工作项，或直接处理本项目工作项。"}
      title={rootProject.name}
    />
    {rootProject.archived ? <Banner bordered closeIcon={null} description="归档项目只读；恢复和项目资料维护仍在项目管理中执行。" fullMode={false} title="项目已归档" type="warning" /> : null}
    {canUseRootBusiness ? <ProjectOverviewPanel projectId={rootProject.id} /> : null}
    <section className="project-children-section" aria-labelledby="root-project-children">
      <div className="project-children-section__header">
        <h2 id="root-project-children">子项目</h2>
        <p>只显示直接子项目；访问内容按每个项目的权限决定。</p>
      </div>
      <ProjectDirectoryCards
        emptyDescription={canUseRootBusiness ? "这个项目可以直接处理工作项，无需继续建立子项目。" : "当前没有可继续进入的子项目。"}
        emptyTitle="还没有子项目"
        projects={rootProject.children}
      />
    </section>
  </div>;
}

export function ProjectPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { session } = useWorkspace();
  const { projects: businessProjects } = useWorkContext();
  const [params] = useSearchParams();
  const legacyTab = params.get("tab");
  const scope = scopeFor(session.tenant.id, session.person.id);
  const projectQuery = useQuery({
    queryKey: ["project", ...scope, projectId],
    queryFn: () => api.project(projectId as string),
    enabled: Boolean(projectId),
  });
  const treeQuery = useQuery({
    queryKey: ["project-tree", ...scope],
    queryFn: workApi.projectTree,
    enabled: Boolean(projectId),
  });

  if (!projectId) return <ErrorPanel error={new Error("项目链接缺少项目标识。")} title="无法打开项目" />;
  if (legacyTab === "milestones") return <Navigate replace to={`/projects/${encodeURIComponent(projectId)}/milestones`} />;
  if (isProjectManageTab(legacyTab)) {
    return <Navigate replace to={`/projects/${encodeURIComponent(projectId)}/manage?tab=${legacyTab}`} />;
  }
  if (projectQuery.isPending) return <LoadingPanel rows={4} />;
  if (projectQuery.isError) return <ErrorPanel error={projectQuery.error} onRetry={() => projectQuery.refetch()} title="无法打开项目" />;

  const project = withBusinessScope(projectQuery.data, businessProjects);
  const projectNode = treeQuery.data ? findProjectTreeNode(treeQuery.data, project.id) : null;
  const canUseBusiness = project.role !== null;
  const canManageMetadata = session.isAdmin || project.role === "manager";
  const canCreateChild = canManageMetadata && !project.archived;

  return <div className="page-layout">
    <PageHeader
      actions={<div className="flex flex-wrap gap-2">
        {canCreateChild ? <CreateProjectDialog parentProject={project} /> : null}
        {canUseBusiness ? <Link className="project-page__action-link" to={projectHref("/tasks", project.id)}>本项目工作项</Link> : null}
        {(session.isAdmin || canUseBusiness) ? <Link className="project-page__action-link project-page__action-link--secondary" to={`/projects/${encodeURIComponent(project.id)}/manage`}>项目管理</Link> : null}
      </div>}
      description={project.role === null ? "当前节点仅用于目录导航；可继续查看有权限的子项目。" : project.archived ? "项目已归档，可查看历史；新的业务写入保持只读。" : "可访问的子项目会直接打开工作项；仅目录可见的项目可继续查看下级项目。"}
      title={project.name}
    />
    {project.archived ? <Banner bordered closeIcon={null} description="归档项目只读；恢复和项目资料维护请前往项目管理。" fullMode={false} title="项目已归档" type="warning" /> : null}
    {canUseBusiness ? <ProjectOverviewPanel projectId={project.id} /> : null}
    <section className="project-children-section" aria-labelledby="project-children">
      <div className="project-children-section__header">
        <h2 id="project-children">子项目</h2>
        <p>只显示直接子项目；是否可进入由该项目的权限决定。</p>
      </div>
      {treeQuery.isPending ? <LoadingPanel rows={3} /> : treeQuery.isError ? <ErrorPanel error={treeQuery.error} onRetry={() => treeQuery.refetch()} title="无法加载子项目" /> : <ProjectDirectoryCards
        emptyDescription={canUseBusiness ? "这个节点可以直接处理工作项，无需继续建立子项目。" : "当前没有可继续进入的子项目。"}
        emptyTitle="还没有子项目"
        projects={projectNode?.children ?? []}
      />}
    </section>
  </div>;
}

export function ProjectManagePage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { session } = useWorkspace();
  const { projects: businessProjects } = useWorkContext();
  const [params, setParams] = useSearchParams();
  const scope = scopeFor(session.tenant.id, session.person.id);
  const requestedTab = params.get("tab");
  const requestedManageTab: ProjectManageTab = isProjectManageTab(requestedTab) ? requestedTab : "settings";
  const projectQuery = useQuery({
    queryKey: ["project", ...scope, projectId],
    queryFn: () => api.project(projectId as string),
    enabled: Boolean(projectId),
  });

  if (!projectId) return <ErrorPanel error={new Error("项目管理链接缺少项目标识。")} title="无法打开项目管理" />;
  // Milestones moved to their own project tab.
  if (requestedTab === "milestones") return <Navigate replace to={`/projects/${encodeURIComponent(projectId)}/milestones`} />;
  if (projectQuery.isPending) return <LoadingPanel rows={4} />;
  if (projectQuery.isError) return <ErrorPanel error={projectQuery.error} onRetry={() => projectQuery.refetch()} title="无法打开项目管理" />;

  const project = withBusinessScope(projectQuery.data, businessProjects);
  const canUseBusiness = project.role !== null;
  const canViewMemberSettings = session.isAdmin || canUseBusiness;
  const activeTab: ProjectManageTab = requestedManageTab === "integrations" && !canUseBusiness ? "settings" : requestedManageTab;
  const canEditMetadata = session.isAdmin || project.role === "manager";
  const canManageBusiness = project.role === "manager" && !project.archived;
  const projectIntegrationSlots = getProjectIntegrationSlots({ canManage: canManageBusiness, projectId: project.id });
  const projectAccess = project.role === "manager"
    ? "项目管理员"
    : project.role === "member"
      ? "项目成员"
      : session.isAdmin ? "组织管理员（无项目成员资格）" : "仅目录可见";
  const descendantScope = project.role === "manager"
    ? project.includeDescendants ? "当前项目及获授权子项目" : "仅当前项目"
    : "不适用";
  return <div className="page-layout project-manage-page">
    <PageHeader
      actions={<div className="flex flex-wrap gap-2">
        <Link className="project-page__action-link" to={`/projects/${encodeURIComponent(project.id)}`}>子项目</Link>
        {canUseBusiness ? <Link className="project-page__action-link" to={projectHref("/tasks", project.id)}>本项目工作项</Link> : null}
      </div>}
      description="在这里维护项目资料、成员和可担任的角色。"
      title={`${project.name} · 项目管理`}
    />
    {project.archived ? <Banner bordered closeIcon={null} description="项目已归档，业务写入已关闭。恢复仍需通过保留的项目设置命令完成。" fullMode={false} title="项目已归档" type="warning" /> : null}
    <div className="project-manage__tabs">
      <Tabs
        activeKey={activeTab}
        collapsible="auto"
        onChange={(next) => {
          if (!isProjectManageTab(next)) return;
          const nextParams = new URLSearchParams(params);
          nextParams.set("tab", next);
          setParams(nextParams, { replace: true });
        }}
        type="line"
      >
        <Tabs.TabPane itemKey="settings" tab="设置">
          {activeTab === "settings" ? canEditMetadata ? <>
            <section aria-labelledby="project-settings-heading" className="project-manage-section project-settings">
              <div className="project-manage-section__header">
                <div className="project-manage-section__copy">
                  <h2 id="project-settings-heading">项目概览</h2>
                  <p>管理项目名称、说明和归档状态。归档后仍可查看历史，业务写入由服务端保持关闭。</p>
                </div>
                <ProjectEditDialog project={project} triggerLabel={project.archived ? "恢复或编辑" : "编辑或归档"} />
              </div>
              <dl className="project-settings__summary">
                <div><dt>项目状态</dt><dd><Tag color={project.archived ? "grey" : project.status === "active" ? "green" : "orange"} size="small" type={project.archived ? "ghost" : "light"}>{projectStatusLabel(project)}</Tag></dd></div>
                <div><dt>编号前缀</dt><dd><code>{project.key}</code></dd></div>
                <div><dt>负责人</dt><dd>{project.leadName ?? "未设置"}</dd></div>
                <div><dt>计划周期</dt><dd>{project.startDate || project.endDate ? `${project.startDate ?? "?"} ~ ${project.endDate ?? "?"}` : "未设置"}</dd></div>
                <div><dt>项目层级</dt><dd>{project.parentId ? "子项目" : "顶级项目"}</dd></div>
                <div><dt>团队归属</dt><dd>{project.teamId ? "已关联团队" : "未关联团队"}</dd></div>
                <div><dt>我的访问</dt><dd>{projectAccess}</dd></div>
                <div><dt>后代管理范围</dt><dd>{descendantScope}</dd></div>
              </dl>
              <div className="project-settings__description">
                {project.goal ? <><h3>项目目标</h3><p>{project.goal}</p></> : null}
                <h3>项目说明</h3>
                <p>{project.description || "尚未补充项目说明。"}</p>
              </div>
            </section>
            <ProjectScenarioSettings project={project} />
          </> : <EmptyPanel description="只有项目管理员或组织管理员可以调整项目资料和归档状态。" title="无权管理项目设置" /> : null}
        </Tabs.TabPane>
        <Tabs.TabPane itemKey="members" tab="成员">
          {activeTab === "members" ? canViewMemberSettings ? <ProjectMembers project={project} /> : <EmptyPanel description="成员资格是项目业务权限的一部分，不能由层级元数据资格替代。" title="没有成员访问权限" /> : null}
        </Tabs.TabPane>
        <Tabs.TabPane itemKey="duties" tab="可担任角色">
          {activeTab === "duties" ? canViewMemberSettings ? <ProjectDutiesPanel project={project} /> : <EmptyPanel description="可担任角色、接单意愿和后代范围只向拥有当前项目成员资格的人显示。" title="没有访问权限" /> : null}
        </Tabs.TabPane>
        {canUseBusiness ? <Tabs.TabPane itemKey="workflow" tab="流程">
          {activeTab === "workflow" ? <ProjectWorkflowPanel project={project} /> : null}
        </Tabs.TabPane> : null}
        {canUseBusiness ? <Tabs.TabPane itemKey="labels" tab="标签">
          {activeTab === "labels" ? <ProjectLabelsPanel project={project} /> : null}
        </Tabs.TabPane> : null}
        {canUseBusiness ? <Tabs.TabPane itemKey="modules" tab="模块">
          {activeTab === "modules" ? <ProjectModulesPanel canManage={canManageBusiness} project={project} /> : null}
        </Tabs.TabPane> : null}
        {canUseBusiness ? <Tabs.TabPane itemKey="integrations" tab="集成">
          {activeTab === "integrations" ? projectIntegrationSlots.map(slot => <div key={slot.id}>{slot.render({ canManage: canManageBusiness, projectId: project.id })}</div>) : null}
        </Tabs.TabPane> : null}
      </Tabs>
    </div>
  </div>;
}

/** The project's milestones as a tab of its own: summary, roadmap and cards; managers of an open project edit them. */
export function ProjectMilestonesPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { session } = useWorkspace();
  const { projects: businessProjects } = useWorkContext();
  const scope = scopeFor(session.tenant.id, session.person.id);
  const projectQuery = useQuery({
    queryKey: ["project", ...scope, projectId],
    queryFn: () => api.project(projectId as string),
    enabled: Boolean(projectId),
  });
  if (!projectId) return <ErrorPanel error={new Error("里程碑链接缺少项目标识。")} title="无法打开里程碑" />;
  if (projectQuery.isPending) return <LoadingPanel rows={4} />;
  if (projectQuery.isError) return <ErrorPanel error={projectQuery.error} onRetry={() => projectQuery.refetch()} title="无法打开里程碑" />;
  const project = withBusinessScope(projectQuery.data, businessProjects);
  return <div className="page-layout">
    <PageHeader description="按关联工作项的完成情况跟踪里程碑进度与风险。" title={`${project.name} · 里程碑`} />
    {project.role === null
      ? <EmptyPanel description="里程碑只向项目成员显示。" title="没有访问权限" />
      : <ProjectMilestonesPanel canManage={project.role === "manager" && !project.archived} project={project} />}
  </div>;
}
