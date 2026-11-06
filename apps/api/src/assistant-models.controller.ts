import { Body, Controller, Get, Param, Patch, Post, Req } from '@nestjs/common';
import { assistantModelInputSchema, idSchema } from '@yfp/contracts';
import { AuthService } from '@yfp/backend/auth';
import { ModelRegistryService } from '@yfp/backend/model-registry';
import type { Request } from 'express';

@Controller()
export class AssistantModelsController {
  constructor(
    private readonly auth: AuthService,
    private readonly models: ModelRegistryService,
  ) {}

  @Get('assistant/models')
  listPublic(@Req() request: Request) {
    return this.models.listPublic(this.auth.requireActor(request));
  }

  @Get('admin/assistant-models')
  listAdmin(@Req() request: Request) {
    return this.models.listAdmin(this.auth.requireActor(request));
  }

  @Post('admin/assistant-models')
  create(@Req() request: Request, @Body() body: unknown) {
    return this.models.create(this.auth.requireActor(request), assistantModelInputSchema.parse(body));
  }

  @Post('admin/assistant-models/:id/check')
  check(@Req() request: Request, @Param('id') id: unknown) {
    return this.models.check(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Patch('admin/assistant-models/:id')
  update(@Req() request: Request, @Param('id') id: unknown, @Body() body: unknown) {
    return this.models.update(
      this.auth.requireActor(request),
      idSchema.parse(id),
      assistantModelInputSchema.parse(body),
    );
  }
}
