import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconDelete, IconEditStroked, IconPlay, IconPlus } from "@douyinfe/semi-icons";
import { Banner, Button, Form, Modal, Popconfirm, Switch, Tag, Toast } from "@douyinfe/semi-ui";
import {
  AUTOMATION_BUDGET_MAX_USD, AUTOMATION_CRON_MIN_INTERVAL_MINUTES, automationTemplates, issueKindLabels, issueKinds, issuePriorities, issuePriorityLabels, issueSeverities, issueSeverityLabels, type IssueKind, type IssueSeverity, type IssuePriority, type AutomationAction, type AutomationInput, type AutomationTrigger, type AutomationView,
} from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { EmptyPanel, ErrorPanel, LoadingPanel, PageHeader } from "@/components/states";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import { AutomationRunsDialog } from "@/components/automation-runs-dialog";
import { actionText, eventOptions, roleLabels, runStatus, triggerText, usageText, weekdayNames } from "@/lib/automation-format";
import "@/pages/automations-page.css";

const triggerKindOptions: Array<{ value: AutomationTrigger["kind"]; label: string }> = [
  { value: "schedule", label: "每周" }, { value: "monthly", label: "每月" }, { value: "once", label: "单次" }, { value: "cron", label: "Cron" }, { value: "event", label: "事件" },
];

type FormValues = {
  name?: string; projectId?: string; triggerKind?: AutomationTrigger["kind"]; time?: string; weekdays?: number[]; monthDays?: number[]; onceAt?: Date; cronExpression?: string; eventTypes?: string[];
  labels?: string[]; priorities?: IssuePriority[]; kinds?: IssueKind[]; severities?: IssueSeverity[]; actionKind?: "agent" | "notify"; prompt?: string; budgetUsd?: number | null; roles?: string[]; message?: string;
};

function toValues(input: AutomationInput | AutomationView): FormValues {
  const trigger = input.trigger;
  const action = input.action;
  return {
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
    actionKind: action.kind,
    prompt: action.kind === "agent" ? action.prompt : "",
    budgetUsd: action.kind === "agent" ? action.budgetUsd ?? null : null,
    roles: action.kind === "notify" ? action.roles : [],
    message: action.kind === "notify" ? action.message : "",
  };
}

function toInput(values: FormValues): AutomationInput {
  const time = String(values.time ?? "09:00").slice(0, 5);
  const trigger: AutomationTrigger = values.triggerKind === "event" ? { kind: "event", types: values.eventTypes ?? [] }
    : values.triggerKind === "monthly" ? { kind: "monthly", time, days: values.monthDays ?? [] }
      : values.triggerKind === "once" ? { kind: "once", at: values.onceAt ? new Date(values.onceAt).toISOString() : "" }
        : values.triggerKind === "cron" ? { kind: "cron", expression: String(values.cronExpression ?? "").trim().replace(/\s+/g, " ") }
          : { kind: "schedule", time, weekdays: values.weekdays ?? [] };
  const action: AutomationAction = values.actionKind === "notify"
    ? { kind: "notify", roles: (values.roles ?? []) as Extract<AutomationAction, { kind: "notify" }>["roles"], message: String(values.message ?? "").trim() }
    : { kind: "agent", prompt: String(values.prompt ?? "").trim(), budgetUsd: typeof values.budgetUsd === "number" && values.budgetUsd > 0 ? values.budgetUsd : null };
  return {
    name: String(values.name ?? "").trim(),
    projectId: values.projectId ? values.projectId : null,
    trigger,
    conditions: { labels: values.labels ?? [], priorities: values.priorities ?? [], kinds: values.kinds ?? [], severities: values.severities ?? [] },
    action,
    enabled: true,
  };
}

