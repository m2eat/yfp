import { DomainError } from '../src/errors.js';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  collaborationAuditEvents,
  createRuntime,
  closeRuntime,
  issueFeatureHistories,
  issueFeatureHistoryLinks,
  issues,
  memberships,
  notificationDeliveries,
  notifications,
  people,
  projects,
  roleGrants,
  teams,
  tenants,
  threadAttachments,
  threadCommentRevisions,
  threadComments,
  threadDocumentReferences,
  threadSubscriptions,
  threads,
  type Runtime,
} from '@yfp/database';
import type { Actor, ManagementEventScanScheduler, MarkdownContent } from '@yfp/contracts';
import { CollaborationService, type FeishuDocumentReferenceResolver } from '../src/collaboration.js';
import { createCollaborationResourceContribution } from '../src/collaboration-resources.js';
import { NotificationService } from '../src/notifications.js';
import { createCollaborationNotificationSourceOwner } from '../src/notification-source-owners.js';
import { ResourceOwnerRegistry } from '../src/resource-owners.js';
import { WorkResourceOwnerAdapter, createWorkResourceContribution, workIssueResource } from '../src/work-resources.js';
import { WorkService } from '../src/work.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';
import { enqueueJobForTest, runModuleJobForTest } from './module-job-fixtures.js';

let runtime: Runtime;
let work: WorkService;
let collaboration: CollaborationService;
let resourceOwners: ResourceOwnerRegistry;
const fixtureTenants: string[] = [];

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  work = new WorkService(runtime);
  resourceOwners = createResourceOwners();
  collaboration = new CollaborationService(runtime, resourceOwners);
  const notifications = new NotificationService(runtime);
  notifications.registerSourceOwner(createCollaborationNotificationSourceOwner(collaboration));
  notifications.sealSourceOwners();
  collaboration.setNotificationEventWriter(notifications);
}, 30_000);

afterEach(async () => {
  for (const tenantId of fixtureTenants.splice(0)) {
    await runtime.db.transaction(async tx => {
      await clearTestModuleState(tx, tenantId);
      await tx.delete(notificationDeliveries).where(eq(notificationDeliveries.tenantId, tenantId));
      await tx.delete(notifications).where(eq(notifications.tenantId, tenantId));
      await tx.delete(collaborationAuditEvents).where(eq(collaborationAuditEvents.tenantId, tenantId));
      await tx.delete(threadDocumentReferences).where(eq(threadDocumentReferences.tenantId, tenantId));
      await tx.delete(threadAttachments).where(eq(threadAttachments.tenantId, tenantId));
      await tx.delete(threadSubscriptions).where(eq(threadSubscriptions.tenantId, tenantId));
      await tx.delete(threadCommentRevisions).where(eq(threadCommentRevisions.tenantId, tenantId));
      await tx.delete(threadComments).where(eq(threadComments.tenantId, tenantId));
      await tx.delete(threads).where(eq(threads.tenantId, tenantId));
      await tx.delete(issueFeatureHistoryLinks).where(eq(issueFeatureHistoryLinks.tenantId, tenantId));
      await tx.delete(issueFeatureHistories).where(eq(issueFeatureHistories.tenantId, tenantId));
      await tx.delete(issues).where(eq(issues.tenantId, tenantId));
      await tx.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
      await tx.delete(memberships).where(eq(memberships.tenantId, tenantId));
      await tx.delete(people).where(eq(people.tenantId, tenantId));
      await tx.delete(projects).where(eq(projects.tenantId, tenantId));
      await tx.delete(teams).where(eq(teams.tenantId, tenantId));
      await tx.delete(tenants).where(eq(tenants.id, tenantId));
    });
  }
});

afterAll(async () => {
  if (runtime) await closeRuntime(runtime);
});

type Fixture = {
  tenantId: string;
  projectId: string;
  issueId: string;
  manager: Actor;
  member: Actor;
  outsider: Actor;
};

async function fixture(): Promise<Fixture> {
  const tenantId = randomUUID();
  const teamId = randomUUID();
  const projectId = randomUUID();
  const privateProjectId = randomUUID();
  const issueId = randomUUID();
  const manager: Actor = { tenantId, personId: randomUUID() };
  const member: Actor = { tenantId, personId: randomUUID() };
  const outsider: Actor = { tenantId, personId: randomUUID() };
  fixtureTenants.push(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '协作测试租户', feishuTenantKey: `thread_${tenantId}` });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '协作团队' });
  await runtime.db.insert(projects).values([
    { id: projectId, tenantId, teamId, name: '协作项目' },
    { id: privateProjectId, tenantId, teamId, name: '隔离项目' },
  ]);
  await runtime.db.insert(people).values([
    { id: manager.personId, tenantId, name: '项目经理' },
    { id: member.personId, tenantId, name: '研发成员' },
    { id: outsider.personId, tenantId, name: '隔离成员' },
  ]);
  await runtime.db.insert(memberships).values([
    { tenantId, projectId, personId: manager.personId },
    { tenantId, projectId, personId: member.personId },
    { tenantId, projectId: privateProjectId, personId: outsider.personId },
  ]);
  await runtime.db.insert(roleGrants).values([
    organizationAdminGrant(tenantId, manager.personId),
    projectGrant(tenantId, manager.personId, projectId, 'manager'),
    projectGrant(tenantId, member.personId, projectId, 'member'),
    projectGrant(tenantId, outsider.personId, privateProjectId, 'manager'),
  ]);
  await runtime.db.insert(issues).values({
    id: issueId,
    tenantId,
    projectId,
    teamId,
    title: '讨论对象',
    body: '',
    acceptance: '',
    priority: 'medium',
    status: 'backlog',
  });
  return { tenantId, projectId, issueId, manager, member, outsider };
}

