import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  attachmentCreateInputSchema,
  createThreadCommentInputSchema,
  deleteThreadCommentInputSchema,
  documentReferenceCreateInputSchema,
  markdownResourceLink,
  markdownPlainText,
  markdownResources,
  paginationInputSchema,
  replyPaginationInputSchema,
  resourceRefSchema,
  threadSubscriptionInputSchema,
  updateThreadCommentInputSchema,
  sameResource,
  type Actor,
  type AttachmentConfigurationView,
  type AttachmentUploadView,
  type DocumentReferencePreview,
  type DocumentReferencePreviewQuery,
  type DocumentReferenceView,
  type MarkdownContent,
  type NotificationSource,
  type PaginationInput,
  type ReplyPaginationInput,
  type ResourceRef,
  type ThreadAttachmentView,
  type ThreadCommentRevisionView,
  type ThreadCommentView,
  type ThreadRepliesView,
  type ThreadTimelineView,
  type ThreadView,
} from '@yfp/contracts';
import {
  collaborationAuditEvents,
  people,
  threadAttachments,
  threadCommentRevisions,
  threadComments,
  threadDocumentReferences,
  threadSubscriptions,
  threads,
  tenants,
  type Runtime,
} from '@yfp/database';
import { and, asc, count, desc, eq, gt, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ResourceOwnerRegistry, type ResourceView } from './resource-owners.js';
import {
  attachmentPolicy,
  attachmentScannerConfigured,
  attachmentStorageConfigured,
  attachmentView,
  defaultAttachmentScannerFactory,
  defaultAttachmentStorage,
  requireAllowedAttachmentName,
  streamPrivateAttachment,
  type AttachmentScannerFactory,
  type PrivateAttachmentStorage,
  type UploadedAttachment,
} from './collaboration-attachments.js';
import { DomainError } from './errors.js';
import {
  FeishuDocumentMetadataResolver,
  type FeishuDocumentReferenceResolver,
} from './feishu-document-metadata.js';
import { tenantTransaction, withTenantInvocation, type ModuleTransaction } from './tenant-transaction.js';
import { enqueueModuleJob, requireModuleJob } from './module-jobs.js';

type Transaction = ModuleTransaction;
type Executor = Runtime['db'] | Transaction;
type ThreadRow = typeof threads.$inferSelect;
type AttachmentRow = typeof threadAttachments.$inferSelect;
type CommentRow = typeof threadComments.$inferSelect;
type CommentWithAuthor = { comment: CommentRow; author: { id: string; name: string } };
export type { FeishuDocumentReferenceResolver } from './feishu-document-metadata.js';

export type CollaborationServiceOptions = {
  storage?: PrivateAttachmentStorage;
  scannerFactory?: AttachmentScannerFactory;
  documentResolver?: FeishuDocumentReferenceResolver;
};

export type NotificationEventWriter = {
  enqueueEvent(
    tx: Transaction,
    input: {
      actor: Actor;
      source: NotificationSource;
      eventKey: string;
      kind: string;
      message: string;
      personIds: readonly string[];
    },
  ): Promise<void>;
};

export type ForwardableAttachment = {
  body: Readable;
  filename: string;
  mimeType: string;
  resource: ResourceRef;
  threadId: string;
};

export type ForwardableAttachmentMetadata = {
  id: string;
  byteSize: number;
  filename: string;
  mimeType: string;
  objectKey: string;
  resource: ResourceRef;
  sha256: string;
  threadId: string;
};

export type AttachmentDownload = {
  body: Readable;
  contentType: string;
  contentDisposition: 'attachment' | 'inline';
  filename: string;
};

export class CollaborationService {
  private readonly storage?: PrivateAttachmentStorage;
  private readonly scannerFactory?: AttachmentScannerFactory;
  private readonly documentResolver: FeishuDocumentReferenceResolver;
  private notificationEventWriter: NotificationEventWriter | null = null;

  constructor(
    private readonly runtime: Runtime,
    private readonly resourceOwners: ResourceOwnerRegistry,
    options: CollaborationServiceOptions = {},
  ) {
    this.storage = options.storage;
    this.scannerFactory = options.scannerFactory;
    this.documentResolver = options.documentResolver ?? new FeishuDocumentMetadataResolver(this.runtime);
  }

  setNotificationEventWriter(writer: NotificationEventWriter): void {
    this.notificationEventWriter = writer;
  }

  withCommand<T>(actor: Actor, action: string, command: () => Promise<T>): Promise<T> {
    return withTenantInvocation(this.runtime, actor, 'collaboration', action, command);
  }

  async attachmentConfiguration(actor: Actor): Promise<AttachmentConfigurationView> {
    await this.activePerson(this.runtime.db, actor);
    return {
      policy: attachmentPolicy(),
      storage: { configured: Boolean(this.storage) || attachmentStorageConfigured() },
      scanner: { configured: Boolean(this.scannerFactory) || attachmentScannerConfigured() },
    };
  }

  async getThread(
    actor: Actor,
    resource: ResourceRef,
    rawPagination: unknown,
  ): Promise<ThreadTimelineView> {
    const pagination = paginationInputSchema.parse(rawPagination);
    await this.resourceOwners.thread(actor, resource, false);
    const thread = await this.existingThread(actor, resource) ?? await tenantTransaction(
      this.runtime,
      actor,
      'collaboration',
      'thread.create',
      async tx => {
        await this.resourceOwners.thread(actor, resource, false, tx);
        return this.ensureThread(tx, actor, resource);
      },
    );
    const subscribed = await this.isSubscribed(actor, thread.id);
    const { comments, nextCursor } = await this.timeline(actor, thread, pagination);
    const focused = pagination.commentId ? await this.focusedComment(actor, thread, pagination.commentId) : null;
    const visible = focused && !comments.some(comment => comment.id === focused.root.comment.id)
      ? [...comments, ...(await this.withReplySummaries(actor, thread.id, [focused.root]))]
      : comments;
    const resources = await this.visibleResources(actor, thread, focused ? [...visible, focused.comment] : visible);
    return {
      thread: this.threadView(thread, subscribed),
      comments: visible,
      nextCursor,
      focusedComment: focused?.comment ?? null,
      attachments: resources.attachments,
      documentReferences: resources.documentReferences,
      attachmentPolicy: attachmentPolicy(),
    };
  }

  async getThreadReplies(
    actor: Actor,
    resource: ResourceRef,
    rootId: string,
    rawPagination: unknown,
  ): Promise<ThreadRepliesView> {
    const pagination = replyPaginationInputSchema.parse(rawPagination);
    await this.resourceOwners.thread(actor, resource, false);
    const thread = await this.existingThread(actor, resource);
    if (!thread) throw new DomainError(404, 'TOPIC_NOT_FOUND', '讨论主题不存在');
    await this.rootComment(actor, thread.id, rootId);
    const { replies, nextCursor, totalCount } = await this.replyTimeline(actor, thread.id, rootId, pagination);
    const focusedComment = pagination.commentId
      ? await this.focusedReply(actor, thread.id, rootId, pagination.commentId)
      : null;
    const resources = await this.visibleResources(actor, thread, focusedComment ? [...replies, focusedComment] : replies);
    return {
      rootId,
      replies,
      nextCursor,
      totalCount,
      focusedComment,
      attachments: resources.attachments,
      documentReferences: resources.documentReferences,
    };
  }

  async publishComment(
    actor: Actor,
    resource: ResourceRef,
    rawInput: unknown,
  ): Promise<ThreadCommentView> {
    const input = createThreadCommentInputSchema.parse(rawInput);
    const published = await tenantTransaction(this.runtime, actor, 'collaboration', 'thread.comment.publish', async tx => {
      await this.resourceOwners.thread(actor, resource, true, tx);
      const thread = await this.ensureThread(tx, actor, resource);
      const existing = await this.commentByPublicationKey(tx, actor, input.idempotencyKey);
      if (existing) {
        if (existing.comment.threadId !== thread.id) throw new DomainError(409, 'IDEMPOTENCY_KEY_REUSED', '该发布键已用于另一条讨论，请重新创建草稿后发布');
        return this.commentView(existing);
      }

      const { parent, replyTo } = await this.parentForPublication(tx, actor, thread, input.parentId);
      const author = await this.activePerson(tx, actor);
      const resources = await this.validatePublishResources(tx, actor, thread, input.content, null);
      const content = this.withMentionLabels(input.content, resources.mentions);
      const contentHash = contentDigest(content);
      const [comment] = await tx.insert(threadComments).values({
        tenantId: actor.tenantId,
        threadId: thread.id,
        parentId: parent?.id ?? null,
        replyToId: replyTo?.id ?? null,
        authorId: actor.personId,
        content,
        contentHash,
        publicationKey: input.idempotencyKey,
      }).returning();
      if (!comment) throw new DomainError(500, 'COMMENT_WRITE_FAILED', '评论未能保存');

      if (resources.attachments.length > 0) {
        await tx.update(threadAttachments).set({ publishedCommentId: comment.id }).where(and(
          eq(threadAttachments.tenantId, actor.tenantId),
          inArray(threadAttachments.id, resources.attachments.map(attachment => attachment.id)),
        ));
      }
      await this.audit(tx, actor, thread.id, 'thread.comment.published', 'thread_comment', comment.id, {
        parentId: comment.parentId,
        attachmentCount: resources.attachments.length,
        documentReferenceCount: resources.documentReferences.length,
      });

      // Those mentioned hear that they were, the rest of the thread's followers that there is a new comment.
      const mentioned = await this.tellMentioned(tx, actor, thread, comment.id, author.name, content, [...resources.mentions.keys()]);
      const subscriptions = await tx.select({ personId: threadSubscriptions.personId })
        .from(threadSubscriptions)
        .where(and(eq(threadSubscriptions.tenantId, actor.tenantId), eq(threadSubscriptions.threadId, thread.id)));
      const recipientIds = new Set<string>(subscriptions.map(subscription => subscription.personId));
      if (parent) recipientIds.add(parent.authorId);
      if (replyTo) recipientIds.add(replyTo.authorId);
      for (const personId of mentioned) recipientIds.delete(personId);
      const recipients = await this.resourceOwners.recipients(actor, thread.resource, [...recipientIds], tx);
      if (recipients.length > 0) {
        const writer = this.notificationEventWriter;
        if (!writer) throw new DomainError(503, 'NOTIFICATION_WRITER_UNAVAILABLE', '通知服务当前不可用，无法发布需要通知的评论');
        await writer.enqueueEvent(tx, {
          actor,
          source: (await this.prepareNotificationSource(actor, {
            owner: 'collaboration',
            type: 'comment',
            contractVersion: 1,
            id: comment.id,
          }, tx)).source,
          eventKey: `thread-comment:${comment.id}`,
          kind: parent ? 'thread_reply' : 'thread_comment',
          message: `${author.name} 在讨论中发布了${parent ? '回复' : '评论'}${commentExcerpt(content)}`.slice(0, 1000),
          personIds: recipients.map(recipient => recipient.id),
        });
      }
      // Watchers of the resource who were not told above hear of the comment as watchers; without a writer nobody does.
      const told = new Set([actor.personId, ...mentioned, ...recipients.map(recipient => recipient.id)]);
      const watchers = this.notificationEventWriter
        ? (await this.resourceOwners.watchers(actor, thread.resource, tx)).filter(personId => !told.has(personId)) : [];
      if (watchers.length > 0) {
        const label = await this.resourceOwners.read(actor, thread.resource, tx).then(view => view.label, () => '');
        await this.notificationEventWriter!.enqueueEvent(tx, {
          actor,
          source: (await this.prepareNotificationSource(actor, { owner: 'collaboration', type: 'comment', contractVersion: 1, id: comment.id }, tx)).source,
          eventKey: `thread-comment-watch:${comment.id}`,
          kind: 'issue_watch_comment',
          message: `${author.name} 在你关注的「${label}」下发布了${parent ? '回复' : '评论'}${commentExcerpt(content)}`.slice(0, 1000),
          personIds: watchers,
        });
      }
      await this.resourceOwners.participated(actor, thread.resource, { mentioned: [...resources.mentions.keys()], author: actor.personId }, tx);
      return this.commentView({ comment, author });
    });
    await this.resourceOwners.changed(actor, resource, `thread-comment:${published.id}:${published.revision}`);
    return published;
  }

