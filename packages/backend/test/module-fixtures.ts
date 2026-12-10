import {
  automations,
  commandActivities,
  commandChangeSetUndos,
  externalOperations,
  externalOperationReceipts,
  moduleInvocations,
  moduleJobs,
  type Runtime,
} from '@yfp/database';
import { eq, sql } from 'drizzle-orm';

type Executor = Runtime['db'] | Parameters<Parameters<Runtime['db']['transaction']>[0]>[0];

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
  await db.delete(commandChangeSetUndos).where(eq(commandChangeSetUndos.tenantId, tenantId));
  await db.delete(commandActivities).where(eq(commandActivities.tenantId, tenantId));
  // New projects come with preset automations, which hold on to the project and its lead.
  await db.delete(automations).where(eq(automations.tenantId, tenantId));
}
