import { createHash } from 'node:crypto';
import {
  decisionCreateInputSchema,
  decisionDispositionInputSchema,
  idSchema,
  managementArrangementCompareInputSchema,
  managementNotificationPreviewConfirmInputSchema,
  managementNotificationPreviewInputSchema,
  managementPolicyUpdateInputSchema,
  type ArrangementComparisonView,
  type Actor,
  type DecisionCreateInput,
  type DecisionDispositionInput,
  type DecisionEventView,
  type DecisionItemDetailView,
  type DecisionItemView,
  type IntakeInput,
  type IntakePreparationView,
  type IntakeView,
  type ManagementActionEvidence,
  type ManagementActionKind,
  type ManagementActionUrls,
  type ManagementAnalysisRequest,
  type ManagementEventScanInput,
  type ManagementEventScanScheduler,
  type ManagementModelFinding,
  type ManagementNotificationPreviewer,
  type ManagementOverviewView,
  type ManagementPolicyView,
  type AdminManagementPolicyView,
  type ManagementProjectFacts,
  type ReportDetailView,
  type ReportToActionView,
  type ReviewAssistanceView,
} from '@yfp/contracts';
import {
  auditEvents,
  decisionEvents,
  decisionItems,
  agentManagementPolicies,
  moduleJobs,
  people,
  projects,
  type Runtime,
} from '@yfp/database';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DomainError } from './errors.js';
import { hasOrganizationAdmin } from './grants.js';
import { currentModuleJob, tenantTransaction, withTenantInvocation } from './tenant-transaction.js';
import { enqueueModuleJob, moduleJobOutcomeTransaction, requireModuleJob } from './module-jobs.js';
export type ManagementTransaction = Parameters<Parameters<Runtime['db']['transaction']>[0]>[0];
type PolicyRecord = typeof agentManagementPolicies.$inferSelect;
type ActionRecord = typeof decisionItems.$inferSelect;
export type ManagementActionCandidate = Omit<ManagementModelFinding, 'dedupeKey'> & {
  dedupeKey: string;
  conditionKey: string;
  source: 'rule' | 'model';
};
export type ManagementManualActionSource = {
  conditionKey: string;
  objectVersion: number | null;
  actionUrls: ManagementActionUrls;
  evidence: ManagementActionEvidence;
};
export type ManagementDecisionVerification = {
  supported: boolean;
  riskPresent: boolean;
  objectVersion: number | null;
  sourceRefs: string[];
  evidence: ManagementActionEvidence;
  reason: string;
};
export type ManagementDecisionTarget = Pick<
  ActionRecord,
  'projectId' | 'source' | 'kind' | 'objectType' | 'objectId' | 'proposalId' | 'proposalHash'
>;
export type ManagementActionProposal = { id: string; contentHash: string; status: string; issueTitle: string };
export type ManagementProjectAuthorization = {
  project: { id: string; rowVersion: number };
  membership: { role: 'manager' | 'member' };
};
export type ManagementWorkCheckingContribution = {
  readonly owner: 'work';
  requireProject(actor: Actor, projectId: string, writable: boolean, tx?: ManagementTransaction): Promise<ManagementProjectAuthorization>;
  isCurrentWorkEpoch(tenantId: string, epoch: number, tx: ManagementTransaction): Promise<boolean>;
  createAgentIntake(actor: Actor, projectId: string, input: IntakeInput, run: { id: string; token: string }, draftKey: string): Promise<IntakeView>;
  currentActionSourceVersion(actor: Actor, target: ManagementDecisionTarget, tx: ManagementTransaction): Promise<number | null>;
  wasRiskClearedSince(actor: Actor, target: ManagementDecisionTarget, since: string, tx: ManagementTransaction): Promise<boolean>;
  authorizeActionSource(actor: Actor, target: ManagementDecisionTarget, tx?: ManagementTransaction): Promise<void>;
  validateActionOwner(actor: Actor, projectId: string, ownerId: string, tx: ManagementTransaction): Promise<boolean>;
  eligibleActionOwners(actor: Actor, projectId: string, tx?: ManagementTransaction): Promise<Array<{ id: string; name: string }>>;
  manualActionSource(actor: Actor, projectId: string, input: DecisionCreateInput, tx: ManagementTransaction): Promise<ManagementManualActionSource>;
  verifyAction(actor: Actor, target: ManagementDecisionTarget, tx: ManagementTransaction): Promise<ManagementDecisionVerification>;
  actionProposals(actor: Actor, target: ManagementDecisionTarget, tx?: ManagementTransaction): Promise<ManagementActionProposal[]>;
  gatherFacts(actor: Actor, projectId: string): Promise<ManagementProjectFacts>;
  isFactsConfigurationCurrent(actor: Actor, facts: ManagementProjectFacts, tx: ManagementTransaction): Promise<boolean>;
  currentEnabledChecks(actor: Actor, projectId: string, tx?: ManagementTransaction): Promise<readonly ManagementActionKind[]>;
  ruleCandidates(actor: Actor, facts: ManagementProjectFacts): ManagementActionCandidate[];
  modelActionCandidate(actor: Actor, projectId: string, finding: ManagementModelFinding, tx: ManagementTransaction): Promise<ManagementActionCandidate | null>;
  prepareIntake(actor: Actor, projectId: string, intakeId: string): Promise<IntakePreparationView>;
  compareArrangements(actor: Actor, projectId: string, input: { issueId: string; weekStart: string; hours?: number }): Promise<ArrangementComparisonView>;
  reviewAssistance(actor: Actor, projectId: string, issueId: string): Promise<ReviewAssistanceView>;
  reportToActions(actor: Actor, projectId: string, reportId: string): Promise<ReportToActionView>;
  getReport(actor: Actor, reportId: string): Promise<ReportDetailView>;
};

const managementScanJobSchema = z.object({
  projectId: z.uuid(),
  policyId: z.uuid(),
  policyVersion: z.number().int().positive(),
  eventKey: z.string().min(1).max(300).nullable(),
  scheduledFor: z.iso.datetime(),
}).strict();

export type ManagementAnalysisDispatcher = {
  enqueueManagementAnalysis(request: ManagementAnalysisRequest): Promise<{ status: 'queued' | 'unavailable'; runId: string | null; reason: string | null }>;
};

export type ManagementAnalysisSink = {
  applyManagementAnalysis(request: ManagementAnalysisRequest, findings: ManagementModelFinding[]): Promise<void>;
  failManagementAnalysis(request: ManagementAnalysisRequest): Promise<void>;
};


export class AgentManagementService implements ManagementAnalysisSink, ManagementEventScanScheduler {
  private analysisDispatcher: ManagementAnalysisDispatcher | null = null;
  private notificationPreviewer: ManagementNotificationPreviewer | null = null;
  private workChecking: ManagementWorkCheckingContribution | null = null;

  constructor(private readonly runtime: Runtime) {}

  setWorkCheckingContribution(contribution: ManagementWorkCheckingContribution): void {
    if (contribution.owner !== 'work' || this.workChecking) {
      throw new Error('The Work management checking contribution is already registered or invalid');
    }
    this.workChecking = contribution;
  }

  setAnalysisDispatcher(dispatcher: ManagementAnalysisDispatcher): void {
    this.analysisDispatcher = dispatcher;
  }

  setNotificationPreviewer(previewer: ManagementNotificationPreviewer): void {
    this.notificationPreviewer = previewer;
  }

  requireManagerProject(actor: Actor, projectId: string, writable = false): Promise<ManagementProjectAuthorization> {
    return this.requireWorkChecking().requireProject(actor, projectId, writable);
  }

  createAgentIntake(
    actor: Actor,
    projectId: string,
    input: IntakeInput,
    run: { id: string; token: string },
    draftKey: string,
  ): Promise<IntakeView> {
    return this.requireWorkChecking().createAgentIntake(actor, projectId, input, run, draftKey);
  }

  getReport(actor: Actor, reportId: string): Promise<ReportDetailView> {
    return this.requireWorkChecking().getReport(actor, reportId);
  }

  async overview(actor: Actor, projectId: string): Promise<ManagementOverviewView> {
    const checking = this.requireWorkChecking();
    await checking.requireProject(actor, projectId, false);
    const policy = await this.policyForActor(actor, projectId, true);
    const facts = await checking.gatherFacts(actor, projectId);
    return this.overviewView(policy, facts, await this.listActions(actor, projectId));
  }

  async scan(actor: Actor, projectId: string): Promise<ManagementOverviewView> {
    projectId = idSchema.parse(projectId);
    const checking = this.requireWorkChecking();
    await checking.requireProject(actor, projectId, true);
    const policy = await this.policyForActor(actor, projectId, true);
    const facts = await checking.gatherFacts(actor, projectId);
    const refreshed = await this.persistScan(actor, policy, facts, null);
    const analyzed = await this.requestAnalysis(actor, refreshed, facts);
    return this.overviewView(analyzed, facts, await this.listActions(actor, projectId));
  }
  async listActions(actor: Actor, projectId: string): Promise<DecisionItemView[]> {
    const checking = this.requireWorkChecking();
    await checking.requireProject(actor, projectId, false);
    const rows = await this.runtime.db.select().from(decisionItems).where(and(
      eq(decisionItems.tenantId, actor.tenantId),
      eq(decisionItems.projectId, projectId),
    )).orderBy(desc(decisionItems.closedAt), desc(decisionItems.severity), desc(decisionItems.updatedAt), asc(decisionItems.id));
    const visible: DecisionItemView[] = [];
    for (const row of rows) {
      try {
        await checking.authorizeActionSource(actor, row);
      } catch (error) {
        if (error instanceof DomainError) continue;
        throw error;
      }
      visible.push(this.actionView(row));
    }
    return visible;
  }

