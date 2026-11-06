import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Actor } from '@yfp/contracts';
import {
  codeConnections,
  codeObservations,
  codePullLinks,
  codeWebhookDeliveries,
  issues,
  projectKeyAliases,
  projects,
  decryptCodePlatformCredential,
  encryptCodePlatformCredential,
  type Runtime,
} from '@yfp/database';
import { and, desc, eq, inArray, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { recordDomainEvent, type DomainEvent, type DomainEventSubscriber } from './domain-events.js';
import { linkCodePull, refreshCodeReview } from './code-review.js';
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
  kind: 'pull_request' | 'checks' | 'ping' | 'other';
  action: 'opened' | 'updated' | 'merged' | 'closed' | 'reopened' | 'ready' | null;
  numbers: number[];
  title: string;
  body: string;
  branch: string;
  author: string | null;
  draft: boolean;
};

export type CodeWebhookView = {
  configured: boolean;
  path: string;
  autoAdvance: boolean;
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
    if (event === 'Pipeline Hook') {
      const number = positive(record(payload.merge_request).iid);
      return { ...empty, kind: 'checks', numbers: number ? [number] : [] };
    }
    return empty;
  }
  if (event === 'ping') return { ...empty, kind: 'ping' };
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
  if (event === 'check_suite' || event === 'check_run' || event === 'status') {
    const suite = record(payload.check_suite ?? payload.check_run);
    const pulls = Array.isArray(suite.pull_requests) ? suite.pull_requests : [];
    return { ...empty, kind: 'checks', numbers: pulls.map(pull => positive(record(pull).number)).filter((number): number is number => number !== null) };
  }
  return empty;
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
export class CodeWebhookService {
  constructor(private readonly runtime: Runtime, private readonly work: WorkService) {}

