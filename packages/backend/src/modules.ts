import { agentRiskLevelSchema, builtinModuleJobContracts, type ModuleDeploymentManifest, type ModuleJobContract, type ModuleJobKey } from '@yfp/contracts';
import { describeModuleJobContract, type ModuleJobRecord, type Runtime } from '@yfp/database';
import type { ModuleTransaction } from './tenant-transaction.js';
import type { ModuleJobWorkerDefinition } from './module-job-worker.js';
import { AdministrationService } from './administration.js';
import {
  AuthorizationService,
  type AuthorizationRegistry,
  type AuthorizationResourceOwner,
  type AuthorizationResourceRegistration,
  type AuthorizationRoleDeclaration,
} from './authorization.js';
import {
  AgentContributionRegistry,
  createIdentityAgentContribution,
  createIdentityQueries,
  type AgentContribution,
} from './agent-contributions.js';
import { MentionSearchService } from './mention-search.js';
import { AgentService } from './agent.js';
import { AgentManagementService } from './agent-management.js';
import { createWorkManagementCheckingContribution } from './agent-management-work.js';
import { createManagementAgentContribution, createManagementQueries } from './agent-management-contribution.js';
import { AuthService } from './auth.js';
import { AccessTokenService, validOrigin } from './access-tokens.js';
import { McpService } from './mcp.js';
import { OrgSetupService } from './org-setup.js';
import { createOrgSetupCommands } from './org-setup-commands.js';
import { CommandBus } from './commands.js';
import { createWorkCommands } from './work-commands.js';
import { createViewCommands } from './view-commands.js';
import { createWorkQueries } from './work-queries.js';
import { createReportQueries } from './report-queries.js';
import { CommandToolCatalog } from './command-tool-catalog.js';
import { ViewService } from './views.js';
import { CollaborationService } from './collaboration.js';
import { DirectoryService } from './directory.js';
import { DomainError } from './errors.js';
import { FeishuCapabilityService } from './feishu-capabilities.js';
import { FeishuBotService } from './feishu-bot.js';
import { DailyDigestService } from './daily-digest.js';
import { IntegrationService } from './integrations.js';
import { ModelRegistryService } from './model-registry.js';
import { NotificationService } from './notifications.js';
import { ReportNotificationService } from './report-notifications.js';
import { createReportsAgentContribution } from './agent-reports.js';
import { OrganizationDirectoryService } from './org-directory.js';
import { AccessService } from './access.js';
import { DomainEventDispatcher } from './domain-events.js';
import { CodeWebhookService } from './code-webhooks.js';
import { CodeRepositorySync } from './code-repositories.js';
import { CodePlatformInstanceService } from './code-platform-instances.js';
import { createReportCommands } from './report-commands.js';
import { OutboundWebhookService } from './outbound-webhooks.js';
import { AutomationService } from './automations.js';
import { ScheduledJobsService } from './scheduled-jobs.js';
import { AuditSearchService } from './audit-search.js';
import { RetentionService } from './retention.js';
import { IssueImportService } from './data-export.js';
import { AgentCustomCommandService } from './agent-custom-commands.js';
import { AgentPolicyService } from './agent-policy.js';
import { ReportService } from './reports.js';
import { createWorkAgentContribution } from './agent-work.js';
import { WorkService } from './work.js';
import { TenantModuleService } from './tenant-modules.js';
import { ExternalOperationControlService } from './external-operation-control.js';
import { ResourceOwnerRegistry } from './resource-owners.js';
import { createIdentityResourceContribution } from './identity-resources.js';
import { createReportsResourceContribution } from './report-resources.js';
import { WorkResourceOwnerAdapter, createWorkResourceContribution } from './work-resources.js';
import { createCollaborationResourceContribution } from './collaboration-resources.js';
import { createWorkNotificationSourceOwner, createCollaborationNotificationSourceOwner } from './notification-source-owners.js';
import { createReportNotificationSourceOwner } from './report-notifications.js';
import { createAutomationNotificationSourceOwner } from './automation-notifications.js';
import { createAutomationCommands } from './agent-automations.js';
import { AgentFileService, createAgentFileContribution } from './agent-files.js';
import { createFeishuAgentContribution, createFeishuCommands } from './feishu-agent.js';
import { FeishuDocumentArchiver, type FeishuDocumentArchive } from './feishu-document-archive.js';
import { FeishuDocumentMetadataResolver } from './feishu-document-metadata.js';


