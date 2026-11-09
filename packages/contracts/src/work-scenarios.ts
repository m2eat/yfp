import { z } from 'zod';

export const workScenarioPresetSchema = z.enum(['strict', 'simple']);
export const workScenarioFieldSchema = z.enum(['priority', 'targetDate', 'acceptance']);
export const workScenarioCheckSchema = z.enum(['overdue', 'blocked', 'unassigned', 'intake', 'review', 'capacity', 'dependency', 'report', 'handoff', 'wip']);
export const workScenarioViewKindSchema = z.enum(['table', 'board', 'gantt']);
export type WorkScenarioPreset = z.infer<typeof workScenarioPresetSchema>;
export type WorkScenarioField = z.infer<typeof workScenarioFieldSchema>;
export type WorkScenarioCheck = z.infer<typeof workScenarioCheckSchema>;

export const workScenarioSettingsSchema = z.object({
  preset: workScenarioPresetSchema,
  defaultView: workScenarioViewKindSchema,
  visibleFields: z.array(workScenarioFieldSchema).max(3).refine(values => new Set(values).size === values.length, '显示字段不能重复'),
  enabledChecks: z.array(workScenarioCheckSchema).max(workScenarioCheckSchema.options.length).refine(values => new Set(values).size === values.length, '检查规则不能重复'),
}).strict().refine(value => value.preset !== 'strict' || value.visibleFields.includes('acceptance'), '严格安排必须显示验收标准');
export type WorkScenarioSettings = z.infer<typeof workScenarioSettingsSchema>;
export type WorkScenario = WorkScenarioSettings & { version: number };
export type WorkScenarioView = WorkScenario & { projectId: string; canEdit: boolean };

export const workScenarioUpdateInputSchema = z.object({
  expectedVersion: z.number().int().positive(),
  settings: workScenarioSettingsSchema,
  reason: z.string().trim().min(1).max(2_000),
}).strict();
export type WorkScenarioUpdateInput = z.infer<typeof workScenarioUpdateInputSchema>;

export const issueWorkflowSchema = z.object({
  preset: workScenarioPresetSchema,
  contractVersion: z.literal(1),
  scenarioVersion: z.number().int().positive(),
}).strict();
export type IssueWorkflow = z.infer<typeof issueWorkflowSchema>;

export const issueWorkflowMigrationInputSchema = z.object({
  version: z.number().int().positive(),
  scenarioVersion: z.number().int().positive(),
  reason: z.string().trim().min(1).max(2_000),
}).strict();
export type IssueWorkflowMigrationInput = z.infer<typeof issueWorkflowMigrationInputSchema>;

export const simpleIssueAssignmentInputSchema = z.object({
  version: z.number().int().positive(),
  personId: z.uuid(),
  reason: z.string().trim().min(1).max(2_000),
}).strict();
export type SimpleIssueAssignmentInput = z.infer<typeof simpleIssueAssignmentInputSchema>;

export function workScenarioDefaults(preset: WorkScenarioPreset): WorkScenarioSettings {
  return preset === 'strict'
    ? { preset, defaultView: 'table', visibleFields: ['priority', 'targetDate', 'acceptance'], enabledChecks: ['overdue', 'blocked', 'unassigned', 'intake', 'review', 'capacity', 'dependency', 'report', 'handoff', 'wip'] }
    : { preset, defaultView: 'board', visibleFields: ['priority', 'targetDate'], enabledChecks: ['overdue', 'blocked', 'unassigned', 'intake', 'dependency', 'report', 'handoff', 'wip'] };
}

export const workWorkflowDefinitions = {
  strict: {
    label: '严格安排',
    statuses: ['triage', 'backlog', 'planned', 'active', 'review', 'done', 'cancelled'],
    requiresCapacityApproval: true,
    requiresReview: true,
    completionRole: 'acceptor_or_manager',
  },
  simple: {
    label: '简洁协作',
    statuses: ['backlog', 'planned', 'active', 'done', 'cancelled'],
    requiresCapacityApproval: false,
    requiresReview: false,
    completionRole: 'assignee',
  },
} as const;
