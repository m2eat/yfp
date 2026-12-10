import {
  deliverableSlotCreateInputSchema,
  deliverableSlotDeleteInputSchema,
  deliverableSlotReorderInputSchema,
  deliverableSlotUpdateInputSchema,
  deliverableStages,
  issueStatusSchema,
  type Actor,
  type DeliverableSlotCreateInput,
  type DeliverableSlotDeleteInput,
  type DeliverableSlotReorderInput,
  type DeliverableSlotUpdateInput,
  type DeliverableStage,
  type IssueDeliverablesView,
  type IssueDeliverableView,
  type IssueStatus,
  type ProjectDeliverableSlotView,
  type TransitionBlocker,
} from '@yfp/contracts';
import { auditEvents, codeConnections, issues, projectDeliverableSlots, projectStageSettings, type Runtime } from '@yfp/database';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { codeDelivery, readsCodeConnection, type CodeDeliveryLink } from './code-review.js';
import { DomainError } from './errors.js';
import { moduleReadDatabase, tenantTransaction, type ModuleTransaction } from './tenant-transaction.js';
import type { WorkService } from './work.js';

type Database = Runtime['db'] | ModuleTransaction;
type SlotRow = typeof projectDeliverableSlots.$inferSelect;
type IssueRow = Pick<typeof issues.$inferSelect, 'id' | 'tenantId' | 'projectId' | 'kind' | 'status'>;

const maxSlotsPerStage = 20;
const stageOrder = issueStatusSchema.options;

const codeBlockerText: Record<string, string> = {
  CODE_CONNECTION_DISABLED: '代码连接已停用',
  CODE_PLATFORM_REQUEST_FAILED: '最近一次读取代码平台失败',
  CODE_EVIDENCE_REFRESH_REQUIRED: '代码信息还没更新，请稍后再看',
  CODE_CONNECTION_POLICY_CHANGED: '代码连接的策略变了，需要重新刷新',
  CODE_PULL_NOT_MERGED: '尚未合并',
  CODE_TARGET_BRANCH_MISMATCH: '没有合并到交付分支',
  CODE_REQUIRED_CHECKS_UNKNOWN: '必需检查结果不完整',
  CODE_REQUIRED_CHECKS_UNSATISFIED: '必需检查未通过',
};

export function slotView(row: SlotRow): ProjectDeliverableSlotView {
  return {
    id: row.id, projectId: row.projectId, stage: row.stage, name: row.name, kind: row.kind, required: row.required,
    description: row.description, issueKinds: row.issueKinds ?? null, position: row.position, archived: row.archived, rowVersion: row.rowVersion,
  };
}

/** A project's slots by stage and position, switched-off ones included. */
export async function listDeliverableSlots(db: Database, tenantId: string, projectId: string): Promise<ProjectDeliverableSlotView[]> {
  const rows = await db.select().from(projectDeliverableSlots)
    .where(and(eq(projectDeliverableSlots.tenantId, tenantId), eq(projectDeliverableSlots.projectId, projectId)))
    .orderBy(asc(projectDeliverableSlots.position), asc(projectDeliverableSlots.createdAt), asc(projectDeliverableSlots.id));
  return rows.sort((left, right) => stageOrder.indexOf(left.stage) - stageOrder.indexOf(right.stage)).map(slotView);
}

async function lockSlot(tx: ModuleTransaction, tenantId: string, projectId: string, slotId: string, version?: number): Promise<SlotRow> {
  const [row] = await tx.select().from(projectDeliverableSlots).where(and(
    eq(projectDeliverableSlots.tenantId, tenantId), eq(projectDeliverableSlots.projectId, projectId), eq(projectDeliverableSlots.id, slotId),
  )).for('update');
  if (!row) throw new DomainError(404, 'DELIVERABLE_SLOT_NOT_FOUND', '交付物不存在');
  if (version !== undefined && row.rowVersion !== version) throw new DomainError(409, 'DELIVERABLE_SLOT_VERSION_CONFLICT', '交付物已被其他操作修改，请刷新后重试');
  return row;
}

async function audit(tx: ModuleTransaction, actor: Actor, action: string, projectId: string, details: Record<string, unknown>): Promise<void> {
  await tx.insert(auditEvents).values({ tenantId: actor.tenantId, actorId: actor.personId, action, entityId: projectId, details });
}

