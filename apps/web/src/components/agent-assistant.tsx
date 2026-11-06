import { useEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEvent, ComponentProps, DragEvent, ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  AIChatDialogue,
  AIChatInput,
  Avatar,
  Banner,
  Button,
  Input,
  Modal,
  Select,
  Sidebar,
  Tag,
  Toast,
} from '@douyinfe/semi-ui';
import {
  IconAlertCircle,
  IconAIBellLevel2,
  IconAIEditLevel2,
  IconAISearchLevel2,
  IconAIStrokedLevel3,
  IconArrowRight,
  IconArrowUp,
  IconHistory,
  IconImage,
  IconInfoCircle,
  IconSearch,
  IconPlus,
  IconStop,
} from '@douyinfe/semi-icons';
import type {
  AssistantArtifactView,
  AssistantCompactionView,
  AssistantImageInput,
  AssistantModelView,
  AssistantRunInputView,
  AssistantScope,
  AssistantScopeInput,
  AssistantSessionDetailView,
  AssistantSessionView,
  ProposalView,
  RunEventView,
  RunStatus,
  RunView,
} from '@yfp/contracts';
import { api, isApiClientError } from '@/lib/api';
import { assistantApi } from '@/lib/assistant-api';
import { formatDateTime, runStatusLabel } from '@/lib/format';
import { modalBodyStyle } from '@/lib/form';
import { AgentActivityList, LatestAgentAction } from '@/components/agent-activity';
import { activityQueryKey } from '@/lib/activity-api';
import { moduleAvailable, moduleEpoch, useWorkCommandEpoch, useWorkspace } from '@/components/workspace';
import { usePanelDraft } from '@/components/workspace-panel';
import { invalidateWorkData } from '@/components/work-view';
import { AgentWorkContext } from '@/components/agent-work-context';
import { AgentManagement } from '@/components/agent-management';
import {
  isPersonalScope,
  isReportsRef,
  isWorkProjectRef,
  isWorkProposalRef,
  reportsTeamScopeData,
  scopeHasInstalledCapabilities,
  scopesEqual,
  workProjectScopeData,
} from '@/lib/assistant-scope';
import './agent-assistant.css';

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_COUNT = 4;
const MAX_TOTAL_IMAGE_BYTES = 12 * 1024 * 1024;
const imageMimeTypes: Record<AssistantImageInput['mimeType'], true> = {
  'image/gif': true,
  'image/jpeg': true,
  'image/png': true,
  'image/webp': true,
};

const runStatusColor = {
  cancelled: 'grey',
  failed: 'red',
  queued: 'blue',
  running: 'blue',
  succeeded: 'green',
} as const satisfies Record<RunStatus, string>;

const dialogueRoleConfig = {
  assistant: { color: 'violet', name: 'Agent' },
  user: { color: 'blue', name: '你' },
};

const dialogueRenderConfig: ComponentProps<typeof AIChatDialogue>['dialogueRenderConfig'] = {
  renderDialogueAvatar: ({ message, defaultAvatar }) => message?.role === 'assistant'
    ? <Avatar className="agent-assistant-avatar" size="small" shape="square"><IconAIStrokedLevel3 /></Avatar>
    : defaultAvatar,
  renderDialogueAction: ({ message, defaultActionsObj }) => message?.role === 'assistant'
    && message.status === 'completed' ? defaultActionsObj?.copyNode : null,
};

type AssistantSuggestion = {
  description: string;
  prompt: string;
  title: string;
};

const suggestionIcons = [IconAISearchLevel2, IconAIEditLevel2, IconAIBellLevel2];

export type AgentSuggestedScope = {
  label: string;
  scope: AssistantScopeInput;
};

export type AgentAssistantProps = {
  open: boolean;
  suggestedScope: AgentSuggestedScope | null;
  presentation?: 'panel' | 'workspace';
  initialSessionId?: string | null;
  onSessionChange?: (sessionId: string | null) => void;
  workspaceToolbar?: ReactNode;
};

type DraftImage = AssistantImageInput & {
  bytes: number;
  id: string;
};

type PendingMessage = {
  clientMessageId: string;
  content: string;
  draftRevision: number;
  images: AssistantImageInput[];
  modelId: string;
  expectedModuleEpochs?: Record<string, number>;
  workAuthorizationEpoch: number;
};

type SessionCreation = {
  originSessionId: string | null;
  pendingMessage?: PendingMessage;
  scope: AssistantScopeInput;
  title: string;
};
type PendingRunInput = {
  content: string;
  kind: AssistantRunInputView['kind'];
  runId: string;
};


