import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { HttpException, type ArgumentsHost } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ZodError } from 'zod';
import { closeRuntime, createRuntime, type Runtime } from '@yfp/database';
import { AuthService } from '@yfp/backend/auth';
import { DomainError } from '@yfp/backend/errors';
import { describeExternalOperation } from '@yfp/backend/external-operations';
import { createBackend } from '@yfp/backend/modules';
import type { Response } from 'express';
import { AppModule } from '../dist/app.module.js';
import { enqueueJobForTest } from '../../../packages/backend/test/module-job-fixtures.js';
import { encryptedFeishuCallback } from '../../../packages/backend/test/feishu-callback-fixtures.js';

type AuthenticatedMember = {
  tenantId: string;
  personId: string;
  csrfToken: string;
  cookie: string;
};

type ModuleOverview = {
  version: number;
  manifestHash: string;
  lifecycleMode: string;
  operations: Array<{ requestId: string; status: string; blockers: Array<{ code: string }> }>;
  modules: Array<{ id: string; deployed: boolean; binding: { state: string } | null }>;
};

type ModuleJobControl = {
  jobs: Array<{
    id: string;
    key: string;
    status: string;
    queueName: string;
    deploymentHash: string;
    failureCount: number;
    finalizationPending: boolean;
  }>;
  readiness: Array<{ queueName: string; ready: boolean }>;
  quarantines: unknown[];
};

type ExternalOperationOverview = {
  operations: Array<{ id: string; status: string; externalId: string | null }>;
  retention: { unknownOperationCount: number };
};

let runtime: Runtime;
let externalControlRuntime: Runtime;
let app: NestExpressApplication;
let origin: string;
const fixtureTenantIds = new Set<string>();

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Tenant module HTTP tests require the isolated /yfp_test database');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  externalControlRuntime = createBackend(runtime).runtime;
  app = await NestFactory.create<NestExpressApplication>(AppModule.register(runtime), { logger: false, rawBody: true });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters({
    catch(error: unknown, host: ArgumentsHost) {
      const response = host.switchToHttp().getResponse();
      const status = error instanceof DomainError ? error.status : error instanceof ZodError ? 400 : error instanceof HttpException ? error.getStatus() : 500;
      response.status(status).json({ error: { code: error instanceof DomainError ? error.code : error instanceof ZodError ? 'INVALID_INPUT' : `HTTP_${status}` } });
    },
  });
  const auth = app.get(AuthService);
  app.use((request: Parameters<AuthService['authenticate']>[0] & { auth?: unknown }, response: Response, next: (error?: unknown) => void) => {
    void (async () => {
      if (request.method === 'POST' && request.path === '/api/v1/integrations/feishu/callback') {
        next();
        return;
      }
      const identity = await auth.authenticate(request);
      request.auth = identity;
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        const token = request.headers['x-csrf-token'];
        if (!identity) {
          response.status(401).json({ error: { code: 'UNAUTHENTICATED' } });
          return;
        }
        if (request.headers.origin !== origin || typeof token !== 'string' || token !== identity.csrfToken) {
          response.status(403).json({ error: { code: 'CSRF_REJECTED' } });
          return;
        }
      }
      next();
    })().catch(next);
  });
  await app.listen(0, '127.0.0.1');
  origin = await app.getUrl();
}, 30_000);

afterEach(async () => {
  const tenantIds = [...fixtureTenantIds];
  fixtureTenantIds.clear();
  for (const tenantId of tenantIds) await cleanupTenant(tenantId);
});

afterAll(async () => {
  if (app) await app.close();
  if (runtime) await closeRuntime(runtime);
});

async function member(tenantName: string, name: string, organizationAdmin: boolean): Promise<AuthenticatedMember> {
  const tenantId = randomUUID();
  const personId = randomUUID();
  const csrfToken = randomUUID();
  const token = randomUUID();
  fixtureTenantIds.add(tenantId);
  await runtime.pool.query('insert into tenants(id,name,feishu_tenant_key) values($1,$2,$3)', [tenantId, tenantName, `module_http_${tenantId}`]);
  await runtime.pool.query('insert into people(id,tenant_id,name) values($1,$2,$3)', [personId, tenantId, name]);
  if (organizationAdmin) {
    await runtime.pool.query("insert into role_grants(tenant_id,person_id,role_key,resource_type,resource_id,scope_version) values($1,$2,'identity.organization-admin','identity.organization',$1,0)", [tenantId, personId]);
  }
  await runtime.pool.query("insert into sessions(token_hash,tenant_id,person_id,csrf_token,expires_at) values($1,$2,$3,$4,now()+interval '1 hour')", [
    createHash('sha256').update(token).digest('hex'), tenantId, personId, csrfToken,
  ]);
  return { tenantId, personId, csrfToken, cookie: `yfp_session=${token}` };
}

