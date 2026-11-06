import { z } from 'zod';

const id = z.uuid();
const version = z.number().int().positive();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const reason = z.string().trim().min(1).max(2_000);

export const retentionOwnerSchema = z.enum(['work', 'reports']);
export const historyDispositionSchema = z.enum(['retain', 'sealed']);
export const retentionRoleSchema = z.enum(['manager', 'approver', 'executor']);
export const retentionReviewOperationSchema = z.enum(['seal_history', 'retire_owner', 'cancel_inexecutable', 'retire_external']);
export const retentionReviewStatusSchema = z.enum(['pending', 'approved', 'executed', 'blocked', 'cancelled']);
export const purgePlanStatusSchema = z.enum(['planned', 'approved', 'executing', 'executed', 'blocked', 'cancelled', 'failed']);
export type RetentionOwner = z.infer<typeof retentionOwnerSchema>;
export type HistoryDisposition = z.infer<typeof historyDispositionSchema>;
export type RetentionRole = z.infer<typeof retentionRoleSchema>;
export type RetentionReviewOperation = z.infer<typeof retentionReviewOperationSchema>;
export type RetentionReviewStatus = z.infer<typeof retentionReviewStatusSchema>;
export type PurgePlanStatus = z.infer<typeof purgePlanStatusSchema>;


export const retentionObjectScopeSchema = z.discriminatedUnion('type', [
  z.object({ owner: z.literal('work'), type: z.literal('issue'), objectIds: z.array(id).min(1).max(100).refine(ids => new Set(ids).size === ids.length, '清理对象不能重复') }).strict(),
  z.object({ owner: z.literal('reports'), type: z.literal('report'), objectIds: z.array(id).min(1).max(100).refine(ids => new Set(ids).size === ids.length, '清理对象不能重复') }).strict(),
]);
export type RetentionObjectScope = z.infer<typeof retentionObjectScopeSchema>;

const cancelInputSchema = z.object({
  proposalIds: z.array(id).max(100).refine(ids => new Set(ids).size === ids.length, '提案不能重复'),
  previewIds: z.array(id).max(100).refine(ids => new Set(ids).size === ids.length, '预览不能重复'),
}).strict().refine(value => value.proposalIds.length + value.previewIds.length > 0, '至少指定一项待取消批准');

export const retentionPolicyCommandSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('grant'), personId: id, role: retentionRoleSchema, enabled: z.boolean(), expectedVersion: version.nullable(),
  }).strict(),
  z.object({
    kind: z.literal('request_review'), owner: retentionOwnerSchema, operation: retentionReviewOperationSchema,
    expectedPolicyVersion: version, reason, requestId: id,
    cancellation: cancelInputSchema.optional(),
  }).strict().superRefine((value, context) => {
    if (value.operation === 'cancel_inexecutable' && !value.cancellation) context.addIssue({ code: 'custom', path: ['cancellation'], message: '取消批准需要明确对象 ID' });
    if (value.operation !== 'cancel_inexecutable' && value.cancellation) context.addIssue({ code: 'custom', path: ['cancellation'], message: '仅取消批准可以指定对象 ID' });
  }),
  z.object({ kind: z.literal('approve_review'), reviewId: id, reviewHash: hash, expectedVersion: version }).strict(),
  z.object({ kind: z.literal('execute_review'), reviewId: id, reviewHash: hash, expectedVersion: version }).strict(),
  z.object({ kind: z.literal('reopen_history'), owner: retentionOwnerSchema, expectedPolicyVersion: version, reason }).strict(),
]);
export type RetentionPolicyCommand = z.output<typeof retentionPolicyCommandSchema>;

export const purgePlanInputSchema = z.object({
  requestId: id,
  scope: retentionObjectScopeSchema,
  expectedPolicyVersion: version,
  legalHoldAbsent: z.literal(true),
  retentionBasis: reason,
  backupRecoveryAcknowledged: z.literal(true),
  irreversibleAcknowledged: z.literal(true),
}).strict();
export type PurgePlanInput = z.output<typeof purgePlanInputSchema>;

export const purgeApprovalInputSchema = z.object({
  planId: id, planHash: hash, expectedVersion: version,
}).strict();
export type PurgeApprovalInput = z.output<typeof purgeApprovalInputSchema>;

