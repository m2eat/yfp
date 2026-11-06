import type {
  AttachmentConfigurationView,
  AttachmentCreateInput,
  AttachmentUploadView,
  CreateThreadCommentInput,
  DocumentReferenceCreateInput,
  DocumentReferencePreview,
  DocumentReferenceView,
  ResourceRef,
  ThreadCommentView,
  ThreadCommentRevisionView,
  ThreadAttachmentView,
  ThreadRepliesView,
  ThreadSubscriptionInput,
  ThreadTimelineView,
  ThreadView,
  UpdateThreadCommentInput,
} from '@yfp/contracts';
import { ApiClientError, endpoint, request } from '@/lib/api';
import { workEpochHeader } from '@/lib/work-epoch';

export type ThreadTarget = ResourceRef;
export type ResourcePreviewView = { resource: ResourceRef; version: number; label: string; href: string | null };

function threadPath(target: ThreadTarget): string {
  return `/collaboration/resources/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.type)}/${target.contractVersion}/${encodeURIComponent(target.id)}`;
}

function resourcePreviewPath(resource: ResourceRef): string {
  return `/resources/${encodeURIComponent(resource.owner)}/${encodeURIComponent(resource.type)}/${resource.contractVersion}/${encodeURIComponent(resource.id)}/preview`;
}

function queryString(values: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) search.set(key, String(value));
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : '';
}

export const collaborationApi = {
  attachmentConfiguration: () => request<AttachmentConfigurationView>('/collaboration/attachment-policy'),
  resourcePreview: (resource: ResourceRef) => request<ResourcePreviewView>(resourcePreviewPath(resource)),
  thread: (target: ThreadTarget, input: { cursor?: string; limit?: number; commentId?: string } = {}) =>
    request<ThreadTimelineView>(`${threadPath(target)}/thread${queryString(input)}`),
  replies: (target: ThreadTarget, rootId: string, input: { cursor?: string; limit?: number; commentId?: string } = {}) =>
    request<ThreadRepliesView>(`${threadPath(target)}/comments/${rootId}/replies${queryString(input)}`),
  forwardableAttachments: (target: ThreadTarget) =>
    request<ThreadAttachmentView[]>(`${threadPath(target)}/forwardable-attachments`),
  publish: (target: ThreadTarget, csrfToken: string, input: CreateThreadCommentInput, workEpoch: number) =>
    request<ThreadCommentView>(`${threadPath(target)}/comments`, { method: 'POST', csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  update: (commentId: string, csrfToken: string, input: UpdateThreadCommentInput, workEpoch: number) =>
    request<ThreadCommentView>(`/comments/${commentId}`, { method: 'PUT', csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  remove: (commentId: string, csrfToken: string, expectedRevision: number, workEpoch: number) =>
    request<void>(`/comments/${commentId}`, { method: 'DELETE', csrfToken, headers: workEpochHeader(workEpoch), body: { expectedRevision } }),
  revisions: (commentId: string) => request<ThreadCommentRevisionView[]>(`/comments/${commentId}/revisions`),
  subscription: (target: ThreadTarget, csrfToken: string, input: ThreadSubscriptionInput, workEpoch: number) =>
    request<ThreadView>(`${threadPath(target)}/subscription`, { method: 'PUT', csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  startAttachment: (target: ThreadTarget, csrfToken: string, input: AttachmentCreateInput, workEpoch: number) =>
    request<AttachmentUploadView>(`${threadPath(target)}/attachments`, { method: 'POST', csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  discardAttachment: (attachmentId: string, csrfToken: string, workEpoch: number) =>
    request<void>(`/attachments/${attachmentId}`, { method: 'DELETE', csrfToken, headers: workEpochHeader(workEpoch) }),
  createDocumentReference: (target: ThreadTarget, csrfToken: string, input: DocumentReferenceCreateInput, workEpoch: number) =>
    request<DocumentReferenceView>(`${threadPath(target)}/documents`, { method: 'POST', csrfToken, headers: workEpochHeader(workEpoch), body: input }),
  documentPreview: (target: ThreadTarget, url: string) =>
    request<DocumentReferencePreview>(`${threadPath(target)}/document-preview${queryString({ url })}`),
  previewUrl: (attachmentId: string) => endpoint(`/attachments/${attachmentId}/preview`),
  downloadUrl: (attachmentId: string) => endpoint(`/attachments/${attachmentId}/download`),

  async uploadAttachment(attachmentId: string, csrfToken: string, file: File, workEpoch: number): Promise<AttachmentUploadView> {
    const response = await fetch(endpoint(`/attachments/${attachmentId}/content`), {
      method: 'PUT',
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        'Content-Type': file.type || 'application/octet-stream',
        'x-csrf-token': csrfToken,
        ...workEpochHeader(workEpoch),
      },
      body: file,
    });
    if (!response.ok) {
      let message = `上传失败（HTTP ${response.status}）`;
      let code = 'HTTP_ERROR';
      try {
        const payload = await response.json() as { error?: { code?: string; message?: string } };
        code = payload.error?.code ?? code;
        message = payload.error?.message ?? message;
      } catch {
        // The upload error remains observable even when an intermediary returns no JSON.
      }
      throw new ApiClientError(response.status, code, message);
    }
    return response.json() as Promise<AttachmentUploadView>;
  },
};
