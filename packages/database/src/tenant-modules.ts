import { createHash, randomUUID } from 'node:crypto';
import {
  type CloseModuleAdmissionInput,
  type ModuleBindingChange,
  type ModuleBindingSnapshot,
  type ModuleBlocker,
  type ModuleControlCommand,
  type ModuleDeploymentDescriptor,
  type ModuleDeploymentManifest,
  type ModuleDeploymentPreset,
  type ModuleOperationView,
  type TenantModuleState,
} from '@yfp/contracts';
import { and, arrayOverlaps, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Runtime } from './index.js';
import { invalidateModuleJobs } from './module-jobs.js';
import { moduleInvocations, tenantModuleBindings, tenantModuleGraphs, tenantModuleOperations } from './module-schema.js';
import { auditEvents, tenants } from './schema.js';
import { tenantRetirementTombstones } from './retention-schema.js';
import { deploymentArtifactTombstones, deploymentControls } from './deployment-schema.js';

const moduleIdPattern = /^[a-z][a-z0-9-]*$/;
const protectedFoundationIds: Partial<Record<string, true>> = { identity: true, models: true, agent: true };
const deployedStates: Partial<Record<TenantModuleState, true>> = {
  enabled: true,
  enabling: true,
  draining: true,
  maintenance: true,
};

export type TenantModuleTransaction = Parameters<Parameters<Runtime['db']['transaction']>[0]>[0];
export type TenantModuleExecutor = Runtime['db'] | TenantModuleTransaction;
export type TenantModuleGraphState = Pick<typeof tenantModuleGraphs.$inferSelect,
  'tenantId' | 'version' | 'preset' | 'manifestHash' | 'updatedAt'>;
export type TenantModuleStoreState = {
  graph: TenantModuleGraphState | null;
  bindings: ModuleBindingSnapshot[];
  operations: ModuleOperationView[];
};
export type TenantModuleCommandSource = 'administrator' | 'bootstrap';
type OperationInput = ModuleControlCommand | (CloseModuleAdmissionInput & { kind: 'close_admission' });
type OperationRequest = {
  tenantId: string;
  actorId: string;
  source: TenantModuleCommandSource;
  manifest: ModuleDeploymentManifest;
  input: OperationInput;
  lifecycleBlockers?: (tx: TenantModuleTransaction, moduleId: string) => Promise<ModuleBlocker[]>;
};

export class TenantModuleStoreError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'TenantModuleStoreError';
  }
}

