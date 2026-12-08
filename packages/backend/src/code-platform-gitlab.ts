import type {
  CodeCheckEvidence,
  CodeEvidenceSnapshot,
  CodeExternalReview,
  CodeFileEvidence,
  CodePullSummary,
  CodeRepository,
} from '@yfp/contracts';
import { z } from 'zod';
import { createCodeHttp, listedPullNumbers, listedRepository, normalizeCodeInstanceUrl, readRepositoryPages } from './code-platform-http.js';
import type { CodePlatformAccess, CodePlatformPlugin } from './code-platform.js';
import { DomainError } from './errors.js';

const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const MAX_FILES = PAGE_SIZE * MAX_PAGES;
const MAX_PIPELINE_DETAILS = 100;

const gitLabDocumentation = {
  diffs: 'https://docs.gitlab.com/api/merge_requests/#list-diffs-of-the-files-changed-in-a-merge-request',
  diffVersions: 'https://docs.gitlab.com/api/merge_requests/#retrieve-a-merge-request-diff-version',
  pipelines: 'https://docs.gitlab.com/api/merge_requests/#list-merge-request-pipelines',
  approvals: 'https://docs.gitlab.com/api/merge_request_approvals/',
  pagination: 'https://docs.gitlab.com/api/rest/#pagination',
} as const;

const gitLabObjectSchema = z.object({}).passthrough();
const httpUrlSchema = z.string().trim().min(1).superRefine((value, context) => {
  try {
    const url = new URL(value);
    if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) return;
  } catch {
    // The issue below deliberately uses the same safe response for a malformed URL.
  }
  context.addIssue({ code: 'custom', message: 'expected an HTTP(S) URL without credentials' });
});

const fullGitObjectId = /^[a-f\d]{40}(?:[a-f\d]{24})?$/i;

function isFullGitObjectId(value: string): boolean {
  return fullGitObjectId.test(value) && !/^0+$/.test(value);
}

type CodeHttp = {
  json<T = unknown>(path: string): Promise<{ data: T; headers: Headers }>;
};
type JsonRecord = z.infer<typeof gitLabObjectSchema>;
type PageResult<T> = { items: T[]; complete: boolean; limitations: string[] };
type GitLabRepository = { repository: CodeRepository; projectId: number; projectPath: string };
type GitLabMergeRequest = {
  title: string;
  url: string;
  headSha: string;
  baseSha: string;
  startSha: string;
  sourceBranch: string;
  targetBranch: string;
  targetProjectId: number;
  state: 'open' | 'closed' | 'merged';
  mergedAt: string | null;
  mergeCommitSha: string | null;
  changesCount: string | null;
  author: string | null;
  draft: boolean;
  createdAt: string | null;
  closedAt: string | null;
};
type PipelineObservation = { check: CodeCheckEvidence; creationOrder: number };

function invalidResponse(message: string): never {
  throw new DomainError(502, 'CODE_PLATFORM_INVALID_RESPONSE', message);
}

function parseGitLabObject(value: unknown, field: string): JsonRecord {
  const parsed = gitLabObjectSchema.safeParse(value);
  if (!parsed.success) invalidResponse(`GitLab response has an invalid ${field}`);
  return parsed.data;
}

function nonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) invalidResponse(`GitLab 返回的数据缺少字段 ${field}`);
  return value;
}

function requiredGitObjectId(value: unknown, field: string): string {
  const objectId = nonEmptyString(value, field);
  if (!isFullGitObjectId(objectId)) invalidResponse(`GitLab response has an invalid ${field}`);
  return objectId;
}

function nullableGitObjectId(value: unknown, field: string): string | null {
  if (value === null) return null;
  return requiredGitObjectId(value, field);
}

function requiredHttpUrl(value: unknown, field: string): string {
  const parsed = httpUrlSchema.safeParse(value);
  if (!parsed.success) invalidResponse(`GitLab response has an invalid ${field}`);
  return parsed.data;
}

function nullableString(value: unknown, field: string): string | null {
  if (value === null) return null;
  return nonEmptyString(value, field);
}

function positiveInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    invalidResponse(`GitLab response has an invalid ${field}`);
  }
  return value;
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function optionalGitObjectId(value: unknown): string | null {
  return typeof value === 'string' && isFullGitObjectId(value) ? value : null;
}

