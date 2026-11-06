import { createHash, randomUUID } from 'node:crypto';
import { and, desc, eq, gte, inArray, like, sql } from 'drizzle-orm';
import {
  reportNudgeSchema,
  type Actor,
  type FeishuSelfMessageResult,
  type NotificationSource,
  type ReportDeliveryView,
  type ReportKind,
  type ReportNudgeInput,
  type ReportNotificationEvent,
} from '@yfp/contracts';
import {
  notificationDeliveries,
  notifications,
  people,
  reports,
  teams,
  tenantModuleOperations,
  tenants,
  type Runtime,
} from '@yfp/database';
import { DomainError } from './errors.js';
import { FeishuCapabilityService } from './feishu-capabilities.js';
import { isModuleEnabled, moduleTransaction, withModuleInvocation, type ModuleAuthority, type ModuleTransaction } from './module-admission.js';
import { enqueueModuleJob, quarantineModuleJob, requireModuleJob } from './module-jobs.js';
import type { NotificationDispatchAccess, NotificationSourceOwner } from './notification-source-owners.js';
import { ReportService, type ReportTeamPeriodState } from './reports.js';

type QueueResult = { inbox: boolean; delivery: boolean };
type ReportDeliveryAuthorization = { allowed: true } | { allowed: false; error: string };

export function createReportNotificationSourceOwner(service: ReportNotificationService): NotificationSourceOwner {
  return {
    owner: 'reports',
    async qualifyRead(actor, source, tx) {
      const event = reportEventFromSource(source);
      if (!event || !await service.canReadReportNotification(actor, event, tx)) {
        throw new DomainError(403, 'NOTIFICATION_SOURCE_FORBIDDEN', '报告通知来源当前不可读取。');
      }
      return { objectPath: reportPath(event) };
    },
    async qualifyDispatch(authority, source, target, _input, tx): Promise<NotificationDispatchAccess> {
      const event = reportEventFromSource(source);
      if (!event || target.targetType !== 'person' || !target.targetPersonId || target.bindingId !== null) {
        throw new DomainError(403, 'NOTIFICATION_SOURCE_FORBIDDEN', '报告通知只能发送给当前明确的个人。');
      }
      const result = await service.authorizeReportDelivery({
        tenantId: authority.tenantId,
        targetPersonId: target.targetPersonId,
        reportEvent: event,
      }, tx);
      if (!result.allowed) throw new DomainError(403, 'NOTIFICATION_SOURCE_FORBIDDEN', result.error);
      return { objectPath: reportPath(event), assignment: null, groupReceiveId: null };
    },
  };
}


type ReportNotificationEnvelope = ReportNotificationEvent & { protocolVersion: 1 };

type QueuedEvent = {
  event: ReportNotificationEnvelope;
  eventKey: (personId: string) => string;
  kind: string;
  message: string;
  recipients: string[];
  sourceActorId: string | null;
  tenantId: string;
  transport: boolean;
  cooldownSince?: string;
};

const reportKinds: readonly ReportKind[] = ['daily', 'weekly', 'monthly'];
const nudgeCooldownMs = 60 * 60 * 1000;
const reportNotificationProtocolVersion = 1;

export class ReportNotificationService {
  constructor(
    private readonly runtime: Runtime,
    private readonly reportsService: ReportService,
    private readonly feishuSelfTester?: FeishuCapabilityService,
  ) {}

  async enqueueScheduled(now = new Date()): Promise<void> {
    const scheduledFor = new Date(Math.floor(now.getTime() / 60_000) * 60_000).toISOString();
    const reportTeams = await this.runtime.db.select({
      tenantId: teams.tenantId,
      teamId: teams.id,
    }).from(teams);

    for (const team of reportTeams) {
      const authority = { tenantId: team.tenantId, system: 'report-reminder' } as const;
      try {
        await this.withOptionalFeishu(authority, 'reports.notifications.enqueue-scheduled', async (tx, feishuAvailable) => {
          await enqueueModuleJob(this.runtime, tx, {
            key: 'report-reminder',
            authority,
            source: { owner: 'reports', key: `report-reminder:${team.teamId}:${scheduledFor}` },
            payload: { teamId: team.teamId, scheduledFor },
            dedupeKey: `report-reminder:${team.tenantId}:${team.teamId}:${scheduledFor}`,
            participants: ['notifications', ...(feishuAvailable ? ['feishu'] : [])],
            purpose: 'schedule',
          });
        });
      } catch (error) {
        if (error instanceof DomainError && ['MODULE_NOT_ENABLED', 'MODULE_NOT_PROVISIONED', 'TENANT_NOT_FOUND'].includes(error.code)) continue;
        throw error;
      }
    }
  }

