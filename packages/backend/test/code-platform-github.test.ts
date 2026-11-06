import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { githubCodePlatform } from '../src/code-platform-github.js';

type GitHubRequest = { method: string; path: string; query: URLSearchParams; headers: IncomingMessage['headers'] };
type GitHubResponse = { body: unknown; headers?: Record<string, string>; status?: number };
type GitHubHandler = (request: GitHubRequest) => GitHubResponse;
type GitHubFixture = {
  access: { instanceUrl: string; repository: string; token: string };
  requests: GitHubRequest[];
  close(): Promise<void>;
};

let originalLoopback: string | undefined;
const fixtures = new Set<GitHubFixture>();
const BASE_SHA = 'b'.repeat(40);


beforeEach(() => {
  originalLoopback = process.env.CODE_PLATFORM_ALLOW_LOOPBACK;
  process.env.CODE_PLATFORM_ALLOW_LOOPBACK = 'true';
});

afterEach(async () => {
  await Promise.all([...fixtures].map(fixture => fixture.close()));
  fixtures.clear();
  if (originalLoopback === undefined) delete process.env.CODE_PLATFORM_ALLOW_LOOPBACK;
  else process.env.CODE_PLATFORM_ALLOW_LOOPBACK = originalLoopback;
});

describe('GitHub code platform plugin', () => {
  it('reads all evidence pages, retains publisher identities, and marks partial diff and stale reviews', async () => {
    const headSha = 'a'.repeat(40);
    const oldHeadSha = 'c'.repeat(40);
    const fixture = await startGitHubFixture(request => {
      const page = request.query.get('page');
      switch (request.path) {
        case '/api/v3/repos/Acme/Widget':
          return { body: repository() };
        case '/api/v3/repos/Acme/Widget/pulls/7':
          return { body: pullRequest(7, headSha, 3) };
        case '/api/v3/repos/Acme/Widget/pulls/7/files':
          return page === '2'
            ? { body: [
              file('src/binary.dat', null),
              file('src/truncated.ts', '@@ -1,2 +1,2 @@\n-old\n+new', 2, 2),
            ] }
            : pageResponse(request, [file('src/index.ts', '@@ -1 +1 @@\n-old\n+new')]);
        case '/api/v3/repos/Acme/Widget/pulls/7/reviews':
          return { body: [
            review(71, 'APPROVED', oldHeadSha),
            review(72, 'DISMISSED', headSha, 'javascript:alert(1)'),
          ] };
        case `/api/v3/repos/Acme/Widget/commits/${headSha}/status`:
          return { body: { sha: headSha } };
        case `/api/v3/repos/Acme/Widget/commits/${headSha}/statuses`:
          return page === '2'
            ? { body: [status(13, 'lint', 'failure', '2026-10-01T00:02:00Z', 11)] }
            : pageResponse(request, [
              status(11, 'lint', 'success', '2026-10-01T00:01:00Z', 11),
              status(12, 'lint', 'success', '2026-10-01T00:01:30Z', 12),
              status(14, 'unattributed-status', 'success', '2026-10-01T00:01:40Z', null, 'javascript:alert(1)'),
            ]);
        case `/api/v3/repos/Acme/Widget/commits/${headSha}/check-runs`:
          return page === '2'
            ? { body: { check_runs: [
              checkRun(24, 'retry', headSha, 'failure', 42, '2026-10-01T00:04:00Z'),
              checkRun(27, 'attempt-order', headSha, 'failure', 42, '2026-10-01T00:02:00Z', '2026-10-01T00:03:00Z'),
            ] } }
            : pageResponse(request, { check_runs: [
              checkRun(21, 'build', headSha, 'success', 42, '2026-10-01T00:01:00Z'),
              checkRun(22, 'build', headSha, 'success', 43, '2026-10-01T00:01:00Z'),
              checkRun(23, 'retry', headSha, 'success', 42, '2026-10-01T00:03:00Z'),
              checkRun(25, 'unattributed-check', headSha, 'success', null, '2026-10-01T00:01:00Z'),
              checkRun(26, 'attempt-order', headSha, 'success', 42, '2026-10-01T00:01:00Z', '2026-10-01T00:06:00Z'),
            ] });
        default:
          return { status: 404, body: { message: `unexpected ${request.path}` } };
      }
    });

    const inspected = await githubCodePlatform.inspectRepository(fixture.access);
    const snapshot = await githubCodePlatform.readPullRequest(fixture.access, 7);

    expect(inspected).toEqual({
      id: '99',
      name: 'Acme/Widget',
      url: 'https://github.example.test/Acme/Widget',
      defaultBranch: 'main',
    });
    expect(snapshot.files).toEqual([
      expect.objectContaining({ path: 'src/index.ts', complete: true }),
      expect.objectContaining({ path: 'src/binary.dat', patch: null, complete: false }),
      expect.objectContaining({ path: 'src/truncated.ts', complete: false }),
    ]);
    expect(snapshot.filesComplete).toBe(false);
    expect(snapshot.limitations).toContain('GitHub 补丁缺失或与声明的增删行数不一致，2 个变更文件的差异覆盖不完整');
    expect(snapshot.reviews).toEqual([
      expect.objectContaining({ id: 'github:review:71', sha: oldHeadSha, state: 'approved', stale: true }),
      expect.objectContaining({ id: 'github:review:72', sha: headSha, state: 'dismissed', stale: true, url: null }),
    ]);
    expect(snapshot.reviewsComplete).toBe(true);
    expect(snapshot.checksComplete).toBe(true);
    expect(snapshot.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'github:status:13', name: 'lint', publisher: 'user:11', state: 'failure' }),
      expect.objectContaining({ id: 'github:status:12', name: 'lint', publisher: 'user:12', state: 'success' }),
      expect.objectContaining({ id: 'github:check-run:21', name: 'build', publisher: 'app:42', state: 'success' }),
      expect.objectContaining({ id: 'github:check-run:22', name: 'build', publisher: 'app:43', state: 'success' }),
      expect.objectContaining({ id: 'github:check-run:24', name: 'retry', publisher: 'app:42', state: 'failure' }),
      expect.objectContaining({ id: 'github:check-run:27', name: 'attempt-order', publisher: 'app:42', state: 'failure' }),
      expect.objectContaining({ id: 'github:status:14', name: 'unattributed-status', publisher: null, state: 'unknown', url: null }),
      expect.objectContaining({ id: 'github:check-run:25', name: 'unattributed-check', publisher: null, state: 'unknown' }),
    ]));
    expect(fixture.requests.filter(request => request.path.endsWith('/files')).map(request => request.query.get('page'))).toEqual(['1', '2']);
    expect(fixture.requests.filter(request => request.path.endsWith('/statuses')).map(request => request.query.get('page'))).toEqual(['1', '2']);
    expect(fixture.requests.filter(request => request.path.endsWith('/check-runs')).map(request => request.query.get('page'))).toEqual(['1', '2']);
    expect(fixture.requests.every(request => request.headers.authorization === 'Bearer github-test-token')).toBe(true);
  });

  it('rejects a pull request whose head changes while evidence is being read', async () => {
    const beforeHeadSha = 'd'.repeat(40);
    const afterHeadSha = 'e'.repeat(40);
    let pullReads = 0;
    const fixture = await startGitHubFixture(request => {
      const currentHead = pullReads === 0 ? beforeHeadSha : afterHeadSha;
      switch (request.path) {
        case '/api/v3/repos/Acme/Widget':
          return { body: repository() };
        case '/api/v3/repos/Acme/Widget/pulls/8':
          pullReads += 1;
          return { body: pullRequest(8, currentHead) };
        case '/api/v3/repos/Acme/Widget/pulls/8/files':
        case '/api/v3/repos/Acme/Widget/pulls/8/reviews':
          return { body: [] };
        case `/api/v3/repos/Acme/Widget/commits/${beforeHeadSha}/status`:
          return { body: { sha: beforeHeadSha } };
        case `/api/v3/repos/Acme/Widget/commits/${beforeHeadSha}/statuses`:
          return { body: [] };
        case `/api/v3/repos/Acme/Widget/commits/${beforeHeadSha}/check-runs`:
          return { body: { check_runs: [] } };
        default:
          return { status: 404, body: { message: `unexpected ${request.path}` } };
      }
    });

    await expect(githubCodePlatform.readPullRequest(fixture.access, 8)).rejects.toMatchObject({
      code: 'CODE_PLATFORM_PULL_CHANGED',
      status: 409,
    });
    expect(pullReads).toBe(2);
  });
  it('rejects a pull request with a mutable branch in a SHA field', async () => {
    const fixture = await startGitHubFixture(request => {
      if (request.path === '/api/v3/repos/Acme/Widget') return { body: repository() };
      if (request.path === '/api/v3/repos/Acme/Widget/pulls/9') return { body: pullRequest(9, 'main') };
      return { status: 404, body: { message: `unexpected ${request.path}` } };
    });

    await expect(githubCodePlatform.readPullRequest(fixture.access, 9)).rejects.toMatchObject({
      code: 'CODE_PLATFORM_INVALID_RESPONSE',
      status: 502,
    });
  });

  it('marks an unpaginated short file list incomplete against GitHub changed_files', async () => {
    const headSha = 'f'.repeat(40);
    const fixture = await startGitHubFixture(request => {
      switch (request.path) {
        case '/api/v3/repos/Acme/Widget':
          return { body: repository() };
        case '/api/v3/repos/Acme/Widget/pulls/10':
          return { body: pullRequest(10, headSha, 2) };
        case '/api/v3/repos/Acme/Widget/pulls/10/files':
          return { body: [file('src/only-file.ts', '@@ -1 +1 @@\n-old\n+new')] };
        case '/api/v3/repos/Acme/Widget/pulls/10/reviews':
          return { body: [] };
        case `/api/v3/repos/Acme/Widget/commits/${headSha}/status`:
          return { body: { sha: headSha } };
        case `/api/v3/repos/Acme/Widget/commits/${headSha}/statuses`:
          return { body: [] };
        case `/api/v3/repos/Acme/Widget/commits/${headSha}/check-runs`:
          return { body: { check_runs: [] } };
        default:
          return { status: 404, body: { message: `unexpected ${request.path}` } };
      }
    });

    const snapshot = await githubCodePlatform.readPullRequest(fixture.access, 10);

    expect(snapshot.filesComplete).toBe(false);
    expect(snapshot.limitations).toContain('GitHub 拉取请求声明 2 个变更文件，但只读取到 1 个唯一文件，差异覆盖不完整');
  });

});

