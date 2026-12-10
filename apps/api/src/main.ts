import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createRuntime, closeRuntime, registerRuntimeClientReady } from '@yfp/database';
import { TenantModuleService } from '@yfp/backend/tenant-modules';
import { AppModule } from './app.module.js';
import { configureApp } from './http-setup.js';

const origin = process.env.APP_ORIGIN;
if (!origin || new URL(origin).origin !== origin) throw new Error('APP_ORIGIN must be an absolute origin without a trailing slash');
if (!origin.startsWith('https://') && !['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) throw new Error('APP_ORIGIN must use HTTPS outside localhost');
const runtime = await createRuntime();
let app: NestExpressApplication;
try {
  app = await NestFactory.create<NestExpressApplication>(AppModule.register(runtime), { bodyParser: false, rawBody: true, abortOnError: false });
} catch (error) {
  await closeRuntime(runtime).catch(cleanupError => {
    console.error(JSON.stringify({ level: 'error', event: 'api_startup_cleanup_failed', kind: cleanupError instanceof Error ? cleanupError.name : 'unknown' }));
  });
  throw error;
}
configureApp(app, origin);
let stopping: Promise<void> | undefined;
function stop(): Promise<void> {
  stopping ??= (async () => {
    try { await app.close(); }
    finally { await closeRuntime(runtime); }
  })();
  return stopping;
}
function reportShutdownFailure(error: unknown) {
  process.exitCode = 1;
  console.error(JSON.stringify({ level: 'error', event: 'api_shutdown_failed', kind: error instanceof Error ? error.name : 'unknown' }));
}
process.once('SIGTERM', () => { void stop().catch(reportShutdownFailure); });
process.once('SIGINT', () => { void stop().catch(reportShutdownFailure); });
try {
  const tenantControl = await app.get(TenantModuleService).inspectStore();
  await app.listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1');
  await registerRuntimeClientReady(runtime);
  if (!stopping) console.log(JSON.stringify({ event: 'api_ready', port: Number(process.env.PORT || 3000), tenantControl }));
} catch (error) {
  await stop().catch(reportShutdownFailure);
  throw error;
}