  async updateComment(actor: Actor, commentId: string, rawInput: unknown): Promise<ThreadCommentView> {
    const input = updateThreadCommentInputSchema.parse(rawInput);
    const resource = await this.threadResourceForComment(actor, commentId);
    const updated = await tenantTransaction(this.runtime, actor, 'collaboration', 'thread.comment.update', async tx => {
      const writableThread = await this.requireWritableThread(actor, tx, await this.commentThreadId(tx, actor, commentId));
      const thread = writableThread.thread;
      const current = await this.lockComment(tx, actor, commentId);
      if (current.comment.authorId !== actor.personId) throw new DomainError(403, 'COMMENT_EDIT_DENIED', '只能编辑自己发布的评论');
      if (current.comment.deletedAt) throw new DomainError(409, 'COMMENT_DELETED', '已删除的评论不能编辑');
      if (current.comment.rowVersion !== input.expectedRevision) throw new DomainError(409, 'COMMENT_VERSION_CONFLICT', '评论已被他人修改，请刷新后再试');

      const resources = await this.validatePublishResources(tx, actor, thread, input.content, current.comment.id);
      const content = this.withMentionLabels(input.content, resources.mentions);
      const previousRevision = current.comment.rowVersion;
      await tx.insert(threadCommentRevisions).values({
        tenantId: actor.tenantId,
        commentId: current.comment.id,
        revision: previousRevision,
        content: current.comment.content,
        editedBy: actor.personId,
      });
      const [comment] = await tx.update(threadComments).set({
        content,
        contentHash: contentDigest(content),
        rowVersion: previousRevision + 1,
        updatedAt: new Date().toISOString(),
      }).where(and(eq(threadComments.tenantId, actor.tenantId), eq(threadComments.id, current.comment.id), eq(threadComments.rowVersion, previousRevision))).returning();
      if (!comment) throw new DomainError(409, 'COMMENT_VERSION_CONFLICT', '评论已被他人修改，请刷新后再试');
      const newAttachments = resources.attachments.filter(attachment => attachment.publishedCommentId === null);
      if (newAttachments.length > 0) {
        await tx.update(threadAttachments).set({ publishedCommentId: comment.id }).where(and(
          eq(threadAttachments.tenantId, actor.tenantId),
          inArray(threadAttachments.id, newAttachments.map(attachment => attachment.id)),
        ));
      }
      await this.audit(tx, actor, thread.id, 'thread.comment.revised', 'thread_comment', comment.id, { fromRevision: previousRevision, toRevision: comment.rowVersion });
      // Only people the edit newly mentions are told; those mentioned before already were.
      const earlier = new Set(markdownResources(current.comment.content.markdown)
        .filter(match => match.resource.owner === 'identity' && match.resource.type === 'person').map(match => match.resource.id));
      const added = [...resources.mentions.keys()].filter(personId => !earlier.has(personId));
      if (added.length > 0) {
        await this.tellMentioned(tx, actor, thread, comment.id, current.author.name, content, added);
        await this.resourceOwners.participated(actor, thread.resource, { mentioned: added, author: actor.personId }, tx);
      }
      return { comment: this.commentView({ comment, author: current.author }), resource: thread.resource };
    });
    await this.resourceOwners.changed(actor, updated.resource, `thread-comment:${updated.comment.id}:${updated.comment.revision}`);
    return updated.comment;
  }

  async deleteComment(actor: Actor, commentId: string, rawInput: unknown): Promise<void> {
    const input = deleteThreadCommentInputSchema.parse(rawInput);
    const resource = await this.threadResourceForComment(actor, commentId);
    const deletedComment = await tenantTransaction(this.runtime, actor, 'collaboration', 'thread.comment.delete', async tx => {
      const writableThread = await this.requireWritableThread(actor, tx, await this.commentThreadId(tx, actor, commentId));
      const thread = writableThread.thread;
      const current = await this.lockComment(tx, actor, commentId);
      const canManage = writableThread.canManage;
      if (current.comment.deletedAt) return { id: current.comment.id, resource: thread.resource, revision: current.comment.rowVersion };
      if (current.comment.rowVersion !== input.expectedRevision) throw new DomainError(409, 'COMMENT_VERSION_CONFLICT', '评论已被他人修改，请刷新后再试');
      if (current.comment.authorId !== actor.personId && !canManage) {
        throw new DomainError(403, 'COMMENT_DELETE_DENIED', '只能删除自己的评论，资源管理者可执行审核删除');
      }
      const [deleted] = await tx.update(threadComments).set({
        deletedAt: new Date().toISOString(),
        deletedBy: actor.personId,
        rowVersion: current.comment.rowVersion + 1,
        updatedAt: new Date().toISOString(),
      }).where(and(eq(threadComments.tenantId, actor.tenantId), eq(threadComments.id, current.comment.id), isNull(threadComments.deletedAt))).returning();
      if (!deleted) throw new DomainError(409, 'COMMENT_VERSION_CONFLICT', '评论已被他人修改，请刷新后再试');
      await this.audit(tx, actor, deleted.threadId, 'thread.comment.deleted', 'thread_comment', deleted.id, { revision: deleted.rowVersion });
      return { id: deleted.id, resource: thread.resource, revision: deleted.rowVersion };
    });
    await this.resourceOwners.changed(actor, deletedComment.resource, `thread-comment:${deletedComment.id}:${deletedComment.revision}:deleted`);
  }

  async listRevisions(actor: Actor, commentId: string): Promise<ThreadCommentRevisionView[]> {
    const current = await this.commentForActor(actor, commentId);
    const access = await this.resourceOwners.thread(actor, current.thread.resource, false);
    if (current.comment.authorId !== actor.personId && !access.canManage) {
      throw new DomainError(403, 'COMMENT_REVISION_DENIED', '仅评论作者或资源管理者可以查看历史修订内容');
    }
    const rows = await this.runtime.db.select({ revision: threadCommentRevisions, author: people })
      .from(threadCommentRevisions)
      .innerJoin(people, and(eq(people.tenantId, threadCommentRevisions.tenantId), eq(people.id, threadCommentRevisions.editedBy)))
      .where(and(eq(threadCommentRevisions.tenantId, actor.tenantId), eq(threadCommentRevisions.commentId, commentId)))
      .orderBy(asc(threadCommentRevisions.revision));
    return rows.map(row => ({
      commentId,
      revision: row.revision.revision,
      content: row.revision.content,
      editedBy: { id: row.author.id, name: row.author.name },
      createdAt: row.revision.createdAt,
    }));
  }

  async setSubscription(actor: Actor, resource: ResourceRef, rawInput: unknown): Promise<ThreadView> {
    const input = threadSubscriptionInputSchema.parse(rawInput);
    return tenantTransaction(this.runtime, actor, 'collaboration', 'thread.subscription.set', async tx => {
      await this.resourceOwners.thread(actor, resource, true, tx);
      const thread = await this.ensureThread(tx, actor, resource);
      if (input.subscribed) {
        await tx.insert(threadSubscriptions).values({ tenantId: actor.tenantId, threadId: thread.id, personId: actor.personId }).onConflictDoNothing();
      } else {
        await tx.delete(threadSubscriptions).where(and(
          eq(threadSubscriptions.tenantId, actor.tenantId),
          eq(threadSubscriptions.threadId, thread.id),
          eq(threadSubscriptions.personId, actor.personId),
        ));
      }
      await this.audit(tx, actor, thread.id, input.subscribed ? 'thread.subscription.created' : 'thread.subscription.removed', 'thread_subscription', thread.id, {});
      return this.threadView(thread, input.subscribed);
    });
  }

