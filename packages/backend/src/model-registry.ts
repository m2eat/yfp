import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  assistantModelInputSchema,
  assistantProviderInputSchema,
  assistantModelLookupInputSchema,
  assistantProviderModelsInputSchema,
  type Actor,
  type AssistantModelAdminView,
  type AssistantModelCheckView,
  type AssistantModelInput,
  type AssistantModelLookupInput,
  type AssistantModelProvider,
  type AssistantReasoning,
  type AssistantModelView,
  type AssistantProviderInput,
  type AssistantProviderModelsInput,
  type AssistantProviderView,
  type DiscoveredModelView,
  type ModelCatalogProviderView,
  type ModelDiscoveryView,
  type ModelLookupView,
} from '@yfp/contracts';
import {
  agentMessages,
  agentRunLinks,
  agentSessions,
  assistantModelProviders,
  assistantModels,
  auditEvents,
  decryptAssistantModelApiKey,
  encryptAssistantModelApiKey,
  people,
  type AssistantRunModelConfig,
  type Runtime,
} from '@yfp/database';
import { DomainError } from './errors.js';
import {
  compressionBudget, createPiRuntime, defaultModelBaseUrl, effectiveModelApi, knownModelLimits, modeRequestOptions, validatePiModelCapabilities,
} from './agent-context.js';
import {
  DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_OUTPUT_TOKENS, ModelCatalogService, type CatalogModel,
} from './model-catalog.js';
import { moduleReadDatabase, tenantTransaction, withTenantInvocation } from './tenant-transaction.js';
import { organizationAdminPredicate } from './grants.js';

type ModelRecord = typeof assistantModels.$inferSelect;
type ProviderRecord = typeof assistantModelProviders.$inferSelect;
type ModelWithProvider = { model: ModelRecord; provider: ProviderRecord };
type RunOverrides = { reasoning?: AssistantReasoning; mode?: string | null };
type Transaction = Parameters<Parameters<Runtime['db']['transaction']>[0]>[0];

const LIST_TIMEOUT_MS = 15_000;

/** Providers hold endpoint and credential; models carry per-model parameters auto-filled from models.dev. */
export class ModelRegistryService {
  constructor(
    private readonly runtime: Runtime,
    private readonly catalog = new ModelCatalogService(),
  ) {}

  async listPublic(actor: Actor): Promise<AssistantModelView[]> {
    const rows = await this.modelsWithProvider(actor.tenantId, true);
    return rows.map(toPublicView);
  }

  async listProviders(actor: Actor): Promise<AssistantProviderView[]> {
    await this.requireAdmin(actor);
    this.catalog.warm();
    const db = moduleReadDatabase(this.runtime);
    const providers = await db.select().from(assistantModelProviders)
      .where(eq(assistantModelProviders.tenantId, actor.tenantId)).orderBy(asc(assistantModelProviders.name));
    const models = await this.modelsWithProvider(actor.tenantId, false);
    return providers.map(provider => ({
      ...toProviderView(provider),
      models: models.filter(row => row.provider.id === provider.id).map(toAdminView),
    }));
  }

  async catalogProviders(actor: Actor): Promise<ModelCatalogProviderView[]> {
    await this.requireAdmin(actor);
    try {
      return await this.catalog.providers();
    } catch {
      throw new DomainError(502, 'model_catalog_unavailable', '暂时无法读取 models.dev 模型目录，可改用自定义供应商');
    }
  }

  async createProvider(actor: Actor, input: AssistantProviderInput): Promise<AssistantProviderView> {
    const parsed = assistantProviderInputSchema.parse(input);
    const apiKey = parsed.apiKey?.trim();
    if (!apiKey) throw new DomainError(400, 'assistant_provider_api_key_required', '新供应商必须提供 API 密钥');
    const baseUrl = normalizeBaseUrl(parsed.kind, parsed.baseUrl);
    return tenantTransaction(this.runtime, actor, 'models', 'provider.create', async tx => {
      await this.requireAdmin(actor, tx);
      await this.assertProviderNameFree(tx, actor.tenantId, parsed.name);
      const [created] = await tx.insert(assistantModelProviders).values({
        tenantId: actor.tenantId, name: parsed.name, kind: parsed.kind, catalogId: parsed.catalogId, baseUrl,
        apiKeyEncrypted: this.encryptApiKey(apiKey),
      }).returning();
      await this.audit(tx, actor, 'assistant_provider.create', created!.id, providerAuditDetails(created!));
      return { ...toProviderView(created!), models: [] };
    });
  }

