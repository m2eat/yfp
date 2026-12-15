import { z } from 'zod';
import {
  dutySchema,
  issueKindSchema,
  issueSeveritySchema,
  handoffInputSchema,
  ISSUE_BATCH_AGENT_LIMIT,
  personalWorkBucketSchema,
  personalWorkFocusSchema,
  personalWorkRelationSchema,
  idSchema,
  issueCancellationSchema,
  issuePrioritySchema,
  personalAssistantScopeDataSchema,
  proposalInputSchema,
  reportsAssistantScopeDataSchema,
  workAssistantScopeDataSchema,
  type Actor,
  type WorkScenario,
  type ResourceRef,
  type AssistantScope,
  type AssistantSourceRef,
  type IssueView,
} from '@yfp/contracts';
import type { CommandToolActivity, CommandToolCall } from './commands.js';
import { DomainError } from './errors.js';
import type { WorkService } from './work.js';

/**
 * What work's tools share, whether generated from commands or still written by hand: the fixed scopes, the checks
 * that a call stays inside them, the evidence a call records, and the inputs the model fills in.
 */

export const CONTRACT_VERSION = 1;
export const PERSONAL_SCOPE = 'identity.personal';
export const PROJECT_SCOPE = 'work.project';
export const TEAM_SCOPE = 'reports.team';
export const MAX_READ_ITEMS = 50;

/** The parts of a tool call the scope checks and evidence need; the Agent's tool context has them too. */
export type WorkToolCall = Pick<CommandToolCall, 'actor' | 'scope' | 'checkpoint' | 'recordSources'>;

/** Status names or ids of the project, each matched to one status; an unknown name is refused so the filter never silently widens. */
export async function resolveStatusIds(work: WorkService, actor: Actor, projectId: string, statuses: string[]): Promise<string[]> {
  const known = await work.listStatuses(actor, projectId);
  return statuses.map(value => {
    const match = known.find(status => status.id === value) ?? known.find(status => status.name.toLocaleLowerCase() === value.toLocaleLowerCase());
    if (!match) throw new DomainError(404, 'STATUS_NOT_FOUND', `项目中没有名为「${value}」的状态`);
    return match.id;
  });
}

