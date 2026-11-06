import type { CollaborationService } from './collaboration.js';
import type { ResourceContribution } from './resource-owners.js';

export function createCollaborationResourceContribution(collaboration: CollaborationService): ResourceContribution {
  return {
    owner: 'collaboration',
    readers: [
      {
        type: 'comment',
        contractVersion: 1,
        read: (actor, resource, tx) => collaboration.readCommentResource(actor, resource, tx),
      },
      {
        type: 'attachment',
        contractVersion: 1,
        read: (actor, resource, tx) => collaboration.readAttachmentResource(actor, resource, tx),
      },
      {
        type: 'document',
        contractVersion: 1,
        read: (actor, resource, tx) => collaboration.readDocumentResource(actor, resource, tx),
      },
    ],
  };
}
