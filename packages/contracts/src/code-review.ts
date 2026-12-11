import { z } from 'zod';

export const codePlatformIdSchema = z.enum(['github', 'gitlab', 'gitea']);
export type CodePlatformId = z.infer<typeof codePlatformIdSchema>;
export type CodePlatformDescriptor = {
  id: CodePlatformId; name: string; contractVersion: 1;
  capabilities: { pullRequests: true; diffs: boolean; checks: string[]; externalReviews: boolean };
};
const requiredCheckSchema = z.object({
  name: z.string().trim().min(1).max(300), publisher: z.string().trim().min(1).max(300),
}).strict();
export type CodeRequiredCheck = z.infer<typeof requiredCheckSchema>;
const connectionSettings = {
  name: z.string().trim().min(1).max(200),
  readerIds: z.array(z.uuid()).min(1).max(500),
  /** Exact branch names or `*` patterns; empty means a PR merged into any branch counts. */
  deliveryBranches: z.array(z.string().trim().min(1).max(200).regex(/^[^\s~^:?[\\]+$/, '分支名称不能包含空格或 ~ ^ : ? [ \\')).max(20),
  requiredChecks: z.array(requiredCheckSchema).max(100),
  checksExemptionReason: z.string().trim().max(2000),
  enabled: z.boolean(),
};
/** Without a token the connection reads with its instance's shared organization token. */
export const createCodeConnectionSchema = z.object({
  ...connectionSettings, instanceId: z.uuid(),
  repository: z.string().trim().min(1).max(500),
  token: z.string().trim().min(1).max(12000).optional(),
  authorized: z.literal(true),
}).strict();
export const updateCodeConnectionSchema = z.object({
  ...connectionSettings, version: z.number().int().positive(),
  token: z.string().trim().min(1).max(12000).optional(), authorized: z.literal(true),
}).strict();
export const codeVersionSchema = z.object({ version: z.number().int().positive() }).strict();
export const linkCodePullSchema = codeVersionSchema.extend({
  connectionId: z.uuid(), number: z.number().int().positive().max(2147483647),
}).strict();
export const unlinkCodePullSchema = codeVersionSchema.extend({ reason: z.string().trim().min(1).max(2000) }).strict();
export const decideCodeReviewSchema = codeVersionSchema.extend({
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  decision: z.enum(['approved', 'changes_requested']),
  reason: z.string().trim().min(1).max(6000),
  acknowledgedLimitations: z.literal(true),
}).strict();
export const codePlatformInstanceInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  /** Left empty on update to keep the saved token. */
  token: z.string().trim().min(1).max(12000).optional(),
  clearToken: z.boolean().optional(),
  shareCredential: z.boolean(),
  enabled: z.boolean(),
}).strict();
export const createCodePlatformInstanceSchema = codePlatformInstanceInputSchema.extend({
  provider: codePlatformIdSchema,
  instanceUrl: z.string().trim().url().max(2048),
}).strict();
export const updateCodePlatformInstanceSchema = codePlatformInstanceInputSchema.extend({
  version: z.number().int().positive(),
}).strict();
export const codeRepositoryAssignmentSchema = z.object({
  repository: z.string().trim().min(1).max(500),
  projectIds: z.array(z.uuid()).max(200),
}).strict();
export type CodeRepositoryAssignmentInput = z.infer<typeof codeRepositoryAssignmentSchema>;
export type CreateCodePlatformInstanceInput = z.infer<typeof createCodePlatformInstanceSchema>;
export type UpdateCodePlatformInstanceInput = z.infer<typeof updateCodePlatformInstanceSchema>;
/**
 * Where to read candidate checks from: an existing connection, or the repository a new connection will read, with
 * the token it will use (its own, or the shared organization token when none is given).
 */
