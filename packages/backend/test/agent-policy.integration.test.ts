import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  accessRoles, agentPolicies, agentRunLinks, agentSessions, auditEvents, closeRuntime, createRuntime, memberships, people, projects,
  roleGrants, runs, teams, tenants, type Runtime,
} from '@yfp/database';
import type { Actor, AgentPolicySettings } from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import { agentBlockedReason, mergeAgentPolicies } from '../src/agent-policy.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

let runtime: Runtime;
let backend: BackendAssembly;
const tenantsToClean = new Set<string>();
const personalScope = { owner: 'identity', type: 'personal', contractVersion: 1, data: {} };

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  backend = createBackend(runtime);
}, 30_000);

afterEach(async () => {
  for (const tenantId of tenantsToClean) {
    await clearTestModuleState(runtime.db, tenantId);
    await runtime.db.delete(agentRunLinks).where(eq(agentRunLinks.tenantId, tenantId));
    await runtime.db.delete(runs).where(eq(runs.tenantId, tenantId));
    await runtime.db.delete(agentSessions).where(eq(agentSessions.tenantId, tenantId));
    await runtime.db.delete(agentPolicies).where(eq(agentPolicies.tenantId, tenantId));
    await runtime.db.delete(accessRoles).where(eq(accessRoles.tenantId, tenantId));
    await runtime.db.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
    await runtime.db.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
    await runtime.db.delete(memberships).where(eq(memberships.tenantId, tenantId));
    await runtime.db.delete(projects).where(eq(projects.tenantId, tenantId));
    await runtime.db.delete(people).where(eq(people.tenantId, tenantId));
    await runtime.db.delete(teams).where(eq(teams.tenantId, tenantId));
    await runtime.db.delete(tenants).where(eq(tenants.id, tenantId));
  }
  tenantsToClean.clear();
});

afterAll(async () => {
  if (runtime) await closeRuntime(runtime);
});

const open: AgentPolicySettings = {
  enabled: true, modelIds: [], dailyRuns: null, monthlyRuns: null, dailyCostUsd: null, monthlyCostUsd: null,
  scopes: ['personal'], toolDomains: [], maxRisk: 'read', channels: ['web'], allowAutomation: false,
};

async function fixture() {
  const tenantId = randomUUID();
  const teamId = randomUUID();
  const projectId = randomUUID();
  const admin: Actor = { tenantId, personId: randomUUID() };
  const member: Actor = { tenantId, personId: randomUUID() };
  const staff: Actor = { tenantId, personId: randomUUID() };
  tenantsToClean.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '策略租户', feishuTenantKey: `test_policy_${tenantId}` });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '团队' });
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '项目' });
  await runtime.db.insert(people).values([
    { id: admin.personId, tenantId, name: '管理员' },
    { id: member.personId, tenantId, name: '项目成员' },
    { id: staff.personId, tenantId, name: '普通员工' },
  ]);
  await runtime.db.insert(memberships).values({ tenantId, projectId, personId: member.personId });
  await runtime.db.insert(roleGrants).values([organizationAdminGrant(tenantId, admin.personId), projectGrant(tenantId, member.personId, projectId, 'member')]);
  return { tenantId, projectId, admin, member, staff };
}

const policyInput = (settings: Partial<AgentPolicySettings>, version = 0) => ({ ...open, ...settings, version });

describe('merging Agent policies', () => {
  it('takes the most generous value and ignores disabled roles', () => {
    const merged = mergeAgentPolicies([
      { ...open, dailyRuns: 10, scopes: ['personal'], toolDomains: ['work'] },
      { ...open, dailyRuns: 30, scopes: ['project'], toolDomains: ['reports'], maxRisk: 'direct', channels: ['feishu'] },
      { ...open, enabled: false, maxRisk: 'confirm', dailyRuns: null },
    ]);
    expect(merged).toMatchObject({
      enabled: true, dailyRuns: 30, scopes: ['personal', 'project'], toolDomains: ['work', 'reports'], maxRisk: 'direct', channels: ['web', 'feishu'],
    });
    expect(mergeAgentPolicies([{ ...open, dailyRuns: 5 }, { ...open, dailyRuns: null, modelIds: [] }])).toMatchObject({ dailyRuns: null, modelIds: [] });
    expect(mergeAgentPolicies([{ ...open, enabled: false }]).enabled).toBe(false);
    expect(agentBlockedReason({ ...open, dailyRuns: 2 }, { todayRuns: 2, monthRuns: 2, todayCostUsd: 0, monthCostUsd: 0 })).toContain('今日');
  });
});

