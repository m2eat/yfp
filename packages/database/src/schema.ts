import { sql } from 'drizzle-orm';
import { pgTable, uuid, text, boolean, integer, doublePrecision, timestamp, date, jsonb, bigserial, primaryKey, unique, uniqueIndex, foreignKey, check, index } from 'drizzle-orm/pg-core';
import type { PgTableExtraConfigValue } from 'drizzle-orm/pg-core';
import type { DomainEventVia } from './event-schema.js';
import type { ProposalContent, IssueStatus, AssignmentStatus, RunStatus, IssueKind, IssuePriority, ProjectStatusColor, CardField, Duty, IssueRole, IssueSeverity, StatusRuleTrigger, Swimlane, AssistantScope, ResourceRef, AssistantCapabilitySnapshot, AssistantTaskInput, NotificationSource, WorkScenario, IssueWorkflow, ViewDisplay, ViewQuery, ViewSource, StageGates, IssueCancelReason, DeliverableKind, DeliverableStage } from '@yfp/contracts';

export const tenants = pgTable('tenants', {
  id: uuid().defaultRandom().primaryKey(), name: text().notNull(),
  feishuTenantKey: text('feishu_tenant_key').notNull().unique(), timezone: text().notNull().default('Asia/Shanghai'),
  authorizationVersion: integer('authorization_version').notNull().default(1),
  /** Weekly hours used to prefill capacity for people without their own value. */
  defaultWeeklyHours: doublePrecision('default_weekly_hours').notNull().default(40),
  /** Organization-wide Agent switch: off stops every Agent run, MCP call and Agent automation, whatever the policies say. */
  agentEnabled: boolean('agent_enabled').notNull().default(true),
  /** The name the site shows in its title, sign-in screen and sidebar; null shows the default. */
  siteName: text('site_name'),
}, t => [check('tenants_default_weekly_hours', sql`${t.defaultWeeklyHours} between 0 and 168`)]);
export const people = pgTable('people', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text().notNull(), jobTitle: text('job_title').notNull().default(''), skills: text().array().notNull().default(sql`'{}'::text[]`),
  responsibilities: text().notNull().default(''), active: boolean().notNull().default(true),
  rowVersion: integer('row_version').notNull().default(1),
  defaultPage: text('default_page').$type<'agent' | 'home' | 'projects' | 'tasks'>().notNull().default('agent'),
  /** Whether the 我的工作 navigation entry shows how many open work items the person handles now. */
  workBadge: boolean('work_badge').notNull().default(true),
  /** Primary department, taken from the directory. */
  departmentId: uuid('department_id'),
  /** Direct manager; `directory` follows the Feishu leader on every sync, `manual` keeps an administrator's choice. */
  managerId: uuid('manager_id'),
  managerSource: text('manager_source').$type<'directory' | 'manual'>(),
  positionId: uuid('position_id'), gradeId: uuid('grade_id'),
  /** Skill name → 1 (familiar), 2 (proficient) or 3 (expert); skills without an entry count as proficient. */
  skillLevels: jsonb('skill_levels').$type<Record<string, 1 | 2 | 3>>().notNull().default(sql`'{}'::jsonb`),
  /** Overrides the tenant's default weekly hours when prefilling capacity. */
  weeklyHours: doublePrecision('weekly_hours'),
}, (t): PgTableExtraConfigValue[] => [unique().on(t.tenantId, t.id), check('people_default_page', sql`${t.defaultPage} in ('agent', 'home', 'projects', 'tasks')`),
  foreignKey({ columns: [t.tenantId, t.managerId], foreignColumns: [t.tenantId, t.id] }),
  foreignKey({ columns: [t.tenantId, t.departmentId], foreignColumns: [departments.tenantId, departments.id] }),
  foreignKey({ columns: [t.tenantId, t.positionId], foreignColumns: [positions.tenantId, positions.id] }),
  foreignKey({ columns: [t.tenantId, t.gradeId], foreignColumns: [grades.tenantId, grades.id] }),
  check('people_manager_not_self', sql`${t.managerId} is null or ${t.managerId} <> ${t.id}`),
  check('people_manager_source', sql`${t.managerSource} is null or ${t.managerSource} in ('directory', 'manual')`),
  check('people_skill_levels', sql`jsonb_typeof(${t.skillLevels}) = 'object'`),
  check('people_weekly_hours', sql`${t.weeklyHours} is null or ${t.weeklyHours} between 0 and 168`),
  index('people_manager_idx').on(t.tenantId, t.managerId),
]);
/** Code-platform accounts a person uses, so webhook events can be attributed to them; one account belongs to one person. */
export const personCodeAccounts = pgTable('person_code_accounts', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), personId: uuid('person_id').notNull(),
  platform: text().$type<'github' | 'gitlab' | 'gitea'>().notNull(), host: text().notNull(), username: text().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [unique().on(t.tenantId, t.id),
  foreignKey({ columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }),
  uniqueIndex('person_code_accounts_identity_idx').on(t.tenantId, t.platform, t.host, sql`lower(${t.username})`),
  check('person_code_account_platform', sql`${t.platform} in ('github','gitlab','gitea')`),
  index('person_code_accounts_person_idx').on(t.tenantId, t.personId),
]);
/** Parts of a project (payments, mobile app, …) with an owner and a default reviewer, used to route work. */
export const projectModules = pgTable('project_modules', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(),
  name: text().notNull(), description: text().notNull().default(''),
  ownerId: uuid('owner_id'), reviewerId: uuid('reviewer_id'),
  /** Repository path prefixes (e.g. `services/payment/`) that belong to this module. */
  repoPaths: text('repo_paths').array().notNull().default(sql`'{}'::text[]`),
  archived: boolean().notNull().default(false), rowVersion: integer('row_version').notNull().default(1),
}, (t): PgTableExtraConfigValue[] => [unique().on(t.tenantId, t.id), unique('project_modules_name_unique').on(t.tenantId, t.projectId, t.name),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }),
  foreignKey({ columns: [t.tenantId, t.ownerId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [t.tenantId, t.reviewerId], foreignColumns: [people.tenantId, people.id] }),
]);
/** Dated checkpoints of a project; progress and risk come from the work items assigned to them. */
export const milestones = pgTable('milestones', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(),
  name: text().notNull(), description: text().notNull().default(''), dueDate: date('due_date').notNull(),
  status: text().$type<'open' | 'done' | 'cancelled'>().notNull().default('open'),
  rowVersion: integer('row_version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, (t): PgTableExtraConfigValue[] => [unique().on(t.tenantId, t.id),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }),
  check('milestone_status', sql`${t.status} in ('open','done','cancelled')`),
  index('milestones_project_idx').on(t.tenantId, t.projectId, t.dueDate),
]);
/** Earlier project keys, so `OLD-12` still finds the work item after a project is re-keyed. */
export const projectKeyAliases = pgTable('project_key_aliases', {
  tenantId: uuid('tenant_id').notNull(), key: text().notNull(), projectId: uuid('project_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.tenantId, t.key] }),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }),
]);
/** Positions the organization staffs (frontend, QA, …); they carry default project duties and skills. */
export const positions = pgTable('positions', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text().notNull(), description: text().notNull().default(''),
  defaultDuties: text('default_duties').array().$type<Duty[]>().notNull().default(sql`'{}'::text[]`),
  skills: text().array().notNull().default(sql`'{}'::text[]`),
  sortOrder: integer('sort_order').notNull().default(0), archived: boolean().notNull().default(false),
  rowVersion: integer('row_version').notNull().default(1),
}, t => [unique().on(t.tenantId, t.id), unique('positions_name_unique').on(t.tenantId, t.name),
  check('position_default_duties', sql`${t.defaultDuties} <@ array['executor','reviewer','tester','acceptor','releaser']::text[]`),
]);
/** Ordered seniority levels; a higher rank is more senior. */
export const grades = pgTable('grades', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text().notNull(), rank: integer().notNull(), description: text().notNull().default(''),
  archived: boolean().notNull().default(false), rowVersion: integer('row_version').notNull().default(1),
}, t => [unique().on(t.tenantId, t.id), unique('grades_name_unique').on(t.tenantId, t.name), unique('grades_rank_unique').on(t.tenantId, t.rank),
  check('grade_rank', sql`${t.rank} between 0 and 1000`),
]);
/** Feishu department tree, read-only here; a department leaves the tree as inactive rather than being deleted. */
export const departments = pgTable('departments', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  appId: text('app_id').notNull(), feishuDepartmentId: text('feishu_department_id').notNull(),
  name: text().notNull(), parentId: uuid('parent_id'), leaderId: uuid('leader_id'),
  sortOrder: integer('sort_order').notNull().default(0), active: boolean().notNull().default(true),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, (t): PgTableExtraConfigValue[] => [unique().on(t.tenantId, t.id), unique().on(t.tenantId, t.appId, t.feishuDepartmentId),
  foreignKey({ columns: [t.tenantId, t.parentId], foreignColumns: [t.tenantId, t.id] }),
  foreignKey({ columns: [t.tenantId, t.leaderId], foreignColumns: [people.tenantId, people.id] }),
  check('department_parent_not_self', sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
  index('departments_parent_idx').on(t.tenantId, t.parentId),
]);
export const externalIdentities = pgTable('external_identities', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), personId: uuid('person_id').notNull(),
  providerTenantKey: text('provider_tenant_key').notNull(), appId: text('app_id').notNull(), openId: text('open_id').notNull(),
}, t => [unique().on(t.providerTenantKey, t.appId, t.openId), unique().on(t.tenantId, t.personId, t.appId),
  foreignKey({ columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }),
]);
/** Delivery teams; they may cross departments, so the department is only where the team sits. */
export const teams = pgTable('teams', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text().notNull(), rowVersion: integer('row_version').notNull().default(1),
  leaderId: uuid('leader_id'), departmentId: uuid('department_id'),
}, t => [unique().on(t.tenantId, t.id),
  foreignKey({ columns: [t.tenantId, t.leaderId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [t.tenantId, t.departmentId], foreignColumns: [departments.tenantId, departments.id] }),
]);
export const projects = pgTable('projects', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), teamId: uuid('team_id').notNull(),
  parentId: uuid('parent_id'), name: text().notNull(), description: text().notNull().default(''),
  archived: boolean().notNull().default(false), rowVersion: integer('row_version').notNull().default(1),
  /** Lifecycle while not archived; an archived project is closed (已结项) and read-only. */
  status: text().$type<'planning' | 'active' | 'paused'>().notNull().default('active'),
  leadId: uuid('lead_id'), startDate: date('start_date'), endDate: date('end_date'), goal: text().notNull().default(''),
  /** Work-item prefix such as `PAY`; a trigger assigns `P<n>` when inserted empty. */
  key: text().notNull().default(''),
  /** Next work-item number, advanced by the issue insert trigger. */
  nextIssueNumber: integer('next_issue_number').notNull().default(1),
  /** Whether a new label name typed on a work item joins the label library; otherwise only library labels can be chosen. */
  freeLabels: boolean('free_labels').notNull().default(true),
  /** Fields the project's work cards show; null derives them from the scenario. */
  cardFields: text('card_fields').array().$type<CardField[]>(),
  /** Who may hold a work item's roles: `open` lets any current member; `duty` needs the role's duty on the membership. */
  handlerScope: text('handler_scope').$type<'open' | 'duty'>().notNull().default('open'),
  scenario: jsonb().$type<WorkScenario>().notNull().default(sql`'{"version":1,"preset":"strict","defaultView":"table","visibleFields":["priority","targetDate","acceptance"],"enabledChecks":["overdue","blocked","unassigned","intake","review","capacity","dependency","report","handoff","wip"]}'::jsonb`),
}, (t): PgTableExtraConfigValue[] => [unique().on(t.tenantId, t.id), unique().on(t.tenantId, t.id, t.teamId),
  foreignKey({ columns: [t.tenantId, t.teamId], foreignColumns: [teams.tenantId, teams.id] }),
  foreignKey({ columns: [t.tenantId, t.parentId], foreignColumns: [projects.tenantId, projects.id] }),
  foreignKey({ columns: [t.tenantId, t.leadId], foreignColumns: [people.tenantId, people.id] }),
  check('project_status', sql`${t.status} in ('planning','active','paused')`),
  check('project_handler_scope', sql`${t.handlerScope} in ('open','duty')`),
  unique('projects_key_unique').on(t.tenantId, t.key),
  check('project_key', sql`${t.key} ~ '^[A-Z][A-Z0-9]{1,9}$'`),
  check('project_card_fields', sql`${t.cardFields} is null or ${t.cardFields} <@ array['kind','severity','priority','labels','assignee','handler','due','module','milestone','estimate']::text[]`),
  check('project_dates', sql`${t.startDate} is null or ${t.endDate} is null or ${t.startDate} <= ${t.endDate}`),
  check('project_parent_not_self', sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
  check('project_scenario', sql`jsonb_typeof(${t.scenario}) = 'object'
    and ${t.scenario} ?& array['version','preset','defaultView','visibleFields','enabledChecks']
    and ${t.scenario} - array['version','preset','defaultView','visibleFields','enabledChecks'] = '{}'::jsonb
    and jsonb_typeof(${t.scenario}->'version') = 'number' and (${t.scenario}->>'version') ~ '^[1-9][0-9]*$'
    and ${t.scenario}->>'preset' in ('strict','simple') and ${t.scenario}->>'defaultView' in ('table','board','gantt')
    and jsonb_typeof(${t.scenario}->'visibleFields') = 'array' and ${t.scenario}->'visibleFields' <@ '["priority","targetDate","acceptance"]'::jsonb
    and jsonb_typeof(${t.scenario}->'enabledChecks') = 'array' and ${t.scenario}->'enabledChecks' <@ '["overdue","blocked","unassigned","intake","review","capacity","dependency","report","handoff","wip"]'::jsonb
    and (${t.scenario}->>'preset' <> 'strict' or ${t.scenario}->'visibleFields' ? 'acceptance')`),
  index('projects_parent_idx').on(t.tenantId, t.parentId),
]);
export const memberships = pgTable('memberships', {
  tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(), personId: uuid('person_id').notNull(),
  duties: text().array().$type<Duty[]>().notNull().default(sql`array['executor']::text[]`),
  responsibleModules: text('responsible_modules').notNull().default(''), acceptingWork: boolean('accepting_work').notNull().default(true),
  rowVersion: integer('row_version').notNull().default(1),
}, t => [primaryKey({ columns: [t.tenantId, t.projectId, t.personId] }),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }),
  foreignKey({ columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }),
  check('membership_duties', sql`${t.duties} <@ array['executor','reviewer','tester','acceptor','releaser']::text[]`),
]);
export const capacityWindows = pgTable('capacity_windows', {
  tenantId: uuid('tenant_id').notNull(), personId: uuid('person_id').notNull(), weekStart: date('week_start').notNull(),
  grossHours: doublePrecision('gross_hours').notNull(), unavailableHours: doublePrecision('unavailable_hours').notNull(),
  fixedHours: doublePrecision('fixed_hours').notNull(), bufferHours: doublePrecision('buffer_hours').notNull(),
  rowVersion: integer('row_version').notNull().default(1), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.tenantId, t.personId, t.weekStart] }),
  foreignKey({ columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }),
  check('capacity_monday', sql`extract(isodow from ${t.weekStart}) = 1`),
  check('capacity_hours_bounds', sql`${t.grossHours} between 0 and 168 and ${t.unavailableHours} between 0 and 168 and ${t.fixedHours} between 0 and 168 and ${t.bufferHours} between 0 and 168`),
]);
/**
 * A project's named position inside one fixed stage. A trigger gives every new project one status per stage, and
 * issues inserted or moved to another stage without naming a status land on the stage's first active status.
 */
