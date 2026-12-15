import { createHash } from 'node:crypto';
import {
  appointedIssueRoles,
  issueRoleLabels,
  managementModelFindingSchema,
  type IssueRole,
  type Actor,
  type ArrangementComparisonView,
  type DecisionCreateInput,
  type ManagementActionEvidence,
  type ManagementActionUrls,
  type DocumentReferenceView,
  type IntakeInput,
  type IntakePreparationView,
  type IntakeView,
  type IssueView,
  type ManagementFactsSummary,
  type ManagementModelFinding,
  type ManagementProjectFacts,
  type ReportDetailView,
  type ReportToActionView,
  type ResourceRef,
  type ReviewAssistanceView,
  type ThreadAttachmentView,
  type ThreadCommentView,
} from '@yfp/contracts';
import {
  auditEvents,
  issueDependencies,
  issueStatusChanges,
  issues,
  memberships,
  people,
  projectStatuses,
  projects,
  proposals,
  roleGrants,
  workIntakes,
  type Runtime,
} from '@yfp/database';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type {
  ManagementActionCandidate,
  ManagementActionProposal,
  ManagementDecisionTarget,
  ManagementDecisionVerification,
  ManagementManualActionSource,
  ManagementProjectAuthorization,
  ManagementTransaction,
  ManagementWorkCheckingContribution,
} from './agent-management.js';
import type { CollaborationService } from './collaboration.js';
import { DomainError } from './errors.js';
import { moduleReadDatabase, readModuleAvailability } from './tenant-transaction.js';
import type { ReportService } from './reports.js';
import { workProjectGrantPredicate, workProjectManagerRoleKey } from './work-memberships.js';
import { workIssueResource } from './work-resources.js';
import type { WorkService } from './work.js';

const managedIssueStatuses: Record<string, true> = { triage: true, backlog: true, planned: true, active: true, review: true };
const closedIssueStatuses: Record<string, true> = { done: true, cancelled: true };

type WorkManagementCheckingOptions = {
  reports?: ReportService;
  collaboration?: CollaborationService;
};

export function createWorkManagementCheckingContribution(
  runtime: Runtime,
  work: WorkService,
  options: WorkManagementCheckingOptions = {},
): ManagementWorkCheckingContribution {
  return new WorkManagementCheckingContribution(runtime, work, options.reports, options.collaboration);
}

class WorkManagementCheckingContribution implements ManagementWorkCheckingContribution {
  readonly owner = 'work' as const;

  constructor(
    private readonly runtime: Runtime,
    private readonly work: WorkService,
    private readonly reports: ReportService | undefined,
    private readonly collaboration: CollaborationService | undefined,
  ) {}

  async requireProject(
    actor: Actor,
    projectId: string,
    writable: boolean,
    tx?: ManagementTransaction,
  ): Promise<ManagementProjectAuthorization> {
    const authorization = writable
      ? await this.work.requireWritableProject(actor, projectId, true, tx)
      : await this.work.requireProject(actor, projectId, true, tx);
    return {
      project: { id: authorization.project.id, rowVersion: authorization.project.rowVersion },
      membership: { role: authorization.membership.role },
    };
  }

  async isCurrentWorkEpoch(tenantId: string, epoch: number, tx: ManagementTransaction): Promise<boolean> {
    const availability = await readModuleAvailability(this.runtime, tenantId, tx);
    return availability.items.some(item => item.id === 'work' && item.available && item.epoch === epoch);
  }

  createAgentIntake(
    actor: Actor,
    projectId: string,
    input: IntakeInput,
    run: { id: string; token: string },
    draftKey: string,
  ): Promise<IntakeView> {
    return this.work.createAgentIntake(actor, projectId, input, run, draftKey);
  }

  async authorizeActionSource(actor: Actor, target: ManagementDecisionTarget, tx?: ManagementTransaction): Promise<void> {
    if (target.objectType !== 'report') return;
    await this.requireReportSource(actor, target.projectId, target.objectId);
    void tx;
  }

  async currentActionSourceVersion(
    actor: Actor,
    target: ManagementDecisionTarget,
    tx: ManagementTransaction,
  ): Promise<number | null> {
    await this.requireProject(actor, target.projectId, true, tx);
    if (target.objectType === 'issue') {
      const [issue] = await tx.select({ version: issues.rowVersion }).from(issues).where(and(
        eq(issues.tenantId, actor.tenantId),
        eq(issues.id, target.objectId),
        eq(issues.projectId, target.projectId),
      )).for('update');
      if (!issue) throw new DomainError(409, 'DECISION_SOURCE_UNAVAILABLE', '任务当前不可用，不能将缺失视为已解决');
      return issue.version;
    }
    if (target.objectType === 'intake') {
      const [intake] = await tx.select({ version: workIntakes.rowVersion }).from(workIntakes).where(and(
        eq(workIntakes.tenantId, actor.tenantId),
        eq(workIntakes.id, target.objectId),
        eq(workIntakes.projectId, target.projectId),
      )).for('update');
      if (!intake) throw new DomainError(409, 'DECISION_SOURCE_UNAVAILABLE', '分诊输入当前不可用，不能将缺失视为已解决');
      return intake.version;
    }
    if (target.objectType === 'project') {
      const [project] = await tx.select({ version: projects.rowVersion }).from(projects).where(and(
        eq(projects.tenantId, actor.tenantId),
        eq(projects.id, target.projectId),
        eq(projects.id, target.objectId),
      )).for('update');
      if (!project) throw new DomainError(409, 'DECISION_SOURCE_UNAVAILABLE', '项目当前不可用，不能将缺失视为已解决');
      return project.version;
    }
    return (await this.requireReportSource(actor, target.projectId, target.objectId)).rowVersion;
  }

  async wasRiskClearedSince(
    actor: Actor,
    target: ManagementDecisionTarget,
    since: string,
    tx: ManagementTransaction,
  ): Promise<boolean> {
    if (target.objectType !== 'issue') return false;
    await this.requireProject(actor, target.projectId, true, tx);
    const [cleared] = await tx.select({ id: auditEvents.id }).from(auditEvents).where(and(
      eq(auditEvents.tenantId, actor.tenantId),
      eq(auditEvents.entityId, target.objectId),
      sql`${auditEvents.createdAt} > ${since}::timestamptz`,
      sql`(${auditEvents.action} = 'issue.reopened'
        or (${target.kind} = 'blocked' and ${auditEvents.action} = 'issue.unblocked')
        or (${target.kind} = 'review' and (
          ${auditEvents.action} = 'issue.returned'
          or (${auditEvents.action} = 'issue.transitioned' and ${auditEvents.details}->>'from' = 'review'
            and ${auditEvents.details}->>'to' <> 'review')
        )))`,
    )).limit(1);
    return Boolean(cleared);
  }

  async validateActionOwner(
    actor: Actor,
    projectId: string,
    ownerId: string,
    tx: ManagementTransaction,
  ): Promise<boolean> {
    const [owner] = await tx.select({ id: people.id }).from(people)
      .innerJoin(memberships, and(
        eq(memberships.tenantId, people.tenantId),
        eq(memberships.personId, people.id),
      ))
      .innerJoin(roleGrants, workProjectGrantPredicate(
        actor.tenantId,
        memberships.projectId,
        memberships.personId,
        true,
      ))
      .where(and(
        eq(people.tenantId, actor.tenantId),
        eq(people.id, ownerId),
        eq(people.active, true),
        eq(memberships.projectId, projectId),
        eq(roleGrants.roleKey, workProjectManagerRoleKey),
      )).for('update');
    return Boolean(owner);
  }