  async receive(connectionId: string, rawBody: Buffer | undefined, headers: Headers): Promise<{ accepted: boolean; duplicate: boolean }> {
    if (!rawBody || rawBody.length === 0) throw new DomainError(400, 'WEBHOOK_BODY_REQUIRED', '缺少 Webhook 内容');
    const [connection] = await this.runtime.db.select().from(codeConnections).where(eq(codeConnections.id, connectionId));
    if (!connection || !connection.enabled) throw new DomainError(404, 'CODE_CONNECTION_NOT_FOUND', '代码连接不存在或已停用');
    if (!connection.webhookSecretEncrypted) throw new DomainError(403, 'WEBHOOK_NOT_CONFIGURED', '该代码连接尚未启用 Webhook');
    if (!verifyCodeWebhook(connection.provider, decryptCodePlatformCredential(connection.webhookSecretEncrypted), rawBody, headers)) {
      throw new DomainError(401, 'WEBHOOK_SIGNATURE_INVALID', 'Webhook 签名无效');
    }
    let payload: Record<string, unknown>;
    try {
      payload = record(JSON.parse(rawBody.toString('utf8')));
    } catch {
      throw new DomainError(400, 'WEBHOOK_BODY_INVALID', 'Webhook 内容须为 JSON');
    }
    const event = codeWebhookEvent(connection.provider, headers);
    const normalized = normalizeCodeEvent(connection.provider, event, payload);
    const deliveryId = header(headers, 'x-github-delivery') ?? header(headers, 'x-gitlab-event-uuid') ?? header(headers, 'x-gitea-delivery')
      ?? createHash('sha256').update(rawBody).digest('hex');
    return this.runtime.db.transaction(async tx => {
      const [row] = await tx.insert(codeWebhookDeliveries).values({
        tenantId: connection.tenantId, connectionId, deliveryId: deliveryId.slice(0, 200), event: event.slice(0, 100),
        action: normalized.action, pullNumber: normalized.numbers[0] ?? null, payload,
        status: normalized.kind === 'pull_request' || normalized.kind === 'checks' ? 'received' : 'ignored',
        ...(normalized.kind === 'pull_request' || normalized.kind === 'checks' ? {} : { result: normalized.kind === 'ping' ? '连通性测试' : '不处理的事件类型', processedAt: new Date().toISOString() }),
      }).onConflictDoNothing({ target: [codeWebhookDeliveries.connectionId, codeWebhookDeliveries.deliveryId] }).returning({ id: codeWebhookDeliveries.id, status: codeWebhookDeliveries.status });
      if (!row) return { accepted: true, duplicate: true };
      if (row.status === 'received') {
        await recordDomainEvent(tx, {
          tenantId: connection.tenantId, type: 'code.webhook_received', actorId: null, via: 'webhook',
          subject: { owner: 'work', type: 'code_connection', id: connectionId },
          payload: { deliveryId: row.id, provider: connection.provider, ...normalized },
        });
      }
      return { accepted: true, duplicate: false };
    });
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
    if (!delivery || delivery.status !== 'received') return;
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
          await this.refresh(actor, issueId, notes);
          if (connection.autoAdvance && normalized.kind === 'pull_request' && !normalized.draft
            && (normalized.action === 'opened' || normalized.action === 'ready' || normalized.action === 'merged' || normalized.action === 'reopened')) {
            await this.advance(connection, normalized.author, issueId, notes);
          }
        }
        if (linked.length === 0) notes.push(`#${number} 未关联工作项`);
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
      if (await this.refresh({ tenantId: row.tenantId, personId: row.creatorId }, row.issueId, []).catch(() => false)) refreshed += 1;
    }
    return refreshed;
  }

  /** Open work items of the connection's project named by key (current or earlier prefix) in the PR. */
  private async issuesNamed(tenantId: string, projectId: string, event: NormalizedCodeEvent): Promise<string[]> {
    const keys = mentionedIssueKeys(event.title, event.body, event.branch);
    if (keys.length === 0) return [];
    const [project] = await this.runtime.db.select({ key: projects.key }).from(projects).where(and(eq(projects.tenantId, tenantId), eq(projects.id, projectId)));
    const aliases = await this.runtime.db.select({ key: projectKeyAliases.key }).from(projectKeyAliases)
      .where(and(eq(projectKeyAliases.tenantId, tenantId), eq(projectKeyAliases.projectId, projectId)));
    const prefixes = new Set([project?.key, ...aliases.map(alias => alias.key)].filter(Boolean));
    const numbers = keys.filter(key => prefixes.has(key.prefix)).map(key => key.number);
    if (numbers.length === 0) return [];
    const rows = await this.runtime.db.select({ id: issues.id }).from(issues).where(and(
      eq(issues.tenantId, tenantId), eq(issues.projectId, projectId), inArray(issues.number, numbers),
    ));
    return rows.map(row => row.id);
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
  private async refresh(actor: Actor, issueId: string, notes: string[]): Promise<boolean> {
    const [issue] = await this.runtime.db.select({ key: issues.key, rowVersion: issues.rowVersion, status: issues.status }).from(issues)
      .where(and(eq(issues.tenantId, actor.tenantId), eq(issues.id, issueId)));
    if (!issue || issue.status === 'done' || issue.status === 'cancelled') return false;
    const before = await this.failingChecks(actor.tenantId, issueId);
    try {
      await refreshCodeReview(this.runtime, this.work, actor, issueId, { version: issue.rowVersion });
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      notes.push(`${issue.key} 未能刷新代码证据：${error.message}`);
      return false;
    }
    const newlyFailing = [...(await this.failingChecks(actor.tenantId, issueId)).entries()].filter(([id]) => !before.has(id)).map(([, label]) => label);
    if (newlyFailing.length === 0) return true;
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
      .innerJoin(codeObservations, and(
        eq(codeObservations.tenantId, codePullLinks.tenantId), eq(codeObservations.linkId, codePullLinks.id),
        eq(codeObservations.generation, codePullLinks.observationGeneration),
      ))
      .where(and(eq(codePullLinks.tenantId, tenantId), eq(codePullLinks.issueId, issueId), eq(codePullLinks.active, true)));
    const failing = new Map<string, string>();
    for (const row of rows) {
      for (const check of row.snapshot.checks) {
        if (check.state === 'failure') failing.set(`${row.linkId}:${check.name}:${check.sha}`, `#${row.number} ${check.name}`);
      }
    }
    return failing;
  }

  /** Submits the item for review as its assignee, only when the PR author's linked account is that assignee. */
  private async advance(connection: typeof codeConnections.$inferSelect, author: string | null, issueId: string, notes: string[]): Promise<void> {
    if (!author) return;
    const [issue] = await this.runtime.db.select().from(issues).where(and(eq(issues.tenantId, connection.tenantId), eq(issues.id, issueId)));
    if (!issue || issue.status !== 'active' || !issue.assigneeId) return;
    const host = new URL(connection.instanceUrl).host;
    const personId = await new CodeAccountStore(this.runtime).personFor(connection.tenantId, connection.provider, host, author);
    if (personId !== issue.assigneeId) {
      notes.push(`${issue.key} 未自动提交审核：PR 作者 ${author} 不是已绑定账号的执行人`);
      return;
    }
    try {
      await this.work.transitionIssue({ tenantId: connection.tenantId, personId }, issueId, { status: 'review', version: issue.rowVersion });
      notes.push(`${issue.key} 已自动提交审核`);
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      notes.push(`${issue.key} 未能提交审核：${error.message}`);
    }
  }

  /** Webhook settings and the latest deliveries of a connection, for project managers. */
  async view(actor: Actor, connectionId: string): Promise<CodeWebhookView> {
    const connection = await this.managedConnection(actor, connectionId);
    const deliveries = await this.runtime.db.select().from(codeWebhookDeliveries)
      .where(and(eq(codeWebhookDeliveries.tenantId, actor.tenantId), eq(codeWebhookDeliveries.connectionId, connectionId)))
      .orderBy(desc(codeWebhookDeliveries.receivedAt)).limit(20);
    return {
      configured: Boolean(connection.webhookSecretEncrypted),
      path: `/api/v1/hooks/code/${connectionId}`,
      autoAdvance: connection.autoAdvance,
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

  async setAutoAdvance(actor: Actor, connectionId: string, enabled: boolean): Promise<CodeWebhookView> {
    await this.managedConnection(actor, connectionId);
    await this.runtime.db.update(codeConnections).set({ autoAdvance: enabled, updatedAt: new Date().toISOString() })
      .where(and(eq(codeConnections.tenantId, actor.tenantId), eq(codeConnections.id, connectionId)));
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