export function AgentAssistant({ open, suggestedScope, presentation = 'panel', initialSessionId = null, onSessionChange, workspaceToolbar }: AgentAssistantProps) {
  const { refreshSession, session: workspaceSession, workAuthorizationEpoch } = useWorkspace();
  const queryClient = useQueryClient();
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(initialSessionId);
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [draftImages, setDraftImages] = useState<DraftImage[]>([]);
  const [draftClientMessageId, setDraftClientMessageId] = useState<string | null>(null);
  const [draftResetKey, setDraftResetKey] = useState(0);
  const [draftWorkAuthorizationEpoch, setDraftWorkAuthorizationEpoch] = useState(workAuthorizationEpoch);
  const [draftReportsEpoch, setDraftReportsEpoch] = useState<number | null>(null);
  const [draftWorkEpoch, setDraftWorkEpoch] = useState<number | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [runEvents, setRunEvents] = useState<Record<string, RunEventView>>({});
  const [streamErrors, setStreamErrors] = useState<Record<string, string>>({});
  const [compaction, setCompaction] = useState<AssistantCompactionView | null>(null);
  const [runInputs, setRunInputs] = useState<Record<string, AssistantRunInputView>>({});
  const [runInputErrors, setRunInputErrors] = useState<Record<string, string>>({});
  const draftRef = useRef('');
  const draftImagesRef = useRef<DraftImage[]>([]);
  const draftRevisionRef = useRef(0);
  const selectedSessionIdRef = useRef<string | null>(initialSessionId);
  const reportsEpochRef = useRef(moduleEpoch(workspaceSession, "reports"));
  const reportsAvailableRef = useRef(moduleAvailable(workspaceSession, "reports"));
  const workEpochRef = useRef(moduleEpoch(workspaceSession, "work"));
  const workAvailableRef = useRef(moduleAvailable(workspaceSession, "work"));
  const workAuthorizationEpochRef = useRef(workAuthorizationEpoch);
  const draftReportsEpochRef = useRef<number | null>(null);
  const draftWorkEpochRef = useRef<number | null>(null);
  usePanelDraft(`${presentation}-agent-input`, Boolean(draft.trim()) || draftImages.length > 0, 'agent');
  const capabilitiesQuery = useQuery({
    queryKey: ['assistant', 'capabilities'],
    queryFn: assistantApi.capabilities,
    enabled: open,
  });

  const modelsQuery = useQuery({
    queryKey: ['assistant', 'models'],
    queryFn: assistantApi.models,
    enabled: open,
  });
  const sessionsQuery = useQuery({
    queryKey: ['assistant', 'sessions'],
    queryFn: assistantApi.sessions,
    enabled: open,
  });
  const selectedSessionQuery = useQuery({
    queryKey: ['assistant', 'session', selectedSessionId],
    queryFn: () => assistantApi.session(selectedSessionId as string),
    enabled: open && Boolean(selectedSessionId),
    refetchInterval: query => query.state.data?.runs.some(isPendingRun) ? 2_000 : false,
  });
  const runsQuery = useQuery({
    queryKey: ['assistant', 'runs'],
    queryFn: assistantApi.runs,
    enabled: open,
    refetchInterval: query => query.state.data?.some(isPendingRun) ? 2_000 : false,
  });
  const detail = selectedSessionQuery.data?.id === selectedSessionId
    ? selectedSessionQuery.data
    : undefined;
  const models = modelsQuery.data ?? [];
  const selectedModel = models.find(model => model.id === selectedModelId);
  const executionScope = detail?.scope ?? suggestedScope?.scope ?? null;
  const reportsAvailable = moduleAvailable(workspaceSession, "reports");
  const reportsExecutionDisabled = Boolean(reportsTeamScopeData(executionScope)) && !reportsAvailable;
  const executionAvailable = !reportsExecutionDisabled && scopeHasInstalledCapabilities(capabilitiesQuery.data, executionScope);
  const reportsEpoch = moduleEpoch(workspaceSession, "reports");
  const workEpoch = moduleEpoch(workspaceSession, "work");
  const workAvailable = moduleAvailable(workspaceSession, "work");
  reportsEpochRef.current = reportsEpoch;
  reportsAvailableRef.current = reportsAvailable;
  workEpochRef.current = workEpoch;
  workAvailableRef.current = workAvailable;
  workAuthorizationEpochRef.current = workAuthorizationEpoch;
  const draftHasContent = Boolean(draft.trim()) || draftImages.length > 0;
  const draftReportsStale = draftHasContent && draftReportsEpoch !== null && draftReportsEpoch !== reportsEpoch;
  const draftWorkEpochStale = draftHasContent && draftWorkEpoch !== null && (!workAvailable || draftWorkEpoch !== workEpoch);
  const draftWorkStale = draftHasContent && draftWorkAuthorizationEpoch !== workAuthorizationEpoch;
  const draftStale = draftReportsStale || draftWorkEpochStale || draftWorkStale;

  useEffect(() => {
    if (!modelsQuery.data) return;
    const defaultModelId = modelsQuery.data.find(model => model.isDefault)?.id ?? null;
    if (detail) {
      setSelectedModelId(detail.modelId ?? defaultModelId);
      return;
    }
    setSelectedModelId(current => current ?? defaultModelId);
  }, [detail?.id, detail?.modelId, modelsQuery.data]);

  function selectSession(sessionId: string | null) {
    selectedSessionIdRef.current = sessionId;
    setSelectedSessionId(sessionId);
    onSessionChange?.(sessionId);
  }

  function markDraftChanged() {
    draftRevisionRef.current += 1;
    setDraftClientMessageId(null);
  }

  function clearSubmittedDraft() {
    draftRef.current = '';
    draftImagesRef.current = [];
    draftReportsEpochRef.current = null;
    draftWorkEpochRef.current = null;
    setDraft('');
    setDraftImages([]);
    setDraftClientMessageId(null);
    setDraftReportsEpoch(null);
    setDraftWorkEpoch(null);
    setDraftResetKey(value => value + 1);
    setDraftWorkAuthorizationEpoch(workAuthorizationEpochRef.current);
  }

  const sendMessage = useMutation({
    mutationFn: ({ sessionId, scopeVersion, content, clientMessageId, draftRevision, images, modelId, expectedModuleEpochs, workAuthorizationEpoch: _workAuthorizationEpoch }: PendingMessage & {
      originSessionId: string | null;
      scopeVersion: number;
      sessionId: string;
    }) => assistantApi.sendMessage(sessionId, workspaceSession.csrfToken, {
      content,
      clientMessageId,
      expectedScopeVersion: scopeVersion,
      expectedModuleEpochs,
      images,
      modelId,
    }),
    onSuccess: (submitted, input) => {
      const stillInOriginSession = selectedSessionIdRef.current === input.sessionId;
      if (stillInOriginSession && draftRevisionRef.current === input.draftRevision) clearSubmittedDraft();
      if (stillInOriginSession || selectedSessionIdRef.current === input.originSessionId) selectSession(submitted.session.id);
      setFormError(null);
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'sessions'] });
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'session', submitted.session.id] });
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'runs'] });
    },
    onError: error => {
      if (isApiClientError(error) && error.code === "MODULE_EPOCH_CHANGED") void refreshSession();
      setFormError(error instanceof Error ? error.message : '无法发送助手请求');
    },
  });
  const createSession = useMutation({
    mutationFn: ({ scope, title }: SessionCreation) => assistantApi.createSession(workspaceSession.csrfToken, {
      title,
      scope,
    }),
    onSuccess: (created, input) => {
      if (selectedSessionIdRef.current === input.originSessionId) selectSession(created.id);
      setFormError(null);
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'sessions'] });
      if (input.pendingMessage) {
        const expectedReportsEpoch = input.pendingMessage.expectedModuleEpochs?.reports;
        if (expectedReportsEpoch !== undefined && expectedReportsEpoch !== reportsEpochRef.current) {
          setFormError("工作报告能力已在新建会话期间变更。你的本地输入已保留，未自动发送；请在确认当前范围后手动发送或放弃它。");
          return;
        }
        const expectedWorkEpoch = input.pendingMessage.expectedModuleEpochs?.work;
        if (expectedWorkEpoch !== undefined && (!workAvailableRef.current || expectedWorkEpoch !== workEpochRef.current)) {
          setFormError("Work 能力已在新建会话期间变更。你的本地输入已保留，未自动发送；请在确认当前范围后手动发送或放弃它。");
          return;
        }
        if (input.pendingMessage.workAuthorizationEpoch !== workAuthorizationEpochRef.current) {
          setFormError("Work 访问范围已在新建会话期间变更。你的本地输入已保留，未自动发送；请确认当前范围后放弃并重新输入。");
          return;
        }
        sendMessage.mutate({
          sessionId: created.id,
          scopeVersion: created.scopeVersion,
          originSessionId: input.originSessionId,
          ...input.pendingMessage,
        });
      }
    },
    onError: error => setFormError(error instanceof Error ? error.message : '无法新建助手会话'),
  });
  const cancelRun = useMutation({
    mutationFn: (runId: string) => assistantApi.cancelRun(runId, workspaceSession.csrfToken),
    onSuccess: run => {
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'session', selectedSessionId] });
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'runs'] });
      Toast.success({ content: `已请求取消运行 ${run.id.slice(0, 8)}`, stack: true });
    },
    onError: error => Toast.error({ content: error instanceof Error ? error.message : '取消运行失败', stack: true }),
  });
  const submitRunInput = useMutation({
    mutationFn: ({ runId, kind, content }: PendingRunInput) => assistantApi.addRunInput(runId, workspaceSession.csrfToken, {
      clientMessageId: crypto.randomUUID(),
      content,
      kind,
    }),
    onSuccess: input => {
      setRunInputs(previous => ({ ...previous, [input.runId]: input }));
      setRunInputErrors(previous => {
        const { [input.runId]: _error, ...remaining } = previous;
        return remaining;
      });
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'session', selectedSessionId] });
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'runs'] });
    },
    onError: (error, input) => setRunInputErrors(previous => ({ ...previous, [input.runId]: errorMessage(error, '无法提交运行输入') })),
  });
  const compactSession = useMutation({
    mutationFn: (sessionId: string) => assistantApi.compactSession(sessionId, workspaceSession.csrfToken),
    onSuccess: compacted => {
      setCompaction(compacted);
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'session', compacted.sessionId] });
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'sessions'] });
      Toast.success({ content: `已压缩 ${compacted.sourceMessageCount} 条消息；摘要使用 ${compacted.tokenCount} tokens。`, stack: true });
    },
    onError: error => Toast.error({ content: errorMessage(error, '无法压缩会话上下文'), stack: true }),
  });

  const activeRunKey = detail?.runs
    .filter(isPendingRun)
    .map(run => run.id)
    .sort()
    .join(',') ?? '';

  useEffect(() => {
    if (!open || !selectedSessionId || !activeRunKey) return;
    const sources = activeRunKey.split(',').map(runId => {
      const source = new EventSource(assistantApi.runEventsUrl(runId), { withCredentials: true });
      source.addEventListener('snapshot', event => {
        const run = parseStreamRun((event as MessageEvent<string>).data);
        if (run && !isPendingRun(run)) {
          source.close();
          void queryClient.invalidateQueries({ queryKey: activityQueryKey });
        }
        void queryClient.invalidateQueries({ queryKey: ['assistant', 'session', selectedSessionId] });
        void queryClient.invalidateQueries({ queryKey: ['assistant', 'runs'] });
      });
      source.addEventListener('event', event => {
        const runEvent = parseRunEvent((event as MessageEvent<string>).data);
        if (!runEvent) return;
        setRunEvents(previous => ({ ...previous, [runId]: runEvent }));
        if (isTerminalEvent(runEvent)) source.close();
        if (runEvent.type === 'command' || runEvent.type === 'command_pending' || isTerminalEvent(runEvent)) void queryClient.invalidateQueries({ queryKey: activityQueryKey });
        void queryClient.invalidateQueries({ queryKey: ['assistant', 'session', selectedSessionId] });
        void queryClient.invalidateQueries({ queryKey: ['assistant', 'runs'] });
      });
      source.addEventListener('error', event => {
        const message = parseStreamError((event as MessageEvent<string>).data);
        if (!message) return;
        setStreamErrors(previous => ({ ...previous, [runId]: message }));
        source.close();
      });
      return source;
    });
    return () => sources.forEach(source => source.close());
  }, [activeRunKey, open, queryClient, selectedSessionId]);

  const completedRuns = detail?.runs.filter(run => !isPendingRun(run)) ?? [];
  const completedRunKey = completedRuns.map(run => [
    run.id,
    run.status,
    run.target ? `${run.target.owner}:${run.target.type}:${run.target.id}:${run.target.contractVersion}` : '',
    run.artifacts.map(artifact => `${artifact.reference.owner}:${artifact.reference.type}:${artifact.reference.id}:${artifact.reference.contractVersion}`).join(','),
  ].join(':')).join('|');
  const completedWorkTargetIds = [...new Set(completedRuns.flatMap(run => isWorkProjectRef(run.target) ? [run.target.id] : []))];
  const completedWorkTargetKey = completedWorkTargetIds.join(',');
  const completedProposalArtifacts = completedRuns.some(run => run.artifacts.some(artifact => isWorkProposalRef(artifact.reference)));
  const completedReportsArtifacts = completedRuns.some(run => run.artifacts.some(artifact => isReportsRef(artifact.reference)));
  useEffect(() => {
    if (!open || !completedRunKey) return;
    void queryClient.invalidateQueries({ queryKey: ['agent-work-context'] });
    if (completedReportsArtifacts) void queryClient.invalidateQueries({ queryKey: ['reports'] });
    if (completedProposalArtifacts) void queryClient.invalidateQueries({ queryKey: ['proposals'] });
    for (const projectId of completedWorkTargetIds) invalidateWorkData(queryClient, projectId);
  }, [completedProposalArtifacts, completedReportsArtifacts, completedRunKey, completedWorkTargetKey, open, queryClient]);

  function updateDraft(value: string) {
    const wasEmpty = !draftRef.current.trim() && draftImagesRef.current.length === 0;
    if (draftRef.current !== value) markDraftChanged();
    draftRef.current = value;
    setDraft(value);
    if (wasEmpty && (value.trim() || draftImagesRef.current.length > 0)) {
      const capturedReportsEpoch = reportsAvailableRef.current ? reportsEpochRef.current : null;
      const capturedWorkEpoch = workAvailableRef.current ? workEpochRef.current : null;
      draftReportsEpochRef.current = capturedReportsEpoch;
      draftWorkEpochRef.current = capturedWorkEpoch;
      setDraftReportsEpoch(capturedReportsEpoch);
      setDraftWorkEpoch(capturedWorkEpoch);
      setDraftWorkAuthorizationEpoch(workAuthorizationEpochRef.current);
    }
    if (formError) setFormError(null);
  }

  async function addDraftImages(files: File[]) {
    const originatingWorkAuthorizationEpoch = workAuthorizationEpochRef.current;
    const originatingReportsEpoch = reportsAvailableRef.current ? reportsEpochRef.current : null;
    if (!selectedModel) {
      setFormError(modelsQuery.isError ? '无法确认可用模型，请先重试加载模型列表。' : '请先选择可用模型后再添加图片。');
      return;
    }
    if (!selectedModel.supportsImages) {
      setFormError(`“${selectedModel.name}”不支持图片输入；请改选支持图片的模型，或只发送文字。`);
      return;
    }

    const next = [...draftImagesRef.current];
    let totalBytes = next.reduce((total, image) => total + image.bytes, 0);
    const failures: string[] = [];
    for (const file of files) {
      const mimeType = file.type as AssistantImageInput['mimeType'];
      if (!imageMimeTypes[mimeType]) {
        failures.push(`${file.name || '该文件'} 不是支持的图片格式。`);
        continue;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        failures.push(`${file.name || '该图片'} 超过 4 MiB。`);
        continue;
      }
      if (next.length >= MAX_IMAGE_COUNT) {
        failures.push(`每条消息最多添加 ${MAX_IMAGE_COUNT} 张图片。`);
        break;
      }
      if (totalBytes + file.size > MAX_TOTAL_IMAGE_BYTES) {
        failures.push('图片总大小不能超过 12 MiB。');
        continue;
      }
      try {
        const data = await fileToBase64(file);
        next.push({
          data,
          bytes: file.size,
          id: crypto.randomUUID(),
          mimeType,
          name: file.name.trim().slice(0, 255) || 'pasted-image',
        });
        totalBytes += file.size;
      } catch {
        failures.push(`${file.name || '该图片'} 无法读取。`);
      }
    }
    if (next.length !== draftImagesRef.current.length) {
      const wasEmpty = !draftRef.current.trim() && draftImagesRef.current.length === 0;
      draftImagesRef.current = next;
      setDraftImages(next);
      if (wasEmpty) {
        draftReportsEpochRef.current = originatingReportsEpoch;
        setDraftReportsEpoch(originatingReportsEpoch);
        const originatingWorkEpoch = workAvailableRef.current ? workEpochRef.current : null;
        draftWorkEpochRef.current = originatingWorkEpoch;
        setDraftWorkEpoch(originatingWorkEpoch);
        setDraftWorkAuthorizationEpoch(originatingWorkAuthorizationEpoch);
      }
      markDraftChanged();
    }
    if (failures.length > 0) setFormError(failures.join(' '));
    else if (formError) setFormError(null);
  }

  function removeDraftImage(imageId: string) {
    const next = draftImagesRef.current.filter(image => image.id !== imageId);
    if (next.length === draftImagesRef.current.length) return;
    draftImagesRef.current = next;
    setDraftImages(next);
    markDraftChanged();
    if (formError) setFormError(null);
  }

  function updateSelectedModel(modelId: string | null) {
    const nextModel = models.find(model => model.id === modelId);
    if (nextModel && !nextModel.supportsImages && detail?.messages.some(message => message.images.length > 0)) {
      setFormError(`当前会话包含已发送图片，不能切换到不支持图片输入的“${nextModel.name}”。`);
      return;
    }
    if (modelId !== selectedModelId) markDraftChanged();
    setSelectedModelId(modelId);
    if (formError) setFormError(null);
  }
  function reportsExecutionStopped(scope: AssistantScope | AssistantScopeInput | null): boolean {
    return Boolean(reportsTeamScopeData(scope)) && !reportsAvailable;
  }

  function requireExecutionCapability(scope: AssistantScope | AssistantScopeInput | null): boolean {
    if (reportsExecutionStopped(scope)) {
      setFormError("工作报告当前已停用。你的本地 Agent 输入没有提交，也不会在重新启用后自动发送。");
      return false;
    }
    if (capabilitiesQuery.isPending) {
      setFormError('正在确认当前范围可用的助手能力，请稍后再试。');
      return false;
    }
    if (capabilitiesQuery.isError) {
      setFormError('无法确认已部署的助手能力；为保护固定范围，暂不执行。');
      return false;
    }
    if (!scopeHasInstalledCapabilities(capabilitiesQuery.data, scope)) {
      setFormError('当前范围没有可用的助手能力。会话、历史和设置仍可使用。');
      return false;
    }
    return true;
  }

  function cancelRunForScope(runId: string) {
    const run = detail?.runs.find(candidate => candidate.id === runId) ?? runsQuery.data?.find(candidate => candidate.id === runId);
    if (run && reportsExecutionStopped(run.scope)) {
      setFormError("工作报告已停用；不能更改此报告范围运行。会话与历史仍可查看。");
      return;
    }
    cancelRun.mutate(runId);
  }


  function createNewSession() {
    if (!suggestedScope) {
      setFormError('当前页面没有可用于新建会话的项目或工作项范围。');
      return;
    }
    if (!requireExecutionCapability(suggestedScope.scope)) return;
    createSession.mutate({
      originSessionId: selectedSessionIdRef.current,
      scope: suggestedScope.scope,
      title: sessionTitleFor(suggestedScope),
    });
  }

  function submitMessage() {
    if (draftStale) {
      setFormError("Reports 能力或 Work 访问范围已变更。当前 Agent 输入仍保留且不会发送；请明确放弃后按当前范围重新输入。");
      return;
    }
    const content = draft.trim();
    const current = detail;
    if (modelsQuery.isPending) {
      setFormError('正在加载可用模型，请稍后再试。');
      return;
    }
    if (modelsQuery.isError) {
      setFormError('无法加载可用模型，请重试后再发送。');
      return;
    }
    if (!selectedModelId || !selectedModel) {
      setFormError('请选择一个仍可用的模型配置。');
      return;
    }
    if (draftImagesRef.current.length > 0 && !selectedModel.supportsImages) {
      setFormError(`“${selectedModel.name}”不支持图片输入；图片草稿已保留。`);
      return;
    }
    if (!content && draftImagesRef.current.length === 0) {
      setFormError('请输入问题或添加图片。');
      return;
    }
    if (content.length > 8_000) {
      setFormError('单条消息不能超过 8000 个字符。');
      return;
    }
    if (sendMessage.isPending || createSession.isPending) return;
    if (selectedSessionId && (!current || selectedSessionQuery.isError)) {
      setFormError('请先恢复所选会话；如需使用当前页面范围，请显式开始新对话。');
      return;
    }
    if (!requireExecutionCapability(current?.scope ?? suggestedScope?.scope ?? null)) return;

    const clientMessageId = draftClientMessageId ?? crypto.randomUUID();
    const expectedModuleEpochs = {
      ...(draftReportsEpochRef.current === null ? {} : { reports: draftReportsEpochRef.current }),
      ...(draftWorkEpochRef.current === null ? {} : { work: draftWorkEpochRef.current }),
    };
    const pendingMessage: PendingMessage = {
      clientMessageId,
      content,
      draftRevision: draftRevisionRef.current,
      expectedModuleEpochs: Object.keys(expectedModuleEpochs).length === 0 ? undefined : expectedModuleEpochs,
      images: draftImagesRef.current.map(({ bytes: _bytes, id: _id, ...image }) => image),
      modelId: selectedModelId,
      workAuthorizationEpoch: draftWorkAuthorizationEpoch,
    };
    setDraftClientMessageId(clientMessageId);
    setFormError(null);
    if (current) {
      sendMessage.mutate({
        sessionId: current.id,
        scopeVersion: current.scopeVersion,
        originSessionId: selectedSessionIdRef.current,
        ...pendingMessage,
      });
      return;
    }
    if (!suggestedScope) {
      setFormError('请选择已有会话，或从有项目范围的页面开始新对话。');
      return;
    }
    createSession.mutate({
      originSessionId: selectedSessionIdRef.current,
      pendingMessage,
      scope: suggestedScope.scope,
      title: content ? content.slice(0, 60) : sessionTitleFor(suggestedScope),
    });
  }


  return <AssistantPanel
    cancelPending={cancelRun.isPending}
    createPending={createSession.isPending}
    detail={detail}
    detailError={selectedSessionQuery.isError ? selectedSessionQuery.error : null}
    compaction={compaction?.sessionId === detail?.id ? compaction : null}
    compactPending={compactSession.isPending}
    detailLoading={Boolean(selectedSessionId) && selectedSessionQuery.isPending}
    draft={draft}
    draftImages={draftImages}
    draftResetKey={draftResetKey}
    draftStale={draftStale}
    reportsAvailable={reportsAvailable}
    reportsExecutionDisabled={reportsExecutionDisabled}
    formError={formError}
    capabilitiesError={capabilitiesQuery.isError ? capabilitiesQuery.error : null}
    capabilitiesLoading={capabilitiesQuery.isPending}
    executionAvailable={executionAvailable}
    models={models}
    modelsError={modelsQuery.isError ? modelsQuery.error : null}
    modelsLoading={modelsQuery.isPending}
    open={open}
    presentation={presentation}
    workspaceToolbar={workspaceToolbar}
    onAddImages={addDraftImages}
    onCancelRun={cancelRunForScope}
    onCompactSession={() => {
      if (!detail) return;
      if (reportsExecutionStopped(detail.scope)) {
        setFormError("工作报告已停用；不能更改此报告范围会话。会话与历史仍可查看。");
        return;
      }
      compactSession.mutate(detail.id);
    }}
    onCreate={createNewSession}
    onDiscardDraft={() => { clearSubmittedDraft(); setFormError(null); }}
    onDraftChange={updateDraft}
    onModelChange={updateSelectedModel}
    onNewSession={() => {
      selectSession(null);
      setFormError(null);
    }}
    onRemoveImage={removeDraftImage}
    onRetryDetail={() => void selectedSessionQuery.refetch()}
    onRetryModels={() => void modelsQuery.refetch()}
    onSelectSession={id => {
      selectSession(id);
      setFormError(null);
    }}
    onSend={submitMessage}
    onSubmitRunInput={({ runId, kind, content }) => {
      const trimmed = content.trim();
      if (!trimmed) {
        setRunInputErrors(previous => ({ ...previous, [runId]: '请输入要发送给运行的内容。' }));
        return;
      }
      if (!requireExecutionCapability(detail?.scope ?? null)) {
        setRunInputErrors(previous => ({ ...previous, [runId]: '当前范围已停止执行；本地输入未提交。' }));
        return;
      }
      setRunInputErrors(previous => {
        const { [runId]: _error, ...remaining } = previous;
        return remaining;
      });
      submitRunInput.mutate({ runId, kind, content: trimmed });
    }}
    runEvents={runEvents}
    runs={runsQuery.data ?? []}
    runsError={runsQuery.isError ? runsQuery.error : null}
    runsLoading={runsQuery.isPending}
    selectedModel={selectedModel}
    selectedModelId={selectedModelId}
    selectedSessionId={selectedSessionId}
    sendPending={sendMessage.isPending || createSession.isPending}
    sessions={sessionsQuery.data ?? []}
    runInputErrors={runInputErrors}
    runInputPending={submitRunInput.isPending}
    runInputs={runInputs}
    sessionsError={sessionsQuery.isError ? sessionsQuery.error : null}
    sessionsLoading={sessionsQuery.isPending}
    streamErrors={streamErrors}
    suggestedScope={suggestedScope}
    workspaceCsrfToken={workspaceSession.csrfToken}
    workspaceIsAdmin={workspaceSession.isAdmin}
  />;
}

