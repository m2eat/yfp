import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  accessRoles,
  auditEvents,
  closeRuntime,
  codeCommitRefs,
  codeConnections,
  codeObservations,
  codePlatformInstances,
  codePullEvents,
  codePullLinks,
  codePullRequests,
  codeRepositories,
  codeRepositoryAssignments,
  codeReviewDecisions,
  codeWebhookDeliveries,
  createRuntime,
  domainEvents,
  encryptCodePlatformCredential,
  issues,
  memberships,
  notificationDeliveries,
  notifications,
  people,
  personCodeAccounts,
  projects,
  roleGrants,
  teams,
  tenants,
  type Runtime,
} from '@yfp/database';
import { checkPublisherSource, deliveryBranchMatches, gitLabPipelineCheck, normalizeDeliveryBranches, type Actor } from '@yfp/contracts';
import { WorkService } from '../src/work.js';
import { CodeWebhookService, eventRepository, mentionedIssueKeys, normalizeCodeEvent, pushedCommits, verifyCodeWebhook } from '../src/code-webhooks.js';
import { CodeRepositorySync, pullEvents } from '../src/code-repositories.js';
import { CodePlatformInstanceService } from '../src/code-platform-instances.js';
import { AccessService } from '../src/access.js';
import { NotificationService } from '../src/notifications.js';
import { DomainEventDispatcher } from '../src/domain-events.js';
import { RetentionService } from '../src/retention.js';
import { createWorkNotificationSourceOwner } from '../src/notification-source-owners.js';
import { clearTestModuleState } from './module-fixtures.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { workScenarioDefaults } from '@yfp/contracts';

/** These tests exercise strict arrangement; new projects default to simple collaboration. */
const strictScenario = { ...workScenarioDefaults('strict'), version: 1 };

const shaA = 'a'.repeat(40);
const shaB = 'b'.repeat(40);
const baseSha = 'c'.repeat(40);

class GitHubReviewProtocol {
  private readonly server: Server;
  private firstPullGate: Promise<void> | null = null;
  private releaseFirstPull: (() => void) | null = null;
  private firstPullStarted: Promise<void> | null = null;
  private signalFirstPull: (() => void) | null = null;
  private pullRequestCount = 0;
  private secondPullStarted: Promise<void> | null = null;
  private signalSecondPull: (() => void) | null = null;
  headSha = shaA;
  merged = false;
  checkConclusion: 'success' | 'failure' = 'success';
  lastAuthorization: string | null = null;
  /** The repository's current name; requests under any other name get 404, as after a rename without redirects. */
  repositoryName = 'acme/repo';
  title = 'Provider-backed review fixture';
  reviews: unknown[] = [];
  /** The repository's PR list, newest first; PRs other than 7 are not served, as if they could not be read. */
  pullList: unknown[] = [{ number: 7 }, { number: 9 }];
  url = '';

  constructor() {
    this.server = createServer((request, response) => {
      this.lastAuthorization = request.headers.authorization ?? null;
      void this.handle(request.url ?? '/', response).catch(() => {
        response.statusCode = 500;
        response.end(JSON.stringify({ error: 'fixture failure' }));
      });
    });
  }

  async start(): Promise<void> {
    const settled = Promise.withResolvers<void>();
    const reject = (error: Error) => settled.reject(error);
    this.server.once('error', reject);
    this.server.listen(0, '127.0.0.1', () => {
      this.server.off('error', reject);
      settled.resolve();
    });
    await settled.promise;
    const address = this.server.address();
    if (!address || typeof address === 'string') throw new Error('Loopback code protocol did not bind a TCP address');
    this.url = `http://127.0.0.1:${address.port}`;
  }

  async close(): Promise<void> {
    const settled = Promise.withResolvers<void>();
    this.server.close(error => error ? settled.reject(error) : settled.resolve());
    await settled.promise;
  }

  holdFirstPull(): void {
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    this.pullRequestCount = 0;
    this.secondPullStarted = second.promise;
    this.signalSecondPull = second.resolve;
    this.firstPullGate = gate.promise;
    this.releaseFirstPull = gate.resolve;
    this.firstPullStarted = started.promise;
    this.signalFirstPull = started.resolve;
  }

  async waitForHeldPull(): Promise<void> {
    if (!this.firstPullStarted) throw new Error('No held pull request is configured');
    await this.firstPullStarted;
  }

  async waitForSecondPull(): Promise<void> {
    if (!this.secondPullStarted) throw new Error('No concurrent pull request is configured');
    await this.secondPullStarted;
  }

  release(): void {
    this.releaseFirstPull?.();
    this.signalFirstPull?.();
    this.signalSecondPull?.();
    this.releaseFirstPull = null;
    this.signalFirstPull = null;
    this.firstPullGate = null;
    this.firstPullStarted = null;
    this.signalSecondPull = null;
    this.secondPullStarted = null;
  }

  private async handle(rawUrl: string, response: ServerResponse): Promise<void> {
    const url = new URL(rawUrl, this.url);
    const current = `/api/v3/repos/${this.repositoryName}`;
    if (url.pathname === '/api/v3/repositories/1') return this.json(response, {
      id: 1, full_name: this.repositoryName, html_url: `${this.url}/${this.repositoryName}`, default_branch: 'main',
    });
    if (url.pathname.startsWith('/api/v3/repos/')) {
      if (url.pathname !== current && !url.pathname.startsWith(`${current}/`)) {
        response.statusCode = 404;
        response.end(JSON.stringify({ message: 'Not Found' }));
        return;
      }
      url.pathname = `/api/v3/repos/acme/repo${url.pathname.slice(current.length)}`;
    }
    if (url.pathname === '/api/v3/user') return this.json(response, { login: 'org-bot' });
    if (url.pathname === '/api/v3/user/repos') return this.json(response, url.searchParams.get('page') === '1' ? [
      { id: 1, full_name: 'acme/repo', html_url: `${this.url}/acme/repo`, default_branch: 'main' },
      { id: 2, full_name: 'acme/other', html_url: `${this.url}/acme/other`, default_branch: 'main' },
      { id: 3, full_name: 'broken' },
    ] : []);
    if (url.pathname === '/api/v3/repos/acme/repo') return this.json(response, {
      id: 1, full_name: this.repositoryName, html_url: `${this.url}/${this.repositoryName}`, default_branch: 'main',
    });
    if (url.pathname === '/api/v3/repos/acme/repo/pulls') return this.json(response, this.pullList);
    if (url.pathname === '/api/v3/repos/acme/repo/pulls/7') {
      this.pullRequestCount += 1;
      if (this.pullRequestCount >= 2) {
        this.signalSecondPull?.();
        this.signalSecondPull = null;
      }
      const gate = this.firstPullGate;
      if (gate) {
        this.firstPullGate = null;
        this.signalFirstPull?.();
        this.signalFirstPull = null;
        await gate;
      }
      return this.json(response, {
        number: 7, html_url: `${this.url}/acme/repo/pull/7`, title: this.title, changed_files: 1,
        state: this.merged ? 'closed' : 'open', merged: this.merged, merged_at: this.merged ? '2026-11-02T00:00:00.000Z' : null,
        merge_commit_sha: this.merged ? this.headSha : null, user: { login: 'octo' }, draft: false,
        created_at: '2026-11-01T00:00:00.000Z', closed_at: this.merged ? '2026-11-02T00:00:00.000Z' : null,
        head: { sha: this.headSha, ref: 'feature/review' }, base: { sha: baseSha, ref: 'main' },
      });
    }
    if (url.pathname === '/api/v3/repos/acme/repo/pulls/7/files') {
      return this.json(response, [{ filename: 'src/review.ts', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1 @@\n+review' }]);
    }
    if (url.pathname === '/api/v3/repos/acme/repo/pulls/7/reviews') return this.json(response, this.reviews);
    if (url.pathname === `/api/v3/repos/acme/repo/commits/${this.headSha}/status`) return this.json(response, { sha: this.headSha });
    if (url.pathname === `/api/v3/repos/acme/repo/commits/${this.headSha}/statuses`) return this.json(response, []);
    if (url.pathname === `/api/v3/repos/acme/repo/commits/${this.headSha}/check-runs`) {
      return this.json(response, {
        check_runs: [{
          id: 1, name: 'verify', head_sha: this.headSha, status: 'completed', conclusion: this.checkConclusion,
          started_at: '2026-11-02T00:00:00.000Z', completed_at: '2026-11-02T00:01:00.000Z',
          details_url: `${this.url}/checks/1`, html_url: `${this.url}/checks/1`, app: { id: 9 },
        }],
      });
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ message: `No fixture response for ${url.pathname}` }));
  }

  private json(response: ServerResponse, value: unknown): void {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(value));
  }
}

type Fixture = {
  tenantId: string;
  projectId: string;
  instanceId: string;
  manager: Actor;
  reviewer: Actor;
  acceptor: Actor;
  readerWithoutDuty: Actor;
  nonReader: Actor;
};

let runtime: Runtime;
let work: WorkService;
let protocol: GitHubReviewProtocol;
const tenantIds = new Set<string>();
let savedKey: string | undefined;
let savedLoopback: string | undefined;

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Code review integration tests require migrated isolated /yfp_test');
  }
  savedKey = process.env.CODE_PLATFORM_ENCRYPTION_KEY;
  savedLoopback = process.env.CODE_PLATFORM_ALLOW_LOOPBACK;
  process.env.CODE_PLATFORM_ENCRYPTION_KEY = Buffer.alloc(32, 4).toString('base64url');
  process.env.CODE_PLATFORM_ALLOW_LOOPBACK = 'true';
  protocol = new GitHubReviewProtocol();
  await protocol.start();
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  work = new WorkService(runtime);
});

afterEach(async () => {
  protocol.release();
  protocol.headSha = shaA;
  protocol.repositoryName = 'acme/repo';
  protocol.title = 'Provider-backed review fixture';
  protocol.reviews = [];
  protocol.pullList = [{ number: 7 }, { number: 9 }];
  protocol.merged = false;
  protocol.checkConclusion = 'success';
  protocol.lastAuthorization = null;
  for (const tenantId of tenantIds) await runtime.db.transaction(async tx => {
    await clearTestModuleState(tx, tenantId);
    await tx.delete(codeReviewDecisions).where(eq(codeReviewDecisions.tenantId, tenantId));
    await tx.delete(codeObservations).where(eq(codeObservations.tenantId, tenantId));
    await tx.delete(codePullLinks).where(eq(codePullLinks.tenantId, tenantId));
    await tx.delete(codeCommitRefs).where(eq(codeCommitRefs.tenantId, tenantId));
    await tx.delete(codePullRequests).where(eq(codePullRequests.tenantId, tenantId));
    await tx.delete(codeWebhookDeliveries).where(eq(codeWebhookDeliveries.tenantId, tenantId));
    await tx.delete(personCodeAccounts).where(eq(personCodeAccounts.tenantId, tenantId));
    await tx.delete(notificationDeliveries).where(eq(notificationDeliveries.tenantId, tenantId));
    await tx.delete(notifications).where(eq(notifications.tenantId, tenantId));
    await tx.delete(codeConnections).where(eq(codeConnections.tenantId, tenantId));
    await tx.delete(codeRepositoryAssignments).where(eq(codeRepositoryAssignments.tenantId, tenantId));
    await tx.delete(codeRepositories).where(eq(codeRepositories.tenantId, tenantId));
    await tx.delete(codePlatformInstances).where(eq(codePlatformInstances.tenantId, tenantId));
    await tx.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
    await tx.delete(issues).where(eq(issues.tenantId, tenantId));
    await tx.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
    await tx.delete(accessRoles).where(eq(accessRoles.tenantId, tenantId));
    await tx.delete(memberships).where(eq(memberships.tenantId, tenantId));
    await tx.delete(projects).where(eq(projects.tenantId, tenantId));
    await tx.delete(people).where(eq(people.tenantId, tenantId));
    await tx.delete(teams).where(eq(teams.tenantId, tenantId));
    await tx.delete(tenants).where(eq(tenants.id, tenantId));
  });
  tenantIds.clear();
});