  async updateProvider(actor: Actor, id: string, input: AssistantProviderInput): Promise<AssistantProviderView> {
    const parsed = assistantProviderInputSchema.parse(input);
    if (!parsed.version) throw new DomainError(400, 'assistant_provider_version_required', '更新供应商需要版本号');
    const baseUrl = normalizeBaseUrl(parsed.kind, parsed.baseUrl);
    await tenantTransaction(this.runtime, actor, 'models', 'provider.update', async tx => {
      await this.requireAdmin(actor, tx);
      const current = await this.lockProvider(tx, actor.tenantId, id);
      if (current.version !== parsed.version) throw new DomainError(409, 'assistant_provider_version_conflict', '供应商已被其他管理员更新，请刷新后重试');
      if (current.kind !== parsed.kind) {
        const [model] = await tx.select({ id: assistantModels.id }).from(assistantModels)
          .where(and(eq(assistantModels.tenantId, actor.tenantId), eq(assistantModels.providerId, id))).limit(1);
        if (model) throw new DomainError(409, 'assistant_provider_kind_locked', '供应商已有模型，不能更改接口协议');
      }
      if (current.name !== parsed.name) await this.assertProviderNameFree(tx, actor.tenantId, parsed.name);
      const apiKey = parsed.apiKey?.trim();
      const [updated] = await tx.update(assistantModelProviders).set({
        name: parsed.name, kind: parsed.kind, catalogId: parsed.catalogId, baseUrl,
        apiKeyEncrypted: apiKey ? this.encryptApiKey(apiKey) : current.apiKeyEncrypted,
        version: current.version + 1, updatedAt: new Date().toISOString(),
      }).where(and(eq(assistantModelProviders.id, id), eq(assistantModelProviders.version, current.version))).returning();
      if (!updated) throw new DomainError(409, 'assistant_provider_version_conflict', '供应商已被其他管理员更新，请刷新后重试');
      await this.audit(tx, actor, 'assistant_provider.update', id, providerAuditDetails(updated));
    });
    return (await this.listProviders(actor)).find(provider => provider.id === id)!;
  }

  /** Lists models the provider actually serves, falling back to its catalog section, with auto-filled parameters. */
  async discover(actor: Actor, providerId: string): Promise<ModelDiscoveryView> {
    await this.requireAdmin(actor);
    const provider = await this.provider(actor.tenantId, providerId);
    const existing = new Set((await moduleReadDatabase(this.runtime).select({ modelId: assistantModels.modelId }).from(assistantModels)
      .where(and(eq(assistantModels.tenantId, actor.tenantId), eq(assistantModels.providerId, providerId)))).map(row => row.modelId));
    let catalogAvailable = true;
    const match = async (modelId: string) => {
      try { return await this.catalog.match(modelId, provider.catalogId); } catch { catalogAvailable = false; return null; }
    };
    let remote: Array<{ id: string; name: string | null }> | null = null;
    let providerError: string | null = null;
    try {
      remote = await listProviderModels(provider, this.decryptApiKey(provider.apiKeyEncrypted));
    } catch (error) {
      providerError = error instanceof DomainError ? error.message : '无法读取供应商的模型列表';
    }
    const models: DiscoveredModelView[] = [];
    if (remote) {
      for (const entry of remote) models.push(discovered(entry.id, entry.name, 'provider', await match(entry.id), existing.has(entry.id)));
    } else if (provider.catalogId) {
      try {
        const section = await this.catalog.provider(provider.catalogId);
        for (const model of section?.models.values() ?? []) models.push(discovered(model.id, model.name, 'catalog', model, existing.has(model.id)));
      } catch {
        catalogAvailable = false;
      }
    }
    models.sort((left, right) => Number(left.added) - Number(right.added) || left.modelId.localeCompare(right.modelId));
    return { models, providerError, catalogAvailable };
  }

  /**
   * For a model id typed by hand, which a provider that cannot list its models still serves: the parameters models.dev
   * has for it, and catalog models whose id or name contains it to pick from instead.
   */
  async lookup(actor: Actor, providerId: string, input: AssistantModelLookupInput): Promise<ModelLookupView> {
    const { query } = assistantModelLookupInputSchema.parse(input);
    await this.requireAdmin(actor);
    const provider = await this.provider(actor.tenantId, providerId);
    const existing = new Set((await moduleReadDatabase(this.runtime).select({ modelId: assistantModels.modelId }).from(assistantModels)
      .where(and(eq(assistantModels.tenantId, actor.tenantId), eq(assistantModels.providerId, providerId)))).map(row => row.modelId));
    try {
      const [entry, similar] = await Promise.all([this.catalog.match(query, provider.catalogId), this.catalog.search(query, provider.catalogId)]);
      return {
        model: discovered(query, null, 'manual', entry, existing.has(query)),
        suggestions: similar.filter(model => model.id.toLowerCase() !== query.toLowerCase()).map(model => discovered(model.id, model.name, 'catalog', model, existing.has(model.id))),
        catalogAvailable: true,
      };
    } catch {
      return { model: discovered(query, null, 'manual', null, existing.has(query)), suggestions: [], catalogAvailable: false };
    }
  }

