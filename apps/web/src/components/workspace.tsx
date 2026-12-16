import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Avatar, Badge, Banner, Button, Dropdown, Select, Tag, Toast, Typography } from "@douyinfe/semi-ui";
import { IconArrowLeft, IconArticle, IconBell, IconBolt, IconCheckList, IconChevronDown, IconExit, IconFolder, IconGridView, IconHome, IconLayers, IconMenu, IconPlus, IconSetting, IconShield, IconUserGroup } from "@douyinfe/semi-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProjectAncestorView, ProjectTreeNode, ProjectView, SessionView, WorkContextView } from "@yfp/contracts";

import { api } from "@/lib/api";
import { EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/states";
import { workApi } from "@/lib/work-api";
import { useWorkspacePanel, WorkspacePanelProvider } from "@/components/workspace-panel";
import { clearRecentWorkspace, readRecentWorkspace, rememberWorkspace } from "@/lib/workspace-location";
import { getWorkspaceNavigation, isWorkspaceContentRouteOwnedBy } from "@/lib/ui-contributions";



type WorkContextState = "loading" | "error" | "ready" | "unavailable";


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


/** Where "home" leads: the Agent home page, or 我的工作 when the person's Agent is switched off. */
export function workspaceLandingFor(session: SessionView): string {
  return session.agent.enabled ? "/home" : "/workbench";
}



/** The workspace when rendered inside one; components that also show outside it (previews, dialogs) use this. */
export function useOptionalWorkspace(): WorkspaceValue | null {
  return useContext(WorkspaceContext);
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
  const detailProject = /^\/projects\/([^/]+)(?:\/manage|\/milestones)?$/.exec(location.pathname)?.[1];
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
    } else if (/^\/projects\/[^/]+\/milestones$/.test(path)) {
      pathname = `/projects/${encodeURIComponent(id)}/milestones`;
    }
    navigate({ pathname, search: next.toString() });
  }, [location.pathname, searchParams, navigate]);
  const value = useMemo<WorkspaceValue>(() => ({
    session, workAvailable, workContext, workContextState, workContextError: workContextQuery.error, workAuthorizationEpoch, retryWorkContext, project, projectId: project?.id ?? null, rootProject, projectLineage, refreshSession, setRootProjectId,
  }), [session, workAvailable, workContext, workContextState, workContextQuery.error, workAuthorizationEpoch, retryWorkContext, project, rootProject, projectLineage, refreshSession, setRootProjectId]);
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}


const navigationIcons: Record<string, ReactNode> = {
  "/home": <IconHome />,
  "/workbench": <IconCheckList />,
  "/projects": <IconFolder />,
  "/reports": <IconArticle />,
  "/people": <IconUserGroup />,
  "/views": <IconLayers />,
  "/automations": <IconBolt />,
};

function pathActive(pathname: string, paths: readonly string[]): boolean {
  return paths.some(path => pathname === path || pathname.startsWith(`${path}/`));
}

function useUnreadNotifications(): number {
  // The badge needs only the count; the server answers it without sending the inbox.
  const notifications = useQuery({ queryKey: ["notifications", "badge"], queryFn: () => api.notifications({ limit: 1 }), staleTime: 30_000, refetchInterval: 60_000 });
  return notifications.data?.unreadCount ?? 0;
}

/**
 * How many open work items the person handles now, for the badge on 我的工作; null when switched off in personal
 * settings or unavailable. It shares 我的工作's own summary query, so the two agree.
 */
function useWorkBadge(): number | null {
  const { session, workAvailable } = useWorkspace();
  const enabled = workAvailable && session.preferences.workBadge;
  const summary = useQuery({ queryKey: ["personal-work-summary", null], queryFn: () => workApi.personalWorkSummary({}), enabled, staleTime: 30_000, refetchInterval: 120_000 });
  return enabled ? summary.data?.counts.handling ?? null : null;
}

