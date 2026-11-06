import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import {
  codeVersionSchema,
  createCodeConnectionSchema,
  decideCodeReviewSchema,
  linkCodePullSchema,
  stableJson,
  unlinkCodePullSchema,
  updateCodeConnectionSchema,
  type Actor,
  type CodeConnectionList,
  type CodeConnectionView,
  type CodeEvidenceSnapshot,
  type CodeObservationView,
  type CodePullLinkView,
  type CodeDecisionEvidenceView,
  type CodeRequiredCheck,
  type CodeReviewDecisionView,
  type CreateCodeConnectionInput,
  type DecideCodeReviewInput,
  type IssueCodeReviewView,
  type LinkCodePullInput,
  type UnlinkCodePullInput,
  type UpdateCodeConnectionInput,
} from '@yfp/contracts';
import {
  auditEvents,
  codeConnections,
  codeObservations,
  codePlatformEncryptionAvailable,
  codePullLinks,
  codeReviewDecisions,
  decryptCodePlatformCredential,
  encryptCodePlatformCredential,
  issues,
  memberships,
  people,
  roleGrants,
  type CodeDecisionEvidenceReference,
  type Runtime,
} from '@yfp/database';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { moduleReadDatabase, moduleTransaction, withModuleInvocation, type ModuleTransaction } from './module-admission.js';
import { requireRetainedHistory } from './module-retention.js';
import { recordPlanChange } from './plan-baseline.js';
import { getCodePlatform, listCodePlatforms } from './code-platform.js';
import { normalizeCodeInstanceUrl } from './code-platform-http.js';
import type { WorkService } from './work.js';
import { workProjectGrantPredicate } from './work-memberships.js';

type Database = Runtime['db'] | ModuleTransaction;
type Connection = typeof codeConnections.$inferSelect;
type Link = typeof codePullLinks.$inferSelect;
type Observation = typeof codeObservations.$inferSelect;
type Decision = typeof codeReviewDecisions.$inferSelect;
type Issue = typeof issues.$inferSelect;
type ReviewState = { links: Array<{ link: Link; connection: Connection; observation: Observation | null }>; decisions: Decision[] };
type PreparedRefresh = {
  linkId: string;
  generation: number;
  connectionId: string;
  connectionVersion: number;
  provider: Connection['provider'];
  number: number;
  access: { instanceUrl: string; repository: string; token: string };
};

const now = () => new Date().toISOString();
const maxLinks = 100;
const maxDecisions = 500;
const maxRefreshSnapshotBytes = 32 * 1024 * 1024;

const maxConcurrentProviderReads = 4;

function technicalEvidenceBasis(snapshot: CodeEvidenceSnapshot) {
  return {
    repository: snapshot.repository,
    number: snapshot.number,
    url: snapshot.url,
    headSha: snapshot.headSha,
    baseSha: snapshot.baseSha,
    headBranch: snapshot.headBranch,
    targetBranch: snapshot.targetBranch,
    files: [...snapshot.files].map(file => ({
      path: file.path,
      previousPath: file.previousPath,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      patch: file.patch,
      complete: file.complete,
    })).sort((left, right) => stableJson(left).localeCompare(stableJson(right))),
    filesComplete: snapshot.filesComplete,
    rawDiff: snapshot.rawDiff ?? null,
    checks: [...snapshot.checks].map(check => ({
      id: check.id,
      name: check.name,
      publisher: check.publisher,
      sha: check.sha,
      state: check.state,
    })).sort((left, right) => stableJson(left).localeCompare(stableJson(right))),
    checksComplete: snapshot.checksComplete,
  };
}

function currentAcceptance(issue: Issue, decisions: readonly Decision[], contentHash: string | null): Decision | null {
  if (issue.status !== 'done' || !contentHash) return null;
  return decisions.find(decision => decision.kind === 'accepted'
    && decision.issueVersion === issue.rowVersion - 1
    && decision.contentHash === contentHash) ?? null;
}

function digest(value: unknown): string {
  return createHash('sha256').update(stableJson(value)).digest('hex');
}

function sortedChecks(checks: readonly CodeRequiredCheck[]): CodeRequiredCheck[] {
  return [...checks].sort((left, right) => left.name.localeCompare(right.name) || left.publisher.localeCompare(right.publisher));
}

function assertCheckPolicy(requiredChecks: readonly CodeRequiredCheck[], checksExemptionReason: string): void {
  const duplicates = new Set<string>();
  for (const check of requiredChecks) {
    const key = `${check.name}\u0000${check.publisher}`;
    if (duplicates.has(key)) throw new DomainError(400, 'CODE_CHECK_POLICY_DUPLICATE', '必需检查不能重复');
    duplicates.add(key);
  }
  if (requiredChecks.length === 0 && checksExemptionReason.length === 0) {
    throw new DomainError(400, 'CODE_CHECK_EXEMPTION_REQUIRED', '未配置必需检查时必须说明豁免原因');
  }
  if (requiredChecks.length > 0 && checksExemptionReason.length > 0) {
    throw new DomainError(400, 'CODE_CHECK_EXEMPTION_CONFLICT', '配置必需检查时不能同时声明检查豁免');
  }
}

function credentialFor(connection: Connection): string {
  try {
    return decryptCodePlatformCredential(connection.credentialEncrypted);
  } catch {
    throw new DomainError(503, 'CODE_PLATFORM_CREDENTIALS_UNAVAILABLE', '代码平台凭据当前不可用，请由项目负责人重新配置');
  }
}

function externalFailure(): DomainError {
  return new DomainError(502, 'CODE_PLATFORM_REQUEST_FAILED', '代码平台请求失败，请检查凭据、权限、实例地址和仓库配置');
}

function connectionView(connection: Connection, canManage: boolean): CodeConnectionView {
  return {
    id: connection.id,
    projectId: connection.projectId,
    provider: connection.provider,
    name: connection.name,
    instanceUrl: connection.instanceUrl,
    repository: connection.repository,
    repositoryInfo: connection.repositoryInfo,
    version: connection.rowVersion,
    enabled: connection.enabled,
    readerIds: [...connection.readerIds],
    targetBranch: connection.targetBranch,
    requiredChecks: sortedChecks(connection.requiredChecks),
    checksExemptionReason: connection.checksExemptionReason,
    credentialConfigured: connection.credentialEncrypted.length > 0,
    checkedAt: connection.checkedAt,
    checkError: connection.checkError,
    canManage,
  };
}

async function currentProjectMember(db: Database, actor: Actor, projectId: string): Promise<boolean> {
  const [member] = await db.select({ id: people.id }).from(people)
    .innerJoin(memberships, and(eq(memberships.tenantId, people.tenantId), eq(memberships.personId, people.id)))
    .innerJoin(roleGrants, workProjectGrantPredicate(actor.tenantId, memberships.projectId, memberships.personId, true))
    .where(and(
      eq(people.tenantId, actor.tenantId),
      eq(people.id, actor.personId),
      eq(people.active, true),
      eq(memberships.projectId, projectId),
    ));
  return Boolean(member);
}

