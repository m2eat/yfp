import { z } from 'zod';
import type { AuthorizationRoleAction } from './authorization.js';

/**
 * Cross-cutting capabilities granted through roles. Business data (projects, tasks, reports) keeps its own
 * resource rules; these only switch on features that span modules.
 */
export const accessCapabilitySchema = z.enum([
  'directory.read_all',
  'agent.usage.read',
  'automation.create',
  'data.export',
  'audit.read',
  'code.repository.connect',
]);
export type AccessCapability = z.infer<typeof accessCapabilitySchema>;

export const accessCapabilityLabels: Record<AccessCapability, { name: string; description: string }> = {
  'directory.read_all': { name: '查看全员组织资料', description: '可查看所有人员的部门、岗位、职级、上级与技能，不含项目或任务内容。' },
  'agent.usage.read': { name: '查看 Agent 用量', description: '可查看所辖人员的 Agent 调用次数与费用。' },
  'automation.create': { name: '创建自动化', description: '可创建定时或事件触发的自动化与 Agent 任务，以本人身份运行。' },
  'data.export': { name: '导出数据', description: '可按自身权限范围导出工作项、周报与工时；外部 Agent（MCP）批量分页读取同样需要此能力。' },
  'audit.read': { name: '查看审计记录', description: '可检索组织内的操作与 Agent 执行记录。' },
  'code.repository.connect': {
    name: '连接组织仓库',
    description: '在自己管理的项目中，可从共享了组织令牌的代码平台实例上直接选择仓库连接，无需组织管理员事先分配；连接时自动记为分配，组织管理员可在「仓库与项目」中查看和收回。',
  },
};

/**
 * - `grant`: held through an explicit grant (organization admin, project roles, report manager);
 * - `derived`: follows organization facts (department leader, team lead);
 * - `baseline`: everyone active;
 * - `custom`: defined by the organization and assigned to people.
 */
export type AccessRoleSource = 'grant' | 'derived' | 'baseline' | 'custom';

export type AccessRoleView = {
  key: string;
  name: string;
  description: string;
  source: AccessRoleSource;
  capabilities: AccessCapability[];
  /** Whether administrators may change the capabilities (organization admin always has all of them). */
  editable: boolean;
  /** For roles held through grants: the resource they are granted on and the actions they allow there. */
  grant: { resourceType: string; actions: AuthorizationRoleAction[] } | null;
  archived: boolean;
  holderCount: number;
  version: number;
};

export type AccessRoleHolderView = { personId: string; name: string; scopes: string[] };

export type EffectiveRoleView = { key: string; name: string; source: AccessRoleSource; scopes: Array<{ type: string; id: string; name: string }> };
export type EffectiveAccessView = { roles: EffectiveRoleView[]; capabilities: AccessCapability[] };

const roleText = (max: number) => z.string().trim().max(max);

export const accessRoleCreateInputSchema = z.object({
  name: roleText(40).min(1),
  description: roleText(300),
  capabilities: z.array(accessCapabilitySchema).max(20),
}).strict();
export const accessRoleUpdateInputSchema = z.object({
  version: z.number().int().nonnegative(),
  /** Only custom roles can be renamed or archived. */
  name: roleText(40).min(1).optional(),
  description: roleText(300).optional(),
  archived: z.boolean().optional(),
  capabilities: z.array(accessCapabilitySchema).max(20),
}).strict();
export const accessRoleMemberInputSchema = z.object({ personId: z.uuid() }).strict();

export type AccessRoleCreateInput = z.input<typeof accessRoleCreateInputSchema>;
export type AccessRoleUpdateInput = z.input<typeof accessRoleUpdateInputSchema>;

export const agentRiskLevelSchema = z.enum(['read', 'direct', 'confirm']);
export const agentScopeKindSchema = z.enum(['personal', 'project', 'team']);
/** `mcp`: external Agents connected through the MCP server with the person's token (F1.5). */
export const agentChannelSchema = z.enum(['web', 'feishu', 'mcp']);
/** Tool areas; a tool's name starts with its area (`work_…`, `reports_…`). */
export const agentToolDomainSchema = z.enum(['identity', 'work', 'reports', 'management', 'feishu', 'agent']);
export type AgentRiskLevel = z.infer<typeof agentRiskLevelSchema>;
export type AgentScopeKind = z.infer<typeof agentScopeKindSchema>;
export type AgentChannel = z.infer<typeof agentChannelSchema>;
export type AgentToolDomain = z.infer<typeof agentToolDomainSchema>;

