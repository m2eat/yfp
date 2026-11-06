import { randomUUID } from 'node:crypto';
import * as lark from '@larksuiteoapi/node-sdk';
import { and, asc, desc, eq, inArray, not, sql } from 'drizzle-orm';
import type {
  Actor,
  DirectorySyncView,
  ProjectChatBindingInput,
  ProjectChatBindingView,
  ProjectDeliveryView,
  ProjectIntegrationView,
  VisibleChatView,
} from '@yfp/contracts';
import type { Runtime } from '@yfp/database';
import {
  departments,
  directoryProfiles,
  directorySyncStates,
  externalIdentities,
  feishuChats,
  feishuChatSyncStates,
  notificationDeliveries,
  notifications,
  people,
  projectChatBindings,
  tenants,
} from '@yfp/database';
import { DomainError } from './errors.js';
import { advanceAuthorizationVersion, organizationAdminPredicate } from './grants.js';
import type { WorkService } from './work.js';
import { assertAuthorizationWriteTransaction, assertModuleTransaction, tenantTransaction, type ModuleTransaction } from './tenant-transaction.js';
import { enqueueModuleJob, moduleJobOutcomeTransaction, quarantineModuleJob, requireModuleJob, type ModuleJobExecution } from './module-jobs.js';

type DirectoryConfig = { appId: string; appSecret: string; tenantKey: string };
type Transaction = ModuleTransaction;
type JobRecord = { id: string; tenantId: string; payload: Record<string, unknown> };
type DirectorySdk = {
  contact: {
    scope: { list(request: { params: Record<string, unknown> }): Promise<unknown> };
    department: {
      get(request: { path: Record<string, unknown>; params: Record<string, unknown> }): Promise<unknown>;
      children(request: { path: Record<string, unknown>; params: Record<string, unknown> }): Promise<unknown>;
    };
    user: {
      findByDepartment(request: { params: Record<string, unknown> }): Promise<unknown>;
      get(request: { path: Record<string, unknown>; params: Record<string, unknown> }): Promise<unknown>;
    };
  };
  im: { v1: { chat: { list(request: { params: Record<string, unknown> }): Promise<unknown> } } };
};
type DirectoryUser = {
  departmentIds: string[];
  employmentStatus: 'active' | 'inactive' | 'unknown';
  jobTitle: string;
  leaderUserId: string | null;
  name: string;
  openId: string;
  userId: string;
};
type DirectoryDepartment = {
  feishuId: string;
  leaderUserId: string | null;
  name: string;
  order: number;
  parentFeishuId: string | null;
};
/** The department tree when it could be read; `null` keeps the previous tree and syncs direct members only. */
type DepartmentSnapshot = { departments: DirectoryDepartment[] } | { departments: null; warning: string };

const directoryPageSize = 50;
const chatPageSize = 50;

export class DirectoryService {
  private client: { appId: string; appSecret: string; instance: DirectorySdk } | null = null;

  constructor(
    private readonly runtime: Runtime,
    private readonly work?: WorkService,
  ) {}

  async getStatus(actor: Actor): Promise<DirectorySyncView> {
    await this.requireAdmin(actor);
    return this.directoryStatus(actor.tenantId);
  }

  async requestSync(actor: Actor): Promise<DirectorySyncView> {
    const config = directoryConfig();
    await tenantTransaction(this.runtime, actor, 'feishu', 'directory.request-sync', async tx => {
      await this.requireAdmin(actor, tx);
      if (!config) {
        await this.updateDirectoryState(actor.tenantId, {
          appId: null,
          coverageComplete: false,
          error: '飞书目录同步尚未配置：请提供应用凭据、租户标识并在飞书发布所需通讯录权限。',
          status: 'not_configured',
        }, tx);
        return;
      }
      if (!await this.matchesConfiguredTenant(actor.tenantId, config, tx)) {
        await this.updateDirectoryState(actor.tenantId, {
          appId: config.appId,
          coverageComplete: false,
          error: '当前租户未配置同一飞书应用，目录同步不会跨租户读取。',
          status: 'not_configured',
        }, tx);
        return;
      }
      const requestId = randomUUID();
      const job = await enqueueModuleJob(this.runtime, tx, {
        key: 'directory-sync',
        source: { owner: 'feishu', key: `directory-sync:${actor.tenantId}:${requestId}` },
        payload: {},
        dedupeKey: `directory-sync:${actor.tenantId}:${requestId}`,
      });
      await this.updateDirectoryState(actor.tenantId, {
        appId: config.appId,
        coverageComplete: false,
        error: null,
        jobId: job.id,
        lastAttemptAt: new Date().toISOString(),
        status: 'queued',
      }, tx);
    });
    return this.directoryStatus(actor.tenantId);
  }

