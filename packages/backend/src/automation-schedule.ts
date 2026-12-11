import { CronExpressionParser } from 'cron-parser';
import { AUTOMATION_CRON_MIN_INTERVAL_MINUTES, type AutomationTimedTrigger, type AutomationTrigger } from '@yfp/contracts';
import { DomainError } from './errors.js';

/** Minutes east of UTC of `timeZone` at `at`. */
function zoneOffsetMinutes(at: Date, timeZone: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at).map(part => [part.type, part.value]));
  const local = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return Math.round((local - at.getTime()) / 60_000);
}

/** The instant that reads as this wall-clock time in `timeZone`; `local` holds the wall clock in its UTC fields. */
function fromLocal(local: Date, timeZone: string): Date {
  const guess = new Date(local.getTime() - zoneOffsetMinutes(local, timeZone) * 60_000);
  return new Date(local.getTime() - zoneOffsetMinutes(guess, timeZone) * 60_000);
}

/** The instant a calendar day (`YYYY-MM-DD`) ends in `timeZone`: midnight local at the start of the next day. */
export function endOfLocalDay(date: string, timeZone: string): Date {
  const [year, month, day] = date.slice(0, 10).split('-').map(Number);
  return fromLocal(new Date(Date.UTC(year!, month! - 1, day! + 1)), timeZone);
}

/** `after` as a wall clock in `timeZone`, held in the UTC fields of a Date. */
function toLocal(after: Date, timeZone: string): Date {
  return new Date(after.getTime() + zoneOffsetMinutes(after, timeZone) * 60_000);
}

function clock(time: string): [number, number] {
  const [hours, minutes] = time.split(':').map(Number);
  return [hours!, minutes!];
}

/** The next moment after `after` that is `time` local on one of `weekdays` (1 = Monday … 7 = Sunday). */
export function nextScheduledRun(trigger: Extract<AutomationTrigger, { kind: 'schedule' }>, timeZone: string, after: Date): Date {
  const [hours, minutes] = clock(trigger.time);
  const localNow = toLocal(after, timeZone);
  for (let day = 0; day <= 7; day += 1) {
    const local = new Date(Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate() + day, hours, minutes));
    const weekday = local.getUTCDay() === 0 ? 7 : local.getUTCDay();
    if (!trigger.weekdays.includes(weekday)) continue;
    const exact = fromLocal(local, timeZone);
    if (exact.getTime() > after.getTime()) return exact;
  }
  throw new Error('Schedule has no matching weekday');
}

/** The next moment after `after` on one of `days` of a month at `time` local; a day past the month's end is its last day. */
function nextMonthlyRun(trigger: Extract<AutomationTrigger, { kind: 'monthly' }>, timeZone: string, after: Date): Date {
  const [hours, minutes] = clock(trigger.time);
  const localNow = toLocal(after, timeZone);
  for (let month = 0; month <= 12; month += 1) {
    const year = localNow.getUTCFullYear(), index = localNow.getUTCMonth() + month;
    const lastDay = new Date(Date.UTC(year, index + 1, 0)).getUTCDate();
    const days = [...new Set(trigger.days.map(day => Math.min(day, lastDay)))].sort((a, b) => a - b);
    for (const day of days) {
      const exact = fromLocal(new Date(Date.UTC(year, index, day, hours, minutes)), timeZone);
      if (exact.getTime() > after.getTime()) return exact;
    }
  }
  throw new Error('Monthly schedule has no matching day');
}

function cronRuns(expression: string, timeZone: string, after: Date) {
  return CronExpressionParser.parse(expression, { currentDate: after, tz: timeZone });
}

/** When a timed automation next runs after `after`; null once a one-off has passed. */
export function nextTriggerRun(trigger: AutomationTimedTrigger, timeZone: string, after: Date): Date | null {
  switch (trigger.kind) {
    case 'schedule': return nextScheduledRun(trigger, timeZone, after);
    case 'monthly': return nextMonthlyRun(trigger, timeZone, after);
    case 'once': return Date.parse(trigger.at) > after.getTime() ? new Date(trigger.at) : null;
    case 'cron': return cronRuns(trigger.expression, timeZone, after).next().toDate();
  }
}

/** Rejects cron expressions that do not parse or run more often than hourly, and one-offs already past. */
export function assertTimedTrigger(trigger: AutomationTimedTrigger, timeZone: string, now: Date, enabled: boolean): void {
  if (trigger.kind === 'once' && enabled && Date.parse(trigger.at) <= now.getTime() + 60_000) {
    throw new DomainError(400, 'AUTOMATION_ONCE_PAST', '单次运行的时间需晚于现在');
  }
  if (trigger.kind !== 'cron') return;
  let runs;
  try {
    runs = cronRuns(trigger.expression, timeZone, now);
  } catch {
    throw new DomainError(400, 'AUTOMATION_CRON_INVALID', 'Cron 表达式无法解析，格式为 5 段：分 时 日 月 周');
  }
  // A year of runs is enough to catch every gap a five-field expression can produce, without walking forever.
  let previous = runs.next().getTime();
  const horizon = now.getTime() + 366 * 86_400_000;
  for (let count = 0; count < 2000; count += 1) {
    if (!runs.hasNext()) return;
    const next = runs.next().getTime();
    if (next - previous < AUTOMATION_CRON_MIN_INTERVAL_MINUTES * 60_000) {
      throw new DomainError(400, 'AUTOMATION_CRON_TOO_FREQUENT', `Cron 自动化两次运行至少间隔 ${AUTOMATION_CRON_MIN_INTERVAL_MINUTES} 分钟`);
    }
    if (next > horizon) return;
    previous = next;
  }
}