  async startAttachment(
    actor: Actor,
    resource: ResourceRef,
    rawInput: unknown,
  ): Promise<AttachmentUploadView> {
    const input = attachmentCreateInputSchema.parse(rawInput);
    const policy = attachmentPolicy();
    const name = requireAllowedAttachmentName(input.name);
    if (input.purpose === 'content' && !contentImageName(name)) {
      throw new DomainError(400, 'ATTACHMENT_TYPE_REJECTED', '正文里只能插入 PNG、JPG、GIF 或 WebP 图片');
    }
    if (input.size > policy.maxAttachmentBytes) throw new DomainError(400, 'ATTACHMENT_TOO_LARGE', `单个附件不能超过 ${policy.maxAttachmentBytes} 字节`);
    return tenantTransaction(this.runtime, actor, 'collaboration', 'thread.attachment.create', async tx => {
      await this.resourceOwners.thread(actor, resource, true, tx);
      const thread = await this.ensureThread(tx, actor, resource);
      const unsubmitted = await tx.select({ id: threadAttachments.id }).from(threadAttachments).where(and(
        eq(threadAttachments.tenantId, actor.tenantId),
        eq(threadAttachments.threadId, thread.id),
        eq(threadAttachments.uploadedBy, actor.personId),
        isNull(threadAttachments.publishedCommentId),
        eq(threadAttachments.purpose, input.purpose),
        // Content images wait for nothing once ready; only those still uploading count toward the limit.
        ...(input.purpose === 'content' ? [ne(threadAttachments.state, 'ready')] : []),
      ));
      if (unsubmitted.length >= policy.maxAttachmentsPerComment) {
        throw new DomainError(409, 'ATTACHMENT_SESSION_LIMIT', '请先移除未发布的附件后再继续上传');
      }
      const id = randomUUID();
      const [attachment] = await tx.insert(threadAttachments).values({
        id,
        tenantId: actor.tenantId,
        threadId: thread.id,
        uploadedBy: actor.personId,
        purpose: input.purpose,
        originalName: name,
        declaredMimeType: input.mimeType,
        byteSize: input.size,
        objectKey: `tenants/${actor.tenantId}/threads/${thread.id}/attachments/${id}`,
      }).returning();
      if (!attachment) throw new DomainError(500, 'ATTACHMENT_CREATE_FAILED', '无法创建附件上传会话');
      await this.audit(tx, actor, thread.id, 'thread.attachment.created', 'thread_attachment', attachment.id, { byteSize: attachment.byteSize });
      return {
        attachment: attachmentView(attachment),
        uploadPath: `/attachments/${attachment.id}/content`,
        attachmentPolicy: policy,
      };
    });
  }

  /**
   * Moves images the person pasted while the resource did not exist yet — held by its project — onto the resource
   * once it is created, so they belong to it and stay readable wherever it goes. Only the person's own ready content
   * images move; anything else named is left where it is.
   */
  async adoptContentAttachments(actor: Actor, rawInput: unknown): Promise<{ moved: string[] }> {
    const input = contentAttachmentAdoptionSchema.parse(rawInput);
    const moved = await tenantTransaction(this.runtime, actor, 'collaboration', 'thread.attachment.adopt', async tx => {
      await this.resourceOwners.thread(actor, input.from, true, tx);
      await this.resourceOwners.thread(actor, input.to, true, tx);
      const [from] = await tx.select().from(threads).where(and(eq(threads.tenantId, actor.tenantId), threadResourcePredicate(input.from)));
      if (!from) return [];
      const target = await this.ensureThread(tx, actor, input.to);
      const rows = await tx.update(threadAttachments).set({ threadId: target.id }).where(and(
        eq(threadAttachments.tenantId, actor.tenantId),
        eq(threadAttachments.threadId, from.id),
        eq(threadAttachments.uploadedBy, actor.personId),
        eq(threadAttachments.purpose, 'content'),
        eq(threadAttachments.state, 'ready'),
        inArray(threadAttachments.id, input.attachmentIds),
      )).returning({ id: threadAttachments.id });
      for (const row of rows) await this.audit(tx, actor, target.id, 'thread.attachment.adopted', 'thread_attachment', row.id, { fromThreadId: from.id });
      return rows.map(row => row.id);
    });
    return { moved };
  }

  async uploadAttachment(actor: Actor, attachmentId: string, source: AsyncIterable<Buffer | Uint8Array>): Promise<AttachmentUploadView> {
    const resource = await this.threadResourceForAttachment(actor, attachmentId);
    return withTenantInvocation(this.runtime, actor, 'collaboration', 'thread.attachment.upload', async () => {
      const initial = await tenantTransaction(this.runtime, actor, 'collaboration', 'thread.attachment.upload.begin', async tx => {
        const { attachment, thread } = await this.authorizedAttachment(actor, tx, attachmentId);
        this.requireThreadResource(thread, resource);
        if (attachment.uploadedBy !== actor.personId) throw new DomainError(403, 'ATTACHMENT_UPLOAD_DENIED', '只能上传自己创建的附件');
        if (!['pending', 'failed'].includes(attachment.state)) throw new DomainError(409, 'ATTACHMENT_UPLOAD_STATE_INVALID', '附件当前状态不能上传');
        await tx.update(threadAttachments).set({ state: 'scanning', failureReason: null }).where(and(
          eq(threadAttachments.tenantId, actor.tenantId),
          eq(threadAttachments.id, attachmentId),
          eq(threadAttachments.state, attachment.state),
        ));
        return { attachment };
      });

      let storage: PrivateAttachmentStorage | undefined;
      let result: UploadedAttachment;
      try {
        storage = this.storage ?? defaultAttachmentStorage();
        result = await streamPrivateAttachment(
          source,
          initial.attachment.byteSize,
          initial.attachment.originalName,
          initial.attachment.objectKey,
          storage,
          this.scannerFactory ?? defaultAttachmentScannerFactory(),
        );
      } catch (error) {
        if (storage) await storage.remove(initial.attachment.objectKey).catch(() => undefined);
        const outcome = await this.recordAttachmentUploadFailure(actor, attachmentId, error, resource);
        if (outcome) await this.resourceOwners.changed(actor, outcome.resource, `thread-attachment:${attachmentId}:${outcome.state}`);
        throw error;
      }

      let uploaded: AttachmentUploadView & { resource: ResourceRef };
      try {
        uploaded = await tenantTransaction(this.runtime, actor, 'collaboration', 'thread.attachment.upload.finalize', async tx => {
          const { attachment, thread } = await this.authorizedAttachment(actor, tx, attachmentId);
          this.requireThreadResource(thread, resource);
          if (attachment.uploadedBy !== actor.personId || attachment.state !== 'scanning') {
            throw new DomainError(409, 'ATTACHMENT_UPLOAD_STATE_INVALID', '附件上传状态已变化');
          }
          if (attachment.purpose === 'content' && !result.detectedMimeType.startsWith('image/')) {
            throw new DomainError(415, 'ATTACHMENT_TYPE_REJECTED', '正文里只能插入图片');
          }
          const [ready] = await tx.update(threadAttachments).set({
            state: 'ready',
            detectedMimeType: result.detectedMimeType,
            sha256: result.sha256,
            uploadedAt: new Date().toISOString(),
            scannedAt: new Date().toISOString(),
            failureReason: null,
          }).where(and(
            eq(threadAttachments.tenantId, actor.tenantId),
            eq(threadAttachments.id, attachmentId),
            eq(threadAttachments.state, 'scanning'),
          )).returning();
          if (!ready) throw new DomainError(409, 'ATTACHMENT_UPLOAD_STATE_INVALID', '附件上传状态已变化');
          await this.audit(tx, actor, ready.threadId, 'thread.attachment.ready', 'thread_attachment', ready.id, {
            byteSize: ready.byteSize,
            detectedMimeType: ready.detectedMimeType,
          });
          return {
            attachment: attachmentView(ready),
            uploadPath: `/attachments/${ready.id}/content`,
            attachmentPolicy: attachmentPolicy(),
            resource: thread.resource,
          };
        });
      } catch (error) {
        if (storage) await storage.remove(initial.attachment.objectKey).catch(() => undefined);
        throw error;
      }
      await this.resourceOwners.changed(actor, uploaded.resource, `thread-attachment:${uploaded.attachment.id}:ready`);
      return {
        attachment: uploaded.attachment,
        uploadPath: uploaded.uploadPath,
        attachmentPolicy: uploaded.attachmentPolicy,
      };
    });
  }

  async discardAttachment(actor: Actor, attachmentId: string): Promise<void> {
    const resource = await this.threadResourceForAttachment(actor, attachmentId);
    const objectKey = await tenantTransaction(this.runtime, actor, 'collaboration', 'thread.attachment.discard', async tx => {
      const { attachment, thread } = await this.authorizedAttachment(actor, tx, attachmentId);
      this.requireThreadResource(thread, resource);
      if (attachment.uploadedBy !== actor.personId) throw new DomainError(403, 'ATTACHMENT_DELETE_DENIED', '只能移除自己未发布的附件');
      if (attachment.publishedCommentId) throw new DomainError(409, 'ATTACHMENT_PUBLISHED', '已发布附件不能从草稿中移除');
      if (attachment.purpose === 'content' && attachment.state === 'ready') {
        throw new DomainError(409, 'ATTACHMENT_PUBLISHED', '正文图片已可查看，不能再移除');
      }
      await tx.delete(threadAttachments).where(and(
        eq(threadAttachments.tenantId, actor.tenantId),
        eq(threadAttachments.id, attachmentId),
        isNull(threadAttachments.publishedCommentId),
      ));
      await this.audit(tx, actor, thread.id, 'thread.attachment.discarded', 'thread_attachment', attachment.id, { state: attachment.state });
      return attachment.objectKey;
    });
    try {
      await (this.storage ?? defaultAttachmentStorage()).remove(objectKey);
    } catch {
      // This explicitly cleans up only the already allocated attachment object.
    }
  }

  async attachmentDownload(actor: Actor, attachmentId: string, preview: boolean): Promise<AttachmentDownload> {
    const current = await this.attachmentForActor(actor, attachmentId);
    const attachment = current.attachment;
    if (!attachmentAvailable(attachment, current.comment)) {
      throw new DomainError(404, 'ATTACHMENT_NOT_AVAILABLE', '附件当前不可下载');
    }
    const mimeType = attachment.detectedMimeType;
    if (!mimeType) throw new DomainError(404, 'ATTACHMENT_NOT_AVAILABLE', '附件当前不可下载');
    if (preview && !(mimeType.startsWith('image/') || mimeType === 'application/pdf')) {
      throw new DomainError(415, 'ATTACHMENT_PREVIEW_UNSUPPORTED', '此附件类型只能下载，不能在线预览');
    }
    const body = await (this.storage ?? defaultAttachmentStorage()).get(attachment.objectKey);
    return {
      body: body.body,
      contentType: mimeType,
      contentDisposition: preview ? 'inline' : 'attachment',
      filename: attachment.originalName,
    };
  }