type AssistantPanelProps = {
  cancelPending: boolean;
  capabilitiesError: unknown;
  capabilitiesLoading: boolean;
  compaction: AssistantCompactionView | null;
  compactPending: boolean;
  createPending: boolean;
  detail: AssistantSessionDetailView | undefined;
  reportsAvailable: boolean;
  reportsExecutionDisabled: boolean;
  detailError: unknown;
  detailLoading: boolean;
  draft: string;
  draftImages: DraftImage[];
  draftResetKey: number;
  draftStale: boolean;
  formError: string | null;
  executionAvailable: boolean;
  models: AssistantModelView[];
  modelsError: unknown;
  modelsLoading: boolean;
  open: boolean;
  presentation: 'panel' | 'workspace';
  workspaceToolbar?: ReactNode;
  onAddImages: (files: File[]) => void;
  onCancelRun: (runId: string) => void;
  onCompactSession: () => void;
  onCreate: () => void;
  onDiscardDraft: () => void;
  onDraftChange: (value: string) => void;
  onModelChange: (modelId: string | null) => void;
  onNewSession: () => void;
  onRemoveImage: (imageId: string) => void;
  onRetryDetail: () => void;
  onRetryModels: () => void;
  onSelectSession: (id: string) => void;
  onSend: () => void;
  onSubmitRunInput: (input: PendingRunInput) => void;
  runEvents: Record<string, RunEventView>;
  runInputErrors: Record<string, string>;
  runInputPending: boolean;
  runInputs: Record<string, AssistantRunInputView>;
  runs: RunView[];
  runsError: unknown;
  runsLoading: boolean;
  selectedModel: AssistantModelView | undefined;
  selectedModelId: string | null;
  selectedSessionId: string | null;
  sendPending: boolean;
  sessions: AssistantSessionView[];
  sessionsError: unknown;
  sessionsLoading: boolean;
  streamErrors: Record<string, string>;
  suggestedScope: AgentSuggestedScope | null;
  workspaceCsrfToken: string;
  workspaceIsAdmin: boolean;
};

