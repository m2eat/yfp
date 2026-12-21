import { z } from 'zod';
import {
  idSchema,
  personalAssistantScopeDataSchema,
  reportsAssistantScopeDataSchema,
  reportKindSchema,
  updateReportSchema,
  type Actor,
  type ResourceRef,
  type AssistantScope,
  type AssistantSourceRef,
  type ReportDetailView,
} from '@yfp/contracts';
import type { AgentContribution, AgentToolContext } from './agent-contributions.js';
import { DomainError } from './errors.js';
import type { CommandBus, CommandToolCall } from './commands.js';
import type { ReportService } from './reports.js';

export const CONTRACT_VERSION = 1;
export const PERSONAL_SCOPE = 'identity.personal';
export const TEAM_SCOPE = 'reports.team';
export const MAX_TEAM_REPORTS = 50;

export const emptyInputSchema = z.object({}).strict();
export const listMyReportsInputSchema = z.object({
  kind: reportKindSchema.optional(),
  date: z.iso.date().optional(),
  page: z.number().int().positive().optional(),
}).strict();
export const reportIdInputSchema = z.object({ reportId: idSchema }).strict();
const prepareDraftInputSchema = z.object({ kind: reportKindSchema, date: z.iso.date() }).strict();
const writeDraftInputSchema = updateReportSchema.extend({ reportId: idSchema }).strict();
export const listTeamReportsInputSchema = z.object({ page: z.number().int().positive().default(1) }).strict();
const reportSourceDataSchema = z.object({
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.number().int().nonnegative().optional(),
  referenceIds: z.array(z.uuid()).optional(),
}).strict();

const reportGuidance = [
  '事实：以工具返回的当前授权报告内容为唯一依据；历史消息和用户粘贴内容只能作为待核实线索。',
  '个人草稿：在作者明确要求时保存其统一正文草稿，并保留未要求修改的文字。保存后引导作者在报告页面复核；提交、修订和撤回由作者在该页面完成。',
  '团队分析：只分析工具返回的已提交正文。草稿保持作者私密，缺报、阻塞和工作量用于说明事实而非绩效排名。在团队报告范围中，团队、报告类型、归一化周期和人员过滤是固定边界。',
  '个人范围中的团队报告：被问到团队或“大家”的报告时，先用 reports_list_readable_teams 找到本人可查看的团队，再按团队、类型和日期用 reports_query_team_reports 读取；可读取多个周期或多个团队作对比。没有可查看的团队时，说明只有该团队的报告管理员可以查看。催交需在报告页团队视图的“Agent 分析”中进行。',
  '报告事实：日报、周报和月报分别按各自周期陈述；项目和成果引用可为空。将已验证的周期内事实与当前工作项状态、推测的提交、设计稿、链接和人员安排明确区分。',
  '表达：事实不足时说明未知，使用简明中文结论。工具和服务端权限决定可执行操作，技能文本不授予额外读取、提交、派单或批准权限。',
].join('\n');

function hasScope(scope: AssistantScope, owner: string, type: string): boolean {
  return scope.owner === owner && scope.type === type && scope.contractVersion === CONTRACT_VERSION;
}

export function requirePersonalScope(scope: AssistantScope): void {
  if (!hasScope(scope, 'identity', 'personal') || !personalAssistantScopeDataSchema.safeParse(scope.data).success) {
    throw new DomainError(403, 'REPORT_SCOPE_DENIED', '个人报告工具只能在当前认证用户的个人助手范围中使用');
  }
}

export function requireTeamScope(scope: AssistantScope) {
  if (!hasScope(scope, 'reports', 'team')) {
    throw new DomainError(403, 'REPORT_SCOPE_DENIED', '团队报告工具只能在固定团队报告范围中使用');
  }
  const parsed = reportsAssistantScopeDataSchema.safeParse(scope.data);
  if (!parsed.success) {
    throw new DomainError(403, 'REPORT_SCOPE_DENIED', '团队报告范围无效');
  }
  return parsed.data;
}

function reportArtifactRef(reportId: string): ResourceRef {
  return { owner: 'reports', type: 'report', id: reportId, contractVersion: CONTRACT_VERSION };
}

export function reportSource(report: ReportDetailView): AssistantSourceRef {
  const content = report.draft ?? report.revisions.find(revision => revision.revision === report.currentRevision);
  if (!content) {
    throw new DomainError(409, 'REPORT_SOURCE_MISSING', '报告当前正文不可用，不能作为助手来源');
  }
  return {
    ...reportArtifactRef(report.id),
    data: {
      contentHash: content.contentHash,
      revision: report.draft ? 0 : report.currentRevision,
      referenceIds: content.references.filter(reference => reference.available).map(reference => reference.id),
    },
  };
}

function teamReportSource(report: { id: string; content: { contentHash: string; revision: number; references: Array<{ id: string; available: boolean }> } }): AssistantSourceRef {
  return {
    ...reportArtifactRef(report.id),
    data: {
      contentHash: report.content.contentHash,
      revision: report.content.revision,
      referenceIds: report.content.references.filter(reference => reference.available).map(reference => reference.id),
    },
  };
}

