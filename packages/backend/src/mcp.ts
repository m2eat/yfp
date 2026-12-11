import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import type { AssistantScope, ProjectView } from '@yfp/contracts';
import { mcpToolCalls, type Runtime } from '@yfp/database';
import type { AccessTokenPrincipal } from './access-tokens.js';
import type { AgentPolicyService } from './agent-policy.js';
import type { CatalogTool, CommandToolCatalog } from './command-tool-catalog.js';
import { DomainError } from './errors.js';
import type { WorkService } from './work.js';

/**
 * The MCP server's tools (F1.5): the command-generated tools an external Agent may call with one of the person's
 * access tokens, under the person's current qualifications and Agent policy (channel `mcp`).
 *
 * Scope: a connection works in the person's own scope by default. Tools that work inside a project take an extra
 * `projectId` argument, mapped by the server onto that project's scope (and checked there); `yfp_list_projects` lists
 * the projects to choose from. One connection can therefore reach every project the person belongs to, and a call can
 * never widen what the person may do there.
 */

const PERSONAL_SCOPE: AssistantScope = { owner: 'identity', type: 'personal', contractVersion: 1, data: {} };
const PERSONAL_KEY = 'identity.personal';
const PROJECT_KEY = 'work.project';
/** Projects whose tools are offered at once; a person in more sees the tools of the first ones (by name). */
const MAX_PROJECTS = 50;
const LIST_PROJECTS = 'yfp_list_projects';

const projectScope = (projectId: string): AssistantScope => ({
  owner: 'work', type: 'project', contractVersion: 1, data: { projectId, issueId: null, managerOnly: false },
});

export const MCP_INSTRUCTIONS = [
  'YFP 研发协作的工具。以令牌所属用户的身份和当前权限执行。',
  '在项目内操作的工具需要 projectId，先用 yfp_list_projects 查询；个人范围的工具不需要。',
  '改动前先查规则：用 work_get_workflow、work_get_transitions、work_check_transition 了解流程与阻塞原因。',
  '返回 status 为 awaiting_confirmation 的操作尚未执行：把 confirmUrl 给用户，请其在网页上确认后才会生效，不要声称已经完成。',
  '返回 status 为 blocked 时工作项保持原状，按 blockers 逐条说明。',
].join('\n');

export type McpToolDescriptor = {
  name: string;
  description: string;
  inputSchema: { type: 'object'; [key: string]: unknown };
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
};

export type McpToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

export class McpService {
  constructor(
    private readonly runtime: Runtime,
    private readonly catalog: CommandToolCatalog,
    private readonly policy: AgentPolicyService,
    private readonly work: WorkService,
    private readonly origin: () => string | null,
  ) {}

  /** Refuses the whole connection when the person's Agent is off or their policy does not include the MCP channel. */
  async assertAllowed(principal: AccessTokenPrincipal): Promise<void> {
    const policy = await this.policy.effective(principal.actor);
    if (!policy.enabled) throw new DomainError(403, 'AGENT_DISABLED', policy.blockedReason ?? '你的账号未开通 Agent，请联系管理员。');
    if (!policy.channels.includes('mcp')) throw new DomainError(403, 'AGENT_CHANNEL_NOT_ALLOWED', '你的 Agent 策略未开通外部 Agent（MCP）渠道，请联系管理员。');
  }

  /** The tools this token may call: personal ones, project ones (with `projectId`), reads only for a read token. */
  async listTools(principal: AccessTokenPrincipal): Promise<McpToolDescriptor[]> {
    const offered = new Map<string, { tool: CatalogTool; personal: boolean; project: boolean }>();
    const add = (tools: CatalogTool[], kind: 'personal' | 'project') => {
      for (const tool of tools) {
        const current = offered.get(tool.name) ?? { tool, personal: false, project: false };
        current[kind] = true;
        offered.set(tool.name, current);
      }
    };
    add(await this.toolsIn(principal, PERSONAL_SCOPE), 'personal');
    for (const project of (await this.projects(principal)).slice(0, MAX_PROJECTS)) add(await this.toolsIn(principal, projectScope(project.id)), 'project');
    const tools = [...offered.values()]
      .filter(({ tool }) => principal.access === 'write' || tool.risk === 'read')
      .sort((left, right) => left.tool.name.localeCompare(right.tool.name))
      .map(({ tool, personal, project }) => describe(tool, personal, project));
    return [listProjectsTool(), ...tools];
  }

  /**
   * Calls one tool. A read answers; a direct command runs, is recorded "经由 MCP · <client>" and may be undone on the
   * Web; a confirm command is only prepared and answers with its preview, expiry and the link to confirm it.
   */
  async callTool(principal: AccessTokenPrincipal, name: string, rawArgs: unknown): Promise<McpToolResult> {
    try {
      return text(await this.call(principal, name, rawArgs));
    } catch (error) {
      if (error instanceof DomainError) return failure(error.message, error.code, error.details);
      if (error instanceof ZodError) return failure(`参数无效：${error.issues.map(issue => `${issue.path.join('.') || '(根)'} ${issue.message}`).join('；')}`, 'INVALID_INPUT');
      throw error;
    }
  }

