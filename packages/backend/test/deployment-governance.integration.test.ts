import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  closeRuntime,
  createRuntime,
  deploymentArtifactTombstones,
  deploymentReleaseSteps,
  issues,
  notificationPreviews,
  people,
  projects,
  proposals,
  roleGrants,
  runtimeDeploymentAllowsExecution,
  registerRuntimeClientReady,
  teams,
  tenants,
  type Runtime,
} from '@yfp/database';
import type { Actor, DeploymentReleaseView, NotificationSource, ProposalContent } from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '@yfp/backend/modules';
import { ModuleJobWorkerHost } from '@yfp/backend/module-job-worker';
import { ModuleRetentionService } from '@yfp/backend/module-retention';
import type { TenantModuleService } from '@yfp/backend/tenant-modules';
import { provisionTestModules } from './module-fixtures.js';
import { startIsolatedPostgres, migrateIsolatedDatabase, type IsolatedPostgres } from '../../../apps/worker/test/process-fixtures.js';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

type TenantFixture = {
  tenantId: string;
  admin: Actor;
  manager: Actor;
  approver: Actor;
  executor: Actor;
  proposalId: string | null;
  previewId: string | null;
};

let postgres: IsolatedPostgres | undefined;
let databaseUrl = '';
let controlRuntime: Runtime | undefined;
let standardClient: Runtime | undefined;
let standardWorker: Runtime | undefined;
let targetClient: Runtime | undefined;
let targetWorker: Runtime | undefined;
let standardWorkerHost: ModuleJobWorkerHost | undefined;
let targetWorkerHost: ModuleJobWorkerHost | undefined;
let standardBackend: BackendAssembly | undefined;
let targetBackend: BackendAssembly | undefined;
let originalPreset: string | undefined;
let originalOperators: string | undefined;

beforeAll(async () => {
  originalPreset = process.env.YFP_MODULE_PRESET;
  originalOperators = process.env.YFP_DEPLOYMENT_OPERATORS;
  postgres = await startIsolatedPostgres();
  databaseUrl = postgres.databaseUrl;
  await migrateIsolatedDatabase(databaseUrl);
  process.env.YFP_MODULE_PRESET = 'standard';
  controlRuntime = await createRuntime(databaseUrl);
  standardBackend = createBackend(controlRuntime);
}, 120_000);
afterAll(async () => {
  if (targetWorkerHost) await targetWorkerHost.stop().catch(() => {});
  if (standardWorkerHost) await standardWorkerHost.stop().catch(() => {});
  for (const runtime of [targetWorker, targetClient, standardWorker, standardClient, controlRuntime]) {
    if (runtime) await closeRuntime(runtime).catch(() => {});
  }
  await postgres?.dispose();
  if (originalPreset === undefined) delete process.env.YFP_MODULE_PRESET;
  else process.env.YFP_MODULE_PRESET = originalPreset;
  if (originalOperators === undefined) delete process.env.YFP_DEPLOYMENT_OPERATORS;
  else process.env.YFP_DEPLOYMENT_OPERATORS = originalOperators;
}, 120_000);

