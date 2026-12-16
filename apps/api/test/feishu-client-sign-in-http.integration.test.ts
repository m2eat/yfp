import 'reflect-metadata';
import { createServer } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { closeRuntime, createRuntime, type Runtime } from '@yfp/database';
import { AppModule } from '../dist/app.module.js';
import { configureApp } from '../dist/http-setup.js';

/**
 * Signing in from inside the Feishu client happens before there is a session, so it skips the session and CSRF checks;
 * only this site's own pages may post a sign-in code, or another site could sign a browser in as its own person.
 */

const environmentNames = ['APP_ORIGIN', 'FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TENANT_KEY'] as const;
let previous: Partial<Record<typeof environmentNames[number], string | undefined>> = {};
let runtime: Runtime;
let app: NestExpressApplication;
let origin: string;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  previous = Object.fromEntries(environmentNames.map(name => [name, process.env[name]]));
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  process.env.APP_ORIGIN = origin;
  process.env.FEISHU_APP_ID = 'cli_client_sign_in_test';
  process.env.FEISHU_APP_SECRET = 'client-sign-in-secret';
  process.env.FEISHU_TENANT_KEY = 'tenant_client_sign_in_test';
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  app = await NestFactory.create<NestExpressApplication>(AppModule.register(runtime), { logger: false, bodyParser: false });
  configureApp(app, origin);
  await app.listen(port, '127.0.0.1');
}, 30_000);

afterAll(async () => {
  if (app) await app.close();
  if (runtime) await closeRuntime(runtime);
  for (const name of environmentNames) {
    if (previous[name] === undefined) delete process.env[name];
    else process.env[name] = previous[name];
  }
});

describe('sign-in inside the Feishu client over HTTP', () => {
  it('tells a signed-out page which app ID to ask the JSSDK with', async () => {
    const response = await fetch(`${origin}/api/v1/auth/feishu/client`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ appId: 'cli_client_sign_in_test' });
  });

  it('refuses a sign-in code posted from another site or as a form', async () => {
    const foreign = await fetch(`${origin}/api/v1/auth/feishu/client`, {
      method: 'POST', headers: { origin: 'https://attacker.example', 'content-type': 'application/json' }, body: JSON.stringify({ code: 'c' }),
    });
    expect(foreign.status).toBe(403);
    const form = await fetch(`${origin}/api/v1/auth/feishu/client`, {
      method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'code=c',
    });
    expect(form.status).toBe(403);
    const missing = await fetch(`${origin}/api/v1/auth/feishu/client`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'c' }),
    });
    expect(missing.status).toBe(403);
  });

  it('lets this site\'s own page through without a session, and rejects a malformed body', async () => {
    const response = await fetch(`${origin}/api/v1/auth/feishu/client`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({}),
    });
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe('INVALID_INPUT');
  });
});
