import type {
  CodeCheckEvidence,
  CodeEvidenceSnapshot,
  CodeExternalReview,
  CodeFileEvidence,
  CodePullSummary,
  CodeRepository,
} from '@yfp/contracts';
import { z } from 'zod';
import type { CodePlatformAccess, CodePlatformPlugin } from './code-platform.js';
import { createCodeHttp, listedPullNumbers, listedRepository, readRepositoryPages } from './code-platform-http.js';
import { DomainError } from './errors.js';

const PAGE_SIZE = 100;
const MAX_PAGES_PER_ENDPOINT = 100;
const GITHUB_PULL_FILES_LIMIT = 3_000;

const nonEmptyString = z.string().min(1);
const commitShaSchema = z.string().regex(/^(?:[a-f\d]{40}|[a-f\d]{64})$/i);
const nullableString = z.string().nullable().optional();
const nullableCommitShaSchema = commitShaSchema.nullable().optional();
const httpUrlSchema = z.string().url().refine(value => {
  const protocol = new URL(value).protocol;
  return protocol === 'http:' || protocol === 'https:';
}, 'URL 必须使用 HTTP(S)');
const repositorySchema = z.object({
  id: z.number().int().nonnegative(),
  full_name: nonEmptyString,
  html_url: httpUrlSchema,
  default_branch: nullableString,
}).passthrough();
const pullRequestSchema = z.object({
  number: z.number().int().positive(),
  html_url: httpUrlSchema,
  title: z.string(),
  state: z.enum(['open', 'closed']),
  merged: z.boolean(),
  merged_at: nullableString,
  merge_commit_sha: nullableCommitShaSchema,
  draft: z.boolean().optional(),
  user: z.object({ login: nonEmptyString.optional() }).passthrough().nullable().optional(),
  created_at: nullableString,
  closed_at: nullableString,
  changed_files: z.number().int().nonnegative(),
  head: z.object({ sha: commitShaSchema, ref: nonEmptyString }).passthrough(),
  base: z.object({ sha: commitShaSchema, ref: nonEmptyString }).passthrough(),
}).passthrough();
const fileSchema = z.object({
  filename: nonEmptyString,
  status: nonEmptyString,
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  patch: nullableString,
  previous_filename: nullableString,
}).passthrough();
const reviewSchema = z.object({
  id: z.number().int().nonnegative(),
  user: z.object({ login: nonEmptyString.optional() }).passthrough().nullable().optional(),
  state: nonEmptyString,
  commit_id: nullableCommitShaSchema,
  submitted_at: nullableString,
  html_url: nullableString,
}).passthrough();
const statusSchema = z.object({
  id: z.number().int().nonnegative(),
  context: nonEmptyString,
  state: nonEmptyString,
  target_url: nullableString,
  updated_at: nonEmptyString,
  creator: z.object({ id: z.number().int().nonnegative().optional() }).passthrough().nullable().optional(),
}).passthrough();
const combinedStatusSchema = z.object({ sha: commitShaSchema }).passthrough();
const checkRunSchema = z.object({
  id: z.number().int().nonnegative(),
  name: nonEmptyString,
  head_sha: commitShaSchema,
  status: nonEmptyString,
  conclusion: nullableString,
  started_at: nullableString,
  completed_at: nullableString,
  details_url: nullableString,
  html_url: nullableString,
  app: z.object({ id: z.number().int().nonnegative().optional() }).passthrough().nullable().optional(),
}).passthrough();
const checkRunsResponseSchema = z.object({ check_runs: z.array(z.unknown()) }).passthrough();

type GithubPullRequest = z.infer<typeof pullRequestSchema>;
type GithubHttp = {
  json<T = unknown>(path: string): Promise<{ data: T; headers: Headers }>;
};
type GithubStatus = z.infer<typeof statusSchema>;
type GithubCheckRun = z.infer<typeof checkRunSchema>;
type EvidenceResult<T> = { value: T; complete: boolean; limitations: string[] };
type CheckCandidate = { evidence: CodeCheckEvidence; observedAt: number | null };

