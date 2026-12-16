import { lazy, type ReactNode } from "react";
import { Navigate, useLocation, useParams } from "react-router-dom";
import type { BuiltinModuleId, SessionView } from "@yfp/contracts";

export type UiContributionOwner = BuiltinModuleId;
export type UiRouteGuard = "admin" | "manager" | "agent";

export type UiRouteContribution = Readonly<{
  id: string;
  owner: UiContributionOwner;
  order: number;
  path?: string;
  index?: true;
  guard?: UiRouteGuard;
  workspaceContent?: true;
  render: () => ReactNode;
}>;

export type WorkspaceNavigationContribution = Readonly<{
  id: string;
  owner: UiContributionOwner;
  order: number;
  to: string;
  label: string;
  activePaths: readonly string[];
  projectScoped?: true;
  available: (session: SessionView) => boolean;
}>;

export type AdminSettingsGroup = "organization" | "applications" | "operations";
export type AdminSettingsContribution = Readonly<{
  id: string;
  owner: UiContributionOwner;
  order: number;
  title: string;
  description: string;
  group: AdminSettingsGroup;
  href: string;
  render: () => ReactNode;
}>;

export type AdminSettingsEntry = Readonly<Pick<AdminSettingsContribution, "id" | "title" | "description" | "group" | "render">>;

export type TaskDetailSlotContext = Readonly<{
  issueId: string;
  projectId: string;
  readOnly: boolean;
  workflow: Readonly<{
    codeReviewEligible: boolean;
    preset: "simple" | "strict";
  }>;
}>;

export type TaskDetailSlotContribution = Readonly<{
  id: string;
  owner: UiContributionOwner;
  order: number;
  slot: "task-detail";
  tab: string;
  tabKey: string;
  eligible: (context: TaskDetailSlotContext) => boolean;
  render: (context: TaskDetailSlotContext) => ReactNode;
}>;

export type ProjectIntegrationSlotContext = Readonly<{
  projectId: string;
  canManage: boolean;
}>;

export type ProjectIntegrationSlotContribution = Readonly<{
  id: string;
  owner: UiContributionOwner;
  order: number;
  slot: "project-integrations";
  render: (context: ProjectIntegrationSlotContext) => ReactNode;
}>;

const WorkbenchPage = lazy(() => import("@/pages/workbench-page").then(module => ({ default: module.WorkbenchPage })));
const ReviewPage = lazy(() => import("@/pages/workbench-page").then(module => ({ default: module.ReviewPage })));
const ProjectsPage = lazy(() => import("@/pages/projects-page").then(module => ({ default: module.ProjectsPage })));
const ProjectPage = lazy(() => import("@/pages/projects-page").then(module => ({ default: module.ProjectPage })));
const ProjectManagePage = lazy(() => import("@/pages/projects-page").then(module => ({ default: module.ProjectManagePage })));
const ProjectMilestonesPage = lazy(() => import("@/pages/projects-page").then(module => ({ default: module.ProjectMilestonesPage })));
const ViewsPage = lazy(() => import("@/pages/views-page").then(module => ({ default: module.ViewsPage })));
const TasksPage = lazy(() => import("@/pages/tasks-page").then(module => ({ default: module.TasksPage })));
const TaskDetailPage = lazy(() => import("@/pages/tasks-page").then(module => ({ default: module.TaskDetailPage })));
const PeoplePage = lazy(() => import("@/pages/people-page").then(module => ({ default: module.PeoplePage })));
const ProposalsPage = lazy(() => import("@/pages/proposals-page").then(module => ({ default: module.ProposalsPage })));
const AdministrationPage = lazy(() => import("@/pages/administration-page").then(module => ({ default: module.AdministrationPage })));
const ReportsPage = lazy(() => import("@/pages/reports-page").then(module => ({ default: module.ReportsPage })));
const SettingsPage = lazy(() => import("@/pages/settings-page").then(module => ({ default: module.SettingsPage })));
const AutomationsPage = lazy(() => import("@/pages/automations-page").then(module => ({ default: module.AutomationsPage })));
const AgentPage = lazy(() => import("@/pages/agent-page").then(module => ({ default: module.AgentPage })));
const AgentHomePage = lazy(() => import("@/pages/agent-home-page").then(module => ({ default: module.AgentHomePage })));
const NotificationsPage = lazy(() => import("@/pages/notifications-page").then(module => ({ default: module.NotificationsPage })));
const ConfirmActivityPage = lazy(() => import("@/pages/connect-pages").then(module => ({ default: module.ConfirmActivityPage })));
const OAuthAuthorizePage = lazy(() => import("@/pages/connect-pages").then(module => ({ default: module.OAuthAuthorizePage })));
const WorkspaceIndex = lazy(() => import("@/components/workspace").then(module => ({ default: module.WorkspaceIndex })));