export const projectStatuses = pgTable('project_statuses', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(),
  name: text().notNull(), stage: text().$type<IssueStatus>().notNull(), color: text().$type<ProjectStatusColor>().notNull(),
  position: integer().notNull(), description: text().notNull().default(''), archived: boolean().notNull().default(false),
  /** Who handles work in this status; work entering it takes this role, so later changes here do not reach it. */
  handlerRole: text('handler_role').$type<IssueRole>(),
  /** With nobody in the handler role, work may enter and wait for a member with the duty to claim it. */
  claimable: boolean().notNull().default(false),
  /** What a person moving work here must give: a note, and a text value for each named field. */
  requiresNote: boolean('requires_note').notNull().default(false),
  entryFields: text('entry_fields').array().notNull().default(sql`'{}'::text[]`),
  /** A soft cap on open work in the status: shown and flagged, never enforced. */
  wipLimit: integer('wip_limit'),
  rowVersion: integer('row_version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, (t): PgTableExtraConfigValue[] => [unique().on(t.tenantId, t.id), unique('project_statuses_stage_unique').on(t.tenantId, t.projectId, t.id, t.stage),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  uniqueIndex('project_statuses_name_unique').on(t.tenantId, t.projectId, sql`lower(${t.name})`).where(sql`not ${t.archived}`),
  index('project_statuses_stage_idx').on(t.tenantId, t.projectId, t.stage, t.position),
  check('project_status_stage', sql`${t.stage} in ('triage','backlog','planned','active','review','done','cancelled')`),
  check('project_status_color', sql`${t.color} in ('grey','blue','cyan','green','orange','red','purple','violet','indigo','teal','amber','pink')`),
  check('project_status_name', sql`char_length(${t.name}) between 1 and 30 and ${t.name} = btrim(${t.name})`),
  check('project_status_description', sql`char_length(${t.description}) <= 200`),
  check('project_status_handler_role', sql`${t.handlerRole} is null or ${t.handlerRole} in ('creator','assignee','reviewer','tester','acceptor','releaser')`),
  check('project_status_entry_fields', sql`cardinality(${t.entryFields}) <= 5`),
  check('project_status_wip_limit', sql`${t.wipLimit} is null or ${t.wipLimit} between 1 and 999`),
]);
/**
 * A project's changes to a stage's name or use; a stage without a row keeps its default name, is enabled and has its
 * gates off. Projects created since the gates came in start with rows turning them on for review and done.
 */
