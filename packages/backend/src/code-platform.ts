import type { CodeEvidenceSnapshot, CodePlatformDescriptor, CodePlatformId, CodePullSummary, CodeRepository, CodeRepositoryPage } from '@yfp/contracts';
import { DomainError } from './errors.js';
import { githubCodePlatform } from './code-platform-github.js';
import { gitlabCodePlatform } from './code-platform-gitlab.js';
import { giteaCodePlatform } from './code-platform-gitea.js';

export type CodePlatformAccess = { instanceUrl: string; repository: string; token: string; signal?: AbortSignal };
export type CodePlatformPlugin = {
  descriptor: CodePlatformDescriptor;
  inspectRepository(access: CodePlatformAccess): Promise<CodeRepository>;
  /** The repository with this platform id under its current name; `access.repository` is ignored. */
  readRepositoryById(access: CodePlatformAccess, id: string): Promise<CodeRepository>;
  readPullRequest(access: CodePlatformAccess, number: number): Promise<CodeEvidenceSnapshot>;
  /** One read of the PR's own facts, for PRs no work item links. */
  readPullSummary(access: CodePlatformAccess, number: number): Promise<CodePullSummary>;
  /** Repositories the token can read, filtered by name; `access.repository` is ignored. */
  listRepositories(access: CodePlatformAccess, search: string): Promise<CodeRepositoryPage>;
  /** Numbers of the repository's most recently updated PRs (merge request IIDs on GitLab), in any state. */
  listRecentPullNumbers(access: CodePlatformAccess, limit: number): Promise<number[]>;
};

const plugins = new Map<CodePlatformId, CodePlatformPlugin>();
for (const plugin of [githubCodePlatform, gitlabCodePlatform, giteaCodePlatform]) {
  if (plugin.descriptor.contractVersion !== 1 || plugins.has(plugin.descriptor.id)) {
    throw new Error('Invalid or duplicate code platform plugin');
  }
  plugins.set(plugin.descriptor.id, plugin);
}

export function getCodePlatform(id: CodePlatformId): CodePlatformPlugin {
  const plugin = plugins.get(id);
  if (!plugin) throw new DomainError(409, 'CODE_PLATFORM_UNAVAILABLE', '此代码平台插件未部署');
  return plugin;
}

export function listCodePlatforms(): CodePlatformDescriptor[] {
  return [...plugins.values()].map(plugin => ({
    ...plugin.descriptor, capabilities: { ...plugin.descriptor.capabilities, checks: [...plugin.descriptor.capabilities.checks] },
  }));
}
