import { createHash } from 'node:crypto';
import {
  purgeApprovalInputSchema,
  purgeExecutionInputSchema,
  purgePlanInputSchema,
  retentionPolicyCommandSchema,
  retentionRoleResourceTypes,
  stableJson,
  type Actor,
  type HistoryDisposition,
  type PurgeExecutionResult,
  type PurgePlanView,
  type RetentionObjectScope,
  type RetentionOverview,
  type RetentionOwner,
  type RetentionPolicyCommand,
  type RetentionPolicyOperationView,
  type RetentionPolicyView,
  type RetentionReviewView,
  type RetentionRole,
  type RetentionTombstoneView,
} from '@yfp/contracts';
import {
  allocations,
  assertRuntimeDeploymentHistoricalReader,
  baselineItems,
  codeConnections,
  codeObservations,
  codePullLinks,
  codeReviewDecisions,
  decisionItems,
  auditEvents,
  DeploymentRuntimeError,
  externalOperations,
  feishuCallbackEvents,
  issueCommitments,
  issueDependencies,
  issueFeatureHistories,
  issueFeatureHistoryLinks,
  issues,
  lockTenantModuleGraph,
  moduleInvocations,
  moduleJobs,
  notificationDeliveries,
  notificationPreviews,
  notifications,
  people,
  planChanges,
  proposals,
  reportRevisions,
  reports,
  roleGrants,
  tenantHistoryPolicies,
  tenantModuleBindings,
  tenantModuleGraphs,
  tenantPurgePlans,
  tenantPurgeReceipts,
  tenantRetirementTombstones,
  tenantRetentionReviews,
  tenants,
  threads,
  workIntakes,
  type Runtime,
  type TenantModuleExecutor,
  type TenantModuleTransaction,
} from '@yfp/database';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { advanceAuthorizationVersionUnderTenantGraphLock, hasOrganizationAdmin } from './grants.js';

export type RetentionBlocker = { code: string; count: number; references: string[] };
type Tx = TenantModuleTransaction;
type Lock = { tx: Tx; graphVersion: number; authorizationVersion: number };
type PolicyRow = typeof tenantHistoryPolicies.$inferSelect;
type ReviewRow = typeof tenantRetentionReviews.$inferSelect;
type PlanRow = typeof tenantPurgePlans.$inferSelect;
type ReceiptRow = typeof tenantPurgeReceipts.$inferSelect;
type TombstoneRow = typeof tenantRetirementTombstones.$inferSelect;

const retentionRoleKey = (role: RetentionRole): `retention.${RetentionRole}` => `retention.${role}`;
const retentionRoleKeys = ['retention.manager', 'retention.approver', 'retention.executor'] as const;
const retentionResourceTypes = Object.values(retentionRoleResourceTypes);
const supportedOwners = ['work', 'reports'] as const;
const now = () => new Date().toISOString();

function digest(value: unknown): string {
  return createHash('sha256').update(stableJson(value)).digest('hex');
}

function references(rows: readonly { id: string }[]): string[] {
  return rows.slice(0, 20).map(row => row.id);
}

function blocker(code: string, rows: readonly { id: string }[]): RetentionBlocker | null {
  return rows.length === 0 ? null : { code, count: rows.length, references: references(rows) };
}

function compact(blockers: Array<RetentionBlocker | null>): RetentionBlocker[] {
  return blockers.filter((value): value is RetentionBlocker => value !== null);
}

function sameMetadata(left: Record<string, number>, right: Record<string, number>): boolean {
  return stableJson(left) === stableJson(right);
}


function policyView(owner: RetentionOwner, row: PolicyRow | undefined): RetentionPolicyView {
  return row
    ? {
      owner, disposition: row.disposition, policyVersion: row.policyVersion, sealedAt: row.sealedAt,
      lastReviewId: row.lastReviewId, updatedAt: row.updatedAt,
    }
    : {
      owner, disposition: 'retain', policyVersion: 1, sealedAt: null, lastReviewId: null,
      updatedAt: new Date(0).toISOString(),
    };
}

function reviewReferences(row: ReviewRow): string[] {
  const cancellation = row.payload.cancellation;
  return cancellation ? [...cancellation.proposalIds, ...cancellation.previewIds].sort() : [];
}

function reviewView(row: ReviewRow): RetentionReviewView {
  return {
    id: row.id, owner: row.owner, operation: row.operation, status: row.status, requestHash: row.requestHash,
    reason: row.reason, requesterId: row.requesterId, approverId: row.approverId, rowVersion: row.rowVersion,
    failureCode: row.failureCode, objectReferences: reviewReferences(row), blockers: row.blockers, createdAt: row.createdAt,
    approvedAt: row.approvedAt, executedAt: row.executedAt,
  };
}

function tombstoneView(row: TombstoneRow): RetentionTombstoneView {
  return {
    owner: row.owner, historyDisposition: row.historyDisposition, retirementReviewId: row.retirementReviewId,
    retiredBy: row.retiredBy, retiredAt: row.retiredAt, externalDisposition: row.externalDisposition,
  };
}

function receiptView(row: ReceiptRow) {
  return {
    id: row.id, planId: row.planId, owner: row.owner, objectType: row.objectType,
    objectIds: [...row.objectIds], rowCounts: row.rowCounts, planHash: row.planHash,
    executedBy: row.executedBy, executedAt: row.executedAt,
  };
}

function planView(row: PlanRow, receiptId: string | null = null): PurgePlanView {
  return {
    id: row.id, owner: row.owner, objectType: row.objectType, objectIds: [...row.objectIds], status: row.status,
    planHash: row.planHash, requesterId: row.requesterId, approverId: row.approverId, executorId: row.executorId,
    policyVersion: row.policyVersion, graphVersion: row.graphVersion, authorizationVersion: row.authorizationVersion,
    rowVersion: row.rowVersion, rowCounts: row.rowCounts, objectVersions: row.objectVersions, disclosures: row.disclosures, blockers: row.blockers,
    failureCode: row.failureCode, receiptId, createdAt: row.createdAt, approvedAt: row.approvedAt,
    executedAt: row.executedAt,
  };
}

/** Historical reads use the original owner qualification unless an independently reviewed seal exists. */
export async function requireRetainedHistory(
  runtime: Runtime,
  db: TenantModuleExecutor,
  tenantId: string,
  owner: RetentionOwner,
): Promise<void> {
  try {
    await assertRuntimeDeploymentHistoricalReader(runtime, owner, db);
  } catch (error) {
    if (error instanceof DeploymentRuntimeError) throw new DomainError(403, error.code, error.message);
    throw error;
  }
  const [policy] = await db.select({ disposition: tenantHistoryPolicies.disposition }).from(tenantHistoryPolicies).where(and(
    eq(tenantHistoryPolicies.tenantId, tenantId), eq(tenantHistoryPolicies.owner, owner),
  ));
  if (policy?.disposition === 'sealed') {
    throw new DomainError(403, 'HISTORY_SEALED', '该业务模块的历史访问已经按已复核的保留策略封存');
  }
}

/** Metadata-only proof that an owner is sealed, disabled, and ready for its irreversible tenant retirement. */
export async function listOwnerRetirementBlockers(
  db: TenantModuleExecutor,
  tenantId: string,
  owner: RetentionOwner,
): Promise<RetentionBlocker[]> {
  return ownerRetirementBlockers(db, tenantId, owner, false);
}

