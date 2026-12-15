import { useEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEvent, ComponentProps, DragEvent, ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  AIChatDialogue,
  AIChatInput,
  Avatar,
  Badge,
  Banner,
  Button,
  Input,
  Modal,
  Select,
  Sidebar,
  Tag,
  Toast,
  Tooltip,
} from '@douyinfe/semi-ui';
import {
  IconAlertCircle,
  IconAlertTriangle,
  IconAppCenter,
  IconArticle,
  IconAIBellLevel2,
  IconAIEditLevel2,
  IconAISearchLevel2,
  IconAIStrokedLevel3,
  IconArrowRight,
  IconArrowUp,
  IconAt,
  IconBolt,
  IconBulb,
  IconCalendar,
  IconChevronDown,
  IconCommand,
  IconEdit,
  IconHash,
  IconListView,
  IconMinimize,
  IconSend,
  IconSidebar,
  IconHistory,
  IconClose,
  IconFile,
  IconImage,
  IconPaperclip,
  IconInfoCircle,
  IconSearch,
  IconPlus,
  IconPlusCircle,
  IconRefresh,
  IconStop,
  IconUser,
  IconUserGroup,
} from '@douyinfe/semi-icons';
import type {
  AssistantArtifactView,
  AssistantCompactionView,
  AssistantDocumentInput,
  AssistantImageInput,
  AssistantModelView,
  AssistantReasoning,
  AssistantRunInputView,
  AssistantScope,
  AssistantScopeInput,
  AssistantSessionDetailView,
  AssistantSessionView,
  ProposalView,
  AssistantCommandView,
  AssistantRunStepView,
  AssistantRunThinkingView,
  RunEventView,
  RunStatus,
  RunView,
} from '@yfp/contracts';
import { assistantCommandToken, assistantMentionToken, assistantMentionTokenPattern, assistantPlainText } from '@yfp/contracts';
import { api, isApiClientError } from '@/lib/api';
import { assistantApi } from '@/lib/assistant-api';
import { formatDateTime, runStatusLabel } from '@/lib/format';
import { ModelIcon, ProviderIcon } from '@/components/model-icon';
import { modalBodyStyle } from '@/lib/form';
import { AgentActivityList, LatestAgentAction, RunResults } from '@/components/agent-activity';
import { activityQueryKey } from '@/lib/activity-api';
import { moduleAvailable, useWorkspace } from '@/components/workspace';
import { workApi } from '@/lib/work-api';
import { usePanelDraft } from '@/components/workspace-panel';
import { invalidateWorkData } from '@/components/work-view';
import { AgentWorkContext } from '@/components/agent-work-context';
import { AgentManagement } from '@/components/agent-management';
import { RunFiles } from '@/components/agent-chat/run-files';
import { Markdown, type MarkdownComponents } from '@/components/markdown';
import { LiveAnswer, ThinkingBlock, type StreamPart } from '@/components/agent-chat/live-answer';
import { isFileTool, isWriteTool, ToolActivity } from '@/components/agent-chat/tool-activity';
import { useMentionExtension, useMentionSearch } from '@/components/agent-chat/mentions';
import { CodeLinkCardList, CodeLinkCards, CodeLinkContext, useCodeLinkPreviews } from '@/components/agent-chat/code-link-cards';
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
const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;
const MAX_DOCUMENT_COUNT = 3;
/** Images and documents share the message's upload budget. */
const MAX_TOTAL_ATTACHMENT_BYTES = 12 * 1024 * 1024;
const DOCUMENT_ACCEPT = '.docx,.xlsx,.pptx,.pdf,.txt,.md,.csv,.tsv,.json,.log';
const documentNamePattern = /\.(docx|xlsx|pptx|pdf|txt|md|csv|tsv|json|log)$/i;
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
  user: { color: 'blue', name: '' },
};

const dialogueRenderConfig: ComponentProps<typeof AIChatDialogue>['dialogueRenderConfig'] = {
  renderDialogueAvatar: ({ message }) => message?.role === 'assistant'
    ? <Avatar className="agent-chat__avatar" size="extra-small" shape="square"><IconAIStrokedLevel3 /></Avatar>
    : null,
  renderDialogueTitle: ({ message, defaultTitle }) => message?.role === 'assistant' ? defaultTitle : null,
  renderDialogueAction: ({ message, defaultActionsObj }) => message?.role === 'assistant'
    && message.status === 'completed' ? defaultActionsObj?.copyNode : null,
};

/** `@` references and `/` commands travel as Markdown links; they render as chips in both directions. */
const markdownComponents: MarkdownComponents = {
  a: ({ href, children }: { href?: string; children?: ReactNode }) => {
    if (href?.startsWith('mention:')) return <span className="agent-chat__chip is-mention" title={href.slice('mention:'.length)}>{children}</span>;
    if (href?.startsWith('command:')) return <span className="agent-chat__chip is-command">{children}</span>;
    return <a href={href} rel="noreferrer" target="_blank">{children}</a>;
  },
};

/** Message text in the bubble or plain layout the dialogue gives it, rendered without Semi's code-evaluating Markdown. */
function ChatText({ text, message }: { text: string; message?: { role?: string } }) {
  const base = 'semi-ai-chat-dialogue-content';
  const layout = message?.role === 'user' ? `${base}-userBubble ${base}-user` : `${base}-no-bubble`;
  if (!text) return null;
  const body = <div className={`${base} ${layout}`}><Markdown components={markdownComponents} text={text} /></div>;
  // Code platform links the person sent show as cards under their message.
  return message?.role === 'user' ? <>{body}<CodeLinkCards className="agent-chat__link-cards" text={text} /></> : body;
}
const textItem = (item: { text?: string; refusal?: string }, message?: { role?: string }) => <ChatText message={message} text={item.text ?? item.refusal ?? ''} />;

const contentRenderers: ComponentProps<typeof AIChatDialogue>['renderDialogueContentItem'] = {
  default: (text: string, message?: { role?: string }) => <ChatText message={message} text={text} />,
  input_text: textItem,
  output_text: textItem,
  refusal: textItem,
  yfp_tools: (item: { steps: AssistantRunStepView[]; live: boolean }) => <ToolActivity live={item.live} steps={item.steps} />,
  yfp_results: (item: { runId: string; csrfToken: string }) => <RunResults csrfToken={item.csrfToken} runId={item.runId} />,
  yfp_files: (item: { runId: string }) => <RunFiles runId={item.runId} />,
  yfp_retry: (item: { runId: string; csrfToken: string }) => <RetryRun csrfToken={item.csrfToken} runId={item.runId} />,
  yfp_live: (item: { parts: StreamPart[]; queued: boolean }) => <LiveAnswer components={markdownComponents} parts={item.parts} queued={item.queued} />,
  yfp_thinking: (item: AssistantRunThinkingView) => <ThinkingBlock active={false} endedAt={item.durationMs} startedAt={0} text={item.text} />,
};

/** What a running run has streamed so far: thinking, tool calls and answer text in arrival order, rebuilt from its events. */
type RunStream = { lastEventId: number; lastEventAt: number | null; parts: StreamPart[] };

function applyStreamEvent(stream: RunStream | undefined, event: RunEventView): RunStream {
  const current = stream ?? { lastEventId: 0, lastEventAt: null, parts: [] };
  if (event.id <= current.lastEventId) return current;
  // A retry starts a new attempt: what the failed one streamed is dropped.
  if (event.type === 'queued') return { lastEventId: event.id, lastEventAt: Date.parse(event.createdAt), parts: [] };
  const payload = event.payload;
  const at = Date.parse(event.createdAt);
  const parts = current.parts.slice();
  const last = parts.at(-1);
  // Thinking ends when the model starts answering or calls a tool.
  const closeThinking = () => {
    if (last?.kind === 'thinking' && last.endedAt === null) parts[parts.length - 1] = { ...last, endedAt: at };
  };
  if (event.type === 'thinking_delta' && typeof payload.delta === 'string') {
    if (last?.kind === 'thinking' && last.endedAt === null) parts[parts.length - 1] = { ...last, text: last.text + payload.delta };
    // Some providers send thinking as one summary, so it is timed from the event before it rather than its first delta.
    else parts.push({ kind: 'thinking', text: payload.delta, startedAt: current.lastEventAt ?? at, endedAt: null });
  } else if (event.type === 'model_delta' && typeof payload.delta === 'string') {
    closeThinking();
    if (last?.kind === 'text') parts[parts.length - 1] = { ...last, text: last.text + payload.delta };
    else parts.push({ kind: 'text', text: payload.delta });
  } else if (event.type === 'tool_started' && typeof payload.toolCallId === 'string' && typeof payload.toolName === 'string') {
    closeThinking();
    parts.push({ kind: 'tool', step: {
      toolCallId: payload.toolCallId, toolName: payload.toolName, status: 'running',
      args: typeof payload.args === 'string' ? payload.args : null, durationMs: null, startedAt: event.createdAt,
    } });
  } else if (event.type === 'tool_finished' && typeof payload.toolCallId === 'string') {
    const index = parts.findIndex(part => part.kind === 'tool' && part.step.toolCallId === payload.toolCallId);
    const part = parts[index];
    if (part?.kind === 'tool') parts[index] = { kind: 'tool', step: {
      ...part.step, status: payload.isError === true ? 'failed' : 'succeeded',
      durationMs: typeof payload.durationMs === 'number' ? payload.durationMs : null,
    } };
  } else return { ...current, lastEventId: event.id, lastEventAt: at };
  return { lastEventId: event.id, lastEventAt: at, parts };
}