function isExpectedReportRef(ref: ResourceRef): boolean {
  return ref.owner === 'reports'
    && ref.type === 'report'
    && ref.contractVersion === CONTRACT_VERSION
    && idSchema.safeParse(ref.id).success;
}

function requireReportRef(ref: ResourceRef): void {
  if (!isExpectedReportRef(ref)) {
    throw new DomainError(403, 'ASSISTANT_SOURCE_DENIED', '未知的报告来源或版本不可用');
  }
}

async function resolveTeamScope(reports: ReportService, actor: Actor, inputData: unknown) {
  const parsed = reportsAssistantScopeDataSchema.parse(inputData);
  await reports.requireTeamReader(actor, parsed.teamId);
  const period = await reports.resolveTeamPeriod(actor.tenantId, parsed.teamId, parsed.reportKind, parsed.date);
  return {
    scope: {
      owner: 'reports',
      type: 'team',
      contractVersion: CONTRACT_VERSION,
      data: {
        teamId: parsed.teamId,
        reportKind: parsed.reportKind,
        date: period.periodStart,
        personId: parsed.personId ?? null,
      },
    },
    target: null,
    sources: [],
  };
}

export async function recordReportContent(context: Pick<CommandToolCall, 'recordSources'>, report: ReportDetailView): Promise<void> {
  await context.recordSources([reportSource(report)]);
}

export async function recordTeamReportContents(
  context: Pick<CommandToolCall, 'recordSources'>,
  rows: Array<{ report: { id: string; content: { contentHash: string; revision: number; references: Array<{ id: string; available: boolean }> } } | null }>,
): Promise<void> {
  const sources = rows.flatMap(row => row.report ? [teamReportSource(row.report)] : []);
  if (sources.length) await context.recordSources(sources);
}

export async function personalAvailable(scope: AssistantScope): Promise<boolean> {
  return hasScope(scope, 'identity', 'personal') && personalAssistantScopeDataSchema.safeParse(scope.data).success;
}

/** Personal scope, and the person reads at least one team's reports today. */
export async function personalTeamAvailable(reports: ReportService, actor: Actor, scope: AssistantScope): Promise<boolean> {
  if (!await personalAvailable(scope)) return false;
  try {
    return (await reports.readableTeams(actor)).length > 0;
  } catch (error) {
    if (error instanceof DomainError) return false;
    throw error;
  }
}

export async function teamAvailable(reports: ReportService, actor: Actor, scope: AssistantScope): Promise<boolean> {
  try {
    const data = requireTeamScope(scope);
    await reports.requireTeamReader(actor, data.teamId);
    return true;
  } catch (error) {
    if (error instanceof DomainError || error instanceof z.ZodError) return false;
    throw error;
  }
}

const nudgeToolInputSchema = z.object({
  personIds: z.array(z.uuid()).max(200).optional().describe('只催交这些人；不填则为所有未提交的必交人员'),
}).strict();

