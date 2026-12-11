import { issues } from '@yfp/database';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { DomainError } from './errors.js';
import type { ModuleTransaction } from './tenant-transaction.js';

type FreezeFacts = { frozenAt: string | null; key: string };

/**
 * The one rule of frozen work: nothing about it changes until it is unfrozen, except that people may still comment.
 * Every write to a work item goes through this (the work service's row lock, edits, parent changes, code review), and
 * so must every new write such as deliverables.
 */
export function assertIssueNotFrozen(issue: FreezeFacts): void {
  if (issue.frozenAt !== null) throw frozenError(issue.key);
}

/** The same rule for work items a write touches besides its own subject, such as a new parent. */
export async function assertIssuesNotFrozen(tx: ModuleTransaction, tenantId: string, issueIds: readonly string[]): Promise<void> {
  if (issueIds.length === 0) return;
  const [frozen] = await tx.select({ key: issues.key }).from(issues)
    .where(and(eq(issues.tenantId, tenantId), inArray(issues.id, [...issueIds]), isNotNull(issues.frozenAt))).limit(1);
  if (frozen) throw frozenError(frozen.key);
}

function frozenError(key: string): DomainError {
  return new DomainError(409, 'ISSUE_FROZEN', `工作项 ${key} 已冻结，解冻前只能评论`);
}