function optionalHttpUrl(value: unknown): string | null {
  const parsed = httpUrlSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function optionalPositiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function cite(message: string, source: string): string {
  return `${message} (${source})`;
}

function addLimitation(limitations: string[], message: string): void {
  if (!limitations.includes(message)) limitations.push(message);
}

function encodedProjectPath(repository: string): string {
  const value = repository.trim();
  if (!value) throw new DomainError(400, 'CODE_REPOSITORY_INVALID', 'GitLab 仓库标识不能为空');
  if (/^\d+$/.test(value)) return value;
  try {
    return encodeURIComponent(decodeURIComponent(value));
  } catch {
    throw new DomainError(400, 'CODE_REPOSITORY_INVALID', 'GitLab 仓库路径必须是有效的命名空间路径或项目 ID');
  }
}

function apiBase(access: CodePlatformAccess): URL {
  return new URL(`${normalizeCodeInstanceUrl(access.instanceUrl)}/api/v4/`);
}

function relativeApiPath(url: URL, base: URL, expectedPath: string): string {
  if (url.origin !== base.origin || url.username || url.password || url.hash || url.pathname !== expectedPath || !url.pathname.startsWith(base.pathname)) {
    throw new DomainError(502, 'CODE_PLATFORM_PAGINATION_INVALID', 'GitLab 分页链接离开了已授权的 API 资源');
  }
  const relative = url.pathname.slice(base.pathname.length);
  if (!relative) throw new DomainError(502, 'CODE_PLATFORM_PAGINATION_INVALID', 'GitLab 分页链接无效');
  return `${relative}${url.search}`;
}

function nextLinkPath(headers: Headers, currentPath: string, base: URL, expectedPath: string): string | null {
  const link = headers.get('link');
  if (link) {
    for (const match of link.matchAll(/<([^>]+)>\s*;([^,]*)/g)) {
      if (!/(?:^|;)\s*rel\s*=\s*"?next"?(?:\s*;|$)/i.test(`;${match[2]}`)) continue;
      let target: URL;
      try { target = new URL(match[1], base); }
      catch { throw new DomainError(502, 'CODE_PLATFORM_PAGINATION_INVALID', 'GitLab 返回了无效的分页链接'); }
      return relativeApiPath(target, base, expectedPath);
    }
  }

  const nextPage = headers.get('x-next-page');
  if (!nextPage) return null;
  if (!/^[1-9]\d*$/.test(nextPage)) {
    throw new DomainError(502, 'CODE_PLATFORM_PAGINATION_INVALID', 'GitLab 返回了无效的下一页编号');
  }
  const current = new URL(currentPath, base);
  if (current.pathname !== expectedPath) {
    throw new DomainError(502, 'CODE_PLATFORM_PAGINATION_INVALID', 'GitLab 分页资源发生了变化');
  }
  current.searchParams.set('page', nextPage);
  return relativeApiPath(current, base, expectedPath);
}

function completedPageWithoutNext(headers: Headers, pageItems: number, allItems: number): boolean {
  const total = headers.get('x-total');
  if (total && /^\d+$/.test(total)) return Number(total) === allItems;
  const perPageHeader = headers.get('x-per-page');
  const perPage = perPageHeader && /^[1-9]\d*$/.test(perPageHeader) ? Number(perPageHeader) : PAGE_SIZE;
  return pageItems < perPage;
}

async function readPaginated<T>(
  http: CodeHttp,
  base: URL,
  initialPath: string,
  maxItems: number,
  subject: string,
): Promise<PageResult<T>> {
  const first = new URL(initialPath, base);
  const expectedPath = first.pathname;
  const seen = new Set<string>();
  const items: T[] = [];
  const limitations: string[] = [];
  let path = initialPath;

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    if (seen.has(path)) {
      throw new DomainError(502, 'CODE_PLATFORM_PAGINATION_INVALID', `GitLab ${subject} 分页循环`);
    }
    seen.add(path);
    const response = await http.json<unknown>(path);
    if (!Array.isArray(response.data)) invalidResponse(`GitLab ${subject} endpoint did not return an array`);
    if (items.length + response.data.length > maxItems) {
      items.push(...response.data.slice(0, Math.max(0, maxItems - items.length)) as T[]);
      addLimitation(limitations, cite(`GitLab ${subject} exceeded the bounded evidence limit`, gitLabDocumentation.pagination));
      return { items, complete: false, limitations };
    }
    items.push(...response.data as T[]);

    const next = nextLinkPath(response.headers, path, base, expectedPath);
    if (next) {
      if (page === MAX_PAGES) {
        addLimitation(limitations, cite(`GitLab ${subject} exceeded the bounded page limit`, gitLabDocumentation.pagination));
        return { items, complete: false, limitations };
      }
      path = next;
      continue;
    }
    if (!completedPageWithoutNext(response.headers, response.data.length, items.length)) {
      addLimitation(limitations, cite(`GitLab ${subject} pagination did not prove that all pages were read`, gitLabDocumentation.pagination));
      return { items, complete: false, limitations };
    }
    return { items, complete: true, limitations };
  }

  addLimitation(limitations, cite(`GitLab ${subject} exceeded the bounded page limit`, gitLabDocumentation.pagination));
  return { items, complete: false, limitations };
}

/**
 * GitLab sends `default_branch: null` for an empty repository and leaves the field out when the token's user may not
 * read the repository itself (a Guest on a private project, or the repository feature turned off); both mean none.
 */
