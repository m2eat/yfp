import {
  accessCapabilitySchema,
  agentChannelSchema,
  agentScopeKindSchema,
  type AccessCapability,
  type AccessRoleSource,
  type AgentPolicySettings,
  type AuthorizationRoleAction,
} from '@yfp/contracts';

/**
 * The built-in roles, declared once. The authorization registry takes the grant-held roles' resource and actions, the
 * access catalog their names, sources and default capabilities, and Agent policy their default policies — so a role
 * cannot read one way on the authorization page and another on the roles page.
 */
export type BuiltinRole = {
  key: string;
  name: string;
  description: string;
  /** `grant`: held through an explicit grant; `derived`: follows organization facts; `baseline`: every active person. */
  source: Exclude<AccessRoleSource, 'custom'>;
  /** For roles held through grants: the module that owns them, the resource they are granted on and what they allow. */
  grant?: { owner: string; resourceType: string; actions: readonly AuthorizationRoleAction[] };
  /** Cross-cutting capabilities the role switches on until the organization changes them. */
  capabilities: readonly AccessCapability[];
  /** Whether administrators may change the capabilities. */
  editable: boolean;
  /** The Agent policy the role contributes until the organization sets one. */
  agentPolicy: AgentPolicySettings;
};

export const ORGANIZATION_ADMIN_ROLE = 'identity.organization-admin';
export const EVERYONE_ROLE = 'identity.everyone';

const BUSINESS_ACTIONS = ['query', 'single', 'write', 'reference', 'history'] as const;

/** People who manage get the full Agent. */
const managing: AgentPolicySettings = {
  enabled: true, modelIds: [], dailyRuns: null, monthlyRuns: null, dailyCostUsd: null, monthlyCostUsd: null,
  scopes: [...agentScopeKindSchema.options], toolDomains: [], maxRisk: 'confirm', channels: [...agentChannelSchema.options], allowAutomation: true,
};

/** Everyone else gets the self-service Agent with run and cost quotas, so a new organization's spend has a ceiling. */
const selfService: AgentPolicySettings = {
  ...managing, maxRisk: 'direct', allowAutomation: false, dailyRuns: 50, dailyCostUsd: 2, monthlyCostUsd: 20, scopes: ['personal'],
};

/** In display order. */
export const builtinRoles: readonly BuiltinRole[] = [
  {
    key: ORGANIZATION_ADMIN_ROLE, name: '组织管理员', source: 'grant',
    description: '管理组织人员、角色和设置；不自动获得项目、工作项或报告正文，也不能给自己授予项目权限。',
    grant: { owner: 'identity', resourceType: 'identity.organization', actions: ['manage'] },
    capabilities: accessCapabilitySchema.options, editable: false, agentPolicy: managing,
  },
  {
    key: 'identity.department-head', name: '部门负责人', source: 'derived',
    description: '飞书部门负责人自动获得；可查看本部门（含子部门）人员的组织资料。',
    capabilities: ['agent.usage.read', 'data.export'], editable: true, agentPolicy: managing,
  },
  {
    key: 'identity.team-lead', name: '团队负责人', source: 'derived',
    description: '团队设置的负责人自动获得。',
    capabilities: ['automation.create'], editable: true, agentPolicy: managing,
  },
  {
    key: 'work.project-manager', name: '项目负责人', source: 'grant',
    description: '在明确获授的项目范围内管理成员和项目工作；获授子项目范围时同样管理子项目。',
    grant: { owner: 'work', resourceType: 'work.project', actions: BUSINESS_ACTIONS },
    capabilities: ['automation.create', 'data.export', 'code.repository.connect'], editable: true, agentPolicy: managing,
  },
  {
    key: 'work.project-member', name: '项目成员', source: 'grant',
    description: '在明确获授的项目范围内参与工作，可读取项目全部工作项；不获得项目管理范围。',
    grant: { owner: 'work', resourceType: 'work.project', actions: ['single', 'reference', 'history'] },
    // Members may ask about their own tasks in the project; manager-only tools stay unavailable to them.
    capabilities: [], editable: true, agentPolicy: { ...selfService, scopes: ['personal', 'project'] },
  },
  {
    key: 'reports.team-manager', name: '报告管理员', source: 'grant',
    description: '按当前生效的报告策略读取指定团队报告；不自动获得其他业务正文。',
    grant: { owner: 'reports', resourceType: 'reports.team-policy', actions: ['query', 'single', 'reference', 'history'] },
    capabilities: [], editable: true, agentPolicy: { ...managing, scopes: ['personal', 'team'] },
  },
  {
    key: EVERYONE_ROLE, name: '全员', source: 'baseline',
    description: '所有在职人员共有的基础角色。',
    capabilities: [], editable: true, agentPolicy: selfService,
  },
];

export const builtinRoleByKey: ReadonlyMap<string, BuiltinRole> = new Map(builtinRoles.map(role => [role.key, role]));
