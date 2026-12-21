import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  decisionItems,
  agentManagementPolicies,
  allocations,
  auditEvents,
  collaborationAuditEvents,
  capacityWindows,
  closeRuntime,
  createRuntime,
  externalIdentities,
  issueCommitments,
  issueDependencies,
  issueStatusChanges,
  issues,
  projectStatuses,
  memberships,
  moduleJobs,
  notificationDeliveries,
  notifications,
  people,
  projects,
  roleGrants,
  proposals,
  threadAttachments,
  threadComments,
  threadDocumentReferences,
  threads,
  runs,
  teams,
  tenants,
  workIntakes,
  type Runtime,
} from '@yfp/database';
import { workScenarioDefaults, type Actor } from '@yfp/contracts';
import { AgentManagementService } from '../src/agent-management.js';
import { createWorkManagementCheckingContribution } from '../src/agent-management-work.js';
import { CollaborationService } from '../src/collaboration.js';
import { requireModuleJob } from '../src/module-jobs.js';
import { ResourceOwnerRegistry } from '../src/resource-owners.js';
import { WorkService } from '../src/work.js';
import { NotificationService } from '../src/notifications.js';
import { createWorkNotificationSourceOwner } from '../src/notification-source-owners.js';
import { WorkResourceOwnerAdapter, createWorkResourceContribution, workIssueResource } from '../src/work-resources.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { enqueueJobForTest, runModuleJobForTest } from './module-job-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

/** These tests exercise strict arrangement; new projects default to simple collaboration. */
const strictScenario = { ...workScenarioDefaults('strict'), version: 1 };

let runtime: Runtime;
let work: WorkService;
let management: AgentManagementService;
const fixtureTenants = new Set<string>();

type Fixture = { tenantId: string; teamId: string; projectId: string; manager: Actor; member: Actor };

async function runManagementJob(policy: { id: string; version: number }, eventKey: string | null): Promise<void> {
  const jobs = await runtime.db.select().from(moduleJobs).where(eq(moduleJobs.key, 'agent-management'));
  const job = jobs.find(candidate => (
    candidate.payload.policyId === policy.id
    && candidate.payload.policyVersion === policy.version
    && candidate.payload.eventKey === eventKey
    && ['queued', 'running', 'retry_wait'].includes(candidate.status)
  ));
  if (!job) throw new Error('Expected management job intent');
  await runModuleJobForTest(runtime, 'agent-management', job.payload, () => management.processScan(job.payload));
}

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  const notifications = new NotificationService(runtime);
  work = new WorkService(runtime, notifications);
  notifications.registerSourceOwner(createWorkNotificationSourceOwner(work));
  notifications.sealSourceOwners();
  const resources = new ResourceOwnerRegistry();
  resources.register(createWorkResourceContribution(new WorkResourceOwnerAdapter(runtime, work)));
  resources.seal();
  const collaboration = new CollaborationService(runtime, resources);
  management = new AgentManagementService(runtime);
  management.setWorkCheckingContribution(createWorkManagementCheckingContribution(runtime, work, { collaboration }));
}, 30_000);

afterEach(async () => {
  const tenantIds = [...fixtureTenants];
  fixtureTenants.clear();
  for (const tenantId of tenantIds) await cleanupTenant(tenantId);
});

afterAll(async () => { if (runtime) await closeRuntime(runtime); });

async function fixture(): Promise<Fixture> {
  const tenantId = randomUUID();
  const teamId = randomUUID();
  const projectId = randomUUID();
  const manager: Actor = { tenantId, personId: randomUUID() };
  const member: Actor = { tenantId, personId: randomUUID() };
  fixtureTenants.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '项目管理测试租户', feishuTenantKey: `management_${tenantId}` });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '项目管理团队' });
  await runtime.db.insert(projects).values({ scenario: strictScenario, id: projectId, tenantId, teamId, name: '全量事实项目' });
  await runtime.db.insert(people).values([
    { id: manager.personId, tenantId, name: '项目管理员' },
    { id: member.personId, tenantId, name: '项目成员' },
  ]);
  await runtime.db.insert(memberships).values([
    { tenantId, projectId, personId: manager.personId },
    { tenantId, projectId, personId: member.personId },
  ]);
  await runtime.db.insert(roleGrants).values([
    organizationAdminGrant(tenantId, manager.personId),
    projectGrant(tenantId, manager.personId, projectId, 'manager'),
    projectGrant(tenantId, member.personId, projectId, 'member'),
  ]);
  return { tenantId, teamId, projectId, manager, member };
}

async function cleanupTenant(tenantId: string): Promise<void> {
  await runtime.db.transaction(async tx => {
    await clearTestModuleState(tx, tenantId);
    await tx.delete(notificationDeliveries).where(eq(notificationDeliveries.tenantId, tenantId));
    await tx.delete(notifications).where(eq(notifications.tenantId, tenantId));
    await tx.delete(decisionItems).where(eq(decisionItems.tenantId, tenantId));
    await tx.delete(agentManagementPolicies).where(eq(agentManagementPolicies.tenantId, tenantId));
    await tx.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
    await tx.delete(collaborationAuditEvents).where(eq(collaborationAuditEvents.tenantId, tenantId));
    await tx.delete(threadDocumentReferences).where(eq(threadDocumentReferences.tenantId, tenantId));
    await tx.delete(threadAttachments).where(eq(threadAttachments.tenantId, tenantId));
    await tx.delete(threadComments).where(eq(threadComments.tenantId, tenantId));
    await tx.delete(threads).where(eq(threads.tenantId, tenantId));
    await tx.delete(proposals).where(eq(proposals.tenantId, tenantId));
    await tx.delete(workIntakes).where(eq(workIntakes.tenantId, tenantId));
    await tx.delete(issueDependencies).where(eq(issueDependencies.tenantId, tenantId));
    await tx.delete(issueCommitments).where(eq(issueCommitments.tenantId, tenantId));
    await tx.delete(allocations).where(eq(allocations.tenantId, tenantId));
    await tx.delete(issues).where(eq(issues.tenantId, tenantId));
    await tx.delete(runs).where(eq(runs.tenantId, tenantId));
    await tx.delete(capacityWindows).where(eq(capacityWindows.tenantId, tenantId));
    await tx.delete(externalIdentities).where(eq(externalIdentities.tenantId, tenantId));
    await tx.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
    await tx.delete(memberships).where(eq(memberships.tenantId, tenantId));
    await tx.delete(projects).where(eq(projects.tenantId, tenantId));
    await tx.delete(people).where(eq(people.tenantId, tenantId));
    await tx.delete(teams).where(eq(teams.tenantId, tenantId));
    await tx.delete(tenants).where(eq(tenants.id, tenantId));
  });
}

