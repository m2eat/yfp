import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import {
  checkPublisherSource,
  codeCheckCandidatesSchema,
  deliveryBranchMatches,
  normalizeDeliveryBranches,
  codeVersionSchema,
  createCodeConnectionSchema,
  decideCodeReviewSchema,
  linkCodePullSchema,
  stableJson,
  unlinkCodePullSchema,
  updateCodeConnectionSchema,
  type Actor,
  type CodeConnectionList,
  type CodeCommitRefView,
  type CodeProjectRepositoryList,
  type CodeCheckCandidate,
  type CodeCheckCandidateList,
  type CodeCheckCandidatesInput,
  type CodeConnectionView,
  type CodeEvidenceSnapshot,
  type CodeObservationView,
  type CodePullEventView,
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
  type ProjectOverviewPull,
} from '@yfp/contracts';
import {
  auditEvents,
  codeCommitRefs,
  codeConnections,
  codeObservations,
  codePlatformEncryptionAvailable,
  codePlatformInstances,
  codePullEvents,
  codePullLinks,
  codePullRequests,
  codeRepositories,
  codeRepositoryAssignments,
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
import { assertIssueNotFrozen } from './issue-guards.js';
import { DomainError } from './errors.js';
import { moduleReadDatabase, tenantTransaction, withTenantInvocation, type ModuleTransaction } from './tenant-transaction.js';
import { recordPlanChange } from './plan-baseline.js';
import { getCodePlatform, listCodePlatforms } from './code-platform.js';
import { normalizeCodeInstanceUrl } from './code-platform-http.js';
import {
  adoptRepositoryIdentity, existingRepositoryNamed, pullRequestFor, pullSummaryOf, recordPullRequest, repositoryById, repositoryNamed, type PullEventSource,
} from './code-repositories.js';
import type { CodePlatformAccess } from './code-platform.js';
import type { WorkService } from './work.js';
import { workProjectGrantPredicate } from './work-memberships.js';

type Database = Runtime['db'] | ModuleTransaction;
type Connection = typeof codeConnections.$inferSelect;
type Instance = typeof codePlatformInstances.$inferSelect;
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
const maxTimelineEvents = 200;
const maxCommitRefs = 200;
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
  // Neither checks nor a reason: checks are not configured yet, and nothing is required until they are.
  if (requiredChecks.length > 0 && checksExemptionReason.length > 0) {
    throw new DomainError(400, 'CODE_CHECK_EXEMPTION_CONFLICT', '配置必需检查时不能同时声明检查豁免');
  }
}

/** The connection's own token, or its instance's organization token when the connection has none and it is shared. */
async function credentialFor(db: Database, connection: Connection): Promise<string> {
  const [instance] = await db.select().from(codePlatformInstances).where(and(
    eq(codePlatformInstances.tenantId, connection.tenantId),
    eq(codePlatformInstances.id, connection.instanceId),
  ));
  if (!instance?.enabled) throw new DomainError(409, 'CODE_PLATFORM_INSTANCE_DISABLED', '代码平台实例已被组织管理员停用');
  const encrypted = connection.credentialEncrypted || (instance.shareCredential ? instance.credentialEncrypted : null);
  if (!encrypted) {
    throw new DomainError(409, 'CODE_PLATFORM_CREDENTIALS_MISSING', '该连接没有自己的访问令牌，且代码平台实例未共享组织令牌');
  }
  if (!connection.credentialEncrypted) await assertRepositoryAssigned(db, connection.tenantId, connection.projectId, connection.repositoryId);
  try {
    return decryptCodePlatformCredential(encrypted);
  } catch {
    throw new DomainError(503, 'CODE_PLATFORM_CREDENTIALS_UNAVAILABLE', '代码平台凭据当前不可用，请由项目管理员重新配置');
  }
}

/** Platform access for the connection: its repository under the current name, read with the token it may use. */
export async function connectionAccess(db: Database, connection: Connection): Promise<CodePlatformAccess> {
  const repository = await repositoryById(db, connection.tenantId, connection.repositoryId);
  return { instanceUrl: connection.instanceUrl, repository: repository.name, token: await credentialFor(db, connection) };
}

/** The organization token reads only repositories the organization admin assigned to the project. */
async function assertRepositoryAssigned(db: Database, tenantId: string, projectId: string, repositoryId: string): Promise<void> {
  const [assignment] = await db.select({ id: codeRepositoryAssignments.id }).from(codeRepositoryAssignments).where(and(
    eq(codeRepositoryAssignments.tenantId, tenantId),
    eq(codeRepositoryAssignments.repositoryId, repositoryId),
    eq(codeRepositoryAssignments.projectId, projectId),
  ));
  if (!assignment) {
    throw new DomainError(403, 'CODE_REPOSITORY_NOT_ASSIGNED', '组织管理员未把该仓库分配给本项目，不能使用组织令牌读取；请提供项目自己的访问令牌');
  }
}

/**
 * Before connecting a repository the organization admin has not assigned to the project with the shared token:
 * whether the manager may assign it themselves, having confirmed the organization token reads it. False when it is
 * already assigned, or when the manager may not, so the transaction reports the missing assignment as before.
 */
async function organizationRepositoryToSelfAssign(
  runtime: Runtime, work: WorkService, actor: Actor, projectId: string, instanceId: string, name: string,
): Promise<boolean> {
  const db = moduleReadDatabase(runtime);
  const [instance] = await db.select().from(codePlatformInstances)
    .where(and(eq(codePlatformInstances.tenantId, actor.tenantId), eq(codePlatformInstances.id, instanceId)));
  if (!instance?.enabled || !sharesCredential(instance)) return false;
  const known = await existingRepositoryNamed(db, actor.tenantId, instanceId, name);
  if (known && await projectAssignment(db, actor.tenantId, projectId, known.id)) return false;
  if (!await mayConnectOrganizationRepositories(work, actor, db)) return false;
  try {
    await getCodePlatform(instance.provider).inspectRepository({
      instanceUrl: instance.instanceUrl, repository: name, token: decryptCodePlatformCredential(instance.credentialEncrypted!),
    });
    return true;
  } catch (error) {
    if (error instanceof DomainError && (error.status < 500 || /^CODE_PLATFORM_HTTP_(401|403|404)$/.test(error.code))) {
      throw new DomainError(409, 'CODE_REPOSITORY_NOT_VISIBLE', `组织令牌无法读取仓库「${name}」，请核对仓库标识，或提供项目自己的访问令牌`);
    }
    throw error instanceof DomainError ? error : externalFailure();
  }
}

