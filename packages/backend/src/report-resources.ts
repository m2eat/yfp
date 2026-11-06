import type { ReportService } from './reports.js';
import type { ResourceContribution } from './resource-owners.js';

export function createReportsResourceContribution(reports: ReportService): ResourceContribution {
  return {
    owner: 'reports',
    readers: [{
      type: 'report', contractVersion: 1,
      async read(actor, resource) {
        const report = await reports.getReport(actor, resource.id);
        return {
          resource, version: report.rowVersion,
          label: `${report.kind === 'daily' ? '日报' : report.kind === 'weekly' ? '周报' : '月报'} · ${report.periodStart}`,
          href: `/reports?report=${encodeURIComponent(report.id)}`,
        };
      },
    }, {
      type: 'team', contractVersion: 1,
      async read(actor, resource) {
        await reports.requireTeamReader(actor, resource.id);
        const settings = await reports.getSettings(actor, resource.id);
        return { resource, version: settings.version, label: settings.teamName, href: null };
      },
    }],
  };
}
