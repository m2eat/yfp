import { z } from 'zod';
import type { AssistantArtifactView, AssistantScope } from './assistant.js';
import type { ResourceRef } from './resources.js';
import type { TenantModuleAvailabilityView } from './tenant-modules.js';
import type { IssueWorkflow, WorkScenario } from './work-scenarios.js';
import { issuePrioritySchema, type IssuePriority } from './priorities.js';
import { handoffInputSchema, type ProjectStatusColor, type TransitionBlocker } from './project-statuses.js';
import { dutySchema, type Duty, type HandlerScope, type IssueRole } from './issue-roles.js';
import { issueKindSchema, issueSeveritySchema, type IssueKind, type IssueSeverity } from './issue-kinds.js';
import { issueCancellationSchema, type IssueCancelReason, type IssueFrozenView } from './issue-lifecycle.js';
export const idSchema = z.uuid();
export const dateSchema = z.iso.date();
export const dateTimeSchema = z.iso.datetime({ offset: true });
export const weekSchema = dateSchema.refine(value => new Date(`${value}T00:00:00Z`).getUTCDay() === 1, '容量窗口必须从周一开始');
const hours = z.number().finite().min(0).max(168);
const text = (max: number) => z.string().trim().max(max);
export const issueStatusSchema = z.enum(['triage', 'backlog', 'planned', 'active', 'review', 'done', 'cancelled']);
/** 1 familiar, 2 proficient, 3 expert. */
export const skillLevelSchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);
export const skillLevelsSchema = z.record(z.string().trim().min(1).max(80), skillLevelSchema);
export const weeklyHoursSchema = z.number().min(0).max(168);
export const codePlatformSchema = z.enum(['github', 'gitlab', 'gitea']);
export const codeAccountInputSchema = z.object({
  platform: codePlatformSchema,
  /** Host such as `git.example.com:8443`; a full URL is reduced to its host. Empty means github.com or gitlab.com. */
  host: z.string().trim().max(255),
  username: z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9._-]+$/, '用户名只能包含字母、数字、点、下划线和连字符'),
}).strict();
export const workCalendarInputSchema = z.object({ defaultWeeklyHours: weeklyHoursSchema }).strict();
/** What the site is called when the organization has not named it. */
export const DEFAULT_SITE_NAME = '项目管理';
/** The site's name, shown in its title, sign-in screen and sidebar; null brings back the default. */
export function siteView(siteName: string | null | undefined): SiteView {
  return siteName ? { name: siteName, custom: true } : { name: DEFAULT_SITE_NAME, custom: false };
}
export const siteSettingsInputSchema = z.object({ siteName: z.string().trim().min(1, '请填写系统名称').max(20, '系统名称最多 20 个字').nullable() }).strict();

/** Up to 10 distinct labels of up to 30 characters, trimmed. */
export const issueLabelsSchema = z.array(z.string().trim().min(1).max(30)).max(10)
  .transform(labels => [...new Set(labels)]);
/**
 * Up to 10 distinct collaborators: project members who help with the work without owning it. They watch it and see it
 * among their own work, but make no commitment and take no capacity; the assignee alone answers for delivery.
 */
export const issueCollaboratorsSchema = z.array(idSchema).max(10).transform(ids => [...new Set(ids)]);
export const issueInputSchema = z.object({
  title: text(200).min(1), body: text(12_000).default(''), acceptance: text(6_000).default(''),
  priority: issuePrioritySchema.default('medium'), kind: issueKindSchema.default('feature'),
  /** Defects only; a defect without one starts at `major`. */
  severity: issueSeveritySchema.optional(),
  estimateHours: hours.positive().nullable().default(null), targetDate: dateSchema.nullable().default(null),
  reviewerId: idSchema.nullable().default(null), testerId: idSchema.nullable().default(null),
  acceptorId: idSchema.nullable().default(null), releaserId: idSchema.nullable().default(null),
  /** With a module and no reviewer, the module's default reviewer is used. */
  moduleId: idSchema.nullable().default(null),
  milestoneId: idSchema.nullable().default(null),
  labels: issueLabelsSchema.default([]),
  collaboratorIds: issueCollaboratorsSchema.default([]),
  scenarioVersion: z.number().int().positive().default(1),
  /**
   * Where the new item starts. A manager's starts in `backlog` unless `triage` is chosen; a member's always starts in
   * `triage` (in `backlog` where the work has no triage stage), and naming another stage is refused.
   */
  stage: z.enum(['triage', 'backlog']).optional(),
  /** Makes the new item a child of this one, in the same project; a tree is at most three levels deep. */
  parentId: idSchema.nullable().default(null),
}).strict();
/** Puts an issue under another one of its project, or with `null` takes it out from under its parent. */
export const setIssueParentInputSchema = z.object({ version: z.number().int().positive(), parentId: idSchema.nullable() }).strict();
const issueUpdateFieldsSchema = z.object({
  title: text(200).min(1).optional(), body: text(12_000).optional(),
  acceptance: text(6_000).optional(), priority: issuePrioritySchema.optional(),
  kind: issueKindSchema.optional(), severity: issueSeveritySchema.optional(), estimateHours: hours.positive().nullable().optional(),
  targetDate: dateSchema.nullable().optional(), reviewerId: idSchema.nullable().optional(), testerId: idSchema.nullable().optional(),
  acceptorId: idSchema.nullable().optional(), releaserId: idSchema.nullable().optional(), moduleId: idSchema.nullable().optional(), milestoneId: idSchema.nullable().optional(),
  labels: issueLabelsSchema.optional(), collaboratorIds: issueCollaboratorsSchema.optional(),
}).strict();
export const issueUpdateInputSchema = issueUpdateFieldsSchema.extend({ version: z.number().int().positive() }).strict()
  .refine(input => Object.keys(input).length > 1, '请至少修改一个工作项字段');

