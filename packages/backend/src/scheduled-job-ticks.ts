import type { ModuleJobKey } from '@yfp/contracts';
import { scheduledJobTicks, type Runtime } from '@yfp/database';
import { eq, sql } from 'drizzle-orm';

/**
 * Runs one scheduled wake and records how it went. The summary a wake returns must not name any tenant's data:
 * every organization's administrators see it.
 */
export async function recordScheduledTick(runtime: Runtime, key: ModuleJobKey, wake: () => Promise<void | string | number>): Promise<void> {
  const startedAt = new Date().toISOString();
  await runtime.db.insert(scheduledJobTicks).values({ key, startedAt, status: 'running' })
    .onConflictDoUpdate({ target: scheduledJobTicks.key, set: { startedAt, finishedAt: null, status: 'running' } });
  try {
    const result = await wake();
    const detail = typeof result === 'number' ? `处理 ${result} 项` : result ?? '';
    const finishedAt = new Date().toISOString();
    await runtime.db.update(scheduledJobTicks).set({
      finishedAt, status: 'succeeded', detail: detail.slice(0, 300), error: null, consecutiveFailures: 0, lastSucceededAt: finishedAt,
    }).where(eq(scheduledJobTicks.key, key));
  } catch (error) {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    await runtime.db.update(scheduledJobTicks).set({
      finishedAt: new Date().toISOString(), status: 'failed', error: message.slice(0, 500),
      consecutiveFailures: sql`${scheduledJobTicks.consecutiveFailures} + 1`,
    }).where(eq(scheduledJobTicks.key, key));
    throw error;
  }
}
