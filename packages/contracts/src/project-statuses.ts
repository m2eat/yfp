import type { IssueCancelReason } from './issue-lifecycle.js';
import { z } from 'zod';
import type { IssueStatus } from './index.js';
import type { IssuePriority } from './priorities.js';
import { issueRoleSchema, type AppointedIssueRole, type HandlerScope, type IssueRole, type ProjectRoleView } from './issue-roles.js';
import type { ProjectKindView, ProjectSeverityView } from './issue-kinds.js';
import type { ProjectHandlerRuleView, ProjectStatusRuleView } from './status-rules.js';
import type { ProjectDeliverableSlotView } from './deliverables.js';

/** Tag colors a project status may use. */
export const projectStatusColors = ['grey', 'blue', 'cyan', 'green', 'orange', 'red', 'purple', 'violet', 'indigo', 'teal', 'amber', 'pink'] as const;
export type ProjectStatusColor = typeof projectStatusColors[number];

/** A project's named position inside one fixed stage (`IssueStatus`). */
export type ProjectStatusView = {
  id: string; projectId: string; name: string; stage: IssueStatus; color: ProjectStatusColor; position: number;
  description: string; archived: boolean; rowVersion: number;
  /** The role that handles work in this status; null means nobody in particular. */
  handlerRole: IssueRole | null;
  /** Work may enter with nobody in the handler role and wait for a member with the role's duty to claim it. */
  claimable: boolean;
  /** Moving work here needs a note, and a value for each entry field. */
  requiresNote: boolean; entryFields: string[];
  /** A soft cap on open work in the status; null for none. */
  wipLimit: number | null;
};

/**
 * What a move into a status hands over: the person for the status's handler role (written to that role on the issue),
 * a note, and the entry fields by name.
 */
export const handoffInputSchema = z.object({
  handlerId: z.uuid().optional(),
  note: z.string().trim().min(1).max(2_000).optional(),
  fields: z.record(z.string().trim().min(1).max(30), z.string().trim().max(500)).optional(),
}).strict();
export type HandoffInput = z.input<typeof handoffInputSchema>;

/** Moves an issue to another status of its current stage. */
export const moveIssueStatusInputSchema = z.object({
  version: z.number().int().positive(), statusId: z.uuid(), note: z.string().trim().min(1).max(2_000).optional(),
  handoff: handoffInputSchema.optional(),
}).strict();

export type MoveIssueStatusInput = z.input<typeof moveIssueStatusInputSchema>;

export type StatusChangeVia = 'ui' | 'agent' | 'automation' | 'mcp' | 'webhook' | 'system';
export type IssueStatusChangeView = {
  id: string; issueId: string; fromStatusId: string | null; toStatusId: string; fromStage: IssueStatus | null; toStage: IssueStatus;
  actorId: string; via: StatusChangeVia; runId: string | null; note: string | null; createdAt: string;
  fromHandlerId: string | null; toHandlerId: string | null; fields: Array<{ label: string; value: string }> | null; sentBack: boolean;
  /** Set on the change into the cancelled stage when a reason was given. */
  cancelReason: IssueCancelReason | null;
};

/** Default names of the fixed stages. */
export const issueStageLabels: Record<IssueStatus, string> = {
  triage: '待分诊', backlog: '待规划', planned: '已计划', active: '进行中', review: '待验收', done: '已完成', cancelled: '已取消',
};
/** Who handles work in a new status of each stage: the assignee does the work, the acceptor accepts it, closed work has nobody. */
export const defaultHandlerRoles: Record<IssueStatus, IssueRole | null> = {
  triage: null, backlog: null, planned: 'assignee', active: 'assignee', review: 'acceptor', done: null, cancelled: null,
};
/** Stages a project may switch off; review only while no work follows the strict workflow. */
export const optionalStages = ['triage', 'review'] as const satisfies readonly IssueStatus[];
export type OptionalStage = typeof optionalStages[number];
export const defaultPriorityColors: Record<IssuePriority, ProjectStatusColor> = { urgent: 'red', high: 'orange', medium: 'blue', low: 'grey', none: 'grey' };

/** Stages whose entry the project's switchable gates guard. */
export const gatedStages = ['review', 'done'] as const satisfies readonly IssueStatus[];
export type GatedStage = typeof gatedStages[number];
/**
 * The switchable gates on entering a stage: all children finished (done or cancelled), and all bugs linked by `relates`
 * (either way round) finished.
 */
