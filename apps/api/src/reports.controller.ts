import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  amendReportSchema,
  type Actor,
  confirmReportSchema,
  idSchema,
  moveReportSchema,
  prepareReportSchema,
  reportCalendarQuerySchema,
  reportListQuerySchema,
  reportSettingsInputSchema,
  reportVersionSchema,
  teamReportQuerySchema,
  updateReportSchema,
} from '@yfp/contracts';
import { AccessService } from '@yfp/backend/access';
import { AuthService } from '@yfp/backend/auth';
import { ReportExportService } from '@yfp/backend/data-export';
import { ReportService } from '@yfp/backend/reports';
import type { Request, Response } from 'express';

const MINE_QUERY_KEYS: Record<string, true> = { kind: true, date: true, page: true, pageSize: true };
const TEAM_QUERY_KEYS: Record<string, true> = { teamId: true, kind: true, date: true, personId: true, status: true, page: true, pageSize: true };
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const TEAM_EXPORT_QUERY_KEYS: Record<string, true> = { teamId: true, kind: true, date: true, personId: true, status: true };
const CALENDAR_QUERY_KEYS: Record<string, true> = { view: true, teamId: true, kind: true, date: true };

function scalarQueryValue(query: Record<string, unknown>, key: string): string | undefined {
  const value = query[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new BadRequestException(`查询参数必须为单个文本值：${key}`);
  return value;
}

function requireAllowedQueryKeys(query: Record<string, unknown>, allowed: Record<string, true>): void {
  const unsupported = Object.keys(query).find(key => !allowed[key]);
  if (unsupported) throw new BadRequestException(`不支持查询参数：${unsupported}`);
}


@Controller()
export class ReportsController {
  constructor(
    private readonly auth: AuthService,
    private readonly reports: ReportService,
    private readonly access: AccessService,
  ) {}

  private command<T>(request: Request, action: string, command: (actor: Actor) => Promise<T>): Promise<T> {
    const actor = this.auth.requireActor(request);
    return this.reports.withCommand(actor, action, () => command(actor));
  }

  @Get('reports/context')
  context(@Req() request: Request) {
    return this.reports.context(this.auth.requireActor(request));
  }

  @Get('reports')
  listMine(@Req() request: Request, @Query() query: Record<string, unknown>) {
    requireAllowedQueryKeys(query, MINE_QUERY_KEYS);
    const page = scalarQueryValue(query, 'page');
    const pageSize = scalarQueryValue(query, 'pageSize');
    return this.reports.listMine(this.auth.requireActor(request), reportListQuerySchema.parse({
      kind: scalarQueryValue(query, 'kind'), date: scalarQueryValue(query, 'date'),
      page: page === undefined ? undefined : Number(page), pageSize: pageSize === undefined ? undefined : Number(pageSize),
    }));
  }

  @Get('reports/calendar')
  calendar(@Req() request: Request, @Query() query: Record<string, unknown>) {
    requireAllowedQueryKeys(query, CALENDAR_QUERY_KEYS);
    return this.reports.calendar(this.auth.requireActor(request), reportCalendarQuerySchema.parse({
      view: scalarQueryValue(query, 'view'), teamId: scalarQueryValue(query, 'teamId'), kind: scalarQueryValue(query, 'kind'), date: scalarQueryValue(query, 'date'),
    }));
  }

  @Get('reports/team')
  listTeam(@Req() request: Request, @Query() query: Record<string, unknown>) {
    requireAllowedQueryKeys(query, TEAM_QUERY_KEYS);
    const page = scalarQueryValue(query, 'page');
    const pageSize = scalarQueryValue(query, 'pageSize');
    return this.reports.listTeam(this.auth.requireActor(request), teamReportQuerySchema.parse({
      teamId: scalarQueryValue(query, 'teamId'), kind: scalarQueryValue(query, 'kind'), date: scalarQueryValue(query, 'date'),
      personId: scalarQueryValue(query, 'personId'), status: scalarQueryValue(query, 'status'),
      page: page === undefined ? undefined : Number(page), pageSize: pageSize === undefined ? undefined : Number(pageSize),
    }));
  }

  /** The team view's period (and its person/status filters, without paging) as an Excel workbook. */
  @Get('reports/team/export.xlsx')
  async exportTeam(@Req() request: Request, @Res() response: Response, @Query() query: Record<string, unknown>) {
    requireAllowedQueryKeys(query, TEAM_EXPORT_QUERY_KEYS);
    const { page: _page, pageSize: _pageSize, ...parsed } = teamReportQuerySchema.parse({
      teamId: scalarQueryValue(query, 'teamId'), kind: scalarQueryValue(query, 'kind'), date: scalarQueryValue(query, 'date'),
      personId: scalarQueryValue(query, 'personId'), status: scalarQueryValue(query, 'status'),
    });
    const { filename, content } = await new ReportExportService(this.reports, this.access).teamReportsXlsx(this.auth.requireActor(request), parsed);
    response.setHeader('Content-Type', XLSX_MIME);
    response.setHeader('Content-Disposition', `attachment; filename="reports.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    response.send(content);
  }

  @Get('reports/settings/:teamId')
  getSettings(@Req() request: Request, @Param('teamId') teamId: unknown) {
    return this.reports.getSettings(this.auth.requireActor(request), idSchema.parse(teamId));
  }

  @Put('reports/settings/:teamId')
  saveSettings(@Req() request: Request, @Param('teamId') teamId: unknown, @Body() body: unknown) {
    return this.command(request, 'reports.save-settings', actor => this.reports.saveSettings(actor, idSchema.parse(teamId), reportSettingsInputSchema.parse(body)));
  }

  @Post('reports/prepare')
  prepareDraft(@Req() request: Request, @Body() body: unknown) {
    return this.command(request, 'reports.prepare-draft', actor => this.reports.prepareDraft(actor, prepareReportSchema.parse(body)));
  }

  @Get('reports/:reportId')
  getReport(@Req() request: Request, @Param('reportId') reportId: unknown) {
    return this.reports.getReport(this.auth.requireActor(request), idSchema.parse(reportId));
  }

  @Patch('reports/:reportId/draft')
  updateDraft(@Req() request: Request, @Param('reportId') reportId: unknown, @Body() body: unknown) {
    return this.command(request, 'reports.update-draft', actor => this.reports.updateDraft(actor, idSchema.parse(reportId), updateReportSchema.parse(body)));
  }

  @Post('reports/:reportId/refresh')
  refreshEvidence(@Req() request: Request, @Param('reportId') reportId: unknown, @Body() body: unknown) {
    return this.command(request, 'reports.refresh-evidence', actor => this.reports.refreshEvidence(actor, idSchema.parse(reportId), reportVersionSchema.parse(body)));
  }

  @Post('reports/:reportId/confirm')
  confirmRevision(@Req() request: Request, @Param('reportId') reportId: unknown, @Body() body: unknown) {
    return this.command(request, 'reports.confirm-revision', actor => this.reports.confirmRevision(actor, idSchema.parse(reportId), confirmReportSchema.parse(body)));
  }

  @Post('reports/:reportId/amend')
  startAmendment(@Req() request: Request, @Param('reportId') reportId: unknown, @Body() body: unknown) {
    return this.command(request, 'reports.start-amendment', actor => this.reports.startAmendment(actor, idSchema.parse(reportId), amendReportSchema.parse(body)));
  }

  @Post('reports/:reportId/discard')
  discardDraft(@Req() request: Request, @Param('reportId') reportId: unknown, @Body() body: unknown) {
    return this.command(request, 'reports.discard-draft', actor => this.reports.discardDraft(actor, idSchema.parse(reportId), reportVersionSchema.parse(body)));
  }

  @Post('reports/:reportId/move')
  moveReport(@Req() request: Request, @Param('reportId') reportId: unknown, @Body() body: unknown) {
    return this.command(request, 'reports.move', actor => this.reports.moveReport(actor, idSchema.parse(reportId), moveReportSchema.parse(body)));
  }

  @Post('reports/:reportId/withdraw')
  withdraw(@Req() request: Request, @Param('reportId') reportId: unknown, @Body() body: unknown) {
    return this.command(request, 'reports.withdraw', actor => this.reports.withdraw(actor, idSchema.parse(reportId), amendReportSchema.parse(body)));
  }
}
