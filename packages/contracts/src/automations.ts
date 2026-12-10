import { z } from 'zod';
import { issuePriorityLabels, issuePrioritySchema } from './priorities.js';
import { issueKindLabels, issueKindSchema, issueSeverityLabels, issueSeveritySchema } from './issue-kinds.js';
import { appointedIssueRoles, issueRoleLabels } from './issue-roles.js';

export const automationRecipientRoleSchema = z.enum([
  'assignee', 'reviewer', 'tester', 'acceptor', 'releaser', 'creator', 'project_lead', 'project_managers', 'module_owner', 'assignee_manager', 'actor_manager',
]);
const hhmm = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, '时间格式为 HH:MM');

/** Shortest gap a cron automation may run at, so a rule cannot run the Agent every minute. */
export const AUTOMATION_CRON_MIN_INTERVAL_MINUTES = 60;
/** Highest 30-day cost cap one Agent automation may be given, in US dollars. */
export const AUTOMATION_BUDGET_MAX_USD = 1000;

/**
 * When an automation runs, in the organization's time zone: weekly at a local time on chosen weekdays (1 = Monday);
 * monthly on chosen days (a day past the month's end means its last day); once at a moment; by a five-field cron
 * expression no more often than hourly; or when matching events happen.
 */
export const automationTriggerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('schedule'), time: hhmm, weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7) }).strict(),
  z.object({ kind: z.literal('monthly'), time: hhmm, days: z.array(z.number().int().min(1).max(31)).min(1).max(31) }).strict(),
  z.object({ kind: z.literal('once'), at: z.iso.datetime({ offset: true }) }).strict(),
  z.object({ kind: z.literal('cron'), expression: z.string().trim().min(9).max(100).regex(/^\S+( \S+){4}$/, 'Cron 表达式为 5 段：分 时 日 月 周') }).strict(),
  z.object({ kind: z.literal('event'), types: z.array(z.string().trim().regex(/^[a-z][a-z0-9_.]*\*?$/)).min(1).max(10) }).strict(),
]);

/** Events offered when choosing a trigger, in the form and to the Agent; other event types are accepted too. */
export const automationEventOptions = [
  { value: 'work.issue_blocked', label: '工作项被阻塞' },
  { value: 'work.issue_review_pending', label: '工作项提交审核' },
  { value: 'work.issue_returned', label: '工作项被退回' },
  { value: 'work.assignment_pending', label: '有待确认的安排' },
  { value: 'work.create_issue', label: '创建工作项' },
  { value: 'work.update_issue', label: '修改工作项' },
  { value: 'work.transition_issue', label: '工作项状态变化' },
  { value: 'work.move_issue_status', label: '工作项在阶段内换状态' },
  { value: 'work.set_parent', label: '工作项挂到父项下或移出' },
  { value: 'code.checks_failed', label: '代码检查失败' },
  { value: 'code.pull_merged', label: '关联 PR 已合并' },
  { value: 'reports.submitted', label: '报告提交' },
] as const;

/** Most actions one automation may run, one after another. */
export const AUTOMATION_MAX_ACTIONS = 5;
/**
 * How deep a chain of automations may go: a change an automation makes is one step; a rule that would react to a
 * change already this many steps down stops instead, so rules cannot feed each other in a loop.
 */
export const AUTOMATION_MAX_CHAIN_DEPTH = 3;

const automationStageSchema = z.enum(['triage', 'backlog', 'planned', 'active', 'review', 'done', 'cancelled']);

/** Work-item fields a condition can compare; the role fields hold a person's id, stage and status their own values. */
export const automationConditionFields = [
  'priority', 'kind', 'moduleId', 'milestoneId', 'assigneeId', 'handlerId', 'reviewerId', 'testerId', 'acceptorId', 'releaserId', 'stage', 'statusId',
] as const;
export type AutomationConditionField = typeof automationConditionFields[number];
export const automationConditionFieldLabels: Record<AutomationConditionField, string> = {
  priority: '优先级', kind: '类型', moduleId: '模块', milestoneId: '里程碑', assigneeId: '负责人', handlerId: '当前处理人', reviewerId: '评审人',
  testerId: '测试人', acceptorId: '验收人', releaserId: '发布人', stage: '阶段', statusId: '状态',
};
export const automationConditionOperators = ['eq', 'neq', 'empty', 'not_empty'] as const;
export const automationConditionOperatorLabels: Record<typeof automationConditionOperators[number], string> = {
  eq: '等于', neq: '不等于', empty: '为空', not_empty: '不为空',
};

