import type { ModuleDeploymentManifest } from './module-catalog.js';

export type DeploymentInstanceRole = 'client' | 'worker';
// Column types of frozen release-governance tables (ADR 0001); removed with the P1.6 cleanup migration.
export type DeploymentReleaseStepKind = 'expand' | 'migrate' | 'activate' | 'contract';
export type DeploymentReleaseStepStatus = 'pending' | 'running' | 'completed' | 'failed' | 'blocked';
export type DeploymentReleaseStatus = 'draft' | 'reviewed' | 'executing' | 'active' | 'failed' | 'retired';
export type DeploymentControlMode = 'enrollment' | 'active' | 'maintenance';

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
