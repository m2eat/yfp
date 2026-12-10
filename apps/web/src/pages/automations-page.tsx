import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconDelete, IconEditStroked, IconPlay, IconPlus } from "@douyinfe/semi-icons";
import { Banner, Button, Form, Modal, Popconfirm, Switch, Tag, Toast } from "@douyinfe/semi-ui";
import {
  AUTOMATION_CRON_MIN_INTERVAL_MINUTES, automationRunsWithoutIssue, automationTemplates, issueKindLabels, issueKinds, issuePriorities, issuePriorityLabels, issueSeverities, issueSeverityLabels,
  type AutomationInput, type AutomationTrigger, type AutomationView, type IssueKind, type IssuePriority, type IssueSeverity,
} from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { EmptyPanel, ErrorPanel, LoadingPanel, PageHeader } from "@/components/states";
import { ActionListEditor, FieldConditionsEditor, useAutomationReferences, type ActionDraft, type FieldConditionDraft } from "@/components/automation-actions-editor";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import { AutomationRunsDialog } from "@/components/automation-runs-dialog";
import { actionsText, eventOptions, runStatus, triggerText, usageText, weekdayNames } from "@/lib/automation-format";
import "@/pages/automations-page.css";

const triggerKindOptions: Array<{ value: AutomationTrigger["kind"]; label: string }> = [
  { value: "schedule", label: "每周" }, { value: "monthly", label: "每月" }, { value: "once", label: "单次" }, { value: "cron", label: "Cron" }, { value: "event", label: "事件" },
];

type FormValues = {
  name?: string; projectId?: string; triggerKind?: AutomationTrigger["kind"]; time?: string; weekdays?: number[]; monthDays?: number[]; onceAt?: Date; cronExpression?: string; eventTypes?: string[];
  labels?: string[]; priorities?: IssuePriority[]; kinds?: IssueKind[]; severities?: IssueSeverity[]; viewId?: string;
};

/** What the dialog edits: the form's fields, plus the actions and field comparisons kept beside it. */
type Draft = { values: FormValues; actions: ActionDraft[]; fields: FieldConditionDraft[]; needs: Array<"project" | "status"> };

function toDraft(input: AutomationInput | AutomationView, needs: Draft["needs"] = []): Draft {
  const trigger = input.trigger;
  const actions = ("actions" in input && input.actions ? input.actions : "action" in input && input.action ? [input.action] : []) as ActionDraft[];
  return {
    values: {
      name: input.name,
      projectId: input.projectId ?? "",
      triggerKind: trigger.kind,
      time: trigger.kind === "schedule" || trigger.kind === "monthly" ? trigger.time : "09:00",
      weekdays: trigger.kind === "schedule" ? trigger.weekdays : [1, 2, 3, 4, 5],
      monthDays: trigger.kind === "monthly" ? trigger.days : [1],
      onceAt: trigger.kind === "once" ? new Date(trigger.at) : undefined,
      cronExpression: trigger.kind === "cron" ? trigger.expression : "0 9 * * 1-5",
      eventTypes: trigger.kind === "event" ? trigger.types : [],
      labels: input.conditions?.labels ?? [],
      priorities: input.conditions?.priorities ?? [],
      kinds: input.conditions?.kinds ?? [],
      severities: input.conditions?.severities ?? [],
      viewId: input.conditions?.viewId ?? "",
    },
    actions: actions.length > 0 ? actions : [{ kind: "agent", prompt: "" }],
    fields: (input.conditions?.fields ?? []).map((field) => ({ field: field.field, op: field.op, value: field.value ?? null })),
    needs,
  };
}

function toInput(values: FormValues, actions: ActionDraft[], fields: FieldConditionDraft[]): AutomationInput {
  const time = String(values.time ?? "09:00").slice(0, 5);
  const trigger: AutomationTrigger = values.triggerKind === "event" ? { kind: "event", types: values.eventTypes ?? [] }
    : values.triggerKind === "monthly" ? { kind: "monthly", time, days: values.monthDays ?? [] }
      : values.triggerKind === "once" ? { kind: "once", at: values.onceAt ? new Date(values.onceAt).toISOString() : "" }
        : values.triggerKind === "cron" ? { kind: "cron", expression: String(values.cronExpression ?? "").trim().replace(/\s+/g, " ") }
          : { kind: "schedule", time, weekdays: values.weekdays ?? [] };
  const event = trigger.kind === "event";
  return {
    name: String(values.name ?? "").trim(),
    projectId: values.projectId ? values.projectId : null,
    trigger,
    conditions: event
      ? { labels: values.labels ?? [], priorities: values.priorities ?? [], kinds: values.kinds ?? [], severities: values.severities ?? [], viewId: values.viewId || null, fields }
      : { labels: [], priorities: [], kinds: [], severities: [], viewId: null, fields: [] },
    actions: actions.map(trimAction),
    enabled: true,
  };
}