async function ownerRetirementBlockers(
  db: TenantModuleExecutor,
  tenantId: string,
  owner: RetentionOwner,
  requireRetiredBinding: boolean,
): Promise<RetentionBlocker[]> {
  const [policy, ownerBindings, dependentBindings, jobs, activeInvocations, external, previews, pendingProposals, callbacks, codeConnectionRows, codeLinkRows, codeObservationRows, codeDecisionRows] = await Promise.all([
    db.select().from(tenantHistoryPolicies).where(and(eq(tenantHistoryPolicies.tenantId, tenantId), eq(tenantHistoryPolicies.owner, owner))).limit(1),
    db.select({
      id: tenantModuleBindings.moduleId, state: tenantModuleBindings.state, retiredAt: tenantModuleBindings.retiredAt,
    }).from(tenantModuleBindings).where(and(
      eq(tenantModuleBindings.tenantId, tenantId), eq(tenantModuleBindings.moduleId, owner),
    )).limit(1),
    db.select({ id: tenantModuleBindings.moduleId }).from(tenantModuleBindings).where(and(
      eq(tenantModuleBindings.tenantId, tenantId), isNull(tenantModuleBindings.retiredAt),
      sql`${owner} = any(${tenantModuleBindings.dependencies})`,
      inArray(tenantModuleBindings.state, ['enabled', 'enabling', 'draining', 'maintenance']),
    )),
    db.select({ id: moduleJobs.id }).from(moduleJobs).where(and(
      eq(moduleJobs.tenantId, tenantId), inArray(moduleJobs.status, ['queued', 'running', 'retry_wait']),
      or(eq(moduleJobs.owner, owner), eq(moduleJobs.sourceOwner, owner), sql`${owner} = any(${moduleJobs.requiredModuleIds})`),
    )),
    db.select({ id: moduleInvocations.id }).from(moduleInvocations).where(and(
      eq(moduleInvocations.tenantId, tenantId), eq(moduleInvocations.status, 'active'),
      or(eq(moduleInvocations.owner, owner), sql`${owner} = any(${moduleInvocations.usedModuleIds})`),
    )),
    db.select({ id: externalOperations.id }).from(externalOperations).where(and(
      eq(externalOperations.tenantId, tenantId),
      or(eq(externalOperations.owner, owner), eq(externalOperations.sourceOwner, owner), sql`${owner} = any(${externalOperations.requiredModuleIds})`),
      or(eq(externalOperations.status, 'unknown_external'), isNull(externalOperations.projectedAt), isNull(externalOperations.verificationStatus)),
    )),
    db.select({ id: notificationPreviews.id }).from(notificationPreviews).where(and(
      eq(notificationPreviews.tenantId, tenantId), eq(notificationPreviews.status, 'ready'),
      sql`${notificationPreviews.source}->'resource'->>'owner' = ${owner}`,
    )),
    owner === 'work'
      ? db.select({ id: proposals.id }).from(proposals).where(and(eq(proposals.tenantId, tenantId), eq(proposals.status, 'pending')))
      : Promise.resolve([] as Array<{ id: string }>),
    db.select({ id: feishuCallbackEvents.eventId }).from(feishuCallbackEvents).where(and(
      eq(feishuCallbackEvents.tenantId, tenantId), inArray(feishuCallbackEvents.status, ['queued', 'processing']),
      sql`exists (select 1 from notification_deliveries where notification_deliveries.id = ${feishuCallbackEvents.deliveryId}
        and notification_deliveries.tenant_id = ${feishuCallbackEvents.tenantId}
        and notification_deliveries.source->'resource'->>'owner' = ${owner})`,
    )),
    owner === 'work'
      ? db.select({ id: codeConnections.id }).from(codeConnections).where(eq(codeConnections.tenantId, tenantId))
      : Promise.resolve([] as Array<{ id: string }>),
    owner === 'work'
      ? db.select({ id: codePullLinks.id }).from(codePullLinks).where(eq(codePullLinks.tenantId, tenantId))
      : Promise.resolve([] as Array<{ id: string }>),
    owner === 'work'
      ? db.select({ id: codeObservations.id }).from(codeObservations).where(eq(codeObservations.tenantId, tenantId))
      : Promise.resolve([] as Array<{ id: string }>),
    owner === 'work'
      ? db.select({ id: codeReviewDecisions.id }).from(codeReviewDecisions).where(eq(codeReviewDecisions.tenantId, tenantId))
      : Promise.resolve([] as Array<{ id: string }>),
  ]);
  const binding = ownerBindings[0];
  const bindingReady = binding !== undefined && binding.state === 'disabled'
    && (requireRetiredBinding ? binding.retiredAt !== null : binding.retiredAt === null);
  return compact([
    !policy[0] || policy[0].disposition === 'retain' ? { code: 'HISTORY_RESPONSIBILITY_RETAINED', count: 1, references: [owner] } : null,
    bindingReady ? null : {
      code: requireRetiredBinding ? 'OWNER_BINDING_NOT_RETIRED' : 'OWNER_BINDING_NOT_READY_FOR_RETIREMENT',
      count: 1, references: [owner],
    },
    blocker('ENABLED_DEPENDENT_BINDING', dependentBindings),
    blocker('PENDING_OWNER_JOB', jobs),
    blocker('ACTIVE_OWNER_INVOCATION', activeInvocations),
    blocker('EXTERNAL_SETTLEMENT_REQUIRED', external),
    blocker('READY_NOTIFICATION_APPROVAL', previews),
    blocker('PENDING_WORK_APPROVAL', pendingProposals),
    blocker('PENDING_CALLBACK', callbacks),
    blocker('CODE_CONNECTION_RETAINED', codeConnectionRows),
    blocker('CODE_PULL_LINK_RETAINED', codeLinkRows),
    blocker('CODE_OBSERVATION_RETAINED', codeObservationRows),
    blocker('CODE_REVIEW_DECISION_RETAINED', codeDecisionRows),
  ]);
}

/** Deployment artifact removal additionally requires the immutable retirement and external-settlement evidence. */
export async function listOwnerArtifactRemovalBlockers(
  db: TenantModuleExecutor,
  tenantId: string,
  owner: RetentionOwner,
): Promise<RetentionBlocker[]> {
  const [blockers, tombstone] = await Promise.all([
    ownerRetirementBlockers(db, tenantId, owner, true),
    db.select({ externalDisposition: tenantRetirementTombstones.externalDisposition }).from(tenantRetirementTombstones).where(and(
      eq(tenantRetirementTombstones.tenantId, tenantId), eq(tenantRetirementTombstones.owner, owner),
    )).limit(1),
  ]);
  if (!tombstone[0]) {
    return [...blockers, { code: 'RETIREMENT_TOMBSTONE_REQUIRED', count: 1, references: [owner] }];
  }
  if (tombstone[0].externalDisposition !== 'verified_settled') {
    return [...blockers, { code: 'EXTERNAL_RETIREMENT_UNVERIFIED', count: 1, references: [owner] }];
  }
  return blockers;
}

export class ModuleRetentionService {
  constructor(private readonly runtime: Runtime) {}

  async requireHistoricalRead(actor: Actor, owner: RetentionOwner): Promise<void> {
    await requireRetainedHistory(this.runtime, this.runtime.db, actor.tenantId, owner);
  }

  async listOwnerRetirementBlockers(tenantId: string, owner: RetentionOwner): Promise<RetentionBlocker[]> {
    return listOwnerRetirementBlockers(this.runtime.db, tenantId, owner);
  }

  async overview(actor: Actor): Promise<RetentionOverview> {
    const [admin, actorGrants] = await Promise.all([
      hasOrganizationAdmin(this.runtime.db, actor),
      this.activeRetentionRoles(this.runtime.db, actor),
    ]);
    if (!admin && actorGrants.length === 0) {
      throw new DomainError(403, 'RETENTION_OVERVIEW_DENIED', '需要组织管理员或明确的保留治理角色才能查看治理概览');
    }
    const grants = await this.retentionGrantViews(this.runtime.db, actor.tenantId);
    const canManage = actorGrants.includes('manager');
    const canApprove = actorGrants.includes('approver');
    const canExecute = actorGrants.includes('executor');
    const canGovern = canManage || canApprove || canExecute;
    const policies = await this.loadPolicies(this.runtime.db, actor.tenantId);
    if (!canGovern) {
      return {
        actorId: actor.personId, canGrant: admin, canManage, canApprove, canExecute,
        grants, policies, tombstones: [], reviews: [], purgePlans: [],
      };
    }
    const [tombstones, reviews, plans, receipts] = await Promise.all([
      this.runtime.db.select().from(tenantRetirementTombstones).where(eq(tenantRetirementTombstones.tenantId, actor.tenantId)),
      this.runtime.db.select().from(tenantRetentionReviews).where(eq(tenantRetentionReviews.tenantId, actor.tenantId)).orderBy(sql`${tenantRetentionReviews.createdAt} desc`).limit(100),
      this.runtime.db.select().from(tenantPurgePlans).where(eq(tenantPurgePlans.tenantId, actor.tenantId)).orderBy(sql`${tenantPurgePlans.createdAt} desc`).limit(100),
      this.runtime.db.select().from(tenantPurgeReceipts).where(eq(tenantPurgeReceipts.tenantId, actor.tenantId)),
    ]);
    const receiptIds = new Map(receipts.map(receipt => [receipt.planId, receipt.id]));
    return {
      actorId: actor.personId, canGrant: admin, canManage, canApprove, canExecute,
      grants, policies, tombstones: tombstones.map(tombstoneView), reviews: reviews.map(reviewView),
      purgePlans: plans.map(plan => planView(plan, receiptIds.get(plan.id) ?? null)),
    };
  }

  async policy(actor: Actor, raw: unknown): Promise<RetentionPolicyOperationView> {
    const command = retentionPolicyCommandSchema.parse(raw);
    return this.governed(actor, async lock => {
      switch (command.kind) {
        case 'grant':
          await this.changeGrant(lock, actor, command);
          return { policy: null, review: null, tombstone: null, cancelled: { proposals: [], previews: [] } };
        case 'request_review':
          return this.requestReview(lock, actor, command);
        case 'approve_review':
          return this.approveReview(lock, actor, command);
        case 'execute_review':
          return this.executeReview(lock, actor, command);
        case 'reopen_history':
          return this.reopenHistory(lock, actor, command.owner, command.expectedPolicyVersion, command.reason);
      }
    });
  }

