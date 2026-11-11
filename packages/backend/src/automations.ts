import { randomUUID } from 'node:crypto';
import {
  automationAdminActionSchema,
  automationInputSchema,
  automationUpdateInputSchema,
  type Actor,
  type AdminAutomationView,
  type AutomationRunView,
  type AssistantScopeInput,
  type AutomationInput,
  type AutomationTrigger,
  type AutomationView,
} from '@yfp/contracts';
import { agentSessions, auditEvents, automationRuns, automations, issues, people, projects, runs, tenants, type Runtime } from '@yfp/database';
import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import type { AccessService } from './access.js';
import type { AgentPolicyService } from './agent-policy.js';
import type { AgentService, SettledRun } from './agent.js';
import type { DomainEvent, DomainEventSubscriber } from './domain-events.js';
import { DomainError } from './errors.js';
import { hasOrganizationAdmin } from './grants.js';
import { resolveRecipients } from './recipients.js';
import { tenantTransaction } from './tenant-transaction.js';
import type { WorkService } from './work.js';

/** Per-person and per-automation limits that keep rules from flooding people or budgets. */
const MAX_PER_OWNER = 20;
const MAX_RUNS_PER_DAY = 50;
const MAX_FAILURES = 5;
/** Notices sent by automations; never a trigger themselves, so rules cannot feed each other in a loop. */
const AUTOMATION_NOTICE = 'work.automation_notice';

type Row = typeof automations.$inferSelect;

/** Minutes east of UTC of `timeZone` at `at`. */
function zoneOffsetMinutes(at: Date, timeZone: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at).map(part => [part.type, part.value]));
  const local = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return Math.round((local - at.getTime()) / 60_000);
}

/** The next moment after `after` that is `time` local on one of `weekdays` (1 = Monday … 7 = Sunday). */
export function nextScheduledRun(trigger: Extract<AutomationTrigger, { kind: 'schedule' }>, timeZone: string, after: Date): Date {
  const [hours, minutes] = trigger.time.split(':').map(Number);
  const offset = zoneOffsetMinutes(after, timeZone);
  const localNow = new Date(after.getTime() + offset * 60_000);
  for (let day = 0; day <= 7; day += 1) {
    const local = new Date(Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate() + day, hours!, minutes!));
    const weekday = local.getUTCDay() === 0 ? 7 : local.getUTCDay();
    if (!trigger.weekdays.includes(weekday)) continue;
    const guess = new Date(local.getTime() - offset * 60_000);
    const exact = new Date(local.getTime() - zoneOffsetMinutes(guess, timeZone) * 60_000);
    if (exact.getTime() > after.getTime()) return exact;
  }
  throw new Error('Schedule has no matching weekday');
}

function eventMatches(types: string[], type: string): boolean {
  return types.some(pattern => pattern.endsWith('*') ? type.startsWith(pattern.slice(0, -1)) : pattern === type);
}