  async processDirectorySync(): Promise<void> {
    const execution = requireModuleJob(this.runtime, 'directory-sync');
    if (Object.keys(execution.payload).length !== 0) {
      quarantineModuleJob('目录同步任务不接受业务负载。');
    }
    if (
      execution.sourceOwner !== 'feishu'
      || !execution.sourceKey.startsWith(`directory-sync:${execution.tenantId}:`)
    ) {
      quarantineModuleJob('目录同步任务不保留原始请求来源。');
    }
    const actor = this.requestActor(execution);
    const config = directoryConfig();
    const runnable = await tenantTransaction(
      this.runtime,
      actor,
      'feishu',
      'directory.process-sync',
      async tx => {
        await this.requireAdmin(actor, tx);
        if (!config) {
          await this.updateDirectoryJobState(execution, {
            appId: null,
            coverageComplete: false,
            error: '飞书目录同步尚未配置：缺少应用凭据或租户标识。',
            status: 'not_configured',
          }, ['queued', 'running'], tx);
          return false;
        }
        if (!await this.matchesConfiguredTenant(execution.tenantId, config, tx)) {
          await this.updateDirectoryJobState(execution, {
            appId: config.appId,
            coverageComplete: false,
            error: '当前租户未配置同一飞书应用，目录同步不会跨租户读取。',
            status: 'not_configured',
          }, ['queued', 'running'], tx);
          return false;
        }
        return this.updateDirectoryJobState(execution, {
          appId: config.appId,
          coverageComplete: false,
          error: null,
          lastAttemptAt: new Date().toISOString(),
          status: 'running',
        }, ['queued', 'running'], tx);
      },
    );
    if (!runnable || !config) return;

    let scope: { departmentIds: string[]; userIds: string[] };
    let directoryUsers: DirectoryUser[];
    let tree: DepartmentSnapshot;
    try {
      const client = this.clientFor(config);
      scope = await this.loadAuthorizedScope(client);
      tree = await this.loadDepartmentTree(client, scope.departmentIds).then(
        departments => ({ departments }),
        (error: unknown) => ({
          departments: null,
          warning: `未能读取部门结构，仅同步了授权部门的直属成员。${diagnostic(error, '请在飞书开放平台为应用开通部门信息读取权限。')}`,
        }),
      );
      const departmentIds = tree.departments ? tree.departments.map(department => department.feishuId) : scope.departmentIds;
      const discovered = new Map<string, DirectoryUser>();
      for (const departmentId of departmentIds) {
        const users = await this.loadDepartmentUsers(client, departmentId);
        for (const user of users) discovered.set(user.userId, user);
      }
      for (const userId of scope.userIds) {
        const user = await this.loadDirectUser(client, userId);
        discovered.set(user.userId, user);
      }
      directoryUsers = [...discovered.values()];
    } catch (error) {
      await this.setDirectoryOutcome(
        execution,
        error instanceof DomainError && error.code === 'FEISHU_DIRECTORY_INCOMPLETE' ? 'incomplete' : 'failed',
        diagnostic(error, '无法读取获授权的飞书目录。请核对通讯录权限、应用可用范围和发布状态。'),
      );
      return;
    }
    await this.applyDirectorySnapshot(execution, actor, config, scope.departmentIds, scope.userIds, directoryUsers, tree);
  }

  async getProjectIntegration(actor: Actor, projectId: string): Promise<ProjectIntegrationView> {
    const authorization = await this.workService().requireProject(actor, projectId);
    const canManage = authorization.membership.role === 'manager';
    const [directory, chatSync, bindings, recentDeliveries] = await Promise.all([
      this.directoryStatus(actor.tenantId),
      this.chatSyncStatus(actor.tenantId),
      this.runtime.db.select({ binding: projectChatBindings, chat: feishuChats }).from(projectChatBindings)
        .innerJoin(feishuChats, and(
          eq(feishuChats.tenantId, projectChatBindings.tenantId),
          eq(feishuChats.appId, projectChatBindings.appId),
          eq(feishuChats.chatId, projectChatBindings.chatId),
        ))
        .where(and(
          eq(projectChatBindings.tenantId, actor.tenantId),
          eq(projectChatBindings.projectId, projectId),
          eq(projectChatBindings.enabled, true),
        ))
        .orderBy(asc(projectChatBindings.createdAt)),
      canManage
        ? this.runtime.db.select({
          delivery: notificationDeliveries,
          kind: notifications.kind,
          personName: people.name,
          chatName: feishuChats.name,
        }).from(notificationDeliveries)
          .leftJoin(people, and(
            eq(people.tenantId, notificationDeliveries.tenantId),
            eq(people.id, notificationDeliveries.targetPersonId),
          ))
          .leftJoin(projectChatBindings, eq(projectChatBindings.id, notificationDeliveries.bindingId))
          .leftJoin(feishuChats, and(
            eq(feishuChats.tenantId, projectChatBindings.tenantId),
            eq(feishuChats.appId, projectChatBindings.appId),
            eq(feishuChats.chatId, projectChatBindings.chatId),
          ))
          .leftJoin(notifications, eq(notifications.id, notificationDeliveries.notificationId))
          .where(and(
            eq(notificationDeliveries.tenantId, actor.tenantId),
            eq(projectChatBindings.projectId, projectId),
          ))
          .orderBy(desc(notificationDeliveries.updatedAt))
          .limit(50)
        : Promise.resolve([]),
    ]);
    return {
      canManage,
      directory,
      chatSync,
      bindings: bindings.map(({ binding, chat }): ProjectChatBindingView => ({
        id: binding.id,
        purpose: binding.purpose,
        allowedEventKinds: binding.allowedEventKinds as ProjectChatBindingView['allowedEventKinds'],
        createdAt: binding.createdAt,
        chat: { chatId: chat.chatId, lastVerifiedAt: chat.lastVerifiedAt, name: chat.name },
      })),
      recentDeliveries: recentDeliveries.map(row => ({
        id: row.delivery.id,
        eventKey: row.delivery.eventKey,
        deliveryPart: row.delivery.deliveryPart === 'message' ? 'message' : 'attachment',
        kind: row.kind,
        status: row.delivery.status,
        error: row.delivery.error,
        targetType: row.delivery.targetType,
        targetLabel: row.delivery.targetType === 'person'
          ? row.personName ?? '已移除人员'
          : row.chatName ?? '已失效的项目群',
        createdAt: row.delivery.createdAt,
        updatedAt: row.delivery.updatedAt,
      } satisfies ProjectDeliveryView)),
    };
  }

  async listVisibleChats(actor: Actor, projectId: string): Promise<VisibleChatView[]> {
    await this.workService().requireProject(actor, projectId, true);
    const config = directoryConfig();
    if (!config) return [];
    const rows = await this.runtime.db.select({ chatId: feishuChats.chatId, lastVerifiedAt: feishuChats.lastVerifiedAt, name: feishuChats.name })
      .from(feishuChats)
      .where(and(
        eq(feishuChats.tenantId, actor.tenantId),
        eq(feishuChats.appId, config.appId),
        eq(feishuChats.active, true),
        eq(feishuChats.botVisible, true),
        eq(feishuChats.chatMode, 'group'),
      ))
      .orderBy(asc(feishuChats.name), asc(feishuChats.chatId));
    return rows;
  }

