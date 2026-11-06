import { and, asc, eq, sql } from 'drizzle-orm';
import {
  assistantModelInputSchema,
  type Actor,
  type AssistantModelAdminView,
  type AssistantModelCheckView,
  type AssistantModelInput,
  type AssistantModelView,
} from '@yfp/contracts';
import {
  assistantModels,
  auditEvents,
  decryptAssistantModelApiKey,
  encryptAssistantModelApiKey,
  people,
  type AssistantRunModelConfig,
  type Runtime,
} from '@yfp/database';
import { DomainError } from './errors.js';
import { createPiRuntime, effectiveModelApi, validatePiModelCapabilities } from './agent-context.js';
import { moduleReadDatabase, tenantTransaction, withTenantInvocation } from './tenant-transaction.js';
import { organizationAdminPredicate } from './grants.js';

type ModelRecord = typeof assistantModels.$inferSelect;
type Transaction = Parameters<Parameters<Runtime['db']['transaction']>[0]>[0];

export class ModelRegistryService {
  constructor(private readonly runtime: Runtime) {}

  async listPublic(actor: Actor): Promise<AssistantModelView[]> {
    const db = moduleReadDatabase(this.runtime);
    const models = await db.select().from(assistantModels).where(and(
      eq(assistantModels.tenantId, actor.tenantId),
      eq(assistantModels.enabled, true),
      sql`${assistantModels.apiKeyEncrypted} <> ''`,
    )).orderBy(asc(assistantModels.name), asc(assistantModels.id));
    return models.map(toPublicView);
  }

  async listAdmin(actor: Actor): Promise<AssistantModelAdminView[]> {
    await this.requireAdmin(actor);
    const models = await moduleReadDatabase(this.runtime).select().from(assistantModels).where(
      eq(assistantModels.tenantId, actor.tenantId),
    ).orderBy(asc(assistantModels.name), asc(assistantModels.id));
    return models.map(toAdminView);
  }

