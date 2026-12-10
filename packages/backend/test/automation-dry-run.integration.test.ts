import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq } from 'drizzle-orm';
import {
  automationRuns, automations, closeRuntime, createRuntime, domainEvents, issues, memberships, people, projects, roleGrants, teams, tenants, type Runtime,
} from '@yfp/database';
import type { Actor, AutomationDryRunStep, AutomationInput, AutomationRunStep, IssueView } from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import type { DomainEvent } from '../src/domain-events.js';
import { automationAgentTools } from '../src/agent-automations.js';
import type { AgentToolContext } from '../src/agent-contributions.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

let runtime: Runtime;
let backend: BackendAssembly;
const fixtureTenants = new Set<string>();
const cleanupTables = [
  'automation_digest_items', 'automation_due_firings', 'automation_runs', 'automations', 'outbound_webhook_deliveries', 'outbound_webhooks', 'domain_events',
  'command_activities', 'saved_views', 'notification_deliveries', 'notifications', 'issue_watchers', 'audit_events', 'issue_status_changes',
  'issue_dependencies', 'issues', 'project_labels', 'project_stage_settings', 'project_handler_rules', 'project_statuses', 'role_grants', 'memberships',
  'projects', 'people', 'teams',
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
  const outsider: Actor = { tenantId, personId: randomUUID() };
  fixtureTenants.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '试运行', feishuTenantKey: `automation_dry_run_${tenantId}`, timezone: 'Asia/Shanghai' });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '团队' });
  await runtime.db.insert(people).values([
    { id: manager.personId, tenantId, name: '负责人' }, { id: reviewer.personId, tenantId, name: '评审员' }, { id: admin.personId, tenantId, name: '管理员' },
    { id: outsider.personId, tenantId, name: '局外人' },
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
  const rename = async (issueId: string, title: string) => {
    const current = await work().getIssue(manager, issueId);
    await commands().execute(manager, 'work.update_issue', { issueId, changes: { version: current.rowVersion, title } }, ui);
  };
  const rule = (input: Omit<AutomationInput, 'projectId'> & { projectId?: string | null }) => service().create(manager, { projectId, ...input });
  const runsOf = (id: string) => runtime.db.select().from(automationRuns).where(eq(automationRuns.automationId, id)).orderBy(asc(automationRuns.startedAt));
  return { tenantId, teamId, projectId, manager, reviewer, admin, outsider, create, rename, rule, runsOf };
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

/** What a dry run and a real run must agree on, step by step. */
const shape = (steps: Array<AutomationRunStep | AutomationDryRunStep>, skipIssueOf: string[] = []) => steps.map(step => ({
  index: step.index, kind: step.kind, result: step.result, issueId: skipIssueOf.includes(step.kind) ? 'n/a' : step.issue?.id ?? null,
  blockers: step.blockers.map(blocker => blocker.code),
}));

/** Rows per table for the tenant, for proving a dry run wrote nothing. */
const counted = [
  'issues', 'project_labels', 'issue_status_changes', 'audit_events', 'command_activities', 'domain_events', 'notifications', 'automation_runs',
  'automation_due_firings', 'automation_digest_items', 'outbound_webhook_deliveries', 'agent_sessions', 'runs', 'module_invocations',
];
async function rowCounts(tenantId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of counted) counts[table] = Number((await runtime.pool.query(`select count(*)::int as n from ${table} where tenant_id=$1`, [tenantId])).rows[0].n);
  return counts;
}

describe('automation dry run', () => {
  it('predicts the same steps a real run then takes, stopping at a gate with every reason', async () => {
    const f = await fixture();
    const waiting = (await work().createStatus(f.manager, f.projectId, {
      name: '待验证', stage: 'backlog', color: 'amber', handlerRole: 'tester', claimable: false, entryFields: ['版本号'],
    })).statuses.find(status => status.name === '待验证')!;
    const issue = await f.create('对账');
    const rule = await f.rule({
      name: '改标题后送验', trigger: { kind: 'field_changed', fields: ['title'] },
      actions: [
        { kind: 'labels', add: ['待测'] },
        { kind: 'assign_role', role: 'reviewer', personId: f.reviewer.personId },
        { kind: 'transition', statusId: waiting.id },
        { kind: 'set_field', field: 'priority', value: 'high' },
      ],
    });

    const dry = await service().dryRun(f.manager, rule.id, { issueId: issue.id });
    expect(dry).toMatchObject({ verdict: 'fail', conditionsMet: true, eligibility: { ok: true }, trigger: { applies: true }, owner: { name: '负责人' } });
    expect(dry.steps.map(step => step.result)).toEqual(['ok', 'ok', 'failed', 'skipped']);
    expect(dry.steps[0]!.changes).toEqual([{ label: '标签', from: null, to: '待测' }]);
    expect(dry.steps[1]!.changes).toEqual([{ label: '评审人', from: null, to: '评审员' }]);
    expect(dry.steps[2]!.blockers.map(blocker => blocker.code)).toEqual(['HANDOFF_FIELDS_REQUIRED', 'HANDLER_REQUIRED']);
    expect(dry.steps[2]!.reason).toBe('未满足流转条件：进入「待验证」需要填写：版本号；进入「待验证」需要指定测试人');
    expect(dry.steps[3]!.reason).toBe('前面的动作预计失败，不会执行');
    expect(dry.summary).toContain('第 3 步「流转状态」预计失败');
    // Nothing changed.
    expect(await work().getIssue(f.manager, issue.id)).toMatchObject({ labels: [], reviewerId: null, priority: 'medium' });
    expect(await f.runsOf(rule.id)).toEqual([]);

    await f.rename(issue.id, '对账（改）');
    await drain(f.tenantId);
    const [run] = await f.runsOf(rule.id);
    expect(run).toMatchObject({ status: 'failed' });
    expect(shape(run!.steps)).toEqual(shape(dry.steps));
    expect(run!.steps.map(step => step.reason)).toEqual([
      '加上 待测', '已把评审人设为评审员', '未满足流转条件：进入「待验证」需要填写：版本号；进入「待验证」需要指定测试人', '前面的动作失败，未执行',
    ]);
    // The text record stays for older clients.
    expect(run!.detail).toContain('3. 流转状态：失败，未满足流转条件');
    // The runs page carries the steps.
    expect((await service().runs(f.manager, rule.id, {})).items[0]!.steps).toEqual(run!.steps);
  });

  it('agrees with a successful run, including the item a step creates, and sees what is already done afterwards', async () => {
    const f = await fixture();
    const issue = await f.create('退款');
    const rule = await f.rule({
      name: '改标题后跟进', trigger: { kind: 'field_changed', fields: ['title'] },
      actions: [
        { kind: 'set_field', field: 'priority', value: 'high' },
        { kind: 'labels', add: ['跟进'] },
        { kind: 'create_issue', title: '复核 {{key}}', asChild: true },
      ],
    });
    const dry = await service().dryRun(f.manager, rule.id, { issueId: issue.id });
    expect(dry.verdict).toBe('run');
    expect(dry.steps[0]!.changes).toEqual([{ label: '优先级', from: '中', to: '高' }]);
    expect(dry.steps[2]).toMatchObject({ result: 'ok', issue: null, changes: [{ label: '新建工作项', from: null, to: `任务「复核 ${issue.key}」` }] });

    await f.rename(issue.id, '退款（改）');
    await drain(f.tenantId);
    const [run] = await f.runsOf(rule.id);
    expect(run).toMatchObject({ status: 'succeeded' });
    expect(shape(run!.steps, ['create_issue'])).toEqual(shape(dry.steps, ['create_issue']));
    const [child] = await work().listChildren(f.manager, issue.id);
    // The step names the item it created, for jumping to it.
    expect(run!.steps[2]!.issue).toEqual({ id: child!.id, key: child!.key });

    const again = await service().dryRun(f.manager, rule.id, { issueId: issue.id });
    expect(again.steps.slice(0, 2).map(step => step.reason)).toEqual(['优先级已是目标值，无需改动', '标签已符合，无需改动']);
  });

  it('writes nothing and sends nothing: no rows anywhere, no webhook call, no notice, no Agent run', async () => {
    const f = await fixture();
    const received: unknown[] = [];
    const server = createServer((request, response) => { received.push(request.url); response.writeHead(204).end(); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const savedKey = process.env.CODE_PLATFORM_ENCRYPTION_KEY;
    process.env.CODE_PLATFORM_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64url');
    try {
      const { webhook } = await backend.get('outboundWebhooks').create(f.admin, {
        name: '流水线', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`, eventTypes: ['none.never'],
      });
      const issue = await f.create('支付回调', { reviewerId: f.reviewer.personId });
      await runtime.db.update(issues).set({ committedDueAt: '2026-12-14T09:00:00+08:00' }).where(eq(issues.id, issue.id));
      const rule = await f.rule({
        name: '全都来一遍', trigger: { kind: 'field_changed', fields: ['title'] },
        actions: [
          // A label not in the library yet: checking it adds it to the library, which the dry run must roll back.
          { kind: 'labels', add: ['从未出现过的标签'] },
          { kind: 'notify', roles: ['reviewer'], message: '看一下' },
          { kind: 'webhook', webhookId: webhook.id },
          { kind: 'create_issue', title: '子项', asChild: true },
          { kind: 'agent', prompt: '总结这条工作项的进展并给出下一步建议' },
        ],
      });
      const reminder = await f.rule({
        name: '截止前提醒', trigger: { kind: 'due', basis: 'committedDueAt', offsetDays: -1, skipNonWorkingDays: true },
        actions: [{ kind: 'notify', roles: ['reviewer'], message: '快到期了', digest: true }],
        // Off, so other files' hourly scans leave it alone; the dry run says so but still judges it.
        enabled: false,
      });
      const before = await rowCounts(f.tenantId);

      const dry = await service().dryRun(f.manager, rule.id, { issueId: issue.id });
      expect(dry.verdict).toBe('run');
      expect(dry.steps[1]).toMatchObject({ result: 'ok', reason: '将通知 1 人', recipients: [{ id: f.reviewer.personId, name: '评审员', reachable: true }] });
      expect(dry.steps[2]).toMatchObject({ result: 'ok', webhook: { name: '流水线', host: `127.0.0.1:${(server.address() as AddressInfo).port}` } });
      expect(dry.steps[4]).toMatchObject({ result: 'ok', prompt: '总结这条工作项的进展并给出下一步建议' });
      // A work-item time trigger: the date it counts from and the next day it comes due (Monday's deadline, Friday before).
      const due = await service().dryRun(f.manager, reminder.id, { issueId: issue.id }, at('2026-12-10'));
      expect(due.trigger).toMatchObject({ applies: true, basisDate: '2026-12-14', nextDate: '2026-12-11' });
      expect(due).toMatchObject({ verdict: 'skip', limits: ['规则未启用，启用后才会运行'] });
      expect(due.steps[0]).toMatchObject({ result: 'ok', reason: '将加入 1 人的晨间摘要' });
      // A draft never saved, tried from the editor.
      const draft = await service().dryRun(f.manager, null, {
        issueId: issue.id, automation: { name: '草稿', projectId: f.projectId, trigger: { kind: 'event', types: ['work.issue_blocked'] }, actions: [{ kind: 'labels', add: ['草稿标签'] }] },
      });
      expect(draft).toMatchObject({ automationId: null, verdict: 'run', steps: [{ result: 'ok', changes: [{ label: '标签', from: null, to: '草稿标签' }] }] });

      expect(await rowCounts(f.tenantId)).toEqual(before);
      expect(received).toEqual([]);
      expect(await runtime.db.select().from(automations).where(eq(automations.tenantId, f.tenantId))).toHaveLength(2);
    } finally {
      if (savedKey === undefined) delete process.env.CODE_PLATFORM_ENCRYPTION_KEY;
      else process.env.CODE_PLATFORM_ENCRYPTION_KEY = savedKey;
      await new Promise(resolve => server.close(resolve));
    }
  });

  it('names each condition that does not hold, and the people who could not see the item', async () => {
    const f = await fixture();
    const issue = await f.create('导出', { labels: ['紧急'] });
    const rule = await f.rule({
      name: '高优先级紧急项', trigger: { kind: 'event', types: ['work.update_issue'] },
      conditions: { labels: ['紧急'], priorities: ['high'], fields: [{ field: 'milestoneId', op: 'not_empty' }, { field: 'stage', op: 'eq', value: 'backlog' }] },
      actions: [{ kind: 'notify', roles: ['assignee'], message: '注意' }],
    });
    const dry = await service().dryRun(f.manager, rule.id, { issueId: issue.id });
    expect(dry.verdict).toBe('skip');
    expect(dry.conditionsMet).toBe(false);
    expect(dry.conditions.map(check => [check.label, check.met])).toEqual([
      ['项目范围：支付', true], ['标签含任一：紧急', true], ['优先级为：高', false], ['里程碑不为空', false], ['阶段等于 待规划', true],
    ]);
    expect(dry.conditions.find(check => check.label === '优先级为：高')!.detail).toBe('工作项优先级：中');
    expect(dry.summary).toBe('不会运行：条件不满足：优先级为：高；里程碑不为空。下面是条件满足时各动作的预期结果');

    // The caller must be able to read the work item, and only the owner may try a saved rule.
    await expect(service().dryRun(f.outsider, null, {
      issueId: issue.id, automation: { name: 'x', trigger: { kind: 'event', types: ['work.update_issue'] }, actions: [{ kind: 'labels', add: ['x'] }] },
    })).rejects.toMatchObject({ status: 403 });
    await expect(service().dryRun(f.reviewer, rule.id, { issueId: issue.id })).rejects.toMatchObject({ code: 'AUTOMATION_NOT_FOUND' });
    await expect(service().dryRun(f.manager, rule.id, {})).rejects.toMatchObject({ code: 'AUTOMATION_DRY_RUN_ISSUE_REQUIRED' });
  });
});

describe('agent_explain_automation', () => {
  const explainTool = () => automationAgentTools(service(), commands()).find(tool => tool.name === 'agent_explain_automation')!;
  const call = (actor: Actor, input: unknown) => explainTool().execute({ actor, checkpoint: async () => {} } as unknown as AgentToolContext, input) as Promise<{
    reasons: Array<{ code: string; message: string }>; recentRuns: Array<{ status: string }>; dryRun: { verdict: string } | null;
  }>;

  it('says why a rule failed (its run and the gate), why it did not fire for an item, and that a paused rule is paused', async () => {
    const f = await fixture();
    const personal = { owner: 'identity', type: 'personal', contractVersion: 1, data: {} };
    expect((await backend.agentRegistry.snapshot(f.manager, personal)).tools.map(tool => tool.name)).toContain('agent_explain_automation');
    const waiting = (await work().createStatus(f.manager, f.projectId, {
      name: '待验证', stage: 'backlog', color: 'amber', handlerRole: 'tester', claimable: false, entryFields: ['版本号'],
    })).statuses.find(status => status.name === '待验证')!;
    const rule = await f.rule({
      name: '改标题后送验', trigger: { kind: 'field_changed', fields: ['title'] }, conditions: { kinds: ['feature'] },
      actions: [{ kind: 'transition', statusId: waiting.id }],
    });
    const task = await f.create('对账');
    await f.rename(task.id, '对账（改）');
    await drain(f.tenantId);

    const failed = await call(f.manager, { automationId: rule.id, issueId: task.id });
    expect(failed.recentRuns).toMatchObject([{ status: 'failed' }]);
    expect(failed.reasons.map(reason => reason.code)).toEqual([
      'last_run_failed', 'blocker:HANDOFF_FIELDS_REQUIRED', 'blocker:HANDLER_REQUIRED', 'step_would_fail',
    ]);
    expect(failed.reasons[0]!.message).toContain('第 1 步「流转状态」失败');

    const bug = await f.create('崩溃', { kind: 'bug' });
    const notFired = await call(f.manager, { automationId: rule.id, issueId: bug.id });
    // Runs about other items do not count for this one.
    expect(notFired.recentRuns).toEqual([]);
    expect(notFired.reasons).toContainEqual({ code: 'condition_not_met', message: '条件不满足：类型为：需求（工作项类型：缺陷）' });

    await runtime.db.update(automations).set({ enabled: false, pausedReason: '所有者已无权访问该项目，已自动暂停' }).where(eq(automations.id, rule.id));
    const paused = await call(f.manager, { automationId: rule.id });
    expect(paused.reasons[0]).toMatchObject({ code: 'paused', message: expect.stringContaining('所有者已无权访问该项目') });
    expect(paused.dryRun).toBeNull();
    // Someone else's rule is not theirs to explain.
    await expect(call(f.reviewer, { automationId: rule.id })).rejects.toMatchObject({ code: 'AUTOMATION_NOT_FOUND' });
  });
});

describe('preset rules owned by someone who can run them', () => {
  it('gives the preset rules to the creator when the named lead cannot reach the new project, and to the lead when they can', async () => {
    const f = await fixture();
    const administration = backend.get('administration');
    const ownersOf = async (projectId: string) => (await runtime.db.select().from(automations).where(eq(automations.projectId, projectId))).map(row => row.ownerId);
    // Naming a lead grants them nothing: the admin who created it is its only manager, so the admin owns the reminders.
    const elsewhere = await administration.createProject(f.admin, { teamId: f.teamId, parentId: null, name: '外部负责人', description: '', leadId: f.reviewer.personId });
    expect(await ownersOf(elsewhere.id)).toEqual([f.admin.personId, f.admin.personId]);
    await expect(work().requireProject(f.reviewer, elsewhere.id)).rejects.toMatchObject({ status: 403 });
    // The creator leading it themselves.
    const own = await administration.createProject(f.admin, { teamId: f.teamId, parentId: null, name: '自己负责', description: '' });
    expect(await ownersOf(own.id)).toEqual([f.admin.personId, f.admin.personId]);
    // A lead who manages the parent project for its children reaches the new child project.
    await runtime.db.update(roleGrants).set({ roleKey: 'work.project-manager', includeDescendants: true })
      .where(and(eq(roleGrants.tenantId, f.tenantId), eq(roleGrants.personId, f.reviewer.personId), eq(roleGrants.resourceId, f.projectId)));
    const child = await administration.createProject(f.manager, { teamId: f.teamId, parentId: f.projectId, name: '子项目', description: '', leadId: f.reviewer.personId });
    expect(await ownersOf(child.id)).toEqual([f.reviewer.personId, f.reviewer.personId]);
  });

  it('pauses a rule whose owner lost the project, and lets the owner turn it back on once they have it again', async () => {
    const f = await fixture();
    const issue = await f.create('到期项');
    await runtime.db.update(issues).set({ committedDueAt: '2026-12-14T09:00:00+08:00' }).where(eq(issues.id, issue.id));
    const rule = await f.rule({
      name: '截止前提醒', trigger: { kind: 'due', basis: 'committedDueAt', offsetDays: -1, skipNonWorkingDays: true },
      actions: [{ kind: 'notify', roles: ['handler'], message: '快到期了', digest: true }], enabled: false,
    });
    await runtime.db.update(automations).set({ preset: 'committed-due-soon' }).where(eq(automations.id, rule.id));
    // They still manage another project, so they keep the right to own automations; only this project is gone.
    const otherProject = randomUUID();
    await runtime.db.insert(projects).values({ id: otherProject, tenantId: f.tenantId, teamId: f.teamId, name: '另一个' });
    await runtime.db.insert(roleGrants).values(projectGrant(f.tenantId, f.manager.personId, otherProject, 'manager'));
    const lost = and(eq(roleGrants.tenantId, f.tenantId), eq(roleGrants.personId, f.manager.personId), eq(roleGrants.resourceId, f.projectId));
    const grants = await runtime.db.select().from(roleGrants).where(lost);
    await runtime.db.delete(roleGrants).where(lost);
    // The dry run already says so.
    expect((await service().dryRun(f.manager, rule.id, { issueId: issue.id }).catch(error => error))).toMatchObject({ status: 403 });

    // The hourly scan, for this rule only (other test files' rules are left alone).
    const [row] = await runtime.db.select().from(automations).where(eq(automations.id, rule.id));
    await (service() as unknown as { fireDue(row: unknown, now: Date, timeZone: string): Promise<number> }).fireDue(row, at('2026-12-11'), 'Asia/Shanghai');
    const [paused] = await service().list(f.manager);
    expect(paused).toMatchObject({ enabled: false, pausedReason: '所有者已无权访问该项目，已自动暂停', preset: 'committed-due-soon' });
    const toggle = (view: typeof paused) => service().update(f.manager, view!.id, {
      version: view!.version, automation: { name: view!.name, projectId: view!.projectId, trigger: view!.trigger, conditions: view!.conditions, actions: view!.actions, enabled: true },
    });
    // Still without the project, turning it on is refused with the reason.
    await expect(toggle(paused)).rejects.toMatchObject({ status: 403 });

    await runtime.db.insert(roleGrants).values(grants.map(({ id: _id, ...grant }) => grant));
    const resumed = await toggle(paused);
    expect(resumed).toMatchObject({ enabled: true, pausedReason: null, failures: 0, preset: 'committed-due-soon' });
  });
});
