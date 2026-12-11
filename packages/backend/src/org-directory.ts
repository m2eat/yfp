import {
  directoryPeopleQuerySchema,
  type Actor,
  type DirectoryPeopleQuery,
  type PersonProfileView,
  type ReportingChainView,
  type SkillLevel,
} from '@yfp/contracts';
import { departments, grades, memberships, people, positions, roleGrants, type Runtime } from '@yfp/database';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DomainError } from './errors.js';
import { hasOrganizationAdmin } from './grants.js';
import { moduleReadDatabase } from './tenant-transaction.js';
import type { WorkService } from './work.js';
import type { AccessService } from './access.js';
import { currentMembershipGrant } from './work-memberships.js';

/** Unlisted skill levels count as proficient. */
const DEFAULT_SKILL_LEVEL: SkillLevel = 2;
const MAX_REPORTING_DEPTH = 64;
const MAX_VISIBLE = 2000;

const manager = alias(people, 'manager');

/**
 * Organization profiles (department, position, grade, manager, skills) of the colleagues a person may see:
 * themselves, their whole reporting line up and down, members of projects they can see and, for department heads,
 * their departments. Organization admins and holders of `directory.read_all` see everyone. Nothing here widens
 * access to project content.
 */
export class OrganizationDirectoryService {
  constructor(private readonly runtime: Runtime, private readonly work: WorkService, private readonly access: AccessService | null = null) {}

  async listPeople(actor: Actor, input: DirectoryPeopleQuery = {}): Promise<PersonProfileView[]> {
    const parsed = directoryPeopleQuerySchema.parse(input);
    const visible = await this.visibleIds(actor);
    const profiles = await this.profiles(actor.tenantId, visible);
    const query = parsed.query?.toLocaleLowerCase();
    const position = parsed.position?.toLocaleLowerCase();
    const department = parsed.department?.toLocaleLowerCase();
    const skill = parsed.skill?.toLocaleLowerCase();
    return profiles
      .filter(profile => parsed.includeInactive || profile.active)
      .filter(profile => !query || profile.name.toLocaleLowerCase().includes(query) || profile.jobTitle.toLocaleLowerCase().includes(query))
      .filter(profile => !position || (profile.positionName?.toLocaleLowerCase().includes(position) ?? false))
      .filter(profile => !department || (profile.departmentName?.toLocaleLowerCase().includes(department) ?? false))
      .filter(profile => !skill || skillLevel(profile, skill) >= (parsed.minSkillLevel ?? 1))
      .slice(0, parsed.limit ?? 50);
  }

  async profile(actor: Actor, personId: string): Promise<PersonProfileView> {
    const visible = await this.visibleIds(actor);
    if (visible !== 'all' && !visible.has(personId)) throw notVisible();
    const [profile] = await this.profiles(actor.tenantId, new Set([personId]));
    if (!profile) throw notVisible();
    return profile;
  }

  async reportingChain(actor: Actor, personId: string): Promise<ReportingChainView> {
    const visible = await this.visibleIds(actor);
    if (visible !== 'all' && !visible.has(personId)) throw notVisible();
    const db = moduleReadDatabase(this.runtime);
    const chain: string[] = [];
    let current: string | null = personId;
    for (let depth = 0; current && depth < MAX_REPORTING_DEPTH; depth += 1) {
      const [row] = await db.select({ managerId: people.managerId }).from(people)
        .where(and(eq(people.tenantId, actor.tenantId), eq(people.id, current)));
      current = row?.managerId ?? null;
      if (!current || current === personId || chain.includes(current)) break;
      if (visible !== 'all' && !visible.has(current)) break;
      chain.push(current);
    }
    const reportRows = await db.select({ id: people.id }).from(people)
      .where(and(eq(people.tenantId, actor.tenantId), eq(people.managerId, personId), eq(people.active, true)));
    const reports = reportRows.map(row => row.id).filter(id => visible === 'all' || visible.has(id));
    const profiles = new Map((await this.profiles(actor.tenantId, new Set([personId, ...chain, ...reports]))).map(profile => [profile.id, profile]));
    return {
      person: profiles.get(personId)!,
      managers: chain.flatMap(id => profiles.get(id) ?? []),
      directReports: reports.flatMap(id => profiles.get(id) ?? []).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')),
    };
  }

