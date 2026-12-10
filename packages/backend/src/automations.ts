import { randomUUID } from 'node:crypto';
import {
  AUTOMATION_MAX_CHAIN_DEPTH,
  automationActionKindLabels,
  automationAdminActionSchema,
  automationConditionsSchema,
  automationInputSchema,
  automationSetFieldLabels,
  issueRoleLabels,
  automationRunsWithoutIssue,
  type AutomationAction,
  type AutomationConditions,
  type AutomationFieldCondition,
  type IssueView,
  type ParsedAutomationInput,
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
  type AutomationDueTrigger,
} from '@yfp/contracts';
import {
  agentRunLinks, agentSessions, auditEvents, automationDigestItems, automationDueFirings, automationRuns, automations, issueStatusChanges, issues, milestones,
  people, projects, runs, tenants, type Runtime,
} from '@yfp/database';
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, max, notInArray, or, sql } from 'drizzle-orm';
import { basisWindow, dueMoment, DUE_FIRE_HOUR, localHour } from './automation-due.js';
import { addDays, localDate } from './personal-work-buckets.js';
import type { AccessService } from './access.js';
import type { AgentPolicyService } from './agent-policy.js';
import type { AgentService, SettledRun } from './agent.js';
import { automationDepth, withAutomationCause, type DomainEvent, type DomainEventSubscriber } from './domain-events.js';
import type { CommandBus } from './commands.js';
import type { OutboundWebhookService } from './outbound-webhooks.js';
import type { ViewService } from './views.js';
import { mergeLabels } from './work-commands.js';
import { z } from 'zod';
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
/** A work-item time trigger runs once per work item, so a busy project needs more runs a day than a scheduled rule. */
const MAX_DUE_RUNS_PER_DAY = 500;
/** Work items one time-trigger rule looks at per scan. */
const DUE_SCAN_LIMIT = 5000;
const MAX_FAILURES = 5;
const RUN_PAGE_SIZE = 20;
/** Due rules handled per minute; any left over run on the next wake. */
const DUE_BATCH = 100;
const USAGE_DAYS = 30;
/** Notices sent by automations; never a trigger themselves, so rules cannot feed each other in a loop. */
const AUTOMATION_NOTICE = 'work.automation_notice';

type Row = typeof automations.$inferSelect;
type IssueRow = typeof issues.$inferSelect;
/** The work item a work-item time trigger fired for, and the moment it fired at. */
type DueCause = { issueId: string; issueKey: string; fireKey: string };
/**
 * What an action is about: the work item, the occasion (an event's id or a time trigger's moment, for keeping notices
 * and digest reminders to one per occasion), who caused it, and whether the owner is left out of digest reminders.
 */
type ActionSource = { issueId: string | null; sourceKey: string; actorId: string | null; excludeOwner: boolean };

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
  outboundWebhooks: Pick<OutboundWebhookService, 'sendAutomation' | 'options'>;
};

/**
 * Automations run as the person who made them: scheduled Agent tasks, and notifications or Agent tasks triggered by
 * domain events. Everything they do goes through the same permission, policy and confirmation rules as the owner.
 */
export class AutomationService {
  private commands: CommandBus | null = null;
  private views: ViewService | null = null;

  constructor(private readonly runtime: Runtime, private readonly deps: AutomationDependencies) {}

  /** The command bus and views, made after automations: every change an action makes goes through the bus. */
  attach(parts: { commands: CommandBus; views: ViewService }): void {
    this.commands = parts.commands;
    this.views = parts.views;
  }

