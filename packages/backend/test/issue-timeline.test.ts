import { describe, expect, it } from 'vitest';
import type { IssueRole } from '@yfp/contracts';
import { computeIssueTimeline, stagePlan, summarizeIssueTimeline, type TimelineChange, type TimelineInput, type TimelineStatus } from '../src/issue-timeline.js';

const DAY = 86_400;
const at = (day: number, hour = 0) => new Date(Date.parse('2026-11-02T00:00:00Z') + (day * DAY + hour * 3600) * 1000).toISOString();
const statuses: TimelineStatus[] = [
  { id: 'TR', name: '待分诊', stage: 'triage', handlerRole: null, position: 0, archived: false },
  { id: 'B', name: '待规划', stage: 'backlog', handlerRole: null, position: 0, archived: false },
  { id: 'P', name: '已计划', stage: 'planned', handlerRole: 'assignee', position: 0, archived: false },
  { id: 'A', name: '开发中', stage: 'active', handlerRole: 'assignee', position: 0, archived: false },
  { id: 'T', name: '测试中', stage: 'active', handlerRole: 'tester', position: 1, archived: false },
  { id: 'R', name: '待验收', stage: 'review', handlerRole: 'acceptor', position: 0, archived: false },
  { id: 'D', name: '已完成', stage: 'done', handlerRole: null, position: 0, archived: false },
  { id: 'C', name: '已取消', stage: 'cancelled', handlerRole: null, position: 0, archived: false },
];
const stageOf = (id: string) => statuses.find(status => status.id === id)!.stage;
const change = (day: number, from: string | null, to: string, handlers: [string | null, string | null] = [null, null], sentBack = false): TimelineChange => ({
  fromStatusId: from, toStatusId: to, fromStage: from ? stageOf(from) : null, toStage: stageOf(to),
  fromHandlerId: handlers[0], toHandlerId: handlers[1], sentBack, at: at(day),
});
const nobody: Record<IssueRole, string | null> = { creator: null, assignee: null, reviewer: null, tester: null, acceptor: null, releaser: null };
const input = (overrides: Partial<TimelineInput> & { status: TimelineInput['issue']['status']; statusId: string }): TimelineInput => ({
  issue: {
    id: 'issue', status: overrides.status, statusId: overrides.statusId, plannedStart: null, plannedEnd: null, committedDueAt: null, targetDate: null,
    people: { ...nobody, assignee: 'dev', acceptor: 'pm' }, ...overrides.issue,
  },
  changes: overrides.changes ?? [],
  statuses,
  stages: overrides.stages ?? (['triage', 'backlog', 'planned', 'active', 'review', 'done', 'cancelled'] as const).map(stage => ({ stage, label: stage, enabled: true })),
  roleLabels: { assignee: '负责人', acceptor: '验收人', tester: '测试人' },
  personNames: new Map([['dev', '开发'], ['qa', '测试'], ['pm', '产品']]),
  now: overrides.now ?? new Date(at(10)),
  timeZone: 'UTC',
});
const stage = (view: ReturnType<typeof computeIssueTimeline>, name: string) => view.stages.find(entry => entry.stage === name)!;