function trimAction(action: ActionDraft): ActionDraft {
  if (action.kind === "notify") return { ...action, message: action.message.trim() };
  if (action.kind === "agent") return { ...action, prompt: action.prompt.trim() };
  if (action.kind === "create_issue") return { ...action, title: action.title.trim() };
  return action;
}

/** What the person still has to choose before saving, in words; null when nothing is missing. */
function missingChoice(values: FormValues, actions: ActionDraft[], fields: FieldConditionDraft[]): string | null {
  const needsProject = actions.some((action) => action.kind === "transition" || (action.kind === "create_issue" && values.triggerKind !== "event"))
    || fields.some((field) => field.field === "statusId");
  if (needsProject && !values.projectId) return "请选择项目范围：所选的动作或条件要用到项目里的状态。";
  if (fields.some((field) => (field.op === "eq" || field.op === "neq") && !field.value)) return "请为“等于”“不等于”的字段比较选择值。";
  const index = actions.findIndex((action) => (action.kind === "transition" && !action.statusId) || (action.kind === "webhook" && !action.webhookId)
    || (action.kind === "assign_role" && !action.useDefaultRule && !action.personId));
  return index >= 0 ? `第 ${index + 1} 个动作还没有选好目标。` : null;
}

function AutomationForm({ draft, saving, error, onCancel, onSubmit }: {
  draft: Draft; saving: boolean; error: string | null; onCancel: () => void; onSubmit: (input: AutomationInput) => void;
}) {
  const { workContext } = useWorkspace();
  const projects = workContext?.projects ?? [];
  const [actions, setActions] = useState<ActionDraft[]>(draft.actions);
  const [fields, setFields] = useState<FieldConditionDraft[]>(draft.fields);
  const [projectId, setProjectId] = useState<string>(draft.values.projectId ?? "");
  const [missing, setMissing] = useState<string | null>(null);
  const references = useAutomationReferences(projectId || null);
  const projectOptions = [{ value: "", label: "不限项目（个人范围）" }, ...projects.filter((project) => !project.archived).map((project) => ({ value: project.id, label: project.name }))];
  return <Form<FormValues> autoScrollToError initValues={draft.values} onSubmit={(values) => {
    const reason = missingChoice(values, actions, fields);
    setMissing(reason);
    if (!reason) onSubmit(toInput(values, actions, fields));
  }} onSubmitFail={focusFirstInvalidField} onValueChange={(values) => setProjectId(values.projectId ?? "")}>
    {({ formState }) => {
      const event = formState.values?.triggerKind === "event";
      return <>
        {draft.needs.length > 0 ? <Banner bordered closeIcon={null} description={draft.needs.includes("status") ? "这个模板需要你选择项目范围，并在“字段比较”中选择要进入的状态。" : "这个模板需要你选择项目范围。"} fullMode={false} type="info" /> : null}
        <Form.Input field="name" label="名称" maxLength={80} rules={[{ required: true, message: "请输入名称。" }]} />
        <Form.Select field="projectId" label="项目范围" optionList={projectOptions} style={{ width: "100%" }} />
        <Form.RadioGroup field="triggerKind" label="触发方式" options={triggerKindOptions} type="button" />
        {event ? <>
          <Form.Select allowCreate field="eventTypes" filter label="事件" multiple optionList={eventOptions} rules={[{ required: true, message: "至少选择一个事件。" }]} style={{ width: "100%" }} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Form.Select allowCreate extraText="仅对工作项事件生效，留空表示不限。" field="labels" filter label="限定标签" multiple optionList={[]} style={{ width: "100%" }} />
            <Form.Select field="priorities" label="限定优先级" multiple optionList={issuePriorities.map(value => ({ value, label: issuePriorityLabels[value] }))} style={{ width: "100%" }} />
            <Form.Select field="kinds" label="限定类型" multiple optionList={issueKinds.map(value => ({ value, label: issueKindLabels[value] }))} style={{ width: "100%" }} />
            <Form.Select field="severities" label="限定严重程度" multiple optionList={issueSeverities.map(value => ({ value, label: issueSeverityLabels[value] }))} style={{ width: "100%" }} />
          </div>
          <Form.Select extraText="工作项须出现在该视图的结果中（按你当前的权限读取）。" field="viewId" filter label="匹配视图" optionList={[{ value: "", label: "不限" }, ...references.viewOptions]} style={{ width: "100%" }} />
          <Form.Slot label="字段比较">
            <FieldConditionsEditor conditions={fields} onChange={setFields} projectId={projectId || null} />
          </Form.Slot>
        </> : formState.values?.triggerKind === "once" ? <Form.DatePicker extraText="到点运行一次，之后自动关闭。" field="onceAt" label="运行时间" rules={[{ required: true, message: "请选择运行时间。" }]} style={{ width: "100%" }} type="dateTime" />
          : formState.values?.triggerKind === "cron" ? <Form.Input extraText={`5 段：分 时 日 月 周，按组织时区；两次运行至少间隔 ${AUTOMATION_CRON_MIN_INTERVAL_MINUTES} 分钟。如 0 9 * * 1-5 表示工作日 9:00。`} field="cronExpression" label="Cron 表达式" placeholder="0 9 * * 1-5" rules={[{ required: true, message: "请输入 Cron 表达式。" }]} />
            : <div className="grid gap-4 sm:grid-cols-[160px_1fr]">
              <Form.Input field="time" label="时间" placeholder="09:30" rules={[{ pattern: /^([01][0-9]|2[0-3]):[0-5][0-9]$/, message: "格式为 HH:MM。" }]} />
              {formState.values?.triggerKind === "monthly"
                ? <Form.Select extraText="月份没有该日时（如 31 日），在当月最后一天运行。" field="monthDays" label="每月几号" multiple optionList={Array.from({ length: 31 }, (_, index) => ({ value: index + 1, label: `${index + 1} 日` }))} rules={[{ required: true, message: "至少选择一天。" }]} style={{ width: "100%" }} />
                : <Form.CheckboxGroup direction="horizontal" field="weekdays" label="星期" options={[1, 2, 3, 4, 5, 6, 7].map((day) => ({ value: day, label: weekdayNames[day] }))} rules={[{ required: true, message: "至少选择一天。" }]} />}
            </div>}
        <Form.Slot label="动作">
          <ActionListEditor actions={actions} onChange={setActions} projectId={projectId || null} timed={!event} />
        </Form.Slot>
        {missing ? <Banner bordered description={missing} fullMode={false} type="warning" /> : null}
        {error ? <Banner bordered description={error} fullMode={false} type="danger" /> : null}
        <div className="flex justify-end gap-2">
          <Button onClick={onCancel} theme="borderless">取消</Button>
          <Button htmlType="submit" loading={saving} theme="solid">保存</Button>
        </div>
      </>;
    }}
  </Form>;
}

