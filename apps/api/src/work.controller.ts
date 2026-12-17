import type { Actor } from '@yfp/contracts';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  viewDeleteInputSchema,
  viewListQuerySchema,
  viewPinInputSchema,
  viewRunInputSchema,
  viewSaveInputSchema,
  viewUpdateInputSchema,
  approveInputSchema,
  milestoneInputSchema,
  projectCandidatesQuerySchema,
  milestoneUpdateInputSchema,
  projectModuleInputSchema,
  projectModuleUpdateInputSchema,
  moveIssueStatusInputSchema,
  personalBoardPreferencesInputSchema,
  projectCardFieldsInputSchema,
  reorderIssueInputSchema,
  issuePrioritySchema,
  issueStatusSchema,
  projectPriorityUpdateInputSchema,
  projectStageUpdateInputSchema,
  projectStatusArchiveInputSchema,
  projectStatusCreateInputSchema,
  projectStatusReorderInputSchema,
  projectStatusRestoreInputSchema,
  projectStatusUpdateInputSchema,
  blockInputSchema,
  capacityInputSchema,
  dependencySetInputSchema,
  idSchema,
  proposalPageQuerySchema,
  intakeAcceptInputSchema,
  intakeInputSchema,
  intakeRejectInputSchema,
  issueInputSchema,
  issueBatchInputSchema,
  issueRoleSchema,
  issueKindSchema,
  issueSeveritySchema,
  claimIssueInputSchema,
  sendBackIssueInputSchema,
  transitionCheckQuerySchema,
  projectRoleUpdateInputSchema,
  projectKindUpdateInputSchema,
  projectStatusRuleDeleteInputSchema,
  projectHandlerRuleInputSchema,
  projectHandlerRuleUpdateInputSchema,
  projectStatusRuleInputSchema,
  deliverableSlotCreateInputSchema,
  deliverableSlotDeleteInputSchema,
  deliverableSlotReorderInputSchema,
  deliverableSlotUpdateInputSchema,
  projectStatusRuleReorderInputSchema,
  projectStatusRuleUpdateInputSchema,
  projectLabelCreateInputSchema,
  projectLabelMergeInputSchema,
  projectLabelSettingsInputSchema,
  projectHandlerScopeInputSchema,
  memberDutiesAddInputSchema,
  projectLabelUpdateInputSchema,
  projectLabelVersionInputSchema,
  projectSeverityUpdateInputSchema,
  issueQuerySchema,
  issueUpdateInputSchema,
  personalWorkBucketsQuerySchema,
  personalWorkQuerySchema,
  personalWorkSummaryQuerySchema,
  projectWorkSummariesQuerySchema,
  personInputSchema,
  proposalInputSchema,
  reopenInputSchema,
  issueCopyInputSchema,
  issueMoveInputSchema,
  issueMoveOptionsSchema,
  issueFreezeInputSchema,
  issueNudgeInputSchema,
  issueUnfreezeInputSchema,
  responseInputSchema,
  returnInputSchema,
  transitionInputSchema,
  weekSchema,
  workbenchFocusSchema,
  workSummaryQuerySchema,
  workScenarioUpdateInputSchema,
  issueWorkflowMigrationInputSchema,
  simpleIssueAssignmentInputSchema,
  setIssueParentInputSchema,
  workAnalysisQuerySchema,
  planBaselineScopeSchema,
  planBaselinePreviewInputSchema,
  planBaselineApproveInputSchema,
  planBaselineCompareQuerySchema,
  codeVersionSchema,
  codeCheckCandidatesSchema,
  createCodeConnectionSchema,
  decideCodeReviewSchema,
  linkCodePullSchema,
  unlinkCodePullSchema,
  updateCodeConnectionSchema,
  projectOverviewScopes,
} from '@yfp/contracts';
import { AuthService } from '@yfp/backend/auth';
import { WorkService } from '@yfp/backend/work';
import { ViewService } from '@yfp/backend/views';
import { z } from 'zod';
import { CodeWebhookService } from '@yfp/backend/code-webhooks';
import { CommandBus } from '@yfp/backend/commands';
import type { Request } from 'express';

const ISSUE_QUERY_KEYS: Record<string, true> = {
  mode: true,
  includeDescendants: true,
  status: true,
  statusId: true,
  handlerId: true,
  assigneeId: true,
  assignmentStatus: true,
  overdue: true,
  kind: true,
  severity: true,
  labelGroup: true,
  label: true,
  priority: true,
  search: true,
  parentId: true,
  hasChildren: true,
  creatorId: true,
  moduleId: true,
  milestoneId: true,
  dateField: true,
  dateFrom: true,
  dateTo: true,
  nested: true,
  schedule: true,
  sort: true,
  windowStart: true,
  windowEnd: true,
  page: true,
  pageSize: true,
};
const WORK_SUMMARY_QUERY_KEYS: Record<string, true> = {
  mode: true,
  includeDescendants: true,
  status: true,
  statusId: true,
  handlerId: true,
  assigneeId: true,
  assignmentStatus: true,
  overdue: true,
  kind: true,
  severity: true,
  labelGroup: true,
  label: true,
  priority: true,
  search: true,
  parentId: true,
  hasChildren: true,
  creatorId: true,
  moduleId: true,
  milestoneId: true,
  dateField: true,
  dateFrom: true,
  dateTo: true,
};
const PROJECT_WORK_SUMMARIES_QUERY_KEYS: Record<string, true> = { projectIds: true };

const PERSONAL_WORK_QUERY_KEYS: Record<string, true> = {
  projectId: true,
  relation: true,
  focus: true,
  search: true,
  status: true,
  sort: true,
  page: true,
  pageSize: true,
};
const PERSONAL_WORK_SUMMARY_QUERY_KEYS: Record<string, true> = {
  projectId: true,
  relation: true,
  focus: true,
  search: true,
};

function requireAllowedQueryKeys(query: Record<string, unknown>, allowed: Record<string, true>): void {
  const unsupportedKey = Object.keys(query).find(key => !allowed[key]);
  if (unsupportedKey) throw new BadRequestException(`不支持查询参数：${unsupportedKey}`);
}

