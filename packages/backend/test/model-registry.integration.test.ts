import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { assistantModels, auditEvents, closeRuntime, createRuntime, people, roleGrants, tenants, type Runtime } from '@yfp/database';
import type { Actor } from '@yfp/contracts';
import { ModelRegistryService } from '../src/model-registry.js';
import { organizationAdminGrant } from '../../../test/authorization-fixtures.js';
import { clearTestModuleState, provisionTestModules } from './module-fixtures.js';

let runtime: Runtime;
let originalEncryptionKey: string | undefined;

const fixtureTenants = new Set<string>();
type Actors = { admin: Actor; member: Actor; otherAdmin: Actor };

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
});

afterAll(async () => {
  if (runtime) await closeRuntime(runtime);
});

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
  await provisionTestModules(runtime, tenantId);
  await provisionTestModules(runtime, otherTenantId);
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
  it('persists tenant-admin configuration without returning credentials and retains a blank update key', async () => {
    const actors = await fixture();
    const registry = new ModelRegistryService(runtime);
    const created = await registry.create(actors.admin, {
      name: 'OpenAI Responses',
      provider: 'openai',
      modelId: 'gpt-test',
      apiKey: 'secret-key',
      supportsImages: true,
      enabled: true,
      isDefault: true,
    });
    expect(created).toMatchObject({
      name: 'OpenAI Responses',
      api: 'openai-responses',
      hasApiKey: true,
      enabled: true,
      isDefault: true,
      contextWindow: 128_000,
      maxOutputTokens: 4_096,
      reasoning: 'default',
      maxSteps: 8,
      timeoutMs: 90_000,
      contextStrategy: 'summary',
      compressionThreshold: 0.75,
      maxCostUsd: null,
    });
    expect(created).not.toHaveProperty('apiKey');
    expect(created).not.toHaveProperty('apiKeyEncrypted');
    expect(await registry.listPublic(actors.admin)).toEqual([{
      id: created.id,
      name: 'OpenAI Responses',
      provider: 'openai',
      modelId: 'gpt-test',
      supportsImages: true,
      isDefault: true,
      contextWindow: 128_000,
      maxOutputTokens: 4_096,
      reasoning: 'default',
      maxSteps: 8,
      timeoutMs: 90_000,
      contextStrategy: 'summary',
      compressionThreshold: 0.75,
      maxCostUsd: null,
    }]);

    const updated = await registry.update(actors.admin, created.id, {
      name: 'OpenAI Responses',
      provider: 'openai',
      modelId: 'gpt-test-updated',
      apiKey: '',
      supportsImages: true,
      contextWindow: 64_000,
      maxOutputTokens: 2_048,
      reasoning: 'high',
      maxSteps: 12,
      timeoutMs: 30_000,
      contextStrategy: 'truncate',
      compressionThreshold: 0.6,
      maxCostUsd: 4.5,
      enabled: true,
      isDefault: true,
      version: created.version,
    });
    expect(updated).toMatchObject({
      modelId: 'gpt-test-updated',
      api: 'openai-responses',
      hasApiKey: true,
      version: created.version + 1,
      contextWindow: 64_000,
      maxOutputTokens: 2_048,
      reasoning: 'high',
      maxSteps: 12,
      timeoutMs: 30_000,
      contextStrategy: 'truncate',
      compressionThreshold: 0.6,
      maxCostUsd: 4.5,
    });
    const resolved = await registry.resolveEnabledModel(actors.admin.tenantId);
    expect(registry.decryptRunModelApiKey(resolved)).toBe('secret-key');
  });

  it('denies non-admin configuration access and isolates model lists by tenant', async () => {
    const actors = await fixture();
    const registry = new ModelRegistryService(runtime);
    await registry.create(actors.admin, {
      name: 'Tenant Model',
      provider: 'google',
      modelId: 'gemini-test',
      apiKey: 'tenant-key',
      supportsImages: true,
      enabled: true,
      isDefault: true,
    });
    await expect(registry.listAdmin(actors.member)).rejects.toMatchObject({ status: 403, code: 'ADMIN_REQUIRED' });
    await expect(registry.create(actors.member, {
      name: 'Denied',
      provider: 'anthropic',
      modelId: 'claude-test',
      apiKey: 'denied-key',
      supportsImages: false,
      enabled: true,
      isDefault: true,
    })).rejects.toMatchObject({ status: 403, code: 'ADMIN_REQUIRED' });
    expect(await registry.listPublic(actors.otherAdmin)).toEqual([]);
    expect(await registry.listAdmin(actors.otherAdmin)).toEqual([]);
  });
});