  async tickTeam(): Promise<void> {
    const execution = requireModuleJob(this.runtime, 'report-reminder');
    const teamId = execution.payload.teamId;
    const scheduledFor = execution.payload.scheduledFor;
    const scheduledAt = typeof scheduledFor === 'string' ? new Date(scheduledFor) : null;
    if (!isId(teamId) || typeof scheduledFor !== 'string' || !scheduledAt || Number.isNaN(scheduledAt.getTime())
      || !isSystemAuthority(execution.authority, 'report-reminder')
      || execution.sourceActorId !== null
      || execution.sourceOwner !== 'reports'
      || execution.sourceKey !== `report-reminder:${teamId}:${scheduledFor}`) {
      quarantineModuleJob('报告提醒任务不保留可解释的来源协议。');
    }

    await this.withOptionalFeishu(execution.authority, 'reports.notifications.tick-team', async (tx, feishuAvailable) => {
      const [team] = await tx.select({ id: teams.id }).from(teams).where(and(
        eq(teams.tenantId, execution.tenantId),
        eq(teams.id, teamId),
      ));
      if (!team) return;
      const [tenant] = await tx.select({ timezone: tenants.timezone }).from(tenants)
        .where(eq(tenants.id, execution.tenantId));
      if (!tenant) return;
      const enabledAt = await this.reportsEnabledAt(execution.tenantId, tx);
      const date = localDate(tenant.timezone, scheduledAt);
      for (const kind of reportKinds) {
        const state = await this.reportsService.resolveTeamPeriod(execution.tenantId, teamId, kind, date, scheduledAt, tx);
        await this.schedulePeriod(state, scheduledAt, enabledAt, feishuAvailable, tx);
      }
    });
  }

  async processSubmitted(): Promise<void> {
    const execution = requireModuleJob(this.runtime, 'report-submitted');
    const reportId = execution.payload.reportId;
    const revision = execution.payload.revision;
    if (!isId(reportId) || typeof revision !== 'number' || !Number.isInteger(revision) || revision <= 0
      || !isSystemAuthority(execution.authority, 'report-submitted')
      || execution.sourceOwner !== 'reports'
      || execution.sourceKey !== `report:${reportId}:revision:${revision}`) {
      quarantineModuleJob('报告提交通知任务不保留可解释的来源协议。');
    }

    await moduleTransaction(
      this.runtime,
      execution.authority,
      'reports',
      'reports.notifications.process-submitted',
      async tx => {
        const [report] = await tx.select({
          tenantId: reports.tenantId,
          authorId: reports.authorId,
          currentRevision: reports.currentRevision,
          id: reports.id,
          kind: reports.kind,
          periodStart: reports.periodStart,
          status: reports.status,
        }).from(reports).where(and(
          eq(reports.tenantId, execution.tenantId),
          eq(reports.id, reportId),
        ));
        if (!report || report.authorId !== execution.sourceActorId
          || report.status !== 'submitted' || report.currentRevision !== revision) return;

        const now = new Date();
        const reportTeams = await tx.select({ teamId: teams.id }).from(teams)
          .where(eq(teams.tenantId, execution.tenantId));
        for (const team of reportTeams) {
          const state = await this.reportsService.resolveTeamPeriod(
            execution.tenantId,
            team.teamId,
            report.kind,
            report.periodStart,
            now,
            tx,
          );
          const current = state.currentPolicy;
          if (!state.policy || state.policyVersion === null || !current?.rules.notifyOnSubmit) continue;
          const author = state.members.find(member => member.id === report.authorId);
          if (!author
            || !author.active
            || !author.required
            || author.status !== 'submitted'
            || author.reportId !== report.id
            || author.revision !== revision) continue;
          const event = reportEvent(state, 'submitted', report.id, revision);
          await this.enqueue({
            tenantId: state.tenantId,
            event,
            eventKey: () => `report:submitted:${state.teamId}:${report.id}:${revision}`,
            kind: 'report_submitted',
            message: `${author.name} 已提交${kindLabel(state.kind)}。`,
            recipients: current.managerIds.filter(managerId => managerId !== report.authorId),
            sourceActorId: execution.sourceActorId,
            transport: false,
          }, tx);
        }
      },
      { participants: ['notifications'] },
    );
  }

