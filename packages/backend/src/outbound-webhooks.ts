import { createHmac, randomBytes } from 'node:crypto';
import type { Actor } from '@yfp/contracts';
import {
  decryptCodePlatformCredential,
  encryptCodePlatformCredential,
  outboundWebhookDeliveries,
  outboundWebhooks,
  type Runtime,
} from '@yfp/database';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DomainError } from './errors.js';
import { hasOrganizationAdmin } from './grants.js';
import type { DomainEvent, DomainEventSubscriber } from './domain-events.js';

const TIMEOUT_MS = 10_000;

export const outboundWebhookInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  url: z.string().trim().min(1).max(2000),
  eventTypes: z.array(z.string().trim().regex(/^(\*|[a-z][a-z0-9_.]*\*?)$/, '事件类型形如 work.create_issue、work.* 或 *')).min(1).max(30),
  enabled: z.boolean().default(true),
}).strict();
export type OutboundWebhookInput = z.input<typeof outboundWebhookInputSchema>;

export type OutboundWebhookView = {
  id: string; name: string; url: string; eventTypes: string[]; enabled: boolean;
  recent: Array<{ eventId: number; eventType: string; status: string; httpStatus: number | null; error: string | null; attemptedAt: string }>;
};

/** Internal http(s) endpoints are fine (on-premises deployments); credentials, link-local and unspecified hosts are not. */
export function normalizeOutboundUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new DomainError(400, 'OUTBOUND_WEBHOOK_URL_INVALID', '回调地址无效');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new DomainError(400, 'OUTBOUND_WEBHOOK_URL_INVALID', '回调地址必须以 http:// 或 https:// 开头');
  if (url.username || url.password) throw new DomainError(400, 'OUTBOUND_WEBHOOK_URL_INVALID', '回调地址不能包含凭据');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const ipv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) ? host.split('.').map(Number) : null;
  if ((ipv4?.[0] === 169 && ipv4[1] === 254) || /^fe[89ab][0-9a-f]:/.test(host) || host === '0.0.0.0' || host === '::') {
    throw new DomainError(400, 'OUTBOUND_WEBHOOK_URL_UNSAFE', '回调地址不能使用链路本地或未指定地址');
  }
  const loopback = host === 'localhost' || host.endsWith('.localhost') || host === '::1' || ipv4?.[0] === 127;
  if (loopback && process.env.OUTBOUND_WEBHOOK_ALLOW_LOOPBACK !== 'true' && process.env.NODE_ENV !== 'test') {
    throw new DomainError(400, 'OUTBOUND_WEBHOOK_URL_UNSAFE', '本机地址需由系统管理员开启 OUTBOUND_WEBHOOK_ALLOW_LOOPBACK 后才能使用');
  }
  return url.toString();
}

function matches(patterns: string[], type: string): boolean {
  return patterns.some(pattern => pattern === '*' || (pattern.endsWith('*') ? type.startsWith(pattern.slice(0, -1)) : pattern === type));
}

