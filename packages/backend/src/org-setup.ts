import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import {
  orgSetupApplyInputSchema,
  orgSetupManifestSchema,
  type Actor,
  type Duty,
  type OrgSetupApplyInput,
  type OrgSetupApplyResultView,
  type OrgSetupEntity,
  type OrgSetupManifest,
  type OrgSetupManifestInput,
  type OrgSetupPlanView,
  type OrgSetupProblemView,
  type OrgSetupProject,
  type OrgSetupStepView,
} from '@yfp/contracts';
import {
  departments, externalIdentities, grades, milestones, people, positions, projectKeyAliases, projectLabels, projectModules, projects, teams,
  type Runtime,
} from '@yfp/database';
import type { AdministrationService } from './administration.js';
import { DomainError } from './errors.js';
import { activeOrganizationAdminCount, hasOrganizationAdmin } from './grants.js';
import { moduleReadDatabase } from './tenant-transaction.js';
import type { WorkService } from './work.js';

/**
 * Organization setup manifests (F1.6a): an organization administrator describes positions, grades, people, teams,
 * projects, members and each project's labels, milestones and modules with natural keys; `plan` compares that with
 * the current organization and `apply` carries out the plan through the existing services, so every rule, check and
 * audit record those services keep still applies. Only creates and changes: whatever the manifest leaves out stays.
 *
 * Apply re-plans and refuses when the plan no longer matches the one reviewed (`planHash`). Steps run one by one, each
 * in its own transaction; the first failure stops the run and is reported with how far it got. Because the manifest
 * describes a wanted state, running plan and apply again after fixing the cause picks up where it stopped.
 */

type PersonRow = typeof people.$inferSelect;
type MemberState = { role: 'manager' | 'member'; duties: Duty[]; responsibleModules: string; acceptingWork: boolean; includeDescendants: boolean };

/** One planned change and how to carry it out; `basis` is the row version it was planned against. */
type Step = { view: OrgSetupStepView; basis: number | null; run(): Promise<void> };

const DIRECTORY = 'directory';
const NEW = 'new:';

const ENTITY_LABELS: Record<OrgSetupEntity, string> = {
  position: '岗位', grade: '职级', person: '人员', team: '团队', project: '项目', member: '成员',
  label: '标签', label_settings: '标签设置', milestone: '里程碑', module: '模块',
};

export class OrgSetupService {
  constructor(
    private readonly runtime: Runtime,
    private readonly administration: AdministrationService,
    private readonly work: WorkService,
  ) {}

  /** Whether the person may use organization setup: an active organization administrator. */
  async available(actor: Actor): Promise<boolean> {
    return hasOrganizationAdmin(moduleReadDatabase(this.runtime), actor);
  }

  /** The current organization as a manifest; project labels, milestones and modules only for projects the person can open. */
  async export(actor: Actor): Promise<OrgSetupManifest> {
    await this.requireAdmin(actor);
    const db = moduleReadDatabase(this.runtime);
    const state = await this.load(actor);
    const personRef = (id: string | null): string | null => {
      if (!id) return null;
      const person = state.peopleById.get(id);
      if (!person) return null;
      return (state.peopleByName.get(person.name)?.length ?? 0) === 1 ? person.name : state.openIds.get(id) ?? person.name;
    };
    // Archived catalog entries and departments that left the directory are left out, so the manifest plans clean.
    const positionName = new Map(state.positions.filter(row => !row.archived).map(row => [row.id, row.name]));
    const gradeName = new Map(state.grades.filter(row => !row.archived).map(row => [row.id, row.name]));
    const optional = <T>(id: string | null, names: Map<string, T>): T | null | undefined => id === null ? null : names.get(id);
    const departmentName = new Map(state.departments.map(row => [row.id, row.name]));
    const teamName = new Map(state.teams.map(row => [row.id, row.name]));
    const projectKey = new Map(state.projects.map(row => [row.id, row.key]));
    const manifest: OrgSetupManifest = {
      positions: state.positions.filter(row => !row.archived).map(row => ({
        name: row.name, description: row.description, defaultDuties: row.defaultDuties, skills: row.skills, sortOrder: row.sortOrder,
      })),
      grades: state.grades.filter(row => !row.archived).map(row => ({ name: row.name, rank: row.rank, description: row.description })),
      people: [...state.peopleById.values()].filter(row => row.active).map(row => ({
        person: personRef(row.id)!,
        name: row.name, jobTitle: row.jobTitle, skills: row.skills, responsibilities: row.responsibilities,
        position: optional(row.positionId, positionName),
        grade: optional(row.gradeId, gradeName),
        manager: row.managerSource === 'directory' ? DIRECTORY : personRef(row.managerId),
        weeklyHours: row.weeklyHours,
      })),
      teams: state.teams.map(row => ({
        name: row.name, leader: personRef(row.leaderId), department: optional(row.departmentId, departmentName),
      })),
      projects: [],
    };
    for (const project of orderedByParent(state.projects.filter(row => !row.archived))) {
      const members = await this.administration.listMembers(actor, project.id);
      const entry: OrgSetupProject = {
        key: project.key, name: project.name, description: project.description,
        team: teamName.get(project.teamId)!, parent: project.parentId ? projectKey.get(project.parentId) ?? null : null,
        status: project.status, lead: personRef(project.leadId), startDate: project.startDate, endDate: project.endDate, goal: project.goal,
        members: members.map(member => ({
          person: personRef(member.id)!, role: member.role, duties: member.duties, responsibleModules: member.responsibleModules,
          acceptingWork: member.acceptingWork, includeDescendants: member.includeDescendants,
        })),
      };
      if (await this.canOpen(actor, project.id)) {
        const [labelRows, milestoneRows, moduleRows] = await Promise.all([
          db.select().from(projectLabels).where(and(eq(projectLabels.tenantId, actor.tenantId), eq(projectLabels.projectId, project.id), eq(projectLabels.archived, false))),
          db.select().from(milestones).where(and(eq(milestones.tenantId, actor.tenantId), eq(milestones.projectId, project.id), eq(milestones.status, 'open'))),
          db.select().from(projectModules).where(and(eq(projectModules.tenantId, actor.tenantId), eq(projectModules.projectId, project.id), eq(projectModules.archived, false))),
        ]);
        entry.freeLabels = project.freeLabels;
        entry.labels = labelRows.sort(byName).map(row => ({ name: row.name, color: row.color, description: row.description, group: row.groupName }));
        entry.milestones = milestoneRows.sort((left, right) => left.dueDate.localeCompare(right.dueDate) || byName(left, right))
          .map(row => ({ name: row.name, dueDate: row.dueDate, description: row.description }));
        entry.modules = moduleRows.sort(byName).map(row => ({
          name: row.name, description: row.description, owner: personRef(row.ownerId), reviewer: personRef(row.reviewerId), repoPaths: row.repoPaths,
        }));
      }
      manifest.projects!.push(entry);
    }
    return manifest;
  }

