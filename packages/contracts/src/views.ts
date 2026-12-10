import { z } from 'zod';
import { swimlanes, type Swimlane } from './board-preferences.js';
import { issueKinds, issueSeverities, type IssueKind, type IssueSeverity } from './issue-kinds.js';
import { issuePriorities, type IssuePriority } from './priorities.js';
import type { IssueView } from './index.js';

// Kept here rather than imported from the index, which loads this module first.
const viewStages = ['triage', 'backlog', 'planned', 'active', 'review', 'done', 'cancelled'] as const;
type ViewStage = typeof viewStages[number];
export const openViewStages = ['triage', 'backlog', 'planned', 'active', 'review'] as const satisfies readonly ViewStage[];
const uuid = z.uuid();
const date = z.iso.date();
/** A person, or `me` for whoever runs the view. */
const personRefSchema = z.union([z.literal('me'), uuid]);

export const viewDateFields = ['created', 'updated', 'target', 'committed', 'planned'] as const;
export type ViewDateField = typeof viewDateFields[number];
export const viewDateFieldLabels: Record<ViewDateField, string> = {
  created: '创建时间', updated: '更新时间', target: '目标日期', committed: '承诺截止', planned: '计划排期',
};
export const viewSorts = ['created', 'updated', 'manual', 'priority', 'due'] as const;
export type ViewSort = typeof viewSorts[number];
export const viewSortLabels: Record<ViewSort, string> = {
  created: '最新创建', updated: '最近更新', manual: '手动排序', priority: '优先级从高到低', due: '截止日期从早到晚',
};
export const viewGroups = ['none', 'stage', 'assignee', 'handler', 'priority', 'kind', 'module', 'milestone', 'project'] as const;
export type ViewGroup = typeof viewGroups[number];
export const viewGroupLabels: Record<ViewGroup, string> = {
  none: '不分组', stage: '阶段', assignee: '负责人', handler: '当前处理人', priority: '优先级', kind: '类型', module: '模块', milestone: '里程碑', project: '项目',
};

/** A date range on one date of the work item; either end may be open, and with both open the item only needs to have that date. Dates are inclusive. */
export const viewDateRangeSchema = z.object({
  field: z.enum(viewDateFields).describe('created 创建时间、updated 更新时间、target 目标日期、committed 承诺截止、planned 计划排期（与区间有交集）'),
  from: date.nullable().default(null),
  to: date.nullable().default(null),
}).strict().refine(range => !range.from || !range.to || range.from <= range.to, '日期范围的结束日期不能早于开始日期');

/**
 * What a view selects and how it orders the result. The same filters as the work item page; an empty or null field
 * does not filter. All fields combine with AND.
 */
export const viewQuerySchema = z.object({
  stages: z.array(z.enum(viewStages)).max(7).default([]).describe('阶段；未结束 = triage、backlog、planned、active、review'),
  statusIds: z.array(uuid).max(50).default([]).describe('项目内的具体状态 ID'),
  kind: z.enum(issueKinds).nullable().default(null).describe('feature 需求、task 任务、bug 缺陷'),
  priority: z.enum(issuePriorities).nullable().default(null).describe('urgent 紧急（P0）、high 高、medium 中、low 低、none 无'),
  severity: z.enum(issueSeverities).nullable().default(null).describe('仅缺陷：blocker 致命、critical 严重、major 一般、minor 轻微'),
  assigneeId: personRefSchema.nullable().default(null).describe('负责人；me 表示查看视图的人'),
  handlerId: personRefSchema.nullable().default(null).describe('当前处理人；me 表示查看视图的人'),
  creatorId: personRefSchema.nullable().default(null).describe('创建人；me 表示查看视图的人'),
  assignmentStatus: z.enum(['pending_ack', 'accepted', 'conflict']).nullable().default(null),
  label: z.string().trim().min(1).max(30).nullable().default(null),
  labelGroup: z.string().trim().min(1).max(20).nullable().default(null),
  moduleId: uuid.nullable().default(null),
  milestoneId: uuid.nullable().default(null),
  parentId: uuid.nullable().default(null).describe('只看该工作项的直接子项'),
  hasChildren: z.boolean().nullable().default(null),
  date: viewDateRangeSchema.nullable().default(null),
  search: z.string().trim().max(200).default('').describe('标题、说明或编号中的关键词'),
  overdue: z.boolean().default(false).describe('只看承诺截止已过且未结束的'),
  groupBy: z.enum(viewGroups).default('none'),
  sort: z.enum(viewSorts).default('created'),
}).strict();
export type ViewQuery = z.output<typeof viewQuerySchema>;
export type ViewQueryInput = z.input<typeof viewQuerySchema>;

