import { createHash } from 'node:crypto';
import type { ModuleDeploymentDescriptor, ModuleDeploymentManifest, ModuleDeploymentPreset } from '@yfp/contracts';
import type { Runtime } from './index.js';

const moduleIdPattern = /^[a-z][a-z0-9-]*$/;
const protectedFoundationIds: Partial<Record<string, true>> = { identity: true, models: true, agent: true };

export type TenantModuleTransaction = Parameters<Parameters<Runtime['db']['transaction']>[0]>[0];
export type TenantModuleExecutor = Runtime['db'] | TenantModuleTransaction;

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
