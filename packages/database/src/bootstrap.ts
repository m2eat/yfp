import { randomUUID } from 'node:crypto';
import { builtinModuleCatalog, modulePresetIds, resolveModulePreset } from '@yfp/contracts';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq, sql } from 'drizzle-orm';
import { assistantModels } from './assistant-schema.js';
import { encryptAssistantModelApiKey } from './model-secret.js';
import * as moduleSchema from './module-schema.js';
import { invalidateModuleJobs } from './module-jobs.js';
import { applyTenantModuleCommand, createModuleManifest, lockTenantModuleGraph, type TenantModuleTransaction } from './tenant-modules.js';
import { roleGrants } from './authorization-schema.js';
import * as schema from './schema.js';

const modulePreset = resolveModulePreset(process.env.YFP_MODULE_PRESET);
const moduleManifest = createModuleManifest(modulePresetIds(modulePreset).map(id => builtinModuleCatalog[id]), modulePreset);
const required = ['DATABASE_URL', 'FEISHU_APP_ID', 'FEISHU_TENANT_KEY', 'BOOTSTRAP_ADMIN_OPEN_ID', 'BOOTSTRAP_ADMIN_NAME', 'BOOTSTRAP_TENANT_NAME'] as const;
const requiredWithTeam = modulePreset === 'core' ? required : [...required, 'BOOTSTRAP_TEAM_NAME'] as const;
for (const key of requiredWithTeam) if (!process.env[key]?.trim()) throw new Error(`${key} is required for explicit administrator provisioning`);
if (!/^ou_[A-Za-z0-9_-]+$/.test(process.env.BOOTSTRAP_ADMIN_OPEN_ID!)) throw new Error('BOOTSTRAP_ADMIN_OPEN_ID must be an app-scoped Feishu open_id');
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const db = drizzle(pool, { schema: { ...schema, ...moduleSchema } });
try {
  const result = await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${process.env.FEISHU_TENANT_KEY!}, 0))`);
    let [tenant] = await tx.select().from(schema.tenants).where(eq(schema.tenants.feishuTenantKey, process.env.FEISHU_TENANT_KEY!));
    if (!tenant) [tenant] = await tx.insert(schema.tenants).values({ name: process.env.BOOTSTRAP_TENANT_NAME!, feishuTenantKey: process.env.FEISHU_TENANT_KEY! }).returning();
    const graph = await lockTenantModuleGraph(tx as TenantModuleTransaction, tenant.id, 'write');
    const [identity] = await tx.select().from(schema.externalIdentities).where(and(
      eq(schema.externalIdentities.providerTenantKey, tenant.feishuTenantKey),
      eq(schema.externalIdentities.appId, process.env.FEISHU_APP_ID!), eq(schema.externalIdentities.openId, process.env.BOOTSTRAP_ADMIN_OPEN_ID!),
    ));
    let personId: string;
    if (identity) {
      const [existing] = await tx.select().from(schema.people).where(and(eq(schema.people.tenantId, tenant.id), eq(schema.people.id, identity.personId)));
      const [grant] = await tx.select({ id: roleGrants.id }).from(roleGrants).where(and(
        eq(roleGrants.tenantId, tenant.id), eq(roleGrants.personId, identity.personId),
        eq(roleGrants.roleKey, 'identity.organization-admin'), eq(roleGrants.resourceType, 'identity.organization'),
        eq(roleGrants.resourceId, tenant.id), eq(roleGrants.scopeVersion, 0),
        sql`(${roleGrants.validUntil} is null or ${roleGrants.validUntil} > now())`,
      ));
      if (!existing?.active || !grant) throw new Error('Existing identity is not an active administrator; bootstrap will not elevate it');
      personId = existing.id;
    } else {
      const [person] = await tx.insert(schema.people).values({ tenantId: tenant.id, name: process.env.BOOTSTRAP_ADMIN_NAME! }).returning();
      personId = person.id;
      await tx.insert(schema.externalIdentities).values({ tenantId: tenant.id, personId, providerTenantKey: tenant.feishuTenantKey, appId: process.env.FEISHU_APP_ID!, openId: process.env.BOOTSTRAP_ADMIN_OPEN_ID! });
      await tx.insert(roleGrants).values({
        tenantId: tenant.id, personId, roleKey: 'identity.organization-admin',
        resourceType: 'identity.organization', resourceId: tenant.id,
      });
      await tx.update(schema.tenants).set({ authorizationVersion: sql`${schema.tenants.authorizationVersion} + 1` })
        .where(eq(schema.tenants.id, tenant.id));
      await invalidateModuleJobs(tx as TenantModuleTransaction, tenant.id, 'AUTHORIZATION_VERSION_CHANGED');
      await tx.update(moduleSchema.moduleInvocations).set({
        status: 'invalidated', failureCode: 'AUTHORIZATION_VERSION_CHANGED', completedAt: new Date().toISOString(),
      }).where(and(eq(moduleSchema.moduleInvocations.tenantId, tenant.id), eq(moduleSchema.moduleInvocations.status, 'active')));
    }
    let teamId: string | null = null;
    if (modulePreset !== 'core') {
      let [team] = await tx.select().from(schema.teams).where(and(
        eq(schema.teams.tenantId, tenant.id),
        eq(schema.teams.name, process.env.BOOTSTRAP_TEAM_NAME!),
      ));
      if (!team) [team] = await tx.insert(schema.teams).values({ tenantId: tenant.id, name: process.env.BOOTSTRAP_TEAM_NAME! }).returning();
      teamId = team.id;
    }
    const legacyOpenAIKey = process.env.OPENAI_API_KEY?.trim();
    const legacyOpenAIModel = process.env.OPENAI_MODEL?.trim();
    if (legacyOpenAIKey || legacyOpenAIModel) {
      if (!legacyOpenAIKey || !legacyOpenAIModel) {
        throw new Error('OPENAI_API_KEY and OPENAI_MODEL must both be set when importing the legacy model configuration');
      }
      const [existingModel] = await tx.select({ id: assistantModels.id }).from(assistantModels)
        .where(eq(assistantModels.tenantId, tenant.id)).limit(1);
      if (!existingModel) {
        await tx.insert(assistantModels).values({
          tenantId: tenant.id,
          name: 'OpenAI',
          provider: 'openai',
          modelId: legacyOpenAIModel,
          apiKeyEncrypted: encryptAssistantModelApiKey(legacyOpenAIKey),
          supportsImages: false,
          enabled: true,
          isDefault: true,
        });
      }
    }
    await tx.insert(schema.auditEvents).values({ tenantId: tenant.id, actorId: personId, action: 'tenant.bootstrap', entityId: personId, details: { source: 'operator-cli', teamId } });
    const operation = await applyTenantModuleCommand(tx as TenantModuleTransaction, {
      tenantId: tenant.id,
      actorId: personId,
      source: 'bootstrap',
      manifest: moduleManifest,
      input: {
        kind: 'provision',
        requestId: randomUUID(),
        expectedVersion: graph.version,
        expectedManifestHash: moduleManifest.hash,
      },
    });
    if (operation.status === 'failed') {
      const [failure] = operation.blockers;
      throw new Error(`Module provisioning failed: ${failure?.code ?? 'UNKNOWN'}`);
    }
    return {
      tenantId: tenant.id,
      personId,
      teamId,
      modulePreset,
      moduleControlVersion: operation.afterVersion,
      moduleOperationId: operation.id,
    };
  });
  console.log(JSON.stringify({ event: 'administrator_provisioned', ...result }));
} finally { await pool.end(); }
