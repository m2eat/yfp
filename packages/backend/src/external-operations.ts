import { z } from 'zod';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { externalOperationRequests, type ExternalOperationAction, type ExternalOperationSourceKind } from '@yfp/contracts';
import { externalOperations, externalOperationReceipts, moduleJobFingerprint, tenants, type ExternalOperationRecord, type Runtime } from '@yfp/database';
import { DomainError } from './errors.js';
import {
  assertExternalDispatchOutsideTransaction, assertModuleTransaction, captureModuleInvocationSource,
  withResultSettlementDatabase, type ModuleTransaction,
} from './tenant-transaction.js';

export type ExternalOperationInput = {
  action: ExternalOperationAction;
  source: { kind: ExternalOperationSourceKind; id: string };
  provider: { appId: string; tenantKey: string };
  request: Record<string, unknown>;
  idempotencyKey: string;
  parentOperationId?: string;
};
export type ExternalOutcome =
  | { status: 'accepted'; externalId: string; code?: number }
  | { status: 'rejected'; reason: string; code?: number }
  | { status: 'unknown_external'; reason: string; code?: number };
export type ExternalAuthorization = Readonly<{ kind: 'dispatch' | 'existing'; operation: ExternalOperationRecord }>;
export type ExternalOperationProjection = (tx: ModuleTransaction, operation: ExternalOperationRecord) => Promise<void>;
type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;
export type AuthorizedExternalOperation = Readonly<Omit<ExternalOperationRecord, 'request'>> & { readonly request: DeepReadonly<ExternalOperationRecord['request']> };
type AuthorizationState = {
  runtime: Runtime; operationId: string; tenantId: string; requestHash: string; kind: ExternalAuthorization['kind'];
  execution?: Promise<ExternalOperationRecord>;
};
const authorizations = new WeakMap<ExternalAuthorization, AuthorizationState>();
const owners = { notification_delivery: 'notifications', feishu_self_message: 'feishu', feishu_bot_reply: 'feishu', feishu_daily_digest: 'feishu' } as const;
const descriptors = new Map<string, { owner: string; contractVersion: number; contractHash: string; moduleVersion: string }>();
const identitySchema = z.object({
  source: z.object({ kind: z.enum(['notification_delivery', 'feishu_self_message', 'feishu_bot_reply', 'feishu_daily_digest']), id: z.uuid() }).strict(),
  provider: z.object({ appId: z.string().min(1).max(200), tenantKey: z.string().min(1).max(200) }).strict(),
  idempotencyKey: z.string().min(1).max(500), parentOperationId: z.uuid().optional(),
});
const outcomeSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('accepted'), externalId: z.string().min(1).max(500), code: z.number().int().optional() }).strict(),
  z.object({ status: z.literal('rejected'), reason: z.string().min(1).max(1000), code: z.number().int().optional() }).strict(),
  z.object({ status: z.literal('unknown_external'), reason: z.string().min(1).max(1000), code: z.number().int().optional() }).strict(),
]);

export function describeExternalOperation(runtime: Runtime, action: ExternalOperationAction, sourceKind: ExternalOperationSourceKind) {
  if (!Object.hasOwn(externalOperationRequests, action) || !Object.hasOwn(owners, sourceKind)) {
    throw new DomainError(409, 'EXTERNAL_CONTRACT_UNSUPPORTED', '当前制品不能解释此外部操作合同');
  }
  const owner = owners[sourceKind];
  const module = runtime.moduleManifest.modules.find(candidate => candidate.id === owner);
  if (!module || !runtime.moduleManifest.modules.some(candidate => candidate.id === 'feishu')) {
    throw new DomainError(409, 'EXTERNAL_HANDLER_UNAVAILABLE', '原外部操作处理器不在当前部署中');
  }
  const key = `${owner}:${module.version}:${module.contractVersion}:${action}`;
  let descriptor = descriptors.get(key);
  if (!descriptor) {
    descriptor = Object.freeze({
      owner, contractVersion: 1, moduleVersion: module.version,
      contractHash: moduleJobFingerprint({ protocol: 1, action, owner, moduleVersion: module.version,
        moduleContractVersion: module.contractVersion, request: z.toJSONSchema(externalOperationRequests[action]) }),
    });
    descriptors.set(key, descriptor);
  }
  return descriptor;
}