/** Adds tools to a contribution, for an owner whose tools come from more than one service. */
export type BackendServices = {
  /** Command-generated tools for external channels (F1.5's MCP server). */
  commandTools: CommandToolCatalog;
  /** Access tokens and OAuth for external Agents (F1.5). */
  accessTokens: AccessTokenService;
  /** The MCP server's tools (F1.5). */
  mcp: McpService;
  auth: AuthService;
  authorization: AuthorizationService;
  tenantModules: TenantModuleService;
  externalOperations: ExternalOperationControlService;
  modelRegistry: ModelRegistryService;
  notifications: NotificationService;
  work: WorkService;
  administration: AdministrationService;
  orgSetup: OrgSetupService;
  access: AccessService;
  agentPolicy: AgentPolicyService;
  domainEvents: DomainEventDispatcher;
  codeWebhooks: CodeWebhookService;
  codePlatformInstances: CodePlatformInstanceService;
  outboundWebhooks: OutboundWebhookService;
  automations: AutomationService;
  scheduledJobs: ScheduledJobsService;
  auditSearch: AuditSearchService;
  agentCustomCommands: AgentCustomCommandService;
  issueImport: IssueImportService;
  collaboration: CollaborationService;
  directory: DirectoryService;
  integrations: IntegrationService;
  feishuCapabilities: FeishuCapabilityService;
  reports: ReportService;
  reportNotifications: ReportNotificationService;
  agent: AgentService;
  management: AgentManagementService;
  commands: CommandBus;
  feishuBot: FeishuBotService;
  dailyDigest: DailyDigestService;
  agentFiles: AgentFileService;
  views: ViewService;
};
export type BackendServiceKey = keyof BackendServices;
export type BackendHttpContribution =
  | 'auth' | 'authorization' | 'tenantModules' | 'resources' | 'models' | 'work' | 'administration' | 'collaboration'
  | 'integrations' | 'notifications' | 'reports' | 'reportNotifications' | 'agent' | 'management' | 'commands' | 'mcp' | 'connections';
export type BackendServiceResolver = <K extends BackendServiceKey>(key: K) => BackendServices[K];
type BackendWorker = ModuleJobWorkerDefinition & { schedule?: { cron: string; tz: string } };
type ModuleMetadata = Pick<ModuleDeploymentManifest['modules'][number], 'id' | 'version' | 'contractVersion' | 'protected'>;
export type BackendAssembly = {
  runtime: Runtime;
  modules: readonly ModuleMetadata[];
  http: readonly BackendHttpContribution[];
  serviceKeys: readonly BackendServiceKey[];
  get: BackendServiceResolver;
  workers: readonly BackendWorker[];
  agentRegistry: AgentContributionRegistry;
  resources: ResourceOwnerRegistry;
  moduleManifest: ModuleDeploymentManifest;
};
export type BackendOptions = {
  /** Test seam: adjust the reviewed Agent contributions before the registry is sealed. */
  extendAgent?: (contributions: readonly AgentContribution[], get: BackendServiceResolver) => readonly AgentContribution[];
  /** Test seam: replace the Feishu document archive that writes with the person's user token. */
  feishuDocumentArchive?: FeishuDocumentArchive;
};

const httpContributions = [
  'auth', 'authorization', 'tenantModules', 'resources', 'models', 'work', 'administration', 'collaboration', 'integrations',
  'notifications', 'reports', 'reportNotifications', 'agent', 'management', 'commands', 'mcp', 'connections',
] as const satisfies readonly BackendHttpContribution[];

const roles: readonly AuthorizationRoleDeclaration[] = [
  {
    key: 'identity.organization-admin', owner: 'identity', name: '组织管理员', resourceType: 'identity.organization', actions: ['manage'],
    description: '管理组织人员、角色和设置；不自动获得业务正文读取权限。',
  },
  {
    key: 'work.project-manager', owner: 'work', name: '项目负责人', resourceType: 'work.project',
    actions: ['query', 'single', 'write', 'reference', 'history'], description: '在明确获授的项目范围内管理成员和项目工作。',
  },
  {
    key: 'work.project-member', owner: 'work', name: '项目成员', resourceType: 'work.project',
    actions: ['single', 'reference', 'history'], description: '在明确获授的项目范围内参与工作；不获得项目管理范围。',
  },
  {
    key: 'reports.team-manager', owner: 'reports', name: '报告管理员', resourceType: 'reports.team-policy',
    actions: ['query', 'single', 'reference', 'history'], description: '按当前生效的报告策略读取指定团队报告；不自动获得其他业务正文权限。',
  },
];
const businessActions = ['query', 'single', 'write', 'reference', 'history'];

