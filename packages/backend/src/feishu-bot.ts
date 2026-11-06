import type { Actor } from '@yfp/contracts';
import { externalIdentities, feishuBotMessages, people, tenants, type Runtime } from '@yfp/database';
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { AgentService, SettledRun } from './agent.js';
import { DomainError } from './errors.js';
import { authorizeExternalOperation, dispatchExternalOperation, type ExternalOperationProjection } from './external-operations.js';
import { callbackConfig, objectField, stringField, type FeishuCallbackConfig } from './feishu-callback-auth.js';
import { enqueueModuleJob, moduleJobOutcomeTransaction, quarantineModuleJob, requireModuleJob } from './module-jobs.js';
import type { NotificationService } from './notifications.js';
import { tenantTransaction, type ModuleTransaction } from './tenant-transaction.js';

const BOT_SESSION_TITLE = '飞书对话';
const MAX_INPUT_LENGTH = 8_000;
const MAX_REPLY_LENGTH = 4_000;
const personalScope = { owner: 'identity', type: 'personal', contractVersion: 1, data: {} } as const;

type BotMessage = typeof feishuBotMessages.$inferSelect;
type JobRecord = { id: string; tenantId: string; payload: Record<string, unknown> };

/**
 * Direct messages to the Feishu bot become turns of the sender's own Agent conversation (ADR 0001); the run's
 * outcome is replied to the same chat with the app identity through an idempotent external operation.
 */
export class FeishuBotService {
  constructor(
    private readonly runtime: Runtime,
    private readonly agent: AgentService,
    private readonly notifications: NotificationService,
  ) {}

  /** Handles a verified `im.message.receive_v1` event; only p2p text from a mapped, active person is accepted. */
  async receive(event: Record<string, unknown>, config: FeishuCallbackConfig): Promise<void> {
    const sender = objectField(event.sender);
    const message = objectField(event.message);
    const openId = stringField(objectField(sender?.sender_id)?.open_id);
    const messageId = stringField(message?.message_id);
    if (sender?.sender_type !== 'user' || stringField(sender?.tenant_key) !== config.tenantKey || !openId || !messageId) {
      throw new DomainError(400, 'FEISHU_CALLBACK_INVALID', '飞书消息事件缺少发送者、租户或消息标识。');
    }
    if (message?.chat_type !== 'p2p' || message?.message_type !== 'text') return;
    const text = messageText(message.content);
    if (!text) return;
    const actor = await this.identity(openId, config);
    if (!actor) return;

    const row = await tenantTransaction(this.runtime, actor, 'feishu', 'feishu.bot.receive', async tx => {
      const [inserted] = await tx.insert(feishuBotMessages).values({
        tenantId: actor.tenantId, personId: actor.personId, appId: config.appId, messageId, senderOpenId: openId, text,
      }).onConflictDoNothing().returning();
      return inserted ?? null;
    });
    if (!row) return; // Feishu redelivery of an event already accepted.

    try {
      const session = await this.botSession(actor);
      const submitted = await this.agent.sendMessage(actor, session.id, {
        content: text, clientMessageId: row.id, expectedScopeVersion: session.scopeVersion,
      }, { channel: 'feishu' });
      await this.runtime.db.update(feishuBotMessages).set({
        status: 'running', sessionId: session.id, runId: submitted.run.id, updatedAt: new Date().toISOString(),
      }).where(and(eq(feishuBotMessages.id, row.id), eq(feishuBotMessages.status, 'received')));
    } catch (error) {
      const reason = error instanceof DomainError ? error.message : 'Agent 暂时无法处理这条消息，请稍后再试。';
      await this.queueReply(actor, row.id, `暂时无法处理：${reason}`);
      if (!(error instanceof DomainError)) throw error;
    }
  }

  /** Run listener: replies once per bot message, whatever the run's terminal state. */
  readonly onRunSettled = async (run: SettledRun): Promise<void> => {
    const [row] = await this.runtime.db.select({ id: feishuBotMessages.id }).from(feishuBotMessages).where(and(
      eq(feishuBotMessages.tenantId, run.tenantId), eq(feishuBotMessages.runId, run.id),
    ));
    if (!row) return;
    const text = run.status === 'succeeded'
      ? run.resultText?.trim() || '已处理完成。'
      : run.status === 'failed' ? `处理失败：${run.error ?? '未知原因'}` : '这次处理已取消。';
    await this.queueReply({ tenantId: run.tenantId, personId: run.actorId }, row.id, text);
  };

  async processReply(): Promise<void> {
    const execution = requireModuleJob(this.runtime, 'feishu-bot-reply');
    const botMessageId = stringField(execution.payload.botMessageId);
    if (!botMessageId) quarantineModuleJob('机器人回复任务缺少原始消息标识。');
    const [row] = await this.runtime.db.select().from(feishuBotMessages).where(and(
      eq(feishuBotMessages.tenantId, execution.tenantId), eq(feishuBotMessages.id, botMessageId),
    ));
    if (!row || row.replyJobId !== execution.id || !row.replyText) quarantineModuleJob('机器人回复任务与原始消息不匹配。');
    if (row.status !== 'replying') return;
    const config = callbackConfig();
    if (!config || config.appId !== row.appId) {
      await moduleJobOutcomeTransaction(this.runtime, tx => this.markFailed(tx, row, '飞书应用配置已变化，未发送回复。'));
      return;
    }
    const authorized = await tenantTransaction(this.runtime, execution.authority, 'feishu', 'feishu.bot.reply', tx => authorizeExternalOperation(this.runtime, tx, {
      action: 'feishu.message.create',
      source: { kind: 'feishu_bot_reply', id: row.id },
      provider: { appId: config.appId, tenantKey: config.tenantKey },
      request: { receiveIdType: 'open_id', receiveId: row.senderOpenId, msgType: 'text', content: { text: row.replyText }, uuid: row.id },
      idempotencyKey: row.id,
    }));
    await dispatchExternalOperation(this.runtime, authorized, operation => this.notifications.sendAppMessage(operation), this.settleExternalOperation);
  }

