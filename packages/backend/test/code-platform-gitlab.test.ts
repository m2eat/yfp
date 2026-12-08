import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { gitlabCodePlatform } from '../src/code-platform-gitlab.js';

type FixtureReply = { status?: number; body: unknown; headers?: Record<string, string> };
type FixtureHandler = (path: string, count: number, origin: string) => FixtureReply;

type GitLabFixture = {
  origin: string;
  requests: Array<{ path: string; privateToken: string | undefined }>;
  close(): Promise<void>;
};

const projectPath = '/gitlab/api/v4/projects/team%2Fplatform%2Fapi';
const mergeRequestPath = `${projectPath}/merge_requests/4`;
const headSha = 'a'.repeat(40);
const nextHeadSha = 'b'.repeat(40);
const baseSha = 'c'.repeat(40);
const startSha = 'd'.repeat(40);
const mergeCommitSha = 'e'.repeat(40);

const fixtures: GitLabFixture[] = [];

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map(fixture => fixture.close()));
});

function json(body: unknown, headers?: Record<string, string>): FixtureReply {
  return { body, headers };
}

function project(): Record<string, unknown> {
  return {
    id: 12,
    name: 'API',
    path_with_namespace: 'team/platform/api',
    web_url: 'https://gitlab.example.test/team/platform/api',
    default_branch: 'main',
  };
}

function mergeRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 97,
    iid: 4,
    project_id: 12,
    target_project_id: 12,
    source_project_id: 44,
    title: 'Implement provider',
    web_url: 'https://gitlab.example.test/team/platform/api/-/merge_requests/4',
    state: 'opened',
    sha: headSha,
    source_branch: 'feature/gitlab-provider',
    target_branch: 'main',
    merged_at: null,
    merge_commit_sha: null,
    changes_count: '1',
    diff_refs: { base_sha: baseSha, start_sha: startSha, head_sha: headSha },
    ...overrides,
  };
}

function version(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 31,
    base_commit_sha: baseSha,
    start_commit_sha: startSha,
    head_commit_sha: headSha,
    state: 'collected',
    real_size: '1',
    diffs: [],
    ...overrides,
  };
}

function diff(path: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    old_path: path,
    new_path: path,
    diff: '@@ -1 +1 @@\n-old\n+new',
    new_file: false,
    renamed_file: false,
    deleted_file: false,
    generated_file: false,
    collapsed: false,
    too_large: false,
    ...overrides,
  };
}

function pipeline(id: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    project_id: 12,
    sha: headSha,
    source: 'merge_request_event',
    ref: 'refs/merge-requests/4/head',
    status: 'success',
    created_at: '2026-11-02T09:00:00.000Z',
    updated_at: '2026-11-02T10:00:00.000Z',
    web_url: `https://gitlab.example.test/team/platform/api/-/pipelines/${id}`,
    ...overrides,
  };
}

async function startFixture(handler: FixtureHandler): Promise<GitLabFixture> {
  const requests: GitLabFixture['requests'] = [];
  const counts = new Map<string, number>();
  let origin = '';
  const server: Server = createServer((request, response) => {
    const path = request.url ?? '/';
    const count = (counts.get(path) ?? 0) + 1;
    counts.set(path, count);
    requests.push({ path, privateToken: request.headers['private-token'] });
    const reply = handler(path, count, origin);
    response.writeHead(reply.status ?? 200, { 'content-type': 'application/json', ...reply.headers });
    response.end(JSON.stringify(reply.body));
  });
  const started = Promise.withResolvers<void>();
  server.once('error', started.reject);
  server.listen(0, '127.0.0.1', () => {
    server.off('error', started.reject);
    started.resolve();
  });
  await started.promise;
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('GitLab fixture did not bind TCP');
  origin = `http://127.0.0.1:${address.port}`;
  const fixture: GitLabFixture = {
    origin,
    requests,
    close: () => {
      const closed = Promise.withResolvers<void>();
      server.close(error => error ? closed.reject(error) : closed.resolve());
      server.closeAllConnections();
      return closed.promise;
    },
  };
  fixtures.push(fixture);
  return fixture;
}

async function readFixture(handler: FixtureHandler) {
  const fixture = await startFixture(handler);
  const priorLoopback = process.env.CODE_PLATFORM_ALLOW_LOOPBACK;
  process.env.CODE_PLATFORM_ALLOW_LOOPBACK = 'true';
  try {
    const snapshot = await gitlabCodePlatform.readPullRequest({
      instanceUrl: `${fixture.origin}/gitlab`,
      repository: 'team/platform/api',
      token: 'fixture-token',
    }, 4);
    return { fixture, snapshot };
  } finally {
    if (priorLoopback === undefined) delete process.env.CODE_PLATFORM_ALLOW_LOOPBACK;
    else process.env.CODE_PLATFORM_ALLOW_LOOPBACK = priorLoopback;
  }
}

