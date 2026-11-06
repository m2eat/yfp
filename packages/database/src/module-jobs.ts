import { createHash } from 'node:crypto';
import { stableJson, type ModuleJobContract, type ModuleJobKey } from '@yfp/contracts';
import { and, arrayOverlaps, eq, inArray, ne, or, sql } from 'drizzle-orm';
import type { Runtime } from './index.js';
import { moduleJobs } from './job-schema.js';
import { moduleInvocations } from './module-schema.js';

export const MODULE_JOB_LEASE_SECONDS = 45;
export const MODULE_JOB_HEARTBEAT_MS = 10_000;
export const MODULE_JOB_BROKER_HEARTBEAT_SECONDS = 20;
export type ModuleJobRecord = typeof moduleJobs.$inferSelect;
export type JobDatabaseTransaction = Parameters<Parameters<Runtime['db']['transaction']>[0]>[0];
export type ModuleJobDescriptor = Readonly<{
  key: ModuleJobKey; owner: string; action: string; contractVersion: number; contractHash: string;
  moduleVersion: string; deploymentHash: string; queueName: string; scheduleQueueName: string;
}>;
const descriptors = new WeakMap<ModuleJobContract, Map<string, ModuleJobDescriptor>>();

export function moduleJobFingerprint(value: unknown): string {
  return createHash('sha256').update(stableJson(value)).digest('hex');
}

export function describeModuleJobContract(contract: ModuleJobContract, deploymentHash: string): ModuleJobDescriptor {
  const cached = descriptors.get(contract)?.get(deploymentHash);
  if (cached) return cached;
  if (!/^[a-z][a-z0-9-]*$/.test(contract.owner) || !/^[a-z][a-z0-9-]*$/.test(contract.action)
    || !Number.isSafeInteger(contract.contractVersion) || contract.contractVersion < 1 || !contract.moduleVersion.trim() || !/^[a-f0-9]{64}$/.test(deploymentHash)) {
    throw new Error('Invalid reviewed job contract');
  }
  const contractHash = moduleJobFingerprint({
    protocol: 1, owner: contract.owner, action: contract.action, contractVersion: contract.contractVersion,
    purposes: contract.purposes, input: contract.jsonSchema,
    retryLimit: contract.retryLimit, retryDelaySeconds: contract.retryDelaySeconds, expireSeconds: contract.expireSeconds,
  });
  const releaseHash = moduleJobFingerprint({ moduleVersion: contract.moduleVersion, contractHash, deploymentHash });
  const queueName = `yfp.${contract.owner}.${contract.action}.v${contract.contractVersion}.${releaseHash.slice(0, 16)}`;
  const descriptor = Object.freeze({
    key: contract.key, owner: contract.owner, action: contract.action, contractVersion: contract.contractVersion,
    contractHash, moduleVersion: contract.moduleVersion, deploymentHash, queueName, scheduleQueueName: `${queueName}.schedule`,
  });
  const byDeployment = descriptors.get(contract) ?? new Map<string, ModuleJobDescriptor>();
  byDeployment.set(deploymentHash, descriptor);
  descriptors.set(contract, byDeployment);
  return descriptor;
}

/** Caller holds lifecycle/auth/affected Module locks. Job rows precede attempt Invocation rows. */
export async function invalidateModuleJobs(
  tx: JobDatabaseTransaction,
  tenantId: string,
  reason: string,
  options: { moduleIds?: string[]; excludeJobId?: string } = {},
): Promise<string[]> {
  const conditions = [eq(moduleJobs.tenantId, tenantId), inArray(moduleJobs.status, ['queued', 'running', 'retry_wait'])];
  if (options.excludeJobId) conditions.push(ne(moduleJobs.id, options.excludeJobId));
  if (options.moduleIds) {
    if (options.moduleIds.length === 0) return [];
    conditions.push(or(
      arrayOverlaps(moduleJobs.requiredModuleIds, options.moduleIds),
      inArray(moduleJobs.currentInvocationId, tx.select({ id: moduleInvocations.id }).from(moduleInvocations).where(and(
        eq(moduleInvocations.tenantId, tenantId), eq(moduleInvocations.status, 'active'),
        arrayOverlaps(moduleInvocations.usedModuleIds, options.moduleIds),
      ))),
    )!);
  }
  const locked = await tx.select({ id: moduleJobs.id, invocationId: moduleJobs.currentInvocationId }).from(moduleJobs)
    .where(and(...conditions)).orderBy(moduleJobs.id).for('update');
  if (locked.length === 0) return [];
  const ids = locked.map(job => job.id);
  await tx.update(moduleJobs).set({
    status: 'cancelled', reason, leaseToken: null, leaseUntil: null, fence: sql`${moduleJobs.fence} + 1`,
    completedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }).where(inArray(moduleJobs.id, ids));
  const invocations = locked.flatMap(job => job.invocationId ? [job.invocationId] : []);
  if (invocations.length > 0) await tx.update(moduleInvocations).set({
    status: 'invalidated', failureCode: reason, completedAt: new Date().toISOString(),
  }).where(and(eq(moduleInvocations.tenantId, tenantId), inArray(moduleInvocations.id, invocations), eq(moduleInvocations.status, 'active')));
  return ids;
}
