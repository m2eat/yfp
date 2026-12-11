import { randomUUID } from 'node:crypto';
import { builtinModuleCatalog, builtinModuleJobContracts, type ModuleDeploymentManifest } from '@yfp/contracts';
import { describeModuleJobContract, MODULE_JOB_BROKER_HEARTBEAT_SECONDS } from './module-jobs.js';
import { createModuleManifest } from './tenant-modules.js';
import { heartbeatRuntimeDeployment, registerRuntimeDeployment, stopRuntimeDeployment, type RuntimeDeployment } from './deployment-runtime.js';
import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { PgBoss } from 'pg-boss';
import * as coreSchema from './schema.js';
import * as collaborationSchema from './collaboration-schema.js';
import * as integrationSchema from './integration-schema.js';
import * as assistantSchema from './assistant-schema.js';
import * as reportSchema from './report-schema.js';
import * as agentManagementSchema from './agent-management-schema.js';
import * as authorizationSchema from './authorization-schema.js';
import * as moduleSchema from './module-schema.js';
import * as jobSchema from './job-schema.js';
import * as externalSchema from './external-schema.js';
import * as planBaselineSchema from './plan-baseline-schema.js';
import * as codeReviewSchema from './code-review-schema.js';
import * as deploymentSchema from './deployment-schema.js';
import * as commandSchema from './command-schema.js';
import * as eventSchema from './event-schema.js';
import * as automationSchema from './automation-schema.js';
import * as connectionSchema from './connection-schema.js';
const schema = { ...coreSchema, ...collaborationSchema, ...integrationSchema, ...assistantSchema, ...reportSchema, ...agentManagementSchema, ...authorizationSchema, ...moduleSchema, ...jobSchema, ...externalSchema, ...planBaselineSchema, ...codeReviewSchema, ...deploymentSchema, ...commandSchema, ...eventSchema, ...automationSchema, ...connectionSchema };
export * from './schema.js';
export * from './collaboration-schema.js';
export * from './integration-schema.js';
export * from './assistant-schema.js';
export * from './report-schema.js';
export * from './agent-management-schema.js';
export * from './authorization-schema.js';
export * from './module-schema.js';
export * from './tenant-modules.js';
export * from './job-schema.js';
export * from './module-jobs.js';
export * from './external-schema.js';
export * from './plan-baseline-schema.js';
export * from './code-review-schema.js';
export * from './deployment-schema.js';
export * from './command-schema.js';
export * from './event-schema.js';
export * from './automation-schema.js';
export * from './connection-schema.js';
export * from './deployment-runtime.js';
export * from './reviewed-migrations.js';
export * from './model-secret.js';
export * from './feishu-token-secret.js';
export * from './code-platform-secret.js';
export type Runtime = {
  db: NodePgDatabase<typeof schema>; pool: pg.Pool; boss: PgBoss; instanceId: string; role: 'client' | 'worker';
  moduleManifest: ModuleDeploymentManifest; deployment: RuntimeDeployment; deploymentHeartbeat?: NodeJS.Timeout;
};
export const RuntimeToken = 'YFP_RUNTIME';
export type CreateRuntimeOptions = {
  role?: 'client' | 'worker';
  moduleManifest?: ModuleDeploymentManifest;
};

export async function createRuntime(connectionString = process.env.DATABASE_URL, options: CreateRuntimeOptions = {}): Promise<Runtime> {
  if (!connectionString) throw new Error('DATABASE_URL is required');
  const pool = new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 10000, statement_timeout: 15000 });
  const instanceId = randomUUID(), role = options.role ?? 'client';
  const boss = new PgBoss({
    connectionString, max: 4, application_name: 'yfp-queue', instanceName: `yfp-${role}:${instanceId}`,
    instanceHeartbeatSeconds: 5, superviseIntervalSeconds: 5, monitorIntervalSeconds: 5,
  });
  boss.on('error', () => console.error(JSON.stringify({ level: 'error', event: 'queue_error' })));
  let runtime: Runtime | undefined;
  try {
    await pool.query('select 1');
    const db = drizzle(pool, { schema });
    const moduleManifest = options.moduleManifest ?? createModuleManifest(Object.values(builtinModuleCatalog), 'standard');
    const deployment = await registerRuntimeDeployment({ db, pool, boss, instanceId, role, moduleManifest });
    runtime = { db, pool, boss, instanceId, role, moduleManifest, deployment };
    await boss.start();
    for (const contract of Object.values(builtinModuleJobContracts)) {
      const descriptor = describeModuleJobContract(contract, moduleManifest.hash);
      await boss.createQueue(descriptor.queueName, {
        retryLimit: contract.retryLimit, retryDelay: contract.retryDelaySeconds,
        expireInSeconds: contract.expireSeconds, heartbeatSeconds: MODULE_JOB_BROKER_HEARTBEAT_SECONDS,
      });
      if (contract.schedule) await boss.createQueue(descriptor.scheduleQueueName, {
        retryLimit: 2, retryDelay: 5, expireInSeconds: 60, heartbeatSeconds: MODULE_JOB_BROKER_HEARTBEAT_SECONDS,
      });
    }
    runtime.deploymentHeartbeat = setInterval(() => {
      void heartbeatRuntimeDeployment(runtime!).catch(error => {
        console.error(JSON.stringify({ level: 'error', event: 'deployment_heartbeat_failed', kind: error instanceof Error ? error.name : 'unknown' }));
      });
    }, 10_000);
    return runtime;
  } catch (error) {
    if (runtime) await stopRuntimeDeployment(runtime).catch(() => {});
    await boss.stop().catch(() => {});
    await pool.end();
    throw error;
  }
}

export async function closeRuntime(runtime: Runtime): Promise<void> {
  clearInterval(runtime.deploymentHeartbeat);
  try {
    await stopRuntimeDeployment(runtime).catch(() => {});
    await runtime.boss.stop({ graceful: true, timeout: 15000 });
  } finally {
    await runtime.pool.end();
  }
}
