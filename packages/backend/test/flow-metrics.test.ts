import { describe, expect, it } from 'vitest';
import { computeFlowMetrics, type FlowChange, type FlowStatus } from '../src/flow-metrics.js';

const DAY = 86_400;
const at = (day: number) => new Date(Date.parse('2026-11-02T00:00:00Z') + day * DAY * 1000).toISOString();
const statuses: FlowStatus[] = [
  { id: 'B', name: '待规划', stage: 'backlog', color: 'grey', archived: false },
  { id: 'A', name: '开发中', stage: 'active', color: 'cyan', archived: false },
  { id: 'T', name: '测试中', stage: 'active', color: 'teal', archived: false },
  { id: 'D', name: '已完成', stage: 'done', color: 'green', archived: false },
];
const change = (issueId: string, day: number, from: string | null, to: string, handlers: [string | null, string | null], sentBack = false): FlowChange => ({
  issueId, fromStatusId: from, toStatusId: to, fromStage: from ? statuses.find(status => status.id === from)!.stage : null,
  toStage: statuses.find(status => status.id === to)!.stage, fromHandlerId: handlers[0], toHandlerId: handlers[1], sentBack, at: at(day),
});

describe('flow metrics', () => {
  it('measures stays, send-backs, handoff waits, throughput and cycle time from status history', () => {
    const changes = [
      change('one', 0, null, 'B', [null, null]),
      change('one', 1, 'B', 'A', [null, 'dev']),
      change('one', 3, 'A', 'T', ['dev', 'qa']),
      change('one', 4, 'T', 'A', ['qa', 'dev'], true),
      change('one', 5, 'A', 'T', ['dev', 'qa']),
      change('one', 6, 'T', 'D', ['qa', null]),
      change('two', 0, null, 'B', [null, null]),
      change('two', 2, 'B', 'A', [null, 'dev']),
      // Done before its history began: no known start of active work.
      change('three', 5, 'A', 'D', ['dev', null]),
    ];
    // Where each work item is now; `four` has been in development since before history began.
    const placements = [{ issueId: 'one', statusId: 'D' }, { issueId: 'two', statusId: 'A' }, { issueId: 'three', statusId: 'D' }, { issueId: 'four', statusId: 'A' }];
    const metrics = computeFlowMetrics('p', statuses, changes, placements, new Date(at(7.5)), 2);
    expect(metrics).toMatchObject({ from: '2026-11-02T00:00:00.000Z', historySince: at(0) });
    const byId = new Map(metrics.statuses.map(status => [status.statusId, status]));
    expect(byId.get('A')).toMatchObject({
      stay: { count: 2, medianSeconds: DAY, p85Seconds: 2 * DAY }, current: 2, currentUnknown: 1, oldestCurrentSeconds: 5.5 * DAY,
      entries: 3, sentBack: 0, handoffWait: { count: 2 },
    });
    expect(byId.get('B')).toMatchObject({ current: 0, currentUnknown: 0, oldestCurrentSeconds: null });
    expect(byId.get('T')).toMatchObject({ stay: { count: 2, medianSeconds: DAY }, current: 0, currentUnknown: 0, entries: 2, sentBack: 1, sendBackRate: 0.5, handoffWait: { count: 2, medianSeconds: DAY } });
    expect(metrics.throughput).toEqual([{ weekStart: '2026-11-02', done: 2 }, { weekStart: '2026-11-09', done: 0 }]);
    expect(metrics.cycle).toEqual({ count: 1, medianSeconds: 5 * DAY, p85Seconds: 5 * DAY, unknown: 1 });
    expect(metrics.handoffWait).toEqual({ count: 4, medianSeconds: DAY, p85Seconds: 2 * DAY });
  });
});