export const projectStageSettings = pgTable('project_stage_settings', {
  tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(), stage: text().$type<IssueStatus>().notNull(),
  label: text(), enabled: boolean().notNull().default(true),
  /** Switchable conditions on entering the stage; only review and done use them. */
  gates: jsonb().$type<StageGates>().notNull().default(sql`'{"childrenClosed":false,"linkedBugsClosed":false}'::jsonb`),
}, t => [primaryKey({ columns: [t.tenantId, t.projectId, t.stage] }),
  check('project_stage_setting_gates', sql`jsonb_typeof(${t.gates}->'childrenClosed') = 'boolean' and jsonb_typeof(${t.gates}->'linkedBugsClosed') = 'boolean'
    and ${t.gates} - array['childrenClosed','linkedBugsClosed'] = '{}'::jsonb`),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  check('project_stage_setting_stage', sql`${t.stage} in ('triage','backlog','planned','active','review','done','cancelled')`),
  check('project_stage_setting_optional', sql`${t.enabled} or ${t.stage} in ('triage','review')`),
  check('project_stage_setting_label', sql`${t.label} is null or char_length(${t.label}) between 1 and 20`),
]);
/** Moves linked work to a status when a code or deployment event happens; see `ProjectStatusRuleView`. */
export const projectStatusRules = pgTable('project_status_rules', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(),
  trigger: text().$type<StatusRuleTrigger>().notNull(), environment: text(),
  fromStatusIds: uuid('from_status_ids').array().notNull().default(sql`'{}'::uuid[]`), toStatusId: uuid('to_status_id').notNull(),
  requireAuthorAssignee: boolean('require_author_assignee').notNull().default(true),
  position: integer().notNull(), savedBy: uuid('saved_by').notNull(), rowVersion: integer('row_version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, (t): PgTableExtraConfigValue[] => [unique().on(t.tenantId, t.id),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.toStatusId], foreignColumns: [projectStatuses.tenantId, projectStatuses.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.savedBy], foreignColumns: [people.tenantId, people.id] }),
  check('project_status_rule_trigger', sql`${t.trigger} in ('pr_opened','pr_ready','pr_merged','deployment_succeeded')`),
  check('project_status_rule_environment', sql`${t.environment} is null or (${t.trigger} = 'deployment_succeeded' and char_length(${t.environment}) between 1 and 100)`),
  index('project_status_rules_project_idx').on(t.tenantId, t.projectId, t.position),
]);
/** Default handlers for a status by module, type and label; see `ProjectHandlerRuleView`. */
export const projectHandlerRules = pgTable('project_handler_rules', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(),
  statusId: uuid('status_id').notNull(), moduleId: uuid('module_id'), kind: text().$type<IssueKind>(), label: text(),
  personId: uuid('person_id').notNull(), position: integer().notNull(), rowVersion: integer('row_version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, (t): PgTableExtraConfigValue[] => [unique().on(t.tenantId, t.id),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.statusId], foreignColumns: [projectStatuses.tenantId, projectStatuses.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.moduleId], foreignColumns: [projectModules.tenantId, projectModules.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }),
  check('project_handler_rule_kind', sql`${t.kind} is null or ${t.kind} in ('feature','task','bug')`),
  check('project_handler_rule_label', sql`${t.label} is null or char_length(${t.label}) between 1 and 30`),
  index('project_handler_rules_status_idx').on(t.tenantId, t.statusId, t.position),
]);
/**
 * Deliverables a stage asks for before work leaves it; see `ProjectDeliverableSlotView`. Whether a work item meets a PR
 * slot is computed from its code evidence on every read, so nothing is stored per work item.
 */
