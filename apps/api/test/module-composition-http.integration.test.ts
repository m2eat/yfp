import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HttpException, type ArgumentsHost } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { closeRuntime, createRuntime, type Runtime } from '@yfp/database';
import { AuthService } from '@yfp/backend/auth';
import { DomainError } from '@yfp/backend/errors';
import { backendModuleDefinitions, createBackend, createBackendManifest, type BackendModuleDefinition } from '@yfp/backend/modules';
import { AppModule } from '../dist/app.module.js';
import { clearTestModuleState, provisionTestModules } from '../../../packages/backend/test/module-fixtures.js';

type AuthenticatedMember = {
  tenantId: string;
  personId: string;
  csrfToken: string;
  cookie: string;
};

type WorkFixture = AuthenticatedMember & {
  projectId: string;
  privateProjectId: string;
  issueId: string;
};

let runtime: Runtime;
const fixtureTenantIds = new Set<string>();

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL, {
    moduleManifest: createBackendManifest(backendModuleDefinitions),
  });
}, 30_000);

afterEach(async () => {
  const tenantIds = [...fixtureTenantIds];
  fixtureTenantIds.clear();
  for (const tenantId of tenantIds) await cleanupTenant(tenantId);
});

afterAll(async () => {
  if (runtime) await closeRuntime(runtime);
});

async function startApp(definitions?: readonly BackendModuleDefinition[]): Promise<{
  origin: string;
  close(): Promise<void>;
}> {
  const assemblyDefinitions = definitions ?? backendModuleDefinitions;
  const assemblyRuntime = definitions === undefined
    ? runtime
    : await createRuntime(process.env.TEST_DATABASE_URL, { moduleManifest: createBackendManifest(assemblyDefinitions) });
  try {
    const app = await NestFactory.create<NestExpressApplication>(
      AppModule.register(assemblyRuntime, assemblyDefinitions),
      { logger: false },
    );
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters({
      catch(error: unknown, host: ArgumentsHost) {
        const response = host.switchToHttp().getResponse();
        const status = error instanceof DomainError ? error.status : error instanceof HttpException ? error.getStatus() : 500;
        response.status(status).json({ error: { code: error instanceof DomainError ? error.code : `HTTP_${status}` } });
      },
    });
    const auth = app.get(AuthService);
    app.use(async (request: Parameters<AuthService['authenticate']>[0] & { auth?: unknown }, _response: unknown, next: () => void) => {
      request.auth = await auth.authenticate(request);
      next();
    });
    await app.listen(0, '127.0.0.1');
    return {
      origin: await app.getUrl(),
      async close() {
        try {
          await app.close();
        } finally {
          if (assemblyRuntime !== runtime) await closeRuntime(assemblyRuntime);
        }
      },
    };
  } catch (error) {
    if (assemblyRuntime !== runtime) await closeRuntime(assemblyRuntime);
    throw error;
  }
}

async function authenticatedMember(name: string, tenantName: string): Promise<AuthenticatedMember> {
  const tenantId = randomUUID();
  const personId = randomUUID();
  const csrfToken = randomUUID();
  const token = randomUUID();
  fixtureTenantIds.add(tenantId);
  await runtime.pool.query('insert into tenants(id,name,feishu_tenant_key) values($1,$2,$3)', [tenantId, tenantName, `module_http_${tenantId}`]);
  await provisionTestModules(runtime, tenantId);
  await runtime.pool.query('insert into people(id,tenant_id,name) values($1,$2,$3)', [personId, tenantId, name]);
  await runtime.pool.query("insert into sessions(token_hash,tenant_id,person_id,csrf_token,expires_at) values($1,$2,$3,$4,now()+interval '1 hour')", [
    createHash('sha256').update(token).digest('hex'), tenantId, personId, csrfToken,
  ]);
  return { tenantId, personId, csrfToken, cookie: `yfp_session=${token}` };
}

