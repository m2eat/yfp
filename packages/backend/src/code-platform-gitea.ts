import type {
  CodeCheckEvidence,
  CodeEvidenceSnapshot,
  CodeExternalReview,
  CodeFileEvidence,
  CodePullSummary,
  CodeRepository,
} from '@yfp/contracts';
import type { CodePlatformAccess, CodePlatformPlugin } from './code-platform.js';
import { createCodeHttp, listedPullNumbers, listedRepository, readRepositoryPages, type CodePlatformHttp } from './code-platform-http.js';
import { DomainError } from './errors.js';

const PAGE_LIMIT = 100;
const MAX_PAGES = 100;
const OBJECT_ID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

type ApiObject = Record<string, unknown>;
type PullFacts = {
  number: number;
  url: string;
  title: string;
  headSha: string;
  baseSha: string;
  targetSha: string;
  headBranch: string;
  targetBranch: string;
  state: 'open' | 'closed' | 'merged';
  merged: boolean;
  mergedAt: string | null;
  mergeCommitSha: string | null;
  author: string | null;
  draft: boolean;
  createdAt: string | null;
  closedAt: string | null;
  limitations: string[];
};
type Pages = { records: ApiObject[]; complete: boolean; limitations: string[] };
type FileEvidence = { files: CodeFileEvidence[]; complete: boolean; limitations: string[] };
type RawDiffEvidence = { rawDiff: string | null; limitations: string[] };
type CheckEvidence = { checks: CodeCheckEvidence[]; complete: boolean; limitations: string[] };
type ReviewEvidence = { reviews: CodeExternalReview[]; complete: boolean; limitations: string[] };
type ParsedStatus = { check: CodeCheckEvidence; key: string; updatedAt: number | null };

function platformError(code: string, message: string): DomainError {
  return new DomainError(502, code, message);
}

function objectValue(value: unknown, code: string, message: string): ApiObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw platformError(code, message);
  return value as ApiObject;
}