function AutomationDialog({ automation }: { automation?: AutomationView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(automation ? toDraft(automation) : null);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (input: AutomationInput) => automation
      ? api.updateAutomation(automation.id, session.csrfToken, { version: automation.version, automation: { ...input, enabled: automation.enabled } })
      : api.createAutomation(session.csrfToken, input),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ["automations"] });
      setOpen(false);
      Toast.success(`已保存自动化“${saved.name}”`);
    },
    onError: (failure) => setError(failure instanceof Error ? failure.message : "保存失败"),
  });
  const blank: AutomationInput = { name: "", trigger: { kind: "schedule", time: "09:00", weekdays: [1, 2, 3, 4, 5] }, actions: [{ kind: "agent", prompt: "" }] };
  return <>
    {automation
      ? <Button aria-label={`编辑 ${automation.name}`} icon={<IconEditStroked />} onClick={() => { setError(null); setDraft(toDraft(automation)); setOpen(true); }} size="small" theme="borderless" type="tertiary" />
      : <Button icon={<IconPlus />} onClick={() => { setError(null); setDraft(null); setOpen(true); }} theme="solid">新建自动化</Button>}
    <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={() => setOpen(false)} title={automation ? `编辑 ${automation.name}` : "新建自动化"} visible={open} width="min(720px, calc(100vw - 32px))">
      {!draft ? <div className="automation-templates">
        <p className="text-sm text-muted-foreground">从模板开始，保存前可调整：</p>
        {automationTemplates.map((template) => <button className="automation-templates__item" key={template.key} onClick={() => setDraft(toDraft(template.automation as AutomationInput, template.needs ?? []))} type="button">
          <strong>{template.title}</strong><span>{template.description}</span>
        </button>)}
        <Button onClick={() => setDraft(toDraft(blank))} theme="borderless">从空白开始</Button>
      </div> : <AutomationForm draft={draft} error={error} key={JSON.stringify(draft)} onCancel={() => setOpen(false)} onSubmit={(input) => { setError(null); save.mutate(input); }} saving={save.isPending} />}
    </Modal>
  </>;
}

