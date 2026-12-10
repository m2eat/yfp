import type { ResourceRef } from './resources.js';

/** `mcp`: an external Agent connected through the MCP server, with the person's access token (F1.5). */
export type CommandVia = 'ui' | 'agent' | 'automation' | 'mcp';
/** `pending` awaits the actor's confirmation; `confirming` is a claimed confirmation still executing. */
export type CommandActivityStatus = 'executed' | 'pending' | 'confirming' | 'rejected' | 'expired';

export type CommandActivityView = {
  id: string;
  command: string;
  via: CommandVia;
  status: CommandActivityStatus;
  runId: string | null;
  /** The external client's name when the activity came through MCP, such as "Claude Code"; otherwise null. */
  client: string | null;
  subject: ResourceRef;
  summary: string;
  /** Only the actor's latest, not-yet-undone Agent or MCP direct execution with an undo plan is undoable. */
  undoable: boolean;
  undoneAt: string | null;
  expiresAt: string | null;
  decidedAt: string | null;
  createdAt: string;
};
