import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { idSchema } from '@yfp/contracts';
import { AuthService } from '@yfp/backend/auth';
import { CommandBus } from '@yfp/backend/commands';
import type { Request } from 'express';
import { z } from 'zod';

const limitSchema = z.coerce.number().int().min(1).max(100).optional();

@Controller()
export class CommandsController {
  constructor(private readonly auth: AuthService, private readonly commands: CommandBus) {}

  /** The organization as a setup manifest (F1.6a; organization administrators only). */
  @Get('admin/setup/export')
  exportSetup(@Req() request: Request) {
    return this.commands.query(this.auth.requireActor(request), 'identity.export_org_setup', {});
  }

  /** What applying a setup manifest would change; changes nothing. Body: `{ manifest }`. */
  @Post('admin/setup/plan')
  @HttpCode(200)
  planSetup(@Req() request: Request, @Body() body: unknown) {
    return this.commands.query(this.auth.requireActor(request), 'identity.plan_org_setup', body);
  }

  /** Applies a reviewed plan. Body: `{ manifest, planHash }`. */
  @Post('admin/setup/apply')
  @HttpCode(200)
  async applySetup(@Req() request: Request, @Body() body: unknown) {
    const { result, activity } = await this.commands.execute(this.auth.requireActor(request), 'identity.apply_org_setup', body, { kind: 'ui' });
    return { result, activity };
  }

  @Get('activities')
  list(@Req() request: Request, @Query('limit') limit: unknown, @Query('runId') runId: unknown) {
    const run = runId === undefined ? undefined : z.uuid().parse(runId);
    return this.commands.listActivities(this.auth.requireActor(request), { limit: limitSchema.parse(limit), ...(run ? { runId: run } : {}) });
  }

  /** One of the person's own activities, such as the confirmation an external Agent linked them to. */
  @Get('activities/:activityId')
  get(@Req() request: Request, @Param('activityId') activityId: unknown) {
    return this.commands.getActivity(this.auth.requireActor(request), idSchema.parse(activityId));
  }

  @Post('activities/:activityId/confirm')
  @HttpCode(200)
  async confirm(@Req() request: Request, @Param('activityId') activityId: unknown) {
    return (await this.commands.confirm(this.auth.requireActor(request), idSchema.parse(activityId))).activity;
  }

  @Post('activities/:activityId/reject')
  @HttpCode(200)
  reject(@Req() request: Request, @Param('activityId') activityId: unknown) {
    return this.commands.reject(this.auth.requireActor(request), idSchema.parse(activityId));
  }

  @Post('activities/:activityId/undo')
  @HttpCode(200)
  undo(@Req() request: Request, @Param('activityId') activityId: unknown) {
    return this.commands.undo(this.auth.requireActor(request), idSchema.parse(activityId));
  }

  /** What one Agent run (its id is the change set's) or one MCP tool call changed, and whether it can be undone as a whole. */
  @Get('change-sets/:changeSetId')
  changeSet(@Req() request: Request, @Param('changeSetId') changeSetId: unknown) {
    return this.commands.getChangeSet(this.auth.requireActor(request), idSchema.parse(changeSetId));
  }

  /** Undoes the person's latest change set in reverse order, stopping at the first change that cannot be undone. */
  @Post('change-sets/:changeSetId/undo')
  @HttpCode(200)
  undoChangeSet(@Req() request: Request, @Param('changeSetId') changeSetId: unknown) {
    return this.commands.undoChangeSet(this.auth.requireActor(request), idSchema.parse(changeSetId));
  }
}
