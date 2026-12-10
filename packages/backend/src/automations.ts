import { randomUUID } from 'node:crypto';
import {
  AUTOMATION_MAX_CHAIN_DEPTH,
  automationActionKindLabels,
  automationAdminActionSchema,
  automationConditionFieldLabels,
  automationConditionOperatorLabels,
  automationConditionsSchema,
  automationDryRunInputSchema,
  automationDueBasisLabels,
  automationRecipientRoleLabels,
  describeAutomationAction,
  issueKindLabels,
  issuePriorityLabels,
  issueSeverityLabels,
  issueStageLabels,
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
  type AutomationDryRunCheck,
  type AutomationDryRunStep,
  type AutomationDryRunView,
  type AutomationRunStep,
  type AutomationStepIssue,
} from '@yfp/contracts';
import {
  agentRunLinks, agentSessions, auditEvents, automationDigestItems, automationDueFirings, automationRuns, automations, issueStatusChanges, issues, milestones,
  people, projects, runs, tenants, type Runtime,
} from '@yfp/database';
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, max, notInArray, or, sql } from 'drizzle-orm';
import { basisWindow, dueMoment, DUE_FIRE_HOUR, localHour, nextDueDate } from './automation-due.js';
import { describeTrigger } from './agent-automations.js';
import { transitionBlockedError } from './work.js';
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
/** What one action did: its outcome in words, the work item it acted on or created (the trigger's when left out), or the Agent run it started. */
type ActionOutcome = { text: string; issue?: AutomationStepIssue | null; runId?: string };
/** The parts of a rule a dry run needs, from a saved rule or a draft. */
type DryRule = Pick<Row, 'tenantId' | 'ownerId' | 'name' | 'projectId' | 'trigger' | 'conditions' | 'actions' | 'enabled' | 'lockedBy'> & { id: string | null };
/** Thrown to roll back a dry run's transaction, carrying its result out. */
class DryRunRollback {
  constructor(readonly value: { conditions: AutomationDryRunCheck[]; steps: AutomationDryRunStep[] }) {}
}
const STEP_NOT_RUN = '前面的动作失败，未执行';
const DRY_STEP_NOT_RUN = '前面的动作预计失败，不会执行';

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
  outboundWebhooks: Pick<OutboundWebhookService, 'sendAutomation' | 'options' | 'automationTarget'>;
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
      .returning({ id: automationRuns.id, automationId: automationRuns.automationId, steps: automationRuns.steps });
    if (!settled) return;
    // The Agent's step takes the outcome too.
    if (settled.steps.some(step => step.kind === 'agent')) {
      const result = run.status === 'succeeded' ? 'ok' as const : 'failed' as const;
      await this.runtime.db.update(automationRuns).set({
        steps: settled.steps.map(step => step.kind === 'agent' ? { ...step, result, reason: detail.slice(0, 1000) } : step),
      }).where(eq(automationRuns.id, settled.id));
    }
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
    const record = (status: 'running' | 'succeeded' | 'failed' | 'skipped', detail: string, runId: string | null = null, steps: AutomationRunStep[] = []) => this.runtime.db.insert(automationRuns).values({
      tenantId: row.tenantId, automationId: row.id, trigger, eventId: event?.id ?? null, runId, status, detail: `${about}${detail}`.slice(0, 2000), steps,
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
    const overLimit = await this.dailyLimitReached(row.id, due !== null);
    if (overLimit) {
      await record('skipped', `${overLimit}，暂不再运行`);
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
    const subject = issueId ? await this.issueRef(row.tenantId, issueId) : null;
    const outcomes: string[] = [];
    const steps: AutomationRunStep[] = [];
    let runId: string | null = null;
    let failure: unknown = null;
    for (const [index, action] of row.actions.entries()) {
      try {
        // Every event the action leads to carries this rule and its depth, so a chain of rules can be cut off.
        const outcome = await withAutomationCause({ automationId: row.id, depth: depth + 1 }, () => this.runAction(owner, row, action, event, source, due));
        const text = outcome.runId ? agentRunMarker(outcome.runId) : outcome.text;
        if (outcome.runId) runId = outcome.runId;
        outcomes.push(text);
        steps.push(runStep(index, action, 'ok', text, outcome.issue === undefined ? subject : outcome.issue));
      } catch (error) {
        failure = error;
        outcomes.push(failureText(error));
        steps.push(runStep(index, action, 'failed', failureText(error), subject, blockersOf(error)));
        break;
      }
    }
    for (let index = steps.length; index < row.actions.length; index += 1) steps.push(runStep(index, row.actions[index]!, 'skipped', STEP_NOT_RUN, subject));
    const detail = stepsDetail(row.actions, outcomes, failure !== null);
    await this.runtime.db.update(automations).set({ lastRunAt: new Date().toISOString(), ...(failure || runId ? {} : { failures: 0 }) })
      .where(eq(automations.id, row.id));
    if (failure) {
      await record('failed', detail, null, steps);
      await this.recordFailure(row.id, failureText(failure));
      if (!(failure instanceof DomainError) && !(failure instanceof z.ZodError)) throw failure;
      return;
    }
    // With an Agent task the outcome is known only when its run settles; see onRunSettled.
    await record(runId ? 'running' : 'succeeded', detail, runId, steps);
  }

  /** Why the rule has run as often as it may in 24 hours, or null. */
  private async dailyLimitReached(automationId: string, perIssue: boolean): Promise<string | null> {
    const dayStart = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    const [{ count }] = await this.runtime.db.select({ count: sql<number>`count(*)` }).from(automationRuns)
      .where(and(eq(automationRuns.automationId, automationId), gte(automationRuns.startedAt, dayStart), sql`${automationRuns.status} <> 'skipped'`)) as [{ count: number }];
    const dailyLimit = perIssue ? MAX_DUE_RUNS_PER_DAY : MAX_RUNS_PER_DAY;
    return Number(count) >= dailyLimit ? `24 小时内已运行 ${dailyLimit} 次` : null;
  }

  /** A work item's id and number, for the steps of a run; null when it is gone. */
  private async issueRef(tenantId: string, issueId: string): Promise<AutomationStepIssue | null> {
    const [issue] = await this.runtime.db.select({ id: issues.id, key: issues.key }).from(issues).where(and(eq(issues.tenantId, tenantId), eq(issues.id, issueId)));
    return issue ?? null;
  }

  /** One action of a rule, as its owner; returns what it did, or the Agent run it started. */
  private async runAction(
    owner: Actor, row: Row, action: AutomationAction, event: DomainEvent | null, source: ActionSource, due: DueCause | null,
  ): Promise<ActionOutcome> {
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
      case 'notify': return { text: await this.notify(owner, row, action, source) };
      case 'agent': return { text: '', runId: await this.runAgent(owner, row, action, event, due) };
      case 'webhook': {
        const issue = issueId ? await this.deps.work.getIssue(owner, issueId) : null;
        return { text: await this.deps.outboundWebhooks.sendAutomation(row.tenantId, action.webhookId, {
          automation: { id: row.id, name: row.name },
          event: event ? { id: event.id, type: event.type, subject: event.subject } : null,
          issue: issue ? { id: issue.id, key: issue.key, title: issue.title, projectId: issue.projectId, stage: issue.status, statusId: issue.statusId, status: issue.statusName } : null,
        }) };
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
        return { text: `已新建 ${result.key}「${result.title}」${action.asChild ? `，作为 ${trigger!.key} 的子项` : ''}`, issue: { id: result.id, key: result.key } };
      }
      case 'set_field': {
        const issue = await needIssue();
        const label = automationSetFieldLabels[action.field];
        if (issue[action.field] === action.value) return { text: `${label}已是目标值，无需改动` };
        await commands().execute(owner, 'work.update_issue', { issueId: issue.id, changes: { version: issue.rowVersion, [action.field]: action.value } }, via);
        return { text: `已修改${label}` };
      }
      case 'labels': {
        const issue = await needIssue();
        const labels = mergeLabels(issue.labels, action.add, action.remove);
        if (sameLabels(labels, issue.labels)) return { text: '标签已符合，无需改动' };
        await commands().execute(owner, 'work.update_issue', { issueId: issue.id, changes: { version: issue.rowVersion, labels } }, via);
        return { text: labelsText(action, '加上', '去掉') };
      }
      case 'assign_role': {
        const issue = await needIssue();
        const field = `${action.role}Id` as const;
        const personId = action.useDefaultRule ? await this.deps.work.defaultRolePerson(owner, issue.id, action.role) : action.personId;
        if (!personId) throw new DomainError(409, 'AUTOMATION_NO_DEFAULT_HANDLER', `默认处理人规则没有为该工作项找到合适的${issueRoleLabels[action.role]}`);
        const name = await this.personName(owner.tenantId, personId);
        if (issue[field] === personId) return { text: `${issueRoleLabels[action.role]}已是${name}，无需改动` };
        await commands().execute(owner, 'work.update_issue', { issueId: issue.id, changes: { version: issue.rowVersion, [field]: personId } }, via);
        return { text: `已把${issueRoleLabels[action.role]}设为${name}` };
      }
      case 'transition': {
        const issue = await needIssue();
        if (issue.statusId === action.statusId) return { text: `已在「${issue.statusName}」，无需流转` };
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
        return { text: `已从「${issue.statusName}」流转到「${target.name}」` };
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
  private async budgetReached(row: Pick<Row, 'id' | 'actions'>): Promise<string | null> {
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

  /**
   * What a rule would do to one work item now, without doing it: whether its trigger is about the item, each condition,
   * whether its owner may run it, and each action's expected change, the first expected failure stopping the rest.
   * `id` is a saved rule of the caller's, optionally with draft edits in `input.automation`; null tries an unsaved draft.
   *
   * Nothing is written, sent or run. The checks are the actions' own (permissions, values, gates) run as the owner, all
   * inside one transaction that is always rolled back, so a check that writes as a side effect (a new free label) leaves
   * nothing behind. Notices, webhooks and Agent tasks are only described, never called.
   */
  async dryRun(actor: Actor, id: string | null, input: unknown, now = new Date()): Promise<AutomationDryRunView> {
    const { issueId, automation } = automationDryRunInputSchema.parse(input ?? {});
    let rule: DryRule;
    if (id) {
      const [row] = await this.runtime.db.select().from(automations)
        .where(and(eq(automations.tenantId, actor.tenantId), eq(automations.id, id), eq(automations.ownerId, actor.personId)));
      if (!row) throw new DomainError(404, 'AUTOMATION_NOT_FOUND', '自动化不存在');
      rule = row;
      if (automation !== undefined) {
        const parsed = automationInputSchema.parse(automation);
        await this.assertAllowed(actor, parsed);
        rule = { ...row, name: parsed.name, projectId: parsed.projectId, trigger: parsed.trigger, conditions: parsed.conditions, actions: parsed.actions, enabled: parsed.enabled };
      }
    } else {
      if (automation === undefined) throw new DomainError(400, 'AUTOMATION_DRY_RUN_RULE_REQUIRED', '请提供要试运行的规则');
      const parsed = automationInputSchema.parse(automation);
      await this.assertAllowed(actor, parsed);
      rule = {
        id: null, tenantId: actor.tenantId, ownerId: actor.personId, name: parsed.name, projectId: parsed.projectId, trigger: parsed.trigger,
        conditions: parsed.conditions, actions: parsed.actions, enabled: parsed.enabled, lockedBy: null,
      };
    }
    const timed = isTimedTrigger(rule.trigger);
    if (!timed && !issueId) throw new DomainError(400, 'AUTOMATION_DRY_RUN_ISSUE_REQUIRED', '请选择一条工作项来试运行');
    // The caller must be able to read the work item; a scheduled rule has none to act on.
    const view = issueId && !timed ? await this.deps.work.getIssue(actor, issueId) : null;
    const [issueRow] = view ? await this.runtime.db.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, view.id))) : [];
    const owner: Actor = { tenantId: rule.tenantId, personId: rule.ownerId };
    const timeZone = await this.timeZone(rule.tenantId);
    const trigger = await this.dryRunTrigger(rule, issueRow ?? null, timeZone, now);
    const ineligible = await this.ineligibility(owner, rule);
    const limits: string[] = [];
    if (rule.lockedBy) limits.push('已被管理员停用，解除前不会运行');
    else if (!rule.enabled) limits.push('规则未启用，启用后才会运行');
    if (rule.id) {
      const overLimit = await this.dailyLimitReached(rule.id, rule.trigger.kind === 'due');
      if (overLimit) limits.push(`${overLimit}，暂不再运行`);
      const overBudget = await this.budgetReached({ id: rule.id, actions: rule.actions });
      if (overBudget) limits.push(`${overBudget}，暂不运行`);
    }
    let conditions: AutomationDryRunCheck[] = [];
    let steps: AutomationDryRunStep[];
    if (ineligible) {
      steps = rule.actions.map((action, index) => ({
        ...runStep(index, action, 'skipped', `${ineligible}，不会执行`, view ? { id: view.id, key: view.key } : null), ...dryExtras(action),
      }));
    } else {
      try {
        await tenantTransaction(this.runtime, owner, 'agent', 'automation.dry_run', async () => {
          throw new DryRunRollback(await this.simulate(owner, rule, issueRow ?? null, view));
        });
        throw new Error('Dry run did not roll back');
      } catch (error) {
        if (!(error instanceof DryRunRollback)) throw error;
        ({ conditions, steps } = error.value);
      }
    }
    const conditionsMet = conditions.every(check => check.met);
    const failed = steps.find(step => step.result === 'failed');
    const skipReason = ineligible ? `${ineligible}，运行时会被自动暂停` : !trigger.applies ? trigger.detail
      : !conditionsMet ? `条件不满足：${conditions.filter(check => !check.met).map(check => check.label).join('；')}` : limits[0] ?? null;
    const verdict = skipReason ? 'skip' as const : failed ? 'fail' as const : 'run' as const;
    const later = failed ? steps.length - failed.index : 0;
    const summary = skipReason ? `不会运行：${skipReason}${ineligible ? '' : '。下面是条件满足时各动作的预期结果'}`
      : failed ? `第 ${failed.index} 步「${automationActionKindLabels[failed.kind]}」预计失败：${failed.reason}${later > 0 ? `；之后 ${later} 步不会执行` : ''}`
        : `会按顺序执行 ${steps.length} 个动作，预计都能成功`;
    const ownerName = await this.personName(rule.tenantId, rule.ownerId);
    return {
      automationId: rule.id, name: rule.name, issue: view ? { id: view.id, key: view.key, title: view.title } : null,
      owner: { id: rule.ownerId, name: ownerName }, eligibility: { ok: !ineligible, reason: ineligible },
      trigger, conditions, conditionsMet, limits, steps, verdict, summary,
    };
  }

  /** Whether the trigger is about the work item and, for a work-item time trigger, the date it counts from and when it next comes due. */
  private async dryRunTrigger(rule: DryRule, issue: IssueRow | null, timeZone: string, now: Date): Promise<AutomationDryRunView['trigger']> {
    const trigger = rule.trigger;
    const described = describeTrigger(trigger, timeZone);
    if (isTimedTrigger(trigger)) {
      let next: Date | null = null;
      try {
        next = trigger.kind === 'once' ? (Date.parse(trigger.at) > now.getTime() ? new Date(trigger.at) : null) : nextTriggerRun(trigger, timeZone, now);
      } catch {
        next = null;
      }
      const when = next ? new Intl.DateTimeFormat('zh-CN', { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(next) : null;
      return { applies: true, detail: `定时运行（${described}），不针对具体工作项${when ? `；下次 ${when}` : '；不会再运行'}`, basisDate: null, nextDate: next ? localDate(next, timeZone) : null };
    }
    if (!issue) return { applies: false, detail: '没有工作项', basisDate: null, nextDate: null };
    if (trigger.kind !== 'due') {
      return { applies: true, detail: `${described}触发；试运行按该变更刚刚发生在 ${issue.key} 上来判断`, basisDate: null, nextDate: null };
    }
    const basisLabel = automationDueBasisLabels[trigger.basis];
    if (issue.status === 'done' || issue.status === 'cancelled') return { applies: false, detail: '工作项已结束，时间触发不再对它提醒', basisDate: null, nextDate: null };
    let basis: string | null = null;
    switch (trigger.basis) {
      case 'targetDate': basis = issue.targetDate; break;
      case 'plannedEnd': basis = issue.plannedEnd; break;
      case 'committedDueAt': basis = issue.committedDueAt ? localDate(instant(issue.committedDueAt), timeZone) : null; break;
      case 'milestoneDue': {
        const [milestone] = issue.milestoneId ? await this.runtime.db.select({ dueDate: milestones.dueDate, status: milestones.status }).from(milestones)
          .where(and(eq(milestones.tenantId, issue.tenantId), eq(milestones.id, issue.milestoneId))) : [];
        if (milestone && milestone.status !== 'open') return { applies: false, detail: '工作项的里程碑已关闭，不再按它的截止日提醒', basisDate: null, nextDate: null };
        basis = milestone?.dueDate ?? null;
        break;
      }
      case 'stay': {
        const inside = trigger.statusId ? issue.statusId === trigger.statusId : issue.status === trigger.stage;
        if (!inside) {
          const where = trigger.statusId ? '所选状态' : `「${issueStageLabels[trigger.stage!]}」阶段`;
          return { applies: false, detail: `工作项现在不在${where}，停留提醒只对停在那里的工作项计算`, basisDate: null, nextDate: null };
        }
        const [entry] = await this.runtime.db.select({ at: max(issueStatusChanges.createdAt) }).from(issueStatusChanges).where(and(
          eq(issueStatusChanges.tenantId, issue.tenantId), eq(issueStatusChanges.issueId, issue.id),
          trigger.statusId ? eq(issueStatusChanges.toStatusId, trigger.statusId)
            : and(eq(issueStatusChanges.toStage, trigger.stage!), sql`${issueStatusChanges.fromStage} is distinct from ${trigger.stage}`),
        ));
        basis = localDate(instant(entry?.at ?? issue.createdAt), timeZone);
        break;
      }
    }
    if (!basis) return { applies: false, detail: `工作项没有${basisLabel}，不会触发`, basisDate: null, nextDate: null };
    const today = localDate(now, timeZone);
    let next = nextDueDate(trigger, basis, today);
    if (next === today && rule.id) {
      // Today's moment may have fired already; then the next one counts.
      const [fired] = await this.runtime.db.select({ id: automationDueFirings.id }).from(automationDueFirings)
        .where(and(eq(automationDueFirings.automationId, rule.id), eq(automationDueFirings.issueId, issue.id), eq(automationDueFirings.fireKey, `${basis}:${today}`)));
      if (fired) next = nextDueDate(trigger, basis, addDays(today, 1));
    }
    const from = trigger.basis === 'stay' ? `进入的日期为 ${basis}` : `${basisLabel}为 ${basis}`;
    return next
      ? { applies: true, detail: `${from}；按“${described}”，下次在 ${next} ${DUE_FIRE_HOUR}:00 起的扫描中触发`, basisDate: basis, nextDate: next }
      : { applies: false, detail: `${from}；按“${described}”，提醒的日子已经过去且不重复，不会再触发`, basisDate: basis, nextDate: null };
  }

  /** The conditions and the actions of a dry run, as the owner, inside the dry run's transaction. */
  private async simulate(owner: Actor, rule: DryRule, issue: IssueRow | null, view: IssueView | null): Promise<{ conditions: AutomationDryRunCheck[]; steps: AutomationDryRunStep[] }> {
    const names = await this.dryRunNames(owner, rule, issue);
    const nameOf = (id: string | null | undefined) => (id ? names.get(id) ?? '（未知）' : null);
    const conditions = issue ? await this.conditionChecks(owner, rule, issue, nameOf) : [];
    const subject = view ? { id: view.id, key: view.key } : null;
    // The work item as the earlier actions would leave it, so a later action that changes nothing more says so.
    const current = view ? { ...view, labels: [...view.labels] } : null;
    const steps: AutomationDryRunStep[] = [];
    let failed = false;
    for (const [index, action] of rule.actions.entries()) {
      const extras = dryExtras(action, describeAutomationAction(action, id => names.get(id)));
      if (failed) {
        steps.push({ ...runStep(index, action, 'skipped', DRY_STEP_NOT_RUN, subject), ...extras });
        continue;
      }
      try {
        const outcome = await this.previewAction(owner, rule, action, current, nameOf);
        steps.push({ ...runStep(index, action, 'ok', outcome.text, outcome.issue === undefined ? subject : outcome.issue), ...extras, ...outcome.extras });
      } catch (error) {
        if (!(error instanceof DomainError) && !(error instanceof z.ZodError)) throw error;
        failed = true;
        steps.push({ ...runStep(index, action, 'failed', failureText(error), subject, blockersOf(error)), ...extras });
      }
    }
    return { conditions, steps };
  }

  /** Names of the people, statuses, modules and milestones the conditions, the actions and the work item name. */
  private async dryRunNames(owner: Actor, rule: DryRule, issue: IssueRow | null): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const projectId = issue?.projectId ?? rule.projectId;
    if (projectId) {
      const quietly = async <T>(load: () => Promise<T[]>): Promise<T[]> => {
        try {
          return await load();
        } catch (error) {
          if (error instanceof DomainError && error.status < 500) return [];
          throw error;
        }
      };
      for (const status of await quietly(() => this.deps.work.listStatuses(owner, projectId))) names.set(status.id, status.name);
      for (const module of await quietly(() => this.deps.work.listModules(owner, projectId))) names.set(module.id, module.name);
      for (const milestone of await quietly(() => this.deps.work.listMilestones(owner, projectId))) names.set(milestone.id, milestone.name);
    }
    for (const hook of await this.deps.outboundWebhooks.options(owner)) names.set(hook.id, hook.name);
    const personIds = new Set<string>();
    const conditions = storedConditions(rule);
    for (const condition of conditions.fields) if (condition.value && condition.field.endsWith('Id')) personIds.add(condition.value);
    for (const action of rule.actions) if (action.kind === 'assign_role' && action.personId) personIds.add(action.personId);
    if (issue) for (const id of [issue.assigneeId, issue.handlerId, issue.reviewerId, issue.testerId, issue.acceptorId, issue.releaserId]) if (id) personIds.add(id);
    if (personIds.size > 0) {
      for (const person of await this.runtime.db.select({ id: people.id, name: people.name }).from(people)
        .where(and(eq(people.tenantId, owner.tenantId), inArray(people.id, [...personIds])))) names.set(person.id, person.name);
    }
    return names;
  }

  /** Each condition of the rule on the work item, met or not, all of them; the same rules as `issueQualifies`. */
  private async conditionChecks(owner: Actor, rule: DryRule, issue: IssueRow, nameOf: (id: string | null) => string | null): Promise<AutomationDryRunCheck[]> {
    const checks: AutomationDryRunCheck[] = [];
    const conditions = storedConditions(rule);
    const list = (values: readonly string[]) => values.length > 0 ? values.join('、') : '无';
    if (rule.projectId) {
      const names = new Map((await this.runtime.db.select({ id: projects.id, name: projects.name }).from(projects)
        .where(and(eq(projects.tenantId, owner.tenantId), inArray(projects.id, [rule.projectId, issue.projectId])))).map(row => [row.id, row.name]));
      checks.push({
        label: `项目范围：${names.get(rule.projectId) ?? '所选项目'}`, met: issue.projectId === rule.projectId,
        detail: issue.projectId === rule.projectId ? '工作项属于该项目' : `工作项属于「${names.get(issue.projectId) ?? '其他项目'}」`,
      });
    }
    if (conditions.labels.length > 0) {
      checks.push({ label: `标签含任一：${conditions.labels.join('、')}`, met: conditions.labels.some(label => issue.labels.includes(label)), detail: `工作项标签：${list(issue.labels)}` });
    }
    if (conditions.priorities.length > 0) {
      checks.push({
        label: `优先级为：${conditions.priorities.map(value => issuePriorityLabels[value]).join('、')}`, met: conditions.priorities.includes(issue.priority),
        detail: `工作项优先级：${issuePriorityLabels[issue.priority]}`,
      });
    }
    if (conditions.kinds.length > 0) {
      checks.push({ label: `类型为：${conditions.kinds.map(value => issueKindLabels[value]).join('、')}`, met: conditions.kinds.includes(issue.kind), detail: `工作项类型：${issueKindLabels[issue.kind]}` });
    }
    if (conditions.severities.length > 0) {
      checks.push({
        label: `严重程度为：${conditions.severities.map(value => issueSeverityLabels[value]).join('、')}`, met: Boolean(issue.severity && conditions.severities.includes(issue.severity)),
        detail: `工作项严重程度：${issue.severity ? issueSeverityLabels[issue.severity] : '无'}`,
      });
    }
    for (const condition of conditions.fields) {
      const value = condition.field === 'stage' ? issue.status : issue[condition.field];
      const show = (raw: string | null) => raw === null ? '空' : condition.field === 'priority' ? issuePriorityLabels[raw as keyof typeof issuePriorityLabels]
        : condition.field === 'kind' ? issueKindLabels[raw as keyof typeof issueKindLabels] : condition.field === 'stage' ? issueStageLabels[raw as keyof typeof issueStageLabels]
          : nameOf(raw) ?? raw;
      const label = `${automationConditionFieldLabels[condition.field]}${automationConditionOperatorLabels[condition.op]}${condition.value ? ` ${show(condition.value)}` : ''}`;
      checks.push({ label, met: fieldConditionHolds(condition, issue), detail: `工作项的${automationConditionFieldLabels[condition.field]}：${show(value ?? null)}` });
    }
    if (conditions.viewId) {
      if (!this.views) throw new Error('Automation views are not attached');
      try {
        const met = await this.views.matches(owner, conditions.viewId, issue);
        checks.push({ label: '出现在所选视图中', met, detail: met ? '按所有者当前的权限，工作项在视图结果中' : '按所有者当前的权限，工作项不在视图结果中' });
      } catch (error) {
        if (!(error instanceof DomainError) || error.status >= 500) throw error;
        checks.push({ label: '出现在所选视图中', met: false, detail: `视图无法读取（${error.message}），规则会跳过` });
      }
    }
    return checks;
  }

  /**
   * What one action would do, as its owner, checked the way the action itself checks; nothing is changed, sent or run.
   * `issue` is updated to the state the action would leave it in.
   */
  private async previewAction(
    owner: Actor, rule: DryRule, action: AutomationAction, issue: (IssueView & { labels: string[] }) | null, nameOf: (id: string | null) => string | null,
  ): Promise<{ text: string; issue?: AutomationStepIssue | null; extras?: Partial<AutomationDryRunStep> }> {
    const needIssue = () => {
      if (!issue) throw new DomainError(409, 'AUTOMATION_NO_ISSUE', '没有触发它的工作项，无法执行该动作');
      return issue;
    };
    switch (action.kind) {
      case 'notify': {
        if (!issue) return { text: '没有可通知的工作项' };
        const excludeOwner = rule.trigger.kind !== 'due';
        const ids = (await resolveRecipients(this.runtime.db, { tenantId: owner.tenantId, issueId: issue.id, actorId: null }, action.roles))
          .filter(id => (action.digest && !excludeOwner) || id !== rule.ownerId);
        const note = action.roles.includes('actor_manager') ? `；“${automationRecipientRoleLabels.actor_manager}”要等事件发生才知道，未计入` : '';
        if (ids.length === 0) return { text: `没有符合角色的在职收件人${note}`, extras: { recipients: [] } };
        const named = new Map((await this.runtime.db.select({ id: people.id, name: people.name }).from(people)
          .where(and(eq(people.tenantId, owner.tenantId), inArray(people.id, ids)))).map(person => [person.id, person.name]));
        const recipients: NonNullable<AutomationDryRunStep['recipients']> = [];
        for (const personId of ids) {
          let reachable = true;
          try {
            await this.deps.work.getIssue({ tenantId: owner.tenantId, personId }, issue.id);
          } catch (error) {
            if (!(error instanceof DomainError) || error.status >= 500) throw error;
            reachable = false;
          }
          recipients.push({ id: personId, name: named.get(personId) ?? '同事', reachable });
        }
        const sent = recipients.filter(person => person.reachable).length;
        const skipped = recipients.length - sent;
        if (sent === 0) throw new DomainError(409, 'AUTOMATION_NO_RECIPIENT', `${skipped} 位收件人无权查看该工作项，未发送`);
        const done = action.digest ? `将加入 ${sent} 人的晨间摘要` : `将通知 ${sent} 人`;
        return { text: `${done}${skipped > 0 ? `，${skipped} 人无权查看将跳过` : ''}${note}`, extras: { recipients } };
      }
      case 'agent':
        return { text: '将以所有者身份启动 Agent 运行（试运行不会运行模型）', extras: { prompt: action.prompt.length > 200 ? `${action.prompt.slice(0, 200)}…` : action.prompt } };
      case 'webhook': {
        const target = await this.deps.outboundWebhooks.automationTarget(owner.tenantId, action.webhookId);
        if (!target) throw new DomainError(404, 'OUTBOUND_WEBHOOK_NOT_FOUND', '出站 Webhook 不存在或已被删除');
        if (!target.enabled) throw new DomainError(409, 'OUTBOUND_WEBHOOK_DISABLED', `出站 Webhook「${target.name}」已停用`);
        return { text: `将调用出站 Webhook「${target.name}」${target.host ? `（${target.host}）` : ''}，试运行不会发送`, extras: { webhook: { name: target.name, host: target.host } } };
      }
      case 'create_issue': {
        if (action.asChild && !issue) throw new DomainError(409, 'AUTOMATION_NO_ISSUE', '没有触发它的工作项，不能作为子项新建');
        const projectId = action.asChild ? issue!.projectId : rule.projectId ?? issue?.projectId;
        if (!projectId) throw new DomainError(409, 'AUTOMATION_PROJECT_REQUIRED', '不知道在哪个项目新建，请为自动化选择项目范围');
        const { project } = await this.deps.work.requireWritableProject(owner, projectId);
        const fill = (template: string) => template.replaceAll('{{key}}', issue?.key ?? '').replaceAll('{{title}}', issue?.title ?? '').trim();
        const title = fill(action.title).slice(0, 200) || action.title;
        return {
          text: `将在「${project.name}」新建${issueKindLabels[action.issueKind]}「${title}」${action.asChild ? `，作为 ${issue!.key} 的子项` : ''}`,
          issue: null,
          extras: { changes: [{ label: '新建工作项', from: null, to: `${issueKindLabels[action.issueKind]}「${title}」` }] },
        };
      }
      case 'set_field': {
        const current = needIssue();
        const label = automationSetFieldLabels[action.field];
        if (current[action.field] === action.value) return { text: `${label}已是目标值，无需改动` };
        await this.deps.work.checkIssueUpdate(owner, current.id, { [action.field]: action.value });
        const show = (value: string | null) => value === null ? null : action.field === 'priority' ? issuePriorityLabels[value as keyof typeof issuePriorityLabels]
          : action.field === 'kind' ? issueKindLabels[value as keyof typeof issueKindLabels] : action.field === 'severity' ? issueSeverityLabels[value as keyof typeof issueSeverityLabels]
            : nameOf(value);
        const change = { label, from: show(current[action.field]), to: show(action.value) };
        (current as Record<string, unknown>)[action.field] = action.value;
        return { text: `将把${label}从「${change.from ?? '空'}」改为「${change.to ?? '空'}」`, extras: { changes: [change] } };
      }
      case 'labels': {
        const current = needIssue();
        const labels = mergeLabels(current.labels, action.add, action.remove);
        if (sameLabels(labels, current.labels)) return { text: '标签已符合，无需改动' };
        await this.deps.work.checkIssueUpdate(owner, current.id, { labels });
        const change = { label: '标签', from: current.labels.join('、') || null, to: labels.join('、') || null };
        current.labels = labels;
        return { text: `将${labelsText(action, '加上', '去掉')}`, extras: { changes: [change] } };
      }
      case 'assign_role': {
        const current = needIssue();
        const field = `${action.role}Id` as const;
        const role = issueRoleLabels[action.role];
        const personId = action.useDefaultRule ? await this.deps.work.defaultRolePerson(owner, current.id, action.role) : action.personId;
        if (!personId) throw new DomainError(409, 'AUTOMATION_NO_DEFAULT_HANDLER', `默认处理人规则没有为该工作项找到合适的${role}`);
        const name = await this.personName(owner.tenantId, personId);
        if (current[field] === personId) return { text: `${role}已是${name}，无需改动` };
        await this.deps.work.checkIssueUpdate(owner, current.id, { [field]: personId });
        const change = { label: role, from: current[field] ? await this.personName(owner.tenantId, current[field]!) : null, to: name };
        current[field] = personId;
        return { text: `将把${role}设为${name}`, extras: { changes: [change] } };
      }
      case 'transition': {
        const current = needIssue();
        if (current.statusId === action.statusId) return { text: `已在「${current.statusName}」，无需流转` };
        const target = (await this.deps.work.listStatuses(owner, current.projectId)).find(status => status.id === action.statusId);
        if (!target || target.archived) throw new DomainError(409, 'AUTOMATION_TRANSITION_TARGET_MISSING', '目标状态已不存在或已停用');
        if (target.stage !== current.status && !['backlog', 'active', 'review', 'done'].includes(target.stage)) {
          throw new DomainError(409, 'AUTOMATION_TRANSITION_TARGET_INVALID', `自动化不能把工作项流转到「${target.name}」`);
        }
        const check = await this.deps.work.checkIssueTransition(owner, current.id, { statusId: target.id }, { note: action.note ?? `由自动化「${rule.name}」流转`, via: 'automation' });
        if (check.refusal) throw new DomainError(409, check.refusal.code, check.refusal.message);
        if (!check.allowed) throw transitionBlockedError(check.blockers);
        const change = { label: '状态', from: current.statusName, to: target.name };
        Object.assign(current, { statusId: target.id, statusName: target.name, status: target.stage });
        return { text: `将从「${change.from}」流转到「${target.name}」，门禁检查通过`, extras: { changes: [change] } };
      }
    }
  }

  /**
   * Why a rule did not run, or failed, in structured reasons: its state (off, paused, locked), its recent runs and, with
   * a work item (or for a scheduled rule), a dry run of it now. For the rule's owner.
   */
  async explain(actor: Actor, id: string, issueId: string | null): Promise<{
    automation: { id: string; name: string; enabled: boolean; locked: boolean; pausedReason: string | null };
    reasons: Array<{ code: string; message: string }>;
    recentRuns: Array<{ startedAt: string; status: AutomationRunView['status']; detail: string; steps: AutomationRunStep[] }>;
    dryRun: AutomationDryRunView | null;
  }> {
    const [row] = await this.runtime.db.select().from(automations)
      .where(and(eq(automations.tenantId, actor.tenantId), eq(automations.id, id), eq(automations.ownerId, actor.personId)));
    if (!row) throw new DomainError(404, 'AUTOMATION_NOT_FOUND', '自动化不存在');
    const reasons: Array<{ code: string; message: string }> = [];
    if (row.lockedBy) reasons.push({ code: 'locked', message: `已被管理员停用：${row.pausedReason ?? '未说明原因'}。需管理员解除后才能启用` });
    else if (!row.enabled) {
      reasons.push(row.pausedReason
        ? { code: 'paused', message: `已暂停：${row.pausedReason}。原因消除后，在“自动化”页打开开关即可恢复` }
        : { code: 'disabled', message: '规则已关闭，打开开关后才会运行' });
    }
    const page = await this.runs(actor, id, {});
    const issueKey = issueId ? (await this.issueRef(actor.tenantId, issueId))?.key ?? null : null;
    // About this work item: its steps name it, or a time trigger's detail starts with its number.
    const about = (run: AutomationRunView) => !issueId || run.steps.some(step => step.issue?.id === issueId) || Boolean(issueKey && run.detail.startsWith(`${issueKey}：`));
    const recent = page.items.filter(about).slice(0, 5);
    const latest = recent[0];
    if (latest?.status === 'failed') {
      const step = latest.steps.find(candidate => candidate.result === 'failed');
      reasons.push({
        code: 'last_run_failed',
        message: step ? `最近一次运行（${latest.startedAt}）在第 ${step.index} 步「${automationActionKindLabels[step.kind]}」失败：${step.reason}` : `最近一次运行（${latest.startedAt}）失败：${latest.detail}`,
      });
      for (const blocker of step?.blockers ?? []) reasons.push({ code: `blocker:${blocker.code}`, message: blocker.message });
    } else if (latest?.status === 'skipped') {
      reasons.push({ code: 'last_run_skipped', message: `最近一次被跳过（${latest.startedAt}）：${latest.detail}` });
    }
    let dryRun: AutomationDryRunView | null = null;
    if (issueId || isTimedTrigger(row.trigger)) {
      try {
        dryRun = await this.dryRun(actor, id, { issueId });
      } catch (error) {
        if (!(error instanceof DomainError) || error.status >= 500) throw error;
        reasons.push({ code: 'dry_run_unavailable', message: `无法对它试运行：${error.message}` });
      }
    }
    if (dryRun) {
      if (!dryRun.eligibility.ok) reasons.push({ code: 'owner_ineligible', message: `所有者现在不能运行它：${dryRun.eligibility.reason}` });
      if (!dryRun.trigger.applies) reasons.push({ code: 'trigger_not_applicable', message: dryRun.trigger.detail });
      for (const check of dryRun.conditions.filter(candidate => !candidate.met)) reasons.push({ code: 'condition_not_met', message: `条件不满足：${check.label}（${check.detail}）` });
      // Being off or locked is already said above.
      const stateSaid = reasons.some(reason => reason.code === 'disabled' || reason.code === 'paused' || reason.code === 'locked');
      for (const limit of dryRun.limits.slice(stateSaid && (row.lockedBy || !row.enabled) ? 1 : 0)) reasons.push({ code: 'limit', message: limit });
      const failing = dryRun.steps.find(step => step.result === 'failed');
      if (failing) {
        reasons.push({ code: 'step_would_fail', message: `按现在的数据，第 ${failing.index} 步「${automationActionKindLabels[failing.kind]}」会失败：${failing.reason}` });
      }
    }
    if (reasons.length === 0) {
      const waiting = row.trigger.kind === 'event' || row.trigger.kind === 'field_changed'
        ? `按现在的数据它会运行。若一直没触发，说明此后还没有发生“${describeTrigger(row.trigger, await this.timeZone(actor.tenantId))}”的变更，或变更发生时条件还不满足（条件按处理事件时的工作项判断）`
        : dryRun?.trigger.nextDate ? `按现在的数据它会运行，下次在 ${dryRun.trigger.nextDate}` : '按现在的数据没有发现阻止它运行的原因';
      reasons.push({ code: issueId || isTimedTrigger(row.trigger) ? 'would_run' : 'need_issue', message: issueId || isTimedTrigger(row.trigger) ? waiting : '没有发现规则层面的问题；指定一条工作项可以逐条检查条件和动作' });
    }
    return {
      automation: { id: row.id, name: row.name, enabled: row.enabled, locked: row.lockedBy !== null, pausedReason: row.pausedReason },
      reasons, recentRuns: recent.map(run => ({ startedAt: run.startedAt, status: run.status, detail: run.detail, steps: run.steps })), dryRun,
    };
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
    runId: run.runId, costUsd, steps: run.steps ?? [],
  };
}

/** The parts of a dry-run step beyond the run's own, empty until the action fills them. */
function dryExtras(action: AutomationAction, description = describeAutomationAction(action)): Omit<AutomationDryRunStep, keyof AutomationRunStep> {
  return { description, changes: [], recipients: null, webhook: null, prompt: null };
}

function runStep(
  index: number, action: AutomationAction, result: AutomationRunStep['result'], reason: string, issue: AutomationStepIssue | null,
  blockers: AutomationRunStep['blockers'] = [],
): AutomationRunStep {
  return { index: index + 1, kind: action.kind, result, reason: reason.slice(0, 1000), issue, blockers };
}

/** A refused transition's unmet conditions, every one of them. */
function blockersOf(error: unknown): AutomationRunStep['blockers'] {
  if (!(error instanceof DomainError)) return [];
  const blockers = error.details?.blockers;
  return Array.isArray(blockers) ? (blockers as Array<{ code: string; message: string }>).map(({ code, message }) => ({ code, message })) : [];
}

function sameLabels(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((label, index) => label === right[index]);
}

function labelsText(action: Extract<AutomationAction, { kind: 'labels' }>, add: string, remove: string): string {
  return [action.add.length ? `${add} ${action.add.join('、')}` : '', action.remove.length ? `${remove} ${action.remove.join('、')}` : ''].filter(Boolean).join('，');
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
