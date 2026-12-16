import { and, desc, eq, inArray } from 'drizzle-orm';
import { cardActionInputSchema, notificationSourceSchema, type Actor } from '@yfp/contracts';
import type { Runtime } from '@yfp/database';
import { externalIdentities, feishuCallbackEvents, issueStatusChanges, moduleJobs, notificationDeliveries, people, tenants } from '@yfp/database';
import { DomainError } from './errors.js';
import { tenantTransaction, type ModuleTransaction } from './tenant-transaction.js';
import {
  enqueueModuleJob,
  moduleJobOutcomeTransaction,
  quarantineModuleJob,
  requireModuleJob,
  type ModuleJobExecution,
} from './module-jobs.js';
import type { WorkService } from './work.js';
import {
  callbackConfig,
  decryptVerifiedCallbackPayload,
  feishuEventTransport,
  verifyCallbackEventSource,
  webhookConfig,
  objectField,
  parseCallbackEnvelope,
  stringField,
  verifiedChallenge,
  verifyCallbackEventHeader,
  type FeishuCallbackConfig,
  type FeishuCallbackHeaderValue,
} from './feishu-callback-auth.js';
import { parseFeishuReadReceiptEvent, recordFeishuReadReceipts } from './feishu-external-evidence.js';
import type { FeishuBotService } from './feishu-bot.js';
import { cardInState, cardPendingText, type CardState } from './notification-card.js';
import type { NotificationService } from './notifications.js';

type CallbackConfig = FeishuCallbackConfig;
type HeaderValue = FeishuCallbackHeaderValue;
type CallbackResult = {
  challenge?: string;
  toast?: { content: string; type: 'error' | 'info' | 'success' | 'warning' };
  /** Replaces the clicked card at once (card.action.trigger response). */
  card?: { type: 'raw'; data: Record<string, unknown> };
};
type CardSource = Pick<NotificationService, 'deliveredCard'>;
type CallbackEvent = typeof feishuCallbackEvents.$inferSelect;
type JobRecord = { id: string; tenantId: string; payload: Record<string, unknown> };

/** The delivery a card action must come from. */
function deliveryActionFor(action: 'accept_assignment' | 'accept_review' | 'pass_handoff' | string): 'respond_assignment' | 'accept_review' | 'pass_handoff' {
  return action === 'accept_review' || action === 'pass_handoff' ? action : 'respond_assignment';
}

/** Actions that may complete work, which refreshes code evidence outside any transaction, so they run once validated. */
function appliedAfterValidation(action: string): boolean {
  return action === 'accept_review' || action === 'pass_handoff';
}

function callbackEnvelope(payload: Record<string, unknown>): { header: Record<string, unknown>; event: Record<string, unknown> } {
  const header = objectField(payload.header);
  const event = objectField(payload.event);
  if (!header || !event || payload.schema !== '2.0') {
    throw new DomainError(400, 'FEISHU_CALLBACK_INVALID', '不是受支持的飞书回调 v2 事件。');
  }
  return { header, event };
}

const receivedToast: Record<string, string> = {
  accept_review: '已收到验收请求，正在处理。', pass_handoff: '已收到，正在推进到下一步。', accept_assignment: '已收到确认请求，正在处理。',
};

export class IntegrationService {
  private bot?: FeishuBotService;
  private cards?: CardSource;

  constructor(
    private readonly runtime: Runtime,
    private readonly work: WorkService | undefined,
  ) {}

  setBotReceiver(bot: FeishuBotService): void {
    this.bot = bot;
  }

  /** Where clicked cards are read from, so a click can turn its card into the action's progress and outcome. */
  setCardSource(cards: CardSource): void {
    this.cards = cards;
  }

