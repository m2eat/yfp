import {
  idSchema,
  type Actor,
  type ExternalOperationControlView,
  type ModuleBlocker,
  type ExternalOperationReconcileResult,
  type ExternalOperationSourceKind,
  type ExternalOperationView,
} from '@yfp/contracts';
import {
  auditEvents,
  externalOperationReceipts,
  externalOperations,
  notificationDeliveries,
  people,
  tenants,
  type ExternalOperationRecord,
  type Runtime,
  type TenantModuleExecutor,
} from '@yfp/database';
import { and, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { callbackConfig } from './feishu-callback-auth.js';
import {
  describeExternalOperation,
  projectExternalOperation,
  type ExternalOperationProjection,
} from './external-operations.js';
import { organizationAdminPredicate } from './grants.js';

type FeishuCredentialConfig = { appId: string; appSecret: string; tenantKey: string };
type VerificationStatus = 'verified' | 'unavailable' | 'deleted';
type OperationContext = { credentials: FeishuCredentialConfig | null; tenantKey: string | null };
type TenantTokenResult = { token: string } | { token: null; operation: ExternalOperationRecord };
type ExternalOperationMetadata = Pick<ExternalOperationRecord,
  | 'id' | 'owner' | 'action' | 'contractVersion' | 'contractHash' | 'moduleVersion'
  | 'sourceKind' | 'sourceId' | 'sourceOwner' | 'sourceJobId' | 'parentOperationId'
  | 'providerAppId' | 'providerTenantKey' | 'requestHash' | 'status' | 'reason' | 'externalId'
  | 'responseHash' | 'authorizedAt' | 'settledAt' | 'projectedAt' | 'projectionError'
  | 'externalReadAt' | 'lastVerifiedAt' | 'verificationStatus' | 'verificationReason'
>;
type ExternalOperationContract = Pick<ExternalOperationRecord, 'owner' | 'action' | 'contractVersion' | 'contractHash' | 'moduleVersion' | 'sourceKind'>;
type ExternalOperationCredential = Pick<ExternalOperationRecord, 'providerAppId' | 'providerTenantKey'>;
const externalOperationViewColumns = {
  id: externalOperations.id,
  owner: externalOperations.owner,
  action: externalOperations.action,
  contractVersion: externalOperations.contractVersion,
  contractHash: externalOperations.contractHash,
  moduleVersion: externalOperations.moduleVersion,
  sourceKind: externalOperations.sourceKind,
  sourceId: externalOperations.sourceId,
  sourceOwner: externalOperations.sourceOwner,
  sourceJobId: externalOperations.sourceJobId,
  parentOperationId: externalOperations.parentOperationId,
  providerAppId: externalOperations.providerAppId,
  providerTenantKey: externalOperations.providerTenantKey,
  requestHash: externalOperations.requestHash,
  status: externalOperations.status,
  reason: externalOperations.reason,
  externalId: externalOperations.externalId,
  responseHash: externalOperations.responseHash,
  authorizedAt: externalOperations.authorizedAt,
  settledAt: externalOperations.settledAt,
  projectedAt: externalOperations.projectedAt,
  projectionError: externalOperations.projectionError,
  externalReadAt: externalOperations.externalReadAt,
  lastVerifiedAt: externalOperations.lastVerifiedAt,
  verificationStatus: externalOperations.verificationStatus,
  verificationReason: externalOperations.verificationReason,
};
const feishuControlTimeoutMs = 15_000;

export class ExternalOperationControlService {
  private readonly outcomeProjectors = new Map<ExternalOperationSourceKind, ExternalOperationProjection>();

  constructor(
    private readonly runtime: Runtime,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  /** Registers the reviewed owner settlement projection during backend composition. */
  setOutcomeProjector(kind: ExternalOperationSourceKind, project: ExternalOperationProjection): void {
    if (this.outcomeProjectors.has(kind)) {
      throw new Error(`External outcome projector "${kind}" is already registered.`);
    }
    this.outcomeProjectors.set(kind, project);
  }

  /** No external calls: verify retained handlers and original namespace credentials under the lifecycle lock. */
  async lifecycleBlockers(db: TenantModuleExecutor, tenantId: string, moduleId: string): Promise<ModuleBlocker[]> {
    const operations = await db.selectDistinct({
      owner: externalOperations.owner, action: externalOperations.action,
      contractVersion: externalOperations.contractVersion, contractHash: externalOperations.contractHash,
      moduleVersion: externalOperations.moduleVersion, sourceKind: externalOperations.sourceKind,
      providerAppId: externalOperations.providerAppId, providerTenantKey: externalOperations.providerTenantKey,
    }).from(externalOperations).where(and(
      eq(externalOperations.tenantId, tenantId),
      or(eq(externalOperations.sourceOwner, moduleId), sql`${moduleId} = any(${externalOperations.requiredModuleIds})`),
      or(inArray(externalOperations.status, ['unknown_external', 'accepted']),
        and(sql`${externalOperations.responseHash} is not null`, isNull(externalOperations.projectedAt))),
    ));
    const [tenant] = await db.select({ key: tenants.feishuTenantKey }).from(tenants).where(eq(tenants.id, tenantId));
    const context = { credentials: currentCredentials(), tenantKey: tenant?.key ?? null };
    const blockers: ModuleBlocker[] = [];
    if (operations.some(operation => !this.handlerAvailable(operation) || !this.outcomeProjectors.has(operation.sourceKind))) {
      blockers.push({ code: 'EXTERNAL_HANDLER_UNAVAILABLE', message: '历史外部操作的兼容处理器未完整保留，暂不能完成停用或恢复', moduleIds: [moduleId] });
    }
    if (operations.some(operation => !credentialsAvailable(operation, context))) {
      blockers.push({ code: 'EXTERNAL_CREDENTIALS_UNAVAILABLE', message: '历史外部操作的原应用或租户凭据不可用，暂不能完成停用或恢复', moduleIds: [moduleId] });
    }
    if (moduleId === 'reports') {
      const [legacy] = await db.select({ id: notificationDeliveries.id }).from(notificationDeliveries).where(and(
        eq(notificationDeliveries.tenantId, tenantId), sql`${notificationDeliveries.source}->'resource'->>'owner' = 'reports'`,
        inArray(notificationDeliveries.status, ['accepted', 'unknown_external']),
        sql`not exists (select 1 from ${externalOperations} where ${externalOperations.tenantId} = ${notificationDeliveries.tenantId}
          and ${externalOperations.sourceId} = ${notificationDeliveries.id} and ${externalOperations.sourceKind} = 'notification_delivery')`,
      )).limit(1);
      const [legacySelfMessage] = await db.select({ id: auditEvents.id }).from(auditEvents).where(and(
        eq(auditEvents.tenantId, tenantId), eq(auditEvents.action, 'feishu.capability.self_message'),
        sql`${auditEvents.details} -> 'result' ->> 'status' = 'unknown'`,
        sql`not exists (select 1 from ${externalOperations} where ${externalOperations.tenantId} = ${auditEvents.tenantId}
          and ${externalOperations.sourceId} = ${auditEvents.id} and ${externalOperations.sourceKind} = 'feishu_self_message')`,
      )).limit(1);
      if (legacy || legacySelfMessage) blockers.push({
        code: 'LEGACY_EXTERNAL_RESPONSIBILITY_UNCOVERED',
        message: '历史投递或来源不明的本人测试缺少可验证的原外部操作契约；责任未覆盖，不能完成停用或恢复', moduleIds: [moduleId],
      });
    }
    return blockers;
  }

  async overview(actor: Actor): Promise<ExternalOperationControlView> {
    await this.requireAdmin(actor);
    const unresolved = or(
      eq(externalOperations.status, 'unknown_external'),
      and(sql`${externalOperations.responseHash} is not null`, isNull(externalOperations.projectedAt)),
    );
    const [
      operations,
      [operationCounts],
      [retainedMedia],
      [unmatchedReceipts],
      [legacyUnknownDeliveries],
      [retainedCallbacks],
      [legacyUnknownSelfMessages],
      handlerRows,
      credentialRows,
      tenant,
    ] = await Promise.all([
      this.runtime.db.select(externalOperationViewColumns).from(externalOperations)
        .where(eq(externalOperations.tenantId, actor.tenantId))
        .orderBy(sql`case when ${unresolved} then 0 else 1 end`, desc(externalOperations.authorizedAt), desc(externalOperations.id))
        .limit(50),
      this.runtime.db.select({
        unknownOperationCount: sql<number>`count(*) filter (where ${externalOperations.status} = 'unknown_external')`,
        pendingProjectionCount: sql<number>`count(*) filter (where ${externalOperations.responseHash} is not null and ${externalOperations.projectedAt} is null)`,
      }).from(externalOperations).where(eq(externalOperations.tenantId, actor.tenantId)),
      this.runtime.db.select({ count: sql<number>`count(*)` }).from(externalOperations).where(and(
        eq(externalOperations.tenantId, actor.tenantId),
        eq(externalOperations.status, 'accepted'),
        inArray(externalOperations.action, ['feishu.image.create', 'feishu.file.create']),
        sql`not exists (
          select 1 from external_operations as child
          where child.tenant_id = ${externalOperations.tenantId}
            and child.parent_operation_id = ${externalOperations.id}
            and child.action = 'feishu.message.create'
            and child.status <> 'rejected'
        )`,
      )),
      this.runtime.db.select({ count: sql<number>`count(*)` }).from(externalOperationReceipts).where(and(
        eq(externalOperationReceipts.tenantId, actor.tenantId),
        isNull(externalOperationReceipts.operationId),
      )),
      this.runtime.db.select({ count: sql<number>`count(*)` }).from(notificationDeliveries).where(and(
        eq(notificationDeliveries.tenantId, actor.tenantId),
        eq(notificationDeliveries.status, 'unknown_external'),
        sql`not exists (
          select 1 from external_operations as operation
          where operation.tenant_id = ${notificationDeliveries.tenantId}
            and operation.source_kind = 'notification_delivery'
            and operation.source_id = ${notificationDeliveries.id}
        )`,
      )),
      this.runtime.db.select({ count: sql<number>`count(*)` }).from(notificationDeliveries).where(and(
        eq(notificationDeliveries.tenantId, actor.tenantId),
        eq(notificationDeliveries.status, 'accepted'),
        eq(notificationDeliveries.deliveryPart, 'message'),
        eq(notificationDeliveries.action, 'respond_assignment'),
      )),
      this.runtime.db.select({ count: sql<number>`count(*)` }).from(auditEvents).where(and(
        eq(auditEvents.tenantId, actor.tenantId),
        eq(auditEvents.action, 'feishu.capability.self_message'),
        sql`${auditEvents.details} -> 'result' ->> 'status' = 'unknown'`,
        sql`not exists (
          select 1 from external_operations as operation
          where operation.tenant_id = ${auditEvents.tenantId}
            and operation.source_kind = 'feishu_self_message'
            and operation.source_id = ${auditEvents.id}
        )`,
      )),
      this.runtime.db.select({
        owner: externalOperations.owner,
        action: externalOperations.action,
        contractVersion: externalOperations.contractVersion,
        contractHash: externalOperations.contractHash,
        moduleVersion: externalOperations.moduleVersion,
        sourceKind: externalOperations.sourceKind,
      }).from(externalOperations).where(eq(externalOperations.tenantId, actor.tenantId))
        .groupBy(
          externalOperations.owner,
          externalOperations.action,
          externalOperations.contractVersion,
          externalOperations.contractHash,
          externalOperations.moduleVersion,
          externalOperations.sourceKind,
        ),
      this.runtime.db.select({
        providerAppId: externalOperations.providerAppId,
        providerTenantKey: externalOperations.providerTenantKey,
        owner: externalOperations.owner,
        unresolvedCount: sql<number>`count(*) filter (where ${externalOperations.status} = 'unknown_external')`,
      }).from(externalOperations).where(eq(externalOperations.tenantId, actor.tenantId))
        .groupBy(externalOperations.providerAppId, externalOperations.providerTenantKey, externalOperations.owner),
      this.tenantKey(actor.tenantId),
    ]);
    const visibleMediaIds = operations.filter(isAcceptedMedia).map(operation => operation.id);
    const referencedMedia = new Set(
      visibleMediaIds.length === 0
        ? []
        : (await this.runtime.db.select({ parentOperationId: externalOperations.parentOperationId }).from(externalOperations).where(and(
          eq(externalOperations.tenantId, actor.tenantId),
          inArray(externalOperations.parentOperationId, visibleMediaIds),
          eq(externalOperations.action, 'feishu.message.create'),
          ne(externalOperations.status, 'rejected'),
        ))).map(operation => operation.parentOperationId!),
    );
    const context = { credentials: currentCredentials(), tenantKey: tenant };
    const callback = callbackConfig();
    const handlerUnavailable = handlerRows.some(operation => !this.handlerAvailable(operation));
    const credentialsUnavailable = credentialRows.some(operation => !credentialsAvailable(operation, context));
    const bindingGroups = new Map<string, ExternalOperationCredential & { handlerIds: Set<string>; unresolvedCount: number }>();
    for (const binding of credentialRows) {
      const key = `${binding.providerAppId}\u0000${binding.providerTenantKey}`;
      const group = bindingGroups.get(key) ?? {
        providerAppId: binding.providerAppId,
        providerTenantKey: binding.providerTenantKey,
        handlerIds: new Set<string>(),
        unresolvedCount: 0,
      };
      group.handlerIds.add(binding.owner);
      group.unresolvedCount += Number(binding.unresolvedCount);
      bindingGroups.set(key, group);
    }
    const unknownOperationCount = Number(operationCounts?.unknownOperationCount ?? 0);
    const pendingProjectionCount = Number(operationCounts?.pendingProjectionCount ?? 0);
    const retainedMediaCount = Number(retainedMedia?.count ?? 0);
    const unmatchedReceiptCount = Number(unmatchedReceipts?.count ?? 0);
    const legacyUnknownDeliveryCount = Number(legacyUnknownDeliveries?.count ?? 0);
    const retainedCallbackCount = Number(retainedCallbacks?.count ?? 0);
    const legacyUnknownSelfMessageCount = Number(legacyUnknownSelfMessages?.count ?? 0);
    const blockingReasons = new Set<string>();
    if (unknownOperationCount > 0) blockingReasons.add('unknown_external_operations');
    if (pendingProjectionCount > 0) blockingReasons.add('owner_projection_pending');
    if (unmatchedReceiptCount > 0) blockingReasons.add('unmatched_read_receipts');
    if (retainedMediaCount > 0) blockingReasons.add('retained_media_without_message');
    if (legacyUnknownDeliveryCount > 0) blockingReasons.add('legacy_unknown_delivery_without_proven_operation');
    if (legacyUnknownSelfMessageCount > 0) blockingReasons.add('legacy_unknown_self_message_without_proven_operation');
    if (retainedCallbackCount > 0) blockingReasons.add('retained_assignment_card_mapping');
    if (handlerUnavailable) blockingReasons.add('original_handler_unavailable');
    if (credentialsUnavailable) blockingReasons.add('original_credentials_unavailable');
    return {
      operations: operations.map(operation => this.toView(operation, context, this.handlerAvailable(operation), referencedMedia)),
      retention: {
        unknownOperationCount,
        pendingProjectionCount,
        unmatchedReceiptCount,
        retainedMediaCount,
        legacyUnknownDeliveryCount,
        legacyUnknownSelfMessageCount,
        retainedCallbackCount,
        blockingReasons: [...blockingReasons].sort(),
      },
      credentialBindings: [...bindingGroups.values()].map(binding => ({
        appId: binding.providerAppId,
        tenantKey: binding.providerTenantKey,
        handlerIds: [...binding.handlerIds].sort(),
        credentialsAvailable: credentialsAvailable(binding, context),
        callbackVerificationAvailable: Boolean(callback
          && callback.appId === binding.providerAppId
          && callback.tenantKey === binding.providerTenantKey),
        unresolvedCount: binding.unresolvedCount,
      })).sort((left, right) => left.appId.localeCompare(right.appId) || left.tenantKey.localeCompare(right.tenantKey)),
    };
  }

  async reconcile(actor: Actor, operationId: string): Promise<ExternalOperationReconcileResult> {
    await this.requireAdmin(actor);
    const parsedId = idSchema.safeParse(operationId);
    if (!parsedId.success) throw new DomainError(400, 'EXTERNAL_OPERATION_ID_INVALID', '外部操作标识无效。');
    operationId = parsedId.data;
    let operation = await this.operation(actor.tenantId, operationId);
    const handlerAvailable = this.handlerAvailable(operation);
    const context = { credentials: currentCredentials(), tenantKey: await this.tenantKey(actor.tenantId) };
    if (!handlerAvailable) {
      return this.result(actor, 'unavailable', 'original_handler_unavailable', operation, context, false);
    }
    if (this.projectionPending(operation)) {
      const project = this.outcomeProjectors.get(operation.sourceKind);
      if (!project) {
        return this.result(actor, 'unavailable', 'owner_projection_unavailable', operation, context, true);
      }
      operation = await projectExternalOperation(this.runtime, actor.tenantId, operation.id, project);
      if (this.projectionPending(operation)) {
        return this.result(actor, 'unavailable', 'owner_projection_pending', operation, context, true);
      }
    }
    if (operation.action !== 'feishu.message.create') {
      return this.result(actor, 'blocked', 'unsupported_media_lookup', operation, context, true);
    }
    if (!operation.externalId) {
      return this.result(actor, 'blocked', 'missing_external_reference', operation, context, true);
    }
    if (!credentialsAvailable(operation, context)) {
      return this.result(actor, 'blocked', 'original_credential_namespace_unavailable', operation, context, true);
    }
    const config = context.credentials!;
    const tokenResult = await this.tenantAccessToken(operation, config);
    if (tokenResult.token === null) return this.result(actor, 'unavailable', 'tenant_access_token_unavailable', tokenResult.operation, context, true);
    try {
      const response = await this.fetcher(messageGetUrl(operation.externalId), {
        method: 'GET',
        headers: { authorization: `Bearer ${tokenResult.token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(feishuControlTimeoutMs),
      });
      const body = await response.json().catch(() => null) as unknown;
      const verified = response.ok && exactMessageReference(body, operation);
      if (!verified) {
        const updated = await this.recordVerification(operation, 'unavailable', response.ok ? 'message_reference_unverified' : 'message_lookup_unavailable');
        return this.result(actor, 'unavailable', updated.verificationReason!, updated, context, true);
      }
      const updated = await this.recordVerification(operation, verified.deleted ? 'deleted' : 'verified', verified.deleted ? 'provider_message_deleted' : 'provider_message_verified');
      return this.result(actor, 'verified', updated.verificationReason!, updated, context, true);
    } catch {
      const updated = await this.recordVerification(operation, 'unavailable', 'message_lookup_unavailable');
      return this.result(actor, 'unavailable', updated.verificationReason!, updated, context, true);
    }
  }

  private async tenantAccessToken(
    operation: ExternalOperationRecord,
    config: FeishuCredentialConfig,
  ): Promise<TenantTokenResult> {
    try {
      const response = await this.fetcher('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ app_id: config.appId, app_secret: config.appSecret }),
        redirect: 'error',
        signal: AbortSignal.timeout(feishuControlTimeoutMs),
      });
      const body = await response.json().catch(() => null) as unknown;
      if (!response.ok || !isObject(body) || body.code !== 0 || typeof body.tenant_access_token !== 'string' || !body.tenant_access_token) {
        return { token: null, operation: await this.recordVerification(operation, 'unavailable', 'tenant_access_token_unavailable') };
      }
      return { token: body.tenant_access_token };
    } catch {
      return { token: null, operation: await this.recordVerification(operation, 'unavailable', 'tenant_access_token_unavailable') };
    }
  }

  private async result(
    actor: Actor,
    status: ExternalOperationReconcileResult['status'],
    reason: string,
    operation: ExternalOperationRecord,
    context: OperationContext,
    handlerAvailable: boolean,
  ): Promise<ExternalOperationReconcileResult> {
    const result = { status, reason, operation: this.toView(operation, context, handlerAvailable, new Set()) };
    await this.runtime.db.transaction(async tx => {
      await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, actor.tenantId)).for('share');
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        actorId: actor.personId,
        entityId: operation.id,
        action: 'external.operation.reconcile',
        details: {
          sourceActorId: operation.sourceActorId,
          providerAppId: operation.providerAppId,
          providerTenantKey: operation.providerTenantKey,
          status,
          reason,
        },
      });
    });
    return result;
  }

  private async operation(tenantId: string, operationId: string): Promise<ExternalOperationRecord> {
    const [operation] = await this.runtime.db.select().from(externalOperations).where(and(
      eq(externalOperations.tenantId, tenantId), eq(externalOperations.id, operationId),
    ));
    if (!operation) throw new DomainError(404, 'EXTERNAL_OPERATION_NOT_FOUND', '外部操作不存在或不属于当前组织。');
    return operation;
  }

  private async tenantKey(tenantId: string): Promise<string | null> {
    const [tenant] = await this.runtime.db.select({ key: tenants.feishuTenantKey }).from(tenants).where(eq(tenants.id, tenantId));
    return tenant?.key ?? null;
  }

  private async requireAdmin(actor: Actor): Promise<void> {
    const [person] = await this.runtime.db.select({ id: people.id }).from(people).where(and(
      eq(people.tenantId, actor.tenantId),
      eq(people.id, actor.personId),
      eq(people.active, true),
      organizationAdminPredicate(actor.tenantId, actor.personId),
    ));
    if (!person) throw new DomainError(403, 'ADMIN_REQUIRED', '此操作需要当前在职组织管理员权限。');
  }

  private handlerAvailable(operation: ExternalOperationContract): boolean {
    try {
      const current = describeExternalOperation(this.runtime, operation.action, operation.sourceKind);
      return current.owner === operation.owner
        && current.contractVersion === operation.contractVersion
        && current.contractHash === operation.contractHash
        && this.runtime.moduleManifest.modules.some(module => module.id === operation.owner && module.version === operation.moduleVersion);
    } catch {
      return false;
    }
  }

  private toView(
    operation: ExternalOperationMetadata,
    context: OperationContext,
    handlerAvailable: boolean,
    referencedMedia: ReadonlySet<string>,
  ): ExternalOperationView {
    const blockers: string[] = [];
    const projectionPending = this.projectionPending(operation);
    if (operation.status === 'unknown_external') blockers.push('unknown_external');
    if (projectionPending) blockers.push('owner_projection_pending');
    if (isAcceptedMedia(operation) && !referencedMedia.has(operation.id)) blockers.push('retained_media_without_message');
    if (!handlerAvailable) blockers.push('original_handler_unavailable');
    if (!credentialsAvailable(operation, context)) blockers.push('original_credentials_unavailable');
    return {
      id: operation.id,
      owner: operation.owner,
      action: operation.action,
      contractVersion: operation.contractVersion,
      contractHash: operation.contractHash,
      moduleVersion: operation.moduleVersion,
      sourceKind: operation.sourceKind,
      sourceId: operation.sourceId,
      sourceOwner: operation.sourceOwner,
      sourceJobId: operation.sourceJobId,
      parentOperationId: operation.parentOperationId,
      providerAppId: operation.providerAppId,
      providerTenantKey: operation.providerTenantKey,
      requestHash: operation.requestHash,
      status: operation.status,
      reason: operation.reason,
      externalId: operation.externalId,
      authorizedAt: operation.authorizedAt,
      settledAt: operation.settledAt,
      projectedAt: operation.projectedAt,
      projectionError: operation.projectionError,
      projectionPending,
      externalReadAt: operation.externalReadAt,
      lastVerifiedAt: operation.lastVerifiedAt,
      verificationStatus: operation.verificationStatus,
      verificationReason: operation.verificationReason,
      handlerAvailable,
      credentialsAvailable: credentialsAvailable(operation, context),
      blockers,
    };
  }

  private projectionPending(operation: Pick<ExternalOperationRecord, 'responseHash' | 'projectedAt'>): boolean {
    return operation.responseHash !== null && operation.projectedAt === null;
  }

  private async recordVerification(
    operation: ExternalOperationRecord,
    status: VerificationStatus,
    reason: string,
  ): Promise<ExternalOperationRecord> {
    const now = new Date().toISOString();
    const [updated] = await this.runtime.db.update(externalOperations).set({
      lastVerifiedAt: now,
      verificationStatus: status,
      verificationReason: reason,
      updatedAt: now,
    }).where(and(
      eq(externalOperations.tenantId, operation.tenantId),
      eq(externalOperations.id, operation.id),
    )).returning();
    return updated ?? operation;
  }
}

function currentCredentials(): FeishuCredentialConfig | null {
  const appId = process.env.FEISHU_APP_ID?.trim();
  const appSecret = process.env.FEISHU_APP_SECRET?.trim();
  const tenantKey = process.env.FEISHU_TENANT_KEY?.trim();
  return appId && appSecret && tenantKey ? { appId, appSecret, tenantKey } : null;
}

function credentialsAvailable(operation: ExternalOperationCredential, context: OperationContext): boolean {
  return Boolean(context.credentials
    && context.tenantKey === operation.providerTenantKey
    && context.credentials.appId === operation.providerAppId
    && context.credentials.tenantKey === operation.providerTenantKey);
}

function isAcceptedMedia(operation: Pick<ExternalOperationRecord, 'status' | 'action'>): boolean {
  return operation.status === 'accepted'
    && (operation.action === 'feishu.image.create' || operation.action === 'feishu.file.create');
}

function messageGetUrl(messageId: string): string {
  const query = new URLSearchParams({ user_id_type: 'open_id', card_msg_content_type: 'user_card_content' });
  return `https://open.feishu.cn/open-apis/im/v1/messages/${encodeURIComponent(messageId)}?${query.toString()}`;
}

function exactMessageReference(value: unknown, operation: ExternalOperationRecord): { deleted: boolean } | null {
  if (!isObject(value) || value.code !== 0 || !isObject(value.data) || !Array.isArray(value.data.items)) return null;
  const item = value.data.items.find(candidate => isObject(candidate) && candidate.message_id === operation.externalId);
  if (!isObject(item) || typeof item.deleted !== 'boolean' || !isObject(item.sender)) return null;
  const sender = item.sender;
  return sender.id === operation.providerAppId
    && sender.id_type === 'app_id'
    && sender.sender_type === 'app'
    && sender.tenant_key === operation.providerTenantKey
    ? { deleted: item.deleted }
    : null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

