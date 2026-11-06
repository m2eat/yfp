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
