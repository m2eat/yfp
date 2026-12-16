import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FormApi } from "@douyinfe/semi-ui/lib/es/form/interface";
import type { RenderMultipleSelectedItemFn } from "@douyinfe/semi-ui/lib/es/select";
import { Banner, Button, Card, Dropdown, Form, Input, Modal, TabPane, Tabs, Tag, Toast, useFormApi, useFormState } from "@douyinfe/semi-ui";
import { IconAlertCircle, IconArrowLeft, IconCalendarClock, IconChevronDown, IconChevronLeft, IconChevronRight, IconComment, IconCopy, IconEditStroked, IconLink, IconMore, IconPlus, IconTickCircle } from "@douyinfe/semi-icons";
import { issueCancelReasonLabels, workScenarioDefaults, type HandlerScope, type IssueRole, type IssueSeverity, type IssueTimelineView, type IssueTransitionOption, type IssueTransitionsView, type MilestoneView, type ProjectModuleView, type WorkScenario } from "@yfp/contracts";

import { MarkdownView, type MarkdownViewSource } from "@/components/markdown-view";
import { collaborationApi } from "@/lib/collaboration-api";
import { MarkdownEditorField, type MentionPerson } from "@/components/markdown-editor-field";
import { ReminderDialog } from "@/components/project-integrations";
import { ThreadPanel } from "@/components/thread-panel";
import { WorkAnalysisSurface } from "@/components/work-analysis";
import {
  ScheduleProposalSurface,
  ItemPriorityTag,
  ItemStatusTag,
  LabelTags,
  RestoreCancelledButton,
  WorkSurface,
  invalidateWorkData,
  workStatusMeta,
} from "@/components/work-view";
import { projectHref, useWorkContext, useWorkspace } from "@/components/workspace";
import { type DetailIntent, usePanelDraft, useWorkspacePanel } from "@/components/workspace-panel";
import { EmptyPanel, ErrorPanel, IssueKey, LoadingPanel, PageHeader } from "@/components/states";
import { formatDate, formatDateTime, formatHours } from "@/lib/format";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import { getTaskDetailSlots, isTaskDetailSlotKey } from "@/lib/ui-contributions";
import { parseWorkUrlState, serializeWorkUrlState, type WorkUrlState } from "@/lib/work-query";
import {
  type Commitment,
  type Intake,
  type IssueCreateInput,
  type IssueResponseInput,
  type IssueUpdateInput,
  type ProjectMemberDuty,
  type WorkItem,
  type WorkKind,
  type WorkPerson,
  type WorkPriority,
  workApi,
} from "@/lib/work-api";
import "./tasks-page.css";
import { useBoardMoves } from "@/components/board-moves";
import { kindChoices, priorityChoices, roleName, severityChoices, useProjectWorkflow } from "@/lib/work-workflow";
import { endpoint } from "@/lib/api";
import { MissingDutyFix } from "@/components/missing-duty-fix";
import { IssueImportDialog } from "@/components/issue-import-dialog";
import { IssueChildren } from "@/components/issue-children";
import { ViewBar } from "@/components/view-bar";
import { IssueActivityLog } from "@/components/issue-activity";
import { formatStay, IssueStageBar } from "@/components/issue-stage-bar";
import { IssueDeliverables } from "@/components/issue-deliverables";
import { TransitionBlockersDialog } from "@/components/transition-blockers";
import { CopyDialog, FreezeDialog, FrozenBanner, MoveDialog, NudgeButton, WatchButton } from "@/components/issue-lifecycle";


type IssueFormValues = {
  title?: string;
  body?: string;
  acceptance?: string;
  kind?: WorkKind;
  severity?: IssueSeverity;
  priority?: WorkPriority;
  estimateHours?: string;
  targetDate?: Date | string | null;
  reviewerId?: string | null;
  testerId?: string | null;
  acceptorId?: string | null;
  releaserId?: string | null;
  moduleId?: string | null;
  milestoneId?: string | null;
  labels?: string[];
  collaboratorIds?: string[];
};
type IntakeValues = { title?: string; body?: string; requestedDate?: Date | string | null };
type ReasonValues = { reason?: string };
type SimpleAssignmentValues = { personId?: string; reason?: string };
type DependencyValues = { dependencies?: string };

