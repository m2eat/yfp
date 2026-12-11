import type { AutomationDueTrigger } from '@yfp/contracts';
import { addDays } from './personal-work-buckets.js';

/**
 * Work-item time triggers fire from this local hour on the day they come due, so a reminder held for the morning digest
 * makes that morning's digest (09:00 by default) and an immediate one does not arrive in the night.
 */
export const DUE_FIRE_HOUR = 8;

/**
 * Working days are Monday to Friday. The organization has no working calendar or holiday list yet (report policies keep
 * their own per team), so public holidays count as working days.
 */
export function isWorkingDay(date: string): boolean {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return weekday !== 0 && weekday !== 6;
}

/**
 * `date` moved by `days`. Skipping non-working days, the days are counted in working days (Friday + 1 is Monday,
 * Monday − 1 is Friday), and a move by 0 that lands on a weekend goes back to the Friday before, so a reminder never
 * comes later than the day it is about.
 */
export function shiftDate(date: string, days: number, skipNonWorkingDays: boolean): string {
  if (!skipNonWorkingDays) return addDays(date, days);
  let day = date;
  if (days === 0) {
    while (!isWorkingDay(day)) day = addDays(day, -1);
    return day;
  }
  const step = days > 0 ? 1 : -1;
  for (let left = Math.abs(days); left > 0;) {
    day = addDays(day, step);
    if (isWorkingDay(day)) left -= 1;
  }
  return day;
}

/**
 * The moment a time trigger is due on `today` for a work item whose basis date is `basis`: the latest day it comes due
 * that is not after today, or null. Without a repeat it comes due on one day only, so a rule saved after that day (or
 * a basis date moved past it) does not fire late; with a repeat, the latest of its days fires, every `repeatEveryDays`
 * days after the first.
 */
export function dueMoment(trigger: Pick<AutomationDueTrigger, 'offsetDays' | 'repeatEveryDays' | 'skipNonWorkingDays'>, basis: string, today: string): string | null {
  const first = shiftDate(basis, trigger.offsetDays, trigger.skipNonWorkingDays);
  if (first > today) return null;
  if (!trigger.repeatEveryDays) return first === today ? first : null;
  let moment = first;
  // Bounded: a repeat of at least a day reaches any today within a few thousand steps.
  for (let step = 0; step < 5000; step += 1) {
    const next = shiftDate(moment, trigger.repeatEveryDays, trigger.skipNonWorkingDays);
    if (next > today) return moment;
    moment = next;
  }
  return moment;
}

/**
 * The first day on or after `from` a time trigger comes due for a basis date, or null when it never will again (its one
 * day has passed, without a repeat). The same days as `dueMoment`.
 */
export function nextDueDate(trigger: Pick<AutomationDueTrigger, 'offsetDays' | 'repeatEveryDays' | 'skipNonWorkingDays'>, basis: string, from: string): string | null {
  let moment = shiftDate(basis, trigger.offsetDays, trigger.skipNonWorkingDays);
  if (moment >= from) return moment;
  if (!trigger.repeatEveryDays) return null;
  for (let step = 0; step < 5000 && moment < from; step += 1) moment = shiftDate(moment, trigger.repeatEveryDays, trigger.skipNonWorkingDays);
  return moment >= from ? moment : null;
}

/**
 * How far from today a basis date can lie and still come due today, in calendar days, for narrowing the scan: a working
 * day is at most 3 calendar days (over a weekend), and the reminder of a move by 0 can step back 2.
 */
export function basisWindow(trigger: Pick<AutomationDueTrigger, 'offsetDays' | 'repeatEveryDays' | 'skipNonWorkingDays'>, today: string): { from: string | null; to: string } {
  const span = trigger.skipNonWorkingDays ? Math.ceil(Math.abs(trigger.offsetDays) * 7 / 5) + 3 : Math.abs(trigger.offsetDays);
  const centre = addDays(today, -trigger.offsetDays);
  const slack = trigger.skipNonWorkingDays ? span - Math.abs(trigger.offsetDays) : 0;
  return { from: trigger.repeatEveryDays ? null : addDays(centre, -slack - 1), to: addDays(centre, slack + 1) };
}

/** The local hour (0–23) of an instant in a time zone. */
export function localHour(instant: Date, timeZone: string): number {
  const hour = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', hourCycle: 'h23' }).formatToParts(instant).find(part => part.type === 'hour');
  return Number(hour?.value ?? 0);
}