async function startGitHubFixture(handler: GitHubHandler): Promise<GitHubFixture> {
  const requests: GitHubRequest[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://github-fixture.invalid');
    const received = { method: request.method ?? 'GET', path: url.pathname, query: url.searchParams, headers: request.headers };
    requests.push(received);
    respond(response, handler(received));
  });
  const address = await listen(server);
  const fixture: GitHubFixture = {
    access: { instanceUrl: `http://127.0.0.1:${address.port}`, repository: 'Acme/Widget', token: 'github-test-token' },
    requests,
    async close() {
      await close(server);
    },
  };
  fixtures.add(fixture);
  return fixture;
}

function respond(response: ServerResponse, planned: GitHubResponse): void {
  const encoded = Buffer.from(JSON.stringify(planned.body), 'utf8');
  response.writeHead(planned.status ?? 200, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': encoded.byteLength,
    ...planned.headers,
  });
  response.end(encoded);
}

function pageResponse(request: GitHubRequest, body: unknown): GitHubResponse {
  const page = request.query.get('page');
  if (page !== '1') return { body };
  return {
    body,
    headers: { link: `<http://${request.headers.host}${request.path}?per_page=100&page=2>; rel="next"` },
  };
}

function repository() {
  return { id: 99, full_name: 'Acme/Widget', html_url: 'https://github.example.test/Acme/Widget', default_branch: 'main' };
}

