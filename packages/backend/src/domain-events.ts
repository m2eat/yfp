import { AsyncLocalStorage } from 'node:async_hooks';
import {
  domainEventCursors,
  domainEventFailures,
  domainEvents,
  type DomainEventSubject,
  type DomainEventVia,
  type Runtime,
} from '@yfp/database';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { ModuleTransaction } from './tenant-transaction.js';

type Executor = Runtime['db'] | ModuleTransaction;

export type DomainEventInput = {
  tenantId: string;
  type: string;
  subject: DomainEventSubject;
  actorId: string | null;
  via: DomainEventVia;
  payload?: Record<string, unknown>;
};

export type DomainEvent = Required<DomainEventInput> & { id: number; txid: number; occurredAt: string };

/** A consumer of domain events. Handlers must be idempotent: an event may be delivered again after a failure. */
export type DomainEventSubscriber = {
  name: string;
  /** Event types to receive; a trailing `*` matches a prefix (`work.*`). */
  types: readonly string[];
  handle(event: DomainEvent): Promise<void>;
};

/** Consecutive failures on one event before the subscriber records it and moves on. */
const MAX_FAILURES = 5;
const BATCH = 200;

/** The automation whose action is running, and how many automation steps down the chain its changes are. */
export type AutomationCause = { automationId: string; depth: number };
const automationCauses = new AsyncLocalStorage<AutomationCause>();

/**
 * Runs an automation's action so that every event it records carries the automation and its depth in the chain
 * (`payload.automation`), including events recorded deep inside services, such as notices a transition sends.
 */
export function withAutomationCause<T>(cause: AutomationCause, run: () => Promise<T>): Promise<T> {
  return automationCauses.run(cause, run);
}

/** How many automation steps led to this event: 0 when a person, the Agent or a platform caused it. */
export function automationDepth(event: Pick<DomainEvent, 'payload'>): number {
  const cause = event.payload.automation as { depth?: unknown } | undefined;
  return typeof cause?.depth === 'number' && Number.isInteger(cause.depth) && cause.depth > 0 ? cause.depth : 0;
}

/** Records a business fact in the caller's transaction, so it exists exactly when the change commits. */
export async function recordDomainEvent(tx: Executor, event: DomainEventInput): Promise<void> {
  const cause = automationCauses.getStore();
  const payload = cause ? { ...event.payload, automation: { id: cause.automationId, depth: cause.depth } } : event.payload ?? {};
  await tx.insert(domainEvents).values({
    tenantId: event.tenantId, type: event.type, subject: event.subject, actorId: event.actorId, via: event.via, payload,
  });
}

function matches(types: readonly string[], type: string): boolean {
  return types.some(pattern => pattern.endsWith('*') ? type.startsWith(pattern.slice(0, -1)) : pattern === type);
}

/**
 * Delivers events to each subscriber in commit-safe order. Only events of transactions older than every running
 * transaction are read, ordered by (txid, id), so a cursor never passes an event that is still being committed.
 */
export class DomainEventDispatcher {
  private readonly subscribers = new Map<string, DomainEventSubscriber>();

  constructor(private readonly runtime: Runtime) {}

  register(subscriber: DomainEventSubscriber): void {
    if (this.subscribers.has(subscriber.name)) throw new Error(`Domain event subscriber "${subscriber.name}" is already registered`);
    this.subscribers.set(subscriber.name, subscriber);
  }

  /** Delivers what is ready to every subscriber; returns how many deliveries were made. */
  subscriberNames(): string[] {
    return [...this.subscribers.keys()];
  }

  async dispatch(): Promise<number> {
    let delivered = 0;
    for (const subscriber of this.subscribers.values()) delivered += await this.dispatchTo(subscriber);
    return delivered;
  }

  private async dispatchTo(subscriber: DomainEventSubscriber): Promise<number> {
    const db = this.runtime.db;
    await db.insert(domainEventCursors).values({ subscriber: subscriber.name }).onConflictDoNothing();
    let delivered = 0;
    for (;;) {
      const [cursor] = await db.select().from(domainEventCursors).where(eq(domainEventCursors.subscriber, subscriber.name));
      const rows = await db.select().from(domainEvents).where(and(
        sql`(${domainEvents.txid}, ${domainEvents.id}) > (${cursor!.lastTxid}, ${cursor!.lastId})`,
        sql`${domainEvents.txid} < pg_snapshot_xmin(pg_current_snapshot())::text::bigint`,
      )).orderBy(asc(domainEvents.txid), asc(domainEvents.id)).limit(BATCH);
      if (rows.length === 0) return delivered;
      for (const row of rows) {
        const event = row as DomainEvent;
        if (matches(subscriber.types, event.type)) {
          try {
            await subscriber.handle(event);
            delivered += 1;
          } catch (error) {
            const message = error instanceof Error ? error.message.slice(0, 1000) : String(error).slice(0, 1000);
            const failures = (cursor!.failures ?? 0) + 1;
            if (failures < MAX_FAILURES) {
              await db.update(domainEventCursors).set({ failures, lastError: message, updatedAt: new Date().toISOString() })
                .where(eq(domainEventCursors.subscriber, subscriber.name));
              return delivered;
            }
            await db.insert(domainEventFailures).values({ subscriber: subscriber.name, eventId: event.id, error: message });
          }
        }
        await db.update(domainEventCursors).set({
          lastTxid: event.txid, lastId: event.id, failures: 0, lastError: null, updatedAt: new Date().toISOString(),
        }).where(eq(domainEventCursors.subscriber, subscriber.name));
        cursor!.lastTxid = event.txid;
        cursor!.lastId = event.id;
        cursor!.failures = 0;
      }
      if (rows.length < BATCH) return delivered;
    }
  }
}
