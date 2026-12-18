import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  IconAt,
  IconBold,
  IconCode,
  IconFile,
  IconImage,
  IconItalic,
  IconLink,
  IconList,
  IconOrderedList,
  IconPaperclip,
  IconQuote,
  IconSend,
  IconText,
  IconMore,
} from '@douyinfe/semi-icons';
import { Avatar, Banner, Button, Card, Dropdown, Input, Modal, Popover, Tag, Toast, Typography } from '@douyinfe/semi-ui';
import type {
  DocumentReferenceView,
  MarkdownContent,
  ResourceRef,
  ThreadAttachmentView,
  ThreadCommentView,
  ThreadRepliesView,
  ThreadTimelineView,
} from '@yfp/contracts';
import { markdownPlainText, markdownResources } from '@yfp/contracts';

import { api } from '@/lib/api';
import { collaborationApi, type ThreadTarget } from '@/lib/collaboration-api';
import { modalBodyStyle } from '@/lib/form';
import { useWorkspace } from '@/components/workspace';
import { usePanelDraft } from '@/components/workspace-panel';
import { ErrorPanel, LoadingPanel } from '@/components/states';
import { FeishuDocumentCard, MarkdownView } from '@/components/markdown-view';
import { OfficePreview, isOfficeKind, officeKindOfName, type OfficeKind } from '@/components/office-preview';
import { EditorResourceRenderer, LiveMarkdownEditor, type LiveMarkdownEditorHandle, type MentionQuery } from '@/components/live-markdown-editor';
import './thread-panel.css';

/** Something that happened to the resource, shown between the comments at its time. */
export type ThreadEvent = { id: string; at: string; node: ReactNode };

export type ThreadPanelProps = {
  projectId: string;
  resource: ResourceRef;
  readOnly?: boolean;
  openingPost?: ReactNode;
  /**
   * `panel`: the discussion fills its box, newest first, with its own scroll. `stream`: part of a page that scrolls,
   * oldest first, with the composer kept at the bottom of the page's view and changes between the comments.
   */
  variant?: 'panel' | 'stream';
  /** In a stream, the heading row; it receives the subscribe button to place. */
  renderHeader?: (subscribe: ReactNode) => ReactNode;
  events?: ThreadEvent[];
  /** Which entries a stream shows. */
  show?: 'all' | 'comments' | 'events';
};

type DraftAttachment = ThreadAttachmentView & { existing?: boolean; file?: File; localOnly?: boolean; previewUrl?: string };
type PreviewTarget = { attachment: ThreadAttachmentView; localUrl?: string } | null;
type EditingState = { id: string; revision: number; parentId: string | null } | null;
type ReplyPagesByTopic = Record<string, ThreadRepliesView[]>;

const fileAccept = '.png,.jpg,.jpeg,.gif,.webp,.pdf,.docx,.xlsx,.pptx,.zip,.log,.txt,.csv,.json';
const attachmentResource = { owner: 'collaboration', type: 'attachment', contractVersion: 1 } as const;
const documentResource = { owner: 'collaboration', type: 'document', contractVersion: 1 } as const;
const personResource = { owner: 'identity', type: 'person', contractVersion: 1 } as const;


export function ThreadPanel(props: ThreadPanelProps) {
  return <ThreadContent key={`${props.resource.owner}:${props.resource.type}:${props.resource.contractVersion}:${props.resource.id}`} {...props} />;
}