  /** What applying the manifest would change, with every problem that would stop it. */
  async plan(actor: Actor, rawManifest: OrgSetupManifestInput): Promise<OrgSetupPlanView> {
    await this.requireAdmin(actor);
    const { view } = await this.build(actor, orgSetupManifestSchema.parse(rawManifest));
    return view;
  }

  /** Applies the reviewed plan; refused when it has problems or no longer matches `planHash`. */
  async apply(actor: Actor, rawInput: OrgSetupApplyInput): Promise<OrgSetupApplyResultView> {
    const input = orgSetupApplyInputSchema.parse(rawInput);
    await this.requireAdmin(actor);
    const { view, steps } = await this.build(actor, input.manifest);
    if (view.problems.length > 0) {
      throw new DomainError(400, 'ORG_SETUP_INVALID', `清单有 ${view.problems.length} 个问题，不能执行：${view.problems.slice(0, 3).map(problem => `${problem.path} ${problem.message}`).join('；')}`, { problems: view.problems });
    }
    if (view.planHash !== input.planHash) {
      throw new DomainError(409, 'ORG_SETUP_PLAN_STALE', '组织现状或清单已与审阅的计划不同，请重新生成计划并确认后再执行');
    }
    let done = 0;
    for (const step of steps) {
      try {
        await step.run();
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        return {
          status: 'partial', done, total: steps.length, failed: { step: step.view, code: error.code, message: error.message },
          summary: `完成 ${done}/${steps.length} 步后停止：${describeStep(step.view)}失败（${error.message}）。修正后重新生成计划并执行即可继续。`,
        };
      }
      done += 1;
    }
    return { status: 'applied', done, total: steps.length, failed: null, summary: steps.length === 0 ? '组织已与清单一致，无需变更。' : `已执行 ${done} 步：${countsText(view.counts)}。` };
  }

  private async requireAdmin(actor: Actor): Promise<void> {
    if (!await this.available(actor)) throw new DomainError(403, 'ORG_ADMIN_REQUIRED', '组织初始化清单仅限组织管理员使用');
  }

  private async canOpen(actor: Actor, projectId: string, manager = false): Promise<boolean> {
    try {
      await this.work.requireProject(actor, projectId, manager);
      return true;
    } catch (error) {
      if (error instanceof DomainError && error.status < 500) return false;
      throw error;
    }
  }

  private async load(actor: Actor) {
    const db = moduleReadDatabase(this.runtime);
    const tenant = actor.tenantId;
    const [positionRows, gradeRows, departmentRows, teamRows, personRows, identityRows, projectRows, aliasRows] = await Promise.all([
      db.select().from(positions).where(eq(positions.tenantId, tenant)),
      db.select().from(grades).where(eq(grades.tenantId, tenant)),
      db.select().from(departments).where(and(eq(departments.tenantId, tenant), eq(departments.active, true))),
      db.select().from(teams).where(eq(teams.tenantId, tenant)),
      db.select().from(people).where(eq(people.tenantId, tenant)),
      db.select({ personId: externalIdentities.personId, openId: externalIdentities.openId }).from(externalIdentities).where(eq(externalIdentities.tenantId, tenant)),
      db.select().from(projects).where(eq(projects.tenantId, tenant)),
      db.select().from(projectKeyAliases).where(eq(projectKeyAliases.tenantId, tenant)),
    ]);
    const peopleByName = new Map<string, PersonRow[]>();
    for (const row of personRows) peopleByName.set(row.name, [...peopleByName.get(row.name) ?? [], row]);
    const openIds = new Map<string, string>();
    for (const row of identityRows) if (!openIds.has(row.personId)) openIds.set(row.personId, row.openId);
    return {
      positions: positionRows, grades: gradeRows, departments: departmentRows, teams: teamRows.sort(byName),
      peopleById: new Map(personRows.sort(byName).map(row => [row.id, row])), peopleByName, openIds,
      personByOpenId: new Map(identityRows.map(row => [row.openId, row.personId])),
      projects: projectRows, aliases: aliasRows,
    };
  }

