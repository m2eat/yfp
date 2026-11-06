import { z } from 'zod';

const resourceKey = z.string().regex(/^[a-z][a-z0-9-]*$/).max(100);

export const resourceRefSchema = z.object({
  owner: resourceKey,
  type: resourceKey,
  id: z.string().min(1).max(300),
  contractVersion: z.number().int().positive(),
}).strict();
export type ResourceRef = z.infer<typeof resourceRefSchema>;

export const notificationSourceSchema = z.object({
  resource: resourceRefSchema,
  version: z.number().int().positive().nullable(),
  data: z.record(z.string(), z.unknown()),
}).strict();
export type NotificationSource = z.infer<typeof notificationSourceSchema>;

export function sameResource(left: ResourceRef, right: ResourceRef): boolean {
  return left.owner === right.owner && left.type === right.type && left.id === right.id
    && left.contractVersion === right.contractVersion;
}
