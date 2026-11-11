import { and, eq } from 'drizzle-orm';
import type { Actor, NotificationSource } from '@yfp/contracts';
import { automations, people, type Runtime } from '@yfp/database';
import { DomainError } from './errors.js';
import type { NotificationSourceOwner } from './notification-source-owners.js';
import type { ModuleTransaction } from './tenant-transaction.js';

const OBJECT_PATH = '/automations';

/** A notice about one automation, readable by whoever owns it now. */
export function automationNotificationSource(automationId: string, rowVersion: number): NotificationSource {
  return { resource: { owner: 'agent', type: 'automation', id: automationId, contractVersion: 1 }, version: rowVersion, data: {} };
}

function automationId(source: NotificationSource): string {
  const { resource } = source;
  if (resource.owner !== 'agent' || resource.type !== 'automation' || resource.contractVersion !== 1) {
    throw new DomainError(403, 'NOTIFICATION_SOURCE_FORBIDDEN', '自动化通知来源无效。');
  }
  return resource.id;
}

/**
 * Automation notices go only to the rule's current, active owner: once it is moved on or deleted, earlier notices
 * about it leave the inbox and are no longer sent to Feishu.
 */
export function createAutomationNotificationSourceOwner(runtime: Runtime): NotificationSourceOwner {
  async function currentOwner(tenantId: string, source: NotificationSource, db: Runtime['db'] | ModuleTransaction = runtime.db) {
    const [row] = await db.select({ id: people.id, name: people.name }).from(automations)
      .innerJoin(people, and(eq(people.tenantId, automations.tenantId), eq(people.id, automations.ownerId), eq(people.active, true)))
      .where(and(eq(automations.tenantId, tenantId), eq(automations.id, automationId(source))));
    return row ?? null;
  }
  async function requireOwner(tenantId: string, personId: string | null, source: NotificationSource, db?: ModuleTransaction) {
    const owner = await currentOwner(tenantId, source, db);
    if (!owner || owner.id !== personId) throw new DomainError(403, 'NOTIFICATION_SOURCE_FORBIDDEN', '该自动化已不属于你。');
    return owner;
  }
  return {
    owner: 'agent',
    async qualifyRead(actor: Actor, source, tx) {
      await requireOwner(actor.tenantId, actor.personId, source, tx);
      return { objectPath: OBJECT_PATH };
    },
    async qualifyDispatch(authority, source, target, _input, tx) {
      if (target.targetType !== 'person' || target.bindingId !== null) {
        throw new DomainError(403, 'NOTIFICATION_SOURCE_FORBIDDEN', '自动化通知只能发送给所有者本人。');
      }
      await requireOwner(authority.tenantId, target.targetPersonId, source, tx);
      return { objectPath: OBJECT_PATH, assignment: null, groupReceiveId: null };
    },
    async qualifyEventRecipients(actor, source, personIds, _action, tx) {
      const owner = await currentOwner(actor.tenantId, source, tx);
      return owner && personIds.every(personId => personId === owner.id) ? [owner] : [];
    },
  };
}