async function hasCurrentProjectDuty(db: Database, actor: Actor, projectId: string, duty: 'reviewer' | 'acceptor'): Promise<boolean> {
  const [member] = await db.select({ id: people.id }).from(people)
    .innerJoin(memberships, and(eq(memberships.tenantId, people.tenantId), eq(memberships.personId, people.id)))
    .innerJoin(roleGrants, workProjectGrantPredicate(actor.tenantId, memberships.projectId, memberships.personId, true))
    .where(and(
      eq(people.tenantId, actor.tenantId),
      eq(people.id, actor.personId),
      eq(people.active, true),
      eq(memberships.projectId, projectId),
      sql`${duty} = any(${memberships.duties})`,
    ));
  return Boolean(member);
}

async function currentProjectDuty(tx: ModuleTransaction, actor: Actor, projectId: string, duty: 'reviewer' | 'acceptor'): Promise<void> {
  const [member] = await tx.select({ id: people.id }).from(people)
    .innerJoin(memberships, and(eq(memberships.tenantId, people.tenantId), eq(memberships.personId, people.id)))
    .innerJoin(roleGrants, workProjectGrantPredicate(actor.tenantId, memberships.projectId, memberships.personId, true))
    .where(and(
      eq(people.tenantId, actor.tenantId),
      eq(people.id, actor.personId),
      eq(people.active, true),
      eq(memberships.projectId, projectId),
      sql`${duty} = any(${memberships.duties})`,
    )).for('update');
  if (!member) throw new DomainError(403, 'CODE_REVIEW_DUTY_REQUIRED', '当前人员不具备项目中的有效技术审核/验收职责');
}

async function validateReaderIds(tx: ModuleTransaction, actor: Actor, projectId: string, rawReaderIds: readonly string[], requireActor: boolean): Promise<string[]> {
  const readerIds = [...new Set(rawReaderIds)].sort();
  if (readerIds.length !== rawReaderIds.length) throw new DomainError(400, 'CODE_CONNECTION_READERS_DUPLICATE', '仓库读者不能重复');
  if (requireActor && !readerIds.includes(actor.personId)) {
    throw new DomainError(400, 'CODE_CONNECTION_CREATOR_READER_REQUIRED', '创建连接的项目负责人必须将自己加入仓库读者');
  }
  const rows = readerIds.length === 0 ? [] : await tx.select({ id: people.id }).from(people)
    .innerJoin(memberships, and(eq(memberships.tenantId, people.tenantId), eq(memberships.personId, people.id)))
    .innerJoin(roleGrants, workProjectGrantPredicate(actor.tenantId, memberships.projectId, memberships.personId, true))
    .where(and(
      eq(people.tenantId, actor.tenantId),
      eq(people.active, true),
      eq(memberships.projectId, projectId),
      inArray(people.id, readerIds),
    )).for('update');
  if (rows.length !== readerIds.length) {
    throw new DomainError(409, 'CODE_CONNECTION_READER_INELIGIBLE', '仓库读者必须是当前项目的有效成员');
  }
  return readerIds;
}

async function assertConnectionReader(db: Database, actor: Actor, connection: Connection): Promise<void> {
  if (!connection.readerIds.includes(actor.personId) || !await currentProjectMember(db, actor, connection.projectId)) {
    throw new DomainError(403, 'CODE_REPOSITORY_READER_REQUIRED', '当前人员没有该仓库的读取资格');
  }
}

async function lockConnection(tx: ModuleTransaction, tenantId: string, connectionId: string): Promise<Connection> {
  const [connection] = await tx.select().from(codeConnections).where(and(
    eq(codeConnections.tenantId, tenantId),
    eq(codeConnections.id, connectionId),
  )).for('update');
  if (!connection) throw new DomainError(404, 'CODE_CONNECTION_NOT_FOUND', '代码连接不存在');
  return connection;
}

async function connectionProjectId(db: Database, tenantId: string, connectionId: string): Promise<string> {
  const [connection] = await db.select({ projectId: codeConnections.projectId }).from(codeConnections).where(and(
    eq(codeConnections.tenantId, tenantId),
    eq(codeConnections.id, connectionId),
  ));
  if (!connection) throw new DomainError(404, 'CODE_CONNECTION_NOT_FOUND', '代码连接不存在');
  return connection.projectId;
}

async function lockIssue(tx: ModuleTransaction, tenantId: string, issueId: string): Promise<Issue> {
  const [issue] = await tx.select().from(issues).where(and(
    eq(issues.tenantId, tenantId),
    eq(issues.id, issueId),
  )).for('update');
  if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '任务不存在');
  return issue;
}

async function lockActiveReviewRows(tx: ModuleTransaction, tenantId: string, issueId: string): Promise<void> {
  const links = await tx.select({ id: codePullLinks.id, connectionId: codePullLinks.connectionId }).from(codePullLinks).where(and(
    eq(codePullLinks.tenantId, tenantId),
    eq(codePullLinks.issueId, issueId),
    eq(codePullLinks.active, true),
  )).orderBy(asc(codePullLinks.id)).for('update');
  if (links.length > maxLinks) throw new DomainError(409, 'CODE_REVIEW_LINK_LIMIT', '代码关联数量超过可读取上限');
  for (const link of links) await lockConnection(tx, tenantId, link.connectionId);
}

async function readIssue(runtime: Runtime, work: WorkService, actor: Actor, issueId: string): Promise<Issue> {
  const db = moduleReadDatabase(runtime);
  await requireRetainedHistory(runtime, db, actor.tenantId, 'work');
  const [issue] = await db.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
  if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '任务不存在');
  await work.requireProject(actor, issue.projectId);
  return issue;
}

async function reviewState(db: Database, tenantId: string, issueId: string): Promise<ReviewState> {
  const [links, decisions] = await Promise.all([
    db.select({ link: codePullLinks, connection: codeConnections, observation: codeObservations }).from(codePullLinks)
      .innerJoin(codeConnections, and(eq(codeConnections.tenantId, codePullLinks.tenantId), eq(codeConnections.id, codePullLinks.connectionId)))
      .leftJoin(codeObservations, and(
        eq(codeObservations.tenantId, codePullLinks.tenantId),
        eq(codeObservations.linkId, codePullLinks.id),
        eq(codeObservations.generation, codePullLinks.observationGeneration),
      ))
      .where(and(eq(codePullLinks.tenantId, tenantId), eq(codePullLinks.issueId, issueId)))
      .orderBy(asc(codePullLinks.linkedAt), asc(codePullLinks.id)),
    db.select().from(codeReviewDecisions).where(and(
      eq(codeReviewDecisions.tenantId, tenantId),
      eq(codeReviewDecisions.issueId, issueId),
    )).orderBy(desc(codeReviewDecisions.sequence)).limit(maxDecisions + 1),
  ]);
  if (links.length > maxLinks) throw new DomainError(409, 'CODE_REVIEW_LINK_LIMIT', '代码关联数量超过可读取上限');
  if (decisions.length > maxDecisions) throw new DomainError(409, 'CODE_REVIEW_DECISION_LIMIT', '代码审核决定数量超过可读取上限');
  return { links, decisions };
}

function activeState(state: ReviewState) {
  return state.links.filter(row => row.link.active);
}