describe('M12 reviewed deployment release execution', () => {
  it('resumes interrupted and blocked releases, fences old Workers, requires every tenant proof, and tombstones removed artifacts', async () => {
    const control = required(controlRuntime, 'control runtime');
    const initialBackend = required(standardBackend, 'initial standard backend');
    const primary = await tenantFixture(control, '平台操作租户', false);
    const other = await tenantFixture(control, '跨租户阻断租户', true);
    process.env.YFP_DEPLOYMENT_OPERATORS = `${primary.tenantId}:${primary.admin.personId}`;

    const governance = initialBackend.get('deploymentGovernance');
    const initial = await governance.enroll(primary.admin, {
      requestId: randomUUID(), preset: 'standard', summary: '建立受审的标准部署基线',
    });
    const initialReview = await governance.review(primary.admin, initial.id);
    const interruptedToken = randomUUID();
    await control.db.update(deploymentReleaseSteps).set({
      status: 'running', attempt: 1, executionToken: interruptedToken,
      leaseUntil: new Date(Date.now() - 1_000).toISOString(), startedAt: new Date(Date.now() - 2_000).toISOString(),
    }).where(and(eq(deploymentReleaseSteps.releaseId, initialReview.id), eq(deploymentReleaseSteps.kind, 'expand')));
    await control.db.update(deploymentReleaseSteps).set({ failureCode: null, blockers: [], completedAt: null })
      .where(and(eq(deploymentReleaseSteps.releaseId, initialReview.id), eq(deploymentReleaseSteps.kind, 'expand')));
    const expanded = await governance.execute(primary.admin, initialReview.id);
    expect(step(expanded, 'expand')).toMatchObject({ status: 'completed', attempt: 2 });

    const migrated = await governance.execute(primary.admin, initialReview.id);
    expect(step(migrated, 'migrate')).toMatchObject({ status: 'completed' });
    const activationBlocked = await governance.execute(primary.admin, initialReview.id);
    expect(step(activationBlocked, 'activate')).toMatchObject({
      status: 'blocked',
      failureCode: 'DEPLOYMENT_STEP_BLOCKED',
      blockers: expect.arrayContaining([
        expect.objectContaining({ code: 'TARGET_API_NOT_READY' }),
        expect.objectContaining({ code: 'TARGET_WORKER_NOT_READY' }),
      ]),
    });

    standardClient = await startRuntime('standard', 'client');
    const standardWorkerAssembly = await startRuntimeAssembly('standard', 'worker');
    standardWorker = standardWorkerAssembly.runtime;
    standardWorkerHost = new ModuleJobWorkerHost(standardWorkerAssembly.runtime, standardWorkerAssembly.workers);
    await standardWorkerHost.start();
    const initialActivated = await governance.execute(primary.admin, initialReview.id);
    expect(initialActivated.status).toBe('executing');
    expect(step(initialActivated, 'activate')).toMatchObject({ status: 'completed', attempt: 2 });
    const initialActive = await governance.execute(primary.admin, initialReview.id);
    expect(initialActive.status).toBe('active');
    expect(step(initialActive, 'contract')).toMatchObject({ status: 'completed' });

    const activeStandard = createBackend(required(standardClient, 'active standard client'));
    const currentStandardGovernance = activeStandard.get('deploymentGovernance');
    const retention = activeStandard.get('moduleRetention');
    const tenantModules = activeStandard.get('tenantModules');
    await disableWork(tenantModules, primary, activeStandard.moduleManifest.hash);
    await retireWork(retention, primary, false);
    await expect(retention.requireHistoricalRead(primary.manager, 'work')).rejects.toMatchObject({ code: 'HISTORY_SEALED' });
    await verifyExternalRetirement(retention, primary);
    await disableWork(tenantModules, other, activeStandard.moduleManifest.hash);

    const release = await currentStandardGovernance.retire(primary.admin, {
      requestId: randomUUID(), targetPreset: 'without-work', summary: '经保留证明后移除 Work 运行制品',
    });
    await currentStandardGovernance.review(primary.admin, release.id);
    const maintenance = await currentStandardGovernance.execute(primary.admin, release.id);
    expect(step(maintenance, 'expand')).toMatchObject({ status: 'completed' });

    targetClient = await startRuntime('without-work', 'client');
    targetBackend = createBackend(targetClient);
    const targetWorkerAssembly = await startRuntimeAssembly('without-work', 'worker');
    targetWorker = targetWorkerAssembly.runtime;
    targetWorkerHost = new ModuleJobWorkerHost(targetWorkerAssembly.runtime, targetWorkerAssembly.workers);
    await targetWorkerHost.start();
    const target = required(targetBackend, 'target backend');
    expect(target.moduleManifest.hash).toBe(required(targetClient, 'target client').moduleManifest.hash);
    const targetGovernance = target.get('deploymentGovernance');
    const targetRetention = target.get('moduleRetention');
    const targetMigrated = await targetGovernance.execute(primary.admin, release.id);
    expect(step(targetMigrated, 'migrate')).toMatchObject({ status: 'completed' });
    const activated = await targetGovernance.execute(primary.admin, release.id);
    expect(activated.status).toBe('executing');
    expect(step(activated, 'activate')).toMatchObject({ status: 'completed' });
    expect(await runtimeDeploymentAllowsExecution(required(targetWorker, 'target worker'))).toBe(true);
    expect(await runtimeDeploymentAllowsExecution(required(standardWorker, 'old worker'))).toBe(false);

    const blocked = await targetGovernance.execute(primary.admin, release.id);
    const blockedCodes = step(blocked, 'contract').blockers.map(blocker => blocker.code);
    expect(blockedCodes).toEqual(expect.arrayContaining([
      'HISTORY_RESPONSIBILITY_RETAINED', 'PENDING_WORK_APPROVAL', 'READY_NOTIFICATION_APPROVAL', 'REMOVED_ARTIFACT_STILL_RUNNING',
    ]));
    const pendingTombstones = await required(targetClient, 'target client').db.select().from(deploymentArtifactTombstones)
      .where(eq(deploymentArtifactTombstones.moduleId, 'work'));
    expect(pendingTombstones).toHaveLength(0);

    const cancelled = await retireWork(targetRetention, other, true);
    expect(cancelled.cancelled).toEqual({ proposals: [required(other.proposalId, 'proposal id')], previews: [required(other.previewId, 'preview id')] });
    const externalBlocked = await targetGovernance.execute(primary.admin, release.id);
    expect(step(externalBlocked, 'contract').blockers.map(blocker => blocker.code)).toEqual(expect.arrayContaining([
      'EXTERNAL_RETIREMENT_UNVERIFIED', 'REMOVED_ARTIFACT_STILL_RUNNING',
    ]));
    await verifyExternalRetirement(targetRetention, other);
    const awaitingStops = await targetGovernance.execute(primary.admin, release.id);
    expect(step(awaitingStops, 'contract').blockers.map(blocker => blocker.code)).toEqual(['REMOVED_ARTIFACT_STILL_RUNNING']);

    await standardWorkerHost.stop();
    standardWorkerHost = undefined;
    await closeRuntime(required(standardWorker, 'standard worker'));
    standardWorker = undefined;
    await closeRuntime(required(standardClient, 'standard client'));
    standardClient = undefined;
    await closeRuntime(control);
    controlRuntime = undefined;

    const completed = await targetGovernance.execute(primary.admin, release.id);
    expect(completed.status).toBe('active');
    expect(step(completed, 'contract')).toMatchObject({ status: 'completed' });
    const tombstones = await required(targetClient, 'target client').db.select().from(deploymentArtifactTombstones)
      .where(eq(deploymentArtifactTombstones.moduleId, 'work'));
    expect(tombstones).toHaveLength(1);
    expect(tombstones[0]).toMatchObject({ retiredReleaseId: release.id, publisher: 'yfp', source: 'builtin:yfp' });

    process.env.YFP_MODULE_PRESET = 'standard';
    await expect(createRuntime(databaseUrl)).rejects.toMatchObject({ code: 'DEPLOYMENT_TOMBSTONED_ARTIFACT' });
    process.env.YFP_MODULE_PRESET = 'without-work';
  }, 180_000);
});