export const purgeExecutionInputSchema = z.object({
  planId: id, planHash: hash, expectedVersion: version,
}).strict();
export type PurgeExecutionInput = z.output<typeof purgeExecutionInputSchema>;

export type RetentionRoleGrantView = {
  personId: string;
  role: z.infer<typeof retentionRoleSchema>;
  rowVersion: number;
  active: boolean;
};
export type RetentionPolicyView = {
  owner: z.infer<typeof retentionOwnerSchema>;
  disposition: z.infer<typeof historyDispositionSchema>;
  policyVersion: number;
  sealedAt: string | null;
  lastReviewId: string | null;
  updatedAt: string;
};
export type RetentionReviewView = {
  id: string;
  owner: z.infer<typeof retentionOwnerSchema>;
  operation: z.infer<typeof retentionReviewOperationSchema>;
  status: z.infer<typeof retentionReviewStatusSchema>;
  requestHash: string;
  reason: string;
  requesterId: string;
  approverId: string | null;
  rowVersion: number;
  failureCode: string | null;
  objectReferences: string[];
  blockers: Array<{ code: string; count: number; references: string[] }>;
  createdAt: string;
  approvedAt: string | null;
  executedAt: string | null;
};
export type PurgePlanView = {
  id: string;
  owner: z.infer<typeof retentionOwnerSchema>;
  objectType: 'issue' | 'report';
  objectIds: string[];
  status: z.infer<typeof purgePlanStatusSchema>;
  planHash: string;
  requesterId: string;
  approverId: string | null;
  executorId: string | null;
  policyVersion: number;
  graphVersion: number;
  authorizationVersion: number;
  rowVersion: number;
  rowCounts: Record<string, number>;
  objectVersions: Record<string, number>;
  disclosures: {
    legalHoldAbsent: true;
    retentionBasis: string;
    backupRecoveryAcknowledged: true;
    irreversibleAcknowledged: true;
  };
  blockers: Array<{ code: string; count: number; references: string[] }>;
  failureCode: string | null;
  receiptId: string | null;
  createdAt: string;
  approvedAt: string | null;
  executedAt: string | null;
};
export type RetentionTombstoneView = {
  owner: z.infer<typeof retentionOwnerSchema>;
  historyDisposition: z.infer<typeof historyDispositionSchema>;
  retirementReviewId: string;
  retiredBy: string;
  retiredAt: string;
  externalDisposition: 'retained' | 'verified_settled';
};
export type RetentionOverview = {
  actorId: string;
  canGrant: boolean;
  canManage: boolean;
  canApprove: boolean;
  canExecute: boolean;
  grants: RetentionRoleGrantView[];
  policies: RetentionPolicyView[];
  tombstones: RetentionTombstoneView[];
  reviews: RetentionReviewView[];
  purgePlans: PurgePlanView[];
};
export type RetentionPolicyOperationView = {
  policy: RetentionPolicyView | null;
  review: RetentionReviewView | null;
  tombstone: RetentionTombstoneView | null;
  cancelled: { proposals: string[]; previews: string[] };
};
export type PurgeReceiptView = {
  id: string;
  planId: string;
  owner: z.infer<typeof retentionOwnerSchema>;
  objectType: 'issue' | 'report';
  objectIds: string[];
  rowCounts: Record<string, number>;
  planHash: string;
  executedBy: string;
  executedAt: string;
};
export type PurgeExecutionResult = { plan: PurgePlanView; receipt: PurgeReceiptView | null };


export const retentionRoleResourceTypes = {
  manager: 'identity.retention-policy',
  approver: 'identity.retention-approval',
  executor: 'identity.retention-execution',
} as const;

export const retentionRoleDeclarations = [
  { key: 'retention.manager', name: '保留治理管理员', resourceType: 'identity.retention-policy', actions: ['manage'] as const, description: '提出历史封存、退役及有界数据清理计划；不自动批准或执行销毁。' },
  { key: 'retention.approver', name: '数据清理批准人', resourceType: 'identity.retention-approval', actions: ['manage'] as const, description: '独立复核历史封存、退役与数据清理，不可批准自己提出的操作。' },
  { key: 'retention.executor', name: '数据清理执行人', resourceType: 'identity.retention-execution', actions: ['manage'] as const, description: '在再次核验后执行已批准的有界清理或退役操作。' },
] as const;
