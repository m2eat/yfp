import {
  agentOrganizationSettingsInputSchema,
  agentPolicyInputSchema,
  agentRiskLevelSchema,
  agentScopeKindSchema,
  agentChannelSchema,
  agentToolDomainSchema,
  type Actor,
  type AgentOrganizationSettings,
  type AgentPolicyInput,
  type AgentPolicySettings,
  type AgentPolicyView,
  type AgentUsageRowView,
  type AgentUsageView,
  type EffectiveAgentPolicyView,
} from '@yfp/contracts';
import { agentPolicies, agentRunLinks, assistantModels, auditEvents, mcpToolCalls, people, runs, tenants, type Runtime } from '@yfp/database';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { EVERYONE_ROLE, type AccessService } from './access.js';
import { DomainError } from './errors.js';
import { hasOrganizationAdmin } from './grants.js';
import { moduleReadDatabase, tenantTransaction, type ModuleTransaction } from './tenant-transaction.js';

type Executor = Runtime['db'] | ModuleTransaction;
type PolicyRow = typeof agentPolicies.$inferSelect;

const RISK_ORDER = agentRiskLevelSchema.options;
const ALL_SCOPES = agentScopeKindSchema.options;
const ALL_CHANNELS = agentChannelSchema.options;

const managing: AgentPolicySettings = {
  enabled: true, modelIds: [], dailyRuns: null, monthlyRuns: null, dailyCostUsd: null, monthlyCostUsd: null,
  scopes: [...ALL_SCOPES], toolDomains: [], maxRisk: 'confirm', channels: [...ALL_CHANNELS], allowAutomation: true,
};

/** Built-in quota for people who do not manage: runs and model cost, so a new organization's spend has a ceiling. */
const selfService = { maxRisk: 'direct', allowAutomation: false, dailyRuns: 50, dailyCostUsd: 2, monthlyCostUsd: 20 } as const;

/**
 * Built-in defaults: people who manage get the full Agent; everyone else gets the self-service Agent on their own
 * work with daily run and daily/monthly cost quotas. Organizations change these per role or per person, and can turn
 * the Agent off for everyone with the organization switch.
 */
const defaultPolicies: Record<string, AgentPolicySettings> = {
  'identity.organization-admin': managing,
  'identity.department-head': managing,
  'identity.team-lead': managing,
  'work.project-manager': managing,
  'reports.team-manager': { ...managing, scopes: ['personal', 'team'] },
  // Members may ask about their own tasks in the project; manager-only tools stay unavailable to them.
  'work.project-member': { ...managing, ...selfService, scopes: ['personal', 'project'] },
  [EVERYONE_ROLE]: { ...managing, ...selfService, scopes: ['personal'] },
};

const ORGANIZATION_OFF = '组织已暂停使用 Agent，请联系管理员。';

const disabled: AgentPolicySettings = { ...managing, enabled: false, scopes: ['personal'], maxRisk: 'read', allowAutomation: false };

function fromRow(row: PolicyRow): AgentPolicySettings {
  return {
    enabled: row.enabled,
    modelIds: row.modelIds,
    dailyRuns: row.dailyRuns,
    monthlyRuns: row.monthlyRuns,
    dailyCostUsd: row.dailyCostUsd,
    monthlyCostUsd: row.monthlyCostUsd,
    scopes: agentScopeKindSchema.array().parse(row.scopes),
    toolDomains: row.toolDomains.filter(domain => agentToolDomainSchema.safeParse(domain).success) as AgentPolicySettings['toolDomains'],
    maxRisk: row.maxRisk,
    channels: agentChannelSchema.array().parse(row.channels),
    allowAutomation: row.allowAutomation,
  };
}

