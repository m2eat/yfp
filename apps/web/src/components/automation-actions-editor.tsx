import { useQuery } from "@tanstack/react-query";
import { IconArrowDown, IconArrowUp, IconDelete, IconPlus } from "@douyinfe/semi-icons";
import { Button, Input, InputNumber, Radio, RadioGroup, Select, Switch, TextArea } from "@douyinfe/semi-ui";
import {
  AUTOMATION_BUDGET_MAX_USD, AUTOMATION_MAX_ACTIONS, appointedIssueRoles, automationActionKindLabels, automationConditionFieldLabels, automationConditionFields,
  automationConditionOperatorLabels, automationConditionOperators, automationRecipientRoleLabels, automationSetFieldLabels, automationTimedActionKinds,
  issueKindLabels, issueKinds, issuePriorities, issuePriorityLabels, issueRoleLabels, issueSeverities, issueSeverityLabels, issueStageLabels,
  type AutomationActionInput, type AutomationAction, type AutomationConditionField, type IssueStatus,
} from "@yfp/contracts";

import { api } from "@/lib/api";
import { viewApi, workApi } from "@/lib/work-api";
import { useProjectWorkflow } from "@/lib/work-workflow";

export type ActionDraft = AutomationActionInput;
export type FieldConditionDraft = { field: AutomationConditionField; op: (typeof automationConditionOperators)[number]; value: string | null };

type Option = { value: string; label: string };

/** Names and choices the editor needs from the rule's project: statuses, people, modules, milestones, views and webhooks. */
export function useAutomationReferences(projectId: string | null) {
  const workflow = useProjectWorkflow(projectId);
  const people = useQuery({ queryKey: ["projectPeople", projectId], queryFn: () => api.people(projectId!), enabled: Boolean(projectId), staleTime: 60_000 });
  const modules = useQuery({ queryKey: ["projectModules", projectId], queryFn: () => workApi.modules(projectId!), enabled: Boolean(projectId), staleTime: 60_000 });
  const milestones = useQuery({ queryKey: ["projectMilestones", projectId], queryFn: () => workApi.milestones(projectId!), enabled: Boolean(projectId), staleTime: 60_000 });
  const views = useQuery({ queryKey: ["automationViews", projectId], queryFn: () => viewApi.list(projectId ?? undefined), staleTime: 60_000 });
  const webhooks = useQuery({ queryKey: ["automationWebhookOptions"], queryFn: api.automationWebhookOptions, staleTime: 60_000 });
  const statuses = (workflow.data?.statuses ?? []).filter((status) => !status.archived);
  const names = new Map<string, string>([
    ...statuses.map((status) => [status.id, status.name] as const),
    ...(people.data ?? []).map((person) => [person.id, person.name] as const),
    ...(modules.data ?? []).map((module) => [module.id, module.name] as const),
    ...(milestones.data ?? []).map((milestone) => [milestone.id, milestone.name] as const),
    ...(webhooks.data ?? []).map((hook) => [hook.id, hook.name] as const),
    ...(views.data ?? []).map((view) => [view.id, view.name] as const),
  ]);
  return {
    names,
    statusOptions: statuses.map((status) => ({ value: status.id, label: `${status.name}（${issueStageLabels[status.stage]}）`, stage: status.stage })),
    peopleOptions: (people.data ?? []).filter((person) => person.active !== false).map((person) => ({ value: person.id, label: person.name })),
    moduleOptions: (modules.data ?? []).filter((module) => !module.archived).map((module) => ({ value: module.id, label: module.name })),
    milestoneOptions: (milestones.data ?? []).filter((milestone) => milestone.status === "open").map((milestone) => ({ value: milestone.id, label: milestone.name })),
    viewOptions: (views.data ?? []).map((view) => ({ value: view.id, label: view.preset ? `${view.name}（预置）` : view.name })),
    webhookOptions: (webhooks.data ?? []).map((hook) => ({ value: hook.id, label: hook.name })),
  };
}

type References = ReturnType<typeof useAutomationReferences>;

/** A new action of the kind with its fields at their starting values. */
export function blankAction(kind: AutomationAction["kind"]): ActionDraft {
  switch (kind) {
    case "notify": return { kind, roles: ["handler"], message: "", digest: false };
    case "agent": return { kind, prompt: "", budgetUsd: null };
    case "set_field": return { kind, field: "priority", value: "high" };
    case "labels": return { kind, add: [], remove: [] };
    case "assign_role": return { kind, role: "reviewer", personId: null, useDefaultRule: true };
    case "transition": return { kind, statusId: "" };
    case "create_issue": return { kind, title: "", issueKind: "task", priority: "medium", asChild: false, labels: [] };
    case "webhook": return { kind, webhookId: "" };
  }
}