  async forwardableAttachment(actor: Actor, sourceResource: ResourceRef, attachmentId: string): Promise<ForwardableAttachment> {
    const source = await this.forwardingSource(actor, sourceResource);
    const current = await this.attachmentForActor(actor, attachmentId);
    this.requireThreadResource(current.thread, source.threadResource);
    const attachment = current.attachment;
    if (
      (source.commentId !== null && attachment.publishedCommentId !== source.commentId)
      || attachment.state !== 'ready'
      || !current.comment
      || current.comment.threadId !== attachment.threadId
      || current.comment.deletedAt
      || !attachment.detectedMimeType
    ) {
      throw new DomainError(409, 'ATTACHMENT_NOT_FORWARDABLE', '附件尚未发布、已撤回或不可安全转发');
    }
    const object = await (this.storage ?? defaultAttachmentStorage()).get(attachment.objectKey);
    return {
      body: object.body,
      filename: attachment.originalName,
      mimeType: attachment.detectedMimeType,
      resource: sourceResource,
      threadId: attachment.threadId,
    };
  }

  async authorizeForwardableAttachment(
    actor: Actor,
    sourceResource: ResourceRef,
    attachmentId: string,
    tx: Transaction,
  ): Promise<ForwardableAttachmentMetadata> {
    const source = await this.forwardingSource(actor, sourceResource, tx);
    const [row] = await tx.select({ attachment: threadAttachments, thread: threads, comment: threadComments })
      .from(threadAttachments)
      .innerJoin(threads, and(eq(threads.tenantId, threadAttachments.tenantId), eq(threads.id, threadAttachments.threadId)))
      .innerJoin(threadComments, and(eq(threadComments.tenantId, threadAttachments.tenantId), eq(threadComments.id, threadAttachments.publishedCommentId)))
      .where(and(
        eq(threadAttachments.tenantId, actor.tenantId),
        eq(threadAttachments.id, attachmentId),
      )).for('update');
    if (!row) throw new DomainError(404, 'ATTACHMENT_NOT_FOUND', '讨论中不存在此附件');
    this.requireThreadResource(row.thread, source.threadResource);
    const { attachment, comment } = row;
    if (
      (source.commentId !== null && attachment.publishedCommentId !== source.commentId)
      || attachment.state !== 'ready'
      || comment.threadId !== attachment.threadId
      || comment.deletedAt
      || !attachment.detectedMimeType
      || !attachment.sha256
    ) {
      throw new DomainError(409, 'ATTACHMENT_NOT_FORWARDABLE', '附件尚未发布、已撤回或不可安全转发');
    }
    return {
      id: attachment.id,
      byteSize: attachment.byteSize,
      filename: attachment.originalName,
      mimeType: attachment.detectedMimeType,
      objectKey: attachment.objectKey,
      resource: sourceResource,
      sha256: attachment.sha256,
      threadId: attachment.threadId,
    };
  }

  async openForwardableAttachment(metadata: ForwardableAttachmentMetadata): Promise<ForwardableAttachment> {
    const object = await (this.storage ?? defaultAttachmentStorage()).get(metadata.objectKey);
    return {
      body: object.body,
      filename: metadata.filename,
      mimeType: metadata.mimeType,
      resource: metadata.resource,
      threadId: metadata.threadId,
    };
  }

  async listForwardableAttachments(actor: Actor, resource: ResourceRef): Promise<ThreadAttachmentView[]> {
    await this.resourceOwners.thread(actor, resource, false);
    const thread = await this.existingThread(actor, resource);
    if (!thread) return [];
    const rows = await this.runtime.db.select({ attachment: threadAttachments })
      .from(threadAttachments)
      .innerJoin(threadComments, and(
        eq(threadComments.tenantId, threadAttachments.tenantId),
        eq(threadComments.id, threadAttachments.publishedCommentId),
        eq(threadComments.threadId, thread.id),
      ))
      .where(and(
        eq(threadAttachments.tenantId, actor.tenantId),
        eq(threadAttachments.threadId, thread.id),
        eq(threadAttachments.state, 'ready'),
        isNull(threadComments.deletedAt),
      ))
      .orderBy(desc(threadAttachments.createdAt));
    return rows.map(row => attachmentView(row.attachment));
  }

  async documentReferencePreview(
    actor: Actor,
    resource: ResourceRef,
    input: DocumentReferencePreviewQuery,
  ): Promise<DocumentReferencePreview> {
    await this.resourceOwners.thread(actor, resource, false);
    const resolved = await this.documentResolver.resolveFeishuDocumentReference(actor, input.url);
    return {
      kind: resolved.kind,
      url: resolved.url,
      title: resolved.sourceAuthorized ? resolved.title : null,
      sourceAuthorized: resolved.sourceAuthorized,
      status: resolved.status,
    };
  }

  async createDocumentReference(
    actor: Actor,
    resource: ResourceRef,
    rawInput: unknown,
  ): Promise<DocumentReferenceView> {
    const input = documentReferenceCreateInputSchema.parse(rawInput);
    const reference = await withTenantInvocation(
      this.runtime,
      actor,
      'collaboration',
      'thread.document_reference.create',
      async () => {
        await tenantTransaction(this.runtime, actor, 'collaboration', 'thread.document_reference.create', async tx => {
          await this.resourceOwners.thread(actor, resource, true, tx);
        });
        const resolved = await this.documentResolver.resolveFeishuDocumentReference(actor, input.url);
        return tenantTransaction(this.runtime, actor, 'collaboration', 'thread.document_reference.create', async tx => {
          await this.resourceOwners.thread(actor, resource, true, tx);
          const thread = await this.ensureThread(tx, actor, resource);
          const resourceId = documentResourceId(resolved.url);
          const [inserted] = await tx.insert(threadDocumentReferences).values({
            tenantId: actor.tenantId,
            threadId: thread.id,
            addedBy: actor.personId,
            kind: resolved.kind,
            canonicalUrl: resolved.url,
            resourceId,
            title: resolved.sourceAuthorized ? resolved.title : null,
            sourceAuthorized: resolved.sourceAuthorized,
            status: resolved.status,
          }).onConflictDoNothing().returning();
          const current = inserted ?? (await tx.select().from(threadDocumentReferences).where(and(
            eq(threadDocumentReferences.tenantId, actor.tenantId),
            eq(threadDocumentReferences.threadId, thread.id),
            eq(threadDocumentReferences.kind, resolved.kind),
            eq(threadDocumentReferences.resourceId, resourceId),
          )))[0];
          if (!current) throw new DomainError(500, 'DOCUMENT_REFERENCE_WRITE_FAILED', '文档引用未能保存');
          await this.audit(tx, actor, thread.id, 'thread.document_reference.created', 'thread_document_reference', current.id, { kind: current.kind, status: current.status });
          return {
            reference: {
              id: current.id,
              kind: resolved.kind,
              url: resolved.url,
              title: resolved.sourceAuthorized ? resolved.title : null,
              sourceAuthorized: resolved.sourceAuthorized,
              status: resolved.status,
              createdAt: current.createdAt,
            },
            resource: thread.resource,
          };
        });
      },
    );
    await this.resourceOwners.changed(actor, reference.resource, `thread-document:${reference.reference.id}`);
    return reference.reference;
  }

