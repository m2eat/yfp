import { z } from 'zod';
import {
  AUTOMATION_CRON_MIN_INTERVAL_MINUTES,
  AUTOMATION_MAX_ACTIONS,
  automationActionSchema,
  describeDueTrigger,
  describeFieldChangedTrigger,
  automationConditionsSchema,
  automationEventOptions,
  describeAutomationAction,
  automationInputSchema,
  automationTriggerSchema,
  type Actor,
  type AutomationAction,
  type AutomationTrigger,
  type ResourceRef,
} from '@yfp/contracts';
import type { AgentToolContext, AgentToolDefinition } from './agent-contributions.js';
import type { AutomationService } from './automations.js';
import type { CommandBus, CommandDefinition } from './commands.js';

const CONTRACT_VERSION = 1;
/** Personal only: automations belong to the person, and project scope already carries many tools on every run. */
const SCOPES = ['identity.personal'] as const;
export const CREATE_AUTOMATION_COMMAND = 'agent.create_automation';

const weekdayNames = ['', '一', '二', '三', '四', '五', '六', '日'];

export function describeTrigger(trigger: AutomationTrigger, timeZone: string, names: ReadonlyMap<string, string> = new Map()): string {
  switch (trigger.kind) {
    case 'schedule': return `${trigger.weekdays.length === 7 ? '每天' : `每周${trigger.weekdays.map(day => weekdayNames[day]).join('、')}`} ${trigger.time}`;
    case 'monthly': return `每月 ${trigger.days.join('、')} 日 ${trigger.time}`;
    case 'once': return `单次 ${new Intl.DateTimeFormat('zh-CN', { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(trigger.at))}`;
    case 'cron': return `Cron「${trigger.expression}」`;
    case 'event': return `当${trigger.types.map(type => automationEventOptions.find(option => option.value === type)?.label ?? type).join('、')}时`;
    case 'due': return describeDueTrigger(trigger, id => names.get(id));
    case 'field_changed': return describeFieldChangedTrigger(trigger.fields);
  }
}

/** A rule's actions in order, in plain words; `names` turns ids the actions name into names. */
export function describeActions(actions: readonly AutomationAction[], names: ReadonlyMap<string, string> = new Map()): string {
  const described = actions.map(action => describeAutomationAction(action, id => names.get(id)));
  return described.length === 1 ? described[0]! : described.map((text, index) => `${index + 1}. ${text}`).join('；');
}

function automationRef(id: string): ResourceRef {
  return { owner: 'agent', type: 'automation', id, contractVersion: CONTRACT_VERSION };
}

/** Creating an automation sets something running in the person's name, so the Agent only prepares it; they confirm. */
export function createAutomationCommands(automations: AutomationService): CommandDefinition[] {
  const create: CommandDefinition<z.output<typeof automationInputSchema>, unknown> = {
    name: CREATE_AUTOMATION_COMMAND,
    owner: 'agent',
    risk: 'confirm',
    input: automationInputSchema,
    async preview(actor, input) {
      const checked = await automations.check(actor, input);
      const names = await automations.referenceNames(actor, checked.parsed);
      return {
        subject: { owner: 'agent', type: 'automation-draft', id: actor.personId, contractVersion: CONTRACT_VERSION },
        summary: `创建自动化「${input.name}」：${describeTrigger(input.trigger, checked.timeZone, names)}，${describeActions(checked.parsed.actions, names)}${input.enabled ? '' : '（先不启用）'}`.slice(0, 500),
      };
    },
    async execute(actor, input) {
      const view = await automations.create(actor, input);
      return { result: view, subject: automationRef(view.id), summary: `已创建自动化「${view.name}」${view.enabled ? '' : '，尚未启用'}` };
    },
  };
  return [create];
}

const listInputSchema = z.object({}).strict();
const explainInputSchema = z.object({
  automationId: z.uuid().describe('自动化 id，来自 agent_list_automations'),
  issueId: z.uuid().optional().describe('想知道“为什么没对这条工作项触发或失败”时给出工作项 id'),
}).strict();
/**
 * What the Agent fills in. Kept smaller than the form's input, because every tool's schema is sent, and counted
 * against the context, on every run in these scopes.
 */
const prepareInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  projectId: z.uuid().optional().describe('只在该项目的事件上触发'),
  trigger: automationTriggerSchema,
  conditions: automationConditionsSchema.optional().describe('只对工作项事件生效：标签、优先级、类型、严重程度、视图 viewId、字段比较 fields'),
  actions: z.array(automationActionSchema).min(1).max(AUTOMATION_MAX_ACTIONS).describe('按顺序执行，某个失败则停止后续'),
  enabled: z.boolean().default(true),
}).strict();


/**
 * Agent tools to see and propose the person's own automations. Their usage lives in the tool descriptions, not a skill,
 * so it costs nothing in the system prompt of runs that never touch automations.
 */
