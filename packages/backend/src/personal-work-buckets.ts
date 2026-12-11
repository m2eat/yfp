import { personalWorkBuckets, type IssuePriority, type PersonalWorkBucket } from '@yfp/contracts';

/** The day and the week (Monday to Sunday) 我的工作 sorts work against, in one time zone. */
export type BucketCalendar = { today: string; weekEnd: string; timeZone: string };

/** The calendar date of an instant in a time zone, as YYYY-MM-DD. */
export function localDate(instant: Date | string, timeZone: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(typeof instant === 'string' ? new Date(instant) : instant).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function addDays(date: string, days: number): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

/** The Sunday that closes the week (weeks start on Monday) the date falls in. */
export function weekEndOf(date: string): string {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(date, weekday === 0 ? 0 : 7 - weekday);
}

export function calendarFor(today: string, timeZone: string): BucketCalendar {
  return { today, weekEnd: weekEndOf(today), timeZone };
}

export function bucketCalendar(now: Date, timeZone: string): BucketCalendar {
  return calendarFor(localDate(now, timeZone), timeZone);
}

/**
 * The date an item is due: the earlier of its committed due date (an instant, read as a local date) and its target
 * date (already a calendar date); null when it has neither.
 */
export function dueDateOf(item: { committedDueAt: string | null; targetDate: string | null }, timeZone: string): string | null {
  const committed = item.committedDueAt ? localDate(item.committedDueAt, timeZone) : null;
  if (committed && item.targetDate) return committed < item.targetDate ? committed : item.targetDate;
  return committed ?? item.targetDate;
}

/** The one bucket a due date falls in, tried in order: overdue, today, this week, later, unscheduled. */
export function bucketOf(dueDate: string | null, calendar: BucketCalendar): PersonalWorkBucket {
  if (!dueDate) return 'unscheduled';
  if (dueDate < calendar.today) return 'overdue';
  if (dueDate === calendar.today) return 'today';
  if (dueDate <= calendar.weekEnd) return 'this_week';
  return 'later';
}

const priorityRank: Record<IssuePriority, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };
const bucketRank = Object.fromEntries(personalWorkBuckets.map((bucket, index) => [bucket, index])) as Record<PersonalWorkBucket, number>;

export type BucketSortable = { id: string; bucket: PersonalWorkBucket; dueDate: string | null; priority: IssuePriority; updatedAt: string };

/** Bucket order, then the earliest due date, the highest priority, and the latest update. */
export function compareBucketed(left: BucketSortable, right: BucketSortable): number {
  return bucketRank[left.bucket] - bucketRank[right.bucket]
    || (left.dueDate ?? '9999-12-31').localeCompare(right.dueDate ?? '9999-12-31')
    || priorityRank[left.priority] - priorityRank[right.priority]
    || right.updatedAt.localeCompare(left.updatedAt)
    || left.id.localeCompare(right.id);
}

export function emptyBucketCounts(): Record<PersonalWorkBucket, number> {
  return Object.fromEntries(personalWorkBuckets.map(bucket => [bucket, 0])) as Record<PersonalWorkBucket, number>;
}