async function startRuntime(preset: 'standard' | 'without-work', role: 'client' | 'worker'): Promise<Runtime> {
  process.env.YFP_MODULE_PRESET = preset;
  const runtime = await createRuntime(databaseUrl, { role });
  if (role === 'client') await registerRuntimeClientReady(runtime);
  return runtime;
}

async function startRuntimeAssembly(preset: 'standard' | 'without-work', role: 'worker'): Promise<BackendAssembly> {
  const runtime = await startRuntime(preset, role);
  return createBackend(runtime);
}

async function tenantFixture(runtime: Runtime, name: string, pendingApproval: boolean): Promise<TenantFixture> {
  const tenantId = randomUUID();
  const teamId = randomUUID();
  const projectId = randomUUID();
  const admin: Actor = { tenantId, personId: randomUUID() };
  const manager: Actor = { tenantId, personId: randomUUID() };
  const approver: Actor = { tenantId, personId: randomUUID() };
  const executor: Actor = { tenantId, personId: randomUUID() };
  await runtime.db.insert(tenants).values({ id: tenantId, name, feishuTenantKey: `release_${tenantId}` });
  await provisionTestModules(runtime, tenantId);
  await runtime.db.insert(people).values([
    { id: admin.personId, tenantId, name: '组织管理员' },
    { id: manager.personId, tenantId, name: '保留治理申请人' },
    { id: approver.personId, tenantId, name: '保留治理批准人' },
    { id: executor.personId, tenantId, name: '保留治理执行人' },
  ]);
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '发布治理团队' });
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '发布治理项目' });
  await runtime.db.insert(roleGrants).values([
    organizationAdmin(tenantId, admin.personId),
    retentionGrant(tenantId, manager.personId, 'manager'),
    retentionGrant(tenantId, approver.personId, 'approver'),
    retentionGrant(tenantId, executor.personId, 'executor'),
  ]);
  if (!pendingApproval) return { tenantId, admin, manager, approver, executor, proposalId: null, previewId: null };

  const issueId = randomUUID();
  const proposalId = randomUUID();
  const previewId = randomUUID();
  const expiresAt = new Date(Date.now() + 60 * 60 * 1_000).toISOString();
  const proposalContent: ProposalContent = {
    issueId, personId: executor.personId, weekStart: '2030-01-07', hours: 8, dueAt: '2030-01-08T12:00:00.000Z',
    plannedStart: '2030-01-07', plannedEnd: '2030-01-08', rationale: '发布治理中的待批准 Work 安排',
    action: 'assign', issueVersion: 1, capacityVersion: 1, capacityUsed: 0,
    issueTitle: '待确认的 Work 安排', personName: '保留治理执行人', capacityRemaining: 32,
    priorAssigneeId: null, priorWeekStart: null, priorHours: null, priorCommittedDueAt: null,
  };
  const previewSource: NotificationSource = {
    resource: { owner: 'work', type: 'issue', contractVersion: 1, id: issueId },
    version: 1,
    data: {},
  };
  await runtime.db.insert(issues).values({
    id: issueId, tenantId, projectId, teamId, title: proposalContent.issueTitle, body: '用于测试受审部署治理的有效 Work 范围。',
    acceptance: '该事项仅用于验证待批准产物的退役治理。', ownerId: manager.personId, estimateHours: proposalContent.hours,
    status: 'active', kind: 'feature', priority: 'normal',
  });
  await runtime.db.insert(proposals).values({
    id: proposalId, tenantId, projectId, createdBy: manager.personId, content: proposalContent,
    contentHash: sha256(JSON.stringify(proposalContent)), status: 'pending', workEpoch: 1, expiresAt,
  });
  await runtime.db.insert(notificationPreviews).values({
    id: previewId, tenantId, createdBy: manager.personId, source: previewSource, moduleEpochs: { work: 1 },
    action: 'review', content: '待确认的 Work 通知', contentHash: sha256('待确认的 Work 通知'),
    confirmationHash: sha256(previewId), expiresAt, status: 'ready',
  });
  return { tenantId, admin, manager, approver, executor, proposalId, previewId };
}