function requiredString(value: unknown, code: string, message: string): string {
  if (typeof value !== 'string' || value.length === 0) throw platformError(code, message);
  return value;
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function objectId(value: unknown): string | null {
  const candidate = optionalString(value);
  return candidate && OBJECT_ID_PATTERN.test(candidate) ? candidate : null;
}

function requiredObjectId(value: unknown, code: string, message: string): string {
  const id = objectId(value);
  if (!id) throw platformError(code, message);
  return id;
}

function optionalHttpUrl(value: unknown): string | null {
  const candidate = optionalString(value);
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function requiredHttpUrl(value: unknown, code: string, message: string): string {
  const url = optionalHttpUrl(value);
  if (!url) throw platformError(code, message);
  return url;
}

function identifier(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function nonnegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function appendLimitation(limitations: string[], limitation: string): void {
  if (!limitations.includes(limitation)) limitations.push(limitation);
}

function repositoryPath(access: CodePlatformAccess): string {
  const parts = access.repository.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new DomainError(400, 'CODE_PLATFORM_REPOSITORY_INVALID', 'Gitea 仓库必须使用 owner/repository 标识。');
  }
  const [owner, repository] = parts;
  if (!owner || !repository) throw new DomainError(400, 'CODE_PLATFORM_REPOSITORY_INVALID', 'Gitea 仓库必须使用 owner/repository 标识。');
  return `repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}`;
}

function assertPullNumber(number: number): void {
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new DomainError(400, 'CODE_PLATFORM_PULL_NUMBER_INVALID', 'Gitea 拉取请求编号无效。');
  }
}

function repositoryFromResponse(value: unknown): CodeRepository {
  const record = objectValue(value, 'CODE_PLATFORM_REPOSITORY_INVALID_RESPONSE', 'Gitea 仓库响应缺少必要的仓库事实。');
  const id = identifier(record.id);
  if (!id) throw platformError('CODE_PLATFORM_REPOSITORY_INVALID_RESPONSE', 'Gitea 仓库响应缺少稳定仓库标识。');
  return {
    id,
    name: requiredString(record.full_name, 'CODE_PLATFORM_REPOSITORY_INVALID_RESPONSE', 'Gitea 仓库响应缺少完整仓库名称。'),
    url: requiredHttpUrl(record.html_url, 'CODE_PLATFORM_REPOSITORY_INVALID_RESPONSE', 'Gitea 仓库响应缺少安全的 HTTP(S) 地址。'),
    defaultBranch: optionalString(record.default_branch),
  };
}

function pullFacts(value: unknown, expectedNumber: number): PullFacts {
  const record = objectValue(value, 'CODE_PLATFORM_PULL_INVALID_RESPONSE', 'Gitea 拉取请求响应无效。');
  const returnedNumber = nonnegativeInteger(record.number);
  if (returnedNumber !== expectedNumber) {
    throw platformError('CODE_PLATFORM_PULL_INVALID_RESPONSE', 'Gitea 拉取请求响应未确认所请求的编号。');
  }
  const head = objectValue(record.head, 'CODE_PLATFORM_PULL_INVALID_RESPONSE', 'Gitea 拉取请求响应缺少 head 事实。');
  const base = objectValue(record.base, 'CODE_PLATFORM_PULL_INVALID_RESPONSE', 'Gitea 拉取请求响应缺少 base 事实。');
  if (typeof record.merged !== 'boolean') {
    throw platformError('CODE_PLATFORM_PULL_INVALID_RESPONSE', 'Gitea 拉取请求响应缺少合并状态。');
  }
  const rawState = requiredString(record.state, 'CODE_PLATFORM_PULL_INVALID_RESPONSE', 'Gitea 拉取请求响应缺少状态。').toLowerCase();
  if (rawState !== 'open' && rawState !== 'closed') {
    throw platformError('CODE_PLATFORM_PULL_INVALID_RESPONSE', 'Gitea 拉取请求响应包含不支持的状态。');
  }
  const limitations: string[] = [];
  if (!Object.hasOwn(record, 'merged_at')) {
    appendLimitation(limitations, 'Gitea 拉取请求响应缺少 merged_at；旧服务器的合并时间未知。');
  }
  if (!Object.hasOwn(record, 'merge_commit_sha')) {
    appendLimitation(limitations, 'Gitea 拉取请求响应缺少 merge_commit_sha；旧服务器的合并提交未知。');
  }
  const mergeCommitSha = record.merge_commit_sha === null || record.merge_commit_sha === undefined ? null : objectId(record.merge_commit_sha);
  if (record.merge_commit_sha !== null && record.merge_commit_sha !== undefined && mergeCommitSha === null) {
    appendLimitation(limitations, 'Gitea 拉取请求响应包含无效 merge_commit_sha；合并提交未知。');
  }
  return {
    number: returnedNumber,
    url: requiredHttpUrl(record.html_url, 'CODE_PLATFORM_PULL_INVALID_RESPONSE', 'Gitea 拉取请求响应缺少安全的 HTTP(S) 地址。'),
    title: requiredString(record.title, 'CODE_PLATFORM_PULL_INVALID_RESPONSE', 'Gitea 拉取请求响应缺少标题。'),
    headSha: requiredObjectId(head.sha, 'CODE_PLATFORM_PULL_INVALID_RESPONSE', 'Gitea 拉取请求响应缺少固定 head SHA。'),
    baseSha: requiredObjectId(record.merge_base, 'CODE_PLATFORM_PULL_INVALID_RESPONSE', 'Gitea 拉取请求响应缺少固定 merge_base SHA。'),
    targetSha: requiredObjectId(base.sha, 'CODE_PLATFORM_PULL_INVALID_RESPONSE', 'Gitea 拉取请求响应缺少固定目标分支 SHA。'),
    headBranch: requiredString(head.ref, 'CODE_PLATFORM_PULL_INVALID_RESPONSE', 'Gitea 拉取请求响应缺少 head 分支。'),
    targetBranch: requiredString(base.ref, 'CODE_PLATFORM_PULL_INVALID_RESPONSE', 'Gitea 拉取请求响应缺少目标分支。'),
    state: record.merged ? 'merged' : rawState,
    merged: record.merged,
    mergedAt: optionalString(record.merged_at),
    mergeCommitSha,
    author: record.user && typeof record.user === 'object' ? optionalString((record.user as Record<string, unknown>).login) : null,
    draft: record.draft === true,
    createdAt: optionalString(record.created_at),
    closedAt: optionalString(record.closed_at),
    limitations,
  };
}

function pullSummary(pull: PullFacts): CodePullSummary {
  return {
    number: pull.number, url: pull.url, title: pull.title, author: pull.author, draft: pull.draft,
    headSha: pull.headSha, headBranch: pull.headBranch, targetBranch: pull.targetBranch, state: pull.state,
    openedAt: pull.createdAt, mergedAt: pull.mergedAt, closedAt: pull.closedAt, mergeCommitSha: pull.mergeCommitSha,
  };
}

function unchangedPull(before: PullFacts, after: PullFacts): boolean {
  return before.number === after.number
    && before.headSha === after.headSha
    && before.baseSha === after.baseSha
    && before.targetSha === after.targetSha
    && before.headBranch === after.headBranch
    && before.targetBranch === after.targetBranch
    && before.state === after.state
    && before.merged === after.merged
    && before.mergedAt === after.mergedAt
    && before.mergeCommitSha === after.mergeCommitSha;
}

function totalCount(headers: Headers): number | null {
  const value = headers.get('x-total-count');
  if (value === null) return null;
  const total = Number(value);
  return Number.isSafeInteger(total) && total >= 0 ? total : null;
}

function pageHeaders(headers: Headers, page: number, received: number): { hasMore: boolean; valid: boolean; limitation: string | null } {
  const hasMore = headers.get('x-hasmore');
  const responsePage = headers.get('x-page');
  const pageCount = headers.get('x-pagecount');
  const perPage = headers.get('x-perpage');
  const total = totalCount(headers);
  if (hasMore === null || responsePage === null || pageCount === null || perPage === null || total === null) {
    return { hasMore: false, valid: false, limitation: 'Gitea 变更文件响应未返回完整的 X-* 分页头，不能证明已读取所有页。' };
  }
  const normalizedHasMore = hasMore.toLowerCase();
  const parsedPage = Number(responsePage);
  const parsedPageCount = Number(pageCount);
  const parsedPerPage = Number(perPage);
  if ((normalizedHasMore !== 'true' && normalizedHasMore !== 'false')
    || !Number.isSafeInteger(parsedPage) || parsedPage !== page
    || !Number.isSafeInteger(parsedPageCount) || parsedPageCount < 0
    || !Number.isSafeInteger(parsedPerPage) || parsedPerPage < 1 || parsedPerPage > PAGE_LIMIT
    || received > parsedPerPage) {
    return { hasMore: false, valid: false, limitation: 'Gitea 变更文件返回了不一致的 X-* 分页头，不能证明证据完整。' };
  }
  const more = normalizedHasMore === 'true';
  if ((more && (received === 0 || page >= parsedPageCount))
    || (!more && !((received === 0 && parsedPageCount === 0) || page === parsedPageCount))) {
    return { hasMore: false, valid: false, limitation: 'Gitea 变更文件的页码和后续页标记不一致，不能证明证据完整。' };
  }
  return { hasMore: more, valid: true, limitation: null };
}

async function readPages(
  http: CodePlatformHttp,
  path: (page: number) => string,
  records: (value: unknown) => ApiObject[],
  requireFullPaginationHeaders: boolean,
): Promise<Pages> {
  const collected: ApiObject[] = [];
  const limitations: string[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const response = await http.json(path(page));
    const current = records(response.data);
    collected.push(...current);
    const total = totalCount(response.headers);
    if (total === null) {
      appendLimitation(limitations, 'Gitea 未返回有效的 X-Total-Count，不能证明证据完整。');
      return { records: collected, complete: false, limitations };
    }
    if (requireFullPaginationHeaders) {
      const pagination = pageHeaders(response.headers, page, current.length);
      if (!pagination.valid) {
        appendLimitation(limitations, pagination.limitation!);
        return { records: collected, complete: false, limitations };
      }
      if (pagination.hasMore) continue;
    }
    if (total === collected.length) return { records: collected, complete: true, limitations };
    if (total < collected.length || current.length === 0) {
      appendLimitation(limitations, 'Gitea 返回的 X-Total-Count 与已读取记录数不一致，不能证明证据完整。');
      return { records: collected, complete: false, limitations };
    }
  }
  appendLimitation(limitations, 'Gitea 证据页数超过安全读取上限，不能证明证据完整。');
  return { records: collected, complete: false, limitations };
}

function changedFiles(value: unknown): ApiObject[] {
  if (!Array.isArray(value)) throw platformError('CODE_PLATFORM_FILES_INVALID_RESPONSE', 'Gitea 变更文件响应不是列表。');
  return value.map(item => objectValue(item, 'CODE_PLATFORM_FILES_INVALID_RESPONSE', 'Gitea 变更文件响应包含无效记录。'));
}

function statusRecords(value: unknown, expectedSha: string): ApiObject[] {
  const record = objectValue(value, 'CODE_PLATFORM_STATUS_INVALID_RESPONSE', 'Gitea 提交状态响应无效。');
  const returnedSha = objectId(record.sha);
  if (!returnedSha || returnedSha !== expectedSha) {
    throw platformError('CODE_PLATFORM_STATUS_INVALID_RESPONSE', 'Gitea 合并提交状态未确认固定 head SHA。');
  }
  if (!Array.isArray(record.statuses)) {
    throw platformError('CODE_PLATFORM_STATUS_INVALID_RESPONSE', 'Gitea 提交状态响应缺少状态列表。');
  }
  return record.statuses.map(status => objectValue(status, 'CODE_PLATFORM_STATUS_INVALID_RESPONSE', 'Gitea 提交状态响应包含无效记录。'));
}

function reviewRecords(value: unknown): ApiObject[] {
  if (!Array.isArray(value)) throw platformError('CODE_PLATFORM_REVIEW_INVALID_RESPONSE', 'Gitea 审核响应不是列表。');
  return value.map(review => objectValue(review, 'CODE_PLATFORM_REVIEW_INVALID_RESPONSE', 'Gitea 审核响应包含无效记录。'));
}

function fileFromRecord(record: ApiObject): CodeFileEvidence {
  const additions = nonnegativeInteger(record.additions);
  const deletions = nonnegativeInteger(record.deletions);
  return {
    path: requiredString(record.filename, 'CODE_PLATFORM_FILES_INVALID_RESPONSE', 'Gitea 变更文件记录缺少路径。'),
    previousPath: optionalString(record.previous_filename),
    status: optionalString(record.status) ?? 'unknown',
    additions,
    deletions,
    patch: null,
    complete: false,
  };
}

async function readFiles(http: CodePlatformHttp, path: string): Promise<FileEvidence> {
  try {
    const pages = await readPages(http, page => `${path}/files?page=${page}&limit=${PAGE_LIMIT}`, changedFiles, true);
    return {
      files: pages.records.map(fileFromRecord),
      complete: false,
      limitations: [
        ...pages.limitations,
        'Gitea 变更文件响应不提供逐文件 patch；未在没有可信解析器的情况下拆分整份拉取请求 diff。',
      ],
    };
  } catch {
    return {
      files: [],
      complete: false,
      limitations: ['无法读取 Gitea 变更文件证据；文件覆盖和 patch 均不可用。'],
    };
  }
}

async function readRawDiff(http: CodePlatformHttp, pullPath: string): Promise<RawDiffEvidence> {
  try {
    const response = await http.text(`${pullPath}.diff?binary=true`);
    return {
      rawDiff: response.data,
      limitations: ['Gitea 原始统一 diff 作为整份拉取请求证据保留；未拆分为逐文件 patch，二进制和覆盖范围须单独确认。'],
    };
  } catch {
    return {
      rawDiff: null,
      limitations: ['无法读取 Gitea 原始统一 diff；逐文件 patch 仍不可用，覆盖范围未知。'],
    };
  }
}

function statusState(value: unknown): CodeCheckEvidence['state'] {
  switch (optionalString(value)?.toLowerCase()) {
    case 'success': return 'success';
    case 'failure':
    case 'error': return 'failure';
    case 'pending': return 'pending';
    default: return 'unknown';
  }
}

function statusTimestamp(record: ApiObject): { updatedAt: string | null; value: number | null } {
  const updatedAt = optionalString(record.updated_at) ?? optionalString(record.created_at);
  if (!updatedAt) return { updatedAt: null, value: null };
  const value = Date.parse(updatedAt);
  return Number.isFinite(value) ? { updatedAt, value } : { updatedAt: null, value: null };
}

function parseStatus(record: ApiObject, sha: string): ParsedStatus | null {
  const id = identifier(record.id);
  const name = optionalString(record.context);
  if (!id || !name) return null;
  if (record.sha !== null && record.sha !== undefined) {
    const returnedSha = objectId(record.sha);
    if (!returnedSha || returnedSha !== sha) return null;
  }
  const creator = objectValueOrNull(record.creator);
  const creatorId = creator ? identifier(creator.id) : null;
  const publisher = creatorId ? `user:${creatorId}` : null;
  const timestamp = statusTimestamp(record);
  return {
    key: JSON.stringify([name, publisher]),
    updatedAt: timestamp.value,
    check: {
      id,
      name,
      publisher,
      sha,
      state: statusState(record.status),
      url: optionalHttpUrl(record.target_url),
      updatedAt: timestamp.updatedAt,
    },
  };
}

function objectValueOrNull(value: unknown): ApiObject | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ApiObject : null;
}

