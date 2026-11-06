import { Controller, Get, Param, Req } from '@nestjs/common';
import { resourceRefSchema } from '@yfp/contracts';
import { AuthService } from '@yfp/backend/auth';
import { ResourceOwnerRegistry } from '@yfp/backend/resource-owners';
import type { Request } from 'express';

@Controller('resources')
export class ResourcesController {
  constructor(private readonly auth: AuthService, private readonly resources: ResourceOwnerRegistry) {}

  @Get(':owner/:type/:contractVersion/:id/preview')
  preview(@Req() request: Request, @Param() params: Record<string, string>) {
    const resource = resourceRefSchema.parse({ ...params, contractVersion: Number(params.contractVersion) });
    return this.resources.read(this.auth.requireActor(request), resource);
  }
}
