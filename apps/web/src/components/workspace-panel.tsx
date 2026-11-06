import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Link, useBlocker, useLocation, useNavigate } from 'react-router-dom';
import type { BlockerFunction, Location } from 'react-router-dom';
import { Button, Modal, Resizable, SideSheet } from '@douyinfe/semi-ui';
import { IconAIStrokedLevel3, IconExpand } from '@douyinfe/semi-icons';
import { useQuery } from '@tanstack/react-query';
import type { AssistantScopeInput, SessionView } from '@yfp/contracts';
import { useWorkspace } from '@/components/workspace';
import { LoadingPanel } from '@/components/states';
import { workApi } from '@/lib/work-api';
import { personalAssistantScope, workProjectAssistantScope, workProjectScopeData } from '@/lib/assistant-scope';
import './workspace-panel.css';

const TaskDetailSurface = lazy(() => import('@/pages/tasks-page').then(module => ({ default: module.TaskDetailSurface })));
const CreateWorkSurface = lazy(() => import('@/pages/tasks-page').then(module => ({ default: module.CreateWorkSurface })));
const AgentAssistant = lazy(() => import('@/components/agent-assistant').then(module => ({ default: module.AgentAssistant })));

export type DetailIntent = { kind: 'schedule'; dates?: { start: string; end: string } };
type PanelMode = 'closed' | 'detail' | 'create' | 'agent';
type DraftKind = 'business' | 'agent';
type PanelValue = {
  mode: PanelMode;
  detailId: string | null;
  openDetail: (id: string, options?: { intent?: DetailIntent; analysisSource?: 'analysis' | 'baseline' }) => void;
  openCreate: (mode?: 'issue' | 'intake') => void;
  openAgent: () => void;
  closePanel: () => void;
  returnToContent: () => void;
  returnToCollection: () => void;
  returnFromAgent: () => void;
  loadedItems: readonly { id: string }[];
  setLoadedItems: (items: { id: string }[]) => void;
  setDraft: (key: string, dirty: boolean, kind: DraftKind) => void;
};
const PanelContext = createContext<PanelValue | null>(null);
const panelKeys = ['detail', 'panel', 'createMode', 'intent', 'version', 'comment', 'detailTab', 'analysisDetailSource'];
type ResizablePanelKind = Exclude<PanelMode, 'closed'>;
type PanelWidths = Record<ResizablePanelKind, number>;

const PANEL_MIN_WIDTH = 420;
const PANEL_MAX_WIDTH = 720;
const PANEL_MAIN_MIN_WIDTH = 560;
const PANEL_WIDTH_STEP = 24;
const defaultPanelWidths: PanelWidths = { detail: 560, create: 560, agent: 480 };

function clampStoredPanelWidth(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, value))
    : fallback;
}
function panelWidthFromResize(value: string | number | undefined): number | null {
  if (value === undefined) return null;
  const width = typeof value === 'number' ? value : Number.parseFloat(value);
  return Number.isFinite(width) ? width : null;
}


function panelWidthStorageKey(session: SessionView): string {
  return `yfp.workspace-panel-widths.v1:${session.tenant.id}:${session.person.id}`;
}

function readPanelWidths(session: SessionView): PanelWidths {
  try {
    const stored = sessionStorage.getItem(panelWidthStorageKey(session));
    if (!stored) return { ...defaultPanelWidths };
    const value: unknown = JSON.parse(stored);
    if (!value || typeof value !== 'object') throw new Error('Invalid workspace panel widths');
    const widths = value as Partial<PanelWidths>;
    return {
      detail: clampStoredPanelWidth(widths.detail, defaultPanelWidths.detail),
      create: clampStoredPanelWidth(widths.create, defaultPanelWidths.create),
      agent: clampStoredPanelWidth(widths.agent, defaultPanelWidths.agent),
    };
  } catch {
    return { ...defaultPanelWidths };
  }
}

function savePanelWidths(session: SessionView, widths: PanelWidths): void {
  try {
    sessionStorage.setItem(panelWidthStorageKey(session), JSON.stringify(widths));
  } catch { /* Resizing remains usable when browser storage is unavailable. */ }
}

export function useWorkspacePanel(): PanelValue {
  const context = useContext(PanelContext);
  if (!context) throw new Error('工作区侧栏不可用');
  return context;
}