describe('项目管理风险工作流', () => {
  it('rejects project commands and schedules nothing without a Work checking contribution', async () => {
    const f = await fixture();
    const existing = await management.getPolicy(f.manager, f.projectId);
    await management.updatePolicy(f.manager, f.projectId, {
      version: existing.version,
      enabled: true,
      analysisGranted: false,
      intervalMinutes: 60,
      cooldownMinutes: 30,
      analysisBudgetUsd: null,
    });
    const unconfigured = new AgentManagementService(runtime);
    await expect(unconfigured.getPolicy(f.manager, f.projectId))
      .rejects.toMatchObject({ status: 503, code: 'MANAGEMENT_WORK_UNAVAILABLE' });
    await expect(unconfigured.createNotificationPreview(f.manager, {}))
      .rejects.toMatchObject({ status: 503, code: 'MANAGEMENT_WORK_UNAVAILABLE' });
    expect(await unconfigured.enqueueScheduled()).toBe('未接入工作检查，跳过');
    await unconfigured.requestEventScan({
      tenantId: f.tenantId,
      projectId: f.projectId,
      eventKey: 'work:unconfigured',
      sourceOwner: 'work',
    });
    expect((await runtime.db.select().from(moduleJobs).where(eq(moduleJobs.tenantId, f.tenantId)))
      .filter(job => job.key === 'agent-management')).toEqual([]);
    const checking = createWorkManagementCheckingContribution(runtime, work);
    unconfigured.setWorkCheckingContribution(checking);
    expect(() => unconfigured.setWorkCheckingContribution(checking)).toThrow('already registered');
  });

  it('lists every project\'s management checks for administrators and lets them switch one off, audited', async () => {
    const f = await fixture();
    const existing = await management.getPolicy(f.manager, f.projectId);
    await management.updatePolicy(f.manager, f.projectId, {
      version: existing.version, enabled: true, analysisGranted: true, intervalMinutes: 120, cooldownMinutes: 30, analysisBudgetUsd: 3,
    });
    await expect(management.adminListPolicies(f.member)).rejects.toMatchObject({ code: 'ORG_ADMIN_REQUIRED' });
    const [listed] = await management.adminListPolicies(f.manager);
    expect(listed).toMatchObject({
      enabled: true, analysisGranted: true, intervalMinutes: 120, analysisBudgetUsd: 3,
      project: { id: f.projectId, name: '全量事实项目', archived: false }, owner: { id: f.manager.personId, name: '项目管理员', active: true },
    });

    await expect(management.adminStopPolicy(f.member, listed!.id, '费用过高')).rejects.toMatchObject({ code: 'ORG_ADMIN_REQUIRED' });
    await expect(management.adminStopPolicy(f.manager, listed!.id, ' ')).rejects.toMatchObject({ code: 'MANAGEMENT_STOP_REASON_REQUIRED' });
    const stopped = await management.adminStopPolicy(f.manager, listed!.id, '费用过高');
    expect(stopped).toMatchObject({ enabled: false, analysisGranted: false, nextScanAt: null, lastAnalysisStatus: 'disabled', version: listed!.version + 1 });
    await expect(management.adminStopPolicy(f.manager, listed!.id, '再次')).rejects.toMatchObject({ code: 'MANAGEMENT_POLICY_NOT_ENABLED' });
    const audited = await runtime.db.select({ action: auditEvents.action, details: auditEvents.details }).from(auditEvents)
      .where(and(eq(auditEvents.tenantId, f.tenantId), eq(auditEvents.action, 'management.policy_admin_stopped')));
    expect(audited).toEqual([{ action: 'management.policy_admin_stopped', details: { projectId: f.projectId, ownerId: f.manager.personId, reason: '费用过高' } }]);
    // The owner sees it off, and may turn it on again.
    expect(await management.getPolicy(f.manager, f.projectId)).toMatchObject({ enabled: false, analysisGranted: false });
  });

  it('状态中未结束的工作超过在制品上限时提示一次，列出所有超限的状态', async () => {
    const f = await fixture();
    const [testing] = await runtime.db.insert(projectStatuses).values({
      tenantId: f.tenantId, projectId: f.projectId, name: '测试中', stage: 'active', color: 'teal', position: 1, wipLimit: 1,
    }).returning();
    const issue = (title: string, status: 'active' | 'done') => ({
      id: randomUUID(), tenantId: f.tenantId, projectId: f.projectId, teamId: f.teamId, title, ownerId: f.manager.personId,
      assigneeId: f.member.personId, assignmentStatus: 'accepted' as const, status, statusId: status === 'active' ? testing!.id : undefined,
    });
    await runtime.db.insert(issues).values([issue('一', 'active'), issue('二', 'active')]);
    const scan = await management.scan(f.manager, f.projectId);
    expect(scan.actions.filter(action => action.kind === 'wip').map(action => [action.title, action.objectType])).toEqual([['在制品超限：测试中 2/1', 'project']]);
    await runtime.db.update(projectStatuses).set({ wipLimit: 5 }).where(eq(projectStatuses.id, testing!.id));
    expect((await management.scan(f.manager, f.projectId)).actions.filter(action => action.kind === 'wip' && action.status === 'open').length).toBeLessThanOrEqual(1);
  });

  it('移交后的状态等待超过 3 个工作日时提示，刚移交的和验收阶段的不提示', async () => {
    const f = await fixture();
    const [testing] = await runtime.db.insert(projectStatuses).values({
      tenantId: f.tenantId, projectId: f.projectId, name: '测试中', stage: 'active', color: 'teal', position: 1, handlerRole: 'tester', claimable: true,
    }).returning();
    const longAgo = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const issue = (title: string, values: Partial<typeof issues.$inferInsert>) => ({
      id: randomUUID(), tenantId: f.tenantId, projectId: f.projectId, teamId: f.teamId, title, ownerId: f.manager.personId,
      assigneeId: f.member.personId, assignmentStatus: 'accepted' as const, ...values,
    });
    const rows = await runtime.db.insert(issues).values([
      issue('久未认领', { status: 'active', statusId: testing!.id }),
      issue('刚移交', { status: 'active', statusId: testing!.id }),
      issue('久未验收', { status: 'review' }),
    ]).returning();
    expect(rows[0]).toMatchObject({ handlerRole: 'tester', handlerId: null });
    await runtime.db.insert(issueStatusChanges).values(rows.map((row, index) => ({
      tenantId: f.tenantId, issueId: row.id, toStatusId: row.statusId, toStage: row.status, actorId: f.manager.personId, via: 'ui' as const,
      createdAt: index === 1 ? new Date().toISOString() : longAgo,
    })));
    const scan = await management.scan(f.manager, f.projectId);
    const handoffs = scan.actions.filter(action => action.kind === 'handoff');
    expect(handoffs.map(action => [action.objectId, action.title, action.severity])).toEqual([[rows[0]!.id, '长时间无人认领：久未认领', 'high']]);
    expect(handoffs[0]!.explanation).toMatch(/^已在「测试中」等待测试人认领 \d+ 个工作日/);
  });

  it('读取全量受权事实、对风险去重并保留人工动作状态', async () => {
    const f = await fixture();
    const issueRows = Array.from({ length: 101 }, (_, index) => ({
      id: randomUUID(),
      workflow: { preset: 'strict', contractVersion: 1, scenarioVersion: 1 } as const,
      tenantId: f.tenantId,
      projectId: f.projectId,
      teamId: f.teamId,
      title: `风险任务 ${index + 1}`,
      ownerId: f.manager.personId,
      status: 'backlog' as const,
      blockedReason: index === 0 ? '等待已批准依赖' : null,
    }));
    await runtime.db.insert(issues).values(issueRows);
    await runtime.db.insert(workIntakes).values({
      id: randomUUID(), tenantId: f.tenantId, projectId: f.projectId, title: '待分诊需求', body: '需要确认范围', createdBy: f.member.personId, status: 'open',
    });

    await expect(management.overview(f.member, f.projectId)).rejects.toMatchObject({ status: 403, code: 'MANAGER_ROLE_REQUIRED' });
    const first = await management.scan(f.manager, f.projectId);
    expect(first.facts.coverage.issues).toEqual({ total: 101, loaded: 101, complete: true });
    expect(first.actions.filter(action => action.kind === 'blocked')).toHaveLength(1);
    expect(first.actions.filter(action => action.kind === 'intake')).toHaveLength(1);
    expect(first.facts.coverage.reports.status).toBe('unavailable');
    const intakeAction = first.actions.find(action => action.kind === 'intake')!;
    const preparation = await management.prepareIntake(f.manager, f.projectId, intakeAction.objectId);
    expect(preparation.draft.title).toBe('待分诊需求');
    expect(preparation.draft.acceptance).toBe('');
    expect(preparation.missing).toContain('acceptance');

    const monday = new Date();
    monday.setUTCHours(0, 0, 0, 0);
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    const comparison = await management.compareArrangements(f.manager, f.projectId, {
      issueId: issueRows[0]!.id,
      weekStart: monday.toISOString().slice(0, 10),
    });
    expect(comparison.proposalPath).toBeNull();
    expect(comparison.candidates.every(candidate => candidate.reasons.includes('issue_incomplete'))).toBe(true);

    const blocked = first.actions.find(action => action.kind === 'blocked')!;
    const policy = await management.getPolicy(f.manager, f.projectId);
    await management.updatePolicy(f.manager, f.projectId, {
      version: policy.version, enabled: true, analysisGranted: false, intervalMinutes: 60, cooldownMinutes: 30, analysisBudgetUsd: null,
    });
    const nextCheckAt = new Date(Date.now() + 3_600_000).toISOString();
    const waiting = await management.disposeAction(f.manager, blocked.id, {
      version: blocked.rowVersion, objectVersion: blocked.objectVersion, operation: 'clarify', reason: '等待责任人补充依赖结果', nextCheckAt,
    });
    expect(waiting).toMatchObject({ status: 'awaiting_input', ownerId: f.manager.personId });
    expect(Date.parse(waiting.nextCheckAt!)).toBe(Date.parse(nextCheckAt));
    const second = await management.scan(f.manager, f.projectId);
    expect(second.actions.filter(action => action.kind === 'blocked')).toHaveLength(1);
    expect(second.actions.find(action => action.id === blocked.id)).toMatchObject({
      status: 'awaiting_input', ownerId: f.manager.personId,
    });
    expect(Date.parse(second.actions.find(action => action.id === blocked.id)!.nextCheckAt!)).toBe(Date.parse(nextCheckAt));
  });

  it('retains disabled-check history without claiming resolution and discards stale model findings', async () => {
    const f = await fixture();
    const issue = await work.createIssue(f.manager, f.projectId, {
      title: '等待外部确认',
      body: '等待场地方确认活动日期。',
      acceptance: '收到书面确认。',
      estimateHours: 4,
      targetDate: null,
    });
    const blocked = await work.blockIssue(f.manager, issue.id, {
      version: issue.rowVersion,
      reason: '外部场地方尚未确认日期',
    });
    let request: Parameters<AgentManagementService['applyManagementAnalysis']>[0] | null = null;
    management.setAnalysisDispatcher({
      enqueueManagementAnalysis: async candidate => {
        request = candidate;
        return { status: 'queued', runId: null, reason: null };
      },
    });
    const policy = await management.getPolicy(f.manager, f.projectId);
    await management.updatePolicy(f.manager, f.projectId, {
      version: policy.version,
      enabled: true,
      analysisGranted: true,
      intervalMinutes: 60,
      cooldownMinutes: 30,
      analysisBudgetUsd: 1,
    });
    const initial = await management.scan(f.manager, f.projectId);
    const blockedAction = initial.actions.find(action => action.kind === 'blocked');
    expect(blockedAction).toBeDefined();
    if (!request) throw new Error('Expected a queued management analysis request');

    const currentScenario = await work.getScenario(f.manager, f.projectId);
    await work.updateScenario(f.manager, f.projectId, {
      expectedVersion: currentScenario.version,
      settings: {
        ...workScenarioDefaults('strict'),
        enabledChecks: workScenarioDefaults('strict').enabledChecks.filter(check => check !== 'blocked'),
      },
      reason: '本项目不再生成阻塞提醒',
    });
    expect((await management.listActions(f.manager, f.projectId)).find(action => action.id === blockedAction!.id))
      .toMatchObject({ status: 'open', closure: null });
    await expect(management.disposeAction(f.manager, blockedAction!.id, {
      version: blockedAction!.rowVersion,
      objectVersion: blockedAction!.objectVersion,
      operation: 'verify',
      reason: '不能把关闭检查当作风险解决',
    })).rejects.toMatchObject({ code: 'MANAGEMENT_ACTION_DISABLED' });

    await management.applyManagementAnalysis(request, [{
      dedupeKey: 'stale-blocked-finding',
      kind: 'blocked',
      severity: 'high',
      title: '模型发现的阻塞',
      explanation: '该发现生成后项目已停用阻塞检查。',
      objectType: 'issue',
      objectId: blocked.id,
      objectVersion: blocked.rowVersion,
      ownerId: null,
      nextCheckAt: null,
      actionUrls: { arrangement: null, intake: null, issue: `/tasks/${blocked.id}`, notification: null, report: null, review: null },
      evidence: { coverage: ['issues:complete'], known: [`issue:${blocked.id}:version:${blocked.rowVersion}`], unavailable: [] },
    }]);
    const refreshed = await management.scan(f.manager, f.projectId);
    expect(refreshed.actions.filter(action => action.kind === 'blocked').map(action => action.id)).toEqual([blockedAction!.id]);
    expect((await management.getAction(f.manager, blockedAction!.id)).item).toMatchObject({
      source: 'rule', status: 'open', closure: null,
    });
  });
  it('只在当前已认领 Agent 作业中保存一次运行绑定分诊草稿', async () => {
    const f = await fixture();
    const runId = randomUUID();
    const scope = {
      owner: 'work',
      type: 'project',
      contractVersion: 1,
      data: { projectId: f.projectId, managerOnly: true },
    };
    const target = { owner: 'work', type: 'project', id: f.projectId, contractVersion: 1 };
    const job = await enqueueJobForTest(runtime, f.manager, {
      key: 'agent-run',
      source: { owner: 'agent', key: `run:${runId}` },
      payload: { runId },
      dedupeKey: `run:${runId}`,
      participants: ['work'],
    });
    await runtime.db.insert(runs).values({
      id: runId,
      tenantId: f.tenantId,
      jobId: job.id,
      scope,
      target,
      artifacts: [],
      actorId: f.manager.personId,
      prompt: '准备分诊草稿',
      status: 'queued',
    });
    const draft = {
      title: '运行绑定的分诊草稿',
      body: '目标：验证恢复安全性\\n\\n范围：仅保存分诊输入\\n\\n拟议验收：待负责人审核',
      requestedDate: null,
    };
    let token = '';
    let createdId = '';
    await runModuleJobForTest(runtime, 'agent-run', { runId }, async () => {
      const execution = requireModuleJob(runtime, 'agent-run');
      token = execution.token;
      await runtime.db.update(runs).set({
        status: 'running',
        attempt: execution.attempt,
        executionToken: execution.token,
      }).where(eq(runs.id, runId));
      const created = await work.createAgentIntake(f.manager, f.projectId, draft, { id: runId, token: execution.token }, 'draft-1');
      createdId = created.id;
      const replayed = await work.createAgentIntake(f.manager, f.projectId, draft, { id: runId, token: execution.token }, 'draft-1');
      expect(replayed.id).toBe(created.id);
      await expect(work.createAgentIntake(
        f.manager,
        f.projectId,
        { ...draft, body: '不同内容' },
        { id: runId, token: randomUUID() },
        'draft-1',
      )).rejects.toMatchObject({ status: 409, code: 'RUN_NOT_WRITABLE' });
    });
    expect(createdId).not.toBe('');
    expect((await work.listIntakes(f.manager, f.projectId)).filter(intake => intake.title === draft.title)).toHaveLength(1);
    await expect(work.createAgentIntake(
      f.manager,
      f.projectId,
      draft,
      { id: runId, token },
      'draft-2',
    )).rejects.toMatchObject({ status: 409, code: 'JOB_EXECUTION_REQUIRED' });
  });

  it('limits review assistance to resources referenced by published discussion and marks external documents unavailable', async () => {
    const f = await fixture();
    const issue = await work.createIssue(f.manager, f.projectId, {
      title: '审核证据任务',
      body: '已完成实现，等待审核',
      acceptance: '审核当前讨论中的已发布证据',
      priority: 'medium',
      kind: 'feature',
      estimateHours: 2,
      targetDate: null,
      reviewerId: null,
      acceptorId: null,
    });
    const threadId = randomUUID();
    const commentId = randomUUID();
    const readyAttachmentId = randomUUID();
    const pendingAttachmentId = randomUUID();
    const documentId = randomUUID();
    await runtime.db.insert(threads).values({
      id: threadId, tenantId: f.tenantId, resource: workIssueResource(issue.id),
    });
    await runtime.db.insert(threadComments).values({
      id: commentId,
      tenantId: f.tenantId,
      threadId,
      authorId: f.member.personId,
      content: {
        version: 2,
        markdown: `[已发布附件](attachment:${readyAttachmentId}) [外部文档](document:${documentId})`,
      },
      contentHash: 'published-evidence',
      publicationKey: randomUUID(),
    });
    await runtime.db.insert(threadAttachments).values([
      {
        id: readyAttachmentId,
        tenantId: f.tenantId,
        threadId,
        uploadedBy: f.member.personId,
        publishedCommentId: commentId,
        originalName: 'published.txt',
        byteSize: 12,
        objectKey: `tests/${readyAttachmentId}`,
        state: 'ready',
      },
      {
        id: pendingAttachmentId,
        tenantId: f.tenantId,
        threadId,
        uploadedBy: f.member.personId,
        originalName: 'private-draft.txt',
        byteSize: 12,
        objectKey: `tests/${pendingAttachmentId}`,
        state: 'pending',
      },
    ]);
    await runtime.db.insert(threadDocumentReferences).values({
      id: documentId,
      tenantId: f.tenantId,
      threadId,
      addedBy: f.member.personId,
      kind: 'docx',
      canonicalUrl: 'https://example.test/documents/visible',
      resourceId: 'visible',
      title: '不应从旧缓存披露的标题',
      sourceAuthorized: true,
      status: 'linked',
    });

    const review = await management.reviewAssistance(f.manager, f.projectId, issue.id);
    expect(review.attachments.map(attachment => attachment.id)).toEqual([readyAttachmentId]);
    expect(review.documents).toEqual([{
      id: documentId,
      title: null,
      status: 'unavailable',
      sourceAuthorized: false,
    }]);
    expect(review.unavailableEvidence.some(message => message.includes('外部文档仅在原讨论可见'))).toBe(true);
  });


  it('runs event scans despite a future schedule but honors persistent analysis cooldown and event dedupe', async () => {
    const f = await fixture();
    const policy = await management.getPolicy(f.manager, f.projectId);
    const updated = await management.updatePolicy(f.manager, f.projectId, {
      version: policy.version,
      enabled: true,
      analysisGranted: true,
      intervalMinutes: 60,
      cooldownMinutes: 60,
      analysisBudgetUsd: 2,
    });
    const dispatched: string[] = [];
    management.setAnalysisDispatcher({
      enqueueManagementAnalysis: async request => {
        dispatched.push(request.factsFingerprint);
        return { status: 'queued', runId: null, reason: null };
      },
    });

    await management.requestEventScan({
      tenantId: f.tenantId, projectId: f.projectId, eventKey: 'issue:event:1', sourceOwner: 'work',
    });
    await runManagementJob(updated, 'issue:event:1');
    expect(dispatched).toHaveLength(1);
    await management.requestEventScan({
      tenantId: f.tenantId, projectId: f.projectId, eventKey: 'issue:event:1', sourceOwner: 'work',
    });
    await management.requestEventScan({
      tenantId: f.tenantId, projectId: f.projectId, eventKey: 'issue:event:2', sourceOwner: 'work',
    });
    await runManagementJob(updated, 'issue:event:2');
    expect(dispatched).toHaveLength(1);
    expect((await management.getPolicy(f.manager, f.projectId)).lastAnalysisStatus).toBe('queued');
    expect(updated.nextScanAt).not.toBeNull();
  });

  it('keeps one scheduled scan pending until its backlog completes, then schedules the next interval', async () => {
    const f = await fixture();
    const policy = await management.getPolicy(f.manager, f.projectId);
    const updated = await management.updatePolicy(f.manager, f.projectId, {
      version: policy.version,
      enabled: true,
      analysisGranted: true,
      intervalMinutes: 5,
      cooldownMinutes: 30,
      analysisBudgetUsd: 1,
    });
    const dispatched: string[] = [];
    management.setAnalysisDispatcher({
      enqueueManagementAnalysis: async request => {
        dispatched.push(request.factsFingerprint);
        return { status: 'queued', runId: null, reason: null };
      },
    });

    const firstTick = new Date('2031-01-02T03:04:00.000Z');
    // The wake's summary, shown on the scheduled-jobs page, counts projects across the deployment.
    expect(await management.enqueueScheduled(firstTick)).toMatch(/^排入 \d+ 个项目的风险扫描$/);
    await management.enqueueScheduled(new Date(firstTick.getTime() + 60_000));
    let scheduled = (await runtime.db.select().from(moduleJobs).where(eq(moduleJobs.tenantId, f.tenantId))).filter(job => (
      job.key === 'agent-management'
      && job.payload.policyId === updated.id
      && job.payload.policyVersion === updated.version
      && job.payload.eventKey === null
    ));
    expect(scheduled).toHaveLength(1);

    await runManagementJob(updated, null);
    expect(dispatched).toHaveLength(1);
    const completed = await management.getPolicy(f.manager, f.projectId);
    await management.enqueueScheduled(new Date(completed.nextScanAt!));
    scheduled = (await runtime.db.select().from(moduleJobs).where(eq(moduleJobs.tenantId, f.tenantId))).filter(job => (
      job.key === 'agent-management'
      && job.payload.policyId === updated.id
      && job.payload.policyVersion === updated.version
      && job.payload.eventKey === null
    ));
    expect(scheduled).toHaveLength(2);
  });

  it('retries each manager policy event with its original scheduled time', async () => {
    const f = await fixture();
    const otherManager: Actor = { tenantId: f.tenantId, personId: randomUUID() };
    await runtime.db.insert(people).values({ id: otherManager.personId, tenantId: f.tenantId, name: '另一位项目管理员' });
    await runtime.db.insert(memberships).values({ tenantId: f.tenantId, projectId: f.projectId, personId: otherManager.personId });
    await runtime.db.insert(roleGrants).values([
      organizationAdminGrant(f.tenantId, otherManager.personId),
      projectGrant(f.tenantId, otherManager.personId, f.projectId, 'manager'),
    ]);
    const first = await management.getPolicy(f.manager, f.projectId);
    const second = await management.getPolicy(otherManager, f.projectId);
    const firstEnabled = await management.updatePolicy(f.manager, f.projectId, {
      version: first.version,
      enabled: true,
      analysisGranted: false,
      intervalMinutes: 60,
      cooldownMinutes: 30,
      analysisBudgetUsd: null,
    });
    const secondEnabled = await management.updatePolicy(otherManager, f.projectId, {
      version: second.version,
      enabled: true,
      analysisGranted: false,
      intervalMinutes: 60,
      cooldownMinutes: 30,
      analysisBudgetUsd: null,
    });
    const eventKey = 'issue:retry-per-policy';
    const firstScheduledFor = '2031-01-02T03:04:00.000Z';
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(firstScheduledFor));
    try {
      await management.requestEventScan({
        tenantId: f.tenantId, projectId: f.projectId, eventKey, sourceOwner: 'work',
      });
      clock.mockReturnValue(Date.parse('2031-01-02T03:05:00.000Z'));
      await expect(management.requestEventScan({
        tenantId: f.tenantId, projectId: f.projectId, eventKey, sourceOwner: 'work',
      })).resolves.toBeUndefined();
    } finally {
      clock.mockRestore();
    }
    const eventJobs = (await runtime.db.select().from(moduleJobs).where(eq(moduleJobs.tenantId, f.tenantId))).filter(job => (
      job.key === 'agent-management'
      && job.payload.eventKey === eventKey
    ));
    expect(eventJobs).toHaveLength(2);
    expect(new Set(eventJobs.map(job => job.payload.policyId))).toEqual(new Set([firstEnabled.id, secondEnabled.id]));
    expect(eventJobs.map(job => job.payload.scheduledFor)).toEqual([firstScheduledFor, firstScheduledFor]);
  });

  it('preserves accepted analysis results when a late terminal finalizer reports failure', async () => {
    const f = await fixture();
    const policy = await management.getPolicy(f.manager, f.projectId);
    const updated = await management.updatePolicy(f.manager, f.projectId, {
      version: policy.version,
      enabled: true,
      analysisGranted: true,
      intervalMinutes: 60,
      cooldownMinutes: 30,
      analysisBudgetUsd: 1,
    });
    let request: Parameters<AgentManagementService['applyManagementAnalysis']>[0] | null = null;
    management.setAnalysisDispatcher({
      enqueueManagementAnalysis: async candidate => {
        request = candidate;
        return { status: 'queued', runId: null, reason: null };
      },
    });

    await management.requestEventScan({
      tenantId: f.tenantId, projectId: f.projectId, eventKey: 'issue:accepted-analysis', sourceOwner: 'work',
    });
    await runManagementJob(updated, 'issue:accepted-analysis');
    if (!request) throw new Error('Expected an accepted management analysis request');
    await management.applyManagementAnalysis(request, []);
    expect((await management.getPolicy(f.manager, f.projectId)).lastAnalysisStatus).toBe('completed');

    const acceptedRequest = request;
    await runtime.db.transaction(tx => management.failManagementAnalysis(acceptedRequest, tx));
    expect((await management.getPolicy(f.manager, f.projectId)).lastAnalysisStatus).toBe('completed');
  });

  it('does not create event scan intents while the manager policy is disabled', async () => {
    const f = await fixture();
    await management.getPolicy(f.manager, f.projectId);
    await management.requestEventScan({
      tenantId: f.tenantId, projectId: f.projectId, eventKey: 'issue:disabled-policy', sourceOwner: 'work',
    });
    const jobs = await runtime.db.select().from(moduleJobs).where(eq(moduleJobs.tenantId, f.tenantId));
    expect(jobs.filter(job => job.key === 'agent-management')).toEqual([]);
  });

  it('disables an actor-bound policy rather than scanning or charging after manager revocation', async () => {
    const f = await fixture();
    const policy = await management.getPolicy(f.manager, f.projectId);
    await management.updatePolicy(f.manager, f.projectId, {
      version: policy.version,
      enabled: true,
      analysisGranted: true,
      intervalMinutes: 60,
      cooldownMinutes: 30,
      analysisBudgetUsd: 1,
    });
    await runtime.db.delete(roleGrants).where(eq(roleGrants.tenantId, f.tenantId));
    await management.requestEventScan({
      tenantId: f.tenantId, projectId: f.projectId, eventKey: 'membership:revoked', sourceOwner: 'work',
    });
    const [revoked] = await runtime.db.select().from(agentManagementPolicies).where(eq(agentManagementPolicies.id, policy.id));
    expect(revoked).toMatchObject({ enabled: false, analysisGranted: false, lastAnalysisStatus: 'not_granted', nextScanAt: null });
  });

  it('requires actual source resolution and records verifiable closure without a model', async () => {
    const { f, issue, item } = await decisionFixture();
    await expect(management.disposeAction(f.manager, item.id, {
      version: item.rowVersion, objectVersion: item.objectVersion, operation: 'verify', reason: '已经阅读',
    })).rejects.toMatchObject({ status: 409 });
    expect((await management.getAction(f.manager, item.id)).item).toMatchObject({ status: 'open', closure: null });
    const unblocked = await work.blockIssue(f.manager, issue.id, { version: issue.rowVersion, reason: null });
    await management.scan(f.manager, f.projectId);
    const current = (await management.getAction(f.manager, item.id)).item;
    const closed = await management.disposeAction(f.manager, item.id, {
      version: current.rowVersion, objectVersion: unblocked.rowVersion, operation: 'verify', reason: '原阻塞已通过正式命令解除',
    });
    expect(closed).toMatchObject({
      status: 'closed', closure: { kind: 'fact_verified', actorId: f.manager.personId, objectVersion: unblocked.rowVersion },
    });
    const detail = await management.getAction(f.manager, item.id);
    expect(detail.events.at(-1)).toMatchObject({ toStatus: 'closed', reason: '原阻塞已通过正式命令解除' });
    expect(closed.closure?.sourceRefs.some(ref => ref.includes(issue.id))).toBe(true);
    expect(await work.getIssue(f.manager, issue.id)).toMatchObject({ blockedReason: null, rowVersion: unblocked.rowVersion });
  });

  it('rejects unaccountable dispositions, stale versions, invalid handlers and unauthorized access', async () => {
    const { f, item } = await decisionFixture();
    const input = { version: item.rowVersion, objectVersion: item.objectVersion, reason: '需要明确责任' };
    await expect(management.disposeAction(f.manager, item.id, { ...input, operation: 'snooze' })).rejects.toThrow();
    await expect(management.disposeAction(f.manager, item.id, {
      ...input, operation: 'snooze', nextCheckAt: new Date(Date.now() - 1_000).toISOString(),
    })).rejects.toThrow();
    await expect(management.disposeAction(f.manager, item.id, { ...input, operation: 'reject', reason: ' ' })).rejects.toThrow();
    await expect(management.disposeAction(f.manager, item.id, { ...input, operation: 'transfer', ownerId: f.member.personId }))
      .rejects.toMatchObject({ status: 409 });
    await expect(management.disposeAction(f.member, item.id, { ...input, operation: 'prepare' })).rejects.toMatchObject({ status: 403 });
    const stranger = await fixture();
    await expect(management.getAction(stranger.manager, item.id)).rejects.toMatchObject({ status: 404 });
    await expect(management.disposeAction(stranger.manager, item.id, { ...input, operation: 'prepare' })).rejects.toMatchObject({ status: 404 });
    expect((await management.getAction(f.manager, item.id)).item).toMatchObject({ rowVersion: item.rowVersion, status: 'open', closure: null });
    const prepared = await management.disposeAction(f.manager, item.id, { ...input, operation: 'prepare' });
    expect(prepared.status).toBe('ready');
    await expect(management.disposeAction(f.manager, item.id, { ...input, operation: 'reject' })).rejects.toMatchObject({ status: 409 });
    await runtime.db.delete(roleGrants).where(and(eq(roleGrants.tenantId, f.tenantId), eq(roleGrants.personId, f.manager.personId)));
    await expect(management.getAction(f.manager, item.id)).rejects.toMatchObject({ status: 403 });
  });

  it('rejects disposition from an unscanned stale source and permits it after explicit fact refresh', async () => {
    const { f, issue, item } = await decisionFixture();
    await work.updateIssue(f.manager, issue.id, {
      version: issue.rowVersion, title: '来源内容已由另一负责人更新', body: issue.body, acceptance: issue.acceptance,
      priority: issue.priority, estimateHours: issue.estimateHours, targetDate: issue.targetDate,
    });
    await expect(management.disposeAction(f.manager, item.id, {
      version: item.rowVersion, objectVersion: item.objectVersion, operation: 'reject', reason: '不能使用旧事实拒绝',
    })).rejects.toMatchObject({ status: 409, code: 'DECISION_SOURCE_VERSION_CONFLICT' });
    expect((await management.getAction(f.manager, item.id)).item.status).toBe('open');
    await management.scan(f.manager, f.projectId);
    const refreshed = (await management.getAction(f.manager, item.id)).item;
    const rejected = await management.disposeAction(f.manager, item.id, {
      version: refreshed.rowVersion, objectVersion: refreshed.objectVersion, operation: 'reject', reason: '重新核对来源后明确拒绝',
    });
    expect(rejected.closure).toMatchObject({ kind: 'rejected', objectVersion: refreshed.objectVersion });
  });

  it('commits only one competing disposition from the same item and source versions', async () => {
    const { f, item } = await decisionFixture();
    const input = { version: item.rowVersion, objectVersion: item.objectVersion, reason: '并发处置必须保留唯一结果' };
    const results = await Promise.allSettled([
      management.disposeAction(f.manager, item.id, { ...input, operation: 'prepare' }),
      management.disposeAction(f.manager, item.id, { ...input, operation: 'reject' }),
    ]);
    const success = results.filter(result => result.status === 'fulfilled');
    const failure = results.filter(result => result.status === 'rejected');
    expect(success).toHaveLength(1);
    expect(failure).toHaveLength(1);
    expect(failure[0]?.reason).toMatchObject({ status: 409 });
    const detail = await management.getAction(f.manager, item.id);
    expect(detail.item).toEqual(success[0]?.value);
    expect(detail.events.filter(event => event.itemVersion > item.rowVersion)).toMatchObject([
      { itemVersion: item.rowVersion + 1, toStatus: detail.item.status, reason: input.reason },
    ]);
  });

  it('serializes competing manager scans and retains the selected handler and deadline', async () => {
    const { f, item } = await decisionFixture();
    await runtime.db.delete(roleGrants).where(and(eq(roleGrants.tenantId, f.tenantId), eq(roleGrants.personId, f.member.personId)));
    await runtime.db.insert(roleGrants).values(projectGrant(f.tenantId, f.member.personId, f.projectId, 'manager'));
    await management.getPolicy(f.member, f.projectId);
    const transferred = await management.disposeAction(f.manager, item.id, {
      version: item.rowVersion, objectVersion: item.objectVersion, operation: 'transfer', ownerId: f.member.personId, reason: '由另一位负责人协调',
    });
    const nextCheckAt = new Date(Date.now() + 3_600_000).toISOString();
    await enableDecisionPolicy(f.member, f.projectId);
    await management.disposeAction(f.member, item.id, {
      version: transferred.rowVersion, objectVersion: transferred.objectVersion, operation: 'snooze', nextCheckAt, reason: '等待已约定的确认时间',
    });
    await Promise.all([management.scan(f.manager, f.projectId), management.scan(f.member, f.projectId)]);
    const rows = (await management.listActions(f.manager, f.projectId)).filter(row => row.kind === 'blocked');
    expect(rows).toMatchObject([{ id: item.id, status: 'snoozed', ownerId: f.member.personId, cycle: 1 }]);
    expect(Date.parse(rows[0]!.nextCheckAt!)).toBe(Date.parse(nextCheckAt));
  });

  it('creates a linked recurrence without modifying closed facts or accepting an old replay', async () => {
    const { f, issue, item } = await decisionFixture();
    const cleared = await work.blockIssue(f.manager, issue.id, { version: issue.rowVersion, reason: null });
    await management.scan(f.manager, f.projectId);
    const ready = (await management.getAction(f.manager, item.id)).item;
    await management.disposeAction(f.manager, item.id, {
      version: ready.rowVersion, objectVersion: cleared.rowVersion, operation: 'verify', reason: '已核验原阻塞解除',
    });
    const history = await management.getAction(f.manager, item.id);
    await work.blockIssue(f.manager, issue.id, { version: cleared.rowVersion, reason: '等待确认' });
    await management.scan(f.manager, f.projectId);
    await management.scan(f.manager, f.projectId);
    const cycles = (await management.listActions(f.manager, f.projectId)).filter(row => row.kind === 'blocked');
    expect(cycles.map(row => row.cycle).sort()).toEqual([1, 2]);
    expect(cycles.find(row => row.cycle === 2)).toMatchObject({ status: 'open', previousItemId: item.id });
    expect(await management.getAction(f.manager, item.id)).toMatchObject({ item: history.item, events: history.events });
  });

  it('does not treat an unrelated source edit as a new rejected risk cycle', async () => {
    const { f, issue, item } = await decisionFixture();
    const rejected = await management.disposeAction(f.manager, item.id, {
      version: item.rowVersion, objectVersion: item.objectVersion, operation: 'reject', reason: '明确拒绝本次协调请求，并非阻塞已解决',
    });
    expect(rejected.closure?.kind).toBe('rejected');
    await work.updateIssue(f.manager, issue.id, {
      version: issue.rowVersion, title: '只修正标题', body: issue.body, acceptance: issue.acceptance,
      priority: issue.priority, estimateHours: issue.estimateHours, targetDate: issue.targetDate,
    });
    await management.scan(f.manager, f.projectId);
    expect((await management.listActions(f.manager, f.projectId)).filter(row => row.kind === 'blocked'))
      .toMatchObject([{ id: item.id, status: 'closed', cycle: 1, closure: { kind: 'rejected' } }]);
    expect((await management.getAction(f.manager, item.id)).item).toEqual(rejected);
  });

  it('starts a new same-reason risk cycle despite application clock skew at rejection', async () => {
    const { f, issue, item } = await decisionFixture();
    const ahead = Date.now() + 10_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(ahead);
    const rejected = await (async () => {
      try {
        return await management.disposeAction(f.manager, item.id, {
          version: item.rowVersion, objectVersion: item.objectVersion, operation: 'reject', reason: '拒绝本次请求而不是自动接受后续风险',
        });
      } finally {
        vi.useRealTimers();
      }
    })();
    const cleared = await work.blockIssue(f.manager, issue.id, { version: issue.rowVersion, reason: null });
    await work.blockIssue(f.manager, issue.id, { version: cleared.rowVersion, reason: issue.blockedReason });
    await management.scan(f.manager, f.projectId);
    await management.scan(f.manager, f.projectId);
    const cycles = (await management.listActions(f.manager, f.projectId)).filter(row => row.dedupeKey === item.dedupeKey);
    expect(cycles.map(row => row.cycle).sort()).toEqual([1, 2]);
    expect(cycles.find(row => row.cycle === 2)).toMatchObject({ previousItemId: item.id, status: 'open' });
    expect((await management.getAction(f.manager, item.id)).item).toEqual(rejected);
  });

  it('does not let a linked or applied proposal substitute for resolution of the actual risk', async () => {
    const { f, issue, item } = await decisionFixture();
    const monday = new Date();
    monday.setUTCHours(0, 0, 0, 0);
    monday.setUTCDate(monday.getUTCDate() + ((8 - monday.getUTCDay()) % 7 || 7));
    const weekStart = monday.toISOString().slice(0, 10);
    await work.setCapacity(f.manager, f.projectId, {
      personId: f.member.personId, weekStart, grossHours: 24, unavailableHours: 0, fixedHours: 0, bufferHours: 4, expectedVersion: null,
    });
    const proposal = await work.createProposal(f.manager, f.projectId, {
      issueId: issue.id, personId: f.member.personId, weekStart, hours: 4,
      dueAt: new Date(monday.getTime() + 3 * 86_400_000).toISOString(), rationale: '安排协助，但不能声称阻塞消除',
    });
    const linked = await management.disposeAction(f.manager, item.id, {
      version: item.rowVersion, objectVersion: item.objectVersion, operation: 'adopt_proposal', proposalId: proposal.id,
      contentHash: proposal.contentHash, reason: '采用待审批安排，保留原审批门槛',
    });
    expect(linked).toMatchObject({ status: 'ready', proposalId: proposal.id, proposalHash: proposal.contentHash, closure: null });
    expect((await work.listProposals(f.manager, f.projectId)).find(row => row.id === proposal.id)?.status).toBe('pending');
    await expect(management.disposeAction(f.manager, item.id, {
      version: linked.rowVersion, objectVersion: linked.objectVersion, operation: 'verify', reason: '仅已关联，尚未执行',
    })).rejects.toMatchObject({ status: 409 });
    await work.approveProposal(f.manager, proposal.id, { version: proposal.version, contentHash: proposal.contentHash });
    await management.scan(f.manager, f.projectId);
    const executing = (await management.getAction(f.manager, item.id)).item;
    await expect(management.disposeAction(f.manager, item.id, {
      version: executing.rowVersion, objectVersion: executing.objectVersion, operation: 'verify', reason: '已安排，但原阻塞尚在',
    })).rejects.toMatchObject({ status: 409 });
    const currentIssue = await work.getIssue(f.manager, issue.id);
    const unblocked = await work.blockIssue(f.manager, issue.id, { version: currentIssue.rowVersion, reason: null });
    await management.scan(f.manager, f.projectId);
    const current = (await management.getAction(f.manager, item.id)).item;
    const closed = await management.disposeAction(f.manager, item.id, {
      version: current.rowVersion, objectVersion: unblocked.rowVersion, operation: 'verify', reason: '安排已执行且阻塞已消除',
    });
    expect(closed.closure).toMatchObject({ kind: 'fact_verified', proposalId: proposal.id });
  });

  it('qualifies manual discoveries and refuses a source in another project', async () => {
    const { f, issue } = await decisionFixture();
    const manual = await management.createAction(f.manager, f.projectId, {
      kind: 'blocked', objectType: 'issue', objectId: issue.id, title: '人工发现待协调',
      explanation: '需要单独核对的内部协作事实', ownerId: f.manager.personId,
    });
    expect(manual).toMatchObject({ source: 'manual', ownerId: f.manager.personId, status: 'open', objectId: issue.id });
    expect((await management.getAction(f.manager, manual.id)).events[0]).toMatchObject({ actorId: f.manager.personId, toStatus: 'open' });
    // 我的工作 lists the open items the person owns, and nobody else's.
    expect((await management.listMyActions(f.manager)).map(item => item.id)).toContain(manual.id);
    const other = await fixture();
    expect((await management.listMyActions(other.manager)).map(item => item.id)).not.toContain(manual.id);
    await expect(management.createAction(other.manager, other.projectId, {
      kind: 'blocked', objectType: 'issue', objectId: issue.id, title: '无权引用',
      explanation: '不能通过人工发现绕过来源授权', ownerId: other.manager.personId,
    })).rejects.toMatchObject({ status: 404 });
  });

  it('refreshes manual decision source facts without replacing the discovery or approving closure', async () => {
    const { f, issue } = await decisionFixture();
    const manual = await management.createAction(f.manager, f.projectId, {
      kind: 'blocked', objectType: 'issue', objectId: issue.id, title: '独立人工待协调事项',
      explanation: '人工记录必须在来源变化后仍可核验', ownerId: f.manager.personId,
    });
    const cleared = await work.blockIssue(f.manager, issue.id, { version: issue.rowVersion, reason: null });
    await management.scan(f.manager, f.projectId);
    const current = (await management.getAction(f.manager, manual.id)).item;
    expect(current).toMatchObject({
      source: 'manual', title: manual.title, explanation: manual.explanation, objectVersion: cleared.rowVersion, status: 'open', closure: null,
    });
    const closed = await management.disposeAction(f.manager, manual.id, {
      version: current.rowVersion, objectVersion: current.objectVersion, operation: 'verify', reason: '核验人工事项所指阻塞已解除',
    });
    expect(closed.closure?.kind).toBe('fact_verified');
  });

  it('creates a durable review cycle for accepted manual risk without requiring another discovery', async () => {
    const { f, issue } = await decisionFixture();
    const policy = await enableDecisionPolicy(f.manager, f.projectId);
    const manual = await management.createAction(f.manager, f.projectId, {
      kind: 'blocked', objectType: 'issue', objectId: issue.id, title: '需独立复核的人工风险',
      explanation: '到期不能依赖模型再次生成相同发现', ownerId: f.manager.personId,
    });
    const deadline = Date.now() + 60_000;
    const accepted = await management.disposeAction(f.manager, manual.id, {
      version: manual.rowVersion, objectVersion: manual.objectVersion, operation: 'accept_risk', ownerId: f.manager.personId,
      scope: '仅接受至约定复核时间', nextCheckAt: new Date(deadline).toISOString(), reason: '保留独立复核责任',
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(deadline + 1_000);
      await management.enqueueScheduled(new Date());
      await runManagementJob(policy, null);
      await management.scan(f.manager, f.projectId);
      const cycles = (await management.listActions(f.manager, f.projectId)).filter(row => row.dedupeKey === manual.dedupeKey);
      expect(cycles.map(row => row.cycle).sort()).toEqual([1, 2]);
      expect(cycles.find(row => row.cycle === 2)).toMatchObject({ source: 'manual', previousItemId: manual.id, status: 'open', ownerId: f.manager.personId });
      expect((await management.getAction(f.manager, manual.id)).item).toEqual(accepted);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rechecks a snoozed item after its deadline and does not duplicate wake-up on replay', async () => {
    const { f, item } = await decisionFixture();
    const policy = await enableDecisionPolicy(f.manager, f.projectId);
    const deadline = Date.now() + 60_000;
    await management.disposeAction(f.manager, item.id, {
      version: item.rowVersion, objectVersion: item.objectVersion, operation: 'snooze',
      nextCheckAt: new Date(deadline).toISOString(), reason: '等待确认后复查',
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(deadline + 1_000);
      await management.enqueueScheduled(new Date());
      await runManagementJob(policy, null);
      const woke = await management.getAction(f.manager, item.id);
      expect(woke.item).toMatchObject({ id: item.id, status: 'open', cycle: 1, closure: null });
      await management.scan(f.manager, f.projectId);
      const replayed = await management.getAction(f.manager, item.id);
      expect(replayed.events.filter(event => event.fromStatus === 'snoozed' && event.toStatus === 'open')).toEqual(
        woke.events.filter(event => event.fromStatus === 'snoozed' && event.toStatus === 'open'),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps accepted-risk responsibility and starts one new cycle when review becomes due', async () => {
    const { f, item } = await decisionFixture();
    const policy = await enableDecisionPolicy(f.manager, f.projectId);
    const deadline = Date.now() + 60_000;
    const accepted = await management.disposeAction(f.manager, item.id, {
      version: item.rowVersion, objectVersion: item.objectVersion, operation: 'accept_risk', ownerId: f.manager.personId,
      scope: '仅接受当前活动确认延迟，不修改交付承诺', nextCheckAt: new Date(deadline).toISOString(), reason: '本次有明确责任的风险接受',
    });
    expect(accepted.closure).toMatchObject({ kind: 'risk_accepted', reviewAt: new Date(deadline).toISOString() });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(deadline + 1_000);
      await management.enqueueScheduled(new Date());
      await runManagementJob(policy, null);
      await management.scan(f.manager, f.projectId);
      const current = (await management.listActions(f.manager, f.projectId)).filter(row => row.kind === 'blocked');
      expect(current.map(row => row.cycle).sort()).toEqual([1, 2]);
      expect(current.find(row => row.cycle === 2)).toMatchObject({ status: 'open', previousItemId: item.id });
      expect((await management.getAction(f.manager, item.id)).item).toEqual(accepted);
    } finally {
      vi.useRealTimers();
    }
  });
});

async function enableDecisionPolicy(actor: Actor, projectId: string) {
  const policy = await management.getPolicy(actor, projectId);
  return management.updatePolicy(actor, projectId, {
    version: policy.version, enabled: true, analysisGranted: false, intervalMinutes: 60, cooldownMinutes: 30, analysisBudgetUsd: null,
  });
}

async function decisionFixture() {
  const f = await fixture();
  const created = await work.createIssue(f.manager, f.projectId, {
    title: '内部协作待确认', body: '真实内部协作事实', acceptance: '确认结果可追溯', estimateHours: 4, targetDate: null,
  });
  const issue = await work.blockIssue(f.manager, created.id, { version: created.rowVersion, reason: '等待确认' });
  const overview = await management.scan(f.manager, f.projectId);
  const item = overview.actions.find(action => action.kind === 'blocked' && action.objectId === issue.id);
  if (!item) throw new Error('Expected actual Work blocker discovery');
  return { f, issue, item };
}
