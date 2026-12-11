import { issues, memberships, people, projectModules, projects, roleGrants, type Runtime } from '@yfp/database';
import { and, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import type { ModuleTransaction } from './tenant-transaction.js';

type Executor = Runtime['db'] | ModuleTransaction;

/** Who to tell, by role rather than by name; automations and notifications name roles. */
export type RecipientRole =
  | 'handler' | 'assignee' | 'reviewer' | 'tester' | 'acceptor' | 'releaser' | 'creator'
  | 'project_lead' | 'project_managers' | 'module_owner'
  | 'assignee_manager' | 'actor_manager';

export const recipientRoleLabels: Record<RecipientRole, string> = {
  handler: '当前处理人',
  assignee: '执行人',
  reviewer: '评审人',
  tester: '测试人',
  acceptor: '验收人',
  releaser: '发布人',
  creator: '创建人',
  project_lead: '项目负责人',
  project_managers: '项目管理员',
  module_owner: '模块负责人',
  assignee_manager: '执行人的直属上级',
  actor_manager: '操作人的直属上级',
};

export type RecipientContext = { tenantId: string; issueId?: string | null; projectId?: string | null; actorId?: string | null };

/** Active people holding the given roles for the work item or project; unknown or empty roles resolve to nobody. */
export async function resolveRecipients(db: Executor, context: RecipientContext, roles: readonly RecipientRole[]): Promise<string[]> {
  const { tenantId } = context;
  const [issue] = context.issueId
    ? await db.select().from(issues).where(and(eq(issues.tenantId, tenantId), eq(issues.id, context.issueId)))
    : [];
  const projectId = issue?.projectId ?? context.projectId ?? null;
  const ids = new Set<string>();
  const add = (id: string | null | undefined) => { if (id) ids.add(id); };
  const managerOf = async (personId: string | null | undefined) => {
    if (!personId) return;
    const [row] = await db.select({ managerId: people.managerId }).from(people).where(and(eq(people.tenantId, tenantId), eq(people.id, personId)));
    add(row?.managerId);
  };

  for (const role of new Set(roles)) {
    switch (role) {
      case 'handler': add(issue?.handlerId); break;
      case 'assignee': add(issue?.assigneeId); break;
      case 'reviewer': add(issue?.reviewerId); break;
      case 'tester': add(issue?.testerId); break;
      case 'acceptor': add(issue?.acceptorId); break;
      case 'releaser': add(issue?.releaserId); break;
      case 'creator': add(issue?.ownerId); break;
      case 'assignee_manager': await managerOf(issue?.assigneeId); break;
      case 'actor_manager': await managerOf(context.actorId); break;
      case 'module_owner': {
        if (!issue?.moduleId) break;
        const [module] = await db.select({ ownerId: projectModules.ownerId }).from(projectModules)
          .where(and(eq(projectModules.tenantId, tenantId), eq(projectModules.id, issue.moduleId)));
        add(module?.ownerId);
        break;
      }
      case 'project_lead': {
        if (!projectId) break;
        const [project] = await db.select({ leadId: projects.leadId }).from(projects).where(and(eq(projects.tenantId, tenantId), eq(projects.id, projectId)));
        add(project?.leadId);
        break;
      }
      case 'project_managers': {
        if (!projectId) break;
        const now = new Date().toISOString();
        const rows = await db.select({ personId: roleGrants.personId }).from(roleGrants)
          .innerJoin(memberships, and(eq(memberships.tenantId, roleGrants.tenantId), eq(memberships.personId, roleGrants.personId), eq(memberships.projectId, projectId)))
          .where(and(
            eq(roleGrants.tenantId, tenantId), eq(roleGrants.roleKey, 'work.project-manager'), eq(roleGrants.resourceId, projectId),
            or(isNull(roleGrants.validUntil), gt(roleGrants.validUntil, now)),
          ));
        for (const row of rows) add(row.personId);
        break;
      }
    }
  }
  if (ids.size === 0) return [];
  const active = await db.select({ id: people.id }).from(people)
    .where(and(eq(people.tenantId, tenantId), inArray(people.id, [...ids]), eq(people.active, true)));
  return active.map(row => row.id).sort();
}
