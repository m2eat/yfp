import { randomUUID, timingSafeEqual } from 'node:crypto';
import { HttpException, RequestMethod, type ArgumentsHost } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { AuthService } from '@yfp/backend/auth';
import { DomainError } from '@yfp/backend/errors';

/**
 * Paths served outside `/api/v1`: the MCP endpoint and the OAuth discovery documents, which clients look up at fixed
 * well-known locations on the site's origin (RFC 8414, RFC 9728).
 */
export const UNPREFIXED_PATHS = ['mcp', '.well-known/oauth-protected-resource', '.well-known/oauth-protected-resource/mcp', '.well-known/oauth-authorization-server'];

/**
 * Requests that authenticate themselves rather than with the browser session and its CSRF token: provider callbacks
 * check their raw payload; the MCP endpoint and the OAuth token, registration and revocation endpoints are called by
 * external clients with a bearer token or a PKCE verifier, never with cookies.
 */
/** Signing in from inside the Feishu client, before there is a session to carry a CSRF token. */
const CLIENT_SIGN_IN_PATH = '/api/v1/auth/feishu/client';

function selfAuthenticated(req: Request): boolean {
  if (req.method !== 'POST') return false;
  return req.path === '/api/v1/integrations/feishu/callback'
    || /^\/api\/v1\/hooks\/code\/(?:instances\/)?[^/]+$/.test(req.path)
    || req.path === '/mcp'
    || ['/api/v1/oauth/token', '/api/v1/oauth/register', '/api/v1/oauth/revoke'].includes(req.path);
}

export function sendError(error: unknown, response: Response) {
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

/** Body parsing, the `/api/v1` prefix, session and CSRF checks, and error responses, shared by the server and its tests. */
export function configureApp(app: NestExpressApplication, origin: string): void {
  app.useBodyParser('json', { limit: '17mb' });
  app.useBodyParser('urlencoded', { limit: '100kb', extended: true });
  app.setGlobalPrefix('api/v1', { exclude: UNPREFIXED_PATHS.map(path => ({ path, method: RequestMethod.ALL })) });
  const auth = app.get(AuthService);
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Request-Id', randomUUID());
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    void (async () => {
      if (selfAuthenticated(req)) {
        next();
        return;
      }
      if (req.method === 'POST' && req.path === CLIENT_SIGN_IN_PATH) {
        // Signing in comes before any session or CSRF token, so only the site's own pages may post a code here: another
        // site posting its own person's code would sign the browser in as that person.
        if (req.headers.origin !== origin || !String(req.headers['content-type'] ?? '').startsWith('application/json')) {
          throw new DomainError(403, 'CSRF_REJECTED', '请求来源无效，请刷新页面');
        }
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
}
