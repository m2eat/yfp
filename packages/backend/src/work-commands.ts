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
  issueKindLabels,
  type ProjectDeliverableSlotView,
  type ProjectWorkflowView,
  ISSUE_BATCH_AGENT_LIMIT,
  issueCancelReasonLabels,
  issueCopyInputSchema,
  issueMoveInputSchema,
  type IssueMovePreview,
  type IssueMoveResult,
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
  type ActivityChange,
} from '@yfp/contracts';
import type { Runtime } from '@yfp/database';
import { z } from 'zod';
import type { CollaborationService } from './collaboration.js';
import type { CommandDefinition, CommandOutcomeItem } from './commands.js';
import { DomainError } from './errors.js';
import { tenantTransaction } from './tenant-transaction.js';
import type { WorkService } from './work.js';
import {
  assignSimpleIssueToolInputSchema,
  batchUpdateIssuesToolInputSchema,
  bindProjectWrite,
  commentIssueToolInputSchema,
  CONTRACT_VERSION,
  copyIssueToolInputSchema,
  moveIssueToolInputSchema,
  createIssueToolInputSchema,
  freezeIssueToolInputSchema,
  issueAnswer,
  issueVersionToolInputSchema,
  messagePeopleToolInputSchema,
  moveIssueStatusToolInputSchema,
  nudgeHandlerToolInputSchema,
  ownIssueAvailable,
  ownIssueUpdateInputSchema,
  projectAvailable,
  PROJECT_SCOPE,
  recordIssueResults,
  requireScopedIssue,
  requireToolProject,
  restoreIssueToolInputSchema,
  sendBackToolInputSchema,
  setDependenciesToolInputSchema,
  setParentToolInputSchema,
  terminateIssueToolInputSchema,
  updateIssueToolInputSchema,
  workResourceRef,
} from './work-tools.js';