  async nudge(actor: Actor, teamId: string, input: ReportNudgeInput): Promise<{ queued: number; skipped: number }> {
    const parsed = reportNudgeSchema.parse(input);
    return this.withOptionalFeishu(actor, 'reports.notifications.nudge', async (tx, feishuAvailable) => {
      await this.reportsService.requireTeamReader(actor, teamId, tx);
      const now = new Date();
      const state = await this.reportsService.resolveTeamPeriod(actor.tenantId, teamId, parsed.kind, parsed.date, now, tx);
      const requested = [...new Set(parsed.personIds)];
      const current = state.currentPolicy;
      if (!state.policy || !current?.rules[state.kind].enabled || state.periodStart > localDate(state.timezone, now)) {
        return { queued: 0, skipped: parsed.personIds.length };
      }
      const currentMembers = new Set(current.memberIds);
      const cutoff = new Date(now.getTime() - nudgeCooldownMs).toISOString();
      const members = new Map(state.members.map(member => [member.id, member]));
      let queued = 0;
      let skipped = parsed.personIds.length - requested.length;
      for (const personId of requested) {
        const member = members.get(personId);
        if (!member || !member.active || !member.required || member.status === 'submitted' || !currentMembers.has(personId)) {
          skipped += 1;
          continue;
        }
        const event = reportEvent(state, 'nudge');
        const slot = Math.floor(now.getTime() / nudgeCooldownMs);
        const result = await this.enqueue({
          tenantId: state.tenantId,
          event,
          eventKey: () => `report:nudge:${state.kind}:${state.periodStart}:${personId}:${slot}`,
          kind: 'report_nudge',
          message: `报告负责人提醒：请补充提交${kindLabel(state.kind)}（${state.periodStart}）。`,
          recipients: [personId],
          sourceActorId: actor.personId,
          transport: feishuAvailable && current.rules.feishuEnabled && state.feishuReady,
          cooldownSince: cutoff,
        }, tx);
        if (result.inbox) queued += 1;
        else skipped += 1;
      }
      return { queued, skipped };
    });
  }

  async listDeliveries(actor: Actor, teamId: string): Promise<ReportDeliveryView[]> {
    await this.reportsService.getSettings(actor, teamId);
    const rows = await this.runtime.db.select({ delivery: notificationDeliveries, person: people })
      .from(notificationDeliveries)
      .innerJoin(people, and(
        eq(people.tenantId, notificationDeliveries.tenantId),
        eq(people.id, notificationDeliveries.targetPersonId),
      ))
      .where(and(
        eq(notificationDeliveries.tenantId, actor.tenantId),
        sql`${notificationDeliveries.source}->'data'->>'teamId' = ${teamId}`,
      ))
      .orderBy(desc(notificationDeliveries.updatedAt))
      .limit(50);
    return rows
      .map(({ delivery, person }) => {
        const event = reportEventFromSource(delivery.source);
        return event ? {
          id: delivery.id,
          person: { id: person.id, name: person.name },
          kind: event.type,
          message: delivery.content,
          status: delivery.status,
          error: delivery.error,
          createdAt: delivery.createdAt,
          updatedAt: delivery.updatedAt,
        } : null;
      })
      .filter(delivery => delivery !== null);
  }

