import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  automationDigestItems, automations, closeRuntime, createRuntime, externalIdentities, scheduledJobSettings, feishuDailyDigests, issues, memberships, moduleJobs, people, projects, roleGrants, teams, tenants,
  type Runtime,
} from '@yfp/database';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import { DailyDigestService } from '../src/daily-digest.js';
import { NotificationService } from '../src/notifications.js';
import { projectGrant } from '../../../test/authorization-fixtures.js';
import { FeishuProtocolServer } from './feishu-protocol-server.js';
import { runModuleJobForTest } from './module-job-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

const appId = 'cli_daily_digest_p3';
const environmentNames = ['APP_ORIGIN', 'FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TENANT_KEY'] as const;
const originalEnvironment: Partial<Record<(typeof environmentNames)[number], string>> = {};
// 09:30 in Asia/Shanghai on 2026-11-06.
const morning = new Date('2026-11-06T01:30:00Z');

let runtime: Runtime;
let backend: BackendAssembly;
let protocol: FeishuProtocolServer;
let digest: DailyDigestService;
const fixtureTenants = new Set<string>();

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') throw new Error('Use isolated /yfp_test');
  for (const name of environmentNames) originalEnvironment[name] = process.env[name];
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  protocol = await FeishuProtocolServer.start();
  process.env.APP_ORIGIN = 'https://digest.test';
  process.env.FEISHU_APP_ID = appId;
  process.env.FEISHU_APP_SECRET = 'daily-digest-secret';
  backend = createBackend(runtime);
  digest = new DailyDigestService(runtime, backend.get('work'), backend.get('commands'), new NotificationService(runtime, { httpInstance: protocol.httpInstance() }));
}, 30_000);

afterEach(async () => {
  for (const tenantId of fixtureTenants) {
    await clearTestModuleState(runtime.db, tenantId);
    for (const table of ['scheduled_job_settings', 'external_operation_receipts', 'feishu_daily_digests', 'notification_deliveries', 'notifications', 'issues', 'role_grants', 'memberships', 'projects', 'external_identities', 'people', 'teams']) {
      await runtime.pool.query(`delete from ${table} where tenant_id=$1`, [tenantId]);
    }
    await runtime.pool.query('delete from tenants where id=$1', [tenantId]);
  }
  fixtureTenants.clear();
  protocol.requests.length = 0;
});

afterAll(async () => {
  await protocol?.close();
  if (runtime) await closeRuntime(runtime);
  for (const name of environmentNames) {
    const value = originalEnvironment[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

async function fixture() {
  const tenantId = randomUUID(), tenantKey = `digest_${tenantId}`, teamId = randomUUID(), projectId = randomUUID();
  const manager = randomUUID(), idle = randomUUID(), unbound = randomUUID(), member = randomUUID();
  fixtureTenants.add(tenantId);
  process.env.FEISHU_TENANT_KEY = tenantKey;
  await runtime.db.insert(tenants).values({ id: tenantId, name: '摘要租户', feishuTenantKey: tenantKey, timezone: 'Asia/Shanghai' });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '研发组' });
  await runtime.db.insert(people).values([
    { id: manager, tenantId, name: '王经理' }, { id: idle, tenantId, name: '空闲同事' },
    { id: unbound, tenantId, name: '未绑定飞书' }, { id: member, tenantId, name: '李工' },
  ]);
  await runtime.db.insert(externalIdentities).values([
    { tenantId, personId: manager, providerTenantKey: tenantKey, appId, openId: `ou_manager_${tenantId}` },
    { tenantId, personId: idle, providerTenantKey: tenantKey, appId, openId: `ou_idle_${tenantId}` },
  ]);
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '支付系统' });
  await runtime.db.insert(memberships).values([manager, member].map(personId => ({ tenantId, projectId, personId, duties: ['executor', 'reviewer', 'acceptor'] as Array<'executor' | 'reviewer' | 'acceptor'> })));
  await runtime.db.insert(roleGrants).values([projectGrant(tenantId, manager, projectId, 'manager'), projectGrant(tenantId, member, projectId, 'member')]);
  const issue = (title: string, values: Partial<typeof issues.$inferInsert>) => ({ id: randomUUID(), tenantId, projectId, teamId, title, ownerId: manager, ...values });
  await runtime.db.insert(issues).values([
    issue('补齐对账单导出', { status: 'planned', assigneeId: manager, assignmentStatus: 'pending_ack' }),
    issue('接入新支付网关', { status: 'active', assigneeId: manager, assignmentStatus: 'accepted', committedDueAt: '2026-11-01T10:00:00Z' }),
    issue('评审退款流程方案', { status: 'review', assigneeId: member, assignmentStatus: 'accepted', reviewerId: manager }),
  ]);
  return { tenantId, manager, idle, unbound };
}

