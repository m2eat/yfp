import type { Actor, IssueKind, IssuePriority, IssueSeverity, IssueView, ReportKind, ReportReference, ReportSections, TeamReportQuery, TeamReportRow } from '@yfp/contracts';
import type { Runtime } from '@yfp/database';
import { z } from 'zod';
import type { AccessService } from './access.js';
import { DomainError } from './errors.js';
import { buildXlsx } from './office-write.js';
import type { ReportService } from './reports.js';
import { tenantTransaction } from './tenant-transaction.js';
import type { WorkService } from './work.js';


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
        mode: 'project', status: [], page, pageSize: 100,
      });
      items.push(...result.items);
      if (items.length >= result.total || result.items.length === 0) break;
    }
    const header = ['编号', '父项编号', '标题', '类型', '严重程度', '状态', '优先级', '执行人', '模块', '里程碑', '标签', '估算工时', '目标日期', '承诺完成', '创建时间', '完成时间'];
    const rows = items.map(issue => [
      issue.key, issue.parent?.key ?? '', issue.title, issue.kindLabel, issue.severityLabel ?? '', issue.statusName, issue.priorityLabel, issue.assignee?.name ?? '',
      issue.moduleId ? moduleNames.get(issue.moduleId) ?? '' : '', issue.milestoneId ? milestoneNames.get(issue.milestoneId) ?? '' : '',
      issue.labels.join('、'), issue.estimateHours ?? '', issue.targetDate ?? '', issue.committedDueAt ?? '', issue.createdAt, issue.actualCompletedAt ?? '',
    ]);
    const csv = '﻿' + [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
    return { filename: `${authorization.project.name}-工作项-${new Date().toISOString().slice(0, 10)}.csv`, csv };
  }
}

const reportKindLabels: Record<ReportKind, string> = { daily: '日报', weekly: '周报', monthly: '月报' };
/** Section headings as the report page shows them for each kind. */
const reportSectionLabels: Array<[keyof ReportSections, Record<ReportKind, string>]> = [
  ['progress', { daily: '今日推进', weekly: '本周目标与进展', monthly: '阶段目标与进展' }],
  ['outcomes', { daily: '今日产出', weekly: '关键交付与结果', monthly: '关键交付与里程碑' }],
  ['blockers', { daily: '阻塞与需要协助', weekly: '阻塞与需要协助', monthly: '持续风险与协作诉求' }],
  ['next', { daily: '下一步', weekly: '下周计划', monthly: '下月计划' }],
  ['changes', { daily: '变更与风险', weekly: '目标偏差与原因', monthly: '偏差与改进结果' }],
];
const submissionStatusLabels: Record<TeamReportRow['status'], string> = { submitted: '已提交', pending: '待提交', overdue: '已逾期', not_required: '无需提交' };
const referenceKindLabels: Record<ReportReference['kind'], string> = {
  task: '工作项', commit: '代码提交', design: '设计', prototype: '原型', document: '文档', link: '链接', attachment: '附件',
};
const TEAM_EXPORT_PAGE_SIZE = 50;
const TEAM_EXPORT_MAX_PAGES = 20;