export function createModuleManifest(
  modules: readonly ModuleDeploymentDescriptor[],
  preset: ModuleDeploymentPreset,
): ModuleDeploymentManifest {
  if (!['standard', 'core', 'reports', 'without-work', 'without-business', 'custom'].includes(preset)) {
    throw new TenantModuleStoreError('MODULE_MANIFEST_INVALID', '模块部署预设无效');
  }
  if (!Array.isArray(modules) || modules.length === 0) {
    throw new TenantModuleStoreError('MODULE_MANIFEST_INVALID', '模块部署至少需要一个模块');
  }

  const ids = new Set<string>();
  const normalized = modules.map((module): ModuleDeploymentDescriptor => {
    if (!module || typeof module !== 'object' || typeof module.id !== 'string' || !moduleIdPattern.test(module.id) || module.id.length > 100) {
      throw new TenantModuleStoreError('MODULE_MANIFEST_INVALID', '模块标识无效');
    }
    if (ids.has(module.id)) throw new TenantModuleStoreError('MODULE_MANIFEST_INVALID', `模块 ${module.id} 重复`);
    ids.add(module.id);
    if (typeof module.name !== 'string' || module.name.trim().length === 0 || module.name.length > 200) {
      throw new TenantModuleStoreError('MODULE_MANIFEST_INVALID', `模块 ${module.id} 名称无效`);
    }
    if (typeof module.version !== 'string' || module.version.trim().length === 0 || module.version.length > 200) {
      throw new TenantModuleStoreError('MODULE_MANIFEST_INVALID', `模块 ${module.id} 版本无效`);
    }
    if (!Number.isSafeInteger(module.contractVersion) || module.contractVersion < 1 || module.contractVersion > 2147483647) {
      throw new TenantModuleStoreError('MODULE_MANIFEST_INVALID', `模块 ${module.id} 契约版本无效`);
    }
    if (typeof module.protected !== 'boolean' || !Array.isArray(module.dependencies)) {
      throw new TenantModuleStoreError('MODULE_MANIFEST_INVALID', `模块 ${module.id} 元数据无效`);
    }
    const dependencies = [...module.dependencies];
    if (dependencies.some(dependency => typeof dependency !== 'string' || !moduleIdPattern.test(dependency) || dependency.length > 100)) {
      throw new TenantModuleStoreError('MODULE_MANIFEST_INVALID', `模块 ${module.id} 的依赖标识无效`);
    }
    if (new Set(dependencies).size !== dependencies.length || dependencies.includes(module.id)) {
      throw new TenantModuleStoreError('MODULE_MANIFEST_INVALID', `模块 ${module.id} 的依赖重复或包含自身`);
    }
    return {
      id: module.id,
      name: module.name,
      version: module.version,
      contractVersion: module.contractVersion,
      protected: module.protected,
      dependencies: dependencies.sort(),
    };
  }).sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);

  const byId = new Map(normalized.map(module => [module.id, module]));
  const identity = byId.get('identity');
  if (!identity || !identity.protected || identity.dependencies.length !== 0) {
    throw new TenantModuleStoreError('MODULE_MANIFEST_INVALID', 'identity 模块必须作为无依赖受保护基础模块部署');
  }
  for (const module of normalized) {
    if (protectedFoundationIds[module.id] === true && !module.protected) {
      throw new TenantModuleStoreError('MODULE_MANIFEST_INVALID', `基础模块 ${module.id} 必须受保护`);
    }
    for (const dependency of module.dependencies) {
      if (!byId.has(dependency)) {
        throw new TenantModuleStoreError('MODULE_MANIFEST_INVALID', `模块 ${module.id} 依赖未部署的模块 ${dependency}`);
      }
    }
  }
  assertAcyclic(normalized, byId);

  const canonical = normalized.map(module => ({
    id: module.id,
    version: module.version,
    contractVersion: module.contractVersion,
    protected: module.protected,
    dependencies: [...module.dependencies],
  }));
  return Object.freeze({
    preset,
    hash: sha256(JSON.stringify(canonical)),
    modules: Object.freeze(normalized.map(module => Object.freeze({ ...module, dependencies: Object.freeze([...module.dependencies]) }))),
  });
}

/**
 * Lock deployment control, then the module graph, then tenant authorization.
 * This also serializes bootstrap and governance with global artifact removal.
 */
export async function lockTenantModuleGraph(
  tx: TenantModuleTransaction,
  tenantId: string,
  authorization: 'read' | 'write' = 'read',
): Promise<TenantModuleGraphState> {
  const [deployment] = await tx.select({ id: deploymentControls.id }).from(deploymentControls)
    .where(eq(deploymentControls.id, 'global')).for('share');
  if (!deployment) throw new TenantModuleStoreError('DEPLOYMENT_CONTROL_MISSING', '部署控制记录不可用');
  await tx.insert(tenantModuleGraphs).values({ tenantId }).onConflictDoNothing();
  const [graph] = await tx.select().from(tenantModuleGraphs)
    .where(eq(tenantModuleGraphs.tenantId, tenantId)).for('update');
  if (!graph) throw new TenantModuleStoreError('TENANT_MODULE_GRAPH_NOT_FOUND', '找不到租户模块控制记录');

  const [tenant] = await tx.select({ id: tenants.id }).from(tenants)
    .where(eq(tenants.id, tenantId)).for(authorization === 'write' ? 'update' : 'share');
  if (!tenant) throw new TenantModuleStoreError('TENANT_NOT_FOUND', '找不到租户');
  return graph;
}

export async function readTenantModuleState(
  db: TenantModuleTransaction,
  tenantId: string,
): Promise<TenantModuleStoreState> {
  const [graph] = await db.select().from(tenantModuleGraphs).where(eq(tenantModuleGraphs.tenantId, tenantId));
  const bindings = await db.select().from(tenantModuleBindings).where(eq(tenantModuleBindings.tenantId, tenantId))
    .orderBy(tenantModuleBindings.moduleId);
  const operations = await db.select().from(tenantModuleOperations).where(eq(tenantModuleOperations.tenantId, tenantId))
    .orderBy(desc(tenantModuleOperations.createdAt), desc(tenantModuleOperations.id)).limit(50);
  return {
    graph: graph ?? null,
    bindings: bindings.map(toBindingSnapshot),
    operations: operations.map(toOperationView),
  };
}

