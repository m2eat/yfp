import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  idSchema,
  issueWorkflowSchema,
  managementModelFindingSchema,
  managementNotificationPreviewInputSchema,
  workAssistantScopeDataSchema,
  workScenarioSettingsSchema,
  type Actor,
  type ResourceRef,
  type AssistantScope,
  type AssistantSourceRef,
  type ManagementAnalysisRequest,
  type ReportDetailView,
} from '@yfp/contracts';
import type { AgentContribution } from './agent-contributions.js';
import type { AgentManagementService, ManagementProjectAuthorization } from './agent-management.js';
import type { CommandDefinition, CommandToolCall } from './commands.js';
import { DomainError } from './errors.js';

const CONTRACT_VERSION = 1;
const PROJECT_SCOPE = 'work.project';

const intakeDraftInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  requestedDate: z.iso.date().optional(),
  goal: z.string().trim().min(1).max(4_000),
  scope: z.string().trim().min(1).max(4_000),
  acceptance: z.string().trim().min(1).max(4_000),
  draftKey: idSchema.optional(),
}).strict();
const intakeLookupInputSchema = z.object({ intakeId: idSchema }).strict();
const arrangementInputSchema = z.object({
  issueId: idSchema,
  weekStart: z.iso.date(),
  hours: z.number().finite().positive().max(168).optional(),
}).strict();
const issueLookupInputSchema = z.object({ issueId: idSchema }).strict();
const reportLookupInputSchema = z.object({ reportId: idSchema }).strict();
const decisionListInputSchema = z.object({}).strict();
const actorSchema = z.object({ tenantId: z.uuid(), personId: z.uuid() }).strict();
const workScenarioSchema = workScenarioSettingsSchema.extend({
  version: z.number().int().positive(),
}).strict();
const factCoverageSchema = z.object({
  issues: z.object({ total: z.number().int().nonnegative(), loaded: z.number().int().nonnegative(), complete: z.boolean() }).strict(),
  intakes: z.object({ total: z.number().int().nonnegative(), loaded: z.number().int().nonnegative(), complete: z.boolean() }).strict(),
  reviews: z.object({ total: z.number().int().nonnegative(), loaded: z.number().int().nonnegative(), complete: z.boolean() }).strict(),
  reports: z.object({ status: z.enum(['unavailable', 'known']), reason: z.string().nullable() }).strict(),
}).strict();
const factsSummarySchema = z.object({
  asOf: z.iso.datetime(),
  coverage: factCoverageSchema,
  counts: z.object({
    openIssues: z.number().int().nonnegative(),
    overdueIssues: z.number().int().nonnegative(),
    blockedIssues: z.number().int().nonnegative(),
    unassignedIssues: z.number().int().nonnegative(),
    openIntakes: z.number().int().nonnegative(),
    reviewIssues: z.number().int().nonnegative(),
    unknownCapacity: z.number().int().nonnegative(),
    dependencyBlockedIssues: z.number().int().nonnegative(),
  }).strict(),
  externalStatus: z.object({
    reports: z.enum(['unavailable', 'known']),
    discussionEvidence: z.enum(['unavailable', 'known']),
  }).strict(),
}).strict();
const analysisRequestSchema = z.object({
  actor: actorSchema,
  policyId: idSchema,
  projectId: idSchema,
  facts: z.object({
    projectId: idSchema,
    projectVersion: z.number().int().positive(),
    scenario: workScenarioSchema,
    asOf: z.iso.datetime(),
    coverage: factCoverageSchema,
    issues: z.array(z.object({
      id: idSchema,
      version: z.number().int().positive(),
      title: z.string(),
      status: z.string(),
      priority: z.string(),
      assigneeId: idSchema.nullable(),
      workflow: issueWorkflowSchema,
      reviewerId: idSchema.nullable(),
      acceptorId: idSchema.nullable(),
      estimateHours: z.number().finite().nullable(),
      plannedStart: z.iso.date().nullable(),
      plannedEnd: z.iso.date().nullable(),
      committedDueAt: z.iso.datetime().nullable(),
      blockedReason: z.string().nullable(),
      dependencyIds: z.array(idSchema),
      dependencySummaries: z.array(z.unknown()),
    }).strict()),
    intakes: z.array(z.object({
      id: idSchema,
      version: z.number().int().positive(),
      title: z.string(),
      requestedDate: z.iso.date().nullable(),
      status: z.string(),
    }).strict()),
    capacities: z.array(z.object({
      personId: idSchema,
      weekStart: z.iso.date(),
      known: z.boolean(),
      remainingHours: z.number().finite().nullable(),
      updatedAt: z.iso.datetime().nullable(),
    }).strict()),
    summary: factsSummarySchema,
  }).strict(),
  factsFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  budgetUsd: z.number().finite().nonnegative().nullable(),
}).strict();

