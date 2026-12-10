import {
  viewDeleteInputSchema,
  viewPinInputSchema,
  viewSaveInputSchema,
  viewUpdateInputSchema,
  type ResourceRef,
  type SavedViewView,
} from '@yfp/contracts';
import { z } from 'zod';
import type { CommandDefinition } from './commands.js';
import { DomainError } from './errors.js';
import type { SavedViewRecord, ViewService } from './views.js';

const viewId = z.string().min(1).max(80);
export const saveViewCommandInput = z.object({ view: viewSaveInputSchema }).strict();
export const updateViewCommandInput = z.object({ viewId, changes: viewUpdateInputSchema }).strict();
export const deleteViewCommandInput = z.object({ viewId, delete: viewDeleteInputSchema }).strict();
export const pinViewCommandInput = z.object({ viewId, pin: viewPinInputSchema }).strict();
const versioned = z.object({ viewId: z.uuid(), rowVersion: z.number().int().positive() });

function viewRef(id: string): ResourceRef {
  return { owner: 'work', type: 'view', id, contractVersion: 1 };
}

function staleUndo(error: unknown): never {
  if (error instanceof DomainError && error.code === 'VIEW_VERSION_CONFLICT') {
    throw new DomainError(409, 'COMMAND_UNDO_STALE', '该视图在 Agent 操作之后已被修改，不能撤销');
  }
  throw error;
}

/** Saving, changing, pinning and deleting views; all direct and, when the Agent runs them, undoable. */
export function createViewCommands(views: ViewService): CommandDefinition[] {
  const save: CommandDefinition<z.output<typeof saveViewCommandInput>, SavedViewView> = {
    name: 'views.save',
    owner: 'work',
    risk: 'direct',
    input: saveViewCommandInput,
    async execute(actor, input) {
      const view = await views.save(actor, input.view);
      return {
        result: view, subject: viewRef(view.id), summary: `保存${view.scope === 'project' ? '项目' : '个人'}视图「${view.name}」`,
        undo: { viewId: view.id, rowVersion: view.rowVersion },
      };
    },
    async undo(actor, data) {
      const { viewId: id, rowVersion } = versioned.parse(data);
      await views.delete(actor, id, { version: rowVersion }).catch(staleUndo);
    },
  };

  const update: CommandDefinition<z.output<typeof updateViewCommandInput>, SavedViewView> = {
    name: 'views.update',
    owner: 'work',
    risk: 'direct',
    input: updateViewCommandInput,
    async execute(actor, input) {
      const { view, previous } = await views.update(actor, input.viewId, input.changes);
      return {
        result: view, subject: viewRef(view.id), summary: `修改视图「${view.name}」`,
        undo: { viewId: view.id, rowVersion: view.rowVersion, previous },
      };
    },
    async undo(actor, data) {
      const { viewId: id, rowVersion, previous } = versioned.extend({ previous: z.record(z.string(), z.unknown()) }).parse(data);
      await views.update(actor, id, { version: rowVersion, ...previous }).catch(staleUndo);
    },
  };

  const remove: CommandDefinition<z.output<typeof deleteViewCommandInput>, { id: string }> = {
    name: 'views.delete',
    owner: 'work',
    risk: 'direct',
    input: deleteViewCommandInput,
    async execute(actor, input) {
      const deleted = await views.delete(actor, input.viewId, input.delete);
      return { result: { id: deleted.id }, subject: viewRef(deleted.id), summary: `删除视图「${deleted.name}」`, undo: { record: deleted } };
    },
    async undo(actor, data) {
      const { record } = z.object({ record: z.record(z.string(), z.unknown()) }).parse(data);
      await views.restore(actor, record as unknown as SavedViewRecord);
    },
  };

  const pin: CommandDefinition<z.output<typeof pinViewCommandInput>, SavedViewView> = {
    name: 'views.pin',
    owner: 'work',
    risk: 'direct',
    input: pinViewCommandInput,
    quiet: true,
    async execute(actor, input) {
      const { view, previous } = await views.pin(actor, input.viewId, input.pin);
      return {
        result: view, subject: viewRef(view.id), summary: `${view.pinned ? '钉选' : '取消钉选'}视图「${view.name}」`,
        undo: { viewId: view.id, rowVersion: view.rowVersion, ...previous },
      };
    },
    async undo(actor, data) {
      const parsed = versioned.extend({ pinned: z.boolean(), rank: z.number().int() }).parse(data);
      await views.pin(actor, parsed.viewId, { version: parsed.rowVersion, pinned: parsed.pinned, rank: parsed.rank }).catch(staleUndo);
    },
  };

  return [save, update, remove, pin];
}
