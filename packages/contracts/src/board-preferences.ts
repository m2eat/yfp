import { z } from 'zod';

/** Fields a work card can show besides its key and title. */
export const cardFields = ['kind', 'severity', 'priority', 'labels', 'assignee', 'handler', 'due', 'module', 'milestone', 'estimate'] as const;
export type CardField = typeof cardFields[number];
export const cardFieldLabels: Record<CardField, string> = {
  kind: '类型', severity: '严重程度', priority: '优先级', labels: '标签', assignee: '负责人', handler: '当前处理人', due: '截止', module: '模块', milestone: '里程碑', estimate: '估算',
};
const cardFieldListSchema = z.array(z.enum(cardFields)).max(cardFields.length).refine(fields => new Set(fields).size === fields.length, '字段不能重复');

/** The project's card fields and the viewer's own choices; `fields` is what the viewer's board shows. */
export type BoardPreferencesView = {
  projectId: string;
  /** Set by a project manager; until then derived from the project's scenario. */
  projectFields: CardField[];
  /** The viewer's own card fields, or null to follow the project. */
  personalFields: CardField[] | null;
  fields: CardField[];
  hiddenStatusIds: string[];
  collapsedStatusIds: string[];
  canEditProject: boolean;
};

export const projectCardFieldsInputSchema = z.object({ fields: cardFieldListSchema }).strict();
export type ProjectCardFieldsInput = z.input<typeof projectCardFieldsInputSchema>;
/** Only the viewer sees these; null fields follow the project again. */
export const personalBoardPreferencesInputSchema = z.object({
  fields: cardFieldListSchema.nullable(),
  hiddenStatusIds: z.array(z.uuid()).max(50),
  collapsedStatusIds: z.array(z.uuid()).max(50),
}).strict();
export type PersonalBoardPreferencesInput = z.input<typeof personalBoardPreferencesInputSchema>;
