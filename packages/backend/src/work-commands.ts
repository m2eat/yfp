import { randomUUID } from 'node:crypto';
import {
  createThreadCommentInputSchema,
  dependencySetInputSchema,
  issueInputSchema,
  issueUpdateInputSchema,
  markdownContentSchema,
  moveIssueStatusInputSchema,
  claimIssueInputSchema,
  sendBackIssueInputSchema,
  reorderIssueInputSchema,
  resourceRefSchema,
  setIssueParentInputSchema,
  simpleIssueAssignmentInputSchema,
  transitionInputSchema,
  issueBatchInputSchema,
  deliverableSlotCreateInputSchema,
  deliverableSlotDeleteInputSchema,
  deliverableSlotReorderInputSchema,
  deliverableSlotUpdateInputSchema,
  deliverableKindLabels,
  issueStageLabels,
  type ProjectDeliverableSlotView,
  type ProjectWorkflowView,
  ISSUE_BATCH_AGENT_LIMIT,
  issueCancelReasonLabels,
  issueCopyInputSchema,
  issueFreezeInputSchema,
  issueNudgeInputSchema,
  issueUnfreezeInputSchema,
  reopenInputSchema,
  type IssueCopyResult,
  type IssueNudgeResult,
  type IssueWatchView,
  type Actor,
  type IssueBatchItemResult,
  type IssueBatchResult,
  type issueBatchItemSchema,
  type IssueView,
  type TransitionBlocker,
  type ResourceRef,
  type ThreadCommentView,
} from '@yfp/contracts';
import type { Runtime } from '@yfp/database';
import { z } from 'zod';
import type { CollaborationService } from './collaboration.js';
import type { CommandDefinition, CommandOutcomeItem } from './commands.js';
import { DomainError } from './errors.js';
import { tenantTransaction } from './tenant-transaction.js';
import type { WorkService } from './work.js';

const id = z.uuid();
const editableIssueFields = [
  'title', 'body', 'acceptance', 'priority', 'kind', 'severity', 'estimateHours', 'targetDate', 'reviewerId', 'testerId', 'acceptorId', 'releaserId', 'moduleId', 'milestoneId', 'labels',
] as const satisfies readonly (keyof IssueView)[];

export const createIssueCommandInput = z.object({ projectId: id, issue: issueInputSchema }).strict();
export const updateIssueCommandInput = z.object({ issueId: id, changes: issueUpdateInputSchema }).strict();
export const transitionIssueCommandInput = z.object({ issueId: id, transition: transitionInputSchema }).strict();
export const moveIssueStatusCommandInput = z.object({ issueId: id, move: moveIssueStatusInputSchema }).strict();
export const claimIssueCommandInput = z.object({ issueId: id, claim: claimIssueInputSchema }).strict();
export const sendBackIssueCommandInput = z.object({ issueId: id, sendBack: sendBackIssueInputSchema }).strict();
export const reorderIssueCommandInput = z.object({ issueId: id, place: reorderIssueInputSchema }).strict();
export const assignSimpleIssueCommandInput = z.object({ issueId: id, assignment: simpleIssueAssignmentInputSchema }).strict();
export const batchUpdateIssuesCommandInput = issueBatchInputSchema;
export const setParentCommandInput = z.object({ issueId: id, parent: setIssueParentInputSchema }).strict();
export const splitIssueCommandInput = z.object({
  parentId: id,
  items: z.array(issueInputSchema.omit({ parentId: true }).strict()).min(2).max(20),
}).strict();
export const setDependenciesCommandInput = z.object({ issueId: id, dependencies: dependencySetInputSchema }).strict();
export const freezeIssueCommandInput = z.object({ issueId: id, freeze: issueFreezeInputSchema }).strict();
export const unfreezeIssueCommandInput = z.object({ issueId: id, unfreeze: issueUnfreezeInputSchema }).strict();
export const copyIssueCommandInput = z.object({ issueId: id, copy: issueCopyInputSchema }).strict();
export const watchIssueCommandInput = z.object({ issueId: id }).strict();
export const nudgeHandlerCommandInput = z.object({ issueId: id, nudge: issueNudgeInputSchema }).strict();
export const reopenIssueCommandInput = z.object({ issueId: id, reopen: reopenInputSchema }).strict();
export const messagePeopleCommandInput = z.object({
  issueId: id, personIds: z.array(id).min(1).max(20), message: z.string().trim().min(1).max(500),
}).strict();
export const createDeliverableSlotCommandInput = z.object({ projectId: id, slot: deliverableSlotCreateInputSchema }).strict();
export const updateDeliverableSlotCommandInput = z.object({ projectId: id, slotId: id, changes: deliverableSlotUpdateInputSchema }).strict();
export const reorderDeliverableSlotsCommandInput = z.object({ projectId: id, order: deliverableSlotReorderInputSchema }).strict();
export const deleteDeliverableSlotCommandInput = z.object({ projectId: id, slotId: id, delete: deliverableSlotDeleteInputSchema }).strict();
export const publishCommentCommandInput = z.object({
  resource: resourceRefSchema,
  content: markdownContentSchema,
  parentId: id.nullable().default(null),
  idempotencyKey: id.optional(),
}).strict();