function streamSteps(stream: RunStream | undefined): AssistantRunStepView[] {
  return stream?.parts.flatMap(part => part.kind === 'tool' ? [part.step] : []) ?? [];
}

/** The live parts to show for a running run; the run's own steps fill in when the stream joined late. */
function liveParts(run: RunView, stream: RunStream | undefined): StreamPart[] {
  if (stream && streamSteps(stream).length >= run.steps.length) return stream.parts;
  const text = stream?.parts.flatMap(part => part.kind === 'text' ? [part.text] : []).join('') ?? '';
  return [...run.steps.map(step => ({ kind: 'tool' as const, step })), ...(text ? [{ kind: 'text' as const, text }] : [])];
}

const reasoningNames: Record<AssistantReasoning, string> = {
  default: '默认', off: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大',
};
const speedModeNames: Record<string, string> = {
  fast: '快速', priority: '优先', flex: '弹性（更便宜、更慢）', pro: '专业', ultrafast: '极速',
};

function modeLabel(name: string): string {
  return speedModeNames[name] ?? name;
}

/** Thinking levels offered for a model: the catalog's levels, or the common ones when the catalog does not say. */
function reasoningChoices(model: AssistantModelView): Array<{ label: string; value: AssistantReasoning }> {
  const levels = model.reasoningLevels ?? (model.reasoning === 'off' ? [] : ['off', 'low', 'medium', 'high'] as AssistantReasoning[]);
  if (levels.length === 0 || (levels.length === 1 && levels[0] === 'off')) return [];
  return [
    { label: `默认${model.reasoning !== 'default' ? `（${reasoningNames[model.reasoning]}）` : ''}`, value: 'default' as const },
    ...levels.filter(level => level !== 'default').map(level => ({ label: reasoningNames[level], value: level })),
  ].filter((choice, index, all) => all.findIndex(other => other.value === choice.value) === index);
}

function reasoningShortLabel(value: AssistantReasoning | undefined, model: AssistantModelView): string {
  const effective = !value || value === 'default' ? model.reasoning : value;
  return `思考 · ${effective === 'default' ? '默认' : reasoningNames[effective]}`;
}

const reasoningHints: Record<AssistantReasoning, string> = {
  default: '跟随模型配置', off: '直接回答', minimal: '最快', low: '简单问题', medium: '日常分析',
  high: '复杂规划', xhigh: '疑难问题', max: '不计成本',
};

/** The look shared by the composer's model, thinking and speed controls. */
function ComposerChip({ active = false, arrow = true, disabled = false, icon, label, tone }: {
  active?: boolean;
  arrow?: boolean;
  disabled?: boolean;
  icon: ReactNode;
  label: string;
  tone: 'ai' | 'reasoning' | 'fast';
}) {
  return <span className={`agent-chip is-${tone}${active ? ' is-active' : ''}${disabled ? ' is-disabled' : ''}`}>
    <span className="agent-chip__icon">{icon}</span>
    <span className="agent-chip__label">{label}</span>
    {arrow ? <IconChevronDown className="agent-chip__arrow" /> : null}
  </span>;
}

/** Models grouped by provider, providers and models in name order. */
function modelGroups(models: AssistantModelView[]): AssistantModelView[][] {
  const groups = new Map<string, AssistantModelView[]>();
  for (const model of [...models].sort((left, right) => left.providerName.localeCompare(right.providerName) || left.name.localeCompare(right.name))) {
    groups.set(model.providerId, [...groups.get(model.providerId) ?? [], model]);
  }
  return [...groups.values()];
}

function modelProvider(model: AssistantModelView) {
  return { catalogId: model.providerCatalogId, name: model.providerName, kind: model.provider };
}

/** Icons for the built-in `/` commands; commands added later (MCP, custom skills) use the generic one. */
const commandIcons: Record<string, ReactNode> = {
  'work-overview': <IconAppCenter />,
  'risk-scan': <IconAlertTriangle />,
  'week-plan': <IconCalendar />,
  'create-issue': <IconPlusCircle />,
  'assign-suggest': <IconUserGroup />,
  'report-draft': <IconEdit />,
  'team-digest': <IconArticle />,
};

const emptyLinkSet: ReadonlySet<string> = new Set();

/** Turns `@` mention nodes and the chosen `/` command into the tokens the server understands. */
function serializeInput(contents: Array<{ type: string; [key: string]: unknown }>): string {
  return contents.map(content => {
    if (content.type === 'text' && typeof content.text === 'string') return content.text;
    if (content.type === 'mention' && typeof content.id === 'string' && typeof content.label === 'string') {
      const [type, id] = content.id.split('/');
      return type && id ? `${assistantMentionToken(content.label, type, id)} ` : `@${content.label}`;
    }
    if (content.type === 'skillSlot' && typeof content.value === 'string' && typeof content.label === 'string') {
      return `${assistantCommandToken(content.label, content.value)} `;
    }
    return '';
  }).join('');
}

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
  /** A reference placed in the empty composer once, e.g. the task the person came from. `id` is `type/uuid`. */
  initialMention?: { id: string; label: string } | null;
  /** Text placed in the empty composer once, after `initialMention`. */
  initialPrompt?: string;
  /**
   * Offered when a conversation in “我的工作” names a project with `@`: that range reads only, so making or changing
   * work in the project needs a conversation in the project's range. Gets the project and the request without it.
   */
  onSwitchToProject?: (project: { id: string; label: string }, request: string) => void;
  /** The side tab to open first in the workspace presentation, e.g. `management` from 我的工作. */
  initialContextTab?: string;
};

type DraftImage = AssistantImageInput & {
  bytes: number;
  id: string;
};

type DraftDocument = AssistantDocumentInput & {
  bytes: number;
  id: string;
};

