import { z } from 'zod';
import { issueKindSchema, type IssueKind } from './issue-kinds.js';

/** Code and deployment events a status rule can react to. */
export const statusRuleTriggers = ['pr_opened', 'pr_ready', 'pr_merged', 'deployment_succeeded'] as const;
export const statusRuleTriggerSchema = z.enum(statusRuleTriggers);
export type StatusRuleTrigger = z.infer<typeof statusRuleTriggerSchema>;
export const statusRuleTriggerLabels: Record<StatusRuleTrigger, string> = {
  pr_opened: 'PR 打开', pr_ready: 'PR 就绪', pr_merged: 'PR 合并', deployment_succeeded: '部署成功',
};

/**
 * Moves linked work to `toStatusId` (an active or review status) when the trigger happens, for work in one of
 * `fromStatusIds` (any status when empty). It runs as the project manager who saved it last.
 */
export type ProjectStatusRuleView = {
  id: string; projectId: string; trigger: StatusRuleTrigger;
  /** Deployment rules only: the environment name to match; null matches every environment. */
  environment: string | null;
  fromStatusIds: string[]; toStatusId: string;
  /** PR rules only: act only when the PR author's linked account is the work's assignee. */
  requireAuthorAssignee: boolean;
  position: number; savedById: string; savedByName: string; rowVersion: number;
};

const ruleFields = {
  trigger: statusRuleTriggerSchema,
  environment: z.string().trim().max(100).nullable().transform(value => value ? value : null),
  fromStatusIds: z.array(z.uuid()).max(50).refine(ids => new Set(ids).size === ids.length, '来源状态不能重复'),
  toStatusId: z.uuid(),
  requireAuthorAssignee: z.boolean(),
};
export const projectStatusRuleInputSchema = z.object({
  ...ruleFields, environment: ruleFields.environment.default(null), fromStatusIds: ruleFields.fromStatusIds.default([]),
  requireAuthorAssignee: ruleFields.requireAuthorAssignee.default(true),
}).strict();
export type ProjectStatusRuleInput = z.input<typeof projectStatusRuleInputSchema>;
export const projectStatusRuleUpdateInputSchema = z.object({ version: z.number().int().positive(), ...ruleFields }).strict();
export type ProjectStatusRuleUpdateInput = z.input<typeof projectStatusRuleUpdateInputSchema>;
export const projectStatusRuleDeleteInputSchema = z.object({ version: z.number().int().positive() }).strict();
export type ProjectStatusRuleDeleteInput = z.input<typeof projectStatusRuleDeleteInputSchema>;
/** The new order of all the project's rules; the first matching rule is the one that runs. */
export const projectStatusRuleReorderInputSchema = z.object({
  ruleIds: z.array(z.uuid()).max(50).refine(ids => new Set(ids).size === ids.length, '规则不能重复'),
}).strict();
export type ProjectStatusRuleReorderInput = z.input<typeof projectStatusRuleReorderInputSchema>;

/**
 * Who handles work entering `statusId` when nobody holds its handler role and the move names nobody: the first rule
 * whose conditions all match (an empty condition matches anything).
 */
export type ProjectHandlerRuleView = {
  id: string; statusId: string; moduleId: string | null; kind: IssueKind | null; label: string | null;
  personId: string; personName: string; position: number; rowVersion: number;
};
const handlerRuleFields = {
  moduleId: z.uuid().nullable(), kind: issueKindSchema.nullable(),
  label: z.string().trim().max(30).nullable().transform(value => value ? value : null), personId: z.uuid(),
};
export const projectHandlerRuleInputSchema = z.object({
  statusId: z.uuid(), ...handlerRuleFields,
  moduleId: handlerRuleFields.moduleId.default(null), kind: handlerRuleFields.kind.default(null), label: handlerRuleFields.label.default(null),
}).strict();
export type ProjectHandlerRuleInput = z.input<typeof projectHandlerRuleInputSchema>;
export const projectHandlerRuleUpdateInputSchema = z.object({ version: z.number().int().positive(), ...handlerRuleFields }).strict();
export type ProjectHandlerRuleUpdateInput = z.input<typeof projectHandlerRuleUpdateInputSchema>;