function reviewContentHash(state: ReviewState): string | null {
  const active = activeState(state);
  if (active.length === 0 || active.some(row => !row.observation)) return null;
  return digest({
    links: active.map(({ link, connection, observation }) => ({
      linkId: link.id,
      connectionId: connection.id,
      provider: connection.provider,
      instanceUrl: connection.instanceUrl,
      repository: connection.repository,
      connectionVersion: connection.rowVersion,
      targetBranch: connection.targetBranch,
      requiredChecks: sortedChecks(connection.requiredChecks),
      checksExemptionReason: connection.checksExemptionReason,
      evidence: technicalEvidenceBasis(observation!.snapshot),
    })).sort((left, right) => left.linkId.localeCompare(right.linkId)),
  });
}

function frozenDecisionEvidence(state: ReviewState): CodeDecisionEvidenceReference[] {
  return activeState(state).map(({ link, connection, observation }) => {
    if (!observation) throw new DomainError(409, 'CODE_EVIDENCE_REFRESH_REQUIRED', '必须成功刷新全部关联拉取请求后才能记录审核证据');
    return {
      linkId: link.id,
      connectionId: connection.id,
      observationId: observation.id,
      connectionName: connection.name,
      provider: connection.provider,
      number: link.number,
      targetBranch: connection.targetBranch,
      requiredChecks: sortedChecks(connection.requiredChecks),
      checksExemptionReason: connection.checksExemptionReason,
    };
  }).sort((left, right) => left.linkId.localeCompare(right.linkId));
}

function latestCurrentTechnicalDecision(issue: Issue, decisions: readonly Decision[], contentHash: string | null): Decision | null {
  if (!contentHash) return null;
  const accepted = currentAcceptance(issue, decisions, contentHash);
  const technicalVersion = accepted ? accepted.issueVersion : issue.rowVersion;
  return decisions.find(decision => decision.kind !== 'accepted'
    && decision.issueVersion === technicalVersion
    && decision.contentHash === contentHash) ?? null;
}

function isCurrentDecision(issue: Issue, decisions: readonly Decision[], decision: Decision, contentHash: string | null): boolean {
  if (!contentHash || decision.contentHash !== contentHash) return false;
  if (decision.kind === 'accepted') return currentAcceptance(issue, decisions, contentHash)?.id === decision.id;
  return latestCurrentTechnicalDecision(issue, decisions, contentHash)?.id === decision.id;
}

async function technicalDecisionStillQualified(db: Database, issue: Issue, state: ReviewState, decision: Decision | null): Promise<boolean> {
  if (!decision || decision.kind !== 'approved' || decision.actorId !== issue.reviewerId) return false;
  const reviewer = { tenantId: issue.tenantId, personId: decision.actorId };
  if (!await hasCurrentProjectDuty(db, reviewer, issue.projectId, 'reviewer')) return false;
  for (const { connection } of activeState(state)) {
    if (!connection.readerIds.includes(reviewer.personId) || !await currentProjectMember(db, reviewer, connection.projectId)) return false;
  }
  return true;
}

async function issueReviewView(runtime: Runtime, work: WorkService, actor: Actor, issue: Issue, state?: ReviewState): Promise<IssueCodeReviewView> {
  const db = moduleReadDatabase(runtime);
  const authorization = await work.requireProject(actor, issue.projectId);
  const current = state ?? await reviewState(db, actor.tenantId, issue.id);
  const readable = new Map<string, boolean>();
  for (const { connection } of current.links) {
    if (!readable.has(connection.id)) readable.set(connection.id, connection.readerIds.includes(actor.personId) && await currentProjectMember(db, actor, connection.projectId));
  }
  const active = activeState(current);
  const canReadAllActive = active.every(row => readable.get(row.connection.id) === true);
  const canReadAllHistory = current.links.every(row => readable.get(row.connection.id) === true);
  const contentHash = reviewContentHash(current);
  const reviewerQualified = issue.reviewerId === actor.personId && await hasCurrentProjectDuty(db, actor, issue.projectId, 'reviewer');
  const latest = latestCurrentTechnicalDecision(issue, current.decisions, contentHash);
  const approvalCurrent = await technicalDecisionStillQualified(db, issue, current, latest);
  const peopleById = new Map<string, typeof people.$inferSelect>();
  if (canReadAllHistory && current.decisions.length > 0) {
    const actors = await db.select().from(people).where(and(
      eq(people.tenantId, actor.tenantId),
      inArray(people.id, [...new Set(current.decisions.map(decision => decision.actorId))]),
    ));
    for (const person of actors) peopleById.set(person.id, person);
  }
  const decisions: CodeReviewDecisionView[] = canReadAllHistory
    ? current.decisions.map(decision => ({
      id: decision.id,
      kind: decision.kind,
      actor: { id: decision.actorId, name: peopleById.get(decision.actorId)?.name ?? '已移除成员' },
      issueVersion: decision.issueVersion,
      contentHash: decision.contentHash,
      reason: decision.reason,
      createdAt: decision.createdAt,
      current: isCurrentDecision(issue, current.decisions, decision, contentHash),
    }))
    : [];
  const acceptanceRecorded = current.decisions.some(decision => isCurrentDecision(issue, current.decisions, decision, contentHash) && decision.kind === 'accepted');
  return {
    issueId: issue.id,
    issueVersion: issue.rowVersion,
    contentHash: canReadAllActive ? contentHash : null,
    links: current.links.map(({ link, connection, observation }) => {
      const restricted = readable.get(connection.id) !== true;
      const observationView: CodeObservationView | null = !restricted && observation
        ? { id: observation.id, observedAt: observation.observedAt, contentHash: observation.contentHash, connectionVersion: observation.connectionVersion, snapshot: observation.snapshot }
        : null;
      return {
        id: link.id, connectionId: connection.id, connectionName: connection.name, provider: connection.provider, number: link.number,
        active: link.active, linkedAt: link.linkedAt, removedAt: link.removedAt, removalReason: link.removalReason,
        observation: observationView, error: restricted ? null : link.lastError, restricted,
      } as CodePullLinkView;
    }),
    decisions,
    blockers: canReadAllActive ? await reviewBlockers(db, issue, current, contentHash, approvalCurrent) : ['CODE_REPOSITORY_READER_REQUIRED'],
    canManage: authorization.membership.role === 'manager',
    canReview: reviewerQualified && canReadAllActive,
    reviewApproved: canReadAllHistory && approvalCurrent,
    acceptanceRecorded: canReadAllHistory && acceptanceRecorded,
    asOf: now(),
  };
}