function selectCurrentStatuses(records: ApiObject[], sha: string): CheckEvidence {
  const limitations: string[] = ['Gitea 不提供 GitHub check-runs API；仅读取固定 head SHA 的提交状态。'];
  const groups = new Map<string, ParsedStatus[]>();
  let complete = true;
  for (const record of records) {
    const parsed = parseStatus(record, sha);
    if (!parsed) {
      complete = false;
      appendLimitation(limitations, 'Gitea 提交状态缺少稳定标识、名称或与固定 head SHA 不一致，不能作为完整检查证据。');
      continue;
    }
    if (parsed.check.publisher === null) {
      complete = false;
      appendLimitation(limitations, 'Gitea 提交状态缺少创建者身份；发布者保留为未知，不能匹配受信任发布者。');
    }
    const group = groups.get(parsed.key) ?? [];
    group.push(parsed);
    groups.set(parsed.key, group);
  }
  const checks: CodeCheckEvidence[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      checks.push(group[0]!.check);
      continue;
    }
    if (group.some(status => status.updatedAt === null)) {
      complete = false;
      appendLimitation(limitations, 'Gitea 重复提交状态缺少可比较的更新时间，不能确定当前运行。');
      continue;
    }
    group.sort((left, right) => right.updatedAt! - left.updatedAt!);
    if (group[0]!.updatedAt === group[1]!.updatedAt) {
      complete = false;
      appendLimitation(limitations, 'Gitea 重复提交状态具有相同更新时间，不能确定当前运行。');
      continue;
    }
    checks.push(group[0]!.check);
  }
  return { checks, complete, limitations };
}