const actionKinds = Object.keys(automationActionKindLabels) as Array<AutomationAction["kind"]>;
/** Stages work cannot be moved into by a rule: planning is decided by assignment, terminating needs a person's reason. */
const unreachableStages: IssueStatus[] = ["triage", "planned", "cancelled"];

function ActionFields({ action, onChange, references, timed, projectId }: {
  action: ActionDraft; onChange: (next: ActionDraft) => void; references: References; timed: boolean; projectId: string | null;
}) {
  const needsProject = <p className="automation-action__hint">先选择项目范围，才能选择{action.kind === "transition" ? "目标状态" : "项目里的值"}。</p>;
  switch (action.kind) {
    case "notify":
      return <>
        <Select aria-label="通知谁" multiple onChange={(value) => onChange({ ...action, roles: value as typeof action.roles })} optionList={Object.entries(automationRecipientRoleLabels).map(([value, label]) => ({ value, label }))} placeholder="通知谁" style={{ width: "100%" }} value={action.roles} />
        <Input aria-label="通知内容" maxLength={500} onChange={(message) => onChange({ ...action, message })} placeholder="通知内容" value={action.message} />
        <label className="automation-action__switch">
          <Switch checked={Boolean(action.digest)} onChange={(digest) => onChange({ ...action, digest })} size="small" />
          汇总到晨间摘要
        </label>
        <p className="automation-action__hint">{action.digest
          ? "不单独发送，合并进收件人的下一份晨间摘要，一人一天一条。晨间摘要经飞书发送，未绑定飞书的人收不到。"
          : "立即发送站内通知，并按收件人的设置经飞书发送。"}</p>
      </>;
    case "agent":
      return <>
        <TextArea aria-label="Agent 指令" maxLength={4000} onChange={(prompt) => onChange({ ...action, prompt })} placeholder="以你的身份、按你的 Agent 策略运行；需要确认的操作仍会等你确认。" rows={3} value={action.prompt} />
        <InputNumber aria-label="费用上限" max={AUTOMATION_BUDGET_MAX_USD} min={0.01} onChange={(value) => onChange({ ...action, budgetUsd: typeof value === "number" && value > 0 ? value : null })} placeholder="近 30 天费用上限（美元，可选）" precision={2} step={1} style={{ width: 260 }} value={action.budgetUsd ?? undefined} />
      </>;
    case "set_field": {
      const field = action.field;
      const valueOptions: Option[] = field === "priority" ? issuePriorities.map((value) => ({ value, label: issuePriorityLabels[value] }))
        : field === "kind" ? issueKinds.map((value) => ({ value, label: issueKindLabels[value] }))
          : field === "severity" ? issueSeverities.map((value) => ({ value, label: issueSeverityLabels[value] }))
            : [{ value: "", label: "清空" }, ...(field === "moduleId" ? references.moduleOptions : references.milestoneOptions)];
      const firstValue = (next: typeof field): ActionDraft => next === "priority" ? { kind: "set_field", field: next, value: "high" }
        : next === "kind" ? { kind: "set_field", field: next, value: "bug" }
          : next === "severity" ? { kind: "set_field", field: next, value: "major" }
            : { kind: "set_field", field: next, value: null };
      return <div className="automation-action__row">
        <Select aria-label="字段" onChange={(value) => onChange(firstValue(value as typeof field))} optionList={Object.entries(automationSetFieldLabels).map(([value, label]) => ({ value, label }))} style={{ width: 140 }} value={field} />
        {(field === "moduleId" || field === "milestoneId") && !projectId ? needsProject
          : <Select aria-label="改为" filter onChange={(value) => onChange({ ...action, value: (value === "" ? null : value) as never })} optionList={valueOptions} placeholder="改为" style={{ minWidth: 160, flex: 1 }} value={action.value ?? ""} />}
      </div>;
    }
    case "labels":
      return <div className="automation-action__row">
        <Select allowCreate aria-label="加上标签" filter multiple onChange={(value) => onChange({ ...action, add: value as string[] })} optionList={(action.add ?? []).map((label) => ({ value: label, label }))} placeholder="加上标签（输入后回车）" style={{ flex: 1, minWidth: 180 }} value={action.add ?? []} />
        <Select allowCreate aria-label="去掉标签" filter multiple onChange={(value) => onChange({ ...action, remove: value as string[] })} optionList={(action.remove ?? []).map((label) => ({ value: label, label }))} placeholder="去掉标签（输入后回车）" style={{ flex: 1, minWidth: 180 }} value={action.remove ?? []} />
      </div>;
    case "assign_role":
      return <>
        <div className="automation-action__row">
          <Select aria-label="角色" onChange={(value) => onChange({ ...action, role: value as typeof action.role })} optionList={appointedIssueRoles.map((role) => ({ value: role, label: issueRoleLabels[role] }))} style={{ width: 120 }} value={action.role} />
          <RadioGroup onChange={(event) => onChange({ ...action, useDefaultRule: event.target.value === "rule", personId: event.target.value === "rule" ? null : action.personId ?? null })} type="button" value={action.useDefaultRule ? "rule" : "person"}>
            <Radio value="rule">按默认处理人规则</Radio>
            <Radio value="person">指定一个人</Radio>
          </RadioGroup>
        </div>
        {action.useDefaultRule ? <p className="automation-action__hint">按项目“流程”里该角色的默认处理人规则（模块、类型、标签）选人；规则选不出人时，这一步失败并记录原因。</p>
          : projectId ? <Select aria-label="指定的人" filter onChange={(value) => onChange({ ...action, personId: String(value) })} optionList={references.peopleOptions} placeholder="选择项目成员" style={{ width: "100%" }} value={action.personId ?? undefined} />
            : needsProject}
      </>;
    case "transition":
      return projectId ? <>
        <Select aria-label="目标状态" filter onChange={(value) => onChange({ ...action, statusId: String(value) })} optionList={references.statusOptions.filter((status) => !unreachableStages.includes(status.stage))} placeholder="选择目标状态" style={{ width: "100%" }} value={action.statusId || undefined} />
        <Input aria-label="流转附言" maxLength={500} onChange={(note) => onChange({ ...action, note: note || undefined })} placeholder="附言（可选，默认写明由哪条自动化流转）" value={action.note ?? ""} />
        <p className="automation-action__hint">与人工流转一样检查门禁；不满足时这一步失败，运行记录写明全部原因，后面的动作不再执行。</p>
      </> : needsProject;
    case "create_issue":
      return <>
        <Input aria-label="标题" maxLength={200} onChange={(title) => onChange({ ...action, title })} placeholder="标题，可用 {{key}} {{title}} 引用触发工作项的编号和标题" value={action.title} />
        <div className="automation-action__row">
          <Select aria-label="类型" onChange={(value) => onChange({ ...action, issueKind: value as typeof action.issueKind })} optionList={issueKinds.map((value) => ({ value, label: issueKindLabels[value] }))} style={{ width: 110 }} value={action.issueKind ?? "task"} />
          <Select aria-label="优先级" onChange={(value) => onChange({ ...action, priority: value as typeof action.priority })} optionList={issuePriorities.map((value) => ({ value, label: issuePriorityLabels[value] }))} style={{ width: 110 }} value={action.priority ?? "medium"} />
          <label className="automation-action__switch">
            <Switch checked={Boolean(action.asChild)} disabled={timed} onChange={(asChild) => onChange({ ...action, asChild })} size="small" />
            作为触发工作项的子项
          </label>
        </div>
        <Select allowCreate aria-label="标签" filter multiple onChange={(value) => onChange({ ...action, labels: value as string[] })} optionList={(action.labels ?? []).map((label) => ({ value: label, label }))} placeholder="标签（可选）" style={{ width: "100%" }} value={action.labels ?? []} />
      </>;
    case "webhook":
      return references.webhookOptions.length === 0
        ? <p className="automation-action__hint">组织还没有启用的出站 Webhook，需由组织管理员在「集成」中添加。</p>
        : <Select aria-label="出站 Webhook" onChange={(value) => onChange({ ...action, webhookId: String(value) })} optionList={references.webhookOptions} placeholder="选择出站 Webhook" style={{ width: "100%" }} value={action.webhookId || undefined} />;
  }
}