function projectDefaultBranch(project: JsonRecord): string | null {
  const value = project.default_branch;
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !value.trim()) invalidResponse('GitLab 返回的默认分支无效（project.default_branch）');
  return value;
}

async function readRepository(http: CodeHttp, projectPath: string): Promise<GitLabRepository> {
  const response = await http.json<unknown>(`projects/${projectPath}`);
  const project = parseGitLabObject(response.data, 'project');
  const projectId = positiveInteger(project.id, 'project.id');
  const defaultBranch = projectDefaultBranch(project);
  if (!/^\d+$/.test(projectPath)) {
    const returnedPath = optionalString(project.path_with_namespace);
    if (returnedPath !== null && returnedPath !== decodeURIComponent(projectPath)) {
      throw new DomainError(502, 'CODE_PLATFORM_REPOSITORY_MISMATCH', 'GitLab 返回的仓库身份与已配置仓库不一致');
    }
  }
  return {
    projectId,
    projectPath,
    repository: {
      id: String(projectId),
      name: nonEmptyString(project.name, 'project.name'),
      url: requiredHttpUrl(project.web_url, 'project.web_url'),
      defaultBranch,
    },
  };
}

function parseMergeRequest(value: unknown, number: number, projectId: number): GitLabMergeRequest {
  const mergeRequest = parseGitLabObject(value, 'merge request');
  if (positiveInteger(mergeRequest.iid, 'merge_request.iid') !== number) {
    invalidResponse('GitLab merge request IID does not match the requested merge request');
  }
  const targetProjectId = positiveInteger(mergeRequest.target_project_id, 'merge_request.target_project_id');
  if (targetProjectId !== projectId) invalidResponse('GitLab merge request target project does not match the configured repository');
  const diffRefs = parseGitLabObject(mergeRequest.diff_refs, 'merge_request.diff_refs');
  const headSha = requiredGitObjectId(mergeRequest.sha, 'merge_request.sha');
  const diffHeadSha = requiredGitObjectId(diffRefs.head_sha, 'merge_request.diff_refs.head_sha');
  if (headSha !== diffHeadSha) invalidResponse('GitLab merge request head SHA and diff head SHA are inconsistent');

  const rawState = nonEmptyString(mergeRequest.state, 'merge_request.state');
  const state = rawState === 'opened' ? 'open' : rawState === 'merged' ? 'merged' : rawState === 'closed' || rawState === 'locked' ? 'closed' : null;
  if (!state) invalidResponse('GitLab merge request has an unsupported state');

  return {
    title: nonEmptyString(mergeRequest.title, 'merge_request.title'),
    url: requiredHttpUrl(mergeRequest.web_url, 'merge_request.web_url'),
    headSha,
    baseSha: requiredGitObjectId(diffRefs.base_sha, 'merge_request.diff_refs.base_sha'),
    startSha: requiredGitObjectId(diffRefs.start_sha, 'merge_request.diff_refs.start_sha'),
    sourceBranch: nonEmptyString(mergeRequest.source_branch, 'merge_request.source_branch'),
    targetBranch: nonEmptyString(mergeRequest.target_branch, 'merge_request.target_branch'),
    targetProjectId,
    state,
    mergedAt: nullableString(mergeRequest.merged_at, 'merge_request.merged_at'),
    mergeCommitSha: nullableGitObjectId(mergeRequest.merge_commit_sha, 'merge_request.merge_commit_sha'),
    changesCount: mergeRequest.changes_count === undefined || mergeRequest.changes_count === null ? null : nonEmptyString(mergeRequest.changes_count, 'merge_request.changes_count'),
    author: optionalString(gitLabObjectSchema.safeParse(mergeRequest.author).data?.username),
    draft: mergeRequest.draft === true || mergeRequest.work_in_progress === true,
    createdAt: optionalString(mergeRequest.created_at),
    closedAt: optionalString(mergeRequest.closed_at),
  };
}

function mergeRequestSummary(number: number, mergeRequest: GitLabMergeRequest): CodePullSummary {
  return {
    number, url: mergeRequest.url, title: mergeRequest.title, author: mergeRequest.author, draft: mergeRequest.draft,
    headSha: mergeRequest.headSha, headBranch: mergeRequest.sourceBranch, targetBranch: mergeRequest.targetBranch,
    state: mergeRequest.state, openedAt: mergeRequest.createdAt, mergedAt: mergeRequest.mergedAt,
    closedAt: mergeRequest.closedAt, mergeCommitSha: mergeRequest.mergeCommitSha,
  };
}

