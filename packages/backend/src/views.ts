import { randomUUID } from 'node:crypto';
import {
  issueFiltersFromViewQuery,
  presetViewIdPrefix,
  presetViewKey,
  presetViewKeys,
  presetViews,
  viewDeleteInputSchema,
  viewDisplaySchema,
  viewListQuerySchema,
  viewPinInputSchema,
  viewQuerySchema,
  viewRunInputSchema,
  viewSaveInputSchema,
  viewSourceSchema,
  viewUpdateInputSchema,
  type Actor,
  type ProjectView,
  type SavedViewView,
  type ViewDeleteInput,
  type ViewListQuery,
  type ViewPinInput,
  type ViewRunInput,
  type ViewRunResult,
  type ViewSaveInput,
  type ViewSource,
  type ViewUpdateInput,
} from '@yfp/contracts';
import { issues, people, projects, savedViews, type Runtime } from '@yfp/database';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { moduleReadDatabase, tenantTransaction, type ModuleTransaction } from './tenant-transaction.js';
import type { WorkService } from './work.js';

export type SavedViewRecord = typeof savedViews.$inferSelect;
type Executor = Runtime['db'] | ModuleTransaction;

/**
 * Saved and built-in views. A view never grants a read: running one reads each source project with the viewer's
 * current right there, and projects the viewer may not read are left out and named in the result.
 */
export class ViewService {
  constructor(private readonly runtime: Runtime, private readonly work: WorkService) {}

  /**
   * Built-in views, then the project's views and the viewer's personal views reading this project alone; or all
   * personal views. A personal view across several projects belongs to the views page, not to one project's view bar.
   */
  async list(actor: Actor, input: ViewListQuery = {}): Promise<SavedViewView[]> {
    const { projectId } = viewListQuerySchema.parse(input);
    const db = moduleReadDatabase(this.runtime);
    const manager = projectId ? (await this.work.requireProject(actor, projectId)).membership.role === 'manager' : false;
    const rows = await db.select().from(savedViews).where(and(
      eq(savedViews.tenantId, actor.tenantId),
      projectId
        ? or(
          and(eq(savedViews.scope, 'project'), eq(savedViews.projectId, projectId)),
          and(eq(savedViews.scope, 'personal'), eq(savedViews.ownerId, actor.personId), sql`${savedViews.source}->'projectIds' = ${JSON.stringify([projectId])}::jsonb`),
        )
        : and(eq(savedViews.scope, 'personal'), eq(savedViews.ownerId, actor.personId), isNull(savedViews.projectId)),
    )).orderBy(sql`${savedViews.scope} = 'project' desc`, sql`${savedViews.pinned} desc`, asc(savedViews.rank), asc(savedViews.createdAt));
    const names = await this.ownerNames(db, actor.tenantId, rows);
    const presets = presetViewKeys.map(key => this.presetView(key, projectId ? [projectId] : []));
    return [...presets, ...rows.map(row => this.toView(row, names, this.canEditRow(actor, row, manager)))];
  }

  async get(actor: Actor, viewId: string): Promise<SavedViewView> {
    const preset = presetViewKey(viewId);
    if (preset) return this.presetView(preset, []);
    const row = await this.readable(actor, viewId);
    const manager = row.projectId ? await this.isManager(actor, row.projectId) : false;
    return this.toView(row, await this.ownerNames(moduleReadDatabase(this.runtime), actor.tenantId, [row]), this.canEditRow(actor, row, manager));
  }