type ProjectAuthorization = ManagementProjectAuthorization;
type ManagementToolCall = Pick<CommandToolCall, 'actor' | 'scope' | 'checkpoint'>;
type WorkScope = z.infer<typeof workAssistantScopeDataSchema>;

const managementGuidance = [
  '项目管理工具只读取或创建待人工确认的数据：绝不创建、接受、完成、取消任务，也不自动发送通知。',
  '所有项目管理工具固定在当前项目范围内，并持续要求负责人权限；无法验证的事实必须明确说明未知。',
  '分诊输入和通知预览不代表任务已创建、已接受或通知已发送；报告行动链接只来自当前授权且已提交的报告。',
].join('\n');

function hasProjectScope(scope: AssistantScope): boolean {
  return scope.owner === 'work' && scope.type === 'project' && scope.contractVersion === CONTRACT_VERSION;
}

function requireProjectScope(scope: AssistantScope): WorkScope {
  if (!hasProjectScope(scope)) {
    throw new DomainError(403, 'MANAGEMENT_SCOPE_DENIED', '项目管理工具只能在固定项目助手范围中使用');
  }
  const parsed = workAssistantScopeDataSchema.safeParse(scope.data);
  if (!parsed.success) {
    throw new DomainError(403, 'MANAGEMENT_SCOPE_DENIED', '项目管理范围无效');
  }
  return parsed.data;
}


function projectSource(authorization: ProjectAuthorization): AssistantSourceRef {
  return {
    owner: 'work',
    type: 'project',
    id: authorization.project.id,
    contractVersion: CONTRACT_VERSION,
    data: {
      version: authorization.project.rowVersion,
      manager: true,
    },
  };
}

function issueSource(id: string, version: number | null): AssistantSourceRef {
  return {
    owner: 'work',
    type: 'issue',
    id,
    contractVersion: CONTRACT_VERSION,
    data: version === null ? {} : { version },
  };
}

function intakeArtifact(intakeId: string): ResourceRef {
  return { owner: 'work', type: 'intake', id: intakeId, contractVersion: CONTRACT_VERSION };
}

function reportSource(report: ReportDetailView): AssistantSourceRef {
  const content = report.revisions.find(revision => revision.revision === report.currentRevision);
  if (!content || report.status !== 'submitted') {
    throw new DomainError(409, 'REPORT_SOURCE_MISSING', '当前已提交报告正文不可用，不能作为助手来源');
  }
  return {
    owner: 'reports',
    type: 'report',
    id: report.id,
    contractVersion: CONTRACT_VERSION,
    data: {
      contentHash: content.contentHash,
      revision: report.currentRevision,
      referenceIds: content.references.filter(reference => reference.available).map(reference => reference.id),
    },
  };
}

async function managementAvailable(management: AgentManagementService, actor: Actor, scope: AssistantScope): Promise<boolean> {
  try {
    const project = requireProjectScope(scope);
    await management.requireManagerProject(actor, project.projectId);
    return true;
  } catch (error) {
    if (error instanceof DomainError || error instanceof z.ZodError) return false;
    throw error;
  }
}

async function requireToolProject(
  management: AgentManagementService,
  context: ManagementToolCall,
): Promise<{ data: WorkScope; authorization: ProjectAuthorization }> {
  const data = requireProjectScope(context.scope);
  await context.checkpoint();
  const authorization = await management.requireManagerProject(context.actor, data.projectId);
  return { data, authorization };
}

