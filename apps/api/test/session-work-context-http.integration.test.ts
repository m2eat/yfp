import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { ArgumentsHost } from '@nestjs/common';
import { closeRuntime, createRuntime, type Runtime } from '@yfp/database';
import { AuthService } from '@yfp/backend/auth';
import { DomainError } from '@yfp/backend/errors';
import { AppModule } from '../dist/app.module.js';

type AuthenticatedMember = {
  tenantId: string;
  personId: string;
  csrfToken: string;
  cookie: string;
};

type WorkContextResponse = {
  projects: Array<{ id: string; role: string }>;
  projectAncestors: Array<{ id: string; parentId: string | null; name: string; archived: boolean }>;
};

type ScopedFixture = AuthenticatedMember & {
  rootProjectId: string;
  parentProjectId: string;
  authorizedProjectId: string;
  siblingProjectId: string;
  unrelatedProjectId: string;
  otherTenantProjectId: string;
};

let runtime: Runtime;
let app: NestExpressApplication;
let origin: string;
const fixtureTenantIds = new Set<string>();

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  app = await NestFactory.create<NestExpressApplication>(AppModule.register(runtime), { logger: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters({
    catch(error: unknown, host: ArgumentsHost) {
      const response = host.switchToHttp().getResponse();
      const status = error instanceof DomainError ? error.status : 500;
      response.status(status).json({ error: { code: error instanceof DomainError ? error.code : 'INTERNAL_ERROR' } });
    },
  });
  const auth = app.get(AuthService);
  app.use(async (request: Parameters<AuthService['authenticate']>[0] & { auth?: unknown }, _response: unknown, next: () => void) => {
    request.auth = await auth.authenticate(request);
    next();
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

async function authenticatedMember(name: string, tenantName: string): Promise<AuthenticatedMember> {
  const tenantId = randomUUID();
  const personId = randomUUID();
  const csrfToken = randomUUID();
  const token = randomUUID();
  fixtureTenantIds.add(tenantId);
  await runtime.pool.query('insert into tenants(id,name,feishu_tenant_key) values($1,$2,$3)', [tenantId, tenantName, `http_context_${tenantId}`]);
  await runtime.pool.query('insert into people(id,tenant_id,name) values($1,$2,$3)', [personId, tenantId, name]);
  await runtime.pool.query("insert into sessions(token_hash,tenant_id,person_id,csrf_token,expires_at) values($1,$2,$3,$4,now()+interval '1 hour')", [
    createHash('sha256').update(token).digest('hex'), tenantId, personId, csrfToken,
  ]);
  return { tenantId, personId, csrfToken, cookie: `yfp_session=${token}` };
}

async function scopedFixture(): Promise<ScopedFixture> {
  const member = await authenticatedMember('获权成员', '工作上下文租户');
  const teamId = randomUUID();
  const rootProjectId = randomUUID();
  const parentProjectId = randomUUID();
  const authorizedProjectId = randomUUID();
  const siblingProjectId = randomUUID();
  const unrelatedProjectId = randomUUID();
  const otherTenantId = randomUUID();
  const otherTeamId = randomUUID();
  const otherTenantProjectId = randomUUID();
  fixtureTenantIds.add(otherTenantId);

  await runtime.pool.query('insert into teams(id,tenant_id,name) values($1,$2,$3)', [teamId, member.tenantId, '工作上下文团队']);
  await runtime.pool.query('insert into projects(id,tenant_id,team_id,name) values($1,$2,$3,$4)', [rootProjectId, member.tenantId, teamId, '最小祖先根项目']);
  await runtime.pool.query('insert into projects(id,tenant_id,team_id,parent_id,name) values($1,$2,$3,$4,$5)', [parentProjectId, member.tenantId, teamId, rootProjectId, '最小祖先父项目']);
  await runtime.pool.query('insert into projects(id,tenant_id,team_id,parent_id,name) values($1,$2,$3,$4,$5)', [authorizedProjectId, member.tenantId, teamId, parentProjectId, '本人获权项目']);
  await runtime.pool.query('insert into projects(id,tenant_id,team_id,parent_id,name) values($1,$2,$3,$4,$5)', [siblingProjectId, member.tenantId, teamId, parentProjectId, '同级未获权项目']);
  await runtime.pool.query('insert into projects(id,tenant_id,team_id,name) values($1,$2,$3,$4)', [unrelatedProjectId, member.tenantId, teamId, '无关项目']);
  await runtime.pool.query('insert into memberships(tenant_id,project_id,person_id) values($1,$2,$3)', [member.tenantId, authorizedProjectId, member.personId]);
  await runtime.pool.query("insert into role_grants(tenant_id,person_id,role_key,resource_type,resource_id,scope_version) values($1,$2,'work.project-member','work.project',$3,0)", [
    member.tenantId, member.personId, authorizedProjectId,
  ]);
  await runtime.pool.query('insert into tenants(id,name,feishu_tenant_key) values($1,$2,$3)', [otherTenantId, '其他租户', `http_context_${otherTenantId}`]);
  await runtime.pool.query('insert into teams(id,tenant_id,name) values($1,$2,$3)', [otherTeamId, otherTenantId, '其他租户团队']);
  await runtime.pool.query('insert into projects(id,tenant_id,team_id,name) values($1,$2,$3,$4)', [otherTenantProjectId, otherTenantId, otherTeamId, '其他租户项目']);

  return {
    ...member,
    rootProjectId,
    parentProjectId,
    authorizedProjectId,
    siblingProjectId,
    unrelatedProjectId,
    otherTenantProjectId,
  };
}

async function workContext(member: AuthenticatedMember): Promise<WorkContextResponse> {
  const response = await fetch(`${origin}/api/v1/work/context`, { headers: { cookie: member.cookie } });
  expect(response.status).toBe(200);
  return response.json() as Promise<WorkContextResponse>;
}

async function cleanupTenant(tenantId: string): Promise<void> {
  await runtime.pool.query('delete from issues where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from sessions where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from role_grants where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from memberships where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from projects where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from people where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from teams where tenant_id=$1', [tenantId]);
  await runtime.pool.query('delete from tenants where id=$1', [tenantId]);
}

describe('session and work context HTTP boundary', () => {
  it('serves a valid member without a work project and keeps the work context empty', async () => {
    const member = await authenticatedMember('无项目成员', '基础会话租户');

    const sessionResponse = await fetch(`${origin}/api/v1/session`, { headers: { cookie: member.cookie } });
    expect(sessionResponse.status).toBe(200);
    const session = await sessionResponse.json() as {
      person: { id: string; name: string };
      tenant: { id: string; name: string };
      csrfToken: string;
      modules: {
        version: number;
        items: Array<{ id: string; state: string; epoch: number; available: boolean }>;
      };
    };
    expect(session.person).toMatchObject({ id: member.personId, name: '无项目成员' });
    expect(session.tenant).toMatchObject({ id: member.tenantId, name: '基础会话租户' });
    expect(session.csrfToken).toBe(member.csrfToken);
    expect(session.modules).toMatchObject({
      version: 1,
      items: expect.arrayContaining([
        { id: 'identity', state: 'enabled', epoch: 1, available: true },
        { id: 'reports', state: 'enabled', epoch: 1, available: true },
      ]),
    });
    expect(await workContext(member)).toEqual({ projects: [], projectAncestors: [] });
  });

  it('exposes only the member work scope and the necessary ancestor navigation', async () => {
    const fixture = await scopedFixture();

    const context = await workContext(fixture);
    expect(context.projects).toEqual([
      expect.objectContaining({ id: fixture.authorizedProjectId, role: 'member' }),
    ]);
    expect(context.projectAncestors).toHaveLength(2);
    expect(context.projectAncestors).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: fixture.rootProjectId, parentId: null, name: '最小祖先根项目' }),
      expect.objectContaining({ id: fixture.parentProjectId, parentId: fixture.rootProjectId, name: '最小祖先父项目' }),
    ]));
    const disclosedIds = [...context.projects, ...context.projectAncestors].map(project => project.id);
    expect(disclosedIds).not.toContain(fixture.siblingProjectId);
    expect(disclosedIds).not.toContain(fixture.unrelatedProjectId);
    expect(disclosedIds).not.toContain(fixture.otherTenantProjectId);
  });

  it('serves 我的工作 buckets, the navigation count preference and the person\'s open decision items', async () => {
    const fixture = await scopedFixture();
    const session = await (await fetch(`${origin}/api/v1/session`, { headers: { cookie: fixture.cookie } })).json() as { preferences: { workBadge: boolean } };
    expect(session.preferences.workBadge).toBe(true);
    await runtime.pool.query("insert into issues(id,tenant_id,project_id,team_id,title,owner_id,target_date) select $1,$2,$3,team_id,'去年的事',$4,'2020-01-01' from projects where id=$3", [
      randomUUID(), fixture.tenantId, fixture.authorizedProjectId, fixture.personId,
    ]);
    const response = await fetch(`${origin}/api/v1/me/work/buckets?limit=10`, { headers: { cookie: fixture.cookie } });
    expect(response.status).toBe(200);
    const buckets = await response.json() as { counts: Record<string, number>; items: Array<{ title: string; bucket: string }> };
    expect(buckets.counts).toMatchObject({ overdue: 1, total: 1 });
    expect(buckets.items).toEqual([expect.objectContaining({ title: '去年的事', bucket: 'overdue' })]);
    const actions = await fetch(`${origin}/api/v1/assistant/my-actions`, { headers: { cookie: fixture.cookie } });
    expect(actions.status).toBe(200);
    expect(await actions.json()).toEqual([]);
  });

  it('serves a member the project overview without the manager-only sections, and refuses a project they cannot read', async () => {
    const fixture = await scopedFixture();
    const response = await fetch(`${origin}/api/v1/projects/${fixture.authorizedProjectId}/overview`, { headers: { cookie: fixture.cookie } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ projectId: fixture.authorizedProjectId, viewer: { manager: false }, decisions: null, capacity: null, stages: { total: 0 } });
    const sibling = await fetch(`${origin}/api/v1/projects/${fixture.siblingProjectId}/overview`, { headers: { cookie: fixture.cookie } });
    expect(sibling.status).toBe(403);
  });

  it('drops revoked and expired scope immediately and refuses an inactive identity', async () => {
    const fixture = await scopedFixture();
    expect((await workContext(fixture)).projects.map(project => project.id)).toEqual([fixture.authorizedProjectId]);

    await runtime.pool.query("delete from role_grants where tenant_id=$1 and person_id=$2 and resource_type='work.project' and resource_id=$3", [
      fixture.tenantId, fixture.personId, fixture.authorizedProjectId,
    ]);
    expect(await workContext(fixture)).toEqual({ projects: [], projectAncestors: [] });

    await runtime.pool.query("insert into role_grants(tenant_id,person_id,role_key,resource_type,resource_id,scope_version,valid_until) values($1,$2,'work.project-member','work.project',$3,0,now()-interval '1 minute')", [
      fixture.tenantId, fixture.personId, fixture.authorizedProjectId,
    ]);
    expect(await workContext(fixture)).toEqual({ projects: [], projectAncestors: [] });

    await runtime.pool.query('update people set active=false where tenant_id=$1 and id=$2', [fixture.tenantId, fixture.personId]);
    const inactiveResponse = await fetch(`${origin}/api/v1/work/context`, { headers: { cookie: fixture.cookie } });
    expect(inactiveResponse.status).toBe(401);
  });
});
