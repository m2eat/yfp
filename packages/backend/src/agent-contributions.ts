import { createHash } from 'node:crypto';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import {
  assistantCapabilitySnapshotSchema,
  resourceRefSchema,
  assistantScopeInputSchema,
  assistantSourceRefSchema,
  assistantTaskInputSchema,
  personalAssistantScopeDataSchema,
  stableJson,
  type Actor,
  type AssistantArtifactView,
  type AssistantCapabilitiesView,
  type AssistantCapabilitySnapshot,
  type ResourceRef,
  type AssistantScope,
  type AssistantScopeInput,
  type AssistantSourceRef,
  type AssistantTaskInput,
} from '@yfp/contracts';
import { people, type Runtime } from '@yfp/database';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { zodPiTool } from './agent-context.js';
import { commandAgentTools, commandToolEntries } from './command-tools.js';
import type { CommandBus, CommandDefinition } from './commands.js';
import { DomainError } from './errors.js';
import type { AgentRiskLevel, AgentScopeKind } from '@yfp/contracts';
import type { OrganizationDirectoryService } from './org-directory.js';
import { isModuleEnabled, moduleReadDatabase, readModuleAvailability, type ModuleTransaction } from './tenant-transaction.js';

const contributionKeyPattern = /^[a-z][a-z0-9-]*$/;
const toolNamePattern = /^[a-z][a-z0-9_]*$/;
const supportedContractVersion = 1;

export type AgentScopeResolution = {
  scope: AssistantScope;
  target: ResourceRef | null;
  sources: AssistantSourceRef[];
};

export type AgentScopeDefinition = {
  type: string;
  contractVersion: number;
  title: string;
  resolve(actor: Actor, inputData: Record<string, unknown>): Promise<AgentScopeResolution>;
  authorize(actor: Actor, scope: AssistantScope, purpose: 'read' | 'execute'): Promise<void>;
  snapshot(actor: Actor, scope: AssistantScope): Promise<AgentScopeResolution>;
};

export type AgentSkillDefinition = {
  key: string;
  contractVersion: number;
  scopes: readonly string[];
  content: string;
};

/** A user-invoked command (typed after `/`): its instruction is added to the message only when chosen. */
export type AgentCommandDefinition = {
  key: string;
  scopes: readonly string[];
  label: string;
  description: string;
  instruction: string;
};

export type AgentToolContext = {
  actor: Actor;
  scope: AssistantScope;
  run: { id: string; token: string };
  signal: AbortSignal;
  checkpoint(): Promise<void>;
  emit(type: string, payload: Record<string, unknown>): Promise<void>;
  recordSources(refs: AssistantSourceRef[]): Promise<void>;
  recordArtifact(ref: ResourceRef): Promise<void>;
  bindTarget(ref: ResourceRef): Promise<void>;
  invoke(name: string, input: unknown): Promise<unknown>;
};

export type AgentToolDefinition = {
  name: string;
  contractVersion: number;
  /** What calling the tool does: `read` (default), `direct` (writes at once, undoable) or `confirm` (prepares a change someone confirms). */
  risk?: AgentRiskLevel;
  action: string;
  scopes: readonly string[];
  description: string;
  inputSchema: z.ZodType;
  /** The Agent policy scope kind the tool needs besides the scope it runs in (see `CommandTool.policyScope`). */
  policyScope?: AgentScopeKind;
  available(actor: Actor, scope: AssistantScope): Promise<boolean>;
  execute(context: AgentToolContext, input: unknown): Promise<unknown>;
};

export type AgentTaskDefinition = {
  type: string;
  contractVersion: number;
  prepare(actor: Actor, data: Record<string, unknown>): Promise<{
    scope: AssistantScope;
    title: string;
    prompt: string;
    systemPrompt: string;
  }>;
  complete(actor: Actor, data: Record<string, unknown>, text: string): Promise<boolean>;
  fail(actor: Actor, data: Record<string, unknown>, tx?: ModuleTransaction): Promise<void>;
};

export type AgentContribution = {
  owner: string;
  scopes: readonly AgentScopeDefinition[];
  skills: readonly AgentSkillDefinition[];
  tools: readonly AgentToolDefinition[];
  commands?: readonly AgentCommandDefinition[];
  tasks?: readonly AgentTaskDefinition[];
  authorizeSource?(actor: Actor, ref: AssistantSourceRef): Promise<void>;
  artifact?(actor: Actor, ref: ResourceRef): Promise<AssistantArtifactView>;
  recoverArtifact?(actor: Actor, ref: ResourceRef): Promise<string | null>;
  authorizeTarget?(actor: Actor, scope: AssistantScope, ref: ResourceRef): Promise<void>;
};

export type AgentContributionRegistryErrorCode =
  | 'registry_sealed'
  | 'registry_not_sealed'
  | 'invalid_contribution'
  | 'unsupported_contract'
  | 'duplicate_contribution';

export class AgentContributionRegistryError extends Error {
  constructor(readonly code: AgentContributionRegistryErrorCode, message: string) {
    super(message);
    this.name = 'AgentContributionRegistryError';
  }
}