  async requestChatSync(actor: Actor, projectId: string): Promise<ProjectIntegrationView> {
    const work = this.workService();
    const config = directoryConfig();
    await tenantTransaction(this.runtime, actor, 'work', 'work.directory.request-chat-sync', async tx => {
      await work.requireProject(actor, projectId, true, tx);
      if (!config) {
        await this.updateChatSyncState(actor.tenantId, {
          appId: null,
          error: '机器人可见群同步尚未配置：请配置并发布带群聊读取权限的机器人应用。',
          status: 'not_configured',
        }, tx);
        return;
      }
      if (!await this.matchesConfiguredTenant(actor.tenantId, config, tx)) {
        await this.updateChatSyncState(actor.tenantId, {
          appId: config.appId,
          error: '当前租户未配置同一飞书应用，不能读取机器人可见群。',
          status: 'not_configured',
        }, tx);
        return;
      }
      const requestId = randomUUID();
      const job = await enqueueModuleJob(this.runtime, tx, {
        key: 'chat-sync',
        source: { owner: 'work', key: `chat-sync:${actor.tenantId}:${projectId}:${requestId}` },
        payload: { projectId },
        dedupeKey: `chat-sync:${actor.tenantId}:${projectId}:${requestId}`,
        participants: ['feishu'],
      });
      await this.updateChatSyncState(actor.tenantId, {
        appId: config.appId,
        error: null,
        jobId: job.id,
        lastAttemptAt: new Date().toISOString(),
        status: 'queued',
      }, tx);
    });
    return this.getProjectIntegration(actor, projectId);
  }

  async processChatSync(): Promise<void> {
    const work = this.workService();
    const execution = requireModuleJob(this.runtime, 'chat-sync');
    const projectId = stringValue(execution.payload.projectId);
    if (!projectId) quarantineModuleJob('群聊同步任务缺少有效项目标识。');
    if (
      execution.sourceOwner !== 'work'
      || !execution.sourceKey.startsWith(`chat-sync:${execution.tenantId}:${projectId}:`)
    ) {
      quarantineModuleJob('群聊同步任务不保留原始项目协作来源。');
    }

    const actor = this.requestActor(execution);
    const config = directoryConfig();
    const runnable = await tenantTransaction(
      this.runtime,
      actor,
      'work',
      'work.directory.process-chat-sync',
      async tx => {
        await work.requireProject(actor, projectId, true, tx);
        if (!config) {
          await this.updateChatJobState(execution, {
            appId: null,
            error: '机器人可见群同步尚未配置：缺少应用凭据或租户标识。',
            status: 'not_configured',
          }, ['queued', 'running'], tx);
          return false;
        }
        if (!await this.matchesConfiguredTenant(execution.tenantId, config, tx)) {
          await this.updateChatJobState(execution, {
            appId: config.appId,
            error: '当前租户未配置同一飞书应用，不能读取机器人可见群。',
            status: 'not_configured',
          }, ['queued', 'running'], tx);
          return false;
        }
        return this.updateChatJobState(execution, {
          appId: config.appId,
          error: null,
          lastAttemptAt: new Date().toISOString(),
          status: 'running',
        }, ['queued', 'running'], tx);
      },
    );
    if (!runnable || !config) return;

    let visibleChats: Array<{ chatId: string; name: string }>;
    try {
      visibleChats = await this.loadVisibleChats(this.clientFor(config));
    } catch (error) {
      await this.setChatOutcome(
        execution,
        diagnostic(error, '无法读取机器人可见群。请核对机器人群聊读取权限、可用范围和发布状态。'),
      );
      return;
    }
    await this.applyChatSnapshot(execution, actor, projectId, config, visibleChats);
  }

  async settleDirectoryJob(tx: ModuleTransaction, job: JobRecord, reason: string): Promise<void> {
    if (Object.keys(job.payload).length !== 0) return;
    await tx.update(directorySyncStates).set({
      error: reason,
      status: 'failed',
      updatedAt: new Date().toISOString(),
    }).where(and(
      eq(directorySyncStates.tenantId, job.tenantId),
      eq(directorySyncStates.jobId, job.id),
      inArray(directorySyncStates.status, ['queued', 'running']),
    ));
  }

  async settleChatJob(tx: ModuleTransaction, job: JobRecord, reason: string): Promise<void> {
    if (!stringValue(job.payload.projectId)) return;
    await tx.update(feishuChatSyncStates).set({
      error: reason,
      status: 'failed',
      updatedAt: new Date().toISOString(),
    }).where(and(
      eq(feishuChatSyncStates.tenantId, job.tenantId),
      eq(feishuChatSyncStates.jobId, job.id),
      inArray(feishuChatSyncStates.status, ['queued', 'running']),
    ));
  }

  async bindProjectChat(actor: Actor, projectId: string, input: ProjectChatBindingInput): Promise<ProjectChatBindingView> {
    const work = this.workService();
    const config = directoryConfig();
    if (!config) throw new DomainError(503, 'FEISHU_NOT_CONFIGURED', '飞书机器人尚未配置，不能绑定项目群');
    return tenantTransaction(this.runtime, actor, 'work', 'work.directory.bind-project-chat', async tx => {
      await work.requireWritableProject(actor, projectId, true, tx);
      if (!await this.matchesConfiguredTenant(actor.tenantId, config, tx)) {
        throw new DomainError(503, 'FEISHU_NOT_CONFIGURED', '当前租户未配置同一飞书应用，不能绑定项目群。');
      }
      const [chat] = await tx.select().from(feishuChats).where(and(
        eq(feishuChats.tenantId, actor.tenantId),
        eq(feishuChats.appId, config.appId),
        eq(feishuChats.chatId, input.chatId),
        eq(feishuChats.active, true),
        eq(feishuChats.botVisible, true),
        eq(feishuChats.chatMode, 'group'),
      )).for('share');
      if (!chat) {
        throw new DomainError(409, 'CHAT_NOT_VERIFIED', '该群不在最近同步的机器人可见群中；请先同步后从列表选择。');
      }

      const [binding] = await tx.insert(projectChatBindings).values({
        id: randomUUID(),
        tenantId: actor.tenantId,
        projectId,
        appId: config.appId,
        chatId: chat.chatId,
        purpose: input.purpose,
        allowedEventKinds: [...new Set(input.allowedEventKinds)],
        createdBy: actor.personId,
      }).onConflictDoUpdate({
        target: [projectChatBindings.tenantId, projectChatBindings.projectId, projectChatBindings.chatId],
        set: { allowedEventKinds: [...new Set(input.allowedEventKinds)], enabled: true, purpose: input.purpose },
      }).returning();
      return {
        id: binding.id,
        purpose: binding.purpose,
        allowedEventKinds: binding.allowedEventKinds as ProjectChatBindingView['allowedEventKinds'],
        createdAt: binding.createdAt,
        chat: { chatId: chat.chatId, lastVerifiedAt: chat.lastVerifiedAt, name: chat.name },
      };
    });
  }

