import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  agentRunLinks, agentSessions, auditEvents, automationRuns, automations, runs, closeRuntime, createRuntime, issues, memberships, notificationDeliveries, notifications,
  people, projects, roleGrants, teams, tenants, type Runtime,
} from '@yfp/database';
import type { Actor } from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import { nextScheduledRun } from '../src/automations.js';
import type { DomainEvent } from '../src/domain-events.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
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

  it('pauses a rule, without counting a failure, once its owner may no longer run it', async () => {
    const f = await fixture();
    const service = backend.get('automations');
    const schedule = { kind: 'schedule' as const, time: '09:30', weekdays: [1, 2, 3, 4, 5, 6, 7] };
    const personal = await service.create(f.manager, { name: '个人', trigger: schedule, action: { kind: 'agent', prompt: '梳理' } });
    const inProject = await service.create(f.manager, { name: '项目', projectId: f.projectId, trigger: schedule, action: { kind: 'agent', prompt: '梳理' } });
    const due = () => runtime.db.update(automations).set({ nextRunAt: new Date(Date.now() - 60_000).toISOString() }).where(eq(automations.tenantId, f.tenantId));

    // Losing the project-manager grant takes away both the capability and the project.
    await runtime.db.delete(roleGrants).where(and(eq(roleGrants.tenantId, f.tenantId), eq(roleGrants.personId, f.manager.personId)));
    await due();
    await service.runDue();
    for (const view of await service.list(f.manager)) {
      expect(view).toMatchObject({ enabled: false, failures: 0, pausedReason: '所有者已没有“创建自动化”能力，已自动暂停' });
      expect(view.runs[0]).toMatchObject({ status: 'skipped' });
    }
    expect([personal.id, inProject.id]).toHaveLength(2);

    await runtime.db.update(people).set({ active: false }).where(eq(people.id, f.manager.personId));
    await runtime.db.update(automations).set({ enabled: true }).where(eq(automations.id, personal.id));
    await due();
    await service.runDue();
    const [view] = (await service.list(f.manager)).filter(item => item.id === personal.id);
    expect(view).toMatchObject({ enabled: false, pausedReason: '所有者已停用，已自动暂停' });
  });

  it('lets organization administrators see, stop, unlock, transfer and delete anyone\'s automation', async () => {
    const f = await fixture();
    const service = backend.get('automations');
    const admin = f.outsider;
    const heir: Actor = { tenantId: f.tenantId, personId: randomUUID() };
    await runtime.db.insert(people).values({ id: heir.personId, tenantId: f.tenantId, name: '接手人' });
    await runtime.db.insert(memberships).values({ tenantId: f.tenantId, projectId: f.projectId, personId: heir.personId });
    await runtime.db.insert(roleGrants).values([organizationAdminGrant(f.tenantId, admin.personId), projectGrant(f.tenantId, heir.personId, f.projectId, 'manager')]);
    const rule = await service.create(f.manager, { name: '周报', projectId: f.projectId, trigger: { kind: 'schedule', time: '17:00', weekdays: [5] }, action: { kind: 'agent', prompt: '起草周报' } });
    const input = { name: rule.name, projectId: rule.projectId, trigger: rule.trigger, conditions: rule.conditions, actions: rule.actions };

    await expect(service.adminList(f.manager)).rejects.toMatchObject({ code: 'ORG_ADMIN_REQUIRED' });
    expect(await service.adminList(admin)).toMatchObject([{ id: rule.id, owner: { id: f.manager.personId, name: '经理', active: true }, lockedBy: null, lastRun: null }]);

    const stopped = await service.adminAct(admin, rule.id, { kind: 'stop', reason: '调用过多' });
    expect(stopped).toMatchObject({ enabled: false, locked: true, lockedBy: { id: admin.personId, name: '项目外上级' }, pausedReason: '管理员项目外上级已停用：调用过多' });
    // The owner can still edit it, but cannot turn it on or run it.
    await expect(service.update(f.manager, rule.id, { version: stopped.version, automation: { ...input, enabled: true } })).rejects.toMatchObject({ code: 'AUTOMATION_LOCKED' });
    await expect(service.runNow(f.manager, rule.id)).rejects.toMatchObject({ code: 'AUTOMATION_LOCKED' });
    const edited = await service.update(f.manager, rule.id, { version: stopped.version, automation: { ...input, name: '周报草稿', enabled: false } });
    expect(edited).toMatchObject({ name: '周报草稿', locked: true, pausedReason: '管理员项目外上级已停用：调用过多' });

    const unlocked = await service.adminAct(admin, rule.id, { kind: 'unlock' });
    expect(unlocked).toMatchObject({ enabled: false, locked: false });
    expect(await service.update(f.manager, rule.id, { version: unlocked.version, automation: { ...input, enabled: true } })).toMatchObject({ enabled: true, pausedReason: null });
    // The owner hears about each step, linked to their automations page.
    const inbox = backend.get('notifications');
    const notices = async (actor: Actor) => (await inbox.listNotifications(actor)).filter(item => item.kind === 'automation_admin');
    expect((await notices(f.manager)).map(item => [item.message, item.objectPath])).toEqual([
      ['管理员项目外上级解除了对你的自动化「周报草稿」的停用，你可以重新启用它。', '/automations'],
      ['管理员项目外上级停用了你的自动化「周报」：调用过多。解除前你不能重新启用。', '/automations'],
    ]);

    await expect(service.adminAct(admin, rule.id, { kind: 'transfer', ownerId: f.member.personId })).rejects.toMatchObject({ code: 'AUTOMATION_OWNER_INELIGIBLE' });
    const moved = await service.adminAct(admin, rule.id, { kind: 'transfer', ownerId: heir.personId });
    expect(moved).toMatchObject({ owner: { id: heir.personId }, enabled: false });
    expect(await service.list(f.manager)).toEqual([]);
    expect(await service.list(heir)).toMatchObject([{ id: rule.id, enabled: false, sessionId: null, pausedReason: '管理员项目外上级已从经理转交给你，请检查后启用' }]);
    // Notices follow the rule: the new owner is told, and the old owner's earlier ones leave their inbox.
    expect((await notices(heir)).map(item => item.message)).toEqual(['管理员项目外上级把自动化「周报」从经理转交给你。它目前处于暂停状态，请检查内容后再启用。']);
    expect(await notices(f.manager)).toEqual([]);

    await service.adminRemove(admin, rule.id);
    expect(await service.adminList(admin)).toEqual([]);
    expect(await notices(heir)).toEqual([]);
    const audited = await runtime.db.select({ action: auditEvents.action }).from(auditEvents).where(eq(auditEvents.entityId, rule.id));
    expect(audited.map(row => row.action).sort()).toEqual(['automation.admin_remove', 'automation.admin_stop', 'automation.admin_transfer', 'automation.admin_unlock']);
  });

  it('checks monthly, one-off and cron schedules, and turns a one-off off once it has run', async () => {
    const f = await fixture();
    const service = backend.get('automations');
    const action = { kind: 'agent' as const, prompt: '梳理' };
    await expect(service.create(f.manager, { name: '太频繁', trigger: { kind: 'cron', expression: '*/10 * * * *' }, action }))
      .rejects.toMatchObject({ code: 'AUTOMATION_CRON_TOO_FREQUENT' });
    await expect(service.create(f.manager, { name: '已过去', trigger: { kind: 'once', at: '2020-01-01T00:00:00Z' }, action }))
      .rejects.toMatchObject({ code: 'AUTOMATION_ONCE_PAST' });
    const monthly = await service.create(f.manager, { name: '月报', trigger: { kind: 'monthly', time: '09:00', days: [1] }, action });
    expect(new Date(monthly.nextRunAt!).getTime()).toBeGreaterThan(Date.now());
    const cron = await service.create(f.manager, { name: '工作日', trigger: { kind: 'cron', expression: '0 9 * * 1-5' }, action });
    expect(cron.nextRunAt).not.toBeNull();

    const once = await service.create(f.manager, { name: '一次', trigger: { kind: 'once', at: new Date(Date.now() + 3_600_000).toISOString() }, action });
    await runtime.db.update(automations).set({ nextRunAt: new Date(Date.now() - 60_000).toISOString() }).where(eq(automations.id, once.id));
    await service.runDue();
    const [after] = (await service.list(f.manager)).filter(item => item.id === once.id);
    expect(after).toMatchObject({ enabled: false, nextRunAt: null });
    expect(after?.runs).toHaveLength(1);
  });

  it('keeps running due rules past one that breaks, pauses it, and runs each rule once when wakes overlap', async () => {
    const f = await fixture();
    const service = backend.get('automations');
    const action = { kind: 'agent' as const, prompt: '梳理' };
    const broken = await service.create(f.manager, { name: '坏规则', trigger: { kind: 'cron', expression: '0 9 * * 1-5' }, action });
    const healthy = await service.create(f.manager, { name: '好规则', trigger: { kind: 'schedule', time: '09:00', weekdays: [1, 2, 3, 4, 5, 6, 7] }, action });
    const past = new Date(Date.now() - 60_000).toISOString();
    // Stored before validation existed, say: it can no longer be computed. It is due first, so it is handled first.
    await runtime.db.update(automations).set({ trigger: { kind: 'cron', expression: '0 25 * * *' }, nextRunAt: new Date(Date.now() - 120_000).toISOString() })
      .where(eq(automations.id, broken.id));
    await runtime.db.update(automations).set({ nextRunAt: past }).where(eq(automations.id, healthy.id));

    const wakes = await Promise.allSettled([service.runDue(), service.runDue()]);
    // Each wake fails over the broken rule only if it got to it first; at least one did, and said which rule it was.
    const failures = wakes.filter(wake => wake.status === 'rejected').map(wake => String((wake as PromiseRejectedResult).reason));
    expect(failures.length).toBeGreaterThan(0);
    expect(failures.every(message => message.includes('「坏规则」'))).toBe(true);
    const views = new Map((await service.list(f.manager)).map(view => [view.id, view]));
    expect(views.get(broken.id)).toMatchObject({ enabled: false, nextRunAt: null, pausedReason: expect.stringContaining('无法计算下次运行时间，已暂停') });
    expect(views.get(healthy.id)).toMatchObject({ enabled: true });
    expect(new Date(views.get(healthy.id)!.nextRunAt!).getTime()).toBeGreaterThan(Date.now());
    // Both wakes saw it due; only one of them ran it.
    const ran = await runtime.db.select({ id: automationRuns.id }).from(automationRuns).where(eq(automationRuns.automationId, healthy.id));
    expect(ran).toHaveLength(1);
    // Paused, it no longer comes due, so the next wake is clean.
    await expect(service.runDue()).resolves.toBeGreaterThanOrEqual(0);
  });

  it('skips an Agent automation once its 30-day cost reaches its cap, and runs it again when the cap is raised', async () => {
    const f = await fixture();
    const service = backend.get('automations');
    const trigger = { kind: 'schedule' as const, time: '09:00', weekdays: [1, 2, 3, 4, 5, 6, 7] };
    await expect(service.create(f.manager, { name: '太贵', trigger, action: { kind: 'agent', prompt: '梳理', budgetUsd: 5000 } }))
      .rejects.toThrow();
    const rule = await service.create(f.manager, { name: '有上限', trigger, action: { kind: 'agent', prompt: '梳理', budgetUsd: 0.5 } });
    expect(rule.actions).toEqual([{ kind: 'agent', prompt: '梳理', budgetUsd: 0.5 }]);

    // An earlier run, within the 30 days, that cost more than the cap.
    const [session] = await runtime.db.insert(agentSessions).values({
      tenantId: f.tenantId, ownerId: f.manager.personId, title: '自动化', scope: { owner: 'identity', type: 'personal', contractVersion: 1, data: {} } as never,
    }).returning();
    const [agentRun] = await runtime.db.insert(runs).values({ tenantId: f.tenantId, actorId: f.manager.personId, prompt: '梳理', status: 'succeeded' }).returning();
    await runtime.db.insert(agentRunLinks).values({
      tenantId: f.tenantId, runId: agentRun!.id, sessionId: session!.id,
      usage: { input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, totalTokens: 1200, costUsd: 0.75 },
    });
    await runtime.db.insert(automationRuns).values({
      tenantId: f.tenantId, automationId: rule.id, trigger: 'schedule', status: 'succeeded', detail: '上次', runId: agentRun!.id,
      startedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    });

    await expect(service.runNow(f.manager, rule.id)).rejects.toMatchObject({ code: 'AUTOMATION_BUDGET_REACHED' });
    await runtime.db.update(automations).set({ nextRunAt: new Date(Date.now() - 60_000).toISOString() }).where(eq(automations.id, rule.id));
    await service.runDue();
    let [view] = (await service.list(f.manager)).filter(item => item.id === rule.id);
    // Skipped, not failed or paused: it is still on and moved to its next time.
    expect(view).toMatchObject({ enabled: true, failures: 0, usage30d: { runs: 1, costUsd: 0.75 } });
    expect(view!.runs[0]).toMatchObject({ status: 'skipped', detail: '近 30 天费用 $0.75 已达上限 $0.50，暂不运行' });
    expect(new Date(view!.nextRunAt!).getTime()).toBeGreaterThan(Date.now());

    view = await service.update(f.manager, rule.id, { version: view!.version, automation: {
      name: view!.name, projectId: null, trigger, conditions: view!.conditions, action: { kind: 'agent', prompt: '梳理', budgetUsd: 2 }, enabled: true,
    } });
    const ran = await service.runNow(f.manager, rule.id);
    // Past the cap check, it reaches the Agent; this test deployment has no model, so the run itself fails there.
    expect(ran.runs[0]).toMatchObject({ trigger: 'manual', status: 'failed', detail: '尚未配置可用的默认模型' });
  });

  it('lets the Agent prepare an automation that is created only once the person confirms it', async () => {
    const f = await fixture();
    const commands = backend.get('commands');
    const agent = () => ({ kind: 'agent' as const, run: { id: randomUUID(), token: randomUUID() } });
    const personal = { owner: 'identity', type: 'personal', contractVersion: 1, data: {} };
    const toolNames = async (actor: Actor) => (await backend.agentRegistry.snapshot(actor, personal)).tools.map(tool => tool.name);
    // Only people whose role may create automations are offered the tools.
    expect(await toolNames(f.manager)).toEqual(expect.arrayContaining(['agent_list_automations', 'agent_prepare_automation']));
    expect(await toolNames(f.member)).not.toContain('agent_prepare_automation');

    const input = { name: '周一计划', trigger: { kind: 'schedule', time: '09:30', weekdays: [1] }, action: { kind: 'agent', prompt: '梳理本周计划', budgetUsd: 1 } };
    const pending = await commands.prepare(f.manager, 'agent.create_automation', input, agent());
    expect(pending).toMatchObject({ status: 'pending', summary: '创建自动化「周一计划」：每周一 09:30，让 Agent 执行：梳理本周计划（近 30 天费用上限 $1）' });
    expect(await backend.get('automations').list(f.manager)).toEqual([]);
    // The same checks as the form, before anything is saved.
    await expect(commands.prepare(f.member, 'agent.create_automation', input, agent())).rejects.toMatchObject({ code: 'CAPABILITY_REQUIRED' });
    await expect(commands.prepare(f.manager, 'agent.create_automation', { ...input, trigger: { kind: 'cron', expression: '*/5 * * * *' } }, agent()))
      .rejects.toMatchObject({ code: 'AUTOMATION_CRON_TOO_FREQUENT' });

    const { activity } = await commands.confirm(f.manager, pending.id);
    expect(activity).toMatchObject({ status: 'executed', summary: '已创建自动化「周一计划」' });
    expect(await backend.get('automations').list(f.manager)).toMatchObject([{ name: '周一计划', enabled: true, actions: [{ kind: 'agent', budgetUsd: 1 }] }]);
  });

  it('pages through runs with their Agent cost, for the owner and administrators only', async () => {
    const f = await fixture();
    const service = backend.get('automations');
    await runtime.db.insert(roleGrants).values(organizationAdminGrant(f.tenantId, f.outsider.personId));
    const rule = await service.create(f.manager, { name: '日报', trigger: { kind: 'schedule', time: '09:30', weekdays: [1] }, action: { kind: 'agent', prompt: '起草' } });
    const [session] = await runtime.db.insert(agentSessions).values({
      tenantId: f.tenantId, ownerId: f.manager.personId, title: '自动化', scope: { owner: 'identity', type: 'personal', contractVersion: 1, data: {} } as never,
    }).returning();
    const [agentRun] = await runtime.db.insert(runs).values({ tenantId: f.tenantId, actorId: f.manager.personId, prompt: '起草', status: 'succeeded' }).returning();
    await runtime.db.insert(agentRunLinks).values({
      tenantId: f.tenantId, runId: agentRun!.id, sessionId: session!.id,
      usage: { input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, totalTokens: 1200, costUsd: 0.0125 },
    });
    const base = Date.now() - 60 * 60_000;
    await runtime.db.insert(automationRuns).values(Array.from({ length: 25 }, (_, index) => ({
      tenantId: f.tenantId, automationId: rule.id, trigger: 'schedule' as const,
      status: index % 5 === 0 ? 'failed' as const : 'succeeded' as const, detail: `第 ${index} 次`,
      runId: index === 24 ? agentRun!.id : null, startedAt: new Date(base + index * 60_000).toISOString(),
    })));

    const first = await service.runs(f.manager, rule.id, {});
    expect(first.items).toHaveLength(20);
    expect(first.items[0]).toMatchObject({ detail: '第 24 次', runId: agentRun!.id, costUsd: 0.0125 });
    expect(first.items[1]).toMatchObject({ detail: '第 23 次', costUsd: null });
    const second = await service.runs(f.manager, rule.id, { cursor: first.nextCursor! });
    expect(second.items.map(run => run.detail)).toEqual(['第 4 次', '第 3 次', '第 2 次', '第 1 次', '第 0 次']);
    expect(second.nextCursor).toBeNull();
    expect((await service.runs(f.manager, rule.id, { status: 'failed' })).items).toHaveLength(5);

    expect((await service.runs(f.outsider, rule.id, {})).items).toHaveLength(20);
    await expect(service.runs(f.member, rule.id, {})).rejects.toMatchObject({ code: 'AUTOMATION_NOT_FOUND' });
    const [view] = await service.list(f.manager);
    expect(view?.usage30d).toEqual({ runs: 25, costUsd: 0.0125 });
    expect((await service.adminList(f.outsider))[0]?.usage30d).toEqual({ runs: 25, costUsd: 0.0125 });
  });
});
