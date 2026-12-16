import { z } from 'zod';
import { builtinModuleCatalog } from './module-catalog.js';

export type ModuleJobKey = 'agent-run' | 'agent-management' | 'notification' | 'notification-card' | 'report-submitted' | 'report-reminder' | 'directory-sync' | 'chat-sync' | 'feishu-callback' | 'feishu-bot-reply' | 'daily-digest' | 'collaboration-attachment-cleanup' | 'domain-events' | 'code-poll' | 'automations' | 'automation-due' | 'retention';
export type ModuleJobPurpose = 'ordinary' | 'schedule' | 'cleanup';
export type ModuleJobStatus = 'queued' | 'running' | 'retry_wait' | 'completed' | 'failed' | 'cancelled' | 'quarantined';
export type ModuleJobContract = {
  key: ModuleJobKey;
  owner: keyof typeof builtinModuleCatalog;
  action: string;
  moduleVersion: string;
  contractVersion: number;
  purposes: readonly ModuleJobPurpose[];
  input: z.ZodType;
  jsonSchema: Record<string, unknown>;
  localConcurrency: number;
  retryLimit: number;
  retryDelaySeconds: number;
  expireSeconds: number;
  schedule?: { cron: string; tz: string };
};

function defineJob(input: Omit<ModuleJobContract, 'moduleVersion' | 'contractVersion' | 'jsonSchema'> & { contractVersion?: number }): Readonly<ModuleJobContract> {
  return Object.freeze({ ...input, moduleVersion: builtinModuleCatalog[input.owner].version, contractVersion: input.contractVersion ?? 1, purposes: Object.freeze([...input.purposes]), jsonSchema: z.toJSONSchema(input.input) });
}

