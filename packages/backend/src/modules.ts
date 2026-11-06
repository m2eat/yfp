import { builtinModuleCatalog, builtinModuleJobContracts, modulePresetIds, resolveModulePreset, retentionRoleDeclarations, retentionRoleResourceTypes, type ModuleDeploymentManifest, type ModuleDeploymentPreset, type ModuleJobContract, type ModuleJobKey } from '@yfp/contracts';
import { createModuleManifest, describeModuleJobContract, moduleJobFingerprint, type ModuleJobRecord, type Runtime } from '@yfp/database';
import { z } from 'zod';
import type { ModuleTransaction } from './module-admission.js';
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
  type AgentContribution,
} from './agent-contributions.js';
import { AgentService } from './agent.js';
import { AgentManagementService } from './agent-management.js';
import { createWorkManagementCheckingContribution } from './agent-management-work.js';
import { createManagementAgentContribution } from './agent-management-contribution.js';
import { AuthService } from './auth.js';
import { CollaborationService } from './collaboration.js';
import { DirectoryService } from './directory.js';
import { DomainError } from './errors.js';
import { FeishuCapabilityService } from './feishu-capabilities.js';
import { IntegrationService } from './integrations.js';
import { ModelRegistryService } from './model-registry.js';
import { NotificationService } from './notifications.js';
import { ReportNotificationService } from './report-notifications.js';
import { createReportsAgentContribution } from './agent-reports.js';
import { ReportService } from './reports.js';
import { createWorkAgentContribution } from './agent-work.js';
import { WorkService } from './work.js';
import { TenantModuleService } from './tenant-modules.js';
import { ExternalOperationControlService } from './external-operation-control.js';
import { ModuleRetentionService } from './module-retention.js';
import { DeploymentGovernanceService } from './deployment-governance.js';
import { ResourceOwnerRegistry, type ResourceContribution } from './resource-owners.js';
import { createIdentityResourceContribution } from './identity-resources.js';
import { createReportsResourceContribution } from './report-resources.js';
import { WorkResourceOwnerAdapter, createWorkResourceContribution } from './work-resources.js';
import { createCollaborationResourceContribution } from './collaboration-resources.js';
import { createWorkNotificationSourceOwner, createCollaborationNotificationSourceOwner, type NotificationSourceOwner } from './notification-source-owners.js';
import { createReportNotificationSourceOwner } from './report-notifications.js';

export const BACKEND_MODULE_CONTRACT_VERSION = 1;
export type BackendCompositionErrorCode =
  | 'duplicate_module' | 'duplicate_service' | 'duplicate_http' | 'duplicate_worker'
  | 'duplicate_role' | 'duplicate_resource' | 'duplicate_action'
  | 'missing_dependency' | 'dependency_cycle' | 'unsupported_contract' | 'invalid_identity'
  | 'invalid_definition' | 'runtime_manifest_mismatch' | 'module_initialization_failed';

export class BackendCompositionError extends Error {
  readonly owner?: string;
  readonly contribution?: string;

  constructor(
    readonly code: BackendCompositionErrorCode,
    message: string,
    details: { owner?: string; contribution?: string } = {},
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'BackendCompositionError';
    this.owner = details.owner;
    this.contribution = details.contribution;
  }
}

export type BackendServices = {
  auth: AuthService;
  authorization: AuthorizationService;
  tenantModules: TenantModuleService;
  externalOperations: ExternalOperationControlService;
  moduleRetention: ModuleRetentionService;
  deploymentGovernance: DeploymentGovernanceService;
  modelRegistry: ModelRegistryService;
  notifications: NotificationService;
  work: WorkService;
  administration: AdministrationService;
  collaboration: CollaborationService;
  directory: DirectoryService;
  integrations: IntegrationService;
  feishuCapabilities: FeishuCapabilityService;
  reports: ReportService;
  reportNotifications: ReportNotificationService;
  agent: AgentService;
  management: AgentManagementService;
};
export type BackendServiceKey = keyof BackendServices;
export type BackendHttpContribution =
  | 'auth' | 'authorization' | 'tenantModules' | 'resources' | 'models' | 'work' | 'administration' | 'collaboration'
  | 'integrations' | 'notifications' | 'reports' | 'reportNotifications' | 'agent' | 'management';
