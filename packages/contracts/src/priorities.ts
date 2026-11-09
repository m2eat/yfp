import { z } from 'zod';

/** Fixed priority levels, most urgent first; projects may relabel them but never change their order. */
export const issuePriorities = ['urgent', 'high', 'medium', 'low', 'none'] as const;
export const issuePrioritySchema = z.enum(issuePriorities);
export type IssuePriority = z.infer<typeof issuePrioritySchema>;
export const issuePriorityLabels: Record<IssuePriority, string> = { urgent: '紧急', high: '高', medium: '中', low: '低', none: '无' };

/** Records kept from before the five levels (plan baselines) say `normal`, which is today's `medium`. */
export type RecordedIssuePriority = IssuePriority | 'normal';
export function currentIssuePriority(value: RecordedIssuePriority): IssuePriority {
  return value === 'normal' ? 'medium' : value;
}
