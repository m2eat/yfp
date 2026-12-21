import type { AgentRiskLevel } from '@yfp/contracts';
import type { z } from 'zod';
import type { AgentToolContext, AgentToolDefinition } from './agent-contributions.js';
import type { CommandBus, CommandDefinition, CommandTool, CommandToolActivity, CommandToolCall } from './commands.js';
import { DomainError } from './errors.js';

/**
 * Tools generated from the command registry (F1.4): every command that declares a `tool` becomes one, with its risk,
 * confirmation, activity, undo and run-target binding handled the same way for the built-in Agent and, through
 * `CommandToolCatalog`, for external channels.
 */

const CONTRACT_VERSION = 1;

/** One tool a command offers, resolved against its command. */
export type CommandToolEntry = {
  /** The Agent contribution the tool belongs to: its name's prefix, also the Agent policy's tool domain. */
  owner: string;
  name: string;
  action: string;
  description: string;
  scopes: readonly string[];
  risk: AgentRiskLevel;
  inputSchema: z.ZodType;
  command: CommandDefinition;
  tool: CommandTool;
};

const DEFAULT_PENDING_NOTE = '尚未执行；需用户在界面确认后才会生效。请告知用户去确认，不要声称已经完成。';

/** The tools the registered commands offer, in registration order. */
export function commandToolEntries(commands: CommandBus): CommandToolEntry[] {
  return commands.list().flatMap(command => toolsOf(command).map(tool => entry(command, tool)));
}

function toolsOf(command: CommandDefinition): readonly CommandTool[] {
  if (!command.tool) return [];
  return Array.isArray(command.tool) ? command.tool : [command.tool as CommandTool];
}

function entry(command: CommandDefinition, tool: CommandTool): CommandToolEntry {
  const separator = tool.name.indexOf('_');
  if (separator <= 0) throw new Error(`Tool "${tool.name}" of command "${command.name}" must be named <owner>_<verb>.`);
  return {
    owner: tool.name.slice(0, separator),
    name: tool.name,
    action: tool.action ?? tool.name.slice(separator + 1),
    description: tool.description,
    scopes: tool.scopes,
    risk: tool.risk ?? derivedRisk(command),
    inputSchema: tool.input ?? command.input,
    command,
    tool,
  };
}

function derivedRisk(command: CommandDefinition): AgentRiskLevel {
  if (command.risk === 'direct') return command.agentConfirm && !command.agentConfirm.when ? 'confirm' : 'direct';
  return command.risk;
}

/** Whether the tool may be offered to this person in this scope, by the tool's own rule. */
export async function commandToolAvailable(entry: CommandToolEntry, call: Pick<CommandToolCall, 'actor' | 'scope'>): Promise<boolean> {
  return entry.tool.available ? entry.tool.available(call.actor, call.scope) : true;
}

/**
 * Runs a tool: binds it to its scope, then queries (read), prepares a confirmation (confirm, or a direct command the
 * Agent must have confirmed for this input) or executes and records it (direct). Execution is always via the call's
 * run, so the activity is attributed to it and, when the command allows, undoable.
 */
export async function invokeCommandTool(commands: CommandBus, entry: CommandToolEntry, call: CommandToolCall, rawInput: unknown): Promise<unknown> {
  const input = entry.inputSchema.parse(rawInput);
  const binding = entry.tool.bind ? await entry.tool.bind(call, input) : { input };
  const name = entry.command.name;
  if (entry.command.risk === 'read') {
    const result = await commands.query(call.actor, name, binding.input);
    return binding.finish ? binding.finish(result, null) : result;
  }
  if (commands.requiresConfirmation(name, binding.input)) {
    await call.checkpoint();
    const activity = await commands.prepare(call.actor, name, binding.input, call.via);
    await call.emit('command_pending', { activityId: activity.id, command: activity.command, summary: activity.summary });
    const pending = entry.tool.pending ?? { note: DEFAULT_PENDING_NOTE };
    return {
      status: 'awaiting_confirmation', activityId: activity.id, summary: activity.summary,
      ...(pending.expiresAt === false ? {} : { expiresAt: activity.expiresAt }),
      note: pending.note,
    };
  }
  const run = async () => {
    const { result, activity } = await runCommandForTool(commands, call, name, binding.input);
    return binding.finish ? binding.finish(result, activity) : { result, activity };
  };
  return entry.tool.blocked ? orBlocked(run) : run();
}

