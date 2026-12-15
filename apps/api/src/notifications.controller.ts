import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import { idSchema, manualNotificationPreviewInputSchema, notificationPageQuerySchema, notificationPreferencesInputSchema, notificationPreviewConfirmInputSchema, type Actor } from '@yfp/contracts';
import { AuthService } from '@yfp/backend/auth';
import { NotificationService } from '@yfp/backend/notifications';
import type { Request } from 'express';

@Controller()
export class NotificationsController {
  constructor(private readonly auth: AuthService, private readonly notifications: NotificationService) {}

  private command<T>(request: Request, action: string, command: (actor: Actor) => Promise<T>): Promise<T> {
    const actor = this.auth.requireActor(request);
    return this.notifications.withCommand(actor, action, () => command(actor));
  }

  @Get('settings/notifications')
  preferences(@Req() request: Request) {
    return this.notifications.preferences.get(this.auth.requireActor(request));
  }

  @Put('settings/notifications')
  updatePreferences(@Req() request: Request, @Body() body: unknown) {
    return this.notifications.preferences.update(this.auth.requireActor(request), notificationPreferencesInputSchema.parse(body));
  }

  @Get('notifications')
  list(@Req() request: Request, @Query() query: Record<string, unknown>) {
    return this.notifications.pageNotifications(this.auth.requireActor(request), notificationPageQuerySchema.parse(query));
  }

  @Post('notifications/:notificationId/read')
  @HttpCode(204)
  async markRead(@Req() request: Request, @Param('notificationId') notificationId: unknown): Promise<void> {
    const id = idSchema.parse(notificationId);
    await this.command(request, 'notification.mark-read', actor => this.notifications.markRead(actor, id));
  }

  @Post('notifications/previews')
  createPreview(@Req() request: Request, @Body() body: unknown) {
    const input = manualNotificationPreviewInputSchema.parse(body);
    return this.command(request, 'notification.create-preview', actor => this.notifications.createPreview(actor, input));
  }

  @Post('notification-previews/:previewId/confirm')
  confirmPreview(@Req() request: Request, @Param('previewId') previewId: unknown, @Body() body: unknown) {
    const input = notificationPreviewConfirmInputSchema.parse(body);
    const id = idSchema.parse(previewId);
    return this.command(request, 'notification.confirm-preview', actor => this.notifications.confirmPreview(actor, id, input.confirmationHash));
  }
}