async function reviewBlockers(db: Database, issue: Issue, state: ReviewState, contentHash: string | null, approvalCurrent?: boolean): Promise<string[]> {
  const blockers: string[] = [];
  const active = activeState(state);
  if (active.length === 0) return blockers;
  for (const { link, connection, observation } of active) {
    if (!connection.enabled) blockers.push('CODE_CONNECTION_DISABLED');
    if (link.lastError) blockers.push('CODE_PLATFORM_REQUEST_FAILED');
    if (!observation || link.observationGeneration !== link.refreshGeneration) {
      blockers.push('CODE_EVIDENCE_REFRESH_REQUIRED');
      continue;
    }
    if (observation.connectionVersion !== connection.rowVersion) blockers.push('CODE_CONNECTION_POLICY_CHANGED');
    if (observation.snapshot.state !== 'merged') blockers.push('CODE_PULL_NOT_MERGED');
    if (observation.snapshot.targetBranch !== connection.targetBranch) blockers.push('CODE_TARGET_BRANCH_MISMATCH');
    if (connection.requiredChecks.length > 0 && !observation.snapshot.checksComplete) blockers.push('CODE_REQUIRED_CHECKS_UNKNOWN');
    for (const required of connection.requiredChecks) {
      const matching = observation.snapshot.checks.find(check => check.name === required.name && check.publisher === required.publisher && check.sha === observation.snapshot.headSha);
      if (!matching || matching.state !== 'success') blockers.push('CODE_REQUIRED_CHECKS_UNSATISFIED');
    }
  }
  const decision = latestCurrentTechnicalDecision(issue, state.decisions, contentHash);
  if (!decision) blockers.push('CODE_TECHNICAL_REVIEW_REQUIRED');
  else if (decision.kind === 'changes_requested') blockers.push('CODE_CHANGES_REQUESTED');
  else if (!(approvalCurrent ?? await technicalDecisionStillQualified(db, issue, state, decision))) blockers.push('CODE_TECHNICAL_REVIEWER_REVOKED');
  return [...new Set(blockers)];
}

function assertSnapshot(snapshot: CodeEvidenceSnapshot): void {
  if (!snapshot.headSha || !snapshot.baseSha || !snapshot.targetBranch || !snapshot.url || snapshot.number <= 0) {
    throw new DomainError(502, 'CODE_PLATFORM_EVIDENCE_INVALID', '代码平台返回的拉取请求证据不完整');
  }
}

function assertTechnicalEvidence(state: ReviewState, requireSuccessfulChecks: boolean): void {
  const active = activeState(state);
  for (const { link, connection, observation } of active) {
    if (!connection.enabled) throw new DomainError(409, 'CODE_CONNECTION_DISABLED', '代码连接已停用，不能记录技术审核');
    if (link.lastError || !observation || link.observationGeneration !== link.refreshGeneration) {
      throw new DomainError(409, 'CODE_EVIDENCE_REFRESH_REQUIRED', '必须成功刷新全部关联拉取请求后才能记录技术审核');
    }
    if (observation.connectionVersion !== connection.rowVersion) {
      throw new DomainError(409, 'CODE_CONNECTION_POLICY_CHANGED', '代码连接策略已变化，必须重新刷新和技术审核');
    }
    if (!requireSuccessfulChecks) continue;
    if (connection.requiredChecks.length > 0 && !observation.snapshot.checksComplete) {
      throw new DomainError(409, 'CODE_REQUIRED_CHECKS_UNKNOWN', '必需检查状态不完整，不能记录技术审核');
    }
    for (const required of connection.requiredChecks) {
      const matching = observation.snapshot.checks.find(check => check.name === required.name
        && check.publisher === required.publisher
        && check.sha === observation.snapshot.headSha);
      if (!matching || matching.state !== 'success') {
        throw new DomainError(409, 'CODE_REQUIRED_CHECKS_UNSATISFIED', '存在未成功的必需代码检查');
      }
    }
  }
}

function assertCompletionEvidence(state: ReviewState): void {
  assertTechnicalEvidence(state, true);
  for (const { connection, observation } of activeState(state)) {
    const snapshot = observation!.snapshot;
    if (snapshot.state !== 'merged') throw new DomainError(409, 'CODE_PULL_NOT_MERGED', '全部关联拉取请求必须已经合并');
    if (snapshot.targetBranch !== connection.targetBranch) {
      throw new DomainError(409, 'CODE_TARGET_BRANCH_MISMATCH', '拉取请求目标分支不符合连接要求');
    }
  }
}

async function prepareRefresh(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  issueId: string,
  version: number,
): Promise<{ issue: Issue; prepared: PreparedRefresh[] }> {
  return moduleTransaction(runtime, actor, 'work', 'work.code_review.refresh.prepare', async tx => {
    const issue = await lockIssue(tx, actor.tenantId, issueId);
    await work.requireWritableProject(actor, issue.projectId, false, tx);
    if (issue.rowVersion !== version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '任务已被其他操作更新，请刷新后重试');
    const links = await tx.select().from(codePullLinks).where(and(
      eq(codePullLinks.tenantId, actor.tenantId),
      eq(codePullLinks.issueId, issue.id),
      eq(codePullLinks.active, true),
    )).orderBy(asc(codePullLinks.id)).for('update');
    if (links.length > maxLinks) throw new DomainError(409, 'CODE_REVIEW_LINK_LIMIT', '代码关联数量超过可刷新上限');
    const prepared: PreparedRefresh[] = [];
    for (const link of links) {
      const connection = await lockConnection(tx, actor.tenantId, link.connectionId);
      if (connection.projectId !== issue.projectId) throw new DomainError(409, 'CODE_LINK_PROJECT_MISMATCH', '代码连接不属于当前工作项目');
      await assertConnectionReader(tx, actor, connection);
      if (!connection.enabled) throw new DomainError(409, 'CODE_CONNECTION_DISABLED', '代码连接已停用，不能刷新证据');
      const generation = link.refreshGeneration + 1;
      await tx.update(codePullLinks).set({ refreshGeneration: generation, lastError: null }).where(and(
        eq(codePullLinks.tenantId, actor.tenantId),
        eq(codePullLinks.id, link.id),
        eq(codePullLinks.refreshGeneration, link.refreshGeneration),
      ));
      prepared.push({
        linkId: link.id,
        generation,
        connectionId: connection.id,
        connectionVersion: connection.rowVersion,
        provider: connection.provider,
        number: link.number,
        access: { instanceUrl: connection.instanceUrl, repository: connection.repository, token: credentialFor(connection) },
      });
    }
    return { issue, prepared };
  });
}

