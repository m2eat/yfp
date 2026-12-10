import { z } from 'zod';
import { issuePrioritySchema } from './priorities.js';
import { issueKindSchema, issueSeveritySchema } from './issue-kinds.js';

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
  { value: 'reports.submitted', label: '报告提交' },
] as const;

/** Filters for event triggers on work items; empty means any. */
export const automationConditionsSchema = z.object({
  labels: z.array(z.string().trim().min(1).max(30)).max(10).default([]),
  priorities: z.array(issuePrioritySchema).max(5).default([]),
  kinds: z.array(issueKindSchema).max(3).default([]),
  severities: z.array(issueSeveritySchema).max(4).default([]),
}).strict();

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
]);

export const automationInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  projectId: z.uuid().nullable().default(null),
  trigger: automationTriggerSchema,
  conditions: automationConditionsSchema.default({ labels: [], priorities: [], kinds: [], severities: [] }),
  action: automationActionSchema,
  enabled: z.boolean().default(true),
}).strict().refine(input => input.action.kind !== 'notify' || input.trigger.kind === 'event', '按角色通知只能由工作项事件触发');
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
export type AutomationInput = z.input<typeof automationInputSchema>;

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
  trigger: AutomationTrigger; conditions: AutomationConditions; action: AutomationAction;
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

/** Starting points offered in the UI; fields are filled in before saving. */
export const automationTemplates: Array<{ key: string; title: string; description: string; automation: z.input<typeof automationInputSchema> }> = [
  {
    key: 'monday-plan', title: '每周一梳理本周计划', description: '周一 9:30 让 Agent 汇总本周要推进、评审或验收的工作。',
    automation: { name: '每周一本周计划', trigger: { kind: 'schedule', time: '09:30', weekdays: [1] }, action: { kind: 'agent', prompt: '梳理我本周要推进、评审或验收的工作，按优先级列出，并指出需要提前协调的风险。' } },
  },
  {
    key: 'friday-report', title: '每周五起草周报', description: '周五 17:00 让 Agent 根据本周工作起草周报草稿（不会提交）。',
    automation: { name: '每周五周报草稿', trigger: { kind: 'schedule', time: '17:00', weekdays: [5] }, action: { kind: 'agent', prompt: '根据我本周的工作起草本周周报草稿并保存为草稿，不要提交。' } },
  },
  {
    key: 'blocked-escalation', title: '工作项被阻塞时通知负责人与上级', description: '工作项被标记阻塞时，通知项目负责人和执行人的直属上级。',
    automation: { name: '阻塞升级', trigger: { kind: 'event', types: ['work.issue_blocked'] }, action: { kind: 'notify', roles: ['project_lead', 'assignee_manager'], message: '有工作项被阻塞，请协助解除。' } },
  },
  {
    key: 'checks-failed', title: '代码检查失败时通知模块负责人', description: '关联 PR 的检查新出现失败时，通知模块负责人。',
    automation: { name: '检查失败通知模块负责人', trigger: { kind: 'event', types: ['code.checks_failed'] }, action: { kind: 'notify', roles: ['module_owner'], message: '关联代码的检查失败，请关注。' } },
  },
];