function AssistantPanel({
  cancelPending,
  capabilitiesError,
  capabilitiesLoading,
  compaction,
  compactPending,
  createPending,
  detail,
  reportsAvailable,
  reportsExecutionDisabled,
  detailError,
  detailLoading,
  draft,
  draftImages,
  draftResetKey,
  draftStale,
  formError,
  executionAvailable,
  models,
  modelsError,
  modelsLoading,
  open,
  presentation,
  workspaceToolbar,
  onAddImages,
  onCancelRun,
  onCompactSession,
  onCreate,
  onDiscardDraft,
  onDraftChange,
  onModelChange,
  onNewSession,
  onRemoveImage,
  onRetryDetail,
  onRetryModels,
  onSelectSession,
  onSend,
  onSubmitRunInput,
  runEvents,
  runInputErrors,
  runInputPending,
  runInputs,
  runs,
  runsError,
  runsLoading,
  selectedModel,
  selectedModelId,
  selectedSessionId,
  sendPending,
  sessions,
  sessionsError,
  sessionsLoading,
  streamErrors,
  suggestedScope,
  workspaceCsrfToken,
  workspaceIsAdmin,
}: AssistantPanelProps) {
  const { workAvailable, workContext } = useWorkspace();
  const projects = workContext?.projects ?? [];
  const [historyOpen, setHistoryOpen] = useState(false);

  const [activityOpen, setActivityOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [workspacePane, setWorkspacePane] = useState<'history' | 'conversation' | 'context'>('conversation');
  const [workspaceContextTab, setWorkspaceContextTab] = useState('work');
  const workspace = presentation === 'workspace';
  useEffect(() => {
    if (open) return;
    setHistoryOpen(false);
    setActivityOpen(false);
    setContextOpen(false);
  }, [open]);
  const inputRef = useRef<AIChatInput>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.getEditor().setEditable(!draftStale);
  }, [draftStale]);
  const sessionScope = detail?.scope ?? null;
  const activeRuns = detail?.runs.filter(isPendingRun) ?? [];
  const scopeMismatch = Boolean(sessionScope && suggestedScope && !scopesEqual(sessionScope, suggestedScope.scope));
  const promptScope = selectedSessionId ? sessionScope : suggestedScope?.scope;
  const promptLabel = sessionScope ? scopeLabel(sessionScope) : suggestedScope?.label ?? '';
  const promptWorkScope = workProjectScopeData(promptScope);
  const scopeManager = Boolean(promptWorkScope && projects.some(project => project.id === promptWorkScope.projectId && project.role === 'manager'));
  const managementProjectId = scopeManager ? promptWorkScope?.projectId ?? null : null;
  const capabilityUnavailable = Boolean(promptScope) && !reportsExecutionDisabled && !capabilitiesLoading && !capabilitiesError && !executionAvailable;
  useEffect(() => {
    if (!managementProjectId && workspaceContextTab === 'management') setWorkspaceContextTab('activity');
  }, [managementProjectId, workspaceContextTab]);
  const emptySuggestions = (promptScope ? emptySuggestionsFor(promptScope, promptLabel, workspace && scopeManager) : [])
    .filter(suggestion => workAvailable || suggestion.title !== "辅助安排工作");
  const proposalArtifacts = useMemo(() => (detail?.runs ?? []).flatMap(run => {
    const target = isWorkProjectRef(run.target) ? run.target : null;
    return run.artifacts
      .filter(artifact => isWorkProposalRef(artifact.reference))
      .map(artifact => ({ id: artifact.reference.id, target }));
  }), [detail?.runs]);
  const proposalArtifactIds = useMemo(() => [...new Set(proposalArtifacts.map(artifact => artifact.id))].sort(), [proposalArtifacts]);
  const proposalProjectIds = useMemo(() => [...new Set(proposalArtifacts.flatMap(artifact => artifact.target ? [artifact.target.id] : []))].sort(), [proposalArtifacts]);
  const proposalsQuery = useQuery({
    queryKey: ['proposals', 'assistant', proposalProjectIds, proposalArtifactIds],
    queryFn: async () => (await Promise.all(proposalProjectIds.map(id => api.proposals(id)))).flat(),
    enabled: workAvailable && open && proposalProjectIds.length > 0 && proposalArtifactIds.length > 0,
  });
  const assistantProposals = useMemo(() => {
    const artifactIds = new Set(proposalArtifactIds);
    return (proposalsQuery.data ?? []).filter(proposal => artifactIds.has(proposal.id));
  }, [proposalArtifactIds, proposalsQuery.data]);
  const imageModelMismatch = draftImages.length > 0 && Boolean(selectedModel && !selectedModel.supportsImages);
  const hasImageHistory = detail?.messages.some(message => message.images.length > 0) ?? false;
  const canSend = !draftStale
    && executionAvailable
    && !capabilitiesLoading
    && !capabilitiesError
    && Boolean(selectedModel)
    && !modelsLoading
    && !modelsError
    && !sendPending
    && !detailLoading
    && !detailError
    && !imageModelMismatch
    && (draft.trim().length > 0 || draftImages.length > 0)
    && draft.length <= 8_000
    && Boolean(detail || suggestedScope);
  const currentRunStopped = Boolean(activeRuns.at(-1) && !reportsAvailable && reportsTeamScopeData(activeRuns.at(-1)?.scope ?? null));


  function fillDraft(value: string) {
    if (draftStale) return;
    onDraftChange(value);
    inputRef.current?.setContent({
      type: 'doc',
      content: value.split('\n').map(line => ({
        type: 'paragraph',
        ...(line ? { content: [{ type: 'text', text: line }] } : {}),
      })),
    });
    setWorkspacePane('conversation');
    requestAnimationFrame(() => inputRef.current?.focusEditor('end'));
  }

  function capturePaste(event: ClipboardEvent<HTMLDivElement>) {
    if (draftStale) return;
    const files = clipboardImages(event);
    if (files.length === 0) return;
    event.preventDefault();
    onAddImages(files);
  }

  function captureDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (draftStale) return;
    const files = [...event.dataTransfer.files];
    if (files.length > 0) onAddImages(files);
  }

  const conversation = <section className="agent-assistant-main" aria-label="Agent 助手">
    <header className="agent-assistant-header">
      <button className="agent-assistant-context-chip" onClick={() => setContextOpen(true)} type="button" aria-label="查看会话范围">
        <IconInfoCircle />
        <span>
          <small>{detail ? '会话范围' : '当前范围'}</small>
          <strong>{sessionScope ? scopeLabel(sessionScope) : suggestedScope?.label ?? '未选择范围'}</strong>
        </span>
      </button>
      <div className="agent-assistant-context-actions">
        {!workspace ? <Button aria-label="历史会话" icon={<IconHistory />} onClick={() => setHistoryOpen(true)} size="small" theme="borderless" type="tertiary">历史</Button> : null}
        {detail ? <Button onClick={() => {
          if (workspace) { setWorkspaceContextTab('activity'); setWorkspacePane('context'); }
          else setActivityOpen(true);
        }} size="small" theme="borderless" type="tertiary">运行{activeRuns.length > 0 ? <span className="agent-assistant-running-dot" /> : null}</Button> : null}
        {detail ? <Button disabled={compactPending || reportsExecutionDisabled} loading={compactPending} onClick={onCompactSession} size="small" theme="borderless" type="tertiary">压缩上下文</Button> : null}
        {workspace && assistantProposals.some(proposal => proposal.status === 'pending') ? <Button size="small" theme="light" type="warning" onClick={() => { setWorkspaceContextTab('proposals'); setWorkspacePane('context'); }}>待确认提案</Button> : null}
        {suggestedScope ? <Button colorful disabled={reportsExecutionDisabled} icon={<IconPlus />} loading={createPending} onClick={workspace ? onNewSession : onCreate} size="small" theme="light">新对话</Button> : null}
      </div>
    </header>
    {scopeMismatch && sessionScope && suggestedScope ? <Banner
      bordered
      description={`当前页面为 ${suggestedScope.label}；此会话固定在 ${scopeLabel(sessionScope)}。如需切换范围，请新建对话。`}
      fullMode={false}
      type="info"
    /> : null}
    {reportsExecutionDisabled ? <Banner bordered closeIcon={null} description="工作报告已停用。会话与历史仍可查看；你的本地 Agent 输入未提交，重新启用后也不会自动发送。" fullMode={false} title="报告范围已停止执行" type="warning" /> : null}
    {draftStale ? <Banner bordered closeIcon={null} description={<span>Reports 能力或 Work 访问范围已在当前输入开始后变更。输入仍保留且不会发送；放弃后可按当前范围重新输入。<Button onClick={onDiscardDraft} size="small" theme="borderless">放弃当前输入</Button></span>} fullMode={false} title="Agent 输入版本已过期" type="warning" /> : null}
    {capabilitiesLoading ? <p className="agent-assistant-model-notice" role="status">正在确认已部署的助手能力…</p> : null}
    {capabilitiesError ? <p className="agent-assistant-model-notice" role="alert"><IconAlertCircle />无法确认已部署的助手能力；普通执行已停用，会话、历史和设置仍可使用。</p> : null}
    {capabilityUnavailable ? <p className="agent-assistant-model-notice" role="status"><IconAlertCircle />当前范围没有可用的助手能力。普通执行已停用；会话、历史和设置仍可使用。</p> : null}
    {modelsLoading ? <p className="agent-assistant-model-notice" role="status">正在加载可用模型…</p> : null}
    {modelsError ? <p className="agent-assistant-model-notice" role="alert"><IconAlertCircle />无法加载可用模型。<Button onClick={onRetryModels} size="small" theme="borderless" type="tertiary">重试</Button></p> : null}
    {!modelsLoading && !modelsError && models.length === 0 ? <p className="agent-assistant-model-notice" role="status"><IconAlertCircle />尚无可用模型。{workspaceIsAdmin ? <Link to="/admin?tab=models">配置 AI 模型</Link> : '请联系组织管理员配置。'}</p> : null}
    {!modelsLoading && !modelsError && selectedModelId && !selectedModel ? <p className="agent-assistant-model-notice" role="alert"><IconAlertCircle />此会话上次使用的模型已不可用；请在下方选择可用模型。</p> : null}
    {formError ? <Banner bordered description={formError} fullMode={false} title="助手操作未完成" type="danger" /> : null}
    {compaction ? <CompactionResult compaction={compaction} /> : null}
    <div className="agent-assistant-scroll">
      <Conversation
        activeRuns={activeRuns}
        cancelPending={cancelPending}
        detail={detail}
        detailError={detailError}
        detailLoading={detailLoading}
        emptySuggestions={emptySuggestions}
        onCancelRun={onCancelRun}
        onFillDraft={fillDraft}
        onRetry={onRetryDetail}
        onSubmitRunInput={onSubmitRunInput}
        reportsAvailable={reportsAvailable}
        runEvents={runEvents}
        runInputErrors={runInputErrors}
        runInputPending={runInputPending}
        runInputs={runInputs}
        streamErrors={streamErrors}
        workspace={workspace}
      />
      {workspace && !detail?.messages.length && !detailLoading && !detailError ? <p className="agent-workspace-guidance">Agent 只读取当前固定范围内的真实工作；任何派单建议均须人工确认。</p> : null}
    </div>
    <section className="agent-assistant-composer" aria-label="向 Agent 发送消息">
      <LatestAgentAction csrfToken={workspaceCsrfToken} />
      <div className="agent-assistant-composer-drop-target" onDragOver={event => event.preventDefault()} onDrop={captureDrop}>
        <AIChatInput
          canSend={canSend}
          className="agent-assistant-input"
          clearContentOnGenerating={false}
          generating={activeRuns.length > 0}
          key={draftResetKey}
          onContentChange={contents => onDraftChange(contents.map(content => content.type === 'text' && typeof content.text === 'string' ? content.text : '').join(''))}
          onMessageSend={onSend}
          onPaste={capturePaste}
          onStopGenerate={() => {
            const currentRun = activeRuns.at(-1);
            if (currentRun && !cancelPending && !currentRunStopped) onCancelRun(currentRun.id);
          }}
          placeholder="向 Agent 提问，或描述你想推进的工作…"
          ref={inputRef}
          renderConfigureArea={() => <div className="agent-assistant-composer-toolbar" aria-label="消息设置">
            <span className="sr-only" id="agent-assistant-model-label">选择模型</span>
            <Select
              aria-labelledby="agent-assistant-model-label"
              borderless
              className="agent-assistant-model-select"
              disabled={draftStale || modelsLoading || Boolean(modelsError) || models.length === 0}
              optionList={models.map(model => ({
                disabled: hasImageHistory && !model.supportsImages,
                label: <span className="agent-assistant-model-option">
                  <strong>{model.name}{model.isDefault ? ' · 默认' : ''}</strong>
                  <small>{model.modelId}{hasImageHistory && !model.supportsImages ? ' · 不支持此会话的图片' : model.supportsImages ? ' · 支持图片' : ' · 仅文字'}</small>
                </span>,
                selectedLabel: model.name,
                value: model.id,
              }))}
              renderSelectedItem={(option: { selectedLabel?: string }) => option.selectedLabel}
              placeholder={modelsLoading ? '正在加载模型' : '选择模型'}
              size="small"
              value={selectedModelId ?? undefined}
              onChange={value => onModelChange(typeof value === 'string' ? value : null)}
            />
          </div>}
          renderTopSlot={() => draftImages.length > 0 ? <DraftImages images={draftImages} onRemove={onRemoveImage} /> : null}
          topSlotPosition="top"
          renderActionArea={() => <div className="agent-assistant-input-actions">
            <Button aria-label="添加图片" disabled={draftStale || !executionAvailable || !selectedModel?.supportsImages || modelsLoading || Boolean(modelsError)} icon={<IconImage />} onClick={() => imageInputRef.current?.click()} size="small" theme="borderless" title={selectedModel?.supportsImages ? '添加图片，也可粘贴或拖入' : '当前模型不支持图片输入'} type="tertiary" />
            {activeRuns.length > 0
              ? <Button aria-label="停止生成" disabled={cancelPending || currentRunStopped} icon={<IconStop />} onClick={() => {
                const currentRun = activeRuns.at(-1);
                if (currentRun && !currentRunStopped) onCancelRun(currentRun.id);
              }} theme="solid" type="tertiary" />
              : <Button aria-label={draftImages.length > 0 && !draft.trim() ? '发送图片' : '发送消息'} colorful disabled={!canSend} icon={<IconArrowUp />} loading={sendPending} onClick={onSend} theme="solid" />}
          </div>}
          sendHotKey="enter"
          showUploadButton={false}
        />
      </div>
      <input accept="image/png,image/jpeg,image/webp,image/gif" className="agent-assistant-file-input" multiple onChange={event => {
        if (!draftStale) onAddImages([...event.target.files ?? []]);
        event.target.value = '';
      }} ref={imageInputRef} type="file" />
      {imageModelMismatch ? <p className="agent-assistant-image-warning" role="alert">所选模型不支持图片输入。图片草稿已保留，请更换模型或移除图片。</p> : null}
      <div className="agent-assistant-composer-hint">
        <span>AI 建议请核实后使用</span>
        <span>Enter 发送 · Shift + Enter 换行</span>
      </div>
    </section>
    <Modal bodyStyle={{ ...modalBodyStyle, maxHeight: 'min(68svh, 680px)' }} centered footer={null} onCancel={() => setHistoryOpen(false)} title="历史会话" visible={historyOpen} width="min(620px, calc(100vw - 32px))">
      <SessionHistory
        error={sessionsError}
        loading={sessionsLoading}
        onNewSession={() => { setHistoryOpen(false); onNewSession(); }}
        onSelectSession={id => { onSelectSession(id); setHistoryOpen(false); }}
        selectedSessionId={selectedSessionId}
        sessions={sessions}
      />
    </Modal>
    <Modal bodyStyle={{ ...modalBodyStyle, maxHeight: 'min(72svh, 760px)' }} centered footer={null} onCancel={() => setActivityOpen(false)} title="操作、运行与提案" visible={activityOpen} width="min(760px, calc(100vw - 32px))">
      <div className="agent-assistant-activity">
        <AgentActivityList csrfToken={workspaceCsrfToken} />
        <RunHistory cancelPending={cancelPending} error={runsError} loading={runsLoading} onCancelRun={onCancelRun} reportsAvailable={reportsAvailable} runEvents={runEvents} runs={runs} />
        <ProposalConfirmation
          csrfToken={workspaceCsrfToken}
          error={proposalsQuery.isError ? proposalsQuery.error : null}
          loading={proposalsQuery.isLoading}
          proposals={assistantProposals}
        />
      </div>
    </Modal>
    <Modal bodyStyle={{ ...modalBodyStyle, maxHeight: 'min(68svh, 620px)' }} centered footer={null} onCancel={() => setContextOpen(false)} title="会话信息" visible={contextOpen} width="min(620px, calc(100vw - 32px))">
      <TechnicalContext detail={detail} suggestedScope={suggestedScope} />
    </Modal>
  </section>;

  if (!workspace) return conversation;

  return <div className="agent-workspace-container"><div className="agent-workspace" data-pane={workspacePane}>
    {workspaceToolbar}
    <nav className="agent-workspace-mobile-nav" aria-label="Agent 工作台视图">
      <Button aria-pressed={workspacePane === 'history'} onClick={() => setWorkspacePane('history')} theme="borderless" icon={<IconHistory />}>会话</Button>
      <Button aria-pressed={workspacePane === 'conversation'} onClick={() => setWorkspacePane('conversation')} theme="borderless" icon={<IconAIStrokedLevel3 />}>对话</Button>
      <Button aria-pressed={workspacePane === 'context'} onClick={() => setWorkspacePane('context')} theme="borderless" icon={<IconInfoCircle />}>工作与执行</Button>
    </nav>
    <aside className="agent-workspace-history" aria-label="工作会话">
      <div className="agent-workspace-section-title"><IconHistory /><h2>工作会话</h2></div>
      <SessionHistory
        error={sessionsError}
        loading={sessionsLoading}
        onNewSession={() => { onNewSession(); setWorkspacePane('conversation'); }}
        onSelectSession={id => { onSelectSession(id); setWorkspacePane('conversation'); }}
        selectedSessionId={selectedSessionId}
        sessions={sessions}
        searchable
      />
      <div className="agent-workspace-history-note"><IconInfoCircle /><span>会话范围在创建时固定；切换会话可继续原有工作。</span></div>
    </aside>
    <div className="agent-workspace-conversation">{conversation}</div>
    <aside className="agent-workspace-context" aria-label="工作、执行与管理">
      <Sidebar
        activeKey={workspaceContextTab}
        className="agent-workspace-sidebar"
        motion={false}
        onActiveOptionChange={(_event, key) => setWorkspaceContextTab(key)}
        options={[
          { key: 'work', name: '工作', icon: <IconAISearchLevel2 /> },
          { key: 'proposals', name: `提案${assistantProposals.some(proposal => proposal.status === 'pending') ? ` · ${assistantProposals.filter(proposal => proposal.status === 'pending').length}` : ''}`, icon: <IconAIEditLevel2 /> },
          { key: 'activity', name: '运行', icon: <IconHistory /> },
          ...(managementProjectId ? [{ key: 'management', name: '管理', icon: <IconAIBellLevel2 /> }] : []),
        ]}
        renderMainContent={key => key === 'work'
          ? <AgentWorkContext businessAvailable={executionAvailable && !capabilitiesLoading && !capabilitiesError && (workAvailable || Boolean(reportsTeamScopeData(promptScope)))} scope={promptScope ?? null} disabled={detailLoading || Boolean(detailError)} onPrompt={fillDraft} />
          : key === 'proposals'
            ? <div className="agent-workspace-context-content">
              <p className="agent-assistant-muted">当前会话生成的派单建议，确认后才会提交服务端应用。</p>
              {!detailLoading && !detailError && !proposalsQuery.isLoading && !proposalsQuery.isError && assistantProposals.length === 0 ? <div className="agent-workspace-empty-state"><IconAIEditLevel2 size="extra-large" /><strong>暂无待处理提案</strong><p>{scopeManager ? '让 Agent 分析候选人和容量，并生成派单提案。' : '项目负责人可在项目范围内生成并确认派单提案。'}</p></div> : null}
              <ProposalConfirmation csrfToken={workspaceCsrfToken} error={detailError ?? (proposalsQuery.isError ? proposalsQuery.error : null)} loading={detailLoading || proposalsQuery.isLoading} proposals={assistantProposals} />
            </div>
            : key === 'management' && managementProjectId
              ? <div className="agent-workspace-context-content"><AgentManagement projectId={managementProjectId} /></div>
              : <div className="agent-workspace-context-content">
                <p className="agent-assistant-muted">{selectedSessionId ? '当前会话的执行记录' : '最近的 Agent 执行记录'}</p>
                <RunHistory cancelPending={cancelPending} error={selectedSessionId ? detailError : runsError} loading={selectedSessionId ? detailLoading : runsLoading} onCancelRun={onCancelRun} reportsAvailable={reportsAvailable} runEvents={runEvents} runs={selectedSessionId ? detail?.runs ?? [] : runs} compact />
              </div>}
        resizable={false}
        showClose={false}
        style={{ width: '100%', height: '100%', border: 0, borderRadius: 0 }}
        title="工作、执行与管理"
        visible
      />
    </aside>
  </div></div>;
}

