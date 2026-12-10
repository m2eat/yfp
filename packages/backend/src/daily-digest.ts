import type { Actor, PersonalWorkBucket, PersonalWorkItemView } from '@yfp/contracts';
import { automationDigestItems, externalIdentities, feishuDailyDigests, people, scheduledJobSettings, tenants, type Runtime } from '@yfp/database';
import { and, asc, eq, gte, inArray, isNull } from 'drizzle-orm';
import type { CommandBus } from './commands.js';
import { authorizeExternalOperation, dispatchExternalOperation, type ExternalOperationProjection } from './external-operations.js';
import { stringField } from './feishu-callback-auth.js';
import { enqueueModuleJob, moduleJobOutcomeTransaction, quarantineModuleJob, requireModuleJob } from './module-jobs.js';
import type { NotificationService } from './notifications.js';
import { tenantTransaction } from './tenant-transaction.js';
import type { WorkService } from './work.js';
import type { AgentPolicyService } from './agent-policy.js';

/** Default local start of the morning digest; organizations can move it or switch it off (scheduled_job_settings). */
export const DIGEST_HOUR = 9;
/** Two hours tolerate a short worker outage without retrying all day. */
export const DIGEST_WINDOW_HOURS = 2;
const TITLES_PER_LINE = 3;
/** Reminders listed one by one; any more are counted. */
const REMINDER_LINES = 10;
/** Reminders a digest never carried (the person was not reachable on Feishu) are dropped after this long. */
const REMINDER_DAYS = 7;

/** `reminderIds`: the automation reminders the text carries, marked as delivered once the digest goes out. */
type Digest = { text: string | null; date: string; reminderIds?: string[] };
type FeishuApp = { appId: string; tenantKey: string };

/**
 * The proactive morning digest (ADR 0001): once per person and local day, a Feishu bot message listing what needs
 * them. It is assembled from facts rather than generated, and replying continues the person's bot conversation.
 */
export class DailyDigestService {
  constructor(
    private readonly runtime: Runtime,
    private readonly work: WorkService,
    private readonly commands: CommandBus,
    private readonly notifications: NotificationService,
    private readonly agentPolicy: AgentPolicyService | null = null,
  ) {}

  async enqueueScheduled(now = new Date()): Promise<string> {
    const app = feishuApp();
    if (!app) return '未配置飞书应用';
    const recipients = await this.runtime.db.select({
      tenantId: people.tenantId, personId: people.id, timezone: tenants.timezone, enabled: scheduledJobSettings.enabled, hour: scheduledJobSettings.hour,
    }).from(people)
      .innerJoin(tenants, and(eq(tenants.id, people.tenantId), eq(tenants.feishuTenantKey, app.tenantKey)))
      .leftJoin(scheduledJobSettings, and(eq(scheduledJobSettings.tenantId, people.tenantId), eq(scheduledJobSettings.key, 'daily-digest')))
      .innerJoin(externalIdentities, and(
        eq(externalIdentities.tenantId, people.tenantId), eq(externalIdentities.personId, people.id),
        eq(externalIdentities.providerTenantKey, app.tenantKey), eq(externalIdentities.appId, app.appId),
      ))
      .where(eq(people.active, true));
    let queued = 0;
    for (const recipient of recipients) {
      if (recipient.enabled === false) continue;
      const start = recipient.hour ?? DIGEST_HOUR;
      const local = localClock(now, recipient.timezone);
      if (local.hour < start || local.hour >= start + DIGEST_WINDOW_HOURS) continue;
      queued += 1;
      await tenantTransaction(this.runtime, { tenantId: recipient.tenantId, system: 'daily-digest' }, 'feishu', 'feishu.digest.schedule', tx => enqueueModuleJob(this.runtime, tx, {
        key: 'daily-digest',
        // Reading someone's work requires their own qualification, so the job runs as that person.
        authority: { tenantId: recipient.tenantId, personId: recipient.personId },
        source: { owner: 'feishu', key: `daily-digest:${recipient.personId}:${local.date}` },
        payload: { personId: recipient.personId, date: local.date },
        dedupeKey: `daily-digest:${recipient.tenantId}:${recipient.personId}:${local.date}`,
        purpose: 'schedule',
      }));
    }
    return queued > 0 ? `发送时段内，为 ${queued} 人排队（每人每天最多一条）` : '不在任何组织的发送时段';
  }