/**
 * Static, reviewed owner declarations behind the Agent runtime seam. Register during
 * backend assembly, then seal before any request or worker can resolve declarations.
 */
/** Per-person filter over tools, e.g. from Agent policy; built once per snapshot or run. */
export type AgentToolGate = (actor: Actor) => Promise<(owner: string, definition: AgentToolDefinition) => boolean>;

export class AgentContributionRegistry {
  private toolGate: AgentToolGate | null = null;
  private commandBus: CommandBus | null = null;
  private readonly registered = new Map<string, AgentContribution>();
  private readonly contributions = new Map<string, AgentContribution>();
  private readonly scopes = new Map<string, { owner: string; definition: AgentScopeDefinition }>();
  private readonly toolDefinitions = new Map<string, { owner: string; definition: AgentToolDefinition }>();
  private readonly skills = new Map<string, { owner: string; definition: AgentSkillDefinition }>();
  private readonly commandDefinitions = new Map<string, { owner: string; definition: AgentCommandDefinition }>();
  private readonly tasks = new Map<string, { owner: string; definition: AgentTaskDefinition }>();
  private sealed = false;

  constructor(private readonly runtime: Runtime) {}

  register(contribution: AgentContribution): void {
    if (this.sealed) throw registryError('registry_sealed', 'Agent contributions are sealed.');
    validateContribution(contribution);
    if (this.registered.has(contribution.owner)) {
      throw registryError('duplicate_contribution', `Agent contribution owner "${contribution.owner}" is already registered.`);
    }
    this.registered.set(contribution.owner, contribution);
  }

  /**
   * Generates tools from the commands that declare one, at seal time, into the contribution their name's prefix names.
   * Commands registered before sealing (including by `extendAgent`) become tools with no further code.
   */
  useCommandTools(commands: CommandBus): void {
    if (this.sealed) throw registryError('registry_sealed', 'Agent contributions are sealed.');
    this.commandBus = commands;
  }

  seal(): void {
    if (this.sealed) throw registryError('registry_sealed', 'Agent contributions are already sealed.');
    const generated = this.commandBus ? this.generatedTools(this.commandBus) : new Map<string, AgentToolDefinition[]>();
    const scopes = new Map<string, { owner: string; definition: AgentScopeDefinition }>();
    const tools = new Map<string, { owner: string; definition: AgentToolDefinition }>();
    const skills = new Map<string, { owner: string; definition: AgentSkillDefinition }>();
    const tasks = new Map<string, { owner: string; definition: AgentTaskDefinition }>();
    const commands = new Map<string, { owner: string; definition: AgentCommandDefinition }>();
    const contributions = new Map<string, AgentContribution>();

    for (const contribution of this.registered.values()) {
      for (const definition of contribution.scopes) {
        const key = qualified(contribution.owner, definition.type);
        claim(scopes, key, contribution.owner, 'scope');
        scopes.set(key, { owner: contribution.owner, definition });
      }
      for (const definition of [...contribution.tools, ...generated.get(contribution.owner) ?? []]) {
        claim(tools, definition.name, contribution.owner, 'tool');
        tools.set(definition.name, { owner: contribution.owner, definition });
      }
      for (const definition of contribution.skills) {
        claim(skills, definition.key, contribution.owner, 'skill');
        skills.set(definition.key, { owner: contribution.owner, definition });
      }
      for (const definition of contribution.commands ?? []) {
        claim(commands, definition.key, contribution.owner, 'command');
        commands.set(definition.key, { owner: contribution.owner, definition });
      }
      for (const definition of contribution.tasks ?? []) {
        const key = qualified(contribution.owner, definition.type);
        claim(tasks, key, contribution.owner, 'task');
        tasks.set(key, { owner: contribution.owner, definition });
      }
      contributions.set(contribution.owner, contribution);
    }

    for (const { owner, definition } of tools.values()) {
      for (const scope of definition.scopes) {
        // Foreign scope routes are optional integrations when that owner is absent.
        // A deployed owner's unknown scope is still a declaration error.
        if (!scopes.has(scope) && contributions.has(scope.split('.')[0]!)) {
          throw registryError('invalid_contribution', `Tool "${definition.name}" from "${owner}" declares unknown scope "${scope}".`);
        }
      }
    }
    for (const { owner, definition } of skills.values()) {
      for (const scope of definition.scopes) {
        if (!scopes.has(scope) && contributions.has(scope.split('.')[0]!)) {
          throw registryError('invalid_contribution', `Skill "${definition.key}" from "${owner}" declares unknown scope "${scope}".`);
        }
      }
    }

    this.contributions.clear();
    this.scopes.clear();
    this.toolDefinitions.clear();
    this.skills.clear();
    this.commandDefinitions.clear();
    this.tasks.clear();
    for (const [key, value] of contributions) this.contributions.set(key, value);
    for (const [key, value] of scopes) this.scopes.set(key, value);
    for (const [key, value] of tools) this.toolDefinitions.set(key, value);
    for (const [key, value] of skills) this.skills.set(key, value);
    for (const [key, value] of commands) this.commandDefinitions.set(key, value);
    for (const [key, value] of tasks) this.tasks.set(key, value);
    this.sealed = true;
  }