type PendingMessage = {
  clientMessageId: string;
  content: string;
  draftRevision: number;
  images: AssistantImageInput[];
  documents: AssistantDocumentInput[];
  modelId: string;
  reasoning?: AssistantReasoning;
  mode?: string | null;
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


export function AgentAssistant({ open, suggestedScope, presentation = 'panel', initialSessionId = null, onSessionChange, workspaceToolbar, initialMention = null, initialPrompt = '', onSwitchToProject, initialContextTab }: AgentAssistantProps) {
  const { refreshSession, session: workspaceSession, workAuthorizationEpoch } = useWorkspace();
  const queryClient = useQueryClient();
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(initialSessionId);
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [draftImages, setDraftImages] = useState<DraftImage[]>([]);
  const [draftDocuments, setDraftDocuments] = useState<DraftDocument[]>([]);
  const [draftClientMessageId, setDraftClientMessageId] = useState<string | null>(null);
  const [draftResetKey, setDraftResetKey] = useState(0);
  const [draftWorkAuthorizationEpoch, setDraftWorkAuthorizationEpoch] = useState(workAuthorizationEpoch);
  const [formError, setFormError] = useState<string | null>(null);
  const [runEvents, setRunEvents] = useState<Record<string, RunEventView>>({});
  const [runStreams, setRunStreams] = useState<Record<string, RunStream>>({});
  const [streamErrors, setStreamErrors] = useState<Record<string, string>>({});
  const [compaction, setCompaction] = useState<AssistantCompactionView | null>(null);
  const [runInputs, setRunInputs] = useState<Record<string, AssistantRunInputView>>({});
  const [runInputErrors, setRunInputErrors] = useState<Record<string, string>>({});
  const [steerKind, setSteerKind] = useState<AssistantRunInputView['kind']>('steer');
  // Per-message choices; null/undefined fall back to the model's configured reasoning and speed.
  const [reasoningChoice, setReasoningChoice] = useState<AssistantReasoning | null>(null);
  const [modeChoice, setModeChoice] = useState<string | null | undefined>(undefined);
  const draftRef = useRef('');
  const draftImagesRef = useRef<DraftImage[]>([]);
  const draftDocumentsRef = useRef<DraftDocument[]>([]);
  const draftRevisionRef = useRef(0);
  const selectedSessionIdRef = useRef<string | null>(initialSessionId);
  const workAuthorizationEpochRef = useRef(workAuthorizationEpoch);
  usePanelDraft(`${presentation}-agent-input`, Boolean(draft.trim()) || draftImages.length > 0 || draftDocuments.length > 0, 'agent');
  const capabilitiesQuery = useQuery({
    queryKey: ['assistant', 'capabilities'],
    queryFn: assistantApi.capabilities,
    enabled: open,
  });

  const allowedModelIds = workspaceSession.agent.modelIds;
  const modelsQuery = useQuery({
    queryKey: ['assistant', 'models'],
    queryFn: assistantApi.models,
    enabled: open,
    // The server refuses other models; only offer the ones the person's Agent policy allows.
    select: models => allowedModelIds.length === 0 ? models : models.filter(model => allowedModelIds.includes(model.id)),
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
    refetchInterval: query => query.state.data?.runs.some(isPendingRun) ? 4_000 : false,
  });
  const commandScope = selectedSessionId
    ? selectedSessionQuery.data?.id === selectedSessionId ? selectedSessionQuery.data.scope : null
    : suggestedScope?.scope ?? null;
  const commandsQuery = useQuery({
    queryKey: ['assistant', 'commands', JSON.stringify(commandScope)],
    queryFn: () => assistantApi.commands(workspaceSession.csrfToken, commandScope!),
    enabled: open && Boolean(commandScope),
    staleTime: 5 * 60_000,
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
  workAuthorizationEpochRef.current = workAuthorizationEpoch;
  const draftHasContent = Boolean(draft.trim()) || draftImages.length > 0 || draftDocuments.length > 0;
  const draftStale = draftHasContent && draftWorkAuthorizationEpoch !== workAuthorizationEpoch;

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
    draftDocumentsRef.current = [];
    setDraft('');
    setDraftImages([]);
    setDraftDocuments([]);
    setDraftClientMessageId(null);
    setDraftResetKey(value => value + 1);
    setDraftWorkAuthorizationEpoch(workAuthorizationEpochRef.current);
  }

  const sendMessage = useMutation({
    mutationFn: ({ sessionId, scopeVersion, content, clientMessageId, draftRevision, images, documents, modelId, reasoning, mode, workAuthorizationEpoch: _workAuthorizationEpoch }: PendingMessage & {
      originSessionId: string | null;
      scopeVersion: number;
      sessionId: string;
    }) => assistantApi.sendMessage(sessionId, workspaceSession.csrfToken, {
      content,
      clientMessageId,
      expectedScopeVersion: scopeVersion,
      images,
      ...(documents.length > 0 ? { documents } : {}),
      modelId,
      ...(reasoning ? { reasoning } : {}),
      ...(mode !== undefined ? { mode } : {}),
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
      clearSubmittedDraft();
      Toast.success({ content: input.kind === 'steer' ? '已发给 Agent，会在下一步读取。' : '已排队，当前回答结束后处理。', stack: true });
      setRunInputs(previous => ({ ...previous, [input.runId]: input }));
      setRunInputErrors(previous => {
        const { [input.runId]: _error, ...remaining } = previous;
        return remaining;
      });
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'session', selectedSessionId] });
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'runs'] });
    },
    onError: (error, input) => {
      setRunInputErrors(previous => ({ ...previous, [input.runId]: errorMessage(error, '无法提交运行输入') }));
      setFormError(errorMessage(error, '无法把补充内容发给正在运行的 Agent'));
    },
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
        setRunStreams(previous => ({ ...previous, [runId]: applyStreamEvent(previous[runId], runEvent) }));
        if (isTerminalEvent(runEvent)) source.close();
        if (runEvent.type === 'command' || runEvent.type === 'command_pending' || isTerminalEvent(runEvent)) void queryClient.invalidateQueries({ queryKey: activityQueryKey });
        // Streaming text and tool progress are kept locally; only state changes refresh the session.
        if (runEvent.type === 'model_delta' || runEvent.type === 'thinking_delta' || runEvent.type === 'tool_started' || runEvent.type === 'tool_finished') return;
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

  function draftIsEmpty() {
    return !draftRef.current.trim() && draftImagesRef.current.length === 0 && draftDocumentsRef.current.length === 0;
  }

  function updateDraft(value: string) {
    const wasEmpty = draftIsEmpty();
    if (draftRef.current !== value) markDraftChanged();
    draftRef.current = value;
    setDraft(value);
    if (wasEmpty && !draftIsEmpty()) {
      setDraftWorkAuthorizationEpoch(workAuthorizationEpochRef.current);
    }
    if (formError) setFormError(null);
  }

  async function addDraftImages(files: File[]) {
    const originatingWorkAuthorizationEpoch = workAuthorizationEpochRef.current;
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
      const wasEmpty = draftIsEmpty();
      draftImagesRef.current = next;
      setDraftImages(next);
      if (wasEmpty) {
        setDraftWorkAuthorizationEpoch(originatingWorkAuthorizationEpoch);
      }
      markDraftChanged();
    }
    if (failures.length > 0) setFormError(failures.join(' '));
    else if (formError) setFormError(null);
  }

  /** Pasted, dropped or picked files: images go to the model as images, documents as extracted text. */
  function addDraftFiles(files: File[]) {
    const images = files.filter(file => file.type.startsWith('image/'));
    const documents = files.filter(file => !file.type.startsWith('image/'));
    if (images.length > 0) void addDraftImages(images);
    if (documents.length > 0) void addDraftDocuments(documents);
  }

  async function addDraftDocuments(files: File[]) {
    const originatingWorkAuthorizationEpoch = workAuthorizationEpochRef.current;
    const next = [...draftDocumentsRef.current];
    let totalBytes = next.reduce((total, document) => total + document.bytes, 0)
      + draftImagesRef.current.reduce((total, image) => total + image.bytes, 0);
    const failures: string[] = [];
    for (const file of files) {
      if (!documentNamePattern.test(file.name)) {
        failures.push(`${file.name || '该文件'} 不是支持的格式；可添加 Word、Excel、PowerPoint（.docx/.xlsx/.pptx）、PDF 或文本文件。`);
        continue;
      }
      if (file.size > MAX_DOCUMENT_BYTES) {
        failures.push(`${file.name} 超过 8 MiB。`);
        continue;
      }
      if (next.length >= MAX_DOCUMENT_COUNT) {
        failures.push(`每条消息最多添加 ${MAX_DOCUMENT_COUNT} 个文件。`);
        break;
      }
      if (totalBytes + file.size > MAX_TOTAL_ATTACHMENT_BYTES) {
        failures.push('图片与文件总大小不能超过 12 MiB。');
        continue;
      }
      try {
        next.push({ data: await fileToBase64(file), bytes: file.size, id: crypto.randomUUID(), name: file.name.trim().slice(0, 255) });
        totalBytes += file.size;
      } catch {
        failures.push(`${file.name} 无法读取。`);
      }
    }
    if (next.length !== draftDocumentsRef.current.length) {
      const wasEmpty = draftIsEmpty();
      draftDocumentsRef.current = next;
      setDraftDocuments(next);
      if (wasEmpty) setDraftWorkAuthorizationEpoch(originatingWorkAuthorizationEpoch);
      markDraftChanged();
    }
    if (failures.length > 0) setFormError(failures.join(' '));
    else if (formError) setFormError(null);
  }

  function removeDraftDocument(documentId: string) {
    const next = draftDocumentsRef.current.filter(document => document.id !== documentId);
    if (next.length === draftDocumentsRef.current.length) return;
    draftDocumentsRef.current = next;
    setDraftDocuments(next);
    markDraftChanged();
    if (formError) setFormError(null);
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
    if (modelId !== selectedModelId) {
      markDraftChanged();
      setReasoningChoice(null);
      setModeChoice(undefined);
    }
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
    const activeRun = current?.runs.filter(isPendingRun).at(-1);
    if (activeRun) {
      if (draftImagesRef.current.length > 0 || draftDocumentsRef.current.length > 0) {
        setFormError('Agent 运行中只能补充文字；图片和文件请在本次回答结束后发送。');
        return;
      }
      if (!content || submitRunInput.isPending) return;
      if (!requireExecutionCapability(current?.scope ?? null)) return;
      setFormError(null);
      submitRunInput.mutate({ runId: activeRun.id, kind: steerKind, content });
      return;
    }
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
    if (!content && draftImagesRef.current.length === 0 && draftDocumentsRef.current.length === 0) {
      setFormError('请输入问题，或添加图片、文件。');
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
    const pendingMessage: PendingMessage = {
      clientMessageId,
      content,
      draftRevision: draftRevisionRef.current,
      images: draftImagesRef.current.map(({ bytes: _bytes, id: _id, ...image }) => image),
      documents: draftDocumentsRef.current.map(({ bytes: _bytes, id: _id, ...document }) => document),
      modelId: selectedModelId,
      ...(reasoningChoice ? { reasoning: reasoningChoice } : {}),
      ...(modeChoice !== undefined ? { mode: modeChoice } : {}),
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
      title: content ? assistantPlainText(content).trim().slice(0, 60) : sessionTitleFor(suggestedScope),
    });
  }


  return <AssistantPanel
    initialMention={initialMention}
    initialPrompt={initialPrompt}
    onSwitchToProject={onSwitchToProject}
    cancelPending={cancelRun.isPending}
    commands={commandsQuery.data ?? []}
    createPending={createSession.isPending}
    runStreams={runStreams}
    steerKind={steerKind}
    onSteerKindChange={setSteerKind}
    reasoningChoice={reasoningChoice}
    onReasoningChange={setReasoningChoice}
    modeChoice={modeChoice}
    onModeChange={setModeChoice}
    detail={detail}
    detailError={selectedSessionQuery.isError ? selectedSessionQuery.error : null}
    compaction={compaction?.sessionId === detail?.id ? compaction : null}
    compactPending={compactSession.isPending}
    detailLoading={Boolean(selectedSessionId) && selectedSessionQuery.isPending}
    draft={draft}
    draftImages={draftImages}
    draftDocuments={draftDocuments}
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
    initialContextTab={initialContextTab}
    workspaceToolbar={workspaceToolbar}
    onAddImages={addDraftImages}
    onAddFiles={addDraftFiles}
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
    onRemoveDocument={removeDraftDocument}
    onRetryDetail={() => void selectedSessionQuery.refetch()}
    onRetryModels={() => void modelsQuery.refetch()}
    onSelectSession={id => {
      selectSession(id);
      setFormError(null);
    }}
    onSend={submitMessage}
    runEvents={runEvents}
    runs={runsQuery.data ?? []}
    runsError={runsQuery.isError ? runsQuery.error : null}
    runsLoading={runsQuery.isPending}
    selectedModel={selectedModel}
    selectedModelId={selectedModelId}
    selectedSessionId={selectedSessionId}
    sendPending={sendMessage.isPending || createSession.isPending}
    sessions={sessionsQuery.data ?? []}
    runInputPending={submitRunInput.isPending}
    sessionsError={sessionsQuery.isError ? sessionsQuery.error : null}
    sessionsLoading={sessionsQuery.isPending}
    streamErrors={streamErrors}
    suggestedScope={suggestedScope}
    workspaceCsrfToken={workspaceSession.csrfToken}
    workspaceIsAdmin={workspaceSession.isAdmin}
    agentBlockedReason={workspaceSession.agent.blockedReason}
  />;
}

