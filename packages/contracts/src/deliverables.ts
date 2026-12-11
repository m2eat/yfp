import { z } from 'zod';
import type { IssueStatus } from './index.js';
import { issueKindSchema, type IssueKind } from './issue-kinds.js';

/**
 * What a deliverable slot asks for. Only `pull_request` can be set up for now: it is met by code signals (a linked PR
 * merged into a delivery branch with its required checks passed). `link` and `attachment` are reserved.
 */
export const deliverableKinds = ['pull_request', 'link', 'attachment'] as const;
export type DeliverableKind = typeof deliverableKinds[number];
/** Kinds a project can add slots of today. */
export const openDeliverableKinds = ['pull_request'] as const satisfies readonly DeliverableKind[];
export const deliverableKindLabels: Record<DeliverableKind, string> = { pull_request: 'PR', link: '链接', attachment: '附件' };

/**
 * Stages that can carry slots: leaving the stage forward needs its required slots met. Triage, done and cancelled are
 * left out: work leaves triage by being accepted, and nothing moves forward out of done or cancelled.
 */
export const deliverableStages = ['backlog', 'planned', 'active', 'review'] as const satisfies readonly IssueStatus[];
export type DeliverableStage = typeof deliverableStages[number];
export const deliverableStageSchema = z.enum(deliverableStages);

/** A slot the project sets on a stage; `issueKinds` null means every work item type. */
export type ProjectDeliverableSlotView = {
  id: string; projectId: string; stage: DeliverableStage; name: string; kind: DeliverableKind; required: boolean;
  description: string; issueKinds: IssueKind[] | null; position: number;
  /** Switched off: kept but no longer asked for or shown on work items. */
  archived: boolean;
  rowVersion: number;
};

const slotName = z.string().trim().min(1).max(30);
const slotDescription = z.string().trim().max(200);
const slotIssueKinds = z.array(issueKindSchema).min(1).max(3)
  .refine(kinds => new Set(kinds).size === kinds.length, '类型不能重复').nullable();

export const deliverableSlotCreateInputSchema = z.object({
  stage: deliverableStageSchema, name: slotName, kind: z.enum(openDeliverableKinds).default('pull_request'),
  required: z.boolean().default(true), description: slotDescription.default(''), issueKinds: slotIssueKinds.default(null),
}).strict();
export type DeliverableSlotCreateInput = z.input<typeof deliverableSlotCreateInputSchema>;
export const deliverableSlotUpdateInputSchema = z.object({
  version: z.number().int().positive(), name: slotName.optional(), required: z.boolean().optional(), description: slotDescription.optional(),
  issueKinds: slotIssueKinds.optional(), archived: z.boolean().optional(),
}).strict().refine(input => Object.keys(input).length > 1, '请至少修改一项');
export type DeliverableSlotUpdateInput = z.input<typeof deliverableSlotUpdateInputSchema>;
/** The new order of all slots of one stage, switched-off ones included. */
export const deliverableSlotReorderInputSchema = z.object({
  stage: deliverableStageSchema,
  slotIds: z.array(z.uuid()).min(1).max(50).refine(ids => new Set(ids).size === ids.length, '交付物不能重复'),
}).strict();
export type DeliverableSlotReorderInput = z.input<typeof deliverableSlotReorderInputSchema>;
export const deliverableSlotDeleteInputSchema = z.object({ version: z.number().int().positive() }).strict();
export type DeliverableSlotDeleteInput = z.input<typeof deliverableSlotDeleteInputSchema>;

/** A linked PR that meets a PR slot, shown only to readers of its repository (ADR 0002 §6). */
export type DeliverablePullView = { connectionName: string; number: number; title: string; url: string; mergedAt: string | null };

/**
 * One slot as the work item meets it now. A PR slot is computed from the stored code evidence on every read, so a
 * failed check, a newer unmerged head or evidence that needs a refresh puts it back to unmet. Everyone who reads the
 * work item sees whether it is met; `pulls` and `detail` need the repository: `restricted` says they were left out.
 */
export type IssueDeliverableView = {
  slotId: string; stage: DeliverableStage; name: string; kind: DeliverableKind; required: boolean; description: string;
  satisfied: boolean;
  /** `code_signal` when met by code; null while unmet. */
  satisfiedBy: 'code_signal' | null;
  pulls: DeliverablePullView[];
  /** Why it is unmet, for repository readers; null when met or restricted. */
  detail: string | null;
  restricted: boolean;
};
export type IssueDeliverableStageCount = { stage: DeliverableStage; total: number; satisfied: number; required: number; requiredSatisfied: number };
/** `GET /issues/:id/deliverables`: the slots that apply to the work item's type, by stage, and how far each is met. */
export type IssueDeliverablesView = {
  issueId: string; asOf: string;
  /** Whether the project has a switched-on code connection; without one a PR deliverable cannot be met. */
  codeConnected: boolean;
  items: IssueDeliverableView[];
  /** Only stages with at least one slot. */
  stages: IssueDeliverableStageCount[];
};
