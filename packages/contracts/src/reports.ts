import { z } from 'zod';

export const reportKindSchema = z.enum(['daily', 'weekly', 'monthly']);
export const reportSectionsSchema = z.object({
  progress: z.string().trim().max(6000), outcomes: z.string().trim().max(6000),
  blockers: z.string().trim().max(6000), next: z.string().trim().max(6000), changes: z.string().trim().max(6000),
}).strict();
const referenceUrl = z.string().trim().max(2048).url().refine(value => {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}, '成果链接仅支持不含账号密码的 HTTP/HTTPS 地址');
export const reportReferenceSchema = z.object({
  id: z.uuid(), kind: z.enum(['task', 'commit', 'design', 'prototype', 'document', 'link', 'attachment']),
  title: z.string().trim().min(1).max(300), url: referenceUrl.nullable(), issueId: z.uuid().nullable(),
}).strict().refine(value => value.kind === 'task' ? value.issueId !== null && value.url === null : value.url !== null && value.issueId === null,
  { message: '任务引用选择系统任务，其他成果填写链接' });
export const prepareReportSchema = z.object({ kind: reportKindSchema, date: z.iso.date() }).strict();
export const reportVersionSchema = z.object({ version: z.number().int().positive() }).strict();
export const updateReportSchema = reportVersionSchema.extend({
  sections: reportSectionsSchema, projectIds: z.array(z.uuid()).max(100), references: z.array(reportReferenceSchema).max(100),
}).strict();
export const confirmReportSchema = reportVersionSchema.extend({ contentHash: z.string().regex(/^[a-f0-9]{64}$/), confirmed: z.literal(true) }).strict();
export const amendReportSchema = reportVersionSchema.extend({ reason: z.string().trim().min(1).max(1000) }).strict();
/** Moves a report to the period containing `date`, which may not be later than the current one. */
export const moveReportSchema = reportVersionSchema.extend({ date: z.iso.date() }).strict();
export const reportListQuerySchema = z.object({
  kind: reportKindSchema.optional(), date: z.iso.date().optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(50).default(20),
}).strict();
export const teamReportQuerySchema = z.object({
  teamId: z.uuid(), kind: reportKindSchema, date: z.iso.date(), personId: z.uuid().optional(),
  status: z.enum(['submitted', 'pending', 'overdue', 'not_required']).optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(50).default(20),
}).strict();
export const reportCalendarQuerySchema = z.object({
  view: z.enum(['mine', 'team']), teamId: z.uuid().optional(), kind: reportKindSchema, date: z.iso.date(),
}).strict().refine(value => value.view !== 'team' || Boolean(value.teamId), { message: '团队日历需要指定团队' });
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const weekdays = z.array(z.number().int().min(1).max(7)).min(1).max(7);
const cycleRule = z.object({ enabled: z.boolean(), deadlineTime: clock, reminderMinutes: z.number().int().min(0).max(1440).nullable() }).strict();
export const reportPolicyRulesSchema = z.object({
  workdays: weekdays, skipDates: z.array(z.iso.date()).max(366), extraDates: z.array(z.iso.date()).max(366),
  daily: cycleRule,
  weekly: cycleRule.extend({ weekday: z.number().int().min(1).max(7) }).strict(),
  monthly: cycleRule.extend({ day: z.union([z.literal('last_workday'), z.literal('last_day'), z.number().int().min(1).max(28)]) }).strict(),
  exemptions: z.array(z.object({ personId: z.uuid(), startDate: z.iso.date(), endDate: z.iso.date() }).strict()
    .refine(value => value.startDate <= value.endDate, { message: '免填结束日期不能早于开始日期' })).max(500),
  notifyOnSubmit: z.boolean(), managerDigest: z.boolean(), feishuEnabled: z.boolean(),
}).strict();
export const reportSettingsInputSchema = z.object({
  version: z.number().int().min(0), effectiveFrom: z.iso.date(),
  memberIds: z.array(z.uuid()).max(500), managerIds: z.array(z.uuid()).max(100), rules: reportPolicyRulesSchema,
}).strict();
export const reportNudgeSchema = z.object({ kind: reportKindSchema, date: z.iso.date(), personIds: z.array(z.uuid()).min(1).max(500) }).strict();