export const projectDeliverableSlots = pgTable('project_deliverable_slots', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(),
  stage: text().$type<DeliverableStage>().notNull(), name: text().notNull(), kind: text().$type<DeliverableKind>().notNull(),
  required: boolean().notNull().default(true), description: text().notNull().default(''),
  /** Null applies to every work item type. */
  issueKinds: text('issue_kinds').array().$type<IssueKind[]>(),
  position: integer().notNull(), archived: boolean().notNull().default(false), rowVersion: integer('row_version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, (t): PgTableExtraConfigValue[] => [unique().on(t.tenantId, t.id),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  check('project_deliverable_slot_stage', sql`${t.stage} in ('backlog','planned','active','review')`),
  check('project_deliverable_slot_kind', sql`${t.kind} in ('pull_request','link','attachment')`),
  check('project_deliverable_slot_name', sql`char_length(${t.name}) between 1 and 30`),
  check('project_deliverable_slot_description', sql`char_length(${t.description}) <= 200`),
  check('project_deliverable_slot_issue_kinds', sql`${t.issueKinds} is null or (cardinality(${t.issueKinds}) between 1 and 3 and ${t.issueKinds} <@ array['feature','task','bug']::text[])`),
  index('project_deliverable_slots_project_idx').on(t.tenantId, t.projectId, t.stage, t.position),
]);
/** A project's label library; work items record labels by name, so renaming a label rewrites the items carrying it. */
export const projectLabels = pgTable('project_labels', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(),
  name: text().notNull(), color: text().$type<ProjectStatusColor>().notNull().default('grey'), description: text().notNull().default(''),
  /** Labels sharing a group exclude each other: a work item carries at most one of them. */
  groupName: text('group_name'),
  archived: boolean().notNull().default(false), rowVersion: integer('row_version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, (t): PgTableExtraConfigValue[] => [unique().on(t.tenantId, t.id),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  uniqueIndex('project_labels_name_unique').on(t.tenantId, t.projectId, sql`lower(${t.name})`).where(sql`not ${t.archived}`),
  check('project_label_name', sql`char_length(${t.name}) between 1 and 30 and ${t.name} = btrim(${t.name})`),
  check('project_label_color', sql`${t.color} in ('grey','blue','cyan','green','orange','red','purple','violet','indigo','teal','amber','pink')`),
  check('project_label_description', sql`char_length(${t.description}) <= 200`),
  check('project_label_group', sql`${t.groupName} is null or (char_length(${t.groupName}) between 1 and 20 and ${t.groupName} = btrim(${t.groupName}))`),
]);
/** A project's changes to how a work item type is shown and whether it can be chosen; the types are fixed. */
export const projectKindSettings = pgTable('project_kind_settings', {
  tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(), kind: text().$type<IssueKind>().notNull(),
  label: text(), color: text().$type<ProjectStatusColor>().notNull(), enabled: boolean().notNull().default(true),
}, t => [primaryKey({ columns: [t.tenantId, t.projectId, t.kind] }),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  check('project_kind_setting_kind', sql`${t.kind} in ('feature','task','bug')`),
  check('project_kind_setting_default', sql`${t.enabled} or ${t.kind} <> 'feature'`),
  check('project_kind_setting_label', sql`${t.label} is null or char_length(${t.label}) between 1 and 10`),
  check('project_kind_setting_color', sql`${t.color} in ('grey','blue','cyan','green','orange','red','purple','violet','indigo','teal','amber','pink')`),
]);
/** A project's changes to how a severity level is shown; the levels and their order are fixed. */
export const projectSeveritySettings = pgTable('project_severity_settings', {
  tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(), level: text().$type<IssueSeverity>().notNull(),
  label: text(), color: text().$type<ProjectStatusColor>().notNull(), description: text().notNull().default(''),
}, t => [primaryKey({ columns: [t.tenantId, t.projectId, t.level] }),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  check('project_severity_setting_level', sql`${t.level} in ('blocker','critical','major','minor')`),
  check('project_severity_setting_label', sql`${t.label} is null or char_length(${t.label}) between 1 and 10`),
  check('project_severity_setting_color', sql`${t.color} in ('grey','blue','cyan','green','orange','red','purple','violet','indigo','teal','amber','pink')`),
  check('project_severity_setting_description', sql`char_length(${t.description}) <= 200`),
]);
/** A project's display names for the fixed issue roles; only renamed roles have a row. */
export const projectRoleSettings = pgTable('project_role_settings', {
  tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(), role: text().$type<IssueRole>().notNull(),
  label: text().notNull(),
}, t => [primaryKey({ columns: [t.tenantId, t.projectId, t.role] }),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  check('project_role_setting_role', sql`${t.role} in ('creator','assignee','reviewer','tester','acceptor','releaser')`),
  check('project_role_setting_label', sql`char_length(${t.label}) between 1 and 10`),
]);
/** A project's changes to how a priority level is shown and whether it can be chosen; the levels and their order are fixed. */
export const projectPrioritySettings = pgTable('project_priority_settings', {
  tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(), level: text().$type<IssuePriority>().notNull(),
  label: text(), color: text().$type<ProjectStatusColor>().notNull(), description: text().notNull().default(''),
  enabled: boolean().notNull().default(true),
}, t => [primaryKey({ columns: [t.tenantId, t.projectId, t.level] }),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  check('project_priority_setting_level', sql`${t.level} in ('urgent','high','medium','low','none')`),
  check('project_priority_setting_default', sql`${t.enabled} or ${t.level} <> 'medium'`),
  check('project_priority_setting_label', sql`${t.label} is null or char_length(${t.label}) between 1 and 10`),
  check('project_priority_setting_color', sql`${t.color} in ('grey','blue','cyan','green','orange','red','purple','violet','indigo','teal','amber','pink')`),
  check('project_priority_setting_description', sql`char_length(${t.description}) <= 200`),
]);
/** One person's board choices in one project, visible only to them. */
export const personBoardPreferences = pgTable('person_board_preferences', {
  tenantId: uuid('tenant_id').notNull(), personId: uuid('person_id').notNull(), projectId: uuid('project_id').notNull(),
  cardFields: text('card_fields').array().$type<CardField[]>(),
  hiddenStatusIds: uuid('hidden_status_ids').array().notNull().default(sql`'{}'::uuid[]`),
  collapsedStatusIds: uuid('collapsed_status_ids').array().notNull().default(sql`'{}'::uuid[]`),
  swimlane: text().$type<Swimlane>(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.tenantId, t.personId, t.projectId] }),
  check('person_board_swimlane', sql`${t.swimlane} is null or ${t.swimlane} in ('handler','assignee','priority','kind','module','milestone')`),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }).onDelete('cascade'),
  check('person_board_card_fields', sql`${t.cardFields} is null or ${t.cardFields} <@ array['kind','severity','priority','labels','assignee','handler','due','module','milestone','estimate']::text[]`),
]);
/**
 * A named source, query and display. A project view belongs to its project and shows to its members; a personal
 * view only to its owner. Neither grants any read: running one reads each source project with the viewer's own right.
 */