  async processDigest(): Promise<void> {
    const execution = requireModuleJob(this.runtime, 'daily-digest');
    const personId = stringField(execution.payload.personId), date = stringField(execution.payload.date);
    const actor = execution.authority;
    if (!personId || !date || !('personId' in actor) || actor.personId !== personId) quarantineModuleJob('晨间摘要任务与收件人不匹配。');
    const app = feishuApp();
    const openId = app ? await this.openId(actor, app) : null;
    const digest = openId && app ? await this.compose(actor, date) : { text: null, date };
    if (!openId || !app || !digest.text) {
      await moduleJobOutcomeTransaction(this.runtime, tx => tx.insert(feishuDailyDigests).values({
        tenantId: actor.tenantId, personId, date, text: '', status: 'skipped',
      }).onConflictDoNothing());
      return;
    }
    const authorized = await tenantTransaction(this.runtime, actor, 'feishu', 'feishu.digest.send', async tx => {
      const [inserted] = await tx.insert(feishuDailyDigests).values({
        tenantId: actor.tenantId, personId, date, text: digest.text!, status: 'sending',
      }).onConflictDoNothing().returning();
      const [row] = inserted ? [inserted] : await tx.select().from(feishuDailyDigests).where(and(
        eq(feishuDailyDigests.tenantId, actor.tenantId), eq(feishuDailyDigests.personId, personId), eq(feishuDailyDigests.date, date),
      ));
      if (!row || row.status !== 'sending') return null;
      // The reminders this digest carries are delivered with it, so tomorrow's does not repeat them.
      if (inserted && digest.reminderIds?.length) {
        await tx.update(automationDigestItems).set({ digestDate: date }).where(and(
          eq(automationDigestItems.tenantId, actor.tenantId), eq(automationDigestItems.personId, personId),
          inArray(automationDigestItems.id, digest.reminderIds), isNull(automationDigestItems.digestDate),
        ));
      }
      return authorizeExternalOperation(this.runtime, tx, {
        action: 'feishu.message.create',
        source: { kind: 'feishu_daily_digest', id: row.id },
        provider: { appId: app.appId, tenantKey: app.tenantKey },
        request: { receiveIdType: 'open_id', receiveId: openId, msgType: 'text', content: { text: row.text }, uuid: row.id },
        idempotencyKey: row.id,
      });
    });
    if (!authorized) return;
    await dispatchExternalOperation(this.runtime, authorized, operation => this.notifications.sendAppMessage(operation), this.settleExternalOperation);
  }

  /** An unknown outcome leaves the digest in `sending`; it is never resent. */
  readonly settleExternalOperation: ExternalOperationProjection = async (tx, operation) => {
    const now = new Date().toISOString();
    const match = and(eq(feishuDailyDigests.tenantId, operation.tenantId), eq(feishuDailyDigests.id, operation.sourceId));
    if (operation.status === 'accepted') {
      await tx.update(feishuDailyDigests).set({ status: 'sent', operationId: operation.id, error: null, updatedAt: now }).where(match);
    } else if (operation.status === 'rejected') {
      await tx.update(feishuDailyDigests).set({ status: 'failed', operationId: operation.id, error: operation.reason, updatedAt: now }).where(match);
    } else {
      await tx.update(feishuDailyDigests).set({ operationId: operation.id, updatedAt: now }).where(match);
    }
  };

