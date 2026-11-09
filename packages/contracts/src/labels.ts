import { z } from 'zod';
import { projectStatusColors, type ProjectStatusColor } from './project-statuses.js';

/** A label in a project's library; work items record labels by name. */
export type ProjectLabelView = {
  id: string; projectId: string; name: string; color: ProjectStatusColor; description: string; archived: boolean; rowVersion: number;
  /** Labels in the same group exclude each other on a work item; null for an ungrouped label. */
  group: string | null;
  /** Work items in the project carrying the label. */
  issueCount: number;
};
export type ProjectLabelLibraryView = {
  projectId: string; canEdit: boolean;
  /** Whether a new name typed on a work item joins the library; otherwise only active library labels can be chosen. */
  freeLabels: boolean;
  labels: ProjectLabelView[];
};

const labelName = z.string().trim().min(1).max(30);
const labelColor = z.enum(projectStatusColors);
const labelDescription = z.string().trim().max(200);
/** An empty group means none. */
const labelGroup = z.string().trim().max(20).nullable().transform(value => value ? value : null);

export const projectLabelCreateInputSchema = z.object({
  name: labelName, color: labelColor.default('grey'), description: labelDescription.default(''), group: labelGroup.default(null),
}).strict();
export type ProjectLabelCreateInput = z.input<typeof projectLabelCreateInputSchema>;
/** Renaming updates every work item carrying the label. */
export const projectLabelUpdateInputSchema = z.object({
  version: z.number().int().positive(), name: labelName.optional(), color: labelColor.optional(), description: labelDescription.optional(),
  group: labelGroup.optional(),
}).strict().refine(input => Object.keys(input).length > 1, '请至少修改一项');
export type ProjectLabelUpdateInput = z.input<typeof projectLabelUpdateInputSchema>;
export const projectLabelVersionInputSchema = z.object({ version: z.number().int().positive() }).strict();
export type ProjectLabelVersionInput = z.input<typeof projectLabelVersionInputSchema>;
/** Replaces the label by `intoLabelId` on every work item, then removes it from the library. */
export const projectLabelMergeInputSchema = z.object({ version: z.number().int().positive(), intoLabelId: z.uuid() }).strict();
export type ProjectLabelMergeInput = z.input<typeof projectLabelMergeInputSchema>;
export const projectLabelSettingsInputSchema = z.object({ freeLabels: z.boolean() }).strict();
export type ProjectLabelSettingsInput = z.input<typeof projectLabelSettingsInputSchema>;
