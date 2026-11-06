import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import {
  auditEvents,
  closeRuntime,
  createRuntime,
  decisionItems,
  issueFeatureHistories,
  issues,
  people,
  projects,
  roleGrants,
  reports,
  teams,
  tenantHistoryPolicies,
  tenantModuleBindings,
  tenantModuleGraphs,
  tenantPurgePlans,
  tenantPurgeReceipts,
  tenantRetirementTombstones,
  tenantRetentionReviews,
  tenants,
  workIntakes,
  type Runtime,
} from '@yfp/database';
import type { Actor } from '@yfp/contracts';
import { ModuleRetentionService } from '../src/module-retention.js';
import { clearTestModuleState, provisionTestModules } from './module-fixtures.js';

let runtime: Runtime;
let retention: ModuleRetentionService;
const tenantIds = new Set<string>();

const organizationAdminGrant = (tenantId: string, personId: string) => ({
  tenantId, personId, roleKey: 'identity.organization-admin', resourceType: 'identity.organization',
  resourceId: tenantId, scopeVersion: 0, includeDescendants: false,
});
const retentionGrant = (tenantId: string, personId: string, role: 'manager' | 'approver' | 'executor') => ({
  tenantId, personId, roleKey: `retention.${role}`,
  resourceType: role === 'manager' ? 'identity.retention-policy' : role === 'approver' ? 'identity.retention-approval' : 'identity.retention-execution',
  resourceId: tenantId, scopeVersion: 0, includeDescendants: false,
});

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Retention integration tests require isolated /yfp_test');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  retention = new ModuleRetentionService(runtime);
});

afterEach(async () => {
  for (const tenantId of tenantIds) {
    await runtime.db.transaction(async tx => {
      await tx.delete(tenantPurgeReceipts).where(eq(tenantPurgeReceipts.tenantId, tenantId));
      await tx.delete(tenantPurgePlans).where(eq(tenantPurgePlans.tenantId, tenantId));
      await tx.delete(tenantRetirementTombstones).where(eq(tenantRetirementTombstones.tenantId, tenantId));
      await tx.delete(tenantRetentionReviews).where(eq(tenantRetentionReviews.tenantId, tenantId));
      await tx.delete(tenantHistoryPolicies).where(eq(tenantHistoryPolicies.tenantId, tenantId));
      await clearTestModuleState(tx, tenantId);
      await tx.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
      await tx.delete(decisionItems).where(eq(decisionItems.tenantId, tenantId));
      await tx.delete(issueFeatureHistories).where(eq(issueFeatureHistories.tenantId, tenantId));
      await tx.delete(workIntakes).where(eq(workIntakes.tenantId, tenantId));
      await tx.delete(issues).where(eq(issues.tenantId, tenantId));
      await tx.delete(reports).where(eq(reports.tenantId, tenantId));
      await tx.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
      await tx.delete(projects).where(eq(projects.tenantId, tenantId));
      await tx.delete(people).where(eq(people.tenantId, tenantId));
      await tx.delete(teams).where(eq(teams.tenantId, tenantId));
      await tx.delete(tenants).where(eq(tenants.id, tenantId));
    });
  }
  tenantIds.clear();
});
afterAll(async () => { if (runtime) await closeRuntime(runtime); });

async function fixture(name: string) {
  const tenantId = randomUUID();
  const teamId = randomUUID();
  const projectId = randomUUID();
  const admin: Actor = { tenantId, personId: randomUUID() };
  const manager: Actor = { tenantId, personId: randomUUID() };
  const approver: Actor = { tenantId, personId: randomUUID() };
  const executor: Actor = { tenantId, personId: randomUUID() };
  const issueId = randomUUID();
  tenantIds.add(tenantId);
  await runtime.db.insert(tenants).values({ id: tenantId, name, feishuTenantKey: `retention_${tenantId}` });
  await provisionTestModules(runtime, tenantId);
  await runtime.db.insert(people).values([
    { id: admin.personId, tenantId, name: '组织管理员' },
    { id: manager.personId, tenantId, name: '清理申请人' },
    { id: approver.personId, tenantId, name: '独立批准人' },
    { id: executor.personId, tenantId, name: '清理执行人' },
  ]);
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '治理测试团队' });
  await runtime.db.insert(projects).values({ id: projectId, tenantId, teamId, name: '治理测试项目' });
  await runtime.db.insert(issues).values({ id: issueId, tenantId, teamId, projectId, title: '可清理工作项' });
  await runtime.db.insert(workIntakes).values({
    id: randomUUID(), tenantId, projectId, issueId, title: '已结束的关联需求', createdBy: manager.personId, status: 'rejected',
  });
  const reportId = randomUUID();
  await runtime.db.insert(reports).values({
    id: reportId, tenantId, authorId: manager.personId, kind: 'daily', periodStart: '2026-01-01', periodEnd: '2026-01-02',
    timezone: 'UTC', status: 'draft', draft: {
      sections: { progress: '', outcomes: '', blockers: '', next: '', changes: '' },
      projectIds: [], references: [], asOf: '2026-01-01', notes: [],
    },
  });
  await runtime.db.insert(roleGrants).values([
    organizationAdminGrant(tenantId, admin.personId),
    retentionGrant(tenantId, manager.personId, 'manager'),
    retentionGrant(tenantId, manager.personId, 'approver'),
    retentionGrant(tenantId, approver.personId, 'approver'),
    retentionGrant(tenantId, executor.personId, 'executor'),
  ]);
  return { tenantId, teamId, projectId, issueId, reportId, admin, manager, approver, executor };
}