function sharesCredential(instance: Instance): boolean {
  return instance.shareCredential && Boolean(instance.credentialEncrypted);
}

function instanceOption(instance: Instance, assignedRepositories: string[], mayConnectAny: boolean) {
  const sharedCredential = sharesCredential(instance);
  return {
    id: instance.id, provider: instance.provider, name: instance.name, instanceUrl: instance.instanceUrl,
    sharedCredential, webhookConfigured: Boolean(instance.webhookSecretEncrypted),
    assignedRepositories, browseRepositories: sharedCredential && mayConnectAny,
  };
}

/** Project managers with `code.repository.connect` may connect any repository the shared organization token reads. */
async function mayConnectOrganizationRepositories(work: WorkService, actor: Actor, db?: Database): Promise<boolean> {
  return work.hasCapability(actor, 'code.repository.connect', db);
}

async function projectAssignment(db: Database, tenantId: string, projectId: string, repositoryId: string) {
  const [assignment] = await db.select({ id: codeRepositoryAssignments.id }).from(codeRepositoryAssignments).where(and(
    eq(codeRepositoryAssignments.tenantId, tenantId),
    eq(codeRepositoryAssignments.repositoryId, repositoryId),
    eq(codeRepositoryAssignments.projectId, projectId),
  ));
  return assignment ?? null;
}

function externalFailure(): DomainError {
  return new DomainError(502, 'CODE_PLATFORM_REQUEST_FAILED', '代码平台请求失败，请检查凭据、权限、实例地址和仓库配置');
}

function connectionView(connection: Connection, canManage: boolean): CodeConnectionView {
  return {
    id: connection.id,
    projectId: connection.projectId,
    instanceId: connection.instanceId,
    provider: connection.provider,
    name: connection.name,
    instanceUrl: connection.instanceUrl,
    repository: connection.repository,
    repositoryInfo: connection.repositoryInfo,
    version: connection.rowVersion,
    enabled: connection.enabled,
    readerIds: [...connection.readerIds],
    deliveryBranches: [...connection.deliveryBranches],
    requiredChecks: sortedChecks(connection.requiredChecks),
    checksExemptionReason: connection.checksExemptionReason,
    credentialConfigured: connection.credentialEncrypted.length > 0,
    usesSharedCredential: connection.credentialEncrypted.length === 0,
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

/** Holds the duty, or the project lets any current member hold its roles (`handler_scope = 'open'`). */
function dutyOrOpenProject(actor: Actor, projectId: string, duty: 'reviewer' | 'acceptor') {
  return sql`(${duty} = any(${memberships.duties})
    or exists (select 1 from projects p where p.tenant_id = ${actor.tenantId} and p.id = ${projectId} and p.handler_scope = 'open'))`;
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
      dutyOrOpenProject(actor, projectId, duty),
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
      dutyOrOpenProject(actor, projectId, duty),
    )).for('update');
  if (!member) throw new DomainError(403, 'CODE_REVIEW_DUTY_REQUIRED', '当前人员不能在本项目担任技术审核/验收：本项目按可担任角色限定，需设为可担任评审或验收');
}

async function validateReaderIds(tx: ModuleTransaction, actor: Actor, projectId: string, rawReaderIds: readonly string[], requireActor: boolean): Promise<string[]> {
  const readerIds = [...new Set(rawReaderIds)].sort();
  if (readerIds.length !== rawReaderIds.length) throw new DomainError(400, 'CODE_CONNECTION_READERS_DUPLICATE', '仓库读者不能重复');
  if (requireActor && !readerIds.includes(actor.personId)) {
    throw new DomainError(400, 'CODE_CONNECTION_CREATOR_READER_REQUIRED', '创建连接的项目管理员必须将自己加入仓库读者');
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
  if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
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
  const [issue] = await db.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
  if (!issue) throw new DomainError(404, 'ISSUE_NOT_FOUND', '工作项不存在');
  await work.requireProject(actor, issue.projectId);
  return issue;
}

/**
 * Joins a link to its current observation, the latest one. A refresh that sees unchanged evidence confirms that
 * observation (advancing the link's generation and lastObservedAt) instead of storing another copy.
 */
export const currentObservation = and(
  eq(codeObservations.tenantId, codePullLinks.tenantId),
  eq(codeObservations.linkId, codePullLinks.id),
  sql`${codeObservations.generation} = (select max(latest.generation) from code_observations latest
    where latest.tenant_id = ${codePullLinks.tenantId} and latest.link_id = ${codePullLinks.id})`,
);

async function reviewState(db: Database, tenantId: string, issueId: string): Promise<ReviewState> {
  const [links, decisions] = await Promise.all([
    db.select({ link: codePullLinks, connection: codeConnections, observation: codeObservations }).from(codePullLinks)
      .innerJoin(codeConnections, and(eq(codeConnections.tenantId, codePullLinks.tenantId), eq(codeConnections.id, codePullLinks.connectionId)))
      .leftJoin(codeObservations, currentObservation)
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

/**
 * The delivery branches as the review content hash records them. A single branch hashes as the target branch did
 * before delivery branches, so decisions recorded then stay current.
 */
function deliveryBranchesBasis(branches: readonly string[]): { targetBranch: string } | { deliveryBranches: string[] } {
  return branches.length === 1 ? { targetBranch: branches[0]! } : { deliveryBranches: [...branches] };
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
      ...deliveryBranchesBasis(connection.deliveryBranches),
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
      deliveryBranches: [...connection.deliveryBranches],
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
  const commits = await commitRefs(db, actor, issue);
  const events = await pullTimelines(db, actor.tenantId, current.links.filter(row => readable.get(row.connection.id) === true).map(row => row.link.pullRequestId));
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
        confirmedAt: restricted ? null : link.lastObservedAt,
        events: restricted ? [] : events.get(link.pullRequestId) ?? [],
      } as CodePullLinkView;
    }),
    decisions,
    commits: commits.visible,
    restrictedCommits: commits.restricted,
    blockers: canReadAllActive ? await reviewBlockers(db, issue, current, contentHash, approvalCurrent) : ['CODE_REPOSITORY_READER_REQUIRED'],
    canManage: authorization.membership.role === 'manager',
    canReview: reviewerQualified && canReadAllActive,
    reviewApproved: canReadAllHistory && approvalCurrent,
    acceptanceRecorded: canReadAllHistory && acceptanceRecorded,
    asOf: now(),
  };
}

