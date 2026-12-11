import {
  issueStatusSchema,
  type IssueRole,
  type IssueStageTimelineView,
  type IssueStageVisitView,
  type IssueStatus,
  type IssueTimelineHandler,
  type IssueTimelinePlan,
  type IssueTimelinePlanSource,
  type IssueTimelineStageState,
  type IssueTimelineTone,
  type IssueTimelineView,
} from '@yfp/contracts';
import { endOfLocalDay } from './automation-schedule.js';

export type TimelineChange = {
  fromStatusId: string | null; toStatusId: string; fromStage: IssueStatus | null; toStage: IssueStatus;
  fromHandlerId: string | null; toHandlerId: string | null; sentBack: boolean; at: string;
};
export type TimelineStatus = { id: string; name: string; stage: IssueStatus; handlerRole: IssueRole | null; position: number; archived: boolean };
export type TimelineStage = { stage: IssueStatus; label: string; enabled: boolean };
export type TimelineIssue = {
  id: string; status: IssueStatus; statusId: string;
  plannedStart: string | null; plannedEnd: string | null; committedDueAt: string | null; targetDate: string | null;
  /** Who holds each role on the work item now. */
  people: Record<IssueRole, string | null>;
};
export type TimelineInput = {
  issue: TimelineIssue; changes: TimelineChange[]; statuses: TimelineStatus[]; stages: TimelineStage[];
  roleLabels: Partial<Record<IssueRole, string>>; personNames: ReadonlyMap<string, string>;
  now: Date; timeZone: string;
};

const stageOrder = issueStatusSchema.options;

/**
 * Which plan dates a stage is held to. A stage's plan end is when it should be left by; for done, which is never left,
 * when it should be reached by.
 * - 已计划: end = planned start (work should have started by then).
 * - 进行中: start = planned start, end = planned end.
 * - 待验收: start = planned end, end = committed due date, else target date.
 * - 已完成: end = committed due date, else target date.
 * - 待分诊, 待规划, 已取消: no plan.
 * A calendar date (planned start/end, target date) lasts to the end of that day in the tenant's time zone; the
 * committed due date is an instant.
 */
export function stagePlan(stage: IssueStatus, issue: Pick<TimelineIssue, 'plannedStart' | 'plannedEnd' | 'committedDueAt' | 'targetDate'>): IssueTimelinePlan {
  const pick = (...sources: IssueTimelinePlanSource[]) => {
    const source = sources.find(key => issue[key] !== null);
    return source ? { value: issue[source]!, source } : { value: null, source: null };
  };
  const none = { value: null, source: null };
  const [start, end] = stage === 'planned' ? [none, pick('plannedStart')]
    : stage === 'active' ? [pick('plannedStart'), pick('plannedEnd')]
    : stage === 'review' ? [pick('plannedEnd'), pick('committedDueAt', 'targetDate')]
    : stage === 'done' ? [none, pick('committedDueAt', 'targetDate')]
    : [none, none];
  return { start: start.value, startSource: start.source, end: end.value, endSource: end.source };
}

/** The instant a plan date falls due. */
function deadline(value: string, timeZone: string): number {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? endOfLocalDay(value, timeZone).getTime() : Date.parse(value);
}

type Stay = { stage: IssueStatus; statusIds: string[]; enteredAt: string | null; leftAt: string | null; handlerId: string | null; sentBack: boolean };

/**
 * The work item's stays in each stage, from its status history: each change opens a stay in the stage it enters that
 * a later change into another stage closes; moves within a stage extend the stay. A history that does not start with
 * the work item's creation (its first change comes from a status) begins with a stay of unknown start in that status,
 * and the stages before it are unknown. Without any history the current stay's start is unknown.
 */