async function workFixture(): Promise<WorkFixture> {
  const member = await authenticatedMember('模块装配获权成员', '模块装配工作租户');
  const teamId = randomUUID();
  const projectId = randomUUID();
  const privateProjectId = randomUUID();
  const issueId = randomUUID();
  await runtime.pool.query('insert into teams(id,tenant_id,name) values($1,$2,$3)', [teamId, member.tenantId, '模块装配团队']);
  await runtime.pool.query('insert into projects(id,tenant_id,team_id,name) values($1,$2,$3,$4)', [projectId, member.tenantId, teamId, '获权工作项目']);
  await runtime.pool.query('insert into projects(id,tenant_id,team_id,name) values($1,$2,$3,$4)', [privateProjectId, member.tenantId, teamId, '未获权工作项目']);
  await runtime.pool.query('insert into memberships(tenant_id,project_id,person_id) values($1,$2,$3)', [member.tenantId, projectId, member.personId]);
  await runtime.pool.query("insert into role_grants(tenant_id,person_id,role_key,resource_type,resource_id,scope_version) values($1,$2,'work.project-manager','work.project',$3,0)", [
    member.tenantId, member.personId, projectId,
  ]);
  await runtime.pool.query("insert into issues(id,tenant_id,project_id,team_id,title,owner_id,status) values($1,$2,$3,$4,$5,$6,'backlog')", [
    issueId, member.tenantId, projectId, teamId, '真实装配可查询工作项', member.personId,
  ]);
  return { ...member, projectId, privateProjectId, issueId };
}

async function cleanupTenant(tenantId: string): Promise<void> {
  await clearTestModuleState(runtime.db, tenantId);
  for (const table of [
    'agent_transcript_entries',
    'agent_session_compactions',
    'agent_messages',
    'agent_run_inputs',
    'agent_run_links',
    'run_events',
    'assistant_settings',
    'runs',
    'agent_sessions',
    'sessions',
    'audit_events',
    'role_grants',
    'memberships',
    'issues',
    'people',
    'projects',
    'teams',
  ]) {
    await runtime.pool.query(`delete from ${table} where tenant_id=$1`, [tenantId]);
  }
  await runtime.pool.query('delete from tenants where id=$1', [tenantId]);
}