function asDateString(value: Date | string | null | undefined): string | null {
  if (typeof value === "string") return value.slice(0, 10) || null;
  if (!value) return null;
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

type IssuePayloadValues = Omit<IssueCreateInput, "scenarioVersion">;

function issueInput(values: IssueFormValues): IssuePayloadValues | null {
  const title = String(values.title ?? "").trim();
  const estimateText = String(values.estimateHours ?? "").trim();
  const estimateHours = estimateText === "" ? null : Number(estimateText);
  if (!title || (estimateHours !== null && (!Number.isFinite(estimateHours) || estimateHours <= 0))) return null;
  return {
    title,
    body: String(values.body ?? "").trim(),
    acceptance: String(values.acceptance ?? "").trim(),
    kind: values.kind ?? "feature",
    // Only defects have a severity; the server starts a new defect at "一般" when none is chosen.
    ...values.kind === "bug" && values.severity ? { severity: values.severity } : {},
    priority: values.priority ?? "medium",
    estimateHours,
    targetDate: asDateString(values.targetDate),
    reviewerId: values.reviewerId || null,
    testerId: values.testerId || null,
    acceptorId: values.acceptorId || null,
    releaserId: values.releaserId || null,
    moduleId: values.moduleId || null,
    milestoneId: values.milestoneId || null,
    labels: (values.labels ?? []).map(label => label.trim()).filter(Boolean).slice(0, 10),
    collaboratorIds: (values.collaboratorIds ?? []).slice(0, 10),
  };
}

/** Project modules for the module field; archived ones only when already chosen. */
function useProjectModules(projectId: string | undefined) {
  return useQuery({ queryKey: ["projectModules", projectId], queryFn: () => workApi.modules(projectId!), enabled: Boolean(projectId), staleTime: 30_000 });
}

function useProjectLabels(projectId: string | undefined) {
  return useQuery({ queryKey: ["projectLabels", projectId], queryFn: () => workApi.labels(projectId!), enabled: Boolean(projectId), staleTime: 30_000 });
}

function useProjectMilestones(projectId: string | undefined) {
  return useQuery({ queryKey: ["projectMilestones", projectId], queryFn: () => workApi.milestones(projectId!), enabled: Boolean(projectId), staleTime: 30_000 });
}

function issueError(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** A project member as the role pickers see them: whether they take work, and in which roles. */
type RolePerson = WorkPerson & { duties?: readonly string[]; acceptingWork?: boolean };

function toPeople(members: ProjectMemberDuty[]): RolePerson[] {
  return members.map(member => ({ id: member.id, name: member.name, jobTitle: member.jobTitle, active: member.active, duties: member.duties, acceptingWork: member.acceptingWork }));
}

/**
 * The people a role may go to: active members, in a duty-scoped project only those who may take the role; someone who
 * paused taking work only when a manager names them (marked). The current holder stays listed, marked, when they no
 * longer qualify, so an edit shows who is there instead of a bare id.
 */
function roleOptions(people: RolePerson[], role: "reviewer" | "tester" | "acceptor" | "releaser", current: unknown, scope: HandlerScope | undefined, manager: boolean) {
  const eligible = (person: RolePerson) => person.active && (manager || person.acceptingWork !== false)
    && (scope === "open" || !person.duties || person.duties.includes(role));
  const options = people.filter(eligible).map(person => ({ value: person.id, label: person.acceptingWork === false ? `${person.name}（暂停接单）` : person.name }));
  const holder = typeof current === "string" && current ? people.find(person => person.id === current) : undefined;
  if (holder && !eligible(holder)) options.push({ value: holder.id, label: `${holder.name}（未设为可担任）` });
  return [{ value: "", label: "未指定" }, ...options];
}

function roleHint(scope: HandlerScope | undefined, label: string): string {
  return scope === "open" ? "可选择项目的任意成员。" : `只列出设为可担任「${label}」的成员。`;
}

/**
 * The people who may help as collaborators: active project members, whatever their duties and whether they take work,
 * since collaborators own nothing. Those already on the item stay listed, marked, when they no longer qualify.
 */
function collaboratorOptions(people: RolePerson[], current: unknown) {
  const options = people.filter(person => person.active).map(person => ({ value: person.id, label: person.name }));
  for (const id of Array.isArray(current) ? current : []) {
    if (typeof id !== "string" || options.some(option => option.value === id)) continue;
    const person = people.find(entry => entry.id === id);
    options.push({ value: id, label: `${person?.name ?? "已无法显示"}（已不是项目在职成员）` });
  }
  return options;
}

function issueResource(id: string): MarkdownViewSource {
  return { owner: "work", type: "issue", contractVersion: 1, id };
}

function IssueFields({ projectId, currentPriority, currentKind, people, scenario, disabled = false, includePeople = true, modules = [], currentModuleId = null, milestones = [], currentMilestoneId = null, labels = [], contentResource, layout = "edit", mentionPeople }: {
  projectId: string;
  currentPriority?: WorkPriority;
  currentKind?: WorkKind;
  people: RolePerson[];
  modules?: ProjectModuleView[];
  currentModuleId?: string | null;
  milestones?: MilestoneView[];
  currentMilestoneId?: string | null;
  labels?: string[];
  scenario: WorkScenario;
  disabled?: boolean;
  includePeople?: boolean;
  /** The saved work item, whose description and acceptance criteria can then hold uploaded images. */
  contentResource?: MarkdownViewSource;
  /**
   * `create` asks only what makes the work clear (title, type, priority, description) and folds the rest away: who
   * takes each role is usually settled later, by the status's default handler rule, a claim or a handoff.
   */
  layout?: "create" | "edit";
  /** Project members who may be mentioned in the description; each is told once it is saved. */
  mentionPeople?: MentionPerson[];
}) {
  const visible = new Set(scenario.visibleFields);
  const strict = scenario.preset === "strict";
  const workflow = useProjectWorkflow(projectId);
  const formValues = useFormState().values as Record<string, unknown> | undefined;
  const formKind = formValues?.kind as WorkKind | undefined;
  const library = useQuery({ queryKey: ["labelLibrary", projectId], queryFn: () => workApi.labelLibrary(projectId), staleTime: 30_000 });
  const freeLabels = library.data?.freeLabels ?? true;
  const moduleOptions = [{ value: "", label: "不指定" }, ...modules
    .filter(module => !module.archived || module.id === currentModuleId)
    .map(module => ({ value: module.id, label: module.reviewerName ? `${module.name}（默认评审：${module.reviewerName}）` : module.name }))];
  const milestoneOptions = [{ value: "", label: "不指定" }, ...milestones
    .filter(milestone => milestone.status === "open" || milestone.id === currentMilestoneId)
    .map(milestone => ({ value: milestone.id, label: `${milestone.name} · ${milestone.dueDate}` }))];
  const create = layout === "create";
  const roleSelect = (role: "reviewer" | "tester" | "acceptor" | "releaser") => <Form.Select disabled={disabled} extraText={create ? undefined : roleHint(workflow.data?.handlerScope, roleName(workflow.data, role))} field={`${role}Id`} filter label={roleName(workflow.data, role)}
    optionList={roleOptions(people, role, formValues?.[`${role}Id`], workflow.data?.handlerScope, Boolean(workflow.data?.canEdit))} />;
  const kindField = <Form.Select disabled={disabled} field="kind" label="类型" optionList={kindChoices(workflow.data, currentKind)} />;
  const severityField = formKind === "bug" ? <Form.Select disabled={disabled} extraText="描述缺陷的影响；处理先后看优先级。" field="severity" initValue="major" label="严重程度" optionList={severityChoices(workflow.data)} /> : null;
  const priorityField = visible.has("priority") ? <Form.Select disabled={disabled} field="priority" label="优先级" optionList={priorityChoices(workflow.data, currentPriority)} /> : null;
  const moduleField = moduleOptions.length > 1 ? <Form.Select disabled={disabled} extraText={includePeople ? "未指定评审人时使用模块的默认评审人。" : undefined} field="moduleId" label="模块" optionList={moduleOptions} /> : null;
  const milestoneField = milestoneOptions.length > 1 ? <Form.Select disabled={disabled} field="milestoneId" label="里程碑" optionList={milestoneOptions} /> : null;
  // Semi keeps a controlled allowCreate select's first option list, so it remounts once the library arrives.
  const labelsField = <Form.Select allowCreate={freeLabels} disabled={disabled} key={library.data ? `library:${library.data.labels.length}` : "loading"} extraText={`${freeLabels ? "可选择标签库中的标签或输入新标签（会加入标签库）" : "只能选择项目标签库中的标签"}，最多 10 个；同一标签组只能选一个。`} field="labels" filter={(input: string, option: { value?: unknown }) => String(option.value ?? "").toLowerCase().includes(input.toLowerCase())} label="标签" max={10} multiple
      optionList={library.data ? library.data.labels.filter(label => !label.archived).map(label => ({ value: label.name, label: <Tag color={label.color} size="small" type="light">{label.group ? `${label.group} · ${label.name}` : label.name}</Tag> })) : labels.map(label => ({ label, value: label }))}
      // Options draw their own coloured tag; the chosen value is that one closable tag, not a tag wrapped in Semi's tag.
      renderSelectedItem={((option: Record<string, unknown>, props: Parameters<RenderMultipleSelectedItemFn>[1]) => {
        const name = String(option.value ?? "");
        const entry = library.data?.labels.find(label => label.name === name);
        return { isRenderInTag: false, content: <Tag className="work-label-choice" closable color={entry?.color ?? "grey"} onClose={(content, event) => { event.stopPropagation(); props.onClose(content, event); }} size="small" type="light">{entry?.group ? `${entry.group} · ${name}` : name}</Tag> };
      }) as RenderMultipleSelectedItemFn}
      placeholder="添加标签" style={{ width: "100%" }} />;
  const bodyField = <MarkdownEditorField disabled={disabled} extraText={create && mentionPeople ? "输入 @ 提及需要一起讨论的人，创建后会通知他们，并让他们关注这个工作项。" : undefined} field="body" label="描述" maxLength={12000} mentionPeople={mentionPeople} placeholder={create && formKind === "bug" ? "复现步骤、期望结果、实际结果和环境；可粘贴截图链接" : "补充背景、目标或需要解决的问题；可粘贴图片、飞书文档或代码仓库链接"} rows={create ? 6 : 4} uploadTarget={contentResource} />;
  const acceptanceField = visible.has("acceptance") ? <MarkdownEditorField disabled={disabled} field="acceptance" label="验收标准" maxLength={6000} mentionPeople={mentionPeople} placeholder="列出可验证的交付结果" rows={3} uploadTarget={contentResource} /> : null;
  const estimateField = strict ? <Form.Input allowEmptyString disabled={disabled} field="estimateHours" label="估算工时" min="0" step="0.5" type="number" /> : null;
  const targetDateField = visible.has("targetDate") ? <Form.DatePicker disabled={disabled} field="targetDate" format="yyyy-MM-dd" label="目标日期" /> : null;
  const collaboratorsField = <Form.Select disabled={disabled} extraText="协助完成这项工作的项目成员，最多 10 人。他们会自动关注、在“我的工作”中看到它，但不承担交付承诺，也不占用容量；负责人仍只有一位。" field="collaboratorIds" filter label="协作人" max={10} multiple optionList={collaboratorOptions(people, formValues?.collaboratorIds)} placeholder="不指定" style={{ width: "100%" }} />;

  if (create) {
    // Requirements state what done means up front; for defects and tasks it can wait until the work is triaged.
    const acceptanceUpFront = formKind === "feature";
    return <>
      <Form.Input disabled={disabled} field="title" label="标题" placeholder="一句话描述要做的事" maxLength={200} rules={[{ required: true, message: "请输入标题。" }]} />
      <div className="grid gap-4 sm:grid-cols-2">{kindField}{severityField}{priorityField}</div>
      {bodyField}
      {acceptanceUpFront ? acceptanceField : null}
      <details className="work-create-section">
        <summary>更多信息<span>标签、模块、里程碑、{acceptanceUpFront ? "" : "验收标准、"}{strict ? "估算、" : ""}目标日期，可在分诊或安排时再补</span></summary>
        {labelsField}
        <div className="grid gap-4 sm:grid-cols-2">{moduleField}{milestoneField}{estimateField}{targetDateField}</div>
        {acceptanceUpFront ? null : acceptanceField}
      </details>
      {includePeople ? <details className="work-create-section">
        <summary>指定人员<span>通常不用现在填：进入相应状态时按默认处理人规则带出，或由成员认领、移交时指定</span></summary>
        <div className="grid gap-4 sm:grid-cols-2">{strict ? roleSelect("reviewer") : null}{strict ? roleSelect("acceptor") : null}{roleSelect("tester")}{roleSelect("releaser")}</div>
        {collaboratorsField}
      </details> : null}
    </>;
  }
  return <>
    <Form.Input disabled={disabled} field="title" label="标题" placeholder="一句话描述要做的事" maxLength={200} rules={[{ required: true, message: "请输入标题。" }]} />
    <div className="grid gap-4 sm:grid-cols-2">{kindField}{severityField}{priorityField}{moduleField}{milestoneField}</div>
    {labelsField}
    {bodyField}
    {acceptanceField}
    {strict ? <div className="grid gap-4 sm:grid-cols-2">
      {estimateField}
      {targetDateField}
      {includePeople ? roleSelect("reviewer") : null}
      {includePeople ? roleSelect("acceptor") : null}
    </div> : targetDateField}
    {includePeople ? <div className="grid gap-4 sm:grid-cols-2">{roleSelect("tester")}{roleSelect("releaser")}</div> : null}
    {includePeople ? collaboratorsField : null}
  </>;
}

/** What a new item's description starts with, by type: the questions worth answering for it. Tasks start empty. */
const descriptionTemplates: Record<WorkKind, string> = {
  bug: "**复现步骤**\n\n1. \n\n**期望结果**\n\n\n\n**实际结果**\n\n\n\n**环境**（版本、设备或浏览器）\n\n",
  feature: "**背景**\n\n\n\n**要解决的问题**\n\n",
  task: "",
};

/** Swaps the description for the new type's template while it is still empty or an untouched template. */
function DescriptionTemplate() {
  const formApi = useFormApi();
  const kind = (useFormState().values as Record<string, unknown> | undefined)?.kind as WorkKind | undefined;
  const previous = useRef<WorkKind | undefined>(kind);
  useEffect(() => {
    if (!kind || kind === previous.current) return;
    previous.current = kind;
    const body = String(formApi.getValue("body") ?? "");
    if (!body.trim() || Object.values(descriptionTemplates).includes(body)) formApi.setValue("body", descriptionTemplates[kind]);
  }, [formApi, kind]);
  return null;
}

export function CreateWorkSurface({ projectId, mode }: { projectId: string; mode: "issue" | "intake" }) {
  const { project, projectLineage, session, workAvailable } = useWorkspace();
  const panel = useWorkspacePanel();
  const queryClient = useQueryClient();
  const currentProject = project?.id === projectId ? project : null;
  const modules = useProjectModules(projectId);
  const milestones = useProjectMilestones(projectId);
  const projectLabels = useProjectLabels(projectId);
  const [capturedScenario, setCapturedScenario] = useState<WorkScenario | null>(() => currentProject?.scenario ?? null);
  const [formEpoch, setFormEpoch] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Intake | null>(null);
  const markClean = usePanelDraft(`create:${projectId}:${mode}`, dirty);
  const isArchived = Boolean(currentProject?.archived);
  const isManager = currentProject?.role === "manager";
  const canCreateIssue = (isManager || currentProject?.role === "member") && !isArchived;
  const workflow = useProjectWorkflow(mode === "issue" && canCreateIssue ? projectId : null);
  const members = useQuery({ queryKey: ["project-members", projectId], queryFn: () => workApi.projectMembers(projectId), enabled: mode === "issue" && canCreateIssue && Boolean(projectId) });
  const createIssue = useMutation({ mutationFn: (input: IssueCreateInput) => workApi.createIssue(projectId, input, session.csrfToken) });
  const createIntake = useMutation({ mutationFn: (input: { title: string; body: string; requestedDate: string | null }) => workApi.createIntake(projectId, input, session.csrfToken) });
  const currentName = currentProject?.name ?? projectLineage.at(-1)?.name ?? "当前项目";
  const currentScenario = currentProject?.scenario ?? null;
  const capturedScenarioVersion = capturedScenario?.version ?? null;
  const scenarioChanged = mode === "issue" && Boolean(currentScenario && capturedScenario && currentScenario.version !== capturedScenario.version);

  useEffect(() => {
    setError(null);
    setReceipt(null);
    setDirty(false);
    setCapturedScenario(currentProject?.scenario ?? null);
    setFormEpoch(epoch => epoch + 1);
  }, [mode, projectId]);
  useEffect(() => {
    if (capturedScenario === null && currentProject?.scenario) setCapturedScenario(currentProject.scenario);
  }, [capturedScenario, currentProject?.scenario]);


  function discardStaleDraft() {
    setError(null);
    setReceipt(null);
    setDirty(false);
    setCapturedScenario(currentProject?.scenario ?? null);
    markClean();
    setFormEpoch(epoch => epoch + 1);
    void members.refetch();
  }

  const scenarioNotice = scenarioChanged ? <Banner bordered closeIcon={null} description={<span>此草稿已固定在配置 v{capturedScenarioVersion}；项目当前是 v{currentScenario?.version}。输入已保留，不会静默采用新规则。{workAvailable ? <Button onClick={discardStaleDraft} size="small" theme="borderless">放弃输入并重新载入</Button> : "重新启用 Work 后，可放弃输入并重新载入。"}</span>} fullMode={false} title="项目协作配置已更新" type="warning" /> : null;

  function createOfficial(values: IssueFormValues) {
    if (scenarioChanged) return;
    const parsed = issueInput(values);
    if (!parsed) {
      setError("请填写标题；工时估算须为大于 0 的数字或留空。");
      return;
    }
    // A template nobody filled in says nothing.
    const input = Object.values(descriptionTemplates).some(template => template.trim() && template.trim() === parsed.body) ? { ...parsed, body: "" } : parsed;
    if (!capturedScenarioVersion) {
      setError("项目协作配置尚未就绪，请重新打开创建表单。");
      return;
    }
    setError(null);
    createIssue.mutate({ ...input, scenarioVersion: capturedScenarioVersion }, {
      onSuccess: issue => {
        invalidateWorkData(queryClient, projectId, issue.id);
        setDirty(false);
        markClean();
        Toast.success(isManager ? "已创建工作项。" : `已创建，工作项在「${issue.statusName}」等待项目管理员安排。`);
        panel.openDetail(issue.id);
      },
      onError: reason => {
        setError(issueError(reason, "无法创建工作项；已保留输入内容。"));
        void queryClient.invalidateQueries({ queryKey: ["work-context"] });
      },
    });
  }

  function submitIntake(values: IntakeValues) {
    const title = String(values.title ?? "").trim();
    if (!title) {
      setError("请填写请求标题。");
      return;
    }
    setError(null);
    createIntake.mutate({ title, body: String(values.body ?? "").trim(), requestedDate: asDateString(values.requestedDate) }, {
      onSuccess: intake => {
        void queryClient.invalidateQueries({ queryKey: ["intakes", projectId] });
        setReceipt(intake);
        setDirty(false);
        markClean();
      },
      onError: reason => setError(issueError(reason, "无法提交请求；已保留输入内容。")),
    });
  }

  if (isArchived) return <section className="work-create-surface work-create-surface--read-only"><Banner bordered closeIcon={null} description="该项目已归档，只能查看历史内容，不能新建工作项或提交请求。" fullMode={false} title="项目已归档" type="warning" /></section>;
  if (mode === "issue" && !canCreateIssue) return <section className="work-create-surface work-create-surface--read-only"><Banner bordered closeIcon={null} description="只有项目成员可以在这里新建工作项。可改为提交需求请求，由项目管理员处理。" fullMode={false} title="不能新建工作项" type="warning" /><Button onClick={() => panel.openCreate("intake")} theme="outline">提交需求请求</Button></section>;
  if (!currentScenario || !capturedScenario) return <section className="work-create-surface work-create-surface--read-only"><Banner bordered closeIcon={null} description="尚未读取项目协作配置；不会以默认规则替代当前配置。" fullMode={false} title="暂不能创建" type="warning" /></section>;
  if (mode === "intake") return <section className="work-create-surface work-create-surface--intake">
    <p className="work-create-surface__intro">提交到 <strong>{currentName}</strong>，由项目管理者确认后转为工作项。当前使用{capturedScenario.preset === "simple" ? "简洁协作" : "严格安排"}配置 v{capturedScenario.version}。</p>
    {scenarioNotice}
    {receipt ? <Banner bordered closeIcon={null} description={`请求编号 ${receipt.id}，正在等待项目管理者处理。`} fullMode={false} title={`已提交到 ${currentName}`} type="success" /> : <Form<IntakeValues> autoScrollToError onSubmitFail={focusFirstInvalidField} className="work-create-form" key={`${mode}:${projectId}:${formEpoch}`} onValueChange={() => setDirty(true)} onSubmit={submitIntake}>
      <Form.Input field="title" label="请求标题" placeholder="一句话描述你的需求" maxLength={200} rules={[{ required: true, message: "请输入标题。" }]} />
      <Form.TextArea field="body" label="说明" maxLength={8000} rows={5} />
      <Form.DatePicker field="requestedDate" format="yyyy-MM-dd" label="期望日期" />
      {error ? <Banner bordered description={error} fullMode={false} title="无法提交请求" type="danger" /> : null}
      <Button className="work-create-form__submit" theme="solid" htmlType="submit" loading={createIntake.isPending}>提交请求</Button>
    </Form>}
  </section>;
  if (members.isPending || workflow.isPending) return <LoadingPanel rows={4} />;
  if (members.isError) return <ErrorPanel error={members.error} onRetry={() => members.refetch()} title="无法准备创建表单" />;
  if (workflow.isError) return <ErrorPanel error={workflow.error} onRetry={() => workflow.refetch()} title="无法准备创建表单" />;
  // A member may name only themselves in a role; who else works on it is the manager's call.
  const people = toPeople(members.data).filter(person => isManager || person.id === session.person.id);
  // Anyone may ask any active member to join the discussion, whoever may hold its roles.
  const mentionable: MentionPerson[] = members.data.filter(member => member.active && member.id !== session.person.id).map(member => ({ id: member.id, name: member.name }));
  const triage = workflow.data.stages.find(stage => stage.stage === "triage");
  const landing = capturedScenario.preset === "strict" && triage?.enabled ? triage : workflow.data.stages.find(stage => stage.stage === "backlog");
  return <section className="work-create-surface">
    <p className="work-create-surface__intro">创建到 <strong>{currentName}</strong>。此草稿固定使用{capturedScenario.preset === "simple" ? "简洁协作" : "严格安排"}配置 v{capturedScenario.version}。</p>
    {isManager ? null : <Banner bordered closeIcon={null} description="说清楚要做什么就可以提交；负责人和后续安排由项目管理员确定。需要谁一起看，在描述里 @ 他。" fullMode={false} title={`新建后进入「${landing?.label ?? "待分诊"}」`} type="info" />}
    {isManager && capturedScenario.preset === "simple" ? <Banner bordered closeIcon={null} description="保存后由项目管理者直接分派；实际负责人确认后可开始和完成，无需工时、容量或审核。" fullMode={false} title="简洁协作" type="info" /> : null}
    {scenarioNotice}
    <Form<IssueFormValues> autoScrollToError onSubmitFail={focusFirstInvalidField} className="work-create-form" initValues={{ kind: "feature", priority: "medium", body: descriptionTemplates.feature }} key={`${mode}:${projectId}:${formEpoch}`} onValueChange={() => setDirty(true)} onSubmit={createOfficial}>
      <DescriptionTemplate />
      <IssueFields disabled={scenarioChanged} includePeople={isManager} layout="create" mentionPeople={mentionable} projectId={projectId} labels={(projectLabels.data ?? []).map(item => item.label)} milestones={milestones.data ?? []} modules={modules.data ?? []} people={people} scenario={capturedScenario} />
      {error ? <Banner bordered description={error} fullMode={false} title="无法创建工作项" type="danger" /> : null}
      <Button className="work-create-form__submit" disabled={scenarioChanged} theme="solid" htmlType="submit" loading={createIssue.isPending}>创建工作项</Button>
    </Form>
    {isManager ? null : <p className="work-create-surface__intro">不确定该不该做、或者想请别的项目处理？可以<Button onClick={() => panel.openCreate("intake")} size="small" theme="borderless">提交需求请求</Button>，由项目管理员决定。</p>}
  </section>;
}

function AssignmentActions({ item, onSaved }: { item: WorkItem; onSaved: (next: WorkItem) => void }) {
  const { session } = useWorkspace();
  const [params] = useSearchParams();
  const [conflictVersion, setConflictVersion] = useState<number | null>(() =>
    params.get("intent") === "report-conflict" && Number(params.get("version")) === item.rowVersion
      && item.assigneeId === session.person.id && item.assignmentStatus === "pending_ack" ? item.rowVersion : null);
  const [dirty, setDirty] = useState(false);
  const markClean = usePanelDraft(`assignment:${item.id}`, dirty);
  const [error, setError] = useState<string | null>(null);
  const respond = useMutation({ mutationFn: (input: IssueResponseInput) => workApi.respondToIssue(item.id, input, session.csrfToken) });
  if (conflictVersion === null && (item.assigneeId !== session.person.id || item.assignmentStatus !== "pending_ack")) return null;
  function respondToAssignment(input: IssueResponseInput) {
    setError(null);
    respond.mutate(input, { onSuccess: updated => { setConflictVersion(null); setDirty(false); markClean(); onSaved(updated); }, onError: reason => setError(issueError(reason, "无法处理安排反馈")) });
  }
  return <div className="flex flex-col gap-3">
    {conflictVersion === null ? <div className="flex flex-wrap gap-2">
      <Button icon={<IconTickCircle />} loading={respond.isPending} onClick={() => respondToAssignment({ version: item.rowVersion, response: "accept", note: "" })}>接受安排</Button>
      <Button icon={<IconAlertCircle />} onClick={() => setConflictVersion(item.rowVersion)} theme="outline">反馈冲突</Button>
    </div> : <Form<ReasonValues> autoScrollToError onSubmitFail={focusFirstInvalidField} onValueChange={() => setDirty(true)} onSubmit={values => {
      const note = String(values.reason ?? "").trim();
      if (!note) return setError("请说明冲突原因。");
      respondToAssignment({ version: conflictVersion, response: "conflict", note });
    }}><Form.TextArea field="reason" label="冲突原因" maxLength={2000} rows={3} rules={[{ required: true, message: "请说明冲突原因。" }]} />
    <Button htmlType="submit" loading={respond.isPending}>提交冲突</Button>
    <Button disabled={respond.isPending} onClick={() => { setConflictVersion(null); setDirty(false); markClean(); }} theme="borderless">取消反馈</Button></Form>}
    {error ? <Banner bordered description={error} fullMode={false} title="无法处理安排" type="danger" /> : null}
  </div>;
}
function SimpleAssignmentActions({ item, people, onSaved }: { item: WorkItem; people: ProjectMemberDuty[]; onSaved: (next: WorkItem) => void }) {
  const { session } = useWorkspace();
  const scope = useProjectWorkflow(item.projectId).data?.handlerScope;
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const markClean = usePanelDraft(`simple-assignment:${item.id}`, dirty);
  const assign = useMutation({ mutationFn: (input: { personId: string; reason: string }) => workApi.assignSimpleIssue(item.id, { version: item.rowVersion, ...input }, session.csrfToken) });
  const peopleOptions = people
    .filter(person => person.active && (scope === "open" || person.duties.includes("executor")))
    .map(person => ({ value: person.id, label: `${person.jobTitle ? `${person.name} · ${person.jobTitle}` : person.name}${person.acceptingWork ? "" : "（暂停接单）"}` }));
  const formApi = useRef<FormApi<SimpleAssignmentValues> | null>(null);
  const recommendations = useQuery({
    queryKey: ["candidates", item.id, item.rowVersion],
    queryFn: () => workApi.candidates(item.projectId, item.id),
    enabled: open,
    staleTime: 30_000,
  });
  const top = (recommendations.data ?? []).filter(candidate => candidate.eligible).slice(0, 3);

  if (!open) return <Button onClick={() => { setError(null); setOpen(true); }} theme="solid">{item.assigneeId ? "重新分派" : "直接分派"}</Button>;
  return <Form<SimpleAssignmentValues> autoScrollToError getFormApi={api => { formApi.current = api; }} onSubmitFail={focusFirstInvalidField} className="work-detail-editor" initValues={{ personId: item.assigneeId ?? "", reason: "" }} key={`${item.id}:${item.rowVersion}`} onValueChange={() => setDirty(true)} onSubmit={values => {
    const personId = String(values.personId ?? "");
    const reason = String(values.reason ?? "").trim();
    if (!personId || !reason) return setError("请选择实际负责人并填写分派原因。");
    setError(null);
    assign.mutate({ personId, reason }, { onSuccess: updated => { setOpen(false); setDirty(false); markClean(); onSaved(updated); }, onError: failure => setError(issueError(failure, "无法分派；请核对工作项状态、成员资格和最新版本。")) });
  }}>
    <Banner bordered closeIcon={null} description="不会创建工时、容量或审核记录。实际负责人会收到确认通知；确认后才可开始并完成。" fullMode={false} title="简洁协作直接分派" type="info" />
    {top.length > 0 ? <div className="assignment-recommendations" aria-label="推荐人选">
      <span className="assignment-recommendations__title">推荐</span>
      {top.map(candidate => <button className="assignment-recommendations__item" key={candidate.person.id} onClick={() => {
        formApi.current?.setValue("personId", candidate.person.id);
        if (!formApi.current?.getValue("reason")) formApi.current?.setValue("reason", candidate.fit.reasons.slice(0, 2).join("；"));
        setDirty(true);
      }} type="button">
        <strong>{candidate.person.name}</strong>
        <span>{[candidate.profile.positionName, candidate.profile.gradeName].filter(Boolean).join(" · ")}</span>
        <small>{candidate.fit.reasons.slice(0, 2).join("；") || "暂无匹配信息"}</small>
      </button>)}
    </div> : null}
    <Form.Select field="personId" filter label="实际负责人" optionList={peopleOptions} rules={[{ required: true, message: "请选择实际负责人。" }]} />
    <Form.TextArea field="reason" label="分派原因" maxLength={2000} rows={3} rules={[{ required: true, message: "请填写分派原因。" }]} />
    {error ? <Banner bordered description={error} fullMode={false} title="无法分派" type="danger" /> : null}
    <div className="flex gap-2"><Button htmlType="submit" loading={assign.isPending}>发送确认</Button><Button disabled={assign.isPending} onClick={() => { setOpen(false); setDirty(false); markClean(); }} theme="outline">取消</Button></div>
  </Form>;
}

function WorkflowMigrationActions({ item, scenario, onSaved }: { item: WorkItem; scenario: WorkScenario; onSaved: (next: WorkItem) => void }) {
  const { session } = useWorkspace();
  const [command, setCommand] = useState<{ version: number; scenarioVersion: number } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const markClean = usePanelDraft(`workflow-migration:${item.id}`, dirty);
  const migrate = useMutation({ mutationFn: (reason: string) => workApi.migrateIssueWorkflow(item.id, { version: command!.version, scenarioVersion: command!.scenarioVersion, reason }, session.csrfToken) });
  const needsMigration = item.workflow.preset !== scenario.preset || item.workflow.scenarioVersion !== scenario.version;

  if (!needsMigration) return null;
  if (!command) return <Button onClick={() => { setError(null); setCommand({ version: item.rowVersion, scenarioVersion: scenario.version }); }} theme="outline">迁移至当前流程</Button>;
  return <Form<ReasonValues> autoScrollToError onSubmitFail={focusFirstInvalidField} className="work-detail-editor" onValueChange={() => setDirty(true)} onSubmit={values => {
    const reason = String(values.reason ?? "").trim();
    if (!reason) return setError("请说明迁移原因。");
    setError(null);
    migrate.mutate(reason, { onSuccess: updated => { setCommand(null); setDirty(false); markClean(); onSaved(updated); }, onError: failure => setError(issueError(failure, "无法迁移流程；服务端会保留不符合迁移条件的既有承诺和历史。")) });
  }}>
    <Banner bordered closeIcon={null} description={`目标为当前${scenario.preset === "simple" ? "简洁协作" : "严格安排"}配置 v${command.scenarioVersion}。仅未触及的待分诊或待规划工作项可以迁移；已有分派、承诺、提案、实际开始或历史记录会被服务端拒绝。`} fullMode={false} title="显式迁移固定流程" type="warning" />
    <Form.TextArea field="reason" label="迁移原因" maxLength={2000} rows={3} rules={[{ required: true, message: "请说明迁移原因。" }]} />
    {error ? <Banner bordered description={error} fullMode={false} title="迁移未完成" type="danger" /> : null}
    <div className="flex gap-2"><Button htmlType="submit" loading={migrate.isPending}>确认迁移</Button><Button disabled={migrate.isPending} onClick={() => { setCommand(null); setDirty(false); markClean(); }} theme="outline">取消</Button></div>
  </Form>;
}

/** Editing a work item's fields; it replaces the detail's main column until saved or cancelled. */
function DetailEditForm({ item, people, scenario, onSaved, onClose }: { item: WorkItem; people: RolePerson[]; scenario: WorkScenario; onSaved: (next: WorkItem) => void; onClose: () => void }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [draftItem] = useState<WorkItem>(item);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ error: unknown; input: IssueUpdateInput } | null>(null);
  const [dirty, setDirty] = useState(false);
  const markClean = usePanelDraft(`issue-edit:${item.id}`, dirty);
  const save = useMutation({ mutationFn: (input: IssueUpdateInput) => workApi.updateIssue(item.id, input, session.csrfToken) });
  const modules = useProjectModules(item.projectId);
  const milestones = useProjectMilestones(item.projectId);
  const projectLabels = useProjectLabels(item.projectId);
  function submit(values: IssueFormValues) {
    const input = issueInput(values);
    if (!input) return setError("请填写标题；工时估算须为大于 0 的数字或留空。");
    send({ ...input, version: draftItem.rowVersion });
  }
  function send(input: IssueUpdateInput) {
    setError(null);
    setRefused(null);
    save.mutate(input, {
      onSuccess: updated => { setDirty(false); markClean(); onSaved(updated); onClose(); },
      onError: reason => {
        setError(issueError(reason, "无法保存。已保留输入，请核对最新内容。"));
        setRefused({ error: reason, input });
        void queryClient.invalidateQueries({ queryKey: ["issue", item.id] });
      },
    });
  }
  return <Form<IssueFormValues> autoScrollToError onSubmitFail={focusFirstInvalidField} className="work-detail-editor"
    initValues={{ title: draftItem.title, body: draftItem.body, acceptance: draftItem.acceptance, kind: draftItem.kind, severity: draftItem.severity ?? undefined, priority: draftItem.priority, estimateHours: draftItem.estimateHours === null ? "" : String(draftItem.estimateHours), targetDate: draftItem.targetDate ?? undefined, reviewerId: draftItem.reviewerId, testerId: draftItem.testerId, collaboratorIds: draftItem.collaboratorIds, acceptorId: draftItem.acceptorId, releaserId: draftItem.releaserId, moduleId: draftItem.moduleId ?? "", milestoneId: draftItem.milestoneId ?? "", labels: draftItem.labels }}
    key={`${draftItem.id}:${draftItem.rowVersion}`} onValueChange={() => setDirty(true)} onSubmit={submit}><h2 className="work-detail-editor__title">编辑工作项</h2>{draftItem.rowVersion !== item.rowVersion ? <Banner closeIcon={null} fullMode={false} type="warning" title="内容已被更新" description="属性栏已显示最新事实；你的输入和原始版本仍保留。核对后可取消本次编辑，再从最新版本重新编辑。" /> : null}
  <IssueFields contentResource={issueResource(item.id)} currentKind={item.kind} currentMilestoneId={item.milestoneId} currentModuleId={item.moduleId} currentPriority={item.priority} projectId={item.projectId} includePeople labels={(projectLabels.data ?? []).map(entry => entry.label)} mentionPeople={people.filter(person => person.active && person.id !== session.person.id).map(person => ({ id: person.id, name: person.name }))} milestones={milestones.data ?? []} modules={modules.data ?? []} people={people} scenario={scenario} />
  {error ? <Banner bordered description={<>{error}{refused ? <div className="mt-2"><MissingDutyFix error={refused.error} manager onFixed={() => send(refused.input)} projectId={item.projectId} /></div> : null}</>} fullMode={false} title="未保存" type="danger" /> : null}
  <div className="work-detail-editor__actions">
    <Button theme="solid" htmlType="submit" loading={save.isPending}>保存</Button>
    <Button disabled={save.isPending} onClick={() => { setDirty(false); markClean(); onClose(); }} theme="outline">取消编辑</Button>
  </div></Form>;
}

const forwardLabels = { start: "开始执行", submit: "提交验收", complete: "验收完成" } as const;
/** The detail tabs besides those modules contribute, such as 代码. */
const detailTabs = new Set(["overview", "children", "deliverables", "discussion", "activity"]);

function optionLabel(option: IssueTransitionOption, simple: boolean): string {
  switch (option.action) {
    case "start":
    case "submit": return option.isDefault ? forwardLabels[option.action] : `${forwardLabels[option.action]}（${option.statusName}）`;
    case "complete": return `${simple ? "完成" : "验收完成"}${option.isDefault ? "" : `（${option.statusName}）`}`;
    case "triage": return option.isDefault ? "完成分诊" : `完成分诊（${option.statusName}）`;
    case "cancel": return option.isDefault ? "终止工作项" : `终止为「${option.statusName}」`;
    case "move": return `移到「${option.statusName}」`;
    default: return option.statusName;
  }
}

/** Conditions about who the user is rather than the work: the step is not theirs to take, so it is not offered. */
const actorBlockers = new Set(["ISSUE_ACCEPTANCE_REQUIRED", "DESIGNATED_ACCEPTOR_REQUIRED", "WORKFLOW_REVIEW_NOT_SUPPORTED"]);

/** The moves the server says the current user can make now; return and reopen ask for a reason in LifecycleActions. */
function useIssueTransitions(item: WorkItem) {
  const { session, workAuthorizationEpoch } = useWorkspace();
  return useQuery({
    queryKey: ["issue-transitions", item.id, item.rowVersion, session.person.id, workAuthorizationEpoch],
    queryFn: () => workApi.issueTransitions(item.id),
  });
}

/** The moves offered here (return and reopen ask for a reason elsewhere), the main forward step, and the step waiting on conditions. */
function nextSteps(item: WorkItem, transitions: IssueTransitionsView | undefined) {
  const options = (transitions?.version === item.rowVersion ? transitions.options : []).filter(option => option.action !== "return" && option.action !== "reopen" && option.action !== null);
  const forward = options.filter(option => option.action === "triage" || option.action === "start" || option.action === "submit" || option.action === "complete");
  const main = forward.find(option => option.available && option.isDefault) ?? forward.find(option => option.available);
  // The next step the user would take but for unmet conditions: it stays on show and lists them when clicked.
  const waiting = main ? undefined : forward.find(option => option.isDefault && option.blockers.length > 0 && !option.blockers.some(blocker => actorBlockers.has(blocker.code)));
  return { options, forward, main, waiting };
}

/** "还差 N 项条件" under the current stage, listing what the next step lacks when clicked. */
function NextStepGate({ item }: { item: WorkItem }) {
  const transitions = useIssueTransitions(item);
  const [open, setOpen] = useState(false);
  const { waiting } = nextSteps(item, transitions.data);
  if (!waiting) return null;
  const simple = item.workflow.preset === "simple";
  return <>
    <Button onClick={() => setOpen(true)} size="small" theme="borderless" type="warning">还差 {waiting.blockers.length} 项条件</Button>
    {open ? <TransitionBlockersDialog blockers={waiting.blockers} onClose={() => setOpen(false)} title={`「${optionLabel(waiting, simple)}」还差的条件`} /> : null}
  </>;
}

function StatusActions({ item, onSaved, primary = false }: { item: WorkItem; onSaved: (next: WorkItem) => void; primary?: boolean }) {
  const { session } = useWorkspace();
  const simple = item.workflow.preset === "simple";
  const transitions = useIssueTransitions(item);
  // The same moves as the board: a handoff asks for its handler, note and fields first, and failures show as a toast.
  const moves = useBoardMoves(onSaved);
  const { options, forward, main, waiting } = nextSteps(item, transitions.data);
  const go = (option: IssueTransitionOption) => moves.perform(item, option);
  const failure = moves.reasonDialog;
  if (primary) {
    const claim = transitions.data?.version === item.rowVersion ? transitions.data.claim : null;
    const claimButton = claim?.available ? <Button loading={moves.saving} onClick={() => void moves.claim(item)} theme="solid">认领</Button> : null;
    if (main) return <div className="flex flex-col gap-2">{claimButton}<Button loading={moves.saving} onClick={() => go(main)}>{optionLabel(main, simple)}</Button>{failure}</div>;
    if (waiting) {
      // What it lacks shows under the current stage of the progress bar; clicking the step lists it too.
      return <div className="flex flex-col gap-1">{claimButton}<Button onClick={() => go(waiting)} title={`还差 ${waiting.blockers.length} 项条件`}>{optionLabel(waiting, simple)}</Button>{failure}</div>;
    }
    if (claimButton) return <div className="flex flex-col gap-2">{claimButton}{failure}</div>;
    // An acceptor or manager waiting on the code gate sees why acceptance is not open yet.
    const gated = !simple && item.status === "review" && (item.acceptorId === session.person.id || options.some(option => option.action === "cancel" && option.available))
      ? forward.find(option => option.action === "complete" && option.isDefault && option.reason) : undefined;
    if (!gated) return failure;
    return <div className="flex flex-col gap-2"><Button disabled>{optionLabel(gated, simple)}</Button><Banner bordered closeIcon={null} description={`${gated.reason} 请在“代码评审”中关联或刷新实际证据并完成指定评审；满足后再由指定验收人验收，代码集成不会自动完成工作项。`} fullMode={false} title="暂不能验收" type="warning" />{failure}</div>;
  }
  // Cancelling sits in the "···" menu of the detail header.
  const rest = options.filter(option => option.available && option !== main && option.action !== "cancel");
  if (!rest.length) return failure;
  return <div className="flex flex-col gap-2"><Dropdown clickToHide position="bottomLeft" trigger="click" render={<Dropdown.Menu>{rest.map(option => <Dropdown.Item key={option.statusId} onClick={() => go(option)}>{optionLabel(option, simple)}</Dropdown.Item>)}</Dropdown.Menu>}><Button disabled={moves.saving} icon={<IconChevronDown />} theme="outline">变更状态</Button></Dropdown>{failure}</div>;
}

function BlockActions({ item, onSaved }: { item: WorkItem; onSaved: (next: WorkItem) => void }) {
  const { session } = useWorkspace();
  const [draftVersion, setDraftVersion] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const markClean = usePanelDraft(`block:${item.id}`, dirty);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({ mutationFn: (reason: string | null) => workApi.setIssueBlocked(item.id, { version: draftVersion ?? item.rowVersion, reason }, session.csrfToken) });
  if (item.blockedReason && draftVersion === null) return <div className="flex flex-col gap-2"><Banner bordered closeIcon={null} description={item.blockedReason} fullMode={false} title="当前阻塞" type="danger" /><Button loading={save.isPending} onClick={() => save.mutate(null, { onSuccess: onSaved, onError: reason => setError(issueError(reason, "无法解除阻塞")) })} theme="outline">解除阻塞</Button>{error ? <Banner bordered description={error} fullMode={false} title="操作失败" type="danger" /> : null}</div>;
  if (draftVersion === null) return <Button icon={<IconAlertCircle />} onClick={() => setDraftVersion(item.rowVersion)} theme="outline">记录阻塞</Button>;
  return <Form<ReasonValues> autoScrollToError onSubmitFail={focusFirstInvalidField} onValueChange={() => setDirty(true)} onSubmit={values => {
    const reason = String(values.reason ?? "").trim();
    if (!reason) return setError("请说明阻塞原因。");
    save.mutate(reason, { onSuccess: updated => { setDraftVersion(null); setDirty(false); markClean(); onSaved(updated); }, onError: failure => setError(issueError(failure, "无法记录阻塞")) });
  }}><Form.TextArea field="reason" label="阻塞原因" maxLength={2000} rows={3} rules={[{ required: true, message: "请说明阻塞原因。" }]} />
  {error ? <Banner bordered description={error} fullMode={false} title="操作失败" type="danger" /> : null}
  <Button htmlType="submit" loading={save.isPending}>保存阻塞</Button>
  <Button disabled={save.isPending} onClick={() => { setDraftVersion(null); setDirty(false); markClean(); }} theme="borderless">取消</Button></Form>;
}

function DependencyActions({ item, onSaved }: { item: WorkItem; onSaved: (next: WorkItem) => void }) {
  const { session } = useWorkspace();
  const [draftItem, setDraftItem] = useState<WorkItem | null>(null);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const markClean = usePanelDraft(`issue-dependencies:${item.id}`, dirty);
  const save = useMutation({ mutationFn: (dependencies: Array<{ dependsOnIssueId: string; kind: "blocks" | "relates" }>) => workApi.setIssueDependencies(item.id, { version: draftItem!.rowVersion, dependencies }, session.csrfToken) });
  const initialDependencies = draftItem?.dependencySummaries.map(dependency => `${dependency.id} ${dependency.kind}`).join("\n");

  function submit(values: DependencyValues) {
    const uniqueIds = new Set<string>();
    const dependencies: Array<{ dependsOnIssueId: string; kind: "blocks" | "relates" }> = [];
    for (const line of String(values.dependencies ?? "").split("\n")) {
      const entry = line.trim();
      if (!entry) continue;
      const [dependsOnIssueId, relationship] = entry.split(/\s+/);
      if (!dependsOnIssueId || (relationship !== "blocks" && relationship !== "relates")) {
        setError("每行请输入“工作项 ID blocks”或“工作项 ID relates”。");
        return;
      }
      if (dependsOnIssueId === item.id || uniqueIds.has(dependsOnIssueId)) {
        setError("依赖不能指向自身，且每个工作项只能出现一次。");
        return;
      }
      uniqueIds.add(dependsOnIssueId);
      dependencies.push({ dependsOnIssueId, kind: relationship });
    }
    setError(null);
    save.mutate(dependencies, {
      onSuccess: updated => {
        setDraftItem(null);
        setDirty(false);
        markClean();
        onSaved(updated);
      },
      onError: reason => setError(issueError(reason, "无法更新依赖；请核对工作项 ID 和访问范围。")),
    });
  }

  if (!draftItem) return <Button onClick={() => setDraftItem(item)} theme="outline">调整依赖</Button>;
  return <Form<DependencyValues> autoScrollToError onSubmitFail={focusFirstInvalidField} initValues={{ dependencies: initialDependencies }} key={`${draftItem.id}:${draftItem.rowVersion}`} onValueChange={() => setDirty(true)} onSubmit={submit}><div onInput={() => setDirty(true)}>
    <Form.TextArea field="dependencies" label="依赖工作项" maxLength={8000} placeholder={"每行一个：工作项 ID blocks\n或：工作项 ID relates"} rows={Math.max(3, item.dependencySummaries.length + 1)} />
  </div>
  {error ? <Banner bordered description={error} fullMode={false} title="未保存依赖" type="danger" /> : null}
  <div className="flex gap-2"><Button htmlType="submit" loading={save.isPending}>保存依赖</Button><Button disabled={save.isPending} onClick={() => { setDraftItem(null); setDirty(false); markClean(); }} theme="outline">取消</Button></div></Form>;
}

function LifecycleActions({ item, onSaved, sendBackRequested = false }: { item: WorkItem; onSaved: (next: WorkItem) => void; sendBackRequested?: boolean }) {
  const { session } = useWorkspace();
  const [command, setCommand] = useState<{ kind: "return" | "reopen"; version: number } | null>(null);
  const [dirty, setDirty] = useState(false);
  const markClean = usePanelDraft(`lifecycle:${item.id}`, dirty);
  const [error, setError] = useState<string | null>(null);
  const mutation = useMutation({ mutationFn: (reason: string) => command!.kind === "return"
    ? workApi.returnIssue(item.id, { version: command!.version, reason }, session.csrfToken)
    : workApi.reopenIssue(item.id, { version: command!.version, reason }, session.csrfToken) });
  const transitions = useIssueTransitions(item);
  const moves = useBoardMoves(onSaved);
  const current = transitions.data?.version === item.rowVersion ? transitions.data : null;
  const offered = current?.options ?? [];
  const back = current?.sendBack?.available ? current.sendBack : null;
  // The Feishu card's "打回" opens the page here; ask for the reason straight away, once.
  const [askedFromLink, setAskedFromLink] = useState(false);
  useEffect(() => {
    if (sendBackRequested && back && !askedFromLink) {
      setAskedFromLink(true);
      moves.sendBack(item, back);
    }
  }, [sendBackRequested, back, askedFromLink, moves, item]);
  // Sending back from review to where the work came from covers a return.
  const returnable = !(back && back.stage === "active") && offered.some(option => option.action === "return" && option.available);
  // A terminated item is restored by the main action above, with its own reason dialog.
  const reopenable = item.status !== "cancelled" && offered.some(option => option.action === "reopen" && option.available);
  if (!command && !returnable && !reopenable && !back) return null;
  return <div className="flex flex-col gap-2">
    {back && !command ? <Button onClick={() => moves.sendBack(item, back)} theme="outline" type="danger">打回到「{back.statusName}」</Button> : null}
    {moves.reasonDialog}
    {command ? <Form<ReasonValues> autoScrollToError onSubmitFail={focusFirstInvalidField} onValueChange={() => setDirty(true)} onSubmit={values => {
    const reason = String(values.reason ?? "").trim();
    if (!reason) return setError("请填写原因。");
    mutation.mutate(reason, { onSuccess: updated => { setCommand(null); setDirty(false); markClean(); onSaved(updated); }, onError: failure => setError(issueError(failure, "无法执行该操作")) });
  }}><Form.TextArea field="reason" label="原因" maxLength={2000} rows={3} rules={[{ required: true, message: "请填写原因。" }]} />
  {error ? <Banner bordered description={error} fullMode={false} title="操作失败" type="danger" /> : null}
  <Button htmlType="submit" loading={mutation.isPending}>{command.kind === "return" ? "确认退回" : item.status === "cancelled" ? "确认恢复" : "确认重新打开"}</Button>
  <Button disabled={mutation.isPending} onClick={() => { setCommand(null); setDirty(false); markClean(); }} theme="borderless">取消</Button></Form> : returnable || reopenable ? <Button onClick={() => setCommand({ kind: returnable ? "return" : "reopen", version: item.rowVersion })} theme="outline">{returnable ? "退回返工" : item.status === "cancelled" ? "恢复到待规划" : "重新打开"}</Button> : null}</div>;
}

function WorkItemHistory({ item }: { item: WorkItem }) {
  const [params] = useSearchParams();
  const selectedVersion = params.get("intent") ? null : params.get("version");
  const history = useQuery({ queryKey: ["issue-versions", item.id], queryFn: () => workApi.issueVersions(item.id) });
  useEffect(() => {
    if (!history.isSuccess || !selectedVersion || params.get("comment") || window.location.hash.startsWith("#comment-")) return;
    const frame = requestAnimationFrame(() => document.getElementById(`version-${selectedVersion}`)?.scrollIntoView({ block: "center" }));
    return () => cancelAnimationFrame(frame);
  }, [history.isSuccess, params, selectedVersion]);
  if (history.isPending) return <LoadingPanel rows={1} />;
  if (history.isError) return <ErrorPanel error={history.error} onRetry={() => history.refetch()} title="无法加载历史版本" />;
  if (!history.data.length && !selectedVersion) return null;
  return <section aria-label="历史版本" className="work-detail-history">
    <p className="work-detail-history__intro">历史版本只读显示，不替代当前字段。</p>
    {selectedVersion && !history.data.some(version => version.id === selectedVersion) ? <Banner closeIcon={null} description="链接指定的历史版本不存在或不在当前访问范围内。" fullMode={false} type="warning" /> : null}
    <div className="work-detail-history__entries">{history.data.map(version => <details className="work-detail-history__entry" id={`version-${version.id}`} key={version.id} open={selectedVersion === version.id}>
      <summary>{version.issueId === item.id ? "当前需求历史" : "关联需求历史"} · v{version.version} · {formatDateTime(version.createdAt)}</summary>
      <section className="work-detail-stack"><h3>需求说明</h3>{version.body ? <MarkdownView markdown={version.body} source={issueResource(version.issueId)} /> : <p className="work-detail-empty">未填写</p>}<h3>验收标准</h3>{version.acceptance ? <MarkdownView markdown={version.acceptance} source={issueResource(version.issueId)} /> : <p className="work-detail-empty">未填写</p>}</section>
    </details>)}</div>
  </section>;
}

function CommitmentHistory({ commitments, people }: { commitments: Commitment[]; people: WorkPerson[] }) {
  const personName = (id: string) => people.find(person => person.id === id)?.name ?? id;
  return <section aria-label={`承诺记录 ${commitments.length} 条`} className="work-detail-commitments">
    <p className="work-detail-history__intro">批准、接受、冲突、替代和取消均来自实际承诺记录。</p>
    {commitments.length ? <ul className="work-relation-list">{commitments.map(commitment => <li key={commitment.id}><div className="flex flex-wrap gap-2"><Tag color={commitment.state === "committed" ? "green" : commitment.state === "conflicted" ? "red" : "grey"} size="small">{commitment.state === "committed" ? "已承诺" : commitment.state === "pending_ack" ? "待确认" : commitment.state === "conflicted" ? "冲突" : commitment.state === "superseded" ? "已替代" : "已取消"}</Tag><span>{personName(commitment.personId)}</span><span>{formatHours(commitment.hours)}</span></div><p className="work-detail-history__intro">计划 {formatDate(commitment.plannedStart)} — {formatDate(commitment.plannedEnd)} · 到期 {formatDateTime(commitment.dueAt)}{commitment.reason ? ` · ${commitment.reason}` : ""}</p></li>)}</ul> : <p className="work-detail-empty">尚无承诺记录。</p>}
  </section>;
}

function RequirementContent({ item, scenario }: { item: WorkItem; scenario: WorkScenario }) {
  const source = issueResource(item.id);
  return <div className="work-detail-stack work-detail-description">
    <section><h3>描述</h3>{item.body ? <MarkdownView markdown={item.body} source={source} /> : <p className="work-detail-empty">尚未补充描述。</p>}</section>
    {scenario.visibleFields.includes("acceptance") ? <section><h3>验收标准</h3>{item.acceptance ? <MarkdownView markdown={item.acceptance} source={source} /> : <p className="work-detail-empty">尚未补充验收标准。</p>}</section> : null}
  </div>;
}

/** The item's people after the assignee, in role order; simple work has no review or acceptance. */
function issueRolePeople(item: WorkItem, simple: boolean): Array<{ role: IssueRole; personId: string | null }> {
  return [
    { role: "creator" as const, personId: item.ownerId },
    ...simple ? [] : [{ role: "reviewer" as const, personId: item.reviewerId }],
    { role: "tester" as const, personId: item.testerId },
    ...simple ? [] : [{ role: "acceptor" as const, personId: item.acceptorId }],
    { role: "releaser" as const, personId: item.releaserId },
  ];
}

/** The title, edited in place by whoever may edit the work item: Enter or leaving the field saves, Escape cancels. */
function InlineTitle({ item, canEdit, onSaved }: { item: WorkItem; canEdit: boolean; onSaved: (next: WorkItem) => void }) {
  const { session } = useWorkspace();
  const [draft, setDraft] = useState<string | null>(null);
  const markClean = usePanelDraft(`issue-title:${item.id}`, draft !== null && draft.trim() !== item.title);
  const save = useMutation({ mutationFn: (title: string) => workApi.updateIssue(item.id, { version: item.rowVersion, title }, session.csrfToken) });
  // Enter saves and then disables the field, whose blur would save a second time against the old version.
  const committing = useRef(false);
  const stop = () => { setDraft(null); markClean(); };
  function commit() {
    if (committing.current || draft === null) return;
    const title = draft.trim();
    if (!title || title === item.title) return stop();
    committing.current = true;
    save.mutate(title, {
      onSuccess: updated => { stop(); onSaved(updated); },
      onError: reason => Toast.error(issueError(reason, "标题没有保存，请刷新后重试")),
      onSettled: () => { committing.current = false; },
    });
  }
  if (draft !== null) {
    return <Input aria-label="标题" autoFocus className="work-detail-top__title-input" disabled={save.isPending} maxLength={200} onBlur={commit}
      onChange={setDraft} onKeyDown={event => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); commit(); }
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); stop(); }
      }} size="large" value={draft} />;
  }
  return <h1 className="work-detail-top__title">
    {canEdit ? <button className="work-detail-top__title-edit" onClick={() => setDraft(item.title)} title="点击修改标题" type="button">{item.title}<IconEditStroked aria-hidden /></button> : item.title}
  </h1>;
}