describe('ModuleRetentionService public governance seam', () => {
  it('retains by default, seals historical reads through independent review, blocks stale references, and deletes only the approved tenant scope', async () => {
    const f = await fixture('保留治理主租户');
    const other = await fixture('保留治理隔离租户');

    await expect(retention.requireHistoricalRead(f.manager, 'work')).resolves.toBeUndefined();
    const sealRequest = await retention.policy(f.manager, {
      kind: 'request_review', owner: 'work', operation: 'seal_history', expectedPolicyVersion: 1,
      reason: '原 owner 已退役，历史正文不再开放', requestId: randomUUID(),
    });
    expect(sealRequest.review).not.toBeNull();
    const sealApproved = await retention.policy(f.approver, {
      kind: 'approve_review', reviewId: sealRequest.review!.id, reviewHash: sealRequest.review!.requestHash,
      expectedVersion: sealRequest.review!.rowVersion,
    });
    expect(sealApproved.review?.status).toBe('approved');
    await expect(retention.requireHistoricalRead(f.manager, 'work')).resolves.toBeUndefined();
    const sealed = await retention.policy(f.executor, {
      kind: 'execute_review', reviewId: sealApproved.review!.id, reviewHash: sealApproved.review!.requestHash,
      expectedVersion: sealApproved.review!.rowVersion,
    });
    expect(sealed.policy).toMatchObject({ owner: 'work', disposition: 'sealed', policyVersion: 2 });
    await expect(retention.requireHistoricalRead(f.manager, 'work')).rejects.toMatchObject({ code: 'HISTORY_SEALED' });
    expect((await runtime.db.select({ id: issues.id }).from(issues).where(and(eq(issues.tenantId, f.tenantId), eq(issues.id, f.issueId)))).length).toBe(1);

    await expect(retention.plan(f.manager, {
      requestId: randomUUID(), scope: { owner: 'work', type: 'issue', objectIds: [other.issueId] }, expectedPolicyVersion: 2,
      legalHoldAbsent: true, retentionBasis: '仅验证租户隔离', backupRecoveryAcknowledged: true, irreversibleAcknowledged: true,
    })).rejects.toMatchObject({ code: 'PURGE_SCOPE_INVALID' });

    const staleIssueId = randomUUID();
    await runtime.db.insert(issues).values({ id: staleIssueId, tenantId: f.tenantId, teamId: f.teamId, projectId: f.projectId, title: '被历史责任阻断的工作项' });
    const stalePlan = await retention.plan(f.manager, {
      requestId: randomUUID(), scope: { owner: 'work', type: 'issue', objectIds: [staleIssueId] }, expectedPolicyVersion: 2,
      legalHoldAbsent: true, retentionBasis: '验证不可清理历史', backupRecoveryAcknowledged: true, irreversibleAcknowledged: true,
    });
    await runtime.db.insert(issueFeatureHistories).values({
      id: randomUUID(), tenantId: f.tenantId, issueId: staleIssueId, version: 1, title: '已保存版本', body: '', acceptance: '', createdBy: f.manager.personId,
    });
    const staleApproval = await retention.approve(f.approver, {
      planId: stalePlan.id, planHash: stalePlan.planHash, expectedVersion: stalePlan.rowVersion,
    });
    expect(staleApproval).toMatchObject({ status: 'blocked', failureCode: 'PURGE_OBLIGATION_BLOCKED' });
    expect(staleApproval.blockers.map(item => item.code)).toContain('HISTORY_OBLIGATION');

    const decisionIssueId = randomUUID();
    await runtime.db.insert(issues).values({
      id: decisionIssueId, tenantId: f.tenantId, teamId: f.teamId, projectId: f.projectId, title: '保留处置依据的工作项',
    });
    const decisionPlan = await retention.plan(f.manager, {
      requestId: randomUUID(), scope: { owner: 'work', type: 'issue', objectIds: [decisionIssueId] }, expectedPolicyVersion: 2,
      legalHoldAbsent: true, retentionBasis: '批准前必须重新核对管理事项历史责任', backupRecoveryAcknowledged: true, irreversibleAcknowledged: true,
    });
    await runtime.db.insert(decisionItems).values({
      tenantId: f.tenantId, projectId: f.projectId, dedupeKey: `rule:blocked:${decisionIssueId}`,
      source: 'rule', status: 'closed', kind: 'blocked', severity: 'high', title: '历史协调记录', explanation: '历史关闭依据未记录',
      objectType: 'issue', objectId: decisionIssueId, objectVersion: 1,
      actionUrls: { issue: `/tasks/${decisionIssueId}`, arrangement: null, intake: null, notification: null, report: null, review: null },
      evidence: { coverage: [], known: [], unavailable: ['历史关闭依据未知'] }, closedAt: new Date().toISOString(),
      closure: { kind: 'legacy_unknown', reason: '历史依据未知', actorId: null, verifiedAt: new Date().toISOString(), objectVersion: 1,
        sourceRefs: [], riskScope: null, reviewAt: null, proposalId: null },
    });
    const decisionApproval = await retention.approve(f.approver, {
      planId: decisionPlan.id, planHash: decisionPlan.planHash, expectedVersion: decisionPlan.rowVersion,
    });
    expect(decisionApproval).toMatchObject({ status: 'blocked', failureCode: 'PURGE_OBLIGATION_BLOCKED' });
    expect(decisionApproval.blockers.map(item => item.code)).toContain('DECISION_HISTORY_REFERENCE');

    const plan = await retention.plan(f.manager, {
      requestId: randomUUID(), scope: { owner: 'work', type: 'issue', objectIds: [f.issueId] }, expectedPolicyVersion: 2,
      legalHoldAbsent: true, retentionBasis: '合同保存期届满且无保全义务', backupRecoveryAcknowledged: true, irreversibleAcknowledged: true,
    });
    await expect(retention.approve(f.manager, {
      planId: plan.id, planHash: plan.planHash, expectedVersion: plan.rowVersion,
    })).rejects.toMatchObject({ code: 'PURGE_SELF_APPROVAL_DENIED' });
    const approved = await retention.approve(f.approver, {
      planId: plan.id, planHash: plan.planHash, expectedVersion: plan.rowVersion,
    });
    expect(approved.status).toBe('approved');
    await expect(runtime.pool.query('update tenant_purge_plans set object_ids=$2::uuid[] where id=$1', [
      approved.id, [other.issueId],
    ])).rejects.toMatchObject({ code: '23514' });
    const executed = await retention.execute(f.executor, {
      planId: approved.id, planHash: approved.planHash, expectedVersion: approved.rowVersion,
    });
    expect(executed.plan).toMatchObject({ status: 'executed', receiptId: expect.any(String) });
    expect(executed.receipt?.rowCounts).toMatchObject({ issues: 1, intakes: 1 });
    await expect(runtime.pool.query('update tenant_purge_receipts set row_counts=$2::jsonb where id=$1', [
      executed.receipt!.id, JSON.stringify({ issues: 999 }),
    ])).rejects.toMatchObject({ code: '23514' });
    expect(await runtime.db.select({ id: issues.id }).from(issues).where(and(eq(issues.tenantId, f.tenantId), eq(issues.id, f.issueId)))).toEqual([]);
    expect(await runtime.db.select({ id: workIntakes.id }).from(workIntakes).where(eq(workIntakes.tenantId, f.tenantId))).toEqual([]);
    const reportPlan = await retention.plan(f.manager, {
      requestId: randomUUID(), scope: { owner: 'reports', type: 'report', objectIds: [f.reportId] }, expectedPolicyVersion: 1,
      legalHoldAbsent: true, retentionBasis: '草稿报告不含历史修订或外部引用', backupRecoveryAcknowledged: true, irreversibleAcknowledged: true,
    });
    const reportApproved = await retention.approve(f.approver, {
      planId: reportPlan.id, planHash: reportPlan.planHash, expectedVersion: reportPlan.rowVersion,
    });
    const reportExecuted = await retention.execute(f.executor, {
      planId: reportApproved.id, planHash: reportApproved.planHash, expectedVersion: reportApproved.rowVersion,
    });
    expect(reportExecuted.receipt?.rowCounts).toMatchObject({ reports: 1, revisions: 0 });
    expect(await runtime.db.select({ id: reports.id }).from(reports).where(and(
      eq(reports.tenantId, f.tenantId), eq(reports.id, f.reportId),
    ))).toEqual([]);

    expect((await runtime.db.select({ id: auditEvents.id }).from(auditEvents).where(and(
      eq(auditEvents.tenantId, f.tenantId), eq(auditEvents.action, 'retention.purge.executed'),
    ))).length).toBe(2);
    expect((await runtime.db.select({ id: issues.id }).from(issues).where(and(eq(issues.tenantId, other.tenantId), eq(issues.id, other.issueId)))).length).toBe(1);
  });

  it('retires a disabled sealed owner without deleting its data, grants, or retirement evidence', async () => {
    const f = await fixture('退役治理租户');
    const sealRequest = await retention.policy(f.manager, {
      kind: 'request_review', owner: 'reports', operation: 'seal_history', expectedPolicyVersion: 1,
      reason: '报告 owner 完成停用前的历史封存', requestId: randomUUID(),
    });
    const sealApproved = await retention.policy(f.approver, {
      kind: 'approve_review', reviewId: sealRequest.review!.id, reviewHash: sealRequest.review!.requestHash,
      expectedVersion: sealRequest.review!.rowVersion,
    });
    const sealed = await retention.policy(f.executor, {
      kind: 'execute_review', reviewId: sealApproved.review!.id, reviewHash: sealApproved.review!.requestHash,
      expectedVersion: sealApproved.review!.rowVersion,
    });
    const [binding] = await runtime.db.select().from(tenantModuleBindings).where(and(
      eq(tenantModuleBindings.tenantId, f.tenantId), eq(tenantModuleBindings.moduleId, 'reports'),
    ));
    if (!binding) throw new Error('Reports test binding was not provisioned');
    const disabledAt = new Date().toISOString();
    await runtime.db.update(tenantModuleBindings).set({
      state: 'disabled', epoch: binding.epoch + 1, rowVersion: binding.rowVersion + 1,
      updatedBy: f.manager.personId, updatedAt: disabledAt,
    }).where(and(eq(tenantModuleBindings.tenantId, f.tenantId), eq(tenantModuleBindings.moduleId, 'reports')));
    await runtime.db.update(tenantModuleGraphs).set({
      version: sql`${tenantModuleGraphs.version} + 1`, updatedAt: disabledAt,
    }).where(eq(tenantModuleGraphs.tenantId, f.tenantId));

    const retirementRequest = await retention.policy(f.manager, {
      kind: 'request_review', owner: 'reports', operation: 'retire_owner', expectedPolicyVersion: sealed.policy!.policyVersion,
      reason: '停用、历史责任和外部结算均已复核', requestId: randomUUID(),
    });
    const retirementApproved = await retention.policy(f.approver, {
      kind: 'approve_review', reviewId: retirementRequest.review!.id, reviewHash: retirementRequest.review!.requestHash,
      expectedVersion: retirementRequest.review!.rowVersion,
    });
    const retired = await retention.policy(f.executor, {
      kind: 'execute_review', reviewId: retirementApproved.review!.id, reviewHash: retirementApproved.review!.requestHash,
      expectedVersion: retirementApproved.review!.rowVersion,
    });
    expect(retired.tombstone).toMatchObject({ owner: 'reports', historyDisposition: 'sealed', externalDisposition: 'retained' });
    expect((await runtime.db.select({ id: reports.id }).from(reports).where(and(
      eq(reports.tenantId, f.tenantId), eq(reports.id, f.reportId),
    ))).length).toBe(1);
    expect((await runtime.db.select({ id: roleGrants.id }).from(roleGrants).where(and(
      eq(roleGrants.tenantId, f.tenantId), eq(roleGrants.personId, f.manager.personId),
    ))).length).toBeGreaterThan(0);
    await expect(retention.policy(f.manager, {
      kind: 'reopen_history', owner: 'reports', expectedPolicyVersion: sealed.policy!.policyVersion,
      reason: '退役墓碑禁止重新开放',
    })).rejects.toMatchObject({ code: 'RETIRED_OWNER_HISTORY_FIXED' });
  });
});
