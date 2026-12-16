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
import { collaboratorOptions, issueError, issueResource, roleHint, roleOptions, toPeople, useProjectLabels, useProjectMilestones, useProjectModules, type RolePerson } from "@/components/work-detail/shared";
import { TaskDetailSurface } from "@/components/work-detail/work-detail";

export { TaskDetailSurface };


/** Where images pasted into a work item being created are held until it exists. */
function projectContentResource(projectId: string): MarkdownViewSource {
  return { owner: "work", type: "project", contractVersion: 1, id: projectId };
}

export type IssueFormValues = {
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

export function issueInput(values: IssueFormValues): IssuePayloadValues | null {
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

export function IssueFields({ projectId, currentPriority, currentKind, people, scenario, disabled = false, includePeople = true, modules = [], currentModuleId = null, milestones = [], currentMilestoneId = null, labels = [], contentResource, layout = "edit", mentionPeople }: {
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
      onSuccess: async issue => {
        // Images pasted while creating were held by the project; they now belong to the new work item.
        const images = [...new Set([...`${input.body}\n${input.acceptance}`.matchAll(/resource:collaboration:attachment:1:([0-9a-f-]{36})/gi)].map(match => match[1]!))];
        if (images.length) {
          try {
            await collaborationApi.adoptContentAttachments(session.csrfToken, { from: projectContentResource(projectId), to: issueResource(issue.id), attachmentIds: images });
          } catch {
            Toast.warning("工作项已创建，但图片没能转到工作项下；项目成员仍可查看这些图片。");
          }
        }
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
      <IssueFields contentResource={projectContentResource(projectId)} disabled={scenarioChanged} includePeople={isManager} layout="create" mentionPeople={mentionable} projectId={projectId} labels={(projectLabels.data ?? []).map(item => item.label)} milestones={milestones.data ?? []} modules={modules.data ?? []} people={people} scenario={capturedScenario} />
      {error ? <Banner bordered description={error} fullMode={false} title="无法创建工作项" type="danger" /> : null}
      <Button className="work-create-form__submit" disabled={scenarioChanged} theme="solid" htmlType="submit" loading={createIssue.isPending}>创建工作项</Button>
    </Form>
    {isManager ? null : <p className="work-create-surface__intro">不确定该不该做、或者想请别的项目处理？可以<Button onClick={() => panel.openCreate("intake")} size="small" theme="borderless">提交需求请求</Button>，由项目管理员决定。</p>}
  </section>;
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
