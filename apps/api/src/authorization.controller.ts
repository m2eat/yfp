import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import {
  authorizationCommandSchema,
  authorizationResourceCheckSchema,
  idSchema,
} from '@yfp/contracts';
import { AuthorizationService } from '@yfp/backend/authorization';
import { AuthService } from '@yfp/backend/auth';
import type { Request } from 'express';
import { z } from 'zod';

const resourceTypeSchema = z.string().regex(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/).max(100);

@Controller()
export class AuthorizationController {
  constructor(
    private readonly auth: AuthService,
    private readonly authorization: AuthorizationService,
  ) {}

  @Get('authorization')
  overview(@Req() request: Request) {
    return this.authorization.overview(this.auth.requireActor(request));
  }

  @Post('authorization/commands')
  @HttpCode(200)
  command(@Req() request: Request, @Body() body: unknown) {
    return this.authorization.command(this.auth.requireActor(request), authorizationCommandSchema.parse(body));
  }

  /** Preflight only; owner business commands must reauthorize and remain authoritative. */
  @Get('authorization/resources/:resourceType/:resourceId')
  check(
    @Req() request: Request,
    @Param('resourceType') resourceType: unknown,
    @Param('resourceId') resourceId: unknown,
    @Query() query: Record<string, unknown>,
  ) {
    const parsed = authorizationResourceCheckSchema.parse(query);
    return this.authorization.check(
      this.auth.requireActor(request),
      resourceTypeSchema.parse(resourceType),
      parsed.contractVersion,
      {
        resourceId: idSchema.parse(resourceId),
        scopeVersion: parsed.scopeVersion,
        ...(parsed.scopeId ? { scopeId: parsed.scopeId } : {}),
      },
      parsed.action,
    );
  }
}