async function copyText(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    Toast.success(done);
  } catch {
    Toast.error("复制没有成功，请手动复制");
  }
}

/**
 * The header of a work item: number, status, how long it has stayed in its stage, last update, watching, nudging the
 * handler, copy link or number, previous and next in the list it was opened from, and a "···" menu for rare steps:
 * terminating, freezing, copying and moving to another project.
 */
function DetailHeader({ item, timeline, canEdit, canMove, canManage, fromList, onSaved, children }: {
  item: WorkItem; timeline: IssueTimelineView | undefined; canEdit: boolean; canMove: boolean;
  /** A project manager of the item's project, who may freeze and unfreeze it. */
  canManage: boolean;
  /** Opened from a list or view, whose loaded results previous and next step through. */
  fromList: boolean;
  onSaved: (next: WorkItem) => void; children?: ReactNode;
}) {
  const panel = useWorkspacePanel();
  const transitions = useIssueTransitions(item);
  const moves = useBoardMoves(onSaved);
  const simple = item.workflow.preset === "simple";
  const index = fromList ? panel.loadedItems.findIndex(entry => entry.id === item.id) : -1;
  const previous = index > 0 ? panel.loadedItems[index - 1] : undefined;
  const next = index >= 0 ? panel.loadedItems[index + 1] : undefined;
  const frozen = Boolean(item.frozen);
  const cancels = canMove && !frozen ? nextSteps(item, transitions.data).options.filter(option => option.action === "cancel" && option.available) : [];
  const [dialog, setDialog] = useState<"freeze" | "copy" | "move" | null>(null);
  const canFreeze = canManage && canMove && !frozen;
  const stay = timeline?.issueId === item.id && timeline.current.stage === item.status ? timeline.current.seconds : undefined;
  return <header className="work-detail-top">
    <div className="work-detail-top__bar">
      <IssueKey value={item.key} />
      <ItemStatusTag item={item} />
      {stay !== undefined ? <span className="work-detail-top__meta" title="在当前阶段停留的时长">已停留 {stay === null ? "未知" : formatStay(stay)}</span> : null}
      <span className="work-detail-top__meta" title={formatDateTime(item.updatedAt)}>更新于 {formatDateTime(item.updatedAt)}</span>
      <span className="work-detail-top__spacer" />
      <span className="work-detail-top__actions">
      {index >= 0 ? <span className="work-detail-top__nav">
        <Button aria-label="上一条" disabled={!previous} icon={<IconChevronLeft />} onClick={() => previous && panel.openDetail(previous.id)} size="small" theme="borderless" title="上一条" />
        <Button aria-label="下一条" disabled={!next} icon={<IconChevronRight />} onClick={() => next && panel.openDetail(next.id)} size="small" theme="borderless" title="下一条" />
      </span> : null}
      <WatchButton item={item} />
      {canMove ? <NudgeButton item={item} /> : null}
      <Button aria-label="复制链接" icon={<IconLink />} onClick={() => void copyText(`${window.location.origin}/tasks/${encodeURIComponent(item.id)}`, "已复制链接")} size="small" theme="borderless" title="复制链接" />
      <Button aria-label="复制编号" icon={<IconCopy />} onClick={() => void copyText(item.key, `已复制编号 ${item.key}`)} size="small" theme="borderless" title="复制编号" />
      {canMove ? <Dropdown clickToHide position="bottomRight" trigger="click" render={<Dropdown.Menu>
        <Dropdown.Item onClick={() => setDialog("copy")}>复制工作项</Dropdown.Item>
        {canManage ? <Dropdown.Item onClick={() => setDialog("move")}>移动到其他项目…</Dropdown.Item> : null}
        {canFreeze ? <Dropdown.Item onClick={() => setDialog("freeze")}>冻结</Dropdown.Item> : null}
        {cancels.length ? <Dropdown.Divider /> : null}
        {/* Terminating asks for the reason in its own form, which is the confirmation. */}
        {cancels.map(option => <Dropdown.Item key={option.statusId} onClick={() => moves.perform(item, option)} type="danger">{optionLabel(option, simple)}</Dropdown.Item>)}
      </Dropdown.Menu>}><Button aria-label="更多" disabled={moves.saving} icon={<IconMore />} size="small" theme="borderless" title="更多" /></Dropdown> : null}
      </span>
    </div>
    {moves.reasonDialog}
    {dialog === "freeze" ? <FreezeDialog item={item} onClose={() => setDialog(null)} onSaved={onSaved} /> : null}
    {dialog === "copy" ? <CopyDialog item={item} onClose={() => setDialog(null)} /> : null}
    {dialog === "move" ? <MoveDialog item={item} onClose={() => setDialog(null)} onMoved={onSaved} /> : null}
    <FrozenBanner canManage={canManage && canMove} item={item} onSaved={onSaved} />
    {item.parent ? <p className="work-detail-surface__parent">父项：<Button onClick={() => panel.openDetail(item.parent!.id)} size="small" theme="borderless"><IssueKey value={item.parent.key} />{item.parent.title}</Button></p> : null}
    <InlineTitle canEdit={canEdit} item={item} onSaved={onSaved} />
    {children}
  </header>;
}

