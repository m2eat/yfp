import type { Actor, IssueView } from '@yfp/contracts';
import type { AccessService } from './access.js';
import { DomainError } from './errors.js';
import type { WorkService } from './work.js';

const statusNames: Record<IssueView['status'], string> = {
  triage: '待分诊', backlog: '待办', planned: '已计划', active: '进行中', review: '审核中', done: '已完成', cancelled: '已取消',
};
const priorityNames = { low: '低', normal: '中', high: '高' } as const;
const kindNames = { feature: '需求', issue: '缺陷' } as const;

/** One CSV cell: quoted when needed, and guarded against spreadsheet formula injection. */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Exports of business data, limited to what the person can already see and to holders of `data.export`. */
export class DataExportService {
  constructor(private readonly work: WorkService, private readonly access: AccessService) {}

  /** Work items of a project the person can see, as UTF-8 CSV with a BOM so spreadsheet apps read Chinese text. */
  async projectIssuesCsv(actor: Actor, projectId: string): Promise<{ filename: string; csv: string }> {
    if (!await this.access.hasCapability(actor, 'data.export')) {
      throw new DomainError(403, 'CAPABILITY_REQUIRED', '需要“导出数据”能力，请联系管理员');
    }
    const authorization = await this.work.requireProject(actor, projectId);
    const [modules, milestones] = await Promise.all([this.work.listModules(actor, projectId), this.work.listMilestones(actor, projectId)]);
    const moduleNames = new Map(modules.map(module => [module.id, module.name]));
    const milestoneNames = new Map(milestones.map(milestone => [milestone.id, milestone.name]));
    const items: IssueView[] = [];
    for (let page = 1; page <= 100; page += 1) {
      const result = await this.work.queryIssues(actor, projectId, {
        mode: authorization.membership.role === 'manager' ? 'project' : 'personal', status: [], page, pageSize: 100,
      });
      items.push(...result.items);
      if (items.length >= result.total || result.items.length === 0) break;
    }
    const header = ['编号', '标题', '类型', '状态', '优先级', '执行人', '模块', '里程碑', '标签', '估算工时', '目标日期', '承诺完成', '创建时间', '完成时间'];
    const rows = items.map(issue => [
      issue.key, issue.title, kindNames[issue.kind], statusNames[issue.status], priorityNames[issue.priority], issue.assignee?.name ?? '',
      issue.moduleId ? moduleNames.get(issue.moduleId) ?? '' : '', issue.milestoneId ? milestoneNames.get(issue.milestoneId) ?? '' : '',
      issue.labels.join('、'), issue.estimateHours ?? '', issue.targetDate ?? '', issue.committedDueAt ?? '', issue.createdAt, issue.actualCompletedAt ?? '',
    ]);
    const csv = '﻿' + [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
    return { filename: `${authorization.project.name}-工作项-${new Date().toISOString().slice(0, 10)}.csv`, csv };
  }
}
