import { and, eq } from 'drizzle-orm';
import {
  assistantSettingsInputSchema,
  type Actor,
  type AssistantSettingsInput,
  type AssistantSettingsView,
} from '@yfp/contracts';
import { assistantSettings, type Runtime } from '@yfp/database';
import { DomainError } from './errors.js';
import { moduleReadDatabase, tenantTransaction } from './tenant-transaction.js';

export class AssistantSettingsService {
  constructor(private readonly runtime: Runtime) {}

  async get(actor: Actor): Promise<AssistantSettingsView> {
    const db = moduleReadDatabase(this.runtime);
    const [settings] = await db.select().from(assistantSettings).where(and(
      eq(assistantSettings.tenantId, actor.tenantId),
      eq(assistantSettings.personId, actor.personId),
    ));
    return settings
      ? { instructions: settings.instructions, stylePrompt: settings.stylePrompt, version: settings.version }
      : { instructions: '', stylePrompt: '', version: 0 };
  }

  async update(actor: Actor, input: AssistantSettingsInput): Promise<AssistantSettingsView> {
    const parsed = assistantSettingsInputSchema.parse(input);
    return tenantTransaction(this.runtime, actor, 'agent', 'update_settings', async tx => {
      const [current] = await tx.select().from(assistantSettings).where(and(
        eq(assistantSettings.tenantId, actor.tenantId),
        eq(assistantSettings.personId, actor.personId),
      )).for('update');
      if (!current) {
        if (parsed.version !== 0) {
          throw new DomainError(409, 'assistant_settings_version_conflict', '个人助手设置已被其他会话更新，请刷新后重试');
        }
        const [created] = await tx.insert(assistantSettings).values({
          tenantId: actor.tenantId,
          personId: actor.personId,
          instructions: parsed.instructions,
          stylePrompt: parsed.stylePrompt,
          version: 1,
          updatedAt: new Date().toISOString(),
        }).returning();
        if (!created) throw new DomainError(500, 'assistant_settings_create_failed', '无法保存个人助手设置');
        return { instructions: created.instructions, stylePrompt: created.stylePrompt, version: created.version };
      }
      if (current.version !== parsed.version) {
        throw new DomainError(409, 'assistant_settings_version_conflict', '个人助手设置已被其他会话更新，请刷新后重试');
      }
      const [updated] = await tx.update(assistantSettings).set({
        instructions: parsed.instructions,
        stylePrompt: parsed.stylePrompt,
        version: current.version + 1,
        updatedAt: new Date().toISOString(),
      }).where(and(
        eq(assistantSettings.tenantId, actor.tenantId),
        eq(assistantSettings.personId, actor.personId),
        eq(assistantSettings.version, current.version),
      )).returning();
      if (!updated) throw new DomainError(409, 'assistant_settings_version_conflict', '个人助手设置已被其他会话更新，请刷新后重试');
      return { instructions: updated.instructions, stylePrompt: updated.stylePrompt, version: updated.version };
    });
  }
}
