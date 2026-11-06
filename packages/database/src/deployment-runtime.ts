import { builtinModuleJobContracts, reviewedDeploymentManifest } from '@yfp/contracts';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Runtime } from './index.js';
import { deploymentInstances, deploymentManifests } from './deployment-schema.js';

export const DEPLOYMENT_INSTANCE_HEARTBEAT_SECONDS = 45;
export const DEPLOYMENT_INSTANCE_HEARTBEAT_MS = 10_000;

/** Per-process liveness fence; there is no global release gate (ADR 0001). */
export type RuntimeDeployment = Readonly<{ fence: number }>;
export type RuntimeDeploymentContext = Omit<Runtime, 'deployment' | 'deploymentHeartbeat'>;
export type RuntimeWorkerSupport = Readonly<{ key: string; contractVersion: number; contractHash: string; queueName: string }>;

export class DeploymentRuntimeError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'DeploymentRuntimeError';
  }
}

/** Register every API/Worker process so its liveness can fence stale execution. */
export async function registerRuntimeDeployment(runtime: RuntimeDeploymentContext): Promise<RuntimeDeployment> {
  return runtime.db.transaction(async tx => {
    const evidence = reviewedDeploymentManifest(runtime.moduleManifest);
    await tx.insert(deploymentManifests).values({
      hash: evidence.hash, preset: evidence.preset, publisher: evidence.publisher, source: evidence.source, modules: evidence.modules,
    }).onConflictDoNothing();
    const [instance] = await tx.insert(deploymentInstances).values({
      id: runtime.instanceId,
      role: runtime.role,
      manifestHash: evidence.hash,
      generation: 0,
      fence: 1,
      heartbeatUntil: sql`clock_timestamp() + ${DEPLOYMENT_INSTANCE_HEARTBEAT_SECONDS} * interval '1 second'`,
    }).returning({ fence: deploymentInstances.fence });
    if (!instance) throw new Error('Deployment instance registration returned no row');
    return Object.freeze({ fence: instance.fence });
  });
}

/** Heartbeats remain visible even after a fence change, so retirement cannot mistake an old process for stopped. */
export async function heartbeatRuntimeDeployment(runtime: Runtime): Promise<boolean> {
  const updated = await runtime.db.update(deploymentInstances).set({
    heartbeatAt: new Date().toISOString(),
    heartbeatUntil: sql`clock_timestamp() + ${DEPLOYMENT_INSTANCE_HEARTBEAT_SECONDS} * interval '1 second'`,
  }).where(and(
    eq(deploymentInstances.id, runtime.instanceId),
    eq(deploymentInstances.fence, runtime.deployment.fence),
  )).returning({ id: deploymentInstances.id });
  return updated.length === 1;
}

export async function stopRuntimeDeployment(runtime: Runtime): Promise<void> {
  await runtime.db.update(deploymentInstances).set({
    stoppedAt: new Date().toISOString(),
    heartbeatUntil: new Date().toISOString(),
    fence: sql`${deploymentInstances.fence} + 1`,
  }).where(and(eq(deploymentInstances.id, runtime.instanceId), eq(deploymentInstances.fence, runtime.deployment.fence)));
}

/** A client becomes ready only after its governed runtime has initialized its database and broker dependencies. */
export async function registerRuntimeClientReady(runtime: Runtime): Promise<void> {
  if (runtime.role !== 'client') throw new DeploymentRuntimeError('DEPLOYMENT_CLIENT_ROLE_REQUIRED', '只有 API 实例可以登记客户端就绪证据');
  const updated = await runtime.db.update(deploymentInstances).set({
    readyAt: new Date().toISOString(),
  }).where(and(
    eq(deploymentInstances.id, runtime.instanceId),
    eq(deploymentInstances.fence, runtime.deployment.fence),
    eq(deploymentInstances.manifestHash, runtime.moduleManifest.hash),
  )).returning({ id: deploymentInstances.id });
  if (updated.length !== 1) throw new DeploymentRuntimeError('DEPLOYMENT_INSTANCE_FENCED', 'API 部署实例已被替换，不能登记就绪证据');
}

/** Ordinary work must come from a live, unfenced process. */
export async function assertRuntimeDeploymentExecution(
  runtime: Runtime,
  db: Runtime['db'] | Parameters<Parameters<Runtime['db']['transaction']>[0]>[0] = runtime.db,
): Promise<void> {
  const [row] = await db.select({ id: deploymentInstances.id }).from(deploymentInstances).where(and(
    eq(deploymentInstances.id, runtime.instanceId),
    eq(deploymentInstances.fence, runtime.deployment.fence),
    eq(deploymentInstances.manifestHash, runtime.moduleManifest.hash),
    isNull(deploymentInstances.stoppedAt),
    gt(deploymentInstances.heartbeatUntil, sql`clock_timestamp()`),
  ));
  if (!row) throw new DeploymentRuntimeError('DEPLOYMENT_FENCED', '当前进程已停止或被替换，不能执行普通业务');
}

export async function runtimeDeploymentAllowsExecution(runtime: Runtime): Promise<boolean> {
  try {
    await assertRuntimeDeploymentExecution(runtime);
    return true;
  } catch (error) {
    if (error instanceof DeploymentRuntimeError) return false;
    throw error;
  }
}

/** Persist actual Worker contract support; activation consumes this evidence rather than process-local registries. */
export async function registerRuntimeWorkerSupport(runtime: Runtime, supportedContracts: readonly RuntimeWorkerSupport[]): Promise<void> {
  if (runtime.role !== 'worker') throw new DeploymentRuntimeError('DEPLOYMENT_WORKER_ROLE_REQUIRED', '只有 Worker 可以登记作业契约支持');
  const expected = Object.values(builtinModuleJobContracts)
    .filter(contract => runtime.moduleManifest.modules.some(module => module.id === contract.owner));
  const supported = new Map(supportedContracts.map(contract => [contract.key, contract]));
  for (const contract of expected) {
    const evidence = supported.get(contract.key);
    if (!evidence || evidence.contractVersion !== contract.contractVersion) {
      throw new DeploymentRuntimeError('DEPLOYMENT_WORKER_SUPPORT_INCOMPLETE', `Worker 未登记受审作业契约 ${contract.key}`);
    }
  }
  const updated = await runtime.db.update(deploymentInstances).set({
    supportedContracts: supportedContracts.map(contract => ({ ...contract })),
    readyAt: new Date().toISOString(),
  }).where(and(
    eq(deploymentInstances.id, runtime.instanceId),
    eq(deploymentInstances.fence, runtime.deployment.fence),
    eq(deploymentInstances.manifestHash, runtime.moduleManifest.hash),
  )).returning({ id: deploymentInstances.id });
  if (updated.length !== 1) throw new DeploymentRuntimeError('DEPLOYMENT_INSTANCE_FENCED', 'Worker 部署实例已被替换，不能登记就绪证据');
}