/** Adds a slot at the end of its stage. Project managers only. */
export async function createDeliverableSlot(
  runtime: Runtime, work: WorkService, actor: Actor, projectId: string, input: DeliverableSlotCreateInput,
): Promise<ProjectDeliverableSlotView> {
  const parsed = deliverableSlotCreateInputSchema.parse(input);
  return tenantTransaction(runtime, actor, 'work', 'work.create_deliverable_slot', async tx => {
    await work.requireWritableProject(actor, projectId, true, tx);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`deliverable-slots:${actor.tenantId}:${projectId}`}, 0))`);
    const [stats] = await tx.select({ count: sql<number>`count(*)::int`, last: sql<number | null>`max(${projectDeliverableSlots.position})` })
      .from(projectDeliverableSlots).where(and(
        eq(projectDeliverableSlots.tenantId, actor.tenantId), eq(projectDeliverableSlots.projectId, projectId), eq(projectDeliverableSlots.stage, parsed.stage),
      ));
    if (Number(stats?.count ?? 0) >= maxSlotsPerStage) throw new DomainError(409, 'DELIVERABLE_SLOT_LIMIT', `每个阶段最多 ${maxSlotsPerStage} 个交付物`);
    const [row] = await tx.insert(projectDeliverableSlots).values({
      tenantId: actor.tenantId, projectId, stage: parsed.stage, name: parsed.name, kind: parsed.kind, required: parsed.required,
      description: parsed.description, issueKinds: parsed.issueKinds, position: stats?.last === null || stats?.last === undefined ? 0 : Number(stats.last) + 1,
    }).returning();
    await audit(tx, actor, 'workflow.deliverable_slot_created', projectId, { slotId: row!.id, stage: row!.stage, name: row!.name, kind: row!.kind, required: row!.required });
    return slotView(row!);
  });
}

/** Changes a slot's name, whether it is required, its note, the types it applies to, or switches it off or on. */
export async function updateDeliverableSlot(
  runtime: Runtime, work: WorkService, actor: Actor, projectId: string, slotId: string, input: DeliverableSlotUpdateInput,
): Promise<{ before: ProjectDeliverableSlotView; after: ProjectDeliverableSlotView }> {
  const parsed = deliverableSlotUpdateInputSchema.parse(input);
  return tenantTransaction(runtime, actor, 'work', 'work.update_deliverable_slot', async tx => {
    await work.requireWritableProject(actor, projectId, true, tx);
    const current = await lockSlot(tx, actor.tenantId, projectId, slotId, parsed.version);
    const changes = {
      ...parsed.name !== undefined ? { name: parsed.name } : {},
      ...parsed.required !== undefined ? { required: parsed.required } : {},
      ...parsed.description !== undefined ? { description: parsed.description } : {},
      ...parsed.issueKinds !== undefined ? { issueKinds: parsed.issueKinds } : {},
      ...parsed.archived !== undefined ? { archived: parsed.archived } : {},
    };
    const [row] = await tx.update(projectDeliverableSlots).set({ ...changes, rowVersion: current.rowVersion + 1 })
      .where(and(eq(projectDeliverableSlots.tenantId, actor.tenantId), eq(projectDeliverableSlots.id, slotId))).returning();
    await audit(tx, actor, 'workflow.deliverable_slot_updated', projectId, { slotId, ...changes });
    return { before: slotView(current), after: slotView(row!) };
  });
}

/** Puts the slots of one stage in the given order; the list must hold all of them. */
export async function reorderDeliverableSlots(
  runtime: Runtime, work: WorkService, actor: Actor, projectId: string, input: DeliverableSlotReorderInput,
): Promise<{ before: string[]; after: string[] }> {
  const parsed = deliverableSlotReorderInputSchema.parse(input);
  return tenantTransaction(runtime, actor, 'work', 'work.reorder_deliverable_slots', async tx => {
    await work.requireWritableProject(actor, projectId, true, tx);
    const rows = await tx.select().from(projectDeliverableSlots).where(and(
      eq(projectDeliverableSlots.tenantId, actor.tenantId), eq(projectDeliverableSlots.projectId, projectId), eq(projectDeliverableSlots.stage, parsed.stage),
    )).orderBy(asc(projectDeliverableSlots.position), asc(projectDeliverableSlots.createdAt), asc(projectDeliverableSlots.id)).for('update');
    const known = new Set(rows.map(row => row.id));
    if (rows.length !== parsed.slotIds.length || parsed.slotIds.some(id => !known.has(id))) {
      throw new DomainError(409, 'DELIVERABLE_SLOT_ORDER_STALE', '交付物列表已变化，请刷新后重试');
    }
    for (const [position, id] of parsed.slotIds.entries()) {
      await tx.update(projectDeliverableSlots).set({ position })
        .where(and(eq(projectDeliverableSlots.tenantId, actor.tenantId), eq(projectDeliverableSlots.id, id)));
    }
    await audit(tx, actor, 'workflow.deliverable_slots_reordered', projectId, { stage: parsed.stage, slotIds: parsed.slotIds });
    return { before: rows.map(row => row.id), after: parsed.slotIds };
  });
}

/** Removes a slot; work items stop being asked for it at once. */
export async function deleteDeliverableSlot(
  runtime: Runtime, work: WorkService, actor: Actor, projectId: string, slotId: string, input: DeliverableSlotDeleteInput,
): Promise<ProjectDeliverableSlotView> {
  const parsed = deliverableSlotDeleteInputSchema.parse(input);
  return tenantTransaction(runtime, actor, 'work', 'work.delete_deliverable_slot', async tx => {
    await work.requireWritableProject(actor, projectId, true, tx);
    const current = await lockSlot(tx, actor.tenantId, projectId, slotId, parsed.version);
    await tx.delete(projectDeliverableSlots).where(and(eq(projectDeliverableSlots.tenantId, actor.tenantId), eq(projectDeliverableSlots.id, slotId)));
    await audit(tx, actor, 'workflow.deliverable_slot_deleted', projectId, { slotId, stage: current.stage, name: current.name });
    return slotView(current);
  });
}

/** Puts a deleted slot back as it was, with the same id; undoing a delete. */
export async function restoreDeliverableSlot(
  runtime: Runtime, work: WorkService, actor: Actor, projectId: string, slot: ProjectDeliverableSlotView,
): Promise<void> {
  await tenantTransaction(runtime, actor, 'work', 'work.restore_deliverable_slot', async tx => {
    await work.requireWritableProject(actor, projectId, true, tx);
    const [existing] = await tx.select({ id: projectDeliverableSlots.id }).from(projectDeliverableSlots)
      .where(and(eq(projectDeliverableSlots.tenantId, actor.tenantId), eq(projectDeliverableSlots.id, slot.id)));
    if (existing) throw new DomainError(409, 'COMMAND_UNDO_STALE', '该交付物已经存在，不能撤销删除');
    await tx.insert(projectDeliverableSlots).values({
      id: slot.id, tenantId: actor.tenantId, projectId, stage: slot.stage, name: slot.name, kind: slot.kind, required: slot.required,
      description: slot.description, issueKinds: slot.issueKinds, position: slot.position, archived: slot.archived, rowVersion: slot.rowVersion,
    });
    await audit(tx, actor, 'workflow.deliverable_slot_restored', projectId, { slotId: slot.id, stage: slot.stage, name: slot.name });
  });
}

/** The switched-on slots of the project that apply to the work item's type, in stage order. */
async function applicableSlots(db: Database, issue: IssueRow, stages?: readonly DeliverableStage[]): Promise<SlotRow[]> {
  if (stages && stages.length === 0) return [];
  const rows = await db.select().from(projectDeliverableSlots).where(and(
    eq(projectDeliverableSlots.tenantId, issue.tenantId), eq(projectDeliverableSlots.projectId, issue.projectId),
    eq(projectDeliverableSlots.archived, false),
    stages ? inArray(projectDeliverableSlots.stage, [...stages]) : undefined,
    sql`(${projectDeliverableSlots.issueKinds} is null or ${issue.kind} = any(${projectDeliverableSlots.issueKinds}))`,
  )).orderBy(asc(projectDeliverableSlots.position), asc(projectDeliverableSlots.createdAt), asc(projectDeliverableSlots.id));
  return rows.sort((left, right) => stageOrder.indexOf(left.stage) - stageOrder.indexOf(right.stage));
}

/** Whether the project has a switched-on code connection; without one no PR can be linked, so a PR slot cannot be met. */
async function projectCodeConnected(db: Database, tenantId: string, projectId: string): Promise<boolean> {
  const [row] = await db.select({ id: codeConnections.id }).from(codeConnections).where(and(
    eq(codeConnections.tenantId, tenantId), eq(codeConnections.projectId, projectId), eq(codeConnections.enabled, true),
  )).limit(1);
  return Boolean(row);
}

/** What to do about a missing PR deliverable: link and merge a PR, or first connect a repository when there is none. */
export const deliverableResolution = {
  connected: '关联并合并 PR，等待必需检查通过',
  unconnected: '项目还没有连接代码仓库，PR 交付物无法满足。请项目负责人先在“成员与设置 → 集成”中连接仓库，再关联并合并 PR',
} as const;

/** A PR slot is met when at least one linked PR is delivered on the evidence stored now. */
function pullSlotMet(links: readonly CodeDeliveryLink[]): boolean {
  return links.some(link => link.blockers.length === 0);
}

/**
 * The stages a forward move out of `from` into `to` leaves: the current one and every switched-on stage it skips.
 * Moving back, staying in the stage, or cancelling leaves none.
 */
async function leftStages(db: Database, issue: IssueRow, from: IssueStatus, to: IssueStatus): Promise<DeliverableStage[]> {
  if (to === 'cancelled' || stageOrder.indexOf(to) <= stageOrder.indexOf(from)) return [];
  const passed = stageOrder.slice(stageOrder.indexOf(from), stageOrder.indexOf(to))
    .filter((stage): stage is DeliverableStage => (deliverableStages as readonly IssueStatus[]).includes(stage));
  if (passed.length <= 1) return passed;
  const off = new Set((await db.select({ stage: projectStageSettings.stage }).from(projectStageSettings).where(and(
    eq(projectStageSettings.tenantId, issue.tenantId), eq(projectStageSettings.projectId, issue.projectId), eq(projectStageSettings.enabled, false),
  ))).map(row => row.stage));
  return passed.filter(stage => stage === from || !off.has(stage));
}

/**
 * The transition condition: moving forward out of a stage (and past any stage skipped on the way) needs that stage's
 * required slots met. Null when nothing is missing.
 */
export async function deliverableBlocker(db: Database, issue: IssueRow, to: IssueStatus): Promise<TransitionBlocker | null> {
  const stages = await leftStages(db, issue, issue.status, to);
  const slots = (await applicableSlots(db, issue, stages)).filter(slot => slot.required);
  if (slots.length === 0) return null;
  const pullSlots = slots.filter(slot => slot.kind === 'pull_request');
  const met = pullSlots.length > 0 && pullSlotMet(await codeDelivery(db, issue.tenantId, issue.id));
  const missing = slots.filter(slot => slot.kind !== 'pull_request' || !met);
  if (missing.length === 0) return null;
  const connected = !missing.some(slot => slot.kind === 'pull_request') || await projectCodeConnected(db, issue.tenantId, issue.projectId);
  return {
    code: 'DELIVERABLE_MISSING',
    message: `还有 ${missing.length} 个必填交付物未满足：${missing.map(slot => slot.name).join('、')}`,
    items: missing.map(slot => ({ id: slot.id, key: '', title: slot.name, state: '未满足', stage: slot.stage })),
    resolution: connected ? deliverableResolution.connected : deliverableResolution.unconnected,
  };
}

/**
 * The work item's deliverables as `actor` may see them. Whether each slot is met is an aggregate fact every reader of
 * the work item sees; the PRs behind it and why it is unmet show only to readers of every linked repository.
 */
export async function issueDeliverables(runtime: Runtime, actor: Actor, issue: IssueRow): Promise<IssueDeliverablesView> {
  const db = moduleReadDatabase(runtime);
  const slots = await applicableSlots(db, issue);
  const links = slots.some(slot => slot.kind === 'pull_request') ? await codeDelivery(db, issue.tenantId, issue.id) : [];
  const readable = new Map<string, boolean>();
  for (const link of links) {
    if (!readable.has(link.connection.id)) readable.set(link.connection.id, await readsCodeConnection(db, actor, link.connection));
  }
  const readsAll = links.every(link => readable.get(link.connection.id) === true);
  const met = pullSlotMet(links);
  const codeConnected = await projectCodeConnected(db, issue.tenantId, issue.projectId);
  const detail = (): string | null => {
    if (met) return null;
    if (links.length === 0) return codeConnected ? '还没有关联 PR' : '项目还没有连接代码仓库';
    const reasons = [...new Set(links.flatMap(link => link.blockers.map(code => codeBlockerText[code] ?? code)))];
    return links.length === 1 ? `#${links[0]!.number}：${reasons.join('、')}` : `关联的 PR 都未满足：${reasons.join('、')}`;
  };
  const items: IssueDeliverableView[] = slots.map(slot => {
    const satisfied = slot.kind === 'pull_request' && met;
    return {
      slotId: slot.id, stage: slot.stage, name: slot.name, kind: slot.kind, required: slot.required, description: slot.description,
      satisfied, satisfiedBy: satisfied ? 'code_signal' : null,
      pulls: slot.kind === 'pull_request'
        ? links.filter(link => link.blockers.length === 0 && readable.get(link.connection.id) === true && link.url)
          .map(link => ({ connectionName: link.connection.name, number: link.number, title: link.title ?? '', url: link.url!, mergedAt: link.mergedAt }))
        : [],
      detail: slot.kind === 'pull_request' && readsAll ? detail() : slot.kind === 'pull_request' ? null : '暂不支持这种交付物',
      restricted: slot.kind === 'pull_request' && !readsAll,
    };
  });
  const stages = deliverableStages.flatMap(stage => {
    const of = items.filter(item => item.stage === stage);
    if (of.length === 0) return [];
    const required = of.filter(item => item.required);
    return [{
      stage, total: of.length, satisfied: of.filter(item => item.satisfied).length,
      required: required.length, requiredSatisfied: required.filter(item => item.satisfied).length,
    }];
  });
  return { issueId: issue.id, asOf: new Date().toISOString(), codeConnected, items, stages };
}