async function requireWritableToolProject(
  management: AgentManagementService,
  context: ManagementToolCall,
): Promise<{ data: WorkScope; authorization: ProjectAuthorization }> {
  const data = requireProjectScope(context.scope);
  await context.checkpoint();
  const authorization = await management.requireManagerProject(context.actor, data.projectId, true);
  return { data, authorization };
}

async function recordProjectSource(
  context: Pick<CommandToolCall, 'recordSources'>,
  authorization: ProjectAuthorization,
): Promise<void> {
  await context.recordSources([projectSource(authorization)]);
}

function taskRequest(actor: Actor, data: unknown): ManagementAnalysisRequest {
  const request = analysisRequestSchema.parse(data);
  if (request.actor.tenantId !== actor.tenantId || request.actor.personId !== actor.personId) {
    throw new DomainError(403, 'MANAGEMENT_ANALYSIS_ACTOR_MISMATCH', '项目管理分析请求的操作者与当前执行者不一致');
  }
  if (request.facts.projectId !== request.projectId) {
    throw new DomainError(400, 'MANAGEMENT_ANALYSIS_REQUEST_INVALID', '项目管理分析事实与项目范围不一致');
  }
  return request as ManagementAnalysisRequest;
}

function analysisPrompt(request: ManagementAnalysisRequest): string {
  return [
    '仅基于以下项目管理事实提出可执行的风险发现。不得执行任何工具、不得改变承诺、不得编造事实。',
    '只可提出当前场景启用的检查；简洁协作事项不应提出审核、工时或容量安排发现。',
    '仅返回 JSON 数组；没有发现时返回 []。',
    JSON.stringify(request.facts),
  ].join('\n');
}

function analysisSystemPrompt(): string {
  const findingSchema = JSON.stringify(z.toJSONSchema(z.array(managementModelFindingSchema)));
  return [
    '你是项目管理风险分析助手。输出只供管理服务验证后生成行动卡，不能直接修改业务数据。',
    '只分析提供的事实；不提供个人绩效判断，不杜撰链接、成员、证据或状态。',
    '严格遵守事实中的当前场景启用检查和每项 pinned workflow；简洁协作不需要审核、估算或容量安排。',
    '你的完整回复必须是符合下列 JSON Schema 的数组，不使用 Markdown 围栏。证据字段必须如实列出已知、覆盖和不可用的事实；没有发现时返回 []。',
    findingSchema,
  ].join('\n');
}

function decodedFindings(text: string): z.infer<typeof managementModelFindingSchema>[] | null {
  const json = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    const findings = z.array(managementModelFindingSchema).safeParse(JSON.parse(json));
    return findings.success ? findings.data : null;
  } catch {
    return null;
  }
}