function DraftImages({ images, onRemove }: { images: DraftImage[]; onRemove: (imageId: string) => void }) {
  return <div className="agent-assistant-draft-images" aria-label="待发送图片">
    {images.map(image => <figure className="agent-assistant-draft-image" key={image.id}>
      <img alt={image.name} src={`data:${image.mimeType};base64,${image.data}`} />
      <figcaption>
        <span>{image.name}</span>
        <Button aria-label={`移除 ${image.name}`} onClick={() => onRemove(image.id)} size="small" theme="borderless" type="tertiary">移除</Button>
      </figcaption>
    </figure>)}
  </div>;
}

function SessionHistory({
  error,
  loading,
  onNewSession,
  onSelectSession,
  selectedSessionId,
  sessions,
  searchable = false,
}: {
  error: unknown;
  loading: boolean;
  onNewSession: () => void;
  onSelectSession: (id: string) => void;
  selectedSessionId: string | null;
  sessions: AssistantSessionView[];
  searchable?: boolean;
}) {
  const [search, setSearch] = useState('');
  const filteredSessions = sessions.filter(item => item.title.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  return <section className="agent-assistant-sessions" aria-label="助手会话">
    <div className="agent-assistant-history-actions">
      <Button block={searchable} colorful={searchable} icon={<IconPlus />} onClick={onNewSession} size={searchable ? 'default' : 'small'} theme={searchable ? 'light' : 'outline'} type={searchable ? 'primary' : 'tertiary'}>新对话</Button>
    </div>
    {searchable ? <Input aria-label="搜索工作会话" prefix={<IconSearch />} placeholder="搜索会话" value={search} onChange={setSearch} showClear /> : null}
    {loading ? <p className="agent-assistant-muted" role="status">正在读取会话…</p> : null}
    {error ? <div role="alert"><Banner bordered description={errorMessage(error, '无法读取会话列表')} fullMode={false} type="danger" /></div> : null}
    {!loading && !error && sessions.length === 0 ? <p className="agent-assistant-muted" role="status">还没有会话。可以直接发送首条消息。</p> : null}
    {search && filteredSessions.length === 0 && sessions.length > 0 ? <p className="agent-assistant-muted">没有匹配的会话。</p> : null}
    {filteredSessions.length > 0 ? <div className="agent-assistant-session-list">
      {filteredSessions.map(item => <Button
        aria-current={item.id === selectedSessionId ? 'page' : undefined}
        block
        key={item.id}
        onClick={() => onSelectSession(item.id)}
        theme={item.id === selectedSessionId ? 'light' : 'borderless'}
        type={item.id === selectedSessionId ? 'primary' : 'tertiary'}
      >
        <span className="agent-assistant-session-title">{item.title}</span>
        <span className="agent-assistant-session-meta">{formatDateTime(item.updatedAt)}</span>
        {searchable ? <span className="agent-assistant-session-scope">{scopeLabel(item.scope)}</span> : null}
      </Button>)}
    </div> : null}
  </section>;
}
function TechnicalContext({
  detail,
  suggestedScope,
}: {
  detail: AssistantSessionDetailView | undefined;
  suggestedScope: AgentSuggestedScope | null;
}) {
  const scope = detail?.scope;
  if (!scope && !suggestedScope) return <p className="agent-assistant-muted">尚未选择可创建会话的上下文。</p>;
  if (!scope && suggestedScope) return <div className="agent-assistant-technical">
    <p>首条消息会创建新的固定范围会话。</p>
    <p><strong>建议范围：</strong>{scopeInputLabel(suggestedScope.scope)}</p>
  </div>;
  if (!scope || !detail) return null;
  return <div className="agent-assistant-technical">
    <p><strong>会话 ID：</strong>{detail.id}</p>
    <p><strong>范围版本：</strong>{detail.scopeVersion}</p>
    <p><strong>固定范围：</strong>{scopeInputLabel(scope)}</p>
    <p><strong>范围契约：</strong>{scope.owner}:{scope.type} · v{scope.contractVersion}</p>
  </div>;
}


function ConversationWelcome({ suggestions, onFillDraft, workspace }: {
  suggestions: AssistantSuggestion[];
  onFillDraft: (value: string) => void;
  workspace: boolean;
}) {
  return <section className="agent-assistant-empty" aria-label="开始新对话">
    <Avatar className="agent-assistant-welcome-avatar" shape="square" size="large"><IconAIStrokedLevel3 size="extra-large" /></Avatar>
    <h2>{workspace ? '把目标交给 Agent' : '让工作更有条理'}</h2>
    <p>{workspace ? '从任务梳理到风险跟进，在一个工作台持续推进。' : <>梳理任务、规划下一步，<br />一起把注意力放在重要的事上。</>}</p>
    {suggestions.length > 0 ? <div className="agent-assistant-empty-suggestions">
      <span className="agent-assistant-suggestions-label">试着从这里开始</span>
      {suggestions.map((suggestion, index) => {
        const Icon = suggestionIcons[index % suggestionIcons.length]!;
        return <Button className="agent-assistant-suggestion" key={suggestion.prompt} onClick={() => onFillDraft(suggestion.prompt)} theme="borderless" type="tertiary">
          <span className="agent-assistant-suggestion-icon"><Icon size="large" /></span>
          <span className="agent-assistant-suggestion-copy"><strong>{suggestion.title}</strong><span>{suggestion.description}</span></span>
          <IconArrowRight className="agent-assistant-suggestion-arrow" />
        </Button>;
      })}
    </div> : null}
  </section>;
}

function Conversation({
  activeRuns,
  cancelPending,
  detail,
  detailError,
  detailLoading,
  emptySuggestions,
  onCancelRun,
  onFillDraft,
  onRetry,
  onSubmitRunInput,
  reportsAvailable,
  runEvents,
  runInputErrors,
  runInputPending,
  runInputs,
  streamErrors,
  workspace,
}: {
  activeRuns: RunView[];
  cancelPending: boolean;
  detail: AssistantSessionDetailView | undefined;
  detailError: unknown;
  detailLoading: boolean;
  emptySuggestions: AssistantSuggestion[];
  onCancelRun: (runId: string) => void;
  onFillDraft: (value: string) => void;
  onRetry: () => void;
  onSubmitRunInput: (input: PendingRunInput) => void;
  reportsAvailable: boolean;
  runEvents: Record<string, RunEventView>;
  runInputErrors: Record<string, string>;
  runInputPending: boolean;
  runInputs: Record<string, AssistantRunInputView>;
  streamErrors: Record<string, string>;
  workspace: boolean;
}) {
  if (detailLoading) return <p className="agent-assistant-muted">正在恢复会话消息与运行状态…</p>;
  if (detailError) return <Banner bordered description={<div>{errorMessage(detailError, '无法读取助手会话')} <Button onClick={onRetry} size="small" theme="outline">重试</Button></div>} fullMode={false} title="会话不可用" type="danger" />;
  if (!detail || (detail.messages.length === 0 && activeRuns.length === 0)) return <ConversationWelcome suggestions={emptySuggestions} onFillDraft={onFillDraft} workspace={workspace} />;

  const runById = new Map(detail.runs.map(run => [run.id, run]));
  const chats = detail.messages.map(message => {
    const images = message.images ?? [];
    return {
      content: message.role === 'user' && images.length > 0
        ? [{
          content: [
            ...(message.content ? [{ text: message.content, type: 'input_text' as const }] : []),
            ...images.map(image => ({ image_url: `data:${image.mimeType};base64,${image.data}`, type: 'input_image' as const })),
          ],
          type: 'message' as const,
        }]
        : message.content,
      createdAt: Date.parse(message.createdAt),
      id: message.id,
      role: message.role,
      status: message.role === 'assistant' ? dialogueStatus(runById.get(message.runId)) : 'completed' as const,
    };
  });
  return <div className="agent-assistant-conversation" aria-live="polite">
    <AIChatDialogue
      align="leftRight"
      chats={chats}
      className="agent-assistant-dialogue"
      dialogueRenderConfig={dialogueRenderConfig}
      escapeHtml
      mode="userBubble"
      roleConfig={dialogueRoleConfig}
      showReset={false}
    />
    {activeRuns.map(run => <RunState
      cancelPending={cancelPending}
      event={runEvents[run.id]}
      inputError={runInputErrors[run.id]}
      inputPending={runInputPending}
      inputResponse={runInputs[run.id]}
      key={run.id}
      onCancel={onCancelRun}
      onSubmitInput={onSubmitRunInput}
      reportsAvailable={reportsAvailable}
      run={run}
      streamError={streamErrors[run.id]}
    />)}
  </div>;
}

function ProposalConfirmation({
  csrfToken,
  error,
  loading,
  proposals,
}: {
  csrfToken: string;
  error: unknown;
  loading: boolean;
  proposals: ProposalView[];
}) {
  const { workContext } = useWorkspace();
  const workCommand = useWorkCommandEpoch();
  const projects = workContext?.projects ?? [];
  const canApprove = (projectId: string) => projects.some(project => project.id === projectId && !project.archived && project.role === 'manager');
  const queryClient = useQueryClient();
  const [confirmation, setConfirmation] = useState<{ action: 'approve' | 'reject'; proposal: ProposalView } | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const approve = useMutation({
    mutationFn: (proposal: ProposalView) => api.approveProposal(proposal.id, csrfToken, {
      contentHash: proposal.contentHash,
      version: proposal.version,
    }, workCommand.requireCurrent()),
    onSuccess: proposal => {
      setConfirmation(null);
      setMutationError(null);
      invalidateWorkData(queryClient, proposal.projectId, proposal.content.issueId);
      void queryClient.invalidateQueries({ queryKey: ['proposals', 'assistant'] });
      void queryClient.invalidateQueries({ queryKey: ['assistant'] });
      Toast.success({ content: '提案已提交服务端校验并应用。', stack: true });
    },
    onError: reason => setMutationError(errorMessage(reason, '批准提案失败')),
  });
  const reject = useMutation({
    mutationFn: (proposal: ProposalView) => api.rejectProposal(proposal.id, csrfToken, {
      contentHash: proposal.contentHash,
      version: proposal.version,
    }, workCommand.requireCurrent()),
    onSuccess: proposal => {
      setConfirmation(null);
      setMutationError(null);
      void queryClient.invalidateQueries({ queryKey: ['proposals', proposal.projectId] });
      void queryClient.invalidateQueries({ queryKey: ['proposals', 'assistant'] });
      void queryClient.invalidateQueries({ queryKey: ['assistant'] });
      Toast.success({ content: '提案已拒绝，原内容保持不可变。', stack: true });
    },
    onError: reason => setMutationError(errorMessage(reason, '拒绝提案失败')),
  });

  if (loading) return <p className="agent-assistant-muted" role="status">正在读取 Agent 创建的提案…</p>;
  if (error) return <div role="alert"><Banner bordered description={errorMessage(error, '无法读取 Agent 创建的提案')} fullMode={false} title="提案不可用" type="danger" /></div>;
  if (proposals.length === 0) return null;

  const pending = approve.isPending || reject.isPending;
  return <section className="agent-assistant-proposals" aria-label="Agent 提案">
    <strong>Agent 提案</strong>
    {workCommand.stale ? <Banner bordered closeIcon={null} description="Work 能力已在这些提案载入后变更。提案内容仍可查看，但批准或拒绝不会执行；请放弃当前确认并重新载入后再操作。" fullMode={false} title="提案当前只读" type="warning" /> : null}
    {proposals.map(proposal => <article className="agent-assistant-proposal" key={proposal.id}>
      <div>
        <Tag color={proposal.status === 'pending' ? 'orange' : proposal.status === 'applied' ? 'green' : 'grey'} type="light">
          {proposal.status === 'pending' ? '待确认' : proposal.status === 'applied' ? '已应用' : '已拒绝'}
        </Tag>
        <span>工作项：{proposal.content.issueTitle}</span>
      </div>
      <p>{proposal.content.rationale}</p>
      <dl className="agent-assistant-proposal-detail">
        <div><dt>执行人</dt><dd>{proposal.content.personName}</dd></div>
        <div><dt>预计投入</dt><dd>{proposal.content.hours} 小时</dd></div>
        <div><dt>安排周</dt><dd>{proposal.content.weekStart}</dd></div>
        <div><dt>拟定截止</dt><dd>{formatDateTime(proposal.content.dueAt)}</dd></div>
      </dl>
      <p className="agent-assistant-muted">创建于 {formatDateTime(proposal.createdAt)} · 内容哈希和版本会在服务端重新校验。</p>
      {proposal.status === 'pending' && canApprove(proposal.projectId) ? <div className="agent-assistant-proposal-actions">
        <Button disabled={pending || workCommand.stale} onClick={() => { setMutationError(null); setConfirmation({ action: 'approve', proposal }); }} size="small" theme="solid">批准并分配</Button>
        <Button disabled={pending || workCommand.stale} onClick={() => { setMutationError(null); setConfirmation({ action: 'reject', proposal }); }} size="small" theme="outline" type="danger">拒绝</Button>
      </div> : null}
      {proposal.status === 'pending' && !canApprove(proposal.projectId) ? <p className="agent-assistant-muted">此提案等待项目负责人确认。</p> : null}
      {confirmation?.proposal.id === proposal.id ? <div className="agent-assistant-proposal-confirm">
        <strong>{confirmation.action === 'approve' ? '确认批准此不可变提案？' : '确认拒绝此提案？'}</strong>
        <p>{confirmation.action === 'approve' ? '服务端会重新校验任务、容量、版本和内容哈希；通过后才会生效。' : '拒绝后原提案不会被修改。'}</p>
        <div className="agent-assistant-proposal-actions">
          <Button disabled={pending} onClick={() => setConfirmation(null)} size="small" theme="borderless">返回</Button>
          <Button disabled={workCommand.stale} loading={pending} onClick={() => confirmation.action === 'approve' ? approve.mutate(proposal) : reject.mutate(proposal)} size="small" theme="solid" type={confirmation.action === 'approve' ? 'primary' : 'danger'}>
            {confirmation.action === 'approve' ? '确认批准' : '确认拒绝'}
          </Button>
        </div>
      </div> : null}
    </article>)}
    {mutationError ? <Banner bordered description={mutationError} fullMode={false} title="无法处理提案" type="danger" /> : null}
  </section>;
}

function RunHistory({ cancelPending, compact = false, error, loading, onCancelRun, reportsAvailable, runEvents, runs }: {
  cancelPending: boolean;
  compact?: boolean;
  error: unknown;
  loading: boolean;
  onCancelRun: (runId: string) => void;
  reportsAvailable: boolean;
  runEvents: Record<string, RunEventView>;
  runs: RunView[];
}) {
  if (loading) return <p className="agent-assistant-muted" role="status">正在读取运行记录…</p>;
  if (error) return <div role="alert"><Banner bordered description={errorMessage(error, '无法读取运行记录')} fullMode={false} title="运行记录不可用" type="danger" /></div>;
  if (runs.length === 0) return <p className="agent-assistant-muted" role="status">没有可访问的历史运行。</p>;
  return <div className="agent-assistant-run-list">
    {runs.map(run => <article className="agent-assistant-run" key={run.id}>
      <header>
        <Tag color={runStatusColor[run.status]} type="light">{runStatusLabel(run.status)}</Tag>
        <span>{formatDateTime(run.updatedAt)}</span>
        {isPendingRun(run) ? <Button disabled={cancelPending || (!reportsAvailable && Boolean(reportsTeamScopeData(run.scope)))} icon={<IconStop />} onClick={() => onCancelRun(run.id)} size="small" theme="outline">取消</Button> : null}
      </header>
      <p>{run.prompt}</p>
      {run.resultText ? compact
        ? <details className="agent-assistant-run-result"><summary>查看执行结果</summary><p>{run.resultText}</p></details>
        : <p className="agent-assistant-run-result">{run.resultText}</p> : null}
      <RunArtifacts artifacts={run.artifacts} />
      <RunTelemetry event={runEvents[run.id]} />
      {run.error ? <Banner bordered description={run.error} fullMode={false} type="danger" /> : null}
    </article>)}
  </div>;
}
function RunArtifacts({ artifacts }: { artifacts: AssistantArtifactView[] }) {
  if (artifacts.length === 0) return null;
  return <p className="agent-assistant-muted">产物：{artifacts.map((artifact, index) => <span key={`${artifact.reference.owner}:${artifact.reference.type}:${artifact.reference.id}`}>
    {index > 0 ? ' · ' : null}<a href={artifact.href}>{artifact.label}</a>
  </span>)}</p>;
}


function RunState({
  cancelPending,
  event,
  inputError,
  inputPending,
  inputResponse,
  onCancel,
  onSubmitInput,
  reportsAvailable,
  run,
  streamError,
}: {
  cancelPending: boolean;
  event: RunEventView | undefined;
  inputError: string | undefined;
  inputPending: boolean;
  inputResponse: AssistantRunInputView | undefined;
  onCancel: (runId: string) => void;
  onSubmitInput: (input: PendingRunInput) => void;
  reportsAvailable: boolean;
  run: RunView;
  streamError: string | undefined;
}) {
  const steps = useMemo(() => [{
    status: 'in_progress',
    summary: run.status === 'queued' ? '请求已提交，正在排队' : 'Agent 正在处理',
    actions: [{ summary: event ? runEventLabel(event) : '正在连接运行状态…' }],
  }], [run.status, event]);
  const reportsStopped = !reportsAvailable && Boolean(reportsTeamScopeData(run.scope));
  return <div className="agent-assistant-run-state" role="status">
    <div className="agent-assistant-run-progress"><AIChatDialogue.Step steps={steps} /></div>
    <Button disabled={cancelPending || reportsStopped} icon={<IconStop />} onClick={() => onCancel(run.id)} size="small" theme="borderless" type="tertiary">取消</Button>
    <RunInputComposer disabled={reportsStopped} error={inputError} pending={inputPending} response={inputResponse} runId={run.id} onSubmit={onSubmitInput} />
    <RunTelemetry event={event} />
    <RunArtifacts artifacts={run.artifacts} />
    {streamError ? <Banner bordered description={streamError} fullMode={false} type="danger" /> : null}
  </div>;
}
const runInputStatusLabel: Record<AssistantRunInputView['status'], string> = {
  queued: '已入队',
  consumed: '已读取',
  cancelled: '已取消',
};

function RunInputComposer({ disabled, error, pending, response, runId, onSubmit }: {
  disabled: boolean;
  error: string | undefined;
  pending: boolean;
  response: AssistantRunInputView | undefined;
  runId: string;
  onSubmit: (input: PendingRunInput) => void;
}) {
  const [content, setContent] = useState('');
  const [kind, setKind] = useState<AssistantRunInputView['kind']>('steer');
  useEffect(() => {
    if (response) setContent('');
  }, [response?.id]);
  return <section className="agent-assistant-run-input" aria-label="运行中输入">
    <div className="agent-assistant-run-input__controls">
      <Select aria-label="输入类型" disabled={disabled || pending} optionList={[{ label: '转向当前处理', value: 'steer' }, { label: '补充后续事项', value: 'follow_up' }]} size="small" value={kind} onChange={value => {
        if (value === 'steer' || value === 'follow_up') setKind(value);
      }} />
      <Input aria-label={kind === 'steer' ? '转向内容' : '后续事项'} disabled={disabled || pending} maxLength={8_000} onChange={setContent} placeholder={kind === 'steer' ? '告诉 Agent 当前运行应如何调整…' : '补充在当前运行结束后应处理的事项…'} value={content} />
      <Button disabled={disabled || pending || !content.trim()} loading={pending} onClick={() => onSubmit({ runId, kind, content })} size="small" theme="solid">发送</Button>
    </div>
    <p>{disabled ? "工作报告已停用。此运行仅保留历史状态，本地输入不会提交或在重新启用后自动重放。" : "输入将持久化为队列项，Agent 仅在轮次之间读取；不会中断正在执行的工具调用。"}</p>
    {response ? <p className="agent-assistant-run-input__status">本次提交状态：{runInputStatusLabel[response.status]} · {formatDateTime(response.createdAt)}</p> : null}
    {error ? <Banner bordered description={error} fullMode={false} type="danger" /> : null}
  </section>;
}

function RunTelemetry({ event }: { event: RunEventView | undefined }) {
  const payload = event?.payload;
  if (!payload) return null;
  const endReason = typeof payload.endReason === 'string' ? payload.endReason : null;
  const hasUsage = Object.prototype.hasOwnProperty.call(payload, 'usage');
  const usage = typeof payload.usage === 'object' && payload.usage !== null ? payload.usage as Record<string, unknown> : null;
  const usageValues: [string, unknown][] = usage ? [
    ['输入', usage.input],
    ['输出', usage.output],
    ['缓存读取', usage.cacheRead],
    ['缓存写入', usage.cacheWrite],
    ['合计', usage.totalTokens],
  ] : [];
  const tokens = usageValues.filter((entry): entry is [string, number] => typeof entry[1] === 'number');
  const hasCost = Boolean(usage && Object.prototype.hasOwnProperty.call(usage, 'costUsd'));
  const cost = usage?.costUsd;
  if (!endReason && !hasUsage) return null;
  return <dl className="agent-assistant-run-telemetry">
    {endReason ? <div><dt>结束原因</dt><dd>{endReason}</dd></div> : null}
    {hasUsage && !usage ? <div><dt>用量</dt><dd>服务端未提供</dd></div> : null}
    {tokens.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value.toLocaleString()} tokens</dd></div>)}
    {hasCost ? <div><dt>费用</dt><dd>{typeof cost === 'number' ? `$${cost.toFixed(4)}` : '服务端未提供费用'}</dd></div> : null}
  </dl>;
}

