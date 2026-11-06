import { z } from 'zod';

export type TenantModuleState = 'not_provisioned' | 'disabled' | 'enabling' | 'enabled' | 'draining' | 'maintenance';
export const moduleEpochHeaderSchema = z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.number().int().max(2147483647));
// Column type of the frozen tenant_module_operations table (ADR 0001).
export type ModuleOperationKind = 'provision' | 'enable' | 'disable' | 'retire' | 'close_admission';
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
export type TenantModuleAvailabilityView = {
  version: number;
  items: Array<{ id: string; state: TenantModuleState; epoch: number; available: boolean }>;
};
