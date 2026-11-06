import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, like } from 'drizzle-orm';
import {
  auditEvents,
  closeRuntime,
  createRuntime,
  createModuleManifest,
  externalIdentities,
  externalOperations,
  notificationDeliveries,
  notifications,
  people,
  reportFeishuChecks,
  reportRevisions,
  reports,
  reportTeamPolicies,
  roleGrants,
  teams,
  tenantModuleBindings,
  tenants,
  type Runtime,
} from '@yfp/database';
import { builtinModuleCatalog, modulePresetIds, type Actor, type ReportPolicyRules } from '@yfp/contracts';
import { NotificationService } from '../src/notifications.js';
import { createReportNotificationSourceOwner, ReportNotificationService } from '../src/report-notifications.js';
import { ReportService } from '../src/reports.js';
import { FeishuCapabilityService } from '../src/feishu-capabilities.js';
import { projectExternalOperation } from '../src/external-operations.js';
import { clearTestModuleState, provisionTestModules } from './module-fixtures.js';
import { enqueueJobForTest, runModuleJobForTest } from './module-job-fixtures.js';
import { organizationAdminGrant } from '../../../test/authorization-fixtures.js';
import { FeishuProtocolServer } from './feishu-protocol-server.js';
import { TenantModuleService } from '../src/tenant-modules.js';

let runtime: Runtime;
const fixtureTenants = new Set<string>();
const selfMessageEnvironmentNames = ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TENANT_KEY'] as const;
type SelfMessageEnvironmentName = typeof selfMessageEnvironmentNames[number];
const protocolServers = new Set<FeishuProtocolServer>();
let originalSelfMessageEnvironment: Partial<Record<SelfMessageEnvironmentName, string | undefined>> = {};

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Report notification tests require the isolated /yfp_test database');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
});

beforeEach(() => {
  originalSelfMessageEnvironment = Object.fromEntries(selfMessageEnvironmentNames.map(name => [name, process.env[name]]));
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of protocolServers) await server.close();
  protocolServers.clear();
  for (const name of selfMessageEnvironmentNames) {
    const value = originalSelfMessageEnvironment[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  for (const tenantId of fixtureTenants) await cleanup(tenantId);
  fixtureTenants.clear();
});

afterAll(async () => {
  if (runtime) await closeRuntime(runtime);
});

function localDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function rules(): ReportPolicyRules {
  return {
    workdays: [1, 2, 3, 4, 5, 6, 7],
    skipDates: [],
    extraDates: [],
    daily: { enabled: true, deadlineTime: '23:59', reminderMinutes: 1440 },
    weekly: { enabled: false, deadlineTime: '23:59', reminderMinutes: null, weekday: 5 },
    monthly: { enabled: false, deadlineTime: '23:59', reminderMinutes: null, day: 'last_day' },
    exemptions: [],
    notifyOnSubmit: true,
    managerDigest: false,
    feishuEnabled: true,
  };
}

type ReportNotificationFixture = {
  administrator: Actor;
  inbox: NotificationService;
  manager: Actor;
  member: Actor;
  now: Date;
  reportNotifications: ReportNotificationService;
  reportsService: ReportService;
  teamA: string;
  teamB: string;
  tenantId: string;
};

async function fixture(deadlineTime = '23:59', managerDigest = false): Promise<ReportNotificationFixture> {
  const now = new Date();
  now.setUTCHours(12, 0, 0, 0);
  const tenantId = randomUUID();
  const teamA = randomUUID();
  const teamB = randomUUID();
  const administrator: Actor = { tenantId, personId: randomUUID() };
  const manager: Actor = { tenantId, personId: randomUUID() };
  const member: Actor = { tenantId, personId: randomUUID() };
  fixtureTenants.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '报告通知测试', feishuTenantKey: tenantId, timezone: 'UTC' });
  await provisionTestModules(runtime, tenantId, 'reports');
  await runtime.db.insert(people).values([
    { id: administrator.personId, tenantId, name: '组织管理员' },
    { id: manager.personId, tenantId, name: '报告负责人' },
    { id: member.personId, tenantId, name: '待填员工' },
  ]);
  await runtime.db.insert(roleGrants).values(organizationAdminGrant(tenantId, administrator.personId));
  await runtime.db.insert(teams).values([
    { id: teamA, tenantId, name: '报告团队 A' },
    { id: teamB, tenantId, name: '报告团队 B' },
  ]);

  const reportsService = new ReportService(runtime);
  await reportsService.recordFeishuTest(administrator, teamA);
  await reportsService.recordFeishuTest(administrator, teamB);
  const settings = {
    version: 0,
    effectiveFrom: localDate(now),
    memberIds: [member.personId],
    managerIds: [manager.personId],
    rules: { ...rules(), managerDigest, daily: { ...rules().daily, deadlineTime } },
  };
  await reportsService.saveSettings(administrator, teamA, settings);
  await reportsService.saveSettings(administrator, teamB, settings);

  const reportNotifications = new ReportNotificationService(runtime, reportsService, new FeishuCapabilityService(runtime));
  const inbox = new NotificationService(runtime);
  inbox.registerSourceOwner(createReportNotificationSourceOwner(reportNotifications));
  inbox.sealSourceOwners();
  return { administrator, inbox, manager, member, now, reportNotifications, reportsService, teamA, teamB, tenantId };
}

