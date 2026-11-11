import { randomUUID } from 'node:crypto';
import {
  automationAdminActionSchema,
  automationInputSchema,
  automationRunQuerySchema,
  automationUpdateInputSchema,
  isTimedTrigger,
  type Actor,
  type AdminAutomationView,
  type AutomationRunPage,
  type AutomationRunView,
  type AutomationUsageView,
  type AssistantScopeInput,
  type AutomationInput,
  type AutomationTrigger,
  type AutomationView,
} from '@yfp/contracts';
import { agentRunLinks, agentSessions, auditEvents, automationRuns, automations, issues, people, projects, runs, tenants, type Runtime } from '@yfp/database';
import { and, desc, eq, gte, inArray, lt, lte, or, sql } from 'drizzle-orm';
import type { AccessService } from './access.js';
import type { AgentPolicyService } from './agent-policy.js';
import type { AgentService, SettledRun } from './agent.js';
import type { DomainEvent, DomainEventSubscriber } from './domain-events.js';
import { automationNotificationSource } from './automation-notifications.js';
import type { NotificationService } from './notifications.js';
import { assertTimedTrigger, nextTriggerRun } from './automation-schedule.js';
import { DomainError } from './errors.js';
import { hasOrganizationAdmin } from './grants.js';
import { resolveRecipients } from './recipients.js';
import { tenantTransaction } from './tenant-transaction.js';
import type { WorkService } from './work.js';

/** Per-person and per-automation limits that keep rules from flooding people or budgets. */
const MAX_PER_OWNER = 20;
const MAX_RUNS_PER_DAY = 50;
const MAX_FAILURES = 5;
const RUN_PAGE_SIZE = 20;
/** Due rules handled per minute; any left over run on the next wake. */
const DUE_BATCH = 100;
const USAGE_DAYS = 30;
/** Notices sent by automations; never a trigger themselves, so rules cannot feed each other in a loop. */
const AUTOMATION_NOTICE = 'work.automation_notice';

type Row = typeof automations.$inferSelect;

export { nextScheduledRun } from './automation-schedule.js';

function eventMatches(types: string[], type: string): boolean {
  return types.some(pattern => pattern.endsWith('*') ? type.startsWith(pattern.slice(0, -1)) : pattern === type);
}

export type AutomationDependencies = {
  work: WorkService;
  agent: AgentService;
  access: AccessService;
  agentPolicy: AgentPolicyService;
  notifications: Pick<NotificationService, 'enqueueEvent'>;
};

/**
 * Automations run as the person who made them: scheduled Agent tasks, and notifications or Agent tasks triggered by
 * domain events. Everything they do goes through the same permission, policy and confirmation rules as the owner.
 */
export class AutomationService {
  constructor(private readonly runtime: Runtime, private readonly deps: AutomationDependencies) {}

  subscriber(): DomainEventSubscriber {
    return { name: 'automations', types: ['*'], handle: event => this.onEvent(event) };
  }

  async list(actor: Actor): Promise<AutomationView[]> {
    const rows = await this.runtime.db.select().from(automations)
      .where(and(eq(automations.tenantId, actor.tenantId), eq(automations.ownerId, actor.personId)))
      .orderBy(automations.createdAt);
    const usage = await this.usage(rows.map(row => row.id));
    return Promise.all(rows.map(row => this.view(row, usage)));
  }

  async create(actor: Actor, input: AutomationInput): Promise<AutomationView> {
    const { parsed, nextRunAt } = await this.check(actor, input);
    const [row] = await this.runtime.db.insert(automations).values({
      tenantId: actor.tenantId, ownerId: actor.personId, name: parsed.name, projectId: parsed.projectId,
      trigger: parsed.trigger, conditions: parsed.conditions, action: parsed.action, enabled: parsed.enabled,
      nextRunAt,
    }).returning();
    return this.view(row!);
  }

  /** Everything `create` checks, without saving: for previews the person confirms, such as one the Agent prepared. */
  async check(actor: Actor, input: AutomationInput): Promise<{ parsed: ReturnType<typeof automationInputSchema.parse>; nextRunAt: string | null; timeZone: string }> {
    const parsed = automationInputSchema.parse(input);
    await this.assertAllowed(actor, parsed);
    const [{ count }] = await this.runtime.db.select({ count: sql<number>`count(*)` }).from(automations)
      .where(and(eq(automations.tenantId, actor.tenantId), eq(automations.ownerId, actor.personId))) as [{ count: number }];
    if (Number(count) >= MAX_PER_OWNER) throw new DomainError(409, 'AUTOMATION_LIMIT', `每人最多 ${MAX_PER_OWNER} 条自动化`);
    return { parsed, nextRunAt: await this.nextRun(actor.tenantId, parsed.trigger, parsed.enabled), timeZone: await this.timeZone(actor.tenantId) };
  }

