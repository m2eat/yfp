import type { CodeEvidenceSnapshot, CodePlatformId, CodePullSummary } from '@yfp/contracts';
import {
  codeCommitRefs,
  codeConnections,
  codePlatformInstances,
  codePullEvents,
  codePullLinks,
  codePullRequests,
  codeRepositories,
  codeRepositoryAssignments,
  decryptCodePlatformCredential,
  personCodeAccounts,
  type Runtime,
} from '@yfp/database';
import { and, asc, eq, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { getCodePlatform } from './code-platform.js';
import { DomainError } from './errors.js';
import { normalizeCodeHost } from './people-profile.js';
import type { ModuleTransaction } from './tenant-transaction.js';

type Database = Runtime['db'] | ModuleTransaction;
export type CodeRepositoryRecord = typeof codeRepositories.$inferSelect;
export type CodePullRequestRecord = typeof codePullRequests.$inferSelect;

const SYNC_BATCH = 20;
const SYNC_STALE_MS = 24 * 3_600_000;
const SYNC_RETRY_MS = 3_600_000;

const now = () => new Date().toISOString();

export async function existingRepositoryNamed(db: Database, tenantId: string, instanceId: string, name: string): Promise<CodeRepositoryRecord | null> {
  const [existing] = await db.select().from(codeRepositories).where(and(
    eq(codeRepositories.tenantId, tenantId),
    eq(codeRepositories.instanceId, instanceId),
    sql`lower(${codeRepositories.name}) = lower(${name})`,
  )).orderBy(asc(codeRepositories.createdAt), asc(codeRepositories.id)).limit(1);
  return existing ?? null;
}

/** The instance's repository named `name` (case-insensitively), created when there is none yet. */
export async function repositoryNamed(db: Database, tenantId: string, instanceId: string, name: string): Promise<CodeRepositoryRecord> {
  const existing = await existingRepositoryNamed(db, tenantId, instanceId, name);
  if (existing) return existing;
  const [created] = await db.insert(codeRepositories).values({ tenantId, instanceId, name }).returning();
  return created!;
}

export async function repositoryById(db: Database, tenantId: string, repositoryId: string): Promise<CodeRepositoryRecord> {
  const [repository] = await db.select().from(codeRepositories)
    .where(and(eq(codeRepositories.tenantId, tenantId), eq(codeRepositories.id, repositoryId)));
  if (!repository) throw new DomainError(404, 'CODE_REPOSITORY_NOT_FOUND', '代码仓库不存在');
  return repository;
}

/**
 * Records what a platform read said about the repository: its platform id and, when the read names it reliably, its
 * current name. A row that already has a different id refuses: the name now points at another repository. When
 * another row holds the id (the same repository recorded under an earlier name), this row is merged into it.
 */
export async function adoptRepositoryIdentity(
  db: Database,
  repository: CodeRepositoryRecord,
  facts: { externalId: string; name?: string | null; url?: string | null; defaultBranch?: string | null },
): Promise<CodeRepositoryRecord> {
  if (repository.externalId && repository.externalId !== facts.externalId) {
    throw new DomainError(409, 'CODE_REPOSITORY_IDENTITY_CHANGED', '该仓库名称现在指向另一个仓库，请组织管理员核对仓库后重新连接');
  }
  const [holder] = repository.externalId ? [] : await db.select().from(codeRepositories).where(and(
    eq(codeRepositories.tenantId, repository.tenantId),
    eq(codeRepositories.instanceId, repository.instanceId),
    eq(codeRepositories.externalId, facts.externalId),
    ne(codeRepositories.id, repository.id),
  ));
  const target = holder ?? repository;
  if (holder) await mergeRepository(db, repository, holder);
  const at = now();
  const [updated] = await db.update(codeRepositories).set({
    externalId: facts.externalId,
    name: facts.name || target.name,
    url: facts.url ?? target.url,
    defaultBranch: facts.defaultBranch === undefined ? target.defaultBranch : facts.defaultBranch,
    syncedAt: at, syncError: null, updatedAt: at,
  }).where(and(eq(codeRepositories.tenantId, target.tenantId), eq(codeRepositories.id, target.id))).returning();
  return updated!;
}

/** Moves everything recorded under `from` to `into` and removes `from`; PRs and commit references both recorded keep `into`'s row. */
async function mergeRepository(db: Database, from: CodeRepositoryRecord, into: CodeRepositoryRecord): Promise<void> {
  const tenant = from.tenantId;
  const pulls = await db.select().from(codePullRequests)
    .where(and(eq(codePullRequests.tenantId, tenant), eq(codePullRequests.repositoryId, from.id)));
  for (const pull of pulls) {
    const [twin] = await db.select({ id: codePullRequests.id }).from(codePullRequests).where(and(
      eq(codePullRequests.tenantId, tenant), eq(codePullRequests.repositoryId, into.id), eq(codePullRequests.number, pull.number),
    ));
    if (twin) {
      // Steps both rows recorded stay once, on the kept row; the rest go with the removed row.
      await db.update(codePullEvents).set({ pullRequestId: twin.id }).where(and(
        eq(codePullEvents.tenantId, tenant), eq(codePullEvents.pullRequestId, pull.id),
        sql`not exists (select 1 from code_pull_events kept where kept.tenant_id = ${tenant}
          and kept.pull_request_id = ${twin.id} and kept.dedupe_key = code_pull_events.dedupe_key)`,
      ));
      await db.update(codePullLinks).set({ pullRequestId: twin.id })
        .where(and(eq(codePullLinks.tenantId, tenant), eq(codePullLinks.pullRequestId, pull.id)));
      await db.delete(codePullRequests).where(and(eq(codePullRequests.tenantId, tenant), eq(codePullRequests.id, pull.id)));
    } else {
      await db.update(codePullRequests).set({ repositoryId: into.id })
        .where(and(eq(codePullRequests.tenantId, tenant), eq(codePullRequests.id, pull.id)));
    }
  }
  await db.update(codeCommitRefs).set({ repositoryId: into.id }).where(and(
    eq(codeCommitRefs.tenantId, tenant), eq(codeCommitRefs.repositoryId, from.id),
    sql`not exists (select 1 from code_commit_refs kept where kept.tenant_id = ${tenant} and kept.repository_id = ${into.id}
      and kept.sha = code_commit_refs.sha and kept.issue_id = code_commit_refs.issue_id)`,
  ));
  await db.delete(codeCommitRefs).where(and(eq(codeCommitRefs.tenantId, tenant), eq(codeCommitRefs.repositoryId, from.id)));
  await db.update(codeConnections).set({ repositoryId: into.id })
    .where(and(eq(codeConnections.tenantId, tenant), eq(codeConnections.repositoryId, from.id)));
  await db.delete(codeRepositoryAssignments).where(and(
    eq(codeRepositoryAssignments.tenantId, tenant),
    eq(codeRepositoryAssignments.repositoryId, from.id),
    sql`${codeRepositoryAssignments.projectId} in (select project_id from code_repository_assignments
      where tenant_id = ${tenant} and repository_id = ${into.id})`,
  ));
  await db.update(codeRepositoryAssignments).set({ repositoryId: into.id })
    .where(and(eq(codeRepositoryAssignments.tenantId, tenant), eq(codeRepositoryAssignments.repositoryId, from.id)));
  await db.delete(codeRepositories).where(and(eq(codeRepositories.tenantId, tenant), eq(codeRepositories.id, from.id)));
}

/** The PR row for the repository and number, created empty when none exists yet. */
export async function pullRequestFor(db: Database, tenantId: string, repositoryId: string, number: number): Promise<CodePullRequestRecord> {
  await db.insert(codePullRequests).values({ tenantId, repositoryId, number }).onConflictDoNothing();
  const [pull] = await db.select().from(codePullRequests).where(and(
    eq(codePullRequests.tenantId, tenantId), eq(codePullRequests.repositoryId, repositoryId), eq(codePullRequests.number, number),
  ));
  return pull!;
}

export function pullSummaryOf(snapshot: CodeEvidenceSnapshot): CodePullSummary {
  return {
    number: snapshot.number, url: snapshot.url, title: snapshot.title, author: snapshot.author ?? null, draft: snapshot.draft ?? false,
    headSha: snapshot.headSha, headBranch: snapshot.headBranch, targetBranch: snapshot.targetBranch, state: snapshot.state,
    openedAt: snapshot.openedAt ?? null, mergedAt: snapshot.mergedAt, closedAt: snapshot.closedAt ?? null, mergeCommitSha: snapshot.mergeCommitSha,
  };
}

export type PullEventSource = 'webhook' | 'refresh';
/** What a full evidence read adds to the PR's own facts: its reviews and checks. */
export type PullActivityEvidence = Pick<CodeEvidenceSnapshot, 'reviews' | 'checks'>;
type PullEvent = Omit<typeof codePullEvents.$inferInsert, 'tenantId' | 'pullRequestId' | 'source' | 'actorPersonId'>;

/**
 * Stores a platform read of the PR, mapping its author to a person through their registered code accounts, and adds
 * what changed since the previous read to the PR's timeline. The row is locked while comparing, so concurrent reads
 * of the same PR record each change once.
 */
export async function recordPullRequest(
  db: Database,
  repository: CodeRepositoryRecord,
  platform: { provider: CodePlatformId; instanceUrl: string },
  summary: CodePullSummary,
  source: PullEventSource,
  evidence?: PullActivityEvidence,
): Promise<CodePullRequestRecord> {
  await db.insert(codePullRequests).values({ tenantId: repository.tenantId, repositoryId: repository.id, number: summary.number }).onConflictDoNothing();
  const [previous] = await db.select().from(codePullRequests).where(and(
    eq(codePullRequests.tenantId, repository.tenantId), eq(codePullRequests.repositoryId, repository.id), eq(codePullRequests.number, summary.number),
  )).for('update');
  const people = new Map<string, string | null>();
  const personFor = async (login: string | null) => {
    if (!login) return null;
    if (!people.has(login)) people.set(login, await personForAccount(db, repository.tenantId, platform, login));
    return people.get(login)!;
  };
  const at = now();
  const [pull] = await db.update(codePullRequests).set({
    url: summary.url, title: summary.title.slice(0, 1000), authorLogin: summary.author, authorPersonId: await personFor(summary.author),
    headBranch: summary.headBranch, baseBranch: summary.targetBranch, headSha: summary.headSha, draft: summary.draft,
    state: summary.state, openedAt: summary.openedAt, mergedAt: summary.mergedAt, closedAt: summary.closedAt,
    mergeCommitSha: summary.mergeCommitSha, syncedAt: at, updatedAt: at,
  }).where(and(eq(codePullRequests.tenantId, repository.tenantId), eq(codePullRequests.id, previous!.id))).returning();
  const events = pullEvents(previous!, pull!, at, evidence);
  if (events.length > 0) {
    const rows = [];
    for (const event of events) {
      rows.push({ ...event, tenantId: repository.tenantId, pullRequestId: pull!.id, source, actorPersonId: await personFor(event.actorLogin ?? null) });
    }
    await db.insert(codePullEvents).values(rows).onConflictDoNothing();
  }
  return pull!;
}

/**
 * The timeline steps one read shows. Facts the platform dates (opened, merged, closed, reviews) are keyed by
 * themselves, so a later read fills in what earlier reads missed without repeating it; changes only visible as a
 * difference from the previous read (pushes, ready, retitles, reopens) need a previous read and are dated `at`.
 */
export function pullEvents(previous: CodePullRequestRecord, pull: CodePullRequestRecord, at: string, evidence?: PullActivityEvidence): PullEvent[] {
  const events: PullEvent[] = [];
  const known = previous.state !== null;
  if (pull.openedAt) events.push({ kind: 'opened', occurredAt: pull.openedAt, actorLogin: pull.authorLogin, dedupeKey: 'opened' });
  if (known && previous.draft && !pull.draft) events.push({ kind: 'ready', occurredAt: at, actorLogin: pull.authorLogin, dedupeKey: `ready:${at}` });
  if (known && previous.headSha && pull.headSha && previous.headSha !== pull.headSha) {
    events.push({ kind: 'pushed', occurredAt: at, sha: pull.headSha, detail: { from: previous.headSha }, dedupeKey: `pushed:${pull.headSha}` });
  }
  if (known && previous.title && pull.title && previous.title !== pull.title) {
    events.push({ kind: 'retitled', occurredAt: at, detail: { from: previous.title, to: pull.title }, dedupeKey: `retitled:${at}` });
  }
  if (previous.state === 'closed' && pull.state === 'open') {
    events.push({ kind: 'reopened', occurredAt: at, dedupeKey: `reopened:${previous.closedAt ?? at}` });
  }
  if (pull.state === 'merged') {
    events.push({ kind: 'merged', occurredAt: pull.mergedAt ?? at, sha: pull.mergeCommitSha, dedupeKey: 'merged' });
  } else if (pull.state === 'closed') {
    events.push({ kind: 'closed', occurredAt: pull.closedAt ?? at, dedupeKey: `closed:${pull.closedAt ?? ''}` });
  }
  for (const review of evidence?.reviews ?? []) {
    if (review.state !== 'approved' && review.state !== 'changes_requested' && review.state !== 'commented') continue;
    events.push({
      kind: 'review_submitted', occurredAt: review.submittedAt ?? at, actorLogin: review.author, sha: review.sha,
      detail: { state: review.state }, dedupeKey: `review:${review.id}`,
    });
  }
  const checks = (evidence?.checks ?? []).filter(check => check.sha === pull.headSha);
  if (pull.headSha && checks.length > 0) {
    const state = checks.some(check => check.state === 'failure') ? 'failure'
      : checks.some(check => check.state === 'pending' || check.state === 'unknown') ? 'pending' : 'success';
    const settled = checks.map(check => check.updatedAt).filter((value): value is string => value !== null).sort().at(-1);
    events.push({
      kind: 'checks_changed', occurredAt: state === 'pending' ? at : settled ?? at, sha: pull.headSha,
      detail: { state, failing: checks.filter(check => check.state === 'failure').map(check => check.name).join('、') || null },
      dedupeKey: `checks:${pull.headSha}:${state}`,
    });
  }
  return events;
}

export async function personForAccount(db: Database, tenantId: string, platform: { provider: CodePlatformId; instanceUrl: string }, username: string): Promise<string | null> {
  let host: string;
  try {
    host = normalizeCodeHost(platform.provider, new URL(platform.instanceUrl).host);
  } catch {
    return null;
  }
  const [row] = await db.select({ personId: personCodeAccounts.personId }).from(personCodeAccounts).where(and(
    eq(personCodeAccounts.tenantId, tenantId),
    eq(personCodeAccounts.platform, platform.provider),
    eq(personCodeAccounts.host, host),
    sql`lower(${personCodeAccounts.username}) = lower(${username})`,
  ));
  return row?.personId ?? null;
}

/**
 * Background repository identity sync: gives rows created from a name their platform id (merging duplicates) and
 * picks up renames of the others by reading them by id, with the instance token or a connection's own token.
 */
export class CodeRepositorySync {
  constructor(private readonly runtime: Runtime) {}

  async sync(at = new Date(), limit = SYNC_BATCH): Promise<number> {
    const db = this.runtime.db;
    const stale = new Date(at.getTime() - SYNC_STALE_MS).toISOString();
    const retry = new Date(at.getTime() - SYNC_RETRY_MS).toISOString();
    const due = await db.select({ repository: codeRepositories, instance: codePlatformInstances }).from(codeRepositories)
      .innerJoin(codePlatformInstances, and(
        eq(codePlatformInstances.tenantId, codeRepositories.tenantId), eq(codePlatformInstances.id, codeRepositories.instanceId),
      ))
      .where(and(
        eq(codePlatformInstances.enabled, true),
        or(
          and(isNull(codeRepositories.syncedAt), or(isNull(codeRepositories.syncError), lt(codeRepositories.updatedAt, retry))),
          lt(codeRepositories.syncedAt, stale),
        ),
      ))
      .orderBy(sql`${codeRepositories.syncedAt} asc nulls first`, asc(codeRepositories.id))
      .limit(limit);
    let synced = 0;
    for (const { repository, instance } of due) {
      try {
        const token = await this.tokenFor(repository, instance);
        if (!token) throw new DomainError(409, 'CODE_PLATFORM_CREDENTIALS_MISSING', '没有可用于读取该仓库的令牌');
        const plugin = getCodePlatform(instance.provider);
        const access = { instanceUrl: instance.instanceUrl, repository: repository.name, token };
        const info = repository.externalId
          ? await plugin.readRepositoryById(access, repository.externalId)
          : await plugin.inspectRepository(access);
        await db.transaction(async tx => {
          const [current] = await tx.select().from(codeRepositories)
            .where(and(eq(codeRepositories.tenantId, repository.tenantId), eq(codeRepositories.id, repository.id))).for('update');
          if (!current) return;
          // GitLab's project read names the project, not its path; only by-id reads return the path there.
          const name = repository.externalId || instance.provider !== 'gitlab' ? info.name : null;
          await adoptRepositoryIdentity(tx, current, { externalId: info.id, name, url: info.url, defaultBranch: info.defaultBranch });
        });
        synced += 1;
      } catch (error) {
        const message = error instanceof DomainError ? error.message : '代码平台请求失败';
        await db.update(codeRepositories).set({ syncError: message.slice(0, 500), updatedAt: now(), ...(repository.syncedAt ? { syncedAt: now() } : {}) })
          .where(and(eq(codeRepositories.tenantId, repository.tenantId), eq(codeRepositories.id, repository.id)));
      }
    }
    return synced;
  }

  private async tokenFor(repository: CodeRepositoryRecord, instance: typeof codePlatformInstances.$inferSelect): Promise<string | null> {
    if (instance.credentialEncrypted) return decryptCodePlatformCredential(instance.credentialEncrypted);
    const [connection] = await this.runtime.db.select({ credential: codeConnections.credentialEncrypted }).from(codeConnections).where(and(
      eq(codeConnections.tenantId, repository.tenantId),
      eq(codeConnections.repositoryId, repository.id),
      eq(codeConnections.enabled, true),
      ne(codeConnections.credentialEncrypted, ''),
    )).orderBy(asc(codeConnections.createdAt)).limit(1);
    return connection ? decryptCodePlatformCredential(connection.credential) : null;
  }
}

