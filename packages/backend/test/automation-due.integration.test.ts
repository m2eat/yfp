import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  automationDigestItems, automationDueFirings, automationRuns, automations, closeRuntime, createRuntime, domainEvents, issueStatusChanges, issues, memberships,
  notifications, people, projects, roleGrants, teams, tenants, type Runtime,
} from '@yfp/database';
import type { Actor, AutomationInput, IssueView } from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import type { DomainEvent } from '../src/domain-events.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

let runtime: Runtime;
let backend: BackendAssembly;
const fixtureTenants = new Set<string>();
const cleanupTables = [
  'automation_runs', 'automations', 'domain_events', 'command_activities', 'saved_views', 'notification_deliveries', 'notifications', 'issue_watchers',
  'audit_events', 'issue_status_changes', 'issue_dependencies', 'issues', 'project_stage_settings', 'project_handler_rules', 'project_statuses', 'role_grants',
  'memberships', 'projects', 'people', 'teams',
];

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') throw new Error('Use isolated /yfp_test');
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  backend = createBackend(runtime);
}, 30_000);
afterEach(async () => {
  for (const tenantId of fixtureTenants) {
    await clearTestModuleState(runtime.db, tenantId);
    for (const table of cleanupTables) await runtime.pool.query(`delete from ${table} where tenant_id=$1`, [tenantId]).catch(() => undefined);
    await runtime.pool.query('delete from tenants where id=$1', [tenantId]).catch(() => undefined);
  }
  fixtureTenants.clear();
});
afterAll(async () => { if (runtime) await closeRuntime(runtime); });

const ui = { kind: 'ui' as const };
const commands = () => backend.get('commands');
const work = () => backend.get('work');
const service = () => backend.get('automations');

/** A local hour (10:00 by default) in Asia/Shanghai on a calendar day. */
const at = (date: string, hour = 10) => new Date(Date.parse(`${date}T00:00:00+08:00`) + hour * 3_600_000);

async function fixture() {
  const tenantId = randomUUID(), teamId = randomUUID(), projectId = randomUUID();
  const manager: Actor = { tenantId, personId: randomUUID() };
  const reviewer: Actor = { tenantId, personId: randomUUID() };
  const admin: Actor = { tenantId, personId: randomUUID() };
  fixtureTenants.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '时间触发', feishuTenantKey: `automation_due_${tenantId}`, timezone: 'Asia/Shanghai' });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '团队' });
  await runtime.db.insert(people).values([
    { id: manager.personId, tenantId, name: '负责人' }, { id: reviewer.personId, tenantId, name: '评审员' }, { id: admin.personId, tenantId, name: '管理员' },
  ]);
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '支付', leadId: manager.personId });
  await runtime.db.insert(memberships).values([
    { tenantId, projectId, personId: manager.personId, duties: ['executor', 'acceptor'] },
    { tenantId, projectId, personId: reviewer.personId, duties: ['executor', 'reviewer'] },
  ]);
  await runtime.db.insert(roleGrants).values([
    projectGrant(tenantId, manager.personId, projectId, 'manager'), projectGrant(tenantId, reviewer.personId, projectId, 'member'),
    organizationAdminGrant(tenantId, admin.personId),
  ]);
  const create = async (title: string, extra: Record<string, unknown> = {}) => (await commands().execute<IssueView>(manager, 'work.create_issue', {
    projectId, issue: { title, ...extra },
  }, ui)).result;
  const rule = (input: Omit<AutomationInput, 'projectId'>) => service().create(manager, { projectId, ...input });
  const runsOf = (id: string) => runtime.db.select().from(automationRuns).where(eq(automationRuns.automationId, id)).orderBy(asc(automationRuns.startedAt));
  const noticesFor = (personId: string) => runtime.db.select().from(notifications)
    .where(and(eq(notifications.tenantId, tenantId), eq(notifications.personId, personId), eq(notifications.kind, 'automation_notice')));
  const setDates = (issueId: string, values: Partial<typeof issues.$inferInsert>) => runtime.db.update(issues).set(values).where(eq(issues.id, issueId));
  return { tenantId, teamId, projectId, manager, reviewer, admin, create, rule, runsOf, noticesFor, setDates };
}

const handled = new Set<number>();
async function drain(tenantId: string): Promise<void> {
  for (let round = 0; round < 30; round += 1) {
    const rows = await runtime.db.select().from(domainEvents).where(eq(domainEvents.tenantId, tenantId)).orderBy(asc(domainEvents.id));
    const fresh = rows.filter(row => !handled.has(row.id));
    if (fresh.length === 0) return;
    for (const row of fresh) {
      handled.add(row.id);
      await service().subscriber().handle(row as DomainEvent);
    }
  }
  throw new Error('Automations kept producing events');
}