afterAll(async () => {
  if (runtime) await closeRuntime(runtime);
  await protocol.close();
  if (savedKey === undefined) delete process.env.CODE_PLATFORM_ENCRYPTION_KEY;
  else process.env.CODE_PLATFORM_ENCRYPTION_KEY = savedKey;
  if (savedLoopback === undefined) delete process.env.CODE_PLATFORM_ALLOW_LOOPBACK;
  else process.env.CODE_PLATFORM_ALLOW_LOOPBACK = savedLoopback;
});

async function fixture(): Promise<Fixture> {
  const tenantId = randomUUID();
  const teamId = randomUUID();
  const projectId = randomUUID();
  const manager: Actor = { tenantId, personId: randomUUID() };
  const reviewer: Actor = { tenantId, personId: randomUUID() };
  const acceptor: Actor = { tenantId, personId: randomUUID() };
  const readerWithoutDuty: Actor = { tenantId, personId: randomUUID() };
  const nonReader: Actor = { tenantId, personId: randomUUID() };
  tenantIds.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: 'D04 核心测试', feishuTenantKey: `d04_${tenantId}` });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '研发' });
  await runtime.db.insert(projects).values({ scenario: strictScenario, id: projectId, tenantId, teamId, name: '代码评审项目', handlerScope: 'duty' });
  await runtime.db.insert(people).values([
    { id: manager.personId, tenantId, name: '项目管理员' },
    { id: reviewer.personId, tenantId, name: '技术审核人' },
    { id: acceptor.personId, tenantId, name: '指定验收人' },
    { id: readerWithoutDuty.personId, tenantId, name: '仓库读者' },
    { id: nonReader.personId, tenantId, name: '非仓库读者' },
  ]);
  await runtime.db.insert(memberships).values([
    { tenantId, projectId, personId: manager.personId, duties: ['executor'] },
    { tenantId, projectId, personId: reviewer.personId, duties: ['reviewer'] },
    { tenantId, projectId, personId: acceptor.personId, duties: ['acceptor'] },
    { tenantId, projectId, personId: readerWithoutDuty.personId, duties: ['executor'] },
    { tenantId, projectId, personId: nonReader.personId, duties: ['executor'] },
  ]);
  await runtime.db.insert(roleGrants).values([
    projectGrant(tenantId, manager.personId, projectId, 'manager'),
    projectGrant(tenantId, reviewer.personId, projectId, 'member'),
    projectGrant(tenantId, acceptor.personId, projectId, 'member'),
    projectGrant(tenantId, readerWithoutDuty.personId, projectId, 'member'),
    projectGrant(tenantId, nonReader.personId, projectId, 'member'),
  ]);
  const [instance] = await runtime.db.insert(codePlatformInstances).values({
    tenantId, provider: 'github', name: 'Loopback GitHub', instanceUrl: protocol.url, createdBy: manager.personId,
  }).returning();
  return { tenantId, projectId, instanceId: instance!.id, manager, reviewer, acceptor, readerWithoutDuty, nonReader };
}

async function linkedIssue(f: Fixture) {
  const connection = await work.createCodeConnection(f.manager, f.projectId, {
    instanceId: f.instanceId, name: 'Loopback GitHub', repository: 'acme/repo', token: 'private-token',
    readerIds: [f.manager.personId, f.reviewer.personId, f.acceptor.personId, f.readerWithoutDuty.personId], deliveryBranches: ['main'],
    requiredChecks: [{ name: 'verify', publisher: 'app:9' }], checksExemptionReason: '', enabled: true, authorized: true,
  });
  const issue = await work.createIssue(f.manager, f.projectId, {
    title: '关联代码的严格工作项', body: '不复制仓库内容', acceptance: '通过合并、检查和本地审核', priority: 'medium', estimateHours: 1, targetDate: null,
    reviewerId: f.reviewer.personId, acceptorId: f.acceptor.personId,
  });
  const review = await work.linkCodePull(f.manager, issue.id, { version: issue.rowVersion, connectionId: connection.id, number: 7 });
  return { connection, issue: { ...issue, rowVersion: review.issueVersion } };
}