const id = z.uuid();
const editableIssueFields = [
  'title', 'body', 'acceptance', 'priority', 'kind', 'severity', 'estimateHours', 'targetDate', 'reviewerId', 'testerId', 'acceptorId', 'releaserId', 'moduleId', 'milestoneId', 'labels', 'collaboratorIds',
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
export const moveIssueCommandInput = z.object({ issueId: id, move: issueMoveInputSchema }).strict();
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

/** What a move will do, in one line for the confirmation. */
function moveSummary(preview: IssueMovePreview): string {
  const root = preview.items[0]!;
  const others = preview.items.length - 1;
  const parts = [`把 ${root.key}「${root.title}」${others ? `连同 ${others} 个子项` : ''}从「${preview.source.name}」移到「${preview.target.name}」，进入「${root.toStatusName}」`];
  if (preview.kind.next !== preview.kind.current) parts.push(`类型改为${issueKindLabels[preview.kind.next]}`);
  if (preview.detachFrom) parts.push(`脱离父项 ${preview.detachFrom.key}`);
  const labels = preview.dropped.labels.reduce((sum, entry) => sum + entry.labels.length, 0);
  if (labels) parts.push(`去掉 ${labels} 个目标项目没有的标签`);
  if (preview.dropped.modules.length || preview.dropped.milestones.length) parts.push('清空模块或里程碑');
  if (preview.removedPeople.length) parts.push(`${preview.removedPeople.length} 处人员从角色上移除`);
  if (preview.losingAccess.length) parts.push(`${preview.losingAccess.map(person => person.name).join('、')} 将看不到它`);
  return parts.join('；');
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
    tool: {
      name: 'work_create_issue',
      action: 'create_issue',
      scopes: [PROJECT_SCOPE],
      description: '在当前固定项目中直接创建一个工作项，项目管理员和项目成员都可以使用。创建后立即生效并记入活动流，用户可撤销。不能指定负责人，分派另行处理。项目成员新建的工作项进入待分诊，由项目管理员安排；成员只能把评审、测试、验收、发布等角色和协作人填为自己或留空。',
      input: createIssueToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, false),
      async bind(call, parsed: z.infer<typeof createIssueToolInputSchema>) {
        const { data, authorization } = await requireToolProject(work, call, false);
        const scenario = await work.getScenario(call.actor, data.projectId);
        await call.bindTarget(workResourceRef('project', data.projectId));
        return {
          input: { projectId: data.projectId, issue: { ...parsed, scenarioVersion: scenario.version } },
          finish: issueAnswer(work, call, { manager: authorization.membership.role === 'manager' }),
        };
      },
    },
    async execute(actor, input) {
      const issue = await work.createIssue(actor, input.projectId, input.issue);
      return {
        result: issue, subject: issueRef(issue.id), summary: `创建工作项「${issue.title}」`,
        undo: { issueId: issue.id, rowVersion: issue.rowVersion }, changes: createdIssueChanges(issue),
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
    tool: {
      name: 'work_update_issue',
      action: 'update_issue',
      scopes: [PROJECT_SCOPE],
      description: '直接修改当前项目中一个工作项的标题、描述、验收标准、优先级、类型、估算、目标日期、所属模块或协作人（仅项目管理员）；必须提供最近读取到的 version。不改负责人和承诺日期。',
      input: updateIssueToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, true),
      async bind(call, { issueId, version, ...changes }: z.infer<typeof updateIssueToolInputSchema>) {
        await bindProjectWrite(work, call, true, [issueId]);
        return { input: { issueId, changes: { version, ...changes } }, finish: issueAnswer(work, call, { manager: true }) };
      },
    },
    async execute(actor, input) {
      const before = await work.getIssue(actor, input.issueId);
      const updated = await work.updateIssue(actor, input.issueId, input.changes);
      const changed = editableIssueFields.filter(field => input.changes[field] !== undefined);
      // Name only the fields whose values moved, in words: an edit form sends every field, changed or not.
      const moved = changedIssueFields(before, updated).map(field => batchFieldNames[field]);
      return {
        result: updated, subject: issueRef(updated.id),
        summary: moved.length > 0 ? `修改工作项「${updated.title}」的 ${moved.join('、')}` : `修改工作项「${updated.title}」：无改动`,
        eventPayload: { changedFields: changedIssueFields(before, updated) },
        undo: { issueId: updated.id, rowVersion: updated.rowVersion, previous: Object.fromEntries(changed.map(field => [field, before[field]])) },
        changes: await issueChanges(work, actor, before, updated),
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
    irreversible: '流转记录了实际开始或完成，不支持撤销',
    input: transitionIssueCommandInput,
    tool: [{
      name: 'work_update_own_issue',
      action: 'update_own_issue',
      scopes: [PROJECT_SCOPE],
      description: '仅更新本人已确认负责的任务执行阶段：简洁协作可开始或完成，严格事项可开始或提交审核；项目管理员只能用 backlog 完成分诊。可同时指定目标阶段中的具体状态。服务端按每项固定流程拒绝越权转换；门禁条件未满足时不执行，返回 status: blocked 与全部 blockers（可先用 work_check_transition 检查）。',
      input: ownIssueUpdateInputSchema,
      available: (actor, scope) => ownIssueAvailable(work, actor, scope),
      blocked: true,
      async bind(call, parsed: z.infer<typeof ownIssueUpdateInputSchema>) {
        const { data, authorization } = await requireToolProject(work, call, false);
        const manager = authorization.membership.role === 'manager';
        if (parsed.status === 'backlog' && !manager) {
          throw new DomainError(403, 'MANAGER_ROLE_REQUIRED', '仅项目管理员可以完成分诊');
        }
        if (parsed.status !== 'backlog' && manager) {
          throw new DomainError(403, 'WORK_SCOPE_DENIED', '项目管理员只能用此工具完成分诊；其他流转由负责执行的成员进行');
        }
        await requireScopedIssue(work, call, data.projectId, parsed.issueId);
        await call.bindTarget(workResourceRef('project', data.projectId));
        return {
          input: {
            issueId: parsed.issueId, transition: {
              version: parsed.version, status: parsed.status, ...(parsed.statusId ? { statusId: parsed.statusId } : {}), ...(parsed.handoff ? { handoff: parsed.handoff } : {}),
            },
          },
          finish: issueAnswer(work, call, {}),
        };
      },
    }, {
      name: 'work_terminate_issue',
      action: 'terminate_issue',
      // Terminating is the transition the Agent always has confirmed (see agentConfirm.when).
      risk: 'confirm',
      scopes: [PROJECT_SCOPE],
      description: '为当前项目中的一个未结束工作项准备“终止”（进入已取消阶段）的待确认操作（仅项目管理员）；不会立即生效，需用户确认。必须给出原因：duplicate 重复、wont_do 不做、cannot_reproduce 无法复现、superseded 被替代、other 其他（须写说明）。终止的工作项不计入吞吐和延期，出现在“终止池”，之后可用 work_restore_issue 恢复。',
      input: terminateIssueToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, true),
      async bind(call, parsed: z.infer<typeof terminateIssueToolInputSchema>) {
        await bindProjectWrite(work, call, true, [parsed.issueId]);
        return {
          input: {
            issueId: parsed.issueId, transition: {
              version: parsed.version, status: 'cancelled', cancellation: parsed.cancellation,
              ...(parsed.statusId ? { statusId: parsed.statusId } : {}), ...(parsed.cascadeChildren ? { cascadeChildren: true } : {}),
            },
          },
        };
      },
    }],
    agentConfirm: {
      when: input => input.transition.status === 'cancelled',
      async preview(actor, input) {
        const issue = await work.getIssue(actor, input.issueId);
        if (issue.rowVersion !== input.transition.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已变更，请刷新后重试');
        return { subject: issueRef(issue.id), summary: `终止工作项「${issue.title}」${cancellationText(input.transition.cancellation)}${input.transition.cascadeChildren ? '，并终止其未结束的子项' : ''}` };
      },
    },
    async execute(actor, input, via) {
      const before = await work.getIssue(actor, input.issueId);
      const issue = await work.transitionIssue(
        actor, input.issueId, input.transition, via.kind === 'agent' ? via.run : undefined, via.kind === 'automation' || via.kind === 'mcp' ? via.kind : undefined,
      );
      const cascade = input.transition.cascadeChildren ? '，并取消其未结束的子项' : '';
      const why = input.transition.status === 'cancelled' ? cancellationText(input.transition.cancellation) : '';
      return {
        result: issue, subject: issueRef(issue.id), summary: `将工作项「${issue.title}」改为「${issue.statusName}」${why}${cascade}`,
        changes: [{ label: '状态', before: before.statusName, after: issue.statusName }],
      };
    },
  };

  // Not undoable, like transitions; restores terminated (or finished) work to the backlog for planning again.
  const reopenIssue: CommandDefinition<z.output<typeof reopenIssueCommandInput>, IssueView> = {
    name: 'work.reopen_issue',
    owner: 'work',
    risk: 'direct',
    irreversible: '恢复或重新打开工作项不支持撤销',
    input: reopenIssueCommandInput,
    tool: {
      name: 'work_restore_issue',
      action: 'restore_issue',
      scopes: [PROJECT_SCOPE],
      description: '把已终止（已取消）或已完成的工作项恢复到“待规划”阶段的默认状态（仅项目管理员），清空负责人与排期；必须说明原因。不可撤销，执行前请向用户确认。',
      input: restoreIssueToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, true),
      async bind(call, parsed: z.infer<typeof restoreIssueToolInputSchema>) {
        await bindProjectWrite(work, call, true, [parsed.issueId]);
        return { input: { issueId: parsed.issueId, reopen: { version: parsed.version, reason: parsed.reason } }, finish: issueAnswer(work, call, { manager: true }) };
      },
    },
    async execute(actor, input) {
      const before = await work.getIssue(actor, input.issueId);
      const issue = await work.reopenIssue(actor, input.issueId, input.reopen);
      return {
        result: issue, subject: issueRef(issue.id),
        summary: `${before.status === 'cancelled' ? '恢复' : '重新打开'}工作项「${issue.title}」到「${issue.statusName}」：${input.reopen.reason.slice(0, 80)}`,
        changes: [{ label: '状态', before: before.statusName, after: issue.statusName }],
      };
    },
  };

  // Undoable: unfreezing puts it back as it was. The Agent's freeze waits for the actor's confirmation.
  const freezeIssue: CommandDefinition<z.output<typeof freezeIssueCommandInput>, IssueView> = {
    name: 'work.freeze_issue',
    owner: 'work',
    risk: 'direct',
    input: freezeIssueCommandInput,
    tool: {
      name: 'work_freeze_issue',
      action: 'freeze_issue',
      scopes: [PROJECT_SCOPE],
      description: '为当前项目中的一个工作项准备“冻结”的待确认操作（仅项目管理员）；需用户确认后生效。冻结后工作项仍可见，但除评论和解冻外的修改都会被拒绝（ISSUE_FROZEN）。须给出原因。',
      input: freezeIssueToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, true),
      async bind(call, parsed: z.infer<typeof freezeIssueToolInputSchema>) {
        await bindProjectWrite(work, call, true, [parsed.issueId]);
        return { input: { issueId: parsed.issueId, freeze: { version: parsed.version, reason: parsed.reason } } };
      },
    },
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
        undo: { issueId: issue.id, rowVersion: issue.rowVersion }, changes: [{ label: '冻结', before: '未冻结', after: '已冻结' }],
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
    tool: {
      name: 'work_unfreeze_issue',
      action: 'unfreeze_issue',
      scopes: [PROJECT_SCOPE],
      description: '解冻当前项目中一个已冻结的工作项（仅项目管理员），之后可以照常修改。可撤销。',
      input: issueVersionToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, true),
      async bind(call, parsed: z.infer<typeof issueVersionToolInputSchema>) {
        await bindProjectWrite(work, call, true, [parsed.issueId]);
        return { input: { issueId: parsed.issueId, unfreeze: { version: parsed.version } }, finish: issueAnswer(work, call, { manager: true }) };
      },
    },
    async execute(actor, input) {
      const before = await work.getIssue(actor, input.issueId);
      const issue = await work.unfreezeIssue(actor, input.issueId, input.unfreeze);
      return {
        result: issue, subject: issueRef(issue.id), summary: `解冻工作项「${issue.title}」`,
        undo: { issueId: issue.id, rowVersion: issue.rowVersion, reason: before.frozen?.reason ?? '恢复冻结' },
        changes: [{ label: '冻结', before: '已冻结', after: '未冻结' }],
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
    tool: {
      name: 'work_copy_issue',
      action: 'copy_issue',
      scopes: [PROJECT_SCOPE],
      description: '复制当前项目中的一个工作项：复制标题、描述、验收标准、类型、优先级、标签和模块，放在同一父项下；不复制人员、日期和历史。可选同时复制未取消的子项并保持层级。建单规则同 work_create_issue（成员复制的进入待分诊）。可撤销（撤销即终止副本）。',
      input: copyIssueToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, false),
      async bind(call, parsed: z.infer<typeof copyIssueToolInputSchema>) {
        const { authorization } = await bindProjectWrite(work, call, false, [parsed.issueId]);
        return {
          input: { issueId: parsed.issueId, copy: { ...(parsed.title ? { title: parsed.title } : {}), includeChildren: parsed.includeChildren ?? false } },
          finish: async (result, activity) => {
            await recordIssueResults(call, work, [result.issue], { manager: authorization.membership.role === 'manager' });
            return { ...result.issue, copiedChildren: result.childCount, activity };
          },
        };
      },
    },
    async execute(actor, input) {
      const source = await work.getIssue(actor, input.issueId);
      const copied = await work.copyIssue(actor, input.issueId, input.copy);
      return {
        result: copied, subject: issueRef(copied.issueId),
        summary: `从 ${source.key}「${source.title}」复制出 ${copied.key}「${copied.title}」${copied.childCount ? `，连同 ${copied.childCount} 个子项` : ''}`,
        undo: { issueId: copied.issueId, rowVersion: copied.issue.rowVersion },
        changes: [...createdIssueChanges(copied.issue), ...(copied.childCount ? [{ label: '复制的子项', before: null, after: `${copied.childCount} 个` }] : [])],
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

  // Confirmed first when the Agent asks. Not undone as such: moving it back gives it its old number there again.
  const moveIssue: CommandDefinition<z.output<typeof moveIssueCommandInput>, IssueMoveResult & { issue: IssueView }> = {
    name: 'work.move_issue_to_project',
    owner: 'work',
    risk: 'direct',
    irreversible: '移动不支持撤销；可以把它移回原项目，原编号会恢复',
    input: moveIssueCommandInput,
    tool: {
      name: 'work_move_issue_to_project',
      action: 'move_issue_to_project',
      scopes: [PROJECT_SCOPE],
      description: '为当前项目中的一个工作项准备“移动到另一个项目”的待确认操作（仅项目管理员；用户须能在目标项目建单），需用户确认后生效。连同全部子项一起移动，保留讨论、附件和历史，换成目标项目的新编号，旧编号仍能找到它；原有父项时会脱离父项；移回原项目时恢复原编号。目标项目的项目管理员移入的保持阶段，其他人移入的进入目标项目的待分诊。目前只能移动待分诊、待规划或已取消、未分派、没有安排和代码关联的工作项；不满足时返回 ISSUE_MOVE_BLOCKED 并列出全部原因。标签不在目标标签库的会去掉，模块和里程碑会清空（可用 moduleId/milestoneId 选目标项目的），不能在目标项目担任角色的人会从角色上移除。可同时改类型（kind），例如把需求、缺陷转成任务。',
      input: moveIssueToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, true),
      async bind(call, parsed: z.infer<typeof moveIssueToolInputSchema>) {
        await bindProjectWrite(work, call, true, [parsed.issueId]);
        const { issueId, ...options } = parsed;
        const preview = await work.previewIssueMove(call.actor, issueId, options);
        if (preview.blockers.length > 0) {
          throw new DomainError(409, 'ISSUE_MOVE_BLOCKED', `不能移动：${preview.blockers.map(blocker => `${blocker.key} ${blocker.message}`).join('；')}`.slice(0, 1000), { blockers: preview.blockers });
        }
        return {
          input: { issueId, move: { ...options, version: preview.version, previewHash: preview.previewHash } },
          finish: async ({ issue: _issue, ...result }, activity) => ({ ...result, activity }),
        };
      },
    },
    agentConfirm: {
      async preview(actor, input) {
        const { version: _version, previewHash: _hash, ...options } = input.move;
        return { subject: issueRef(input.issueId), summary: moveSummary(await work.previewIssueMove(actor, input.issueId, options)) };
      },
    },
    async execute(actor, input, via) {
      const { result, issue } = await work.moveIssue(actor, input.issueId, input.move, via.kind === 'ui' ? 'ui' : via.kind);
      const others = result.movedCount - 1;
      return {
        result: { ...result, issue }, subject: issueRef(issue.id),
        summary: `把 ${result.previousKey}「${issue.title}」从「${result.source.name}」移到「${result.target.name}」，新编号 ${result.key}${others ? `，连同 ${others} 个子项` : ''}`,
        changes: [
          { label: '项目', before: result.source.name, after: result.target.name },
          { label: '编号', before: result.previousKey, after: result.key },
        ],
      };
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

  // Silencing on Feishu is the actor's own setting; undo puts back what they had before.
  const feishuMuteCommand = (name: 'work.mute_issue_feishu' | 'work.unmute_issue_feishu', muted: boolean): CommandDefinition<z.output<typeof watchIssueCommandInput>, IssueWatchView> => ({
    name,
    owner: 'work',
    risk: 'direct',
    quiet: true,
    input: watchIssueCommandInput,
    async execute(actor, input) {
      const issue = await work.getIssue(actor, input.issueId);
      const { view, previous } = await work.setIssueFeishuMute(actor, input.issueId, muted);
      return {
        result: view, subject: issueRef(issue.id), summary: `${muted ? '在飞书静音' : '取消飞书静音'}工作项「${issue.title}」`,
        undo: { issueId: issue.id, previous },
      };
    },
    async undo(actor, data) {
      const { issueId, previous } = z.object({ issueId: id, previous: z.boolean() }).parse(data);
      await work.setIssueFeishuMute(actor, issueId, previous);
    },
  });

  // Not undoable: the message has gone out.
  const nudgeHandler: CommandDefinition<z.output<typeof nudgeHandlerCommandInput>, IssueNudgeResult> = {
    name: 'work.nudge_handler',
    owner: 'work',
    risk: 'direct',
    irreversible: '催办消息已经发出，不能撤回',
    input: nudgeHandlerCommandInput,
    tool: {
      name: 'work_nudge_handler',
      action: 'nudge_handler',
      scopes: [PROJECT_SCOPE],
      description: '以用户本人名义催办工作项的当前处理人（没有处理人时为负责人），通过站内和飞书通知，附上一句话。同一人对同一工作项 24 小时内只能催一次（ISSUE_NUDGE_TOO_SOON）。消息发出后不能撤回：请先替用户起草 message（简短、礼貌、说清需要什么），给用户看过并同意后再调用。',
      input: nudgeHandlerToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, false),
      async bind(call, parsed: z.infer<typeof nudgeHandlerToolInputSchema>) {
        await bindProjectWrite(work, call, false, [parsed.issueId]);
        return { input: { issueId: parsed.issueId, nudge: { message: parsed.message ?? '' } }, finish: async (nudge, activity) => ({ nudge, activity }) };
      },
    },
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
    tool: {
      name: 'work_set_parent',
      action: 'set_parent',
      scopes: [PROJECT_SCOPE],
      description: '把工作项挂到同项目另一工作项下，parentId 为 null 则移出（仅项目管理员）。不能成环，最多 3 层。可撤销。',
      input: setParentToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, true),
      async bind(call, parsed: z.infer<typeof setParentToolInputSchema>) {
        await bindProjectWrite(work, call, true, [parsed.issueId, parsed.parentId]);
        return { input: { issueId: parsed.issueId, parent: { version: parsed.version, parentId: parsed.parentId } }, finish: issueAnswer(work, call, { manager: true }) };
      },
    },
    async execute(actor, input) {
      const before = await work.getIssue(actor, input.issueId);
      const moved = await work.setParent(actor, input.issueId, input.parent);
      return {
        result: moved, subject: issueRef(moved.id),
        summary: moved.parent ? `把工作项「${moved.title}」挂到「${moved.parent.title}」下` : `把工作项「${moved.title}」从「${before.parent?.title ?? '父项'}」下移出`,
        undo: { issueId: moved.id, rowVersion: moved.rowVersion, previousParentId: before.parentId },
        changes: [{ label: '父项', before: parentText(before), after: parentText(moved) }],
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
    tool: {
      name: 'work_move_issue_status',
      action: 'move_issue_status',
      scopes: [PROJECT_SCOPE],
      description: '把工作项移到同一阶段内的另一个状态（如进行中阶段内从“开发中”移到“测试中”），不改变阶段；跨阶段请用对应的流转工具。当前处理人（没有处理人时为负责人）或项目管理员可移动进行中的工作，已结束工作的状态（结论）只有项目管理员能改。目标状态有移交要求时（见 work_get_transitions 的 handoff、requiresNote、entryFields）须提供 handoff。移交给他人前请先向用户确认人选。条件未满足时不执行，返回 status: blocked 与全部 blockers。可撤销。',
      input: moveIssueStatusToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, false),
      blocked: true,
      async bind(call, parsed: z.infer<typeof moveIssueStatusToolInputSchema>) {
        await bindProjectWrite(work, call, false, [parsed.issueId]);
        return {
          input: {
            issueId: parsed.issueId, move: {
              version: parsed.version, statusId: parsed.statusId, ...(parsed.note ? { note: parsed.note } : {}), ...(parsed.handoff ? { handoff: parsed.handoff } : {}),
            },
          },
          finish: issueAnswer(work, call, {}),
        };
      },
    },
    async execute(actor, input, via) {
      const before = await work.getIssue(actor, input.issueId);
      const moved = await work.moveIssueStatus(
        actor, input.issueId, input.move, via.kind === 'agent' ? via.run : undefined, via.kind === 'automation' || via.kind === 'mcp' ? { via: via.kind } : {},
      );
      const target = (await work.listStatuses(actor, moved.projectId)).find(status => status.id === moved.statusId);
      return {
        result: moved, subject: issueRef(moved.id), summary: `将工作项「${moved.title}」移到「${target?.name ?? moved.status}」`,
        undo: { issueId: moved.id, rowVersion: moved.rowVersion, previousStatusId: before.statusId },
        changes: [{ label: '状态', before: before.statusName, after: target?.name ?? moved.statusName }],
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
    tool: {
      name: 'work_claim_issue',
      action: 'claim_issue',
      scopes: [PROJECT_SCOPE],
      description: '以用户本人认领一个待认领的工作项（awaitingClaim 为 true）：项目按可担任角色限定时，用户须设为可担任该角色；认领后成为该角色的人和当前处理人。可撤销。',
      input: issueVersionToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, false),
      async bind(call, parsed: z.infer<typeof issueVersionToolInputSchema>) {
        await bindProjectWrite(work, call, false, [parsed.issueId]);
        return { input: { issueId: parsed.issueId, claim: { version: parsed.version } }, finish: issueAnswer(work, call, {}) };
      },
    },
    async execute(actor, input, via) {
      const issue = await work.claimIssue(actor, input.issueId, input.claim, via.kind === 'agent' ? via.run : undefined);
      return {
        result: issue, subject: issueRef(issue.id), summary: `认领工作项「${issue.title}」`, undo: { issueId: issue.id, rowVersion: issue.rowVersion },
        changes: [{ label: '处理人', before: '待认领', after: issue.handler?.name ?? null }],
      };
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
    irreversible: '打回计入工作项的历史，不支持撤销',
    input: sendBackIssueCommandInput,
    tool: {
      name: 'work_send_back_issue',
      action: 'send_back_issue',
      scopes: [PROJECT_SCOPE],
      description: '把工作项打回到它进入当前状态之前的状态（见 work_get_transitions 的 sendBack），由那里的处理人重新处理；必须给出原因，并计入打回次数。只能在同一阶段内打回，或从待验收打回进行中。当前处理人或项目管理员可以打回。不可撤销，执行前请向用户确认原因。',
      input: sendBackToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, false),
      async bind(call, parsed: z.infer<typeof sendBackToolInputSchema>) {
        await bindProjectWrite(work, call, false, [parsed.issueId]);
        return { input: { issueId: parsed.issueId, sendBack: { version: parsed.version, reason: parsed.reason } }, finish: issueAnswer(work, call, {}) };
      },
    },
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
    tool: {
      name: 'work_comment_issue',
      action: 'comment_issue',
      scopes: [PROJECT_SCOPE],
      description: '以当前用户身份在当前项目的一个工作项下发表 Markdown 评论；发表后立即可见，用户可撤销最近一次 Agent 操作。',
      input: commentIssueToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, false),
      async bind(call, parsed: z.infer<typeof commentIssueToolInputSchema>) {
        await bindProjectWrite(work, call, false, [parsed.issueId]);
        return {
          input: { resource: { owner: 'work', type: 'issue', id: parsed.issueId, contractVersion: CONTRACT_VERSION }, content: { version: 2, markdown: parsed.markdown } },
          finish: async (comment, activity) => ({ commentId: comment.id, activity }),
        };
      },
    },
    async execute(actor, input) {
      const comment = await collaboration.publishComment(actor, input.resource, createThreadCommentInputSchema.parse({
        content: input.content, parentId: input.parentId, idempotencyKey: input.idempotencyKey ?? randomUUID(),
      }));
      return {
        result: comment, subject: input.resource, summary: input.parentId ? '回复评论' : '发表评论',
        undo: { commentId: comment.id, revision: comment.revision },
        changes: [{ label: input.parentId ? '回复' : '评论', before: null, after: excerpt(input.content.markdown) }],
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
    tool: {
      name: 'work_assign_simple_issue',
      action: 'assign_simple_issue',
      scopes: [PROJECT_SCOPE],
      description: '为简洁协作的工作项准备“分派给某位成员”的待确认操作（仅项目管理员）；不会立即生效，需用户确认。严格安排的工作项请改用提案。personId 必须来自候选人工具。',
      input: assignSimpleIssueToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, true),
      async bind(call, { issueId, ...assignment }: z.infer<typeof assignSimpleIssueToolInputSchema>) {
        await bindProjectWrite(work, call, true, [issueId]);
        return { input: { issueId, assignment } };
      },
    },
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
    tool: {
      name: 'work_batch_update_issues',
      action: 'batch_update_issues',
      scopes: [PROJECT_SCOPE],
      description: '为当前项目中多个工作项（最多 20 个）准备批量修改或批量流转的待确认操作；不会立即生效，需用户确认。可改字段、加减标签（addLabels/removeLabels，不影响其他标签）、父项、同阶段内的状态，或用 transition 流转到另一阶段。确认后逐项执行：失败的项（无权限、版本已变、门禁未满足等）保持原状，其余照常生效，结果逐项列出原因；流转逐项检查门禁，请在告知用户时说明可能有部分项因门禁未满足而不流转。每项必须提供最近读取到的 version。',
      input: batchUpdateIssuesToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, true),
      async bind(call, { items }: z.infer<typeof batchUpdateIssuesToolInputSchema>) {
        await bindProjectWrite(work, call, true, items.map(item => item.issueId));
        return {
          input: {
            items: items.map(({ issueId, version, addLabels, removeLabels, parentId, statusId, transition, ...changes }) => ({
              issueId, version,
              ...(Object.keys(changes).length > 0 ? { changes } : {}),
              ...(addLabels ? { addLabels } : {}), ...(removeLabels ? { removeLabels } : {}),
              ...(parentId !== undefined ? { parentId } : {}), ...(statusId ? { statusId } : {}), ...(transition ? { transition } : {}),
            })),
          },
        };
      },
    },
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
          const { issue, command, summary, eventPayload, changes } = await applyBatchItem(runtime, work, actor, item, run);
          results.push({ issueId: item.issueId, ok: true, issue });
          records.push({ command, subject: issueRef(issue.id), summary, changes, ...(eventPayload ? { eventPayload } : {}) });
        } catch (error) {
          results.push({ issueId: item.issueId, ok: false, error: await withTransitionBlockers(work, actor, item, batchItemError(error)) });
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
    tool: {
      name: 'work_set_dependencies',
      action: 'set_dependencies',
      scopes: [PROJECT_SCOPE],
      description: '为当前项目中的一个工作项准备“设置依赖”的待确认操作（仅项目管理员）：给出完整依赖列表，替换现有依赖；需用户确认后生效。',
      input: setDependenciesToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, true),
      async bind(call, { issueId, version, dependencies }: z.infer<typeof setDependenciesToolInputSchema>) {
        await bindProjectWrite(work, call, true, [issueId]);
        return { input: { issueId, dependencies: { version, dependencies } } };
      },
    },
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
    tool: {
      name: 'work_message_people',
      action: 'message_people',
      scopes: [PROJECT_SCOPE],
      description: '就当前项目中的一个工作项，以用户本人名义给指定项目成员发站内与飞书消息；准备后需用户确认才发送。适合提醒、请求协助或同步进展。',
      input: messagePeopleToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, false),
      async bind(call, { issueId, personIds, message }: z.infer<typeof messagePeopleToolInputSchema>) {
        await bindProjectWrite(work, call, false, [issueId]);
        return { input: { issueId, personIds, message } };
      },
    },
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

  return [createDeliverableSlot, updateDeliverableSlot, reorderDeliverableSlots, deleteDeliverableSlot, createIssue, updateIssue, transitionIssue, reopenIssue, freezeIssue, unfreezeIssue, copyIssue, moveIssue, watchCommand('work.watch_issue', true),
    watchCommand('work.unwatch_issue', false), feishuMuteCommand('work.mute_issue_feishu', true), feishuMuteCommand('work.unmute_issue_feishu', false), nudgeHandler, setParent, splitIssue, moveIssueStatus, claimIssue, sendBackIssue, reorderIssue, publishComment, assignSimpleIssue, batchUpdateIssues, setDependencies, messagePeople];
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
  milestoneId: '里程碑', labels: '标签', collaboratorIds: '协作人',
};

/**
 * One item of a batch. An edit runs in one transaction (parent first, as the tree lock must come before row locks;
 * then fields and labels; then the status within the stage); a move to another stage is a transition of its own.
 */
async function applyBatchItem(
  runtime: Runtime, work: WorkService, actor: Actor, item: BatchItem, run: { id: string; token: string } | undefined,
): Promise<{ issue: IssueView; command: string; summary: string; eventPayload?: Record<string, unknown>; changes: ActivityChange[] }> {
  if (item.transition) {
    const before = await work.getIssue(actor, item.issueId);
    const issue = await work.transitionIssue(actor, item.issueId, { version: item.version, ...item.transition }, run);
    return {
      issue, command: 'work.transition_issue', summary: `批量流转：将工作项「${issue.title}」改为「${issue.statusName}」`,
      changes: [{ label: '状态', before: before.statusName, after: issue.statusName }],
    };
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
      const edited = current;
      current = await work.updateIssue(actor, item.issueId, { version: current.rowVersion, ...fields });
      changed.push(...changedIssueFields(edited, current).map(field => batchFieldNames[field]));
    }
    if (item.statusId !== undefined && item.statusId !== current.statusId) {
      current = await work.moveIssueStatus(actor, item.issueId, { version: current.rowVersion, statusId: item.statusId }, run);
      changed.push('状态');
    }
    const command = names.length > 0 || changed.length === 0 ? 'work.update_issue' : changed[0] === '状态' ? 'work.move_issue_status' : 'work.set_parent';
    return {
      issue: current, command, eventPayload: command === 'work.update_issue' ? { changedFields: changedIssueFields(before, current) } : undefined,
      changes: await issueChanges(work, actor, before, current),
      summary: changed.length > 0 ? `批量修改工作项「${current.title}」的 ${[...new Set(changed)].join('、')}` : `批量修改工作项「${current.title}」：无需改动`,
    };
  });
}