  async plan(actor: Actor, raw: unknown): Promise<PurgePlanView> {
    const input = purgePlanInputSchema.parse(raw);
    return this.governed(actor, async lock => {
      await this.requireRole(lock.tx, actor, 'manager');
      const policy = await this.policyFor(lock.tx, actor.tenantId, input.scope.owner);
      this.assertVersion(policy.policyVersion, input.expectedPolicyVersion, 'RETENTION_POLICY_VERSION_CONFLICT');
      const inspection = await this.inspectPurge(lock.tx, actor.tenantId, input.scope);
      const disclosures = {
        legalHoldAbsent: input.legalHoldAbsent, retentionBasis: input.retentionBasis,
        backupRecoveryAcknowledged: input.backupRecoveryAcknowledged, irreversibleAcknowledged: input.irreversibleAcknowledged,
      } as const;
      const planHash = digest({ scope: input.scope, policyVersion: policy.policyVersion, graphVersion: lock.graphVersion,
        authorizationVersion: lock.authorizationVersion, rowCounts: inspection.rowCounts, objectVersions: inspection.objectVersions, disclosures });
      const [created] = await lock.tx.insert(tenantPurgePlans).values({
        tenantId: actor.tenantId, requestId: input.requestId, owner: input.scope.owner, objectType: input.scope.type,
        objectIds: [...input.scope.objectIds].sort(), status: 'planned', planHash, requesterId: actor.personId,
        policyVersion: policy.policyVersion, graphVersion: lock.graphVersion, authorizationVersion: lock.authorizationVersion,
        rowCounts: inspection.rowCounts, objectVersions: inspection.objectVersions, blockers: inspection.blockers, disclosures,
      }).onConflictDoNothing().returning();
      if (created) return planView(created);
      const [existing] = await lock.tx.select().from(tenantPurgePlans).where(and(
        eq(tenantPurgePlans.tenantId, actor.tenantId), eq(tenantPurgePlans.requestId, input.requestId),
      )).for('update');
      if (!existing || existing.planHash !== planHash || existing.requesterId !== actor.personId) {
        throw new DomainError(409, 'PURGE_REQUEST_ID_CONFLICT', '请求 ID 已绑定到不同的数据清理计划');
      }
      return planView(existing, await this.receiptId(lock.tx, existing.id));
    });
  }

  async approve(actor: Actor, raw: unknown): Promise<PurgePlanView> {
    const input = purgeApprovalInputSchema.parse(raw);
    return this.governed(actor, async lock => {
      await this.requireRole(lock.tx, actor, 'approver');
      const plan = await this.lockPlan(lock.tx, actor.tenantId, input.planId);
      this.assertPlanInput(plan, input);
      if (plan.requesterId === actor.personId) throw new DomainError(403, 'PURGE_SELF_APPROVAL_DENIED', '清理请求人不能批准自己的数据清理计划');
      if (plan.status !== 'planned') throw new DomainError(409, 'PURGE_PLAN_NOT_PLANNED', '只有待批准的数据清理计划可以批准');
      const inspection = await this.inspectPurge(lock.tx, actor.tenantId, this.scopeOf(plan));
      const policy = await this.policyFor(lock.tx, actor.tenantId, plan.owner);
      const stale = !this.planCurrent(plan, lock, policy, inspection.rowCounts, inspection.objectVersions);
      if (stale || inspection.blockers.length > 0) {
        const [blocked] = await lock.tx.update(tenantPurgePlans).set({
          status: 'blocked', approverId: actor.personId, approvedAt: now(), blockers: inspection.blockers,
          failureCode: stale ? 'PURGE_PLAN_STALE' : 'PURGE_OBLIGATION_BLOCKED', rowVersion: sql`${tenantPurgePlans.rowVersion} + 1`,
        }).where(and(eq(tenantPurgePlans.id, plan.id), eq(tenantPurgePlans.rowVersion, plan.rowVersion))).returning();
        if (!blocked) throw new DomainError(409, 'PURGE_PLAN_VERSION_CONFLICT', '数据清理计划已被其他操作更新');
        return planView(blocked);
      }
      const [approved] = await lock.tx.update(tenantPurgePlans).set({
        status: 'approved', approverId: actor.personId, approvedAt: now(), blockers: [], rowVersion: sql`${tenantPurgePlans.rowVersion} + 1`,
      }).where(and(eq(tenantPurgePlans.id, plan.id), eq(tenantPurgePlans.rowVersion, plan.rowVersion))).returning();
      if (!approved) throw new DomainError(409, 'PURGE_PLAN_VERSION_CONFLICT', '数据清理计划已被其他操作更新');
      return planView(approved);
    });
  }

  async execute(actor: Actor, raw: unknown): Promise<PurgeExecutionResult> {
    const input = purgeExecutionInputSchema.parse(raw);
    try {
      return await this.executeApprovedPurge(actor, input);
    } catch (error) {
      if (error instanceof DomainError && error.code !== 'PURGE_DELETE_COUNT_CHANGED') throw error;
      return this.recordExecutionFailure(actor, input);
    }
  }

  private async executeApprovedPurge(actor: Actor, input: { planId: string; planHash: string; expectedVersion: number }): Promise<PurgeExecutionResult> {
    return this.governed(actor, async lock => {
      await this.requireRole(lock.tx, actor, 'executor');
      const plan = await this.lockPlan(lock.tx, actor.tenantId, input.planId);
      this.assertPlanInput(plan, input);
      if (plan.status !== 'approved' && plan.status !== 'failed') {
        throw new DomainError(409, 'PURGE_PLAN_NOT_EXECUTABLE', '只有已批准或可重试失败的数据清理计划可以执行');
      }
      const inspection = await this.inspectPurge(lock.tx, actor.tenantId, this.scopeOf(plan));
      const policy = await this.policyFor(lock.tx, actor.tenantId, plan.owner);
      const stale = !this.planCurrent(plan, lock, policy, inspection.rowCounts, inspection.objectVersions);
      if (stale || inspection.blockers.length > 0) {
        const [blocked] = await lock.tx.update(tenantPurgePlans).set({
          status: 'blocked', blockers: inspection.blockers, failureCode: stale ? 'PURGE_PLAN_STALE' : 'PURGE_OBLIGATION_BLOCKED',
          rowVersion: sql`${tenantPurgePlans.rowVersion} + 1`,
        }).where(and(eq(tenantPurgePlans.id, plan.id), eq(tenantPurgePlans.rowVersion, plan.rowVersion))).returning();
        if (!blocked) throw new DomainError(409, 'PURGE_PLAN_VERSION_CONFLICT', '数据清理计划已被其他操作更新');
        return { plan: planView(blocked), receipt: null };
      }
      const [executing] = await lock.tx.update(tenantPurgePlans).set({
        status: 'executing', executorId: actor.personId, blockers: [], failureCode: null,
        rowVersion: sql`${tenantPurgePlans.rowVersion} + 1`,
      }).where(and(eq(tenantPurgePlans.id, plan.id), eq(tenantPurgePlans.rowVersion, plan.rowVersion))).returning();
      if (!executing) throw new DomainError(409, 'PURGE_PLAN_VERSION_CONFLICT', '数据清理计划已被其他操作更新');
      const actualCounts = await this.deleteScope(lock.tx, actor.tenantId, this.scopeOf(executing));
      if (!sameMetadata(executing.rowCounts, actualCounts)) {
        throw new DomainError(409, 'PURGE_DELETE_COUNT_CHANGED', '实际删除行数与已批准计划不符，事务已拒绝提交');
      }
      const [receipt] = await lock.tx.insert(tenantPurgeReceipts).values({
        tenantId: actor.tenantId, planId: executing.id, owner: executing.owner, objectType: executing.objectType,
        objectIds: [...executing.objectIds], rowCounts: actualCounts, planHash: executing.planHash,
        executedBy: actor.personId,
      }).returning();
      if (!receipt) throw new Error('Purge receipt insertion returned no record');
      const [completed] = await lock.tx.update(tenantPurgePlans).set({
        status: 'executed', executedAt: now(), rowVersion: sql`${tenantPurgePlans.rowVersion} + 1`,
      }).where(and(eq(tenantPurgePlans.id, executing.id), eq(tenantPurgePlans.rowVersion, executing.rowVersion))).returning();
      if (!completed) throw new DomainError(409, 'PURGE_PLAN_VERSION_CONFLICT', '数据清理计划完成状态已被其他操作更新');
      await this.audit(lock.tx, actor, 'retention.purge.executed', receipt.id, { planId: completed.id, owner: completed.owner, objectType: completed.objectType, objectIds: completed.objectIds, rowCounts: actualCounts });
      return { plan: planView(completed, receipt.id), receipt: receiptView(receipt) };
    });
  }
  private async recordExecutionFailure(actor: Actor, input: { planId: string; planHash: string; expectedVersion: number }): Promise<PurgeExecutionResult> {
    return this.governed(actor, async lock => {
      await this.requireRole(lock.tx, actor, 'executor');
      const plan = await this.lockPlan(lock.tx, actor.tenantId, input.planId);
      this.assertPlanInput(plan, input);
      if (plan.status !== 'approved' && plan.status !== 'failed') {
        throw new DomainError(409, 'PURGE_PLAN_NOT_EXECUTABLE', '数据清理计划不再处于可恢复的执行状态');
      }
      const [failed] = await lock.tx.update(tenantPurgePlans).set({
        status: 'failed', failureCode: 'PURGE_EXECUTION_FAILED', rowVersion: sql`${tenantPurgePlans.rowVersion} + 1`,
      }).where(and(eq(tenantPurgePlans.id, plan.id), eq(tenantPurgePlans.rowVersion, plan.rowVersion))).returning();
      if (!failed) throw new DomainError(409, 'PURGE_PLAN_VERSION_CONFLICT', '数据清理计划已被其他操作更新');
      await this.audit(lock.tx, actor, 'retention.purge.failed', failed.id, { planId: failed.id, owner: failed.owner, objectType: failed.objectType });
      return { plan: planView(failed), receipt: null };
    });
  }