/** The latest two discussion threads under the description, with a way into the whole discussion. */
function RecentDiscussion({ resource, source, onOpen }: { resource: MarkdownViewSource; source: MarkdownViewSource; onOpen: () => void }) {
  const recent = useQuery({
    queryKey: ["thread", resource.owner, resource.type, resource.contractVersion, resource.id, "recent"],
    queryFn: () => collaborationApi.thread(resource, { limit: 2 }),
  });
  const comments = (recent.data?.comments ?? []).filter(comment => !comment.deleted && comment.content).slice(0, 2).reverse();
  return <section className="work-detail-stack work-detail-recent" aria-label="最近讨论">
    <h2>最近讨论</h2>
    {recent.isPending ? <LoadingPanel rows={1} /> : recent.isError ? <p className="work-detail-empty">讨论暂时无法读取。</p>
      : comments.length === 0 ? <p className="work-detail-empty">还没有讨论。<Button onClick={onOpen} size="small" theme="borderless">发起讨论</Button></p>
      : <>
        <ol className="work-detail-recent__list">{comments.map(comment => <li key={comment.id}>
          <header><strong>{comment.author.name}</strong><time dateTime={comment.createdAt}>{formatDateTime(comment.createdAt)}</time>{comment.replyCount ? <span>{comment.replyCount} 条回复</span> : null}</header>
          <MarkdownView markdown={comment.content!.markdown} source={source} />
        </li>)}</ol>
        <Button className="work-detail-recent__more" onClick={onOpen} size="small" theme="borderless">查看全部讨论</Button>
      </>}
  </section>;
}