  async testFeishu(actor: Actor, teamId: string, confirmed: boolean): Promise<FeishuSelfMessageResult> {
    if (confirmed !== true) throw new DomainError(400, 'REPORT_FEISHU_CONFIRMATION_REQUIRED', '请明确确认后再发送飞书测试消息。');
    const feishuSelfTester = this.requireFeishuSelfTester();
    return withModuleInvocation(
      this.runtime,
      actor,
      'reports',
      'reports.test-feishu',
      async () => {
        const result = await feishuSelfTester.sendSelfMessage(actor, { requestId: randomUUID(), confirmed: true }, {
          owner: 'reports',
          qualify: tx => this.reportsService.requireFeishuTestAdministrator(actor, teamId, tx),
        });
        if (result.status === 'accepted') await this.reportsService.recordFeishuTest(actor, teamId);
        return result;
      },
      { participants: ['feishu'] },
    );
  }

  isSupportedReportNotificationEvent(event: unknown): event is ReportNotificationEvent {
    return isSupportedReportNotificationEvent(event);
  }

  async authorizeReportDelivery(
    delivery: {
      tenantId: string;
      targetPersonId: string | null;
      reportEvent: ReportNotificationEvent;
    },
    tx?: ModuleTransaction,
  ): Promise<ReportDeliveryAuthorization> {
    const db = tx ?? this.runtime.db;
    if (!this.isSupportedReportNotificationEvent(delivery.reportEvent)) return denied('报告通知来源协议不受当前服务支持。');
    if (!await isModuleEnabled(this.runtime, delivery.tenantId, 'reports', db)) return denied('报告模块已停用，系统不会发送历史提醒。');
    if (!delivery.targetPersonId) return denied('报告通知只能发送到明确的个人。');
    const event = delivery.reportEvent;
    if (event.type === 'submitted' || event.type === 'test') return denied('该报告通知仅保留在站内，不应发送到飞书。');
    const now = new Date();
    const state = await this.reportsService.resolveTeamPeriod(delivery.tenantId, event.teamId, event.kind, event.date, now, db);
    const current = state.currentPolicy;
    if (!state.policy || !current || state.policyVersion !== event.policyVersion) {
      return denied('报告策略已变更，已取消过时的外部提醒。');
    }
    const rule = current.rules[event.kind];
    if (!rule.enabled || !current.rules.feishuEnabled || !state.feishuReady) {
      return denied('当前报告策略未启用已验证的飞书个人提醒。');
    }
    if (event.type === 'reminder' || event.type === 'nudge') {
      if (event.type === 'reminder' && (!isCurrentPeriod(state, now) || !beforeDeadline(state, now))) {
        return denied('自动提醒窗口已结束，系统不会补发过期提醒。');
      }
      if (state.periodStart > localDate(state.timezone, now)) return denied('不能催交尚未开始的周期。');
      const member = state.members.find(candidate => candidate.id === delivery.targetPersonId);
      if (!member || !member.active || !current.memberIds.includes(delivery.targetPersonId) || !member.required || member.status === 'submitted') {
        return denied('目标人员已提交、停用或不再是当前需填报告成员。');
      }
      return { allowed: true };
    }
    if (event.type === 'digest') {
      if (!current.rules.managerDigest || !isCurrentPeriod(state, now) || !atOrAfter(state.dueAt, now)) {
        return denied('报告周期尚未到期、已过期或当前策略已关闭管理摘要。');
      }
      if (!current.managerIds.includes(delivery.targetPersonId)) return denied('目标人员已不再拥有当前团队报告管理权限。');
      return (await this.isActive(delivery.tenantId, delivery.targetPersonId, db)) ? { allowed: true } : denied('目标人员已停用。');
    }
    return denied('未知报告通知类型。');
  }

  async canReadReportNotification(actor: Actor, event: ReportNotificationEvent, tx?: ModuleTransaction): Promise<boolean> {
    const db = tx ?? this.runtime.db;
    if (!this.isSupportedReportNotificationEvent(event)) return false;
    const now = new Date();
    const state = await this.reportsService.resolveTeamPeriod(actor.tenantId, event.teamId, event.kind, event.date, now, db);
    const current = state.currentPolicy;
    if (!current || !state.policy || !await this.isActive(actor.tenantId, actor.personId, db)) return false;
    const currentRule = current.rules[event.kind];
    if (!currentRule.enabled) return false;
    if (event.type === 'submitted') {
      return current.rules.notifyOnSubmit
        && current.managerIds.includes(actor.personId)
        && state.members.some(member => member.status === 'submitted' && member.reportId === event.reportId && member.revision === event.revision);
    }
    if (event.type === 'digest') return current.rules.managerDigest && current.managerIds.includes(actor.personId);
    if (event.type === 'reminder' || event.type === 'nudge') {
      const member = state.members.find(candidate => candidate.id === actor.personId);
      return Boolean(member?.active && member.required && current.memberIds.includes(actor.personId) && member.status !== 'submitted');
    }
    return false;
  }