  private generatedTools(commands: CommandBus): Map<string, AgentToolDefinition[]> {
    const byOwner = new Map<string, AgentToolDefinition[]>();
    for (const owner of new Set(commandToolEntries(commands).map(entry => entry.owner))) {
      // Like a hand-written tool, a generated one goes with its contribution: no contribution, no tool.
      if (!this.registered.has(owner)) continue;
      const definitions = commandAgentTools(commands, owner);
      for (const definition of definitions) validateTool(owner, definition);
      byOwner.set(owner, definitions);
    }
    return byOwner;
  }

  async resolveScope(actor: Actor, input: AssistantScopeInput): Promise<AgentScopeResolution> {
    const parsed = assistantScopeInputSchema.parse(input);
    const definition = this.scopeDefinition(parsed);
    await this.requireOwnerEnabled(actor, definition.owner);
    const resolution = await definition.definition.resolve(actor, parsed.data);
    return this.validateResolution(definition.owner, definition.definition, resolution);
  }

  async snapshotScope(actor: Actor, scope: AssistantScope): Promise<AgentScopeResolution> {
    const parsed = assistantScopeInputSchema.parse(scope);
    const definition = this.scopeDefinition(parsed);
    await this.requireOwnerEnabled(actor, definition.owner);
    await definition.definition.authorize(actor, parsed, 'read');
    const resolution = await definition.definition.snapshot(actor, parsed);
    return this.validateResolution(definition.owner, definition.definition, resolution);
  }

  async authorizeScope(actor: Actor, scope: AssistantScope, purpose: 'read' | 'execute'): Promise<void> {
    const parsed = assistantScopeInputSchema.parse(scope);
    const definition = this.scopeDefinition(parsed);
    if (purpose === 'execute') await this.requireOwnerEnabled(actor, definition.owner);
    await definition.definition.authorize(actor, parsed, purpose);
  }

  async capabilities(actor: Actor): Promise<AssistantCapabilitiesView> {
    this.assertSealed();
    const enabledOwners = await this.enabledOwners(actor, [...this.scopes.values()].map(scope => scope.owner));
    return {
      scopes: [...this.scopes.values()].map(({ owner, definition }) => ({
        owner,
        type: definition.type,
        contractVersion: definition.contractVersion,
        title: definition.title,
        available: enabledOwners.has(owner),
      })),
    };
  }

  /** Every sealed tool with its owner, in registration order: what the snapshot test and external catalogues read. */
  catalog(): Array<{ owner: string; definition: AgentToolDefinition }> {
    this.assertSealed();
    return [...this.toolDefinitions.values()];
  }

  setToolGate(gate: AgentToolGate): void {
    this.toolGate = gate;
  }

  async snapshot(actor: Actor, scope: AssistantScope): Promise<AssistantCapabilitySnapshot> {
    const resolution = await this.snapshotScope(actor, scope);
    const allowed = this.toolGate ? await this.toolGate(actor) : () => true;
    const qualifiedScope = scopeKey(resolution.scope);
    const enabledOwners = await this.enabledOwners(actor, [
      ...[...this.toolDefinitions.values()].map(tool => tool.owner),
      ...[...this.skills.values()].map(skill => skill.owner),
    ]);
    const tools: AssistantCapabilitySnapshot['tools'] = [];
    for (const { owner, definition } of this.toolDefinitions.values()) {
      if (enabledOwners.has(owner) && definition.scopes.includes(qualifiedScope) && allowed(owner, definition)
        && await definition.available(actor, resolution.scope)) {
        tools.push(toolManifest(owner, definition));
      }
    }
    const skills = [...this.skills.values()]
      .filter(({ owner, definition }) => enabledOwners.has(owner) && definition.scopes.includes(qualifiedScope))
      .map(({ owner, definition }) => skillManifest(owner, definition));
    return { contractVersion: supportedContractVersion, origin: 'created', tools, skills };
  }

  /** Commands the person can invoke with `/` in this scope. */
  async commands(actor: Actor, scope: AssistantScopeInput): Promise<Array<{ owner: string; definition: AgentCommandDefinition }>> {
    this.assertSealed();
    const parsedScope = assistantScopeInputSchema.parse(scope);
    this.scopeDefinition(parsedScope);
    await this.authorizeScope(actor, parsedScope, 'read');
    const qualifiedScope = scopeKey(parsedScope);
    const enabledOwners = await this.enabledOwners(actor, [...this.commandDefinitions.values()].map(command => command.owner));
    return [...this.commandDefinitions.values()]
      .filter(({ owner, definition }) => enabledOwners.has(owner) && definition.scopes.includes(qualifiedScope));
  }

  command(key: string): { owner: string; definition: AgentCommandDefinition } | null {
    return this.commandDefinitions.get(key) ?? null;
  }

