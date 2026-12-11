import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Actor, StatusRuleTrigger } from '@yfp/contracts';
import {
  codeCommitRefs,
  codeConnections,
  codeObservations,
  codePlatformInstances,
  codePullLinks,
  codePullRequests,
  codeRepositories,
  codeWebhookDeliveries,
  issues,
  projectKeyAliases,
  projects,
  decryptCodePlatformCredential,
  encryptCodePlatformCredential,
  type Runtime,
} from '@yfp/database';
import { and, desc, eq, inArray, isNull, lt, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { recordDomainEvent, type DomainEvent, type DomainEventSubscriber } from './domain-events.js';
import { connectionAccess, currentObservation, linkCodePull, refreshCodeReview } from './code-review.js';
import { getCodePlatform } from './code-platform.js';
import { personForAccount, recordPullRequest, repositoryById, type PullEventSource } from './code-repositories.js';
import { CodeAccountStore } from './people-profile.js';
import type { WorkService } from './work.js';

type HeaderValue = string | string[] | undefined;
type Headers = Record<string, HeaderValue>;
type Provider = 'github' | 'gitlab' | 'gitea';

/** Links not observed for this long are refreshed by polling. */
const POLL_STALE_MS = 15 * 60_000;
/** Work items refreshed per polling run, to stay within platform rate limits. */
const POLL_BATCH = 50;

/** A provider event reduced to what the work-item side needs. */
export type NormalizedCodeEvent = {
  kind: 'pull_request' | 'checks' | 'push' | 'deployment' | 'ping' | 'other';
  action: 'opened' | 'updated' | 'merged' | 'closed' | 'reopened' | 'ready' | null;
  numbers: number[];
  title: string;
  body: string;
  branch: string;
  author: string | null;
  draft: boolean;
  /** Deployment events: where and what was deployed, and how it ended. */
  deployment?: { environment: string; state: string; ref: string; sha: string; at: string | null };
};

export type CodeWebhookView = {
  configured: boolean;
  path: string;
  autoAdvance: boolean;
  /** The organization already receives this repository's events through the instance webhook. */
  instanceWebhookConfigured: boolean;
  deliveries: Array<{ id: string; event: string; action: string | null; pullNumber: number | null; status: string; result: string | null; receivedAt: string }>;
};

function header(headers: Headers, name: string): string | null {
  const value = headers[name.toLowerCase()];
  const first = Array.isArray(value) ? value[0] : value;
  return first?.trim() || null;
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** GitHub and Gitea sign the raw body with HMAC-SHA256; GitLab echoes the secret token. */
export function verifyCodeWebhook(provider: Provider, secret: string, rawBody: Buffer, headers: Headers): boolean {
  if (provider === 'gitlab') {
    const token = header(headers, 'x-gitlab-token');
    return Boolean(token && safeEqual(token, secret));
  }
  const digest = createHmac('sha256', secret).update(rawBody).digest('hex');
  const github = header(headers, 'x-hub-signature-256');
  if (github && safeEqual(github, `sha256=${digest}`)) return true;
  const gitea = provider === 'gitea' ? header(headers, 'x-gitea-signature') : null;
  return Boolean(gitea && safeEqual(gitea, digest));
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function positive(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function codeWebhookEvent(provider: Provider, headers: Headers): string {
  return header(headers, provider === 'github' ? 'x-github-event' : provider === 'gitlab' ? 'x-gitlab-event' : 'x-gitea-event') ?? 'unknown';
}

/** Normalizes pull/merge-request and check events of the three platforms. */
export function normalizeCodeEvent(provider: Provider, event: string, payload: Record<string, unknown>): NormalizedCodeEvent {
  const empty: NormalizedCodeEvent = { kind: 'other', action: null, numbers: [], title: '', body: '', branch: '', author: null, draft: false };
  if (provider === 'gitlab') {
    if (event === 'Merge Request Hook') {
      const attributes = record(payload.object_attributes);
      const number = positive(attributes.iid);
      const action = text(attributes.action);
      return {
        kind: 'pull_request',
        action: action === 'open' ? 'opened' : action === 'merge' ? 'merged' : action === 'close' ? 'closed' : action === 'reopen' ? 'reopened' : 'updated',
        numbers: number ? [number] : [],
        title: text(attributes.title), body: text(attributes.description), branch: text(attributes.source_branch),
        author: text(record(payload.user).username) || null, draft: attributes.draft === true || attributes.work_in_progress === true,
      };
    }
    if (event === 'Push Hook') return pushEvent(empty, payload);
    if (event === 'Deployment Hook') {
      return { ...empty, kind: 'deployment', deployment: {
        environment: text(payload.environment), state: text(payload.status), ref: text(payload.ref), sha: text(payload.sha),
        at: timestamp(payload.status_changed_at),
      } };
    }
    if (event === 'Pipeline Hook') {
      const number = positive(record(payload.merge_request).iid);
      return { ...empty, kind: 'checks', numbers: number ? [number] : [] };
    }
    return empty;
  }
  if (event === 'ping') return { ...empty, kind: 'ping' };
  if (event === 'push') return pushEvent(empty, payload);
  if (event === 'pull_request') {
    const pull = record(payload.pull_request);
    const number = positive(pull.number) ?? positive(payload.number);
    const action = text(payload.action);
    return {
      kind: 'pull_request',
      action: action === 'opened' ? 'opened'
        : action === 'closed' ? (pull.merged === true ? 'merged' : 'closed')
          : action === 'reopened' ? 'reopened'
            : action === 'ready_for_review' ? 'ready'
              : 'updated',
      numbers: number ? [number] : [],
      title: text(pull.title), body: text(pull.body), branch: text(record(pull.head).ref),
      author: text(record(pull.user).login) || null, draft: pull.draft === true,
    };
  }
  if (event === 'deployment_status') {
    const deployment = record(payload.deployment);
    const status = record(payload.deployment_status);
    return { ...empty, kind: 'deployment', deployment: {
      environment: text(status.environment) || text(deployment.environment), state: text(status.state), ref: text(deployment.ref),
      sha: text(deployment.sha), at: timestamp(status.created_at),
    } };
  }
  if (event === 'check_suite' || event === 'check_run' || event === 'status') {
    const suite = record(payload.check_suite ?? payload.check_run);
    const pulls = Array.isArray(suite.pull_requests) ? suite.pull_requests : [];
    return { ...empty, kind: 'checks', numbers: pulls.map(pull => positive(record(pull).number)).filter((number): number is number => number !== null) };
  }
  return empty;
}

/** A platform time (ISO, or GitLab's `2026-11-10 10:00:00 +0800`) as ISO, or null when it cannot be read. */
function timestamp(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  const parsed = Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{4}$/.test(raw) ? raw.replace(' ', 'T').replace(/ ([+-]\d{2})(\d{2})$/, '$1:$2') : raw);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

/** Pushes to branches; tag pushes and anything else are not tracked. */
function pushEvent(empty: NormalizedCodeEvent, payload: Record<string, unknown>): NormalizedCodeEvent {
  const ref = text(payload.ref);
  return ref.startsWith('refs/heads/') ? { ...empty, kind: 'push', branch: ref.slice('refs/heads/'.length) } : empty;
}

export type PushedCommit = { sha: string; message: string; url: string | null; login: string | null; name: string | null; committedAt: string | null };
/** At most this many commits of one push are looked at. */
const PUSH_COMMIT_LIMIT = 100;

/**
 * The commits a branch push carries and, where the platform says, how many the push had in all: GitLab and Gitea
 * send only some of them (GitLab 20) and report the total; GitHub sends them without a total.
 */
export function pushedCommits(provider: Provider, payload: Record<string, unknown>): { commits: PushedCommit[]; total: number | null } {
  const listed = Array.isArray(payload.commits) ? payload.commits : [];
  const commits = listed.slice(0, PUSH_COMMIT_LIMIT).flatMap(raw => {
    const commit = record(raw);
    const sha = text(commit.id);
    if (!/^[0-9a-f]{7,64}$/i.test(sha)) return [];
    const author = record(commit.author);
    // GitLab commits name their author without a username; the pusher's username stands in for their own commits.
    const login = text(author.username) || (provider === 'gitlab' && text(author.email) && text(author.email) === text(payload.user_email)
      ? text(payload.user_username) : '');
    const timestamp = text(commit.timestamp);
    return [{
      sha: sha.toLowerCase(), message: text(commit.message), url: text(commit.url) || null,
      login: login || null, name: text(author.name) || null, committedAt: timestamp && !Number.isNaN(Date.parse(timestamp)) ? timestamp : null,
    }];
  });
  const total = positive(provider === 'gitlab' ? payload.total_commits_count : payload.total_commits);
  return { commits, total: total ?? (listed.length > PUSH_COMMIT_LIMIT ? listed.length : null) };
}

/** The repository an event names: the platform's repository (GitLab project) id and its current `owner/repo`. */
export function eventRepository(provider: Provider, payload: Record<string, unknown>): { id: string | null; name: string | null } {
  const source = provider === 'gitlab' ? record(payload.project) : record(payload.repository);
  const id = positive(source.id) ?? (provider === 'gitlab' ? positive(payload.project_id) : null);
  const name = text(provider === 'gitlab' ? source.path_with_namespace : source.full_name);
  return { id: id ? String(id) : null, name: name || null };
}

/** Work-item keys such as `PAY-12` mentioned in a PR's title, description or branch (`feature/pay-12-refund`). */
export function mentionedIssueKeys(...texts: string[]): Array<{ prefix: string; number: number }> {
  const found = new Map<string, { prefix: string; number: number }>();
  for (const value of texts) {
    for (const match of value.matchAll(/(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{1,9})-(\d{1,9})(?![0-9])/g)) {
      const prefix = match[1]!.toUpperCase();
      const number = Number(match[2]);
      found.set(`${prefix}-${number}`, { prefix, number });
    }
  }
  return [...found.values()];
}

/**
 * Receives code-platform webhooks: verifies the signature with the connection's secret, stores each delivery once
 * and hands it to the `code.webhook_received` domain event, so processing happens outside the HTTP request.
 */
/** PR actions that can trigger status rules; a reopened PR counts as opened again. */
const pullTriggers: Partial<Record<NonNullable<NormalizedCodeEvent['action']>, StatusRuleTrigger>> = {
  opened: 'pr_opened', reopened: 'pr_opened', ready: 'pr_ready', merged: 'pr_merged',
};

export class CodeWebhookService {
  constructor(private readonly runtime: Runtime, private readonly work: WorkService) {}

  async receive(connectionId: string, rawBody: Buffer | undefined, headers: Headers): Promise<{ accepted: boolean; duplicate: boolean }> {
    if (!rawBody || rawBody.length === 0) throw new DomainError(400, 'WEBHOOK_BODY_REQUIRED', '缺少 Webhook 内容');
    const [connection] = await this.runtime.db.select().from(codeConnections).where(eq(codeConnections.id, connectionId));
    if (!connection || !connection.enabled) throw new DomainError(404, 'CODE_CONNECTION_NOT_FOUND', '代码连接不存在或已停用');
    if (!connection.webhookSecretEncrypted) throw new DomainError(403, 'WEBHOOK_NOT_CONFIGURED', '该代码连接尚未启用 Webhook');
    const delivery = this.verified(connection.provider, connection.webhookSecretEncrypted, rawBody, headers);
    return this.runtime.db.transaction(async tx => {
      await noteRename(tx, connection.tenantId, connection.repositoryId, eventRepository(connection.provider, delivery.payload));
      return { accepted: true, duplicate: !await this.store(tx, connection.tenantId, connection.provider, delivery, { connectionId, instanceId: null }) };
    });
  }

  /**
   * Receives a webhook configured once on the platform for every repository of an instance (an organization,
   * group or user hook) and stores one delivery per enabled connection of that repository.
   */
  async receiveForInstance(instanceId: string, rawBody: Buffer | undefined, headers: Headers): Promise<{ accepted: boolean; duplicate: boolean; connections: number }> {
    if (!rawBody || rawBody.length === 0) throw new DomainError(400, 'WEBHOOK_BODY_REQUIRED', '缺少 Webhook 内容');
    const [instance] = await this.runtime.db.select().from(codePlatformInstances).where(eq(codePlatformInstances.id, instanceId));
    if (!instance || !instance.enabled) throw new DomainError(404, 'CODE_PLATFORM_INSTANCE_NOT_FOUND', '代码平台实例不存在或已停用');
    if (!instance.webhookSecretEncrypted) throw new DomainError(403, 'WEBHOOK_NOT_CONFIGURED', '该代码平台实例尚未启用 Webhook');
    const delivery = this.verified(instance.provider, instance.webhookSecretEncrypted, rawBody, headers);
    const named = eventRepository(instance.provider, delivery.payload);
    // The platform id decides once a repository has one; the name only routes to repositories still without it.
    const matches = named.id || named.name ? await this.runtime.db.select({ id: codeRepositories.id }).from(codeRepositories).where(and(
      eq(codeRepositories.tenantId, instance.tenantId), eq(codeRepositories.instanceId, instance.id),
      or(
        ...(named.id ? [eq(codeRepositories.externalId, named.id)] : []),
        ...(named.name ? [and(isNull(codeRepositories.externalId), sql`lower(${codeRepositories.name}) = lower(${named.name})`)] : []),
      ),
    )) : [];
    const connections = matches.length === 0 ? [] : await this.runtime.db.select({ id: codeConnections.id }).from(codeConnections).where(and(
      eq(codeConnections.tenantId, instance.tenantId), eq(codeConnections.instanceId, instance.id), eq(codeConnections.enabled, true),
      inArray(codeConnections.repositoryId, matches.map(row => row.id)),
    ));
    return this.runtime.db.transaction(async tx => {
      for (const match of matches) await noteRename(tx, instance.tenantId, match.id, named);
      if (connections.length === 0) {
        const stored = await this.store(tx, instance.tenantId, instance.provider, delivery, { connectionId: null, instanceId: instance.id });
        return { accepted: true, duplicate: !stored, connections: 0 };
      }
      let fresh = 0;
      for (const connection of connections) {
        if (await this.store(tx, instance.tenantId, instance.provider, delivery, { connectionId: connection.id, instanceId: instance.id })) fresh += 1;
      }
      return { accepted: true, duplicate: fresh === 0, connections: connections.length };
    });
  }

  private verified(provider: Provider, secretEncrypted: string, rawBody: Buffer, headers: Headers) {
    if (!verifyCodeWebhook(provider, decryptCodePlatformCredential(secretEncrypted), rawBody, headers)) {
      throw new DomainError(401, 'WEBHOOK_SIGNATURE_INVALID', 'Webhook 签名无效');
    }
    let payload: Record<string, unknown>;
    try {
      payload = record(JSON.parse(rawBody.toString('utf8')));
    } catch {
      throw new DomainError(400, 'WEBHOOK_BODY_INVALID', 'Webhook 内容须为 JSON');
    }
    const event = codeWebhookEvent(provider, headers);
    const deliveryId = header(headers, 'x-github-delivery') ?? header(headers, 'x-gitlab-event-uuid') ?? header(headers, 'x-gitea-delivery')
      ?? createHash('sha256').update(rawBody).digest('hex');
    return { payload, event, deliveryId, normalized: normalizeCodeEvent(provider, event, payload) };
  }

  /** Stores the delivery once per target; false when it was already stored. A delivery naming no connection is only kept. */
  private async store(
    tx: Parameters<Parameters<Runtime['db']['transaction']>[0]>[0],
    tenantId: string,
    provider: Provider,
    delivery: ReturnType<CodeWebhookService['verified']>,
    target: { connectionId: string | null; instanceId: string | null },
  ): Promise<boolean> {
    const { normalized } = delivery;
    const tracked = normalized.kind === 'pull_request' || normalized.kind === 'checks' || normalized.kind === 'push' || normalized.kind === 'deployment';
    const handled = target.connectionId !== null && tracked;
    const ignoredResult = normalized.kind === 'ping' ? '连通性测试'
      : target.connectionId === null && tracked ? '没有项目连接该仓库'
        : '不处理的事件类型';
    const values = {
      tenantId, ...target, deliveryId: delivery.deliveryId.slice(0, 200), event: delivery.event.slice(0, 100),
      action: normalized.action, pullNumber: normalized.numbers[0] ?? null, payload: delivery.payload,
      status: handled ? 'received' as const : 'ignored' as const,
      ...(handled ? {} : { result: ignoredResult, processedAt: new Date().toISOString() }),
    };
    const [row] = target.connectionId === null
      ? await tx.insert(codeWebhookDeliveries).values(values)
        .onConflictDoNothing({ target: [codeWebhookDeliveries.instanceId, codeWebhookDeliveries.deliveryId], where: sql`${codeWebhookDeliveries.connectionId} is null` })
        .returning({ id: codeWebhookDeliveries.id, status: codeWebhookDeliveries.status })
      : await tx.insert(codeWebhookDeliveries).values(values)
        .onConflictDoNothing({ target: [codeWebhookDeliveries.connectionId, codeWebhookDeliveries.deliveryId] })
        .returning({ id: codeWebhookDeliveries.id, status: codeWebhookDeliveries.status });
    if (!row) return false;
    if (row.status === 'received') {
      await recordDomainEvent(tx, {
        tenantId, type: 'code.webhook_received', actorId: null, via: 'webhook',
        subject: { owner: 'work', type: 'code_connection', id: target.connectionId! },
        payload: { deliveryId: row.id, provider, ...normalized },
      });
    }
    return true;
  }

  /**
   * Handles stored deliveries: links PRs to the work items they name (as the connection's creator), refreshes the
   * code evidence of linked items and, when the connection allows it, moves the assignee's active item to review
   * once their PR is ready or merged.
   */
  subscriber(): DomainEventSubscriber {
    return { name: 'code-webhooks', types: ['code.webhook_received'], handle: event => this.process(event) };
  }

  private async process(event: DomainEvent): Promise<void> {
    const deliveryId = typeof event.payload.deliveryId === 'string' ? event.payload.deliveryId : null;
    if (!deliveryId) return;
    const [delivery] = await this.runtime.db.select().from(codeWebhookDeliveries)
      .where(and(eq(codeWebhookDeliveries.tenantId, event.tenantId), eq(codeWebhookDeliveries.id, deliveryId)));
    if (!delivery || delivery.status !== 'received' || !delivery.connectionId) return;
    const [connection] = await this.runtime.db.select().from(codeConnections)
      .where(and(eq(codeConnections.tenantId, event.tenantId), eq(codeConnections.id, delivery.connectionId)));
    const finish = (status: 'processed' | 'ignored' | 'failed', result: string) => this.runtime.db.update(codeWebhookDeliveries)
      .set({ status, result: result.slice(0, 2000), processedAt: new Date().toISOString() })
      .where(and(eq(codeWebhookDeliveries.id, delivery.id), eq(codeWebhookDeliveries.status, 'received')));
    if (!connection?.enabled) { await finish('ignored', '代码连接已停用'); return; }
    const normalized = normalizeCodeEvent(connection.provider, delivery.event, delivery.payload);
    const actor: Actor = { tenantId: event.tenantId, personId: connection.createdBy };
    const notes: string[] = [];
    try {
      if (normalized.kind === 'push') await this.recordCommits(connection, normalized.branch, delivery.payload, notes);
      if (normalized.deployment) await this.deployed(connection, normalized.deployment, notes);
      for (const number of normalized.numbers) {
        if (normalized.kind === 'pull_request') {
          for (const issueId of await this.issuesNamed(connection.tenantId, connection.projectId, normalized)) {
            await this.linkIfMissing(actor, issueId, connection.id, number, notes);
          }
        }
        const linked = await this.runtime.db.select({ issueId: codePullLinks.issueId }).from(codePullLinks).where(and(
          eq(codePullLinks.tenantId, connection.tenantId), eq(codePullLinks.connectionId, connection.id),
          eq(codePullLinks.number, number), eq(codePullLinks.active, true),
        ));
        for (const { issueId } of linked) {
          await this.refresh(actor, issueId, notes, 'webhook');
          const trigger = normalized.kind === 'pull_request' && !normalized.draft ? pullTriggers[normalized.action ?? 'updated'] : undefined;
          if (connection.autoAdvance && trigger) await this.advance(connection, trigger, normalized.author, issueId, notes);
          // For automations that follow a merge (a release item, say); each delivery is processed once.
          if (normalized.kind === 'pull_request' && normalized.action === 'merged') {
            await recordDomainEvent(this.runtime.db, {
              tenantId: connection.tenantId, type: 'code.pull_merged', actorId: null, via: 'webhook',
              subject: { owner: 'work', type: 'issue', id: issueId }, payload: { connectionId: connection.id, number },
            });
          }
        }
        if (linked.length === 0) {
          notes.push(`#${number} 未关联工作项`);
          if (normalized.kind === 'pull_request') await this.recordUnlinked(connection, number, notes);
        }
      }
      await finish('processed', notes.join('；') || '无需处理');
    } catch (error) {
      await finish('failed', error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Polling fallback: refreshes PRs linked to open work items that nothing has observed for a while, as each
   * connection's creator. Links kept fresh by webhooks are skipped, so polling only fills the gaps.
   */
  async poll(now = new Date(), limit = POLL_BATCH): Promise<number> {
    const staleBefore = new Date(now.getTime() - POLL_STALE_MS).toISOString();
    const links = await this.runtime.db.select({
      tenantId: codePullLinks.tenantId, issueId: codePullLinks.issueId, creatorId: codeConnections.createdBy,
    }).from(codePullLinks)
      .innerJoin(codeConnections, and(eq(codeConnections.tenantId, codePullLinks.tenantId), eq(codeConnections.id, codePullLinks.connectionId)))
      .innerJoin(issues, and(eq(issues.tenantId, codePullLinks.tenantId), eq(issues.id, codePullLinks.issueId)))
      .where(and(
        eq(codePullLinks.active, true),
        eq(codeConnections.enabled, true),
        notInArray(issues.status, ['done', 'cancelled']),
        or(isNull(codePullLinks.lastObservedAt), lt(codePullLinks.lastObservedAt, staleBefore)),
      ))
      // Random order keeps links that keep failing from starving the rest.
      .orderBy(sql`random()`)
      .limit(limit * 3);
    const rows = [...new Map(links.map(link => [`${link.tenantId}:${link.issueId}`, link])).values()].slice(0, limit);
    let refreshed = 0;
    for (const row of rows) {
      if (await this.refresh({ tenantId: row.tenantId, personId: row.creatorId }, row.issueId, [], 'refresh').catch(() => false)) refreshed += 1;
    }
    return refreshed;
  }

  /** Keeps the PR record of a PR no work item links current with one read of its own facts. */
  private async recordUnlinked(connection: typeof codeConnections.$inferSelect, number: number, notes: string[]): Promise<void> {
    const db = this.runtime.db;
    try {
      const summary = await getCodePlatform(connection.provider).readPullSummary(await connectionAccess(db, connection), number);
      await db.transaction(async tx => recordPullRequest(tx, await repositoryById(tx, connection.tenantId, connection.repositoryId), connection, summary, 'webhook'));
      notes.push(`#${number} 已记录`);
    } catch (error) {
      notes.push(`#${number} 未能读取：${error instanceof DomainError ? error.message : '代码平台请求失败'}`);
    }
  }

  /** Work items of the connection's project named by key (current or earlier prefix) in the PR. */
  private async issuesNamed(tenantId: string, projectId: string, event: NormalizedCodeEvent): Promise<string[]> {
    return (await this.issuesForKeys(tenantId, projectId, mentionedIssueKeys(event.title, event.body, event.branch))).map(row => row.id);
  }

  private async issuesForKeys(tenantId: string, projectId: string, keys: Array<{ prefix: string; number: number }>): Promise<Array<{ id: string; key: string }>> {
    if (keys.length === 0) return [];
    const [project] = await this.runtime.db.select({ key: projects.key }).from(projects).where(and(eq(projects.tenantId, tenantId), eq(projects.id, projectId)));
    const aliases = await this.runtime.db.select({ key: projectKeyAliases.key }).from(projectKeyAliases)
      .where(and(eq(projectKeyAliases.tenantId, tenantId), eq(projectKeyAliases.projectId, projectId)));
    const prefixes = new Set([project?.key, ...aliases.map(alias => alias.key)].filter(Boolean));
    const numbers = keys.filter(key => prefixes.has(key.prefix)).map(key => key.number);
    if (numbers.length === 0) return [];
    return this.runtime.db.select({ id: issues.id, key: issues.key }).from(issues).where(and(
      eq(issues.tenantId, tenantId), eq(issues.projectId, projectId), inArray(issues.number, numbers),
    ));
  }

  /**
   * Records the pushed commits whose messages name work items of the connection's project. Commit references are
   * informational, so the signed push is taken as it is, without reading the platform.
   */
  private async recordCommits(connection: typeof codeConnections.$inferSelect, branch: string, payload: Record<string, unknown>, notes: string[]): Promise<void> {
    const { commits, total } = pushedCommits(connection.provider, payload);
    const people = new Map<string, string | null>();
    for (const commit of commits) {
      const named = await this.issuesForKeys(connection.tenantId, connection.projectId, mentionedIssueKeys(commit.message));
      if (named.length === 0) continue;
      if (commit.login && !people.has(commit.login)) people.set(commit.login, await personForAccount(this.runtime.db, connection.tenantId, connection, commit.login));
      const summary = commit.message.split('\n')[0]!.trim().slice(0, 500) || commit.sha.slice(0, 12);
      const recorded = await this.runtime.db.insert(codeCommitRefs).values(named.map(issue => ({
        tenantId: connection.tenantId, repositoryId: connection.repositoryId, issueId: issue.id, sha: commit.sha, branch: branch.slice(0, 500),
        summary, url: commit.url, authorLogin: commit.login, authorName: commit.name?.slice(0, 200) ?? null,
        authorPersonId: commit.login ? people.get(commit.login) ?? null : null, committedAt: commit.committedAt,
      }))).onConflictDoNothing().returning({ issueId: codeCommitRefs.issueId });
      const keys = named.filter(issue => recorded.some(row => row.issueId === issue.id)).map(issue => issue.key);
      if (keys.length > 0) notes.push(`提交 ${commit.sha.slice(0, 8)} → ${keys.join('、')}`);
    }
    if (total !== null && total > commits.length) notes.push(`推送共 ${total} 个提交，只收到 ${commits.length} 个，其余未记录`);
  }

  private async linkIfMissing(actor: Actor, issueId: string, connectionId: string, number: number, notes: string[]): Promise<void> {
    const [issue] = await this.runtime.db.select().from(issues).where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
    if (!issue) return;
    const [existing] = await this.runtime.db.select({ id: codePullLinks.id }).from(codePullLinks).where(and(
      eq(codePullLinks.tenantId, actor.tenantId), eq(codePullLinks.issueId, issueId), eq(codePullLinks.connectionId, connectionId),
      eq(codePullLinks.number, number), eq(codePullLinks.active, true),
    ));
    if (existing) return;
    try {
      await linkCodePull(this.runtime, this.work, actor, issueId, { connectionId, number, version: issue.rowVersion });
      notes.push(`${issue.key} 已关联 #${number}`);
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      notes.push(`${issue.key} 未能关联：${error.message}`);
    }
  }

  /** Refreshes the item's code evidence; false when it could not. */
  private async refresh(actor: Actor, issueId: string, notes: string[], source: PullEventSource): Promise<boolean> {
    const [issue] = await this.runtime.db.select({ key: issues.key, rowVersion: issues.rowVersion, status: issues.status }).from(issues)
      .where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
    if (!issue || issue.status === 'done' || issue.status === 'cancelled') return false;
    const before = await this.failingChecks(actor.tenantId, issueId);
    try {
      await refreshCodeReview(this.runtime, this.work, actor, issueId, { version: issue.rowVersion }, source);
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      notes.push(`${issue.key} 未能刷新代码证据：${error.message}`);
      return false;
    }
    const newlyFailing = [...(await this.failingChecks(actor.tenantId, issueId)).entries()].filter(([id]) => !before.has(id)).map(([, label]) => label);
    if (newlyFailing.length === 0) {
      notes.push(`${issue.key} 已刷新代码证据`);
      return true;
    }
    notes.push(`${issue.key} 检查失败：${newlyFailing.join('、')}`);
    await recordDomainEvent(this.runtime.db, {
      tenantId: actor.tenantId, type: 'code.checks_failed', actorId: null, via: 'webhook',
      subject: { owner: 'work', type: 'issue', id: issueId }, payload: { checks: newlyFailing },
    });
    await this.work.notifyCodeChecksFailed(actor, issueId, newlyFailing).catch(() => undefined);
    return true;
  }

  /** Failing checks of the latest observation of each active link, keyed by link, check and commit. */
  private async failingChecks(tenantId: string, issueId: string): Promise<Map<string, string>> {
    const rows = await this.runtime.db.select({ linkId: codePullLinks.id, number: codePullLinks.number, snapshot: codeObservations.snapshot }).from(codePullLinks)
      .innerJoin(codeObservations, currentObservation)
      .where(and(eq(codePullLinks.tenantId, tenantId), eq(codePullLinks.issueId, issueId), eq(codePullLinks.active, true)));
    const failing = new Map<string, string>();
    for (const row of rows) {
      for (const check of row.snapshot.checks) {
        if (check.state === 'failure') failing.set(`${row.linkId}:${check.name}:${check.sha}`, `#${row.number} ${check.name}`);
      }
    }
    return failing;
  }

  /**
   * After a successful deployment, applies the project's deployment rules to the open work whose linked PR was merged
   * into the deployed branch before the deployment, or whose merge commit is the one deployed.
   */
  private async deployed(connection: typeof codeConnections.$inferSelect, deployment: NonNullable<NormalizedCodeEvent['deployment']>, notes: string[]): Promise<void> {
    const where = `部署到 ${deployment.environment || '未命名环境'}`;
    if (deployment.state !== 'success') { notes.push(`${where}：状态为 ${deployment.state || '未知'}，不推进工作项`); return; }
    if (!connection.autoAdvance) { notes.push(`${where}：代码连接未开启按状态规则推进`); return; }
    if (!deployment.ref && !deployment.sha) { notes.push(`${where}：事件没有分支或提交，无法判断包含哪些工作`); return; }
    const deployedAt = deployment.at ?? new Date().toISOString();
    const rows = await this.runtime.db.selectDistinct({ issueId: codePullLinks.issueId }).from(codePullRequests)
      .innerJoin(codePullLinks, and(
        eq(codePullLinks.tenantId, codePullRequests.tenantId), eq(codePullLinks.connectionId, connection.id),
        eq(codePullLinks.number, codePullRequests.number), eq(codePullLinks.active, true),
      ))
      .innerJoin(issues, and(eq(issues.tenantId, codePullLinks.tenantId), eq(issues.id, codePullLinks.issueId)))
      .where(and(
        eq(codePullRequests.tenantId, connection.tenantId), eq(codePullRequests.repositoryId, connection.repositoryId), eq(codePullRequests.state, 'merged'),
        notInArray(issues.status, ['done', 'cancelled']),
        or(
          deployment.ref ? and(eq(codePullRequests.baseBranch, deployment.ref), lte(codePullRequests.mergedAt, deployedAt)) : undefined,
          deployment.sha ? eq(codePullRequests.mergeCommitSha, deployment.sha) : undefined,
        ),
      ));
    if (rows.length === 0) { notes.push(`${where}：没有已合并进这次部署的关联工作项`); return; }
    for (const { issueId } of rows) {
      const note = await this.work.applyStatusRules(connection.tenantId, issueId, 'deployment_succeeded', { environment: deployment.environment });
      if (note) notes.push(note);
    }
  }

  /** Moves the item by the project's status rules; the PR author's linked account decides rules that require the assignee's own PR. */
  private async advance(connection: typeof codeConnections.$inferSelect, trigger: StatusRuleTrigger, author: string | null, issueId: string, notes: string[]): Promise<void> {
    const host = new URL(connection.instanceUrl).host;
    const authorPersonId = author ? await new CodeAccountStore(this.runtime).personFor(connection.tenantId, connection.provider, host, author) : null;
    const note = await this.work.applyStatusRules(connection.tenantId, issueId, trigger, { authorPersonId });
    if (note) notes.push(note);
  }

  /** Webhook settings and the latest deliveries of a connection, for project managers. */
  async view(actor: Actor, connectionId: string): Promise<CodeWebhookView> {
    const connection = await this.managedConnection(actor, connectionId);
    const [instance] = await this.runtime.db.select({ secret: codePlatformInstances.webhookSecretEncrypted, enabled: codePlatformInstances.enabled })
      .from(codePlatformInstances).where(and(eq(codePlatformInstances.tenantId, actor.tenantId), eq(codePlatformInstances.id, connection.instanceId)));
    const deliveries = await this.runtime.db.select().from(codeWebhookDeliveries)
      .where(and(eq(codeWebhookDeliveries.tenantId, actor.tenantId), eq(codeWebhookDeliveries.connectionId, connectionId)))
      .orderBy(desc(codeWebhookDeliveries.receivedAt)).limit(20);
    return {
      configured: Boolean(connection.webhookSecretEncrypted),
      path: `/api/v1/hooks/code/${connectionId}`,
      autoAdvance: connection.autoAdvance,
      instanceWebhookConfigured: Boolean(instance?.enabled && instance.secret),
      deliveries: deliveries.map(row => ({
        id: row.id, event: row.event, action: row.action, pullNumber: row.pullNumber, status: row.status, result: row.result, receivedAt: row.receivedAt,
      })),
    };
  }

  /** Creates or replaces the webhook secret; the plain secret is shown only in this response. */
  async rotateSecret(actor: Actor, connectionId: string): Promise<{ secret: string; view: CodeWebhookView }> {
    await this.managedConnection(actor, connectionId);
    const secret = randomBytes(24).toString('base64url');
    await this.runtime.db.update(codeConnections).set({ webhookSecretEncrypted: encryptCodePlatformCredential(secret), updatedAt: new Date().toISOString() })
      .where(and(eq(codeConnections.tenantId, actor.tenantId), eq(codeConnections.id, connectionId)));
    return { secret, view: await this.view(actor, connectionId) };
  }

  /** Lets the connection's PR events drive the project's status rules; a strict project without rules gets the default ones. */
  async setAutoAdvance(actor: Actor, connectionId: string, enabled: boolean): Promise<CodeWebhookView> {
    const connection = await this.managedConnection(actor, connectionId);
    await this.runtime.db.update(codeConnections).set({ autoAdvance: enabled, updatedAt: new Date().toISOString() })
      .where(and(eq(codeConnections.tenantId, actor.tenantId), eq(codeConnections.id, connectionId)));
    if (enabled) await this.work.ensureDefaultStatusRules(actor, connection.projectId);
    return this.view(actor, connectionId);
  }

  private async managedConnection(actor: Actor, connectionId: string) {
    const [connection] = await this.runtime.db.select().from(codeConnections)
      .where(and(eq(codeConnections.tenantId, actor.tenantId), eq(codeConnections.id, connectionId)));
    if (!connection) throw new DomainError(404, 'CODE_CONNECTION_NOT_FOUND', '代码连接不存在');
    await this.work.requireWritableProject(actor, connection.projectId, true);
    return connection;
  }
}

/**
 * Takes a rename from a verified event: the repository row whose platform id the event names gets the event's name.
 * Rows without an id yet are left to the repository sync, which reads them first.
 */
async function noteRename(
  tx: Parameters<Parameters<Runtime['db']['transaction']>[0]>[0],
  tenantId: string,
  repositoryId: string,
  named: { id: string | null; name: string | null },
): Promise<void> {
  if (!named.id || !named.name) return;
  await tx.update(codeRepositories).set({ name: named.name.slice(0, 500), updatedAt: new Date().toISOString() }).where(and(
    eq(codeRepositories.tenantId, tenantId), eq(codeRepositories.id, repositoryId),
    eq(codeRepositories.externalId, named.id), ne(codeRepositories.name, named.name),
  ));
}