export const emptyInputSchema = z.object({}).strict();
export const personalWorkToolInputSchema = z.object({
  relation: personalWorkRelationSchema.optional(),
  focus: personalWorkFocusSchema.optional().describe('handling：当前由用户处理的未结束工作（待我处理）；claimable：等待认领、可由用户认领的工作'),
  status: z.array(z.enum(['triage', 'backlog', 'planned', 'active', 'review', 'done', 'cancelled'])).max(7).optional(),
  page: z.number().int().positive().optional(),
  bucket: personalWorkBucketSchema.optional().describe('只看一个桶的未结束工作：overdue 已延期、today 今天、this_week 本周、later 之后、unscheduled 未排期；给出时忽略 relation、focus、status 与 page'),
}).strict();
export const capacityToolInputSchema = z.object({ weekStart: z.iso.date() }).strict();
export const projectCandidateToolInputSchema = z.object({
  duty: dutySchema.optional(),
  weekStart: z.iso.date().optional(),
  issueId: idSchema.optional().describe('为该工作项排序候选人：模块负责人、技能与熟练度、岗位、容量、职级与当前负载'),
}).strict();
export const flowMetricsToolInputSchema = z.object({
  weeks: z.number().int().min(1).max(26).optional().describe('统计最近几周，默认 4'),
}).strict();
export const issueVersionToolInputSchema = z.object({
  issueId: idSchema,
  version: z.number().int().positive().describe('最近读取到的工作项 version'),
}).strict();
export const sendBackToolInputSchema = issueVersionToolInputSchema.extend({
  reason: z.string().trim().min(1).max(2_000).describe('打回原因，会通知收到工作的人'),
}).strict();
const agentHandoffSchema = handoffInputSchema.describe(
  '移交信息：目标状态的处理人（work_get_transitions 中 handoff.mustChoose 为 true 时必填，项目按可担任角色限定时须设为可担任该角色；暂停接单的人只有项目管理员能指定；可用 work_list_project_candidates 按 duty 推荐）、附言、各项必填信息（按名称填写）',
);
export const ownIssueUpdateInputSchema = z.object({
  issueId: idSchema,
  version: z.number().int().positive(),
  status: z.enum(['backlog', 'active', 'review', 'done']).describe('目标阶段；backlog：完成分诊，仅项目管理员'),
  statusId: idSchema.optional().describe('目标阶段中的具体状态（来自 work_get_workflow）；不填则进入该阶段排第一的状态'),
  handoff: agentHandoffSchema.optional(),
}).strict();
export const moveIssueStatusToolInputSchema = z.object({
  issueId: idSchema,
  version: z.number().int().positive().describe('最近读取到的工作项 version'),
  statusId: idSchema.describe('同一阶段中的另一个启用状态（来自 work_get_workflow）'),
  note: z.string().trim().min(1).max(2_000).optional().describe('记入状态历史的说明，如“已提测”'),
  handoff: agentHandoffSchema.optional(),
}).strict();
const agentIssueFieldsSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().max(12_000).optional(),
  acceptance: z.string().max(6_000).optional(),
  priority: issuePrioritySchema.optional(),
  kind: issueKindSchema.optional().describe('feature 需求、task 任务、bug 缺陷'),
  severity: issueSeveritySchema.optional().describe('仅缺陷：blocker 致命、critical 严重、major 一般（默认）、minor 轻微；描述影响，与优先级无关'),
  estimateHours: z.number().positive().max(168).nullable().optional(),
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  moduleId: idSchema.nullable().optional().describe('所属模块（来自 work_list_modules）；创建时未指定评审人则使用模块默认评审人'),
  milestoneId: idSchema.nullable().optional().describe('所属里程碑（来自 work_list_milestones，须未关闭）'),
  labels: z.array(z.string().trim().min(1).max(30)).max(10).optional().describe('标签，最多 10 个，修改时整体替换；请优先使用 work_list_labels 中的标签，项目不允许随手新增时只能用库中启用的标签'),
  reviewerId: idSchema.nullable().optional().describe('评审人，须是项目的有效成员；项目按可担任角色限定时还须设为可担任评审（可用 work_list_project_candidates 按 duty 查找）'),
  testerId: idSchema.nullable().optional().describe('测试人，项目按可担任角色限定时须设为可担任测试'),
  acceptorId: idSchema.nullable().optional().describe('验收人，项目按可担任角色限定时须设为可担任验收'),
  releaserId: idSchema.nullable().optional().describe('发布人，项目按可担任角色限定时须设为可担任发布'),
  collaboratorIds: z.array(idSchema).max(10).optional().describe('协作人，最多 10 人，修改时整体替换；须是本项目在职成员，不需要设为可担任某个角色。协作人只协助，不承担交付承诺，负责人仍只有一位'),
}).strict();
const stageFieldSchema = z.enum(['triage', 'backlog']).optional().describe('进入的阶段：triage 待分诊、backlog 待规划。项目管理员默认待规划；成员新建的一律进入待分诊（项目不经过待分诊时为待规划），不要为成员填写');
export const createIssueToolInputSchema = agentIssueFieldsSchema.extend({
  stage: stageFieldSchema,
  parentId: idSchema.nullable().optional().describe('父项'),
}).strict();
export const splitIssueToolInputSchema = z.object({
  parentId: idSchema,
  items: z.array(z.object({
    title: z.string().trim().min(1).max(200), body: z.string().max(12_000).optional(), acceptance: z.string().max(6_000).optional(),
    kind: issueKindSchema.optional(), priority: issuePrioritySchema.optional(), estimateHours: z.number().positive().max(168).nullable().optional(),
  }).strict()).min(1).max(20),
}).strict();
export const setParentToolInputSchema = z.object({
  issueId: idSchema,
  version: z.number().int().positive().describe('最近读取到的工作项 version'),
  parentId: idSchema.nullable(),
}).strict();
export const updateIssueToolInputSchema = agentIssueFieldsSchema.partial().extend({
  issueId: idSchema,
  version: z.number().int().positive(),
}).strict();
export const assignSimpleIssueToolInputSchema = z.object({
  issueId: idSchema,
  version: z.number().int().positive(),
  personId: idSchema,
  reason: z.string().trim().min(1).max(2_000),
}).strict();
const batchLabelsSchema = z.array(z.string().trim().min(1).max(30)).min(1).max(10);
const agentCancellationSchema = issueCancellationSchema.describe(
  '终止原因：duplicate 重复、wont_do 不做、cannot_reproduce 无法复现、superseded 被替代、other 其他（other 时 note 必填）；note 为说明，记入状态历史',
);
export const batchUpdateIssuesToolInputSchema = z.object({
  items: z.array(agentIssueFieldsSchema.partial().extend({
    issueId: idSchema,
    version: z.number().int().positive().describe('最近读取到的工作项 version'),
    addLabels: batchLabelsSchema.optional().describe('给工作项加上的标签，原有标签保留；不要与 labels 同时使用'),
    removeLabels: batchLabelsSchema.optional().describe('从工作项去掉的标签，其他标签保留'),
    parentId: idSchema.nullable().optional().describe('挂到同一项目的这个父项下；null 表示从父项下移出'),
    statusId: idSchema.optional().describe('同一阶段中的另一个状态（来自 work_get_workflow）'),
    transition: z.object({
      status: z.enum(['backlog', 'active', 'review', 'done', 'cancelled']).describe('目标阶段'),
      statusId: idSchema.optional().describe('目标阶段中的具体状态；不填则进入该阶段排第一的状态'),
      handoff: agentHandoffSchema.optional(),
      cancellation: agentCancellationSchema.optional().describe('status 为 cancelled（终止）时必填：终止原因'),
    }).strict().optional().describe('流转到另一个阶段；不能与本项的其他修改同时使用。逐项检查门禁，未满足的项保持原状'),
  }).strict()).min(1).max(ISSUE_BATCH_AGENT_LIMIT),
}).strict();
export const terminateIssueToolInputSchema = issueVersionToolInputSchema.extend({
  cancellation: agentCancellationSchema,
  statusId: idSchema.optional().describe('已取消阶段中的具体状态（来自 work_get_workflow）；不填则进入排第一的状态'),
  cascadeChildren: z.boolean().optional().describe('同时终止其未结束的子项（各子项记为“其他”，说明随父项终止）'),
}).strict();
export const restoreIssueToolInputSchema = issueVersionToolInputSchema.extend({
  reason: z.string().trim().min(1).max(2_000).describe('恢复的原因，记入状态历史'),
}).strict();
export const freezeIssueToolInputSchema = issueVersionToolInputSchema.extend({
  reason: z.string().trim().min(1).max(500).describe('冻结原因，会显示在工作项上'),
}).strict();
export const copyIssueToolInputSchema = z.object({
  issueId: idSchema,
  title: z.string().trim().min(1).max(200).optional().describe('副本标题；不填则为原标题加“（副本）”'),
  includeChildren: z.boolean().optional().describe('同时复制未取消的子项，保持层级'),
}).strict();
export const moveIssueToolInputSchema = z.object({
  issueId: idSchema,
  targetProjectId: idSchema.describe('目标项目（来自 work_list_projects 等）；须是用户能建单的另一个项目'),
  kind: issueKindSchema.optional().describe('同时改成的类型，例如把需求或缺陷转成任务；目标项目停用了原类型时必填'),
  statusId: idSchema.optional().describe('移入后的状态（目标项目移入阶段中的状态）；不填则用同名状态，没有同名就用该阶段第一个'),
  moduleId: idSchema.nullable().optional().describe('目标项目的模块；不填则清空'),
  milestoneId: idSchema.nullable().optional().describe('目标项目的里程碑；不填则清空'),
}).strict();
export const watchIssueToolInputSchema = z.object({
  issueId: idSchema,
  watching: z.boolean().describe('true 关注，false 取消关注'),
}).strict();
export const nudgeHandlerToolInputSchema = z.object({
  issueId: idSchema,
  message: z.string().trim().max(200).optional().describe('附给处理人的一句话，简短、礼貌、说清需要什么'),
}).strict();
export const commentIssueToolInputSchema = z.object({
  issueId: idSchema,
  markdown: z.string().trim().min(1).max(20_000),
}).strict();
export const scopedIssueQueryInputSchema = z.object({
  page: z.number().int().positive().default(1),
  status: z.array(z.enum(['triage', 'backlog', 'planned', 'active', 'review', 'done', 'cancelled'])).max(7).default([]).describe('按阶段过滤'),
  statuses: z.array(z.string().trim().min(1).max(60)).max(20).default([]).describe('按项目状态过滤：状态名称或 ID（来自 work_get_workflow）'),
  includeDescendants: z.boolean().default(false),
  mine: z.boolean().optional().describe('只看当前用户负责的工作项'),
  label: z.string().trim().min(1).max(30).optional().describe('只看带此标签的工作项'),
  handlerId: idSchema.optional().describe('只看当前处理人是此人的工作项'),
  severity: issueSeveritySchema.optional().describe('只看此严重程度的缺陷'),
  parentId: idSchema.optional().describe('只看它的直接子项'),
  hasChildren: z.boolean().optional(),
}).strict();
export const setDependenciesToolInputSchema = z.object({
  issueId: idSchema,
  version: z.number().int().positive().describe('最近读取到的工作项 version'),
  dependencies: z.array(z.object({
    dependsOnIssueId: idSchema, kind: z.enum(['blocks', 'relates']).describe('blocks：必须等它完成；relates：仅相关'),
  }).strict()).max(20).describe('完整的依赖列表，会替换现有依赖'),
}).strict();
export const messagePeopleToolInputSchema = z.object({
  issueId: idSchema,
  personIds: z.array(idSchema).min(1).max(20).describe('项目成员的 personId'),
  message: z.string().trim().min(1).max(500),
}).strict();
export const codeReviewToolInputSchema = z.object({ issueId: idSchema }).strict();
export const codeLinkToolInputSchema = z.object({ urls: z.array(z.url().max(2048)).min(1).max(8) }).strict();
export const listAttachmentsToolInputSchema = z.object({ issueId: idSchema }).strict();
export const readAttachmentToolInputSchema = z.object({
  issueId: idSchema,
  attachmentId: idSchema.describe('来自 work_list_attachments 的附件 ID'),
}).strict();
export const analysisToolInputSchema = z.object({
  weekStart: z.iso.date().describe('统计周的周一'),
  metric: z.enum(['all', 'open', 'overdue', 'targetRisk', 'pendingConfirmation', 'conflicts', 'review', 'blocked', 'stale', 'completed']).optional()
    .describe('列出哪一类工作项：overdue 逾期、targetRisk 目标日期风险、blocked 阻塞、stale 长期未更新等'),
}).strict();
export const assignmentContextInputSchema = z.object({ projectId: idSchema, weekStart: z.iso.date() }).strict();
export const assignmentProposalInputSchema = proposalInputSchema.extend({ projectId: idSchema }).strict();
export const saveProposalInputSchema = z.union([proposalInputSchema, assignmentProposalInputSchema]);
export const projectSourceDataSchema = z.object({
  version: z.number().int().positive().optional(),
  manager: z.boolean().optional(),
  writable: z.boolean().optional(),
}).strict();
export const issueSourceDataSchema = z.object({ version: z.number().int().positive().optional() }).strict();