async function applyRefresh(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  issueId: string,
  version: number,
  prepared: readonly PreparedRefresh[],
  results: readonly PromiseSettledResult<CodeEvidenceSnapshot>[],
): Promise<void> {
  const outcome = await moduleTransaction(runtime, actor, 'work', 'work.code_review.refresh.record', async tx => {
    const issue = await lockIssue(tx, actor.tenantId, issueId);
    await work.requireWritableProject(actor, issue.projectId, false, tx);
    if (issue.rowVersion !== version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '任务已被其他操作更新，请刷新后重试');
    let failed = false;
    for (let index = 0; index < prepared.length; index += 1) {
      const capture = prepared[index]!;
      const result = results[index]!;
      const link = await tx.select().from(codePullLinks).where(and(
        eq(codePullLinks.tenantId, actor.tenantId),
        eq(codePullLinks.id, capture.linkId),
      )).for('update').then(rows => rows[0]);
      if (!link || !link.active || link.refreshGeneration !== capture.generation) {
        throw new DomainError(409, 'CODE_REVIEW_REFRESH_SUPERSEDED', '刷新已被较新的操作替代，请重新核对证据');
      }
      const connection = await lockConnection(tx, actor.tenantId, capture.connectionId);
      if (!connection.enabled || connection.rowVersion !== capture.connectionVersion || connection.projectId !== issue.projectId) {
        throw new DomainError(409, 'CODE_CONNECTION_CHANGED', '代码连接已变化，不能保存旧配置下的证据');
      }
      await assertConnectionReader(tx, actor, connection);
      if (result.status === 'fulfilled') {
        try {
          assertSnapshot(result.value);
          if (result.value.number !== capture.number) {
            throw new DomainError(502, 'CODE_PLATFORM_EVIDENCE_INVALID', '代码平台返回的拉取请求编号不一致');
          }
        } catch {
          failed = true;
          await tx.update(codePullLinks).set({ lastError: '代码平台返回的拉取请求证据不完整或不一致' }).where(and(
            eq(codePullLinks.tenantId, actor.tenantId),
            eq(codePullLinks.id, link.id),
          ));
          continue;
        }
        const observedAt = now();
        await tx.insert(codeObservations).values({
          id: randomUUID(),
          tenantId: actor.tenantId,
          linkId: link.id,
          generation: capture.generation,
          connectionVersion: connection.rowVersion,
          snapshot: result.value,
          contentHash: digest(result.value),
          observedAt,
          observedBy: actor.personId,
        });
        await tx.update(codePullLinks).set({
          observationGeneration: capture.generation,
          lastError: null,
          lastObservedAt: observedAt,
        }).where(and(eq(codePullLinks.tenantId, actor.tenantId), eq(codePullLinks.id, link.id)));
      } else {
        failed = true;
        await tx.update(codePullLinks).set({ lastError: '代码平台请求失败，请检查凭据、权限、实例地址和仓库配置' }).where(and(
          eq(codePullLinks.tenantId, actor.tenantId),
          eq(codePullLinks.id, link.id),
        ));
      }
    }
    return failed;
  });
  if (outcome) throw externalFailure();
}

async function readPreparedPulls(prepared: readonly PreparedRefresh[]): Promise<PromiseSettledResult<CodeEvidenceSnapshot>[]> {
  const results: PromiseSettledResult<CodeEvidenceSnapshot>[] = [];
  let retainedBytes = 0;
  let next = 0;
  let budgetError: DomainError | null = null;
  const worker = async (): Promise<void> => {
    for (;;) {
      if (budgetError) return;
      const index = next;
      next += 1;
      if (index >= prepared.length) return;
      const capture = prepared[index]!;
      try {
        const value = await getCodePlatform(capture.provider).readPullRequest(capture.access, capture.number);
        const bytes = Buffer.byteLength(stableJson(value), 'utf8');
        if (retainedBytes + bytes > maxRefreshSnapshotBytes) {
          budgetError = new DomainError(413, 'CODE_EVIDENCE_SIZE_LIMIT', '本次刷新证据总量超过 32 MiB 上限');
          return;
        }
        retainedBytes += bytes;
        results[index] = { status: 'fulfilled', value };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(maxConcurrentProviderReads, prepared.length) }, worker));
  if (budgetError) throw budgetError;
  return results;
}


export async function listCodeConnections(runtime: Runtime, work: WorkService, actor: Actor, projectId: string): Promise<CodeConnectionList> {
  const db = moduleReadDatabase(runtime);
  await requireRetainedHistory(runtime, db, actor.tenantId, 'work');
  const authorization = await work.requireProject(actor, projectId);
  const member = await currentProjectMember(db, actor, projectId);
  const connections = await db.select().from(codeConnections).where(and(
    eq(codeConnections.tenantId, actor.tenantId),
    eq(codeConnections.projectId, projectId),
  )).orderBy(asc(codeConnections.name), asc(codeConnections.id));
  const visible = authorization.membership.role === 'manager'
    ? connections
    : member ? connections.filter(connection => connection.readerIds.includes(actor.personId)) : [];
  return {
    providers: listCodePlatforms(),
    connections: visible.map(connection => connectionView(connection, authorization.membership.role === 'manager')),
    credentialsReady: codePlatformEncryptionAvailable(),
  };
}

export async function createCodeConnection(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  projectId: string,
  input: CreateCodeConnectionInput,
): Promise<CodeConnectionView> {
  const parsed = createCodeConnectionSchema.parse(input);
  assertCheckPolicy(parsed.requiredChecks, parsed.checksExemptionReason);
  if (!codePlatformEncryptionAvailable()) {
    throw new DomainError(503, 'CODE_PLATFORM_CREDENTIALS_UNAVAILABLE', '代码平台凭据加密密钥尚未配置');
  }
  return moduleTransaction(runtime, actor, 'work', 'work.code_connection.create', async tx => {
    await work.requireWritableProject(actor, projectId, true, tx);
    const readerIds = await validateReaderIds(tx, actor, projectId, parsed.readerIds, true);
    getCodePlatform(parsed.provider);
    const [connection] = await tx.insert(codeConnections).values({
      id: randomUUID(),
      tenantId: actor.tenantId,
      projectId,
      provider: parsed.provider,
      name: parsed.name,
      instanceUrl: normalizeCodeInstanceUrl(parsed.instanceUrl),
      repository: parsed.repository,
      credentialEncrypted: encryptCodePlatformCredential(parsed.token),
      readerIds,
      targetBranch: parsed.targetBranch,
      requiredChecks: sortedChecks(parsed.requiredChecks),
      checksExemptionReason: parsed.checksExemptionReason,
      enabled: parsed.enabled,
      createdBy: actor.personId,
    }).returning();
    if (!connection) throw new DomainError(500, 'CODE_CONNECTION_CREATE_FAILED', '无法保存代码连接');
    await tx.insert(auditEvents).values({
      tenantId: actor.tenantId, actorId: actor.personId, action: 'code_connection.created', entityId: connection.id,
      details: { projectId, provider: connection.provider, repository: connection.repository, readerIds },
    });
    return connectionView(connection, true);
  });
}

