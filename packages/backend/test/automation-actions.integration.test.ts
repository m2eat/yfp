import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq } from 'drizzle-orm';
import {
  automationRuns, automations, closeRuntime, createRuntime, domainEvents, memberships, notifications, people, projects, roleGrants, teams, tenants,
  type Runtime,
} from '@yfp/database';
import { automationInputSchema, type Actor, type AutomationInput, type IssueView } from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import type { DomainEvent } from '../src/domain-events.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

let runtime: Runtime;
let backend: BackendAssembly;
const fixtureTenants = new Set<string>();
const cleanupTables = [
  'automation_runs', 'automations', 'outbound_webhook_deliveries', 'outbound_webhooks', 'domain_events', 'command_activities', 'saved_views',
  'notification_deliveries', 'notifications', 'issue_watchers', 'audit_events', 'issue_status_changes', 'issue_dependencies', 'issues',
  'project_handler_rules', 'project_statuses', 'role_grants', 'memberships', 'projects', 'people', 'teams',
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

/** A project with a manager who owns the rules, a reviewer and a tester-less workflow. */
async function fixture() {
  const tenantId = randomUUID(), teamId = randomUUID(), projectId = randomUUID();
  const manager: Actor = { tenantId, personId: randomUUID() };
  const reviewer: Actor = { tenantId, personId: randomUUID() };
  const admin: Actor = { tenantId, personId: randomUUID() };
  fixtureTenants.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '自动化动作', feishuTenantKey: `automation_actions_${tenantId}`, timezone: 'Asia/Shanghai' });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '团队' });
  await runtime.db.insert(people).values([
    { id: manager.personId, tenantId, name: '负责人' }, { id: reviewer.personId, tenantId, name: '评审员' }, { id: admin.personId, tenantId, name: '管理员' },
  ]);
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '支付' });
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
  const rule = (input: Omit<AutomationInput, 'projectId'> & { projectId?: string | null }) => service().create(manager, { projectId, ...input });
  const runsOf = (id: string) => runtime.db.select().from(automationRuns).where(eq(automationRuns.automationId, id)).orderBy(asc(automationRuns.startedAt));
  return { tenantId, projectId, manager, reviewer, admin, create, rule, runsOf };
}

const handled = new Set<number>();
/** Delivers the tenant's domain events to automations until nothing new happens, as the dispatcher would. */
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

