import type { ResourceRef } from './resources.js';

export type CommandVia = 'ui' | 'agent';

export type CommandActivityView = {
  id: string;
  command: string;
  via: CommandVia;
  runId: string | null;
  subject: ResourceRef;
  summary: string;
  /** Only the actor's latest, not-yet-undone agent direct execution with an undo plan is undoable. */
  undoable: boolean;
  undoneAt: string | null;
  createdAt: string;
};