export const viewModes = ['list', 'board', 'gantt'] as const;
export type ViewMode = typeof viewModes[number];
export const viewColumns = ['kind', 'status', 'priority', 'severity', 'assignee', 'handler', 'due', 'module', 'milestone', 'labels', 'estimate', 'project', 'updated'] as const;
export type ViewColumn = typeof viewColumns[number];
export const viewColumnLabels: Record<ViewColumn, string> = {
  kind: '类型', status: '状态', priority: '优先级', severity: '严重程度', assignee: '负责人', handler: '当前处理人', due: '截止',
  module: '模块', milestone: '里程碑', labels: '标签', estimate: '估算', project: '所属项目', updated: '更新时间',
};
export const defaultViewColumns: ViewColumn[] = ['kind', 'status', 'assignee', 'due', 'priority'];

export const viewDisplaySchema = z.object({
  mode: z.enum(viewModes).default('list'),
  columns: z.array(z.enum(viewColumns)).max(viewColumns.length).default(defaultViewColumns)
    .refine(columns => new Set(columns).size === columns.length, '列不能重复'),
  /** Board rows; null follows the viewer's own board setting. */
  swimlane: z.enum(swimlanes).nullable().default(null),
  /** List only: children right after their parent. */
  nested: z.boolean().default(false),
}).strict();
export type ViewDisplay = z.output<typeof viewDisplaySchema>;

export const viewSourceSchema = z.object({
  projectIds: z.array(uuid).min(1).max(50).refine(ids => new Set(ids).size === ids.length, '项目不能重复'),
  /** Also the child projects of each, those the viewer is a member of. */
  includeChildren: z.boolean().default(false),
}).strict();
export type ViewSource = z.output<typeof viewSourceSchema>;

export const VIEW_FIXED_ISSUE_LIMIT = 500;
const viewName = z.string().trim().min(1).max(60);
const viewDescription = z.string().trim().max(500);

/** A new view. A project view belongs to its project and reads only that project. */
export const viewSaveInputSchema = z.object({
  scope: z.enum(['project', 'personal']),
  /** The project of a project view; must be the view's only source project. */
  projectId: uuid.nullable().default(null),
  name: viewName,
  description: viewDescription.default(''),
  kind: z.enum(['condition', 'fixed']).default('condition'),
  source: viewSourceSchema,
  query: viewQuerySchema.default(() => viewQuerySchema.parse({})),
  display: viewDisplaySchema.default(() => viewDisplaySchema.parse({})),
  fixedIssueIds: z.array(uuid).max(VIEW_FIXED_ISSUE_LIMIT).default([])
    .refine(ids => new Set(ids).size === ids.length, '固定视图中的工作项不能重复'),
  pinned: z.boolean().default(false),
}).strict()
  .refine(input => input.scope === 'personal' ? input.projectId === null : input.projectId !== null, '项目视图需要指定项目，个人视图不能指定项目')
  .refine(input => input.scope === 'personal' || (input.source.projectIds.length === 1 && input.source.projectIds[0] === input.projectId), '项目视图只能读取它所在的项目')
  .refine(input => input.kind === 'fixed' || input.fixedIssueIds.length === 0, '只有固定视图可以列出工作项');
export type ViewSaveInput = z.input<typeof viewSaveInputSchema>;

export const viewUpdateInputSchema = z.object({
  version: z.number().int().positive(),
  name: viewName.optional(),
  description: viewDescription.optional(),
  source: viewSourceSchema.optional(),
  query: viewQuerySchema.optional(),
  display: viewDisplaySchema.optional(),
  fixedIssueIds: z.array(uuid).max(VIEW_FIXED_ISSUE_LIMIT).refine(ids => new Set(ids).size === ids.length, '固定视图中的工作项不能重复').optional(),
}).strict().refine(input => Object.keys(input).length > 1, '请至少修改一项');
export type ViewUpdateInput = z.input<typeof viewUpdateInputSchema>;

/** Pins or unpins a view; `rank` places it among the pinned ones (smaller first). */
export const viewPinInputSchema = z.object({
  version: z.number().int().positive(),
  pinned: z.boolean(),
  rank: z.number().int().min(0).max(1_000_000).optional(),
}).strict();
export type ViewPinInput = z.input<typeof viewPinInputSchema>;
export const viewDeleteInputSchema = z.object({ version: z.number().int().positive() }).strict();
export type ViewDeleteInput = z.input<typeof viewDeleteInputSchema>;