  /** An event or card callback Feishu pushed to the public callback URL: signed, encrypted and token-bearing. */
  async handleFeishuCallback(rawBody: Buffer | undefined, headers: Record<string, HeaderValue>): Promise<CallbackResult> {
    const config = webhookConfig();
    if (!config) throw new DomainError(503, 'FEISHU_CALLBACK_NOT_CONFIGURED', '飞书卡片回调尚未配置验证令牌、加密密钥、应用或租户标识，或部署改用长连接接收事件。');
    if (!rawBody || rawBody.length === 0) throw new DomainError(400, 'FEISHU_CALLBACK_INVALID', '飞书卡片回调缺少原始请求体。');
    const envelope = parseCallbackEnvelope(rawBody);

    if (envelope.type === 'url_verification') {
      return verifiedChallenge(envelope, config);
    }

    const payload = decryptVerifiedCallbackPayload(rawBody, headers, envelope, config);
    if (payload.type === 'url_verification') {
      return verifiedChallenge(payload, config);
    }
    const { header, event } = callbackEnvelope(payload);
    verifyCallbackEventHeader(header, config);
    return this.handleVerifiedEvent(header, event, config);
  }

  /**
   * An event or card callback received over the Worker's long connection. The connection itself is authenticated with
   * the app secret, so only the application and tenant are checked before the same handling as a pushed event.
   */
  async handleFeishuLongConnectionEvent(payload: Record<string, unknown>): Promise<CallbackResult> {
    const config = callbackConfig();
    if (!config || feishuEventTransport() !== 'long_connection') {
      throw new DomainError(503, 'FEISHU_CALLBACK_NOT_CONFIGURED', '当前部署未启用飞书长连接。');
    }
    const { header, event } = callbackEnvelope(payload);
    verifyCallbackEventSource(header, config);
    return this.handleVerifiedEvent(header, event, config);
  }

