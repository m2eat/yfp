import { createHash } from 'node:crypto';
import { z } from 'zod';
import { externalOperationRequests } from '@yfp/contracts';
import {
  externalOperationReceipts,
  externalOperations,
  tenants,
  type Runtime,
} from '@yfp/database';
import { and, eq, sql } from 'drizzle-orm';
import { DomainError } from './errors.js';
import type { FeishuCallbackConfig } from './feishu-callback-auth.js';
import { externalReferenceLockKey } from './external-operations.js';

const boundedId = z.string().min(1).max(200);
const messageId = z.string().min(1).max(500);
const readReceiptEventSchema = z.object({
  reader: z.object({
    reader_id: z.object({ open_id: boundedId }),
    read_time: z.string().regex(/^\d{13}$/),
    tenant_key: boundedId,
  }),
  message_id_list: z.array(messageId).min(1).max(100),
});

type ReceiptTransaction = Parameters<Parameters<Runtime['db']['transaction']>[0]>[0];
type OperationRecord = typeof externalOperations.$inferSelect;
export type FeishuReadReceiptEvent = {
  eventId: string;
  readerOpenId: string;
  readAt: string;
  messageIds: string[];
};

export function parseFeishuReadReceiptEvent(
  header: Record<string, unknown>,
  event: Record<string, unknown>,
  config: FeishuCallbackConfig,
): FeishuReadReceiptEvent {
  const parsedHeader = z.object({ event_id: boundedId }).safeParse(header);
  const parsedEvent = readReceiptEventSchema.safeParse(event);
  if (!parsedHeader.success || !parsedEvent.success || parsedEvent.data.reader.tenant_key !== config.tenantKey) {
    throw new DomainError(400, 'FEISHU_CALLBACK_INVALID', '飞书消息已读事件缺少受限的事件、读者、租户、时间或消息标识。');
  }
  const readAtMs = Number(parsedEvent.data.reader.read_time);
  const date = new Date(readAtMs);
  if (!Number.isSafeInteger(readAtMs) || Number.isNaN(date.getTime())) {
    throw new DomainError(400, 'FEISHU_CALLBACK_INVALID', '飞书消息已读事件的读取时间无效。');
  }
  return {
    eventId: parsedHeader.data.event_id,
    readerOpenId: parsedEvent.data.reader.reader_id.open_id,
    readAt: date.toISOString(),
    messageIds: [...new Set(parsedEvent.data.message_id_list)],
  };
}

/**
 * Records signed provider evidence without re-authorizing a person or Module.
 * The reference lock order is shared with external outcome settlement.
 */
export async function recordFeishuReadReceipts(
  runtime: Runtime,
  config: FeishuCallbackConfig,
  receipt: FeishuReadReceiptEvent,
): Promise<void> {
  await runtime.db.transaction(async tx => {
    const tenant = await matchingTenant(tx, config);
    for (const messageId of [...receipt.messageIds].sort()) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${externalReferenceLockKey(config.appId, config.tenantKey, messageId)}, 0))`);
      const operation = await matchingOperation(tx, tenant.id, config, messageId, receipt.readerOpenId);
      const receiptHash = readReceiptHash(config, receipt, messageId);
      const [existing] = await tx.select({
        id: externalOperationReceipts.id,
        receiptHash: externalOperationReceipts.receiptHash,
      }).from(externalOperationReceipts).where(and(
        eq(externalOperationReceipts.providerAppId, config.appId),
        eq(externalOperationReceipts.providerTenantKey, config.tenantKey),
        eq(externalOperationReceipts.eventId, receipt.eventId),
        eq(externalOperationReceipts.messageId, messageId),
      )).for('update');
      if (existing) {
        if (existing.receiptHash !== receiptHash) {
          throw new DomainError(409, 'FEISHU_RECEIPT_CONFLICT', '同一飞书已读事件和消息标识的原始证据不一致。');
        }
        continue;
      }
      await tx.insert(externalOperationReceipts).values({
        tenantId: tenant.id,
        providerAppId: config.appId,
        providerTenantKey: config.tenantKey,
        eventId: receipt.eventId,
        messageId,
        readerOpenId: receipt.readerOpenId,
        readAt: receipt.readAt,
        receiptHash,
        operationId: operation?.id ?? null,
      });
      if (operation) {
        await tx.update(externalOperations).set({
          externalReadAt: sql`case when ${externalOperations.externalReadAt} is null or ${externalOperations.externalReadAt} > ${receipt.readAt}::timestamptz then ${receipt.readAt}::timestamptz else ${externalOperations.externalReadAt} end`,
          updatedAt: new Date().toISOString(),
        }).where(eq(externalOperations.id, operation.id));
      }
    }
  });
}

async function matchingTenant(tx: ReceiptTransaction, config: FeishuCallbackConfig): Promise<{ id: string }> {
  const [tenant] = await tx.select({ id: tenants.id }).from(tenants).where(
    eq(tenants.feishuTenantKey, config.tenantKey),
  ).for('share');
  if (!tenant) throw new DomainError(403, 'FEISHU_CALLBACK_REJECTED', '飞书已读事件不属于当前已配置的组织租户。');
  return tenant;
}

async function matchingOperation(
  tx: ReceiptTransaction,
  tenantId: string,
  config: FeishuCallbackConfig,
  messageId: string,
  readerOpenId: string,
): Promise<OperationRecord | null> {
  const [operation] = await tx.select().from(externalOperations).where(and(
    eq(externalOperations.tenantId, tenantId),
    eq(externalOperations.providerAppId, config.appId),
    eq(externalOperations.providerTenantKey, config.tenantKey),
    eq(externalOperations.action, 'feishu.message.create'),
    eq(externalOperations.status, 'accepted'),
    eq(externalOperations.externalId, messageId),
  )).for('update');
  if (!operation) return null;
  const request = externalOperationRequests['feishu.message.create'].safeParse(operation.request);
  return request.success && request.data.receiveIdType === 'open_id' && request.data.receiveId === readerOpenId
    ? operation
    : null;
}


function readReceiptHash(config: FeishuCallbackConfig, receipt: FeishuReadReceiptEvent, messageId: string): string {
  return createHash('sha256').update(JSON.stringify([
    config.appId,
    config.tenantKey,
    receipt.eventId,
    messageId,
    receipt.readerOpenId,
    receipt.readAt,
  ])).digest('hex');
}
