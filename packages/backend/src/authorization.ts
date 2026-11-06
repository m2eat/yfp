import {
  authorizationResourceActionSchema,
  membershipInputSchema,
  reportSettingsInputSchema,
  retentionRoleResourceTypes,
  type Actor,
  type AuthorizationCommandRequest,
  type AuthorizationCommandResult,
  type AuthorizationGrantView,
  type AuthorizationOverview,
  type AuthorizationRoleAction,
  type AuthorizationRoleView,
} from '@yfp/contracts';
import { auditEvents, people, roleGrants, tenants, type Runtime } from '@yfp/database';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { advanceAuthorizationVersion, hasOrganizationAdmin, setOrganizationAdminGrant } from './grants.js';
import { moduleTransaction } from './module-admission.js';
import type { BackendServiceKey, BackendServiceResolver, BackendServices } from './modules.js';

const retentionResourceTypes: readonly string[] = Object.values(retentionRoleResourceTypes);

export type AuthorizationResourceScope = { resourceId: string; scopeVersion: number; scopeId?: string };
export type AuthorizationScopeDescription = {
  name: string;
  status: 'current' | 'scheduled' | 'historical';
};

export type AuthorizationResourceOwner = {
  query(actor: Actor, scope: AuthorizationResourceScope): Promise<void>;
  single(actor: Actor, scope: AuthorizationResourceScope): Promise<void>;
  write(actor: Actor, scope: AuthorizationResourceScope): Promise<void>;
  reference(actor: Actor, scope: AuthorizationResourceScope): Promise<void>;
  history(actor: Actor, scope: AuthorizationResourceScope): Promise<void>;
  describeScope?(tenantId: string, scope: AuthorizationResourceScope): Promise<AuthorizationScopeDescription | null>;
  managedScopes?(actor: Actor): Promise<readonly AuthorizationResourceScope[]>;
};

export type AuthorizationRoleDeclaration = {
  key: string;
  name: string;
  owner: string;
  resourceType: string;
  actions: readonly AuthorizationRoleAction[];
  description: string;
};

export type AuthorizationResourceRegistration = {
  resourceType: string;
  contractVersion: number;
  actions: readonly string[];
  scopeVersions: readonly number[] | 'owner';
  owner: () => AuthorizationResourceOwner | undefined;
};

export type AuthorizationRegistry = {
  roles: readonly AuthorizationRoleDeclaration[];
  role(key: string): AuthorizationRoleDeclaration | undefined;
  resource(resourceType: string): AuthorizationResourceRegistration | undefined;
};

type GrantRow = {
  id: string;
  personId: string;
  personName: string;
  personActive: boolean;
  roleKey: string;
  resourceType: string;
  resourceId: string;
  scopeVersion: number;
  includeDescendants: boolean;
  validUntil: string | null;
  rowVersion: number;
};

export class AuthorizationService {
  constructor(
    private readonly runtime: Runtime,
    private readonly registry: AuthorizationRegistry,
    private readonly get: BackendServiceResolver,
  ) {}

  async overview(actor: Actor): Promise<AuthorizationOverview> {
    const [organizationAdmin, tenant] = await Promise.all([
      hasOrganizationAdmin(this.runtime.db, actor),
      this.tenant(actor.tenantId),
    ]);
    const grants = organizationAdmin
      ? await this.allGrants(actor.tenantId)
      : await this.managedWorkGrants(actor);
    const views = (await Promise.all(grants.map(grant => this.grantView(actor.tenantId, tenant.name, grant)))).filter(
      (grant): grant is AuthorizationGrantView => grant !== null,
    );
    return {
      authorizationVersion: tenant.authorizationVersion,
      roles: this.registry.roles.map(role => ({ ...role, actions: [...role.actions] })),
      grants: views,
    };
  }