function NavBadge({ count }: { count: number | null }) {
  if (!count) return null;
  return <span className="workspace-nav__badge" aria-label={`${count} 项待你处理`}>{count > 99 ? "99+" : count}</span>;
}

function WorkspaceNav() {
  const { rootProject, session } = useWorkspace();
  const { pathname } = useLocation();
  const entries = getWorkspaceNavigation(session);
  const workBadge = useWorkBadge();
  const href = (entry: typeof entries[number]) => entry.projectScoped ? projectHref(entry.to, rootProject?.id ?? null) : entry.to;
  return <nav className="workspace-nav" aria-label="主导航">
    {entries.map(entry => <Link key={entry.to} className="workspace-nav__item" aria-current={pathActive(pathname, entry.activePaths) ? "page" : undefined} to={href(entry)}>
      <span className="workspace-nav__icon" aria-hidden="true">{navigationIcons[entry.to] ?? <IconGridView />}</span>{entry.label}
      {entry.to === "/workbench" ? <NavBadge count={workBadge} /> : null}
    </Link>)}
  </nav>;
}

function WorkspaceMobileNav() {
  const { rootProject, session } = useWorkspace();
  const { pathname } = useLocation();
  const entries = getWorkspaceNavigation(session);
  const active = entries.find(entry => pathActive(pathname, entry.activePaths));
  const workBadge = useWorkBadge();
  const href = (entry: typeof entries[number]) => entry.projectScoped ? projectHref(entry.to, rootProject?.id ?? null) : entry.to;
  return <div className="workspace-mobile-nav">
    <Dropdown clickToHide trigger="click" position="bottomLeft" render={<Dropdown.Menu>
      {entries.map(entry => <Dropdown.Item key={entry.to} active={entry === active} icon={navigationIcons[entry.to]}><Link className="flex w-full items-center gap-2" to={href(entry)}>{entry.label}{entry.to === "/workbench" ? <NavBadge count={workBadge} /> : null}</Link></Dropdown.Item>)}
      <Dropdown.Divider />
      <Dropdown.Item icon={<IconSetting />}><Link className="block w-full" to="/settings">个人设置</Link></Dropdown.Item>
      {session.isAdmin ? <Dropdown.Item icon={<IconShield />}><Link className="block w-full" to="/admin">后台管理</Link></Dropdown.Item> : null}
    </Dropdown.Menu>}>
      <Button aria-label="打开主导航" theme="borderless" type="tertiary" icon={<IconMenu />}>{active?.label ?? "导航"}</Button>
    </Dropdown>
  </div>;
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
    <Dropdown.Divider />
    <Dropdown.Item icon={<IconExit />} disabled={logout.isPending} onClick={() => logout.mutate()}>{logout.isPending ? "正在退出" : "退出登录"}</Dropdown.Item>
  </Dropdown.Menu>}>
    <button aria-label="账户菜单" className="workspace-account" type="button">
      <Avatar size="extra-small" color="blue">{session.person.name.slice(0, 2).toUpperCase()}</Avatar>
    </button>
  </Dropdown>;
}

type ScopeOption = { id: string; name: string; archived: boolean };

function treeChildren(nodes: ProjectTreeNode[], parentId: string): ProjectTreeNode[] | null {
  for (const node of nodes) {
    if (node.id === parentId) return node.children;
    const found = treeChildren(node.children, parentId);
    if (found) return found;
  }
  return null;
}