function issueRef(issueId: string): ResourceRef {
  return { owner: 'work', type: 'issue', id: issueId, contractVersion: 1 };
}

function projectRef(projectId: string): ResourceRef {
  return { owner: 'work', type: 'project', id: projectId, contractVersion: 1 };
}

function slotLabel(slot: Pick<ProjectDeliverableSlotView, 'stage' | 'name' | 'kind'>): string {
  return `「${issueStageLabels[slot.stage]}」阶段的${deliverableKindLabels[slot.kind]}交付物「${slot.name}」`;
}

function staleSlotUndo(error: unknown): never {
  if (error instanceof DomainError && (error.code === 'DELIVERABLE_SLOT_VERSION_CONFLICT' || error.code === 'DELIVERABLE_SLOT_ORDER_STALE')) {
    throw new DomainError(409, 'COMMAND_UNDO_STALE', '该交付物在这次操作之后已被修改，不能撤销');
  }
  throw error;
}

const slotSnapshotSchema = z.object({
  id, projectId: id, stage: z.enum(['backlog', 'planned', 'active', 'review']), name: z.string(), kind: z.enum(['pull_request', 'link', 'attachment']),
  required: z.boolean(), description: z.string(), issueKinds: z.array(z.enum(['feature', 'task', 'bug'])).nullable(), position: z.number().int(),
  archived: z.boolean(), rowVersion: z.number().int().positive(),
});

function staleUndo(error: unknown): never {
  if (error instanceof DomainError && error.code === 'ISSUE_VERSION_CONFLICT') {
    throw new DomainError(409, 'COMMAND_UNDO_STALE', '该工作项在 Agent 操作之后已被修改，不能撤销');
  }
  throw error;
}