export type BackendServiceResolver = <K extends BackendServiceKey>(key: K) => BackendServices[K];
export type BackendWorkerDefinition = {
  name: ModuleJobKey;
  contractVersion: number;
  localConcurrency: number;
  schedule?: { cron: string; tz: string };
  contract: ModuleJobContract;
  settle?: (get: BackendServiceResolver, tx: ModuleTransaction, job: ModuleJobRecord, reason: string) => Promise<void>;
  enqueueScheduled?: (get: BackendServiceResolver, now: Date) => Promise<void>;
  execute: (get: BackendServiceResolver, data: unknown, signal: AbortSignal) => Promise<void>;
};
export type BackendAuthorizationRoleDefinition = Omit<AuthorizationRoleDeclaration, 'owner'>;
export type BackendAuthorizationResourceDefinition = {
  resourceType: string;
  contractVersion: number;
  actions: readonly string[];
  scopeVersions: readonly number[] | 'owner';
  createOwner?: (get: BackendServiceResolver) => AuthorizationResourceOwner;
};
export type BackendAuthorizationContribution = {
  contractVersion: number;
  roles: readonly BackendAuthorizationRoleDefinition[];
  resources: readonly BackendAuthorizationResourceDefinition[];
};
export type BackendFactoryContext = {
  authorization: AuthorizationRegistry;
  resolve: BackendServiceResolver;
  agentRegistry: AgentContributionRegistry;
  resources: ResourceOwnerRegistry;
  moduleManifest: ModuleDeploymentManifest;
};
export type BackendAgentContribution = {
  contractVersion: 1;
  create: (runtime: Runtime, get: BackendServiceResolver) => AgentContribution;
};
export type BackendResourceContribution = {
  contractVersion: 1;
  create: (runtime: Runtime, get: BackendServiceResolver, context: BackendFactoryContext) => ResourceContribution;
};
export type BackendNotificationContribution = {
  contractVersion: 1;
  create: (get: BackendServiceResolver) => NotificationSourceOwner;
};
export type BackendModuleDefinition = {
  id: string;
  name?: string;
  version: string;
  contractVersion: number;
  protected: boolean;
  dependencies: readonly string[];
  optionalDependencies?: readonly string[];
  services: readonly BackendServiceKey[];
  http: readonly BackendHttpContribution[];
  workers: readonly BackendWorkerDefinition[];
  authorization?: BackendAuthorizationContribution;
  agent?: BackendAgentContribution;
  resources?: BackendResourceContribution;
  notifications?: BackendNotificationContribution;
  create: (runtime: Runtime, get: BackendServiceResolver, context: BackendFactoryContext) => Partial<BackendServices>;
};
type BackendModuleMetadata = Pick<BackendModuleDefinition, 'id' | 'version' | 'contractVersion' | 'protected'>;
type BackendWorker = ModuleJobWorkerDefinition & { schedule?: { cron: string; tz: string } };
export type BackendAssembly = {
  runtime: Runtime;
  modules: readonly BackendModuleMetadata[];
  http: readonly BackendHttpContribution[];
  serviceKeys: readonly BackendServiceKey[];
  get: BackendServiceResolver;
  workers: readonly BackendWorker[];
  agentRegistry: AgentContributionRegistry;
  resources: ResourceOwnerRegistry;
  moduleManifest: ModuleDeploymentManifest;
};

const serviceKeys = [
  'auth', 'authorization', 'tenantModules', 'externalOperations', 'modelRegistry', 'notifications', 'work', 'administration', 'collaboration',
  'moduleRetention', 'deploymentGovernance',
  'directory', 'integrations', 'feishuCapabilities', 'reports', 'reportNotifications', 'agent', 'management',
] as const satisfies readonly BackendServiceKey[];
const httpContributions = [
  'auth', 'authorization', 'tenantModules', 'resources', 'models', 'work', 'administration', 'collaboration', 'integrations',
  'notifications', 'reports', 'reportNotifications', 'agent', 'management',
] as const satisfies readonly BackendHttpContribution[];
const authorizationActions = ['query', 'single', 'write', 'reference', 'history', 'manage'] as const;
const knownServices = new Set<string>(serviceKeys);
const knownHttp = new Set<string>(httpContributions);
const knownAuthorizationActions = new Set<string>(authorizationActions);
const identityManagementResources = new Set<string>(['identity.organization', ...Object.values(retentionRoleResourceTypes)]);

