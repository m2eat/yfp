import { builtinModuleJobContracts, reviewedDeploymentManifest, type DeploymentControlMode } from '@yfp/contracts';
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { Runtime } from './index.js';
import { deploymentArtifactTombstones, deploymentControls, deploymentInstances, deploymentManifests, deploymentReleases } from './deployment-schema.js';

export const DEPLOYMENT_INSTANCE_HEARTBEAT_SECONDS = 45;
export const DEPLOYMENT_INSTANCE_HEARTBEAT_MS = 10_000;

export type RuntimeDeployment = Readonly<{
  releaseId: string | null;
  generation: number;
  fence: number;
  mode: DeploymentControlMode;
}>;
export type RuntimeDeploymentContext = Omit<Runtime, 'deployment' | 'deploymentHeartbeat'>;
export type RuntimeWorkerSupport = Readonly<{ key: string; contractVersion: number; contractHash: string; queueName: string }>;

export class DeploymentRuntimeError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'DeploymentRuntimeError';
  }
}

/** Register every API/Worker process before it can enter ordinary execution. */
export async function registerRuntimeDeployment(runtime: RuntimeDeploymentContext): Promise<RuntimeDeployment> {
  return runtime.db.transaction(async tx => {
    await tx.insert(deploymentControls).values({ id: 'global' }).onConflictDoNothing();
    const [control] = await tx.select().from(deploymentControls).where(eq(deploymentControls.id, 'global')).for('update');
    if (!control) throw new DeploymentRuntimeError('DEPLOYMENT_CONTROL_MISSING', '部署控制记录不可用');
    if (control.currentSchemaVersion === null) {
      const ledger = await tx.execute<{ tag: string }>(sql`select tag from schema_migration_ledger where status = 'completed' order by completed_at desc, tag desc limit 1`);
      if (ledger.rows[0]) await tx.update(deploymentControls).set({
        currentSchemaVersion: ledger.rows[0].tag,
        updatedAt: new Date().toISOString(),
      }).where(eq(deploymentControls.id, 'global'));
    }
    const evidence = reviewedDeploymentManifest(runtime.moduleManifest);
    const moduleIds = evidence.modules.map(module => module.id);
    const tombstones = moduleIds.length === 0 ? [] : await tx.select({ moduleId: deploymentArtifactTombstones.moduleId })
      .from(deploymentArtifactTombstones).where(inArray(deploymentArtifactTombstones.moduleId, moduleIds));
    if (tombstones.length > 0) {
      throw new DeploymentRuntimeError('DEPLOYMENT_TOMBSTONED_ARTIFACT', `当前制品包含已退役模块 ${tombstones.map(row => row.moduleId).join(', ')}`);
    }

    let releaseId: string | null = null;
    if (control.mode === 'active') {
      if (control.activeManifestHash !== evidence.hash || !control.activeReleaseId) {
        throw new DeploymentRuntimeError('DEPLOYMENT_MANIFEST_NOT_ACTIVE', '当前制品不在已激活的部署清单中');
      }
      releaseId = control.activeReleaseId;
    } else if (control.mode === 'maintenance') {
      if (!control.pendingReleaseId) throw new DeploymentRuntimeError('DEPLOYMENT_PENDING_RELEASE_MISSING', '维护中的目标部署缺失');
      const [pending] = await tx.select({ targetManifestHash: deploymentReleases.targetManifestHash }).from(deploymentReleases)
        .where(eq(deploymentReleases.id, control.pendingReleaseId));
      if (!pending || pending.targetManifestHash !== evidence.hash) {
        throw new DeploymentRuntimeError('DEPLOYMENT_MANIFEST_NOT_PENDING', '当前制品不是维护窗口内经复核的目标部署');
      }
      releaseId = control.pendingReleaseId;
    } else {
      const [latest] = await tx.select({ id: deploymentReleases.id, targetManifestHash: deploymentReleases.targetManifestHash })
        .from(deploymentReleases).orderBy(desc(deploymentReleases.createdAt), desc(deploymentReleases.id)).limit(1);
      if (latest && latest.targetManifestHash !== evidence.hash) {
        throw new DeploymentRuntimeError('DEPLOYMENT_ENROLLMENT_RESTRICTED', '部署治理已开始，未在待复核清单中的制品不能启动');
      }
      await tx.insert(deploymentManifests).values({
        hash: evidence.hash, preset: evidence.preset, publisher: evidence.publisher, source: evidence.source, modules: evidence.modules,
      }).onConflictDoNothing();
      releaseId = latest?.id ?? null;
    }

    const [instance] = await tx.insert(deploymentInstances).values({
      id: runtime.instanceId,
      role: runtime.role,
      manifestHash: evidence.hash,
      releaseId,
      generation: control.generation,
      fence: 1,
      heartbeatUntil: sql`clock_timestamp() + ${DEPLOYMENT_INSTANCE_HEARTBEAT_SECONDS} * interval '1 second'`,
    }).returning({ fence: deploymentInstances.fence });
    if (!instance) throw new Error('Deployment instance registration returned no row');
    return Object.freeze({ releaseId, generation: control.generation, fence: instance.fence, mode: control.mode });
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
    runtime.deployment.releaseId === null ? isNull(deploymentInstances.releaseId) : eq(deploymentInstances.releaseId, runtime.deployment.releaseId),
    eq(deploymentInstances.generation, runtime.deployment.generation),
  )).returning({ id: deploymentInstances.id });
  if (updated.length !== 1) throw new DeploymentRuntimeError('DEPLOYMENT_INSTANCE_FENCED', 'API 部署实例已被替换，不能登记就绪证据');
}

