export type ModuleDeploymentDescriptor = {
  id: string;
  name: string;
  version: string;
  contractVersion: number;
  protected: boolean;
  dependencies: readonly string[];
};
export type ModuleDeploymentPreset = 'standard' | 'core' | 'reports' | 'without-work' | 'without-business' | 'custom';
export type ModuleDeploymentManifest = {
  preset: ModuleDeploymentPreset;
  hash: string;
  modules: readonly ModuleDeploymentDescriptor[];
};

const release = { version: '0.1.0', contractVersion: 1 } as const;
export const builtinModuleCatalog = {
  identity: { ...release, id: 'identity', name: '身份与授权', protected: true, dependencies: [] },
  models: { ...release, id: 'models', name: '模型与凭据', protected: true, dependencies: [] },
  notifications: { ...release, id: 'notifications', name: '通知投递', protected: false, dependencies: ['identity'] },
  work: { ...release, id: 'work', name: '项目协作', protected: false, dependencies: ['notifications'] },
  collaboration: { ...release, id: 'collaboration', name: '讨论与附件', protected: false, dependencies: ['identity', 'notifications'] },
  feishu: { ...release, id: 'feishu', name: '飞书集成', protected: false, dependencies: ['identity', 'notifications'] },
  reports: { ...release, id: 'reports', name: '工作报告', protected: false, dependencies: ['identity', 'notifications'] },
  agent: { ...release, id: 'agent', name: 'Agent 运行', protected: true, dependencies: ['identity', 'models'] },
  management: { ...release, version: '0.2.0', id: 'management', name: '管理检查', protected: false, dependencies: ['identity', 'agent', 'notifications'] },
} as const satisfies Record<string, ModuleDeploymentDescriptor>;
export type BuiltinModuleId = keyof typeof builtinModuleCatalog;