export async function updateCodeConnection(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  connectionId: string,
  input: UpdateCodeConnectionInput,
): Promise<CodeConnectionView> {
  const parsed = updateCodeConnectionSchema.parse(input);
  assertCheckPolicy(parsed.requiredChecks, parsed.checksExemptionReason);
  if (parsed.token && !codePlatformEncryptionAvailable()) {
    throw new DomainError(503, 'CODE_PLATFORM_CREDENTIALS_UNAVAILABLE', '代码平台凭据加密密钥尚未配置');
  }
  const projectId = await connectionProjectId(moduleReadDatabase(runtime), actor.tenantId, connectionId);
  return moduleTransaction(runtime, actor, 'work', 'work.code_connection.update', async tx => {
    await work.requireWritableProject(actor, projectId, true, tx);
    const connection = await lockConnection(tx, actor.tenantId, connectionId);
    if (connection.projectId !== projectId) throw new DomainError(409, 'CODE_CONNECTION_CHANGED', '代码连接所属项目已变化，请刷新后重试');
    if (connection.rowVersion !== parsed.version) throw new DomainError(409, 'CODE_CONNECTION_VERSION_CONFLICT', '代码连接已被其他操作更新，请刷新后重试');
    const readerIds = await validateReaderIds(tx, actor, connection.projectId, parsed.readerIds, false);
    const requiredChecks = sortedChecks(parsed.requiredChecks);
    if (!parsed.token && connection.name === parsed.name && connection.targetBranch === parsed.targetBranch
      && connection.checksExemptionReason === parsed.checksExemptionReason && connection.enabled === parsed.enabled
      && stableJson(connection.readerIds) === stableJson(readerIds)
      && stableJson(connection.requiredChecks) === stableJson(requiredChecks)) {
      return connectionView(connection, true);
    }
    const [updated] = await tx.update(codeConnections).set({
      name: parsed.name,
      readerIds,
      targetBranch: parsed.targetBranch,
      requiredChecks,
      checksExemptionReason: parsed.checksExemptionReason,
      enabled: parsed.enabled,
      credentialEncrypted: parsed.token ? encryptCodePlatformCredential(parsed.token) : connection.credentialEncrypted,
      repositoryInfo: parsed.token ? null : connection.repositoryInfo,
      checkedAt: parsed.token ? null : connection.checkedAt,
      checkError: parsed.token ? null : connection.checkError,
      rowVersion: sql`${codeConnections.rowVersion} + 1`,
      updatedAt: now(),
    }).where(and(
      eq(codeConnections.tenantId, actor.tenantId),
      eq(codeConnections.id, connection.id),
      eq(codeConnections.rowVersion, parsed.version),
    )).returning();
    if (!updated) throw new DomainError(409, 'CODE_CONNECTION_VERSION_CONFLICT', '代码连接已被其他操作更新，请刷新后重试');
    await tx.insert(auditEvents).values({
      tenantId: actor.tenantId, actorId: actor.personId, action: 'code_connection.updated', entityId: updated.id,
      details: { projectId: updated.projectId, readerIds, enabled: updated.enabled, targetBranch: updated.targetBranch },
    });
    return connectionView(updated, true);
  });
}

export async function checkCodeConnection(runtime: Runtime, work: WorkService, actor: Actor, connectionId: string, raw: unknown): Promise<CodeConnectionView> {
  const { version } = codeVersionSchema.parse(raw);
  return withModuleInvocation(runtime, actor, 'work', 'work.code_connection.check', async () => {
    const projectId = await connectionProjectId(moduleReadDatabase(runtime), actor.tenantId, connectionId);
    const prepared = await moduleTransaction(runtime, actor, 'work', 'work.code_connection.check.prepare', async tx => {
      await work.requireWritableProject(actor, projectId, true, tx);
      const connection = await lockConnection(tx, actor.tenantId, connectionId);
      if (connection.projectId !== projectId) throw new DomainError(409, 'CODE_CONNECTION_CHANGED', '代码连接所属项目已变化，请刷新后重试');
      await assertConnectionReader(tx, actor, connection);
      if (connection.rowVersion !== version) throw new DomainError(409, 'CODE_CONNECTION_VERSION_CONFLICT', '代码连接已被其他操作更新，请刷新后重试');
      if (!connection.enabled) throw new DomainError(409, 'CODE_CONNECTION_DISABLED', '代码连接已停用，不能检查');
      return {
        provider: connection.provider,
        access: { instanceUrl: connection.instanceUrl, repository: connection.repository, token: credentialFor(connection) },
      };
    });
    let repositoryInfo: Connection['repositoryInfo'];
    try {
      repositoryInfo = await getCodePlatform(prepared.provider).inspectRepository(prepared.access);
    } catch {
      const failed = await moduleTransaction(runtime, actor, 'work', 'work.code_connection.check.failed', async tx => {
        await work.requireWritableProject(actor, projectId, true, tx);
        const connection = await lockConnection(tx, actor.tenantId, connectionId);
        if (connection.projectId !== projectId) return false;
        await assertConnectionReader(tx, actor, connection);
        if (connection.rowVersion !== version || !connection.enabled) return false;
        await tx.update(codeConnections).set({ checkedAt: now(), checkError: '代码平台请求失败，请检查凭据、权限、实例地址和仓库配置' }).where(and(
          eq(codeConnections.tenantId, actor.tenantId), eq(codeConnections.id, connection.id), eq(codeConnections.rowVersion, version),
        ));
        return true;
      });
      if (!failed) throw new DomainError(409, 'CODE_CONNECTION_CHANGED', '代码连接已变化，不能保存旧配置的检查结果');
      throw externalFailure();
    }
    return moduleTransaction(runtime, actor, 'work', 'work.code_connection.check.record', async tx => {
      await work.requireWritableProject(actor, projectId, true, tx);
      const connection = await lockConnection(tx, actor.tenantId, connectionId);
      if (connection.projectId !== projectId) throw new DomainError(409, 'CODE_CONNECTION_CHANGED', '代码连接所属项目已变化，请刷新后重试');
      await assertConnectionReader(tx, actor, connection);
      if (connection.rowVersion !== version || !connection.enabled) {
        throw new DomainError(409, 'CODE_CONNECTION_CHANGED', '代码连接已变化，不能保存旧配置的检查结果');
      }
      const [updated] = await tx.update(codeConnections).set({ repositoryInfo, checkedAt: now(), checkError: null }).where(and(
        eq(codeConnections.tenantId, actor.tenantId), eq(codeConnections.id, connection.id), eq(codeConnections.rowVersion, version),
      )).returning();
      if (!updated) throw new DomainError(409, 'CODE_CONNECTION_CHANGED', '代码连接已变化，不能保存旧配置的检查结果');
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId, actorId: actor.personId, action: 'code_connection.checked', entityId: updated.id,
        details: { projectId: updated.projectId, provider: updated.provider, repository: updated.repository, success: true },
      });
      return connectionView(updated, true);
    });
  });
}

export async function getCodeReview(runtime: Runtime, work: WorkService, actor: Actor, issueId: string): Promise<IssueCodeReviewView> {
  const issue = await readIssue(runtime, work, actor, issueId);
  return issueReviewView(runtime, work, actor, issue);
}