/** One comparison of a field of the work item the event is about; `value` is needed for 等于 and 不等于 only. */
export const automationFieldConditionSchema = z.object({
  field: z.enum(automationConditionFields),
  op: z.enum(automationConditionOperators),
  value: z.string().trim().min(1).max(60).nullable().default(null),
}).strict().superRefine((condition, context) => {
  const needsValue = condition.op === 'eq' || condition.op === 'neq';
  if (needsValue && !condition.value) context.addIssue({ code: 'custom', message: '“等于”和“不等于”需要填写比较的值', path: ['value'] });
  if (!needsValue && condition.value) context.addIssue({ code: 'custom', message: '“为空”和“不为空”不需要值', path: ['value'] });
  if (!condition.value) return;
  const enumOf = condition.field === 'priority' ? issuePrioritySchema : condition.field === 'kind' ? issueKindSchema : condition.field === 'stage' ? automationStageSchema : null;
  const valid = enumOf ? enumOf.safeParse(condition.value).success : z.uuid().safeParse(condition.value).success;
  if (!valid) context.addIssue({ code: 'custom', message: `${automationConditionFieldLabels[condition.field]}的值无效`, path: ['value'] });
  if (['priority', 'kind', 'stage'].includes(condition.field) && (condition.op === 'empty' || condition.op === 'not_empty')) {
    context.addIssue({ code: 'custom', message: `${automationConditionFieldLabels[condition.field]}总有值，不能判断是否为空`, path: ['op'] });
  }
});
export type AutomationFieldCondition = z.infer<typeof automationFieldConditionSchema>;

/** Filters for event triggers on work items; empty means any. All of them must hold. */
export const automationConditionsSchema = z.object({
  labels: z.array(z.string().trim().min(1).max(30)).max(10).default([]),
  priorities: z.array(issuePrioritySchema).max(5).default([]),
  kinds: z.array(issueKindSchema).max(3).default([]),
  severities: z.array(issueSeveritySchema).max(4).default([]),
  /** The work item must be among the results of this saved or built-in view, read with the owner's current rights. */
  viewId: z.string().trim().min(1).max(60).nullable().default(null),
  fields: z.array(automationFieldConditionSchema).max(10).default([]),
}).strict();

/** Fields the `set_field` action can change; the status within a stage is changed with `transition`. */
export const automationSetFieldSchema = z.discriminatedUnion('field', [
  z.object({ kind: z.literal('set_field'), field: z.literal('priority'), value: issuePrioritySchema }).strict(),
  z.object({ kind: z.literal('set_field'), field: z.literal('kind'), value: issueKindSchema }).strict(),
  z.object({ kind: z.literal('set_field'), field: z.literal('severity'), value: issueSeveritySchema }).strict(),
  /** null clears it. */
  z.object({ kind: z.literal('set_field'), field: z.literal('moduleId'), value: z.uuid().nullable() }).strict(),
  z.object({ kind: z.literal('set_field'), field: z.literal('milestoneId'), value: z.uuid().nullable() }).strict(),
]);
export const automationSetFieldLabels: Record<z.infer<typeof automationSetFieldSchema>['field'], string> = {
  priority: '优先级', kind: '类型', severity: '严重程度', moduleId: '模块', milestoneId: '里程碑',
};

const automationLabelList = z.array(z.string().trim().min(1).max(30)).max(10).default([]);

export const automationActionSchema = z.discriminatedUnion('kind', [
  /** Notify people by role about the work item the event is about. */
  z.object({ kind: z.literal('notify'), roles: z.array(automationRecipientRoleSchema).min(1).max(9), message: z.string().trim().min(1).max(500) }).strict(),
  /**
   * Run the Agent as the owner with this instruction; the result stays in the automation's Agent conversation.
   * `budgetUsd` caps what its runs may cost over the last 30 days; once reached, runs are skipped until older ones age out.
   */
  z.object({
    kind: z.literal('agent'), prompt: z.string().trim().min(1).max(4000),
    budgetUsd: z.number().finite().positive().max(AUTOMATION_BUDGET_MAX_USD).nullable().optional(),
  }).strict(),
  automationSetFieldSchema,
  /** Put labels on and take labels off the work item; the others stay. */
  z.object({ kind: z.literal('labels'), add: automationLabelList, remove: automationLabelList }).strict()
    .refine(action => action.add.length + action.remove.length > 0, '至少添加或移除一个标签'),
  /** Name a person for a role of the work item, or the person the project's default handler rules name for it. */
  z.object({
    kind: z.literal('assign_role'), role: z.enum(appointedIssueRoles),
    personId: z.uuid().nullable().default(null), useDefaultRule: z.boolean().default(false),
  }).strict().refine(action => (action.personId !== null) !== action.useDefaultRule, '指定一个人，或使用默认处理人规则，二选一'),
  /** Move the work item to a status of its project, within its stage or into another; the stage's gates apply. */
  z.object({ kind: z.literal('transition'), statusId: z.uuid(), note: z.string().trim().min(1).max(500).optional() }).strict(),
  /**
   * Create a work item in the rule's project (or the triggering item's), optionally as a child of the triggering item.
   * `{{key}}` and `{{title}}` in the title and description stand for the triggering item's number and title.
   */
  z.object({
    kind: z.literal('create_issue'), title: z.string().trim().min(1).max(200), body: z.string().trim().max(2000).default(''),
    issueKind: issueKindSchema.default('task'), priority: issuePrioritySchema.default('medium'), labels: automationLabelList,
    asChild: z.boolean().default(false),
  }).strict(),
  /** Post to one of the organization's outbound webhooks, signed with its secret. */
  z.object({ kind: z.literal('webhook'), webhookId: z.uuid() }).strict(),
]);

