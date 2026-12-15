import { z } from 'zod';

/** Fixed duties a project member may hold; each appointed issue role needs the duty of the same name. */
export const duties = ['executor', 'reviewer', 'tester', 'acceptor', 'releaser'] as const;
export const dutySchema = z.enum(duties);
export type Duty = z.infer<typeof dutySchema>;
export const dutyLabels: Record<Duty, string> = { executor: '执行', reviewer: '评审', tester: '测试', acceptor: '验收', releaser: '发布' };

/** The fixed people of a work item; projects may rename the roles but never add or remove them. */
export const issueRoles = ['creator', 'assignee', 'reviewer', 'tester', 'acceptor', 'releaser'] as const;
export const issueRoleSchema = z.enum(issueRoles);
export type IssueRole = z.infer<typeof issueRoleSchema>;
export const issueRoleLabels: Record<IssueRole, string> = {
  creator: '创建人', assignee: '负责人', reviewer: '评审人', tester: '测试人', acceptor: '验收人', releaser: '发布人',
};
/** Roles filled by naming a project member with the matching duty; the assignee comes from assignment, the creator from creation. */
export const appointedIssueRoles = ['reviewer', 'tester', 'acceptor', 'releaser'] as const satisfies readonly IssueRole[];
export type AppointedIssueRole = typeof appointedIssueRoles[number];

export type ProjectRoleView = { role: IssueRole; label: string; defaultLabel: string };
/** An empty or null label restores the default name. */
export const projectRoleUpdateInputSchema = z.object({
  label: z.string().trim().max(10).nullable().transform(value => value ? value : null),
}).strict();
export type ProjectRoleUpdateInput = z.input<typeof projectRoleUpdateInputSchema>;

/**
 * Who may hold a project's work-item roles. `open`: any current member of the project; duties only rank candidates and
 * pick whom a waiting claim is announced to. `duty`: holding a role needs the duty of the same name.
 */
export const handlerScopes = ['open', 'duty'] as const;
export const handlerScopeSchema = z.enum(handlerScopes);
export type HandlerScope = z.infer<typeof handlerScopeSchema>;
export const handlerScopeLabels: Record<HandlerScope, string> = { open: '不限', duty: '按可担任角色限定' };
export const projectHandlerScopeInputSchema = z.object({
  handlerScope: handlerScopeSchema,
  /** When switching to `duty`: also give the current role holders the duties they lack. */
  grantMissingDuties: z.boolean().default(false),
}).strict();
export type ProjectHandlerScopeInput = z.input<typeof projectHandlerScopeInputSchema>;
/** People holding a role on open work in the project without the matching duty. */
export type HandlerScopeGapView = { personId: string; name: string; duties: Duty[] };
export type ProjectHandlerScopeView = { handlerScope: HandlerScope; gaps: HandlerScopeGapView[] };
/** Adds duties to a member's project membership; duties already held stay. */
export const memberDutiesAddInputSchema = z.object({
  personId: z.uuid(),
  duties: z.array(dutySchema).min(1).max(duties.length),
}).strict();
export type MemberDutiesAddInput = z.input<typeof memberDutiesAddInputSchema>;