  async eligibleActionOwners(
    actor: Actor,
    projectId: string,
    tx?: ManagementTransaction,
  ): Promise<Array<{ id: string; name: string }>> {
    await this.requireProject(actor, projectId, false, tx);
    const db = tx ?? moduleReadDatabase(this.runtime);
    const query = db.select({ id: people.id, name: people.name }).from(people)
      .innerJoin(memberships, and(
        eq(memberships.tenantId, people.tenantId),
        eq(memberships.personId, people.id),
      ))
      .innerJoin(roleGrants, workProjectGrantPredicate(
        actor.tenantId,
        memberships.projectId,
        memberships.personId,
        true,
      ))
      .where(and(
        eq(people.tenantId, actor.tenantId),
        eq(people.active, true),
        eq(memberships.projectId, projectId),
        eq(roleGrants.roleKey, workProjectManagerRoleKey),
      )).orderBy(asc(people.name), asc(people.id));
    return tx ? await query.for('update') : await query;
  }

  async manualActionSource(
    actor: Actor,
    projectId: string,
    input: DecisionCreateInput,
    tx: ManagementTransaction,
  ): Promise<ManagementManualActionSource> {
    await this.requireProject(actor, projectId, true, tx);
    if (!decisionSourceSupportsKind(input.objectType, input.kind)) {
      throw new DomainError(400, 'DECISION_SOURCE_KIND_INVALID', '事项类型与所选来源不匹配，不能作为可复验的人工事项创建');
    }
    const conditionKey = manualConditionKey(input);
    if (input.objectType === 'issue') {
      const [issue] = await tx.select().from(issues).where(and(
        eq(issues.tenantId, actor.tenantId),
        eq(issues.id, input.objectId),
        eq(issues.projectId, projectId),
      )).for('update');
      if (!issue) throw new DomainError(404, 'DECISION_SOURCE_NOT_FOUND', '人工事项引用的任务不存在或不属于当前项目');
      return {
        conditionKey,
        objectVersion: issue.rowVersion,
        actionUrls: issueActionUrls(projectId, issue.id, issue.workflow.preset === 'strict', issue.workflow.preset === 'strict' && issue.status === 'review'),
        evidence: decisionIssueEvidence(issue.id, issue.rowVersion),
      };
    }
    if (input.objectType === 'intake') {
      const [intake] = await tx.select().from(workIntakes).where(and(
        eq(workIntakes.tenantId, actor.tenantId),
        eq(workIntakes.id, input.objectId),
        eq(workIntakes.projectId, projectId),
      )).for('update');
      if (!intake) throw new DomainError(404, 'DECISION_SOURCE_NOT_FOUND', '人工事项引用的分诊输入不存在或不属于当前项目');
      return {
        conditionKey,
        objectVersion: intake.rowVersion,
        actionUrls: intakeActionUrls(projectId, intake.id),
        evidence: {
          coverage: ['intakes:current'],
          known: [`intake:${intake.id}:version:${intake.rowVersion}`],
          unavailable: [],
        },
      };
    }
    if (input.objectType === 'project') {
      const [project] = await tx.select().from(projects).where(and(
        eq(projects.tenantId, actor.tenantId),
        eq(projects.id, projectId),
        eq(projects.id, input.objectId),
      )).for('update');
      if (!project) throw new DomainError(404, 'DECISION_SOURCE_NOT_FOUND', '人工事项引用的项目不存在');
      return {
        conditionKey,
        objectVersion: project.rowVersion,
        actionUrls: projectActionUrls(projectId),
        evidence: {
          coverage: ['project:current'],
          known: [`project:${project.id}:version:${project.rowVersion}`],
          unavailable: [],
        },
      };
    }
    const report = await this.requireReportSource(actor, projectId, input.objectId);
    if (report.status !== 'submitted' || report.currentRevision === 0) {
      throw new DomainError(409, 'DECISION_REPORT_SOURCE_UNQUALIFIED', '人工事项只能引用当前有权读取的已提交报告。');
    }
    return {
      conditionKey,
      objectVersion: report.rowVersion,
      actionUrls: {
        arrangement: null,
        intake: null,
        issue: null,
        notification: `/projects/${encodeURIComponent(projectId)}/manage?tab=integrations`,
        report: `/reports?report=${encodeURIComponent(report.id)}`,
        review: null,
      },
      evidence: {
        coverage: ['reports:current-authorized'],
        known: [`report:${report.id}:version:${report.rowVersion}:revision:${report.currentRevision}`],
        unavailable: [],
      },
    };
  }

  async actionProposals(
    actor: Actor,
    target: ManagementDecisionTarget,
    tx?: ManagementTransaction,
  ): Promise<ManagementActionProposal[]> {
    if (target.objectType !== 'issue') return [];
    await this.requireProject(actor, target.projectId, false, tx);
    const db = tx ?? moduleReadDatabase(this.runtime);
    const rows = await db.select({ proposal: proposals }).from(proposals).where(and(
      eq(proposals.tenantId, actor.tenantId),
      eq(proposals.projectId, target.projectId),
      sql`${proposals.content}->>'issueId' = ${target.objectId}`,
    )).orderBy(desc(proposals.createdAt), desc(proposals.id));
    return rows.map(({ proposal }) => ({
      id: proposal.id,
      contentHash: proposal.contentHash,
      status: proposal.status,
      issueTitle: proposal.content.issueTitle,
    }));
  }

