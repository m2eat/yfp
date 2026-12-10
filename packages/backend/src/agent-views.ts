import { z } from 'zod';
import {
  idSchema,
  personalAssistantScopeDataSchema,
  viewQuerySchema,
  viewDateFields,
  viewModes,
  workAssistantScopeDataSchema,
  type Actor,
  type AssistantScope,
  type IssueView,
  type ResourceRef,
  type SavedViewView,
  type ViewRunResult,
} from '@yfp/contracts';
import type { AgentToolContext, AgentToolDefinition } from './agent-contributions.js';
import type { CommandBus } from './commands.js';
import { DomainError } from './errors.js';
import type { ViewService } from './views.js';
import type { WorkService } from './work.js';

const CONTRACT_VERSION = 1;
const SCOPES = ['work.project', 'identity.personal'] as const;
const MAX_ITEMS = 50;

type RecordIssues = (context: AgentToolContext, issues: readonly IssueView[]) => Promise<unknown>;
type RunCommand = <T>(context: AgentToolContext, name: string, input: unknown) => Promise<{ result: T; activity: { id: string; summary: string; undoable: boolean } }>;

// Every field optional in the schema the model sees; the view service fills in the defaults.
const agentQuerySchema = viewQuerySchema.partial().extend({
  date: z.object({
    field: z.enum(viewDateFields).describe('created 创建时间、updated 更新时间、target 目标日期、committed 承诺截止、planned 计划排期'),
    from: z.iso.date().optional(), to: z.iso.date().optional(),
  }).strict().optional().describe('日期范围，两端含当天，可只给一端'),
});
const saveInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(500).optional(),
  scope: z.enum(['project', 'personal']).optional().describe('project：项目视图，项目成员都能看到（仅在项目会话中）；personal：只有自己能看到'),
  projectIds: z.array(idSchema).min(1).max(50).optional().describe('个人视图读取的项目；在项目会话中不填则为当前项目'),
  includeChildren: z.boolean().optional().describe('是否包含这些项目的子项目'),
  query: agentQuerySchema.describe('筛选、分组与排序。把用户的话转成这些字段；不需要的字段不填。相对日期（如本季度）请换算成具体日期'),
  display: z.object({
    mode: z.enum(viewModes).optional().describe('list 列表、board 看板、gantt 甘特'),
    nested: z.boolean().optional().describe('列表按父子缩进'),
  }).strict().optional(),
  pinned: z.boolean().optional().describe('钉选到视图切换条'),
}).strict();
const runInputSchema = z.object({
  viewId: z.string().min(1).max(80).optional().describe('已保存视图的 ID 或 preset:open、preset:mine、preset:handling、preset:terminated（终止池）；不填则按 query 临时运行'),
  query: agentQuerySchema.optional().describe('临时运行的筛选条件，字段同 work_save_view'),
  projectIds: z.array(idSchema).min(1).max(50).optional().describe('临时运行或预置视图读取的项目；在项目会话中不填则为当前项目'),
  includeChildren: z.boolean().optional(),
  page: z.number().int().positive().optional(),
}).strict();
const listInputSchema = z.object({}).strict();

function scopeProjectId(scope: AssistantScope): string | null {
  if (scope.owner === 'work' && scope.type === 'project' && scope.contractVersion === CONTRACT_VERSION) {
    const parsed = workAssistantScopeDataSchema.safeParse(scope.data);
    if (!parsed.success) throw new DomainError(403, 'WORK_SCOPE_DENIED', '项目工作范围无效');
    return parsed.data.projectId;
  }
  if (scope.owner === 'identity' && scope.type === 'personal' && scope.contractVersion === CONTRACT_VERSION
    && personalAssistantScopeDataSchema.safeParse(scope.data).success) return null;
  throw new DomainError(403, 'WORK_SCOPE_DENIED', '视图工具只能在项目或个人助手范围中使用');
}

async function available(work: WorkService, actor: Actor, scope: AssistantScope): Promise<boolean> {
  try {
    const projectId = scopeProjectId(scope);
    if (projectId) await work.requireProject(actor, projectId);
    return true;
  } catch (error) {
    if (error instanceof DomainError || error instanceof z.ZodError) return false;
    throw error;
  }
}

function projectRef(id: string): ResourceRef {
  return { owner: 'work', type: 'project', id, contractVersion: CONTRACT_VERSION };
}

function viewSummary(view: SavedViewView) {
  return {
    id: view.id, name: view.name, description: view.description, scope: view.scope, projectId: view.projectId, kind: view.kind,
    preset: view.preset, pinned: view.pinned, canEdit: view.canEdit, version: view.rowVersion, source: view.source, query: view.query, display: view.display,
  };
}