export async function applyTenantModuleCommand(
  tx: TenantModuleTransaction,
  request: OperationRequest,
): Promise<ModuleOperationView> {
  if (!request.actorId) throw new TenantModuleStoreError('MODULE_ACTOR_REQUIRED', '模块控制操作需要操作者');
  const payloadHash = sha256(JSON.stringify({
    actorId: request.actorId,
    source: request.source,
    command: normalizedCommand(request.input),
  }));
  const [existing] = await tx.select().from(tenantModuleOperations).where(and(
    eq(tenantModuleOperations.tenantId, request.tenantId),
    eq(tenantModuleOperations.requestId, request.input.requestId),
  ));
  if (existing) {
    if (existing.payloadHash !== payloadHash || existing.actorId !== request.actorId || existing.source !== request.source) {
      throw new TenantModuleStoreError('MODULE_OPERATION_REPLAY_CONFLICT', '请求标识已用于不同的模块控制操作');
    }
    return toOperationView(existing);
  }

  const [graph] = await tx.select().from(tenantModuleGraphs)
    .where(eq(tenantModuleGraphs.tenantId, request.tenantId));
  if (!graph) throw new TenantModuleStoreError('TENANT_MODULE_GRAPH_NOT_LOCKED', '模块控制图未锁定');
  const bindings = await tx.select().from(tenantModuleBindings)
    .where(eq(tenantModuleBindings.tenantId, request.tenantId)).orderBy(tenantModuleBindings.moduleId);
  const bindingsById = new Map(bindings.map(binding => [binding.moduleId, binding]));

  if (request.input.expectedVersion !== graph.version) {
    return persistOperation(tx, request, payloadHash, graph.version, graph.version, [], [], [blocker(
      'MODULE_VERSION_CONFLICT', '模块控制版本已变化，请刷新后重试', [],
    )]);
  }
  if (request.input.expectedManifestHash !== request.manifest.hash) {
    return persistOperation(tx, request, payloadHash, graph.version, graph.version, [], [], [blocker(
      'MODULE_MANIFEST_CHANGED', '当前运行时模块部署已变化，请刷新后重试', [],
    )]);
  }
  if (request.input.kind === 'close_admission') {
    return closeAdmissionLocked(tx, request, payloadHash, graph.version, bindings, bindingsById);
  }


  if (request.input.kind !== 'provision') {
    return executeLifecycleCommand(tx, request, payloadHash, graph.version, bindings, bindingsById);
  }

  const provisioningBlockers = provisioningBlockersFor(request.manifest, bindingsById);
  const tombstones = await tx.select({ owner: tenantRetirementTombstones.owner }).from(tenantRetirementTombstones)
    .where(eq(tenantRetirementTombstones.tenantId, request.tenantId));
  const artifactTombstones = await tx.select({ owner: deploymentArtifactTombstones.moduleId }).from(deploymentArtifactTombstones);
  for (const tombstone of [...tombstones, ...artifactTombstones]) {
    if (request.manifest.modules.some(definition => definition.id === tombstone.owner)
      && !provisioningBlockers.some(item => item.code === 'MODULE_RETIRED' && item.moduleIds.includes(tombstone.owner))) {
      provisioningBlockers.push(blocker('MODULE_RETIRED', `模块 ${tombstone.owner} 保留退役墓碑，不能通过同步重新安装`, [tombstone.owner]));
    }
  }
  if (provisioningBlockers.length > 0) {
    return persistOperation(tx, request, payloadHash, graph.version, graph.version, [], [], provisioningBlockers);
  }

  const changes: ModuleBindingChange[] = [];
  const now = new Date().toISOString();
  for (const definition of request.manifest.modules) {
    const current = bindingsById.get(definition.id);
    if (!current) {
      const [created] = await tx.insert(tenantModuleBindings).values({
        tenantId: request.tenantId,
        moduleId: definition.id,
        state: 'enabled',
        epoch: 1,
        configurationVersion: 1,
        rowVersion: 1,
        installedVersion: definition.version,
        contractVersion: definition.contractVersion,
        protected: definition.protected,
        dependencies: [...definition.dependencies],
        updatedBy: request.actorId,
        updatedAt: now,
      }).returning();
      if (!created) throw new TenantModuleStoreError('MODULE_BINDING_CREATE_FAILED', `无法创建模块 ${definition.id} 的控制记录`);
      changes.push({ moduleId: definition.id, before: null, after: toBindingSnapshot(created) });
      continue;
    }
    if (!metadataChanged(current, definition)) continue;
    const [updated] = await tx.update(tenantModuleBindings).set({
      installedVersion: definition.version,
      contractVersion: definition.contractVersion,
      protected: definition.protected,
      dependencies: [...definition.dependencies],
      epoch: sql`${tenantModuleBindings.epoch} + 1`,
      configurationVersion: sql`${tenantModuleBindings.configurationVersion} + 1`,
      rowVersion: sql`${tenantModuleBindings.rowVersion} + 1`,
      updatedBy: request.actorId,
      updatedAt: now,
    }).where(and(
      eq(tenantModuleBindings.tenantId, request.tenantId),
      eq(tenantModuleBindings.moduleId, definition.id),
      eq(tenantModuleBindings.rowVersion, current.rowVersion),
    )).returning();
    if (!updated) throw new TenantModuleStoreError('MODULE_BINDING_VERSION_CONFLICT', `模块 ${definition.id} 的控制记录已变化`);
    changes.push({ moduleId: definition.id, before: toBindingSnapshot(current), after: toBindingSnapshot(updated) });
  }
  if (changes.length > 0) {
    const changedIds = changes.map(change => change.moduleId);
    await invalidateModuleJobs(tx, request.tenantId, 'MODULE_CONFIGURATION_CHANGED', { moduleIds: changedIds });
    await tx.update(moduleInvocations).set({
      status: 'invalidated', failureCode: 'MODULE_CONFIGURATION_CHANGED', completedAt: now,
    }).where(and(
      eq(moduleInvocations.tenantId, request.tenantId), eq(moduleInvocations.status, 'active'),
      arrayOverlaps(moduleInvocations.usedModuleIds, changedIds),
    ));
  }

  const graphChanged = graph.preset !== request.manifest.preset || graph.manifestHash !== request.manifest.hash;
  const changed = graphChanged || changes.length > 0;
  let afterVersion = graph.version;
  if (changed) {
    const [updatedGraph] = await tx.update(tenantModuleGraphs).set({
      version: sql`${tenantModuleGraphs.version} + 1`,
      preset: request.manifest.preset,
      manifestHash: request.manifest.hash,
      updatedAt: now,
    }).where(and(
      eq(tenantModuleGraphs.tenantId, request.tenantId),
      eq(tenantModuleGraphs.version, graph.version),
    )).returning();
    if (!updatedGraph) throw new TenantModuleStoreError('MODULE_GRAPH_VERSION_CONFLICT', '模块控制图已变化');
    afterVersion = updatedGraph.version;
  }
  return persistOperation(
    tx,
    request,
    payloadHash,
    graph.version,
    afterVersion,
    changes.map(change => change.moduleId),
    changes,
    [],
  );
}