  async verifyAction(
    actor: Actor,
    target: ManagementDecisionTarget,
    tx: ManagementTransaction,
  ): Promise<ManagementDecisionVerification> {
    await this.requireProject(actor, target.projectId, true, tx);
    if (target.objectType === 'report') {
      await this.requireReportSource(actor, target.projectId, target.objectId);
      return unsupportedVerification('报告与人工/模型发现没有可复验的确定性关闭谓词；请明确拒绝或接受风险');
    }
    if (target.objectType === 'intake') {
      const [intake] = await tx.select().from(workIntakes).where(and(
        eq(workIntakes.tenantId, actor.tenantId),
        eq(workIntakes.id, target.objectId),
        eq(workIntakes.projectId, target.projectId),
      )).for('update');
      if (!intake) throw new DomainError(409, 'DECISION_SOURCE_UNAVAILABLE', '分诊输入当前不可用，不能将缺失视为已解决');
      if (target.kind !== 'intake') {
        return unsupportedVerification('当前来源不支持该风险类型的确定性复验');
      }
      return {
        supported: true,
        riskPresent: intake.status === 'open',
        objectVersion: intake.rowVersion,
        sourceRefs: [`work:intake:${intake.id}:version:${intake.rowVersion}`],
        evidence: {
          coverage: ['intakes:current'],
          known: [`intake:${intake.id}:version:${intake.rowVersion}`],
          unavailable: [],
        },
        reason: intake.status === 'open' ? '分诊输入当前仍处于待处理状态' : '当前分诊输入不再处于待处理状态',
      };
    }
    if (target.objectType === 'project') {
      const [project] = await tx.select().from(projects).where(and(
        eq(projects.tenantId, actor.tenantId),
        eq(projects.id, target.projectId),
        eq(projects.id, target.objectId),
      )).for('update');
      if (!project) throw new DomainError(409, 'DECISION_SOURCE_UNAVAILABLE', '项目当前不可用，不能将缺失视为已解决');
      if (target.kind === 'wip') {
        const over = (await this.statusLimits(tx, actor.tenantId, target.projectId)).filter(status => status.open > status.limit);
        return {
          supported: true,
          riskPresent: over.length > 0,
          objectVersion: project.rowVersion,
          sourceRefs: [`work:project:${project.id}:version:${project.rowVersion}`],
          evidence: { coverage: ['statuses:current', 'issues:current'], known: over.map(status => `status:${status.statusId}:open:${status.open}`), unavailable: [] },
          reason: over.length > 0 ? '仍有状态超过在制品上限' : '所有状态都已回到在制品上限以内',
        };
      }
      if (target.kind !== 'capacity') {
        return unsupportedVerification('当前项目来源不支持该风险类型的确定性复验');
      }
      const facts = await this.gatherFacts(actor, target.projectId);
      const strictCapacityDemand = facts.issues.some(issue => (
        managedIssueStatuses[issue.status] === true
        && issue.status !== 'triage'
        && issue.workflow.preset === 'strict'
        && issue.assigneeId === null
        && issue.estimateHours !== null
      ));
      const riskPresent = strictCapacityDemand && facts.capacities.some(capacity => !capacity.known);
      return {
        supported: true,
        riskPresent,
        objectVersion: project.rowVersion,
        sourceRefs: [`work:project:${project.id}:version:${project.rowVersion}`],
        evidence: {
          coverage: ['project:current', 'issues:current', 'capacity:current-week'],
          known: [`project:${project.id}:version:${project.rowVersion}`],
          unavailable: riskPresent ? ['至少一名执行成员没有当前周容量记录。'] : [],
        },
        reason: riskPresent ? '严格流程待安排事项的容量仍然不完整' : '当前严格流程待安排事项不再依赖未知容量',
      };
    }
    const [issue] = await tx.select().from(issues).where(and(
      eq(issues.tenantId, actor.tenantId),
      eq(issues.id, target.objectId),
      eq(issues.projectId, target.projectId),
    )).for('update');
    if (!issue) throw new DomainError(409, 'DECISION_SOURCE_UNAVAILABLE', '任务当前不可用，不能将缺失视为已解决');
    let riskPresent: boolean;
    switch (target.kind) {
      case 'overdue':
        riskPresent = managedIssueStatuses[issue.status] === true
          && issue.workflow.preset === 'strict'
          && issue.committedDueAt !== null
          && Date.parse(issue.committedDueAt) < Date.now();
        break;
      case 'blocked':
        riskPresent = managedIssueStatuses[issue.status] === true && issue.blockedReason !== null;
        break;
      case 'unassigned':
        riskPresent = managedIssueStatuses[issue.status] === true
          && issue.assigneeId === null
          && (issue.status === 'planned' || issue.status === 'active' || (issue.workflow.preset === 'strict' && issue.status === 'review'));
        break;
      case 'review':
        riskPresent = issue.workflow.preset === 'strict' && issue.status === 'review';
        break;
      case 'dependency': {
        const dependencies = await tx.select().from(issueDependencies).where(and(
          eq(issueDependencies.tenantId, actor.tenantId),
          eq(issueDependencies.issueId, issue.id),
          eq(issueDependencies.kind, 'blocks'),
        )).for('update');
        const targetIds = dependencies.map(dependency => dependency.dependsOnIssueId);
        const dependencyTargets = targetIds.length === 0 ? [] : await tx.select().from(issues).where(and(
          eq(issues.tenantId, actor.tenantId),
          inArray(issues.id, targetIds),
        )).for('update');
        riskPresent = dependencyTargets.some(dependency => !closedIssueStatuses[dependency.status]);
        break;
      }
      case 'handoff': {
        const [entry] = await tx.select({ at: sql<string>`max(${issueStatusChanges.createdAt})` }).from(issueStatusChanges)
          .where(and(eq(issueStatusChanges.tenantId, actor.tenantId), eq(issueStatusChanges.issueId, issue.id)));
        riskPresent = handoffWaitingDays({
          status: issue.status, handlerRole: issue.handlerRole, enteredStatusAt: entry?.at ? new Date(entry.at).toISOString() : null,
        }, Date.now()) !== null;
        break;
      }
      default:
        return unsupportedVerification('当前任务来源不支持该风险类型的确定性复验');
    }
    const sourceRefs = [`work:issue:${issue.id}:version:${issue.rowVersion}`];
    if (!riskPresent && target.kind === 'blocked') {
      const [audit] = await tx.select({ id: auditEvents.id, createdAt: auditEvents.createdAt }).from(auditEvents).where(and(
        eq(auditEvents.tenantId, actor.tenantId),
        eq(auditEvents.entityId, issue.id),
        eq(auditEvents.action, 'issue.unblocked'),
      )).orderBy(desc(auditEvents.createdAt), desc(auditEvents.id)).limit(1);
      if (audit) sourceRefs.push(`audit:issue.unblocked:${audit.id}:${audit.createdAt}`);
    }
    if (!riskPresent && target.proposalId && target.proposalHash) {
      const [proposal] = await tx.select({ id: proposals.id, contentHash: proposals.contentHash, status: proposals.status }).from(proposals).where(and(
        eq(proposals.tenantId, actor.tenantId),
        eq(proposals.id, target.proposalId),
        eq(proposals.projectId, target.projectId),
      )).for('update');
      if (proposal?.status === 'applied' && proposal.contentHash === target.proposalHash) {
        sourceRefs.push(`work:proposal:${proposal.id}:hash:${proposal.contentHash}:applied`);
      }
    }
    return {
      supported: true,
      riskPresent,
      objectVersion: issue.rowVersion,
      sourceRefs,
      evidence: decisionIssueEvidence(issue.id, issue.rowVersion),
      reason: riskPresent ? '当前任务事实仍满足该风险条件' : '当前任务事实不再满足该风险条件',
    };
  }