function sameMergeRequest(first: GitLabMergeRequest, current: GitLabMergeRequest): boolean {
  return first.headSha === current.headSha
    && first.baseSha === current.baseSha
    && first.startSha === current.startSha
    && first.sourceBranch === current.sourceBranch
    && first.targetBranch === current.targetBranch
    && first.targetProjectId === current.targetProjectId
    && first.state === current.state
    && first.mergedAt === current.mergedAt
    && first.mergeCommitSha === current.mergeCommitSha;
}

function matchingVersion(value: unknown, mergeRequest: GitLabMergeRequest): JsonRecord | null {
  const parsed = gitLabObjectSchema.safeParse(value);
  if (!parsed.success) return null;
  return parsed.data.head_commit_sha === mergeRequest.headSha
    && parsed.data.base_commit_sha === mergeRequest.baseSha
    && parsed.data.start_commit_sha === mergeRequest.startSha ? parsed.data : null;
}

function parseDiffFile(value: unknown, limitations: string[]): CodeFileEvidence {
  const diff = parseGitLabObject(value, 'merge request diff');
  const oldPath = nonEmptyString(diff.old_path, 'diff.old_path');
  const newPath = nonEmptyString(diff.new_path, 'diff.new_path');
  const newFile = diff.new_file === true;
  const deletedFile = diff.deleted_file === true;
  const renamedFile = diff.renamed_file === true;
  const collapsed = diff.collapsed;
  const tooLarge = diff.too_large;
  const patch = typeof diff.diff === 'string' ? diff.diff : null;
  let complete = true;

  if (typeof collapsed !== 'boolean' || typeof tooLarge !== 'boolean') {
    complete = false;
    addLimitation(limitations, cite('GitLab diff response omits collapsed or too_large completeness flags', gitLabDocumentation.diffs));
  }
  if (collapsed === true) {
    complete = false;
    addLimitation(limitations, cite('GitLab returned a collapsed file diff', gitLabDocumentation.diffs));
  }
  if (tooLarge === true) {
    complete = false;
    addLimitation(limitations, cite('GitLab marked a file diff too_large', gitLabDocumentation.diffs));
  }
  if (patch === null) {
    complete = false;
    addLimitation(limitations, cite('GitLab did not return a file patch', gitLabDocumentation.diffs));
  }

  return {
    path: newPath,
    previousPath: oldPath === newPath ? null : oldPath,
    status: newFile ? 'added' : deletedFile ? 'deleted' : renamedFile ? 'renamed' : 'modified',
    additions: null,
    deletions: null,
    patch: complete ? patch : null,
    complete,
  };
}

function exactDiffFileCount(value: unknown, field: string, limitations: string[]): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    addLimitation(limitations, cite(`GitLab ${field} is not an exact non-negative file count`, gitLabDocumentation.diffVersions));
    return null;
  }
  return Number(value);
}

