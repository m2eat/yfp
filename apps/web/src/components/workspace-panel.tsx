import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Link, useBlocker, useLocation, useNavigate } from 'react-router-dom';
import type { BlockerFunction, Location } from 'react-router-dom';
import { Button, Modal, Resizable, SideSheet, Tooltip } from '@douyinfe/semi-ui';
import { IconExpand, IconSidebar } from '@douyinfe/semi-icons';
import { useQuery } from '@tanstack/react-query';
import type { SessionView } from '@yfp/contracts';
import { useWorkspace } from '@/components/workspace';
import { LoadingPanel } from '@/components/states';
import { workApi } from '@/lib/work-api';
import './workspace-panel.css';

const TaskDetailSurface = lazy(() => import('@/pages/tasks-page').then(module => ({ default: module.TaskDetailSurface })));
const CreateWorkSurface = lazy(() => import('@/pages/tasks-page').then(module => ({ default: module.CreateWorkSurface })));

export type DetailIntent = { kind: 'schedule'; dates?: { start: string; end: string } };
type PanelMode = 'closed' | 'detail' | 'create';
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
const defaultPanelWidths: PanelWidths = { detail: 560, create: 560 };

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


/**
 * Docked: the panel sits beside the content and the content narrows. Floating: the panel slides over the content
 * behind a mask. "auto" docks on wide screens only; a person can pin either choice, and docking is never offered
 * where the content would be squeezed below a usable width.
 */
