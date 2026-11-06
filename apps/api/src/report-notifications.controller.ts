import { Body, Controller, Get, Param, Post, Req } from '@nestjs/common';
import { idSchema, reportNudgeSchema, type Actor } from '@yfp/contracts';
import { AuthService } from '@yfp/backend/auth';
import { ReportNotificationService } from '@yfp/backend/report-notifications';
import { ReportService } from '@yfp/backend/reports';
import type { Request } from 'express';
import { z } from 'zod';

const feishuTestSchema = z.object({ confirmed: z.literal(true) }).strict();

@Controller()
export class ReportNotificationsController {
  constructor(
    private readonly auth: AuthService,
    private readonly reportNotifications: ReportNotificationService,
    private readonly reports: ReportService,
  ) {}

  private command<T>(request: Request, action: string, command: (actor: Actor) => Promise<T>): Promise<T> {
    const actor = this.auth.requireActor(request);
    return this.reports.withCommandEpoch(actor, request.headers['x-yfp-reports-epoch'], action, () => command(actor));
  }

  @Post('reports/settings/:teamId/test-feishu')
  testFeishu(
    @Req() request: Request,
    @Param('teamId') teamId: unknown,
    @Body() body: unknown,
  ) {
    return this.command(request, 'reports.test-feishu', actor => this.reportNotifications.testFeishu(
      actor, idSchema.parse(teamId), feishuTestSchema.parse(body).confirmed,
    ));
  }

  @Post('reports/team/:teamId/nudge')
  nudge(
    @Req() request: Request,
    @Param('teamId') teamId: unknown,
    @Body() body: unknown,
  ) {
    return this.command(request, 'reports.notifications.nudge', actor => this.reportNotifications.nudge(
      actor, idSchema.parse(teamId), reportNudgeSchema.parse(body),
    ));
  }

  @Get('reports/settings/:teamId/deliveries')
  deliveries(@Req() request: Request, @Param('teamId') teamId: unknown) {
    return this.reportNotifications.listDeliveries(this.auth.requireActor(request), idSchema.parse(teamId));
  }
}
