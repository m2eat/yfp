import {
  agentRiskLevelSchema,
  type Actor,
  type AgentChannel,
  type AgentRiskLevel,
  type AssistantScope,
  type AssistantScopeInput,
  type AssistantSourceRef,
  type EffectiveAgentPolicyView,
} from '@yfp/contracts';
import { z } from 'zod';
import type { AgentContributionRegistry } from './agent-contributions.js';
import { agentScopeKind } from './agent.js';
import { commandToolAvailable, commandToolEntries, invokeCommandTool, type CommandToolEntry } from './command-tools.js';
import type { CommandBus, CommandToolCall, ToolVia } from './commands.js';
import { DomainError } from './errors.js';

/**
 * The command-generated tools as an external channel sees them (the seam F1.5's MCP server builds on): listed for one
 * person, channel and scope with their JSON Schema, risk and description, and called by name. Hand-written Agent tools
 * are not offered here: they depend on the built-in Agent's run.
 */

/** A channel through which tools are called: the Agent policy's channels, including `mcp`. */
export type ToolChannel = AgentChannel;

export type CatalogTool = {
  name: string;
  description: string;
  risk: AgentRiskLevel;
  scopes: readonly string[];
  inputSchema: Record<string, unknown>;
};

/** Hooks a channel may supply for a call; without them the call records nothing beyond its command activity. */
export type CatalogCallOptions = {
  /** The run (or MCP client) the activity or pending confirmation is attributed to. */
  via: ToolVia;
  checkpoint?: () => Promise<void>;
  emit?: (type: string, payload: Record<string, unknown>) => Promise<void>;
  recordSources?: (refs: AssistantSourceRef[]) => Promise<void>;
};

type PolicyReader = { effective(actor: Actor): Promise<EffectiveAgentPolicyView> };
type CapabilityReader = { hasCapability(actor: Actor, capability: 'data.export'): Promise<boolean> };

export class CommandToolCatalog {
  constructor(
    private readonly commands: CommandBus,
    private readonly registry: AgentContributionRegistry,
    private readonly policy: PolicyReader | null = null,
    private readonly capabilities: CapabilityReader | null = null,
  ) {}

  /**
   * The tools this person may call through this channel in this scope: the scope must authorize them, their owner be
   * enabled, Agent policy allow the scope kind, channel, tool domain and risk, and each tool be available to them now.
   */
  async listToolsFor(actor: Actor, channel: ToolChannel, scopeInput: AssistantScopeInput): Promise<CatalogTool[]> {
    const { entries } = await this.allowed(actor, channel, scopeInput);
    return entries.map(entry => ({
      name: entry.name,
      description: entry.description,
      risk: entry.risk,
      scopes: entry.scopes,
      inputSchema: z.toJSONSchema(entry.inputSchema) as Record<string, unknown>,
    }));
  }

  /** A generated tool's own declaration — scopes, risk and input schema — without checking who may use it. */
  describe(name: string): CatalogTool | null {
    const entry = commandToolEntries(this.commands).find(candidate => candidate.name === name);
    if (!entry) return null;
    return {
      name: entry.name, description: entry.description, risk: entry.risk, scopes: entry.scopes,
      inputSchema: z.toJSONSchema(entry.inputSchema) as Record<string, unknown>,
    };
  }

  /**
   * Calls one tool by name under the same checks as listing it. A read answers directly; a direct command executes and
   * is recorded as an activity; a confirm command (or one the Agent always has confirmed) only prepares a pending
   * activity and answers with its preview — the person confirms it on the Web or a Feishu card.
   */
  async callTool(
    actor: Actor, channel: ToolChannel, scopeInput: AssistantScopeInput, name: string, input: unknown, options: CatalogCallOptions,
  ): Promise<unknown> {
    const { scope, entries } = await this.allowed(actor, channel, scopeInput);
    const entry = entries.find(candidate => candidate.name === name);
    if (!entry && await this.bulkDenied(actor, channel, name)) {
      throw new DomainError(403, 'CAPABILITY_REQUIRED', `工具 "${name}" 会批量读取数据，需要“导出数据”能力，请联系管理员`);
    }
    if (!entry) throw new DomainError(403, 'ASSISTANT_CAPABILITY_UNAVAILABLE', `工具 "${name}" 当前不可用`);
    const call: CommandToolCall = {
      actor, scope, via: options.via,
      checkpoint: options.checkpoint ?? (async () => {}),
      emit: options.emit ?? (async () => {}),
      recordSources: options.recordSources ?? (async () => {}),
      bindTarget: ref => this.registry.authorizeTarget(actor, scope, ref),
    };
    return invokeCommandTool(this.commands, entry, call, input);
  }

  private async allowed(actor: Actor, channel: ToolChannel, scopeInput: AssistantScopeInput): Promise<{ scope: AssistantScope; entries: CommandToolEntry[] }> {
    const { scope } = await this.registry.snapshotScope(actor, scopeInput as AssistantScope);
    const policy = this.policy ? await this.policy.effective(actor) : null;
    if (policy) {
      if (!policy.enabled) throw new DomainError(403, 'AGENT_DISABLED', policy.blockedReason ?? '你的账号未开通 Agent，请联系管理员。');
      if (!policy.scopes.includes(agentScopeKind(scope))) throw new DomainError(403, 'AGENT_SCOPE_NOT_ALLOWED', '你的 Agent 策略不允许在该范围使用');
      if (!policy.channels.includes(channel)) throw new DomainError(403, 'AGENT_CHANNEL_NOT_ALLOWED', '你的 Agent 策略未开通该渠道');
    }
    const maxRisk = policy ? agentRiskLevelSchema.options.indexOf(policy.maxRisk) : Number.POSITIVE_INFINITY;
    const owners = new Set(await this.registry.toolOwners(actor, scope));
    const key = `${scope.owner}.${scope.type}`;
    const bulkAllowed = !this.bulkRestricted(channel) || await this.canExport(actor);
    const entries: CommandToolEntry[] = [];
    for (const entry of commandToolEntries(this.commands)) {
      if (!entry.scopes.includes(key) || !owners.has(entry.owner)) continue;
      if (entry.tool.bulk && !bulkAllowed) continue;
      if (policy && policy.toolDomains.length > 0 && !policy.toolDomains.some(domain => domain === entry.owner)) continue;
      if (policy && entry.tool.policyScope && !policy.scopes.includes(entry.tool.policyScope)) continue;
      if (agentRiskLevelSchema.options.indexOf(entry.risk) > maxRisk) continue;
      if (await commandToolAvailable(entry, { actor, scope })) entries.push(entry);
    }
    return { scope, entries };
  }

  /** Bulk reads leave the platform only through external channels; the built-in Agent's reads stay in its conversation. */
  private bulkRestricted(channel: ToolChannel): boolean {
    return channel === 'mcp';
  }

  private async canExport(actor: Actor): Promise<boolean> {
    return this.capabilities ? this.capabilities.hasCapability(actor, 'data.export') : true;
  }

  private async bulkDenied(actor: Actor, channel: ToolChannel, name: string): Promise<boolean> {
    const declared = commandToolEntries(this.commands).find(candidate => candidate.name === name);
    return Boolean(declared?.tool.bulk) && this.bulkRestricted(channel) && !await this.canExport(actor);
  }
}