export async function getCodeDecisionEvidence(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  issueId: string,
  decisionId: string,
): Promise<CodeDecisionEvidenceView> {
  const issue = await readIssue(runtime, work, actor, issueId);
  const db = moduleReadDatabase(runtime);
  const [decision] = await db.select().from(codeReviewDecisions).where(and(
    eq(codeReviewDecisions.tenantId, actor.tenantId),
    eq(codeReviewDecisions.issueId, issue.id),
    eq(codeReviewDecisions.id, decisionId),
  )).limit(1);
  if (!decision) throw new DomainError(404, 'CODE_REVIEW_DECISION_NOT_FOUND', '代码审核决定不存在');
  const references = decision.evidence;
  const observationIds = references.map(reference => reference.observationId);
  if (references.length === 0 || references.length > maxLinks || new Set(observationIds).size !== references.length) {
    throw new DomainError(409, 'CODE_DECISION_EVIDENCE_INVALID', '代码审核决定的冻结证据引用无效');
  }
  const rows = await db.select({ link: codePullLinks, connection: codeConnections, observation: codeObservations })
    .from(codeObservations)
    .innerJoin(codePullLinks, and(
      eq(codePullLinks.tenantId, codeObservations.tenantId),
      eq(codePullLinks.id, codeObservations.linkId),
    ))
    .innerJoin(codeConnections, and(
      eq(codeConnections.tenantId, codePullLinks.tenantId),
      eq(codeConnections.id, codePullLinks.connectionId),
    ))
    .where(and(
      eq(codeObservations.tenantId, actor.tenantId),
      eq(codePullLinks.issueId, issue.id),
      inArray(codeObservations.id, observationIds),
    ));
  const byObservationId = new Map(rows.map(row => [row.observation.id, row]));
  const frozenConnections = new Map<string, Connection>();
  for (const reference of references) {
    const row = byObservationId.get(reference.observationId);
    if (!row
      || row.link.id !== reference.linkId
      || row.connection.id !== reference.connectionId
      || row.link.number !== reference.number
      || row.connection.provider !== reference.provider) {
      throw new DomainError(409, 'CODE_DECISION_EVIDENCE_INVALID', '代码审核决定的冻结证据已损坏');
    }
    frozenConnections.set(row.connection.id, row.connection);
  }
  for (const connection of frozenConnections.values()) await assertConnectionReader(db, actor, connection);
  const [decisionActor] = await db.select({ name: people.name }).from(people).where(and(
    eq(people.tenantId, actor.tenantId),
    eq(people.id, decision.actorId),
  )).limit(1);
  const state = await reviewState(db, actor.tenantId, issue.id);
  const contentHash = reviewContentHash(state);
  return {
    decision: {
      id: decision.id,
      kind: decision.kind,
      actor: { id: decision.actorId, name: decisionActor?.name ?? '已移除成员' },
      issueVersion: decision.issueVersion,
      contentHash: decision.contentHash,
      reason: decision.reason,
      createdAt: decision.createdAt,
      current: isCurrentDecision(issue, state.decisions, decision, contentHash),
    },
    links: references.map(reference => {
      const row = byObservationId.get(reference.observationId)!;
      return {
        connectionName: reference.connectionName,
        provider: reference.provider,
        number: reference.number,
        targetBranch: reference.targetBranch,
        requiredChecks: sortedChecks(reference.requiredChecks),
        checksExemptionReason: reference.checksExemptionReason,
        observation: {
          id: row.observation.id,
          observedAt: row.observation.observedAt,
          contentHash: row.observation.contentHash,
          connectionVersion: row.observation.connectionVersion,
          snapshot: row.observation.snapshot,
        },
      };
    }),
  };
}

export async function linkCodePull(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  issueId: string,
  input: LinkCodePullInput,
): Promise<IssueCodeReviewView> {
  const parsed = linkCodePullSchema.parse(input);
  const result = await moduleTransaction(runtime, actor, 'work', 'work.code_review.link', async tx => {
    const issue = await lockIssue(tx, actor.tenantId, issueId);
    await work.requireWritableProject(actor, issue.projectId, true, tx);
    if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '任务已被其他操作更新，请刷新后重试');
    if (issue.workflow.preset !== 'strict') throw new DomainError(409, 'CODE_REVIEW_STRICT_WORKFLOW_REQUIRED', '关联拉取请求前必须将工作项显式迁移到严格流程');
    if (issue.status === 'done' || issue.status === 'cancelled') throw new DomainError(409, 'ISSUE_CLOSED', '已结束工作项不能新增代码关联');
    const connection = await lockConnection(tx, actor.tenantId, parsed.connectionId);
    if (connection.projectId !== issue.projectId) throw new DomainError(409, 'CODE_CONNECTION_PROJECT_MISMATCH', '代码连接不属于当前项目');
    if (!connection.enabled) throw new DomainError(409, 'CODE_CONNECTION_DISABLED', '代码连接已停用，不能新增关联');
    const activeLinks = await tx.select({ id: codePullLinks.id }).from(codePullLinks).where(and(
      eq(codePullLinks.tenantId, actor.tenantId),
      eq(codePullLinks.issueId, issue.id),
      eq(codePullLinks.active, true),
    )).orderBy(asc(codePullLinks.id)).limit(maxLinks).for('update');
    if (activeLinks.length >= maxLinks) throw new DomainError(409, 'CODE_REVIEW_LINK_LIMIT', '代码关联数量达到上限');
    const [existing] = await tx.select({ id: codePullLinks.id }).from(codePullLinks).where(and(
      eq(codePullLinks.tenantId, actor.tenantId),
      eq(codePullLinks.issueId, issue.id),
      eq(codePullLinks.connectionId, connection.id),
      eq(codePullLinks.number, parsed.number),
      eq(codePullLinks.active, true),
    )).for('update');
    if (existing) throw new DomainError(409, 'CODE_PULL_ALREADY_LINKED', '该拉取请求已经关联到当前工作项');
    await tx.insert(codePullLinks).values({
      id: randomUUID(), tenantId: actor.tenantId, issueId: issue.id, connectionId: connection.id,
      number: parsed.number, linkedBy: actor.personId,
    });
    const [updated] = await tx.update(issues).set({ rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: now() }).where(and(
      eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id), eq(issues.rowVersion, parsed.version),
    )).returning();
    if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '任务已被其他操作更新，请刷新后重试');
    const details = { connectionId: connection.id, number: parsed.number, issueVersion: updated.rowVersion };
    const [event] = await tx.insert(auditEvents).values({
      tenantId: actor.tenantId, actorId: actor.personId, action: 'code_review.linked', entityId: issue.id, details,
    }).returning({ id: auditEvents.id });
    if (!event) throw new DomainError(500, 'CODE_REVIEW_AUDIT_FAILED', '无法记录代码关联审计事件');
    await recordPlanChange(tx, actor, 'code_review.linked', issue.id, details, event.id);
    return updated;
  });
  return issueReviewView(runtime, work, actor, result);
}

export async function unlinkCodePull(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  issueId: string,
  linkId: string,
  input: UnlinkCodePullInput,
): Promise<IssueCodeReviewView> {
  const parsed = unlinkCodePullSchema.parse(input);
  const result = await moduleTransaction(runtime, actor, 'work', 'work.code_review.unlink', async tx => {
    const issue = await lockIssue(tx, actor.tenantId, issueId);
    await work.requireWritableProject(actor, issue.projectId, true, tx);
    if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '任务已被其他操作更新，请刷新后重试');
    if (issue.status === 'done' || issue.status === 'cancelled') throw new DomainError(409, 'ISSUE_CLOSED', '已结束工作项不能移除代码关联');
    const [link] = await tx.select().from(codePullLinks).where(and(
      eq(codePullLinks.tenantId, actor.tenantId), eq(codePullLinks.id, linkId), eq(codePullLinks.issueId, issue.id),
    )).for('update');
    if (!link) throw new DomainError(404, 'CODE_PULL_LINK_NOT_FOUND', '代码关联不存在');
    if (!link.active) throw new DomainError(409, 'CODE_PULL_LINK_REMOVED', '代码关联已经移除');
    await tx.update(codePullLinks).set({ active: false, removedAt: now(), removedBy: actor.personId, removalReason: parsed.reason }).where(and(
      eq(codePullLinks.tenantId, actor.tenantId), eq(codePullLinks.id, link.id), eq(codePullLinks.active, true),
    ));
    const [updated] = await tx.update(issues).set({ rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: now() }).where(and(
      eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id), eq(issues.rowVersion, parsed.version),
    )).returning();
    if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '任务已被其他操作更新，请刷新后重试');
    const details = { linkId: link.id, reason: parsed.reason, issueVersion: updated.rowVersion };
    const [event] = await tx.insert(auditEvents).values({
      tenantId: actor.tenantId, actorId: actor.personId, action: 'code_review.unlinked', entityId: issue.id, details,
    }).returning({ id: auditEvents.id });
    if (!event) throw new DomainError(500, 'CODE_REVIEW_AUDIT_FAILED', '无法记录代码移除审计事件');
    await recordPlanChange(tx, actor, 'code_review.unlinked', issue.id, details, event.id);
    return updated;
  });
  return issueReviewView(runtime, work, actor, result);
}