export const githubCodePlatform: CodePlatformPlugin = {
  descriptor: {
    id: 'github',
    name: 'GitHub',
    contractVersion: 1,
    capabilities: { pullRequests: true, diffs: true, checks: ['check-runs', 'commit-statuses'], externalReviews: true },
  },

  listRepositories(access, search) {
    return readRepositoryPages(
      createCodeHttp(access, 'github'), 100,
      page => `user/repos?per_page=100&page=${page}&sort=full_name&affiliation=owner,collaborator,organization_member`,
      data => Array.isArray(data) ? data : [],
      item => listedRepository(item, 'full_name', 'html_url'),
      search,
    );
  },

  async listRecentPullNumbers(access, limit): Promise<number[]> {
    const path = `${repositoryPath(parseRepositoryIdentity(access.repository))}/pulls?state=all&sort=updated&direction=desc&per_page=${Math.min(Math.max(limit, 1), 20)}`;
    return listedPullNumbers((await createCodeHttp(access, 'github').json<unknown>(path)).data, 'number', limit);
  },

  async inspectRepository(access): Promise<CodeRepository> {
    const repository = parseRepositoryIdentity(access.repository);
    const http = createCodeHttp(access, 'github');
    return readRepository(http, repository);
  },

  async readRepositoryById(access, id): Promise<CodeRepository> {
    if (!/^\d{1,20}$/.test(id)) throw new DomainError(400, 'CODE_PLATFORM_REPOSITORY_INVALID', 'GitHub 仓库 id 无效');
    const { data } = await createCodeHttp(access, 'github').json<unknown>(`repositories/${id}`);
    const repository = parseCritical(repositorySchema, data, '仓库身份');
    if (String(repository.id) !== id) throw new DomainError(502, 'CODE_PLATFORM_REPOSITORY_MISMATCH', 'GitHub 返回的仓库 id 与请求不一致');
    return { id, name: repository.full_name, url: repository.html_url, defaultBranch: repository.default_branch ?? null };
  },

  async readPullSummary(access, number): Promise<CodePullSummary> {
    if (!Number.isSafeInteger(number) || number <= 0) {
      throw new DomainError(400, 'CODE_PLATFORM_PULL_INVALID', 'GitHub 拉取请求编号无效');
    }
    const http = createCodeHttp(access, 'github');
    return pullSummary(await readPullRequest(http, pullRequestPath(parseRepositoryIdentity(access.repository), number), number));
  },

  async readPullRequest(access, number): Promise<CodeEvidenceSnapshot> {
    if (!Number.isSafeInteger(number) || number <= 0) {
      throw new DomainError(400, 'CODE_PLATFORM_PULL_INVALID', 'GitHub 拉取请求编号无效');
    }
    const repositoryIdentity = parseRepositoryIdentity(access.repository);
    const http = createCodeHttp(access, 'github');
    const pullPath = pullRequestPath(repositoryIdentity, number);
    const [repository, initialPull] = await Promise.all([
      readRepository(http, repositoryIdentity),
      readPullRequest(http, pullPath, number),
    ]);
    const captured = pullFingerprint(initialPull);
    const headSha = initialPull.head.sha;

    const [filesResult, reviewsResult, statusesResult, checkRunsResult] = await Promise.all([
      optionalEvidence<CodeFileEvidence[]>('files', [], () => readFiles(http, `${pullPath}/files?per_page=${PAGE_SIZE}&page=1`)),
      optionalEvidence<CodeExternalReview[]>('reviews', [], () => readReviews(http, `${pullPath}/reviews?per_page=${PAGE_SIZE}&page=1`, headSha)),
      optionalEvidence<CheckCandidate[]>('commit statuses', [], () => readCommitStatuses(http, repositoryIdentity, headSha)),
      optionalEvidence<CheckCandidate[]>('check runs', [], () => readCheckRuns(http, repositoryIdentity, headSha)),
    ]);

    const finalPull = await readPullRequest(http, pullPath, number);
    if (pullFingerprint(finalPull) !== captured) {
      throw new DomainError(409, 'CODE_PLATFORM_PULL_CHANGED', 'GitHub 拉取请求在读取证据期间已变化，请重新核对');
    }

    const missingPatches = filesResult.value.filter(file => !file.complete);
    const uniqueFilePaths = new Set(filesResult.value.map(file => file.path));
    const duplicateFilePaths = uniqueFilePaths.size !== filesResult.value.length;
    const fileCountMatches = uniqueFilePaths.size === initialPull.changed_files;
    const fileLimitReached = filesResult.value.length >= GITHUB_PULL_FILES_LIMIT;
    const filesComplete = filesResult.complete
      && missingPatches.length === 0
      && fileCountMatches
      && !duplicateFilePaths
      && !fileLimitReached;
    const limitations = [
      ...filesResult.limitations,
      ...reviewsResult.limitations,
      ...statusesResult.limitations,
      ...checkRunsResult.limitations,
    ];
    if (missingPatches.length > 0) {
      limitations.push(`GitHub 补丁缺失或与声明的增删行数不一致，${missingPatches.length} 个变更文件的差异覆盖不完整`);
    }
    if (!fileCountMatches) {
      limitations.push(`GitHub 拉取请求声明 ${initialPull.changed_files} 个变更文件，但只读取到 ${uniqueFilePaths.size} 个唯一文件，差异覆盖不完整`);
    }
    if (duplicateFilePaths) {
      limitations.push('GitHub 拉取请求文件列表包含重复路径，差异覆盖不完整');
    }
    if (fileLimitReached) {
      limitations.push('GitHub 拉取请求文件 API 最多返回 3000 个文件，当前差异覆盖不完整');
    }

    return {
      repository,
      number,
      url: initialPull.html_url,
      title: initialPull.title,
      headSha,
      baseSha: initialPull.base.sha,
      headBranch: initialPull.head.ref,
      targetBranch: initialPull.base.ref,
      state: initialPull.merged ? 'merged' : initialPull.state,
      mergedAt: initialPull.merged_at ?? null,
      mergeCommitSha: initialPull.merge_commit_sha ?? null,
      author: initialPull.user?.login ?? null,
      draft: initialPull.draft === true,
      openedAt: initialPull.created_at ?? null,
      closedAt: initialPull.closed_at ?? null,
      files: filesResult.value,
      filesComplete,
      checks: coalesceChecks([...statusesResult.value, ...checkRunsResult.value]),
      checksComplete: statusesResult.complete && checkRunsResult.complete,
      reviews: reviewsResult.value,
      reviewsComplete: reviewsResult.complete,
      limitations,
    };
  },
};

