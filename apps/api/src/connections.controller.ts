import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { idSchema } from '@yfp/contracts';
import { AccessTokenService } from '@yfp/backend/access-tokens';
import { AuthService } from '@yfp/backend/auth';
import type { Request } from 'express';

/** Personal settings › 连接外部 Agent: the person's access tokens, personal and OAuth-issued (F1.5). */
@Controller('connections')
export class ConnectionsController {
  constructor(private readonly auth: AuthService, private readonly tokens: AccessTokenService) {}

  @Get('tokens')
  list(@Req() request: Request) {
    return this.tokens.list(this.auth.requireActor(request));
  }

  @Post('tokens')
  create(@Req() request: Request, @Body() body: unknown) {
    return this.tokens.createPersonal(this.auth.requireActor(request), body as never);
  }

  @Post('tokens/:tokenId/revoke')
  @HttpCode(200)
  revoke(@Req() request: Request, @Param('tokenId') tokenId: unknown) {
    return this.tokens.revoke(this.auth.requireActor(request), idSchema.parse(tokenId));
  }
}