  private async withOptionalFeishu<T>(
    authority: ModuleAuthority,
    action: string,
    callback: (tx: ModuleTransaction, feishuAvailable: boolean) => Promise<T>,
  ): Promise<T> {
    const run = (feishuAvailable: boolean, onCallbackStarted?: () => void) => moduleTransaction(
      this.runtime,
      authority,
      'reports',
      action,
      async tx => {
        onCallbackStarted?.();
        return callback(tx, feishuAvailable);
      },
      { participants: ['notifications', ...(feishuAvailable ? ['feishu'] : [])] },
    );
    if (!await isModuleEnabled(this.runtime, authority.tenantId, 'feishu')) return run(false);
    let callbackStarted = false;
    try {
      return await run(true, () => { callbackStarted = true; });
    } catch (error) {
      if (callbackStarted
        || !(error instanceof DomainError)
        || !['MODULE_NOT_ENABLED', 'MODULE_NOT_PROVISIONED'].includes(error.code)) throw error;
      return run(false);
    }
  }

  private async reportsEnabledAt(
    tenantId: string,
    db: Runtime['db'] | ModuleTransaction,
  ): Promise<Date | null> {
    const [operation] = await db.select({ completedAt: tenantModuleOperations.completedAt })
      .from(tenantModuleOperations)
      .where(and(
        eq(tenantModuleOperations.tenantId, tenantId),
        eq(tenantModuleOperations.kind, 'enable'),
        eq(tenantModuleOperations.moduleId, 'reports'),
        eq(tenantModuleOperations.status, 'succeeded'),
      ))
      .orderBy(desc(tenantModuleOperations.completedAt), desc(tenantModuleOperations.id))
      .limit(1);
    return parseInstant(operation?.completedAt ?? null);
  }

  private requireFeishuSelfTester(): FeishuCapabilityService {
    if (!this.feishuSelfTester) {
      throw new DomainError(503, 'FEISHU_NOT_AVAILABLE', '当前部署未启用飞书集成，不能发送报告飞书测试消息。');
    }
    return this.feishuSelfTester;
  }

  private async schedulePeriod(
    state: ReportTeamPeriodState,
    now: Date,
    enabledAt: Date | null,
    feishuAvailable: boolean,
    tx: ModuleTransaction,
  ): Promise<void> {
    if (!isActiveRequiredPeriod(state, now) || !state.currentPolicy?.rules[state.kind].enabled) return;
    const policy = state.currentPolicy;
    const reminderAt = parseInstant(state.reminderAt);
    if (reminderAt && (!enabledAt || reminderAt >= enabledAt) && now >= reminderAt && beforeDeadline(state, now)) {
      for (const member of state.members) {
        if (!member.active || !member.required || member.status === 'submitted' || !policy.memberIds.includes(member.id)) continue;
        const event = reportEvent(state, 'reminder');
        await this.enqueue({
          tenantId: state.tenantId,
          event,
          eventKey: personId => `report:reminder:${state.kind}:${state.periodStart}:${personId}`,
          kind: 'report_reminder',
          message: `请在截止前提交${kindLabel(state.kind)}。`,
          recipients: [member.id],
          sourceActorId: null,
          transport: feishuAvailable && policy.rules.feishuEnabled && state.feishuReady,
        }, tx);
      }
    }
    const dueAt = parseInstant(state.dueAt);
    if (policy.rules.managerDigest && dueAt && (!enabledAt || dueAt >= enabledAt) && now >= dueAt && isCurrentPeriod(state, now)) {
      const outstanding = state.members.filter(member => member.active && member.required && member.status !== 'submitted').length;
      const event = reportEvent(state, 'digest');
      await this.enqueue({
        tenantId: state.tenantId,
        event,
        eventKey: () => `report:digest:${state.teamId}:${state.kind}:${state.periodStart}`,
        kind: 'report_digest',
        message: `${kindLabel(state.kind)}已到截止时间，当前仍有 ${outstanding} 人未提交。`,
        recipients: policy.managerIds,
        sourceActorId: null,
        transport: feishuAvailable && policy.rules.feishuEnabled && state.feishuReady,
      }, tx);
    }
  }

