import type { Actor, AgentRiskLevel, AssistantScope, AssistantSourceRef, CommandActivityView, ResourceRef } from '@yfp/contracts';
import { commandActivities, type Runtime } from '@yfp/database';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { DomainError } from './errors.js';
import { recordDomainEvent } from './domain-events.js';

/** Every executed command is a domain event named after the command (e.g. `work.create_issue`). */
async function recordCommandEvent(
  tx: ModuleTransaction,
  actor: Actor,
  command: string,
  via: CommandVia['kind'],
  outcome: { subject: ResourceRef; summary: string; eventPayload?: Record<string, unknown> },
  activityId: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  await recordDomainEvent(tx, {
    tenantId: actor.tenantId, type: command, actorId: actor.personId, via,
    subject: { owner: outcome.subject.owner, type: outcome.subject.type, id: outcome.subject.id },
    payload: { ...outcome.eventPayload, summary: outcome.summary, activityId, ...extra },
  });
}
import { tenantTransaction, withTenantInvocation, type ModuleTransaction } from './tenant-transaction.js';

/**
 * Who asked for the command: a person in the UI, the Agent on their behalf, one of their automations, or an external
 * Agent connected through MCP with one of their access tokens. An automation runs as its owner, with the owner's
 * current qualifications, and only direct commands. MCP is governed like the built-in Agent: confirm commands are only
 * prepared, and its direct executions are undoable on the same terms.
 */
export type CommandVia =
  | { kind: 'ui' }
  | { kind: 'agent'; run: { id: string; token: string } }
  | { kind: 'automation'; automationId: string }
  | { kind: 'mcp'; client: McpClientRef };

/** The external client an MCP call came from: the access token it used and the client's name. */
export type McpClientRef = { tokenId: string; name: string };

/** A caller acting on the person's behalf through tools, whose confirm commands are prepared rather than run. */
export type ToolVia = Extract<CommandVia, { kind: 'agent' | 'mcp' }>;

export type CommandOutcome<O> = {
  result: O;
  subject: ResourceRef;
  summary: string;
  /** Data the definition's undo needs; omitted when the change is not reversible. */
  undo?: Record<string, unknown>;
  /** Facts subscribers need beyond the summary, carried in the domain event, such as which fields an update changed. */
  eventPayload?: Record<string, unknown>;
  /**
   * A batch's changes, one per item: each is recorded as its own activity and domain event (named after the
   * single-item command it amounts to), so it can be found on the item and triggers what that command would.
   * The batch's own activity is still recorded, but no domain event of its own.
   */
  items?: CommandOutcomeItem[];
};

export type CommandOutcomeItem = { command: string; subject: ResourceRef; summary: string; eventPayload?: Record<string, unknown> };

/**
 * What a tool call has besides its input: the person, the assistant scope it runs in, and the run's hooks. The Agent
 * passes its run context; another channel (MCP, F1.5) passes its own equivalent.
 */
export type CommandToolCall = {
  actor: Actor;
  scope: AssistantScope;
  /** How the command is attributed; prepared confirmations and undo belong to this run (or MCP client). */
  via: ToolVia;
  checkpoint(): Promise<void>;
  emit(type: string, payload: Record<string, unknown>): Promise<void>;
  /** Evidence the answer rests on, re-authorized before it reaches the model again. */
  recordSources(refs: AssistantSourceRef[]): Promise<void>;
  /** Fixes the resource the run is about to change; refused when the scope may not change it. */
  bindTarget(ref: ResourceRef): Promise<void>;
};

/** The executed activity as a tool reports it back. */
export type CommandToolActivity = { id: string; summary: string; undoable: boolean };

/** A tool input mapped onto its command, and how to answer once the command has run. */
export type CommandToolBinding<O> = {
  /** The command's input; the bus parses it against the command's schema as for any other caller. */
  input: unknown;
  /**
   * Shapes what the tool returns (and records sources) after the command ran: `activity` is null for a read.
   * Without it a read returns its result and a direct command `{ result, activity }`.
   */
  finish?(result: O, activity: CommandToolActivity | null): Promise<unknown>;
};

/**
 * How a command is offered as a tool to the built-in Agent and other channels. The tool is named `<owner>_<verb>`;
 * its owner prefix is the Agent contribution it belongs to and the domain Agent policy filters by.
 */