export const savedViews = pgTable('saved_views', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(),
  scope: text().$type<'project' | 'personal'>().notNull(),
  projectId: uuid('project_id'), ownerId: uuid('owner_id').notNull(),
  name: text().notNull(), description: text().notNull().default(''),
  kind: text().$type<'condition' | 'fixed'>().notNull().default('condition'),
  source: jsonb().$type<ViewSource>().notNull(),
  query: jsonb().$type<ViewQuery>().notNull(),
  display: jsonb().$type<ViewDisplay>().notNull(),
  fixedIssueIds: uuid('fixed_issue_ids').array().notNull().default(sql`'{}'::uuid[]`),
  pinned: boolean().notNull().default(false), rank: integer().notNull().default(0),
  rowVersion: integer('row_version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.ownerId], foreignColumns: [people.tenantId, people.id] }).onDelete('cascade'),
  check('saved_view_scope', sql`(${t.scope} = 'project' and ${t.projectId} is not null) or (${t.scope} = 'personal' and ${t.projectId} is null)`),
  check('saved_view_kind', sql`${t.kind} in ('condition', 'fixed')`),
  check('saved_view_name', sql`char_length(${t.name}) between 1 and 60`),
  check('saved_view_description', sql`char_length(${t.description}) <= 500`),
  check('saved_view_fixed_issues', sql`cardinality(${t.fixedIssueIds}) <= 500 and (${t.kind} = 'fixed' or cardinality(${t.fixedIssueIds}) = 0)`),
  index('saved_views_project_idx').on(t.tenantId, t.projectId).where(sql`${t.projectId} is not null`),
  index('saved_views_owner_idx').on(t.tenantId, t.ownerId),
]);
export const issues = pgTable('issues', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(), teamId: uuid('team_id').notNull(),
  title: text().notNull(), body: text().notNull().default(''), acceptance: text().notNull().default(''), ownerId: uuid('owner_id'),
  priority: text().$type<IssuePriority>().notNull().default('medium'), kind: text().$type<IssueKind>().notNull().default('feature'),
  /** Defects only; the database fills in `major` for a defect without one and clears it for other types. */
  severity: text().$type<IssueSeverity>(),
  estimateHours: doublePrecision('estimate_hours'), status: text().$type<IssueStatus>().notNull().default('triage'), assigneeId: uuid('assignee_id'),
  reviewerId: uuid('reviewer_id'), testerId: uuid('tester_id'), acceptorId: uuid('acceptor_id'), releaserId: uuid('releaser_id'), assignmentStatus: text('assignment_status').$type<AssignmentStatus>(), targetDate: date('target_date'),
  plannedStart: date('planned_start'), plannedEnd: date('planned_end'), proposedDueAt: timestamp('proposed_due_at', { withTimezone: true, mode: 'string' }),
  committedDueAt: timestamp('committed_due_at', { withTimezone: true, mode: 'string' }), responseNote: text('response_note'), blockedReason: text('blocked_reason'),
  actualStartedAt: timestamp('actual_started_at', { withTimezone: true, mode: 'string' }), actualCompletedAt: timestamp('actual_completed_at', { withTimezone: true, mode: 'string' }),
  rowVersion: integer('row_version').notNull().default(1), createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  workflow: jsonb().$type<IssueWorkflow>().notNull().default(sql`'{"preset":"strict","contractVersion":1,"scenarioVersion":1}'::jsonb`),
  /** Number within the project and the display key (`PAY-12`); both are set by the insert trigger. */
  number: integer().notNull().default(0), key: text().notNull().default(''),
  moduleId: uuid('module_id'), milestoneId: uuid('milestone_id'),
  /** Free-form labels; suggestions come from labels already used in the project. */
  labels: text().array().notNull().default(sql`'{}'::text[]`),
  /**
   * People helping with the work beside the assignee, all project members when added. Not a role: no commitment, no
   * capacity, nobody to hand the work to; they watch it and see it among their own work.
   */
  collaboratorIds: uuid('collaborator_ids').array().notNull().default(sql`'{}'::uuid[]`),
  /** Set by the database when omitted; always a status of the issue's project in the issue's stage. */
  statusId: uuid('status_id').notNull().$defaultFn(() => sql`null`),
  /** Manual order within the project, smallest first; new work goes on top. Not a business fact, so no version bump. */
  rank: doublePrecision().notNull().$defaultFn(() => sql`null`),
  /**
   * The role that handles the issue in its current status, taken from the status when the issue entered it, and the
   * person in that role. Both are kept by the database: the handler follows when the role's person changes.
   */
  handlerRole: text('handler_role').$type<IssueRole>(), handlerId: uuid('handler_id'),
  /**
   * The issue this one is a child of, always in the same project. A trigger keeps the tree at most three levels deep
   * and free of cycles, serialising changes within a project so concurrent moves cannot get round it.
   */
  parentId: uuid('parent_id'),
  /**
   * Frozen work is read-only but still visible: every write except commenting and unfreezing is refused. Who froze it
   * and why stay with it until it is unfrozen.
   */
  frozenAt: timestamp('frozen_at', { withTimezone: true, mode: 'string' }), frozenBy: uuid('frozen_by'), frozenReason: text('frozen_reason'),
}, t => [unique().on(t.tenantId, t.id),
  foreignKey({ columns: [t.tenantId, t.frozenBy], foreignColumns: [people.tenantId, people.id], name: 'issues_frozen_by_fk' }),
  check('issue_frozen', sql`(${t.frozenAt} is null) = (${t.frozenBy} is null) and (${t.frozenAt} is null) = (${t.frozenReason} is null)
    and (${t.frozenReason} is null or char_length(${t.frozenReason}) between 1 and 500)`),
  unique('issues_tenant_project_id_unique').on(t.tenantId, t.projectId, t.id),
  foreignKey({ columns: [t.tenantId, t.projectId, t.parentId], foreignColumns: [t.tenantId, t.projectId, t.id], name: 'issues_parent_fk' }),
  check('issue_parent_not_self', sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
  index('issues_parent_idx').on(t.tenantId, t.parentId).where(sql`${t.parentId} is not null`),
  foreignKey({ columns: [t.tenantId, t.handlerId], foreignColumns: [people.tenantId, people.id] }),
  check('issue_handler_role', sql`${t.handlerRole} is null or ${t.handlerRole} in ('creator','assignee','reviewer','tester','acceptor','releaser')`),
  index('issues_handler_idx').on(t.tenantId, t.handlerId).where(sql`${t.handlerId} is not null and ${t.status} not in ('done', 'cancelled')`),
  index('issues_rank_idx').on(t.tenantId, t.projectId, t.rank),
  foreignKey({ columns: [t.tenantId, t.projectId, t.statusId, t.status], foreignColumns: [projectStatuses.tenantId, projectStatuses.projectId, projectStatuses.id, projectStatuses.stage], name: 'issues_status_fk' }),
  check('issue_labels', sql`cardinality(${t.labels}) <= 10`),
  index('issues_labels_idx').using('gin', t.labels),
  check('issue_collaborators', sql`cardinality(${t.collaboratorIds}) <= 10`),
  index('issues_collaborators_idx').using('gin', t.collaboratorIds),
  foreignKey({ columns: [t.tenantId, t.milestoneId], foreignColumns: [milestones.tenantId, milestones.id] }),
  foreignKey({ columns: [t.tenantId, t.moduleId], foreignColumns: [projectModules.tenantId, projectModules.id] }),
  unique('issues_project_number_unique').on(t.tenantId, t.projectId, t.number),
  index('issues_key_idx').on(t.tenantId, t.key),
  foreignKey({ columns: [t.tenantId, t.projectId, t.teamId], foreignColumns: [projects.tenantId, projects.id, projects.teamId] }),
  foreignKey({ columns: [t.tenantId, t.ownerId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [t.tenantId, t.assigneeId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [t.tenantId, t.reviewerId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [t.tenantId, t.acceptorId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [t.tenantId, t.testerId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [t.tenantId, t.releaserId], foreignColumns: [people.tenantId, people.id] }),
  check('issue_status', sql`${t.status} in ('triage','backlog','planned','active','review','done','cancelled')`),
  check('issue_kind', sql`${t.kind} in ('feature','task','bug')`),
  check('issue_severity', sql`(${t.kind} = 'bug') = (${t.severity} is not null) and (${t.severity} is null or ${t.severity} in ('blocker','critical','major','minor'))`), check('issue_priority', sql`${t.priority} in ('urgent','high','medium','low','none')`),
  check('issue_estimate', sql`${t.estimateHours} is null or ${t.estimateHours} > 0 and ${t.estimateHours} <= 168`),
  check('issue_assignment', sql`(${t.assigneeId} is null and ${t.assignmentStatus} is null) or (${t.assigneeId} is not null and ${t.assignmentStatus} in ('pending_ack','accepted','conflict'))`),
  check('issue_plan_range', sql`${t.plannedStart} is null or ${t.plannedEnd} is null or ${t.plannedStart} <= ${t.plannedEnd}`),
  check('issue_workflow', sql`jsonb_typeof(${t.workflow}) = 'object'
    and ${t.workflow} ?& array['preset','contractVersion','scenarioVersion']
    and ${t.workflow} - array['preset','contractVersion','scenarioVersion'] = '{}'::jsonb
    and ${t.workflow}->>'preset' in ('strict','simple') and ${t.workflow}->'contractVersion' = '1'::jsonb
    and jsonb_typeof(${t.workflow}->'scenarioVersion') = 'number' and (${t.workflow}->>'scenarioVersion') ~ '^[1-9][0-9]*$'`),
  index('issues_project_idx').on(t.tenantId, t.projectId),
]);
/** Every change of an issue's status, from its creation on; a stage change is a status change. */
export const issueStatusChanges = pgTable('issue_status_changes', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), issueId: uuid('issue_id').notNull(),
  fromStatusId: uuid('from_status_id'), toStatusId: uuid('to_status_id').notNull(),
  fromStage: text('from_stage').$type<IssueStatus>(), toStage: text('to_stage').$type<IssueStatus>().notNull(),
  actorId: uuid('actor_id').notNull(), via: text().$type<DomainEventVia>().notNull(), runId: uuid('run_id'), note: text(),
  fromHandlerId: uuid('from_handler_id'), toHandlerId: uuid('to_handler_id'),
  /** Values given for the entry fields of the status entered, as named then. */
  fields: jsonb().$type<Array<{ label: string; value: string }>>(),
  /** Sent back to where it came from, including a return from review; counted as a send-back on the issue. */
  sentBack: boolean('sent_back').notNull().default(false),
  /** Why the work was terminated, on the change into the cancelled stage; the explanation, if any, is the note. */
  cancelReason: text('cancel_reason').$type<IssueCancelReason>(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [
  check('issue_status_change_cancel_reason', sql`${t.cancelReason} is null or (${t.toStage} = 'cancelled'
    and ${t.cancelReason} in ('duplicate','wont_do','cannot_reproduce','superseded','other'))`),
  foreignKey({ columns: [t.tenantId, t.fromHandlerId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [t.tenantId, t.toHandlerId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [t.tenantId, t.issueId], foreignColumns: [issues.tenantId, issues.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.fromStatusId], foreignColumns: [projectStatuses.tenantId, projectStatuses.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.toStatusId], foreignColumns: [projectStatuses.tenantId, projectStatuses.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.actorId], foreignColumns: [people.tenantId, people.id] }),
  check('issue_status_change_via', sql`${t.via} in ('ui','agent','automation','mcp','webhook','system')`),
  check('issue_status_change_from', sql`(${t.fromStatusId} is null) = (${t.fromStage} is null)`),
  check('issue_status_change_note', sql`${t.note} is null or char_length(${t.note}) <= 2000`),
  index('issue_status_changes_issue_idx').on(t.tenantId, t.issueId, t.createdAt),
]);
/**
 * Who chose to watch a work item (`watching` true) or to stop watching it (`watching` false). The creator, assignee
 * and current handler watch without a row; a row with `watching` false is how they opt out.
 */
export const issueWatchers = pgTable('issue_watchers', {
  tenantId: uuid('tenant_id').notNull(), issueId: uuid('issue_id').notNull(), personId: uuid('person_id').notNull(),
  watching: boolean().notNull(),
  /** Why they watch without having chosen to: they were mentioned, or they took part in the discussion. Null is a choice. */
  reason: text().$type<'mentioned' | 'commented'>(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.tenantId, t.issueId, t.personId] }),
  check('issue_watcher_reason', sql`${t.reason} is null or (${t.watching} and ${t.reason} in ('mentioned','commented'))`),
  foreignKey({ columns: [t.tenantId, t.issueId], foreignColumns: [issues.tenantId, issues.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }).onDelete('cascade'),
  index('issue_watchers_person_idx').on(t.tenantId, t.personId).where(sql`${t.watching}`),
]);
/**
 * Who silenced a work item on Feishu: nothing about it reaches them there except being mentioned; their in-app inbox
 * still gets everything. Independent of watching.
 */
export const issueFeishuMutes = pgTable('issue_feishu_mutes', {
  tenantId: uuid('tenant_id').notNull(), issueId: uuid('issue_id').notNull(), personId: uuid('person_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.tenantId, t.issueId, t.personId] }),
  foreignKey({ columns: [t.tenantId, t.issueId], foreignColumns: [issues.tenantId, issues.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }).onDelete('cascade'),
]);
/** A nudge sent to whoever handles a work item; one per person and item within 24 hours. */
export const issueNudges = pgTable('issue_nudges', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), issueId: uuid('issue_id').notNull(),
  senderId: uuid('sender_id').notNull(), recipientId: uuid('recipient_id').notNull(), message: text().notNull().default(''),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [
  foreignKey({ columns: [t.tenantId, t.issueId], foreignColumns: [issues.tenantId, issues.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.senderId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [t.tenantId, t.recipientId], foreignColumns: [people.tenantId, people.id] }),
  check('issue_nudge_message', sql`char_length(${t.message}) <= 200`),
  index('issue_nudges_sender_idx').on(t.tenantId, t.issueId, t.senderId, t.createdAt),
]);
/**
 * Where a work item was moved from. A project never gives a number out twice, so the project and number it left keep
 * finding it (`BUG-12` after it became `PAY-3`), even after either project is re-keyed.
 */
export const issueMoves = pgTable('issue_moves', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), issueId: uuid('issue_id').notNull(),
  fromProjectId: uuid('from_project_id').notNull(), fromNumber: integer('from_number').notNull(),
  toProjectId: uuid('to_project_id').notNull(), toNumber: integer('to_number').notNull(),
  movedBy: uuid('moved_by').notNull(), movedAt: timestamp('moved_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [
  unique('issue_moves_from_unique').on(t.tenantId, t.fromProjectId, t.fromNumber),
  foreignKey({ columns: [t.tenantId, t.issueId], foreignColumns: [issues.tenantId, issues.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.fromProjectId], foreignColumns: [projects.tenantId, projects.id] }),
  foreignKey({ columns: [t.tenantId, t.toProjectId], foreignColumns: [projects.tenantId, projects.id] }),
  foreignKey({ columns: [t.tenantId, t.movedBy], foreignColumns: [people.tenantId, people.id] }),
  check('issue_move_projects', sql`${t.fromProjectId} <> ${t.toProjectId}`),
  index('issue_moves_issue_idx').on(t.tenantId, t.issueId),
]);
export const issueFeatureHistories = pgTable('issue_feature_histories', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), issueId: uuid('issue_id').notNull(),
  version: integer().notNull(), title: text().notNull(), body: text().notNull(), acceptance: text().notNull(),
  createdBy: uuid('created_by').notNull(), approvedBy: uuid('approved_by'), approvedAt: timestamp('approved_at', { withTimezone: true, mode: 'string' }),
  wasCurrent: boolean('was_current').notNull().default(false), createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [unique().on(t.tenantId, t.id), unique().on(t.tenantId, t.issueId, t.version),
  foreignKey({ columns: [t.tenantId, t.issueId], foreignColumns: [issues.tenantId, issues.id] }),
  foreignKey({ columns: [t.tenantId, t.createdBy], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [t.tenantId, t.approvedBy], foreignColumns: [people.tenantId, people.id] }),
]);
export const issueFeatureHistoryLinks = pgTable('issue_feature_history_links', {
  tenantId: uuid('tenant_id').notNull(), issueId: uuid('issue_id').notNull(), featureIssueId: uuid('feature_issue_id').notNull(), featureHistoryId: uuid('feature_history_id').notNull(),
}, t => [primaryKey({ columns: [t.tenantId, t.issueId, t.featureHistoryId] }),
  foreignKey({ columns: [t.tenantId, t.issueId], foreignColumns: [issues.tenantId, issues.id] }),
  foreignKey({ columns: [t.tenantId, t.featureIssueId], foreignColumns: [issues.tenantId, issues.id] }),
  foreignKey({ columns: [t.tenantId, t.featureHistoryId], foreignColumns: [issueFeatureHistories.tenantId, issueFeatureHistories.id] }),
  index('issue_feature_history_feature_idx').on(t.tenantId, t.featureIssueId),
]);
export const issueDependencies = pgTable('issue_dependencies', {
  tenantId: uuid('tenant_id').notNull(), issueId: uuid('issue_id').notNull(), dependsOnIssueId: uuid('depends_on_issue_id').notNull(),
  kind: text().$type<'blocks' | 'relates'>().notNull(),
}, t => [primaryKey({ columns: [t.tenantId, t.issueId, t.dependsOnIssueId] }),
  foreignKey({ columns: [t.tenantId, t.issueId], foreignColumns: [issues.tenantId, issues.id] }),
  foreignKey({ columns: [t.tenantId, t.dependsOnIssueId], foreignColumns: [issues.tenantId, issues.id] }),
  check('issue_dependency_kind', sql`${t.kind} in ('blocks','relates')`),
  check('issue_dependency_not_self', sql`${t.issueId} <> ${t.dependsOnIssueId}`),
  index('issue_dependencies_source_idx').on(t.tenantId, t.issueId),
]);
export const allocations = pgTable('allocations', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), issueId: uuid('issue_id').notNull(),
  personId: uuid('person_id').notNull(), weekStart: date('week_start').notNull(), hours: doublePrecision().notNull(),
  state: text().$type<'tentative' | 'confirmed'>().notNull(),
}, t => [unique().on(t.tenantId, t.issueId),
  foreignKey({ columns: [t.tenantId, t.issueId], foreignColumns: [issues.tenantId, issues.id] }),
  foreignKey({ columns: [t.tenantId, t.personId, t.weekStart], foreignColumns: [capacityWindows.tenantId, capacityWindows.personId, capacityWindows.weekStart] }),
  check('allocation_hours', sql`${t.hours} > 0 and ${t.hours} <= 168`), check('allocation_state', sql`${t.state} in ('tentative','confirmed')`),
  index('allocation_window_idx').on(t.tenantId, t.personId, t.weekStart),
]);
export const issueCommitments = pgTable('issue_commitments', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), issueId: uuid('issue_id').notNull(), personId: uuid('person_id').notNull(),
  weekStart: date('week_start').notNull(), hours: doublePrecision().notNull(), dueAt: timestamp('due_at', { withTimezone: true, mode: 'string' }).notNull(),
  plannedStart: date('planned_start'), plannedEnd: date('planned_end'), state: text().$type<'pending_ack' | 'committed' | 'conflicted' | 'superseded' | 'cancelled'>().notNull(),
  reason: text().notNull(), approvedBy: uuid('approved_by'), acceptedAt: timestamp('accepted_at', { withTimezone: true, mode: 'string' }),
  supersededAt: timestamp('superseded_at', { withTimezone: true, mode: 'string' }), createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [unique().on(t.tenantId, t.id),
  foreignKey({ columns: [t.tenantId, t.issueId], foreignColumns: [issues.tenantId, issues.id] }),
  foreignKey({ columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [t.tenantId, t.approvedBy], foreignColumns: [people.tenantId, people.id] }),
  check('issue_commitment_hours', sql`${t.hours} > 0 and ${t.hours} <= 168`),
  check('issue_commitment_state', sql`${t.state} in ('pending_ack','committed','conflicted','superseded','cancelled')`),
  index('issue_commitments_issue_idx').on(t.tenantId, t.issueId),
]);
export const workIntakes = pgTable('work_intakes', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(), title: text().notNull(), body: text().notNull().default(''),
  requestedDate: date('requested_date'), createdBy: uuid('created_by').notNull(), status: text().$type<'open' | 'accepted' | 'rejected' | 'deferred'>().notNull().default('open'),
  issueId: uuid('issue_id'), responseNote: text('response_note'), rowVersion: integer('row_version').notNull().default(1), createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [unique().on(t.tenantId, t.id), unique().on(t.tenantId, t.issueId),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }),
  foreignKey({ columns: [t.tenantId, t.createdBy], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [t.tenantId, t.issueId], foreignColumns: [issues.tenantId, issues.id] }),
  check('work_intake_status', sql`${t.status} in ('open','accepted','rejected','deferred')`),
  index('work_intakes_project_idx').on(t.tenantId, t.projectId),
]);
export const runs = pgTable('runs', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), actorId: uuid('actor_id').notNull(),
  jobId: uuid('job_id'),
  scope: jsonb().$type<AssistantScope | null>(),
  scopeVersion: integer('scope_version').notNull().default(1),
  target: jsonb().$type<ResourceRef | null>(),
  artifacts: jsonb().$type<ResourceRef[]>().notNull().default(sql`'[]'::jsonb`),
  capabilitySnapshot: jsonb('capability_snapshot').$type<AssistantCapabilitySnapshot | null>(),
  task: jsonb().$type<AssistantTaskInput | null>(),
  prompt: text().notNull(), status: text().$type<RunStatus>().notNull().default('queued'), attempt: integer().notNull().default(0),
  executionToken: uuid('execution_token'), resultText: text('result_text'), error: text(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [unique().on(t.tenantId, t.id),
  foreignKey({ columns: [t.tenantId, t.actorId], foreignColumns: [people.tenantId, people.id] }),
  check('run_status', sql`${t.status} in ('queued','running','succeeded','failed','cancelled')`),
  check('runs_scope_version', sql`${t.scopeVersion} > 0`),
  check('runs_scope_object', sql`${t.scope} is null or jsonb_typeof(${t.scope}) = 'object'`),
  check('runs_target_object', sql`${t.target} is null or jsonb_typeof(${t.target}) = 'object'`),
  check('runs_artifacts_array', sql`jsonb_typeof(${t.artifacts}) = 'array'`),
  index('runs_target_idx').using('gin', t.target),
]);
export const proposals = pgTable('proposals', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), projectId: uuid('project_id').notNull(), createdBy: uuid('created_by').notNull(), runId: uuid('run_id'),
  content: jsonb().$type<ProposalContent>().notNull(), contentHash: text('content_hash').notNull(), version: integer().notNull().default(1),
  status: text().$type<'pending' | 'applied' | 'rejected'>().notNull().default('pending'),
  workEpoch: integer('work_epoch'),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(), approvedBy: uuid('approved_by'),
  approvedAt: timestamp('approved_at', { withTimezone: true, mode: 'string' }), executedAt: timestamp('executed_at', { withTimezone: true, mode: 'string' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [unique().on(t.tenantId, t.id), unique().on(t.tenantId, t.runId),
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }),
  foreignKey({ columns: [t.tenantId, t.createdBy], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [t.tenantId, t.approvedBy], foreignColumns: [people.tenantId, people.id] }),
  foreignKey({ columns: [t.tenantId, t.runId], foreignColumns: [runs.tenantId, runs.id] }),
  check('proposal_status', sql`${t.status} in ('pending','applied','rejected')`),
  check('proposal_work_epoch', sql`${t.workEpoch} is null or ${t.workEpoch} > 0`),
]);
export const auditEvents = pgTable('audit_events', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), actorId: uuid('actor_id').notNull(),
  action: text().notNull(), entityId: uuid('entity_id').notNull(), details: jsonb().$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [foreignKey({ columns: [t.tenantId, t.actorId], foreignColumns: [people.tenantId, people.id] })]);