/** `YYYY-MM-DD HH:mm` in the tenant's timezone. */
function localDateTime(value: string | null, timezone: string): string {
  if (!value) return '';
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(value)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

export type TeamReportExportQuery = Omit<TeamReportQuery, 'page' | 'pageSize'>;

/** Exports of a team's reports: what the team view shows the person, for holders of `data.export`. */
export class ReportExportService {
  constructor(private readonly reports: ReportService, private readonly access: AccessService) {}

  /**
   * One period of a team as an Excel workbook: a row per member (status and the submitted text),
   * and a sheet of the cited outcomes. Drafts never appear, as in the team view.
   */
  async teamReportsXlsx(actor: Actor, query: TeamReportExportQuery): Promise<{ filename: string; content: Buffer }> {
    if (!await this.access.hasCapability(actor, 'data.export')) {
      throw new DomainError(403, 'CAPABILITY_REQUIRED', '需要“导出数据”能力，请联系管理员');
    }
    const first = await this.reports.listTeam(actor, { ...query, page: 1, pageSize: TEAM_EXPORT_PAGE_SIZE });
    const rows = [...first.rows];
    for (let page = 2; rows.length < first.total && page <= TEAM_EXPORT_MAX_PAGES; page += 1) {
      const next = await this.reports.listTeam(actor, { ...query, page, pageSize: TEAM_EXPORT_PAGE_SIZE });
      if (next.rows.length === 0) break;
      rows.push(...next.rows);
    }
    const { kind, timezone } = first;
    const sections = reportSectionLabels.map(([key, labels]) => [key, labels[kind]] as const);
    const reportRows = rows.map(row => {
      const report = row.report;
      return [
        row.person.name, submissionStatusLabels[row.status], localDateTime(row.deadlineAt, timezone),
        localDateTime(report?.submittedAt ?? null, timezone), report ? report.late ? '是' : '否' : '', report?.currentRevision ?? null,
        report?.projects.map(project => project.name).join('、') ?? '',
        ...sections.map(([key]) => report?.content.sections[key] ?? ''),
        report?.content.references.map(reference => reference.url ? `${reference.title}（${reference.url}）` : reference.title).join('\n') ?? '',
      ];
    });
    const referenceRows = rows.flatMap(row => (row.report?.content.references ?? []).map(reference => [
      row.person.name, referenceKindLabels[reference.kind], reference.title, reference.url ?? '', reference.summary ?? '',
    ]));
    // The period's end is exclusive; name the last day it covers, as the report page does.
    const lastDay = new Date(`${first.periodEnd}T00:00:00Z`);
    lastDay.setUTCDate(lastDay.getUTCDate() - 1);
    const period = kind === 'daily' ? first.periodStart : `${first.periodStart}至${lastDay.toISOString().slice(0, 10)}`;
    const title = `${first.teamName}-${reportKindLabels[kind]}-${period}`;
    const content = buildXlsx(title, [
      {
        name: reportKindLabels[kind],
        columns: ['成员', '状态', '截止时间', '提交时间', '逾期提交', '修订版本', '关联项目', ...sections.map(([, label]) => label), '成果引用'],
        rows: reportRows,
      },
      { name: '成果引用', columns: ['成员', '类型', '标题', '链接', '摘要'], rows: referenceRows },
    ]);
    return { filename: `${title.replace(/[\\/:*?"<>|]/g, '_')}.xlsx`, content };
  }
}

/** Rows of a CSV text (RFC 4180 quoting, CRLF or LF, optional BOM); blank lines are dropped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const source = text.replace(/^﻿/, '');
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1;
      row.push(cell); cell = '';
      if (row.some(value => value.trim() !== '')) rows.push(row);
      row = [];
    } else cell += char;
  }
  row.push(cell);
  if (row.some(value => value.trim() !== '')) rows.push(row);
  return rows;
}

export const issueImportInputSchema = z.object({ csv: z.string().min(1).max(2_000_000), dryRun: z.boolean().default(true) }).strict();
export type IssueImportRow = {
  line: number; title: string; kind: IssueKind; severity: IssueSeverity | null; priority: IssuePriority; labels: string[];
  estimateHours: number | null; targetDate: string | null; moduleName: string | null; milestoneName: string | null;
  /** The parent's key as written: a row of the same file (by its 编号) or an item already in the project. */
  parentKey: string | null; errors: string[];
};
export type IssueImportResult = { rows: IssueImportRow[]; valid: number; invalid: number; created: number; ignoredColumns: string[] };

const MAX_IMPORT_ROWS = 500;
const severityValues: Record<string, IssueSeverity> = {
  致命: 'blocker', blocker: 'blocker', 严重: 'critical', critical: 'critical', 一般: 'major', major: 'major', 轻微: 'minor', minor: 'minor',
};
const kindValues: Record<string, IssueKind> = {
  需求: 'feature', feature: 'feature', 任务: 'task', task: 'task', 缺陷: 'bug', 问题: 'bug', issue: 'bug', bug: 'bug',
};
/** Current labels and values, plus the three-level names used before (`普通`, `normal`). */
const priorityValues: Record<string, IssuePriority> = {
  紧急: 'urgent', urgent: 'urgent', 高: 'high', high: 'high', 中: 'medium', medium: 'medium', 普通: 'medium', normal: 'medium',
  低: 'low', low: 'low', 无: 'none', none: 'none',
};
const importColumns = ['标题', '描述', '验收标准', '类型', '严重程度', '优先级', '标签', '估算工时', '目标日期', '模块', '里程碑', '父项编号'] as const;
const MAX_TREE_LEVELS = 3;

/** Reverses the export's formula guard so an exported file imports unchanged. */
function unguard(value: string): string {
  return /^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value;
}

export class IssueImportService {
  constructor(private readonly runtime: Runtime, private readonly work: WorkService) {}