/**
 * Commits naming the item, newest first. Only repositories the viewer reads through an enabled connection of the
 * item's project show theirs; PR merge commits are left out, since the PR already stands for them.
 */
async function commitRefs(db: Database, actor: Actor, issue: Issue): Promise<{ visible: CodeCommitRefView[]; restricted: number }> {
  const rows = await db.select({ ref: codeCommitRefs, repository: codeRepositories.name }).from(codeCommitRefs)
    .innerJoin(codeRepositories, and(eq(codeRepositories.tenantId, codeCommitRefs.tenantId), eq(codeRepositories.id, codeCommitRefs.repositoryId)))
    .where(and(
      eq(codeCommitRefs.tenantId, issue.tenantId),
      eq(codeCommitRefs.issueId, issue.id),
      sql`not exists (select 1 from code_pull_requests pull where pull.tenant_id = ${codeCommitRefs.tenantId}
        and pull.repository_id = ${codeCommitRefs.repositoryId} and pull.merge_commit_sha = ${codeCommitRefs.sha})`,
    ))
    .orderBy(sql`${codeCommitRefs.committedAt} desc nulls last`, desc(codeCommitRefs.createdAt))
    .limit(maxCommitRefs);
  if (rows.length === 0) return { visible: [], restricted: 0 };
  const connections = await db.select({ repositoryId: codeConnections.repositoryId, readerIds: codeConnections.readerIds }).from(codeConnections)
    .where(and(eq(codeConnections.tenantId, issue.tenantId), eq(codeConnections.projectId, issue.projectId), eq(codeConnections.enabled, true)));
  const member = await currentProjectMember(db, actor, issue.projectId);
  const readable = new Set(member ? connections.filter(row => row.readerIds.includes(actor.personId)).map(row => row.repositoryId) : []);
  const visible = rows.filter(row => readable.has(row.ref.repositoryId)).map(({ ref, repository }) => ({
    id: ref.id, repository, sha: ref.sha, branch: ref.branch, summary: ref.summary, url: ref.url,
    author: ref.authorLogin ?? ref.authorName, authorPersonId: ref.authorPersonId, committedAt: ref.committedAt,
  }));
  return { visible, restricted: rows.length - visible.length };
}

/**
 * PRs merged since `since` into the repositories the project reads through an enabled connection, newest first. As
 * with commits, a PR's title, branch and author show only to an explicit reader of one of its repository's connections
 * who is a current member of the project; the rest are only counted (ADR 0002 §6).
 */
export async function recentMergedPulls(
  runtime: Runtime, actor: Actor, projectId: string, since: string, limit = 20,
): Promise<{ items: ProjectOverviewPull[]; restricted: number }> {
  const db = moduleReadDatabase(runtime);
  const connections = await db.select({ repositoryId: codeConnections.repositoryId, readerIds: codeConnections.readerIds }).from(codeConnections)
    .where(and(eq(codeConnections.tenantId, actor.tenantId), eq(codeConnections.projectId, projectId), eq(codeConnections.enabled, true)));
  if (connections.length === 0) return { items: [], restricted: 0 };
  const repositoryIds = [...new Set(connections.map(row => row.repositoryId))];
  const member = await currentProjectMember(db, actor, projectId);
  const readable = new Set(member ? connections.filter(row => row.readerIds.includes(actor.personId)).map(row => row.repositoryId) : []);
  const rows = await db.select({ pull: codePullRequests, repository: codeRepositories.name }).from(codePullRequests)
    .innerJoin(codeRepositories, and(eq(codeRepositories.tenantId, codePullRequests.tenantId), eq(codeRepositories.id, codePullRequests.repositoryId)))
    .where(and(
      eq(codePullRequests.tenantId, actor.tenantId),
      inArray(codePullRequests.repositoryId, repositoryIds),
      eq(codePullRequests.state, 'merged'),
      sql`${codePullRequests.mergedAt} >= ${since}::timestamptz`,
    ))
    .orderBy(desc(codePullRequests.mergedAt), desc(codePullRequests.id));
  const visible = rows.filter(row => readable.has(row.pull.repositoryId));
  return {
    items: visible.slice(0, limit).map(({ pull, repository }) => ({
      id: pull.id, repository, number: pull.number, title: pull.title, url: pull.url, author: pull.authorLogin, mergedAt: pull.mergedAt!,
    })),
    restricted: rows.length - visible.length,
  };
}

/** Each PR's timeline, oldest first, keeping its latest `maxTimelineEvents` steps. */
async function pullTimelines(db: Database, tenantId: string, pullRequestIds: readonly string[]): Promise<Map<string, CodePullEventView[]>> {
  const timelines = new Map<string, CodePullEventView[]>();
  if (pullRequestIds.length === 0) return timelines;
  const rows = await db.select().from(codePullEvents)
    .where(and(eq(codePullEvents.tenantId, tenantId), inArray(codePullEvents.pullRequestId, [...new Set(pullRequestIds)])))
    .orderBy(asc(codePullEvents.occurredAt), asc(codePullEvents.createdAt), asc(codePullEvents.id));
  for (const row of rows) {
    const timeline = timelines.get(row.pullRequestId) ?? [];
    timeline.push({
      id: row.id, kind: row.kind, occurredAt: row.occurredAt, actor: row.actorLogin, actorPersonId: row.actorPersonId,
      sha: row.sha, detail: row.detail, source: row.source,
    });
    timelines.set(row.pullRequestId, timeline);
  }
  for (const [id, timeline] of timelines) timelines.set(id, timeline.slice(-maxTimelineEvents));
  return timelines;
}