const quota = (max: number) => z.number().int().min(1).max(max).nullable();
const costQuota = z.number().positive().max(100_000).nullable();

/** What a role or a person may do with the Agent. Empty model and domain lists mean "all". */
export const agentPolicyInputSchema = z.object({
  version: z.number().int().nonnegative(),
  enabled: z.boolean(),
  modelIds: z.array(z.uuid()).max(100),
  dailyRuns: quota(10_000),
  monthlyRuns: quota(100_000),
  dailyCostUsd: costQuota,
  monthlyCostUsd: costQuota,
  scopes: z.array(agentScopeKindSchema).min(1).max(3),
  toolDomains: z.array(agentToolDomainSchema).max(10),
  maxRisk: agentRiskLevelSchema,
  channels: z.array(agentChannelSchema).max(3),
  allowAutomation: z.boolean(),
}).strict();
export type AgentPolicyInput = z.input<typeof agentPolicyInputSchema>;
export type AgentPolicySettings = Omit<z.output<typeof agentPolicyInputSchema>, 'version'>;

/**
 * Presets for what the Agent may do, so a policy is usually one choice plus its scopes and quotas. A preset fixes the
 * switch, operation level, channels, models, tool areas and automation; scopes and the four quotas stay separate.
 */
export const agentPolicyTiers = ['off', 'basic', 'full'] as const;
export type AgentPolicyTier = typeof agentPolicyTiers[number];
export type AgentPolicyTierSettings = Pick<AgentPolicySettings, 'enabled' | 'maxRisk' | 'channels' | 'modelIds' | 'toolDomains' | 'allowAutomation'>;
export const agentPolicyTierLabels: Record<AgentPolicyTier | 'custom', string> = { off: '关闭', basic: '基础', full: '完整', custom: '自定义' };
export const agentPolicyTierSettings: Record<AgentPolicyTier, AgentPolicyTierSettings> = {
  off: { enabled: false, maxRisk: 'read', channels: [...agentChannelSchema.options], modelIds: [], toolDomains: [], allowAutomation: false },
  basic: { enabled: true, maxRisk: 'direct', channels: [...agentChannelSchema.options], modelIds: [], toolDomains: [], allowAutomation: false },
  full: { enabled: true, maxRisk: 'confirm', channels: [...agentChannelSchema.options], modelIds: [], toolDomains: [], allowAutomation: true },
};

/** The preset a policy matches, or `custom`. A switched-off policy is `off` whatever else it says. */
export function agentPolicyTier(policy: AgentPolicyTierSettings): AgentPolicyTier | 'custom' {
  if (!policy.enabled) return 'off';
  const same = (left: readonly string[], right: readonly string[]) => left.length === right.length && left.every(value => right.includes(value));
  for (const tier of ['basic', 'full'] as const) {
    const preset = agentPolicyTierSettings[tier];
    if (policy.maxRisk === preset.maxRisk && policy.allowAutomation === preset.allowAutomation && same(policy.channels, preset.channels)
      && same(policy.modelIds, preset.modelIds) && same(policy.toolDomains, preset.toolDomains)) return tier;
  }
  return 'custom';
}

export type AgentPolicyView = AgentPolicySettings & {
  subjectType: 'role' | 'person';
  subjectKey: string;
  subjectName: string;
  /** False while the role still uses its built-in default. */
  configured: boolean;
  version: number;
};

/** The organization-wide Agent switch; off overrides every role and personal policy. */
export const agentOrganizationSettingsInputSchema = z.object({ enabled: z.boolean() }).strict();
export type AgentOrganizationSettings = z.infer<typeof agentOrganizationSettingsInputSchema>;

export type AgentUsageView = { todayRuns: number; monthRuns: number; todayCostUsd: number; monthCostUsd: number };

export type EffectiveAgentPolicyView = AgentPolicySettings & {
  /** Where the policy comes from: a personal override, or the roles that were merged. */
  source: { kind: 'person' } | { kind: 'roles'; roles: Array<{ key: string; name: string }> };
  usage: AgentUsageView;
  /** Why the Agent cannot start a run right now, if it cannot. */
  blockedReason: string | null;
};

export type AgentUsageRowView = { personId: string; name: string; runs: number; costUsd: number; lastRunAt: string | null };