export type AutomationDependencies = {
  work: WorkService;
  agent: AgentService;
  access: AccessService;
  agentPolicy: AgentPolicyService;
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
    return Promise.all(rows.map(row => this.view(row)));
  }

  async create(actor: Actor, input: AutomationInput): Promise<AutomationView> {
    const parsed = automationInputSchema.parse(input);
    await this.assertAllowed(actor, parsed);
    const [{ count }] = await this.runtime.db.select({ count: sql<number>`count(*)` }).from(automations)
      .where(and(eq(automations.tenantId, actor.tenantId), eq(automations.ownerId, actor.personId))) as [{ count: number }];
    if (Number(count) >= MAX_PER_OWNER) throw new DomainError(409, 'AUTOMATION_LIMIT', `每人最多 ${MAX_PER_OWNER} 条自动化`);
    const [row] = await this.runtime.db.insert(automations).values({
      tenantId: actor.tenantId, ownerId: actor.personId, name: parsed.name, projectId: parsed.projectId,
      trigger: parsed.trigger, conditions: parsed.conditions, action: parsed.action, enabled: parsed.enabled,
      nextRunAt: await this.nextRun(actor.tenantId, parsed.trigger, parsed.enabled),
    }).returning();
    return this.view(row!);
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
    const due = await this.runtime.db.select().from(automations).where(and(
      eq(automations.enabled, true), lte(automations.nextRunAt, now.toISOString()),
    )).limit(100);
    for (const row of due) {
      if (row.trigger.kind !== 'schedule') continue;
      const [tenant] = await this.runtime.db.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, row.tenantId));
      // Move on first, so a crash during the run does not repeat it every minute.
      await this.runtime.db.update(automations).set({ nextRunAt: nextScheduledRun(row.trigger, tenant?.timezone ?? 'Asia/Shanghai', now).toISOString() })
        .where(eq(automations.id, row.id));
      await this.execute(row, 'schedule', null);
    }
    return due.length;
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
    const lockerIds = [...new Set(rows.map(row => row.automation.lockedBy).filter((id): id is string => id !== null))];
    const lockers = lockerIds.length === 0 ? [] : await this.runtime.db.select({ id: people.id, name: people.name }).from(people)
      .where(and(eq(people.tenantId, actor.tenantId), inArray(people.id, lockerIds)));
    const lockerOf = new Map(lockers.map(person => [person.id, person]));
    return rows.map(({ automation: row, ownerName, ownerActive, projectName }) => {
      const run = lastRunOf.get(row.id);
      const { runs: _runs, sessionId: _sessionId, ...base } = this.baseView(row, projectName, []);
      return {
        ...base,
        owner: { id: row.ownerId, name: ownerName, active: ownerActive },
        lockedBy: row.lockedBy ? lockerOf.get(row.lockedBy) ?? { id: row.lockedBy, name: '管理员' } : null,
        lastRun: run ? { id: run.id, trigger: run.trigger, status: run.status, detail: run.detail, sessionId: row.sessionId, startedAt: run.startedAt } : null,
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
    if (action.kind === 'stop') {
      values = { enabled: false, lockedBy: actor.personId, pausedReason: `管理员${adminName}已停用：${action.reason}`.slice(0, 500) };
      details = { ...details, reason: action.reason };
    } else if (action.kind === 'unlock') {
      if (!row.lockedBy) throw new DomainError(409, 'AUTOMATION_NOT_LOCKED', '该自动化没有被管理员停用');
      values = { lockedBy: null, pausedReason: `管理员${adminName}已解除停用，可由所有者重新启用` };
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
    }
    await tenantTransaction(this.runtime, actor, 'agent', `automation.admin_${action.kind}`, async tx => {
      await tx.update(automations).set({ ...values, rowVersion: sql`${automations.rowVersion} + 1` }).where(eq(automations.id, row.id));
      await tx.insert(auditEvents).values({ tenantId: actor.tenantId, actorId: actor.personId, action: `automation.admin_${action.kind}`, entityId: row.id, details });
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

  private async nextRun(tenantId: string, trigger: AutomationTrigger, enabled: boolean): Promise<string | null> {
    if (!enabled || trigger.kind !== 'schedule') return null;
    const [tenant] = await this.runtime.db.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId));
    return nextScheduledRun(trigger, tenant?.timezone ?? 'Asia/Shanghai', new Date()).toISOString();
  }

  private async view(row: Row): Promise<AutomationView> {
    const [project] = row.projectId ? await this.runtime.db.select({ name: projects.name }).from(projects).where(eq(projects.id, row.projectId)) : [];
    const recent = await this.runtime.db.select().from(automationRuns).where(eq(automationRuns.automationId, row.id))
      .orderBy(desc(automationRuns.startedAt)).limit(10);
    return this.baseView(row, project?.name ?? null,
      recent.map(run => ({ id: run.id, trigger: run.trigger, status: run.status, detail: run.detail, sessionId: row.sessionId, startedAt: run.startedAt })));
  }

  private baseView(row: Row, projectName: string | null, recent: AutomationRunView[]): AutomationView {
    return {
      id: row.id, name: row.name, projectId: row.projectId, projectName,
      trigger: row.trigger, conditions: row.conditions, action: row.action, enabled: row.enabled, pausedReason: row.pausedReason,
      nextRunAt: row.nextRunAt, lastRunAt: row.lastRunAt, failures: row.failures, version: row.rowVersion, sessionId: row.sessionId,
      runs: recent, locked: row.lockedBy !== null,
    };
  }
}