describe('work-item time triggers', () => {
  it('reminds a working day before the committed due date, from 8:00, once per moment however often it scans', async () => {
    const f = await fixture();
    const rule = await f.rule({
      name: '截止前提醒', trigger: { kind: 'due', basis: 'committedDueAt', offsetDays: -1, skipNonWorkingDays: true },
      actions: [{ kind: 'notify', roles: ['creator', 'reviewer'], message: '明天截止' }],
    });
    // Due Monday 2026-12-14 (local); skipping the weekend, the day before is Friday 12-11.
    const due = await f.create('对账导出', { reviewerId: f.reviewer.personId });
    const later = await f.create('退款回调');
    await f.setDates(due.id, { committedDueAt: '2026-12-14T09:00:00Z' });
    await f.setDates(later.id, { committedDueAt: '2026-12-16T09:00:00Z' });

    expect(await service().runDueTriggers(at('2026-12-10'))).toBe(0);
    expect(await service().runDueTriggers(at('2026-12-11', 7))).toBe(0);
    expect(await service().runDueTriggers(at('2026-12-11'))).toBe(1);
    // Scanning the same moment again, also concurrently, fires nothing more.
    const again = await Promise.all([service().runDueTriggers(at('2026-12-11', 11)), service().runDueTriggers(at('2026-12-11', 11))]);
    expect(again).toEqual([0, 0]);
    expect(await service().runDueTriggers(at('2026-12-12'))).toBe(0);

    // A notice never goes to its own sender, the owner (the creator here).
    expect(await f.noticesFor(f.manager.personId)).toHaveLength(0);
    expect(await f.noticesFor(f.reviewer.personId)).toHaveLength(1);
    expect(await f.runsOf(rule.id)).toMatchObject([{ status: 'succeeded', trigger: 'schedule', detail: `${due.key}：已通知 1 人` }]);
    expect(await runtime.db.select().from(automationDueFirings).where(eq(automationDueFirings.automationId, rule.id))).toMatchObject([
      { issueId: due.id, fireKey: '2026-12-14:2026-12-11' },
    ]);

    // Moving the due date makes a new moment.
    await f.setDates(due.id, { committedDueAt: '2026-12-15T09:00:00Z' });
    expect(await service().runDueTriggers(at('2026-12-14'))).toBe(1);
    expect(await service().runDueTriggers(at('2026-12-15'))).toBe(1); // 退款回调, due 12-16
  });

  it('repeats after the due date until the work item ends, then stops', async () => {
    const f = await fixture();
    const rule = await f.rule({
      name: '超期提醒', trigger: { kind: 'due', basis: 'targetDate', offsetDays: 1, repeatEveryDays: 2 },
      actions: [{ kind: 'labels', add: ['超期'] }],
    });
    const issue = await f.create('迁移账务库', { targetDate: '2026-12-01' });

    expect(await service().runDueTriggers(at('2026-12-01'))).toBe(0);
    expect(await service().runDueTriggers(at('2026-12-02'))).toBe(1);
    expect(await service().runDueTriggers(at('2026-12-03'))).toBe(0);
    expect(await service().runDueTriggers(at('2026-12-04'))).toBe(1);
    expect((await work().getIssue(f.manager, issue.id)).labels).toEqual(['超期']);

    const current = await work().getIssue(f.manager, issue.id);
    await work().transitionIssue(f.manager, issue.id, { version: current.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } });
    expect(await service().runDueTriggers(at('2026-12-06'))).toBe(0);
    expect(await service().runDueTriggers(at('2026-12-08'))).toBe(0);
    expect((await f.runsOf(rule.id)).map(run => run.status)).toEqual(['succeeded', 'succeeded']);
  });

  it('acts on work that existed before the rule, and ignores ended work', async () => {
    const f = await fixture();
    const open = await f.create('旧的工作', { targetDate: '2026-12-11', reviewerId: f.reviewer.personId });
    const ended = await f.create('已终止的工作', { targetDate: '2026-12-11', reviewerId: f.reviewer.personId });
    const current = await work().getIssue(f.manager, ended.id);
    await work().transitionIssue(f.manager, ended.id, { version: current.rowVersion, status: 'cancelled', cancellation: { reason: 'duplicate' } });
    const rule = await f.rule({
      name: '当天提醒', trigger: { kind: 'due', basis: 'targetDate', offsetDays: 0 },
      actions: [{ kind: 'notify', roles: ['reviewer'], message: '今天到期' }],
    });
    expect(await service().runDueTriggers(at('2026-12-11'))).toBe(1);
    expect((await f.runsOf(rule.id)).map(run => run.detail)).toEqual([`${open.key}：已通知 1 人`]);
  });

  it('fires once a work item has stayed in a status for N days, counted from when it entered', async () => {
    const f = await fixture();
    const stale = await f.create('停留两天');
    const fresh = await f.create('昨天才来');
    const moved = await f.create('已换了状态');
    const entered = (await work().getIssue(f.manager, stale.id)).statusId;
    const rule = await f.rule({
      name: '停留过久', trigger: { kind: 'due', basis: 'stay', statusId: entered, offsetDays: 2 },
      actions: [{ kind: 'labels', add: ['停留过久'] }],
    });
    await runtime.db.update(issueStatusChanges).set({ createdAt: '2026-12-08T02:00:00Z' }).where(eq(issueStatusChanges.issueId, stale.id));
    await runtime.db.update(issueStatusChanges).set({ createdAt: '2026-12-09T02:00:00Z' }).where(eq(issueStatusChanges.issueId, fresh.id));
    await runtime.db.update(issueStatusChanges).set({ createdAt: '2026-12-01T02:00:00Z' }).where(eq(issueStatusChanges.issueId, moved.id));
    const stage = (await work().getIssue(f.manager, moved.id)).status;
    const other = (await work().createStatus(f.manager, f.projectId, { name: '待补充', stage, color: 'teal' })).statuses.find(status => status.name === '待补充')!;
    const current = await work().getIssue(f.manager, moved.id);
    await work().moveIssueStatus(f.manager, moved.id, { version: current.rowVersion, statusId: other.id });

    expect(await service().runDueTriggers(at('2026-12-10'))).toBe(1);
    expect((await f.runsOf(rule.id)).map(run => run.detail)).toEqual([`${stale.key}：加上 停留过久`]);
    expect(await service().runDueTriggers(at('2026-12-11'))).toBe(1);
    expect((await f.runsOf(rule.id)).at(-1)!.detail).toBe(`${fresh.key}：加上 停留过久`);
    expect(await service().runDueTriggers(at('2026-12-12'))).toBe(0);
  });

  it('holds digest reminders for the morning digest instead of notifying, once per person and moment', async () => {
    const f = await fixture();
    const rule = await f.rule({
      name: '截止提醒', trigger: { kind: 'due', basis: 'targetDate', offsetDays: -1 },
      actions: [{ kind: 'notify', roles: ['creator', 'reviewer'], message: '明天截止', digest: true }],
    });
    const first = await f.create('报表', { targetDate: '2026-12-11', reviewerId: f.reviewer.personId });
    const second = await f.create('对账', { targetDate: '2026-12-11', reviewerId: f.reviewer.personId });
    expect(await service().runDueTriggers(at('2026-12-10'))).toBe(2);
    expect(await service().runDueTriggers(at('2026-12-10', 12))).toBe(0);

    expect(await f.noticesFor(f.reviewer.personId)).toEqual([]);
    const held = await runtime.db.select().from(automationDigestItems).where(eq(automationDigestItems.automationId, rule.id));
    expect(held).toHaveLength(4);
    expect(held.filter(item => item.personId === f.reviewer.personId).map(item => item.message).sort())
      .toEqual([`截止提醒：明天截止（${first.key} 报表）`, `截止提醒：明天截止（${second.key} 对账）`].sort());
    expect((await f.runsOf(rule.id)).every(run => run.detail.endsWith('已加入 2 人的晨间摘要'))).toBe(true);
    // Both of the reviewer's reminders go into one digest message.
    const { text } = await backend.get('dailyDigest').compose(f.reviewer, '2026-12-11');
    expect(text!.match(/^提醒：$/gm)).toHaveLength(1);
    expect(text).toContain(`截止提醒：明天截止（${first.key} 报表）`);
    expect(text).toContain(`截止提醒：明天截止（${second.key} 对账）`);
  });

  it('refuses to be run by hand', async () => {
    const f = await fixture();
    const rule = await f.rule({ name: '当天', trigger: { kind: 'due', basis: 'targetDate', offsetDays: 0 }, actions: [{ kind: 'labels', add: ['到期'] }] });
    await expect(service().runNow(f.manager, rule.id)).rejects.toMatchObject({ code: 'AUTOMATION_NEEDS_ISSUE' });
  });
});