/** At most this many work items in one batch from the UI; a batch the Agent prepares takes at most `ISSUE_BATCH_AGENT_LIMIT`. */
export const ISSUE_BATCH_LIMIT = 100;
export const ISSUE_BATCH_AGENT_LIMIT = 20;
const batchLabels = z.array(text(30).min(1)).min(1).max(10);
/**
 * One work item's part of a batch, at the version last read. Either an edit — fields as on a single edit, labels added
 * or taken off (the others stay), a new parent, another status of the item's stage — or a move to another stage.
 */
export const issueBatchItemSchema = z.object({
  issueId: idSchema,
  version: z.number().int().positive(),
  changes: issueUpdateFieldsSchema.optional(),
  addLabels: batchLabels.optional(),
  removeLabels: batchLabels.optional(),
  /** `null` takes the item out from under its parent. */
  parentId: idSchema.nullable().optional(),
  /** Another status of the stage the item is in. */
  statusId: idSchema.optional(),
  /** A move to another stage, checked against all its gates like a single transition. */
  transition: z.object({
    status: z.enum(['backlog', 'active', 'review', 'done', 'cancelled']),
    statusId: idSchema.optional(),
    handoff: handoffInputSchema.optional(),
    cascadeChildren: z.boolean().optional(),
    /** Required when terminating (moving to cancelled). */
    cancellation: issueCancellationSchema.optional(),
  }).strict().refine(transition => transition.status !== 'cancelled' || transition.cancellation !== undefined, { message: '终止工作项时请选择原因', path: ['cancellation'] })
    .refine(transition => transition.status === 'cancelled' || transition.cancellation === undefined, { message: '只有终止时可以填写终止原因', path: ['cancellation'] }).optional(),
}).strict()
  .refine(item => item.changes !== undefined || item.addLabels !== undefined || item.removeLabels !== undefined || item.parentId !== undefined
    || item.statusId !== undefined || item.transition !== undefined, '请至少修改一项')
  .refine(item => !item.transition || (item.changes === undefined && item.addLabels === undefined && item.removeLabels === undefined
    && item.parentId === undefined && item.statusId === undefined), '流转不能与其他修改放在同一项中')
  .refine(item => !item.changes?.labels || (item.addLabels === undefined && item.removeLabels === undefined), '整体设置标签时不能同时加减标签')
  .refine(item => !item.transition?.cascadeChildren || item.transition.status === 'cancelled', '只有取消时可以一并取消子项');
export const issueBatchInputSchema = z.object({
  items: z.array(issueBatchItemSchema).min(1).max(ISSUE_BATCH_LIMIT)
    .refine(items => new Set(items.map(item => item.issueId)).size === items.length, '同一工作项不能重复出现'),
}).strict();
export type IssueBatchItemInput = z.input<typeof issueBatchItemSchema>;
export type IssueBatchInput = z.input<typeof issueBatchInputSchema>;
const issueBaseQuerySchema = z.object({
  mode: z.enum(['project', 'personal']).default('project'),
  includeDescendants: z.boolean().default(false),
  status: z.array(issueStatusSchema).max(7).default([]), assigneeId: idSchema.optional(),
  /** Project statuses (`ProjectStatusView.id`); combined with `status` both must match. */
  statusId: z.array(idSchema).max(50).default([]),
  handlerId: idSchema.optional(),
  assignmentStatus: z.enum(['pending_ack', 'accepted', 'conflict']).optional(), overdue: z.boolean().optional(),
  kind: issueKindSchema.optional(), severity: issueSeveritySchema.optional(), priority: issuePrioritySchema.optional(), search: text(200).optional(),
  label: text(30).min(1).optional(),
  /** Work carrying any label of this label group. */
  labelGroup: text(20).min(1).optional(),
  /** Direct children of this issue. */
  parentId: idSchema.optional(),
  /** Only issues with (or without) children. */
  hasChildren: z.boolean().optional(),
  /** Who created the item. */
  creatorId: idSchema.optional(),
  moduleId: idSchema.optional(),
  milestoneId: idSchema.optional(),
  /** A date of the item within `dateFrom`–`dateTo` (inclusive, either may be open); `planned` means the planned dates overlap it. */
  dateField: z.enum(['created', 'updated', 'target', 'committed', 'planned']).optional(),
  dateFrom: dateSchema.optional(), dateTo: dateSchema.optional(),
}).strict();
export const issueQuerySchema = issueBaseQuerySchema.extend({
  schedule: z.enum(['all', 'scheduled', 'unscheduled']).default('all'),
  windowStart: dateSchema.optional(), windowEnd: dateSchema.optional(),
  /** `created`: newest first; `manual`: the project's shared manual order; `updated`: latest change first; `priority`: most urgent first; `due`: earliest due first. */
  sort: z.enum(['created', 'manual', 'updated', 'priority', 'due']).default('created'),
  /** Children right after their parent, siblings in `sort` order; an item whose parent is filtered out stands at the top level. */
  nested: z.boolean().default(false),
  page: z.number().int().positive().default(1), pageSize: z.number().int().min(1).max(100).default(50),
}).strict()
  .refine(input => (input.windowStart === undefined) === (input.windowEnd === undefined), '排期窗口必须同时提供开始和结束日期')
  .refine(input => !input.windowStart || !input.windowEnd || input.windowStart <= input.windowEnd, '排期窗口结束日期不能早于开始日期')
  .refine(input => input.schedule === 'scheduled' || (input.windowStart === undefined && input.windowEnd === undefined), '排期窗口仅适用于已排期集合')
  .refine(input => input.dateField !== undefined || (input.dateFrom === undefined && input.dateTo === undefined), '日期范围需要指定日期字段')
  .refine(input => !input.dateFrom || !input.dateTo || input.dateFrom <= input.dateTo, '日期范围的结束日期不能早于开始日期');