describe('module-composed HTTP boundary', () => {
  it('serves an authenticated session from the protected identity root while Work remains absent', async () => {
    const identity = backendModuleDefinitions.find(definition => definition.id === 'identity');
    if (!identity) throw new Error('Protected identity module definition is missing');
    const { origin, close } = await startApp([identity]);
    try {
      const member = await authenticatedMember('仅身份模块成员', '仅身份模块租户');

      const sessionResponse = await fetch(`${origin}/api/v1/session`, { headers: { cookie: member.cookie } });
      expect(sessionResponse.status).toBe(200);
      await expect(sessionResponse.json()).resolves.toMatchObject({
        person: { id: member.personId, name: '仅身份模块成员' },
        tenant: { id: member.tenantId, name: '仅身份模块租户' },
        csrfToken: member.csrfToken,
      });

      const workResponse = await fetch(`${origin}/api/v1/work/context`, { headers: { cookie: member.cookie } });
      expect(workResponse.status).toBe(404);
    } finally {
      await close();
    }
  });

  it('keeps core personal conversations available without Work but refuses execution without a configured model', async () => {
    const coreDefinitions = backendModuleDefinitions.filter(definition => ['identity', 'models', 'agent'].includes(definition.id));
    const { origin, close } = await startApp(coreDefinitions);
    try {
      const member = await authenticatedMember('无工作模块助手成员', '无工作模块助手租户');
      const headers = { cookie: member.cookie, 'content-type': 'application/json' };
      const capabilities = await fetch(`${origin}/api/v1/assistant/capabilities`, { headers });
      expect(capabilities.status).toBe(200);
      await expect(capabilities.json()).resolves.toMatchObject({
        scopes: [expect.objectContaining({ owner: 'identity', type: 'personal', available: true })],
      });

      const settings = await fetch(`${origin}/api/v1/assistant/settings`, { headers });
      expect(settings.status).toBe(200);
      const currentSettings = await settings.json() as { version: number };
      const saved = await fetch(`${origin}/api/v1/assistant/settings`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ instructions: '保留个人设置。', stylePrompt: '', version: currentSettings.version }),
      });
      expect(saved.status).toBe(200);

      const sessionResponse = await fetch(`${origin}/api/v1/assistant/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: '无业务能力会话',
          scope: { owner: 'identity', type: 'personal', contractVersion: 1, data: {} },
        }),
      });
      expect(sessionResponse.status).toBe(201);
      const session = await sessionResponse.json() as { id: string; scopeVersion: number };
      const execution = await fetch(`${origin}/api/v1/assistant/sessions/${session.id}/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          content: '模型未配置时不能伪造回复。',
          clientMessageId: randomUUID(),
          expectedScopeVersion: session.scopeVersion,
        }),
      });
      expect(execution.status).toBe(503);
      await expect(execution.json()).resolves.toMatchObject({
        error: { code: 'model_not_configured' },
      });
    } finally {
      await close();
    }
  });

  it('keeps authorized Work queries available and denies an ungranted project in the default composition', async () => {
    const { origin, close } = await startApp();
    try {
      const fixture = await workFixture();
      const headers = { cookie: fixture.cookie };

      const authorizedResponse = await fetch(`${origin}/api/v1/projects/${fixture.projectId}/issues`, { headers });
      expect(authorizedResponse.status).toBe(200);
      await expect(authorizedResponse.json()).resolves.toMatchObject({
        scope: { projectId: fixture.projectId, includeDescendants: false, mode: 'project' },
        total: 1,
        items: [expect.objectContaining({ id: fixture.issueId, title: '真实装配可查询工作项' })],
      });

      const deniedResponse = await fetch(`${origin}/api/v1/projects/${fixture.privateProjectId}/issues`, { headers });
      expect(deniedResponse.status).toBe(403);
      await expect(deniedResponse.json()).resolves.toMatchObject({ error: { code: 'PROJECT_ACCESS_DENIED' } });
    } finally {
      await close();
    }
  });

  it('enforces owner delegation on grant commands and makes revocation visible to subsequent HTTP reads', async () => {
    const { origin, close } = await startApp();
    try {
      const manager = await workFixture();
      const personId = randomUUID(), token = randomUUID(), csrfToken = randomUUID();
      await runtime.pool.query('insert into people(id,tenant_id,name) values($1,$2,$3)', [personId, manager.tenantId, '待授权读者']);
      await runtime.pool.query("insert into sessions(token_hash,tenant_id,person_id,csrf_token,expires_at) values($1,$2,$3,$4,now()+interval '1 hour')", [
        createHash('sha256').update(token).digest('hex'), manager.tenantId, personId, csrfToken,
      ]);
      const readerHeaders = { cookie: `yfp_session=${token}` };
      const command = (body: unknown) => fetch(`${origin}/api/v1/authorization/commands`, {
        method: 'POST', headers: { cookie: manager.cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const overview = await fetch(`${origin}/api/v1/authorization`, { headers: { cookie: manager.cookie } });
      expect(overview.status).toBe(200);
      const before = await overview.json();
      expect(before.grants.some((grant: { resourceId: string }) => grant.resourceId === manager.privateProjectId)).toBe(false);
      expect((await command({ kind: 'organization', personId: manager.personId, enabled: true, expectedVersion: 1 })).status).toBe(403);
      expect((await fetch(`${origin}/api/v1/issues/${manager.issueId}`, { headers: readerHeaders })).status).toBe(403);

      const granted = await command({ kind: 'work.member', projectId: manager.projectId, input: {
        personId, role: 'member', expectedVersion: null,
      } });
      expect(granted.status).toBe(200);
      const grantedVersion = (await granted.json()).authorizationVersion;
      expect(grantedVersion).toBeGreaterThan(before.authorizationVersion);
      expect((await fetch(`${origin}/api/v1/projects/${manager.projectId}/issues`, { headers: readerHeaders })).status).toBe(403);
      const body = await fetch(`${origin}/api/v1/issues/${manager.issueId}`, { headers: readerHeaders });
      expect(body.status).toBe(200);
      await expect(body.json()).resolves.toMatchObject({ id: manager.issueId, title: '真实装配可查询工作项' });
      const resource = `${origin}/api/v1/authorization/resources/work.issue/${manager.issueId}?action=reference&scopeVersion=1`;
      expect((await fetch(`${resource}&contractVersion=1`, { headers: readerHeaders })).status).toBe(200);
      expect((await fetch(`${resource}&contractVersion=99`, { headers: readerHeaders })).status).toBe(403);
      expect((await fetch(`${origin}/api/v1/authorization/resources/unknown.resource/${manager.issueId}?action=single&contractVersion=1&scopeVersion=0`, { headers: readerHeaders })).status).toBe(403);
      const revoked = await command({ kind: 'work.remove', projectId: manager.projectId, personId, expectedVersion: 1 });
      expect(revoked.status).toBe(200);
      expect((await revoked.json()).authorizationVersion).toBeGreaterThan(grantedVersion);
      expect((await fetch(`${origin}/api/v1/issues/${manager.issueId}`, { headers: readerHeaders })).status).toBe(403);
      expect((await fetch(`${resource}&contractVersion=1`, { headers: readerHeaders })).status).toBe(403);
    } finally { await close(); }
  });

  it('manages core organization grants without Work and protects optimistic versions and the last administrator', async () => {
    const identity = backendModuleDefinitions.find(definition => definition.id === 'identity')!;
    const { origin, close } = await startApp([identity]);
    try {
      const admin = await authenticatedMember('唯一组织管理员', '授权管理租户');
      const targetId = randomUUID(), targetToken = randomUUID();
      await runtime.pool.query("insert into role_grants(tenant_id,person_id,role_key,resource_type,resource_id) values($1,$2,'identity.organization-admin','identity.organization',$1)", [admin.tenantId, admin.personId]);
      await runtime.pool.query('insert into people(id,tenant_id,name) values($1,$2,$3)', [targetId, admin.tenantId, '第二管理员']);
      await runtime.pool.query("insert into sessions(token_hash,tenant_id,person_id,csrf_token,expires_at) values($1,$2,$3,$4,now()+interval '1 hour')", [
        createHash('sha256').update(targetToken).digest('hex'), admin.tenantId, targetId, randomUUID(),
      ]);
      const command = (personId: string, enabled: boolean, expectedVersion: number) => fetch(`${origin}/api/v1/authorization/commands`, {
        method: 'POST', headers: { cookie: admin.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'organization', personId, enabled, expectedVersion }),
      });
      expect((await command(admin.personId, false, 1)).status).toBe(409);
      expect((await command(targetId, true, 1)).status).toBe(200);
      const headers = { cookie: `yfp_session=${targetToken}` };
      const session = await fetch(`${origin}/api/v1/session`, { headers });
      await expect(session.json()).resolves.toMatchObject({ isAdmin: true });
      const work = await fetch(`${origin}/api/v1/work/context`, { headers });
      expect(work.status).toBe(404);
      expect((await command(targetId, false, 1)).status).toBe(409);
      expect((await command(targetId, false, 2)).status).toBe(200);
      const revokedSession = await fetch(`${origin}/api/v1/session`, { headers });
      await expect(revokedSession.json()).resolves.toMatchObject({ isAdmin: false });
    } finally { await close(); }
  });

  it('rejects a factory that reads an undeclared provider even when that provider is deployed', () => {
    const definitions = backendModuleDefinitions.map(definition => definition.id === 'work'
      ? { ...definition, dependencies: [] }
      : definition);
    expect(() => createBackend({ moduleManifest: createBackendManifest(definitions) } as Runtime, definitions)).toThrow(expect.objectContaining({
      code: 'module_initialization_failed',
      owner: 'work',
      cause: expect.objectContaining({ code: 'invalid_definition', contribution: 'notifications' }),
    }));
  });

  it('prevents a worker from reading business data through an undeclared provider', async () => {
    const fixture = await workFixture();
    const definitions = backendModuleDefinitions.map(definition => definition.id === 'notifications'
      ? {
        ...definition,
        workers: definition.workers.map(worker => ({
          ...worker,
          execute: async (get: Parameters<BackendModuleDefinition['create']>[1]) => {
            await get('work').listProjects(fixture);
          },
        })),
      }
      : definition);
    const worker = createBackend(runtime, definitions).workers.find(worker => worker.name === 'notification')!;
    await expect(worker.execute({}, new AbortController().signal)).rejects.toMatchObject({
      code: 'invalid_definition', owner: 'notifications', contribution: 'work',
    });
  });
});
