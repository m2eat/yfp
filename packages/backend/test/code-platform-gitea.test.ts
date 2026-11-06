import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { giteaCodePlatform } from '../src/code-platform-gitea.js';

const HEAD = 'a'.repeat(40);
const NEXT_HEAD = 'b'.repeat(40);

type PlannedResponse = { body: unknown; headers: Record<string, string> };
type FixturePlan = {
  firstPull?: Record<string, unknown>;
  finalPull?: Record<string, unknown>;
  filePages?: PlannedResponse[];
  statusPages?: PlannedResponse[];
  reviewPages?: PlannedResponse[];
  rawDiff?: string;
};

function paged(body: unknown, page: number, pageCount: number, total: number, hasMore: boolean): PlannedResponse {
  return {
    body,
    headers: {
      'x-hasmore': String(hasMore),
      'x-page': String(page),
      'x-pagecount': String(pageCount),
      'x-perpage': '50',
      'x-total-count': String(total),
    },
  };
}

function totalOnly(body: unknown, total: number): PlannedResponse {
  return { body, headers: { 'x-total-count': String(total) } };
}

function pull(head = HEAD, targetSha = 'c'.repeat(40), mergeBase = 'd'.repeat(40)): Record<string, unknown> {
  return {
    number: 7,
    html_url: 'https://gitea.example.test/acme/widget/pulls/7',
    title: 'Fix a current failure',
    state: 'open',
    merged: false,
    merged_at: null,
    merge_commit_sha: null,
    merge_base: mergeBase,
    head: { sha: head, ref: 'feature/fix' },
    base: { sha: targetSha, ref: 'main' },
  };
}

class GiteaFixture {
  readonly requests: Array<{ url: string; authorization: string | undefined }> = [];
  private readonly server: Server;
  private port: number | null = null;
  private pullReads = 0;

  private constructor(private readonly plan: FixturePlan) {
    this.server = createServer((request, response) => this.handle(request, response));
  }

  static async start(plan: FixturePlan = {}): Promise<GiteaFixture> {
    const fixture = new GiteaFixture(plan);
    const started = Promise.withResolvers<void>();
    fixture.server.once('error', started.reject);
    fixture.server.listen(0, '127.0.0.1', () => {
      fixture.server.off('error', started.reject);
      const address = fixture.server.address();
      if (!address || typeof address === 'string') {
        started.reject(new Error('Gitea fixture did not bind TCP'));
        return;
      }
      fixture.port = address.port;
      started.resolve();
    });
    await started.promise;
    return fixture;
  }

  get instanceUrl(): string {
    if (!this.port) throw new Error('Gitea fixture is not listening');
    return `http://127.0.0.1:${this.port}`;
  }

  async close(): Promise<void> {
    const closed = Promise.withResolvers<void>();
    this.server.close(error => error ? closed.reject(error) : closed.resolve());
    await closed.promise;
  }

  private handle(request: IncomingMessage, response: ServerResponse): void {
    const url = new URL(request.url ?? '/', 'http://gitea.test');
    this.requests.push({ url: `${url.pathname}${url.search}`, authorization: request.headers.authorization });
    if (url.pathname === '/api/v1/repos/acme/widget') {
      this.respond(response, {
        body: { id: 41, full_name: 'acme/widget', html_url: 'https://gitea.example.test/acme/widget', default_branch: 'main' },
        headers: {},
      });
      return;
    }
    if (url.pathname === '/api/v1/repos/acme/widget/pulls/7') {
      this.pullReads += 1;
      this.respond(response, { body: this.pullReads === 1 ? this.plan.firstPull ?? pull() : this.plan.finalPull ?? this.plan.firstPull ?? pull(), headers: {} });
      return;
    }
    if (url.pathname === '/api/v1/repos/acme/widget/pulls/7.diff') {
      this.respondText(response, this.plan.rawDiff ?? 'diff --git a/src/first.ts b/src/first.ts\nindex 1111111..2222222 100644\n--- a/src/first.ts\n+++ b/src/first.ts\n@@ -1 +1 @@\n-old\n+new\n');
      return;
    }
    const page = Number(url.searchParams.get('page') ?? '1');
    if (url.pathname === '/api/v1/repos/acme/widget/pulls/7/files') {
      this.respond(response, this.page(this.plan.filePages, page, paged([], 1, 0, 0, false)));
      return;
    }
    if (url.pathname === `/api/v1/repos/acme/widget/commits/${HEAD}/status`) {
      this.respond(response, this.page(this.plan.statusPages, page, totalOnly({ sha: HEAD, state: 'success', total_count: 0, statuses: [] }, 0)));
      return;
    }
    if (url.pathname === '/api/v1/repos/acme/widget/pulls/7/reviews') {
      this.respond(response, this.page(this.plan.reviewPages, page, totalOnly([], 0)));
      return;
    }
    this.respond(response, { body: { message: `Unexpected ${url.pathname}${url.search}` }, headers: {}, status: 500 });
  }