  /**
   * Returns no text when nothing needs the person today, so quiet days stay quiet. The open work is told by bucket, as
   * 我的工作 shows it (overdue, today, this week, later, unscheduled), then what waits on the person's own action.
   */
  async compose(actor: Actor, date: string): Promise<Digest> {
    const [person] = await this.runtime.db.select({ name: people.name }).from(people)
      .where(and(eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId)));
    const [summary, buckets] = await Promise.all([
      this.work.summarizePersonalWork(actor, {}),
      this.work.personalWorkBuckets(actor, { limit: 500 }, { today: date }),
    ]);
    const [handling, claimable, pending, review] = await Promise.all((['handling', 'claimable', 'pending', 'review'] as const).map(focus => summary.counts[focusCount[focus]] > 0
      ? this.work.queryPersonalWork(actor, { focus, page: 1, pageSize: TITLES_PER_LINE }).then(result => result.items)
      : Promise.resolve([])));
    const agentPending = (await this.commands.listActivities(actor, { limit: 100 })).filter(activity => activity.status === 'pending').length;
    const reminders = await this.pendingReminders(actor, date);
    const inBucket = (bucket: PersonalWorkBucket) => buckets.items.filter(item => item.bucket === bucket);
    const bucketLines = [
      line('已延期', buckets.counts.overdue, inBucket('overdue')),
      line('今天到期', buckets.counts.today, inBucket('today')),
      line('本周到期', buckets.counts.this_week, inBucket('this_week')),
      buckets.counts.later > 0 ? `· 之后到期 ${buckets.counts.later} 项` : null,
      buckets.counts.unscheduled > 0 ? `· 未排期 ${buckets.counts.unscheduled} 项` : null,
      buckets.counts.blocked > 0 ? `· 其中被阻塞 ${buckets.counts.blocked} 项，可在“我的工作”里催前序处理人` : null,
    ].filter((value): value is string => value !== null);
    const actionLines = [
      line('待你处理', summary.counts.handling, handling!),
      line('等待你认领', summary.counts.claimable, claimable!),
      line('待你确认的安排', summary.counts.pendingConfirmation, pending!),
      line('待你审核', summary.counts.review, review!),
      line('安排有冲突', summary.counts.conflicts, []),
      agentPending > 0 ? `· Agent 有 ${agentPending} 项操作等你确认（在首页处理）` : null,
    ].filter((value): value is string => value !== null);
    const reminderLines = [
      ...reminders.slice(0, REMINDER_LINES).map(reminder => `· ${reminder.message}`),
      ...(reminders.length > REMINDER_LINES ? [`· 另有 ${reminders.length - REMINDER_LINES} 条提醒`] : []),
    ];
    if (actionLines.length === 0 && buckets.counts.total === 0 && reminderLines.length === 0) return { text: null, date };
    const policy = await this.agentPolicy?.effective(actor);
    const canReply = !policy || (policy.enabled && policy.channels.includes('feishu'));
    return {
      date,
      text: [
        buckets.counts.total > 0 ? `${person?.name ?? ''}，早上好。与你相关的未结束工作 ${buckets.counts.total} 项：` : `${person?.name ?? ''}，早上好。`,
        ...bucketLines,
        ...(actionLines.length > 0 ? ['需要你动手的：', ...actionLines] : []),
        ...(reminderLines.length > 0 ? ['提醒：', ...reminderLines] : []),
        ...(canReply ? ['直接回复我，Agent 会接着帮你处理。'] : []),
      ].join('\n'),
      reminderIds: reminders.map(reminder => reminder.id),
    };
  }

  /** Reminders automations held for the person and no digest has carried yet, oldest first. */
  private async pendingReminders(actor: Actor, date: string): Promise<Array<{ id: string; message: string }>> {
    const since = new Date(Date.parse(`${date}T00:00:00Z`) - REMINDER_DAYS * 86_400_000).toISOString();
    return this.runtime.db.select({ id: automationDigestItems.id, message: automationDigestItems.message }).from(automationDigestItems).where(and(
      eq(automationDigestItems.tenantId, actor.tenantId), eq(automationDigestItems.personId, actor.personId),
      isNull(automationDigestItems.digestDate), gte(automationDigestItems.createdAt, since),
    )).orderBy(asc(automationDigestItems.createdAt), asc(automationDigestItems.id)).limit(200);
  }

  private async openId(actor: Actor, app: FeishuApp): Promise<string | null> {
    const [identity] = await this.runtime.db.select({ openId: externalIdentities.openId }).from(externalIdentities)
      .innerJoin(people, and(eq(people.tenantId, externalIdentities.tenantId), eq(people.id, externalIdentities.personId), eq(people.active, true)))
      .where(and(
        eq(externalIdentities.tenantId, actor.tenantId), eq(externalIdentities.personId, actor.personId),
        eq(externalIdentities.providerTenantKey, app.tenantKey), eq(externalIdentities.appId, app.appId),
      ));
    return identity?.openId ?? null;
  }
}

const focusCount = { handling: 'handling', claimable: 'claimable', pending: 'pendingConfirmation', review: 'review' } as const;

function line(label: string, count: number, items: ReadonlyArray<PersonalWorkItemView & { blocked?: boolean }>): string | null {
  if (count === 0) return null;
  const titles = items.slice(0, TITLES_PER_LINE).map(item => `「${item.title}」${item.blocked ? '（被阻塞）' : ''}`).join('');
  return `· ${label} ${count} 项${titles ? `：${titles}${count > TITLES_PER_LINE ? ' 等' : ''}` : ''}`;
}

export function feishuApp(): FeishuApp | null {
  const appId = process.env.FEISHU_APP_ID?.trim(), tenantKey = process.env.FEISHU_TENANT_KEY?.trim();
  return appId && tenantKey ? { appId, tenantKey } : null;
}

function localClock(now: Date, timeZone: string): { date: string; hour: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}