export function createWorkCommands(runtime: Runtime, work: WorkService, collaboration: CollaborationService): CommandDefinition[] {
  const createIssue: CommandDefinition<z.output<typeof createIssueCommandInput>, IssueView> = {
    name: 'work.create_issue',
    owner: 'work',
    risk: 'direct',
    input: createIssueCommandInput,
    async execute(actor, input) {
      const issue = await work.createIssue(actor, input.projectId, input.issue);
      return {
        result: issue, subject: issueRef(issue.id), summary: `创建工作项「${issue.title}」`,
        undo: { issueId: issue.id, rowVersion: issue.rowVersion },
      };
    },
    async undo(actor, data) {
      const { issueId, rowVersion } = z.object({ issueId: id, rowVersion: z.number().int().positive() }).parse(data);
      const current = await work.getIssue(actor, issueId);
      if (current.rowVersion !== rowVersion) staleUndo(new DomainError(409, 'ISSUE_VERSION_CONFLICT', ''));
      // A member may take back their own untouched item, though cancelling is otherwise a manager's.
      await work.transitionIssue(actor, issueId, {
        version: rowVersion, status: 'cancelled', cancellation: { reason: 'other', note: '撤销创建' },
      }, undefined, 'ui', { undoCreate: true }).catch(staleUndo);
    },
  };

  const updateIssue: CommandDefinition<z.output<typeof updateIssueCommandInput>, IssueView> = {
    name: 'work.update_issue',
    owner: 'work',
    risk: 'direct',
    input: updateIssueCommandInput,
    async execute(actor, input) {
      const before = await work.getIssue(actor, input.issueId);
      const updated = await work.updateIssue(actor, input.issueId, input.changes);
      const changed = editableIssueFields.filter(field => input.changes[field] !== undefined);
      return {
        result: updated, subject: issueRef(updated.id), summary: `修改工作项「${updated.title}」的 ${changed.join('、')}`,
        eventPayload: { changedFields: changedIssueFields(before, updated) },
        undo: { issueId: updated.id, rowVersion: updated.rowVersion, previous: Object.fromEntries(changed.map(field => [field, before[field]])) },
      };
    },
    async undo(actor, data) {
      const { issueId, rowVersion, previous } = z.object({
        issueId: id, rowVersion: z.number().int().positive(), previous: z.record(z.string(), z.unknown()),
      }).parse(data);
      await work.updateIssue(actor, issueId, { version: rowVersion, ...previous }).catch(staleUndo);
    },
  };

  // Not undoable: transitions record actual start/completion facts. Terminating work is confirmed first when the Agent asks.
  const transitionIssue: CommandDefinition<z.output<typeof transitionIssueCommandInput>, IssueView> = {
    name: 'work.transition_issue',
    owner: 'work',
    risk: 'direct',
    input: transitionIssueCommandInput,
    agentConfirm: {
      when: input => input.transition.status === 'cancelled',
      async preview(actor, input) {
        const issue = await work.getIssue(actor, input.issueId);
        if (issue.rowVersion !== input.transition.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已变更，请刷新后重试');
        return { subject: issueRef(issue.id), summary: `终止工作项「${issue.title}」${cancellationText(input.transition.cancellation)}${input.transition.cascadeChildren ? '，并终止其未结束的子项' : ''}` };
      },
    },
    async execute(actor, input, via) {
      const issue = await work.transitionIssue(
        actor, input.issueId, input.transition, via.kind === 'agent' ? via.run : undefined, via.kind === 'automation' ? 'automation' : undefined,
      );
      const cascade = input.transition.cascadeChildren ? '，并取消其未结束的子项' : '';
      const why = input.transition.status === 'cancelled' ? cancellationText(input.transition.cancellation) : '';
      return { result: issue, subject: issueRef(issue.id), summary: `将工作项「${issue.title}」改为「${issue.statusName}」${why}${cascade}` };
    },
  };

  // Not undoable, like transitions; restores terminated (or finished) work to the backlog for planning again.
  const reopenIssue: CommandDefinition<z.output<typeof reopenIssueCommandInput>, IssueView> = {
    name: 'work.reopen_issue',
    owner: 'work',
    risk: 'direct',
    input: reopenIssueCommandInput,
    async execute(actor, input) {
      const before = await work.getIssue(actor, input.issueId);
      const issue = await work.reopenIssue(actor, input.issueId, input.reopen);
      return {
        result: issue, subject: issueRef(issue.id),
        summary: `${before.status === 'cancelled' ? '恢复' : '重新打开'}工作项「${issue.title}」到「${issue.statusName}」：${input.reopen.reason.slice(0, 80)}`,
      };
    },
  };

  // Undoable: unfreezing puts it back as it was. The Agent's freeze waits for the actor's confirmation.
  const freezeIssue: CommandDefinition<z.output<typeof freezeIssueCommandInput>, IssueView> = {
    name: 'work.freeze_issue',
    owner: 'work',
    risk: 'direct',
    input: freezeIssueCommandInput,
    agentConfirm: {
      async preview(actor, input) {
        const issue = await work.getIssue(actor, input.issueId);
        if (issue.rowVersion !== input.freeze.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已变更，请刷新后重试');
        if (issue.frozen) throw new DomainError(409, 'ISSUE_ALREADY_FROZEN', '工作项已经冻结');
        return { subject: issueRef(issue.id), summary: `冻结工作项「${issue.title}」：${input.freeze.reason.slice(0, 80)}` };
      },
    },
    async execute(actor, input) {
      const issue = await work.freezeIssue(actor, input.issueId, input.freeze);
      return {
        result: issue, subject: issueRef(issue.id), summary: `冻结工作项「${issue.title}」：${input.freeze.reason.slice(0, 80)}`,
        undo: { issueId: issue.id, rowVersion: issue.rowVersion },
      };
    },
    async undo(actor, data) {
      const { issueId, rowVersion } = z.object({ issueId: id, rowVersion: z.number().int().positive() }).parse(data);
      await work.unfreezeIssue(actor, issueId, { version: rowVersion }).catch(staleUndo);
    },
  };

  // Undoable: freezing again with the reason it had.
  const unfreezeIssue: CommandDefinition<z.output<typeof unfreezeIssueCommandInput>, IssueView> = {
    name: 'work.unfreeze_issue',
    owner: 'work',
    risk: 'direct',
    input: unfreezeIssueCommandInput,
    async execute(actor, input) {
      const before = await work.getIssue(actor, input.issueId);
      const issue = await work.unfreezeIssue(actor, input.issueId, input.unfreeze);
      return {
        result: issue, subject: issueRef(issue.id), summary: `解冻工作项「${issue.title}」`,
        undo: { issueId: issue.id, rowVersion: issue.rowVersion, reason: before.frozen?.reason ?? '恢复冻结' },
      };
    },
    async undo(actor, data) {
      const { issueId, rowVersion, reason } = z.object({ issueId: id, rowVersion: z.number().int().positive(), reason: z.string().min(1) }).parse(data);
      await work.freezeIssue(actor, issueId, { version: rowVersion, reason }).catch(staleUndo);
    },
  };

  // Undoable: undoing a copy terminates the copy and the children copied with it.
  const copyIssue: CommandDefinition<z.output<typeof copyIssueCommandInput>, IssueCopyResult & { issue: IssueView }> = {
    name: 'work.copy_issue',
    owner: 'work',
    risk: 'direct',
    input: copyIssueCommandInput,
    async execute(actor, input) {
      const source = await work.getIssue(actor, input.issueId);
      const copied = await work.copyIssue(actor, input.issueId, input.copy);
      return {
        result: copied, subject: issueRef(copied.issueId),
        summary: `从 ${source.key}「${source.title}」复制出 ${copied.key}「${copied.title}」${copied.childCount ? `，连同 ${copied.childCount} 个子项` : ''}`,
        undo: { issueId: copied.issueId, rowVersion: copied.issue.rowVersion },
      };
    },
    async undo(actor, data) {
      const { issueId, rowVersion } = z.object({ issueId: id, rowVersion: z.number().int().positive() }).parse(data);
      const current = await work.getIssue(actor, issueId);
      if (current.rowVersion !== rowVersion) staleUndo(new DomainError(409, 'ISSUE_VERSION_CONFLICT', ''));
      await work.transitionIssue(actor, issueId, {
        version: rowVersion, status: 'cancelled', cascadeChildren: current.children.total > 0, cancellation: { reason: 'other', note: '撤销复制' },
      }, undefined, 'ui', { undoCreate: true }).catch(staleUndo);
    },
  };

  // Watching is the actor's own subscription; undo puts back the choice they had before.
  const watchCommand = (name: 'work.watch_issue' | 'work.unwatch_issue', watching: boolean): CommandDefinition<z.output<typeof watchIssueCommandInput>, IssueWatchView> => ({
    name,
    owner: 'work',
    risk: 'direct',
    quiet: true,
    input: watchIssueCommandInput,
    async execute(actor, input) {
      const issue = await work.getIssue(actor, input.issueId);
      const { view, previous } = await work.setIssueWatch(actor, input.issueId, watching);
      return {
        result: view, subject: issueRef(issue.id), summary: `${watching ? '关注' : '取消关注'}工作项「${issue.title}」`,
        undo: { issueId: issue.id, previous },
      };
    },
    async undo(actor, data) {
      const { issueId, previous } = z.object({ issueId: id, previous: z.boolean().nullable() }).parse(data);
      await work.setIssueWatch(actor, issueId, previous);
    },
  });

  // Not undoable: the message has gone out.
  const nudgeHandler: CommandDefinition<z.output<typeof nudgeHandlerCommandInput>, IssueNudgeResult> = {
    name: 'work.nudge_handler',
    owner: 'work',
    risk: 'direct',
    input: nudgeHandlerCommandInput,
    async execute(actor, input) {
      const issue = await work.getIssue(actor, input.issueId);
      const nudge = await work.nudgeHandler(actor, input.issueId, input.nudge);
      return {
        result: nudge, subject: issueRef(issue.id),
        summary: `催办 ${nudge.recipientName} 处理「${issue.title}」${input.nudge.message ? `：${input.nudge.message.slice(0, 80)}` : ''}`,
      };
    },
  };

  // Undoable while the item is unchanged: it goes back under its previous parent, or back to having none.
  const setParent: CommandDefinition<z.output<typeof setParentCommandInput>, IssueView> = {
    name: 'work.set_parent',
    owner: 'work',
    risk: 'direct',
    input: setParentCommandInput,
    async execute(actor, input) {
      const before = await work.getIssue(actor, input.issueId);
      const moved = await work.setParent(actor, input.issueId, input.parent);
      return {
        result: moved, subject: issueRef(moved.id),
        summary: moved.parent ? `把工作项「${moved.title}」挂到「${moved.parent.title}」下` : `把工作项「${moved.title}」从「${before.parent?.title ?? '父项'}」下移出`,
        undo: { issueId: moved.id, rowVersion: moved.rowVersion, previousParentId: before.parentId },
      };
    },
    async undo(actor, data) {
      const { issueId, rowVersion, previousParentId } = z.object({
        issueId: id, rowVersion: z.number().int().positive(), previousParentId: id.nullable(),
      }).parse(data);
      await work.setParent(actor, issueId, { version: rowVersion, parentId: previousParentId }).catch(staleUndo);
    },
  };

  // Several new items at once are confirmed first; all of them are created or none.
  const splitIssue: CommandDefinition<z.output<typeof splitIssueCommandInput>, IssueView[]> = {
    name: 'work.split_issue',
    owner: 'work',
    risk: 'confirm',
    input: splitIssueCommandInput,
    async preview(actor, input) {
      const parent = await work.getIssue(actor, input.parentId);
      return { subject: issueRef(parent.id), summary: splitSummary(parent, input.items.map(item => item.title)) };
    },
    async execute(actor, input) {
      const parent = await work.getIssue(actor, input.parentId);
      // All or nothing: nested service transactions reuse this one.
      const created = await tenantTransaction(runtime, actor, 'work', 'work.split_issue', async () => {
        const results: IssueView[] = [];
        for (const item of input.items) results.push(await work.createIssue(actor, parent.projectId, { ...item, parentId: parent.id }));
        return results;
      });
      return { result: created, subject: issueRef(parent.id), summary: splitSummary(parent, created.map(issue => issue.title)) };
    },
  };

  // Undoable: a move within a stage records no start or completion facts.
  const moveIssueStatus: CommandDefinition<z.output<typeof moveIssueStatusCommandInput>, IssueView> = {
    name: 'work.move_issue_status',
    owner: 'work',
    risk: 'direct',
    input: moveIssueStatusCommandInput,
    async execute(actor, input, via) {
      const before = await work.getIssue(actor, input.issueId);
      const moved = await work.moveIssueStatus(
        actor, input.issueId, input.move, via.kind === 'agent' ? via.run : undefined, via.kind === 'automation' ? { via: 'automation' } : {},
      );
      const target = (await work.listStatuses(actor, moved.projectId)).find(status => status.id === moved.statusId);
      return {
        result: moved, subject: issueRef(moved.id), summary: `将工作项「${moved.title}」移到「${target?.name ?? moved.status}」`,
        undo: { issueId: moved.id, rowVersion: moved.rowVersion, previousStatusId: before.statusId },
      };
    },
    async undo(actor, data) {
      const { issueId, rowVersion, previousStatusId } = z.object({
        issueId: id, rowVersion: z.number().int().positive(), previousStatusId: id,
      }).parse(data);
      await work.moveIssueStatus(actor, issueId, { version: rowVersion, statusId: previousStatusId }, undefined, { undo: true }).catch(staleUndo);
    },
  };

  // Undoable: taking back a claim puts the issue back in the claim queue.
  const claimIssue: CommandDefinition<z.output<typeof claimIssueCommandInput>, IssueView> = {
    name: 'work.claim_issue',
    owner: 'work',
    risk: 'direct',
    input: claimIssueCommandInput,
    async execute(actor, input, via) {
      const issue = await work.claimIssue(actor, input.issueId, input.claim, via.kind === 'agent' ? via.run : undefined);
      return { result: issue, subject: issueRef(issue.id), summary: `认领工作项「${issue.title}」`, undo: { issueId: issue.id, rowVersion: issue.rowVersion } };
    },
    async undo(actor, data) {
      const { issueId, rowVersion } = z.object({ issueId: id, rowVersion: z.number().int().positive() }).parse(data);
      await work.releaseClaim(actor, issueId, rowVersion).catch(staleUndo);
    },
  };

  // Not undoable, like transitions: sending back is a counted fact of the issue's history.
  const sendBackIssue: CommandDefinition<z.output<typeof sendBackIssueCommandInput>, IssueView> = {
    name: 'work.send_back_issue',
    owner: 'work',
    risk: 'direct',
    input: sendBackIssueCommandInput,
    async execute(actor, input, via) {
      const issue = await work.sendBackIssue(actor, input.issueId, input.sendBack, via.kind === 'agent' ? via.run : undefined);
      return { result: issue, subject: issueRef(issue.id), summary: `将工作项「${issue.title}」打回到「${issue.statusName}」` };
    },
  };

  // Quiet: the manual order is shared housekeeping, so automations and outbound webhooks never see it.
  const reorderIssue: CommandDefinition<z.output<typeof reorderIssueCommandInput>, IssueView> = {
    name: 'work.reorder_issue',
    owner: 'work',
    risk: 'direct',
    quiet: true,
    input: reorderIssueCommandInput,
    async execute(actor, input) {
      const { issue, previousRank, rank } = await work.reorderIssue(actor, input.issueId, input.place);
      return { result: issue, subject: issueRef(issue.id), summary: `调整工作项「${issue.title}」的顺序`, undo: { issueId: issue.id, rank, previousRank } };
    },
    async undo(actor, data) {
      const { issueId, rank, previousRank } = z.object({ issueId: id, rank: z.number(), previousRank: z.number() }).parse(data);
      await work.restoreIssueRank(actor, issueId, rank, previousRank);
    },
  };

  const publishComment: CommandDefinition<z.output<typeof publishCommentCommandInput>, ThreadCommentView> = {
    name: 'collaboration.publish_comment',
    owner: 'collaboration',
    risk: 'direct',
    input: publishCommentCommandInput,
    async execute(actor, input) {
      const comment = await collaboration.publishComment(actor, input.resource, createThreadCommentInputSchema.parse({
        content: input.content, parentId: input.parentId, idempotencyKey: input.idempotencyKey ?? randomUUID(),
      }));
      return {
        result: comment, subject: input.resource, summary: input.parentId ? '回复评论' : '发表评论',
        undo: { commentId: comment.id, revision: comment.revision },
      };
    },
    async undo(actor, data) {
      const { commentId, revision } = z.object({ commentId: id, revision: z.number().int().positive() }).parse(data);
      await collaboration.deleteComment(actor, commentId, { expectedRevision: revision }).catch(error => {
        if (error instanceof DomainError && error.code === 'COMMENT_VERSION_CONFLICT') {
          throw new DomainError(409, 'COMMAND_UNDO_STALE', '该评论在 Agent 发表后已被修改，不能撤销');
        }
        throw error;
      });
    },
  };

  const assignSimpleIssue: CommandDefinition<z.output<typeof assignSimpleIssueCommandInput>, IssueView> = {
    name: 'work.assign_simple_issue',
    owner: 'work',
    risk: 'confirm',
    input: assignSimpleIssueCommandInput,
    async preview(actor, input) {
      const issue = await work.getIssue(actor, input.issueId);
      if (issue.workflow.preset !== 'simple') throw new DomainError(409, 'STRICT_ASSIGNMENT_REQUIRED', '严格安排必须通过容量提案及批准，不能直接分派');
      if (issue.rowVersion !== input.assignment.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已变更，请刷新后重试');
      const person = (await work.listPeople(actor, issue.projectId)).find(candidate => candidate.id === input.assignment.personId);
      if (!person) throw new DomainError(409, 'ASSIGNEE_NOT_MEMBER', '被分派人不是该项目成员');
      return { subject: issueRef(issue.id), summary: `将「${issue.title}」分派给${person.name}` };
    },
    async execute(actor, input) {
      const issue = await work.assignSimpleIssue(actor, input.issueId, input.assignment);
      return { result: issue, subject: issueRef(issue.id), summary: `将「${issue.title}」分派给${issue.assignee?.name ?? '成员'}` };
    },
  };

  // Each item on its own, in its own transaction: an item that fails stays as it was and the others still change.
  // The UI runs it directly with up to ISSUE_BATCH_LIMIT items; the Agent prepares at most ISSUE_BATCH_AGENT_LIMIT for confirmation.
  const batchUpdateIssues: CommandDefinition<z.output<typeof batchUpdateIssuesCommandInput>, IssueBatchResult> = {
    name: 'work.batch_update_issues',
    owner: 'work',
    risk: 'confirm',
    input: batchUpdateIssuesCommandInput,
    async preview(actor, input) {
      if (input.items.length > ISSUE_BATCH_AGENT_LIMIT) {
        throw new DomainError(409, 'BATCH_TOO_LARGE', `经由 Agent 的批量操作每次最多 ${ISSUE_BATCH_AGENT_LIMIT} 项`);
      }
      const issues = await Promise.all(input.items.map(item => work.getIssue(actor, item.issueId)));
      const projectIds = new Set(issues.map(issue => issue.projectId));
      if (projectIds.size !== 1) throw new DomainError(409, 'BATCH_SCOPE_MIXED', '批量修改只能针对同一项目的工作项');
      const stale = issues.find((issue, index) => issue.rowVersion !== input.items[index]!.version);
      if (stale) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', `工作项「${stale.title}」已变更，请刷新后重试`);
      const moves = input.items.some(item => item.transition);
      return {
        subject: projectRef(issues[0]!.projectId),
        summary: `${batchSummary(issues, moves)}${moves ? '。逐项检查流转条件，未满足的项保持原状' : '。逐项生效，失败的项保持原状'}`,
      };
    },
    async execute(actor, input, via) {
      const run = via.kind === 'agent' ? via.run : undefined;
      const results: IssueBatchItemResult[] = [];
      const records: CommandOutcomeItem[] = [];
      for (const item of input.items) {
        try {
          const { issue, command, summary, eventPayload } = await applyBatchItem(runtime, work, actor, item, run);
          results.push({ issueId: item.issueId, ok: true, issue });
          records.push({ command, subject: issueRef(issue.id), summary, ...(eventPayload ? { eventPayload } : {}) });
        } catch (error) {
          results.push({ issueId: item.issueId, ok: false, error: batchItemError(error) });
        }
      }
      const changed = results.flatMap(result => result.ok ? [result.issue] : []);
      const succeeded = changed.length, failed = results.length - succeeded;
      const moves = input.items.some(item => item.transition);
      return {
        result: { items: results, succeeded, failed },
        subject: changed[0] ? projectRef(changed[0].projectId) : issueRef(input.items[0]!.issueId),
        summary: `${moves ? '批量流转' : '批量修改'} ${results.length} 个工作项：${succeeded} 项成功${failed ? `，${failed} 项未成功` : ''}`,
        items: records,
      };
    },
  };

  const setDependencies: CommandDefinition<z.output<typeof setDependenciesCommandInput>, IssueView> = {
    name: 'work.set_dependencies',
    owner: 'work',
    risk: 'confirm',
    input: setDependenciesCommandInput,
    async preview(actor, input) {
      const issue = await work.getIssue(actor, input.issueId);
      if (issue.rowVersion !== input.dependencies.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已变更，请刷新后重试');
      const targets = await Promise.all(input.dependencies.dependencies.map(async dependency => {
        const target = await work.getIssue(actor, dependency.dependsOnIssueId);
        return `${dependency.kind === 'blocks' ? '依赖' : '关联'}「${target.title}」`;
      }));
      return { subject: issueRef(issue.id), summary: targets.length === 0 ? `清空「${issue.title}」的依赖` : `设置「${issue.title}」的依赖：${targets.join('、')}` };
    },
    async execute(actor, input) {
      const issue = await work.setDependencies(actor, input.issueId, input.dependencies);
      return { result: issue, subject: issueRef(issue.id), summary: `已更新「${issue.title}」的依赖（${issue.dependencySummaries.length} 项）` };
    },
  };

  const messagePeople: CommandDefinition<z.output<typeof messagePeopleCommandInput>, { recipientNames: string[] }> = {
    name: 'work.message_people',
    owner: 'work',
    risk: 'confirm',
    input: messagePeopleCommandInput,
    async preview(actor, input) {
      const issue = await work.getIssue(actor, input.issueId);
      const people = new Map((await work.listPeople(actor, issue.projectId)).map(person => [person.id, person.name]));
      const missing = input.personIds.filter(personId => !people.has(personId));
      if (missing.length > 0) throw new DomainError(409, 'RECIPIENT_NOT_MEMBER', '收件人必须是该项目的成员');
      const names = input.personIds.map(personId => people.get(personId)!).join('、');
      return { subject: issueRef(issue.id), summary: `就「${issue.title}」给${names}发消息：${input.message.slice(0, 80)}` };
    },
    async execute(actor, input) {
      const { issue, recipientNames } = await work.messageAboutIssue(actor, input.issueId, input.personIds, input.message);
      return { result: { recipientNames }, subject: issueRef(issue.id), summary: `已就「${issue.title}」通知 ${recipientNames.join('、')}` };
    },
  };

  // Deliverable slots are project settings for its managers. Each is direct and undoable; the result is the whole workflow.
  const createDeliverableSlot: CommandDefinition<z.output<typeof createDeliverableSlotCommandInput>, ProjectWorkflowView> = {
    name: 'work.create_deliverable_slot',
    owner: 'work',
    risk: 'direct',
    quiet: true,
    input: createDeliverableSlotCommandInput,
    async execute(actor, input) {
      const slot = await work.createDeliverableSlot(actor, input.projectId, input.slot);
      return {
        result: await work.getWorkflow(actor, input.projectId), subject: projectRef(input.projectId), summary: `添加${slotLabel(slot)}`,
        undo: { projectId: input.projectId, slotId: slot.id, rowVersion: slot.rowVersion },
      };
    },
    async undo(actor, data) {
      const { projectId, slotId, rowVersion } = z.object({ projectId: id, slotId: id, rowVersion: z.number().int().positive() }).parse(data);
      await work.deleteDeliverableSlot(actor, projectId, slotId, { version: rowVersion }).catch(staleSlotUndo);
    },
  };

  const updateDeliverableSlot: CommandDefinition<z.output<typeof updateDeliverableSlotCommandInput>, ProjectWorkflowView> = {
    name: 'work.update_deliverable_slot',
    owner: 'work',
    risk: 'direct',
    quiet: true,
    input: updateDeliverableSlotCommandInput,
    async execute(actor, input) {
      const { before, after } = await work.updateDeliverableSlot(actor, input.projectId, input.slotId, input.changes);
      const action = input.changes.archived === true ? '停用' : input.changes.archived === false ? '启用' : '修改';
      return {
        result: await work.getWorkflow(actor, input.projectId), subject: projectRef(input.projectId), summary: `${action}${slotLabel(after)}`,
        undo: {
          projectId: input.projectId, slotId: after.id, rowVersion: after.rowVersion,
          previous: { name: before.name, required: before.required, description: before.description, issueKinds: before.issueKinds, archived: before.archived },
        },
      };
    },
    async undo(actor, data) {
      const { projectId, slotId, rowVersion, previous } = z.object({
        projectId: id, slotId: id, rowVersion: z.number().int().positive(), previous: z.record(z.string(), z.unknown()),
      }).parse(data);
      await work.updateDeliverableSlot(actor, projectId, slotId, { version: rowVersion, ...previous }).catch(staleSlotUndo);
    },
  };

  const reorderDeliverableSlots: CommandDefinition<z.output<typeof reorderDeliverableSlotsCommandInput>, ProjectWorkflowView> = {
    name: 'work.reorder_deliverable_slots',
    owner: 'work',
    risk: 'direct',
    quiet: true,
    input: reorderDeliverableSlotsCommandInput,
    async execute(actor, input) {
      const { before } = await work.reorderDeliverableSlots(actor, input.projectId, input.order);
      return {
        result: await work.getWorkflow(actor, input.projectId), subject: projectRef(input.projectId),
        summary: `调整「${issueStageLabels[input.order.stage]}」阶段交付物的顺序`,
        undo: { projectId: input.projectId, stage: input.order.stage, slotIds: before },
      };
    },
    async undo(actor, data) {
      const { projectId, stage, slotIds } = z.object({ projectId: id, stage: z.enum(['backlog', 'planned', 'active', 'review']), slotIds: z.array(id).min(1) }).parse(data);
      await work.reorderDeliverableSlots(actor, projectId, { stage, slotIds }).catch(staleSlotUndo);
    },
  };

  const deleteDeliverableSlot: CommandDefinition<z.output<typeof deleteDeliverableSlotCommandInput>, ProjectWorkflowView> = {
    name: 'work.delete_deliverable_slot',
    owner: 'work',
    risk: 'direct',
    quiet: true,
    input: deleteDeliverableSlotCommandInput,
    async execute(actor, input) {
      const slot = await work.deleteDeliverableSlot(actor, input.projectId, input.slotId, input.delete);
      return {
        result: await work.getWorkflow(actor, input.projectId), subject: projectRef(input.projectId), summary: `删除${slotLabel(slot)}`,
        undo: { slot },
      };
    },
    async undo(actor, data) {
      const { slot } = z.object({ slot: slotSnapshotSchema }).parse(data);
      await work.restoreDeliverableSlot(actor, slot.projectId, slot);
    },
  };

  return [createDeliverableSlot, updateDeliverableSlot, reorderDeliverableSlots, deleteDeliverableSlot, createIssue, updateIssue, transitionIssue, reopenIssue, freezeIssue, unfreezeIssue, copyIssue, watchCommand('work.watch_issue', true),
    watchCommand('work.unwatch_issue', false), nudgeHandler, setParent, splitIssue, moveIssueStatus, claimIssue, sendBackIssue, reorderIssue, publishComment, assignSimpleIssue, batchUpdateIssues, setDependencies, messagePeople];
}

function cancellationText(cancellation: { reason: keyof typeof issueCancelReasonLabels; note?: string } | undefined): string {
  if (!cancellation) return '';
  return `（原因：${issueCancelReasonLabels[cancellation.reason]}${cancellation.note ? `，${cancellation.note.slice(0, 80)}` : ''}）`;
}

function splitSummary(parent: Pick<IssueView, 'title'>, titles: readonly string[]): string {
  const shown = titles.slice(0, 3).map(title => `「${title}」`).join('、');
  return `在「${parent.title}」下拆出 ${titles.length} 个子项：${shown}${titles.length > 3 ? ' 等' : ''}`;
}

function batchSummary(issues: readonly IssueView[], moves = false): string {
  const titles = issues.slice(0, 3).map(issue => `「${issue.title}」`).join('、');
  return `${moves ? '批量流转' : '批量修改'} ${issues.length} 个工作项：${titles}${issues.length > 3 ? ' 等' : ''}`;
}

type BatchItem = z.output<typeof issueBatchItemSchema>;

const batchFieldNames: Record<keyof NonNullable<BatchItem['changes']>, string> = {
  title: '标题', body: '描述', acceptance: '验收标准', priority: '优先级', kind: '类型', severity: '严重程度', estimateHours: '估算',
  targetDate: '目标日期', reviewerId: '评审人', testerId: '测试人', acceptorId: '验收人', releaserId: '发布人', moduleId: '模块',
  milestoneId: '里程碑', labels: '标签',
};

/**
 * One item of a batch. An edit runs in one transaction (parent first, as the tree lock must come before row locks;
 * then fields and labels; then the status within the stage); a move to another stage is a transition of its own.
 */
async function applyBatchItem(
  runtime: Runtime, work: WorkService, actor: Actor, item: BatchItem, run: { id: string; token: string } | undefined,
): Promise<{ issue: IssueView; command: string; summary: string; eventPayload?: Record<string, unknown> }> {
  if (item.transition) {
    const issue = await work.transitionIssue(actor, item.issueId, { version: item.version, ...item.transition }, run);
    return { issue, command: 'work.transition_issue', summary: `批量流转：将工作项「${issue.title}」改为「${issue.statusName}」` };
  }
  return tenantTransaction(runtime, actor, 'work', 'work.batch_update_issues.item', async () => {
    let current = await work.getIssue(actor, item.issueId);
    const before = current;
    if (current.rowVersion !== item.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
    const changed: string[] = [];
    if (item.parentId !== undefined && item.parentId !== current.parentId) {
      current = await work.setParent(actor, item.issueId, { version: current.rowVersion, parentId: item.parentId });
      changed.push('父项');
    }
    const fields = Object.fromEntries(Object.entries(item.changes ?? {}).filter(([, value]) => value !== undefined)) as NonNullable<BatchItem['changes']>;
    if (item.addLabels || item.removeLabels) {
      const labels = mergeLabels(current.labels, item.addLabels ?? [], item.removeLabels ?? []);
      if (labels.length !== current.labels.length || labels.some((label, index) => label !== current.labels[index])) fields.labels = labels;
    }
    const names = (Object.keys(fields) as Array<keyof typeof fields>).map(field => batchFieldNames[field]);
    if (names.length > 0) {
      current = await work.updateIssue(actor, item.issueId, { version: current.rowVersion, ...fields });
      changed.push(...names);
    }
    if (item.statusId !== undefined && item.statusId !== current.statusId) {
      current = await work.moveIssueStatus(actor, item.issueId, { version: current.rowVersion, statusId: item.statusId }, run);
      changed.push('状态');
    }
    const command = names.length > 0 || changed.length === 0 ? 'work.update_issue' : changed[0] === '状态' ? 'work.move_issue_status' : 'work.set_parent';
    return {
      issue: current, command, eventPayload: command === 'work.update_issue' ? { changedFields: changedIssueFields(before, current) } : undefined,
      summary: changed.length > 0 ? `批量修改工作项「${current.title}」的 ${[...new Set(changed)].join('、')}` : `批量修改工作项「${current.title}」：无需改动`,
    };
  });
}

/** The editable fields whose values differ between two versions of a work item, for `field_changed` automations. */
export function changedIssueFields(before: IssueView, after: IssueView): string[] {
  return editableIssueFields.filter(field => JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null));
}

/** The item's labels with `add` put on and `remove` taken off (letter case aside), the rest kept in their order. */
export function mergeLabels(current: readonly string[], add: readonly string[], remove: readonly string[]): string[] {
  const removing = new Set(remove.map(label => label.trim().toLowerCase()));
  const kept = current.filter(label => !removing.has(label.toLowerCase()));
  for (const label of add.map(entry => entry.trim())) {
    if (!removing.has(label.toLowerCase()) && !kept.some(entry => entry.toLowerCase() === label.toLowerCase())) kept.push(label);
  }
  if (kept.length > 10) throw new DomainError(409, 'ISSUE_LABELS_TOO_MANY', '每个工作项最多 10 个标签');
  return kept;
}

/** Why an item of a batch was left as it was, in the form the UI shows (with the blockers of a refused transition). */
function batchItemError(error: unknown): { code: string; message: string; blockers?: TransitionBlocker[] } {
  if (error instanceof DomainError) {
    const blockers = error.details?.blockers;
    return { code: error.code, message: error.message, ...(Array.isArray(blockers) ? { blockers: blockers as TransitionBlocker[] } : {}) };
  }
  if (error instanceof z.ZodError) return { code: 'VALIDATION_FAILED', message: error.issues[0]?.message ?? '输入不正确' };
  throw error;
}