  async settleReplyJob(tx: ModuleTransaction, job: JobRecord, reason: string): Promise<void> {
    const botMessageId = stringField(job.payload.botMessageId);
    if (!botMessageId) return;
    await tx.update(feishuBotMessages).set({ status: 'failed', error: reason, updatedAt: new Date().toISOString() }).where(and(
      eq(feishuBotMessages.tenantId, job.tenantId), eq(feishuBotMessages.id, botMessageId),
      eq(feishuBotMessages.replyJobId, job.id), eq(feishuBotMessages.status, 'replying'),
    ));
  }

  /** Projects the reply's external outcome; an unknown result keeps the message in `replying` and is never resent. */
  readonly settleExternalOperation: ExternalOperationProjection = async (tx, operation) => {
    const now = new Date().toISOString();
    const match = and(eq(feishuBotMessages.tenantId, operation.tenantId), eq(feishuBotMessages.id, operation.sourceId));
    if (operation.status === 'accepted') {
      await tx.update(feishuBotMessages).set({ status: 'replied', replyOperationId: operation.id, error: null, updatedAt: now })
        .where(and(match, inArray(feishuBotMessages.status, ['replying', 'replied'])));
    } else if (operation.status === 'rejected') {
      await tx.update(feishuBotMessages).set({ status: 'failed', replyOperationId: operation.id, error: operation.reason, updatedAt: now })
        .where(and(match, eq(feishuBotMessages.status, 'replying')));
    } else {
      await tx.update(feishuBotMessages).set({ replyOperationId: operation.id, updatedAt: now }).where(match);
    }
  };

  private async queueReply(actor: Actor, botMessageId: string, text: string): Promise<void> {
    await tenantTransaction(this.runtime, actor, 'feishu', 'feishu.bot.reply.enqueue', async tx => {
      const [row] = await tx.select().from(feishuBotMessages).where(and(
        eq(feishuBotMessages.tenantId, actor.tenantId), eq(feishuBotMessages.id, botMessageId),
      )).for('update');
      if (!row || row.status === 'replying' || row.status === 'replied' || row.status === 'failed') return;
      const job = await enqueueModuleJob(this.runtime, tx, {
        key: 'feishu-bot-reply',
        source: { owner: 'feishu', key: `bot-reply:${row.id}` },
        payload: { botMessageId: row.id },
        dedupeKey: `feishu-bot-reply:${row.id}`,
      });
      await tx.update(feishuBotMessages).set({
        status: 'replying', replyText: truncate(text, MAX_REPLY_LENGTH), replyJobId: job.id, updatedAt: new Date().toISOString(),
      }).where(eq(feishuBotMessages.id, row.id));
    });
  }

  /** Reuses the person's latest bot conversation, or starts a personal-scope one. */
  private async botSession(actor: Actor) {
    const [latest] = await this.runtime.db.select({ sessionId: feishuBotMessages.sessionId }).from(feishuBotMessages).where(and(
      eq(feishuBotMessages.tenantId, actor.tenantId), eq(feishuBotMessages.personId, actor.personId), isNotNull(feishuBotMessages.sessionId),
    )).orderBy(desc(feishuBotMessages.createdAt)).limit(1);
    if (latest?.sessionId) {
      try {
        return await this.agent.getSession(actor, latest.sessionId);
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
      }
    }
    return this.agent.createSession(actor, { title: BOT_SESSION_TITLE, scope: personalScope });
  }

  private async identity(openId: string, config: FeishuCallbackConfig): Promise<Actor | null> {
    const [identity] = await this.runtime.db.select({ tenantId: externalIdentities.tenantId, personId: externalIdentities.personId })
      .from(externalIdentities)
      .innerJoin(people, and(eq(people.tenantId, externalIdentities.tenantId), eq(people.id, externalIdentities.personId), eq(people.active, true)))
      .innerJoin(tenants, and(eq(tenants.id, externalIdentities.tenantId), eq(tenants.feishuTenantKey, config.tenantKey)))
      .where(and(
        eq(externalIdentities.providerTenantKey, config.tenantKey),
        eq(externalIdentities.appId, config.appId),
        eq(externalIdentities.openId, openId),
      ));
    return identity ?? null;
  }

  private async markFailed(db: ModuleTransaction, row: BotMessage, error: string): Promise<void> {
    await db.update(feishuBotMessages).set({ status: 'failed', error, updatedAt: new Date().toISOString() })
      .where(and(eq(feishuBotMessages.id, row.id), eq(feishuBotMessages.status, 'replying')));
  }
}

function messageText(content: unknown): string | null {
  if (typeof content !== 'string') return null;
  try {
    const text = (JSON.parse(content) as { text?: unknown }).text;
    // Strip @mentions such as "@_user_1" that Feishu inlines into text.
    return typeof text === 'string' ? truncate(text.replace(/@_user_\d+/g, '').trim(), MAX_INPUT_LENGTH) || null : null;
  } catch {
    return null;
  }
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}