async function readFiles(
  http: CodeHttp,
  base: URL,
  repository: GitLabRepository,
  number: number,
  mergeRequest: GitLabMergeRequest,
): Promise<{ files: CodeFileEvidence[]; complete: boolean; limitations: string[] }> {
  const root = `projects/${repository.projectPath}/merge_requests/${number}`;
  const limitations: string[] = [];
  const versions = await http.json<unknown>(`${root}/versions`);
  if (!Array.isArray(versions.data)) invalidResponse('GitLab merge request versions endpoint did not return an array');
  let selectedVersion: JsonRecord | null = null;
  let selectedVersionId = 0;
  for (const candidate of versions.data) {
    const matching = matchingVersion(candidate, mergeRequest);
    if (!matching) continue;
    const candidateId = positiveInteger(matching.id, 'merge_request.diff_version.id');
    if (candidateId > selectedVersionId) {
      selectedVersion = matching;
      selectedVersionId = candidateId;
    }
  }
  if (!selectedVersion) {
    addLimitation(limitations, cite('GitLab has no diff version matching the captured merge request references', gitLabDocumentation.diffVersions));
    return { files: [], complete: false, limitations };
  }
  const versionId = positiveInteger(selectedVersion.id, 'merge_request.diff_version.id');
  const versionResponse = await http.json<unknown>(`${root}/versions/${versionId}`);
  const version = matchingVersion(versionResponse.data, mergeRequest);
  if (!version) {
    addLimitation(limitations, cite('GitLab returned a different merge request diff version', gitLabDocumentation.diffVersions));
    return { files: [], complete: false, limitations };
  }
  if (positiveInteger(version.id, 'merge_request.diff_version.id') !== versionId) {
    addLimitation(limitations, cite('GitLab returned a different merge request diff version ID', gitLabDocumentation.diffVersions));
    return { files: [], complete: false, limitations };
  }
  const versionFilesReported = Array.isArray(version.diffs);
  if (!versionFilesReported) {
    addLimitation(limitations, cite('GitLab diff version did not provide its file collection', gitLabDocumentation.diffVersions));
  }
  const versionState = optionalString(version.state);
  if (versionState !== 'collected') {
    addLimitation(limitations, cite(`GitLab diff version is ${versionState ?? 'missing a state'}`, gitLabDocumentation.diffVersions));
  }

  const pages = await readPaginated<unknown>(http, base, `${root}/diffs?page=1&per_page=${PAGE_SIZE}`, MAX_FILES, 'merge request diffs');
  for (const limitation of pages.limitations) addLimitation(limitations, limitation);
  const files: CodeFileEvidence[] = [];
  const fileKeys = new Set<string>();
  let duplicateFiles = false;
  for (const rawFile of pages.items) {
    const file = parseDiffFile(rawFile, limitations);
    const key = `${file.previousPath ?? ''}\u0000${file.path}`;
    if (fileKeys.has(key)) {
      duplicateFiles = true;
      continue;
    }
    fileKeys.add(key);
    files.push(file);
  }

  let countsComplete = versionFilesReported && !duplicateFiles;
  if (duplicateFiles) {
    addLimitation(limitations, cite('GitLab diff pagination returned duplicate file entries', gitLabDocumentation.diffs));
  }
  const mergeCount = mergeRequest.changesCount === '1000+'
    ? null
    : exactDiffFileCount(mergeRequest.changesCount, 'changes_count', limitations);
  const realSize = exactDiffFileCount(version.real_size, 'diff version real_size', limitations);
  if (mergeRequest.changesCount === '1000+') {
    countsComplete = false;
    addLimitation(limitations, cite('GitLab capped changes_count at 1000+', gitLabDocumentation.diffs));
  } else if (mergeRequest.changesCount !== null && mergeCount === null) {
    countsComplete = false;
  }
  if (version.real_size !== undefined && version.real_size !== null && realSize === null) countsComplete = false;

  const expectedCounts = [mergeCount, realSize].filter((count): count is number => count !== null);
  if (expectedCounts.length === 0) {
    countsComplete = false;
    addLimitation(limitations, cite('GitLab did not provide an exact changes_count or diff-version real_size', gitLabDocumentation.diffVersions));
  } else {
    if (expectedCounts.some(count => count !== expectedCounts[0])) {
      countsComplete = false;
      addLimitation(limitations, cite('GitLab changes_count and diff-version real_size disagree', gitLabDocumentation.diffVersions));
    }
    if (expectedCounts.some(count => count !== files.length)) {
      countsComplete = false;
      addLimitation(limitations, cite(`GitLab enumerated ${files.length} unique diff files but reported ${expectedCounts.join(' and ')}`, gitLabDocumentation.diffs));
    }
  }

  return {
    files,
    complete: versionState === 'collected' && pages.complete && countsComplete && files.every(file => file.complete),
    limitations,
  };
}

function pipelineState(value: unknown): CodeCheckEvidence['state'] {
  if (value === 'success') return 'success';
  if (value === 'failed' || value === 'canceled' || value === 'canceling' || value === 'skipped') return 'failure';
  if (value === 'created' || value === 'waiting_for_resource' || value === 'preparing' || value === 'waiting_for_callback'
    || value === 'pending' || value === 'running' || value === 'manual' || value === 'scheduled' || value === 'blocked') return 'pending';
  return 'unknown';
}

function validUpdatedAt(value: unknown): { value: string; time: number } | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? { value, time } : null;
}

function chooseLatestPipeline(observations: PipelineObservation[]): PipelineObservation {
  return observations.reduce((latest, candidate) => candidate.creationOrder > latest.creationOrder ? candidate : latest);
}

function unknownCheck(id: string, sha: string, publisher: string | null, url: string | null, updatedAt: string | null): CodeCheckEvidence {
  return { id, name: 'pipeline', publisher, sha, state: 'unknown', url, updatedAt };
}