export function createManagementAgentContribution(management: AgentManagementService): AgentContribution {
  return {
    owner: 'management',
    scopes: [],
    skills: [{
      key: 'management-guidance',
      contractVersion: CONTRACT_VERSION,
      scopes: [PROJECT_SCOPE],
      content: managementGuidance,
    }],
    // Management's reads are generated from createManagementQueries. These two stay hand-written: they save drafts
    // for the manager to act on later (an intake tied to the run and shown as its artifact, a notification preview),
    // through the management service rather than as command activities.
    tools: [
      {
        name: 'management_create_intake_draft',
        contractVersion: CONTRACT_VERSION,
        risk: 'direct',
        action: 'create_intake_draft',
        scopes: [PROJECT_SCOPE],
        description: '将负责人明确给出的目标、范围和拟议验收保存为待分诊输入；不会创建或接受任务。',
        inputSchema: intakeDraftInputSchema,
        available: (actor, scope) => managementAvailable(management, actor, scope),
        execute: async (context, input) => {
          const { data, authorization } = await requireWritableToolProject(management, context);
          const parsed = input as z.infer<typeof intakeDraftInputSchema>;
          const body = [
            `目标：${parsed.goal}`,
            `范围：${parsed.scope}`,
            `拟议验收（待负责人审核，不构成已接受任务）：${parsed.acceptance}`,
          ].join('\n\n');
          const draftKey = parsed.draftKey ?? createHash('sha256').update(JSON.stringify({
            title: parsed.title,
            requestedDate: parsed.requestedDate ?? null,
            goal: parsed.goal,
            scope: parsed.scope,
            acceptance: parsed.acceptance,
          })).digest('hex');
          const intake = await management.createAgentIntake(
            context.actor,
            data.projectId,
            { title: parsed.title, requestedDate: parsed.requestedDate ?? null, body },
            context.run,
            draftKey,
          );
          await recordProjectSource(context, authorization);
          await context.recordArtifact(intakeArtifact(intake.id));
          await context.checkpoint();
          return intake;
        },
      },
      {
        name: 'management_create_notification_preview',
        contractVersion: CONTRACT_VERSION,
        risk: 'direct',
        action: 'create_notification_preview',
        scopes: [PROJECT_SCOPE],
        description: '创建通知预览供负责人在现有页面确认；此工具不能发送通知。',
        inputSchema: managementNotificationPreviewInputSchema,
        available: (actor, scope) => managementAvailable(management, actor, scope),
        execute: async (context, input) => {
          const { authorization } = await requireWritableToolProject(management, context);
          const result = await management.createNotificationPreview(context.actor, input);
          await recordProjectSource(context, authorization);
          await context.checkpoint();
          return result;
        },
      },
    ],
    tasks: [{
      type: 'analysis',
      contractVersion: CONTRACT_VERSION,
      prepare: async (actor, data) => {
        const request = taskRequest(actor, data);
        const authorization = await management.requireManagerProject(actor, request.projectId, true);
        return {
          scope: {
            owner: 'work',
            type: 'project',
            contractVersion: CONTRACT_VERSION,
            data: { projectId: authorization.project.id, issueId: null, managerOnly: true },
          },
          title: '项目管理分析',
          prompt: analysisPrompt(request),
          systemPrompt: analysisSystemPrompt(),
        };
      },
      complete: async (actor, data, text) => {
        const request = taskRequest(actor, data);
        const findings = decodedFindings(text);
        if (!findings) return false;
        await management.applyManagementAnalysis(request, findings);
        return true;
      },
      fail: async (actor, data, tx) => {
        await management.failManagementAnalysis(taskRequest(actor, data), tx);
      },
    }],
  };
}

const projectInput = z.object({ projectId: idSchema }).strict();

/**
 * Management's reads as read commands (F1.4), each offered as a tool in the fixed project scope to its managers. The
 * tool binds the project from the scope and records the project (and what else the answer rests on) as evidence.
 */