  private async handleVerifiedEvent(header: Record<string, unknown>, event: Record<string, unknown>, config: CallbackConfig): Promise<CallbackResult> {
    if (header.event_type === 'im.message.message_read_v1') {
      await recordFeishuReadReceipts(this.runtime, config, parseFeishuReadReceiptEvent(header, event, config));
      return {};
    }
    if (header.event_type === 'im.message.receive_v1') {
      if (!this.bot) throw new DomainError(503, 'FEISHU_BOT_NOT_AVAILABLE', '当前部署未启用飞书机器人对话。');
      await this.bot.receive(event, config);
      return {};
    }
    if (header.event_type !== 'card.action.trigger') {
      throw new DomainError(400, 'FEISHU_CALLBACK_INVALID', '不是受支持的飞书卡片 v2 动作事件。');
    }
    this.workService();
    const eventId = stringField(header.event_id);
    const operator = objectField(event.operator);
    const openId = stringField(operator?.open_id);
    const operatorTenantKey = stringField(operator?.tenant_key);
    const action = objectField(event.action);
    const value = typeof action?.value === 'string' ? parseActionValue(action.value) : action?.value;
    const parsedAction = cardActionInputSchema.safeParse(value);
    if (!eventId || !openId || operatorTenantKey !== config.tenantKey || !parsedAction.success) {
      throw new DomainError(400, 'FEISHU_CALLBACK_INVALID', '飞书卡片动作缺少操作者、事件标识或受支持的动作内容。');
    }

    const [identity] = await this.runtime.db.select({
      personId: externalIdentities.personId,
      tenantId: externalIdentities.tenantId,
    }).from(externalIdentities)
      .innerJoin(people, and(
        eq(people.tenantId, externalIdentities.tenantId),
        eq(people.id, externalIdentities.personId),
        eq(people.active, true),
      ))
      .innerJoin(tenants, and(
        eq(tenants.id, externalIdentities.tenantId),
        eq(tenants.feishuTenantKey, config.tenantKey),
      ))
      .where(and(
        eq(externalIdentities.providerTenantKey, config.tenantKey),
        eq(externalIdentities.appId, config.appId),
        eq(externalIdentities.openId, openId),
      ));
    if (!identity) throw new DomainError(403, 'FEISHU_OPERATOR_UNKNOWN', '飞书卡片操作者未映射为当前在职系统人员。');

    const command = parsedAction.data;
    if (command.action === 'pass_handoff') {
      // Answer a stale card or a refused gate on the card itself instead of queueing a move that will fail.
      try {
        await this.workService().handoffPass({ tenantId: identity.tenantId, personId: identity.personId }, command.objectId, command.version);
      } catch (error) {
        if (error instanceof DomainError) {
          const card = await this.cardInState(identity.tenantId, command.idempotencyKey, () => ({ kind: 'failed', text: `没能完成：${error.message}` }));
          return { toast: { type: 'warning', content: error.message }, ...card };
        }
        throw error;
      }
    }
    const frozenWorkEpoch = await this.deliveryWorkEpoch(identity.tenantId, command.idempotencyKey);
    const inserted = await tenantTransaction(
      this.runtime,
      { tenantId: identity.tenantId, personId: identity.personId },
      'work',
      'work.feishu.callback.enqueue',
      async tx => {
        const [currentIdentity] = await tx.select({
          personId: externalIdentities.personId,
          tenantId: externalIdentities.tenantId,
        }).from(externalIdentities)
          .innerJoin(people, and(
            eq(people.tenantId, externalIdentities.tenantId),
            eq(people.id, externalIdentities.personId),
            eq(people.active, true),
          ))
          .innerJoin(tenants, and(
            eq(tenants.id, externalIdentities.tenantId),
            eq(tenants.feishuTenantKey, config.tenantKey),
          ))
          .where(and(
            eq(externalIdentities.providerTenantKey, config.tenantKey),
            eq(externalIdentities.appId, config.appId),
            eq(externalIdentities.openId, openId),
            eq(externalIdentities.tenantId, identity.tenantId),
            eq(externalIdentities.personId, identity.personId),
          )).for('share');
        if (!currentIdentity) throw new DomainError(403, 'FEISHU_OPERATOR_UNKNOWN', '飞书卡片操作者未映射为当前在职系统人员。');
        const [delivery] = await tx.select({
          id: notificationDeliveries.id,
          action: notificationDeliveries.action,
          source: notificationDeliveries.source,
          status: notificationDeliveries.status,
          targetPersonId: notificationDeliveries.targetPersonId,
          tenantId: notificationDeliveries.tenantId,
        }).from(notificationDeliveries).where(and(
          eq(notificationDeliveries.id, command.idempotencyKey),
          eq(notificationDeliveries.tenantId, currentIdentity.tenantId),
          eq(notificationDeliveries.targetPersonId, currentIdentity.personId),
          eq(notificationDeliveries.deliveryPart, 'message'),
        )).for('share');
        const source = delivery ? notificationSourceSchema.safeParse(delivery.source) : null;
        if (!delivery
          || !source?.success
          || delivery.status !== 'accepted'
          || delivery.action !== deliveryActionFor(command.action)
          || source.data.resource.owner !== 'work'
          || source.data.resource.type !== 'issue'
          || source.data.resource.contractVersion !== 1
          || source.data.resource.id !== command.objectId
          || source.data.version !== command.version) {
          throw new DomainError(403, 'FEISHU_CALLBACK_REJECTED', '飞书卡片动作不属于当前操作者或已不再对应原始工作项版本。');
        }
        if (await this.deliveryWorkEpoch(currentIdentity.tenantId, command.idempotencyKey, tx) !== frozenWorkEpoch) {
          throw new DomainError(403, 'FEISHU_CALLBACK_REJECTED', '飞书卡片动作不再保留原始工作执行版本。');
        }
        const [recorded] = await tx.insert(feishuCallbackEvents).values({
          eventId,
          tenantId: currentIdentity.tenantId,
          personId: currentIdentity.personId,
          operatorOpenId: openId,
          deliveryId: delivery.id,
          action: command.action,
          objectId: command.objectId,
          objectVersion: command.version,
          status: 'queued',
        }).onConflictDoNothing().returning({ eventId: feishuCallbackEvents.eventId });
        if (recorded) {
          const job = await enqueueModuleJob(this.runtime, tx, {
            key: 'feishu-callback',
            source: { owner: 'work', key: `callback:${eventId}` },
            payload: { eventId },
            dedupeKey: `feishu-callback:${eventId}`,
            participants: ['feishu'],
          });
          await tx.update(feishuCallbackEvents).set({ jobId: job.id }).where(and(
            eq(feishuCallbackEvents.eventId, eventId),
            eq(feishuCallbackEvents.tenantId, currentIdentity.tenantId),
          ));
          // Once the action is done or refused, the card is rewritten to say so.
          if (this.cards) {
            await enqueueModuleJob(this.runtime, tx, {
              key: 'notification-card',
              source: { owner: 'work', key: `callback-card:${eventId}` },
              payload: { deliveryId: delivery.id, eventId },
              dedupeKey: `notification-card:${eventId}`,
              participants: ['notifications', 'feishu'],
            });
          }
        }
        return Boolean(recorded);
      },
    );
    if (!inserted) return { toast: { type: 'info', content: '该卡片动作已处理或正在处理，请回到工作项查看当前状态。' } };
    const pending = await this.cardInState(identity.tenantId, command.idempotencyKey, card => ({ kind: 'pending', text: cardPendingText(command.action, card) }));
    return { toast: { type: 'success', content: receivedToast[command.action]! }, ...pending };
  }