export const workSummaryQuerySchema = issueBaseQuerySchema;
export const projectWorkSummariesQuerySchema = z.object({
  projectIds: z.array(idSchema).min(1).max(50).refine(ids => new Set(ids).size === ids.length, '项目范围不能包含重复项目'),
}).strict();
export const personalWorkRelationSchema = z.enum(['all', 'assigned', 'created', 'reviewing', 'accepting', 'handling', 'collaborating']);
/** `handling`: open work the person handles now; `claimable`: work waiting for a claim by someone with the person's duty. */
export const personalWorkFocusSchema = z.enum(['all', 'pending', 'review', 'conflict', 'overdue', 'handling', 'claimable']);
export const personalWorkSummaryQuerySchema = z.object({
  projectId: idSchema.optional(), relation: personalWorkRelationSchema.default('all'),
  focus: personalWorkFocusSchema.default('all'), search: text(200).optional(),
}).strict();
export const personalWorkQuerySchema = personalWorkSummaryQuerySchema.extend({
  status: z.array(issueStatusSchema).max(7).default([]),
  sort: z.enum(['updated', 'schedule']).default('updated'),
  page: z.number().int().positive().default(1), pageSize: z.number().int().min(1).max(100).default(20),
}).strict();
/**
 * 我的工作 buckets, in the order an item is tried: its due date (the earlier of the committed due date, as a local date,
 * and the target date) before today, today, later this week (through Sunday), later still, or no due date at all.
 */
export const personalWorkBuckets = ['overdue', 'today', 'this_week', 'later', 'unscheduled'] as const;
export const personalWorkBucketSchema = z.enum(personalWorkBuckets);
export const personalWorkBucketLabels: Record<(typeof personalWorkBuckets)[number], string> = {
  overdue: '已延期', today: '今天', this_week: '本周', later: '之后', unscheduled: '未排期',
};
export const personalWorkBucketsQuerySchema = z.object({
  projectId: idSchema.optional(), search: text(200).optional(),
  /** Only the items of this bucket; the counts still cover every bucket. */
  bucket: personalWorkBucketSchema.optional(),
  limit: z.number().int().min(1).max(500).default(200),
}).strict();
export const capacityInputSchema = z.object({
  personId: idSchema, weekStart: weekSchema, grossHours: hours,
  unavailableHours: hours, fixedHours: hours, bufferHours: hours,
  expectedVersion: z.number().int().positive().nullable(),
}).strict();
export const projectCandidatesQuerySchema = z.object({
  duty: dutySchema.optional(),
  weekStart: weekSchema.optional(),
  /** Rank candidates for this work item (module, labels, wording, estimate, priority). */
  issueId: idSchema.optional(),
}).strict();
export const proposalInputSchema = z.object({
  issueId: idSchema, personId: idSchema, weekStart: weekSchema, hours: hours.positive(),
  dueAt: dateTimeSchema, plannedStart: dateSchema.nullable().default(null), plannedEnd: dateSchema.nullable().default(null),
  /** Why this person and week; optional. */
  rationale: text(4000).default(''),
}).strict().refine(input => !input.plannedStart || !input.plannedEnd || input.plannedStart <= input.plannedEnd, '计划结束日期不能早于开始日期');
export const approveInputSchema = z.object({ version: z.number().int().positive(), contentHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export const responseInputSchema = z.object({
  version: z.number().int().positive(), response: z.enum(['accept', 'conflict']), note: text(2000),
}).strict().refine(value => value.response !== 'conflict' || value.note.length > 0, '反馈冲突时请填写原因');
export const transitionInputSchema = z.object({
  /** `backlog` only takes work out of triage. */
  version: z.number().int().positive(), status: z.enum(['backlog', 'active', 'review', 'done', 'cancelled']),
  /** A status of the target stage; without one the issue lands on the stage's first status. */
  statusId: idSchema.optional(),
  handoff: handoffInputSchema.optional(),
  /** Cancelling only: also cancel the issue's children (and theirs) that are not finished yet. */
  cascadeChildren: z.boolean().optional(),
  /** Terminating (moving to cancelled) only, and then required: why, recorded in the status history. */
  cancellation: issueCancellationSchema.optional(),
}).strict().refine(input => !input.cascadeChildren || input.status === 'cancelled', '只有取消时可以一并取消子项')
  .refine(input => input.status !== 'cancelled' || input.cancellation !== undefined, { message: '终止工作项时请选择原因', path: ['cancellation'] })
  .refine(input => input.status === 'cancelled' || input.cancellation === undefined, { message: '只有终止时可以填写终止原因', path: ['cancellation'] });
export const blockInputSchema = z.object({ version: z.number().int().positive(), reason: text(2000).nullable() }).strict();
/** Returns reviewed work to the active stage, to `statusId` when given. */
export const returnInputSchema = z.object({
  version: z.number().int().positive(), reason: text(2000).min(1), statusId: idSchema.optional(),
  /** The reason is the note; only the handler and entry fields are taken from here. */
  handoff: handoffInputSchema.omit({ note: true }).optional(),
}).strict();
/** Reopens finished work into the backlog stage, to `statusId` when given. */
export const reopenInputSchema = z.object({ version: z.number().int().positive(), reason: text(2000).min(1), statusId: idSchema.optional() }).strict();
export const dependencySetInputSchema = z.object({
  version: z.number().int().positive(),
  dependencies: z.array(z.object({ dependsOnIssueId: idSchema, kind: z.enum(['blocks', 'relates']) }).strict()).max(100),
}).strict();
export const intakeInputSchema = z.object({
  title: text(200).min(1), body: text(8000).default(''), requestedDate: dateSchema.nullable().default(null),
}).strict();
export const intakeAcceptInputSchema = z.object({
  version: z.number().int().positive(), issue: issueInputSchema,
}).strict();
export const intakeRejectInputSchema = z.object({ version: z.number().int().positive(), reason: text(2000).min(1) }).strict();
export const personInputSchema = z.object({
  name: text(100).min(1), jobTitle: text(100), skills: z.array(text(80).min(1)).max(30),
  responsibilities: text(2000), openId: z.string().trim().min(1).max(200).regex(/^ou_[A-Za-z0-9_-]+$/, '请输入飞书应用范围内的 open_id'),
}).strict();
export const projectStatusSchema = z.enum(['planning', 'active', 'paused']);
export const projectKeySchema = z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9]{1,9}$/, '项目编号前缀须为 2–10 位大写字母或数字，并以字母开头');
const projectProfileFields = {
  key: projectKeySchema.optional(),
  status: projectStatusSchema.optional(),
  leadId: idSchema.nullable().optional(),
  startDate: z.iso.date().nullable().optional(),
  endDate: z.iso.date().nullable().optional(),
  goal: text(500).optional(),
};
const projectDatesInOrder = (input: { startDate?: string | null; endDate?: string | null }) =>
  !input.startDate || !input.endDate || input.startDate <= input.endDate;