export type CommandTool<O = any, T = any> = {
  name: string;
  /** Stable action recorded in capability snapshots; defaults to the name without its owner prefix. */
  action?: string;
  /** What the model (or an external client) is told the tool does. */
  description: string;
  /** Qualified assistant scopes (`work.project`, `identity.personal`, …) the tool is offered in. */
  scopes: readonly string[];
  /**
   * Risk shown to policy and clients. Derived from the command — read, direct, or confirm (a confirm command, or a
   * direct one the Agent always has confirmed) — and only declared when a direct command is confirmed for this tool's
   * inputs alone, such as terminating through a transition.
   */
  risk?: AgentRiskLevel;
  /** Input the model fills in; defaults to the command's own input. */
  input?: z.ZodType<T>;
  /** Whether the person may use the tool in this scope now; defaults to always. */
  available?(actor: Actor, scope: AssistantScope): Promise<boolean>;
  /** Checks the call against its scope and maps the tool input onto the command's; defaults to passing it through. */
  bind?(call: CommandToolCall, input: T): Promise<CommandToolBinding<O>>;
  /** A transition: unmet gates come back as `status: 'blocked'` with every blocker instead of an error. */
  blocked?: boolean;
  /** Overrides the note (and whether the expiry is shown) on the awaiting-confirmation answer. */
  pending?: { note: string; expiresAt?: boolean };
};

type CommandBase<I, O> = {
  name: string;
  owner: string;
  input: z.ZodType<I>;
  /** Housekeeping no subscriber needs, such as manual ordering: recorded as an activity but never as a domain event. */
  quiet?: boolean;
  /** The command offered as one or more tools; the registry is where every generated tool comes from (F1.4). */
  tool?: CommandTool<O> | readonly CommandTool<O>[];
};

/** One named business operation shared by the UI and Agent tools (ADR 0001). */
export type CommandDefinition<I = any, O = any> = CommandBase<I, O> & (
  | {
    /**
     * A query: reads current facts with the actor's own access. Never records an activity, needs no confirmation and
     * has nothing to undo; it exists so the query can be offered as a tool like any other command.
     */
    risk: 'read';
    execute(actor: Actor, input: I): Promise<O>;
  }
  | {
    risk: 'direct';
    execute(actor: Actor, input: I, via: CommandVia): Promise<CommandOutcome<O>>;
    undo?(actor: Actor, data: Record<string, unknown>): Promise<void>;
    /**
     * Direct for people, but prepared for the actor's confirmation when the Agent asks for it: always, or for the
     * inputs `when` picks (such as a transition that terminates the work). Confirmed, it runs as a direct UI command.
     */
    agentConfirm?: {
      when?(input: I): boolean;
      preview(actor: Actor, input: I): Promise<{ subject: ResourceRef; summary: string }>;
    };
  }
  | {
    /**
     * Agent-prepared; changes nothing until the actor confirms, then runs with their current qualifications. The UI
     * runs it straight away: confirming is what stands between the Agent and the change.
     */
    risk: 'confirm';
    preview(actor: Actor, input: I): Promise<{ subject: ResourceRef; summary: string }>;
    execute(actor: Actor, input: I, via: CommandVia): Promise<CommandOutcome<O>>;
  }
);

type ActivityRow = typeof commandActivities.$inferSelect;

const CONFIRMATION_TTL_MS = 24 * 60 * 60 * 1000;
// Activities are ordered by when they took effect: a confirmation executes at decision time.
const effectiveAt = sql`coalesce(${commandActivities.decidedAt}, ${commandActivities.createdAt})`;

export class CommandBus {
  private readonly definitions = new Map<string, CommandDefinition>();

  constructor(private readonly runtime: Runtime) {}

  register(definitions: readonly CommandDefinition[]): void {
    for (const definition of definitions) {
      if (this.definitions.has(definition.name)) throw new Error(`Command "${definition.name}" is already registered.`);
      this.definitions.set(definition.name, definition);
    }
  }

  risk(name: string): CommandDefinition['risk'] {
    return this.definition(name).risk;
  }

  /** Every registered command, in registration order. */
  list(): CommandDefinition[] {
    return [...this.definitions.values()];
  }

  /** Whether the Agent must have this input confirmed rather than run it: a confirm command, or a direct one it marks. */
  requiresConfirmation(name: string, rawInput: unknown): boolean {
    const definition = this.definition(name);
    if (definition.risk === 'read') return false;
    return definition.risk === 'confirm' || agentConfirms(definition, definition.input.parse(rawInput));
  }