describe('Code Review Work seam through the real code-platform HTTP adapter', () => {
  it('keeps connection version and valid evidence when saving an unchanged configuration', async () => {
    const f = await fixture();
    const { connection, issue } = await linkedIssue(f);
    const preview = await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    const unchanged = await work.updateCodeConnection(f.manager, connection.id, {
      version: connection.version, name: connection.name, readerIds: [...connection.readerIds].reverse(),
      deliveryBranches: connection.deliveryBranches, requiredChecks: connection.requiredChecks,
      checksExemptionReason: connection.checksExemptionReason, enabled: connection.enabled, authorized: true,
    });
    expect(unchanged.version).toBe(connection.version);
    const after = await work.getCodeReview(f.reviewer, issue.id);
    expect(after.contentHash).toBe(preview.contentHash);
    expect(after.links[0]?.observation?.id).toBe(preview.links[0]?.observation?.id);
  });

  it('confirms unchanged evidence instead of copying it, and purges only superseded observations no decision froze', async () => {
    const f = await fixture();
    const { issue } = await linkedIssue(f);
    const observations = () => runtime.db.select().from(codeObservations).where(eq(codeObservations.tenantId, f.tenantId));
    const first = await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    const again = await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    expect(again.links[0]?.observation?.id).toBe(first.links[0]?.observation?.id);
    expect(again.contentHash).toBe(first.contentHash);
    expect(again.links[0]?.confirmedAt! >= first.links[0]?.confirmedAt!).toBe(true);
    expect(again.blockers).not.toContain('CODE_EVIDENCE_REFRESH_REQUIRED');
    expect(await observations()).toHaveLength(1);

    const approved = await work.decideCodeReview(f.reviewer, issue.id, {
      version: issue.rowVersion, contentHash: again.contentHash!, decision: 'approved', reason: '冻结第一份证据', acknowledgedLimitations: true,
    });
    protocol.headSha = shaB;
    const second = await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    protocol.checkConclusion = 'failure';
    const third = await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    expect(new Set([first, second, third].map(view => view.links[0]?.observation?.id)).size).toBe(3);

    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    await runtime.db.execute(sql`alter table code_observations disable trigger code_observations_immutable_update_guard`);
    try {
      await runtime.db.update(codeObservations).set({ observedAt: old }).where(eq(codeObservations.tenantId, f.tenantId));
    } finally {
      await runtime.db.execute(sql`alter table code_observations enable trigger code_observations_immutable_update_guard`);
    }
    expect((await new RetentionService(runtime, new DomainEventDispatcher(runtime)).purge()).codeObservations).toBeGreaterThanOrEqual(1);
    const left = (await observations()).map(row => row.id).sort();
    expect(left).toEqual([first.links[0]!.observation!.id, third.links[0]!.observation!.id].sort());
    expect(approved.decisions[0]?.kind).toBe('approved');
    const frozen = await work.getCodeDecisionEvidence(f.reviewer, issue.id, approved.decisions[0]!.id);
    expect(frozen.links[0]?.observation?.snapshot.headSha).toBe(shaA);
    expect((await work.getCodeReview(f.reviewer, issue.id)).links[0]?.observation?.id).toBe(third.links[0]?.observation?.id);
  });

  it('fences an older overlapping refresh and rejects stale SHA/check previews without exposing repository evidence to non-readers', async () => {
    const f = await fixture();
    const { issue } = await linkedIssue(f);
    // The member reads the work item itself, but not the repository evidence behind it.
    expect((await work.queryIssues(f.nonReader, f.projectId, {})).items.map(item => item.id)).toContain(issue.id);
    expect((await work.getIssue(f.nonReader, issue.id)).id).toBe(issue.id);
    const restricted = await work.getCodeReview(f.nonReader, issue.id);
    expect(restricted.links).toEqual([expect.objectContaining({ restricted: true, observation: null, error: null })]);
    await expect(work.refreshCodeReview(f.nonReader, issue.id, { version: issue.rowVersion })).rejects.toMatchObject({ code: 'CODE_REPOSITORY_READER_REQUIRED' });

    protocol.holdFirstPull();
    const first = work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion })
      .then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }));
    await protocol.waitForHeldPull();
    const second = work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    await protocol.waitForSecondPull();
    protocol.release();
    const refreshed = await second;
    expect(await first).toMatchObject({ ok: false, error: { code: 'CODE_REVIEW_REFRESH_SUPERSEDED' } });
    const staleHash = refreshed.contentHash!;

    protocol.headSha = shaB;
    await expect(work.decideCodeReview(f.reviewer, issue.id, {
      version: issue.rowVersion, contentHash: staleHash, decision: 'approved', reason: '确认了当前变更覆盖与限制', acknowledgedLimitations: true,
    })).rejects.toMatchObject({ code: 'CODE_REVIEW_PREVIEW_STALE' });
  });

  it('requires current duties, matching checks and an un-stale review before designated acceptance, while simple unlinked work keeps its existing path', async () => {
    const f = await fixture();
    const { connection, issue } = await linkedIssue(f);
    protocol.checkConclusion = 'failure';
    const failedChecks = await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    await expect(work.decideCodeReview(f.reviewer, issue.id, {
      version: issue.rowVersion, contentHash: failedChecks.contentHash!, decision: 'approved', reason: '不能绕过失败检查', acknowledgedLimitations: true,
    })).rejects.toMatchObject({ code: 'CODE_REQUIRED_CHECKS_UNSATISFIED' });
    await expect(work.decideCodeReview(f.reviewer, issue.id, {
      version: issue.rowVersion, contentHash: failedChecks.contentHash!, decision: 'changes_requested', reason: '失败的必需检查必须先修复', acknowledgedLimitations: true,
    })).resolves.toMatchObject({ decisions: [expect.objectContaining({ kind: 'changes_requested' })] });

    protocol.checkConclusion = 'success';
    const preMergeReview = await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    await expect(work.decideCodeReview(f.readerWithoutDuty, issue.id, {
      version: issue.rowVersion, contentHash: preMergeReview.contentHash!, decision: 'approved', reason: '没有审核职责不能批准', acknowledgedLimitations: true,
    })).rejects.toMatchObject({ code: 'DESIGNATED_REVIEWER_REQUIRED' });
    await work.decideCodeReview(f.reviewer, issue.id, {
      version: issue.rowVersion, contentHash: preMergeReview.contentHash!, decision: 'approved', reason: '确认完整性限制并完成技术审核', acknowledgedLimitations: true,
    });
    protocol.merged = true;
    await runtime.db.update(issues).set({ status: 'review' }).where(and(eq(issues.tenantId, f.tenantId), eq(issues.id, issue.id)));
    await runtime.db.update(memberships).set({ duties: [] }).where(and(
      eq(memberships.tenantId, f.tenantId), eq(memberships.projectId, f.projectId), eq(memberships.personId, f.reviewer.personId),
    ));
    // The options judge the evidence read last, so read the merge before comparing them with completion.
    await work.refreshCodeReview(f.acceptor, issue.id, { version: issue.rowVersion });
    const completeOption = async (actor: typeof f.acceptor) => (await work.listTransitions(actor, issue.id)).options.find(option => option.stage === 'done')!;
    expect(await completeOption(f.acceptor)).toMatchObject({ action: 'complete', available: false, reason: '技术审核人已不再是当前指定、能担任该角色且有仓库读取权限的审核人（依据最近一次读取的代码证据）' });
    await expect(work.transitionIssue(f.acceptor, issue.id, { version: issue.rowVersion, status: 'done' }))
      .rejects.toMatchObject({ code: 'TRANSITION_BLOCKED', details: { blockers: [expect.objectContaining({ code: 'CODE_TECHNICAL_REVIEWER_REVOKED' })] } });
    await runtime.db.update(memberships).set({ duties: ['reviewer'] }).where(and(
      eq(memberships.tenantId, f.tenantId), eq(memberships.projectId, f.projectId), eq(memberships.personId, f.reviewer.personId),
    ));
    expect(await completeOption(f.manager)).toMatchObject({ available: false, reason: '关联代码工作项只能由当前指定验收人完成（依据最近一次读取的代码证据）' });
    expect(await completeOption(f.acceptor)).toMatchObject({ available: true, reason: null });
    await expect(work.transitionIssue(f.manager, issue.id, { version: issue.rowVersion, status: 'done' }))
      .rejects.toMatchObject({ code: 'TRANSITION_BLOCKED', details: { blockers: [expect.objectContaining({ code: 'DESIGNATED_ACCEPTOR_REQUIRED' })] } });
    const done = await work.transitionIssue(f.acceptor, issue.id, { version: issue.rowVersion, status: 'done' });
    expect(done.status).toBe('done');
    const acceptedReview = await work.getCodeReview(f.acceptor, issue.id);
    expect(acceptedReview.acceptanceRecorded).toBe(true);
    expect(acceptedReview.reviewApproved).toBe(true);
    expect(acceptedReview.decisions.find(decision => decision.kind === 'approved')?.current).toBe(true);

    const approved = acceptedReview.decisions.find(decision => decision.kind === 'approved');
    if (!approved) throw new Error('Expected the completed issue to retain its technical approval');
    protocol.headSha = shaB;
    await work.refreshCodeReview(f.acceptor, issue.id, { version: done.rowVersion });
    const frozen = await work.getCodeDecisionEvidence(f.acceptor, issue.id, approved.id);
    expect(frozen.links).toEqual([expect.objectContaining({
      deliveryBranches: ['main'],
      observation: expect.objectContaining({ snapshot: expect.objectContaining({ headSha: shaA }) }),
    })]);
    const disabled = await work.updateCodeConnection(f.manager, connection.id, {
      version: connection.version,
      name: connection.name,
      readerIds: connection.readerIds.filter(readerId => readerId !== f.acceptor.personId),
      deliveryBranches: ['release'],
      requiredChecks: connection.requiredChecks,
      checksExemptionReason: '',
      enabled: false,
      authorized: true,
    });
    const frozenAfterPolicyChange = await work.getCodeDecisionEvidence(f.manager, issue.id, approved.id);
    expect(frozenAfterPolicyChange.links[0]?.deliveryBranches).toEqual(['main']);
    await expect(work.getCodeDecisionEvidence(f.acceptor, issue.id, approved.id))
      .rejects.toMatchObject({ code: 'CODE_REPOSITORY_READER_REQUIRED' });
    await expect(work.refreshCodeReview(f.manager, issue.id, { version: done.rowVersion })).rejects.toMatchObject({ code: 'CODE_CONNECTION_DISABLED' });
    expect((await work.getCodeReview(f.manager, issue.id)).links[0]?.observation).not.toBeNull();
    expect(disabled.enabled).toBe(false);

    const simple = await work.createIssue(f.manager, f.projectId, {
      title: '无代码关联的简洁协作', body: '', acceptance: '完成', priority: 'medium', estimateHours: null, targetDate: null,
    });
    await runtime.db.update(issues).set({
      workflow: { preset: 'simple', contractVersion: 1, scenarioVersion: 1 }, status: 'active', assigneeId: f.manager.personId, assignmentStatus: 'accepted',
    }).where(and(eq(issues.tenantId, f.tenantId), eq(issues.id, simple.id)));
    await expect(work.transitionIssue(f.manager, simple.id, { version: simple.rowVersion, status: 'done' })).resolves.toMatchObject({ status: 'done' });
  });

  it('rejects commands across tenant boundaries without decrypting credentials', async () => {
    const f = await fixture();
    const { connection, issue } = await linkedIssue(f);
    const key = process.env.CODE_PLATFORM_ENCRYPTION_KEY;
    delete process.env.CODE_PLATFORM_ENCRYPTION_KEY;
    try {
      await expect(work.checkCodeConnection(f.manager, connection.id, { version: connection.version }))
        .rejects.toMatchObject({ code: 'CODE_PLATFORM_CREDENTIALS_UNAVAILABLE' });
    } finally {
      if (key === undefined) delete process.env.CODE_PLATFORM_ENCRYPTION_KEY;
      else process.env.CODE_PLATFORM_ENCRYPTION_KEY = key;
    }
    await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    await expect(work.getCodeReview(f.reviewer, issue.id)).resolves.toMatchObject({ issueId: issue.id });
    await expect(work.getCodeReview({ tenantId: randomUUID(), personId: f.reviewer.personId }, issue.id)).rejects.toMatchObject({ status: 404 });
  });
});