export function usePanelDraft(key: string, dirty: boolean, kind: DraftKind = 'business'): () => void {
  const { setDraft } = useWorkspacePanel();
  useLayoutEffect(() => {
    setDraft(key, dirty, kind);
    return () => setDraft(key, false, kind);
  }, [key, dirty, kind, setDraft]);
  return useCallback(() => setDraft(key, false, kind), [key, kind, setDraft]);
}

function collectionSearch(search: string, pathname: string): string {
  const params = new URLSearchParams(search);
  const keys = /^\/tasks\/[^/]+$/.test(pathname) ? ['panel', 'createMode', 'detail'] : panelKeys;
  for (const key of keys) params.delete(key);
  params.sort();
  return params.toString();
}

function preservesBusinessDraft(current: Location, next: Location): boolean {
  if (current.pathname !== next.pathname) return false;
  const before = new URLSearchParams(current.search);
  const after = new URLSearchParams(next.search);
  if (current.pathname === '/reports') return before.get('report') === after.get('report');
  return ['project', 'detail', 'createMode'].every(key => before.get(key) === after.get(key));
}

function panelMode(params: URLSearchParams): PanelMode {
  if (params.get('panel') === 'agent') return 'agent';
  if (params.get('panel') === 'create') return 'create';
  return params.has('detail') ? 'detail' : 'closed';
}

function useViewportWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  return width;
}

type PanelOrigin = { pathname: string; search: string; hash: string };
function originFrom(location: Location, key: 'workspacePanelOrigin' | 'workspaceDetailOrigin' | 'workspaceAgentOrigin' = 'workspacePanelOrigin'): PanelOrigin | null {
  const state: unknown = location.state;
  if (!state || typeof state !== 'object') return null;
  const value: unknown = (state as Record<string, unknown>)[key];
  if (!value || typeof value !== 'object' || !('pathname' in value) || !('search' in value) || !('hash' in value)) return null;
  return typeof value.pathname === 'string' && /^\/(?!\/)/.test(value.pathname) && typeof value.search === 'string' && typeof value.hash === 'string'
    ? { pathname: value.pathname, search: value.search, hash: value.hash } : null;
}