/** Unlimited (null / empty "all") wins; otherwise the most generous value. Disabled policies do not contribute. */
export function mergeAgentPolicies(policies: AgentPolicySettings[]): AgentPolicySettings {
  const enabled = policies.filter(policy => policy.enabled);
  if (enabled.length === 0) return disabled;
  const loosest = (values: Array<number | null>) => values.some(value => value === null) ? null : Math.max(...values as number[]);
  const unionOrAll = <T>(lists: T[][]) => lists.some(list => list.length === 0) ? [] : [...new Set(lists.flat())];
  return {
    enabled: true,
    modelIds: unionOrAll(enabled.map(policy => policy.modelIds)),
    dailyRuns: loosest(enabled.map(policy => policy.dailyRuns)),
    monthlyRuns: loosest(enabled.map(policy => policy.monthlyRuns)),
    dailyCostUsd: loosest(enabled.map(policy => policy.dailyCostUsd)),
    monthlyCostUsd: loosest(enabled.map(policy => policy.monthlyCostUsd)),
    scopes: ALL_SCOPES.filter(scope => enabled.some(policy => policy.scopes.includes(scope))),
    toolDomains: unionOrAll(enabled.map(policy => policy.toolDomains)),
    maxRisk: RISK_ORDER[Math.max(...enabled.map(policy => RISK_ORDER.indexOf(policy.maxRisk)))]!,
    channels: ALL_CHANNELS.filter(channel => enabled.some(policy => policy.channels.includes(channel))),
    allowAutomation: enabled.some(policy => policy.allowAutomation),
  };
}

/** Why a run cannot start under this policy and usage, or null. */
export function agentBlockedReason(policy: AgentPolicySettings, usage: AgentUsageView): string | null {
  if (!policy.enabled) return '你的账号未开通 Agent，请联系管理员。';
  if (policy.dailyRuns !== null && usage.todayRuns >= policy.dailyRuns) return `今日 Agent 次数已用完（${policy.dailyRuns} 次），明天恢复。`;
  if (policy.monthlyRuns !== null && usage.monthRuns >= policy.monthlyRuns) return `本月 Agent 次数已用完（${policy.monthlyRuns} 次）。`;
  if (policy.dailyCostUsd !== null && usage.todayCostUsd >= policy.dailyCostUsd) return `今日 Agent 费用已达上限（$${policy.dailyCostUsd}），明天恢复。`;
  if (policy.monthlyCostUsd !== null && usage.monthCostUsd >= policy.monthlyCostUsd) return `本月 Agent 费用已达上限（$${policy.monthlyCostUsd}）。`;
  return null;
}

export class AgentPolicyService {
  constructor(private readonly runtime: Runtime, private readonly access: AccessService) {}

  async effective(actor: Actor, db: Executor = moduleReadDatabase(this.runtime)): Promise<EffectiveAgentPolicyView> {
    if (!await this.organizationEnabled(actor.tenantId, db)) {
      return { ...disabled, source: { kind: 'roles', roles: [] }, usage: await this.usage(actor, db), blockedReason: ORGANIZATION_OFF };
    }
    const [personRow] = await db.select().from(agentPolicies).where(and(
      eq(agentPolicies.tenantId, actor.tenantId), eq(agentPolicies.subjectType, 'person'), eq(agentPolicies.subjectKey, actor.personId),
    ));
    const usage = await this.usage(actor, db);
    if (personRow) {
      const settings = fromRow(personRow);
      return { ...settings, source: { kind: 'person' }, usage, blockedReason: agentBlockedReason(settings, usage) };
    }
    const roles = (await this.access.effective(actor, db)).roles;
    const rows = roles.length === 0 ? [] : await db.select().from(agentPolicies).where(and(
      eq(agentPolicies.tenantId, actor.tenantId), eq(agentPolicies.subjectType, 'role'), inArray(agentPolicies.subjectKey, roles.map(role => role.key)),
    ));
    const byKey = new Map(rows.map(row => [row.subjectKey, fromRow(row)]));
    const contributing = roles.flatMap(role => {
      const policy = byKey.get(role.key) ?? defaultPolicies[role.key];
      return policy ? [{ role, policy }] : [];
    });
    const settings = mergeAgentPolicies(contributing.map(entry => entry.policy));
    return {
      ...settings,
      source: { kind: 'roles', roles: contributing.filter(entry => entry.policy.enabled).map(entry => ({ key: entry.role.key, name: entry.role.name })) },
      usage,
      blockedReason: agentBlockedReason(settings, usage),
    };
  }