/**
 * Why the stored evidence of one active link does not show its PR delivered: the connection is off, the last read
 * failed or a refresh is pending, the connection policy changed since, the PR is not merged, it went into a branch
 * that is not a delivery branch, or a required check is unknown or did not pass on its head. Empty when delivered.
 */
function linkDeliveryBlockers(link: Link, connection: Connection, observation: Observation | null): string[] {
  const blockers: string[] = [];
  if (!connection.enabled) blockers.push('CODE_CONNECTION_DISABLED');
  if (link.lastError) blockers.push('CODE_PLATFORM_REQUEST_FAILED');
  if (!observation || link.observationGeneration !== link.refreshGeneration) {
    blockers.push('CODE_EVIDENCE_REFRESH_REQUIRED');
    return blockers;
  }
  if (observation.connectionVersion !== connection.rowVersion) blockers.push('CODE_CONNECTION_POLICY_CHANGED');
  if (observation.snapshot.state !== 'merged') blockers.push('CODE_PULL_NOT_MERGED');
  if (!deliveryBranchMatches(connection.deliveryBranches, observation.snapshot.targetBranch)) blockers.push('CODE_TARGET_BRANCH_MISMATCH');
  if (connection.requiredChecks.length > 0 && !observation.snapshot.checksComplete) blockers.push('CODE_REQUIRED_CHECKS_UNKNOWN');
  for (const required of connection.requiredChecks) {
    const matching = observation.snapshot.checks.find(check => check.name === required.name && check.publisher === required.publisher && check.sha === observation.snapshot.headSha);
    if (!matching || matching.state !== 'success') blockers.push('CODE_REQUIRED_CHECKS_UNSATISFIED');
  }
  return blockers;
}

/** One active link as delivery sees it: the PR's evidence, and why it does not count as delivered (empty when it does). */
export type CodeDeliveryLink = {
  connection: Pick<Connection, 'id' | 'name' | 'projectId' | 'readerIds'>;
  number: number; title: string | null; url: string | null; mergedAt: string | null;
  blockers: string[];
};

/**
 * The work item's active PR links judged on the evidence stored now, as the completion gate judges code evidence
 * (merged into a delivery branch, required checks passed on the head, fresh under the current policy) but without
 * the technical review. Computed on every call, so a failed check or a pending refresh shows at once.
 */
export async function codeDelivery(db: Database, tenantId: string, issueId: string): Promise<CodeDeliveryLink[]> {
  const rows = await db.select({ link: codePullLinks, connection: codeConnections, observation: codeObservations }).from(codePullLinks)
    .innerJoin(codeConnections, and(eq(codeConnections.tenantId, codePullLinks.tenantId), eq(codeConnections.id, codePullLinks.connectionId)))
    .leftJoin(codeObservations, currentObservation)
    .where(and(eq(codePullLinks.tenantId, tenantId), eq(codePullLinks.issueId, issueId), eq(codePullLinks.active, true)))
    .orderBy(asc(codePullLinks.linkedAt), asc(codePullLinks.id))
    .limit(maxLinks);
  return rows.map(({ link, connection, observation }) => ({
    connection: { id: connection.id, name: connection.name, projectId: connection.projectId, readerIds: connection.readerIds },
    number: link.number,
    title: observation?.snapshot.title ?? null,
    url: observation?.snapshot.url ?? null,
    mergedAt: observation?.snapshot.mergedAt ?? null,
    blockers: linkDeliveryBlockers(link, connection, observation),
  }));
}

/** Whether `actor` reads the connection's repository: an explicit reader who is still a current member of its project. */
export async function readsCodeConnection(db: Database, actor: Actor, connection: Pick<Connection, 'projectId' | 'readerIds'>): Promise<boolean> {
  return connection.readerIds.includes(actor.personId) && await currentProjectMember(db, actor, connection.projectId);
}

