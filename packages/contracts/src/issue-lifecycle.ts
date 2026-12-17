import { z } from 'zod';
import { issueKindSchema, type IssueKind } from './issue-kinds.js';
import type { AppointedIssueRole } from './issue-roles.js';

/** Why work was terminated (entered the cancelled stage). `other` needs a few words of explanation. */
export const issueCancelReasons = ['duplicate', 'wont_do', 'cannot_reproduce', 'superseded', 'other'] as const;
export const issueCancelReasonSchema = z.enum(issueCancelReasons);
export type IssueCancelReason = z.infer<typeof issueCancelReasonSchema>;
export const issueCancelReasonLabels: Record<IssueCancelReason, string> = {
  duplicate: '重复', wont_do: '不做', cannot_reproduce: '无法复现', superseded: '被替代', other: '其他',
};
/** The reason of a termination and, required for `other`, its explanation; the explanation goes into the status history. */
export const issueCancellationSchema = z.object({
  reason: issueCancelReasonSchema,
  note: z.string().trim().max(500).optional(),
}).strict().refine(value => value.reason !== 'other' || Boolean(value.note), { message: '选择“其他”时请说明原因', path: ['note'] });
export type IssueCancellationInput = z.input<typeof issueCancellationSchema>;

/** Freezes a work item: it stays visible but only comments and unfreezing are allowed until it is unfrozen. */
export const issueFreezeInputSchema = z.object({
  version: z.number().int().positive(),
  reason: z.string().trim().min(1, '请填写冻结原因').max(500),
}).strict();
export type IssueFreezeInput = z.input<typeof issueFreezeInputSchema>;
export const issueUnfreezeInputSchema = z.object({ version: z.number().int().positive() }).strict();
export type IssueUnfreezeInput = z.input<typeof issueUnfreezeInputSchema>;
export type IssueFrozenView = { at: string; byId: string; byName: string; reason: string };

/** Copies a work item's title, text, acceptance, type, priority, labels and module; optionally its children, level by level. */
export const issueCopyInputSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  includeChildren: z.boolean().default(false),
}).strict();
export type IssueCopyInput = z.input<typeof issueCopyInputSchema>;
export type IssueCopyResult = { sourceId: string; issueId: string; key: string; title: string; childCount: number };

/**
 * Moving a work item, with every item under it, to another project of the organization. The choices: the status it lands
 * on (default: the same-named status of the stage it lands in, else that stage's first), a new type for the item itself
 * (needed where the target has switched its type off), and the target's module and milestone for it.
 */
export const issueMoveOptionsSchema = z.object({
  targetProjectId: z.uuid(),
  statusId: z.uuid().optional(),
  kind: issueKindSchema.optional(),
  moduleId: z.uuid().nullable().default(null),
  milestoneId: z.uuid().nullable().default(null),
}).strict();
export type IssueMoveOptions = z.input<typeof issueMoveOptionsSchema>;
/** A move as previewed: the item's version and the preview's hash, so nothing checked has changed since. */
export const issueMoveInputSchema = issueMoveOptionsSchema.extend({
  version: z.number().int().positive(),
  previewHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type IssueMoveInput = z.input<typeof issueMoveInputSchema>;
/** Why one of the items cannot be moved now, and what to do about it. */
export type IssueMoveBlocker = { issueId: string; key: string; title: string; code: string; message: string };
/** A person taken off a role or the collaborators of a moved item: they may not hold it in the target. */
export type IssueMoveRemoval = { issueId: string; key: string; personId: string; name: string; role: AppointedIssueRole | 'collaborator'; reason: string };
export type IssueMoveItemView = {
  issueId: string; key: string; title: string; depth: number;
  fromStage: string; fromStatusName: string; toStage: string; toStatusId: string; toStatusName: string;
};
export type IssueMovePreview = {
  issueId: string; version: number;
  source: { id: string; name: string; key: string };
  target: { id: string; name: string; key: string; manager: boolean };
  /** Everything that stops the move, all at once; the move is possible when empty. */
  blockers: IssueMoveBlocker[];
  /** The item itself first, then the items under it, level by level. */
  items: IssueMoveItemView[];
  /** The key the item is expected to get; the actual number is given out when it moves. */
  expectedKey: string;
  /** The parent the item leaves behind: parents and children stay in one project. */
  detachFrom: { id: string; key: string; title: string } | null;
  kind: { current: IssueKind; next: IssueKind; enabled: IssueKind[] };
  /** The target's statuses the items may land on, for choosing the item's own. */
  statusOptions: Array<{ id: string; name: string; stage: string }>;
  modules: Array<{ id: string; name: string }>;
  milestones: Array<{ id: string; name: string }>;
  dropped: {
    labels: Array<{ issueId: string; key: string; labels: string[] }>;
    modules: Array<{ issueId: string; key: string; name: string }>;
    milestones: Array<{ issueId: string; key: string; name: string }>;
  };
  removedPeople: IssueMoveRemoval[];
  /** Watchers who may read the work now but not in the target. */
  losingAccess: Array<{ personId: string; name: string }>;
  previewHash: string;
};
export type IssueMoveResult = {
  issueId: string; key: string; previousKey: string; movedCount: number;
  source: { id: string; name: string }; target: { id: string; name: string };
};

/** The roles on a work item whose holder watches it without asking, in the order they are shown. */
export const issueWatchRoles = ['creator', 'assignee', 'reviewer', 'tester', 'acceptor', 'releaser', 'handler', 'collaborator'] as const;
export type IssueWatchRole = typeof issueWatchRoles[number];
export const issueWatchRoleLabels: Record<IssueWatchRole, string> = {
  creator: '创建人', assignee: '负责人', reviewer: '评审人', tester: '测试人', acceptor: '验收人', releaser: '发布人', handler: '当前处理人', collaborator: '协作人',
};

export type IssueWatchReason = 'mentioned' | 'commented';
export const issueWatchReasonLabels: Record<IssueWatchReason, string> = { mentioned: '被提及', commented: '参与了讨论' };

/** Whether the viewer watches the work item, and why: by choice, or because they hold a role on it. */
export type IssueWatchView = {
  issueId: string; watching: boolean;
  /** The roles the viewer holds on the item now: they watch because of them unless they opted out. */
  implicit: IssueWatchRole[];
  /** The viewer's own choice: `true` watches, `false` opted out, `null` none (roles alone decide). */
  choice: boolean | null;
  /** Why the viewer watches without having chosen to: mentioned, or took part in the discussion; null otherwise. */
  reason: IssueWatchReason | null;
  watcherCount: number;
  /** Whether the viewer silenced the item on Feishu: only mentions reach them there; the inbox still gets everything. */
  feishuMuted: boolean;
};

export const ISSUE_NUDGE_INTERVAL_HOURS = 24;
/** A nudge to whoever handles the work item now, with a line from the sender. */
export const issueNudgeInputSchema = z.object({
  message: z.string().trim().max(200).default(''),
}).strict();
export type IssueNudgeInput = z.input<typeof issueNudgeInputSchema>;
export type IssueNudgeResult = { issueId: string; recipientId: string; recipientName: string; sentAt: string; nextAllowedAt: string };
/** When the viewer may nudge the handler of the work item again; null when they may now. */
export type IssueNudgeStatusView = { issueId: string; lastSentAt: string | null; nextAllowedAt: string | null };