  /** The clicked card redrawn in `state`, as a callback response; nothing when the card cannot be found. */
  private async cardInState(tenantId: string, deliveryId: string, state: (card: Record<string, unknown>) => CardState): Promise<Pick<CallbackResult, 'card'>> {
    const sent = await this.cards?.deliveredCard(tenantId, deliveryId).catch(() => null);
    if (!sent) return {};
    return { card: { type: 'raw', data: cardInState(sent.card, state(sent.card)) } };
  }

  async processFeishuCallback(): Promise<void> {
    const execution = requireModuleJob(this.runtime, 'feishu-callback');
    const work = this.workService();
    const eventId = stringField(execution.payload.eventId);
    if (!eventId) quarantineModuleJob('飞书回调任务缺少原始事件标识。');

    const [event] = await this.runtime.db.select().from(feishuCallbackEvents)
      .where(eq(feishuCallbackEvents.eventId, eventId));
    if (
      !event
      || event.tenantId !== execution.tenantId
      || event.jobId !== execution.id
    ) {
      quarantineModuleJob('飞书回调任务与事件记录的租户或业务任务绑定不匹配。');
    }
    if (execution.sourceOwner !== 'work' || execution.sourceKey !== `callback:${eventId}`) {
      quarantineModuleJob('飞书回调任务不保留原始项目协作来源。');
    }
    if (event.status === 'accepted' || event.status === 'rejected') return;
    // An acceptance runs after its own validation commits, so a retry may find it `processing`.
    if (event.status !== 'queued' && !(event.status === 'processing' && appliedAfterValidation(event.action))) {
      quarantineModuleJob('飞书回调事件不是可执行的排队状态。');
    }

    const actorAuthority = execution.authority;
    if (!('personId' in actorAuthority)) {
      quarantineModuleJob('飞书回调任务不保留原始验证操作者。');
    }
    if (execution.sourceActorId !== actorAuthority.personId || actorAuthority.personId !== event.personId) {
      quarantineModuleJob('飞书回调任务不保留原始验证操作者。');
    }
    const config = callbackConfig();
    if (!config) {
      await this.rejectCallback(execution, event, '飞书卡片回调配置已移除，不能执行已验证的动作。');
      return;
    }

    try {
      const frozenWorkEpoch = await this.deliveryWorkEpoch(event.tenantId, event.deliveryId);
      let acceptAs = null as Actor | null;
      await tenantTransaction(
        this.runtime,
        actorAuthority,
        'work',
        'work.feishu.callback.apply',
        async tx => {
          const [current] = await tx.select().from(feishuCallbackEvents).where(and(
            eq(feishuCallbackEvents.eventId, eventId),
            eq(feishuCallbackEvents.tenantId, execution.tenantId),
            eq(feishuCallbackEvents.jobId, execution.id),
          )).for('update');
          if (!current || current.status === 'accepted' || current.status === 'rejected') return;
          if (current.status !== 'queued' && !(current.status === 'processing' && appliedAfterValidation(current.action))) {
            quarantineModuleJob('飞书回调事件状态与任务执行不匹配。');
          }

          const actor = await this.currentCallbackActor(current, config, tx);
          if (actor.personId !== actorAuthority.personId || current.personId !== actorAuthority.personId) {
            quarantineModuleJob('飞书回调当前身份不再与任务原始操作者匹配。');
          }
          await this.assertCallbackDelivery(current, actor, frozenWorkEpoch, tx);
          if (appliedAfterValidation(current.action)) {
            // Acceptance refreshes code evidence outside any transaction; it runs once this validation commits.
            await tx.update(feishuCallbackEvents).set({ status: 'processing' }).where(and(
              eq(feishuCallbackEvents.eventId, current.eventId), eq(feishuCallbackEvents.tenantId, execution.tenantId),
            ));
            acceptAs = actor;
            return;
          }
          await work.respondToIssue(actor, current.objectId, {
            note: '',
            response: 'accept',
            version: current.objectVersion,
          });
          await tx.update(feishuCallbackEvents).set({ status: 'accepted', error: null }).where(and(
            eq(feishuCallbackEvents.eventId, current.eventId),
            eq(feishuCallbackEvents.tenantId, execution.tenantId),
            eq(feishuCallbackEvents.jobId, execution.id),
            eq(feishuCallbackEvents.status, 'queued'),
          ));
        },
      );
      if (acceptAs) await (event.action === 'pass_handoff' ? this.applyPass(execution, event, acceptAs) : this.applyAcceptance(execution, event, acceptAs));
    } catch (error) {
      if (error instanceof DomainError) {
        await this.rejectCallback(execution, event, error.message);
        return;
      }
      throw error;
    }
  }

