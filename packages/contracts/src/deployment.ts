import type { ModuleDeploymentManifest } from './module-catalog.js';

export type DeploymentInstanceRole = 'client' | 'worker';

export type DeploymentManifestEvidence = Readonly<{
  hash: string;
  preset: ModuleDeploymentManifest['preset'];
  modules: readonly Readonly<{ id: string; version: string; contractVersion: number; protected: boolean; dependencies: readonly string[] }>[];
  publisher: 'yfp';
  source: 'builtin:yfp';
}>;

export function reviewedDeploymentManifest(manifest: ModuleDeploymentManifest): DeploymentManifestEvidence {
  return Object.freeze({
    hash: manifest.hash,
    preset: manifest.preset,
    publisher: 'yfp',
    source: 'builtin:yfp',
    modules: Object.freeze(manifest.modules.map(module => Object.freeze({
      id: module.id,
      version: module.version,
      contractVersion: module.contractVersion,
      protected: module.protected,
      dependencies: Object.freeze([...module.dependencies]),
    }))),
  });
}
