import { randomBytes } from 'node:crypto';
import {
  codeRepositoryAssignmentSchema,
  createCodePlatformInstanceSchema,
  updateCodePlatformInstanceSchema,
  type Actor,
  type CodePlatformInstanceView,
  type CodeInstanceRepositoryList,
  type CodePlatformSettingsView,
  type CodeRepositoryAssignmentInput,
  type CodeRepositoryAssignmentView,
  type CodeWebhookDeliveryView,
  type CreateCodePlatformInstanceInput,
  type UpdateCodePlatformInstanceInput,
} from '@yfp/contracts';
import {
  auditEvents,
  codeConnections,
  codePlatformEncryptionAvailable,
  codePlatformInstances,
  codeRepositories,
  codeRepositoryAssignments,
  codeWebhookDeliveries,
  decryptCodePlatformCredential,
  encryptCodePlatformCredential,
  projects,
  type Runtime,
} from '@yfp/database';
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { hasOrganizationAdmin } from './grants.js';
import { getCodePlatform, listCodePlatforms } from './code-platform.js';
import { codePlatformAllowedOrigins, codePlatformAllowsAnyOrigin, codePlatformLoopbackAllowed, createCodeHttp, normalizeCodeInstanceUrl } from './code-platform-http.js';
import { existingRepositoryNamed, repositoryNamed } from './code-repositories.js';
import { moduleReadDatabase, tenantTransaction, type ModuleTransaction } from './tenant-transaction.js';

type Instance = typeof codePlatformInstances.$inferSelect;

const now = () => new Date().toISOString();
const checkFailure = '代码平台请求失败，请检查实例地址和令牌';

function instanceView(instance: Instance, connectionCount: number): CodePlatformInstanceView {
  return {
    id: instance.id, provider: instance.provider, name: instance.name, instanceUrl: instance.instanceUrl,
    version: instance.rowVersion, enabled: instance.enabled,
    credentialConfigured: Boolean(instance.credentialEncrypted), shareCredential: instance.shareCredential,
    webhookConfigured: Boolean(instance.webhookSecretEncrypted), webhookPath: `/api/v1/hooks/code/instances/${instance.id}`,
    checkedAt: instance.checkedAt, checkedAccount: instance.checkedAccount, checkError: instance.checkError, connectionCount,
  };
}

function encrypted(token: string): string {
  if (!codePlatformEncryptionAvailable()) throw new DomainError(503, 'CODE_PLATFORM_CREDENTIALS_UNAVAILABLE', '代码平台凭据加密密钥尚未配置');
  return encryptCodePlatformCredential(token);
}

/**
 * Organization-level code platform settings: the instances projects may connect repositories on, each with an
 * optional shared token and one webhook for all of its repositories. The deployment allowlist stays the upper bound.
 */
export class CodePlatformInstanceService {
  constructor(private readonly runtime: Runtime) {}

  async settings(actor: Actor): Promise<CodePlatformSettingsView> {
    await this.requireAdmin(actor);
    const db = moduleReadDatabase(this.runtime);
    const [instances, connections, assignments, openProjects] = await Promise.all([
      db.select().from(codePlatformInstances).where(eq(codePlatformInstances.tenantId, actor.tenantId))
        .orderBy(asc(codePlatformInstances.name), asc(codePlatformInstances.id)),
      db.select({ connection: codeConnections, projectName: projects.name, repository: codeRepositories.name }).from(codeConnections)
        .innerJoin(projects, and(eq(projects.tenantId, codeConnections.tenantId), eq(projects.id, codeConnections.projectId)))
        .innerJoin(codeRepositories, and(eq(codeRepositories.tenantId, codeConnections.tenantId), eq(codeRepositories.id, codeConnections.repositoryId)))
        .where(eq(codeConnections.tenantId, actor.tenantId))
        .orderBy(asc(projects.name), asc(codeConnections.name), asc(codeConnections.id)),
      this.assignmentRows(db, actor.tenantId),
      db.select({ id: projects.id, name: projects.name, key: projects.key }).from(projects)
        .where(and(eq(projects.tenantId, actor.tenantId), eq(projects.archived, false))).orderBy(asc(projects.name), asc(projects.id)),
    ]);
    const counts = new Map<string, number>();
    for (const { connection } of connections) counts.set(connection.instanceId, (counts.get(connection.instanceId) ?? 0) + 1);
    return {
      providers: listCodePlatforms(),
      credentialsReady: codePlatformEncryptionAvailable(),
      allowedOrigins: codePlatformAllowedOrigins(),
      anyOrigin: codePlatformAllowsAnyOrigin(),
      loopbackAllowed: codePlatformLoopbackAllowed(),
      instances: instances.map(instance => instanceView(instance, counts.get(instance.id) ?? 0)),
      connections: connections.map(({ connection, projectName, repository }) => ({
        id: connection.id, instanceId: connection.instanceId, projectId: connection.projectId, projectName,
        name: connection.name, repository, enabled: connection.enabled,
        usesSharedCredential: connection.credentialEncrypted.length === 0, checkedAt: connection.checkedAt, checkError: connection.checkError,
      })),
      assignments: assignments.map(assignmentView),
      projects: openProjects,
    };
  }

