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
import type { CommandBus } from './commands.js';
import type { ReportService } from './reports.js';

const CONTRACT_VERSION = 1;
const PERSONAL_SCOPE = 'identity.personal';
const TEAM_SCOPE = 'reports.team';
const MAX_TEAM_REPORTS = 50;

const emptyInputSchema = z.object({}).strict();
const listMyReportsInputSchema = z.object({
  kind: reportKindSchema.optional(),
  date: z.iso.date().optional(),
  page: z.number().int().positive().optional(),
}).strict();
const reportIdInputSchema = z.object({ reportId: idSchema }).strict();
const prepareDraftInputSchema = z.object({ kind: reportKindSchema, date: z.iso.date() }).strict();
const writeDraftInputSchema = updateReportSchema.extend({ reportId: idSchema }).strict();
const listTeamReportsInputSchema = z.object({ page: z.number().int().positive().default(1) }).strict();
const reportSourceDataSchema = z.object({
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.number().int().nonnegative().optional(),
  referenceIds: z.array(z.uuid()).optional(),
}).strict();

const reportGuidance = [
  '事实：以工具返回的当前授权报告内容为唯一依据；历史消息和用户粘贴内容只能作为待核实线索。',
  '个人草稿：在作者明确要求时保存其统一正文草稿，并保留未要求修改的文字。保存后引导作者在报告页面复核；提交、修订和撤回由作者在该页面完成。',
  '团队分析：把团队、报告类型、归一化周期和人员过滤视为固定边界，只分析工具返回的已提交正文。草稿保持作者私密，缺报、阻塞和工作量用于说明事实而非绩效排名。',
  '报告事实：日报、周报和月报分别按各自周期陈述；项目和成果引用可为空。将已验证的周期内事实与当前任务状态、推测的提交、设计稿、链接和人员安排明确区分。',
  '表达：事实不足时说明未知，使用简明中文结论。工具和服务端权限决定可执行操作，技能文本不授予额外读取、提交、派单或批准权限。',
].join('\n');

function hasScope(scope: AssistantScope, owner: string, type: string): boolean {
  return scope.owner === owner && scope.type === type && scope.contractVersion === CONTRACT_VERSION;
}

function requirePersonalScope(scope: AssistantScope): void {
  if (!hasScope(scope, 'identity', 'personal') || !personalAssistantScopeDataSchema.safeParse(scope.data).success) {
    throw new DomainError(403, 'REPORT_SCOPE_DENIED', '个人报告工具只能在当前认证用户的个人助手范围中使用');
  }
}