export type WorkScope = z.infer<typeof workAssistantScopeDataSchema>;
type ReportsScope = z.infer<typeof reportsAssistantScopeDataSchema>;
type ProjectEvidence = { id: string; rowVersion: number };
type IssueEvidence = { id: string; projectId: string; rowVersion: number };
type ProjectScenarioEvidence = { id: string; scenario: WorkScenario };
type ProjectSourceRequirements = { manager?: boolean; writable?: boolean };
export type ProjectAuthorization = {
  project: { id: string; teamId: string; name: string; description: string; rowVersion: number };
  membership: { role: 'manager' | 'member' };
};

export function isScope(scope: AssistantScope, owner: string, type: string): boolean {
  return scope.owner === owner && scope.type === type && scope.contractVersion === CONTRACT_VERSION;
}

export function requirePersonalScope(scope: AssistantScope): void {
  if (!isScope(scope, 'identity', 'personal') || !personalAssistantScopeDataSchema.safeParse(scope.data).success) {
    throw new DomainError(403, 'WORK_SCOPE_DENIED', '个人工作工具只能在当前认证用户的个人助手范围中使用');
  }
}

export function requireProjectScope(scope: AssistantScope): WorkScope {
  if (!isScope(scope, 'work', 'project')) {
    throw new DomainError(403, 'WORK_SCOPE_DENIED', '项目工作工具只能在固定项目助手范围中使用');
  }
  const parsed = workAssistantScopeDataSchema.safeParse(scope.data);
  if (!parsed.success) throw new DomainError(403, 'WORK_SCOPE_DENIED', '项目工作范围无效');
  return parsed.data;
}

