import { Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { AuthService } from '@yfp/backend/auth';
import { ExternalOperationControlService } from '@yfp/backend/external-operation-control';
import { TenantModuleService } from '@yfp/backend/tenant-modules';

@Controller()
export class TenantModulesController {
  constructor(
    private readonly auth: AuthService,
    private readonly tenantModules: TenantModuleService,
    private readonly externalOperations: ExternalOperationControlService,
  ) {}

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

}
