import {
  idSchema,
  personalAssistantScopeDataSchema,
  viewDeleteInputSchema,
  viewPinInputSchema,
  viewQuerySchema,
  viewDateFields,
  viewModes,
  viewSaveInputSchema,
  viewUpdateInputSchema,
  workAssistantScopeDataSchema,
  type Actor,
  type AssistantScope,
  type ResourceRef,
  type SavedViewView,
  type ViewRunResult,
} from '@yfp/contracts';
import { z } from 'zod';
import type { CommandDefinition } from './commands.js';
import { DomainError } from './errors.js';
import type { SavedViewRecord, ViewService } from './views.js';
import type { WorkService } from './work.js';
import { recordIssueResults } from './work-tools.js';

const viewId = z.string().min(1).max(80);
export const saveViewCommandInput = z.object({ view: viewSaveInputSchema }).strict();
export const updateViewCommandInput = z.object({ viewId, changes: viewUpdateInputSchema }).strict();
export const deleteViewCommandInput = z.object({ viewId, delete: viewDeleteInputSchema }).strict();
export const pinViewCommandInput = z.object({ viewId, pin: viewPinInputSchema }).strict();
const versioned = z.object({ viewId: z.uuid(), rowVersion: z.number().int().positive() });

const CONTRACT_VERSION = 1;
const SCOPES = ['work.project', 'identity.personal'] as const;
const MAX_ITEMS = 50;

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

function viewRef(id: string): ResourceRef {
  return { owner: 'work', type: 'view', id, contractVersion: 1 };
}

function staleUndo(error: unknown): never {
  if (error instanceof DomainError && error.code === 'VIEW_VERSION_CONFLICT') {
    throw new DomainError(409, 'COMMAND_UNDO_STALE', '该视图在 Agent 操作之后已被修改，不能撤销');
  }
  throw error;
}

/**
 * Saving, changing, pinning and deleting views — all direct and, when the Agent runs them, undoable — and listing and
 * running them as queries. Saving, listing and running are offered as tools in project and personal scopes.
 */