function AutomationDialog({ automation }: { automation?: AutomationView }) {
  const { session, workContext } = useWorkspace();
  const projects = workContext?.projects ?? [];
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [initial, setInitial] = useState<FormValues | null>(automation ? toValues(automation) : null);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (values: FormValues) => automation
      ? api.updateAutomation(automation.id, session.csrfToken, { version: automation.version, automation: { ...toInput(values), enabled: automation.enabled } })
      : api.createAutomation(session.csrfToken, toInput(values)),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ["automations"] });
      setOpen(false);
      Toast.success(`已保存自动化“${saved.name}”`);
    },
    onError: (failure) => setError(failure instanceof Error ? failure.message : "保存失败"),
  });
  const projectOptions = [{ value: "", label: "不限项目（个人范围）" }, ...projects.filter((project) => !project.archived).map((project) => ({ value: project.id, label: project.name }))];
  return <>
    {automation
      ? <Button aria-label={`编辑 ${automation.name}`} icon={<IconEditStroked />} onClick={() => { setError(null); setInitial(toValues(automation)); setOpen(true); }} size="small" theme="borderless" type="tertiary" />
      : <Button icon={<IconPlus />} onClick={() => { setError(null); setInitial(null); setOpen(true); }} theme="solid">新建自动化</Button>}
    <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={() => setOpen(false)} title={automation ? `编辑 ${automation.name}` : "新建自动化"} visible={open} width="min(680px, calc(100vw - 32px))">
      {!initial ? <div className="automation-templates">
        <p className="text-sm text-muted-foreground">从模板开始，保存前可调整：</p>
        {automationTemplates.map((template) => <button className="automation-templates__item" key={template.key} onClick={() => setInitial(toValues(template.automation as AutomationInput))} type="button">
          <strong>{template.title}</strong><span>{template.description}</span>
        </button>)}
        <Button onClick={() => setInitial(toValues({ name: "", trigger: { kind: "schedule", time: "09:00", weekdays: [1, 2, 3, 4, 5] }, action: { kind: "agent", prompt: "" } }))} theme="borderless">从空白开始</Button>
      </div> : <Form<FormValues> autoScrollToError initValues={initial} key={JSON.stringify(initial)} onSubmit={(values) => { setError(null); save.mutate(values); }} onSubmitFail={focusFirstInvalidField}>
        {({ formState }) => <>
          <Form.Input field="name" label="名称" maxLength={80} rules={[{ required: true, message: "请输入名称。" }]} />
          <Form.Select field="projectId" label="项目范围" optionList={projectOptions} style={{ width: "100%" }} />
          <Form.RadioGroup field="triggerKind" label="触发方式" options={triggerKindOptions} type="button" />
          {formState.values?.triggerKind === "event" ? <>
            <Form.Select allowCreate field="eventTypes" filter label="事件" multiple optionList={eventOptions} rules={[{ required: true, message: "至少选择一个事件。" }]} style={{ width: "100%" }} />
            <div className="grid gap-4 sm:grid-cols-2">
              <Form.Select allowCreate extraText="仅对工作项事件生效，留空表示不限。" field="labels" filter label="限定标签" multiple optionList={[]} style={{ width: "100%" }} />
              <Form.Select field="priorities" label="限定优先级" multiple optionList={issuePriorities.map(value => ({ value, label: issuePriorityLabels[value] }))} style={{ width: "100%" }} />
              <Form.Select field="kinds" label="限定类型" multiple optionList={issueKinds.map(value => ({ value, label: issueKindLabels[value] }))} style={{ width: "100%" }} />
              <Form.Select field="severities" label="限定严重程度" multiple optionList={issueSeverities.map(value => ({ value, label: issueSeverityLabels[value] }))} style={{ width: "100%" }} />
            </div>
          </> : formState.values?.triggerKind === "once" ? <Form.DatePicker extraText="到点运行一次，之后自动关闭。" field="onceAt" label="运行时间" rules={[{ required: true, message: "请选择运行时间。" }]} style={{ width: "100%" }} type="dateTime" />
            : formState.values?.triggerKind === "cron" ? <Form.Input extraText={`5 段：分 时 日 月 周，按组织时区；两次运行至少间隔 ${AUTOMATION_CRON_MIN_INTERVAL_MINUTES} 分钟。如 0 9 * * 1-5 表示工作日 9:00。`} field="cronExpression" label="Cron 表达式" placeholder="0 9 * * 1-5" rules={[{ required: true, message: "请输入 Cron 表达式。" }]} />
              : <div className="grid gap-4 sm:grid-cols-[160px_1fr]">
                <Form.Input field="time" label="时间" placeholder="09:30" rules={[{ pattern: /^([01][0-9]|2[0-3]):[0-5][0-9]$/, message: "格式为 HH:MM。" }]} />
                {formState.values?.triggerKind === "monthly"
                  ? <Form.Select extraText="月份没有该日时（如 31 日），在当月最后一天运行。" field="monthDays" label="每月几号" multiple optionList={Array.from({ length: 31 }, (_, index) => ({ value: index + 1, label: `${index + 1} 日` }))} rules={[{ required: true, message: "至少选择一天。" }]} style={{ width: "100%" }} />
                  : <Form.CheckboxGroup direction="horizontal" field="weekdays" label="星期" options={[1, 2, 3, 4, 5, 6, 7].map((day) => ({ value: day, label: weekdayNames[day] }))} rules={[{ required: true, message: "至少选择一天。" }]} />}
              </div>}
          <Form.RadioGroup field="actionKind" label="动作" options={[{ value: "agent", label: "让 Agent 执行" }, { value: "notify", label: "按角色通知", disabled: formState.values?.triggerKind !== "event" }]} type="button" />
          {formState.values?.actionKind === "notify" ? <>
            <Form.Select field="roles" label="通知谁" multiple optionList={Object.entries(roleLabels).map(([value, label]) => ({ value, label }))} rules={[{ required: true, message: "至少选择一个角色。" }]} style={{ width: "100%" }} />
            <Form.Input field="message" label="通知内容" maxLength={500} rules={[{ required: true, message: "请输入通知内容。" }]} />
          </> : <>
            <Form.TextArea extraText="以你的身份、按你的 Agent 策略运行；需要确认的操作仍会等你确认。结果保存在该自动化的 Agent 对话中。" field="prompt" label="Agent 指令" maxLength={4000} rows={4} rules={[{ required: true, message: "请输入指令。" }]} />
            <Form.InputNumber extraText="近 30 天的 Agent 费用达到上限后跳过运行，较早的运行移出 30 天后自动恢复。留空则只受你的 Agent 策略限制。" field="budgetUsd" label="费用上限（美元，可选）" max={AUTOMATION_BUDGET_MAX_USD} min={0.01} placeholder="不限" precision={2} step={1} style={{ width: 200 }} />
          </>}
          {error ? <Banner bordered description={error} fullMode={false} type="danger" /> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)} theme="borderless">取消</Button>
            <Button htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
          </div>
        </>}
      </Form>}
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
      automation: { name: automation.name, projectId: automation.projectId, trigger: automation.trigger, conditions: automation.conditions, action: automation.action, enabled: !automation.enabled },
    }),
    onSuccess: refresh, onError,
  });
  const run = useMutation({ mutationFn: () => api.runAutomation(automation.id, session.csrfToken), onSuccess: () => { void refresh(); Toast.success("已开始运行"); }, onError });
  const remove = useMutation({ mutationFn: () => api.removeAutomation(automation.id, session.csrfToken), onSuccess: refresh, onError });
  const usage = usageText(automation);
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
        {automation.action.kind === "agent" ? <Button aria-label="立即运行" disabled={automation.locked || usage.reached} icon={<IconPlay />} loading={run.isPending} onClick={() => run.mutate()} size="small" theme="borderless" /> : null}
        <AutomationDialog automation={automation} />
        <Popconfirm content="删除后不再运行，运行记录一并删除。" onConfirm={() => remove.mutate()} title="删除该自动化？">
          <Button aria-label="删除" icon={<IconDelete />} size="small" theme="borderless" type="danger" />
        </Popconfirm>
        <Switch checked={automation.enabled} disabled={automation.locked && !automation.enabled} loading={toggle.isPending} onChange={() => toggle.mutate()} size="small" />
      </div>
    </header>
    <p className="automation-card__action">{actionText(automation.action)}</p>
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
    <PageHeader actions={canCreate ? <AutomationDialog /> : undefined} description="定时或在事件发生时，以你的身份运行 Agent 任务或按角色发送通知；所有操作遵守你的权限与 Agent 策略。" title="自动化" />
    {!canCreate ? <Banner bordered closeIcon={null} description="你的角色尚未开通“创建自动化”能力，可联系组织管理员在「访问授权 → 角色与能力」中开通。" fullMode={false} title="暂不能创建自动化" type="info" /> : null}
    {automations.isPending ? <LoadingPanel rows={3} /> : automations.isError ? <ErrorPanel error={automations.error} onRetry={() => automations.refetch()} title="无法加载自动化" />
      : items.length === 0 ? <EmptyPanel description={canCreate ? "例如每周一让 Agent 梳理本周计划，或工作项被阻塞时通知项目负责人。" : "开通能力后即可创建。"} title="还没有自动化" />
        : <div className="automations-page__list">{items.map((automation) => <AutomationCard automation={automation} key={automation.id} />)}</div>}
  </div>;
}
