import { reportNudgeSchema } from '@yfp/contracts';
import { z } from 'zod';
import type { CommandDefinition } from './commands.js';
import { DomainError } from './errors.js';
import type { ReportNotificationService } from './report-notifications.js';
import type { ReportService } from './reports.js';

export const nudgeReportsCommandInput = z.object({ teamId: z.uuid(), nudge: reportNudgeSchema }).strict();

const kindNames = { daily: '日报', weekly: '周报', monthly: '月报' } as const;

/** Report commands the Agent may prepare; chasing people sends them messages, so it always needs confirmation. */
export function createReportCommands(reports: ReportService, notifications: ReportNotificationService): CommandDefinition[] {
  const nudge: CommandDefinition<z.output<typeof nudgeReportsCommandInput>, { queued: number; skipped: number }> = {
    name: 'reports.nudge',
    owner: 'reports',
    risk: 'confirm',
    input: nudgeReportsCommandInput,
    async preview(actor, input) {
      const view = await reports.listTeam(actor, { teamId: input.teamId, kind: input.nudge.kind, date: input.nudge.date, page: 1, pageSize: 50 });
      const names = view.rows.filter(row => input.nudge.personIds.includes(row.person.id) && row.required && row.status !== 'submitted').map(row => row.person.name);
      if (names.length === 0) throw new DomainError(409, 'NOTHING_TO_NUDGE', '所选人员都已提交或无需提交');
      return {
        subject: { owner: 'reports', type: 'team', id: input.teamId, contractVersion: 1 },
        summary: `催交${view.teamName} ${input.nudge.date} 的${kindNames[input.nudge.kind]}：${names.slice(0, 10).join('、')}${names.length > 10 ? ` 等 ${names.length} 人` : ''}`,
      };
    },
    async execute(actor, input) {
      const result = await notifications.nudge(actor, input.teamId, input.nudge);
      return {
        result,
        subject: { owner: 'reports', type: 'team', id: input.teamId, contractVersion: 1 },
        summary: `已催交 ${result.queued} 人${result.skipped > 0 ? `，跳过 ${result.skipped} 人` : ''}`,
      };
    },
  };
  return [nudge];
}