function provisioningBlockersFor(
  manifest: ModuleDeploymentManifest,
  bindingsById: Map<string, typeof tenantModuleBindings.$inferSelect>,
): ModuleBlocker[] {
  const blockers: ModuleBlocker[] = [];
  for (const definition of manifest.modules) {
    const binding = bindingsById.get(definition.id);
    if (!binding) continue;
    if (binding.retiredAt !== null) {
      blockers.push(blocker('MODULE_RETIRED', `模块 ${definition.id} 已退役，不能通过同步重新启用`, [definition.id]));
      continue;
    }
    if (binding.state !== 'enabled') {
      blockers.push(blocker('MODULE_NOT_ENABLED', `模块 ${definition.id} 当前不是已启用状态，不能通过同步改变其生命周期`, [definition.id]));
      continue;
    }
    if (binding.protected && !definition.protected) {
      blockers.push(blocker('MODULE_PROTECTION_REDUCTION_FORBIDDEN', `受保护模块 ${definition.id} 不能通过同步取消保护`, [definition.id]));
    }
  }
  return sortBlockers(blockers);
}

async function closeAdmissionLocked(
  tx: TenantModuleTransaction,
  request: OperationRequest,
  payloadHash: string,
  version: number,
  bindings: Array<typeof tenantModuleBindings.$inferSelect>,
  bindingsById: Map<string, typeof tenantModuleBindings.$inferSelect>,
): Promise<ModuleOperationView> {
  if (request.input.kind !== 'close_admission') throw new TenantModuleStoreError('INVALID_MODULE_COMMAND', '关闭准入命令无效');
  const targets = new Set(request.input.moduleIds);
  const blocked: ModuleBlocker[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (const binding of bindings) {
      if (targets.has(binding.moduleId) || binding.retiredAt || !deployedStates[binding.state]) continue;
      if (!binding.dependencies.some(id => targets.has(id))) continue;
      if (!request.input.includeDependents) {
        blocked.push(blocker('MODULE_HAS_ENABLED_DEPENDENTS', '仍有已启用或进行中的依赖方，必须显式协调关闭', [binding.moduleId]));
      } else {
        targets.add(binding.moduleId);
        changed = true;
      }
    }
  }
  const ids = [...targets].sort();
  for (const id of ids) {
    const definition = request.manifest.modules.find(module => module.id === id);
    const binding = bindingsById.get(id);
    if (!definition) blocked.push(blocker('MODULE_NOT_DEPLOYED', `模块 ${id} 未在当前部署中`, [id]));
    if (!binding) blocked.push(blocker('MODULE_NOT_PROVISIONED', `模块 ${id} 尚未登记`, [id]));
    else if (binding.protected || definition?.protected) blocked.push(blocker('MODULE_PROTECTED', `基础模块 ${id} 不接受普通关闭准入`, [id]));
    else if (binding.retiredAt) blocked.push(blocker('MODULE_RETIRED', `模块 ${id} 已退役`, [id]));
    else if (binding.state !== 'enabled') blocked.push(blocker('INVALID_MODULE_STATE', `模块 ${id} 当前状态不能关闭准入`, [id]));
  }
  if (blocked.length) {
    const protectedBlocker = blocked.find(value => value.code === 'MODULE_PROTECTED');
    return persistOperation(tx, request, payloadHash, version, version, [], [], protectedBlocker ? [protectedBlocker] : sortBlockers(blocked));
  }
  const locked = await tx.select().from(tenantModuleBindings).where(and(
    eq(tenantModuleBindings.tenantId, request.tenantId), inArray(tenantModuleBindings.moduleId, ids),
  )).orderBy(sql`${tenantModuleBindings.moduleId} collate "C"`).for('update');
  if (locked.length !== ids.length) throw new TenantModuleStoreError('MODULE_BINDING_VERSION_CONFLICT', '关闭准入期间控制记录已变化');
  const changes: ModuleBindingChange[] = [];
  const now = new Date().toISOString();
  for (const binding of locked) {
    if (binding.rowVersion !== bindingsById.get(binding.moduleId)!.rowVersion || binding.state !== 'enabled') {
      throw new TenantModuleStoreError('MODULE_BINDING_VERSION_CONFLICT', '关闭准入期间控制记录已变化');
    }
    const [after] = await tx.update(tenantModuleBindings).set({
      state: 'draining', epoch: binding.epoch + 1, rowVersion: binding.rowVersion + 1,
      updatedBy: request.actorId, updatedAt: now,
    }).where(and(eq(tenantModuleBindings.tenantId, request.tenantId), eq(tenantModuleBindings.moduleId, binding.moduleId))).returning();
    if (!after) throw new TenantModuleStoreError('MODULE_BINDING_VERSION_CONFLICT', '无法保存关闭准入状态');
    changes.push({ moduleId: binding.moduleId, before: toBindingSnapshot(binding), after: toBindingSnapshot(after) });
  }
  await invalidateModuleJobs(tx, request.tenantId, 'MODULE_ADMISSION_CLOSED', { moduleIds: ids });
  await tx.update(moduleInvocations).set({
    status: 'invalidated', failureCode: 'MODULE_ADMISSION_CLOSED', completedAt: now,
  }).where(and(
    eq(moduleInvocations.tenantId, request.tenantId), eq(moduleInvocations.status, 'active'),
    arrayOverlaps(moduleInvocations.usedModuleIds, ids),
  ));
  await tx.update(tenantModuleGraphs).set({ version: version + 1, updatedAt: now })
    .where(eq(tenantModuleGraphs.tenantId, request.tenantId));
  return persistOperation(tx, request, payloadHash, version, version + 1, ids, changes, []);
}