/** Ordinary work must recheck the global generation and this process's own fencing token. */
export async function assertRuntimeDeploymentExecution(
  runtime: Runtime,
  db: Runtime['db'] | Parameters<Parameters<Runtime['db']['transaction']>[0]>[0] = runtime.db,
): Promise<void> {
  const [row] = await db.select({
    mode: deploymentControls.mode,
    generation: deploymentControls.generation,
    activeReleaseId: deploymentControls.activeReleaseId,
    activeManifestHash: deploymentControls.activeManifestHash,
    instanceId: deploymentInstances.id,
  }).from(deploymentControls).leftJoin(deploymentInstances, and(
    eq(deploymentInstances.id, runtime.instanceId),
    eq(deploymentInstances.fence, runtime.deployment.fence),
    eq(deploymentInstances.generation, runtime.deployment.generation),
    eq(deploymentInstances.manifestHash, runtime.moduleManifest.hash),
    isNull(deploymentInstances.stoppedAt),
    gt(deploymentInstances.heartbeatUntil, sql`clock_timestamp()`),
  )).where(eq(deploymentControls.id, 'global')).for('share', { of: deploymentControls });
  const enrolled = row?.mode === 'enrollment' && runtime.deployment.mode === 'enrollment';
  const active = row?.mode === 'active' && row.activeReleaseId === runtime.deployment.releaseId
    && row.activeManifestHash === runtime.moduleManifest.hash;
  if (!row || (!enrolled && !active) || row.generation !== runtime.deployment.generation
    || row.instanceId !== runtime.instanceId) {
    throw new DeploymentRuntimeError('DEPLOYMENT_FENCED', '当前进程不在已激活部署代际中，不能执行普通业务');
  }
}

/**
 * Historical reads are not ordinary execution: they remain available through the
 * currently registered reader during a maintenance window, but never from an
 * artifact excluded by the activated deployment allowlist.
 */
export async function assertRuntimeDeploymentHistoricalReader(
  runtime: Runtime,
  owner: string,
  db: Runtime['db'] | Parameters<Parameters<Runtime['db']['transaction']>[0]>[0] = runtime.db,
): Promise<void> {
  if (!runtime.moduleManifest.modules.some(module => module.id === owner)) {
    throw new DeploymentRuntimeError('DEPLOYMENT_HISTORY_READER_UNAVAILABLE', '当前制品不包含该历史 owner 的已注册 reader');
  }
  const [control] = await db.select({
    mode: deploymentControls.mode,
    activeManifestHash: deploymentControls.activeManifestHash,
  }).from(deploymentControls).where(eq(deploymentControls.id, 'global')).for('share');
  if (!control) throw new DeploymentRuntimeError('DEPLOYMENT_CONTROL_MISSING', '部署控制记录不可用');
  if ((control.mode === 'active' || control.mode === 'maintenance')
    && control.activeManifestHash !== null && control.activeManifestHash !== runtime.moduleManifest.hash) {
    throw new DeploymentRuntimeError('DEPLOYMENT_HISTORY_READER_UNAVAILABLE', '当前制品已不在可解释保留历史的部署清单中');
  }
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
    runtime.deployment.releaseId === null ? isNull(deploymentInstances.releaseId) : eq(deploymentInstances.releaseId, runtime.deployment.releaseId),
  )).returning({ id: deploymentInstances.id });
  if (updated.length !== 1) throw new DeploymentRuntimeError('DEPLOYMENT_INSTANCE_FENCED', 'Worker 部署实例已被替换，不能登记就绪证据');
}