async function readChecks(http: CodePlatformHttp, path: string, sha: string): Promise<CheckEvidence> {
  try {
    const pages = await readPages(http, page => `${path}/commits/${encodeURIComponent(sha)}/status?page=${page}&limit=${PAGE_LIMIT}`, value => statusRecords(value, sha), false);
    const selected = selectCurrentStatuses(pages.records, sha);
    return {
      checks: selected.checks,
      complete: pages.complete && selected.complete,
      limitations: [...pages.limitations, ...selected.limitations],
    };
  } catch {
    return {
      checks: [],
      complete: false,
      limitations: ['无法读取 Gitea 固定 head SHA 的提交状态；检查状态未知。'],
    };
  }
}

function reviewState(record: ApiObject, fieldsSupported: boolean): CodeExternalReview['state'] {
  if (!fieldsSupported) return 'unknown';
  if (record.dismissed === true) return 'dismissed';
  switch (optionalString(record.state)?.toUpperCase()) {
    case 'APPROVED': return 'approved';
    case 'REQUEST_CHANGES': return 'changes_requested';
    case 'COMMENT': return 'commented';
    case 'PENDING':
    case 'REQUEST_REVIEW': return 'pending';
    case 'DISMISSED': return 'dismissed';
    default: return 'unknown';
  }
}