const SiteSettings = lazy(() => import("@/components/organization-settings").then(module => ({ default: module.SiteSettings })));
const OrganizationPeopleSettings = lazy(() => import("@/components/organization-settings").then(module => ({ default: module.OrganizationPeopleSettings })));
const AuditSettings = lazy(() => import("@/components/audit-settings").then(module => ({ default: module.AuditSettings })));
const CodePlatformSettings = lazy(() => import("@/components/code-platform-settings").then(module => ({ default: module.CodePlatformSettings })));
const OutboundWebhookSettings = lazy(() => import("@/components/outbound-webhook-settings").then(module => ({ default: module.OutboundWebhookSettings })));
const AgentPolicySettings = lazy(() => import("@/components/agent-policy-settings").then(module => ({ default: module.AgentPolicySettings })));
const PositionGradeSettings = lazy(() => import("@/components/position-grade-settings").then(module => ({ default: module.PositionGradeSettings })));
const OrganizationTeamSettings = lazy(() => import("@/components/organization-settings").then(module => ({ default: module.OrganizationTeamSettings })));
const AuthorizationSettings = lazy(() => import("@/components/authorization-settings").then(module => ({ default: module.AuthorizationSettings })));
const AssistantModelSettings = lazy(() => import("@/components/assistant-model-settings").then(module => ({ default: module.AssistantModelSettings })));
const FeishuCapabilitySettings = lazy(() => import("@/components/feishu-capability-settings").then(module => ({ default: module.FeishuCapabilitySettings })));
const AutomationAdminSettings = lazy(() => import("@/components/automation-admin-settings").then(module => ({ default: module.AutomationAdminSettings })));
const ScheduledJobSettings = lazy(() => import("@/components/scheduled-job-settings").then(module => ({ default: module.ScheduledJobSettings })));
const BackgroundOperationsPanel = lazy(() => import("@/components/module-control").then(module => ({ default: module.BackgroundOperationsPanel })));

const CodeReviewSurface = lazy(() => import("@/components/code-review").then(module => ({ default: module.CodeReviewSurface })));
const CodeConnections = lazy(() => import("@/components/code-connections").then(module => ({ default: module.CodeConnections })));
const FeishuProjectIntegrations = lazy(() => import("@/components/project-integrations").then(module => ({ default: module.FeishuProjectIntegrations })));

function RequirementLinkRedirect() {
  const { requirementId } = useParams<{ requirementId: string }>();
  const { hash, search } = useLocation();
  return <Navigate replace to={`${requirementId ? `/tasks/${encodeURIComponent(requirementId)}` : "/tasks"}${search}${hash}`} />;
}

function isModuleAvailable(session: SessionView, moduleId: UiContributionOwner): boolean {
  return session.modules.items.some(item => item.id === moduleId && item.available);
}