async function reviewBlockers(db: Database, issue: Issue, state: ReviewState, contentHash: string | null, approvalCurrent?: boolean): Promise<string[]> {
  const blockers: string[] = [];
  const active = activeState(state);
  if (active.length === 0) return blockers;
  for (const { link, connection, observation } of active) blockers.push(...linkDeliveryBlockers(link, connection, observation));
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
    if (!deliveryBranchMatches(connection.deliveryBranches, snapshot.targetBranch)) {
      throw new DomainError(409, 'CODE_TARGET_BRANCH_MISMATCH', `拉取请求合并进了 ${snapshot.targetBranch}，不在连接的交付分支中`);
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
  return tenantTransaction(runtime, actor, 'work', 'work.code_review.refresh.prepare', async tx => {
    const issue = await lockIssue(tx, actor.tenantId, issueId);
    await work.requireWritableProject(actor, issue.projectId, false, tx);
    if (issue.rowVersion !== version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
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
        access: await connectionAccess(tx, connection),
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
  source: PullEventSource,
): Promise<void> {
  const outcome = await tenantTransaction(runtime, actor, 'work', 'work.code_review.refresh.record', async tx => {
    const issue = await lockIssue(tx, actor.tenantId, issueId);
    await work.requireWritableProject(actor, issue.projectId, false, tx);
    if (issue.rowVersion !== version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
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
        let repository = await repositoryById(tx, actor.tenantId, connection.repositoryId);
        try {
          // GitLab evidence names the project, not its path, so only its id is taken from there.
          repository = await adoptRepositoryIdentity(tx, repository, {
            externalId: result.value.repository.id,
            name: connection.provider === 'gitlab' ? null : result.value.repository.name,
            url: result.value.repository.url,
            defaultBranch: result.value.repository.defaultBranch,
          });
        } catch (error) {
          if (!(error instanceof DomainError)) throw error;
          failed = true;
          await tx.update(codePullLinks).set({ lastError: error.message }).where(and(
            eq(codePullLinks.tenantId, actor.tenantId),
            eq(codePullLinks.id, link.id),
          ));
          continue;
        }
        await recordPullRequest(tx, repository, connection, pullSummaryOf(result.value), source, result.value);
        const observedAt = now();
        const contentHash = digest(result.value);
        const [latest] = await tx.select({ contentHash: codeObservations.contentHash, connectionVersion: codeObservations.connectionVersion })
          .from(codeObservations)
          .where(and(eq(codeObservations.tenantId, actor.tenantId), eq(codeObservations.linkId, link.id)))
          .orderBy(desc(codeObservations.generation))
          .limit(1);
        if (latest?.contentHash !== contentHash || latest.connectionVersion !== connection.rowVersion) {
          await tx.insert(codeObservations).values({
            id: randomUUID(),
            tenantId: actor.tenantId,
            linkId: link.id,
            generation: capture.generation,
            connectionVersion: connection.rowVersion,
            snapshot: result.value,
            contentHash,
            observedAt,
            observedBy: actor.personId,
          });
        }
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
  const authorization = await work.requireProject(actor, projectId);
  const member = await currentProjectMember(db, actor, projectId);
  const connections = await db.select().from(codeConnections).where(and(
    eq(codeConnections.tenantId, actor.tenantId),
    eq(codeConnections.projectId, projectId),
  )).orderBy(asc(codeConnections.name), asc(codeConnections.id));
  const visible = authorization.membership.role === 'manager'
    ? connections
    : member ? connections.filter(connection => connection.readerIds.includes(actor.personId)) : [];
  const instances = authorization.membership.role === 'manager'
    ? await db.select().from(codePlatformInstances).where(and(
      eq(codePlatformInstances.tenantId, actor.tenantId),
      eq(codePlatformInstances.enabled, true),
    )).orderBy(asc(codePlatformInstances.name), asc(codePlatformInstances.id))
    : [];
  const mayConnectAny = instances.length > 0 && await mayConnectOrganizationRepositories(work, actor, db);
  const assignments = instances.length === 0 ? [] : await db.select({ instanceId: codeRepositoryAssignments.instanceId, repository: codeRepositories.name })
    .from(codeRepositoryAssignments)
    .innerJoin(codeRepositories, and(eq(codeRepositories.tenantId, codeRepositoryAssignments.tenantId), eq(codeRepositories.id, codeRepositoryAssignments.repositoryId)))
    .where(and(eq(codeRepositoryAssignments.tenantId, actor.tenantId), eq(codeRepositoryAssignments.projectId, projectId)))
    .orderBy(asc(codeRepositories.name));
  return {
    providers: listCodePlatforms(),
    instances: instances.map(instance => instanceOption(instance, assignments.filter(row => row.instanceId === instance.id).map(row => row.repository), mayConnectAny)),
    connections: visible.map(connection => connectionView(connection, authorization.membership.role === 'manager')),
    credentialsReady: codePlatformEncryptionAvailable(),
  };
}

/**
 * Repositories the instance's shared organization token sees, for a project manager holding `code.repository.connect`
 * to pick one to connect, each marked with whether it is already assigned to or connected in this project.
 */
export async function listProjectCodeRepositories(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  projectId: string,
  instanceId: string,
  search: string,
): Promise<CodeProjectRepositoryList> {
  const db = moduleReadDatabase(runtime);
  const authorization = await work.requireProject(actor, projectId);
  if (authorization.membership.role !== 'manager') throw new DomainError(403, 'PROJECT_MANAGER_REQUIRED', '只有项目管理员可以选择要连接的仓库');
  if (!await mayConnectOrganizationRepositories(work, actor, db)) {
    throw new DomainError(403, 'CODE_REPOSITORY_CONNECT_FORBIDDEN', '你的角色没有“连接组织仓库”能力，只能连接组织管理员分配给本项目的仓库');
  }
  const [instance] = await db.select().from(codePlatformInstances)
    .where(and(eq(codePlatformInstances.tenantId, actor.tenantId), eq(codePlatformInstances.id, instanceId)));
  if (!instance?.enabled) throw new DomainError(409, 'CODE_PLATFORM_INSTANCE_DISABLED', '代码平台实例不存在或已被组织管理员停用');
  if (!sharesCredential(instance)) throw new DomainError(409, 'CODE_PLATFORM_TOKEN_NOT_SHARED', '该代码平台实例未共享组织令牌，无法列出组织仓库');
  let page: Awaited<ReturnType<ReturnType<typeof getCodePlatform>['listRepositories']>>;
  try {
    page = await getCodePlatform(instance.provider).listRepositories({
      instanceUrl: instance.instanceUrl, repository: '', token: decryptCodePlatformCredential(instance.credentialEncrypted!),
    }, search.trim().slice(0, 200));
  } catch (error) {
    throw error instanceof DomainError ? error : externalFailure();
  }
  const [assigned, connected] = await Promise.all([
    db.select({ name: codeRepositories.name, externalId: codeRepositories.externalId }).from(codeRepositoryAssignments)
      .innerJoin(codeRepositories, and(eq(codeRepositories.tenantId, codeRepositoryAssignments.tenantId), eq(codeRepositories.id, codeRepositoryAssignments.repositoryId)))
      .where(and(eq(codeRepositoryAssignments.tenantId, actor.tenantId), eq(codeRepositoryAssignments.projectId, projectId), eq(codeRepositoryAssignments.instanceId, instanceId))),
    db.select({ name: codeRepositories.name, externalId: codeRepositories.externalId }).from(codeConnections)
      .innerJoin(codeRepositories, and(eq(codeRepositories.tenantId, codeConnections.tenantId), eq(codeRepositories.id, codeConnections.repositoryId)))
      .where(and(eq(codeConnections.tenantId, actor.tenantId), eq(codeConnections.projectId, projectId), eq(codeConnections.instanceId, instanceId))),
  ]);
  // A listed repository matches a stored row by platform id once known, otherwise by name.
  const keys = (rows: Array<{ name: string; externalId: string | null }>) => new Set(rows.flatMap(row => [
    `name:${row.name.toLowerCase()}`, ...(row.externalId ? [`id:${row.externalId}`] : []),
  ]));
  const assignedKeys = keys(assigned);
  const connectedKeys = keys(connected);
  const holds = (set: Set<string>, repository: { id: string; name: string }) => set.has(`id:${repository.id}`) || set.has(`name:${repository.name.toLowerCase()}`);
  return {
    complete: page.complete,
    repositories: page.repositories.map(repository => ({
      ...repository, assigned: holds(assignedKeys, repository), connected: holds(connectedKeys, repository),
    })),
  };
}

const CANDIDATE_PULLS = 3;
/**
 * Checks reported on the repository's most recent PRs, for a project manager to pick the ones to require instead of
 * typing names and publisher identities. Reads with the token the connection uses or will use.
 */
export async function listCodeCheckCandidates(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  projectId: string,
  input: CodeCheckCandidatesInput,
): Promise<CodeCheckCandidateList> {
  const parsed = codeCheckCandidatesSchema.parse(input);
  const db = moduleReadDatabase(runtime);
  const authorization = await work.requireProject(actor, projectId);
  if (authorization.membership.role !== 'manager') throw new DomainError(403, 'PROJECT_MANAGER_REQUIRED', '只有项目管理员可以配置检查');
  let provider: Connection['provider'];
  let access: CodePlatformAccess;
  if ('connectionId' in parsed) {
    const [connection] = await db.select().from(codeConnections).where(and(
      eq(codeConnections.tenantId, actor.tenantId), eq(codeConnections.id, parsed.connectionId), eq(codeConnections.projectId, projectId),
    ));
    if (!connection) throw new DomainError(404, 'CODE_CONNECTION_NOT_FOUND', '代码连接不存在');
    provider = connection.provider;
    access = await connectionAccess(db, connection);
  } else {
    const [instance] = await db.select().from(codePlatformInstances)
      .where(and(eq(codePlatformInstances.tenantId, actor.tenantId), eq(codePlatformInstances.id, parsed.instanceId)));
    if (!instance?.enabled) throw new DomainError(409, 'CODE_PLATFORM_INSTANCE_DISABLED', '代码平台实例不存在或已被组织管理员停用');
    provider = instance.provider;
    let token = parsed.token;
    if (!token) {
      // The organization token reads what it would read for the connection: an assigned repository, or any with the capability.
      if (!sharesCredential(instance)) throw new DomainError(400, 'CODE_CONNECTION_TOKEN_REQUIRED', '该代码平台实例未共享组织令牌，请先填写访问令牌');
      const known = await existingRepositoryNamed(db, actor.tenantId, instance.id, parsed.repository);
      const assigned = known ? await projectAssignment(db, actor.tenantId, projectId, known.id) : null;
      if (!assigned && !await mayConnectOrganizationRepositories(work, actor, db)) {
        throw new DomainError(403, 'CODE_REPOSITORY_NOT_ASSIGNED', '组织管理员未把该仓库分配给本项目，不能使用组织令牌读取；请提供项目自己的访问令牌');
      }
      token = decryptCodePlatformCredential(instance.credentialEncrypted!);
    }
    access = { instanceUrl: instance.instanceUrl, repository: parsed.repository, token };
  }
  const plugin = getCodePlatform(provider);
  let numbers: number[];
  try {
    numbers = await plugin.listRecentPullNumbers(access, CANDIDATE_PULLS);
  } catch (error) {
    throw error instanceof DomainError ? error : externalFailure();
  }
  const read = await Promise.allSettled(numbers.map(number => plugin.readPullRequest(access, number)));
  const checks = new Map<string, CodeCheckCandidate>();
  const unattributed = new Set<string>();
  read.forEach((result, index) => {
    if (result.status !== 'fulfilled') return;
    for (const check of result.value.checks) {
      if (!check.publisher) { unattributed.add(check.name); continue; }
      const key = `${check.name}\u0000${check.publisher}`;
      // Newest PR first: the first sighting is the latest.
      if (!checks.has(key)) {
        checks.set(key, {
          name: check.name, publisher: check.publisher, source: checkPublisherSource(provider, check.publisher),
          state: check.state, seenAt: check.updatedAt, pullNumber: numbers[index]!,
        });
      }
    }
  });
  if (numbers.length > 0 && read.every(result => result.status === 'rejected')) {
    const failure = (read[0] as PromiseRejectedResult).reason;
    throw failure instanceof DomainError ? failure : externalFailure();
  }
  for (const check of checks.values()) unattributed.delete(check.name);
  return {
    checks: [...checks.values()].sort((left, right) => left.name.localeCompare(right.name) || left.publisher.localeCompare(right.publisher)),
    pullNumbers: numbers,
    unattributed: [...unattributed].sort(),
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
  const selfAssigned = parsed.token ? false : await organizationRepositoryToSelfAssign(runtime, work, actor, projectId, parsed.instanceId, parsed.repository);
  return tenantTransaction(runtime, actor, 'work', 'work.code_connection.create', async tx => {
    await work.requireWritableProject(actor, projectId, true, tx);
    const readerIds = await validateReaderIds(tx, actor, projectId, parsed.readerIds, true);
    const [instance] = await tx.select().from(codePlatformInstances).where(and(
      eq(codePlatformInstances.tenantId, actor.tenantId),
      eq(codePlatformInstances.id, parsed.instanceId),
    )).for('share');
    if (!instance?.enabled) throw new DomainError(409, 'CODE_PLATFORM_INSTANCE_DISABLED', '代码平台实例不存在或已被组织管理员停用');
    if (!parsed.token && !(instance.shareCredential && instance.credentialEncrypted)) {
      throw new DomainError(400, 'CODE_CONNECTION_TOKEN_REQUIRED', '该代码平台实例未共享组织令牌，请提供访问令牌');
    }
    getCodePlatform(instance.provider);
    const repository = await repositoryNamed(tx, actor.tenantId, instance.id, parsed.repository);
    if (!parsed.token && !await projectAssignment(tx, actor.tenantId, projectId, repository.id)) {
      // Unassigned: only a manager allowed to connect organization repositories, for a repository the token was just seen to read.
      if (!selfAssigned || !await mayConnectOrganizationRepositories(work, actor, tx)) {
        await assertRepositoryAssigned(tx, actor.tenantId, projectId, repository.id);
      } else {
        await tx.insert(codeRepositoryAssignments).values({
          tenantId: actor.tenantId, instanceId: instance.id, repositoryId: repository.id, repository: repository.name, projectId, createdBy: actor.personId,
        }).onConflictDoNothing();
        await tx.insert(auditEvents).values({
          tenantId: actor.tenantId, actorId: actor.personId, action: 'code_repository.assignments_changed', entityId: instance.id,
          details: { repository: repository.name, repositoryId: repository.id, addedProjectIds: [projectId], removedProjectIds: [], selfService: true },
        });
      }
    }
    const [connection] = await tx.insert(codeConnections).values({
      id: randomUUID(),
      tenantId: actor.tenantId,
      projectId,
      instanceId: instance.id,
      repositoryId: repository.id,
      provider: instance.provider,
      name: parsed.name,
      instanceUrl: normalizeCodeInstanceUrl(instance.instanceUrl),
      repository: parsed.repository,
      credentialEncrypted: parsed.token ? encryptCodePlatformCredential(parsed.token) : '',
      readerIds,
      deliveryBranches: normalizeDeliveryBranches(parsed.deliveryBranches),
      requiredChecks: sortedChecks(parsed.requiredChecks),
      checksExemptionReason: parsed.checksExemptionReason,
      enabled: parsed.enabled,
      createdBy: actor.personId,
    }).returning();
    if (!connection) throw new DomainError(500, 'CODE_CONNECTION_CREATE_FAILED', '无法保存代码连接');
    await tx.insert(auditEvents).values({
      tenantId: actor.tenantId, actorId: actor.personId, action: 'code_connection.created', entityId: connection.id,
      details: { projectId, instanceId: instance.id, provider: connection.provider, repository: connection.repository, readerIds, sharedCredential: !parsed.token },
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
  return tenantTransaction(runtime, actor, 'work', 'work.code_connection.update', async tx => {
    await work.requireWritableProject(actor, projectId, true, tx);
    const connection = await lockConnection(tx, actor.tenantId, connectionId);
    if (connection.projectId !== projectId) throw new DomainError(409, 'CODE_CONNECTION_CHANGED', '代码连接所属项目已变化，请刷新后重试');
    if (connection.rowVersion !== parsed.version) throw new DomainError(409, 'CODE_CONNECTION_VERSION_CONFLICT', '代码连接已被其他操作更新，请刷新后重试');
    const readerIds = await validateReaderIds(tx, actor, connection.projectId, parsed.readerIds, false);
    const requiredChecks = sortedChecks(parsed.requiredChecks);
    const deliveryBranches = normalizeDeliveryBranches(parsed.deliveryBranches);
    if (!parsed.token && connection.name === parsed.name && stableJson(connection.deliveryBranches) === stableJson(deliveryBranches)
      && connection.checksExemptionReason === parsed.checksExemptionReason && connection.enabled === parsed.enabled
      && stableJson(connection.readerIds) === stableJson(readerIds)
      && stableJson(connection.requiredChecks) === stableJson(requiredChecks)) {
      return connectionView(connection, true);
    }
    const [updated] = await tx.update(codeConnections).set({
      name: parsed.name,
      readerIds,
      deliveryBranches,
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
      details: { projectId: updated.projectId, readerIds, enabled: updated.enabled, deliveryBranches: updated.deliveryBranches },
    });
    return connectionView(updated, true);
  });
}

export async function checkCodeConnection(runtime: Runtime, work: WorkService, actor: Actor, connectionId: string, raw: unknown): Promise<CodeConnectionView> {
  const { version } = codeVersionSchema.parse(raw);
  return withTenantInvocation(runtime, actor, 'work', 'work.code_connection.check', async () => {
    const projectId = await connectionProjectId(moduleReadDatabase(runtime), actor.tenantId, connectionId);
    const prepared = await tenantTransaction(runtime, actor, 'work', 'work.code_connection.check.prepare', async tx => {
      await work.requireWritableProject(actor, projectId, true, tx);
      const connection = await lockConnection(tx, actor.tenantId, connectionId);
      if (connection.projectId !== projectId) throw new DomainError(409, 'CODE_CONNECTION_CHANGED', '代码连接所属项目已变化，请刷新后重试');
      await assertConnectionReader(tx, actor, connection);
      if (connection.rowVersion !== version) throw new DomainError(409, 'CODE_CONNECTION_VERSION_CONFLICT', '代码连接已被其他操作更新，请刷新后重试');
      if (!connection.enabled) throw new DomainError(409, 'CODE_CONNECTION_DISABLED', '代码连接已停用，不能检查');
      return {
        provider: connection.provider,
        access: await connectionAccess(tx, connection),
      };
    });
    let repositoryInfo: Connection['repositoryInfo'];
    try {
      repositoryInfo = await getCodePlatform(prepared.provider).inspectRepository(prepared.access);
    } catch {
      const failed = await tenantTransaction(runtime, actor, 'work', 'work.code_connection.check.failed', async tx => {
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
    return tenantTransaction(runtime, actor, 'work', 'work.code_connection.check.record', async tx => {
      await work.requireWritableProject(actor, projectId, true, tx);
      const connection = await lockConnection(tx, actor.tenantId, connectionId);
      if (connection.projectId !== projectId) throw new DomainError(409, 'CODE_CONNECTION_CHANGED', '代码连接所属项目已变化，请刷新后重试');
      await assertConnectionReader(tx, actor, connection);
      if (connection.rowVersion !== version || !connection.enabled) {
        throw new DomainError(409, 'CODE_CONNECTION_CHANGED', '代码连接已变化，不能保存旧配置的检查结果');
      }
      if (repositoryInfo) {
        await adoptRepositoryIdentity(tx, await repositoryById(tx, actor.tenantId, connection.repositoryId), {
          externalId: repositoryInfo.id,
          name: connection.provider === 'gitlab' ? null : repositoryInfo.name,
          url: repositoryInfo.url,
          defaultBranch: repositoryInfo.defaultBranch,
        });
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
        deliveryBranches: reference.deliveryBranches ?? (reference.targetBranch ? [reference.targetBranch] : []),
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
  const result = await tenantTransaction(runtime, actor, 'work', 'work.code_review.link', async tx => {
    const issue = await lockIssue(tx, actor.tenantId, issueId);
    await work.requireWritableProject(actor, issue.projectId, true, tx);
    assertIssueNotFrozen(issue);
    if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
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
    const pull = await pullRequestFor(tx, actor.tenantId, connection.repositoryId, parsed.number);
    await tx.insert(codePullLinks).values({
      id: randomUUID(), tenantId: actor.tenantId, issueId: issue.id, connectionId: connection.id, pullRequestId: pull.id,
      number: parsed.number, linkedBy: actor.personId,
    });
    const [updated] = await tx.update(issues).set({ rowVersion: sql`${issues.rowVersion} + 1`, updatedAt: now() }).where(and(
      eq(issues.tenantId, actor.tenantId), eq(issues.id, issue.id), eq(issues.rowVersion, parsed.version),
    )).returning();
    if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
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
  const result = await tenantTransaction(runtime, actor, 'work', 'work.code_review.unlink', async tx => {
    const issue = await lockIssue(tx, actor.tenantId, issueId);
    await work.requireWritableProject(actor, issue.projectId, true, tx);
    assertIssueNotFrozen(issue);
    if (issue.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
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
    if (!updated) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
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

/** `source` records whether a webhook prompted the read, for the PR timeline. */
export async function refreshCodeReview(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  issueId: string,
  raw: unknown,
  source: PullEventSource = 'refresh',
): Promise<IssueCodeReviewView> {
  const { version } = codeVersionSchema.parse(raw);
  return withTenantInvocation(runtime, actor, 'work', 'work.code_review.refresh', async () => {
    const { issue, prepared } = await prepareRefresh(runtime, work, actor, issueId, version);
    const results = await readPreparedPulls(prepared);
    await applyRefresh(runtime, work, actor, issueId, version, prepared, results, source);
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
  return withTenantInvocation(runtime, actor, 'work', 'work.code_review.decide', async () => {
    await refreshCodeReview(runtime, work, actor, issueId, { version: parsed.version });
    const issue = await tenantTransaction(runtime, actor, 'work', 'work.code_review.decision.record', async tx => {
      const locked = await lockIssue(tx, actor.tenantId, issueId);
      await work.requireWritableProject(actor, locked.projectId, false, tx);
      assertIssueNotFrozen(locked);
      if (locked.rowVersion !== parsed.version) throw new DomainError(409, 'ISSUE_VERSION_CONFLICT', '工作项已被其他操作更新，请刷新后重试');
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
/** The code gate on completing `issue` as `actor`; returns the evidence hash the acceptance is about. */
async function assertCodeCompletionAllowed(
  tx: ModuleTransaction, actor: Actor, issue: Issue, state: Awaited<ReturnType<typeof reviewState>>, active: ReturnType<typeof activeState>,
): Promise<string> {
  if (issue.workflow.preset !== 'strict') throw new DomainError(409, 'CODE_REVIEW_STRICT_WORKFLOW_REQUIRED', '关联代码的工作项必须使用严格流程');
  if (issue.acceptorId !== actor.personId) throw new DomainError(403, 'DESIGNATED_ACCEPTOR_REQUIRED', '关联代码工作项只能由当前指定验收人完成');
  await currentProjectDuty(tx, actor, issue.projectId, 'acceptor');
  for (const { connection } of active) await assertConnectionReader(tx, actor, connection);
  assertCompletionEvidence(state);
  const contentHash = reviewContentHash(state);
  const latest = latestCurrentTechnicalDecision(issue, state.decisions, contentHash);
  if (!contentHash || latest?.kind !== 'approved') {
    throw new DomainError(409, 'CODE_TECHNICAL_REVIEW_REQUIRED', '必须存在匹配当前代码证据和策略的技术审核通过结论');
  }
  if (!await technicalDecisionStillQualified(tx, issue, state, latest)) {
    throw new DomainError(409, 'CODE_TECHNICAL_REVIEWER_REVOKED', '技术审核人已不再是当前指定、能担任该角色且有仓库读取权限的审核人');
  }
  return contentHash;
}

/**
 * Whether completing `issue` as `actor` passes the code gate on the evidence stored now, without locking or recording
 * anything. `required` is false when no code is linked; completing still refreshes the evidence first.
 */
export async function codeCompletionCheck(
  tx: ModuleTransaction, actor: Actor, issue: Issue,
): Promise<{ required: boolean; reason: string | null; code: string | null }> {
  const state = await reviewState(tx, actor.tenantId, issue.id);
  const active = activeState(state);
  if (active.length === 0) return { required: false, reason: null, code: null };
  try {
    await assertCodeCompletionAllowed(tx, actor, issue, state, active);
    return { required: true, reason: null, code: null };
  } catch (error) {
    if (error instanceof DomainError) return { required: true, reason: error.message, code: error.code };
    throw error;
  }
}

export async function enforceCodeCompletion(
  tx: ModuleTransaction,
  actor: Actor,
  issue: Issue,
): Promise<boolean> {
  await lockActiveReviewRows(tx, actor.tenantId, issue.id);
  const state = await reviewState(tx, actor.tenantId, issue.id);
  const active = activeState(state);
  if (active.length === 0) return false;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`code-review:${actor.tenantId}:${issue.id}`}, 0))`);
  const contentHash = await assertCodeCompletionAllowed(tx, actor, issue, state, active);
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
