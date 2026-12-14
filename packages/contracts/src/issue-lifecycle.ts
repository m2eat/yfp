import { z } from 'zod';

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

/** The roles on a work item whose holder watches it without asking, in the order they are shown. */
export const issueWatchRoles = ['creator', 'assignee', 'reviewer', 'tester', 'acceptor', 'releaser', 'handler', 'collaborator'] as const;
export type IssueWatchRole = typeof issueWatchRoles[number];
export const issueWatchRoleLabels: Record<IssueWatchRole, string> = {
  creator: '创建人', assignee: '负责人', reviewer: '评审人', tester: '测试人', acceptor: '验收人', releaser: '发布人', handler: '当前处理人', collaborator: '协作人',
};

/** Whether the viewer watches the work item, and why: by choice, or because they hold a role on it. */
export type IssueWatchView = {
  issueId: string; watching: boolean;
  /** The roles the viewer holds on the item now: they watch because of them unless they opted out. */
  implicit: IssueWatchRole[];
  /** The viewer's own choice: `true` watches, `false` opted out, `null` none (roles alone decide). */
  choice: boolean | null;
  watcherCount: number;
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
