import { Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { idSchema } from '@yfp/contracts';
import { AuthService } from '@yfp/backend/auth';
import { CommandBus } from '@yfp/backend/commands';
import type { Request } from 'express';
import { z } from 'zod';

const limitSchema = z.coerce.number().int().min(1).max(100).optional();

@Controller()
export class CommandsController {
  constructor(private readonly auth: AuthService, private readonly commands: CommandBus) {}

  @Get('activities')
  list(@Req() request: Request, @Query('limit') limit: unknown) {
    return this.commands.listActivities(this.auth.requireActor(request), { limit: limitSchema.parse(limit) });
  }

  @Post('activities/:activityId/undo')
  @HttpCode(200)
  undo(@Req() request: Request, @Param('activityId') activityId: unknown) {
    return this.commands.undo(this.auth.requireActor(request), idSchema.parse(activityId));
  }
}
