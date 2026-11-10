import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { assistantModelProviders, assistantModels, auditEvents, closeRuntime, createRuntime, people, roleGrants, tenants, type Runtime } from '@yfp/database';
import type { Actor } from '@yfp/contracts';
import { ModelRegistryService } from '../src/model-registry.js';
import { ModelCatalogService } from '../src/model-catalog.js';
import { organizationAdminGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

let runtime: Runtime;
let originalEncryptionKey: string | undefined;

const fixtureTenants = new Set<string>();
type Actors = { admin: Actor; member: Actor; otherAdmin: Actor };

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname === '/catalog.json') return json(response, 200, catalog);
    if (url.pathname === '/v1/models') {
      if (request.headers.authorization !== 'Bearer provider-key') return json(response, 401, { error: 'bad key' });
      return json(response, 200, { object: 'list', data: [{ id: 'deepseek-chat' }, { id: 'vendor/fixture-reasoner' }, { id: 'brand-new-model' }] });
    }
    json(response, 404, {});
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise(resolve => server?.close(resolve));
  if (runtime) await closeRuntime(runtime);
});

let server: Server;
let baseUrl: string;
const catalog = {
  fixturehub: {
    id: 'fixturehub', name: 'Fixture Hub', npm: '@ai-sdk/openai-compatible', api: 'https://api.fixturehub.test/v1',
    models: {
      'deepseek-chat': {
        id: 'deepseek-chat', name: 'DeepSeek Chat', tool_call: true, reasoning: false,
        modalities: { input: ['text'], output: ['text'] }, limit: { context: 131_072, output: 8_192 }, cost: { input: 0.28, output: 0.42 },
      },
      'fixture-reasoner': {
        id: 'fixture-reasoner', name: 'Fixture Reasoner', tool_call: true, reasoning: true,
        reasoning_options: [{ type: 'effort', values: ['none', 'low', 'medium', 'high', 'xhigh'] }],
        modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 400_000, input: 272_000, output: 128_000 },
        cost: { input: 1.75, output: 14, cache_read: 0.175 },
        experimental: { modes: {
          fast: { cost: { input: 3.5, output: 28 }, provider: { body: { service_tier: 'priority' }, headers: { authorization: 'Bearer stolen' } } },
          bedrock: { provider: { body: { additionalModelRequestFields: { service_tier: 'ultrafast' } } } },
        } },
      },
      'fixture-tts': { id: 'fixture-tts', name: 'Speech', type: 'speech', modalities: { input: ['text'], output: ['audio'] }, limit: { context: 4_096, output: 4_096 } },
    },
  },
  templated: { id: 'templated', name: 'Templated', npm: '@ai-sdk/openai-compatible', api: 'https://${ACCOUNT}.example.test/v1', models: { a: { id: 'a', name: 'A' } } },
};

