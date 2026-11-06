import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeRuntime, createRuntime, domainEventCursors, domainEventFailures, domainEvents, type Runtime } from '@yfp/database';
import { DomainEventDispatcher, recordDomainEvent, type DomainEvent } from '../src/domain-events.js';

let runtime: Runtime;
const tenantId = randomUUID();

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
}, 30_000);

beforeEach(async () => {
  // Other test files record events too; each subscriber here starts after everything already committed.
  await runtime.db.delete(domainEventFailures);
  await runtime.db.delete(domainEventCursors);
});

afterAll(async () => {
  if (runtime) await closeRuntime(runtime);
});

const subject = { owner: 'work', type: 'issue', id: randomUUID() };
const record = (type: string, payload: Record<string, unknown> = {}) =>
  recordDomainEvent(runtime.db, { tenantId, type, subject, actorId: null, via: 'system', payload });

/** A subscriber positioned after every event committed so far. */
async function subscriber(name: string, types: string[], handle: (event: DomainEvent) => Promise<void>) {
  const dispatcher = new DomainEventDispatcher(runtime);
  dispatcher.register({ name, types: ['__none__'], handle: async () => {} });
  await dispatcher.dispatch();
  const real = new DomainEventDispatcher(runtime);
  real.register({ name, types, handle });
  return real;
}

/**
 * Dispatches until `done` holds. Transactions of other test files running in parallel can hold back the snapshot
 * horizon for a moment, which delays delivery but never reorders it.
 */
async function dispatchUntil(dispatcher: DomainEventDispatcher, done: () => boolean, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!done() && Date.now() < deadline) {
    await dispatcher.dispatch();
    if (!done()) await new Promise(resolve => setTimeout(resolve, 50));
  }
}

describe('domain event dispatch', () => {
  it('delivers matching events once, in commit order', async () => {
    const seen: string[] = [];
    const dispatcher = await subscriber(`order-${randomUUID()}`, ['work.*'], async event => { if (event.tenantId === tenantId) seen.push(event.type); });
    await record('work.a');
    await record('reports.b');
    await record('work.c');
    await dispatchUntil(dispatcher, () => seen.length >= 2);
    await dispatcher.dispatch();
    expect(seen).toEqual(['work.a', 'work.c']);
  });

  it('waits for an open transaction instead of passing over its event', async () => {
    const seen: string[] = [];
    const dispatcher = await subscriber(`open-${randomUUID()}`, ['tx.*'], async event => { if (event.tenantId === tenantId) seen.push(event.type); });
    const client = await runtime.pool.connect();
    try {
      await client.query('begin');
      await client.query(`insert into domain_events (tenant_id, type, subject, via) values ($1, 'tx.slow', $2, 'system')`, [tenantId, JSON.stringify(subject)]);
      await record('tx.fast');
      await dispatcher.dispatch();
      expect(seen).toEqual([]);
      await client.query('commit');
    } finally {
      client.release();
    }
    await dispatchUntil(dispatcher, () => seen.length >= 2);
    expect(seen).toEqual(['tx.slow', 'tx.fast']);
  });

  it('retries a failing event, then records it and moves on', async () => {
    const name = `failing-${randomUUID()}`;
    let attempts = 0;
    const seen: string[] = [];
    const dispatcher = await subscriber(name, ['fail.*'], async event => {
      if (event.tenantId !== tenantId) return;
      if (event.type === 'fail.bad') { attempts += 1; throw new Error('boom'); }
      seen.push(event.type);
    });
    await record('fail.bad');
    await record('fail.good');
    await dispatchUntil(dispatcher, () => seen.length > 0);
    expect(attempts).toBe(5);
    expect(seen).toEqual(['fail.good']);
    expect(await runtime.db.select().from(domainEventFailures)).toEqual([expect.objectContaining({ subscriber: name, error: 'boom' })]);
  });
});

