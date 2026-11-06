import {
  codeAccountInputSchema,
  type Actor,
  type CodeAccountInput,
  type CodeAccountView,
  type CodePlatform,
  type SkillLevel,
} from '@yfp/contracts';
import { personCodeAccounts, people, type Runtime } from '@yfp/database';
import { and, asc, eq, sql } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { moduleReadDatabase, tenantTransaction, type ModuleTransaction } from './tenant-transaction.js';

/** Levels only for skills the person lists; anything else is dropped. */
export function normalizeSkillLevels(skills: string[], levels: Record<string, SkillLevel> | undefined): Record<string, SkillLevel> {
  if (!levels) return {};
  const listed = new Set(skills);
  return Object.fromEntries(Object.entries(levels).filter(([skill]) => listed.has(skill)));
}

const defaultHosts: Record<CodePlatform, string | null> = { github: 'github.com', gitlab: 'gitlab.com', gitea: null };

/** Reduces `https://Git.Example.com:8443/org` or `git.example.com` to `git.example.com:8443`. */
export function normalizeCodeHost(platform: CodePlatform, host: string): string {
  const raw = host.trim() || defaultHosts[platform] || '';
  if (!raw) throw new DomainError(400, 'INVALID_CODE_HOST', '请填写代码平台实例地址');
  let parsed: URL;
  try {
    parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new DomainError(400, 'INVALID_CODE_HOST', '代码平台地址无效');
  }
  if (!parsed.hostname || parsed.username || parsed.password) throw new DomainError(400, 'INVALID_CODE_HOST', '代码平台地址无效');
  return parsed.host.toLowerCase();
}

const toCodeAccountView = (row: typeof personCodeAccounts.$inferSelect): CodeAccountView => ({
  id: row.id, platform: row.platform, host: row.host, username: row.username, createdAt: row.createdAt,
});

/**
 * Links between people and their code-platform accounts. Access checks (self or organization admin) are done by
 * the caller; this only keeps one account per person.
 */
export class CodeAccountStore {
  constructor(private readonly runtime: Runtime) {}

  async list(tenantId: string, personId: string): Promise<CodeAccountView[]> {
    const rows = await moduleReadDatabase(this.runtime).select().from(personCodeAccounts)
      .where(and(eq(personCodeAccounts.tenantId, tenantId), eq(personCodeAccounts.personId, personId)))
      .orderBy(asc(personCodeAccounts.platform), asc(personCodeAccounts.host), asc(personCodeAccounts.username));
    return rows.map(toCodeAccountView);
  }

  async add(actor: Actor, personId: string, input: CodeAccountInput, authorize: (tx: ModuleTransaction) => Promise<void>): Promise<CodeAccountView> {
    const parsed = codeAccountInputSchema.parse(input);
    const host = normalizeCodeHost(parsed.platform, parsed.host);
    return tenantTransaction(this.runtime, actor, 'identity', 'identity.add_code_account', async tx => {
      await authorize(tx);
      const [person] = await tx.select({ active: people.active }).from(people)
        .where(and(eq(people.tenantId, actor.tenantId), eq(people.id, personId)));
      if (!person) throw new DomainError(404, 'PERSON_NOT_FOUND', '人员不存在');
      const [taken] = await tx.select({ personId: personCodeAccounts.personId }).from(personCodeAccounts).where(and(
        eq(personCodeAccounts.tenantId, actor.tenantId),
        eq(personCodeAccounts.platform, parsed.platform),
        eq(personCodeAccounts.host, host),
        sql`lower(${personCodeAccounts.username}) = lower(${parsed.username})`,
      ));
      if (taken) {
        throw new DomainError(409, 'CODE_ACCOUNT_TAKEN', taken.personId === personId ? '该账号已绑定' : '该账号已绑定到其他人员');
      }
      const [row] = await tx.insert(personCodeAccounts).values({
        tenantId: actor.tenantId, personId, platform: parsed.platform, host, username: parsed.username,
      }).returning();
      return toCodeAccountView(row!);
    });
  }

  async remove(actor: Actor, personId: string, accountId: string, authorize: (tx: ModuleTransaction) => Promise<void>): Promise<void> {
    await tenantTransaction(this.runtime, actor, 'identity', 'identity.remove_code_account', async tx => {
      await authorize(tx);
      const removed = await tx.delete(personCodeAccounts).where(and(
        eq(personCodeAccounts.tenantId, actor.tenantId),
        eq(personCodeAccounts.personId, personId),
        eq(personCodeAccounts.id, accountId),
      )).returning({ id: personCodeAccounts.id });
      if (removed.length === 0) throw new DomainError(404, 'CODE_ACCOUNT_NOT_FOUND', '账号绑定不存在');
    });
  }

  /** The person behind a code-platform account, for attributing webhook events. */
  async personFor(tenantId: string, platform: CodePlatform, host: string, username: string): Promise<string | null> {
    const [row] = await moduleReadDatabase(this.runtime).select({ personId: personCodeAccounts.personId }).from(personCodeAccounts).where(and(
      eq(personCodeAccounts.tenantId, tenantId),
      eq(personCodeAccounts.platform, platform),
      eq(personCodeAccounts.host, normalizeCodeHost(platform, host)),
      sql`lower(${personCodeAccounts.username}) = lower(${username})`,
    ));
    return row?.personId ?? null;
  }
}
