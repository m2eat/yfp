import { z } from 'zod';
import type { MembershipInput } from './index.js';
import type { ReportSettingsInput } from './reports.js';

const idSchema = z.uuid();

export const authorizationResourceActionSchema = z.enum(['query', 'single', 'write', 'reference', 'history']);
export const authorizationRoleActionSchema = z.enum(['query', 'single', 'write', 'reference', 'history', 'manage']);
export const authorizationGrantStatusSchema = z.enum(['current', 'scheduled', 'historical', 'expired', 'inactive']);

export const authorizationRoleViewSchema = z.object({
  key: z.string().min(1),
  name: z.string().min(1),
  owner: z.string().min(1),
  resourceType: z.string().min(1),
  actions: z.array(authorizationRoleActionSchema),
  description: z.string().min(1),
}).strict();

export const authorizationGrantViewSchema = z.object({
  id: idSchema,
  personId: idSchema,
  personName: z.string(),
  roleKey: z.string().min(1),
  resourceType: z.string().min(1),
  resourceId: idSchema,
  scopeVersion: z.number().int().nonnegative(),
  resourceName: z.string(),
  includeDescendants: z.boolean(),
  validUntil: z.string().nullable(),
  rowVersion: z.number().int().positive(),
  status: authorizationGrantStatusSchema,
  managementPath: z.string().startsWith('/'),
}).strict();

export const authorizationOverviewSchema = z.object({
  authorizationVersion: z.number().int().positive(),
  roles: z.array(authorizationRoleViewSchema),
  grants: z.array(authorizationGrantViewSchema),
}).strict();

export const authorizationCommandSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('organization'),
    personId: idSchema,
    enabled: z.boolean(),
    expectedVersion: z.number().int().positive(),
  }).strict(),
  z.object({
    kind: z.literal('work.member'),
    projectId: idSchema,
    input: z.unknown(),
  }).strict(),
  z.object({
    kind: z.literal('work.remove'),
    projectId: idSchema,
    personId: idSchema,
    expectedVersion: z.number().int().positive(),
  }).strict(),
  z.object({
    kind: z.literal('reports.policy'),
    teamId: idSchema,
    input: z.unknown(),
  }).strict(),
]);

export const authorizationCommandResultSchema = z.object({
  authorizationVersion: z.number().int().positive(),
}).strict();

export const authorizationResourceCheckSchema = z.object({
  action: z.string().trim().min(1).max(32),
  contractVersion: z.coerce.number().int().positive().default(1),
  scopeVersion: z.coerce.number().int().nonnegative().default(0),
  scopeId: idSchema.optional(),
}).strict();

export type AuthorizationResourceAction = z.infer<typeof authorizationResourceActionSchema>;
export type AuthorizationRoleAction = z.infer<typeof authorizationRoleActionSchema>;
export type AuthorizationGrantStatus = z.infer<typeof authorizationGrantStatusSchema>;
export type AuthorizationRoleView = z.infer<typeof authorizationRoleViewSchema>;
export type AuthorizationGrantView = z.infer<typeof authorizationGrantViewSchema>;
export type AuthorizationOverview = z.infer<typeof authorizationOverviewSchema>;
export type AuthorizationCommand =
  | { kind: 'organization'; personId: string; enabled: boolean; expectedVersion: number }
  | { kind: 'work.member'; projectId: string; input: MembershipInput }
  | { kind: 'work.remove'; projectId: string; personId: string; expectedVersion: number }
  | { kind: 'reports.policy'; teamId: string; input: ReportSettingsInput };
export type AuthorizationCommandResult = z.infer<typeof authorizationCommandResultSchema>;
export type AuthorizationCommandRequest = z.output<typeof authorizationCommandSchema>;
export type AuthorizationResourceCheck = z.output<typeof authorizationResourceCheckSchema>;