  /** Adds the chosen models with parameters matched from the catalog; the first model becomes the default. */
  async addModels(actor: Actor, providerId: string, input: AssistantProviderModelsInput): Promise<AssistantProviderView> {
    const parsed = assistantProviderModelsInputSchema.parse(input);
    await this.requireAdmin(actor);
    const provider = await this.provider(actor.tenantId, providerId);
    const prepared = await Promise.all(parsed.models.map(async choice => {
      const entry = await this.catalog.match(choice.modelId, provider.catalogId).catch(() => null);
      return { choice, entry, settings: autoSettings(provider, choice.modelId, entry) };
    }));
    await tenantTransaction(this.runtime, actor, 'models', 'provider.add_models', async tx => {
      await this.requireAdmin(actor, tx);
      await this.lockProvider(tx, actor.tenantId, providerId);
      const [currentDefault] = await tx.select({ id: assistantModels.id }).from(assistantModels)
        .where(and(eq(assistantModels.tenantId, actor.tenantId), eq(assistantModels.isDefault, true))).limit(1);
      let needsDefault = !currentDefault;
      for (const { choice, entry, settings } of prepared) {
        const [duplicate] = await tx.select({ id: assistantModels.id }).from(assistantModels).where(and(
          eq(assistantModels.tenantId, actor.tenantId), eq(assistantModels.providerId, providerId), eq(assistantModels.modelId, choice.modelId),
        )).limit(1);
        if (duplicate) continue;
        const name = await this.uniqueModelName(tx, actor.tenantId, choice.name ?? entry?.name ?? choice.modelId, provider.name);
        const [created] = await tx.insert(assistantModels).values({
          tenantId: actor.tenantId, name, providerId, api: effectiveModelApi(provider.kind), modelId: choice.modelId,
          catalogModelId: entry?.id ?? null, ...settings, enabled: true, isDefault: needsDefault,
        }).returning();
        needsDefault = false;
        await this.audit(tx, actor, 'assistant_model.create', created!.id, modelAuditDetails(created!, provider));
      }
    });
    return (await this.listProviders(actor)).find(entry => entry.id === providerId)!;
  }

  async update(actor: Actor, id: string, input: AssistantModelInput): Promise<AssistantModelAdminView> {
    const parsed = assistantModelInputSchema.parse(input);
    if (!parsed.version) throw new DomainError(400, 'assistant_model_version_required', '更新模型配置需要版本号');
    this.assertDefaultEnabled(parsed.enabled, parsed.isDefault);
    return tenantTransaction(this.runtime, actor, 'models', 'update', async tx => {
      await this.requireAdmin(actor, tx);
      const [row] = await tx.select({ model: assistantModels, provider: assistantModelProviders }).from(assistantModels)
        .innerJoin(assistantModelProviders, eq(assistantModelProviders.id, assistantModels.providerId))
        .where(and(eq(assistantModels.tenantId, actor.tenantId), eq(assistantModels.id, id))).for('update', { of: assistantModels });
      if (!row) throw new DomainError(404, 'assistant_model_not_found', '未找到模型配置');
      const { model: current, provider } = row;
      if (current.version !== parsed.version) throw new DomainError(409, 'assistant_model_version_conflict', '模型配置已被其他管理员更新，请刷新后重试');
      const [nameConflict] = await tx.select({ id: assistantModels.id }).from(assistantModels).where(and(
        eq(assistantModels.tenantId, actor.tenantId), eq(assistantModels.name, parsed.name), sql`${assistantModels.id} <> ${current.id}`,
      )).limit(1);
      if (nameConflict) throw new DomainError(409, 'assistant_model_name_conflict', '已存在同名模型配置');
      const mode = parsed.mode === undefined ? current.mode : parsed.mode;
      if (mode !== null && !current.modes[mode]) throw new DomainError(400, 'assistant_model_mode_unsupported', '该模型不支持所选模式');
      const effective = effectiveModelSettings(provider, parsed);
      if (effective.contextStrategy === 'native' && effective.api !== 'openai-responses' && effective.api !== 'anthropic-messages') {
        throw new DomainError(400, 'assistant_model_capability_unsupported', '只有 OpenAI 与 Anthropic 官方接口支持供应商原生压缩');
      }
      if (effective.reasoning !== 'default' && current.reasoningLevels && !current.reasoningLevels.includes(effective.reasoning)) {
        throw new DomainError(400, 'assistant_model_capability_unsupported', '该模型不支持所选思考等级');
      }
      if (parsed.isDefault) await this.clearDefault(tx, actor.tenantId, current.id);
      const [updated] = await tx.update(assistantModels).set({
        name: parsed.name, modelId: parsed.modelId, supportsImages: parsed.supportsImages, ...effective,
        maxInputTokens: parsed.maxInputTokens === undefined ? current.maxInputTokens : parsed.maxInputTokens, mode,
        enabled: parsed.enabled, isDefault: parsed.isDefault, version: current.version + 1, updatedAt: new Date().toISOString(),
      }).where(and(eq(assistantModels.id, current.id), eq(assistantModels.version, current.version))).returning();
      if (!updated) throw new DomainError(409, 'assistant_model_version_conflict', '模型配置已被其他管理员更新，请刷新后重试');
      await this.audit(tx, actor, 'assistant_model.update', updated.id, modelAuditDetails(updated, provider));
      return toAdminView({ model: updated, provider });
    });
  }