  async unbindProjectChat(actor: Actor, projectId: string, bindingId: string): Promise<void> {
    const work = this.workService();
    await tenantTransaction(this.runtime, actor, 'work', 'work.directory.unbind-project-chat', async tx => {
      await work.requireWritableProject(actor, projectId, true, tx);
      const [binding] = await tx.select({ id: projectChatBindings.id }).from(projectChatBindings).where(and(
        eq(projectChatBindings.id, bindingId),
        eq(projectChatBindings.tenantId, actor.tenantId),
        eq(projectChatBindings.projectId, projectId),
        eq(projectChatBindings.enabled, true),
      )).for('update');
      if (!binding) throw new DomainError(404, 'CHAT_BINDING_NOT_FOUND', '项目群绑定不存在或已解除');
      await tx.update(projectChatBindings).set({ enabled: false }).where(eq(projectChatBindings.id, binding.id));
    });
  }

  private async loadAuthorizedScope(client: DirectorySdk): Promise<{ departmentIds: string[]; userIds: string[] }> {
    const departments = new Set<string>();
    const users = new Set<string>();
    let pageToken: string | undefined;
    do {
      const payload = await client.contact.scope.list({
        params: { department_id_type: 'open_department_id', page_size: 100, page_token: pageToken, user_id_type: 'user_id' },
      });
      const data = successfulData(payload, '飞书拒绝了通讯录授权范围请求');
      for (const id of stringArray(data.department_ids)) departments.add(id);
      for (const id of stringArray(data.user_ids)) users.add(id);
      const next = stringValue(data.page_token);
      if (data.has_more === true && !next) throw new DomainError(502, 'FEISHU_DIRECTORY_INCOMPLETE', '飞书目录授权范围分页缺少下一页标识，未采用不完整结果');
      pageToken = next;
      if (data.has_more !== true) pageToken = undefined;
    } while (pageToken);
    return { departmentIds: [...departments], userIds: [...users] };
  }

  /** The authorized departments and all of their descendants. */
  private async loadDepartmentTree(client: DirectorySdk, scopeDepartmentIds: string[]): Promise<DirectoryDepartment[]> {
    const found = new Map<string, DirectoryDepartment>();
    const params = { department_id_type: 'open_department_id', user_id_type: 'user_id' };
    for (const departmentId of scopeDepartmentIds) {
      const payload = await client.contact.department.get({ path: { department_id: departmentId }, params });
      const root = readDirectoryDepartment(successfulData(payload, '飞书拒绝了部门信息请求').department, departmentId);
      if (!root) throw new DomainError(502, 'FEISHU_DIRECTORY_INCOMPLETE', '飞书部门记录缺少名称，未采用不完整结果');
      found.set(root.feishuId, root);
      let pageToken: string | undefined;
      do {
        const children = await client.contact.department.children({
          path: { department_id: departmentId },
          params: { ...params, fetch_child: true, page_size: directoryPageSize, page_token: pageToken },
        });
        const data = successfulData(children, '飞书拒绝了子部门请求');
        for (const item of Array.isArray(data.items) ? data.items : []) {
          if (objectValue(objectValue(item)?.status)?.is_deleted === true) continue;
          const department = readDirectoryDepartment(item);
          if (!department) throw new DomainError(502, 'FEISHU_DIRECTORY_INCOMPLETE', '飞书子部门记录缺少标识或名称，未采用不完整结果');
          found.set(department.feishuId, department);
        }
        const next = stringValue(data.page_token);
        if (data.has_more === true && !next) throw new DomainError(502, 'FEISHU_DIRECTORY_INCOMPLETE', '飞书子部门分页缺少下一页标识，未采用不完整结果');
        pageToken = data.has_more === true ? next : undefined;
      } while (pageToken);
    }
    return [...found.values()];
  }

  private async loadDepartmentUsers(client: DirectorySdk, departmentId: string): Promise<DirectoryUser[]> {
    const users: DirectoryUser[] = [];
    let pageToken: string | undefined;
    do {
      const payload = await client.contact.user.findByDepartment({
        params: {
          department_id: departmentId,
          department_id_type: 'open_department_id',
          page_size: directoryPageSize,
          page_token: pageToken,
          user_id_type: 'user_id',
        },
      });
      const data = successfulData(payload, '飞书拒绝了部门直属用户请求');
      const items = Array.isArray(data.items) ? data.items : [];
      for (const item of items) {
        const user = readDirectoryUser(item);
        if (!user) throw new DomainError(502, 'FEISHU_DIRECTORY_INCOMPLETE', '飞书目录记录缺少稳定 user_id、open_id 或姓名，未采用不完整结果');
        users.push(user);
      }
      const next = stringValue(data.page_token);
      if (data.has_more === true && !next) throw new DomainError(502, 'FEISHU_DIRECTORY_INCOMPLETE', '飞书部门用户分页缺少下一页标识，未采用不完整结果');
      pageToken = data.has_more === true ? next : undefined;
    } while (pageToken);
    return users;
  }

  private async loadDirectUser(client: DirectorySdk, userId: string): Promise<DirectoryUser> {
    const payload = await client.contact.user.get({
      path: { user_id: userId },
      params: { department_id_type: 'open_department_id', user_id_type: 'user_id' },
    });
    const data = successfulData(payload, '飞书拒绝了获授权人员请求');
    const user = readDirectoryUser(data.user);
    if (!user) throw new DomainError(502, 'FEISHU_DIRECTORY_INCOMPLETE', '飞书获授权人员记录缺少稳定 user_id、open_id 或姓名，未采用不完整结果');
    return user;
  }