function ThreadContent({ projectId, resource, readOnly = false, openingPost, variant = 'panel', renderHeader, events = [], show = 'all' }: ThreadPanelProps) {
  const { project, session, workContext } = useWorkspace();
  const writesBlocked = readOnly;
  const projects = workContext?.projects ?? [];
  const targetProject = project?.id === projectId ? project : projects.find(candidate => candidate.id === projectId);
  const queryClient = useQueryClient();
  const target: ThreadTarget = resource;
  const targetKey = `${resource.owner}:${resource.type}:${resource.contractVersion}:${resource.id}`;
  const commentId = new URLSearchParams(window.location.search).get('comment') ?? undefined;
  const threadQuery = useQuery({
    queryKey: ['thread', resource.owner, resource.type, resource.contractVersion, resource.id, commentId],
    queryFn: () => collaborationApi.thread(target, { commentId }),
  });
  const attachmentConfig = useQuery({ queryKey: ['attachment-policy'], queryFn: collaborationApi.attachmentConfiguration, staleTime: 5 * 60_000 });
  // Files are offered only where the store and the scanner are configured; otherwise every upload would fail.
  const uploadsAvailable = Boolean(attachmentConfig.data?.storage.configured && attachmentConfig.data.scanner.configured);
  const [composerOpen, setComposerOpen] = useState(false);
  const composerRef = useRef<HTMLElement>(null);
  const membersQuery = useQuery({
    queryKey: ['thread-members', projectId],
    queryFn: () => api.people(projectId),
    enabled: !writesBlocked,
  });
  const editorRef = useRef<LiveMarkdownEditorHandle>(null);
  const draftGenerationRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const publicationKeyRef = useRef<string>(crypto.randomUUID());
  const previewUrlsRef = useRef(new Set<string>());
  const replyRequestsRef = useRef(new Set<string>());
  const replyGenerationRef = useRef(0);
  const focusScrollRef = useRef<string | null>(null);
  const targetKeyRef = useRef(targetKey);
  const [additionalPages, setAdditionalPages] = useState<ThreadTimelineView[]>([]);
  const [replyPages, setReplyPages] = useState<ReplyPagesByTopic>({});
  const [expandedTopics, setExpandedTopics] = useState<Set<string>>(() => new Set());
  const [loadingReplyTopics, setLoadingReplyTopics] = useState<Set<string>>(() => new Set());
  const [replyErrors, setReplyErrors] = useState<Record<string, string>>({});
  const [loadingMore, setLoadingMore] = useState(false);
  const [draftAttachments, setDraftAttachments] = useState<DraftAttachment[]>([]);
  const [draftReferences, setDraftReferences] = useState<DocumentReferenceView[]>([]);
  const [replyTo, setReplyTo] = useState<ThreadCommentView | null>(null);
  // The topic to show open again once its replies are reloaded, after one was published or edited in it.
  const [reopenTopic, setReopenTopic] = useState<string | null>(null);
  const [editing, setEditing] = useState<EditingState>(null);
  const [uploadsInProgress, setUploadsInProgress] = useState(0);
  const [markdown, setMarkdown] = useState('');
  const [mention, setMention] = useState<MentionQuery | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [formatToolsOpen, setFormatToolsOpen] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [documentUrl, setDocumentUrl] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [preview, setPreview] = useState<PreviewTarget>(null);
  const [revisions, setRevisions] = useState<ThreadCommentView[] | null>(null);
  const draftAttachmentById = useMemo(() => new Map(draftAttachments.map(item => [item.id, item])), [draftAttachments]);
  const draftAttachmentIds = useMemo(() => new Set(markdownResources(markdown)
    .filter(match => match.resource.owner === attachmentResource.owner && match.resource.type === attachmentResource.type && match.resource.contractVersion === attachmentResource.contractVersion)
    .map(match => match.resource.id)), [markdown]);
  const listedDraftAttachments = draftAttachments.filter(attachment => attachment.localOnly || draftAttachmentIds.has(attachment.id));
  const previewAttachment = preview ? draftAttachmentById.get(preview.attachment.id) ?? preview.attachment : null;
  const composerHasContent = Boolean(markdown.trim());
  const mentionMembers = (membersQuery.data ?? []).filter(person => !mention?.query || person.name.toLocaleLowerCase().includes(mention.query.toLocaleLowerCase()));
  const composerDirty = !readOnly && (composerHasContent || draftAttachments.some(attachment => attachment.localOnly) || draftReferences.length > 0 || Boolean(replyTo) || Boolean(editing) || Boolean(documentUrl.trim()));
  const markComposerClean = usePanelDraft(`thread:${targetKey}`, composerDirty);

  const allPages = threadQuery.data ? [threadQuery.data, ...additionalPages] : additionalPages;
  const commentIds = new Set<string>();
  const comments = allPages.flatMap(page => page.comments).filter(comment => {
    if (commentIds.has(comment.id)) return false;
    commentIds.add(comment.id);
    return true;
  });
  const replyPageList = Object.values(replyPages).flat();
  const repliesByTopic = useMemo(() => new Map(Object.entries(replyPages).map(([topicId, pages]) => {
    const replies = new Map<string, ThreadCommentView>();
    for (const page of pages) {
      for (const comment of [...page.replies, ...(page.focusedComment ? [page.focusedComment] : [])]) {
        if (!replies.has(comment.id)) replies.set(comment.id, comment);
      }
    }
    return [topicId, [...replies.values()]] as const;
  })), [replyPages]);
  const nextCursor = additionalPages.length ? additionalPages.at(-1)!.nextCursor : threadQuery.data?.nextCursor ?? null;
  const attachmentById = useMemo(() => new Map([...allPages, ...replyPageList].flatMap(page => page.attachments).map(attachment => [attachment.id, attachment])), [allPages, replyPageList]);
  const referenceById = useMemo(() => new Map([...allPages, ...replyPageList].flatMap(page => page.documentReferences).map(reference => [reference.id, reference])), [allPages, replyPageList]);

  useEffect(() => {
    targetKeyRef.current = targetKey;
    for (const url of previewUrlsRef.current) URL.revokeObjectURL(url);
    previewUrlsRef.current.clear();
    replyGenerationRef.current += 1;
    replyRequestsRef.current.clear();
    focusScrollRef.current = null;
    setAdditionalPages([]);
    setReplyPages({});
    setExpandedTopics(new Set());
    setLoadingReplyTopics(new Set());
    setReplyErrors({});
    setDraftAttachments([]);
    setDraftReferences([]);
    setReplyTo(null);
    setEditing(null);
    setMarkdown('');
    setMention(null);
    setFormatToolsOpen(false);
    setComposerError(null);
    setDocumentUrl('');
    setPreview(null);
    setRevisions(null);
    publicationKeyRef.current = crypto.randomUUID();
  }, [targetKey]);

  useEffect(() => {
    setAdditionalPages([]);
  }, [threadQuery.data?.thread.id, threadQuery.data?.nextCursor]);

  useEffect(() => {
    focusScrollRef.current = null;
  }, [commentId]);

  useEffect(() => {
    return () => {
      for (const url of previewUrlsRef.current) URL.revokeObjectURL(url);
    };
  }, []);

  // An empty composer folds back to one line when the person turns elsewhere; menus it opened live in Semi portals.
  useEffect(() => {
    if (!composerOpen) return;
    const away = (event: MouseEvent) => {
      const node = event.target instanceof Node ? event.target : null;
      if (!node || composerRef.current?.contains(node) || (node instanceof Element && node.closest('.semi-portal'))) return;
      if (!markdown.trim() && draftAttachments.length === 0 && draftReferences.length === 0 && !replyTo && !editing) setComposerOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [composerOpen, markdown, draftAttachments.length, draftReferences.length, replyTo, editing]);

  const invalidate = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ['thread', resource.owner, resource.type, resource.contractVersion, resource.id] });
  }, [queryClient, resource.contractVersion, resource.id, resource.owner, resource.type]);

  const publish = useMutation({
    mutationFn: async () => {
      const content: MarkdownContent = { version: 2, markdown };
      if (uploadsInProgress > 0) throw new Error('图片或附件仍在上传，请等待上传完成。');
      const notReady = draftAttachments.find(attachment => (attachment.localOnly || draftAttachmentIds.has(attachment.id)) && attachment.state !== 'ready');
      if (notReady) throw new Error(`附件“${notReady.name}”尚未可用；请重试或移除后再发布。`);
      if (editing) return collaborationApi.update(editing.id, session.csrfToken, { content, expectedRevision: editing.revision });
      return collaborationApi.publish(target, session.csrfToken, {
        content,
        parentId: replyTo?.id ?? null,
        idempotencyKey: publicationKeyRef.current,
      });
    },
    onSuccess: async () => {
      if (targetKeyRef.current !== targetKey) return;
      const updatedComment = Boolean(editing);
      const topicId = editing ? editing.parentId : replyTo ? replyTo.parentId ?? replyTo.id : null;
      clearComposer();
      replyGenerationRef.current += 1;
      replyRequestsRef.current.clear();
      setLoadingReplyTopics(new Set());
      setAdditionalPages([]);
      setReplyPages({});
      setExpandedTopics(topicId ? new Set([topicId]) : new Set());
      setReopenTopic(topicId);
      await invalidate();
      Toast.success(updatedComment ? '评论已更新并保留修订记录' : topicId ? '回复已发布' : '评论已发布');
    },
    onError: error => {
      if (targetKeyRef.current === targetKey) setComposerError(error instanceof Error ? error.message : '评论发布失败');
    },
  });

  const setSubscription = useMutation({
    mutationFn: (subscribed: boolean) => collaborationApi.subscription(target, session.csrfToken, { subscribed }),
    onSuccess: invalidate,
    onError: error => Toast.error(error instanceof Error ? error.message : '订阅状态更新失败'),
  });

  const deleteComment = useMutation({
    mutationFn: (comment: ThreadCommentView) => collaborationApi.remove(comment.id, session.csrfToken, comment.revision),
    onSuccess: async () => {
      replyGenerationRef.current += 1;
      replyRequestsRef.current.clear();
      setLoadingReplyTopics(new Set());
      setAdditionalPages([]);
      setReplyPages({});
      setExpandedTopics(new Set());
      await invalidate();
    },
    onError: error => Toast.error(error instanceof Error ? error.message : '删除评论失败'),
  });

  const startUpload = useCallback(async (files: File[]) => {
    if (writesBlocked || files.length === 0) {
      return;
    }
    if (!uploadsAvailable) {
      Toast.info('附件服务尚未配置，暂不能上传图片或文件。');
      return;
    }
    const uploadTargetKey = targetKey;
    setUploadsInProgress(current => current + 1);
    const generation = draftGenerationRef.current;
    setComposerError(null);
    for (const file of files) {
      const localId = `local-${crypto.randomUUID()}`;
      const previewUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined;
      if (previewUrl) previewUrlsRef.current.add(previewUrl);
      let sessionAttachment: DraftAttachment | undefined;
      try {
        const started = await collaborationApi.startAttachment(target, session.csrfToken, {
          name: file.name,
          size: file.size,
          mimeType: file.type || null,
        });
        if (targetKeyRef.current !== uploadTargetKey || draftGenerationRef.current !== generation) {
          if (previewUrl) {
            previewUrlsRef.current.delete(previewUrl);
            URL.revokeObjectURL(previewUrl);
          }
          continue;
        }
        sessionAttachment = { ...started.attachment, file, previewUrl, state: 'scanning' };
        setDraftAttachments(current => [...current, sessionAttachment as DraftAttachment]);
        editorRef.current?.appendResource({ ...attachmentResource, id: started.attachment.id }, file.name);
        const uploaded = await collaborationApi.uploadAttachment(started.attachment.id, session.csrfToken, file);
        if (targetKeyRef.current !== uploadTargetKey || draftGenerationRef.current !== generation) {
          if (previewUrl) {
            previewUrlsRef.current.delete(previewUrl);
            URL.revokeObjectURL(previewUrl);
          }
          continue;
        }
        setDraftAttachments(current => current.map(attachment => attachment.id === uploaded.attachment.id ? { ...attachment, ...uploaded.attachment } : attachment));
      } catch (error) {
        if (targetKeyRef.current !== uploadTargetKey || draftGenerationRef.current !== generation) {
          if (previewUrl) {
            previewUrlsRef.current.delete(previewUrl);
            URL.revokeObjectURL(previewUrl);
          }
          continue;
        }
        const message = error instanceof Error ? error.message : '上传失败，请重试或移除附件';
        if (sessionAttachment) {
          setDraftAttachments(current => current.map(attachment => attachment.id === sessionAttachment?.id ? { ...attachment, state: 'failed', failureReason: message } : attachment));
        } else {
          setDraftAttachments(current => [...current, {
            id: localId,
            name: file.name,
            mimeType: file.type || null,
            size: file.size,
            state: 'failed',
            failureReason: message,
            previewable: file.type.startsWith('image/') ? 'image' : officeKindOfName(file.name),
            createdAt: new Date().toISOString(),
            localOnly: true,
            file,
            previewUrl,
          }]);
        }
        // The failure shows on the attachment itself, with retry and remove; it is not repeated below the composer.
      }
    }
    if (draftGenerationRef.current === generation) setUploadsInProgress(current => current - 1);
  }, [session.csrfToken, target, targetKey, writesBlocked, uploadsAvailable]);

  const retryUpload = useCallback(async (attachment: DraftAttachment) => {
    if (!attachment.file || writesBlocked) return;
    const retryTargetKey = targetKey;
    const generation = draftGenerationRef.current;
    if (attachment.localOnly) {
      if (attachment.previewUrl) {
        previewUrlsRef.current.delete(attachment.previewUrl);
        URL.revokeObjectURL(attachment.previewUrl);
      }
      setDraftAttachments(current => current.filter(item => item.id !== attachment.id));
      await startUpload([attachment.file]);
      return;
    }
    setDraftAttachments(current => current.map(item => item.id === attachment.id ? { ...item, state: 'scanning', failureReason: null } : item));
    try {
      const uploaded = await collaborationApi.uploadAttachment(attachment.id, session.csrfToken, attachment.file);
      if (targetKeyRef.current !== retryTargetKey || draftGenerationRef.current !== generation) return;
      setDraftAttachments(current => current.map(item => item.id === attachment.id ? { ...item, ...uploaded.attachment } : item));
    } catch (error) {
      if (targetKeyRef.current !== retryTargetKey || draftGenerationRef.current !== generation) return;
      const message = error instanceof Error ? error.message : '上传失败，请重试或移除附件';
      setDraftAttachments(current => current.map(item => item.id === attachment.id ? { ...item, state: 'failed', failureReason: message } : item));
      setComposerError(message);
    }
  }, [session.csrfToken, startUpload, targetKey, writesBlocked]);

  const discardAttachment = useCallback(async (attachment: DraftAttachment) => {
    if (writesBlocked) return;
    const discardTargetKey = targetKey;
    try {
      if (!attachment.localOnly && !attachment.existing) await collaborationApi.discardAttachment(attachment.id, session.csrfToken);
      if (targetKeyRef.current !== discardTargetKey) return;
      if (attachment.previewUrl) {
        previewUrlsRef.current.delete(attachment.previewUrl);
        URL.revokeObjectURL(attachment.previewUrl);
      }
      setDraftAttachments(current => current.filter(item => item.id !== attachment.id));
      editorRef.current?.removeResource({ ...attachmentResource, id: attachment.id });
    } catch (error) {
      if (targetKeyRef.current === discardTargetKey) setComposerError(error instanceof Error ? error.message : '无法移除附件');
    }
  }, [session.csrfToken, targetKey, writesBlocked]);

  const addDocumentReference = useCallback(async () => {
    const url = documentUrl.trim();
    if (!url || writesBlocked) return;
    const referenceTargetKey = targetKey;
    const generation = draftGenerationRef.current;
    try {
      const reference = await collaborationApi.createDocumentReference(target, session.csrfToken, { url });
      if (targetKeyRef.current !== referenceTargetKey || draftGenerationRef.current !== generation) return;
      setDraftReferences(current => current.some(item => item.id === reference.id) ? current : [...current, reference]);
      editorRef.current?.appendResource({ ...documentResource, id: reference.id }, reference.title ?? documentKindLabel(reference.kind));
      setDocumentUrl('');
    } catch (error) {
      if (targetKeyRef.current === referenceTargetKey) setComposerError(error instanceof Error ? error.message : '无法添加飞书文档引用');
    }
  }, [documentUrl, session.csrfToken, target, targetKey, writesBlocked]);

  function clearComposer() {
    draftGenerationRef.current += 1;
    setUploadsInProgress(0);
    for (const attachment of draftAttachments) if (attachment.previewUrl) {
      previewUrlsRef.current.delete(attachment.previewUrl);
      URL.revokeObjectURL(attachment.previewUrl);
    }
    setDraftAttachments([]);
    setDraftReferences([]);
    setReplyTo(null);
    setEditing(null);
    setMarkdown('');
    setMention(null);
    setFormatToolsOpen(false);
    setComposerError(null);
    setDocumentUrl('');
    setLinkUrl('');
    publicationKeyRef.current = crypto.randomUUID();
    markComposerClean();
  }

  function startEditing(comment: ThreadCommentView) {
    if (!comment.content) return;
    draftGenerationRef.current += 1;
    setUploadsInProgress(0);
    const resources = markdownResources(comment.content.markdown);
    const attachmentIds = new Set(resources
      .filter(match => match.resource.owner === attachmentResource.owner && match.resource.type === attachmentResource.type && match.resource.contractVersion === attachmentResource.contractVersion)
      .map(match => match.resource.id));
    const referenceIds = new Set(resources
      .filter(match => match.resource.owner === documentResource.owner && match.resource.type === documentResource.type && match.resource.contractVersion === documentResource.contractVersion)
      .map(match => match.resource.id));
    setDraftAttachments([...attachmentIds].flatMap(id => {
      const attachment = attachmentById.get(id);
      return attachment ? [{ ...attachment, existing: true }] : [];
    }));
    setDraftReferences([...referenceIds].flatMap(id => {
      const reference = referenceById.get(id);
      return reference ? [reference] : [];
    }));
    setReplyTo(null);
    setEditing({ id: comment.id, revision: comment.revision, parentId: comment.parentId });
    setComposerError(null);
    setMarkdown(comment.content.markdown);
    setMention(null);
    window.requestAnimationFrame(() => editorRef.current?.focus());
  }

  function reply(comment: ThreadCommentView) {
    setEditing(null);
    setReplyTo(comment);
    setComposerError(null);
    window.requestAnimationFrame(() => editorRef.current?.focus());
  }

  useEffect(() => {
    if (mention && mentionMembers[mentionIndex]) document.getElementById(`mention-option-${mentionMembers[mentionIndex].id}`)?.scrollIntoView({ block: 'nearest' });
  }, [mention, mentionIndex, mentionMembers]);
  function updateMention(next: MentionQuery | null) {
    setMention(current => current?.start === next?.start && current?.end === next?.end && current?.query === next?.query ? current : next);
    setMentionIndex(0);
  }

  function addMention(person: { id: string; name: string }) {
    editorRef.current?.insertResource({ ...personResource, id: person.id }, `@${person.name}`, mention ?? undefined);
    setMention(null);
  }

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    const pageTargetKey = targetKey;
    setLoadingMore(true);
    try {
      const page = await collaborationApi.thread(target, { cursor: nextCursor });
      if (targetKeyRef.current === pageTargetKey) setAdditionalPages(current => [...current, page]);
    } catch (error) {
      if (targetKeyRef.current === pageTargetKey) Toast.error(error instanceof Error ? error.message : '无法加载更早的评论');
    } finally {
      if (targetKeyRef.current === pageTargetKey) setLoadingMore(false);
    }
  }

  const loadReplies = useCallback(async (topicId: string, focusCommentId?: string) => {
    const knownPages = replyPages[topicId] ?? [];
    if (focusCommentId && knownPages.some(page => page.focusedComment?.id === focusCommentId || page.replies.some(reply => reply.id === focusCommentId))) return;
    const cursor = focusCommentId ? undefined : knownPages.at(-1)?.nextCursor;
    if (!focusCommentId && knownPages.length > 0 && !cursor) return;
    const requestGeneration = replyGenerationRef.current;
    const requestKey = `${requestGeneration}:${topicId}:${cursor ?? 'initial'}:${focusCommentId ?? ''}`;
    if (replyRequestsRef.current.has(requestKey)) return;
    const pageTargetKey = targetKey;
    replyRequestsRef.current.add(requestKey);
    setLoadingReplyTopics(current => new Set(current).add(topicId));
    setReplyErrors(current => { const next = { ...current }; delete next[topicId]; return next; });
    try {
      const page = await collaborationApi.replies(target, topicId, { cursor: cursor ?? undefined, commentId: focusCommentId });
      if (targetKeyRef.current !== pageTargetKey || replyGenerationRef.current !== requestGeneration) return;
      setReplyPages(current => {
        const currentPages = current[topicId] ?? [];
        const duplicate = currentPages.some(existing =>
          existing.nextCursor === page.nextCursor
          && existing.focusedComment?.id === page.focusedComment?.id
          && existing.replies.length === page.replies.length
          && existing.replies.every((reply, index) => reply.id === page.replies[index]?.id),
        );
        return duplicate ? current : { ...current, [topicId]: [...currentPages, page] };
      });
    } catch (error) {
      if (targetKeyRef.current === pageTargetKey && replyGenerationRef.current === requestGeneration) {
        setReplyErrors(current => ({ ...current, [topicId]: error instanceof Error ? error.message : '无法加载话题回复' }));
      }
    } finally {
      replyRequestsRef.current.delete(requestKey);
      if (targetKeyRef.current === pageTargetKey && replyGenerationRef.current === requestGeneration) {
        setLoadingReplyTopics(current => {
          const next = new Set(current);
          next.delete(topicId);
          return next;
        });
      }
    }
  }, [replyPages, target, targetKey]);

  useEffect(() => {
    if (!reopenTopic || replyPages[reopenTopic]) return;
    setReopenTopic(null);
    void loadReplies(reopenTopic);
  }, [loadReplies, reopenTopic, replyPages]);

  useEffect(() => {
    const focused = threadQuery.data?.focusedComment;
    if (!commentId || !focused) return;
    const topicId = focused.parentId ?? focused.id;
    setExpandedTopics(current => current.has(topicId) ? current : new Set(current).add(topicId));
    if (focused.parentId || !replyPages[topicId]?.length) void loadReplies(topicId, focused.parentId ? focused.id : undefined);
  }, [commentId, loadReplies, replyPages, threadQuery.data?.focusedComment]);

  useEffect(() => {
    if (!commentId || focusScrollRef.current === commentId) return;
    if (!document.getElementById(`thread-comment-${commentId}`)) return;
    const focus = window.setTimeout(() => {
      const comment = document.getElementById(`thread-comment-${commentId}`);
      if (!comment) return;
      comment.scrollIntoView({ behavior: 'smooth', block: 'center' });
      focusScrollRef.current = commentId;
    }, 0);
    return () => window.clearTimeout(focus);
  }, [commentId, repliesByTopic, threadQuery.data?.focusedComment?.id]);

  function handleComposerKeyDown(event: globalThis.KeyboardEvent): boolean {
    if (mention && ['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key) && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') setMention(null);
      else if (event.key === 'Enter' && mentionMembers[mentionIndex]) addMention(mentionMembers[mentionIndex]);
      else if (mentionMembers.length) setMentionIndex(current => (current + (event.key === 'ArrowUp' ? -1 : 1) + mentionMembers.length) % mentionMembers.length);
      return true;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      if (!writesBlocked && !publish.isPending && composerHasContent && uploadsInProgress === 0) publish.mutate();
      return true;
    }
    return false;
  }

  if (threadQuery.isPending) return <LoadingPanel rows={2} />;
  if (threadQuery.isError) return <ErrorPanel title="无法加载讨论" error={threadQuery.error} onRetry={() => threadQuery.refetch()} />;
  const thread = threadQuery.data;

  const composerExpanded = variant !== 'stream' || composerOpen || composerDirty || Boolean(mention);
  const renderDraftResource = (resource: ResourceRef) => {
    if (resource.owner !== attachmentResource.owner || resource.type !== attachmentResource.type) return undefined;
    const attachment = draftAttachmentById.get(resource.id);
    return attachment ? <DraftAttachmentChip attachment={attachment} onDiscard={discardAttachment} onPreview={item => setPreview({ attachment: item, localUrl: attachment.previewUrl })} onRetry={retryUpload} /> : undefined;
  };
  const commentCardProps = {
    source: target,
    onPreviewAttachment: (id: string) => {
      const attachment = attachmentById.get(id);
      if (!attachment) return false;
      setPreview({ attachment });
      return true;
    },
    canManage: targetProject?.role === 'manager' && !writesBlocked,
    currentPersonId: session.person.id,
    onDelete: (candidate: ThreadCommentView) => {
      Modal.confirm({
        title: '删除这条评论？',
        content: '删除后保留删除记录和审计，不再提供此评论的附件下载。',
        okText: '删除评论',
        cancelText: '取消',
        onOk: () => deleteComment.mutateAsync(candidate),
      });
    },
    onEdit: startEditing,
    onReply: reply,
    onRevisions: async (candidate: ThreadCommentView) => {
      try {
        const history = await collaborationApi.revisions(candidate.id);
        setRevisions(history.map(revision => ({
          id: `${revision.commentId}-${revision.revision}`,
          threadId: candidate.threadId,
          parentId: null,
          replyToId: null,
          author: revision.editedBy,
          content: revision.content,
          revision: revision.revision,
          deleted: false,
          createdAt: revision.createdAt,
          updatedAt: revision.createdAt,
          replyCount: 0,
          replyPreview: [],
        })));
      } catch (error) {
        Toast.error(error instanceof Error ? error.message : '无法读取修订记录');
      }
    },
    readOnly: writesBlocked,
  };

  const subscribeButton = <Button
    disabled={writesBlocked || setSubscription.isPending}
    loading={setSubscription.isPending}
    onClick={() => setSubscription.mutate(!thread.thread.subscribed)}
    size="small"
    theme={variant === 'stream' ? 'borderless' : thread.thread.subscribed ? 'solid' : 'outline'}
  >
    {thread.thread.subscribed ? '已订阅' : '订阅讨论'}
  </Button>;
  const renderTopic = (comment: ThreadCommentView) => {
          const topicPages = replyPages[comment.id] ?? [];
          const topicReplies = repliesByTopic.get(comment.id) ?? [];
          const expanded = expandedTopics.has(comment.id);
          const replyCursor = topicPages.at(-1)?.nextCursor ?? null;
          const loadingReplies = loadingReplyTopics.has(comment.id);
          const authorById = new Map([comment, ...topicReplies].map(entry => [entry.id, entry.author.name]));
          return <div className="thread-panel__topic" key={comment.id}>
            <CommentCard {...commentCardProps} comment={comment} />
            {comment.replyCount > 0 ? <section className="thread-panel__topic-replies" aria-label={`${comment.replyCount} 条回复`}>
              {!expanded ? <button className="thread-panel__reply-preview" onClick={() => {
                setExpandedTopics(current => current.has(comment.id) ? current : new Set(current).add(comment.id));
                void loadReplies(comment.id);
              }} type="button">
                <span>{comment.replyCount} 条回复</span>
                {comment.replyPreview.map(reply => <span className="thread-panel__reply-preview-item" key={reply.id}><strong>{reply.author.name}</strong>：{commentExcerpt(reply)}</span>)}
              </button> : <div className="thread-panel__replies">
                <Button onClick={() => setExpandedTopics(current => {
                  const next = new Set(current);
                  next.delete(comment.id);
                  return next;
                })} size="small" theme="borderless">收起 {comment.replyCount} 条回复</Button>
                {loadingReplies && topicReplies.length === 0 ? <Typography.Text size="small" type="tertiary">正在加载回复…</Typography.Text> : null}
                {topicReplies.map(reply => <CommentCard {...commentCardProps} comment={reply} key={reply.id} replyToName={reply.replyToId ? authorById.get(reply.replyToId) ?? null : null} />)}
                {replyErrors[comment.id] ? <div role="alert" className="thread-panel__reply-error"><Typography.Text size="small" type="danger">{replyErrors[comment.id]}</Typography.Text><Button size="small" theme="borderless" onClick={() => void loadReplies(comment.id, thread.focusedComment?.parentId === comment.id ? commentId : undefined)}>重试</Button></div> : null}
                {replyCursor ? <Button loading={loadingReplies} onClick={() => void loadReplies(comment.id)} size="small" theme="borderless">加载更多回复</Button> : null}
              </div>}
            </section> : null}
          </div>;
  };
  const stream = variant === 'stream';
  // A stream reads oldest first with the composer under it; changes older than the oldest loaded comment wait until
  // the earlier comments are loaded, so the order stays true.
  const oldestLoaded = nextCursor && comments.length ? comments.reduce((oldest, comment) => comment.createdAt < oldest ? comment.createdAt : oldest, comments[0]!.createdAt) : null;
  const shownEvents = show === 'comments' ? [] : events.filter(event => !oldestLoaded || event.at >= oldestLoaded);
  const entries = stream
    ? [
      ...(show === 'events' ? [] : comments.map(comment => ({ key: `c:${comment.id}`, at: comment.createdAt, node: renderTopic(comment) }))),
      ...shownEvents.map(event => ({ key: `e:${event.id}`, at: event.at, node: <div className="thread-panel__event" key={event.id}>{event.node}</div> })),
    ].sort((left, right) => left.at < right.at ? -1 : left.at > right.at ? 1 : 0)
    : comments.map(comment => ({ key: `c:${comment.id}`, at: comment.createdAt, node: renderTopic(comment) }));
  const earlier = nextCursor && show !== 'events' ? <div className="thread-panel__more"><Button loading={loadingMore} onClick={() => void loadMore()} size={stream ? 'small' : 'default'} theme={stream ? 'borderless' : 'outline'}>加载更早的讨论</Button></div> : null;
  const empty = show === 'events' ? '还没有变更记录。' : stream ? '还没有讨论，写下第一条评论。' : '还没有回复，从这个工作项开始探讨。';

  return (
    <section className={`thread-panel${stream ? ' thread-panel--stream' : ''}`} aria-label="工作项探讨">
      {stream ? renderHeader?.(subscribeButton) ?? null : <header className="thread-panel__header">
        <Typography.Text type="tertiary" size="small">围绕工作项交流问题与方案</Typography.Text>
        {subscribeButton}
      </header>}

      <div className="thread-panel__scroll" aria-label="探讨内容">
        {stream ? earlier : null}
        <div className="thread-panel__timeline">
        {openingPost}
        {entries.length === 0 ? <p className="thread-panel__empty">{empty}</p> : entries.map(entry => <div className="thread-panel__entry" key={entry.key}>{entry.node}</div>)}
        </div>
        {stream ? null : earlier}
      </div>

      {!readOnly ? <section className={`thread-panel__composer${composerExpanded ? '' : ' is-collapsed'}`} aria-label="撰写探讨" onFocus={() => setComposerOpen(true)} ref={composerRef}>
        {replyTo ? <Banner closeIcon={null} fullMode={false} title={`正在回复 ${replyTo.author.name}`} type="info" description={<Button size="small" theme="borderless" onClick={() => setReplyTo(null)}>取消回复</Button>} /> : null}
        {editing ? <Banner closeIcon={null} fullMode={false} title="正在编辑评论" type="info" description={<Button size="small" theme="borderless" onClick={clearComposer}>取消编辑</Button>} /> : null}
        {mention ? <div className="thread-panel__mention-menu" id={`mention-list-${resource.id}`} role="listbox" aria-label="项目成员">
          <Typography.Text type="tertiary" size="small">项目成员 · 输入姓名筛选</Typography.Text>
          {membersQuery.isPending ? <Typography.Text type="tertiary">正在加载可提及成员…</Typography.Text> : null}
          {membersQuery.isError ? <Button onClick={() => void membersQuery.refetch()} theme="borderless">加载失败，重试</Button> : null}
          {!membersQuery.isPending && !membersQuery.isError && mentionMembers.length === 0 ? <Typography.Text type="tertiary">没有匹配的成员</Typography.Text> : null}
          {mentionMembers.map((person, index) => <button className={`thread-panel__mention-option${mentionIndex === index ? ' is-active' : ''}`} id={`mention-option-${person.id}`} key={person.id} role="option" aria-selected={mentionIndex === index} type="button" onMouseDown={event => event.preventDefault()} onClick={() => addMention(person)}>
            <Avatar size="extra-small" color="blue">{person.name.slice(0, 2)}</Avatar><span>{person.name}</span>
          </button>)}
        </div> : null}
        {formatToolsOpen ? <div className="thread-panel__composer-toolbar" aria-label="格式工具栏">
          <Button aria-label="加粗" icon={<IconBold />} size="small" theme="borderless" onMouseDown={event => event.preventDefault()} onClick={() => editorRef.current?.format('bold')} />
          <Button aria-label="斜体" icon={<IconItalic />} size="small" theme="borderless" onMouseDown={event => event.preventDefault()} onClick={() => editorRef.current?.format('italic')} />
          <Button aria-label="无序列表" icon={<IconList />} size="small" theme="borderless" onMouseDown={event => event.preventDefault()} onClick={() => editorRef.current?.format('bulletList')} />
          <Button aria-label="有序列表" icon={<IconOrderedList />} size="small" theme="borderless" onMouseDown={event => event.preventDefault()} onClick={() => editorRef.current?.format('orderedList')} />
          <Button aria-label="引用" icon={<IconQuote />} size="small" theme="borderless" onMouseDown={event => event.preventDefault()} onClick={() => editorRef.current?.format('blockquote')} />
          <Button aria-label="代码块" icon={<IconCode />} size="small" theme="borderless" onMouseDown={event => event.preventDefault()} onClick={() => editorRef.current?.format('codeBlock')} />
          <Popover trigger="click" position="topLeft" content={<div className="thread-panel__document-input">
            <Input aria-label="链接地址" placeholder="https://" value={linkUrl} onChange={setLinkUrl} />
            <Button size="small" onClick={() => {
              if (editorRef.current?.setLink(linkUrl.trim())) setLinkUrl('');
              else Toast.warning('请输入有效的 http 或 https 链接');
            }}>插入</Button>
          </div>}><Button aria-label="插入链接" icon={<IconLink />} size="small" theme="borderless" /></Popover>
        </div> : null}
        <EditorResourceRenderer.Provider value={renderDraftResource}><LiveMarkdownEditor
          ref={editorRef}
          markdown={markdown}
          disabled={writesBlocked || publish.isPending}
          mentionListId={mention ? `mention-list-${resource.id}` : undefined}
          activeMentionId={mention && mentionMembers[mentionIndex] ? `mention-option-${mentionMembers[mentionIndex].id}` : undefined}
          onChange={setMarkdown}
          onMention={updateMention}
          onKeyDown={handleComposerKeyDown}
          onFiles={files => void startUpload(files)}
          placeholder={replyTo ? `回复 ${replyTo.author.name}…` : '写评论，输入 @ 提及成员，可粘贴图片…'}
        /></EditorResourceRenderer.Provider>
        <div className="thread-panel__composer-footer">
          <div className="thread-panel__composer-entry-actions">
            <Button aria-label={formatToolsOpen ? '隐藏格式工具' : '显示格式工具'} aria-pressed={formatToolsOpen} disabled={writesBlocked || publish.isPending} icon={<IconText />} onClick={() => setFormatToolsOpen(current => !current)} size="small" theme="borderless" type="tertiary" />
            <Button aria-label="提及成员" disabled={writesBlocked || publish.isPending} icon={<IconAt />} size="small" theme="borderless" type="tertiary" onMouseDown={event => event.preventDefault()} onClick={() => editorRef.current?.mention()} />
            <Dropdown
              position="topLeft"
              render={<Dropdown.Menu>
                <Dropdown.Item icon={<IconFile />} onClick={() => fileInputRef.current?.click()}>上传附件</Dropdown.Item>
                <Dropdown.Item icon={<IconImage />} onClick={() => imageInputRef.current?.click()}>上传图片</Dropdown.Item>
              </Dropdown.Menu>}
              trigger="click"
            >
              <Button aria-label="添加附件或图片" disabled={writesBlocked || publish.isPending || !uploadsAvailable} icon={<IconPaperclip />} size="small" theme="borderless" title={uploadsAvailable ? undefined : '附件服务尚未配置'} type="tertiary" />
            </Dropdown>
            <Popover
              trigger="click"
              position="topLeft"
              content={<div className="thread-panel__document-input">
                <Input aria-label="飞书文档链接" placeholder="粘贴飞书文档或知识库链接" value={documentUrl} onChange={value => setDocumentUrl(value)} />
                <Button onClick={() => void addDocumentReference()} size="small" theme="outline">引用</Button>
              </div>}
            >
              <Button aria-label="引用飞书文档" disabled={writesBlocked || publish.isPending} icon={<IconLink />} size="small" theme="borderless" type="tertiary" />
            </Popover>
          </div>
          <div className="thread-panel__composer-actions">
            {composerDirty ? <Button disabled={writesBlocked || publish.isPending} onClick={clearComposer} size="small" theme="borderless" type="tertiary">清空</Button> : null}
            <span className="thread-panel__send-hint">⌘ / Ctrl + Enter</span>
            <Button aria-label={editing ? '保存修订' : replyTo ? '发布回复' : '发布评论'} disabled={writesBlocked || uploadsInProgress > 0 || !composerHasContent} icon={<IconSend />} loading={publish.isPending} onClick={() => publish.mutate()} theme="solid" />
          </div>
        </div>
        <input accept={fileAccept} className="thread-panel__file-input" multiple onChange={event => {
          void startUpload([...event.target.files ?? []]);
          event.target.value = '';
        }} ref={fileInputRef} type="file" />
        <input accept="image/png,image/jpeg,image/gif,image/webp" capture="environment" className="thread-panel__file-input" multiple onChange={event => {
          void startUpload([...event.target.files ?? []]);
          event.target.value = '';
        }} ref={imageInputRef} type="file" />
        <DraftAttachments attachments={listedDraftAttachments.filter(attachment => attachment.localOnly)} onDiscard={discardAttachment} onPreview={attachment => setPreview({ attachment, localUrl: draftAttachmentById.get(attachment.id)?.previewUrl })} onRetry={retryUpload} />
        {draftReferences.length > 0 ? <div className="thread-panel__reference-list">{draftReferences.map(reference => <DocumentReferenceCard key={reference.id} reference={reference} removable onRemove={() => {
          setDraftReferences(current => current.filter(item => item.id !== reference.id));
          editorRef.current?.removeResource({ ...documentResource, id: reference.id });
        }} />)}</div> : null}
        {composerError ? <Banner closeIcon={null} fullMode={false} title="无法发布" type="danger" description={composerError} /> : null}
      </section> : null}

      <Modal bodyStyle={modalBodyStyle} footer={previewAttachment?.state === 'ready' ? <div className="thread-panel__preview-actions">
        <Typography.Text type="tertiary" size="small">{formatBytes(previewAttachment.size)}</Typography.Text>
        <a className="thread-panel__preview-download" download={previewAttachment.name} href={preview?.localUrl ?? collaborationApi.downloadUrl(previewAttachment.id)}>{isImageAttachment(previewAttachment) ? '下载原图' : '下载附件'}</a>
      </div> : null} onCancel={() => setPreview(null)} title={previewAttachment?.name ?? '附件预览'} visible={Boolean(preview)} width={previewAttachment && officePreviewKind(previewAttachment) ? 'min(1100px, calc(100vw - 32px))' : 'min(920px, calc(100vw - 32px))'}>
        {previewAttachment ? <SafePreview attachment={previewAttachment} localUrl={preview?.localUrl} /> : null}
      </Modal>
      <Modal bodyStyle={modalBodyStyle} footer={null} onCancel={() => setRevisions(null)} title="评论修订记录" visible={Boolean(revisions)} width="min(760px, calc(100vw - 32px))">
        <div className="thread-panel__revision-list">{revisions?.map(revision => <Card key={revision.id}><Typography.Text size="small" type="tertiary">修订 {revision.revision} · {revision.author.name} · {formatDateTime(revision.createdAt)}</Typography.Text>{revision.content ? <MarkdownView markdown={revision.content.markdown} source={target} /> : null}</Card>)}</div>
      </Modal>
    </section>
  );
}