describe('deterministic automation actions', () => {
  it('sets the reviewer of a new defect by the default handler rules, through the command bus by way of the automation', async () => {
    const f = await fixture();
    const reviewing = (await work().createStatus(f.manager, f.projectId, { name: '代码评审', stage: 'active', color: 'teal', handlerRole: 'reviewer' }))
      .statuses.find(status => status.name === '代码评审')!;
    await work().createHandlerRule(f.manager, f.projectId, { statusId: reviewing.id, kind: 'bug', personId: f.reviewer.personId });
    const rule = await f.rule({
      name: '缺陷指派评审人', trigger: { kind: 'event', types: ['work.create_issue'] }, conditions: { kinds: ['bug'] },
      actions: [{ kind: 'assign_role', role: 'reviewer', useDefaultRule: true }],
    });
    const bug = await f.create('支付回调丢失', { kind: 'bug' });
    const feature = await f.create('新增退款');
    await drain(f.tenantId);

    expect(await work().getIssue(f.manager, bug.id)).toMatchObject({ reviewerId: f.reviewer.personId });
    expect(await work().getIssue(f.manager, feature.id)).toMatchObject({ reviewerId: null });
    expect(await f.runsOf(rule.id)).toMatchObject([{ status: 'succeeded', detail: '已把评审人设为评审员' }]);
    // Recorded as the owner's command by way of the automation, and the change it made carries the chain depth.
    const activity = await work().getIssueActivity(f.manager, bug.id);
    expect(activity.commands[0]).toMatchObject({ command: 'work.update_issue', via: 'automation', actorId: f.manager.personId });
    const [changed] = await runtime.db.select().from(domainEvents).where(and(eq(domainEvents.tenantId, f.tenantId), eq(domainEvents.type, 'work.update_issue')));
    expect(changed).toMatchObject({ via: 'automation', payload: { automation: { id: rule.id, depth: 1 } } });
    // Seeing the bug again (a retried event) does nothing more.
    const [created] = await runtime.db.select().from(domainEvents).where(and(eq(domainEvents.tenantId, f.tenantId), eq(domainEvents.type, 'work.create_issue')))
      .orderBy(asc(domainEvents.id)).limit(1);
    await service().subscriber().handle(created as DomainEvent);
    expect(await f.runsOf(rule.id)).toHaveLength(1);
  });

  it('stops at a transition its gates refuse, names every reason in the run and leaves the later actions undone', async () => {
    const f = await fixture();
    const waiting = (await work().createStatus(f.manager, f.projectId, {
      name: '待验证', stage: 'backlog', color: 'amber', handlerRole: 'tester', claimable: false, entryFields: ['版本号'],
    })).statuses.find(status => status.name === '待验证')!;
    const rule = await f.rule({
      name: '新建即送验', trigger: { kind: 'event', types: ['work.create_issue'] },
      actions: [
        { kind: 'labels', add: ['待测'] },
        { kind: 'transition', statusId: waiting.id },
        { kind: 'set_field', field: 'priority', value: 'high' },
      ],
    });
    const issue = await f.create('对账');
    await drain(f.tenantId);

    const [run] = await f.runsOf(rule.id);
    expect(run).toMatchObject({ status: 'failed' });
    expect(run!.detail).toBe([
      '1. 加或去标签：加上 待测',
      '2. 流转状态：失败，未满足流转条件：进入「待验证」需要填写：版本号；进入「待验证」需要指定测试人',
      '3. 修改字段：未执行',
    ].join('\n'));
    expect(await work().getIssue(f.manager, issue.id)).toMatchObject({ labels: ['待测'], priority: 'medium', statusName: '待规划' });
    expect((await service().list(f.manager))[0]).toMatchObject({ failures: 1, enabled: true });
  });

  it('cuts off a chain of automation changes past depth 3 and records why', async () => {
    const f = await fixture();
    // Each new item makes the rule create another: without the limit this would never end.
    const rule = await f.rule({
      name: '接力', trigger: { kind: 'event', types: ['work.create_issue'] }, actions: [{ kind: 'create_issue', title: '后续 {{title}}' }],
    });
    await f.create('起点');
    await drain(f.tenantId);

    // The person's item (depth 0) → 1 → 2 → 3; the rule then stops at the item made three steps down.
    const runs = await f.runsOf(rule.id);
    expect(runs.map(run => run.status)).toEqual(['succeeded', 'succeeded', 'succeeded', 'skipped']);
    expect(runs[3]!.detail).toContain('达到上限 3 层，已停止');
    const titles = (await work().listIssues(f.manager, f.projectId)).map(issue => issue.title).sort();
    expect(titles).toEqual(['后续 后续 后续 起点', '后续 后续 起点', '后续 起点', '起点']);
    const depths = (await runtime.db.select().from(domainEvents).where(and(eq(domainEvents.tenantId, f.tenantId), eq(domainEvents.type, 'work.create_issue'))))
      .map(event => (event.payload.automation as { depth: number } | undefined)?.depth ?? 0).sort();
    expect(depths).toEqual([0, 1, 2, 3]);
  });

  it('matches a saved view with one query for the item, and skips with the reason once the view is gone', async () => {
    const f = await fixture();
    const views = backend.get('views');
    const urgent = await views.save(f.manager, {
      scope: 'project', projectId: f.projectId, name: '高优先级', source: { projectIds: [f.projectId], includeChildren: false }, query: { priority: 'high' },
    });
    const rule = await f.rule({
      name: '高优先级加标签', trigger: { kind: 'event', types: ['work.create_issue'] }, conditions: { viewId: urgent.id },
      actions: [{ kind: 'labels', add: ['关注'] }],
    });
    await expect(f.rule({ name: '无效视图', trigger: { kind: 'event', types: ['work.create_issue'] }, conditions: { viewId: randomUUID() }, actions: [{ kind: 'labels', add: ['x'] }] }))
      .rejects.toMatchObject({ code: 'AUTOMATION_VIEW_INVALID' });
    const high = await f.create('高的', { priority: 'high' });
    const low = await f.create('低的', { priority: 'low' });
    await drain(f.tenantId);
    expect((await work().getIssue(f.manager, high.id)).labels).toEqual(['关注']);
    expect((await work().getIssue(f.manager, low.id)).labels).toEqual([]);

    await views.delete(f.manager, urgent.id, { version: urgent.rowVersion });
    await f.create('又一个高的', { priority: 'high' });
    await drain(f.tenantId);
    const runs = await f.runsOf(rule.id);
    expect(runs.map(run => run.status)).toEqual(['succeeded', 'skipped']);
    expect(runs[1]!.detail).toContain('条件中的视图无法读取');
  });

  it('compares fields: equal, not equal, empty and not empty', async () => {
    const f = await fixture();
    const rule = await f.rule({
      name: '无里程碑的非低优先级', trigger: { kind: 'event', types: ['work.create_issue'] },
      conditions: { fields: [
        { field: 'milestoneId', op: 'empty' }, { field: 'priority', op: 'neq', value: 'low' }, { field: 'stage', op: 'eq', value: 'backlog' },
        { field: 'statusId', op: 'not_empty' },
      ] },
      actions: [{ kind: 'labels', add: ['待排期'] }],
    });
    await expect(f.rule({
      name: '缺值', trigger: { kind: 'event', types: ['work.create_issue'] }, conditions: { fields: [{ field: 'priority', op: 'eq' }] }, actions: [{ kind: 'labels', add: ['x'] }],
    })).rejects.toThrow('“等于”和“不等于”需要填写比较的值');
    const matching = await f.create('中优先级');
    const low = await f.create('低优先级', { priority: 'low' });
    await drain(f.tenantId);
    expect((await work().getIssue(f.manager, matching.id)).labels).toEqual(['待排期']);
    expect((await work().getIssue(f.manager, low.id)).labels).toEqual([]);
    expect(await f.runsOf(rule.id)).toHaveLength(1);
  });

  it('creates a release child item and calls an outbound webhook when a linked PR is merged', async () => {
    const f = await fixture();
    const received: Array<{ headers: IncomingHttpHeaders; body: Record<string, unknown> }> = [];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => { received.push({ headers: request.headers, body: JSON.parse(body) }); response.writeHead(204).end(); });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const savedKey = process.env.CODE_PLATFORM_ENCRYPTION_KEY;
    process.env.CODE_PLATFORM_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64url');
    try {
      const { webhook } = await backend.get('outboundWebhooks').create(f.admin, {
        name: '发布流水线', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`, eventTypes: ['none.never'],
      });
      expect(await service().webhookOptions(f.manager)).toEqual([{ id: webhook.id, name: '发布流水线' }]);
      const rule = await f.rule({
        name: 'PR 合并后建发布子项', trigger: { kind: 'event', types: ['code.pull_merged'] },
        actions: [{ kind: 'create_issue', title: '发布 {{key}} {{title}}', asChild: true }, { kind: 'webhook', webhookId: webhook.id }],
      });
      const parent = await f.create('退款接口');
      await runtime.db.insert(domainEvents).values({
        tenantId: f.tenantId, type: 'code.pull_merged', subject: { owner: 'work', type: 'issue', id: parent.id }, actorId: null, via: 'webhook', payload: { number: 7 },
      });
      await drain(f.tenantId);

      const children = await work().listChildren(f.manager, parent.id);
      expect(children).toMatchObject([{ title: `发布 ${parent.key} 退款接口`, kind: 'task', parentId: parent.id }]);
      const [run] = await f.runsOf(rule.id);
      expect(run).toMatchObject({ status: 'succeeded' });
      expect(run!.detail).toBe(`1. 新建工作项：已新建 ${children[0]!.key}「发布 ${parent.key} 退款接口」，作为 ${parent.key} 的子项\n2. 调用出站 Webhook：已调用「发布流水线」（HTTP 204）`);
      expect(received).toHaveLength(1);
      expect(received[0]!.headers['x-yfp-event']).toBe('automation.webhook');
      expect(received[0]!.headers['x-yfp-signature-256']).toMatch(/^sha256=/);
      expect(received[0]!.body).toMatchObject({ type: 'automation.webhook', automation: { id: rule.id }, issue: { id: parent.id, key: parent.key } });
    } finally {
      if (savedKey === undefined) delete process.env.CODE_PLATFORM_ENCRYPTION_KEY;
      else process.env.CODE_PLATFORM_ENCRYPTION_KEY = savedKey;
      await new Promise(resolve => server.close(resolve));
    }
  });

  it('turns a stored single action into a one-action list that behaves as before', async () => {
    const f = await fixture();
    const legacy = { kind: 'notify', roles: ['reviewer'], message: '有工作项被阻塞' };
    // Runs this migration's statements on a session-local table shaped as before, so the shared table is left alone.
    const client = await runtime.pool.connect();
    let migrated: unknown;
    try {
      await client.query('create temp table automations (id uuid primary key, action jsonb not null)');
      await client.query('insert into automations values ($1, $2::jsonb)', [randomUUID(), JSON.stringify(legacy)]);
      const migration = await readFile(new URL('../../database/migrations/0100_f1_1_automation_actions.sql', import.meta.url), 'utf8');
      for (const statement of migration.split('--> statement-breakpoint').filter(part => part.includes('"automations"'))) await client.query(statement);
      migrated = (await client.query('select actions from automations')).rows[0].actions;
      expect((await client.query(`select column_name from information_schema.columns where table_name = 'automations' and table_schema like 'pg_temp%'`)).rows)
        .toEqual([{ column_name: 'id' }, { column_name: 'actions' }]);
    } finally {
      await client.query('drop table if exists pg_temp.automations');
      client.release();
    }
    expect(migrated).toEqual([legacy]);

    const [row] = await runtime.db.insert(automations).values({
      tenantId: f.tenantId, ownerId: f.manager.personId, name: '阻塞通知评审人', projectId: f.projectId,
      trigger: { kind: 'event', types: ['work.issue_blocked'] },
      // Conditions stored before view and field conditions existed.
      conditions: { labels: [], priorities: [] } as never,
      actions: migrated as never,
    }).returning();
    const issue = await f.create('被阻塞的', { reviewerId: f.reviewer.personId });
    await service().subscriber().handle({
      id: Math.floor(Math.random() * 1e9), txid: 0, tenantId: f.tenantId, type: 'work.issue_blocked', subject: { owner: 'work', type: 'issue', id: issue.id },
      actorId: null, via: 'system', payload: {}, occurredAt: new Date().toISOString(),
    });
    expect(await f.runsOf(row!.id)).toMatchObject([{ status: 'succeeded', detail: '已通知 1 人' }]);
    const sent = await runtime.db.select({ personId: notifications.personId }).from(notifications)
      .where(and(eq(notifications.tenantId, f.tenantId), eq(notifications.kind, 'automation_notice')));
    expect(sent).toEqual([{ personId: f.reviewer.personId }]);
    expect((await service().list(f.manager)).find(view => view.id === row!.id)).toMatchObject({
      actions: [legacy], conditions: { labels: [], priorities: [], kinds: [], severities: [], viewId: null, fields: [] },
    });
    // Earlier clients may still send one `action`; it is saved as a list.
    const saved = await service().create(f.manager, { name: '旧客户端', trigger: { kind: 'event', types: ['work.issue_blocked'] }, action: { kind: 'notify', roles: ['assignee'], message: 'm' } });
    // Notices sent straight away unless asked to wait for the morning digest (F1.2).
    expect(saved.actions).toEqual([{ kind: 'notify', roles: ['assignee'], message: 'm', digest: false }]);
  });

  it('lets a scheduled rule only create work, call webhooks or run the Agent, and runs it by hand', async () => {
    const f = await fixture();
    const schedule = { kind: 'schedule' as const, time: '09:00', weekdays: [1, 2, 3, 4, 5] };
    for (const action of [
      { kind: 'labels' as const, add: ['周会'] }, { kind: 'set_field' as const, field: 'priority' as const, value: 'high' as const },
      { kind: 'create_issue' as const, title: '子项', asChild: true },
    ]) {
      expect(automationInputSchema.safeParse({ name: '定时', projectId: f.projectId, trigger: schedule, actions: [action] }).success).toBe(false);
      await expect(f.rule({ name: '定时', trigger: schedule, actions: [action] })).rejects.toThrow(/第 1 个动作/);
    }
    await expect(f.rule({ name: '无项目', projectId: null, trigger: schedule, actions: [{ kind: 'create_issue', title: '周会纪要' }] }))
      .rejects.toThrow('定时新建工作项需要选择项目范围');
    await expect(f.rule({ name: 'Agent 不在最后', trigger: schedule, actions: [{ kind: 'agent', prompt: '梳理' }, { kind: 'create_issue', title: '周会纪要' }] }))
      .rejects.toThrow('“让 Agent 执行”最多一个，且须放在最后');

    const weekly = await f.rule({ name: '每周建周会', trigger: schedule, actions: [{ kind: 'create_issue', title: '周会纪要', issueKind: 'task', labels: ['周会'] }] });
    const ran = await service().runNow(f.manager, weekly.id);
    expect(ran.runs[0]).toMatchObject({ trigger: 'manual', status: 'succeeded', detail: expect.stringMatching(/^已新建 .+「周会纪要」$/) });
    const created = (await work().listIssues(f.manager, f.projectId)).find(issue => issue.title === '周会纪要');
    expect(created).toMatchObject({ labels: ['周会'], kind: 'task' });

    const onEvent = await f.rule({ name: '事件规则', trigger: { kind: 'event', types: ['work.create_issue'] }, actions: [{ kind: 'labels', add: ['x'] }] });
    await expect(service().runNow(f.manager, onEvent.id)).rejects.toMatchObject({ code: 'AUTOMATION_NEEDS_EVENT' });
  });
});