  /** Removes a model; sessions that chose it fall back to the default, and the default moves to another enabled model. */
  async deleteModel(actor: Actor, id: string): Promise<void> {
    await tenantTransaction(this.runtime, actor, 'models', 'delete', async tx => {
      await this.requireAdmin(actor, tx);
      const [model] = await tx.select().from(assistantModels)
        .where(and(eq(assistantModels.tenantId, actor.tenantId), eq(assistantModels.id, id))).for('update');
      if (!model) throw new DomainError(404, 'assistant_model_not_found', '未找到模型配置');
      await this.removeModels(tx, actor, [model]);
    });
  }

  /** Removes a provider together with its models. */
  async deleteProvider(actor: Actor, id: string): Promise<void> {
    await tenantTransaction(this.runtime, actor, 'models', 'provider.delete', async tx => {
      await this.requireAdmin(actor, tx);
      const provider = await this.lockProvider(tx, actor.tenantId, id);
      const models = await tx.select().from(assistantModels)
        .where(and(eq(assistantModels.tenantId, actor.tenantId), eq(assistantModels.providerId, id))).for('update');
      await this.removeModels(tx, actor, models);
      await tx.delete(assistantModelProviders).where(eq(assistantModelProviders.id, id));
      await this.audit(tx, actor, 'assistant_provider.delete', id, providerAuditDetails(provider));
    });
  }

  private async removeModels(tx: Transaction, actor: Actor, models: ModelRecord[]): Promise<void> {
    if (models.length === 0) return;
    const ids = models.map(model => model.id);
    const tenant = actor.tenantId;
    // Past runs keep their own model snapshot; only the references are cleared.
    await tx.update(agentSessions).set({ modelId: null }).where(and(eq(agentSessions.tenantId, tenant), inArray(agentSessions.modelId, ids)));
    await tx.update(agentRunLinks).set({ modelId: null }).where(and(eq(agentRunLinks.tenantId, tenant), inArray(agentRunLinks.modelId, ids)));
    await tx.update(agentMessages).set({ modelId: null }).where(and(eq(agentMessages.tenantId, tenant), inArray(agentMessages.modelId, ids)));
    await tx.delete(assistantModels).where(and(eq(assistantModels.tenantId, tenant), inArray(assistantModels.id, ids)));
    for (const model of models) await this.audit(tx, actor, 'assistant_model.delete', model.id, { name: model.name, modelId: model.modelId, providerId: model.providerId });
    if (models.some(model => model.isDefault)) {
      const [next] = await tx.select({ id: assistantModels.id }).from(assistantModels)
        .where(and(eq(assistantModels.tenantId, tenant), eq(assistantModels.enabled, true)))
        .orderBy(asc(assistantModels.name), asc(assistantModels.id)).limit(1);
      if (next) await tx.update(assistantModels).set({ isDefault: true, updatedAt: new Date().toISOString() }).where(eq(assistantModels.id, next.id));
    }
  }

  /** Re-reads the catalog entry and replaces the model's capability parameters, keeping run settings. */
  async syncCatalog(actor: Actor, id: string): Promise<AssistantModelAdminView> {
    await this.requireAdmin(actor);
    const [row] = await this.modelsWithProvider(actor.tenantId, false, id);
    if (!row) throw new DomainError(404, 'assistant_model_not_found', '未找到模型配置');
    let entry: CatalogModel | null;
    try {
      entry = await this.catalog.match(row.model.modelId, row.provider.catalogId);
    } catch {
      throw new DomainError(502, 'model_catalog_unavailable', '暂时无法读取 models.dev 模型目录');
    }
    if (!entry) throw new DomainError(404, 'model_catalog_entry_not_found', 'models.dev 目录中没有匹配的模型');
    const settings = autoSettings(row.provider, row.model.modelId, entry);
    return tenantTransaction(this.runtime, actor, 'models', 'sync_catalog', async tx => {
      await this.requireAdmin(actor, tx);
      const [current] = await tx.select().from(assistantModels)
        .where(and(eq(assistantModels.tenantId, actor.tenantId), eq(assistantModels.id, id))).for('update');
      if (!current) throw new DomainError(404, 'assistant_model_not_found', '未找到模型配置');
      const reasoning = current.reasoning === 'default' || !settings.reasoningLevels || settings.reasoningLevels.includes(current.reasoning)
        ? current.reasoning : settings.reasoning;
      const [updated] = await tx.update(assistantModels).set({
        ...settings, reasoning, catalogModelId: entry!.id,
        mode: current.mode && settings.modes[current.mode] ? current.mode : null,
        version: current.version + 1, updatedAt: new Date().toISOString(),
      }).where(eq(assistantModels.id, id)).returning();
      await this.audit(tx, actor, 'assistant_model.sync_catalog', id, modelAuditDetails(updated!, row.provider));
      return toAdminView({ model: updated!, provider: row.provider });
    });
  }