  /**
   * Checks every row, and unless `dryRun`, creates them all in one transaction; any invalid row stops the import.
   * Columns follow the export (编号, 状态 and other read-only columns are ignored); the project lead imports.
   */
  async importIssues(actor: Actor, projectId: string, input: z.input<typeof issueImportInputSchema>): Promise<IssueImportResult> {
    const { csv, dryRun } = issueImportInputSchema.parse(input);
    await this.work.requireWritableProject(actor, projectId, true);
    const [header, ...body] = parseCsv(csv);
    if (!header) throw new DomainError(400, 'IMPORT_EMPTY', '文件为空');
    const names = header.map(name => name.trim());
    if (!names.includes('标题')) throw new DomainError(400, 'IMPORT_HEADER', '第一行必须是表头，且包含“标题”列');
    if (body.length > MAX_IMPORT_ROWS) throw new DomainError(400, 'IMPORT_TOO_LARGE', `一次最多导入 ${MAX_IMPORT_ROWS} 行`);
    const column = (row: string[], name: typeof importColumns[number]) => {
      const index = names.indexOf(name);
      return index < 0 ? '' : unguard((row[index] ?? '').trim());
    };
    const [modules, milestones, scenario, workflow, library] = await Promise.all([
      this.work.listModules(actor, projectId), this.work.listMilestones(actor, projectId), this.work.getScenario(actor, projectId),
      this.work.getWorkflow(actor, projectId), this.work.getLabelLibrary(actor, projectId),
    ]);
    const activeLabels = new Set(library.labels.filter(label => !label.archived).map(label => label.name.toLowerCase()));
    const archivedLabels = new Set(library.labels.filter(label => label.archived).map(label => label.name.toLowerCase()));
    // The project's own names for the levels are accepted too.
    const projectPriorityValues: Record<string, IssuePriority> = {
      ...priorityValues, ...Object.fromEntries(workflow.priorities.map(level => [level.label.toLowerCase(), level.level])),
    };
    const disabledPriorities = new Set(workflow.priorities.filter(level => !level.enabled).map(level => level.level));
    const projectKindValues: Record<string, IssueKind> = {
      ...kindValues, ...Object.fromEntries(workflow.kinds.map(kind => [kind.label.toLowerCase(), kind.kind])),
    };
    const disabledKinds = new Set(workflow.kinds.filter(kind => !kind.enabled).map(kind => kind.kind));
    const projectSeverityValues: Record<string, IssueSeverity> = {
      ...severityValues, ...Object.fromEntries(workflow.severities.map(level => [level.label.toLowerCase(), level.level])),
    };
    const moduleIds = new Map(modules.filter(module => !module.archived).map(module => [module.name, module.id]));
    const milestoneIds = new Map(milestones.map(milestone => [milestone.name, milestone.id]));
    const rows: Array<IssueImportRow & { body: string; acceptance: string }> = body.map((row, index) => {
      const errors: string[] = [];
      const title = column(row, '标题');
      if (!title) errors.push('标题为空');
      if (title.length > 200) errors.push('标题超过 200 字');
      const kindText = column(row, '类型');
      const kind = kindText ? projectKindValues[kindText.toLowerCase()] : 'feature';
      if (!kind) errors.push(`类型“${kindText}”应为需求、任务或缺陷`);
      else if (disabledKinds.has(kind)) errors.push(`类型“${kindText}”在该项目中已停用`);
      const severityText = column(row, '严重程度');
      const severity = severityText ? projectSeverityValues[severityText.toLowerCase()] : undefined;
      if (severityText && !severity) errors.push(`严重程度“${severityText}”应为致命、严重、一般或轻微`);
      else if (severity && kind && kind !== 'bug') errors.push('只有缺陷有严重程度');
      const priorityText = column(row, '优先级');
      const priority = priorityText ? projectPriorityValues[priorityText.toLowerCase()] : 'medium';
      if (!priority) errors.push(`优先级“${priorityText}”应为紧急、高、中、低或无`);
      else if (disabledPriorities.has(priority)) errors.push(`优先级“${priorityText}”在该项目中已停用`);
      const hoursText = column(row, '估算工时');
      const estimateHours = hoursText ? Number(hoursText) : null;
      if (estimateHours !== null && !(Number.isFinite(estimateHours) && estimateHours > 0 && estimateHours <= 10_000)) errors.push(`估算工时“${hoursText}”不是正数`);
      const targetDate = column(row, '目标日期') || null;
      if (targetDate && (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate) || Number.isNaN(Date.parse(`${targetDate}T00:00:00Z`)))) errors.push(`目标日期“${targetDate}”应为 YYYY-MM-DD`);
      const moduleName = column(row, '模块') || null;
      if (moduleName && !moduleIds.has(moduleName)) errors.push(`模块“${moduleName}”不存在`);
      const milestoneName = column(row, '里程碑') || null;
      if (milestoneName && !milestoneIds.has(milestoneName)) errors.push(`里程碑“${milestoneName}”不存在`);
      const labels = [...new Set(column(row, '标签').split(/[、，,;；]/).map(label => label.trim()).filter(Boolean))];
      if (labels.length > 20 || labels.some(label => label.length > 30)) errors.push('标签最多 20 个，每个不超过 30 字');
      for (const label of labels) {
        const key = label.toLowerCase();
        if (activeLabels.has(key)) continue;
        if (archivedLabels.has(key)) errors.push(`标签“${label}”已停用`);
        else if (!library.freeLabels) errors.push(`标签“${label}”不在标签库中`);
      }
      return {
        line: index + 2, title, kind: kind ?? 'feature', severity: kind === 'bug' ? severity ?? 'major' : null, priority: priority ?? 'medium', labels, estimateHours: errors.length ? null : estimateHours,
        targetDate, moduleName, milestoneName, parentKey: column(row, '父项编号') || null, errors, body: column(row, '描述'), acceptance: column(row, '验收标准'),
      };
    });
    // A parent is a row of this file when one carries that 编号 (an export imports with its tree), else an item already in the project.
    const keyIndex = names.indexOf('编号');
    const fileRows = new Map<string, number>();
    if (keyIndex >= 0) body.forEach((row, index) => { const key = unguard((row[keyIndex] ?? '').trim()).toUpperCase(); if (key && !fileRows.has(key)) fileRows.set(key, index); });
    const existing = await this.work.issueLevelsByKey(actor, projectId, rows.flatMap(row => row.parentKey && !fileRows.has(row.parentKey.toUpperCase()) ? [row.parentKey] : []));
    const parents = rows.map((row): { row: number } | { issueId: string; level: number } | null => {
      if (!row.parentKey) return null;
      const key = row.parentKey.toUpperCase();
      const inFile = fileRows.get(key);
      if (inFile !== undefined) return { row: inFile };
      const found = existing.get(key);
      if (found) return { issueId: found.id, level: found.level };
      row.errors.push(`父项“${row.parentKey}”不在本文件中，也不是该项目已有的工作项`);
      return null;
    });
    const levels = new Map<number, number | null>();
    const levelOf = (index: number, seen: Set<number>): number | null => {
      if (levels.has(index)) return levels.get(index)!;
      const parent = parents[index];
      let level: number | null = 1;
      if (parent && 'row' in parent) {
        if (seen.has(index)) return null;
        seen.add(index);
        const above = levelOf(parent.row, seen);
        level = above === null ? null : above + 1;
      } else if (parent) level = parent.level + 1;
      levels.set(index, level);
      return level;
    };
    rows.forEach((row, index) => {
      const level = levelOf(index, new Set());
      if (level === null) row.errors.push('父项编号形成了循环');
      else if (level > MAX_TREE_LEVELS) row.errors.push(`父子最多 ${MAX_TREE_LEVELS} 层，这一行会在第 ${level} 层`);
    });
    const invalid = rows.filter(row => row.errors.length > 0).length;
    const result = {
      rows: rows.map(({ body: _body, acceptance: _acceptance, ...row }) => row),
      valid: rows.length - invalid, invalid, created: 0,
      ignoredColumns: names.filter(name => name && !(importColumns as readonly string[]).includes(name)),
    };
    if (dryRun || invalid > 0 || rows.length === 0) return result;
    // All or nothing: nested service transactions reuse this one.
    await tenantTransaction(this.runtime, actor, 'work', 'work.import_issues', async () => {
      // Parents first: a row is created once the row it hangs under exists.
      const created = new Map<number, string>();
      const order = rows.map((_row, index) => index).sort((left, right) => levels.get(left)! - levels.get(right)! || left - right);
      for (const index of order) {
        const row = rows[index]!;
        const parent = parents[index];
        const issue = await this.work.createIssue(actor, projectId, {
          parentId: parent ? 'row' in parent ? created.get(parent.row)! : parent.issueId : null,
          title: row.title, body: row.body, acceptance: row.acceptance, kind: row.kind, ...(row.severity ? { severity: row.severity } : {}), priority: row.priority, labels: row.labels,
          estimateHours: row.estimateHours, targetDate: row.targetDate,
          moduleId: row.moduleName ? moduleIds.get(row.moduleName)! : null,
          milestoneId: row.milestoneName ? milestoneIds.get(row.milestoneName)! : null,
          scenarioVersion: scenario.version,
        });
        created.set(index, issue.id);
      }
    });
    return { ...result, created: rows.length };
  }
}