async function disableWork(
  tenantModules: TenantModuleService,
  fixture: TenantFixture,
  expectedManifestHash: string,
): Promise<void> {
  const state = await tenantModules.readTenantState(fixture.tenantId);
  const graph = required(state.graph, 'tenant module graph');
  const disabled = await tenantModules.command(fixture.admin, {
    kind: 'disable', moduleId: 'work', requestId: randomUUID(), expectedVersion: graph.version, expectedManifestHash,
  });
  expect(disabled).toMatchObject({
    status: 'succeeded',
    manifestHash: expectedManifestHash,
    changes: [expect.objectContaining({ moduleId: 'work', after: expect.objectContaining({ state: 'disabled', epoch: 2 }) })],
  });
}

async function retireWork(
  retention: ModuleRetentionService,
  fixture: TenantFixture,
  cancelPending: boolean,
): Promise<{ cancelled: { proposals: string[]; previews: string[] } }> {
  let cancelled = { proposals: [] as string[], previews: [] as string[] };
  if (cancelPending) {
    const cancellation = await reviewAndExecute(retention, fixture, 'cancel_inexecutable', 1, {
      proposalIds: [required(fixture.proposalId, 'proposal id')], previewIds: [required(fixture.previewId, 'preview id')],
    });
    cancelled = cancellation.cancelled;
  }
  const sealed = await reviewAndExecute(retention, fixture, 'seal_history', 1);
  expect(sealed.policy).toMatchObject({ owner: 'work', disposition: 'sealed', policyVersion: 2 });
  const retired = await reviewAndExecute(retention, fixture, 'retire_owner', 2);
  expect(retired.tombstone).toMatchObject({ owner: 'work', historyDisposition: 'sealed', externalDisposition: 'retained' });
  return { cancelled };
}

