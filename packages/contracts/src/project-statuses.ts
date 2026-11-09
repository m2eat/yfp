import { z } from 'zod';
import type { IssueStatus } from './index.js';

/** Tag colors a project status may use. */
export const projectStatusColors = ['grey', 'blue', 'cyan', 'green', 'orange', 'red', 'purple', 'violet', 'indigo', 'teal', 'amber', 'pink'] as const;
export type ProjectStatusColor = typeof projectStatusColors[number];

/** A project's named position inside one fixed stage (`IssueStatus`). */
export type ProjectStatusView = {
  id: string; projectId: string; name: string; stage: IssueStatus; color: ProjectStatusColor; position: number;
  description: string; archived: boolean; rowVersion: number;
};

/** Moves an issue to another status of its current stage. */
export const moveIssueStatusInputSchema = z.object({
  version: z.number().int().positive(), statusId: z.uuid(), note: z.string().trim().min(1).max(2_000).optional(),
}).strict();
export type MoveIssueStatusInput = z.input<typeof moveIssueStatusInputSchema>;

export type StatusChangeVia = 'ui' | 'agent' | 'automation' | 'webhook' | 'system';
export type IssueStatusChangeView = {
  id: string; issueId: string; fromStatusId: string | null; toStatusId: string; fromStage: IssueStatus | null; toStage: IssueStatus;
  actorId: string; via: StatusChangeVia; runId: string | null; note: string | null; createdAt: string;
};