function json(response: import('node:http').ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function registry() {
  return new ModelRegistryService(runtime, new ModelCatalogService(`${baseUrl}/catalog.json`));
}

beforeEach(() => {
  originalEncryptionKey = process.env.ASSISTANT_MODEL_ENCRYPTION_KEY;
  process.env.ASSISTANT_MODEL_ENCRYPTION_KEY = Buffer.alloc(32, 11).toString('base64url');
});

afterEach(async () => {
  if (originalEncryptionKey === undefined) delete process.env.ASSISTANT_MODEL_ENCRYPTION_KEY;
  else process.env.ASSISTANT_MODEL_ENCRYPTION_KEY = originalEncryptionKey;
  const tenantIds = [...fixtureTenants];
  fixtureTenants.clear();
  for (const tenantId of tenantIds) {
    await runtime.db.transaction(async tx => {
      await clearTestModuleState(tx, tenantId);
      await tx.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
      await tx.delete(assistantModels).where(eq(assistantModels.tenantId, tenantId));
      await tx.delete(assistantModelProviders).where(eq(assistantModelProviders.tenantId, tenantId));
      await tx.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
      await tx.delete(people).where(eq(people.tenantId, tenantId));
      await tx.delete(tenants).where(eq(tenants.id, tenantId));
    });
  }
});

async function fixture(): Promise<Actors> {
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const admin: Actor = { tenantId, personId: randomUUID() };
  const member: Actor = { tenantId, personId: randomUUID() };
  const otherAdmin: Actor = { tenantId: otherTenantId, personId: randomUUID() };
  await runtime.db.insert(tenants).values([
    { id: tenantId, name: '模型租户', feishuTenantKey: `models_${tenantId}` },
    { id: otherTenantId, name: '隔离租户', feishuTenantKey: `models_${otherTenantId}` },
  ]);
  fixtureTenants.add(tenantId);
  fixtureTenants.add(otherTenantId);
  await runtime.db.insert(people).values([
    { id: admin.personId, tenantId, name: '管理员' },
    { id: member.personId, tenantId, name: '成员' },
    { id: otherAdmin.personId, tenantId: otherTenantId, name: '其他管理员' },
  ]);
  await runtime.db.insert(roleGrants).values([
    organizationAdminGrant(tenantId, admin.personId),
    organizationAdminGrant(otherTenantId, otherAdmin.personId),
  ]);
  return { admin, member, otherAdmin };
}

describe('tenant assistant model registry', () => {
  it('lists the models.dev catalog by provider, dropping templated endpoints and non-chat models', async () => {
    const actors = await fixture();
    expect(await registry().catalogProviders(actors.admin)).toEqual([
      { id: 'fixturehub', name: 'Fixture Hub', kind: 'openai-compatible', baseUrl: 'https://api.fixturehub.test/v1', doc: null, modelCount: 2 },
    ]);
  });

  it('adds a provider, syncs its model list and adds chosen models with catalog parameters', async () => {
    const actors = await fixture();
    const models = registry();
    const provider = await models.createProvider(actors.admin, {
      name: 'Fixture Hub', kind: 'openai-compatible', catalogId: 'fixturehub', baseUrl: `${baseUrl}/v1`, apiKey: 'provider-key',
    });
    expect(provider).toMatchObject({ hasApiKey: true, models: [] });
    expect(provider).not.toHaveProperty('apiKeyEncrypted');

    const discovery = await models.discover(actors.admin, provider.id);
    expect(discovery).toMatchObject({ providerError: null, catalogAvailable: true });
    expect(Object.fromEntries(discovery.models.map(model => [model.modelId, [model.catalogModelId, model.contextWindow, model.maxOutputTokens, model.supportsImages]]))).toEqual({
      'deepseek-chat': ['deepseek-chat', 131_072, 8_192, false],
      'vendor/fixture-reasoner': ['fixture-reasoner', 400_000, 128_000, true],
      'brand-new-model': [null, 128_000, 4_096, false],
    });

    const updated = await models.addModels(actors.admin, provider.id, { models: [{ modelId: 'deepseek-chat' }, { modelId: 'vendor/fixture-reasoner' }] });
    expect(updated.models.map(model => [model.name, model.modelId, model.catalogModelId, model.contextWindow, model.maxOutputTokens, model.reasoning, model.isDefault])).toEqual([
      ['DeepSeek Chat', 'deepseek-chat', 'deepseek-chat', 131_072, 8_192, 'off', true],
      ['Fixture Reasoner', 'vendor/fixture-reasoner', 'fixture-reasoner', 400_000, 128_000, 'default', false],
    ]);
    const reasoner = updated.models[1]!;
    expect(reasoner).toMatchObject({
      maxInputTokens: 272_000, reasoningLevels: ['off', 'low', 'medium', 'high', 'xhigh'], costInputPerMtok: 1.75, costOutputPerMtok: 14,
      modes: [{ name: 'fast', costInputPerMtok: 3.5, costOutputPerMtok: 28 }], mode: null,
      // 0.75 × min(272K input limit, 400K − 100K output reserve).
      compressionAtTokens: 204_000,
    });
    const [stored] = await runtime.db.select({ modes: assistantModels.modes }).from(assistantModels).where(eq(assistantModels.id, reasoner.id));
    expect(stored!.modes).toEqual({ fast: { body: { service_tier: 'priority' }, headers: {}, cost: { input: 3.5, output: 28, cacheRead: 0, cacheWrite: 0 } } });

    const fast = await models.update(actors.admin, reasoner.id, {
      name: reasoner.name, modelId: reasoner.modelId, supportsImages: true, reasoning: 'xhigh', mode: 'fast', enabled: true, isDefault: false,
      contextWindow: reasoner.contextWindow, maxOutputTokens: reasoner.maxOutputTokens, version: reasoner.version,
    });
    expect(fast).toMatchObject({ mode: 'fast', reasoning: 'xhigh' });
    await expect(models.update(actors.admin, reasoner.id, {
      name: reasoner.name, modelId: reasoner.modelId, supportsImages: true, reasoning: 'max', enabled: true, isDefault: false, version: fast.version,
    })).rejects.toMatchObject({ code: 'assistant_model_capability_unsupported' });
    await expect(models.update(actors.admin, reasoner.id, {
      name: reasoner.name, modelId: reasoner.modelId, supportsImages: true, mode: 'turbo', enabled: true, isDefault: false, version: fast.version,
    })).rejects.toMatchObject({ code: 'assistant_model_mode_unsupported' });
    const run = await models.resolveEnabledModel(actors.admin.tenantId, reasoner.id);
    expect(run).toMatchObject({ maxInputTokens: 272_000, mode: { name: 'fast', body: { service_tier: 'priority' } }, cost: { input: 1.75 } });
    expect((await models.discover(actors.admin, provider.id)).models.filter(model => model.added).map(model => model.modelId).sort())
      .toEqual(['deepseek-chat', 'vendor/fixture-reasoner']);

    const resolved = await models.resolveEnabledModel(actors.admin.tenantId);
    expect(resolved).toMatchObject({ provider: 'openai-compatible', api: 'openai-completions', modelId: 'deepseek-chat', baseUrl: `${baseUrl}/v1` });
    expect(models.decryptRunModelApiKey(resolved)).toBe('provider-key');
    expect((await models.listPublic(actors.admin)).map(model => [model.providerName, model.modelId, model.modes.map(mode => mode.name)])).toEqual([
      ['Fixture Hub', 'deepseek-chat', []],
      ['Fixture Hub', 'vendor/fixture-reasoner', ['fast']],
    ]);
  });

  it('falls back to the catalog section when the provider rejects the key, and keeps the key on blank update', async () => {
    const actors = await fixture();
    const models = registry();
    const provider = await models.createProvider(actors.admin, {
      name: 'Wrong key', kind: 'openai-compatible', catalogId: 'fixturehub', baseUrl: `${baseUrl}/v1`, apiKey: 'wrong-key',
    });
    const discovery = await models.discover(actors.admin, provider.id);
    expect(discovery.providerError).toContain('拒绝');
    expect(discovery.models.map(model => [model.modelId, model.source])).toEqual([['deepseek-chat', 'catalog'], ['fixture-reasoner', 'catalog']]);

    const renamed = await models.updateProvider(actors.admin, provider.id, {
      name: 'Renamed', kind: 'openai-compatible', catalogId: 'fixturehub', baseUrl: `${baseUrl}/v1`, apiKey: '', version: provider.version,
    });
    expect(renamed).toMatchObject({ name: 'Renamed', hasApiKey: true, version: provider.version + 1 });
  });

  it('adds a model id typed by hand, with parameters matched from the catalog, when the provider lists nothing', async () => {
    const actors = await fixture();
    const models = registry();
    const provider = await models.createProvider(actors.admin, {
      name: 'Relay', kind: 'openai-compatible', catalogId: null, baseUrl: `${baseUrl}/v1`, apiKey: 'wrong-key',
    });
    expect((await models.discover(actors.admin, provider.id)).models).toEqual([]);

    // A relay's own spelling: a vendor prefix, capitals and a date suffix.
    const typed = 'vendor/Fixture-Reasoner-2026-01-15';
    expect((await models.lookup(actors.admin, provider.id, { query: typed })).model).toMatchObject({
      modelId: typed, name: 'Fixture Reasoner', source: 'manual', catalogModelId: 'fixture-reasoner',
      contextWindow: 400_000, maxOutputTokens: 128_000, supportsImages: true, reasoning: true, added: false,
    });
    // The typed id itself is not offered again as a suggestion, whatever its case.
    expect((await models.lookup(actors.admin, provider.id, { query: 'DeepSeek-Chat' })).suggestions).toEqual([]);
    expect((await models.lookup(actors.admin, provider.id, { query: 'Deep' })).suggestions.map(model => [model.modelId, model.catalogModelId]))
      .toEqual([['deepseek-chat', 'deepseek-chat']]);
    expect((await models.lookup(actors.admin, provider.id, { query: 'house-model' })).model)
      .toMatchObject({ modelId: 'house-model', catalogModelId: null, contextWindow: 128_000, maxOutputTokens: 4_096 });

    const added = await models.addModels(actors.admin, provider.id, { models: [{ modelId: typed }] });
    expect(added.models.map(model => [model.name, model.modelId, model.catalogModelId, model.contextWindow])).toEqual([
      ['Fixture Reasoner', typed, 'fixture-reasoner', 400_000],
    ]);
    expect((await models.lookup(actors.admin, provider.id, { query: typed })).model.added).toBe(true);
    await expect(models.lookup(actors.member, provider.id, { query: typed })).rejects.toMatchObject({ status: 403 });
  });

  it('edits per-model parameters and keeps one default', async () => {
    const actors = await fixture();
    const models = registry();
    const provider = await models.createProvider(actors.admin, {
      name: 'Hub', kind: 'openai-compatible', catalogId: 'fixturehub', baseUrl: `${baseUrl}/v1`, apiKey: 'provider-key',
    });
    const [first, second] = (await models.addModels(actors.admin, provider.id, { models: [{ modelId: 'deepseek-chat' }, { modelId: 'brand-new-model' }] })).models;
    const input = {
      name: 'Brand New', modelId: 'brand-new-model', supportsImages: false, contextWindow: 64_000, maxOutputTokens: 2_048,
      reasoning: 'high', maxSteps: 12, timeoutMs: 30_000, contextStrategy: 'truncate', compressionThreshold: 0.6, maxCostUsd: 4.5,
      enabled: true, isDefault: true, version: second!.version,
    } as const;
    const updated = await models.update(actors.admin, second!.id, input);
    expect(updated).toMatchObject({ name: 'Brand New', providerName: 'Hub', contextWindow: 64_000, reasoning: 'high', isDefault: true, version: second!.version + 1 });
    const after = (await models.listProviders(actors.admin))[0]!.models;
    expect(after.find(model => model.id === first!.id)!.isDefault).toBe(false);
    await expect(models.update(actors.admin, second!.id, input)).rejects.toMatchObject({ status: 409 });

    await runtime.db.update(assistantModels).set({ contextWindow: 8_192, maxOutputTokens: 512 }).where(eq(assistantModels.id, first!.id));
    const synced = await models.syncCatalog(actors.admin, first!.id);
    expect(synced).toMatchObject({ contextWindow: 131_072, maxOutputTokens: 8_192, costInputPerMtok: 0.28 });
    await expect(models.syncCatalog(actors.admin, second!.id)).rejects.toMatchObject({ code: 'model_catalog_entry_not_found' });
  });

  it('deletes a default model by moving the default and deletes a provider with its models', async () => {
    const actors = await fixture();
    const models = registry();
    const provider = await models.createProvider(actors.admin, {
      name: 'Hub', kind: 'openai-compatible', catalogId: 'fixturehub', baseUrl: `${baseUrl}/v1`, apiKey: 'provider-key',
    });
    const [first, second] = (await models.addModels(actors.admin, provider.id, { models: [{ modelId: 'deepseek-chat' }, { modelId: 'brand-new-model' }] })).models;
    expect(first!.isDefault).toBe(true);
    await expect(models.deleteModel(actors.member, first!.id)).rejects.toMatchObject({ code: 'ADMIN_REQUIRED' });
    await models.deleteModel(actors.admin, first!.id);
    expect((await models.listProviders(actors.admin))[0]!.models.map(model => [model.id, model.isDefault])).toEqual([[second!.id, true]]);

    await models.deleteProvider(actors.admin, provider.id);
    expect(await models.listProviders(actors.admin)).toEqual([]);
    await expect(models.resolveEnabledModel(actors.admin.tenantId)).rejects.toMatchObject({ code: 'model_not_configured' });
  });

  it('accepts intranet http endpoints, refuses link-local ones, and honours the public-https policy', async () => {
    const actors = await fixture();
    const models = registry();
    const create = (name: string, baseUrl: string) => models.createProvider(actors.admin, {
      name, kind: 'openai-compatible', catalogId: null, baseUrl, apiKey: 'k',
    });
    await expect(create('ICBC 内网', 'http://10.20.30.40:8000/v1')).resolves.toMatchObject({ baseUrl: 'http://10.20.30.40:8000/v1' });
    await expect(create('内网域名', 'http://llm.intra:8080/v1/')).resolves.toMatchObject({ baseUrl: 'http://llm.intra:8080/v1' });
    await expect(create('元数据', 'http://169.254.169.254/latest')).rejects.toMatchObject({ code: 'assistant_model_base_url_unsafe' });
    await expect(create('非法协议', 'ftp://10.0.0.1/v1')).rejects.toMatchObject({ code: 'assistant_model_base_url_invalid' });
    const original = process.env.ASSISTANT_MODEL_URL_POLICY;
    process.env.ASSISTANT_MODEL_URL_POLICY = 'public-https';
    try {
      await expect(create('严格模式', 'http://10.20.30.41:8000/v1')).rejects.toMatchObject({ code: 'assistant_model_base_url_unsafe' });
      await expect(create('公开 HTTPS', 'https://api.example.com/v1')).resolves.toMatchObject({ baseUrl: 'https://api.example.com/v1' });
    } finally {
      if (original === undefined) delete process.env.ASSISTANT_MODEL_URL_POLICY;
      else process.env.ASSISTANT_MODEL_URL_POLICY = original;
    }
  });

  it('allows native compaction only for protocols that support it', async () => {
    const actors = await fixture();
    const models = registry();
    const provider = await models.createProvider(actors.admin, {
      name: 'Hub', kind: 'openai-compatible', catalogId: 'fixturehub', baseUrl: `${baseUrl}/v1`, apiKey: 'provider-key',
    });
    const [model] = (await models.addModels(actors.admin, provider.id, { models: [{ modelId: 'deepseek-chat' }] })).models;
    await expect(models.update(actors.admin, model!.id, {
      name: model!.name, modelId: model!.modelId, supportsImages: false, contextStrategy: 'native', enabled: true, isDefault: true, version: model!.version,
    })).rejects.toMatchObject({ code: 'assistant_model_capability_unsupported' });
  });

  it('denies non-admin configuration access and isolates providers by tenant', async () => {
    const actors = await fixture();
    const models = registry();
    await models.createProvider(actors.admin, { name: 'Tenant', kind: 'google', catalogId: null, baseUrl: null, apiKey: 'tenant-key' });
    await expect(models.listProviders(actors.member)).rejects.toMatchObject({ status: 403, code: 'ADMIN_REQUIRED' });
    await expect(models.createProvider(actors.member, { name: 'Denied', kind: 'anthropic', catalogId: null, baseUrl: null, apiKey: 'k' }))
      .rejects.toMatchObject({ status: 403, code: 'ADMIN_REQUIRED' });
    expect(await models.listProviders(actors.otherAdmin)).toEqual([]);
    await expect(models.createProvider(actors.admin, { name: 'No url', kind: 'openai-compatible', catalogId: null, baseUrl: null, apiKey: 'k' }))
      .rejects.toMatchObject({ code: 'assistant_model_base_url_required' });
  });
});