export function computeIssueTimeline(input: TimelineInput): IssueTimelineView {
  const { issue, statuses, roleLabels, personNames, now, timeZone } = input;
  const changes = [...input.changes].sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
  const statusById = new Map(statuses.map(status => [status.id, status]));
  const to = now.getTime();
  const first = changes[0];
  const historyComplete = first !== undefined && first.fromStatusId === null;

  const stays: Stay[] = [];
  const enter = (stage: IssueStatus, statusId: string, at: string | null, handlerId: string | null) => {
    const last = stays.at(-1);
    if (last && last.leftAt === null && last.stage === stage) {
      if (last.statusIds.at(-1) !== statusId) last.statusIds.push(statusId);
      return;
    }
    stays.push({ stage, statusIds: [statusId], enteredAt: at, leftAt: null, handlerId, sentBack: false });
  };
  const leave = (at: string, sentBack: boolean) => {
    const last = stays.at(-1);
    if (last && last.leftAt === null) { last.leftAt = at; last.sentBack = sentBack; }
  };
  if (first && first.fromStatusId !== null && first.fromStage !== null) enter(first.fromStage, first.fromStatusId, null, first.fromHandlerId);
  for (const change of changes) {
    const open = stays.at(-1);
    if (open && open.leftAt === null && open.stage !== change.toStage) leave(change.at, change.sentBack);
    enter(change.toStage, change.toStatusId, change.at, change.toHandlerId);
  }
  // The history does not end where the work item is: its current stay began at a time not recorded.
  const open = stays.at(-1);
  if (!open || open.stage !== issue.status) {
    stays.push({ stage: issue.status, statusIds: [issue.statusId], enteredAt: null, leftAt: null, handlerId: null, sentBack: false });
  } else if (open.statusIds.at(-1) !== issue.statusId) open.statusIds.push(issue.statusId);

  const roleHandler = (role: IssueRole | null, recorded: string | null): IssueTimelineHandler => {
    if (role === null) return { role: null, roleLabel: null, personId: null, personName: null, source: null };
    const personId = recorded ?? issue.people[role];
    return {
      role, roleLabel: roleLabels[role] ?? null, personId, personName: personId ? personNames.get(personId) ?? null : null,
      source: recorded ? 'history' : 'current',
    };
  };
  const seconds = (start: string | null, end: string | null) => start === null ? null : Math.max(0, Math.round(((end === null ? to : Date.parse(end)) - Date.parse(start)) / 1000));
  const visit = (stay: Stay): IssueStageVisitView => ({
    enteredAt: stay.enteredAt, leftAt: stay.leftAt, seconds: seconds(stay.enteredAt, stay.leftAt),
    statuses: stay.statusIds.map(id => ({ id, name: statusById.get(id)?.name ?? '' })),
    handler: roleHandler(statusById.get(stay.statusIds[0]!)?.handlerRole ?? null, stay.handlerId),
    sentBack: stay.sentBack,
  });

  const firstKnown = stageOrder.indexOf(stays[0]!.stage);
  const currentIndex = stageOrder.indexOf(issue.status);
  const finished = issue.status === 'done' || issue.status === 'cancelled';
  const stageViews: IssueStageTimelineView[] = stageOrder.map((stage, index) => {
    const setting = input.stages.find(entry => entry.stage === stage);
    const visits = stays.filter(stay => stay.stage === stage).map(visit);
    const state: IssueTimelineStageState = stage === issue.status ? 'current'
      : visits.length > 0 ? 'passed'
      : !historyComplete && stage !== 'cancelled' && index < firstKnown ? 'unknown'
      : stage === 'cancelled' || finished || index < currentIndex || setting?.enabled === false ? 'skipped'
      : 'upcoming';
    const plan = stagePlan(stage, issue);
    const due = plan.end === null ? null : deadline(plan.end, timeZone);
    const known = visits.filter(entry => entry.seconds !== null);
    const overdue = due !== null && (
      state === 'current' && stage !== 'done' ? to > due
      : stage === 'done' && visits.length > 0 ? visits[0]!.enteredAt !== null && Date.parse(visits[0]!.enteredAt) > due
      : state === 'passed' ? visits.some(entry => entry.leftAt !== null && Date.parse(entry.leftAt) > due)
      : false
    );
    const tone: IssueTimelineTone = overdue ? 'overdue'
      : state === 'current' ? 'current'
      : state === 'passed' ? 'on_time'
      : state === 'upcoming' ? 'not_started'
      : 'muted';
    let handler: IssueTimelineHandler;
    if (visits.length > 0) handler = visits.at(-1)!.handler;
    else {
      const entry = statuses.filter(status => status.stage === stage && !status.archived).sort((left, right) => left.position - right.position)[0];
      handler = roleHandler(entry?.handlerRole ?? null, null);
    }
    return {
      stage, label: setting?.label ?? stage, enabled: setting?.enabled ?? true, state, tone, overdue, plan, visits,
      totalSeconds: known.length ? known.reduce((sum, entry) => sum + entry.seconds!, 0) : null, handler,
    };
  });
  const currentStay = stays.at(-1)!;
  return {
    issueId: issue.id, asOf: now.toISOString(), timeZone,
    historySince: first?.at ?? null, historyComplete,
    current: {
      stage: issue.status, statusId: issue.statusId, statusName: statusById.get(issue.statusId)?.name ?? '',
      enteredAt: currentStay.enteredAt, seconds: seconds(currentStay.enteredAt, null),
    },
    stages: stageViews,
  };
}

/** A compact reading of a timeline for the Agent: where the work item is, how long, and each stage reached or late. */
export function summarizeIssueTimeline(timeline: IssueTimelineView) {
  const current = timeline.stages.find(stage => stage.stage === timeline.current.stage)!;
  return {
    current: {
      stage: current.stage, label: current.label, statusName: timeline.current.statusName,
      since: timeline.current.enteredAt, days: timeline.current.seconds === null ? null : Math.round(timeline.current.seconds / 8640) / 10,
      overdue: current.overdue, planEnd: current.plan.end,
    },
    historyComplete: timeline.historyComplete,
    stages: timeline.stages.map(stage => ({
      stage: stage.stage, label: stage.label, state: stage.state, overdue: stage.overdue, entries: stage.visits.length,
      firstEnteredAt: stage.visits[0]?.enteredAt ?? null, lastLeftAt: stage.visits.at(-1)?.leftAt ?? null,
      days: stage.totalSeconds === null ? null : Math.round(stage.totalSeconds / 8640) / 10,
      planEnd: stage.plan.end, handler: stage.handler.personName,
    })),
  };
}
