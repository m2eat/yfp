import 'reflect-metadata';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { agentPolicies, closeRuntime, createRuntime, type Runtime } from '@yfp/database';
import { AppModule } from '../dist/app.module.js';
import { configureApp } from '../dist/http-setup.js';

/**
 * F1.5 end to end over HTTP, through the same middleware as the server: an external Agent connects to `/mcp` with a
 * personal token or an OAuth token, lists and calls the command tools, has confirmations confirmed on the Web, and is
 * cut off when its token is revoked or the person's policy drops the MCP channel.
 */

let runtime: Runtime;
let app: NestExpressApplication;
let origin: string;
const previousOrigin = process.env.APP_ORIGIN;
const fixtureTenants = new Set<string>();
const clientIds = new Set<string>();
const cleanupTables = [
  'mcp_tool_calls', 'command_activities', 'domain_events', 'oauth_authorization_codes', 'access_tokens', 'agent_policies', 'audit_events',
  'notification_deliveries', 'notifications', 'issue_watchers', 'issue_status_changes', 'issue_dependencies', 'issues', 'project_labels',
  'project_stage_settings', 'project_handler_rules', 'project_statuses', 'sessions', 'role_grants', 'memberships', 'projects', 'people', 'teams',
];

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
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  process.env.APP_ORIGIN = origin;
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  app = await NestFactory.create<NestExpressApplication>(AppModule.register(runtime), { logger: false, bodyParser: false });
  configureApp(app, origin);
  await app.listen(port, '127.0.0.1');
}, 30_000);

afterEach(async () => {
  for (const tenantId of fixtureTenants) {
    for (const table of cleanupTables) await runtime.pool.query(`delete from ${table} where tenant_id=$1`, [tenantId]).catch(() => undefined);
    await runtime.pool.query('delete from tenants where id=$1', [tenantId]).catch(() => undefined);
  }
  fixtureTenants.clear();
  for (const clientId of clientIds) await runtime.pool.query('delete from oauth_clients where client_id=$1', [clientId]);
  clientIds.clear();
});

afterAll(async () => {
  if (app) await app.close();
  if (runtime) await closeRuntime(runtime);
  if (previousOrigin === undefined) delete process.env.APP_ORIGIN;
  else process.env.APP_ORIGIN = previousOrigin;
});

type Session = { tenantId: string; personId: string; csrfToken: string; cookie: string };

const scenario = (preset: 'simple' | 'strict') => JSON.stringify({
  version: 1, preset, defaultView: 'table', visibleFields: ['priority', 'targetDate', 'acceptance'],
  enabledChecks: ['overdue', 'blocked', 'unassigned', 'intake', 'review', 'capacity', 'dependency', 'report', 'handoff', 'wip'],
});

async function fixture() {
  const tenantId = randomUUID();
  const teamId = randomUUID();
  const projectId = randomUUID();
  const managerId = randomUUID();
  const memberId = randomUUID();
  fixtureTenants.add(tenantId);
  await runtime.pool.query('insert into tenants(id,name,feishu_tenant_key) values($1,$2,$3)', [tenantId, 'MCP 租户', `mcp_http_${tenantId}`]);
  await runtime.pool.query('insert into teams(id,tenant_id,name) values($1,$2,$3)', [teamId, tenantId, '团队']);
  await runtime.pool.query('insert into people(id,tenant_id,name) values($1,$2,$3),($4,$2,$5)', [managerId, tenantId, '负责人', memberId, '成员']);
  await runtime.pool.query('insert into projects(id,tenant_id,team_id,name,lead_id,scenario) values($1,$2,$3,$4,$5,$6::jsonb)', [projectId, tenantId, teamId, '支付', managerId, scenario('simple')]);
  await runtime.pool.query('insert into memberships(tenant_id,project_id,person_id) values($1,$2,$3),($1,$2,$4)', [tenantId, projectId, managerId, memberId]);
  await runtime.pool.query(`insert into role_grants(tenant_id,person_id,role_key,resource_type,resource_id,scope_version)
    values($1,$2,'work.project-manager','work.project',$4,0),($1,$3,'work.project-member','work.project',$4,0)`, [tenantId, managerId, memberId, projectId]);
  return { tenantId, projectId, managerId, memberId, manager: await session(tenantId, managerId) };
}