export function requireReportsScope(scope: AssistantScope): ReportsScope {
  if (!isScope(scope, 'reports', 'team')) {
    throw new DomainError(403, 'REPORT_ASSIGNMENT_SCOPE_DENIED', '派工工具只能在固定团队报告分析范围中使用');
  }
  const parsed = reportsAssistantScopeDataSchema.safeParse(scope.data);
  if (!parsed.success) throw new DomainError(403, 'REPORT_ASSIGNMENT_SCOPE_DENIED', '团队报告分析范围无效');
  return parsed.data;
}

export function workResourceRef(type: 'project' | 'proposal' | 'intake', id: string): ResourceRef {
  return { owner: 'work', type, id, contractVersion: CONTRACT_VERSION };
}

export function projectSource(project: ProjectEvidence, requirements?: ProjectSourceRequirements): AssistantSourceRef {
  return {
    ...workResourceRef('project', project.id),
    data: {
      version: project.rowVersion,
      ...(requirements?.manager ? { manager: true } : {}),
      ...(requirements?.writable ? { writable: true } : {}),
    },
  };
}

export function issueSource(issue: Pick<IssueEvidence, 'id' | 'rowVersion'>): AssistantSourceRef {
  return {
    owner: 'work',
    type: 'issue',
    id: issue.id,
    contractVersion: CONTRACT_VERSION,
    data: { version: issue.rowVersion },
  };
}