/** Built-in views every viewer has; they cannot be changed or deleted. */
export const presetViewKeys = ['open', 'mine', 'handling', 'terminated'] as const;
export type PresetViewKey = typeof presetViewKeys[number];
export const presetViewIdPrefix = 'preset:';
export const presetViews: Record<PresetViewKey, { name: string; description: string; query: ViewQueryInput }> = {
  open: { name: '全部未结束', description: '所有未完成、未取消的工作项', query: { stages: [...openViewStages] } },
  mine: { name: '我负责的', description: '我是负责人且未结束的工作项', query: { stages: [...openViewStages], assigneeId: 'me' } },
  handling: { name: '待我处理', description: '当前由我处理且未结束的工作项', query: { stages: [...openViewStages], handlerId: 'me' } },
  terminated: { name: '终止池', description: '已终止（已取消）的工作项，项目负责人可以把它们恢复到待规划', query: { stages: ['cancelled'], sort: 'updated' } },
};
export function presetViewKey(id: string): PresetViewKey | null {
  if (!id.startsWith(presetViewIdPrefix)) return null;
  const key = id.slice(presetViewIdPrefix.length);
  return (presetViewKeys as readonly string[]).includes(key) ? key as PresetViewKey : null;
}

export type SavedViewView = {
  /** A uuid, or `preset:<key>` for a built-in view. */
  id: string;
  scope: 'project' | 'personal';
  projectId: string | null;
  ownerId: string | null;
  ownerName: string | null;
  name: string;
  description: string;
  kind: 'condition' | 'fixed';
  source: ViewSource;
  query: ViewQuery;
  display: ViewDisplay;
  fixedIssueIds: string[];
  pinned: boolean;
  rank: number;
  preset: boolean;
  /** Whether the viewer may change, pin or delete it. */
  canEdit: boolean;
  rowVersion: number;
  createdAt: string | null;
  updatedAt: string | null;
};

export const viewListQuerySchema = z.object({
  /** Views of this project and the viewer's personal views that read it; without it, the viewer's personal views. */
  projectId: uuid.optional(),
}).strict();
export type ViewListQuery = z.input<typeof viewListQuerySchema>;

const runPaging = {
  page: z.number().int().positive().default(1),
  pageSize: z.number().int().min(1).max(100).default(50),
  schedule: z.enum(['all', 'scheduled', 'unscheduled']).default('all'),
  windowStart: date.optional(),
  windowEnd: date.optional(),
};
/** Runs a saved or built-in view (`viewId`) or an unsaved one (`source`, `query`, `nested`). */
export const viewRunInputSchema = z.union([
  z.object({
    viewId: z.string().min(1).max(80),
    /** Built-in views only: the projects to read; without it, every project the viewer can read that is not archived. */
    projectIds: z.array(uuid).min(1).max(50).optional(),
    ...runPaging,
  }).strict(),
  z.object({
    source: viewSourceSchema, query: viewQuerySchema.default(() => viewQuerySchema.parse({})), nested: z.boolean().default(false), ...runPaging,
  }).strict(),
]);
export type ViewRunInput = z.input<typeof viewRunInputSchema>;

export type ViewRunResult = {
  asOf: string;
  view: SavedViewView | null;
  total: number;
  page: number;
  pageSize: number;
  items: IssueView[];
  /** The projects read, each in full. */
  projects: Array<{ projectId: string; name: string }>;
  /** Source projects left out because the viewer may not read them now. */
  skippedProjects: Array<{ projectId: string; name: string | null; reason: 'no_access' }>;
};

// ---- Work item page URL ⇄ view query ----

/** URL keys the work item page uses for a view's query. */
export const viewQueryUrlKeys = [
  'status', 'statusId', 'kind', 'priority', 'severity', 'assignee', 'handler', 'creator', 'assignment', 'label', 'labelGroup',
  'module', 'milestone', 'parent', 'children', 'date', 'q', 'overdue', 'group', 'sort',
] as const;
/** URL keys the work item page uses for a view's display. */
export const viewDisplayUrlKeys = ['view', 'nest', 'lane', 'cols'] as const;

const urlViewModes: Record<ViewMode, string> = { list: 'table', board: 'board', gantt: 'gantt' };
const isUuid = (value: string) => uuid.safeParse(value).success;
const isDate = (value: string) => date.safeParse(value).success;

