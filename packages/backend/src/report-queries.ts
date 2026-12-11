import { idSchema, reportKindSchema, type ReportDetailView } from '@yfp/contracts';
import { z } from 'zod';
import {
  CONTRACT_VERSION,
  emptyInputSchema,
  listMyReportsInputSchema,
  listTeamReportsInputSchema,
  MAX_TEAM_REPORTS,
  PERSONAL_SCOPE,
  personalAvailable,
  recordReportContent,
  recordTeamReportContents,
  reportIdInputSchema,
  requirePersonalScope,
  requireTeamScope,
  TEAM_SCOPE,
  teamAvailable,
} from './agent-reports.js';
import type { CommandDefinition } from './commands.js';
import { DomainError } from './errors.js';
import type { ReportService } from './reports.js';

/**
 * Reading reports as read commands (F1.4), each offered as a tool: the author's own reports in the personal scope, and
 * the submitted reports of a fixed team, kind, period and person filter in the team scope.
 */

const teamScopeInput = z.object({
  teamId: idSchema, kind: reportKindSchema, date: z.iso.date(), personId: idSchema.nullable(),
}).strict();
type TeamScopeInput = z.output<typeof teamScopeInput>;

function teamScopeOf(scope: ReturnType<typeof requireTeamScope>): TeamScopeInput {
  return { teamId: scope.teamId, kind: scope.reportKind, date: scope.date, personId: scope.personId ?? null };
}

