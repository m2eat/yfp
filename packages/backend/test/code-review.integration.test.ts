import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  auditEvents,
  closeRuntime,
  codeConnections,
  codeObservations,
  codePullLinks,
  codeReviewDecisions,
  codeWebhookDeliveries,
  createRuntime,
  domainEvents,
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
import type { Actor } from '@yfp/contracts';
import { WorkService } from '../src/work.js';
import { CodeWebhookService, mentionedIssueKeys, normalizeCodeEvent, verifyCodeWebhook } from '../src/code-webhooks.js';
import { NotificationService } from '../src/notifications.js';
import { createWorkNotificationSourceOwner } from '../src/notification-source-owners.js';
import { clearTestModuleState } from './module-fixtures.js';
import { projectGrant } from '../../../test/authorization-fixtures.js';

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
  url = '';

  constructor() {
    this.server = createServer((request, response) => {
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
    if (url.pathname === '/api/v3/repos/acme/repo') return this.json(response, {
      id: 1, full_name: 'acme/repo', html_url: `${this.url}/acme/repo`, default_branch: 'main',
    });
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
        number: 7, html_url: `${this.url}/acme/repo/pull/7`, title: 'Provider-backed review fixture', changed_files: 1,
        state: this.merged ? 'closed' : 'open', merged: this.merged, merged_at: this.merged ? '2026-11-02T00:00:00.000Z' : null,
        merge_commit_sha: this.merged ? this.headSha : null,
        head: { sha: this.headSha, ref: 'feature/review' }, base: { sha: baseSha, ref: 'main' },
      });
    }
    if (url.pathname === '/api/v3/repos/acme/repo/pulls/7/files') {
      return this.json(response, [{ filename: 'src/review.ts', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1 @@\n+review' }]);
    }
    if (url.pathname === '/api/v3/repos/acme/repo/pulls/7/reviews') return this.json(response, []);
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
  protocol.merged = false;
  protocol.checkConclusion = 'success';
  for (const tenantId of tenantIds) await runtime.db.transaction(async tx => {
    await clearTestModuleState(tx, tenantId);
    await tx.delete(codeReviewDecisions).where(eq(codeReviewDecisions.tenantId, tenantId));
    await tx.delete(codeObservations).where(eq(codeObservations.tenantId, tenantId));
    await tx.delete(codePullLinks).where(eq(codePullLinks.tenantId, tenantId));
    await tx.delete(codeWebhookDeliveries).where(eq(codeWebhookDeliveries.tenantId, tenantId));
    await tx.delete(personCodeAccounts).where(eq(personCodeAccounts.tenantId, tenantId));
    await tx.delete(notificationDeliveries).where(eq(notificationDeliveries.tenantId, tenantId));
    await tx.delete(notifications).where(eq(notifications.tenantId, tenantId));
    await tx.delete(codeConnections).where(eq(codeConnections.tenantId, tenantId));
    await tx.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
    await tx.delete(issues).where(eq(issues.tenantId, tenantId));
    await tx.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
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
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '代码评审项目' });
  await runtime.db.insert(people).values([
    { id: manager.personId, tenantId, name: '项目负责人' },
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
  return { tenantId, projectId, manager, reviewer, acceptor, readerWithoutDuty, nonReader };
}

async function linkedIssue(f: Fixture) {
  const connection = await work.createCodeConnection(f.manager, f.projectId, {
    provider: 'github', name: 'Loopback GitHub', instanceUrl: protocol.url, repository: 'acme/repo', token: 'private-token',
    readerIds: [f.manager.personId, f.reviewer.personId, f.acceptor.personId, f.readerWithoutDuty.personId], targetBranch: 'main',
    requiredChecks: [{ name: 'verify', publisher: 'app:9' }], checksExemptionReason: '', enabled: true, authorized: true,
  });
  const issue = await work.createIssue(f.manager, f.projectId, {
    title: '关联代码的严格工作项', body: '不复制仓库内容', acceptance: '通过合并、检查和本地审核', priority: 'normal', estimateHours: 1, targetDate: null,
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
      targetBranch: connection.targetBranch, requiredChecks: connection.requiredChecks,
      checksExemptionReason: connection.checksExemptionReason, enabled: connection.enabled, authorized: true,
    });
    expect(unchanged.version).toBe(connection.version);
    const after = await work.getCodeReview(f.reviewer, issue.id);
    expect(after.contentHash).toBe(preview.contentHash);
    expect(after.links[0]?.observation?.id).toBe(preview.links[0]?.observation?.id);
  });

  it('fences an older overlapping refresh and rejects stale SHA/check previews without exposing repository evidence to non-readers', async () => {
    const f = await fixture();
    const { issue } = await linkedIssue(f);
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
    await expect(work.transitionIssue(f.acceptor, issue.id, { version: issue.rowVersion, status: 'done' }))
      .rejects.toMatchObject({ code: 'CODE_TECHNICAL_REVIEWER_REVOKED' });
    await runtime.db.update(memberships).set({ duties: ['reviewer'] }).where(and(
      eq(memberships.tenantId, f.tenantId), eq(memberships.projectId, f.projectId), eq(memberships.personId, f.reviewer.personId),
    ));
    await expect(work.transitionIssue(f.manager, issue.id, { version: issue.rowVersion, status: 'done' }))
      .rejects.toMatchObject({ code: 'DESIGNATED_ACCEPTOR_REQUIRED' });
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
      targetBranch: 'main',
      observation: expect.objectContaining({ snapshot: expect.objectContaining({ headSha: shaA }) }),
    })]);
    const disabled = await work.updateCodeConnection(f.manager, connection.id, {
      version: connection.version,
      name: connection.name,
      readerIds: connection.readerIds.filter(readerId => readerId !== f.acceptor.personId),
      targetBranch: 'release',
      requiredChecks: connection.requiredChecks,
      checksExemptionReason: '',
      enabled: false,
      authorized: true,
    });
    const frozenAfterPolicyChange = await work.getCodeDecisionEvidence(f.manager, issue.id, approved.id);
    expect(frozenAfterPolicyChange.links[0]?.targetBranch).toBe('main');
    await expect(work.getCodeDecisionEvidence(f.acceptor, issue.id, approved.id))
      .rejects.toMatchObject({ code: 'CODE_REPOSITORY_READER_REQUIRED' });
    await expect(work.refreshCodeReview(f.manager, issue.id, { version: done.rowVersion })).rejects.toMatchObject({ code: 'CODE_CONNECTION_DISABLED' });
    expect((await work.getCodeReview(f.manager, issue.id)).links[0]?.observation).not.toBeNull();
    expect(disabled.enabled).toBe(false);

    const simple = await work.createIssue(f.manager, f.projectId, {
      title: '无代码关联的简洁协作', body: '', acceptance: '完成', priority: 'normal', estimateHours: null, targetDate: null,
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
  });

  it('links the PR named by key, ignores duplicates and, when allowed, submits the assignee\'s item for review', async () => {
    const f = await fixture();
    const notificationService = new NotificationService(runtime);
    const notifyingWork = new WorkService(runtime, notificationService);
    notificationService.registerSourceOwner(createWorkNotificationSourceOwner(notifyingWork));
    notificationService.sealSourceOwners();
    const webhooks = new CodeWebhookService(runtime, notifyingWork);
    const connection = await work.createCodeConnection(f.manager, f.projectId, {
      provider: 'github', name: 'Loopback GitHub', instanceUrl: protocol.url, repository: 'acme/repo', token: 'private-token',
      readerIds: [f.manager.personId, f.reviewer.personId, f.acceptor.personId], targetBranch: 'main',
      requiredChecks: [{ name: 'verify', publisher: 'app:9' }], checksExemptionReason: '', enabled: true, authorized: true,
    });
    const issue = await work.createIssue(f.manager, f.projectId, {
      title: '退款', body: '', acceptance: '可退款', priority: 'normal', estimateHours: 1, targetDate: null,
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
    expect(processed?.result).toContain(`${issue.key} 已自动提交审核`);
    const [after] = await runtime.db.select({ status: issues.status }).from(issues).where(eq(issues.id, issue.id));
    expect(after?.status).toBe('review');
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
});