/** The rule's actions in order: add, remove, move up or down, and each kind's own fields. */
export function ActionListEditor({ actions, onChange, projectId, timed }: {
  actions: ActionDraft[]; onChange: (next: ActionDraft[]) => void; projectId: string | null; timed: boolean;
}) {
  const references = useAutomationReferences(projectId);
  const allowed = (kind: AutomationAction["kind"]) => !timed || (kind !== "notify" && (automationTimedActionKinds as readonly string[]).includes(kind));
  const update = (index: number, next: ActionDraft) => onChange(actions.map((action, at) => at === index ? next : action));
  const move = (index: number, by: number) => {
    const next = [...actions];
    const [moved] = next.splice(index, 1);
    next.splice(index + by, 0, moved!);
    onChange(next);
  };
  return <div className="automation-actions">
    {actions.map((action, index) => <div className="automation-action" key={index}>
      <div className="automation-action__head">
        <span className="automation-action__index">{index + 1}</span>
        <Select aria-label="动作" onChange={(value) => update(index, blankAction(value as AutomationAction["kind"]))} optionList={actionKinds.map((kind) => ({ value: kind, label: automationActionKindLabels[kind], disabled: !allowed(kind) }))} size="small" style={{ width: 160 }} value={action.kind} />
        <span className="automation-action__tools">
          <Button aria-label="上移" disabled={index === 0} icon={<IconArrowUp />} onClick={() => move(index, -1)} size="small" theme="borderless" type="tertiary" />
          <Button aria-label="下移" disabled={index === actions.length - 1} icon={<IconArrowDown />} onClick={() => move(index, 1)} size="small" theme="borderless" type="tertiary" />
          <Button aria-label="删除动作" disabled={actions.length === 1} icon={<IconDelete />} onClick={() => onChange(actions.filter((_, at) => at !== index))} size="small" theme="borderless" type="danger" />
        </span>
      </div>
      {!allowed(action.kind) ? <p className="automation-action__warning">定时触发没有可操作的工作项，不能使用这个动作。</p> : null}
      <ActionFields action={action} onChange={(next) => update(index, next)} projectId={projectId} references={references} timed={timed} />
    </div>)}
    <div className="automation-actions__footer">
      <Button disabled={actions.length >= AUTOMATION_MAX_ACTIONS} icon={<IconPlus />} onClick={() => onChange([...actions, blankAction(timed ? "create_issue" : "labels")])} size="small" theme="borderless">添加动作</Button>
      <span className="automation-action__hint">按顺序执行，某一步失败后，后面的动作不再执行。最多 {AUTOMATION_MAX_ACTIONS} 个；“让 Agent 执行”只能有一个，且放在最后。</span>
    </div>
  </div>;
}