describe('code-platform webhooks', () => {
  it('verifies each platform\'s signature and finds work-item keys in PR text', () => {
    const body = Buffer.from('{"a":1}');
    const digest = createHmac('sha256', 'secret').update(body).digest('hex');
    expect(verifyCodeWebhook('github', 'secret', body, { 'x-hub-signature-256': `sha256=${digest}` })).toBe(true);
    expect(verifyCodeWebhook('github', 'secret', body, { 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` })).toBe(false);
    expect(verifyCodeWebhook('gitea', 'secret', body, { 'x-gitea-signature': digest })).toBe(true);
    expect(verifyCodeWebhook('gitlab', 'secret', body, { 'x-gitlab-token': 'secret' })).toBe(true);
    expect(verifyCodeWebhook('gitlab', 'secret', body, { 'x-gitlab-token': 'wrong!' })).toBe(false);
    expect(mentionedIssueKeys('Fix PAY-12 and old-3', 'feature/pay-12-refund')).toEqual([{ prefix: 'PAY', number: 12 }, { prefix: 'OLD', number: 3 }]);
    expect(normalizeCodeEvent('gitlab', 'Merge Request Hook', { object_attributes: { iid: 4, action: 'merge', title: 'x', source_branch: 'b' }, user: { username: 'dev' } }))
      .toMatchObject({ kind: 'pull_request', action: 'merged', numbers: [4], author: 'dev' });
    expect(normalizeCodeEvent('gitlab', 'Deployment Hook', { status: 'success', environment: 'production', ref: 'main', sha: 'f00', status_changed_at: '2026-11-10 16:00:00 +0800' }))
      .toMatchObject({ kind: 'deployment', deployment: { environment: 'production', state: 'success', ref: 'main', sha: 'f00', at: '2026-11-10T08:00:00.000Z' } });
  });

  it('links the PR named by key, ignores duplicates and, when allowed, submits the assignee\'s item for review', async () => {
    const f = await fixture();
    const notificationService = new NotificationService(runtime);
    const notifyingWork = new WorkService(runtime, notificationService);
    notificationService.registerSourceOwner(createWorkNotificationSourceOwner(notifyingWork));
    notificationService.sealSourceOwners();
    const webhooks = new CodeWebhookService(runtime, notifyingWork);
    const connection = await work.createCodeConnection(f.manager, f.projectId, {
      instanceId: f.instanceId, name: 'Loopback GitHub', repository: 'acme/repo', token: 'private-token',
      readerIds: [f.manager.personId, f.reviewer.personId, f.acceptor.personId], deliveryBranches: ['main'],
      requiredChecks: [{ name: 'verify', publisher: 'app:9' }], checksExemptionReason: '', enabled: true, authorized: true,
    });
    const issue = await work.createIssue(f.manager, f.projectId, {
      title: '退款', body: '', acceptance: '可退款', priority: 'medium', estimateHours: 1, targetDate: null,
      reviewerId: f.reviewer.personId, acceptorId: f.acceptor.personId,
    });
    await runtime.db.update(issues).set({ status: 'active', assigneeId: f.manager.personId, assignmentStatus: 'accepted' }).where(eq(issues.id, issue.id));
    await runtime.db.insert(personCodeAccounts).values({ tenantId: f.tenantId, personId: f.manager.personId, platform: 'github', host: new URL(protocol.url).host, username: 'octo' });

    await expect(webhooks.receive(connection.id, Buffer.from('{}'), {})).rejects.toMatchObject({ code: 'WEBHOOK_NOT_CONFIGURED' });
    const { secret } = await webhooks.rotateSecret(f.manager, connection.id);
    await webhooks.setAutoAdvance(f.manager, connection.id, true);
    await expect(webhooks.rotateSecret(f.reviewer, connection.id)).rejects.toMatchObject({ status: 403 });

    const body = Buffer.from(JSON.stringify({
      action: 'opened', number: 7,
      pull_request: { number: 7, title: `实现 ${issue.key} 退款`, body: '', head: { ref: 'feature/refund' }, user: { login: 'octo' }, draft: false },
    }));
    const headers = (signature: string) => ({
      'x-github-event': 'pull_request', 'x-github-delivery': 'delivery-1', 'x-hub-signature-256': signature,
    });
    await expect(webhooks.receive(connection.id, body, headers('sha256=bad'))).rejects.toMatchObject({ code: 'WEBHOOK_SIGNATURE_INVALID' });
    const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    expect(await webhooks.receive(connection.id, body, headers(signature))).toEqual({ accepted: true, duplicate: false });
    expect(await webhooks.receive(connection.id, body, headers(signature))).toEqual({ accepted: true, duplicate: true });

    const [delivery] = await runtime.db.select().from(codeWebhookDeliveries).where(eq(codeWebhookDeliveries.connectionId, connection.id));
    const [event] = await runtime.db.select().from(domainEvents).where(and(eq(domainEvents.type, 'code.webhook_received'), eq(domainEvents.tenantId, f.tenantId)));
    await webhooks.subscriber().handle(event as never);

    const [link] = await runtime.db.select().from(codePullLinks).where(and(eq(codePullLinks.issueId, issue.id), eq(codePullLinks.active, true)));
    expect(link).toMatchObject({ connectionId: connection.id, number: 7 });
    const [processed] = await runtime.db.select().from(codeWebhookDeliveries).where(eq(codeWebhookDeliveries.id, delivery!.id));
    expect(processed?.status).toBe('processed');
    expect(processed?.result).toContain(`${issue.key} 已关联 #7`);
    expect(processed?.result).toContain(`${issue.key} 已刷新代码证据`);
    expect(processed?.result).toContain(`${issue.key} 已按规则「PR 打开 → 待验收」推进`);
    const [after] = await runtime.db.select({ status: issues.status }).from(issues).where(eq(issues.id, issue.id));
    expect(after?.status).toBe('review');
    // Enabling the connection gave the strict project the default rules, which now show in its workflow.
    expect((await work.getWorkflow(f.manager, f.projectId)).statusRules.map(rule => [rule.trigger, rule.requireAuthorAssignee])).toEqual([
      ['pr_opened', true], ['pr_ready', true], ['pr_merged', true],
    ]);
    expect((await work.listStatusChanges(f.manager, issue.id)).at(-1)).toMatchObject({ via: 'webhook', note: '状态规则：PR 打开 → 待验收' });
  });

  it('moves work whose PR was merged into the deployed branch before a successful deployment, by the deployment rule', async () => {
    const f = await fixture();
    const webhooks = new CodeWebhookService(runtime, work);
    const connection = await work.createCodeConnection(f.manager, f.projectId, {
      instanceId: f.instanceId, name: 'Loopback GitHub', repository: 'acme/repo', token: 'private-token',
      readerIds: [f.manager.personId], deliveryBranches: ['main'], requiredChecks: [], checksExemptionReason: '无需检查', enabled: true, authorized: true,
    });
    const { secret } = await webhooks.rotateSecret(f.manager, connection.id);
    await webhooks.setAutoAdvance(f.manager, connection.id, true);
    const staging = (await work.createStatus(f.manager, f.projectId, { name: '测试服部署', stage: 'active', color: 'teal' })).statuses.find(status => status.name === '测试服部署')!;
    await work.createStatusRule(f.manager, f.projectId, { trigger: 'deployment_succeeded', environment: 'staging', toStatusId: staging.id });
    const make = async (title: string) => {
      const issue = await work.createIssue(f.manager, f.projectId, { title, body: '', acceptance: '可用', priority: 'medium', estimateHours: 1, targetDate: null });
      await runtime.db.update(issues).set({ status: 'active', assigneeId: f.manager.personId, assignmentStatus: 'accepted' }).where(eq(issues.id, issue.id));
      return issue;
    };
    const early = await make('早合并'), late = await make('晚合并');
    let delivery = 0;
    const send = async (event: string, payload: Record<string, unknown>) => {
      const body = Buffer.from(JSON.stringify(payload));
      delivery += 1;
      await webhooks.receive(connection.id, body, {
        'x-github-event': event, 'x-github-delivery': `deploy-${delivery}`, 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
      });
      const events = await runtime.db.select().from(domainEvents).where(and(eq(domainEvents.type, 'code.webhook_received'), eq(domainEvents.tenantId, f.tenantId)))
        .orderBy(desc(domainEvents.id)).limit(1);
      await webhooks.subscriber().handle(events[0] as never);
      const [stored] = await runtime.db.select().from(codeWebhookDeliveries).where(and(eq(codeWebhookDeliveries.connectionId, connection.id), eq(codeWebhookDeliveries.deliveryId, `deploy-${delivery}`)));
      return stored!.result ?? '';
    };
    for (const [number, issue] of [[11, early], [12, late]] as const) {
      await send('pull_request', { action: 'opened', number, pull_request: { number, title: `${issue.key} 实现`, body: '', head: { ref: `f/${number}` }, user: { login: 'someone' }, draft: false } });
    }
    const repositoryId = (await runtime.db.select({ id: codeConnections.repositoryId }).from(codeConnections).where(eq(codeConnections.id, connection.id)))[0]!.id;
    const deployedAt = '2026-11-10T08:00:00.000Z';
    await runtime.db.update(codePullRequests).set({ state: 'merged', baseBranch: 'main', mergedAt: '2026-11-10T07:00:00.000Z' })
      .where(and(eq(codePullRequests.repositoryId, repositoryId), eq(codePullRequests.number, 11)));
    await runtime.db.update(codePullRequests).set({ state: 'merged', baseBranch: 'main', mergedAt: '2026-11-10T09:00:00.000Z' })
      .where(and(eq(codePullRequests.repositoryId, repositoryId), eq(codePullRequests.number, 12)));
    const deploy = (environment: string, state: string) => send('deployment_status', {
      deployment: { environment, ref: 'main', sha: 'abc123' }, deployment_status: { state, environment, created_at: deployedAt },
    });
    expect(await deploy('production', 'success')).toBe('无需处理');
    expect(await deploy('staging', 'failure')).toBe('部署到 staging：状态为 failure，不推进工作项');
    expect(await deploy('staging', 'success')).toBe(`${early.key} 已按规则「部署成功 → 测试服部署」推进`);
    expect((await work.getIssue(f.manager, early.id)).statusId).toBe(staging.id);
    expect((await work.getIssue(f.manager, late.id)).status).toBe('active');
    expect((await work.getIssue(f.manager, late.id)).statusId).not.toBe(staging.id);
  });

  it('polls stale links, notifies the assignee once when a check starts failing, and leaves fresh links alone', async () => {
    const f = await fixture();
    const notificationService = new NotificationService(runtime);
    const notifyingWork = new WorkService(runtime, notificationService);
    notificationService.registerSourceOwner(createWorkNotificationSourceOwner(notifyingWork));
    notificationService.sealSourceOwners();
    const webhooks = new CodeWebhookService(runtime, notifyingWork);
    const { issue } = await linkedIssue(f);
    await runtime.db.update(issues).set({ status: 'active', assigneeId: f.reviewer.personId, assignmentStatus: 'accepted' }).where(eq(issues.id, issue.id));
    protocol.checkConclusion = 'failure';

    expect(await webhooks.poll(new Date(), 500)).toBeGreaterThanOrEqual(1);
    const sent = await runtime.db.select({ kind: notifications.kind, personId: notifications.personId }).from(notifications)
      .where(and(eq(notifications.tenantId, f.tenantId), eq(notifications.kind, 'code_checks_failed')));
    expect(sent).toEqual([{ kind: 'code_checks_failed', personId: f.reviewer.personId }]);
    const [event] = await runtime.db.select().from(domainEvents).where(and(eq(domainEvents.tenantId, f.tenantId), eq(domainEvents.type, 'code.checks_failed')));
    expect(event?.payload).toMatchObject({ checks: ['#7 verify'] });

    // Just observed, so the next run skips it, and a later refresh with the same failure does not notify again.
    const [link] = await runtime.db.select({ lastObservedAt: codePullLinks.lastObservedAt }).from(codePullLinks).where(eq(codePullLinks.issueId, issue.id));
    expect(link?.lastObservedAt).not.toBeNull();
    await runtime.db.update(codePullLinks).set({ lastObservedAt: new Date(Date.now() - 60 * 60_000).toISOString() }).where(eq(codePullLinks.issueId, issue.id));
    await webhooks.poll(new Date(), 500);
    expect(await runtime.db.select().from(notifications).where(and(eq(notifications.tenantId, f.tenantId), eq(notifications.kind, 'code_checks_failed')))).toHaveLength(1);
  });

  it('routes an instance webhook to the connections of the repository it names and keeps unrouted deliveries once', async () => {
    const f = await fixture();
    await runtime.db.insert(roleGrants).values(organizationAdminGrant(f.tenantId, f.manager.personId));
    const admins = new CodePlatformInstanceService(runtime);
    const webhooks = new CodeWebhookService(runtime, work);
    const connection = await work.createCodeConnection(f.manager, f.projectId, {
      instanceId: f.instanceId, name: 'Loopback GitHub', repository: 'acme/repo', token: 'private-token',
      readerIds: [f.manager.personId], deliveryBranches: ['main'], requiredChecks: [], checksExemptionReason: '仅测试路由', enabled: true, authorized: true,
    });
    const issue = await work.createIssue(f.manager, f.projectId, {
      title: '统一回调', body: '', acceptance: '自动关联', priority: 'medium', estimateHours: 1, targetDate: null,
      reviewerId: f.reviewer.personId, acceptorId: f.acceptor.personId,
    });
    await expect(webhooks.receiveForInstance(f.instanceId, Buffer.from('{}'), {})).rejects.toMatchObject({ code: 'WEBHOOK_NOT_CONFIGURED' });
    const { secret, instance } = await admins.rotateWebhookSecret(f.manager, f.instanceId);
    expect(instance.webhookPath).toBe(`/api/v1/hooks/code/instances/${f.instanceId}`);
    expect((await webhooks.view(f.manager, connection.id)).instanceWebhookConfigured).toBe(true);

    const send = (repository: string, deliveryId: string) => {
      const body = Buffer.from(JSON.stringify({
        action: 'opened', number: 7, repository: { full_name: repository },
        pull_request: { number: 7, title: `实现 ${issue.key}`, body: '', head: { ref: 'feature/hook' }, user: { login: 'octo' }, draft: false },
      }));
      return webhooks.receiveForInstance(f.instanceId, body, {
        'x-github-event': 'pull_request', 'x-github-delivery': deliveryId,
        'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
      });
    };
    expect(await send('Acme/Repo', 'routed-1')).toEqual({ accepted: true, duplicate: false, connections: 1 });
    expect(await send('Acme/Repo', 'routed-1')).toEqual({ accepted: true, duplicate: true, connections: 1 });
    expect(await send('other/repo', 'unrouted-1')).toEqual({ accepted: true, duplicate: false, connections: 0 });
    expect(await send('other/repo', 'unrouted-1')).toEqual({ accepted: true, duplicate: true, connections: 0 });

    const [event] = await runtime.db.select().from(domainEvents).where(and(eq(domainEvents.type, 'code.webhook_received'), eq(domainEvents.tenantId, f.tenantId)));
    await webhooks.subscriber().handle(event as never);
    const [link] = await runtime.db.select().from(codePullLinks).where(and(eq(codePullLinks.issueId, issue.id), eq(codePullLinks.active, true)));
    expect(link).toMatchObject({ connectionId: connection.id, number: 7 });
    const deliveries = await admins.deliveries(f.manager, f.instanceId);
    expect(deliveries.map(row => ({ connectionId: row.connectionId, status: row.status, unrouted: row.result === '没有项目连接该仓库' }))).toEqual(expect.arrayContaining([
      { connectionId: connection.id, status: 'processed', unrouted: false },
      { connectionId: null, status: 'ignored', unrouted: true },
    ]));
    expect(deliveries).toHaveLength(2);
    expect(eventRepository('gitlab', { project: { id: 42, path_with_namespace: 'Group/App' } })).toEqual({ id: '42', name: 'Group/App' });
    expect(eventRepository('github', { repository: { id: 1, full_name: 'acme/repo' } })).toEqual({ id: '1', name: 'acme/repo' });
  });
});

describe('organization code platform instances', () => {
  it('lets organization admins share a token that project connections read with, and guards the connections relying on it', async () => {
    const f = await fixture();
    const admins = new CodePlatformInstanceService(runtime);
    await expect(admins.settings(f.manager)).rejects.toMatchObject({ code: 'ORG_ADMIN_REQUIRED' });
    await runtime.db.insert(roleGrants).values(organizationAdminGrant(f.tenantId, f.manager.personId));
    await admins.create(f.manager, { provider: 'gitea', name: '自建 Gitea', instanceUrl: 'http://localhost:3999/', shareCredential: false, enabled: true });
    await expect(admins.create(f.manager, { provider: 'gitea', name: '重复', instanceUrl: 'http://localhost:3999', shareCredential: false, enabled: true }))
      .rejects.toMatchObject({ code: 'CODE_PLATFORM_INSTANCE_EXISTS' });
    await expect(admins.create(f.manager, { provider: 'gitlab', name: '未获批准', instanceUrl: 'https://code.example.com', shareCredential: false, enabled: true }))
      .rejects.toMatchObject({ code: 'CODE_INSTANCE_NOT_ALLOWED' });

    const input = {
      instanceId: f.instanceId, name: '共享令牌连接', repository: 'acme/repo', readerIds: [f.manager.personId, f.reviewer.personId],
      deliveryBranches: ['main'], requiredChecks: [{ name: 'verify', publisher: 'app:9' }], checksExemptionReason: '', enabled: true, authorized: true as const,
    };
    await expect(work.createCodeConnection(f.manager, f.projectId, input)).rejects.toMatchObject({ code: 'CODE_CONNECTION_TOKEN_REQUIRED' });
    const shared = await admins.update(f.manager, f.instanceId, { name: 'Loopback GitHub', token: 'org-token', shareCredential: true, enabled: true, version: 1 });
    expect(shared).toMatchObject({ credentialConfigured: true, shareCredential: true, version: 2 });
    expect(await admins.check(f.manager, f.instanceId)).toMatchObject({ checkedAccount: 'org-bot', checkError: null });
    expect(protocol.lastAuthorization).toBe('Bearer org-token');

    await expect(work.createCodeConnection(f.manager, f.projectId, input)).rejects.toMatchObject({ code: 'CODE_REPOSITORY_NOT_ASSIGNED' });
    const listed = await admins.repositories(f.manager, f.instanceId, '');
    expect(listed).toEqual({ complete: true, repositories: [
      expect.objectContaining({ name: 'acme/repo', defaultBranch: 'main', projectIds: [] }),
      expect.objectContaining({ name: 'acme/other', projectIds: [] }),
    ] });
    expect((await admins.repositories(f.manager, f.instanceId, 'OTHER')).repositories.map(repository => repository.name)).toEqual(['acme/other']);
    expect(await admins.setAssignments(f.manager, f.instanceId, { repository: 'acme/repo', projectIds: [f.projectId] }))
      .toEqual([{ instanceId: f.instanceId, repository: 'acme/repo', projectId: f.projectId, projectName: '代码评审项目' }]);
    expect((await admins.repositories(f.manager, f.instanceId, 'repo')).repositories[0]?.projectIds).toEqual([f.projectId]);
    expect((await work.listCodeConnections(f.manager, f.projectId)).instances.find(option => option.id === f.instanceId)?.assignedRepositories).toEqual(['acme/repo']);

    const connection = await work.createCodeConnection(f.manager, f.projectId, input);
    expect(connection).toMatchObject({ usesSharedCredential: true, credentialConfigured: false, instanceUrl: protocol.url });
    const issue = await work.createIssue(f.manager, f.projectId, {
      title: '共享令牌读取', body: '', acceptance: '读取成功', priority: 'medium', estimateHours: 1, targetDate: null,
      reviewerId: f.reviewer.personId, acceptorId: f.acceptor.personId,
    });
    protocol.lastAuthorization = null;
    const linked = await work.linkCodePull(f.manager, issue.id, { version: issue.rowVersion, connectionId: connection.id, number: 7 });
    await work.refreshCodeReview(f.reviewer, issue.id, { version: linked.issueVersion });
    expect(protocol.lastAuthorization).toBe('Bearer org-token');

    await expect(admins.update(f.manager, f.instanceId, { name: 'Loopback GitHub', shareCredential: false, enabled: true, version: 2 }))
      .rejects.toMatchObject({ code: 'CODE_PLATFORM_SHARED_TOKEN_IN_USE' });
    await expect(admins.setAssignments(f.manager, f.instanceId, { repository: 'acme/repo', projectIds: [] }))
      .rejects.toMatchObject({ code: 'CODE_REPOSITORY_ASSIGNMENT_IN_USE' });
    const settings = await admins.settings(f.manager);
    expect(settings.instances.find(instance => instance.id === f.instanceId)).toMatchObject({ connectionCount: 1 });
    expect(settings.connections).toEqual([expect.objectContaining({ id: connection.id, projectName: '代码评审项目', usesSharedCredential: true })]);
    expect(settings.allowedOrigins).toContain('https://github.com');
    expect(settings.assignments).toHaveLength(1);
    expect(settings.projects).toEqual([expect.objectContaining({ id: f.projectId })]);
    expect(JSON.stringify(settings)).not.toContain('org-token');

    await admins.update(f.manager, f.instanceId, { name: 'Loopback GitHub', shareCredential: true, enabled: false, version: 2 });
    const current = await work.getCodeReview(f.reviewer, issue.id);
    await expect(work.refreshCodeReview(f.reviewer, issue.id, { version: current.issueVersion })).rejects.toMatchObject({ code: 'CODE_PLATFORM_INSTANCE_DISABLED' });
    expect((await work.listCodeConnections(f.manager, f.projectId)).instances.map(option => option.name)).toEqual(['自建 Gitea']);
  });
});

describe('delivery branches', () => {
  it('matches exact names and * patterns, and any branch when none are named', () => {
    expect(deliveryBranchMatches([], 'feature/x')).toBe(true);
    expect(deliveryBranchMatches(['main', 'develop'], 'develop')).toBe(true);
    expect(deliveryBranchMatches(['main'], 'main-old')).toBe(false);
    expect(deliveryBranchMatches(['release/*'], 'release/2026.11')).toBe(true);
    expect(deliveryBranchMatches(['release/*'], 'hotfix/release')).toBe(false);
    expect(deliveryBranchMatches(['v1.*'], 'v1x2')).toBe(false);
    expect(normalizeDeliveryBranches([' main ', 'main', '', 'develop'])).toEqual(['main', 'develop']);
  });

  it('counts a merged PR as delivered only into the connection\'s delivery branches', async () => {
    const f = await fixture();
    const { connection, issue } = await linkedIssue(f);
    protocol.merged = true;
    let review = await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    expect(review.blockers).not.toContain('CODE_TARGET_BRANCH_MISMATCH');
    let version = connection.version;
    const branchesBlock = async (deliveryBranches: string[]) => {
      const updated = await work.updateCodeConnection(f.manager, connection.id, {
        version, name: connection.name, readerIds: connection.readerIds, deliveryBranches,
        requiredChecks: connection.requiredChecks, checksExemptionReason: '', enabled: true, authorized: true,
      });
      version = updated.version;
      review = await work.refreshCodeReview(f.reviewer, issue.id, { version: review.issueVersion });
      return { updated, blocked: review.blockers.includes('CODE_TARGET_BRANCH_MISMATCH') };
    };
    expect(await branchesBlock(['develop', 'release/*'])).toMatchObject({ blocked: true, updated: { deliveryBranches: ['develop', 'release/*'] } });
    expect(await branchesBlock(['ma*', 'ma*'])).toMatchObject({ blocked: false, updated: { deliveryBranches: ['ma*'] } });
    expect(await branchesBlock([])).toMatchObject({ blocked: false, updated: { deliveryBranches: [] } });
  });
});

describe('choosing required checks', () => {
  it('names who reports a check in words', () => {
    expect(checkPublisherSource('github', 'app:15368')).toBe('GitHub Actions');
    expect(checkPublisherSource('github', 'app:9')).toBe('GitHub 应用 #9');
    expect(checkPublisherSource('gitlab', 'project:42:merge_request_event')).toBe('合并请求流水线（项目 #42）');
    expect(checkPublisherSource('gitea', 'user:3')).toBe('提交状态（账号 #3）');
    expect(gitLabPipelineCheck('42')).toEqual({ name: 'pipeline', publisher: 'project:42:merge_request_event' });
  });

  it('lets a connection wait for checks, and offers the checks recent PRs reported to project managers', async () => {
    const f = await fixture();
    const later = await work.createCodeConnection(f.manager, f.projectId, {
      instanceId: f.instanceId, name: '稍后配置', repository: 'acme/repo', token: 'private-token', readerIds: [f.manager.personId],
      deliveryBranches: ['main'], requiredChecks: [], checksExemptionReason: '', enabled: true, authorized: true,
    });
    expect(later).toMatchObject({ requiredChecks: [], checksExemptionReason: '' });

    const expected = { checks: [{ name: 'verify', publisher: 'app:9', source: 'GitHub 应用 #9', state: 'success', seenAt: '2026-11-02T00:01:00.000Z', pullNumber: 7 }], pullNumbers: [7, 9], unattributed: [] };
    expect(await work.listCodeCheckCandidates(f.manager, f.projectId, { connectionId: later.id })).toEqual(expected);
    protocol.lastAuthorization = null;
    expect(await work.listCodeCheckCandidates(f.manager, f.projectId, { instanceId: f.instanceId, repository: 'acme/repo', token: 'new-token' })).toEqual(expected);
    expect(protocol.lastAuthorization).toBe('Bearer new-token');
    await expect(work.listCodeCheckCandidates(f.manager, f.projectId, { instanceId: f.instanceId, repository: 'acme/repo' }))
      .rejects.toMatchObject({ code: 'CODE_CONNECTION_TOKEN_REQUIRED' });
    await expect(work.listCodeCheckCandidates(f.reviewer, f.projectId, { connectionId: later.id })).rejects.toMatchObject({ code: 'PROJECT_MANAGER_REQUIRED' });

    protocol.pullList = [];
    expect(await work.listCodeCheckCandidates(f.manager, f.projectId, { connectionId: later.id })).toEqual({ checks: [], pullNumbers: [], unattributed: [] });

    const configured = await work.updateCodeConnection(f.manager, later.id, {
      version: later.version, name: '稍后配置', readerIds: [f.manager.personId], deliveryBranches: ['main'],
      requiredChecks: [{ name: 'verify', publisher: 'app:9' }], checksExemptionReason: '', enabled: true, authorized: true,
    });
    expect(configured.requiredChecks).toEqual([{ name: 'verify', publisher: 'app:9' }]);
  });
});

describe('connecting organization repositories without an assignment', () => {
  it('lets project managers holding the capability pick and connect what the shared token reads, recording the assignment', async () => {
    const f = await fixture();
    const capable = new WorkService(runtime);
    capable.setCapabilityReader(new AccessService(runtime, () => { throw new Error('No report grants in this fixture'); }));
    await runtime.db.update(codePlatformInstances).set({ credentialEncrypted: encryptCodePlatformCredential('org-token'), shareCredential: true })
      .where(eq(codePlatformInstances.id, f.instanceId));
    const input = {
      instanceId: f.instanceId, name: '组织仓库', repository: 'acme/repo', readerIds: [f.manager.personId],
      deliveryBranches: ['main'], requiredChecks: [], checksExemptionReason: '仅试用', enabled: true, authorized: true as const,
    };

    // Without the capability (no access service wired) only assigned repositories may use the organization token.
    expect((await work.listCodeConnections(f.manager, f.projectId)).instances[0]).toMatchObject({ sharedCredential: true, browseRepositories: false });
    await expect(work.listProjectCodeRepositories(f.manager, f.projectId, f.instanceId, '')).rejects.toMatchObject({ code: 'CODE_REPOSITORY_CONNECT_FORBIDDEN' });
    await expect(work.createCodeConnection(f.manager, f.projectId, input)).rejects.toMatchObject({ code: 'CODE_REPOSITORY_NOT_ASSIGNED' });

    // Project managers hold it by default; members never list repositories.
    expect((await capable.listCodeConnections(f.manager, f.projectId)).instances[0]).toMatchObject({ browseRepositories: true });
    await expect(capable.listProjectCodeRepositories(f.reviewer, f.projectId, f.instanceId, '')).rejects.toMatchObject({ code: 'PROJECT_MANAGER_REQUIRED' });
    expect(await capable.listProjectCodeRepositories(f.manager, f.projectId, f.instanceId, '')).toEqual({ complete: true, repositories: [
      expect.objectContaining({ name: 'acme/repo', defaultBranch: 'main', assigned: false, connected: false }),
      expect.objectContaining({ name: 'acme/other', assigned: false, connected: false }),
    ] });
    expect(protocol.lastAuthorization).toBe('Bearer org-token');

    await expect(capable.createCodeConnection(f.manager, f.projectId, { ...input, repository: 'acme/missing' }))
      .rejects.toMatchObject({ code: 'CODE_REPOSITORY_NOT_VISIBLE' });
    const connection = await capable.createCodeConnection(f.manager, f.projectId, input);
    expect(connection).toMatchObject({ usesSharedCredential: true, repository: 'acme/repo' });
    expect(await runtime.db.select({ projectId: codeRepositoryAssignments.projectId, createdBy: codeRepositoryAssignments.createdBy })
      .from(codeRepositoryAssignments).where(eq(codeRepositoryAssignments.tenantId, f.tenantId)))
      .toEqual([{ projectId: f.projectId, createdBy: f.manager.personId }]);
    const [audit] = await runtime.db.select().from(auditEvents).where(and(
      eq(auditEvents.tenantId, f.tenantId), eq(auditEvents.action, 'code_repository.assignments_changed'),
    ));
    expect(audit?.details).toMatchObject({ repository: 'acme/repo', addedProjectIds: [f.projectId], selfService: true });
    expect((await capable.listProjectCodeRepositories(f.manager, f.projectId, f.instanceId, 'repo')).repositories)
      .toEqual([expect.objectContaining({ name: 'acme/repo', assigned: true, connected: true })]);

    // The organization can take the capability away from project managers; assignments then come from admins again.
    await runtime.db.insert(accessRoles).values({ tenantId: f.tenantId, key: 'work.project-manager', capabilities: ['automation.create'] });
    expect((await capable.listCodeConnections(f.manager, f.projectId)).instances[0]).toMatchObject({ browseRepositories: false });
    await expect(capable.createCodeConnection(f.manager, f.projectId, { ...input, name: '另一个', repository: 'acme/other' }))
      .rejects.toMatchObject({ code: 'CODE_REPOSITORY_NOT_ASSIGNED' });
  });
});

describe('repository identity and PR records', () => {
  const repositories = (tenantId: string) => runtime.db.select().from(codeRepositories).where(eq(codeRepositories.tenantId, tenantId));
  const pulls = (tenantId: string) => runtime.db.select().from(codePullRequests).where(eq(codePullRequests.tenantId, tenantId));

  it('records the PR and the platform repository id on refresh, and follows a rename by id', async () => {
    const f = await fixture();
    await runtime.db.insert(personCodeAccounts).values({ tenantId: f.tenantId, personId: f.manager.personId, platform: 'github', host: new URL(protocol.url).host, username: 'octo' });
    const { connection, issue } = await linkedIssue(f);
    const [created] = await pulls(f.tenantId);
    expect(created).toMatchObject({ number: 7, syncedAt: null, title: null });
    await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    expect(await repositories(f.tenantId)).toEqual([expect.objectContaining({ externalId: '1', name: 'acme/repo', defaultBranch: 'main' })]);
    expect(await pulls(f.tenantId)).toEqual([expect.objectContaining({
      id: created!.id, number: 7, title: 'Provider-backed review fixture', authorLogin: 'octo', authorPersonId: f.manager.personId,
      state: 'open', headSha: shaA, headBranch: 'feature/review', baseBranch: 'main', openedAt: expect.stringMatching(/^2026-11-01/),
    })]);

    protocol.repositoryName = 'acme/renamed';
    await expect(work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion })).rejects.toMatchObject({ code: 'CODE_PLATFORM_REQUEST_FAILED' });
    expect(await new CodeRepositorySync(runtime).sync(new Date(Date.now() + 25 * 3_600_000))).toBeGreaterThanOrEqual(1);
    expect((await repositories(f.tenantId))[0]).toMatchObject({ externalId: '1', name: 'acme/renamed', syncError: null });
    const renamed = await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    expect(renamed.links[0]).toMatchObject({ error: null, observation: expect.objectContaining({ snapshot: expect.objectContaining({ repository: expect.objectContaining({ name: 'acme/renamed' }) }) }) });
    expect((await work.listCodeConnections(f.manager, f.projectId)).connections[0]?.repository).toBe(connection.repository);
  });

  it('merges a repository recorded under an earlier name into the row holding its id, and refuses a name now naming another repository', async () => {
    const f = await fixture();
    const [legacy] = await runtime.db.insert(codeRepositories).values({ tenantId: f.tenantId, instanceId: f.instanceId, externalId: '1', name: 'acme/legacy' }).returning();
    const [legacyPull] = await runtime.db.insert(codePullRequests).values({ tenantId: f.tenantId, repositoryId: legacy!.id, number: 7, title: 'old' }).returning();
    const { connection, issue } = await linkedIssue(f);
    expect(await repositories(f.tenantId)).toHaveLength(2);
    const fresh = (await repositories(f.tenantId)).find(row => row.id !== legacy!.id)!;
    const commit = { tenantId: f.tenantId, issueId: issue.id, branch: 'main', summary: 'fix' };
    await runtime.db.insert(codeCommitRefs).values([
      { ...commit, repositoryId: legacy!.id, sha: shaA }, { ...commit, repositoryId: fresh.id, sha: shaA }, { ...commit, repositoryId: fresh.id, sha: shaB },
    ]);
    await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    expect((await runtime.db.select().from(codeCommitRefs).where(eq(codeCommitRefs.tenantId, f.tenantId))).map(ref => [ref.repositoryId, ref.sha]).sort())
      .toEqual([[legacy!.id, shaA], [legacy!.id, shaB]].sort());
    expect(await repositories(f.tenantId)).toEqual([expect.objectContaining({ id: legacy!.id, externalId: '1', name: 'acme/repo' })]);
    expect(await pulls(f.tenantId)).toEqual([expect.objectContaining({ id: legacyPull!.id, title: 'Provider-backed review fixture' })]);
    const [link] = await runtime.db.select().from(codePullLinks).where(eq(codePullLinks.tenantId, f.tenantId));
    expect(link?.pullRequestId).toBe(legacyPull!.id);
    const [moved] = await runtime.db.select().from(codeConnections).where(eq(codeConnections.id, connection.id));
    expect(moved?.repositoryId).toBe(legacy!.id);

    await runtime.db.update(codeRepositories).set({ externalId: '99' }).where(eq(codeRepositories.id, legacy!.id));
    await expect(work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion })).rejects.toMatchObject({ code: 'CODE_PLATFORM_REQUEST_FAILED' });
    expect((await work.getCodeReview(f.reviewer, issue.id)).links[0]?.error).toContain('指向另一个仓库');
  });

  it('records PRs no work item links from webhooks, routing by repository id after a rename', async () => {
    const f = await fixture();
    await runtime.db.insert(roleGrants).values(organizationAdminGrant(f.tenantId, f.manager.personId));
    const admins = new CodePlatformInstanceService(runtime);
    const webhooks = new CodeWebhookService(runtime, work);
    await work.createCodeConnection(f.manager, f.projectId, {
      instanceId: f.instanceId, name: 'Loopback GitHub', repository: 'acme/repo', token: 'private-token',
      readerIds: [f.manager.personId], deliveryBranches: ['main'], requiredChecks: [], checksExemptionReason: '仅测试记录', enabled: true, authorized: true,
    });
    await runtime.db.update(codeRepositories).set({ externalId: '1' }).where(eq(codeRepositories.tenantId, f.tenantId));
    const { secret } = await admins.rotateWebhookSecret(f.manager, f.instanceId);
    protocol.repositoryName = 'acme/renamed';
    const body = Buffer.from(JSON.stringify({
      action: 'opened', number: 7, repository: { id: 1, full_name: 'acme/renamed' },
      pull_request: { number: 7, title: '没有工作项编号', body: '', head: { ref: 'feature/x' }, user: { login: 'octo' }, draft: false },
    }));
    expect(await webhooks.receiveForInstance(f.instanceId, body, {
      'x-github-event': 'pull_request', 'x-github-delivery': 'unlinked-1',
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    })).toEqual({ accepted: true, duplicate: false, connections: 1 });
    expect((await repositories(f.tenantId))[0]?.name).toBe('acme/renamed');
    const [event] = await runtime.db.select().from(domainEvents).where(and(eq(domainEvents.type, 'code.webhook_received'), eq(domainEvents.tenantId, f.tenantId)));
    await webhooks.subscriber().handle(event as never);
    expect(await pulls(f.tenantId)).toEqual([expect.objectContaining({ number: 7, title: 'Provider-backed review fixture', authorLogin: 'octo', state: 'open' })]);
    expect(await runtime.db.select({ kind: codePullEvents.kind, source: codePullEvents.source }).from(codePullEvents).where(eq(codePullEvents.tenantId, f.tenantId)))
      .toEqual([{ kind: 'opened', source: 'webhook' }]);
    const [delivery] = await admins.deliveries(f.manager, f.instanceId);
    expect(delivery).toMatchObject({ status: 'processed', result: expect.stringContaining('#7 已记录') });
  });
});

