import 'reflect-metadata';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { HttpException, type ArgumentsHost } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { createRuntime, closeRuntime, registerRuntimeClientReady } from '@yfp/database';
import { AuthService } from '@yfp/backend/auth';
import { TenantModuleService } from '@yfp/backend/tenant-modules';
import { DomainError } from '@yfp/backend/errors';
import { AppModule } from './app.module.js';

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
app.useBodyParser('json', { limit: '17mb' });
app.useBodyParser('urlencoded', { limit: '100kb', extended: true });
app.setGlobalPrefix('api/v1');
const auth = app.get(AuthService);

function sendError(error: unknown, response: Response) {
  if (response.headersSent) { response.end(); return; }
  let status = 500;
  let code = 'INTERNAL_ERROR';
  let message = '服务暂时无法完成此操作，请稍后重试';
  let details: Record<string, unknown> | undefined;
  if (error instanceof DomainError) { status = error.status; code = error.code; message = error.message; details = error.details; }
  else if (error instanceof ZodError) { status = 400; code = 'INVALID_INPUT'; message = error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('；'); }
  else if (error instanceof HttpException) { status = error.getStatus(); code = `HTTP_${status}`; message = status === 404 ? '接口不存在' : '请求无法处理'; }
  else console.error(JSON.stringify({ level: 'error', event: 'request_failed', requestId: response.getHeader('X-Request-Id'), kind: error instanceof Error ? error.name : 'unknown' }));
  response.status(status).json({ error: { code, message, ...(details ? { details } : {}) } });
}

app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Request-Id', randomUUID());
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  void (async () => {
    // These endpoints authenticate the raw provider payload in their controllers, never by browser cookies.
    if (req.method === 'POST' && (req.path === '/api/v1/integrations/feishu/callback' || /^\/api\/v1\/hooks\/code\/(?:instances\/)?[^/]+$/.test(req.path))) {
      next();
      return;
    }
    const identity = await auth.authenticate(req);
    Object.assign(req, { auth: identity });
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (!identity) throw new DomainError(401, 'UNAUTHENTICATED', '请先登录');
      const token = req.headers['x-csrf-token'];
      const supplied = Buffer.from(typeof token === 'string' ? token : '');
      const expected = Buffer.from(identity.csrfToken);
      if (req.headers.origin !== origin || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        throw new DomainError(403, 'CSRF_REJECTED', '请求来源或安全令牌无效，请刷新页面');
      }
    }
    next();
  })().catch(error => sendError(error, res));
});
app.useGlobalFilters({ catch(error: unknown, host: ArgumentsHost) { sendError(error, host.switchToHttp().getResponse<Response>()); } });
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