function reviewFromRecord(record: ApiObject): { review: CodeExternalReview | null; supported: boolean; limitations: string[] } {
  const limitations: string[] = [];
  const id = identifier(record.id);
  if (!id) return { review: null, supported: false, limitations: ['Gitea 审核记录缺少稳定标识，不能作为完整外部审核证据。'] };
  const user = objectValueOrNull(record.user);
  const userId = user ? identifier(user.id) : null;
  const author = user ? optionalString(user.login) ?? (userId ? `user:${userId}` : null) : null;
  const staleSupported = typeof record.stale === 'boolean';
  const dismissedSupported = typeof record.dismissed === 'boolean';
  const stateSupported = typeof record.state === 'string';
  const commitSupplied = record.commit_id !== null && record.commit_id !== undefined;
  const commitId = commitSupplied ? objectId(record.commit_id) : null;
  const commitSupported = !commitSupplied || commitId !== null;
  if (!commitSupported) {
    appendLimitation(limitations, 'Gitea 审核记录包含无效 commit_id；按未知和过期处理。');
  }
  const fieldsSupported = staleSupported && dismissedSupported && stateSupported && author !== null && commitSupported;
  if (!fieldsSupported) {
    appendLimitation(limitations, 'Gitea 审核记录缺少 state、stale、dismissed 或作者字段；按未知处理，不能作为当前外部审核。');
  }
  return {
    review: {
      id,
      author: author ?? 'unknown',
      sha: commitId,
      state: reviewState(record, fieldsSupported),
      submittedAt: optionalString(record.submitted_at),
      url: optionalHttpUrl(record.html_url),
      stale: staleSupported && commitSupported ? record.stale === true : true,
    },
    supported: fieldsSupported,
    limitations,
  };
}