/** Executes a direct command on the person's behalf and surfaces the activity to the conversation. */
export async function runCommandForTool<T>(
  commands: CommandBus, call: Pick<CommandToolCall, 'actor' | 'via' | 'checkpoint' | 'emit'>, name: string, input: unknown,
): Promise<{ result: T; activity: CommandToolActivity }> {
  await call.checkpoint();
  const { result, activity } = await commands.execute<T>(call.actor, name, input, call.via);
  await call.emit('command', { activityId: activity.id, command: activity.command, summary: activity.summary, undoable: activity.undoable });
  return { result, activity: { id: activity.id, summary: activity.summary, undoable: activity.undoable } };
}

/** Prepares a confirmation the person must approve; nothing changes until then. */
export async function prepareCommandForTool(
  commands: CommandBus, call: Pick<CommandToolCall, 'actor' | 'via' | 'checkpoint' | 'emit'>, name: string, input: unknown,
) {
  await call.checkpoint();
  const activity = await commands.prepare(call.actor, name, input, call.via);
  await call.emit('command_pending', { activityId: activity.id, command: activity.command, summary: activity.summary });
  return {
    status: 'awaiting_confirmation', activityId: activity.id, summary: activity.summary, expiresAt: activity.expiresAt,
    note: DEFAULT_PENDING_NOTE,
  };
}

/**
 * Runs a transition; when its conditions are not met the tool's result is the list of blockers rather than an error,
 * so the Agent can explain each one and offer the next step.
 */
export async function orBlocked<T>(run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof DomainError) || error.code !== 'TRANSITION_BLOCKED') throw error;
    return {
      status: 'blocked' as const, code: error.code, message: error.message, blockers: error.details?.blockers ?? [],
      note: '未执行：流转条件未满足，工作项保持原状。请逐条向用户说明 blockers（含相关工作项编号），并按 resolution 提出可代办的下一步。',
    };
  }
}

/** The Agent's call context as a command tool call: commands run via the Agent run. */
export function agentToolCall(context: AgentToolContext): CommandToolCall {
  return {
    actor: context.actor, scope: context.scope, via: { kind: 'agent', run: context.run },
    checkpoint: () => context.checkpoint(), emit: (type, payload) => context.emit(type, payload),
    recordSources: refs => context.recordSources(refs), bindTarget: ref => context.bindTarget(ref),
  };
}

/** A built-in Agent tool generated from a command's tool declaration. */
export function commandAgentTool(commands: CommandBus, entry: CommandToolEntry): AgentToolDefinition {
  return {
    name: entry.name,
    contractVersion: CONTRACT_VERSION,
    ...(entry.risk === 'read' ? {} : { risk: entry.risk }),
    action: entry.action,
    scopes: entry.scopes,
    description: entry.description,
    inputSchema: entry.inputSchema,
    ...(entry.tool.policyScope ? { policyScope: entry.tool.policyScope } : {}),
    available: (actor, scope) => commandToolAvailable(entry, { actor, scope }),
    execute: (context, input) => invokeCommandTool(commands, entry, agentToolCall(context), input),
  };
}

/** The Agent tools of one contribution owner, generated from the registry. */
export function commandAgentTools(commands: CommandBus, owner: string): AgentToolDefinition[] {
  return commandToolEntries(commands).filter(entry => entry.owner === owner).map(entry => commandAgentTool(commands, entry));
}