function AutomationCard({ automation }: { automation: AutomationView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["automations"] });
  const onError = (failure: unknown) => Toast.error(failure instanceof Error ? failure.message : "操作失败");
  const toggle = useMutation({
    mutationFn: () => api.updateAutomation(automation.id, session.csrfToken, {
      version: automation.version,
      automation: { name: automation.name, projectId: automation.projectId, trigger: automation.trigger, conditions: automation.conditions, actions: automation.actions, enabled: !automation.enabled },
    }),
    onSuccess: refresh, onError,
  });
  const run = useMutation({ mutationFn: () => api.runAutomation(automation.id, session.csrfToken), onSuccess: () => { void refresh(); Toast.success("已开始运行"); }, onError });
  const remove = useMutation({ mutationFn: () => api.removeAutomation(automation.id, session.csrfToken), onSuccess: refresh, onError });
  const usage = usageText(automation);
  const { names } = useAutomationReferences(automation.projectId);
  return <article className="automation-card">
    <header className="automation-card__header">
      <div>
        <strong>{automation.name}</strong>
        <div className="automation-card__meta">
          <Tag size="small">{triggerText(automation.trigger)}</Tag>
          {automation.projectName ? <Tag color="blue" size="small" type="ghost">{automation.projectName}</Tag> : null}
          {automation.nextRunAt && automation.enabled ? <span>下次 {formatDateTime(automation.nextRunAt)}</span> : null}
          {!automation.enabled && automation.trigger.kind === "once" && automation.lastRunAt ? <span>已运行</span> : null}
          <span style={usage.reached ? { color: "var(--semi-color-warning)" } : undefined}>{usage.text}</span>
        </div>
      </div>
      <div className="automation-card__actions">
        {automationRunsWithoutIssue(automation.actions) ? <Button aria-label="立即运行" disabled={automation.locked || usage.reached} icon={<IconPlay />} loading={run.isPending} onClick={() => run.mutate()} size="small" theme="borderless" /> : null}
        <AutomationDialog automation={automation} />
        <Popconfirm content="删除后不再运行，运行记录一并删除。" onConfirm={() => remove.mutate()} title="删除该自动化？">
          <Button aria-label="删除" icon={<IconDelete />} size="small" theme="borderless" type="danger" />
        </Popconfirm>
        <Switch checked={automation.enabled} disabled={automation.locked && !automation.enabled} loading={toggle.isPending} onChange={() => toggle.mutate()} size="small" />
      </div>
    </header>
    <p className="automation-card__action">{actionsText(automation.actions, names)}</p>
    {automation.pausedReason ? <Banner bordered closeIcon={null} description={automation.pausedReason} fullMode={false} type="warning" /> : null}
    {automation.runs.length > 0 ? <ul className="automation-card__runs">
      {automation.runs.slice(0, 5).map((runRow) => <li key={runRow.id}>
        <Tag color={runStatus[runRow.status].color} size="small">{runStatus[runRow.status].label}</Tag>
        <span>{formatDateTime(runRow.startedAt)}</span>
        <span className="automation-card__detail">{runRow.detail}</span>
      </li>)}
    </ul> : <p className="automation-card__empty">还没有运行。</p>}
    {automation.runs.length > 0 ? <div><AutomationRunsDialog automationId={automation.id} name={automation.name} /></div> : null}
    {automation.sessionId ? <Link className="automation-card__session" to={`/agent?session=${automation.sessionId}`}>查看 Agent 对话</Link> : null}
  </article>;
}

export function AutomationsPage() {
  const { session } = useWorkspace();
  const automations = useQuery({ queryKey: ["automations"], queryFn: api.automations, refetchInterval: 30_000 });
  const canCreate = session.capabilities.includes("automation.create");
  const items = useMemo(() => automations.data ?? [], [automations.data]);
  return <div className="page-layout page-layout--narrow automations-page">
    <PageHeader actions={canCreate ? <AutomationDialog /> : undefined} description="定时或在事件发生时，以你的身份按顺序执行动作：改字段、加标签、指定角色人员、流转、新建工作项、调用 Webhook、通知或交给 Agent；所有操作遵守你的权限、门禁与 Agent 策略。" title="自动化" />
    {!canCreate ? <Banner bordered closeIcon={null} description="你的角色尚未开通“创建自动化”能力，可联系组织管理员在「访问授权 → 角色与能力」中开通。" fullMode={false} title="暂不能创建自动化" type="info" /> : null}
    {automations.isPending ? <LoadingPanel rows={3} /> : automations.isError ? <ErrorPanel error={automations.error} onRetry={() => automations.refetch()} title="无法加载自动化" />
      : items.length === 0 ? <EmptyPanel description={canCreate ? "例如每周一让 Agent 梳理本周计划，或工作项被阻塞时通知项目负责人。" : "开通能力后即可创建。"} title="还没有自动化" />
        : <div className="automations-page__list">{items.map((automation) => <AutomationCard automation={automation} key={automation.id} />)}</div>}
  </div>;
}