const routes = [
  { id: "work.index", owner: "work", order: 10, index: true, workspaceContent: true, render: () => <WorkspaceIndex /> },
  { id: "agent.landing", owner: "agent", order: 15, path: "/home", guard: "agent", render: () => <AgentHomePage /> },
  { id: "work.workbench", owner: "work", order: 20, path: "/workbench", workspaceContent: true, render: () => <WorkbenchPage /> },
  { id: "work.projects", owner: "work", order: 30, path: "/projects", workspaceContent: true, render: () => <ProjectsPage /> },
  { id: "work.project", owner: "work", order: 40, path: "/projects/:projectId", workspaceContent: true, render: () => <ProjectPage /> },
  { id: "work.project-manage", owner: "work", order: 50, path: "/projects/:projectId/manage", workspaceContent: true, render: () => <ProjectManagePage /> },
  { id: "work.project-milestones", owner: "work", order: 55, path: "/projects/:projectId/milestones", workspaceContent: true, render: () => <ProjectMilestonesPage /> },
  { id: "work.requirements", owner: "work", order: 60, path: "/requirements", render: () => <RequirementLinkRedirect /> },
  { id: "work.requirement", owner: "work", order: 70, path: "/requirements/:requirementId", render: () => <RequirementLinkRedirect /> },
  { id: "work.review", owner: "work", order: 80, path: "/review", guard: "manager", workspaceContent: true, render: () => <ReviewPage /> },
  { id: "identity.administration", owner: "identity", order: 90, path: "/admin", guard: "admin", render: () => <AdministrationPage /> },
  { id: "identity.settings", owner: "identity", order: 110, path: "/settings", render: () => <SettingsPage /> },
  { id: "reports.home", owner: "reports", order: 120, path: "/reports", render: () => <ReportsPage /> },
  { id: "work.tasks", owner: "work", order: 130, path: "/tasks", workspaceContent: true, render: () => <TasksPage /> },
  { id: "work.views", owner: "work", order: 135, path: "/views", workspaceContent: true, render: () => <ViewsPage /> },
  { id: "work.task", owner: "work", order: 140, path: "/tasks/:taskId", workspaceContent: true, render: () => <TaskDetailPage /> },
  { id: "work.people", owner: "work", order: 150, path: "/people", workspaceContent: true, render: () => <PeoplePage /> },
  { id: "work.proposals", owner: "work", order: 160, path: "/proposals", guard: "manager", workspaceContent: true, render: () => <ProposalsPage /> },
  { id: "agent.home", owner: "agent", order: 170, path: "/agent", guard: "agent", render: () => <AgentPage /> },
  { id: "agent.automations", owner: "agent", order: 175, path: "/automations", render: () => <AutomationsPage /> },
  { id: "notifications.home", owner: "notifications", order: 180, path: "/notifications", render: () => <NotificationsPage /> },
  { id: "agent.confirm", owner: "agent", order: 185, path: "/confirm/:activityId", render: () => <ConfirmActivityPage /> },
  { id: "identity.oauth-authorize", owner: "identity", order: 190, path: "/oauth/authorize", render: () => <OAuthAuthorizePage /> },
] as const satisfies readonly UiRouteContribution[];

const navigation = [
  { id: "agent.landing-nav", owner: "agent", order: 0, to: "/home", label: "首页", activePaths: ["/home"], available: session => session.agent.enabled },
  { id: "work.workbench-nav", owner: "work", order: 10, to: "/workbench", label: "我的工作", activePaths: ["/workbench"], available: session => isModuleAvailable(session, "work") },
  { id: "work.projects-nav", owner: "work", order: 20, to: "/projects", label: "项目", projectScoped: true, activePaths: ["/projects", "/tasks", "/proposals", "/review"], available: session => isModuleAvailable(session, "work") },
  { id: "work.views-nav", owner: "work", order: 25, to: "/views", label: "视图", activePaths: ["/views"], available: session => isModuleAvailable(session, "work") },
  { id: "reports.home-nav", owner: "reports", order: 30, to: "/reports", label: "工作报告", activePaths: ["/reports"], available: session => isModuleAvailable(session, "reports") },
  { id: "work.people-nav", owner: "work", order: 40, to: "/people", label: "团队", activePaths: ["/people"], available: session => isModuleAvailable(session, "work") },
  // Only for people whose role may create automations; others reach their existing rules from the Agent page.
  { id: "agent.automations-nav", owner: "agent", order: 50, to: "/automations", label: "自动化", activePaths: ["/automations"], available: session => session.agent.enabled && session.capabilities.includes("automation.create") },
] as const satisfies readonly WorkspaceNavigationContribution[];