function createAuthorizationRegistry(get: BackendServiceResolver): AuthorizationRegistry {
  const resource = (
    resourceType: string, actions: string[], scopeVersions: number[] | 'owner', createOwner?: (get: BackendServiceResolver) => AuthorizationResourceOwner,
  ): AuthorizationResourceRegistration => {
    let owner: AuthorizationResourceOwner | undefined;
    return { resourceType, contractVersion: 1, actions, scopeVersions, owner: () => owner ??= createOwner?.(get) };
  };
  const resources = new Map([
    resource('identity.organization', ['manage'], [0]),
    resource('work.project', businessActions, [0], createWorkAuthorizationOwner),
    resource('work.issue', businessActions, 'owner', createWorkIssueAuthorizationOwner),
    resource('reports.team-policy', businessActions, 'owner', createReportsAuthorizationOwner),
    resource('reports.report', businessActions, 'owner', createReportsReportAuthorizationOwner),
  ].map(registration => [registration.resourceType, registration]));
  const roleByKey = new Map(roles.map(role => [role.key, role]));
  return { roles: [...roles], role: key => roleByKey.get(key), resource: resourceType => resources.get(resourceType) };
}

function jobWorker(
  name: ModuleJobKey,
  execute: (data: unknown, signal: AbortSignal) => Promise<void>,
  extensions: { settle?: (tx: ModuleTransaction, job: ModuleJobRecord, reason: string) => Promise<void>; enqueueScheduled?: (now: Date) => Promise<void | string | number> } = {},
): Omit<BackendWorker, 'contractHash' | 'queueName'> & { contract: ModuleJobContract } {
  const contract = builtinModuleJobContracts[name];
  return {
    owner: contract.owner, name, contract, contractVersion: contract.contractVersion, localConcurrency: contract.localConcurrency,
    ...(contract.schedule ? { schedule: contract.schedule } : {}), execute, ...extensions,
  };
}

function createWorkAuthorizationOwner(get: BackendServiceResolver): AuthorizationResourceOwner {
  return {
    async query(actor, scope) {
      const managed = await get('work').listManagedProjects(actor);
      if (!managed.some(project => project.id === scope.resourceId)) {
        throw new DomainError(403, 'WORK_PROJECT_QUERY_DENIED', '只有项目负责人可以查询项目管理范围');
      }
    },
    async single(actor, scope) {
      await get('work').requireProject(actor, scope.resourceId);
    },
    async write(actor, scope) {
      await get('work').requireWritableProject(actor, scope.resourceId, true);
    },
    async reference(actor, scope) {
      await get('work').requireProject(actor, scope.resourceId);
    },
    async history(actor, scope) {
      await get('work').requireProject(actor, scope.resourceId);
    },
    async describeScope(tenantId, scope) {
      const name = await get('work').projectScopeName(tenantId, scope.resourceId);
      return name ? { name, status: 'current' } : null;
    },
    async managedScopes(actor) {
      return (await get('work').listManagedProjects(actor)).map(project => ({
        resourceId: project.id,
        scopeVersion: 0,
      }));
    },
  };
}

function createReportsAuthorizationOwner(get: BackendServiceResolver): AuthorizationResourceOwner {
  return {
    async query(actor, scope) {
      await get('reports').authorizePolicyAction(actor, scope.resourceId, scope.scopeVersion, 'query');
    },
    async single(actor, scope) {
      await get('reports').authorizePolicyAction(actor, scope.resourceId, scope.scopeVersion, 'single');
    },
    async write(actor, scope) {
      await get('reports').authorizePolicyAction(actor, scope.resourceId, scope.scopeVersion, 'write');
    },
    async reference(actor, scope) {
      await get('reports').authorizePolicyAction(actor, scope.resourceId, scope.scopeVersion, 'reference');
    },
    async history(actor, scope) {
      await get('reports').authorizePolicyAction(actor, scope.resourceId, scope.scopeVersion, 'history');
    },
    async describeScope(tenantId, scope) {
      const policy = await get('reports').authorizationPolicyReference(tenantId, scope.resourceId, scope.scopeVersion);
      return policy ? { name: policy.label, status: policy.status } : null;
    },
  };
}

