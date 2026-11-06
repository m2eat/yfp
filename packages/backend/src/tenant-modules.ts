import type { Actor, ModuleDeploymentManifest } from '@yfp/contracts';
import {
  externalOperations,
  externalOperationReceipts,
  moduleJobQuarantines,
  moduleJobs,
  tenants,
  type Runtime,
} from '@yfp/database';
import { sql } from 'drizzle-orm';
import { inspectModuleJobs } from './module-jobs.js';
import { ExternalOperationControlService } from './external-operation-control.js';

/** Startup store probe and background job inspection; there is no tenant-level module lifecycle (ADR 0001). */
export class TenantModuleService {
  constructor(
    private readonly runtime: Runtime,
    readonly manifest: ModuleDeploymentManifest,
    readonly externalControl = new ExternalOperationControlService(runtime),
  ) {}

  async inspectStore(): Promise<{ tenantCount: number }> {
    const [summaries] = await Promise.all([
      this.runtime.db.select({ tenantCount: sql<number>`count(${tenants.id})` }).from(tenants),
      this.runtime.db.select().from(moduleJobs).limit(0),
      this.runtime.db.select().from(moduleJobQuarantines).limit(0),
      this.runtime.db.select().from(externalOperations).limit(0),
      this.runtime.db.select().from(externalOperationReceipts).limit(0),
    ]);
    return { tenantCount: Number(summaries[0]?.tenantCount ?? 0) };
  }

  inspectModuleJobs(actor: Actor) {
    return inspectModuleJobs(this.runtime, actor);
  }
}