  /** Whether the person may create automations at all (role capability and an active account). */
  async canCreate(actor: Actor): Promise<boolean> {
    const [person] = await this.runtime.db.select({ active: people.active }).from(people).where(and(eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId)));
    return Boolean(person?.active) && await this.deps.access.hasCapability(actor, 'automation.create');
  }

  async timeZone(tenantId: string): Promise<string> {
    const [tenant] = await this.runtime.db.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId));
    return tenant?.timezone ?? 'Asia/Shanghai';
  }

  async update(actor: Actor, id: string, input: unknown): Promise<AutomationView> {
    const { version, automation } = automationUpdateInputSchema.parse(input);
    await this.assertAllowed(actor, automation);
    const [current] = await this.runtime.db.select({ lockedBy: automations.lockedBy, pausedReason: automations.pausedReason }).from(automations)
      .where(and(eq(automations.tenantId, actor.tenantId), eq(automations.id, id), eq(automations.ownerId, actor.personId)));
    if (current?.lockedBy && automation.enabled) throw new DomainError(409, 'AUTOMATION_LOCKED', '该自动化已被管理员停用，需管理员解除后才能启用');
    const [row] = await this.runtime.db.update(automations).set({
      name: automation.name, projectId: automation.projectId, trigger: automation.trigger, conditions: automation.conditions,
      action: automation.action, enabled: automation.enabled, pausedReason: current?.lockedBy ? current.pausedReason : null, failures: 0,
      nextRunAt: await this.nextRun(actor.tenantId, automation.trigger, automation.enabled),
      rowVersion: sql`${automations.rowVersion} + 1`,
    }).where(and(
      eq(automations.tenantId, actor.tenantId), eq(automations.id, id), eq(automations.ownerId, actor.personId), eq(automations.rowVersion, version),
    )).returning();
    if (!row) throw new DomainError(409, 'AUTOMATION_VERSION_CONFLICT', '自动化不存在或已被修改，请刷新后重试');
    return this.view(row);
  }

  async remove(actor: Actor, id: string): Promise<void> {
    await this.runtime.db.delete(automations)
      .where(and(eq(automations.tenantId, actor.tenantId), eq(automations.id, id), eq(automations.ownerId, actor.personId)));
  }

  /** Runs a scheduled automation now (event automations need an event). */
  async runNow(actor: Actor, id: string): Promise<AutomationView> {
    const [row] = await this.runtime.db.select().from(automations)
      .where(and(eq(automations.tenantId, actor.tenantId), eq(automations.id, id), eq(automations.ownerId, actor.personId)));
    if (!row) throw new DomainError(404, 'AUTOMATION_NOT_FOUND', '自动化不存在');
    if (row.action.kind !== 'agent') throw new DomainError(409, 'AUTOMATION_NEEDS_EVENT', '按角色通知需由工作项事件触发，不能手动运行');
    if (row.lockedBy) throw new DomainError(409, 'AUTOMATION_LOCKED', '该自动化已被管理员停用，不能运行');
    const reason = await this.ineligibility(actor, row);
    if (reason) throw new DomainError(403, 'AUTOMATION_OWNER_INELIGIBLE', reason);
    const overBudget = await this.budgetReached(row);
    if (overBudget) throw new DomainError(409, 'AUTOMATION_BUDGET_REACHED', `${overBudget}，调高上限或等较早的运行移出 30 天后再试`);
    await this.execute(row, 'manual', null);
    return this.view((await this.runtime.db.select().from(automations).where(eq(automations.id, id)))[0]!);
  }

  /**
   * Agent run listener: an automation's Agent task only succeeds or fails once its run settles, and only then counts
   * toward the failure limit. Idempotent, because a retried run job notifies again.
   */
  readonly onRunSettled = async (run: SettledRun): Promise<void> => {
    const detail = run.status === 'succeeded'
      ? `Agent 已完成${run.resultText?.trim() ? `：${run.resultText.trim()}` : ''}`
      : run.status === 'failed' ? `Agent 运行失败：${run.error ?? '未知原因'}` : 'Agent 运行已取消';
    const [settled] = await this.runtime.db.update(automationRuns).set({ status: run.status, detail: detail.slice(0, 2000) })
      .where(and(eq(automationRuns.tenantId, run.tenantId), eq(automationRuns.runId, run.id), eq(automationRuns.status, 'running')))
      .returning({ automationId: automationRuns.automationId });
    if (!settled) return;
    if (run.status === 'succeeded') {
      await this.runtime.db.update(automations).set({ failures: 0 }).where(eq(automations.id, settled.automationId));
    } else if (run.status === 'failed') {
      await this.recordFailure(settled.automationId, run.error ?? '未知原因');
    }
  };

  /** Settles automation runs whose Agent run ended without notifying listeners, e.g. when its job was given up. */
  private async reconcileAgentRuns(): Promise<void> {
    const ended = await this.runtime.db.select({
      id: runs.id, tenantId: runs.tenantId, actorId: runs.actorId, status: runs.status, resultText: runs.resultText, error: runs.error,
    }).from(automationRuns).innerJoin(runs, and(eq(runs.tenantId, automationRuns.tenantId), eq(runs.id, automationRuns.runId)))
      .where(and(eq(automationRuns.status, 'running'), inArray(runs.status, ['succeeded', 'failed', 'cancelled']))).limit(100);
    for (const run of ended) await this.onRunSettled({ ...run, status: run.status as SettledRun['status'] });
  }

  /** Runs scheduled automations whose time has come and moves each to its next time. */
  async runDue(now = new Date()): Promise<number> {
    await this.reconcileAgentRuns();
    // Oldest first, so rules left over from a busy minute are not starved by newer ones.
    const due = await this.runtime.db.select().from(automations).where(and(
      eq(automations.enabled, true), lte(automations.nextRunAt, now.toISOString()),
    )).orderBy(automations.nextRunAt, automations.id).limit(DUE_BATCH);
    let ran = 0;
    const errors: string[] = [];
    // One rule's unexpected error must not keep the rest of the minute's rules from running.
    for (const row of due) {
      try {
        if (await this.runScheduled(row, now)) ran += 1;
      } catch (error) {
        errors.push(`「${row.name}」${error instanceof Error ? error.message : String(error)}`);
      }
    }
    // The wake still fails, so the scheduled-jobs page shows it, but only after every rule has had its turn.
    if (errors.length > 0) throw new Error(`${errors.length} 条到期规则出错：${errors.slice(0, 3).join('；')}`.slice(0, 1000));
    return ran;
  }

  /** Moves a due rule to its next time and runs it; false when another wake already took it. */
  private async runScheduled(row: Row, now: Date): Promise<boolean> {
    if (!isTimedTrigger(row.trigger)) return false;
    let next: Date | null;
    try {
      const [tenant] = await this.runtime.db.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, row.tenantId));
      next = row.trigger.kind === 'once' ? null : nextTriggerRun(row.trigger, tenant?.timezone ?? 'Asia/Shanghai', now);
    } catch (error) {
      // A schedule that cannot be computed would come due again every minute; pause it until the owner fixes it.
      const message = error instanceof Error ? error.message : String(error);
      await this.runtime.db.update(automations).set({
        enabled: false, nextRunAt: null, pausedReason: `无法计算下次运行时间，已暂停：${message}`.slice(0, 500),
      }).where(eq(automations.id, row.id));
      throw error;
    }
    // Move on first, so a crash during the run does not repeat it every minute; a one-off turns itself off.
    // Claimed against the time it was due, so two overlapping wakes cannot both run it.
    const [claimed] = await this.runtime.db.update(automations).set({ nextRunAt: next?.toISOString() ?? null, ...(next ? {} : { enabled: false }) })
      .where(and(eq(automations.id, row.id), eq(automations.enabled, true), eq(automations.nextRunAt, row.nextRunAt!)))
      .returning({ id: automations.id });
    if (!claimed) return false;
    await this.execute(row, 'schedule', null);
    return true;
  }

  private async onEvent(event: DomainEvent): Promise<void> {
    if (event.type === AUTOMATION_NOTICE || event.via === 'automation') return;
    const candidates = await this.runtime.db.select().from(automations).where(and(
      eq(automations.tenantId, event.tenantId), eq(automations.enabled, true), sql`${automations.trigger}->>'kind' = 'event'`,
    ));
    for (const row of candidates) {
      if (row.trigger.kind !== 'event' || !eventMatches(row.trigger.types, event.type)) continue;
      // Event automations run once per event, even when the dispatcher retries it.
      const [seen] = await this.runtime.db.select({ id: automationRuns.id }).from(automationRuns)
        .where(and(eq(automationRuns.automationId, row.id), eq(automationRuns.eventId, event.id)));
      if (seen) continue;
      if (!await this.eventQualifies(row, event)) continue;
      await this.execute(row, 'event', event);
    }
  }

  /** Project and work-item filters for events about a work item; other events only match project-less rules. */
  private async eventQualifies(row: Row, event: DomainEvent): Promise<boolean> {
    const isIssue = event.subject.owner === 'work' && event.subject.type === 'issue';
    if (!isIssue) return row.projectId === null && row.action.kind === 'agent';
    const [issue] = await this.runtime.db.select().from(issues).where(and(eq(issues.tenantId, event.tenantId), eq(issues.id, event.subject.id)));
    if (!issue) return false;
    if (row.projectId && issue.projectId !== row.projectId) return false;
    if (row.conditions.labels.length > 0 && !row.conditions.labels.some(label => issue.labels.includes(label))) return false;
    if (row.conditions.priorities.length > 0 && !row.conditions.priorities.includes(issue.priority)) return false;
    const kinds = row.conditions.kinds ?? [];
    if (kinds.length > 0 && !kinds.includes(issue.kind)) return false;
    const severities = row.conditions.severities ?? [];
    if (severities.length > 0 && !(issue.severity && severities.includes(issue.severity))) return false;
    return true;
  }

  private async execute(row: Row, trigger: 'schedule' | 'event' | 'manual', event: DomainEvent | null): Promise<void> {
    const owner: Actor = { tenantId: row.tenantId, personId: row.ownerId };
    const record = (status: 'running' | 'succeeded' | 'failed' | 'skipped', detail: string, runId: string | null = null) => this.runtime.db.insert(automationRuns).values({
      tenantId: row.tenantId, automationId: row.id, trigger, eventId: event?.id ?? null, runId, status, detail: detail.slice(0, 2000),
    });
    // The owner's standing is checked on every run, not only when the rule was saved.
    const ineligible = await this.ineligibility(owner, row);
    if (ineligible) {
      await record('skipped', `${ineligible}，已暂停`);
      await this.runtime.db.update(automations).set({ enabled: false, pausedReason: `${ineligible}，已自动暂停`.slice(0, 500) })
        .where(eq(automations.id, row.id));
      return;
    }
    const dayStart = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    const [{ count }] = await this.runtime.db.select({ count: sql<number>`count(*)` }).from(automationRuns)
      .where(and(eq(automationRuns.automationId, row.id), gte(automationRuns.startedAt, dayStart), sql`${automationRuns.status} <> 'skipped'`)) as [{ count: number }];
    if (Number(count) >= MAX_RUNS_PER_DAY) {
      await record('skipped', `24 小时内已运行 ${MAX_RUNS_PER_DAY} 次，暂不再运行`);
      return;
    }
    // Skipped, not paused: it runs again by itself once older runs leave the 30-day window.
    const overBudget = await this.budgetReached(row);
    if (overBudget) {
      await record('skipped', `${overBudget}，暂不运行`);
      return;
    }
    try {
      if (row.action.kind === 'notify') {
        await record('succeeded', await this.notify(owner, row, event));
        await this.runtime.db.update(automations).set({ lastRunAt: new Date().toISOString(), failures: 0 }).where(eq(automations.id, row.id));
      } else {
        // The outcome is known only when the run settles; see onRunSettled.
        const runId = await this.runAgent(owner, row, event);
        await record('running', `已启动 Agent 运行 ${runId}`, runId);
        await this.runtime.db.update(automations).set({ lastRunAt: new Date().toISOString() }).where(eq(automations.id, row.id));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await record('failed', message);
      await this.runtime.db.update(automations).set({ lastRunAt: new Date().toISOString() }).where(eq(automations.id, row.id));
      await this.recordFailure(row.id, message);
      if (!(error instanceof DomainError)) throw error;
    }
  }

  /**
   * Why an Agent automation's 30-day cost cap stops it now, or null. A run's cost counts once it settles, so a run
   * already in progress can take it past the cap.
   */
  private async budgetReached(row: Row): Promise<string | null> {
    if (row.action.kind !== 'agent' || row.action.budgetUsd == null) return null;
    const spent = (await this.usage([row.id])).get(row.id)?.costUsd ?? 0;
    return spent >= row.action.budgetUsd ? `近 30 天费用 $${spent.toFixed(2)} 已达上限 $${row.action.budgetUsd.toFixed(2)}` : null;
  }

  /** Counts one more consecutive failure and pauses the automation when it reaches the limit. */
  private async recordFailure(automationId: string, message: string): Promise<void> {
    const [updated] = await this.runtime.db.update(automations).set({ failures: sql`${automations.failures} + 1` })
      .where(eq(automations.id, automationId)).returning({ failures: automations.failures });
    if (!updated || updated.failures < MAX_FAILURES) return;
    await this.runtime.db.update(automations).set({
      enabled: false, pausedReason: `连续失败 ${updated.failures} 次已暂停：${message}`.slice(0, 500),
    }).where(and(eq(automations.id, automationId), eq(automations.enabled, true)));
  }

  private async notify(owner: Actor, row: Row, event: DomainEvent | null): Promise<string> {
    if (row.action.kind !== 'notify' || !event || event.subject.type !== 'issue') return '没有可通知的工作项';
    const recipients = (await resolveRecipients(this.runtime.db, {
      tenantId: row.tenantId, issueId: event.subject.id, actorId: event.actorId,
    }, row.action.roles)).filter(id => id !== row.ownerId);
    if (recipients.length === 0) return '没有符合角色的在职收件人';
    // Each recipient must be able to see the work item; people outside the project are skipped, not fatal.
    let sent = 0;
    let skipped = 0;
    for (const personId of recipients) {
      try {
        await this.deps.work.notifyAutomation(owner, event.subject.id, [personId], `${row.name}：${row.action.message}`, `automation:${row.id}:${event.id}`);
        sent += 1;
      } catch (error) {
        if (!(error instanceof DomainError) || error.status >= 500) throw error;
        skipped += 1;
      }
    }
    if (sent === 0) throw new DomainError(409, 'AUTOMATION_NO_RECIPIENT', `${skipped} 位收件人无权查看该工作项，未发送`);
    return skipped > 0 ? `已通知 ${sent} 人，${skipped} 人无权查看已跳过` : `已通知 ${sent} 人`;
  }

  private async runAgent(owner: Actor, row: Row, event: DomainEvent | null): Promise<string> {
    if (row.action.kind !== 'agent') throw new Error('Not an Agent automation');
    const policy = await this.deps.agentPolicy.effective(owner);
    if (!policy.allowAutomation) throw new DomainError(403, 'AUTOMATION_NOT_ALLOWED', '你的 Agent 策略不允许自动化运行 Agent 任务');
    const sessionId = await this.ensureSession(owner, row);
    const [session] = await this.runtime.db.select({ scopeVersion: agentSessions.scopeVersion }).from(agentSessions).where(eq(agentSessions.id, sessionId));
    const context = event ? `\n\n（由事件 ${event.type} 触发，对象 ${event.subject.type} ${event.subject.id}）` : '';
    const submitted = await this.deps.agent.sendMessage(owner, sessionId, {
      content: `${row.action.prompt}${context}`, clientMessageId: randomUUID(), expectedScopeVersion: session?.scopeVersion ?? 1,
    }, { channel: 'web' });
    return submitted.run.id;
  }

  private async ensureSession(owner: Actor, row: Row): Promise<string> {
    if (row.sessionId) {
      const [existing] = await this.runtime.db.select({ id: agentSessions.id }).from(agentSessions)
        .where(and(eq(agentSessions.tenantId, owner.tenantId), eq(agentSessions.id, row.sessionId)));
      if (existing) return existing.id;
    }
    const scope: AssistantScopeInput = row.projectId
      ? { owner: 'work', type: 'project', contractVersion: 1, data: { projectId: row.projectId, issueId: null } }
      : { owner: 'identity', type: 'personal', contractVersion: 1, data: {} };
    const session = await this.deps.agent.createSession(owner, { title: `自动化：${row.name}`.slice(0, 120), scope });
    await this.runtime.db.update(automations).set({ sessionId: session.id }).where(eq(automations.id, row.id));
    return session.id;
  }

  /**
   * Why `owner` may not run an automation like `rule` any more, or null when they may: they must still be active,
   * hold the automation capability, be allowed Agent automations (for Agent tasks) and see the rule's project.
   */
  private async ineligibility(owner: Actor, rule: Pick<Row, 'action' | 'projectId'>): Promise<string | null> {
    const [person] = await this.runtime.db.select({ active: people.active }).from(people).where(and(eq(people.tenantId, owner.tenantId), eq(people.id, owner.personId)));
    if (!person?.active) return '所有者已停用';
    if (!await this.deps.access.hasCapability(owner, 'automation.create')) return '所有者已没有“创建自动化”能力';
    if (rule.action.kind === 'agent' && !(await this.deps.agentPolicy.effective(owner)).allowAutomation) return '所有者的 Agent 策略已不允许自动化';
    if (rule.projectId) {
      try {
        await this.deps.work.requireProject(owner, rule.projectId);
      } catch (error) {
        if (error instanceof DomainError && error.status < 500) return '所有者已无权访问该项目';
        throw error;
      }
    }
    return null;
  }

  /** Every automation in the organization, for administrators. */
  async adminList(actor: Actor): Promise<AdminAutomationView[]> {
    await this.requireAdmin(actor);
    const rows = await this.runtime.db.select({ automation: automations, ownerName: people.name, ownerActive: people.active, projectName: projects.name })
      .from(automations)
      .innerJoin(people, and(eq(people.tenantId, automations.tenantId), eq(people.id, automations.ownerId)))
      .leftJoin(projects, and(eq(projects.tenantId, automations.tenantId), eq(projects.id, automations.projectId)))
      .where(eq(automations.tenantId, actor.tenantId))
      .orderBy(desc(automations.createdAt))
      .limit(1000);
    const ids = rows.map(row => row.automation.id);
    const lastRuns = ids.length === 0 ? [] : await this.runtime.db.selectDistinctOn([automationRuns.automationId]).from(automationRuns)
      .where(inArray(automationRuns.automationId, ids)).orderBy(automationRuns.automationId, desc(automationRuns.startedAt));
    const lastRunOf = new Map(lastRuns.map(run => [run.automationId, run]));
    const usage = await this.usage(ids);
    const lockerIds = [...new Set(rows.map(row => row.automation.lockedBy).filter((id): id is string => id !== null))];
    const lockers = lockerIds.length === 0 ? [] : await this.runtime.db.select({ id: people.id, name: people.name }).from(people)
      .where(and(eq(people.tenantId, actor.tenantId), inArray(people.id, lockerIds)));
    const lockerOf = new Map(lockers.map(person => [person.id, person]));
    return rows.map(({ automation: row, ownerName, ownerActive, projectName }) => {
      const run = lastRunOf.get(row.id);
      const { runs: _runs, sessionId: _sessionId, ...base } = this.baseView(row, projectName, [], usage.get(row.id));
      return {
        ...base,
        owner: { id: row.ownerId, name: ownerName, active: ownerActive },
        lockedBy: row.lockedBy ? lockerOf.get(row.lockedBy) ?? { id: row.lockedBy, name: '管理员' } : null,
        lastRun: run ? runView(run, row.sessionId, null) : null,
        createdAt: row.createdAt,
      };
    });
  }

  /** Stops, unlocks or transfers someone's automation as an administrator; every action is audited. */
  async adminAct(actor: Actor, id: string, input: unknown): Promise<AdminAutomationView> {
    const action = automationAdminActionSchema.parse(input);
    await this.requireAdmin(actor);
    const [row] = await this.runtime.db.select().from(automations).where(and(eq(automations.tenantId, actor.tenantId), eq(automations.id, id)));
    if (!row) throw new DomainError(404, 'AUTOMATION_NOT_FOUND', '自动化不存在');
    const [admin] = await this.runtime.db.select({ name: people.name }).from(people).where(and(eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId)));
    const adminName = admin?.name ?? '管理员';
    let details: Record<string, unknown> = { name: row.name, ownerId: row.ownerId };
    let values: Partial<typeof automations.$inferInsert>;
    // Whoever owns the rule afterwards hears what was done to it, in the inbox and, by their settings, on Feishu.
    let notice: { personId: string; message: string };
    if (action.kind === 'stop') {
      values = { enabled: false, lockedBy: actor.personId, pausedReason: `管理员${adminName}已停用：${action.reason}`.slice(0, 500) };
      details = { ...details, reason: action.reason };
      notice = { personId: row.ownerId, message: `管理员${adminName}停用了你的自动化「${row.name}」：${action.reason}。解除前你不能重新启用。` };
    } else if (action.kind === 'unlock') {
      if (!row.lockedBy) throw new DomainError(409, 'AUTOMATION_NOT_LOCKED', '该自动化没有被管理员停用');
      values = { lockedBy: null, pausedReason: `管理员${adminName}已解除停用，可由所有者重新启用` };
      notice = { personId: row.ownerId, message: `管理员${adminName}解除了对你的自动化「${row.name}」的停用，你可以重新启用它。` };
    } else {
      if (action.ownerId === row.ownerId) throw new DomainError(409, 'AUTOMATION_SAME_OWNER', '新所有者与当前所有者相同');
      const next: Actor = { tenantId: actor.tenantId, personId: action.ownerId };
      const reason = await this.ineligibility(next, row);
      if (reason) throw new DomainError(409, 'AUTOMATION_OWNER_INELIGIBLE', `不能转交：${reason.replace('所有者', '对方')}`);
      const [{ count }] = await this.runtime.db.select({ count: sql<number>`count(*)` }).from(automations)
        .where(and(eq(automations.tenantId, actor.tenantId), eq(automations.ownerId, action.ownerId))) as [{ count: number }];
      if (Number(count) >= MAX_PER_OWNER) throw new DomainError(409, 'AUTOMATION_LIMIT', `对方已有 ${MAX_PER_OWNER} 条自动化`);
      const [previous] = await this.runtime.db.select({ name: people.name }).from(people).where(and(eq(people.tenantId, actor.tenantId), eq(people.id, row.ownerId)));
      // It arrives off and in a fresh conversation: it must not start running as someone who has not looked at it.
      values = {
        ownerId: action.ownerId, sessionId: null, enabled: false, failures: 0,
        pausedReason: `管理员${adminName}已从${previous?.name ?? '原所有者'}转交给你，请检查后启用`.slice(0, 500),
      };
      details = { ...details, toOwnerId: action.ownerId };
      notice = {
        personId: action.ownerId,
        message: `管理员${adminName}把自动化「${row.name}」从${previous?.name ?? '原所有者'}转交给你。它目前处于暂停状态，请检查内容后再启用。`,
      };
    }
    await tenantTransaction(this.runtime, actor, 'agent', `automation.admin_${action.kind}`, async tx => {
      const [updated] = await tx.update(automations).set({ ...values, rowVersion: sql`${automations.rowVersion} + 1` }).where(eq(automations.id, row.id))
        .returning({ rowVersion: automations.rowVersion });
      await tx.insert(auditEvents).values({ tenantId: actor.tenantId, actorId: actor.personId, action: `automation.admin_${action.kind}`, entityId: row.id, details });
      await this.deps.notifications.enqueueEvent(tx, {
        actor,
        source: automationNotificationSource(row.id, updated!.rowVersion),
        eventKey: `automation:admin_${action.kind}:${row.id}:${updated!.rowVersion}`,
        kind: 'automation_admin',
        message: notice.message.slice(0, 2000),
        personIds: [notice.personId],
      });
    });
    return (await this.adminList(actor)).find(view => view.id === row.id)!;
  }

  /** Deletes someone's automation as an administrator. */
  async adminRemove(actor: Actor, id: string): Promise<void> {
    await this.requireAdmin(actor);
    await tenantTransaction(this.runtime, actor, 'agent', 'automation.admin_remove', async tx => {
      const [removed] = await tx.delete(automations).where(and(eq(automations.tenantId, actor.tenantId), eq(automations.id, id)))
        .returning({ name: automations.name, ownerId: automations.ownerId });
      if (!removed) throw new DomainError(404, 'AUTOMATION_NOT_FOUND', '自动化不存在');
      await tx.insert(auditEvents).values({ tenantId: actor.tenantId, actorId: actor.personId, action: 'automation.admin_remove', entityId: id, details: removed });
    });
  }

  private async requireAdmin(actor: Actor): Promise<void> {
    if (!await hasOrganizationAdmin(this.runtime.db, actor)) throw new DomainError(403, 'ORG_ADMIN_REQUIRED', '该操作需要组织管理员权限');
  }

  private async assertAllowed(actor: Actor, input: ReturnType<typeof automationInputSchema.parse>): Promise<void> {
    const [person] = await this.runtime.db.select({ active: people.active }).from(people).where(and(eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId)));
    if (!person?.active) throw new DomainError(403, 'ACTOR_INACTIVE', '当前身份无效或已停用');
    if (!await this.deps.access.hasCapability(actor, 'automation.create')) {
      throw new DomainError(403, 'CAPABILITY_REQUIRED', '需要“创建自动化”能力，请联系管理员');
    }
    if (input.action.kind === 'agent' && !(await this.deps.agentPolicy.effective(actor)).allowAutomation) {
      throw new DomainError(403, 'AUTOMATION_NOT_ALLOWED', '你的 Agent 策略不允许创建 Agent 自动化');
    }
    if (input.projectId) await this.deps.work.requireProject(actor, input.projectId);
  }

  /** Checks a timed trigger and returns when it next runs; null for event rules and rules that are off. */
  private async nextRun(tenantId: string, trigger: AutomationTrigger, enabled: boolean): Promise<string | null> {
    if (!isTimedTrigger(trigger)) return null;
    const [tenant] = await this.runtime.db.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId));
    const timezone = tenant?.timezone ?? 'Asia/Shanghai', now = new Date();
    assertTimedTrigger(trigger, timezone, now, enabled);
    return enabled ? nextTriggerRun(trigger, timezone, now)?.toISOString() ?? null : null;
  }

  /** A page of an automation's runs, newest first, for its owner or an organization administrator. */
  async runs(actor: Actor, id: string, query: unknown): Promise<AutomationRunPage> {
    const { status, cursor } = automationRunQuerySchema.parse(query);
    const [row] = await this.runtime.db.select({ ownerId: automations.ownerId, sessionId: automations.sessionId }).from(automations)
      .where(and(eq(automations.tenantId, actor.tenantId), eq(automations.id, id)));
    if (!row || (row.ownerId !== actor.personId && !await hasOrganizationAdmin(this.runtime.db, actor))) {
      throw new DomainError(404, 'AUTOMATION_NOT_FOUND', '自动化不存在');
    }
    const [cursorAt, cursorId] = cursor?.split('|') ?? [];
    if (cursor && (!cursorAt || !cursorId || Number.isNaN(Date.parse(cursorAt)))) throw new DomainError(400, 'AUTOMATION_RUN_CURSOR_INVALID', '分页位置无效');
    const rows = await this.runtime.db.select({ run: automationRuns, usage: agentRunLinks.usage }).from(automationRuns)
      .leftJoin(agentRunLinks, and(eq(agentRunLinks.tenantId, automationRuns.tenantId), eq(agentRunLinks.runId, automationRuns.runId)))
      .where(and(
        eq(automationRuns.automationId, id),
        status ? eq(automationRuns.status, status) : undefined,
        cursor ? or(lt(automationRuns.startedAt, cursorAt!), and(eq(automationRuns.startedAt, cursorAt!), lt(automationRuns.id, cursorId!))) : undefined,
      ))
      .orderBy(desc(automationRuns.startedAt), desc(automationRuns.id))
      .limit(RUN_PAGE_SIZE + 1);
    const page = rows.slice(0, RUN_PAGE_SIZE);
    const last = page.at(-1);
    return {
      items: page.map(({ run, usage }) => runView(run, row.sessionId, usage?.costUsd ?? null)),
      nextCursor: rows.length > RUN_PAGE_SIZE && last ? `${last.run.startedAt}|${last.run.id}` : null,
    };
  }

  /** Runs and Agent cost per automation over the last 30 days. */
  private async usage(ids: string[]): Promise<Map<string, AutomationUsageView>> {
    if (ids.length === 0) return new Map();
    const rows = await this.runtime.db.select({
      automationId: automationRuns.automationId,
      runs: sql<number>`count(*) filter (where ${automationRuns.status} <> 'skipped')`,
      costUsd: sql<number>`coalesce(sum((${agentRunLinks.usage}->>'costUsd')::double precision), 0)`,
    }).from(automationRuns)
      .leftJoin(agentRunLinks, and(eq(agentRunLinks.tenantId, automationRuns.tenantId), eq(agentRunLinks.runId, automationRuns.runId)))
      .where(and(inArray(automationRuns.automationId, ids), gte(automationRuns.startedAt, new Date(Date.now() - USAGE_DAYS * 86_400_000).toISOString())))
      .groupBy(automationRuns.automationId);
    return new Map(rows.map(row => [row.automationId, { runs: Number(row.runs), costUsd: Number(row.costUsd) }]));
  }

  private async view(row: Row, usage?: Map<string, AutomationUsageView>): Promise<AutomationView> {
    const [project] = row.projectId ? await this.runtime.db.select({ name: projects.name }).from(projects).where(eq(projects.id, row.projectId)) : [];
    const recent = await this.runtime.db.select({ run: automationRuns, usage: agentRunLinks.usage }).from(automationRuns)
      .leftJoin(agentRunLinks, and(eq(agentRunLinks.tenantId, automationRuns.tenantId), eq(agentRunLinks.runId, automationRuns.runId)))
      .where(eq(automationRuns.automationId, row.id))
      .orderBy(desc(automationRuns.startedAt)).limit(10);
    return this.baseView(row, project?.name ?? null,
      recent.map(item => runView(item.run, row.sessionId, item.usage?.costUsd ?? null)), (usage ?? await this.usage([row.id])).get(row.id));
  }

  private baseView(row: Row, projectName: string | null, recent: AutomationRunView[], usage?: AutomationUsageView): AutomationView {
    return {
      id: row.id, name: row.name, projectId: row.projectId, projectName,
      trigger: row.trigger, conditions: row.conditions, action: row.action, enabled: row.enabled, pausedReason: row.pausedReason,
      nextRunAt: row.nextRunAt, lastRunAt: row.lastRunAt, failures: row.failures, version: row.rowVersion, sessionId: row.sessionId,
      runs: recent, locked: row.lockedBy !== null, usage30d: usage ?? { runs: 0, costUsd: 0 },
    };
  }
}

function runView(run: typeof automationRuns.$inferSelect, sessionId: string | null, costUsd: number | null): AutomationRunView {
  return {
    id: run.id, trigger: run.trigger, status: run.status, detail: run.detail, sessionId, startedAt: run.startedAt,
    runId: run.runId, costUsd,
  };
}
