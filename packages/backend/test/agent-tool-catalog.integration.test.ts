import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  agentPolicies, closeRuntime, createRuntime, memberships, people, projects, reportTeamPolicies, roleGrants, teams, tenants, type Runtime,
} from '@yfp/database';
import type { Actor, AssistantScope, ReportPolicyRules } from '@yfp/contracts';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import type { AgentToolContext } from '../src/agent-contributions.js';
import type { CommandDefinition } from '../src/commands.js';
import { projectGrant, reportTeamManagerGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

/**
 * Pins the Agent's tool catalogue — names, risk, manifest action, scopes, descriptions and input JSON Schema — and which
 * tools each typical person sees in each scope, so moving tools onto the command registry changes nothing the model or
 * a stored capability snapshot can tell.
 */
let runtime: Runtime;
let backend: BackendAssembly;
const tenantsToClean = new Set<string>();
const previousFeishuAppId = process.env.FEISHU_APP_ID;

const rules: ReportPolicyRules = {
  workdays: [1, 2, 3, 4, 5], skipDates: [], extraDates: [],
  daily: { enabled: false, deadlineTime: '10:00', reminderMinutes: 30 },
  weekly: { enabled: false, deadlineTime: '10:00', reminderMinutes: null, weekday: 5 },
  monthly: { enabled: false, deadlineTime: '10:00', reminderMinutes: null, day: 'last_workday' },
  exemptions: [], notifyOnSubmit: false, managerDigest: false, feishuEnabled: false,
};

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  // Feishu archiving is offered only when the app is configured; fix it so the catalogue does not depend on .env.
  process.env.FEISHU_APP_ID = 'cli_catalog_test';
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  backend = createBackend(runtime);
}, 30_000);

afterEach(async () => {
  for (const tenantId of tenantsToClean) {
    await clearTestModuleState(runtime.db, tenantId);
    await runtime.db.delete(agentPolicies).where(eq(agentPolicies.tenantId, tenantId));
    await runtime.db.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
    await runtime.db.delete(reportTeamPolicies).where(eq(reportTeamPolicies.tenantId, tenantId));
    await runtime.db.delete(memberships).where(eq(memberships.tenantId, tenantId));
    await runtime.db.delete(projects).where(eq(projects.tenantId, tenantId));
    await runtime.db.delete(people).where(eq(people.tenantId, tenantId));
    await runtime.db.delete(teams).where(eq(teams.tenantId, tenantId));
    await runtime.db.delete(tenants).where(eq(tenants.id, tenantId));
  }
  tenantsToClean.clear();
});

afterAll(async () => {
  if (previousFeishuAppId === undefined) delete process.env.FEISHU_APP_ID;
  else process.env.FEISHU_APP_ID = previousFeishuAppId;
  if (runtime) await closeRuntime(runtime);
});

async function fixture() {
  const tenantId = randomUUID();
  const teamId = randomUUID();
  const projectId = randomUUID();
  const manager: Actor = { tenantId, personId: randomUUID() };
  const member: Actor = { tenantId, personId: randomUUID() };
  tenantsToClean.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name: '工具清单租户', feishuTenantKey: `tool_catalog_${tenantId}` });
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '团队' });
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '项目' });
  await runtime.db.insert(people).values([
    { id: manager.personId, tenantId, name: '负责人' },
    { id: member.personId, tenantId, name: '成员' },
  ]);
  await runtime.db.insert(memberships).values([
    { tenantId, projectId, personId: manager.personId },
    { tenantId, projectId, personId: member.personId },
  ]);
  await runtime.db.insert(reportTeamPolicies).values({
    tenantId, teamId, version: 1, effectiveFrom: '2000-01-01', memberIds: [manager.personId, member.personId], rules, createdBy: manager.personId,
  });
  await runtime.db.insert(roleGrants).values([
    projectGrant(tenantId, manager.personId, projectId, 'manager'),
    projectGrant(tenantId, member.personId, projectId, 'member'),
    reportTeamManagerGrant(tenantId, manager.personId, teamId, 1),
  ]);
  return { tenantId, teamId, projectId, manager, member };
}