describe('PR timeline', () => {
  const timeline = (tenantId: string) => runtime.db.select().from(codePullEvents).where(eq(codePullEvents.tenantId, tenantId));

  it('records each change between reads once, with reviews and checks from evidence, and shows it only to repository readers', async () => {
    const f = await fixture();
    await runtime.db.insert(personCodeAccounts).values({ tenantId: f.tenantId, personId: f.manager.personId, platform: 'github', host: new URL(protocol.url).host, username: 'octo' });
    const { issue } = await linkedIssue(f);
    await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    expect(await timeline(f.tenantId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'opened', occurredAt: expect.stringMatching(/^2026-11-01/), actorLogin: 'octo', actorPersonId: f.manager.personId, source: 'refresh' }),
      expect.objectContaining({ kind: 'checks_changed', sha: shaA, detail: { state: 'success', failing: null }, occurredAt: expect.stringMatching(/^2026-11-02/) }),
    ]));
    expect(await timeline(f.tenantId)).toHaveLength(2);

    protocol.headSha = shaB;
    protocol.title = 'Renamed fixture';
    protocol.checkConclusion = 'failure';
    protocol.reviews = [{ id: 5, user: { login: 'rev' }, state: 'CHANGES_REQUESTED', commit_id: shaA, submitted_at: '2026-11-01T06:00:00Z', html_url: null }];
    await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    const kinds = (await timeline(f.tenantId)).map(event => event.kind).sort();
    expect(kinds).toEqual(['checks_changed', 'checks_changed', 'opened', 'pushed', 'retitled', 'review_submitted']);
    expect(await timeline(f.tenantId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'pushed', sha: shaB, detail: { from: shaA } }),
      expect.objectContaining({ kind: 'retitled', detail: { from: 'Provider-backed review fixture', to: 'Renamed fixture' } }),
      expect.objectContaining({ kind: 'review_submitted', actorLogin: 'rev', sha: shaA, detail: { state: 'changes_requested' } }),
      expect.objectContaining({ kind: 'checks_changed', sha: shaB, detail: { state: 'failure', failing: 'verify' } }),
    ]));

    protocol.merged = true;
    const merged = await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    const steps = merged.links[0]!.events;
    // Ordered by when each step happened: the merge keeps its platform time, earlier than the steps this test saw today.
    expect(steps.find(step => step.kind === 'merged')).toMatchObject({ kind: 'merged', occurredAt: expect.stringMatching(/^2026-11-02/), sha: shaB });
    expect(steps.map(step => step.kind)).not.toContain('closed');
    expect(steps[0]).toMatchObject({ kind: 'opened' });
    expect((await work.getCodeReview(f.nonReader, issue.id)).links[0]).toMatchObject({ restricted: true, events: [] });
  });

  it('dates changes seen only between reads and keys platform-dated facts by themselves', () => {
    const base = {
      id: 'p', tenantId: 't', repositoryId: 'r', number: 1, url: null, title: 'T', authorLogin: 'dev', authorPersonId: null,
      headBranch: 'b', baseBranch: 'main', headSha: shaA, draft: false, state: 'open' as const, openedAt: null, mergedAt: null,
      closedAt: null, mergeCommitSha: null, syncedAt: null, createdAt: '', updatedAt: '',
    };
    const at = '2026-11-08T00:00:00.000Z';
    expect(pullEvents({ ...base, state: 'closed', closedAt: '2026-11-03T00:00:00.000Z' }, base, at))
      .toEqual([expect.objectContaining({ kind: 'reopened', occurredAt: at, dedupeKey: 'reopened:2026-11-03T00:00:00.000Z' })]);
    expect(pullEvents({ ...base, draft: true }, base, at)).toEqual([expect.objectContaining({ kind: 'ready', actorLogin: 'dev' })]);
    expect(pullEvents(base, { ...base, state: 'closed', closedAt: '2026-11-04T00:00:00.000Z' }, at))
      .toEqual([expect.objectContaining({ kind: 'closed', occurredAt: '2026-11-04T00:00:00.000Z' })]);
    // The first read has nothing to compare against: only dated facts, no push or retitle.
    expect(pullEvents({ ...base, state: null, headSha: null, title: null }, { ...base, headSha: shaB, title: 'X', openedAt: '2026-11-01T00:00:00.000Z' }, at))
      .toEqual([expect.objectContaining({ kind: 'opened', dedupeKey: 'opened' })]);
  });
});

