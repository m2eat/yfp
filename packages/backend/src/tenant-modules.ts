import {
  closeModuleAdmissionSchema,
  moduleControlCommandSchema,
  type Actor,
  type ModuleBindingSnapshot,
  type ModuleControlCommand,
  type CloseModuleAdmissionInput,
  type ModuleBlocker,
  type ModuleControlView,
  type ModuleDeploymentDescriptor,
  type ModuleDeploymentManifest,
  type ModuleOperationView,
} from '@yfp/contracts';
import {
  applyTenantModuleCommand,
  externalOperations,
  externalOperationReceipts,
  lockTenantModuleGraph,
  moduleJobQuarantines,
  moduleJobs,
  readTenantModuleState,
  tenantModuleBindings,
  tenantModuleGraphs,
  tenants,
  TenantModuleStoreError,
  unavailableModuleDependencies,
  type Runtime,
  type TenantModuleExecutor,
  type TenantModuleStoreState,
} from '@yfp/database';
import { inspectModuleJobs } from './module-jobs.js';
import { and, arrayOverlaps, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { hasOrganizationAdmin } from './grants.js';
import { ExternalOperationControlService } from './external-operation-control.js';

const activeDependentStates: Partial<Record<ModuleBindingSnapshot['state'], true>> = {
  enabled: true,
  enabling: true,
  draining: true,
  maintenance: true,
};

export class TenantModuleService {
  constructor(
    private readonly runtime: Runtime,
    private readonly manifest: ModuleDeploymentManifest,
    private readonly externalControl = new ExternalOperationControlService(runtime),
  ) {}

  async overview(actor: Actor): Promise<ModuleControlView> {
    return this.runtime.db.transaction(async tx => {
      await this.requireOrganizationAdmin(actor, tx);
      const state = await readTenantModuleState(tx, actor.tenantId);
      const coverage = new Map<string, ModuleBlocker[]>();
      for (const moduleId of ['work', 'reports']) {
        const binding = state.bindings.find(candidate => candidate.moduleId === moduleId);
        if (binding && ['disabled', 'draining'].includes(binding.state)) {
          coverage.set(moduleId, await this.lifecycleBlockers(tx, actor.tenantId, moduleId));
        }
      }
      return this.toControlView(state, coverage);
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  }

  command(actor: Actor, input: unknown): Promise<ModuleOperationView> {
    return this.execute(actor, moduleControlCommandSchema.parse(input));
  }

  /** Internal coordination for Modules whose public lifecycle has not yet been released. */
  closeAdmission(actor: Actor, input: unknown): Promise<ModuleOperationView> {
    return this.execute(actor, { kind: 'close_admission', ...closeModuleAdmissionSchema.parse(input) });
  }

  private async execute(
    actor: Actor,
    command: ModuleControlCommand | (CloseModuleAdmissionInput & { kind: 'close_admission' }),
  ): Promise<ModuleOperationView> {
    try {
      const operation = await this.runtime.db.transaction(async tx => {
        await lockTenantModuleGraph(tx, actor.tenantId);
        await this.requireOrganizationAdmin(actor, tx);
        return applyTenantModuleCommand(tx, {
          tenantId: actor.tenantId,
          actorId: actor.personId,
          source: 'administrator',
          manifest: this.manifest,
          input: command,
          lifecycleBlockers: (db, moduleId) => this.lifecycleBlockers(db, actor.tenantId, moduleId),
        });
      });
      if (operation.status === 'failed') throw operationRejected(operation);
      return operation;
    } catch (error) {
      if (error instanceof TenantModuleStoreError) throw storeError(error);
      throw error;
    }
  }

  async readTenantState(tenantId: string): Promise<TenantModuleStoreState> {
    return this.readState(tenantId);
  }

  private readState(tenantId: string, actor?: Actor): Promise<TenantModuleStoreState> {
    return this.runtime.db.transaction(async tx => {
      if (actor) await this.requireOrganizationAdmin(actor, tx);
      return readTenantModuleState(tx, tenantId);
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  }

  async inspectStore(): Promise<{ tenantCount: number; bindingCount: number; maxEpoch: number }> {
    const [summaries] = await Promise.all([
      this.runtime.db.select({
        tenantCount: sql<number>`count(distinct ${tenants.id})`,
        bindingCount: sql<number>`count(${tenantModuleBindings.moduleId})`,
        maxEpoch: sql<number>`coalesce(max(${tenantModuleBindings.epoch}), 0)`,
      }).from(tenants)
        .leftJoin(tenantModuleGraphs, eq(tenantModuleGraphs.tenantId, tenants.id))
        .leftJoin(tenantModuleBindings, eq(tenantModuleBindings.tenantId, tenants.id)),
      this.runtime.db.select().from(moduleJobs).limit(0),
      this.runtime.db.select().from(moduleJobQuarantines).limit(0),
      this.runtime.db.select().from(externalOperations).limit(0),
      this.runtime.db.select().from(externalOperationReceipts).limit(0),
    ]);
    const summary = summaries[0];
    return {
      tenantCount: Number(summary?.tenantCount ?? 0),
      bindingCount: Number(summary?.bindingCount ?? 0),
      maxEpoch: Number(summary?.maxEpoch ?? 0),
    };
  }

  inspectModuleJobs(actor: Actor) {
    return inspectModuleJobs(this.runtime, actor);
  }

  private async requireOrganizationAdmin(actor: Actor, db: TenantModuleExecutor): Promise<void> {
    if (!await hasOrganizationAdmin(db, actor)) {
      throw new DomainError(403, 'ORG_ADMIN_REQUIRED', '该操作需要组织管理员权限');
    }
  }

  private async lifecycleBlockers(db: TenantModuleExecutor, tenantId: string, moduleId: string): Promise<ModuleBlocker[]> {
    const [pending] = await db.select({ id: moduleJobs.id }).from(moduleJobs).where(and(
      eq(moduleJobs.tenantId, tenantId), isNull(moduleJobs.finalizedAt),
      inArray(moduleJobs.status, ['cancelled', 'failed', 'quarantined']),
      or(arrayOverlaps(moduleJobs.requiredModuleIds, [moduleId]),
        sql`exists (select 1 from module_invocations i where i.id = ${moduleJobs.currentInvocationId}
          and i.tenant_id = ${moduleJobs.tenantId} and ${moduleId} = any(i.used_module_ids))`),
    )).limit(1);
    const blockers = await this.externalControl.lifecycleBlockers(db, tenantId, moduleId);
    if (pending) blockers.unshift({
      code: 'MODULE_JOB_FINALIZATION_PENDING', message: '普通作业已失效，仍等待 Worker 完成本地终态结算；完成后重试停用', moduleIds: [moduleId],
    });
    return blockers;
  }

  private toControlView(state: TenantModuleStoreState, coverage: ReadonlyMap<string, ModuleBlocker[]>): ModuleControlView {
    const definitions = new Map(this.manifest.modules.map(definition => [definition.id, definition]));
    const bindings = new Map(state.bindings.map(binding => [binding.moduleId, binding]));
    const moduleIds = [...new Set([...definitions.keys(), ...bindings.keys()])].sort();
    return {
      preset: this.manifest.preset,
      configuredPreset: state.graph?.preset ?? null,
      manifestHash: this.manifest.hash,
      configuredManifestHash: state.graph?.manifestHash ?? null,
      version: state.graph?.version ?? 0,
      lifecycleMode: 'business',
      modules: moduleIds.map(moduleId => {
        const definition = definitions.get(moduleId) ?? null;
        const binding = bindings.get(moduleId) ?? null;
        return {
          id: moduleId,
          name: definition?.name ?? moduleId,
          deployed: definition !== null,
          definition: definition ? copyDefinition(definition) : null,
          binding: binding ? copyBinding(binding) : null,
          blockers: overviewBlockers(definition, binding, bindings),
          enabledDependents: enabledDependents(moduleId, state.bindings),
          lifecycle: lifecycleView(definition, binding, definitions, bindings, state.bindings, coverage.get(moduleId) ?? []),
        };
      }),
      operations: state.operations,
    };
  }
}

function overviewBlockers(
  definition: ModuleDeploymentDescriptor | null,
  binding: ModuleBindingSnapshot | null,
  bindings: ReadonlyMap<string, ModuleBindingSnapshot>,
): ModuleBlocker[] {
  if (!definition) return [blocker('MODULE_NOT_DEPLOYED', '此模块记录不在当前部署中', binding ? [binding.moduleId] : [])];
  if (!binding) return [blocker('MODULE_NOT_PROVISIONED', '此模块尚未登记到租户控制记录', [definition.id])];
  if (binding.retiredAt !== null) return [blocker('MODULE_RETIRED', '此模块记录已退役', [definition.id])];
  if (binding.state !== 'enabled') return [blocker('MODULE_NOT_ENABLED', '此模块当前不是已启用状态', [definition.id])];
  const unavailable = definition.dependencies.filter(dependency => {
    const dependencyBinding = bindings.get(dependency);
    return !dependencyBinding || dependencyBinding.retiredAt !== null || dependencyBinding.state !== 'enabled';
  });
  return unavailable.length === 0
    ? []
    : [blocker('DEPENDENCY_NOT_ENABLED', '此模块依赖的模块尚未处于已启用状态', unavailable)];
}

function enabledDependents(moduleId: string, bindings: readonly ModuleBindingSnapshot[]): string[] {
  return bindings
    .filter(binding => binding.retiredAt === null && activeDependentStates[binding.state] === true && binding.dependencies.includes(moduleId))
    .map(binding => binding.moduleId)
    .sort();
}

function lifecycleView(
  definition: ModuleDeploymentDescriptor | null, binding: ModuleBindingSnapshot | null,
  definitions: ReadonlyMap<string, ModuleDeploymentDescriptor>,
  bindings: ReadonlyMap<string, ModuleBindingSnapshot>, allBindings: readonly ModuleBindingSnapshot[],
  coverage: ModuleBlocker[],
): ModuleControlView['modules'][number]['lifecycle'] {
  if (definition?.id !== 'reports' && definition?.id !== 'work') return {
    actions: [], blockers: [blocker('LIFECYCLE_GATE_NOT_READY', '此模块尚未开放公开启停', definition ? [definition.id] : [])],
  };
  if (!binding || binding.retiredAt || binding.protected || definition.protected) return {
    actions: [], blockers: overviewBlockers(definition, binding, bindings),
  };
  if (binding.installedVersion !== definition.version || binding.contractVersion !== definition.contractVersion
    || [...binding.dependencies].sort().join('\0') !== [...definition.dependencies].sort().join('\0')) return {
    actions: [], blockers: [blocker('MODULE_CONFIGURATION_STALE', '请先同步当前部署配置', [definition.id])],
  };
  if (binding.state === 'enabled' || binding.state === 'draining') {
    const dependents = enabledDependents(definition.id, allBindings);
    return dependents.length
      ? { actions: [], blockers: [blocker('MODULE_HAS_ENABLED_DEPENDENTS', `仍有活动模块硬依赖 ${definition.name}，不能单独停用`, dependents)] }
      : { actions: ['disable'], blockers: binding.state === 'draining' ? coverage : [] };
  }
  if (binding.state === 'disabled') {
    const unavailable = unavailableModuleDependencies(definition, definitions, bindings);
    const blockers = [...coverage, ...(unavailable.length ? [blocker('DEPENDENCY_NOT_ENABLED', '依赖模块未启用或配置不兼容', unavailable)] : [])];
    return { actions: blockers.length ? [] : ['enable'], blockers };
  }
  return { actions: [], blockers: [blocker('INVALID_MODULE_STATE', '当前状态不支持公开启停', [definition.id])] };
}

function copyDefinition(definition: ModuleDeploymentDescriptor): ModuleDeploymentDescriptor {
  return { ...definition, dependencies: [...definition.dependencies] };
}

function copyBinding(binding: ModuleBindingSnapshot): ModuleBindingSnapshot {
  return { ...binding, dependencies: [...binding.dependencies] };
}

function blocker(code: string, message: string, moduleIds: string[]): ModuleBlocker {
  return { code, message, moduleIds: [...new Set(moduleIds)].sort() };
}

function operationRejected(operation: ModuleOperationView): DomainError {
  const [blocker] = operation.blockers;
  if (!blocker) throw new Error(`Failed module operation ${operation.id} has no blocker`);
  return new DomainError(409, blocker.code, blocker.message);
}

function storeError(error: TenantModuleStoreError): DomainError {
  const status = error.code === 'TENANT_NOT_FOUND' ? 404
    : error.code === 'MODULE_OPERATION_REPLAY_CONFLICT' ? 409
      : 500;
  return new DomainError(status, error.code, error.message);
}
