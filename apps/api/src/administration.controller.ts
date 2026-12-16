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
  Res,
} from '@nestjs/common';
import {
  adminPersonCreateInputSchema,
  accessRoleCreateInputSchema,
  accessRoleMemberInputSchema,
  accessRoleUpdateInputSchema,
  agentOrganizationSettingsInputSchema,
  agentPolicyInputSchema,
  agentCustomCommandInputSchema,
  automationInputSchema,
  adminPersonUpdateInputSchema,
  codeAccountInputSchema,
  codeRepositoryAssignmentSchema,
  createCodePlatformInstanceSchema,
  directoryPeopleQuerySchema,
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
  updateCodePlatformInstanceSchema,
  workCalendarInputSchema,
  siteSettingsInputSchema,
} from '@yfp/contracts';
import type { Actor } from '@yfp/contracts';
import { WorkService } from '@yfp/backend/work';
import { AdministrationService } from '@yfp/backend/administration';
import { AccessService } from '@yfp/backend/access';
import { AgentPolicyService } from '@yfp/backend/agent-policy';
import { OutboundWebhookService, outboundWebhookInputSchema } from '@yfp/backend/outbound-webhooks';
import { CodePlatformInstanceService } from '@yfp/backend/code-platform-instances';
import { AutomationService } from '@yfp/backend/automations';
import { ScheduledJobsService } from '@yfp/backend/scheduled-jobs';
import { DataExportService, IssueImportService, issueImportInputSchema } from '@yfp/backend/data-export';
import { AuditSearchService, auditQuerySchema } from '@yfp/backend/audit-search';
import { AgentCustomCommandService } from '@yfp/backend/agent-custom-commands';
import { AuthService } from '@yfp/backend/auth';
import type { Request, Response } from 'express';
import { z } from 'zod';

const pageSchema = z.coerce.number().int().positive();
const searchSchema = z.string().trim().max(100).optional();
const roleKeySchema = z.string().trim().min(1).max(80).regex(/^[a-z][a-z0-9.-]*$/);
const policySubjectSchema = z.enum(['role', 'person']);
const policySubjectKey = (type: 'role' | 'person', key: string) => type === 'role' ? roleKeySchema.parse(key) : idSchema.parse(key);
const membershipDeleteSchema = z.object({ version: z.number().int().positive() }).strict();

