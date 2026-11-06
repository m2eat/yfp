import { builtinModuleCatalog, type BuiltinModuleId } from '@yfp/contracts';

export type TestModuleSet = 'standard' | 'core' | 'reports';
const testModuleSets: Record<TestModuleSet, readonly BuiltinModuleId[]> = {
  standard: Object.keys(builtinModuleCatalog) as BuiltinModuleId[],
  core: ['identity', 'models', 'agent'],
  reports: ['identity', 'models', 'agent', 'notifications', 'feishu', 'reports'],
};
export function testModuleIds(set: TestModuleSet): readonly BuiltinModuleId[] {
  return testModuleSets[set];
}
import {
  createModuleManifest,
  externalOperations,
  externalOperationReceipts,
  moduleInvocations,
  moduleJobs,
  tenantModuleBindings,
  tenantModuleGraphs,
  tenantModuleOperations,
  type Runtime,
} from '@yfp/database';
import { eq, sql } from 'drizzle-orm';

type Executor = Runtime['db'] | Parameters<Parameters<Runtime['db']['transaction']>[0]>[0];

export async function provisionTestModules(runtime: Runtime, tenantId: string, preset: TestModuleSet = 'standard'): Promise<void> {
  const manifest = createModuleManifest(testModuleIds(preset).map(id => builtinModuleCatalog[id]), preset === 'standard' ? 'standard' : 'custom');
  await runtime.db.transaction(async tx => {
    await tx.insert(tenantModuleGraphs).values({ tenantId, version: 1, preset: manifest.preset, manifestHash: manifest.hash });
    await tx.insert(tenantModuleBindings).values(manifest.modules.map(module => ({
      tenantId, moduleId: module.id, state: 'enabled' as const, installedVersion: module.version,
      contractVersion: module.contractVersion, protected: module.protected, dependencies: [...module.dependencies],
    })));
  });
}

export async function clearTestModuleState(db: Executor, tenantId: string): Promise<void> {
  await db.delete(externalOperationReceipts).where(eq(externalOperationReceipts.tenantId, tenantId));
  await db.delete(externalOperations).where(eq(externalOperations.tenantId, tenantId));
  await db.execute(sql`
    delete from pgboss.job where data->>'jobId' in (
      select id::text from module_jobs where tenant_id=${tenantId}
    )
  `);
  await db.execute(sql`
    delete from module_job_quarantines where tenant_id=${tenantId} or job_id in (
      select id from module_jobs where tenant_id=${tenantId}
    )
  `);
  await db.delete(moduleJobs).where(eq(moduleJobs.tenantId, tenantId));
  await db.delete(moduleInvocations).where(eq(moduleInvocations.tenantId, tenantId));
  await db.delete(tenantModuleOperations).where(eq(tenantModuleOperations.tenantId, tenantId));
  await db.delete(tenantModuleBindings).where(eq(tenantModuleBindings.tenantId, tenantId));
  await db.delete(tenantModuleGraphs).where(eq(tenantModuleGraphs.tenantId, tenantId));
}
