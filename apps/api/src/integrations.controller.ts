import { Body, Controller, Delete, Get, HttpCode, Optional, Param, Post, Req } from '@nestjs/common';
import {
  feishuCapabilityCheckInputSchema,
  feishuSelfMessageInputSchema,
  idSchema,
  projectChatBindingInputSchema,
  type Actor,
} from '@yfp/contracts';
import { DirectoryService } from '@yfp/backend/directory';
import { AuthService } from '@yfp/backend/auth';
import { DomainError } from '@yfp/backend/errors';
import { IntegrationService } from '@yfp/backend/integrations';
import { FeishuCapabilityService } from '@yfp/backend/feishu-capabilities';
import { WorkService } from '@yfp/backend/work';
import type { Request } from 'express';

type FeishuCallbackRequest = Request & { rawBody?: Buffer };

@Controller()
export class IntegrationsController {
  constructor(
    private readonly auth: AuthService,
    private readonly directory: DirectoryService,
    private readonly integrations: IntegrationService,
    private readonly capabilities: FeishuCapabilityService,
    @Optional() private readonly work?: WorkService,
  ) {}

  private workCommand<T>(request: Request, action: string, command: (actor: Actor) => Promise<T>): Promise<T> {
    const actor = this.auth.requireActor(request);
    return this.workService().withCommandEpoch(actor, request.headers['x-yfp-work-epoch'], action, () => command(actor));
  }

  private workService(): WorkService {
    if (!this.work) {
      throw new DomainError(503, 'WORK_NOT_AVAILABLE', '当前部署未启用项目协作，不能处理项目飞书集成。');
    }
    return this.work;
  }

  @Get('integrations/feishu/capabilities')
  getFeishuCapabilities(@Req() request: Request) {
    return this.capabilities.getCatalog(this.auth.requireActor(request));
  }

  @Post('integrations/feishu/capabilities/check')
  checkFeishuCapabilities(@Req() request: Request, @Body() body: unknown) {
    return this.capabilities.check(this.auth.requireActor(request), feishuCapabilityCheckInputSchema.parse(body));
  }

  @Post('integrations/feishu/capabilities/self-message')
  sendFeishuSelfMessage(@Req() request: Request, @Body() body: unknown) {
    return this.capabilities.sendSelfMessage(this.auth.requireActor(request), feishuSelfMessageInputSchema.parse(body));
  }

  @Get('integrations/directory')
  getDirectoryStatus(@Req() request: Request) {
    return this.directory.getStatus(this.auth.requireActor(request));
  }

  @Post('integrations/directory/sync')
  requestDirectorySync(@Req() request: Request) {
    return this.directory.requestSync(this.auth.requireActor(request));
  }

  @Get('projects/:projectId/integrations')
  getProjectIntegration(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.directory.getProjectIntegration(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  @Get('projects/:projectId/integrations/visible-chats')
  listVisibleChats(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.directory.listVisibleChats(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  @Post('projects/:projectId/integrations/visible-chats/sync')
  requestChatSync(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.workCommand(request, 'work.directory.request-chat-sync', actor => this.directory.requestChatSync(actor, idSchema.parse(projectId)));
  }

  @Post('projects/:projectId/integrations/bindings')
  bindProjectChat(
    @Req() request: Request,
    @Param('projectId') projectId: unknown,
    @Body() body: unknown,
  ) {
    return this.workCommand(request, 'work.directory.bind-project-chat', actor => this.directory.bindProjectChat(
      actor,
      idSchema.parse(projectId),
      projectChatBindingInputSchema.parse(body),
    ));
  }

  @Delete('projects/:projectId/integrations/bindings/:bindingId')
  @HttpCode(204)
  async unbindProjectChat(
    @Req() request: Request,
    @Param('projectId') projectId: unknown,
    @Param('bindingId') bindingId: unknown,
  ): Promise<void> {
    await this.workCommand(request, 'work.directory.unbind-project-chat', actor => this.directory.unbindProjectChat(
      actor,
      idSchema.parse(projectId),
      idSchema.parse(bindingId),
    ));
  }

  @Post('integrations/feishu/callback')
  @HttpCode(200)
  handleFeishuCallback(@Req() request: FeishuCallbackRequest) {
    return this.integrations.handleFeishuCallback(request.rawBody, request.headers);
  }
}
