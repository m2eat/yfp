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
  /** The change set it belongs to: the Agent run's id, or one MCP tool call's (F2.1). */
  changeSetId: string | null;
  /** For an item of a batch, the batch's activity. */
  batchActivityId: string | null;
  /** Field-by-field before and after, as the actor saw them; empty when only the summary describes the change. */
  changes: ActivityChange[];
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

/**
 * One changed field. `before` is null for something new (an item created, a comment published); values are display
 * text, shortened, taken from what the actor could read when the command ran.
 */
export type ActivityChange = { label: string; before: string | null; after: string | null };

export type ChangeSetUndoEntry = { activityId: string; summary: string; reason: string | null };

/**
 * The outcome of undoing a change set as a whole: undone in reverse order until one fails. What was undone stays undone
 * (each is its own undo); the failed one and those after it in the order are left as they are.
 */
export type ChangeSetUndoResult = {
  changeSetId: string;
  /** Everything undoable in the set was undone. */
  completed: boolean;
  undone: ChangeSetUndoEntry[];
  /** The activity whose undo failed and stopped the rest, with the reason and its error code. */
  failed: (ChangeSetUndoEntry & { code: string }) | null;
  /** Undoable activities not attempted because an earlier one in the order failed. */
  remaining: ChangeSetUndoEntry[];
  /** Activities that cannot be undone (a message sent, a transition, a confirmed or external operation, already undone). */
  skipped: ChangeSetUndoEntry[];
  finishedAt: string;
};

/** What one Agent run (or one MCP tool call) changed or prepared, in the order it happened. */
export type ChangeSetView = {
  id: string;
  activities: CommandActivityView[];
  /** The actor's latest change set, not undone before, with at least one undoable change. */
  undoable: boolean;
  /** Why the set cannot be undone as a whole now, when it has changes and is not undoable; null otherwise. */
  undoBlockedReason: string | null;
  /** The outcome once the set was undone (null while it is being undone). */
  undo: ChangeSetUndoResult | null;
};
