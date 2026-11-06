import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Avatar, Banner, Button, Dropdown, Nav, Select, Tag, Toast, Typography } from "@douyinfe/semi-ui";
import { IconArrowLeft, IconBell, IconExit, IconMenu, IconPlus } from "@douyinfe/semi-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProjectAncestorView, ProjectView, SessionView, WorkContextView } from "@yfp/contracts";

import { api } from "@/lib/api";
import { EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/states";
import { workApi } from "@/lib/work-api";
import { useWorkspacePanel, WorkspacePanelProvider } from "@/components/workspace-panel";
import { clearRecentWorkspace, readRecentWorkspace, rememberWorkspace } from "@/lib/workspace-location";
import { getWorkspaceNavigation, isWorkspaceContentRouteOwnedBy } from "@/lib/ui-contributions";



type WorkContextState = "loading" | "error" | "ready" | "unavailable";

const moduleStateCacheRoots: Record<string, true> = {
  "agent-work-context": true,
  assistant: true,
  "external-operation-control": true,
  "module-control": true,
  "module-job-control": true,
  reports: true,
  work: true,
  "work-context": true,
};

type WorkspaceValue = {
  session: SessionView;
  workAvailable: boolean;
  workContext: WorkContextView | null;
  workContextState: WorkContextState;
  workContextError: unknown;
  workAuthorizationEpoch: number;
  retryWorkContext: () => Promise<void>;
  project: ProjectView | null;
  projectId: string | null;
  rootProject: ProjectAncestorView | null;
  projectLineage: ProjectAncestorView[];
  setRootProjectId: (projectId: string) => void;
  refreshSession: () => Promise<void>;
};

const WorkspaceContext = createContext<WorkspaceValue | null>(null);

export function projectHref(path: string, projectId: string | null): string {
  const url = new URL(path, "https://workspace.invalid");
  if (projectId) url.searchParams.set("project", projectId);
  if (url.pathname === "/tasks" && !url.searchParams.has("status")) {
    url.searchParams.set("status", "open");
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

export function moduleAvailable(session: SessionView, moduleId: string): boolean {
  return session.modules.items.some(item => item.id === moduleId && item.available);
}

export function moduleEpoch(session: SessionView, moduleId: string): number {
  return session.modules.items.find(item => item.id === moduleId)?.epoch ?? 0;
}

function workspaceLanding(session: SessionView): "/workbench" | "/reports" | "/agent" {
  if (moduleAvailable(session, "work")) return "/workbench";
  if (moduleAvailable(session, "reports")) return "/reports";
  return "/agent";
}

export type WorkCommandEpoch = {
  capturedEpoch: number;
  currentEpoch: number;
  stale: boolean;
  captureCurrent: () => void;
  requireCurrent: () => number;
};

export function useWorkCommandEpoch(): WorkCommandEpoch {
  const { session, workAvailable } = useWorkspace();
  const currentEpoch = moduleEpoch(session, "work");
  const [capturedEpoch, setCapturedEpoch] = useState(currentEpoch);
  const stale = !workAvailable || capturedEpoch !== currentEpoch;
  const captureCurrent = useCallback(() => {
    if (workAvailable) setCapturedEpoch(currentEpoch);
  }, [currentEpoch, workAvailable]);
  const requireCurrent = useCallback(() => {
    if (stale) throw new Error("Work 能力已在此表单载入后变更。当前输入仍保留，请明确重新载入后再提交。");
    return capturedEpoch;
  }, [capturedEpoch, stale]);
  return { capturedEpoch, currentEpoch, stale, captureCurrent, requireCurrent };
}

export function useWorkspace(): WorkspaceValue {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error("工作区上下文不可用");
  return value;
}

export function useWorkContext(): WorkContextView {
  const { workContext } = useWorkspace();
  if (!workContext) throw new Error("工作上下文尚未就绪");
  return workContext;
}

function projectLineageFor(context: WorkContextView, projectId: string | null): ProjectAncestorView[] {
  if (!projectId) return [];
  const projects = new Map<string, ProjectAncestorView>([
    ...context.projectAncestors,
    ...context.projects,
  ].map((project) => [project.id, {
    id: project.id,
    parentId: project.parentId,
    name: project.name,
    archived: project.archived,
  }]));
  const lineage: ProjectAncestorView[] = [];
  const visited = new Set<string>();
  let current = projects.get(projectId);
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    lineage.unshift(current);
    current = current.parentId ? projects.get(current.parentId) : undefined;
  }
  return lineage;
}

function rootProjectsFor(context: WorkContextView): ProjectAncestorView[] {
  const roots = new Map<string, ProjectAncestorView>();
  for (const project of [...context.projectAncestors, ...context.projects]) {
    if (!project.parentId) roots.set(project.id, {
      id: project.id,
      parentId: null,
      name: project.name,
      archived: project.archived,
    });
  }
  return [...roots.values()].sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
}

function workContextFingerprint(context: WorkContextView): string {
  return JSON.stringify({
    projects: [...context.projects].sort((left, right) => left.id.localeCompare(right.id)),
    projectAncestors: [...context.projectAncestors].sort((left, right) => left.id.localeCompare(right.id)),
  });
}

function WorkspaceProvider({ session, onRefreshSession, children }: {
  session: SessionView; onRefreshSession: () => Promise<void>; children: ReactNode;
}) {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isAgentWorkspace = location.pathname === "/agent";
  const [refreshingWorkContext, setRefreshingWorkContext] = useState(false);
  const [workAuthorizationEpoch, setWorkAuthorizationEpoch] = useState(0);
  const previousWorkContext = useRef<string | null>(null);
  const previousModuleVersion = useRef(session.modules.version);
  const scope = [session.tenant.id, session.person.id] as const;
  const contextKey = ["work-context", ...scope] as const;
  const workAvailable = moduleAvailable(session, "work");
  const clearWorkData = useCallback(() => {
    void queryClient.invalidateQueries({
      predicate: query => {
        const root = query.queryKey[0];
        const hostQuery = root === "profile"
          || root === "attachment-policy"
          || root === "adminPeople"
          || root === "teams"
          || root === "directory-sync"
          || (root === "assistant" && query.queryKey[1] === "settings");
        return root !== "work-context" && !hostQuery;
      },
    });
  }, [queryClient]);

  useEffect(() => {
    const refreshEpoch = () => { void onRefreshSession(); };
    window.addEventListener("yfp:work-epoch-changed", refreshEpoch);
    return () => window.removeEventListener("yfp:work-epoch-changed", refreshEpoch);
  }, [onRefreshSession]);

  useEffect(() => {
    if (previousModuleVersion.current === session.modules.version) return;
    previousModuleVersion.current = session.modules.version;
    void queryClient.invalidateQueries({
      predicate: query => moduleStateCacheRoots[String(query.queryKey[0])] === true,
    });
  }, [queryClient, session.modules.version]);
  const workContextQuery = useQuery({
    queryKey: contextKey,
    queryFn: async () => {
      const previous = queryClient.getQueryData<WorkContextView>(contextKey);
      const context = await workApi.context();
      if (previous && workContextFingerprint(previous) !== workContextFingerprint(context)) {
        clearWorkData();
        setWorkAuthorizationEpoch(value => value + 1);
      }
      return context;
    },
    staleTime: 30_000,
    refetchInterval: 60_000,
    enabled: workAvailable,
  });
  const retryWorkContext = useCallback(async () => {
    if (!workAvailable) return;
    setRefreshingWorkContext(true);
    clearWorkData();
    try {
      await workContextQuery.refetch({ cancelRefetch: false });
    } finally {
      setRefreshingWorkContext(false);
    }
  }, [clearWorkData, workAvailable, workContextQuery.refetch]);
  const workContext = !refreshingWorkContext && !workContextQuery.isError ? workContextQuery.data ?? null : null;
  const workContextState: WorkContextState = !workAvailable
    ? "unavailable"
    : workContext
      ? "ready"
      : refreshingWorkContext || workContextQuery.isPending
        ? "loading"
        : "error";
  const workContextFingerprintValue = workContext ? workContextFingerprint(workContext) : null;

  useEffect(() => {
    if (workContextState !== "ready") {
      if (previousWorkContext.current !== null) clearWorkData();
      previousWorkContext.current = null;
      return;
    }
    previousWorkContext.current = workContextFingerprintValue;
  }, [clearWorkData, workContextFingerprintValue, workContextState]);

  useEffect(() => {
    if (!workAvailable) return;
    const refresh = () => { void workContextQuery.refetch({ cancelRefetch: false }); };
    window.addEventListener("yfp:authorization-changed", refresh);
    return () => window.removeEventListener("yfp:authorization-changed", refresh);
  }, [workAvailable, workContextQuery.refetch]);

  const isPersonalHome = location.pathname === "/" || location.pathname === "/workbench" || location.pathname === "/reports";
  const detailProject = /^\/projects\/([^/]+)(?:\/manage)?$/.exec(location.pathname)?.[1];
  const detailIssueId = /^\/tasks\/([^/]+)$/.exec(location.pathname)?.[1];
  const detailIssue = useQuery({
    queryKey: ["issue", detailIssueId],
    queryFn: () => workApi.issue(detailIssueId as string),
    enabled: Boolean(detailIssueId && workContext),
  });
  const requestedProjectId = detailProject ?? (detailIssueId ? detailIssue.data?.projectId ?? null : searchParams.get("project"));
  const roots = useMemo(() => (workContext && !isPersonalHome && !isAgentWorkspace)
    ? rootProjectsFor(workContext).filter(candidate => !candidate.archived)
    : [], [isAgentWorkspace, isPersonalHome, workContext]);
  const defaultProjectId = roots.length === 1 ? roots[0].id : null;
  const currentProjectId = isPersonalHome ? null : isAgentWorkspace ? requestedProjectId : requestedProjectId ?? (detailIssueId || location.pathname === "/people" ? null : defaultProjectId);
  const project = workContext?.projects.find(candidate => candidate.id === currentProjectId) ?? null;
  const projectLineage = workContext ? projectLineageFor(workContext, currentProjectId) : [];
  const rootProject = projectLineage[0] ?? null;
  const refreshSession = useCallback(async () => {
    await onRefreshSession();
    await retryWorkContext();
  }, [onRefreshSession, retryWorkContext]);

  useEffect(() => {
    if (!detailIssueId || !detailIssue.data) return;
    const next = new URLSearchParams(location.search);
    if (next.get("project") === detailIssue.data.projectId) return;
    next.set("project", detailIssue.data.projectId);
    navigate({ pathname: location.pathname, search: next.toString(), hash: location.hash }, { replace: true, state: location.state });
  }, [detailIssueId, detailIssue.data, location, navigate]);

  useEffect(() => {
    if (!workContext) return;
    const pathKind = location.pathname === "/tasks" ? "tasks"
      : location.pathname === "/projects" || /^\/projects\/[^/]+$/.test(location.pathname) ? "projects" : null;
    const directory = project ?? workContext.projectAncestors.find(candidate => candidate.id === currentProjectId);
    if (!pathKind || !directory || directory.archived || (pathKind === "tasks" && !project)) return;
    const selectedView = searchParams.get("view");
    const configuredView = workContext.projects.find(candidate => candidate.id === directory.id)?.scenario.defaultView ?? "table";
    const view = selectedView === "board" || selectedView === "gantt" || selectedView === "table" ? selectedView : configuredView;
    rememberWorkspace(session, { pathKind, projectId: directory.id, view });
  }, [location.pathname, project, currentProjectId, session, searchParams, workContext]);

  const setRootProjectId = useCallback((id: string) => {
    const next = new URLSearchParams();
    next.set("project", id);
    const path = location.pathname;
    let pathname = "/projects";
    if (path === "/tasks" || path.startsWith("/tasks/")) {
      pathname = "/tasks";
      const view = searchParams.get("view");
      if (view === "board" || view === "gantt" || view === "table") next.set("view", view);
      next.set("status", "open");
    } else if (path === "/people" || path === "/proposals" || path === "/review") {
      pathname = path;
    } else if (/^\/projects\/[^/]+\/manage$/.test(path)) {
      pathname = `/projects/${encodeURIComponent(id)}/manage`;
      const tab = searchParams.get("tab");
      if (tab) next.set("tab", tab);
    }
    navigate({ pathname, search: next.toString() });
  }, [location.pathname, searchParams, navigate]);
  const value = useMemo<WorkspaceValue>(() => ({
    session, workAvailable, workContext, workContextState, workContextError: workContextQuery.error, workAuthorizationEpoch, retryWorkContext, project, projectId: project?.id ?? null, rootProject, projectLineage, refreshSession, setRootProjectId,
  }), [session, workAvailable, workContext, workContextState, workContextQuery.error, workAuthorizationEpoch, retryWorkContext, project, rootProject, projectLineage, refreshSession, setRootProjectId]);
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}


function WorkspaceNav() {
  const { rootProject, session } = useWorkspace();
  const { pathname } = useLocation();
  const entries = getWorkspaceNavigation(session);
  const active = entries.find(entry => entry.activePaths.some(path => pathname === path || pathname.startsWith(`${path}/`)));
  const href = (entry: typeof entries[number]) => entry.projectScoped ? projectHref(entry.to, rootProject?.id ?? null) : entry.to;
  return <>
    <nav className="workspace-desktop-nav hidden min-w-0 lg:block" aria-label="主导航">
      <Nav mode="horizontal" style={{ border: 0, background: "transparent" }}
        selectedKeys={active ? [active.to] : []}
        items={entries.map(entry => ({ itemKey: entry.to, text: entry.label }))}
        renderWrapper={({ itemElement, props }) => {
          const entry = entries.find(candidate => candidate.to === String(props.itemKey));
          return <NavLink key={props.itemKey} style={{ textDecoration: "none" }} to={entry ? href(entry) : String(props.itemKey)}>{itemElement}</NavLink>;
        }}
      />
    </nav>
    <div className="workspace-mobile-nav lg:hidden">
      <Dropdown clickToHide trigger="click" position="bottomLeft" render={<Dropdown.Menu>
        {entries.map(entry => <Dropdown.Item key={entry.to}><Link className="block w-full" to={href(entry)}>{entry.label}</Link></Dropdown.Item>)}
      </Dropdown.Menu>}>
        <Button aria-label="打开主导航" theme="borderless" icon={<IconMenu />}>{active?.label ?? "导航"}</Button>
      </Dropdown>
    </div>
  </>;
}

function AccountMenu() {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const logout = useMutation({
    mutationFn: () => api.logout(session.csrfToken),
    onSuccess: () => { clearRecentWorkspace(session); queryClient.clear(); window.location.replace("/"); },
    onError: error => Toast.error(error instanceof Error ? error.message : "退出失败"),
  });
  return <Dropdown clickToHide trigger="click" position="bottomRight" render={<Dropdown.Menu>
    <Dropdown.Title><div className="flex flex-col gap-1"><span>{session.person.name}</span><Typography.Text size="small" type="tertiary">{session.person.jobTitle || "成员"}</Typography.Text></div></Dropdown.Title>
    <Dropdown.Divider />
    <Dropdown.Item><Link className="block w-full" to="/settings">个人与连接设置</Link></Dropdown.Item>
    {session.isAdmin ? <Dropdown.Item><Link className="block w-full" to="/admin">后台管理</Link></Dropdown.Item> : null}
    <Dropdown.Item><Link className="block w-full" to="/governance">发布与数据治理</Link></Dropdown.Item>
    <Dropdown.Divider />
    <Dropdown.Item icon={<IconExit />} disabled={logout.isPending} onClick={() => logout.mutate()}>{logout.isPending ? "正在退出" : "退出登录"}</Dropdown.Item>
  </Dropdown.Menu>}>
    <Button aria-label="账户菜单" theme="borderless" style={{ padding: 0 }}><Avatar size="small" color="blue">{session.person.name.slice(0, 2).toUpperCase()}</Avatar></Button>
  </Dropdown>;
}

function WorkspaceHeader() {
  const { project, projectLineage, rootProject, session, setRootProjectId, workAvailable, workContext } = useWorkspace();
  const { returnToCollection } = useWorkspacePanel();
  const location = useLocation();
  const { pathname } = location;
  const isProjectSpace = workAvailable && (pathname.startsWith("/projects") || pathname.startsWith("/tasks") || pathname === "/proposals" || pathname === "/review" || (pathname === "/people" && Boolean(project)));
  const navigate = useNavigate();
  const selector = useRef<Select>(null);
  const roots = isProjectSpace && workContext ? rootProjectsFor(workContext) : [];
  const activeRoots = roots.filter(candidate => !candidate.archived);
  const archivedRoots = roots.filter(candidate => candidate.archived);
  const descendants = projectLineage.slice(1);
  const names = new Map<string, number>();
  for (const root of roots) names.set(root.name, (names.get(root.name) ?? 0) + 1);
  const label = (root: ProjectAncestorView) => (names.get(root.name) ?? 0) > 1 ? `${root.name} · ${root.id.slice(0, 6)}` : root.name;
  const contextProjectId = project?.id ?? projectLineage.at(-1)?.id ?? rootProject?.id ?? null;
  const taskSection = pathname.startsWith("/tasks") || pathname === "/review" || pathname === "/proposals";
  const memberSection = pathname.endsWith("/manage");
  if (pathname === "/agent") return null;
  if (workAvailable && /^\/tasks\/[^/]+$/.test(pathname)) return <header className="workspace-header workspace-header--focused">
    <div className="workspace-focusbar">
      <Button aria-label="返回需求列表" icon={<IconArrowLeft />} onClick={returnToCollection} theme="borderless" type="tertiary">返回</Button>
      <span>需求详情</span>
    </div>
  </header>;
  return <header className="workspace-header">
    <div className="workspace-topbar">
      <NavLink className="workspace-brand" to={workspaceLanding(session)} aria-label="研发协作首页">
        <span className="workspace-brand-mark">研</span><span className="workspace-brand-name">研发协作</span>
      </NavLink>
      <WorkspaceNav />
      <div className="workspace-actions">
        <Button theme="light" onClick={() => navigate(projectHref("/agent", project?.id ?? null), {
          state: { workspaceAgentOrigin: { pathname, search: location.search, hash: location.hash } },
        })}>Agent 工作台</Button>
        <Button aria-label="通知" theme="borderless" type="tertiary" icon={<IconBell />} onClick={() => navigate("/notifications")} />
        <AccountMenu />
      </div>
    </div>
    {isProjectSpace && workContext ? <div className="workspace-contextbar">
      <Select ref={selector} aria-label="选择顶级项目" placeholder="选择顶级项目" className="workspace-project-select"
        filter searchPosition="dropdown" searchPlaceholder="搜索项目名称" value={rootProject?.id}
        onChange={value => typeof value === "string" && setRootProjectId(value)}
        outerBottomSlot={session.isAdmin ? <div className="workspace-root-create"><Button block theme="borderless" icon={<IconPlus />} onClick={() => { selector.current?.close(); navigate("/projects?create=1"); }}>创建顶级项目</Button></div> : undefined}>
        <Select.OptGroup label="项目" key={`active:${activeRoots.map(item => `${item.id}:${item.name}`).join(",")}`}>
          {activeRoots.map(candidate => <Select.Option value={candidate.id} label={label(candidate)} key={candidate.id} />)}
        </Select.OptGroup>
        {archivedRoots.length ? <Select.OptGroup label="已归档" key={`archived:${archivedRoots.map(item => `${item.id}:${item.name}`).join(",")}`}>
          {archivedRoots.map(candidate => <Select.Option value={candidate.id} label={label(candidate)} key={candidate.id} />)}
        </Select.OptGroup> : null}
      </Select>
      {contextProjectId ? <nav className="workspace-context-tabs" aria-label="项目工作区">
        <Link aria-current={!taskSection && !memberSection && pathname !== "/people" ? "page" : undefined} to={projectHref("/projects", rootProject?.id ?? contextProjectId)}>概览</Link>
        {project ? <Link aria-current={taskSection ? "page" : undefined} to={projectHref("/tasks", project.id)}>任务</Link> : null}
        <Link aria-current={memberSection ? "page" : undefined} to={`/projects/${encodeURIComponent(contextProjectId)}/manage?tab=members`}>成员与设置</Link>
      </nav> : null}
      {descendants.length ? <div className="workspace-breadcrumb" aria-label="项目路径">
        {descendants.map((ancestor, index) => <span key={ancestor.id}>
          {index > 0 ? <span aria-hidden="true"> / </span> : null}
          <Link className="workspace-breadcrumb-name" to={taskSection && workContext.projects.some(item => item.id === ancestor.id) ? projectHref("/tasks", ancestor.id) : `/projects/${ancestor.id}`}>{ancestor.name}</Link>
        </span>)}
      </div> : null}
      {project?.archived ? <Tag size="small" color="grey">已归档 · 只读</Tag> : null}
    </div> : null}
  </header>;
}

export function WorkspaceShell({ session, onRefreshSession }: { session: SessionView; onRefreshSession: () => Promise<void> }) {
  return <WorkspaceProvider session={session} onRefreshSession={onRefreshSession}>
    <WorkspacePanelProvider>
      <WorkspaceHeader />
      <main className="workspace-main" data-workspace-main tabIndex={-1}><WorkspaceContent /></main>
    </WorkspacePanelProvider>
  </WorkspaceProvider>;
}

function WorkspaceContent() {
  const { project, session, workAvailable, workContextError, workContextState, retryWorkContext } = useWorkspace();
  const { pathname } = useLocation();
  const workEpoch = moduleEpoch(session, "work");
  const previousWorkEpoch = useRef(workEpoch);
  const lastAvailableWorkPath = useRef<string | null>(null);
  const [workEpochChanged, setWorkEpochChanged] = useState(false);
  useEffect(() => {
    if (previousWorkEpoch.current !== workEpoch) setWorkEpochChanged(true);
    previousWorkEpoch.current = workEpoch;
  }, [workEpoch]);
  const workRoute = isWorkspaceContentRouteOwnedBy("work", pathname);
  useEffect(() => {
    if (workAvailable && workRoute) lastAvailableWorkPath.current = pathname;
  }, [pathname, workAvailable, workRoute]);
  const qualifiedHistoryRoute = /^\/tasks\/[^/]+$/.test(pathname);
  const staleWorkWarning = workEpochChanged ? <Banner closeIcon={null} description={<span>Work 能力已在当前页面载入后变更。本地输入仍保留且不会自动提交或重放；<Button onClick={() => window.location.reload()} size="small" theme="borderless">放弃本地输入并重新载入</Button></span>} fullMode={false} title="Work 页面当前只读" type="warning" /> : null;
  if (pathname === "/" && !workAvailable) return <Navigate replace to={workspaceLanding(session)} />;
  if (workRoute && !workAvailable) return <>
    {staleWorkWarning}
    <Banner closeIcon={null} description="Work 当前已停用。页面中已加载的合格历史和本地未保存输入会保留，但所有 Work 写入均已停止；重新启用不会自动提交或重放任何本地输入。" fullMode={false} title="项目协作当前只读" type="warning" />
    {qualifiedHistoryRoute || lastAvailableWorkPath.current === pathname ? <Outlet /> : <EmptyPanel action={<Link to={workspaceLanding(session)}>{workspaceLanding(session) === "/reports" ? "前往工作报告" : "前往 Agent 工作台"}</Link>} description="当前没有可安全选择的 Work 项目。只有合格的历史任务链接可以继续以只读方式打开；系统不会自动选择其他项目。" title="Work 已停用" />}
  </>;
  if (workRoute && workContextState === "loading") {
    return <div className="flex flex-col gap-3"><p role="status">正在确认工作区访问范围…</p><LoadingPanel rows={4} /></div>;
  }
  if (workRoute && workContextState === "error") {
    return <div className="flex flex-col gap-3">
      <ErrorPanel error={workContextError} onRetry={() => { void retryWorkContext(); }} title="无法加载工作区访问范围" />
      <p className="text-sm text-tertiary">身份仍然有效。你可以前往 <Link className="text-primary" to="/settings">个人设置</Link>、<Link className="text-primary" to={workspaceLanding(session)}>{workspaceLanding(session) === "/agent" ? "Agent 工作台" : workspaceLanding(session) === "/reports" ? "工作报告" : "我的工作"}</Link> 或 <Link className="text-primary" to="/notifications">通知</Link>。</p>
    </div>;
  }
  const projectRequired = ["/tasks", "/proposals", "/review"].includes(pathname);
  if (!project && projectRequired) return <EmptyPanel title="请选择可访问的项目" description="当前链接的项目不可用或尚未获得成员资格。不会自动切换到另一个项目显示数据。" action={
    <Link className="text-primary" to={session.isAdmin ? "/projects?create=1" : "/projects"}>{session.isAdmin ? "创建或维护项目" : "查看我的项目"}</Link>
  } />;
  return <>
    {staleWorkWarning}
    {project?.archived && projectRequired ? <div className="mb-4"><Banner type="info" closeIcon={null} title="项目已归档" description="历史任务和记录仍可查看。需要继续协作时，请由有权人员在项目设置中恢复项目。" /></div> : null}
    <Outlet />
  </>;
}

export function WorkspaceIndex() {
  const { session, workAvailable, workContext } = useWorkspace();
  const [{ recent, invalid }] = useState(() => !workContext || session.preferences.defaultPage === "home"
    ? { recent: null, invalid: false }
    : readRecentWorkspace(session, workContext));
  useEffect(() => { if (invalid) Toast.info("最近工作区已不可用，请重新选择项目。"); }, [invalid]);
  if (!workAvailable) return <Navigate replace to={workspaceLanding(session)} />;
  if (!workContext) return null;
  if (session.preferences.defaultPage === "home") {
    return <Navigate replace to="/workbench" />;
  }
  if (session.preferences.defaultPage === "tasks") {
    const available = workContext.projects.filter(candidate => !candidate.archived);
    const current = available.find(candidate => candidate.id === recent?.projectId) ?? (available.length === 1 ? available[0] : null);
    if (current) return <Navigate replace to={projectHref("/tasks", current.id)} />;
  }
  const roots = rootProjectsFor(workContext).filter(candidate => !candidate.archived);
  const recentRoot = recent ? projectLineageFor(workContext, recent.projectId)[0] : null;
  const selectedRoot = recentRoot ?? (roots.length === 1 ? roots[0] : null);
  return <Navigate replace to={projectHref("/projects", selectedRoot?.id ?? null)} />;
}

export function ManagerRoute({ children }: { children: ReactNode }) {
  const { project } = useWorkspace();
  if (project?.role !== "manager") return <EmptyPanel title="无权访问管理功能" description="此功能仅向当前项目管理者开放。成员可在任务、团队和通知中处理自己的工作。" />;
  return <>{children}</>;
}

export function AdministrationRoute({ children }: { children: ReactNode }) {
  const { session } = useWorkspace();
  if (!session.isAdmin) return <EmptyPanel title="无权访问后台管理" description="组织成员和权限维护仅向应用管理员开放；项目管理者不自动获得组织管理资格。" />;
  return <>{children}</>;
}