function createResourceOwners(scheduler?: ManagementEventScanScheduler): ResourceOwnerRegistry {
  const owners = new ResourceOwnerRegistry();
  owners.register(createWorkResourceContribution(new WorkResourceOwnerAdapter(runtime, work, scheduler)));
  owners.seal();
  return owners;
}

function cleanAttachmentAdapters() {
  const objects = new Map<string, Buffer>();
  return {
    storage: {
      async put(key: string, body: Readable, _contentType: string, contentLength: number) {
        const chunks: Buffer[] = [];
        for await (const chunk of body) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const value = Buffer.concat(chunks);
        if (value.length !== contentLength) throw new Error('test object size mismatch');
        objects.set(key, value);
      },
      async get(key: string) {
        const value = objects.get(key);
        if (!value) throw new Error('test object missing');
        return { body: Readable.from([value]), contentType: 'application/octet-stream' };
      },
      async remove(key: string) {
        objects.delete(key);
      },
    },
    scannerFactory: {
      async open() {
        let scannedBytes = 0;
        let aborted = false;
        return {
          async write(chunk: Buffer) {
            if (aborted) throw new Error('scanner was aborted');
            scannedBytes += chunk.length;
          },
          async finish() {
            if (aborted || scannedBytes === 0) throw new Error('scanner did not receive upload bytes');
          },
          abort() {
            aborted = true;
          },
        };
      },
    },
  };
}

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

function content(text: string): MarkdownContent {
  return { version: 2, markdown: text };
}

