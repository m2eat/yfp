import { randomUUID } from 'node:crypto';
import {
  builtinModuleCatalog,
  builtinModuleJobContracts,
  deploymentReleaseEnrollSchema,
  deploymentReleaseRetireSchema,
  modulePresetIds,
  reviewedDeploymentManifest,
  type Actor,
  type DeploymentInstanceView,
  type DeploymentOperator,
  type DeploymentOverviewView,
  type DeploymentReleaseView,
  type DeploymentRemovalBlocker,
  type DeploymentReleaseStepView,
  type ModulePreset,
  type RetentionOwner,
} from '@yfp/contracts';
import {
  createModuleManifest,
  deploymentArtifactTombstones,
  deploymentControls,
  deploymentInstances,
  deploymentManifests,
  deploymentReleases,
  deploymentReleaseSteps,
  describeModuleJobContract,
  people,
  runReviewedSchemaMigrations,
  type Runtime,
} from '@yfp/database';
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { hasOrganizationAdmin } from './grants.js';
import { listOwnerArtifactRemovalBlockers } from './module-retention.js';

type StepKind = 'expand' | 'migrate' | 'activate' | 'contract';
type ReleaseRow = typeof deploymentReleases.$inferSelect;
type ManifestRow = typeof deploymentManifests.$inferSelect;
type InstanceRow = typeof deploymentInstances.$inferSelect;
type StepRow = typeof deploymentReleaseSteps.$inferSelect;
type StepRun = Readonly<{ kind: StepKind; token: string }>;
type Database = Runtime['db'];
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

const orderedSteps: readonly StepKind[] = ['expand', 'migrate', 'activate', 'contract'];
const ownerIds: Partial<Record<string, true>> = { work: true, reports: true };

function targetManifest(preset: ModulePreset) {
  return reviewedDeploymentManifest(createModuleManifest(
    modulePresetIds(preset).map(id => builtinModuleCatalog[id]),
    preset,
  ));
}

function operatorFor(actor: Actor): DeploymentOperator | null {
  const configured = process.env.YFP_DEPLOYMENT_OPERATORS;
  if (!configured) return null;
  const matches = configured.split(',').map(value => value.trim()).filter(Boolean)
    .some(value => value === `${actor.tenantId}:${actor.personId}`);
  return matches ? Object.freeze({ tenantId: actor.tenantId, personId: actor.personId, source: 'environment' }) : null;
}

function requireOperator(actor: Actor): DeploymentOperator {
  const operator = operatorFor(actor);
  if (!operator) throw new DomainError(403, 'DEPLOYMENT_OPERATOR_REQUIRED', '该操作仅限平台部署操作员执行');
  return operator;
}

function removalBlocker(code: string, owner: string | null, tenantId: string | null, count: number, references: readonly string[]): DeploymentRemovalBlocker {
  return { code, owner, tenantId, count, references: [...references].slice(0, 20) };
}

function asView(release: ReleaseRow, target: ManifestRow, steps: readonly StepRow[]): DeploymentReleaseView {
  return {
    id: release.id,
    requestId: release.requestId,
    summary: release.summary,
    status: release.status,
    strategy: 'maintenance',
    target: {
      hash: target.hash,
      preset: target.preset,
      modules: target.modules,
      publisher: 'yfp',
      source: 'builtin:yfp',
    },
    previousManifestHash: release.previousManifestHash,
    removedModuleIds: [...release.removedModuleIds],
    generation: release.generation,
    reviewedAt: release.reviewedAt,
    activatedAt: release.activatedAt,
    failureCode: release.failureCode,
    steps: orderedSteps.map(kind => stepView(steps.find(step => step.kind === kind))),
  };
}

function stepView(step: StepRow | undefined): DeploymentReleaseStepView {
  if (!step) throw new Error('Deployment release is missing a reviewed step');
  return {
    kind: step.kind,
    status: step.status,
    attempt: step.attempt,
    startedAt: step.startedAt,
    completedAt: step.completedAt,
    failureCode: step.failureCode,
    blockers: step.blockers,
  };
}