export async function refreshCodeReview(runtime: Runtime, work: WorkService, actor: Actor, issueId: string, raw: unknown): Promise<IssueCodeReviewView> {
  const { version } = codeVersionSchema.parse(raw);
  return withModuleInvocation(runtime, actor, 'work', 'work.code_review.refresh', async () => {
    const { issue, prepared } = await prepareRefresh(runtime, work, actor, issueId, version);
    const results = await readPreparedPulls(prepared);
    await applyRefresh(runtime, work, actor, issueId, version, prepared, results);
    return issueReviewView(runtime, work, actor, issue);
  });
}

export async function decideCodeReview(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  issueId: string,
  input: DecideCodeReviewInput,
): Promise<IssueCodeReviewView> {
  const parsed = decideCodeReviewSchema.parse(input);
  return withModuleInvocation(runtime, actor, 'work', 'work.code_review.decide', async () => {
    await refreshCodeReview(runtime, work, actor, issueId, { version: parsed.version });
    const issue = await moduleTransaction(runtime, actor, 'work', 'work.code_review.decision.record', async tx => {
      const locked = await lockIssue(tx, actor.tenantId, issueId);
      await work.requireWritableProject(actor, locked.projectId, false, tx);
      if (locked.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '任务已被其他操作更新，请刷新后重试');
      if (locked.workflow.preset !== 'strict') throw new DomainError(409, 'CODE_REVIEW_STRICT_WORKFLOW_REQUIRED', '只有严格流程工作项可以记录技术审核');
      if (locked.status === 'done' || locked.status === 'cancelled') throw new DomainError(409, 'ISSUE_CLOSED', '已结束工作项不能记录新的技术审核');
      if (locked.reviewerId !== actor.personId) throw new DomainError(403, 'DESIGNATED_REVIEWER_REQUIRED', '只有当前指定技术审核人可以记录代码审核结论');
      await currentProjectDuty(tx, actor, locked.projectId, 'reviewer');
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`code-review:${actor.tenantId}:${locked.id}`}, 0))`);
      await lockActiveReviewRows(tx, actor.tenantId, locked.id);
      const state = await reviewState(tx, actor.tenantId, locked.id);
      const active = activeState(state);
      if (active.length === 0) throw new DomainError(409, 'CODE_REVIEW_LINK_REQUIRED', '没有活动代码关联，不能记录技术审核');
      for (const { connection } of active) await assertConnectionReader(tx, actor, connection);
      assertTechnicalEvidence(state, parsed.decision === 'approved');
      const contentHash = reviewContentHash(state);
      if (!contentHash || contentHash !== parsed.contentHash) {
        throw new DomainError(409, 'CODE_REVIEW_PREVIEW_STALE', '代码证据或策略已变化，请重新核对后提交审核结论');
      }
      await tx.insert(codeReviewDecisions).values({
        id: randomUUID(), tenantId: actor.tenantId, issueId: locked.id, kind: parsed.decision,
        actorId: actor.personId, issueVersion: locked.rowVersion, contentHash, evidence: frozenDecisionEvidence(state),
        reason: parsed.reason, acknowledgedLimitations: parsed.acknowledgedLimitations,
      });
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId, actorId: actor.personId, action: 'code_review.decided', entityId: locked.id,
        details: { decision: parsed.decision, issueVersion: locked.rowVersion, contentHash },
      });
      return locked;
    });
    return issueReviewView(runtime, work, actor, issue);
  });
}

/** Refreshes active evidence before the ordinary Work completion transaction. No transaction spans provider I/O. */
export async function refreshCodeReviewForCompletion(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  issueId: string,
  version: number,
): Promise<void> {
  await refreshCodeReview(runtime, work, actor, issueId, { version });
}

/** Enforces linked-code completion and records acceptance in the caller's issue transition transaction. */
export async function enforceCodeCompletion(
  tx: ModuleTransaction,
  actor: Actor,
  issue: Issue,
): Promise<boolean> {
  await lockActiveReviewRows(tx, actor.tenantId, issue.id);
  const state = await reviewState(tx, actor.tenantId, issue.id);
  const active = activeState(state);
  if (active.length === 0) return false;
  if (issue.workflow.preset !== 'strict') throw new DomainError(409, 'CODE_REVIEW_STRICT_WORKFLOW_REQUIRED', '关联代码的工作项必须使用严格流程');
  if (issue.acceptorId !== actor.personId) throw new DomainError(403, 'DESIGNATED_ACCEPTOR_REQUIRED', '关联代码工作项只能由当前指定验收人完成');
  await currentProjectDuty(tx, actor, issue.projectId, 'acceptor');
  for (const { connection } of active) await assertConnectionReader(tx, actor, connection);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`code-review:${actor.tenantId}:${issue.id}`}, 0))`);
  assertCompletionEvidence(state);
  const contentHash = reviewContentHash(state);
  const latest = latestCurrentTechnicalDecision(issue, state.decisions, contentHash);
  if (!contentHash || latest?.kind !== 'approved') {
    throw new DomainError(409, 'CODE_TECHNICAL_REVIEW_REQUIRED', '必须存在匹配当前代码证据和策略的技术审核通过结论');
  }
  if (!await technicalDecisionStillQualified(tx, issue, state, latest)) {
    throw new DomainError(409, 'CODE_TECHNICAL_REVIEWER_REVOKED', '技术审核人已不再是当前指定、具备职责且有仓库读取权限的审核人');
  }
  await tx.insert(codeReviewDecisions).values({
    id: randomUUID(), tenantId: actor.tenantId, issueId: issue.id, kind: 'accepted', actorId: actor.personId,
    issueVersion: issue.rowVersion, contentHash, evidence: frozenDecisionEvidence(state),
    reason: '严格工作项完成验收；已满足关联代码的合并、目标分支、必需检查和技术审核要求。',
    acknowledgedLimitations: true,
  });
  await tx.insert(auditEvents).values({
    tenantId: actor.tenantId, actorId: actor.personId, action: 'code_review.accepted', entityId: issue.id,
    details: { issueVersion: issue.rowVersion, contentHash, linkCount: active.length },
  });
  return true;
}