export const projectCreateInputSchema = z.object({
  teamId: idSchema, parentId: idSchema.nullable().default(null), name: text(200).min(1), description: text(4000),
  ...projectProfileFields,
}).strict().refine(projectDatesInOrder, '结束日期不能早于开始日期');
/** Omitted profile fields keep their current values. */
export const projectUpdateInputSchema = z.object({
  version: z.number().int().positive(), name: text(200).min(1), description: text(4000), archived: z.boolean(), parentId: idSchema.nullable().optional(),
  ...projectProfileFields,
}).strict().refine(projectDatesInOrder, '结束日期不能早于开始日期');
export const membershipInputSchema = z.object({
  personId: idSchema, role: z.enum(['manager', 'member']), expectedVersion: z.number().int().positive().nullable(),
  includeDescendants: z.boolean().optional(), duties: z.array(dutySchema).max(6).optional(),
  responsibleModules: text(1000).optional(), acceptingWork: z.boolean().optional(), validUntil: dateTimeSchema.nullable().optional(),
  /** Why the sole organization admin grants themselves project access; required then, recorded in the audit. */
  selfGrantReason: text(300).optional(),
}).strict().refine(input => input.role === 'manager' || input.includeDescendants !== true, '只有项目管理员可以获得子项目管理范围');
export const adminPersonCreateInputSchema = personInputSchema.extend({ isAdmin: z.boolean() }).strict();
export const adminPersonUpdateInputSchema = z.object({
  version: z.number().int().positive(), name: text(100).min(1), jobTitle: text(100),
  skills: z.array(text(80).min(1)).max(30), responsibilities: text(2000),
  isAdmin: z.boolean(), active: z.boolean(), acknowledgeOutstanding: z.boolean(),
  skillLevels: skillLevelsSchema.optional(),
  /** Omitted keeps the current value; `null` falls back to the organization default. */
  weeklyHours: weeklyHoursSchema.nullable().optional(),
  /** Omitted keeps the current value; `null` clears it. Archived entries can be kept but not newly chosen. */
  positionId: idSchema.nullable().optional(),
  gradeId: idSchema.nullable().optional(),
  /** Omitted keeps the current manager; `directory` follows the Feishu leader again. */
  manager: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('directory') }).strict(),
    z.object({ mode: z.literal('manual'), personId: idSchema.nullable() }).strict(),
  ]).optional(),
}).strict();
export const profileUpdateInputSchema = z.object({
  version: z.number().int().positive(), name: text(100).min(1), jobTitle: text(100),
  skills: z.array(text(80).min(1)).max(30), responsibilities: text(2000),
  skillLevels: skillLevelsSchema.optional(),
  defaultPage: z.enum(['agent', 'home', 'projects', 'tasks']),
  /** Show the count of work waiting on the person beside 我的工作; left out, it stays as it was. */
  workBadge: z.boolean().optional(),
}).strict();
export const positionInputSchema = z.object({
  name: text(60).min(1), description: text(500), defaultDuties: z.array(dutySchema).max(6),
  skills: z.array(text(80).min(1)).max(30), sortOrder: z.number().int().min(0).max(10_000),
}).strict();
export const positionUpdateInputSchema = positionInputSchema.extend({ version: z.number().int().positive(), archived: z.boolean() }).strict();
export const gradeInputSchema = z.object({
  name: text(40).min(1), rank: z.number().int().min(0).max(1000), description: text(500),
}).strict();
export const gradeUpdateInputSchema = gradeInputSchema.extend({ version: z.number().int().positive(), archived: z.boolean() }).strict();
export const teamInputSchema = z.object({
  name: text(200).min(1), leaderId: idSchema.nullable().optional(), departmentId: idSchema.nullable().optional(),
}).strict();
export const teamUpdateInputSchema = teamInputSchema.extend({ version: z.number().int().positive() }).strict();
export const workbenchFocusSchema = z.enum(['all', 'pending', 'conflict', 'review', 'overdue']);