  /** Queues one expiry pass per organization; the summary is the number queued. */
  async enqueueAttachmentCleanupScheduled(now = new Date()): Promise<string> {
    const policy = attachmentPolicy();
    const before = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000
      - policy.uploadExpiresAfterHours * 60 * 60 * 1000).toISOString();
    const tenantRows = await this.runtime.db.select({ tenantId: tenants.id }).from(tenants);
    let queued = 0;
    for (const tenant of tenantRows) {
      try {
        await tenantTransaction(
          this.runtime,
          { tenantId: tenant.tenantId, system: 'collaboration-attachment-expiry' },
          'collaboration',
          'thread.attachment.enqueue-expiry',
          async tx => {
            await enqueueModuleJob(this.runtime, tx, {
              key: 'collaboration-attachment-cleanup',
              authority: { tenantId: tenant.tenantId, system: 'collaboration-attachment-expiry' },
              source: { owner: 'collaboration', key: `attachment-cleanup:${before}` },
              payload: { before },
              dedupeKey: `collaboration-attachment-cleanup:${tenant.tenantId}:${before}`,
              purpose: 'cleanup',
            });
          },
        );
        queued += 1;
      } catch (error) {
        if (error instanceof DomainError && ['MODULE_NOT_ENABLED', 'MODULE_NOT_PROVISIONED', 'TENANT_NOT_FOUND'].includes(error.code)) continue;
        throw error;
      }
    }
    return `为 ${queued} 个组织排入未发布附件清理`;
  }

  async expireUnpublishedAttachments(): Promise<number> {
    const execution = requireModuleJob(this.runtime, 'collaboration-attachment-cleanup');
    const before = execution.payload.before;
    const cutoff = typeof before === 'string' ? new Date(before) : null;
    if (!cutoff || Number.isNaN(cutoff.getTime()) || execution.authority.tenantId !== execution.tenantId) return 0;
    const expiredAt = cutoff.toISOString();
    let storage: PrivateAttachmentStorage;
    try {
      storage = this.storage ?? defaultAttachmentStorage();
    } catch {
      return 0;
    }
    const stale = await tenantTransaction(
      this.runtime,
      execution.authority,
      'collaboration',
      'thread.attachment.expire',
      tx => tx.select({
        id: threadAttachments.id,
      }).from(threadAttachments).where(and(
        eq(threadAttachments.tenantId, execution.tenantId),
        isNull(threadAttachments.publishedCommentId),
        lt(threadAttachments.createdAt, expiredAt),
        keptContentImageExcluded(),
      )),
    );
    let expired = 0;
    for (const candidate of stale) {
      const attachment = await tenantTransaction(
        this.runtime,
        execution.authority,
        'collaboration',
        'thread.attachment.expire',
        async tx => {
          const [locked] = await tx.select().from(threadAttachments).where(and(
            eq(threadAttachments.tenantId, execution.tenantId),
            eq(threadAttachments.id, candidate.id),
          )).for('update');
          if (!locked || locked.publishedCommentId || locked.createdAt >= expiredAt || (locked.purpose === 'content' && locked.state === 'ready')) return null;
          const [deleted] = await tx.delete(threadAttachments).where(and(
            eq(threadAttachments.tenantId, execution.tenantId),
            eq(threadAttachments.id, candidate.id),
            isNull(threadAttachments.publishedCommentId),
            lt(threadAttachments.createdAt, expiredAt),
          )).returning();
          return deleted ?? null;
        },
      );
      if (!attachment) continue;
      expired += 1;
      await storage.remove(attachment.objectKey).catch(() => undefined);
    }
    return expired;
  }

  private async existingThread(actor: Actor, resource: ResourceRef): Promise<ThreadRow | null> {
    const [thread] = await this.runtime.db.select().from(threads).where(and(
      eq(threads.tenantId, actor.tenantId),
      threadResourcePredicate(resource),
    ));
    return thread ?? null;
  }

  private async ensureThread(tx: Transaction, actor: Actor, resource: ResourceRef): Promise<ThreadRow> {
    await tx.insert(threads).values({
      tenantId: actor.tenantId,
      resource,
    }).onConflictDoNothing();
    const [thread] = await tx.select().from(threads).where(and(
      eq(threads.tenantId, actor.tenantId),
      threadResourcePredicate(resource),
    )).for('update');
    if (!thread) throw new DomainError(500, 'THREAD_CREATE_FAILED', '讨论串未能创建');
    if (sameResource(thread.resource, resource)) return thread;
    const [upgraded] = await tx.update(threads).set({ resource }).where(and(
      eq(threads.tenantId, actor.tenantId),
      eq(threads.id, thread.id),
    )).returning();
    if (!upgraded) throw new DomainError(500, 'THREAD_CREATE_FAILED', '讨论串未能创建');
    return upgraded;
  }

  private async isSubscribed(actor: Actor, threadId: string): Promise<boolean> {
    const [subscription] = await this.runtime.db.select({ threadId: threadSubscriptions.threadId })
      .from(threadSubscriptions)
      .where(and(
        eq(threadSubscriptions.tenantId, actor.tenantId),
        eq(threadSubscriptions.threadId, threadId),
        eq(threadSubscriptions.personId, actor.personId),
      ));
    return Boolean(subscription);
  }

  private threadView(thread: ThreadRow, subscribed: boolean): ThreadView {
    return {
      id: thread.id,
      resource: thread.resource,
      subscribed,
      createdAt: thread.createdAt,
    };
  }

  private async timeline(actor: Actor, thread: ThreadRow, pagination: PaginationInput): Promise<{ comments: ThreadCommentView[]; nextCursor: string | null }> {
    const cursor = pagination.cursor ? parseCursor(pagination.cursor) : null;
    const where = cursor
      ? and(
        eq(threadComments.tenantId, actor.tenantId),
        eq(threadComments.threadId, thread.id),
        isNull(threadComments.parentId),
        or(
          lt(threadComments.createdAt, cursor.createdAt),
          and(eq(threadComments.createdAt, cursor.createdAt), lt(threadComments.id, cursor.id)),
        ),
      )
      : and(eq(threadComments.tenantId, actor.tenantId), eq(threadComments.threadId, thread.id), isNull(threadComments.parentId));
    const rows = await this.runtime.db.select({ comment: threadComments, author: people })
      .from(threadComments)
      .innerJoin(people, and(eq(people.tenantId, threadComments.tenantId), eq(people.id, threadComments.authorId)))
      .where(where)
      .orderBy(desc(threadComments.createdAt), desc(threadComments.id))
      .limit(pagination.limit + 1);
    const page = rows.slice(0, pagination.limit);
    const next = rows.length > pagination.limit ? page.at(-1)?.comment : undefined;
    return {
      comments: await this.withReplySummaries(actor, thread.id, page),
      nextCursor: next ? encodeCursor(next.createdAt, next.id) : null,
    };
  }

  private async replyTimeline(
    actor: Actor,
    threadId: string,
    rootId: string,
    pagination: ReplyPaginationInput,
  ): Promise<{ replies: ThreadCommentView[]; nextCursor: string | null; totalCount: number }> {
    const cursor = pagination.cursor ? parseCursor(pagination.cursor) : null;
    const where = cursor
      ? and(
        eq(threadComments.tenantId, actor.tenantId),
        eq(threadComments.threadId, threadId),
        eq(threadComments.parentId, rootId),
        or(
          gt(threadComments.createdAt, cursor.createdAt),
          and(eq(threadComments.createdAt, cursor.createdAt), gt(threadComments.id, cursor.id)),
        ),
      )
      : and(
        eq(threadComments.tenantId, actor.tenantId),
        eq(threadComments.threadId, threadId),
        eq(threadComments.parentId, rootId),
      );
    const [rows, totals] = await Promise.all([
      this.runtime.db.select({ comment: threadComments, author: people })
        .from(threadComments)
        .innerJoin(people, and(eq(people.tenantId, threadComments.tenantId), eq(people.id, threadComments.authorId)))
        .where(where)
        .orderBy(asc(threadComments.createdAt), asc(threadComments.id))
        .limit(pagination.limit + 1),
      this.runtime.db.select({ total: count() })
        .from(threadComments)
        .where(and(
          eq(threadComments.tenantId, actor.tenantId),
          eq(threadComments.threadId, threadId),
          eq(threadComments.parentId, rootId),
        )),
    ]);
    const page = rows.slice(0, pagination.limit);
    const next = rows.length > pagination.limit ? page.at(-1)?.comment : undefined;
    return {
      replies: page.map(row => this.commentView(row)),
      nextCursor: next ? encodeCursor(next.createdAt, next.id) : null,
      totalCount: Number(totals[0]?.total ?? 0),
    };
  }

  private async focusedComment(
    actor: Actor,
    thread: ThreadRow,
    commentId: string,
  ): Promise<{ root: CommentWithAuthor; comment: ThreadCommentView } | null> {
    const [row] = await this.runtime.db.select({ comment: threadComments, author: people })
      .from(threadComments)
      .innerJoin(people, and(eq(people.tenantId, threadComments.tenantId), eq(people.id, threadComments.authorId)))
      .where(and(eq(threadComments.tenantId, actor.tenantId), eq(threadComments.threadId, thread.id), eq(threadComments.id, commentId)));
    if (!row) return null;
    if (!row.comment.parentId) return { root: row, comment: this.commentView(row) };
    const root = await this.rootComment(actor, thread.id, row.comment.parentId);
    return { root, comment: this.commentView(row) };
  }

  private async rootComment(actor: Actor, threadId: string, rootId: string): Promise<CommentWithAuthor> {
    const [root] = await this.runtime.db.select({ comment: threadComments, author: people })
      .from(threadComments)
      .innerJoin(people, and(eq(people.tenantId, threadComments.tenantId), eq(people.id, threadComments.authorId)))
      .where(and(
        eq(threadComments.tenantId, actor.tenantId),
        eq(threadComments.threadId, threadId),
        eq(threadComments.id, rootId),
        isNull(threadComments.parentId),
      ));
    if (!root) throw new DomainError(404, 'TOPIC_NOT_FOUND', '讨论主题不存在');
    return root;
  }

  private async focusedReply(actor: Actor, threadId: string, rootId: string, commentId: string): Promise<ThreadCommentView | null> {
    const [reply] = await this.runtime.db.select({ comment: threadComments, author: people })
      .from(threadComments)
      .innerJoin(people, and(eq(people.tenantId, threadComments.tenantId), eq(people.id, threadComments.authorId)))
      .where(and(
        eq(threadComments.tenantId, actor.tenantId),
        eq(threadComments.threadId, threadId),
        eq(threadComments.id, commentId),
        eq(threadComments.parentId, rootId),
      ));
    return reply ? this.commentView(reply) : null;
  }

  private async withReplySummaries(actor: Actor, threadId: string, roots: CommentWithAuthor[]): Promise<ThreadCommentView[]> {
    const result = roots.map(row => this.commentView(row));
    if (roots.length === 0) return result;
    const rootIds = roots.map(root => root.comment.id);
    const [totals, previews] = await Promise.all([
      this.runtime.db.select({ parentId: threadComments.parentId, total: count() })
        .from(threadComments)
        .where(and(
          eq(threadComments.tenantId, actor.tenantId),
          eq(threadComments.threadId, threadId),
          inArray(threadComments.parentId, rootIds),
        ))
        .groupBy(threadComments.parentId),
      Promise.all(roots.map(root => this.runtime.db.select({ comment: threadComments, author: people })
        .from(threadComments)
        .innerJoin(people, and(eq(people.tenantId, threadComments.tenantId), eq(people.id, threadComments.authorId)))
        .where(and(
          eq(threadComments.tenantId, actor.tenantId),
          eq(threadComments.threadId, threadId),
          eq(threadComments.parentId, root.comment.id),
        ))
        .orderBy(desc(threadComments.createdAt), desc(threadComments.id))
        .limit(2))),
    ]);
    const totalByRoot = new Map(totals.flatMap(row => row.parentId ? [[row.parentId, Number(row.total)] as const] : []));
    for (const [index, comment] of result.entries()) {
      comment.replyCount = totalByRoot.get(comment.id) ?? 0;
      comment.replyPreview = previews[index]!.reverse().map(row => this.commentView(row));
    }
    return result;
  }

  private commentView(row: CommentWithAuthor): ThreadCommentView {
    return {
      id: row.comment.id,
      threadId: row.comment.threadId,
      parentId: row.comment.parentId,
      replyToId: row.comment.replyToId,
      author: row.author,
      content: row.comment.deletedAt ? null : row.comment.content,
      revision: row.comment.rowVersion,
      deleted: Boolean(row.comment.deletedAt),
      createdAt: row.comment.createdAt,
      updatedAt: row.comment.updatedAt,
      replyCount: 0,
      replyPreview: [],
    };
  }

  private async visibleResources(actor: Actor, thread: ThreadRow, comments: ThreadCommentView[]): Promise<{ attachments: ThreadAttachmentView[]; documentReferences: DocumentReferenceView[] }> {
    await this.resourceOwners.thread(actor, thread.resource, false);
    const attachmentIds = new Set<string>();
    const documentReferenceIds = new Set<string>();
    const collect = (comment: ThreadCommentView) => {
      if (comment.content) collectResourceIds(comment.content, attachmentIds, documentReferenceIds);
      for (const preview of comment.replyPreview) collect(preview);
    };
    for (const comment of comments) collect(comment);
    const attachments = attachmentIds.size === 0 ? [] : await this.runtime.db.select().from(threadAttachments).where(and(
      eq(threadAttachments.tenantId, actor.tenantId),
      eq(threadAttachments.threadId, thread.id),
      eq(threadAttachments.state, 'ready'),
      inArray(threadAttachments.id, [...attachmentIds]),
    ));
    const references = documentReferenceIds.size === 0 ? [] : await this.runtime.db.select().from(threadDocumentReferences).where(and(
      eq(threadDocumentReferences.tenantId, actor.tenantId),
      eq(threadDocumentReferences.threadId, thread.id),
      inArray(threadDocumentReferences.id, [...documentReferenceIds]),
    ));
    const documentReferences = await Promise.all(references.map(async reference => {
      const current: DocumentReferencePreview = await this.documentResolver.resolveFeishuDocumentReference(actor, reference.canonicalUrl).catch(() => ({
        kind: reference.kind,
        url: reference.canonicalUrl,
        title: null,
        sourceAuthorized: false,
        status: 'unavailable',
      }));
      return {
        id: reference.id,
        ...current,
        title: current.sourceAuthorized ? current.title : null,
        createdAt: reference.createdAt,
      };
    }));
    return { attachments: attachments.map(attachmentView), documentReferences };
  }

  /**
   * Tells the people a comment mentions, the author aside, that it names them, with a line of what it says; returns who
   * was told. Mentioning is a request to the person, so it is a kind of its own that cannot be muted.
   */
  private async tellMentioned(
    tx: Transaction, actor: Actor, thread: ThreadRow, commentId: string, authorName: string, content: MarkdownContent, personIds: string[],
  ): Promise<string[]> {
    const wanted = [...new Set(personIds)].filter(personId => personId !== actor.personId);
    if (wanted.length === 0 || !this.notificationEventWriter) return [];
    const recipients = await this.resourceOwners.recipients(actor, thread.resource, wanted, tx);
    if (recipients.length === 0) return [];
    const label = await this.resourceOwners.read(actor, thread.resource, tx).then(view => view.label, () => '');
    await this.notificationEventWriter.enqueueEvent(tx, {
      actor,
      source: (await this.prepareNotificationSource(actor, { owner: 'collaboration', type: 'comment', contractVersion: 1, id: commentId }, tx)).source,
      eventKey: `thread-comment-mention:${commentId}:${randomUUID()}`,
      kind: 'mention',
      message: `${authorName} 在${label ? `「${label}」的` : ''}讨论中提到了你${commentExcerpt(content)}`.slice(0, 1000),
      personIds: recipients.map(recipient => recipient.id),
    });
    return recipients.map(recipient => recipient.id);
  }

  private async validatePublishResources(
    tx: Transaction,
    actor: Actor,
    thread: ThreadRow,
    content: MarkdownContent,
    editingCommentId: string | null,
  ): Promise<{ attachments: AttachmentRow[]; documentReferences: Array<typeof threadDocumentReferences.$inferSelect>; mentions: Map<string, string> }> {
    const attachmentIds = new Set<string>();
    const documentReferenceIds = new Set<string>();
    const mentionIds = new Set<string>();
    collectResourceIds(content, attachmentIds, documentReferenceIds, mentionIds);
    const policy = attachmentPolicy();
    if (attachmentIds.size > policy.maxAttachmentsPerComment) throw new DomainError(400, 'ATTACHMENT_COUNT_EXCEEDED', '评论包含的附件数量超过限制');
    const attachments = attachmentIds.size === 0 ? [] : await tx.select().from(threadAttachments).where(and(
      eq(threadAttachments.tenantId, actor.tenantId),
      eq(threadAttachments.threadId, thread.id),
      inArray(threadAttachments.id, [...attachmentIds]),
    )).for('update');
    if (attachments.length !== attachmentIds.size) throw new DomainError(400, 'ATTACHMENT_SCOPE_INVALID', '评论引用了不属于此讨论的附件');
    const total = attachments.reduce((sum, attachment) => sum + attachment.byteSize, 0);
    if (total > policy.maxTotalAttachmentBytes) throw new DomainError(400, 'ATTACHMENT_TOTAL_TOO_LARGE', '评论附件总大小超过限制');
    for (const attachment of attachments) {
      // A description's image may be quoted in a comment; it stays the description's and is never bound to the comment.
      if (attachment.purpose === 'content' && attachment.state === 'ready') continue;
      const alreadyBound = editingCommentId !== null && attachment.publishedCommentId === editingCommentId;
      const readyToBind = attachment.publishedCommentId === null && attachment.uploadedBy === actor.personId && attachment.state === 'ready';
      if (!alreadyBound && !readyToBind) throw new DomainError(409, 'ATTACHMENT_NOT_READY', '评论只能引用本次上传且已完成安全检查的附件');
    }
    const documentReferences = documentReferenceIds.size === 0 ? [] : await tx.select().from(threadDocumentReferences).where(and(
      eq(threadDocumentReferences.tenantId, actor.tenantId),
      eq(threadDocumentReferences.threadId, thread.id),
      inArray(threadDocumentReferences.id, [...documentReferenceIds]),
    ));
    if (documentReferences.length !== documentReferenceIds.size) throw new DomainError(400, 'DOCUMENT_REFERENCE_SCOPE_INVALID', '评论引用了不属于此讨论的文档');
    const recipients = await this.resourceOwners.recipients(actor, thread.resource, [...mentionIds], tx);
    if (recipients.length !== mentionIds.size) throw new DomainError(400, 'MENTION_TARGET_INVALID', '只能提及当前资源中的在职成员');
    return {
      attachments: attachments.filter(attachment => attachment.purpose === 'comment'),
      documentReferences,
      mentions: new Map(recipients.map(person => [person.id, person.name])),
    };
  }

  private withMentionLabels(content: MarkdownContent, names: Map<string, string>): MarkdownContent {
    const resources = markdownResources(content.markdown).sort((left, right) => right.start - left.start);
    if (resources.length === 0) return content;

    let markdown = content.markdown;
    for (const match of resources) {
      const label = match.resource.owner === 'identity' && match.resource.type === 'person'
        && match.resource.contractVersion === 1
        ? names.get(match.resource.id) ?? match.label
        : match.label;
      markdown = `${markdown.slice(0, match.start)}${markdownResourceLink(match.resource, label)}${markdown.slice(match.end)}`;
    }
    return { ...content, markdown };
  }

  /**
   * The topic a reply goes under, and the reply it answers when it answers one: topics stay one level deep, so a reply
   * to a reply joins the same topic and remembers whom it answers.
   */
  private async parentForPublication(tx: Transaction, actor: Actor, thread: ThreadRow, parentId: string | null): Promise<{ parent: CommentRow | null; replyTo: CommentRow | null }> {
    if (!parentId) return { parent: null, replyTo: null };
    const load = async (id: string) => (await tx.select().from(threadComments).where(and(
      eq(threadComments.tenantId, actor.tenantId),
      eq(threadComments.id, id),
      eq(threadComments.threadId, thread.id),
    )).for('update'))[0];
    const target = await load(parentId);
    if (!target || target.deletedAt) throw new DomainError(400, 'REPLY_TARGET_INVALID', '回复目标不存在或已删除');
    if (!target.parentId) return { parent: target, replyTo: null };
    const root = await load(target.parentId);
    if (!root || root.deletedAt) throw new DomainError(400, 'REPLY_TARGET_INVALID', '回复所在的评论不存在或已删除');
    return { parent: root, replyTo: target };
  }

  private async activePerson(db: Executor, actor: Actor): Promise<{ id: string; name: string }> {
    const [person] = await db.select({ id: people.id, name: people.name }).from(people).where(and(
      eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId), eq(people.active, true),
    ));
    if (!person) throw new DomainError(403, 'ACTOR_INACTIVE', '当前人员已停用');
    return person;
  }

  private async commentByPublicationKey(tx: Transaction, actor: Actor, publicationKey: string): Promise<CommentWithAuthor | null> {
    const [row] = await tx.select({ comment: threadComments, author: people })
      .from(threadComments)
      .innerJoin(people, and(eq(people.tenantId, threadComments.tenantId), eq(people.id, threadComments.authorId)))
      .where(and(
        eq(threadComments.tenantId, actor.tenantId),
        eq(threadComments.authorId, actor.personId),
        eq(threadComments.publicationKey, publicationKey),
      ));
    return row ?? null;
  }

  private async lockComment(tx: Transaction, actor: Actor, commentId: string): Promise<CommentWithAuthor> {
    const [row] = await tx.select({ comment: threadComments, author: people })
      .from(threadComments)
      .innerJoin(people, and(eq(people.tenantId, threadComments.tenantId), eq(people.id, threadComments.authorId)))
      .where(and(eq(threadComments.tenantId, actor.tenantId), eq(threadComments.id, commentId)))
      .for('update');
    if (!row) throw new DomainError(404, 'COMMENT_NOT_FOUND', '评论不存在');
    return row;
  }

  private async commentThreadId(tx: Transaction, actor: Actor, commentId: string): Promise<string> {
    const [comment] = await tx.select({ threadId: threadComments.threadId }).from(threadComments).where(and(
      eq(threadComments.tenantId, actor.tenantId),
      eq(threadComments.id, commentId),
    ));
    if (!comment) throw new DomainError(404, 'COMMENT_NOT_FOUND', '评论不存在');
    return comment.threadId;
  }

  private async commentForActor(actor: Actor, commentId: string): Promise<{ comment: CommentRow; thread: ThreadRow }> {
    const [row] = await this.runtime.db.select({ comment: threadComments, thread: threads })
      .from(threadComments)
      .innerJoin(threads, and(eq(threads.tenantId, threadComments.tenantId), eq(threads.id, threadComments.threadId)))
      .where(and(eq(threadComments.tenantId, actor.tenantId), eq(threadComments.id, commentId)));
    if (!row) throw new DomainError(404, 'COMMENT_NOT_FOUND', '评论不存在');
    await this.resourceOwners.thread(actor, row.thread.resource, false);
    return row;
  }

  private async requireWritableThread(
    actor: Actor,
    tx: Transaction,
    threadId: string,
  ): Promise<{ thread: ThreadRow; canManage: boolean }> {
    const [candidate] = await tx.select().from(threads).where(and(
      eq(threads.tenantId, actor.tenantId),
      eq(threads.id, threadId),
    ));
    if (!candidate) throw new DomainError(404, 'THREAD_NOT_FOUND', '讨论串不存在');
    const access = await this.resourceOwners.thread(actor, candidate.resource, true, tx);
    const [thread] = await tx.select().from(threads).where(and(
      eq(threads.tenantId, actor.tenantId),
      eq(threads.id, threadId),
    )).for('update');
    if (!thread) throw new DomainError(404, 'THREAD_NOT_FOUND', '讨论串不存在');
    this.requireThreadResource(thread, access.resource);
    return { thread, canManage: access.canManage };
  }

  private async attachmentThreadId(tx: Transaction, actor: Actor, attachmentId: string): Promise<string> {
    const [attachment] = await tx.select({ threadId: threadAttachments.threadId }).from(threadAttachments).where(and(
      eq(threadAttachments.tenantId, actor.tenantId),
      eq(threadAttachments.id, attachmentId),
    ));
    if (!attachment) throw new DomainError(404, 'ATTACHMENT_NOT_FOUND', '附件不存在');
    return attachment.threadId;
  }

  private async lockAttachment(tx: Transaction, actor: Actor, attachmentId: string): Promise<AttachmentRow> {
    const [attachment] = await tx.select().from(threadAttachments).where(and(
      eq(threadAttachments.tenantId, actor.tenantId),
      eq(threadAttachments.id, attachmentId),
    )).for('update');
    if (!attachment) throw new DomainError(404, 'ATTACHMENT_NOT_FOUND', '附件不存在');
    return attachment;
  }

  private async requireReadableThread(actor: Actor, tx: Transaction, threadId: string): Promise<ThreadRow> {
    const [candidate] = await tx.select().from(threads).where(and(
      eq(threads.tenantId, actor.tenantId),
      eq(threads.id, threadId),
    ));
    if (!candidate) throw new DomainError(404, 'THREAD_NOT_FOUND', '讨论串不存在');
    const access = await this.resourceOwners.thread(actor, candidate.resource, false, tx);
    const [thread] = await tx.select().from(threads).where(and(
      eq(threads.tenantId, actor.tenantId),
      eq(threads.id, threadId),
    )).for('update');
    if (!thread) throw new DomainError(404, 'THREAD_NOT_FOUND', '讨论串不存在');
    this.requireThreadResource(thread, access.resource);
    return thread;
  }

  private async authorizedAttachment(
    actor: Actor,
    tx: Transaction,
    attachmentId: string,
  ): Promise<{ attachment: AttachmentRow; thread: ThreadRow }> {
    const thread = await this.requireReadableThread(actor, tx, await this.attachmentThreadId(tx, actor, attachmentId));
    const attachment = await this.lockAttachment(tx, actor, attachmentId);
    if (attachment.threadId !== thread.id) {
      throw new DomainError(409, 'ATTACHMENT_UPLOAD_STATE_INVALID', '附件关联的讨论已变化');
    }
    return { attachment, thread };
  }

  private async recordAttachmentUploadFailure(
    actor: Actor,
    attachmentId: string,
    error: unknown,
    resource: ResourceRef,
  ): Promise<{ resource: ResourceRef; state: 'rejected' | 'failed' } | null> {
    const rejected = error instanceof DomainError && ['ATTACHMENT_REJECTED', 'ATTACHMENT_TYPE_REJECTED'].includes(error.code);
    const state = rejected ? 'rejected' : 'failed';
    const reason = error instanceof DomainError ? error.message : '上传或安全检查失败，请重试';
    return tenantTransaction(this.runtime, actor, 'collaboration', 'thread.attachment.upload.finalize', async tx => {
      const { attachment, thread } = await this.authorizedAttachment(actor, tx, attachmentId);
      this.requireThreadResource(thread, resource);
      if (attachment.uploadedBy !== actor.personId || attachment.state !== 'scanning') return null;
      const [updated] = await tx.update(threadAttachments).set({
        state,
        failureReason: reason,
        scannedAt: new Date().toISOString(),
      }).where(and(
        eq(threadAttachments.tenantId, actor.tenantId),
        eq(threadAttachments.id, attachmentId),
        eq(threadAttachments.state, 'scanning'),
      )).returning();
      return updated ? { resource: thread.resource, state } : null;
    });
  }

  private async attachmentForActor(actor: Actor, attachmentId: string): Promise<{ attachment: AttachmentRow; thread: ThreadRow; comment: CommentRow | null }> {
    const [row] = await this.runtime.db.select({ attachment: threadAttachments, thread: threads, comment: threadComments })
      .from(threadAttachments)
      .innerJoin(threads, and(eq(threads.tenantId, threadAttachments.tenantId), eq(threads.id, threadAttachments.threadId)))
      .leftJoin(threadComments, and(eq(threadComments.tenantId, threadAttachments.tenantId), eq(threadComments.id, threadAttachments.publishedCommentId)))
      .where(and(eq(threadAttachments.tenantId, actor.tenantId), eq(threadAttachments.id, attachmentId)));
    if (!row) throw new DomainError(404, 'ATTACHMENT_NOT_FOUND', '附件不存在');
    await this.resourceOwners.thread(actor, row.thread.resource, false);
    return row;
  }

  private async threadResourceForComment(actor: Actor, commentId: string): Promise<ResourceRef> {
    const [row] = await this.runtime.db.select({ resource: threads.resource })
      .from(threadComments)
      .innerJoin(threads, and(eq(threads.tenantId, threadComments.tenantId), eq(threads.id, threadComments.threadId)))
      .where(and(eq(threadComments.tenantId, actor.tenantId), eq(threadComments.id, commentId)));
    if (!row) throw new DomainError(404, 'COMMENT_NOT_FOUND', '评论不存在');
    return row.resource;
  }

  private async threadResourceForAttachment(actor: Actor, attachmentId: string): Promise<ResourceRef> {
    const [row] = await this.runtime.db.select({ resource: threads.resource })
      .from(threadAttachments)
      .innerJoin(threads, and(eq(threads.tenantId, threadAttachments.tenantId), eq(threads.id, threadAttachments.threadId)))
      .where(and(eq(threadAttachments.tenantId, actor.tenantId), eq(threadAttachments.id, attachmentId)));
    if (!row) throw new DomainError(404, 'ATTACHMENT_NOT_FOUND', '附件不存在');
    return row.resource;
  }

  private requireThreadResource(thread: ThreadRow, resource: ResourceRef): void {
    if (!sameResource(thread.resource, resource)) {
      throw new DomainError(409, 'THREAD_RESOURCE_CHANGED', '讨论资源在操作期间发生变化，请重新核对');
    }
  }

  private async commentSource(
    actor: Actor,
    resource: ResourceRef,
    tx?: Transaction,
    currentVersion?: number,
  ): Promise<{ comment: CommentRow; thread: ThreadRow }> {
    if (!isCollaborationResource(resource, 'comment')) {
      throw new DomainError(403, 'RESOURCE_OWNER_UNAVAILABLE', '资源类型、版本或读取资格不可用');
    }
    const db: Executor = tx ?? this.runtime.db;
    const query = db.select({ comment: threadComments, thread: threads })
      .from(threadComments)
      .innerJoin(threads, and(eq(threads.tenantId, threadComments.tenantId), eq(threads.id, threadComments.threadId)))
      .where(and(eq(threadComments.tenantId, actor.tenantId), eq(threadComments.id, resource.id)));
    const [row] = tx ? await query.for('update') : await query;
    if (!row || row.comment.deletedAt) throw new DomainError(404, 'NOTIFICATION_SOURCE_NOT_FOUND', '通知关联的评论不存在或已删除');
    if (currentVersion !== undefined && row.comment.rowVersion !== currentVersion) {
      throw new DomainError(403, 'NOTIFICATION_SOURCE_FORBIDDEN', '通知来源评论已更新、删除或不再可读取');
    }
    await this.resourceOwners.thread(actor, row.thread.resource, false, tx);
    return row;
  }

  private async forwardingSource(
    actor: Actor,
    resource: ResourceRef,
    tx?: Transaction,
  ): Promise<{ threadResource: ResourceRef; commentId: string | null }> {
    if (isCollaborationResource(resource, 'comment')) {
      const source = await this.commentSource(actor, resource, tx);
      return { threadResource: source.thread.resource, commentId: source.comment.id };
    }
    await this.resourceOwners.thread(actor, resource, false, tx);
    return { threadResource: resource, commentId: null };
  }

  private async objectPath(actor: Actor, resource: ResourceRef, commentId?: string, tx?: Transaction): Promise<string | null> {
    const view = await this.resourceOwners.read(actor, resource, tx);
    if (!view.href) return null;
    return commentId ? `${view.href}?comment=${encodeURIComponent(commentId)}` : view.href;
  }


  async readCommentResource(actor: Actor, resource: ResourceRef, tx?: Transaction): Promise<ResourceView> {
    const source = await this.commentSource(actor, resource, tx);
    return {
      resource,
      version: source.comment.rowVersion,
      label: '讨论评论',
      href: await this.objectPath(actor, source.thread.resource, source.comment.id, tx),
    };
  }

  async readAttachmentResource(actor: Actor, resource: ResourceRef, tx?: Transaction): Promise<ResourceView> {
    if (!isCollaborationResource(resource, 'attachment')) {
      throw new DomainError(403, 'RESOURCE_OWNER_UNAVAILABLE', '资源类型、版本或读取资格不可用');
    }
    const db: Executor = tx ?? this.runtime.db;
    const query = db.select({ attachment: threadAttachments, thread: threads, comment: threadComments })
      .from(threadAttachments)
      .innerJoin(threads, and(eq(threads.tenantId, threadAttachments.tenantId), eq(threads.id, threadAttachments.threadId)))
      .leftJoin(threadComments, and(eq(threadComments.tenantId, threadAttachments.tenantId), eq(threadComments.id, threadAttachments.publishedCommentId)))
      .where(and(eq(threadAttachments.tenantId, actor.tenantId), eq(threadAttachments.id, resource.id)));
    const [row] = tx ? await query.for('update', { of: threadAttachments }) : await query;
    if (!row || !attachmentAvailable(row.attachment, row.comment)) {
      throw new DomainError(404, 'ATTACHMENT_NOT_AVAILABLE', '附件当前不可访问');
    }
    await this.resourceOwners.thread(actor, row.thread.resource, false, tx);
    return {
      resource,
      version: 1,
      label: row.attachment.originalName,
      href: `/api/v1/attachments/${encodeURIComponent(row.attachment.id)}/download`,
      previewable: attachmentView(row.attachment).previewable,
    };
  }

  async readDocumentResource(actor: Actor, resource: ResourceRef, tx?: Transaction): Promise<ResourceView> {
    if (!isCollaborationResource(resource, 'document')) {
      throw new DomainError(403, 'RESOURCE_OWNER_UNAVAILABLE', '资源类型、版本或读取资格不可用');
    }
    const db: Executor = tx ?? this.runtime.db;
    const query = db.select({ reference: threadDocumentReferences, thread: threads })
      .from(threadDocumentReferences)
      .innerJoin(threads, and(eq(threads.tenantId, threadDocumentReferences.tenantId), eq(threads.id, threadDocumentReferences.threadId)))
      .where(and(eq(threadDocumentReferences.tenantId, actor.tenantId), eq(threadDocumentReferences.id, resource.id)));
    const [row] = tx ? await query.for('update') : await query;
    if (!row) throw new DomainError(404, 'DOCUMENT_REFERENCE_NOT_FOUND', '文档引用不存在');
    await this.resourceOwners.thread(actor, row.thread.resource, false, tx);
    const resolved = await this.documentResolver.resolveFeishuDocumentReference(actor, row.reference.canonicalUrl).catch(() => null);
    return {
      resource,
      version: 1,
      label: resolved?.sourceAuthorized && resolved.title ? resolved.title : '受限文档',
      href: resolved?.sourceAuthorized ? resolved.url : null,
    };
  }

  async notificationParticipants(tenantId: string, resource: ResourceRef, tx?: Transaction): Promise<readonly string[]> {
    if (!isCollaborationResource(resource, 'comment')) {
      throw new DomainError(403, 'NOTIFICATION_SOURCE_UNAVAILABLE', '通知来源类型不可用');
    }
    const [row] = await (tx ?? this.runtime.db).select({ resource: threads.resource }).from(threadComments)
      .innerJoin(threads, and(eq(threads.tenantId, threadComments.tenantId), eq(threads.id, threadComments.threadId)))
      .where(and(eq(threadComments.tenantId, tenantId), eq(threadComments.id, resource.id)));
    if (!row) throw new DomainError(404, 'NOTIFICATION_SOURCE_NOT_FOUND', '通知来源不存在');
    return [resourceRefSchema.parse(row.resource).owner];
  }

  /** Those of `personIds` who silenced, on Feishu, what the comment's discussion is about. */
  async notificationFeishuMuted(tenantId: string, source: NotificationSource, personIds: readonly string[], tx: Transaction): Promise<string[]> {
    if (personIds.length === 0) return [];
    const subject = await this.notificationSubject(tenantId, source, tx);
    return subject ? this.resourceOwners.feishuMuted(tenantId, subject, personIds, tx) : [];
  }

  /** What the comment's discussion is about. */
  async notificationSubject(tenantId: string, source: NotificationSource, tx: Transaction): Promise<ResourceRef | null> {
    if (!isCollaborationResource(source.resource, 'comment')) return null;
    const [row] = await tx.select({ resource: threads.resource }).from(threadComments)
      .innerJoin(threads, and(eq(threads.tenantId, threadComments.tenantId), eq(threads.id, threadComments.threadId)))
      .where(and(eq(threadComments.tenantId, tenantId), eq(threadComments.id, source.resource.id)));
    return row ? resourceRefSchema.parse(row.resource) : null;
  }

  async prepareNotificationSource(actor: Actor, resource: ResourceRef, tx: Transaction): Promise<{ source: NotificationSource; objectPath: string }> {
    const current = await this.commentSource(actor, resource, tx);
    return {
      source: { resource, version: current.comment.rowVersion, data: {} },
      objectPath: await this.notificationObjectPath(actor, current.thread, current.comment.id, tx),
    };
  }

  async readNotificationSource(actor: Actor, source: NotificationSource, tx?: Transaction): Promise<{ objectPath: string }> {
    this.validateNotificationSource(source);
    const current = await this.commentSource(actor, source.resource, tx);
    return { objectPath: await this.notificationObjectPath(actor, current.thread, current.comment.id, tx) };
  }

  async authorizeNotificationRecipients(
    actor: Actor,
    source: NotificationSource,
    personIds: readonly string[],
    tx: Transaction,
  ): Promise<Array<{ id: string; name: string }>> {
    this.validateNotificationSource(source);
    const current = await this.commentSource(actor, source.resource, tx, source.version);
    return this.resourceOwners.recipients(actor, current.thread.resource, personIds, tx);
  }

  async authorizeNotificationDispatch(
    actor: Actor,
    source: NotificationSource,
    target: { targetType: 'person' | 'group'; targetPersonId: string | null; bindingId: string | null },
    tx: Transaction,
  ): Promise<{ objectPath: string; brief: { heading: string; title: string; facts: [] } | null }> {
    this.validateNotificationSource(source);
    const current = await this.commentSource(actor, source.resource, tx, source.version);
    if (target.targetType === 'person') {
      if (!target.targetPersonId || target.bindingId !== null) {
        throw new DomainError(403, 'NOTIFICATION_TARGET_INVALID', '通知接收对象不符合来源资源约束');
      }
      const recipients = await this.resourceOwners.recipients(actor, current.thread.resource, [target.targetPersonId], tx);
      if (recipients.length !== 1) throw new DomainError(403, 'NOTIFICATION_TARGET_INVALID', '通知接收对象已失去来源资源访问资格');
    }
    const label = await this.resourceOwners.read(actor, current.thread.resource, tx).then(view => view.label.trim(), () => '');
    return {
      objectPath: await this.notificationObjectPath(actor, current.thread, current.comment.id, tx),
      brief: label ? { heading: label, title: label, facts: [] } : null,
    };
  }

  private async notificationObjectPath(actor: Actor, thread: ThreadRow, commentId: string, tx?: Transaction): Promise<string> {
    const objectPath = await this.objectPath(actor, thread.resource, commentId, tx);
    if (!objectPath) throw new DomainError(403, 'NOTIFICATION_SOURCE_UNAVAILABLE', '通知来源当前没有可访问路径');
    return objectPath;
  }

  private validateNotificationSource(source: NotificationSource): asserts source is NotificationSource & { version: number } {
    if (!isCollaborationResource(source.resource, 'comment') || source.version === null
      || !Number.isInteger(source.version) || source.version < 1 || Object.keys(source.data).length !== 0) {
      throw new DomainError(403, 'NOTIFICATION_SOURCE_UNAVAILABLE', '通知来源不可用或不符合当前资源契约');
    }
  }

  private async audit(
    tx: Transaction,
    actor: Actor,
    threadId: string,
    action: string,
    entityType: string,
    entityId: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    await tx.insert(collaborationAuditEvents).values({
      tenantId: actor.tenantId,
      threadId,
      actorId: actor.personId,
      action,
      entityType,
      entityId,
      details,
    });
  }
}