export const notifications = pgTable('notifications', {
  id: uuid().defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), personId: uuid('person_id').notNull(),
  source: jsonb().$type<NotificationSource>().notNull(), eventKey: text('event_key').notNull(),
  kind: text().notNull(), message: text().notNull(), readAt: timestamp('read_at', { withTimezone: true, mode: 'string' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [unique().on(t.tenantId, t.personId, t.eventKey),
  foreignKey({ columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }),
  check('notifications_source_object', sql`jsonb_typeof(${t.source}) = 'object'`),
]);
export const runEvents = pgTable('run_events', {
  id: bigserial({ mode: 'number' }).primaryKey(), tenantId: uuid('tenant_id').notNull(), runId: uuid('run_id').notNull(),
  type: text().notNull(), payload: jsonb().$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [foreignKey({ columns: [t.tenantId, t.runId], foreignColumns: [runs.tenantId, runs.id] }), index('run_events_cursor_idx').on(t.tenantId, t.runId, t.id)]);
export const sessions = pgTable('sessions', {
  tokenHash: text('token_hash').primaryKey(), tenantId: uuid('tenant_id').notNull(), personId: uuid('person_id').notNull(), csrfToken: text('csrf_token').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [foreignKey({ columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] })]);
export const feishuUserCredentials = pgTable('feishu_user_credentials', {
  tenantId: uuid('tenant_id').notNull(), personId: uuid('person_id').notNull(),
  accessTokenEncrypted: text('access_token_encrypted').notNull(),
  accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true, mode: 'string' }).notNull(),
  refreshTokenEncrypted: text('refresh_token_encrypted'),
  refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true, mode: 'string' }),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.tenantId, t.personId] }),
  foreignKey({ columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }),
]);
export const oauthStates = pgTable('oauth_states', {
  stateHash: text('state_hash').primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
});
