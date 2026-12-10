import type { ResourceRef } from './resources.js';

export type CommandVia = 'ui' | 'agent' | 'automation';
/** `pending` awaits the actor's confirmation; `confirming` is a claimed confirmation still executing. */
export type CommandActivityStatus = 'executed' | 'pending' | 'confirming' | 'rejected' | 'expired';

export type CommandActivityView = {
  id: string;
  command: string;
  via: CommandVia;
  status: CommandActivityStatus;
  runId: string | null;
  subject: ResourceRef;
  summary: string;
  /** Only the actor's latest, not-yet-undone agent direct execution with an undo plan is undoable. */
  undoable: boolean;
  undoneAt: string | null;
  expiresAt: string | null;
  decidedAt: string | null;
  createdAt: string;
};
