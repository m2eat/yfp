import { Module, Controller, Get, Inject, type Type } from '@nestjs/common';
import { RuntimeToken, type Runtime } from '@yfp/database';
import { WorkService } from '@yfp/backend/work';
import { ViewService } from '@yfp/backend/views';
import { CommandToolCatalog } from '@yfp/backend/command-tool-catalog';
import { AccessTokenService } from '@yfp/backend/access-tokens';
import { McpService } from '@yfp/backend/mcp';
import { OrgSetupService } from '@yfp/backend/org-setup';
import { AuthService } from '@yfp/backend/auth';
import { ExternalOperationControlService } from '@yfp/backend/external-operation-control';
import { AuthorizationService } from '@yfp/backend/authorization';
import { TenantModuleService } from '@yfp/backend/tenant-modules';
import { AgentService } from '@yfp/backend/agent';
import { AgentFileService } from '@yfp/backend/agent-files';
import { AgentManagementService } from '@yfp/backend/agent-management';
import { ModelRegistryService } from '@yfp/backend/model-registry';
import { AdministrationService } from '@yfp/backend/administration';
import { AccessService } from '@yfp/backend/access';
import { AgentPolicyService } from '@yfp/backend/agent-policy';
import { DomainEventDispatcher } from '@yfp/backend/domain-events';
import { CodeWebhookService } from '@yfp/backend/code-webhooks';
import { CodePlatformInstanceService } from '@yfp/backend/code-platform-instances';
import { OutboundWebhookService } from '@yfp/backend/outbound-webhooks';
import { AutomationService } from '@yfp/backend/automations';
import { ScheduledJobsService } from '@yfp/backend/scheduled-jobs';
import { AuditSearchService } from '@yfp/backend/audit-search';
import { AgentCustomCommandService } from '@yfp/backend/agent-custom-commands';
import { IssueImportService } from '@yfp/backend/data-export';
import { CollaborationService } from '@yfp/backend/collaboration';
import { DirectoryService } from '@yfp/backend/directory';
import { IntegrationService } from '@yfp/backend/integrations';
import { NotificationService } from '@yfp/backend/notifications';
import { FeishuCapabilityService } from '@yfp/backend/feishu-capabilities';
import { ReportNotificationService } from '@yfp/backend/report-notifications';
import { ReportService } from '@yfp/backend/reports';
import { CommandBus } from '@yfp/backend/commands';
import { FeishuBotService } from '@yfp/backend/feishu-bot';
import { DailyDigestService } from '@yfp/backend/daily-digest';
import {
  createBackend,
  type BackendOptions,
  type BackendHttpContribution,
  type BackendServiceKey,
  type BackendServices,
} from '@yfp/backend/modules';
import { WorkController } from './work.controller.js';
import { AuthController } from './auth.controller.js';
import { AgentController } from './agent.controller.js';
import { AssistantModelsController } from './assistant-models.controller.js';
import { AdministrationController } from './administration.controller.js';
import { CollaborationController } from './collaboration.controller.js';
import { IntegrationsController } from './integrations.controller.js';
import { ReportsController } from './reports.controller.js';
import { ReportNotificationsController } from './report-notifications.controller.js';
import { AgentManagementController } from './agent-management.controller.js';
import { AuthorizationController } from './authorization.controller.js';
import { TenantModulesController } from './tenant-modules.controller.js';
import { ResourceOwnerRegistry } from '@yfp/backend/resource-owners';
import { ResourcesController } from './resources.controller.js';
import { NotificationsController } from './notifications.controller.js';
import { CommandsController } from './commands.controller.js';
import { McpController } from './mcp.controller.js';
import { ConnectionsController } from './connections.controller.js';

const controllers: Record<BackendHttpContribution, Type> = {
  auth: AuthController,
  authorization: AuthorizationController,
  tenantModules: TenantModulesController,
  resources: ResourcesController,
  notifications: NotificationsController,
  models: AssistantModelsController,
  work: WorkController,
  administration: AdministrationController,
  collaboration: CollaborationController,
  integrations: IntegrationsController,
  reports: ReportsController,
  reportNotifications: ReportNotificationsController,
  agent: AgentController,
  management: AgentManagementController,
  commands: CommandsController,
  mcp: McpController,
  connections: ConnectionsController,
};

const serviceTokens: { [K in BackendServiceKey]: Type<BackendServices[K]> } = {
  auth: AuthService,
  authorization: AuthorizationService,
  tenantModules: TenantModuleService,
  externalOperations: ExternalOperationControlService,
  modelRegistry: ModelRegistryService,
  notifications: NotificationService,
  work: WorkService,
  administration: AdministrationService,
  orgSetup: OrgSetupService,
  access: AccessService,
  agentPolicy: AgentPolicyService,
  domainEvents: DomainEventDispatcher,
  codeWebhooks: CodeWebhookService,
  codePlatformInstances: CodePlatformInstanceService,
  outboundWebhooks: OutboundWebhookService,
  automations: AutomationService,
  scheduledJobs: ScheduledJobsService,
  auditSearch: AuditSearchService,
  agentCustomCommands: AgentCustomCommandService,
  issueImport: IssueImportService,
  collaboration: CollaborationService,
  directory: DirectoryService,
  integrations: IntegrationService,
  feishuCapabilities: FeishuCapabilityService,
  reports: ReportService,
  reportNotifications: ReportNotificationService,
  agent: AgentService,
  management: AgentManagementService,
  commands: CommandBus,
  feishuBot: FeishuBotService,
  dailyDigest: DailyDigestService,
  agentFiles: AgentFileService,
  views: ViewService,
  commandTools: CommandToolCatalog,
  accessTokens: AccessTokenService,
  mcp: McpService,
};

@Controller()
class HealthController {
  constructor(@Inject(RuntimeToken) private readonly runtime: Runtime) {}
  @Get('health')
  async health() {
    await this.runtime.pool.query('select 1');
    return { status: 'ok' };
  }
}

@Module({})
export class AppModule {
  static register(runtime: Runtime, options: BackendOptions = {}) {
    const backend = createBackend(runtime, options);
    return {
      module: AppModule,
      controllers: [HealthController, ...backend.http.map(name => controllers[name])],
      providers: [
        { provide: RuntimeToken, useValue: backend.runtime },
        { provide: ResourceOwnerRegistry, useValue: backend.resources },
        ...backend.serviceKeys.map(key => ({ provide: serviceTokens[key], useValue: backend.get(key) })),
      ],
    };
  }
}