async function executeLifecycleCommand(
  tx: TenantModuleTransaction,
  request: OperationRequest,
  payloadHash: string,
  version: number,
  bindings: Array<typeof tenantModuleBindings.$inferSelect>,
  bindingsById: Map<string, typeof tenantModuleBindings.$inferSelect>,
): Promise<ModuleOperationView> {
  if (request.input.kind === 'provision' || request.input.kind === 'close_admission') {
    throw new TenantModuleStoreError('INVALID_MODULE_COMMAND', '生命周期拒绝器不接受部署同步命令');
  }
  const input = request.input;
  const target = request.manifest.modules.find(module => module.id === input.moduleId);
  if (!target) {
    return persistOperation(tx, request, payloadHash, version, version, [], [], [blocker(
      'MODULE_NOT_DEPLOYED', `模块 ${input.moduleId} 未在当前部署中`, [input.moduleId],
    )]);
  }
  const binding = bindingsById.get(target.id);
  if (!binding) {
    return persistOperation(tx, request, payloadHash, version, version, [], [], [blocker(
      'MODULE_NOT_PROVISIONED', `模块 ${target.id} 尚未登记到租户控制记录`, [target.id],
    )]);
  }
  if (target.protected || binding.protected) {
    return persistOperation(tx, request, payloadHash, version, version, [], [], [blocker(
      'MODULE_PROTECTED', `模块 ${target.id} 受保护，不能变更生命周期`, [target.id],
    )]);
  }
  if (binding.retiredAt !== null) {
    return persistOperation(tx, request, payloadHash, version, version, [], [], [blocker(
      'MODULE_RETIRED', `模块 ${target.id} 已退役，不能变更生命周期`, [target.id],
    )]);
  }
  const supported = (target.id === 'reports' || target.id === 'work') && input.kind !== 'retire' && request.lifecycleBlockers !== undefined;
  const expectedState = input.kind === 'disable' ? 'enabled' : 'disabled';
  if (binding.state !== expectedState && !(supported && input.kind === 'disable' && binding.state === 'draining')) {
    return persistOperation(tx, request, payloadHash, version, version, [], [], [blocker(
      'INVALID_MODULE_STATE', `模块 ${target.id} 当前状态不支持 ${input.kind} 操作`, [target.id],
    )]);
  }
  if (input.kind !== 'enable') {
    const dependents = bindings.filter(candidate => candidate.dependencies.includes(target.id)
      && candidate.retiredAt === null && deployedStates[candidate.state] === true).map(candidate => candidate.moduleId).sort();
    if (dependents.length > 0) {
      return persistOperation(tx, request, payloadHash, version, version, [], [], [blocker(
        'MODULE_HAS_ENABLED_DEPENDENTS', `模块 ${target.id} 仍被已启用或进行中的模块依赖`, dependents,
      )]);
    }
  }
  if (!supported) return persistOperation(tx, request, payloadHash, version, version, [], [], [blocker(
    'LIFECYCLE_GATE_NOT_READY', '此模块生命周期执行门尚未就绪；当前仅 Work 与 Reports 支持公开启停', [target.id],
  )]);
  const fail = (blockers: ModuleBlocker[]) => persistOperation(tx, request, payloadHash, version, version, [], [], blockers);
  if (metadataChanged(binding, target)) {
    return fail([blocker('MODULE_CONFIGURATION_STALE', '模块配置与当前部署不一致，请先同步部署', [target.id])]);
  }
  if (input.kind === 'enable') {
    const definitions = new Map(request.manifest.modules.map(definition => [definition.id, definition]));
    const unavailable = unavailableModuleDependencies(target, definitions, bindingsById);
    if (unavailable.length) return fail([blocker('DEPENDENCY_NOT_ENABLED', '模块依赖未启用或配置不兼容', unavailable)]);
  }
  const [locked] = await tx.select().from(tenantModuleBindings).where(and(
    eq(tenantModuleBindings.tenantId, request.tenantId), eq(tenantModuleBindings.moduleId, target.id),
  )).for('update');
  if (!locked || locked.rowVersion !== binding.rowVersion) {
    throw new TenantModuleStoreError('MODULE_BINDING_VERSION_CONFLICT', '模块控制记录已变化');
  }
  const now = new Date().toISOString();
  if (input.kind === 'disable' && binding.state === 'enabled') {
    await invalidateModuleJobs(tx, request.tenantId, 'MODULE_ADMISSION_CLOSED', { moduleIds: [target.id] });
    await tx.update(moduleInvocations).set({
      status: 'invalidated', failureCode: 'MODULE_ADMISSION_CLOSED', completedAt: now,
    }).where(and(
      eq(moduleInvocations.tenantId, request.tenantId), eq(moduleInvocations.status, 'active'),
      arrayOverlaps(moduleInvocations.usedModuleIds, [target.id]),
    ));
  }
  const coverage = await request.lifecycleBlockers!(tx, target.id);
  if (input.kind === 'enable' && coverage.length) return fail(coverage);
  const nextState = input.kind === 'enable' ? 'enabled' : coverage.length ? 'draining' : 'disabled';
  if (binding.state === nextState) return fail(coverage);
  const [after] = await tx.update(tenantModuleBindings).set({
    state: nextState, epoch: binding.epoch + 1,
    rowVersion: binding.rowVersion + 1, updatedBy: request.actorId, updatedAt: now,
  }).where(and(eq(tenantModuleBindings.tenantId, request.tenantId), eq(tenantModuleBindings.moduleId, target.id))).returning();
  if (!after) throw new TenantModuleStoreError('MODULE_BINDING_VERSION_CONFLICT', '无法保存模块生命周期状态');
  await tx.update(tenantModuleGraphs).set({ version: version + 1, updatedAt: now })
    .where(eq(tenantModuleGraphs.tenantId, request.tenantId));
  return persistOperation(tx, request, payloadHash, version, version + 1, [target.id], [{
    moduleId: target.id, before: toBindingSnapshot(binding), after: toBindingSnapshot(after),
  }], []);
}