function createWorkIssueAuthorizationOwner(get: BackendServiceResolver): AuthorizationResourceOwner {
  const authorize = async (
    actor: Parameters<AuthorizationResourceOwner['query']>[0],
    scope: Parameters<AuthorizationResourceOwner['query']>[1],
    action: 'query' | 'single' | 'write' | 'reference' | 'history',
  ) => {
    if (!await get('work').authorizeIssueAction(actor, scope.resourceId, scope.scopeVersion, action)) {
      throw new DomainError(403, 'WORK_ISSUE_ACCESS_DENIED', '工作项不存在、版本已过期或当前无权访问');
    }
  };
  return {
    query: (actor, scope) => authorize(actor, scope, 'query'),
    single: (actor, scope) => authorize(actor, scope, 'single'),
    write: (actor, scope) => authorize(actor, scope, 'write'),
    reference: (actor, scope) => authorize(actor, scope, 'reference'),
    history: (actor, scope) => authorize(actor, scope, 'history'),
  };
}

function createReportsReportAuthorizationOwner(get: BackendServiceResolver): AuthorizationResourceOwner {
  const authorize = async (
    actor: Parameters<AuthorizationResourceOwner['query']>[0],
    scope: Parameters<AuthorizationResourceOwner['query']>[1],
    action: 'query' | 'single' | 'write' | 'reference' | 'history',
  ) => {
    await get('reports').authorizeReportResource(actor, scope.resourceId, scope.scopeId, scope.scopeVersion, action);
  };
  return {
    query: (actor, scope) => authorize(actor, scope, 'query'),
    single: (actor, scope) => authorize(actor, scope, 'single'),
    write: (actor, scope) => authorize(actor, scope, 'write'),
    reference: (actor, scope) => authorize(actor, scope, 'reference'),
    history: (actor, scope) => authorize(actor, scope, 'history'),
  };
}