  async gatherFacts(actor: Actor, projectId: string): Promise<ManagementProjectFacts> {
    const db = moduleReadDatabase(this.runtime);
    const weekStart = currentWeekStart();
    const authorization = await this.requireProject(actor, projectId, false);
    const [scenarioView, issueRows, intakeRows, candidates, visibleProjects] = await Promise.all([
      this.work.getScenario(actor, projectId),
      db.select().from(issues).where(and(
        eq(issues.tenantId, actor.tenantId),
        eq(issues.projectId, projectId),
      )).orderBy(asc(issues.id)),
      db.select().from(workIntakes).where(and(
        eq(workIntakes.tenantId, actor.tenantId),
        eq(workIntakes.projectId, projectId),
      )).orderBy(asc(workIntakes.id)),
      this.work.listProjectCandidates(actor, projectId, { duty: 'executor', weekStart }),
      this.work.listProjects(actor),
    ]);
    const scenario = {
      preset: scenarioView.preset,
      defaultView: scenarioView.defaultView,
      visibleFields: scenarioView.visibleFields,
      enabledChecks: scenarioView.enabledChecks,
      version: scenarioView.version,
    };
    const issueIds = issueRows.map(issue => issue.id);
    const dependencyRows = issueIds.length === 0
      ? []
      : await db.select().from(issueDependencies).where(and(
        eq(issueDependencies.tenantId, actor.tenantId),
        inArray(issueDependencies.issueId, issueIds),
      ));
    const dependencyTargetIds = [...new Set(dependencyRows.map(dependency => dependency.dependsOnIssueId))];
    const dependencyTargets = dependencyTargetIds.length === 0
      ? []
      : await db.select().from(issues).where(and(
        eq(issues.tenantId, actor.tenantId),
        inArray(issues.id, dependencyTargetIds),
      ));
    const visibleProjectIds = new Set(visibleProjects.map(project => project.id));
    const visibleTargets = new Map(
      dependencyTargets
        .filter(target => visibleProjectIds.has(target.projectId))
        .map(target => [target.id, target]),
    );
    const dependenciesByIssue = new Map<string, IssueView['dependencySummaries']>();
    for (const dependency of dependencyRows) {
      const target = visibleTargets.get(dependency.dependsOnIssueId);
      if (!target) continue;
      const existing = dependenciesByIssue.get(dependency.issueId) ?? [];
      existing.push({ id: target.id, title: target.title, status: target.status, kind: dependency.kind });
      dependenciesByIssue.set(dependency.issueId, existing);
    }
    const statusIds = [...new Set(issueRows.map(issue => issue.statusId))];
    const [entries, statusRows] = issueIds.length === 0 ? [[], []] : await Promise.all([
      db.select({ issueId: issueStatusChanges.issueId, at: sql<string>`max(${issueStatusChanges.createdAt})` }).from(issueStatusChanges)
        .where(and(eq(issueStatusChanges.tenantId, actor.tenantId), inArray(issueStatusChanges.issueId, issueIds)))
        .groupBy(issueStatusChanges.issueId),
      db.select({ id: projectStatuses.id, name: projectStatuses.name }).from(projectStatuses)
        .where(and(eq(projectStatuses.tenantId, actor.tenantId), inArray(projectStatuses.id, statusIds))),
    ]);
    const enteredAt = new Map(entries.map(entry => [entry.issueId, new Date(entry.at).toISOString()]));
    const statusLimits = await this.statusLimits(db, actor.tenantId, projectId);
    const statusNames = new Map(statusRows.map(status => [status.id, status.name]));
    const issuesWithFacts = issueRows.map(issue => ({
      id: issue.id,
      version: issue.rowVersion,
      title: issue.title,
      status: issue.status,
      priority: issue.priority,
      assigneeId: issue.assigneeId,
      number: issue.number,
      key: issue.key,
      reviewerId: issue.reviewerId,
      workflow: issue.workflow,
      acceptorId: issue.acceptorId,
      estimateHours: issue.estimateHours,
      plannedStart: issue.plannedStart,
      plannedEnd: issue.plannedEnd,
      committedDueAt: issue.committedDueAt,
      blockedReason: issue.blockedReason,
      dependencyIds: (dependenciesByIssue.get(issue.id) ?? []).map(dependency => dependency.id),
      dependencySummaries: dependenciesByIssue.get(issue.id) ?? [],
      statusId: issue.statusId,
      statusName: statusNames.get(issue.statusId) ?? issue.status,
      handlerRole: issue.handlerRole,
      handlerId: issue.handlerId,
      enteredStatusAt: enteredAt.get(issue.id) ?? null,
    }));
    const now = Date.now();
    const openIssues = issuesWithFacts.filter(issue => managedIssueStatuses[issue.status] === true);
    const reviewIssues = openIssues.filter(issue => issue.status === 'review' && issue.workflow.preset === 'strict');
    const capacities = candidates.map(candidate => ({
      personId: candidate.person.id,
      weekStart,
      known: candidate.capacity.known,
      remainingHours: candidate.capacity.remainingHours,
      updatedAt: candidate.capacity.updatedAt,
    }));
    const summary: ManagementFactsSummary = {
      asOf: new Date().toISOString(),
      coverage: {
        issues: { total: issueRows.length, loaded: issueRows.length, complete: true },
        intakes: { total: intakeRows.length, loaded: intakeRows.length, complete: true },
        reviews: { total: reviewIssues.length, loaded: reviewIssues.length, complete: true },
        reports: { status: 'unavailable', reason: '个人报告权限按报告受众单独判定；项目扫描不会推断或读取未获授权报告。' },
      },
      counts: {
        openIssues: openIssues.length,
        overdueIssues: openIssues.filter(issue => issue.workflow.preset === 'strict' && issue.committedDueAt !== null && Date.parse(issue.committedDueAt) < now).length,
        blockedIssues: openIssues.filter(issue => issue.blockedReason !== null).length,
        unassignedIssues: openIssues.filter(issue => issue.assigneeId === null && (issue.status === 'planned' || issue.status === 'active' || issue.status === 'review')).length,
        openIntakes: intakeRows.filter(intake => intake.status === 'open').length,
        reviewIssues: reviewIssues.length,
        unknownCapacity: capacities.filter(capacity => !capacity.known).length,
        dependencyBlockedIssues: openIssues.filter(issue => issue.dependencySummaries.some(dependency => dependency.kind === 'blocks' && dependency.status !== 'done')).length,
      },
      externalStatus: { reports: 'unavailable', discussionEvidence: 'unavailable' },
    };
    return {
      projectId,
      projectVersion: authorization.project.rowVersion,
      scenario,
      asOf: summary.asOf,
      coverage: summary.coverage,
      issues: issuesWithFacts,
      statusLimits,
      intakes: intakeRows.map(intake => ({
        id: intake.id,
        version: intake.rowVersion,
        title: intake.title,
        requestedDate: intake.requestedDate,
        status: intake.status,
      })),
      capacities,
      summary,
    };
  }


  async isFactsConfigurationCurrent(
    actor: Actor,
    facts: ManagementProjectFacts,
    tx: ManagementTransaction,
  ): Promise<boolean> {
    const authorization = await this.requireProject(actor, facts.projectId, true, tx);
    if (authorization.project.rowVersion !== facts.projectVersion) return false;
    const scenario = await this.work.getScenario(actor, facts.projectId, tx);
    return scenario.version === facts.scenario.version;
  }

  async currentEnabledChecks(actor: Actor, projectId: string, tx?: ManagementTransaction) {
    return (await this.work.getScenario(actor, projectId, tx)).enabledChecks;
  }
  /** Statuses of the project with a work-in-progress limit, with the open work each holds now. */
  private async statusLimits(db: Pick<Runtime['db'], 'select'>, tenantId: string, projectId: string): Promise<ManagementProjectFacts['statusLimits']> {
    const [rows, counts] = await Promise.all([
      db.select({ statusId: projectStatuses.id, name: projectStatuses.name, limit: projectStatuses.wipLimit }).from(projectStatuses).where(and(
        eq(projectStatuses.tenantId, tenantId), eq(projectStatuses.projectId, projectId), eq(projectStatuses.archived, false), sql`${projectStatuses.wipLimit} is not null`,
      )).orderBy(asc(projectStatuses.position)),
      db.select({ statusId: issues.statusId, open: sql<number>`count(*)::int` }).from(issues).where(and(
        eq(issues.tenantId, tenantId), eq(issues.projectId, projectId), sql`${issues.status} not in ('done', 'cancelled')`,
      )).groupBy(issues.statusId),
    ]);
    const open = new Map(counts.map(row => [row.statusId, Number(row.open)]));
    return rows.map(row => ({ statusId: row.statusId, name: row.name, limit: row.limit!, open: open.get(row.statusId) ?? 0 }));
  }