  /** Runs a read command: nothing is recorded, confirmed or undoable. */
  async query<O = unknown>(actor: Actor, name: string, rawInput: unknown): Promise<O> {
    const definition = this.definition(name);
    if (definition.risk !== 'read') throw new DomainError(409, 'COMMAND_NOT_QUERY', `命令 ${name} 会修改数据，不能作为查询执行`);
    return definition.execute(actor, definition.input.parse(rawInput)) as Promise<O>;
  }

  /**
   * Runs a direct command, then records its activity right after the business write commits. Commands may perform
   * work that must stay outside SQL transactions (e.g. code-platform refresh), so the bus does not hold one.
   */
  async execute<O = unknown>(actor: Actor, name: string, rawInput: unknown, via: CommandVia): Promise<{ result: O; activity: CommandActivityView }> {
    const definition = this.definition(name);
    if (definition.risk === 'read') throw new DomainError(409, 'COMMAND_IS_QUERY', `命令 ${name} 是查询，没有可记录的执行`);
    const input = definition.input.parse(rawInput);
    if ((via.kind === 'agent' || via.kind === 'mcp') && (definition.risk !== 'direct' || agentConfirms(definition, input))) {
      throw new DomainError(409, 'COMMAND_CONFIRMATION_REQUIRED', '该操作需要用户确认后才能执行');
    }
    if (via.kind === 'automation' && definition.risk !== 'direct') {
      throw new DomainError(409, 'COMMAND_CONFIRMATION_REQUIRED', '该操作需要用户确认，自动化不能执行');
    }
    return withTenantInvocation(this.runtime, actor, definition.owner, `command.${name}`, async () => {
      const outcome = await definition.execute(actor, input, via) as CommandOutcome<O>;
      const undo = definition.risk === 'direct' && definition.undo && (via.kind === 'agent' || via.kind === 'mcp') ? outcome.undo ?? null : null;
      return tenantTransaction(this.runtime, actor, definition.owner, `command.${name}.record`, async tx => {
        const [row] = await tx.insert(commandActivities).values({
          tenantId: actor.tenantId, actorId: actor.personId, command: name,
          via: via.kind, runId: via.kind === 'agent' ? via.run.id : null, ...clientColumns(via),
          subject: outcome.subject, summary: outcome.summary, undo,
        }).returning();
        if (outcome.items) await this.recordItems(tx, actor, outcome.items, row!, via.kind, {});
        else if (!definition.quiet) await recordCommandEvent(tx, actor, name, via.kind, outcome, row!.id);
        return { result: outcome.result, activity: await this.view(tx, actor, row!) };
      });
    });
  }

  /** Records an Agent- or MCP-prepared confirmation without changing business facts. */
  async prepare(actor: Actor, name: string, rawInput: unknown, via: ToolVia): Promise<CommandActivityView> {
    const definition = this.definition(name);
    const input = definition.input.parse(rawInput) as Record<string, unknown>;
    if (definition.risk === 'read' || (definition.risk !== 'confirm' && !agentConfirms(definition, input))) {
      throw new DomainError(409, 'COMMAND_NOT_CONFIRMABLE', '该操作无需确认，应直接执行');
    }
    const preview = definition.risk === 'confirm' ? await definition.preview(actor, input) : await definition.agentConfirm!.preview(actor, input);
    return tenantTransaction(this.runtime, actor, definition.owner, `command.${name}.prepare`, async tx => {
      const [row] = await tx.insert(commandActivities).values({
        tenantId: actor.tenantId, actorId: actor.personId, command: name, via: via.kind,
        runId: via.kind === 'agent' ? via.run.id : null, ...clientColumns(via),
        status: 'pending', subject: preview.subject, summary: preview.summary, input,
        expiresAt: new Date(Date.now() + CONFIRMATION_TTL_MS).toISOString(),
      }).returning();
      return this.view(tx, actor, row!);
    });
  }