  async save(actor: Actor, input: ViewSaveInput): Promise<SavedViewView> {
    const parsed = viewSaveInputSchema.parse(input);
    if (parsed.scope === 'project') await this.work.requireWritableProject(actor, parsed.projectId!);
    else await this.assertSourceReadable(actor, parsed.source);
    if (parsed.kind === 'fixed') await this.assertFixedIssues(actor, parsed.source, parsed.fixedIssueIds);
    const row = await tenantTransaction(this.runtime, actor, 'work', 'views.save', async tx => {
      const [last] = await tx.select({ rank: sql<number>`coalesce(max(${savedViews.rank}), -1)` }).from(savedViews).where(and(
        eq(savedViews.tenantId, actor.tenantId),
        parsed.scope === 'project' ? eq(savedViews.projectId, parsed.projectId!) : and(eq(savedViews.ownerId, actor.personId), isNull(savedViews.projectId)),
      ));
      const [created] = await tx.insert(savedViews).values({
        id: randomUUID(), tenantId: actor.tenantId, scope: parsed.scope, projectId: parsed.projectId, ownerId: actor.personId,
        name: parsed.name, description: parsed.description, kind: parsed.kind, source: parsed.source, query: parsed.query, display: parsed.display,
        fixedIssueIds: parsed.fixedIssueIds, pinned: parsed.pinned, rank: Number(last?.rank ?? -1) + 1,
      }).returning();
      return created!;
    });
    return this.get(actor, row.id);
  }

  async update(actor: Actor, viewId: string, input: ViewUpdateInput): Promise<{ view: SavedViewView; previous: Partial<SavedViewRecord> }> {
    const parsed = viewUpdateInputSchema.parse(input);
    const current = await this.editable(actor, viewId);
    if (current.scope === 'project' && parsed.source && (parsed.source.projectIds.length !== 1 || parsed.source.projectIds[0] !== current.projectId)) {
      throw new DomainError(409, 'VIEW_PROJECT_SOURCE_FIXED', '项目视图只能读取它所在的项目');
    }
    if (parsed.fixedIssueIds && current.kind !== 'fixed') throw new DomainError(409, 'VIEW_NOT_FIXED', '只有固定视图可以列出工作项');
    const source = parsed.source ?? current.source;
    if (current.scope === 'personal' && parsed.source) await this.assertSourceReadable(actor, parsed.source);
    let fixedIssueIds = parsed.fixedIssueIds;
    if (current.kind === 'fixed' && (parsed.fixedIssueIds || parsed.source)) {
      // Items the view already listed that have since moved to another project drop out; newly listed ones must fit.
      const wanted = parsed.fixedIssueIds ?? current.fixedIssueIds;
      const outside = await this.fixedIssuesOutside(actor, source, wanted.filter(id => current.fixedIssueIds.includes(id)));
      if (outside.length > 0) fixedIssueIds = wanted.filter(id => !outside.includes(id));
      await this.assertFixedIssues(actor, source, fixedIssueIds ?? wanted);
    }
    const changes = {
      ...(parsed.name !== undefined ? { name: parsed.name } : {}),
      ...(parsed.description !== undefined ? { description: parsed.description } : {}),
      ...(parsed.source ? { source: parsed.source } : {}),
      ...(parsed.query ? { query: parsed.query } : {}),
      ...(parsed.display ? { display: parsed.display } : {}),
      ...(fixedIssueIds ? { fixedIssueIds } : {}),
    };
    const previous = Object.fromEntries(Object.keys(changes).map(key => [key, current[key as keyof SavedViewRecord]])) as Partial<SavedViewRecord>;
    await this.write(actor, viewId, parsed.version, 'views.update', changes);
    return { view: await this.get(actor, viewId), previous };
  }

  async pin(actor: Actor, viewId: string, input: ViewPinInput): Promise<{ view: SavedViewView; previous: { pinned: boolean; rank: number } }> {
    const parsed = viewPinInputSchema.parse(input);
    const current = await this.editable(actor, viewId);
    await this.write(actor, viewId, parsed.version, 'views.pin', { pinned: parsed.pinned, ...(parsed.rank !== undefined ? { rank: parsed.rank } : {}) });
    return { view: await this.get(actor, viewId), previous: { pinned: current.pinned, rank: current.rank } };
  }