export type ReportKind = z.infer<typeof reportKindSchema>;
export type ReportSections = z.infer<typeof reportSectionsSchema>;
export type ReportReferenceInput = z.infer<typeof reportReferenceSchema>;
export type PrepareReportInput = z.infer<typeof prepareReportSchema>;
export type UpdateReportInput = z.infer<typeof updateReportSchema>;
export type ConfirmReportInput = z.infer<typeof confirmReportSchema>;
export type AmendReportInput = z.infer<typeof amendReportSchema>;
export type MoveReportInput = z.infer<typeof moveReportSchema>;
export type ReportListQuery = z.infer<typeof reportListQuerySchema>;
export type TeamReportQuery = z.infer<typeof teamReportQuerySchema>;
export type ReportCalendarQuery = z.infer<typeof reportCalendarQuerySchema>;
export type ReportPolicyRules = z.infer<typeof reportPolicyRulesSchema>;
export type ReportSettingsInput = z.infer<typeof reportSettingsInputSchema>;
export type ReportNudgeInput = z.infer<typeof reportNudgeSchema>;
export type ReportProject = { id: string; name: string };
export type ReportPerson = { id: string; name: string };
export type ReportReference = ReportReferenceInput & {
  projectId: string | null; sourceVersion: number | null; summary: string | null; available: boolean;
};
export type ReportContent = { sections: ReportSections; projectIds: string[]; references: ReportReference[]; asOf: string; notes: string[] };
export type ReportDraftView = ReportContent & { contentHash: string; reason: string | null };
export type ReportRevisionView = ReportContent & { revision: number; contentHash: string; reason: string | null; submittedAt: string; late: boolean; confirmedBy: string };
export type ReportListItem = {
  id: string; authorId: string; authorName: string; kind: ReportKind; periodStart: string; periodEnd: string; timezone: string;
  status: 'draft' | 'submitted' | 'withdrawn'; currentRevision: number; rowVersion: number; legacy: boolean;
  hasDraft: boolean; projects: ReportProject[]; updatedAt: string; submittedAt: string | null; late: boolean;
};
export type ReportDetailView = ReportListItem & {
  draft: ReportDraftView | null; revisions: ReportRevisionView[]; canEdit: boolean; withdrawalReason: string | null;
  candidates: ReportReference[]; viewers: ReportPerson[];
};
export type ReportListView = { items: ReportListItem[]; total: number; asOf: string };
export type ReportContextView = {
  timezone: string; today: string; projects: ReportProject[];
  teams: Array<{ id: string; name: string; canRead: boolean; canConfigure: boolean }>;
  viewers: ReportPerson[]; canConfigure: boolean;
  enabled: boolean; workReferencesAvailable: boolean; feishuAvailable: boolean;
};
export type ReportPeriod = { kind: ReportKind; periodStart: string; periodEnd: string; timezone: string };
export type ReportSubmissionStatus = 'submitted' | 'draft' | 'pending' | 'overdue' | 'not_required';
export type ReportCalendarCell = ReportPeriod & {
  status: ReportSubmissionStatus; reportId: string | null; required: number; submitted: number; pending: number; overdue: number; deadlineAt: string | null;
};
export type ReportCalendarView = { view: 'mine' | 'team'; kind: ReportKind; cells: ReportCalendarCell[]; asOf: string };
export type TeamReportRow = {
  person: ReportPerson; required: boolean; status: Exclude<ReportSubmissionStatus, 'draft'>; deadlineAt: string | null;
  report: (ReportListItem & { content: ReportRevisionView }) | null;
};
export type TeamReportView = ReportPeriod & {
  teamId: string; teamName: string; rows: TeamReportRow[]; total: number; required: number; submitted: number; pending: number; overdue: number;
  asOf: string; policyVersion: number | null;
};
export type ReportSettingsView = {
  teamId: string; teamName: string; version: number; effectiveFrom: string; members: ReportPerson[]; managers: ReportPerson[];
  rules: ReportPolicyRules; canEdit: boolean; feishuReady: boolean; feishuTestedAt: string | null;
};
export type ReportNudgeResult = { queued: number; skipped: number };
export type ReportNotificationEvent = {
  type: 'reminder' | 'submitted' | 'digest' | 'nudge' | 'test'; teamId: string; kind: ReportKind; date: string;
  policyVersion: number; reportId: string | null; revision: number | null;
};
export type ReportDeliveryView = {
  id: string; person: ReportPerson; kind: string; message: string; status: string; error: string | null; createdAt: string; updatedAt: string;
};
