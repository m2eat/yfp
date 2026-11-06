import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { closeRuntime, createRuntime, domainEventCursors, domainEventFailures, domainEvents, type Runtime } from '@yfp/database';
import { DomainEventDispatcher } from '../src/domain-events.js';
import { RetentionService } from '../src/retention.js';

let runtime: Runtime;

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
}, 30_000);

afterAll(async () => {
  if (runtime) await closeRuntime(runtime);
});

describe('retention', () => {
  it('purges old events only once every subscriber has passed them', async () => {
    const tenantId = randomUUID();
    const name = `retention-test-${randomUUID()}`;
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const rows = await runtime.db.insert(domainEvents).values([1, 2].map(() => ({
      tenantId, type: 'test.retention', subject: { owner: 'test', type: 'x', id: randomUUID() }, via: 'system' as const, occurredAt: old,
    }))).returning();
    const [first, second] = rows.sort((left, right) => left.id - right.id);
    const dispatcher = new DomainEventDispatcher(runtime);
    dispatcher.register({ name, types: ['test.never'], handle: async () => {} });
    const retention = new RetentionService(runtime, dispatcher);
    try {
      // Without a cursor the subscriber has not started, so nothing may go.
      expect((await retention.purge()).domainEvents).toBe(0);
      await runtime.db.insert(domainEventCursors).values({ subscriber: name, lastTxid: first!.txid, lastId: first!.id });
      await runtime.db.insert(domainEventFailures).values({ subscriber: name, eventId: first!.id, error: 'x', failedAt: new Date(Date.now() - 100 * 86_400_000).toISOString() });
      const result = await retention.purge();
      const left = await runtime.db.select({ id: domainEvents.id }).from(domainEvents).where(inArray(domainEvents.id, [first!.id, second!.id]));
      expect(left.map(row => row.id)).toEqual([second!.id]);
      expect(result.eventFailures).toBeGreaterThanOrEqual(1);
      expect(await runtime.db.select().from(domainEventFailures).where(eq(domainEventFailures.subscriber, name))).toEqual([]);
    } finally {
      await runtime.db.delete(domainEvents).where(eq(domainEvents.tenantId, tenantId));
      await runtime.db.delete(domainEventCursors).where(eq(domainEventCursors.subscriber, name));
    }
  });
});