  async check(actor: Actor, id: string): Promise<AssistantModelCheckView> {
    return withTenantInvocation(this.runtime, actor, 'models', 'check', async () => {
      await this.requireAdmin(actor);
      const [row] = await this.modelsWithProvider(actor.tenantId, false, id);
      if (!row) throw new DomainError(404, 'assistant_model_not_found', '未找到模型配置');
      const config = toRunModelConfig(row);
      const startedAt = Date.now();
      try {
        const runtime = createPiRuntime(config, this.decryptRunModelApiKey(config));
        const result = await runtime.models.completeSimple(runtime.model, {
          messages: [{ role: 'user', content: 'Reply with OK.', timestamp: Date.now() }],
        }, { ...modeRequestOptions(config), maxTokens: Math.min(16, config.maxOutputTokens), maxRetries: 0, timeoutMs: Math.min(config.timeoutMs, 15_000) });
        const ok = result.stopReason === 'stop' || result.stopReason === 'length';
        return { ok, message: ok ? '模型连接成功' : '模型未完成检查请求', latencyMs: Date.now() - startedAt, provider: config.provider, modelId: config.modelId };
      } catch {
        return { ok: false, message: '模型连接检查失败', latencyMs: Date.now() - startedAt, provider: config.provider, modelId: config.modelId };
      }
    });
  }

  /** The model's run settings, with the person's per-message reasoning and speed choices when the model supports them. */
  async resolveEnabledModel(tenantId: string, requestedModelId?: string, overrides: RunOverrides = {}): Promise<AssistantRunModelConfig> {
    const rows = await this.modelsWithProvider(tenantId, true, requestedModelId);
    const row = requestedModelId ? rows[0] : rows.find(candidate => candidate.model.isDefault);
    if (!row) {
      if (requestedModelId) throw new DomainError(409, 'assistant_model_unavailable', '所选模型不可用或已停用');
      throw new DomainError(503, 'model_not_configured', '尚未配置可用的默认模型');
    }
    const { reasoning, mode } = overrides;
    if (reasoning && reasoning !== 'default' && row.model.reasoningLevels && !row.model.reasoningLevels.includes(reasoning)) {
      throw new DomainError(400, 'assistant_model_capability_unsupported', '所选模型不支持该思考等级');
    }
    if (typeof mode === 'string' && !row.model.modes[mode]) {
      throw new DomainError(400, 'assistant_model_mode_unsupported', '所选模型不支持该速度模式');
    }
    return toRunModelConfig({
      provider: row.provider,
      model: { ...row.model, reasoning: reasoning ?? row.model.reasoning, mode: mode === undefined ? row.model.mode : mode },
    });
  }

  decryptRunModelApiKey(config: AssistantRunModelConfig): string {
    return this.decryptApiKey(config.apiKeyEncrypted);
  }

  private async modelsWithProvider(tenantId: string, usableOnly: boolean, modelId?: string): Promise<ModelWithProvider[]> {
    return moduleReadDatabase(this.runtime).select({ model: assistantModels, provider: assistantModelProviders }).from(assistantModels)
      .innerJoin(assistantModelProviders, and(
        eq(assistantModelProviders.tenantId, assistantModels.tenantId), eq(assistantModelProviders.id, assistantModels.providerId),
      ))
      .where(and(
        eq(assistantModels.tenantId, tenantId),
        ...(modelId ? [eq(assistantModels.id, modelId)] : []),
        ...(usableOnly ? [eq(assistantModels.enabled, true), sql`${assistantModelProviders.apiKeyEncrypted} <> ''`] : []),
      ))
      .orderBy(asc(assistantModels.name), asc(assistantModels.id));
  }

  private async provider(tenantId: string, id: string): Promise<ProviderRecord> {
    const [provider] = await moduleReadDatabase(this.runtime).select().from(assistantModelProviders)
      .where(and(eq(assistantModelProviders.tenantId, tenantId), eq(assistantModelProviders.id, id)));
    if (!provider) throw new DomainError(404, 'assistant_provider_not_found', '未找到模型供应商');
    return provider;
  }