  async toolOwners(actor: Actor, scope: AssistantScope): Promise<string[]> {
    const parsedScope = assistantScopeInputSchema.parse(scope);
    this.scopeDefinition(parsedScope);
    await this.authorizeScope(actor, parsedScope, 'read');
    const qualifiedScope = scopeKey(parsedScope);
    const owners = [...new Set(
      [...this.toolDefinitions.values()]
        .filter(tool => tool.definition.scopes.includes(qualifiedScope))
        .map(tool => tool.owner),
    )];
    const enabledOwners = await this.enabledOwners(actor, owners);
    return owners.filter(owner => enabledOwners.has(owner));
  }

  instructions(scope: AssistantScope, snapshot: AssistantCapabilitySnapshot): string {
    const parsedScope = assistantScopeInputSchema.parse(scope);
    this.scopeDefinition(parsedScope);
    const manifest = this.validateManifest(parsedScope, snapshot);
    return manifest.skills.map(({ definition }) => definition.content).join('\n\n');
  }

  async tools(
    actor: Actor,
    scope: AssistantScope,
    snapshot: AssistantCapabilitySnapshot,
    context: AgentToolContext,
  ): Promise<AgentTool[]> {
    const parsedScope = assistantScopeInputSchema.parse(scope);
    this.scopeDefinition(parsedScope);
    await this.authorizeScope(actor, parsedScope, 'read');
    const manifest = this.validateManifest(parsedScope, snapshot);
    const enabledOwners = await this.enabledOwners(actor, manifest.tools.map(tool => tool.owner));
    const allowed = this.toolGate ? await this.toolGate(actor) : () => true;
    const enabled = new Map<string, { owner: string; definition: AgentToolDefinition }>();
    for (const tool of manifest.tools) {
      await context.checkpoint();
      if (enabledOwners.has(tool.owner) && allowed(tool.owner, tool.definition) && await tool.definition.available(actor, parsedScope)) {
        enabled.set(tool.definition.name, tool);
      }
    }

    const invoke = async (name: string, input: unknown, signal: AbortSignal, parsed = false): Promise<unknown> => {
      const tool = enabled.get(name);
      if (!tool) throw unavailable(`工具 "${name}" 不在当前已发布能力内`);
      await context.checkpoint();
      await this.authorizeScope(actor, parsedScope, 'read');
      await this.requireOwnerEnabled(actor, tool.owner);
      // Policy may have changed since the run started (the Agent turned off, risk or tool areas narrowed).
      if (this.toolGate && !(await this.toolGate(actor))(tool.owner, tool.definition)) {
        throw unavailable(`工具 "${name}" 已不在你当前的 Agent 策略允许范围内`);
      }
      if (!await tool.definition.available(actor, parsedScope)) {
        throw unavailable(`工具 "${name}" 当前不可用`);
      }
      const value = parsed ? input : tool.definition.inputSchema.parse(input);
      const invocation: AgentToolContext = {
        ...context,
        actor,
        scope: parsedScope,
        signal,
        invoke: (nestedName, nestedInput) => invoke(nestedName, nestedInput, signal),
      };
      const result = await tool.definition.execute(invocation, value);
      await this.requireOwnerEnabled(actor, tool.owner);
      return result;
    };

    return [...enabled.values()].map(({ definition }) => zodPiTool({
      name: definition.name,
      description: definition.description,
      inputSchema: definition.inputSchema,
      execute: (input, signal) => invoke(definition.name, input, signal ?? context.signal, true),
    }));
  }

  async authorizeSources(actor: Actor, refs: readonly AssistantSourceRef[]): Promise<void> {
    this.assertSealed();
    for (const rawRef of refs) {
      const ref = assistantSourceRefSchema.parse(rawRef);
      const contribution = this.contributions.get(ref.owner);
      if (!contribution?.authorizeSource) throw unavailable(`来源 "${resourceKey(ref)}" 没有授权处理器`);
      await contribution.authorizeSource(actor, ref);
    }
  }

  /** UI history may retain a disabled owner's content when that owner still authorizes it. */
  async authorizeModelSources(actor: Actor, refs: readonly AssistantSourceRef[]): Promise<void> {
    this.assertSealed();
    for (const rawRef of refs) {
      const ref = assistantSourceRefSchema.parse(rawRef);
      await this.requireOwnerEnabled(actor, ref.owner);
    }
    await this.authorizeSources(actor, refs);
  }

  async artifact(actor: Actor, rawRef: ResourceRef): Promise<AssistantArtifactView> {
    this.assertSealed();
    const ref = resourceRefSchema.parse(rawRef);
    const contribution = this.contributions.get(ref.owner);
    if (!contribution?.artifact) throw unavailable(`产物 "${resourceKey(ref)}" 没有读取处理器`);
    const view = await contribution.artifact(actor, ref);
    return validateArtifactView(ref, view);
  }

