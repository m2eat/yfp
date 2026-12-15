import { z } from 'zod';
import {
  idSchema,
  issueStatusSchema,
  personalAssistantScopeDataSchema,
  type Actor,
  type AssistantScope,
  type IssueStatus,
} from '@yfp/contracts';
import type { CommandDefinition } from './commands.js';
import { DomainError } from './errors.js';
import { summarizeIssueTimeline } from './issue-timeline.js';
import { bucketOf, calendarFor, dueDateOf } from './personal-work-buckets.js';
import type { WorkService } from './work.js';
import {
  analysisToolInputSchema,
  assignmentAvailable,
  assignmentContextInputSchema,
  capacityToolInputSchema,
  codeLinkToolInputSchema,
  codeReviewToolInputSchema,
  emptyInputSchema,
  flowMetricsToolInputSchema,
  isScope,
  MAX_READ_ITEMS,
  PERSONAL_SCOPE,
  personalWorkToolInputSchema,
  PROJECT_SCOPE,
  projectAvailable,
  projectCandidateToolInputSchema,
  projectReadAnswer,
  projectSource,
  recordIssueResults,
  requireAssignmentProject,
  requirePersonalScope,
  requireReportsScope,
  requireScopedIssue,
  requireToolProject,
  resolveStatusIds,
  scopedIssueQueryInputSchema,
  TEAM_SCOPE,
} from './work-tools.js';

/**
 * Work's queries as read commands (F1.4): what the Agent and other channels read about work, each offered as a tool.
 * A query takes explicit ids and reads with the actor's own access; its tool binds those ids from the fixed scope and
 * records what the answer rests on.
 */

const projectInput = z.object({ projectId: idSchema }).strict();
const issueInput = projectInput.extend({ issueId: idSchema }).strict();

const personalAvailable = async (scope: AssistantScope) => isScope(scope, 'identity', 'personal') && personalAssistantScopeDataSchema.safeParse(scope.data).success;

/** A read of the fixed project, by tool input `{}`, answered as is with the project recorded as evidence. */
function projectRead<O>(work: WorkService, spec: {
  command: string; tool: string; action: string; description: string;
  /** Records the project with the scope's manager-only requirement rather than as a plain read. */
  scopeManager?: boolean;
  read(projectId: string, actor: Actor): Promise<O>;
}): CommandDefinition<z.output<typeof projectInput>, O> {
  return {
    name: spec.command,
    owner: 'work',
    risk: 'read',
    input: projectInput,
    execute: (actor, input) => spec.read(input.projectId, actor),
    tool: {
      name: spec.tool,
      action: spec.action,
      scopes: [PROJECT_SCOPE],
      description: spec.description,
      input: emptyInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, false),
      async bind(call) {
        const { data, authorization } = await requireToolProject(work, call, false);
        const manager = spec.scopeManager ? data.managerOnly === true : false;
        return { input: { projectId: data.projectId }, finish: projectReadAnswer(call, authorization.project, { manager }) };
      },
    },
  };
}