export function TaskDetailSurface({ taskId, initialIntent, embedded = false }: { taskId: string; initialIntent?: DetailIntent; embedded?: boolean }) {
  const { project, projectId: collectionProjectId, session, workAvailable, workContext } = useWorkspace();
  const projectAncestors = workContext?.projectAncestors ?? [];
  const projects = workContext?.projects ?? [];
  const panel = useWorkspacePanel();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const selectedTab = params.get("detailTab");
  // Earlier links named the overview's two former tabs.
  const requestedTab = selectedTab === "info" || selectedTab === "summary" ? "overview" : selectedTab;
  const activeTab = requestedTab && (detailTabs.has(requestedTab) || isTaskDetailSlotKey(requestedTab))
    ? requestedTab
    : params.get("comment") || location.hash.startsWith("#comment-") ? "discussion" : "overview";
  const changeTab = (tab: string) => {
    const next = new URLSearchParams(params);
    next.set("detailTab", tab);
    setParams(next, { replace: true, state: location.state });
  };
  const requestedSchedule = initialIntent?.kind === "schedule" || params.get("intent") === "schedule";
  const [scheduleOpen, setScheduleOpen] = useState(requestedSchedule);
  const [scheduleVisited, setScheduleVisited] = useState(requestedSchedule);
  const [editing, setEditing] = useState(false);
  const detail = useQuery({ queryKey: ["issue", taskId], queryFn: () => workApi.issue(taskId), enabled: Boolean(taskId) });
  const members = useQuery({
    queryKey: ["project-members", detail.data?.projectId],
    queryFn: () => workApi.projectMembers(detail.data?.projectId ?? ""),
    enabled: workAvailable && Boolean(detail.data?.projectId),
  });
  const commitments = useQuery({ queryKey: ["commitments", taskId], queryFn: () => workApi.commitments(taskId), enabled: Boolean(taskId) });
  const workflow = useProjectWorkflow(detail.data?.projectId);
  const timeline = useQuery({
    queryKey: ["issue-timeline", taskId, detail.data?.rowVersion], queryFn: () => workApi.issueTimeline(taskId),
    enabled: Boolean(taskId) && detail.isSuccess, placeholderData: previous => previous,
  });

  // Met by code signals that move without the work item changing, so read afresh rather than by version.
  const deliverables = useQuery({
    queryKey: ["issue-deliverables", taskId], queryFn: () => workApi.issueDeliverables(taskId), enabled: Boolean(taskId) && detail.isSuccess,
  });

  useEffect(() => { setScheduleOpen(requestedSchedule); if (requestedSchedule) setScheduleVisited(true); }, [requestedSchedule, taskId]);
  if (detail.isPending) return <LoadingPanel rows={5} />;
  if (detail.isError) return <ErrorPanel error={detail.error} onRetry={() => detail.refetch()} title="无法打开工作项" />;

  const item = detail.data;
  const people = members.data ? toPeople(members.data) : [];
  const membersReady = members.isSuccess;
  const detailProject = project?.id === item.projectId ? project : projects.find(candidate => candidate.id === item.projectId) ?? null;
  const isArchivedDetail = Boolean(detailProject?.archived);
  const workReadOnly = !workAvailable || isArchivedDetail;
  const canManage = detailProject?.role === "manager" && !isArchivedDetail;
  const canBlock = !isArchivedDetail && (canManage || item.assigneeId === session.person.id) && item.status !== "done" && item.status !== "cancelled";
  const canReturn = !isArchivedDetail && item.status === "review" && (canManage || item.reviewerId === session.person.id || item.acceptorId === session.person.id);
  const simpleWorkflow = item.workflow.preset === "simple";
  const taskDetailSlotContext = {
    issueId: item.id,
    projectId: item.projectId,
    readOnly: workReadOnly,
    workflow: { codeReviewEligible: !simpleWorkflow, preset: item.workflow.preset },
  } as const;
  const taskDetailSlots = getTaskDetailSlots(taskDetailSlotContext);
  const itemScenario = detailProject?.scenario.preset === item.workflow.preset
    ? detailProject.scenario
    : { ...workScenarioDefaults(item.workflow.preset), version: item.workflow.scenarioVersion };
  const expectedVersion = Number(params.get("version"));
  const intent = params.get("intent");
  const collectionState = parseWorkUrlState(params, { canIncludeDescendants: Boolean(project?.includeDescendants), defaultView: detailProject?.scenario.defaultView, me: session.person.id }).state;
  const searchText = collectionState.search.toLocaleLowerCase();
  const committedOverdue = item.status !== "done" && item.status !== "cancelled" && Boolean(item.committedDueAt && new Date(item.committedDueAt).getTime() < Date.now());
  const hasCollectionContext = embedded && location.pathname === "/tasks";
  const knownProjectNodes = [...projectAncestors, ...projects];
  const actualPathParts: string[] = [];
  const seenProjectIds = new Set<string>();
  let pathProjectId: string | null = item.projectId;
  while (pathProjectId && !seenProjectIds.has(pathProjectId)) {
    seenProjectIds.add(pathProjectId);
    const node = knownProjectNodes.find(candidate => candidate.id === pathProjectId);
    if (!node) break;
    actualPathParts.unshift(node.name);
    pathProjectId = node.parentId;
  }
  const analysisCollection = hasCollectionContext && params.get("analysis") === "1";
  const outsideCurrentFilter = hasCollectionContext && (analysisCollection ? !panel.loadedItems.some(loaded => loaded.id === item.id) : (
    Boolean(collectionProjectId && collectionProjectId !== item.projectId && !(collectionState.includeDescendants && seenProjectIds.has(collectionProjectId)))
    || Boolean(collectionState.mode === "personal" && item.assigneeId !== session.person.id)
    || (collectionState.statuses.length > 0 && !collectionState.statuses.includes(item.status))
    || Boolean(collectionState.assigneeId && collectionState.assigneeId !== item.assigneeId)
    || Boolean(collectionState.assignmentStatus && collectionState.assignmentStatus !== item.assignmentStatus)
    || Boolean(collectionState.priority && collectionState.priority !== item.priority)
    || Boolean(collectionState.kind && collectionState.kind !== item.kind)
    || Boolean(collectionState.overdue && !committedOverdue)
    || Boolean(collectionState.handlerId && collectionState.handlerId !== item.handlerId)
    || Boolean(collectionState.creatorId && collectionState.creatorId !== item.ownerId)
    || Boolean(collectionState.moduleId && collectionState.moduleId !== item.moduleId)
    || Boolean(collectionState.milestoneId && collectionState.milestoneId !== item.milestoneId)
    || Boolean(searchText && !`${item.key}\n${item.title}\n${item.body}`.toLocaleLowerCase().includes(searchText))
  ));
  const projectLabel = actualPathParts.length ? actualPathParts.join(" / ") : detailProject?.name ?? item.projectId;
  const saved = (updated: WorkItem) => {
    queryClient.setQueryData(["issue", item.id], updated);
    invalidateWorkData(queryClient, item.projectId, item.id);
  };

  const canEditFields = canManage && workAvailable;
  // Frozen work takes comments only; the server refuses the rest, so the actions are not offered.
  const actions = <fieldset className="work-detail-actions work-detail-actions--primary" disabled={!workAvailable || Boolean(item.frozen)} style={{ border: 0, padding: 0, minWidth: 0 }}>
    {!isArchivedDetail && detailProject ? <AssignmentActions item={item} onSaved={saved} /> : null}
    {!isArchivedDetail && detailProject ? <StatusActions item={item} onSaved={saved} primary /> : null}
    {canManage && simpleWorkflow && membersReady && (item.status === "backlog" || item.status === "planned") && item.assignmentStatus !== "accepted" ? <SimpleAssignmentActions item={item} onSaved={saved} people={members.data} /> : null}
    {canManage && item.status === "cancelled" && !item.frozen ? <RestoreCancelledButton item={item} onSaved={saved} primary /> : null}
    {canManage && !simpleWorkflow && membersReady && (item.status === "backlog" || item.assignmentStatus === "conflict") ? <Button icon={<IconCalendarClock />} onClick={() => { setEditing(false); setScheduleVisited(true); setScheduleOpen(true); }} theme="solid">安排执行</Button> : null}
    {canManage && membersReady && !isArchivedDetail ? <Button disabled={editing} icon={<IconEditStroked />} onClick={() => { setScheduleOpen(false); setEditing(true); }} theme="outline">编辑</Button> : null}
    <Button icon={<IconComment />} onClick={panel.openAgent} theme="light" type="tertiary">让助手帮忙</Button>
    {!isArchivedDetail && (canManage || canBlock || canReturn || item.handlerId === session.person.id) ? <details className="work-detail-more-actions"><summary>更多操作</summary><div className="work-detail-actions work-detail-actions--more">
      {canManage && detailProject ? <WorkflowMigrationActions item={item} onSaved={saved} scenario={detailProject.scenario} /> : null}
      {canManage && !simpleWorkflow && membersReady && item.status !== "backlog" && item.status !== "triage" && item.status !== "done" && item.status !== "cancelled" ? <Button icon={<IconCalendarClock />} onClick={() => { setEditing(false); setScheduleVisited(true); setScheduleOpen(true); }}>调整安排</Button> : null}
      <StatusActions item={item} onSaved={saved} />
      {canBlock ? <BlockActions item={item} onSaved={saved} /> : null}
      <LifecycleActions item={item} onSaved={saved} sendBackRequested={intent === "send-back" && expectedVersion === item.rowVersion} />
      {canManage ? <DependencyActions item={item} onSaved={saved} /> : null}
      {canManage ? <ReminderDialog projectId={item.projectId} source={{ resource: issueResource(item.id), label: item.title }} /> : null}
    </div></details> : null}
  </fieldset>;

  // Shown twice: in the side column of the wide layout, and inside the overview in the narrow one.
  const facts = <dl className="work-plan-dates work-detail-facts">
    <div><dt>{roleName(workflow.data, "assignee")}</dt><dd>{item.assignee?.name ?? "未分配"}</dd></div>
    {item.handlerRole ? <div><dt>当前处理人</dt><dd>
      {item.awaitingClaim ? `待认领（${roleName(workflow.data, item.handlerRole)}）` : `${item.handler?.name ?? "未指定"} · ${roleName(workflow.data, item.handlerRole)}`}
    </dd></div> : null}
    {item.sendBackCount > 0 ? <div><dt>打回次数</dt><dd>{item.sendBackCount}</dd></div> : null}
    {item.committedDueAt || itemScenario.visibleFields.includes("targetDate") ? <div><dt>{item.committedDueAt ? "承诺截止" : "目标日期"}</dt><dd>{item.committedDueAt ? formatDateTime(item.committedDueAt) : formatDate(item.targetDate)}</dd></div> : null}
    <div><dt>所属项目</dt><dd>{projectLabel}</dd></div>
    <div><dt>固定流程</dt><dd>{simpleWorkflow ? "简洁协作" : "严格安排"} · 契约 v{item.workflow.contractVersion} · 配置 v{item.workflow.scenarioVersion}</dd></div>
    <div><dt>创建时间</dt><dd>{formatDateTime(item.createdAt)}</dd></div>
    {item.committedDueAt && itemScenario.visibleFields.includes("targetDate") ? <div><dt>目标日期</dt><dd>{formatDate(item.targetDate)}</dd></div> : null}
    <div><dt>计划区间</dt><dd>{formatDate(item.plannedStart)} — {formatDate(item.plannedEnd)}</dd></div>
    {issueRolePeople(item, simpleWorkflow).map(({ role, personId }) => <div key={role}>
      <dt>{roleName(workflow.data, role)}</dt><dd>{personId ? people.find(person => person.id === personId)?.name ?? personId : "未指定"}</dd>
    </div>)}
    <div><dt>协作人</dt><dd>{item.collaborators.length ? item.collaborators.map(person => person.name).join("、") : "未指定"}</dd></div>
  </dl>;

  const content = <div className="work-detail-surface">
    <DetailHeader canEdit={canEditFields && !item.frozen} canManage={canManage} fromList={embedded || Boolean((location.state as { workspaceDetailOrigin?: unknown } | null)?.workspaceDetailOrigin)} canMove={!isArchivedDetail && Boolean(detailProject) && workAvailable} item={item} onSaved={saved} timeline={timeline.data}>
      <div className="work-detail-surface__tags">
        <Tag color={item.kindColor} size="small" type="light">{item.kindLabel}</Tag>
        {item.severity ? <Tag color={item.severityColor ?? "grey"} size="small" type="ghost">{item.severityLabel}</Tag> : null}
        {itemScenario.visibleFields.includes("priority") ? <ItemPriorityTag item={item} suffix="优先级" /> : null}
        {item.labels.length ? <LabelTags labels={item.labels} projectId={item.projectId} /> : null}
        <Tag color={simpleWorkflow ? "cyan" : "purple"} size="small" type="light">{simpleWorkflow ? "简洁协作" : "严格安排"} · 配置 v{item.workflow.scenarioVersion}</Tag>
        {item.assignmentStatus === "pending_ack" ? <Tag color="orange" size="small">待确认安排</Tag> : null}
        {item.blockedReason ? <Tag color="red" size="small">已阻塞</Tag> : null}
        {item.frozen ? <Tag color="blue" size="small">已冻结</Tag> : null}
        {item.cancellation?.reason ? <Tag color="grey" size="small">终止原因：{issueCancelReasonLabels[item.cancellation.reason]}{item.cancellation.note ? `（${item.cancellation.note}）` : ""}</Tag> : null}
      </div>
    </DetailHeader>
    {timeline.data?.issueId === item.id ? <IssueStageBar deliverables={deliverables.data?.issueId === item.id ? deliverables.data.stages : undefined} gate={!isArchivedDetail && detailProject && workAvailable ? <NextStepGate item={item} /> : null} timeline={timeline.data} />
      : timeline.isError ? <p className="work-detail-empty">阶段进度暂时无法读取。</p> : null}
    {intent && ["schedule", "report-conflict", "submit-review", "send-back"].includes(intent) ? <Banner bordered closeIcon={null} description={expectedVersion > 0 && expectedVersion !== item.rowVersion ? "链接中的动作版本已过期。请核对当前事实后重新选择操作；打开链接不会自动执行。" : intent === "report-conflict" ? "请核对当前安排，再填写冲突原因。" : intent === "submit-review" ? "请核对交付内容，再选择提交审核。" : intent === "send-back" ? "请填写打回原因；工作项会回到上一位处理人手中。" : simpleWorkflow ? "此工作项固定为简洁协作，不使用容量安排。由项目管理者直接分派，实际负责人确认后开始和完成。" : "请核对工作项及容量，再生成安排提案。"} fullMode={false} title={expectedVersion > 0 && expectedVersion !== item.rowVersion ? "动作提示已过期" : "待处理动作"} type={expectedVersion > 0 && expectedVersion !== item.rowVersion ? "warning" : "info"} /> : null}
    {outsideCurrentFilter ? <Banner bordered closeIcon={null} description={`该工作项位于 ${projectLabel}，仍按实际项目权限显示；关闭后将回到原筛选集合。`} fullMode={false} title={analysisCollection ? "不在当前已加载的分析来源页中" : "当前筛选外的工作项"} type="info" /> : null}
    {workReadOnly ? <Banner bordered closeIcon={null} description={workAvailable ? "该项目已归档，工作项、历史和讨论仍可查看，但不能继续写入或安排。" : "Work 当前已停用。工作项、历史和讨论仍可查看，但不能继续写入或安排；重新启用不会自动提交任何本地输入。"} fullMode={false} title={workAvailable ? "项目已归档" : "Work 当前只读"} type="warning" /> : null}
    {members.isError ? <ErrorPanel error={members.error} onRetry={() => members.refetch()} title="成员资料暂不可用，人员相关操作已暂停" /> : null}
    <div className={`work-detail-layout is-tab-${activeTab}${editing ? " is-editing" : ""}${scheduleOpen ? " is-scheduling" : ""}`}>
    <div className="work-detail-main">
    {editing && canManage && membersReady ? <div className="work-detail-editing"><DetailEditForm item={item} onClose={() => setEditing(false)} onSaved={saved} people={people} scenario={itemScenario} /></div> : null}
    {scheduleVisited && !simpleWorkflow && canManage && membersReady ? <div className="work-detail-schedule" hidden={!scheduleOpen}>
      <ScheduleProposalSurface key={`${item.id}:${initialIntent?.dates?.start ?? ""}:${initialIntent?.dates?.end ?? ""}`} canApprove initialDates={initialIntent?.dates} item={item} onDone={() => setScheduleOpen(false)} people={toPeople(members.data.filter(member => member.active && (workflow.data?.handlerScope === "open" || member.duties.includes("executor"))))} />
    </div> : null}
    {scheduleOpen && simpleWorkflow ? <Banner closeIcon={null} fullMode={false} type="info" title="简洁协作不需要安排提案" description="请返回概览，由项目管理者直接分派；实际负责人确认后可以开始和完成。" /> : scheduleOpen && (!canManage || !membersReady) ? <Banner closeIcon={null} fullMode={false} type="warning" title="暂不能安排" description="安排需要当前项目管理资格及可用的成员资料。" /> : null}
    <div className="work-detail-content" hidden={editing || (scheduleOpen && !simpleWorkflow && canManage && membersReady)}>
      <Tabs activeKey={isTaskDetailSlotKey(activeTab) && !taskDetailSlots.some(slot => slot.tabKey === activeTab) ? "overview" : activeTab} className="work-detail-tabs" keepDOM lazyRender onChange={changeTab} size="medium" tabPaneMotion={false}>
        <TabPane itemKey="overview" tab="概览">
          <section className="work-detail-overview" aria-label="工作项概览">
            {item.responseNote ? <Banner closeIcon={null} description={item.responseNote} fullMode={false} title="成员反馈" type="warning" /> : null}
            {simpleWorkflow ? <Banner bordered closeIcon={null} description="此工作项固定为简洁协作：项目管理者直接分派，实际负责人确认后开始并完成；不会要求工时、容量、评审或验收。" fullMode={false} title="简洁协作流程" type="info" /> : null}
            <RequirementContent item={item} scenario={itemScenario} />
            <div className="work-detail-facts-inline">{facts}</div>
            <RecentDiscussion onOpen={() => changeTab("discussion")} resource={issueResource(item.id)} source={issueResource(item.id)} />
            <section className="work-detail-stack work-detail-relations"><h2>关联与依赖</h2>
              {item.dependencySummaries.length ? <ul className="work-relation-list">{item.dependencySummaries.map(dependency => <li key={dependency.id}><Button onClick={() => panel.openDetail(dependency.id)} theme="borderless">{dependency.title}</Button> · {dependency.kind === "blocks" ? "阻塞关系" : "关联"} · {workStatusMeta[dependency.status].label}</li>)}</ul> : <p className="work-detail-empty">尚无关联工作项。</p>}
            </section>
            <details className="work-detail-history-disclosure"><summary>承诺记录</summary>{commitments.isPending ? <LoadingPanel rows={1} /> : commitments.isError ? <ErrorPanel error={commitments.error} onRetry={() => commitments.refetch()} title="无法加载承诺记录" /> : <CommitmentHistory commitments={commitments.data} people={people} />}</details>
            <details className="work-detail-history-disclosure" open={Boolean(params.get("version") && !params.get("intent"))}><summary>历史版本</summary><WorkItemHistory item={item} /></details>
          </section>
        </TabPane>
        <TabPane itemKey="children" tab={item.children.total ? `子项 ${item.children.closed}/${item.children.total}` : "子项"}>
          <IssueChildren canCreate={!workReadOnly && (detailProject?.role === "manager" || detailProject?.role === "member")} canManage={canManage && workAvailable} item={item} scenarioVersion={detailProject?.scenario.version ?? null} />
        </TabPane>
        <TabPane itemKey="deliverables" tab={deliverables.data?.items.length ? `交付物 ${deliverables.data.items.filter(entry => entry.satisfied).length}/${deliverables.data.items.length}` : "交付物"}>
          <IssueDeliverables error={deliverables.error} onRetry={() => deliverables.refetch()} pending={deliverables.isPending} projectId={item.projectId} stages={workflow.data?.stages} view={deliverables.data} />
        </TabPane>
        {taskDetailSlots.map(slot => <TabPane itemKey={slot.tabKey} key={slot.id} tab={slot.tab}>
          {slot.render(taskDetailSlotContext)}
        </TabPane>)}
        <TabPane className="work-detail-discussion" itemKey="discussion" tab="讨论">
          <ThreadPanel projectId={item.projectId} resource={issueResource(item.id)} readOnly={workReadOnly} openingPost={
            <article className="thread-panel__opening" aria-label="讨论起点：工作项原文">
              <header><Tag size="small" color="blue">工作项原文</Tag><time dateTime={item.createdAt}>{formatDateTime(item.createdAt)}</time><span>当前版本</span></header>
              <h2>{item.title}</h2>
              <details className="thread-panel__opening-details">
                <summary>{itemScenario.visibleFields.includes("acceptance") ? "查看描述与验收标准" : "查看描述"}</summary>
                <RequirementContent item={item} scenario={itemScenario} />
              </details>
            </article>
          } />
        </TabPane>
        <TabPane itemKey="activity" tab="操作记录">
          <IssueActivityLog issueId={item.id} version={item.rowVersion} />
        </TabPane>
      </Tabs>
    </div>
    </div>
    <aside aria-label="操作与属性" className="work-detail-side">
      {actions}
      <div className="work-detail-side__facts">{facts}</div>
    </aside>
    </div>
  </div>;
  return content;
}