export const stageGatesSchema = z.object({ childrenClosed: z.boolean(), linkedBugsClosed: z.boolean() }).strict();
export type StageGates = z.infer<typeof stageGatesSchema>;

export type ProjectStageView = {
  stage: IssueStatus; label: string; defaultLabel: string; enabled: boolean; optional: boolean; issueCount: number;
  /** For `review` and `done` only; null for the other stages. */
  gates: StageGates | null;
};
export type ProjectWorkflowStatusView = ProjectStatusView & { issueCount: number };
export type ProjectPriorityView = {
  level: IssuePriority; label: string; defaultLabel: string; color: ProjectStatusColor; description: string; enabled: boolean;
  /** `medium` is the default level and stays enabled. */
  required: boolean;
};
/** How a project names and shows its stages, statuses, priority levels, roles and work item types. */
export type ProjectWorkflowView = {
  projectId: string; canEdit: boolean;
  /** Who may hold the project's work-item roles. */
  handlerScope: HandlerScope;
  stages: ProjectStageView[]; statuses: ProjectWorkflowStatusView[]; priorities: ProjectPriorityView[]; roles: ProjectRoleView[]; kinds: ProjectKindView[]; severities: ProjectSeverityView[];
  /** In the order they are tried; the first matching rule runs. */
  statusRules: ProjectStatusRuleView[];
  /** Per status, in the order they are tried. */
  handlerRules: ProjectHandlerRuleView[];
  /** Per stage, in order, switched-off ones included. */
  deliverableSlots: ProjectDeliverableSlotView[];
};

const label = (max: number) => z.string().trim().max(max).nullable().transform(value => value ? value : null);
const statusName = z.string().trim().min(1).max(30);
const statusDescription = z.string().trim().max(200);
const colorSchema = z.enum(projectStatusColors);
const entryFieldsSchema = z.array(z.string().trim().min(1).max(30)).max(5)
  .refine(labels => new Set(labels).size === labels.length, '必填信息的名称不能重复');

/** An empty or null label restores the default name. */
export const projectStageUpdateInputSchema = z.object({
  label: label(20), enabled: z.boolean(),
  /** `review` and `done` only; left out keeps the gates as they are. */
  gates: stageGatesSchema.optional(),
}).strict();
export type ProjectStageUpdateInput = z.input<typeof projectStageUpdateInputSchema>;
export const projectPriorityUpdateInputSchema = z.object({
  label: label(10), color: colorSchema, description: statusDescription, enabled: z.boolean(),
}).strict();
export type ProjectPriorityUpdateInput = z.input<typeof projectPriorityUpdateInputSchema>;
export const projectStatusCreateInputSchema = z.object({
  name: statusName, stage: z.enum(['triage', 'backlog', 'planned', 'active', 'review', 'done', 'cancelled']),
  color: colorSchema, description: statusDescription.default(''),
  /** Defaults to the stage's usual handler (`defaultHandlerRoles`). */
  handlerRole: issueRoleSchema.nullable().optional(),
  /** Defaults to true for the review stage. */
  claimable: z.boolean().optional(),
  requiresNote: z.boolean().default(false), entryFields: entryFieldsSchema.default([]),
  wipLimit: z.number().int().min(1).max(999).nullable().default(null),
}).strict();
export type ProjectStatusCreateInput = z.input<typeof projectStatusCreateInputSchema>;
export const projectStatusUpdateInputSchema = z.object({
  version: z.number().int().positive(), name: statusName.optional(), color: colorSchema.optional(), description: statusDescription.optional(),
  handlerRole: issueRoleSchema.nullable().optional(), claimable: z.boolean().optional(), requiresNote: z.boolean().optional(),
  entryFields: entryFieldsSchema.optional(), wipLimit: z.number().int().min(1).max(999).nullable().optional(),
}).strict().refine(input => Object.keys(input).length > 1, '请至少修改一项');
export type ProjectStatusUpdateInput = z.input<typeof projectStatusUpdateInputSchema>;
/** The new order of all active statuses of one stage; the first becomes the stage's default. */
export const projectStatusReorderInputSchema = z.object({
  stage: z.enum(['triage', 'backlog', 'planned', 'active', 'review', 'done', 'cancelled']),
  statusIds: z.array(z.uuid()).min(1).max(50).refine(ids => new Set(ids).size === ids.length, '状态不能重复'),
}).strict();
export type ProjectStatusReorderInput = z.input<typeof projectStatusReorderInputSchema>;
/** Work still in the status moves to `moveToStatusId`, another active status of the same stage. */
export const projectStatusArchiveInputSchema = z.object({ version: z.number().int().positive(), moveToStatusId: z.uuid().optional() }).strict();
export type ProjectStatusArchiveInput = z.input<typeof projectStatusArchiveInputSchema>;
export const projectStatusRestoreInputSchema = z.object({ version: z.number().int().positive() }).strict();
export type ProjectStatusRestoreInput = z.input<typeof projectStatusRestoreInputSchema>;