async function session(tenantId: string, personId: string): Promise<Session> {
  const token = randomUUID();
  const csrfToken = randomUUID();
  await runtime.pool.query("insert into sessions(token_hash,tenant_id,person_id,csrf_token,expires_at) values($1,$2,$3,$4,now()+interval '1 hour')", [
    createHash('sha256').update(token).digest('hex'), tenantId, personId, csrfToken,
  ]);
  return { tenantId, personId, csrfToken, cookie: `yfp_session=${token}` };
}

/** A request from the Web app: session cookie, same origin and CSRF token. */
async function web<T>(who: Session, method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const response = await fetch(`${origin}/api/v1${path}`, {
    method,
    headers: { cookie: who.cookie, origin, 'x-csrf-token': who.csrfToken, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
}

let rpcId = 0;
/** One JSON-RPC message to `/mcp`, as an MCP client sends it over Streamable HTTP. */
async function mcp(token: string | null, method: string, params?: Record<string, unknown>, notification = false) {
  const response = await fetch(`${origin}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}), ...(notification ? {} : { id: ++rpcId }) }),
  });
  const text = await response.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, headers: response.headers, body };
}

type ToolList = { tools: Array<{ name: string; inputSchema: { properties?: Record<string, unknown>; required?: string[] }; annotations: { readOnlyHint: boolean } }> };

async function listTools(token: string) {
  const response = await mcp(token, 'tools/list');
  expect(response.status).toBe(200);
  return (response.body.result as ToolList).tools;
}

async function callTool<T = any>(token: string, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; value: T }> {
  const response = await mcp(token, 'tools/call', { name, arguments: args });
  expect(response.status).toBe(200);
  if (!response.body.result) throw new Error(JSON.stringify(response.body));
  const result = response.body.result as { content: Array<{ text: string }>; isError?: boolean };
  return { isError: result.isError === true, value: JSON.parse(result.content[0]!.text) as T };
}

async function personalToken(who: Session, access: 'read' | 'write', name = `Claude Code ${access}`) {
  const created = await web<{ token: { id: string; access: string; prefix: string }; secret: string }>(who, 'POST', '/connections/tokens', { name, access, expiresInDays: 30 });
  expect(created.status).toBe(201);
  expect(created.body.secret.startsWith(created.body.token.prefix)).toBe(true);
  return { id: created.body.token.id, secret: created.body.secret };
}

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

describe('MCP server', () => {
  it('lists and calls command tools with personal tokens, confirms on the Web, and stops a revoked token', async () => {
    const f = await fixture();
    const unauthenticated = await mcp(null, 'tools/list');
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`);

    const read = await personalToken(f.manager, 'read');
    const write = await personalToken(f.manager, 'write');
    // Only the hash is stored.
    const stored = await runtime.pool.query('select token_hash from access_tokens where id=$1', [write.id]);
    expect(stored.rows[0].token_hash).toBe(createHash('sha256').update(write.secret).digest('hex'));

    const initialized = await mcp(write.secret, 'initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.0.0' },
    });
    expect(initialized.status).toBe(200);
    expect(initialized.body.result).toMatchObject({ serverInfo: { name: 'yfp' }, capabilities: { tools: {} } });
    expect(initialized.body.result.instructions).toContain('projectId');
    expect((await mcp(write.secret, 'notifications/initialized', undefined, true)).status).toBe(202);

    // A read token sees only read tools; a write token also sees the project's write tools, each needing a projectId.
    const readTools = await listTools(read.secret);
    expect(readTools.every(tool => tool.annotations.readOnlyHint)).toBe(true);
    expect(readTools.map(tool => tool.name)).toEqual(expect.arrayContaining(['yfp_list_projects', 'work_list_issues', 'work_get_workflow', 'work_check_transition', 'work_list_personal_work']));
    expect(readTools.map(tool => tool.name)).not.toContain('work_create_issue');
    const writeTools = await listTools(write.secret);
    const create = writeTools.find(tool => tool.name === 'work_create_issue')!;
    expect(create.annotations.readOnlyHint).toBe(false);
    expect(create.inputSchema.required).toContain('projectId');
    expect(writeTools.map(tool => tool.name)).toEqual(expect.arrayContaining(['work_assign_simple_issue', 'work_move_issue_status']));
    expect(writeTools.find(tool => tool.name === 'work_list_personal_work')!.inputSchema.properties).not.toHaveProperty('projectId');

    const projects = await callTool(read.secret, 'yfp_list_projects', {});
    expect(projects.value.projects).toEqual([{ projectId: f.projectId, name: '支付', role: 'manager' }]);
    const refused = await callTool(read.secret, 'work_create_issue', { projectId: f.projectId, title: '只读令牌不能建' });
    expect(refused).toMatchObject({ isError: true, value: { error: { code: 'ACCESS_TOKEN_READ_ONLY' } } });
    const missingProject = await callTool(write.secret, 'work_create_issue', { title: '没有项目' });
    expect(missingProject).toMatchObject({ isError: true, value: { error: { code: 'MCP_PROJECT_REQUIRED' } } });

    // Create, list and move a work item.
    const created = await callTool(write.secret, 'work_create_issue', { projectId: f.projectId, title: '对账单导出' });
    expect(created.isError).toBe(false);
    const issueId = created.value.issue?.id ?? created.value.result?.id ?? created.value.id;
    expect(issueId).toEqual(expect.any(String));
    const listed = await callTool(read.secret, 'work_list_issues', { projectId: f.projectId });
    expect(JSON.stringify(listed.value)).toContain(issueId);

    const issue = await web<{ status: string; statusId: string; rowVersion: number }>(f.manager, 'GET', `/issues/${issueId}`);
    expect(issue.status).toBe(200);
    const status = await web<{ statuses: Array<{ id: string; name: string }> }>(f.manager, 'POST', `/projects/${f.projectId}/workflow/statuses`, {
      name: '待排期复核', stage: issue.body.status, color: 'blue',
    });
    expect(status.status).toBe(201);
    const target = status.body.statuses.find(candidate => candidate.name === '待排期复核')!;
    const moved = await callTool(write.secret, 'work_move_issue_status', { projectId: f.projectId, issueId, version: issue.body.rowVersion, statusId: target.id });
    expect(moved.isError).toBe(false);
    expect(JSON.stringify(moved.value)).toContain(target.id);

    // Recorded as through MCP with the client's name, and undoable on the Web like the Agent's latest action.
    const activities = await web<Array<{ id: string; command: string; via: string; client: string | null; undoable: boolean; changeSetId: string }>>(f.manager, 'GET', '/activities?limit=10');
    const move = activities.body.find(activity => activity.command === 'work.move_issue_status')!;
    expect(move).toMatchObject({ via: 'mcp', client: 'Claude Code write', undoable: true });
    expect(activities.body.find(activity => activity.command === 'work.create_issue')).toMatchObject({ via: 'mcp', client: 'Claude Code write', undoable: false });
    // Each tool call is a change set of its own: the move's set holds the move alone and can be undone as a whole.
    const createdActivity = activities.body.find(activity => activity.command === 'work.create_issue')!;
    const moveSet = await web<{ undoable: boolean; activities: Array<{ id: string }> }>(f.manager, 'GET', `/change-sets/${move.changeSetId}`);
    expect(moveSet.body).toMatchObject({ undoable: true, activities: [{ id: move.id }] });
    expect(createdActivity.changeSetId).not.toBe(move.changeSetId);
    expect((await web(f.manager, 'POST', `/change-sets/${createdActivity.changeSetId}/undo`)).status).toBe(409);
    expect((await web(f.manager, 'POST', `/activities/${move.id}/undo`)).status).toBe(200);
    expect((await web<{ statusId: string }>(f.manager, 'GET', `/issues/${issueId}`)).body.statusId).toBe(issue.body.statusId);

    // Assigning to someone else only prepares a confirmation, with a link to the Web.
    const current = await web<{ rowVersion: number }>(f.manager, 'GET', `/issues/${issueId}`);
    const assign = await callTool(write.secret, 'work_assign_simple_issue', {
      projectId: f.projectId, issueId, version: current.body.rowVersion, personId: f.memberId, reason: '熟悉对账',
    });
    expect(assign.isError).toBe(false);
    expect(assign.value).toMatchObject({ status: 'awaiting_confirmation', summary: '将「对账单导出」分派给成员', expiresAt: expect.any(String) });
    expect(assign.value.confirmUrl).toBe(`${origin}/confirm/${assign.value.activityId}`);
    expect((await web<{ assigneeId: string | null }>(f.manager, 'GET', `/issues/${issueId}`)).body.assigneeId).toBeNull();
    const pending = await web<{ status: string; via: string; client: string }>(f.manager, 'GET', `/activities/${assign.value.activityId}`);
    expect(pending.body).toMatchObject({ status: 'pending', via: 'mcp', client: 'Claude Code write' });
    expect((await web(f.manager, 'POST', `/activities/${assign.value.activityId}/confirm`)).status).toBe(200);
    expect((await web<{ assigneeId: string | null }>(f.manager, 'GET', `/issues/${issueId}`)).body.assigneeId).toBe(f.memberId);

    // Calls that change work count toward the Agent quota; reads do not.
    const usage = await runtime.pool.query('select count(*) filter (where counted)::int as counted, count(*)::int as total from mcp_tool_calls where tenant_id=$1', [f.tenantId]);
    expect(usage.rows[0]).toEqual({ counted: 3, total: 5 });

    // Listed in personal settings; revoking stops the token at once, and both are audited.
    const tokens = await web<Array<{ id: string; kind: string }>>(f.manager, 'GET', '/connections/tokens');
    expect(tokens.body.map(token => token.id)).toEqual(expect.arrayContaining([read.id, write.id]));
    expect((await web(f.manager, 'POST', `/connections/tokens/${write.id}/revoke`)).status).toBe(200);
    const revoked = await mcp(write.secret, 'tools/list');
    expect(revoked.status).toBe(401);
    expect(revoked.headers.get('www-authenticate')).toContain('error="invalid_token"');
    expect((await mcp(read.secret, 'tools/list')).status).toBe(200);
    const audits = await runtime.pool.query("select action, details from audit_events where tenant_id=$1 and action like 'access_token.%' order by created_at", [f.tenantId]);
    expect(audits.rows.map(row => row.action)).toEqual(['access_token.issued', 'access_token.issued', 'access_token.revoked']);
    expect(JSON.stringify(audits.rows)).not.toContain(write.secret);
  });

  it('issues tokens through OAuth with dynamic registration, PKCE and the consent page', async () => {
    const f = await fixture();
    const resource = await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`).then(response => response.json());
    expect(resource).toMatchObject({ resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: ['read', 'write'] });
    const metadata = await fetch(`${origin}/.well-known/oauth-authorization-server`).then(response => response.json());
    expect(metadata).toMatchObject({
      issuer: origin, authorization_endpoint: `${origin}/oauth/authorize`, token_endpoint: `${origin}/api/v1/oauth/token`,
      registration_endpoint: `${origin}/api/v1/oauth/register`, code_challenge_methods_supported: ['S256'],
    });

    const rejected = await fetch(metadata.registration_endpoint, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: '坏客户端', redirect_uris: ['http://evil.example/callback'] }),
    });
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ error: 'invalid_redirect_uri' });
    const registered = await fetch(metadata.registration_endpoint, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Claude Code', redirect_uris: ['http://localhost:33418/callback'], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] }),
    });
    expect(registered.status).toBe(201);
    const client = await registered.json() as { client_id: string };
    clientIds.add(client.client_id);

    // The consent page (signed in on the Web) shows the request, and the person grants read only.
    const { verifier, challenge } = pkce();
    const request = {
      response_type: 'code', client_id: client.client_id, redirect_uri: 'http://localhost:40123/callback', code_challenge: challenge,
      code_challenge_method: 'S256', state: 'xyz', scope: 'read write', resource: `${origin}/mcp`,
    };
    const preview = await web<{ clientName: string; requestedAccess: string }>(f.manager, 'GET', `/oauth/authorize/preview?${new URLSearchParams(request)}`);
    expect(preview.body).toMatchObject({ clientName: 'Claude Code', requestedAccess: 'write' });
    expect((await web(f.manager, 'GET', `/oauth/authorize/preview?${new URLSearchParams({ ...request, redirect_uri: 'https://elsewhere.example/cb' })}`)).status).toBe(400);
    const decided = await web<{ redirectTo: string }>(f.manager, 'POST', '/oauth/authorize', { request, access: 'read' });
    expect(decided.status).toBe(200);
    const redirect = new URL(decided.body.redirectTo);
    expect(`${redirect.origin}${redirect.pathname}`).toBe('http://localhost:40123/callback');
    expect(redirect.searchParams.get('state')).toBe('xyz');
    const code = redirect.searchParams.get('code')!;

    const exchange = (body: Record<string, string>) => fetch(metadata.token_endpoint, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body),
    });
    const tokenBody = { grant_type: 'authorization_code', code, redirect_uri: request.redirect_uri, client_id: client.client_id, code_verifier: verifier, resource: `${origin}/mcp` };
    const issued = await exchange(tokenBody);
    expect(issued.status).toBe(200);
    const token = await issued.json() as { access_token: string; token_type: string; scope: string; expires_in: number };
    expect(token).toMatchObject({ token_type: 'Bearer', scope: 'read' });
    // Codes are single use.
    expect(await (await exchange(tokenBody)).json()).toMatchObject({ error: 'invalid_grant' });

    const tools = await listTools(token.access_token);
    expect(tools.every(tool => tool.annotations.readOnlyHint)).toBe(true);
    const listed = await web<Array<{ id: string; kind: string; name: string; access: string }>>(f.manager, 'GET', '/connections/tokens');
    expect(listed.body).toEqual([expect.objectContaining({ kind: 'oauth', name: 'Claude Code', access: 'read' })]);

    // A wrong verifier is refused, and a denied request goes back to the client with access_denied.
    const second = pkce();
    const again = await web<{ redirectTo: string }>(f.manager, 'POST', '/oauth/authorize', { request: { ...request, code_challenge: second.challenge }, access: 'write' });
    const secondCode = new URL(again.body.redirectTo).searchParams.get('code')!;
    expect(await (await exchange({ ...tokenBody, code: secondCode, code_verifier: verifier })).json()).toMatchObject({ error: 'invalid_grant' });
    const denied = await web<{ redirectTo: string }>(f.manager, 'POST', '/oauth/authorize', { request, access: null });
    expect(new URL(denied.body.redirectTo).searchParams.get('error')).toBe('access_denied');

    // Without the MCP channel in the person's Agent policy, the connection is refused.
    await runtime.db.insert(agentPolicies).values({
      tenantId: f.tenantId, subjectType: 'person', subjectKey: f.managerId, enabled: true, modelIds: [], dailyRuns: null, monthlyRuns: null,
      dailyCostUsd: null, monthlyCostUsd: null, scopes: ['personal', 'project'], toolDomains: [], maxRisk: 'confirm', channels: ['web', 'feishu'], allowAutomation: false,
    });
    const blocked = await mcp(token.access_token, 'tools/list');
    expect(blocked.status).toBe(403);
    expect(blocked.body).toMatchObject({ error: { code: 'AGENT_CHANNEL_NOT_ALLOWED' } });
  });
});
