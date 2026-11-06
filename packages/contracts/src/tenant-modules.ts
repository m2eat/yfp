export type ModuleInvocationStamp = {
  moduleId: string;
  epoch: number;
  configurationVersion: number;
  dependencies: string[];
};
export type TenantModuleAvailabilityView = {
  version: number;
  items: Array<{ id: string; state: 'enabled'; epoch: number; available: boolean }>;
};