export type Actor = { tenantId: string; personId: string };
export type IssueInput = z.input<typeof issueInputSchema>;
export type CapacityInput = z.input<typeof capacityInputSchema>;
export type IssueUpdateInput = z.input<typeof issueUpdateInputSchema>;
export type SetIssueParentInput = z.input<typeof setIssueParentInputSchema>;
export type IssueQuery = z.output<typeof issueQuerySchema>;
export type WorkSummaryQuery = z.output<typeof workSummaryQuerySchema>;
export type ProjectWorkSummariesQuery = z.output<typeof projectWorkSummariesQuerySchema>;
export type ProjectCandidatesQuery = z.output<typeof projectCandidatesQuerySchema>;
export type ProposalInput = z.input<typeof proposalInputSchema>;
export type ApproveInput = z.input<typeof approveInputSchema>;
export type ResponseInput = z.input<typeof responseInputSchema>;
export type TransitionInput = z.input<typeof transitionInputSchema>;
export type BlockInput = z.input<typeof blockInputSchema>;
export type ReturnInput = z.input<typeof returnInputSchema>;
export type ReopenInput = z.input<typeof reopenInputSchema>;
export type DependencySetInput = z.input<typeof dependencySetInputSchema>;
export type IntakeInput = z.input<typeof intakeInputSchema>;
export type IntakeAcceptInput = z.input<typeof intakeAcceptInputSchema>;
export type IntakeRejectInput = z.input<typeof intakeRejectInputSchema>;
export type PersonInput = z.input<typeof personInputSchema>;
export type ProjectCreateInput = z.input<typeof projectCreateInputSchema>;
export type ProjectUpdateInput = z.input<typeof projectUpdateInputSchema>;
export type MembershipInput = z.input<typeof membershipInputSchema>;
export type AdminPersonCreateInput = z.input<typeof adminPersonCreateInputSchema>;
export type AdminPersonUpdateInput = z.input<typeof adminPersonUpdateInputSchema>;
export type ProfileUpdateInput = z.input<typeof profileUpdateInputSchema>;
export type TeamInput = z.input<typeof teamInputSchema>;
export type TeamUpdateInput = z.input<typeof teamUpdateInputSchema>;
export type WorkbenchFocus = z.output<typeof workbenchFocusSchema>;
export type SkillLevel = z.infer<typeof skillLevelSchema>;
export type PersonView = {
  id: string; name: string; jobTitle: string; skills: string[]; skillLevels: Record<string, SkillLevel>;
  responsibilities: string; active: boolean;
};
/** Organization profile of a colleague the viewer may see. */
export type PersonProfileView = {
  id: string; name: string; jobTitle: string; active: boolean;
  departmentId: string | null; departmentName: string | null;
  positionId: string | null; positionName: string | null;
  gradeId: string | null; gradeName: string | null; gradeRank: number | null;
  managerId: string | null; managerName: string | null;
  skills: string[]; skillLevels: Record<string, SkillLevel>;
};
export type ReportingChainView = {
  person: PersonProfileView;
  /** Direct manager first, up to the top; stops at people the viewer may not see or at a cycle. */
  managers: PersonProfileView[];
  directReports: PersonProfileView[];
};
export const directoryPeopleQuerySchema = z.object({
  query: z.string().trim().max(100).optional(),
  position: z.string().trim().max(60).optional(),
  skill: z.string().trim().max(80).optional(),
  department: z.string().trim().max(200).optional(),
  minSkillLevel: skillLevelSchema.optional(),
  includeInactive: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(),
}).strict();
export type DirectoryPeopleQuery = z.input<typeof directoryPeopleQuerySchema>;
/** Notification kinds a person can mute for Feishu; the in-app inbox always keeps them. */
export const notificationKindLabels = {
  assignment_pending: '待我确认的安排',
  issue_review_pending: '待我审核',
  issue_blocked: '工作项被阻塞',
  issue_returned: '工作项被退回',
  code_checks_failed: '关联代码检查失败',
  automation_notice: '自动化提醒',
  automation_admin: '管理员停用、恢复或转交我的自动化',
  issue_message: '同事就工作项发来的消息',
  issue_urgent: '工作项被标为紧急',
  issue_handed_off: '移交给我的工作项',
  issue_claimable: '等待我所在职责认领的工作项',
  issue_watch_status: '我关注的工作项状态变化',
  issue_watch_comment: '我关注的工作项有新评论',
  issue_nudge: '同事催办我处理的工作项',
  issue_collaborator_added: '我被加为协作人的工作项',
  issue_moved: '我关注的工作项被移到其他项目',
} as const;
const hhmm = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, '时间格式为 HH:MM');
export const notificationPreferencesInputSchema = z.object({
  version: z.number().int().nonnegative(),
  feishuEnabled: z.boolean(),
  quietHours: z.object({ start: hhmm, end: hhmm }).strict().refine(window => window.start !== window.end, '开始与结束时间不能相同').nullable(),
  mutedKinds: z.array(z.string().min(1).max(100)).max(50),
}).strict();
export type NotificationPreferencesInput = z.input<typeof notificationPreferencesInputSchema>;
export type NotificationPreferencesView = Omit<z.output<typeof notificationPreferencesInputSchema>, 'version'> & { version: number; timezone: string };
export type CodePlatform = z.infer<typeof codePlatformSchema>;
export type CodeAccountInput = z.input<typeof codeAccountInputSchema>;
export type CodeAccountView = { id: string; platform: CodePlatform; host: string; username: string; createdAt: string };
export type WorkCalendarView = { defaultWeeklyHours: number };
export type WorkCalendarInput = z.input<typeof workCalendarInputSchema>;
export type SiteSettingsInput = z.input<typeof siteSettingsInputSchema>;
/** `custom` is false while the default name is shown. */
export type SiteView = { name: string; custom: boolean };
export type ProjectStatus = z.infer<typeof projectStatusSchema>;
export const projectModuleInputSchema = z.object({
  name: text(60).min(1), description: text(500).default(''),
  ownerId: idSchema.nullable().default(null), reviewerId: idSchema.nullable().default(null),
  repoPaths: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
}).strict();
export const projectModuleUpdateInputSchema = projectModuleInputSchema.extend({
  version: z.number().int().positive(), archived: z.boolean().default(false),
}).strict();
export const milestoneInputSchema = z.object({
  name: text(80).min(1), description: text(1000).default(''), dueDate: dateSchema,
}).strict();
export const milestoneUpdateInputSchema = milestoneInputSchema.extend({
  version: z.number().int().positive(), status: z.enum(['open', 'done', 'cancelled']),
}).strict();
export type MilestoneInput = z.input<typeof milestoneInputSchema>;
export type MilestoneUpdateInput = z.input<typeof milestoneUpdateInputSchema>;
/** `risk`: overdue when past due with open work; at_risk when due within 7 days and under 80% done. */
export type MilestoneView = {
  id: string; projectId: string; name: string; description: string; dueDate: string; status: 'open' | 'done' | 'cancelled';
  rowVersion: number; totalIssues: number; doneIssues: number; openIssues: number;
  risk: 'on_track' | 'at_risk' | 'overdue' | 'closed';
};
export type ProjectModuleInput = z.input<typeof projectModuleInputSchema>;
export type ProjectModuleUpdateInput = z.input<typeof projectModuleUpdateInputSchema>;
export type ProjectModuleView = {
  id: string; projectId: string; name: string; description: string;
  ownerId: string | null; ownerName: string | null; reviewerId: string | null; reviewerName: string | null;
  repoPaths: string[]; archived: boolean; rowVersion: number; openIssueCount: number;
};
/** Lifecycle and ownership; `archived` (已结项) overrides `status`. */
export type ProjectProfileView = {
  /** Work-item prefix, e.g. `PAY` for `PAY-12`. */
  key: string;
  status: ProjectStatus; leadId: string | null; leadName: string | null; startDate: string | null; endDate: string | null; goal: string;
  /** Who may hold the project's work-item roles; see `HandlerScope`. */
  handlerScope: HandlerScope;
};
export type ProjectView = ProjectProfileView & {
  id: string; teamId: string; parentId: string | null; name: string; description: string; archived: boolean; rowVersion: number;
  role: 'manager' | 'member'; membershipVersion: number; includeDescendants: boolean;
  scenario: WorkScenario;
};
export type ProjectAncestorView = { id: string; parentId: string | null; name: string; archived: boolean };
export type TeamView = {
  id: string; name: string; rowVersion: number;
  leaderId: string | null; leaderName: string | null; departmentId: string | null; departmentName: string | null;
};
export type ProjectRecordView = ProjectProfileView & {
  id: string; teamId: string; parentId: string | null; name: string; description: string; archived: boolean; rowVersion: number;
  role: 'manager' | 'member' | null; membershipVersion: number | null; includeDescendants: boolean | null;
  scenario: WorkScenario;
};
export type ProjectTreeNode = ProjectRecordView & { children: ProjectTreeNode[] };
export type ProjectMemberView = PersonView & {
  role: 'manager' | 'member'; membershipVersion: number; includeDescendants: boolean; duties: Duty[];
  responsibleModules: string; acceptingWork: boolean; validUntil: string | null;
};
export type AdminPersonView = PersonView & {
  isAdmin: boolean; rowVersion: number; openId: string | null; outstandingIssueCount: number;
  departmentId: string | null; departmentName: string | null;
  positionId: string | null; positionName: string | null; gradeId: string | null; gradeName: string | null;
  weeklyHours: number | null;
  managerId: string | null; managerName: string | null; managerSource: 'directory' | 'manual' | null;
};
export type PositionView = {
  id: string; name: string; description: string; defaultDuties: Array<z.infer<typeof dutySchema>>; skills: string[];
  sortOrder: number; archived: boolean; rowVersion: number; memberCount: number;
};
export type GradeView = {
  id: string; name: string; rank: number; description: string; archived: boolean; rowVersion: number; memberCount: number;
};
export type PositionInput = z.input<typeof positionInputSchema>;
export type PositionUpdateInput = z.input<typeof positionUpdateInputSchema>;
export type GradeInput = z.input<typeof gradeInputSchema>;
export type GradeUpdateInput = z.input<typeof gradeUpdateInputSchema>;
export type DepartmentView = {
  id: string; name: string; parentId: string | null; leaderId: string | null; leaderName: string | null;
  memberCount: number; active: boolean;
};
export type ProfileSettingsView = {
  person: PersonView; rowVersion: number; defaultPage: 'agent' | 'home' | 'projects' | 'tasks'; workBadge: boolean;
};
export type DirectoryPage = { items: AdminPersonView[]; total: number };
export type WorkContextView = {
  projects: ProjectView[];
  projectAncestors: ProjectAncestorView[];
};
export type SessionView = {
  person: PersonView; tenant: { id: string; name: string; timezone: string };
  isAdmin: boolean;
  /** The organization's only active admin: the one admin who may grant themselves project access (with a reason). */
  soleAdmin: boolean;
  preferences: { defaultPage: 'agent' | 'home' | 'projects' | 'tasks'; workBadge: boolean };
  csrfToken: string; integrations: { feishu: boolean; model: boolean };
  /** Cross-cutting capabilities from the person's roles; business data access is checked per resource. */
  capabilities: import('./access.js').AccessCapability[];
  /** The person's effective Agent policy, so entry points can follow it; the server enforces it regardless. */
  agent: {
    enabled: boolean; scopes: import('./access.js').AgentScopeKind[]; modelIds: string[]; blockedReason: string | null;
  };
  modules: TenantModuleAvailabilityView;
  site: SiteView;
};
export type CapacityView = {
  person: PersonView; weekStart: string; grossHours: number | null; unavailableHours: number | null;
  fixedHours: number | null; bufferHours: number | null; availableHours: number | null;
  allocatedHours: number; remainingHours: number | null; version: number | null;
  updatedAt: string | null; known: boolean;
  /** Weekly hours to prefill when no capacity is recorded: the person's own value or the organization default. */
  defaultGrossHours: number;
};
export type ProjectCandidateIneligibilityReason =
  | 'person_inactive'
  | 'membership_expired'
  | 'not_accepting_work'
  | 'duty_not_assigned';
