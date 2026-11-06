import { randomUUID } from 'node:crypto';
import {
  createThreadCommentInputSchema,
  issueInputSchema,
  issueUpdateInputSchema,
  markdownContentSchema,
  resourceRefSchema,
  transitionInputSchema,
  type IssueView,
  type ResourceRef,
  type ThreadCommentView,
} from '@yfp/contracts';
import { z } from 'zod';
import type { CollaborationService } from './collaboration.js';
import type { CommandDefinition } from './commands.js';
import { DomainError } from './errors.js';
import type { WorkService } from './work.js';

const id = z.uuid();
const editableIssueFields = [
  'title', 'body', 'acceptance', 'priority', 'kind', 'estimateHours', 'targetDate', 'reviewerId', 'acceptorId',
] as const satisfies readonly (keyof IssueView)[];

export const createIssueCommandInput = z.object({ projectId: id, issue: issueInputSchema }).strict();
export const updateIssueCommandInput = z.object({ issueId: id, changes: issueUpdateInputSchema }).strict();
export const transitionIssueCommandInput = z.object({ issueId: id, transition: transitionInputSchema }).strict();
export const publishCommentCommandInput = z.object({
  resource: resourceRefSchema,
  content: markdownContentSchema,
  parentId: id.nullable().default(null),
  idempotencyKey: id.optional(),
}).strict();

function issueRef(issueId: string): ResourceRef {
  return { owner: 'work', type: 'issue', id: issueId, contractVersion: 1 };
}

function staleUndo(error: unknown): never {
  if (error instanceof DomainError && error.code === 'ISSUE_VERSION_CONFLICT') {
    throw new DomainError(409, 'COMMAND_UNDO_STALE', '该工作项在 Agent 操作之后已被修改，不能撤销');
  }
  throw error;
}

export function createWorkCommands(work: WorkService, collaboration: CollaborationService): CommandDefinition[] {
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
      await work.transitionIssue(actor, issueId, { version: rowVersion, status: 'cancelled' }).catch(staleUndo);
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
      return { result: issue, subject: issueRef(issue.id), summary: `将工作项「${issue.title}」改为 ${issue.status}` };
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

  return [createIssue, updateIssue, transitionIssue, publishComment];
}