async function addMember(tenantId: string, name: string): Promise<AuthenticatedMember> {
  const personId = randomUUID();
  const csrfToken = randomUUID();
  const token = randomUUID();
  await runtime.pool.query('insert into people(id,tenant_id,name) values($1,$2,$3)', [personId, tenantId, name]);
  await runtime.pool.query("insert into sessions(token_hash,tenant_id,person_id,csrf_token,expires_at) values($1,$2,$3,$4,now()+interval '1 hour')", [
    createHash('sha256').update(token).digest('hex'), tenantId, personId, csrfToken,
  ]);
  return { tenantId, personId, csrfToken, cookie: `yfp_session=${token}` };
}

async function cleanupTenant(tenantId: string): Promise<void> {
  await runtime.pool.query('delete from tenant_purge_receipts where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from tenant_purge_plans where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from tenant_retirement_tombstones where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from tenant_history_policies where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from tenant_retention_reviews where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from report_revisions where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from reports where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from external_operation_receipts where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from external_operations where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from module_job_quarantines where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from module_jobs where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from module_invocations where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from tenant_module_operations where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from audit_events where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from tenant_module_bindings where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from tenant_module_graphs where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from sessions where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from role_grants where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from people where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from teams where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from tenants where id=$1', [tenantId]);
}

async function overview(member: AuthenticatedMember): Promise<ModuleOverview> {
  const response = await fetch(`${origin}/api/v1/modules`, { headers: { cookie: member.cookie } });
  expect(response.status).toBe(200);
  return response.json() as Promise<ModuleOverview>;
}

async function jobControl(member: AuthenticatedMember): Promise<ModuleJobControl> {
  const response = await fetch(`${origin}/api/v1/modules/jobs`, { headers: { cookie: member.cookie } });
  expect(response.status).toBe(200);
  return response.json() as Promise<ModuleJobControl>;
}

function writeHeaders(member: AuthenticatedMember) {
  return { cookie: member.cookie, 'content-type': 'application/json', origin, 'x-csrf-token': member.csrfToken };
}

function command(member: AuthenticatedMember, input: unknown) {
  return fetch(`${origin}/api/v1/modules/operations`, {
    method: 'POST',
    headers: writeHeaders(member),
    body: JSON.stringify(input),
  });
}

async function externalOperationOverview(member: AuthenticatedMember): Promise<ExternalOperationOverview> {
  const response = await fetch(`${origin}/api/v1/modules/external-operations`, { headers: { cookie: member.cookie } });
  expect(response.status).toBe(200);
  return response.json() as Promise<ExternalOperationOverview>;
}

function reconcileExternalOperation(
  member: AuthenticatedMember,
  operationId: string,
  csrfToken: string | null = member.csrfToken,
  requestOrigin = origin,
) {
  const headers: Record<string, string> = { cookie: member.cookie, origin: requestOrigin };
  if (csrfToken !== null) headers['x-csrf-token'] = csrfToken;
  return fetch(`${origin}/api/v1/modules/external-operations/${operationId}/reconcile`, { method: 'POST', headers });
}

async function unknownExternalMessageOperation(tenantId: string): Promise<string> {
  const id = randomUUID();
  const sourceId = randomUUID();
  const invocationId = randomUUID();
  const descriptor = describeExternalOperation(externalControlRuntime, 'feishu.message.create', 'notification_delivery');
  const requestHash = 'a'.repeat(64);
  await runtime.pool.query(`
    insert into external_operations(
      id, tenant_id, owner, action, contract_version, contract_hash, module_version, deployment_hash,
      provider, provider_app_id, provider_tenant_key, source_kind, source_id, source_owner, source_key,
      source_invocation_id, system_source, authorization_version, epochs, required_module_ids, request, request_hash,
      idempotency_key, status
    ) values (
      $1, $2, 'notifications', 'feishu.message.create', $3, $4, $5, $6,
      'feishu', 'external-http-app', $7, 'notification_delivery', $8, 'notifications', $9,
      $10, 'http-test', 1, $11::jsonb, $12::text[], $13::jsonb, $14, $15, 'unknown_external'
    )
  `, [
    id,
    tenantId,
    descriptor.contractVersion,
    descriptor.contractHash,
    descriptor.moduleVersion,
    externalControlRuntime.moduleManifest.hash,
    `external_http_${tenantId}`,
    sourceId,
    `external-http:${sourceId}`,
    invocationId,
    JSON.stringify([
      { moduleId: 'notifications', epoch: 1, configurationVersion: 1, dependencies: ['feishu'] },
      { moduleId: 'feishu', epoch: 1, configurationVersion: 1, dependencies: [] },
    ]),
    ['notifications', 'feishu'],
    JSON.stringify({ receiveIdType: 'open_id', receiveId: 'external-http-recipient', msgType: 'text', content: {}, uuid: `external-http-${id.slice(0, 20)}` }),
    requestHash,
    `external-http:${id}`,
  ]);
  return id;
}