export type ProjectCandidateView = {
  person: PersonView;
  membership: {
    role: 'manager' | 'member';
    duties: Duty[];
    responsibleModules: string;
    acceptingWork: boolean;
    validUntil: string | null;
  };
  capacity: CapacityView;
  /** Whether to suggest the person for the duty asked about; only `reasons` decide it. A manager may still name someone paused. */
  eligible: boolean;
  reasons: ProjectCandidateIneligibilityReason[];
  /** Worth saying but not in the way: in an open project, not holding the duty asked about. */
  hints: ProjectCandidateIneligibilityReason[];
  profile: { positionName: string | null; gradeName: string | null; gradeRank: number | null; openAssigned: number };
  /** How well the person fits; higher is better. Candidates come eligible first, then by score. */
  fit: { score: number; reasons: string[] };
};
export type IssueStatus = z.infer<typeof issueStatusSchema>;
export type AssignmentStatus = 'pending_ack' | 'accepted' | 'conflict';
export type WorkItemVersionView = {
  id: string; issueId: string; version: number; title: string; body: string; acceptance: string;
  createdBy: string; approvedBy: string | null; approvedAt: string | null; createdAt: string; wasCurrent: boolean;
};
export type DependencySummary = { id: string; title: string; status: IssueStatus; kind: 'blocks' | 'relates' };
/** How one item of a batch went: changed (with the item as it is now), or left as it was and why. */
export type IssueBatchItemResult =
  | { issueId: string; ok: true; issue: IssueView }
  | { issueId: string; ok: false; error: { code: string; message: string; blockers?: TransitionBlocker[] } };