  /** Accepts the work item as the verified acceptor, then settles the callback event. */
  private async applyAcceptance(execution: ModuleJobExecution, event: CallbackEvent, actor: Actor): Promise<void> {
    const work = this.workService();
    try {
      await work.transitionIssue(actor, event.objectId, { status: 'done', version: event.objectVersion }, undefined, 'webhook');
    } catch (error) {
      // A retry after the acceptance already went through finds the item done at the next version.
      const issue = await work.getIssue(actor, event.objectId).catch(() => null);
      if (!(issue?.status === 'done' && issue.rowVersion === event.objectVersion + 1)) throw error;
    }
    await this.runtime.db.update(feishuCallbackEvents).set({ status: 'accepted', error: null }).where(and(
      eq(feishuCallbackEvents.eventId, event.eventId),
      eq(feishuCallbackEvents.tenantId, execution.tenantId),
      eq(feishuCallbackEvents.jobId, execution.id),
      eq(feishuCallbackEvents.status, 'processing'),
    ));
  }

  /** Moves handed-off work on as its verified handler, then settles the callback event. */
  private async applyPass(execution: ModuleJobExecution, event: CallbackEvent, actor: Actor): Promise<void> {
    const work = this.workService();
    try {
      await work.passHandoff(actor, event.objectId, event.objectVersion);
    } catch (error) {
      // A retry after the move already went through finds the item one version on, moved by this person from the card.
      const [change] = await this.runtime.db.select({ actorId: issueStatusChanges.actorId, via: issueStatusChanges.via }).from(issueStatusChanges)
        .where(and(eq(issueStatusChanges.tenantId, execution.tenantId), eq(issueStatusChanges.issueId, event.objectId)))
        .orderBy(desc(issueStatusChanges.createdAt)).limit(1);
      const issue = await work.getIssue(actor, event.objectId).catch(() => null);
      if (!(issue?.rowVersion === event.objectVersion + 1 && change?.actorId === actor.personId && change.via === 'webhook')) throw error;
    }
    await this.runtime.db.update(feishuCallbackEvents).set({ status: 'accepted', error: null }).where(and(
      eq(feishuCallbackEvents.eventId, event.eventId),
      eq(feishuCallbackEvents.tenantId, execution.tenantId),
      eq(feishuCallbackEvents.jobId, execution.id),
      eq(feishuCallbackEvents.status, 'processing'),
    ));
  }