async function readPipelines(
  http: CodeHttp,
  base: URL,
  repository: GitLabRepository,
  number: number,
  mergeRequest: GitLabMergeRequest,
): Promise<{ checks: CodeCheckEvidence[]; complete: boolean; limitations: string[] }> {
  const root = `projects/${repository.projectPath}/merge_requests/${number}`;
  const limitations: string[] = [];
  const pages = await readPaginated<unknown>(http, base, `${root}/pipelines?page=1&per_page=${PAGE_SIZE}`, MAX_FILES, 'merge request pipelines');
  for (const limitation of pages.limitations) addLimitation(limitations, limitation);
  let complete = pages.complete;
  const pipelineIds = new Set<number>();

  for (const listed of pages.items) {
    const parsed = gitLabObjectSchema.safeParse(listed);
    if (!parsed.success) {
      complete = false;
      addLimitation(limitations, cite('GitLab merge request pipeline list contains an invalid entry', gitLabDocumentation.pipelines));
      continue;
    }
    const pipeline = parsed.data;
    const listedSha = optionalGitObjectId(pipeline.sha);
    if (listedSha === null) {
      complete = false;
      addLimitation(limitations, cite('GitLab merge request pipeline list omits a full object-ID SHA', gitLabDocumentation.pipelines));
      continue;
    }
    if (listedSha !== mergeRequest.headSha) continue;
    const pipelineId = optionalPositiveInteger(pipeline.id);
    if (pipelineId === null) {
      complete = false;
      addLimitation(limitations, cite('GitLab merge request pipeline list has an invalid pipeline ID', gitLabDocumentation.pipelines));
      continue;
    }
    pipelineIds.add(pipelineId);
  }

  if (pipelineIds.size > MAX_PIPELINE_DETAILS) {
    addLimitation(limitations, cite('GitLab returned too many matching pipelines to verify their identity safely', gitLabDocumentation.pipelines));
    return { checks: [], complete: false, limitations };
  }

  const valid = new Map<string, PipelineObservation[]>();
  const uncertain = new Map<string, CodeCheckEvidence[]>();
  const standaloneUnknown: CodeCheckEvidence[] = [];
  const addUncertain = (publisher: string | null, check: CodeCheckEvidence) => {
    if (publisher === null) standaloneUnknown.push(check);
    else {
      const entries = uncertain.get(publisher);
      if (entries) entries.push(check);
      else uncertain.set(publisher, [check]);
    }
  };

  for (const pipelineId of pipelineIds) {
    let data: unknown;
    try {
      data = (await http.json<unknown>(`projects/${repository.projectPath}/pipelines/${pipelineId}`)).data;
    } catch (error) {
      if (error instanceof DomainError && error.code === 'CODE_PLATFORM_TIMEOUT') throw error;
      complete = false;
      addLimitation(limitations, cite(`GitLab pipeline ${pipelineId} could not be read`, gitLabDocumentation.pipelines));
      standaloneUnknown.push(unknownCheck(String(pipelineId), mergeRequest.headSha, null, null, null));
      continue;
    }
    const parsed = gitLabObjectSchema.safeParse(data);
    if (!parsed.success) {
      complete = false;
      addLimitation(limitations, cite(`GitLab pipeline ${pipelineId} did not return an object`, gitLabDocumentation.pipelines));
      standaloneUnknown.push(unknownCheck(String(pipelineId), mergeRequest.headSha, null, null, null));
      continue;
    }
    const pipeline = parsed.data;

    const numericPipelineId = optionalPositiveInteger(pipeline.id);
    const id = String(pipelineId);
    const source = optionalString(pipeline.source);
    const publisher = source === null ? null : `project:${repository.projectId}:${source}`;
    const rawUrl = optionalString(pipeline.web_url);
    const url = optionalHttpUrl(pipeline.web_url);
    if (rawUrl !== null && url === null) {
      complete = false;
      addLimitation(limitations, cite(`GitLab pipeline ${id} returned a non-HTTP(S) URL`, gitLabDocumentation.pipelines));
    }
    const updatedAt = validUpdatedAt(pipeline.updated_at);
    const candidate = unknownCheck(id, mergeRequest.headSha, publisher, url, updatedAt?.value ?? null);
    if (numericPipelineId !== pipelineId) {
      complete = false;
      addLimitation(limitations, cite(`GitLab pipeline detail ID does not match requested pipeline ${pipelineId}`, gitLabDocumentation.pipelines));
      addUncertain(publisher, candidate);
      continue;
    }
    const detailProjectId = optionalPositiveInteger(pipeline.project_id);
    const rawDetailSha = optionalString(pipeline.sha);
    const detailSha = optionalGitObjectId(pipeline.sha);
    const ref = optionalString(pipeline.ref);
    if (rawDetailSha !== null && detailSha === null) {
      complete = false;
      addLimitation(limitations, cite(`GitLab pipeline ${id} has an invalid object-ID SHA`, gitLabDocumentation.pipelines));
      addUncertain(publisher, candidate);
      continue;
    }

    if (source === null || publisher === null) {
      complete = false;
      addLimitation(limitations, cite(`GitLab pipeline ${id} omits its source`, gitLabDocumentation.pipelines));
      addUncertain(null, candidate);
      continue;
    }
    if (detailProjectId !== mergeRequest.targetProjectId || detailProjectId !== repository.projectId) {
      complete = false;
      addLimitation(limitations, cite(`GitLab pipeline ${id} does not identify the target project`, gitLabDocumentation.pipelines));
      addUncertain(publisher, candidate);
      continue;
    }
    if (detailSha !== mergeRequest.headSha) {
      complete = false;
      addLimitation(limitations, cite(`GitLab pipeline ${id} does not match the captured head SHA`, gitLabDocumentation.pipelines));
      addUncertain(publisher, candidate);
      continue;
    }
    if (source !== 'merge_request_event') {
      complete = false;
      addLimitation(limitations, cite(`GitLab pipeline ${id} is not a merge request pipeline`, gitLabDocumentation.pipelines));
      addUncertain(publisher, candidate);
      continue;
    }
    if (ref !== `refs/merge-requests/${number}/head`) {
      complete = false;
      addLimitation(limitations, cite(`GitLab pipeline ${id} is not the detached merge request head pipeline`, gitLabDocumentation.pipelines));
      addUncertain(publisher, candidate);
      continue;
    }
    if (!updatedAt) {
      complete = false;
      addLimitation(limitations, cite(`GitLab pipeline ${id} omits a usable update time`, gitLabDocumentation.pipelines));
      addUncertain(publisher, candidate);
      continue;
    }
    const entries = valid.get(publisher);
    const check: CodeCheckEvidence = { ...candidate, state: pipelineState(pipeline.status) };
    const observation = { check, creationOrder: pipelineId };
    if (entries) entries.push(observation);
    else valid.set(publisher, [observation]);
  }

  const checks = [...standaloneUnknown];
  const publishers = new Set([...valid.keys(), ...uncertain.keys()]);
  for (const publisher of publishers) {
    const uncertainEntries = uncertain.get(publisher);
    const validEntries = valid.get(publisher);
    if (uncertainEntries?.length) {
      checks.push(validEntries?.length
        ? { ...chooseLatestPipeline(validEntries).check, state: 'unknown' }
        : uncertainEntries[0]);
    } else if (validEntries?.length) {
      checks.push(chooseLatestPipeline(validEntries).check);
    }
  }
  return { checks, complete, limitations };
}

