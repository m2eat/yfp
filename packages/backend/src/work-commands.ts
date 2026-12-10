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
  type IssueView,
  type ResourceRef,
  type ThreadCommentView,
} from '@yfp/contracts';
import type { Runtime } from '@yfp/database';
import { z } from 'zod';
import type { CollaborationService } from './collaboration.js';
import type { CommandDefinition } from './commands.js';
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
export const batchUpdateIssuesCommandInput = z.object({
  items: z.array(z.object({ issueId: id, changes: issueUpdateInputSchema }).strict()).min(1).max(20)
    .refine(items => new Set(items.map(item => item.issueId)).size === items.length, '同一工作项不能重复出现'),
}).strict();
export const setParentCommandInput = z.object({ issueId: id, parent: setIssueParentInputSchema }).strict();
export const splitIssueCommandInput = z.object({
  parentId: id,
  items: z.array(issueInputSchema.omit({ parentId: true }).strict()).min(2).max(20),
}).strict();
export const setDependenciesCommandInput = z.object({ issueId: id, dependencies: dependencySetInputSchema }).strict();
export const messagePeopleCommandInput = z.object({
  issueId: id, personIds: z.array(id).min(1).max(20), message: z.string().trim().min(1).max(500),
}).strict();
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
      await work.transitionIssue(actor, issueId, { version: rowVersion, status: 'cancelled' }, undefined, 'ui', { undoCreate: true }).catch(staleUndo);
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

  // Not undoable: transitions record actual start/completion facts.
  const transitionIssue: CommandDefinition<z.output<typeof transitionIssueCommandInput>, IssueView> = {
    name: 'work.transition_issue',
    owner: 'work',
    risk: 'direct',
    input: transitionIssueCommandInput,
    async execute(actor, input, via) {
      const issue = await work.transitionIssue(actor, input.issueId, input.transition, via.kind === 'agent' ? via.run : undefined);
      const cascade = input.transition.cascadeChildren ? '，并取消其未结束的子项' : '';
      return { result: issue, subject: issueRef(issue.id), summary: `将工作项「${issue.title}」改为「${issue.statusName}」${cascade}` };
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
      const moved = await work.moveIssueStatus(actor, input.issueId, input.move, via.kind === 'agent' ? via.run : undefined);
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

  const batchUpdateIssues: CommandDefinition<z.output<typeof batchUpdateIssuesCommandInput>, IssueView[]> = {
    name: 'work.batch_update_issues',
    owner: 'work',
    risk: 'confirm',
    input: batchUpdateIssuesCommandInput,
    async preview(actor, input) {
      const issues = await Promise.all(input.items.map(item => work.getIssue(actor, item.issueId)));
      const projectIds = new Set(issues.map(issue => issue.projectId));
      if (projectIds.size !== 1) throw new DomainError(409, 'BATCH_SCOPE_MIXED', '批量修改只能针对同一项目的工作项');
      const stale = issues.find((issue, index) => issue.rowVersion !== input.items[index]!.changes.version);
      if (stale) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', `工作项「${stale.title}」已变更，请刷新后重试`);
      return { subject: projectRef(issues[0]!.projectId), summary: batchSummary(issues) };
    },
    async execute(actor, input) {
      // All or nothing: nested service transactions reuse this one.
      const updated = await tenantTransaction(runtime, actor, 'work', 'work.batch_update_issues', async () => {
        const results: IssueView[] = [];
        for (const item of input.items) results.push(await work.updateIssue(actor, item.issueId, item.changes));
        if (new Set(results.map(issue => issue.projectId)).size !== 1) {
          throw new DomainError(409, 'BATCH_SCOPE_MIXED', '批量修改只能针对同一项目的工作项');
        }
        return results;
      });
      return { result: updated, subject: projectRef(updated[0]!.projectId), summary: batchSummary(updated) };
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

  return [createIssue, updateIssue, transitionIssue, setParent, splitIssue, moveIssueStatus, claimIssue, sendBackIssue, reorderIssue, publishComment, assignSimpleIssue, batchUpdateIssues, setDependencies, messagePeople];
}

function splitSummary(parent: Pick<IssueView, 'title'>, titles: readonly string[]): string {
  const shown = titles.slice(0, 3).map(title => `「${title}」`).join('、');
  return `在「${parent.title}」下拆出 ${titles.length} 个子项：${shown}${titles.length > 3 ? ' 等' : ''}`;
}

function batchSummary(issues: readonly IssueView[]): string {
  const titles = issues.slice(0, 3).map(issue => `「${issue.title}」`).join('、');
  return `批量修改 ${issues.length} 个工作项：${titles}${issues.length > 3 ? ' 等' : ''}`;
}