  async command(actor: Actor, parsed: AuthorizationCommandRequest): Promise<AuthorizationCommandResult> {
    switch (parsed.kind) {
      case 'organization':
        return moduleTransaction(this.runtime, actor, 'identity', 'identity.organization_role', async tx => {
          if (!await hasOrganizationAdmin(tx, actor)) {
            throw new DomainError(403, 'ORG_ADMIN_REQUIRED', '该操作需要组织管理员权限');
          }
          const [person] = await tx.select().from(people).where(and(
            eq(people.tenantId, actor.tenantId),
            eq(people.id, parsed.personId),
          )).for('update');
          if (!person) throw new DomainError(404, 'PERSON_NOT_FOUND', '人员不存在');
          if (person.rowVersion !== parsed.expectedVersion) {
            throw new DomainError(409, 'PERSON_VERSION_CONFLICT', '人员资料已被其他操作更新，请刷新后重试');
          }
          const grantChanged = await setOrganizationAdminGrant(tx, actor, person.id, parsed.enabled);
          const [updated] = await tx.update(people).set({
            rowVersion: sql`${people.rowVersion} + 1`,
          }).where(and(
            eq(people.tenantId, actor.tenantId),
            eq(people.id, person.id),
            eq(people.rowVersion, parsed.expectedVersion),
          )).returning({ id: people.id });
          if (!updated) throw new DomainError(409, 'PERSON_VERSION_CONFLICT', '人员资料已被其他操作更新，请刷新后重试');
          if (grantChanged) {
            const authorizationVersion = await advanceAuthorizationVersion(tx, actor.tenantId);
            await tx.insert(auditEvents).values({
              tenantId: actor.tenantId,
              actorId: actor.personId,
              action: 'authorization.organization_admin_changed',
              entityId: person.id,
              details: { enabled: parsed.enabled },
            });
            return { authorizationVersion };
          }
          const [tenant] = await tx.select({ authorizationVersion: tenants.authorizationVersion }).from(tenants)
            .where(eq(tenants.id, actor.tenantId));
          if (!tenant) throw new DomainError(403, 'TENANT_NOT_FOUND', '当前租户不可用');
          return { authorizationVersion: tenant.authorizationVersion };
        }, { authorization: 'write' });
      case 'work.member':
        await this.service('administration').setMember(actor, parsed.projectId, membershipInputSchema.parse(parsed.input));
        break;
      case 'work.remove':
        await this.service('administration').removeMember(actor, parsed.projectId, parsed.personId, parsed.expectedVersion);
        break;
      case 'reports.policy':
        await this.service('reports').saveSettings(actor, parsed.teamId, reportSettingsInputSchema.parse(parsed.input));
        break;
    }
    return { authorizationVersion: (await this.tenant(actor.tenantId)).authorizationVersion };
  }

  async check(
    actor: Actor,
    resourceType: string,
    contractVersion: number,
    scope: AuthorizationResourceScope,
    action: string,
  ): Promise<{ allowed: true }> {
    const parsedAction = authorizationResourceActionSchema.safeParse(action);
    const resource = this.registry.resource(resourceType);
    if (!parsedAction.success || !resource || resource.contractVersion !== contractVersion
      || !resource.actions.includes(parsedAction.data)
      || !(resource.scopeVersions === 'owner' || resource.scopeVersions.includes(scope.scopeVersion))) {
      throw new DomainError(403, 'AUTHORIZATION_RESOURCE_DENIED', '资源类型、动作或版本不受支持，或当前无权访问');
    }
    const owner = resource.owner();
    if (!owner) {
      throw new DomainError(403, 'AUTHORIZATION_RESOURCE_DENIED', '资源类型、动作或版本不受支持，或当前无权访问');
    }
    try {
      await owner[parsedAction.data](actor, scope);
    } catch (error) {
      if (error instanceof DomainError && error.status === 404) {
        throw new DomainError(403, 'AUTHORIZATION_RESOURCE_DENIED', '资源类型、动作或版本不受支持，或当前无权访问');
      }
      throw error;
    }
    return { allowed: true };
  }

  private async managedWorkGrants(actor: Actor): Promise<GrantRow[]> {
    const resource = this.registry.resource('work.project');
    const owner = resource?.owner();
    const scopes = owner?.managedScopes;
    if (!resource || !scopes) {
      throw new DomainError(403, 'AUTHORIZATION_OVERVIEW_DENIED', '只有组织管理员或项目负责人可以查看可管理的授权范围');
    }
    const managed = await scopes(actor);
    const projectIds = [...new Set(managed.filter(scope => scope.scopeVersion === 0).map(scope => scope.resourceId))];
    if (projectIds.length === 0) {
      throw new DomainError(403, 'AUTHORIZATION_OVERVIEW_DENIED', '只有组织管理员或项目负责人可以查看可管理的授权范围');
    }
    return this.runtime.db.select({
      id: roleGrants.id,
      personId: roleGrants.personId,
      personName: people.name,
      personActive: people.active,
      roleKey: roleGrants.roleKey,
      resourceType: roleGrants.resourceType,
      resourceId: roleGrants.resourceId,
      scopeVersion: roleGrants.scopeVersion,
      includeDescendants: roleGrants.includeDescendants,
      validUntil: roleGrants.validUntil,
      rowVersion: roleGrants.rowVersion,
    }).from(roleGrants).innerJoin(people, and(
      eq(people.tenantId, roleGrants.tenantId),
      eq(people.id, roleGrants.personId),
    )).where(and(
      eq(roleGrants.tenantId, actor.tenantId),
      eq(roleGrants.resourceType, 'work.project'),
      eq(roleGrants.scopeVersion, 0),
      inArray(roleGrants.resourceId, projectIds),
    ));
  }