function IntakeTriage({ projectId, scenario, onOpenDetail, onReview }: { projectId: string; scenario: WorkScenario; onOpenDetail: (id: string) => void; onReview: () => void }) {
  const { session } = useWorkspace();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const requestedIntakeId = params.get("intake");
  const [open, setOpen] = useState(Boolean(requestedIntakeId));
  const [selected, setSelected] = useState<Intake | null>(null);
  const intakes = useQuery({ queryKey: ["intakes", projectId], queryFn: () => workApi.intakes(projectId), enabled: open });
  const accept = useMutation({ mutationFn: ({ intake, issue }: { intake: Intake; issue: IssueCreateInput }) => workApi.acceptIntake(intake.id, { version: intake.rowVersion, issue }, session.csrfToken) });
  const reject = useMutation({ mutationFn: ({ intake, reason }: { intake: Intake; reason: string }) => workApi.rejectIntake(intake.id, { version: intake.rowVersion, reason }, session.csrfToken) });
  const pending = intakes.data?.filter(intake => intake.status === "open") ?? [];
  useEffect(() => {
    if (requestedIntakeId) setOpen(true);
  }, [requestedIntakeId]);
  useEffect(() => {
    if (!requestedIntakeId || !intakes.data) return;
    const intake = intakes.data.find(item => item.id === requestedIntakeId && item.status === "open");
    if (intake) setSelected(intake);
    else Toast.warning("该请求已处理或不在当前授权项目中。");
    const next = new URLSearchParams(params);
    next.delete("intake");
    setParams(next, { replace: true });
  }, [intakes.data, params, requestedIntakeId, setParams]);
  function resolved(issue?: WorkItem) {
    void queryClient.invalidateQueries({ queryKey: ["intakes", projectId] });
    invalidateWorkData(queryClient, projectId, issue?.id);
    setSelected(null);
    if (issue) { setOpen(false); onOpenDetail(issue.id); }
  }
  return <section className="work-intake-triage">
    <Dropdown clickToHide position="bottomRight" trigger="click" render={<Dropdown.Menu>
      <Dropdown.Item onKeyDown={event => { if (event.key === "Enter" || event.key === " ") event.preventDefault(); }} onClick={() => setOpen(true)}>请求{intakes.data ? ` · ${pending.length}` : ""}</Dropdown.Item>
      <Dropdown.Item onClick={onReview}>待审核工作项</Dropdown.Item>
      <Dropdown.Item onClick={() => navigate(projectHref("/proposals", projectId))}>安排提案</Dropdown.Item>
    </Dropdown.Menu>}><Button icon={<IconChevronDown />} iconPosition="right" type="tertiary" theme="outline">待处理{open && pending.length ? ` · ${pending.length}` : ""}</Button></Dropdown>
    <Modal visible={open} title="需求请求" footer={null} centered width="min(640px, calc(100vw - 32px))" bodyStyle={modalBodyStyle}
      closable={!selected} maskClosable={!selected} onCancel={() => { if (!selected) setOpen(false); }}>
      {selected ? <IntakeDecision key={selected.id} intake={selected} scenario={scenario} error={accept.error ?? reject.error} onAccept={(issue, onSaved) => accept.mutate({ intake: selected, issue }, { onSuccess: created => { onSaved(); resolved(created); } })} onClose={() => setSelected(null)} onReject={reason => reject.mutate({ intake: selected, reason }, { onSuccess: () => resolved() })} pending={accept.isPending || reject.isPending} />
        : intakes.isPending ? <LoadingPanel rows={2} /> : intakes.isError ? <ErrorPanel error={intakes.error} onRetry={() => intakes.refetch()} title="无法加载需求请求" />
        : <div className="work-intake-triage__list">{pending.length ? pending.map(intake => <Card bodyStyle={{ padding: 16 }} key={intake.id}><strong>{intake.title}</strong><p>{intake.body || "未填写说明"}</p><Button onClick={() => { accept.reset(); reject.reset(); setSelected(intake); }} size="small" theme="light">处理</Button></Card>) : <EmptyPanel title="暂无待处理请求" description="成员提交的需求请求会显示在这里。" />}</div>}
    </Modal>
  </section>;
}

