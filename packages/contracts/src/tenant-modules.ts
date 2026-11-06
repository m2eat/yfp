import { z } from 'zod';
import type { ModuleDeploymentDescriptor, ModuleDeploymentPreset } from './module-catalog.js';

export const tenantModuleStateSchema = z.enum(['not_provisioned', 'disabled', 'enabling', 'enabled', 'draining', 'maintenance']);
export type TenantModuleState = z.infer<typeof tenantModuleStateSchema>;
export const moduleIdSchema = z.string().regex(/^[a-z][a-z0-9-]*$/).max(100);
export const moduleEpochHeaderSchema = z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.number().int().max(2147483647));
const version = z.number().int().min(0).max(2147483647);
const commandVersion = {
  requestId: z.uuid(),
  expectedVersion: version,
  expectedManifestHash: z.string().regex(/^[a-f0-9]{64}$/),
};
export const moduleControlCommandSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('provision'), ...commandVersion }).strict(),
  z.object({ kind: z.enum(['enable', 'disable', 'retire']), moduleId: moduleIdSchema, ...commandVersion }).strict(),
]);
export type ModuleControlCommand = z.infer<typeof moduleControlCommandSchema>;
export type ModuleOperationKind = ModuleControlCommand['kind'] | 'close_admission';
export const closeModuleAdmissionSchema = z.object({
  ...commandVersion,
  moduleIds: z.array(moduleIdSchema).min(1).max(100).refine(ids => new Set(ids).size === ids.length, '模块不能重复'),
  includeDependents: z.boolean().default(false),
}).strict();
export type CloseModuleAdmissionInput = z.infer<typeof closeModuleAdmissionSchema>;
export type ModuleInvocationStamp = {
  moduleId: string;
  epoch: number;
  configurationVersion: number;
  dependencies: string[];
};
export type ModuleBindingSnapshot = {
  moduleId: string;
  state: TenantModuleState;
  epoch: number;
  configurationVersion: number;
  rowVersion: number;
  installedVersion: string;
  contractVersion: number;
  protected: boolean;
  dependencies: string[];
  retiredAt: string | null;
};
export type ModuleBlocker = { code: string; message: string; moduleIds: string[] };
export type ModuleBindingChange = { moduleId: string; before: ModuleBindingSnapshot | null; after: ModuleBindingSnapshot };
export type ModuleOperationView = {
  id: string;
  requestId: string;
  kind: ModuleOperationKind;
  moduleId: string | null;
  source: 'administrator' | 'bootstrap' | 'migration';
  actorId: string | null;
  status: 'succeeded' | 'failed';
  expectedVersion: number;
  manifestHash: string;
  beforeVersion: number;
  afterVersion: number;
  changedModuleIds: string[];
  blockers: ModuleBlocker[];
  changes: ModuleBindingChange[];
  createdAt: string;
  completedAt: string;
};
export type TenantModuleAvailabilityView = {
  version: number;
  items: Array<{ id: string; state: TenantModuleState; epoch: number; available: boolean }>;
};
export type ModuleControlView = {
  preset: ModuleDeploymentPreset;
  configuredPreset: ModuleDeploymentPreset | null;
  manifestHash: string;
  configuredManifestHash: string | null;
  version: number;
  lifecycleMode: 'business';
  modules: Array<{
    id: string;
    name: string;
    deployed: boolean;
    definition: ModuleDeploymentDescriptor | null;
    binding: ModuleBindingSnapshot | null;
    blockers: ModuleBlocker[];
    enabledDependents: string[];
    lifecycle: { actions: Array<'enable' | 'disable'>; blockers: ModuleBlocker[] };
  }>;
  operations: ModuleOperationView[];
};
