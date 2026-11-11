import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  agentRunLinks, agentSessions, auditEvents, automationRuns, automations, runs, closeRuntime, createRuntime, issues, memberships, notificationDeliveries, notifications,
  people, projects, roleGrants, teams, tenants, type Runtime,
} from '@yfp/database';
import type { Actor } from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import { nextScheduledRun } from '../src/automations.js';
import type { DomainEvent } from '../src/domain-events.js';
import { projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

let runtime: Runtime;
let backend: BackendAssembly;
const tenantsToClean = new Set<string>();

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  backend = createBackend(runtime);
}, 30_000);

afterEach(async () => {
  for (const tenantId of tenantsToClean) {
    await clearTestModuleState(runtime.db, tenantId);
    await runtime.db.delete(automations).where(eq(automations.tenantId, tenantId));
    await runtime.db.delete(agentRunLinks).where(eq(agentRunLinks.tenantId, tenantId));
    await runtime.db.delete(runs).where(eq(runs.tenantId, tenantId));
    await runtime.db.delete(agentSessions).where(eq(agentSessions.tenantId, tenantId));
    await runtime.db.delete(notificationDeliveries).where(eq(notificationDeliveries.tenantId, tenantId));
    await runtime.db.delete(notifications).where(eq(notifications.tenantId, tenantId));
    await runtime.db.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
    await runtime.db.delete(issues).where(eq(issues.tenantId, tenantId));
    await runtime.db.update(people).set({ managerId: null }).where(eq(people.tenantId, tenantId));
    await runtime.db.update(projects).set({ leadId: null }).where(eq(projects.tenantId, tenantId));
    await runtime.db.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
    await runtime.db.delete(memberships).where(eq(memberships.tenantId, tenantId));
    await runtime.db.delete(projects).where(eq(projects.tenantId, tenantId));
    await runtime.db.delete(people).where(eq(people.tenantId, tenantId));
    await runtime.db.delete(teams).where(eq(teams.tenantId, tenantId));
    await runtime.db.delete(tenants).where(eq(tenants.id, tenantId));
  }
  tenantsToClean.clear();
});

afterAll(async () => {
  if (runtime) await closeRuntime(runtime);
});

async function fixture() {
  const tenantId = randomUUID();
  const teamId = randomUUID();
  const projectId = randomUUID();
  const actor = (): Actor => ({ tenantId, personId: randomUUID() });
  const manager = actor(); const member = actor(); const boss = actor(); const outsider = actor();
  tenantsToClean.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '自动化租户', feishuTenantKey: `test_auto_${tenantId}` });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '团队' });
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '项目' });
  await runtime.db.insert(people).values([
    { id: manager.personId, tenantId, name: '经理' }, { id: member.personId, tenantId, name: '成员' },
    { id: boss.personId, tenantId, name: '上级' }, { id: outsider.personId, tenantId, name: '项目外上级' },
  ]);
  await runtime.db.insert(memberships).values([
    { tenantId, projectId, personId: manager.personId }, { tenantId, projectId, personId: member.personId }, { tenantId, projectId, personId: boss.personId },
  ]);
  await runtime.db.insert(roleGrants).values([
    projectGrant(tenantId, manager.personId, projectId, 'manager'), projectGrant(tenantId, member.personId, projectId, 'member'),
    projectGrant(tenantId, boss.personId, projectId, 'member'),
  ]);
  return { tenantId, teamId, projectId, manager, member, boss, outsider };
}

const blockedEvent = (tenantId: string, issueId: string, id = Math.floor(Math.random() * 1e9)): DomainEvent => ({
  id, txid: 0, tenantId, type: 'work.issue_blocked', subject: { owner: 'work', type: 'issue', id: issueId },
  actorId: null, via: 'system', payload: {}, occurredAt: new Date().toISOString(),
});

