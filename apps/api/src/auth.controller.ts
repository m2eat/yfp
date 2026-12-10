import { Controller, Get, Post, Query, Req, Res } from '@nestjs/common';
import { AuthService } from '@yfp/backend/auth';
import { DomainError } from '@yfp/backend/errors';
import type { Request, Response } from 'express';
import { z } from 'zod';

const oauthCallbackQuerySchema = z.object({
  code: z.string().trim().min(1).max(4_096),
  state: z.string().trim().min(1).max(512),
}).passthrough();

const oauthStartQuerySchema = z.object({
  documents: z.literal('1').optional(),
  /** A path on this site to land on after signing in, such as an external Agent's consent page. */
  returnTo: z.string().max(2_000).optional(),
}).strict();

@Controller()
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Get('session')
  async session(@Req() request: Request) {
    const actor = this.auth.requireActor(request);
    const authenticated = await this.auth.authenticate(request);
    if (!authenticated) throw new DomainError(401, 'unauthenticated', '会话已失效');
    return this.auth.session(actor, authenticated.csrfToken);
  }

  @Get('auth/feishu/start')
  async start(@Query() query: unknown, @Res() response: Response): Promise<void> {
    const parsed = oauthStartQuerySchema.parse(query);
    const start = await this.auth.start({ documents: parsed.documents === '1', ...(parsed.returnTo ? { returnTo: parsed.returnTo } : {}) });
    response.setHeader('Set-Cookie', start.returnToCookie ? [start.stateCookie, start.returnToCookie] : start.stateCookie);
    response.redirect(302, start.authorizationUrl);
  }

  @Get('auth/feishu/callback')
  async callback(
    @Query() query: unknown,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const completion = await this.auth.callback(oauthCallbackQuerySchema.parse(query), request.headers);
    response.setHeader('Set-Cookie', [completion.sessionCookie, completion.clearStateCookie, ...(completion.clearReturnToCookie ? [completion.clearReturnToCookie] : [])]);
    response.redirect(302, completion.redirectUrl);
  }

  @Post('auth/logout')
  async logout(@Req() request: Request, @Res() response: Response): Promise<void> {
    this.auth.requireActor(request);
    response.setHeader('Set-Cookie', await this.auth.logout(request));
    response.status(204).end();
  }
}