describe('field change triggers', () => {
  it('runs only when one of the watched fields changes, also in a batch', async () => {
    const f = await fixture();
    const rule = await f.rule({
      name: '优先级变化', trigger: { kind: 'field_changed', fields: ['priority'] },
      actions: [{ kind: 'labels', add: ['优先级调整'] }],
    });
    const issue = await f.create('风控接入', { priority: 'medium' });
    await drain(f.tenantId);
    let current = await work().getIssue(f.manager, issue.id);
    await commands().execute(f.manager, 'work.update_issue', { issueId: issue.id, changes: { version: current.rowVersion, title: '风控接入（一期）' } }, ui);
    // Naming the field with its current value changes nothing.
    current = await work().getIssue(f.manager, issue.id);
    await commands().execute(f.manager, 'work.update_issue', { issueId: issue.id, changes: { version: current.rowVersion, priority: 'medium' } }, ui);
    await drain(f.tenantId);
    expect(await f.runsOf(rule.id)).toEqual([]);

    current = await work().getIssue(f.manager, issue.id);
    await commands().execute(f.manager, 'work.update_issue', { issueId: issue.id, changes: { version: current.rowVersion, priority: 'urgent' } }, ui);
    await drain(f.tenantId);
    expect(await f.runsOf(rule.id)).toMatchObject([{ status: 'succeeded' }]);
    expect((await work().getIssue(f.manager, issue.id)).labels).toEqual(['优先级调整']);
    // Its own label change is a change of another field and does not trigger it again.
    expect(await f.runsOf(rule.id)).toHaveLength(1);

    const other = await f.create('退款对账', { priority: 'low' });
    await drain(f.tenantId);
    current = await work().getIssue(f.manager, other.id);
    await commands().execute(f.manager, 'work.batch_update_issues', { items: [{ issueId: other.id, version: current.rowVersion, changes: { priority: 'high' } }] }, ui);
    await drain(f.tenantId);
    expect((await work().getIssue(f.manager, other.id)).labels).toEqual(['优先级调整']);
  });
});