  /**
   * Plans the manifest against the current organization. Ids of things the plan creates are placeholders until their
   * step runs and records the real id, so later steps resolve their references when they run, not when planned.
   */
  private async build(actor: Actor, manifest: OrgSetupManifest): Promise<{ view: OrgSetupPlanView; steps: Step[] }> {
    const state = await this.load(actor);
    const db = moduleReadDatabase(this.runtime);
    const steps: Step[] = [];
    const problems: OrgSetupProblemView[] = [];
    let unchanged = 0;
    const ids = new Map<string, string>();
    /** The real id of something that exists or a placeholder's id once its creating step has run. */
    const real = (id: string): string => {
      if (!id.startsWith(NEW)) return id;
      const created = ids.get(id);
      if (!created) throw new DomainError(409, 'ORG_SETUP_ORDER', `引用的对象尚未创建：${id.slice(NEW.length)}`);
      return created;
    };
    const realOrNull = (id: string | null) => id === null ? null : real(id);
    const step = (
      view: Omit<OrgSetupStepView, 'project'> & { project?: string | null }, basis: number | null, run: () => Promise<void>,
    ) => steps.push({ view: { project: null, ...view }, basis, run });

    // Positions and grades.
    const positionByName = new Map(state.positions.map(row => [row.name, row.id]));
    const archivedPositions = new Set(state.positions.filter(row => row.archived).map(row => row.name));
    seenTwice(manifest.positions ?? [], row => row.name, 'positions', problems);
    for (const [index, entry] of (manifest.positions ?? []).entries()) {
      const current = state.positions.find(row => row.name === entry.name);
      if (!current) {
        const id = `${NEW}position:${entry.name}`;
        positionByName.set(entry.name, id);
        step({ action: 'create', entity: 'position', key: entry.name, changes: created(entry) }, null, async () => {
          const view = await this.administration.createPosition(actor, {
            name: entry.name, description: entry.description ?? '', defaultDuties: entry.defaultDuties ?? [], skills: entry.skills ?? [], sortOrder: entry.sortOrder ?? index,
          });
          ids.set(id, view.id);
        });
        continue;
      }
      archivedPositions.delete(entry.name);
      const changes = diff(current, { description: entry.description, defaultDuties: entry.defaultDuties, skills: entry.skills, sortOrder: entry.sortOrder, archived: false });
      if (changes.length === 0) { unchanged += 1; continue; }
      step({ action: 'update', entity: 'position', key: entry.name, changes }, current.rowVersion, async () => {
        const [row] = await db.select().from(positions).where(and(eq(positions.tenantId, actor.tenantId), eq(positions.id, current.id)));
        await this.administration.updatePosition(actor, current.id, {
          version: row!.rowVersion, name: row!.name, archived: false,
          description: entry.description ?? row!.description, defaultDuties: entry.defaultDuties ?? row!.defaultDuties,
          skills: entry.skills ?? row!.skills, sortOrder: entry.sortOrder ?? row!.sortOrder,
        });
      });
    }
    const gradeByName = new Map(state.grades.map(row => [row.name, row.id]));
    const archivedGrades = new Set(state.grades.filter(row => row.archived).map(row => row.name));
    seenTwice(manifest.grades ?? [], row => row.name, 'grades', problems);
    seenTwice(manifest.grades ?? [], row => String(row.rank), 'grades', problems, '级别序号');
    for (const [index, entry] of (manifest.grades ?? []).entries()) {
      const current = state.grades.find(row => row.name === entry.name);
      const clash = state.grades.find(row => row.rank === entry.rank && row.name !== entry.name);
      if (clash && !(manifest.grades ?? []).some(other => other.name === clash.name && other.rank !== clash.rank)) {
        problems.push({ path: `grades[${index}].rank`, message: `级别序号 ${entry.rank} 已被职级“${clash.name}”使用` });
      }
      if (!current) {
        const id = `${NEW}grade:${entry.name}`;
        gradeByName.set(entry.name, id);
        step({ action: 'create', entity: 'grade', key: entry.name, changes: created(entry) }, null, async () => {
          const view = await this.administration.createGrade(actor, { name: entry.name, rank: entry.rank, description: entry.description ?? '' });
          ids.set(id, view.id);
        });
        continue;
      }
      archivedGrades.delete(entry.name);
      const changes = diff(current, { rank: entry.rank, description: entry.description, archived: false });
      if (changes.length === 0) { unchanged += 1; continue; }
      step({ action: 'update', entity: 'grade', key: entry.name, changes }, current.rowVersion, async () => {
        const [row] = await db.select().from(grades).where(and(eq(grades.tenantId, actor.tenantId), eq(grades.id, current.id)));
        await this.administration.updateGrade(actor, current.id, {
          version: row!.rowVersion, name: row!.name, rank: entry.rank, description: entry.description ?? row!.description, archived: false,
        });
      });
    }
    const catalog = (map: Map<string, string>, archived: Set<string>, label: string, name: string | null | undefined, path: string): string | null | undefined => {
      if (name === undefined || name === null) return name;
      if (archived.has(name)) { problems.push({ path, message: `${label}“${name}”已停用；在清单中列出它即可恢复` }); return undefined; }
      const id = map.get(name);
      if (!id) problems.push({ path, message: `${label}“${name}”不存在，请在清单中先定义` });
      return id;
    };

    // People: open_id or unique name. Someone new needs an open_id and a name.
    const personByOpenId = new Map(state.personByOpenId);
    const peopleByName = new Map([...state.peopleByName].map(([name, rows]) => [name, rows.map(row => row.id)]));
    const active = new Set([...state.peopleById.values()].filter(row => row.active).map(row => row.id));
    /**
     * The person a reference names. They must be active unless the reference keeps what is there now (`unless`): an
     * exported manifest names inactive people where they still are, and re-planning it must not fail on them.
     */
    const person = (ref: string, path: string, options: { mustBeActive?: boolean; unless?: string | null } = {}): string | undefined => {
      let id: string | undefined;
      if (ref.startsWith('ou_')) id = personByOpenId.get(ref);
      else {
        const matches = peopleByName.get(ref) ?? [];
        if (matches.length > 1) { problems.push({ path, message: `有 ${matches.length} 人叫“${ref}”，请改用 open_id` }); return undefined; }
        id = matches[0];
      }
      if (!id) { problems.push({ path, message: `找不到人员“${ref}”` }); return undefined; }
      if (options.mustBeActive !== false && id !== options.unless && !active.has(id)) { problems.push({ path, message: `人员“${ref}”已停用` }); return undefined; }
      return id;
    };
    seenTwice(manifest.people ?? [], row => row.person, 'people', problems);
    for (const [index, entry] of (manifest.people ?? []).entries()) {
      const path = `people[${index}]`;
      const known = entry.person.startsWith('ou_') ? personByOpenId.get(entry.person) : undefined;
      if (entry.person.startsWith('ou_') && !known) {
        if (!entry.name) { problems.push({ path: `${path}.name`, message: '新人员需要填写 name' }); continue; }
        if (!/^ou_[A-Za-z0-9_-]+$/.test(entry.person)) { problems.push({ path: `${path}.person`, message: 'open_id 格式无效' }); continue; }
        const id = `${NEW}person:${entry.person}`;
        personByOpenId.set(entry.person, id);
        peopleByName.set(entry.name, [...peopleByName.get(entry.name) ?? [], id]);
        active.add(id);
        step({ action: 'create', entity: 'person', key: entry.person, changes: created({ name: entry.name, jobTitle: entry.jobTitle, skills: entry.skills, responsibilities: entry.responsibilities }) }, null, async () => {
          const view = await this.administration.createPerson(actor, {
            openId: entry.person, name: entry.name!, jobTitle: entry.jobTitle ?? '', skills: entry.skills ?? [], responsibilities: entry.responsibilities ?? '', isAdmin: false,
          });
          ids.set(id, view.id);
        });
      }
    }
    // Profile fields (position, grade, manager) run after every new person exists, so managers can be new people too.
    for (const [index, entry] of (manifest.people ?? []).entries()) {
      const path = `people[${index}]`;
      if (entry.person.startsWith('ou_') && !personByOpenId.has(entry.person)) continue; // already reported
      const id = person(entry.person, `${path}.person`, { mustBeActive: false });
      if (!id) continue;
      const isNew = id.startsWith(NEW);
      const current = isNew ? null : state.peopleById.get(id)!;
      const positionId = catalog(positionByName, archivedPositions, '岗位', entry.position, `${path}.position`);
      const gradeId = catalog(gradeByName, archivedGrades, '职级', entry.grade, `${path}.grade`);
      if ((entry.position && positionId === undefined) || (entry.grade && gradeId === undefined)) continue;
      let manager: { mode: 'directory' } | { mode: 'manual'; personId: string | null } | undefined;
      if (entry.manager === DIRECTORY) manager = { mode: 'directory' };
      else if (entry.manager === null) manager = { mode: 'manual', personId: null };
      else if (entry.manager !== undefined) {
        const managerId = person(entry.manager, `${path}.manager`, { unless: id.startsWith(NEW) ? null : state.peopleById.get(id)!.managerId });
        if (!managerId) continue;
        if (managerId === id) { problems.push({ path: `${path}.manager`, message: '不能把本人设为自己的直属上级' }); continue; }
        manager = { mode: 'manual', personId: managerId };
      }
      if (current && !current.active) { problems.push({ path: `${path}.person`, message: `人员“${entry.person}”已停用，清单不修改停用人员` }); continue; }
      const wanted = {
        name: isNew ? undefined : entry.name, jobTitle: isNew ? undefined : entry.jobTitle, skills: isNew ? undefined : entry.skills,
        responsibilities: isNew ? undefined : entry.responsibilities, positionId, gradeId, weeklyHours: entry.weeklyHours,
      };
      const changes = current ? diff(current, wanted) : diff({}, { positionId, gradeId, weeklyHours: entry.weeklyHours });
      if (manager) {
        const before = current?.managerSource === 'directory' ? DIRECTORY : current?.managerId ?? null;
        const after = manager.mode === 'directory' ? DIRECTORY : manager.personId;
        if (!current || before !== after) changes.push({ field: 'manager', from: current ? before : null, to: after });
      }
      if (changes.length === 0) { if (!isNew) unchanged += 1; continue; }
      step({ action: 'update', entity: 'person', key: entry.person, changes: labelled(changes, { positionId: 'position', gradeId: 'grade' }) }, current?.rowVersion ?? null, async () => {
        const personId = real(id);
        const [row] = await db.select().from(people).where(and(eq(people.tenantId, actor.tenantId), eq(people.id, personId)));
        const isAdmin = await hasOrganizationAdmin(db, { tenantId: actor.tenantId, personId });
        await this.administration.updatePerson(actor, personId, {
          version: row!.rowVersion, isAdmin, active: row!.active, acknowledgeOutstanding: false,
          name: wanted.name ?? row!.name, jobTitle: wanted.jobTitle ?? row!.jobTitle, skills: wanted.skills ?? row!.skills,
          responsibilities: wanted.responsibilities ?? row!.responsibilities,
          ...(positionId !== undefined ? { positionId: realOrNull(positionId) } : {}),
          ...(gradeId !== undefined ? { gradeId: realOrNull(gradeId) } : {}),
          ...(entry.weeklyHours !== undefined ? { weeklyHours: entry.weeklyHours } : {}),
          ...(manager ? { manager: manager.mode === 'directory' ? manager : { mode: 'manual', personId: realOrNull(manager.personId) } } : {}),
        });
      });
    }

    // Teams by name; departments come from the Feishu directory and are only referenced.
    const teamByName = new Map<string, string>();
    const ambiguousTeams = new Set<string>();
    for (const row of state.teams) {
      if (teamByName.has(row.name)) ambiguousTeams.add(row.name);
      teamByName.set(row.name, row.id);
    }
    const department = (name: string | null | undefined, path: string): string | null | undefined => {
      if (name === undefined || name === null) return name;
      const matches = state.departments.filter(row => row.name === name);
      if (matches.length !== 1) { problems.push({ path, message: matches.length === 0 ? `部门“${name}”不在通讯录中` : `有 ${matches.length} 个部门叫“${name}”` }); return undefined; }
      return matches[0]!.id;
    };
    seenTwice(manifest.teams ?? [], row => row.name, 'teams', problems);
    for (const [index, entry] of (manifest.teams ?? []).entries()) {
      const path = `teams[${index}]`;
      if (ambiguousTeams.has(entry.name)) { problems.push({ path: `${path}.name`, message: `有多个团队叫“${entry.name}”，请先在 Web 上改名` }); continue; }
      const current = state.teams.find(row => row.name === entry.name);
      const leaderId = entry.leader === undefined || entry.leader === null ? entry.leader : person(entry.leader, `${path}.leader`, { unless: current?.leaderId });
      const departmentId = department(entry.department, `${path}.department`);
      if ((entry.leader && !leaderId) || (entry.department && !departmentId)) continue;
      if (!current) {
        const id = `${NEW}team:${entry.name}`;
        teamByName.set(entry.name, id);
        step({ action: 'create', entity: 'team', key: entry.name, changes: created({ leader: entry.leader, department: entry.department }) }, null, async () => {
          const view = await this.administration.createTeam(actor, { name: entry.name, leaderId: realOrNull(leaderId ?? null), departmentId: departmentId ?? null });
          ids.set(id, view.id);
        });
        continue;
      }
      const changes = labelled(diff(current, { leaderId, departmentId }), { leaderId: 'leader', departmentId: 'department' });
      if (changes.length === 0) { unchanged += 1; continue; }
      step({ action: 'update', entity: 'team', key: entry.name, changes }, current.rowVersion, async () => {
        const [row] = await db.select().from(teams).where(and(eq(teams.tenantId, actor.tenantId), eq(teams.id, current.id)));
        await this.administration.updateTeam(actor, current.id, {
          version: row!.rowVersion, name: row!.name,
          ...(leaderId !== undefined ? { leaderId: realOrNull(leaderId) } : {}),
          ...(departmentId !== undefined ? { departmentId } : {}),
        });
      });
    }

    // Projects by key, parents before children.
    const projectByKey = new Map(state.projects.map(row => [row.key, row]));
    const projectIdByKey = new Map(state.projects.map(row => [row.key, row.id]));
    const usedKeys = new Map(state.aliases.map(row => [row.key, row.projectId]));
    const entries = manifest.projects ?? [];
    seenTwice(entries, row => row.key, 'projects', problems);
    const order = projectOrder(entries, problems);
    /** Project keys whose configuration the administrator may change once the members are in place. */
    const managed = new Set<string>();
    /** Only the sole organization admin may add themselves to a project they do not manage (see `setMember`). */
    const soleAdmin = await activeOrganizationAdminCount(db, actor.tenantId) === 1;
    const members = new Map<string, Map<string, MemberState>>();
    for (const index of order) {
      const entry = entries[index]!;
      const path = `projects[${index}]`;
      const current = projectByKey.get(entry.key);
      const aliasOf = usedKeys.get(entry.key);
      if (!current && aliasOf) { problems.push({ path: `${path}.key`, message: `编号前缀 ${entry.key} 曾被其他项目使用，不能再用于新项目` }); continue; }
      const teamId = entry.team === undefined ? undefined : teamByName.get(entry.team);
      if (entry.team !== undefined && !teamId) { problems.push({ path: `${path}.team`, message: `团队“${entry.team}”不存在，请在 teams 中定义` }); continue; }
      if (entry.team !== undefined && ambiguousTeams.has(entry.team)) { problems.push({ path: `${path}.team`, message: `有多个团队叫“${entry.team}”` }); continue; }
      let parentId: string | null | undefined = entry.parent;
      if (entry.parent) {
        parentId = projectIdByKey.get(entry.parent);
        if (!parentId) { problems.push({ path: `${path}.parent`, message: `上级项目 ${entry.parent} 不存在` }); continue; }
        if (parentId !== current?.parentId && projectByKey.get(entry.parent)?.archived) { problems.push({ path: `${path}.parent`, message: `上级项目 ${entry.parent} 已归档` }); continue; }
      }
      const leadId = entry.lead === undefined || entry.lead === null ? entry.lead : person(entry.lead, `${path}.lead`, { unless: current?.leadId });
      if (entry.lead && !leadId) continue;
      if (!current) {
        if (!entry.name || !teamId) { problems.push({ path, message: '新项目需要填写 name 与 team' }); continue; }
        const id = `${NEW}project:${entry.key}`;
        projectIdByKey.set(entry.key, id);
        managed.add(entry.key);
        // The creator becomes the new project's manager.
        members.set(entry.key, new Map([[actor.personId, { role: 'manager', duties: ['executor'], responsibleModules: '', acceptingWork: true, includeDescendants: false }]]));
        step({
          action: 'create', entity: 'project', key: entry.key,
          changes: created({ name: entry.name, team: entry.team, parent: entry.parent, status: entry.status, lead: entry.lead, startDate: entry.startDate, endDate: entry.endDate, goal: entry.goal }),
        }, null, async () => {
          const view = await this.administration.createProject(actor, {
            key: entry.key, name: entry.name!, description: entry.description ?? '', teamId: real(teamId), parentId: realOrNull(parentId ?? null),
            ...(entry.status !== undefined ? { status: entry.status } : {}),
            ...(leadId !== undefined ? { leadId: realOrNull(leadId) } : {}),
            ...(entry.startDate !== undefined ? { startDate: entry.startDate } : {}),
            ...(entry.endDate !== undefined ? { endDate: entry.endDate } : {}),
            ...(entry.goal !== undefined ? { goal: entry.goal } : {}),
          });
          ids.set(id, view.id);
        });
        continue;
      }
      if (current.archived) { problems.push({ path: `${path}.key`, message: `项目 ${entry.key} 已归档，请先在 Web 上恢复` }); continue; }
      if (teamId !== undefined && teamId !== current.teamId) { problems.push({ path: `${path}.team`, message: '已有项目不能通过清单改换团队' }); continue; }
      const changes = labelled(diff(current, {
        name: entry.name, description: entry.description, parentId, status: entry.status, leadId,
        startDate: entry.startDate, endDate: entry.endDate, goal: entry.goal,
      }), { parentId: 'parent', leadId: 'lead' });
      const memberRows = await this.administration.listMembers(actor, current.id);
      members.set(entry.key, new Map(memberRows.map(row => [row.id, {
        role: row.role, duties: row.duties, responsibleModules: row.responsibleModules, acceptingWork: row.acceptingWork, includeDescendants: row.includeDescendants,
      }])));
      if (await this.canOpen(actor, current.id, true)) managed.add(entry.key);
      if (changes.length === 0) { unchanged += 1; continue; }
      step({ action: 'update', entity: 'project', key: entry.key, changes }, current.rowVersion, async () => {
        const [row] = await db.select().from(projects).where(and(eq(projects.tenantId, actor.tenantId), eq(projects.id, current.id)));
        await this.administration.updateProject(actor, current.id, {
          version: row!.rowVersion, archived: false, name: entry.name ?? row!.name, description: entry.description ?? row!.description,
          ...(parentId !== undefined ? { parentId: realOrNull(parentId) } : {}),
          ...(entry.status !== undefined ? { status: entry.status } : {}),
          ...(leadId !== undefined ? { leadId: realOrNull(leadId) } : {}),
          ...(entry.startDate !== undefined ? { startDate: entry.startDate } : {}),
          ...(entry.endDate !== undefined ? { endDate: entry.endDate } : {}),
          ...(entry.goal !== undefined ? { goal: entry.goal } : {}),
        });
      });
    }

    // Members, then each project's configuration.
    for (const index of order) {
      const entry = entries[index]!;
      const path = `projects[${index}]`;
      const projectId = projectIdByKey.get(entry.key);
      const roster = members.get(entry.key);
      if (!projectId || !roster) continue;
      seenTwice(entry.members ?? [], row => row.person, `${path}.members`, problems);
      for (const [memberIndex, member] of (entry.members ?? []).entries()) {
        const personId = person(member.person, `${path}.members[${memberIndex}].person`, { mustBeActive: false });
        if (!personId) continue;
        const before = roster.get(personId);
        const after: MemberState = {
          role: member.role,
          duties: member.duties ?? before?.duties ?? ['executor'],
          responsibleModules: member.responsibleModules ?? before?.responsibleModules ?? '',
          acceptingWork: member.acceptingWork ?? before?.acceptingWork ?? true,
          includeDescendants: member.includeDescendants ?? (member.role === 'member' ? false : before?.includeDescendants ?? false),
        };
        const changes = before ? diff(before, after) : created(after);
        if (personId === actor.personId && !managed.has(entry.key) && changes.length > 0 && !soleAdmin) {
          problems.push({
            path: `${path}.members[${memberIndex}].person`,
            message: '组织管理员不能给自己授予项目权限；请由其他组织管理员或该项目管理员把你加入项目',
          });
          continue;
        }
        roster.set(personId, after);
        if (personId === actor.personId && member.role === 'manager') managed.add(entry.key);
        if (changes.length === 0) { unchanged += 1; continue; }
        if (!active.has(personId)) { problems.push({ path: `${path}.members[${memberIndex}].person`, message: `人员“${member.person}”已停用，不能加入或调整项目角色` }); continue; }
        step({ action: before ? 'update' : 'create', entity: 'member', project: entry.key, key: member.person, changes }, null, async () => {
          const realProject = real(projectId);
          const realPerson = real(personId);
          const existing = (await this.administration.listMembers(actor, realProject)).find(row => row.id === realPerson);
          await this.administration.setMember(actor, realProject, {
            personId: realPerson, role: after.role, expectedVersion: existing?.membershipVersion ?? null,
            duties: after.duties, responsibleModules: after.responsibleModules, acceptingWork: after.acceptingWork, includeDescendants: after.includeDescendants,
            // The sole admin adding themselves: the reviewed manifest is the reason the audit keeps.
            ...(realPerson === actor.personId ? { selfGrantReason: '组织初始化清单' } : {}),
          });
        });
      }
      const configures = entry.freeLabels !== undefined || entry.labels !== undefined || entry.milestones !== undefined || entry.modules !== undefined;
      if (!configures) continue;
      if (!managed.has(entry.key)) {
        problems.push({ path, message: `修改项目 ${entry.key} 的标签、里程碑或模块需要你是该项目管理员；唯一的组织管理员可在 members 中把自己设为 manager，否则请该项目管理员操作` });
        continue;
      }
      const existing = projectId.startsWith(NEW) ? null : projectId;
      const [labelRows, milestoneRows, moduleRows] = existing ? await Promise.all([
        db.select().from(projectLabels).where(and(eq(projectLabels.tenantId, actor.tenantId), eq(projectLabels.projectId, existing))),
        db.select().from(milestones).where(and(eq(milestones.tenantId, actor.tenantId), eq(milestones.projectId, existing))),
        db.select().from(projectModules).where(and(eq(projectModules.tenantId, actor.tenantId), eq(projectModules.projectId, existing))),
      ]) : [[], [], []];
      if (entry.freeLabels !== undefined) {
        const before = existing ? projectByKey.get(entry.key)!.freeLabels : true;
        if (before === entry.freeLabels) { if (existing) unchanged += 1; }
        else step({ action: 'update', entity: 'label_settings', project: entry.key, key: 'freeLabels', changes: [{ field: 'freeLabels', from: before, to: entry.freeLabels }] }, null, async () => {
          await this.work.updateLabelSettings(actor, real(projectId), { freeLabels: entry.freeLabels! });
        });
      }
      seenTwice(entry.labels ?? [], row => row.name.toLowerCase(), `${path}.labels`, problems);
      for (const label of entry.labels ?? []) {
        const matches = labelRows.filter(row => row.name.toLowerCase() === label.name.toLowerCase());
        const current = matches.find(row => !row.archived) ?? matches[0];
        if (!current) {
          step({ action: 'create', entity: 'label', project: entry.key, key: label.name, changes: created(label) }, null, async () => {
            await this.work.createLabel(actor, real(projectId), { name: label.name, color: label.color ?? 'grey', description: label.description ?? '', group: label.group ?? null });
          });
          continue;
        }
        const wanted = { name: label.name, color: label.color, description: label.description, groupName: label.group === undefined ? undefined : label.group || null };
        const changes = labelled(diff(current, wanted), { groupName: 'group' });
        if (current.archived) changes.push({ field: 'archived', from: true, to: false });
        if (changes.length === 0) { unchanged += 1; continue; }
        step({ action: 'update', entity: 'label', project: entry.key, key: label.name, changes }, current.rowVersion, async () => {
          const pid = real(projectId);
          let version = await labelVersion(db, actor.tenantId, current.id);
          if (current.archived) version = (await this.work.restoreLabel(actor, pid, current.id, { version })).labels.find(row => row.id === current.id)!.rowVersion;
          const fields = Object.fromEntries(Object.entries({ name: label.name !== current.name ? label.name : undefined, color: label.color, description: label.description, group: label.group }).filter(([, value]) => value !== undefined));
          if (Object.keys(fields).length > 0) await this.work.updateLabel(actor, pid, current.id, { version, ...fields } as Parameters<WorkService['updateLabel']>[3]);
        });
      }
      seenTwice(entry.milestones ?? [], row => row.name, `${path}.milestones`, problems);
      for (const [milestoneIndex, milestone] of (entry.milestones ?? []).entries()) {
        const matches = milestoneRows.filter(row => row.name === milestone.name);
        if (matches.length > 1) { problems.push({ path: `${path}.milestones[${milestoneIndex}]`, message: `项目中有多个里程碑叫“${milestone.name}”` }); continue; }
        const current = matches[0];
        if (!current) {
          step({ action: 'create', entity: 'milestone', project: entry.key, key: milestone.name, changes: created(milestone) }, null, async () => {
            await this.work.createMilestone(actor, real(projectId), { name: milestone.name, dueDate: milestone.dueDate, description: milestone.description ?? '' });
          });
          continue;
        }
        const changes = diff(current, { dueDate: milestone.dueDate, description: milestone.description });
        if (changes.length === 0) { unchanged += 1; continue; }
        step({ action: 'update', entity: 'milestone', project: entry.key, key: milestone.name, changes }, current.rowVersion, async () => {
          const [row] = await db.select().from(milestones).where(and(eq(milestones.tenantId, actor.tenantId), eq(milestones.id, current.id)));
          await this.work.updateMilestone(actor, real(projectId), current.id, {
            version: row!.rowVersion, status: row!.status, name: row!.name, dueDate: milestone.dueDate, description: milestone.description ?? row!.description,
          });
        });
      }
      seenTwice(entry.modules ?? [], row => row.name, `${path}.modules`, problems);
      for (const [moduleIndex, module] of (entry.modules ?? []).entries()) {
        const modulePath = `${path}.modules[${moduleIndex}]`;
        const current = moduleRows.find(row => row.name === module.name);
        const ownerId = module.owner === undefined || module.owner === null ? module.owner : person(module.owner, `${modulePath}.owner`, { unless: current?.ownerId });
        const reviewerId = module.reviewer === undefined || module.reviewer === null ? module.reviewer : person(module.reviewer, `${modulePath}.reviewer`, { unless: current?.reviewerId });
        if ((module.owner && !ownerId) || (module.reviewer && !reviewerId)) continue;
        if (ownerId && ownerId !== current?.ownerId && !roster.has(ownerId)) { problems.push({ path: `${modulePath}.owner`, message: `模块负责人“${module.owner}”需要是项目成员` }); continue; }
        // New projects start open: any member may review. Existing ones keep the scope they have.
        const dutyScoped = projectByKey.get(entry.key)?.handlerScope === 'duty';
        const reviewer = reviewerId ? roster.get(reviewerId) : undefined;
        if (reviewerId && reviewerId !== current?.reviewerId && (!reviewer || (dutyScoped && !reviewer.duties.includes('reviewer')))) {
          problems.push({ path: `${modulePath}.reviewer`, message: dutyScoped
            ? `模块评审人“${module.reviewer}”需要是设为可担任“评审”的项目成员`
            : `模块评审人“${module.reviewer}”需要是项目成员` });
          continue;
        }
        if (!current) {
          step({ action: 'create', entity: 'module', project: entry.key, key: module.name, changes: created(module) }, null, async () => {
            await this.work.createModule(actor, real(projectId), {
              name: module.name, description: module.description ?? '', ownerId: realOrNull(ownerId ?? null), reviewerId: realOrNull(reviewerId ?? null), repoPaths: module.repoPaths ?? [],
            });
          });
          continue;
        }
        const changes = labelled(diff(current, { description: module.description, ownerId, reviewerId, repoPaths: module.repoPaths, archived: false }), { ownerId: 'owner', reviewerId: 'reviewer' });
        if (changes.length === 0) { unchanged += 1; continue; }
        step({ action: 'update', entity: 'module', project: entry.key, key: module.name, changes }, current.rowVersion, async () => {
          const [row] = await db.select().from(projectModules).where(and(eq(projectModules.tenantId, actor.tenantId), eq(projectModules.id, current.id)));
          await this.work.updateModule(actor, real(projectId), current.id, {
            version: row!.rowVersion, archived: false, name: row!.name, description: module.description ?? row!.description,
            ownerId: ownerId === undefined ? row!.ownerId : realOrNull(ownerId), reviewerId: reviewerId === undefined ? row!.reviewerId : realOrNull(reviewerId),
            repoPaths: module.repoPaths ?? row!.repoPaths,
          });
        });
      }
    }

    const views = steps.map(entry => entry.view);
    const counts: OrgSetupPlanView['counts'] = {};
    for (const view of views) {
      const count = counts[view.entity] ??= { create: 0, update: 0 };
      count[view.action] += 1;
    }
    const planHash = problems.length > 0 ? null
      : createHash('sha256').update(JSON.stringify(steps.map(entry => [entry.view, entry.basis]))).digest('hex');
    const summary = problems.length > 0 ? `清单有 ${problems.length} 个问题，修正后才能执行。`
      : views.length === 0 ? `组织已与清单一致（${unchanged} 项不变），无需变更。`
        : `将执行 ${views.length} 步：${countsText(counts)}；${unchanged} 项不变。`;
    return { view: { steps: views, unchanged, problems, counts, planHash, summary }, steps };
  }
}