function parseApprovalReviews(value: unknown, mergeRequest: GitLabMergeRequest, limitations: string[]): CodeExternalReview[] | null {
  const approvals = gitLabObjectSchema.safeParse(value);
  if (!approvals.success || !Array.isArray(approvals.data.approved_by)) {
    addLimitation(limitations, cite('GitLab approval evidence did not include approved_by', gitLabDocumentation.approvals));
    return null;
  }
  const reviews: CodeExternalReview[] = [];
  approvals.data.approved_by.forEach((approval, index) => {
    const approvalRecord = gitLabObjectSchema.safeParse(approval);
    if (!approvalRecord.success) {
      addLimitation(limitations, cite('GitLab approval evidence contains an invalid approver', gitLabDocumentation.approvals));
      return;
    }
    const user = gitLabObjectSchema.safeParse(approvalRecord.data.user);
    if (!user.success) {
      addLimitation(limitations, cite('GitLab approval evidence contains an invalid approver', gitLabDocumentation.approvals));
      return;
    }
    const userId = optionalPositiveInteger(user.data.id);
    const author = optionalString(user.data.username) ?? optionalString(user.data.name);
    const submittedAt = approvalRecord.data.approved_at === null || approvalRecord.data.approved_at === undefined
      ? null
      : optionalString(approvalRecord.data.approved_at);
    if (userId === null || author === null) {
      addLimitation(limitations, cite('GitLab approval evidence omits an approver identity', gitLabDocumentation.approvals));
      return;
    }
    reviews.push({
      id: `gitlab-approval:${userId}:${index}`,
      author,
      sha: null,
      state: 'approved',
      submittedAt,
      url: mergeRequest.url,
      stale: true,
    });
  });
  return reviews;
}

async function readReviews(
  http: CodeHttp,
  root: string,
  mergeRequest: GitLabMergeRequest,
): Promise<{ reviews: CodeExternalReview[]; complete: boolean; limitations: string[] }> {
  const limitations: string[] = [];
  let reviews: CodeExternalReview[] = [];
  try {
    const approvals = await http.json<unknown>(`${root}/approvals`);
    reviews = parseApprovalReviews(approvals.data, mergeRequest, limitations) ?? [];
  } catch (error) {
    if (error instanceof DomainError && error.code === 'CODE_PLATFORM_TIMEOUT') throw error;
    addLimitation(limitations, cite('GitLab approval evidence is unavailable to this credential or edition', gitLabDocumentation.approvals));
    return { reviews, complete: false, limitations };
  }

  try {
    const details = await http.json<unknown>(`${root}/approval_state`);
    const approvalState = gitLabObjectSchema.safeParse(details.data);
    if (!approvalState.success || !Array.isArray(approvalState.data.rules)) {
      addLimitation(limitations, cite('GitLab approval-rule evidence is unavailable for this merge request', gitLabDocumentation.approvals));
    }
  } catch (error) {
    if (error instanceof DomainError && error.code === 'CODE_PLATFORM_TIMEOUT') throw error;
    addLimitation(limitations, cite('GitLab approval-rule evidence is unavailable to this credential or edition', gitLabDocumentation.approvals));
  }

  addLimitation(limitations, cite('GitLab approval responses do not bind approvals to the captured head SHA', gitLabDocumentation.approvals));
  return { reviews, complete: false, limitations };
}