  private page(pages: PlannedResponse[] | undefined, requested: number, fallback: PlannedResponse): PlannedResponse {
    return pages?.[requested - 1] ?? fallback;
  }

  private respond(response: ServerResponse, planned: PlannedResponse & { status?: number }): void {
    const body = JSON.stringify(planned.body);
    response.writeHead(planned.status ?? 200, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      ...planned.headers,
    });
    response.end(body);
  }

  private respondText(response: ServerResponse, body: string): void {
    response.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-length': Buffer.byteLength(body),
    });
    response.end(body);
  }
}

const fixtures: GiteaFixture[] = [];
let originalLoopback: string | undefined;

beforeEach(() => {
  originalLoopback = process.env.CODE_PLATFORM_ALLOW_LOOPBACK;
  process.env.CODE_PLATFORM_ALLOW_LOOPBACK = 'true';
});

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map(fixture => fixture.close()));
  if (originalLoopback === undefined) delete process.env.CODE_PLATFORM_ALLOW_LOOPBACK;
  else process.env.CODE_PLATFORM_ALLOW_LOOPBACK = originalLoopback;
});

async function snapshot(plan: FixturePlan) {
  const fixture = await GiteaFixture.start(plan);
  fixtures.push(fixture);
  const evidence = await giteaCodePlatform.readPullRequest({
    instanceUrl: fixture.instanceUrl,
    repository: 'acme/widget',
    token: 'fixture-token',
  }, 7);
  return { evidence, fixture };
}