  async create(actor: Actor, input: AssistantModelInput): Promise<AssistantModelAdminView> {
    const parsed = assistantModelInputSchema.parse(input);
    const apiKey = parsed.apiKey?.trim();
    if (!apiKey) throw new DomainError(400, 'assistant_model_api_key_required', '新模型必须提供 API 密钥');
    const baseUrl = normalizeBaseUrl(parsed.provider, parsed.baseUrl);
    const effective = effectiveModelSettings(parsed);
    this.assertDefaultEnabled(parsed.enabled, parsed.isDefault);

    return tenantTransaction(this.runtime, actor, 'models', 'create', async tx => {
      await this.requireAdmin(actor, tx);
      const [nameConflict] = await tx.select({ id: assistantModels.id }).from(assistantModels).where(and(
        eq(assistantModels.tenantId, actor.tenantId),
        eq(assistantModels.name, parsed.name),
      )).limit(1);
      if (nameConflict) throw new DomainError(409, 'assistant_model_name_conflict', '已存在同名模型配置');
      if (parsed.isDefault) await this.clearDefault(tx, actor.tenantId);
      const [created] = await tx.insert(assistantModels).values({
        tenantId: actor.tenantId,
        name: parsed.name,
        provider: parsed.provider,
        api: effective.api,
        modelId: parsed.modelId,
        baseUrl,
        apiKeyEncrypted: this.encryptApiKey(apiKey),
        supportsImages: parsed.supportsImages,
        contextWindow: effective.contextWindow,
        maxOutputTokens: effective.maxOutputTokens,
        reasoning: effective.reasoning,
        maxSteps: effective.maxSteps,
        timeoutMs: effective.timeoutMs,
        contextStrategy: effective.contextStrategy,
        compressionThreshold: effective.compressionThreshold,
        maxCostUsd: effective.maxCostUsd,
        enabled: parsed.enabled,
        isDefault: parsed.isDefault,
      }).returning();
      if (!created) throw new DomainError(500, 'assistant_model_create_failed', '无法保存模型配置');
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        actorId: actor.personId,
        action: 'assistant_model.create',
        entityId: created.id,
        details: modelAuditDetails(created),
      });
      return toAdminView(created);
    });
  }

  async update(actor: Actor, id: string, input: AssistantModelInput): Promise<AssistantModelAdminView> {
    const parsed = assistantModelInputSchema.parse(input);
    if (!parsed.version) throw new DomainError(400, 'assistant_model_version_required', '更新模型配置需要版本号');
    const baseUrl = normalizeBaseUrl(parsed.provider, parsed.baseUrl);
    const effective = effectiveModelSettings(parsed);
    this.assertDefaultEnabled(parsed.enabled, parsed.isDefault);

    return tenantTransaction(this.runtime, actor, 'models', 'update', async tx => {
      await this.requireAdmin(actor, tx);
      const [current] = await tx.select().from(assistantModels).where(and(
        eq(assistantModels.tenantId, actor.tenantId),
        eq(assistantModels.id, id),
      )).for('update');
      if (!current) throw new DomainError(404, 'assistant_model_not_found', '未找到模型配置');
      if (current.version !== parsed.version) {
        throw new DomainError(409, 'assistant_model_version_conflict', '模型配置已被其他管理员更新，请刷新后重试');
      }
      const [nameConflict] = await tx.select({ id: assistantModels.id }).from(assistantModels).where(and(
        eq(assistantModels.tenantId, actor.tenantId),
        eq(assistantModels.name, parsed.name),
        sql`${assistantModels.id} <> ${current.id}`,
      )).limit(1);
      if (nameConflict) throw new DomainError(409, 'assistant_model_name_conflict', '已存在同名模型配置');
      if (parsed.isDefault) await this.clearDefault(tx, actor.tenantId, current.id);
      const apiKey = parsed.apiKey?.trim();
      const [updated] = await tx.update(assistantModels).set({
        name: parsed.name,
        provider: parsed.provider,
        api: effective.api,
        modelId: parsed.modelId,
        baseUrl,
        apiKeyEncrypted: apiKey ? this.encryptApiKey(apiKey) : current.apiKeyEncrypted,
        supportsImages: parsed.supportsImages,
        contextWindow: effective.contextWindow,
        maxOutputTokens: effective.maxOutputTokens,
        reasoning: effective.reasoning,
        maxSteps: effective.maxSteps,
        timeoutMs: effective.timeoutMs,
        contextStrategy: effective.contextStrategy,
        compressionThreshold: effective.compressionThreshold,
        maxCostUsd: effective.maxCostUsd,
        enabled: parsed.enabled,
        isDefault: parsed.isDefault,
        version: current.version + 1,
        updatedAt: new Date().toISOString(),
      }).where(and(
        eq(assistantModels.tenantId, actor.tenantId),
        eq(assistantModels.id, current.id),
        eq(assistantModels.version, current.version),
      )).returning();
      if (!updated) throw new DomainError(409, 'assistant_model_version_conflict', '模型配置已被其他管理员更新，请刷新后重试');
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        actorId: actor.personId,
        action: 'assistant_model.update',
        entityId: updated.id,
        details: modelAuditDetails(updated),
      });
      return toAdminView(updated);
    });
  }

  async check(actor: Actor, id: string): Promise<AssistantModelCheckView> {
    return withTenantInvocation(this.runtime, actor, 'models', 'check', async () => {
      await this.requireAdmin(actor);
      const [model] = await moduleReadDatabase(this.runtime).select().from(assistantModels).where(and(
        eq(assistantModels.tenantId, actor.tenantId),
        eq(assistantModels.id, id),
      ));
      if (!model) throw new DomainError(404, 'assistant_model_not_found', '未找到模型配置');
      const config = toRunModelConfig(model);
      const startedAt = Date.now();
      try {
        const runtime = createPiRuntime(config, this.decryptRunModelApiKey(config));
        const result = await runtime.models.completeSimple(runtime.model, {
          messages: [{ role: 'user', content: 'Reply with OK.', timestamp: Date.now() }],
        }, {
          maxTokens: Math.min(16, config.maxOutputTokens),
          maxRetries: 0,
          timeoutMs: Math.min(config.timeoutMs, 15_000),
        });
        const ok = result.stopReason === 'stop' || result.stopReason === 'length';
        return {
          ok,
          message: ok ? '模型连接成功' : '模型未完成检查请求',
          latencyMs: Date.now() - startedAt,
          provider: config.provider,
          modelId: config.modelId,
        };
      } catch {
        return {
          ok: false,
          message: '模型连接检查失败',
          latencyMs: Date.now() - startedAt,
          provider: config.provider,
          modelId: config.modelId,
        };
      }
    });
  }

  async resolveEnabledModel(tenantId: string, requestedModelId?: string): Promise<AssistantRunModelConfig> {
    const db = moduleReadDatabase(this.runtime);
    const [model] = await db.select().from(assistantModels).where(and(
      eq(assistantModels.tenantId, tenantId),
      eq(assistantModels.enabled, true),
      sql`${assistantModels.apiKeyEncrypted} <> ''`,
      requestedModelId ? eq(assistantModels.id, requestedModelId) : eq(assistantModels.isDefault, true),
    ));
    if (!model) {
      if (requestedModelId) throw new DomainError(409, 'assistant_model_unavailable', '所选模型不可用或已停用');
      throw new DomainError(503, 'model_not_configured', '尚未配置可用的默认模型');
    }
    return toRunModelConfig(model);
  }

  decryptRunModelApiKey(config: AssistantRunModelConfig): string {
    try {
      return decryptAssistantModelApiKey(config.apiKeyEncrypted);
    } catch {
      throw new DomainError(503, 'assistant_model_key_unavailable', '模型凭据不可用，请联系组织管理员重新配置');
    }
  }

  private encryptApiKey(apiKey: string): string {
    try {
      return encryptAssistantModelApiKey(apiKey);
    } catch {
      throw new DomainError(503, 'assistant_model_encryption_unavailable', '模型凭据加密密钥不可用，请联系系统管理员配置');
    }
  }

  private async clearDefault(tx: Transaction, tenantId: string, exceptId?: string): Promise<void> {
    await tx.update(assistantModels).set({ isDefault: false, updatedAt: new Date().toISOString() }).where(and(
      eq(assistantModels.tenantId, tenantId),
      eq(assistantModels.isDefault, true),
      ...(exceptId ? [sql`${assistantModels.id} <> ${exceptId}`] : []),
    ));
  }

  private assertDefaultEnabled(enabled: boolean, isDefault: boolean): void {
    if (isDefault && !enabled) {
      throw new DomainError(400, 'assistant_model_default_disabled', '默认模型必须处于启用状态');
    }
  }

  private async requireAdmin(actor: Actor, tx?: Transaction): Promise<void> {
    const db = tx ?? moduleReadDatabase(this.runtime);
    const [person] = await db.select({ id: people.id }).from(people).where(and(
      eq(people.tenantId, actor.tenantId),
      eq(people.id, actor.personId),
      eq(people.active, true),
      organizationAdminPredicate(actor.tenantId, actor.personId),
    ));
    if (!person) throw new DomainError(403, 'ADMIN_REQUIRED', '此操作需要组织管理员权限');
  }
}

