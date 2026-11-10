import { z } from 'zod';
import type { IssueStatus } from './index.js';
import type { ProjectStatusColor } from './project-statuses.js';

export const flowMetricsQuerySchema = z.object({ weeks: z.number().int().min(1).max(26).default(4) }).strict();
export type FlowMetricsQuery = z.input<typeof flowMetricsQuerySchema>;

/** Durations are in seconds; null when there is nothing to measure. */
export type FlowDurations = { count: number; medianSeconds: number | null; p85Seconds: number | null };

export type FlowStatusMetrics = {
  statusId: string; name: string; stage: IssueStatus; color: ProjectStatusColor;
  /** Stays that ended inside the window. */
  stay: FlowDurations;
  /**
   * Work in the status now; how much of it has no recorded entry (it arrived before history began), and how long the
   * longest of the rest has been there.
   */
  current: number; currentUnknown: number; oldestCurrentSeconds: number | null;
  /** Entries inside the window, and how many of them ended in a send-back. */
  entries: number; sentBack: number; sendBackRate: number | null;
  /** From a handoff into the status to the next change, for handoffs inside the window. */
  handoffWait: FlowDurations;
};

/**
 * How work moved through a project over the last `weeks` weeks, from status history. Work from before history began
 * has no known entry times and is counted as unknown, never guessed.
 */
export type FlowMetricsView = {
  projectId: string; from: string; to: string; weeks: number;
  /** When the project's status history begins. */
  historySince: string | null;
  statuses: FlowStatusMetrics[];
  /** Work entering the done stage, per week (Monday, UTC) in the window. */
  throughput: Array<{ weekStart: string; done: number }>;
  /** First entry into active work to entry into done, for work done in the window; `unknown` lacks the active entry. */
  cycle: FlowDurations & { unknown: number };
  handoffWait: FlowDurations;
};