function stageParameter(stages: readonly ViewStage[]): string {
  if (stages.length === 0) return 'all';
  if (stages.length === openViewStages.length && openViewStages.every(stage => stages.includes(stage))) return 'open';
  return viewStages.filter(stage => stages.includes(stage)).join(',');
}

/** Writes a view's query (and display, when given) into the page's URL parameters, replacing earlier ones. */
export function viewQueryToSearchParams(query: ViewQuery, display?: Partial<ViewDisplay>, base?: URLSearchParams): URLSearchParams {
  const params = new URLSearchParams(base);
  for (const key of viewQueryUrlKeys) params.delete(key);
  if (display) for (const key of viewDisplayUrlKeys) params.delete(key);
  params.set('status', stageParameter(query.stages));
  if (query.statusIds.length) params.set('statusId', query.statusIds.join(','));
  if (query.kind) params.set('kind', query.kind);
  if (query.priority) params.set('priority', query.priority);
  if (query.severity) params.set('severity', query.severity);
  if (query.assigneeId) params.set('assignee', query.assigneeId);
  if (query.handlerId) params.set('handler', query.handlerId);
  if (query.creatorId) params.set('creator', query.creatorId);
  if (query.assignmentStatus) params.set('assignment', query.assignmentStatus);
  if (query.label) params.set('label', query.label);
  if (query.labelGroup) params.set('labelGroup', query.labelGroup);
  if (query.moduleId) params.set('module', query.moduleId);
  if (query.milestoneId) params.set('milestone', query.milestoneId);
  if (query.parentId) params.set('parent', query.parentId);
  if (query.hasChildren !== null) params.set('children', query.hasChildren ? '1' : '0');
  if (query.date) params.set('date', `${query.date.field}:${query.date.from ?? ''}..${query.date.to ?? ''}`);
  if (query.search) params.set('q', query.search);
  if (query.overdue) params.set('overdue', '1');
  if (query.groupBy !== 'none') params.set('group', query.groupBy);
  if (query.sort !== 'created') params.set('sort', query.sort);
  if (display?.mode) params.set('view', urlViewModes[display.mode]);
  if (display?.nested) params.set('nest', '1');
  if (display?.swimlane) params.set('lane', display.swimlane);
  if (display?.columns && !sameList(display.columns, defaultViewColumns)) params.set('cols', display.columns.join(','));
  return params;
}

function sameList<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export type ViewUrlParseResult = {
  query: ViewQuery;
  display: Partial<ViewDisplay>;
  /** URL keys whose value was not understood and was left out. */
  invalid: string[];
};