  /** Names of the statuses, people, modules, milestones and webhooks a rule's actions name, for describing it. */
  async referenceNames(actor: Actor, input: Pick<ParsedAutomationInput, 'actions' | 'projectId'> & { trigger?: AutomationTrigger }): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const kinds = new Set<string>(input.actions.map(action => action.kind === 'set_field' ? action.field : action.kind));
    if (input.trigger?.kind === 'due' && input.trigger.statusId) kinds.add('transition');
    if (input.projectId) {
      const projectId = input.projectId;
      if (kinds.has('transition')) for (const status of await this.deps.work.listStatuses(actor, projectId)) names.set(status.id, status.name);
      if (kinds.has('assign_role')) for (const person of await this.deps.work.listPeople(actor, projectId)) names.set(person.id, person.name);
      if (kinds.has('moduleId')) for (const module of await this.deps.work.listModules(actor, projectId)) names.set(module.id, module.name);
      if (kinds.has('milestoneId')) for (const milestone of await this.deps.work.listMilestones(actor, projectId)) names.set(milestone.id, milestone.name);
    }
    if (kinds.has('webhook')) for (const hook of await this.deps.outboundWebhooks.options(actor)) names.set(hook.id, hook.name);
    return names;
  }

  /** Outbound webhooks an automation can call, by name. */
  webhookOptions(actor: Actor): Promise<Array<{ id: string; name: string }>> {
    return this.deps.outboundWebhooks.options(actor);
  }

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
      trigger: parsed.trigger, conditions: parsed.conditions, actions: parsed.actions, enabled: parsed.enabled,
      nextRunAt,
    }).returning();
    return this.view(row!);
  }

  /** Everything `create` checks, without saving: for previews the person confirms, such as one the Agent prepared. */
  async check(actor: Actor, input: AutomationInput): Promise<{ parsed: ParsedAutomationInput; nextRunAt: string | null; timeZone: string }> {
    const parsed = automationInputSchema.parse(input);
    await this.assertAllowed(actor, parsed);
    const [{ count }] = await this.runtime.db.select({ count: sql<number>`count(*)` }).from(automations)
      .where(and(eq(automations.tenantId, actor.tenantId), eq(automations.ownerId, actor.personId), isNull(automations.preset))) as [{ count: number }];
    if (Number(count) >= MAX_PER_OWNER) throw new DomainError(409, 'AUTOMATION_LIMIT', `每人最多 ${MAX_PER_OWNER} 条自动化（新项目预置的规则不计入）`);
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
      actions: automation.actions, enabled: automation.enabled, pausedReason: current?.lockedBy ? current.pausedReason : null, failures: 0,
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

  /** Runs an automation now, when none of its actions needs a work item an event is about. */
  async runNow(actor: Actor, id: string): Promise<AutomationView> {
    const [row] = await this.runtime.db.select().from(automations)
      .where(and(eq(automations.tenantId, actor.tenantId), eq(automations.id, id), eq(automations.ownerId, actor.personId)));
    if (!row) throw new DomainError(404, 'AUTOMATION_NOT_FOUND', '自动化不存在');
    if (row.trigger.kind === 'due' || row.trigger.kind === 'field_changed') {
      throw new DomainError(409, 'AUTOMATION_NEEDS_ISSUE', '该自动化按工作项触发，不能手动运行');
    }
    if (!automationRunsWithoutIssue(row.actions)) throw new DomainError(409, 'AUTOMATION_NEEDS_EVENT', '该自动化的动作要作用于触发它的工作项，只能由工作项事件触发，不能手动运行');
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
    // Several actions: the Agent's line of the steps takes the outcome; the Agent alone: the outcome is the detail.
    const marker = agentRunMarker(run.id);
    const [settled] = await this.runtime.db.update(automationRuns).set({
      status: run.status,
      detail: sql`left(case when position(${marker} in ${automationRuns.detail}) > 0 then replace(${automationRuns.detail}, ${marker}, ${detail}) else ${detail} end, 2000)`,
    })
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

  /**
   * Fires work-item time triggers that have come due (hourly): for each enabled rule, each unfinished work item of its
   * project whose moment is today, once. Rules saved later act on existing work items too, from the next scan on.
   */
  async runDueTriggers(now = new Date()): Promise<number> {
    const rules = await this.runtime.db.select().from(automations).where(and(
      eq(automations.enabled, true), sql`${automations.trigger}->>'kind' = 'due'`,
    )).orderBy(automations.createdAt, automations.id);
    const zones = new Map<string, string>();
    let fired = 0;
    const errors: string[] = [];
    for (const row of rules) {
      try {
        if (!zones.has(row.tenantId)) zones.set(row.tenantId, await this.timeZone(row.tenantId));
        fired += await this.fireDue(row, now, zones.get(row.tenantId)!);
      } catch (error) {
        errors.push(`「${row.name}」${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (errors.length > 0) throw new Error(`${errors.length} 条时间触发规则出错：${errors.slice(0, 3).join('；')}`.slice(0, 1000));
    return fired;
  }

  /** One rule's work items due today; returns how many it ran for. */
  private async fireDue(row: Row, now: Date, timeZone: string): Promise<number> {
    const trigger = row.trigger;
    if (trigger.kind !== 'due' || !row.projectId || localHour(now, timeZone) < DUE_FIRE_HOUR) return 0;
    const today = localDate(now, timeZone);
    const due = (await this.dueCandidates(row.tenantId, row.projectId, trigger, today, timeZone)).flatMap(({ issue, basis }) => {
      const moment = dueMoment(trigger, basis, today);
      return moment ? [{ issue, fireKey: `${basis}:${moment}` }] : [];
    });
    if (due.length === 0) return 0;
    const firedBefore = new Set((await this.runtime.db.select({ issueId: automationDueFirings.issueId, fireKey: automationDueFirings.fireKey }).from(automationDueFirings)
      .where(and(eq(automationDueFirings.automationId, row.id), inArray(automationDueFirings.issueId, due.map(item => item.issue.id)))))
      .map(firing => `${firing.issueId}|${firing.fireKey}`));
    let fired = 0;
    for (const { issue, fireKey } of due) {
      if (firedBefore.has(`${issue.id}|${fireKey}`)) continue;
      // Conditions are judged when the moment comes; one that does not hold yet may still hold later the same day.
      const qualifies = await this.issueQualifies(row, issue);
      if (qualifies === false) continue;
      // Claimed before running, so overlapping scans fire each moment once.
      const [claimed] = await this.runtime.db.insert(automationDueFirings).values({ tenantId: row.tenantId, automationId: row.id, issueId: issue.id, fireKey })
        .onConflictDoNothing().returning({ id: automationDueFirings.id });
      if (!claimed) continue;
      if (typeof qualifies === 'string') {
        await this.runtime.db.insert(automationRuns).values({
          tenantId: row.tenantId, automationId: row.id, trigger: 'schedule', status: 'skipped', detail: `${issue.key}：${qualifies}`.slice(0, 2000),
        });
        continue;
      }
      await this.execute(row, 'schedule', null, { issueId: issue.id, issueKey: issue.key, fireKey });
      fired += 1;
      // A run can pause the rule (its owner lost the right to run it, or it kept failing): stop there.
      const [current] = await this.runtime.db.select({ enabled: automations.enabled }).from(automations).where(eq(automations.id, row.id));
      if (!current?.enabled) break;
    }
    return fired;
  }

  /** Unfinished work items of the project with the rule's basis date, near enough to come due today, and that date. */
  private async dueCandidates(
    tenantId: string, projectId: string, trigger: AutomationDueTrigger, today: string, timeZone: string,
  ): Promise<Array<{ issue: IssueRow; basis: string }>> {
    const db = this.runtime.db;
    const open = and(eq(issues.tenantId, tenantId), eq(issues.projectId, projectId), notInArray(issues.status, ['done', 'cancelled']));
    const window = basisWindow(trigger, today);
    const within = (column: typeof issues.targetDate | typeof issues.plannedEnd | typeof milestones.dueDate) => and(
      isNotNull(column), lte(column, window.to), window.from ? gte(column, window.from) : undefined,
    );
    switch (trigger.basis) {
      case 'targetDate':
      case 'plannedEnd': {
        const column = trigger.basis === 'targetDate' ? issues.targetDate : issues.plannedEnd;
        const rows = await db.select().from(issues).where(and(open, within(column))).limit(DUE_SCAN_LIMIT);
        return rows.map(issue => ({ issue, basis: issue[trigger.basis as 'targetDate' | 'plannedEnd']! }));
      }
      case 'committedDueAt': {
        // An instant, read as a date in the organization's time zone; a day either side covers every offset from UTC.
        const rows = await db.select().from(issues).where(and(
          open, isNotNull(issues.committedDueAt), lt(issues.committedDueAt, `${addDays(window.to, 2)}T00:00:00Z`),
          window.from ? gte(issues.committedDueAt, `${addDays(window.from, -1)}T00:00:00Z`) : undefined,
        )).limit(DUE_SCAN_LIMIT);
        return rows.map(issue => ({ issue, basis: localDate(instant(issue.committedDueAt!), timeZone) }));
      }
      case 'milestoneDue': {
        const rows = await db.select({ issue: issues, basis: milestones.dueDate }).from(issues)
          .innerJoin(milestones, and(eq(milestones.tenantId, issues.tenantId), eq(milestones.id, issues.milestoneId), eq(milestones.status, 'open')))
          .where(and(open, within(milestones.dueDate))).limit(DUE_SCAN_LIMIT);
        return rows;
      }
      case 'stay': {
        const rows = await db.select().from(issues).where(and(
          open, trigger.statusId ? eq(issues.statusId, trigger.statusId) : eq(issues.status, trigger.stage!),
        )).limit(DUE_SCAN_LIMIT);
        if (rows.length === 0) return [];
        // The last time it came into the status, or into the stage from another stage; its creation when unrecorded.
        const entries = await db.select({ issueId: issueStatusChanges.issueId, at: max(issueStatusChanges.createdAt) }).from(issueStatusChanges).where(and(
          eq(issueStatusChanges.tenantId, tenantId), inArray(issueStatusChanges.issueId, rows.map(issue => issue.id)),
          trigger.statusId ? eq(issueStatusChanges.toStatusId, trigger.statusId)
            : and(eq(issueStatusChanges.toStage, trigger.stage!), sql`${issueStatusChanges.fromStage} is distinct from ${trigger.stage}`),
        )).groupBy(issueStatusChanges.issueId);
        const enteredAt = new Map(entries.map(entry => [entry.issueId, entry.at]));
        return rows.map(issue => ({ issue, basis: localDate(instant(enteredAt.get(issue.id) ?? issue.createdAt), timeZone) }));
      }
    }
  }

  private async onEvent(event: DomainEvent): Promise<void> {
    if (event.type === AUTOMATION_NOTICE) return;
    const candidates = await this.runtime.db.select().from(automations).where(and(
      eq(automations.tenantId, event.tenantId), eq(automations.enabled, true), sql`${automations.trigger}->>'kind' in ('event', 'field_changed')`,
    ));
    for (const row of candidates) {
      const trigger = row.trigger;
      if (trigger.kind === 'event' ? !eventMatches(trigger.types, event.type) : trigger.kind !== 'field_changed' || !fieldsChanged(trigger.fields, event)) continue;
      // Event automations run once per event, even when the dispatcher retries it.
      const [seen] = await this.runtime.db.select({ id: automationRuns.id }).from(automationRuns)
        .where(and(eq(automationRuns.automationId, row.id), eq(automationRuns.eventId, event.id)));
      if (seen) continue;
      const qualifies = await this.eventQualifies(row, event);
      if (qualifies === false) continue;
      if (typeof qualifies === 'string') {
        await this.runtime.db.insert(automationRuns).values({
          tenantId: row.tenantId, automationId: row.id, trigger: 'event', eventId: event.id, status: 'skipped', detail: qualifies.slice(0, 2000),
        });
        continue;
      }
      await this.execute(row, 'event', event);
    }
  }

  /**
   * Project and work-item filters for events about a work item; other events only match project-less rules whose
   * actions need no work item. A reason instead of false when the rule cannot be judged (its view is gone, say).
   */
  private async eventQualifies(row: Row, event: DomainEvent): Promise<boolean | string> {
    const isIssue = event.subject.owner === 'work' && event.subject.type === 'issue';
    if (!isIssue) return row.projectId === null && row.actions.every(action => action.kind === 'agent' || action.kind === 'webhook');
    const [issue] = await this.runtime.db.select().from(issues).where(and(eq(issues.tenantId, event.tenantId), eq(issues.id, event.subject.id)));
    if (!issue) return false;
    return this.issueQualifies(row, issue);
  }

  /** The rule's project, its filters and its view, on a work item as it is now. */
  private async issueQualifies(row: Row, issue: IssueRow): Promise<boolean | string> {
    if (row.projectId && issue.projectId !== row.projectId) return false;
    const conditions = storedConditions(row);
    if (conditions.labels.length > 0 && !conditions.labels.some(label => issue.labels.includes(label))) return false;
    if (conditions.priorities.length > 0 && !conditions.priorities.includes(issue.priority)) return false;
    if (conditions.kinds.length > 0 && !conditions.kinds.includes(issue.kind)) return false;
    if (conditions.severities.length > 0 && !(issue.severity && conditions.severities.includes(issue.severity))) return false;
    if (!conditions.fields.every(condition => fieldConditionHolds(condition, issue))) return false;
    if (conditions.viewId) {
      if (!this.views) throw new Error('Automation views are not attached');
      const owner: Actor = { tenantId: row.tenantId, personId: row.ownerId };
      try {
        return await this.views.matches(owner, conditions.viewId, issue);
      } catch (error) {
        if (error instanceof DomainError && error.status < 500) return `条件中的视图无法读取（${error.message}），未运行`;
        throw error;
      }
    }
    return true;
  }

  /**
   * Runs the rule's actions one after another as its owner; the first that fails stops the rest. A rule reacting to a
   * change automations made AUTOMATION_MAX_CHAIN_DEPTH steps down a chain stops instead, so rules cannot loop.
   */
  private async execute(row: Row, trigger: 'schedule' | 'event' | 'manual', event: DomainEvent | null, due: DueCause | null = null): Promise<void> {
    const owner: Actor = { tenantId: row.tenantId, personId: row.ownerId };
    // A time trigger's runs say which work item each was for.
    const about = due ? `${due.issueKey}：` : '';
    const record = (status: 'running' | 'succeeded' | 'failed' | 'skipped', detail: string, runId: string | null = null) => this.runtime.db.insert(automationRuns).values({
      tenantId: row.tenantId, automationId: row.id, trigger, eventId: event?.id ?? null, runId, status, detail: `${about}${detail}`.slice(0, 2000),
    });
    // The owner's standing is checked on every run, not only when the rule was saved.
    const ineligible = await this.ineligibility(owner, row);
    if (ineligible) {
      await record('skipped', `${ineligible}，已暂停`);
      await this.runtime.db.update(automations).set({ enabled: false, pausedReason: `${ineligible}，已自动暂停`.slice(0, 500) })
        .where(eq(automations.id, row.id));
      return;
    }
    const depth = event ? automationDepth(event) : 0;
    if (depth >= AUTOMATION_MAX_CHAIN_DEPTH) {
      await record('skipped', `触发它的变更已是自动化连锁引起的第 ${depth} 层，达到上限 ${AUTOMATION_MAX_CHAIN_DEPTH} 层，已停止，以免规则互相触发形成循环`);
      return;
    }
    const dayStart = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    const [{ count }] = await this.runtime.db.select({ count: sql<number>`count(*)` }).from(automationRuns)
      .where(and(eq(automationRuns.automationId, row.id), gte(automationRuns.startedAt, dayStart), sql`${automationRuns.status} <> 'skipped'`)) as [{ count: number }];
    const dailyLimit = due ? MAX_DUE_RUNS_PER_DAY : MAX_RUNS_PER_DAY;
    if (Number(count) >= dailyLimit) {
      await record('skipped', `24 小时内已运行 ${dailyLimit} 次，暂不再运行`);
      return;
    }
    // Skipped, not paused: it runs again by itself once older runs leave the 30-day window.
    const overBudget = await this.budgetReached(row);
    if (overBudget) {
      await record('skipped', `${overBudget}，暂不运行`);
      return;
    }
    const issueId = due?.issueId ?? (event && event.subject.owner === 'work' && event.subject.type === 'issue' ? event.subject.id : null);
    const source: ActionSource = {
      issueId,
      sourceKey: due ? `due:${due.issueId}:${due.fireKey}` : event ? String(event.id) : `manual:${randomUUID()}`,
      actorId: event?.actorId ?? null,
      // Notices never go to the person who caused them, the owner here; a reminder on the clock held for the digest
      // reaches the owner too when a role names them (a project's lead hears of overdue work in their own project).
      excludeOwner: !due,
    };
    const outcomes: string[] = [];
    let runId: string | null = null;
    let failure: unknown = null;
    for (const action of row.actions) {
      try {
        // Every event the action leads to carries this rule and its depth, so a chain of rules can be cut off.
        const outcome = await withAutomationCause({ automationId: row.id, depth: depth + 1 }, () => this.runAction(owner, row, action, event, source, due));
        if (typeof outcome === 'string') outcomes.push(outcome);
        else {
          runId = outcome.runId;
          outcomes.push(agentRunMarker(outcome.runId));
        }
      } catch (error) {
        failure = error;
        outcomes.push(failureText(error));
        break;
      }
    }
    const detail = stepsDetail(row.actions, outcomes, failure !== null);
    await this.runtime.db.update(automations).set({ lastRunAt: new Date().toISOString(), ...(failure || runId ? {} : { failures: 0 }) })
      .where(eq(automations.id, row.id));
    if (failure) {
      await record('failed', detail);
      await this.recordFailure(row.id, failureText(failure));
      if (!(failure instanceof DomainError) && !(failure instanceof z.ZodError)) throw failure;
      return;
    }
    // With an Agent task the outcome is known only when its run settles; see onRunSettled.
    await record(runId ? 'running' : 'succeeded', detail, runId);
  }

  /** One action of a rule, as its owner; returns what it did, or the Agent run it started. */
  private async runAction(
    owner: Actor, row: Row, action: AutomationAction, event: DomainEvent | null, source: ActionSource, due: DueCause | null,
  ): Promise<string | { runId: string }> {
    const issueId = source.issueId;
    const via = { kind: 'automation' as const, automationId: row.id };
    const commands = () => {
      if (!this.commands) throw new Error('Automation commands are not attached');
      return this.commands;
    };
    const needIssue = () => {
      if (!issueId) throw new DomainError(409, 'AUTOMATION_NO_ISSUE', '没有触发它的工作项，无法执行该动作');
      return this.deps.work.getIssue(owner, issueId);
    };
    switch (action.kind) {
      case 'notify': return this.notify(owner, row, action, source);
      case 'agent': return { runId: await this.runAgent(owner, row, action, event, due) };
      case 'webhook': {
        const issue = issueId ? await this.deps.work.getIssue(owner, issueId) : null;
        return this.deps.outboundWebhooks.sendAutomation(row.tenantId, action.webhookId, {
          automation: { id: row.id, name: row.name },
          event: event ? { id: event.id, type: event.type, subject: event.subject } : null,
          issue: issue ? { id: issue.id, key: issue.key, title: issue.title, projectId: issue.projectId, stage: issue.status, statusId: issue.statusId, status: issue.statusName } : null,
        });
      }
      case 'create_issue': {
        const trigger = issueId ? await this.deps.work.getIssue(owner, issueId) : null;
        if (action.asChild && !trigger) throw new DomainError(409, 'AUTOMATION_NO_ISSUE', '没有触发它的工作项，不能作为子项新建');
        const projectId = action.asChild ? trigger!.projectId : row.projectId ?? trigger?.projectId;
        if (!projectId) throw new DomainError(409, 'AUTOMATION_PROJECT_REQUIRED', '不知道在哪个项目新建，请为自动化选择项目范围');
        const fill = (template: string) => template.replaceAll('{{key}}', trigger?.key ?? '').replaceAll('{{title}}', trigger?.title ?? '').trim();
        const title = fill(action.title).slice(0, 200) || action.title;
        const { result } = await commands().execute<IssueView>(owner, 'work.create_issue', {
          projectId,
          issue: {
            title, body: fill(action.body).slice(0, 12_000), kind: action.issueKind, priority: action.priority, labels: action.labels,
            parentId: action.asChild ? trigger!.id : null,
          },
        }, via);
        return `已新建 ${result.key}「${result.title}」${action.asChild ? `，作为 ${trigger!.key} 的子项` : ''}`;
      }
      case 'set_field': {
        const issue = await needIssue();
        const label = automationSetFieldLabels[action.field];
        if (issue[action.field] === action.value) return `${label}已是目标值，无需改动`;
        await commands().execute(owner, 'work.update_issue', { issueId: issue.id, changes: { version: issue.rowVersion, [action.field]: action.value } }, via);
        return `已修改${label}`;
      }
      case 'labels': {
        const issue = await needIssue();
        const labels = mergeLabels(issue.labels, action.add, action.remove);
        if (labels.length === issue.labels.length && labels.every((label, index) => label === issue.labels[index])) return '标签已符合，无需改动';
        await commands().execute(owner, 'work.update_issue', { issueId: issue.id, changes: { version: issue.rowVersion, labels } }, via);
        return [action.add.length ? `加上 ${action.add.join('、')}` : '', action.remove.length ? `去掉 ${action.remove.join('、')}` : ''].filter(Boolean).join('，');
      }
      case 'assign_role': {
        const issue = await needIssue();
        const field = `${action.role}Id` as const;
        const personId = action.useDefaultRule ? await this.deps.work.defaultRolePerson(owner, issue.id, action.role) : action.personId;
        if (!personId) throw new DomainError(409, 'AUTOMATION_NO_DEFAULT_HANDLER', `默认处理人规则没有为该工作项找到合适的${issueRoleLabels[action.role]}`);
        const name = await this.personName(owner.tenantId, personId);
        if (issue[field] === personId) return `${issueRoleLabels[action.role]}已是${name}，无需改动`;
        await commands().execute(owner, 'work.update_issue', { issueId: issue.id, changes: { version: issue.rowVersion, [field]: personId } }, via);
        return `已把${issueRoleLabels[action.role]}设为${name}`;
      }
      case 'transition': {
        const issue = await needIssue();
        if (issue.statusId === action.statusId) return `已在「${issue.statusName}」，无需流转`;
        const target = (await this.deps.work.listStatuses(owner, issue.projectId)).find(status => status.id === action.statusId);
        if (!target || target.archived) throw new DomainError(409, 'AUTOMATION_TRANSITION_TARGET_MISSING', '目标状态已不存在或已停用');
        const note = action.note ?? `由自动化「${row.name}」流转`;
        if (target.stage === issue.status) {
          await commands().execute(owner, 'work.move_issue_status', { issueId: issue.id, move: { version: issue.rowVersion, statusId: target.id, note } }, via);
        } else if (target.stage === 'backlog' || target.stage === 'active' || target.stage === 'review' || target.stage === 'done') {
          await commands().execute(owner, 'work.transition_issue', {
            issueId: issue.id, transition: { version: issue.rowVersion, status: target.stage, statusId: target.id, handoff: { note } },
          }, via);
        } else {
          throw new DomainError(409, 'AUTOMATION_TRANSITION_TARGET_INVALID', `自动化不能把工作项流转到「${target.name}」`);
        }
        return `已从「${issue.statusName}」流转到「${target.name}」`;
      }
    }
  }

  private async personName(tenantId: string, personId: string): Promise<string> {
    const [person] = await this.runtime.db.select({ name: people.name }).from(people).where(and(eq(people.tenantId, tenantId), eq(people.id, personId)));
    return person?.name ?? '指定的人';
  }

  /**
   * Why an Agent automation's 30-day cost cap stops it now, or null. A run's cost counts once it settles, so a run
   * already in progress can take it past the cap.
   */
  private async budgetReached(row: Row): Promise<string | null> {
    const agent = agentAction(row.actions);
    if (agent?.budgetUsd == null) return null;
    const spent = (await this.usage([row.id])).get(row.id)?.costUsd ?? 0;
    return spent >= agent.budgetUsd ? `近 30 天费用 $${spent.toFixed(2)} 已达上限 $${agent.budgetUsd.toFixed(2)}` : null;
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

  private async notify(owner: Actor, row: Row, action: Extract<AutomationAction, { kind: 'notify' }>, source: ActionSource): Promise<string> {
    const issueId = source.issueId;
    if (!issueId) return '没有可通知的工作项';
    const recipients = (await resolveRecipients(this.runtime.db, {
      tenantId: row.tenantId, issueId, actorId: source.actorId,
    }, action.roles)).filter(id => (action.digest && !source.excludeOwner) || id !== row.ownerId);
    if (recipients.length === 0) return '没有符合角色的在职收件人';
    // Each recipient must be able to see the work item; people outside the project are skipped, not fatal.
    let sent = 0;
    let skipped = 0;
    for (const personId of recipients) {
      try {
        if (action.digest) await this.holdForDigest(row, personId, issueId, source.sourceKey, `${row.name}：${action.message}`);
        else await this.deps.work.notifyAutomation(owner, issueId, [personId], `${row.name}：${action.message}`, `automation:${row.id}:${source.sourceKey}`);
        sent += 1;
      } catch (error) {
        if (!(error instanceof DomainError) || error.status >= 500) throw error;
        skipped += 1;
      }
    }
    if (sent === 0) throw new DomainError(409, 'AUTOMATION_NO_RECIPIENT', `${skipped} 位收件人无权查看该工作项，未发送`);
    const done = action.digest ? `已加入 ${sent} 人的晨间摘要` : `已通知 ${sent} 人`;
    return skipped > 0 ? `${done}，${skipped} 人无权查看已跳过` : done;
  }

  /**
   * Keeps a reminder for the person's next morning digest instead of messaging them now; once per rule, person and
   * occasion. Refused, like a notice, when the person cannot see the work item.
   */
  private async holdForDigest(row: Row, personId: string, issueId: string, sourceKey: string, message: string): Promise<void> {
    const issue = await this.deps.work.getIssue({ tenantId: row.tenantId, personId }, issueId);
    await this.runtime.db.insert(automationDigestItems).values({
      tenantId: row.tenantId, personId, automationId: row.id, issueId, sourceKey: sourceKey.slice(0, 300),
      message: `${message}（${issue.key} ${issue.title}）`.slice(0, 1000),
    }).onConflictDoNothing();
  }

  private async runAgent(owner: Actor, row: Row, action: Extract<AutomationAction, { kind: 'agent' }>, event: DomainEvent | null, due: DueCause | null): Promise<string> {
    const policy = await this.deps.agentPolicy.effective(owner);
    if (!policy.allowAutomation) throw new DomainError(403, 'AUTOMATION_NOT_ALLOWED', '你的 Agent 策略不允许自动化运行 Agent 任务');
    const sessionId = await this.ensureSession(owner, row);
    const [session] = await this.runtime.db.select({ scopeVersion: agentSessions.scopeVersion }).from(agentSessions).where(eq(agentSessions.id, sessionId));
    const context = event ? `\n\n（由事件 ${event.type} 触发，对象 ${event.subject.type} ${event.subject.id}）`
      : due ? `\n\n（由工作项 ${due.issueKey} 的时间触发，工作项 id ${due.issueId}）` : '';
    const submitted = await this.deps.agent.sendMessage(owner, sessionId, {
      content: `${action.prompt}${context}`, clientMessageId: randomUUID(), expectedScopeVersion: session?.scopeVersion ?? 1,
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
  private async ineligibility(owner: Actor, rule: Pick<Row, 'actions' | 'projectId'>): Promise<string | null> {
    const [person] = await this.runtime.db.select({ active: people.active }).from(people).where(and(eq(people.tenantId, owner.tenantId), eq(people.id, owner.personId)));
    if (!person?.active) return '所有者已停用';
    if (!await this.deps.access.hasCapability(owner, 'automation.create')) return '所有者已没有“创建自动化”能力';
    if (agentAction(rule.actions) && !(await this.deps.agentPolicy.effective(owner)).allowAutomation) return '所有者的 Agent 策略已不允许自动化';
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

  private async assertAllowed(actor: Actor, input: ParsedAutomationInput): Promise<void> {
    const [person] = await this.runtime.db.select({ active: people.active }).from(people).where(and(eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId)));
    if (!person?.active) throw new DomainError(403, 'ACTOR_INACTIVE', '当前身份无效或已停用');
    if (!await this.deps.access.hasCapability(actor, 'automation.create')) {
      throw new DomainError(403, 'CAPABILITY_REQUIRED', '需要“创建自动化”能力，请联系管理员');
    }
    if (agentAction(input.actions) && !(await this.deps.agentPolicy.effective(actor)).allowAutomation) {
      throw new DomainError(403, 'AUTOMATION_NOT_ALLOWED', '你的 Agent 策略不允许创建 Agent 自动化');
    }
    if (input.projectId) await this.deps.work.requireProject(actor, input.projectId);
    await this.assertReferences(actor, input);
  }

  /** What the actions and conditions name must exist now and, for project-bound ones, belong to the rule's project. */
  private async assertReferences(actor: Actor, input: ParsedAutomationInput): Promise<void> {
    const invalid = (index: number, message: string) => new DomainError(400, 'AUTOMATION_ACTION_INVALID', `第 ${index + 1} 个动作：${message}`);
    const projectId = input.projectId;
    const once = <T>(load: () => Promise<T>) => {
      let value: Promise<T> | null = null;
      return () => (value ??= load());
    };
    const statuses = once(() => this.deps.work.listStatuses(actor, projectId!));
    const modules = once(() => this.deps.work.listModules(actor, projectId!));
    const milestones = once(() => this.deps.work.listMilestones(actor, projectId!));
    const members = once(() => this.deps.work.listPeople(actor, projectId!));
    const webhooks = once(() => this.deps.outboundWebhooks.options(actor));
    for (const [index, action] of input.actions.entries()) {
      if (action.kind === 'transition') {
        const target = (await statuses()).find(status => status.id === action.statusId && !status.archived);
        if (!target) throw invalid(index, '目标状态不属于所选项目或已停用');
        if (target.stage === 'triage' || target.stage === 'planned' || target.stage === 'cancelled') {
          throw invalid(index, `不能流转到「${target.name}」：进入计划由安排决定，终止需要人填写原因`);
        }
      } else if (action.kind === 'set_field' && action.field === 'moduleId' && action.value) {
        if (!(await modules()).some(module => module.id === action.value)) throw invalid(index, '模块不属于所选项目');
      } else if (action.kind === 'set_field' && action.field === 'milestoneId' && action.value) {
        if (!(await milestones()).some(milestone => milestone.id === action.value)) throw invalid(index, '里程碑不属于所选项目');
      } else if (action.kind === 'assign_role' && action.personId && projectId) {
        if (!(await members()).some(person => person.id === action.personId)) throw invalid(index, '指定的人不是所选项目的成员');
      } else if (action.kind === 'webhook') {
        if (!(await webhooks()).some(hook => hook.id === action.webhookId)) throw invalid(index, '出站 Webhook 不存在或已停用');
      }
    }
    const trigger = input.trigger;
    if (trigger.kind === 'due' && trigger.statusId) {
      const status = projectId ? (await statuses()).find(candidate => candidate.id === trigger.statusId && !candidate.archived) : undefined;
      if (!status) throw new DomainError(400, 'AUTOMATION_TRIGGER_INVALID', '停留的状态不属于所选项目或已停用');
      if (status.stage === 'done' || status.stage === 'cancelled') throw new DomainError(400, 'AUTOMATION_TRIGGER_INVALID', '已结束的工作不会再提醒，请选择未结束阶段的状态');
    }
    if (input.conditions.viewId) {
      if (!this.views) throw new Error('Automation views are not attached');
      try {
        await this.views.get(actor, input.conditions.viewId);
      } catch (error) {
        if (error instanceof DomainError && error.status < 500) throw new DomainError(400, 'AUTOMATION_VIEW_INVALID', '条件中的视图不存在或你无权读取');
        throw error;
      }
    }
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
      trigger: row.trigger, conditions: storedConditions(row), actions: row.actions, enabled: row.enabled, pausedReason: row.pausedReason,
      nextRunAt: row.nextRunAt, lastRunAt: row.lastRunAt, failures: row.failures, version: row.rowVersion, sessionId: row.sessionId,
      runs: recent, locked: row.lockedBy !== null, preset: row.preset, usage30d: usage ?? { runs: 0, costUsd: 0 },
    };
  }
}

function runView(run: typeof automationRuns.$inferSelect, sessionId: string | null, costUsd: number | null): AutomationRunView {
  return {
    id: run.id, trigger: run.trigger, status: run.status, detail: run.detail, sessionId, startedAt: run.startedAt,
    runId: run.runId, costUsd,
  };
}

/** Stored conditions read through the current schema, so conditions added later take their defaults. */
function storedConditions(row: Pick<Row, 'conditions'>): AutomationConditions {
  const parsed = automationConditionsSchema.safeParse(row.conditions ?? {});
  return parsed.success ? parsed.data : { labels: [], priorities: [], kinds: [], severities: [], viewId: null, fields: [], ...(row.conditions as Partial<AutomationConditions>) };
}

function agentAction(actions: readonly AutomationAction[]): Extract<AutomationAction, { kind: 'agent' }> | null {
  return actions.find((action): action is Extract<AutomationAction, { kind: 'agent' }> => action.kind === 'agent') ?? null;
}

/** Whether a comparison holds for the work item; ids and values compare as text, an empty field as null. */
export function fieldConditionHolds(condition: AutomationFieldCondition, issue: typeof issues.$inferSelect): boolean {
  const value = condition.field === 'stage' ? issue.status : issue[condition.field];
  switch (condition.op) {
    case 'eq': return value === condition.value;
    case 'neq': return value !== condition.value;
    case 'empty': return value === null || value === undefined;
    case 'not_empty': return value !== null && value !== undefined;
  }
}

/** Stands in for an Agent action's outcome in a run's detail until the run settles. */
function agentRunMarker(runId: string): string {
  return `已启动 Agent 运行 ${runId}`;
}

function failureText(error: unknown): string {
  if (error instanceof DomainError) {
    const blockers = error.details?.blockers;
    if (Array.isArray(blockers) && blockers.length > 0) {
      return `未满足流转条件：${(blockers as Array<{ message: string }>).map(blocker => blocker.message).join('；')}`;
    }
    return error.message;
  }
  if (error instanceof z.ZodError) return error.issues[0]?.message ?? '输入不正确';
  return error instanceof Error ? error.message : String(error);
}

/**
 * A run's detail: with one action, what it did or why it failed; with several, one numbered line per action, those
 * after a failure marked as not run.
 */
function stepsDetail(actions: readonly AutomationAction[], outcomes: readonly string[], failed: boolean): string {
  if (actions.length === 1) return outcomes[0] ?? '';
  return actions.map((action, index) => {
    const label = `${index + 1}. ${automationActionKindLabels[action.kind]}`;
    if (index >= outcomes.length) return `${label}：未执行`;
    return `${label}：${failed && index === outcomes.length - 1 ? `失败，${outcomes[index]}` : outcomes[index]}`;
  }).join('\n');
}

/** Whether a work-item update changed one of the watched fields; older events without the list never match. */
function fieldsChanged(fields: readonly string[], event: DomainEvent): boolean {
  if (event.type !== 'work.update_issue') return false;
  const changed = event.payload.changedFields;
  return Array.isArray(changed) && changed.some(field => typeof field === 'string' && fields.includes(field));
}

/** A timestamp as Postgres writes it (`2026-12-14 09:00:00+00`) or as ISO, as a Date. */
function instant(value: string): Date {
  const iso = value.includes('T') ? value : value.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00');
  return new Date(iso);
}