export function automationAgentTools(automations: AutomationService, commands: CommandBus): AgentToolDefinition[] {
  const allowed = (actor: Actor) => automations.canCreate(actor);
  return [
    {
      name: 'agent_list_automations',
      contractVersion: CONTRACT_VERSION,
      action: 'list_automations',
      scopes: [...SCOPES],
      description: '列出当前用户自己的自动化：名称、触发方式、动作、是否启用、下次运行时间和近 30 天费用。',
      inputSchema: listInputSchema,
      available: allowed,
      execute: async (context: AgentToolContext) => {
        const [items, timeZone] = await Promise.all([automations.list(context.actor), automations.timeZone(context.actor.tenantId)]);
        await context.checkpoint();
        return {
          timeZone,
          items: items.map(item => ({
            id: item.id, name: item.name, project: item.projectName, trigger: describeTrigger(item.trigger, timeZone), actions: describeActions(item.actions),
            enabled: item.enabled, locked: item.locked, pausedReason: item.pausedReason, nextRunAt: item.nextRunAt, costUsd30d: item.usage30d.costUsd,
          })),
        };
      },
    },
    {
      name: 'agent_explain_automation',
      contractVersion: CONTRACT_VERSION,
      action: 'explain_automation',
      scopes: [...SCOPES],
      description: '只读：解释用户自己的某条自动化为什么没触发或为什么失败。依据规则状态（关闭、暂停、被管理员停用）、最近的运行记录（逐步结果与门禁原因），以及对指定工作项的试运行（触发是否适用、哪条条件不满足、哪一步会失败）。试运行不写数据、不发通知、不调 Webhook、不运行模型。按 reasons 逐条向用户说明，并给出可做的调整。',
      inputSchema: explainInputSchema,
      available: allowed,
      execute: async (context: AgentToolContext, input: unknown) => {
        const parsed = explainInputSchema.parse(input);
        const explained = await automations.explain(context.actor, parsed.automationId, parsed.issueId ?? null);
        await context.checkpoint();
        const dryRun = explained.dryRun;
        return {
          automation: explained.automation,
          reasons: explained.reasons,
          recentRuns: explained.recentRuns.map(run => ({
            startedAt: run.startedAt, status: run.status,
            steps: run.steps.length > 0 ? run.steps.map(step => ({ index: step.index, kind: step.kind, result: step.result, reason: step.reason, issue: step.issue?.key ?? null, blockers: step.blockers.map(blocker => blocker.message) })) : undefined,
            detail: run.steps.length > 0 ? undefined : run.detail,
          })),
          dryRun: dryRun ? {
            verdict: dryRun.verdict, summary: dryRun.summary, issue: dryRun.issue?.key ?? null, trigger: dryRun.trigger,
            unmetConditions: dryRun.conditions.filter(check => !check.met),
            steps: dryRun.steps.map(step => ({ index: step.index, kind: step.kind, result: step.result, reason: step.reason, changes: step.changes, blockers: step.blockers.map(blocker => blocker.message) })),
          } : null,
        };
      },
    },
    {
      name: 'agent_prepare_automation',
      contractVersion: CONTRACT_VERSION,
      risk: 'confirm',
      action: 'prepare_create_automation',
      scopes: [...SCOPES],
      description: `为用户准备定时、事件或工作项时间触发的自动化，用户确认后才创建（不要说已创建）。时间按组织时区；weekdays 1 为周一；once.at 带时区偏移；cron 5 段且间隔≥${AUTOMATION_CRON_MIN_INTERVAL_MINUTES}分钟。actions 1–${AUTOMATION_MAX_ACTIONS} 个按序执行：set_field、labels、assign_role、transition（需 projectId，statusId 取自项目流程）、notify（digest:true 汇总进晨间摘要）只用于工作项触发；工作项触发有 event、field_changed（fields 为字段名）和 due（需 projectId；basis 为 committedDueAt/targetDate/plannedEnd/milestoneDue/stay，offsetDays 负数为提前，repeatEveryDays 重复直到结束，skipNonWorkingDays 跳过周末；stay 需 statusId 或 stage）；定时只能 agent、create_issue（需 projectId）、webhook；agent 至多一个且放最后。create_issue 标题可用 {{key}}、{{title}}。事件如 ${automationEventOptions.slice(0, 5).map(option => option.value).join('、')}。`,
      inputSchema: prepareInputSchema,
      available: allowed,
      execute: async (context: AgentToolContext, input: unknown) => {
        const parsed = prepareInputSchema.parse(input);
        // Work-item conditions can be added afterwards in the form.
        const automation = { ...parsed, projectId: parsed.projectId ?? null };
        await context.checkpoint();
        const activity = await commands.prepare(context.actor, CREATE_AUTOMATION_COMMAND, automation, { kind: 'agent', run: context.run });
        await context.emit('command_pending', { activityId: activity.id, command: activity.command, summary: activity.summary });
        return {
          status: 'awaiting_confirmation', activityId: activity.id, summary: activity.summary,
          note: '尚未创建；需用户在界面确认后才会生效。请告知用户去确认，不要声称已经创建。',
        };
      },
    },
  ];
}