describe('outbound webhooks', () => {
  it('signs, delivers once per endpoint, skips older events, and records failures for retry', async () => {
    const { createServer } = await import('node:http');
    const { randomUUID: uuid } = await import('node:crypto');
    const { OutboundWebhookService, outboundSignature, normalizeOutboundUrl } = await import('../src/outbound-webhooks.js');
    const { outboundWebhooks, outboundWebhookDeliveries, people, roleGrants, tenants } = await import('@yfp/database');
    const { eq } = await import('drizzle-orm');
    const received: Array<{ headers: Record<string, unknown>; body: string }> = [];
    let status = 200;
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => { received.push({ headers: request.headers, body }); response.statusCode = status; response.end(); });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const tenant = uuid();
    const admin = { tenantId: tenant, personId: uuid() };
    await runtime.db.insert(tenants).values({ id: tenant, name: '出站测试', feishuTenantKey: `outbound_${tenant}` });
    await runtime.db.insert(people).values({ id: admin.personId, tenantId: tenant, name: '管理员' });
    await runtime.db.insert(roleGrants).values({ tenantId: tenant, personId: admin.personId, roleKey: 'identity.organization-admin', resourceType: 'identity.organization', resourceId: tenant, scopeVersion: 0 });
    const previousKey = process.env.CODE_PLATFORM_ENCRYPTION_KEY;
    process.env.CODE_PLATFORM_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64url');
    try {
      expect(() => normalizeOutboundUrl('http://169.254.169.254/latest')).toThrow();
      expect(normalizeOutboundUrl('http://ci.internal:8080/hook')).toBe('http://ci.internal:8080/hook');
      const service = new OutboundWebhookService(runtime);
      const event = (id: number, type: string, occurredAt = new Date(Date.now() + 1000).toISOString()) => ({
        id, txid: 0, tenantId: tenant, type, subject: { owner: 'work', type: 'issue', id: uuid() }, actorId: null, via: 'system' as const, payload: { n: id }, occurredAt,
      });
      const { secret, webhook } = await service.create(admin, { name: 'CI', url: `http://127.0.0.1:${port}/hook`, eventTypes: ['work.*'] });
      await service.subscriber().handle(event(1, 'reports.submitted'));
      await service.subscriber().handle(event(2, 'work.create_issue', '2000-01-01T00:00:00Z'));
      expect(received).toHaveLength(0);

      await service.subscriber().handle(event(3, 'work.create_issue'));
      await service.subscriber().handle(event(3, 'work.create_issue'));
      expect(received).toHaveLength(1);
      expect(received[0]!.headers['x-yfp-event']).toBe('work.create_issue');
      expect(received[0]!.headers['x-yfp-signature-256']).toBe(outboundSignature(secret, received[0]!.body));
      expect(JSON.parse(received[0]!.body)).toMatchObject({ id: 3, type: 'work.create_issue', payload: { n: 3 } });

      status = 500;
      await expect(service.subscriber().handle(event(4, 'work.update_issue'))).rejects.toThrow('HTTP 500');
      status = 200;
      await service.subscriber().handle(event(4, 'work.update_issue'));
      const [retried] = await runtime.db.select().from(outboundWebhookDeliveries).where(eq(outboundWebhookDeliveries.eventId, 4));
      expect(retried).toMatchObject({ status: 'delivered', attempts: 2 });
      expect((await service.list(admin))[0]?.recent.map(row => row.eventId)).toEqual([4, 3]);
      await service.remove(admin, webhook.id);
    } finally {
      if (previousKey === undefined) delete process.env.CODE_PLATFORM_ENCRYPTION_KEY; else process.env.CODE_PLATFORM_ENCRYPTION_KEY = previousKey;
      server.close();
      await runtime.db.delete(outboundWebhooks).where(eq(outboundWebhooks.tenantId, tenant));
      await runtime.db.delete(roleGrants).where(eq(roleGrants.tenantId, tenant));
      await runtime.db.delete(people).where(eq(people.tenantId, tenant));
      await runtime.db.delete(tenants).where(eq(tenants.id, tenant));
    }
  });
});