function CommentCard({
  source,
  canManage,
  comment,
  currentPersonId,
  onDelete,
  onEdit,
  onReply,
  onRevisions,
  onPreviewAttachment,
  readOnly,
  replyToName = null,
}: {
  source: ThreadTarget;
  canManage: boolean;
  comment: ThreadCommentView;
  currentPersonId: string;
  onDelete: (comment: ThreadCommentView) => void;
  onEdit: (comment: ThreadCommentView) => void;
  onReply: (comment: ThreadCommentView) => void;
  onRevisions: (comment: ThreadCommentView) => void;
  onPreviewAttachment: (id: string) => boolean;
  readOnly: boolean;
  /** Whose reply this one answers, when it answers a reply in the same topic and that reply is loaded. */
  replyToName?: string | null;
}) {
  const canEdit = !readOnly && comment.author.id === currentPersonId && !comment.deleted;
  const canDelete = !readOnly && (comment.author.id === currentPersonId || canManage) && !comment.deleted;
  const canReply = !readOnly;
  const canReadRevisions = comment.revision > 1 && (comment.author.id === currentPersonId || canManage);
  return <article className="thread-panel__comment" id={`thread-comment-${comment.id}`}>
    <Avatar size="small" color="blue">{comment.author.name.slice(0, 2).toUpperCase()}</Avatar>
    <div className="thread-panel__comment-body">
      <div className="thread-panel__comment-meta"><strong>{comment.author.name}</strong>{replyToName ? <Typography.Text size="small" type="tertiary">回复 {replyToName}</Typography.Text> : null}<Typography.Text size="small" type="tertiary">{formatDateTime(comment.createdAt)}</Typography.Text>{comment.revision > 1 ? <Tag color="grey" size="small">已编辑</Tag> : null}
        {!comment.deleted && (canReply || canEdit || canDelete || canReadRevisions) ? <Dropdown trigger="click" position="bottomRight" render={<Dropdown.Menu>
          {canReply ? <Dropdown.Item onClick={() => onReply(comment)}>回复</Dropdown.Item> : null}
          {canEdit ? <Dropdown.Item onClick={() => onEdit(comment)}>编辑</Dropdown.Item> : null}
          {canReadRevisions ? <Dropdown.Item onClick={() => void onRevisions(comment)}>修订记录</Dropdown.Item> : null}
          {canDelete ? <Dropdown.Item type="danger" onClick={() => onDelete(comment)}>删除</Dropdown.Item> : null}
        </Dropdown.Menu>}><Button className="thread-panel__comment-more" aria-label={`${comment.author.name}的评论操作`} icon={<IconMore />} size="small" theme="borderless" /></Dropdown> : null}
      </div>
      {comment.deleted ? <Typography.Text type="tertiary">此评论已删除；删除记录已保留。</Typography.Text> : comment.content ? <MarkdownView markdown={comment.content.markdown} source={source} onPreviewAttachment={onPreviewAttachment} /> : null}
    </div>
  </article>;
}