  /**
   * The open decision items the person now owns, across the projects they manage, most severe first; for 我的工作.
   * Items whose project or source the person may no longer see are left out, as in the project list.
   */
  async listMyActions(actor: Actor): Promise<DecisionItemView[]> {
    const checking = this.requireWorkChecking();
    const rows = await this.runtime.db.select().from(decisionItems).where(and(
      eq(decisionItems.tenantId, actor.tenantId),
      eq(decisionItems.ownerId, actor.personId),
      isNull(decisionItems.closedAt),
    )).orderBy(desc(decisionItems.severity), desc(decisionItems.updatedAt), asc(decisionItems.id)).limit(200);
    const allowed = new Map<string, boolean>();
    const visible: DecisionItemView[] = [];
    for (const row of rows) {
      if (!allowed.has(row.projectId)) {
        allowed.set(row.projectId, await checking.requireProject(actor, row.projectId, false).then(() => true, error => {
          if (error instanceof DomainError) return false;
          throw error;
        }));
      }
      if (!allowed.get(row.projectId)) continue;
      try {
        await checking.authorizeActionSource(actor, row);
      } catch (error) {
        if (error instanceof DomainError) continue;
        throw error;
      }
      visible.push(this.actionView(row));
    }
    const severity = { critical: 0, high: 1, medium: 2, low: 3 } as const;
    return visible.sort((left, right) => severity[left.severity] - severity[right.severity] || right.updatedAt.localeCompare(left.updatedAt));
  }

  async getAction(actor: Actor, id: string): Promise<DecisionItemDetailView> {
    const checking = this.requireWorkChecking();
    id = idSchema.parse(id);
    const [item] = await this.runtime.db.select().from(decisionItems).where(and(
      eq(decisionItems.tenantId, actor.tenantId),
      eq(decisionItems.id, id),
    ));
    if (!item) throw new DomainError(404, 'DECISION_ITEM_NOT_FOUND', '待处理事项不存在');
    await checking.requireProject(actor, item.projectId, false);
    await checking.authorizeActionSource(actor, item);
    const [events, eligibleOwners, proposals, enabledChecks] = await Promise.all([
      this.runtime.db.select().from(decisionEvents).where(and(
        eq(decisionEvents.tenantId, actor.tenantId),
        eq(decisionEvents.itemId, item.id),
      )).orderBy(desc(decisionEvents.createdAt), desc(decisionEvents.id)).limit(100),
      checking.eligibleActionOwners(actor, item.projectId),
      checking.actionProposals(actor, item),
      checking.currentEnabledChecks(actor, item.projectId),
    ]);
    return {
      item: this.actionView(item),
      checkEnabled: enabledChecks.includes(item.kind),
      events: events.reverse().map(this.eventView),
      eligibleOwners,
      proposals,
    };
  }