export const moduleJobTransportSchema = z.object({ jobId: z.uuid() }).strict();
export const builtinModuleJobContracts: Readonly<Record<ModuleJobKey, Readonly<ModuleJobContract>>> = Object.freeze({
  'agent-run': defineJob({
    key: 'agent-run', owner: 'agent', action: 'run', purposes: ['ordinary'],
    input: z.object({ runId: z.uuid() }).strict(), localConcurrency: 1, retryLimit: 2, retryDelaySeconds: 10, expireSeconds: 300,
  }),
  'agent-management': defineJob({
    key: 'agent-management', owner: 'management', action: 'scan', contractVersion: 2, purposes: ['ordinary', 'schedule'],
    input: z.object({ projectId: z.uuid(), policyId: z.uuid(), policyVersion: z.number().int().positive(), eventKey: z.string().min(1).max(300).nullable(), scheduledFor: z.iso.datetime() }).strict(),
    localConcurrency: 1, retryLimit: 0, retryDelaySeconds: 0, expireSeconds: 300, schedule: { cron: '* * * * *', tz: 'UTC' },
  }),
  notification: defineJob({
    key: 'notification', owner: 'notifications', action: 'deliver', contractVersion: 3, purposes: ['ordinary'],
    input: z.object({ deliveryId: z.uuid() }).strict(), localConcurrency: 2, retryLimit: 2, retryDelaySeconds: 10, expireSeconds: 60,
  }),
  // Rewrites a sent card once the action its button asked for has been carried out or refused.
  'notification-card': defineJob({
    key: 'notification-card', owner: 'notifications', action: 'update-card', purposes: ['ordinary'],
    input: z.object({ deliveryId: z.uuid(), eventId: z.string().min(1).max(200) }).strict(), localConcurrency: 2, retryLimit: 2, retryDelaySeconds: 10, expireSeconds: 60,
  }),
  'report-submitted': defineJob({
    key: 'report-submitted', owner: 'reports', action: 'submitted', purposes: ['ordinary'],
    input: z.object({ reportId: z.uuid(), revision: z.number().int().positive() }).strict(), localConcurrency: 2, retryLimit: 2, retryDelaySeconds: 10, expireSeconds: 60,
  }),
  'report-reminder': defineJob({
    key: 'report-reminder', owner: 'reports', action: 'reminder', purposes: ['schedule'],
    input: z.object({ teamId: z.uuid(), scheduledFor: z.iso.datetime() }).strict(), localConcurrency: 1, retryLimit: 2, retryDelaySeconds: 10, expireSeconds: 120, schedule: { cron: '* * * * *', tz: 'UTC' },
  }),
  'directory-sync': defineJob({
    key: 'directory-sync', owner: 'feishu', action: 'directory-sync', purposes: ['ordinary'],
    input: z.object({}).strict(), localConcurrency: 1, retryLimit: 0, retryDelaySeconds: 0, expireSeconds: 900,
  }),
  'feishu-bot-reply': defineJob({
    key: 'feishu-bot-reply', owner: 'feishu', action: 'bot-reply', purposes: ['ordinary'],
    input: z.object({ botMessageId: z.uuid() }).strict(), localConcurrency: 2, retryLimit: 2, retryDelaySeconds: 10, expireSeconds: 60,
  }),
  'daily-digest': defineJob({
    key: 'daily-digest', owner: 'feishu', action: 'daily-digest', purposes: ['schedule'],
    input: z.object({ personId: z.uuid(), date: z.iso.date() }).strict(), localConcurrency: 2, retryLimit: 2, retryDelaySeconds: 30, expireSeconds: 120,
    schedule: { cron: '* * * * *', tz: 'UTC' },
  }),
  'chat-sync': defineJob({
    key: 'chat-sync', owner: 'feishu', action: 'chat-sync', purposes: ['ordinary'],
    input: z.object({ projectId: z.uuid() }).strict(), localConcurrency: 1, retryLimit: 0, retryDelaySeconds: 0, expireSeconds: 900,
  }),
  'feishu-callback': defineJob({
    key: 'feishu-callback', owner: 'feishu', action: 'callback', purposes: ['ordinary'],
    input: z.object({ eventId: z.string().min(1).max(200) }).strict(), localConcurrency: 2, retryLimit: 2, retryDelaySeconds: 5, expireSeconds: 60,
  }),
  // Delivers domain events to subscribers from its schedule; it never runs as a queued job.
  'domain-events': defineJob({
    key: 'domain-events', owner: 'notifications', action: 'dispatch', purposes: ['schedule'],
    input: z.object({}).strict(), localConcurrency: 1, retryLimit: 0, retryDelaySeconds: 0, expireSeconds: 120,
    schedule: { cron: '* * * * *', tz: 'UTC' },
  }),
  // Runs scheduled automations from its schedule; it never runs as a queued job.
  automations: defineJob({
    key: 'automations', owner: 'agent', action: 'run-due', purposes: ['schedule'],
    input: z.object({}).strict(), localConcurrency: 1, retryLimit: 0, retryDelaySeconds: 0, expireSeconds: 300,
    schedule: { cron: '* * * * *', tz: 'UTC' },
  }),
  // Fires work-item time triggers of automations (before or after a due date, after a stay in a status) every hour.
  'automation-due': defineJob({
    key: 'automation-due', owner: 'agent', action: 'run-due-triggers', purposes: ['schedule'],
    input: z.object({}).strict(), localConcurrency: 1, retryLimit: 0, retryDelaySeconds: 0, expireSeconds: 1800,
    schedule: { cron: '5 * * * *', tz: 'UTC' },
  }),
  // Purges old operational records (event outbox, webhook and automation logs) once a day.
  retention: defineJob({
    key: 'retention', owner: 'notifications', action: 'purge', purposes: ['schedule'],
    input: z.object({}).strict(), localConcurrency: 1, retryLimit: 0, retryDelaySeconds: 0, expireSeconds: 1800,
    schedule: { cron: '30 19 * * *', tz: 'UTC' },
  }),
  // Refreshes linked pull requests on a schedule, for platforms that cannot reach the deployment with webhooks.
  'code-poll': defineJob({
    key: 'code-poll', owner: 'work', action: 'poll', purposes: ['schedule'],
    input: z.object({}).strict(), localConcurrency: 1, retryLimit: 0, retryDelaySeconds: 0, expireSeconds: 600,
    schedule: { cron: '*/10 * * * *', tz: 'UTC' },
  }),
  'collaboration-attachment-cleanup': defineJob({
    key: 'collaboration-attachment-cleanup', owner: 'collaboration', action: 'attachment-cleanup', purposes: ['cleanup'],
    input: z.object({ before: z.iso.datetime() }).strict(), localConcurrency: 1, retryLimit: 2, retryDelaySeconds: 60, expireSeconds: 300, schedule: { cron: '0 * * * *', tz: 'UTC' },
  }),
});

export type ModuleJobView = {
  id: string;
  key: ModuleJobKey;
  owner: string;
  action: string;
  contractVersion: number;
  contractHash: string;
  moduleVersion: string;
  deploymentHash: string;
  queueName: string;
  purpose: ModuleJobPurpose;
  status: ModuleJobStatus;
  reason: string | null;
  actorId: string | null;
  sourceOwner: string;
  sourceKey: string;
  sourceInvocationId: string;
  parentJobId: string | null;
  attempt: number;
  failureCount: number;
  fence: number;
  leaseUntil: string | null;
  availableAt: string;
  awaitingWorker: boolean;
  finalizationPending: boolean;
  createdAt: string;
  completedAt: string | null;
};
export type ModuleJobReadiness = { key: ModuleJobKey; owner: string; contractVersion: number; contractHash: string; queueName: string; ready: boolean };
export type ModuleJobControlView = { jobs: ModuleJobView[]; readiness: ModuleJobReadiness[]; quarantines: Array<{ id: string; queueName: string; reason: string; createdAt: string }> };
