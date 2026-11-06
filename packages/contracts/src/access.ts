import { z } from 'zod';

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
]);
export type AccessCapability = z.infer<typeof accessCapabilitySchema>;

export const accessCapabilityLabels: Record<AccessCapability, { name: string; description: string }> = {
  'directory.read_all': { name: '查看全员组织资料', description: '可查看所有人员的部门、岗位、职级、上级与技能，不含项目或任务内容。' },
  'agent.usage.read': { name: '查看 Agent 用量', description: '可查看所辖人员的 Agent 调用次数与费用。' },
  'automation.create': { name: '创建自动化', description: '可创建定时或事件触发的自动化与 Agent 任务，以本人身份运行。' },
  'data.export': { name: '导出数据', description: '可按自身权限范围导出工作项、周报与工时。' },
  'audit.read': { name: '查看审计记录', description: '可检索组织内的操作与 Agent 执行记录。' },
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