  private async call(principal: AccessTokenPrincipal, name: string, rawArgs: unknown): Promise<unknown> {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? { ...rawArgs as Record<string, unknown> } : {};
    if (name === LIST_PROJECTS) {
      const projects = await this.projects(principal);
      await this.record(principal, name, 'read');
      return { projects: projects.map(project => ({ projectId: project.id, name: project.name, role: project.role })) };
    }
    const tool = this.catalog.describe(name);
    if (!tool) throw new DomainError(404, 'ASSISTANT_CAPABILITY_UNAVAILABLE', `工具 "${name}" 不存在`);
    if (principal.access === 'read' && tool.risk !== 'read') {
      throw new DomainError(403, 'ACCESS_TOKEN_READ_ONLY', '该令牌只有读取权限，不能执行会修改数据的工具。');
    }
    const ownProjectId = hasProperty(tool.inputSchema, 'projectId');
    const projectId = typeof args.projectId === 'string' && args.projectId.trim() ? args.projectId.trim() : null;
    if (!ownProjectId) delete args.projectId;
    let scope: AssistantScope;
    if (projectId && tool.scopes.includes(PROJECT_KEY)) scope = projectScope(projectId);
    else if (tool.scopes.includes(PERSONAL_KEY)) scope = PERSONAL_SCOPE;
    else if (tool.scopes.includes(PROJECT_KEY)) throw new DomainError(400, 'MCP_PROJECT_REQUIRED', `工具 "${name}" 需要 projectId，请先用 ${LIST_PROJECTS} 查询。`);
    else throw new DomainError(403, 'ASSISTANT_CAPABILITY_UNAVAILABLE', `工具 "${name}" 不能通过 MCP 使用`);
    const counted = tool.risk !== 'read';
    if (counted) {
      const policy = await this.policy.effective(principal.actor);
      if (policy.blockedReason) throw new DomainError(429, 'AGENT_QUOTA_EXHAUSTED', policy.blockedReason);
    }
    // MCP has no turns, so each call is a change set of its own (F2.1).
    const result = await this.catalog.callTool(principal.actor, 'mcp', scope, name, args, {
      via: { kind: 'mcp', client: { tokenId: principal.tokenId, name: principal.clientName }, changeSetId: randomUUID() },
    });
    await this.record(principal, name, tool.risk);
    return this.withConfirmLink(result);
  }

  private async toolsIn(principal: AccessTokenPrincipal, scope: AssistantScope): Promise<CatalogTool[]> {
    try {
      return await this.catalog.listToolsFor(principal.actor, 'mcp', scope);
    } catch (error) {
      // A scope the person's policy or membership does not allow simply offers nothing.
      if (error instanceof DomainError) return [];
      throw error;
    }
  }

  private async projects(principal: AccessTokenPrincipal): Promise<ProjectView[]> {
    return (await this.work.listProjects(principal.actor)).filter(project => !project.archived);
  }

  private async record(principal: AccessTokenPrincipal, tool: string, risk: CatalogTool['risk']): Promise<void> {
    await this.runtime.db.insert(mcpToolCalls).values({
      tenantId: principal.actor.tenantId, personId: principal.actor.personId, tokenId: principal.tokenId, tool, risk, counted: risk !== 'read',
    });
  }

  /** A prepared confirmation links to the Web page where the person confirms or rejects it. */
  private withConfirmLink(result: unknown): unknown {
    if (!result || typeof result !== 'object' || (result as { status?: unknown }).status !== 'awaiting_confirmation') return result;
    const activityId = (result as { activityId?: unknown }).activityId;
    const origin = this.origin();
    if (typeof activityId !== 'string' || !origin) return result;
    return {
      ...result,
      confirmUrl: `${origin}/confirm/${activityId}`,
      note: '尚未执行：需要用户打开 confirmUrl 在网页上确认后才会生效（过期时间见 expiresAt）。请把链接交给用户，不要声称已经完成。',
    };
  }
}

function describe(tool: CatalogTool, personal: boolean, project: boolean): McpToolDescriptor {
  const schema = { ...tool.inputSchema } as Record<string, unknown>;
  delete schema.$schema;
  const notes: string[] = [];
  if (project && !hasProperty(tool.inputSchema, 'projectId')) {
    const properties = { ...(schema.properties as Record<string, unknown> | undefined ?? {}) };
    properties.projectId = {
      type: 'string', format: 'uuid',
      description: personal ? '在哪个项目内执行（可选；不填则在个人范围执行）。用 yfp_list_projects 查询。' : '在哪个项目内执行。用 yfp_list_projects 查询。',
    };
    schema.properties = properties;
    if (!personal) schema.required = [...new Set([...(Array.isArray(schema.required) ? schema.required as string[] : []), 'projectId'])];
  }
  if (tool.risk === 'confirm') notes.push('调用只生成待确认操作，返回确认链接，用户在网页确认后才生效。');
  return {
    name: tool.name,
    description: notes.length > 0 ? `${tool.description}\n${notes.join('\n')}` : tool.description,
    inputSchema: { ...schema, type: 'object' },
    annotations: { readOnlyHint: tool.risk === 'read', destructiveHint: false, openWorldHint: false },
  };
}

function listProjectsTool(): McpToolDescriptor {
  return {
    name: LIST_PROJECTS,
    description: '列出当前用户可访问且未归档的项目（projectId、名称、角色）。项目内的工具需要用这里的 projectId。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  };
}

function hasProperty(schema: Record<string, unknown>, name: string): boolean {
  const properties = schema.properties;
  return Boolean(properties && typeof properties === 'object' && name in properties);
}

function text(value: unknown): McpToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value ?? null) }] };
}

function failure(message: string, code: string, details?: Record<string, unknown>): McpToolResult {
  return { content: [{ type: 'text', text: JSON.stringify({ error: { code, message, ...(details ? { details } : {}) } }) }], isError: true };
}