/** What each kind of action is called, in the form, the run records and the Agent's summaries. */
export const automationActionKindLabels: Record<AutomationAction['kind'], string> = {
  notify: '按角色通知', agent: '让 Agent 执行', set_field: '修改字段', labels: '加或去标签', assign_role: '指定角色人员',
  transition: '流转状态', create_issue: '新建工作项', webhook: '调用出站 Webhook',
};
/** Actions that need a work item the trigger is about. */
export const automationIssueActionKinds = ['notify', 'set_field', 'labels', 'assign_role', 'transition'] as const;
/** Actions a scheduled rule may run, having no work item to act on. */
export const automationTimedActionKinds = ['notify', 'agent', 'create_issue', 'webhook'] as const;

export const automationRecipientRoleLabels: Record<z.infer<typeof automationRecipientRoleSchema>, string> = {
  assignee: '执行人', reviewer: '评审人', tester: '测试人', acceptor: '验收人', releaser: '发布人', creator: '创建人', project_lead: '项目负责人',
  project_managers: '项目管理员', module_owner: '模块负责人', assignee_manager: '执行人的直属上级', actor_manager: '操作人的直属上级',
};

/**
 * One action in plain words, for the form, the run records and the Agent's previews. `nameOf` turns the ids an action
 * names (status, person, module, milestone, webhook) into names; unknown ids read as a generic phrase.
 */
export function describeAutomationAction(action: AutomationAction, nameOf: (id: string) => string | undefined = () => undefined): string {
  const named = (id: string, fallback: string) => nameOf(id) ? `「${nameOf(id)}」` : fallback;
  switch (action.kind) {
    case 'notify': return `通知${action.roles.map(role => automationRecipientRoleLabels[role]).join('、')}：${action.message}`;
    case 'agent': return `让 Agent 执行：${action.prompt.length > 80 ? `${action.prompt.slice(0, 80)}…` : action.prompt}${action.budgetUsd ? `（近 30 天费用上限 $${action.budgetUsd}）` : ''}`;
    case 'set_field': {
      const label = automationSetFieldLabels[action.field];
      if (action.field === 'priority') return `把${label}改为${issuePriorityLabels[action.value]}`;
      if (action.field === 'kind') return `把${label}改为${issueKindLabels[action.value]}`;
      if (action.field === 'severity') return `把${label}改为${issueSeverityLabels[action.value]}`;
      return action.value ? `把${label}改为${named(action.value, `指定的${label}`)}` : `清空${label}`;
    }
    case 'labels': return [action.add.length ? `加标签 ${action.add.join('、')}` : '', action.remove.length ? `去标签 ${action.remove.join('、')}` : ''].filter(Boolean).join('，');
    case 'assign_role': return `把${issueRoleLabels[action.role]}设为${action.useDefaultRule ? '默认处理人规则选出的人' : named(action.personId!, '指定的人')}`;
    case 'transition': return `流转到${named(action.statusId, '指定状态')}`;
    case 'create_issue': return `新建${issueKindLabels[action.issueKind]}「${action.title}」${action.asChild ? '，作为触发工作项的子项' : ''}`;
    case 'webhook': return `调用出站 Webhook ${named(action.webhookId, '')}`.trim();
  }
}

/** Whether a rule's actions can run with no work item to act on: on a schedule, by hand, or on an event about something else. */
export function automationRunsWithoutIssue(actions: readonly AutomationAction[]): boolean {
  return actions.every(action => action.kind === 'agent' || action.kind === 'webhook' || (action.kind === 'create_issue' && !action.asChild));
}