  private async loadVisibleChats(client: DirectorySdk): Promise<Array<{ chatId: string; name: string }>> {
    const chats = new Map<string, { chatId: string; name: string }>();
    let pageToken: string | undefined;
    do {
      const payload = await client.im.v1.chat.list({
        params: { page_size: chatPageSize, page_token: pageToken },
      });
      const data = successfulData(payload, '飞书拒绝了机器人可见群请求');
      const items = Array.isArray(data.items) ? data.items : [];
      for (const item of items) {
        const record = objectValue(item);
        const chatId = stringValue(record?.chat_id);
        const name = stringValue(record?.name);
        if (!chatId || !name) throw new DomainError(502, 'FEISHU_CHAT_INCOMPLETE', '飞书机器人可见群记录缺少群标识或名称，未采用不完整结果');
        chats.set(chatId, { chatId, name });
      }
      const next = stringValue(data.page_token);
      if (data.has_more === true && !next) throw new DomainError(502, 'FEISHU_CHAT_INCOMPLETE', '飞书群列表分页缺少下一页标识，未采用不完整结果');
      pageToken = data.has_more === true ? next : undefined;
    } while (pageToken);
    return [...chats.values()];
  }

  private async applyDirectorySnapshot(
    execution: ModuleJobExecution,
    actor: Actor,
    config: DirectoryConfig,
    departmentIds: string[],
    userIds: string[],
    directoryUsers: DirectoryUser[],
    tree: DepartmentSnapshot,
  ): Promise<void> {
    const tenantId = execution.tenantId;
    await tenantTransaction(
      this.runtime,
      actor,
      'feishu',
      'directory.apply-snapshot',
      async tx => {
        await this.requireAdmin(actor, tx);
        if (!await this.matchesConfiguredTenant(tenantId, config, tx)) {
          throw new DomainError(409, 'FEISHU_TENANT_CHANGED', '当前租户的飞书应用配置已变更，未应用过期的目录快照。');
        }
        await this.requireDirectoryJobState(execution, ['running'], tx);
        assertAuthorizationWriteTransaction(tx, tenantId);
        await advanceAuthorizationVersion(tx, tenantId);
        const now = new Date().toISOString();
      for (const source of directoryUsers) {
        const [existingProfile] = await tx.select().from(directoryProfiles).where(and(
          eq(directoryProfiles.tenantId, tenantId),
          eq(directoryProfiles.providerTenantKey, config.tenantKey),
          eq(directoryProfiles.appId, config.appId),
          eq(directoryProfiles.feishuUserId, source.userId),
        )).for('update');
        if (existingProfile) {
          const [person] = await tx.select({ id: people.id }).from(people).where(and(
            eq(people.tenantId, tenantId),
            eq(people.id, existingProfile.personId),
          )).for('update');
          if (!person) {
            throw new DomainError(409, 'FEISHU_DIRECTORY_IDENTITY_CONFLICT', '目录资料关联的人员已不存在，未更新收件人映射。');
          }
          const [identity] = await tx.select({
            id: externalIdentities.id,
            openId: externalIdentities.openId,
            providerTenantKey: externalIdentities.providerTenantKey,
          }).from(externalIdentities).where(and(
            eq(externalIdentities.tenantId, tenantId),
            eq(externalIdentities.personId, existingProfile.personId),
            eq(externalIdentities.appId, config.appId),
          )).for('update');
          if (!identity || identity.providerTenantKey !== config.tenantKey) {
            throw new DomainError(409, 'FEISHU_DIRECTORY_IDENTITY_CONFLICT', '目录资料关联的飞书身份不完整或属于另一租户，未更新收件人映射。');
          }
          if (identity.openId !== source.openId) {
            const [claimed] = await tx.select({ personId: externalIdentities.personId }).from(externalIdentities).where(and(
              eq(externalIdentities.providerTenantKey, config.tenantKey),
              eq(externalIdentities.appId, config.appId),
              eq(externalIdentities.openId, source.openId),
            )).for('update');
            if (claimed && claimed.personId !== existingProfile.personId) {
              throw new DomainError(409, 'FEISHU_DIRECTORY_IDENTITY_CONFLICT', '飞书 open_id 已关联到其他人员，未将目录资料合并或改写为错误收件人。');
            }
            await tx.update(externalIdentities).set({ openId: source.openId })
              .where(eq(externalIdentities.id, identity.id));
          }
          await tx.update(directoryProfiles).set({
            departmentIds: source.departmentIds,
            leaderUserId: source.leaderUserId,
            displayName: source.name,
            employmentStatus: source.employmentStatus,
            jobTitle: source.jobTitle,
            lastSeenAt: now,
            openId: source.openId,
          }).where(eq(directoryProfiles.id, existingProfile.id));
          await tx.update(people).set({
            jobTitle: source.jobTitle,
            name: source.name,
            ...(source.employmentStatus === 'inactive' ? { active: false } : {}),
          }).where(and(eq(people.tenantId, tenantId), eq(people.id, existingProfile.personId)));
          continue;
        }

        const [identity] = await tx.select({ personId: externalIdentities.personId }).from(externalIdentities).where(and(
          eq(externalIdentities.tenantId, tenantId),
          eq(externalIdentities.providerTenantKey, config.tenantKey),
          eq(externalIdentities.appId, config.appId),
          eq(externalIdentities.openId, source.openId),
        )).for('update');
        let personId = identity?.personId;
        if (!personId) {
          personId = randomUUID();
          await tx.insert(people).values({
            id: personId,
            tenantId,
            name: source.name,
            jobTitle: source.jobTitle,
            active: source.employmentStatus !== 'inactive',
          });
          await tx.insert(externalIdentities).values({
            id: randomUUID(),
            tenantId,
            personId,
            providerTenantKey: config.tenantKey,
            appId: config.appId,
            openId: source.openId,
          });
        } else {
          const [person] = await tx.select({ id: people.id }).from(people).where(and(
            eq(people.tenantId, tenantId),
            eq(people.id, personId),
          )).for('update');
          if (!person) {
            throw new DomainError(409, 'FEISHU_DIRECTORY_IDENTITY_CONFLICT', '飞书身份关联的人员已不存在，未更新收件人映射。');
          }
          await tx.update(people).set({
            jobTitle: source.jobTitle,
            name: source.name,
            ...(source.employmentStatus === 'inactive' ? { active: false } : {}),
          }).where(and(eq(people.tenantId, tenantId), eq(people.id, personId)));
        }
        await tx.insert(directoryProfiles).values({
          id: randomUUID(),
          tenantId,
          personId,
          providerTenantKey: config.tenantKey,
          appId: config.appId,
          feishuUserId: source.userId,
          openId: source.openId,
          displayName: source.name,
          jobTitle: source.jobTitle,
          departmentIds: source.departmentIds,
          leaderUserId: source.leaderUserId,
          employmentStatus: source.employmentStatus,
          lastSeenAt: now,
        });
      }
        if (tree.departments) await applyDepartmentTree(tx, tenantId, config.appId, tree.departments, now);
        await applyDirectoryReporting(tx, tenantId, config.appId, Boolean(tree.departments));
        await this.updateDirectoryJobState(execution, {
          appId: config.appId,
          coverageComplete: true,
          error: tree.departments ? null : tree.warning,
          lastSuccessAt: now,
          observedDepartments: tree.departments?.length ?? departmentIds.length,
          observedUsers: directoryUsers.length,
          scopeDepartmentIds: departmentIds,
          scopeUserIds: userIds,
          status: 'succeeded',
        }, ['running'], tx);
      },
      { authorization: 'write' },
    );
  }
  private async applyChatSnapshot(
    execution: ModuleJobExecution,
    actor: Actor,
    projectId: string,
    config: DirectoryConfig,
    visibleChats: Array<{ chatId: string; name: string }>,
  ): Promise<void> {
    await tenantTransaction(
      this.runtime,
      actor,
      'work',
      'work.directory.apply-chat-snapshot',
      async tx => {
        await this.workService().requireProject(actor, projectId, true, tx);
        if (!await this.matchesConfiguredTenant(execution.tenantId, config, tx)) {
          throw new DomainError(409, 'FEISHU_TENANT_CHANGED', '当前租户的飞书应用配置已变更，未应用过期的群聊快照。');
        }
        await this.requireChatJobState(execution, ['running'], tx);
        const now = new Date().toISOString();
        const observedIds = visibleChats.map(chat => chat.chatId);
        for (const chat of visibleChats) {
          await tx.insert(feishuChats).values({
            id: randomUUID(),
            tenantId: execution.tenantId,
            appId: config.appId,
            chatId: chat.chatId,
            name: chat.name,
            chatMode: 'group',
            botVisible: true,
            active: true,
            lastVerifiedAt: now,
          }).onConflictDoUpdate({
            target: [feishuChats.tenantId, feishuChats.appId, feishuChats.chatId],
            set: { active: true, botVisible: true, lastVerifiedAt: now, name: chat.name },
          });
        }
        if (observedIds.length > 0) {
          await tx.update(feishuChats).set({ active: false }).where(and(
            eq(feishuChats.tenantId, execution.tenantId),
            eq(feishuChats.appId, config.appId),
            not(inArray(feishuChats.chatId, observedIds)),
          ));
        } else {
          await tx.update(feishuChats).set({ active: false }).where(and(
            eq(feishuChats.tenantId, execution.tenantId),
            eq(feishuChats.appId, config.appId),
          ));
        }
        await this.updateChatJobState(execution, {
          appId: config.appId,
          error: null,
          lastSuccessAt: now,
          status: 'succeeded',
        }, ['running'], tx);
      },
    );
  }