export const gitlabCodePlatform: CodePlatformPlugin = {
  descriptor: {
    id: 'gitlab',
    name: 'GitLab',
    contractVersion: 1,
    capabilities: { pullRequests: true, diffs: true, checks: ['pipeline'], externalReviews: true },
  },

  listRepositories(access, search) {
    const query = search.trim() ? `&search=${encodeURIComponent(search.trim())}&search_namespaces=true` : '';
    return readRepositoryPages(
      createCodeHttp(access, 'gitlab'), 100,
      page => `projects?membership=true&simple=true&archived=false&order_by=path&sort=asc&per_page=100&page=${page}${query}`,
      data => Array.isArray(data) ? data : [],
      item => listedRepository(item, 'path_with_namespace', 'web_url'),
      search,
    );
  },

  async listRecentPullNumbers(access, limit): Promise<number[]> {
    const path = `projects/${encodedProjectPath(access.repository)}/merge_requests?state=all&order_by=updated_at&sort=desc&per_page=${Math.min(Math.max(limit, 1), 20)}`;
    return listedPullNumbers((await createCodeHttp(access, 'gitlab').json<unknown>(path)).data, 'iid', limit);
  },

  async inspectRepository(access): Promise<CodeRepository> {
    const http = createCodeHttp(access, 'gitlab');
    return (await readRepository(http, encodedProjectPath(access.repository))).repository;
  },

  async readRepositoryById(access, id): Promise<CodeRepository> {
    if (!/^\d{1,20}$/.test(id)) throw new DomainError(400, 'CODE_PLATFORM_REPOSITORY_INVALID', 'GitLab 项目 id 无效');
    const project = parseGitLabObject((await createCodeHttp(access, 'gitlab').json<unknown>(`projects/${id}`)).data, 'project');
    if (String(positiveInteger(project.id, 'project.id')) !== id) {
      throw new DomainError(502, 'CODE_PLATFORM_REPOSITORY_MISMATCH', 'GitLab 返回的项目 id 与请求不一致');
    }
    return {
      id,
      name: nonEmptyString(project.path_with_namespace, 'project.path_with_namespace'),
      url: requiredHttpUrl(project.web_url, 'project.web_url'),
      defaultBranch: projectDefaultBranch(project),
    };
  },

  async readPullSummary(access, number): Promise<CodePullSummary> {
    if (!Number.isSafeInteger(number) || number <= 0) {
      throw new DomainError(400, 'CODE_PULL_NUMBER_INVALID', 'GitLab 合并请求 IID 必须为正整数');
    }
    const http = createCodeHttp(access, 'gitlab');
    const repository = await readRepository(http, encodedProjectPath(access.repository));
    const data = (await http.json<unknown>(`projects/${repository.projectPath}/merge_requests/${number}`)).data;
    return mergeRequestSummary(number, parseMergeRequest(data, number, repository.projectId));
  },

  async readPullRequest(access, number): Promise<CodeEvidenceSnapshot> {
    if (!Number.isSafeInteger(number) || number <= 0) {
      throw new DomainError(400, 'CODE_PULL_NUMBER_INVALID', 'GitLab 合并请求 IID 必须为正整数');
    }
    const http = createCodeHttp(access, 'gitlab');
    const base = apiBase(access);
    const repository = await readRepository(http, encodedProjectPath(access.repository));
    const root = `projects/${repository.projectPath}/merge_requests/${number}`;
    const first = parseMergeRequest((await http.json<unknown>(root)).data, number, repository.projectId);
    const [files, pipelines, reviews] = await Promise.all([
      readFiles(http, base, repository, number, first),
      readPipelines(http, base, repository, number, first),
      readReviews(http, root, first),
    ]);
    const current = parseMergeRequest((await http.json<unknown>(root)).data, number, repository.projectId);
    if (!sameMergeRequest(first, current)) {
      throw new DomainError(409, 'CODE_PLATFORM_PULL_CHANGED', 'GitLab 合并请求在读取证据期间发生变化，请重新核对');
    }

    const limitations: string[] = [];
    for (const limitation of [...files.limitations, ...pipelines.limitations, ...reviews.limitations]) addLimitation(limitations, limitation);
    return {
      repository: repository.repository,
      number,
      url: first.url,
      title: first.title,
      headSha: first.headSha,
      baseSha: first.baseSha,
      headBranch: first.sourceBranch,
      targetBranch: first.targetBranch,
      state: first.state,
      mergedAt: first.mergedAt,
      mergeCommitSha: first.mergeCommitSha,
      author: first.author,
      draft: first.draft,
      openedAt: first.createdAt,
      closedAt: first.closedAt,
      files: files.files,
      filesComplete: files.complete,
      checks: pipelines.checks,
      checksComplete: pipelines.complete,
      reviews: reviews.reviews,
      reviewsComplete: reviews.complete,
      limitations,
    };
  },
};
