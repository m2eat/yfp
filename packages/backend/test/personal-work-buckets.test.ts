import { describe, expect, it } from 'vitest';
import { bucketCalendar, bucketOf, calendarFor, compareBucketed, dueDateOf, localDate, weekEndOf, type BucketSortable } from '../src/personal-work-buckets.js';

describe('我的工作 buckets', () => {
  it('takes today in the organization time zone, not the server one', () => {
    // 2026-11-05 17:30 UTC is already 11-06 in Shanghai, still 11-05 in New York.
    const now = new Date('2026-11-05T17:30:00Z');
    expect(bucketCalendar(now, 'Asia/Shanghai').today).toBe('2026-11-06');
    expect(bucketCalendar(now, 'America/New_York').today).toBe('2026-11-05');
    expect(bucketCalendar(now, 'UTC').today).toBe('2026-11-05');
    // Just before and at local midnight.
    expect(localDate('2026-11-05T15:59:59Z', 'Asia/Shanghai')).toBe('2026-11-05');
    expect(localDate('2026-11-05T16:00:00Z', 'Asia/Shanghai')).toBe('2026-11-06');
  });

  it('reads a committed due instant as a local date, so the same commitment is today in one zone and overdue in another', () => {
    const item = { committedDueAt: '2026-11-05T20:00:00Z', targetDate: null };
    const now = new Date('2026-11-06T02:00:00Z');
    // Shanghai: due 11-06 04:00 local, today 11-06.
    expect(bucketOf(dueDateOf(item, 'Asia/Shanghai'), bucketCalendar(now, 'Asia/Shanghai'))).toBe('today');
    // Los Angeles: due 11-05 12:00 local, today 11-05 (18:00 local) → still today.
    expect(bucketOf(dueDateOf(item, 'America/Los_Angeles'), bucketCalendar(now, 'America/Los_Angeles'))).toBe('today');
    // London: due 11-05 20:00 local, today is 11-06 02:00 local → overdue.
    expect(bucketOf(dueDateOf(item, 'Europe/London'), bucketCalendar(now, 'Europe/London'))).toBe('overdue');
    // Postgres hands timestamps back as "2026-11-05 20:00:00+00".
    expect(dueDateOf({ committedDueAt: '2026-11-05 20:00:00+00', targetDate: null }, 'Asia/Shanghai')).toBe('2026-11-06');
  });

  it('uses the earlier of the committed due date and the target date', () => {
    expect(dueDateOf({ committedDueAt: '2026-11-10T02:00:00Z', targetDate: '2026-11-08' }, 'Asia/Shanghai')).toBe('2026-11-08');
    expect(dueDateOf({ committedDueAt: '2026-11-07T02:00:00Z', targetDate: '2026-11-08' }, 'Asia/Shanghai')).toBe('2026-11-07');
    expect(dueDateOf({ committedDueAt: null, targetDate: '2026-11-08' }, 'Asia/Shanghai')).toBe('2026-11-08');
    expect(dueDateOf({ committedDueAt: null, targetDate: null }, 'Asia/Shanghai')).toBeNull();
  });

  it('puts each date in exactly one bucket, with weeks running Monday to Sunday', () => {
    const friday = calendarFor('2026-11-06', 'Asia/Shanghai');
    expect(friday.weekEnd).toBe('2026-11-08');
    expect(bucketOf('2026-11-05', friday)).toBe('overdue');
    expect(bucketOf('2025-01-01', friday)).toBe('overdue');
    expect(bucketOf('2026-11-06', friday)).toBe('today');
    expect(bucketOf('2026-11-07', friday)).toBe('this_week');
    expect(bucketOf('2026-11-08', friday)).toBe('this_week');
    expect(bucketOf('2026-11-09', friday)).toBe('later');
    expect(bucketOf(null, friday)).toBe('unscheduled');
  });

  it('has no "this week" left on Sunday and a whole week on Monday', () => {
    expect(weekEndOf('2026-11-08')).toBe('2026-11-08'); // Sunday
    expect(bucketOf('2026-11-09', calendarFor('2026-11-08', 'UTC'))).toBe('later');
    expect(weekEndOf('2026-11-09')).toBe('2026-11-15'); // Monday
    expect(bucketOf('2026-11-15', calendarFor('2026-11-09', 'UTC'))).toBe('this_week');
    // Across a month and a year end.
    expect(weekEndOf('2026-12-30')).toBe('2027-01-03');
  });

  it('the week follows the local day near midnight', () => {
    // Sunday 2026-11-08 16:30 UTC is Monday 00:30 in Shanghai: a new week has begun there.
    const now = new Date('2026-11-08T16:30:00Z');
    expect(bucketCalendar(now, 'Asia/Shanghai')).toEqual({ today: '2026-11-09', weekEnd: '2026-11-15', timeZone: 'Asia/Shanghai' });
    expect(bucketCalendar(now, 'UTC')).toEqual({ today: '2026-11-08', weekEnd: '2026-11-08', timeZone: 'UTC' });
    expect(bucketOf('2026-11-12', bucketCalendar(now, 'Asia/Shanghai'))).toBe('this_week');
    expect(bucketOf('2026-11-12', bucketCalendar(now, 'UTC'))).toBe('later');
  });

  it('sorts by bucket, then due date, priority and latest update', () => {
    const item = (id: string, values: Partial<BucketSortable>): BucketSortable => ({ id, bucket: 'later', dueDate: '2026-11-20', priority: 'medium', updatedAt: '2026-11-01T00:00:00Z', ...values });
    const items = [
      item('unscheduled', { bucket: 'unscheduled', dueDate: null }),
      item('later-low', { priority: 'low' }),
      item('later-urgent', { priority: 'urgent' }),
      item('overdue', { bucket: 'overdue', dueDate: '2026-11-01' }),
      item('later-early', { dueDate: '2026-11-10' }),
      item('later-urgent-new', { priority: 'urgent', updatedAt: '2026-11-02T00:00:00Z' }),
    ];
    expect(items.sort(compareBucketed).map(entry => entry.id)).toEqual(['overdue', 'later-early', 'later-urgent-new', 'later-urgent', 'later-low', 'unscheduled']);
  });
});
