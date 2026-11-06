import { describe, expect, it } from 'vitest';
import {
  BACKEND_MODULE_CONTRACT_VERSION,
  BackendCompositionError,
  backendModuleDefinitions,
  createBackend,
  createBackendManifest,
  validateBackendModules,
  type BackendModuleDefinition,
} from '@yfp/backend/modules';
import type { Runtime } from '@yfp/database';

function identityDefinition(): BackendModuleDefinition {
  const identity = backendModuleDefinitions.find(definition => definition.id === 'identity');
  if (!identity) throw new Error('Protected identity module definition is missing');
  return identity;
}

function expectRejected(definitions: readonly BackendModuleDefinition[], code: string): void {
  let error: unknown;
  try { validateBackendModules(definitions); }
  catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(BackendCompositionError);
  expect(error).toMatchObject({ code });
}

describe('static backend module contract', () => {
  it('rejects conflicting module identities', () => {
    expectRejected([...backendModuleDefinitions, { ...identityDefinition() }], 'duplicate_module');
  });

  it('rejects two owners of the same service', () => {
    const identity = identityDefinition();
    const other = backendModuleDefinitions.find(definition => definition.id !== identity.id)!;
    expectRejected(backendModuleDefinitions.map(definition => definition.id === other.id
      ? { ...definition, services: [...definition.services, 'auth'] }
      : definition), 'duplicate_service');
  });

  it('rejects two owners of the same HTTP contribution', () => {
    const identity = identityDefinition();
    const other = backendModuleDefinitions.find(definition => definition.id !== identity.id)!;
    expectRejected(backendModuleDefinitions.map(definition => definition.id === other.id
      ? { ...definition, http: [...definition.http, 'auth'] }
      : definition), 'duplicate_http');
  });

  it('rejects two owners of the same worker queue', () => {
    const owner = backendModuleDefinitions.find(definition => definition.workers.length > 0)!;
    const worker = owner.workers[0]!;
    const other = backendModuleDefinitions[backendModuleDefinitions.indexOf(owner) + 1]!;
    expectRejected(backendModuleDefinitions.map(definition => definition.id === other.id
      ? { ...definition, workers: [...definition.workers, worker] }
      : definition), 'duplicate_worker');
  });

  it('rejects a required module that is not deployed', () => {
    const identity = identityDefinition();
    expectRejected(backendModuleDefinitions.map(definition => definition.id === identity.id
      ? { ...definition, dependencies: [...definition.dependencies, 'absent-static-dependency'] }
      : definition), 'missing_dependency');
  });

  it('rejects circular initialization dependencies', () => {
    const identity = identityDefinition();
    const other = backendModuleDefinitions.find(definition => definition.id !== identity.id)!;
    expectRejected(backendModuleDefinitions.map(definition => {
      if (definition.id === identity.id) return { ...definition, dependencies: [other.id] };
      if (definition.id === other.id) return { ...definition, dependencies: [identity.id] };
      return definition;
    }), 'dependency_cycle');
  });

  it('rejects an unsupported module contract', () => {
    const identity = identityDefinition();
    expectRejected(backendModuleDefinitions.map(definition => definition.id === identity.id
      ? { ...definition, contractVersion: BACKEND_MODULE_CONTRACT_VERSION + 1 }
      : definition), 'unsupported_contract');
  });

  it('rejects an unsupported worker contract', () => {
    const owner = backendModuleDefinitions.find(definition => definition.workers.length > 0)!;
    expectRejected(backendModuleDefinitions.map(definition => definition.id === owner.id
      ? { ...definition, workers: definition.workers.map(worker => ({ ...worker, contractVersion: worker.contractVersion + 1 })) }
      : definition), 'unsupported_contract');
  });

  it('rejects removal of the identity root', () => {
    expectRejected(backendModuleDefinitions.filter(definition => definition.id !== 'identity'), 'invalid_identity');
  });

  it('rejects an identity root without required protection', () => {
    expectRejected(backendModuleDefinitions.map(definition => definition.id === 'identity'
      ? { ...definition, protected: false }
      : definition), 'invalid_identity');
  });

  it('rejects an identity root that removes its authentication entrypoint', () => {
    expectRejected(backendModuleDefinitions.map(definition => definition.id === 'identity'
      ? { ...definition, http: [] }
      : definition), 'invalid_identity');
  });

  it('uses the registered runtime without cloning it when manifests match', () => {
    const definitions = [identityDefinition()];
    const runtime = { moduleManifest: createBackendManifest(definitions) } as Runtime;
    const backend = createBackend(runtime, definitions);

    expect(backend.runtime).toBe(runtime);
    expect(backend.moduleManifest).toBe(runtime.moduleManifest);
  });

  it('rejects assembly against a differently registered runtime manifest', () => {
    const definitions = [identityDefinition()];
    const runtime = { moduleManifest: createBackendManifest(definitions) } as Runtime;

    expect(() => createBackend(runtime, backendModuleDefinitions)).toThrow(expect.objectContaining({
      code: 'runtime_manifest_mismatch',
    }));
  });
});