@Controller()
export class AdministrationController {
  constructor(
    private readonly auth: AuthService,
    private readonly administration: AdministrationService,
    private readonly work: WorkService,
    private readonly access: AccessService,
    private readonly agentPolicy: AgentPolicyService,
    private readonly outboundWebhooks: OutboundWebhookService,
    private readonly codePlatformInstances: CodePlatformInstanceService,
    private readonly automations: AutomationService,
    private readonly scheduledJobs: ScheduledJobsService,
    private readonly auditSearch: AuditSearchService,
    private readonly agentCustomCommands: AgentCustomCommandService,
    private readonly issueImport: IssueImportService,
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

  @Get('directory/people')
  directoryPeople(
    @Req() request: Request,
    @Query('query') query: unknown,
    @Query('position') position: unknown,
    @Query('skill') skill: unknown,
    @Query('department') department: unknown,
    @Query('limit') limit: unknown,
  ) {
    return this.administration.directoryPeople(this.auth.requireActor(request), directoryPeopleQuerySchema.parse({
      query, position, skill, department, limit: limit === undefined ? 200 : Number(limit),
    }));
  }

  @Get('directory/people/:personId/reporting-chain')
  reportingChain(@Req() request: Request, @Param('personId') personId: unknown) {
    return this.administration.reportingChain(this.auth.requireActor(request), idSchema.parse(personId));
  }

  @Get('access/me')
  myAccess(@Req() request: Request) {
    return this.access.effective(this.auth.requireActor(request));
  }

  @Get('agent/commands/custom')
  customCommands(@Req() request: Request) {
    return this.agentCustomCommands.list(this.auth.requireActor(request));
  }

  @Post('agent/commands/custom')
  createCustomCommand(@Req() request: Request, @Body() body: unknown) {
    return this.agentCustomCommands.create(this.auth.requireActor(request), agentCustomCommandInputSchema.parse(body));
  }

  @Put('agent/commands/custom/:id')
  updateCustomCommand(@Req() request: Request, @Param('id') id: unknown, @Body() body: unknown) {
    return this.agentCustomCommands.update(this.auth.requireActor(request), idSchema.parse(id), agentCustomCommandInputSchema.parse(body));
  }

  @Delete('agent/commands/custom/:id')
  @HttpCode(204)
  async removeCustomCommand(@Req() request: Request, @Param('id') id: unknown) {
    await this.agentCustomCommands.remove(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Get('agent/policy')
  myAgentPolicy(@Req() request: Request) {
    return this.agentPolicy.effective(this.auth.requireActor(request));
  }

  @Get('admin/audit')
  searchAudit(@Req() request: Request, @Query() query: Record<string, unknown>) {
    return this.auditSearch.search(this.auth.requireActor(request), auditQuerySchema.parse(query));
  }

  @Post('projects/:projectId/import/issues')
  importProjectIssues(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.issueImport.importIssues(this.auth.requireActor(request), idSchema.parse(projectId), issueImportInputSchema.parse(body));
  }

  @Get('projects/:projectId/export/issues.csv')
  async exportProjectIssues(@Req() request: Request, @Res() response: Response, @Param('projectId') projectId: unknown) {
    const { filename, csv } = await new DataExportService(this.work, this.access).projectIssuesCsv(this.auth.requireActor(request), idSchema.parse(projectId));
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader('Content-Disposition', `attachment; filename="issues.csv"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    response.send(csv);
  }

  @Get('automations')
  listAutomations(@Req() request: Request) {
    return this.automations.list(this.auth.requireActor(request));
  }

  /** Outbound webhooks by name, for choosing one in an automation's actions. */
  @Get('automations/webhook-options')
  automationWebhookOptions(@Req() request: Request) {
    return this.automations.webhookOptions(this.auth.requireActor(request));
  }

  @Post('automations')
  createAutomation(@Req() request: Request, @Body() body: unknown) {
    return this.automations.create(this.auth.requireActor(request), automationInputSchema.parse(body));
  }

  @Put('automations/:id')
  updateAutomation(@Req() request: Request, @Param('id') id: unknown, @Body() body: unknown) {
    return this.automations.update(this.auth.requireActor(request), idSchema.parse(id), body);
  }

  @Delete('automations/:id')
  @HttpCode(204)
  async removeAutomation(@Req() request: Request, @Param('id') id: unknown): Promise<void> {
    await this.automations.remove(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Get('automations/:id/runs')
  automationRuns(@Req() request: Request, @Param('id') id: unknown, @Query() query: Record<string, unknown>) {
    return this.automations.runs(this.auth.requireActor(request), idSchema.parse(id), query);
  }

  /** A dry run of a rule not saved yet, on one work item: nothing is written, sent or run. */
  @Post('automations/dry-run')
  @HttpCode(200)
  dryRunDraftAutomation(@Req() request: Request, @Body() body: unknown) {
    return this.automations.dryRun(this.auth.requireActor(request), null, body);
  }

  /** A dry run of a saved rule (or draft edits of it) on one work item: nothing is written, sent or run. */
  @Post('automations/:id/dry-run')
  @HttpCode(200)
  dryRunAutomation(@Req() request: Request, @Param('id') id: unknown, @Body() body: unknown) {
    return this.automations.dryRun(this.auth.requireActor(request), idSchema.parse(id), body);
  }

  @Post('automations/:id/run')
  runAutomation(@Req() request: Request, @Param('id') id: unknown) {
    return this.automations.runNow(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Get('admin/automations')
  listAllAutomations(@Req() request: Request) {
    return this.automations.adminList(this.auth.requireActor(request));
  }

  @Post('admin/automations/:id/actions')
  @HttpCode(200)
  actOnAutomation(@Req() request: Request, @Param('id') id: unknown, @Body() body: unknown) {
    return this.automations.adminAct(this.auth.requireActor(request), idSchema.parse(id), body);
  }

  @Delete('admin/automations/:id')
  @HttpCode(204)
  async removeAnyAutomation(@Req() request: Request, @Param('id') id: unknown): Promise<void> {
    await this.automations.adminRemove(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Get('admin/scheduled-jobs')
  listScheduledJobs(@Req() request: Request) {
    return this.scheduledJobs.overview(this.auth.requireActor(request));
  }

  @Put('admin/scheduled-jobs/:key/settings')
  updateScheduledJobSettings(@Req() request: Request, @Param('key') key: unknown, @Body() body: unknown) {
    return this.scheduledJobs.updateSettings(this.auth.requireActor(request), String(key), body);
  }

  @Get('admin/outbound-webhooks')
  listOutboundWebhooks(@Req() request: Request) {
    return this.outboundWebhooks.list(this.auth.requireActor(request));
  }

  @Post('admin/outbound-webhooks')
  createOutboundWebhook(@Req() request: Request, @Body() body: unknown) {
    return this.outboundWebhooks.create(this.auth.requireActor(request), outboundWebhookInputSchema.parse(body));
  }

  @Put('admin/outbound-webhooks/:id')
  updateOutboundWebhook(@Req() request: Request, @Param('id') id: unknown, @Body() body: unknown) {
    return this.outboundWebhooks.update(this.auth.requireActor(request), idSchema.parse(id), outboundWebhookInputSchema.parse(body));
  }

  @Delete('admin/outbound-webhooks/:id')
  @HttpCode(204)
  async removeOutboundWebhook(@Req() request: Request, @Param('id') id: unknown): Promise<void> {
    await this.outboundWebhooks.remove(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Get('admin/code-platforms')
  codePlatformSettings(@Req() request: Request) {
    return this.codePlatformInstances.settings(this.auth.requireActor(request));
  }

  @Post('admin/code-platforms')
  createCodePlatformInstance(@Req() request: Request, @Body() body: unknown) {
    return this.codePlatformInstances.create(this.auth.requireActor(request), createCodePlatformInstanceSchema.parse(body));
  }

  @Put('admin/code-platforms/:id')
  updateCodePlatformInstance(@Req() request: Request, @Param('id') id: unknown, @Body() body: unknown) {
    return this.codePlatformInstances.update(this.auth.requireActor(request), idSchema.parse(id), updateCodePlatformInstanceSchema.parse(body));
  }

  @Post('admin/code-platforms/:id/check')
  checkCodePlatformInstance(@Req() request: Request, @Param('id') id: unknown) {
    return this.codePlatformInstances.check(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Post('admin/code-platforms/:id/webhook-secret')
  rotateCodePlatformWebhookSecret(@Req() request: Request, @Param('id') id: unknown) {
    return this.codePlatformInstances.rotateWebhookSecret(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Get('admin/code-platforms/:id/repositories')
  codePlatformRepositories(@Req() request: Request, @Param('id') id: unknown, @Query('q') search: unknown) {
    return this.codePlatformInstances.repositories(this.auth.requireActor(request), idSchema.parse(id), searchSchema.parse(search) ?? '');
  }

  @Put('admin/code-platforms/:id/assignments')
  setCodeRepositoryAssignments(@Req() request: Request, @Param('id') id: unknown, @Body() body: unknown) {
    return this.codePlatformInstances.setAssignments(this.auth.requireActor(request), idSchema.parse(id), codeRepositoryAssignmentSchema.parse(body));
  }

  @Get('admin/code-platforms/:id/deliveries')
  codePlatformDeliveries(@Req() request: Request, @Param('id') id: unknown) {
    return this.codePlatformInstances.deliveries(this.auth.requireActor(request), idSchema.parse(id));
  }

  @Get('agent/usage')
  agentUsage(@Req() request: Request) {
    return this.agentPolicy.usageReport(this.auth.requireActor(request), async actor =>
      (await this.administration.directoryPeople(actor, { limit: 200, includeInactive: true })).map(person => person.id));
  }

  @Get('admin/agent-policies/effective/:personId')
  effectiveAgentPolicy(@Req() request: Request, @Param('personId') personId: unknown) {
    return this.agentPolicy.effectiveFor(this.auth.requireActor(request), idSchema.parse(personId));
  }

  @Get('admin/agent-organization')
  agentOrganization(@Req() request: Request) {
    return this.agentPolicy.organization(this.auth.requireActor(request));
  }

  @Put('admin/agent-organization')
  setAgentOrganization(@Req() request: Request, @Body() body: unknown) {
    return this.agentPolicy.setOrganization(this.auth.requireActor(request), agentOrganizationSettingsInputSchema.parse(body));
  }

  @Get('admin/agent-policies')
  listAgentPolicies(@Req() request: Request) {
    return this.agentPolicy.list(this.auth.requireActor(request));
  }

  @Put('admin/agent-policies/:subjectType/:subjectKey')
  setAgentPolicy(@Req() request: Request, @Param('subjectType') subjectType: unknown, @Param('subjectKey') subjectKey: string, @Body() body: unknown) {
    const type = policySubjectSchema.parse(subjectType);
    return this.agentPolicy.setPolicy(this.auth.requireActor(request), type, policySubjectKey(type, subjectKey), agentPolicyInputSchema.parse(body));
  }

  @Delete('admin/agent-policies/:subjectType/:subjectKey')
  @HttpCode(204)
  async resetAgentPolicy(@Req() request: Request, @Param('subjectType') subjectType: unknown, @Param('subjectKey') subjectKey: string): Promise<void> {
    const type = policySubjectSchema.parse(subjectType);
    await this.agentPolicy.resetPolicy(this.auth.requireActor(request), type, policySubjectKey(type, subjectKey));
  }

  @Get('admin/access/roles')
  listAccessRoles(@Req() request: Request) {
    return this.access.listRoles(this.auth.requireActor(request));
  }

  @Post('admin/access/roles')
  createAccessRole(@Req() request: Request, @Body() body: unknown) {
    return this.access.createRole(this.auth.requireActor(request), accessRoleCreateInputSchema.parse(body));
  }

  @Put('admin/access/roles/:key')
  updateAccessRole(@Req() request: Request, @Param('key') key: string, @Body() body: unknown) {
    return this.access.updateRole(this.auth.requireActor(request), roleKeySchema.parse(key), accessRoleUpdateInputSchema.parse(body));
  }

  @Get('admin/access/roles/:key/holders')
  accessRoleHolders(@Req() request: Request, @Param('key') key: string) {
    return this.access.roleHolders(this.auth.requireActor(request), roleKeySchema.parse(key));
  }

  @Post('admin/access/roles/:key/members')
  @HttpCode(204)
  async addAccessRoleMember(@Req() request: Request, @Param('key') key: string, @Body() body: unknown): Promise<void> {
    await this.access.addMember(this.auth.requireActor(request), roleKeySchema.parse(key), accessRoleMemberInputSchema.parse(body));
  }

  @Delete('admin/access/roles/:key/members/:personId')
  @HttpCode(204)
  async removeAccessRoleMember(@Req() request: Request, @Param('key') key: string, @Param('personId') personId: unknown): Promise<void> {
    await this.access.removeMember(this.auth.requireActor(request), roleKeySchema.parse(key), idSchema.parse(personId));
  }

  @Get('work-calendar')
  getWorkCalendar(@Req() request: Request) {
    return this.administration.getWorkCalendar(this.auth.requireActor(request));
  }

  @Put('admin/site')
  updateSite(@Req() request: Request, @Body() body: unknown) {
    return this.administration.updateSite(this.auth.requireActor(request), siteSettingsInputSchema.parse(body));
  }

  @Put('admin/work-calendar')
  updateWorkCalendar(@Req() request: Request, @Body() body: unknown) {
    return this.administration.updateWorkCalendar(this.auth.requireActor(request), workCalendarInputSchema.parse(body));
  }

  @Get('settings/code-accounts')
  listOwnCodeAccounts(@Req() request: Request) {
    const actor = this.auth.requireActor(request);
    return this.administration.listCodeAccounts(actor, actor.personId);
  }

  @Post('settings/code-accounts')
  addOwnCodeAccount(@Req() request: Request, @Body() body: unknown) {
    const actor = this.auth.requireActor(request);
    return this.administration.addCodeAccount(actor, actor.personId, codeAccountInputSchema.parse(body));
  }

  @Delete('settings/code-accounts/:accountId')
  @HttpCode(204)
  async removeOwnCodeAccount(@Req() request: Request, @Param('accountId') accountId: unknown): Promise<void> {
    const actor = this.auth.requireActor(request);
    await this.administration.removeCodeAccount(actor, actor.personId, idSchema.parse(accountId));
  }

  @Get('admin/people/:personId/code-accounts')
  listCodeAccounts(@Req() request: Request, @Param('personId') personId: unknown) {
    return this.administration.listCodeAccounts(this.auth.requireActor(request), idSchema.parse(personId));
  }

  @Post('admin/people/:personId/code-accounts')
  addCodeAccount(@Req() request: Request, @Param('personId') personId: unknown, @Body() body: unknown) {
    return this.administration.addCodeAccount(this.auth.requireActor(request), idSchema.parse(personId), codeAccountInputSchema.parse(body));
  }

  @Delete('admin/people/:personId/code-accounts/:accountId')
  @HttpCode(204)
  async removeCodeAccount(@Req() request: Request, @Param('personId') personId: unknown, @Param('accountId') accountId: unknown): Promise<void> {
    await this.administration.removeCodeAccount(this.auth.requireActor(request), idSchema.parse(personId), idSchema.parse(accountId));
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