function parseRepositoryIdentity(value: string): { owner: string; repository: string; normalized: string } {
  const pieces = value.split('/');
  if (pieces.length !== 2 || pieces.some(piece => !isRepositorySegment(piece))) {
    throw new DomainError(400, 'CODE_PLATFORM_REPOSITORY_INVALID', 'GitHub 仓库必须是 owner/repository 格式');
  }
  const [owner, repository] = pieces;
  return { owner, repository, normalized: `${owner}/${repository}` };
}

function isRepositorySegment(value: string): boolean {
  return value.length > 0 && value !== '.' && value !== '..' && !/[\s\\/?#%\u0000-\u001f]/.test(value);
}

function repositoryPath(repository: { owner: string; repository: string }): string {
  return `repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repository)}`;
}

function pullRequestPath(repository: { owner: string; repository: string }, number: number): string {
  return `${repositoryPath(repository)}/pulls/${number}`;
}

async function readRepository(http: GithubHttp, expected: { normalized: string }): Promise<CodeRepository> {
  const { data } = await http.json<unknown>(`repos/${expected.normalized.split('/').map(encodeURIComponent).join('/')}`);
  const repository = parseCritical(repositorySchema, data, '仓库身份');
  if (repository.full_name.toLocaleLowerCase('en-US') !== expected.normalized.toLocaleLowerCase('en-US')) {
    throw new DomainError(502, 'CODE_PLATFORM_REPOSITORY_MISMATCH', 'GitHub 返回的仓库身份与已配置仓库不一致');
  }
  return {
    id: String(repository.id),
    name: repository.full_name,
    url: repository.html_url,
    defaultBranch: repository.default_branch ?? null,
  };
}

async function readPullRequest(http: GithubHttp, path: string, expectedNumber: number): Promise<GithubPullRequest> {
  const { data } = await http.json<unknown>(path);
  const pull = parseCritical(pullRequestSchema, data, '拉取请求');
  if (pull.number !== expectedNumber) {
    throw new DomainError(502, 'CODE_PLATFORM_PULL_MISMATCH', 'GitHub 返回的拉取请求编号与请求不一致');
  }
  return pull;
}

async function readFiles(http: GithubHttp, path: string): Promise<EvidenceResult<CodeFileEvidence[]>> {
  const files = await readPages(http, path, data => parseCritical(z.array(z.unknown()), data, '拉取请求文件').map(file => {
    const parsed = parseCritical(fileSchema, file, '拉取请求文件');
    return {
      path: parsed.filename,
      previousPath: parsed.previous_filename ?? null,
      status: parsed.status,
      additions: parsed.additions,
      deletions: parsed.deletions,
      patch: parsed.patch ?? null,
      complete: patchCoversFile(parsed.patch, parsed.additions, parsed.deletions),
    };
  }));
  return { value: files, complete: true, limitations: [] };
}

function patchCoversFile(patch: string | null | undefined, additions: number, deletions: number): boolean {
  if (typeof patch !== 'string') return false;
  let addedLines = 0;
  let deletedLines = 0;
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith('+') && !line.startsWith('+++ ')) addedLines += 1;
    if (line.startsWith('-') && !line.startsWith('--- ')) deletedLines += 1;
  }
  return addedLines === additions && deletedLines === deletions;
}