/** Authorizes one possibly-issued request, atomically with the caller's qualified business fact. */
export async function authorizeExternalOperation(runtime: Runtime, tx: ModuleTransaction, input: ExternalOperationInput): Promise<ExternalAuthorization> {
  identitySchema.parse(input);
  const descriptor = describeExternalOperation(runtime, input.action, input.source.kind);
  const request = externalOperationRequests[input.action].parse(input.request);
  const source = captureModuleInvocationSource(runtime, tx, descriptor.owner);
  const tenantId = source.authority.tenantId;
  assertModuleTransaction(tx, tenantId, 'feishu');
  assertModuleTransaction(tx, tenantId, source.sourceOwner);
  const [tenant] = await tx.select({ key: tenants.feishuTenantKey }).from(tenants).where(eq(tenants.id, tenantId));
  if (tenant?.key !== input.provider.tenantKey) throw new DomainError(403, 'EXTERNAL_TENANT_MISMATCH', '发送凭据不能跨企业使用');
  for (const id of source.usedModuleIds) {
    const binding = source.bindings.get(id);
    const deployed = runtime.moduleManifest.modules.find(module => module.id === id);
    if (!binding || !deployed || binding.installedVersion !== deployed.version || binding.contractVersion !== deployed.contractVersion) {
      throw new DomainError(409, 'EXTERNAL_DEPLOYMENT_UNSUPPORTED', '当前制品不能为原模块合同取得外部发送授权');
    }
  }
  if ((input.source.kind === 'feishu_self_message' || input.source.kind === 'feishu_bot_reply' || input.source.kind === 'feishu_daily_digest')
    && (input.action !== 'feishu.message.create' || !('msgType' in request) || request.msgType !== 'text')) {
    throw new DomainError(400, 'EXTERNAL_SOURCE_ACTION_INVALID', '本人测试消息与机器人回复只能授权文本消息');
  }
  if (input.action === 'feishu.message.create' && (!('uuid' in request) || request.uuid !== input.idempotencyKey)) {
    throw new DomainError(409, 'EXTERNAL_REQUEST_KEY_MISMATCH', '消息参数必须保留同一个外部请求键');
  }
  const actorId = 'personId' in source.authority ? source.authority.personId : null;
  const systemSource = 'system' in source.authority ? source.authority.system : null;
  const immutable = {
    tenantId, owner: descriptor.owner, action: input.action, contractVersion: descriptor.contractVersion,
    contractHash: descriptor.contractHash, moduleVersion: descriptor.moduleVersion,
    provider: 'feishu' as const, providerAppId: input.provider.appId, providerTenantKey: input.provider.tenantKey,
    sourceKind: input.source.kind, sourceId: input.source.id, sourceOwner: source.sourceOwner, sourceKey: source.sourceKey,
    actorId, systemSource, sourceActorId: source.sourceActorId, request, idempotencyKey: input.idempotencyKey,
    parentOperationId: input.parentOperationId ?? null,
  };
  const requestHash = moduleJobFingerprint(immutable);
  const lookup = () => tx.select().from(externalOperations).where(and(
    eq(externalOperations.tenantId, tenantId), eq(externalOperations.sourceKind, input.source.kind),
    eq(externalOperations.sourceId, input.source.id), eq(externalOperations.action, input.action),
  ));
  const [existing] = await lookup();
  if (existing) {
    if (existing.requestHash !== requestHash) throw new DomainError(409, 'EXTERNAL_IDEMPOTENCY_CONFLICT', '原发送意图不能替换参数、来源或主体');
    return authorization(runtime, existing, 'existing');
  }
  await validateParent(tx, input, tenantId, request);
  const [created] = await tx.insert(externalOperations).values({
    ...immutable, deploymentHash: runtime.moduleManifest.hash, requestHash,
    sourceInvocationId: source.invocationId, sourceJobId: source.parentJobId, sourceJobFence: source.jobFence,
    authorizationVersion: source.authorizationVersion, epochs: source.epochs, requiredModuleIds: [...source.usedModuleIds],
  }).onConflictDoNothing().returning();
  if (created) return authorization(runtime, created, 'dispatch');
  const [concurrent] = await lookup();
  if (!concurrent || concurrent.requestHash !== requestHash) throw new DomainError(409, 'EXTERNAL_IDEMPOTENCY_CONFLICT', '外部请求键已绑定另一发送意图');
  return authorization(runtime, concurrent, 'existing');
}

function authorization(runtime: Runtime, operation: ExternalOperationRecord, kind: ExternalAuthorization['kind']): ExternalAuthorization {
  const result = Object.freeze({ kind, operation: Object.freeze(operation) });
  authorizations.set(result, { runtime, operationId: operation.id, tenantId: operation.tenantId, requestHash: operation.requestHash, kind });
  return result;
}

/** A genuine one-use authorization survives ordinary revocation only to record its own issued request. */
export function dispatchExternalOperation(
  runtime: Runtime, authorized: ExternalAuthorization,
  perform: (operation: AuthorizedExternalOperation) => Promise<ExternalOutcome>, project?: ExternalOperationProjection,
): Promise<ExternalOperationRecord> {
  assertExternalDispatchOutsideTransaction(runtime);
  const state = authorizations.get(authorized);
  if (!state || state.runtime.db !== runtime.db || state.runtime.boss !== runtime.boss || state.runtime.moduleManifest.hash !== runtime.moduleManifest.hash) {
    throw new DomainError(403, 'EXTERNAL_AUTHORIZATION_REQUIRED', '外部发送及结果记录必须来自真实的原请求授权');
  }
  state.execution ??= dispatchOnce(runtime, state, perform, project);
  return state.execution;
}