function normalizeBaseUrl(provider: ModelRecord['provider'], value: string | null | undefined): string | null {
  if (!value) {
    if (provider === 'openai-compatible') {
      throw new DomainError(400, 'assistant_model_base_url_required', '兼容 OpenAI 的模型必须提供基础地址');
    }
    return null;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new DomainError(400, 'assistant_model_base_url_invalid', '模型基础地址无效');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new DomainError(400, 'assistant_model_base_url_invalid', '模型基础地址不能包含凭据、查询参数或片段');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const loopback = host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
  if (url.protocol === 'http:' && loopback && (process.env.ASSISTANT_ALLOW_LOOPBACK_MODEL_URLS === 'true' || process.env.NODE_ENV === 'test')) {
    return url.toString().replace(/\/$/, '');
  }
  if (
    url.protocol !== 'https:'
    || loopback
    || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
    || host.includes(':')
    || url.port && url.port !== '443'
  ) {
    throw new DomainError(400, 'assistant_model_base_url_unsafe', '模型基础地址必须使用公开 HTTPS 地址');
  }
  return url.toString().replace(/\/$/, '');
}


function effectiveModelSettings(input: AssistantModelInput) {
  const api = effectiveModelApi(input.provider);
  if (input.api && input.api !== api) {
    throw new DomainError(400, 'assistant_model_api_provider_mismatch', '模型 API 必须与供应商匹配');
  }
  const effective = {
    api,
    contextWindow: input.contextWindow ?? 128_000,
    maxOutputTokens: input.maxOutputTokens ?? 4_096,
    reasoning: input.reasoning ?? 'default' as const,
    maxSteps: input.maxSteps ?? 8,
    timeoutMs: input.timeoutMs ?? 90_000,
    contextStrategy: input.contextStrategy ?? 'summary' as const,
    compressionThreshold: input.compressionThreshold ?? 0.75,
    maxCostUsd: input.maxCostUsd ?? null,
  };
  try {
    validatePiModelCapabilities({
      id: 'configuration-validation',
      provider: input.provider,
      modelId: input.modelId,
      baseUrl: input.baseUrl ?? null,
      apiKeyEncrypted: '',
      supportsImages: input.supportsImages,
      ...effective,
      version: 1,
    });
  } catch (error) {
    throw new DomainError(400, 'assistant_model_capability_unsupported', error instanceof Error ? error.message : '模型能力配置无效');
  }
  return effective;
}

function toPublicView(model: ModelRecord): AssistantModelView {
  return {
    id: model.id,
    name: model.name,
    provider: model.provider,
    modelId: model.modelId,
    supportsImages: model.supportsImages,
    isDefault: model.isDefault,
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxOutputTokens,
    reasoning: model.reasoning,
    maxSteps: model.maxSteps,
    timeoutMs: model.timeoutMs,
    contextStrategy: model.contextStrategy,
    compressionThreshold: model.compressionThreshold,
    maxCostUsd: model.maxCostUsd,
  };
}

function toAdminView(model: ModelRecord): AssistantModelAdminView {
  return {
    ...toPublicView(model),
    api: model.api,
    baseUrl: model.baseUrl,
    enabled: model.enabled,
    hasApiKey: model.apiKeyEncrypted.length > 0,
    version: model.version,
  };
}

function toRunModelConfig(model: ModelRecord): AssistantRunModelConfig {
  return {
    id: model.id,
    provider: model.provider,
    api: model.api,
    modelId: model.modelId,
    baseUrl: model.baseUrl,
    apiKeyEncrypted: model.apiKeyEncrypted,
    supportsImages: model.supportsImages,
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxOutputTokens,
    reasoning: model.reasoning,
    maxSteps: model.maxSteps,
    timeoutMs: model.timeoutMs,
    contextStrategy: model.contextStrategy,
    compressionThreshold: model.compressionThreshold,
    maxCostUsd: model.maxCostUsd,
    version: model.version,
  };
}

function modelAuditDetails(model: ModelRecord): Record<string, unknown> {
  return {
    provider: model.provider,
    api: model.api,
    modelId: model.modelId,
    supportsImages: model.supportsImages,
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxOutputTokens,
    reasoning: model.reasoning,
    maxSteps: model.maxSteps,
    timeoutMs: model.timeoutMs,
    contextStrategy: model.contextStrategy,
    compressionThreshold: model.compressionThreshold,
    maxCostUsd: model.maxCostUsd,
    enabled: model.enabled,
    isDefault: model.isDefault,
    version: model.version,
  };
}