export function requireWorkResourceRef(ref: ResourceRef, types: readonly string[]): void {
  if (ref.owner !== 'work' || ref.contractVersion !== CONTRACT_VERSION || !types.includes(ref.type) || !idSchema.safeParse(ref.id).success) {
    throw new DomainError(403, 'ASSISTANT_SOURCE_DENIED', '未知的工作来源、工件或版本不可用');
  }
}

export async function projectAvailable(work: WorkService, actor: Actor, scope: AssistantScope, manager: boolean): Promise<boolean> {
  try {
    const data = requireProjectScope(scope);
    await work.requireWritableProject(actor, data.projectId, manager || data.managerOnly === true);
    return true;
  } catch (error) {
    if (error instanceof DomainError || error instanceof z.ZodError) return false;
    throw error;
  }
}

export async function ownIssueAvailable(work: WorkService, actor: Actor, scope: AssistantScope): Promise<boolean> {
  try {
    const data = requireProjectScope(scope);
    // Members move their own work; managers use it to finish triage.
    await work.requireWritableProject(actor, data.projectId, data.managerOnly === true);
    return true;
  } catch (error) {
    if (error instanceof DomainError || error instanceof z.ZodError) return false;
    throw error;
  }
}

export async function assignmentAvailable(work: WorkService, actor: Actor, scope: AssistantScope): Promise<boolean> {
  try {
    const data = requireReportsScope(scope);
    return (await work.listProjects(actor)).some(project => (
      project.teamId === data.teamId && !project.archived && project.role === 'manager'
    ));
  } catch (error) {
    if (error instanceof DomainError || error instanceof z.ZodError) return false;
    throw error;
  }
}

export async function requireToolProject(
  work: WorkService,
  context: WorkToolCall,
  manager: boolean,
): Promise<{ data: WorkScope; authorization: ProjectAuthorization }> {
  const data = requireProjectScope(context.scope);
  await context.checkpoint();
  const authorization = await work.requireWritableProject(context.actor, data.projectId, manager || data.managerOnly === true);
  return { data, authorization };
}