  /** Repositories the organization token can see on the instance, with the projects each is assigned to. */
  async repositories(actor: Actor, id: string, search: string): Promise<CodeInstanceRepositoryList> {
    await this.requireAdmin(actor);
    const db = moduleReadDatabase(this.runtime);
    const instance = await this.find(db, actor.tenantId, id);
    if (!instance.credentialEncrypted) throw new DomainError(409, 'CODE_PLATFORM_TOKEN_MISSING', '尚未配置组织令牌，无法读取仓库列表');
    let page: Awaited<ReturnType<ReturnType<typeof getCodePlatform>['listRepositories']>>;
    try {
      page = await getCodePlatform(instance.provider).listRepositories({
        instanceUrl: instance.instanceUrl, repository: '', token: decryptCodePlatformCredential(instance.credentialEncrypted),
      }, search.slice(0, 200));
    } catch (error) {
      throw error instanceof DomainError ? error : new DomainError(502, 'CODE_PLATFORM_REQUEST_FAILED', checkFailure);
    }
    // A listed repository matches its row by platform id once known, otherwise by name.
    const assigned = new Map<string, string[]>();
    for (const row of await this.assignmentRows(db, actor.tenantId, id)) {
      const key = row.externalId ? `id:${row.externalId}` : `name:${row.repository.toLowerCase()}`;
      assigned.set(key, [...assigned.get(key) ?? [], row.projectId]);
    }
    return {
      complete: page.complete,
      repositories: page.repositories.map(repository => ({
        ...repository, projectIds: assigned.get(`id:${repository.id}`) ?? assigned.get(`name:${repository.name.toLowerCase()}`) ?? [],
      })),
    };
  }

  /**
   * Sets which projects a repository is assigned to. A project keeps its assignment while one of its connections
   * reads the repository with the organization token.
   */
  async setAssignments(actor: Actor, id: string, input: CodeRepositoryAssignmentInput): Promise<CodeRepositoryAssignmentView[]> {
    const parsed = codeRepositoryAssignmentSchema.parse(input);
    const wanted = [...new Set(parsed.projectIds)];
    return tenantTransaction(this.runtime, actor, 'work', 'work.code_repository_assignment.set', async tx => {
      await this.requireAdmin(actor, tx);
      await this.lock(tx, actor.tenantId, id);
      const repository = wanted.length > 0
        ? await repositoryNamed(tx, actor.tenantId, id, parsed.repository)
        : await existingRepositoryNamed(tx, actor.tenantId, id, parsed.repository);
      if (!repository) return [];
      const current = await tx.select().from(codeRepositoryAssignments).where(and(
        eq(codeRepositoryAssignments.tenantId, actor.tenantId), eq(codeRepositoryAssignments.repositoryId, repository.id),
      )).for('update');
      if (wanted.length > 0) {
        const open = await tx.select({ id: projects.id }).from(projects)
          .where(and(eq(projects.tenantId, actor.tenantId), inArray(projects.id, wanted), eq(projects.archived, false)));
        if (open.length !== wanted.length) throw new DomainError(409, 'CODE_REPOSITORY_ASSIGNMENT_PROJECT_INVALID', '只能把仓库分配给未归档的项目');
      }
      const removed = current.filter(row => !wanted.includes(row.projectId));
      const added = wanted.filter(projectId => !current.some(row => row.projectId === projectId));
      if (removed.length > 0) {
        const [inUse] = await tx.select({ projectName: projects.name }).from(codeConnections)
          .innerJoin(projects, and(eq(projects.tenantId, codeConnections.tenantId), eq(projects.id, codeConnections.projectId)))
          .where(and(
            eq(codeConnections.tenantId, actor.tenantId), eq(codeConnections.instanceId, id), eq(codeConnections.credentialEncrypted, ''),
            inArray(codeConnections.projectId, removed.map(row => row.projectId)),
            eq(codeConnections.repositoryId, repository.id),
          )).limit(1);
        if (inUse) {
          throw new DomainError(409, 'CODE_REPOSITORY_ASSIGNMENT_IN_USE', `项目「${inUse.projectName}」正用组织令牌读取该仓库，请先让其改用项目自己的令牌`);
        }
        await tx.delete(codeRepositoryAssignments).where(inArray(codeRepositoryAssignments.id, removed.map(row => row.id)));
      }
      if (added.length > 0) {
        await tx.insert(codeRepositoryAssignments).values(added.map(projectId => ({
          tenantId: actor.tenantId, instanceId: id, repositoryId: repository.id, repository: repository.name, projectId, createdBy: actor.personId,
        })));
      }
      if (removed.length > 0 || added.length > 0) {
        await tx.insert(auditEvents).values({
          tenantId: actor.tenantId, actorId: actor.personId, action: 'code_repository.assignments_changed', entityId: id,
          details: { repository: repository.name, repositoryId: repository.id, addedProjectIds: added, removedProjectIds: removed.map(row => row.projectId) },
        });
      }
      return (await this.assignmentRows(tx, actor.tenantId, id)).filter(row => row.repositoryId === repository.id).map(assignmentView);
    });
  }