function instanceView(instance: InstanceRow): DeploymentInstanceView {
  return {
    id: instance.id,
    role: instance.role,
    manifestHash: instance.manifestHash,
    releaseId: instance.releaseId,
    generation: instance.generation,
    fence: instance.fence,
    heartbeatAt: instance.heartbeatAt,
    readyAt: instance.readyAt,
    supportedContracts: instance.supportedContracts,
  };
}

function sameContract(
  left: { key: string; contractVersion: number; contractHash: string; queueName: string },
  right: { key: string; contractVersion: number; contractHash: string; queueName: string },
): boolean {
  return left.key === right.key && left.contractVersion === right.contractVersion
    && left.contractHash === right.contractHash && left.queueName === right.queueName;
}

export class DeploymentGovernanceService {
  constructor(private readonly runtime: Runtime) {}

  async overview(actor: Actor): Promise<DeploymentOverviewView> {
    const configuredOperator = operatorFor(actor);
    const operator = configuredOperator
      ? await this.runtime.db.transaction(async tx => {
        await this.requireActiveOperator(tx, configuredOperator);
        return configuredOperator;
      })
      : null;
    if (!operator && !await hasOrganizationAdmin(this.runtime.db, actor)) {
      throw new DomainError(403, 'DEPLOYMENT_OVERVIEW_DENIED', '需要组织管理员或平台部署操作员资格才能查看部署概览');
    }
    const [control] = await this.runtime.db.select().from(deploymentControls).where(eq(deploymentControls.id, 'global'));
    const releases = await this.loadReleases(this.runtime.db);
    const instances = operator
      ? await this.runtime.db.select().from(deploymentInstances).where(and(isLive(), sql`${deploymentInstances.stoppedAt} is null`))
      : [];
    const visibleReleases = operator ? releases : releases.map(release => ({
      ...release,
      summary: '受审部署计划',
      steps: release.steps.map(step => ({ ...step, blockers: step.blockers.map(blocker => ({
        code: blocker.code, owner: null, tenantId: null, count: 0, references: [],
      })) })),
    }));
    return {
      mode: control?.mode ?? 'enrollment',
      generation: control?.generation ?? 0,
      activeReleaseId: control?.activeReleaseId ?? null,
      pendingReleaseId: control?.pendingReleaseId ?? null,
      activeManifestHash: control?.activeManifestHash ?? null,
      releases: visibleReleases,
      instances: instances.map(instanceView),
      operator: Boolean(operator),
    };
  }

  async enroll(actor: Actor, raw: unknown): Promise<DeploymentReleaseView> {
    const input = deploymentReleaseEnrollSchema.parse(raw);
    return this.createRelease(requireOperator(actor), input.requestId, input.preset, input.summary);
  }

  async retire(actor: Actor, raw: unknown): Promise<DeploymentReleaseView> {
    const input = deploymentReleaseRetireSchema.parse(raw);
    return this.createRelease(requireOperator(actor), input.requestId, input.targetPreset, input.summary);
  }