function pullRequest(number: number, headSha: string, changedFiles = 0) {
  return {
    number,
    html_url: `https://github.example.test/Acme/Widget/pull/${number}`,
    title: `Pull ${number}`,
    state: 'open',
    merged: false,
    merged_at: null,
    merge_commit_sha: null,
    changed_files: changedFiles,
    head: { sha: headSha, ref: 'feature' },
    base: { sha: BASE_SHA, ref: 'main' },
  };
}

function file(filename: string, patch: string | null, additions = 1, deletions = 1) {
  return { filename, status: 'modified', additions, deletions, patch, previous_filename: null };
}

function review(id: number, state: string, commitId: string, htmlUrl = `https://github.example.test/reviews/${id}`) {
  return {
    id,
    user: { login: `reviewer-${id}` },
    state,
    commit_id: commitId,
    submitted_at: '2026-10-01T00:00:00Z',
    html_url: htmlUrl,
  };
}

function status(id: number, context: string, state: string, updatedAt: string, creatorId: number | null, targetUrl = `https://ci.example.test/status/${id}`) {
  return {
    id,
    context,
    state,
    target_url: targetUrl,
    updated_at: updatedAt,
    creator: creatorId === null ? null : { id: creatorId },
  };
}

function checkRun(
  id: number,
  name: string,
  headSha: string,
  conclusion: string,
  appId: number | null,
  startedAt: string,
  completedAt = startedAt,
) {
  return {
    id,
    name,
    head_sha: headSha,
    status: 'completed',
    conclusion,
    started_at: startedAt,
    completed_at: completedAt,
    details_url: `https://ci.example.test/checks/${id}`,
    html_url: `https://github.example.test/checks/${id}`,
    app: appId === null ? null : { id: appId },
  };
}

function listen(server: Server): Promise<{ port: number }> {
  const started = Promise.withResolvers<{ port: number }>();
  server.once('error', started.reject);
  server.listen(0, '127.0.0.1', () => {
    server.off('error', started.reject);
    const address = server.address();
    if (!address || typeof address === 'string') {
      started.reject(new Error('GitHub fixture did not bind a TCP port'));
      return;
    }
    started.resolve({ port: address.port });
  });
  return started.promise;
}

function close(server: Server): Promise<void> {
  const closed = Promise.withResolvers<void>();
  server.close(error => error ? closed.reject(error) : closed.resolve());
  return closed.promise;
}
