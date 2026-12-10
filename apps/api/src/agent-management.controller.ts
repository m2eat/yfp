import { BadRequestException, Body, Controller, Get, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import {
  decisionCreateInputSchema,
  decisionDispositionInputSchema,
  type Actor,
  idSchema,
  managementArrangementCompareInputSchema,
  managementNotificationPreviewConfirmInputSchema,
  managementNotificationPreviewInputSchema,
  managementPolicyUpdateInputSchema,
} from '@yfp/contracts';
import { AgentManagementService } from '@yfp/backend/agent-management';
import { AuthService } from '@yfp/backend/auth';
import type { Request } from 'express';
import { z } from 'zod';
import { RuntimeToken, type Runtime } from '@yfp/database';
import { withTenantInvocation } from '@yfp/backend/tenant-transaction';

const adminStopInputSchema = z.object({ reason: z.string().trim().min(1).max(200) }).strict();

function projectIdFromQuery(query: Record<string, unknown>): string {
  const keys = Object.keys(query);
  if (keys.length !== 1 || keys[0] !== 'projectId' || typeof query.projectId !== 'string') {
    throw new BadRequestException('必须提供唯一的 projectId 查询参数');
  }
  return idSchema.parse(query.projectId);
}

@Controller()
export class AgentManagementController {
  constructor(
    private readonly auth: AuthService,
    private readonly management: AgentManagementService,
    @Inject(RuntimeToken) private readonly runtime: Runtime,
  ) {}

  private command<T>(request: Request, action: string, command: (actor: Actor) => Promise<T>): Promise<T> {
    const actor = this.auth.requireActor(request);
    return withTenantInvocation(this.runtime, actor, 'management', action, () => command(actor));
  }

  @Get('assistant/management')
  overview(@Req() request: Request, @Query() query: Record<string, unknown>) {
    return this.management.overview(this.auth.requireActor(request), projectIdFromQuery(query));
  }

  @Post('assistant/management/:projectId/scan')
  scan(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.command(request, 'management.scan', actor => this.management.scan(actor, idSchema.parse(projectId)));
  }

  @Get('assistant/management/:projectId/actions')
  listActions(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.management.listActions(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  @Post('assistant/management/:projectId/actions')
  createAction(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'management.createAction', actor => this.management.createAction(actor, idSchema.parse(projectId),
      decisionCreateInputSchema.parse(body)));
  }

  @Get('assistant/my-actions')
  listMyActions(@Req() request: Request) {
    return this.management.listMyActions(this.auth.requireActor(request));
  }

  @Get('assistant/actions/:id')
  getAction(@Req() request: Request, @Param('id') id: unknown) {
    return this.management.getAction(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Post('assistant/actions/:id/dispositions')
  disposeAction(@Req() request: Request, @Param('id') id: unknown, @Body() body: unknown) {
    return this.command(request, 'management.disposeAction', actor => this.management.disposeAction(actor, idSchema.parse(id),
      decisionDispositionInputSchema.parse(body)));
  }

  @Get('assistant/management/:projectId/policy')
  getPolicy(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.management.getPolicy(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  @Patch('assistant/management/:projectId/policy')
  updatePolicy(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'management.updatePolicy', actor => this.management.updatePolicy(actor, idSchema.parse(projectId),
    managementPolicyUpdateInputSchema.parse(body),));
  }

  @Get('admin/management-policies')
  adminListPolicies(@Req() request: Request) {
    return this.management.adminListPolicies(this.auth.requireActor(request));
  }

  @Post('admin/management-policies/:id/stop')
  adminStopPolicy(@Req() request: Request, @Param('id') id: unknown, @Body() body: unknown) {
    const { reason } = adminStopInputSchema.parse(body);
    return this.command(request, 'management.adminStopPolicy', actor => this.management.adminStopPolicy(actor, idSchema.parse(id), reason));
  }

  @Get('assistant/management/:projectId/intakes/:intakeId/preparation')
  prepareIntake(
    @Req() request: Request,
    @Param('projectId') projectId: unknown,
    @Param('intakeId') intakeId: unknown,
  ) {
    return this.management.prepareIntake(this.auth.requireActor(request), idSchema.parse(projectId), idSchema.parse(intakeId));
  }

  @Post('assistant/management/:projectId/arrangements/compare')
  compareArrangements(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'management.compareArrangements', actor => this.management.compareArrangements(actor, idSchema.parse(projectId),
    managementArrangementCompareInputSchema.parse(body),));
  }

  @Get('assistant/management/:projectId/reviews/:issueId')
  reviewAssistance(
    @Req() request: Request,
    @Param('projectId') projectId: unknown,
    @Param('issueId') issueId: unknown,
  ) {
    return this.management.reviewAssistance(this.auth.requireActor(request), idSchema.parse(projectId), idSchema.parse(issueId));
  }

  @Get('assistant/management/:projectId/reports/:reportId/actions')
  reportToActions(
    @Req() request: Request,
    @Param('projectId') projectId: unknown,
    @Param('reportId') reportId: unknown,
  ) {
    return this.management.reportToActions(this.auth.requireActor(request), idSchema.parse(projectId), idSchema.parse(reportId));
  }

  @Post('assistant/management/notifications/previews')
  createNotificationPreview(@Req() request: Request, @Body() body: unknown) {
    return this.command(request, 'management.createNotificationPreview', actor => this.management.createNotificationPreview(actor, managementNotificationPreviewInputSchema.parse(body),));
  }

  @Post('assistant/management/notification-previews/:previewId/confirm')
  confirmNotificationPreview(@Req() request: Request, @Param('previewId') previewId: unknown, @Body() body: unknown) {
    return this.command(request, 'management.confirmNotificationPreview', actor => this.management.confirmNotificationPreview(actor, idSchema.parse(previewId),
    managementNotificationPreviewConfirmInputSchema.parse(body),));
  }
}