  private async enqueue(input: QueuedEvent, tx: ModuleTransaction): Promise<QueueResult> {
    const recipientIds = [...new Set(input.recipients)];
    if (recipientIds.length === 0) return { inbox: false, delivery: false };
    const activeRecipients = await tx.select({ id: people.id }).from(people).where(and(
      eq(people.tenantId, input.tenantId),
      eq(people.active, true),
      inArray(people.id, recipientIds),
    ));
    let inbox = false;
    let delivery = false;
    const source = reportNotificationSource(input.event);
    for (const recipient of activeRecipients) {
      const eventKey = input.eventKey(recipient.id);
      if (input.cooldownSince) {
        const prefix = `report:nudge:${input.event.kind}:${input.event.date}:`;
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${input.tenantId}:${recipient.id}:${prefix}`}, 0))`);
        const [recent] = await tx.select({ id: notifications.id }).from(notifications).where(and(
          eq(notifications.tenantId, input.tenantId),
          eq(notifications.personId, recipient.id),
          like(notifications.eventKey, `${prefix}%`),
          gte(notifications.createdAt, input.cooldownSince),
        )).limit(1);
        if (recent) continue;
      }
      const [createdInbox] = await tx.insert(notifications).values({
        id: randomUUID(),
        tenantId: input.tenantId,
        personId: recipient.id,
        source,
        eventKey,
        kind: input.kind,
        message: input.message,
      }).onConflictDoNothing().returning({ id: notifications.id });
      const notification = createdInbox ?? (await tx.select({ id: notifications.id }).from(notifications).where(and(
        eq(notifications.tenantId, input.tenantId),
        eq(notifications.personId, recipient.id),
        eq(notifications.eventKey, eventKey),
      )))[0];
      if (!notification) continue;
      if (createdInbox) inbox = true;
      if (!input.transport) continue;
      const [createdDelivery] = await tx.insert(notificationDeliveries).values({
        id: randomUUID(),
        tenantId: input.tenantId,
        notificationId: notification.id,
        source,
        eventKey,
        initiatedBy: input.sourceActorId,
        targetType: 'person',
        targetKey: recipient.id,
        targetPersonId: recipient.id,
        content: input.message,
        contentHash: createHash('sha256').update(input.message).digest('hex'),
        sendUuid: randomUUID(),
        status: 'queued',
      }).onConflictDoNothing().returning({ id: notificationDeliveries.id });
      if (!createdDelivery) continue;
      const job = await enqueueModuleJob(this.runtime, tx, {
        key: 'notification',
        authority: { tenantId: input.tenantId, system: 'notifications.dispatch' },
        source: { owner: 'reports', key: `${eventKey}:${createdDelivery.id}` },
        payload: { deliveryId: createdDelivery.id },
        dedupeKey: `notification:${createdDelivery.id}`,
        participants: ['notifications', 'feishu', 'reports'],
      });
      await tx.update(notificationDeliveries).set({ jobId: job.id }).where(and(
        eq(notificationDeliveries.tenantId, input.tenantId),
        eq(notificationDeliveries.id, createdDelivery.id),
      ));
      delivery = true;
    }
    return { inbox, delivery };
  }

  private async isActive(
    tenantId: string,
    personId: string,
    db: Runtime['db'] | ModuleTransaction = this.runtime.db,
  ): Promise<boolean> {
    const [person] = await db.select({ id: people.id }).from(people).where(and(
      eq(people.tenantId, tenantId),
      eq(people.id, personId),
      eq(people.active, true),
    ));
    return Boolean(person);
  }
}