  private async lockProvider(tx: Transaction, tenantId: string, id: string): Promise<ProviderRecord> {
    const [provider] = await tx.select().from(assistantModelProviders)
      .where(and(eq(assistantModelProviders.tenantId, tenantId), eq(assistantModelProviders.id, id))).for('update');
    if (!provider) throw new DomainError(404, 'assistant_provider_not_found', '未找到模型供应商');
    return provider;
  }

  private async assertProviderNameFree(tx: Transaction, tenantId: string, name: string): Promise<void> {
    const [conflict] = await tx.select({ id: assistantModelProviders.id }).from(assistantModelProviders)
      .where(and(eq(assistantModelProviders.tenantId, tenantId), eq(assistantModelProviders.name, name))).limit(1);
    if (conflict) throw new DomainError(409, 'assistant_provider_name_conflict', '已存在同名供应商');
  }

  /** Model names are tenant-unique; the same model offered by two providers gets the provider name appended. */
  private async uniqueModelName(tx: Transaction, tenantId: string, preferred: string, providerName: string): Promise<string> {
    const candidates = [preferred, `${preferred} · ${providerName}`].map(name => name.slice(0, 120));
    const taken = new Set((await tx.select({ name: assistantModels.name }).from(assistantModels)
      .where(and(eq(assistantModels.tenantId, tenantId), inArray(assistantModels.name, candidates)))).map(row => row.name));
    const free = candidates.find(name => !taken.has(name));
    if (free) return free;
    for (let index = 2; ; index += 1) {
      const name = `${candidates[1]!.slice(0, 112)} ${index}`;
      const [conflict] = await tx.select({ id: assistantModels.id }).from(assistantModels)
        .where(and(eq(assistantModels.tenantId, tenantId), eq(assistantModels.name, name))).limit(1);
      if (!conflict) return name;
    }
  }

