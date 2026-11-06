import {
  notificationPreferencesInputSchema,
  type Actor,
  type NotificationPreferencesInput,
  type NotificationPreferencesView,
} from '@yfp/contracts';
import { notificationPreferences, people, tenants, type Runtime } from '@yfp/database';
import { and, eq, sql } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { moduleReadDatabase, tenantTransaction, type ModuleTransaction } from './tenant-transaction.js';

type Executor = Runtime['db'] | ModuleTransaction;

/** Minutes since local midnight in `timeZone`. */
function localMinutes(at: Date, timeZone: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
    .formatToParts(at).map(part => [part.type, part.value]));
  return Number(parts.hour) * 60 + Number(parts.minute);
}

function toMinutes(value: string): number {
  const [hours, minutes] = value.split(':').map(Number);
  return hours! * 60 + minutes!;
}

/**
 * When a quiet window (`start`–`end`, local time, possibly across midnight) is in effect at `now`, the moment it
 * ends; otherwise null.
 */
export function quietUntil(now: Date, timeZone: string, start: string, end: string): Date | null {
  const minutes = localMinutes(now, timeZone);
  const from = toMinutes(start);
  const to = toMinutes(end);
  const inside = from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
  if (!inside) return null;
  const wait = (to - minutes + 24 * 60) % (24 * 60);
  const until = new Date(now.getTime() + wait * 60_000);
  until.setUTCSeconds(0, 0);
  return until;
}

export type DeliveryPlan = { send: false } | { send: true; notBefore?: Date };

/** Whether and when a Feishu delivery of `kind` should go to the person, following their preferences. */
export async function deliveryPlan(db: Executor, tenantId: string, personId: string, kind: string, now = new Date()): Promise<DeliveryPlan> {
  const [row] = await db.select({ preferences: notificationPreferences, timezone: tenants.timezone }).from(notificationPreferences)
    .innerJoin(tenants, eq(tenants.id, notificationPreferences.tenantId))
    .where(and(eq(notificationPreferences.tenantId, tenantId), eq(notificationPreferences.personId, personId)));
  if (!row) return { send: true };
  const { preferences, timezone } = row;
  if (!preferences.feishuEnabled || preferences.mutedKinds.includes(kind)) return { send: false };
  const until = preferences.quietStart && preferences.quietEnd ? quietUntil(now, timezone, preferences.quietStart, preferences.quietEnd) : null;
  return until ? { send: true, notBefore: until } : { send: true };
}

export class NotificationPreferenceService {
  constructor(private readonly runtime: Runtime) {}

  async get(actor: Actor): Promise<NotificationPreferencesView> {
    const db = moduleReadDatabase(this.runtime);
    const [person] = await db.select({ active: people.active, timezone: tenants.timezone }).from(people)
      .innerJoin(tenants, eq(tenants.id, people.tenantId))
      .where(and(eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId)));
    if (!person?.active) throw new DomainError(403, 'ACTOR_INACTIVE', '当前身份无效或已停用');
    const [row] = await db.select().from(notificationPreferences)
      .where(and(eq(notificationPreferences.tenantId, actor.tenantId), eq(notificationPreferences.personId, actor.personId)));
    return {
      version: row?.rowVersion ?? 0,
      feishuEnabled: row?.feishuEnabled ?? true,
      quietHours: row?.quietStart && row.quietEnd ? { start: row.quietStart, end: row.quietEnd } : null,
      mutedKinds: row?.mutedKinds ?? [],
      timezone: person.timezone,
    };
  }

  async update(actor: Actor, input: NotificationPreferencesInput): Promise<NotificationPreferencesView> {
    const { version, ...parsed } = notificationPreferencesInputSchema.parse(input);
    await tenantTransaction(this.runtime, actor, 'notifications', 'notifications.update_preferences', async tx => {
      const where = and(eq(notificationPreferences.tenantId, actor.tenantId), eq(notificationPreferences.personId, actor.personId));
      const [current] = await tx.select({ rowVersion: notificationPreferences.rowVersion }).from(notificationPreferences).where(where).for('update');
      if ((current?.rowVersion ?? 0) !== version) throw new DomainError(409, 'PREFERENCES_VERSION_CONFLICT', '通知设置已在其他地方修改，请刷新后重试');
      const values = {
        feishuEnabled: parsed.feishuEnabled,
        quietStart: parsed.quietHours?.start ?? null,
        quietEnd: parsed.quietHours?.end ?? null,
        mutedKinds: [...new Set(parsed.mutedKinds)],
      };
      if (current) {
        await tx.update(notificationPreferences).set({ ...values, rowVersion: sql`${notificationPreferences.rowVersion} + 1` }).where(where);
      } else {
        await tx.insert(notificationPreferences).values({ tenantId: actor.tenantId, personId: actor.personId, ...values });
      }
    });
    return this.get(actor);
  }
}
