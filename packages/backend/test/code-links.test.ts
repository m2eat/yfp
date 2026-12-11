import { describe, expect, it } from 'vitest';
import { extractLinkUrls } from '@yfp/contracts';
import { parseCodeLink } from '../src/code-links.js';

describe('parseCodeLink', () => {
  it('reads GitHub repositories, pull requests, commits, issues and files', () => {
    const base = 'https://github.com';
    expect(parseCodeLink('https://github.com/acme/api', base, 'github')).toMatchObject({ repository: 'acme/api', kind: 'repository' });
    expect(parseCodeLink('https://github.com/acme/api.git', base, 'github')).toMatchObject({ repository: 'acme/api', kind: 'repository' });
    expect(parseCodeLink('https://github.com/acme/api/pull/42/files', base, 'github')).toMatchObject({ repository: 'acme/api', kind: 'pull', number: 42 });
    expect(parseCodeLink('https://github.com/acme/api/commit/ABCDEF1234', base, 'github')).toMatchObject({ kind: 'commit', ref: 'abcdef1234' });
    expect(parseCodeLink('https://github.com/acme/api/issues/7', base, 'github')).toMatchObject({ kind: 'issue', number: 7 });
    expect(parseCodeLink('https://github.com/acme/api/blob/main/src/app.ts', base, 'github')).toMatchObject({ kind: 'file', ref: 'main', path: 'src/app.ts' });
    expect(parseCodeLink('https://github.com/acme/api/pulls', base, 'github')).toMatchObject({ kind: 'repository' });
  });

  it('reads GitLab paths with nested groups and the /-/ separator', () => {
    const base = 'https://gitlab.example.com';
    expect(parseCodeLink('https://gitlab.example.com/platform/backend/api/-/merge_requests/12', base, 'gitlab'))
      .toMatchObject({ repository: 'platform/backend/api', kind: 'pull', number: 12 });
    expect(parseCodeLink('https://gitlab.example.com/platform/backend/api', base, 'gitlab')).toMatchObject({ repository: 'platform/backend/api', kind: 'repository' });
    expect(parseCodeLink('https://gitlab.example.com/platform/api/-/commit/0123abcd', base, 'gitlab')).toMatchObject({ kind: 'commit', ref: '0123abcd' });
    expect(parseCodeLink('https://gitlab.example.com/platform/api/merge_requests/3', base, 'gitlab')).toMatchObject({ repository: 'platform/api', kind: 'pull', number: 3 });
  });

  it('reads Gitea pulls and src paths under an instance sub path', () => {
    const base = 'https://code.example.com/gitea';
    expect(parseCodeLink('https://code.example.com/gitea/team/web/pulls/5', base, 'gitea')).toMatchObject({ repository: 'team/web', kind: 'pull', number: 5 });
    expect(parseCodeLink('https://code.example.com/gitea/team/web/src/branch/dev/README.md', base, 'gitea'))
      .toMatchObject({ kind: 'file', ref: 'dev', path: 'README.md' });
    expect(parseCodeLink('https://code.example.com/team/web/pulls/5', base, 'gitea')).toBeNull();
  });

  it('ignores addresses on other hosts or without a repository', () => {
    expect(parseCodeLink('https://gitlab.com/acme/api', 'https://github.com', 'github')).toBeNull();
    expect(parseCodeLink('https://github.com/acme', 'https://github.com', 'github')).toBeNull();
    expect(parseCodeLink('not a url', 'https://github.com', 'github')).toBeNull();
  });
});

describe('extractLinkUrls', () => {
  it('finds distinct addresses and trims trailing punctuation', () => {
    expect(extractLinkUrls('看下 https://github.com/acme/api/pull/1，还有 (https://github.com/acme/api/pull/2). 以及 https://github.com/acme/api/pull/1'))
      .toEqual(['https://github.com/acme/api/pull/1', 'https://github.com/acme/api/pull/2']);
  });
});