  /** Deletes the view and returns it as it was, so the deletion can be taken back. */
  async delete(actor: Actor, viewId: string, input: ViewDeleteInput): Promise<SavedViewRecord> {
    const parsed = viewDeleteInputSchema.parse(input);
    await this.editable(actor, viewId);
    return tenantTransaction(this.runtime, actor, 'work', 'views.delete', async tx => {
      const [deleted] = await tx.delete(savedViews).where(and(
        eq(savedViews.tenantId, actor.tenantId), eq(savedViews.id, viewId), eq(savedViews.rowVersion, parsed.version),
      )).returning();
      if (!deleted) throw new DomainError(409, 'VIEW_VERSION_CONFLICT', '视图已被他人修改，请刷新后重试');
      return deleted;
    });
  }

  /** Puts a deleted view back as it was; the restorer must still be allowed to change it. */
  async restore(actor: Actor, record: SavedViewRecord): Promise<SavedViewView> {
    if (record.tenantId !== actor.tenantId) throw new DomainError(404, 'VIEW_NOT_FOUND', '视图不存在');
    const manager = record.projectId ? (await this.work.requireWritableProject(actor, record.projectId)).membership.role === 'manager' : false;
    if (!this.canEditRow(actor, record, manager)) throw new DomainError(403, 'VIEW_EDIT_DENIED', '只有创建人或项目管理员可以修改该视图');
    await tenantTransaction(this.runtime, actor, 'work', 'views.restore', async tx => {
      await tx.insert(savedViews).values({ ...record, rowVersion: record.rowVersion + 1, updatedAt: new Date().toISOString() });
    });
    return this.get(actor, record.id);
  }

  /** Runs a saved, built-in or unsaved view with the viewer's current rights in each source project. */
  async run(actor: Actor, input: ViewRunInput): Promise<ViewRunResult> {
    const parsed = viewRunInputSchema.parse(input);
    let view: SavedViewView | null = null;
    let source: ViewSource;
    let query = viewQuerySchema.parse({});
    let nested = false;
    let fixedIssueIds: string[] | undefined;
    const visible = await this.work.listProjects(actor);
    if ('viewId' in parsed) {
      view = await this.get(actor, parsed.viewId);
      query = view.query;
      nested = view.display.nested;
      if (view.kind === 'fixed') fixedIssueIds = view.fixedIssueIds;
      if (view.preset) {
        const projectIds = parsed.projectIds ?? visible.filter(project => !project.archived).map(project => project.id).slice(0, 50);
        view = { ...view, source: { projectIds, includeChildren: false } };
      }
      source = view.source;
      if (source.projectIds.length === 0) return { asOf: new Date().toISOString(), view, total: 0, page: parsed.page, pageSize: parsed.pageSize, items: [], projects: [], skippedProjects: [] };
    } else {
      source = parsed.source;
      query = parsed.query;
      nested = parsed.nested;
    }
    const { projectIds, readable, skipped } = await this.readScopes(actor, source, visible);
    const result = await this.work.queryIssuesInProjects(actor, projectIds, {
      ...issueFiltersFromViewQuery(query, actor.personId),
      nested,
      page: parsed.page, pageSize: parsed.pageSize, schedule: parsed.schedule,
      ...(parsed.windowStart ? { windowStart: parsed.windowStart } : {}),
      ...(parsed.windowEnd ? { windowEnd: parsed.windowEnd } : {}),
    }, fixedIssueIds);
    return {
      asOf: new Date().toISOString(), view, total: result.total, page: parsed.page, pageSize: parsed.pageSize, items: result.items,
      projects: readable, skippedProjects: skipped,
    };
  }

  /**
   * Whether a work item is among a view's results for the viewer now, without running the whole view: the view's
   * filters and the item's id in one count. A built-in view reads the item's own project.
   */
  async matches(actor: Actor, viewId: string, issue: { id: string; projectId: string }): Promise<boolean> {
    const view = await this.get(actor, viewId);
    const source = view.preset ? { projectIds: [issue.projectId], includeChildren: false } : view.source;
    const { projectIds } = await this.readScopes(actor, source, await this.work.listProjects(actor));
    if (!projectIds.includes(issue.projectId)) return false;
    return this.work.issueMatchesQuery(actor, [issue.projectId], issueFiltersFromViewQuery(view.query, actor.personId), issue.id,
      view.kind === 'fixed' ? view.fixedIssueIds : undefined);
  }