async function verifyExternalRetirement(retention: ModuleRetentionService, fixture: TenantFixture): Promise<void> {
  const verified = await reviewAndExecute(retention, fixture, 'retire_external', 2);
  expect(verified.tombstone).toMatchObject({ owner: 'work', externalDisposition: 'verified_settled' });
}

async function reviewAndExecute(
  retention: ModuleRetentionService,
  fixture: TenantFixture,
  operation: 'seal_history' | 'retire_owner' | 'cancel_inexecutable' | 'retire_external',
  expectedPolicyVersion: number,
  cancellation?: { proposalIds: string[]; previewIds: string[] },
) {
  const objectReferences = cancellation ? [...cancellation.proposalIds, ...cancellation.previewIds].sort() : [];
  const requested = await retention.policy(fixture.manager, {
    kind: 'request_review', owner: 'work', operation, expectedPolicyVersion,
    reason: `发布治理 ${operation}`, requestId: randomUUID(), ...(cancellation ? { cancellation } : {}),
  });
  const review = required(requested.review, 'requested retention review');
  expect(review).toMatchObject({ status: 'pending', requesterId: fixture.manager.personId, approverId: null });
  expect(review.requestHash).toMatch(/^[a-f0-9]{64}$/);
  expect(review.objectReferences).toEqual(objectReferences);
  const approved = await retention.policy(fixture.approver, {
    kind: 'approve_review', reviewId: review.id, reviewHash: review.requestHash, expectedVersion: review.rowVersion,
  });
  const approvedReview = required(approved.review, 'approved retention review');
  expect(approvedReview).toMatchObject({
    status: 'approved', requesterId: fixture.manager.personId, approverId: fixture.approver.personId,
    requestHash: review.requestHash, objectReferences,
  });
  const executed = await retention.policy(fixture.executor, {
    kind: 'execute_review', reviewId: approvedReview.id, reviewHash: approvedReview.requestHash, expectedVersion: approvedReview.rowVersion,
  });
  expect(required(executed.review, 'executed retention review')).toMatchObject({
    status: 'executed', requesterId: fixture.manager.personId, approverId: fixture.approver.personId,
    requestHash: approvedReview.requestHash, objectReferences,
  });
  return executed;
}

function organizationAdmin(tenantId: string, personId: string) {
  return {
    tenantId, personId, roleKey: 'identity.organization-admin', resourceType: 'identity.organization',
    resourceId: tenantId, scopeVersion: 0, includeDescendants: false,
  } as const;
}

function retentionGrant(tenantId: string, personId: string, role: 'manager' | 'approver' | 'executor') {
  const resourceType = role === 'manager' ? 'identity.retention-policy'
    : role === 'approver' ? 'identity.retention-approval' : 'identity.retention-execution';
  return {
    tenantId, personId, roleKey: `retention.${role}` as const, resourceType,
    resourceId: tenantId, scopeVersion: 0, includeDescendants: false,
  } as const;
}

function step(release: DeploymentReleaseView, kind: 'expand' | 'migrate' | 'activate' | 'contract') {
  const value = release.steps.find(candidate => candidate.kind === kind);
  if (!value) throw new Error(`Release is missing ${kind} step`);
  return value;
}

function required<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${label}`);
  return value;
}