function IntakeDecision({ intake, scenario, pending, error, onAccept, onReject, onClose }: { intake: Intake; scenario: WorkScenario; pending: boolean; error: unknown; onAccept: (issue: IssueCreateInput, onSaved: () => void) => void; onReject: (reason: string) => void; onClose: () => void }) {
  const [mode, setMode] = useState<"accept" | "reject">("accept");
  const [capturedScenario] = useState(() => scenario);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const markClean = usePanelDraft(`intake:${intake.id}`, dirty);
  const close = () => {
    const leave = () => { markClean(); onClose(); };
    if (dirty) Modal.confirm({ title: "放弃未保存的处理内容？", content: "请求本身仍保留，尚未提交的处理内容会丢失。", okText: "放弃修改", cancelText: "继续处理", onOk: leave });
    else leave();
  };
  return <Card className="work-intake-decision" title={mode === "accept" ? "接收请求" : "拒绝请求"}>
    <div className="flex gap-2"><Button disabled={pending} onClick={() => setMode("accept")} size="small" theme={mode === "accept" ? "solid" : "outline"}>接收</Button><Button disabled={pending} onClick={() => setMode("reject")} size="small" theme={mode === "reject" ? "solid" : "outline"}>拒绝</Button></div>
    {scenario.version !== capturedScenario.version ? <Banner bordered closeIcon={null} description={`当前处理草稿固定为配置 v${capturedScenario.version}；项目已更新为 v${scenario.version}。请取消后重新打开，不能静默采用新规则。`} fullMode={false} title="项目协作配置已更新" type="warning" /> : null}
    {error || validationError ? <Banner bordered description={validationError ?? issueError(error, "处理失败，请核对请求状态后重试。")} fullMode={false} title="请求尚未处理" type="danger" /> : null}
    <div hidden={mode !== "accept"}>
      <Form<IssueFormValues> autoScrollToError onSubmitFail={focusFirstInvalidField} initValues={{ title: intake.title, body: intake.body, kind: "bug", priority: "medium", targetDate: intake.requestedDate ?? undefined }} onValueChange={() => setDirty(true)} onSubmit={values => {
        const input = issueInput(values);
        if (!input) return setValidationError("请填写工作项标题和有效工时。");
        setValidationError(null);
        onAccept({ ...input, scenarioVersion: capturedScenario.version }, markClean);
      }}><IssueFields people={[]} includePeople={false} projectId={intake.projectId} scenario={capturedScenario} />
      <div className="flex gap-2"><Button htmlType="submit" loading={pending}>接收并创建</Button><Button disabled={pending} onClick={close} theme="outline">取消</Button></div></Form>
    </div>
    <div hidden={mode !== "reject"}>
      <Form<ReasonValues> autoScrollToError onSubmitFail={focusFirstInvalidField} onValueChange={() => setDirty(true)} onSubmit={values => {
        const reason = String(values.reason ?? "").trim();
        if (!reason) return setValidationError("请填写拒绝原因。");
        setValidationError(null);
        onReject(reason);
      }}><Form.TextArea field="reason" label="拒绝原因" maxLength={2000} rows={3} rules={[{ required: true, message: "请填写拒绝原因。" }]} />
      <div className="flex gap-2"><Button htmlType="submit" loading={pending}>确认拒绝</Button><Button disabled={pending} onClick={close} theme="outline">取消</Button></div></Form>
    </div>
  </Card>;
}

