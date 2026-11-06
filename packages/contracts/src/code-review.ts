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
  targetBranch: z.string().trim().min(1).max(500),
  requiredChecks: z.array(requiredCheckSchema).max(100),
  checksExemptionReason: z.string().trim().max(2000),
  enabled: z.boolean(),
};
export const createCodeConnectionSchema = z.object({
  ...connectionSettings, provider: codePlatformIdSchema,
  instanceUrl: z.string().trim().url().max(2048),
  repository: z.string().trim().min(1).max(500),
  token: z.string().trim().min(1).max(12000),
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
export type CreateCodeConnectionInput = z.infer<typeof createCodeConnectionSchema>;
export type UpdateCodeConnectionInput = z.infer<typeof updateCodeConnectionSchema>;
export type LinkCodePullInput = z.infer<typeof linkCodePullSchema>;
export type UnlinkCodePullInput = z.infer<typeof unlinkCodePullSchema>;
export type DecideCodeReviewInput = z.infer<typeof decideCodeReviewSchema>;
export type CodeRepository = { id: string; name: string; url: string; defaultBranch: string | null };
export type CodeConnectionView = {
  id: string; projectId: string; provider: CodePlatformId; name: string; instanceUrl: string;
  repository: string; repositoryInfo: CodeRepository | null; version: number; enabled: boolean;
  readerIds: string[]; targetBranch: string; requiredChecks: CodeRequiredCheck[];
  checksExemptionReason: string; credentialConfigured: boolean; checkedAt: string | null;
  checkError: string | null; canManage: boolean;
};
export type CodeConnectionList = { providers: CodePlatformDescriptor[]; connections: CodeConnectionView[]; credentialsReady: boolean };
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
  files: CodeFileEvidence[]; filesComplete: boolean;
  rawDiff?: string | null;
  checks: CodeCheckEvidence[]; checksComplete: boolean;
  reviews: CodeExternalReview[]; reviewsComplete: boolean;
  limitations: string[];
};
export type CodeObservationView = {
  id: string; observedAt: string; contentHash: string; connectionVersion: number; snapshot: CodeEvidenceSnapshot;
};
export type CodePullLinkView = {
  id: string; connectionId: string; connectionName: string; provider: CodePlatformId; number: number;
  active: boolean; linkedAt: string; removedAt: string | null; removalReason: string | null;
  observation: CodeObservationView | null; error: string | null; restricted: boolean;
};
export type CodeReviewDecisionView = {
  id: string; kind: 'approved' | 'changes_requested' | 'accepted'; actor: { id: string; name: string };
  issueVersion: number; contentHash: string; reason: string; createdAt: string; current: boolean;
};
export type CodeDecisionEvidenceView = {
  decision: CodeReviewDecisionView;
  links: Array<{
    connectionName: string; provider: CodePlatformId; number: number;
    targetBranch: string; requiredChecks: CodeRequiredCheck[]; checksExemptionReason: string;
    observation: CodeObservationView;
  }>;
};
export type IssueCodeReviewView = {
  issueId: string; issueVersion: number; contentHash: string | null; links: CodePullLinkView[];
  decisions: CodeReviewDecisionView[]; blockers: string[]; canManage: boolean; canReview: boolean;
  reviewApproved: boolean; acceptanceRecorded: boolean; asOf: string;
};