/** Signature header value for a body: `sha256=<hex HMAC>`, the same scheme GitHub uses. */
export function outboundSignature(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

/**
 * Pushes domain events to endpoints the organization configures, signed with each endpoint's secret. Each
 * (endpoint, event) pair is delivered at most once; a failed endpoint makes the dispatcher retry the event.
 */
export class OutboundWebhookService {
  constructor(private readonly runtime: Runtime, private readonly fetcher: typeof fetch = fetch) {}

  subscriber(): DomainEventSubscriber {
    return { name: 'outbound-webhooks', types: ['*'], handle: event => this.deliver(event) };
  }

  private async deliver(event: DomainEvent): Promise<void> {
    const hooks = await this.runtime.db.select().from(outboundWebhooks)
      .where(and(eq(outboundWebhooks.tenantId, event.tenantId), eq(outboundWebhooks.enabled, true)));
    const failures: string[] = [];
    // An endpoint only receives events that happened after it was set up.
    for (const hook of hooks.filter(candidate => matches(candidate.eventTypes, event.type) && Date.parse(candidate.createdAt) <= Date.parse(event.occurredAt))) {
      const [done] = await this.runtime.db.select({ status: outboundWebhookDeliveries.status }).from(outboundWebhookDeliveries)
        .where(and(eq(outboundWebhookDeliveries.webhookId, hook.id), eq(outboundWebhookDeliveries.eventId, event.id)));
      if (done?.status === 'delivered') continue;
      const body = JSON.stringify({
        id: event.id, type: event.type, occurredAt: event.occurredAt, subject: event.subject,
        actorId: event.actorId, via: event.via, payload: event.payload,
      });
      let httpStatus: number | null = null;
      let error: string | null = null;
      try {
        const response = await this.fetcher(hook.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'user-agent': 'yfp-webhooks/1',
            'x-yfp-event': event.type,
            'x-yfp-delivery': String(event.id),
            'x-yfp-signature-256': outboundSignature(decryptCodePlatformCredential(hook.secretEncrypted), body),
          },
          body,
          redirect: 'manual',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        httpStatus = response.status;
        if (response.status < 200 || response.status >= 300) error = `HTTP ${response.status}`;
      } catch (failure) {
        error = failure instanceof Error ? failure.message.slice(0, 500) : '请求失败';
      }
      await this.runtime.db.insert(outboundWebhookDeliveries).values({
        tenantId: event.tenantId, webhookId: hook.id, eventId: event.id, eventType: event.type,
        status: error ? 'failed' : 'delivered', httpStatus, error,
      }).onConflictDoUpdate({
        target: [outboundWebhookDeliveries.webhookId, outboundWebhookDeliveries.eventId],
        set: { status: error ? 'failed' : 'delivered', httpStatus, error, attempts: sql`${outboundWebhookDeliveries.attempts} + 1`, attemptedAt: new Date().toISOString() },
      });
      if (error) failures.push(`${hook.name}: ${error}`);
    }
    if (failures.length > 0) throw new Error(failures.join('; '));
  }

  /** Enabled endpoints by name only, for anyone choosing one for an automation; the address and secret stay with administrators. */
  async options(actor: Actor): Promise<Array<{ id: string; name: string }>> {
    return this.runtime.db.select({ id: outboundWebhooks.id, name: outboundWebhooks.name }).from(outboundWebhooks)
      .where(and(eq(outboundWebhooks.tenantId, actor.tenantId), eq(outboundWebhooks.enabled, true))).orderBy(outboundWebhooks.createdAt);
  }

  /** Where an automation's webhook action would post, by name and host, without sending; null when it is gone. */
  async automationTarget(tenantId: string, webhookId: string): Promise<{ name: string; host: string | null; enabled: boolean } | null> {
    const [hook] = await this.runtime.db.select({ name: outboundWebhooks.name, url: outboundWebhooks.url, enabled: outboundWebhooks.enabled }).from(outboundWebhooks)
      .where(and(eq(outboundWebhooks.tenantId, tenantId), eq(outboundWebhooks.id, webhookId)));
    if (!hook) return null;
    let host: string | null = null;
    try {
      host = new URL(hook.url).host;
    } catch {
      host = null;
    }
    return { name: hook.name, host, enabled: hook.enabled };
  }

  /**
   * Posts an automation's message to one endpoint, signed like event deliveries (`x-yfp-event: automation.webhook`).
   * Sent once, right away; a failure is the automation step's failure, recorded in its run, not retried.
   */
  async sendAutomation(tenantId: string, webhookId: string, payload: Record<string, unknown>): Promise<string> {
    const [hook] = await this.runtime.db.select().from(outboundWebhooks)
      .where(and(eq(outboundWebhooks.tenantId, tenantId), eq(outboundWebhooks.id, webhookId)));
    if (!hook) throw new DomainError(404, 'OUTBOUND_WEBHOOK_NOT_FOUND', '出站 Webhook 不存在或已被删除');
    if (!hook.enabled) throw new DomainError(409, 'OUTBOUND_WEBHOOK_DISABLED', `出站 Webhook「${hook.name}」已停用`);
    const body = JSON.stringify({ type: 'automation.webhook', sentAt: new Date().toISOString(), ...payload });
    let response: Response;
    try {
      response = await this.fetcher(hook.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json', 'user-agent': 'yfp-webhooks/1', 'x-yfp-event': 'automation.webhook',
          'x-yfp-signature-256': outboundSignature(decryptCodePlatformCredential(hook.secretEncrypted), body),
        },
        body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (failure) {
      throw new DomainError(502, 'OUTBOUND_WEBHOOK_FAILED', `调用「${hook.name}」失败：${failure instanceof Error ? failure.message.slice(0, 200) : '请求失败'}`);
    }
    if (response.status < 200 || response.status >= 300) throw new DomainError(502, 'OUTBOUND_WEBHOOK_FAILED', `调用「${hook.name}」失败：HTTP ${response.status}`);
    return `已调用「${hook.name}」（HTTP ${response.status}）`;
  }

  async list(actor: Actor): Promise<OutboundWebhookView[]> {
    await this.requireAdmin(actor);
    const hooks = await this.runtime.db.select().from(outboundWebhooks).where(eq(outboundWebhooks.tenantId, actor.tenantId))
      .orderBy(outboundWebhooks.createdAt);
    return Promise.all(hooks.map(async hook => ({
      id: hook.id, name: hook.name, url: hook.url, eventTypes: hook.eventTypes, enabled: hook.enabled,
      recent: (await this.runtime.db.select().from(outboundWebhookDeliveries).where(eq(outboundWebhookDeliveries.webhookId, hook.id))
        .orderBy(desc(outboundWebhookDeliveries.attemptedAt)).limit(10))
        .map(row => ({ eventId: row.eventId, eventType: row.eventType, status: row.status, httpStatus: row.httpStatus, error: row.error, attemptedAt: row.attemptedAt })),
    })));
  }

  /** Creates an endpoint; its secret is returned only here. */
  async create(actor: Actor, input: OutboundWebhookInput): Promise<{ secret: string; webhook: OutboundWebhookView }> {
    await this.requireAdmin(actor);
    const parsed = outboundWebhookInputSchema.parse(input);
    const secret = randomBytes(24).toString('base64url');
    const [row] = await this.runtime.db.insert(outboundWebhooks).values({
      tenantId: actor.tenantId, name: parsed.name, url: normalizeOutboundUrl(parsed.url), eventTypes: [...new Set(parsed.eventTypes)],
      enabled: parsed.enabled, secretEncrypted: encryptCodePlatformCredential(secret), createdBy: actor.personId,
    }).returning();
    return { secret, webhook: (await this.list(actor)).find(hook => hook.id === row!.id)! };
  }

  async update(actor: Actor, id: string, input: OutboundWebhookInput): Promise<OutboundWebhookView> {
    await this.requireAdmin(actor);
    const parsed = outboundWebhookInputSchema.parse(input);
    const [row] = await this.runtime.db.update(outboundWebhooks).set({
      name: parsed.name, url: normalizeOutboundUrl(parsed.url), eventTypes: [...new Set(parsed.eventTypes)], enabled: parsed.enabled,
      rowVersion: sql`${outboundWebhooks.rowVersion} + 1`,
    }).where(and(eq(outboundWebhooks.tenantId, actor.tenantId), eq(outboundWebhooks.id, id))).returning();
    if (!row) throw new DomainError(404, 'OUTBOUND_WEBHOOK_NOT_FOUND', '出站 Webhook 不存在');
    return (await this.list(actor)).find(hook => hook.id === id)!;
  }

  async remove(actor: Actor, id: string): Promise<void> {
    await this.requireAdmin(actor);
    await this.runtime.db.delete(outboundWebhooks).where(and(eq(outboundWebhooks.tenantId, actor.tenantId), eq(outboundWebhooks.id, id)));
  }

  private async requireAdmin(actor: Actor): Promise<void> {
    if (!await hasOrganizationAdmin(this.runtime.db, actor)) throw new DomainError(403, 'ORG_ADMIN_REQUIRED', '该操作需要组织管理员权限');
  }
}
