import type { CommandVia } from './commands.js';
import type { IssueStatus } from './index.js';
import type { IssueRole } from './issue-roles.js';
import type { IssueStatusChangeView } from './project-statuses.js';

/**
 * Who handled a stay: the role of the status entered, and the person the status history recorded on entry
 * (`source: 'history'`). When the history names nobody, the person now holding that role on the work item stands in
 * (`source: 'current'`); `null` when the status has no handler role.
 */
export type IssueTimelineHandler = {
  role: IssueRole | null; roleLabel: string | null; personId: string | null; personName: string | null;
  source: 'history' | 'current' | null;
};

/**
 * One stay in a stage, from entering it to leaving it, across moves between its statuses. `enteredAt` is null when
 * the stay began before the work item's status history did (unknown); `leftAt` is null while it lasts.
 */
export type IssueStageVisitView = {
  enteredAt: string | null; leftAt: string | null;
  /** Null when the start is unknown. */
  seconds: number | null;
  /** The statuses passed through during the stay, in order. */
  statuses: Array<{ id: string; name: string }>;
  handler: IssueTimelineHandler;
  /** The stay ended by being sent back. */
  sentBack: boolean;
};

/**
 * `current`: the work item is in the stage now. `passed`: entered and left. `upcoming`: still ahead. `skipped`: passed
 * over, switched off, or not on the way the work item went (such as cancelled for finished work). `unknown`: earlier
 * than the status history, so whether the work item went through it is not known.
 */
export type IssueTimelineStageState = 'current' | 'passed' | 'upcoming' | 'skipped' | 'unknown';
/**
 * How the stage reads against its plan: `on_time` left (or for done, reached) by the plan; `overdue` left (or reached)
 * after the plan, or still in it past the plan; `current` in it within the plan or without one; `not_started` ahead;
 * `muted` skipped or unknown.
 */
export type IssueTimelineTone = 'on_time' | 'overdue' | 'current' | 'not_started' | 'muted';
/** The work item field a plan date comes from. */
export type IssueTimelinePlanSource = 'plannedStart' | 'plannedEnd' | 'committedDueAt' | 'targetDate';
export type IssueTimelinePlan = {
  start: string | null; startSource: IssueTimelinePlanSource | null;
  end: string | null; endSource: IssueTimelinePlanSource | null;
};

export type IssueStageTimelineView = {
  stage: IssueStatus; label: string; enabled: boolean;
  state: IssueTimelineStageState; tone: IssueTimelineTone; overdue: boolean;
  plan: IssueTimelinePlan;
  /** Every stay, oldest first: a stage entered again after a send-back has several. */
  visits: IssueStageVisitView[];
  /** All known stays added up; null when none is known. */
  totalSeconds: number | null;
  /** Who handled the latest stay, or for a stage not reached yet who would handle it now. */
  handler: IssueTimelineHandler;
};

/** `GET /issues/:id/timeline`: the work item's way through the seven stages, from its status history and plan. */
export type IssueTimelineView = {
  issueId: string; asOf: string; timeZone: string;
  /** When the status history begins; null when there is none. */
  historySince: string | null;
  /** The history starts with the work item's creation, so nothing before it is unknown. */
  historyComplete: boolean;
  current: { stage: IssueStatus; statusId: string; statusName: string; enteredAt: string | null; seconds: number | null };
  /** All seven stages in their fixed order. */
  stages: IssueStageTimelineView[];
};

/** A status change with the names it refers to. */
export type IssueActivityStatusChange = IssueStatusChangeView & {
  actorName: string; fromStatusName: string | null; toStatusName: string;
  fromHandlerName: string | null; toHandlerName: string | null;
};
/** A recorded command about the work item. */
export type IssueActivityCommand = {
  id: string; command: string; via: CommandVia; client: string | null; actorId: string; actorName: string; summary: string; createdAt: string; undoneAt: string | null;
};
/** `GET /issues/:id/activity`: the status history and the recorded operations on a work item, newest first. */
export type IssueActivityView = { issueId: string; statusChanges: IssueActivityStatusChange[]; commands: IssueActivityCommand[] };