function requireTeamScope(scope: AssistantScope) {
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

function reportSource(report: ReportDetailView): AssistantSourceRef {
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

async function recordReportContent(context: AgentToolContext, report: ReportDetailView): Promise<void> {
  await context.recordSources([reportSource(report)]);
}

async function recordTeamReportContents(
  context: AgentToolContext,
  rows: Array<{ report: { id: string; content: { contentHash: string; revision: number; references: Array<{ id: string; available: boolean }> } } | null }>,
): Promise<void> {
  const sources = rows.flatMap(row => row.report ? [teamReportSource(row.report)] : []);
  if (sources.length) await context.recordSources(sources);
}

async function personalAvailable(scope: AssistantScope): Promise<boolean> {
  return hasScope(scope, 'identity', 'personal') && personalAssistantScopeDataSchema.safeParse(scope.data).success;
}

async function teamAvailable(reports: ReportService, actor: Actor, scope: AssistantScope): Promise<boolean> {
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
    tools: [
      {
        name: 'reports_get_context',
        contractVersion: CONTRACT_VERSION,
        action: 'read_context',
        scopes: [PERSONAL_SCOPE],
        description: '读取当前用户的报告时区、日期、可选项目和报告接收人。草稿仅本人可见，提交只能在报告页面完成。',
        inputSchema: emptyInputSchema,
        available: async (_actor, scope) => personalAvailable(scope),
        execute: async (context) => {
          requirePersonalScope(context.scope);
          await context.checkpoint();
          const result = await reports.context(context.actor);
          await context.recordSources(result.projects.map(project => ({
            owner: 'work', type: 'project', id: project.id, contractVersion: 1, data: {},
          })));
          await context.checkpoint();
          return result;
        },
      },
      {
        name: 'reports_list_my_reports',
        contractVersion: CONTRACT_VERSION,
        action: 'list_personal_reports',
        scopes: [PERSONAL_SCOPE],
        description: '分页读取当前认证用户的日报、周报和月报；未提交不表示没有工作。',
        inputSchema: listMyReportsInputSchema,
        available: async (_actor, scope) => personalAvailable(scope),
        execute: async (context, input) => {
          requirePersonalScope(context.scope);
          const parsed = input as z.infer<typeof listMyReportsInputSchema>;
          await context.checkpoint();
          const result = await reports.listMine(context.actor, { ...parsed, page: parsed.page ?? 1, pageSize: 20 });
          await context.checkpoint();
          return result;
        },
      },
      {
        name: 'reports_read_my_report',
        contractVersion: CONTRACT_VERSION,
        action: 'read_personal_report',
        scopes: [PERSONAL_SCOPE],
        description: '读取本人的报告、草稿版本和可用成果引用；草稿不能说成已提交。',
        inputSchema: reportIdInputSchema,
        available: async (_actor, scope) => personalAvailable(scope),
        execute: async (context, input) => {
          requirePersonalScope(context.scope);
          const { reportId } = input as z.infer<typeof reportIdInputSchema>;
          await context.checkpoint();
          const report = await reports.getReport(context.actor, reportId);
          if (report.authorId !== context.actor.personId) {
            throw new DomainError(403, 'REPORT_SCOPE_DENIED', '个人助手只能读取本人的报告');
          }
          await recordReportContent(context, report);
          await context.checkpoint();
          return report;
        },
      },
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
      {
        name: 'reports_get_team_context',
        contractVersion: CONTRACT_VERSION,
        action: 'read_team_context',
        scopes: [TEAM_SCOPE],
        description: '读取本次固定的团队、报告类型、归一化周期和人员过滤；工具不能更换范围。',
        inputSchema: emptyInputSchema,
        available: (actor, scope) => teamAvailable(reports, actor, scope),
        execute: async (context) => {
          const scope = requireTeamScope(context.scope);
          await context.checkpoint();
          await reports.requireTeamReader(context.actor, scope.teamId);
          const { timezone, today } = await reports.context(context.actor);
          await context.checkpoint();
          return {
            scope: {
              owner: 'reports',
              type: 'team',
              contractVersion: CONTRACT_VERSION,
              data: { ...scope, personId: scope.personId ?? null },
            },
            timezone,
            today,
          };
        },
      },
      {
        name: 'reports_list_team_reports',
        contractVersion: CONTRACT_VERSION,
        action: 'list_team_reports',
        scopes: [TEAM_SCOPE],
        description: '分页读取固定团队、周期和人员范围内的已提交报告正文与提交状态；不读取任何草稿。',
        inputSchema: listTeamReportsInputSchema,
        available: (actor, scope) => teamAvailable(reports, actor, scope),
        execute: async (context, input) => {
          const scope = requireTeamScope(context.scope);
          const { page } = input as z.infer<typeof listTeamReportsInputSchema>;
          await context.checkpoint();
          const result = await reports.listTeam(context.actor, {
            teamId: scope.teamId,
            kind: scope.reportKind,
            date: scope.date,
            ...(scope.personId ? { personId: scope.personId } : {}),
            page,
            pageSize: MAX_TEAM_REPORTS,
          });
          await recordTeamReportContents(context, result.rows);
          await context.checkpoint();
          return result;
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
      {
        name: 'reports_read_team_report',
        contractVersion: CONTRACT_VERSION,
        action: 'read_team_report',
        scopes: [TEAM_SCOPE],
        description: '读取固定分析范围内的一份已提交报告；不能读取草稿、其他周期、其他团队或范围外人员。',
        inputSchema: reportIdInputSchema,
        available: (actor, scope) => teamAvailable(reports, actor, scope),
        execute: async (context, input) => {
          const scope = requireTeamScope(context.scope);
          const { reportId } = input as z.infer<typeof reportIdInputSchema>;
          await context.checkpoint();
          const report = await reports.getReport(context.actor, reportId);
          if (report.legacy || report.status !== 'submitted' || report.kind !== scope.reportKind
            || report.periodStart !== scope.date || (scope.personId && scope.personId !== report.authorId)) {
            throw new DomainError(403, 'REPORT_SCOPE_DENIED', '报告不属于本次固定分析范围');
          }
          const result = await reports.listTeam(context.actor, {
            teamId: scope.teamId,
            kind: scope.reportKind,
            date: scope.date,
            personId: report.authorId,
            page: 1,
            pageSize: MAX_TEAM_REPORTS,
          });
          const row = result.rows.find(candidate => candidate.report?.id === reportId);
          if (!row?.report) {
            throw new DomainError(403, 'REPORT_SCOPE_DENIED', '报告不属于当前团队的授权范围');
          }
          await recordTeamReportContents(context, [row]);
          await context.checkpoint();
          return row.report;
        },
      },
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
