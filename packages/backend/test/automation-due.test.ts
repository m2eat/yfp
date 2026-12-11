import { describe, expect, it } from 'vitest';
import { automationDueTriggerSchema, automationInputSchema, describeDueTrigger } from '@yfp/contracts';
import { basisWindow, dueMoment, isWorkingDay, localHour, shiftDate } from '../src/automation-due.js';
import { addDays } from '../src/personal-work-buckets.js';

// 2026-12-11 is a Friday.
const friday = '2026-12-11', saturday = '2026-12-12', sunday = '2026-12-13', monday = '2026-12-14';

describe('working days', () => {
  it('counts Monday to Friday as working days', () => {
    expect(isWorkingDay(friday)).toBe(true);
    expect(isWorkingDay(saturday)).toBe(false);
    expect(isWorkingDay(sunday)).toBe(false);
    expect(isWorkingDay(monday)).toBe(true);
  });

  it('moves by working days across a weekend when skipping, by calendar days otherwise', () => {
    expect(shiftDate(friday, 1, true)).toBe(monday);
    expect(shiftDate(monday, -1, true)).toBe(friday);
    expect(shiftDate(friday, 1, false)).toBe(saturday);
    expect(shiftDate(monday, -1, false)).toBe(sunday);
    expect(shiftDate('2026-12-10', 3, true)).toBe('2026-12-15');
    expect(shiftDate(friday, 5, true)).toBe('2026-12-18');
    // From a weekend, the next working day is the first step.
    expect(shiftDate(saturday, 1, true)).toBe(monday);
    expect(shiftDate(sunday, -1, true)).toBe(friday);
  });

  it('moves a same-day reminder on a weekend back to the Friday before', () => {
    expect(shiftDate(saturday, 0, true)).toBe(friday);
    expect(shiftDate(sunday, 0, true)).toBe(friday);
    expect(shiftDate(monday, 0, true)).toBe(monday);
    expect(shiftDate(sunday, 0, false)).toBe(sunday);
  });
});

describe('due moments', () => {
  const before = { offsetDays: -1, repeatEveryDays: null, skipNonWorkingDays: true };

  it('comes due on one day only without a repeat, so a rule saved later does not fire late', () => {
    // Due Monday, a day before skipping the weekend is Friday.
    expect(dueMoment(before, monday, '2026-12-10')).toBeNull();
    expect(dueMoment(before, monday, friday)).toBe(friday);
    expect(dueMoment(before, monday, saturday)).toBeNull();
    expect(dueMoment(before, monday, monday)).toBeNull();
  });

  it('repeats every N days from the first moment until today', () => {
    const overdue = { offsetDays: 1, repeatEveryDays: 2, skipNonWorkingDays: false };
    expect(dueMoment(overdue, '2026-12-01', '2026-12-01')).toBeNull();
    expect(dueMoment(overdue, '2026-12-01', '2026-12-02')).toBe('2026-12-02');
    expect(dueMoment(overdue, '2026-12-01', '2026-12-03')).toBe('2026-12-02');
    expect(dueMoment(overdue, '2026-12-01', '2026-12-04')).toBe('2026-12-04');
    expect(dueMoment(overdue, '2026-12-01', '2026-12-09')).toBe('2026-12-08');
  });

  it('repeats in working days when skipping weekends', () => {
    const overdue = { offsetDays: 1, repeatEveryDays: 2, skipNonWorkingDays: true };
    // Due Thursday 12-10: first Friday 12-11, then Tuesday 12-15, Thursday 12-17.
    expect(dueMoment(overdue, '2026-12-10', friday)).toBe(friday);
    expect(dueMoment(overdue, '2026-12-10', saturday)).toBe(friday);
    expect(dueMoment(overdue, '2026-12-10', monday)).toBe(friday);
    expect(dueMoment(overdue, '2026-12-10', '2026-12-15')).toBe('2026-12-15');
    expect(dueMoment(overdue, '2026-12-10', '2026-12-17')).toBe('2026-12-17');
  });

  it('narrows the scan to basis dates that can come due today', () => {
    for (const trigger of [before, { offsetDays: 3, repeatEveryDays: null, skipNonWorkingDays: true }, { offsetDays: 0, repeatEveryDays: null, skipNonWorkingDays: true }, { offsetDays: -2, repeatEveryDays: null, skipNonWorkingDays: false }]) {
      for (let day = 0; day < 21; day += 1) {
        const today = addDays('2026-12-01', day);
        const window = basisWindow(trigger, today);
        for (let back = -40; back <= 40; back += 1) {
          const basis = addDays(today, back);
          if (dueMoment(trigger, basis, today)) expect(basis >= window.from! && basis <= window.to).toBe(true);
        }
      }
    }
    expect(basisWindow({ offsetDays: 1, repeatEveryDays: 2, skipNonWorkingDays: false }, friday).from).toBeNull();
  });

  it('reads the hour in the organization time zone', () => {
    expect(localHour(new Date('2026-12-10T00:30:00Z'), 'Asia/Shanghai')).toBe(8);
    expect(localHour(new Date('2026-12-10T00:30:00Z'), 'UTC')).toBe(0);
  });
});

describe('due trigger contract', () => {
  it('describes the trigger in plain words', () => {
    expect(describeDueTrigger(automationDueTriggerSchema.parse({ kind: 'due', basis: 'committedDueAt', offsetDays: -1, skipNonWorkingDays: true })))
      .toBe('承诺截止前 1 天，跳过周末');
    expect(describeDueTrigger(automationDueTriggerSchema.parse({ kind: 'due', basis: 'committedDueAt', offsetDays: 1, repeatEveryDays: 2 })))
      .toBe('承诺截止后 1 天，之后每 2 天一次，直到工作项结束');
    expect(describeDueTrigger(automationDueTriggerSchema.parse({ kind: 'due', basis: 'targetDate', offsetDays: 0 }))).toBe('目标日期当天');
    expect(describeDueTrigger(automationDueTriggerSchema.parse({ kind: 'due', basis: 'stay', stage: 'review', offsetDays: 3 }))).toBe('在「待验收」阶段停留满 3 天');
  });

  it('asks a stay for one status or stage and at least a day, and a time trigger for a project', () => {
    expect(automationDueTriggerSchema.safeParse({ kind: 'due', basis: 'stay', offsetDays: 3 }).success).toBe(false);
    expect(automationDueTriggerSchema.safeParse({ kind: 'due', basis: 'stay', stage: 'active', offsetDays: 0 }).success).toBe(false);
    expect(automationDueTriggerSchema.safeParse({ kind: 'due', basis: 'targetDate', stage: 'active', offsetDays: 0 }).success).toBe(false);
    const notify = { kind: 'notify', roles: ['handler'], message: '提醒', digest: true } as const;
    expect(automationInputSchema.safeParse({ name: '提醒', trigger: { kind: 'due', basis: 'targetDate', offsetDays: 0 }, actions: [notify] }).success).toBe(false);
    expect(automationInputSchema.safeParse({
      name: '提醒', projectId: '6f1c1d38-9a4c-4c43-9d63-1b1f6f4e9a01', trigger: { kind: 'due', basis: 'targetDate', offsetDays: 0 },
      actions: [notify, { kind: 'labels', add: ['到期'] }],
    }).success).toBe(true);
    expect(automationInputSchema.safeParse({ name: '提醒', trigger: { kind: 'field_changed', fields: ['priority'] }, actions: [notify] }).success).toBe(true);
    expect(automationInputSchema.safeParse({ name: '提醒', trigger: { kind: 'schedule', time: '09:00', weekdays: [1] }, actions: [notify] }).success).toBe(false);
  });
});