function commentExcerpt(comment: ThreadCommentView): string {
  if (!comment.content) return '此回复已删除';
  const text = markdownPlainText(comment.content.markdown).replace(/\s+/g, ' ').trim();
  return text ? `${text.slice(0, 72)}${text.length > 72 ? '…' : ''}` : '分享了资源';
}



function isImageAttachment(attachment: DraftAttachment): boolean {
  return attachment.previewable === 'image' || Boolean(attachment.previewUrl);
}

/** Office files open in the page once the server has checked them, or straight from the file while it is still a draft here. */
function officePreviewKind(attachment: DraftAttachment): OfficeKind | null {
  if (isOfficeKind(attachment.previewable)) return attachment.previewable;
  return attachment.file ? officeKindOfName(attachment.name) : null;
}


function DraftAttachments({ attachments, onDiscard, onPreview, onRetry }: {
  attachments: DraftAttachment[];
  onDiscard: (attachment: DraftAttachment) => Promise<void>;
  onPreview: (attachment: ThreadAttachmentView) => void;
  onRetry: (attachment: DraftAttachment) => Promise<void>;
}) {
  if (attachments.length === 0) return null;
  return <div className="thread-panel__draft-attachments">{attachments.map(attachment => <div className="thread-panel__draft-attachment" key={attachment.id}>
    <div><strong>{attachment.name}</strong><Typography.Text size="small" type="tertiary">{formatBytes(attachment.size)} · {attachmentStateLabel(attachment.state)}</Typography.Text>{attachment.failureReason ? <Typography.Text size="small" type="danger">{attachment.failureReason}</Typography.Text> : null}</div>
    {isImageAttachment(attachment) || attachment.previewable === 'pdf' || officePreviewKind(attachment) ? <Button size="small" theme="borderless" onClick={() => onPreview(attachment)}>预览</Button> : null}
    {attachment.state === 'failed' ? <Button size="small" theme="borderless" onClick={() => void onRetry(attachment)}>重试</Button> : null}
    <Button size="small" theme="borderless" onClick={() => void onDiscard(attachment)}>移除</Button>
  </div>)}</div>;
}

