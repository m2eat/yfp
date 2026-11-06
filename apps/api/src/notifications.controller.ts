import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { idSchema, manualNotificationPreviewInputSchema, notificationPreviewConfirmInputSchema, type Actor } from '@yfp/contracts';
import { AuthService } from '@yfp/backend/auth';
import { NotificationService } from '@yfp/backend/notifications';
import type { Request } from 'express';

@Controller()
export class NotificationsController {
  constructor(private readonly auth: AuthService, private readonly notifications: NotificationService) {}

  private command<T>(
    request: Request,
    target: Parameters<NotificationService['withCommandEpochs']>[1],
    action: string,
    command: (actor: Actor) => Promise<T>,
  ): Promise<T> {
    const actor = this.auth.requireActor(request);
    return this.notifications.withCommandEpochs(actor, target, { work: request.headers['x-yfp-work-epoch'] }, action, () => command(actor));
  }

  @Get('notifications')
  list(@Req() request: Request) {
    return this.notifications.listNotifications(this.auth.requireActor(request));
  }

  @Post('notifications/:notificationId/read')
  @HttpCode(204)
  async markRead(@Req() request: Request, @Param('notificationId') notificationId: unknown): Promise<void> {
    const id = idSchema.parse(notificationId);
    await this.command(request, { notificationId: id }, 'notification.mark-read', actor => this.notifications.markRead(actor, id));
  }

  @Post('notifications/previews')
  createPreview(@Req() request: Request, @Body() body: unknown) {
    const input = manualNotificationPreviewInputSchema.parse(body);
    return this.command(request, { resource: input.resource }, 'notification.create-preview', actor => this.notifications.createPreview(actor, input));
  }

  @Post('notification-previews/:previewId/confirm')
  confirmPreview(@Req() request: Request, @Param('previewId') previewId: unknown, @Body() body: unknown) {
    const input = notificationPreviewConfirmInputSchema.parse(body);
    const id = idSchema.parse(previewId);
    return this.command(request, { previewId: id }, 'notification.confirm-preview', actor => this.notifications.confirmPreview(actor, id, input.confirmationHash));
  }
}