/** Each item of a batch on its own: the ones that failed stay as they were, the others are changed. */
export type IssueBatchResult = { items: IssueBatchItemResult[]; succeeded: number; failed: number };

export type IssueView = {
  /** `number` is per project; `key` is the display key such as `PAY-12`. */
  number: number; key: string; moduleId: string | null; milestoneId: string | null; labels: string[];
  id: string; projectId: string; teamId: string; title: string; body: string; acceptance: string;
  ownerId: string | null; priority: IssuePriority; kind: IssueKind; estimateHours: number | null; targetDate: string | null;
  reviewerId: string | null; testerId: string | null; acceptorId: string | null; releaserId: string | null; status: IssueStatus; assigneeId: string | null; assignee: PersonView | null;
  /** People helping with the work beside the assignee; they own nothing, so no commitment or capacity is theirs. */
  collaboratorIds: string[]; collaborators: PersonView[];
  /** The project's status and how the project names and colors it and the priority. */
  statusId: string; statusName: string; statusColor: ProjectStatusColor; priorityLabel: string; priorityColor: ProjectStatusColor;
  kindLabel: string; kindColor: ProjectStatusColor;
  /** Defects only, with the project's name and color for the level. */
  severity: IssueSeverity | null; severityLabel: string | null; severityColor: ProjectStatusColor | null;
  /** Who handles the issue in its current status; with a handler role but nobody in it, the issue awaits a claim. */
  handlerRole: IssueRole | null; handlerId: string | null; handler: PersonView | null; awaitingClaim: boolean;
  /** How many times the issue was sent back, returns from review included. */
  sendBackCount: number;
  assignmentStatus: AssignmentStatus | null; proposedDueAt: string | null; committedDueAt: string | null; responseNote: string | null;
  plannedStart: string | null; plannedEnd: string | null; blockedReason: string | null; actualStartedAt: string | null; actualCompletedAt: string | null;
  dependencyIds: string[]; dependencySummaries: DependencySummary[];
  /** The issue this one is a child of. */
  parentId: string | null; parent: { id: string; key: string; title: string } | null;
  /** Direct children: how many, how many finished (done or cancelled), and their estimates added up. */
  children: IssueChildrenSummary;
  rowVersion: number; createdAt: string; updatedAt: string;
  workflow: IssueWorkflow;
  /** Frozen work is read-only except for comments and unfreezing. */
  frozen: IssueFrozenView | null;
  /** Cancelled work: why it was terminated, as recorded when it entered the stage (null reason for older cancellations). */
  cancellation: { reason: IssueCancelReason | null; note: string | null } | null;
};
export type IssueChildrenSummary = { total: number; closed: number; estimateHours: number };
export type WorkQueryView = {
  asOf: string; scope: { projectId: string; includeDescendants: boolean; mode: 'project' | 'personal' }; filters: IssueQuery;
  total: number; items: IssueView[];
};
export type WorkSummaryView = {
  asOf: string; scope: { projectId: string; includeDescendants: boolean; mode: 'project' | 'personal' };
  total: number; byStatus: Record<IssueStatus, number>; byStatusId: Record<string, number>;
  /** Defects in the set by severity. */
  bySeverity: Record<IssueSeverity, number>; pendingConfirmation: number; conflicts: number; overdue: number;
  scheduled: number; unscheduled: number; earliestPlannedStart: string | null;
};
/** Open, active and overdue work of a project, or of a project and its sub-projects together. */
export type ProjectWorkCounts = { open: number; active: number; overdue: number };
export type ProjectWorkSummariesView = {
  asOf: string;
  /**
   * `tree` is the project together with all its sub-projects (`projects` of them in all), only for viewers who may
   * manage those sub-projects and only when there are any; null otherwise.
   */
  items: Array<{ projectId: string } & ProjectWorkCounts & { tree: (ProjectWorkCounts & { projects: number }) | null }>;
};
export type WorkbenchView = {
  asOf: string; scope: 'project' | 'personal';
  counts: { open: number; pendingConfirmation: number; conflicts: number; review: number; overdue: number };
  issues: IssueView[]; pendingProposals: number;
};
export type PersonalWorkRelation = z.output<typeof personalWorkRelationSchema>;
export type PersonalWorkFocus = z.output<typeof personalWorkFocusSchema>;
export type PersonalWorkQuery = z.output<typeof personalWorkQuerySchema>;
export type PersonalWorkSummaryQuery = z.output<typeof personalWorkSummaryQuerySchema>;
export type PersonalWorkItemView = IssueView & { relations: Array<Exclude<PersonalWorkRelation, 'all'>> };
export type PersonalWorkQueryView = { asOf: string; filters: PersonalWorkQuery; total: number; items: PersonalWorkItemView[] };
export type PersonalWorkBucket = z.output<typeof personalWorkBucketSchema>;
export type PersonalWorkBucketsQuery = z.output<typeof personalWorkBucketsQuerySchema>;
/** An unfinished hard predecessor of a blocked item, with whoever handles it now (the one to nudge). */
export type PersonalWorkPredecessor = {
  id: string; key: string; title: string; projectId: string; status: IssueStatus; statusName: string;
  handlerId: string | null; handlerName: string | null;
};
export type PersonalWorkBucketItem = PersonalWorkItemView & {
  bucket: PersonalWorkBucket;
  /** The local date the bucket was taken from; null when unscheduled. */
  dueDate: string | null;
  /** An unfinished hard predecessor, or a recorded reason for being blocked. */
  blocked: boolean;
  /** The unfinished hard predecessors the person may see; `hiddenPredecessors` counts the others. */
  predecessors: PersonalWorkPredecessor[]; hiddenPredecessors: number;
};
export type PersonalWorkBucketsView = {
  asOf: string;
  /** The day and week the buckets were taken against, in `timeZone`. */
  today: string; weekEnd: string; timeZone: string;
  filters: PersonalWorkBucketsQuery;
  /** Over all of the person's open work in scope, whatever `bucket` and `limit` select. */
  counts: Record<PersonalWorkBucket, number> & { total: number; pendingConfirmation: number; handling: number; blocked: number };
  /** In bucket order, then by due date, priority and last update; at most `limit`. */
  items: PersonalWorkBucketItem[];
  /** More items matched than `limit` returned. */
  truncated: boolean;
};
export type PersonalWorkSummaryView = {
  asOf: string; total: number; byStatus: Record<IssueStatus, number>;
  counts: { open: number; pendingConfirmation: number; review: number; conflicts: number; overdue: number; handling: number; claimable: number };
};
export type ProposalContent = z.output<typeof proposalInputSchema> & {
  action: 'assign' | 'replan'; issueVersion: number;
  /** The capacity record the proposal read; null when none was current and the person's weekly hours stood in. */
  capacityVersion: number | null; capacityUsed: number;
  issueTitle: string; personName: string; capacityRemaining: number; priorAssigneeId: string | null;
  /** Whether a current capacity record backed the numbers (absent on proposals made before capacity became advisory). */
  capacityKnown?: boolean;
  /** Planned hours beyond the remaining capacity: shown to the approver, never a refusal. */
  overCapacityHours?: number;
  priorWeekStart: string | null; priorHours: number | null; priorCommittedDueAt: string | null;
};
export type ProposalView = {
  id: string; projectId: string; createdBy: string; runId: string | null;
  content: ProposalContent; contentHash: string; version: number;
  status: 'pending' | 'applied' | 'rejected'; expiresAt: string;
  approvedBy: string | null; approvedAt: string | null; executedAt: string | null; createdAt: string;
};
export type CommitmentView = {
  id: string; issueId: string; personId: string; weekStart: string; hours: number; dueAt: string;
  plannedStart: string | null; plannedEnd: string | null; state: 'pending_ack' | 'committed' | 'conflicted' | 'superseded' | 'cancelled';
  reason: string; approvedBy: string | null; acceptedAt: string | null; supersededAt: string | null; createdAt: string;
};
export type IntakeView = {
  id: string; projectId: string; title: string; body: string; requestedDate: string | null; createdBy: string;
  status: 'open' | 'accepted' | 'rejected' | 'deferred'; issueId: string | null; responseNote: string | null; rowVersion: number; createdAt: string;
};
export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
/** One tool call made during a run, in call order. */
export type AssistantRunStepView = {
  toolCallId: string; toolName: string; status: 'running' | 'succeeded' | 'failed';
  args: string | null; durationMs: number | null; startedAt: string;
};
/** The model's reasoning during a run; separate thinking passes are joined by blank lines. */
export type AssistantRunThinkingView = { text: string; durationMs: number };
export type RunView = {
  id: string; scope: AssistantScope | null; target: ResourceRef | null;
  artifacts: AssistantArtifactView[]; prompt: string; status: RunStatus; attempt: number;
  resultText: string | null; error: string | null; createdAt: string; updatedAt: string;
  steps: AssistantRunStepView[];
  /** Present on session detail runs that streamed thinking. */
  thinking?: AssistantRunThinkingView;
};
export type RunEventView = { id: number; runId: string; type: string; payload: Record<string, unknown>; createdAt: string };
export type ApiError = { error: { code: string; message: string; details?: Record<string, unknown> } };

export * from './collaboration.js';
export * from './issue-lifecycle.js';
export * from './markdown.js';
export * from './integrations.js';
export * from './assistant.js';
export * from './feishu-capabilities.js';
export * from './reports.js';
export * from './agent-management.js';
export * from './authorization.js';
export * from './module-catalog.js';
export * from './position-presets.js';
export * from './tenant-modules.js';
export * from './module-jobs.js';
export * from './stable-json.js';
export * from './external-operations.js';
export * from './resources.js';
export * from './work-scenarios.js';
export * from './work-analysis.js';
export * from './plan-baseline.js';
export * from './code-review.js';
export * from './deployment.js';
export * from './commands.js';
export * from './access.js';
export * from './automations.js';
export * from './scheduled-jobs.js';
export * from './priorities.js';
export * from './project-statuses.js';
export * from './board-preferences.js';
export * from './issue-roles.js';
export * from './issue-kinds.js';
export * from './labels.js';
export * from './status-rules.js';
export * from './flow-metrics.js';
export * from './views.js';
export * from './issue-timeline.js';
export * from './project-overview.js';
export * from './deliverables.js';
export * from './connections.js';
export * from './org-setup.js';
