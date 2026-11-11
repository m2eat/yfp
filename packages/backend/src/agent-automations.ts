import { z } from 'zod';
import {
  AUTOMATION_CRON_MIN_INTERVAL_MINUTES,
  automationActionSchema,
  automationEventOptions,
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
const roleNames: Record<string, string> = {
  assignee: '执行人', reviewer: '评审人', tester: '测试人', acceptor: '验收人', releaser: '发布人', creator: '创建人', project_lead: '项目负责人',
  project_managers: '项目管理员', module_owner: '模块负责人', assignee_manager: '执行人的直属上级', actor_manager: '操作人的直属上级',
};

export function describeTrigger(trigger: AutomationTrigger, timeZone: string): string {
  switch (trigger.kind) {
    case 'schedule': return `${trigger.weekdays.length === 7 ? '每天' : `每周${trigger.weekdays.map(day => weekdayNames[day]).join('、')}`} ${trigger.time}`;
    case 'monthly': return `每月 ${trigger.days.join('、')} 日 ${trigger.time}`;
    case 'once': return `单次 ${new Intl.DateTimeFormat('zh-CN', { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(trigger.at))}`;
    case 'cron': return `Cron「${trigger.expression}」`;
    case 'event': return `当${trigger.types.map(type => automationEventOptions.find(option => option.value === type)?.label ?? type).join('、')}时`;
  }
}

export function describeAction(action: AutomationAction): string {
  if (action.kind === 'notify') return `通知${action.roles.map(role => roleNames[role] ?? role).join('、')}：${action.message}`;
  const prompt = action.prompt.length > 80 ? `${action.prompt.slice(0, 80)}…` : action.prompt;
  return `让 Agent 执行：${prompt}${action.budgetUsd ? `（近 30 天费用上限 $${action.budgetUsd}）` : ''}`;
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
      return {
        subject: { owner: 'agent', type: 'automation-draft', id: actor.personId, contractVersion: CONTRACT_VERSION },
        summary: `创建自动化「${input.name}」：${describeTrigger(input.trigger, checked.timeZone)}，${describeAction(input.action)}${input.enabled ? '' : '（先不启用）'}`.slice(0, 500),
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
/**
 * What the Agent fills in. Kept smaller than the form's input, because every tool's schema is sent, and counted
 * against the context, on every run in these scopes.
 */
const prepareInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  projectId: z.uuid().optional().describe('只在该项目的事件上触发'),
  trigger: automationTriggerSchema,
  action: automationActionSchema,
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
            id: item.id, name: item.name, project: item.projectName, trigger: describeTrigger(item.trigger, timeZone), action: describeAction(item.action),
            enabled: item.enabled, locked: item.locked, pausedReason: item.pausedReason, nextRunAt: item.nextRunAt, costUsd30d: item.usage30d.costUsd,
          })),
        };
      },
    },
    {
      name: 'agent_prepare_automation',
      contractVersion: CONTRACT_VERSION,
      risk: 'confirm',
      action: 'prepare_create_automation',
      scopes: [...SCOPES],
      description: `为用户准备定时或事件触发的自动化，用户确认后才创建（不要说已创建）。时间按组织时区；weekdays 1 为周一；once.at 带时区偏移；cron 5 段且间隔≥${AUTOMATION_CRON_MIN_INTERVAL_MINUTES}分钟；notify 仅限 event；事件如 ${automationEventOptions.slice(0, 4).map(option => option.value).join('、')}。`,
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