/** Field comparisons on the work item; all must hold. */
export function FieldConditionsEditor({ conditions, onChange, projectId }: {
  conditions: FieldConditionDraft[]; onChange: (next: FieldConditionDraft[]) => void; projectId: string | null;
}) {
  const references = useAutomationReferences(projectId);
  const valueOptions = (field: AutomationConditionField): Option[] | null => {
    if (field === "priority") return issuePriorities.map((value) => ({ value, label: issuePriorityLabels[value] }));
    if (field === "kind") return issueKinds.map((value) => ({ value, label: issueKindLabels[value] }));
    if (field === "stage") return (Object.keys(issueStageLabels) as IssueStatus[]).map((value) => ({ value, label: issueStageLabels[value] }));
    if (field === "statusId") return references.statusOptions;
    if (field === "moduleId") return references.moduleOptions;
    if (field === "milestoneId") return references.milestoneOptions;
    return references.peopleOptions;
  };
  const update = (index: number, next: FieldConditionDraft) => onChange(conditions.map((condition, at) => at === index ? next : condition));
  return <div className="automation-actions">
    {conditions.map((condition, index) => {
      const options = valueOptions(condition.field);
      const needsValue = condition.op === "eq" || condition.op === "neq";
      const fixed = condition.field === "priority" || condition.field === "kind" || condition.field === "stage";
      return <div className="automation-action__row" key={index}>
        <Select aria-label="字段" onChange={(value) => update(index, { field: value as AutomationConditionField, op: "eq", value: null })} optionList={automationConditionFields.map((field) => ({ value: field, label: automationConditionFieldLabels[field] }))} size="small" style={{ width: 120 }} value={condition.field} />
        <Select aria-label="比较" onChange={(value) => update(index, { ...condition, op: value as FieldConditionDraft["op"], value: value === "eq" || value === "neq" ? condition.value : null })} optionList={automationConditionOperators.filter((op) => !fixed || op === "eq" || op === "neq").map((op) => ({ value: op, label: automationConditionOperatorLabels[op] }))} size="small" style={{ width: 100 }} value={condition.op} />
        {needsValue ? !projectId && !fixed ? <span className="automation-action__hint">先选择项目范围</span>
          : <Select aria-label="值" filter onChange={(value) => update(index, { ...condition, value: String(value) })} optionList={options ?? []} placeholder="选择" size="small" style={{ flex: 1, minWidth: 140 }} value={condition.value ?? undefined} /> : null}
        <Button aria-label="删除条件" icon={<IconDelete />} onClick={() => onChange(conditions.filter((_, at) => at !== index))} size="small" theme="borderless" type="danger" />
      </div>;
    })}
    <div><Button disabled={conditions.length >= 10} icon={<IconPlus />} onClick={() => onChange([...conditions, { field: "priority", op: "eq", value: null }])} size="small" theme="borderless">添加字段比较</Button></div>
  </div>;
}