  async recover(actor: Actor, refs: readonly ResourceRef[]): Promise<string | null> {
    this.assertSealed();
    for (const rawRef of refs) {
      const ref = resourceRefSchema.parse(rawRef);
      await this.requireOwnerEnabled(actor, ref.owner);
      const contribution = this.contributions.get(ref.owner);
      if (!contribution?.artifact) throw unavailable(`产物 "${resourceKey(ref)}" 没有读取处理器`);
      await contribution.artifact(actor, ref);
      if (!contribution.recoverArtifact) continue;
      const recovered = await contribution.recoverArtifact(actor, ref);
      if (recovered !== null) return recovered;
    }
    return null;
  }

  async authorizeTarget(actor: Actor, scope: AssistantScope, rawRef: ResourceRef): Promise<void> {
    const parsedScope = assistantScopeInputSchema.parse(scope);
    await this.authorizeScope(actor, parsedScope, 'execute');
    const ref = resourceRefSchema.parse(rawRef);
    await this.requireOwnerEnabled(actor, ref.owner);
    const contribution = this.contributions.get(ref.owner);
    if (!contribution?.authorizeTarget) throw unavailable(`目标 "${resourceKey(ref)}" 没有授权处理器`);
    await contribution.authorizeTarget(actor, parsedScope, ref);
  }

  task(rawInput: AssistantTaskInput): AgentTaskDefinition {
    this.assertSealed();
    const input = assistantTaskInputSchema.parse(rawInput);
    const task = this.tasks.get(qualified(input.owner, input.type));
    if (!task || task.definition.contractVersion !== input.contractVersion) {
      throw unavailable(`任务 "${qualified(input.owner, input.type)}" 不存在或版本不匹配`);
    }
    return task.definition;
  }

  migrationSnapshot(qualifiedScopeType: string): AssistantCapabilitySnapshot {
    this.assertSealed();
    const scope = this.scopes.get(qualifiedScopeType);
    if (!scope) throw unavailable(`范围 "${qualifiedScopeType}" 不存在`);
    return {
      contractVersion: supportedContractVersion,
      origin: 'migrated',
      tools: [...this.toolDefinitions.values()]
        .filter(({ definition }) => definition.scopes.includes(qualifiedScopeType))
        .map(({ owner, definition }) => toolManifest(owner, definition)),
      skills: [],
    };
  }

  private scopeDefinition(scope: AssistantScopeInput): { owner: string; definition: AgentScopeDefinition } {
    this.assertSealed();
    const entry = this.scopes.get(scopeKey(scope));
    if (!entry || entry.definition.contractVersion !== scope.contractVersion) {
      throw unavailable(`范围 "${scopeKey(scope)}" 不存在或版本不匹配`);
    }
    return entry;
  }

  private validateResolution(
    owner: string,
    definition: AgentScopeDefinition,
    raw: AgentScopeResolution,
  ): AgentScopeResolution {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw unavailable('范围处理器返回了无效结果');
    const resolution = raw as AgentScopeResolution;
    const scope = assistantScopeInputSchema.parse(resolution.scope);
    if (scope.owner !== owner || scope.type !== definition.type || scope.contractVersion !== definition.contractVersion) {
      throw unavailable('范围处理器返回了不匹配的范围');
    }
    const target = resolution.target === null ? null : resourceRefSchema.parse(resolution.target);
    if (!Array.isArray(resolution.sources)) throw unavailable('范围处理器返回了无效来源');
    const sources = resolution.sources.map(source => assistantSourceRefSchema.parse(source));
    return { scope, target, sources };
  }

  private validateManifest(scope: AssistantScope, rawSnapshot: AssistantCapabilitySnapshot): {
    tools: Array<{ owner: string; definition: AgentToolDefinition }>;
    skills: Array<{ owner: string; definition: AgentSkillDefinition }>;
  } {
    this.assertSealed();
    const snapshot = assistantCapabilitySnapshotSchema.parse(rawSnapshot);
    const qualifiedScope = scopeKey(scope);
    const seenTools = new Set<string>();
    const tools = snapshot.tools.map(entry => {
      if (seenTools.has(entry.name)) throw invalidManifest(`工具 "${entry.name}" 重复`);
      seenTools.add(entry.name);
      const registered = this.toolDefinitions.get(entry.name);
      if (!registered || registered.owner !== entry.owner || !registered.definition.scopes.includes(qualifiedScope)
        || registered.definition.contractVersion !== entry.contractVersion || registered.definition.action !== entry.action
        || schemaHash(registered.definition.inputSchema) !== entry.schemaHash) {
        throw invalidManifest(`工具 "${entry.name}" 与已审查清单不匹配`);
      }
      return registered;
    });
    const seenSkills = new Set<string>();
    const skills = snapshot.skills.map(entry => {
      const key = qualified(entry.owner, entry.key);
      if (seenSkills.has(key)) throw invalidManifest(`技能 "${key}" 重复`);
      seenSkills.add(key);
      const registered = this.skills.get(entry.key);
      if (!registered || registered.owner !== entry.owner || !registered.definition.scopes.includes(qualifiedScope)
        || registered.definition.contractVersion !== entry.contractVersion || digest(registered.definition.content) !== entry.digest) {
        throw invalidManifest(`技能 "${key}" 与已审查清单不匹配`);
      }
      return registered;
    });
    return { tools, skills };
  }