type PanelLayoutPreference = 'auto' | 'docked' | 'floating';
const PANEL_AUTO_DOCK_VIEWPORT = 1280;
const PANEL_DOCK_MIN_VIEWPORT = PANEL_MIN_WIDTH + PANEL_MAIN_MIN_WIDTH + 32;
const PANEL_LAYOUT_KEY = 'yfp.workspace-panel-layout.v1';
function readPanelLayout(): PanelLayoutPreference {
  try {
    const stored = localStorage.getItem(PANEL_LAYOUT_KEY);
    return stored === 'docked' || stored === 'floating' ? stored : 'auto';
  } catch { return 'auto'; }
}
function savePanelLayout(value: PanelLayoutPreference): void {
  try { localStorage.setItem(PANEL_LAYOUT_KEY, value); } catch { /* The choice holds for this visit. */ }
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
  // Pages that embed the assistant; the Agent lives only there.
  const isAgentWorkspace = location.pathname === '/agent' || location.pathname === '/home';
  const workReady = workContextState === 'ready' || (!workAvailable && workContext !== null);
  const params = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const requestedMode = panelMode(params);
  const mode: PanelMode = !workReady ? 'closed' : requestedMode;
  const detailId = workReady ? params.get('detail') : null;
  const createMode = params.get('createMode') === 'intake' ? 'intake' : 'issue';
  const hasCreate = mode === 'create';
  const [detailIntent, setDetailIntent] = useState<{ id: string; intent: DetailIntent } | null>(null);
  const [detailGeneration, setDetailGeneration] = useState(0);
  const [loadedItems, setLoadedItems] = useState<{ id: string }[]>([]);
  const drafts = useRef(new Map<string, DraftKind>());
  const previousFocus = useRef<HTMLElement | null>(null);
  const previousMode = useRef<PanelMode>('closed');
  const contentRef = useRef<HTMLDivElement | null>(null);
  const width = useViewportWidth();
  const phone = width < 768;
  const [layoutPreference, setLayoutPreference] = useState<PanelLayoutPreference>(readPanelLayout);
  const canDock = width >= PANEL_DOCK_MIN_VIEWPORT;
  const docked = canDock && (layoutPreference === 'docked' || (layoutPreference === 'auto' && width >= PANEL_AUTO_DOCK_VIEWPORT));
  const modal = !docked;
  const toggleLayout = useCallback(() => {
    const next: PanelLayoutPreference = docked ? 'floating' : 'docked';
    setLayoutPreference(next);
    savePanelLayout(next);
  }, [docked]);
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

  const activeIssueId = detailId ?? /^\/tasks\/([^/]+)$/.exec(location.pathname)?.[1] ?? null;
  const activeIssue = useQuery({
    queryKey: ['issue', activeIssueId], queryFn: () => workApi.issue(activeIssueId as string),
    enabled: workReady && Boolean(activeIssueId),
  });
  /** Opens the Agent workspace on the current project, with the open task referenced in the composer. */
  const agentLocation = useCallback((replace: boolean) => {
    const next = new URLSearchParams();
    const issue = activeIssueId && activeIssue.data?.id === activeIssueId ? activeIssue.data : null;
    const targetProject = issue?.projectId ?? projectId;
    if (targetProject) next.set('project', targetProject);
    if (issue) {
      next.set('issue', issue.id);
      next.set('mention', 'issue');
    }
    const origin: PanelOrigin = { pathname: location.pathname, search: collectionSearch(location.search, location.pathname), hash: location.hash };
    navigate({ pathname: '/agent', search: next.toString() }, { replace, state: { workspaceAgentOrigin: origin } });
  }, [activeIssue.data, activeIssueId, location, navigate, projectId]);
  const openAgent = useCallback(() => agentLocation(false), [agentLocation]);
  // Older links opened the Agent in a side panel; it now has its own page.
  useEffect(() => {
    if (params.get('panel') !== 'agent' || isAgentWorkspace || (activeIssueId && activeIssue.isPending)) return;
    agentLocation(true);
  }, [activeIssue.isPending, activeIssueId, agentLocation, isAgentWorkspace, params]);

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


  const value = useMemo<PanelValue>(() => ({
    mode, detailId, openDetail, openCreate, openAgent, closePanel, returnToContent, returnToCollection, returnFromAgent, loadedItems, setLoadedItems, setDraft,
  }), [mode, detailId, openDetail, openCreate, openAgent, closePanel, returnToContent, returnToCollection, returnFromAgent, loadedItems, setDraft]);
  const detailPageParams = new URLSearchParams();
  for (const key of ['detailTab', 'intent', 'version', 'comment']) {
    const value = params.get(key);
    if (value) detailPageParams.set(key, value);
  }
  if (detailIntent?.id === detailId) detailPageParams.set('intent', detailIntent.intent.kind);
  const detailPageOrigin = originFrom(location, 'workspaceDetailOrigin') ?? originFrom(location) ?? {
    pathname: location.pathname, search: collectionSearch(location.search, location.pathname), hash: '',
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
    </div>
    <SideSheet
      title={<div className="workspace-panel-heading">
        <span>{mode === 'create' ? (createMode === 'intake' ? '提交需求请求' : '新建工作项') : '工作项详情'}</span>
        <div className="workspace-panel-navigation">
          {mode === 'detail' && detailId ? <Link to={{ pathname: `/tasks/${encodeURIComponent(detailId)}`, search: detailPageParams.toString(), hash: location.hash }} state={{ workspaceDetailOrigin: detailPageOrigin }}>进入详情页</Link> : null}
          {canDock ? <Tooltip content={docked ? '改为悬浮：侧栏浮在内容上方，不挤压列表' : '固定在右侧：侧栏与内容并排显示'} position="bottomRight">
            <Button aria-label={docked ? '侧栏改为悬浮' : '侧栏固定在右侧'} aria-pressed={docked} className="workspace-panel-layout-toggle" icon={docked ? <IconSidebar /> : <IconExpand />} onClick={toggleLayout} size="small" theme="borderless" type="tertiary" />
          </Tooltip> : null}
        </div>
      </div>}
      visible={visible} placement="right" width={phone ? '100%' : panelWidth}
      mask={modal} disableScroll={modal} closeOnEsc keepDOM onCancel={closePanel}
      className={`workspace-panel${modal ? '' : ' workspace-panel--docked'}`} bodyStyle={{ padding: 0, overflow: 'visible' }}
      afterVisibleChange={open => {
        if (open) contentRef.current?.focus({ preventScroll: true });
        else {
          const target = previousFocus.current?.isConnected && previousFocus.current.getClientRects().length ? previousFocus.current : document.querySelector<HTMLElement>('[data-workspace-main]');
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