function runSummary(result: ViewRunResult) {
  return {
    view: result.view ? viewSummary(result.view) : null,
    total: result.total, page: result.page, pageSize: result.pageSize,
    items: result.items.map(item => ({
      id: item.id, key: item.key, title: item.title, projectId: item.projectId, kind: item.kind, priority: item.priority, severity: item.severity,
      status: item.status, statusName: item.statusName, assignee: item.assignee?.name ?? null, handler: item.handler?.name ?? null,
      targetDate: item.targetDate, committedDueAt: item.committedDueAt, version: item.rowVersion,
    })),
    projects: result.projects,
    skippedProjects: result.skippedProjects,
    note: result.skippedProjects.length ? `有 ${result.skippedProjects.length} 个项目因当前无权读取而未计入，请如实告知用户。` : undefined,
  };
}

/** Views from the Agent: save a view built from the person's words, run one, list them. */
export function viewAgentTools(work: WorkService, views: ViewService, recordIssues: RecordIssues, runCommand: RunCommand): AgentToolDefinition[] {
  return [
    {
      name: 'work_list_views',
      contractVersion: CONTRACT_VERSION,
      action: 'list_views',
      scopes: SCOPES,
      description: '列出可用的视图：预置视图（全部未结束、我负责的、待我处理）、当前项目的项目视图和用户自己的个人视图，含每个视图的查询条件。',
      inputSchema: listInputSchema,
      available: (actor, scope) => available(work, actor, scope),
      execute: async context => {
        const projectId = scopeProjectId(context.scope);
        await context.checkpoint();
        const list = await views.list(context.actor, projectId ? { projectId } : {});
        return { items: list.map(viewSummary) };
      },
    },
    {
      name: 'work_run_view',
      contractVersion: CONTRACT_VERSION,
      action: 'run_view',
      scopes: SCOPES,
      description: '运行一个视图并分页返回结果（每页 50 项）；可按 viewId 运行已保存或预置视图，也可直接给 query 临时运行。每个项目按用户当前的读取权限读取，无权的项目会被略过并在 skippedProjects 中列出。',
      inputSchema: runInputSchema,
      available: (actor, scope) => available(work, actor, scope),
      execute: async (context, input) => {
        const parsed = runInputSchema.parse(input);
        const projectId = scopeProjectId(context.scope);
        await context.checkpoint();
        const projectIds = parsed.projectIds ?? (projectId ? [projectId] : undefined);
        const page = { page: parsed.page ?? 1, pageSize: MAX_ITEMS };
        let result: ViewRunResult;
        if (parsed.viewId) {
          result = await views.run(context.actor, { viewId: parsed.viewId, ...(projectIds ? { projectIds } : {}), ...page });
        } else {
          const sourceIds = projectIds ?? (await work.listProjects(context.actor)).filter(project => !project.archived).map(project => project.id).slice(0, 50);
          if (sourceIds.length === 0) throw new DomainError(404, 'PROJECT_NOT_FOUND', '没有可以读取的项目');
          result = await views.run(context.actor, {
            source: { projectIds: sourceIds, includeChildren: parsed.includeChildren ?? false }, query: parsed.query ?? {}, ...page,
          });
        }
        await recordIssues(context, result.items);
        await context.checkpoint();
        return runSummary(result);
      },
    },
    {
      name: 'work_save_view',
      contractVersion: CONTRACT_VERSION,
      risk: 'direct',
      action: 'save_view',
      scopes: SCOPES,
      description: '按用户的描述保存一个条件视图：把描述转成结构化 query（如“本季度延期的 P0 缺陷”→ kind=bug、priority=urgent、overdue=true、date={field:"committed",from:季度首日,to:季度末日}），保存后立即生效，用户可撤销。项目视图只能在项目会话中保存，项目成员都能看到；个人视图只有自己能看到。保存前可先用 work_run_view 带同样的 query 核对结果。',
      inputSchema: saveInputSchema,
      available: (actor, scope) => available(work, actor, scope),
      execute: async (context, input) => {
        const parsed = saveInputSchema.parse(input);
        const projectId = scopeProjectId(context.scope);
        const scope = parsed.scope ?? 'personal';
        if (scope === 'project' && !projectId) throw new DomainError(409, 'VIEW_PROJECT_REQUIRED', '项目视图只能在项目会话中保存');
        const projectIds = scope === 'project' ? [projectId!] : parsed.projectIds ?? (projectId ? [projectId] : null);
        if (!projectIds) throw new DomainError(400, 'VIEW_SOURCE_REQUIRED', '请指定个人视图要读取的项目');
        await context.checkpoint();
        if (projectId) await context.bindTarget(projectRef(projectId));
        const { result: view, activity } = await runCommand<SavedViewView>(context, 'views.save', {
          view: {
            scope, projectId: scope === 'project' ? projectId : null, name: parsed.name,
            ...(parsed.description ? { description: parsed.description } : {}),
            source: { projectIds, includeChildren: parsed.includeChildren ?? false },
            query: parsed.query, display: parsed.display ?? {}, pinned: parsed.pinned ?? false,
          },
        });
        return { ...viewSummary(view), activity };
      },
    },
  ];
}