  async createAction(actor: Actor, projectId: string, input: unknown): Promise<DecisionItemView> {
    const parsed = decisionCreateInputSchema.parse(input);
    projectId = idSchema.parse(projectId);
    const checking = this.requireWorkChecking();
    return tenantTransaction(this.runtime, actor, 'management', 'create_action', async tx => {
      await checking.requireProject(actor, projectId, true, tx);
      if (!await checking.validateActionOwner(actor, projectId, parsed.ownerId, tx)) {
        throw new DomainError(409, 'DECISION_OWNER_UNAVAILABLE', '负责人已停用或不再具有当前项目管理资格');
      }
      const [policy, source] = await Promise.all([
        this.policyForActor(actor, projectId, true, tx),
        checking.manualActionSource(actor, projectId, parsed, tx),
      ]);
      await this.lockDecisionProject(tx, actor.tenantId, projectId);
      const dedupeKey = `manual:${parsed.kind}:${parsed.objectType}:${parsed.objectId}:${this.manualDedupeSuffix(parsed)}`;
      const priorItems = await tx.select().from(decisionItems).where(and(
        eq(decisionItems.tenantId, actor.tenantId),
        eq(decisionItems.projectId, projectId),
        eq(decisionItems.dedupeKey, dedupeKey),
      )).for('update');
      if (priorItems.some(item => item.status !== 'closed')) {
        throw new DomainError(409, 'DECISION_ITEM_ALREADY_ACTIVE', '相同人工事项当前仍在处理中');
      }
      const previous = priorItems.reduce<ActionRecord | null>((latest, item) => (
        latest === null || item.cycle > latest.cycle ? item : latest
      ), null);
      const now = new Date().toISOString();
      const [created] = await tx.insert(decisionItems).values({
        tenantId: actor.tenantId,
        projectId,
        policyId: policy.id,
        dedupeKey,
        source: 'manual',
        status: 'open',
        kind: parsed.kind,
        severity: 'medium',
        title: parsed.title,
        explanation: parsed.explanation,
        objectType: parsed.objectType,
        objectId: parsed.objectId,
        objectVersion: source.objectVersion,
        ownerId: parsed.ownerId,
        nextCheckAt: null,
        actionUrls: source.actionUrls,
        evidence: source.evidence,
        cycle: (previous?.cycle ?? 0) + 1,
        previousItemId: previous?.id ?? null,
        conditionKey: source.conditionKey,
        lastObservedAt: now,
        updatedAt: now,
      }).returning();
      if (!created) throw new Error('Decision item creation returned no row');
      await this.insertDecisionEvent(tx, actor, created, null, previous ? 'recurred' : 'created', previous
        ? '人工事项在新的处置周期中重新提出'
        : '人工创建待处理事项', {
        source: 'manual',
        conditionKey: source.conditionKey,
        previousItemId: previous?.id ?? null,
      });
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        actorId: actor.personId,
        action: 'management.decision_created',
        entityId: created.id,
        details: { projectId, kind: created.kind, source: created.source },
      });
      return this.actionView(created);
    });
  }

  async disposeAction(actor: Actor, id: string, input: unknown): Promise<DecisionItemView> {
    const parsed = decisionDispositionInputSchema.parse(input);
    const checking = this.requireWorkChecking();
    id = idSchema.parse(id);
    return tenantTransaction(this.runtime, actor, 'management', 'dispose_action', async tx => {
      const [action] = await tx.select().from(decisionItems).where(and(
        eq(decisionItems.tenantId, actor.tenantId),
        eq(decisionItems.id, id),
      )).for('update');
      if (!action) throw new DomainError(404, 'DECISION_ITEM_NOT_FOUND', '待处理事项不存在');
      await checking.requireProject(actor, action.projectId, true, tx);
      if (action.status === 'closed') throw new DomainError(409, 'DECISION_ITEM_CLOSED', '已关闭事项仅保留历史，不能再次处置');
      const enabledChecks = new Set(await checking.currentEnabledChecks(actor, action.projectId, tx));
      if (!enabledChecks.has(action.kind)) {
        throw new DomainError(409, 'MANAGEMENT_ACTION_DISABLED', '当前场景已停用该检查；历史可查看但不能修改');
      }
      const currentObjectVersion = await checking.currentActionSourceVersion(actor, action, tx);
      if (currentObjectVersion !== action.objectVersion) {
        throw new DomainError(409, 'DECISION_SOURCE_VERSION_CONFLICT', '事项来源已变化；请先扫描并重新读取当前事实后再处置');
      }
      this.assertActionVersions(action, parsed);
      const now = new Date();
      let status: ActionRecord['status'] = action.status;
      let ownerId = action.ownerId;
      let nextCheckAt = action.nextCheckAt;
      let objectVersion = action.objectVersion;
      let evidence = action.evidence;
      let closure = action.closure;
      let closedAt = action.closedAt;
      let proposalId = action.proposalId;
      let proposalHash = action.proposalHash;
      let eventType: string = parsed.operation;
      let details: Record<string, unknown> = {};

      switch (parsed.operation) {
        case 'clarify':
          this.requireFuture(parsed.nextCheckAt, now);
          await this.scheduleDecisionWake(tx, actor, action, parsed.nextCheckAt, ownerId);
          status = 'awaiting_input';
          nextCheckAt = parsed.nextCheckAt;
          details = { nextCheckAt };
          break;
        case 'prepare':
          status = 'ready';
          nextCheckAt = null;
          break;
        case 'transfer':
          if (!await checking.validateActionOwner(actor, action.projectId, parsed.ownerId, tx)) {
            throw new DomainError(409, 'DECISION_OWNER_UNAVAILABLE', '负责人已停用或不再具有当前项目管理资格');
          }
          ownerId = parsed.ownerId;
          details = { ownerId };
          break;
        case 'snooze':
          this.requireFuture(parsed.nextCheckAt, now);
          await this.scheduleDecisionWake(tx, actor, action, parsed.nextCheckAt, ownerId);
          status = 'snoozed';
          nextCheckAt = parsed.nextCheckAt;
          details = { nextCheckAt };
          break;
        case 'resume':
          status = 'open';
          nextCheckAt = null;
          break;
        case 'adopt_proposal': {
          const proposal = (await checking.actionProposals(actor, action, tx)).find(candidate => candidate.id === parsed.proposalId);
          if (!proposal || proposal.contentHash !== parsed.contentHash) {
            throw new DomainError(409, 'DECISION_PROPOSAL_MISMATCH', '提案不属于当前事项的源工作项，或内容哈希已变化');
          }
          if (proposal.status === 'rejected') {
            throw new DomainError(409, 'DECISION_PROPOSAL_REJECTED', '已退回的提案不能作为处置结果');
          }
          proposalId = proposal.id;
          proposalHash = proposal.contentHash;
          if (proposal.status === 'applied') {
            const executionRef = `work:proposal:${proposal.id}:hash:${proposal.contentHash}:applied`;
            evidence = {
              ...action.evidence,
              known: action.evidence.known.includes(executionRef)
                ? action.evidence.known
                : [...action.evidence.known, executionRef].slice(-20),
            };
          }
          status = proposal.status === 'applied' ? 'executing' : 'ready';
          nextCheckAt = null;
          eventType = proposal.status === 'applied' ? 'proposal_adopted_executed' : 'proposal_adopted_pending';
          details = { proposalId, contentHash: proposalHash, proposalStatus: proposal.status };
          break;
        }
        case 'verify': {
          const verified = await checking.verifyAction(actor, action, tx);
          if (!verified.supported) {
            throw new DomainError(409, 'DECISION_VERIFICATION_UNKNOWN', verified.reason);
          }
          if (verified.riskPresent) {
            throw new DomainError(409, 'DECISION_RISK_STILL_PRESENT', verified.reason);
          }
          status = 'closed';
          nextCheckAt = null;
          objectVersion = verified.objectVersion;
          evidence = verified.evidence;
          closedAt = now.toISOString();
          closure = {
            kind: 'fact_verified',
            reason: parsed.reason,
            actorId: actor.personId,
            verifiedAt: closedAt,
            objectVersion,
            sourceRefs: verified.sourceRefs,
            riskScope: null,
            reviewAt: null,
            proposalId,
          };
          details = { objectVersion, sourceRefs: verified.sourceRefs };
          eventType = 'fact_verified';
          break;
        }
        case 'reject':
          status = 'closed';
          nextCheckAt = null;
          closedAt = now.toISOString();
          closure = {
            kind: 'rejected',
            reason: parsed.reason,
            actorId: actor.personId,
            verifiedAt: closedAt,
            objectVersion,
            sourceRefs: [],
            riskScope: null,
            reviewAt: null,
            proposalId,
          };
          eventType = 'rejected';
          break;
        case 'accept_risk':
          this.requireFuture(parsed.nextCheckAt, now);
          if (!await checking.validateActionOwner(actor, action.projectId, parsed.ownerId, tx)) {
            throw new DomainError(409, 'DECISION_OWNER_UNAVAILABLE', '风险复核负责人已停用或不再具有当前项目管理资格');
          }
          await this.scheduleDecisionWake(tx, actor, action, parsed.nextCheckAt, parsed.ownerId);
          status = 'closed';
          ownerId = parsed.ownerId;
          nextCheckAt = parsed.nextCheckAt;
          closedAt = now.toISOString();
          closure = {
            kind: 'risk_accepted',
            reason: parsed.reason,
            actorId: actor.personId,
            verifiedAt: closedAt,
            objectVersion,
            sourceRefs: [],
            riskScope: parsed.scope,
            reviewAt: parsed.nextCheckAt,
            proposalId,
          };
          details = { ownerId, scope: parsed.scope, reviewAt: nextCheckAt };
          eventType = 'risk_accepted';
          break;
      }

      const [updated] = await tx.update(decisionItems).set({
        status,
        ownerId,
        nextCheckAt,
        objectVersion,
        evidence,
        closedAt,
        closure,
        proposalId,
        proposalHash,
        rowVersion: sql`${decisionItems.rowVersion} + 1`,
        updatedAt: now.toISOString(),
      }).where(and(
        eq(decisionItems.tenantId, actor.tenantId),
        eq(decisionItems.id, action.id),
        eq(decisionItems.rowVersion, parsed.version),
      )).returning();
      if (!updated) throw new DomainError(409, 'DECISION_ITEM_VERSION_CONFLICT', '事项已被更新，请刷新后重试');
      await this.insertDecisionEvent(tx, actor, updated, action.status, eventType, parsed.reason, details);
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        actorId: actor.personId,
        action: 'management.decision_disposed',
        entityId: updated.id,
        details: { operation: parsed.operation, fromStatus: action.status, toStatus: updated.status, ...details },
      });
      return this.actionView(updated);
    });
  }
  async getPolicy(actor: Actor, projectId: string): Promise<ManagementPolicyView> {
    await this.requireWorkChecking().requireProject(actor, projectId, false);
    return this.policyView(await this.policyForActor(actor, projectId, true));
  }

  async updatePolicy(actor: Actor, projectId: string, input: unknown): Promise<ManagementPolicyView> {
    const parsed = managementPolicyUpdateInputSchema.parse(input);
    const checking = this.requireWorkChecking();
    return tenantTransaction(this.runtime, actor, 'management', 'update_policy', async tx => {
      await checking.requireProject(actor, projectId, true, tx);
      const current = await this.policyForActor(actor, projectId, true, tx);
      if (current.version !== parsed.version) {
        throw new DomainError(409, 'MANAGEMENT_POLICY_VERSION_CONFLICT', '项目管理策略已被更新，请刷新后重试');
      }
      const now = new Date();
      const enabledChanged = current.enabled !== parsed.enabled;
      const grantChanged = current.analysisGranted !== parsed.analysisGranted;
      const [updated] = await tx.update(agentManagementPolicies).set({
        enabled: parsed.enabled,
        analysisGranted: parsed.analysisGranted,
        intervalMinutes: parsed.intervalMinutes,
        cooldownMinutes: parsed.cooldownMinutes,
        analysisBudgetUsd: parsed.analysisBudgetUsd,
        nextScanAt: parsed.enabled && (enabledChanged || current.nextScanAt === null) ? now.toISOString() : parsed.enabled ? current.nextScanAt : null,
        lastAnalysisStatus: !parsed.enabled ? 'disabled' : !parsed.analysisGranted ? 'not_granted' : grantChanged ? 'ready' : current.lastAnalysisStatus,
        lastAnalysisAt: !parsed.analysisGranted ? null : current.lastAnalysisAt,
        lastAnalysisRunId: !parsed.analysisGranted ? null : current.lastAnalysisRunId,
        lastAnalysisFingerprint: !parsed.analysisGranted ? null : current.lastAnalysisFingerprint,
        version: sql`${agentManagementPolicies.version} + 1`,
        updatedAt: now.toISOString(),
      }).where(and(
        eq(agentManagementPolicies.tenantId, actor.tenantId),
        eq(agentManagementPolicies.id, current.id),
        eq(agentManagementPolicies.version, parsed.version),
      )).returning();
      if (!updated) throw new DomainError(409, 'MANAGEMENT_POLICY_VERSION_CONFLICT', '项目管理策略已被更新，请刷新后重试');
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        actorId: actor.personId,
        action: 'management.policy_updated',
        entityId: updated.id,
        details: {
          enabled: updated.enabled,
          analysisGranted: updated.analysisGranted,
          intervalMinutes: updated.intervalMinutes,
          cooldownMinutes: updated.cooldownMinutes,
          analysisBudgetUsd: updated.analysisBudgetUsd,
        },
      });
      return this.policyView(updated);
    });
  }

  /** Every project's management checks in the organization, for administrators. */
  async adminListPolicies(actor: Actor): Promise<AdminManagementPolicyView[]> {
    await this.requireOrganizationAdmin(actor);
    const rows = await this.runtime.db.select({
      policy: agentManagementPolicies,
      project: { id: projects.id, name: projects.name, status: projects.status, archived: projects.archived },
      owner: { id: people.id, name: people.name, active: people.active },
    }).from(agentManagementPolicies)
      .innerJoin(projects, and(eq(projects.tenantId, agentManagementPolicies.tenantId), eq(projects.id, agentManagementPolicies.projectId)))
      .innerJoin(people, and(eq(people.tenantId, agentManagementPolicies.tenantId), eq(people.id, agentManagementPolicies.actorId)))
      .where(eq(agentManagementPolicies.tenantId, actor.tenantId))
      .orderBy(desc(agentManagementPolicies.enabled), asc(projects.name), asc(people.name));
    return rows.map(row => ({ ...this.policyView(row.policy), project: row.project, owner: row.owner, updatedAt: row.policy.updatedAt }));
  }

  /** Switches someone's management checks off as an administrator; the owner may turn them on again. Audited. */
  async adminStopPolicy(actor: Actor, policyId: string, reason: string): Promise<AdminManagementPolicyView> {
    await this.requireOrganizationAdmin(actor);
    const trimmed = reason.trim();
    if (!trimmed || trimmed.length > 200) throw new DomainError(400, 'MANAGEMENT_STOP_REASON_REQUIRED', '请填写停用原因（200 字以内）');
    await tenantTransaction(this.runtime, actor, 'management', 'admin_stop_policy', async tx => {
      const [updated] = await tx.update(agentManagementPolicies).set({
        enabled: false, analysisGranted: false, nextScanAt: null, lastAnalysisStatus: 'disabled',
        lastAnalysisRunId: null, lastAnalysisFingerprint: null,
        version: sql`${agentManagementPolicies.version} + 1`, updatedAt: new Date().toISOString(),
      }).where(and(eq(agentManagementPolicies.tenantId, actor.tenantId), eq(agentManagementPolicies.id, policyId), eq(agentManagementPolicies.enabled, true)))
        .returning();
      if (!updated) throw new DomainError(409, 'MANAGEMENT_POLICY_NOT_ENABLED', '该管理检查不存在或已关闭');
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId, actorId: actor.personId, action: 'management.policy_admin_stopped', entityId: updated.id,
        details: { projectId: updated.projectId, ownerId: updated.actorId, reason: trimmed },
      });
    });
    return (await this.adminListPolicies(actor)).find(view => view.id === policyId)!;
  }

  private async requireOrganizationAdmin(actor: Actor): Promise<void> {
    if (!await hasOrganizationAdmin(this.runtime.db, actor)) throw new DomainError(403, 'ORG_ADMIN_REQUIRED', '该操作需要组织管理员权限');
  }

  /** Queues a scan for each project whose policy is due; the summary is the number queued. */
  async enqueueScheduled(now = new Date()): Promise<string> {
    if (!this.workChecking) return '未接入工作检查，跳过';
    const scheduledFor = new Date(Math.floor(now.getTime() / 60_000) * 60_000).toISOString();
    // Only projects in progress are scanned; planning, paused and closed projects wait until they are active again.
    const due = await this.runtime.db.select().from(agentManagementPolicies).where(and(
      eq(agentManagementPolicies.enabled, true),
      sql`${agentManagementPolicies.nextScanAt} is not null and ${agentManagementPolicies.nextScanAt} <= ${now.toISOString()}`,
      sql`exists (select 1 from projects where projects.tenant_id = ${agentManagementPolicies.tenantId}
        and projects.id = ${agentManagementPolicies.projectId} and projects.status = 'active' and not projects.archived)`,
    ));
    for (const policy of due) {
      await this.enqueuePolicyScan(policy, 'management', `policy:${policy.id}:schedule:${scheduledFor}`, null, scheduledFor);
    }
    return due.length > 0 ? `排入 ${due.length} 个项目的风险扫描` : '没有到期的项目';
  }

  async requestEventScan(input: ManagementEventScanInput): Promise<void> {
    if (!this.workChecking) return;
    if (input.sourceOwner !== 'work' && input.sourceOwner !== 'reports' && input.sourceOwner !== 'collaboration') {
      throw new DomainError(400, 'MANAGEMENT_SCAN_SOURCE_REQUIRED', '管理扫描必须声明事件来源模块');
    }
    const scheduledFor = new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
    const policies = await this.runtime.db.select().from(agentManagementPolicies).where(and(
      eq(agentManagementPolicies.tenantId, input.tenantId),
      eq(agentManagementPolicies.projectId, input.projectId),
      eq(agentManagementPolicies.enabled, true),
    ));
    for (const policy of policies) {
      await this.enqueuePolicyScan(
        policy,
        input.sourceOwner,
        `project:${input.projectId}:event:${input.eventKey}`,
        input.eventKey,
        scheduledFor,
      );
    }
  }

  async processScan(input: unknown): Promise<void> {
    const checking = this.requireWorkChecking();
    const execution = requireModuleJob(this.runtime, 'agent-management');
    const payload = managementScanJobSchema.parse(execution.payload);
    const supplied = managementScanJobSchema.parse(input);
    if (
      payload.projectId !== supplied.projectId
      || payload.policyId !== supplied.policyId
      || payload.policyVersion !== supplied.policyVersion
      || payload.eventKey !== supplied.eventKey
      || payload.scheduledFor !== supplied.scheduledFor
      || !('personId' in execution.authority)
      || execution.authority.tenantId !== execution.tenantId
    ) {
      throw new DomainError(409, 'management_scan_job_mismatch', '扫描与原始任务不匹配');
    }
    const actor = execution.authority;
    if (execution.sourceActorId !== actor.personId) {
      throw new DomainError(409, 'management_scan_actor_mismatch', '扫描的原始执行者不匹配');
    }
    await tenantTransaction(this.runtime, actor, 'management', 'process_scan', async tx => {
      const [policy] = await tx.select().from(agentManagementPolicies).where(and(
        eq(agentManagementPolicies.tenantId, execution.tenantId),
        eq(agentManagementPolicies.id, payload.policyId),
        eq(agentManagementPolicies.projectId, payload.projectId),
        eq(agentManagementPolicies.actorId, actor.personId),
        eq(agentManagementPolicies.version, payload.policyVersion),
        eq(agentManagementPolicies.enabled, true),
      )).for('update');
      if (!policy) return;
      await checking.requireProject(actor, policy.projectId, true, tx);
      const facts = await checking.gatherFacts(actor, policy.projectId);
      const refreshed = await this.persistScan(actor, policy, facts, payload.eventKey);
      await this.requestAnalysis(actor, refreshed, facts);
    });
  }

  async settleScanJob(tx: ManagementTransaction, job: typeof moduleJobs.$inferSelect, reason: string): Promise<void> {
    const payload = managementScanJobSchema.safeParse(job.payload);
    if (!payload.success || !job.sourceActorId) return;
    const [policy] = await tx.select({ id: agentManagementPolicies.id }).from(agentManagementPolicies).where(and(
      eq(agentManagementPolicies.tenantId, job.tenantId),
      eq(agentManagementPolicies.id, payload.data.policyId),
      eq(agentManagementPolicies.projectId, payload.data.projectId),
      eq(agentManagementPolicies.actorId, job.sourceActorId),
      eq(agentManagementPolicies.version, payload.data.policyVersion),
    )).for('update');
    if (!policy) return;
    void reason;
  }

  async applyManagementAnalysis(request: ManagementAnalysisRequest, findings: ManagementModelFinding[]): Promise<void> {
    const checking = this.requireWorkChecking();
    const policy = await tenantTransaction(this.runtime, request.actor, 'management', 'validate_analysis', async tx => {
      await checking.requireProject(request.actor, request.projectId, true, tx);
      const [current] = await tx.select().from(agentManagementPolicies).where(and(
        eq(agentManagementPolicies.tenantId, request.actor.tenantId),
        eq(agentManagementPolicies.id, request.policyId),
        eq(agentManagementPolicies.projectId, request.projectId),
        eq(agentManagementPolicies.actorId, request.actor.personId),
      )).for('update');
      if (!current || !current.enabled || !current.analysisGranted || current.lastAnalysisFingerprint !== request.factsFingerprint) return null;
      if (!await checking.isFactsConfigurationCurrent(request.actor, request.facts, tx)) return null;
      return current;
    });
    if (!policy) return;

    await tenantTransaction(this.runtime, request.actor, 'management', 'apply_analysis', async tx => {
      await checking.requireProject(request.actor, request.projectId, true, tx);
      const [current] = await tx.select().from(agentManagementPolicies).where(and(
        eq(agentManagementPolicies.tenantId, request.actor.tenantId),
        eq(agentManagementPolicies.id, policy.id),
        eq(agentManagementPolicies.projectId, request.projectId),
        eq(agentManagementPolicies.actorId, request.actor.personId),
      )).for('update');
      if (!current || !current.enabled || !current.analysisGranted || current.lastAnalysisFingerprint !== request.factsFingerprint) return;
      if (!await checking.isFactsConfigurationCurrent(request.actor, request.facts, tx)) return;
      const candidates: ManagementActionCandidate[] = [];
      for (const finding of findings) {
        if (!this.findingMatchesFacts(request.facts, finding)) continue;
        const candidate = await checking.modelActionCandidate(request.actor, request.projectId, finding, tx);
        if (candidate) candidates.push(candidate);
      }
      await this.upsertActions(tx, request.actor, current, candidates);
      await tx.update(agentManagementPolicies).set({
        lastAnalysisStatus: 'completed',
        updatedAt: new Date().toISOString(),
      }).where(and(eq(agentManagementPolicies.tenantId, current.tenantId), eq(agentManagementPolicies.id, current.id)));
    });
  }

  async failManagementAnalysis(request: ManagementAnalysisRequest, tx?: ManagementTransaction): Promise<void> {
    const checking = this.workChecking;
    if (!checking) return;
    const settle = async (outcomeTx: ManagementTransaction): Promise<void> => {
      const execution = currentModuleJob(this.runtime);
      if (execution) {
        const [job] = await outcomeTx.select({ epochs: moduleJobs.epochs }).from(moduleJobs).where(and(
          eq(moduleJobs.tenantId, execution.tenantId),
          eq(moduleJobs.id, execution.id),
        ));
        const workEpoch = job?.epochs.find(epoch => epoch.moduleId === 'work')?.epoch;
        if (!workEpoch || !await checking.isCurrentWorkEpoch(request.actor.tenantId, workEpoch, outcomeTx)) return;
      }
      const [current] = await outcomeTx.select({ id: agentManagementPolicies.id }).from(agentManagementPolicies).where(and(
        eq(agentManagementPolicies.tenantId, request.actor.tenantId),
        eq(agentManagementPolicies.id, request.policyId),
        eq(agentManagementPolicies.projectId, request.projectId),
        eq(agentManagementPolicies.actorId, request.actor.personId),
        eq(agentManagementPolicies.enabled, true),
        eq(agentManagementPolicies.analysisGranted, true),
        eq(agentManagementPolicies.lastAnalysisStatus, 'queued'),
        eq(agentManagementPolicies.lastAnalysisFingerprint, request.factsFingerprint),
      )).for('update');
      if (!current) return;
      await outcomeTx.update(agentManagementPolicies).set({
        lastAnalysisStatus: 'failed',
        updatedAt: new Date().toISOString(),
      }).where(and(
        eq(agentManagementPolicies.tenantId, request.actor.tenantId),
        eq(agentManagementPolicies.id, current.id),
        eq(agentManagementPolicies.lastAnalysisStatus, 'queued'),
        eq(agentManagementPolicies.lastAnalysisFingerprint, request.factsFingerprint),
      ));
    };
    if (tx) return settle(tx);
    await moduleJobOutcomeTransaction(this.runtime, settle);
  }


  async prepareIntake(actor: Actor, projectId: string, intakeId: string): Promise<IntakePreparationView> {
    return this.requireWorkChecking().prepareIntake(actor, projectId, idSchema.parse(intakeId));
  }

  async compareArrangements(actor: Actor, projectId: string, input: unknown) {
    const parsed = managementArrangementCompareInputSchema.parse(input);
    return this.requireWorkChecking().compareArrangements(actor, projectId, parsed);
  }

  async reviewAssistance(actor: Actor, projectId: string, issueId: string): Promise<ReviewAssistanceView> {
    return this.requireWorkChecking().reviewAssistance(actor, projectId, idSchema.parse(issueId));
  }

  async reportToActions(actor: Actor, projectId: string, reportId: string): Promise<ReportToActionView> {
    return this.requireWorkChecking().reportToActions(actor, projectId, idSchema.parse(reportId));
  }


  async createNotificationPreview(actor: Actor, input: unknown) {
    this.requireWorkChecking();
    const previewer = this.requireNotificationPreviewer();
    return previewer.createPreview(actor, managementNotificationPreviewInputSchema.parse(input));
  }

  async confirmNotificationPreview(actor: Actor, previewId: string, input: unknown) {
    this.requireWorkChecking();
    const previewer = this.requireNotificationPreviewer();
    const parsed = managementNotificationPreviewConfirmInputSchema.parse(input);
    return previewer.confirmPreview(actor, idSchema.parse(previewId), parsed.confirmationHash);
  }

  private async enqueuePolicyScan(
    policy: PolicyRecord,
    sourceOwner: string,
    sourceKey: string,
    eventKey: string | null,
    scheduledFor: string,
  ): Promise<void> {
    const checking = this.workChecking;
    if (!checking) return;
    const actor = { tenantId: policy.tenantId, personId: policy.actorId };
    try {
      await tenantTransaction(this.runtime, actor, 'management', 'enqueue_scan', async tx => {
        const [current] = await tx.select().from(agentManagementPolicies).where(and(
          eq(agentManagementPolicies.tenantId, actor.tenantId),
          eq(agentManagementPolicies.id, policy.id),
          eq(agentManagementPolicies.projectId, policy.projectId),
          eq(agentManagementPolicies.actorId, actor.personId),
          eq(agentManagementPolicies.version, policy.version),
          eq(agentManagementPolicies.enabled, true),
        )).for('update');
        if (!current) return;
        await checking.requireProject(actor, current.projectId, true, tx);
        const dedupeKey = eventKey === null
          ? `management:${current.id}:${current.version}:schedule:${scheduledFor}`
          : `management:${current.id}:${current.version}:event:${eventKey}`;
        if (eventKey === null) {
          const [pending] = await tx.select({ id: moduleJobs.id }).from(moduleJobs).where(and(
            eq(moduleJobs.tenantId, actor.tenantId),
            eq(moduleJobs.key, 'agent-management'),
            eq(moduleJobs.purpose, 'schedule'),
            inArray(moduleJobs.status, ['queued', 'running', 'retry_wait']),
            sql`${moduleJobs.payload}->>'policyId' = ${current.id}`,
            sql`${moduleJobs.payload}->>'policyVersion' = ${String(current.version)}`,
          )).for('update');
          if (pending) return;
        }
        let frozenScheduledFor = scheduledFor;
        if (eventKey !== null) {
          const [existing] = await tx.select({ payload: moduleJobs.payload }).from(moduleJobs).where(and(
            eq(moduleJobs.tenantId, actor.tenantId),
            eq(moduleJobs.key, 'agent-management'),
            eq(moduleJobs.sourceOwner, sourceOwner),
            eq(moduleJobs.sourceKey, sourceKey),
            eq(moduleJobs.dedupeKey, dedupeKey),
            sql`${moduleJobs.payload}->>'policyId' = ${current.id}`,
            sql`${moduleJobs.payload}->>'policyVersion' = ${String(current.version)}`,
            sql`${moduleJobs.payload}->>'eventKey' = ${eventKey}`,
          )).for('update');
          const known = managementScanJobSchema.safeParse(existing?.payload);
          if (
            known.success
            && known.data.policyId === current.id
            && known.data.policyVersion === current.version
            && known.data.eventKey === eventKey
          ) {
            frozenScheduledFor = known.data.scheduledFor;
          }
        }
        await enqueueModuleJob(this.runtime, tx, {
          key: 'agent-management',
          source: { owner: sourceOwner, key: sourceKey },
          payload: {
            projectId: current.projectId,
            policyId: current.id,
            policyVersion: current.version,
            eventKey,
            scheduledFor: frozenScheduledFor,
          },
          dedupeKey,
          participants: ['work'],
          purpose: eventKey === null ? 'schedule' : 'ordinary',
        });
      });
    } catch (error) {
      if (error instanceof DomainError && error.code.startsWith('JOB_')) throw error;
      if (error instanceof DomainError && error.code.startsWith('MODULE_')) return;
      if (error instanceof DomainError) {
        await this.disableRevokedPolicy(policy);
        return;
      }
      throw error;
    }
  }

  private async policyForActor(
    actor: Actor,
    projectId: string,
    create: boolean,
    tx?: ManagementTransaction,
  ): Promise<PolicyRecord> {
    const [current] = tx
      ? await tx.select().from(agentManagementPolicies).where(and(
        eq(agentManagementPolicies.tenantId, actor.tenantId),
        eq(agentManagementPolicies.projectId, projectId),
        eq(agentManagementPolicies.actorId, actor.personId),
      )).for('update')
      : await this.runtime.db.select().from(agentManagementPolicies).where(and(
        eq(agentManagementPolicies.tenantId, actor.tenantId),
        eq(agentManagementPolicies.projectId, projectId),
        eq(agentManagementPolicies.actorId, actor.personId),
      ));
    if (current || !create) {
      if (!current) throw new DomainError(404, 'MANAGEMENT_POLICY_NOT_FOUND', '项目管理策略不存在');
      return current;
    }
    if (!tx) {
      return tenantTransaction(this.runtime, actor, 'management', 'create_policy', async policyTx => {
        await this.requireWorkChecking().requireProject(actor, projectId, true, policyTx);
        return this.policyForActor(actor, projectId, true, policyTx);
      });
    }
    const [created] = await tx.insert(agentManagementPolicies).values({
      tenantId: actor.tenantId,
      projectId,
      actorId: actor.personId,
      enabled: false,
      analysisGranted: false,
      intervalMinutes: 60,
      cooldownMinutes: 30,
      analysisBudgetUsd: null,
      nextScanAt: null,
      lastAnalysisStatus: 'disabled',
    }).onConflictDoNothing().returning();
    if (created) return created;
    const [retried] = await tx.select().from(agentManagementPolicies).where(and(
      eq(agentManagementPolicies.tenantId, actor.tenantId),
      eq(agentManagementPolicies.projectId, projectId),
      eq(agentManagementPolicies.actorId, actor.personId),
    ));
    if (!retried) throw new DomainError(409, 'MANAGEMENT_POLICY_CREATE_CONFLICT', '项目管理策略创建冲突，请重试');
    return retried;
  }


  private async persistScan(actor: Actor, policy: PolicyRecord, facts: ManagementProjectFacts, eventKey: string | null): Promise<PolicyRecord> {
    const checking = this.requireWorkChecking();
    const candidates = checking.ruleCandidates(actor, facts);
    return tenantTransaction(this.runtime, actor, 'management', 'persist_scan', async tx => {
      await checking.requireProject(actor, policy.projectId, true, tx);
      const [current] = await tx.select().from(agentManagementPolicies).where(and(
        eq(agentManagementPolicies.tenantId, actor.tenantId),
        eq(agentManagementPolicies.id, policy.id),
        eq(agentManagementPolicies.projectId, policy.projectId),
        eq(agentManagementPolicies.actorId, actor.personId),
        eq(agentManagementPolicies.version, policy.version),
      )).for('update');
      if (!current) throw new DomainError(409, 'MANAGEMENT_POLICY_STALE', '项目管理策略已变更，不能处理旧扫描');
      if (!await checking.isFactsConfigurationCurrent(actor, facts, tx)) return current;
      const now = new Date();
      await this.upsertActions(tx, actor, current, candidates, new Set(facts.scenario.enabledChecks));
      const nextWakeAt = current.enabled
        ? await this.nextDecisionWake(tx, actor.tenantId, current.projectId, now)
        : null;
      const intervalAt = new Date(now.getTime() + current.intervalMinutes * 60_000).toISOString();
      const [updated] = await tx.update(agentManagementPolicies).set({
        lastScannedAt: now.toISOString(),
        nextScanAt: current.enabled ? (nextWakeAt === null || Date.parse(nextWakeAt) > Date.parse(intervalAt) ? intervalAt : nextWakeAt) : null,
        lastEventKey: eventKey ?? current.lastEventKey,
        updatedAt: now.toISOString(),
      }).where(and(
        eq(agentManagementPolicies.tenantId, actor.tenantId),
        eq(agentManagementPolicies.id, current.id),
        eq(agentManagementPolicies.version, policy.version),
      )).returning();
      if (!updated) throw new DomainError(409, 'MANAGEMENT_POLICY_UPDATE_CONFLICT', '项目管理策略已变更，请重试扫描');
      return updated;
    });
  }

  private async requestAnalysis(actor: Actor, policy: PolicyRecord, facts: ManagementProjectFacts): Promise<PolicyRecord> {
    const checking = this.requireWorkChecking();
    if (!policy.enabled) return policy;
    if (!policy.analysisGranted) {
      return this.setAnalysisState(policy, 'not_granted', null);
    }
    if (!this.analysisDispatcher) {
      return this.setAnalysisState(policy, 'unavailable', null);
    }
    const now = Date.now();
    if (policy.lastAnalysisAt && now - Date.parse(policy.lastAnalysisAt) < policy.cooldownMinutes * 60_000) return policy;
    const fingerprint = createHash('sha256').update(JSON.stringify(facts)).digest('hex');
    const claimed = await tenantTransaction(this.runtime, actor, 'management', 'request_analysis', async tx => {
      await checking.requireProject(actor, policy.projectId, true, tx);
      const [current] = await tx.select().from(agentManagementPolicies).where(and(
        eq(agentManagementPolicies.tenantId, actor.tenantId),
        eq(agentManagementPolicies.id, policy.id),
        eq(agentManagementPolicies.projectId, policy.projectId),
        eq(agentManagementPolicies.actorId, actor.personId),
      )).for('update');
      if (!current || !current.enabled || !current.analysisGranted) return null;
      if (!await checking.isFactsConfigurationCurrent(actor, facts, tx)) return null;
      if (current.lastAnalysisAt && now - Date.parse(current.lastAnalysisAt) < current.cooldownMinutes * 60_000) return null;
      const [updated] = await tx.update(agentManagementPolicies).set({
        lastAnalysisAt: new Date(now).toISOString(),
        lastAnalysisStatus: 'queued',
        lastAnalysisRunId: null,
        lastAnalysisFingerprint: fingerprint,
        updatedAt: new Date(now).toISOString(),
      }).where(and(eq(agentManagementPolicies.tenantId, current.tenantId), eq(agentManagementPolicies.id, current.id))).returning();
      return updated ?? null;
    });
    if (!claimed) return policy;
    const request: ManagementAnalysisRequest = {
      actor,
      policyId: claimed.id,
      projectId: claimed.projectId,
      facts,
      factsFingerprint: fingerprint,
      budgetUsd: claimed.analysisBudgetUsd,
    };
    try {
      const result = await this.analysisDispatcher.enqueueManagementAnalysis(request);
      return tenantTransaction(this.runtime, actor, 'management', 'record_analysis_request', async tx => {
        await checking.requireProject(actor, claimed.projectId, true, tx);
        const [current] = await tx.select().from(agentManagementPolicies).where(and(
          eq(agentManagementPolicies.tenantId, actor.tenantId),
          eq(agentManagementPolicies.id, claimed.id),
          eq(agentManagementPolicies.projectId, claimed.projectId),
          eq(agentManagementPolicies.actorId, actor.personId),
        )).for('update');
        if (!current || current.lastAnalysisFingerprint !== fingerprint) return current ?? claimed;
        const status = result.status === 'queued' ? 'queued' : 'unavailable';
        const [updated] = await tx.update(agentManagementPolicies).set({
          lastAnalysisStatus: status,
          lastAnalysisRunId: result.runId,
          updatedAt: new Date().toISOString(),
        }).where(and(eq(agentManagementPolicies.tenantId, current.tenantId), eq(agentManagementPolicies.id, current.id))).returning();
        return updated ?? current;
      });
    } catch (error) {
      if (error instanceof DomainError && error.code.startsWith('JOB_')) throw error;
      return this.setAnalysisState(claimed, 'failed', fingerprint);
    }
  }

  private async setAnalysisState(policy: PolicyRecord, status: PolicyRecord['lastAnalysisStatus'], fingerprint: string | null): Promise<PolicyRecord> {
    const checking = this.requireWorkChecking();
    const actor = { tenantId: policy.tenantId, personId: policy.actorId };
    return tenantTransaction(this.runtime, actor, 'management', 'set_analysis_state', async tx => {
      await checking.requireProject(actor, policy.projectId, true, tx);
      const [current] = await tx.select().from(agentManagementPolicies).where(and(
        eq(agentManagementPolicies.tenantId, policy.tenantId),
        eq(agentManagementPolicies.id, policy.id),
        eq(agentManagementPolicies.projectId, policy.projectId),
        eq(agentManagementPolicies.actorId, policy.actorId),
      )).for('update');
      if (!current || current.version !== policy.version || (fingerprint !== null && current.lastAnalysisFingerprint !== fingerprint)) {
        return current ?? policy;
      }
      const [updated] = await tx.update(agentManagementPolicies).set({
        lastAnalysisStatus: status,
        lastAnalysisFingerprint: fingerprint,
        lastAnalysisRunId: null,
        updatedAt: new Date().toISOString(),
      }).where(and(
        eq(agentManagementPolicies.tenantId, policy.tenantId),
        eq(agentManagementPolicies.id, policy.id),
      )).returning();
      return updated ?? current;
    });
  }

  private async upsertActions(
    tx: ManagementTransaction,
    actor: Actor,
    policy: PolicyRecord,
    candidates: ManagementActionCandidate[],
    enabledChecks?: ReadonlySet<string>,
  ): Promise<void> {
    const checking = this.requireWorkChecking();
    await this.lockDecisionProject(tx, actor.tenantId, policy.projectId);
    if (enabledChecks) await this.wakeDueDecisionItems(tx, actor, policy.projectId, enabledChecks);
    const existing = await tx.select().from(decisionItems).where(and(
      eq(decisionItems.tenantId, actor.tenantId),
      eq(decisionItems.projectId, policy.projectId),
    )).for('update');
    const activeByKey = new Map<string, ActionRecord>();
    const closedByKey = new Map<string, ActionRecord>();
    for (const action of existing) {
      if (action.status !== 'closed') {
        activeByKey.set(action.dedupeKey, action);
        continue;
      }
      const previous = closedByKey.get(action.dedupeKey);
      if (!previous || previous.cycle < action.cycle) closedByKey.set(action.dedupeKey, action);
    }
    const now = new Date().toISOString();
    if (enabledChecks) {
      for (const previous of closedByKey.values()) {
        if (activeByKey.has(previous.dedupeKey) || !enabledChecks.has(previous.kind)
          || previous.closure?.kind !== 'risk_accepted' || previous.closure.reviewAt === null
          || Date.parse(previous.closure.reviewAt) > Date.parse(now)) continue;
        let sourceVersion: number | null;
        try {
          sourceVersion = await checking.currentActionSourceVersion(actor, previous, tx);
        } catch (error) {
          if (error instanceof DomainError) continue;
          throw error;
        }
        const ownerId = previous.ownerId && await checking.validateActionOwner(actor, policy.projectId, previous.ownerId, tx)
          ? previous.ownerId : actor.personId;
        const [review] = await tx.insert(decisionItems).values({
          tenantId: actor.tenantId, projectId: policy.projectId, policyId: policy.id,
          dedupeKey: previous.dedupeKey, source: previous.source, status: 'open',
          kind: previous.kind, severity: previous.severity, title: previous.title, explanation: previous.explanation,
          objectType: previous.objectType, objectId: previous.objectId, objectVersion: sourceVersion, ownerId,
          actionUrls: previous.actionUrls,
          evidence: {
            ...previous.evidence,
            known: [...previous.evidence.known.filter(value => !value.startsWith(`${previous.objectType}:${previous.objectId}:version:`)),
              `${previous.objectType}:${previous.objectId}:version:${sourceVersion ?? 'none'}`].slice(-20),
          },
          cycle: previous.cycle + 1, previousItemId: previous.id, conditionKey: previous.conditionKey,
          lastObservedAt: now, updatedAt: now,
        }).returning();
        if (!review) throw new Error('Decision risk review creation returned no row');
        await this.insertDecisionEvent(tx, actor, review, null, 'risk_review_due', '已接受风险的复查期限已到，建立独立复查周期', {
          previousItemId: previous.id, reviewAt: previous.closure.reviewAt, riskScope: previous.closure.riskScope,
        });
        activeByKey.set(review.dedupeKey, review);
      }
    }
    const seen = new Set<string>();
    for (const candidate of candidates) {
      if (seen.has(candidate.dedupeKey)) continue;
      let currentCandidateVersion: number | null;
      try {
        currentCandidateVersion = await checking.currentActionSourceVersion(actor, {
          projectId: policy.projectId,
          source: candidate.source,
          kind: candidate.kind,
          objectType: candidate.objectType,
          objectId: candidate.objectId,
          proposalId: null,
          proposalHash: null,
        }, tx);
      } catch (error) {
        if (error instanceof DomainError) continue;
        throw error;
      }
      if (currentCandidateVersion !== candidate.objectVersion) continue;
      seen.add(candidate.dedupeKey);
      const active = activeByKey.get(candidate.dedupeKey);
      if (active) {
        if (!this.candidateChanged(active, candidate)) {
          await tx.update(decisionItems).set({ lastObservedAt: now }).where(and(
            eq(decisionItems.tenantId, actor.tenantId),
            eq(decisionItems.id, active.id),
            eq(decisionItems.rowVersion, active.rowVersion),
          ));
          continue;
        }
        const [updated] = await tx.update(decisionItems).set({
          kind: candidate.kind,
          severity: candidate.severity,
          title: candidate.title,
          explanation: candidate.explanation,
          objectType: candidate.objectType,
          objectId: candidate.objectId,
          objectVersion: candidate.objectVersion,
          actionUrls: candidate.actionUrls,
          evidence: candidate.evidence,
          source: candidate.source,
          conditionKey: candidate.conditionKey,
          lastObservedAt: now,
          rowVersion: sql`${decisionItems.rowVersion} + 1`,
          updatedAt: now,
        }).where(and(
          eq(decisionItems.tenantId, actor.tenantId),
          eq(decisionItems.id, active.id),
          eq(decisionItems.rowVersion, active.rowVersion),
        )).returning();
        if (!updated) throw new DomainError(409, 'DECISION_ITEM_VERSION_CONFLICT', '事项在扫描期间已被更新');
        await this.insertDecisionEvent(tx, actor, updated, active.status, 'observed', '扫描发现当前风险证据变化', {
          source: candidate.source,
          conditionKey: candidate.conditionKey,
        });
        continue;
      }
      const previous = closedByKey.get(candidate.dedupeKey);
      if (previous && !this.startsNewCycle(previous, candidate, now)) {
        const [closedEvent] = await tx.select({ createdAt: decisionEvents.createdAt }).from(decisionEvents).where(and(
          eq(decisionEvents.tenantId, actor.tenantId),
          eq(decisionEvents.itemId, previous.id),
          eq(decisionEvents.itemVersion, previous.rowVersion),
          eq(decisionEvents.toStatus, 'closed'),
        )).limit(1);
        // Compare database event times; closedAt comes from the application clock.
        if (!closedEvent || !await checking.wasRiskClearedSince(actor, previous, closedEvent.createdAt, tx)) continue;
      }
      let ownerId = candidate.ownerId ?? policy.actorId;
      if (!await checking.validateActionOwner(actor, policy.projectId, ownerId, tx)) {
        const [fallback] = await checking.eligibleActionOwners(actor, policy.projectId, tx);
        if (!fallback) {
          throw new DomainError(409, 'DECISION_OWNER_UNAVAILABLE', '当前项目没有可处理该事项的管理者');
        }
        ownerId = fallback.id;
      }
      const [created] = await tx.insert(decisionItems).values({
        tenantId: actor.tenantId,
        projectId: policy.projectId,
        policyId: policy.id,
        dedupeKey: candidate.dedupeKey,
        source: candidate.source,
        status: 'open',
        kind: candidate.kind,
        severity: candidate.severity,
        title: candidate.title,
        explanation: candidate.explanation,
        objectType: candidate.objectType,
        objectId: candidate.objectId,
        objectVersion: candidate.objectVersion,
        ownerId,
        nextCheckAt: candidate.nextCheckAt,
        actionUrls: candidate.actionUrls,
        evidence: candidate.evidence,
        cycle: (previous?.cycle ?? 0) + 1,
        previousItemId: previous?.id ?? null,
        conditionKey: candidate.conditionKey,
        lastObservedAt: now,
        updatedAt: now,
      }).returning();
      if (!created) throw new Error('Decision scan creation returned no row');
      await this.insertDecisionEvent(tx, actor, created, null, previous ? 'recurred' : 'created', previous
        ? '风险在新的处置周期中再次出现'
        : '扫描发现新的风险', {
        source: candidate.source,
        conditionKey: candidate.conditionKey,
        previousItemId: previous?.id ?? null,
      });
    }
    if (!enabledChecks) return;
    for (const action of existing) {
      if (
        action.status === 'closed'
        || !enabledChecks.has(action.kind)
        || seen.has(action.dedupeKey)
      ) continue;
      let sourceVersion: number | null;
      try {
        sourceVersion = await checking.currentActionSourceVersion(actor, action, tx);
      } catch (error) {
        if (error instanceof DomainError) continue;
        throw error;
      }
      if (sourceVersion === action.objectVersion) continue;
      const sourceRef = `${action.objectType}:${action.objectId}:version:${sourceVersion ?? 'none'}`;
      const known = [
        ...action.evidence.known.filter(value => !value.startsWith(`${action.objectType}:${action.objectId}:version:`)),
        sourceRef,
      ].slice(-20);
      const [updated] = await tx.update(decisionItems).set({
        objectVersion: sourceVersion,
        evidence: { ...action.evidence, known },
        lastObservedAt: now,
        rowVersion: sql`${decisionItems.rowVersion} + 1`,
        updatedAt: now,
      }).where(and(
        eq(decisionItems.tenantId, actor.tenantId),
        eq(decisionItems.id, action.id),
        eq(decisionItems.rowVersion, action.rowVersion),
      )).returning();
      if (!updated) throw new DomainError(409, 'DECISION_ITEM_VERSION_CONFLICT', '事项在扫描期间已被更新');
      await this.insertDecisionEvent(tx, actor, updated, action.status, 'source_refreshed', '扫描确认来源版本已变化；尚未关闭事项', {
        sourceVersion,
        sourceRef,
      });
    }
  }


  private async disableRevokedPolicy(policy: PolicyRecord): Promise<void> {
    await tenantTransaction(
      this.runtime,
      { tenantId: policy.tenantId, system: 'management-policy-revocation' },
      'management',
      'disable_revoked_policy',
      async tx => {
        await tx.update(agentManagementPolicies).set({
          enabled: false,
          analysisGranted: false,
          nextScanAt: null,
          lastAnalysisStatus: 'not_granted',
          lastAnalysisRunId: null,
          lastAnalysisFingerprint: null,
          version: sql`${agentManagementPolicies.version} + 1`,
          updatedAt: new Date().toISOString(),
        }).where(and(
          eq(agentManagementPolicies.tenantId, policy.tenantId),
          eq(agentManagementPolicies.id, policy.id),
          eq(agentManagementPolicies.enabled, true),
        ));
      },
    );
  }

  private overviewView(policy: PolicyRecord, facts: ManagementProjectFacts, actions: DecisionItemView[]): ManagementOverviewView {
    const status = policy.enabled ? policy.analysisGranted ? policy.lastAnalysisStatus : 'not_granted' : 'disabled';
    return {
      projectId: policy.projectId,
      generatedAt: facts.asOf,
      policy: this.policyView(policy),
      actions,
      facts: facts.summary,
      analysis: {
        status,
        reason: status === 'disabled'
          ? '项目管理扫描未启用。'
          : status === 'not_granted'
            ? '尚未获得该负责人对模型分析和费用上限的明确授权。'
            : status === 'ready'
              ? '模型分析已获授权，将在下一次扫描时请求运行时。'
              : status === 'unavailable'
                ? '运行时或模型不可用；未生成模型分析。'
                : status === 'failed'
                  ? '模型分析请求失败；规则风险扫描结果仍然可用。'
                  : null,
        runId: policy.lastAnalysisRunId,
      },
    };
  }

  private policyView(policy: PolicyRecord): ManagementPolicyView {
    return {
      id: policy.id,
      tenantId: policy.tenantId,
      projectId: policy.projectId,
      actorId: policy.actorId,
      version: policy.version,
      enabled: policy.enabled,
      analysisGranted: policy.analysisGranted,
      intervalMinutes: policy.intervalMinutes,
      cooldownMinutes: policy.cooldownMinutes,
      analysisBudgetUsd: policy.analysisBudgetUsd,
      nextScanAt: policy.nextScanAt,
      lastScannedAt: policy.lastScannedAt,
      lastAnalysisAt: policy.lastAnalysisAt,
      lastAnalysisStatus: policy.lastAnalysisStatus,
      lastAnalysisRunId: policy.lastAnalysisRunId,
    };
  }

  private actionView = (action: ActionRecord): DecisionItemView => ({
    id: action.id,
    projectId: action.projectId,
    dedupeKey: action.dedupeKey,
    status: action.status,
    kind: action.kind,
    severity: action.severity,
    title: action.title,
    explanation: action.explanation,
    objectType: action.objectType,
    objectId: action.objectId,
    objectVersion: action.objectVersion,
    ownerId: action.ownerId,
    nextCheckAt: action.nextCheckAt,
    actionUrls: action.actionUrls,
    evidence: action.evidence,
    source: action.source,
    cycle: action.cycle,
    previousItemId: action.previousItemId,
    lastObservedAt: action.lastObservedAt,
    closedAt: action.closedAt,
    closure: action.closure,
    proposalId: action.proposalId,
    proposalHash: action.proposalHash,
    rowVersion: action.rowVersion,
    createdAt: action.createdAt,
    updatedAt: action.updatedAt,
  });

  private eventView = (event: typeof decisionEvents.$inferSelect): DecisionEventView => ({
    id: event.id,
    itemId: event.itemId,
    itemVersion: event.itemVersion,
    type: event.type,
    actorId: event.actorId,
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    reason: event.reason,
    details: event.details,
    createdAt: event.createdAt,
  });

  private async insertDecisionEvent(
    tx: ManagementTransaction,
    actor: Actor,
    item: ActionRecord,
    fromStatus: ActionRecord['status'] | null,
    type: string,
    reason: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    await tx.insert(decisionEvents).values({
      tenantId: actor.tenantId,
      itemId: item.id,
      itemVersion: item.rowVersion,
      type,
      actorId: actor.personId,
      fromStatus,
      toStatus: item.status,
      reason,
      details,
    });
  }

  private assertActionVersions(action: ActionRecord, input: DecisionDispositionInput): void {
    if (action.rowVersion !== input.version) {
      throw new DomainError(409, 'DECISION_ITEM_VERSION_CONFLICT', '事项已被更新，请刷新后重试');
    }
    if (action.objectVersion !== input.objectVersion) {
      throw new DomainError(409, 'DECISION_SOURCE_VERSION_CONFLICT', '事项来源版本已变化，请重新核对当前事实');
    }
  }

  private requireFuture(value: string, now: Date): void {
    if (Date.parse(value) <= now.getTime()) {
      throw new DomainError(400, 'DECISION_NEXT_CHECK_INVALID', '下次检查时间必须晚于当前服务器时间');
    }
  }

  private manualDedupeSuffix(input: DecisionCreateInput): string {
    return createHash('sha256').update(JSON.stringify({
      title: input.title,
      explanation: input.explanation,
    })).digest('hex').slice(0, 24);
  }

  private candidateChanged(action: ActionRecord, candidate: ManagementActionCandidate): boolean {
    return action.kind !== candidate.kind
      || action.severity !== candidate.severity
      || action.title !== candidate.title
      || action.explanation !== candidate.explanation
      || action.objectType !== candidate.objectType
      || action.objectId !== candidate.objectId
      || action.objectVersion !== candidate.objectVersion
      || action.source !== candidate.source
      || action.conditionKey !== candidate.conditionKey
      || JSON.stringify(action.actionUrls) !== JSON.stringify(candidate.actionUrls)
      || JSON.stringify(action.evidence) !== JSON.stringify(candidate.evidence);
  }

  private startsNewCycle(previous: ActionRecord, candidate: ManagementActionCandidate, now: string): boolean {
    if (previous.closure?.kind === 'legacy_unknown') {
      return previous.objectVersion !== candidate.objectVersion
        && previous.explanation !== candidate.explanation;
    }
    if (previous.closure?.kind === 'fact_verified') return true;
    if (previous.closure?.kind === 'risk_accepted') {
      return previous.conditionKey !== candidate.conditionKey
        || (previous.closure.reviewAt !== null && previous.closure.reviewAt <= now);
    }
    return previous.conditionKey !== candidate.conditionKey;
  }

  private async lockDecisionProject(tx: ManagementTransaction, tenantId: string, projectId: string): Promise<void> {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${tenantId}:${projectId}:decision-items`})::bigint)`);
  }

  private async wakeDueDecisionItems(
    tx: ManagementTransaction,
    actor: Actor,
    projectId: string,
    enabledChecks: ReadonlySet<string>,
  ): Promise<void> {
    const now = new Date().toISOString();
    const due = await tx.select().from(decisionItems).where(and(
      eq(decisionItems.tenantId, actor.tenantId),
      eq(decisionItems.projectId, projectId),
      inArray(decisionItems.status, ['awaiting_input', 'snoozed']),
      sql`${decisionItems.nextCheckAt} is not null and ${decisionItems.nextCheckAt} <= ${now}`,
    )).for('update');
    for (const action of due) {
      if (!enabledChecks.has(action.kind)) continue;
      const [updated] = await tx.update(decisionItems).set({
        status: 'open',
        nextCheckAt: null,
        rowVersion: sql`${decisionItems.rowVersion} + 1`,
        updatedAt: now,
      }).where(and(
        eq(decisionItems.tenantId, action.tenantId),
        eq(decisionItems.id, action.id),
        eq(decisionItems.rowVersion, action.rowVersion),
      )).returning();
      if (!updated) throw new DomainError(409, 'DECISION_ITEM_VERSION_CONFLICT', '事项在到期复查期间已被更新');
      await this.insertDecisionEvent(tx, actor, updated, action.status, 'wake_due', '复查时间已到，事项重新开放处理', {
        nextCheckAt: action.nextCheckAt,
        wokenAt: now,
      });
    }
  }

  private async scheduleDecisionWake(
    tx: ManagementTransaction,
    actor: Actor,
    action: ActionRecord,
    nextCheckAt: string,
    preferredOwnerId: string | null,
  ): Promise<void> {
    const checking = this.requireWorkChecking();
    const policies = await tx.select().from(agentManagementPolicies).where(and(
      eq(agentManagementPolicies.tenantId, action.tenantId),
      eq(agentManagementPolicies.projectId, action.projectId),
      eq(agentManagementPolicies.enabled, true),
    )).for('update');
    const authorized: PolicyRecord[] = [];
    for (const policy of policies) {
      if (await checking.validateActionOwner(actor, action.projectId, policy.actorId, tx)) {
        authorized.push(policy);
      }
    }
    const policy = authorized.find(candidate => candidate.actorId === preferredOwnerId)
      ?? authorized.find(candidate => candidate.id === action.policyId)
      ?? authorized[0];
    if (!policy) {
      throw new DomainError(409, 'DECISION_WAKE_POLICY_DISABLED', '当前负责人或项目管理者必须启用扫描策略后才能设置到期复查');
    }
    if (policy.nextScanAt !== null && Date.parse(policy.nextScanAt) <= Date.parse(nextCheckAt)) return;
    await tx.update(agentManagementPolicies).set({
      nextScanAt: nextCheckAt,
      updatedAt: new Date().toISOString(),
    }).where(and(
      eq(agentManagementPolicies.tenantId, policy.tenantId),
      eq(agentManagementPolicies.id, policy.id),
      eq(agentManagementPolicies.version, policy.version),
    ));
  }
  private async nextDecisionWake(
    tx: ManagementTransaction,
    tenantId: string,
    projectId: string,
    now: Date,
  ): Promise<string | null> {
    const [next] = await tx.select({ nextCheckAt: decisionItems.nextCheckAt }).from(decisionItems).where(and(
      eq(decisionItems.tenantId, tenantId),
      eq(decisionItems.projectId, projectId),
      sql`${decisionItems.nextCheckAt} is not null and ${decisionItems.nextCheckAt} > ${now.toISOString()}`,
      sql`(${decisionItems.status} in ('awaiting_input', 'snoozed') or (${decisionItems.status} = 'closed' and ${decisionItems.closure}->>'kind' = 'risk_accepted'))`,
    )).orderBy(asc(decisionItems.nextCheckAt)).limit(1);
    return next?.nextCheckAt ?? null;
  }

  private findingMatchesFacts(facts: ManagementProjectFacts, finding: ManagementModelFinding): boolean {
    if (finding.objectType === 'project') {
      return finding.objectId === facts.projectId && finding.objectVersion === facts.projectVersion;
    }
    if (finding.objectType === 'issue') {
      return finding.objectVersion === (facts.issues.find(issue => issue.id === finding.objectId)?.version ?? null);
    }
    if (finding.objectType === 'intake') {
      return finding.objectVersion === (facts.intakes.find(intake => intake.id === finding.objectId)?.version ?? null);
    }
    return false;
  }

  private requireWorkChecking(): ManagementWorkCheckingContribution {
    if (!this.workChecking) {
      throw new DomainError(503, 'MANAGEMENT_WORK_UNAVAILABLE', '项目管理未连接当前 Work 检查；无法执行项目管理命令。');
    }
    return this.workChecking;
  }

  private requireNotificationPreviewer(): ManagementNotificationPreviewer {
    if (!this.notificationPreviewer) {
      throw new DomainError(503, 'MANAGEMENT_NOTIFICATION_PREVIEW_UNAVAILABLE', '项目管理未连接通知预览服务；无法创建或确认外部通知。');
    }
    return this.notificationPreviewer;
  }
}