describe('协作讨论权限、修订和上传绑定', () => {
  it('同一发布键只持久化一条评论，且不会在重试时产生第二个时间线事件', async () => {
    const f = await fixture();
    const idempotencyKey = randomUUID();
    const input = { content: content('已确认由服务端保证重复发布幂等。'), parentId: null, idempotencyKey };
    const first = await collaboration.publishComment(f.manager, workIssueResource(f.issueId), input);
    const replay = await collaboration.publishComment(f.manager, workIssueResource(f.issueId), input);
    expect(replay.id).toBe(first.id);
    const timeline = await collaboration.getThread(f.manager, workIssueResource(f.issueId), {});
    expect(timeline.comments).toHaveLength(1);
    expect(timeline.comments[0]?.content).toEqual(content('已确认由服务端保证重复发布幂等。'));
  });

  it('提及与订阅重叠时只通知一次，并以评论作为唯一通知来源', async () => {
    const f = await fixture();
    await collaboration.setSubscription(f.member, workIssueResource(f.issueId), { subscribed: true });
    const input = {
      content: {
        version: 2 as const,
        markdown: `请核对验收范围。[研发成员](mention:${f.member.personId})`,
      },
      parentId: null,
      idempotencyKey: randomUUID(),
    };
    const published = await collaboration.publishComment(f.manager, workIssueResource(f.issueId), input);
    const replay = await collaboration.publishComment(f.manager, workIssueResource(f.issueId), input);
    expect(replay.id).toBe(published.id);
    const inbox = await runtime.db.select().from(notifications).where(eq(notifications.tenantId, f.tenantId));
    expect(inbox).toMatchObject([{
      personId: f.member.personId,
      source: {
        resource: { owner: 'collaboration', type: 'comment', contractVersion: 1, id: published.id },
        version: published.revision,
        data: {},
      },
    }]);
    const deliveries = await runtime.db.select().from(notificationDeliveries).where(eq(notificationDeliveries.tenantId, f.tenantId));
    expect(deliveries).toMatchObject([{
      source: {
        resource: { owner: 'collaboration', type: 'comment', contractVersion: 1, id: published.id },
        version: published.revision,
        data: {},
      },
      targetPersonId: f.member.personId,
    }]);
  });

  it('只接受同一讨论内已完成安全检查的上传附件', async () => {
    const f = await fixture();
    const upload = await collaboration.startAttachment(f.manager, workIssueResource(f.issueId), {
      name: 'evidence.log',
      size: 12,
      mimeType: 'text/plain',
    });
    await expect(collaboration.publishComment(f.manager, workIssueResource(f.issueId), {
      idempotencyKey: randomUUID(),
      parentId: null,
      content: { version: 2, markdown: `[附件](attachment:${upload.attachment.id})` },
    })).rejects.toMatchObject({ code: 'ATTACHMENT_NOT_READY' });
  });

  it('安全扫描就绪的上传只能绑定到其所属讨论，并可在发布后经鉴权读取和转发', async () => {
    const f = await fixture();
    const adapters = cleanAttachmentAdapters();
    const service = new CollaborationService(runtime, resourceOwners, adapters);
    const bytes = Buffer.from('deployment evidence\n', 'utf8');
    const upload = await service.startAttachment(f.manager, workIssueResource(f.issueId), {
      name: 'evidence.log',
      size: bytes.length,
      mimeType: 'text/plain',
    });
    const ready = await service.uploadAttachment(f.manager, upload.attachment.id, Readable.from([bytes]));
    expect(ready.attachment.state).toBe('ready');
    const published = await service.publishComment(f.manager, workIssueResource(f.issueId), {
      idempotencyKey: randomUUID(),
      parentId: null,
      content: { version: 2, markdown: `[附件](attachment:${upload.attachment.id})` },
    });
    const timeline = await service.getThread(f.manager, workIssueResource(f.issueId), {});
    expect(timeline.comments[0]?.id).toBe(published.id);
    expect(timeline.attachments).toMatchObject([{ id: upload.attachment.id, state: 'ready' }]);
    const download = await service.attachmentDownload(f.manager, upload.attachment.id, false);
    const downloaded = await readAll(download.body);
    expect(downloaded.equals(bytes)).toBe(true);
    const forwarded = await service.forwardableAttachment(f.manager, workIssueResource(f.issueId), upload.attachment.id);
    expect(forwarded.resource).toEqual(workIssueResource(f.issueId));
    expect((await readAll(forwarded.body)).equals(bytes)).toBe(true);
  });

  it('expires only the job tenant cutoff and preserves published attachment storage', async () => {
    const f = await fixture();
    const adapters = cleanAttachmentAdapters();
    const service = new CollaborationService(runtime, resourceOwners, adapters);
    const stale = await service.startAttachment(f.manager, workIssueResource(f.issueId), {
      name: 'expired.log',
      size: 8,
      mimeType: 'text/plain',
    });
    const bytes = Buffer.from('retained attachment\n');
    const published = await service.startAttachment(f.manager, workIssueResource(f.issueId), {
      name: 'retained.log',
      size: bytes.length,
      mimeType: 'text/plain',
    });
    await service.uploadAttachment(f.manager, published.attachment.id, Readable.from([bytes]));
    await service.publishComment(f.manager, workIssueResource(f.issueId), {
      content: content(`[附件](attachment:${published.attachment.id})`),
      parentId: null,
      idempotencyKey: randomUUID(),
    });
    const before = new Date().toISOString();
    await runtime.db.update(threadAttachments).set({
      createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
    }).where(and(
      eq(threadAttachments.tenantId, f.tenantId),
      eq(threadAttachments.id, stale.attachment.id),
    ));
    await enqueueJobForTest(runtime, { tenantId: f.tenantId, system: 'collaboration-attachment-expiry' }, {
      key: 'collaboration-attachment-cleanup',
      authority: { tenantId: f.tenantId, system: 'collaboration-attachment-expiry' },
      source: { owner: 'collaboration', key: `attachment-cleanup:${before}` },
      payload: { before },
      dedupeKey: `collaboration-attachment-cleanup:${f.tenantId}:${before}`,
      purpose: 'cleanup',
    });
    await runModuleJobForTest(
      runtime,
      'collaboration-attachment-cleanup',
      { before },
      async () => { await service.expireUnpublishedAttachments(); },
    );

    await expect(runtime.db.select({ id: threadAttachments.id }).from(threadAttachments).where(
      eq(threadAttachments.tenantId, f.tenantId),
    )).resolves.toEqual([{ id: published.attachment.id }]);
    const download = await service.attachmentDownload(f.manager, published.attachment.id, false);
    expect((await readAll(download.body)).equals(bytes)).toBe(true);
  });

  it('正文图片无需评论即可由资源读者查看，不计入评论草稿也不会过期', async () => {
    const f = await fixture();
    const service = new CollaborationService(runtime, resourceOwners, cleanAttachmentAdapters());
    const resource = workIssueResource(f.issueId);
    await expect(service.startAttachment(f.manager, resource, { name: 'notes.log', size: 8, mimeType: 'text/plain', purpose: 'content' }))
      .rejects.toMatchObject({ code: 'ATTACHMENT_TYPE_REJECTED' });
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
    const image = await service.startAttachment(f.manager, resource, { name: 'screen.png', size: png.length, mimeType: 'image/png', purpose: 'content' });
    const ready = await service.uploadAttachment(f.manager, image.attachment.id, Readable.from([png]));
    expect(ready.attachment).toMatchObject({ state: 'ready', previewable: 'image' });

    const preview = await service.attachmentDownload(f.member, image.attachment.id, true);
    expect((await readAll(preview.body)).equals(png)).toBe(true);
    await expect(service.readAttachmentResource(f.member, { owner: 'collaboration', type: 'attachment', contractVersion: 1, id: image.attachment.id }))
      .resolves.toMatchObject({ label: 'screen.png', previewable: 'image' });
    await expect(service.discardAttachment(f.manager, image.attachment.id)).rejects.toMatchObject({ code: 'ATTACHMENT_PUBLISHED' });

    // Quoting the image in a comment neither binds it to the comment nor counts it as a comment upload.
    const comment = await service.publishComment(f.manager, resource, {
      idempotencyKey: randomUUID(), parentId: null, content: content(`见图 [截图](attachment:${image.attachment.id})`),
    });
    const [row] = await runtime.db.select().from(threadAttachments).where(eq(threadAttachments.id, image.attachment.id));
    expect(row).toMatchObject({ purpose: 'content', publishedCommentId: null });
    await service.deleteComment(f.manager, comment.id, { expectedRevision: comment.revision });
    await expect(service.attachmentDownload(f.member, image.attachment.id, true)).resolves.toMatchObject({ contentType: 'image/png' });

    const before = new Date().toISOString();
    await runtime.db.update(threadAttachments).set({ createdAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString() })
      .where(eq(threadAttachments.id, image.attachment.id));
    await enqueueJobForTest(runtime, { tenantId: f.tenantId, system: 'collaboration-attachment-expiry' }, {
      key: 'collaboration-attachment-cleanup',
      authority: { tenantId: f.tenantId, system: 'collaboration-attachment-expiry' },
      source: { owner: 'collaboration', key: `attachment-cleanup:${before}` },
      payload: { before },
      dedupeKey: `collaboration-attachment-cleanup:${f.tenantId}:${before}`,
      purpose: 'cleanup',
    });
    await runModuleJobForTest(runtime, 'collaboration-attachment-cleanup', { before }, async () => { await service.expireUnpublishedAttachments(); });
    await expect(service.attachmentDownload(f.member, image.attachment.id, true)).resolves.toMatchObject({ contentType: 'image/png' });
  });

  it('新建工作项时贴的图先放在项目下，创建后移到工作项上，只移本人的正文图片', async () => {
    const f = await fixture();
    const service = new CollaborationService(runtime, resourceOwners, cleanAttachmentAdapters());
    const project = { owner: 'work', type: 'project', contractVersion: 1, id: f.projectId };
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
    const image = await service.startAttachment(f.manager, project, { name: 'draft.png', size: png.length, mimeType: 'image/png', purpose: 'content' });
    await service.uploadAttachment(f.manager, image.attachment.id, Readable.from([png]));
    // Another person's image in the same project stays where it is.
    const other = await service.startAttachment(f.member, project, { name: 'other.png', size: png.length, mimeType: 'image/png', purpose: 'content' });
    await service.uploadAttachment(f.member, other.attachment.id, Readable.from([png]));

    const result = await service.adoptContentAttachments(f.manager, { from: project, to: workIssueResource(f.issueId), attachmentIds: [image.attachment.id, other.attachment.id] });
    expect(result.moved).toEqual([image.attachment.id]);
    await expect(service.readAttachmentResource(f.member, { owner: 'collaboration', type: 'attachment', contractVersion: 1, id: image.attachment.id }))
      .resolves.toMatchObject({ label: 'draft.png', previewable: 'image' });
    const [moved] = await runtime.db.select().from(threadAttachments).where(eq(threadAttachments.id, image.attachment.id));
    const timeline = await service.getThread(f.manager, workIssueResource(f.issueId), {});
    expect(moved?.threadId).toBe(timeline.thread.id);
  });

  it('preserves a committed ready attachment when the later management enqueue fails', async () => {
    const f = await fixture(), adapters = cleanAttachmentAdapters();
    const service = new CollaborationService(runtime, createResourceOwners({
      async requestEventScan() { throw new Error('Management queue unavailable'); },
    }), adapters);
    const bytes = Buffer.from('committed upload evidence\n');
    const upload = await service.startAttachment(f.manager, workIssueResource(f.issueId), {
      name: 'committed.log', size: bytes.length, mimeType: 'text/plain',
    });
    await expect(service.uploadAttachment(f.manager, upload.attachment.id, Readable.from([bytes]))).rejects.toThrow('Management queue unavailable');
    await expect(service.publishComment(f.manager, workIssueResource(f.issueId), {
      idempotencyKey: randomUUID(), parentId: null,
      content: { version: 2, markdown: `[附件](attachment:${upload.attachment.id})` },
    })).rejects.toThrow('Management queue unavailable');
    const timeline = await service.getThread(f.manager, workIssueResource(f.issueId), {});
    expect(timeline.attachments).toMatchObject([{ id: upload.attachment.id, state: 'ready' }]);
    const download = await service.attachmentDownload(f.manager, upload.attachment.id, false);
    expect((await readAll(download.body)).equals(bytes)).toBe(true);
  });

  it('保留评论修订且成员资格撤销后不能经时间线或修订入口读取', async () => {
    const f = await fixture();
    const published = await collaboration.publishComment(f.member, workIssueResource(f.issueId), {
      content: content('原始讨论结论'),
      parentId: null,
      idempotencyKey: randomUUID(),
    });
    const updated = await collaboration.updateComment(f.member, published.id, {
      content: content('修订后的讨论结论'),
      expectedRevision: published.revision,
    });
    expect(updated.revision).toBe(2);
    expect(await collaboration.listRevisions(f.member, published.id)).toMatchObject([{ revision: 1, content: content('原始讨论结论') }]);
    await runtime.db.delete(roleGrants).where(and(
      eq(roleGrants.tenantId, f.tenantId),
      eq(roleGrants.resourceType, 'work.project'),
      eq(roleGrants.resourceId, f.projectId),
      eq(roleGrants.personId, f.member.personId),
    ));
    await expect(collaboration.getThread(f.member, workIssueResource(f.issueId), {})).rejects.toMatchObject({ status: 403 });
    await expect(collaboration.listRevisions(f.member, published.id)).rejects.toMatchObject({ status: 403 });
  });

  it('fails closed when no owner reader declares the requested thread resource', async () => {
    const f = await fixture();
    await expect(collaboration.getThread(f.manager, {
      owner: 'reports',
      type: 'report',
      contractVersion: 1,
      id: randomUUID(),
    }, {})).rejects.toMatchObject({ status: 403, code: 'RESOURCE_OWNER_UNAVAILABLE' });
  });

  it('does not bind a private attachment to a different resource thread', async () => {
    const f = await fixture();
    const adapters = cleanAttachmentAdapters();
    const service = new CollaborationService(runtime, resourceOwners, adapters);
    const [issue] = await runtime.db.select({ teamId: issues.teamId }).from(issues).where(and(
      eq(issues.tenantId, f.tenantId),
      eq(issues.id, f.issueId),
    ));
    const otherIssueId = randomUUID();
    await runtime.db.insert(issues).values({
      id: otherIssueId,
      tenantId: f.tenantId,
      projectId: f.projectId,
      teamId: issue!.teamId,
      title: '另一项工作',
      body: '',
      acceptance: '',
      priority: 'medium',
      status: 'backlog',
    });
    const bytes = Buffer.from('thread-private-evidence', 'utf8');
    const upload = await service.startAttachment(f.manager, workIssueResource(f.issueId), {
      name: 'evidence.log',
      size: bytes.length,
      mimeType: 'text/plain',
    });
    await service.uploadAttachment(f.manager, upload.attachment.id, Readable.from([bytes]));
    await expect(service.publishComment(f.manager, workIssueResource(otherIssueId), {
      content: content(`[附件](attachment:${upload.attachment.id})`),
      parentId: null,
      idempotencyKey: randomUUID(),
    })).rejects.toMatchObject({ code: 'ATTACHMENT_SCOPE_INVALID' });
  });

  it('requalifies a published private file before download after access revocation', async () => {
    const f = await fixture();
    const adapters = cleanAttachmentAdapters();
    const service = new CollaborationService(runtime, resourceOwners, adapters);
    const bytes = Buffer.from('access-controlled evidence', 'utf8');
    const upload = await service.startAttachment(f.manager, workIssueResource(f.issueId), {
      name: 'evidence.log',
      size: bytes.length,
      mimeType: 'text/plain',
    });
    await service.uploadAttachment(f.manager, upload.attachment.id, Readable.from([bytes]));
    await service.publishComment(f.manager, workIssueResource(f.issueId), {
      content: content(`[附件](attachment:${upload.attachment.id})`),
      parentId: null,
      idempotencyKey: randomUUID(),
    });
    await runtime.db.delete(roleGrants).where(and(
      eq(roleGrants.tenantId, f.tenantId),
      eq(roleGrants.resourceType, 'work.project'),
      eq(roleGrants.resourceId, f.projectId),
      eq(roleGrants.personId, f.member.personId),
    ));
    await expect(service.attachmentDownload(f.member, upload.attachment.id, false))
      .rejects.toMatchObject({ status: 403 });
    await expect(service.forwardableAttachment(f.member, workIssueResource(f.issueId), upload.attachment.id))
      .rejects.toMatchObject({ status: 403 });
  });

  it('拒绝其他项目成员直接读取或向非本项目 Issue 发布讨论', async () => {
    const f = await fixture();
    await expect(collaboration.getThread(f.outsider, workIssueResource(f.issueId), {})).rejects.toMatchObject({ status: 403 });
    await expect(collaboration.publishComment(f.outsider, workIssueResource(f.issueId), {
      content: content('越权写入必须被拒绝'),
      parentId: null,
      idempotencyKey: randomUUID(),
    })).rejects.toMatchObject({ status: 403 });
    await expect(collaboration.getThread({ tenantId: randomUUID(), personId: f.manager.personId }, workIssueResource(f.issueId), {})).rejects.toBeInstanceOf(DomainError);
  });

  it('按主题分页回复并为通知深链接返回实际回复，且不向无权限成员暴露回复', async () => {
    const f = await fixture();
    const topic = await collaboration.publishComment(f.manager, workIssueResource(f.issueId), {
      content: content('需要确认的讨论主题'),
      parentId: null,
      idempotencyKey: randomUUID(),
    });
    const replies = await Promise.all(['第一条回复', '第二条回复', '第三条回复'].map(text => collaboration.publishComment(f.member, workIssueResource(f.issueId), {
      content: content(text),
      parentId: topic.id,
      idempotencyKey: randomUUID(),
    })));

    const timeline = await collaboration.getThread(f.manager, workIssueResource(f.issueId), { limit: 1 });
    const listedTopic = timeline.comments.find(comment => comment.id === topic.id);
    expect(listedTopic).toMatchObject({ replyCount: 3 });
    expect(listedTopic?.replyPreview).toHaveLength(2);

    const firstPage = await collaboration.getThreadReplies(f.manager, workIssueResource(f.issueId), topic.id, {
      limit: 1,
      commentId: replies[2]!.id,
    });
    expect(firstPage).toMatchObject({
      rootId: topic.id,
      totalCount: 3,
      focusedComment: expect.objectContaining({ id: replies[2]!.id, parentId: topic.id }),
    });
    expect(firstPage.replies).toHaveLength(1);
    expect(firstPage.nextCursor).toEqual(expect.any(String));

    const secondPage = await collaboration.getThreadReplies(f.manager, workIssueResource(f.issueId), topic.id, {
      cursor: firstPage.nextCursor!,
      limit: 1,
    });
    expect(secondPage.replies).toHaveLength(1);
    expect(secondPage.replies[0]?.id).not.toBe(firstPage.replies[0]?.id);
    const thirdPage = await collaboration.getThreadReplies(f.manager, workIssueResource(f.issueId), topic.id, {
      cursor: secondPage.nextCursor!,
      limit: 1,
    });
    expect(thirdPage.replies).toHaveLength(1);
    expect(new Set([
      firstPage.replies[0]?.id,
      secondPage.replies[0]?.id,
      thirdPage.replies[0]?.id,
    ]).size).toBe(3);
    expect(thirdPage.nextCursor).toBeNull();
    await expect(collaboration.getThreadReplies(f.outsider, workIssueResource(f.issueId), topic.id, {}))
      .rejects.toMatchObject({ status: 403 });
  });

  it('关联的功能历史不授予父项目工作项讨论权限', async () => {
    const f = await fixture();
    const parentProjectId = randomUUID();
    const featureId = randomUUID();
    const featureHistoryId = randomUUID();
    const [project] = await runtime.db.select({ teamId: projects.teamId }).from(projects).where(and(
      eq(projects.tenantId, f.tenantId),
      eq(projects.id, f.projectId),
    ));
    await runtime.db.insert(projects).values({
      id: parentProjectId,
      tenantId: f.tenantId,
      teamId: project!.teamId,
      name: '父级功能项目',
    });
    await runtime.db.update(projects).set({ parentId: parentProjectId }).where(and(
      eq(projects.tenantId, f.tenantId),
      eq(projects.id, f.projectId),
    ));
    await runtime.db.insert(memberships).values({
      tenantId: f.tenantId,
      projectId: parentProjectId,
      personId: f.manager.personId,
    });
    await runtime.db.insert(roleGrants).values(projectGrant(
      f.tenantId, f.manager.personId, parentProjectId, 'manager',
    ));
    await runtime.db.insert(issues).values({
      id: featureId,
      tenantId: f.tenantId,
      projectId: parentProjectId,
      teamId: project!.teamId,
      title: '父项目功能',
      body: '',
      acceptance: '',
      ownerId: f.manager.personId,
      priority: 'medium',
      kind: 'feature',
      status: 'backlog',
    });
    await runtime.db.insert(issueFeatureHistories).values({
      id: featureHistoryId,
      tenantId: f.tenantId,
      issueId: featureId,
      version: 1,
      title: '父项目功能',
      body: '仅通过子项目工作项保留该历史',
      acceptance: '',
      createdBy: f.manager.personId,
      approvedBy: f.manager.personId,
      approvedAt: new Date().toISOString(),
      wasCurrent: true,
    });
    await runtime.db.insert(issueFeatureHistoryLinks).values({
      tenantId: f.tenantId,
      issueId: f.issueId,
      featureIssueId: featureId,
      featureHistoryId,
    });
    await expect(work.getIssue(f.member, featureId)).rejects.toMatchObject({ status: 403 });
    await collaboration.publishComment(f.manager, workIssueResource(featureId), {
      content: content('父项目讨论不可随关联的历史功能共享'),
      parentId: null,
      idempotencyKey: randomUUID(),
    });
    await expect(collaboration.getThread(f.member, workIssueResource(featureId), {}))
      .rejects.toMatchObject({ status: 403, code: 'PROJECT_ACCESS_DENIED' });
  });

  it('authorizes document-reference creation before resolution and never returns a stored title to another viewer', async () => {
    const f = await fixture();
    const resolverCalls: string[] = [];
    const resolver: FeishuDocumentReferenceResolver = {
      async resolveFeishuDocumentReference(actor, url) {
        resolverCalls.push(actor.personId);
        return actor.personId === f.manager.personId
          ? { kind: 'docx', url, title: '经理可见标题', sourceAuthorized: true, status: 'linked' }
          : { kind: 'docx', url, title: null, sourceAuthorized: false, status: 'restricted' };
      },
    };
    const service = new CollaborationService(runtime, resourceOwners, { documentResolver: resolver });
    const input = { url: 'https://feishu.cn/docx/doxcn1234567890123456789012' };

    await expect(service.createDocumentReference(f.outsider, workIssueResource(f.issueId), input))
      .rejects.toMatchObject({ status: 403, code: 'PROJECT_ACCESS_DENIED' });
    expect(resolverCalls).toEqual([]);

    const created = await service.createDocumentReference(f.manager, workIssueResource(f.issueId), input);
    expect(created).toMatchObject({ title: '经理可见标题', sourceAuthorized: true, status: 'linked' });
    const previewOwners = new ResourceOwnerRegistry();
    previewOwners.register(createCollaborationResourceContribution(service));
    previewOwners.seal();
    const documentResource = { owner: 'collaboration', type: 'document', contractVersion: 1, id: created.id };
    await expect(previewOwners.read(f.manager, documentResource))
      .resolves.toMatchObject({ resource: documentResource, label: '经理可见标题', href: input.url });
    await expect(previewOwners.read(f.member, documentResource))
      .resolves.toMatchObject({ resource: documentResource, href: null });
    const duplicate = await service.createDocumentReference(f.member, workIssueResource(f.issueId), input);
    expect(duplicate).toMatchObject({ id: created.id, title: null, sourceAuthorized: false, status: 'restricted' });
    const preview = await service.documentReferencePreview(f.member, workIssueResource(f.issueId), input);
    expect(preview).toMatchObject({ title: null, sourceAuthorized: false, status: 'restricted' });

    await service.publishComment(f.manager, workIssueResource(f.issueId), {
      content: content(`[规格文档](document:${created.id})`),
      parentId: null,
      idempotencyKey: randomUUID(),
    });
    await expect(service.getThread(f.manager, workIssueResource(f.issueId), {}))
      .resolves.toMatchObject({ documentReferences: [{ id: created.id, title: '经理可见标题', sourceAuthorized: true, status: 'linked' }] });
    await expect(service.getThread(f.member, workIssueResource(f.issueId), {}))
      .resolves.toMatchObject({ documentReferences: [{ id: created.id, title: null, sourceAuthorized: false, status: 'restricted' }] });

    await expect(service.documentReferencePreview(f.outsider, workIssueResource(f.issueId), input))
      .rejects.toMatchObject({ status: 403, code: 'PROJECT_ACCESS_DENIED' });
    await runtime.db.delete(roleGrants).where(and(
      eq(roleGrants.tenantId, f.tenantId),
      eq(roleGrants.resourceType, 'work.project'),
      eq(roleGrants.resourceId, f.projectId),
      eq(roleGrants.personId, f.member.personId),
    ));
    await expect(service.documentReferencePreview(f.member, workIssueResource(f.issueId), input))
      .rejects.toMatchObject({ status: 403 });
    await expect(previewOwners.read(f.member, documentResource)).rejects.toMatchObject({ status: 403 });
  });

  it('treats Markdown resources inside code as literal text and normalizes only real mentions', async () => {
    const f = await fixture();
    const ignoredId = randomUUID();
    const markdown = [
      `[过期标签](mention:${f.member.personId})`,
      '',
      `\`[内联代码](mention:${ignoredId}) [附件](attachment:${ignoredId})\``,
      '',
      '```md',
      `[代码块](mention:${ignoredId})`,
      '```',
    ].join('\n');

    const published = await collaboration.publishComment(f.manager, workIssueResource(f.issueId), {
      content: { version: 2, markdown },
      parentId: null,
      idempotencyKey: randomUUID(),
    });

    expect(published.content).toEqual({
      version: 2,
      markdown: [
        `[@研发成员](resource:identity:person:1:${f.member.personId})`,
        '',
        `\`[内联代码](mention:${ignoredId}) [附件](attachment:${ignoredId})\``,
        '',
        '```md',
        `[代码块](mention:${ignoredId})`,
        '```',
      ].join('\n'),
    });
  });

  it('migrates historical rich JSON comments and revisions without losing deleted rows, resources, marks, code, or hashes', async () => {
    const f = await fixture();
    const thread = (await collaboration.getThread(f.manager, workIssueResource(f.issueId), {})).thread;
    const commentId = randomUUID();
    const attachmentId = randomUUID();
    const documentId = randomUUID();
    const legacyContent = {
      version: 1,
      blocks: [
        {
          type: 'paragraph',
          children: [
            { type: 'text', text: '重点* ', marks: { bold: true } },
            { type: 'text', text: '保留', marks: { underline: true } },
            { type: 'text', text: '链接', marks: { link: 'https://example.com/spec?a=1' } },
            { type: 'mention', personId: f.member.personId, label: '过期名称' },
            { type: 'attachment', attachmentId },
            { type: 'documentReference', documentReferenceId: documentId },
            { type: 'objectReference', objectType: 'issue', objectId: f.issueId, label: '关联工作项' },
            { type: 'text', text: ' 斜体 ', marks: { italic: true } },
            { type: 'text', text: '第一行\n第二行' },
          ],
        },
        { type: 'bulletList', items: [[{ type: 'text', text: '项目一\n续行' }], [{ type: 'text', text: ' 第二项 ', marks: { strike: true } }]] },
        { type: 'orderedList', items: [[{ type: 'text', text: '有序项\n后续', marks: { italic: true } }]] },
        { type: 'quote', children: [{ type: 'text', text: '引用一\n引用二' }] },
        { type: 'codeBlock', code: 'const tick = `value`;', language: 'typescript' },
      ],
    };
    const expected: MarkdownContent = {
      version: 2,
      markdown: [
        `**重点\\*** 保留[链接](<https://example.com/spec?a=1>)[@过期名称](mention:${f.member.personId})[附件](attachment:${attachmentId})[文档](document:${documentId})[关联工作项](issue:${f.issueId}) *斜体* 第一行\\\n第二行`,
        '- 项目一\\\n  续行\n-  ~~第二项~~ ',
        '1. *有序项\\\n   后续*',
        '> 引用一\\\n> 引用二',
        '```typescript\nconst tick = `value`;\n```',
      ].join('\n\n'),
    };
    const deletedAt = new Date().toISOString();

    await runtime.pool.query(
      `INSERT INTO thread_comments (id, tenant_id, thread_id, author_id, content, content_hash, publication_key, row_version, deleted_at, deleted_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10)`,
      [commentId, f.tenantId, thread.id, f.manager.personId, JSON.stringify(legacyContent), 'legacy-content-hash', randomUUID(), 1, deletedAt, f.manager.personId],
    );
    await runtime.pool.query(
      `INSERT INTO thread_comment_revisions (tenant_id, comment_id, revision, content, edited_by)
       VALUES ($1, $2, $3, $4::jsonb, $5)`,
      [f.tenantId, commentId, 1, JSON.stringify(legacyContent), f.manager.personId],
    );

    await runtime.pool.query(await readFile(new URL('../../database/migrations/0010_markdown_collaboration.sql', import.meta.url), 'utf8'));

    const [comment] = await runtime.db.select({
      content: threadComments.content,
      contentHash: threadComments.contentHash,
      deletedAt: threadComments.deletedAt,
    }).from(threadComments).where(and(eq(threadComments.tenantId, f.tenantId), eq(threadComments.id, commentId)));
    const [revision] = await runtime.db.select({ content: threadCommentRevisions.content })
      .from(threadCommentRevisions)
      .where(and(eq(threadCommentRevisions.tenantId, f.tenantId), eq(threadCommentRevisions.commentId, commentId)));
    const rows = await runtime.db.select({ id: threadComments.id }).from(threadComments)
      .where(and(eq(threadComments.tenantId, f.tenantId), eq(threadComments.threadId, thread.id)));

    expect(comment).toMatchObject({
      content: expected,
      contentHash: createHash('sha256').update(JSON.stringify(expected)).digest('hex'),
    });
    expect(Date.parse(comment!.deletedAt!)).toBe(Date.parse(deletedAt));
    expect(revision?.content).toEqual(expected);
    expect(await collaboration.listRevisions(f.manager, commentId)).toMatchObject([{ revision: 1, content: expected }]);
    expect(rows).toEqual([{ id: commentId }]);
  });

});