async function selfMessageFixture(f: ReportNotificationFixture): Promise<{
  service: FeishuCapabilityService;
  protocol: FeishuProtocolServer;
  openId: string;
}> {
  const appId = `cli_self_message_${f.tenantId}`;
  const openId = `ou_${f.administrator.personId.replaceAll('-', '')}`;
  process.env.FEISHU_APP_ID = appId;
  process.env.FEISHU_APP_SECRET = 'self-message-test-secret';
  process.env.FEISHU_TENANT_KEY = f.tenantId;
  await runtime.db.insert(externalIdentities).values({
    id: randomUUID(),
    tenantId: f.tenantId,
    personId: f.administrator.personId,
    providerTenantKey: f.tenantId,
    appId,
    openId,
  });
  const protocol = await FeishuProtocolServer.start();
  protocolServers.add(protocol);
  return { service: new FeishuCapabilityService(runtime, protocol.fetcher), protocol, openId };
}



async function runReminderJob(fixture: ReportNotificationFixture, teamId: string): Promise<void> {
  const scheduledFor = fixture.now.toISOString();
  await enqueueJobForTest(runtime, { tenantId: fixture.tenantId, system: 'report-reminder' }, {
    key: 'report-reminder',
    authority: { tenantId: fixture.tenantId, system: 'report-reminder' },
    source: { owner: 'reports', key: `report-reminder:${teamId}:${scheduledFor}` },
    payload: { teamId, scheduledFor },
    dedupeKey: `report-reminder:${fixture.tenantId}:${teamId}:${scheduledFor}`,
    participants: ['notifications', 'feishu'],
    purpose: 'schedule',
  });
  await runModuleJobForTest(
    runtime,
    'report-reminder',
    { teamId, scheduledFor },
    () => fixture.reportNotifications.tickTeam(),
  );
}

async function cleanup(tenantId: string): Promise<void> {
  await runtime.db.transaction(async tx => {
    await clearTestModuleState(tx, tenantId);
    await tx.delete(notificationDeliveries).where(eq(notificationDeliveries.tenantId, tenantId));
    await tx.delete(notifications).where(eq(notifications.tenantId, tenantId));
    await tx.delete(reportFeishuChecks).where(eq(reportFeishuChecks.tenantId, tenantId));
    await tx.delete(reportRevisions).where(eq(reportRevisions.tenantId, tenantId));
    await tx.delete(reports).where(eq(reports.tenantId, tenantId));
    await tx.delete(reportTeamPolicies).where(eq(reportTeamPolicies.tenantId, tenantId));
    await tx.delete(externalIdentities).where(eq(externalIdentities.tenantId, tenantId));
    await tx.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
    await tx.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
    await tx.delete(people).where(eq(people.tenantId, tenantId));
    await tx.delete(teams).where(eq(teams.tenantId, tenantId));
    await tx.delete(tenants).where(eq(tenants.id, tenantId));
  });
}

