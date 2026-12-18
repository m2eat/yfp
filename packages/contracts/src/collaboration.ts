import { z } from 'zod';
import { markdownContentSchema, type MarkdownContent } from './markdown.js';
import type { ResourceRef } from './resources.js';

const id = z.uuid();
const httpUrl = z.string().url().max(2_000).refine(
  value => {
    const protocol = new URL(value).protocol;
    return protocol === 'https:' || protocol === 'http:';
  },
  '链接必须使用 HTTP 或 HTTPS',
);


export const createThreadCommentInputSchema = z.object({
  content: markdownContentSchema,
  parentId: id.nullable().default(null),
  idempotencyKey: id,
}).strict();
export const updateThreadCommentInputSchema = z.object({
  content: markdownContentSchema,
  expectedRevision: z.number().int().positive(),
}).strict();
export const deleteThreadCommentInputSchema = z.object({ expectedRevision: z.number().int().positive() }).strict();
export const threadSubscriptionInputSchema = z.object({ subscribed: z.boolean() }).strict();
export const attachmentCreateInputSchema = z.object({
  name: z.string().trim().min(1).max(255),
  size: z.number().int().positive(),
  mimeType: z.string().trim().max(200).nullable().default(null),
  /** `content` uploads an image for the resource's own Markdown (a description) instead of the next comment. */
  purpose: z.enum(['comment', 'content']).default('comment'),
}).strict();
export const documentReferenceCreateInputSchema = z.object({ url: httpUrl }).strict();
export const documentReferencePreviewQuerySchema = z.object({ url: httpUrl }).strict();
export const documentReferenceStatusSchema = z.enum(['linked', 'unverified', 'restricted', 'reconnect_required', 'unavailable', 'not_found']);
export const paginationInputSchema = z.object({
  cursor: z.string().min(1).max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  commentId: id.optional(),
}).strict();
export const replyPaginationInputSchema = z.object({
  cursor: z.string().min(1).max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  commentId: id.optional(),
}).strict();

export type CreateThreadCommentInput = z.infer<typeof createThreadCommentInputSchema>;
export type UpdateThreadCommentInput = z.infer<typeof updateThreadCommentInputSchema>;
export type DeleteThreadCommentInput = z.infer<typeof deleteThreadCommentInputSchema>;
export type ThreadSubscriptionInput = z.infer<typeof threadSubscriptionInputSchema>;
export type AttachmentCreateInput = z.input<typeof attachmentCreateInputSchema>;
export type DocumentReferenceCreateInput = z.infer<typeof documentReferenceCreateInputSchema>;
export type DocumentReferencePreviewQuery = z.infer<typeof documentReferencePreviewQuerySchema>;
export type DocumentReferenceStatus = z.infer<typeof documentReferenceStatusSchema>;
export type PaginationInput = z.infer<typeof paginationInputSchema>;
export type ReplyPaginationInput = z.infer<typeof replyPaginationInputSchema>;

export type AttachmentPolicy = {
  maxAttachmentBytes: number;
  maxAttachmentsPerComment: number;
  maxTotalAttachmentBytes: number;
  uploadExpiresAfterHours: number;
  allowedExtensions: string[];
};

export type AttachmentConfigurationView = {
  policy: AttachmentPolicy;
  storage: { configured: boolean };
  scanner: { configured: boolean };
};

/** How the browser shows an attachment in place: images and PDFs natively, Office files rendered from their bytes. */
export type AttachmentPreviewKind = 'image' | 'pdf' | 'docx' | 'xlsx' | 'pptx';
export type ThreadAttachmentState = 'pending' | 'scanning' | 'ready' | 'rejected' | 'failed';
export type ThreadAttachmentPurpose = 'comment' | 'content';
export type ThreadAttachmentView = {
  id: string;
  name: string;
  mimeType: string | null;
  size: number;
  state: ThreadAttachmentState;
  failureReason: string | null;
  previewable: AttachmentPreviewKind | null;
  createdAt: string;
};

export type DocumentReferencePreview = {
  kind: 'docx' | 'wiki' | 'sheet' | 'bitable' | 'unknown';
  url: string;
  title: string | null;
  sourceAuthorized: boolean;
  status: DocumentReferenceStatus;
};
export type DocumentReferenceView = DocumentReferencePreview & {
  id: string;
  createdAt: string;
};

export type ThreadAuthorView = { id: string; name: string };
export type ThreadCommentView = {
  id: string;
  threadId: string;
  parentId: string | null;
  /** The reply in the same topic this one answers; null when it answers the topic's comment. */
  replyToId: string | null;
  author: ThreadAuthorView;
  content: MarkdownContent | null;
  revision: number;
  deleted: boolean;
  createdAt: string;
  updatedAt: string;
  replyCount: number;
  replyPreview: ThreadCommentView[];
};
export type ThreadCommentRevisionView = {
  commentId: string;
  revision: number;
  content: MarkdownContent;
  editedBy: ThreadAuthorView;
  createdAt: string;
};
export type ThreadView = {
  id: string;
  resource: ResourceRef;
  subscribed: boolean;
  createdAt: string;
};
export type ThreadTimelineView = {
  thread: ThreadView;
  comments: ThreadCommentView[];
  nextCursor: string | null;
  focusedComment: ThreadCommentView | null;
  attachments: ThreadAttachmentView[];
  documentReferences: DocumentReferenceView[];
  attachmentPolicy: AttachmentPolicy;
};
export type ThreadRepliesView = {
  rootId: string;
  replies: ThreadCommentView[];
  nextCursor: string | null;
  totalCount: number;
  focusedComment: ThreadCommentView | null;
  attachments: ThreadAttachmentView[];
  documentReferences: DocumentReferenceView[];
};
export type AttachmentUploadView = {
  attachment: ThreadAttachmentView;
  uploadPath: string;
  attachmentPolicy: AttachmentPolicy;
};
