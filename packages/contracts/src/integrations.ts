import { z } from 'zod';
import { resourceRefSchema, type NotificationSource } from './resources.js';

const id = z.uuid();
const shortText = (max: number) => z.string().trim().min(1).max(max);

/** `pass_handoff` lets the new handler move the work on to the next status from the card. */
export const notificationActionSchema = z.enum(['open', 'respond_assignment', 'review', 'accept_review', 'pass_handoff']).nullable();
export const notificationDeliveryStatusSchema = z.enum([
  'queued',
  'accepted',
  'not_configured',
  'failed',
  'unknown_external',
  'cancelled',
  'expired',
]);
export const notificationTargetTypeSchema = z.enum(['person', 'group']);
export const chatPurposeSchema = z.enum(['coordination', 'milestone', 'review']);
export const allowedGroupEventSchema = z.enum(['milestone', 'review_requested', 'blocked', 'manual']);
export const directorySyncStatusSchema = z.enum(['never', 'queued', 'running', 'succeeded', 'incomplete', 'failed', 'not_configured']);

export const projectChatBindingInputSchema = z.object({
  allowedEventKinds: z.array(allowedGroupEventSchema).min(1).max(4),
  chatId: shortText(200),
  purpose: chatPurposeSchema,
}).strict();

export const manualNotificationPreviewInputSchema = z.object({
  // Acceptance cards are only sent by the review workflow, never as manual reminders.
  action: z.enum(['open', 'respond_assignment', 'review']).nullable().optional(),
  attachmentIds: z.array(id).max(10).default([]),
  bindingIds: z.array(id).max(20).default([]),
  content: shortText(2_000),
  personIds: z.array(id).max(100).default([]),
  resource: resourceRefSchema,
}).strict().refine(value => value.personIds.length + value.bindingIds.length > 0, '至少选择一个已授权的人员或项目群');

export const notificationPreviewConfirmInputSchema = z.object({
  confirmationHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

/**
 * `accept_assignment` answers an assignment card; `accept_review` accepts a work item in review as its acceptor;
 * `pass_handoff` moves handed-off work on to the next status as its handler.
 */
export const cardActionInputSchema = z.object({
  action: z.enum(['accept_assignment', 'accept_review', 'pass_handoff']),
  idempotencyKey: id,
  objectId: id,
  version: z.number().int().positive(),
}).strict();

export type ProjectChatBindingInput = z.infer<typeof projectChatBindingInputSchema>;
export type ManualNotificationPreviewInput = z.infer<typeof manualNotificationPreviewInputSchema>;
export type NotificationPreviewConfirmInput = z.infer<typeof notificationPreviewConfirmInputSchema>;
export type NotificationAction = z.infer<typeof notificationActionSchema>;
export type NotificationDeliveryStatus = z.infer<typeof notificationDeliveryStatusSchema>;
export type NotificationTargetType = z.infer<typeof notificationTargetTypeSchema>;
export type ChatPurpose = z.infer<typeof chatPurposeSchema>;
export type AllowedGroupEvent = z.infer<typeof allowedGroupEventSchema>;
export type DirectorySyncStatus = z.infer<typeof directorySyncStatusSchema>;
export type CardActionInput = z.infer<typeof cardActionInputSchema>;

export type DirectorySyncView = {
  configured: boolean;
  coverageComplete: boolean;
  error: string | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  observedDepartments: number;
  observedUsers: number;
  status: DirectorySyncStatus;
};

export type VisibleChatView = {
  chatId: string;
  lastVerifiedAt: string;
  name: string;
};

export type ProjectChatBindingView = {
  allowedEventKinds: AllowedGroupEvent[];
  chat: VisibleChatView;
  createdAt: string;
  id: string;
  purpose: ChatPurpose;
};

export type ProjectDeliveryView = {
  createdAt: string;
  error: string | null;
  eventKey: string;
  deliveryPart: 'message' | 'attachment';
  id: string;
  kind: string | null;
  status: NotificationDeliveryStatus;
  targetLabel: string;
  targetType: NotificationTargetType;
  updatedAt: string;
};

export type ProjectIntegrationView = {
  bindings: ProjectChatBindingView[];
  canManage: boolean;
  chatSync: {
    configured: boolean;
    error: string | null;
    lastAttemptAt: string | null;
    lastSuccessAt: string | null;
    status: 'never' | 'queued' | 'running' | 'succeeded' | 'failed' | 'not_configured';
  };
  directory: DirectorySyncView;
  recentDeliveries: ProjectDeliveryView[];
};

export type NotificationDeliveryView = {
  error: string | null;
  deliveryPart: 'message' | 'attachment';
  status: NotificationDeliveryStatus;
  targetType: NotificationTargetType;
  updatedAt: string;
};

export type NotificationView = {
  createdAt: string;
  deliveries: NotificationDeliveryView[];
  id: string;
  kind: string;
  message: string;
  objectPath: string | null;
  readAt: string | null;
  source: NotificationSource;
};

/** Keyset cursor through a newest-first list: the stored time and id of the last row already read. */
export type ListCursor = { beforeAt: string; beforeId: string };

/** One page of the inbox, plus how many readable notifications are unread in all. */
export type NotificationPageView = {
  items: NotificationView[];
  nextCursor: ListCursor | null;
  unreadCount: number;
};

export const notificationPageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  unread: z.enum(['1', 'true']).optional(),
  q: z.string().trim().max(100).optional(),
  beforeAt: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/).optional(),
  beforeId: z.uuid().optional(),
}).strict().refine(query => (query.beforeAt === undefined) === (query.beforeId === undefined), '翻页游标需要同时提供 beforeAt 与 beforeId');
export type NotificationPageQuery = z.input<typeof notificationPageQuerySchema>;

export const proposalPageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(10),
  status: z.enum(['pending', 'applied', 'rejected']).optional(),
  q: z.string().trim().max(100).optional(),
  /** Comma-separated proposal ids: exactly those, newest first (for an Agent run's own proposals). */
  ids: z.string().trim().max(3800).optional(),
  beforeAt: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/).optional(),
  beforeId: z.uuid().optional(),
}).strict().refine(query => (query.beforeAt === undefined) === (query.beforeId === undefined), '翻页游标需要同时提供 beforeAt 与 beforeId');
export type ProposalPageQuery = z.input<typeof proposalPageQuerySchema>;

export type NotificationPreviewTargetView = {
  id: string;
  label: string;
  targetType: NotificationTargetType;
};

export type NotificationPreviewAttachmentView = {
  id: string;
  label: string;
};

export type NotificationPreviewView = {
  action: NotificationAction;
  attachments: NotificationPreviewAttachmentView[];
  confirmationHash: string;
  content: string;
  expiresAt: string;
  groupContent: string | null;
  id: string;
  source: NotificationSource;
  targets: NotificationPreviewTargetView[];
};