export const codeCheckCandidatesSchema = z.union([
  z.object({ connectionId: z.uuid() }).strict(),
  z.object({
    instanceId: z.uuid(), repository: z.string().trim().min(1).max(500), token: z.string().trim().min(1).max(12000).optional(),
  }).strict(),
]);
export type CodeCheckCandidatesInput = z.infer<typeof codeCheckCandidatesSchema>;
/** A check seen on one of the repository's recent PRs, as one to require. */
export type CodeCheckCandidate = {
  name: string; publisher: string;
  /** Who reports it, in words: an app, a pipeline, an account. */
  source: string;
  state: CodeCheckEvidence['state']; seenAt: string | null; pullNumber: number;
};
/** Whether a PR merged into `branch` counts as delivered: no patterns means any branch; `*` matches any characters. */
export function deliveryBranchMatches(patterns: readonly string[], branch: string): boolean {
  if (patterns.length === 0) return true;
  return patterns.some(pattern => pattern.includes('*')
    ? new RegExp(`^${pattern.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(branch)
    : pattern === branch);
}

/** Delivery branches as entered: trimmed, without repeats, in order. */
export function normalizeDeliveryBranches(patterns: readonly string[]): string[] {
  return [...new Set(patterns.map(pattern => pattern.trim()).filter(Boolean))];
}

const GITHUB_ACTIONS_APP_ID = '15368';

/** Who reports a check, in words, from the publisher identity the platform adapters derive. */
export function checkPublisherSource(provider: CodePlatformId, publisher: string): string {
  const [kind, id, source] = publisher.split(':');
  if (provider === 'github' && kind === 'app') return id === GITHUB_ACTIONS_APP_ID ? 'GitHub Actions' : `GitHub 应用 #${id}`;
  if (provider === 'gitlab' && kind === 'project') {
    return source === 'merge_request_event' ? `合并请求流水线（项目 #${id}）` : `流水线（${source ?? '未知来源'}，项目 #${id}）`;
  }
  if (kind === 'user') return `提交状态（账号 #${id}）`;
  return publisher;
}

/** The check a GitLab project's merge request pipelines report, known as soon as the project id is. */
export function gitLabPipelineCheck(projectId: string): CodeRequiredCheck {
  return { name: 'pipeline', publisher: `project:${projectId}:merge_request_event` };
}

export type CodeCheckCandidateList = {
  checks: CodeCheckCandidate[];
  /** PRs read, newest first; none means the repository has no PR to read checks from yet. */
  pullNumbers: number[];
  /** Checks that could not be required because the platform did not say who reported them. */
  unattributed: string[];
};
export type CreateCodeConnectionInput = z.infer<typeof createCodeConnectionSchema>;
export type UpdateCodeConnectionInput = z.infer<typeof updateCodeConnectionSchema>;
export type LinkCodePullInput = z.infer<typeof linkCodePullSchema>;
export type UnlinkCodePullInput = z.infer<typeof unlinkCodePullSchema>;
export type DecideCodeReviewInput = z.infer<typeof decideCodeReviewSchema>;
export type CodeRepository = { id: string; name: string; url: string; defaultBranch: string | null };
/** Repositories the token can see; incomplete when the platform had more than one bounded read returns. */
export type CodeRepositoryPage = { repositories: CodeRepository[]; complete: boolean };
export type CodeConnectionView = {
  id: string; projectId: string; instanceId: string; provider: CodePlatformId; name: string; instanceUrl: string;
  repository: string; repositoryInfo: CodeRepository | null; version: number; enabled: boolean;
  readerIds: string[]; deliveryBranches: string[]; requiredChecks: CodeRequiredCheck[];
  checksExemptionReason: string; credentialConfigured: boolean; usesSharedCredential: boolean; checkedAt: string | null;
  checkError: string | null; canManage: boolean;
};
/** What a project manager sees of an instance when connecting a repository. */
export type CodePlatformInstanceOption = {
  id: string; provider: CodePlatformId; name: string; instanceUrl: string; sharedCredential: boolean; webhookConfigured: boolean;
  /** Repositories the organization admin assigned to this project; without `browseRepositories`, the only ones it may read with the organization token. */
  assignedRepositories: string[];
  /** Whether the viewer may list the repositories the organization token sees and connect any of them (`code.repository.connect`). */
  browseRepositories: boolean;
};
/** A repository the organization token sees, as a project manager picks one to connect. */
export type CodeProjectRepositoryView = CodeRepository & { assigned: boolean; connected: boolean };
export type CodeProjectRepositoryList = { repositories: CodeProjectRepositoryView[]; complete: boolean };
export type CodeConnectionList = {
  providers: CodePlatformDescriptor[]; instances: CodePlatformInstanceOption[]; connections: CodeConnectionView[]; credentialsReady: boolean;
};
export type CodeWebhookDeliveryView = {
  id: string; connectionId: string | null; event: string; action: string | null; pullNumber: number | null;
  status: string; result: string | null; receivedAt: string;
};
export type CodePlatformInstanceView = {
  id: string; provider: CodePlatformId; name: string; instanceUrl: string; version: number; enabled: boolean;
  credentialConfigured: boolean; shareCredential: boolean; webhookConfigured: boolean; webhookPath: string;
  checkedAt: string | null; checkedAccount: string | null; checkError: string | null; connectionCount: number;
};
export type CodeRepositoryAssignmentView = { instanceId: string; repository: string; projectId: string; projectName: string };
export type CodeInstanceRepositoryView = CodeRepository & { projectIds: string[] };
export type CodeInstanceRepositoryList = { repositories: CodeInstanceRepositoryView[]; complete: boolean };
export type CodePlatformConnectionSummary = {
  id: string; instanceId: string; projectId: string; projectName: string; name: string; repository: string;
  enabled: boolean; usesSharedCredential: boolean; checkedAt: string | null; checkError: string | null;
};
/** The organization's code platform settings and the deployment limits they live within. */
export type CodePlatformSettingsView = {
  providers: CodePlatformDescriptor[];
  credentialsReady: boolean;
  allowedOrigins: string[];
  /** The deployment allows any HTTPS instance (`CODE_PLATFORM_ALLOWED_ORIGINS=*`), not only `allowedOrigins`. */
  anyOrigin: boolean;
  loopbackAllowed: boolean;
  instances: CodePlatformInstanceView[];
  connections: CodePlatformConnectionSummary[];
  assignments: CodeRepositoryAssignmentView[];
  /** Open projects repositories can be assigned to. */
  projects: Array<{ id: string; name: string; key: string }>;
};
export type CodeFileEvidence = {
  path: string; previousPath: string | null; status: string; additions: number | null; deletions: number | null;
  patch: string | null; complete: boolean;
};
export type CodeCheckEvidence = {
  id: string; name: string; publisher: string | null; sha: string;
  state: 'success' | 'failure' | 'pending' | 'unknown'; url: string | null; updatedAt: string | null;
};
export type CodeExternalReview = {
  id: string; author: string; sha: string | null; state: 'approved' | 'changes_requested' | 'commented' | 'dismissed' | 'pending' | 'unknown';
  submittedAt: string | null; url: string | null; stale: boolean;
};
export type CodeEvidenceSnapshot = {
  repository: CodeRepository; number: number; url: string; title: string;
  headSha: string; baseSha: string; headBranch: string; targetBranch: string;
  state: 'open' | 'closed' | 'merged'; mergedAt: string | null; mergeCommitSha: string | null;
  /** PR facts for the PR record; absent from evidence captured before they were read. */
  author?: string | null; draft?: boolean; openedAt?: string | null; closedAt?: string | null;
  files: CodeFileEvidence[]; filesComplete: boolean;
  rawDiff?: string | null;
  checks: CodeCheckEvidence[]; checksComplete: boolean;
  reviews: CodeExternalReview[]; reviewsComplete: boolean;
  limitations: string[];
};
/** A PR's current facts without its diff, checks or reviews: what the PR record keeps. */
export type CodePullSummary = {
  number: number; url: string; title: string; author: string | null; draft: boolean;
  headSha: string; headBranch: string; targetBranch: string;
  state: 'open' | 'closed' | 'merged'; openedAt: string | null; mergedAt: string | null; closedAt: string | null; mergeCommitSha: string | null;
};
export type CodePullEventKind =
  | 'opened' | 'ready' | 'pushed' | 'review_submitted' | 'checks_changed' | 'merged' | 'closed' | 'reopened' | 'retitled';
/** One step of a PR's timeline; `detail` holds the kind's specifics (review state, check state, old and new title). */
export type CodePullEventView = {
  id: string; kind: CodePullEventKind; occurredAt: string; actor: string | null; actorPersonId: string | null;
  sha: string | null; detail: Record<string, string | null>; source: 'webhook' | 'refresh';
};
export type CodeObservationView = {
  id: string; observedAt: string; contentHash: string; connectionVersion: number; snapshot: CodeEvidenceSnapshot;
};
export type CodePullLinkView = {
  id: string; connectionId: string; connectionName: string; provider: CodePlatformId; number: number;
  active: boolean; linkedAt: string; removedAt: string | null; removalReason: string | null;
  observation: CodeObservationView | null; error: string | null; restricted: boolean;
  /** When a refresh last read the PR; the observation itself is when its content was first seen. */
  confirmedAt: string | null;
  /** The PR's timeline, oldest first; empty when restricted. */
  events: CodePullEventView[];
};
export type CodeReviewDecisionView = {
  id: string; kind: 'approved' | 'changes_requested' | 'accepted'; actor: { id: string; name: string };
  issueVersion: number; contentHash: string; reason: string; createdAt: string; current: boolean;
};
export type CodeDecisionEvidenceView = {
  decision: CodeReviewDecisionView;
  links: Array<{
    connectionName: string; provider: CodePlatformId; number: number;
    deliveryBranches: string[]; requiredChecks: CodeRequiredCheck[]; checksExemptionReason: string;
    observation: CodeObservationView;
  }>;
};
/** A pushed commit whose message names the work item. */
export type CodeCommitRefView = {
  id: string; repository: string; sha: string; branch: string; summary: string; url: string | null;
  author: string | null; authorPersonId: string | null; committedAt: string | null;
};
export type IssueCodeReviewView = {
  issueId: string; issueVersion: number; contentHash: string | null; links: CodePullLinkView[];
  /** Commits naming the item, from repositories the viewer reads; PR merge commits are left out. */
  commits: CodeCommitRefView[];
  /** Commits naming the item in repositories the viewer may not read: only their number is shown. */
  restrictedCommits: number;
  decisions: CodeReviewDecisionView[]; blockers: string[]; canManage: boolean; canReview: boolean;
  reviewApproved: boolean; acceptanceRecorded: boolean; asOf: string;
};

/** Links to resolve into cards, e.g. the code platform addresses in a message; `projectId` is preferred when a repository is connected in several projects. */
export const codeLinkPreviewInputSchema = z.object({
  urls: z.array(z.string().trim().min(1).max(2048)).min(1).max(8),
  projectId: z.uuid().nullable().optional(),
}).strict();
export type CodeLinkPreviewInput = z.infer<typeof codeLinkPreviewInputSchema>;
export type CodeLinkKind = 'repository' | 'pull' | 'commit' | 'issue' | 'file';
/**
 * What a code platform address points at, read through a repository connection the viewer may read. Addresses of
 * repositories the viewer cannot read through any connection get no preview.
 */
export type CodeLinkPreview = {
  url: string; kind: CodeLinkKind; provider: CodePlatformId;
  connectionId: string; connectionName: string; projectId: string; projectName: string;
  repository: string; repositoryUrl: string | null; defaultBranch: string | null;
  /** PR / MR / issue number. */
  number: number | null;
  /** Commit sha, or the branch and path of a file or directory. */
  ref: string | null; path: string | null;
  pull: Omit<CodePullSummary, 'headSha' | 'mergeCommitSha'> | null;
  commit: { sha: string; summary: string; author: string | null; committedAt: string | null } | null;
  /** Work items the PR or commit is linked to, in the connection's project. */
  issues: Array<{ id: string; key: string; title: string; status: string }>;
  /** Why the PR could not be read now; the card then shows what is known. */
  error: string | null;
};
/** Matches http(s) addresses in free text; trailing punctuation is trimmed by `extractLinkUrls`. */
const linkUrlPattern = /https?:\/\/[^\s<>()[\]{}"'`，。；、！？]+/gi;
/** Distinct http(s) addresses in text, in order of appearance. */
export function extractLinkUrls(text: string, limit = 8): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(linkUrlPattern)) {
    const url = match[0].replace(/[.,;:!?]+$/, '');
    if (!found.includes(url)) found.push(url);
    if (found.length >= limit) break;
  }
  return found;
}