async function digestJobs(tenantId: string) {
  return runtime.db.select({ actorId: moduleJobs.actorId, payload: moduleJobs.payload }).from(moduleJobs)
    .where(and(eq(moduleJobs.tenantId, tenantId), eq(moduleJobs.key, 'daily-digest')));
}

function sentTexts(): string[] {
  return protocol.requests.filter(request => request.method === 'POST' && request.path === '/open-apis/im/v1/messages')
    .map(request => (JSON.parse(JSON.parse(request.body.toString('utf8')).content) as { text: string }).text);
}

describe('daily digest', () => {
  it('schedules one digest per bound person inside the local morning window only', async () => {
    const f = await fixture();
    await digest.enqueueScheduled(new Date('2026-11-06T00:30:00Z')); // 08:30 local
    await digest.enqueueScheduled(new Date('2026-11-06T03:30:00Z')); // 11:30 local
    expect(await digestJobs(f.tenantId)).toEqual([]);

    await digest.enqueueScheduled(morning);
    await digest.enqueueScheduled(new Date('2026-11-06T02:10:00Z'));
    const jobs = await digestJobs(f.tenantId);
    expect(jobs.map(job => job.actorId).sort()).toEqual([f.manager, f.idle].sort());
    expect(jobs.every(job => job.payload.date === '2026-11-06')).toBe(true);
  });

  it('follows the organization\'s own hour, and sends nothing once it is switched off', async () => {
    const f = await fixture();
    await runtime.db.insert(scheduledJobSettings).values({ tenantId: f.tenantId, key: 'daily-digest', enabled: true, hour: 7 });
    expect(await digest.enqueueScheduled(morning)).toBe('不在任何组织的发送时段'); // 09:30 is past 07:00–09:00
    expect(await digestJobs(f.tenantId)).toEqual([]);
    await digest.enqueueScheduled(new Date('2026-11-05T23:15:00Z')); // 07:15 local
    expect(await digestJobs(f.tenantId)).toHaveLength(2);

    await runtime.db.update(scheduledJobSettings).set({ enabled: false, hour: 9 }).where(eq(scheduledJobSettings.tenantId, f.tenantId));
    await digest.enqueueScheduled(new Date('2026-11-07T01:30:00Z'));
    expect((await digestJobs(f.tenantId)).filter(job => job.payload.date === '2026-11-07')).toEqual([]);
  });

  it('sends what needs the person and stays silent for someone with nothing to do', async () => {
    const f = await fixture();
    await digest.enqueueScheduled(morning);
    protocol.plan('POST', '/open-apis/im/v1/messages', { body: { code: 0, data: { message_id: 'om_digest' } } });
    await runModuleJobForTest(runtime, 'daily-digest', { personId: f.manager, date: '2026-11-06' }, () => digest.processDigest(), backend);
    await runModuleJobForTest(runtime, 'daily-digest', { personId: f.idle, date: '2026-11-06' }, () => digest.processDigest(), backend);

    const [text] = sentTexts();
    expect(sentTexts()).toHaveLength(1);
    expect(text).toContain('王经理，早上好。与你相关的未结束工作 3 项：');
    expect(text).toContain('待你确认的安排 1 项：「补齐对账单导出」');
    expect(text).toContain('待你审核 1 项：「评审退款流程方案」');
    expect(text).toContain('待你处理 2 项');
    // Organized by bucket against the digest's own day: the 11-01 commitment is overdue on 11-06.
    expect(text).toContain('· 已延期 1 项：「接入新支付网关」');
    expect(text).toContain('· 未排期 2 项');
    expect(text.indexOf('已延期')).toBeLessThan(text.indexOf('需要你动手的：'));
    const rows = await runtime.db.select().from(feishuDailyDigests).where(eq(feishuDailyDigests.tenantId, f.tenantId));
    expect(Object.fromEntries(rows.map(row => [row.personId, row.status]))).toEqual({ [f.manager]: 'sent', [f.idle]: 'skipped' });
  });

  it('carries the reminders automations held for the person in one message, once', async () => {
    const f = await fixture();
    const [project] = await runtime.db.select({ id: projects.id }).from(projects).where(eq(projects.tenantId, f.tenantId));
    const work = await runtime.db.select({ id: issues.id }).from(issues).where(eq(issues.tenantId, f.tenantId)).orderBy(issues.title);
    const [rule] = await runtime.db.insert(automations).values({
      tenantId: f.tenantId, ownerId: f.manager, projectId: project!.id, name: '截止提醒',
      trigger: { kind: 'due', basis: 'committedDueAt', statusId: null, stage: null, offsetDays: -1, repeatEveryDays: null, skipNonWorkingDays: true },
      conditions: { labels: [], priorities: [], kinds: [], severities: [], viewId: null, fields: [] },
      actions: [{ kind: 'notify', roles: ['handler'], message: '快到期了', digest: true }],
    }).returning();
    await runtime.db.insert(automationDigestItems).values(work.slice(0, 2).map((item, index) => ({
      tenantId: f.tenantId, personId: f.idle, automationId: rule!.id, issueId: item.id, sourceKey: `due:${index}`, message: `截止提醒：快到期了（第 ${index + 1} 项）`,
    })));
    protocol.plan('POST', '/open-apis/im/v1/messages', { body: { code: 0, data: { message_id: 'om_reminders' } } });
    await digest.enqueueScheduled(morning);
    await runModuleJobForTest(runtime, 'daily-digest', { personId: f.idle, date: '2026-11-06' }, () => digest.processDigest(), backend);

    // Someone with no open work still hears their reminders, both in the one message of the day.
    expect(sentTexts()).toHaveLength(1);
    const lines = sentTexts()[0]!.split('\n');
    expect(lines.slice(0, 2)).toEqual(['空闲同事，早上好。', '提醒：']);
    expect(lines.slice(2, 4).sort()).toEqual(['· 截止提醒：快到期了（第 1 项）', '· 截止提醒：快到期了（第 2 项）']);
    const held = await runtime.db.select({ digestDate: automationDigestItems.digestDate }).from(automationDigestItems).where(eq(automationDigestItems.personId, f.idle));
    expect(held.map(item => item.digestDate)).toEqual(['2026-11-06', '2026-11-06']);

    // The next day's digest does not repeat them; with nothing else to tell, it stays silent.
    await digest.enqueueScheduled(new Date(morning.getTime() + 86_400_000));
    await runModuleJobForTest(runtime, 'daily-digest', { personId: f.idle, date: '2026-11-07' }, () => digest.processDigest(), backend);
    expect(sentTexts()).toHaveLength(1);
  });

  it('tells the open work by bucket against the digest day, with titles for the near buckets and blocked marks', async () => {
    const f = await fixture();
    const [project] = await runtime.db.select({ id: projects.id, teamId: projects.teamId }).from(projects).where(eq(projects.tenantId, f.tenantId));
    const issue = (title: string, values: Partial<typeof issues.$inferInsert>) => ({
      id: randomUUID(), tenantId: f.tenantId, projectId: project!.id, teamId: project!.teamId, title, ownerId: f.manager, status: 'active' as const, ...values,
    });
    await runtime.db.insert(issues).values([
      issue('今天要交的报表', { targetDate: '2026-11-06' }),
      // 2026-11-06 is a Friday; Sunday 11-08 is still this week, Monday 11-09 is not.
      issue('周日前的复盘', { targetDate: '2026-11-08', blockedReason: '等法务确认' }),
      issue('下周的迁移', { targetDate: '2026-11-09' }),
    ]);
    const { text } = await digest.compose({ tenantId: f.tenantId, personId: f.manager }, '2026-11-06');
    expect(text).toContain('与你相关的未结束工作 6 项：');
    expect(text).toContain('· 今天到期 1 项：「今天要交的报表」');
    expect(text).toContain('· 本周到期 1 项：「周日前的复盘」（被阻塞）');
    expect(text).toContain('· 之后到期 1 项');
    expect(text).toContain('· 其中被阻塞 1 项');
    const order = ['已延期', '今天到期', '本周到期', '之后到期', '未排期'].map(label => text!.indexOf(label));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});