type AssistantPanelProps = {
  initialMention: { id: string; label: string } | null;
  initialPrompt: string;
  onSwitchToProject?: (project: { id: string; label: string }, request: string) => void;
  cancelPending: boolean;
  capabilitiesError: unknown;
  capabilitiesLoading: boolean;
  commands: AssistantCommandView[];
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
  draftDocuments: DraftDocument[];
  draftResetKey: number;
  draftStale: boolean;
  formError: string | null;
  executionAvailable: boolean;
  models: AssistantModelView[];
  modelsError: unknown;
  modelsLoading: boolean;
  open: boolean;
  presentation: 'panel' | 'workspace';
  initialContextTab?: string;
  workspaceToolbar?: ReactNode;
  onAddImages: (files: File[]) => void;
  onAddFiles: (files: File[]) => void;
  onCancelRun: (runId: string) => void;
  onCompactSession: () => void;
  onCreate: () => void;
  onDiscardDraft: () => void;
  onDraftChange: (value: string) => void;
  onModelChange: (modelId: string | null) => void;
  onNewSession: () => void;
  onRemoveImage: (imageId: string) => void;
  onRemoveDocument: (documentId: string) => void;
  onRetryDetail: () => void;
  onRetryModels: () => void;
  onSelectSession: (id: string) => void;
  onSend: () => void;
  onSteerKindChange: (kind: AssistantRunInputView['kind']) => void;
  reasoningChoice: AssistantReasoning | null;
  onReasoningChange: (reasoning: AssistantReasoning | null) => void;
  modeChoice: string | null | undefined;
  onModeChange: (mode: string | null | undefined) => void;
  runEvents: Record<string, RunEventView>;
  runInputPending: boolean;
  runStreams: Record<string, RunStream>;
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
  steerKind: AssistantRunInputView['kind'];
  streamErrors: Record<string, string>;
  suggestedScope: AgentSuggestedScope | null;
  workspaceCsrfToken: string;
  workspaceIsAdmin: boolean;
  agentBlockedReason: string | null;
};

const contextPanelStorageKey = 'yfp.agent.context-panel';

function readContextPanelOpen(): boolean {
  try {
    return window.localStorage.getItem(contextPanelStorageKey) !== 'closed';
  } catch {
    return true;
  }
}