const adminSettings = [
  { id: "site", owner: "identity", order: 5, title: "系统名称", description: "设置显示在标题、登录页和左上角的名称。", group: "organization", href: "/admin?tab=site", render: () => <SiteSettings /> },
  { id: "people", owner: "identity", order: 10, title: "成员", description: "同步飞书成员，维护资料与账号状态。", group: "organization", href: "/admin?tab=people", render: () => <OrganizationPeopleSettings /> },
  { id: "teams", owner: "identity", order: 20, title: "团队", description: "维护项目归属与报告使用的团队。", group: "organization", href: "/admin?tab=teams", render: () => <OrganizationTeamSettings /> },
  { id: "positions", owner: "identity", order: 25, title: "岗位与职级", description: "维护岗位与职级目录，用于派单匹配与 Agent 推理。", group: "organization", href: "/admin?tab=positions", render: () => <PositionGradeSettings /> },
  { id: "roles", owner: "identity", order: 30, title: "访问授权", description: "查看谁能在什么范围内执行哪些操作。", group: "organization", href: "/admin?tab=roles", render: () => <AuthorizationSettings /> },
  { id: "agent-policies", owner: "agent", order: 40, title: "Agent 策略", description: "全组织开关、全员默认档位、个人例外与用量；各角色的档位在“访问授权”中设置。", group: "organization", href: "/admin?tab=agent-policies", render: () => <AgentPolicySettings /> },
  { id: "feishu", owner: "feishu", order: 50, title: "飞书连接", description: "查看连接状态，按需配置通讯录、消息与文档权限。", group: "applications", href: "/admin?tab=feishu", render: () => <FeishuCapabilitySettings /> },
  { id: "code-platforms", owner: "work", order: 55, title: "代码平台", description: "登记 Git 实例与组织令牌，统一配置 Webhook，查看各项目的仓库连接。", group: "applications", href: "/admin?tab=code-platforms", render: () => <CodePlatformSettings /> },
  { id: "outbound-webhooks", owner: "notifications", order: 65, title: "出站 Webhook", description: "把工作项、报告与代码事件推送给外部系统。", group: "applications", href: "/admin?tab=outbound-webhooks", render: () => <OutboundWebhookSettings /> },
  { id: "models", owner: "models", order: 60, title: "AI 模型", description: "按供应商添加密钥，从模型列表选择或手动输入模型 ID，参数按 models.dev 自动填入。", group: "applications", href: "/admin?tab=models", render: () => <AssistantModelSettings /> },
  { id: "scheduled-jobs", owner: "identity", order: 71, title: "定时任务", description: "查看内置定时任务是否按时运行，调整晨间摘要的发送时间。", group: "operations", href: "/admin?tab=scheduled-jobs", render: () => <ScheduledJobSettings /> },
  { id: "automations", owner: "agent", order: 72, title: "自动化", description: "查看成员自动化与各项目的管理检查，停用、转交或删除。", group: "operations", href: "/admin?tab=automations", render: () => <AutomationAdminSettings /> },
  { id: "audit", owner: "identity", order: 75, title: "审计记录", description: "检索管理操作与业务命令，包括 Agent 执行的操作。", group: "operations", href: "/admin?tab=audit", render: () => <AuditSettings /> },
  { id: "operations", owner: "identity", order: 70, title: "后台任务", description: "查看后台任务和外部请求结果。", group: "operations", href: "/admin?tab=operations", render: () => <BackgroundOperationsPanel /> },
] as const satisfies readonly AdminSettingsContribution[];

const taskDetailSlots = [
  {
    id: "work.code-review",
    owner: "work",
    order: 10,
    slot: "task-detail",
    tab: "代码",
    tabKey: "code",
    eligible: (context: TaskDetailSlotContext) => context.workflow.codeReviewEligible,
    render: (context: TaskDetailSlotContext) => <CodeReviewSurface issueId={context.issueId} projectId={context.projectId} readOnly={context.readOnly} />,
  },
] as const satisfies readonly TaskDetailSlotContribution[];

const projectIntegrationSlots = [
  {
    id: "work.code-connections",
    owner: "work",
    order: 10,
    slot: "project-integrations",
    render: (context: ProjectIntegrationSlotContext) => <CodeConnections canManage={context.canManage} projectId={context.projectId} />,
  },
  {
    id: "feishu.project-integrations",
    owner: "feishu",
    order: 20,
    slot: "project-integrations",
    render: (context: ProjectIntegrationSlotContext) => <FeishuProjectIntegrations canManage={context.canManage} projectId={context.projectId} />,
  },
] as const satisfies readonly ProjectIntegrationSlotContribution[];

type UiContributions = Readonly<{
  routes: readonly UiRouteContribution[];
  navigation: readonly WorkspaceNavigationContribution[];
  adminSettings: readonly AdminSettingsContribution[];
  taskDetailSlots: readonly TaskDetailSlotContribution[];
  projectIntegrationSlots: readonly ProjectIntegrationSlotContribution[];
}>;

