import {
  accessCapabilitySchema,
  accessRoleCreateInputSchema,
  accessRoleMemberInputSchema,
  accessRoleUpdateInputSchema,
  type AccessCapability,
  type AccessRoleCreateInput,
  type AccessRoleHolderView,
  type AccessRoleUpdateInput,
  type AccessRoleView,
  type Actor,
  type EffectiveAccessView,
  type EffectiveRoleView,
} from '@yfp/contracts';
import {
  accessRoleMembers,
  accessRoles,
  auditEvents,
  departments,
  people,
  projects,
  roleGrants,
  teams,
  type Runtime,
} from '@yfp/database';
import { and, eq, gt, inArray, isNull, like, or, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { DomainError } from './errors.js';
import { builtinRoleByKey, builtinRoles, EVERYONE_ROLE, ORGANIZATION_ADMIN_ROLE } from './builtin-roles.js';
import { hasOrganizationAdmin } from './grants.js';
import type { ReportService } from './reports.js';
import { moduleReadDatabase, tenantTransaction, type ModuleTransaction } from './tenant-transaction.js';

type Executor = Runtime['db'] | ModuleTransaction;
const ALL_CAPABILITIES = accessCapabilitySchema.options;
const CUSTOM_PREFIX = 'custom.';

/**
 * Roles as the organization sees them: built-in roles held through grants or organization facts, plus custom roles.
 * Capabilities switch on cross-cutting features; business data stays with each resource owner's own checks.
 */
export class AccessService {
  constructor(private readonly runtime: Runtime, private readonly reports: () => ReportService) {}

  async effective(actor: Actor, db: Executor = moduleReadDatabase(this.runtime)): Promise<EffectiveAccessView> {
    const roles = await this.effectiveRoles(actor.tenantId, actor.personId, db);
    const configured = await this.configuredCapabilities(actor.tenantId, roles.map(role => role.key), db);
    const capabilities = new Set<AccessCapability>();
    for (const role of roles) for (const capability of configured.get(role.key) ?? []) capabilities.add(capability);
    return { roles, capabilities: ALL_CAPABILITIES.filter(capability => capabilities.has(capability)) };
  }

  async hasCapability(actor: Actor, capability: AccessCapability, db?: Executor): Promise<boolean> {
    return (await this.effective(actor, db)).capabilities.includes(capability);
  }

  /** Departments (with their descendants) the person leads, for department-head visibility. */
  async ledDepartmentIds(tenantId: string, personId: string, db: Executor = moduleReadDatabase(this.runtime)): Promise<string[]> {
    const rows = await db.execute<{ id: string }>(sql`
      with recursive led(id) as (
        select id from departments where tenant_id = ${tenantId} and leader_id = ${personId} and active
        union
        select d.id from departments d join led on d.parent_id = led.id where d.tenant_id = ${tenantId} and d.active
      )
      select id from led
    `);
    return rows.rows.map(row => row.id);
  }

  async listRoles(actor: Actor): Promise<AccessRoleView[]> {
    const db = moduleReadDatabase(this.runtime);
    await this.requireAdmin(actor, db);
    const [stored, holders] = await Promise.all([
      db.select().from(accessRoles).where(eq(accessRoles.tenantId, actor.tenantId)),
      this.holderCounts(actor.tenantId, db),
    ]);
    const storedByKey = new Map(stored.map(row => [row.key, row]));
    const builtin = builtinRoles.map(role => {
      const row = storedByKey.get(role.key);
      return {
        key: role.key, name: role.name, description: role.description, source: role.source,
        capabilities: role.editable && row ? validCapabilities(row.capabilities) : [...role.capabilities],
        editable: role.editable, archived: false, holderCount: holders.get(role.key) ?? 0, version: row?.rowVersion ?? 0,
        grant: role.grant ? { resourceType: role.grant.resourceType, actions: [...role.grant.actions] } : null,
      } satisfies AccessRoleView;
    });
    const custom = stored.filter(row => row.key.startsWith(CUSTOM_PREFIX))
      .sort((left, right) => Number(left.archived) - Number(right.archived) || left.name.localeCompare(right.name, 'zh-CN'))
      .map(row => ({
        key: row.key, name: row.name, description: row.description, source: 'custom' as const,
        capabilities: validCapabilities(row.capabilities), editable: true, archived: row.archived,
        holderCount: holders.get(row.key) ?? 0, version: row.rowVersion, grant: null,
      }));
    return [...builtin, ...custom];
  }

  async createRole(actor: Actor, input: AccessRoleCreateInput): Promise<AccessRoleView> {
    const parsed = accessRoleCreateInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'identity', 'identity.create_access_role', async tx => {
      await this.requireAdmin(actor, tx);
      await this.assertNameFree(tx, actor.tenantId, parsed.name, null);
      const key = `${CUSTOM_PREFIX}${randomUUID()}`;
      const [row] = await tx.insert(accessRoles).values({
        tenantId: actor.tenantId, key, name: parsed.name, description: parsed.description, capabilities: unique(parsed.capabilities),
      }).returning();
      await this.audit(tx, actor, 'access_role.created', { key, capabilities: row!.capabilities });
      return { key, name: row!.name, description: row!.description, source: 'custom', capabilities: validCapabilities(row!.capabilities),
        editable: true, archived: false, holderCount: 0, version: row!.rowVersion, grant: null };
    });
  }

  async updateRole(actor: Actor, key: string, input: AccessRoleUpdateInput): Promise<AccessRoleView> {
    const parsed = accessRoleUpdateInputSchema.parse(input);
    await tenantTransaction(this.runtime, actor, 'identity', 'identity.update_access_role', async tx => {
      await this.requireAdmin(actor, tx);
      const builtin = builtinRoleByKey.get(key);
      const capabilities = unique(parsed.capabilities);
      if (builtin) {
        if (!builtin.editable) throw new DomainError(400, 'ACCESS_ROLE_FIXED', '组织管理员始终拥有全部能力，不能调整');
        if (parsed.name !== undefined || parsed.description !== undefined || parsed.archived !== undefined) {
          throw new DomainError(400, 'ACCESS_ROLE_FIXED', '内置角色只能调整能力');
        }
        const [current] = await tx.select().from(accessRoles).where(and(eq(accessRoles.tenantId, actor.tenantId), eq(accessRoles.key, key))).for('update');
        if ((current?.rowVersion ?? 0) !== parsed.version) throw conflict();
        if (current) {
          await tx.update(accessRoles).set({ capabilities, rowVersion: sql`${accessRoles.rowVersion} + 1` })
            .where(and(eq(accessRoles.tenantId, actor.tenantId), eq(accessRoles.key, key)));
        } else {
          await tx.insert(accessRoles).values({ tenantId: actor.tenantId, key, name: builtin.name, capabilities });
        }
      } else {
        if (!key.startsWith(CUSTOM_PREFIX)) throw notFound();
        const [current] = await tx.select().from(accessRoles).where(and(eq(accessRoles.tenantId, actor.tenantId), eq(accessRoles.key, key))).for('update');
        if (!current) throw notFound();
        if (current.rowVersion !== parsed.version) throw conflict();
        if (parsed.name !== undefined) await this.assertNameFree(tx, actor.tenantId, parsed.name, key);
        await tx.update(accessRoles).set({
          capabilities,
          ...(parsed.name !== undefined ? { name: parsed.name } : {}),
          ...(parsed.description !== undefined ? { description: parsed.description } : {}),
          ...(parsed.archived !== undefined ? { archived: parsed.archived } : {}),
          rowVersion: sql`${accessRoles.rowVersion} + 1`,
        }).where(and(eq(accessRoles.tenantId, actor.tenantId), eq(accessRoles.key, key)));
      }
      await this.audit(tx, actor, 'access_role.updated', { key, capabilities, archived: parsed.archived ?? null });
    });
    return (await this.listRoles(actor)).find(role => role.key === key)!;
  }

  /**
   * People holding a role and the scopes they hold it in: the same rules as `effectiveRoles`, answered for one role
   * across the organization in a few queries rather than once per person.
   */
  async roleHolders(actor: Actor, key: string): Promise<AccessRoleHolderView[]> {
    const db = moduleReadDatabase(this.runtime);
    await this.requireAdmin(actor, db);
    const tenantId = actor.tenantId;
    const active = await db.select({ id: people.id, name: people.name }).from(people)
      .where(and(eq(people.tenantId, tenantId), eq(people.active, true)));
    const names = new Map(active.map(person => [person.id, person.name]));
    const scopes = new Map<string, string[]>();
    const add = (personId: string, scope?: string) => {
      if (!names.has(personId)) return;
      const list = scopes.get(personId) ?? [];
      if (scope !== undefined && !list.includes(scope)) list.push(scope);
      scopes.set(personId, list);
    };
    const now = new Date().toISOString();
    const grantsOf = (roleKey: string) => db.select({ personId: roleGrants.personId, resourceId: roleGrants.resourceId, scopeVersion: roleGrants.scopeVersion })
      .from(roleGrants).where(and(
        eq(roleGrants.tenantId, tenantId), eq(roleGrants.roleKey, roleKey), or(isNull(roleGrants.validUntil), gt(roleGrants.validUntil, now)),
      ));

    if (key === EVERYONE_ROLE) {
      for (const person of active) add(person.id);
    } else if (key === ORGANIZATION_ADMIN_ROLE) {
      for (const grant of await grantsOf(key)) if (grant.resourceId === tenantId) add(grant.personId);
    } else if (key === 'work.project-manager' || key === 'work.project-member') {
      const rows = await db.select({ personId: roleGrants.personId, project: projects.name }).from(roleGrants)
        .innerJoin(projects, and(eq(projects.tenantId, roleGrants.tenantId), eq(projects.id, roleGrants.resourceId), eq(projects.archived, false)))
        .where(and(eq(roleGrants.tenantId, tenantId), eq(roleGrants.roleKey, key), or(isNull(roleGrants.validUntil), gt(roleGrants.validUntil, now))));
      for (const row of rows) add(row.personId, row.project);
    } else if (key === 'reports.team-manager') {
      const [grants, policies] = await Promise.all([grantsOf(key), this.reports().listAuthorizationPolicies(tenantId)]);
      for (const grant of grants) {
        const policy = policies.find(candidate => candidate.teamId === grant.resourceId && candidate.scopeVersion === grant.scopeVersion);
        if (policy?.status === 'current') add(grant.personId, policy.teamName);
      }
    } else if (key === 'identity.department-head') {
      const rows = await db.select({ personId: departments.leaderId, name: departments.name }).from(departments)
        .where(and(eq(departments.tenantId, tenantId), eq(departments.active, true)));
      for (const row of rows) if (row.personId) add(row.personId, row.name);
    } else if (key === 'identity.team-lead') {
      const rows = await db.select({ personId: teams.leaderId, name: teams.name }).from(teams).where(eq(teams.tenantId, tenantId));
      for (const row of rows) if (row.personId) add(row.personId, row.name);
    } else if (key.startsWith(CUSTOM_PREFIX)) {
      const rows = await db.select({ personId: accessRoleMembers.personId }).from(accessRoleMembers)
        .innerJoin(accessRoles, and(eq(accessRoles.tenantId, accessRoleMembers.tenantId), eq(accessRoles.key, accessRoleMembers.roleKey)))
        .where(and(eq(accessRoleMembers.tenantId, tenantId), eq(accessRoleMembers.roleKey, key), eq(accessRoles.archived, false)));
      for (const row of rows) add(row.personId);
    }
    return [...scopes].map(([personId, list]) => ({ personId, name: names.get(personId)!, scopes: list }))
      .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
  }

  async addMember(actor: Actor, key: string, input: { personId: string }): Promise<void> {
    const { personId } = accessRoleMemberInputSchema.parse(input);
    await tenantTransaction(this.runtime, actor, 'identity', 'identity.add_access_role_member', async tx => {
      await this.requireAdmin(actor, tx);
      const [role] = await tx.select({ archived: accessRoles.archived }).from(accessRoles)
        .where(and(eq(accessRoles.tenantId, actor.tenantId), eq(accessRoles.key, key)));
      if (!key.startsWith(CUSTOM_PREFIX) || !role) throw new DomainError(400, 'ACCESS_ROLE_NOT_ASSIGNABLE', '只有自定义角色可以直接分配；内置角色随授权或组织资料获得');
      if (role.archived) throw new DomainError(400, 'ACCESS_ROLE_ARCHIVED', '该角色已停用');
      const [person] = await tx.select({ active: people.active }).from(people).where(and(eq(people.tenantId, actor.tenantId), eq(people.id, personId)));
      if (!person?.active) throw new DomainError(400, 'PERSON_INACTIVE', '只能为在职人员分配角色');
      await tx.insert(accessRoleMembers).values({ tenantId: actor.tenantId, roleKey: key, personId }).onConflictDoNothing();
      await this.audit(tx, actor, 'access_role.member_added', { key, personId });
    });
  }

  async removeMember(actor: Actor, key: string, personId: string): Promise<void> {
    await tenantTransaction(this.runtime, actor, 'identity', 'identity.remove_access_role_member', async tx => {
      await this.requireAdmin(actor, tx);
      await tx.delete(accessRoleMembers).where(and(
        eq(accessRoleMembers.tenantId, actor.tenantId), eq(accessRoleMembers.roleKey, key), eq(accessRoleMembers.personId, personId),
      ));
      await this.audit(tx, actor, 'access_role.member_removed', { key, personId });
    });
  }

  private async effectiveRoles(tenantId: string, personId: string, db: Executor): Promise<EffectiveRoleView[]> {
    const [person] = await db.select({ active: people.active }).from(people).where(and(eq(people.tenantId, tenantId), eq(people.id, personId)));
    if (!person?.active) return [];
    const now = new Date().toISOString();
    const [grants, ledDepartments, ledTeams, customRows] = await Promise.all([
      db.select({ roleKey: roleGrants.roleKey, resourceId: roleGrants.resourceId, scopeVersion: roleGrants.scopeVersion }).from(roleGrants).where(and(
        eq(roleGrants.tenantId, tenantId), eq(roleGrants.personId, personId),
        or(isNull(roleGrants.validUntil), gt(roleGrants.validUntil, now)),
      )),
      db.select({ id: departments.id, name: departments.name }).from(departments)
        .where(and(eq(departments.tenantId, tenantId), eq(departments.leaderId, personId), eq(departments.active, true))),
      db.select({ id: teams.id, name: teams.name }).from(teams).where(and(eq(teams.tenantId, tenantId), eq(teams.leaderId, personId))),
      db.select({ key: accessRoles.key, name: accessRoles.name }).from(accessRoleMembers)
        .innerJoin(accessRoles, and(eq(accessRoles.tenantId, accessRoleMembers.tenantId), eq(accessRoles.key, accessRoleMembers.roleKey)))
        .where(and(eq(accessRoleMembers.tenantId, tenantId), eq(accessRoleMembers.personId, personId), eq(accessRoles.archived, false))),
    ]);
    const scopes = new Map<string, EffectiveRoleView['scopes']>();
    const add = (key: string, scope?: EffectiveRoleView['scopes'][number]) => {
      const list = scopes.get(key) ?? [];
      if (scope && !list.some(existing => existing.type === scope.type && existing.id === scope.id)) list.push(scope);
      scopes.set(key, list);
    };
    add(EVERYONE_ROLE);
    if (grants.some(grant => grant.roleKey === ORGANIZATION_ADMIN_ROLE && grant.resourceId === tenantId)) add(ORGANIZATION_ADMIN_ROLE);
    const projectGrants = grants.filter(grant => grant.roleKey === 'work.project-manager' || grant.roleKey === 'work.project-member');
    if (projectGrants.length > 0) {
      const names = new Map((await db.select({ id: projects.id, name: projects.name, archived: projects.archived }).from(projects)
        .where(and(eq(projects.tenantId, tenantId), inArray(projects.id, projectGrants.map(grant => grant.resourceId)))))
        .filter(project => !project.archived).map(project => [project.id, project.name]));
      for (const grant of projectGrants) {
        const name = names.get(grant.resourceId);
        if (name) add(grant.roleKey, { type: 'work.project', id: grant.resourceId, name });
      }
    }
    const reportGrants = grants.filter(grant => grant.roleKey === 'reports.team-manager');
    if (reportGrants.length > 0) {
      const policies = await this.reports().listAuthorizationPolicies(tenantId);
      for (const grant of reportGrants) {
        const policy = policies.find(candidate => candidate.teamId === grant.resourceId && candidate.scopeVersion === grant.scopeVersion);
        if (policy?.status === 'current') add('reports.team-manager', { type: 'reports.team', id: policy.teamId, name: policy.teamName });
      }
    }
    for (const department of ledDepartments) add('identity.department-head', { type: 'identity.department', id: department.id, name: department.name });
    for (const team of ledTeams) add('identity.team-lead', { type: 'reports.team', id: team.id, name: team.name });
    for (const role of customRows) add(role.key);

    const customNames = new Map(customRows.map(row => [row.key, row.name]));
    const ordered = [...builtinRoles.map(role => role.key), ...customRows.map(row => row.key)];
    return ordered.filter(key => scopes.has(key)).map(key => {
      const builtin = builtinRoleByKey.get(key);
      return {
        key,
        name: builtin?.name ?? customNames.get(key) ?? key,
        source: builtin?.source ?? 'custom',
        scopes: scopes.get(key)!,
      };
    });
  }

  private async configuredCapabilities(tenantId: string, keys: string[], db: Executor): Promise<Map<string, AccessCapability[]>> {
    const stored = keys.length === 0 ? [] : await db.select({ key: accessRoles.key, capabilities: accessRoles.capabilities }).from(accessRoles)
      .where(and(eq(accessRoles.tenantId, tenantId), inArray(accessRoles.key, keys)));
    const storedByKey = new Map(stored.map(row => [row.key, validCapabilities(row.capabilities)]));
    return new Map(keys.map(key => {
      const builtin = builtinRoleByKey.get(key);
      if (builtin && !builtin.editable) return [key, [...builtin.capabilities]];
      return [key, storedByKey.get(key) ?? [...(builtin?.capabilities ?? [])]];
    }));
  }

  private async holderCounts(tenantId: string, db: Executor): Promise<Map<string, number>> {
    const now = new Date().toISOString();
    const [active, grants, departmentHeads, teamLeads, custom] = await Promise.all([
      db.select({ total: sql<number>`count(*)` }).from(people).where(and(eq(people.tenantId, tenantId), eq(people.active, true))),
      db.select({ roleKey: roleGrants.roleKey, total: sql<number>`count(distinct ${roleGrants.personId})` }).from(roleGrants)
        .innerJoin(people, and(eq(people.tenantId, roleGrants.tenantId), eq(people.id, roleGrants.personId), eq(people.active, true)))
        .where(and(eq(roleGrants.tenantId, tenantId), or(isNull(roleGrants.validUntil), gt(roleGrants.validUntil, now))))
        .groupBy(roleGrants.roleKey),
      db.select({ total: sql<number>`count(distinct ${departments.leaderId})` }).from(departments)
        .where(and(eq(departments.tenantId, tenantId), eq(departments.active, true))),
      db.select({ total: sql<number>`count(distinct ${teams.leaderId})` }).from(teams).where(eq(teams.tenantId, tenantId)),
      db.select({ roleKey: accessRoleMembers.roleKey, total: sql<number>`count(*)` }).from(accessRoleMembers)
        .where(and(eq(accessRoleMembers.tenantId, tenantId), like(accessRoleMembers.roleKey, `${CUSTOM_PREFIX}%`)))
        .groupBy(accessRoleMembers.roleKey),
    ]);
    const counts = new Map<string, number>([
      [EVERYONE_ROLE, Number(active[0]?.total ?? 0)],
      ['identity.department-head', Number(departmentHeads[0]?.total ?? 0)],
      ['identity.team-lead', Number(teamLeads[0]?.total ?? 0)],
    ]);
    for (const row of [...grants, ...custom]) counts.set(row.roleKey, Number(row.total));
    return counts;
  }

  private async assertNameFree(tx: ModuleTransaction, tenantId: string, name: string, exceptKey: string | null): Promise<void> {
    if (builtinRoles.some(role => role.name === name)) throw new DomainError(409, 'ACCESS_ROLE_NAME_TAKEN', `“${name}”是内置角色名称`);
    const [taken] = await tx.select({ key: accessRoles.key }).from(accessRoles).where(and(
      eq(accessRoles.tenantId, tenantId), eq(accessRoles.name, name), like(accessRoles.key, `${CUSTOM_PREFIX}%`),
    ));
    if (taken && taken.key !== exceptKey) throw new DomainError(409, 'ACCESS_ROLE_NAME_TAKEN', `已存在名为“${name}”的角色`);
  }

  private async requireAdmin(actor: Actor, db: Executor): Promise<void> {
    if (!await hasOrganizationAdmin(db, actor)) throw new DomainError(403, 'ORG_ADMIN_REQUIRED', '该操作需要组织管理员权限');
  }

  private async audit(tx: ModuleTransaction, actor: Actor, action: string, details: Record<string, unknown>): Promise<void> {
    await tx.insert(auditEvents).values({ tenantId: actor.tenantId, actorId: actor.personId, action, entityId: actor.tenantId, details });
  }
}

function validCapabilities(values: string[]): AccessCapability[] {
  return ALL_CAPABILITIES.filter(capability => values.includes(capability));
}

function unique(values: AccessCapability[]): AccessCapability[] {
  return ALL_CAPABILITIES.filter(capability => values.includes(capability));
}

function conflict(): DomainError {
  return new DomainError(409, 'ACCESS_ROLE_VERSION_CONFLICT', '角色已被其他操作更新，请刷新后重试');
}

function notFound(): DomainError {
  return new DomainError(404, 'ACCESS_ROLE_NOT_FOUND', '角色不存在');
}