function AssistantPanel({
  initialMention,
  initialPrompt,
  onSwitchToProject,
  cancelPending,
  capabilitiesError,
  capabilitiesLoading,
  commands,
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
  draftDocuments,
  draftResetKey,
  draftStale,
  formError,
  executionAvailable,
  models,
  modelsError,
  modelsLoading,
  open,
  presentation,
  initialContextTab,
  workspaceToolbar,
  onAddImages,
  onAddFiles,
  onCancelRun,
  onCompactSession,
  onCreate,
  onDiscardDraft,
  onDraftChange,
  onModelChange,
  onNewSession,
  onRemoveImage,
  onRemoveDocument,
  onRetryDetail,
  onRetryModels,
  onSelectSession,
  onSend,
  onSteerKindChange,
  reasoningChoice,
  onReasoningChange,
  modeChoice,
  onModeChange,
  runEvents,
  runInputPending,
  runStreams,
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
  steerKind,
  streamErrors,
  suggestedScope,
  workspaceCsrfToken,
  workspaceIsAdmin,
  agentBlockedReason,
}: AssistantPanelProps) {
  const { workAvailable, workContext } = useWorkspace();
  const projects = workContext?.projects ?? [];
  const [historyOpen, setHistoryOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [contextPanelOpen, setContextPanelOpen] = useState(() => Boolean(initialContextTab) || readContextPanelOpen());
  const [workspacePane, setWorkspacePane] = useState<'history' | 'conversation' | 'context'>('conversation');
  const [workspaceContextTab, setWorkspaceContextTab] = useState(initialContextTab ?? 'work');
  const workspace = presentation === 'workspace';
  useEffect(() => {
    if (open) return;
    setHistoryOpen(false);
    setActivityOpen(false);
    setContextOpen(false);
  }, [open]);
  const inputRef = useRef<AIChatInput>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const documentInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.getEditor().setEditable(!draftStale);
  }, [draftStale]);
  const insertedMention = useRef<string | null>(null);
  useEffect(() => {
    const key = `${initialMention?.id ?? ''}|${initialPrompt}`;
    if ((!initialMention && !initialPrompt) || insertedMention.current === key || draftStale) return;
    const editor = inputRef.current?.getEditor();
    if (!editor || !editor.isEmpty) return;
    insertedMention.current = key;
    editor.chain().focus('end').insertContent([
      ...initialMention ? [{ type: 'mention', attrs: { id: initialMention.id, label: initialMention.label } }, { type: 'text', text: ' ' }] : [],
      ...initialPrompt ? [{ type: 'text', text: initialPrompt }] : [],
    ]).run();
  });
  const sessionScope = detail?.scope ?? null;
  const activeRuns = detail?.runs.filter(isPendingRun) ?? [];
  const running = activeRuns.length > 0;
  const scopeMismatch = Boolean(sessionScope && suggestedScope && !scopesEqual(sessionScope, suggestedScope.scope));
  const promptScope = selectedSessionId ? sessionScope : suggestedScope?.scope;
  const sessionScopeLabel = useScopeLabel(sessionScope);
  const promptLabel = sessionScope ? sessionScopeLabel : suggestedScope?.label ?? '';
  const promptWorkScope = workProjectScopeData(promptScope);
  const scopeManager = Boolean(promptWorkScope && projects.some(project => project.id === promptWorkScope.projectId && project.role === 'manager'));
  const managementProjectId = scopeManager ? promptWorkScope?.projectId ?? null : null;
  const capabilityUnavailable = Boolean(promptScope) && !reportsExecutionDisabled && !capabilitiesLoading && !capabilitiesError && !executionAvailable;
  const mentionSearch = useMentionSearch(promptScope ?? null, workspaceCsrfToken);
  const mention = useMentionExtension(mentionSearch);
  const codeLinkContext = useMemo(() => ({ csrfToken: workspaceCsrfToken, projectId: promptWorkScope?.projectId ?? null }), [workspaceCsrfToken, promptWorkScope?.projectId]);
  const [dismissedLinks, setDismissedLinks] = useState<{ key: number; urls: ReadonlySet<string> }>({ key: draftResetKey, urls: new Set() });
  const dismissedLinkUrls = dismissedLinks.key === draftResetKey ? dismissedLinks.urls : emptyLinkSet;
  const dismissLink = (url: string) => setDismissedLinks({ key: draftResetKey, urls: new Set([...dismissedLinkUrls, url]) });
  const draftLinks = useCodeLinkPreviews(draft, codeLinkContext, { dismissed: dismissedLinkUrls, debounceMs: 400 });
  const skills = useMemo(() => commands.map(command => ({ value: command.key, label: command.label, description: command.owner === 'custom' ? (command.description ? `我的命令 · ${command.description}` : '我的命令') : command.description })), [commands]);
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
    // Only this conversation's proposals, by id, instead of every proposal the projects ever had.
    queryFn: async () => (await Promise.all(proposalProjectIds.map(id => api.proposals(id, { ids: proposalArtifactIds.slice(0, 100).join(","), limit: 100 })))).flatMap(page => page.items),
    enabled: workAvailable && open && proposalProjectIds.length > 0 && proposalArtifactIds.length > 0,
  });
  const assistantProposals = useMemo(() => {
    const artifactIds = new Set(proposalArtifactIds);
    return (proposalsQuery.data ?? []).filter(proposal => artifactIds.has(proposal.id));
  }, [proposalArtifactIds, proposalsQuery.data]);
  const pendingProposals = assistantProposals.filter(proposal => proposal.status === 'pending').length;
  const imageModelMismatch = draftImages.length > 0 && Boolean(selectedModel && !selectedModel.supportsImages);
  const hasImageHistory = detail?.messages.some(message => message.images.length > 0) ?? false;
  const currentRunStopped = Boolean(activeRuns.at(-1) && !reportsAvailable && reportsTeamScopeData(activeRuns.at(-1)?.scope ?? null));
  const hasDraft = draft.trim().length > 0;
  // The editor reads its placeholder lazily, so it follows the run state without being recreated.
  const placeholderRef = useRef('');
  placeholderRef.current = running
    ? steerKind === 'steer' ? '补充指示，Agent 会在下一步读取…' : '补充事项，当前回答结束后处理…'
    : '向 Agent 提问，@ 引用工作，/ 使用命令…';
  const canSend = running
    ? hasDraft && !runInputPending && !currentRunStopped && !draftStale && draft.length <= 8_000
    : !draftStale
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
      && (hasDraft || draftImages.length > 0 || draftDocuments.length > 0)
      && draft.length <= 8_000
      && Boolean(detail || suggestedScope);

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

  function insertTrigger(trigger: '@' | '/') {
    const editor = inputRef.current?.getEditor();
    if (!editor || draftStale) return;
    const before = editor.state.doc.textBetween(Math.max(0, editor.state.selection.from - 1), editor.state.selection.from);
    editor.chain().focus().insertContent(before && !/\s/.test(before) ? ` ${trigger}` : trigger).run();
  }

  function toggleContextPanel() {
    const next = !contextPanelOpen;
    setContextPanelOpen(next);
    try {
      window.localStorage.setItem(contextPanelStorageKey, next ? 'open' : 'closed');
    } catch {
      // The panel state is only a convenience.
    }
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
    if (files.length > 0) onAddFiles(files);
  }

  // “我的工作” reads only; a project named with `@` there is offered as the range to continue in.
  const mentionedProject = useMemo(() => {
    if (!onSwitchToProject || !sessionScope || !isPersonalScope(sessionScope)) return null;
    const lastAsked = [...detail?.messages ?? []].reverse().find(message => message.role === 'user')?.content ?? '';
    for (const match of lastAsked.matchAll(new RegExp(assistantMentionTokenPattern.source, 'g'))) {
      const [token, label, type, id] = match;
      if (type !== 'work.project' || !label || !id) continue;
      if (!projects.some(project => project.id === id && !project.archived)) continue;
      return { project: { id, label }, request: assistantPlainText(lastAsked.replace(token, '')).trim() };
    }
    return null;
  }, [detail?.messages, onSwitchToProject, projects, sessionScope]);

  const notices = <>
    {mentionedProject && onSwitchToProject ? <Banner bordered closeIcon={null} description={<span>
      这个对话在“我的工作”范围内，只能查看，不能新建或修改工作项。要在「{mentionedProject.project.label}」里新建或修改工作项，请换到该项目的范围继续。
      <Button onClick={() => onSwitchToProject(mentionedProject.project, mentionedProject.request)} size="small" theme="borderless">切换到该项目</Button>
    </span>} fullMode={false} type="info" /> : null}
    {agentBlockedReason ? <Banner bordered closeIcon={null} description={agentBlockedReason} fullMode={false} title="暂时无法发送" type="warning" /> : null}
    {scopeMismatch && sessionScope && suggestedScope ? <Banner bordered description={`当前页面为 ${suggestedScope.label}；此会话固定在 ${sessionScopeLabel}。如需切换范围，请新建对话。`} fullMode={false} type="info" /> : null}
    {reportsExecutionDisabled ? <Banner bordered closeIcon={null} description="工作报告已停用。会话与历史仍可查看；你的本地 Agent 输入未提交，重新启用后也不会自动发送。" fullMode={false} title="报告范围已停止执行" type="warning" /> : null}
    {draftStale ? <Banner bordered closeIcon={null} description={<span>Work 访问范围已在当前输入开始后变更。输入仍保留且不会发送；放弃后可按当前范围重新输入。<Button onClick={onDiscardDraft} size="small" theme="borderless">放弃当前输入</Button></span>} fullMode={false} title="Agent 输入版本已过期" type="warning" /> : null}
    {capabilitiesError ? <p className="agent-chat__notice" role="alert"><IconAlertCircle />无法确认已部署的助手能力；普通执行已停用，会话、历史和设置仍可使用。</p> : null}
    {capabilityUnavailable ? <p className="agent-chat__notice" role="status"><IconAlertCircle />当前范围没有可用的助手能力。普通执行已停用；会话、历史和设置仍可使用。</p> : null}
    {modelsError ? <p className="agent-chat__notice" role="alert"><IconAlertCircle />无法加载可用模型。<Button onClick={onRetryModels} size="small" theme="borderless" type="tertiary">重试</Button></p> : null}
    {!modelsLoading && !modelsError && models.length === 0 ? <p className="agent-chat__notice" role="status"><IconAlertCircle />尚无可用模型。{workspaceIsAdmin ? <Link to="/admin?tab=models">配置 AI 模型</Link> : '请联系组织管理员配置。'}</p> : null}
    {!modelsLoading && !modelsError && selectedModelId && !selectedModel ? <p className="agent-chat__notice" role="alert"><IconAlertCircle />此会话上次使用的模型已不可用；请在下方选择可用模型。</p> : null}
    {formError ? <Banner bordered description={formError} fullMode={false} title="助手操作未完成" type="danger" /> : null}
    {compaction ? <CompactionResult compaction={compaction} /> : null}
  </>;

  const conversation = <CodeLinkContext.Provider value={codeLinkContext}><section className="agent-chat" aria-label="Agent 助手">
    <header className="agent-chat__header">
      <div className="agent-chat__heading">
        <h2 className="agent-chat__title">{detail ? assistantPlainText(detail.title) : '新对话'}</h2>
        <button className="agent-chat__scope" onClick={() => setContextOpen(true)} type="button" aria-label="查看会话范围">
          <IconHash />{sessionScope ? sessionScopeLabel : suggestedScope?.label ?? '未选择范围'}
        </button>
        {running ? <span className="agent-chat__live"><span />运行中</span> : null}
      </div>
      <div className="agent-chat__actions">
        {!workspace ? <Tooltip content="历史会话"><Button aria-label="历史会话" icon={<IconHistory />} onClick={() => setHistoryOpen(true)} theme="borderless" type="tertiary" /></Tooltip> : null}
        {detail ? <Tooltip content="压缩上下文：把较早的对话压缩成摘要，节省上下文"><Button aria-label="压缩上下文" disabled={compactPending || reportsExecutionDisabled || running} icon={<IconMinimize />} loading={compactPending} onClick={onCompactSession} theme="borderless" type="tertiary" /></Tooltip> : null}
        {!workspace && detail ? <Tooltip content="操作、运行与提案"><Button aria-label="操作、运行与提案" icon={<IconListView />} onClick={() => setActivityOpen(true)} theme="borderless" type="tertiary" /></Tooltip> : null}
        {workspace ? <Tooltip content={contextPanelOpen ? '收起工作面板' : '展开工作面板'}>
          <Badge count={pendingProposals || undefined} type="warning">
            <Button aria-label="工作面板" aria-pressed={contextPanelOpen} className="agent-chat__panel-toggle" icon={<IconSidebar />} onClick={toggleContextPanel} theme={contextPanelOpen ? 'light' : 'borderless'} type="tertiary" />
          </Badge>
        </Tooltip> : null}
        {suggestedScope && !workspace ? <Button disabled={reportsExecutionDisabled} icon={<IconPlus />} loading={createPending} onClick={onCreate} size="small" theme="light">新对话</Button> : null}
      </div>
    </header>
    <div className="agent-chat__scroll">
      <div className="agent-chat__thread">
        <div className="agent-chat__notices">{notices}</div>
        <Conversation
          detail={detail}
          detailError={detailError}
          detailLoading={detailLoading}
          emptySuggestions={emptySuggestions}
          onFillDraft={fillDraft}
          onRetry={onRetryDetail}
          runStreams={runStreams}
          streamErrors={streamErrors}
          workspace={workspace}
        />
      </div>
    </div>
    <section className="agent-chat__composer" aria-label="向 Agent 发送消息">
      <LatestAgentAction csrfToken={workspaceCsrfToken} />
      <div className="agent-chat__drop-target" onDragOver={event => event.preventDefault()} onDrop={captureDrop}>
        <AIChatInput
          canSend={canSend}
          className={`agent-chat__input${running ? ' is-running' : ''}`}
          clearContentOnGenerating={false}
          extensions={[mention.extension]}
          generating={false}
          keepSkillAfterSend={false}
          key={draftResetKey}
          onContentChange={contents => onDraftChange(serializeInput(contents))}
          onMessageSend={onSend}
          onPaste={capturePaste}
          placeholder={() => placeholderRef.current}
          ref={inputRef}
          renderConfigureArea={() => <div className="agent-chat__configure" aria-label="消息设置">
            <span className="sr-only" id="agent-assistant-model-label">选择模型</span>
            <Select
              aria-labelledby="agent-assistant-model-label"
              disabled={draftStale || modelsLoading || Boolean(modelsError) || models.length === 0 || running}
              dropdownClassName="agent-chat__menu"
              dropdownStyle={{ width: 300 }}
              filter={models.length > 8}
              maxHeight={360}
              position="topLeft"
              triggerRender={() => <ComposerChip disabled={running} icon={selectedModel ? <ModelIcon modelId={selectedModel.modelId} provider={modelProvider(selectedModel)} size={14} /> : <IconAIStrokedLevel3 />} label={selectedModel?.name ?? (modelsLoading ? '正在加载模型' : '选择模型')} tone="ai" />}
              value={selectedModelId ?? undefined}
              onChange={value => onModelChange(typeof value === 'string' ? value : null)}
            >
              {modelGroups(models).map(providerModels => <Select.OptGroup key={providerModels[0]!.providerId} label={<span className="agent-chat__model-group"><ProviderIcon provider={modelProvider(providerModels[0]!)} size={14} />{providerModels[0]!.providerName}</span>}>
                {providerModels.map(model => <Select.Option
                  disabled={hasImageHistory && !model.supportsImages}
                  key={model.id}
                  label={<span className="agent-chat__model-option">
                    <ModelIcon className="agent-chat__model-icon" modelId={model.modelId} provider={modelProvider(model)} size={18} />
                    <span className="agent-chat__model-name">{model.name}{model.isDefault ? <em>默认</em> : null}</span>
                    <small>{model.modelId}{hasImageHistory && !model.supportsImages ? ' · 不支持此会话的图片' : model.supportsImages ? '' : ' · 仅文字'}</small>
                  </span>}
                  value={model.id}
                />)}
              </Select.OptGroup>)}
            </Select>
            {selectedModel && !running && reasoningChoices(selectedModel).length > 0 ? <Select
              aria-label="思考等级"
              dropdownClassName="agent-chat__menu"
              dropdownStyle={{ width: 248 }}
              maxHeight={360}
              innerTopSlot={<div className="agent-chat__menu-hint">思考越深入，回答越慢、费用越高</div>}
              optionList={reasoningChoices(selectedModel).map(choice => ({
                value: choice.value,
                label: <span className="agent-chat__reasoning-option"><span>{choice.label}</span><small>{reasoningHints[choice.value]}</small></span>,
              }))}
              position="topLeft"
              triggerRender={() => <ComposerChip icon={<IconBulb />} label={reasoningShortLabel(reasoningChoice ?? selectedModel.reasoning, selectedModel)} tone="reasoning" />}
              value={reasoningChoice ?? selectedModel.reasoning}
              onChange={value => onReasoningChange(value === selectedModel.reasoning ? null : value as AssistantReasoning)}
            /> : null}
            {selectedModel && !running && selectedModel.modes.length === 1 ? (() => {
              const mode = selectedModel.modes[0]!;
              const active = (modeChoice === undefined ? selectedModel.mode : modeChoice) === mode.name;
              return <Tooltip content={`${modeLabel(mode.name)}${mode.costInputPerMtok === null ? '' : `：$${mode.costInputPerMtok} / $${mode.costOutputPerMtok ?? '—'} 每百万 tokens`}`}>
                <button aria-label={modeLabel(mode.name)} aria-pressed={active} className="agent-chip-button" onClick={() => onModeChange(active ? null : mode.name)} type="button">
                  <ComposerChip active={active} arrow={false} icon={<IconBolt />} label={modeLabel(mode.name).replace(/（.*）/, '')} tone="fast" />
                </button>
              </Tooltip>;
            })() : null}
            {selectedModel && !running && selectedModel.modes.length > 1 ? <Select
              aria-label="速度模式"
              dropdownClassName="agent-chat__menu"
              dropdownStyle={{ width: 220 }}
              optionList={[{ label: '标准', value: '' }, ...selectedModel.modes.map(mode => ({ label: modeLabel(mode.name), value: mode.name }))]}
              position="topLeft"
              triggerRender={() => {
                const current = (modeChoice === undefined ? selectedModel.mode : modeChoice) ?? '';
                return <ComposerChip active={Boolean(current)} icon={<IconBolt />} label={current ? modeLabel(current).replace(/（.*）/, '') : '标准速度'} tone="fast" />;
              }}
              value={(modeChoice === undefined ? selectedModel.mode : modeChoice) ?? ''}
              onChange={value => onModeChange(value ? String(value) : null)}
            /> : null}
            {running ? <Select
              aria-label="补充方式"
              dropdownClassName="agent-chat__menu"
              dropdownStyle={{ width: 220 }}
              optionList={[
                { label: '插话：下一步读取', value: 'steer' },
                { label: '排队：回答后处理', value: 'follow_up' },
              ]}
              position="topLeft"
              triggerRender={() => <ComposerChip active icon={<IconSend />} label={steerKind === 'steer' ? '插话' : '排队'} tone="ai" />}
              value={steerKind}
              onChange={value => { if (value === 'steer' || value === 'follow_up') onSteerKindChange(value); }}
            /> : null}
          </div>}
          renderTopSlot={() => draftLinks.length > 0 || draftImages.length > 0 || draftDocuments.length > 0 ? <>
            <CodeLinkCardList className="code-link-cards--composer" onDismiss={dismissLink} previews={draftLinks} />
            {draftImages.length > 0 ? <DraftImages images={draftImages} onRemove={onRemoveImage} /> : null}
            {draftDocuments.length > 0 ? <DraftDocuments documents={draftDocuments} onRemove={onRemoveDocument} /> : null}
          </> : null}
          topSlotPosition="top"
          renderActionArea={() => <div className="agent-chat__input-actions">
            <Tooltip content="引用项目、工作项或成员（@）"><Button aria-label="引用" disabled={draftStale} icon={<IconAt />} onClick={() => insertTrigger('@')} size="small" theme="borderless" type="tertiary" /></Tooltip>
            {skills.length > 0 ? <Tooltip content="使用命令（/）"><Button aria-label="命令" disabled={draftStale || running} icon={<IconCommand />} onClick={() => insertTrigger('/')} size="small" theme="borderless" type="tertiary" /></Tooltip> : null}
            <Tooltip content={selectedModel?.supportsImages ? '添加图片，也可粘贴或拖入' : '当前模型不支持图片输入'}><Button aria-label="添加图片" disabled={draftStale || running || !executionAvailable || !selectedModel?.supportsImages || modelsLoading || Boolean(modelsError)} icon={<IconImage />} onClick={() => imageInputRef.current?.click()} size="small" theme="borderless" type="tertiary" /></Tooltip>
            <Tooltip content="添加 Word、Excel、PowerPoint、PDF 或文本文件，Agent 会读取其中的文字和表格"><Button aria-label="添加文件" disabled={draftStale || running || !executionAvailable} icon={<IconPaperclip />} onClick={() => documentInputRef.current?.click()} size="small" theme="borderless" type="tertiary" /></Tooltip>
            {running && !hasDraft
              ? <Tooltip content="停止"><Button aria-label="停止生成" className="agent-chat__send is-stop" disabled={cancelPending || currentRunStopped} icon={<IconStop />} onClick={() => {
                const currentRun = activeRuns.at(-1);
                if (currentRun && !currentRunStopped) onCancelRun(currentRun.id);
              }} theme="solid" type="tertiary" /></Tooltip>
              : <Button aria-label={running ? '发送补充' : (draftImages.length > 0 || draftDocuments.length > 0) && !hasDraft ? '发送附件' : '发送消息'} className="agent-chat__send" colorful disabled={!canSend} icon={<IconArrowUp />} loading={sendPending || runInputPending} onClick={onSend} theme="solid" />}
          </div>}
          sendHotKey="enter"
          showUploadButton={false}
          skillHotKey="/"
          skills={running ? [] : skills}
          renderSkillItem={({ skill, className, onClick, onMouseEnter }) => <div className={`${className} agent-chat__skill`} onClick={onClick} onMouseEnter={onMouseEnter} role="option" aria-selected={className.includes('active')}>
            <span className="agent-chat__skill-icon">{commandIcons[String(skill.value)] ?? (String(skill.value).startsWith('my-') ? <IconUser /> : <IconCommand />)}</span>
            <span className="agent-chat__skill-text">
              <span className="agent-chat__skill-label">{skill.label}</span>
              {skill.description ? <span className="agent-chat__skill-description">{String(skill.description)}</span> : null}
            </span>
            <kbd className="agent-chat__skill-enter" aria-hidden="true">↵</kbd>
          </div>}
          transformer={mention.transformer}
        />
        {mention.menu}
      </div>
      <input accept="image/png,image/jpeg,image/webp,image/gif" className="agent-assistant-file-input" multiple onChange={event => {
        if (!draftStale) onAddImages([...event.target.files ?? []]);
        event.target.value = '';
      }} ref={imageInputRef} type="file" />
      <input accept={DOCUMENT_ACCEPT} className="agent-assistant-file-input" multiple onChange={event => {
        if (!draftStale) onAddFiles([...event.target.files ?? []]);
        event.target.value = '';
      }} ref={documentInputRef} type="file" />
      {imageModelMismatch ? <p className="agent-assistant-image-warning" role="alert">所选模型不支持图片输入。图片草稿已保留，请更换模型或移除图片。</p> : null}
      <div className="agent-chat__hint">
        <span>AI 建议请核实后使用</span>
        <span><kbd>@</kbd> 引用 · <kbd>/</kbd> 命令 · <kbd>Enter</kbd> 发送 · <kbd>Shift</kbd>+<kbd>Enter</kbd> 换行</span>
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
  </section></CodeLinkContext.Provider>;

  if (!workspace) return conversation;

  return <div className="agent-workspace-container"><div className="agent-workspace" data-pane={workspacePane} data-context={contextPanelOpen ? 'open' : 'closed'}>
    {workspaceToolbar}
    <nav className="agent-workspace-mobile-nav" aria-label="Agent 工作台视图">
      <Button aria-pressed={workspacePane === 'history'} onClick={() => setWorkspacePane('history')} theme="borderless" icon={<IconHistory />}>会话</Button>
      <Button aria-pressed={workspacePane === 'conversation'} onClick={() => setWorkspacePane('conversation')} theme="borderless" icon={<IconAIStrokedLevel3 />}>对话</Button>
      <Button aria-pressed={workspacePane === 'context'} onClick={() => setWorkspacePane('context')} theme="borderless" icon={<IconInfoCircle />}>工作与执行</Button>
    </nav>
    <aside className="agent-workspace-history" aria-label="工作会话">
      <SessionHistory
        error={sessionsError}
        loading={sessionsLoading}
        onNewSession={() => { onNewSession(); setWorkspacePane('conversation'); }}
        onSelectSession={id => { onSelectSession(id); setWorkspacePane('conversation'); }}
        selectedSessionId={selectedSessionId}
        sessions={sessions}
        searchable
      />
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
          { key: 'proposals', name: `提案${pendingProposals > 0 ? ` · ${pendingProposals}` : ''}`, icon: <IconAIEditLevel2 /> },
          { key: 'activity', name: '运行', icon: <IconHistory /> },
          ...(managementProjectId ? [{ key: 'management', name: '管理', icon: <IconAIBellLevel2 /> }] : []),
        ]}
        renderMainContent={key => key === 'work'
          ? <AgentWorkContext businessAvailable={executionAvailable && !capabilitiesLoading && !capabilitiesError && (workAvailable || Boolean(reportsTeamScopeData(promptScope)))} scope={promptScope ?? null} disabled={detailLoading || Boolean(detailError)} onPrompt={fillDraft} />
          : key === 'proposals'
            ? <div className="agent-workspace-context-content">
              <p className="agent-assistant-muted">当前会话生成的派单建议，确认后才会提交服务端应用。</p>
              {!detailLoading && !detailError && !proposalsQuery.isLoading && !proposalsQuery.isError && assistantProposals.length === 0 ? <div className="agent-workspace-empty-state"><IconAIEditLevel2 size="extra-large" /><strong>暂无待处理提案</strong><p>{scopeManager ? '让 Agent 分析候选人和容量，并生成派单提案。' : '项目管理员可在项目范围内生成并确认派单提案。'}</p></div> : null}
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
        title="工作面板"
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

function formatBytes(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function DraftDocuments({ documents, onRemove }: { documents: DraftDocument[]; onRemove: (documentId: string) => void }) {
  return <ul className="agent-assistant-draft-documents" aria-label="待发送文件">
    {documents.map(document => <li key={document.id}>
      <IconFile />
      <span className="agent-assistant-draft-documents__name" title={document.name}>{document.name}</span>
      <small>{formatBytes(document.bytes)}</small>
      <Button aria-label={`移除 ${document.name}`} icon={<IconClose />} onClick={() => onRemove(document.id)} size="small" theme="borderless" type="tertiary" />
    </li>)}
  </ul>;
}

function sessionGroup(updatedAt: string): string {
  const day = new Date(updatedAt);
  const today = new Date();
  const startOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diff = (startOf(today) - startOf(day)) / 86_400_000;
  if (diff <= 0) return '今天';
  if (diff === 1) return '昨天';
  if (diff < 7) return '近 7 天';
  return '更早';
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
  const groups = new Map<string, AssistantSessionView[]>();
  for (const item of filteredSessions) {
    const key = sessionGroup(item.updatedAt);
    groups.set(key, [...groups.get(key) ?? [], item]);
  }
  return <section className="agent-sessions" aria-label="助手会话">
    <Button block className="agent-sessions__new" icon={<IconPlus />} onClick={onNewSession} theme="light">新对话</Button>
    {searchable ? <Input aria-label="搜索工作会话" className="agent-sessions__search" prefix={<IconSearch />} placeholder="搜索会话" value={search} onChange={setSearch} showClear size="small" /> : null}
    {loading ? <p className="agent-assistant-muted" role="status">正在读取会话…</p> : null}
    {error ? <div role="alert"><Banner bordered description={errorMessage(error, '无法读取会话列表')} fullMode={false} type="danger" /></div> : null}
    {!loading && !error && sessions.length === 0 ? <p className="agent-sessions__empty" role="status">还没有会话，直接在右侧提问即可开始。</p> : null}
    {search && filteredSessions.length === 0 && sessions.length > 0 ? <p className="agent-sessions__empty">没有匹配的会话。</p> : null}
    <nav className="agent-sessions__list">
      {[...groups].map(([group, items]) => <div className="agent-sessions__group" key={group}>
        <span className="agent-sessions__group-title">{group}</span>
        {items.map(item => <button
          aria-current={item.id === selectedSessionId ? 'page' : undefined}
          className="agent-sessions__item"
          key={item.id}
          onClick={() => onSelectSession(item.id)}
          title={item.title}
          type="button"
        >
          <span className="agent-sessions__title">{assistantPlainText(item.title)}</span>
          <span className="agent-sessions__meta"><ScopeName scope={item.scope} /> · {formatDateTime(item.updatedAt).slice(-5)}</span>
        </button>)}
      </div>)}
    </nav>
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
    <p>{workspace ? '从工作梳理到风险跟进，在一个工作台持续推进。' : <>梳理工作、规划下一步，<br />一起把注意力放在重要的事上。</>}</p>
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

type ChatMessage = NonNullable<ComponentProps<typeof AIChatDialogue>['chats']>[number];

function userChat(message: AssistantSessionDetailView['messages'][number]): ChatMessage {
  const images = message.images ?? [];
  const documents = message.documents ?? [];
  return {
    content: images.length > 0 || documents.length > 0
      ? [{
        content: [
          ...(message.content ? [{ text: message.content, type: 'input_text' as const }] : []),
          ...images.map(image => ({ image_url: `data:${image.mimeType};base64,${image.data}`, type: 'input_image' as const })),
          ...documents.map(document => ({
            type: 'input_file' as const,
            filename: document.name,
            size: `${formatBytes(document.size)}${document.truncated ? ' · 仅读取前部' : ''}`,
          })),
        ],
        type: 'message' as const,
      }]
      : message.content,
    createdAt: Date.parse(message.createdAt),
    id: message.id,
    role: 'user',
    status: 'completed',
  };
}

/** A settled answer: what the model thought, the tools it called, then its text. */
function answerContent(steps: AssistantRunStepView[], text: string, results: { runId: string; csrfToken: string } | null = null, thinking?: AssistantRunThinkingView) {
  return [
    ...(thinking ? [{ type: 'yfp_thinking', ...thinking }] : []),
    ...(steps.length > 0 ? [{ type: 'yfp_tools', steps, live: false }] : []),
    ...(text ? [{ type: 'message', content: [{ type: 'output_text', text }] }] : []),
    // Result cards once the run settled, only when it used a tool that changes or prepares something.
    ...(results && steps.some(step => isWriteTool(step.toolName) && step.status === 'succeeded') ? [{ type: 'yfp_results', ...results }] : []),
    ...(results && steps.some(step => isFileTool(step.toolName) && step.status === 'succeeded') ? [{ type: 'yfp_files', runId: results.runId }] : []),
  ];
}

/** A run's stored thinking, or what this page saw stream until the session detail catches up. */
function runThinking(run: RunView, stream: RunStream | undefined): AssistantRunThinkingView | undefined {
  if (run.thinking) return run.thinking;
  const passes = stream?.parts.flatMap(part => part.kind === 'thinking' ? [part] : []) ?? [];
  if (passes.length === 0) return undefined;
  return {
    text: passes.map(part => part.text).join('\n\n'),
    durationMs: passes.reduce((total, part) => total + (part.endedAt ?? part.startedAt) - part.startedAt, 0),
  };
}

/** Runs a failed or stopped answer again in place; the session refresh then picks up the new attempt. */
function RetryRun({ runId, csrfToken }: { runId: string; csrfToken: string }) {
  const queryClient = useQueryClient();
  const retry = useMutation({
    mutationFn: () => assistantApi.retryRun(runId, csrfToken),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'session'] });
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'runs'] });
    },
    onError: error => Toast.error({ content: errorMessage(error, '无法重试，请重新发送消息'), stack: true }),
  });
  return <Button className="agent-chat__retry" icon={<IconRefresh />} loading={retry.isPending} onClick={() => retry.mutate()} size="small" theme="light">重试</Button>;
}