/**
 * What moving to a status would do: `triage` takes work out of triage into backlog, `start`, `submit` and `complete`
 * advance the work, `return` sends reviewed work back,
 * `reopen` brings finished work back, `cancel` closes it and `move` changes status within the stage. `null` means the
 * status cannot be reached from where the work is.
 */
export type IssueTransitionAction = 'triage' | 'start' | 'submit' | 'complete' | 'cancel' | 'return' | 'reopen' | 'move';
export type IssueTransitionOption = {
  statusId: string; statusName: string; statusColor: ProjectStatusColor; stage: IssueStatus;
  /** The stage's first status, where work lands when no status is named. */
  isDefault: boolean;
  action: IssueTransitionAction | null;
  available: boolean;
  /** Why the current user cannot make this move now. */
  reason: string | null;
  /** `return` and `reopen` ask for a reason. */
  needsReason: boolean;
  /**
   * The status's handler role when a person can be named for it (reviewer, tester, acceptor, releaser), with who holds it
   * now; `mustChoose` when nobody does and the status does not let work wait for a claim.
   */
  handoff: { role: AppointedIssueRole; personId: string | null; mustChoose: boolean; claimable: boolean } | null;
  requiresNote: boolean; entryFields: string[];
  /**
   * The unmet conditions of the move when the user could otherwise make it (empty when the move is refused outright or
   * open); the entry note, fields and handler are asked for by the move's form and not listed here.
   */
  blockers: TransitionBlocker[];
};

/** A work item a blocker is about, as the viewer can read it. */
export type TransitionBlockerItem = { id: string; key: string; title: string; state: string; stage: IssueStatus };
/** One unmet condition of a transition, with the work items it is about and what would meet it. */
export type TransitionBlocker = { code: string; message: string; items?: TransitionBlockerItem[]; resolution?: string };
/** Every unmet condition of a transition, not only the first. */
export type TransitionCheck = { allowed: boolean; blockers: TransitionBlocker[] };
/**
 * `work.check_transition`: the conditions of moving the issue to a stage or status now. `refusal` is why the user may
 * not make this move at all (who they are, or no such move from here), apart from the conditions.
 */
export type TransitionCheckView = TransitionCheck & {
  issueId: string; version: number; stage: IssueStatus; statusId: string; statusName: string;
  refusal: { code: string; message: string } | null;
};
export const transitionCheckQuerySchema = z.object({
  status: z.enum(['triage', 'backlog', 'planned', 'active', 'review', 'done', 'cancelled']).optional(),
  statusId: z.uuid().optional(),
}).strict().refine(query => query.status !== undefined || query.statusId !== undefined, '请指定目标阶段或状态');
export type TransitionCheckQuery = z.input<typeof transitionCheckQuerySchema>;
/**
 * Every other active status of the project, as the current user could or could not move the issue there; whether the
 * user can claim the issue from the claim queue; and where sending it back would take it.
 */
export type IssueTransitionsView = {
  issueId: string; version: number; options: IssueTransitionOption[];
  claim: { role: AppointedIssueRole; available: boolean; reason: string | null } | null;
  sendBack: { statusId: string; statusName: string; stage: IssueStatus; available: boolean; reason: string | null } | null;
};

export const claimIssueInputSchema = z.object({ version: z.number().int().positive() }).strict();
export type ClaimIssueInput = z.input<typeof claimIssueInputSchema>;
/** Sends the issue back to the status it came from; the reason is required. */
export const sendBackIssueInputSchema = z.object({ version: z.number().int().positive(), reason: z.string().trim().min(1).max(2_000) }).strict();
export type SendBackIssueInput = z.input<typeof sendBackIssueInputSchema>;

/** Places an issue right after `previousId` and right before `nextId`, its neighbours in the manual order as last seen. */
export const reorderIssueInputSchema = z.object({
  previousId: z.uuid().nullable().default(null), nextId: z.uuid().nullable().default(null),
}).strict().refine(input => input.previousId !== null || input.nextId !== null, '请指定相邻的工作项');
export type ReorderIssueInput = z.input<typeof reorderIssueInputSchema>;