  async review(actor: Actor, releaseId: string): Promise<DeploymentReleaseView> {
    const operator = requireOperator(actor);
    return this.runtime.db.transaction(async tx => {
      await this.requireActiveOperator(tx, operator);
      const [release] = await tx.select().from(deploymentReleases).where(eq(deploymentReleases.id, releaseId)).for('update');
      if (!release) throw new DomainError(404, 'DEPLOYMENT_RELEASE_NOT_FOUND', '部署计划不存在');
      if (release.status === 'reviewed' || release.status === 'executing' || release.status === 'active') return this.releaseView(tx, release.id);
      if (release.status !== 'draft') throw new DomainError(409, 'DEPLOYMENT_RELEASE_NOT_REVIEWABLE', '部署计划不能再次复核');
      await this.assertTargetAllowed(tx, release.targetManifestHash);
      await tx.update(deploymentReleases).set({ status: 'reviewed', reviewedAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
        .where(eq(deploymentReleases.id, release.id));
      return this.releaseView(tx, release.id);
    });
  }

  /** Advances precisely one durable reviewed step. Retrying a failed/blocked step is resumptive, never rollback. */
  async execute(actor: Actor, releaseId: string): Promise<DeploymentReleaseView> {
    requireOperator(actor);
    const started = await this.startNextStep(actor, releaseId);
    if (!started) return this.releaseView(this.runtime.db, releaseId);
    try {
      if (started.kind === 'migrate') {
        await runReviewedSchemaMigrations(this.runtime.pool);
        return await this.completeStep(releaseId, started);
      }
      if (started.kind === 'expand') return await this.expand(releaseId, started);
      if (started.kind === 'activate') return await this.activate(releaseId, started);
      return await this.contract(releaseId, started);
    } catch (error) {
      if (error instanceof DeploymentStepBlocked) return this.blockStep(releaseId, started, error);
      await this.failStep(releaseId, started, error);
      throw error;
    }
  }

  private async createRelease(operator: DeploymentOperator, requestId: string, preset: ModulePreset, summary: string): Promise<DeploymentReleaseView> {
    const manifest = targetManifest(preset);
    return this.runtime.db.transaction(async tx => {
      await tx.insert(deploymentControls).values({ id: 'global' }).onConflictDoNothing();
      const [control] = await tx.select().from(deploymentControls).where(eq(deploymentControls.id, 'global')).for('update');
      if (!control) throw new Error('Deployment control unavailable');
      await this.requireActiveOperator(tx, operator);
      const [existing] = await tx.select().from(deploymentReleases).where(eq(deploymentReleases.requestId, requestId));
      if (existing) {
        if (existing.targetManifestHash !== manifest.hash || existing.operatorTenantId !== operator.tenantId
          || existing.operatorPersonId !== operator.personId || existing.summary !== summary) {
          throw new DomainError(409, 'DEPLOYMENT_REQUEST_ID_CONFLICT', '请求 ID 已绑定到不同的受审部署计划');
        }
        return this.releaseView(tx, existing.id);
      }
      const [ongoing] = await tx.select({ id: deploymentReleases.id }).from(deploymentReleases).where(inArray(
        deploymentReleases.status, ['draft', 'reviewed', 'executing'],
      )).limit(1).for('update');
      if (ongoing) throw new DomainError(409, 'DEPLOYMENT_RELEASE_IN_PROGRESS', '已有部署计划正在等待复核或执行');
      await this.assertManifestTombstones(tx, manifest.modules.map(module => module.id));
      await tx.insert(deploymentManifests).values({
        hash: manifest.hash, preset: manifest.preset, publisher: manifest.publisher, source: manifest.source, modules: manifest.modules,
      }).onConflictDoNothing();
      const previous = control.activeManifestHash
        ? await tx.select().from(deploymentManifests).where(eq(deploymentManifests.hash, control.activeManifestHash))
        : [];
      const previousIds = new Set(previous[0]?.modules.map(module => module.id) ?? []);
      const targetIds = new Set(manifest.modules.map(module => module.id));
      const removedModuleIds = [...previousIds].filter(id => !targetIds.has(id)).sort();
      const [release] = await tx.insert(deploymentReleases).values({
        requestId, targetManifestHash: manifest.hash, previousManifestHash: control.activeManifestHash, removedModuleIds,
        operatorTenantId: operator.tenantId, operatorPersonId: operator.personId, summary,
      }).returning();
      if (!release) throw new Error('Deployment release creation returned no record');
      await tx.insert(deploymentReleaseSteps).values(orderedSteps.map(kind => ({ releaseId: release.id, kind })));
      return this.releaseView(tx, release.id);
    });
  }

  private async startNextStep(actor: Actor, releaseId: string): Promise<StepRun | null> {
    return this.runtime.db.transaction(async tx => {
      await this.requireActiveOperator(tx, requireOperator(actor));
      const [release] = await tx.select().from(deploymentReleases).where(eq(deploymentReleases.id, releaseId)).for('update');
      if (!release) throw new DomainError(404, 'DEPLOYMENT_RELEASE_NOT_FOUND', '部署计划不存在');
      if (release.status === 'draft') throw new DomainError(409, 'DEPLOYMENT_RELEASE_NOT_REVIEWED', '部署计划尚未完成复核');
      if (release.status === 'active') return null;
      const steps = await tx.select().from(deploymentReleaseSteps).where(eq(deploymentReleaseSteps.releaseId, releaseId)).for('update');
      const next = orderedSteps.map(kind => steps.find(step => step.kind === kind)).find(step => step && step.status !== 'completed');
      if (!next || (next.status === 'running' && next.leaseUntil && Date.parse(next.leaseUntil) > Date.now())) return null;
      const token = randomUUID();
      await tx.update(deploymentReleaseSteps).set({
        status: 'running', attempt: next.attempt + 1, executionToken: token,
        leaseUntil: sql`clock_timestamp() + interval '30 minutes'`,
        failureCode: null, blockers: [], startedAt: new Date().toISOString(), completedAt: null,
      }).where(and(eq(deploymentReleaseSteps.releaseId, releaseId), eq(deploymentReleaseSteps.kind, next.kind)));
      await tx.update(deploymentReleases).set({ status: 'executing', failureCode: null, updatedAt: new Date().toISOString() })
        .where(eq(deploymentReleases.id, releaseId));
      return { kind: next.kind, token };
    });
  }

  private async expand(releaseId: string, run: StepRun): Promise<DeploymentReleaseView> {
    return this.runtime.db.transaction(async tx => {
      await this.assertStepLease(tx, releaseId, run);
      const { release, control } = await this.lockReleaseControl(tx, releaseId);
      if (control.mode === 'maintenance' && control.pendingReleaseId !== release.id) {
        throw new DomainError(409, 'DEPLOYMENT_MAINTENANCE_OWNED', '其他部署计划正在维护窗口中');
      }
      if (control.mode === 'active' || control.mode === 'enrollment') {
        const generation = control.generation + 1;
        await tx.update(deploymentControls).set({
          mode: 'maintenance', generation, pendingReleaseId: release.id, updatedAt: new Date().toISOString(),
        }).where(eq(deploymentControls.id, 'global'));
        await tx.update(deploymentReleases).set({ generation, updatedAt: new Date().toISOString() }).where(eq(deploymentReleases.id, release.id));
      }
      return this.completeStepInTransaction(tx, releaseId, run);
    });
  }

  private async activate(releaseId: string, run: StepRun): Promise<DeploymentReleaseView> {
    return this.runtime.db.transaction(async tx => {
      await this.assertStepLease(tx, releaseId, run);
      const { release, control } = await this.lockReleaseControl(tx, releaseId);
      if (control.mode !== 'maintenance' || control.pendingReleaseId !== release.id || !release.generation) {
        throw new DomainError(409, 'DEPLOYMENT_NOT_IN_MAINTENANCE', '目标部署尚未进入维护窗口');
      }
      const target = await this.manifest(tx, release.targetManifestHash);
      const live = await tx.select().from(deploymentInstances).where(and(
        eq(deploymentInstances.releaseId, release.id),
        eq(deploymentInstances.generation, release.generation),
        eq(deploymentInstances.manifestHash, target.hash),
        isLive(),
        sql`${deploymentInstances.stoppedAt} is null`,
      ));
      const blockers = readinessBlockers(target, live);
      if (blockers.length > 0) throw new DeploymentStepBlocked(blockers);
      await tx.update(deploymentControls).set({
        mode: 'active', activeReleaseId: release.id, pendingReleaseId: null, activeManifestHash: target.hash, updatedAt: new Date().toISOString(),
      }).where(eq(deploymentControls.id, 'global'));
      await tx.update(deploymentReleases).set({ activatedAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
        .where(eq(deploymentReleases.id, release.id));
      return this.completeStepInTransaction(tx, releaseId, run);
    });
  }

  private async contract(releaseId: string, run: StepRun): Promise<DeploymentReleaseView> {
    return this.runtime.db.transaction(async tx => {
      await this.assertStepLease(tx, releaseId, run);
      const { release: locked, control } = await this.lockReleaseControl(tx, releaseId);
      if (control.mode !== 'active' || control.activeReleaseId !== locked.id
        || control.activeManifestHash !== locked.targetManifestHash) {
        throw new DomainError(409, 'DEPLOYMENT_CONTRACT_NOT_ACTIVE', '制品收缩只能在目标部署激活后执行');
      }
      const blockers = await this.removalBlockers(tx, locked);
      if (blockers.length > 0) throw new DeploymentStepBlocked(blockers);
      const target = await this.manifest(tx, locked.targetManifestHash);
      for (const moduleId of locked.removedModuleIds) {
        await tx.insert(deploymentArtifactTombstones).values({
          moduleId, source: target.source, publisher: target.publisher, removedManifestHash: locked.previousManifestHash!, retiredReleaseId: locked.id,
        }).onConflictDoNothing();
      }
      await tx.update(deploymentReleases).set({ status: 'active', failureCode: null, updatedAt: new Date().toISOString() })
        .where(eq(deploymentReleases.id, locked.id));
      return this.completeStepInTransaction(tx, releaseId, run);
    });
  }

  private async removalBlockers(tx: Transaction, release: ReleaseRow): Promise<DeploymentRemovalBlocker[]> {
    if (release.removedModuleIds.length === 0) return [];
    const tenants = await tx.execute<{ id: string }>(sql`select id from tenants order by id`);
    const blockers: DeploymentRemovalBlocker[] = [];
    for (const tenant of tenants.rows) {
      for (const owner of release.removedModuleIds) {
        if (!ownerIds[owner]) {
          blockers.push(removalBlocker('UNREVIEWED_REMOVAL_OWNER', owner, tenant.id, 1, [owner]));
          continue;
        }
        const proof = await listOwnerArtifactRemovalBlockers(tx, tenant.id, owner as RetentionOwner);
        blockers.push(...proof.map(item => removalBlocker(item.code, owner, tenant.id, item.count, item.references)));
      }
    }
    const instances = await tx.select({ instance: deploymentInstances, manifest: deploymentManifests }).from(deploymentInstances)
      .innerJoin(deploymentManifests, eq(deploymentManifests.hash, deploymentInstances.manifestHash))
      .where(and(isLive(), sql`${deploymentInstances.stoppedAt} is null`));
    for (const owner of release.removedModuleIds) {
      const using = instances.filter(row => row.manifest.modules.some(module => module.id === owner));
      if (using.length > 0) blockers.push(removalBlocker('REMOVED_ARTIFACT_STILL_RUNNING', owner, null, using.length, using.map(row => row.instance.id)));
    }
    return blockers;
  }

  private async completeStep(releaseId: string, run: StepRun): Promise<DeploymentReleaseView> {
    return this.runtime.db.transaction(tx => this.completeStepInTransaction(tx, releaseId, run));
  }

  private async completeStepInTransaction(tx: Parameters<Parameters<Database['transaction']>[0]>[0], releaseId: string, run: StepRun): Promise<DeploymentReleaseView> {
    const completed = await tx.update(deploymentReleaseSteps).set({
      status: 'completed', executionToken: null, leaseUntil: null, failureCode: null, blockers: [], completedAt: new Date().toISOString(),
    }).where(and(
      eq(deploymentReleaseSteps.releaseId, releaseId),
      eq(deploymentReleaseSteps.kind, run.kind),
      eq(deploymentReleaseSteps.executionToken, run.token),
    )).returning({ releaseId: deploymentReleaseSteps.releaseId });
    if (completed.length !== 1) {
      throw new DomainError(409, 'DEPLOYMENT_STEP_FENCED', '部署步骤执行租约已失效；请读取当前进度后恢复');
    }
    return this.releaseView(tx, releaseId);
  }

  private async blockStep(releaseId: string, run: StepRun, error: DeploymentStepBlocked): Promise<DeploymentReleaseView> {
    return this.runtime.db.transaction(async tx => {
      await tx.update(deploymentReleaseSteps).set({
        status: 'blocked', executionToken: null, leaseUntil: null, failureCode: 'DEPLOYMENT_STEP_BLOCKED',
        blockers: error.blockers, completedAt: null,
      }).where(and(
        eq(deploymentReleaseSteps.releaseId, releaseId),
        eq(deploymentReleaseSteps.kind, run.kind),
        eq(deploymentReleaseSteps.executionToken, run.token),
      ));
      return this.releaseView(tx, releaseId);
    });
  }

  private async failStep(releaseId: string, run: StepRun, error: unknown): Promise<void> {
    const code = error instanceof DomainError ? error.code : error instanceof Error ? error.name : 'DEPLOYMENT_STEP_FAILED';
    await this.runtime.db.transaction(async tx => {
      const updated = await tx.update(deploymentReleaseSteps).set({
        status: 'failed', executionToken: null, leaseUntil: null, failureCode: code, completedAt: new Date().toISOString(),
      }).where(and(
        eq(deploymentReleaseSteps.releaseId, releaseId),
        eq(deploymentReleaseSteps.kind, run.kind),
        eq(deploymentReleaseSteps.executionToken, run.token),
      )).returning({ releaseId: deploymentReleaseSteps.releaseId });
      if (updated.length > 0) await tx.update(deploymentReleases).set({ status: 'failed', failureCode: code, updatedAt: new Date().toISOString() })
        .where(eq(deploymentReleases.id, releaseId));
    });
  }

  private async assertStepLease(tx: Parameters<Parameters<Database['transaction']>[0]>[0], releaseId: string, run: StepRun): Promise<void> {
    const [step] = await tx.select({ releaseId: deploymentReleaseSteps.releaseId }).from(deploymentReleaseSteps).where(and(
      eq(deploymentReleaseSteps.releaseId, releaseId),
      eq(deploymentReleaseSteps.kind, run.kind),
      eq(deploymentReleaseSteps.status, 'running'),
      eq(deploymentReleaseSteps.executionToken, run.token),
      gt(deploymentReleaseSteps.leaseUntil, sql`clock_timestamp()`),
    )).for('update');
    if (!step) throw new DomainError(409, 'DEPLOYMENT_STEP_FENCED', '部署步骤执行租约已失效；请读取当前进度后恢复');
  }

  private async requireActiveOperator(tx: Parameters<Parameters<Database['transaction']>[0]>[0], operator: DeploymentOperator): Promise<void> {
    const [person] = await tx.select({ active: people.active }).from(people).where(and(
      eq(people.tenantId, operator.tenantId), eq(people.id, operator.personId),
    )).for('share');
    if (!person?.active) throw new DomainError(403, 'DEPLOYMENT_OPERATOR_INACTIVE', '部署操作员已停用，不能执行部署治理操作');
  }
  private async lockReleaseControl(tx: Parameters<Parameters<Database['transaction']>[0]>[0], releaseId: string) {
    const [release] = await tx.select().from(deploymentReleases).where(eq(deploymentReleases.id, releaseId)).for('update');
    const [control] = await tx.select().from(deploymentControls).where(eq(deploymentControls.id, 'global')).for('update');
    if (!release || !control) throw new DomainError(404, 'DEPLOYMENT_RELEASE_NOT_FOUND', '部署计划或控制记录不存在');
    return { release, control };
  }


  private async releaseView(db: Database | Parameters<Parameters<Database['transaction']>[0]>[0], releaseId: string): Promise<DeploymentReleaseView> {
    const [release] = await db.select().from(deploymentReleases).where(eq(deploymentReleases.id, releaseId));
    if (!release) throw new DomainError(404, 'DEPLOYMENT_RELEASE_NOT_FOUND', '部署计划不存在');
    const [target] = await db.select().from(deploymentManifests).where(eq(deploymentManifests.hash, release.targetManifestHash));
    const steps = await db.select().from(deploymentReleaseSteps).where(eq(deploymentReleaseSteps.releaseId, release.id));
    if (!target) throw new Error('Deployment release target manifest disappeared');
    return asView(release, target, steps);
  }

  private async manifest(db: Database | Parameters<Parameters<Database['transaction']>[0]>[0], hash: string): Promise<ManifestRow> {
    const [manifest] = await db.select().from(deploymentManifests).where(eq(deploymentManifests.hash, hash));
    if (!manifest) throw new DomainError(409, 'DEPLOYMENT_MANIFEST_MISSING', '部署计划缺少受审制品清单');
    return manifest;
  }

  private async assertTargetAllowed(tx: Parameters<Parameters<Database['transaction']>[0]>[0], hash: string): Promise<void> {
    const manifest = await this.manifest(tx, hash);
    await this.assertManifestTombstones(tx, manifest.modules.map(module => module.id));
  }

  private async assertManifestTombstones(tx: Parameters<Parameters<Database['transaction']>[0]>[0], moduleIds: readonly string[]): Promise<void> {
    if (moduleIds.length === 0) return;
    const rows = await tx.select({ moduleId: deploymentArtifactTombstones.moduleId }).from(deploymentArtifactTombstones)
      .where(inArray(deploymentArtifactTombstones.moduleId, [...moduleIds]));
    if (rows.length > 0) throw new DomainError(409, 'DEPLOYMENT_ARTIFACT_TOMBSTONED', `已退役制品不能重新安装：${rows.map(row => row.moduleId).join(', ')}`);
  }

  private async loadReleases(db: Database): Promise<DeploymentReleaseView[]> {
    const rows = await db.select({ release: deploymentReleases, manifest: deploymentManifests }).from(deploymentReleases)
      .innerJoin(deploymentManifests, eq(deploymentManifests.hash, deploymentReleases.targetManifestHash))
      .orderBy(desc(deploymentReleases.createdAt), desc(deploymentReleases.id)).limit(50);
    const releaseIds = rows.map(row => row.release.id);
    const steps = releaseIds.length === 0 ? [] : await db.select().from(deploymentReleaseSteps)
      .where(inArray(deploymentReleaseSteps.releaseId, releaseIds));
    return rows.map(row => asView(row.release, row.manifest, steps.filter(step => step.releaseId === row.release.id)));
  }
}

class DeploymentStepBlocked extends DomainError {
  constructor(readonly blockers: DeploymentRemovalBlocker[]) {
    super(409, 'DEPLOYMENT_STEP_BLOCKED', '部署步骤仍有必须处理的阻断项');
  }
}

function isLive() {
  return gt(deploymentInstances.heartbeatUntil, sql`clock_timestamp()`);
}

function readinessBlockers(target: ManifestRow, instances: readonly InstanceRow[]): DeploymentRemovalBlocker[] {
  const blockers: DeploymentRemovalBlocker[] = [];
  if (!instances.some(instance => instance.role === 'client' && instance.readyAt !== null)) {
    blockers.push(removalBlocker('TARGET_API_NOT_READY', null, null, 1, []));
  }
  const workers = instances.filter(instance => instance.role === 'worker' && instance.readyAt !== null);
  if (workers.length === 0) {
    blockers.push(removalBlocker('TARGET_WORKER_NOT_READY', null, null, 1, []));
    return blockers;
  }
  const expected = Object.values(builtinModuleJobContracts)
    .filter(contract => target.modules.some(module => module.id === contract.owner))
    .map(contract => describeModuleJobContract(contract, target.hash));
  const unsupported = expected.filter(contract => !workers.some(worker => worker.supportedContracts.some(support => sameContract(support, contract))));
  if (unsupported.length > 0) {
    blockers.push(removalBlocker('TARGET_WORKER_CONTRACT_UNSUPPORTED', null, null, unsupported.length, unsupported.map(contract => contract.key)));
  }
  return blockers;
}