/** Persisted messages plus, for a run without an answer yet, a live or failed answer built from the run. */
function buildChats(detail: AssistantSessionDetailView, runStreams: Record<string, RunStream>, streamErrors: Record<string, string>, csrfToken: string): ChatMessage[] {
  const runById = new Map(detail.runs.map(run => [run.id, run]));
  const answered = new Set(detail.messages.filter(message => message.role === 'assistant').map(message => message.runId));
  // A run's live answer follows its last message, so instructions sent mid-run stay above it.
  const lastMessageOfRun = new Map(detail.messages.map((message, index) => [message.runId, index]));
  const chats: ChatMessage[] = [];
  for (const [index, message] of detail.messages.entries()) {
    const run = runById.get(message.runId);
    if (message.role === 'user') {
      chats.push(userChat(message));
      if (!run || answered.has(run.id) || lastMessageOfRun.get(run.id) !== index) continue;
      const stream = runStreams[run.id];
      if (isPendingRun(run)) {
        chats.push({ id: `run-${run.id}`, role: 'assistant', status: 'in_progress', createdAt: Date.parse(run.createdAt), content: [{ type: 'yfp_live', parts: liveParts(run, stream), queued: run.status === 'queued' }] });
      } else if (run.status === 'failed' || run.status === 'cancelled') {
        const reason = run.error ?? streamErrors[run.id] ?? (run.status === 'cancelled' ? '已停止本次回答。' : '本次运行失败。');
        // Only the latest answer, and only before it called a tool: the server refuses the rest.
        const retryable = index === detail.messages.length - 1 && run.steps.length === 0;
        chats.push({
          id: `run-${run.id}`, role: 'assistant', status: 'failed', createdAt: Date.parse(run.updatedAt),
          content: [...answerContent(run.steps, reason, { runId: run.id, csrfToken }, runThinking(run, stream)), ...(retryable ? [{ type: 'yfp_retry', runId: run.id, csrfToken }] : [])],
        });
      }
      continue;
    }
    chats.push({
      id: message.id,
      role: 'assistant',
      status: run ? dialogueStatus(run) : 'completed',
      createdAt: Date.parse(message.createdAt),
      content: answerContent(run?.steps ?? [], message.content, run ? { runId: run.id, csrfToken } : null, run ? runThinking(run, runStreams[run.id]) : undefined),
    });
  }
  return chats;
}