/** A short line naming each step, for the confirmation preview and failure messages. */
export function describeStep(view: OrgSetupStepView): string {
  return `${view.action === 'create' ? '新建' : '修改'}${ENTITY_LABELS[view.entity]}「${view.project ? `${view.project} / ` : ''}${view.key}」`;
}

function countsText(counts: OrgSetupPlanView['counts']): string {
  return (Object.entries(counts) as Array<[OrgSetupEntity, { create: number; update: number }]>).map(([entity, count]) => {
    const parts = [count.create ? `新建 ${count.create}` : '', count.update ? `修改 ${count.update}` : ''].filter(Boolean);
    return `${ENTITY_LABELS[entity]}${parts.join('、')}`;
  }).join('，');
}

async function labelVersion(db: ReturnType<typeof moduleReadDatabase>, tenantId: string, labelId: string): Promise<number> {
  const [row] = await db.select({ rowVersion: projectLabels.rowVersion }).from(projectLabels).where(and(eq(projectLabels.tenantId, tenantId), eq(projectLabels.id, labelId)));
  if (!row) throw new DomainError(404, 'LABEL_NOT_FOUND', '标签不存在');
  return row.rowVersion;
}

/** The fields the manifest sets that differ from the current row; undefined means "not set" and is skipped. */
function diff(current: Record<string, unknown>, wanted: Record<string, unknown>): Array<{ field: string; from: unknown; to: unknown }> {
  const changes: Array<{ field: string; from: unknown; to: unknown }> = [];
  for (const [field, to] of Object.entries(wanted)) {
    if (to === undefined) continue;
    const from = current[field] ?? null;
    if (!same(from, to)) changes.push({ field, from, to });
  }
  return changes;
}