describe('automations', () => {
  it('computes the next scheduled run in the tenant time zone', () => {
    // Saturday 08:00 in Shanghai → next Monday 09:30 Shanghai (01:30 UTC).
    expect(nextScheduledRun({ kind: 'schedule', time: '09:30', weekdays: [1] }, 'Asia/Shanghai', new Date('2026-11-07T00:00:00Z')).toISOString())
      .toBe('2026-11-09T01:30:00.000Z');
    expect(nextScheduledRun({ kind: 'schedule', time: '09:30', weekdays: [6] }, 'Asia/Shanghai', new Date('2026-11-07T00:00:00Z')).toISOString())
      .toBe('2026-11-07T01:30:00.000Z');
  });

  it('notifies by role once per event, skipping people who cannot see the item', async () => {
    const f = await fixture();
    const service = backend.get('automations');
    await expect(service.create(f.member, { name: 'x', trigger: { kind: 'event', types: ['work.issue_blocked'] }, action: { kind: 'notify', roles: ['assignee'], message: 'm' } }))
      .rejects.toMatchObject({ code: 'CAPABILITY_REQUIRED' });
    const rule = await service.create(f.manager, {
      name: '阻塞升级', projectId: f.projectId, trigger: { kind: 'event', types: ['work.issue_blocked'] },
      conditions: { labels: ['支付'], priorities: [] },
      action: { kind: 'notify', roles: ['assignee', 'assignee_manager'], message: '有工作项被阻塞' },
    });
    const [issue] = await runtime.db.insert(issues).values({
      tenantId: f.tenantId, projectId: f.projectId, teamId: f.teamId, title: '对账', assigneeId: f.member.personId, assignmentStatus: 'accepted', labels: ['支付'],
    }).returning();
    await runtime.db.update(people).set({ managerId: f.outsider.personId }).where(eq(people.id, f.member.personId));

    const event = blockedEvent(f.tenantId, issue!.id);
    await service.subscriber().handle(event);
    await service.subscriber().handle(event);
    const sent = await runtime.db.select({ personId: notifications.personId, kind: notifications.kind }).from(notifications).where(eq(notifications.tenantId, f.tenantId));
    expect(sent).toEqual([{ personId: f.member.personId, kind: 'automation_notice' }]);
    const runs = await runtime.db.select().from(automationRuns).where(eq(automationRuns.automationId, rule.id));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'succeeded', detail: '已通知 1 人，1 人无权查看已跳过' });

    // A label the rule does not cover does not trigger it.
    await runtime.db.update(issues).set({ labels: ['前端'] }).where(eq(issues.id, issue!.id));
    await service.subscriber().handle(blockedEvent(f.tenantId, issue!.id));
    expect(await runtime.db.select().from(automationRuns).where(eq(automationRuns.automationId, rule.id))).toHaveLength(1);
  });

  it('runs due scheduled Agent tasks, moves them on, and pauses after repeated failures', async () => {
    const f = await fixture();
    const service = backend.get('automations');
    const rule = await service.create(f.manager, { name: '周一计划', trigger: { kind: 'schedule', time: '09:30', weekdays: [1, 2, 3, 4, 5, 6, 7] }, action: { kind: 'agent', prompt: '梳理本周计划' } });
    expect(rule.nextRunAt).not.toBeNull();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await runtime.db.update(automations).set({ nextRunAt: new Date(Date.now() - 60_000).toISOString() }).where(eq(automations.id, rule.id));
      await service.runDue();
    }
    const [after] = await service.list(f.manager);
    // No model is configured in the test tenant, so each run fails; the rule pauses on the fifth.
    expect(after).toMatchObject({ enabled: false, failures: 5 });
    expect(after?.pausedReason).toContain('连续失败 5 次');
    expect(Date.parse(after!.nextRunAt!)).toBeGreaterThan(Date.now());
    expect(after?.runs.every(run => run.status === 'failed')).toBe(true);
  });

  it('settles an Agent task when its run ends, counting only real failures', async () => {
    const f = await fixture();
    const service = backend.get('automations');
    const rule = await service.create(f.manager, { name: '每日梳理', trigger: { kind: 'schedule', time: '09:30', weekdays: [1, 2, 3, 4, 5, 6, 7] }, action: { kind: 'agent', prompt: '梳理' } });
    const started = async () => {
      const runId = randomUUID();
      await runtime.db.insert(automationRuns).values({ tenantId: f.tenantId, automationId: rule.id, trigger: 'schedule', runId, status: 'running', detail: '' });
      return runId;
    };
    const settle = (id: string, status: 'succeeded' | 'failed' | 'cancelled') =>
      service.onRunSettled({ id, tenantId: f.tenantId, actorId: f.manager.personId, status, resultText: status === 'succeeded' ? '本周三件事' : null, error: status === 'failed' ? '模型超时' : null });

    const ok = await started();
    await settle(ok, 'succeeded');
    await settle(ok, 'failed'); // A retried job notifying again changes nothing.
    let [view] = await service.list(f.manager);
    expect(view?.runs[0]).toMatchObject({ status: 'succeeded', detail: 'Agent 已完成：本周三件事' });
    expect(view?.failures).toBe(0);

    await settle(await started(), 'cancelled');
    for (let attempt = 0; attempt < 4; attempt += 1) await settle(await started(), 'failed');
    [view] = await service.list(f.manager);
    expect(view).toMatchObject({ enabled: true, failures: 4 });
    await settle(await started(), 'failed');
    [view] = await service.list(f.manager);
    expect(view).toMatchObject({ enabled: false, failures: 5 });
    expect(view?.pausedReason).toContain('模型超时');
    expect(view?.runs.filter(run => run.status === 'cancelled')).toHaveLength(1);
  });
});