/** A draft attachment where it sits in the composer: thumbnail, name and state, with retry and remove at hand. */
function DraftAttachmentChip({ attachment, onDiscard, onPreview, onRetry }: {
  attachment: DraftAttachment;
  onDiscard: (attachment: DraftAttachment) => Promise<void>;
  onPreview: (attachment: ThreadAttachmentView) => void;
  onRetry: (attachment: DraftAttachment) => Promise<void>;
}) {
  const failed = attachment.state === 'failed' || attachment.state === 'rejected';
  const busy = attachment.state === 'pending' || attachment.state === 'scanning';
  return <span className={`thread-panel__draft-chip${failed ? ' is-failed' : ''}`} title={attachment.failureReason ?? attachment.name}>
    {attachment.previewUrl ? <img alt="" className="thread-panel__draft-chip-thumb" src={attachment.previewUrl} /> : <IconPaperclip size="small" />}
    <button className="thread-panel__draft-chip-name" onClick={() => onPreview(attachment)} type="button">{attachment.name}</button>
    <span className="thread-panel__draft-chip-state">{failed ? attachment.failureReason ?? '上传失败' : busy ? '上传中…' : formatBytes(attachment.size)}</span>
    {failed && attachment.state === 'failed' ? <button className="thread-panel__draft-chip-action" onClick={() => void onRetry(attachment)} type="button">重试</button> : null}
    <button aria-label={`移除 ${attachment.name}`} className="thread-panel__draft-chip-action" onClick={() => void onDiscard(attachment)} type="button">✕</button>
  </span>;
}