async function dispatchOnce(runtime: Runtime, state: AuthorizationState, perform: (operation: AuthorizedExternalOperation) => Promise<ExternalOutcome>, project?: ExternalOperationProjection): Promise<ExternalOperationRecord> {
  const [committed] = await runtime.db.select().from(externalOperations).where(and(
    eq(externalOperations.id, state.operationId), eq(externalOperations.tenantId, state.tenantId), eq(externalOperations.requestHash, state.requestHash),
  ));
  if (!committed) throw new DomainError(409, 'EXTERNAL_AUTHORIZATION_NOT_COMMITTED', '外部发送授权尚未提交或已回滚');
  if (state.kind === 'existing' || committed.status !== 'unknown_external' || committed.responseHash !== null) {
    return project && committed.responseHash && !committed.projectedAt
      ? projectExternalOperation(runtime, committed.tenantId, committed.id, project)
      : committed;
  }
  let outcome: ExternalOutcome;
  freezeRequest(committed.request);
  try {
    const result = outcomeSchema.safeParse(await perform(Object.freeze(committed)));
    outcome = result.success ? result.data : { status: 'unknown_external', reason: 'EXTERNAL_RESPONSE_INVALID' };
  } catch {
    outcome = { status: 'unknown_external', reason: 'EXTERNAL_TRANSPORT_UNCERTAIN' };
  }
  const settled = await settleOutcome(runtime, state, outcome, Boolean(project));
  return project ? projectExternalOperation(runtime, settled.tenantId, settled.id, project) : settled;
}