/** Wires every builtin service; all capabilities are always deployed (ADR 0001). */
export function createBackend(runtime: Runtime, options: BackendOptions = {}): BackendAssembly {
  const services: Partial<BackendServices> = {};
  const get: BackendServiceResolver = key => {
    const value = services[key];
    if (value === undefined) throw new DomainError(500, 'BACKEND_SERVICE_MISSING', `Service "${key}" is not present.`);
    return value as BackendServices[typeof key];
  };
  const agentRegistry = new AgentContributionRegistry(runtime);
  const resources = new ResourceOwnerRegistry();

  const externalOperations = new ExternalOperationControlService(runtime);
  const notifications = new NotificationService(runtime);
  const modelRegistry = new ModelRegistryService(runtime);
  const work = new WorkService(runtime, notifications);
  const collaboration = new CollaborationService(runtime, resources);
  collaboration.setNotificationEventWriter(notifications);
  notifications.setAttachmentForwarder(collaboration);
  const feishuCapabilities = new FeishuCapabilityService(runtime);
  const reports = new ReportService(runtime, work);
  const reportNotifications = new ReportNotificationService(runtime, reports, feishuCapabilities);
  const agent = new AgentService(runtime, agentRegistry, modelRegistry);
  const access = new AccessService(runtime, () => reports);
  work.setCapabilityReader(access);
  const domainEvents = new DomainEventDispatcher(runtime);
  const codeWebhooks = new CodeWebhookService(runtime, work);
  const codeRepositorySync = new CodeRepositorySync(runtime);
  domainEvents.register(codeWebhooks.subscriber());
  const outboundWebhooks = new OutboundWebhookService(runtime);
  domainEvents.register(outboundWebhooks.subscriber());
  const agentPolicy = new AgentPolicyService(runtime, access);
  const automations = new AutomationService(runtime, { work, agent, access, agentPolicy, notifications, outboundWebhooks });
  domainEvents.register(automations.subscriber());
  agent.onRunSettled(automations.onRunSettled);
  agentRegistry.setToolGate(async actor => {
    const policy = await agentPolicy.effective(actor);
    const maxRisk = agentRiskLevelSchema.options.indexOf(policy.maxRisk);
    return (owner, definition) => policy.enabled
      && (policy.toolDomains.length === 0 || policy.toolDomains.some(domain => domain === owner))
      && agentRiskLevelSchema.options.indexOf(definition.risk ?? 'read') <= maxRisk;
  });
  const organizationDirectory = new OrganizationDirectoryService(runtime, work, access);
  agent.setMentionSearch(new MentionSearchService(work, organizationDirectory));
  agent.setPolicy(agentPolicy);
  const agentCustomCommands = new AgentCustomCommandService(runtime);
  agent.setCustomCommands(agentCustomCommands);
  const management = new AgentManagementService(runtime);
  management.setWorkCheckingContribution(createWorkManagementCheckingContribution(runtime, work, { reports, collaboration }));
  management.setAnalysisDispatcher({
    enqueueManagementAnalysis: request => agent.enqueueTask(request.actor, {
      owner: 'management',
      type: 'analysis',
      contractVersion: 1,
      data: {
        actor: request.actor,
        policyId: request.policyId,
        projectId: request.projectId,
        facts: request.facts,
        factsFingerprint: request.factsFingerprint,
        budgetUsd: request.budgetUsd,
      },
    }),
  });
  work.setManagementScanScheduler(management);
  work.setOverviewDecisionReader(management);
  reports.setManagementScanScheduler(management);
  management.setNotificationPreviewer(notifications);
  const commands = new CommandBus(runtime);
  const integrations = new IntegrationService(runtime, work);
  const feishuBot = new FeishuBotService(runtime, agent, notifications);
  integrations.setBotReceiver(feishuBot);
  agent.onRunSettled(feishuBot.onRunSettled);
  const dailyDigest = new DailyDigestService(runtime, work, commands, notifications, agentPolicy);
  commands.register(createWorkCommands(runtime, work, collaboration));
  commands.register(createWorkQueries(work));
  const views = new ViewService(runtime, work);
  commands.register(createViewCommands(views, work));
  automations.attach({ commands, views });
  commands.register(createReportCommands(reports, reportNotifications));
  commands.register(createReportQueries(reports));
  commands.register(createFeishuCommands(options.feishuDocumentArchive ?? new FeishuDocumentArchiver(new FeishuDocumentMetadataResolver(runtime))));
  commands.register(createAutomationCommands(automations));
  commands.register(createManagementQueries(management));
  commands.register(createIdentityQueries(runtime, organizationDirectory));
  const administration = new AdministrationService(runtime, work, organizationDirectory);
  const orgSetup = new OrgSetupService(runtime, administration, work);
  commands.register(createOrgSetupCommands(orgSetup));
  const auth = new AuthService(runtime);
  auth.setAccess(access, agentPolicy);
  const appOrigin = () => validOrigin(process.env.APP_ORIGIN);
  const commandTools = new CommandToolCatalog(commands, agentRegistry, agentPolicy, access);
  Object.assign(services, {
    accessTokens: new AccessTokenService(runtime, appOrigin),
    mcp: new McpService(runtime, commandTools, agentPolicy, work, appOrigin),
    auth,
    authorization: new AuthorizationService(runtime, createAuthorizationRegistry(get), get),
    tenantModules: new TenantModuleService(runtime, runtime.moduleManifest, externalOperations),
    externalOperations, modelRegistry, notifications, work,
    administration, orgSetup,
    access,
    agentPolicy,
    domainEvents,
    codeWebhooks,
    codePlatformInstances: new CodePlatformInstanceService(runtime),
    outboundWebhooks,
    automations,
    scheduledJobs: new ScheduledJobsService(runtime),
    auditSearch: new AuditSearchService(runtime, access),
    agentCustomCommands,
    issueImport: new IssueImportService(runtime, work),
    collaboration, feishuCapabilities,
    directory: new DirectoryService(runtime, work),
    integrations,
    reports, reportNotifications, agent, management, commands, feishuBot, dailyDigest,
    agentFiles: new AgentFileService(runtime),
    views,
    commandTools,
  } satisfies BackendServices);

  externalOperations.setOutcomeProjector('notification_delivery', notifications.settleExternalOperation);
  externalOperations.setOutcomeProjector('feishu_self_message', feishuCapabilities.settleExternalOperation);
  externalOperations.setOutcomeProjector('feishu_bot_reply', feishuBot.settleExternalOperation);
  externalOperations.setOutcomeProjector('feishu_daily_digest', dailyDigest.settleExternalOperation);

  resources.register(createIdentityResourceContribution(runtime));
  resources.register(createWorkResourceContribution(new WorkResourceOwnerAdapter(runtime, work, management)));
  resources.register(createCollaborationResourceContribution(collaboration));
  resources.register(createReportsResourceContribution(reports));
  resources.seal();
  notifications.registerSourceOwner(createWorkNotificationSourceOwner(work));
  notifications.registerSourceOwner(createCollaborationNotificationSourceOwner(collaboration));
  notifications.registerSourceOwner(createReportNotificationSourceOwner(reportNotifications));
  notifications.registerSourceOwner(createAutomationNotificationSourceOwner(runtime));
  notifications.sealSourceOwners();

  const agentContributions = [
    createIdentityAgentContribution(runtime),
    createWorkAgentContribution(runtime, work, commands, collaboration),
    createReportsAgentContribution(reports, commands),
    createManagementAgentContribution(management),
    createFeishuAgentContribution(),
    // The Agent module's own hand-written tools (generated files); its automation tools come from the commands.
    createAgentFileContribution(get('agentFiles')),
  ];
  // Every command that declares a tool becomes one, in the contribution its tool name's prefix names (F1.4).
  agentRegistry.useCommandTools(commands);
  for (const contribution of options.extendAgent?.(agentContributions, get) ?? agentContributions) agentRegistry.register(contribution);
  agentRegistry.seal();

  const workers = [
    jobWorker('notification', async () => { await notifications.processNotification(); }, {
      settle: (tx, job, reason) => notifications.settleJob(tx, job, reason),
    }),
    jobWorker('automations', async () => {}, {
      enqueueScheduled: async () => `运行 ${await automations.runDue()} 条到期规则`,
    }),
    jobWorker('automation-due', async () => {}, {
      enqueueScheduled: async now => `触发 ${await automations.runDueTriggers(now)} 次工作项时间规则`,
    }),
    jobWorker('code-poll', async () => {}, {
      enqueueScheduled: async () => `刷新 ${await codeWebhooks.poll()} 个 PR，同步 ${await codeRepositorySync.sync()} 个仓库`,
    }),
    jobWorker('retention', async () => {}, {
      enqueueScheduled: async () => {
        const purged = await new RetentionService(runtime, domainEvents).purge();
        return `清理 ${Object.values(purged).reduce((sum, count) => sum + count, 0)} 条过期记录`;
      },
    }),
    jobWorker('domain-events', async () => {}, {
      enqueueScheduled: async () => `投递 ${await domainEvents.dispatch()} 个事件`,
    }),
    jobWorker('collaboration-attachment-cleanup', async () => { await collaboration.expireUnpublishedAttachments(); }, {
      enqueueScheduled: now => collaboration.enqueueAttachmentCleanupScheduled(now),
    }),
    jobWorker('directory-sync', async () => { await get('directory').processDirectorySync(); }, {
      settle: (tx, job, reason) => get('directory').settleDirectoryJob(tx, job, reason),
    }),
    jobWorker('chat-sync', async () => { await get('directory').processChatSync(); }, {
      settle: (tx, job, reason) => get('directory').settleChatJob(tx, job, reason),
    }),
    jobWorker('feishu-callback', async () => { await get('integrations').processFeishuCallback(); }, {
      settle: (tx, job, reason) => get('integrations').settleCallbackJob(tx, job, reason),
    }),
    jobWorker('feishu-bot-reply', async () => { await feishuBot.processReply(); }, {
      settle: (tx, job, reason) => feishuBot.settleReplyJob(tx, job, reason),
    }),
    jobWorker('daily-digest', async () => { await dailyDigest.processDigest(); }, {
      enqueueScheduled: now => dailyDigest.enqueueScheduled(now),
    }),
    jobWorker('report-submitted', async () => { await reportNotifications.processSubmitted(); }),
    jobWorker('report-reminder', async () => { await reportNotifications.tickTeam(); }, {
      enqueueScheduled: now => reportNotifications.enqueueScheduled(now),
    }),
    jobWorker('agent-run', async (data, signal) => {
      if (!data || typeof data !== 'object' || !('runId' in data) || typeof data.runId !== 'string') {
        throw new Error('Agent run payload was not validated');
      }
      await agent.processRun(data.runId, signal);
    }, { settle: (tx, job, reason) => agent.settleJob(tx, job, reason) }),
    jobWorker('agent-management', data => management.processScan(data), {
      enqueueScheduled: now => management.enqueueScheduled(now),
      settle: (tx, job, reason) => management.settleScanJob(tx, job, reason),
    }),
  ].map(worker => {
    const descriptor = describeModuleJobContract(worker.contract, runtime.moduleManifest.hash);
    return { ...worker, contractHash: descriptor.contractHash, queueName: descriptor.queueName };
  });

  return {
    runtime,
    modules: runtime.moduleManifest.modules.map(({ id, version, contractVersion, protected: protectedModule }) => ({ id, version, contractVersion, protected: protectedModule })),
    http: httpContributions,
    serviceKeys: Object.keys(services) as BackendServiceKey[],
    get,
    workers,
    agentRegistry,
    resources,
    moduleManifest: runtime.moduleManifest,
  };
}