export function TasksPage() {
  const { project, projectId, session, workAvailable } = useWorkspace();
  const panel = useWorkspacePanel();
  const [params, setParams] = useSearchParams();
  const [correctionNotice, setCorrectionNotice] = useState<string | null>(null);
  const manager = project?.role === "manager";
  const archived = Boolean(project?.archived);
  const canAnalyze = Boolean(manager && !archived && workAvailable);
  const analysisOpen = canAnalyze && params.get("analysis") === "1";
  const me = session.person.id;
  const parsed = useMemo(() => parseWorkUrlState(params, { canIncludeDescendants: Boolean(project?.includeDescendants), defaultView: project?.scenario.defaultView, me }), [me, params, project?.includeDescendants, project?.scenario.defaultView]);
  const members = useQuery({ queryKey: ["project-members", projectId], queryFn: () => workApi.projectMembers(projectId as string), enabled: Boolean(projectId) && !analysisOpen });
  useEffect(() => {
    if (!project || !projectId || !parsed.normalized) return;
    if (parsed.corrections.length) setCorrectionNotice(parsed.corrections.join(" "));
    setParams(serializeWorkUrlState(params, parsed.state), { replace: true });
  }, [params, parsed, project, projectId, setParams]);

  if (!project || !projectId) return <EmptyPanel description="选择项目后查看工作项。" title="未选择项目" />;

  const people = toPeople(members.data ?? []);
  const change = (next: WorkUrlState) => setParams(serializeWorkUrlState(params, next));
  const openDetail = (id: string, intent?: DetailIntent) => panel.openDetail(id, { intent });
  const canWrite = Boolean(manager && !archived);
  const toggleAnalysis = () => {
    const next = new URLSearchParams(params);
    if (analysisOpen) next.delete("analysis");
    else next.set("analysis", "1");
    setParams(next);
  };
  return <div className="page-layout page-layout--compact">
    <PageHeader
      actions={<>
        {canAnalyze ? <Button aria-pressed={analysisOpen} onClick={toggleAnalysis} theme={analysisOpen ? "solid" : "outline"}>管理分析</Button> : null}
        {manager && !analysisOpen ? <IssueImportDialog csrfToken={session.csrfToken} disabled={archived} projectId={projectId} /> : null}
        {session.capabilities.includes("data.export") ? <a className="semi-button semi-button-tertiary semi-button-outline" download href={endpoint(`/projects/${encodeURIComponent(projectId)}/export/issues.csv`)}>导出 CSV</a> : null}
        {!analysisOpen && canWrite ? <IntakeTriage onOpenDetail={id => openDetail(id)} onReview={() => change({ ...parsed.state, page: 1, statuses: ["review"] })} projectId={projectId} scenario={project.scenario} /> : null}
        {!analysisOpen ? <Button theme="solid" disabled={archived} icon={<IconPlus />} onClick={() => panel.openCreate("issue")}>新建工作项</Button> : null}
      </>}
      description={`项目：${project.name}`}
      title="工作项"
    />
    {correctionNotice ? <Banner closeIcon={null} description={correctionNotice} fullMode={false} title="已修正链接参数" type="warning" /> : null}
    {!analysisOpen && members.isError ? <ErrorPanel error={members.error} onRetry={() => members.refetch()} title="成员资料暂不可用，工作项仍可浏览" /> : null}
    {analysisOpen ? null : <ViewBar archived={archived} canIncludeDescendants={Boolean(manager && project.includeDescendants)} onApply={change} projectId={projectId} state={parsed.state} />}
    {analysisOpen ? <WorkAnalysisSurface currentProject={{ id: project.id, name: project.name }} onLoadedItems={panel.setLoadedItems} onOpenDetail={(id, source) => panel.openDetail(id, { analysisSource: source })} /> : <WorkSurface canIncludeDescendants={Boolean(project.includeDescendants)} canSchedule={canWrite} canUseManager={Boolean(manager)} onChange={change} onLoadedItems={panel.setLoadedItems} onOpenDetail={openDetail} people={people} projectId={projectId} value={parsed.state} visibleFields={project.scenario.visibleFields} />}
  </div>;
}

export function TaskDetailPage() {
  const { taskId } = useParams<{ taskId: string }>();
  const navigate = useNavigate();
  if (!taskId) return <EmptyPanel action={<Button icon={<IconArrowLeft />} onClick={() => navigate("/tasks")}>返回工作项</Button>} description="链接缺少工作项标识。" title="无法打开工作项" />;
  return <div className="work-detail-page"><TaskDetailSurface key={taskId} taskId={taskId} /></div>;
}
