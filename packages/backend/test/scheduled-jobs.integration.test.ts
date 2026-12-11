import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditEvents, closeRuntime, createRuntime, people, roleGrants, scheduledJobSettings, scheduledJobTicks, tenants, type Runtime } from '@yfp/database';
import type { Actor } from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import { recordScheduledTick } from '../src/scheduled-jobs.js';
import { organizationAdminGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

// Ticks are shared by the deployment; this key only wakes once a day, so a worker in another test will not touch it.
const KEY = 'retention' as const;

let runtime: Runtime;
let backend: BackendAssembly;
const tenantsToClean = new Set<string>();

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') throw new Error('Use isolated /yfp_test');
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  backend = createBackend(runtime);
}, 30_000);

afterEach(async () => {
  await runtime.db.delete(scheduledJobTicks).where(eq(scheduledJobTicks.key, KEY));
  for (const tenantId of tenantsToClean) {
    await clearTestModuleState(runtime.db, tenantId);
    await runtime.db.delete(scheduledJobSettings).where(eq(scheduledJobSettings.tenantId, tenantId));
    await runtime.db.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
    await runtime.db.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
    await runtime.db.delete(people).where(eq(people.tenantId, tenantId));
    await runtime.db.delete(tenants).where(eq(tenants.id, tenantId));
  }
  tenantsToClean.clear();
});

afterAll(async () => {
  if (runtime) await closeRuntime(runtime);
});

async function fixture() {
  const tenantId = randomUUID();
  const admin: Actor = { tenantId, personId: randomUUID() };
  const member: Actor = { tenantId, personId: randomUUID() };
  tenantsToClean.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '定时任务租户', feishuTenantKey: `test_jobs_${tenantId}` });
  await runtime.db.insert(people).values([{ id: admin.personId, tenantId, name: '管理员' }, { id: member.personId, tenantId, name: '成员' }]);
  await runtime.db.insert(roleGrants).values(organizationAdminGrant(tenantId, admin.personId));
  return { tenantId, admin, member };
}

describe('scheduled jobs', () => {
  it('records each wake, counts consecutive failures and rethrows them', async () => {
    await recordScheduledTick(runtime, KEY, async () => 3);
    let [tick] = await runtime.db.select().from(scheduledJobTicks).where(eq(scheduledJobTicks.key, KEY));
    expect(tick).toMatchObject({ status: 'succeeded', detail: '处理 3 项', consecutiveFailures: 0, error: null });
    expect(tick?.lastSucceededAt).not.toBeNull();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(recordScheduledTick(runtime, KEY, async () => { throw new Error('数据库不可用'); })).rejects.toThrow('数据库不可用');
    }
    [tick] = await runtime.db.select().from(scheduledJobTicks).where(eq(scheduledJobTicks.key, KEY));
    expect(tick).toMatchObject({ status: 'failed', consecutiveFailures: 2, error: 'Error: 数据库不可用' });

    await recordScheduledTick(runtime, KEY, async () => '清理 0 条过期记录');
    [tick] = await runtime.db.select().from(scheduledJobTicks).where(eq(scheduledJobTicks.key, KEY));
    expect(tick).toMatchObject({ status: 'succeeded', detail: '清理 0 条过期记录', consecutiveFailures: 0 });
  });

  it('shows administrators how each job is doing: on time, failing or stale', async () => {
    const f = await fixture();
    const service = backend.get('scheduledJobs');
    await expect(service.overview(f.member)).rejects.toMatchObject({ code: 'ORG_ADMIN_REQUIRED' });

    const now = new Date('2026-11-11T08:00:00Z');
    const job = async () => (await service.overview(f.admin, now)).find(item => item.key === KEY)!;
    expect(await job()).toMatchObject({ health: 'never', lastRunAt: null, nextRunAt: '2026-11-11T19:30:00.000Z', group: 'system' });

    await runtime.db.insert(scheduledJobTicks).values({ key: KEY, startedAt: '2026-11-10T19:30:00Z', finishedAt: '2026-11-10T19:31:00Z', status: 'succeeded', detail: '清理 12 条过期记录' });
    expect(await job()).toMatchObject({ health: 'ok', lastDetail: '清理 12 条过期记录' });
    await runtime.db.update(scheduledJobTicks).set({ status: 'failed', error: 'Error: 超时', consecutiveFailures: 1 }).where(eq(scheduledJobTicks.key, KEY));
    expect(await job()).toMatchObject({ health: 'failing', lastDetail: 'Error: 超时', consecutiveFailures: 1 });
    // Three daily periods without a wake.
    await runtime.db.update(scheduledJobTicks).set({ startedAt: '2026-11-07T19:30:00Z' }).where(eq(scheduledJobTicks.key, KEY));
    expect(await job()).toMatchObject({ health: 'stale' });

    const keys = (await service.overview(f.admin, now)).map(item => item.key);
    expect(keys).toEqual(['daily-digest', 'report-reminder', 'agent-management', 'automations', 'automation-due', 'domain-events', 'code-poll', 'retention', 'collaboration-attachment-cleanup']);
  });

  it('lets administrators move or switch off the morning digest, with a version check and an audit entry', async () => {
    const f = await fixture();
    const service = backend.get('scheduledJobs');
    const now = new Date();
    const before = (await service.overview(f.admin, now)).find(item => item.key === 'daily-digest')!;
    expect(before.settings).toEqual({ version: 0, enabled: true, hour: 9 });
    expect(before.cadence).toBe('每天 9:00–11:00，每人最多一条');

    await expect(service.updateSettings(f.member, 'daily-digest', { version: 0, enabled: true, hour: 8 })).rejects.toMatchObject({ code: 'ORG_ADMIN_REQUIRED' });
    await expect(service.updateSettings(f.admin, 'retention', { version: 0, enabled: false, hour: 8 })).rejects.toMatchObject({ code: 'SCHEDULED_JOB_NOT_CONFIGURABLE' });
    const moved = await service.updateSettings(f.admin, 'daily-digest', { version: 0, enabled: true, hour: 8 });
    expect(moved).toMatchObject({ settings: { version: 1, enabled: true, hour: 8 }, cadence: '每天 8:00–10:00，每人最多一条' });
    expect(new Date(moved.nextRunAt!).getUTCMinutes()).toBe(0);
    await expect(service.updateSettings(f.admin, 'daily-digest', { version: 0, enabled: false, hour: 8 })).rejects.toMatchObject({ code: 'SCHEDULED_JOB_VERSION_CONFLICT' });

    const off = await service.updateSettings(f.admin, 'daily-digest', { version: 1, enabled: false, hour: 8 });
    expect(off).toMatchObject({ health: 'off', nextRunAt: null, summary: expect.stringMatching(/已关闭|未配置飞书应用/) });
    const audited = await runtime.db.select({ action: auditEvents.action, details: auditEvents.details }).from(auditEvents).where(eq(auditEvents.tenantId, f.tenantId));
    expect(audited).toHaveLength(2);
    expect(audited.every(row => row.action === 'scheduled_job.settings_updated')).toBe(true);
  });
});
