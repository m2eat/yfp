import type { IssueStatus, MilestoneView } from './index.js';
import type { DecisionItemView, ManagementActionKind } from './agent-management.js';
import type { FlowDurations } from './flow-metrics.js';
import type { ProjectStatusColor } from './project-statuses.js';

/** How far ahead the overview looks for milestones, and back for recent delivery. */
export const projectOverviewMilestoneDays = 30;
export const projectOverviewRecentDays = 7;
export const projectOverviewFlowWeeks = 4;
export const projectOverviewDecisionLimit = 5;

/**
 * An open milestone due within the window (or already past due), as the milestone page shows it, with how it deviates:
 * `past_due` when its due date has passed and it is not achieved; `late_work` when open work under it is planned to
 * end after the due date.
 */
export type ProjectOverviewMilestone = MilestoneView & {
  /** The project the milestone belongs to, which may be a sub-project when the overview covers them. */
  projectName: string;
  deviation: 'past_due' | 'late_work' | null;
  /** Open work under it whose planned end is after its due date. */
  lateIssues: number;
};

/** A status holding more open work than its work-in-progress limit. */
export type ProjectOverviewWipStatus = {
  statusId: string; name: string; stage: IssueStatus; color: ProjectStatusColor; limit: number; open: number;
  /** Statuses belong to one project each; with sub-projects covered, which one. */
  projectId: string; projectName: string;
};

/** Someone whose known, current capacity this week is less than the hours allocated to them. */
export type ProjectOverviewOverloadedPerson = { personId: string; name: string; availableHours: number; allocatedHours: number; overHours: number };

export type ProjectOverviewPull = {
  id: string; repository: string; number: number; title: string | null; url: string | null; author: string | null; mergedAt: string;
};

export type ProjectOverviewCompleted = { id: string; key: string; title: string; completedAt: string };

export type ProjectOverviewSubproject = { id: string; name: string; archived: boolean; open: number; active: number; overdue: number };

/**
 * `project` covers the project alone; `tree` the project and all its sub-projects, for managers who may manage them
 * (the work list's 包含获授权子项目). Without a choice the overview covers the tree whenever the viewer may.
 */
export const projectOverviewScopes = ['project', 'tree'] as const;
export type ProjectOverviewScope = typeof projectOverviewScopes[number];

/**
 * A project at a glance, for the project alone or together with its sub-projects (`scope`). Sections only project
 * managers may see are null for others, with `restrictions` saying why.
 */
export type ProjectOverviewView = {
  projectId: string; projectName: string; asOf: string;
  /** What the numbers cover; `projects` names every project counted, the overview's own first. */
  scope: { current: ProjectOverviewScope; treeAvailable: boolean; projects: Array<{ id: string; name: string }> };
  /** The local day the dates were read against, in `timeZone` (the organization's). */
  today: string; timeZone: string;
  viewer: { manager: boolean };
  /** The same counts as the project's work list filtered by stage; `overdue` is open work past its committed due time. */
  stages: { byStage: Record<IssueStatus, number>; total: number; open: number; overdue: number };
  /** The project's flow metrics over the last weeks: work entering done per week, and cycle time. */
  flow: { weeks: number; from: string; to: string; throughput: Array<{ weekStart: string; done: number }>; done: number; cycle: FlowDurations & { unknown: number } };
  milestones: { until: string; items: ProjectOverviewMilestone[] };
  /** Open decision items by kind and the most severe few; managers only. */
  decisions: { total: number; byKind: Partial<Record<ManagementActionKind, number>>; top: DecisionItemView[] } | null;
  wip: ProjectOverviewWipStatus[];
  /**
   * People overloaded this week, from capacity records; managers only. `withCapacity` counts the members who have a
   * current capacity record: with none, overload cannot be told and the card is not shown.
   */
  capacity: { weekStart: string; withCapacity: number; overloaded: ProjectOverviewOverloadedPerson[] } | null;
  recent: {
    since: string;
    /**
     * PRs merged into the project's connected repositories. Only repositories the viewer reads show theirs;
     * `restricted` counts the others.
     */
    pulls: { items: ProjectOverviewPull[]; restricted: number };
    /** Work that entered done and is still done, newest first; `total` counts all of it, `items` at most 20. */
    completed: { total: number; items: ProjectOverviewCompleted[] };
  };
  /** Direct sub-projects the viewer may read, with their work counts. */
  subprojects: ProjectOverviewSubproject[];
  /** Why sections are left out for this viewer. */
  restrictions: string[];
};
