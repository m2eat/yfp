import { randomUUID } from 'node:crypto';
import {
  adminPersonCreateInputSchema,
  adminPersonUpdateInputSchema,
  gradeInputSchema,
  gradeUpdateInputSchema,
  membershipInputSchema,
  positionInputSchema,
  positionUpdateInputSchema,
  profileUpdateInputSchema,
  projectCreateInputSchema,
  projectUpdateInputSchema,
  teamInputSchema,
  teamUpdateInputSchema,
  workCalendarInputSchema,
  siteSettingsInputSchema,
  siteView,
  type Actor,
  type AdminPersonCreateInput,
  type AdminPersonUpdateInput,
  type AdminPersonView,
  type DepartmentView,
  type CodeAccountInput,
  type CodeAccountView,
  type DirectoryPage,
  type DirectoryPeopleQuery,
  type PersonProfileView,
  type ReportingChainView,
  type WorkCalendarInput,
  type WorkCalendarView,
  type SiteSettingsInput,
  type SiteView,
  type GradeInput,
  type GradeUpdateInput,
  type GradeView,
  type PositionInput,
  type PositionUpdateInput,
  type PositionView,
  type MembershipInput,
  type PersonView,
  type ProfileSettingsView,
  type ProfileUpdateInput,
  type ProjectCreateInput,
  type ProjectMemberView,
  type ProjectRecordView,
  type ProjectTreeNode,
  type ProjectUpdateInput,
  type TeamInput,
  type TeamUpdateInput,
  type TeamView,
  automationInputSchema,
  projectPresetAutomations,
} from '@yfp/contracts';
import {
  automations,
  auditEvents,
  baselineItems,
  departments,
  grades,
  projectKeyAliases,
  planBaselines,
  positions,
  externalIdentities,
  issues,
  memberships,
  people,
  projects,
  projectStageSettings,
  proposals,
  roleGrants,
  runs,
  sessions,
  teams,
  tenants,
  type Runtime,
} from '@yfp/database';
import { and, asc, desc, eq, ilike, inArray, not, or, sql } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { captureModuleInvocationSource, moduleReadDatabase, tenantTransaction } from './tenant-transaction.js';
import {
  activeOrganizationAdminCount,
  advanceAuthorizationVersion,
  hasOrganizationAdmin,
  organizationAdminPredicate,
  setOrganizationAdminGrant,
} from './grants.js';
import {
  type EffectiveProjectMembership,
  isCurrentWorkGrant,
  toEffectiveProjectMembership,
  workProjectGrantPredicate,
  workProjectManagerRoleKey,
  workProjectMemberRoleKey,
  workProjectResourceType,
  workProjectScopeVersion,
  workRoleKey,
} from './work-memberships.js';
import { projectProfile, withProjectLeadNames, WorkService } from './work.js';
import { directoryManager } from './directory.js';
import { CodeAccountStore, normalizeSkillLevels } from './people-profile.js';
import { OrganizationDirectoryService } from './org-directory.js';
import { recordPlanChange } from './plan-baseline.js';

type Transaction = Parameters<Parameters<Runtime['db']['transaction']>[0]>[0];
type Executor = Runtime['db'] | Transaction;
type ProjectRecord = typeof projects.$inferSelect;
type PersonRecord = typeof people.$inferSelect;

const toPersonView = (person: PersonRecord): PersonView => ({
  id: person.id,
  name: person.name,
  jobTitle: person.jobTitle,
  skills: person.skills,
  skillLevels: person.skillLevels,
  responsibilities: person.responsibilities,
  active: person.active,
});

const toProjectRecordView = (
  project: ProjectRecord,
  membership: EffectiveProjectMembership | null,
): ProjectRecordView => ({
  id: project.id,
  teamId: project.teamId,
  parentId: project.parentId,
  name: project.name,
  description: project.description,
  archived: project.archived,
  rowVersion: project.rowVersion,
  role: membership?.role ?? null,
  membershipVersion: membership?.rowVersion ?? null,
  includeDescendants: membership?.includeDescendants ?? null,
  scenario: project.scenario,
  ...projectProfile(project),
});

const toTeamView = (team: typeof teams.$inferSelect, names: Pick<ReportingNames, 'people' | 'departments'>): TeamView => ({
  id: team.id,
  name: team.name,
  rowVersion: team.rowVersion,
  leaderId: team.leaderId,
  leaderName: team.leaderId ? names.people.get(team.leaderId) ?? null : null,
  departmentId: team.departmentId,
  departmentName: team.departmentId ? names.departments.get(team.departmentId) ?? null : null,
});

const toMemberView = (
  person: PersonRecord,
  membership: typeof memberships.$inferSelect,
  grant: typeof roleGrants.$inferSelect,
): ProjectMemberView => {
  const effective = toEffectiveProjectMembership(grant, membership);
  if (!effective) throw new Error('Invalid Work project grant');
  return {
    ...toPersonView(person),
    role: effective.role,
    membershipVersion: membership.rowVersion,
    includeDescendants: effective.includeDescendants,
    duties: membership.duties,
    responsibleModules: membership.responsibleModules,
    acceptingWork: membership.acceptingWork,
    validUntil: effective.validUntil,
  };
};

type ReportingNames = {
  departments: Map<string, string>;
  people: Map<string, string>;
  positions: Map<string, string>;
  grades: Map<string, string>;
};

const toAdminPersonView = (
  person: PersonRecord,
  isAdmin: boolean,
  openId: string | null,
  outstandingIssueCount: number,
  names: ReportingNames,
): AdminPersonView => ({
  ...toPersonView(person),
  isAdmin,
  rowVersion: person.rowVersion,
  openId,
  outstandingIssueCount,
  departmentId: person.departmentId,
  departmentName: person.departmentId ? names.departments.get(person.departmentId) ?? null : null,
  positionId: person.positionId,
  positionName: person.positionId ? names.positions.get(person.positionId) ?? null : null,
  gradeId: person.gradeId,
  gradeName: person.gradeId ? names.grades.get(person.gradeId) ?? null : null,
  managerId: person.managerId,
  managerName: person.managerId ? names.people.get(person.managerId) ?? null : null,
  managerSource: person.managerSource,
  weeklyHours: person.weeklyHours,
});

const toPositionView = (row: typeof positions.$inferSelect, memberCount: number): PositionView => ({
  id: row.id, name: row.name, description: row.description, defaultDuties: row.defaultDuties, skills: row.skills,
  sortOrder: row.sortOrder, archived: row.archived, rowVersion: row.rowVersion, memberCount,
});

const toGradeView = (row: typeof grades.$inferSelect, memberCount: number): GradeView => ({
  id: row.id, name: row.name, rank: row.rank, description: row.description, archived: row.archived, rowVersion: row.rowVersion, memberCount,
});

/** How far a reporting chain is followed before it is treated as a cycle. */
const MAX_REPORTING_DEPTH = 64;


export class AdministrationService {
  private readonly codeAccounts: CodeAccountStore;
  private readonly directory: OrganizationDirectoryService;

  constructor(
    private readonly runtime: Runtime,
    private readonly work: WorkService,
    directory?: OrganizationDirectoryService,
  ) {
    this.codeAccounts = new CodeAccountStore(runtime);
    this.directory = directory ?? new OrganizationDirectoryService(runtime, work);
  }

  /** Organization profiles of the colleagues the person may see. */
  directoryPeople(actor: Actor, query: DirectoryPeopleQuery): Promise<PersonProfileView[]> {
    return this.directory.listPeople(actor, query);
  }

  reportingChain(actor: Actor, personId: string): Promise<ReportingChainView> {
    return this.directory.reportingChain(actor, personId);
  }

  async listProjects(actor: Actor): Promise<ProjectRecordView[]> {
    await this.activePerson(actor, moduleReadDatabase(this.runtime));
    if (await hasOrganizationAdmin(moduleReadDatabase(this.runtime), actor)) {
      const [projectRows, membershipRows, grantRows] = await Promise.all([
        moduleReadDatabase(this.runtime).select().from(projects).where(eq(projects.tenantId, actor.tenantId))
          .orderBy(asc(projects.name), asc(projects.id)),
        moduleReadDatabase(this.runtime).select().from(memberships).where(and(
          eq(memberships.tenantId, actor.tenantId),
          eq(memberships.personId, actor.personId),
        )),
        moduleReadDatabase(this.runtime).select().from(roleGrants).where(and(
          eq(roleGrants.tenantId, actor.tenantId),
          eq(roleGrants.personId, actor.personId),
          eq(roleGrants.resourceType, workProjectResourceType),
          eq(roleGrants.scopeVersion, workProjectScopeVersion),
          inArray(roleGrants.roleKey, [workProjectManagerRoleKey, workProjectMemberRoleKey]),
        )),
      ]);
      const membershipsByProject = new Map(membershipRows.map(membership => [membership.projectId, membership]));
      const grantsByProject = new Map(grantRows.map(grant => [grant.resourceId, grant]));
      return withProjectLeadNames(moduleReadDatabase(this.runtime), actor.tenantId, projectRows.map(project => toProjectRecordView(
        project,
        grantsByProject.has(project.id)
          ? toEffectiveProjectMembership(grantsByProject.get(project.id)!, membershipsByProject.get(project.id) ?? null)
          : null,
      )));
    }
    const [visible, ancestors] = await Promise.all([
      this.work.listProjects(actor),
      this.work.listProjectAncestors(actor),
    ]);
    const ancestorIds = ancestors.map(ancestor => ancestor.id);
    const ancestorRows = ancestorIds.length === 0
      ? []
      : await moduleReadDatabase(this.runtime).select().from(projects).where(and(
        eq(projects.tenantId, actor.tenantId),
        inArray(projects.id, ancestorIds),
      ));
    const ancestorsById = new Map(ancestorRows.map(project => [project.id, project]));
    const visibleViews = visible.map(project => ({
      id: project.id,
      teamId: project.teamId,
      parentId: project.parentId,
      name: project.name,
      description: project.description,
      archived: project.archived,
      rowVersion: project.rowVersion,
      scenario: project.scenario,
      key: project.key, status: project.status, leadId: project.leadId, leadName: project.leadName,
      startDate: project.startDate, endDate: project.endDate, goal: project.goal, handlerScope: project.handlerScope,
      role: project.role,
      membershipVersion: project.membershipVersion,
      includeDescendants: project.includeDescendants,
    }));
    const ancestorViews = ancestors.flatMap(ancestor => {
      const project = ancestorsById.get(ancestor.id);
      return project ? [toProjectRecordView(project, null)] : [];
    });
    return (await withProjectLeadNames(moduleReadDatabase(this.runtime), actor.tenantId, [...visibleViews, ...ancestorViews])).sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  }