/** Longer text (a description, a comment) shown in a change as one shortened line. */
function excerpt(value: string): string | null {
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

function parentText(issue: Pick<IssueView, 'parent'>): string | null {
  return issue.parent ? `${issue.parent.key}「${issue.parent.title}」` : null;
}

function createdIssueChanges(issue: IssueView): ActivityChange[] {
  return [
    { label: '新建工作项', before: null, after: `${issue.key}「${issue.title}」` },
    ...(issue.parent ? [{ label: '父项', before: null, after: parentText(issue) }] : []),
  ];
}

/**
 * What changed between two versions of a work item, as the person saw them: parent, status and each edited field,
 * with people, modules and milestones by name. Names come from the project the person just changed, read with their
 * own access; a name that can no longer be found shows as such rather than as an id.
 */
async function issueChanges(work: WorkService, actor: Actor, before: IssueView, after: IssueView): Promise<ActivityChange[]> {
  const changes: ActivityChange[] = [];
  if (before.parentId !== after.parentId) changes.push({ label: '父项', before: parentText(before), after: parentText(after) });
  if (before.statusId !== after.statusId) changes.push({ label: '状态', before: before.statusName, after: after.statusName });
  const lookups = new Map<string, Promise<Map<string, string>>>();
  const named = async (kind: 'people' | 'modules' | 'milestones', id: string | null): Promise<string | null> => {
    if (!id) return null;
    if (!lookups.has(kind)) {
      const load = kind === 'people' ? work.listPeople(actor, after.projectId) : kind === 'modules' ? work.listModules(actor, after.projectId) : work.listMilestones(actor, after.projectId);
      lookups.set(kind, load.then(rows => new Map(rows.map(row => [row.id, row.name] as const))).catch(() => new Map()));
    }
    return (await lookups.get(kind)!).get(id) ?? '（已无法显示）';
  };
  const display = async (field: typeof editableIssueFields[number], issue: IssueView): Promise<string | null> => {
    switch (field) {
      case 'body': case 'acceptance': return excerpt(issue[field]);
      case 'priority': return issue.priorityLabel;
      case 'kind': return issue.kindLabel;
      case 'severity': return issue.severityLabel;
      case 'estimateHours': return issue.estimateHours === null ? null : `${issue.estimateHours} 小时`;
      case 'reviewerId': case 'testerId': case 'acceptorId': case 'releaserId': return named('people', issue[field]);
      case 'moduleId': return named('modules', issue.moduleId);
      case 'milestoneId': return named('milestones', issue.milestoneId);
      case 'labels': return issue.labels.length > 0 ? issue.labels.join('、') : null;
      case 'collaboratorIds': return issue.collaborators.length > 0 ? issue.collaborators.map(person => person.name).join('、') : null;
      default: return issue[field];
    }
  };
  for (const field of changedIssueFields(before, after)) {
    changes.push({ label: batchFieldNames[field], before: await display(field, before), after: await display(field, after) });
  }
  return changes;
}

/** The editable fields whose values differ between two versions of a work item, for `field_changed` automations. */
export function changedIssueFields(before: IssueView, after: IssueView): Array<typeof editableIssueFields[number]> {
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
/**
 * A move refused for who is making it (or because there is no such move from here) stops before its conditions are
 * checked; the conditions still unmet are added, so the person learns both what to ask for and what is left to do.
 */
async function withTransitionBlockers(
  work: WorkService, actor: Actor, item: BatchItem, error: { code: string; message: string; blockers?: TransitionBlocker[] },
): Promise<{ code: string; message: string; blockers?: TransitionBlocker[] }> {
  if (!item.transition || error.blockers?.length) return error;
  try {
    const check = await work.checkIssueTransition(actor, item.issueId, {
      status: item.transition.status, ...(item.transition.statusId ? { statusId: item.transition.statusId } : {}),
    });
    return check.blockers.length ? { ...error, blockers: check.blockers } : error;
  } catch {
    return error;
  }
}

function batchItemError(error: unknown): { code: string; message: string; blockers?: TransitionBlocker[] } {
  if (error instanceof DomainError) {
    const blockers = error.details?.blockers;
    return { code: error.code, message: error.message, ...(Array.isArray(blockers) ? { blockers: blockers as TransitionBlocker[] } : {}) };
  }
  if (error instanceof z.ZodError) return { code: 'VALIDATION_FAILED', message: error.issues[0]?.message ?? '输入不正确' };
  throw error;
}
