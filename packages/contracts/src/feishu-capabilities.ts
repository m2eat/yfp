import { z } from 'zod';

export const feishuCapabilityIdSchema = z.enum(['messages', 'chats', 'im_files', 'drive_files', 'documents', 'document_archive', 'directory']);
export const feishuCapabilityCheckInputSchema = z.object({
  documentUrl: z.string().trim().url().max(2000).optional(),
  folderToken: z.string().trim().regex(/^[A-Za-z0-9_-]{6,200}$/).optional(),
}).strict();
export const feishuSelfMessageInputSchema = z.object({
  requestId: z.uuid(),
  confirmed: z.literal(true),
  /** Organization admins may address any active person bound to the app; omitted means the admin themself. */
  recipientPersonId: z.uuid().optional(),
  /** Optional short note appended under the fixed test text, so the recipient can tell which test this was. */
  note: z.string().trim().max(200).optional(),
}).strict();
export const feishuSelfMessageResultSchema = z.object({
  status: z.enum(['accepted', 'rejected', 'unknown']),
  checkedAt: z.iso.datetime(),
  message: z.string(),
  messageId: z.string().nullable(),
  code: z.number().nullable(),
});

export type FeishuCapabilityId = z.infer<typeof feishuCapabilityIdSchema>;
export type FeishuCapabilityCheckInput = z.infer<typeof feishuCapabilityCheckInputSchema>;
export type FeishuSelfMessageInput = z.infer<typeof feishuSelfMessageInputSchema>;
export type FeishuSelfMessageResult = z.infer<typeof feishuSelfMessageResultSchema>;
export type FeishuCapabilityDefinition = {
  id: FeishuCapabilityId;
  title: string;
  description: string;
  /** Groups are AND; alternatives within a group are OR. First alternative is recommended. */
  scopeGroups: string[][];
  userAuthorization: boolean;
  resourceHint: string;
  documentationUrl: string;
};
export type FeishuProbe = {
  status: 'passed' | 'blocked' | 'failed' | 'not_tested' | 'unknown';
  message: string;
  checkedAt: string | null;
  code?: number;
  httpStatus?: number;
};
export type FeishuCapabilityCheck = {
  id: FeishuCapabilityId;
  permissionState: 'granted' | 'missing' | 'unknown';
  missingScopeGroups: string[][];
  probe: FeishuProbe;
};
export type FeishuCapabilityCatalog = {
  appId: string | null;
  consoleUrl: string;
  configured: boolean;
  configurationMessage: string;
  callbackConfigured: boolean;
  /** webhook: Feishu pushes to the public callback URL; long_connection: the Worker receives over an outbound WebSocket. */
  callbackTransport: 'webhook' | 'long_connection';
  capabilities: FeishuCapabilityDefinition[];
  selfMessageText: string;
};
export type FeishuCapabilityReport = {
  checkedAt: string;
  authentication: FeishuProbe;
  authorization: FeishuProbe;
  checks: FeishuCapabilityCheck[];
};
