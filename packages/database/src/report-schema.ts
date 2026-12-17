import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { ReportContent, ReportKind, ReportPolicyRules } from '@yfp/contracts';
import { people, projects, teams } from './schema.js';

type LegacyAudience = Array<{ personId: string; blockIds: string[] }>;

/**
 * New reports are strictly personal and flat. The legacy columns preserve archived
 * records only; no new-format path reads or writes a project scope or audience.
 */
export const reports = pgTable('reports', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  legacy: boolean().notNull().default(false),
  legacyProjectId: uuid('legacy_project_id'),
  authorId: uuid('author_id').notNull(),
  kind: text().$type<ReportKind>().notNull(),
  periodStart: date('period_start').notNull(),
  periodEnd: date('period_end').notNull(),
  timezone: text().notNull(),
  status: text().$type<'draft' | 'submitted' | 'withdrawn'>().notNull().default('draft'),
  currentRevision: integer('current_revision').notNull().default(0),
  draft: jsonb().$type<ReportContent | null>(),
  /** Migration-only original draft archive; it is never published in report content. */
  legacyDraft: jsonb('legacy_draft'),
  draftReason: text('draft_reason'),
  withdrawalReason: text('withdrawal_reason'),
  withdrawnAt: timestamp('withdrawn_at', { withTimezone: true, mode: 'string' }),
  rowVersion: integer('row_version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  unique().on(table.tenantId, table.id),
  foreignKey({ columns: [table.tenantId, table.legacyProjectId], foreignColumns: [projects.tenantId, projects.id] }),
  foreignKey({ columns: [table.tenantId, table.authorId], foreignColumns: [people.tenantId, people.id] }),
  check('reports_kind', sql`${table.kind} in ('daily','weekly','monthly')`),
  check('reports_status', sql`${table.status} in ('draft','submitted','withdrawn')`),
  check('reports_period', sql`${table.periodEnd} > ${table.periodStart}`),
  check('reports_versions', sql`${table.rowVersion} > 0 and ${table.currentRevision} >= 0`),
  check('reports_submission', sql`(${table.status} = 'draft' and ${table.currentRevision} = 0 and ${table.draft} is not null) or (${table.status} in ('submitted','withdrawn') and ${table.currentRevision} > 0)`),
  uniqueIndex('reports_personal_period_unique').on(table.tenantId, table.authorId, table.kind, table.periodStart)
    .where(sql`not ${table.legacy}`),
  index('reports_author_updated_idx').on(table.tenantId, table.authorId, table.updatedAt),
  index('reports_period_idx').on(table.tenantId, table.kind, table.periodStart, table.status),
]);

/** Legacy audience/payload columns are archival only; new-format revisions use content. */
export const reportRevisions = pgTable('report_revisions', {
  tenantId: uuid('tenant_id').notNull(),
  reportId: uuid('report_id').notNull(),
  revision: integer().notNull(),
  content: jsonb().$type<ReportContent>().notNull(),
  contentHash: text('content_hash').notNull(),
  audience: jsonb().$type<LegacyAudience>().notNull().default(sql`'[]'::jsonb`),
  confirmedBy: uuid('confirmed_by').notNull(),
  legacyContent: jsonb('legacy_content'),
  legacyContentHash: text('legacy_content_hash'),
  reason: text(),
  submittedAt: timestamp('submitted_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  late: boolean().notNull(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.reportId, table.revision] }),
  foreignKey({ columns: [table.tenantId, table.reportId], foreignColumns: [reports.tenantId, reports.id] }),
  foreignKey({ columns: [table.tenantId, table.confirmedBy], foreignColumns: [people.tenantId, people.id] }),
  check('report_revisions_positive', sql`${table.revision} > 0`),
]);

/**
 * Immutable policy versions determine historical denominators; scoped role grants identify their managers.
 * A scheduled (not yet effective) version may be superseded by a newer version with the same effective date;
 * the highest version for a date wins.
 */
export const reportTeamPolicies = pgTable('report_team_policies', {
  tenantId: uuid('tenant_id').notNull(),
  teamId: uuid('team_id').notNull(),
  version: integer().notNull(),
  effectiveFrom: date('effective_from').notNull(),
  memberIds: uuid('member_ids').array().notNull().default(sql`'{}'::uuid[]`),
  rules: jsonb().$type<ReportPolicyRules>().notNull(),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.teamId, table.version] }),
  foreignKey({ columns: [table.tenantId, table.teamId], foreignColumns: [teams.tenantId, teams.id] }),
  foreignKey({ columns: [table.tenantId, table.createdBy], foreignColumns: [people.tenantId, people.id] }),
  check('report_team_policies_version', sql`${table.version} > 0`),
  index('report_team_policies_effective_idx').on(table.tenantId, table.teamId, table.effectiveFrom),
]);

export const reportFeishuChecks = pgTable('report_feishu_checks', {
  tenantId: uuid('tenant_id').notNull(),
  teamId: uuid('team_id').notNull(),
  testedBy: uuid('tested_by').notNull(),
  testedAt: timestamp('tested_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.tenantId, table.teamId] }),
  foreignKey({ columns: [table.tenantId, table.teamId], foreignColumns: [teams.tenantId, teams.id] }),
  foreignKey({ columns: [table.tenantId, table.testedBy], foreignColumns: [people.tenantId, people.id] }),
]);