async function readReviews(http: CodePlatformHttp, path: string): Promise<ReviewEvidence> {
  try {
    const pages = await readPages(http, page => `${path}/reviews?page=${page}&limit=${PAGE_LIMIT}`, reviewRecords, false);
    const reviews: CodeExternalReview[] = [];
    const limitations = [...pages.limitations];
    let complete = pages.complete;
    for (const record of pages.records) {
      const parsed = reviewFromRecord(record);
      if (parsed.review) reviews.push(parsed.review);
      if (!parsed.supported) complete = false;
      for (const limitation of parsed.limitations) appendLimitation(limitations, limitation);
    }
    return { reviews, complete, limitations };
  } catch {
    return {
      reviews: [],
      complete: false,
      limitations: ['无法读取 Gitea 外部审核证据；外部审核状态未知。'],
    };
  }
}

export const giteaCodePlatform = {
  descriptor: {
    id: 'gitea',
    name: 'Gitea',
    contractVersion: 1,
    capabilities: { pullRequests: true, diffs: true, checks: ['commit-statuses'], externalReviews: true },
  },

  listRepositories(access: CodePlatformAccess, search: string) {
    const query = search.trim() ? `&q=${encodeURIComponent(search.trim())}` : '';
    return readRepositoryPages(
      createCodeHttp(access, 'gitea'), 50,
      page => `repos/search?limit=50&page=${page}&sort=alpha&order=asc${query}`,
      data => data && typeof data === 'object' && Array.isArray((data as { data?: unknown }).data) ? (data as { data: unknown[] }).data : [],
      item => listedRepository(item, 'full_name', 'html_url'),
      search,
    );
  },

  async listRecentPullNumbers(access: CodePlatformAccess, limit: number): Promise<number[]> {
    const path = `/${repositoryPath(access)}/pulls?state=all&sort=recentupdate&limit=${Math.min(Math.max(limit, 1), 20)}&page=1`;
    return listedPullNumbers((await createCodeHttp(access, 'gitea').json<unknown>(path)).data, 'number', limit);
  },

  async inspectRepository(access: CodePlatformAccess): Promise<CodeRepository> {
    const http = createCodeHttp(access, 'gitea');
    const path = repositoryPath(access);
    const response = await http.json(`/${path}`);
    return repositoryFromResponse(response.data);
  },

  async readRepositoryById(access: CodePlatformAccess, id: string): Promise<CodeRepository> {
    if (!/^\d{1,20}$/.test(id)) throw new DomainError(400, 'CODE_PLATFORM_REPOSITORY_INVALID', 'Gitea 仓库 id 无效');
    const repository = repositoryFromResponse((await createCodeHttp(access, 'gitea').json(`/repositories/${id}`)).data);
    if (repository.id !== id) throw platformError('CODE_PLATFORM_REPOSITORY_MISMATCH', 'Gitea 返回的仓库 id 与请求不一致。');
    return repository;
  },

  async readPullSummary(access: CodePlatformAccess, number: number): Promise<CodePullSummary> {
    assertPullNumber(number);
    const http = createCodeHttp(access, 'gitea');
    return pullSummary(pullFacts((await http.json(`/${repositoryPath(access)}/pulls/${number}`)).data, number));
  },

  async readPullRequest(access: CodePlatformAccess, number: number): Promise<CodeEvidenceSnapshot> {
    assertPullNumber(number);
    const http = createCodeHttp(access, 'gitea');
    const path = repositoryPath(access);
    const pullPath = `/${path}/pulls/${number}`;
    const [repositoryResponse, firstPullResponse] = await Promise.all([
      http.json(`/${path}`),
      http.json(pullPath),
    ]);
    const repository = repositoryFromResponse(repositoryResponse.data);
    const firstPull = pullFacts(firstPullResponse.data, number);
    const [files, rawDiff, checks, reviews] = await Promise.all([
      readFiles(http, pullPath),
      readRawDiff(http, pullPath),
      readChecks(http, `/${path}`, firstPull.headSha),
      readReviews(http, pullPath),
    ]);
    const finalPullResponse = await http.json(pullPath);
    const finalPull = pullFacts(finalPullResponse.data, number);
    if (!unchangedPull(firstPull, finalPull)) {
      throw new DomainError(409, 'CODE_PLATFORM_PULL_CHANGED', 'Gitea 拉取请求在读取证据期间发生变化；请重新刷新。');
    }
    return {
      repository,
      number: firstPull.number,
      url: firstPull.url,
      title: firstPull.title,
      headSha: firstPull.headSha,
      baseSha: firstPull.baseSha,
      headBranch: firstPull.headBranch,
      targetBranch: firstPull.targetBranch,
      state: firstPull.state,
      mergedAt: firstPull.mergedAt,
      mergeCommitSha: firstPull.mergeCommitSha,
      author: firstPull.author,
      draft: firstPull.draft,
      openedAt: firstPull.createdAt,
      closedAt: firstPull.closedAt,
      files: files.files,
      filesComplete: files.complete,
      rawDiff: rawDiff.rawDiff,
      checks: checks.checks,
      checksComplete: checks.complete,
      reviews: reviews.reviews,
      reviewsComplete: reviews.complete,
      limitations: [...firstPull.limitations, ...files.limitations, ...rawDiff.limitations, ...checks.limitations, ...reviews.limitations],
    };
  },
} satisfies CodePlatformPlugin;
