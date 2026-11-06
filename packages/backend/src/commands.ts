import type { Actor, CommandActivityView, ResourceRef } from '@yfp/contracts';
import { commandActivities, type Runtime } from '@yfp/database';
import { and, desc, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { DomainError } from './errors.js';
import { tenantTransaction, withTenantInvocation, type ModuleTransaction } from './tenant-transaction.js';

export type CommandVia = { kind: 'ui' } | { kind: 'agent'; run: { id: string; token: string } };

export type CommandOutcome<O> = {
  result: O;
  subject: ResourceRef;
  summary: string;
  /** Data the definition's undo needs; omitted when the change is not reversible. */
  undo?: Record<string, unknown>;
};

/** One named business operation shared by the UI and Agent tools (ADR 0001). */
export type CommandDefinition<I = any, O = any> = {
  name: string;
  owner: string;
  risk: 'direct';
  input: z.ZodType<I>;
  execute(actor: Actor, input: I, via: CommandVia): Promise<CommandOutcome<O>>;
  undo?(actor: Actor, data: Record<string, unknown>): Promise<void>;
};

type ActivityRow = typeof commandActivities.$inferSelect;

export class CommandBus {
  private readonly definitions = new Map<string, CommandDefinition>();

  constructor(private readonly runtime: Runtime) {}

  register(definitions: readonly CommandDefinition[]): void {
    for (const definition of definitions) {
      if (this.definitions.has(definition.name)) throw new Error(`Command "${definition.name}" is already registered.`);
      this.definitions.set(definition.name, definition);
    }
  }

  /**
   * Runs the command, then records its activity right after the business write commits. Commands may perform
   * work that must stay outside SQL transactions (e.g. code-platform refresh), so the bus does not hold one.
   */
  async execute<O = unknown>(actor: Actor, name: string, rawInput: unknown, via: CommandVia): Promise<{ result: O; activity: CommandActivityView }> {
    const definition = this.definition(name);
    const input = definition.input.parse(rawInput);
    return withTenantInvocation(this.runtime, actor, definition.owner, `command.${name}`, async () => {
      const outcome = await definition.execute(actor, input, via) as CommandOutcome<O>;
      return tenantTransaction(this.runtime, actor, definition.owner, `command.${name}.record`, async tx => {
        const [row] = await tx.insert(commandActivities).values({
          tenantId: actor.tenantId, actorId: actor.personId, command: name,
          via: via.kind, runId: via.kind === 'agent' ? via.run.id : null,
          subject: outcome.subject, summary: outcome.summary,
          undo: via.kind === 'agent' && definition.undo && outcome.undo ? outcome.undo : null,
        }).returning();
        return { result: outcome.result, activity: await this.view(tx, actor, row!) };
      });
    });
  }

  async listActivities(actor: Actor, options: { limit?: number } = {}): Promise<CommandActivityView[]> {
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    return this.runtime.db.transaction(async tx => {
      const rows = await tx.select().from(commandActivities).where(and(
        eq(commandActivities.tenantId, actor.tenantId), eq(commandActivities.actorId, actor.personId),
      )).orderBy(desc(commandActivities.createdAt), desc(commandActivities.id)).limit(limit);
      const latest = await this.latestUndoableId(tx, actor);
      return rows.map(row => toView(row, row.id === latest));
    });
  }

  /** Undoes the actor's latest agent direct execution; any other activity is refused. */
  async undo(actor: Actor, activityId: string): Promise<CommandActivityView> {
    return tenantTransaction(this.runtime, actor, 'identity', 'command.undo', async tx => {
      const [row] = await tx.select().from(commandActivities).where(and(
        eq(commandActivities.tenantId, actor.tenantId), eq(commandActivities.id, activityId),
      )).for('update');
      if (!row || row.actorId !== actor.personId) throw new DomainError(404, 'COMMAND_ACTIVITY_NOT_FOUND', '操作记录不存在');
      if (row.undoneAt) throw new DomainError(409, 'COMMAND_ALREADY_UNDONE', '该操作已经撤销');
      if (!row.undo) throw new DomainError(409, 'COMMAND_NOT_UNDOABLE', '该操作不支持撤销');
      if (await this.latestUndoableId(tx, actor) !== row.id) {
        throw new DomainError(409, 'COMMAND_UNDO_NOT_LATEST', '只能撤销最近一次由 Agent 执行的操作');
      }
      const definition = this.definition(row.command);
      if (!definition.undo) throw new DomainError(409, 'COMMAND_NOT_UNDOABLE', '该操作不支持撤销');
      await definition.undo(actor, row.undo);
      const [undone] = await tx.update(commandActivities).set({ undoneAt: new Date().toISOString() })
        .where(eq(commandActivities.id, row.id)).returning();
      return toView(undone!, false);
    });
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
    // Single-step undo: only the most recent agent activity of any kind can qualify.
    const [latest] = await tx.select({ id: commandActivities.id, undo: commandActivities.undo, undoneAt: commandActivities.undoneAt })
      .from(commandActivities).where(and(
        eq(commandActivities.tenantId, actor.tenantId), eq(commandActivities.actorId, actor.personId),
        eq(commandActivities.via, 'agent'),
      )).orderBy(desc(commandActivities.createdAt), desc(commandActivities.id)).limit(1);
    return latest && latest.undo && !latest.undoneAt ? latest.id : null;
  }
}

function toView(row: ActivityRow, undoable: boolean): CommandActivityView {
  return {
    id: row.id, command: row.command, via: row.via, runId: row.runId, subject: row.subject, summary: row.summary,
    undoable, undoneAt: row.undoneAt, createdAt: row.createdAt,
  };
}