function baseIssueQueryInput(query: Record<string, unknown>) {
  return {
    mode: query.mode,
    includeDescendants: query.includeDescendants === undefined ? undefined : query.includeDescendants === 'true',
    status: typeof query.status === 'string' && query.status.length > 0 ? query.status.split(',') : undefined,
    statusId: typeof query.statusId === 'string' && query.statusId.length > 0 ? query.statusId.split(',') : undefined,
    handlerId: query.handlerId,
    assigneeId: query.assigneeId,
    assignmentStatus: query.assignmentStatus,
    overdue: query.overdue === undefined ? undefined : query.overdue === 'true',
    kind: query.kind,
    severity: query.severity,
    labelGroup: query.labelGroup,
    label: query.label,
    priority: query.priority,
    search: query.search,
    parentId: query.parentId,
    hasChildren: query.hasChildren === undefined ? undefined : query.hasChildren === 'true',
    creatorId: query.creatorId,
    moduleId: query.moduleId,
    milestoneId: query.milestoneId,
    dateField: query.dateField,
    dateFrom: query.dateFrom,
    dateTo: query.dateTo,
  };
}

function parseIssueQuery(query: Record<string, unknown>) {
  requireAllowedQueryKeys(query, ISSUE_QUERY_KEYS);
  return issueQuerySchema.parse({
    ...baseIssueQueryInput(query),
    schedule: query.schedule,
    sort: query.sort,
    nested: query.nested === undefined ? undefined : query.nested === 'true',
    windowStart: query.windowStart,
    windowEnd: query.windowEnd,
    page: query.page === undefined ? undefined : Number(query.page),
    pageSize: query.pageSize === undefined ? undefined : Number(query.pageSize),
  });
}

function parseWorkSummaryQuery(query: Record<string, unknown>) {
  requireAllowedQueryKeys(query, WORK_SUMMARY_QUERY_KEYS);
  return workSummaryQuerySchema.parse(baseIssueQueryInput(query));
}

function parseProjectWorkSummariesQuery(query: Record<string, unknown>): string[] {
  try {
    requireAllowedQueryKeys(query, PROJECT_WORK_SUMMARIES_QUERY_KEYS);
    return projectWorkSummariesQuerySchema.parse({
      projectIds: typeof query.projectIds === 'string' ? query.projectIds.split(',') : [],
    }).projectIds;
  } catch {
    throw new BadRequestException('项目范围无效');
  }
}

