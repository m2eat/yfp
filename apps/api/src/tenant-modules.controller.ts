import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { AuthService } from '@yfp/backend/auth';
import { ExternalOperationControlService } from '@yfp/backend/external-operation-control';
import { TenantModuleService } from '@yfp/backend/tenant-modules';
import { ModuleRetentionService } from '@yfp/backend/module-retention';

@Controller()
export class TenantModulesController {
  constructor(
    private readonly auth: AuthService,
    private readonly tenantModules: TenantModuleService,
    private readonly externalOperations: ExternalOperationControlService,
    private readonly retention: ModuleRetentionService,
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
}