  private async enabledOwners(actor: Actor, owners: Iterable<string>): Promise<Set<string>> {
    const requested = new Set(owners);
    const enabled = new Set<string>();
    const availability = await readModuleAvailability(this.runtime, actor.tenantId);
    for (const item of availability.items) {
      if (item.available && requested.has(item.id)) enabled.add(item.id);
    }
    return enabled;
  }

  private async requireOwnerEnabled(actor: Actor, owner: string): Promise<void> {
    if (!await isModuleEnabled(this.runtime, actor.tenantId, owner)) {
      throw unavailable(`模块 "${owner}" 当前不可用`);
    }
  }

  private assertSealed(): void {
    if (!this.sealed) throw registryError('registry_not_sealed', 'Agent contributions are not sealed.');
  }
}

const IDENTITY_TOOL_SCOPES = ['identity.personal', 'work.project', 'reports.team'] as const;
const personRefSchema = z.object({
  personId: z.uuid().optional().describe('人员 ID；与 name 二选一，都不填表示本人'),
  name: z.string().trim().min(1).max(100).optional().describe('人员姓名，需在可见范围内唯一'),
}).strict();
const listPeopleToolSchema = z.object({
  query: z.string().trim().max(100).optional().describe('按姓名或职位名称模糊匹配'),
  position: z.string().trim().max(60).optional().describe('按岗位名称匹配，如“前端”'),
  skill: z.string().trim().max(80).optional().describe('具备该技能'),
  minSkillLevel: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional().describe('技能最低熟练度：1 了解，2 熟练，3 精通'),
  department: z.string().trim().max(200).optional().describe('按部门名称匹配'),
  limit: z.number().int().min(1).max(50).optional(),
}).strict();

/** Resolves a tool's person reference against what the actor may see. */
async function resolvePerson(directory: OrganizationDirectoryService, actor: Actor, input: z.infer<typeof personRefSchema>): Promise<string> {
  if (input.personId) return input.personId;
  if (!input.name) return actor.personId;
  const matches = (await directory.listPeople(actor, { query: input.name, includeInactive: true, limit: 20 }))
    .filter(person => person.name === input.name);
  if (matches.length === 1) return matches[0]!.id;
  throw new DomainError(400, 'PERSON_AMBIGUOUS', matches.length === 0 ? `可见范围内没有名为“${input.name}”的人员` : `有 ${matches.length} 位名为“${input.name}”的人员，请改用 personId`);
}

const profileInput = personRefSchema;
type PersonRef = z.output<typeof personRefSchema>;

/**
 * Reading the organisation directory as read commands (F1.4), offered as tools in every scope to active people: a
 * person's profile and reporting chain (by id, unique name, or the actor), and finding people by position or skill.
 */
export function createIdentityQueries(runtime: Runtime, directory: OrganizationDirectoryService): CommandDefinition[] {
  const available = async (actor: Actor) => {
    await requireActiveActor(runtime, actor);
    return true;
  };
  // Answers once the read is back, behind the run's checkpoint like any other read.
  const checked = (call: { checkpoint(): Promise<void> }) => async <T>(result: T) => {
    await call.checkpoint();
    return result;
  };
  const profile: CommandDefinition<PersonRef, Awaited<ReturnType<OrganizationDirectoryService['profile']>>> = {
    name: 'identity.get_person_profile',
    owner: 'identity',
    risk: 'read',
    input: profileInput,
    execute: async (actor, input) => directory.profile(actor, await resolvePerson(directory, actor, input)),
    tool: {
      name: 'identity_get_person_profile',
      scopes: IDENTITY_TOOL_SCOPES,
      description: '读取可见人员的组织资料：部门、岗位、职级、直属上级、技能与熟练度。不填参数时读取本人。',
      available,
      bind: async (call, input) => ({ input, finish: checked(call) }),
    },
  };
  const chain: CommandDefinition<PersonRef, Awaited<ReturnType<OrganizationDirectoryService['reportingChain']>>> = {
    name: 'identity.get_reporting_chain',
    owner: 'identity',
    risk: 'read',
    input: profileInput,
    execute: async (actor, input) => directory.reportingChain(actor, await resolvePerson(directory, actor, input)),
    tool: {
      name: 'identity_get_reporting_chain',
      scopes: IDENTITY_TOOL_SCOPES,
      description: '读取可见人员的汇报链：从直属上级一路向上，以及其直属下属。用于风险升级、周报流转与“我的团队”。',
      available,
      bind: async (call, input) => ({ input, finish: checked(call) }),
    },
  };
  const list: CommandDefinition<z.output<typeof listPeopleToolSchema>, Awaited<ReturnType<OrganizationDirectoryService['listPeople']>>> = {
    name: 'identity.list_people',
    owner: 'identity',
    risk: 'read',
    input: listPeopleToolSchema,
    execute: (actor, input) => directory.listPeople(actor, input),
    tool: {
      name: 'identity_list_people',
      scopes: IDENTITY_TOOL_SCOPES,
      description: '在可见范围内按岗位、技能（可限定熟练度）、部门或姓名查找在职人员，最多 50 人。可见范围为本人汇报线与所在项目成员；组织管理员可见全员。',
      available,
      bind: async (call, input) => ({ input, finish: checked(call) }),
    },
  };
  return [profile, chain, list];
}

