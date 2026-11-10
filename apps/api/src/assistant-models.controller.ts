import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Req } from '@nestjs/common';
import { assistantModelInputSchema, assistantModelLookupInputSchema, assistantProviderInputSchema, assistantProviderModelsInputSchema, idSchema } from '@yfp/contracts';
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

  @Get('admin/assistant-providers')
  listProviders(@Req() request: Request) {
    return this.models.listProviders(this.auth.requireActor(request));
  }

  @Get('admin/model-catalog/providers')
  catalogProviders(@Req() request: Request) {
    return this.models.catalogProviders(this.auth.requireActor(request));
  }

  @Post('admin/assistant-providers')
  createProvider(@Req() request: Request, @Body() body: unknown) {
    return this.models.createProvider(this.auth.requireActor(request), assistantProviderInputSchema.parse(body));
  }

  @Patch('admin/assistant-providers/:id')
  updateProvider(@Req() request: Request, @Param('id') id: unknown, @Body() body: unknown) {
    return this.models.updateProvider(this.auth.requireActor(request), idSchema.parse(id), assistantProviderInputSchema.parse(body));
  }

  @Delete('admin/assistant-providers/:id')
  @HttpCode(204)
  deleteProvider(@Req() request: Request, @Param('id') id: unknown) {
    return this.models.deleteProvider(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Post('admin/assistant-providers/:id/discover')
  discover(@Req() request: Request, @Param('id') id: unknown) {
    return this.models.discover(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Post('admin/assistant-providers/:id/lookup')
  lookup(@Req() request: Request, @Param('id') id: unknown, @Body() body: unknown) {
    return this.models.lookup(this.auth.requireActor(request), idSchema.parse(id), assistantModelLookupInputSchema.parse(body));
  }

  @Post('admin/assistant-providers/:id/models')
  addModels(@Req() request: Request, @Param('id') id: unknown, @Body() body: unknown) {
    return this.models.addModels(this.auth.requireActor(request), idSchema.parse(id), assistantProviderModelsInputSchema.parse(body));
  }

  @Post('admin/assistant-models/:id/check')
  check(@Req() request: Request, @Param('id') id: unknown) {
    return this.models.check(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Post('admin/assistant-models/:id/sync-catalog')
  syncCatalog(@Req() request: Request, @Param('id') id: unknown) {
    return this.models.syncCatalog(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Delete('admin/assistant-models/:id')
  @HttpCode(204)
  deleteModel(@Req() request: Request, @Param('id') id: unknown) {
    return this.models.deleteModel(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Patch('admin/assistant-models/:id')
  update(@Req() request: Request, @Param('id') id: unknown, @Body() body: unknown) {
    return this.models.update(this.auth.requireActor(request), idSchema.parse(id), assistantModelInputSchema.parse(body));
  }
}