  async settleCallbackJob(tx: ModuleTransaction, job: JobRecord, reason: string): Promise<void> {
    const eventId = stringField(job.payload.eventId);
    if (!eventId) return;
    await tx.update(feishuCallbackEvents).set({ status: 'rejected', error: reason }).where(and(
      eq(feishuCallbackEvents.eventId, eventId),
      eq(feishuCallbackEvents.tenantId, job.tenantId),
      eq(feishuCallbackEvents.jobId, job.id),
      inArray(feishuCallbackEvents.status, ['queued', 'processing']),
    ));
  }

  private async rejectCallback(execution: ModuleJobExecution, event: CallbackEvent, error: string): Promise<void> {
    await moduleJobOutcomeTransaction(this.runtime, async tx => {
      await tx.update(feishuCallbackEvents).set({ status: 'rejected', error }).where(and(
        eq(feishuCallbackEvents.eventId, event.eventId),
        eq(feishuCallbackEvents.tenantId, execution.tenantId),
        eq(feishuCallbackEvents.jobId, execution.id),
        inArray(feishuCallbackEvents.status, ['queued', 'processing']),
      ));
    });
  }

  private workService(): WorkService {
    if (!this.work) {
      throw new DomainError(503, 'WORK_NOT_AVAILABLE', '当前部署未启用项目协作，不能处理项目飞书回调。');
    }
    return this.work;
  }

  private async currentCallbackActor(event: CallbackEvent, config: CallbackConfig, tx?: ModuleTransaction): Promise<Actor> {
    const db = tx ?? this.runtime.db;
    const query = db.select({ personId: externalIdentities.personId })
      .from(externalIdentities)
      .innerJoin(people, and(
        eq(people.tenantId, externalIdentities.tenantId),
        eq(people.id, externalIdentities.personId),
        eq(people.active, true),
      ))
      .innerJoin(tenants, and(
        eq(tenants.id, externalIdentities.tenantId),
        eq(tenants.feishuTenantKey, config.tenantKey),
      ))
      .where(and(
        eq(externalIdentities.tenantId, event.tenantId),
        eq(externalIdentities.personId, event.personId),
        eq(externalIdentities.providerTenantKey, config.tenantKey),
        eq(externalIdentities.appId, config.appId),
        eq(externalIdentities.openId, event.operatorOpenId),
      ));
    const [identity] = tx ? await query.for('share') : await query;
    if (!identity) throw new DomainError(403, 'FEISHU_OPERATOR_UNKNOWN', '飞书卡片操作者已不再映射为当前在职系统人员。');
    return { tenantId: event.tenantId, personId: identity.personId };
  }