  /** Executes a pending confirmation once; a failed execution returns it to pending for retry or rejection. */
  async confirm<O = unknown>(actor: Actor, activityId: string): Promise<{ result: O; activity: CommandActivityView }> {
    const claimed = await tenantTransaction(this.runtime, actor, 'identity', 'command.confirm.claim', async tx => {
      const row = await this.lockPending(tx, actor, activityId);
      const [updated] = await tx.update(commandActivities).set({ status: 'confirming' }).where(eq(commandActivities.id, row.id)).returning();
      return updated!;
    });
    const definition = this.definition(claimed.command);
    if (definition.risk === 'read' || (definition.risk !== 'confirm' && !definition.agentConfirm)) throw new DomainError(409, 'COMMAND_NOT_CONFIRMABLE', '该操作无需确认');
    let outcome: CommandOutcome<O>;
    try {
      outcome = await withTenantInvocation(this.runtime, actor, definition.owner, `command.${claimed.command}.confirm`,
        () => definition.execute(actor, definition.input.parse(claimed.input), { kind: 'ui' }) as Promise<CommandOutcome<O>>);
    } catch (error) {
      await this.runtime.db.update(commandActivities).set({ status: 'pending' })
        .where(and(eq(commandActivities.id, claimed.id), eq(commandActivities.status, 'confirming')));
      throw error;
    }
    return tenantTransaction(this.runtime, actor, definition.owner, `command.${claimed.command}.record`, async tx => {
      const [row] = await tx.update(commandActivities).set({
        status: 'executed', subject: outcome.subject, summary: outcome.summary, input: null, decidedAt: new Date().toISOString(),
      }).where(eq(commandActivities.id, claimed.id)).returning();
      if (outcome.items) await this.recordItems(tx, actor, outcome.items, row!, 'ui', { confirmedAgentAction: true });
      else await recordCommandEvent(tx, actor, claimed.command, 'ui', outcome, row!.id, { confirmedAgentAction: true });
      return { result: outcome.result, activity: await this.view(tx, actor, row!) };
    });
  }

  async reject(actor: Actor, activityId: string): Promise<CommandActivityView> {
    return tenantTransaction(this.runtime, actor, 'identity', 'command.reject', async tx => {
      const row = await this.lockPending(tx, actor, activityId);
      const [rejected] = await tx.update(commandActivities).set({
        status: 'rejected', input: null, decidedAt: new Date().toISOString(),
      }).where(eq(commandActivities.id, row.id)).returning();
      return this.view(tx, actor, rejected!);
    });
  }

  async listActivities(actor: Actor, options: { limit?: number; runId?: string } = {}): Promise<CommandActivityView[]> {
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    return this.runtime.db.transaction(async tx => {
      const rows = await tx.select().from(commandActivities).where(and(
        eq(commandActivities.tenantId, actor.tenantId), eq(commandActivities.actorId, actor.personId),
        options.runId ? eq(commandActivities.runId, options.runId) : undefined,
      )).orderBy(desc(effectiveAt), desc(commandActivities.id)).limit(limit);
      const latest = await this.latestUndoableId(tx, actor);
      return rows.map(row => toView(row, row.id === latest));
    });
  }

  /** One of the actor's own activities, such as a confirmation an external Agent links the person to. */
  async getActivity(actor: Actor, activityId: string): Promise<CommandActivityView> {
    return this.runtime.db.transaction(async tx => {
      const [row] = await tx.select().from(commandActivities).where(and(
        eq(commandActivities.tenantId, actor.tenantId), eq(commandActivities.id, activityId), eq(commandActivities.actorId, actor.personId),
      ));
      if (!row) throw new DomainError(404, 'COMMAND_ACTIVITY_NOT_FOUND', '操作记录不存在');
      return toView(row, row.id === await this.latestUndoableId(tx, actor));
    });
  }

  /** Undoes the actor's latest Agent or MCP direct execution; any other activity is refused. */
  async undo(actor: Actor, activityId: string): Promise<CommandActivityView> {
    return tenantTransaction(this.runtime, actor, 'identity', 'command.undo', async tx => {
      const [row] = await tx.select().from(commandActivities).where(and(
        eq(commandActivities.tenantId, actor.tenantId), eq(commandActivities.id, activityId),
      )).for('update');
      if (!row || row.actorId !== actor.personId) throw new DomainError(404, 'COMMAND_ACTIVITY_NOT_FOUND', '操作记录不存在');
      if (row.undoneAt) throw new DomainError(409, 'COMMAND_ALREADY_UNDONE', '该操作已经撤销');
      if (!row.undo) throw new DomainError(409, 'COMMAND_NOT_UNDOABLE', '该操作不支持撤销');
      if (await this.latestUndoableId(tx, actor) !== row.id) {
        throw new DomainError(409, 'COMMAND_UNDO_NOT_LATEST', '只能撤销最近一次由 Agent（含外部 Agent）执行的操作');
      }
      const definition = this.definition(row.command);
      if (definition.risk !== 'direct' || !definition.undo) throw new DomainError(409, 'COMMAND_NOT_UNDOABLE', '该操作不支持撤销');
      await definition.undo(actor, row.undo);
      const [undone] = await tx.update(commandActivities).set({ undoneAt: new Date().toISOString() })
        .where(eq(commandActivities.id, row.id)).returning();
      return toView(undone!, false);
    });
  }

