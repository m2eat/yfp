import { describe, expect, it } from 'vitest';
import { assertTimedTrigger, nextTriggerRun } from '../src/automation-schedule.js';

const zone = 'Asia/Shanghai';
const iso = (date: Date | null) => date?.toISOString() ?? null;

describe('automation schedules', () => {
  it('runs monthly on the chosen days, on the last day of shorter months', () => {
    // 2026-11-11 08:00 Shanghai.
    const after = new Date('2026-11-11T00:00:00Z');
    expect(iso(nextTriggerRun({ kind: 'monthly', time: '09:00', days: [1, 15] }, zone, after))).toBe('2026-11-15T01:00:00.000Z');
    expect(iso(nextTriggerRun({ kind: 'monthly', time: '09:00', days: [11] }, zone, after))).toBe('2026-11-11T01:00:00.000Z');
    // November has no 31st: it runs on the 30th, then on 31 December.
    expect(iso(nextTriggerRun({ kind: 'monthly', time: '18:00', days: [31] }, zone, after))).toBe('2026-11-30T10:00:00.000Z');
    expect(iso(nextTriggerRun({ kind: 'monthly', time: '18:00', days: [31] }, zone, new Date('2026-11-30T10:00:00Z')))).toBe('2026-12-31T10:00:00.000Z');
    // February 2027 ends on the 28th; 29, 30 and 31 all mean that one day.
    expect(iso(nextTriggerRun({ kind: 'monthly', time: '09:00', days: [29, 30, 31] }, zone, new Date('2027-02-01T00:00:00Z')))).toBe('2027-02-28T01:00:00.000Z');
    expect(iso(nextTriggerRun({ kind: 'monthly', time: '09:00', days: [29, 30, 31] }, zone, new Date('2027-02-28T01:00:00Z')))).toBe('2027-03-29T01:00:00.000Z');
  });

  it('runs a one-off once, and cron expressions in the organization\'s time zone', () => {
    const after = new Date('2026-11-11T00:00:00Z');
    expect(iso(nextTriggerRun({ kind: 'once', at: '2026-11-12T09:00:00+08:00' }, zone, after))).toBe('2026-11-12T01:00:00.000Z');
    expect(nextTriggerRun({ kind: 'once', at: '2026-11-10T09:00:00+08:00' }, zone, after)).toBeNull();
    // 08:00 Wednesday in Shanghai: next weekday 09:00 is today.
    expect(iso(nextTriggerRun({ kind: 'cron', expression: '0 9 * * 1-5' }, zone, after))).toBe('2026-11-11T01:00:00.000Z');
    expect(iso(nextTriggerRun({ kind: 'cron', expression: '30 17 * * 5' }, zone, after))).toBe('2026-11-13T09:30:00.000Z');
  });

  it('rejects cron expressions that do not parse or run more often than hourly, and one-offs in the past', () => {
    const now = new Date('2026-11-11T00:00:00Z');
    expect(() => assertTimedTrigger({ kind: 'cron', expression: '0 */2 * * *' }, zone, now, true)).not.toThrow();
    expect(() => assertTimedTrigger({ kind: 'cron', expression: '0 9,18 1 * *' }, zone, now, true)).not.toThrow();
    expect(() => assertTimedTrigger({ kind: 'cron', expression: '*/15 * * * *' }, zone, now, true)).toThrow(expect.objectContaining({ code: 'AUTOMATION_CRON_TOO_FREQUENT' }));
    expect(() => assertTimedTrigger({ kind: 'cron', expression: '0,30 9 * * 1' }, zone, now, true)).toThrow(expect.objectContaining({ code: 'AUTOMATION_CRON_TOO_FREQUENT' }));
    expect(() => assertTimedTrigger({ kind: 'cron', expression: '0 25 * * *' }, zone, now, true)).toThrow(expect.objectContaining({ code: 'AUTOMATION_CRON_INVALID' }));
    expect(() => assertTimedTrigger({ kind: 'once', at: '2026-11-10T00:00:00Z' }, zone, now, true)).toThrow(expect.objectContaining({ code: 'AUTOMATION_ONCE_PAST' }));
    // A one-off that is off may keep its past time, so its record can be kept.
    expect(() => assertTimedTrigger({ kind: 'once', at: '2026-11-10T00:00:00Z' }, zone, now, false)).not.toThrow();
  });
});