  /** Everyone for organization admins; otherwise self, the reporting line and co-members of visible projects. */
  private async visibleIds(actor: Actor): Promise<Set<string> | 'all'> {
    const db = moduleReadDatabase(this.runtime);
    const [self] = await db.select({ active: people.active }).from(people)
      .where(and(eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId)));
    if (!self?.active) throw new DomainError(403, 'ACTOR_INACTIVE', '当前身份无效或已停用');
    if (await hasOrganizationAdmin(db, actor)) return 'all';
    if (await this.access?.hasCapability(actor, 'directory.read_all', db)) return 'all';
    const line = await db.execute<{ id: string }>(sql`
      with recursive up(id, depth) as (
        select manager_id, 1 from people where tenant_id = ${actor.tenantId} and id = ${actor.personId} and manager_id is not null
        union
        select p.manager_id, up.depth + 1 from people p join up on p.id = up.id
        where p.tenant_id = ${actor.tenantId} and p.manager_id is not null and up.depth < ${MAX_REPORTING_DEPTH}
      ), down(id, depth) as (
        select id, 1 from people where tenant_id = ${actor.tenantId} and manager_id = ${actor.personId}
        union
        select p.id, down.depth + 1 from people p join down on p.manager_id = down.id
        where p.tenant_id = ${actor.tenantId} and down.depth < ${MAX_REPORTING_DEPTH}
      )
      select id from up union select id from down
    `);
    const ids = new Set<string>([actor.personId, ...line.rows.map(row => row.id)]);
    const ledDepartments = this.access ? await this.access.ledDepartmentIds(actor.tenantId, actor.personId, db) : [];
    if (ledDepartments.length > 0) {
      const members = await db.select({ id: people.id }).from(people)
        .where(and(eq(people.tenantId, actor.tenantId), inArray(people.departmentId, ledDepartments)));
      for (const member of members) ids.add(member.id);
    }
    const projectIds = (await this.work.listProjects(actor)).map(project => project.id);
    if (projectIds.length > 0) {
      const members = await db.select({ personId: memberships.personId }).from(memberships)
        .innerJoin(roleGrants, currentMembershipGrant(actor.tenantId))
        .where(and(eq(memberships.tenantId, actor.tenantId), inArray(memberships.projectId, projectIds)));
      for (const member of members) ids.add(member.personId);
    }
    return ids;
  }

  private async profiles(tenantId: string, ids: Set<string> | 'all'): Promise<PersonProfileView[]> {
    if (ids !== 'all' && ids.size === 0) return [];
    const rows = await moduleReadDatabase(this.runtime).select({
      person: people,
      departmentName: departments.name,
      positionName: positions.name,
      gradeName: grades.name,
      gradeRank: grades.rank,
      managerName: manager.name,
    }).from(people)
      .leftJoin(departments, and(eq(departments.tenantId, people.tenantId), eq(departments.id, people.departmentId)))
      .leftJoin(positions, and(eq(positions.tenantId, people.tenantId), eq(positions.id, people.positionId)))
      .leftJoin(grades, and(eq(grades.tenantId, people.tenantId), eq(grades.id, people.gradeId)))
      .leftJoin(manager, and(eq(manager.tenantId, people.tenantId), eq(manager.id, people.managerId)))
      .where(and(eq(people.tenantId, tenantId), ids === 'all' ? undefined : inArray(people.id, [...ids])))
      .orderBy(asc(people.name), asc(people.id))
      .limit(MAX_VISIBLE);
    return rows.map(row => ({
      id: row.person.id,
      name: row.person.name,
      jobTitle: row.person.jobTitle,
      active: row.person.active,
      departmentId: row.person.departmentId,
      departmentName: row.departmentName,
      positionId: row.person.positionId,
      positionName: row.positionName,
      gradeId: row.person.gradeId,
      gradeName: row.gradeName,
      gradeRank: row.gradeRank,
      managerId: row.person.managerId,
      managerName: row.managerName,
      skills: row.person.skills,
      skillLevels: row.person.skillLevels,
    }));
  }
}

function skillLevel(profile: PersonProfileView, skill: string): number {
  const name = profile.skills.find(candidate => candidate.toLocaleLowerCase() === skill);
  if (!name) return 0;
  return profile.skillLevels[name] ?? DEFAULT_SKILL_LEVEL;
}

function notVisible(): DomainError {
  return new DomainError(404, 'PERSON_NOT_VISIBLE', '人员不存在或不在你的可见范围内');
}
