import { z } from 'zod';
import { modulePresetSchema, type ModuleDeploymentManifest } from './module-catalog.js';

const requestId = z.uuid();
const summary = z.string().trim().min(1).max(500);

/** Deployment authority is platform-scoped, never an organization-admin role. */
export type DeploymentOperator = Readonly<{ tenantId: string; personId: string; source: 'environment' }>;
export const deploymentReleaseStrategySchema = z.literal('maintenance');
export const deploymentReleaseStepKindSchema = z.enum(['expand', 'migrate', 'activate', 'contract']);
export const deploymentReleaseStepStatusSchema = z.enum(['pending', 'running', 'completed', 'failed', 'blocked']);
export const deploymentReleaseStatusSchema = z.enum(['draft', 'reviewed', 'executing', 'active', 'failed', 'retired']);
export const deploymentControlModeSchema = z.enum(['enrollment', 'active', 'maintenance']);
export const deploymentInstanceRoleSchema = z.enum(['client', 'worker']);

const reviewedPreset = modulePresetSchema;
export const deploymentReleaseEnrollSchema = z.object({
  requestId,
  preset: reviewedPreset,
  summary,
}).strict();
export const deploymentReleaseRetireSchema = z.object({
  requestId,
  targetPreset: reviewedPreset,
  summary,
}).strict();

export type DeploymentReleaseEnrollInput = z.output<typeof deploymentReleaseEnrollSchema>;
export type DeploymentReleaseRetireInput = z.output<typeof deploymentReleaseRetireSchema>;
export type DeploymentReleaseStepKind = z.output<typeof deploymentReleaseStepKindSchema>;
export type DeploymentReleaseStepStatus = z.output<typeof deploymentReleaseStepStatusSchema>;
export type DeploymentReleaseStatus = z.output<typeof deploymentReleaseStatusSchema>;
export type DeploymentControlMode = z.output<typeof deploymentControlModeSchema>;
export type DeploymentInstanceRole = z.output<typeof deploymentInstanceRoleSchema>;

export type DeploymentManifestEvidence = Readonly<{
  hash: string;
  preset: ModuleDeploymentManifest['preset'];
  modules: readonly Readonly<{ id: string; version: string; contractVersion: number; protected: boolean; dependencies: readonly string[] }>[];
  publisher: 'yfp';
  source: 'builtin:yfp';
}>;
export type DeploymentRemovalBlocker = Readonly<{
  code: string;
  owner: string | null;
  tenantId: string | null;
  count: number;
  references: readonly string[];
}>;
export type DeploymentReleaseStepView = Readonly<{
  kind: DeploymentReleaseStepKind;
  status: DeploymentReleaseStepStatus;
  attempt: number;
  startedAt: string | null;
  completedAt: string | null;
  failureCode: string | null;
  blockers: readonly DeploymentRemovalBlocker[];
}>;
export type DeploymentReleaseView = Readonly<{
  id: string;
  requestId: string;
  summary: string;
  status: DeploymentReleaseStatus;
  strategy: 'maintenance';
  target: DeploymentManifestEvidence;
  previousManifestHash: string | null;
  removedModuleIds: readonly string[];
  generation: number | null;
  reviewedAt: string | null;
  activatedAt: string | null;
  failureCode: string | null;
  steps: readonly DeploymentReleaseStepView[];
}>;
export type DeploymentInstanceView = Readonly<{
  id: string;
  role: DeploymentInstanceRole;
  manifestHash: string;
  releaseId: string | null;
  generation: number;
  fence: number;
  heartbeatAt: string;
  readyAt: string | null;
  supportedContracts: readonly Readonly<{ key: string; contractVersion: number; contractHash: string; queueName: string }>[];
}>;
export type DeploymentOverviewView = Readonly<{
  mode: DeploymentControlMode;
  generation: number;
  activeReleaseId: string | null;
  pendingReleaseId: string | null;
  activeManifestHash: string | null;
  releases: readonly DeploymentReleaseView[];
  instances: readonly DeploymentInstanceView[];
  operator: boolean;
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