  private async governed<T>(actor: Actor, callback: (lock: Lock) => Promise<T>): Promise<T> {
    return this.runtime.db.transaction(async tx => {
      const graph = await lockTenantModuleGraph(tx, actor.tenantId, 'write');
      const [tenant] = await tx.select({ authorizationVersion: tenants.authorizationVersion }).from(tenants)
        .where(eq(tenants.id, actor.tenantId)).for('update');
      if (!tenant) throw new DomainError(403, 'TENANT_NOT_FOUND', '当前租户不可用');
      const [person] = await tx.select({ id: people.id }).from(people).where(and(
        eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId), eq(people.active, true),
      )).for('share');
      if (!person) throw new DomainError(403, 'ACTOR_INACTIVE', '当前人员不可用或已停用');
      return callback({ tx, graphVersion: graph.version, authorizationVersion: tenant.authorizationVersion });
    });
  }
  private async activeRetentionRoles(db: TenantModuleExecutor, actor: Actor): Promise<RetentionRole[]> {
    const rows = await db.select({ roleKey: roleGrants.roleKey, resourceType: roleGrants.resourceType }).from(roleGrants).innerJoin(people, and(
      eq(people.tenantId, roleGrants.tenantId), eq(people.id, roleGrants.personId),
    )).where(and(
      eq(roleGrants.tenantId, actor.tenantId), eq(roleGrants.personId, actor.personId),
      eq(roleGrants.resourceId, actor.tenantId), eq(roleGrants.scopeVersion, 0),
      eq(roleGrants.includeDescendants, false), eq(people.active, true), inArray(roleGrants.roleKey, retentionRoleKeys),
      inArray(roleGrants.resourceType, retentionResourceTypes), or(isNull(roleGrants.validUntil), sql`${roleGrants.validUntil} > now()`),
    ));
    return rows.flatMap(row => {
      const role = row.roleKey.slice('retention.'.length) as RetentionRole;
      return retentionRoleResourceTypes[role] === row.resourceType ? [role] : [];
    });
  }

  private async retentionGrantViews(db: TenantModuleExecutor, tenantId: string) {
    const rows = await db.select({
      personId: roleGrants.personId, roleKey: roleGrants.roleKey, resourceType: roleGrants.resourceType,
      rowVersion: roleGrants.rowVersion, active: people.active, validUntil: roleGrants.validUntil,
    }).from(roleGrants).innerJoin(people, and(eq(people.tenantId, roleGrants.tenantId), eq(people.id, roleGrants.personId)))
      .where(and(eq(roleGrants.tenantId, tenantId), eq(roleGrants.resourceId, tenantId), eq(roleGrants.scopeVersion, 0),
        inArray(roleGrants.roleKey, retentionRoleKeys), inArray(roleGrants.resourceType, retentionResourceTypes)));
    return rows.flatMap(row => {
      const role = row.roleKey.slice('retention.'.length) as RetentionRole;
      const active = row.active && (row.validUntil === null || Date.parse(row.validUntil) > Date.now());
      return retentionRoleResourceTypes[role] === row.resourceType
        ? [{ personId: row.personId, role, rowVersion: row.rowVersion, active }]
        : [];
    });
  }

  private async requireRole(tx: Tx, actor: Actor, role: RetentionRole): Promise<void> {
    if (!(await this.activeRetentionRoles(tx, actor)).includes(role)) {
      throw new DomainError(403, `RETENTION_${role.toUpperCase()}_REQUIRED`, '当前操作需要明确授予的保留治理角色');
    }
  }

  private async changeGrant(lock: Lock, actor: Actor, command: Extract<RetentionPolicyCommand, { kind: 'grant' }>): Promise<void> {
    if (!await hasOrganizationAdmin(lock.tx, actor)) {
      throw new DomainError(403, 'ORG_ADMIN_REQUIRED', '只有组织管理员可以授予保留治理角色');
    }
    if (command.personId === actor.personId) throw new DomainError(403, 'RETENTION_SELF_GRANT_DENIED', '组织管理员不能向自己授予保留治理角色');
    const [target] = await lock.tx.select({ id: people.id, active: people.active }).from(people).where(and(
      eq(people.tenantId, actor.tenantId), eq(people.id, command.personId),
    )).for('update');
    if (!target) throw new DomainError(404, 'PERSON_NOT_FOUND', '人员不存在');
    if (!target.active && command.enabled) throw new DomainError(409, 'RETENTION_GRANT_TARGET_INACTIVE', '不能向已停用人员授予保留治理角色');
    const roleKey = retentionRoleKey(command.role);
    const resourceType = retentionRoleResourceTypes[command.role];
    const [existing] = await lock.tx.select().from(roleGrants).where(and(
      eq(roleGrants.tenantId, actor.tenantId), eq(roleGrants.personId, command.personId), eq(roleGrants.roleKey, roleKey),
      eq(roleGrants.resourceType, resourceType), eq(roleGrants.resourceId, actor.tenantId), eq(roleGrants.scopeVersion, 0),
    )).for('update');
    if (command.enabled) {
      if (!existing) {
        if (command.expectedVersion !== null) throw new DomainError(409, 'RETENTION_GRANT_VERSION_CONFLICT', '角色授权版本已变化');
        await lock.tx.insert(roleGrants).values({ tenantId: actor.tenantId, personId: command.personId, roleKey,
          resourceType, resourceId: actor.tenantId, scopeVersion: 0, includeDescendants: false });
      } else {
        this.assertVersion(existing.rowVersion, command.expectedVersion, 'RETENTION_GRANT_VERSION_CONFLICT');
        await lock.tx.update(roleGrants).set({ validUntil: null, includeDescendants: false, rowVersion: sql`${roleGrants.rowVersion} + 1` })
          .where(and(eq(roleGrants.id, existing.id), eq(roleGrants.rowVersion, existing.rowVersion)));
      }
    } else {
      if (!existing) throw new DomainError(404, 'RETENTION_GRANT_NOT_FOUND', '保留治理角色授权不存在');
      this.assertVersion(existing.rowVersion, command.expectedVersion, 'RETENTION_GRANT_VERSION_CONFLICT');
      await lock.tx.delete(roleGrants).where(and(eq(roleGrants.id, existing.id), eq(roleGrants.rowVersion, existing.rowVersion)));
    }
    await advanceAuthorizationVersionUnderTenantGraphLock(lock.tx, actor.tenantId, 'RETENTION_GRANT_CHANGED');
    await this.audit(lock.tx, actor, command.enabled ? 'retention.grant.created' : 'retention.grant.revoked', command.personId, { role: command.role });
  }

  private async requestReview(lock: Lock, actor: Actor, command: Extract<RetentionPolicyCommand, { kind: 'request_review' }>): Promise<RetentionPolicyOperationView> {
    await this.requireRole(lock.tx, actor, 'manager');
    const policy = await this.policyFor(lock.tx, actor.tenantId, command.owner);
    this.assertVersion(policy.policyVersion, command.expectedPolicyVersion, 'RETENTION_POLICY_VERSION_CONFLICT');
    const payload = command.cancellation ? { cancellation: { proposalIds: [...command.cancellation.proposalIds].sort(), previewIds: [...command.cancellation.previewIds].sort() } } : {};
    const requestHash = digest({ owner: command.owner, operation: command.operation, reason: command.reason, payload,
      policyVersion: policy.policyVersion, graphVersion: lock.graphVersion, authorizationVersion: lock.authorizationVersion });
    const [created] = await lock.tx.insert(tenantRetentionReviews).values({
      tenantId: actor.tenantId, requestId: command.requestId, owner: command.owner, operation: command.operation,
      requestHash, reason: command.reason, payload, requesterId: actor.personId, policyVersion: policy.policyVersion,
      graphVersion: lock.graphVersion, authorizationVersion: lock.authorizationVersion,
    }).onConflictDoNothing().returning();
    const review = created ?? (await lock.tx.select().from(tenantRetentionReviews).where(and(
      eq(tenantRetentionReviews.tenantId, actor.tenantId), eq(tenantRetentionReviews.requestId, command.requestId),
    )).for('update'))[0];
    if (!review || review.requestHash !== requestHash || review.requesterId !== actor.personId) {
      throw new DomainError(409, 'RETENTION_REQUEST_ID_CONFLICT', '请求 ID 已绑定到不同的保留治理复核');
    }
    await this.audit(lock.tx, actor, 'retention.review.requested', review.id, { owner: review.owner, operation: review.operation, requestHash: review.requestHash });
    return { policy, review: reviewView(review), tombstone: null, cancelled: { proposals: [], previews: [] } };
  }

  private async approveReview(lock: Lock, actor: Actor, command: Extract<RetentionPolicyCommand, { kind: 'approve_review' }>): Promise<RetentionPolicyOperationView> {
    await this.requireRole(lock.tx, actor, 'approver');
    const review = await this.lockReview(lock.tx, actor.tenantId, command.reviewId);
    this.assertReviewInput(review, command);
    if (review.requesterId === actor.personId) throw new DomainError(403, 'RETENTION_SELF_APPROVAL_DENIED', '申请人不能批准自己的保留治理复核');
    if (review.status !== 'pending') throw new DomainError(409, 'RETENTION_REVIEW_NOT_PENDING', '只有待批准复核可以批准');
    const policy = await this.policyFor(lock.tx, actor.tenantId, review.owner);
    if (review.policyVersion !== policy.policyVersion || review.graphVersion !== lock.graphVersion || review.authorizationVersion !== lock.authorizationVersion) {
      return this.blockReview(lock, actor, review, policy, 'RETENTION_REVIEW_STALE', []);
    }
    if (review.operation === 'retire_owner') {
      const blockers = await listOwnerRetirementBlockers(lock.tx, actor.tenantId, review.owner);
      if (blockers.length > 0) return this.blockReview(lock, actor, review, policy, 'RETIREMENT_OBLIGATION_BLOCKED', blockers);
    }
    const [approved] = await lock.tx.update(tenantRetentionReviews).set({
      status: 'approved', approverId: actor.personId, approvedAt: now(), rowVersion: sql`${tenantRetentionReviews.rowVersion} + 1`,
    }).where(and(eq(tenantRetentionReviews.id, review.id), eq(tenantRetentionReviews.rowVersion, review.rowVersion))).returning();
    if (!approved) throw new DomainError(409, 'RETENTION_REVIEW_VERSION_CONFLICT', '保留治理复核已被其他操作更新');
    await this.audit(lock.tx, actor, 'retention.review.approved', approved.id, { owner: approved.owner, operation: approved.operation, requestHash: approved.requestHash });
    return { policy, review: reviewView(approved), tombstone: null, cancelled: { proposals: [], previews: [] } };
  }

  private async executeReview(lock: Lock, actor: Actor, command: Extract<RetentionPolicyCommand, { kind: 'execute_review' }>): Promise<RetentionPolicyOperationView> {
    await this.requireRole(lock.tx, actor, 'executor');
    const review = await this.lockReview(lock.tx, actor.tenantId, command.reviewId);
    this.assertReviewInput(review, command);
    if (review.status !== 'approved') throw new DomainError(409, 'RETENTION_REVIEW_NOT_EXECUTABLE', '只有已批准复核可以执行');
    let policy = await this.policyFor(lock.tx, actor.tenantId, review.owner);
    if (review.policyVersion !== policy.policyVersion || review.graphVersion !== lock.graphVersion || review.authorizationVersion !== lock.authorizationVersion) {
      return this.blockReview(lock, actor, review, policy, 'RETENTION_REVIEW_STALE', []);
    }
    let tombstone: TombstoneRow | null = null;
    let cancelled = { proposals: [] as string[], previews: [] as string[] };
    if (review.operation === 'seal_history') {
      policy = await this.setDisposition(lock.tx, actor, review.owner, policy, 'sealed', review.id, review.reason);
    } else if (review.operation === 'retire_owner') {
      const blockers = await listOwnerRetirementBlockers(lock.tx, actor.tenantId, review.owner);
      if (blockers.length > 0) return this.blockReview(lock, actor, review, policy, 'RETIREMENT_OBLIGATION_BLOCKED', blockers);
      if (policy.disposition !== 'sealed') return this.blockReview(lock, actor, review, policy, 'HISTORY_RESPONSIBILITY_RETAINED', [{ code: 'HISTORY_RESPONSIBILITY_RETAINED', count: 1, references: [review.owner] }]);
      const retiredAt = now();
      const [binding] = await lock.tx.select().from(tenantModuleBindings).where(and(
        eq(tenantModuleBindings.tenantId, actor.tenantId), eq(tenantModuleBindings.moduleId, review.owner),
      )).for('update');
      if (!binding || binding.state !== 'disabled' || binding.retiredAt !== null) {
        throw new DomainError(409, 'OWNER_BINDING_RETIREMENT_CONFLICT', 'owner 绑定不再处于可退役状态，请重新核对治理审阅');
      }
      const [retiredBinding] = await lock.tx.update(tenantModuleBindings).set({
        retiredAt, epoch: binding.epoch + 1, rowVersion: binding.rowVersion + 1,
        updatedBy: actor.personId, updatedAt: retiredAt,
      }).where(and(
        eq(tenantModuleBindings.tenantId, actor.tenantId), eq(tenantModuleBindings.moduleId, review.owner),
        eq(tenantModuleBindings.rowVersion, binding.rowVersion),
      )).returning();
      if (!retiredBinding) throw new DomainError(409, 'OWNER_BINDING_RETIREMENT_CONFLICT', 'owner 绑定在退役期间已变化');
      const [retiredGraph] = await lock.tx.update(tenantModuleGraphs).set({
        version: lock.graphVersion + 1, updatedAt: retiredAt,
      }).where(and(
        eq(tenantModuleGraphs.tenantId, actor.tenantId), eq(tenantModuleGraphs.version, lock.graphVersion),
      )).returning();
      if (!retiredGraph) throw new DomainError(409, 'MODULE_GRAPH_VERSION_CONFLICT', '模块图在退役期间已变化');
      const [inserted] = await lock.tx.insert(tenantRetirementTombstones).values({
        tenantId: actor.tenantId, owner: review.owner, historyDisposition: 'sealed', retirementReviewId: review.id,
        retiredBy: actor.personId, externalDisposition: 'retained', retiredAt,
      }).onConflictDoNothing().returning();
      tombstone = inserted ?? (await lock.tx.select().from(tenantRetirementTombstones).where(and(
        eq(tenantRetirementTombstones.tenantId, actor.tenantId), eq(tenantRetirementTombstones.owner, review.owner),
      )).for('update'))[0] ?? null;
      await advanceAuthorizationVersionUnderTenantGraphLock(lock.tx, actor.tenantId, 'RETENTION_OWNER_RETIRED');
      await this.audit(lock.tx, actor, 'retention.owner.retired', review.id, {
        owner: review.owner, reviewId: review.id, bindingEpoch: retiredBinding.epoch, graphVersion: retiredGraph.version,
      });
    } else if (review.operation === 'cancel_inexecutable') {
      cancelled = await this.cancelInexecutable(lock.tx, actor, review);
    } else if (review.operation === 'retire_external') {
      const external = (await listOwnerRetirementBlockers(lock.tx, actor.tenantId, review.owner))
        .filter(item => item.code === 'EXTERNAL_SETTLEMENT_REQUIRED' || item.code === 'PENDING_CALLBACK');
      if (external.length > 0) return this.blockReview(lock, actor, review, policy, 'EXTERNAL_SETTLEMENT_REQUIRED', external);
      const [current] = await lock.tx.select().from(tenantRetirementTombstones).where(and(
        eq(tenantRetirementTombstones.tenantId, actor.tenantId), eq(tenantRetirementTombstones.owner, review.owner),
      )).for('update');
      if (!current) return this.blockReview(lock, actor, review, policy, 'RETIREMENT_TOMBSTONE_REQUIRED', [{ code: 'RETIREMENT_TOMBSTONE_REQUIRED', count: 1, references: [review.owner] }]);
      const [updated] = await lock.tx.update(tenantRetirementTombstones).set({ externalDisposition: 'verified_settled' })
        .where(and(eq(tenantRetirementTombstones.tenantId, actor.tenantId), eq(tenantRetirementTombstones.owner, review.owner))).returning();
      tombstone = updated ?? current;
    }
    const [executed] = await lock.tx.update(tenantRetentionReviews).set({
      status: 'executed', executedAt: now(), rowVersion: sql`${tenantRetentionReviews.rowVersion} + 1`,
    }).where(and(eq(tenantRetentionReviews.id, review.id), eq(tenantRetentionReviews.rowVersion, review.rowVersion))).returning();
    if (!executed) throw new DomainError(409, 'RETENTION_REVIEW_VERSION_CONFLICT', '保留治理复核已被其他操作更新');
    await this.audit(lock.tx, actor, 'retention.review.executed', executed.id, { owner: executed.owner, operation: executed.operation, requestHash: executed.requestHash, cancelled });
    return { policy, review: reviewView(executed), tombstone: tombstone ? tombstoneView(tombstone) : null, cancelled };
  }

  private async reopenHistory(lock: Lock, actor: Actor, owner: RetentionOwner, expectedVersion: number, reason: string): Promise<RetentionPolicyOperationView> {
    await this.requireRole(lock.tx, actor, 'manager');
    const [tombstone] = await lock.tx.select({ owner: tenantRetirementTombstones.owner }).from(tenantRetirementTombstones).where(and(
      eq(tenantRetirementTombstones.tenantId, actor.tenantId), eq(tenantRetirementTombstones.owner, owner),
    )).for('update');
    if (tombstone) throw new DomainError(409, 'RETIRED_OWNER_HISTORY_FIXED', '已退役 owner 的历史责任不能通过重新启用策略自动恢复');
    const current = await this.policyFor(lock.tx, actor.tenantId, owner);
    this.assertVersion(current.policyVersion, expectedVersion, 'RETENTION_POLICY_VERSION_CONFLICT');
    if (current.disposition === 'retain') return { policy: current, review: null, tombstone: null, cancelled: { proposals: [], previews: [] } };
    const policy = await this.setDisposition(lock.tx, actor, owner, current, 'retain', null, reason);
    return { policy, review: null, tombstone: null, cancelled: { proposals: [], previews: [] } };
  }

  private async setDisposition(
    tx: Tx,
    actor: Actor,
    owner: RetentionOwner,
    current: RetentionPolicyView,
    disposition: HistoryDisposition,
    reviewId: string | null,
    reason: string | null,
  ): Promise<RetentionPolicyView> {
    const updatedAt = now();
    let row: PolicyRow | undefined;
    if (current.lastReviewId === null && current.updatedAt === new Date(0).toISOString()) {
      [row] = await tx.insert(tenantHistoryPolicies).values({
        tenantId: actor.tenantId, owner, disposition, policyVersion: current.policyVersion + 1,
        sealedAt: disposition === 'sealed' ? updatedAt : null, lastReviewId: reviewId, updatedBy: actor.personId, updatedAt,
      }).returning();
    } else {
      [row] = await tx.update(tenantHistoryPolicies).set({
        disposition, policyVersion: sql`${tenantHistoryPolicies.policyVersion} + 1`, sealedAt: disposition === 'sealed' ? updatedAt : null,
        lastReviewId: reviewId, updatedBy: actor.personId, updatedAt,
      }).where(and(eq(tenantHistoryPolicies.tenantId, actor.tenantId), eq(tenantHistoryPolicies.owner, owner),
        eq(tenantHistoryPolicies.policyVersion, current.policyVersion))).returning();
    }
    if (!row) throw new DomainError(409, 'RETENTION_POLICY_VERSION_CONFLICT', '历史保留策略已被其他操作更新');
    await advanceAuthorizationVersionUnderTenantGraphLock(tx, actor.tenantId, disposition === 'sealed' ? 'RETENTION_HISTORY_SEALED' : 'RETENTION_HISTORY_REOPENED');
    await this.audit(tx, actor, disposition === 'sealed' ? 'retention.history.sealed' : 'retention.history.reopened', row.tenantId, { owner, policyVersion: row.policyVersion, reviewId, reason });
    return policyView(owner, row);
  }

  private async blockReview(lock: Lock, actor: Actor, review: ReviewRow, policy: RetentionPolicyView, failureCode: string, blockers: RetentionBlocker[]): Promise<RetentionPolicyOperationView> {
    const [blocked] = await lock.tx.update(tenantRetentionReviews).set({
      status: 'blocked', approverId: review.approverId ?? actor.personId, approvedAt: review.approvedAt ?? now(), blockers, failureCode,
      rowVersion: sql`${tenantRetentionReviews.rowVersion} + 1`,
    }).where(and(eq(tenantRetentionReviews.id, review.id), eq(tenantRetentionReviews.rowVersion, review.rowVersion))).returning();
    if (!blocked) throw new DomainError(409, 'RETENTION_REVIEW_VERSION_CONFLICT', '保留治理复核已被其他操作更新');
    await this.audit(lock.tx, actor, 'retention.review.blocked', blocked.id, { owner: blocked.owner, operation: blocked.operation, failureCode, blockers });
    return { policy, review: reviewView(blocked), tombstone: null, cancelled: { proposals: [], previews: [] } };
  }

  private async cancelInexecutable(tx: Tx, actor: Actor, review: ReviewRow): Promise<{ proposals: string[]; previews: string[] }> {
    const cancellation = review.payload.cancellation;
    if (!cancellation) throw new DomainError(409, 'RETENTION_CANCELLATION_SCOPE_MISSING', '复核未固定待取消批准对象');
    if (review.owner !== 'work' && cancellation.proposalIds.length > 0) {
      throw new DomainError(409, 'RETENTION_CANCELLATION_SCOPE_INVALID', '只有 Work 退役可以取消工作提案');
    }
    const [proposalRows, previewRows, bindings] = await Promise.all([
      cancellation.proposalIds.length === 0 ? Promise.resolve([] as Array<{ id: string; status: string; workEpoch: number | null }>) : tx.select({
        id: proposals.id, status: proposals.status, workEpoch: proposals.workEpoch,
      }).from(proposals).where(and(
        eq(proposals.tenantId, actor.tenantId), inArray(proposals.id, cancellation.proposalIds),
      )).for('update'),
      cancellation.previewIds.length === 0 ? Promise.resolve([] as Array<{ id: string; status: string; moduleEpochs: Record<string, number> | null }>) : tx.select({
        id: notificationPreviews.id, status: notificationPreviews.status, moduleEpochs: notificationPreviews.moduleEpochs,
      }).from(notificationPreviews).where(and(
        eq(notificationPreviews.tenantId, actor.tenantId), inArray(notificationPreviews.id, cancellation.previewIds),
        sql`${notificationPreviews.source}->'resource'->>'owner' = ${review.owner}`,
      )).for('update'),
      tx.select({
        moduleId: tenantModuleBindings.moduleId, epoch: tenantModuleBindings.epoch,
        state: tenantModuleBindings.state, retiredAt: tenantModuleBindings.retiredAt,
      }).from(tenantModuleBindings).where(eq(tenantModuleBindings.tenantId, actor.tenantId)).for('share'),
    ]);
    const bindingsById = new Map(bindings.map(binding => [binding.moduleId, binding]));
    const staleProposal = (proposal: { workEpoch: number | null }) => {
      const work = bindingsById.get('work');
      return !work || work.retiredAt !== null || work.state !== 'enabled' || proposal.workEpoch !== work.epoch;
    };
    const stalePreview = (preview: { moduleEpochs: Record<string, number> | null }) => preview.moduleEpochs === null
      || Object.entries(preview.moduleEpochs).some(([moduleId, epoch]) => {
        const binding = bindingsById.get(moduleId);
        return !Number.isSafeInteger(epoch) || epoch <= 0 || !binding || binding.retiredAt !== null
          || binding.state !== 'enabled' || binding.epoch !== epoch;
      });
    if (proposalRows.length !== cancellation.proposalIds.length || previewRows.length !== cancellation.previewIds.length
      || proposalRows.some(row => row.status !== 'pending' || !staleProposal(row))
      || previewRows.some(row => row.status !== 'ready' || !stalePreview(row))) {
      throw new DomainError(409, 'RETENTION_CANCELLATION_SCOPE_STALE', '仅可取消已因模块版本或状态变化而无法执行的待批准对象；未执行任何取消');
    }
    const [proposalsCancelled, previewsCancelled] = await Promise.all([
      cancellation.proposalIds.length === 0 ? Promise.resolve([] as Array<{ id: string }>) : tx.update(proposals).set({ status: 'rejected' })
        .where(and(eq(proposals.tenantId, actor.tenantId), inArray(proposals.id, cancellation.proposalIds), eq(proposals.status, 'pending'))).returning({ id: proposals.id }),
      cancellation.previewIds.length === 0 ? Promise.resolve([] as Array<{ id: string }>) : tx.update(notificationPreviews).set({ status: 'cancelled' })
        .where(and(eq(notificationPreviews.tenantId, actor.tenantId), inArray(notificationPreviews.id, cancellation.previewIds), eq(notificationPreviews.status, 'ready'))).returning({ id: notificationPreviews.id }),
    ]);
    if (proposalsCancelled.length !== cancellation.proposalIds.length || previewsCancelled.length !== cancellation.previewIds.length) {
      throw new DomainError(409, 'RETENTION_CANCELLATION_SCOPE_STALE', '待取消批准在锁定后变化；事务已拒绝提交');
    }
    return { proposals: proposalsCancelled.map(row => row.id).sort(), previews: previewsCancelled.map(row => row.id).sort() };
  }

  private async policyFor(tx: Tx, tenantId: string, owner: RetentionOwner): Promise<RetentionPolicyView> {
    const [row] = await tx.select().from(tenantHistoryPolicies).where(and(
      eq(tenantHistoryPolicies.tenantId, tenantId), eq(tenantHistoryPolicies.owner, owner),
    )).for('update');
    return policyView(owner, row);
  }

  private async loadPolicies(db: TenantModuleExecutor, tenantId: string): Promise<RetentionPolicyView[]> {
    const rows = await db.select().from(tenantHistoryPolicies).where(eq(tenantHistoryPolicies.tenantId, tenantId));
    const byOwner = new Map(rows.map(row => [row.owner, row]));
    return supportedOwners.map(owner => policyView(owner, byOwner.get(owner)));
  }

  private async lockReview(tx: Tx, tenantId: string, id: string): Promise<ReviewRow> {
    const [review] = await tx.select().from(tenantRetentionReviews).where(and(
      eq(tenantRetentionReviews.tenantId, tenantId), eq(tenantRetentionReviews.id, id),
    )).for('update');
    if (!review) throw new DomainError(404, 'RETENTION_REVIEW_NOT_FOUND', '保留治理复核不存在');
    return review;
  }

  private async lockPlan(tx: Tx, tenantId: string, id: string): Promise<PlanRow> {
    const [plan] = await tx.select().from(tenantPurgePlans).where(and(
      eq(tenantPurgePlans.tenantId, tenantId), eq(tenantPurgePlans.id, id),
    )).for('update');
    if (!plan) throw new DomainError(404, 'PURGE_PLAN_NOT_FOUND', '数据清理计划不存在');
    return plan;
  }

  private assertVersion(actual: number, expected: number | null, code: string): void {
    if (expected === null || actual !== expected) throw new DomainError(409, code, '治理记录版本已变化，请刷新后重试');
  }

  private assertReviewInput(review: ReviewRow, input: { reviewHash: string; expectedVersion: number }): void {
    if (review.requestHash !== input.reviewHash) throw new DomainError(409, 'RETENTION_REVIEW_HASH_CONFLICT', '复核哈希与待复核治理内容不一致');
    this.assertVersion(review.rowVersion, input.expectedVersion, 'RETENTION_REVIEW_VERSION_CONFLICT');
  }

  private assertPlanInput(plan: PlanRow, input: { planHash: string; expectedVersion: number }): void {
    if (plan.planHash !== input.planHash) throw new DomainError(409, 'PURGE_PLAN_HASH_CONFLICT', '清理计划哈希与待批准内容不一致');
    this.assertVersion(plan.rowVersion, input.expectedVersion, 'PURGE_PLAN_VERSION_CONFLICT');
  }

  private scopeOf(plan: PlanRow): RetentionObjectScope {
    return plan.owner === 'work'
      ? { owner: 'work', type: 'issue', objectIds: [...plan.objectIds] }
      : { owner: 'reports', type: 'report', objectIds: [...plan.objectIds] };
  }

  private planCurrent(
    plan: PlanRow,
    lock: Lock,
    policy: RetentionPolicyView,
    rowCounts: Record<string, number>,
    objectVersions: Record<string, number>,
  ): boolean {
    return plan.policyVersion === policy.policyVersion && plan.graphVersion === lock.graphVersion
      && plan.authorizationVersion === lock.authorizationVersion && sameMetadata(plan.rowCounts, rowCounts)
      && sameMetadata(plan.objectVersions, objectVersions);
  }

  private async inspectPurge(tx: Tx, tenantId: string, scope: RetentionObjectScope): Promise<{ rowCounts: Record<string, number>; objectVersions: Record<string, number>; blockers: RetentionBlocker[] }> {
    const ids = [...scope.objectIds];
    const objectIdList = sql.join(ids.map(id => sql`${id}`), sql`, `);
    const [ownerObjects, jobs, invocations, external, previews, deliveries, notificationRows, callbacks] = await Promise.all([
      scope.owner === 'work'
        ? tx.select({ id: issues.id, rowVersion: issues.rowVersion }).from(issues).where(and(eq(issues.tenantId, tenantId), inArray(issues.id, ids)))
        : tx.select({ id: reports.id, rowVersion: reports.rowVersion }).from(reports).where(and(eq(reports.tenantId, tenantId), inArray(reports.id, ids))),
      tx.select({ id: moduleJobs.id }).from(moduleJobs).where(and(eq(moduleJobs.tenantId, tenantId), inArray(moduleJobs.status, ['queued', 'running', 'retry_wait']),
        or(eq(moduleJobs.owner, scope.owner), eq(moduleJobs.sourceOwner, scope.owner), sql`${scope.owner} = any(${moduleJobs.requiredModuleIds})`))),
      tx.select({ id: moduleInvocations.id }).from(moduleInvocations).where(and(eq(moduleInvocations.tenantId, tenantId), eq(moduleInvocations.status, 'active'),
        or(eq(moduleInvocations.owner, scope.owner), sql`${scope.owner} = any(${moduleInvocations.usedModuleIds})`))),
      tx.select({ id: externalOperations.id }).from(externalOperations).where(and(
        eq(externalOperations.tenantId, tenantId),
        or(eq(externalOperations.owner, scope.owner), eq(externalOperations.sourceOwner, scope.owner), sql`${scope.owner} = any(${externalOperations.requiredModuleIds})`),
      )),
      tx.select({ id: notificationPreviews.id, status: notificationPreviews.status }).from(notificationPreviews).where(and(
        eq(notificationPreviews.tenantId, tenantId),
        sql`${notificationPreviews.source}->'resource'->>'owner' = ${scope.owner}`,
        sql`${notificationPreviews.source}->'resource'->>'type' = ${scope.type}`,
        sql`${notificationPreviews.source}->'resource'->>'id' in (${objectIdList})`,
      )),
      tx.select({ id: notificationDeliveries.id }).from(notificationDeliveries).where(and(
        eq(notificationDeliveries.tenantId, tenantId),
        sql`${notificationDeliveries.source}->'resource'->>'owner' = ${scope.owner}`,
        sql`${notificationDeliveries.source}->'resource'->>'type' = ${scope.type}`,
        sql`${notificationDeliveries.source}->'resource'->>'id' in (${objectIdList})`,
      )),
      tx.select({ id: notifications.id }).from(notifications).where(and(
        eq(notifications.tenantId, tenantId),
        sql`${notifications.source}->'resource'->>'owner' = ${scope.owner}`,
        sql`${notifications.source}->'resource'->>'type' = ${scope.type}`,
        sql`${notifications.source}->'resource'->>'id' in (${objectIdList})`,
      )),
      tx.select({ id: feishuCallbackEvents.eventId, status: feishuCallbackEvents.status }).from(feishuCallbackEvents).where(and(
        eq(feishuCallbackEvents.tenantId, tenantId),
        sql`exists (select 1 from notification_deliveries where notification_deliveries.id = ${feishuCallbackEvents.deliveryId}
          and notification_deliveries.tenant_id = ${feishuCallbackEvents.tenantId}
          and notification_deliveries.source->'resource'->>'owner' = ${scope.owner}
          and notification_deliveries.source->'resource'->>'type' = ${scope.type}
          and notification_deliveries.source->'resource'->>'id' in (${objectIdList}))`,
      )),
    ]);
    if (ownerObjects.length !== ids.length) {
      throw new DomainError(409, 'PURGE_SCOPE_INVALID', '清理范围包含不存在、已删除或属于其他租户的对象');
    }
    const objectVersions = Object.fromEntries(ownerObjects.map(object => [object.id, object.rowVersion]));
    const readyPreviews = previews.filter(preview => preview.status === 'ready');
    const historicalPreviews = previews.filter(preview => preview.status !== 'ready');
    const pendingCallbacks = callbacks.filter(callback => callback.status === 'queued' || callback.status === 'processing');
    const historicalCallbacks = callbacks.filter(callback => callback.status !== 'queued' && callback.status !== 'processing');
    const notificationReferences = [...deliveries, ...notificationRows, ...historicalPreviews, ...historicalCallbacks];
    const decisionReferences = await tx.select({ id: decisionItems.id }).from(decisionItems).where(and(
      eq(decisionItems.tenantId, tenantId),
      scope.owner === 'reports'
        ? and(eq(decisionItems.objectType, 'report'), inArray(decisionItems.objectId, ids))
        : or(
          and(eq(decisionItems.objectType, 'issue'), inArray(decisionItems.objectId, ids)),
          and(eq(decisionItems.objectType, 'intake'), sql`exists (
            select 1 from ${workIntakes} where ${workIntakes.tenantId} = ${decisionItems.tenantId}
              and ${workIntakes.id} = ${decisionItems.objectId} and ${workIntakes.issueId} in (${objectIdList})
          )`),
        ),
    ));

    if (scope.owner === 'work') {
      const [histories, historyLinks, dependencies, commitments, openIntakes, allocationsRows, commitmentRows, intakeRows, threadRows, proposalRows, reportReferences, baselineRows, changeRows, baselineDependencyRows, changeDependencyRows, codeLinks, codeObservationsRows, codeDecisions] = await Promise.all([
        tx.select({ id: issueFeatureHistories.id }).from(issueFeatureHistories).where(and(eq(issueFeatureHistories.tenantId, tenantId), inArray(issueFeatureHistories.issueId, ids))),
        tx.select({ id: issueFeatureHistoryLinks.issueId }).from(issueFeatureHistoryLinks).where(and(eq(issueFeatureHistoryLinks.tenantId, tenantId), or(inArray(issueFeatureHistoryLinks.issueId, ids), inArray(issueFeatureHistoryLinks.featureIssueId, ids)))),
        tx.select({ id: issueDependencies.issueId }).from(issueDependencies).where(and(eq(issueDependencies.tenantId, tenantId), or(inArray(issueDependencies.issueId, ids), inArray(issueDependencies.dependsOnIssueId, ids)))),
        tx.select({ id: issueCommitments.id }).from(issueCommitments).where(and(eq(issueCommitments.tenantId, tenantId), inArray(issueCommitments.issueId, ids), inArray(issueCommitments.state, ['pending_ack', 'committed', 'conflicted']))),
        tx.select({ id: workIntakes.id }).from(workIntakes).where(and(eq(workIntakes.tenantId, tenantId), inArray(workIntakes.issueId, ids), eq(workIntakes.status, 'open'))),
        tx.select({ id: allocations.id }).from(allocations).where(and(eq(allocations.tenantId, tenantId), inArray(allocations.issueId, ids))),
        tx.select({ id: issueCommitments.id }).from(issueCommitments).where(and(eq(issueCommitments.tenantId, tenantId), inArray(issueCommitments.issueId, ids))),
        tx.select({ id: workIntakes.id }).from(workIntakes).where(and(eq(workIntakes.tenantId, tenantId), inArray(workIntakes.issueId, ids))),
        tx.select({ id: threads.id }).from(threads).where(and(
          eq(threads.tenantId, tenantId), sql`${threads.resource}->>'owner' = 'work'`,
          sql`${threads.resource}->>'type' = 'issue'`, sql`${threads.resource}->>'id' in (${objectIdList})`,
        )),
        tx.select({ id: proposals.id }).from(proposals).where(and(
          eq(proposals.tenantId, tenantId),
          sql`${proposals.content}->>'issueId' in (${objectIdList})`,
        )),
        tx.select({ id: reports.id }).from(reports).where(and(eq(reports.tenantId, tenantId), sql`(
          exists (select 1 from jsonb_array_elements(coalesce(${reports.draft}->'references', '[]'::jsonb)) as ref where ref->>'issueId' in (${objectIdList}))
          or exists (select 1 from ${reportRevisions}
            where ${reportRevisions.tenantId} = ${reports.tenantId} and ${reportRevisions.reportId} = ${reports.id}
              and exists (select 1 from jsonb_array_elements(coalesce(${reportRevisions.content}->'references', '[]'::jsonb)) as ref where ref->>'issueId' in (${objectIdList})))
        )`)),
        tx.select({ id: baselineItems.baselineId }).from(baselineItems).where(and(
          eq(baselineItems.tenantId, tenantId), inArray(baselineItems.issueId, ids),
        )),
        tx.select({ id: planChanges.id }).from(planChanges).where(and(
          eq(planChanges.tenantId, tenantId), inArray(planChanges.issueId, ids),
        )),
        tx.select({ id: baselineItems.baselineId }).from(baselineItems).where(and(
          eq(baselineItems.tenantId, tenantId),
          sql`exists (select 1 from jsonb_array_elements(coalesce(${baselineItems.snapshot}->'dependencies', '[]'::jsonb)) as dependency where dependency->>'issueId' in (${objectIdList}))`,
        )),
        tx.select({ id: planChanges.id }).from(planChanges).where(and(
          eq(planChanges.tenantId, tenantId),
          sql`exists (select 1 from jsonb_array_elements(coalesce(${planChanges.snapshot}->'dependencies', '[]'::jsonb)) as dependency where dependency->>'issueId' in (${objectIdList}))`,
        )),
        tx.select({ id: codePullLinks.id }).from(codePullLinks).where(and(
          eq(codePullLinks.tenantId, tenantId), inArray(codePullLinks.issueId, ids),
        )),
        tx.select({ id: codeObservations.id }).from(codeObservations).where(and(
          eq(codeObservations.tenantId, tenantId),
          sql`exists (select 1 from ${codePullLinks} where ${codePullLinks.tenantId} = ${codeObservations.tenantId}
            and ${codePullLinks.id} = ${codeObservations.linkId} and ${codePullLinks.issueId} in (${objectIdList}))`,
        )),
        tx.select({ id: codeReviewDecisions.id }).from(codeReviewDecisions).where(and(
          eq(codeReviewDecisions.tenantId, tenantId), inArray(codeReviewDecisions.issueId, ids),
        )),
      ]);
      return { rowCounts: { issues: ownerObjects.length, allocations: allocationsRows.length, commitments: commitmentRows.length, intakes: intakeRows.length }, objectVersions, blockers: compact([
        blocker('HISTORY_OBLIGATION', histories), blocker('ISSUE_FEATURE_HISTORY_REFERENCE', historyLinks), blocker('ISSUE_REFERENCE', dependencies),
        blocker('UNRESOLVED_COMMITMENT', commitments), blocker('OPEN_INTAKE', openIntakes), blocker('ATTACHED_BLOB_OR_THREAD_REFERENCE', threadRows),
        blocker('PROPOSAL_HISTORY_REFERENCE', proposalRows), blocker('CROSS_OWNER_REPORT_REFERENCE', reportReferences), blocker('PENDING_OWNER_JOB', jobs),
        blocker('ACTIVE_OWNER_INVOCATION', invocations), blocker('EXTERNAL_REFERENCE_RETAINED', external), blocker('NOTIFICATION_REFERENCE_RETAINED', notificationReferences),
        blocker('DECISION_HISTORY_REFERENCE', decisionReferences), blocker('PLAN_BASELINE_REFERENCE', baselineRows),
        blocker('PLAN_CHANGE_HISTORY_REFERENCE', changeRows), blocker('PLAN_BASELINE_DEPENDENCY_REFERENCE', baselineDependencyRows),
        blocker('PLAN_CHANGE_DEPENDENCY_REFERENCE', changeDependencyRows),
        blocker('CODE_PULL_LINK_REFERENCE', codeLinks), blocker('CODE_OBSERVATION_HISTORY_REFERENCE', codeObservationsRows),
        blocker('CODE_REVIEW_DECISION_HISTORY_REFERENCE', codeDecisions),
        blocker('READY_NOTIFICATION_APPROVAL', readyPreviews), blocker('PENDING_CALLBACK', pendingCallbacks),
      ]) };
    }
    const [revisions, threadRows] = await Promise.all([
      tx.select({ id: reportRevisions.reportId }).from(reportRevisions).where(and(eq(reportRevisions.tenantId, tenantId), inArray(reportRevisions.reportId, ids))),
      tx.select({ id: threads.id }).from(threads).where(and(
        eq(threads.tenantId, tenantId), sql`${threads.resource}->>'owner' = 'reports'`,
        sql`${threads.resource}->>'type' = 'report'`, sql`${threads.resource}->>'id' in (${objectIdList})`,
      )),
    ]);
    return { rowCounts: { reports: ownerObjects.length, revisions: revisions.length }, objectVersions, blockers: compact([
      blocker('HISTORY_OBLIGATION', revisions), blocker('ATTACHED_BLOB_OR_THREAD_REFERENCE', threadRows), blocker('PENDING_OWNER_JOB', jobs),
      blocker('ACTIVE_OWNER_INVOCATION', invocations), blocker('EXTERNAL_REFERENCE_RETAINED', external), blocker('NOTIFICATION_REFERENCE_RETAINED', notificationReferences),
      blocker('DECISION_HISTORY_REFERENCE', decisionReferences),
      blocker('READY_NOTIFICATION_APPROVAL', readyPreviews), blocker('PENDING_CALLBACK', pendingCallbacks),
    ]) };
  }

  private async deleteScope(tx: Tx, tenantId: string, scope: RetentionObjectScope): Promise<Record<string, number>> {
    const ids = [...scope.objectIds];
    if (scope.owner === 'reports') {
      const deleted = await tx.delete(reports).where(and(eq(reports.tenantId, tenantId), inArray(reports.id, ids))).returning({ id: reports.id });
      return { reports: deleted.length, revisions: 0 };
    }
    const [deletedAllocations, deletedCommitments, deletedIntakes] = await Promise.all([
      tx.delete(allocations).where(and(eq(allocations.tenantId, tenantId), inArray(allocations.issueId, ids))).returning({ id: allocations.id }),
      tx.delete(issueCommitments).where(and(eq(issueCommitments.tenantId, tenantId), inArray(issueCommitments.issueId, ids))).returning({ id: issueCommitments.id }),
      tx.delete(workIntakes).where(and(eq(workIntakes.tenantId, tenantId), inArray(workIntakes.issueId, ids))).returning({ id: workIntakes.id }),
    ]);
    const deletedIssues = await tx.delete(issues).where(and(eq(issues.tenantId, tenantId), inArray(issues.id, ids))).returning({ id: issues.id });
    return { issues: deletedIssues.length, allocations: deletedAllocations.length, commitments: deletedCommitments.length, intakes: deletedIntakes.length };
  }

  private async receiptId(tx: Tx, planId: string): Promise<string | null> {
    const [receipt] = await tx.select({ id: tenantPurgeReceipts.id }).from(tenantPurgeReceipts).where(eq(tenantPurgeReceipts.planId, planId));
    return receipt?.id ?? null;
  }


  private async audit(tx: Tx, actor: Actor, action: string, entityId: string, details: Record<string, unknown>): Promise<void> {
    await tx.insert(auditEvents).values({ tenantId: actor.tenantId, actorId: actor.personId, action, entityId, details });
  }
}
