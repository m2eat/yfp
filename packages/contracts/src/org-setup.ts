import { z } from 'zod';
import { dutySchema } from './issue-roles.js';
import { projectStatusColors } from './project-statuses.js';

/**
 * The organization setup manifest (F1.6a): what an organization administrator wants the organization to look like,
 * written with natural keys instead of ids, planned against the current state and applied in one go. Fields left out
 * keep their current values; nothing the manifest omits is removed, archived or deactivated.
 *
 * References: positions, grades, teams and departments by name; projects by their key prefix; people by Feishu open_id
 * (`ou_…`) or by a name that only one person has.
 */

const text = (max: number) => z.string().trim().max(max);
const name = (max: number) => text(max).min(1);
const date = z.iso.date();
/** A person: their Feishu open_id (`ou_…`) or a name only one person in the organization has. */
const personRef = name(200);
const projectKey = z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9]{1,9}$/, '项目编号前缀须为 2–10 位大写字母或数字，并以字母开头');
const skills = z.array(name(80)).max(30);

export const orgSetupPositionSchema = z.object({
  name: name(60),
  description: text(500).optional(),
  defaultDuties: z.array(dutySchema).max(6).optional(),
  skills: skills.optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
}).strict();

export const orgSetupGradeSchema = z.object({
  name: name(40),
  rank: z.number().int().min(0).max(1000),
  description: text(500).optional(),
}).strict();

export const orgSetupPersonSchema = z.object({
  /** Who: an open_id (required to provision someone new) or a unique name of someone already here. */
  person: personRef,
  /** The name for someone new, or a new name for someone already here. */
  name: name(100).optional(),
  jobTitle: text(100).optional(),
  skills: skills.optional(),
  responsibilities: text(2000).optional(),
  position: name(60).nullable().optional(),
  grade: name(40).nullable().optional(),
  /** Another person, `directory` to follow the Feishu leader, or null for no manager. */
  manager: personRef.nullable().optional(),
  weeklyHours: z.number().min(0).max(168).nullable().optional(),
}).strict();

export const orgSetupTeamSchema = z.object({
  name: name(200),
  leader: personRef.nullable().optional(),
  department: name(200).nullable().optional(),
}).strict();

export const orgSetupMemberSchema = z.object({
  person: personRef,
  role: z.enum(['manager', 'member']),
  duties: z.array(dutySchema).max(6).optional(),
  responsibleModules: text(1000).optional(),
  acceptingWork: z.boolean().optional(),
  includeDescendants: z.boolean().optional(),
}).strict().refine(member => member.role === 'manager' || member.includeDescendants !== true, '只有项目负责人可以获得子项目管理范围');

export const orgSetupLabelSchema = z.object({
  name: name(30),
  color: z.enum(projectStatusColors).optional(),
  description: text(200).optional(),
  group: text(20).nullable().optional(),
}).strict();

export const orgSetupMilestoneSchema = z.object({
  name: name(80),
  dueDate: date,
  description: text(1000).optional(),
}).strict();

export const orgSetupModuleSchema = z.object({
  name: name(60),
  description: text(500).optional(),
  owner: personRef.nullable().optional(),
  reviewer: personRef.nullable().optional(),
  repoPaths: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
}).strict();

export const orgSetupProjectSchema = z.object({
  key: projectKey,
  name: name(200).optional(),
  description: text(4000).optional(),
  /** Required to create the project. */
  team: name(200).optional(),
  /** The parent project's key, or null for a top-level project. */
  parent: projectKey.nullable().optional(),
  status: z.enum(['planning', 'active', 'paused']).optional(),
  lead: personRef.nullable().optional(),
  startDate: date.nullable().optional(),
  endDate: date.nullable().optional(),
  goal: text(500).optional(),
  members: z.array(orgSetupMemberSchema).max(500).optional(),
  /** Whether a new name typed on a work item joins the label library. */
  freeLabels: z.boolean().optional(),
  labels: z.array(orgSetupLabelSchema).max(200).optional(),
  milestones: z.array(orgSetupMilestoneSchema).max(200).optional(),
  modules: z.array(orgSetupModuleSchema).max(200).optional(),
}).strict();

export const orgSetupManifestSchema = z.object({
  positions: z.array(orgSetupPositionSchema).max(500).optional(),
  grades: z.array(orgSetupGradeSchema).max(200).optional(),
  people: z.array(orgSetupPersonSchema).max(5000).optional(),
  teams: z.array(orgSetupTeamSchema).max(500).optional(),
  projects: z.array(orgSetupProjectSchema).max(1000).optional(),
}).strict();

export type OrgSetupManifest = z.output<typeof orgSetupManifestSchema>;
export type OrgSetupManifestInput = z.input<typeof orgSetupManifestSchema>;
export type OrgSetupProject = z.output<typeof orgSetupProjectSchema>;

export const orgSetupApplyInputSchema = z.object({
  manifest: orgSetupManifestSchema,
  /** The `planHash` of the plan the administrator reviewed; applying is refused when the plan would now differ. */
  planHash: z.string().regex(/^[0-9a-f]{64}$/, 'planHash 无效'),
}).strict();
export type OrgSetupApplyInput = z.input<typeof orgSetupApplyInputSchema>;

export type OrgSetupEntity = 'position' | 'grade' | 'person' | 'team' | 'project' | 'member' | 'label' | 'label_settings' | 'milestone' | 'module';

/** One planned change: what is created or changed, and for a change the fields with their current and wanted values. */
export type OrgSetupStepView = {
  action: 'create' | 'update';
  entity: OrgSetupEntity;
  /** Where it lives, for project-owned entities: the project key. */
  project: string | null;
  /** The natural key, as written in the manifest. */
  key: string;
  changes: Array<{ field: string; from: unknown; to: unknown }>;
};

/** A manifest entry that cannot be applied, with where it is in the manifest. */
export type OrgSetupProblemView = { path: string; message: string };

export type OrgSetupPlanView = {
  steps: OrgSetupStepView[];
  /** Entries already as wanted. */
  unchanged: number;
  problems: OrgSetupProblemView[];
  /** Counts per entity and action, e.g. `{ project: { create: 2, update: 1 } }`. */
  counts: Partial<Record<OrgSetupEntity, { create: number; update: number }>>;
  /** Fixes this plan: pass it to apply. Null when the plan has problems and cannot be applied. */
  planHash: string | null;
  summary: string;
};

export type OrgSetupApplyResultView = {
  status: 'applied' | 'partial';
  /** Steps completed, in order. */
  done: number;
  total: number;
  /** The step that failed and why, when stopped early; rerun plan and apply after fixing it. */
  failed: { step: OrgSetupStepView; code: string; message: string } | null;
  summary: string;
};