  /** Each source project (and child, when asked) the viewer is a member of now, read in full; the rest are skipped. */
  private async readScopes(actor: Actor, source: ViewSource, visible: ProjectView[]) {
    const byId = new Map(visible.map(project => [project.id, project]));
    const projectIds: string[] = [];
    const readable: ViewRunResult['projects'] = [];
    const skipped: ViewRunResult['skippedProjects'] = [];
    const named = new Set(source.projectIds);
    const expanded = await this.work.expandProjectIds(actor, source.projectIds, source.includeChildren);
    const missing: string[] = [];
    for (const projectId of expanded) {
      const project = byId.get(projectId);
      if (!project) { missing.push(projectId); continue; }
      projectIds.push(projectId);
      readable.push({ projectId, name: project.name });
    }
    if (missing.length) {
      // Only projects the view names show by name; children found under them may not be known to the viewer.
      const nameRows = await moduleReadDatabase(this.runtime).select({ id: projects.id, name: projects.name }).from(projects)
        .where(and(eq(projects.tenantId, actor.tenantId), inArray(projects.id, missing.filter(id => named.has(id)))));
      const names = new Map(nameRows.map(row => [row.id, row.name]));
      for (const projectId of missing) skipped.push({ projectId, name: names.get(projectId) ?? null, reason: 'no_access' });
    }
    return { projectIds, readable, skipped };
  }

  private async assertSourceReadable(actor: Actor, source: ViewSource): Promise<void> {
    const visible = new Set((await this.work.listProjects(actor)).map(project => project.id));
    if (source.projectIds.some(id => !visible.has(id))) throw new DomainError(403, 'VIEW_SOURCE_DENIED', '视图只能包含你当前可以查看的项目');
  }

  /** Those of the items that exist but no longer belong to the view's projects (moved elsewhere since). */
  private async fixedIssuesOutside(actor: Actor, source: ViewSource, issueIds: string[]): Promise<string[]> {
    if (issueIds.length === 0) return [];
    const allowed = new Set(await this.work.expandProjectIds(actor, source.projectIds, source.includeChildren));
    const rows = await moduleReadDatabase(this.runtime).select({ id: issues.id, projectId: issues.projectId }).from(issues)
      .where(and(eq(issues.tenantId, actor.tenantId), inArray(issues.id, issueIds)));
    return rows.filter(row => !allowed.has(row.projectId)).map(row => row.id);
  }

  private async assertFixedIssues(actor: Actor, source: ViewSource, issueIds: string[]): Promise<void> {
    if (issueIds.length === 0) return;
    const allowed = new Set(await this.work.expandProjectIds(actor, source.projectIds, source.includeChildren));
    const rows = await moduleReadDatabase(this.runtime).select({ id: issues.id, projectId: issues.projectId }).from(issues)
      .where(and(eq(issues.tenantId, actor.tenantId), inArray(issues.id, issueIds)));
    if (rows.length !== issueIds.length) throw new DomainError(404, 'ISSUE_NOT_FOUND', '固定视图中有工作项不存在');
    if (rows.some(row => !allowed.has(row.projectId))) {
      throw new DomainError(409, 'VIEW_FIXED_ISSUE_OUTSIDE_SOURCE', '固定视图中的工作项必须属于视图的项目');
    }
  }

  private async write(actor: Actor, viewId: string, version: number, action: string, changes: Partial<SavedViewRecord>): Promise<void> {
    await tenantTransaction(this.runtime, actor, 'work', action, async tx => {
      const [updated] = await tx.update(savedViews).set({
        ...changes, rowVersion: sql`${savedViews.rowVersion} + 1`, updatedAt: new Date().toISOString(),
      }).where(and(eq(savedViews.tenantId, actor.tenantId), eq(savedViews.id, viewId), eq(savedViews.rowVersion, version))).returning({ id: savedViews.id });
      if (!updated) throw new DomainError(409, 'VIEW_VERSION_CONFLICT', '视图已被他人修改，请刷新后重试');
    });
  }

