import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  adminPersonCreateInputSchema,
  adminPersonUpdateInputSchema,
  gradeInputSchema,
  gradeUpdateInputSchema,
  idSchema,
  membershipInputSchema,
  positionInputSchema,
  positionUpdateInputSchema,
  profileUpdateInputSchema,
  projectCreateInputSchema,
  projectUpdateInputSchema,
  teamInputSchema,
  teamUpdateInputSchema,
} from '@yfp/contracts';
import type { Actor } from '@yfp/contracts';
import { WorkService } from '@yfp/backend/work';
import { AdministrationService } from '@yfp/backend/administration';
import { AuthService } from '@yfp/backend/auth';
import type { Request } from 'express';
import { z } from 'zod';

const pageSchema = z.coerce.number().int().positive();
const searchSchema = z.string().trim().max(100).optional();
const membershipDeleteSchema = z.object({ version: z.number().int().positive() }).strict();

@Controller()
export class AdministrationController {
  constructor(
    private readonly auth: AuthService,
    private readonly administration: AdministrationService,
    private readonly work: WorkService,
  ) {}

  private command<T>(request: Request, action: string, command: (actor: Actor) => Promise<T>): Promise<T> {
    const actor = this.auth.requireActor(request);
    return this.work.withCommand(actor, action, () => command(actor));
  }

  @Get('projects/tree')
  listProjectTree(@Req() request: Request) {
    return this.administration.listProjectTree(this.auth.requireActor(request));
  }

  @Get('projects')
  listProjects(@Req() request: Request) {
    return this.administration.listProjects(this.auth.requireActor(request));
  }

  @Post('projects')
  createProject(@Req() request: Request, @Body() body: unknown) {
    return this.command(request, 'work.createProject', actor => this.administration.createProject(actor, projectCreateInputSchema.parse(body)));
  }

  @Get('projects/:projectId')
  getProject(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.administration.getProject(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  @Put('projects/:projectId')
  updateProject(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateProject', actor =>
      this.administration.updateProject(actor, idSchema.parse(projectId), projectUpdateInputSchema.parse(body)));
  }

  @Get('projects/:projectId/members')
  listMembers(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.administration.listMembers(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  @Put('projects/:projectId/members')
  setMember(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.setMember', actor =>
      this.administration.setMember(actor, idSchema.parse(projectId), membershipInputSchema.parse(body)));
  }

  @Delete('projects/:projectId/members/:personId')
  @HttpCode(204)
  async removeMember(
    @Req() request: Request,
    @Param('projectId') projectId: unknown,
    @Param('personId') personId: unknown,
    @Body() body: unknown,
  ): Promise<void> {
    await this.command(request, 'work.removeMember', actor =>
      this.administration.removeMember(actor, idSchema.parse(projectId), idSchema.parse(personId), membershipDeleteSchema.parse(body).version));
  }

  @Get('teams')
  listTeams(@Req() request: Request) {
    return this.administration.listTeams(this.auth.requireActor(request));
  }

  @Post('teams')
  createTeam(@Req() request: Request, @Body() body: unknown) {
    return this.command(request, 'work.createTeam', actor => this.administration.createTeam(actor, teamInputSchema.parse(body)));
  }

  @Put('teams/:teamId')
  updateTeam(@Req() request: Request, @Param('teamId') teamId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateTeam', actor =>
      this.administration.updateTeam(actor, idSchema.parse(teamId), teamUpdateInputSchema.parse(body)));
  }

  @Get('positions')
  listPositions(@Req() request: Request) {
    return this.administration.listPositions(this.auth.requireActor(request));
  }

  @Post('admin/positions')
  createPosition(@Req() request: Request, @Body() body: unknown) {
    return this.administration.createPosition(this.auth.requireActor(request), positionInputSchema.parse(body));
  }

  @Put('admin/positions/:positionId')
  updatePosition(@Req() request: Request, @Param('positionId') positionId: unknown, @Body() body: unknown) {
    return this.administration.updatePosition(this.auth.requireActor(request), idSchema.parse(positionId), positionUpdateInputSchema.parse(body));
  }

  @Get('grades')
  listGrades(@Req() request: Request) {
    return this.administration.listGrades(this.auth.requireActor(request));
  }

  @Post('admin/grades')
  createGrade(@Req() request: Request, @Body() body: unknown) {
    return this.administration.createGrade(this.auth.requireActor(request), gradeInputSchema.parse(body));
  }

  @Put('admin/grades/:gradeId')
  updateGrade(@Req() request: Request, @Param('gradeId') gradeId: unknown, @Body() body: unknown) {
    return this.administration.updateGrade(this.auth.requireActor(request), idSchema.parse(gradeId), gradeUpdateInputSchema.parse(body));
  }

  @Get('admin/departments')
  listDepartments(@Req() request: Request) {
    return this.administration.listDepartments(this.auth.requireActor(request));
  }

  @Get('admin/people')
  listPeople(
    @Req() request: Request,
    @Query('page') page: unknown,
    @Query('search') search: unknown,
  ) {
    return this.administration.listPeople(
      this.auth.requireActor(request),
      pageSchema.parse(page ?? 1),
      searchSchema.parse(search),
    );
  }

  @Post('admin/people')
  createPerson(@Req() request: Request, @Body() body: unknown) {
    return this.administration.createPerson(this.auth.requireActor(request), adminPersonCreateInputSchema.parse(body));
  }

  @Put('admin/people/:personId')
  updatePerson(@Req() request: Request, @Param('personId') personId: unknown, @Body() body: unknown) {
    return this.administration.updatePerson(
      this.auth.requireActor(request),
      idSchema.parse(personId),
      adminPersonUpdateInputSchema.parse(body),
    );
  }

  @Get('settings/profile')
  getProfile(@Req() request: Request) {
    return this.administration.getProfile(this.auth.requireActor(request));
  }

  @Put('settings/profile')
  updateProfile(@Req() request: Request, @Body() body: unknown) {
    return this.administration.updateProfile(this.auth.requireActor(request), profileUpdateInputSchema.parse(body));
  }
}