async function settleOutcome(runtime: Runtime, state: AuthorizationState, outcome: ExternalOutcome, projectionRequired: boolean): Promise<ExternalOperationRecord> {
  const responseHash = moduleJobFingerprint(outcome);
  return runtime.db.transaction(async tx => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, state.tenantId)).for('share');
    // The reference lock precedes operation/receipt rows on both response and callback paths.
    const [identity] = await tx.select({ action: externalOperations.action, appId: externalOperations.providerAppId, tenantKey: externalOperations.providerTenantKey })
      .from(externalOperations).where(and(eq(externalOperations.id, state.operationId), eq(externalOperations.tenantId, state.tenantId)));
    if (!identity) throw new DomainError(409, 'EXTERNAL_OPERATION_MISSING', '原外部操作记录不可用');
    if (outcome.status === 'accepted' && identity.action === 'feishu.message.create') {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${externalReferenceLockKey(identity.appId, identity.tenantKey, outcome.externalId)}, 0))`);
    }
    let [operation] = await tx.select().from(externalOperations).where(and(
      eq(externalOperations.id, state.operationId), eq(externalOperations.tenantId, state.tenantId), eq(externalOperations.requestHash, state.requestHash),
    )).for('update');
    if (!operation) throw new DomainError(409, 'EXTERNAL_OPERATION_MISMATCH', '结果不属于原外部请求');
    if (operation.status !== 'unknown_external') {
      if (operation.responseHash !== responseHash) throw new DomainError(409, 'EXTERNAL_OUTCOME_CONFLICT', '已确认的外部结果不能被迟到结果改写');
      return operation;
    }
    const now = new Date().toISOString();
    [operation] = await tx.update(externalOperations).set({
      status: outcome.status, reason: outcome.status === 'accepted' ? null : outcome.reason,
      externalId: outcome.status === 'accepted' ? outcome.externalId : null,
      responseCode: outcome.code ?? null, responseHash, settledAt: outcome.status === 'unknown_external' ? null : now, updatedAt: now,
      projectedAt: projectionRequired ? null : now,
    }).where(eq(externalOperations.id, operation.id)).returning();
    if (!operation) throw new Error('External outcome update returned no record');
    if (operation.status === 'accepted' && operation.action === 'feishu.message.create') operation = await attachPendingReceipts(tx, operation);
    return operation;
  });
}

/** Re-applies only a stored external fact; it cannot dispatch or invent an outcome. */
export async function projectExternalOperation(
  runtime: Runtime, tenantId: string, operationId: string, project: ExternalOperationProjection,
): Promise<ExternalOperationRecord> {
  assertExternalDispatchOutsideTransaction(runtime);
  return runtime.db.transaction(async tx => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('share');
    const [operation] = await tx.select().from(externalOperations).where(and(
      eq(externalOperations.id, operationId), eq(externalOperations.tenantId, tenantId),
    )).for('update');
    if (!operation?.responseHash) throw new DomainError(409, 'EXTERNAL_OUTCOME_UNAVAILABLE', '原外部请求尚无可用于收尾的结果证据');
    if (operation.projectedAt) return operation;
    const descriptor = describeExternalOperation(runtime, operation.action, operation.sourceKind);
    if (descriptor.contractHash !== operation.contractHash || descriptor.contractVersion !== operation.contractVersion || descriptor.owner !== operation.owner) {
      throw new DomainError(409, 'EXTERNAL_CONTRACT_UNSUPPORTED', '当前收尾处理器不能解释原操作合同');
    }
    let projectionError: string | null = null;
    try {
      await tx.transaction(nested => withResultSettlementDatabase(runtime, nested, () => project(nested, operation)));
    } catch (error) {
      projectionError = 'OWNER_PROJECTION_FAILED';
      console.error(JSON.stringify({ event: 'external_operation_projection_failed', operationId, owner: operation.owner, kind: error instanceof Error ? error.name : 'unknown' }));
    }
    const now = new Date().toISOString();
    const [updated] = await tx.update(externalOperations).set({
      projectedAt: projectionError ? null : now, projectionError, updatedAt: now,
    }).where(eq(externalOperations.id, operation.id)).returning();
    if (!updated) throw new Error('External owner projection returned no record');
    return updated;
  });
}

function freezeRequest(value: unknown): void {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return;
  const record = value as Record<string, unknown>;
  for (const key in record) if (Object.hasOwn(record, key)) freezeRequest(record[key]);
  Object.freeze(value);
}

export function externalReferenceLockKey(appId: string, tenantKey: string, messageId: string): string {
  return `external-reference:${moduleJobFingerprint(['feishu', appId, tenantKey, messageId])}`;
}

async function attachPendingReceipts(tx: ModuleTransaction, operation: ExternalOperationRecord): Promise<ExternalOperationRecord> {
  const request = externalOperationRequests['feishu.message.create'].parse(operation.request);
  if (request.receiveIdType !== 'open_id' || !operation.externalId) return operation;
  const receipts = await tx.select().from(externalOperationReceipts).where(and(
    eq(externalOperationReceipts.tenantId, operation.tenantId), eq(externalOperationReceipts.providerAppId, operation.providerAppId),
    eq(externalOperationReceipts.providerTenantKey, operation.providerTenantKey), eq(externalOperationReceipts.messageId, operation.externalId),
    eq(externalOperationReceipts.readerOpenId, request.receiveId), isNull(externalOperationReceipts.operationId),
  )).orderBy(externalOperationReceipts.readAt, externalOperationReceipts.id).for('update');
  if (receipts.length === 0) return operation;
  await tx.update(externalOperationReceipts).set({ operationId: operation.id }).where(inArray(externalOperationReceipts.id, receipts.map(receipt => receipt.id)));
  const readAt = receipts[0]!.readAt;
  const [updated] = await tx.update(externalOperations).set({
    externalReadAt: sql`least(coalesce(${externalOperations.externalReadAt}, ${readAt}::timestamptz), ${readAt}::timestamptz)`,
  }).where(eq(externalOperations.id, operation.id)).returning();
  return updated!;
}

async function validateParent(tx: ModuleTransaction, input: ExternalOperationInput, tenantId: string, request: Record<string, unknown>): Promise<void> {
  const mediaMessage = input.action === 'feishu.message.create' && (request.msgType === 'image' || request.msgType === 'file');
  if (!mediaMessage) {
    if (input.parentOperationId) throw new DomainError(400, 'EXTERNAL_PARENT_INVALID', '只有媒体消息可以引用已上传资源');
    return;
  }
  if (!input.parentOperationId) throw new DomainError(409, 'EXTERNAL_MEDIA_AUTHORIZATION_REQUIRED', '媒体消息必须绑定同一意图已确认的上传');
  const [parent] = await tx.select().from(externalOperations).where(and(
    eq(externalOperations.id, input.parentOperationId), eq(externalOperations.tenantId, tenantId),
    eq(externalOperations.sourceKind, input.source.kind), eq(externalOperations.sourceId, input.source.id),
    eq(externalOperations.providerAppId, input.provider.appId), eq(externalOperations.providerTenantKey, input.provider.tenantKey),
    eq(externalOperations.action, request.msgType === 'image' ? 'feishu.image.create' : 'feishu.file.create'), eq(externalOperations.status, 'accepted'),
  ));
  const message = externalOperationRequests['feishu.message.create'].parse(request);
  if (!parent?.externalId || message.content[request.msgType === 'image' ? 'image_key' : 'file_key'] !== parent.externalId) {
    throw new DomainError(409, 'EXTERNAL_MEDIA_BINDING_MISMATCH', '消息不能替换原上传的媒体资源或来源');
  }
}