async function persistOperation(
  tx: TenantModuleTransaction,
  request: OperationRequest,
  payloadHash: string,
  beforeVersion: number,
  afterVersion: number,
  changedModuleIds: string[],
  changes: ModuleBindingChange[],
  blockers: ModuleBlocker[],
): Promise<ModuleOperationView> {
  const id = randomUUID();
  const status = blockers.length === 0 ? 'succeeded' : 'failed';
  const [audit] = await tx.insert(auditEvents).values({
    tenantId: request.tenantId,
    actorId: request.actorId,
    action: 'tenant.modules.operation',
    entityId: id,
    details: {
      source: request.source,
      requestId: request.input.requestId,
      kind: request.input.kind,
      moduleId: 'moduleId' in request.input ? request.input.moduleId : null,
      ...(request.input.kind === 'close_admission' ? { requestedModuleIds: request.input.moduleIds, includeDependents: request.input.includeDependents } : {}),
      status,
      expectedVersion: request.input.expectedVersion,
      beforeVersion,
      afterVersion,
      preset: request.manifest.preset,
      manifestHash: request.manifest.hash,
      changedModuleIds,
      blockerCodes: blockers.map(value => value.code),
    },
  }).returning({ id: auditEvents.id });
  if (!audit) throw new TenantModuleStoreError('MODULE_OPERATION_AUDIT_FAILED', '无法记录模块控制审计事件');

  const [operation] = await tx.insert(tenantModuleOperations).values({
    id,
    tenantId: request.tenantId,
    requestId: request.input.requestId,
    kind: request.input.kind,
    moduleId: 'moduleId' in request.input ? request.input.moduleId : null,
    source: request.source,
    actorId: request.actorId,
    payloadHash,
    manifestHash: request.manifest.hash,
    status,
    expectedVersion: request.input.expectedVersion,
    beforeVersion,
    afterVersion,
    changedModuleIds,
    blockers,
    changes,
    auditEventId: audit.id,
    completedAt: sql`clock_timestamp()`,
  }).returning();
  if (!operation) throw new TenantModuleStoreError('MODULE_OPERATION_CREATE_FAILED', '无法记录模块控制操作');
  return toOperationView(operation);
}
export function unavailableModuleDependencies(
  target: ModuleDeploymentDescriptor,
  definitions: ReadonlyMap<string, ModuleDeploymentDescriptor>,
  bindings: ReadonlyMap<string, ModuleBindingSnapshot>,
): string[] {
  const checked = new Set<string>(), unavailable: string[] = [];
  const visit = (id: string): void => {
    if (checked.has(id)) return;
    checked.add(id);
    const definition = definitions.get(id), current = bindings.get(id);
    if (!definition || !current || current.retiredAt !== null || current.state !== 'enabled' || metadataChanged(current, definition)) {
      unavailable.push(id);
      return;
    }
    definition.dependencies.forEach(visit);
  };
  target.dependencies.forEach(visit);
  return unavailable.sort();
}