  /** The view if the actor may see it: a project view to the project's members, a personal view to its owner only. */
  private async readable(actor: Actor, viewId: string): Promise<SavedViewRecord> {
    const [row] = await moduleReadDatabase(this.runtime).select().from(savedViews)
      .where(and(eq(savedViews.tenantId, actor.tenantId), sql`${savedViews.id}::text = ${viewId}`));
    if (!row) throw new DomainError(404, 'VIEW_NOT_FOUND', '视图不存在');
    if (row.scope === 'personal') {
      if (row.ownerId !== actor.personId) throw new DomainError(404, 'VIEW_NOT_FOUND', '视图不存在');
    } else {
      await this.work.requireProject(actor, row.projectId!);
    }
    return row;
  }

  private async editable(actor: Actor, viewId: string): Promise<SavedViewRecord> {
    if (presetViewKey(viewId)) throw new DomainError(409, 'VIEW_PRESET_READONLY', '预置视图不能修改或删除，可以另存为新视图');
    const row = await this.readable(actor, viewId);
    const manager = row.projectId ? (await this.work.requireWritableProject(actor, row.projectId)).membership.role === 'manager' : false;
    if (!this.canEditRow(actor, row, manager)) throw new DomainError(403, 'VIEW_EDIT_DENIED', '只有创建人或项目管理员可以修改该视图');
    return row;
  }

  private canEditRow(actor: Actor, row: SavedViewRecord, manager: boolean): boolean {
    return row.ownerId === actor.personId || (row.scope === 'project' && manager);
  }

  private async isManager(actor: Actor, projectId: string): Promise<boolean> {
    return (await this.work.requireProject(actor, projectId)).membership.role === 'manager';
  }

  private async ownerNames(db: Executor, tenantId: string, rows: SavedViewRecord[]): Promise<Map<string, string>> {
    const ids = [...new Set(rows.map(row => row.ownerId))];
    if (ids.length === 0) return new Map();
    const found = await db.select({ id: people.id, name: people.name }).from(people).where(and(eq(people.tenantId, tenantId), inArray(people.id, ids)));
    return new Map(found.map(person => [person.id, person.name]));
  }

  private presetView(key: keyof typeof presetViews, projectIds: string[]): SavedViewView {
    const preset = presetViews[key];
    return {
      id: `${presetViewIdPrefix}${key}`, scope: 'personal', projectId: null, ownerId: null, ownerName: null,
      name: preset.name, description: preset.description, kind: 'condition',
      source: { projectIds, includeChildren: false }, query: viewQuerySchema.parse(preset.query), display: viewDisplaySchema.parse({}),
      fixedIssueIds: [], pinned: true, rank: presetViewKeys.indexOf(key), preset: true, canEdit: false, rowVersion: 1, createdAt: null, updatedAt: null,
    };
  }

  private toView(row: SavedViewRecord, names: Map<string, string>, canEdit: boolean): SavedViewView {
    return {
      id: row.id, scope: row.scope, projectId: row.projectId, ownerId: row.ownerId, ownerName: names.get(row.ownerId) ?? null,
      name: row.name, description: row.description, kind: row.kind,
      // Stored JSON is read through the current schemas, so fields added later take their defaults.
      source: viewSourceSchema.parse(row.source), query: viewQuerySchema.parse(row.query), display: viewDisplaySchema.parse(row.display),
      fixedIssueIds: row.fixedIssueIds, pinned: row.pinned, rank: row.rank, preset: false, canEdit,
      rowVersion: row.rowVersion, createdAt: row.createdAt, updatedAt: row.updatedAt,
    };
  }
}