  private decryptApiKey(encrypted: string): string {
    try {
      return decryptAssistantModelApiKey(encrypted);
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

  private async audit(tx: Transaction, actor: Actor, action: string, entityId: string, details: Record<string, unknown>): Promise<void> {
    await tx.insert(auditEvents).values({ tenantId: actor.tenantId, actorId: actor.personId, action, entityId, details });
  }

  private async clearDefault(tx: Transaction, tenantId: string, exceptId?: string): Promise<void> {
    await tx.update(assistantModels).set({ isDefault: false, updatedAt: new Date().toISOString() }).where(and(
      eq(assistantModels.tenantId, tenantId),
      eq(assistantModels.isDefault, true),
      ...(exceptId ? [sql`${assistantModels.id} <> ${exceptId}`] : []),
    ));
  }

  private assertDefaultEnabled(enabled: boolean, isDefault: boolean): void {
    if (isDefault && !enabled) throw new DomainError(400, 'assistant_model_default_disabled', '默认模型必须处于启用状态');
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

/** Reads the provider's own model list with its credential; never follows redirects with credentials. */
export async function listProviderModels(provider: ProviderRecord, apiKey: string): Promise<Array<{ id: string; name: string | null }>> {
  const base = (provider.baseUrl ?? defaultModelBaseUrl(provider.kind) ?? '').replace(/\/$/, '');
  if (!base) throw new DomainError(400, 'assistant_provider_base_url_required', '该供应商缺少基础地址');
  const request = async (url: string, headers: Record<string, string>) => {
    let response: Response;
    try {
      response = await fetch(url, { headers: { accept: 'application/json', ...headers }, redirect: 'error', signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
    } catch {
      throw new DomainError(502, 'assistant_provider_list_unreachable', '无法连接供应商的模型列表接口');
    }
    if (response.status === 401 || response.status === 403) throw new DomainError(502, 'assistant_provider_list_unauthorized', '供应商拒绝了 API 密钥，无法读取模型列表');
    if (!response.ok) throw new DomainError(502, 'assistant_provider_list_failed', `供应商模型列表接口返回 ${response.status}`);
    return response.json() as Promise<Record<string, unknown>>;
  };
  if (provider.kind === 'anthropic') {
    const root = base.endsWith('/v1') ? base : `${base}/v1`;
    const body = await request(`${root}/models?limit=1000`, { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' });
    return listOf(body.data).filter(item => typeof item.id === 'string')
      .map(item => ({ id: item.id as string, name: typeof item.display_name === 'string' ? item.display_name : null }));
  }
  if (provider.kind === 'google') {
    const body = await request(`${base}/models?pageSize=1000`, { 'x-goog-api-key': apiKey });
    return listOf(body.models)
      .filter(item => typeof item.name === 'string' && (!Array.isArray(item.supportedGenerationMethods) || item.supportedGenerationMethods.includes('generateContent')))
      .map(item => ({ id: (item.name as string).replace(/^models\//, ''), name: typeof item.displayName === 'string' ? item.displayName : null }));
  }
  const body = await request(`${base}/models`, { authorization: `Bearer ${apiKey}` });
  return listOf(body.data).filter(item => typeof item.id === 'string').map(item => ({ id: item.id as string, name: null }));
}

function listOf(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object') : [];
}

function discovered(modelId: string, name: string | null, source: DiscoveredModelView['source'], entry: CatalogModel | null, added: boolean): DiscoveredModelView {
  return {
    modelId, name: name ?? entry?.name ?? modelId, source, catalogModelId: entry?.id ?? null, added,
    supportsImages: entry?.supportsImages ?? false,
    contextWindow: entry?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxInputTokens: entry?.maxInputTokens ?? null,
    maxOutputTokens: entry?.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    reasoning: entry?.reasoning ?? false,
    reasoningLevels: entry?.reasoningLevels ?? null,
    modes: Object.keys(entry?.modes ?? {}),
    toolCall: entry ? entry.toolCall : null,
    costInputPerMtok: entry?.cost?.input ?? null,
    costOutputPerMtok: entry?.cost?.output ?? null,
  };
}

/** Catalog parameters, kept within the limits the model library itself knows for the model. */
function autoSettings(provider: ProviderRecord, modelId: string, entry: CatalogModel | null) {
  let contextWindow = entry?.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
  let maxOutputTokens = entry?.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
  let supportsImages = entry?.supportsImages ?? false;
  const known = knownModelLimits(runConfig(provider, { modelId, contextWindow, maxOutputTokens, supportsImages }));
  if (known) {
    contextWindow = Math.min(contextWindow, known.contextWindow);
    maxOutputTokens = Math.min(maxOutputTokens, known.maxOutputTokens);
    supportsImages = supportsImages && known.supportsImages;
  }
  return {
    supportsImages,
    contextWindow: Math.max(contextWindow, 2_048),
    maxInputTokens: entry?.maxInputTokens && entry.maxInputTokens < contextWindow ? entry.maxInputTokens : null,
    maxOutputTokens: Math.max(maxOutputTokens, 1),
    reasoning: entry?.reasoning === false ? 'off' as const : 'default' as const,
    reasoningLevels: entry?.reasoningLevels ?? null,
    modes: entry?.modes ?? {},
    cost: entry?.cost ?? null,
  };
}

function runConfig(provider: ProviderRecord, model: { modelId: string; contextWindow: number; maxOutputTokens: number; supportsImages: boolean }): AssistantRunModelConfig {
  return {
    id: 'configuration-validation', provider: provider.kind, api: effectiveModelApi(provider.kind), modelId: model.modelId,
    baseUrl: provider.baseUrl, apiKeyEncrypted: '', supportsImages: model.supportsImages,
    contextWindow: model.contextWindow, maxOutputTokens: model.maxOutputTokens, reasoning: 'default', maxSteps: 8, timeoutMs: 90_000,
    contextStrategy: 'summary', compressionThreshold: 0.75, maxCostUsd: null, version: 1,
  };
}

/**
 * Model endpoints may be intranet services (`http://10.x.x.x:8000/v1`), which is the default policy. Link-local
 * addresses (cloud metadata) are always refused, loopback needs `ASSISTANT_ALLOW_LOOPBACK_MODEL_URLS=true`, and
 * `ASSISTANT_MODEL_URL_POLICY=public-https` restricts endpoints to public HTTPS hosts.
 */
function normalizeBaseUrl(kind: AssistantModelProvider, value: string | null | undefined): string | null {
  if (!value) {
    if (kind === 'openai-compatible') throw new DomainError(400, 'assistant_model_base_url_required', '兼容 OpenAI 的供应商必须提供基础地址');
    return null;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new DomainError(400, 'assistant_model_base_url_invalid', '模型基础地址无效');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new DomainError(400, 'assistant_model_base_url_invalid', '模型基础地址必须以 http:// 或 https:// 开头');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new DomainError(400, 'assistant_model_base_url_invalid', '模型基础地址不能包含凭据、查询参数或片段');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const ipv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) ? host.split('.').map(Number) : null;
  const loopback = host === 'localhost' || host.endsWith('.localhost') || host === '::1' || ipv4?.[0] === 127;
  const linkLocal = (ipv4?.[0] === 169 && ipv4[1] === 254) || /^fe[89ab][0-9a-f]:/.test(host) || host === '0.0.0.0' || host === '::';
  if (linkLocal) throw new DomainError(400, 'assistant_model_base_url_unsafe', '模型基础地址不能使用链路本地或未指定地址');
  if (loopback) {
    if (process.env.ASSISTANT_ALLOW_LOOPBACK_MODEL_URLS === 'true' || process.env.NODE_ENV === 'test') return url.toString().replace(/\/$/, '');
    throw new DomainError(400, 'assistant_model_base_url_unsafe', '本机地址需由系统管理员开启 ASSISTANT_ALLOW_LOOPBACK_MODEL_URLS 后才能使用');
  }
  if (process.env.ASSISTANT_MODEL_URL_POLICY === 'public-https') {
    const privateHost = Boolean(ipv4) || host.includes(':') || !host.includes('.');
    if (url.protocol !== 'https:' || privateHost || (url.port && url.port !== '443')) {
      throw new DomainError(400, 'assistant_model_base_url_unsafe', '当前部署只允许公开 HTTPS 模型地址');
    }
  }
  return url.toString().replace(/\/$/, '');
}

function effectiveModelSettings(provider: ProviderRecord, input: AssistantModelInput) {
  const effective = {
    api: effectiveModelApi(provider.kind),
    contextWindow: input.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxOutputTokens: input.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    reasoning: input.reasoning ?? 'default' as const,
    maxSteps: input.maxSteps ?? 8,
    timeoutMs: input.timeoutMs ?? 90_000,
    contextStrategy: input.contextStrategy ?? 'summary' as const,
    compressionThreshold: input.compressionThreshold ?? 0.75,
    maxCostUsd: input.maxCostUsd ?? null,
  };
  try {
    validatePiModelCapabilities({ ...runConfig(provider, { ...effective, modelId: input.modelId, supportsImages: input.supportsImages }), ...effective });
  } catch (error) {
    throw new DomainError(400, 'assistant_model_capability_unsupported', error instanceof Error ? error.message : '模型能力配置无效');
  }
  return effective;
}

function toProviderView(provider: ProviderRecord): Omit<AssistantProviderView, 'models'> {
  return {
    id: provider.id, name: provider.name, kind: provider.kind, catalogId: provider.catalogId, baseUrl: provider.baseUrl,
    hasApiKey: provider.apiKeyEncrypted.length > 0, version: provider.version,
  };
}

function toPublicView({ model, provider }: ModelWithProvider): AssistantModelView {
  return {
    id: model.id,
    name: model.name,
    provider: provider.kind,
    providerId: provider.id,
    providerName: provider.name,
    providerCatalogId: provider.catalogId,
    reasoningLevels: model.reasoningLevels,
    modes: Object.entries(model.modes).map(([name, mode]) => ({ name, costInputPerMtok: mode.cost?.input ?? null, costOutputPerMtok: mode.cost?.output ?? null })),
    modelId: model.modelId,
    supportsImages: model.supportsImages,
    isDefault: model.isDefault,
    contextWindow: model.contextWindow,
    maxInputTokens: model.maxInputTokens,
    maxOutputTokens: model.maxOutputTokens,
    reasoning: model.reasoning,
    mode: model.mode,
    maxSteps: model.maxSteps,
    timeoutMs: model.timeoutMs,
    contextStrategy: model.contextStrategy,
    compressionThreshold: model.compressionThreshold,
    maxCostUsd: model.maxCostUsd,
  };
}

function toAdminView(row: ModelWithProvider): AssistantModelAdminView {
  return {
    ...toPublicView(row),
    api: row.model.api,
    catalogModelId: row.model.catalogModelId,
    costInputPerMtok: row.model.cost?.input ?? null,
    costOutputPerMtok: row.model.cost?.output ?? null,
    compressionAtTokens: compressionBudget(toRunModelConfig(row)),
    enabled: row.model.enabled,
    version: row.model.version,
  };
}

function toRunModelConfig({ model, provider }: ModelWithProvider): AssistantRunModelConfig {
  return {
    id: model.id,
    provider: provider.kind,
    api: model.api,
    modelId: model.modelId,
    baseUrl: provider.baseUrl,
    apiKeyEncrypted: provider.apiKeyEncrypted,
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
    maxInputTokens: model.maxInputTokens,
    cost: model.cost,
    mode: model.mode && model.modes[model.mode] ? { name: model.mode, ...model.modes[model.mode]! } : null,
  };
}

function providerAuditDetails(provider: ProviderRecord): Record<string, unknown> {
  return { name: provider.name, kind: provider.kind, catalogId: provider.catalogId, baseUrl: provider.baseUrl, version: provider.version };
}

function modelAuditDetails(model: ModelRecord, provider: ProviderRecord): Record<string, unknown> {
  return {
    providerId: provider.id, provider: provider.kind, api: model.api, modelId: model.modelId, catalogModelId: model.catalogModelId,
    supportsImages: model.supportsImages, contextWindow: model.contextWindow, maxInputTokens: model.maxInputTokens,
    maxOutputTokens: model.maxOutputTokens, reasoning: model.reasoning, reasoningLevels: model.reasoningLevels, mode: model.mode, maxSteps: model.maxSteps, timeoutMs: model.timeoutMs, contextStrategy: model.contextStrategy,
    compressionThreshold: model.compressionThreshold, maxCostUsd: model.maxCostUsd, enabled: model.enabled, isDefault: model.isDefault,
    version: model.version,
  };
}