describe('Gitea code-platform HTTP parsing', () => {
  it('validates every changed-file page, preserves the current failed status, and records unsupported per-file patches', async () => {
    const rawDiff = 'diff --git a/src/first.ts b/src/first.ts\nBinary files a/src/first.ts and b/src/first.ts differ\n';
    const { evidence, fixture } = await snapshot({
      filePages: [
        paged([{ filename: 'src/first.ts', status: 'modified', additions: 1, deletions: 0 }], 1, 2, 2, true),
        paged([{ filename: 'src/second.ts', status: 'added', additions: 3, deletions: 0 }], 2, 2, 2, false),
      ],
      statusPages: [totalOnly({ sha: HEAD, state: 'failure', total_count: 2, statuses: [
        { id: 31, context: 'verify', status: 'success', sha: HEAD, creator: { id: 99 }, updated_at: '2026-10-01T10:00:00Z' },
        { id: 32, context: 'verify', status: 'failure', sha: HEAD, creator: { id: 99 }, target_url: 'javascript:alert(1)', updated_at: '2026-10-01T10:01:00Z' },
      ] }, 2)],
      reviewPages: [totalOnly([
        { id: 1, user: { id: 10, login: 'alice' }, state: 'APPROVED', commit_id: HEAD, stale: true, dismissed: false, submitted_at: '2026-10-01T10:00:00Z' },
        { id: 2, user: { id: 11, login: 'bob' }, state: 'APPROVED', commit_id: HEAD, stale: false, dismissed: true, submitted_at: '2026-10-01T10:01:00Z' },
        { id: 3, user: { id: 12, login: 'eve' }, state: 'APPROVED', commit_id: 'main', stale: false, dismissed: false, submitted_at: '2026-10-01T10:02:00Z' },
      ], 3)],
      rawDiff,
    });

    expect(fixture.requests).toContainEqual({ url: '/api/v1/repos/acme/widget/pulls/7/files?page=1&limit=100', authorization: 'token fixture-token' });
    expect(fixture.requests).toContainEqual({ url: '/api/v1/repos/acme/widget/pulls/7/files?page=2&limit=100', authorization: 'token fixture-token' });
    expect(fixture.requests).toContainEqual({ url: `/api/v1/repos/acme/widget/commits/${HEAD}/status?page=1&limit=100`, authorization: 'token fixture-token' });
    expect(fixture.requests).toContainEqual({ url: '/api/v1/repos/acme/widget/pulls/7.diff?binary=true', authorization: 'token fixture-token' });
    expect(evidence.rawDiff).toBe(rawDiff);
    expect(evidence.baseSha).toBe('d'.repeat(40));
    expect(evidence.files).toMatchObject([
      { path: 'src/first.ts', patch: null, complete: false },
      { path: 'src/second.ts', patch: null, complete: false },
    ]);
    expect(evidence.filesComplete).toBe(false);
    expect(evidence.limitations).toContain('Gitea 变更文件响应不提供逐文件 patch；未在没有可信解析器的情况下拆分整份拉取请求 diff。');
    expect(evidence.checks).toEqual([expect.objectContaining({ id: '32', name: 'verify', publisher: 'user:99', sha: HEAD, state: 'failure', url: null })]);
    expect(evidence.checksComplete).toBe(true);
    expect(evidence.reviews).toMatchObject([
      { id: '1', state: 'approved', sha: HEAD, stale: true },
      { id: '2', state: 'dismissed', sha: HEAD, stale: false },
      { id: '3', state: 'unknown', sha: null, stale: true },
    ]);
    expect(evidence.reviewsComplete).toBe(false);
  });

  it('keeps an absent commit-status publisher explicitly unknown', async () => {
    const { evidence } = await snapshot({
      statusPages: [totalOnly({ sha: HEAD, state: 'success', total_count: 1, statuses: [
        { id: 44, context: 'verify', status: 'success', sha: HEAD, updated_at: '2026-10-01T10:00:00Z' },
      ] }, 1)],
    });

    expect(evidence.checks).toEqual([expect.objectContaining({ id: '44', publisher: null, state: 'success' })]);
    expect(evidence.checksComplete).toBe(false);
    expect(evidence.limitations).toContain('Gitea 提交状态缺少创建者身份；发布者保留为未知，不能匹配受信任发布者。');
  });

  it('keeps checks unknown when the combined status is not bound to an object ID', async () => {
    const { evidence } = await snapshot({
      statusPages: [totalOnly({ sha: 'main', state: 'success', total_count: 1, statuses: [
        { id: 55, context: 'verify', status: 'success', sha: HEAD, creator: { id: 99 } },
      ] }, 1)],
    });

    expect(evidence.checks).toEqual([]);
    expect(evidence.checksComplete).toBe(false);
    expect(evidence.limitations).toContain('无法读取 Gitea 固定 head SHA 的提交状态；检查状态未知。');
  });

  it('rejects evidence when the pull request head changes during collection', async () => {
    const fixture = await GiteaFixture.start({ firstPull: pull(HEAD), finalPull: pull(NEXT_HEAD) });
    fixtures.push(fixture);

    await expect(giteaCodePlatform.readPullRequest({
      instanceUrl: fixture.instanceUrl,
      repository: 'acme/widget',
      token: 'fixture-token',
    }, 7)).rejects.toMatchObject({ code: 'CODE_PLATFORM_PULL_CHANGED' });
  });

  it('rejects evidence when the target branch tip changes while merge_base remains fixed', async () => {
    const fixture = await GiteaFixture.start({ firstPull: pull(), finalPull: pull(HEAD, 'e'.repeat(40)) });
    fixtures.push(fixture);

    await expect(giteaCodePlatform.readPullRequest({
      instanceUrl: fixture.instanceUrl,
      repository: 'acme/widget',
      token: 'fixture-token',
    }, 7)).rejects.toMatchObject({ code: 'CODE_PLATFORM_PULL_CHANGED' });
  });

  it('rejects evidence when merge_base changes while the target branch tip remains fixed', async () => {
    const fixture = await GiteaFixture.start({ firstPull: pull(), finalPull: pull(HEAD, 'c'.repeat(40), 'e'.repeat(40)) });
    fixtures.push(fixture);

    await expect(giteaCodePlatform.readPullRequest({
      instanceUrl: fixture.instanceUrl,
      repository: 'acme/widget',
      token: 'fixture-token',
    }, 7)).rejects.toMatchObject({ code: 'CODE_PLATFORM_PULL_CHANGED' });
  });

  it('rejects a branch name where a fixed head object ID is required', async () => {
    const fixture = await GiteaFixture.start({ firstPull: { ...pull(), head: { sha: 'main', ref: 'feature/fix' } } });
    fixtures.push(fixture);

    await expect(giteaCodePlatform.readPullRequest({
      instanceUrl: fixture.instanceUrl,
      repository: 'acme/widget',
      token: 'fixture-token',
    }, 7)).rejects.toMatchObject({ code: 'CODE_PLATFORM_PULL_INVALID_RESPONSE' });
  });
});