function standardEvidence(path: string): FixtureReply | undefined {
  if (path === projectPath) return json(project());
  if (path === mergeRequestPath) return json(mergeRequest());
  if (path === `${mergeRequestPath}/versions`) return json([{ id: 31, base_commit_sha: baseSha, start_commit_sha: startSha, head_commit_sha: headSha }]);
  if (path === `${mergeRequestPath}/versions/31`) return json(version());
  if (path === `${mergeRequestPath}/diffs?page=1&per_page=100`) return json([diff('src/service.ts')]);
  if (path === `${mergeRequestPath}/pipelines?page=1&per_page=100`) return json([]);
  if (path === `${mergeRequestPath}/approvals`) return json({ approved_by: [] });
  if (path === `${mergeRequestPath}/approval_state`) return json({ rules: [] });
  return undefined;
}

describe('GitLab code platform protocol', () => {
  it('uses a numeric project ID without namespace path rewriting', async () => {
    const fixture = await startFixture(path => {
      if (path === '/gitlab/api/v4/projects/12') return json(project());
      throw new Error(`Unexpected GitLab fixture request: ${path}`);
    });
    const priorLoopback = process.env.CODE_PLATFORM_ALLOW_LOOPBACK;
    process.env.CODE_PLATFORM_ALLOW_LOOPBACK = 'true';
    try {
      await expect(gitlabCodePlatform.inspectRepository({
        instanceUrl: `${fixture.origin}/gitlab`, repository: '12', token: 'fixture-token',
      })).resolves.toEqual({
        id: '12', name: 'API', url: 'https://gitlab.example.test/team/platform/api', defaultBranch: 'main',
      });
      expect(fixture.requests.map(request => request.path)).toEqual(['/gitlab/api/v4/projects/12']);
    } finally {
      if (priorLoopback === undefined) delete process.env.CODE_PLATFORM_ALLOW_LOOPBACK;
      else process.env.CODE_PLATFORM_ALLOW_LOOPBACK = priorLoopback;
    }
  });
  it('reads a project without a default branch, as GitLab omits it when the token cannot read the repository itself', async () => {
    const { default_branch: _omitted, ...withoutBranch } = project();
    const fixture = await startFixture(path => {
      if (path === '/gitlab/api/v4/projects/12') return json(withoutBranch);
      if (path === '/gitlab/api/v4/projects/13') return json({ ...project(), id: 13, default_branch: null });
      throw new Error(`Unexpected GitLab fixture request: ${path}`);
    });
    const priorLoopback = process.env.CODE_PLATFORM_ALLOW_LOOPBACK;
    process.env.CODE_PLATFORM_ALLOW_LOOPBACK = 'true';
    try {
      const access = { instanceUrl: `${fixture.origin}/gitlab`, token: 'fixture-token' };
      await expect(gitlabCodePlatform.inspectRepository({ ...access, repository: '12' })).resolves.toMatchObject({ id: '12', defaultBranch: null });
      await expect(gitlabCodePlatform.inspectRepository({ ...access, repository: '13' })).resolves.toMatchObject({ id: '13', defaultBranch: null });
      await expect(gitlabCodePlatform.readRepositoryById({ ...access, repository: '' }, '12')).resolves.toMatchObject({ defaultBranch: null });
    } finally {
      if (priorLoopback === undefined) delete process.env.CODE_PLATFORM_ALLOW_LOOPBACK;
      else process.env.CODE_PLATFORM_ALLOW_LOOPBACK = priorLoopback;
    }
  });

  it('rejects non-object-ID merge request references before collecting evidence', async () => {
    await expect(readFixture(path => {
      if (path === projectPath) return json(project());
      if (path === mergeRequestPath) {
        return json(mergeRequest({
          sha: 'feature/gitlab-provider',
          diff_refs: { base_sha: baseSha, start_sha: startSha, head_sha: headSha },
        }));
      }
      throw new Error(`Unexpected GitLab fixture request: ${path}`);
    })).rejects.toMatchObject({ code: 'CODE_PLATFORM_INVALID_RESPONSE' });
  });
  it('maps merged merge-request facts from GitLab response fields', async () => {
    const mergedAt = '2026-11-02T10:30:00.000Z';
    const { snapshot } = await readFixture(path => {
      if (path === mergeRequestPath) return json(mergeRequest({
        state: 'merged', merged_at: mergedAt, merge_commit_sha: mergeCommitSha,
      }));
      return standardEvidence(path) ?? (() => { throw new Error(`Unexpected GitLab fixture request: ${path}`); })();
    });

    expect(snapshot).toMatchObject({
      state: 'merged', mergedAt, mergeCommitSha, headSha, baseSha, targetBranch: 'main',
    });
  });



  it('reads a nested project and follows complete diff and pipeline pagination', async () => {
    const { fixture, snapshot } = await readFixture((path, _count, origin) => {
      if (path === projectPath) return json(project());
      if (path === mergeRequestPath) return json(mergeRequest({ changes_count: '2' }));
      if (path === `${mergeRequestPath}/versions`) {
        return json([{ id: 31, base_commit_sha: baseSha, start_commit_sha: startSha, head_commit_sha: headSha }]);
      }
      if (path === `${mergeRequestPath}/versions/31`) return json(version({ real_size: '2' }));
      if (path === `${mergeRequestPath}/diffs?page=1&per_page=100`) {
        return json([diff('src/first.ts')], {
          link: `<${origin}${mergeRequestPath}/diffs?page=2&per_page=100>; rel="next"`,
        });
      }
      if (path === `${mergeRequestPath}/diffs?page=2&per_page=100`) return json([diff('src/second.ts')]);
      if (path === `${mergeRequestPath}/pipelines?page=1&per_page=100`) {
        return json([{ id: 7, sha: headSha }], {
          link: `<${origin}${mergeRequestPath}/pipelines?page=2&per_page=100>; rel="next"`,
        });
      }
      if (path === `${mergeRequestPath}/pipelines?page=2&per_page=100`) return json([{ id: 8, sha: headSha }]);
      if (path === `${projectPath}/pipelines/7`) return json(pipeline(7, { updated_at: '2026-11-02T09:00:00.000Z' }));
      if (path === `${projectPath}/pipelines/8`) return json(pipeline(8, { updated_at: '2026-11-02T10:00:00.000Z' }));
      if (path === `${mergeRequestPath}/approvals`) {
        return json({ approved_by: [{ user: { id: 42, username: 'reviewer' }, approved_at: '2026-11-02T09:30:00.000Z' }] });
      }
      if (path === `${mergeRequestPath}/approval_state`) return json({ rules: [] });
      throw new Error(`Unexpected GitLab fixture request: ${path}`);
    });

    expect(snapshot.repository).toEqual({
      id: '12', name: 'API', url: 'https://gitlab.example.test/team/platform/api', defaultBranch: 'main',
    });
    expect(snapshot.headSha).toBe(headSha);
    expect(snapshot.baseSha).toBe(baseSha);
    expect(snapshot.targetBranch).toBe('main');
    expect(snapshot.filesComplete).toBe(true);
    expect(snapshot.files.map(file => file.path)).toEqual(['src/first.ts', 'src/second.ts']);
    expect(snapshot.checks).toEqual([expect.objectContaining({ id: '8', name: 'pipeline', publisher: 'project:12:merge_request_event', state: 'success', sha: headSha })]);
    expect(snapshot.checksComplete).toBe(true);
    expect(snapshot.reviews).toEqual([expect.objectContaining({ author: 'reviewer', state: 'approved', sha: null, stale: true })]);
    expect(snapshot.reviewsComplete).toBe(false);
    expect(fixture.requests).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: projectPath, privateToken: 'fixture-token' }),
      expect.objectContaining({ path: `${mergeRequestPath}/diffs?page=2&per_page=100` }),
      expect.objectContaining({ path: `${mergeRequestPath}/pipelines?page=2&per_page=100` }),
    ]));
  });

  it('makes GitLab diff limits explicit instead of reporting complete files', async () => {
    const { snapshot } = await readFixture((path) => {
      if (path === mergeRequestPath) return json(mergeRequest({ changes_count: '1000+' }));
      if (path === `${mergeRequestPath}/versions/31`) return json(version({ state: 'overflow' }));
      if (path === `${mergeRequestPath}/diffs?page=1&per_page=100`) {
        return json([diff('src/large.ts', { too_large: true }), diff('src/collapsed.ts', { collapsed: true })]);
      }
      return standardEvidence(path) ?? (() => { throw new Error(`Unexpected GitLab fixture request: ${path}`); })();
    });

    expect(snapshot.filesComplete).toBe(false);
    expect(snapshot.files).toEqual([
      expect.objectContaining({ path: 'src/large.ts', patch: null, complete: false }),
      expect.objectContaining({ path: 'src/collapsed.ts', patch: null, complete: false }),
    ]);
    expect(snapshot.limitations.join('\n')).toMatch(/overflow|1000\+|too_large|collapsed/i);
  });
  it('does not claim complete files when captured counts exceed a short diff page', async () => {
    const { snapshot } = await readFixture(path => {
      if (path === mergeRequestPath) return json(mergeRequest({ changes_count: '2' }));
      if (path === `${mergeRequestPath}/versions/31`) return json(version({ real_size: '2' }));
      return standardEvidence(path) ?? (() => { throw new Error(`Unexpected GitLab fixture request: ${path}`); })();
    });

    expect(snapshot.files).toEqual([expect.objectContaining({ path: 'src/service.ts' })]);
    expect(snapshot.filesComplete).toBe(false);
    expect(snapshot.limitations.join('\n')).toMatch(/count|enumerated|expected/i);
  });
  it('marks duplicate diff entries incomplete even when their unique count matches', async () => {
    const { snapshot } = await readFixture(path => {
      if (path === `${mergeRequestPath}/diffs?page=1&per_page=100`) {
        return json([diff('src/service.ts'), diff('src/service.ts')]);
      }
      return standardEvidence(path) ?? (() => { throw new Error(`Unexpected GitLab fixture request: ${path}`); })();
    });

    expect(snapshot.files).toEqual([expect.objectContaining({ path: 'src/service.ts' })]);
    expect(snapshot.filesComplete).toBe(false);
    expect(snapshot.limitations.join('\n')).toMatch(/duplicate/i);
  });


  it('marks files incomplete when no diff version matches the captured refs', async () => {
    const { fixture, snapshot } = await readFixture(path => {
      if (path === `${mergeRequestPath}/versions`) {
        return json([{ id: 30, base_commit_sha: baseSha, start_commit_sha: startSha, head_commit_sha: nextHeadSha }]);
      }
      return standardEvidence(path) ?? (() => { throw new Error(`Unexpected GitLab fixture request: ${path}`); })();
    });

    expect(snapshot.files).toEqual([]);
    expect(snapshot.filesComplete).toBe(false);
    expect(snapshot.limitations.join('\n')).toMatch(/diff version|references/i);
    expect(fixture.requests.map(request => request.path)).not.toContain(`${mergeRequestPath}/diffs?page=1&per_page=100`);
  });


  it('does not accept a mismatched SHA or a branch pipeline as merge request CI', async () => {
    const { fixture, snapshot } = await readFixture((path) => {
      if (path === `${mergeRequestPath}/pipelines?page=1&per_page=100`) {
        return json([{ id: 6, sha: nextHeadSha }, { id: 7, sha: headSha }]);
      }
      if (path === `${projectPath}/pipelines/7`) {
        return json(pipeline(7, {
          source: 'push', ref: 'feature/gitlab-provider', status: 'success', web_url: 'javascript:alert(1)',
        }));
      }
      return standardEvidence(path) ?? (() => { throw new Error(`Unexpected GitLab fixture request: ${path}`); })();
    });

    expect(snapshot.checksComplete).toBe(false);
    expect(snapshot.checks).toEqual([expect.objectContaining({
      id: '7', name: 'pipeline', state: 'unknown', publisher: 'project:12:push', sha: headSha, url: null,
    })]);
    expect(snapshot.limitations.join('\n')).toMatch(/source|pipeline/i);
    expect(fixture.requests.map(request => request.path)).not.toContain(`${projectPath}/pipelines/6`);
  });

  it('uses creation order when an older successful pipeline finishes after a newer failure', async () => {
    const { snapshot } = await readFixture((path) => {
      if (path === `${mergeRequestPath}/pipelines?page=1&per_page=100`) return json([{ id: 7, sha: headSha }, { id: 8, sha: headSha }]);
      if (path === `${projectPath}/pipelines/7`) {
        return json(pipeline(7, {
          status: 'success', created_at: '2026-11-02T09:00:00.000Z', updated_at: '2026-11-02T11:00:00.000Z',
        }));
      }
      if (path === `${projectPath}/pipelines/8`) {
        return json(pipeline(8, {
          status: 'failed', created_at: '2026-11-02T10:00:00.000Z', updated_at: '2026-11-02T10:15:00.000Z',
        }));
      }
      return standardEvidence(path) ?? (() => { throw new Error(`Unexpected GitLab fixture request: ${path}`); })();
    });

    expect(snapshot.checks).toEqual([expect.objectContaining({ id: '8', state: 'failure', publisher: 'project:12:merge_request_event' })]);
    expect(snapshot.checks).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: '7' })]));
  });

  it('marks a mismatched pipeline detail identity as unknown', async () => {
    const { snapshot } = await readFixture(path => {
      if (path === `${mergeRequestPath}/pipelines?page=1&per_page=100`) return json([{ id: 7, sha: headSha }]);
      if (path === `${projectPath}/pipelines/7`) return json(pipeline(8));
      return standardEvidence(path) ?? (() => { throw new Error(`Unexpected GitLab fixture request: ${path}`); })();
    });

    expect(snapshot.checksComplete).toBe(false);
    expect(snapshot.checks).toEqual([expect.objectContaining({
      id: '7', name: 'pipeline', publisher: 'project:12:merge_request_event', sha: headSha, state: 'unknown',
    })]);
    expect(snapshot.limitations.join('\n')).toMatch(/pipeline.*ID|identity/i);
  });
  it('does not treat a merged-result ref as the current merge-request head pipeline', async () => {
    const { snapshot } = await readFixture(path => {
      if (path === `${mergeRequestPath}/pipelines?page=1&per_page=100`) return json([{ id: 7, sha: headSha }]);
      if (path === `${projectPath}/pipelines/7`) return json(pipeline(7, { ref: 'refs/merge-requests/4/merge' }));
      return standardEvidence(path) ?? (() => { throw new Error(`Unexpected GitLab fixture request: ${path}`); })();
    });

    expect(snapshot.checksComplete).toBe(false);
    expect(snapshot.checks).toEqual([expect.objectContaining({
      id: '7', name: 'pipeline', publisher: 'project:12:merge_request_event', sha: headSha, state: 'unknown',
    })]);
    expect(snapshot.limitations.join('\n')).toMatch(/detached merge request head/i);
  });
  it('does not accept a matching SHA pipeline from another project', async () => {
    const { snapshot } = await readFixture(path => {
      if (path === `${mergeRequestPath}/pipelines?page=1&per_page=100`) return json([{ id: 7, sha: headSha }]);
      if (path === `${projectPath}/pipelines/7`) return json(pipeline(7, { project_id: 99 }));
      return standardEvidence(path) ?? (() => { throw new Error(`Unexpected GitLab fixture request: ${path}`); })();
    });

    expect(snapshot.checksComplete).toBe(false);
    expect(snapshot.checks).toEqual([expect.objectContaining({
      id: '7', name: 'pipeline', publisher: 'project:12:merge_request_event', sha: headSha, state: 'unknown',
    })]);
    expect(snapshot.limitations.join('\n')).toMatch(/target project/i);
  });



  it('keeps unavailable approval evidence explicit without failing the primary snapshot', async () => {
    const { snapshot } = await readFixture((path) => {
      if (path === `${mergeRequestPath}/approvals`) return { status: 403, body: { message: 'forbidden' } };
      return standardEvidence(path) ?? (() => { throw new Error(`Unexpected GitLab fixture request: ${path}`); })();
    });

    expect(snapshot.reviews).toEqual([]);
    expect(snapshot.reviewsComplete).toBe(false);
    expect(snapshot.limitations.join('\n')).toMatch(/approval/i);
  });

  it('rejects evidence when the merge request head changes during reads', async () => {
    const fixture = await startFixture((path, count) => {
      if (path === mergeRequestPath) {
        return json(count === 1 ? mergeRequest() : mergeRequest({
          sha: nextHeadSha,
          diff_refs: { base_sha: baseSha, start_sha: startSha, head_sha: nextHeadSha },
        }));
      }
      return standardEvidence(path) ?? (() => { throw new Error(`Unexpected GitLab fixture request: ${path}`); })();
    });
    const priorLoopback = process.env.CODE_PLATFORM_ALLOW_LOOPBACK;
    process.env.CODE_PLATFORM_ALLOW_LOOPBACK = 'true';
    try {
      await expect(gitlabCodePlatform.readPullRequest({
        instanceUrl: `${fixture.origin}/gitlab`, repository: 'team/platform/api', token: 'fixture-token',
      }, 4)).rejects.toMatchObject({ code: 'CODE_PLATFORM_PULL_CHANGED' });
    } finally {
      if (priorLoopback === undefined) delete process.env.CODE_PLATFORM_ALLOW_LOOPBACK;
      else process.env.CODE_PLATFORM_ALLOW_LOOPBACK = priorLoopback;
    }
  });
});