function metadataChanged(binding: Pick<ModuleBindingSnapshot, 'installedVersion' | 'contractVersion' | 'protected' | 'dependencies'>, definition: ModuleDeploymentDescriptor): boolean {
  return binding.installedVersion !== definition.version
    || binding.contractVersion !== definition.contractVersion
    || binding.protected !== definition.protected
    || binding.dependencies.length !== definition.dependencies.length
    || binding.dependencies.some((dependency, index) => dependency !== definition.dependencies[index]);
}

function toBindingSnapshot(binding: typeof tenantModuleBindings.$inferSelect): ModuleBindingSnapshot {
  return {
    moduleId: binding.moduleId,
    state: binding.state,
    epoch: binding.epoch,
    configurationVersion: binding.configurationVersion,
    rowVersion: binding.rowVersion,
    installedVersion: binding.installedVersion,
    contractVersion: binding.contractVersion,
    protected: binding.protected,
    dependencies: [...binding.dependencies],
    retiredAt: binding.retiredAt,
  };
}

function toOperationView(operation: typeof tenantModuleOperations.$inferSelect): ModuleOperationView {
  return {
    id: operation.id,
    requestId: operation.requestId,
    kind: operation.kind,
    moduleId: operation.moduleId,
    source: operation.source,
    actorId: operation.actorId,
    status: operation.status,
    expectedVersion: operation.expectedVersion,
    manifestHash: operation.manifestHash,
    beforeVersion: operation.beforeVersion,
    afterVersion: operation.afterVersion,
    changedModuleIds: [...operation.changedModuleIds],
    blockers: operation.blockers.map(value => ({ ...value, moduleIds: [...value.moduleIds] })),
    changes: operation.changes.map(change => ({
      moduleId: change.moduleId,
      before: change.before ? { ...change.before, dependencies: [...change.before.dependencies] } : null,
      after: { ...change.after, dependencies: [...change.after.dependencies] },
    })),
    createdAt: operation.createdAt,
    completedAt: operation.completedAt,
  };
}