function reportEvent(
  state: ReportTeamPeriodState,
  type: ReportNotificationEvent['type'],
  reportId: string | null = null,
  revision: number | null = null,
): ReportNotificationEnvelope {
  if (state.policyVersion === null) throw new DomainError(409, 'REPORT_POLICY_UNAVAILABLE', '当前报告周期没有可用策略。');
  return {
    protocolVersion: reportNotificationProtocolVersion,
    type,
    teamId: state.teamId,
    kind: state.kind,
    date: state.periodStart,
    policyVersion: state.policyVersion,
    reportId,
    revision,
  };
}
function reportNotificationSource(event: ReportNotificationEnvelope): NotificationSource {
  return {
    resource: event.reportId
      ? { owner: 'reports', type: 'report', contractVersion: 1, id: event.reportId }
      : { owner: 'reports', type: 'team', contractVersion: 1, id: event.teamId },
    version: event.revision ?? event.policyVersion,
    data: event,
  };
}

function reportEventFromSource(source: unknown): ReportNotificationEnvelope | null {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const candidate = source as Partial<NotificationSource>;
  const event = candidate.data;
  if (!isSupportedReportNotificationEvent(event) || candidate.version !== (event.revision ?? event.policyVersion)) return null;
  const resource = candidate.resource;
  if (!resource || resource.owner !== 'reports' || resource.contractVersion !== 1) return null;
  if (event.reportId) {
    return resource.type === 'report' && resource.id === event.reportId ? event : null;
  }
  return resource.type === 'team' && resource.id === event.teamId ? event : null;
}


function isSupportedReportNotificationEvent(value: unknown): value is ReportNotificationEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const event = value as Record<string, unknown>;
  if (event.protocolVersion !== reportNotificationProtocolVersion
    || !['reminder', 'submitted', 'digest', 'nudge', 'test'].includes(String(event.type))
    || !isId(event.teamId)
    || !['daily', 'weekly', 'monthly'].includes(String(event.kind))
    || typeof event.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(event.date)
    || typeof event.policyVersion !== 'number' || !Number.isInteger(event.policyVersion) || event.policyVersion <= 0
    || !(event.reportId === null || isId(event.reportId))
    || !(event.revision === null || typeof event.revision === 'number' && Number.isInteger(event.revision) && event.revision > 0)) {
    return false;
  }
  return event.type === 'submitted'
    ? isId(event.reportId) && typeof event.revision === 'number'
    : event.reportId === null && event.revision === null;
}

function isSystemAuthority(authority: ModuleAuthority, system: string): authority is { tenantId: string; system: string } {
  return 'system' in authority && authority.system === system;
}

function isActiveRequiredPeriod(state: ReportTeamPeriodState, now: Date): boolean {
  return Boolean(state.policy
    && state.policy.rules[state.kind].enabled
    && state.deadlineAt
    && isCurrentPeriod(state, now));
}

function beforeDeadline(state: ReportTeamPeriodState, now: Date): boolean {
  const deadline = parseInstant(state.deadlineAt);
  return Boolean(deadline && now < deadline);
}

function atOrAfter(value: string | null, now: Date): boolean {
  const instant = parseInstant(value);
  return Boolean(instant && now >= instant);
}

function isCurrentPeriod(state: ReportTeamPeriodState, now: Date): boolean {
  const date = localDate(state.timezone, now);
  return date >= state.periodStart && date < state.periodEnd;
}

function parseInstant(value: string | null): Date | null {
  if (!value) return null;
  const instant = new Date(value);
  return Number.isNaN(instant.getTime()) ? null : instant;
}


function localDate(timezone: string, now: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (kind: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === kind)?.value;
  const year = part('year');
  const month = part('month');
  const day = part('day');
  if (!year || !month || !day) throw new DomainError(409, 'TENANT_TIMEZONE_INVALID', '租户业务时区无效，不能计算报告周期。');
  return `${year}-${month}-${day}`;
}

function reportPath(event: ReportNotificationEvent): string {
  const query = new URLSearchParams({
    date: event.date,
    kind: event.kind,
    team: event.teamId,
    view: event.type === 'reminder' || event.type === 'nudge' ? 'mine' : 'team',
  });
  return `/reports?${query.toString()}`;
}

function kindLabel(kind: ReportKind): string {
  if (kind === 'daily') return '日报';
  if (kind === 'weekly') return '周报';
  return '月报';
}


function denied(error: string): ReportDeliveryAuthorization {
  return { allowed: false, error };
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
}