  ruleCandidates(actor: Actor, facts: ManagementProjectFacts): ManagementActionCandidate[] {
    const candidates: ManagementActionCandidate[] = [];
    const enabledChecks = new Set(facts.scenario.enabledChecks);
    const now = Date.now();
    const tomorrow = new Date(now + 24 * 60 * 60_000).toISOString();
    for (const issue of facts.issues) {
      if (!managedIssueStatuses[issue.status]) continue;
      const actionUrls = issueActionUrls(
        facts.projectId,
        issue.id,
        issue.workflow.preset === 'strict',
        issue.workflow.preset === 'strict' && issue.status === 'review',
      );
      const evidence = issueEvidence(facts, issue.id, issue.version);
      if (enabledChecks.has('overdue') && issue.workflow.preset === 'strict' && issue.committedDueAt && Date.parse(issue.committedDueAt) < now) {
        const overdueDays = Math.floor((now - Date.parse(issue.committedDueAt)) / 86_400_000);
        candidates.push({
          dedupeKey: `rule:overdue:${issue.id}`,
          conditionKey: `overdue:${issue.id}:due:${issue.committedDueAt}`,
          source: 'rule', kind: 'overdue', severity: overdueDays >= 7 ? 'critical' : 'high',
          title: `任务已逾期：${issue.title}`,
          explanation: `承诺完成时间为 ${issue.committedDueAt}，当前任务仍处于 ${issue.status} 状态。`,
          objectType: 'issue', objectId: issue.id, objectVersion: issue.version, ownerId: issue.assigneeId,
          nextCheckAt: tomorrow, actionUrls, evidence,
        });
      }
      if (enabledChecks.has('blocked') && issue.blockedReason) {
        candidates.push({
          dedupeKey: `rule:blocked:${issue.id}`,
          conditionKey: `blocked:${issue.id}:reason:${conditionHash(issue.blockedReason)}`,
          source: 'rule', kind: 'blocked', severity: 'high',
          title: `任务受阻：${issue.title}`,
          explanation: `当前阻塞原因：${issue.blockedReason}`,
          objectType: 'issue', objectId: issue.id, objectVersion: issue.version, ownerId: issue.assigneeId,
          nextCheckAt: tomorrow, actionUrls, evidence,
        });
      }
      const unassigned = issue.assigneeId === null
        && (issue.status === 'planned' || issue.status === 'active' || (issue.workflow.preset === 'strict' && issue.status === 'review'));
      if (enabledChecks.has('unassigned') && unassigned) {
        candidates.push({
          dedupeKey: `rule:unassigned:${issue.id}`,
          conditionKey: `unassigned:${issue.id}:workflow:${issue.workflow.preset}:status:${issue.status}`,
          source: 'rule', kind: 'unassigned', severity: 'high',
          title: `计划任务没有负责人：${issue.title}`,
          explanation: issue.workflow.preset === 'strict'
            ? '请先比较真实容量和依赖，再创建待审批安排提案。'
            : '请由项目管理员使用明确分派命令选择负责人，再由实际负责人确认。',
          objectType: 'issue', objectId: issue.id, objectVersion: issue.version, ownerId: null,
          nextCheckAt: tomorrow, actionUrls, evidence,
        });
      }
      if (enabledChecks.has('review') && issue.workflow.preset === 'strict' && issue.status === 'review') {
        candidates.push({
          dedupeKey: `rule:review:${issue.id}`,
          conditionKey: `review:${issue.id}:strict:review`,
          source: 'rule', kind: 'review', severity: 'medium',
          title: `等待审核：${issue.title}`,
          explanation: '任务已进入审核状态。请依据当前验收标准、允许读取的讨论和已验证证据作出审核结论。',
          objectType: 'issue', objectId: issue.id, objectVersion: issue.version, ownerId: issue.reviewerId ?? issue.acceptorId,
          nextCheckAt: tomorrow, actionUrls, evidence,
        });
      }
      const waiting = handoffWaitingDays(issue, now);
      if (enabledChecks.has('handoff') && waiting !== null) {
        const role = issueRoleLabels[issue.handlerRole!];
        candidates.push({
          dedupeKey: `rule:handoff:${issue.id}`,
          conditionKey: `handoff:${issue.id}:status:${issue.statusId}:handler:${issue.handlerId ?? 'claim'}:since:${issue.enteredStatusAt}`,
          source: 'rule', kind: 'handoff', severity: issue.handlerId ? 'medium' : 'high',
          title: issue.handlerId ? `移交后长时间未处理：${issue.title}` : `长时间无人认领：${issue.title}`,
          explanation: issue.handlerId
            ? `已在「${issue.statusName}」等待${role}处理 ${waiting} 个工作日。请确认对方是否已收到，或改派处理人。`
            : `已在「${issue.statusName}」等待${role}认领 ${waiting} 个工作日。请指定处理人，或提醒可担任该角色的成员认领。`,
          objectType: 'issue', objectId: issue.id, objectVersion: issue.version, ownerId: issue.handlerId,
          nextCheckAt: tomorrow, actionUrls, evidence,
        });
      }
      const incompleteDependencies = issue.dependencySummaries.filter(dependency => dependency.kind === 'blocks' && !closedIssueStatuses[dependency.status]);
      if (enabledChecks.has('dependency') && incompleteDependencies.length > 0) {
        candidates.push({
          dedupeKey: `rule:dependency:${issue.id}`,
          conditionKey: `dependency:${issue.id}:blockers:${incompleteDependencies.map(dependency => `${dependency.id}:${dependency.status}`).sort().join(',')}`,
          source: 'rule', kind: 'dependency', severity: 'high',
          title: `任务依赖尚未完成：${issue.title}`,
          explanation: `阻塞依赖：${incompleteDependencies.map(dependency => `${dependency.title}（${dependency.status}）`).join('、')}`,
          objectType: 'issue', objectId: issue.id, objectVersion: issue.version, ownerId: issue.assigneeId,
          nextCheckAt: tomorrow, actionUrls, evidence,
        });
      }
    }
    if (enabledChecks.has('intake')) {
      for (const intake of facts.intakes) {
        if (intake.status !== 'open') continue;
        const pastDue = intake.requestedDate !== null && intake.requestedDate < new Date(now).toISOString().slice(0, 10);
        candidates.push({
          dedupeKey: `rule:intake:${intake.id}`,
          conditionKey: `intake:${intake.id}:requested:${intake.requestedDate ?? 'none'}`,
          source: 'rule', kind: 'intake', severity: pastDue ? 'high' : 'medium',
          title: `待分诊输入：${intake.title}`,
          explanation: intake.requestedDate ? `请求日期为 ${intake.requestedDate}；请准备草稿并由负责人决定是否接受。` : '请准备任务草稿并由负责人决定是否接受。',
          objectType: 'intake', objectId: intake.id, objectVersion: intake.version, ownerId: null,
          nextCheckAt: tomorrow,
          actionUrls: intakeActionUrls(facts.projectId, intake.id),
          evidence: { coverage: ['intakes:complete'], known: [`intake:${intake.id}:version:${intake.version}`], unavailable: [] },
        });
      }
    }
    const strictCapacityIssueIds = facts.issues.filter(issue => (
      managedIssueStatuses[issue.status] === true
      && issue.status !== 'triage'
      && issue.workflow.preset === 'strict'
      && issue.assigneeId === null
      && issue.estimateHours !== null
    )).map(issue => issue.id).sort();
    const unknownCapacity = facts.capacities.filter(capacity => !capacity.known)
      .map(capacity => `${capacity.personId}:${capacity.weekStart}`).sort();
    const overLimit = facts.statusLimits.filter(status => status.open > status.limit);
    if (enabledChecks.has('wip') && overLimit.length > 0) {
      candidates.push({
        dedupeKey: `rule:wip:${facts.projectId}`,
        conditionKey: `wip:${facts.projectId}:${overLimit.map(status => `${status.statusId}:${status.open}/${status.limit}`).join(',')}`,
        source: 'rule', kind: 'wip', severity: 'medium',
        title: `在制品超限：${overLimit.map(status => `${status.name} ${status.open}/${status.limit}`).join('、')}`,
        explanation: '这些状态中未结束的工作超过了设定的上限，后续工作会在这里排队。请先推进或打回已有工作，再移入新的工作。',
        objectType: 'project', objectId: facts.projectId, objectVersion: facts.projectVersion, ownerId: actor.personId,
        nextCheckAt: tomorrow,
        actionUrls: projectActionUrls(facts.projectId),
        evidence: { coverage: ['issues:complete', 'statuses:current'], known: overLimit.map(status => `status:${status.statusId}:open:${status.open}`), unavailable: [] },
      });
    }
    if (enabledChecks.has('capacity') && strictCapacityIssueIds.length > 0 && unknownCapacity.length > 0) {
      candidates.push({
        dedupeKey: `rule:capacity:${facts.projectId}`,
        conditionKey: `capacity:${facts.projectId}:demand:${strictCapacityIssueIds.join(',')}:unknown:${unknownCapacity.join(',')}`,
        source: 'rule', kind: 'capacity', severity: 'medium', title: '可安排容量不完整',
        explanation: '存在具备工时估算的待安排严格事项，但至少一名执行成员当前周的容量未知。请先更新容量，再比较候选安排。',
        objectType: 'project', objectId: facts.projectId, objectVersion: facts.projectVersion, ownerId: actor.personId,
        nextCheckAt: tomorrow,
        actionUrls: projectActionUrls(facts.projectId),
        evidence: { coverage: ['issues:complete', 'capacity:current-week'], known: [], unavailable: ['部分执行成员没有当前周容量记录。'] },
      });
    }
    return candidates;
  }