  private workService(): WorkService {
    if (!this.work) {
      throw new DomainError(503, 'WORK_NOT_AVAILABLE', '当前部署未启用项目协作，不能处理项目飞书集成。');
    }
    return this.work;
  }

  private requestActor(execution: ModuleJobExecution): Actor {
    const authority = execution.authority;
    if (!('personId' in authority) || execution.sourceActorId !== authority.personId) {
      quarantineModuleJob('同步任务不保留原始请求操作者。');
    }
    return authority;
  }

  private async requireDirectoryJobState(
    execution: ModuleJobExecution,
    statuses: readonly ('queued' | 'running')[],
    tx: ModuleTransaction,
  ): Promise<void> {
    const [state] = await tx.select({ tenantId: directorySyncStates.tenantId }).from(directorySyncStates).where(and(
      eq(directorySyncStates.tenantId, execution.tenantId),
      eq(directorySyncStates.jobId, execution.id),
      inArray(directorySyncStates.status, [...statuses]),
    )).for('update');
    if (!state) quarantineModuleJob('目录同步状态不再绑定当前业务任务。');
  }

  private async requireChatJobState(
    execution: ModuleJobExecution,
    statuses: readonly ('queued' | 'running')[],
    tx: ModuleTransaction,
  ): Promise<void> {
    const [state] = await tx.select({ tenantId: feishuChatSyncStates.tenantId }).from(feishuChatSyncStates).where(and(
      eq(feishuChatSyncStates.tenantId, execution.tenantId),
      eq(feishuChatSyncStates.jobId, execution.id),
      inArray(feishuChatSyncStates.status, [...statuses]),
    )).for('update');
    if (!state) quarantineModuleJob('群聊同步状态不再绑定当前业务任务。');
  }

  private async updateDirectoryJobState(
    execution: ModuleJobExecution,
    values: Partial<Omit<typeof directorySyncStates.$inferInsert, 'tenantId' | 'updatedAt'>>,
    statuses: readonly ('queued' | 'running')[],
    tx: ModuleTransaction,
  ): Promise<boolean> {
    const [updated] = await tx.update(directorySyncStates).set({
      ...values,
      updatedAt: new Date().toISOString(),
    }).where(and(
      eq(directorySyncStates.tenantId, execution.tenantId),
      eq(directorySyncStates.jobId, execution.id),
      inArray(directorySyncStates.status, [...statuses]),
    )).returning({ tenantId: directorySyncStates.tenantId });
    return Boolean(updated);
  }