describe('Agent policy enforcement', () => {
  it('gives staff the self-service Agent by default and lets admins switch it off by role', async () => {
    const f = await fixture();
    const policy = backend.get('agentPolicy');
    const agent = backend.get('agent');
    expect(await policy.effective(f.staff)).toMatchObject({ enabled: true, scopes: ['personal'], maxRisk: 'direct', dailyRuns: 50 });
    expect(await policy.effective(f.member)).toMatchObject({ scopes: ['personal', 'project'] });
    expect((await policy.effective(f.admin)).maxRisk).toBe('confirm');

    await policy.setPolicy(f.admin, 'role', 'identity.everyone', policyInput({ enabled: false }));
    await expect(agent.createSession(f.staff, { scope: personalScope })).rejects.toMatchObject({ code: 'AGENT_DISABLED' });
    await expect(agent.mentions(f.staff, { query: '', scope: personalScope })).rejects.toMatchObject({ code: 'AGENT_DISABLED' });
    // The project-member role still enables the member.
    expect((await policy.effective(f.member)).enabled).toBe(true);

    await expect(policy.setPolicy(f.member, 'person', f.staff.personId, policyInput({}))).rejects.toMatchObject({ code: 'ORG_ADMIN_REQUIRED' });
    await expect(policy.setPolicy(f.admin, 'person', f.staff.personId, policyInput({ modelIds: [randomUUID()] })))
      .rejects.toMatchObject({ code: 'AGENT_POLICY_MODEL_UNKNOWN' });
    await policy.setPolicy(f.admin, 'person', f.staff.personId, policyInput({ dailyRuns: 1 }));
    expect((await policy.effective(f.staff)).source).toEqual({ kind: 'person' });
    const session = await agent.createSession(f.staff, { scope: personalScope });
    await expect(agent.sendMessage(f.staff, session.id, { content: '你好', clientMessageId: randomUUID(), expectedScopeVersion: 1 }, { channel: 'feishu' }))
      .rejects.toMatchObject({ code: 'AGENT_CHANNEL_NOT_ALLOWED' });

    const [run] = await runtime.db.insert(runs).values({ tenantId: f.tenantId, actorId: f.staff.personId, prompt: '你好', status: 'succeeded' }).returning();
    await runtime.db.insert(agentRunLinks).values({
      tenantId: f.tenantId, runId: run!.id, sessionId: session.id,
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, costUsd: 0.25 },
    });
    expect((await policy.effective(f.staff)).usage).toEqual({ todayRuns: 1, monthRuns: 1, todayCostUsd: 0.25, monthCostUsd: 0.25 });
    await expect(agent.sendMessage(f.staff, session.id, { content: '再来', clientMessageId: randomUUID(), expectedScopeVersion: 1 }))
      .rejects.toMatchObject({ code: 'AGENT_QUOTA_EXCEEDED', status: 429 });

    await policy.resetPolicy(f.admin, 'person', f.staff.personId);
    expect((await policy.effective(f.staff)).enabled).toBe(false);
  });

  it('removes tools above the allowed risk or outside the allowed areas', async () => {
    const f = await fixture();
    const policy = backend.get('agentPolicy');
    const toolNames = async () => (await backend.agentRegistry.snapshot(f.staff, personalScope)).tools.map(tool => tool.name);
    expect(await toolNames()).toContain('reports_prepare_draft');
    await policy.setPolicy(f.admin, 'person', f.staff.personId, policyInput({ maxRisk: 'read' }));
    const readOnly = await toolNames();
    expect(readOnly).not.toContain('reports_prepare_draft');
    expect(readOnly).toContain('work_get_personal_summary');
    await policy.setPolicy(f.admin, 'person', f.staff.personId, policyInput({ maxRisk: 'confirm', toolDomains: ['identity'] }, 1));
    expect((await toolNames()).every(name => name.startsWith('identity_'))).toBe(true);
  });
});

