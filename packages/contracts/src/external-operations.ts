import { z } from 'zod';

export type ExternalOperationAction = 'feishu.message.create' | 'feishu.message.update' | 'feishu.image.create' | 'feishu.file.create';
export type ExternalOperationSourceKind = 'notification_delivery' | 'feishu_self_message' | 'feishu_bot_reply' | 'feishu_daily_digest';
export type ExternalOperationStatus = 'unknown_external' | 'accepted' | 'rejected';
export type ExternalVerificationStatus = 'verified' | 'unavailable' | 'deleted';

const mediaRequest = z.object({
  attachmentId: z.uuid(), sha256: z.string().regex(/^[a-f0-9]{64}$/), byteSize: z.number().int().positive(),
  filename: z.string().min(1).max(500), mimeType: z.string().min(1).max(200),
}).strict();
export const externalOperationRequests = Object.freeze({
  'feishu.message.create': z.object({
    receiveIdType: z.enum(['open_id', 'chat_id']), receiveId: z.string().min(1).max(200),
    msgType: z.enum(['text', 'interactive', 'image', 'file']), content: z.record(z.string(), z.unknown()),
    uuid: z.string().min(1).max(50),
  }).strict(),
  /** Replaces the content of a card this app sent earlier (PATCH im/v1/messages/:message_id). */
  'feishu.message.update': z.object({
    messageId: z.string().min(1).max(200), content: z.record(z.string(), z.unknown()),
  }).strict(),
  'feishu.image.create': mediaRequest,
  'feishu.file.create': mediaRequest,
});

export type ExternalOperationView = {
  id: string;
  owner: string;
  action: ExternalOperationAction;
  contractVersion: number;
  contractHash: string;
  moduleVersion: string;
  sourceKind: ExternalOperationSourceKind;
  sourceId: string;
  sourceOwner: string;
  sourceJobId: string | null;
  parentOperationId: string | null;
  providerAppId: string;
  providerTenantKey: string;
  requestHash: string;
  status: ExternalOperationStatus;
  reason: string | null;
  externalId: string | null;
  authorizedAt: string;
  settledAt: string | null;
  externalReadAt: string | null;
  lastVerifiedAt: string | null;
  verificationStatus: ExternalVerificationStatus | null;
  verificationReason: string | null;
  projectedAt: string | null;
  projectionError: string | null;
  projectionPending: boolean;
  handlerAvailable: boolean;
  credentialsAvailable: boolean;
  blockers: string[];
};
export type ExternalOperationControlView = {
  operations: ExternalOperationView[];
  retention: {
    unknownOperationCount: number;
    unmatchedReceiptCount: number;
    retainedMediaCount: number;
    legacyUnknownDeliveryCount: number;
    legacyUnknownSelfMessageCount: number;
    retainedCallbackCount: number;
    pendingProjectionCount: number;
    blockingReasons: string[];
  };
  credentialBindings: Array<{
    appId: string;
    tenantKey: string;
    handlerIds: string[];
    credentialsAvailable: boolean;
    callbackVerificationAvailable: boolean;
    unresolvedCount: number;
  }>;
};
export type ExternalOperationReconcileResult = {
  status: 'verified' | 'blocked' | 'unavailable';
  reason: string;
  operation: ExternalOperationView;
};