export function WorkspacePanelProvider({ children }: { children: ReactNode }) {
  const { project, projectId, session, workAvailable, workContext, workContextState } = useWorkspace();
  const location = useLocation();
  const navigate = useNavigate();
  // Pages that embed the assistant themselves; the side Agent panel stays closed there.
  const isAgentWorkspace = location.pathname === '/agent' || location.pathname === '/home';
  const workReady = workContextState === 'ready' || (!workAvailable && workContext !== null);
  const params = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const requestedMode = panelMode(params);
  const mode: PanelMode = !workReady || (isAgentWorkspace && requestedMode === 'agent') ? 'closed' : requestedMode;
  const detailId = workReady ? params.get('detail') : null;
  const createMode = params.get('createMode') === 'intake' ? 'intake' : 'issue';
  const hasCreate = mode === 'create' || (mode === 'agent' && params.has('createMode'));
  const [detailIntent, setDetailIntent] = useState<{ id: string; intent: DetailIntent } | null>(null);
  const [detailGeneration, setDetailGeneration] = useState(0);
  const [loadedItems, setLoadedItems] = useState<{ id: string }[]>([]);
  const [assistantLoaded, setAssistantLoaded] = useState(mode === 'agent');
  const [agentSessionId, setAgentSessionId] = useState<string | null>(null);
  const drafts = useRef(new Map<string, DraftKind>());
  const previousFocus = useRef<HTMLElement | null>(null);
  const previousMode = useRef<PanelMode>('closed');
  const contentRef = useRef<HTMLDivElement | null>(null);
  const width = useViewportWidth();
  const phone = width < 768;
  const modal = mode === 'agent' || width < 1280;
  const [panelWidths, setPanelWidths] = useState<PanelWidths>(() => readPanelWidths(session));
  const panelWidthsRef = useRef(panelWidths);
  const panelKind: ResizablePanelKind = mode === 'closed' ? 'detail' : mode;
  const panelMaxWidth = phone ? PANEL_MIN_WIDTH : modal
    ? Math.max(PANEL_MIN_WIDTH, Math.min(PANEL_MAX_WIDTH, width - 32))
    : Math.max(PANEL_MIN_WIDTH, Math.min(PANEL_MAX_WIDTH, width - PANEL_MAIN_MIN_WIDTH));
  const panelWidth = Math.min(panelWidths[panelKind], panelMaxWidth);
  const visible = mode !== 'closed';
  const setPanelWidth = useCallback((kind: ResizablePanelKind, nextWidth: number, persist = false) => {
    const boundedWidth = Math.min(panelMaxWidth, Math.max(PANEL_MIN_WIDTH, nextWidth));
    const next = { ...panelWidthsRef.current, [kind]: boundedWidth };
    panelWidthsRef.current = next;
    setPanelWidths(next);
    if (persist) savePanelWidths(session, next);
  }, [panelMaxWidth, session]);
  const setDraft = useCallback((key: string, dirty: boolean, kind: DraftKind) => {
    if (dirty) drafts.current.set(key, kind); else drafts.current.delete(key);
  }, []);
  const hasBusinessDraft = useCallback(() => [...drafts.current.values()].some(kind => kind === 'business'), []);
  const hasAgentDraft = useCallback(() => [...drafts.current.values()].some(kind => kind === 'agent'), []);
  const clearBusinessDrafts = useCallback(() => {
    for (const [key, kind] of drafts.current) if (kind === 'business') drafts.current.delete(key);
  }, []);
  const clearAgentDrafts = useCallback(() => {
    for (const [key, kind] of drafts.current) if (kind === 'agent') drafts.current.delete(key);
  }, []);
  const blocker = useBlocker(useCallback<BlockerFunction>(({ currentLocation, nextLocation }) => (
    (hasBusinessDraft() && !preservesBusinessDraft(currentLocation, nextLocation))
    || (hasAgentDraft() && (currentLocation.pathname === '/agent') !== (nextLocation.pathname === '/agent'))
  ), [hasAgentDraft, hasBusinessDraft]));

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (drafts.current.size === 0) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const sessionExpired = () => drafts.current.clear();
    window.addEventListener('yfp:session-expired', sessionExpired);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('yfp:session-expired', sessionExpired);
    };
  }, []);
  useEffect(() => {
    if (!isAgentWorkspace || requestedMode !== 'agent') return;
    const next = new URLSearchParams(location.search);
    next.delete('panel');
    next.delete('createMode');
    navigate({ pathname: location.pathname, search: next.toString(), hash: location.hash }, { replace: true, state: location.state });
  }, [isAgentWorkspace, location, navigate, requestedMode]);


  useEffect(() => {
    if (mode === 'agent') setAssistantLoaded(true);
    if (previousMode.current === 'closed' && visible && !previousFocus.current) {
      previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    previousMode.current = mode;
  }, [mode, visible]);

  useEffect(() => {
    if (workReady) return;
    drafts.current.clear();
    setLoadedItems([]);
    setDetailIntent(null);
    setAgentSessionId(null);
    setAssistantLoaded(false);
  }, [workReady]);

  const navigatePanel = useCallback((next: URLSearchParams, replace: boolean, hash = location.hash) => {
    if (mode === 'closed') previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const origin = originFrom(location) ?? (mode === 'closed' ? {
      pathname: location.pathname, search: collectionSearch(location.search, location.pathname), hash: location.hash,
    } : null);
    navigate({ pathname: location.pathname, search: next.toString(), hash }, {
      replace, state: { ...location.state, ...(origin ? { workspacePanelOrigin: origin } : {}) },
    });
  }, [location, mode, navigate]);

  const openDetail = useCallback((id: string, options?: { intent?: DetailIntent; analysisSource?: 'analysis' | 'baseline' }) => {
    const open = () => {
      setDetailIntent(options?.intent ? { id, intent: options.intent } : null);
      if (/^\/tasks\/[^/]+$/.test(location.pathname)) {
        navigate({ pathname: `/tasks/${encodeURIComponent(id)}`, search: options?.intent ? 'intent=schedule' : '' }, { state: location.state });
        return;
      }
      const next = new URLSearchParams(location.search);
      const analysisSource = options?.analysisSource ?? next.get('analysisDetailSource');
      for (const key of panelKeys) next.delete(key);
      next.set('detail', id);
      if (next.get('analysis') === '1' && (analysisSource === 'analysis' || analysisSource === 'baseline')) next.set('analysisDetailSource', analysisSource);
      navigatePanel(next, mode !== 'closed', '');
    };
    if (id === detailId && options?.intent && hasBusinessDraft()) {
      Modal.confirm({ title: '放弃未保存的修改？', content: '安排执行前，请保存当前修改，或确认放弃。', okText: '放弃修改', cancelText: '继续编辑', onOk: () => { clearBusinessDrafts(); setDetailGeneration(value => value + 1); open(); } });
    } else open();
  }, [location, navigate, navigatePanel, mode, detailId, hasBusinessDraft, clearBusinessDrafts]);

  const openCreate = useCallback((requestedMode?: 'issue' | 'intake') => {
    const next = new URLSearchParams(location.search);
    for (const key of panelKeys) next.delete(key);
    next.set('panel', 'create');
    next.set('createMode', requestedMode ?? (project?.role === 'manager' ? 'issue' : 'intake'));
    navigatePanel(next, mode !== 'closed', '');
  }, [location.search, project?.role, navigatePanel, mode]);

  const openAgent = useCallback(() => {
    if (isAgentWorkspace) {
      const next = new URLSearchParams(location.search);
      for (const key of panelKeys) next.delete(key);
      navigate({ pathname: location.pathname, search: next.toString(), hash: location.hash }, { replace: true, state: location.state });
      return;
    }
    const next = new URLSearchParams(location.search);
    next.set('panel', 'agent');
    navigatePanel(next, mode !== 'closed');
  }, [isAgentWorkspace, location, mode, navigate, navigatePanel]);

  const closePanel = useCallback(() => {
    const origin = originFrom(location);
    const search = collectionSearch(location.search, location.pathname);
    if (origin && origin.pathname === location.pathname && origin.search === search && origin.hash === location.hash) {
      navigate(-1);
    } else {
      navigate({ pathname: location.pathname, search, hash: /^\/tasks\/[^/]+$/.test(location.pathname) ? location.hash : '' }, { replace: true, state: location.state });
    }
  }, [location, navigate]);

  const returnToCollection = useCallback(() => {
    const origin = originFrom(location, 'workspaceDetailOrigin');
    navigate(origin ?? (projectId ? { pathname: '/tasks', search: new URLSearchParams({ project: projectId }).toString() } : '/workbench'), { replace: true });
  }, [location, navigate, projectId]);

  const returnFromAgent = useCallback(() => {
    const origin = originFrom(location, 'workspaceAgentOrigin');
    navigate(origin && origin.pathname !== '/agent' ? origin : workAvailable ? '/workbench' : '/reports', { replace: true });
  }, [location, navigate, workAvailable]);

  const returnToContent = useCallback(() => {
    const next = new URLSearchParams(location.search);
    if (hasCreate) next.set('panel', 'create'); else next.delete('panel');
    navigatePanel(next, true);
  }, [location.search, hasCreate, navigatePanel]);

  const activeIssueId = detailId ?? /^\/tasks\/([^/]+)$/.exec(location.pathname)?.[1];
  const activeIssue = useQuery({
    queryKey: ['issue', activeIssueId], queryFn: () => workApi.issue(activeIssueId as string),
    enabled: workReady && mode === 'agent' && Boolean(activeIssueId),
  });
  const suggestedScope = useMemo<{ label: string; scope: AssistantScopeInput } | null>(() => {
    if (activeIssueId) return activeIssue.data ? {
      label: `任务：${activeIssue.data.title}`, scope: workProjectAssistantScope(activeIssue.data.projectId, activeIssue.data.id),
    } : null;
    return projectId && project ? { label: `项目：${project.name}`, scope: workProjectAssistantScope(projectId) }
      : { label: '我的工作', scope: personalAssistantScope() };
  }, [activeIssueId, activeIssue.data, projectId, project]);

  const value = useMemo<PanelValue>(() => ({
    mode, detailId, openDetail, openCreate, openAgent, closePanel, returnToContent, returnToCollection, returnFromAgent, loadedItems, setLoadedItems, setDraft,
  }), [mode, detailId, openDetail, openCreate, openAgent, closePanel, returnToContent, returnToCollection, returnFromAgent, loadedItems, setDraft]);
  const selectedIndex = loadedItems.findIndex(item => item.id === detailId);
  const previousItem = selectedIndex > 0 ? loadedItems[selectedIndex - 1] : undefined;
  const nextItem = selectedIndex >= 0 ? loadedItems[selectedIndex + 1] : undefined;
  const detailPageParams = new URLSearchParams();
  for (const key of ['detailTab', 'intent', 'version', 'comment']) {
    const value = params.get(key);
    if (value) detailPageParams.set(key, value);
  }
  if (detailIntent?.id === detailId) detailPageParams.set('intent', detailIntent.intent.kind);
  const detailPageOrigin = originFrom(location, 'workspaceDetailOrigin') ?? originFrom(location) ?? {
    pathname: location.pathname, search: collectionSearch(location.search, location.pathname), hash: '',
  };
  const agentProjectScope = workProjectScopeData(suggestedScope?.scope);
  const agentPageParams = new URLSearchParams();
  if (agentProjectScope) {
    agentPageParams.set('project', agentProjectScope.projectId);
    if (agentProjectScope.issueId) agentPageParams.set('issue', agentProjectScope.issueId);
  }
  if (agentSessionId) agentPageParams.set('session', agentSessionId);
  const agentPageOrigin: PanelOrigin = {
    pathname: location.pathname, search: collectionSearch(location.search, location.pathname), hash: location.hash,
  };

  useEffect(() => {
    if (!visible || !modal) return;
    const trap = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented || blocker.state === 'blocked') return;
      const container = contentRef.current?.closest('[role="dialog"]') ?? contentRef.current;
      if (!container) return;
      const active = document.activeElement;
      // Semi popovers render in a portal and manage their own keyboard focus.
      if (active instanceof Element && !container.contains(active) && active.closest('[role="listbox"], [role="menu"], [role="dialog"]')) return;
      const focusable = Array.from(container.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex="0"]')).filter(element => element.getClientRects().length > 0);
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first) { event.preventDefault(); contentRef.current?.focus(); }
      else if (event.shiftKey && (active === first || !container.contains(active))) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (active === last || !container.contains(active))) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', trap);
    return () => document.removeEventListener('keydown', trap);
  }, [visible, modal, blocker.state]);

  return <PanelContext.Provider value={value}>
    <div className={`workspace-shell${isAgentWorkspace ? ' workspace-shell--agent' : ''}${visible && !modal ? ' workspace-shell--panel' : ''}${/^\/tasks\/[^/]+$/.test(location.pathname) ? ' workspace-shell--focused' : ''}`} style={{ '--workspace-panel-width': `${panelWidth}px` } as CSSProperties} inert={visible && modal ? true : undefined}>
      {children}
      {workReady && !isAgentWorkspace && !visible ? <Button
        aria-label="打开 Agent 助手" title="Agent 助手" aria-haspopup="dialog" className="workspace-agent-launcher"
        colorful icon={<IconAIStrokedLevel3 size="large" />} size="large" theme="solid" onClick={openAgent}
      /> : null}
    </div>
    <SideSheet
      title={<div className="workspace-panel-heading">
        <span>{mode === 'agent' ? 'Agent 工作台' : mode === 'create' ? (createMode === 'intake' ? '提交需求' : '新建需求') : '需求详情'}</span>
        {mode === 'agent' && (detailId || hasCreate) ? <Button size="small" theme="borderless" onClick={returnToContent}>{hasCreate ? '返回创建' : '返回需求'}</Button> : null}
        {mode === 'agent' ? <Link className="workspace-agent-expand" aria-label="全屏打开 Agent 工作台"
          to={{ pathname: '/agent', search: agentPageParams.toString() }} state={{ workspaceAgentOrigin: agentPageOrigin }}>
          <IconExpand /><span>全屏</span>
        </Link> : null}
        {mode === 'detail' && detailId ? <div className="workspace-panel-navigation">
          <Button size="small" theme="borderless" disabled={!previousItem} aria-label="上一条已加载需求" onClick={() => previousItem && openDetail(previousItem.id)}>上一条</Button>
          <Button size="small" theme="borderless" disabled={!nextItem} aria-label="下一条已加载需求" onClick={() => nextItem && openDetail(nextItem.id)}>下一条</Button>
          <Link to={{ pathname: `/tasks/${encodeURIComponent(detailId)}`, search: detailPageParams.toString(), hash: location.hash }} state={{ workspaceDetailOrigin: detailPageOrigin }}>进入详情页</Link>
        </div> : null}
      </div>}
      visible={visible} placement="right" width={phone ? '100%' : panelWidth}
      mask={modal} disableScroll={modal} closeOnEsc keepDOM onCancel={closePanel}
      className={`workspace-panel${modal ? '' : ' workspace-panel--docked'}`} bodyStyle={{ padding: 0, overflow: 'visible' }}
      afterVisibleChange={open => {
        if (open) contentRef.current?.focus({ preventScroll: true });
        else {
          const target = previousFocus.current?.isConnected && previousFocus.current.getClientRects().length ? previousFocus.current : document.querySelector<HTMLElement>('.workspace-agent-launcher') ?? document.querySelector<HTMLElement>('[data-workspace-main]');
          target?.focus({ preventScroll: true });
          previousFocus.current = null;
        }
      }}
    >
      <Resizable
        size={{ width: phone ? '100%' : panelWidth, height: '100%' }}
        minWidth={phone ? undefined : PANEL_MIN_WIDTH}
        maxWidth={phone ? undefined : panelMaxWidth}
        enable={{ left: !phone, right: false, top: false, bottom: false, topLeft: false, topRight: false, bottomLeft: false, bottomRight: false }}
        handleNode={{ left: <span
          aria-controls="workspace-panel-content"
          aria-hidden={phone}
          aria-label="调整侧栏宽度"
          aria-orientation="vertical"
          aria-valuemax={panelMaxWidth}
          aria-valuemin={PANEL_MIN_WIDTH}
          aria-valuenow={panelWidth}
          aria-valuetext={`${Math.round(panelWidth)} 像素`}
          className="workspace-panel-resize-grip"
          role="separator"
          tabIndex={phone ? -1 : 0}
          onKeyDown={event => {
            if (phone || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
            event.preventDefault();
            setPanelWidth(panelKind, panelWidthsRef.current[panelKind] + (event.key === 'ArrowLeft' ? PANEL_WIDTH_STEP : -PANEL_WIDTH_STEP), true);
          }}
        /> }}
        onChange={size => {
          if (phone) return;
          const nextWidth = panelWidthFromResize(size.width);
          if (nextWidth !== null) setPanelWidth(panelKind, nextWidth);
        }}
        onResizeEnd={() => {
          if (!phone) savePanelWidths(session, panelWidthsRef.current);
        }}
      >
      <div id="workspace-panel-content" ref={contentRef} tabIndex={-1} className="workspace-panel-body">
        {workReady && detailId ? <div className="workspace-panel-detail" hidden={mode !== 'detail'}><Suspense fallback={<LoadingPanel rows={5} />}><TaskDetailSurface key={`${detailId}:${detailGeneration}`} taskId={detailId} initialIntent={detailIntent?.id === detailId ? detailIntent.intent : undefined} embedded /></Suspense></div> : null}
        {workReady && hasCreate && projectId ? <div hidden={mode !== 'create'}><Suspense fallback={<LoadingPanel rows={3} />}><CreateWorkSurface key={`${projectId}:${createMode}`} projectId={projectId} mode={createMode} /></Suspense></div> : null}
        {workReady && mode === 'create' && !projectId ? <p className="workspace-panel-notice">请先选择有权操作的项目。</p> : null}
        {workReady && !isAgentWorkspace && assistantLoaded ? <div hidden={mode !== 'agent'} className="workspace-panel-agent"><Suspense fallback={<LoadingPanel rows={4} />}><AgentAssistant open={mode === 'agent'} suggestedScope={suggestedScope} initialSessionId={agentSessionId} onSessionChange={setAgentSessionId} /></Suspense></div> : null}
      </div>
      </Resizable>
    </SideSheet>
    <Modal visible={blocker.state === 'blocked'} title="放弃未保存的修改？" okText="放弃修改" cancelText="继续编辑"
      onCancel={() => { if (blocker.state === 'blocked') blocker.reset(); }}
      onOk={() => { if (blocker.state === 'blocked') { clearBusinessDrafts(); if ((location.pathname === '/agent') !== (blocker.location.pathname === '/agent')) clearAgentDrafts(); blocker.proceed(); } }}>
      当前内容尚未提交，离开后将丢失。你可以继续编辑，或放弃修改后离开。
    </Modal>
  </PanelContext.Provider>;
}