describe('tenant module HTTP boundary', () => {

  it('isolates external operation evidence, enforces current admin and CSRF checks, and only reconciles known evidence', async () => {
    const administrator = await member('外部操作 HTTP 租户', '组织管理员', true);
    const ordinaryMember = await addMember(administrator.tenantId, '未获权成员');
    const otherAdministrator = await member('外部操作隔离租户', '隔离管理员', true);
    const operationId = await unknownExternalMessageOperation(administrator.tenantId);
    const otherOperationId = await unknownExternalMessageOperation(otherAdministrator.tenantId);

    const ownerView = await externalOperationOverview(administrator);
    expect(ownerView.operations.map(operation => operation.id)).toContain(operationId);
    expect(ownerView.operations.map(operation => operation.id)).not.toContain(otherOperationId);
    expect(ownerView.retention.unknownOperationCount).toBe(1);

    const isolatedView = await externalOperationOverview(otherAdministrator);
    expect(isolatedView.operations.map(operation => operation.id)).toEqual([otherOperationId]);
    expect((await fetch(`${origin}/api/v1/modules/external-operations`, { headers: { cookie: ordinaryMember.cookie } })).status).toBe(403);
    expect((await reconcileExternalOperation(ordinaryMember, operationId)).status).toBe(403);

    const missingCsrf = await reconcileExternalOperation(administrator, operationId, null);
    expect(missingCsrf.status).toBe(403);
    await expect(missingCsrf.json()).resolves.toMatchObject({ error: { code: 'CSRF_REJECTED' } });
    expect((await reconcileExternalOperation(otherAdministrator, operationId)).status).toBe(404);
    expect((await runtime.pool.query(
      "select id from audit_events where action='external.operation.reconcile' and entity_id=$1",
      [operationId],
    )).rows).toEqual([]);

    const malformed = await reconcileExternalOperation(administrator, 'not-an-external-operation-id');
    expect(malformed.status).toBe(400);
    await expect(malformed.json()).resolves.toMatchObject({ error: { code: 'EXTERNAL_OPERATION_ID_INVALID' } });

    const reconciliation = await reconcileExternalOperation(administrator, operationId);
    expect(reconciliation.status).toBe(200);
    await expect(reconciliation.json()).resolves.toMatchObject({
      status: 'blocked',
      reason: 'missing_external_reference',
      operation: { id: operationId, externalId: null, status: 'unknown_external' },
    });

    const audit = await runtime.pool.query(
      `select tenant_id as "tenantId", actor_id as "actorId", action, entity_id as "entityId", details
       from audit_events where action='external.operation.reconcile' and entity_id=$1`,
      [operationId],
    );
    expect(audit.rows).toEqual([{
      tenantId: administrator.tenantId,
      actorId: administrator.personId,
      action: 'external.operation.reconcile',
      entityId: operationId,
      details: {
        sourceActorId: null,
        providerAppId: 'external-http-app',
        providerTenantKey: `external_http_${administrator.tenantId}`,
        status: 'blocked',
        reason: 'missing_external_reference',
      },
    }]);

    expect((await fetch(`${origin}/api/v1/modules/external-operations/${operationId}/retry`, { method: 'POST', headers: writeHeaders(administrator) })).status).toBe(404);
    expect((await fetch(`${origin}/api/v1/modules/external-operations/${operationId}/send`, { method: 'POST', headers: writeHeaders(administrator) })).status).toBe(404);
  });

  it('acknowledges signed read callbacks with HTTP 200 without a browser session and deduplicates the provider event', async () => {
    const administrator = await member('回执 HTTP 验证租户', '回执验证管理员', true);
    const tenantKey = `module_http_${administrator.tenantId}`;
    const appId = 'cli_http_receipt_regression', encryptKey = 'http-receipt-key', verificationToken = 'http-receipt-token';
    vi.stubEnv('FEISHU_APP_ID', appId);
    vi.stubEnv('FEISHU_TENANT_KEY', tenantKey);
    vi.stubEnv('FEISHU_ENCRYPT_KEY', encryptKey);
    vi.stubEnv('FEISHU_VERIFICATION_TOKEN', verificationToken);
    try {
      const payload = {
        schema: '2.0',
        header: { app_id: appId, tenant_key: tenantKey, token: verificationToken, event_id: randomUUID(), event_type: 'im.message.message_read_v1' },
        event: {
          reader: { reader_id: { open_id: 'ou_http_receipt' }, read_time: String(Date.now()), tenant_key: tenantKey },
          message_id_list: ['om_http_receipt'],
        },
      };
      const send = (value: Record<string, unknown>) => {
        const signed = encryptedFeishuCallback(value, encryptKey);
        return fetch(`${origin}/api/v1/integrations/feishu/callback`, {
          method: 'POST', body: signed.body, headers: { ...signed.headers, 'content-type': 'application/json' },
        });
      };
      expect((await send(payload)).status).toBe(200);
      expect((await send(payload)).status).toBe(200);
      expect((await send({ ...payload, header: { ...payload.header, tenant_key: 'wrong-tenant' } })).status).toBe(403);
      const receipts = await runtime.pool.query('select message_id, reader_open_id, operation_id from external_operation_receipts where tenant_id=$1', [administrator.tenantId]);
      expect(receipts.rows).toEqual([{ message_id: 'om_http_receipt', reader_open_id: 'ou_http_receipt', operation_id: null }]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