  private async lockPending(tx: ModuleTransaction, actor: Actor, activityId: string): Promise<ActivityRow> {
    const [row] = await tx.select().from(commandActivities).where(and(
      eq(commandActivities.tenantId, actor.tenantId), eq(commandActivities.id, activityId),
    )).for('update');
    if (!row || row.actorId !== actor.personId) throw new DomainError(404, 'COMMAND_ACTIVITY_NOT_FOUND', '操作记录不存在');
    if (row.status !== 'pending') throw new DomainError(409, 'COMMAND_NOT_PENDING', '该操作已处理或正在执行');
    if (isExpired(row)) throw new DomainError(409, 'COMMAND_CONFIRMATION_EXPIRED', '该确认已过期，请让 Agent 重新准备');
    return row;
  }

  /** One executed activity and domain event per item of a batch, each pointing back to the batch's activity. */
  private async recordItems(
    tx: ModuleTransaction, actor: Actor, items: readonly CommandOutcomeItem[], batch: ActivityRow, via: CommandVia['kind'], extra: Record<string, unknown>,
  ): Promise<void> {
    if (items.length === 0) return;
    const rows = await tx.insert(commandActivities).values(items.map(item => ({
      tenantId: actor.tenantId, actorId: actor.personId, command: item.command, via,
      runId: via === 'agent' ? batch.runId : null,
      clientName: via === 'mcp' ? batch.clientName : null, accessTokenId: via === 'mcp' ? batch.accessTokenId : null, subject: item.subject, summary: item.summary, decidedAt: batch.decidedAt,
    }))).returning();
    for (const [index, item] of items.entries()) {
      await recordCommandEvent(tx, actor, item.command, via, item, rows[index]!.id, { ...extra, batchActivityId: batch.id });
    }
  }

  private definition(name: string): CommandDefinition {
    const definition = this.definitions.get(name);
    if (!definition) throw new DomainError(404, 'COMMAND_NOT_FOUND', `命令 ${name} 不存在`);
    return definition;
  }

  private async view(tx: ModuleTransaction, actor: Actor, row: ActivityRow): Promise<CommandActivityView> {
    return toView(row, row.id === await this.latestUndoableId(tx, actor));
  }

  private async latestUndoableId(tx: ModuleTransaction | Runtime['db'], actor: Actor): Promise<string | null> {
    // Single-step undo: only the most recent executed Agent or MCP activity of any kind can qualify.
    const [latest] = await tx.select({ id: commandActivities.id, undo: commandActivities.undo, undoneAt: commandActivities.undoneAt })
      .from(commandActivities).where(and(
        eq(commandActivities.tenantId, actor.tenantId), eq(commandActivities.actorId, actor.personId),
        inArray(commandActivities.via, ['agent', 'mcp']), eq(commandActivities.status, 'executed'),
      )).orderBy(desc(effectiveAt), desc(commandActivities.id)).limit(1);
    return latest && latest.undo && !latest.undoneAt ? latest.id : null;
  }
}

function clientColumns(via: CommandVia): { clientName: string | null; accessTokenId: string | null } {
  return via.kind === 'mcp' ? { clientName: via.client.name, accessTokenId: via.client.tokenId } : { clientName: null, accessTokenId: null };
}

/** Whether a direct command must be confirmed when the Agent asks for it with this input. */
function agentConfirms(definition: CommandDefinition, input: unknown): boolean {
  if (definition.risk !== 'direct' || !definition.agentConfirm) return false;
  return definition.agentConfirm.when ? definition.agentConfirm.when(input) : true;
}

function isExpired(row: ActivityRow): boolean {
  return row.expiresAt !== null && Date.parse(row.expiresAt) <= Date.now();
}

function toView(row: ActivityRow, undoable: boolean): CommandActivityView {
  return {
    id: row.id, command: row.command, via: row.via, client: row.clientName,
    status: row.status === 'pending' && isExpired(row) ? 'expired' : row.status,
    runId: row.runId, subject: row.subject, summary: row.summary,
    undoable, undoneAt: row.undoneAt, expiresAt: row.expiresAt, decidedAt: row.decidedAt, createdAt: row.createdAt,
  };
}