  async create(actor: Actor, input: CreateCodePlatformInstanceInput): Promise<CodePlatformInstanceView> {
    const parsed = createCodePlatformInstanceSchema.parse(input);
    getCodePlatform(parsed.provider);
    const instanceUrl = normalizeCodeInstanceUrl(parsed.instanceUrl);
    if (parsed.shareCredential && !parsed.token) throw new DomainError(400, 'CODE_PLATFORM_SHARED_TOKEN_REQUIRED', '共享组织令牌前请先填写令牌');
    return tenantTransaction(this.runtime, actor, 'work', 'work.code_platform_instance.create', async tx => {
      await this.requireAdmin(actor, tx);
      const [existing] = await tx.select({ id: codePlatformInstances.id }).from(codePlatformInstances).where(and(
        eq(codePlatformInstances.tenantId, actor.tenantId),
        eq(codePlatformInstances.provider, parsed.provider),
        eq(codePlatformInstances.instanceUrl, instanceUrl),
      ));
      if (existing) throw new DomainError(409, 'CODE_PLATFORM_INSTANCE_EXISTS', '该代码平台实例已添加');
      const [instance] = await tx.insert(codePlatformInstances).values({
        tenantId: actor.tenantId, provider: parsed.provider, name: parsed.name, instanceUrl,
        credentialEncrypted: parsed.token ? encrypted(parsed.token) : null,
        shareCredential: parsed.shareCredential, enabled: parsed.enabled, createdBy: actor.personId,
      }).returning();
      await this.audit(tx, actor, 'code_platform_instance.created', instance!);
      return instanceView(instance!, 0);
    });
  }

