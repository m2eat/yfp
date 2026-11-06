import { createBackend } from '@yfp/backend/modules';
import { ModuleJobWorkerHost } from '@yfp/backend/module-job-worker';
import { closeRuntime, createRuntime } from '@yfp/database';

const runtime = await createRuntime(undefined, { role: 'worker' });
let host: ModuleJobWorkerHost | undefined;
let stopping: Promise<void> | undefined;

const stop = (): Promise<void> => {
  stopping ??= (async () => {
    try { await host?.stop(); } finally { await closeRuntime(runtime); }
  })();
  return stopping;
};
const reportShutdownFailure = (error: unknown) => {
  process.exitCode = 1;
  console.error(JSON.stringify({ level: 'error', event: 'worker_shutdown_failed', kind: error instanceof Error ? error.name : 'unknown' }));
};

process.once('SIGTERM', () => { void stop().catch(reportShutdownFailure); });
process.once('SIGINT', () => { void stop().catch(reportShutdownFailure); });

try {
  const backend = createBackend(runtime);
  const tenantControl = await backend.get('tenantModules').inspectStore();
  if (!stopping) {
    host = new ModuleJobWorkerHost(backend.runtime, backend.workers);
    await host.start();
  }
  if (!stopping) {
    console.log(JSON.stringify({ event: 'worker_ready', instanceId: runtime.instanceId, modules: backend.modules, tenantControl }));
  }
} catch (error) {
  await stop().catch(reportShutdownFailure);
  throw error;
}