const contentImageExtensions = ['.png', '.jpg', '.jpeg', '.gif', '.webp'];

const contentAttachmentAdoptionSchema = z.object({
  from: resourceRefSchema,
  to: resourceRefSchema,
  attachmentIds: z.array(z.uuid()).min(1).max(50),
}).strict();

function contentImageName(name: string): boolean {
  const lower = name.toLowerCase();
  return contentImageExtensions.some(extension => lower.endsWith(extension));
}

/** Comment attachments are readable while their comment stands; content images as soon as they are ready. */
function attachmentAvailable(
  attachment: { state: string; purpose: string; threadId: string; publishedCommentId: string | null },
  comment: { threadId: string; deletedAt: string | null } | null,
): boolean {
  if (attachment.state !== 'ready') return false;
  if (attachment.purpose === 'content') return true;
  return Boolean(attachment.publishedCommentId && comment && comment.threadId === attachment.threadId && !comment.deletedAt);
}

/** Ready content images belong to the resource's text and never expire as unpublished uploads. */
function keptContentImageExcluded() {
  return sql`not (${threadAttachments.purpose} = 'content' and ${threadAttachments.state} = 'ready')`;
}

function contentDigest(content: MarkdownContent): string {
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

function collectResourceIds(content: MarkdownContent, attachmentIds: Set<string>, documentReferenceIds: Set<string>, mentionIds?: Set<string>): void {
  for (const match of markdownResources(content.markdown)) {
    const resource = match.resource;
    if (isCollaborationResource(resource, 'attachment')) attachmentIds.add(resource.id);
    if (isCollaborationResource(resource, 'document')) documentReferenceIds.add(resource.id);
    if (resource.owner === 'identity' && resource.type === 'person' && resource.contractVersion === 1) mentionIds?.add(resource.id);
  }
}

function threadResourcePredicate(resource: ResourceRef) {
  return sql`(${threads.resource}->>'owner') = ${resource.owner}
    and (${threads.resource}->>'type') = ${resource.type}
    and (${threads.resource}->>'id') = ${resource.id}`;
}

function isCollaborationResource(resource: ResourceRef, type: 'attachment' | 'comment' | 'document'): boolean {
  return resource.owner === 'collaboration' && resource.type === type && resource.contractVersion === 1;
}


function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt, id }), 'utf8').toString('base64url');
}

function parseCursor(cursor: string): { createdAt: string; id: string } {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { createdAt?: unknown; id?: unknown };
    if (typeof value.createdAt !== 'string' || Number.isNaN(Date.parse(value.createdAt)) || typeof value.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(value.id)) {
      throw new Error('invalid cursor');
    }
    return { createdAt: value.createdAt, id: value.id };
  } catch {
    throw new DomainError(400, 'THREAD_CURSOR_INVALID', '讨论时间线游标无效');
  }
}


function documentResourceId(url: string): string {
  const parsed = new URL(url);
  const [, resourceId] = parsed.pathname.split('/').filter(Boolean);
  if (!resourceId) throw new DomainError(400, 'DOCUMENT_REFERENCE_UNSUPPORTED', '飞书文档链接缺少资源标识');
  return resourceId;
}

/** `：` and the first words of a comment, for a notification about it; empty when the comment has no text. */
function commentExcerpt(content: MarkdownContent): string {
  const text = markdownPlainText(content.markdown).replace(/\s+/g, ' ').trim();
  return text ? `：${text.length > 80 ? `${text.slice(0, 80)}…` : text}` : '';
}