describe('issue timeline', () => {
  it('lists every entry of a stage entered again after a send-back, with handlers taken from the history', () => {
    const view = computeIssueTimeline(input({
      status: 'done', statusId: 'D',
      changes: [
        change(0, null, 'B'),
        change(1, 'B', 'P', [null, 'dev']),
        change(2, 'P', 'A', ['dev', 'dev']),
        change(3, 'A', 'T', ['dev', 'qa']),
        change(4, 'T', 'R', ['qa', 'pm']),
        change(5, 'R', 'A', ['pm', 'dev'], true),
        change(6, 'A', 'R', ['dev', 'pm']),
        change(7, 'R', 'D', ['pm', null]),
      ],
    }));
    expect(view.historyComplete).toBe(true);
    expect(view.historySince).toBe(at(0));
    expect(view.stages.map(entry => entry.stage)).toEqual(['triage', 'backlog', 'planned', 'active', 'review', 'done', 'cancelled']);
    expect(stage(view, 'active').visits).toMatchObject([
      { enteredAt: at(2), leftAt: at(4), seconds: 2 * DAY, statuses: [{ id: 'A', name: '开发中' }, { id: 'T', name: '测试中' }], handler: { role: 'assignee', personId: 'dev', personName: '开发', source: 'history' } },
      { enteredAt: at(5), leftAt: at(6), seconds: DAY },
    ]);
    expect(stage(view, 'active')).toMatchObject({ state: 'passed', tone: 'on_time', totalSeconds: 3 * DAY });
    expect(stage(view, 'review').visits).toMatchObject([
      { enteredAt: at(4), leftAt: at(5), sentBack: true, handler: { role: 'acceptor', personId: 'pm', roleLabel: '验收人' } },
      { enteredAt: at(6), leftAt: at(7), sentBack: false },
    ]);
    expect(stage(view, 'triage')).toMatchObject({ state: 'skipped', tone: 'muted', visits: [] });
    expect(stage(view, 'cancelled')).toMatchObject({ state: 'skipped', tone: 'muted' });
    expect(view.current).toMatchObject({ stage: 'done', statusId: 'D', statusName: '已完成', enteredAt: at(7), seconds: 3 * DAY });
    expect(summarizeIssueTimeline(view).stages.find(entry => entry.stage === 'review')).toMatchObject({ entries: 2, firstEnteredAt: at(4), lastLeftAt: at(7), days: 2 });
  });

  it('counts what came before the status history as unknown', () => {
    // The first recorded change comes from a status: the item existed before its history began.
    const view = computeIssueTimeline(input({ status: 'review', statusId: 'R', changes: [change(3, 'A', 'R', ['dev', 'pm'])] }));
    expect(view.historyComplete).toBe(false);
    expect(stage(view, 'active').visits).toEqual([expect.objectContaining({ enteredAt: null, leftAt: at(3), seconds: null, handler: expect.objectContaining({ personId: 'dev', source: 'history' }) })]);
    expect(stage(view, 'active')).toMatchObject({ state: 'passed', totalSeconds: null });
    for (const name of ['triage', 'backlog', 'planned']) expect(stage(view, name)).toMatchObject({ state: 'unknown', tone: 'muted' });
    expect(stage(view, 'done')).toMatchObject({ state: 'upcoming', tone: 'not_started' });

    const silent = computeIssueTimeline(input({ status: 'active', statusId: 'A' }));
    expect(silent).toMatchObject({ historySince: null, historyComplete: false, current: { stage: 'active', enteredAt: null, seconds: null } });
    expect(stage(silent, 'active').visits).toEqual([expect.objectContaining({ enteredAt: null, leftAt: null, seconds: null })]);
    expect(stage(silent, 'backlog').state).toBe('unknown');
  });

  it('measures the current stay, and marks it overdue once past its plan', () => {
    const changes = [change(0, null, 'B'), change(1, 'B', 'P', [null, 'dev']), change(2, 'P', 'A', ['dev', null])];
    const plan = { plannedStart: '2026-11-02', plannedEnd: '2026-11-05', committedDueAt: null, targetDate: '2026-11-09' };
    const late = computeIssueTimeline(input({ status: 'active', statusId: 'A', changes, issue: { ...plan } as never, now: new Date(at(5, 12)) }));
    expect(late.current).toMatchObject({ stage: 'active', enteredAt: at(2), seconds: 3.5 * DAY });
    // Planned to start by the end of 11-02; work started on 11-04.
    expect(stage(late, 'planned')).toMatchObject({ state: 'passed', overdue: true, tone: 'overdue', plan: { end: '2026-11-02', endSource: 'plannedStart' } });
    expect(stage(late, 'active')).toMatchObject({ state: 'current', overdue: true, tone: 'overdue', plan: { start: '2026-11-02', end: '2026-11-05' } });
    // Nobody recorded on entry: the assignee now stands in, marked as current.
    expect(stage(late, 'active').handler).toMatchObject({ role: 'assignee', personId: 'dev', personName: '开发', source: 'current' });
    expect(stage(late, 'review')).toMatchObject({ state: 'upcoming', tone: 'not_started', plan: { end: '2026-11-09', endSource: 'targetDate' }, handler: { role: 'acceptor', personId: 'pm', source: 'current' } });

    const early = computeIssueTimeline(input({ status: 'active', statusId: 'A', changes, issue: { ...plan } as never, now: new Date(at(3)) }));
    expect(stage(early, 'active')).toMatchObject({ state: 'current', overdue: false, tone: 'current' });
    expect(stage(early, 'backlog')).toMatchObject({ state: 'passed', tone: 'on_time' });
  });

  it('greys out stages switched off, and holds each stage to its plan dates', () => {
    const view = computeIssueTimeline(input({
      status: 'backlog', statusId: 'B', changes: [change(0, null, 'B')],
      stages: (['triage', 'backlog', 'planned', 'active', 'review', 'done', 'cancelled'] as const).map(name => ({ stage: name, label: name, enabled: name !== 'review' })),
    }));
    expect(stage(view, 'review').state).toBe('skipped');
    expect(stage(view, 'triage').state).toBe('skipped');
    expect(stage(view, 'planned').state).toBe('upcoming');
    const dates = { plannedStart: '2026-11-03', plannedEnd: '2026-11-05', committedDueAt: '2026-11-06T09:00:00Z', targetDate: '2026-11-09' };
    expect(stagePlan('review', dates)).toEqual({ start: '2026-11-05', startSource: 'plannedEnd', end: '2026-11-06T09:00:00Z', endSource: 'committedDueAt' });
    expect(stagePlan('done', dates)).toMatchObject({ end: '2026-11-06T09:00:00Z' });
    expect(stagePlan('backlog', dates)).toEqual({ start: null, startSource: null, end: null, endSource: null });
  });
});