export async function requireAssignmentProject(
  work: WorkService,
  context: WorkToolCall,
  projectId: string,
): Promise<{ scope: ReportsScope; authorization: ProjectAuthorization }> {
  const scope = requireReportsScope(context.scope);
  await context.checkpoint();
  const authorization = await work.requireWritableProject(context.actor, projectId, true);
  if (authorization.project.teamId !== scope.teamId) {
    throw new DomainError(403, 'REPORT_ASSIGNMENT_SCOPE_DENIED', '只能为当前团队中实际有管理权限的项目准备派工提案');
  }
  return { scope, authorization };
}

export async function recordIssueResults(
  context: WorkToolCall,
  work: WorkService,
  issues: readonly IssueEvidence[],
  requirements: ProjectSourceRequirements,
): Promise<ProjectScenarioEvidence[]> {
  if (issues.length === 0) return [];
  const projectIds = new Set(issues.map(issue => issue.projectId));
  const projects = (await work.listProjects(context.actor)).filter(project => projectIds.has(project.id));
  const sources = [
    ...projects.map(project => projectSource(project, requirements)),
    ...issues.map(issueSource),
  ];
  await context.recordSources(sources);
  return projects;
}

export async function resolveProjectScope(work: WorkService, actor: Actor, inputData: unknown) {
  const parsed = workAssistantScopeDataSchema.parse(inputData);
  const issueId = parsed.issueId ?? null;
  const managerOnly = parsed.managerOnly ?? false;
  const authorization = await work.requireWritableProject(actor, parsed.projectId, managerOnly);
  const sources: AssistantSourceRef[] = [projectSource(authorization.project, { manager: managerOnly })];
  if (issueId) {
    const issue = await work.getIssue(actor, issueId);
    if (issue.projectId !== authorization.project.id) {
      throw new DomainError(409, 'assistant_scope_mismatch', '工作项不属于所选项目范围');
    }
    sources.push(issueSource(issue));
  }
  return {
    scope: {
      owner: 'work',
      type: 'project',
      contractVersion: CONTRACT_VERSION,
      data: { projectId: authorization.project.id, issueId, managerOnly },
    },
    target: workResourceRef('project', authorization.project.id),
    sources,
  };
}


export async function requireScopedIssue(work: WorkService, context: Pick<WorkToolCall, 'actor'>, projectId: string, issueId: string) {
  const issue = await work.getIssue(context.actor, issueId);
  if (issue.projectId !== projectId) throw new DomainError(409, 'assistant_scope_mismatch', '工作项不属于本次固定会话范围');
  return issue;
}

export function issueResourceRef(issueId: string): ResourceRef {
  return { owner: 'work', type: 'issue', id: issueId, contractVersion: CONTRACT_VERSION };
}

/** Fixed project, items in it, then the run's target: the checks every project write tool makes before its command. */
export async function bindProjectWrite(work: WorkService, call: WorkToolCall & Pick<CommandToolCall, 'bindTarget'>, manager: boolean, issueIds: ReadonlyArray<string | null | undefined> = []) {
  const scoped = await requireToolProject(work, call, manager);
  for (const issueId of issueIds) if (issueId) await requireScopedIssue(work, call, scoped.data.projectId, issueId);
  await call.bindTarget(workResourceRef('project', scoped.data.projectId));
  return scoped;
}

/** Answers with the changed item and its activity, recording the item (and its project) as evidence. */
export function issueAnswer(work: WorkService, call: WorkToolCall, requirements: ProjectSourceRequirements) {
  return async (issue: IssueView, activity: CommandToolActivity | null) => {
    await recordIssueResults(call, work, [issue], requirements);
    return { ...issue, activity };
  };
}

/** Records the fixed project as evidence after a project read, then answers with the result as is. */
export function projectReadAnswer(call: WorkToolCall, project: ProjectEvidence, requirements: ProjectSourceRequirements = {}) {
  return async <O>(result: O): Promise<O> => {
    await call.recordSources([projectSource(project, requirements)]);
    await call.checkpoint();
    return result;
  };
}