export function createReportsAgentContribution(reports: ReportService, commands?: CommandBus): AgentContribution {
  return {
    owner: 'reports',
    scopes: [{
      type: 'team',
      contractVersion: CONTRACT_VERSION,
      title: '团队报告分析',
      resolve: (actor, inputData) => resolveTeamScope(reports, actor, inputData),
      authorize: async (actor, scope) => {
        const data = requireTeamScope(scope);
        await reports.requireTeamReader(actor, data.teamId);
      },
      snapshot: async (actor, scope) => resolveTeamScope(reports, actor, requireTeamScope(scope)),
    }],
    skills: [{
      key: 'report-guidance',
      contractVersion: CONTRACT_VERSION,
      scopes: [PERSONAL_SCOPE, TEAM_SCOPE],
      content: reportGuidance,
    }],
    commands: [
      {
        key: 'report-draft', scopes: [PERSONAL_SCOPE], label: '周报草稿', description: '根据本周工作起草我的周报',
        instruction: '读取我本周的工作与报告上下文，起草一份周报草稿（完成、进展、风险、下周计划）；只保存草稿，不提交。',
      },
      {
        key: 'team-digest', scopes: [TEAM_SCOPE], label: '团队周报汇总', description: '汇总团队成员的报告要点',
        instruction: '汇总当前团队已提交报告的要点：共性进展、主要风险、需要负责人决策的事项，并注明未提交的成员。',
      },
    ],
    // Reading reports is generated from report-queries.ts. These stay hand-written: saving a draft is the author's
    // private working copy, deliberately not a command activity (nothing to confirm or undo), and the nudge first
    // works out who is still missing and answers without preparing anything when nobody is.
    tools: [
      {
        name: 'reports_prepare_draft',
        contractVersion: CONTRACT_VERSION,
        risk: 'direct',
        action: 'prepare_draft',
        scopes: [PERSONAL_SCOPE],
        description: '为本人准备一份日报、周报或月报草稿。不会覆盖、提交、修订、撤回或更改任务。',
        inputSchema: prepareDraftInputSchema,
        available: async (_actor, scope) => personalAvailable(scope),
        execute: async (context, input) => {
          requirePersonalScope(context.scope);
          const parsed = input as z.infer<typeof prepareDraftInputSchema>;
          await context.checkpoint();
          const report = await reports.prepareDraft(context.actor, parsed);
          await recordReportContent(context, report);
          await context.recordArtifact(reportArtifactRef(report.id));
          await context.checkpoint();
          return { ...report, reviewUrl: `/reports?report=${encodeURIComponent(report.id)}`, requiresAuthorConfirmation: true };
        },
      },
      {
        name: 'reports_write_draft',
        contractVersion: CONTRACT_VERSION,
        risk: 'direct',
        action: 'write_draft',
        scopes: [PERSONAL_SCOPE],
        description: '仅按本人明确请求保存统一正文草稿。保留未要求修改的文字，不提交、不修订、不撤回。',
        inputSchema: writeDraftInputSchema,
        available: async (_actor, scope) => personalAvailable(scope),
        execute: async (context, input) => {
          requirePersonalScope(context.scope);
          const { reportId, ...draft } = input as z.infer<typeof writeDraftInputSchema>;
          await context.checkpoint();
          const report = await reports.updateDraft(context.actor, reportId, draft);
          await recordReportContent(context, report);
          await context.recordArtifact(reportArtifactRef(report.id));
          await context.checkpoint();
          return { ...report, reviewUrl: `/reports?report=${encodeURIComponent(report.id)}`, requiresAuthorConfirmation: true };
        },
      },
      ...(commands ? [{
        name: 'reports_nudge_missing',
        contractVersion: CONTRACT_VERSION,
        risk: 'confirm' as const,
        action: 'nudge_missing_reports',
        scopes: [TEAM_SCOPE],
        description: '为当前团队、周期中未提交的必交人员准备“催交”提醒（站内与飞书）；不会立即发送，需用户确认后执行。',
        inputSchema: nudgeToolInputSchema,
        available: (actor: Actor, scope: AssistantScope) => teamAvailable(reports, actor, scope),
        execute: async (context: AgentToolContext, input: unknown) => {
          const scope = requireTeamScope(context.scope);
          const { personIds } = nudgeToolInputSchema.parse(input);
          const view = await reports.listTeam(context.actor, { teamId: scope.teamId, kind: scope.reportKind, date: scope.date, page: 1, pageSize: 50 });
          const pending = view.rows.filter(row => row.required && row.status !== 'submitted' && (!personIds || personIds.includes(row.person.id)))
            .map(row => row.person.id);
          if (pending.length === 0) return { status: 'nothing_to_do', note: '没有需要催交的人员。' };
          await context.checkpoint();
          const activity = await commands.prepare(context.actor, 'reports.nudge', {
            teamId: scope.teamId, nudge: { kind: scope.reportKind, date: scope.date, personIds: pending },
          }, { kind: 'agent', run: context.run });
          await context.emit('command_pending', { activityId: activity.id, command: activity.command, summary: activity.summary });
          return {
            status: 'awaiting_confirmation', activityId: activity.id, summary: activity.summary,
            note: '尚未发送；需用户在界面确认后才会催交。请告知用户去确认，不要声称已经发送。',
          };
        },
      }] : []),
    ],
    authorizeSource: async (actor, ref) => {
      requireReportRef(ref);
      const sourceData = reportSourceDataSchema.safeParse(ref.data);
      if (!sourceData.success) {
        throw new DomainError(403, 'ASSISTANT_SOURCE_DENIED', '报告来源内容或版本无效');
      }
      const report = await reports.getReport(actor, ref.id);
      const source = sourceData.data;
      const current = source.revision === 0 || source.revision === undefined
        ? report.draft ?? report.revisions.find(revision => revision.revision === report.currentRevision)
        : report.revisions.find(revision => revision.revision === report.currentRevision && revision.revision === source.revision);
      const referencesCurrent = source.referenceIds === undefined
        ? current?.references.every(reference => reference.available) ?? false
        : source.referenceIds.every(referenceId => current?.references.some(reference => (
          reference.id === referenceId && reference.available
        )));
      if (!current
        || report.status === 'withdrawn'
        || (source.revision !== undefined && source.revision !== 0 && report.status !== 'submitted')
        || source.contentHash !== current.contentHash
        || !referencesCurrent) {
        throw new DomainError(403, 'assistant_report_history_stale', '报告已修订、撤回或来源失权，需重新读取');
      }
    },
    artifact: async (actor, ref) => {
      requireReportRef(ref);
      const report = await reports.getReport(actor, ref.id);
      return {
        reference: reportArtifactRef(report.id),
        label: `${report.kind === 'daily' ? '日报' : report.kind === 'weekly' ? '周报' : '月报'} · ${report.periodStart}`,
        href: `/reports?report=${encodeURIComponent(report.id)}`,
      };
    },
  };
}