function DocumentReferenceCard({ reference, removable, onRemove }: { reference: DocumentReferenceView; removable?: boolean; onRemove?: () => void }) {
  return <span className="thread-panel__document-reference">
    <FeishuDocumentCard reference={reference} />
    {removable ? <Button size="small" theme="borderless" onClick={onRemove}>移除</Button> : null}
  </span>;
}

function SafePreview({ attachment, localUrl }: { attachment: DraftAttachment; localUrl?: string }) {
  const source = localUrl ?? collaborationApi.previewUrl(attachment.id);
  const officeKind = officePreviewKind(attachment);
  if (officeKind) return <OfficePreview kind={officeKind} source={attachment.file ?? collaborationApi.downloadUrl(attachment.id)} />;
  if (attachment.previewable === 'image' || localUrl) return <img alt={attachment.name} className="thread-panel__preview-image" src={source} />;
  if (attachment.previewable === 'pdf') return <iframe className="thread-panel__preview-pdf" sandbox="" src={source} title={attachment.name} />;
  return <Banner closeIcon={null} description="此附件只支持鉴权下载，不会以内联方式执行。" title="无法安全预览" type="info" />;
}


function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function attachmentStateLabel(state: ThreadAttachmentView['state']): string {
  const labels: Record<ThreadAttachmentView['state'], string> = {
    pending: '等待上传',
    scanning: '正在上传和安全检查',
    ready: '已就绪',
    rejected: '安全检查已拒绝',
    failed: '上传失败',
  };
  return labels[state];
}

function documentKindLabel(kind: DocumentReferenceView['kind']): string {
  const labels: Record<DocumentReferenceView['kind'], string> = {
    docx: '飞书文档',
    wiki: '飞书知识库',
    sheet: '飞书表格',
    bitable: '飞书多维表格',
    unknown: '飞书链接',
  };
  return labels[kind];
}