/** The personal scope. The identity tools come from createIdentityQueries through the command registry. */
export function createIdentityAgentContribution(runtime: Runtime): AgentContribution {
  const scope = async (actor: Actor): Promise<AgentScopeResolution> => {
    await requireActiveActor(runtime, actor);
    return {
      scope: { owner: 'identity', type: 'personal', contractVersion: 1, data: {} },
      target: null,
      sources: [],
    };
  };
  return {
    owner: 'identity',
    scopes: [{
      type: 'personal',
      contractVersion: 1,
      title: '个人助手',
      async resolve(actor, inputData) {
        personalAssistantScopeDataSchema.parse(inputData);
        return scope(actor);
      },
      async authorize(actor, inputScope) {
        personalAssistantScopeDataSchema.parse(inputScope.data);
        await requireActiveActor(runtime, actor);
      },
      async snapshot(actor, inputScope) {
        personalAssistantScopeDataSchema.parse(inputScope.data);
        return scope(actor);
      },
    }],
    skills: [],
    tools: [],
  };
}

async function requireActiveActor(runtime: Runtime, actor: Actor): Promise<void> {
  const db = moduleReadDatabase(runtime);
  const [person] = await db.select({ id: people.id }).from(people).where(and(
    eq(people.tenantId, actor.tenantId),
    eq(people.id, actor.personId),
    eq(people.active, true),
  ));
  if (!person) throw new DomainError(403, 'ASSISTANT_SCOPE_DENIED', '当前人员已失效或无权使用助手范围');
}

function validateContribution(contribution: AgentContribution): void {
  if (!contribution || typeof contribution !== 'object' || !contributionKeyPattern.test(contribution.owner)
    || !Array.isArray(contribution.scopes) || !Array.isArray(contribution.skills) || !Array.isArray(contribution.tools)
    || (contribution.tasks !== undefined && !Array.isArray(contribution.tasks))
    || (contribution.commands !== undefined && !Array.isArray(contribution.commands))) {
    throw registryError('invalid_contribution', 'Agent contribution is incomplete.');
  }
  if (contribution.authorizeSource !== undefined && typeof contribution.authorizeSource !== 'function'
    || contribution.artifact !== undefined && typeof contribution.artifact !== 'function'
    || contribution.recoverArtifact !== undefined && typeof contribution.recoverArtifact !== 'function'
    || contribution.authorizeTarget !== undefined && typeof contribution.authorizeTarget !== 'function') {
    throw registryError('invalid_contribution', `Agent contribution "${contribution.owner}" has an invalid resource handler.`);
  }

  const scopeTypes = new Set<string>();
  for (const definition of contribution.scopes) {
    if (!definition || !contributionKeyPattern.test(definition.type) || !nonEmpty(definition.title)
      || definition.contractVersion !== supportedContractVersion || typeof definition.resolve !== 'function'
      || typeof definition.authorize !== 'function' || typeof definition.snapshot !== 'function') {
      throw registryError(definition?.contractVersion !== supportedContractVersion ? 'unsupported_contract' : 'invalid_contribution', `Invalid scope in "${contribution.owner}".`);
    }
    if (scopeTypes.has(definition.type)) throw registryError('duplicate_contribution', `Duplicate scope "${qualified(contribution.owner, definition.type)}".`);
    scopeTypes.add(definition.type);
  }

  const toolNames = new Set<string>();
  for (const definition of contribution.tools) {
    validateTool(contribution.owner, definition);
    if (toolNames.has(definition.name)) throw registryError('duplicate_contribution', `Duplicate tool "${definition.name}".`);
    toolNames.add(definition.name);
  }

  const skillKeys = new Set<string>();
  for (const definition of contribution.skills) {
    if (!definition || !nonEmpty(definition.key) || !nonEmpty(definition.content) || definition.contractVersion !== supportedContractVersion
      || !Array.isArray(definition.scopes) || definition.scopes.length === 0 || new Set(definition.scopes).size !== definition.scopes.length
      || definition.scopes.some((scope: string) => !qualifiedScope(scope))) {
      throw registryError(definition?.contractVersion !== supportedContractVersion ? 'unsupported_contract' : 'invalid_contribution', `Invalid skill in "${contribution.owner}".`);
    }
    if (skillKeys.has(definition.key)) throw registryError('duplicate_contribution', `Duplicate skill "${definition.key}".`);
    skillKeys.add(definition.key);
  }

  const commandKeys = new Set<string>();
  for (const definition of contribution.commands ?? []) {
    if (!definition || !contributionKeyPattern.test(definition.key) || !nonEmpty(definition.label) || !nonEmpty(definition.description)
      || !nonEmpty(definition.instruction) || !Array.isArray(definition.scopes) || definition.scopes.length === 0
      || definition.scopes.some((scope: string) => !qualifiedScope(scope))) {
      throw registryError('invalid_contribution', `Invalid command in "${contribution.owner}".`);
    }
    if (commandKeys.has(definition.key)) throw registryError('duplicate_contribution', `Duplicate command "${definition.key}".`);
    commandKeys.add(definition.key);
  }

  const taskTypes = new Set<string>();
  for (const definition of contribution.tasks ?? []) {
    if (!definition || !contributionKeyPattern.test(definition.type) || definition.contractVersion !== supportedContractVersion
      || typeof definition.prepare !== 'function' || typeof definition.complete !== 'function' || typeof definition.fail !== 'function') {
      throw registryError(definition?.contractVersion !== supportedContractVersion ? 'unsupported_contract' : 'invalid_contribution', `Invalid task in "${contribution.owner}".`);
    }
    if (taskTypes.has(definition.type)) throw registryError('duplicate_contribution', `Duplicate task "${qualified(contribution.owner, definition.type)}".`);
    taskTypes.add(definition.type);
  }
}