function CompactionResult({ compaction }: { compaction: AssistantCompactionView }) {
  return <details className="agent-assistant-compaction">
    <summary>已手动压缩 {compaction.sourceMessageCount} 条消息（{compaction.tokenCount} tokens）</summary>
    <p>{compaction.summary}</p>
  </details>;
}


function sessionTitleFor(suggestedScope: AgentSuggestedScope): string {
  const label = suggestedScope.label.trim();
  if (label.length <= 120) return label || scopeInputLabel(suggestedScope.scope);
  return `${label.slice(0, 117)}...`;
}

function emptySuggestionsFor(scope: AssistantScopeInput | AssistantScope, label: string, manager: boolean): AssistantSuggestion[] {
  if (isPersonalScope(scope)) {
    return [
      { title: '掌握工作全貌', description: '汇总跨项目待办、待确认安排和风险。', prompt: '汇总我跨项目的待办、待确认安排和风险。' },
      { title: '规划本周重点', description: '梳理本周要推进、评审或验收的工作。', prompt: '帮我梳理本周需要推进、评审或验收的工作。' },
      { title: '发现进度风险', description: '查看承诺安排中的冲突和逾期事项。', prompt: '查看我的承诺安排，并指出冲突或逾期事项。' },
    ];
  }
  if (reportsTeamScopeData(scope)) return [
    { title: '梳理工作内容', description: '整理已提交报告中的事实、产出和下一步。', prompt: '读取当前固定范围的已提交报告，整理实际进展、产出和下一步。请区分事实与未知。' },
    { title: '发现协作阻塞', description: '分析阻塞、依赖和需要协调的事项。', prompt: '分析当前范围报告中的阻塞、依赖与需要协调的事项，不进行绩效排名。' },
    { title: '辅助安排工作', description: '基于真实权限与容量生成待人工审批的建议。', prompt: '结合当前范围报告，查看我有管理权限的本团队项目、真实任务、候选人和容量，必要时生成一条待人工审批的派工提案；不能仅根据缺报推断空闲。' },
  ];
  const workScope = workProjectScopeData(scope);
  if (!workScope) return [];
  if (workScope.issueId) {
    return [
      { title: '梳理当前进展', description: '汇总现状与下一步。', prompt: `整理 ${label} 的现状和下一步。` },
      { title: '明确待确认事项', description: '列出需要确认或处理的内容。', prompt: `列出 ${label} 的待确认事项。` },
    ];
  }
  return [
    { title: '查看项目待办', description: '查看未完成事项与推进顺序。', prompt: `查看 ${label} 的未完成事项。` },
    { title: '聚焦近期重点', description: '梳理近期工作重点。', prompt: `整理 ${label} 的近期工作重点。` },
    ...(manager ? [{ title: '制定派单方案', description: '基于资格与容量生成待人工审批的建议。', prompt: `检查 ${label} 未分配的待安排任务，结合候选人职责、技能与真实容量，生成一条合理的待确认派单提案；不要跳过审批。` }] : []),
  ];
}