describe('commit references', () => {
  it('reads branch pushes of each platform, leaving tags out and noting what the platform held back', () => {
    expect(normalizeCodeEvent('github', 'push', { ref: 'refs/heads/feature/x' })).toMatchObject({ kind: 'push', branch: 'feature/x' });
    expect(normalizeCodeEvent('gitea', 'push', { ref: 'refs/tags/v1' })).toMatchObject({ kind: 'other' });
    expect(normalizeCodeEvent('gitlab', 'Push Hook', { ref: 'refs/heads/main' })).toMatchObject({ kind: 'push', branch: 'main' });
    expect(normalizeCodeEvent('gitlab', 'Tag Push Hook', { ref: 'refs/tags/v1' })).toMatchObject({ kind: 'other' });
    expect(pushedCommits('gitlab', {
      user_username: 'dev', user_email: 'dev@example.com', total_commits_count: 25,
      commits: [
        { id: 'D'.repeat(40), message: 'PAY-1 fix', timestamp: '2026-11-08T01:00:00+08:00', url: 'https://gitlab.example/c/1', author: { name: 'Dev', email: 'dev@example.com' } },
        { id: 'e'.repeat(40), message: 'other', timestamp: 'not a time', author: { name: 'Someone', email: 'x@example.com' } },
        { id: 'not-a-sha', message: 'skipped' },
      ],
    })).toEqual({
      total: 25,
      commits: [
        { sha: 'd'.repeat(40), message: 'PAY-1 fix', url: 'https://gitlab.example/c/1', login: 'dev', name: 'Dev', committedAt: '2026-11-08T01:00:00+08:00' },
        { sha: 'e'.repeat(40), message: 'other', url: null, login: null, name: 'Someone', committedAt: null },
      ],
    });
  });

  it('records pushed commits naming work items once, leaves PR merge commits to the PR, and shows them only to repository readers', async () => {
    const f = await fixture();
    await runtime.db.insert(personCodeAccounts).values({ tenantId: f.tenantId, personId: f.manager.personId, platform: 'github', host: new URL(protocol.url).host, username: 'octo' });
    const { connection, issue } = await linkedIssue(f);
    protocol.merged = true;
    await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    const webhooks = new CodeWebhookService(runtime, work);
    const { secret } = await webhooks.rotateSecret(f.manager, connection.id);
    const commitSha = 'd'.repeat(40);
    const push = (deliveryId: string, ref: string) => {
      const body = Buffer.from(JSON.stringify({
        ref, repository: { id: 1, full_name: 'acme/repo' },
        commits: [
          { id: commitSha, message: `修复 ${issue.key} 的边界\n\n细节`, timestamp: '2026-11-03T08:00:00Z', url: `${protocol.url}/acme/repo/commit/${commitSha}`, author: { name: 'Octo', username: 'octo' } },
          { id: shaA, message: `Merge pull request #7 (${issue.key})`, timestamp: '2026-11-02T00:00:00Z', author: { name: 'Octo', username: 'octo' } },
          { id: 'e'.repeat(40), message: '与工作项无关', timestamp: '2026-11-03T09:00:00Z', author: { name: 'Octo', username: 'octo' } },
        ],
      }));
      return webhooks.receive(connection.id, body, {
        'x-github-event': 'push', 'x-github-delivery': deliveryId, 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
      });
    };
    const handleAll = async () => {
      for (const event of await runtime.db.select().from(domainEvents).where(and(eq(domainEvents.type, 'code.webhook_received'), eq(domainEvents.tenantId, f.tenantId)))) {
        await webhooks.subscriber().handle(event as never);
      }
    };
    await push('push-1', 'refs/heads/feature/review');
    await push('push-2', 'refs/heads/main');
    await push('tag-1', 'refs/tags/v1');
    await handleAll();

    const refs = await runtime.db.select().from(codeCommitRefs).where(eq(codeCommitRefs.tenantId, f.tenantId));
    expect(refs.map(ref => ref.sha).sort()).toEqual([shaA, commitSha]);
    expect(refs.find(ref => ref.sha === commitSha)).toMatchObject({
      issueId: issue.id, branch: 'feature/review', summary: `修复 ${issue.key} 的边界`, authorLogin: 'octo', authorPersonId: f.manager.personId,
    });
    const deliveries = await runtime.db.select().from(codeWebhookDeliveries).where(eq(codeWebhookDeliveries.connectionId, connection.id));
    expect(deliveries.find(row => row.deliveryId === 'push-1')).toMatchObject({ status: 'processed', result: expect.stringContaining(`提交 dddddddd → ${issue.key}`) });
    expect(deliveries.find(row => row.deliveryId === 'push-2')).toMatchObject({ status: 'processed', result: '无需处理' });
    expect(deliveries.find(row => row.deliveryId === 'tag-1')).toMatchObject({ status: 'ignored' });

    const view = await work.getCodeReview(f.reviewer, issue.id);
    expect(view.commits).toEqual([expect.objectContaining({
      sha: commitSha, repository: 'acme/repo', author: 'octo', committedAt: expect.stringMatching(/^2026-11-03/), url: expect.stringContaining(commitSha),
    })]);
    expect(view.restrictedCommits).toBe(0);
    expect(await work.getCodeReview(f.nonReader, issue.id)).toMatchObject({ commits: [], restrictedCommits: 1 });
  });
});