  private async allGrants(tenantId: string): Promise<GrantRow[]> {
    return this.runtime.db.select({
      id: roleGrants.id,
      personId: roleGrants.personId,
      personName: people.name,
      personActive: people.active,
      roleKey: roleGrants.roleKey,
      resourceType: roleGrants.resourceType,
      resourceId: roleGrants.resourceId,
      scopeVersion: roleGrants.scopeVersion,
      includeDescendants: roleGrants.includeDescendants,
      validUntil: roleGrants.validUntil,
      rowVersion: roleGrants.rowVersion,
    }).from(roleGrants).innerJoin(people, and(
      eq(people.tenantId, roleGrants.tenantId),
      eq(people.id, roleGrants.personId),
    )).where(eq(roleGrants.tenantId, tenantId));
  }

  private async grantView(tenantId: string, tenantName: string, grant: GrantRow): Promise<AuthorizationGrantView | null> {
    const role = this.registry.role(grant.roleKey);
    if (!role || role.resourceType !== grant.resourceType) return null;
    let resourceName = tenantName;
    let scopeStatus: AuthorizationScopeDescription['status'] = 'current';
    if (grant.resourceType === 'identity.organization' || retentionResourceTypes.includes(grant.resourceType)) {
      if (grant.resourceId !== tenantId || grant.scopeVersion !== 0) return null;
    } else {
      const resource = this.registry.resource(grant.resourceType);
      if (!resource || !(resource.scopeVersions === 'owner' || resource.scopeVersions.includes(grant.scopeVersion))) {
        return null;
      }
      const owner = resource.owner();
      try {
        const description = owner?.describeScope
          ? await owner.describeScope(tenantId, { resourceId: grant.resourceId, scopeVersion: grant.scopeVersion })
          : null;
        resourceName = description?.name ?? this.deletedResourceName(grant.resourceType);
        scopeStatus = description?.status ?? 'historical';
      } catch (error) {
        if (!(error instanceof DomainError) || error.code !== 'HISTORY_SEALED') throw error;
        resourceName = '已封存资源';
        scopeStatus = 'historical';
      }
    }
    return {
      id: grant.id,
      personId: grant.personId,
      personName: grant.personName,
      roleKey: grant.roleKey,
      resourceType: grant.resourceType,
      resourceId: grant.resourceId,
      scopeVersion: grant.scopeVersion,
      resourceName,
      includeDescendants: grant.includeDescendants,
      validUntil: grant.validUntil,
      rowVersion: grant.rowVersion,
      status: !grant.personActive
        ? 'inactive'
        : grant.validUntil !== null && Date.parse(grant.validUntil) <= Date.now()
          ? 'expired'
          : scopeStatus,
      managementPath: this.managementPath(grant.resourceType, grant.resourceId),
    };
  }


  private async tenant(tenantId: string): Promise<{ name: string; authorizationVersion: number }> {
    const [tenant] = await this.runtime.db.select({ name: tenants.name, authorizationVersion: tenants.authorizationVersion })
      .from(tenants).where(eq(tenants.id, tenantId));
    if (!tenant) throw new DomainError(403, 'TENANT_NOT_FOUND', '当前租户不可用');
    return tenant;
  }

  private service<K extends BackendServiceKey>(key: K): BackendServices[K] {
    try {
      return this.get(key);
    } catch {
      throw new DomainError(503, 'AUTHORIZATION_OWNER_UNAVAILABLE', '当前部署未提供所需的授权资源 owner');
    }
  }

  private managementPath(resourceType: string, resourceId: string): string {
    if (resourceType === 'identity.organization') return '/admin?tab=roles';
    if (retentionResourceTypes.includes(resourceType)) return '/governance?tab=retention';
    if (resourceType === 'work.project') return `/projects/${encodeURIComponent(resourceId)}/manage?tab=members`;
    if (resourceType === 'reports.team-policy') return `/reports?view=team&team=${encodeURIComponent(resourceId)}&settings=1`;
    return '/admin?tab=roles';
  }

  private deletedResourceName(resourceType: string): string {
    if (resourceType === 'work.project') return '已删除项目';
    if (resourceType === 'reports.team-policy') return '已删除报告策略';
    return '已删除资源';
  }

}