function scopeLabel(scope: AssistantScope): string {
  if (isPersonalScope(scope)) return '我的工作';
  const reportsScope = reportsTeamScopeData(scope);
  if (reportsScope) return `团队${{ daily: '日报', weekly: '周报', monthly: '月报' }[reportsScope.reportKind]} · ${reportsScope.date}`;
  const workScope = workProjectScopeData(scope);
  if (workScope?.issueId) return `工作项 ${workScope.issueId.slice(0, 8)}`;
  if (workScope) return `项目 ${workScope.projectId.slice(0, 8)}`;
  return `${scope.owner} / ${scope.type}`;
}

function scopeInputLabel(scope: AssistantScopeInput | AssistantScope): string {
  if (isPersonalScope(scope)) return '我的工作（当前认证用户的跨项目个人工作）';
  const reportsScope = reportsTeamScopeData(scope);
  if (reportsScope) return `${scopeLabel(scope)}（${reportsScope.personId ? '指定人员' : '全体授权人员'}，仅已提交报告）`;
  const workScope = workProjectScopeData(scope);
  if (workScope?.issueId) return `工作项 ${workScope.issueId.slice(0, 8)}（项目 ${workScope.projectId.slice(0, 8)}）`;
  if (workScope) return `项目 ${workScope.projectId.slice(0, 8)}`;
  return `${scope.owner} / ${scope.type}（契约 v${scope.contractVersion}）`;
}