async function readReviews(http: GithubHttp, path: string, headSha: string): Promise<EvidenceResult<CodeExternalReview[]>> {
  const reviews = await readPages(http, path, data => parseCritical(z.array(z.unknown()), data, '拉取请求评审').map(review => {
    const parsed = parseCritical(reviewSchema, review, '拉取请求评审');
    const state = reviewState(parsed.state);
    const sha = parsed.commit_id ?? null;
    return {
      id: `github:review:${parsed.id}`,
      author: parsed.user?.login ?? 'unknown',
      sha,
      state,
      submittedAt: parsed.submitted_at ?? null,
      url: safeOptionalHttpUrl(parsed.html_url),
      stale: sha !== headSha || state === 'dismissed',
    };
  }));
  return { value: reviews, complete: true, limitations: [] };
}

async function readCommitStatuses(
  http: GithubHttp,
  repository: { owner: string; repository: string },
  headSha: string,
): Promise<EvidenceResult<CheckCandidate[]>> {
  const base = `${repositoryPath(repository)}/commits/${encodeURIComponent(headSha)}`;
  const { data } = await http.json<unknown>(`${base}/status?per_page=${PAGE_SIZE}&page=1`);
  const combined = parseCritical(combinedStatusSchema, data, '提交状态绑定');
  if (combined.sha !== headSha) {
    throw new DomainError(502, 'CODE_PLATFORM_STATUS_HEAD_MISMATCH', 'GitHub 返回的提交状态不属于当前拉取请求版本');
  }
  const statuses = await readPages(http, `${base}/statuses?per_page=${PAGE_SIZE}&page=1`, raw => (
    parseCritical(z.array(z.unknown()), raw, '提交状态').map(status => parseCritical(statusSchema, status, '提交状态'))
  ));
  return {
    value: statuses.map(status => statusCandidate(status, headSha)),
    complete: true,
    limitations: [],
  };
}

async function readCheckRuns(
  http: GithubHttp,
  repository: { owner: string; repository: string },
  headSha: string,
): Promise<EvidenceResult<CheckCandidate[]>> {
  const path = `${repositoryPath(repository)}/commits/${encodeURIComponent(headSha)}/check-runs?per_page=${PAGE_SIZE}&page=1`;
  const runs = await readPages(http, path, data => {
    const response = parseCritical(checkRunsResponseSchema, data, '检查运行');
    return response.check_runs.map(run => parseCritical(checkRunSchema, run, '检查运行'));
  });
  const current = runs.filter(run => run.head_sha === headSha);
  const staleCount = runs.length - current.length;
  return {
    value: current.map(checkRunCandidate),
    complete: staleCount === 0,
    limitations: staleCount === 0 ? [] : [`GitHub 返回 ${staleCount} 个不属于当前提交的检查运行，检查覆盖不完整`],
  };
}

