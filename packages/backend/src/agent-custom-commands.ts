import {
  agentCustomCommandInputSchema, agentCustomCommandKey,
  type Actor, type AgentCustomCommandInput, type AgentCustomCommandView,
} from '@yfp/contracts';
import { agentCustomCommands, type Runtime } from '@yfp/database';
import { and, asc, eq } from 'drizzle-orm';
import type { AgentCommandDefinition } from './agent-contributions.js';
import { DomainError } from './errors.js';

const LIMIT = 30;

type Row = typeof agentCustomCommands.$inferSelect;

function view(row: Row): AgentCustomCommandView {
  return {
    id: row.id, key: agentCustomCommandKey(row.id), label: row.label, description: row.description, instruction: row.instruction,
    scopes: row.scopes as AgentCustomCommandView['scopes'], updatedAt: row.updatedAt,
  };
}

/** Each person's own `/` commands. They only add an instruction to the message; tools and permissions are unchanged. */
export class AgentCustomCommandService {
  constructor(private readonly runtime: Runtime) {}

  async list(actor: Actor): Promise<AgentCustomCommandView[]> {
    const rows = await this.runtime.db.select().from(agentCustomCommands)
      .where(and(eq(agentCustomCommands.tenantId, actor.tenantId), eq(agentCustomCommands.ownerId, actor.personId)))
      .orderBy(asc(agentCustomCommands.createdAt));
    return rows.map(view);
  }

  /** The person's commands as definitions, keyed by command key, for the `/` menu and message expansion. */
  async definitions(actor: Actor): Promise<Map<string, AgentCommandDefinition>> {
    return new Map((await this.list(actor)).map(command => [command.key, {
      key: command.key, label: command.label, description: command.description, instruction: command.instruction, scopes: command.scopes,
    }]));
  }

  async create(actor: Actor, input: AgentCustomCommandInput): Promise<AgentCustomCommandView> {
    const parsed = agentCustomCommandInputSchema.parse(input);
    if ((await this.list(actor)).length >= LIMIT) throw new DomainError(409, 'CUSTOM_COMMAND_LIMIT', `每人最多 ${LIMIT} 个自定义命令`);
    try {
      const [row] = await this.runtime.db.insert(agentCustomCommands).values({
        tenantId: actor.tenantId, ownerId: actor.personId, ...parsed, scopes: [...new Set(parsed.scopes)],
      }).returning();
      return view(row!);
    } catch (error) {
      throw duplicate(error) ?? error;
    }
  }

  async update(actor: Actor, id: string, input: AgentCustomCommandInput): Promise<AgentCustomCommandView> {
    const parsed = agentCustomCommandInputSchema.parse(input);
    try {
      const [row] = await this.runtime.db.update(agentCustomCommands)
        .set({ ...parsed, scopes: [...new Set(parsed.scopes)], updatedAt: new Date().toISOString() })
        .where(this.owned(actor, id)).returning();
      if (!row) throw new DomainError(404, 'CUSTOM_COMMAND_NOT_FOUND', '命令不存在');
      return view(row);
    } catch (error) {
      throw duplicate(error) ?? error;
    }
  }

  async remove(actor: Actor, id: string): Promise<void> {
    await this.runtime.db.delete(agentCustomCommands).where(this.owned(actor, id));
  }

  private owned(actor: Actor, id: string) {
    return and(eq(agentCustomCommands.tenantId, actor.tenantId), eq(agentCustomCommands.ownerId, actor.personId), eq(agentCustomCommands.id, id));
  }
}

function duplicate(error: unknown): DomainError | null {
  const code = (error as { cause?: { code?: string }; code?: string })?.cause?.code ?? (error as { code?: string })?.code;
  return code === '23505' ? new DomainError(409, 'CUSTOM_COMMAND_DUPLICATE', '已有同名命令') : null;
}
