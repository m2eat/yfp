import type { Actor } from '@yfp/contracts';
import { auditEvents, commandActivities, people, type Runtime } from '@yfp/database';
import { and, desc, eq, gte, ilike, inArray, lte, or } from 'drizzle-orm';
import { z } from 'zod';
import type { AccessService } from './access.js';
import { DomainError } from './errors.js';

export const auditQuerySchema = z.object({
  personId: z.uuid().optional(),
  keyword: z.string().trim().max(100).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
}).strict();
export type AuditQuery = z.input<typeof auditQuerySchema>;

export type AuditEntryView = {
  id: string; at: string; actorId: string; actorName: string;
  source: 'audit' | 'command'; action: string; summary: string;
  via: 'ui' | 'agent' | 'automation' | 'mcp' | null; client: string | null; runId: string | null; entityId: string | null; details: Record<string, unknown>;
};

/**
 * Searches who did what across the audit log and the command activity log (which records Agent actions with their
 * run), newest first. Requires the `audit.read` capability.
 */
export class AuditSearchService {
  constructor(private readonly runtime: Runtime, private readonly access: AccessService) {}

  async search(actor: Actor, input: AuditQuery): Promise<AuditEntryView[]> {
    const query = auditQuerySchema.parse(input);
    if (!await this.access.hasCapability(actor, 'audit.read')) throw new DomainError(403, 'CAPABILITY_REQUIRED', '需要“查看审计记录”能力');
    const db = this.runtime.db;
    const pattern = query.keyword ? `%${query.keyword.replace(/[\\%_]/g, '\\$&')}%` : null;
    const [audits, commands] = await Promise.all([
      db.select().from(auditEvents).where(and(
        eq(auditEvents.tenantId, actor.tenantId),
        query.personId ? eq(auditEvents.actorId, query.personId) : undefined,
        query.from ? gte(auditEvents.createdAt, query.from) : undefined,
        query.to ? lte(auditEvents.createdAt, query.to) : undefined,
        pattern ? ilike(auditEvents.action, pattern) : undefined,
      )).orderBy(desc(auditEvents.createdAt)).limit(query.limit),
      db.select().from(commandActivities).where(and(
        eq(commandActivities.tenantId, actor.tenantId),
        query.personId ? eq(commandActivities.actorId, query.personId) : undefined,
        query.from ? gte(commandActivities.createdAt, query.from) : undefined,
        query.to ? lte(commandActivities.createdAt, query.to) : undefined,
        pattern ? or(ilike(commandActivities.command, pattern), ilike(commandActivities.summary, pattern)) : undefined,
      )).orderBy(desc(commandActivities.createdAt)).limit(query.limit),
    ]);
    const actorIds = [...new Set([...audits.map(row => row.actorId), ...commands.map(row => row.actorId)])];
    const names = new Map(actorIds.length === 0 ? [] : (await db.select({ id: people.id, name: people.name }).from(people)
      .where(and(eq(people.tenantId, actor.tenantId), inArray(people.id, actorIds)))).map(row => [row.id, row.name]));
    const entries: AuditEntryView[] = [
      ...audits.map(row => ({
        id: row.id, at: row.createdAt, actorId: row.actorId, actorName: names.get(row.actorId) ?? '未知人员', source: 'audit' as const,
        action: row.action, summary: row.action, via: null, client: null, runId: null, entityId: row.entityId, details: row.details,
      })),
      ...commands.map(row => ({
        id: row.id, at: row.createdAt, actorId: row.actorId, actorName: names.get(row.actorId) ?? '未知人员', source: 'command' as const,
        action: row.command, summary: `${row.summary}${row.status !== 'executed' ? `（${row.status}）` : ''}${row.undoneAt ? '（已撤销）' : ''}`,
        via: row.via, client: row.clientName, runId: row.runId, entityId: row.subject.id, details: { subject: row.subject, status: row.status },
      })),
    ];
    return entries.sort((left, right) => Date.parse(right.at) - Date.parse(left.at)).slice(0, query.limit);
  }
}