describe('ReportNotificationService', () => {
  it('without Work deduplicates concurrent cross-team reminders into one inbox and one personal transport delivery', async () => {
    const f = await fixture();
    await Promise.all([f.teamA, f.teamB].map(teamId => runReminderJob(f, teamId)));

    const inboxRows = await runtime.db.select().from(notifications).where(and(
      eq(notifications.tenantId, f.tenantId),
      eq(notifications.personId, f.member.personId),
      like(notifications.eventKey, 'report:reminder:%'),
    ));
    const deliveryRows = await runtime.db.select().from(notificationDeliveries).where(and(
      eq(notificationDeliveries.tenantId, f.tenantId),
      eq(notificationDeliveries.targetPersonId, f.member.personId),
      like(notificationDeliveries.eventKey, 'report:reminder:%'),
    ));

    expect(inboxRows).toHaveLength(1);
    expect(deliveryRows).toHaveLength(1);
    expect(inboxRows[0]).toMatchObject({
      source: { resource: { owner: 'reports' }, data: { protocolVersion: 1 } },
      kind: 'report_reminder',
    });
    expect(deliveryRows[0]).toMatchObject({
      source: { resource: { owner: 'reports' }, data: { protocolVersion: 1 } },
      targetType: 'person',
      initiatedBy: null,
      action: null,
      sourceAttachmentId: null,
      jobId: expect.any(String),
    });
    expect(deliveryRows[0]!.content).not.toContain('进展');
  });
  it('keeps a legitimate inbox nudge when optional Feishu admission is unavailable', async () => {
    const f = await fixture();
    await runtime.db.update(tenantModuleBindings).set({ state: 'disabled', epoch: 2, rowVersion: 2 }).where(and(
      eq(tenantModuleBindings.tenantId, f.tenantId),
      eq(tenantModuleBindings.moduleId, 'feishu'),
    ));

    await expect(f.reportNotifications.nudge(f.manager, f.teamA, {
      kind: 'daily', date: localDate(f.now), personIds: [f.member.personId],
    })).resolves.toEqual({ queued: 1, skipped: 0 });
    await expect(runtime.db.select({ id: notifications.id }).from(notifications).where(and(
      eq(notifications.tenantId, f.tenantId),
      eq(notifications.personId, f.member.personId),
      like(notifications.eventKey, 'report:nudge:%'),
    ))).resolves.toHaveLength(1);
    await expect(runtime.db.select({ id: notificationDeliveries.id }).from(notificationDeliveries).where(and(
      eq(notificationDeliveries.tenantId, f.tenantId),
      eq(notificationDeliveries.targetPersonId, f.member.personId),
      like(notificationDeliveries.eventKey, 'report:nudge:%'),
    ))).resolves.toHaveLength(0);
  });


  it('enforces a manager-only nudge cooldown and removes prequeued reminders after submission', async () => {
    const f = await fixture();
    await runReminderJob(f, f.teamA);
    await expect(f.reportNotifications.nudge(f.member, f.teamA, {
      kind: 'daily', date: localDate(f.now), personIds: [f.member.personId],
    })).rejects.toMatchObject({ status: 403 });
    const firstNudge = await f.reportNotifications.nudge(f.manager, f.teamA, {
      kind: 'daily', date: localDate(f.now), personIds: [f.member.personId],
    });
    const repeatedNudge = await f.reportNotifications.nudge(f.manager, f.teamA, {
      kind: 'daily', date: localDate(f.now), personIds: [f.member.personId],
    });
    expect(firstNudge).toEqual({ queued: 1, skipped: 0 });
    expect(repeatedNudge).toEqual({ queued: 0, skipped: 1 });
    await expect(runtime.db.select({ initiatedBy: notificationDeliveries.initiatedBy }).from(notificationDeliveries).where(and(
      eq(notificationDeliveries.tenantId, f.tenantId),
      like(notificationDeliveries.eventKey, 'report:nudge:%'),
    ))).resolves.toEqual([{ initiatedBy: f.manager.personId }]);


    let draft = await f.reportsService.prepareDraft(f.member, { kind: 'daily', date: localDate(f.now) });
    draft = await f.reportsService.updateDraft(f.member, draft.id, {
      version: draft.rowVersion,
      sections: { progress: '已完成工作', outcomes: '', blockers: '', next: '', changes: '' },
      projectIds: [],
      references: [],
    });
    const confirmed = await f.reportsService.confirmRevision(f.member, draft.id, {
      version: draft.rowVersion,
      contentHash: draft.draft!.contentHash,
      confirmed: true,
    });

    const [queued] = await runtime.db.select({
      source: notificationDeliveries.source,
      targetPersonId: notificationDeliveries.targetPersonId,
    }).from(notificationDeliveries).where(and(
      eq(notificationDeliveries.tenantId, f.tenantId),
      eq(notificationDeliveries.targetPersonId, f.member.personId),
      like(notificationDeliveries.eventKey, 'report:reminder:%'),
    ));
    const event = queued?.source && typeof queued.source === 'object' && 'data' in queued.source
      ? queued.source.data
      : null;
    if (!event) throw new Error('Expected a prequeued report reminder delivery');
    await expect(f.reportNotifications.authorizeReportDelivery({
      tenantId: f.tenantId,
      targetPersonId: queued.targetPersonId,
      reportEvent: event as never,
    })).resolves.toMatchObject({ allowed: false });
    await runModuleJobForTest(
      runtime,
      'report-submitted',
      { reportId: confirmed.id, revision: confirmed.currentRevision },
      () => f.reportNotifications.processSubmitted(),
    );
    const submitted = await runtime.db.select().from(notifications).where(and(
      eq(notifications.tenantId, f.tenantId),
      eq(notifications.personId, f.manager.personId),
      like(notifications.eventKey, 'report:submitted:%'),
    ));
    expect(submitted).toHaveLength(2);
    expect(submitted.every(notification => notification.source.resource.owner === 'reports' && notification.source.resource.type === 'report')).toBe(true);
    await expect(f.inbox.listNotifications(f.member)).resolves.toEqual([]);
  });

  it('allows deliberate overdue nudges but applies a rolling cooldown across teams and hour boundaries', async () => {
    const f = await fixture('00:00');
    const input = { kind: 'daily' as const, date: localDate(f.now), personIds: [f.member.personId] };
    const simultaneous = await Promise.all([
      f.reportNotifications.nudge(f.manager, f.teamA, input),
      f.reportNotifications.nudge(f.manager, f.teamB, input),
    ]);
    expect(simultaneous.reduce((count, result) => count + result.queued, 0)).toBe(1);
    expect(simultaneous.reduce((count, result) => count + result.skipped, 0)).toBe(1);
    const priorHour = Math.floor(Date.now() / 3600000) - 1;
    await runtime.db.update(notifications).set({
      eventKey: `report:nudge:daily:${input.date}:${f.member.personId}:${priorHour}`,
      createdAt: new Date(Date.now() - 20 * 60000).toISOString(),
    }).where(and(eq(notifications.tenantId, f.tenantId), like(notifications.eventKey, 'report:nudge:%')));
    expect(await f.reportNotifications.nudge(f.manager, f.teamB, input)).toEqual({ queued: 0, skipped: 1 });
  });

  it('requires an injected Feishu capability for a report self-test', async () => {
    const f = await fixture();
    const reports = new ReportNotificationService(runtime, f.reportsService);

    await expect(reports.testFeishu(f.administrator, f.teamA, true))
      .rejects.toMatchObject({ code: 'FEISHU_NOT_AVAILABLE', status: 503 });
  });


  it('only an accepted explicit Feishu test enables the channel, not an unknown transport outcome', async () => {
    const f = await fixture();
    await runtime.db.delete(reportFeishuChecks).where(and(eq(reportFeishuChecks.tenantId, f.tenantId), eq(reportFeishuChecks.teamId, f.teamA)));
    const transport = vi.spyOn(FeishuCapabilityService.prototype, 'sendSelfMessage');
    transport.mockResolvedValue({ status: 'unknown', checkedAt: new Date().toISOString(), message: '请求结果无法确认', messageId: null, code: null });
    await f.reportNotifications.testFeishu(f.administrator, f.teamA, true);
    expect((await f.reportsService.getSettings(f.administrator, f.teamA)).feishuReady).toBe(false);
    transport.mockResolvedValue({ status: 'accepted', checkedAt: new Date().toISOString(), message: '飞书已接受', messageId: 'test-message', code: 0 });
    await f.reportNotifications.testFeishu(f.administrator, f.teamA, true);
    expect((await f.reportsService.getSettings(f.administrator, f.teamA)).feishuReady).toBe(true);
    await expect(f.reportNotifications.testFeishu(f.member, f.teamA, true)).rejects.toMatchObject({ status: 403 });
  });
  it('dispatches one self-message POST for concurrent copies of the same request', async () => {
    const f = await fixture();
    const { service, protocol, openId } = await selfMessageFixture(f);
    const requestId = randomUUID();
    const hold = protocol.hold('POST', '/open-apis/im/v1/messages');

    const first = service.sendSelfMessage(f.administrator, { requestId, confirmed: true });
    await hold.waitForRequest();
    const duplicate = await service.sendSelfMessage(f.administrator, { requestId, confirmed: true });
    expect(duplicate.status).toBe('unknown');
    hold.release({ body: { code: 0, data: { message_id: 'msg-concurrent' } } });

    await expect(first).resolves.toMatchObject({ status: 'accepted', messageId: 'msg-concurrent' });
    await expect(service.sendSelfMessage(f.administrator, { requestId, confirmed: true }))
      .resolves.toMatchObject({ status: 'accepted', messageId: 'msg-concurrent' });
    expect(protocol.requests.filter(request => request.method === 'POST' && request.path === '/open-apis/im/v1/messages')).toHaveLength(1);
    const [operation] = await runtime.db.select().from(externalOperations).where(and(
      eq(externalOperations.tenantId, f.tenantId),
      eq(externalOperations.sourceKind, 'feishu_self_message'),
      eq(externalOperations.sourceId, requestId),
    ));
    expect(operation).toMatchObject({
      status: 'accepted',
      externalId: 'msg-concurrent',
      sourceOwner: 'feishu',
      request: { receiveIdType: 'open_id', receiveId: openId, msgType: 'text', uuid: requestId },
    });
  });

  it('retains an accepted self-message outcome after the actor and Feishu module close', async () => {
    const f = await fixture();
    const { service, protocol } = await selfMessageFixture(f);
    const requestId = randomUUID();
    const hold = protocol.hold('POST', '/open-apis/im/v1/messages');
    const sending = service.sendSelfMessage(f.administrator, { requestId, confirmed: true });
    await hold.waitForRequest();

    try {
      await runtime.db.update(people).set({ active: false }).where(and(
        eq(people.tenantId, f.tenantId),
        eq(people.id, f.administrator.personId),
      ));
      await runtime.db.update(tenantModuleBindings).set({ state: 'draining', epoch: 2, rowVersion: 2 }).where(and(
        eq(tenantModuleBindings.tenantId, f.tenantId),
        eq(tenantModuleBindings.moduleId, 'feishu'),
      ));
    } finally {
      hold.release({ body: { code: 0, data: { message_id: 'msg-after-close' } } });
    }

    await expect(sending).resolves.toMatchObject({ status: 'accepted', messageId: 'msg-after-close' });
    const [operation] = await runtime.db.select().from(externalOperations).where(and(
      eq(externalOperations.tenantId, f.tenantId),
      eq(externalOperations.sourceKind, 'feishu_self_message'),
      eq(externalOperations.sourceId, requestId),
    ));
    expect(operation).toMatchObject({ status: 'accepted', externalId: 'msg-after-close' });
    const [audit] = await runtime.db.select({ details: auditEvents.details }).from(auditEvents).where(eq(auditEvents.id, requestId));
    expect(audit?.details).toMatchObject({ operationId: operation?.id, result: { status: 'accepted', messageId: 'msg-after-close' } });
  });

  it('retains an accepted self-message when its audit projection fails, then repairs without another POST', async () => {
    const f = await fixture();
    const { service, protocol } = await selfMessageFixture(f);
    const requestId = randomUUID();
    const hold = protocol.hold('POST', '/open-apis/im/v1/messages');
    const sending = service.sendSelfMessage(f.administrator, { requestId, confirmed: true });
    await hold.waitForRequest();
    const [audit] = await runtime.db.select({ details: auditEvents.details }).from(auditEvents).where(and(
      eq(auditEvents.tenantId, f.tenantId),
      eq(auditEvents.id, requestId),
    ));
    if (!audit) throw new Error('Expected the pending self-message audit');
    await runtime.db.update(auditEvents).set({
      details: { ...audit.details, operationId: randomUUID() },
    }).where(and(
      eq(auditEvents.tenantId, f.tenantId),
      eq(auditEvents.id, requestId),
    ));
    hold.release({ body: { code: 0, data: { message_id: 'msg-audit-projection-pending' } } });

    await expect(sending).resolves.toMatchObject({ status: 'accepted', messageId: 'msg-audit-projection-pending' });
    const [pending] = await runtime.db.select().from(externalOperations).where(and(
      eq(externalOperations.tenantId, f.tenantId),
      eq(externalOperations.sourceKind, 'feishu_self_message'),
      eq(externalOperations.sourceId, requestId),
    ));
    if (!pending) throw new Error('Expected the accepted self-message operation');
    expect(pending).toMatchObject({
      status: 'accepted',
      externalId: 'msg-audit-projection-pending',
      projectedAt: null,
      projectionError: 'OWNER_PROJECTION_FAILED',
    });
    const [unprojectedAudit] = await runtime.db.select({ details: auditEvents.details }).from(auditEvents).where(eq(auditEvents.id, requestId));
    expect(unprojectedAudit?.details).toMatchObject({
      operationId: expect.any(String),
      result: { status: 'unknown' },
    });

    await runtime.db.update(auditEvents).set({
      details: { ...unprojectedAudit!.details, operationId: pending.id },
    }).where(and(
      eq(auditEvents.tenantId, f.tenantId),
      eq(auditEvents.id, requestId),
    ));
    const repaired = await projectExternalOperation(
      runtime,
      f.tenantId,
      pending.id,
      service.settleExternalOperation,
    );

    expect(repaired).toMatchObject({
      status: 'accepted',
      externalId: 'msg-audit-projection-pending',
      projectedAt: expect.any(String),
      projectionError: null,
    });
    expect(protocol.requests.filter(request => request.method === 'POST' && request.path === '/open-apis/im/v1/messages')).toHaveLength(1);
    const [repairedAudit] = await runtime.db.select({ details: auditEvents.details }).from(auditEvents).where(eq(auditEvents.id, requestId));
    expect(repairedAudit?.details).toMatchObject({
      operationId: pending.id,
      result: { status: 'accepted', messageId: 'msg-audit-projection-pending' },
    });
  });

  it('retains an ambiguous provider response without replaying the self-message', async () => {
    const f = await fixture();
    const { service, protocol } = await selfMessageFixture(f);
    const requestId = randomUUID();
    protocol.plan('POST', '/open-apis/im/v1/messages', { status: 400, body: { code: 230049, msg: 'request in progress' } });

    await expect(service.sendSelfMessage(f.administrator, { requestId, confirmed: true }))
      .resolves.toMatchObject({ status: 'unknown', code: 230049 });
    await expect(service.sendSelfMessage(f.administrator, { requestId, confirmed: true }))
      .resolves.toMatchObject({ status: 'unknown', code: 230049 });
    expect(protocol.requests.filter(request => request.method === 'POST' && request.path === '/open-apis/im/v1/messages')).toHaveLength(1);
    const [operation] = await runtime.db.select().from(externalOperations).where(and(
      eq(externalOperations.tenantId, f.tenantId),
      eq(externalOperations.sourceKind, 'feishu_self_message'),
      eq(externalOperations.sourceId, requestId),
    ));
    expect(operation).toMatchObject({ status: 'unknown_external', responseCode: 230049 });
  });

  it('retains an accepted Reports self-test but never enables Reports after its source closes', async () => {
    const f = await fixture();
    await runtime.db.delete(reportFeishuChecks).where(and(
      eq(reportFeishuChecks.tenantId, f.tenantId),
      eq(reportFeishuChecks.teamId, f.teamA),
    ));
    const { service, protocol } = await selfMessageFixture(f);
    const reports = new ReportNotificationService(runtime, f.reportsService, service);
    const hold = protocol.hold('POST', '/open-apis/im/v1/messages');
    const testing = reports.testFeishu(f.administrator, f.teamA, true);
    await hold.waitForRequest();

    try {
      await runtime.db.update(tenantModuleBindings).set({ state: 'draining', epoch: 2, rowVersion: 2 }).where(and(
        eq(tenantModuleBindings.tenantId, f.tenantId),
        eq(tenantModuleBindings.moduleId, 'reports'),
      ));
    } finally {
      hold.release({ body: { code: 0, data: { message_id: 'report-test-after-close' } } });
    }

    await expect(testing).rejects.toMatchObject({ status: 409 });
    const [operation] = await runtime.db.select().from(externalOperations).where(and(
      eq(externalOperations.tenantId, f.tenantId),
      eq(externalOperations.sourceKind, 'feishu_self_message'),
      eq(externalOperations.externalId, 'report-test-after-close'),
    ));
    expect(operation).toMatchObject({ status: 'accepted', sourceOwner: 'reports', sourceKey: 'reports.test-feishu' });
    await expect(runtime.db.select({ teamId: reportFeishuChecks.teamId }).from(reportFeishuChecks).where(and(
      eq(reportFeishuChecks.tenantId, f.tenantId),
      eq(reportFeishuChecks.teamId, f.teamA),
    ))).resolves.toEqual([]);
  });

  it('does not catch up missed reminders or digests after public resume while another tenant still schedules', async () => {
    const reminder = await fixture(), digest = await fixture('00:00', true), unaffected = await fixture('00:00', true);
    const manifest = createModuleManifest(modulePresetIds('reports').map(id => builtinModuleCatalog[id]), 'reports');
    const control = new TenantModuleService(runtime, manifest);
    for (const f of [reminder, digest]) {
      for (const kind of ['disable', 'enable'] as const) {
        await control.command(f.administrator, {
          kind, moduleId: 'reports', requestId: randomUUID(), expectedVersion: (await control.overview(f.administrator)).version,
          expectedManifestHash: manifest.hash,
        });
      }
      await runReminderJob(f, f.teamA);
      expect(await runtime.db.select({ kind: notifications.kind }).from(notifications).where(eq(notifications.tenantId, f.tenantId))).toEqual([]);
    }
    await runReminderJob(unaffected, unaffected.teamA);
    expect(await runtime.db.select({ kind: notifications.kind, personId: notifications.personId }).from(notifications)
      .where(eq(notifications.tenantId, unaffected.tenantId))).toEqual([{ kind: 'report_digest', personId: unaffected.manager.personId }]);
  });
});
