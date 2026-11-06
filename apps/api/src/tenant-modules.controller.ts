import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { AuthService } from '@yfp/backend/auth';
import { ExternalOperationControlService } from '@yfp/backend/external-operation-control';
import { TenantModuleService } from '@yfp/backend/tenant-modules';
import { ModuleRetentionService } from '@yfp/backend/module-retention';
import { DeploymentGovernanceService } from '@yfp/backend/deployment-governance';

@Controller()
export class TenantModulesController {
  constructor(
    private readonly auth: AuthService,
    private readonly tenantModules: TenantModuleService,
    private readonly externalOperations: ExternalOperationControlService,
    private readonly retention: ModuleRetentionService,
    private readonly deployment: DeploymentGovernanceService,
  ) {}

  @Get('modules')
  overview(@Req() request: Request) {
    return this.tenantModules.overview(this.auth.requireActor(request));
  }

  @Get('modules/jobs')
  jobs(@Req() request: Request) {
    return this.tenantModules.inspectModuleJobs(this.auth.requireActor(request));
  }

  @Get('modules/external-operations')
  externalOperationOverview(@Req() request: Request) {
    return this.externalOperations.overview(this.auth.requireActor(request));
  }

  @Post('modules/external-operations/:operationId/reconcile')
  @HttpCode(200)
  reconcileExternalOperation(@Req() request: Request, @Param('operationId') operationId: string) {
    return this.externalOperations.reconcile(this.auth.requireActor(request), operationId);
  }

  @Post('modules/operations')
  @HttpCode(200)
  command(@Req() request: Request, @Body() body: unknown) {
    return this.tenantModules.command(this.auth.requireActor(request), body);
  }

  @Get('modules/retention')
  retentionOverview(@Req() request: Request) {
    return this.retention.overview(this.auth.requireActor(request));
  }

  @Post('modules/retention/policy')
  @HttpCode(200)
  retentionPolicy(@Req() request: Request, @Body() body: unknown) {
    return this.retention.policy(this.auth.requireActor(request), body);
  }

  @Post('modules/retention/purge/plans')
  @HttpCode(200)
  purgePlan(@Req() request: Request, @Body() body: unknown) {
    return this.retention.plan(this.auth.requireActor(request), body);
  }

  @Post('modules/retention/purge/approve')
  @HttpCode(200)
  purgeApprove(@Req() request: Request, @Body() body: unknown) {
    return this.retention.approve(this.auth.requireActor(request), body);
  }

  @Post('modules/retention/purge/execute')
  @HttpCode(200)
  purgeExecute(@Req() request: Request, @Body() body: unknown) {
    return this.retention.execute(this.auth.requireActor(request), body);
  }

  @Get('modules/deployment')
  deploymentOverview(@Req() request: Request) {
    return this.deployment.overview(this.auth.requireActor(request));
  }

  @Post('modules/deployment/releases')
  @HttpCode(200)
  deploymentEnroll(@Req() request: Request, @Body() body: unknown) {
    return this.deployment.enroll(this.auth.requireActor(request), body);
  }

  @Post('modules/deployment/removals')
  @HttpCode(200)
  deploymentRetire(@Req() request: Request, @Body() body: unknown) {
    return this.deployment.retire(this.auth.requireActor(request), body);
  }

  @Post('modules/deployment/releases/:releaseId/review')
  @HttpCode(200)
  deploymentReview(@Req() request: Request, @Param('releaseId') releaseId: string) {
    return this.deployment.review(this.auth.requireActor(request), releaseId);
  }

  @Post('modules/deployment/releases/:releaseId/execute')
  @HttpCode(200)
  deploymentExecute(@Req() request: Request, @Param('releaseId') releaseId: string) {
    return this.deployment.execute(this.auth.requireActor(request), releaseId);
  }
}
