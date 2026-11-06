import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { closeRuntime, createRuntime, type Runtime } from '@yfp/database';
import { AuthService } from '@yfp/backend/auth';
import { AppModule } from '../dist/app.module.js';
import { clearTestModuleState, provisionTestModules } from '../../../packages/backend/test/module-fixtures.js';

let runtime: Runtime;
let app: NestExpressApplication;
let origin: string;
const tenantId = randomUUID(), teamId = randomUUID(), projectId = randomUUID(), personId = randomUUID(), issueId = randomUUID();
const token = randomUUID();
const headers = { cookie: `yfp_session=${token}`, 'content-type': 'application/json', 'x-yfp-work-epoch': '1' };

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') throw new Error('Isolated yfp_test database required');
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  await runtime.pool.query('insert into tenants(id,name,feishu_tenant_key) values($1,$2,$3)', [tenantId, 'HTTP comment test', tenantId]);
  await provisionTestModules(runtime, tenantId);
  await runtime.pool.query('insert into teams(id,tenant_id,name) values($1,$2,$3)', [teamId, tenantId, 'team']);
  await runtime.pool.query('insert into projects(id,tenant_id,team_id,name) values($1,$2,$3,$4)', [projectId, tenantId, teamId, 'project']);
  await runtime.pool.query('insert into people(id,tenant_id,name) values($1,$2,$3)', [personId, tenantId, 'member']);
  await runtime.pool.query('insert into memberships(tenant_id,project_id,person_id) values($1,$2,$3)', [tenantId, projectId, personId]);
  await runtime.pool.query("insert into role_grants(tenant_id,person_id,role_key,resource_type,resource_id,scope_version) values($1,$2,'work.project-manager','work.project',$3,0)", [
    tenantId, personId, projectId,
  ]);
  await runtime.pool.query('insert into issues(id,tenant_id,project_id,team_id,title) values($1,$2,$3,$4,$5)', [issueId, tenantId, projectId, teamId, 'HTTP deletion']);
  await runtime.pool.query("insert into sessions(token_hash,tenant_id,person_id,csrf_token,expires_at) values($1,$2,$3,$4,now()+interval '1 hour')", [createHash('sha256').update(token).digest('hex'), tenantId, personId, randomUUID()]);
  app = await NestFactory.create<NestExpressApplication>(AppModule.register(runtime), { logger: false });
  const auth = app.get(AuthService);
  app.use(async (request: Parameters<AuthService['authenticate']>[0] & { auth?: unknown }, _response: unknown, next: () => void) => {
    request.auth = await auth.authenticate(request);
    next();
  });
  await app.listen(0, '127.0.0.1');
  origin = await app.getUrl();
}, 30_000);

afterAll(async () => {
  if (app) await app.close();
  if (!runtime) return;
  await clearTestModuleState(runtime.db, tenantId);
  for (const table of ['collaboration_audit_events', 'thread_comment_revisions', 'thread_comments', 'threads', 'issues', 'role_grants', 'memberships', 'sessions', 'people', 'projects', 'teams']) await runtime.pool.query(`delete from ${table} where tenant_id=$1`, [tenantId]);
  await runtime.pool.query('delete from tenants where id=$1', [tenantId]);
  await closeRuntime(runtime);
});

it('completes comment deletion with no-content HTTP semantics and exposes the persisted tombstone', async () => {
  const resourcePath = `/collaboration/resources/work/issue/1/${issueId}`;
  const created = await fetch(`${origin}${resourcePath}/comments`, { method: 'POST', headers, body: JSON.stringify({ content: { version: 2, markdown: '**Delete this discussion**' }, parentId: null, idempotencyKey: randomUUID() }) });
  expect(created.status).toBe(201);
  const comment = await created.json() as { id: string; revision: number };
  const removed = await fetch(`${origin}/comments/${comment.id}`, { method: 'DELETE', headers, body: JSON.stringify({ expectedRevision: comment.revision }) });
  expect(removed.status).toBe(204);
  expect(await removed.text()).toBe('');
  const timeline = await fetch(`${origin}${resourcePath}/thread`, { headers }).then(response => response.json()) as {
    thread: { resource: { owner: string; type: string; contractVersion: number; id: string } };
    comments: Array<{ id: string; deleted: boolean; content: unknown }>;
  };
  expect(timeline.thread.resource).toEqual({ owner: 'work', type: 'issue', contractVersion: 1, id: issueId });
  expect(timeline.comments.find(candidate => candidate.id === comment.id)).toMatchObject({ deleted: true, content: null });
});
