import type {
  Actor,
  ManualNotificationPreviewInput,
  NotificationAction,
  NotificationSource,
  ResourceRef,
} from '@yfp/contracts';
import { DomainError } from './errors.js';
import type { NotificationBrief } from './notification-card.js';

import type { ModuleTransaction } from './tenant-transaction.js';
import type { CollaborationService } from './collaboration.js';
import type { WorkService } from './work.js';

export type NotificationTarget = {
  targetType: 'person' | 'group';
  targetPersonId: string | null;
  bindingId: string | null;
};
export type NotificationSourceAccess = { objectPath: string };

export type NotificationDispatchAccess = NotificationSourceAccess & {
  assignment: { objectId: string; version: number } | null;
  groupReceiveId: string | null;
  /** For a handoff card, the status "通过" moves the work to; null when the card cannot move it. */
  pass?: { statusName: string } | null;
  /** What the card says about the object; read at send time so it shows the object as it is then. */
  brief?: NotificationBrief | null;
};
export type NotificationPreviewQualification = NotificationSourceAccess & {
  bindings: Array<{ id: string; name: string }>;
  persons: Array<{ id: string; name: string }>;
  source: NotificationSource;
};
export type NotificationSourceOwner = {
  owner: string;
  participants?(tenantId: string, resource: ResourceRef, tx?: ModuleTransaction): Promise<readonly string[]>;
  qualifyRead(actor: Actor, source: NotificationSource, tx?: ModuleTransaction): Promise<NotificationSourceAccess>;
  qualifyDispatch(
    actor: Actor | { tenantId: string; system: string },
    source: NotificationSource,
    target: NotificationTarget,
    input: { action: NotificationAction; eventKey: string; providerAppId: string },
    tx: ModuleTransaction,
  ): Promise<NotificationDispatchAccess>;
  qualifyEventRecipients?(
    actor: Actor,
    source: NotificationSource,
    personIds: readonly string[],
    action: NotificationAction,
    tx: ModuleTransaction,
  ): Promise<Array<{ id: string; name: string }>>;
  /** The thing the source is about (a comment's work item, say), whose Feishu notices may be merged; null for none. */
  subject?(tenantId: string, source: NotificationSource, tx: ModuleTransaction): Promise<ResourceRef | null>;
  /** Those of `personIds` who silenced what the source is about on Feishu; none when the owner has no such silencing. */
  feishuMuted?(tenantId: string, source: NotificationSource, personIds: readonly string[], tx: ModuleTransaction): Promise<readonly string[]>;
  qualifyPreview?(
    actor: Actor,
    resource: ResourceRef,
    input: Pick<ManualNotificationPreviewInput, 'action' | 'bindingIds' | 'personIds'> & { providerAppId: string },
    tx: ModuleTransaction,
  ): Promise<NotificationPreviewQualification>;
};

type CollaborationNotificationSourceService = Pick<CollaborationService,
  'authorizeNotificationDispatch' | 'authorizeNotificationRecipients' | 'prepareNotificationSource' | 'readNotificationSource' | 'notificationParticipants'
  | 'notificationFeishuMuted' | 'notificationSubject'
>;

export function createWorkNotificationSourceOwner(work: WorkService): NotificationSourceOwner {
  return {
    owner: 'work',
    qualifyRead: (actor, source, tx) => work.readNotificationSource(actor, source, tx),
    qualifyDispatch: (actor, source, target, input, tx) => work.authorizeNotificationDispatch(actor, source, target, input, tx),
    qualifyEventRecipients: (actor, source, personIds, action, tx) => work.authorizeNotificationRecipients(actor, source, personIds, action, tx),
    qualifyPreview: (actor, resource, input, tx) => work.prepareNotificationPreview(actor, resource, input, tx),
    subject: async (_tenantId, source) => source.resource.type === 'issue' ? source.resource : null,
    feishuMuted: (tenantId, source, personIds, tx) => source.resource.type === 'issue'
      ? work.feishuMutedAmong(tx, tenantId, source.resource.id, personIds) : Promise.resolve([]),
  };
}

export function createCollaborationNotificationSourceOwner(
  collaboration: CollaborationNotificationSourceService,
): NotificationSourceOwner {
  return {
    owner: 'collaboration',
    participants: (tenantId, resource, tx) => collaboration.notificationParticipants(tenantId, resource, tx),
    feishuMuted: (tenantId, source, personIds, tx) => collaboration.notificationFeishuMuted(tenantId, source, personIds, tx),
    subject: (tenantId, source, tx) => collaboration.notificationSubject(tenantId, source, tx),
    qualifyRead: (actor, source, tx) => collaboration.readNotificationSource(actor, source, tx),
    async qualifyDispatch(actor, source, target, _input, tx) {
      if (!('personId' in actor)) throw new DomainError(403, 'NOTIFICATION_SOURCE_UNAVAILABLE', '协作通知需要有效的发起人。');
      const access = await collaboration.authorizeNotificationDispatch(actor, source, target, tx);
      return { assignment: null, groupReceiveId: null, ...access };
    },
    qualifyEventRecipients: (actor, source, personIds, _action, tx) => collaboration.authorizeNotificationRecipients(actor, source, personIds, tx),
    async qualifyPreview(actor, resource, input, tx) {
      if (input.bindingIds.length > 0) {
        throw new DomainError(409, 'NOTIFICATION_RECIPIENTS_CHANGED', '协作资源不能向项目群发送手动通知。');
      }
      const prepared = await collaboration.prepareNotificationSource(actor, resource, tx);
      const persons = await collaboration.authorizeNotificationRecipients(actor, prepared.source, input.personIds, tx);
      return { source: prepared.source, objectPath: prepared.objectPath, persons, bindings: [] };
    },
  };
}

export async function notificationSourceParticipants(
  owner: NotificationSourceOwner, tenantId: string, resource: ResourceRef, tx?: ModuleTransaction,
): Promise<string[]> {
  return [...new Set([owner.owner, ...await owner.participants?.(tenantId, resource, tx) ?? []])];
}
