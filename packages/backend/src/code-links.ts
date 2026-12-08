import {
  codeLinkPreviewInputSchema,
  type Actor,
  type CodeLinkKind,
  type CodeLinkPreview,
  type CodePlatformId,
  type CodePullSummary,
} from '@yfp/contracts';
import {
  codeCommitRefs,
  codeConnections,
  codePullLinks,
  codePullRequests,
  codeRepositories,
  issues,
  type Runtime,
} from '@yfp/database';
import { and, asc, eq, like, sql } from 'drizzle-orm';
import { getCodePlatform } from './code-platform.js';
import { connectionAccess } from './code-review.js';
import { DomainError } from './errors.js';
import { moduleReadDatabase } from './tenant-transaction.js';
import type { WorkService } from './work.js';

/** A stored PR synced this recently is shown as is; older ones are read again from the platform. */
const FRESH_MS = 5 * 60_000;
const LIVE_READ_MS = 5_000;

export type ParsedCodeLink = {
  repository: string; kind: CodeLinkKind; number: number | null; ref: string | null; path: string | null;
};

/**
 * Reads a web address of a repository on an instance: the repository's `owner/name` (GitLab: `group/…/name`) and
 * what in it the address names. Null when the address is not on the instance or names no repository.
 */
export function parseCodeLink(raw: string, instanceUrl: string, provider: CodePlatformId): ParsedCodeLink | null {
  let url: URL;
  let instance: URL;
  try {
    url = new URL(raw);
    instance = new URL(instanceUrl);
  } catch {
    return null;
  }
  if (url.origin.toLowerCase() !== instance.origin.toLowerCase()) return null;
  const base = instance.pathname.replace(/\/+$/, '');
  if (base && url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return null;
  let segments: string[];
  try {
    segments = url.pathname.slice(base.length).split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  const routes = provider === 'gitlab' ? ['merge_requests', 'issues', 'commit', 'commits', 'tree', 'blob'] : [];
  let split: number;
  if (provider === 'gitlab') {
    const dash = segments.indexOf('-');
    split = dash >= 0 ? dash : segments.findIndex((segment, index) => index >= 2 && routes.includes(segment));
    if (split < 0) split = segments.length;
  } else {
    split = 2;
  }
  const owner = segments.slice(0, split);
  if (owner.length < 2) return null;
  owner[owner.length - 1] = owner.at(-1)!.replace(/\.git$/i, '');
  const repository = owner.join('/');
  const rest = segments.slice(split).filter(segment => segment !== '-');
  const [route, value, ...tail] = rest;
  const number = value && /^\d{1,10}$/.test(value) ? Number(value) : null;
  const link = (kind: CodeLinkKind, extra: Partial<ParsedCodeLink> = {}): ParsedCodeLink => ({
    repository, kind, number: null, ref: null, path: null, ...extra,
  });
  if (!route) return link('repository');
  const pullRoute = provider === 'github' ? 'pull' : provider === 'gitlab' ? 'merge_requests' : 'pulls';
  if (route === pullRoute && number) return link('pull', { number });
  if (route === 'issues' && number) return link('issue', { number });
  if (route === 'commit' && value && /^[0-9a-f]{7,64}$/i.test(value)) return link('commit', { ref: value.toLowerCase() });
  if ((route === 'tree' || route === 'blob') && value) return link('file', { ref: value, path: tail.join('/') || null });
  // Gitea: src/branch/<branch>/<path>, src/commit/<sha>/<path>, src/tag/<tag>/<path>
  if (provider === 'gitea' && route === 'src' && value && tail.length > 0) {
    return link('file', { ref: tail[0]!, path: tail.slice(1).join('/') || null });
  }
  return link('repository');
}

type Candidate = {
  connection: typeof codeConnections.$inferSelect;
  repositoryName: string;
  repositoryUrl: string | null;
  defaultBranch: string | null;
};

/**
 * Turns code platform addresses into cards. Each address is matched to an enabled repository connection the viewer
 * may read (the same rule as the project's code connections list); addresses that match none are left out.
 */
export async function previewCodeLinks(runtime: Runtime, work: WorkService, actor: Actor, input: unknown): Promise<CodeLinkPreview[]> {
  const parsed = codeLinkPreviewInputSchema.parse(input);
  const db = moduleReadDatabase(runtime);
  const rows = await db.select({
    connection: codeConnections, repositoryName: codeRepositories.name, repositoryUrl: codeRepositories.url, defaultBranch: codeRepositories.defaultBranch,
  }).from(codeConnections)
    .innerJoin(codeRepositories, and(eq(codeRepositories.tenantId, codeConnections.tenantId), eq(codeRepositories.id, codeConnections.repositoryId)))
    .where(and(eq(codeConnections.tenantId, actor.tenantId), eq(codeConnections.enabled, true)))
    .orderBy(asc(codeConnections.createdAt), asc(codeConnections.id));
  const matches = parsed.urls.map(url => {
    const found: Array<{ candidate: Candidate; link: ParsedCodeLink }> = [];
    for (const row of rows) {
      const link = parseCodeLink(url, row.connection.instanceUrl, row.connection.provider);
      if (link && link.repository.toLowerCase() === row.repositoryName.toLowerCase()) found.push({ candidate: row, link });
    }
    return { url, found };
  });
  const visible = await visibleConnections(work, actor, [...new Set(matches.flatMap(match => match.found.map(item => item.candidate.connection.projectId)))]);
  const previews = await Promise.all(matches.map(async ({ url, found }) => {
    const readable = found.filter(item => visible.connectionIds.has(item.candidate.connection.id));
    const chosen = readable.find(item => item.candidate.connection.projectId === parsed.projectId) ?? readable[0];
    return chosen ? preview(runtime, url, chosen.candidate, chosen.link, visible.projectNames.get(chosen.candidate.connection.projectId) ?? '') : null;
  }));
  return previews.filter((item): item is CodeLinkPreview => item !== null);
}

async function visibleConnections(work: WorkService, actor: Actor, projectIds: string[]) {
  const connectionIds = new Set<string>();
  const projectNames = new Map<string, string>();
  if (projectIds.length === 0) return { connectionIds, projectNames };
  const projects = new Map((await work.listProjects(actor)).filter(project => !project.archived).map(project => [project.id, project.name]));
  await Promise.all(projectIds.filter(id => projects.has(id)).map(async projectId => {
    try {
      const list = await work.listCodeConnections(actor, projectId);
      for (const connection of list.connections) connectionIds.add(connection.id);
      projectNames.set(projectId, projects.get(projectId)!);
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
    }
  }));
  return { connectionIds, projectNames };
}

async function preview(runtime: Runtime, url: string, candidate: Candidate, link: ParsedCodeLink, projectName: string): Promise<CodeLinkPreview> {
  const { connection } = candidate;
  const card: CodeLinkPreview = {
    url, kind: link.kind, provider: connection.provider,
    connectionId: connection.id, connectionName: connection.name, projectId: connection.projectId, projectName,
    repository: candidate.repositoryName, repositoryUrl: candidate.repositoryUrl ?? connection.repositoryInfo?.url ?? null,
    defaultBranch: candidate.defaultBranch ?? connection.repositoryInfo?.defaultBranch ?? null,
    number: link.number, ref: link.ref, path: link.path, pull: null, commit: null, issues: [], error: null,
  };
  if (link.kind === 'pull' && link.number) return { ...card, ...await pullFacts(runtime, connection, link.number) };
  if (link.kind === 'commit' && link.ref) return { ...card, ...await commitFacts(runtime, connection, link.ref) };
  return card;
}

async function pullFacts(runtime: Runtime, connection: Candidate['connection'], number: number): Promise<Pick<CodeLinkPreview, 'pull' | 'issues' | 'error'>> {
  const db = moduleReadDatabase(runtime);
  const [stored] = await db.select().from(codePullRequests).where(and(
    eq(codePullRequests.tenantId, connection.tenantId), eq(codePullRequests.repositoryId, connection.repositoryId), eq(codePullRequests.number, number),
  ));
  let summary: CodePullSummary | null = stored?.state ? {
    number, url: stored.url ?? '', title: stored.title ?? '', author: stored.authorLogin, draft: stored.draft,
    headSha: stored.headSha ?? '', headBranch: stored.headBranch ?? '', targetBranch: stored.baseBranch ?? '',
    state: stored.state, openedAt: stored.openedAt, mergedAt: stored.mergedAt, closedAt: stored.closedAt, mergeCommitSha: stored.mergeCommitSha,
  } : null;
  let error: string | null = null;
  const fresh = stored?.syncedAt && Date.now() - Date.parse(stored.syncedAt) < FRESH_MS;
  if (!summary || !fresh) {
    try {
      summary = await getCodePlatform(connection.provider).readPullSummary(
        { ...await connectionAccess(db, connection), signal: AbortSignal.timeout(LIVE_READ_MS) }, number,
      );
    } catch (failure) {
      if (!summary) error = failure instanceof DomainError ? failure.message : '代码平台请求失败';
    }
  }
  const linked = stored ? await db.select({ id: issues.id, key: issues.key, title: issues.title, status: issues.status })
    .from(codePullLinks)
    .innerJoin(issues, and(eq(issues.tenantId, codePullLinks.tenantId), eq(issues.id, codePullLinks.issueId)))
    .where(and(
      eq(codePullLinks.tenantId, connection.tenantId), eq(codePullLinks.pullRequestId, stored.id),
      eq(codePullLinks.connectionId, connection.id), eq(codePullLinks.active, true),
    ))
    .orderBy(asc(issues.key))
    .limit(10) : [];
  if (!summary) return { pull: null, issues: linked, error };
  const { headSha: _headSha, mergeCommitSha: _mergeCommitSha, ...pull } = summary;
  return { pull, issues: linked, error: null };
}

async function commitFacts(runtime: Runtime, connection: Candidate['connection'], sha: string): Promise<Pick<CodeLinkPreview, 'commit' | 'issues'>> {
  const db = moduleReadDatabase(runtime);
  const refs = await db.select({
    sha: codeCommitRefs.sha, summary: codeCommitRefs.summary, authorLogin: codeCommitRefs.authorLogin, authorName: codeCommitRefs.authorName,
    committedAt: codeCommitRefs.committedAt, issueId: issues.id, key: issues.key, title: issues.title, status: issues.status, projectId: issues.projectId,
  }).from(codeCommitRefs)
    .innerJoin(issues, and(eq(issues.tenantId, codeCommitRefs.tenantId), eq(issues.id, codeCommitRefs.issueId)))
    .where(and(
      eq(codeCommitRefs.tenantId, connection.tenantId), eq(codeCommitRefs.repositoryId, connection.repositoryId),
      like(sql`lower(${codeCommitRefs.sha})`, `${sha}%`),
    ))
    .limit(10);
  const first = refs[0];
  if (!first) return { commit: null, issues: [] };
  return {
    commit: { sha: first.sha, summary: first.summary, author: first.authorName ?? first.authorLogin, committedAt: first.committedAt },
    issues: refs.filter(ref => ref.projectId === connection.projectId).map(ref => ({ id: ref.issueId, key: ref.key, title: ref.title, status: ref.status })),
  };
}