function same(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((value, index) => same(value, right[index]));
  return (left ?? null) === (right ?? null);
}

function created(entry: Record<string, unknown>): Array<{ field: string; from: unknown; to: unknown }> {
  return Object.entries(entry).filter(([, value]) => value !== undefined).map(([field, to]) => ({ field, from: null, to }));
}

/** Names fields as the manifest does (`lead` rather than `leadId`); ids of new things show as what the manifest named. */
function labelled(changes: Array<{ field: string; from: unknown; to: unknown }>, names: Record<string, string>) {
  const show = (value: unknown) => typeof value === 'string' && value.startsWith(NEW) ? value.slice(value.indexOf(':', NEW.length) + 1) : value;
  return changes.map(change => ({ field: names[change.field] ?? change.field, from: change.from, to: show(change.to) }));
}

function seenTwice<T>(rows: readonly T[], key: (row: T) => string, path: string, problems: OrgSetupProblemView[], label = '名称'): void {
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const value = key(row);
    if (seen.has(value)) problems.push({ path: `${path}[${index}]`, message: `${label}“${value}”在清单中重复出现` });
    seen.add(value);
  }
}

/** Manifest projects with every parent (when also in the manifest) before its children; cycles are problems. */
function projectOrder(entries: readonly OrgSetupProject[], problems: OrgSetupProblemView[]): number[] {
  const byKey = new Map(entries.map((entry, index) => [entry.key, index]));
  const order: number[] = [];
  const state = new Map<number, 'visiting' | 'done'>();
  const visit = (index: number): boolean => {
    if (state.get(index) === 'done') return true;
    if (state.get(index) === 'visiting') return false;
    state.set(index, 'visiting');
    const parent = entries[index]!.parent;
    const parentIndex = parent ? byKey.get(parent) : undefined;
    if (parentIndex !== undefined && !visit(parentIndex)) {
      problems.push({ path: `projects[${index}].parent`, message: '上级项目形成循环' });
      state.set(index, 'done');
      return false;
    }
    state.set(index, 'done');
    order.push(index);
    return true;
  };
  for (let index = 0; index < entries.length; index += 1) visit(index);
  return order;
}

function orderedByParent<T extends { id: string; parentId: string | null; key: string }>(rows: T[]): T[] {
  const byId = new Map(rows.map(row => [row.id, row]));
  const ordered: T[] = [];
  const seen = new Set<string>();
  const visit = (row: T) => {
    if (seen.has(row.id)) return;
    seen.add(row.id);
    const parent = row.parentId ? byId.get(row.parentId) : undefined;
    if (parent) visit(parent);
    ordered.push(row);
  };
  for (const row of [...rows].sort((left, right) => left.key.localeCompare(right.key))) visit(row);
  return ordered;
}

function byName(left: { name: string }, right: { name: string }): number {
  return left.name.localeCompare(right.name);
}