describe('code link previews', () => {
  it('turns addresses of connected repositories into cards only for people who read the connection', async () => {
    const f = await fixture();
    const { issue } = await linkedIssue(f);
    const pullUrl = `${protocol.url}/acme/repo/pull/7`;
    const [pull, repository, ...rest] = await work.previewCodeLinks(f.readerWithoutDuty, {
      urls: [pullUrl, `${protocol.url}/acme/repo`, `${protocol.url}/acme/other/pull/1`, 'https://example.com/acme/repo/pull/7'],
    });
    expect(rest).toEqual([]);
    expect(pull).toMatchObject({
      url: pullUrl, kind: 'pull', provider: 'github', repository: 'acme/repo', number: 7, projectId: f.projectId, error: null,
      pull: { title: 'Provider-backed review fixture', state: 'open', author: 'octo', headBranch: 'feature/review', targetBranch: 'main' },
      issues: [{ id: issue.id, key: issue.key }],
    });
    expect(repository).toMatchObject({ kind: 'repository', repository: 'acme/repo', pull: null });
    expect(await work.previewCodeLinks(f.nonReader, { urls: [pullUrl] })).toEqual([]);
  });
});

describe('PR deliverables met by code signals', () => {
  async function activeLinkedIssue(f: Fixture) {
    const { issue } = await linkedIssue(f);
    await runtime.db.update(issues).set({ status: 'active', assigneeId: f.manager.personId, assignmentStatus: 'accepted' }).where(eq(issues.id, issue.id));
    return issue;
  }
  const leaveActive = (actor: Actor, issueId: string) => work.checkIssueTransition(actor, issueId, { status: 'review' });

  it('keeps work in its stage until a linked PR is merged with required checks passed, and unmet again when checks fail', async () => {
    const f = await fixture();
    await work.createDeliverableSlot(f.manager, f.projectId, { stage: 'active', name: '代码合并', description: '合并到 main 且 CI 通过' });
    const issue = await activeLinkedIssue(f);

    await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    const blocked = await leaveActive(f.manager, issue.id);
    expect(blocked.blockers).toEqual(expect.arrayContaining([expect.objectContaining({
      code: 'DELIVERABLE_MISSING', items: [expect.objectContaining({ title: '代码合并', key: '', stage: 'active' })], resolution: '关联并合并 PR，等待必需检查通过',
    })]));
    await expect(work.transitionIssue(f.manager, issue.id, { version: issue.rowVersion, status: 'review' }))
      .rejects.toMatchObject({ code: 'TRANSITION_BLOCKED', details: { blockers: expect.arrayContaining([expect.objectContaining({ code: 'DELIVERABLE_MISSING' })]) } });
    expect((await work.getIssueDeliverables(f.reviewer, issue.id)).items[0]).toMatchObject({ satisfied: false, satisfiedBy: null, detail: '#7：尚未合并', pulls: [] });

    protocol.merged = true;
    protocol.checkConclusion = 'failure';
    await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    expect((await leaveActive(f.manager, issue.id)).blockers.map(blocker => blocker.code)).toContain('DELIVERABLE_MISSING');
    expect((await work.getIssueDeliverables(f.reviewer, issue.id)).items[0]).toMatchObject({ satisfied: false, detail: '#7：必需检查未通过' });

    protocol.checkConclusion = 'success';
    await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    const met = await work.getIssueDeliverables(f.reviewer, issue.id);
    expect(met.items[0]).toMatchObject({ satisfied: true, satisfiedBy: 'code_signal', detail: null, restricted: false, pulls: [expect.objectContaining({ number: 7, title: protocol.title })] });
    expect(met.stages).toEqual([{ stage: 'active', total: 1, satisfied: 1, required: 1, requiredSatisfied: 1 }]);
    // Repository content stays with readers; the member who is not one learns only that it is met.
    expect((await work.getIssueDeliverables(f.nonReader, issue.id)).items[0]).toMatchObject({ satisfied: true, satisfiedBy: 'code_signal', pulls: [], detail: null, restricted: true });
    expect((await leaveActive(f.manager, issue.id)).blockers.map(blocker => blocker.code)).not.toContain('DELIVERABLE_MISSING');

    // A failing check on a new head, or evidence waiting for a refresh, puts it back to unmet without anything stored.
    protocol.headSha = shaB;
    protocol.checkConclusion = 'failure';
    await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    expect((await work.getIssueDeliverables(f.nonReader, issue.id)).items[0]).toMatchObject({ satisfied: false, restricted: true, detail: null });
    protocol.checkConclusion = 'success';
    await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });
    await runtime.db.update(codePullLinks).set({ refreshGeneration: sql`${codePullLinks.refreshGeneration} + 1` }).where(eq(codePullLinks.issueId, issue.id));
    expect((await work.getIssueDeliverables(f.reviewer, issue.id)).items[0]).toMatchObject({ satisfied: false, detail: '#7：代码信息还没更新，请稍后再看' });
    await work.refreshCodeReview(f.reviewer, issue.id, { version: issue.rowVersion });

    const notificationService = new NotificationService(runtime);
    const notifyingWork = new WorkService(runtime, notificationService);
    notificationService.registerSourceOwner(createWorkNotificationSourceOwner(notifyingWork));
    notificationService.sealSourceOwners();
    const moved = await notifyingWork.transitionIssue(f.manager, issue.id, { version: issue.rowVersion, status: 'review' });
    expect(moved.status).toBe('review');
    // Moving back is not leaving forward: an unmet slot never stops a send-back.
    protocol.checkConclusion = 'failure';
    await work.refreshCodeReview(f.reviewer, issue.id, { version: moved.rowVersion });
    expect((await work.checkIssueTransition(f.manager, issue.id, { status: 'active' })).blockers.map(blocker => blocker.code)).not.toContain('DELIVERABLE_MISSING');
  });

  it('says a PR deliverable cannot be met until the project connects a repository', async () => {
    const f = await fixture();
    await work.createDeliverableSlot(f.manager, f.projectId, { stage: 'active', name: '代码合并' });
    const issue = await work.createIssue(f.manager, f.projectId, {
      title: '没有仓库的工作项', body: '说明', acceptance: '验收标准', priority: 'medium', estimateHours: 1, targetDate: null,
      reviewerId: f.reviewer.personId, acceptorId: f.acceptor.personId,
    });
    await runtime.db.update(issues).set({ status: 'active', assigneeId: f.manager.personId, assignmentStatus: 'accepted' }).where(eq(issues.id, issue.id));
    const view = await work.getIssueDeliverables(f.reviewer, issue.id);
    expect(view.codeConnected).toBe(false);
    expect(view.items[0]).toMatchObject({ satisfied: false, detail: '项目还没有连接代码仓库' });
    expect((await leaveActive(f.manager, issue.id)).blockers).toEqual(expect.arrayContaining([expect.objectContaining({
      code: 'DELIVERABLE_MISSING', resolution: expect.stringContaining('项目还没有连接代码仓库'),
    })]));

    // A switched-off connection does not count either; a switched-on one brings the usual next step back.
    const { connection } = await linkedIssue(f);
    await runtime.db.update(codeConnections).set({ enabled: false, rowVersion: sql`${codeConnections.rowVersion} + 1` }).where(eq(codeConnections.id, connection.id));
    expect((await work.getIssueDeliverables(f.reviewer, issue.id)).codeConnected).toBe(false);
    await runtime.db.update(codeConnections).set({ enabled: true, rowVersion: sql`${codeConnections.rowVersion} + 1` }).where(eq(codeConnections.id, connection.id));
    expect((await work.getIssueDeliverables(f.reviewer, issue.id))).toMatchObject({ codeConnected: true, items: [expect.objectContaining({ detail: '还没有关联 PR' })] });
    expect((await leaveActive(f.manager, issue.id)).blockers).toEqual(expect.arrayContaining([expect.objectContaining({
      code: 'DELIVERABLE_MISSING', resolution: '关联并合并 PR，等待必需检查通过',
    })]));
  });

  it('applies slots only to the types they name, ignores switched-off or optional ones, and still reads on frozen work', async () => {
    const f = await fixture();
    const bugsOnly = await work.createDeliverableSlot(f.manager, f.projectId, { stage: 'active', name: '缺陷修复 PR', issueKinds: ['bug'] });
    const issue = await activeLinkedIssue(f);
    expect((await work.getIssueDeliverables(f.manager, issue.id)).items).toEqual([]);
    expect((await leaveActive(f.manager, issue.id)).blockers.map(blocker => blocker.code)).not.toContain('DELIVERABLE_MISSING');

    const widened = await work.updateDeliverableSlot(f.manager, f.projectId, bugsOnly.id, { version: bugsOnly.rowVersion, issueKinds: ['feature', 'bug'] });
    expect((await leaveActive(f.manager, issue.id)).blockers.map(blocker => blocker.code)).toContain('DELIVERABLE_MISSING');
    const { after } = await work.updateDeliverableSlot(f.manager, f.projectId, bugsOnly.id, { version: widened.after.rowVersion, required: false });
    expect((await leaveActive(f.manager, issue.id)).blockers.map(blocker => blocker.code)).not.toContain('DELIVERABLE_MISSING');
    expect((await work.getIssueDeliverables(f.manager, issue.id)).stages).toEqual([{ stage: 'active', total: 1, satisfied: 0, required: 0, requiredSatisfied: 0 }]);
    await work.updateDeliverableSlot(f.manager, f.projectId, bugsOnly.id, { version: after.rowVersion, required: true, archived: true });
    expect((await work.getIssueDeliverables(f.manager, issue.id)).items).toEqual([]);
    expect((await leaveActive(f.manager, issue.id)).blockers.map(blocker => blocker.code)).not.toContain('DELIVERABLE_MISSING');

    // Members cannot set slots up; leaving forward is held, cancelling is not.
    await expect(work.createDeliverableSlot(f.reviewer, f.projectId, { stage: 'review', name: '不允许' })).rejects.toMatchObject({ status: 403 });
    await work.createDeliverableSlot(f.manager, f.projectId, { stage: 'planned', name: '设计评审 PR' });
    await runtime.db.update(issues).set({ status: 'planned' }).where(eq(issues.id, issue.id));
    expect((await work.checkIssueTransition(f.manager, issue.id, { status: 'active' })).blockers.map(blocker => blocker.code)).toContain('DELIVERABLE_MISSING');
    expect((await work.checkIssueTransition(f.manager, issue.id, { status: 'cancelled' })).blockers.map(blocker => blocker.code)).not.toContain('DELIVERABLE_MISSING');

    const current = await work.getIssue(f.manager, issue.id);
    await work.freezeIssue(f.manager, issue.id, { version: current.rowVersion, reason: '等待客户确认' });
    const frozen = await work.getIssueDeliverables(f.nonReader, issue.id);
    expect(frozen.items).toEqual([expect.objectContaining({ name: '设计评审 PR', stage: 'planned', satisfied: false })]);
  });
});