  /** A prefix is free unless another project uses it now or used it before. */
  private async assertProjectKeyFree(tx: Transaction, tenantId: string, key: string, projectId: string | null): Promise<void> {
    const [current] = await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.tenantId, tenantId), eq(projects.key, key)));
    const [alias] = await tx.select({ projectId: projectKeyAliases.projectId }).from(projectKeyAliases)
      .where(and(eq(projectKeyAliases.tenantId, tenantId), eq(projectKeyAliases.key, key)));
    if ((current && current.id !== projectId) || (alias && alias.projectId !== projectId)) {
      throw new DomainError(409, 'PROJECT_KEY_TAKEN', `编号前缀 ${key} 已被其他项目使用`);
    }
  }

  /** Who owns a new project's preset rules: its lead when they can reach the project now, otherwise its creator. */
  private async presetAutomationOwner(tx: Transaction, actor: Actor, projectId: string, leadId: string | null): Promise<string> {
    if (!leadId || leadId === actor.personId) return actor.personId;
    try {
      await this.work.requireProject({ tenantId: actor.tenantId, personId: leadId }, projectId, false, tx);
      return leadId;
    } catch (error) {
      if (error instanceof DomainError && error.status < 500) return actor.personId;
      throw error;
    }
  }

  private async assertProjectLead(tx: Transaction, tenantId: string, leadId: string): Promise<void> {
    const [lead] = await tx.select({ active: people.active }).from(people).where(and(eq(people.tenantId, tenantId), eq(people.id, leadId)));
    if (!lead?.active) throw new DomainError(400, 'INVALID_PROJECT_LEAD', '项目负责人必须是在职人员');
  }

  private async named(tenantId: string, view: ProjectRecordView): Promise<ProjectRecordView> {
    return (await withProjectLeadNames(moduleReadDatabase(this.runtime), tenantId, [view]))[0]!;
  }

  async listProjectTree(actor: Actor): Promise<ProjectTreeNode[]> {
    const projects = await this.listProjects(actor);
    const visible = new Map(projects.map(project => [project.id, { ...project, children: [] as ProjectTreeNode[] }]));
    const roots: ProjectTreeNode[] = [];
    for (const node of visible.values()) {
      const parent = node.parentId ? visible.get(node.parentId) : undefined;
      if (parent) parent.children.push(node);
      else roots.push(node);
    }
    const sortTree = (nodes: ProjectTreeNode[]): void => {
      nodes.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
      for (const node of nodes) sortTree(node.children);
    };
    sortTree(roots);
    return roots;
  }

  async createProject(actor: Actor, input: ProjectCreateInput): Promise<ProjectRecordView> {
    const parsed = projectCreateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.create_project', async tx => {
      await this.activePerson(actor, tx);
      const isAdmin = await hasOrganizationAdmin(tx, actor);
      let delegatedValidUntil: string | null = null;
      if (parsed.parentId) {
        const parent = await this.lockProject(tx, actor.tenantId, parsed.parentId);
        this.requireWritableProject(parent);
        if (!isAdmin) {
          const authorization = await this.work.requireWritableProject(actor, parent.id, true, tx);
          delegatedValidUntil = authorization.membership.validUntil;
        }
      } else if (!isAdmin) {
        throw new DomainError(403, 'ORG_ADMIN_REQUIRED', '只有组织管理员可以创建顶层项目');
      }
      const [team] = await tx.select({ id: teams.id }).from(teams).where(and(
        eq(teams.tenantId, actor.tenantId),
        eq(teams.id, parsed.teamId),
      ));
      if (!team) throw new DomainError(404, 'TEAM_NOT_FOUND', '团队不存在或已不可用');
      if (parsed.leadId) await this.assertProjectLead(tx, actor.tenantId, parsed.leadId);
      if (parsed.key) await this.assertProjectKeyFree(tx, actor.tenantId, parsed.key, null);
      const [project] = await tx.insert(projects).values({
        ...(parsed.key ? { key: parsed.key } : {}),
        tenantId: actor.tenantId,
        teamId: parsed.teamId,
        parentId: parsed.parentId,
        name: parsed.name,
        description: parsed.description,
        archived: false,
        status: parsed.status ?? 'active',
        leadId: parsed.leadId ?? actor.personId,
        startDate: parsed.startDate ?? null,
        endDate: parsed.endDate ?? null,
        goal: parsed.goal ?? '',
      }).returning();
      // New projects start with the review and done gates on; projects from before the gates keep them off. They also start
      // in simple collaboration, which skips triage and review until a manager switches to strict arrangement.
      await tx.insert(projectStageSettings).values([
        { tenantId: actor.tenantId, projectId: project!.id, stage: 'triage', enabled: false },
        ...(['review', 'done'] as const).map(stage => ({
          tenantId: actor.tenantId, projectId: project!.id, stage, enabled: stage !== 'review', gates: { childrenClosed: true, linkedBugsClosed: true },
        })),
      ]);
      const [membership] = await tx.insert(memberships).values({
        tenantId: actor.tenantId,
        projectId: project.id,
        personId: actor.personId,
      }).returning();
      const [grant] = await tx.insert(roleGrants).values({
        tenantId: actor.tenantId,
        personId: actor.personId,
        roleKey: workProjectManagerRoleKey,
        resourceType: workProjectResourceType,
        resourceId: project.id,
        scopeVersion: workProjectScopeVersion,
        validUntil: delegatedValidUntil,
      }).returning();
      // New projects start with due-date reminders; existing projects are left without them. Automations belong to a
      // person and run with that person's rights. Naming someone lead grants them nothing, so the lead owns the
      // reminders only when they can already reach the project (they created it, or manage a parent project for its
      // children); otherwise the creator, who just became its manager, does, rather than rules that pause on first run.
      const ownerId = await this.presetAutomationOwner(tx, actor, project!.id, project!.leadId);
      await tx.insert(automations).values(projectPresetAutomations.map(({ preset, automation }) => {
        const parsed = automationInputSchema.parse({ ...automation, projectId: project!.id });
        return {
          tenantId: actor.tenantId, ownerId, projectId: project!.id, preset, name: parsed.name,
          trigger: parsed.trigger, conditions: parsed.conditions, actions: parsed.actions, enabled: true,
        };
      }));
      await advanceAuthorizationVersion(tx, actor.tenantId);
      await this.audit(tx, actor, 'project.created', project.id, { teamId: parsed.teamId, parentId: parsed.parentId });
      return this.named(actor.tenantId, toProjectRecordView(project, toEffectiveProjectMembership(grant, membership)));
    }, { authorization: 'write' });
  }

  async getProject(actor: Actor, projectId: string): Promise<ProjectRecordView> {
    await this.activePerson(actor, moduleReadDatabase(this.runtime));
    const [project] = await moduleReadDatabase(this.runtime).select().from(projects).where(and(
      eq(projects.tenantId, actor.tenantId),
      eq(projects.id, projectId),
    ));
    if (!project) throw new DomainError(404, 'PROJECT_NOT_FOUND', '项目不存在');
    if (await hasOrganizationAdmin(moduleReadDatabase(this.runtime), actor)) {
      const [[membership], [grant]] = await Promise.all([
        moduleReadDatabase(this.runtime).select().from(memberships).where(and(
          eq(memberships.tenantId, actor.tenantId),
          eq(memberships.projectId, projectId),
          eq(memberships.personId, actor.personId),
        )),
        moduleReadDatabase(this.runtime).select().from(roleGrants).where(and(
          eq(roleGrants.tenantId, actor.tenantId),
          eq(roleGrants.personId, actor.personId),
          eq(roleGrants.resourceType, workProjectResourceType),
          eq(roleGrants.resourceId, projectId),
          eq(roleGrants.scopeVersion, workProjectScopeVersion),
          inArray(roleGrants.roleKey, [workProjectManagerRoleKey, workProjectMemberRoleKey]),
        )),
      ]);
      return this.named(actor.tenantId, toProjectRecordView(project, grant ? toEffectiveProjectMembership(grant, membership ?? null) : null));
    }
    try {
      const authorization = await this.work.requireProject(actor, projectId);
      return this.named(actor.tenantId, toProjectRecordView(project, authorization.membership));
    } catch (error) {
      if (!(error instanceof DomainError) || error.code !== 'PROJECT_ACCESS_DENIED') throw error;
      const ancestors = await this.work.listProjectAncestors(actor);
      if (!ancestors.some(ancestor => ancestor.id === projectId)) throw error;
      return this.named(actor.tenantId, toProjectRecordView(project, null));
    }
  }

  async updateProject(actor: Actor, projectId: string, input: ProjectUpdateInput): Promise<ProjectRecordView> {
    const parsed = projectUpdateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_project', async tx => {
      const project = await this.lockProject(tx, actor.tenantId, projectId);
      const access = await this.requireProjectManagerOrAdmin(actor, projectId, tx);
      if (project.rowVersion !== parsed.version) {
        throw new DomainError(409, 'PROJECT_VERSION_CONFLICT', '项目已被其他操作更新，请刷新后重试');
      }
      if (project.archived && parsed.archived) {
        throw new DomainError(409, 'PROJECT_ARCHIVED', '项目已归档，恢复后才能继续修改业务数据');
      }
      if (!project.archived && parsed.archived) await this.assertProjectCanArchive(tx, actor.tenantId, projectId);
      if (parsed.leadId && parsed.leadId !== project.leadId) await this.assertProjectLead(tx, actor.tenantId, parsed.leadId);
      const rekeyed = parsed.key !== undefined && parsed.key !== project.key;
      if (rekeyed) await this.assertProjectKeyFree(tx, actor.tenantId, parsed.key!, project.id);
      const startDate = parsed.startDate === undefined ? project.startDate : parsed.startDate;
      const endDate = parsed.endDate === undefined ? project.endDate : parsed.endDate;
      if (startDate && endDate && startDate > endDate) throw new DomainError(400, 'INVALID_PROJECT_DATES', '结束日期不能早于开始日期');
      const parentId = parsed.parentId === undefined ? project.parentId : parsed.parentId;
      if (parentId !== project.parentId) {
        if (parentId) {
          const parent = await this.lockProject(tx, actor.tenantId, parentId);
          this.requireWritableProject(parent);
          await this.assertProjectMoveAcyclic(tx, actor.tenantId, project.id, parent.id);
          if (!access.isOrganizationAdmin) await this.work.requireWritableProject(actor, parent.id, true, tx);
        }
      }
      const [updated] = await tx.update(projects).set({
        name: parsed.name,
        description: parsed.description,
        archived: parsed.archived,
        parentId,
        ...(rekeyed ? { key: parsed.key } : {}),
        ...(parsed.status !== undefined ? { status: parsed.status } : {}),
        ...(parsed.leadId !== undefined ? { leadId: parsed.leadId } : {}),
        ...(parsed.goal !== undefined ? { goal: parsed.goal } : {}),
        startDate,
        endDate,
        rowVersion: sql`${projects.rowVersion} + 1`,
      }).where(and(
        eq(projects.tenantId, actor.tenantId),
        eq(projects.id, projectId),
        eq(projects.rowVersion, parsed.version),
      )).returning();
      if (!updated) throw new DomainError(409, 'PROJECT_VERSION_CONFLICT', '项目已被其他操作更新，请刷新后重试');
      if (rekeyed) {
        // The old prefix keeps resolving (`OLD-12`), and every work item shows the new one.
        await tx.delete(projectKeyAliases).where(and(eq(projectKeyAliases.tenantId, actor.tenantId), eq(projectKeyAliases.key, parsed.key!)));
        await tx.insert(projectKeyAliases).values({ tenantId: actor.tenantId, key: project.key, projectId: project.id }).onConflictDoNothing();
        await tx.update(issues).set({ key: sql`${parsed.key!} || '-' || ${issues.number}` })
          .where(and(eq(issues.tenantId, actor.tenantId), eq(issues.projectId, project.id)));
      }
      if (parentId !== project.parentId) await advanceAuthorizationVersion(tx, actor.tenantId);
      await this.audit(tx, actor, parsed.archived ? 'project.archived' : 'project.updated', projectId, {
        version: parsed.version,
        archived: parsed.archived,
        parentId,
        previousParentId: project.parentId,
        ...(rekeyed ? { key: parsed.key, previousKey: project.key } : {}),
        ...(parsed.status !== undefined && parsed.status !== project.status ? { status: parsed.status } : {}),
        ...(parsed.leadId !== undefined && parsed.leadId !== project.leadId ? { leadId: parsed.leadId } : {}),
      });
      return this.named(actor.tenantId, toProjectRecordView(updated, access.membership));
    }, { authorization: 'write' });
  }

  async listMembers(actor: Actor, projectId: string): Promise<ProjectMemberView[]> {
    await this.activePerson(actor, moduleReadDatabase(this.runtime));
    if (await hasOrganizationAdmin(moduleReadDatabase(this.runtime), actor)) {
      const [project] = await moduleReadDatabase(this.runtime).select({ id: projects.id }).from(projects).where(and(
        eq(projects.tenantId, actor.tenantId),
        eq(projects.id, projectId),
      ));
      if (!project) throw new DomainError(404, 'PROJECT_NOT_FOUND', '项目不存在');
    } else {
      await this.work.requireProject(actor, projectId);
    }

    const rows = await moduleReadDatabase(this.runtime)
      .select({ person: people, membership: memberships, grant: roleGrants })
      .from(memberships)
      .innerJoin(people, and(
        eq(people.tenantId, memberships.tenantId),
        eq(people.id, memberships.personId),
      ))
      .innerJoin(roleGrants, workProjectGrantPredicate(
        actor.tenantId,
        memberships.projectId,
        memberships.personId,
      ))
      .where(and(eq(memberships.tenantId, actor.tenantId), eq(memberships.projectId, projectId)))
      .orderBy(asc(people.name), asc(people.id));
    return rows.map(({ person, membership, grant }) => toMemberView(person, membership, grant));
  }

  async setMember(actor: Actor, projectId: string, input: MembershipInput): Promise<ProjectMemberView> {
    const parsed = membershipInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.set_member', async tx => {
      const project = await this.lockProject(tx, actor.tenantId, projectId);
      this.requireWritableProject(project);
      const access = await this.requireMembershipAuthority(actor, projectId, parsed.personId, tx);
      const selfGrantReason = parsed.selfGrantReason?.trim() ?? '';
      // Only granting or changing access needs the reason; the sole admin's own duties are not access.
      const requireSelfGrantReason = () => {
        if (access.selfGrant && !selfGrantReason) {
          throw new DomainError(400, 'SELF_GRANT_REASON_REQUIRED', '你是唯一的组织管理员，给自己授予项目权限需要填写理由');
        }
      };

      const [person] = await tx.select().from(people).where(and(
        eq(people.tenantId, actor.tenantId),
        eq(people.id, parsed.personId),
      )).for('update');
      if (!person) throw new DomainError(404, 'PERSON_NOT_FOUND', '人员不存在');
      if (!person.active) throw new DomainError(409, 'PERSON_INACTIVE', '停用人员不能加入或调整项目角色');

      const [[current], [currentGrant]] = await Promise.all([
        tx.select().from(memberships).where(and(
          eq(memberships.tenantId, actor.tenantId),
          eq(memberships.projectId, projectId),
          eq(memberships.personId, parsed.personId),
        )).for('update'),
        tx.select().from(roleGrants).where(and(
          eq(roleGrants.tenantId, actor.tenantId),
          eq(roleGrants.personId, parsed.personId),
          eq(roleGrants.resourceType, workProjectResourceType),
          eq(roleGrants.resourceId, projectId),
          eq(roleGrants.scopeVersion, workProjectScopeVersion),
          inArray(roleGrants.roleKey, [workProjectManagerRoleKey, workProjectMemberRoleKey]),
        )).for('update'),
      ]);
      if (parsed.expectedVersion === null) {
        if (current || currentGrant) throw new DomainError(409, 'MEMBERSHIP_VERSION_CONFLICT', '该人员已在项目中，请刷新后重试');
        requireSelfGrantReason();
        const includeDescendants = parsed.includeDescendants ?? false;
        this.assertGrantDelegationCeiling(access, {
          includeDescendants,
          validUntil: parsed.validUntil ?? null,
        });
        const [created] = await tx.insert(memberships).values({
          tenantId: actor.tenantId,
          projectId,
          personId: parsed.personId,
          duties: parsed.duties ?? ['executor'],
          responsibleModules: parsed.responsibleModules ?? '',
          acceptingWork: parsed.acceptingWork ?? true,
        }).returning();
        const [grant] = await tx.insert(roleGrants).values({
          tenantId: actor.tenantId,
          personId: parsed.personId,
          roleKey: workRoleKey(parsed.role),
          resourceType: workProjectResourceType,
          resourceId: projectId,
          scopeVersion: workProjectScopeVersion,
          includeDescendants,
          validUntil: parsed.validUntil ?? null,
        }).returning();
        await advanceAuthorizationVersion(tx, actor.tenantId);
        await this.audit(tx, actor, 'project.member_added', parsed.personId, {
          projectId, role: parsed.role, ...(access.selfGrant ? { selfGrant: true, selfGrantReason } : {}),
        });
        return toMemberView(person, created, grant);
      }
      if (!current || !currentGrant || current.rowVersion !== parsed.expectedVersion) {
        throw new DomainError(409, 'MEMBERSHIP_VERSION_CONFLICT', '成员关系已被其他操作更新，请刷新后重试');
      }
      const includeDescendants = parsed.includeDescendants ?? currentGrant.includeDescendants;
      if (parsed.role === 'member' && includeDescendants) {
        throw new DomainError(400, 'INVALID_DESCENDANT_SCOPE', '普通成员不能获得子项目管理范围');
      }
      const validUntil = parsed.validUntil === undefined ? currentGrant.validUntil : parsed.validUntil;
      const wasActiveManager = currentGrant.roleKey === workProjectManagerRoleKey && isCurrentWorkGrant(currentGrant);
      const remainsActiveManager = parsed.role === 'manager' && (validUntil === null || Date.parse(validUntil) > Date.now());
      if (wasActiveManager && !remainsActiveManager) {
        await this.assertNotLastActiveManager(tx, actor.tenantId, projectId);
      }
      const authorityChanged = currentGrant.roleKey !== workRoleKey(parsed.role)
        || currentGrant.includeDescendants !== includeDescendants
        || currentGrant.validUntil !== validUntil;
      if (authorityChanged) {
        requireSelfGrantReason();
        this.assertGrantDelegationCeiling(access, currentGrant);
        this.assertGrantDelegationCeiling(access, { includeDescendants, validUntil });
      }
      const [updated] = await tx.update(memberships).set({
        duties: parsed.duties ?? current.duties,
        responsibleModules: parsed.responsibleModules ?? current.responsibleModules,
        acceptingWork: parsed.acceptingWork ?? current.acceptingWork,
        rowVersion: sql`${memberships.rowVersion} + 1`,
      }).where(and(
        eq(memberships.tenantId, actor.tenantId),
        eq(memberships.projectId, projectId),
        eq(memberships.personId, parsed.personId),
        eq(memberships.rowVersion, parsed.expectedVersion),
      )).returning();
      if (!updated) throw new DomainError(409, 'MEMBERSHIP_VERSION_CONFLICT', '成员关系已被其他操作更新，请刷新后重试');
      const grant = authorityChanged
        ? (await tx.update(roleGrants).set({
          roleKey: workRoleKey(parsed.role),
          includeDescendants,
          validUntil,
          rowVersion: sql`${roleGrants.rowVersion} + 1`,
        }).where(and(
          eq(roleGrants.tenantId, actor.tenantId),
          eq(roleGrants.id, currentGrant.id),
          eq(roleGrants.rowVersion, currentGrant.rowVersion),
        )).returning())[0]
        : currentGrant;
      if (!grant) throw new DomainError(409, 'MEMBERSHIP_VERSION_CONFLICT', '成员关系已被其他操作更新，请刷新后重试');
      if (authorityChanged) await advanceAuthorizationVersion(tx, actor.tenantId);
      await this.audit(tx, actor, 'project.member_updated', parsed.personId, {
        projectId, role: parsed.role, ...(access.selfGrant && authorityChanged ? { selfGrant: true, selfGrantReason } : {}),
      });
      return toMemberView(person, updated, grant);
    }, { authorization: 'write' });
  }

  async removeMember(actor: Actor, projectId: string, personId: string, version: number): Promise<void> {
    if (!Number.isInteger(version) || version <= 0) {
      throw new DomainError(400, 'INVALID_INPUT', 'version 必须是正整数');
    }
    await tenantTransaction(this.runtime, actor, 'work', 'work.remove_member', async tx => {
      const project = await this.lockProject(tx, actor.tenantId, projectId);
      this.requireWritableProject(project);
      const access = await this.requireProjectManagerOrAdmin(actor, projectId, tx);

      const [[current], [grant]] = await Promise.all([
        tx.select().from(memberships).where(and(
          eq(memberships.tenantId, actor.tenantId),
          eq(memberships.projectId, projectId),
          eq(memberships.personId, personId),
        )).for('update'),
        tx.select().from(roleGrants).where(and(
          eq(roleGrants.tenantId, actor.tenantId),
          eq(roleGrants.personId, personId),
          eq(roleGrants.resourceType, workProjectResourceType),
          eq(roleGrants.resourceId, projectId),
          eq(roleGrants.scopeVersion, workProjectScopeVersion),
          inArray(roleGrants.roleKey, [workProjectManagerRoleKey, workProjectMemberRoleKey]),
        )).for('update'),
      ]);
      if (!current) throw new DomainError(404, 'MEMBERSHIP_NOT_FOUND', '项目中不存在该成员');
      if (!grant || current.rowVersion !== version) {
        throw new DomainError(409, 'MEMBERSHIP_VERSION_CONFLICT', '成员关系已被其他操作更新，请刷新后重试');
      }
      this.assertGrantDelegationCeiling(access, grant);
      const [person] = await tx.select({ active: people.active }).from(people).where(and(
        eq(people.tenantId, actor.tenantId),
        eq(people.id, personId),
      ));
      if (!person) throw new DomainError(404, 'PERSON_NOT_FOUND', '人员不存在');
      if (grant.roleKey === workProjectManagerRoleKey && isCurrentWorkGrant(grant) && person.active) {
        await this.assertNotLastActiveManager(tx, actor.tenantId, projectId);
      }
      await this.assertNoActiveProjectWork(tx, actor.tenantId, projectId, personId);
      const removed = await tx.delete(memberships).where(and(
        eq(memberships.tenantId, actor.tenantId),
        eq(memberships.projectId, projectId),
        eq(memberships.personId, personId),
        eq(memberships.rowVersion, version),
      )).returning({ personId: memberships.personId });
      if (removed.length === 0) {
        throw new DomainError(409, 'MEMBERSHIP_VERSION_CONFLICT', '成员关系已被其他操作更新，请刷新后重试');
      }
      const deletedGrant = await tx.delete(roleGrants).where(and(
        eq(roleGrants.tenantId, actor.tenantId),
        eq(roleGrants.id, grant.id),
        eq(roleGrants.rowVersion, grant.rowVersion),
      )).returning({ id: roleGrants.id });
      if (deletedGrant.length === 0) {
        throw new DomainError(409, 'MEMBERSHIP_VERSION_CONFLICT', '成员关系已被其他操作更新，请刷新后重试');
      }
      await advanceAuthorizationVersion(tx, actor.tenantId);
      await this.audit(tx, actor, 'project.member_removed', personId, { projectId, version });
    }, { authorization: 'write' });
  }

  async listTeams(actor: Actor): Promise<TeamView[]> {
    await this.activePerson(actor, moduleReadDatabase(this.runtime));
    if (await hasOrganizationAdmin(moduleReadDatabase(this.runtime), actor)) {
      const rows = await moduleReadDatabase(this.runtime).select().from(teams).where(eq(teams.tenantId, actor.tenantId))
        .orderBy(asc(teams.name), asc(teams.id));
      return this.teamViews(moduleReadDatabase(this.runtime), actor.tenantId, rows);
    }
    const projectIds = (await this.work.listProjects(actor)).map(project => project.id);
    if (projectIds.length === 0) return [];
    const rows = await moduleReadDatabase(this.runtime)
      .select({ team: teams })
      .from(teams)
      .innerJoin(projects, and(eq(projects.tenantId, teams.tenantId), eq(projects.teamId, teams.id)))
      .where(and(
        eq(teams.tenantId, actor.tenantId),
        inArray(projects.id, projectIds),
      ))
      .groupBy(teams.id, teams.tenantId, teams.name, teams.rowVersion, teams.leaderId, teams.departmentId)
      .orderBy(asc(teams.name), asc(teams.id));
    return this.teamViews(moduleReadDatabase(this.runtime), actor.tenantId, rows.map(({ team }) => team));
  }

  async createTeam(actor: Actor, input: TeamInput): Promise<TeamView> {
    const parsed = teamInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.create_team', async tx => {
      await this.requireAdmin(actor, tx);
      await this.assertTeamPlacement(tx, actor.tenantId, parsed.leaderId ?? null, parsed.departmentId ?? null);
      const [team] = await tx.insert(teams).values({
        tenantId: actor.tenantId,
        name: parsed.name,
        leaderId: parsed.leaderId ?? null,
        departmentId: parsed.departmentId ?? null,
      }).returning();
      await this.audit(tx, actor, 'team.created', team.id, { leaderId: team.leaderId, departmentId: team.departmentId });
      return (await this.teamViews(tx, actor.tenantId, [team]))[0]!;
    });
  }

  async updateTeam(actor: Actor, teamId: string, input: TeamUpdateInput): Promise<TeamView> {
    const parsed = teamUpdateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.update_team', async tx => {
      await this.requireAdmin(actor, tx);
      const [current] = await tx.select().from(teams).where(and(
        eq(teams.tenantId, actor.tenantId),
        eq(teams.id, teamId),
      )).for('update');
      if (!current) throw new DomainError(404, 'TEAM_NOT_FOUND', '团队不存在');
      if (current.rowVersion !== parsed.version) {
        throw new DomainError(409, 'TEAM_VERSION_CONFLICT', '团队已被其他操作更新，请刷新后重试');
      }
      await this.assertTeamPlacement(
        tx, actor.tenantId,
        parsed.leaderId !== undefined && parsed.leaderId !== current.leaderId ? parsed.leaderId : null,
        parsed.departmentId !== undefined && parsed.departmentId !== current.departmentId ? parsed.departmentId : null,
      );
      const [updated] = await tx.update(teams).set({
        name: parsed.name,
        ...(parsed.leaderId !== undefined ? { leaderId: parsed.leaderId } : {}),
        ...(parsed.departmentId !== undefined ? { departmentId: parsed.departmentId } : {}),
        rowVersion: sql`${teams.rowVersion} + 1`,
      }).where(and(
        eq(teams.tenantId, actor.tenantId),
        eq(teams.id, teamId),
        eq(teams.rowVersion, parsed.version),
      )).returning();
      if (!updated) throw new DomainError(409, 'TEAM_VERSION_CONFLICT', '团队已被其他操作更新，请刷新后重试');
      await this.audit(tx, actor, 'team.updated', teamId, {
        version: parsed.version, leaderId: updated.leaderId, departmentId: updated.departmentId,
      });
      return (await this.teamViews(tx, actor.tenantId, [updated]))[0]!;
    });
  }

  async listPeople(actor: Actor, page: number, search?: string): Promise<DirectoryPage> {
    await this.requireAdmin(actor, moduleReadDatabase(this.runtime));
    if (!Number.isInteger(page) || page < 1) throw new DomainError(400, 'INVALID_INPUT', 'page 必须是正整数');
    const normalizedSearch = search?.trim() ?? '';
    if (normalizedSearch.length > 100) throw new DomainError(400, 'INVALID_INPUT', 'search 不能超过 100 个字符');
    const escapedSearch = normalizedSearch.replace(/[\\%_]/g, '\\$&');
    const predicate = and(
      eq(people.tenantId, actor.tenantId),
      normalizedSearch ? ilike(people.name, `%${escapedSearch}%`) : undefined,
    );
    const [[totalRow], personRows] = await Promise.all([
      moduleReadDatabase(this.runtime).select({ total: sql<number>`count(*)` }).from(people).where(predicate),
      moduleReadDatabase(this.runtime).select().from(people).where(predicate)
        .orderBy(asc(people.name), asc(people.id)).limit(25).offset((page - 1) * 25),
    ]);
    if (personRows.length === 0) return { items: [], total: Number(totalRow?.total ?? 0) };

    const personIds = personRows.map(person => person.id);
    const [identityRows, outstandingRows, adminGrantRows] = await Promise.all([
      moduleReadDatabase(this.runtime).select({ personId: externalIdentities.personId, openId: externalIdentities.openId })
        .from(externalIdentities)
        .where(and(eq(externalIdentities.tenantId, actor.tenantId), inArray(externalIdentities.personId, personIds)))
        .orderBy(asc(externalIdentities.id)),
      moduleReadDatabase(this.runtime).select({ personId: issues.assigneeId, total: sql<number>`count(*)` })
        .from(issues)
        .where(and(
          eq(issues.tenantId, actor.tenantId),
          inArray(issues.assigneeId, personIds),
          sql`${issues.status} not in ('done', 'cancelled')`,
        ))
        .groupBy(issues.assigneeId),
      moduleReadDatabase(this.runtime).select({ personId: roleGrants.personId }).from(roleGrants).where(and(
        eq(roleGrants.tenantId, actor.tenantId),
        inArray(roleGrants.personId, personIds),
        eq(roleGrants.roleKey, 'identity.organization-admin'),
        eq(roleGrants.resourceType, 'identity.organization'),
        eq(roleGrants.resourceId, actor.tenantId),
        eq(roleGrants.scopeVersion, 0),
        or(sql`${roleGrants.validUntil} is null`, sql`${roleGrants.validUntil} > now()`),
      )),
    ]);
    const openIds = new Map<string, string>();
    for (const identity of identityRows) {
      if (!openIds.has(identity.personId)) openIds.set(identity.personId, identity.openId);
    }
    const outstanding = new Map<string, number>();
    for (const row of outstandingRows) {
      if (row.personId) outstanding.set(row.personId, Number(row.total));
    }
    const adminPersonIds = new Set(adminGrantRows.map(grant => grant.personId));
    const names = await this.reportingNames(moduleReadDatabase(this.runtime), actor.tenantId, personRows);
    return {
      items: personRows.map(person => toAdminPersonView(
        person,
        adminPersonIds.has(person.id),
        openIds.get(person.id) ?? null,
        outstanding.get(person.id) ?? 0,
        names,
      )),
      total: Number(totalRow?.total ?? 0),
    };
  }

  async createPerson(actor: Actor, input: AdminPersonCreateInput): Promise<AdminPersonView> {
    const parsed = adminPersonCreateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'identity', 'identity.create_person', async tx => {
      await this.requireAdmin(actor, tx);
      const appId = process.env.FEISHU_APP_ID;
      if (!appId) {
        throw new DomainError(503, 'FEISHU_NOT_CONFIGURED', '飞书应用尚未配置，无法预置身份');
      }
      const [tenant] = await tx.select({ feishuTenantKey: tenants.feishuTenantKey }).from(tenants)
        .where(eq(tenants.id, actor.tenantId));
      if (!tenant) throw new DomainError(403, 'TENANT_NOT_FOUND', '当前租户不可用');
      const [identity] = await tx.select({ personId: externalIdentities.personId }).from(externalIdentities).where(and(
        eq(externalIdentities.providerTenantKey, tenant.feishuTenantKey),
        eq(externalIdentities.appId, appId),
        eq(externalIdentities.openId, parsed.openId),
      ));
      if (identity) {
        throw new DomainError(409, 'IDENTITY_ALREADY_PROVISIONED', '该飞书身份已被预置，不能覆盖既有人员资料或角色');
      }

      const personId = randomUUID();
      const [person] = await tx.insert(people).values({
        id: personId,
        tenantId: actor.tenantId,
        name: parsed.name,
        jobTitle: parsed.jobTitle,
        skills: parsed.skills,
        responsibilities: parsed.responsibilities,
        active: true,
      }).returning();
      await tx.insert(externalIdentities).values({
        id: randomUUID(),
        tenantId: actor.tenantId,
        personId,
        providerTenantKey: tenant.feishuTenantKey,
        appId,
        openId: parsed.openId,
      });
      if (parsed.isAdmin && await setOrganizationAdminGrant(tx, actor, personId, true)) {
        await advanceAuthorizationVersion(tx, actor.tenantId);
      }
      await this.audit(tx, actor, 'person.provisioned', personId, { isAdmin: parsed.isAdmin });
      return toAdminPersonView(person, parsed.isAdmin, parsed.openId, 0, { departments: new Map(), people: new Map(), positions: new Map(), grades: new Map() });
    }, { authorization: 'write' });
  }

  async updatePerson(actor: Actor, personId: string, input: AdminPersonUpdateInput): Promise<AdminPersonView> {
    const parsed = adminPersonUpdateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'identity', 'identity.update_person', async tx => {
      await this.requireAdmin(actor, tx);
      const [current] = await tx.select().from(people).where(and(
        eq(people.tenantId, actor.tenantId),
        eq(people.id, personId),
      )).for('update');
      if (!current) throw new DomainError(404, 'PERSON_NOT_FOUND', '人员不存在');
      if (current.rowVersion !== parsed.version) {
        throw new DomainError(409, 'PERSON_VERSION_CONFLICT', '人员资料已被其他操作更新，请刷新后重试');
      }
      if (current.active && !parsed.active && parsed.isAdmin) {
        const [currentAdmin] = await tx.select({ id: people.id }).from(people).where(and(
          eq(people.tenantId, actor.tenantId),
          eq(people.id, personId),
          eq(people.active, true),
          organizationAdminPredicate(actor.tenantId, personId),
        ));
        if (currentAdmin) {
          const [count] = await tx.select({ total: sql<number>`count(*)` }).from(people).where(and(
            eq(people.tenantId, actor.tenantId),
            eq(people.active, true),
            organizationAdminPredicate(actor.tenantId, people.id),
          ));
          if (Number(count?.total ?? 0) <= 1) {
            throw new DomainError(409, 'LAST_ACTIVE_ADMIN', '至少需要保留一名在职组织管理员');
          }
        }
      }
      if (current.active && !parsed.active) {
        await this.assertNotLastActiveManagerForPerson(tx, actor.tenantId, personId);
        const outstandingIssueCount = await this.countOutstandingIssues(tx, actor.tenantId, personId);
        if (outstandingIssueCount > 0 && !parsed.acknowledgeOutstanding) {
          throw new DomainError(409, 'OUTSTANDING_WORK_ACKNOWLEDGEMENT_REQUIRED', `该人员仍有 ${outstandingIssueCount} 项未完成任务，请确认后再停用`);
        }
      }

      const adminGrantChanged = await setOrganizationAdminGrant(tx, actor, personId, parsed.isAdmin);
      const manager = parsed.manager === undefined
        ? {}
        : parsed.manager.mode === 'directory'
          ? { managerId: await directoryManager(tx, actor.tenantId, personId), managerSource: 'directory' as const }
          : { managerId: await this.assertManagerChoice(tx, actor.tenantId, personId, parsed.manager.personId), managerSource: 'manual' as const };
      if (parsed.positionId && parsed.positionId !== current.positionId) await this.assertCatalogChoice(tx, actor.tenantId, positions, parsed.positionId, '岗位');
      if (parsed.gradeId && parsed.gradeId !== current.gradeId) await this.assertCatalogChoice(tx, actor.tenantId, grades, parsed.gradeId, '职级');
      const [updated] = await tx.update(people).set({
        ...manager,
        ...(parsed.positionId !== undefined ? { positionId: parsed.positionId } : {}),
        ...(parsed.gradeId !== undefined ? { gradeId: parsed.gradeId } : {}),
        ...(parsed.weeklyHours !== undefined ? { weeklyHours: parsed.weeklyHours } : {}),
        skillLevels: normalizeSkillLevels(parsed.skills, parsed.skillLevels ?? current.skillLevels),
        name: parsed.name,
        jobTitle: parsed.jobTitle,
        skills: parsed.skills,
        responsibilities: parsed.responsibilities,
        active: parsed.active,
        rowVersion: sql`${people.rowVersion} + 1`,
      }).where(and(
        eq(people.tenantId, actor.tenantId),
        eq(people.id, personId),
        eq(people.rowVersion, parsed.version),
      )).returning();
      if (!updated) throw new DomainError(409, 'PERSON_VERSION_CONFLICT', '人员资料已被其他操作更新，请刷新后重试');
      if (current.active && !updated.active) {
        await tx.delete(sessions).where(and(eq(sessions.tenantId, actor.tenantId), eq(sessions.personId, personId)));
      }
      if (adminGrantChanged || current.active !== updated.active) {
        await advanceAuthorizationVersion(tx, actor.tenantId);
      }
      await this.audit(tx, actor, 'person.updated', personId, {
        version: parsed.version,
        active: parsed.active,
        isAdmin: parsed.isAdmin,
        ...(parsed.manager ? { manager: { source: manager.managerSource, personId: manager.managerId } } : {}),
        ...(parsed.positionId !== undefined ? { positionId: parsed.positionId } : {}),
        ...(parsed.gradeId !== undefined ? { gradeId: parsed.gradeId } : {}),
      });
      const openId = await this.openIdForPerson(tx, actor.tenantId, personId);
      const outstandingIssueCount = await this.countOutstandingIssues(tx, actor.tenantId, personId);
      return toAdminPersonView(updated, parsed.isAdmin, openId, outstandingIssueCount, await this.reportingNames(tx, actor.tenantId, [updated]));
    }, { authorization: 'write' });
  }

  async getProfile(actor: Actor): Promise<ProfileSettingsView> {
    const person = await this.activePerson(actor, moduleReadDatabase(this.runtime));
    return {
      person: toPersonView(person),
      rowVersion: person.rowVersion,
      defaultPage: person.defaultPage,
      workBadge: person.workBadge,
    };
  }

  async updateProfile(actor: Actor, input: ProfileUpdateInput): Promise<ProfileSettingsView> {
    const parsed = profileUpdateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'identity', 'identity.update_profile', async tx => {
      const [current] = await tx.select().from(people).where(and(
        eq(people.tenantId, actor.tenantId),
        eq(people.id, actor.personId),
        eq(people.active, true),
      )).for('update');
      if (!current) throw new DomainError(403, 'ACTOR_INACTIVE', '当前身份无效或已停用');
      if (current.rowVersion !== parsed.version) {
        throw new DomainError(409, 'PERSON_VERSION_CONFLICT', '个人资料已被其他操作更新，请刷新后重试');
      }
      const [updated] = await tx.update(people).set({
        name: parsed.name,
        jobTitle: parsed.jobTitle,
        skills: parsed.skills,
        skillLevels: normalizeSkillLevels(parsed.skills, parsed.skillLevels ?? current.skillLevels),
        responsibilities: parsed.responsibilities,
        defaultPage: parsed.defaultPage,
        ...(parsed.workBadge !== undefined ? { workBadge: parsed.workBadge } : {}),
        rowVersion: sql`${people.rowVersion} + 1`,
      }).where(and(
        eq(people.tenantId, actor.tenantId),
        eq(people.id, actor.personId),
        eq(people.rowVersion, parsed.version),
      )).returning();
      if (!updated) throw new DomainError(409, 'PERSON_VERSION_CONFLICT', '个人资料已被其他操作更新，请刷新后重试');
      await this.audit(tx, actor, 'profile.updated', actor.personId, { version: parsed.version, defaultPage: parsed.defaultPage });
      return {
        person: toPersonView(updated),
        rowVersion: updated.rowVersion,
        defaultPage: updated.defaultPage,
        workBadge: updated.workBadge,
      };
    });
  }

  private async activePerson(actor: Actor, db: Executor): Promise<PersonRecord> {
    const [person] = await db.select().from(people).where(and(
      eq(people.tenantId, actor.tenantId),
      eq(people.id, actor.personId),
      eq(people.active, true),
    ));
    if (!person) throw new DomainError(403, 'ACTOR_INACTIVE', '当前身份无效或已停用');
    return person;
  }

  private async requireAdmin(actor: Actor, db: Executor): Promise<PersonRecord> {
    const person = await this.activePerson(actor, db);
    if (!await hasOrganizationAdmin(db, actor)) {
      throw new DomainError(403, 'ORG_ADMIN_REQUIRED', '该操作需要组织管理员权限');
    }
    return person;
  }

  private async requireProjectManagerOrAdmin(
    actor: Actor,
    projectId: string,
    tx: Transaction,
  ): Promise<{ membership: EffectiveProjectMembership | null; isOrganizationAdmin: boolean }> {
    await this.activePerson(actor, tx);
    if (await hasOrganizationAdmin(tx, actor)) {
      const [[businessMembership], [grant]] = await Promise.all([
        tx.select().from(memberships).where(and(
          eq(memberships.tenantId, actor.tenantId),
          eq(memberships.projectId, projectId),
          eq(memberships.personId, actor.personId),
        )),
        tx.select().from(roleGrants).where(and(
          eq(roleGrants.tenantId, actor.tenantId),
          eq(roleGrants.personId, actor.personId),
          eq(roleGrants.resourceType, workProjectResourceType),
          eq(roleGrants.resourceId, projectId),
          eq(roleGrants.scopeVersion, workProjectScopeVersion),
          inArray(roleGrants.roleKey, [workProjectManagerRoleKey, workProjectMemberRoleKey]),
        )),
      ]);
      return {
        membership: grant ? toEffectiveProjectMembership(grant, businessMembership ?? null) : null,
        isOrganizationAdmin: true,
      };
    }
    const authorization = await this.work.requireProject(actor, projectId, true, tx);
    return { membership: authorization.membership, isOrganizationAdmin: false };
  }

  /**
   * Who may set a person's membership in a project: a project manager, or an organization admin. Being an admin does
   * not include project content, so an admin changing their own membership needs the authority a project manager would
   * have (and its delegation ceiling); only the sole active admin, whom nobody else could grant, may do it as admin,
   * and that is audited as a self-grant.
   */
  private async requireMembershipAuthority(
    actor: Actor,
    projectId: string,
    personId: string,
    tx: Transaction,
  ): Promise<{ membership: EffectiveProjectMembership | null; isOrganizationAdmin: boolean; selfGrant: boolean }> {
    const access = await this.requireProjectManagerOrAdmin(actor, projectId, tx);
    if (!access.isOrganizationAdmin || personId !== actor.personId) return { ...access, selfGrant: false };
    try {
      const authorization = await this.work.requireProject(actor, projectId, true, tx);
      return { membership: authorization.membership, isOrganizationAdmin: false, selfGrant: false };
    } catch (error) {
      if (!(error instanceof DomainError) || error.status !== 403) throw error;
    }
    if (await activeOrganizationAdminCount(tx, actor.tenantId) > 1) {
      throw new DomainError(403, 'ADMIN_SELF_GRANT_DENIED', '组织管理员不能给自己授予项目权限，请由其他组织管理员或该项目管理员授予');
    }
    return { ...access, selfGrant: true };
  }

  private assertGrantDelegationCeiling(
    access: { membership: EffectiveProjectMembership | null; isOrganizationAdmin: boolean },
    grant: Pick<typeof roleGrants.$inferSelect, 'includeDescendants' | 'validUntil'>,
  ): void {
    if (access.isOrganizationAdmin) return;
    const delegator = access.membership;
    if (!delegator) throw new DomainError(403, 'MANAGER_ROLE_REQUIRED', '该操作需要项目管理员权限');
    if (grant.includeDescendants && !delegator.includeDescendants) {
      throw new DomainError(403, 'DESCENDANT_DELEGATION_DENIED', '当前项目管理员未获授子项目管理范围，不能变更子项目管理授权');
    }
    if (delegator.validUntil !== null && (
      grant.validUntil === null
      || Date.parse(grant.validUntil) > Date.parse(delegator.validUntil)
    )) {
      throw new DomainError(403, 'DELEGATION_EXPIRY_EXCEEDED', '授予的项目权限不能晚于当前负责人的有效期');
    }
  }

  private async lockProject(tx: Transaction, tenantId: string, projectId: string): Promise<ProjectRecord> {
    const [project] = await tx.select().from(projects).where(and(
      eq(projects.tenantId, tenantId),
      eq(projects.id, projectId),
    )).for('update');
    if (!project) throw new DomainError(404, 'PROJECT_NOT_FOUND', '项目不存在');
    return project;
  }

  private requireWritableProject(project: ProjectRecord): void {
    if (project.archived) {
      throw new DomainError(409, 'PROJECT_ARCHIVED', '项目已归档，恢复后才能继续修改业务数据');
    }
  }

  private async assertProjectMoveAcyclic(tx: Transaction, tenantId: string, projectId: string, parentId: string): Promise<void> {
    let currentId: string | null = parentId;
    const visited = new Set<string>();
    while (currentId && !visited.has(currentId)) {
      if (currentId === projectId) throw new DomainError(409, 'PROJECT_HIERARCHY_CYCLE', '项目不能移动到自身或其后代项目下');
      visited.add(currentId);
      const [current] = await tx.select({ parentId: projects.parentId }).from(projects).where(and(
        eq(projects.tenantId, tenantId),
        eq(projects.id, currentId),
      ));
      currentId = current?.parentId ?? null;
    }
    if (currentId) throw new DomainError(409, 'PROJECT_HIERARCHY_CYCLE', '项目层级存在循环，不能继续移动');
  }

  private async assertProjectCanArchive(tx: Transaction, tenantId: string, projectId: string): Promise<void> {
    const workEpoch = this.currentWorkEpoch(tx);
    const [[unfinished], [pending], [activeRuns], [children]] = await Promise.all([
      tx.select({ total: sql<number>`count(*)` }).from(issues).where(and(
        eq(issues.tenantId, tenantId),
        eq(issues.projectId, projectId),
        sql`${issues.status} not in ('done', 'cancelled')`,
      )),
      tx.select({ total: sql<number>`count(*)` }).from(proposals).where(and(
        eq(proposals.tenantId, tenantId),
        eq(proposals.projectId, projectId),
        eq(proposals.status, 'pending'),
        eq(proposals.workEpoch, workEpoch),
      )),
      tx.select({ total: sql<number>`count(*)` }).from(runs).where(and(
        eq(runs.tenantId, tenantId),
        sql`${runs.target} @> ${
          JSON.stringify({ owner: 'work', type: 'project', id: projectId, contractVersion: 1 })
        }::jsonb`,
        sql`${runs.status} in ('queued', 'running')`,
      )),
      tx.select({ total: sql<number>`count(*)` }).from(projects).where(and(
        eq(projects.tenantId, tenantId),
        eq(projects.parentId, projectId),
        eq(projects.archived, false),
      )),
    ]);
    const unfinishedCount = Number(unfinished?.total ?? 0);
    const pendingCount = Number(pending?.total ?? 0);
    const activeRunCount = Number(activeRuns?.total ?? 0);
    const activeChildCount = Number(children?.total ?? 0);
    if (unfinishedCount || pendingCount || activeRunCount || activeChildCount) {
      throw new DomainError(
        409,
        'PROJECT_ARCHIVE_BLOCKED',
        `项目仍有 ${unfinishedCount} 项未完成任务、${pendingCount} 条待处理提案、${activeRunCount} 个运行中的 Agent 任务和 ${activeChildCount} 个未归档子项目`,
      );
    }
  }

  private async assertNotLastActiveManager(tx: Transaction, tenantId: string, projectId: string): Promise<void> {
    const managers = await tx.select({ id: people.id }).from(roleGrants).innerJoin(people, and(
      eq(people.tenantId, roleGrants.tenantId),
      eq(people.id, roleGrants.personId),
    )).where(and(
      eq(roleGrants.tenantId, tenantId),
      eq(roleGrants.resourceType, workProjectResourceType),
      eq(roleGrants.resourceId, projectId),
      eq(roleGrants.scopeVersion, workProjectScopeVersion),
      eq(roleGrants.roleKey, workProjectManagerRoleKey),
      eq(people.active, true),
      or(sql`${roleGrants.validUntil} is null`, sql`${roleGrants.validUntil} > now()`),
    )).for('update');
    if (managers.length <= 1) {
      throw new DomainError(409, 'LAST_ACTIVE_MANAGER', '至少需要保留一名在职项目管理员');
    }
  }

  private async assertNotLastActiveManagerForPerson(tx: Transaction, tenantId: string, personId: string): Promise<void> {
    const managedProjects = await tx.select({ projectId: roleGrants.resourceId }).from(roleGrants).where(and(
      eq(roleGrants.tenantId, tenantId),
      eq(roleGrants.personId, personId),
      eq(roleGrants.resourceType, workProjectResourceType),
      eq(roleGrants.scopeVersion, workProjectScopeVersion),
      eq(roleGrants.roleKey, workProjectManagerRoleKey),
      or(sql`${roleGrants.validUntil} is null`, sql`${roleGrants.validUntil} > now()`),
    )).for('update');
    for (const { projectId } of managedProjects) {
      const managers = await tx.select({ id: people.id }).from(roleGrants).innerJoin(people, and(
        eq(people.tenantId, roleGrants.tenantId),
        eq(people.id, roleGrants.personId),
      )).where(and(
        eq(roleGrants.tenantId, tenantId),
        eq(roleGrants.resourceType, workProjectResourceType),
        eq(roleGrants.resourceId, projectId),
        eq(roleGrants.scopeVersion, workProjectScopeVersion),
        eq(roleGrants.roleKey, workProjectManagerRoleKey),
        eq(people.active, true),
        or(sql`${roleGrants.validUntil} is null`, sql`${roleGrants.validUntil} > now()`),
      )).for('update');
      if (managers.length <= 1) {
        throw new DomainError(409, 'LAST_ACTIVE_MANAGER', '该人员是项目唯一在职负责人，请先交接项目管理员后再停用');
      }
    }
  }

  private async assertNoActiveProjectWork(tx: Transaction, tenantId: string, projectId: string, personId: string): Promise<void> {
    const workEpoch = this.currentWorkEpoch(tx);
    const [assigned] = await tx.select({ total: sql<number>`count(*)` }).from(issues).where(and(
        eq(issues.tenantId, tenantId),
        eq(issues.projectId, projectId),
        eq(issues.assigneeId, personId),
        sql`${issues.status} not in ('done', 'cancelled')`,
      ));
    const [pending] = await tx.select({ total: sql<number>`count(*)` }).from(proposals).where(and(
        eq(proposals.tenantId, tenantId),
        eq(proposals.projectId, projectId),
        eq(proposals.status, 'pending'),
        eq(proposals.workEpoch, workEpoch),
        sql`${proposals.content}->>'personId' = ${personId}`,
      ));
    const [activeRuns] = await tx.select({ total: sql<number>`count(*)` }).from(runs).where(and(
        eq(runs.tenantId, tenantId),
        sql`${runs.target} @> ${
          JSON.stringify({ owner: 'work', type: 'project', id: projectId, contractVersion: 1 })
        }::jsonb`,
        eq(runs.actorId, personId),
        sql`${runs.status} in ('queued', 'running')`,
      ));
    const assignedCount = Number(assigned?.total ?? 0);
    const pendingCount = Number(pending?.total ?? 0);
    const activeRunCount = Number(activeRuns?.total ?? 0);
    if (assignedCount || pendingCount || activeRunCount) {
      throw new DomainError(
        409,
        'MEMBER_HAS_ACTIVE_WORK',
        `该成员仍有 ${assignedCount} 项未完成任务、${pendingCount} 条待处理提案和 ${activeRunCount} 个运行中的 Agent 任务；当前版本不支持交接，请先处理后再移除`,
      );
    }
  }

  private async countOutstandingIssues(db: Executor, tenantId: string, personId: string): Promise<number> {
    const [result] = await db.select({ total: sql<number>`count(*)` }).from(issues).where(and(
      eq(issues.tenantId, tenantId),
      eq(issues.assigneeId, personId),
      sql`${issues.status} not in ('done', 'cancelled')`,
    ));
    return Number(result?.total ?? 0);
  }

  async getWorkCalendar(actor: Actor): Promise<WorkCalendarView> {
    const db = moduleReadDatabase(this.runtime);
    await this.activePerson(actor, db);
    const [tenant] = await db.select({ defaultWeeklyHours: tenants.defaultWeeklyHours }).from(tenants).where(eq(tenants.id, actor.tenantId));
    return { defaultWeeklyHours: tenant?.defaultWeeklyHours ?? 40 };
  }

  async updateWorkCalendar(actor: Actor, input: WorkCalendarInput): Promise<WorkCalendarView> {
    const parsed = workCalendarInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'identity', 'identity.update_work_calendar', async tx => {
      await this.requireAdmin(actor, tx);
      await tx.update(tenants).set({ defaultWeeklyHours: parsed.defaultWeeklyHours }).where(eq(tenants.id, actor.tenantId));
      await this.audit(tx, actor, 'work_calendar.updated', actor.tenantId, parsed);
      return parsed;
    });
  }

  /** Renames the site for everyone, signed in or not; null brings back the default name. */
  async updateSite(actor: Actor, input: SiteSettingsInput): Promise<SiteView> {
    const parsed = siteSettingsInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'identity', 'identity.update_site', async tx => {
      await this.requireAdmin(actor, tx);
      await tx.update(tenants).set({ siteName: parsed.siteName }).where(eq(tenants.id, actor.tenantId));
      await this.audit(tx, actor, 'site.updated', actor.tenantId, parsed);
      return siteView(parsed.siteName);
    });
  }

  listCodeAccounts(actor: Actor, personId: string): Promise<CodeAccountView[]> {
    return this.codeAccountAccess(actor, personId, moduleReadDatabase(this.runtime))
      .then(() => this.codeAccounts.list(actor.tenantId, personId));
  }

  addCodeAccount(actor: Actor, personId: string, input: CodeAccountInput): Promise<CodeAccountView> {
    return this.codeAccounts.add(actor, personId, input, tx => this.codeAccountAccess(actor, personId, tx));
  }

  removeCodeAccount(actor: Actor, personId: string, accountId: string): Promise<void> {
    return this.codeAccounts.remove(actor, personId, accountId, tx => this.codeAccountAccess(actor, personId, tx));
  }

  /** People manage their own code accounts; organization admins manage anyone's. */
  private async codeAccountAccess(actor: Actor, personId: string, db: Executor): Promise<void> {
    if (personId === actor.personId) {
      await this.activePerson(actor, db);
      return;
    }
    await this.requireAdmin(actor, db);
  }

  /** Department tree synced from Feishu, including departments that have left the authorized scope. */
  async listDepartments(actor: Actor): Promise<DepartmentView[]> {
    const db = moduleReadDatabase(this.runtime);
    await this.requireAdmin(actor, db);
    const rows = await db.select().from(departments).where(eq(departments.tenantId, actor.tenantId))
      .orderBy(asc(departments.sortOrder), asc(departments.name), asc(departments.id));
    const counts = await db.select({ departmentId: people.departmentId, total: sql<number>`count(*)` }).from(people)
      .where(and(eq(people.tenantId, actor.tenantId), eq(people.active, true)))
      .groupBy(people.departmentId);
    const memberCount = new Map(counts.map(row => [row.departmentId, Number(row.total)]));
    const leaderIds = [...new Set(rows.flatMap(row => row.leaderId ? [row.leaderId] : []))];
    const leaders = leaderIds.length === 0 ? [] : await db.select({ id: people.id, name: people.name }).from(people)
      .where(and(eq(people.tenantId, actor.tenantId), inArray(people.id, leaderIds)));
    const leaderNames = new Map(leaders.map(leader => [leader.id, leader.name]));
    return rows.map(row => ({
      id: row.id,
      name: row.name,
      parentId: row.parentId,
      leaderId: row.leaderId,
      leaderName: row.leaderId ? leaderNames.get(row.leaderId) ?? null : null,
      memberCount: memberCount.get(row.id) ?? 0,
      active: row.active,
    }));
  }

  private async reportingNames(
    db: Executor,
    tenantId: string,
    rows: Array<Pick<PersonRecord, 'departmentId' | 'managerId' | 'positionId' | 'gradeId'>>,
  ): Promise<ReportingNames> {
    const ids = (pick: (row: (typeof rows)[number]) => string | null) => [...new Set(rows.flatMap(row => pick(row) ?? []))];
    const departmentIds = ids(row => row.departmentId);
    const managerIds = ids(row => row.managerId);
    const positionIds = ids(row => row.positionId);
    const gradeIds = ids(row => row.gradeId);
    const [departmentRows, managerRows, positionRows, gradeRows] = await Promise.all([
      departmentIds.length === 0 ? [] : db.select({ id: departments.id, name: departments.name }).from(departments)
        .where(and(eq(departments.tenantId, tenantId), inArray(departments.id, departmentIds))),
      managerIds.length === 0 ? [] : db.select({ id: people.id, name: people.name }).from(people)
        .where(and(eq(people.tenantId, tenantId), inArray(people.id, managerIds))),
      positionIds.length === 0 ? [] : db.select({ id: positions.id, name: positions.name }).from(positions)
        .where(and(eq(positions.tenantId, tenantId), inArray(positions.id, positionIds))),
      gradeIds.length === 0 ? [] : db.select({ id: grades.id, name: grades.name }).from(grades)
        .where(and(eq(grades.tenantId, tenantId), inArray(grades.id, gradeIds))),
    ]);
    return {
      departments: new Map(departmentRows.map(row => [row.id, row.name])),
      people: new Map(managerRows.map(row => [row.id, row.name])),
      positions: new Map(positionRows.map(row => [row.id, row.name])),
      grades: new Map(gradeRows.map(row => [row.id, row.name])),
    };
  }

  private async teamViews(db: Executor, tenantId: string, rows: Array<typeof teams.$inferSelect>): Promise<TeamView[]> {
    const names = await this.reportingNames(db, tenantId, rows.map(row => ({
      departmentId: row.departmentId, managerId: row.leaderId, positionId: null, gradeId: null,
    })));
    return rows.map(row => toTeamView(row, names));
  }

  /** A newly chosen team lead must be active, and a newly chosen department must still be in the directory. */
  private async assertTeamPlacement(tx: Transaction, tenantId: string, leaderId: string | null, departmentId: string | null): Promise<void> {
    if (leaderId) {
      const [leader] = await tx.select({ active: people.active }).from(people).where(and(eq(people.tenantId, tenantId), eq(people.id, leaderId)));
      if (!leader?.active) throw new DomainError(400, 'INVALID_TEAM_LEADER', '团队负责人必须是在职人员');
    }
    if (departmentId) {
      const [department] = await tx.select({ active: departments.active }).from(departments)
        .where(and(eq(departments.tenantId, tenantId), eq(departments.id, departmentId)));
      if (!department?.active) throw new DomainError(400, 'INVALID_TEAM_DEPARTMENT', '所属部门不存在或已不在通讯录范围内');
    }
  }

  /** Positions the organization staffs, in display order. Every active person may read them. */
  async listPositions(actor: Actor): Promise<PositionView[]> {
    const db = moduleReadDatabase(this.runtime);
    await this.activePerson(actor, db);
    const [rows, counts] = await Promise.all([
      db.select().from(positions).where(eq(positions.tenantId, actor.tenantId)).orderBy(asc(positions.sortOrder), asc(positions.name)),
      this.catalogCounts(db, actor.tenantId, people.positionId),
    ]);
    return rows.map(row => toPositionView(row, counts.get(row.id) ?? 0));
  }

  async createPosition(actor: Actor, input: PositionInput): Promise<PositionView> {
    const parsed = positionInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'identity', 'identity.create_position', async tx => {
      await this.requireAdmin(actor, tx);
      const [row] = await tx.insert(positions).values({ tenantId: actor.tenantId, ...parsed })
        .onConflictDoNothing({ target: [positions.tenantId, positions.name] }).returning();
      if (!row) throw new DomainError(409, 'POSITION_NAME_TAKEN', `已存在名为“${parsed.name}”的岗位`);
      await this.audit(tx, actor, 'position.created', row.id, { name: row.name });
      return toPositionView(row, 0);
    });
  }

  async updatePosition(actor: Actor, positionId: string, input: PositionUpdateInput): Promise<PositionView> {
    const { version, ...parsed } = positionUpdateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'identity', 'identity.update_position', async tx => {
      await this.requireAdmin(actor, tx);
      const [taken] = await tx.select({ id: positions.id }).from(positions)
        .where(and(eq(positions.tenantId, actor.tenantId), eq(positions.name, parsed.name), not(eq(positions.id, positionId))));
      if (taken) throw new DomainError(409, 'POSITION_NAME_TAKEN', `已存在名为“${parsed.name}”的岗位`);
      const [row] = await tx.update(positions).set({ ...parsed, rowVersion: sql`${positions.rowVersion} + 1` }).where(and(
        eq(positions.tenantId, actor.tenantId), eq(positions.id, positionId), eq(positions.rowVersion, version),
      )).returning();
      if (!row) throw await this.catalogMissOrConflict(tx, actor.tenantId, positions, positionId, '岗位');
      await this.audit(tx, actor, 'position.updated', row.id, { version, archived: row.archived });
      return toPositionView(row, (await this.catalogCounts(tx, actor.tenantId, people.positionId)).get(row.id) ?? 0);
    });
  }

  /** Grades from most to least senior. Every active person may read them. */
  async listGrades(actor: Actor): Promise<GradeView[]> {
    const db = moduleReadDatabase(this.runtime);
    await this.activePerson(actor, db);
    const [rows, counts] = await Promise.all([
      db.select().from(grades).where(eq(grades.tenantId, actor.tenantId)).orderBy(desc(grades.rank)),
      this.catalogCounts(db, actor.tenantId, people.gradeId),
    ]);
    return rows.map(row => toGradeView(row, counts.get(row.id) ?? 0));
  }

  async createGrade(actor: Actor, input: GradeInput): Promise<GradeView> {
    const parsed = gradeInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'identity', 'identity.create_grade', async tx => {
      await this.requireAdmin(actor, tx);
      await this.assertGradeUnique(tx, actor.tenantId, parsed, null);
      const [row] = await tx.insert(grades).values({ tenantId: actor.tenantId, ...parsed }).returning();
      await this.audit(tx, actor, 'grade.created', row!.id, { name: row!.name, rank: row!.rank });
      return toGradeView(row!, 0);
    });
  }

  async updateGrade(actor: Actor, gradeId: string, input: GradeUpdateInput): Promise<GradeView> {
    const { version, ...parsed } = gradeUpdateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'identity', 'identity.update_grade', async tx => {
      await this.requireAdmin(actor, tx);
      await this.assertGradeUnique(tx, actor.tenantId, parsed, gradeId);
      const [row] = await tx.update(grades).set({ ...parsed, rowVersion: sql`${grades.rowVersion} + 1` }).where(and(
        eq(grades.tenantId, actor.tenantId), eq(grades.id, gradeId), eq(grades.rowVersion, version),
      )).returning();
      if (!row) throw await this.catalogMissOrConflict(tx, actor.tenantId, grades, gradeId, '职级');
      await this.audit(tx, actor, 'grade.updated', row.id, { version, archived: row.archived });
      return toGradeView(row, (await this.catalogCounts(tx, actor.tenantId, people.gradeId)).get(row.id) ?? 0);
    });
  }

  private async assertGradeUnique(tx: Transaction, tenantId: string, input: { name: string; rank: number }, gradeId: string | null): Promise<void> {
    const clashes = await tx.select({ name: grades.name, rank: grades.rank }).from(grades).where(and(
      eq(grades.tenantId, tenantId),
      or(eq(grades.name, input.name), eq(grades.rank, input.rank)),
      gradeId ? not(eq(grades.id, gradeId)) : undefined,
    ));
    if (clashes.some(row => row.name === input.name)) throw new DomainError(409, 'GRADE_NAME_TAKEN', `已存在名为“${input.name}”的职级`);
    if (clashes.length > 0) throw new DomainError(409, 'GRADE_RANK_TAKEN', `序位 ${input.rank} 已被职级“${clashes[0]!.name}”使用`);
  }

  private async catalogCounts(db: Executor, tenantId: string, column: typeof people.positionId | typeof people.gradeId): Promise<Map<string, number>> {
    const rows = await db.select({ id: column, total: sql<number>`count(*)` }).from(people)
      .where(and(eq(people.tenantId, tenantId), eq(people.active, true)))
      .groupBy(column);
    return new Map(rows.flatMap(row => row.id ? [[row.id, Number(row.total)] as const] : []));
  }

  private async catalogMissOrConflict(
    tx: Transaction,
    tenantId: string,
    table: typeof positions | typeof grades,
    id: string,
    label: string,
  ): Promise<DomainError> {
    const [exists] = await tx.select({ id: table.id }).from(table).where(and(eq(table.tenantId, tenantId), eq(table.id, id)));
    return exists
      ? new DomainError(409, 'CATALOG_VERSION_CONFLICT', `${label}已被其他操作更新，请刷新后重试`)
      : new DomainError(404, 'CATALOG_ENTRY_NOT_FOUND', `${label}不存在`);
  }

  /** A newly chosen position or grade must exist and not be archived. */
  private async assertCatalogChoice(tx: Transaction, tenantId: string, table: typeof positions | typeof grades, id: string, label: string): Promise<void> {
    const [row] = await tx.select({ archived: table.archived }).from(table).where(and(eq(table.tenantId, tenantId), eq(table.id, id)));
    if (!row) throw new DomainError(400, 'CATALOG_ENTRY_NOT_FOUND', `${label}不存在`);
    if (row.archived) throw new DomainError(400, 'CATALOG_ENTRY_ARCHIVED', `该${label}已停用，不能再选用`);
  }

  /** A hand-picked manager must be an active colleague who does not already report to this person. */
  private async assertManagerChoice(tx: Transaction, tenantId: string, personId: string, managerId: string | null): Promise<string | null> {
    if (managerId === null) return null;
    if (managerId === personId) throw new DomainError(400, 'INVALID_MANAGER', '不能把本人设为直属上级');
    const [manager] = await tx.select({ active: people.active }).from(people)
      .where(and(eq(people.tenantId, tenantId), eq(people.id, managerId)));
    if (!manager?.active) throw new DomainError(400, 'INVALID_MANAGER', '直属上级必须是在职人员');
    let current: string | null = managerId;
    for (let depth = 0; current && depth < MAX_REPORTING_DEPTH; depth += 1) {
      const [row] = await tx.select({ managerId: people.managerId }).from(people)
        .where(and(eq(people.tenantId, tenantId), eq(people.id, current)));
      current = row?.managerId ?? null;
      if (current === personId) throw new DomainError(409, 'MANAGER_CYCLE', '该人员已直接或间接向此人汇报，不能互为上级');
    }
    return managerId;
  }

  private async openIdForPerson(db: Executor, tenantId: string, personId: string): Promise<string | null> {
    const [identity] = await db.select({ openId: externalIdentities.openId }).from(externalIdentities).where(and(
      eq(externalIdentities.tenantId, tenantId),
      eq(externalIdentities.personId, personId),
    )).orderBy(asc(externalIdentities.id)).limit(1);
    return identity?.openId ?? null;
  }

  private currentWorkEpoch(tx: Transaction): number {
    const binding = captureModuleInvocationSource(this.runtime, tx, 'work').bindings.get('work');
    if (!binding || !Number.isSafeInteger(binding.epoch) || binding.epoch <= 0) {
      throw new DomainError(409, 'MODULE_EPOCH_CHANGED', '工作模块当前执行版本不可用；请重新核对后再操作');
    }
    return binding.epoch;
  }


  private async audit(
    tx: Transaction,
    actor: Actor,
    action: string,
    entityId: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    const [event] = await tx.insert(auditEvents).values({
      tenantId: actor.tenantId,
      actorId: actor.personId,
      action,
      entityId,
      details,
    }).returning({ id: auditEvents.id });
    if (action !== 'project.updated' && action !== 'project.archived') return;
    const movedSubtree = details.previousParentId !== details.parentId;
    const tracked = await tx.select({ id: issues.id }).from(issues).where(and(
      eq(issues.tenantId, actor.tenantId),
      movedSubtree ? sql`${issues.projectId} in (
        with recursive subtree as (
          select id from projects where tenant_id = ${actor.tenantId} and id = ${entityId}
          union
          select child.id from projects child join subtree parent on child.parent_id = parent.id
          where child.tenant_id = ${actor.tenantId}
        ) select id from subtree
      )` : eq(issues.projectId, entityId),
      sql`(exists (select 1 from ${baselineItems}
        where ${baselineItems.tenantId} = ${issues.tenantId} and ${baselineItems.issueId} = ${issues.id})
        or exists (select 1 from ${planBaselines}
        where ${planBaselines.tenantId} = ${issues.tenantId}
        and ${planBaselines.projects} @> jsonb_build_array(jsonb_build_object('id', ${issues.projectId}::text))))`,
    )).orderBy(asc(issues.id));
    for (const issue of tracked) {
      const changeDetails = { ...details, projectId: entityId, sourceProjectEventId: event!.id };
      const [source] = await tx.insert(auditEvents).values({
        tenantId: actor.tenantId, actorId: actor.personId, action: 'issue.project_changed',
        entityId: issue.id, details: changeDetails,
      }).returning({ id: auditEvents.id });
      await recordPlanChange(tx, actor, 'issue.project_changed', issue.id, changeDetails, source!.id);
    }
  }
}