async function readPages<T>(
  http: GithubHttp,
  initialPath: string,
  parsePage: (data: unknown) => T[],
): Promise<T[]> {
  const basePath = initialPath.slice(0, initialPath.indexOf('?'));
  let path = initialPath;
  const seenPages = new Set<number>([1]);
  const values: T[] = [];
  for (let pageCount = 0; pageCount < MAX_PAGES_PER_ENDPOINT; pageCount += 1) {
    const { data, headers } = await http.json<unknown>(path);
    values.push(...parsePage(data));
    const nextPage = githubNextPage(headers.get('link'));
    if (nextPage === null) return values;
    if (pageCount + 1 === MAX_PAGES_PER_ENDPOINT || seenPages.has(nextPage)) {
      throw new DomainError(502, 'CODE_PLATFORM_PAGINATION_LIMIT', 'GitHub 分页超出安全读取范围，证据不能视为完整');
    }
    seenPages.add(nextPage);
    path = `${basePath}?per_page=${PAGE_SIZE}&page=${nextPage}`;
  }
  throw new DomainError(502, 'CODE_PLATFORM_PAGINATION_LIMIT', 'GitHub 分页超出安全读取范围，证据不能视为完整');
}

function githubNextPage(linkHeader: string | null): number | null {
  if (!linkHeader) return null;
  const entries = [...linkHeader.matchAll(/<([^>]+)>([^,]*)/g)];
  const nextEntries = entries.filter(([, , parameters]) => /(?:^|;)\s*rel\s*=\s*(?:"[^"]*\bnext\b[^"]*"|next)\s*(?:;|$)/i.test(parameters));
  if (nextEntries.length === 0) {
    if (/rel\s*=\s*(?:"[^"]*\bnext\b[^"]*"|next)/i.test(linkHeader)) {
      throw new DomainError(502, 'CODE_PLATFORM_PAGINATION_INVALID', 'GitHub 分页链接无效，证据不能视为完整');
    }
    return null;
  }
  if (nextEntries.length !== 1) {
    throw new DomainError(502, 'CODE_PLATFORM_PAGINATION_INVALID', 'GitHub 返回多个下一页链接，证据不能视为完整');
  }
  let page: string | null;
  try { page = new URL(nextEntries[0][1], 'https://github-pagination.invalid/').searchParams.get('page'); }
  catch { throw new DomainError(502, 'CODE_PLATFORM_PAGINATION_INVALID', 'GitHub 分页链接无效，证据不能视为完整'); }
  if (!page || !/^[1-9]\d*$/.test(page) || !Number.isSafeInteger(Number(page))) {
    throw new DomainError(502, 'CODE_PLATFORM_PAGINATION_INVALID', 'GitHub 分页链接缺少有效页码，证据不能视为完整');
  }
  return Number(page);
}

async function optionalEvidence<T>(
  name: string,
  empty: T,
  read: () => Promise<EvidenceResult<T>>,
): Promise<EvidenceResult<T>> {
  try {
    return await read();
  } catch (error) {
    const code = error instanceof DomainError ? error.code : 'CODE_PLATFORM_OPTIONAL_UNAVAILABLE';
    return { value: empty, complete: false, limitations: [`GitHub ${name}不可用（${code}），不能视为完整证据`] };
  }
}

function parseCritical<T>(schema: z.ZodType<T>, value: unknown, name: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new DomainError(502, 'CODE_PLATFORM_INVALID_RESPONSE', `GitHub 返回的${name}格式无效，不能作为代码审查证据`);
  }
  return parsed.data;
}

function pullSummary(pull: GithubPullRequest): CodePullSummary {
  return {
    number: pull.number, url: pull.html_url, title: pull.title, author: pull.user?.login ?? null, draft: pull.draft === true,
    headSha: pull.head.sha, headBranch: pull.head.ref, targetBranch: pull.base.ref,
    state: pull.merged ? 'merged' : pull.state, openedAt: pull.created_at ?? null, mergedAt: pull.merged_at ?? null,
    closedAt: pull.closed_at ?? null, mergeCommitSha: pull.merge_commit_sha ?? null,
  };
}