  async update(actor: Actor, id: string, input: UpdateCodePlatformInstanceInput): Promise<CodePlatformInstanceView> {
    const parsed = updateCodePlatformInstanceSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'work', 'work.code_platform_instance.update', async tx => {
      await this.requireAdmin(actor, tx);
      const current = await this.lock(tx, actor.tenantId, id);
      if (current.rowVersion !== parsed.version) throw new DomainError(409, 'CODE_PLATFORM_INSTANCE_VERSION_CONFLICT', '代码平台实例已被其他管理员更新，请刷新后重试');
      const credentialEncrypted = parsed.token ? encrypted(parsed.token) : parsed.clearToken ? null : current.credentialEncrypted;
      if (parsed.shareCredential && !credentialEncrypted) throw new DomainError(400, 'CODE_PLATFORM_SHARED_TOKEN_REQUIRED', '共享组织令牌前请先填写令牌');
      if (!parsed.shareCredential || !credentialEncrypted) {
        const [dependent] = await tx.select({ total: count() }).from(codeConnections).where(and(
          eq(codeConnections.tenantId, actor.tenantId), eq(codeConnections.instanceId, id), eq(codeConnections.credentialEncrypted, ''),
        ));
        if (dependent && dependent.total > 0) {
          throw new DomainError(409, 'CODE_PLATFORM_SHARED_TOKEN_IN_USE', `仍有 ${dependent.total} 个项目连接使用组织令牌，请先为它们配置各自的令牌`);
        }
      }
      const tokenChanged = credentialEncrypted !== current.credentialEncrypted;
      const [updated] = await tx.update(codePlatformInstances).set({
        name: parsed.name, credentialEncrypted, shareCredential: parsed.shareCredential, enabled: parsed.enabled,
        ...(tokenChanged ? { checkedAt: null, checkedAccount: null, checkError: null } : {}),
        rowVersion: sql`${codePlatformInstances.rowVersion} + 1`, updatedAt: now(),
      }).where(and(eq(codePlatformInstances.id, id), eq(codePlatformInstances.rowVersion, current.rowVersion))).returning();
      if (!updated) throw new DomainError(409, 'CODE_PLATFORM_INSTANCE_VERSION_CONFLICT', '代码平台实例已被其他管理员更新，请刷新后重试');
      await this.audit(tx, actor, 'code_platform_instance.updated', updated, { tokenChanged });
      return instanceView(updated, await this.connectionCount(tx, actor.tenantId, id));
    });
  }

  /** Reads the account behind the organization token; the result is kept on the instance. */
  async check(actor: Actor, id: string): Promise<CodePlatformInstanceView> {
    await this.requireAdmin(actor);
    const instance = await this.find(moduleReadDatabase(this.runtime), actor.tenantId, id);
    if (!instance.credentialEncrypted) throw new DomainError(409, 'CODE_PLATFORM_TOKEN_MISSING', '尚未配置组织令牌，无法测试');
    let checkedAccount: string | null = null;
    let checkError: string | null = null;
    try {
      const access = { instanceUrl: instance.instanceUrl, repository: '', token: decryptCodePlatformCredential(instance.credentialEncrypted) };
      try {
        const { data } = await createCodeHttp(access, instance.provider).json<{ login?: unknown; username?: unknown }>('user');
        const account = typeof data.login === 'string' ? data.login : typeof data.username === 'string' ? data.username : '';
        if (!account) checkError = '代码平台未返回令牌所属账号';
        else checkedAccount = account.slice(0, 200);
      } catch (error) {
        // A token scoped to repositories only may not read its account; reading repositories still proves it works.
        if (!(error instanceof DomainError) || error.code !== 'CODE_PLATFORM_HTTP_403') throw error;
        await getCodePlatform(instance.provider).listRepositories(access, '');
      }
    } catch (error) {
      checkError = error instanceof DomainError ? error.message : checkFailure;
    }
    const [updated] = await this.runtime.db.update(codePlatformInstances).set({ checkedAt: now(), checkedAccount, checkError })
      .where(and(eq(codePlatformInstances.tenantId, actor.tenantId), eq(codePlatformInstances.id, id), eq(codePlatformInstances.rowVersion, instance.rowVersion)))
      .returning();
    if (!updated) throw new DomainError(409, 'CODE_PLATFORM_INSTANCE_VERSION_CONFLICT', '代码平台实例已变化，请刷新后重试');
    return instanceView(updated, await this.connectionCount(this.runtime.db, actor.tenantId, id));
  }

  /** Creates or replaces the instance webhook secret; the plain secret is returned only here. */
  async rotateWebhookSecret(actor: Actor, id: string): Promise<{ secret: string; instance: CodePlatformInstanceView }> {
    const secret = randomBytes(24).toString('base64url');
    const instance = await tenantTransaction(this.runtime, actor, 'work', 'work.code_platform_instance.webhook_secret', async tx => {
      await this.requireAdmin(actor, tx);
      await this.lock(tx, actor.tenantId, id);
      const [updated] = await tx.update(codePlatformInstances).set({ webhookSecretEncrypted: encrypted(secret), updatedAt: now() })
        .where(and(eq(codePlatformInstances.tenantId, actor.tenantId), eq(codePlatformInstances.id, id))).returning();
      await this.audit(tx, actor, 'code_platform_instance.webhook_secret_rotated', updated!);
      return instanceView(updated!, await this.connectionCount(tx, actor.tenantId, id));
    });
    return { secret, instance };
  }

  async deliveries(actor: Actor, id: string): Promise<CodeWebhookDeliveryView[]> {
    await this.requireAdmin(actor);
    const rows = await moduleReadDatabase(this.runtime).select().from(codeWebhookDeliveries)
      .where(and(eq(codeWebhookDeliveries.tenantId, actor.tenantId), eq(codeWebhookDeliveries.instanceId, id)))
      .orderBy(desc(codeWebhookDeliveries.receivedAt)).limit(30);
    return rows.map(row => ({
      id: row.id, connectionId: row.connectionId, event: row.event, action: row.action, pullNumber: row.pullNumber,
      status: row.status, result: row.result, receivedAt: row.receivedAt,
    }));
  }

  private async assignmentRows(db: Runtime['db'] | ModuleTransaction, tenantId: string, instanceId?: string) {
    return db.select({
      instanceId: codeRepositoryAssignments.instanceId, repositoryId: codeRepositories.id, externalId: codeRepositories.externalId,
      repository: codeRepositories.name, projectId: codeRepositoryAssignments.projectId, projectName: projects.name,
    }).from(codeRepositoryAssignments)
      .innerJoin(codeRepositories, and(eq(codeRepositories.tenantId, codeRepositoryAssignments.tenantId), eq(codeRepositories.id, codeRepositoryAssignments.repositoryId)))
      .innerJoin(projects, and(eq(projects.tenantId, codeRepositoryAssignments.tenantId), eq(projects.id, codeRepositoryAssignments.projectId)))
      .where(and(eq(codeRepositoryAssignments.tenantId, tenantId), ...(instanceId ? [eq(codeRepositoryAssignments.instanceId, instanceId)] : [])))
      .orderBy(asc(codeRepositories.name), asc(projects.name));
  }

  private async find(db: Runtime['db'] | ModuleTransaction, tenantId: string, id: string): Promise<Instance> {
    const [instance] = await db.select().from(codePlatformInstances).where(and(eq(codePlatformInstances.tenantId, tenantId), eq(codePlatformInstances.id, id)));
    if (!instance) throw new DomainError(404, 'CODE_PLATFORM_INSTANCE_NOT_FOUND', '代码平台实例不存在');
    return instance;
  }

  private async lock(tx: ModuleTransaction, tenantId: string, id: string): Promise<Instance> {
    const [instance] = await tx.select().from(codePlatformInstances)
      .where(and(eq(codePlatformInstances.tenantId, tenantId), eq(codePlatformInstances.id, id))).for('update');
    if (!instance) throw new DomainError(404, 'CODE_PLATFORM_INSTANCE_NOT_FOUND', '代码平台实例不存在');
    return instance;
  }

  private async connectionCount(db: Runtime['db'] | ModuleTransaction, tenantId: string, id: string): Promise<number> {
    const [row] = await db.select({ total: count() }).from(codeConnections)
      .where(and(eq(codeConnections.tenantId, tenantId), eq(codeConnections.instanceId, id)));
    return row?.total ?? 0;
  }

  private async audit(tx: ModuleTransaction, actor: Actor, action: string, instance: Instance, extra: Record<string, unknown> = {}): Promise<void> {
    await tx.insert(auditEvents).values({
      tenantId: actor.tenantId, actorId: actor.personId, action, entityId: instance.id,
      details: {
        provider: instance.provider, instanceUrl: instance.instanceUrl, enabled: instance.enabled,
        shareCredential: instance.shareCredential, credentialConfigured: Boolean(instance.credentialEncrypted), ...extra,
      },
    });
  }

  private async requireAdmin(actor: Actor, db: Runtime['db'] | ModuleTransaction = moduleReadDatabase(this.runtime)): Promise<void> {
    if (!await hasOrganizationAdmin(db, actor)) throw new DomainError(403, 'ORG_ADMIN_REQUIRED', '该操作需要组织管理员权限');
  }
}

function assignmentView(row: { instanceId: string; repository: string; projectId: string; projectName: string }): CodeRepositoryAssignmentView {
  return { instanceId: row.instanceId, repository: row.repository, projectId: row.projectId, projectName: row.projectName };
}