/** Reads a view's query and display from the page's URL parameters; values it does not understand are dropped and named. */
export function viewQueryFromSearchParams(params: URLSearchParams): ViewUrlParseResult {
  const invalid: string[] = [];
  const pick = <T extends string>(key: string, allowed: readonly T[]): T | null => {
    const value = params.get(key);
    if (value === null) return null;
    if ((allowed as readonly string[]).includes(value)) return value as T;
    invalid.push(key);
    return null;
  };
  const person = (key: string): string | null => {
    const value = params.get(key);
    if (value === null) return null;
    if (value === 'me' || isUuid(value)) return value;
    invalid.push(key);
    return null;
  };
  const id = (key: string): string | null => {
    const value = params.get(key);
    if (value === null) return null;
    if (isUuid(value)) return value;
    invalid.push(key);
    return null;
  };
  const text = (key: string, max: number): string | null => params.get(key)?.trim().slice(0, max) || null;
  const flag = (key: string): boolean => {
    const value = params.get(key);
    if (value !== null && value !== '1') invalid.push(key);
    return value === '1';
  };

  const rawStatus = params.get('status');
  let stages: ViewStage[] = [];
  if (rawStatus === 'open') stages = [...openViewStages];
  else if (rawStatus !== null && rawStatus !== 'all') {
    const values = rawStatus.split(',');
    if (values.every(value => (viewStages as readonly string[]).includes(value))) stages = viewStages.filter(stage => values.includes(stage));
    else invalid.push('status');
  }
  const rawStatusIds = params.get('statusId');
  const statusIds = rawStatusIds ? rawStatusIds.split(',').filter(isUuid).slice(0, 50) : [];
  if (rawStatusIds && statusIds.length !== rawStatusIds.split(',').length) invalid.push('statusId');
  const rawChildren = params.get('children');
  const hasChildren = rawChildren === '1' ? true : rawChildren === '0' ? false : null;
  if (rawChildren !== null && hasChildren === null) invalid.push('children');
  let range: ViewQuery['date'] = null;
  const rawDate = params.get('date');
  if (rawDate !== null) {
    const match = /^([a-z]+):(\d{4}-\d{2}-\d{2})?\.\.(\d{4}-\d{2}-\d{2})?$/.exec(rawDate);
    const parsed = match ? viewDateRangeSchema.safeParse({ field: match[1], from: match[2] ?? null, to: match[3] ?? null }) : null;
    if (parsed?.success && (!parsed.data.from || isDate(parsed.data.from)) && (!parsed.data.to || isDate(parsed.data.to))) range = parsed.data;
    else invalid.push('date');
  }
  const query = viewQuerySchema.parse({
    stages,
    statusIds,
    kind: pick<IssueKind>('kind', issueKinds),
    priority: pick<IssuePriority>('priority', issuePriorities),
    severity: pick<IssueSeverity>('severity', issueSeverities),
    assigneeId: person('assignee'),
    handlerId: person('handler'),
    creatorId: person('creator'),
    assignmentStatus: pick('assignment', ['pending_ack', 'accepted', 'conflict'] as const),
    label: text('label', 30),
    labelGroup: text('labelGroup', 20),
    moduleId: id('module'),
    milestoneId: id('milestone'),
    parentId: id('parent'),
    hasChildren,
    date: range,
    search: params.get('q')?.trim().slice(0, 200) ?? '',
    overdue: flag('overdue'),
    groupBy: pick<ViewGroup>('group', viewGroups) ?? 'none',
    sort: pick<ViewSort>('sort', viewSorts) ?? 'created',
  });
  const display: Partial<ViewDisplay> = {};
  const rawView = params.get('view');
  const mode = (Object.keys(urlViewModes) as ViewMode[]).find(key => urlViewModes[key] === rawView);
  if (mode) display.mode = mode;
  else if (rawView !== null) invalid.push('view');
  display.nested = flag('nest');
  const lane = pick<Swimlane>('lane', swimlanes);
  if (lane) display.swimlane = lane;
  const rawColumns = params.get('cols');
  if (rawColumns !== null) {
    const columns = rawColumns.split(',');
    if (columns.every(column => (viewColumns as readonly string[]).includes(column)) && new Set(columns).size === columns.length) display.columns = columns as ViewColumn[];
    else invalid.push('cols');
  }
  return { query, display, invalid };
}

/** A stable text form of a query, for telling whether two queries select the same work. */
export function viewQueryKey(query: ViewQueryInput): string {
  const parsed = viewQuerySchema.parse(query);
  return JSON.stringify({
    ...parsed,
    stages: viewStages.filter(stage => parsed.stages.includes(stage)),
    statusIds: [...parsed.statusIds].sort(),
  });
}

/** The work item list filters a view query stands for, with `me` read as `personId`; unset filters are left out. */
export function issueFiltersFromViewQuery(query: ViewQuery, personId: string) {
  const person = (value: string | null) => value === 'me' ? personId : value ?? undefined;
  return {
    status: [...query.stages],
    statusId: [...query.statusIds],
    ...(query.kind ? { kind: query.kind } : {}),
    ...(query.priority ? { priority: query.priority } : {}),
    ...(query.severity ? { severity: query.severity } : {}),
    ...(query.assigneeId ? { assigneeId: person(query.assigneeId) } : {}),
    ...(query.handlerId ? { handlerId: person(query.handlerId) } : {}),
    ...(query.creatorId ? { creatorId: person(query.creatorId) } : {}),
    ...(query.assignmentStatus ? { assignmentStatus: query.assignmentStatus } : {}),
    ...(query.label ? { label: query.label } : {}),
    ...(query.labelGroup ? { labelGroup: query.labelGroup } : {}),
    ...(query.moduleId ? { moduleId: query.moduleId } : {}),
    ...(query.milestoneId ? { milestoneId: query.milestoneId } : {}),
    ...(query.parentId ? { parentId: query.parentId } : {}),
    ...(query.hasChildren !== null ? { hasChildren: query.hasChildren } : {}),
    ...(query.date ? {
      dateField: query.date.field,
      ...(query.date.from ? { dateFrom: query.date.from } : {}),
      ...(query.date.to ? { dateTo: query.date.to } : {}),
    } : {}),
    ...(query.search ? { search: query.search } : {}),
    ...(query.overdue ? { overdue: true } : {}),
    sort: query.sort,
  };
}