function pullFingerprint(pull: GithubPullRequest): string {
  return JSON.stringify([
    pull.number,
    pull.changed_files,
    pull.head.sha,
    pull.head.ref,
    pull.base.sha,
    pull.base.ref,
    pull.state,
    pull.merged,
    pull.merged_at ?? null,
    pull.merge_commit_sha ?? null,
  ]);
}

function statusCandidate(status: GithubStatus, headSha: string): CheckCandidate {
  const publisher = status.creator?.id === undefined ? null : `user:${status.creator.id}`;
  return {
    evidence: {
      id: `github:status:${status.id}`,
      name: status.context,
      publisher,
      sha: headSha,
      state: publisher === null ? 'unknown' : commitStatusState(status.state),
      url: safeOptionalHttpUrl(status.target_url),
      updatedAt: status.updated_at,
    },
    observedAt: dateMillis(status.updated_at),
  };
}

function checkRunCandidate(run: GithubCheckRun): CheckCandidate {
  const publisher = run.app?.id === undefined ? null : `app:${run.app.id}`;
  const updatedAt = run.completed_at ?? run.started_at ?? null;
  return {
    evidence: {
      id: `github:check-run:${run.id}`,
      name: run.name,
      publisher,
      sha: run.head_sha,
      state: publisher === null ? 'unknown' : checkRunState(run.status, run.conclusion ?? null),
      url: safeOptionalHttpUrl(run.details_url) ?? safeOptionalHttpUrl(run.html_url),
      updatedAt,
    },
    observedAt: dateMillis(run.started_at ?? null),
  };
}

function coalesceChecks(candidates: CheckCandidate[]): CodeCheckEvidence[] {
  const byIdentity = new Map<string, CheckCandidate[]>();
  for (const candidate of candidates) {
    const key = JSON.stringify([candidate.evidence.name, candidate.evidence.publisher]);
    const group = byIdentity.get(key) ?? [];
    group.push(candidate);
    byIdentity.set(key, group);
  }
  return [...byIdentity.values()].map(selectLatestCheck).sort((left, right) => (
    compareText(left.name, right.name) || compareText(left.publisher ?? '', right.publisher ?? '') || compareText(left.id, right.id)
  ));
}

function selectLatestCheck(candidates: CheckCandidate[]): CodeCheckEvidence {
  if (candidates.length === 1) return candidates[0].evidence;
  if (candidates.some(candidate => candidate.observedAt === null)) return ambiguousCheck(candidates);
  const latestAt = Math.max(...candidates.map(candidate => candidate.observedAt!));
  const latest = candidates.filter(candidate => candidate.observedAt === latestAt);
  return latest.length === 1 ? latest[0].evidence : ambiguousCheck(latest);
}

function ambiguousCheck(candidates: CheckCandidate[]): CodeCheckEvidence {
  const representative = [...candidates].sort((left, right) => compareText(left.evidence.id, right.evidence.id))[0].evidence;
  return { ...representative, state: 'unknown', url: null, updatedAt: null };
}

function reviewState(value: string): CodeExternalReview['state'] {
  switch (value.toUpperCase()) {
    case 'APPROVED': return 'approved';
    case 'CHANGES_REQUESTED': return 'changes_requested';
    case 'COMMENTED': return 'commented';
    case 'DISMISSED': return 'dismissed';
    case 'PENDING': return 'pending';
    default: return 'unknown';
  }
}

function commitStatusState(value: string): CodeCheckEvidence['state'] {
  switch (value.toLowerCase()) {
    case 'success': return 'success';
    case 'failure':
    case 'error': return 'failure';
    case 'pending': return 'pending';
    default: return 'unknown';
  }
}

function checkRunState(status: string, conclusion: string | null): CodeCheckEvidence['state'] {
  if (status !== 'completed') {
    return ['queued', 'in_progress', 'waiting', 'requested', 'pending'].includes(status) ? 'pending' : 'unknown';
  }
  if (conclusion === 'success') return 'success';
  if (['failure', 'cancelled', 'timed_out', 'action_required', 'stale'].includes(conclusion ?? '')) return 'failure';
  return 'unknown';
}

function safeOptionalHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'http:' || protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

function dateMillis(value: string | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
