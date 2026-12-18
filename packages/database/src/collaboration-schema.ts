import { sql } from 'drizzle-orm';
import { bigint, boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { MarkdownContent, ResourceRef, ThreadAttachmentPurpose, ThreadAttachmentState } from '@yfp/contracts';
import { people, tenants } from './schema.js';

export const threads = pgTable('threads', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  resource: jsonb().$type<ResourceRef>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique('threads_tenant_id_id_unique').on(table.tenantId, table.id),
  uniqueIndex('threads_resource_unique').on(
    table.tenantId,
    sql`(${table.resource}->>'owner')`,
    sql`(${table.resource}->>'type')`,
    sql`(${table.resource}->>'id')`,
  ),
  foreignKey({ columns: [table.tenantId], foreignColumns: [tenants.id] }),
]);

export const threadComments = pgTable('thread_comments', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  threadId: uuid('thread_id').notNull(),
  parentId: uuid('parent_id'),
  /** The reply within the same topic this one answers; null when it answers the topic itself. */
  replyToId: uuid('reply_to_id'),
  authorId: uuid('author_id').notNull(),
  content: jsonb().$type<MarkdownContent>().notNull(),
  contentHash: text('content_hash').notNull(),
  publicationKey: uuid('publication_key').notNull(),
  rowVersion: integer('row_version').notNull().default(1),
  deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'string' }),
  deletedBy: uuid('deleted_by'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique('thread_comments_tenant_id_id_unique').on(table.tenantId, table.id),
  unique('thread_comments_publication_key_unique').on(table.tenantId, table.authorId, table.publicationKey),
  foreignKey({ columns: [table.tenantId, table.threadId], foreignColumns: [threads.tenantId, threads.id] }),
  foreignKey({ columns: [table.tenantId, table.authorId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [table.tenantId, table.deletedBy], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [table.tenantId, table.replyToId], foreignColumns: [table.tenantId, table.id] }),
  check('thread_comment_reply_to', sql`${table.replyToId} is null or ${table.parentId} is not null`),
  index('thread_comments_timeline_idx').on(table.tenantId, table.threadId, table.createdAt, table.id),
  index('thread_comments_parent_idx').on(table.tenantId, table.threadId, table.parentId, table.createdAt),
]);

export const threadCommentRevisions = pgTable('thread_comment_revisions', {
  id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  tenantId: uuid('tenant_id').notNull(),
  commentId: uuid('comment_id').notNull(),
  revision: integer().notNull(),
  content: jsonb().$type<MarkdownContent>().notNull(),
  editedBy: uuid('edited_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique('thread_comment_revisions_unique').on(table.tenantId, table.commentId, table.revision),
  foreignKey({ columns: [table.tenantId, table.commentId], foreignColumns: [threadComments.tenantId, threadComments.id] }),
  foreignKey({ columns: [table.tenantId, table.editedBy], foreignColumns: [people.tenantId, people.id] }),
]);

export const threadSubscriptions = pgTable('thread_subscriptions', {
  tenantId: uuid('tenant_id').notNull(),
  threadId: uuid('thread_id').notNull(),
  personId: uuid('person_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.threadId, table.personId] }),
  foreignKey({ columns: [table.tenantId, table.threadId], foreignColumns: [threads.tenantId, threads.id] }),
  foreignKey({ columns: [table.tenantId, table.personId], foreignColumns: [people.tenantId, people.id] }),
]);

export const threadAttachments = pgTable('thread_attachments', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  threadId: uuid('thread_id').notNull(),
  uploadedBy: uuid('uploaded_by').notNull(),
  publishedCommentId: uuid('published_comment_id'),
  /**
   * `comment`: published with a comment. `content`: an image shown in the resource's own Markdown (a work item's
   * description), readable once ready by whoever may read the resource; it never waits for a comment.
   */
  purpose: text().$type<ThreadAttachmentPurpose>().notNull().default('comment'),
  originalName: text('original_name').notNull(),
  declaredMimeType: text('declared_mime_type'),
  detectedMimeType: text('detected_mime_type'),
  byteSize: integer('byte_size').notNull(),
  sha256: text('sha256'),
  objectKey: text('object_key').notNull(),
  state: text().$type<ThreadAttachmentState>().notNull().default('pending'),
  failureReason: text('failure_reason'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  uploadedAt: timestamp('uploaded_at', { withTimezone: true, mode: 'string' }),
  scannedAt: timestamp('scanned_at', { withTimezone: true, mode: 'string' }),
}, table => [
  unique('thread_attachments_tenant_id_id_unique').on(table.tenantId, table.id),
  foreignKey({ columns: [table.tenantId, table.threadId], foreignColumns: [threads.tenantId, threads.id] }),
  foreignKey({ columns: [table.tenantId, table.uploadedBy], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [table.tenantId, table.publishedCommentId], foreignColumns: [threadComments.tenantId, threadComments.id] }),
  check('thread_attachments_state', sql`${table.state} in ('pending','scanning','ready','rejected','failed')`),
  check('thread_attachments_purpose', sql`${table.purpose} in ('comment','content')`),
  check('thread_attachments_size', sql`${table.byteSize} > 0`),
  index('thread_attachments_thread_idx').on(table.tenantId, table.threadId, table.state),
]);

export const threadDocumentReferences = pgTable('thread_document_references', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  threadId: uuid('thread_id').notNull(),
  addedBy: uuid('added_by').notNull(),
  kind: text().$type<'docx' | 'wiki' | 'sheet' | 'bitable' | 'unknown'>().notNull(),
  canonicalUrl: text('canonical_url').notNull(),
  resourceId: text('resource_id').notNull(),
  title: text(),
  sourceAuthorized: boolean('source_authorized').notNull().default(false),
  status: text().$type<'linked' | 'unverified' | 'restricted' | 'reconnect_required' | 'unavailable' | 'not_found'>().notNull().default('unverified'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique('thread_document_references_tenant_id_id_unique').on(table.tenantId, table.id),
  unique('thread_document_references_resource_unique').on(table.tenantId, table.threadId, table.kind, table.resourceId),
  foreignKey({ columns: [table.tenantId, table.threadId], foreignColumns: [threads.tenantId, threads.id] }),
  foreignKey({ columns: [table.tenantId, table.addedBy], foreignColumns: [people.tenantId, people.id] }),
  check('thread_document_references_status', sql`${table.status} in ('linked','unverified','restricted','reconnect_required','unavailable','not_found')`),
]);

export const collaborationAuditEvents = pgTable('collaboration_audit_events', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  threadId: uuid('thread_id').notNull(),
  actorId: uuid('actor_id').notNull(),
  action: text().notNull(),
  entityType: text('entity_type').notNull(),
  entityId: uuid('entity_id').notNull(),
  details: jsonb().$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  foreignKey({ columns: [table.tenantId, table.threadId], foreignColumns: [threads.tenantId, threads.id] }),
  foreignKey({ columns: [table.tenantId, table.actorId], foreignColumns: [people.tenantId, people.id] }),
  index('collaboration_audit_thread_idx').on(table.tenantId, table.threadId, table.createdAt),
]);