  private async updateChatJobState(
    execution: ModuleJobExecution,
    values: Partial<Omit<typeof feishuChatSyncStates.$inferInsert, 'tenantId' | 'updatedAt'>>,
    statuses: readonly ('queued' | 'running')[],
    tx: ModuleTransaction,
  ): Promise<boolean> {
    const [updated] = await tx.update(feishuChatSyncStates).set({
      ...values,
      updatedAt: new Date().toISOString(),
    }).where(and(
      eq(feishuChatSyncStates.tenantId, execution.tenantId),
      eq(feishuChatSyncStates.jobId, execution.id),
      inArray(feishuChatSyncStates.status, [...statuses]),
    )).returning({ tenantId: feishuChatSyncStates.tenantId });
    return Boolean(updated);
  }

  private async setDirectoryOutcome(
    execution: ModuleJobExecution,
    status: 'incomplete' | 'failed',
    error: string,
  ): Promise<void> {
    await moduleJobOutcomeTransaction(this.runtime, tx => this.updateDirectoryJobState(execution, {
      coverageComplete: false,
      error,
      status,
    }, ['queued', 'running'], tx));
  }

  private async setChatOutcome(execution: ModuleJobExecution, error: string): Promise<void> {
    await moduleJobOutcomeTransaction(this.runtime, tx => this.updateChatJobState(execution, {
      error,
      status: 'failed',
    }, ['queued', 'running'], tx));
  }

  private async requireAdmin(actor: Actor, tx?: Transaction): Promise<void> {
    const db = tx ?? this.runtime.db;
    const [person] = await db.select({ id: people.id }).from(people).where(and(
      eq(people.tenantId, actor.tenantId),
      eq(people.id, actor.personId),
      eq(people.active, true),
      organizationAdminPredicate(actor.tenantId, actor.personId),
    ));
    if (!person) throw new DomainError(403, 'ADMIN_REQUIRED', '此操作需要组织管理员权限');
  }

  private async matchesConfiguredTenant(tenantId: string, config: DirectoryConfig, tx: Transaction): Promise<boolean> {
    const [tenant] = await tx.select({ tenantKey: tenants.feishuTenantKey }).from(tenants)
      .where(eq(tenants.id, tenantId));
    return tenant?.tenantKey === config.tenantKey;
  }

  private async directoryStatus(tenantId: string): Promise<DirectorySyncView> {
    const config = directoryConfig();
    const [state] = await this.runtime.db.select().from(directorySyncStates).where(eq(directorySyncStates.tenantId, tenantId));
    return {
      configured: Boolean(config),
      coverageComplete: state?.coverageComplete ?? false,
      error: state?.error ?? (config ? null : '飞书目录同步尚未配置'),
      lastAttemptAt: state?.lastAttemptAt ?? null,
      lastSuccessAt: state?.lastSuccessAt ?? null,
      observedDepartments: state?.observedDepartments ?? 0,
      observedUsers: state?.observedUsers ?? 0,
      status: state?.status ?? (config ? 'never' : 'not_configured'),
    };
  }

  private async chatSyncStatus(tenantId: string): Promise<ProjectIntegrationView['chatSync']> {
    const config = directoryConfig();
    const [state] = await this.runtime.db.select().from(feishuChatSyncStates).where(eq(feishuChatSyncStates.tenantId, tenantId));
    return {
      configured: Boolean(config),
      error: state?.error ?? (config ? null : '机器人可见群同步尚未配置'),
      lastAttemptAt: state?.lastAttemptAt ?? null,
      lastSuccessAt: state?.lastSuccessAt ?? null,
      status: state?.status ?? (config ? 'never' : 'not_configured'),
    };
  }

  private async updateDirectoryState(
    tenantId: string,
    values: Partial<Omit<typeof directorySyncStates.$inferInsert, 'tenantId' | 'updatedAt'>>,
    tx: Transaction,
  ): Promise<void> {
    assertModuleTransaction(tx, tenantId, 'feishu');
    await tx.insert(directorySyncStates).values({ tenantId, ...values, updatedAt: new Date().toISOString() })
      .onConflictDoUpdate({ target: directorySyncStates.tenantId, set: { ...values, updatedAt: new Date().toISOString() } });
  }

  private async updateChatSyncState(
    tenantId: string,
    values: Partial<Omit<typeof feishuChatSyncStates.$inferInsert, 'tenantId' | 'updatedAt'>>,
    tx: Transaction,
  ): Promise<void> {
    assertModuleTransaction(tx, tenantId, 'feishu');
    await tx.insert(feishuChatSyncStates).values({ tenantId, ...values, updatedAt: new Date().toISOString() })
      .onConflictDoUpdate({ target: feishuChatSyncStates.tenantId, set: { ...values, updatedAt: new Date().toISOString() } });
  }

  private clientFor(config: DirectoryConfig): DirectorySdk {
    if (!this.client || this.client.appId !== config.appId || this.client.appSecret !== config.appSecret) {
      this.client = {
        appId: config.appId,
        appSecret: config.appSecret,
        instance: new lark.Client({
          appId: config.appId,
          appSecret: config.appSecret,
          appType: lark.AppType.SelfBuild,
          domain: lark.Domain.Feishu,
          loggerLevel: lark.LoggerLevel.fatal,
        }) as unknown as DirectorySdk,
      };
    }
    return this.client.instance;
  }
}

function directoryConfig(): DirectoryConfig | null {
  const appId = process.env.FEISHU_APP_ID?.trim();
  const appSecret = process.env.FEISHU_APP_SECRET?.trim();
  const tenantKey = process.env.FEISHU_TENANT_KEY?.trim();
  if (!appId || !appSecret || !tenantKey) return null;
  return { appId, appSecret, tenantKey };
}

function successfulData(payload: unknown, fallback: string): Record<string, unknown> {
  const response = objectValue(payload);
  const code = response?.code;
  const data = objectValue(response?.data);
  if (code !== 0 || !data) {
    const upstream = typeof code === 'number' && Number.isSafeInteger(code) ? `（飞书错误码 ${code}）` : '';
    throw new DomainError(502, 'FEISHU_INTEGRATION_FAILED', `${fallback}${upstream}`);
  }
  return data;
}

function objectValue(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}


function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
}