function scalarQueryValue(query: Record<string, unknown>, key: string): string | undefined {
  const value = query[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new BadRequestException(`查询参数必须为单个文本值：${key}`);
  return value;
}

function parsePersonalWorkQuery(query: Record<string, unknown>) {
  requireAllowedQueryKeys(query, PERSONAL_WORK_QUERY_KEYS);
  const status = scalarQueryValue(query, 'status');
  const page = scalarQueryValue(query, 'page');
  const pageSize = scalarQueryValue(query, 'pageSize');
  return personalWorkQuerySchema.parse({
    projectId: scalarQueryValue(query, 'projectId'),
    relation: scalarQueryValue(query, 'relation'),
    focus: scalarQueryValue(query, 'focus'),
    search: scalarQueryValue(query, 'search'),
    status: status && status.length > 0 ? status.split(',') : undefined,
    sort: scalarQueryValue(query, 'sort'),
    page: page === undefined ? undefined : Number(page),
    pageSize: pageSize === undefined ? undefined : Number(pageSize),
  });
}

function parsePersonalWorkBucketsQuery(query: Record<string, unknown>) {
  requireAllowedQueryKeys(query, { projectId: true, search: true, bucket: true, limit: true });
  const limit = scalarQueryValue(query, 'limit');
  return personalWorkBucketsQuerySchema.parse({
    projectId: scalarQueryValue(query, 'projectId'),
    search: scalarQueryValue(query, 'search'),
    bucket: scalarQueryValue(query, 'bucket'),
    limit: limit === undefined ? undefined : Number(limit),
  });
}

function parsePersonalWorkSummaryQuery(query: Record<string, unknown>) {
  requireAllowedQueryKeys(query, PERSONAL_WORK_SUMMARY_QUERY_KEYS);
  return personalWorkSummaryQuerySchema.parse({
    projectId: scalarQueryValue(query, 'projectId'),
    relation: scalarQueryValue(query, 'relation'),
    focus: scalarQueryValue(query, 'focus'),
    search: scalarQueryValue(query, 'search'),
  });
}

function parseWorkAnalysisQuery(query: Record<string, unknown>) {
  requireAllowedQueryKeys(query, {
    scope: true, projectId: true, teamId: true, includeDescendants: true, weekStart: true,
    personId: true, kind: true, priority: true, status: true, search: true, metric: true, page: true, pageSize: true,
  });
  const descendants = scalarQueryValue(query, 'includeDescendants');
  if (descendants !== undefined && descendants !== 'true' && descendants !== 'false') {
    throw new BadRequestException('includeDescendants 必须为 true 或 false');
  }
  const page = scalarQueryValue(query, 'page');
  const pageSize = scalarQueryValue(query, 'pageSize');
  return workAnalysisQuerySchema.parse({
    scope: scalarQueryValue(query, 'scope'),
    projectId: scalarQueryValue(query, 'projectId'),
    teamId: scalarQueryValue(query, 'teamId'),
    includeDescendants: descendants === undefined ? undefined : descendants === 'true',
    weekStart: scalarQueryValue(query, 'weekStart'),
    personId: scalarQueryValue(query, 'personId'),
    kind: scalarQueryValue(query, 'kind'),
    priority: scalarQueryValue(query, 'priority'),
    status: scalarQueryValue(query, 'status'),
    search: scalarQueryValue(query, 'search'),
    metric: scalarQueryValue(query, 'metric'),
    page: page === undefined ? undefined : Number(page),
    pageSize: pageSize === undefined ? undefined : Number(pageSize),
  });
}

function booleanQueryValue(query: Record<string, unknown>, key: string): boolean | undefined {
  const value = scalarQueryValue(query, key);
  if (value === undefined) return undefined;
  if (value !== 'true' && value !== 'false') throw new BadRequestException(`${key} 必须为 true 或 false`);
  return value === 'true';
}

function parsePlanBaselineScope(query: Record<string, unknown>) {
  requireAllowedQueryKeys(query, { scope: true, projectId: true, teamId: true, includeDescendants: true, weekStart: true });
  return planBaselineScopeSchema.parse({
    scope: scalarQueryValue(query, 'scope'),
    projectId: scalarQueryValue(query, 'projectId'),
    teamId: scalarQueryValue(query, 'teamId'),
    includeDescendants: booleanQueryValue(query, 'includeDescendants'),
    weekStart: scalarQueryValue(query, 'weekStart'),
  });
}

function parsePlanBaselineComparison(query: Record<string, unknown>) {
  requireAllowedQueryKeys(query, { page: true, pageSize: true, changedOnly: true });
  const page = scalarQueryValue(query, 'page');
  const pageSize = scalarQueryValue(query, 'pageSize');
  return planBaselineCompareQuerySchema.parse({
    page: page === undefined ? undefined : Number(page),
    pageSize: pageSize === undefined ? undefined : Number(pageSize),
    changedOnly: booleanQueryValue(query, 'changedOnly'),
  });
}

const viewIdSchema = z.string().min(1).max(80);

@Controller()
export class WorkController {
  constructor(
    private readonly auth: AuthService,
    private readonly work: WorkService,
    private readonly commands: CommandBus,
    private readonly codeWebhooks: CodeWebhookService,
    private readonly views: ViewService,
  ) {}

  @Get('views')
  listViews(@Req() request: Request, @Query() query: Record<string, unknown>) {
    requireAllowedQueryKeys(query, { projectId: true });
    return this.views.list(this.auth.requireActor(request), viewListQuerySchema.parse({ projectId: scalarQueryValue(query, 'projectId') }));
  }

  @Post('views/run')
  @HttpCode(200)
  runView(@Req() request: Request, @Body() body: unknown) {
    return this.views.run(this.auth.requireActor(request), viewRunInputSchema.parse(body));
  }

  @Get('views/:viewId')
  getView(@Req() request: Request, @Param('viewId') viewId: unknown) {
    return this.views.get(this.auth.requireActor(request), viewIdSchema.parse(viewId));
  }

  @Post('views')
  saveView(@Req() request: Request, @Body() body: unknown) {
    return this.uiCommand(request, 'views.save', { view: viewSaveInputSchema.parse(body) });
  }

  @Put('views/:viewId')
  updateView(@Req() request: Request, @Param('viewId') viewId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'views.update', { viewId: idSchema.parse(viewId), changes: viewUpdateInputSchema.parse(body) });
  }

  @Post('views/:viewId/pin')
  @HttpCode(200)
  pinView(@Req() request: Request, @Param('viewId') viewId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'views.pin', { viewId: idSchema.parse(viewId), pin: viewPinInputSchema.parse(body) });
  }

  @Post('views/:viewId/delete')
  @HttpCode(200)
  deleteView(@Req() request: Request, @Param('viewId') viewId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'views.delete', { viewId: idSchema.parse(viewId), delete: viewDeleteInputSchema.parse(body) });
  }

  private async uiCommand<T>(request: Request, name: string, input: unknown): Promise<T> {
    return this.command(request, name, async actor => (await this.commands.execute<T>(actor, name, input, { kind: 'ui' })).result);
  }

  private command<T>(request: Request, action: string, command: (actor: Actor) => Promise<T>): Promise<T> {
    const actor = this.auth.requireActor(request);
    return this.work.withCommand(actor, action, () => command(actor));
  }

  @Get('work/context')
  context(@Req() request: Request) {
    return this.work.context(this.auth.requireActor(request));
  }

  @Get('work/analysis')
  analysis(@Req() request: Request, @Query() query: Record<string, unknown>) {
    return this.work.queryAnalysis(this.auth.requireActor(request), parseWorkAnalysisQuery(query));
  }

  @Get('work/plan-baselines')
  planBaselines(@Req() request: Request, @Query() query: Record<string, unknown>) {
    return this.work.listPlanBaselines(this.auth.requireActor(request), parsePlanBaselineScope(query));
  }

  @Get('work/plan-baselines/:baselineId')
  planBaselineComparison(@Req() request: Request, @Param('baselineId') baselineId: unknown, @Query() query: Record<string, unknown>) {
    return this.work.comparePlanBaseline(this.auth.requireActor(request), idSchema.parse(baselineId), parsePlanBaselineComparison(query));
  }

  @Post('work/plan-baselines/preview')
  @HttpCode(200)
  previewPlanBaseline(@Req() request: Request, @Body() body: unknown) {
    return this.work.previewPlanBaseline(this.auth.requireActor(request), planBaselinePreviewInputSchema.parse(body));
  }

  @Post('work/plan-baselines/approve')
  approvePlanBaseline(@Req() request: Request, @Body() body: unknown) {
    return this.command(request, 'work.approvePlanBaseline', actor => this.work.approvePlanBaseline(actor, planBaselineApproveInputSchema.parse(body)));
  }

  @Get('projects/:projectId/scenario')
  scenario(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.work.getScenario(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  @Put('projects/:projectId/scenario')
  updateScenario(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateScenario', actor => this.work.updateScenario(actor, idSchema.parse(projectId), workScenarioUpdateInputSchema.parse(body)));
  }

  @Get('projects/:projectId/candidates')
  async listCandidates(
    @Req() request: Request,
    @Param('projectId') projectId: unknown,
    @Query('issueId') issueId: unknown,
    @Query('duty') duty: unknown,
  ) {
    const actor = this.auth.requireActor(request);
    const project = idSchema.parse(projectId);
    // Candidates expose colleagues' capacity and load, so only project managers see them.
    await this.work.requireWritableProject(actor, project, true);
    return this.work.listProjectCandidates(actor, project, projectCandidatesQuerySchema.parse({
      ...(issueId ? { issueId } : {}), ...(duty ? { duty } : {}),
    }));
  }

  @Get('projects/:projectId/labels')
  listLabels(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.work.listLabels(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  @Get('projects/:projectId/overview')
  overview(@Req() request: Request, @Param('projectId') projectId: unknown, @Query() query: Record<string, unknown>) {
    requireAllowedQueryKeys(query, { scope: true });
    const scope = query.scope === undefined ? undefined : z.enum(projectOverviewScopes).parse(query.scope);
    return this.work.projectOverview(this.auth.requireActor(request), idSchema.parse(projectId), undefined, scope);
  }

  @Get('projects/:projectId/flow')
  flowMetrics(@Req() request: Request, @Param('projectId') projectId: unknown, @Query() query: Record<string, unknown>) {
    requireAllowedQueryKeys(query, { weeks: true });
    return this.work.flowMetrics(this.auth.requireActor(request), idSchema.parse(projectId), {
      ...(query.weeks === undefined ? {} : { weeks: Number(query.weeks) }),
    });
  }

  @Get('projects/:projectId/label-library')
  getLabelLibrary(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.work.getLabelLibrary(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  @Post('projects/:projectId/label-library')
  createLabel(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.createLabel', actor => this.work.createLabel(actor, idSchema.parse(projectId), projectLabelCreateInputSchema.parse(body)));
  }

  @Put('projects/:projectId/label-library/settings')
  updateLabelSettings(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateLabelSettings', actor => this.work.updateLabelSettings(actor, idSchema.parse(projectId), projectLabelSettingsInputSchema.parse(body)));
  }

  @Get('projects/:projectId/handler-scope')
  getHandlerScope(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.work.getHandlerScope(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  @Put('projects/:projectId/handler-scope')
  updateHandlerScope(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateHandlerScope', actor => this.work.updateHandlerScope(actor, idSchema.parse(projectId), projectHandlerScopeInputSchema.parse(body)));
  }

  @Post('projects/:projectId/member-duties')
  addMemberDuties(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.addMemberDuties', actor => this.work.addMemberDuties(actor, idSchema.parse(projectId), memberDutiesAddInputSchema.parse(body)));
  }

  @Put('projects/:projectId/label-library/:labelId')
  updateLabel(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('labelId') labelId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateLabel', actor =>
      this.work.updateLabel(actor, idSchema.parse(projectId), idSchema.parse(labelId), projectLabelUpdateInputSchema.parse(body)));
  }

  @Post('projects/:projectId/label-library/:labelId/archive')
  archiveLabel(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('labelId') labelId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.archiveLabel', actor =>
      this.work.archiveLabel(actor, idSchema.parse(projectId), idSchema.parse(labelId), projectLabelVersionInputSchema.parse(body)));
  }

  @Post('projects/:projectId/label-library/:labelId/restore')
  restoreLabel(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('labelId') labelId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.restoreLabel', actor =>
      this.work.restoreLabel(actor, idSchema.parse(projectId), idSchema.parse(labelId), projectLabelVersionInputSchema.parse(body)));
  }

  @Post('projects/:projectId/label-library/:labelId/merge')
  mergeLabel(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('labelId') labelId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.mergeLabel', actor =>
      this.work.mergeLabel(actor, idSchema.parse(projectId), idSchema.parse(labelId), projectLabelMergeInputSchema.parse(body)));
  }

  @Get('projects/:projectId/milestones')
  listMilestones(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.work.listMilestones(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  @Post('projects/:projectId/milestones')
  createMilestone(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.createMilestone', actor => this.work.createMilestone(actor, idSchema.parse(projectId), milestoneInputSchema.parse(body)));
  }

  @Put('projects/:projectId/milestones/:milestoneId')
  updateMilestone(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('milestoneId') milestoneId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateMilestone', actor =>
      this.work.updateMilestone(actor, idSchema.parse(projectId), idSchema.parse(milestoneId), milestoneUpdateInputSchema.parse(body)));
  }

  @Get('projects/:projectId/modules')
  listModules(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.work.listModules(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  @Post('projects/:projectId/modules')
  createModule(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.createModule', actor => this.work.createModule(actor, idSchema.parse(projectId), projectModuleInputSchema.parse(body)));
  }

  @Put('projects/:projectId/modules/:moduleId')
  updateModule(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('moduleId') moduleId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateModule', actor =>
      this.work.updateModule(actor, idSchema.parse(projectId), idSchema.parse(moduleId), projectModuleUpdateInputSchema.parse(body)));
  }

  @Get('projects/:projectId/board-preferences')
  getBoardPreferences(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.work.getBoardPreferences(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  @Put('projects/:projectId/board-preferences/project')
  updateProjectCardFields(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateProjectCardFields', actor =>
      this.work.updateProjectCardFields(actor, idSchema.parse(projectId), projectCardFieldsInputSchema.parse(body)));
  }

  @Put('projects/:projectId/board-preferences/me')
  updatePersonalBoardPreferences(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updatePersonalBoardPreferences', actor =>
      this.work.updatePersonalBoardPreferences(actor, idSchema.parse(projectId), personalBoardPreferencesInputSchema.parse(body)));
  }

  @Get('projects/:projectId/workflow')
  getWorkflow(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.work.getWorkflow(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  @Post('projects/:projectId/workflow/handler-rules')
  createHandlerRule(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.createHandlerRule', actor => this.work.createHandlerRule(actor, idSchema.parse(projectId), projectHandlerRuleInputSchema.parse(body)));
  }

  @Put('projects/:projectId/workflow/handler-rules/:ruleId')
  updateHandlerRule(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('ruleId') ruleId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateHandlerRule', actor =>
      this.work.updateHandlerRule(actor, idSchema.parse(projectId), idSchema.parse(ruleId), projectHandlerRuleUpdateInputSchema.parse(body)));
  }

  @Post('projects/:projectId/workflow/handler-rules/:ruleId/delete')
  deleteHandlerRule(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('ruleId') ruleId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.deleteHandlerRule', actor =>
      this.work.deleteHandlerRule(actor, idSchema.parse(projectId), idSchema.parse(ruleId), projectStatusRuleDeleteInputSchema.parse(body)));
  }

  @Post('projects/:projectId/workflow/status-rules')
  createStatusRule(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.createStatusRule', actor => this.work.createStatusRule(actor, idSchema.parse(projectId), projectStatusRuleInputSchema.parse(body)));
  }

  @Post('projects/:projectId/workflow/status-rules/reorder')
  reorderStatusRules(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.reorderStatusRules', actor => this.work.reorderStatusRules(actor, idSchema.parse(projectId), projectStatusRuleReorderInputSchema.parse(body)));
  }

  @Put('projects/:projectId/workflow/status-rules/:ruleId')
  updateStatusRule(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('ruleId') ruleId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateStatusRule', actor =>
      this.work.updateStatusRule(actor, idSchema.parse(projectId), idSchema.parse(ruleId), projectStatusRuleUpdateInputSchema.parse(body)));
  }

  @Post('projects/:projectId/workflow/status-rules/:ruleId/delete')
  deleteStatusRule(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('ruleId') ruleId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.deleteStatusRule', actor =>
      this.work.deleteStatusRule(actor, idSchema.parse(projectId), idSchema.parse(ruleId), projectStatusRuleDeleteInputSchema.parse(body)));
  }

  @Post('projects/:projectId/workflow/deliverable-slots')
  createDeliverableSlot(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.create_deliverable_slot', { projectId: idSchema.parse(projectId), slot: deliverableSlotCreateInputSchema.parse(body) });
  }

  @Post('projects/:projectId/workflow/deliverable-slots/reorder')
  @HttpCode(200)
  reorderDeliverableSlots(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.reorder_deliverable_slots', { projectId: idSchema.parse(projectId), order: deliverableSlotReorderInputSchema.parse(body) });
  }

  @Put('projects/:projectId/workflow/deliverable-slots/:slotId')
  updateDeliverableSlot(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('slotId') slotId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.update_deliverable_slot', {
      projectId: idSchema.parse(projectId), slotId: idSchema.parse(slotId), changes: deliverableSlotUpdateInputSchema.parse(body),
    });
  }

  @Post('projects/:projectId/workflow/deliverable-slots/:slotId/delete')
  @HttpCode(200)
  deleteDeliverableSlot(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('slotId') slotId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.delete_deliverable_slot', {
      projectId: idSchema.parse(projectId), slotId: idSchema.parse(slotId), delete: deliverableSlotDeleteInputSchema.parse(body),
    });
  }

  @Put('projects/:projectId/workflow/severities/:level')
  updateSeverityLevel(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('level') level: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateSeverityLevel', actor =>
      this.work.updateSeverityLevel(actor, idSchema.parse(projectId), issueSeveritySchema.parse(level), projectSeverityUpdateInputSchema.parse(body)));
  }

  @Put('projects/:projectId/workflow/kinds/:kind')
  updateKind(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('kind') kind: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateKind', actor =>
      this.work.updateKind(actor, idSchema.parse(projectId), issueKindSchema.parse(kind), projectKindUpdateInputSchema.parse(body)));
  }

  @Put('projects/:projectId/workflow/roles/:role')
  updateRole(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('role') role: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateRole', actor =>
      this.work.updateRole(actor, idSchema.parse(projectId), issueRoleSchema.parse(role), projectRoleUpdateInputSchema.parse(body)));
  }

  @Put('projects/:projectId/workflow/stages/:stage')
  updateStage(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('stage') stage: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateStage', actor =>
      this.work.updateStage(actor, idSchema.parse(projectId), issueStatusSchema.parse(stage), projectStageUpdateInputSchema.parse(body)));
  }

  @Put('projects/:projectId/workflow/priorities/:level')
  updatePriorityLevel(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('level') level: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updatePriorityLevel', actor =>
      this.work.updatePriorityLevel(actor, idSchema.parse(projectId), issuePrioritySchema.parse(level), projectPriorityUpdateInputSchema.parse(body)));
  }

  @Post('projects/:projectId/workflow/statuses')
  createStatus(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.createStatus', actor => this.work.createStatus(actor, idSchema.parse(projectId), projectStatusCreateInputSchema.parse(body)));
  }

  @Post('projects/:projectId/workflow/statuses/reorder')
  reorderStatuses(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.reorderStatuses', actor => this.work.reorderStatuses(actor, idSchema.parse(projectId), projectStatusReorderInputSchema.parse(body)));
  }

  @Put('projects/:projectId/workflow/statuses/:statusId')
  updateStatus(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('statusId') statusId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateStatus', actor =>
      this.work.updateStatus(actor, idSchema.parse(projectId), idSchema.parse(statusId), projectStatusUpdateInputSchema.parse(body)));
  }

  @Post('projects/:projectId/workflow/statuses/:statusId/archive')
  archiveStatus(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('statusId') statusId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.archiveStatus', actor =>
      this.work.archiveStatus(actor, idSchema.parse(projectId), idSchema.parse(statusId), projectStatusArchiveInputSchema.parse(body)));
  }

  @Post('projects/:projectId/workflow/statuses/:statusId/restore')
  restoreStatus(@Req() request: Request, @Param('projectId') projectId: unknown, @Param('statusId') statusId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.restoreStatus', actor =>
      this.work.restoreStatus(actor, idSchema.parse(projectId), idSchema.parse(statusId), projectStatusRestoreInputSchema.parse(body)));
  }

  @Get('projects/:projectId/people')
  listPeople(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.work.listPeople(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  @Post('projects/:projectId/people')
  addPerson(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.addPerson', actor => this.work.addPerson(actor, idSchema.parse(projectId), personInputSchema.parse(body)));
  }

  @Get('projects/:projectId/workbench')
  workbench(@Req() request: Request, @Param('projectId') projectId: unknown, @Query('focus') focus: unknown) {
    return this.work.workbench(
      this.auth.requireActor(request),
      idSchema.parse(projectId),
      workbenchFocusSchema.parse(focus ?? 'all'),
    );
  }

  @Get('projects/:projectId/capacity')
  listCapacity(@Req() request: Request, @Param('projectId') projectId: unknown, @Query('weekStart') weekStart: unknown) {
    return this.work.listCapacity(this.auth.requireActor(request), idSchema.parse(projectId), weekSchema.parse(weekStart));
  }

  @Put('projects/:projectId/capacity')
  setCapacity(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.setCapacity', actor => this.work.setCapacity(actor, idSchema.parse(projectId), capacityInputSchema.parse(body)));
  }

  @Get('me/work')
  queryPersonalWork(@Req() request: Request, @Query() query: Record<string, unknown>) {
    return this.work.queryPersonalWork(this.auth.requireActor(request), parsePersonalWorkQuery(query));
  }

  @Get('me/work/buckets')
  personalWorkBuckets(@Req() request: Request, @Query() query: Record<string, unknown>) {
    return this.work.personalWorkBuckets(this.auth.requireActor(request), parsePersonalWorkBucketsQuery(query));
  }

  @Get('me/work/summary')
  summarizePersonalWork(@Req() request: Request, @Query() query: Record<string, unknown>) {
    return this.work.summarizePersonalWork(this.auth.requireActor(request), parsePersonalWorkSummaryQuery(query));
  }

  @Get('projects/work-summaries')
  projectWorkSummaries(@Req() request: Request, @Query() query: Record<string, unknown>) {
    return this.work.projectWorkSummaries(
      this.auth.requireActor(request),
      parseProjectWorkSummariesQuery(query),
    );
  }

  @Get('projects/:projectId/issues/summary')
  summarizeIssues(
    @Req() request: Request,
    @Param('projectId') projectId: unknown,
    @Query() query: Record<string, unknown>,
  ) {
    return this.work.summarizeIssues(
      this.auth.requireActor(request),
      idSchema.parse(projectId),
      parseWorkSummaryQuery(query),
    );
  }

  @Get('projects/:projectId/code-connections')
  listCodeConnections(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.work.listCodeConnections(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  /** A read: resolves code platform addresses (repositories, PRs, commits) into cards. */
  @Post('code-links/previews')
  previewCodeLinks(@Req() request: Request, @Body() body: unknown) {
    return this.work.previewCodeLinks(this.auth.requireActor(request), body);
  }

  @Get('projects/:projectId/code-connections/instances/:instanceId/repositories')
  listProjectCodeRepositories(
    @Req() request: Request, @Param('projectId') projectId: unknown, @Param('instanceId') instanceId: unknown, @Query('q') search: unknown,
  ) {
    return this.work.listProjectCodeRepositories(
      this.auth.requireActor(request), idSchema.parse(projectId), idSchema.parse(instanceId), typeof search === 'string' ? search : '',
    );
  }

  /** A read, sent as POST because it may carry the token a new connection will use. */
  @Post('projects/:projectId/code-connections/check-candidates')
  listCodeCheckCandidates(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.work.listCodeCheckCandidates(this.auth.requireActor(request), idSchema.parse(projectId), codeCheckCandidatesSchema.parse(body));
  }

  @Post('projects/:projectId/code-connections')
  createCodeConnection(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.createCodeConnection', actor => this.work.createCodeConnection(
      actor, idSchema.parse(projectId), createCodeConnectionSchema.parse(body),
    ));
  }

  @Put('code-connections/:connectionId')
  updateCodeConnection(@Req() request: Request, @Param('connectionId') connectionId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.updateCodeConnection', actor => this.work.updateCodeConnection(
      actor, idSchema.parse(connectionId), updateCodeConnectionSchema.parse(body),
    ));
  }

  /** Public: authenticated by the platform's signature over the raw body, never by cookies. */
  @Post('hooks/code/:connectionId')
  @HttpCode(200)
  receiveCodeWebhook(@Req() request: Request & { rawBody?: Buffer }, @Param('connectionId') connectionId: unknown) {
    return this.codeWebhooks.receive(idSchema.parse(connectionId), request.rawBody, request.headers);
  }

  /** Public: one webhook per code platform instance, routed to connections by the repository the event names. */
  @Post('hooks/code/instances/:instanceId')
  @HttpCode(200)
  receiveInstanceCodeWebhook(@Req() request: Request & { rawBody?: Buffer }, @Param('instanceId') instanceId: unknown) {
    return this.codeWebhooks.receiveForInstance(idSchema.parse(instanceId), request.rawBody, request.headers);
  }

  @Get('code-connections/:connectionId/webhook')
  codeWebhook(@Req() request: Request, @Param('connectionId') connectionId: unknown) {
    return this.codeWebhooks.view(this.auth.requireActor(request), idSchema.parse(connectionId));
  }

  @Post('code-connections/:connectionId/webhook/secret')
  rotateCodeWebhookSecret(@Req() request: Request, @Param('connectionId') connectionId: unknown) {
    return this.codeWebhooks.rotateSecret(this.auth.requireActor(request), idSchema.parse(connectionId));
  }

  @Put('code-connections/:connectionId/webhook')
  updateCodeWebhook(@Req() request: Request, @Param('connectionId') connectionId: unknown, @Body() body: unknown) {
    const { autoAdvance } = z.object({ autoAdvance: z.boolean() }).strict().parse(body);
    return this.codeWebhooks.setAutoAdvance(this.auth.requireActor(request), idSchema.parse(connectionId), autoAdvance);
  }

  @Post('code-connections/:connectionId/check')
  @HttpCode(200)
  checkCodeConnection(@Req() request: Request, @Param('connectionId') connectionId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.checkCodeConnection', actor => this.work.checkCodeConnection(
      actor, idSchema.parse(connectionId), codeVersionSchema.parse(body),
    ));
  }

  @Get('projects/:projectId/issues')
  queryIssues(
    @Req() request: Request,
    @Param('projectId') projectId: unknown,
    @Query() query: Record<string, unknown>,
  ) {
    return this.work.queryIssues(this.auth.requireActor(request), idSchema.parse(projectId), parseIssueQuery(query));
  }

  @Post('projects/:projectId/issues')
  createIssue(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.create_issue', { projectId: idSchema.parse(projectId), issue: issueInputSchema.parse(body) });
  }


  @Get('issues/:issueId/code-review')
  getCodeReview(@Req() request: Request, @Param('issueId') issueId: unknown) {
    return this.work.getCodeReview(this.auth.requireActor(request), idSchema.parse(issueId));
  }

  @Get('issues/:issueId/code-review/decisions/:decisionId/evidence')
  getCodeDecisionEvidence(
    @Req() request: Request,
    @Param('issueId') issueId: unknown,
    @Param('decisionId') decisionId: unknown,
  ) {
    return this.work.getCodeDecisionEvidence(
      this.auth.requireActor(request), idSchema.parse(issueId), idSchema.parse(decisionId),
    );
  }

  @Post('issues/:issueId/code-review/links')
  linkCodePull(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.linkCodePull', actor => this.work.linkCodePull(
      actor, idSchema.parse(issueId), linkCodePullSchema.parse(body),
    ));
  }

  @Post('issues/:issueId/code-review/links/:linkId/remove')
  unlinkCodePull(
    @Req() request: Request,
    @Param('issueId') issueId: unknown,
    @Param('linkId') linkId: unknown,
    @Body() body: unknown,
  ) {
    return this.command(request, 'work.unlinkCodePull', actor => this.work.unlinkCodePull(
      actor, idSchema.parse(issueId), idSchema.parse(linkId), unlinkCodePullSchema.parse(body),
    ));
  }

  @Post('issues/:issueId/code-review/refresh')
  @HttpCode(200)
  refreshCodeReview(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.refreshCodeReview', actor => this.work.refreshCodeReview(
      actor, idSchema.parse(issueId), codeVersionSchema.parse(body),
    ));
  }

  @Post('issues/:issueId/code-review/decisions')
  decideCodeReview(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.decideCodeReview', actor => this.work.decideCodeReview(
      actor, idSchema.parse(issueId), decideCodeReviewSchema.parse(body),
    ));
  }
  @Post('issues/batch')
  @HttpCode(200)
  batchUpdateIssues(@Req() request: Request, @Body() body: unknown) {
    return this.uiCommand(request, 'work.batch_update_issues', issueBatchInputSchema.parse(body));
  }

  @Get('issues/:issueId')
  getIssue(@Req() request: Request, @Param('issueId') issueId: unknown) {
    return this.work.getIssue(this.auth.requireActor(request), idSchema.parse(issueId));
  }

  @Get('issues/:issueId/timeline')
  getIssueTimeline(@Req() request: Request, @Param('issueId') issueId: unknown) {
    return this.work.getIssueTimeline(this.auth.requireActor(request), idSchema.parse(issueId));
  }

  @Get('issues/:issueId/deliverables')
  getIssueDeliverables(@Req() request: Request, @Param('issueId') issueId: unknown) {
    return this.work.getIssueDeliverables(this.auth.requireActor(request), idSchema.parse(issueId));
  }

  @Get('issues/:issueId/activity')
  getIssueActivity(@Req() request: Request, @Param('issueId') issueId: unknown) {
    return this.work.getIssueActivity(this.auth.requireActor(request), idSchema.parse(issueId));
  }

  @Get('issues/:issueId/children')
  listIssueChildren(@Req() request: Request, @Param('issueId') issueId: unknown) {
    return this.work.listChildren(this.auth.requireActor(request), idSchema.parse(issueId));
  }

  @Post('issues/:issueId/parent')
  @HttpCode(200)
  setIssueParent(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.set_parent', { issueId: idSchema.parse(issueId), parent: setIssueParentInputSchema.parse(body) });
  }

  @Get('issues/:issueId/versions')
  listWorkItemVersions(@Req() request: Request, @Param('issueId') issueId: unknown) {
    return this.work.listWorkItemVersions(this.auth.requireActor(request), idSchema.parse(issueId));
  }

  @Put('issues/:issueId')
  updateIssue(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.update_issue', { issueId: idSchema.parse(issueId), changes: issueUpdateInputSchema.parse(body) });
  }

  @Post('issues/:issueId/workflow')
  @HttpCode(200)
  migrateIssueWorkflow(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.migrateIssueWorkflow', actor => this.work.migrateIssueWorkflow(actor, idSchema.parse(issueId), issueWorkflowMigrationInputSchema.parse(body)));
  }

  @Post('issues/:issueId/simple-assignment')
  @HttpCode(200)
  assignSimpleIssue(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.assignSimpleIssue', actor => this.work.assignSimpleIssue(actor, idSchema.parse(issueId), simpleIssueAssignmentInputSchema.parse(body)));
  }

  @Post('issues/:issueId/transition')
  transitionIssue(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.transition_issue', { issueId: idSchema.parse(issueId), transition: transitionInputSchema.parse(body) });
  }

  @Get('issues/:issueId/transitions')
  listTransitions(@Req() request: Request, @Param('issueId') issueId: unknown) {
    return this.work.listTransitions(this.auth.requireActor(request), idSchema.parse(issueId));
  }

  @Get('issues/:issueId/transition-check')
  checkTransition(@Req() request: Request, @Param('issueId') issueId: unknown, @Query('status') status: unknown, @Query('statusId') statusId: unknown) {
    return this.work.checkIssueTransition(this.auth.requireActor(request), idSchema.parse(issueId), transitionCheckQuerySchema.parse({
      ...(status === undefined || status === '' ? {} : { status }), ...(statusId === undefined || statusId === '' ? {} : { statusId }),
    }));
  }

  @Post('issues/:issueId/claim')
  claimIssue(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.claim_issue', { issueId: idSchema.parse(issueId), claim: claimIssueInputSchema.parse(body) });
  }

  @Post('issues/:issueId/send-back')
  sendBackIssue(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.send_back_issue', { issueId: idSchema.parse(issueId), sendBack: sendBackIssueInputSchema.parse(body) });
  }

  @Post('issues/:issueId/move-status')
  moveIssueStatus(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.move_issue_status', { issueId: idSchema.parse(issueId), move: moveIssueStatusInputSchema.parse(body) });
  }

  @Post('issues/:issueId/reorder')
  reorderIssue(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.reorder_issue', { issueId: idSchema.parse(issueId), place: reorderIssueInputSchema.parse(body) });
  }

  @Post('issues/:issueId/respond')
  respondToIssue(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.respondToIssue', actor => this.work.respondToIssue(actor, idSchema.parse(issueId), responseInputSchema.parse(body)));
  }

  @Post('issues/:issueId/block')
  blockIssue(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.blockIssue', actor => this.work.blockIssue(actor, idSchema.parse(issueId), blockInputSchema.parse(body)));
  }

  @Post('issues/:issueId/return')
  returnIssue(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.returnIssue', actor => this.work.returnIssue(actor, idSchema.parse(issueId), returnInputSchema.parse(body)));
  }

  @Post('issues/:issueId/reopen')
  reopenIssue(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.reopen_issue', { issueId: idSchema.parse(issueId), reopen: reopenInputSchema.parse(body) });
  }

  @Post('issues/:issueId/freeze')
  @HttpCode(200)
  freezeIssue(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.freeze_issue', { issueId: idSchema.parse(issueId), freeze: issueFreezeInputSchema.parse(body) });
  }

  @Post('issues/:issueId/unfreeze')
  @HttpCode(200)
  unfreezeIssue(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.unfreeze_issue', { issueId: idSchema.parse(issueId), unfreeze: issueUnfreezeInputSchema.parse(body) });
  }

  @Post('issues/:issueId/copy')
  copyIssue(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.copy_issue', { issueId: idSchema.parse(issueId), copy: issueCopyInputSchema.parse(body ?? {}) });
  }

  /** What moving the work item to another project would do; changes nothing. */
  @Post('issues/:issueId/move/preview')
  @HttpCode(200)
  previewIssueMove(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.work.previewIssueMove(this.auth.requireActor(request), idSchema.parse(issueId), issueMoveOptionsSchema.parse(body ?? {}));
  }

  @Post('issues/:issueId/move')
  @HttpCode(200)
  moveIssue(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.move_issue_to_project', { issueId: idSchema.parse(issueId), move: issueMoveInputSchema.parse(body) });
  }

  @Get('issues/:issueId/watch')
  getIssueWatch(@Req() request: Request, @Param('issueId') issueId: unknown) {
    return this.work.getIssueWatch(this.auth.requireActor(request), idSchema.parse(issueId));
  }

  @Put('issues/:issueId/watch')
  setIssueWatch(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    const { watching } = z.object({ watching: z.boolean() }).strict().parse(body);
    return this.uiCommand(request, watching ? 'work.watch_issue' : 'work.unwatch_issue', { issueId: idSchema.parse(issueId) });
  }

  @Put('issues/:issueId/feishu-mute')
  setIssueFeishuMute(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    const { muted } = z.object({ muted: z.boolean() }).strict().parse(body);
    return this.uiCommand(request, muted ? 'work.mute_issue_feishu' : 'work.unmute_issue_feishu', { issueId: idSchema.parse(issueId) });
  }

  @Get('issues/:issueId/nudge')
  nudgeStatus(@Req() request: Request, @Param('issueId') issueId: unknown) {
    return this.work.nudgeStatus(this.auth.requireActor(request), idSchema.parse(issueId));
  }

  @Post('issues/:issueId/nudge')
  @HttpCode(200)
  nudgeHandler(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.uiCommand(request, 'work.nudge_handler', { issueId: idSchema.parse(issueId), nudge: issueNudgeInputSchema.parse(body ?? {}) });
  }

  @Get('issues/:issueId/commitments')
  listCommitments(@Req() request: Request, @Param('issueId') issueId: unknown) {
    return this.work.listCommitments(this.auth.requireActor(request), idSchema.parse(issueId));
  }

  @Get('issues/:issueId/dependencies')
  listDependencies(@Req() request: Request, @Param('issueId') issueId: unknown) {
    return this.work.listDependencies(this.auth.requireActor(request), idSchema.parse(issueId));
  }

  @Put('issues/:issueId/dependencies')
  setDependencies(@Req() request: Request, @Param('issueId') issueId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.setDependencies', actor => this.work.setDependencies(actor, idSchema.parse(issueId), dependencySetInputSchema.parse(body)));
  }

  @Get('projects/:projectId/intakes')
  listIntakes(@Req() request: Request, @Param('projectId') projectId: unknown) {
    return this.work.listIntakes(this.auth.requireActor(request), idSchema.parse(projectId));
  }

  @Post('projects/:projectId/intakes')
  createIntake(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.createIntake', actor => this.work.createIntake(actor, idSchema.parse(projectId), intakeInputSchema.parse(body)));
  }

  @Post('intakes/:intakeId/accept')
  acceptIntake(@Req() request: Request, @Param('intakeId') intakeId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.acceptIntake', actor => this.work.acceptIntake(actor, idSchema.parse(intakeId), intakeAcceptInputSchema.parse(body)));
  }

  @Post('intakes/:intakeId/reject')
  rejectIntake(@Req() request: Request, @Param('intakeId') intakeId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.rejectIntake', actor => this.work.rejectIntake(actor, idSchema.parse(intakeId), intakeRejectInputSchema.parse(body)));
  }

  @Get('projects/:projectId/proposals')
  listProposals(@Req() request: Request, @Param('projectId') projectId: unknown, @Query() query: Record<string, unknown>) {
    return this.work.pageProposals(this.auth.requireActor(request), idSchema.parse(projectId), proposalPageQuerySchema.parse(query));
  }

  @Post('projects/:projectId/proposals')
  createProposal(@Req() request: Request, @Param('projectId') projectId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.createProposal', actor => this.work.createProposal(actor, idSchema.parse(projectId), proposalInputSchema.parse(body)));
  }

  @Post('proposals/:proposalId/approve')
  approveProposal(@Req() request: Request, @Param('proposalId') proposalId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.approveProposal', actor => this.work.approveProposal(actor, idSchema.parse(proposalId), approveInputSchema.parse(body)));
  }

  @Post('proposals/:proposalId/reject')
  rejectProposal(@Req() request: Request, @Param('proposalId') proposalId: unknown, @Body() body: unknown) {
    return this.command(request, 'work.rejectProposal', actor => this.work.rejectProposal(actor, idSchema.parse(proposalId), approveInputSchema.parse(body)));
  }

}