function validateTool(owner: string, definition: AgentToolDefinition): void {
  const ownerPrefix = `${owner}_`;
  if (!definition || !toolNamePattern.test(definition.name) || !definition.name.startsWith(ownerPrefix)
    || !nonEmpty(definition.action) || !nonEmpty(definition.description) || definition.contractVersion !== supportedContractVersion
    || !Array.isArray(definition.scopes) || definition.scopes.length === 0 || new Set(definition.scopes).size !== definition.scopes.length
    || !isSchema(definition.inputSchema) || typeof definition.available !== 'function' || typeof definition.execute !== 'function') {
    throw registryError(definition?.contractVersion !== supportedContractVersion ? 'unsupported_contract' : 'invalid_contribution', `Invalid tool in "${owner}".`);
  }
  if (definition.scopes.some((scope: string) => !qualifiedScope(scope))) {
    throw registryError('invalid_contribution', `Tool "${definition.name}" has an invalid scope declaration.`);
  }
  try {
    schemaHash(definition.inputSchema);
  } catch {
    throw registryError('invalid_contribution', `Tool "${definition.name}" has a non-serializable input schema.`);
  }
}

function validateArtifactView(reference: ResourceRef, raw: AssistantArtifactView): AssistantArtifactView {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw unavailable('产物处理器返回了无效结果');
  const view = raw as AssistantArtifactView;
  const returned = resourceRefSchema.parse(view.reference);
  if (resourceKey(returned) !== resourceKey(reference) || typeof view.label !== 'string' || typeof view.href !== 'string') {
    throw unavailable('产物处理器返回了不匹配的结果');
  }
  return { reference: returned, label: view.label, href: view.href };
}

function toolManifest(owner: string, definition: AgentToolDefinition): AssistantCapabilitySnapshot['tools'][number] {
  return {
    owner,
    name: definition.name,
    contractVersion: definition.contractVersion,
    action: definition.action,
    schemaHash: schemaHash(definition.inputSchema),
  };
}

function skillManifest(owner: string, definition: AgentSkillDefinition): AssistantCapabilitySnapshot['skills'][number] {
  return {
    owner,
    key: definition.key,
    contractVersion: definition.contractVersion,
    digest: digest(definition.content),
  };
}

function schemaHash(schema: z.ZodType): string {
  return digest(stableJson(z.toJSONSchema(schema)));
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}


function unavailable(message: string): DomainError {
  return new DomainError(403, 'ASSISTANT_CAPABILITY_UNAVAILABLE', message);
}

function invalidManifest(message: string): DomainError {
  return new DomainError(403, 'ASSISTANT_CAPABILITY_MANIFEST_INVALID', message);
}

function registryError(code: AgentContributionRegistryErrorCode, message: string): AgentContributionRegistryError {
  return new AgentContributionRegistryError(code, message);
}

function claim<T>(registry: Map<string, T>, key: string, owner: string, kind: string): void {
  if (registry.has(key)) throw registryError('duplicate_contribution', `Duplicate ${kind} "${key}" from "${owner}".`);
}

function qualified(owner: string, type: string): string {
  return `${owner}.${type}`;
}

function scopeKey(scope: Pick<AssistantScope, 'owner' | 'type'>): string {
  return qualified(scope.owner, scope.type);
}

function resourceKey(ref: ResourceRef): string {
  return `${ref.owner}:${ref.type}:${ref.id}:${ref.contractVersion}`;
}

function qualifiedScope(value: string): boolean {
  const separator = value.indexOf('.');
  return separator > 0 && separator === value.lastIndexOf('.')
    && contributionKeyPattern.test(value.slice(0, separator)) && contributionKeyPattern.test(value.slice(separator + 1));
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isSchema(value: unknown): value is z.ZodType {
  return !!value && typeof value === 'object' && 'parse' in value && typeof value.parse === 'function';
}