export function createViewCommands(views: ViewService, work: WorkService): CommandDefinition[] {
  const save: CommandDefinition<z.output<typeof saveViewCommandInput>, SavedViewView> = {
    name: 'views.save',
    owner: 'work',
    risk: 'direct',
    input: saveViewCommandInput,
    tool: {
      name: 'work_save_view',
      action: 'save_view',
      scopes: SCOPES,
      description: '按用户的描述保存一个条件视图：把描述转成结构化 query（如“本季度延期的 P0 缺陷”→ kind=bug、priority=urgent、overdue=true、date={field:"committed",from:季度首日,to:季度末日}），保存后立即生效，用户可撤销。项目视图只能在项目会话中保存，项目成员都能看到；个人视图只有自己能看到。保存前可先用 work_run_view 带同样的 query 核对结果。',
      input: saveInputSchema,
      available: (actor, scope) => available(work, actor, scope),
      async bind(call, parsed: z.output<typeof saveInputSchema>) {
        const projectId = scopeProjectId(call.scope);
        const scope = parsed.scope ?? 'personal';
        if (scope === 'project' && !projectId) throw new DomainError(409, 'VIEW_PROJECT_REQUIRED', '项目视图只能在项目会话中保存');
        const projectIds = scope === 'project' ? [projectId!] : parsed.projectIds ?? (projectId ? [projectId] : null);
        if (!projectIds) throw new DomainError(400, 'VIEW_SOURCE_REQUIRED', '请指定个人视图要读取的项目');
        await call.checkpoint();
        if (projectId) await call.bindTarget(projectRef(projectId));
        return {
          input: {
            view: {
              scope, projectId: scope === 'project' ? projectId : null, name: parsed.name,
              ...(parsed.description ? { description: parsed.description } : {}),
              source: { projectIds, includeChildren: parsed.includeChildren ?? false },
              query: parsed.query, display: parsed.display ?? {}, pinned: parsed.pinned ?? false,
            },
          },
          finish: async (view, activity) => ({ ...viewSummary(view), activity }),
        };
      },
    },
    async execute(actor, input) {
      const view = await views.save(actor, input.view);
      return {
        result: view, subject: viewRef(view.id), summary: `保存${view.scope === 'project' ? '项目' : '个人'}视图「${view.name}」`,
        undo: { viewId: view.id, rowVersion: view.rowVersion },
      };
    },
    async undo(actor, data) {
      const { viewId: id, rowVersion } = versioned.parse(data);
      await views.delete(actor, id, { version: rowVersion }).catch(staleUndo);
    },
  };

  const update: CommandDefinition<z.output<typeof updateViewCommandInput>, SavedViewView> = {
    name: 'views.update',
    owner: 'work',
    risk: 'direct',
    input: updateViewCommandInput,
    async execute(actor, input) {
      const { view, previous } = await views.update(actor, input.viewId, input.changes);
      return {
        result: view, subject: viewRef(view.id), summary: `修改视图「${view.name}」`,
        undo: { viewId: view.id, rowVersion: view.rowVersion, previous },
      };
    },
    async undo(actor, data) {
      const { viewId: id, rowVersion, previous } = versioned.extend({ previous: z.record(z.string(), z.unknown()) }).parse(data);
      await views.update(actor, id, { version: rowVersion, ...previous }).catch(staleUndo);
    },
  };

  const remove: CommandDefinition<z.output<typeof deleteViewCommandInput>, { id: string }> = {
    name: 'views.delete',
    owner: 'work',
    risk: 'direct',
    input: deleteViewCommandInput,
    async execute(actor, input) {
      const deleted = await views.delete(actor, input.viewId, input.delete);
      return { result: { id: deleted.id }, subject: viewRef(deleted.id), summary: `删除视图「${deleted.name}」`, undo: { record: deleted } };
    },
    async undo(actor, data) {
      const { record } = z.object({ record: z.record(z.string(), z.unknown()) }).parse(data);
      await views.restore(actor, record as unknown as SavedViewRecord);
    },
  };

  const pin: CommandDefinition<z.output<typeof pinViewCommandInput>, SavedViewView> = {
    name: 'views.pin',
    owner: 'work',
    risk: 'direct',
    input: pinViewCommandInput,
    quiet: true,
    async execute(actor, input) {
      const { view, previous } = await views.pin(actor, input.viewId, input.pin);
      return {
        result: view, subject: viewRef(view.id), summary: `${view.pinned ? '钉选' : '取消钉选'}视图「${view.name}」`,
        undo: { viewId: view.id, rowVersion: view.rowVersion, ...previous },
      };
    },
    async undo(actor, data) {
      const parsed = versioned.extend({ pinned: z.boolean(), rank: z.number().int() }).parse(data);
      await views.pin(actor, parsed.viewId, { version: parsed.rowVersion, pinned: parsed.pinned, rank: parsed.rank }).catch(staleUndo);
    },
  };

  const listInput = z.object({ projectId: idSchema.optional() }).strict();
  const list: CommandDefinition<z.output<typeof listInput>, SavedViewView[]> = {
    name: 'views.list',
    owner: 'work',
    risk: 'read',
    input: listInput,
    execute: (actor, input) => views.list(actor, input.projectId ? { projectId: input.projectId } : {}),
    tool: {
      name: 'work_list_views',
      action: 'list_views',
      scopes: SCOPES,
      description: '列出可用的视图：预置视图（全部未结束、我负责的、待我处理）、当前项目的项目视图和用户自己的个人视图，含每个视图的查询条件。',
      input: listInputSchema,
      available: (actor, scope) => available(work, actor, scope),
      async bind(call) {
        const projectId = scopeProjectId(call.scope);
        await call.checkpoint();
        return { input: projectId ? { projectId } : {}, finish: async items => ({ items: items.map(viewSummary) }) };
      },
    },
  };

  // Runs a saved or preset view, or a query on the fly over the given projects (by default every readable project).
  const run: CommandDefinition<z.output<typeof runInputSchema>, ViewRunResult> = {
    name: 'views.run',
    owner: 'work',
    risk: 'read',
    input: runInputSchema,
    async execute(actor, parsed) {
      const page = { page: parsed.page ?? 1, pageSize: MAX_ITEMS };
      if (parsed.viewId) return views.run(actor, { viewId: parsed.viewId, ...(parsed.projectIds ? { projectIds: parsed.projectIds } : {}), ...page });
      const sourceIds = parsed.projectIds ?? (await work.listProjects(actor)).filter(project => !project.archived).map(project => project.id).slice(0, 50);
      if (sourceIds.length === 0) throw new DomainError(404, 'PROJECT_NOT_FOUND', '没有可以读取的项目');
      return views.run(actor, { source: { projectIds: sourceIds, includeChildren: parsed.includeChildren ?? false }, query: parsed.query ?? {}, ...page });
    },
    tool: {
      name: 'work_run_view',
      bulk: true,
      action: 'run_view',
      scopes: SCOPES,
      description: '运行一个视图并分页返回结果（每页 50 项）；可按 viewId 运行已保存或预置视图，也可直接给 query 临时运行。每个项目按用户当前的读取权限读取，无权的项目会被略过并在 skippedProjects 中列出。',
      available: (actor, scope) => available(work, actor, scope),
      async bind(call, parsed: z.output<typeof runInputSchema>) {
        const projectId = scopeProjectId(call.scope);
        await call.checkpoint();
        const projectIds = parsed.projectIds ?? (projectId ? [projectId] : undefined);
        return {
          input: { ...parsed, ...(projectIds ? { projectIds } : {}) },
          finish: async result => {
            await recordIssueResults(call, work, result.items, {});
            await call.checkpoint();
            return runSummary(result);
          },
        };
      },
    },
  };

  return [save, update, remove, pin, list, run];
}