function dialogueStatus(run: RunView | undefined): 'queued' | 'in_progress' | 'completed' | 'failed' | 'cancelled' {
  if (!run) return 'completed';
  switch (run.status) {
    case 'queued': return 'queued';
    case 'running': return 'in_progress';
    case 'succeeded': return 'completed';
    case 'failed': return 'failed';
    case 'cancelled': return 'cancelled';
  }
}

function clipboardImages(event: ClipboardEvent<HTMLDivElement>): File[] {
  const files: File[] = [];
  for (const item of event.clipboardData.items) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return files;
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function parseRunEvent(data: string | undefined): RunEventView | null {
  try {
    const payload = JSON.parse(data ?? '') as { event?: RunEventView };
    return payload.event && typeof payload.event.id === 'number' ? payload.event : null;
  } catch {
    return null;
  }
}

function parseStreamRun(data: string | undefined): RunView | null {
  try {
    const payload = JSON.parse(data ?? '') as { run?: RunView };
    return payload.run && typeof payload.run.id === 'string' ? payload.run : null;
  } catch {
    return null;
  }
}

function parseStreamError(data: string | undefined): string | null {
  try {
    const payload = JSON.parse(data ?? '') as { error?: { message?: unknown } };
    return typeof payload.error?.message === 'string' ? payload.error.message : null;
  } catch {
    return null;
  }
}

function runEventLabel(event: RunEventView): string {
  switch (event.type) {
    case 'read_issues': return '正在读取获权工作项。';
    case 'read_personal_summary': return '正在读取你的个人工作汇总。';
    case 'read_personal_work': return '正在读取你的跨项目工作与安排。';
    case 'own_issue_updated': return '已更新本人已确认的工作项。';
    case 'read_people': return '正在读取获权成员信息。';
    case 'read_capacity': return '正在读取项目容量。';
    case 'read_project_candidates': return '正在读取候选人的职责、技能和容量依据。';
    case 'proposal_saved': return '已创建待确认提案。';
    case 'command': return typeof event.payload.summary === 'string' ? `已执行：${event.payload.summary}。` : '已执行操作。';
    case 'command_pending': return typeof event.payload.summary === 'string' ? `待你确认：${event.payload.summary}。` : '有一项操作待你确认。';
    default: return '正在执行已授权操作。';
  }
}

function isPendingRun(run: RunView): boolean {
  return run.status === 'queued' || run.status === 'running';
}

function isTerminalEvent(event: RunEventView): boolean {
  return event.type === 'completed' || event.type === 'failed' || event.type === 'cancelled';
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
