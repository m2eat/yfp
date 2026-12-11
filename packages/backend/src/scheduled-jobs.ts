import { CronExpressionParser } from 'cron-parser';
import {
  builtinModuleJobContracts,
  scheduledJobSettingsInputSchema,
  type Actor,
  type ConfigurableScheduledJobKey,
  type ModuleJobKey,
  type ScheduledJobHealth,
  type ScheduledJobView,
} from '@yfp/contracts';
import {
  agentManagementPolicies, auditEvents, automations, codeConnections, feishuDailyDigests, moduleJobs, reportTeamPolicies,
  scheduledJobSettings, scheduledJobTicks, tenants, type Runtime,
} from '@yfp/database';
import { and, countDistinct, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { nextScheduledRun } from './automations.js';
import { DIGEST_HOUR, DIGEST_WINDOW_HOURS, feishuApp } from './daily-digest.js';
import { DomainError } from './errors.js';
import { hasOrganizationAdmin } from './grants.js';
import { retentionDays } from './retention.js';
import { tenantTransaction } from './tenant-transaction.js';

export { recordScheduledTick } from './scheduled-job-ticks.js';

/** A wake has not happened for this many periods: the worker is probably not running. */
const STALE_PERIODS = 3;
const STALE_GRACE_MS = 2 * 60_000;
const DAY_MS = 86_400_000;

type Catalog = { key: ModuleJobKey; name: string; description: string; group: 'business' | 'system'; cadence: string; configureAt?: { label: string; href: string } };

/** What administrators see of each scheduled job, in display order. */
const catalog: Catalog[] = [
  { key: 'daily-digest', name: '晨间摘要', group: 'business', cadence: '每天一次（发送时段内每人最多一条）',
    description: '经飞书机器人给每位已绑定飞书的在职成员发送当天与其相关的工作；没有需要处理的事项则不发送。' },
  { key: 'report-reminder', name: '报告提醒与催交', group: 'business', cadence: '每分钟检查', configureAt: { label: '在工作报告的团队设置中配置', href: '/reports' },
    description: '按各团队的报告策略，在截止前提醒、逾期后催交。' },
  { key: 'agent-management', name: '项目风险扫描', group: 'business', cadence: '每分钟检查到期项目', configureAt: { label: '在项目管理的 Agent 管理中配置', href: '/projects' },
    description: '按项目的管理策略，定期检查逾期、阻塞、无人负责等风险并提醒项目负责人。' },
  { key: 'automations', name: '自动化调度', group: 'business', cadence: '每分钟', configureAt: { label: '查看全部自动化', href: '/admin?tab=automations' },
    description: '运行成员创建的、到点的定时自动化。' },
  { key: 'automation-due', name: '工作项时间提醒', group: 'business', cadence: '每小时', configureAt: { label: '查看全部自动化', href: '/admin?tab=automations' },
    description: '检查按工作项时间触发的自动化（如承诺截止前 1 天、超期后每 2 天、在某状态停留满 N 天），每条工作项每个时点只触发一次；每天 8:00（组织时区）起触发。' },
  { key: 'domain-events', name: '领域事件分发', group: 'system', cadence: '每分钟',
    description: '把工作项、报告、代码事件投递给自动化、出站 Webhook 等订阅方；停止时事件触发的自动化与 Webhook 都会延迟。' },
  { key: 'code-poll', name: '代码平台轮询', group: 'system', cadence: '每 10 分钟',
    description: '为无法向本系统推送 Webhook 的代码平台刷新已关联 PR 的状态与检查。' },
  { key: 'retention', name: '数据清理', group: 'system', cadence: '每天一次',
    description: `清理过期的运行记录：领域事件与 Webhook 投递保留 ${retentionDays.domainEvents} 天，自动化运行记录与事件失败保留 ${retentionDays.automationRuns} 天，Agent 生成的文件保留 ${retentionDays.agentFiles} 天。` },
  { key: 'collaboration-attachment-cleanup', name: '附件清理', group: 'system', cadence: '每小时',
    description: '删除上传后未发布的协作附件。' },
];

type Settings = { version: number; enabled: boolean; hour: number };

/** The built-in scheduled jobs of the deployment and what they do for one organization; administrators only. */
export class ScheduledJobsService {
  constructor(private readonly runtime: Runtime) {}

  async overview(actor: Actor, now = new Date()): Promise<ScheduledJobView[]> {
    await this.requireAdmin(actor);
    const keys = catalog.map(item => item.key);
    const [tenant] = await this.runtime.db.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, actor.tenantId));
    const timezone = tenant?.timezone ?? 'Asia/Shanghai';
    const ticks = new Map((await this.runtime.db.select().from(scheduledJobTicks).where(inArray(scheduledJobTicks.key, keys))).map(tick => [tick.key, tick]));
    const failed = new Map((await this.runtime.db.select({ key: moduleJobs.key, count: sql<number>`count(*)` }).from(moduleJobs).where(and(
      eq(moduleJobs.tenantId, actor.tenantId), inArray(moduleJobs.key, keys), inArray(moduleJobs.status, ['failed', 'quarantined']),
      gte(moduleJobs.createdAt, new Date(now.getTime() - DAY_MS).toISOString()),
    )).groupBy(moduleJobs.key)).map(row => [row.key, Number(row.count)]));
    const digest = await this.digestSettings(actor.tenantId);
    const summaries = await this.summaries(actor.tenantId, now, digest);

    return catalog.map(item => {
      const tick = ticks.get(item.key);
      const schedule = builtinModuleJobContracts[item.key].schedule!;
      const settings = item.key === 'daily-digest' ? digest : null;
      let nextRunAt: string | null = nextCron(schedule.cron, schedule.tz, now);
      if (item.key === 'daily-digest') {
        nextRunAt = digest.enabled ? nextScheduledRun({ kind: 'schedule', time: `${String(digest.hour).padStart(2, '0')}:00`, weekdays: [1, 2, 3, 4, 5, 6, 7] }, timezone, now).toISOString() : null;
      }
      return {
        key: item.key, name: item.name, description: item.description, group: item.group,
        cadence: item.key === 'daily-digest' ? `每天 ${digest.hour}:00–${digest.hour + DIGEST_WINDOW_HOURS}:00，每人最多一条` : item.cadence,
        health: health(settings?.enabled === false, tick, schedule.cron, schedule.tz, now),
        lastRunAt: tick?.startedAt ?? null,
        lastSucceededAt: tick?.lastSucceededAt ?? null,
        lastDetail: tick ? (tick.status === 'failed' ? tick.error : tick.detail || null) : null,
        consecutiveFailures: tick?.consecutiveFailures ?? 0,
        nextRunAt,
        failedJobs24h: failed.get(item.key) ?? 0,
        summary: summaries[item.key] ?? '',
        configureAt: item.configureAt ?? null,
        settings,
      };
    });
  }

  async updateSettings(actor: Actor, key: string, input: unknown): Promise<ScheduledJobView> {
    if (key !== 'daily-digest') throw new DomainError(404, 'SCHEDULED_JOB_NOT_CONFIGURABLE', '该定时任务没有可修改的设置');
    const parsed = scheduledJobSettingsInputSchema.parse(input);
    await this.requireAdmin(actor);
    const jobKey: ConfigurableScheduledJobKey = key;
    await tenantTransaction(this.runtime, actor, 'feishu', 'scheduled_job.settings_updated', async tx => {
      const where = and(eq(scheduledJobSettings.tenantId, actor.tenantId), eq(scheduledJobSettings.key, jobKey));
      const [current] = await tx.select({ rowVersion: scheduledJobSettings.rowVersion }).from(scheduledJobSettings).where(where).for('update');
      if ((current?.rowVersion ?? 0) !== parsed.version) throw new DomainError(409, 'SCHEDULED_JOB_VERSION_CONFLICT', '设置已被其他人修改，请刷新后重试');
      const values = { enabled: parsed.enabled, hour: parsed.hour, updatedAt: new Date().toISOString() };
      if (current) await tx.update(scheduledJobSettings).set({ ...values, rowVersion: sql`${scheduledJobSettings.rowVersion} + 1` }).where(where);
      else await tx.insert(scheduledJobSettings).values({ tenantId: actor.tenantId, key: jobKey, ...values });
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId, actorId: actor.personId, action: 'scheduled_job.settings_updated', entityId: actor.tenantId,
        details: { key: jobKey, enabled: parsed.enabled, hour: parsed.hour },
      });
    });
    return (await this.overview(actor)).find(view => view.key === key)!;
  }

  private async digestSettings(tenantId: string): Promise<Settings> {
    const [row] = await this.runtime.db.select().from(scheduledJobSettings)
      .where(and(eq(scheduledJobSettings.tenantId, tenantId), eq(scheduledJobSettings.key, 'daily-digest')));
    return { version: row?.rowVersion ?? 0, enabled: row?.enabled ?? true, hour: row?.hour ?? DIGEST_HOUR };
  }

  /** One line per job about this organization, from the job's own records. */
  private async summaries(tenantId: string, now: Date, digest: Settings): Promise<Partial<Record<ModuleJobKey, string>>> {
    const db = this.runtime.db;
    const [latestDigest] = await db.select({ date: feishuDailyDigests.date }).from(feishuDailyDigests)
      .where(eq(feishuDailyDigests.tenantId, tenantId)).orderBy(desc(feishuDailyDigests.date)).limit(1);
    let digestLine = !feishuApp() ? '未配置飞书应用，不会发送' : !digest.enabled ? '已关闭' : '还没有发送记录';
    if (latestDigest && feishuApp() && digest.enabled) {
      const counts = Object.fromEntries((await db.select({ status: feishuDailyDigests.status, count: sql<number>`count(*)` }).from(feishuDailyDigests)
        .where(and(eq(feishuDailyDigests.tenantId, tenantId), eq(feishuDailyDigests.date, latestDigest.date)))
        .groupBy(feishuDailyDigests.status)).map(row => [row.status, Number(row.count)]));
      digestLine = `${latestDigest.date}：已发送 ${counts.sent ?? 0} 人，无事项跳过 ${counts.skipped ?? 0} 人${counts.failed ? `，失败 ${counts.failed} 人` : ''}`;
    }
    const [{ teams }] = await db.select({ teams: countDistinct(reportTeamPolicies.teamId) }).from(reportTeamPolicies)
      .where(eq(reportTeamPolicies.tenantId, tenantId)) as [{ teams: number }];
    const [scan] = await db.select({ enabled: sql<number>`count(distinct ${agentManagementPolicies.projectId}) filter (where ${agentManagementPolicies.enabled})` })
      .from(agentManagementPolicies).where(eq(agentManagementPolicies.tenantId, tenantId));
    const [{ scheduled }] = await db.select({ scheduled: sql<number>`count(*)` }).from(automations).where(and(
      eq(automations.tenantId, tenantId), eq(automations.enabled, true), sql`${automations.trigger}->>'kind' in ('schedule', 'monthly', 'once', 'cron')`,
    )) as [{ scheduled: number }];
    const [{ dueRules }] = await db.select({ dueRules: sql<number>`count(*)` }).from(automations).where(and(
      eq(automations.tenantId, tenantId), eq(automations.enabled, true), sql`${automations.trigger}->>'kind' = 'due'`,
    )) as [{ dueRules: number }];
    const [{ connections }] = await db.select({ connections: sql<number>`count(*)` }).from(codeConnections)
      .where(eq(codeConnections.tenantId, tenantId)) as [{ connections: number }];
    return {
      'daily-digest': digestLine,
      'report-reminder': Number(teams) > 0 ? `${teams} 个团队设置了报告策略` : '还没有团队设置报告策略',
      'agent-management': Number(scan?.enabled ?? 0) > 0 ? `${scan!.enabled} 个项目开启了扫描` : '还没有项目开启扫描',
      automations: `${scheduled} 条启用中的定时自动化`,
      'automation-due': `${dueRules} 条启用中的工作项时间自动化`,
      'code-poll': `${connections} 个代码仓库连接`,
    };
  }

  private async requireAdmin(actor: Actor): Promise<void> {
    if (!await hasOrganizationAdmin(this.runtime.db, actor)) throw new DomainError(403, 'ORG_ADMIN_REQUIRED', '该操作需要组织管理员权限');
  }
}

function nextCron(cron: string, tz: string, now: Date): string {
  return CronExpressionParser.parse(cron, { currentDate: now, tz }).next().toDate().toISOString();
}

/** The length of one period of `cron` around `now`. */
function periodMs(cron: string, tz: string, now: Date): number {
  const expression = CronExpressionParser.parse(cron, { currentDate: now, tz });
  const first = expression.next().getTime();
  return expression.next().getTime() - first;
}

function health(off: boolean, tick: typeof scheduledJobTicks.$inferSelect | undefined, cron: string, tz: string, now: Date): ScheduledJobHealth {
  if (off) return 'off';
  if (!tick) return 'never';
  if (now.getTime() - Date.parse(tick.startedAt) > STALE_PERIODS * periodMs(cron, tz, now) + STALE_GRACE_MS) return 'stale';
  return tick.status === 'failed' ? 'failing' : 'ok';
}