describe('preset rules of new projects', () => {
  it('gives a new project the two reminders, owned by its lead and not counted toward their limit; existing projects get none', async () => {
    const f = await fixture();
    expect(await runtime.db.select().from(automations).where(eq(automations.projectId, f.projectId))).toEqual([]);
    const created = await backend.get('administration').createProject(f.admin, {
      teamId: f.teamId, parentId: null, name: '新项目', description: '', leadId: f.manager.personId,
    });
    const presets = await runtime.db.select().from(automations).where(eq(automations.projectId, created.id)).orderBy(asc(automations.name));
    expect(presets.map(row => ({ name: row.name, owner: row.ownerId, preset: row.preset, enabled: row.enabled }))).toEqual([
      { name: '承诺截止前 1 天提醒处理人', owner: f.manager.personId, preset: 'committed-due-soon', enabled: true },
      { name: '超期后每 2 天提醒处理人和项目负责人', owner: f.manager.personId, preset: 'committed-overdue', enabled: true },
    ].sort((a, b) => a.name.localeCompare(b.name)));
    expect(presets.map(row => row.trigger)).toEqual(expect.arrayContaining([
      { kind: 'due', basis: 'committedDueAt', statusId: null, stage: null, offsetDays: -1, repeatEveryDays: null, skipNonWorkingDays: true },
      { kind: 'due', basis: 'committedDueAt', statusId: null, stage: null, offsetDays: 1, repeatEveryDays: 2, skipNonWorkingDays: true },
    ]));
    expect(presets.every(row => row.actions.every(action => action.kind === 'notify' && action.digest))).toBe(true);
    // The lead still has their own 20.
    const own = await service().list(f.manager);
    expect(own.map(view => view.name)).toEqual(expect.arrayContaining(presets.map(row => row.name)));
    expect(own.filter(view => view.preset).map(view => view.preset).sort()).toEqual(['committed-due-soon', 'committed-overdue']);
    for (let index = 0; index < 20; index += 1) {
      await service().create(f.manager, {
        name: `规则 ${index}`, projectId: f.projectId, trigger: { kind: 'event', types: ['work.create_issue'] }, actions: [{ kind: 'labels', add: ['新'] }],
      });
    }
    await expect(service().create(f.manager, {
      name: '第 21 条', projectId: f.projectId, trigger: { kind: 'event', types: ['work.create_issue'] }, actions: [{ kind: 'labels', add: ['新'] }],
    })).rejects.toMatchObject({ code: 'AUTOMATION_LIMIT' });
    await runtime.db.delete(automations).where(inArray(automations.id, presets.map(row => row.id)));
  });
});