const automationActionsSchema = z.array(automationActionSchema).min(1, '至少需要一个动作').max(AUTOMATION_MAX_ACTIONS, `最多 ${AUTOMATION_MAX_ACTIONS} 个动作`);

/**
 * A rule as saved. `actions` run one after another; the first that fails stops the rest. `action` (a single action)
 * is still accepted from earlier clients and becomes a one-action list.
 */
export const automationInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  projectId: z.uuid().nullable().default(null),
  trigger: automationTriggerSchema,
  conditions: automationConditionsSchema.default({ labels: [], priorities: [], kinds: [], severities: [], viewId: null, fields: [] }),
  actions: automationActionsSchema.optional(),
  /** @deprecated Earlier single-action form; use `actions`. */
  action: automationActionSchema.optional(),
  enabled: z.boolean().default(true),
}).strict()
  .refine(input => (input.actions === undefined) !== (input.action === undefined), { message: '请提供动作列表 actions', abort: true })
  .transform(({ action, actions, ...rest }) => ({ ...rest, actions: actions ?? (action ? [action] : []) }))
  .superRefine((input, context) => {
    if (input.actions.length === 0) return;
    const timed = input.trigger.kind !== 'event';
    const agents = input.actions.filter(action => action.kind === 'agent').length;
    if (agents > 1 || (agents === 1 && input.actions.at(-1)!.kind !== 'agent')) {
      context.addIssue({ code: 'custom', message: '“让 Agent 执行”最多一个，且须放在最后', path: ['actions'] });
    }
    input.actions.forEach((action, index) => {
      const at = (message: string) => context.addIssue({ code: 'custom', message: `第 ${index + 1} 个动作：${message}`, path: ['actions', index] });
      if (action.kind === 'notify' && timed) at('按角色通知只能由工作项事件触发');
      else if (timed && !(automationTimedActionKinds as readonly string[]).includes(action.kind)) {
        at(`定时触发没有可操作的工作项，只能${automationTimedActionKinds.filter(kind => kind !== 'notify').map(kind => `“${automationActionKindLabels[kind]}”`).join('、')}`);
      }
      if (action.kind === 'create_issue' && action.asChild && timed) at('定时触发没有触发工作项，不能作为子项新建');
      if (action.kind === 'create_issue' && timed && !input.projectId) at('定时新建工作项需要选择项目范围');
      if (action.kind === 'transition' && !input.projectId) at('流转状态需要选择项目范围，以便选择目标状态');
      if (action.kind === 'set_field' && (action.field === 'moduleId' || action.field === 'milestoneId') && action.value && !input.projectId) {
        at('设置模块或里程碑需要选择项目范围');
      }
    });
  });
export const automationUpdateInputSchema = z.object({ version: z.number().int().positive(), automation: automationInputSchema }).strict();

/** What an organization administrator can do to someone else's automation. */
export const automationAdminActionSchema = z.discriminatedUnion('kind', [
  /** Turn it off and lock it, so its owner cannot turn it back on. */
  z.object({ kind: z.literal('stop'), reason: z.string().trim().min(1).max(200) }).strict(),
  /** Lift the lock; it stays off until its owner turns it on. */
  z.object({ kind: z.literal('unlock') }).strict(),
  /** Hand it to another person; it arrives off, for them to check and turn on. */
  z.object({ kind: z.literal('transfer'), ownerId: z.uuid() }).strict(),
]);
export type AutomationAdminAction = z.infer<typeof automationAdminActionSchema>;

export type AutomationTrigger = z.infer<typeof automationTriggerSchema>;
export type AutomationTimedTrigger = Exclude<AutomationTrigger, { kind: 'event' }>;
export const isTimedTrigger = (trigger: AutomationTrigger): trigger is AutomationTimedTrigger => trigger.kind !== 'event';
export type AutomationConditions = z.infer<typeof automationConditionsSchema>;
export type AutomationAction = z.infer<typeof automationActionSchema>;
export type AutomationActionInput = z.input<typeof automationActionSchema>;
export type AutomationInput = z.input<typeof automationInputSchema>;
export type ParsedAutomationInput = z.output<typeof automationInputSchema>;

export type AutomationRunView = {
  id: string; trigger: 'schedule' | 'event' | 'manual'; status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'skipped';
  detail: string; sessionId: string | null; startedAt: string;
  /** The Agent run it started, and what that run cost (null when unknown or no Agent run). */
  runId: string | null; costUsd: number | null;
};
export type AutomationRunPage = { items: AutomationRunView[]; nextCursor: string | null };
export const automationRunStatuses = ['running', 'succeeded', 'failed', 'cancelled', 'skipped'] as const;
export const automationRunQuerySchema = z.object({
  status: z.enum(automationRunStatuses).optional(),
  /** The `nextCursor` of the previous page. */
  cursor: z.string().max(100).optional(),
}).strict();