export function createWorkQueries(work: WorkService): CommandDefinition[] {
  const personalSummary: CommandDefinition<Record<string, never>, {
    summary: Awaited<ReturnType<WorkService['summarizePersonalWork']>>; projects: Awaited<ReturnType<WorkService['listProjects']>>;
  }> = {
    name: 'work.get_personal_summary',
    owner: 'work',
    risk: 'read',
    input: emptyInputSchema,
    async execute(actor) {
      const [summary, projects] = await Promise.all([work.summarizePersonalWork(actor, {}), work.listProjects(actor)]);
      return { summary, projects };
    },
    tool: {
      name: 'work_get_personal_summary',
      action: 'read_personal_summary',
      scopes: [PERSONAL_SCOPE],
      description: '读取当前认证用户在全部获权且未归档项目中的个人工作汇总（含待我处理、待认领计数）；不读取其他人的个人工作。',
      available: async (_actor, scope) => personalAvailable(scope),
      async bind(call) {
        requirePersonalScope(call.scope);
        await call.checkpoint();
        return {
          input: {},
          finish: async ({ summary, projects }) => {
            await call.recordSources(projects.filter(project => !project.archived).map(project => projectSource(project)));
            await call.checkpoint();
            return {
              ...summary,
              projectScenarios: projects.filter(project => !project.archived).slice(0, MAX_READ_ITEMS).map(project => ({ projectId: project.id, scenario: project.scenario })),
            };
          },
        };
      },
    },
  };

  type PersonalWork =
    | { bucket: Awaited<ReturnType<WorkService['personalWorkBuckets']>> }
    | { page: Awaited<ReturnType<WorkService['queryPersonalWork']>>; buckets: Awaited<ReturnType<WorkService['personalWorkBuckets']>> };
  const personalWork: CommandDefinition<z.output<typeof personalWorkToolInputSchema>, PersonalWork> = {
    name: 'work.list_personal_work',
    owner: 'work',
    risk: 'read',
    input: personalWorkToolInputSchema,
    async execute(actor, { bucket, ...parsed }) {
      if (bucket) return { bucket: await work.personalWorkBuckets(actor, { bucket, limit: MAX_READ_ITEMS }) };
      const [page, buckets] = await Promise.all([
        work.queryPersonalWork(actor, { ...parsed, page: parsed.page ?? 1, pageSize: MAX_READ_ITEMS }),
        work.personalWorkBuckets(actor, { limit: 1 }),
      ]);
      return { page, buckets };
    },
    tool: {
      name: 'work_list_personal_work',
      action: 'list_personal_work',
      scopes: [PERSONAL_SCOPE],
      description: '分页读取当前认证用户在全部获权且未归档项目中的相关工作，包含负责人、评审、验收、当前处理人、排期和承诺安排；focus 为 handling 时只看待用户处理的工作，为 claimable 时看等待用户认领的工作。每项带 bucket（已延期/今天/本周/之后/未排期，按承诺截止或目标日期在组织时区计算）、dueDate 和 blocked；buckets 为全部未结束工作在各桶的数量。给出 bucket 时只返回该桶的未结束工作，并附被阻塞项的前序工作项及其处理人。',
      available: async (_actor, scope) => personalAvailable(scope),
      async bind(call, input) {
        requirePersonalScope(call.scope);
        await call.checkpoint();
        return {
          input,
          finish: async read => {
            if ('bucket' in read) {
              const result = read.bucket;
              const projects = await recordIssueResults(call, work, result.items, {});
              await call.checkpoint();
              return {
                today: result.today, weekEnd: result.weekEnd, timeZone: result.timeZone, buckets: result.counts, truncated: result.truncated,
                items: result.items,
                projectScenarios: projects.map(project => ({ projectId: project.id, scenario: project.scenario })),
              };
            }
            const { page: result, buckets } = read;
            const projects = await recordIssueResults(call, work, result.items, {});
            await call.checkpoint();
            const calendar = calendarFor(buckets.today, buckets.timeZone);
            const open = (status: string) => status !== 'done' && status !== 'cancelled';
            return {
              ...result,
              today: buckets.today, weekEnd: buckets.weekEnd, timeZone: buckets.timeZone, buckets: buckets.counts,
              items: result.items.map(item => {
                const dueDate = dueDateOf(item, calendar.timeZone);
                return {
                  ...item,
                  // Finished work has no bucket.
                  bucket: open(item.status) ? bucketOf(dueDate, calendar) : null,
                  dueDate,
                  blocked: open(item.status) && (Boolean(item.blockedReason) || item.dependencySummaries.some(dependency => dependency.kind === 'blocks' && dependency.status !== 'done')),
                };
              }),
              projectScenarios: projects.map(project => ({ projectId: project.id, scenario: project.scenario })),
            };
          },
        };
      },
    },
  };

  const scopedResourceInput = projectInput.extend({ issueId: idSchema.nullable() }).strict();
  const scopedResource: CommandDefinition<z.output<typeof scopedResourceInput>, {
    scenario: Awaited<ReturnType<WorkService['getScenario']>>;
    issue: { issue: Awaited<ReturnType<WorkService['getIssue']>>; timeline: Awaited<ReturnType<WorkService['getIssueTimeline']>> } | null;
  }> = {
    name: 'work.get_scoped_resource',
    owner: 'work',
    risk: 'read',
    input: scopedResourceInput,
    async execute(actor, input) {
      const scenario = await work.getScenario(actor, input.projectId);
      if (!input.issueId) return { scenario, issue: null };
      const issue = await work.getIssue(actor, input.issueId);
      if (issue.projectId !== input.projectId) {
        throw new DomainError(409, 'assistant_scope_mismatch', '工作项不属于本次固定会话范围');
      }
      return { scenario, issue: { issue, timeline: await work.getIssueTimeline(actor, issue.id) } };
    },
    tool: {
      name: 'work_get_scoped_resource',
      action: 'read_scoped_resource',
      scopes: [PROJECT_SCOPE],
      description: '读取本次固定范围中明确引用的项目或工作项，并返回当前授权版本。',
      input: emptyInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, false),
      async bind(call) {
        const { data, authorization } = await requireToolProject(work, call, false);
        return {
          input: { projectId: authorization.project.id, issueId: data.issueId ?? null },
          finish: async ({ scenario, issue: found }) => {
            if (found) {
              const { issue, timeline } = found;
              await recordIssueResults(call, work, [issue], { manager: data.managerOnly === true });
              await call.checkpoint();
              return {
                kind: 'issue', id: issue.id, projectId: issue.projectId, version: issue.rowVersion, title: issue.title, body: issue.body,
                acceptance: issue.acceptance, status: issue.status, workflow: issue.workflow, scenario, timeline: summarizeIssueTimeline(timeline),
              };
            }
            await call.recordSources([projectSource(authorization.project, { manager: data.managerOnly === true })]);
            await call.checkpoint();
            return {
              kind: 'project', id: authorization.project.id, version: authorization.project.rowVersion,
              title: authorization.project.name, description: authorization.project.description, scenario,
            };
          },
        };
      },
    },
  };

  const getIssue: CommandDefinition<z.output<typeof issueInput>, {
    issue: Awaited<ReturnType<WorkService['getIssue']>>;
    timeline: Awaited<ReturnType<WorkService['getIssueTimeline']>>;
    deliverables: Awaited<ReturnType<WorkService['getIssueDeliverables']>>;
  }> = {
    name: 'work.get_issue',
    owner: 'work',
    risk: 'read',
    input: issueInput,
    async execute(actor, input) {
      const issue = await requireScopedIssue(work, { actor }, input.projectId, input.issueId);
      const [timeline, deliverables] = await Promise.all([work.getIssueTimeline(actor, input.issueId), work.getIssueDeliverables(actor, input.issueId)]);
      return { issue, timeline, deliverables };
    },
    tool: {
      name: 'work_get_issue',
      action: 'read_issue',
      scopes: [PROJECT_SCOPE],
      description: '读取当前固定项目中的一个工作项的全部字段，并附时间线摘要 timeline：当前阶段与停留天数（since 为进入时间，null 表示早于状态历史、未知），以及七个阶段各自的状态（current 当前、passed 已经过、upcoming 未开始、skipped 跳过或未经过、unknown 早于历史）、进入次数（被打回后再进入会计为多次）、首次进入与最后离开时间、累计停留天数、计划截止 planEnd、是否超期 overdue 与处理人；以及交付物清单 deliverables：项目为各阶段设置的、适用于该工作项类型的交付物（目前只有 PR 交付物），每项的阶段、是否必填、是否已满足 satisfied。PR 交付物不需要也不能由人或 Agent 提交：工作项有关联 PR 已合并到交付分支且必需检查通过时自动满足（satisfiedBy 为 code_signal），检查失败或证据需要刷新时恢复为未满足；必填交付物未满足时不能向后流转离开该阶段。pulls 与 detail 只对仓库读者给出，restricted 为 true 时只能告知是否满足。回答“卡在哪、停了多久、是否延期、还差什么交付”时使用。',
      input: z.object({ issueId: idSchema }).strict(),
      available: (actor, scope) => projectAvailable(work, actor, scope, false),
      async bind(call, { issueId }: { issueId: string }) {
        const { data } = await requireToolProject(work, call, false);
        return {
          input: { projectId: data.projectId, issueId },
          finish: async ({ issue, timeline, deliverables }) => {
            await recordIssueResults(call, work, [issue], {});
            return {
              ...issue, timeline: summarizeIssueTimeline(timeline),
              deliverables: deliverables.items.map(item => ({
                stage: item.stage, name: item.name, kind: item.kind, required: item.required, satisfied: item.satisfied, satisfiedBy: item.satisfiedBy,
                ...item.restricted ? { restricted: true } : { detail: item.detail, pulls: item.pulls.map(pull => ({ number: pull.number, title: pull.title, url: pull.url })) },
              })),
            };
          },
        };
      },
    },
  };

  const scenario = projectRead(work, {
    command: 'work.get_scenario', tool: 'work_get_scenario', action: 'read_project_scenario',
    description: '读取当前固定项目的场景配置、版本与启用检查；每项任务仍以其返回的固定流程为准。',
    scopeManager: true,
    read: (projectId, actor) => work.getScenario(actor, projectId),
  });
  const listIssuesInput = scopedIssueQueryInputSchema.extend({ projectId: idSchema }).strict();
  const listIssues: CommandDefinition<z.output<typeof listIssuesInput>, {
    scenario: Awaited<ReturnType<WorkService['getScenario']>>; result: Awaited<ReturnType<WorkService['queryIssues']>>;
  }> = {
    name: 'work.list_issues',
    owner: 'work',
    risk: 'read',
    input: listIssuesInput,
    async execute(actor, { projectId, ...parsed }) {
      const [scenario, result] = await Promise.all([
        work.getScenario(actor, projectId),
        work.queryIssues(actor, projectId, {
          mode: parsed.mine ? 'personal' : 'project',
          includeDescendants: parsed.includeDescendants,
          status: parsed.status,
          statusId: parsed.statuses.length ? await resolveStatusIds(work, actor, projectId, parsed.statuses) : [],
          ...(parsed.label ? { label: parsed.label } : {}),
          ...(parsed.handlerId ? { handlerId: parsed.handlerId } : {}),
          ...(parsed.severity ? { severity: parsed.severity } : {}),
          ...(parsed.parentId ? { parentId: parsed.parentId } : {}),
          ...(parsed.hasChildren === undefined ? {} : { hasChildren: parsed.hasChildren }),
          page: parsed.page,
          pageSize: 100,
        }),
      ]);
      return { scenario, result };
    },
    tool: {
      name: 'work_list_issues',
      bulk: true,
      action: 'list_project_issues',
      scopes: [PROJECT_SCOPE],
      description: '分页读取当前固定项目的工作项（项目成员可读取项目全部工作项，mine 只看自己负责的）；分析完整项目时必须逐页读取到覆盖完成。',
      input: scopedIssueQueryInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, false),
      async bind(call, parsed: z.output<typeof scopedIssueQueryInputSchema>) {
        const { data, authorization } = await requireToolProject(work, call, false);
        const manager = authorization.membership.role === 'manager';
        return {
          input: { ...parsed, projectId: data.projectId },
          finish: async ({ scenario: current, result }) => {
            await recordIssueResults(call, work, result.items, { manager });
            await call.checkpoint();
            return { ...result, scenario: current };
          },
        };
      },
    },
  };

  const workflow = projectRead(work, {
    command: 'work.get_workflow', tool: 'work_get_workflow', action: 'read_project_workflow',
    description: '读取当前固定项目的流程配置：七个固定阶段（含项目自定义的显示名、是否启用）、各阶段下的状态（名称、说明、是否停用，排第一的是进入阶段时的默认状态）与优先级档位的名称和是否可选。工作项的 status 是阶段，statusId/statusName 是阶段内的具体状态。',
    read: (projectId, actor) => work.getWorkflow(actor, projectId),
  });

  const transitions: CommandDefinition<z.output<typeof issueInput>, {
    issue: Awaited<ReturnType<WorkService['getIssue']>>; transitions: Awaited<ReturnType<WorkService['listTransitions']>>;
  }> = {
    name: 'work.get_transitions',
    owner: 'work',
    risk: 'read',
    input: issueInput,
    async execute(actor, input) {
      const issue = await requireScopedIssue(work, { actor }, input.projectId, input.issueId);
      return { issue, transitions: await work.listTransitions(actor, input.issueId) };
    },
    tool: {
      name: 'work_get_transitions',
      action: 'read_issue_transitions',
      scopes: [PROJECT_SCOPE],
      description: '读取当前用户能把某个工作项移到哪些状态：每个状态给出动作（start 开始、submit 提交审核、complete 完成、cancel 取消、return 退回、reopen 重新打开、move 阶段内移动）、现在是否可执行，以及不可执行的原因。变更状态前先读取，按原因向用户说明，不要尝试不可执行的动作。',
      input: z.object({ issueId: idSchema }).strict(),
      available: (actor, scope) => projectAvailable(work, actor, scope, false),
      async bind(call, { issueId }: { issueId: string }) {
        const { data } = await requireToolProject(work, call, false);
        return {
          input: { projectId: data.projectId, issueId },
          finish: async ({ issue, transitions: result }) => {
            await recordIssueResults(call, work, [issue], {});
            return result;
          },
        };
      },
    },
  };

  const checkInput = issueInput.extend({ status: issueStatusSchema.optional(), statusId: idSchema.optional() }).strict()
    .refine(value => value.status !== undefined || value.statusId !== undefined, '请指定 status 或 statusId');
  const checkTransition: CommandDefinition<z.output<typeof checkInput>, {
    issue: Awaited<ReturnType<WorkService['getIssue']>>; check: Awaited<ReturnType<WorkService['checkIssueTransition']>>;
  }> = {
    name: 'work.check_transition',
    owner: 'work',
    risk: 'read',
    input: checkInput,
    async execute(actor, input) {
      const issue = await requireScopedIssue(work, { actor }, input.projectId, input.issueId);
      const check = await work.checkIssueTransition(actor, input.issueId, {
        ...(input.status ? { status: input.status } : {}), ...(input.statusId ? { statusId: input.statusId } : {}),
      });
      return { issue, check };
    },
    tool: {
      name: 'work_check_transition',
      action: 'check_issue_transition',
      scopes: [PROJECT_SCOPE],
      description: '检查把某个工作项移到某阶段或某状态现在还差哪些条件，不做任何修改。返回全部未满足的条件 blockers（code、message、相关工作项 items、可执行的下一步 resolution），而不只是第一条；refusal 表示当前用户本身不能做这个流转（权限或流程不允许）。门禁包括：硬前置依赖、阻塞、验收人资格、关联代码评审、简洁协作不进入审核、子项全部结束、关联缺陷全部结束、目标状态的附言与必填信息与处理人。向用户解释为什么不能流转、或在流转前确认时使用。',
      input: z.object({
        issueId: idSchema,
        status: issueStatusSchema.optional().describe('目标阶段；不填 statusId 时进入该阶段排第一的状态'),
        statusId: idSchema.optional().describe('目标状态（来自 work_get_workflow）'),
      }).strict().refine(value => value.status !== undefined || value.statusId !== undefined, '请指定 status 或 statusId'),
      available: (actor, scope) => projectAvailable(work, actor, scope, false),
      async bind(call, parsed: { issueId: string; status?: IssueStatus; statusId?: string }) {
        const { data } = await requireToolProject(work, call, false);
        return {
          input: { ...parsed, projectId: data.projectId },
          finish: async ({ issue, check }) => {
            await recordIssueResults(call, work, [issue], {});
            return check;
          },
        };
      },
    },
  };

  const candidatesInput = projectCandidateToolInputSchema.extend({ projectId: idSchema }).strict();
  const candidates: CommandDefinition<z.output<typeof candidatesInput>, Awaited<ReturnType<WorkService['listProjectCandidates']>>> = {
    name: 'work.list_project_candidates',
    owner: 'work',
    risk: 'read',
    input: candidatesInput,
    execute: (actor, { projectId, ...parsed }) => work.listProjectCandidates(actor, projectId, parsed),
    tool: {
      name: 'work_list_project_candidates',
      action: 'list_project_candidates',
      scopes: [PROJECT_SCOPE],
      description: '读取当前项目可派候选人的职责、负责模块、技能、岗位职级、容量、当前负载与资格；提供 issueId 时按匹配度排序并给出理由（fit.reasons），推荐时请引用这些理由。eligible 为 false 的候选人不得用于提案；hints 只是提示（如项目不限范围时未设为可担任），不妨碍提案。',
      input: projectCandidateToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, true),
      async bind(call, parsed: z.output<typeof projectCandidateToolInputSchema>) {
        const { data, authorization } = await requireToolProject(work, call, true);
        return {
          input: { ...parsed, projectId: data.projectId },
          finish: async result => (await projectReadAnswer(call, authorization.project, { manager: true })(result)).slice(0, MAX_READ_ITEMS),
        };
      },
    },
  };

  const people: CommandDefinition<z.output<typeof projectInput>, Awaited<ReturnType<WorkService['listPeople']>>> = {
    name: 'work.list_people',
    owner: 'work',
    risk: 'read',
    input: projectInput,
    execute: (actor, input) => work.listPeople(actor, input.projectId),
    tool: {
      name: 'work_list_people',
      action: 'list_project_people',
      scopes: [PROJECT_SCOPE],
      description: '读取当前固定项目可见成员资料，最多返回 50 人。',
      input: emptyInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, true),
      async bind(call) {
        const { data, authorization } = await requireToolProject(work, call, true);
        return {
          input: { projectId: data.projectId },
          finish: async result => (await projectReadAnswer(call, authorization.project, { manager: true })(result)).slice(0, MAX_READ_ITEMS),
        };
      },
    },
  };

  const codeReview: CommandDefinition<z.output<typeof issueInput>, Awaited<ReturnType<WorkService['getCodeReview']>>> = {
    name: 'work.get_code_review',
    owner: 'work',
    risk: 'read',
    input: issueInput,
    async execute(actor, input) {
      await requireScopedIssue(work, { actor }, input.projectId, input.issueId);
      return work.getCodeReview(actor, input.issueId);
    },
    tool: {
      name: 'work_get_code_review',
      action: 'read_code_review',
      scopes: [PROJECT_SCOPE],
      description: '读取当前项目中一个工作项关联的 PR：状态（打开/合并/关闭）、检查结果、外部评审、PR 时间线（打开、推送、评审、检查、合并等，可据此算周期与返工次数）、提交信息里提到该工作项的提交、本地评审决定与阻碍完成的原因。不含代码正文。',
      input: codeReviewToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, false),
      async bind(call, { issueId }: z.output<typeof codeReviewToolInputSchema>) {
        const { data, authorization } = await requireToolProject(work, call, false);
        return {
          input: { projectId: data.projectId, issueId },
          finish: async review => {
            await call.recordSources([projectSource(authorization.project, { manager: false })]);
            await call.checkpoint();
            return {
              blockers: review.blockers, reviewApproved: review.reviewApproved, acceptanceRecorded: review.acceptanceRecorded,
              links: review.links.filter(link => link.active).map(link => ({
                connection: link.connectionName, number: link.number, restricted: link.restricted, error: link.error,
                state: link.observation?.snapshot.state ?? null, title: link.observation?.snapshot.title ?? null, url: link.observation?.snapshot.url ?? null,
                checks: link.observation?.snapshot.checks.map(check => ({ name: check.name, state: check.state })) ?? [],
                reviews: link.observation?.snapshot.reviews.length ?? 0, observedAt: link.observation?.observedAt ?? null,
                timeline: link.events.slice(-50).map(event => ({ kind: event.kind, at: event.occurredAt, actor: event.actor, ...event.detail })),
              })),
              commits: review.commits.slice(0, 20).map(commit => ({
                repository: commit.repository, sha: commit.sha.slice(0, 12), branch: commit.branch, summary: commit.summary, author: commit.author, at: commit.committedAt,
              })),
              restrictedCommits: review.restrictedCommits,
              decisions: review.decisions.filter(decision => decision.current).map(decision => ({ kind: decision.kind, by: decision.actor.name, reason: decision.reason })),
            };
          },
        };
      },
    },
  };

  const codeLinkInput = codeLinkToolInputSchema.extend({ projectId: idSchema.nullable() }).strict();
  const codeLinks: CommandDefinition<z.output<typeof codeLinkInput>, Awaited<ReturnType<WorkService['previewCodeLinks']>>> = {
    name: 'work.read_code_link',
    owner: 'work',
    risk: 'read',
    input: codeLinkInput,
    async execute(actor, { urls, projectId }) {
      return (await work.previewCodeLinks(actor, { urls, projectId })).filter(preview => !projectId || preview.projectId === projectId);
    },
    tool: {
      name: 'work_read_code_link',
      action: 'read_code_link',
      scopes: [PROJECT_SCOPE, PERSONAL_SCOPE],
      description: '解析用户消息中的 GitHub / GitLab / Gitea 地址：识别其指向的仓库、PR（合并请求）、提交、Issue 或文件，经用户可读的代码连接读取 PR 的标题、状态、分支、作者及关联工作项。只能读取已连接且用户有权读取的仓库；不含代码正文。项目范围只解析当前项目连接的仓库。',
      input: codeLinkToolInputSchema,
      available: async (actor, scope) => isScope(scope, 'work', 'project') ? projectAvailable(work, actor, scope, false) : isScope(scope, 'identity', 'personal'),
      async bind(call, { urls }: z.output<typeof codeLinkToolInputSchema>) {
        const projectId = isScope(call.scope, 'work', 'project') ? (await requireToolProject(work, call, false)).data.projectId : null;
        await call.checkpoint();
        return {
          input: { urls, projectId },
          finish: async previews => {
            const projects = (await work.listProjects(call.actor)).filter(project => previews.some(preview => preview.projectId === project.id));
            await call.recordSources(projects.map(project => projectSource(project)));
            await call.checkpoint();
            return {
              links: previews.map(({ connectionId: _connectionId, ...preview }) => preview),
              unresolved: urls.filter(url => !previews.some(preview => preview.url === url)),
              note: '未解析的地址不属于用户可读取的已连接仓库（或不在当前项目范围内），不能读取其内容。',
            };
          },
        };
      },
    },
  };

  const analysisInput = analysisToolInputSchema.extend({ projectId: idSchema.nullable() }).strict();
  const analysis: CommandDefinition<z.output<typeof analysisInput>, Awaited<ReturnType<WorkService['queryAnalysis']>>> = {
    name: 'work.analyze',
    owner: 'work',
    risk: 'read',
    input: analysisInput,
    execute: (actor, { projectId, weekStart, metric }) => work.queryAnalysis(actor, {
      scope: projectId ? 'project' : 'managed', ...(projectId ? { projectId } : {}),
      weekStart, metric: metric ?? 'all', pageSize: 20,
    }),
    tool: {
      name: 'work_analyze',
      action: 'analyze_work',
      scopes: [PROJECT_SCOPE, PERSONAL_SCOPE],
      description: '统计一周的工作情况：各状态与优先级数量、逾期/风险/阻塞/待确认/长期未更新等计数、成员负载，并列出指定类别的前 20 项。项目范围统计当前项目（仅项目管理员），个人范围统计你负责管理的全部项目。',
      input: analysisToolInputSchema,
      available: async (actor, scope) => isScope(scope, 'work', 'project') ? projectAvailable(work, actor, scope, true) : isScope(scope, 'identity', 'personal'),
      async bind(call, parsed: z.output<typeof analysisToolInputSchema>) {
        const projectId = isScope(call.scope, 'work', 'project') ? (await requireToolProject(work, call, true)).data.projectId : null;
        return {
          input: { ...parsed, projectId },
          finish: async view => {
            await call.checkpoint();
            return {
              window: view.window, counts: view.counts, byStatus: view.byStatus, byProjectStatus: view.byProjectStatus, byPriority: view.byPriority,
              projects: view.scope.projects.map(item => item.name), loads: view.loads.slice(0, 30), notes: view.rules.notes,
              items: view.items.slice(0, 20), total: view.total,
            };
          },
        };
      },
    },
  };

  const milestones = projectRead(work, {
    command: 'work.list_milestones', tool: 'work_list_milestones', action: 'list_project_milestones',
    description: '读取当前固定项目的里程碑：截止日期、状态、关联工作项完成情况与风险（overdue 已逾期仍有未完成项，at_risk 七天内到期且完成不足八成）。',
    read: (projectId, actor) => work.listMilestones(actor, projectId),
  });

  const flowInput = flowMetricsToolInputSchema.extend({ projectId: idSchema }).strict();
  const flowMetrics: CommandDefinition<z.output<typeof flowInput>, Awaited<ReturnType<WorkService['flowMetrics']>>> = {
    name: 'work.flow_metrics',
    owner: 'work',
    risk: 'read',
    input: flowInput,
    execute: (actor, { projectId, ...parsed }) => work.flowMetrics(actor, projectId, parsed),
    tool: {
      name: 'work_flow_metrics',
      action: 'read_flow_metrics',
      scopes: [PROJECT_SCOPE],
      description: '读取当前固定项目最近几周的流动度量（来自状态历史）：各状态已离开工作的停留时间（中位数、85 分位）、仍在其中的数量与最久停留、进入次数与打回率、移交后的等待时间，每周完成数与周期时间。用于回答“哪里堵了”“哪个环节最慢”；状态历史开始前的工作计为未知，不要推测。时间单位为秒。',
      input: flowMetricsToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, false),
      async bind(call, parsed: z.output<typeof flowMetricsToolInputSchema>) {
        const { data, authorization } = await requireToolProject(work, call, false);
        return { input: { ...parsed, projectId: data.projectId }, finish: projectReadAnswer(call, authorization.project, { manager: false }) };
      },
    },
  };

  const overview = projectRead(work, {
    command: 'work.get_project_overview', tool: 'work_get_project_overview', action: 'read_project_overview',
    description: '读取当前固定项目的概览，与项目“概览”页一致，适合站会和周报：各阶段数量与延期数；近 4 周每周完成数与周期时间（秒）；30 天内到期及已过期未达成的里程碑，含进度与偏差（past_due 截止已过未达成，late_work 有未结束工作计划结束晚于截止）；超出在制品上限的状态；最近 7 天合并的 PR 与完成的工作项；可读取的直接子项目。待处理事项（按类别计数与最重要的 5 条）和本周过载的人只对项目管理员返回，其他人为 null，原因见 restrictions。没有仓库读取权限的 PR 只计数（restricted），不要猜测其内容。',
    read: (projectId, actor) => work.projectOverview(actor, projectId),
  });
  const labels = projectRead(work, {
    command: 'work.list_labels', tool: 'work_list_labels', action: 'list_project_labels',
    description: '读取当前固定项目的标签库：每个标签的名称、颜色、说明、是否停用与使用数量，以及项目是否允许随手新增标签（freeLabels）。不允许时，给工作项加标签只能用库中启用的标签。',
    read: (projectId, actor) => work.getLabelLibrary(actor, projectId),
  });
  const modules = projectRead(work, {
    command: 'work.list_modules', tool: 'work_list_modules', action: 'list_project_modules',
    description: '读取当前固定项目的模块：负责人、默认评审人、关联仓库路径与未完成工作项数。派单与指定评审人时优先参考模块负责人。',
    read: (projectId, actor) => work.listModules(actor, projectId),
  });

  const capacityInput = capacityToolInputSchema.extend({ projectId: idSchema }).strict();
  const capacity: CommandDefinition<z.output<typeof capacityInput>, Awaited<ReturnType<WorkService['listCapacity']>>> = {
    name: 'work.list_capacity',
    owner: 'work',
    risk: 'read',
    input: capacityInput,
    execute: (actor, input) => work.listCapacity(actor, input.projectId, input.weekStart),
    tool: {
      name: 'work_list_capacity',
      bulk: true,
      action: 'list_project_capacity',
      scopes: [PROJECT_SCOPE],
      description: '读取指定周一开始的一周容量，最多返回 50 人；未知容量不能用于派单。',
      input: capacityToolInputSchema,
      available: (actor, scope) => projectAvailable(work, actor, scope, true),
      async bind(call, { weekStart }: z.output<typeof capacityToolInputSchema>) {
        const { data, authorization } = await requireToolProject(work, call, true);
        return {
          input: { projectId: data.projectId, weekStart },
          finish: async result => (await projectReadAnswer(call, authorization.project, { manager: true })(result)).slice(0, MAX_READ_ITEMS),
        };
      },
    },
  };

  const teamInput = z.object({ teamId: idSchema }).strict();
  const assignmentProjects: CommandDefinition<z.output<typeof teamInput>, Awaited<ReturnType<WorkService['listProjects']>>> = {
    name: 'work.list_assignment_projects',
    owner: 'work',
    risk: 'read',
    input: teamInput,
    execute: async (actor, input) => (await work.listProjects(actor)).filter(project => (
      !project.archived && project.teamId === input.teamId && project.role === 'manager'
    )),
    tool: {
      name: 'work_list_assignment_projects',
      action: 'list_assignment_projects',
      scopes: [TEAM_SCOPE],
      description: '列出当前团队中本人实际拥有项目管理员权限的未归档项目；报告管理权限不会自动授予派工权限。',
      input: emptyInputSchema,
      available: (actor, scope) => assignmentAvailable(work, actor, scope),
      async bind(call) {
        const scope = requireReportsScope(call.scope);
        await call.checkpoint();
        return {
          input: { teamId: scope.teamId },
          finish: async projects => {
            await call.recordSources(projects.map(project => projectSource(project, { manager: true, writable: true })));
            await call.checkpoint();
            return projects;
          },
        };
      },
    },
  };

  const assignmentContext: CommandDefinition<z.output<typeof assignmentContextInputSchema>, {
    projectId: string;
    scenario: Awaited<ReturnType<WorkService['getScenario']>>;
    issues: Awaited<ReturnType<WorkService['listIssues']>>;
    candidates: Awaited<ReturnType<WorkService['listProjectCandidates']>>;
    capacity: Awaited<ReturnType<WorkService['listCapacity']>>;
  }> = {
    name: 'work.get_assignment_context',
    owner: 'work',
    risk: 'read',
    input: assignmentContextInputSchema,
    async execute(actor, { projectId, weekStart }) {
      const [scenario, issues, candidates, capacity] = await Promise.all([
        work.getScenario(actor, projectId),
        work.listIssues(actor, projectId),
        work.listProjectCandidates(actor, projectId, { duty: 'executor', weekStart }),
        work.listCapacity(actor, projectId, weekStart),
      ]);
      return { projectId, scenario, issues, candidates, capacity };
    },
    tool: {
      name: 'work_get_assignment_context',
      action: 'read_assignment_context',
      scopes: [TEAM_SCOPE],
      description: '读取指定获权项目的真实任务、执行候选人和周容量；周起点必须是周一，不能仅根据报告推测空闲或技能。',
      available: (actor, scope) => assignmentAvailable(work, actor, scope),
      async bind(call, { projectId, weekStart }: z.output<typeof assignmentContextInputSchema>) {
        const { authorization } = await requireAssignmentProject(work, call, projectId);
        return {
          input: { projectId: authorization.project.id, weekStart },
          finish: async result => {
            await recordIssueResults(call, work, result.issues, { manager: true, writable: true });
            await call.checkpoint();
            return result;
          },
        };
      },
    },
  };

  return [
    personalSummary, personalWork, scopedResource, getIssue, scenario, listIssues, workflow, transitions, checkTransition,
    candidates, people, codeReview, codeLinks, analysis, milestones, flowMetrics, overview, labels, modules, capacity,
    assignmentProjects, assignmentContext,
  ];
}