function jobWorker(
  name: ModuleJobKey,
  execute: BackendWorkerDefinition['execute'],
  extensions: Pick<BackendWorkerDefinition, 'settle' | 'enqueueScheduled'> = {},
): BackendWorkerDefinition {
  const contract = builtinModuleJobContracts[name];
  return {
    name, contract, contractVersion: contract.contractVersion, localConcurrency: contract.localConcurrency,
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
      throw new DomainError(403, 'WORK_ISSUE_ACCESS_DENIED', '任务不存在、版本已过期或当前无权访问');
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

// These are reviewed deployment units, not an untrusted plugin SDK or tenant execution gates.
export const backendModuleDefinitions: readonly BackendModuleDefinition[] = Object.freeze([
  {
    ...builtinModuleCatalog.identity,
    services: ['auth', 'authorization', 'tenantModules', 'externalOperations', 'moduleRetention', 'deploymentGovernance'], http: ['auth', 'authorization', 'tenantModules', 'resources'], workers: [],
    authorization: {
      contractVersion: BACKEND_MODULE_CONTRACT_VERSION,
      roles: [{
        key: 'identity.organization-admin',
        name: '组织管理员',
        resourceType: 'identity.organization',
        actions: ['manage'],
        description: '管理组织人员、角色和设置；不自动获得业务正文读取权限。',
      }, ...retentionRoleDeclarations],
      resources: [{
        resourceType: 'identity.organization',
        contractVersion: BACKEND_MODULE_CONTRACT_VERSION,
        actions: ['manage'],
        scopeVersions: [0],
      }, ...Object.values(retentionRoleResourceTypes).map(resourceType => ({
        resourceType, contractVersion: BACKEND_MODULE_CONTRACT_VERSION, actions: ['manage'], scopeVersions: [0],
      }))],
    },
    create: (runtime: Runtime, _get: BackendServiceResolver, context: BackendFactoryContext) => {
      const externalOperations = new ExternalOperationControlService(runtime);
      return {
        auth: new AuthService(runtime),
        authorization: new AuthorizationService(runtime, context.authorization, context.resolve),
        tenantModules: new TenantModuleService(runtime, context.moduleManifest, externalOperations),
        moduleRetention: new ModuleRetentionService(runtime),
        deploymentGovernance: new DeploymentGovernanceService(runtime),
        externalOperations,
      };
    },
    agent: {
      contractVersion: 1,
      create: runtime => createIdentityAgentContribution(runtime),
    },
    resources: { contractVersion: 1, create: runtime => createIdentityResourceContribution(runtime) },
  },
  {
    ...builtinModuleCatalog.models,
    services: ['modelRegistry'], http: ['models'], workers: [],
    create: (runtime: Runtime) => ({ modelRegistry: new ModelRegistryService(runtime) }),
  },
  {
    ...builtinModuleCatalog.notifications,
    services: ['notifications'], http: ['notifications'],
    create: (runtime: Runtime) => ({ notifications: new NotificationService(runtime) }),
    workers: [jobWorker('notification', async get => { await get('notifications').processNotification(); }, {
      settle: (get, tx, job, reason) => get('notifications').settleJob(tx, job, reason),
    })],
  },
  {
    ...builtinModuleCatalog.work,
    services: ['work', 'administration'], http: ['work', 'administration'], workers: [],
    authorization: {
      contractVersion: BACKEND_MODULE_CONTRACT_VERSION,
      roles: [
        {
          key: 'work.project-manager',
          name: '项目负责人',
          resourceType: 'work.project',
          actions: ['query', 'single', 'write', 'reference', 'history'],
          description: '在明确获授的项目范围内管理成员和项目工作。',
        },
        {
          key: 'work.project-member',
          name: '项目成员',
          resourceType: 'work.project',
          actions: ['single', 'reference', 'history'],
          description: '在明确获授的项目范围内参与工作；不获得项目管理范围。',
        },
      ],
      resources: [
        {
          resourceType: 'work.project',
          contractVersion: BACKEND_MODULE_CONTRACT_VERSION,
          actions: ['query', 'single', 'write', 'reference', 'history'],
          scopeVersions: [0],
          createOwner: createWorkAuthorizationOwner,
        },
        {
          resourceType: 'work.issue',
          contractVersion: BACKEND_MODULE_CONTRACT_VERSION,
          actions: ['query', 'single', 'write', 'reference', 'history'],
          scopeVersions: 'owner',
          createOwner: createWorkIssueAuthorizationOwner,
        },
      ],
    },
    create: (runtime: Runtime, get: BackendServiceResolver) => {
      const notifications = get('notifications');
      const work = new WorkService(runtime, notifications);
      return { work, administration: new AdministrationService(runtime, work) };
    },
    agent: {
      contractVersion: 1,
      create: (runtime, get) => createWorkAgentContribution(runtime, get('work')),
    },
    resources: {
      contractVersion: 1,
      create: (runtime, get, context) => createWorkResourceContribution(new WorkResourceOwnerAdapter(
        runtime, get('work'), context.moduleManifest.modules.some(module => module.id === 'management') ? context.resolve('management') : undefined,
      )),
    },
    notifications: { contractVersion: 1, create: get => createWorkNotificationSourceOwner(get('work')) },
  },
  {
    ...builtinModuleCatalog.collaboration,
    services: ['collaboration'], http: ['collaboration'],
    create: (runtime: Runtime, get: BackendServiceResolver, context: BackendFactoryContext) => {
      const collaboration = new CollaborationService(runtime, context.resources);
      collaboration.setNotificationEventWriter(get('notifications'));
      get('notifications').setAttachmentForwarder(collaboration);
      return { collaboration };
    },
    workers: [jobWorker('collaboration-attachment-cleanup', async get => { await get('collaboration').expireUnpublishedAttachments(); }, {
      enqueueScheduled: (get, now) => get('collaboration').enqueueAttachmentCleanupScheduled(now),
    })],
    resources: { contractVersion: 1, create: (_runtime, get) => createCollaborationResourceContribution(get('collaboration')) },
    notifications: { contractVersion: 1, create: get => createCollaborationNotificationSourceOwner(get('collaboration')) },
  },
  {
    ...builtinModuleCatalog.feishu,
    optionalDependencies: ['work'],
    services: ['feishuCapabilities', 'directory', 'integrations'], http: ['integrations'],
    create: (runtime: Runtime, get: BackendServiceResolver, context: BackendFactoryContext) => {
      const work = context.moduleManifest.modules.some(module => module.id === 'work') ? get('work') : undefined;
      return {
        feishuCapabilities: new FeishuCapabilityService(runtime),
        directory: new DirectoryService(runtime, work),
        integrations: new IntegrationService(runtime, work),
      };
    },
    workers: [
      jobWorker('directory-sync', async get => { await get('directory').processDirectorySync(); }, {
        settle: (get, tx, job, reason) => get('directory').settleDirectoryJob(tx, job, reason),
      }),
      jobWorker('chat-sync', async get => { await get('directory').processChatSync(); }, {
        settle: (get, tx, job, reason) => get('directory').settleChatJob(tx, job, reason),
      }),
      jobWorker('feishu-callback', async get => { await get('integrations').processFeishuCallback(); }, {
        settle: (get, tx, job, reason) => get('integrations').settleCallbackJob(tx, job, reason),
      }),
    ],
  },
  {
    ...builtinModuleCatalog.reports,
    optionalDependencies: ['work', 'feishu'],
    services: ['reports', 'reportNotifications'], http: ['reports', 'reportNotifications'],
    authorization: {
      contractVersion: BACKEND_MODULE_CONTRACT_VERSION,
      roles: [{
        key: 'reports.team-manager',
        name: '报告管理员',
        resourceType: 'reports.team-policy',
        actions: ['query', 'single', 'reference', 'history'],
        description: '按当前生效的报告策略读取指定团队报告；不自动获得其他业务正文权限。',
      }],
      resources: [
        {
          resourceType: 'reports.team-policy',
          contractVersion: BACKEND_MODULE_CONTRACT_VERSION,
          actions: ['query', 'single', 'write', 'reference', 'history'],
          scopeVersions: 'owner',
          createOwner: createReportsAuthorizationOwner,
        },
        {
          resourceType: 'reports.report',
          contractVersion: BACKEND_MODULE_CONTRACT_VERSION,
          actions: ['query', 'single', 'write', 'reference', 'history'],
          scopeVersions: 'owner',
          createOwner: createReportsReportAuthorizationOwner,
        },
      ],
    },
    create: (runtime: Runtime, get: BackendServiceResolver, context: BackendFactoryContext) => {
      const deployed = new Set(context.moduleManifest.modules.map(module => module.id));
      const reports = new ReportService(runtime, deployed.has('work') ? get('work') : undefined);
      const reportNotifications = new ReportNotificationService(runtime, reports, deployed.has('feishu') ? get('feishuCapabilities') : undefined);
      return { reports, reportNotifications };
    },
    agent: {
      contractVersion: 1,
      create: (_runtime, get) => createReportsAgentContribution(get('reports')),
    },
    resources: { contractVersion: 1, create: (_runtime, get) => createReportsResourceContribution(get('reports')) },
    notifications: { contractVersion: 1, create: get => createReportNotificationSourceOwner(get('reportNotifications')) },
    workers: [
      jobWorker('report-submitted', async get => { await get('reportNotifications').processSubmitted(); }),
      jobWorker('report-reminder', async get => { await get('reportNotifications').tickTeam(); }, {
        enqueueScheduled: (get, now) => get('reportNotifications').enqueueScheduled(now),
      }),
    ],
  },
  {
    ...builtinModuleCatalog.agent,
    services: ['agent'], http: ['agent'],
    create: (runtime: Runtime, get: BackendServiceResolver, context: BackendFactoryContext) => ({
      agent: new AgentService(runtime, context.agentRegistry, get('modelRegistry')),
    }),
    workers: [jobWorker('agent-run', async (get, data, signal) => {
      if (!data || typeof data !== 'object' || !('runId' in data) || typeof data.runId !== 'string') {
        throw new Error('Agent run payload was not validated');
      }
      await get('agent').processRun(data.runId, signal);
    }, {
      settle: (get, tx, job, reason) => get('agent').settleJob(tx, job, reason),
    })],
  },
  {
    ...builtinModuleCatalog.management,
    optionalDependencies: ['work', 'reports', 'collaboration'],
    services: ['management'], http: ['management'],
    create: (runtime: Runtime, get: BackendServiceResolver, context: BackendFactoryContext) => {
      const deployed = new Set(context.moduleManifest.modules.map(module => module.id));
      const work = deployed.has('work') ? get('work') : undefined;
      const reports = deployed.has('reports') ? get('reports') : undefined;
      const agent = get('agent');
      const management = new AgentManagementService(runtime);
      if (work) {
        management.setWorkCheckingContribution(createWorkManagementCheckingContribution(runtime, work, {
          reports, collaboration: deployed.has('collaboration') ? get('collaboration') : undefined,
        }));
      }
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
      work?.setManagementScanScheduler(management);
      if (work) reports?.setManagementScanScheduler(management);
      management.setNotificationPreviewer(get('notifications'));
      return { management };
    },
    agent: {
      contractVersion: 1,
      create: (_runtime, get) => createManagementAgentContribution(get('management')),
    },
    workers: [jobWorker('agent-management', (get, data) => get('management').processScan(data), {
      enqueueScheduled: (get, now) => get('management').enqueueScheduled(now),
      settle: (get, tx, job, reason) => get('management').settleScanJob(tx, job, reason),
    })],
  },
]);

export function deployedBackendModuleDefinitions(): readonly BackendModuleDefinition[] {
  const preset = resolveModulePreset(process.env.YFP_MODULE_PRESET);
  if (preset === 'standard') return backendModuleDefinitions;
  const ids = new Set<string>(modulePresetIds(preset));
  return backendModuleDefinitions.filter(definition => ids.has(definition.id));
}

function deploymentPreset(definitions: readonly BackendModuleDefinition[]): ModuleDeploymentPreset {
  const ids = new Set(definitions.map(definition => definition.id));
  for (const preset of ['standard', 'core', 'reports', 'without-work', 'without-business'] as const) {
    const expected = modulePresetIds(preset);
    if (expected.length === ids.size && expected.every(id => ids.has(id))) return preset;
  }
  return 'custom';
}

export function validateBackendModules(definitions: readonly BackendModuleDefinition[]): void {
  orderModules(definitions);
}

export function createBackendManifest(definitions: readonly BackendModuleDefinition[] = deployedBackendModuleDefinitions()): ModuleDeploymentManifest {
  return normalizeBackendModules(definitions).moduleManifest;
}

function normalizeBackendModules(definitions: readonly BackendModuleDefinition[]): {
  ordered: readonly BackendModuleDefinition[];
  moduleManifest: ModuleDeploymentManifest;
} {
  const ordered = orderModules(definitions);
  try {
    return {
      ordered,
      moduleManifest: createModuleManifest(ordered.map(definition => ({
        id: definition.id, name: definition.name ?? definition.id, version: definition.version,
        contractVersion: definition.contractVersion, protected: definition.protected,
        dependencies: definition.dependencies,
      })), deploymentPreset(ordered)),
    };
  } catch (cause) {
    throw new BackendCompositionError('invalid_definition', 'Invalid tenant Module deployment manifest.', { contribution: 'tenantModules' }, { cause });
  }
}

export function createBackend(runtime: Runtime, definitions: readonly BackendModuleDefinition[] = deployedBackendModuleDefinitions()): BackendAssembly {
  const { ordered, moduleManifest: assemblyManifest } = normalizeBackendModules(definitions);
  if (runtime.moduleManifest.hash !== assemblyManifest.hash) {
    throw new BackendCompositionError(
      'runtime_manifest_mismatch',
      'The registered runtime manifest does not match the backend module assembly.',
      { contribution: 'tenantModules' },
    );
  }
  const modules = new Map(ordered.map(definition => [definition.id, definition]));
  const services = new Map<BackendServiceKey, BackendServices[BackendServiceKey]>();
  const resolvers = new Map<string, BackendServiceResolver>();
  const moduleManifest = runtime.moduleManifest;
  const agentRegistry = new AgentContributionRegistry(runtime);
  const resources = new ResourceOwnerRegistry();
  const resolve: BackendServiceResolver = <K extends BackendServiceKey>(key: K): BackendServices[K] => {
    const value = services.get(key);
    if (value === undefined) throw invalid('invalid_definition', `Service "${key}" is not present.`, undefined, key);
    return value as BackendServices[K];
  };
  const authorization = createAuthorizationRegistry(ordered, owner => {
    const get = resolvers.get(owner);
    if (!get) throw invalid('invalid_definition', `Module "${owner}" has no initialized resolver.`, owner);
    return get;
  });
  const context: BackendFactoryContext = { authorization, resolve, agentRegistry, resources, moduleManifest };

  for (const definition of ordered) {
    const allowed = new Set<BackendServiceKey>(definition.services);
    for (const dependency of [...definition.dependencies, ...definition.optionalDependencies ?? []]) {
      for (const key of modules.get(dependency)?.services ?? []) allowed.add(key);
    }
    const get: BackendServiceResolver = <K extends BackendServiceKey>(key: K): BackendServices[K] => {
      if (!allowed.has(key)) throw invalid('invalid_definition', `Module "${definition.id}" did not declare the owner of "${key}".`, definition.id, key);
      return resolve(key);
    };
    resolvers.set(definition.id, get);
    try {
      const created = definition.create(runtime, get, context);
      if (!created || typeof created !== 'object' || Array.isArray(created) || ('then' in created && typeof created.then === 'function')) {
        throw new Error('Factory must return services synchronously.');
      }
      for (const key of Reflect.ownKeys(created)) {
        if (typeof key !== 'string' || !definition.services.includes(key as BackendServiceKey)) throw new Error(`Undeclared service export "${String(key)}".`);
      }
      for (const key of definition.services) {
        if (!Object.hasOwn(created, key) || created[key] == null) throw new Error(`Missing service export "${key}".`);
        services.set(key, created[key] as BackendServices[BackendServiceKey]);
      }
    } catch (cause) {
      throw new BackendCompositionError('module_initialization_failed', `Module "${definition.id}" failed to initialize.`, { owner: definition.id }, { cause });
    }
  }
  if (services.has('externalOperations')) {
    const control = resolve('externalOperations');
    if (services.has('notifications')) {
      const notifications = resolve('notifications');
      control.setOutcomeProjector('notification_delivery', notifications.settleExternalOperation);
    }
    if (services.has('feishuCapabilities')) {
      const feishu = resolve('feishuCapabilities');
      control.setOutcomeProjector('feishu_self_message', feishu.settleExternalOperation);
    }
  }
  for (const definition of ordered) {
    const get = resolvers.get(definition.id)!;
    try {
      if (definition.resources) {
        const contribution = definition.resources.create(runtime, get, context);
        if (contribution.owner !== definition.id) throw new Error('Resource contribution owner must match its Module.');
        resources.register(contribution);
      }
      if (definition.notifications) {
        const contribution = definition.notifications.create(get);
        if (contribution.owner !== definition.id) throw new Error('Notification source owner must match its Module.');
        resolve('notifications').registerSourceOwner(contribution);
      }
    } catch (cause) {
      throw new BackendCompositionError('module_initialization_failed', `Module "${definition.id}" failed to create its resource contributions.`, { owner: definition.id }, { cause });
    }
  }
  resources.seal();
  if (services.has('notifications')) resolve('notifications').sealSourceOwners();
  for (const definition of ordered) {
    if (!definition.agent) continue;
    try {
      agentRegistry.register(definition.agent.create(runtime, resolvers.get(definition.id)!));
    } catch (cause) {
      throw new BackendCompositionError('module_initialization_failed', `Module "${definition.id}" failed to create its agent contribution.`, { owner: definition.id }, { cause });
    }
  }
  try {
    agentRegistry.seal();
  } catch (cause) {
    throw new BackendCompositionError('module_initialization_failed', 'Agent contribution registry failed to seal.', { contribution: 'agent' }, { cause });
  }

  return {
    runtime,
    modules: ordered.map(({ id, version, contractVersion, protected: protectedModule }) => ({ id, version, contractVersion, protected: protectedModule })),
    serviceKeys: ordered.flatMap(definition => definition.services),
    http: ordered.flatMap(definition => definition.http),
    get: resolve,
    agentRegistry,
    resources,
    moduleManifest,
    workers: ordered.flatMap(definition => definition.workers.map(worker => {
      const get = resolvers.get(definition.id)!;
      const descriptor = describeModuleJobContract(worker.contract, moduleManifest.hash);
      return {
        owner: definition.id, name: worker.name, contract: worker.contract, contractVersion: worker.contractVersion,
        contractHash: descriptor.contractHash, queueName: descriptor.queueName, localConcurrency: worker.localConcurrency,
        ...(worker.schedule ? { schedule: worker.schedule } : {}),
        execute: (data: unknown, signal: AbortSignal) => worker.execute(get, data, signal),
        ...(worker.settle ? { settle: (tx: ModuleTransaction, job: ModuleJobRecord, reason: string) => worker.settle!(get, tx, job, reason) } : {}),
        ...(worker.enqueueScheduled ? { enqueueScheduled: (now: Date) => worker.enqueueScheduled!(get, now) } : {}),
      };
    })),
  };
}

function createAuthorizationRegistry(
  definitions: readonly BackendModuleDefinition[],
  resolverFor: (owner: string) => BackendServiceResolver,
): AuthorizationRegistry {
  const roleByKey = new Map<string, AuthorizationRoleDeclaration>();
  const roles: AuthorizationRoleDeclaration[] = [];
  const resources = new Map<string, AuthorizationResourceRegistration>();
  for (const definition of definitions) {
    const contribution = definition.authorization;
    if (!contribution) continue;
    for (const definitionRole of contribution.roles) {
      const role: AuthorizationRoleDeclaration = {
        ...definitionRole,
        owner: definition.id,
        actions: [...definitionRole.actions],
      };
      roleByKey.set(role.key, role);
      roles.push(role);
    }
    for (const definitionResource of contribution.resources) {
      let initialized = false;
      let owner: AuthorizationResourceOwner | undefined;
      resources.set(definitionResource.resourceType, {
        resourceType: definitionResource.resourceType,
        contractVersion: definitionResource.contractVersion,
        actions: [...definitionResource.actions],
        scopeVersions: definitionResource.scopeVersions === 'owner'
          ? 'owner'
          : [...definitionResource.scopeVersions],
        owner: () => {
          if (!initialized) {
            owner = definitionResource.createOwner?.(resolverFor(definition.id));
            initialized = true;
          }
          return owner;
        },
      });
    }
  }
  return {
    roles,
    role: key => roleByKey.get(key),
    resource: resourceType => resources.get(resourceType),
  };
}

function orderModules(definitions: readonly BackendModuleDefinition[]): readonly BackendModuleDefinition[] {
  if (!Array.isArray(definitions)) throw invalid('invalid_definition', 'Definitions must be an array.');
  const modules = new Map<string, BackendModuleDefinition>();
  const contributions = new Map<string, string>();
  const authorizationRoles = new Map<string, { owner: string; role: BackendAuthorizationRoleDefinition }>();
  const authorizationResources = new Map<string, { owner: string; resource: BackendAuthorizationResourceDefinition }>();
  const claim = (kind: 'service' | 'http' | 'worker', key: string, owner: string) => {
    const previous = contributions.get(`${kind}:${key}`);
    if (previous !== undefined) throw invalid(`duplicate_${kind}`, `Contribution "${kind}:${key}" has owners "${previous}" and "${owner}".`, owner, key);
    contributions.set(`${kind}:${key}`, owner);
  };

  for (const definition of definitions) {
    if (!definition || !nonEmpty(definition.id) || !nonEmpty(definition.version) || typeof definition.protected !== 'boolean'
      || !Array.isArray(definition.dependencies) || !Array.isArray(definition.services) || !Array.isArray(definition.http)
      || !Array.isArray(definition.workers) || typeof definition.create !== 'function') {
      throw invalid('invalid_definition', 'A module definition is incomplete.');
    }
    if (modules.has(definition.id)) throw invalid('duplicate_module', `Duplicate module "${definition.id}".`, definition.id);
    if (definition.contractVersion !== BACKEND_MODULE_CONTRACT_VERSION) throw invalid('unsupported_contract', `Unsupported contract for "${definition.id}".`, definition.id);
    modules.set(definition.id, definition);
    if (definition.dependencies.some((dependency: unknown) => !nonEmpty(dependency)) || new Set(definition.dependencies).size !== definition.dependencies.length) {
      throw invalid('invalid_definition', `Invalid dependencies for "${definition.id}".`, definition.id);
    }
    const optional = definition.optionalDependencies ?? [];
    if (!Array.isArray(optional) || optional.some((dependency: unknown) => !nonEmpty(dependency) || dependency === definition.id)
      || new Set([...definition.dependencies, ...optional]).size !== definition.dependencies.length + optional.length) {
      throw invalid('invalid_definition', `Invalid optional dependencies for "${definition.id}".`, definition.id);
    }
    const authorization = definition.authorization;
    if (authorization !== undefined) {
      if (!authorization || authorization.contractVersion !== BACKEND_MODULE_CONTRACT_VERSION
        || !Array.isArray(authorization.roles) || !Array.isArray(authorization.resources)) {
        throw invalid('unsupported_contract', `Unsupported authorization contract for "${definition.id}".`, definition.id, 'authorization');
      }
      for (const role of authorization.roles) {
        if (role && Array.isArray(role.actions) && new Set(role.actions).size !== role.actions.length) {
          throw invalid('duplicate_action', `Role "${role.key}" declares an action more than once.`, definition.id, role.key);
        }
        if (!role || !nonEmpty(role.key) || !nonEmpty(role.name) || !nonEmpty(role.resourceType)
          || !nonEmpty(role.description) || !validActions(role.actions)) {
          throw invalid('invalid_definition', `Invalid role declaration for "${definition.id}".`, definition.id, 'authorization');
        }
        if (authorizationRoles.has(role.key)) {
          throw invalid('duplicate_role', `Role "${role.key}" has multiple owners.`, definition.id, role.key);
        }
        authorizationRoles.set(role.key, { owner: definition.id, role });
      }
      for (const resource of authorization.resources) {
        if (resource && Array.isArray(resource.actions) && new Set(resource.actions).size !== resource.actions.length) {
          throw invalid('duplicate_action', `Resource "${resource.resourceType}" declares an action more than once.`, definition.id, resource.resourceType);
        }
        if (resource?.contractVersion !== BACKEND_MODULE_CONTRACT_VERSION) {
          throw invalid('unsupported_contract', `Unsupported authorization resource contract for "${definition.id}".`, definition.id, resource?.resourceType);
        }
        if (!resource || !nonEmpty(resource.resourceType) || !validActions(resource.actions)
          || !validScopeVersions(resource.scopeVersions) || (resource.createOwner !== undefined && typeof resource.createOwner !== 'function')) {
          throw invalid('invalid_definition', `Invalid resource declaration for "${definition.id}".`, definition.id, 'authorization');
        }
        if (resource.actions.includes('manage') && (definition.id !== 'identity' || !identityManagementResources.has(resource.resourceType) || resource.actions.length !== 1)) {
          throw invalid('invalid_definition', `Resource "${resource.resourceType}" declares an unsupported management action.`, definition.id, resource.resourceType);
        }
        if (resource.actions.some((action: unknown) => action !== 'manage') && typeof resource.createOwner !== 'function') {
          throw invalid('invalid_definition', `Resource "${resource.resourceType}" is missing its authorization owner.`, definition.id, resource.resourceType);
        }
        if (authorizationResources.has(resource.resourceType)) {
          throw invalid('duplicate_resource', `Resource "${resource.resourceType}" has multiple owners.`, definition.id, resource.resourceType);
        }
        authorizationResources.set(resource.resourceType, { owner: definition.id, resource });
      }
    }
    const agent = definition.agent;
    if (agent !== undefined && (!agent || agent.contractVersion !== BACKEND_MODULE_CONTRACT_VERSION || typeof agent.create !== 'function')) {
      throw invalid(agent?.contractVersion !== BACKEND_MODULE_CONTRACT_VERSION ? 'unsupported_contract' : 'invalid_definition', `Invalid agent contribution declaration for "${definition.id}".`, definition.id, 'agent');
    }
    for (const key of ['resources', 'notifications'] as const) {
      const contribution = definition[key];
      if (contribution !== undefined && (!contribution || contribution.contractVersion !== BACKEND_MODULE_CONTRACT_VERSION || typeof contribution.create !== 'function')) {
        throw invalid(contribution?.contractVersion !== BACKEND_MODULE_CONTRACT_VERSION ? 'unsupported_contract' : 'invalid_definition', `Invalid ${key} contribution declaration for "${definition.id}".`, definition.id, key);
      }
    }
    for (const key of definition.services) {
      if (!knownServices.has(key)) throw invalid('invalid_definition', `Unknown service "${key}".`, definition.id, key);
      claim('service', key, definition.id);
    }
    for (const key of definition.http) {
      if (!knownHttp.has(key)) throw invalid('invalid_definition', `Unknown HTTP contribution "${key}".`, definition.id, key);
      claim('http', key, definition.id);
    }
    for (const worker of definition.workers) {
      if (!worker || !nonEmpty(worker.name) || !Number.isInteger(worker.localConcurrency) || worker.localConcurrency < 1 || typeof worker.execute !== 'function'
        || (worker.schedule !== undefined && (!worker.schedule || !nonEmpty(worker.schedule.cron) || !nonEmpty(worker.schedule.tz)))) {
        throw invalid('invalid_definition', `Invalid worker contribution for "${definition.id}".`, definition.id);
      }
      claim('worker', worker.name, definition.id);
      if (!worker.contract || worker.contractVersion !== worker.contract.contractVersion || !Number.isInteger(worker.contractVersion) || worker.contractVersion < 1) {
        throw invalid('unsupported_contract', `Unsupported worker contract "${worker.name}".`, definition.id, worker.name);
      }
      if (worker.contract.key !== worker.name || worker.contract.owner !== definition.id || worker.contract.moduleVersion !== definition.version
        || worker.contract.localConcurrency !== worker.localConcurrency
        || moduleJobFingerprint(worker.contract.jsonSchema) !== moduleJobFingerprint(z.toJSONSchema(worker.contract.input))
        || Boolean(worker.schedule) !== Boolean(worker.enqueueScheduled)
        || moduleJobFingerprint(worker.schedule ?? null) !== moduleJobFingerprint(worker.contract.schedule ?? null)
        || (worker.settle !== undefined && typeof worker.settle !== 'function')
        || (worker.enqueueScheduled !== undefined && typeof worker.enqueueScheduled !== 'function')) {
        throw invalid('invalid_definition', `Worker contract does not match "${worker.name}".`, definition.id, worker.name);
      }
    }
  }
  for (const { owner, role } of authorizationRoles.values()) {
    const resource = authorizationResources.get(role.resourceType);
    if (!resource) {
      throw invalid('invalid_definition', `Role "${role.key}" references unknown resource "${role.resourceType}".`, owner, role.key);
    }
    if (role.actions.some(action => !resource.resource.actions.includes(action))) {
      throw invalid('invalid_definition', `Role "${role.key}" declares an unsupported action.`, owner, role.key);
    }
  }

  const identity = modules.get('identity');
  if (!identity?.protected || !identity.services.includes('auth') || !identity.http.includes('auth')
    || !identity.services.includes('tenantModules') || !identity.http.includes('tenantModules')) {
    throw invalid('invalid_identity', 'The protected identity root must provide authentication and tenant control recovery.', 'identity');
  }
  for (const id of ['models', 'agent']) {
    if (modules.has(id) && !modules.get(id)!.protected) {
      throw invalid('invalid_definition', `Foundation module "${id}" must remain protected.`, id, 'protected');
    }
  }
  for (const definition of modules.values()) {
    for (const dependency of definition.dependencies) {
      if (!modules.has(dependency)) throw invalid('missing_dependency', `Module "${definition.id}" requires "${dependency}".`, definition.id, dependency);
    }
  }
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const path: string[] = [];
  const ordered: BackendModuleDefinition[] = [];
  const visit = (id: string) => {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw invalid('dependency_cycle', `Dependency cycle: ${[...path.slice(path.indexOf(id)), id].join(' -> ')}.`, id);
    visiting.add(id);
    path.push(id);
    const definition = modules.get(id)!;
    for (const dependency of definition.dependencies) visit(dependency);
    for (const dependency of definition.optionalDependencies ?? []) if (modules.has(dependency)) visit(dependency);
    path.pop();
    visiting.delete(id);
    visited.add(id);
    ordered.push(definition);
  };
  for (const id of modules.keys()) visit(id);
  return ordered;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function validActions(actions: unknown): actions is readonly string[] {
  return Array.isArray(actions) && actions.length > 0
    && actions.every(action => nonEmpty(action) && knownAuthorizationActions.has(action))
    && new Set(actions).size === actions.length;
}

function validScopeVersions(value: unknown): value is readonly number[] | 'owner' {
  return value === 'owner' || (Array.isArray(value) && value.length > 0
    && value.every(version => Number.isInteger(version) && version >= 0)
    && new Set(value).size === value.length);
}
function invalid(code: BackendCompositionErrorCode, message: string, owner?: string, contribution?: string): BackendCompositionError {
  return new BackendCompositionError(code, message, { owner, contribution });
}