  async modelActionCandidate(
    actor: Actor,
    projectId: string,
    finding: ManagementModelFinding,
    tx: ManagementTransaction,
  ): Promise<ManagementActionCandidate | null> {
    const parsed = managementModelFindingSchema.safeParse(finding);
    if (!parsed.success) return null;
    finding = parsed.data;
    const objectVersion = finding.objectVersion;
    if (objectVersion === null) return null;
    const scenario = await this.work.getScenario(actor, projectId, tx);
    if (!scenario.enabledChecks.includes(finding.kind)) return null;
    if (finding.kind === 'intake' && finding.objectType !== 'intake') return null;
    if (finding.kind === 'capacity' && finding.objectType !== 'project') return null;
    const issueFinding = finding.kind === 'overdue' || finding.kind === 'blocked' || finding.kind === 'unassigned'
      || finding.kind === 'review' || finding.kind === 'dependency';
    if (issueFinding && finding.objectType !== 'issue') return null;
    if (finding.kind === 'report') return null;
    if (finding.kind === 'capacity' && !await this.hasStrictEstimatedCapacityDemand(actor, projectId, tx)) return null;
    let strictIssue = false;
    if (finding.objectType === 'project') {
      const [project] = await tx.select({ id: projects.id, version: projects.rowVersion }).from(projects).where(and(
        eq(projects.tenantId, actor.tenantId),
        eq(projects.id, projectId),
      )).for('update');
      if (!project || finding.objectId !== project.id || objectVersion !== project.version) return null;
    } else if (finding.objectType === 'issue') {
      const [issue] = await tx.select({
        id: issues.id,
        version: issues.rowVersion,
        status: issues.status,
        workflow: issues.workflow,
      }).from(issues).where(and(
        eq(issues.tenantId, actor.tenantId),
        eq(issues.id, finding.objectId),
        eq(issues.projectId, projectId),
      )).for('update');
      if (!issue || objectVersion !== issue.version) return null;
      if (finding.kind === 'review' && (issue.workflow.preset !== 'strict' || issue.status !== 'review')) return null;
      if (finding.kind === 'overdue' && issue.workflow.preset !== 'strict') return null;
      strictIssue = issue.workflow.preset === 'strict';
    } else if (finding.objectType === 'intake') {
      const [intake] = await tx.select({ id: workIntakes.id, version: workIntakes.rowVersion }).from(workIntakes).where(and(
        eq(workIntakes.tenantId, actor.tenantId),
        eq(workIntakes.id, finding.objectId),
        eq(workIntakes.projectId, projectId),
      )).for('update');
      if (!intake || objectVersion !== intake.version) return null;
    } else {
      return null;
    }
    let ownerId = finding.ownerId;
    if (ownerId && !await this.validateActionOwner(actor, projectId, ownerId, tx)) ownerId = null;
    const digest = createHash('sha256').update(finding.dedupeKey).digest('hex').slice(0, 16);
    return {
      dedupeKey: `model:${finding.kind}:${finding.objectType}:${finding.objectId}:${digest}`,
      conditionKey: `model:${finding.kind}:${finding.objectType}:${finding.objectId}:${digest}`,
      source: 'model',
      kind: finding.kind,
      severity: finding.severity,
      title: finding.title.trim(),
      explanation: finding.explanation.trim(),
      objectType: finding.objectType,
      objectId: finding.objectId,
      objectVersion,
      ownerId,
      nextCheckAt: null,
      actionUrls: finding.objectType === 'issue'
        ? issueActionUrls(projectId, finding.objectId, strictIssue, strictIssue && finding.kind === 'review')
        : finding.objectType === 'intake'
          ? intakeActionUrls(projectId, finding.objectId)
          : projectActionUrls(projectId),
      evidence: modelDecisionEvidence(finding.objectType, finding.objectId, objectVersion),
    };
  }

  private async hasStrictEstimatedCapacityDemand(
    actor: Actor,
    projectId: string,
    tx: ManagementTransaction,
  ): Promise<boolean> {
    const candidates = await tx.select({
      workflow: issues.workflow,
      assigneeId: issues.assigneeId,
      estimateHours: issues.estimateHours,
    }).from(issues).where(and(
      eq(issues.tenantId, actor.tenantId),
      eq(issues.projectId, projectId),
      inArray(issues.status, ['backlog', 'planned', 'active', 'review']),
    ));
    return candidates.some(issue => (
      issue.workflow.preset === 'strict'
      && issue.assigneeId === null
      && issue.estimateHours !== null
    ));
  }

  async prepareIntake(actor: Actor, projectId: string, intakeId: string): Promise<IntakePreparationView> {
    await this.requireProject(actor, projectId, false);
    const scenario = await this.work.getScenario(actor, projectId);
    const intake = (await this.work.listIntakes(actor, projectId)).find(candidate => candidate.id === intakeId);
    if (!intake) throw new DomainError(404, 'INTAKE_NOT_FOUND', '分诊输入不存在或不属于当前项目');
    return {
      intake,
      draft: {
        title: intake.title,
        body: intake.body,
        acceptance: '',
        priority: 'medium',
        kind: 'feature',
        estimateHours: null,
        targetDate: intake.requestedDate,
        reviewerId: null,
        acceptorId: null,
      },
      missing: scenario.preset === 'strict' ? ['acceptance', 'estimateHours', 'reviewer', 'acceptor'] : [],
      warning: scenario.preset === 'strict'
        ? '这是待确认的分诊草稿，不会创建任务；验收标准必须由负责人明确补全后，才能走现有接受流程。'
        : '这是待确认的分诊草稿，不会创建任务；简洁协作由负责人明确分派并由实际负责人确认。',
    };
  }