function Conversation({
  detail,
  detailError,
  detailLoading,
  emptySuggestions,
  onFillDraft,
  onRetry,
  runStreams,
  streamErrors,
  workspace,
}: {
  detail: AssistantSessionDetailView | undefined;
  detailError: unknown;
  detailLoading: boolean;
  emptySuggestions: AssistantSuggestion[];
  onFillDraft: (value: string) => void;
  onRetry: () => void;
  runStreams: Record<string, RunStream>;
  streamErrors: Record<string, string>;
  workspace: boolean;
}) {
  const { session: workspaceSession } = useWorkspace();
  const chats = useMemo(() => detail ? buildChats(detail, runStreams, streamErrors, workspaceSession.csrfToken) : [], [detail, runStreams, streamErrors, workspaceSession.csrfToken]);
  if (detailLoading) return <p className="agent-assistant-muted">正在恢复会话…</p>;
  if (detailError) return <Banner bordered description={<div>{errorMessage(detailError, '无法读取助手会话')} <Button onClick={onRetry} size="small" theme="outline">重试</Button></div>} fullMode={false} title="会话不可用" type="danger" />;
  if (!detail || chats.length === 0) return <ConversationWelcome suggestions={emptySuggestions} onFillDraft={onFillDraft} workspace={workspace} />;
  return <div className="agent-chat__conversation" aria-live="polite">
    <AIChatDialogue
      align="leftRight"
      chats={chats}
      className="agent-chat__dialogue"
      dialogueRenderConfig={dialogueRenderConfig}
      mode="userBubble"
      renderDialogueContentItem={contentRenderers}
      roleConfig={dialogueRoleConfig}
      showReset={false}
    />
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
  const projects = workContext?.projects ?? [];
  const canApprove = (projectId: string) => projects.some(project => project.id === projectId && !project.archived && project.role === 'manager');
  const queryClient = useQueryClient();
  const [confirmation, setConfirmation] = useState<{ action: 'approve' | 'reject'; proposal: ProposalView } | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const approve = useMutation({
    mutationFn: (proposal: ProposalView) => api.approveProposal(proposal.id, csrfToken, {
      contentHash: proposal.contentHash,
      version: proposal.version,
    }),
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
    }),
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
    {proposals.map(proposal => <article className="agent-assistant-proposal" key={proposal.id}>
      <div>
        <Tag color={proposal.status === 'pending' ? 'orange' : proposal.status === 'applied' ? 'green' : 'grey'} type="light">
          {proposal.status === 'pending' ? '待确认' : proposal.status === 'applied' ? '已应用' : '已拒绝'}
        </Tag>
        <span>工作项：{proposal.content.issueTitle}</span>
      </div>
      {proposal.content.rationale ? <p>{proposal.content.rationale}</p> : null}
      <dl className="agent-assistant-proposal-detail">
        <div><dt>执行人</dt><dd>{proposal.content.personName}</dd></div>
        <div><dt>预计投入</dt><dd>{proposal.content.hours} 小时</dd></div>
        <div><dt>安排周</dt><dd>{proposal.content.weekStart}</dd></div>
        <div><dt>拟定截止</dt><dd>{formatDateTime(proposal.content.dueAt)}</dd></div>
      </dl>
      <p className="agent-assistant-muted">创建于 {formatDateTime(proposal.createdAt)} · 内容哈希和版本会在服务端重新校验。</p>
      {proposal.status === 'pending' && canApprove(proposal.projectId) ? <div className="agent-assistant-proposal-actions">
        <Button disabled={pending} onClick={() => { setMutationError(null); setConfirmation({ action: 'approve', proposal }); }} size="small" theme="solid">批准并分配</Button>
        <Button disabled={pending} onClick={() => { setMutationError(null); setConfirmation({ action: 'reject', proposal }); }} size="small" theme="outline" type="danger">拒绝</Button>
      </div> : null}
      {proposal.status === 'pending' && !canApprove(proposal.projectId) ? <p className="agent-assistant-muted">此提案等待项目管理员确认。</p> : null}
      {confirmation?.proposal.id === proposal.id ? <div className="agent-assistant-proposal-confirm">
        <strong>{confirmation.action === 'approve' ? '确认批准此不可变提案？' : '确认拒绝此提案？'}</strong>
        <p>{confirmation.action === 'approve' ? '服务端会重新校验工作项、容量和版本；通过后才会生效。' : '拒绝后原提案不会被修改。'}</p>
        <div className="agent-assistant-proposal-actions">
          <Button disabled={pending} onClick={() => setConfirmation(null)} size="small" theme="borderless">返回</Button>
          <Button loading={pending} onClick={() => confirmation.action === 'approve' ? approve.mutate(proposal) : reject.mutate(proposal)} size="small" theme="solid" type={confirmation.action === 'approve' ? 'primary' : 'danger'}>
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
      <p>{assistantPlainText(run.prompt)}</p>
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
    { title: '辅助安排工作', description: '基于真实权限与容量生成待人工审批的建议。', prompt: '结合当前范围报告，查看我有管理权限的本团队项目、真实工作项、候选人和容量，必要时生成一条待人工审批的派工提案；不能仅根据缺报推断空闲。' },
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
    ...(manager ? [{ title: '制定派单方案', description: '基于资格与容量生成待人工审批的建议。', prompt: `检查 ${label} 未分配的待安排工作项，结合候选人可担任的角色、技能与真实容量，生成一条合理的待确认派单提案；不要跳过审批。` }] : []),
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

/**
 * The scope by name: the project's name, or the work item's key and title. A project or work item the person can no
 * longer see (no access, archived or deleted) gets a general description instead of a raw ID.
 */
function useScopeLabel(scope: AssistantScope | null): string {
  const { workAvailable, workContext } = useWorkspace();
  const work = scope ? workProjectScopeData(scope) : null;
  const issueId = work?.issueId ?? null;
  const issue = useQuery({
    queryKey: ['issue', issueId], queryFn: () => workApi.issue(issueId as string),
    enabled: Boolean(issueId && workAvailable), retry: false, staleTime: 60_000,
  });
  if (!scope) return '';
  if (!work) return scopeLabel(scope);
  const project = workContext?.projects.find(candidate => candidate.id === work.projectId);
  if (issueId) {
    if (issue.data) return `工作项：${issue.data.key} ${issue.data.title}`;
    if (issue.isError || !workAvailable) return '工作项（无权查看或已删除）';
    return project ? `${project.name} 的工作项` : '工作项';
  }
  return project ? `项目：${project.name}` : '项目（无权查看、已归档或已删除）';
}

function ScopeName({ scope }: { scope: AssistantScope }) {
  return <>{useScopeLabel(scope)}</>;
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
    case 'read_project_candidates': return '正在读取候选人可担任的角色、技能和容量依据。';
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