  /**
   * Runs started today and this month (interactive runs; background tasks count toward cost only), in the tenant's time
   * zone. MCP tool calls that change work or prepare a confirmation each count as one run; MCP reads and the MCP
   * channel itself have no model cost.
   */
  async usage(actor: Actor, db: Executor = moduleReadDatabase(this.runtime)): Promise<AgentUsageView> {
    const [tenant] = await db.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, actor.tenantId));
    const zone = tenant?.timezone ?? 'Asia/Shanghai';
    const monthStart = sql`(date_trunc('month', now() at time zone ${zone}) at time zone ${zone})`;
    const dayStart = sql`(date_trunc('day', now() at time zone ${zone}) at time zone ${zone})`;
    const cost = sql`coalesce((${agentRunLinks.usage}->>'costUsd')::double precision, 0)`;
    const [row] = await db.select({
      todayRuns: sql<number>`count(*) filter (where ${runs.task} is null and ${runs.createdAt} >= ${dayStart})`,
      monthRuns: sql<number>`count(*) filter (where ${runs.task} is null)`,
      todayCost: sql<number>`coalesce(sum(${cost}) filter (where ${runs.createdAt} >= ${dayStart}), 0)`,
      monthCost: sql<number>`coalesce(sum(${cost}), 0)`,
    }).from(runs)
      .innerJoin(agentRunLinks, and(eq(agentRunLinks.tenantId, runs.tenantId), eq(agentRunLinks.runId, runs.id)))
      .where(and(eq(runs.tenantId, actor.tenantId), eq(runs.actorId, actor.personId), sql`${runs.createdAt} >= ${monthStart}`));
    const [mcp] = await db.select({
      today: sql<number>`count(*) filter (where ${mcpToolCalls.createdAt} >= ${dayStart})`,
      month: sql<number>`count(*)`,
    }).from(mcpToolCalls).where(and(
      eq(mcpToolCalls.tenantId, actor.tenantId), eq(mcpToolCalls.personId, actor.personId), eq(mcpToolCalls.counted, true),
      sql`${mcpToolCalls.createdAt} >= ${monthStart}`,
    ));
    return {
      todayRuns: Number(row?.todayRuns ?? 0) + Number(mcp?.today ?? 0),
      monthRuns: Number(row?.monthRuns ?? 0) + Number(mcp?.month ?? 0),
      todayCostUsd: Number(row?.todayCost ?? 0),
      monthCostUsd: Number(row?.monthCost ?? 0),
    };
  }

  /** A person's effective policy as an administrator sees it. */
  async effectiveFor(actor: Actor, personId: string): Promise<EffectiveAgentPolicyView> {
    const db = moduleReadDatabase(this.runtime);
    await this.requireAdmin(actor, db);
    const [person] = await db.select({ id: people.id }).from(people).where(and(eq(people.tenantId, actor.tenantId), eq(people.id, personId)));
    if (!person) throw new DomainError(404, 'PERSON_NOT_FOUND', '人员不存在');
    return this.effective({ tenantId: actor.tenantId, personId }, db);
  }

  /**
   * This month's Agent runs and cost per person: everyone for organization admins, otherwise the people the viewer
   * may see (requires the `agent.usage.read` capability).
   */
  async usageReport(actor: Actor, visiblePeople: (actor: Actor) => Promise<string[] | 'all'>): Promise<AgentUsageRowView[]> {
    const db = moduleReadDatabase(this.runtime);
    if (!await this.access.hasCapability(actor, 'agent.usage.read', db)) {
      throw new DomainError(403, 'CAPABILITY_REQUIRED', '需要“查看 Agent 用量”能力');
    }
    const visible = await hasOrganizationAdmin(db, actor) ? 'all' : await visiblePeople(actor);
    if (visible !== 'all' && visible.length === 0) return [];
    const [tenant] = await db.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, actor.tenantId));
    const zone = tenant?.timezone ?? 'Asia/Shanghai';
    const rows = await db.select({
      personId: runs.actorId,
      name: people.name,
      runs: sql<number>`count(*) filter (where ${runs.task} is null)`,
      costUsd: sql<number>`coalesce(sum(coalesce((${agentRunLinks.usage}->>'costUsd')::double precision, 0)), 0)`,
      lastRunAt: sql<string | null>`max(${runs.createdAt})`,
    }).from(runs)
      .innerJoin(agentRunLinks, and(eq(agentRunLinks.tenantId, runs.tenantId), eq(agentRunLinks.runId, runs.id)))
      .innerJoin(people, and(eq(people.tenantId, runs.tenantId), eq(people.id, runs.actorId)))
      .where(and(
        eq(runs.tenantId, actor.tenantId),
        sql`${runs.createdAt} >= (date_trunc('month', now() at time zone ${zone}) at time zone ${zone})`,
        visible === 'all' ? undefined : inArray(runs.actorId, visible),
      ))
      .groupBy(runs.actorId, people.name)
      .orderBy(sql`3 desc`);
    const mcpRows = await db.select({
      personId: mcpToolCalls.personId, name: people.name, calls: sql<number>`count(*)`, lastAt: sql<string | null>`max(${mcpToolCalls.createdAt})`,
    }).from(mcpToolCalls)
      .innerJoin(people, and(eq(people.tenantId, mcpToolCalls.tenantId), eq(people.id, mcpToolCalls.personId)))
      .where(and(
        eq(mcpToolCalls.tenantId, actor.tenantId), eq(mcpToolCalls.counted, true),
        sql`${mcpToolCalls.createdAt} >= (date_trunc('month', now() at time zone ${zone}) at time zone ${zone})`,
        visible === 'all' ? undefined : inArray(mcpToolCalls.personId, visible),
      ))
      .groupBy(mcpToolCalls.personId, people.name);
    const latest = (left: string | null, right: string | null) => !left ? right : !right ? left : Date.parse(left) >= Date.parse(right) ? left : right;
    const merged = new Map(rows.map(row => [row.personId, { personId: row.personId, name: row.name, runs: Number(row.runs), costUsd: Number(row.costUsd), lastRunAt: row.lastRunAt }]));
    for (const row of mcpRows) {
      const current = merged.get(row.personId) ?? { personId: row.personId, name: row.name, runs: 0, costUsd: 0, lastRunAt: null };
      merged.set(row.personId, { ...current, runs: current.runs + Number(row.calls), lastRunAt: latest(current.lastRunAt, row.lastAt) });
    }
    return [...merged.values()].sort((left, right) => right.runs - left.runs).map(row => ({
      ...row, lastRunAt: row.lastRunAt ? new Date(row.lastRunAt).toISOString() : null,
    }));
  }

  /** Role policies (built-in defaults where unset) followed by personal overrides. */
  async list(actor: Actor): Promise<AgentPolicyView[]> {
    const db = moduleReadDatabase(this.runtime);
    await this.requireAdmin(actor, db);
    const [rows, roles] = await Promise.all([
      db.select().from(agentPolicies).where(eq(agentPolicies.tenantId, actor.tenantId)),
      this.access.listRoles(actor),
    ]);
    const roleRows = new Map(rows.filter(row => row.subjectType === 'role').map(row => [row.subjectKey, row]));
    const rolePolicies = roles.filter(role => !role.archived).map(role => {
      const row = roleRows.get(role.key);
      const settings = row ? fromRow(row) : defaultPolicies[role.key] ?? { ...disabled };
      return { ...settings, subjectType: 'role' as const, subjectKey: role.key, subjectName: role.name, configured: Boolean(row), version: row?.rowVersion ?? 0 };
    });
    const personRows = rows.filter(row => row.subjectType === 'person');
    const names = personRows.length === 0 ? new Map<string, string>() : new Map((await db.select({ id: people.id, name: people.name }).from(people)
      .where(and(eq(people.tenantId, actor.tenantId), inArray(people.id, personRows.map(row => row.subjectKey))))).map(row => [row.id, row.name]));
    const personPolicies = personRows.map(row => ({
      ...fromRow(row), subjectType: 'person' as const, subjectKey: row.subjectKey,
      subjectName: names.get(row.subjectKey) ?? '已删除人员', configured: true, version: row.rowVersion,
    })).sort((left, right) => left.subjectName.localeCompare(right.subjectName, 'zh-CN'));
    return [...rolePolicies, ...personPolicies];
  }

  async setPolicy(actor: Actor, subjectType: 'role' | 'person', subjectKey: string, input: AgentPolicyInput): Promise<AgentPolicyView> {
    const { version, ...settings } = agentPolicyInputSchema.parse(input);
    await tenantTransaction(this.runtime, actor, 'agent', 'agent.set_policy', async tx => {
      await this.requireAdmin(actor, tx);
      if (subjectType === 'role') {
        const role = (await this.access.listRoles(actor)).find(candidate => candidate.key === subjectKey && !candidate.archived);
        if (!role) throw new DomainError(404, 'ACCESS_ROLE_NOT_FOUND', '角色不存在或已停用');
      } else {
        const [person] = await tx.select({ id: people.id }).from(people).where(and(eq(people.tenantId, actor.tenantId), eq(people.id, subjectKey)));
        if (!person) throw new DomainError(404, 'PERSON_NOT_FOUND', '人员不存在');
      }
      if (settings.modelIds.length > 0) {
        const models = await tx.select({ id: assistantModels.id }).from(assistantModels)
          .where(and(eq(assistantModels.tenantId, actor.tenantId), inArray(assistantModels.id, settings.modelIds)));
        if (models.length !== new Set(settings.modelIds).size) throw new DomainError(400, 'AGENT_POLICY_MODEL_UNKNOWN', '所选模型不存在');
      }
      const where = and(eq(agentPolicies.tenantId, actor.tenantId), eq(agentPolicies.subjectType, subjectType), eq(agentPolicies.subjectKey, subjectKey));
      const [current] = await tx.select({ rowVersion: agentPolicies.rowVersion }).from(agentPolicies).where(where).for('update');
      if ((current?.rowVersion ?? 0) !== version) throw new DomainError(409, 'AGENT_POLICY_VERSION_CONFLICT', 'Agent 策略已被其他操作更新，请刷新后重试');
      const values = { ...settings, modelIds: [...new Set(settings.modelIds)], updatedAt: new Date().toISOString() };
      if (current) {
        await tx.update(agentPolicies).set({ ...values, rowVersion: sql`${agentPolicies.rowVersion} + 1` }).where(where);
      } else {
        await tx.insert(agentPolicies).values({ tenantId: actor.tenantId, subjectType, subjectKey, ...values });
      }
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId, actorId: actor.personId, action: 'agent_policy.updated', entityId: actor.tenantId,
        details: { subjectType, subjectKey, enabled: settings.enabled, maxRisk: settings.maxRisk, scopes: settings.scopes },
      });
    });
    return (await this.list(actor)).find(policy => policy.subjectType === subjectType && policy.subjectKey === subjectKey)!;
  }

  /** Drops a personal override, or returns a role to its built-in default. */
  async resetPolicy(actor: Actor, subjectType: 'role' | 'person', subjectKey: string): Promise<void> {
    await tenantTransaction(this.runtime, actor, 'agent', 'agent.reset_policy', async tx => {
      await this.requireAdmin(actor, tx);
      await tx.delete(agentPolicies).where(and(
        eq(agentPolicies.tenantId, actor.tenantId), eq(agentPolicies.subjectType, subjectType), eq(agentPolicies.subjectKey, subjectKey),
      ));
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId, actorId: actor.personId, action: 'agent_policy.reset', entityId: actor.tenantId, details: { subjectType, subjectKey },
      });
    });
  }

  /** The organization-wide switch, for administrators. */
  async organization(actor: Actor): Promise<AgentOrganizationSettings> {
    const db = moduleReadDatabase(this.runtime);
    await this.requireAdmin(actor, db);
    return { enabled: await this.organizationEnabled(actor.tenantId, db) };
  }

  /** Turns the Agent on or off for the whole organization; off stops new runs, MCP calls and Agent automations. */
  async setOrganization(actor: Actor, input: AgentOrganizationSettings): Promise<AgentOrganizationSettings> {
    const { enabled } = agentOrganizationSettingsInputSchema.parse(input);
    await tenantTransaction(this.runtime, actor, 'agent', 'agent.set_organization', async tx => {
      await this.requireAdmin(actor, tx);
      await tx.update(tenants).set({ agentEnabled: enabled }).where(eq(tenants.id, actor.tenantId));
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId, actorId: actor.personId, action: 'agent_policy.organization_switched', entityId: actor.tenantId, details: { enabled },
      });
    });
    return { enabled };
  }

  private async organizationEnabled(tenantId: string, db: Executor): Promise<boolean> {
    const [tenant] = await db.select({ agentEnabled: tenants.agentEnabled }).from(tenants).where(eq(tenants.id, tenantId));
    return tenant?.agentEnabled ?? false;
  }

  private async requireAdmin(actor: Actor, db: Executor): Promise<void> {
    if (!await hasOrganizationAdmin(db, actor)) throw new DomainError(403, 'ORG_ADMIN_REQUIRED', '该操作需要组织管理员权限');
  }
}