  async compareArrangements(actor: Actor, projectId: string, input: { issueId: string; weekStart: string; hours?: number }): Promise<ArrangementComparisonView> {
    await this.requireProject(actor, projectId, false);
    const issue = await this.work.getIssue(actor, input.issueId);
    if (issue.projectId !== projectId) throw new DomainError(404, 'ISSUE_NOT_FOUND', '任务不存在或不属于当前项目');
    if (issue.workflow.preset !== 'strict') {
      throw new DomainError(409, 'SIMPLE_ARRANGEMENT_NOT_SUPPORTED', '简洁协作不比较容量或创建工时安排提案；请由项目管理员明确分派。');
    }
    const requestedHours = input.hours ?? issue.estimateHours;
    const dependencies = await this.work.listDependencies(actor, issue.id);
    const blockingDependencies = dependencies.filter(dependency => dependency.kind === 'blocks' && dependency.status !== 'done');
    const candidates = await this.work.listProjectCandidates(actor, projectId, { duty: 'executor', weekStart: input.weekStart });
    const issueIncomplete = issue.body.length === 0 || issue.acceptance.length === 0 || requestedHours === null;
    const issueNotAssignable = issue.status === 'done' || issue.status === 'cancelled' || issue.status === 'triage';
    return {
      issue,
      weekStart: input.weekStart,
      requestedHours,
      blockingDependencies: blockingDependencies.map(dependency => ({ id: dependency.id, title: dependency.title, status: dependency.status })),
      candidates: candidates.map(candidate => {
        const reasons: string[] = [...candidate.reasons];
        if (issueIncomplete) reasons.push('issue_incomplete');
        if (issueNotAssignable) reasons.push('issue_not_assignable');
        if (blockingDependencies.length > 0) reasons.push('blocking_dependency');
        if (!candidate.capacity.known) reasons.push('capacity_unknown');
        if (requestedHours !== null && candidate.capacity.remainingHours !== null && candidate.capacity.remainingHours < requestedHours) {
          reasons.push('capacity_insufficient');
        }
        return {
          person: candidate.person,
          eligible: candidate.eligible,
          available: candidate.eligible && candidate.capacity.known && requestedHours !== null
            && candidate.capacity.remainingHours !== null && candidate.capacity.remainingHours >= requestedHours
            && blockingDependencies.length === 0 && !issueIncomplete && !issueNotAssignable,
          remainingHours: candidate.capacity.remainingHours,
          reasons,
        };
      }),
      proposalPath: issueIncomplete || issueNotAssignable || blockingDependencies.length > 0
        ? null
        : `/proposals?project=${encodeURIComponent(projectId)}&issue=${encodeURIComponent(issue.id)}`,
    };
  }

  async reviewAssistance(actor: Actor, projectId: string, issueId: string): Promise<ReviewAssistanceView> {
    await this.requireProject(actor, projectId, false);
    const issue = await this.work.getIssue(actor, issueId);
    if (issue.projectId !== projectId) throw new DomainError(404, 'ISSUE_NOT_FOUND', '任务不存在或不属于当前项目');
    if (issue.workflow.preset !== 'strict') {
      throw new DomainError(409, 'WORKFLOW_REVIEW_NOT_SUPPORTED', '简洁协作事项不进入审核流程。');
    }
    const collaboration = this.collaboration;
    if (!collaboration) return unavailableReview(issue);
    try {
      const resource = workIssueResource(issue.id);
      const roots = await allThreadRoots(collaboration, actor, resource);
      const replies = await Promise.all(roots.comments.map(root => allThreadReplies(collaboration, actor, resource, root.id)));
      const pages = [roots, ...replies];
      const discussion = pages.flatMap(page => page.comments)
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
        .flatMap(comment => comment.content === null ? [] : [{
          id: comment.id,
          authorId: comment.author.id,
          content: comment.content,
          rowVersion: comment.revision,
          createdAt: comment.createdAt,
        }]);
      const attachmentById = new Map<string, { id: string; name: string; state: 'ready'; failureReason: string | null }>();
      const documentIds = new Set<string>();
      for (const page of pages) {
        for (const resources of page.resources) {
          for (const attachment of resources.attachments) {
            if (attachment.state === 'ready') attachmentById.set(attachment.id, {
              id: attachment.id,
              name: attachment.name,
              state: attachment.state,
              failureReason: attachment.failureReason,
            });
          }
          for (const document of resources.documents) documentIds.add(document.id);
        }
      }
      const attachments = [...attachmentById.values()];
      const documents = [...documentIds].map(id => ({ id, title: null, status: 'unavailable' as const, sourceAuthorized: false }));
      const unavailableEvidence = [
        ...attachments.map(attachment => `附件“${attachment.name}”已就绪，但审核辅助未解析文件正文；请在受权讨论中人工核验。`),
        ...documents.map(() => '外部文档仅在原讨论可见；审核辅助未重新验证当前操作者的外部访问权限，也未读取正文。'),
      ];
      if (discussion.length === 0 && unavailableEvidence.length === 0) {
        unavailableEvidence.push('尚无讨论串或可核验的协作证据。');
      }
      return { issue, acceptance: issue.acceptance, discussion, attachments, documents, unavailableEvidence };
    } catch (error) {
      if (error instanceof DomainError) return unavailableReview(issue);
      throw error;
    }
  }

  async reportToActions(actor: Actor, projectId: string, reportId: string): Promise<ReportToActionView> {
    await this.requireProject(actor, projectId, false);
    if (!this.reports) {
      return { reportId, available: false, reason: '工作报告模块不可用；未从报告内容生成行动。', actions: [] };
    }
    try {
      const report = await this.reports.getReport(actor, reportId);
      if (report.status !== 'submitted' || report.currentRevision === 0) {
        return { reportId, available: false, reason: '只有当前已提交修订可用于生成项目行动链接；草稿和已撤回报告不会被读取。', actions: [] };
      }
      const revision = report.revisions.find(candidate => candidate.revision === report.currentRevision);
      if (!revision) {
        return { reportId, available: false, reason: '当前已提交修订不可用；未从报告内容生成行动。', actions: [] };
      }
      return {
        reportId,
        available: true,
        reason: null,
        actions: revision.references
          .filter(reference => reference.kind === 'task' && reference.projectId === projectId && reference.issueId !== null && reference.available)
          .map(reference => ({
            issueId: reference.issueId!,
            title: reference.title,
            sourceVersion: reference.sourceVersion,
            path: `/tasks/${encodeURIComponent(reference.issueId!)}`,
          })),
      };
    } catch (error) {
      if (error instanceof DomainError && error.code.startsWith('JOB_')) throw error;
      if (error instanceof DomainError) {
        return { reportId, available: false, reason: '当前操作者无权读取此报告，或报告已不可用；未从其内容生成行动。', actions: [] };
      }
      throw error;
    }
  }