const personal: AssistantScope = { owner: 'identity', type: 'personal', contractVersion: 1, data: {} };
const project = (projectId: string, managerOnly = false): AssistantScope => ({
  owner: 'work', type: 'project', contractVersion: 1, data: { projectId, issueId: null, managerOnly },
});
const team = (teamId: string): AssistantScope => ({
  owner: 'reports', type: 'team', contractVersion: 1, data: { teamId, reportKind: 'weekly', date: '2026-12-07', personId: null },
});

function catalogue() {
  return backend.agentRegistry.catalog()
    .map(({ owner, definition }) => ({
      name: definition.name,
      owner,
      risk: definition.risk ?? 'read',
      action: definition.action,
      contractVersion: definition.contractVersion,
      scopes: [...definition.scopes],
      description: definition.description,
      inputSchema: z.toJSONSchema(definition.inputSchema),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

/** What the person is offered (policy, module and availability applied) and what each tool's own availability says. */
async function scenario(actor: Actor, scope: AssistantScope) {
  const key = `${scope.owner}.${scope.type}`;
  const resolved = (await backend.agentRegistry.snapshotScope(actor, scope)).scope;
  const exposed = (await backend.agentRegistry.snapshot(actor, scope)).tools.map(tool => tool.name).sort();
  const available: Record<string, boolean> = {};
  for (const { definition } of backend.agentRegistry.catalog().filter(entry => entry.definition.scopes.includes(key))
    .sort((left, right) => left.definition.name.localeCompare(right.definition.name))) {
    available[definition.name] = await definition.available(actor, resolved);
  }
  return { exposed, available };
}

describe('Agent tool catalogue', () => {
  it('keeps every tool name, risk, action, description and input schema', () => {
    expect(catalogue()).toMatchSnapshot();
  });

  it('offers each typical person the same tools in each scope', async () => {
    const f = await fixture();
    expect({
      personalMember: await scenario(f.member, personal),
      personalManager: await scenario(f.manager, personal),
      projectManager: await scenario(f.manager, project(f.projectId)),
      projectManagerOnly: await scenario(f.manager, project(f.projectId, true)),
      projectMember: await scenario(f.member, project(f.projectId)),
      teamReportManager: await scenario(f.manager, team(f.teamId)),
    }).toMatchSnapshot();
  });

  it('reads the teams a person manages from the personal scope only when their policy allows the team scope', async () => {
    const f = await fixture();
    const catalog = backend.get('commandTools');
    const via = { kind: 'agent' as const, run: { id: randomUUID(), token: 'external' } };
    const teamTools = ['reports_get_team_report', 'reports_list_readable_teams', 'reports_query_team_reports'];
    const names = async (actor: Actor) => (await backend.agentRegistry.snapshot(actor, personal)).tools.map(tool => tool.name);

    expect(await names(f.manager)).toEqual(expect.arrayContaining(teamTools));
    expect(await names(f.member)).not.toEqual(expect.arrayContaining([teamTools[0]]));
    await expect(catalog.callTool(f.manager, 'web', personal, 'reports_list_readable_teams', {}, { via }))
      .resolves.toEqual({ teams: [{ id: f.teamId, name: '团队' }] });
    // Two periods in one conversation: the period is tool input here, not fixed by the scope.
    for (const date of ['2026-12-07', '2026-12-14']) {
      await expect(catalog.callTool(f.manager, 'web', personal, 'reports_query_team_reports', { teamId: f.teamId, kind: 'weekly', date }, { via }))
        .resolves.toMatchObject({ teamId: f.teamId, kind: 'weekly', total: 2 });
    }
    await expect(catalog.callTool(f.member, 'web', personal, 'reports_query_team_reports', { teamId: f.teamId, kind: 'weekly', date: '2026-12-07' }, { via }))
      .rejects.toMatchObject({ code: 'ASSISTANT_CAPABILITY_UNAVAILABLE' });

    await runtime.db.insert(agentPolicies).values({
      tenantId: f.tenantId, subjectType: 'person', subjectKey: f.manager.personId, enabled: true,
      scopes: ['personal'], maxRisk: 'confirm', channels: ['web', 'feishu', 'mcp'],
    });
    expect(await names(f.manager)).not.toContain('reports_query_team_reports');
    expect(await names(f.manager)).toContain('reports_list_my_reports');
  });
});

/** Commands that exist only in this test: each declares a tool and nothing else is written for it. */
function probeCommands(touched: string[]): CommandDefinition[] {
  const note = z.object({ text: z.string().min(1).max(40).describe('要记下的话') }).strict();
  const echo: CommandDefinition<z.output<typeof note>, { echoed: string }> = {
    name: 'probe.echo', owner: 'work', risk: 'read', input: note,
    execute: async (_actor, input) => ({ echoed: input.text }),
    tool: { name: 'work_probe_echo', description: '原样读回一句话（测试）', scopes: ['identity.personal'] },
  };
  const touch: CommandDefinition<z.output<typeof note>, { length: number }> = {
    name: 'probe.touch', owner: 'work', risk: 'direct', quiet: true, input: note,
    async execute(actor, input) {
      touched.push(input.text);
      return {
        result: { length: input.text.length }, subject: { owner: 'identity', type: 'person', id: actor.personId, contractVersion: 1 },
        summary: `记下「${input.text}」`, undo: { text: input.text },
      };
    },
    async undo(_actor, data) {
      touched.splice(touched.indexOf(String(data.text)), 1);
    },
    tool: { name: 'work_probe_touch', description: '记下一句话，可撤销（测试）', scopes: ['identity.personal'] },
  };
  const ask: CommandDefinition<z.output<typeof note>, null> = {
    name: 'probe.ask', owner: 'work', risk: 'confirm', input: note,
    preview: async (actor, input) => ({ subject: { owner: 'identity', type: 'person', id: actor.personId, contractVersion: 1 }, summary: `将记下「${input.text}」` }),
    async execute(actor, input) {
      touched.push(input.text);
      return { result: null, subject: { owner: 'identity', type: 'person', id: actor.personId, contractVersion: 1 }, summary: `记下「${input.text}」` };
    },
    tool: { name: 'work_probe_ask', description: '确认后记下一句话（测试）', scopes: ['identity.personal'] },
  };
  return [echo, touch, ask];
}

describe('Command tools', () => {
  it('turns a newly registered command into an Agent tool and an external tool with no further code', async () => {
    const f = await fixture();
    const touched: string[] = [];
    const probed = createBackend(runtime, {
      extendAgent: (contributions, get) => {
        get('commands').register(probeCommands(touched));
        return contributions;
      },
    });
    const tools = new Map(probed.agentRegistry.catalog().map(({ owner, definition }) => [definition.name, { owner, definition }]));
    expect(tools.get('work_probe_echo')).toMatchObject({ owner: 'work', definition: { action: 'probe_echo', description: '原样读回一句话（测试）' } });
    expect(tools.get('work_probe_echo')!.definition.risk ?? 'read').toBe('read');
    expect(tools.get('work_probe_touch')!.definition.risk).toBe('direct');
    expect(tools.get('work_probe_ask')!.definition.risk).toBe('confirm');
    expect(z.toJSONSchema(tools.get('work_probe_touch')!.definition.inputSchema)).toMatchObject({
      type: 'object', properties: { text: { type: 'string', description: '要记下的话' } }, required: ['text'],
    });

    // The manager's personal Agent is offered all three; the member's policy stops at direct.
    expect((await probed.agentRegistry.snapshot(f.manager, personal)).tools.map(tool => tool.name))
      .toEqual(expect.arrayContaining(['work_probe_echo', 'work_probe_touch', 'work_probe_ask']));
    const memberTools = (await probed.agentRegistry.snapshot(f.member, personal)).tools.map(tool => tool.name);
    expect(memberTools).toEqual(expect.arrayContaining(['work_probe_echo', 'work_probe_touch']));
    expect(memberTools).not.toContain('work_probe_ask');

    // Through the Agent: a read answers, a direct command is recorded against the run and undoable, a confirm one waits.
    const run = { id: randomUUID(), token: 'probe' };
    const events: string[] = [];
    const context = {
      actor: f.manager, scope: personal, run, signal: new AbortController().signal,
      checkpoint: async () => {}, emit: async (type: string) => { events.push(type); }, recordSources: async () => {},
      recordArtifact: async () => {}, bindTarget: async () => {}, invoke: async () => null,
    } satisfies AgentToolContext;
    await expect(tools.get('work_probe_echo')!.definition.execute(context, { text: '你好' })).resolves.toEqual({ echoed: '你好' });
    const done = await tools.get('work_probe_touch')!.definition.execute(context, { text: '记一下' }) as { result: unknown; activity: { id: string; undoable: boolean } };
    expect(done).toMatchObject({ result: { length: 3 }, activity: { undoable: true } });
    expect(touched).toEqual(['记一下']);
    const commands = probed.get('commands');
    expect(await commands.listActivities(f.manager, { runId: run.id })).toEqual([
      expect.objectContaining({ id: done.activity.id, command: 'probe.touch', via: 'agent', status: 'executed', undoable: true }),
    ]);
    await commands.undo(f.manager, done.activity.id);
    expect(touched).toEqual([]);
    const pending = await tools.get('work_probe_ask')!.definition.execute(context, { text: '待确认' });
    expect(pending).toMatchObject({ status: 'awaiting_confirmation', summary: '将记下「待确认」' });
    expect(touched).toEqual([]);
    expect(events).toEqual(['command', 'command_pending']);
  });

  it('lists and calls the generated tools for an external channel under the person\'s policy', async () => {
    const f = await fixture();
    const touched: string[] = [];
    const probed = createBackend(runtime, {
      extendAgent: (contributions, get) => {
        get('commands').register(probeCommands(touched));
        return contributions;
      },
    });
    const catalog = probed.get('commandTools');
    const listed = await catalog.listToolsFor(f.manager, 'web', personal);
    expect(listed.find(tool => tool.name === 'work_probe_ask')).toMatchObject({
      risk: 'confirm', description: '确认后记下一句话（测试）', scopes: ['identity.personal'],
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    });
    // Only command tools: the hand-written ones need the built-in Agent's run.
    expect(listed.map(tool => tool.name)).toContain('work_get_personal_summary');
    expect(listed.map(tool => tool.name)).not.toContain('reports_prepare_draft');
    expect((await catalog.listToolsFor(f.member, 'web', personal)).map(tool => tool.name)).not.toContain('work_probe_ask');

    const via = { kind: 'agent' as const, run: { id: randomUUID(), token: 'external' } };
    await expect(catalog.callTool(f.manager, 'web', personal, 'work_probe_echo', { text: '读' }, { via })).resolves.toEqual({ echoed: '读' });
    await expect(catalog.callTool(f.manager, 'web', personal, 'work_probe_touch', { text: '写' }, { via }))
      .resolves.toMatchObject({ result: { length: 1 }, activity: { undoable: true } });
    const pending = await catalog.callTool(f.manager, 'web', personal, 'work_probe_ask', { text: '等' }, { via }) as { activityId: string };
    expect(pending).toMatchObject({ status: 'awaiting_confirmation', summary: '将记下「等」' });
    expect(touched).toEqual(['写']);
    await probed.get('commands').confirm(f.manager, pending.activityId);
    expect(touched).toEqual(['写', '等']);
    await expect(catalog.callTool(f.member, 'web', personal, 'work_probe_ask', { text: '越权' }, { via }))
      .rejects.toMatchObject({ code: 'ASSISTANT_CAPABILITY_UNAVAILABLE' });
    await expect(catalog.callTool(f.manager, 'web', personal, 'work_probe_touch', { text: '' }, { via })).rejects.toThrow();
  });
});