  private async deliveryWorkEpoch(tenantId: string, deliveryId: string, tx?: ModuleTransaction): Promise<number> {
    const db = tx ?? this.runtime.db;
    const query = db.select({
      deliveryId: notificationDeliveries.id,
      deliveryJobId: notificationDeliveries.jobId,
      eventKey: notificationDeliveries.eventKey,
      initiatedBy: notificationDeliveries.initiatedBy,
      sourceJobId: moduleJobs.id,
      sourceJobKey: moduleJobs.key,
      sourceJobOwner: moduleJobs.owner,
      sourceOwner: moduleJobs.sourceOwner,
      sourceKey: moduleJobs.sourceKey,
      sourceActorId: moduleJobs.sourceActorId,
      requiredModuleIds: moduleJobs.requiredModuleIds,
      epochs: moduleJobs.epochs,
    }).from(notificationDeliveries)
      .innerJoin(moduleJobs, and(
        eq(moduleJobs.id, notificationDeliveries.jobId),
        eq(moduleJobs.tenantId, notificationDeliveries.tenantId),
      ))
      .where(and(
        eq(notificationDeliveries.id, deliveryId),
        eq(notificationDeliveries.tenantId, tenantId),
      ));
    const [evidence] = tx ? await query.for('share') : await query;
    if (!evidence
      || !evidence.deliveryJobId
      || evidence.sourceJobId !== evidence.deliveryJobId
      || evidence.sourceJobKey !== 'notification'
      || evidence.sourceJobOwner !== 'notifications'
      || evidence.sourceOwner !== 'work'
      || evidence.sourceKey !== `${evidence.eventKey}:${evidence.deliveryId}`
      || evidence.sourceActorId !== evidence.initiatedBy
      || !evidence.requiredModuleIds.includes('work')) {
      throw new DomainError(403, 'FEISHU_CALLBACK_REJECTED', '飞书卡片动作缺少原始工作投递依据。');
    }
    const workEpochs = evidence.epochs.filter(stamp => stamp.moduleId === 'work');
    if (workEpochs.length !== 1 || !Number.isSafeInteger(workEpochs[0]?.epoch) || workEpochs[0]!.epoch <= 0) {
      throw new DomainError(403, 'FEISHU_CALLBACK_REJECTED', '飞书卡片动作缺少可核验的原始工作执行版本。');
    }
    return workEpochs[0]!.epoch;
  }

  private async assertCallbackDelivery(
    event: CallbackEvent,
    actor: Actor,
    frozenWorkEpoch: number,
    tx?: ModuleTransaction,
  ): Promise<void> {
    const db = tx ?? this.runtime.db;
    const query = db.select({ id: notificationDeliveries.id, source: notificationDeliveries.source }).from(notificationDeliveries)
      .where(and(
        eq(notificationDeliveries.id, event.deliveryId),
        eq(notificationDeliveries.tenantId, actor.tenantId),
        eq(notificationDeliveries.targetType, 'person'),
        eq(notificationDeliveries.targetPersonId, actor.personId),
        eq(notificationDeliveries.status, 'accepted'),
        eq(notificationDeliveries.deliveryPart, 'message'),
        eq(notificationDeliveries.action, deliveryActionFor(event.action)),
      ));
    const [delivery] = tx ? await query.for('share') : await query;
    const source = delivery ? notificationSourceSchema.safeParse(delivery.source) : null;
    if (!delivery
      || !source?.success
      || source.data.resource.owner !== 'work'
      || source.data.resource.type !== 'issue'
      || source.data.resource.contractVersion !== 1
      || source.data.resource.id !== event.objectId
      || source.data.version !== event.objectVersion) {
      throw new DomainError(403, 'FEISHU_CALLBACK_REJECTED', '飞书卡片动作的收件人、来源或版本已不再有效。');
    }
    if (await this.deliveryWorkEpoch(actor.tenantId, event.deliveryId, tx) !== frozenWorkEpoch) {
      throw new DomainError(403, 'FEISHU_CALLBACK_REJECTED', '飞书卡片动作不再保留原始工作执行版本。');
    }
  }

}



function parseActionValue(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