export function createReportQueries(reports: ReportService): CommandDefinition[] {
  const context: CommandDefinition<Record<string, never>, Awaited<ReturnType<ReportService['context']>>> = {
    name: 'reports.get_context',
    owner: 'reports',
    risk: 'read',
    input: emptyInputSchema,
    execute: actor => reports.context(actor),
    tool: {
      name: 'reports_get_context',
      action: 'read_context',
      scopes: [PERSONAL_SCOPE],
      description: '读取当前用户的报告时区、日期、可选项目和报告接收人。草稿仅本人可见，提交只能在报告页面完成。',
      available: async (_actor, scope) => personalAvailable(scope),
      async bind(call) {
        requirePersonalScope(call.scope);
        await call.checkpoint();
        return {
          input: {},
          finish: async result => {
            await call.recordSources(result.projects.map(project => ({
              owner: 'work', type: 'project', id: project.id, contractVersion: 1, data: {},
            })));
            await call.checkpoint();
            return result;
          },
        };
      },
    },
  };

  const listMine: CommandDefinition<z.output<typeof listMyReportsInputSchema>, Awaited<ReturnType<ReportService['listMine']>>> = {
    name: 'reports.list_mine',
    owner: 'reports',
    risk: 'read',
    input: listMyReportsInputSchema,
    execute: (actor, input) => reports.listMine(actor, { ...input, page: input.page ?? 1, pageSize: 20 }),
    tool: {
      name: 'reports_list_my_reports',
      action: 'list_personal_reports',
      scopes: [PERSONAL_SCOPE],
      description: '分页读取当前认证用户的日报、周报和月报；未提交不表示没有工作。',
      available: async (_actor, scope) => personalAvailable(scope),
      async bind(call, input) {
        requirePersonalScope(call.scope);
        await call.checkpoint();
        return {
          input,
          finish: async result => {
            await call.checkpoint();
            return result;
          },
        };
      },
    },
  };

  const readMine: CommandDefinition<z.output<typeof reportIdInputSchema>, ReportDetailView> = {
    name: 'reports.read_mine',
    owner: 'reports',
    risk: 'read',
    input: reportIdInputSchema,
    async execute(actor, { reportId }) {
      const report = await reports.getReport(actor, reportId);
      if (report.authorId !== actor.personId) {
        throw new DomainError(403, 'REPORT_SCOPE_DENIED', '个人助手只能读取本人的报告');
      }
      return report;
    },
    tool: {
      name: 'reports_read_my_report',
      action: 'read_personal_report',
      scopes: [PERSONAL_SCOPE],
      description: '读取本人的报告、草稿版本和可用成果引用；草稿不能说成已提交。',
      available: async (_actor, scope) => personalAvailable(scope),
      async bind(call, input) {
        requirePersonalScope(call.scope);
        await call.checkpoint();
        return {
          input,
          finish: async report => {
            await recordReportContent(call, report);
            await call.checkpoint();
            return report;
          },
        };
      },
    },
  };

  const teamContext: CommandDefinition<TeamScopeInput, { timezone: string; today: string }> = {
    name: 'reports.get_team_context',
    owner: 'reports',
    risk: 'read',
    input: teamScopeInput,
    async execute(actor, input) {
      await reports.requireTeamReader(actor, input.teamId);
      const { timezone, today } = await reports.context(actor);
      return { timezone, today };
    },
    tool: {
      name: 'reports_get_team_context',
      action: 'read_team_context',
      scopes: [TEAM_SCOPE],
      description: '读取本次固定的团队、报告类型、归一化周期和人员过滤；工具不能更换范围。',
      input: emptyInputSchema,
      available: (actor, scope) => teamAvailable(reports, actor, scope),
      async bind(call) {
        const scope = requireTeamScope(call.scope);
        await call.checkpoint();
        return {
          input: teamScopeOf(scope),
          finish: async ({ timezone, today }) => {
            await call.checkpoint();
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
        };
      },
    },
  };

  const listTeamInput = teamScopeInput.extend({ page: z.number().int().positive() }).strict();
  const listTeam: CommandDefinition<z.output<typeof listTeamInput>, Awaited<ReturnType<ReportService['listTeam']>>> = {
    name: 'reports.list_team',
    owner: 'reports',
    risk: 'read',
    input: listTeamInput,
    execute: (actor, input) => reports.listTeam(actor, {
      teamId: input.teamId,
      kind: input.kind,
      date: input.date,
      ...(input.personId ? { personId: input.personId } : {}),
      page: input.page,
      pageSize: MAX_TEAM_REPORTS,
    }),
    tool: {
      name: 'reports_list_team_reports',
      bulk: true,
      action: 'list_team_reports',
      scopes: [TEAM_SCOPE],
      description: '分页读取固定团队、周期和人员范围内的已提交报告正文与提交状态；不读取任何草稿。',
      input: listTeamReportsInputSchema,
      available: (actor, scope) => teamAvailable(reports, actor, scope),
      async bind(call, { page }: z.output<typeof listTeamReportsInputSchema>) {
        const scope = requireTeamScope(call.scope);
        await call.checkpoint();
        return {
          input: { ...teamScopeOf(scope), page },
          finish: async result => {
            await recordTeamReportContents(call, result.rows);
            await call.checkpoint();
            return result;
          },
        };
      },
    },
  };

  const readTeamInput = teamScopeInput.extend({ reportId: idSchema }).strict();
  type TeamRow = Awaited<ReturnType<ReportService['listTeam']>>['rows'][number];
  const readTeam: CommandDefinition<z.output<typeof readTeamInput>, { row: TeamRow & { report: NonNullable<TeamRow['report']> } }> = {
    name: 'reports.read_team_report',
    owner: 'reports',
    risk: 'read',
    input: readTeamInput,
    async execute(actor, input) {
      const report = await reports.getReport(actor, input.reportId);
      if (report.legacy || report.status !== 'submitted' || report.kind !== input.kind
        || report.periodStart !== input.date || (input.personId && input.personId !== report.authorId)) {
        throw new DomainError(403, 'REPORT_SCOPE_DENIED', '报告不属于本次固定分析范围');
      }
      const result = await reports.listTeam(actor, {
        teamId: input.teamId,
        kind: input.kind,
        date: input.date,
        personId: report.authorId,
        page: 1,
        pageSize: MAX_TEAM_REPORTS,
      });
      const row = result.rows.find(candidate => candidate.report?.id === input.reportId);
      if (!row?.report) {
        throw new DomainError(403, 'REPORT_SCOPE_DENIED', '报告不属于当前团队的授权范围');
      }
      return { row: row as TeamRow & { report: NonNullable<TeamRow['report']> } };
    },
    tool: {
      name: 'reports_read_team_report',
      action: 'read_team_report',
      scopes: [TEAM_SCOPE],
      description: '读取固定分析范围内的一份已提交报告；不能读取草稿、其他周期、其他团队或范围外人员。',
      input: reportIdInputSchema,
      available: (actor, scope) => teamAvailable(reports, actor, scope),
      async bind(call, { reportId }: z.output<typeof reportIdInputSchema>) {
        const scope = requireTeamScope(call.scope);
        await call.checkpoint();
        return {
          input: { ...teamScopeOf(scope), reportId },
          finish: async ({ row }) => {
            await recordTeamReportContents(call, [row]);
            await call.checkpoint();
            return row.report;
          },
        };
      },
    },
  };

  return [context, listMine, readMine, teamContext, listTeam, readTeam];
}