/** Runs and Agent cost over the last 30 days. */
export type AutomationUsageView = { runs: number; costUsd: number };
export type AutomationView = {
  id: string; name: string; projectId: string | null; projectName: string | null;
  trigger: AutomationTrigger; conditions: AutomationConditions; actions: AutomationAction[];
  enabled: boolean; pausedReason: string | null; nextRunAt: string | null; lastRunAt: string | null;
  failures: number; version: number; sessionId: string | null; runs: AutomationRunView[];
  /** Stopped by an administrator; the owner cannot turn it back on until the lock is lifted. */
  locked: boolean;
  usage30d: AutomationUsageView;
};

/** One automation in the organization-wide overview administrators see. */
export type AdminAutomationView = Omit<AutomationView, 'runs' | 'sessionId'> & {
  owner: { id: string; name: string; active: boolean };
  lockedBy: { id: string; name: string } | null;
  lastRun: AutomationRunView | null;
  createdAt: string;
};

/**
 * Starting points offered in the UI; fields are filled in before saving. `needs` names what the person must still
 * choose: a project, and a status of it.
 */
export const automationTemplates: Array<{ key: string; title: string; description: string; needs?: Array<'project' | 'status'>; automation: z.input<typeof automationInputSchema> }> = [
  {
    key: 'monday-plan', title: '每周一梳理本周计划', description: '周一 9:30 让 Agent 汇总本周要推进、评审或验收的工作。',
    automation: { name: '每周一本周计划', trigger: { kind: 'schedule', time: '09:30', weekdays: [1] }, actions: [{ kind: 'agent', prompt: '梳理我本周要推进、评审或验收的工作，按优先级列出，并指出需要提前协调的风险。' }] },
  },
  {
    key: 'friday-report', title: '每周五起草周报', description: '周五 17:00 让 Agent 根据本周工作起草周报草稿（不会提交）。',
    automation: { name: '每周五周报草稿', trigger: { kind: 'schedule', time: '17:00', weekdays: [5] }, actions: [{ kind: 'agent', prompt: '根据我本周的工作起草本周周报草稿并保存为草稿，不要提交。' }] },
  },
  {
    key: 'blocked-escalation', title: '工作项被阻塞时通知负责人与上级', description: '工作项被标记阻塞时，通知项目负责人和执行人的直属上级。',
    automation: { name: '阻塞升级', trigger: { kind: 'event', types: ['work.issue_blocked'] }, actions: [{ kind: 'notify', roles: ['project_lead', 'assignee_manager'], message: '有工作项被阻塞，请协助解除。' }] },
  },
  {
    key: 'checks-failed', title: '代码检查失败时通知模块负责人', description: '关联 PR 的检查新出现失败时，通知模块负责人。',
    automation: { name: '检查失败通知模块负责人', trigger: { kind: 'event', types: ['code.checks_failed'] }, actions: [{ kind: 'notify', roles: ['module_owner'], message: '关联代码的检查失败，请关注。' }] },
  },
  {
    key: 'bug-reviewer', title: '缺陷创建时指派评审人', description: '新建缺陷时，按项目的默认处理人规则指定评审人；也可以改为指定某个人。',
    needs: ['project'],
    automation: {
      name: '缺陷指派评审人', trigger: { kind: 'event', types: ['work.create_issue'] }, conditions: { kinds: ['bug'] },
      actions: [{ kind: 'assign_role', role: 'reviewer', useDefaultRule: true }],
    },
  },
  {
    key: 'status-label', title: '进入某个状态时加标签', description: '工作项进入所选状态（如“测试中”）时自动加上标签，便于筛选和统计。',
    needs: ['project', 'status'],
    automation: {
      name: '进入状态时加标签', trigger: { kind: 'event', types: ['work.transition_issue', 'work.move_issue_status'] },
      conditions: { fields: [{ field: 'statusId', op: 'eq', value: null }] },
      actions: [{ kind: 'labels', add: ['测试中'] }],
    },
  },
  {
    key: 'merged-release', title: 'PR 合并后建发布子项', description: '关联 PR 合并后，在该工作项下新建一个发布子项，标题带上原工作项编号。',
    needs: ['project'],
    automation: {
      name: 'PR 合并后建发布子项', trigger: { kind: 'event', types: ['code.pull_merged'] },
      actions: [{ kind: 'create_issue', title: '发布 {{key}} {{title}}', issueKind: 'task', asChild: true }],
    },
  },
];