export function createManagementQueries(management: AgentManagementService): CommandDefinition[] {
  const available = (actor: Actor, scope: AssistantScope) => managementAvailable(management, actor, scope);

  const intakeInput = projectInput.extend(intakeLookupInputSchema.shape).strict();
  const prepareIntake: CommandDefinition<z.output<typeof intakeInput>, Awaited<ReturnType<AgentManagementService['prepareIntake']>>> = {
    name: 'management.prepare_intake',
    owner: 'management',
    risk: 'read',
    input: intakeInput,
    execute: (actor, input) => management.prepareIntake(actor, input.projectId, input.intakeId),
    tool: {
      name: 'management_prepare_intake',
      action: 'prepare_intake',
      scopes: [PROJECT_SCOPE],
      description: '读取一个待分诊输入并准备待人工补全的任务草稿；不会创建或接受任务。',
      input: intakeLookupInputSchema,
      available,
      async bind(call, { intakeId }: z.output<typeof intakeLookupInputSchema>) {
        const { data, authorization } = await requireToolProject(management, call);
        return {
          input: { projectId: data.projectId, intakeId },
          finish: async result => {
            await recordProjectSource(call, authorization);
            await call.checkpoint();
            return result;
          },
        };
      },
    },
  };

  const arrangementQuery = projectInput.extend(arrangementInputSchema.shape).strict();
  const compareArrangements: CommandDefinition<z.output<typeof arrangementQuery>, Awaited<ReturnType<AgentManagementService['compareArrangements']>>> = {
    name: 'management.compare_arrangements',
    owner: 'management',
    risk: 'read',
    input: arrangementQuery,
    execute: (actor, { projectId, ...input }) => management.compareArrangements(actor, projectId, input),
    tool: {
      name: 'management_compare_arrangements',
      action: 'compare_arrangements',
      scopes: [PROJECT_SCOPE],
      description: '比较当前真实容量、资格和依赖下的安排选项；不会派单或创建提案。',
      input: arrangementInputSchema,
      available,
      async bind(call, parsed: z.output<typeof arrangementInputSchema>) {
        const { data, authorization } = await requireToolProject(management, call);
        return {
          input: { ...parsed, projectId: data.projectId },
          finish: async result => {
            await call.recordSources([projectSource(authorization), issueSource(result.issue.id, result.issue.rowVersion)]);
            await call.checkpoint();
            return result;
          },
        };
      },
    },
  };

  const issueInput = projectInput.extend(issueLookupInputSchema.shape).strict();
  const reviewAssistance: CommandDefinition<z.output<typeof issueInput>, Awaited<ReturnType<AgentManagementService['reviewAssistance']>>> = {
    name: 'management.review_assistance',
    owner: 'management',
    risk: 'read',
    input: issueInput,
    execute: (actor, input) => management.reviewAssistance(actor, input.projectId, input.issueId),
    tool: {
      name: 'management_review_assistance',
      action: 'review_assistance',
      scopes: [PROJECT_SCOPE],
      description: '读取当前验收标准和允许的讨论证据，说明不可用证据；不会批准或修改任务。',
      input: issueLookupInputSchema,
      available,
      async bind(call, { issueId }: z.output<typeof issueLookupInputSchema>) {
        const { data, authorization } = await requireToolProject(management, call);
        return {
          input: { projectId: data.projectId, issueId },
          finish: async result => {
            await call.recordSources([projectSource(authorization), issueSource(result.issue.id, result.issue.rowVersion)]);
            await call.checkpoint();
            return result;
          },
        };
      },
    },
  };

  const listDecisionItems: CommandDefinition<z.output<typeof projectInput>, Awaited<ReturnType<AgentManagementService['listActions']>>> = {
    name: 'management.list_decision_items',
    owner: 'management',
    risk: 'read',
    input: projectInput,
    execute: (actor, input) => management.listActions(actor, input.projectId),
    tool: {
      name: 'management_list_decision_items',
      action: 'list_decision_items',
      scopes: [PROJECT_SCOPE],
      description: '读取当前项目待处理事项及其来源、状态和关闭历史摘要；不会处置、批准或关闭事项。',
      input: decisionListInputSchema,
      available,
      async bind(call) {
        const { data, authorization } = await requireToolProject(management, call);
        return {
          input: { projectId: data.projectId },
          finish: async items => {
            await recordProjectSource(call, authorization);
            await call.checkpoint();
            return { projectId: data.projectId, items };
          },
        };
      },
    },
  };

  const reportInput = projectInput.extend(reportLookupInputSchema.shape).strict();
  const reportToActions: CommandDefinition<z.output<typeof reportInput>, Awaited<ReturnType<AgentManagementService['reportToActions']>>> = {
    name: 'management.report_to_actions',
    owner: 'management',
    risk: 'read',
    input: reportInput,
    execute: (actor, input) => management.reportToActions(actor, input.projectId, input.reportId),
    tool: {
      name: 'management_report_to_actions',
      action: 'report_to_actions',
      scopes: [PROJECT_SCOPE],
      description: '从当前有权且已提交的报告提取已验证的项目行动链接；不会创建任务。',
      input: reportLookupInputSchema,
      available,
      async bind(call, { reportId }: z.output<typeof reportLookupInputSchema>) {
        const { data, authorization } = await requireToolProject(management, call);
        return {
          input: { projectId: data.projectId, reportId },
          finish: async result => {
            const sources: AssistantSourceRef[] = [projectSource(authorization)];
            if (result.available) {
              sources.push(reportSource(await management.getReport(call.actor, reportId)));
              sources.push(...result.actions.map(action => issueSource(action.issueId, action.sourceVersion)));
            }
            await call.recordSources(sources);
            await call.checkpoint();
            return result;
          },
        };
      },
    },
  };

  return [prepareIntake, compareArrangements, reviewAssistance, listDecisionItems, reportToActions];
}