// The directory tree also lists projects you can only browse; until it loads, the projects in your work context stand in.
function childProjectsOf(parentId: string, tree: ProjectTreeNode[] | undefined, context: WorkContextView): ScopeOption[] {
  const fromTree = tree ? treeChildren(tree, parentId) : null;
  const children: ScopeOption[] = fromTree ?? [...new Map([...context.projectAncestors, ...context.projects]
    .filter(item => item.parentId === parentId)
    .map(item => [item.id, item])).values()];
  return children
    .map(({ id, name, archived }) => ({ id, name, archived }))
    .sort((left, right) => Number(left.archived) - Number(right.archived) || left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
}

function ScopeStep({ current, options, onPick, placeholder, value }: {
  current?: boolean; options: ScopeOption[]; onPick: (id: string) => void; placeholder?: string; value?: ScopeOption;
}) {
  const triggerClass = ["workspace-scope__trigger", current ? "workspace-scope__trigger--current" : "", value ? "" : "workspace-scope__trigger--empty"].filter(Boolean).join(" ");
  return <span className={current ? "workspace-scope__step workspace-scope__step--current" : "workspace-scope__step"}>
    <span className="workspace-scope__separator" aria-hidden="true">/</span>
    <Dropdown clickToHide trigger="click" position="bottomLeft" render={<Dropdown.Menu className="workspace-scope__menu">
      {options.map(option => <Dropdown.Item key={option.id} active={option.id === value?.id} onClick={() => onPick(option.id)}>
        <span className="workspace-scope__option">{option.name}</span>
        {option.archived ? <Tag size="small" color="grey">已归档</Tag> : null}
      </Dropdown.Item>)}
    </Dropdown.Menu>}>
      <button type="button" className={triggerClass} aria-label={value ? `切换项目：${value.name}` : placeholder} aria-current={current ? "location" : undefined} title={value?.name}>
        <span className="workspace-scope__name">{value?.name ?? placeholder}</span>
        <IconChevronDown className="workspace-scope__chevron" size="small" />
      </button>
    </Dropdown>
  </span>;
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
  const milestoneSection = pathname.endsWith("/milestones");
  // A breadcrumb step keeps the section you are in, so climbing to a parent project shows the same kind of page for it.
  const scopeHref = (id: string) => {
    if (!workContext?.projects.some(item => item.id === id)) return `/projects/${encodeURIComponent(id)}`;
    if (taskSection) return projectHref("/tasks", id);
    if (memberSection) return `/projects/${encodeURIComponent(id)}/manage${location.search}`;
    if (milestoneSection) return `/projects/${encodeURIComponent(id)}/milestones`;
    return `/projects/${encodeURIComponent(id)}`;
  };
  const projectTree = useQuery({
    queryKey: ["project-tree", session.tenant.id, session.person.id],
    queryFn: workApi.projectTree,
    enabled: Boolean(isProjectSpace && workContext && rootProject),
  });
  const currentChildren = workContext && contextProjectId ? childProjectsOf(contextProjectId, projectTree.data, workContext) : [];
  const overviewHref = descendants.length && contextProjectId
    ? `/projects/${encodeURIComponent(contextProjectId)}`
    : projectHref("/projects", rootProject?.id ?? contextProjectId);
  const unread = useUnreadNotifications();
  if (pathname === "/agent") return null;
  if (workAvailable && /^\/tasks\/[^/]+$/.test(pathname)) return <header className="workspace-header workspace-header--focused">
    <div className="workspace-focusbar">
      <Button aria-label="返回工作项列表" icon={<IconArrowLeft />} onClick={returnToCollection} theme="borderless" type="tertiary">返回</Button>
      <span>工作项详情</span>
    </div>
  </header>;
  return <header className="workspace-header">
    <div className="workspace-topbar">
      <NavLink className="workspace-brand" to={workspaceLandingFor(session)} aria-label={`${session.site.name}首页`}>
        <span className="workspace-brand-mark">{Array.from(session.site.name)[0]}</span><span className="workspace-brand-name">{session.site.name}</span>
      </NavLink>
      <WorkspaceNav />
      <WorkspaceMobileNav />
      <div className="workspace-actions">
        {(() => {
          const bell = <Button aria-label={unread ? `通知（${unread} 条未读）` : "通知"} theme="borderless" type="tertiary" icon={<IconBell />} onClick={() => navigate("/notifications")} />;
          return unread ? <Badge dot type="danger">{bell}</Badge> : bell;
        })()}
        <AccountMenu />
      </div>
    </div>
    {isProjectSpace && workContext ? <div className="workspace-contextbar">
      <nav className="workspace-scope" aria-label="项目路径">
        {/* onSelect rather than onChange: picking the root you are already under, from inside a sub-project, climbs back to it. */}
        <Select ref={selector} aria-label="选择顶级项目" placeholder="选择顶级项目" className="workspace-project-select"
          filter searchPosition="dropdown" searchPlaceholder="搜索项目名称" value={rootProject?.id}
          onSelect={value => typeof value === "string" && setRootProjectId(value)}
          outerBottomSlot={session.isAdmin ? <div className="workspace-root-create"><Button block theme="borderless" icon={<IconPlus />} onClick={() => { selector.current?.close(); navigate("/projects?create=1"); }}>创建顶级项目</Button></div> : undefined}>
          <Select.OptGroup label="项目" key={`active:${activeRoots.map(item => `${item.id}:${item.name}`).join(",")}`}>
            {activeRoots.map(candidate => <Select.Option value={candidate.id} label={label(candidate)} key={candidate.id} />)}
          </Select.OptGroup>
          {archivedRoots.length ? <Select.OptGroup label="已归档" key={`archived:${archivedRoots.map(item => `${item.id}:${item.name}`).join(",")}`}>
            {archivedRoots.map(candidate => <Select.Option value={candidate.id} label={label(candidate)} key={candidate.id} />)}
          </Select.OptGroup> : null}
        </Select>
        {descendants.map((ancestor, index) => <ScopeStep key={ancestor.id} current={index === descendants.length - 1}
          value={ancestor} options={ancestor.parentId ? childProjectsOf(ancestor.parentId, projectTree.data, workContext) : [ancestor]}
          onPick={id => navigate(scopeHref(id))} />)}
        {currentChildren.length ? <ScopeStep placeholder="子项目" options={currentChildren} onPick={id => navigate(scopeHref(id))} /> : null}
        {project?.archived ? <Tag size="small" color="grey">已归档 · 只读</Tag> : null}
      </nav>
      {contextProjectId ? <nav className="workspace-context-tabs" aria-label="项目工作区">
        <Link aria-current={!taskSection && !memberSection && !milestoneSection && pathname !== "/people" ? "page" : undefined} to={overviewHref}>概览</Link>
        {project ? <Link aria-current={taskSection ? "page" : undefined} to={projectHref("/tasks", project.id)}>工作项</Link> : null}
        {project ? <Link aria-current={milestoneSection ? "page" : undefined} to={`/projects/${encodeURIComponent(project.id)}/milestones`}>里程碑</Link> : null}
        <Link aria-current={memberSection ? "page" : undefined} to={`/projects/${encodeURIComponent(contextProjectId)}/manage?tab=members`}>成员与设置</Link>
      </nav> : null}
    </div> : null}
  </header>;
}

export function WorkspaceShell({ session, onRefreshSession }: { session: SessionView; onRefreshSession: () => Promise<void> }) {
  return <WorkspaceProvider session={session} onRefreshSession={onRefreshSession}>
    <WorkspacePanelProvider>
      <WorkspaceHeader />
      <WorkspaceMain />
    </WorkspacePanelProvider>
  </WorkspaceProvider>;
}

function WorkspaceMain() {
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  // The content pane is the scroll container, so a new page starts at its top like a fresh document would.
  useEffect(() => { main.current?.scrollTo({ top: 0 }); }, [pathname]);
  return <main className="workspace-main" data-workspace-main ref={main} tabIndex={-1}><WorkspaceContent /></main>;
}

function WorkspaceContent() {
  const { project, session, workAvailable, workContextError, workContextState, retryWorkContext } = useWorkspace();
  const { pathname } = useLocation();
  const lastAvailableWorkPath = useRef<string | null>(null);
  const workRoute = isWorkspaceContentRouteOwnedBy("work", pathname);
  useEffect(() => {
    if (workAvailable && workRoute) lastAvailableWorkPath.current = pathname;
  }, [pathname, workAvailable, workRoute]);
  const qualifiedHistoryRoute = /^\/tasks\/[^/]+$/.test(pathname);
  const workspaceLanding = workspaceLandingFor(session);
  if (pathname === "/" && !workAvailable) return <Navigate replace to={workspaceLanding} />;
  if (workRoute && !workAvailable) return <>
    <Banner closeIcon={null} description="Work 当前已停用。页面中已加载的合格历史和本地未保存输入会保留，但所有 Work 写入均已停止；重新启用不会自动提交或重放任何本地输入。" fullMode={false} title="项目协作当前只读" type="warning" />
    {qualifiedHistoryRoute || lastAvailableWorkPath.current === pathname ? <Outlet /> : <EmptyPanel action={<Link to={workspaceLanding}>前往首页</Link>} description="当前没有可安全选择的 Work 项目。只有合格的历史工作项链接可以继续以只读方式打开；系统不会自动选择其他项目。" title="Work 已停用" />}
  </>;
  if (workRoute && workContextState === "loading") {
    return <div className="flex flex-col gap-3"><p role="status">正在确认工作区访问范围…</p><LoadingPanel rows={4} /></div>;
  }
  if (workRoute && workContextState === "error") {
    return <div className="flex flex-col gap-3">
      <ErrorPanel error={workContextError} onRetry={() => { void retryWorkContext(); }} title="无法加载工作区访问范围" />
      <p className="text-sm text-tertiary">身份仍然有效。你可以前往 <Link className="text-primary" to="/settings">个人设置</Link>、<Link className="text-primary" to={workspaceLanding}>首页</Link> 或 <Link className="text-primary" to="/notifications">通知</Link>。</p>
    </div>;
  }
  const projectRequired = ["/tasks", "/proposals", "/review"].includes(pathname);
  if (!project && projectRequired) return <div className="page-layout page-layout--narrow"><EmptyPanel title="请选择可访问的项目" description="当前链接的项目不可用或尚未获得成员资格。不会自动切换到另一个项目显示数据。" action={
    <Link className="text-primary" to={session.isAdmin ? "/projects?create=1" : "/projects"}>{session.isAdmin ? "创建或维护项目" : "查看我的项目"}</Link>
  } /></div>;
  return <>
    {project?.archived && projectRequired ? <div className="mb-4"><Banner type="info" closeIcon={null} title="项目已归档" description="历史工作项和记录仍可查看。需要继续协作时，请由有权人员在项目设置中恢复项目。" /></div> : null}
    <Outlet />
  </>;
}

export function WorkspaceIndex() {
  const { session, workAvailable, workContext } = useWorkspace();
  const [{ recent, invalid }] = useState(() => !workContext || session.preferences.defaultPage === "home" || session.preferences.defaultPage === "agent"
    ? { recent: null, invalid: false }
    : readRecentWorkspace(session, workContext));
  useEffect(() => { if (invalid) Toast.info("最近工作区已不可用，请重新选择项目。"); }, [invalid]);
  if (!workAvailable) return <Navigate replace to={workspaceLandingFor(session)} />;
  if (!workContext) return null;
  if (session.preferences.defaultPage === "agent") return <Navigate replace to={workspaceLandingFor(session)} />;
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
  if (project?.role !== "manager") return <EmptyPanel title="无权访问管理功能" description="此功能仅向当前项目管理者开放。成员可在工作项、团队和通知中处理自己的工作。" />;
  return <>{children}</>;
}

/** Agent pages; people whose Agent is switched off land on 我的工作 instead. */
export function AgentRoute({ children }: { children: ReactNode }) {
  const { session } = useWorkspace();
  if (!session.agent.enabled) return <Navigate replace to="/workbench" />;
  return <>{children}</>;
}

export function AdministrationRoute({ children }: { children: ReactNode }) {
  const { session } = useWorkspace();
  if (!session.isAdmin) return <EmptyPanel title="无权访问后台管理" description="组织成员和权限维护仅向应用管理员开放；项目管理者不自动获得组织管理资格。" />;
  return <>{children}</>;
}