function validateContributions(contributions: UiContributions): UiContributions {
  const ids = new Set<string>();
  const paths = new Set<string>();
  const navigationTargets = new Set<string>();
  const slotOrders = new Set<string>();
  const taskDetailTabKeys = new Set(["info", "summary", "discussion"]);
  let indexCount = 0;
  const all = [
    ...contributions.routes,
    ...contributions.navigation,
    ...contributions.adminSettings,
    ...contributions.taskDetailSlots,
    ...contributions.projectIntegrationSlots,
  ];
  for (const contribution of all) {
    if (!contribution.id || !contribution.owner || !Number.isInteger(contribution.order)) {
      throw new Error("UI contribution requires a stable id, owner, and integer order.");
    }
    if (ids.has(contribution.id)) throw new Error(`Duplicate UI contribution id: ${contribution.id}`);
    ids.add(contribution.id);
  }
  for (const route of contributions.routes) {
    if (route.index) indexCount += 1;
    if (Boolean(route.index) === Boolean(route.path)) throw new Error(`Route "${route.id}" must declare exactly one of index or path.`);
    if (route.path) {
      if (paths.has(route.path)) throw new Error(`Duplicate UI route path: ${route.path}`);
      paths.add(route.path);
    }
  }
  if (indexCount !== 1) throw new Error("UI contributions require exactly one workspace index route.");
  for (const entry of contributions.navigation) {
    if (navigationTargets.has(entry.to)) throw new Error(`Duplicate UI navigation target: ${entry.to}`);
    navigationTargets.add(entry.to);
    if (!entry.activePaths.length) throw new Error(`Navigation contribution "${entry.id}" requires active paths.`);
  }
  for (const slot of [...contributions.taskDetailSlots, ...contributions.projectIntegrationSlots]) {
    const key = `${slot.slot}:${slot.order}`;
    if (slotOrders.has(key)) throw new Error(`Conflicting UI slot order: ${key}`);
    slotOrders.add(key);
  }
  for (const slot of contributions.taskDetailSlots) {
    if (taskDetailTabKeys.has(slot.tabKey)) throw new Error(`Conflicting task detail tab key: ${slot.tabKey}`);
    taskDetailTabKeys.add(slot.tabKey);
  }
  return Object.freeze({
    routes: Object.freeze([...contributions.routes].sort((left, right) => left.order - right.order || left.id.localeCompare(right.id)).map(route => Object.freeze({ ...route }))),
    navigation: Object.freeze([...contributions.navigation].sort((left, right) => left.order - right.order || left.id.localeCompare(right.id)).map(entry => Object.freeze({ ...entry, activePaths: Object.freeze([...entry.activePaths]) }))),
    adminSettings: Object.freeze([...contributions.adminSettings].sort((left, right) => left.order - right.order || left.id.localeCompare(right.id)).map(setting => Object.freeze({ ...setting }))),
    taskDetailSlots: Object.freeze([...contributions.taskDetailSlots].sort((left, right) => left.order - right.order || left.id.localeCompare(right.id)).map(slot => Object.freeze({ ...slot }))),
    projectIntegrationSlots: Object.freeze([...contributions.projectIntegrationSlots].sort((left, right) => left.order - right.order || left.id.localeCompare(right.id)).map(slot => Object.freeze({ ...slot }))),
  });
}

const uiContributions = validateContributions({ routes, navigation, adminSettings, taskDetailSlots, projectIntegrationSlots });

const adminSettingsEntries: readonly AdminSettingsEntry[] = Object.freeze(uiContributions.adminSettings.map(({ id, title, description, group, render }) => Object.freeze({ id, title, description, group, render })));

export function getUiRoutes(): readonly UiRouteContribution[] {
  return uiContributions.routes;
}

export function getWorkspaceNavigation(session: SessionView): readonly WorkspaceNavigationContribution[] {
  return uiContributions.navigation.filter(entry => entry.available(session));
}

export function getAdminSettings(session: SessionView): readonly AdminSettingsEntry[] {
  return session.isAdmin ? adminSettingsEntries : [];
}

export function getTaskDetailSlots(context: TaskDetailSlotContext): readonly TaskDetailSlotContribution[] {
  return uiContributions.taskDetailSlots.filter(slot => slot.eligible(context));
}

export function isTaskDetailSlotKey(value: string | null): value is string {
  return value !== null && uiContributions.taskDetailSlots.some(slot => slot.tabKey === value);
}

export function getProjectIntegrationSlots(context: ProjectIntegrationSlotContext): readonly ProjectIntegrationSlotContribution[] {
  return uiContributions.projectIntegrationSlots;
}

export function isWorkspaceContentRouteOwnedBy(owner: UiContributionOwner, pathname: string): boolean {
  return uiContributions.routes.some(route => route.owner === owner && route.workspaceContent === true
    && (route.index ? pathname === "/" : route.path !== undefined && routeMatches(route.path, pathname)));
}

function routeMatches(pattern: string, pathname: string): boolean {
  const routeParts = pattern.split("/").filter(Boolean);
  const pathParts = pathname.split("/").filter(Boolean);
  if (routeParts.length !== pathParts.length) return false;
  return routeParts.every((part, index) => part.startsWith(":") || part === pathParts[index]);
}