function normalizedCommand(input: OperationInput): Record<string, unknown> {
  if (input.kind === 'close_admission') return {
    kind: input.kind, requestId: input.requestId, expectedVersion: input.expectedVersion,
    expectedManifestHash: input.expectedManifestHash, moduleIds: [...input.moduleIds].sort(), includeDependents: input.includeDependents,
  };
  return input.kind === 'provision'
    ? {
      kind: input.kind,
      requestId: input.requestId,
      expectedVersion: input.expectedVersion,
      expectedManifestHash: input.expectedManifestHash,
    }
    : {
      kind: input.kind,
      moduleId: input.moduleId,
      requestId: input.requestId,
      expectedVersion: input.expectedVersion,
      expectedManifestHash: input.expectedManifestHash,
    };
}

function blocker(code: string, message: string, moduleIds: string[]): ModuleBlocker {
  return { code, message, moduleIds: [...new Set(moduleIds)].sort() };
}

function sortBlockers(blockers: ModuleBlocker[]): ModuleBlocker[] {
  return blockers.sort((left, right) => left.code.localeCompare(right.code)
    || left.moduleIds.join(',').localeCompare(right.moduleIds.join(',')));
}

function assertAcyclic(
  modules: readonly ModuleDeploymentDescriptor[],
  byId: ReadonlyMap<string, ModuleDeploymentDescriptor>,
): void {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new TenantModuleStoreError('MODULE_MANIFEST_INVALID', `模块依赖存在循环：${id}`);
    visiting.add(id);
    for (const dependency of byId.get(id)!.dependencies) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  };
  for (const module of modules) visit(module.id);
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