function readDirectoryUser(value: unknown): DirectoryUser | null {
  const record = objectValue(value);
  const userId = stringValue(record?.user_id);
  const openId = stringValue(record?.open_id);
  const name = stringValue(record?.name);
  if (!userId || !openId || !name) return null;
  const status = objectValue(record?.status);
  const inactive = status?.is_resigned === true || status?.is_frozen === true || status?.is_exited === true;
  return {
    userId,
    openId,
    name,
    jobTitle: stringValue(record?.job_title) ?? '',
    leaderUserId: stringValue(record?.leader_user_id) ?? null,
    departmentIds: stringArray(record?.department_ids),
    employmentStatus: inactive ? 'inactive' : status?.is_activated === true ? 'active' : 'unknown',
  };
}

function readDirectoryDepartment(value: unknown, fallbackId?: string): DirectoryDepartment | null {
  const record = objectValue(value);
  const feishuId = stringValue(record?.open_department_id) ?? fallbackId;
  const name = stringValue(record?.name);
  if (!feishuId || !name) return null;
  const parent = stringValue(record?.parent_department_id);
  const order = Number(stringValue(record?.order) ?? 0);
  return {
    feishuId,
    name,
    parentFeishuId: parent && parent !== feishuId ? parent : null,
    leaderUserId: stringValue(record?.leader_user_id) ?? null,
    order: Number.isSafeInteger(order) ? order : 0,
  };
}

/** Upserts the department tree; departments that left the authorized scope stay as inactive history. */
async function applyDepartmentTree(
  tx: Transaction,
  tenantId: string,
  appId: string,
  tree: DirectoryDepartment[],
  now: string,
): Promise<void> {
  const ids = new Map<string, string>();
  for (const department of tree) {
    const [row] = await tx.insert(departments).values({
      tenantId, appId, feishuDepartmentId: department.feishuId, name: department.name,
      sortOrder: department.order, active: true, lastSeenAt: now,
    }).onConflictDoUpdate({
      target: [departments.tenantId, departments.appId, departments.feishuDepartmentId],
      set: { name: department.name, sortOrder: department.order, active: true, lastSeenAt: now },
    }).returning({ id: departments.id });
    ids.set(department.feishuId, row!.id);
  }
  const leaders = await profilePeople(tx, tenantId, appId);
  for (const department of tree) {
    await tx.update(departments).set({
      parentId: department.parentFeishuId ? ids.get(department.parentFeishuId) ?? null : null,
      leaderId: department.leaderUserId ? leaders.get(department.leaderUserId) ?? null : null,
    }).where(and(eq(departments.tenantId, tenantId), eq(departments.id, ids.get(department.feishuId)!)));
  }
  await tx.update(departments).set({ active: false }).where(and(
    eq(departments.tenantId, tenantId),
    eq(departments.appId, appId),
    tree.length > 0 ? not(inArray(departments.feishuDepartmentId, tree.map(department => department.feishuId))) : undefined,
  ));
}

/** Directory user id → person id for this app's synced profiles. */
async function profilePeople(tx: Transaction, tenantId: string, appId: string): Promise<Map<string, string>> {
  const rows = await tx.select({ userId: directoryProfiles.feishuUserId, personId: directoryProfiles.personId })
    .from(directoryProfiles)
    .where(and(eq(directoryProfiles.tenantId, tenantId), eq(directoryProfiles.appId, appId)));
  return new Map(rows.map(row => [row.userId, row.personId]));
}

/**
 * Points each synced person at their Feishu leader and primary department. People whose manager an
 * administrator set by hand keep it.
 */
async function applyDirectoryReporting(tx: Transaction, tenantId: string, appId: string, withDepartments: boolean): Promise<void> {
  const profiles = await tx.select({
    personId: directoryProfiles.personId,
    userId: directoryProfiles.feishuUserId,
    leaderUserId: directoryProfiles.leaderUserId,
    departmentIds: directoryProfiles.departmentIds,
  }).from(directoryProfiles).where(and(eq(directoryProfiles.tenantId, tenantId), eq(directoryProfiles.appId, appId)));
  const personByUser = new Map(profiles.map(profile => [profile.userId, profile.personId]));
  const departmentRows = withDepartments
    ? await tx.select({ id: departments.id, feishuId: departments.feishuDepartmentId }).from(departments).where(and(
      eq(departments.tenantId, tenantId), eq(departments.appId, appId), eq(departments.active, true),
    ))
    : [];
  const departmentByFeishu = new Map(departmentRows.map(row => [row.feishuId, row.id]));
  for (const profile of profiles) {
    const leader = profile.leaderUserId ? personByUser.get(profile.leaderUserId) : undefined;
    const managerId = leader && leader !== profile.personId ? leader : null;
    await tx.update(people).set({ managerId, managerSource: 'directory' }).where(and(
      eq(people.tenantId, tenantId),
      eq(people.id, profile.personId),
      sql`${people.managerSource} is distinct from 'manual'`,
    ));
    if (withDepartments) {
      const departmentId = profile.departmentIds.map(id => departmentByFeishu.get(id)).find(Boolean) ?? null;
      await tx.update(people).set({ departmentId }).where(and(eq(people.tenantId, tenantId), eq(people.id, profile.personId)));
    }
  }
}

/** The Feishu leader a person follows when their manager is not set by hand. */
export async function directoryManager(tx: Transaction, tenantId: string, personId: string): Promise<string | null> {
  const [profile] = await tx.select({ appId: directoryProfiles.appId, leaderUserId: directoryProfiles.leaderUserId })
    .from(directoryProfiles)
    .where(and(eq(directoryProfiles.tenantId, tenantId), eq(directoryProfiles.personId, personId)))
    .orderBy(desc(directoryProfiles.lastSeenAt))
    .limit(1);
  if (!profile?.leaderUserId) return null;
  const [leader] = await tx.select({ personId: directoryProfiles.personId }).from(directoryProfiles).where(and(
    eq(directoryProfiles.tenantId, tenantId),
    eq(directoryProfiles.appId, profile.appId),
    eq(directoryProfiles.feishuUserId, profile.leaderUserId),
  ));
  return leader && leader.personId !== personId ? leader.personId : null;
}

function diagnostic(error: unknown, fallback: string): string {
  if (error instanceof DomainError) return error.message;
  return fallback;
}