  private async requireReportSource(actor: Actor, projectId: string, reportId: string): Promise<ReportDetailView> {
    if (!this.reports) {
      throw new DomainError(503, 'MANAGEMENT_REPORTS_UNAVAILABLE', '项目管理未连接报告服务；无法验证报告来源。');
    }
    const report = await this.reports.getReport(actor, reportId);
    if (!report.projects.some(project => project.id === projectId)) {
      throw new DomainError(404, 'DECISION_SOURCE_NOT_FOUND', '报告不属于当前项目或当前操作者无权读取。');
    }
    return report;
  }

  async getReport(actor: Actor, reportId: string): Promise<ReportDetailView> {
    if (!this.reports) throw new DomainError(503, 'MANAGEMENT_REPORTS_UNAVAILABLE', '项目管理未连接报告服务；无法读取报告来源。');
    return this.reports.getReport(actor, reportId);
  }
}

type ThreadResources = {
  attachments: ThreadAttachmentView[];
  documents: DocumentReferenceView[];
};
type ThreadPages = {
  comments: ThreadCommentView[];
  resources: ThreadResources[];
};

async function allThreadRoots(collaboration: CollaborationService, actor: Actor, resource: ResourceRef): Promise<ThreadPages> {
  const comments: ThreadCommentView[] = [];
  const resources: ThreadResources[] = [];
  let cursor: string | undefined;
  do {
    const page = await collaboration.getThread(actor, resource, { limit: 50, ...(cursor ? { cursor } : {}) });
    comments.push(...page.comments);
    resources.push({ attachments: page.attachments, documents: page.documentReferences });
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return { comments, resources };
}

async function allThreadReplies(
  collaboration: CollaborationService,
  actor: Actor,
  resource: ResourceRef,
  rootId: string,
): Promise<ThreadPages> {
  const comments: ThreadCommentView[] = [];
  const resources: ThreadResources[] = [];
  let cursor: string | undefined;
  do {
    const page = await collaboration.getThreadReplies(actor, resource, rootId, { limit: 50, ...(cursor ? { cursor } : {}) });
    comments.push(...page.replies);
    resources.push({ attachments: page.attachments, documents: page.documentReferences });
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return { comments, resources };
}

function unavailableReview(issue: IssueView): ReviewAssistanceView {
  return {
    issue,
    acceptance: issue.acceptance,
    discussion: [],
    attachments: [],
    documents: [],
    unavailableEvidence: ['讨论或协作证据当前不可用；请在获权讨论中人工核验。'],
  };
}

function issueActionUrls(projectId: string, issueId: string, strict: boolean, review: boolean): ManagementActionUrls {
  return {
    arrangement: strict ? `/proposals?project=${encodeURIComponent(projectId)}&issue=${encodeURIComponent(issueId)}` : null,
    intake: null,
    issue: `/tasks/${encodeURIComponent(issueId)}`,
    notification: `/projects/${encodeURIComponent(projectId)}/manage?tab=integrations`,
    report: null,
    review: review ? `/review?project=${encodeURIComponent(projectId)}&issue=${encodeURIComponent(issueId)}` : null,
  };
}

function intakeActionUrls(projectId: string, intakeId: string): ManagementActionUrls {
  return {
    arrangement: null,
    intake: `/tasks?project=${encodeURIComponent(projectId)}&intake=${encodeURIComponent(intakeId)}`,
    issue: null,
    notification: `/projects/${encodeURIComponent(projectId)}/manage?tab=integrations`,
    report: null,
    review: null,
  };
}

function projectActionUrls(projectId: string): ManagementActionUrls {
  return {
    arrangement: `/proposals?project=${encodeURIComponent(projectId)}`,
    intake: null,
    issue: null,
    notification: `/projects/${encodeURIComponent(projectId)}/manage?tab=integrations`,
    report: null,
    review: null,
  };
}

function decisionIssueEvidence(issueId: string, version: number): ManagementActionEvidence {
  return {
    coverage: ['issues:current'],
    known: [`issue:${issueId}:version:${version}`],
    unavailable: ['报告、通知与讨论本身不构成关闭证明。'],
  };
}

function modelDecisionEvidence(
  objectType: DecisionCreateInput['objectType'],
  objectId: string,
  version: number,
): ManagementActionEvidence {
  if (objectType === 'issue') return decisionIssueEvidence(objectId, version);
  if (objectType === 'intake') {
    return {
      coverage: ['intakes:current'],
      known: [`intake:${objectId}:version:${version}`],
      unavailable: ['模型结论本身不构成关闭证明。'],
    };
  }
  return {
    coverage: ['project:current'],
    known: [`project:${objectId}:version:${version}`],
    unavailable: ['模型结论本身不构成关闭证明。'],
  };
}

function decisionSourceSupportsKind(
  objectType: DecisionCreateInput['objectType'],
  kind: DecisionCreateInput['kind'],
): boolean {
  if (objectType === 'issue') {
    return kind === 'overdue' || kind === 'blocked' || kind === 'unassigned' || kind === 'review' || kind === 'dependency' || kind === 'handoff';
  }
  if (objectType === 'intake') return kind === 'intake';
  if (objectType === 'project') return kind === 'capacity' || kind === 'wip';
  return kind === 'report';
}

function manualConditionKey(input: DecisionCreateInput): string {
  return `manual:${input.kind}:${input.objectType}:${input.objectId}:${conditionHash(`${input.title}\n${input.explanation}`)}`;
}

function conditionHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24);
}

function unsupportedVerification(reason: string): ManagementDecisionVerification {
  return {
    supported: false,
    riskPresent: false,
    objectVersion: null,
    sourceRefs: [],
    evidence: { coverage: [], known: [], unavailable: [reason] },
    reason,
  };
}

function issueEvidence(facts: ManagementProjectFacts, issueId: string, version: number) {
  return {
    coverage: ['issues:complete', 'intakes:complete'],
    known: [`issue:${issueId}:version:${version}`],
    unavailable: [
      ...(facts.summary.coverage.reports.reason ? [facts.summary.coverage.reports.reason] : []),
      '讨论与外部文档证据不会进入项目级自动扫描；请在审核辅助中按当前授权范围核验。',
    ],
  };
}

function currentWeekStart(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const today = `${values.year}-${values.month}-${values.day}`;
  const monday = new Date(`${today}T00:00:00.000Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}

/** Weekdays (Monday to Friday, UTC) that have fully passed since `since`. */
function workingDaysSince(since: string, now: number): number {
  let days = 0;
  for (let day = Date.parse(since) + 86_400_000; day <= now; day += 86_400_000) {
    const weekday = new Date(day).getUTCDay();
    if (weekday !== 0 && weekday !== 6) days += 1;
  }
  return days;
}

const HANDOFF_WAIT_DAYS = 3;

/**
 * Working days open work has waited in a status handled by a reviewer, tester, acceptor or releaser, once that reaches
 * three; null otherwise. Review has its own check, so it is left out.
 */
function handoffWaitingDays(
  issue: { status: IssueView['status']; handlerRole: IssueRole | null; enteredStatusAt: string | null }, now: number,
): number | null {
  if (!managedIssueStatuses[issue.status] || issue.status === 'review' || !issue.enteredStatusAt) return null;
  if (!issue.handlerRole || !(appointedIssueRoles as readonly IssueRole[]).includes(issue.handlerRole)) return null;
  const days = workingDaysSince(issue.enteredStatusAt, now);
  return days >= HANDOFF_WAIT_DAYS ? days : null;
}