describe('organization-wide Agent controls', () => {
  it('caps self-service cost by default and stops everyone with the organization switch', async () => {
    const f = await fixture();
    const policy = backend.get('agentPolicy');
    expect(await policy.effective(f.staff)).toMatchObject({ dailyRuns: 50, dailyCostUsd: 2, monthlyCostUsd: 20 });
    expect(await policy.effective(f.member)).toMatchObject({ dailyCostUsd: 2, monthlyCostUsd: 20 });

    await expect(policy.setOrganization(f.member, { enabled: false })).rejects.toMatchObject({ code: 'ORG_ADMIN_REQUIRED' });
    await policy.setOrganization(f.admin, { enabled: false });
    expect(await policy.organization(f.admin)).toEqual({ enabled: false });
    for (const actor of [f.staff, f.member, f.admin]) {
      expect(await policy.effective(actor)).toMatchObject({ enabled: false, allowAutomation: false, blockedReason: '组织已暂停使用 Agent，请联系管理员。' });
    }
    await expect(backend.get('agent').createSession(f.admin, { scope: personalScope })).rejects.toMatchObject({ code: 'AGENT_DISABLED' });
    await expect(backend.get('commandTools').listToolsFor(f.member, 'mcp', personalScope)).rejects.toMatchObject({ code: 'AGENT_DISABLED' });

    await policy.setOrganization(f.admin, { enabled: true });
    expect((await policy.effective(f.admin)).enabled).toBe(true);
  });

  it('re-checks policy on every tool call of a run already under way', async () => {
    const f = await fixture();
    const registry = backend.agentRegistry;
    const snapshot = await registry.snapshot(f.staff, personalScope);
    const context = {
      actor: f.staff, scope: personalScope, run: { id: randomUUID(), token: randomUUID() }, signal: new AbortController().signal,
      checkpoint: async () => {}, emit: async () => {}, recordSources: async () => {}, recordArtifact: async () => {}, bindTarget: async () => {},
      invoke: async () => null,
    };
    const tools = await registry.tools(f.staff, personalScope, snapshot, context);
    const summary = tools.find(tool => tool.name === 'work_get_personal_summary')!;
    await expect(summary.execute('call-1', {}, context.signal)).resolves.toBeDefined();

    await backend.get('agentPolicy').setOrganization(f.admin, { enabled: false });
    await expect(summary.execute('call-2', {}, context.signal)).rejects.toMatchObject({ code: 'ASSISTANT_CAPABILITY_UNAVAILABLE' });
  });

  it('offers bulk reads to external Agents only with the export capability', async () => {
    const f = await fixture();
    const catalog = backend.get('commandTools');
    const projectScope = { owner: 'work', type: 'project', contractVersion: 1, data: { projectId: f.projectId, issueId: null, managerOnly: false } };
    const names = async (channel: 'web' | 'mcp') => (await catalog.listToolsFor(f.member, channel, projectScope)).map(tool => tool.name);

    expect(await names('web')).toContain('work_list_issues');
    const external = await names('mcp');
    expect(external).not.toContain('work_list_issues');
    expect(external).toContain('work_get_issue');
    await expect(catalog.callTool(f.member, 'mcp', projectScope, 'work_list_issues', {}, {
      via: { kind: 'mcp', client: { tokenId: randomUUID(), name: '测试客户端' }, changeSetId: randomUUID() },
    })).rejects.toMatchObject({ code: 'CAPABILITY_REQUIRED', status: 403 });

    await backend.get('access').updateRole(f.admin, 'work.project-member', { version: 0, capabilities: ['data.export'] });
    expect(await names('mcp')).toContain('work_list_issues');
  });
});
