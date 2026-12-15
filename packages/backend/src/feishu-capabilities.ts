import { and, eq, sql } from 'drizzle-orm';
import {
  externalOperationRequests,
  feishuCapabilityCheckInputSchema,
  feishuSelfMessageInputSchema,
  feishuSelfMessageResultSchema,
  type Actor,
  type FeishuCapabilityCatalog,
  type FeishuCapabilityCheckInput,
  type FeishuCapabilityDefinition,
  type FeishuCapabilityReport,
  type FeishuProbe,
  type FeishuSelfMessageInput,
  type FeishuSelfMessageResult,
} from '@yfp/contracts';
import { auditEvents, externalIdentities, people, tenants, type ExternalOperationRecord, type Runtime } from '@yfp/database';
import { DomainError } from './errors.js';
import { callbackConfig, feishuEventTransport } from './feishu-callback-auth.js';
import {
  authorizeExternalOperation,
  dispatchExternalOperation,
  type ExternalAuthorization,
  type ExternalOperationProjection,
  type ExternalOutcome,
} from './external-operations.js';
import { organizationAdminPredicate } from './grants.js';
import { FeishuDocumentMetadataResolver, parseFeishuDocumentUrl } from './feishu-document-metadata.js';
import { tenantTransaction, type ModuleTransaction, withTenantInvocation } from './tenant-transaction.js';

const selfMessageText = 'YFP 飞书接入测试：这是一条由你在管理页主动确认发送的测试消息，无需回复。';
const selfMessageAction = 'feishu.capability.self_message';
const contactAlternatives = ['contact:contact:access_as_app', 'contact:contact:readonly_as_app'];
const capabilities: FeishuCapabilityDefinition[] = [
  {
    id: 'messages', title: '机器人消息', description: '工作提醒、审批通知、日报周报提醒。',
    scopeGroups: [['im:message:send_as_bot', 'im:message', 'im:message:send']], userAuthorization: false,
    resourceHint: '开启并发布机器人，收件人在应用可用范围。仅显式确认后给当前管理员本人发送固定测试文本；飞书接受不等于送达或已读。',
    documentationUrl: 'https://open.feishu.cn/document/server-docs/im-v1/message/create',
  },
  {
    id: 'chats', title: '机器人可见群', description: '发现可绑定的项目群，不采集群聊消息。',
    scopeGroups: [['im:chat:readonly', 'im:chat:read', 'im:chat', 'im:chat.group_info:readonly']], userAuthorization: false,
    resourceHint: '机器人须加入目标群。只探测一页群列表，不证明任意群可访问或可发言；项目群通知仍经绑定、预览和确认。',
    documentationUrl: 'https://open.feishu.cn/document/server-docs/group/chat/list',
  },
  {
    id: 'im_files', title: '消息文件与图片', description: '将已扫描、已授权的附件转发给指定成员。',
    scopeGroups: [['im:resource:upload', 'im:resource'], ['im:message:send_as_bot', 'im:message', 'im:message:send']], userAuthorization: false,
    resourceHint: '上传文件会创建飞书资源，不能通过只读探测证明。实际转发还需消息权限；到具体工作项预览附件并确认私发，核对逐目标结果。',
    documentationUrl: 'https://open.feishu.cn/document/server-docs/im-v1/file/create',
  },
  {
    id: 'drive_files', title: '云空间文件', description: '验证应用能否列出指定共享文件夹中的文件。',
    scopeGroups: [['space:document:retrieve', 'drive:drive:readonly', 'drive:drive']], userAuthorization: false,
    resourceHint: '需将测试文件夹授权给应用。只读取一页列表，不下载文件、不递归；成功不代表 IM 上传可用。',
    documentationUrl: 'https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/drive-v1/file/list',
  },
  {
    id: 'documents', title: '当前用户的文档', description: '读取 Docx、Wiki、Sheets、Bitable 链接的元数据。',
    scopeGroups: [['offline_access'], ['docx:document:readonly', 'docx:document'], ['wiki:node:read', 'wiki:wiki:readonly', 'wiki:wiki'], ['sheets:spreadsheet:readonly', 'sheets:spreadsheet', 'drive:drive:readonly', 'drive:drive'], ['base:app:read', 'bitable:app:readonly', 'bitable:app']], userAuthorization: true,
    resourceHint: '应用权限之外，还需当前用户 OAuth 授权及源文档访问权。只验证输入的一个链接，不读取正文；必要时会轮换并加密保存用户令牌。',
    documentationUrl: 'https://open.feishu.cn/document/server-docs/docs/docx-v1/document/get',
  },
  {
    id: 'document_archive', title: 'Agent 存档到飞书文档', description: '经用户确认后，在其本人云空间创建 Docx 文档并写入 Agent 整理的内容。',
    scopeGroups: [['offline_access'], ['docx:document'], ['drive:drive.metadata:readonly', 'drive:drive']], userAuthorization: true,
    resourceHint: '以当前用户身份创建，文档归用户本人所有；需用户重新连接飞书文档以授予创建权限。不做写入探测，元数据权限仅用于取回文档链接。',
    documentationUrl: 'https://open.feishu.cn/document/server-docs/docs/docs/docx-v1/document/create',
  },
  {
    id: 'directory', title: '授权员工目录', description: '按应用通讯录数据范围发现部门树、部门负责人、员工与直属上级。',
    scopeGroups: [
      ['contact:contact.base:readonly', ...contactAlternatives],
      ['contact:user.employee_id:readonly'],
      ['contact:user.base:readonly', ...contactAlternatives],
      ['contact:user.employee:readonly', ...contactAlternatives],
      ['contact:user.department:readonly', ...contactAlternatives],
      ['contact:department.base:readonly', ...contactAlternatives],
    ], userAuthorization: false,
    resourceHint: '先读取一页授权范围，再取一个授权部门或直属员工样本。不会同步、修改或停用人员，也不证明已覆盖全员；完整同步使用下方通讯录功能。',
    documentationUrl: 'https://open.feishu.cn/document/server-docs/contact-v3/scope/list',
  },
];

type Config = { appId: string; appSecret: string; tenantKey: string };
type SelfMessagePreparation = { existing: FeishuSelfMessageResult } | { config: Config };
type SelfMessageClaim = { existing: FeishuSelfMessageResult } | { authorized: ExternalAuthorization };
type ApiResult = { probe: FeishuProbe; body: Record<string, unknown>; data: Record<string, unknown> };
const probe = (status: FeishuProbe['status'], message: string, checked = true): FeishuProbe => ({
  status, message, checkedAt: checked ? new Date().toISOString() : null,
});

export class FeishuCapabilityService {
  constructor(private readonly runtime: Runtime, private readonly fetcher: typeof fetch = fetch) {}

  async getCatalog(actor: Actor): Promise<FeishuCapabilityCatalog> {
    const tenantKey = await this.requireAdmin(actor);
    const appId = process.env.FEISHU_APP_ID?.trim() || null;
    const config = this.config(tenantKey);
    return {
      appId,
      consoleUrl: appId ? `https://open.feishu.cn/app/${encodeURIComponent(appId)}` : 'https://open.feishu.cn/app',
      configured: Boolean(config),
      configurationMessage: config ? '应用凭据与当前租户匹配；尚未证明鉴权、授权或目标资源可用。' : '缺少应用凭据/租户标识，或部署的飞书租户与当前组织不匹配。请由部署管理员检查环境配置。',
      callbackConfigured: Boolean(config && callbackConfig()),
      callbackTransport: feishuEventTransport(),
      capabilities,
      selfMessageText,
    };
  }

  async check(actor: Actor, input: FeishuCapabilityCheckInput): Promise<FeishuCapabilityReport> {
    const parsed = feishuCapabilityCheckInputSchema.parse(input);
    // Validate untrusted links before token refresh or any network request.
    if (parsed.documentUrl) parseFeishuDocumentUrl(parsed.documentUrl);
    return withTenantInvocation(this.runtime, actor, 'feishu', 'feishu.capability.check', async () => {
      const tenantKey = await tenantTransaction(
        this.runtime,
        actor,
        'feishu',
        'feishu.capability.check',
        tx => this.requireAdmin(actor, tx),
      );
      const config = this.config(tenantKey);
      const report: FeishuCapabilityReport = {
        checkedAt: new Date().toISOString(),
        authentication: probe('blocked', '飞书应用凭据或租户配置不完整。'),
        authorization: probe('not_tested', '尚未读取已授权 scope。', false),
        checks: capabilities.map(item => ({
          id: item.id, permissionState: 'unknown', missingScopeGroups: [],
          probe: probe('not_tested', '尚未执行该能力的资源或写入验证。', false),
        })),
      };
      if (!config) return report;
      const auth = await this.authenticate(config);
      report.authentication = auth.probe;
      const token = auth.token;
      if (!token) return report;
      const authorization = await this.call('/application/v6/scopes', token);
      const scopeRows = authorization.data.scopes;
      const validScopes = Array.isArray(scopeRows) && scopeRows.every(row => {
        const item = object(row);
        return typeof item.scope_name === 'string' && (item.grant_status === 1 || item.grant_status === 2);
      });
      report.authorization = authorization.probe.status !== 'passed' ? authorization.probe
        : validScopes ? probe('passed', '已读取当前应用 scope 授权快照；未返回的权限记为未知，不据此推断已拒绝。')
          : probe('unknown', '飞书返回的 scope 结构不完整，不能判断是否授权。');
      const grants = new Map<string, number>();
      if (report.authorization.status === 'passed' && Array.isArray(scopeRows)) {
        for (const row of scopeRows) {
          const item = object(row);
          grants.set(item.scope_name as string, item.grant_status as number);
        }
      }
      await Promise.all(report.checks.map(async (check, index) => {
        const definition = capabilities[index];
        const states = definition.scopeGroups.map(group => group.some(scope => grants.get(scope) === 1) ? 'granted'
          : group.every(scope => grants.get(scope) === 2) ? 'missing' : 'unknown');
        check.permissionState = states.every(state => state === 'granted') ? 'granted' : states.includes('missing') ? 'missing' : 'unknown';
        check.missingScopeGroups = definition.scopeGroups.filter((_group, i) => states[i] === 'missing');
        if (check.id === 'chats') {
          const result = await this.call('/im/v1/chats?page_size=1', token);
          check.probe = this.listProbe(result, 'items', '机器人可见群');
        } else if (check.id === 'directory') {
          check.probe = await this.checkDirectory(token);
        } else if (check.id === 'drive_files' && parsed.folderToken) {
          const result = await this.call(`/drive/v1/files?page_size=1&folder_token=${encodeURIComponent(parsed.folderToken)}`, token);
          check.probe = this.listProbe(result, 'files', '该文件夹文件');
        } else if (check.id === 'documents' && parsed.documentUrl) {
          const result = await new FeishuDocumentMetadataResolver(this.runtime, this.fetcher).resolveFeishuDocumentReference(actor, parsed.documentUrl);
          check.probe = result.sourceAuthorized ? probe('passed', '当前用户可读取该链接的元数据；未读取正文，也未验证其他文档。')
            : probe(result.status === 'restricted' || result.status === 'reconnect_required' ? 'blocked' : 'unknown',
              result.status === 'reconnect_required' ? '当前用户需重新连接飞书并授权文档读取。'
                : result.status === 'restricted' ? '当前用户没有该源文档权限，或缺少相应 OAuth scope。'
                  : result.status === 'not_found' ? '该文档不存在或当前用户无法确认其存在。'
                    : '未能确认当前用户的文档访问权；检查令牌加密配置、网络及源文档状态。');
        }
      }));
      return report;
    });
  }

  async sendSelfMessage(actor: Actor, input: FeishuSelfMessageInput, source?: { owner: string; qualify: (tx: ModuleTransaction) => Promise<void> }): Promise<FeishuSelfMessageResult> {
    const parsed = feishuSelfMessageInputSchema.parse(input);
    return withTenantInvocation(this.runtime, actor, 'feishu', 'feishu.capability.self-message', async () => {
      const prepared = await tenantTransaction<SelfMessagePreparation>(
        this.runtime,
        actor,
        'feishu',
        'feishu.capability.self-message.prepare',
        async tx => {
          const tenantKey = await this.requireAdmin(actor, tx);
          await source?.qualify(tx);
          const config = this.config(tenantKey);
          if (!config) throw new DomainError(503, 'FEISHU_NOT_CONFIGURED', '飞书应用凭据或当前租户配置不完整');
          const existing = await this.priorMessage(actor, parsed.requestId, config, tx);
          return existing ? { existing } : { config };
        },
      );
      if ('existing' in prepared) return prepared.existing;

      // Credential exchange is read-only infrastructure; the target is requalified below with the send authorization.
      const auth = await this.authenticate(prepared.config);
      if (!auth.token) {
        return { status: 'rejected', checkedAt: new Date().toISOString(), message: auth.probe.message, code: auth.probe.code ?? null, messageId: null };
      }

      const pending: FeishuSelfMessageResult = {
        status: 'unknown', checkedAt: new Date().toISOString(), code: null, messageId: null,
        message: '发送处理中或外部结果未知。请先在飞书核对，不要以新请求重复发送。',
      };
      const claimed = await tenantTransaction<SelfMessageClaim>(
        this.runtime,
        actor,
        'feishu',
        'feishu.capability.self-message.authorize',
        async tx => {
          const tenantKey = await this.requireAdmin(actor, tx);
          await source?.qualify(tx);
          const config = this.config(tenantKey);
          if (!config || config.appId !== prepared.config.appId || config.tenantKey !== prepared.config.tenantKey) {
            throw new DomainError(409, 'FEISHU_CONFIGURATION_CHANGED', '飞书应用配置已变更，未使用过期配置发送测试消息。');
          }
          const existing = await this.priorMessage(actor, parsed.requestId, config, tx);
          if (existing) return { existing };

          const recipientId = parsed.recipientPersonId ?? actor.personId;
          const toSelf = recipientId === actor.personId;
          // Only the admin console may address someone else; other owners (reports) keep the self-only contract.
          if (!toSelf && source) throw new DomainError(403, 'FEISHU_TEST_RECIPIENT_FORBIDDEN', '此入口只能给本人发送测试消息');
          const [recipient] = await tx.select({ id: people.id, name: people.name }).from(people).where(and(
            eq(people.tenantId, actor.tenantId), eq(people.id, recipientId), eq(people.active, true),
          ));
          if (!recipient) throw new DomainError(404, 'FEISHU_TEST_RECIPIENT_NOT_FOUND', '收件人不存在或已停用');
          const [identity] = await tx.select({ openId: externalIdentities.openId }).from(externalIdentities).where(and(
            eq(externalIdentities.tenantId, actor.tenantId),
            eq(externalIdentities.personId, recipient.id),
            eq(externalIdentities.appId, config.appId),
            eq(externalIdentities.providerTenantKey, config.tenantKey),
          )).for('share');
          if (!identity) {
            throw new DomainError(409, 'FEISHU_IDENTITY_REQUIRED', toSelf
              ? '当前管理员没有与此飞书应用绑定的身份，请先用飞书登录一次或同步通讯录'
              : `「${recipient.name}」没有与此飞书应用绑定的身份（未用飞书登录过，也未经通讯录同步），无法发送`);
          }
          let text = selfMessageText;
          if (!toSelf) {
            const [sender] = await tx.select({ name: people.name }).from(people).where(and(eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId)));
            text = `YFP 飞书接入测试：这是组织管理员「${sender?.name ?? '管理员'}」在管理页确认发送给你的测试消息，无需回复。`;
          }
          if (parsed.note) text = `${text}\n备注：${parsed.note}`;

          const [audit] = await tx.insert(auditEvents).values({
            id: parsed.requestId,
            tenantId: actor.tenantId,
            actorId: actor.personId,
            entityId: recipient.id,
            action: selfMessageAction,
            details: { ...this.selfMessageAuditDetails(config.appId, config.tenantKey, parsed.requestId, identity.openId, null, pending), recipientPersonId: recipient.id, recipientName: recipient.name, text },
          }).onConflictDoNothing().returning({ id: auditEvents.id });
          if (!audit) {
            const prior = await this.priorMessage(actor, parsed.requestId, config, tx);
            if (prior) return { existing: prior };
            throw new DomainError(409, 'REQUEST_ID_CONFLICT', '请求标识已使用，请勿跨用户或应用复用');
          }

          const authorized = await authorizeExternalOperation(this.runtime, tx, {
            action: 'feishu.message.create',
            source: { kind: 'feishu_self_message', id: parsed.requestId },
            provider: { appId: config.appId, tenantKey: config.tenantKey },
            request: {
              receiveIdType: 'open_id',
              receiveId: identity.openId,
              msgType: 'text',
              content: { text },
              uuid: parsed.requestId,
            },
            idempotencyKey: parsed.requestId,
          });
          const [bound] = await tx.update(auditEvents).set({
            details: { ...this.selfMessageAuditDetails(config.appId, config.tenantKey, parsed.requestId, identity.openId, authorized.operation.id, pending), recipientPersonId: recipient.id, recipientName: recipient.name, text },
          }).where(and(
            eq(auditEvents.id, parsed.requestId),
            eq(auditEvents.tenantId, actor.tenantId),
            eq(auditEvents.actorId, actor.personId),
            eq(auditEvents.entityId, recipient.id),
            eq(auditEvents.action, selfMessageAction),
            sql`${auditEvents.details}->>'appId' = ${config.appId}`,
            sql`${auditEvents.details}->>'tenantKey' = ${config.tenantKey}`,
            sql`${auditEvents.details}->>'requestId' = ${parsed.requestId}`,
            sql`${auditEvents.details}->>'recipientOpenId' = ${identity.openId}`,
          )).returning({ id: auditEvents.id });
          if (!bound) throw new DomainError(409, 'SELF_MESSAGE_AUDIT_MISSING', '原测试消息审计请求不可用');
          return { authorized };
        },
      );
      if ('existing' in claimed) return claimed.existing;

      const operation = await dispatchExternalOperation(
        this.runtime,
        claimed.authorized,
        operation => this.dispatchSelfMessage(auth.token!, operation),
        this.settleExternalOperation,
      );
      return this.selfMessageResult(operation);
    });
  }

  private async dispatchSelfMessage(token: string, operation: ExternalOperationRecord): Promise<ExternalOutcome> {
    const request = externalOperationRequests['feishu.message.create'].parse(operation.request);
    const sent = await this.call(`/im/v1/messages?receive_id_type=${encodeURIComponent(request.receiveIdType)}`, token, {
      method: 'POST',
      body: JSON.stringify({
        receive_id: request.receiveId,
        msg_type: request.msgType,
        content: JSON.stringify(request.content),
        uuid: request.uuid,
      }),
    });
    const messageId = typeof sent.data.message_id === 'string' && sent.data.message_id ? sent.data.message_id : null;
    if (sent.probe.status === 'passed' && messageId) {
      return { status: 'accepted', externalId: messageId, ...(sent.probe.code === undefined ? {} : { code: sent.probe.code }) };
    }
    if (sent.probe.code !== undefined && sent.probe.code !== 0 && sent.probe.code !== 230049 && (sent.probe.httpStatus ?? 500) < 500) {
      return { status: 'rejected', reason: messageRejectionReason(sent.probe.code, sent.body.msg, sent.probe.message), code: sent.probe.code };
    }
    return {
      status: 'unknown_external',
      reason: sent.probe.message,
      ...(sent.probe.code === undefined ? {} : { code: sent.probe.code }),
    };
  }

  readonly settleExternalOperation: ExternalOperationProjection = async (tx, operation): Promise<void> => {
    if (
      operation.owner !== 'feishu'
      || operation.sourceKind !== 'feishu_self_message'
      || operation.action !== 'feishu.message.create'
      || operation.provider !== 'feishu'
      || !operation.providerAppId
      || !operation.providerTenantKey
      || !operation.actorId
      || operation.systemSource !== null
      || operation.sourceActorId !== operation.actorId
    ) {
      throw new DomainError(409, 'EXTERNAL_PROJECTION_SOURCE_MISMATCH', '外部操作不属于本人测试消息的可收尾合同。');
    }
    const request = externalOperationRequests['feishu.message.create'].parse(operation.request);
    if (
      request.receiveIdType !== 'open_id'
      || request.msgType !== 'text'
      || request.uuid !== operation.idempotencyKey
      || operation.sourceId !== operation.idempotencyKey
    ) {
      throw new DomainError(409, 'EXTERNAL_PROJECTION_SOURCE_MISMATCH', '本人测试消息未保留原始请求和接收人。');
    }
    const [audit] = await tx.select({ details: auditEvents.details }).from(auditEvents).where(and(
      eq(auditEvents.id, operation.sourceId),
      eq(auditEvents.tenantId, operation.tenantId),
      eq(auditEvents.actorId, operation.actorId),
      eq(auditEvents.action, selfMessageAction),
    )).for('update');
    if (
      !audit
      || audit.details.appId !== operation.providerAppId
      || audit.details.tenantKey !== operation.providerTenantKey
      || audit.details.requestId !== operation.sourceId
      || audit.details.recipientOpenId !== request.receiveId
      || audit.details.operationId !== operation.id
    ) {
      throw new DomainError(409, 'EXTERNAL_PROJECTION_SOURCE_MISMATCH', '本人测试消息审计记录不再匹配原外部操作。');
    }
    const result = this.selfMessageResult(operation);
    const currentResult = feishuSelfMessageResultSchema.safeParse(audit.details.result);
    if (currentResult.success && sameSelfMessageResult(currentResult.data, result)) return;
    await tx.update(auditEvents).set({
      details: {
        ...audit.details,
        ...this.selfMessageAuditDetails(
          operation.providerAppId,
          operation.providerTenantKey,
          operation.sourceId,
          request.receiveId,
          operation.id,
          result,
        ),
      },
    }).where(and(
      eq(auditEvents.id, operation.sourceId),
      eq(auditEvents.tenantId, operation.tenantId),
    ));
  };

  private selfMessageResult(operation: ExternalOperationRecord): FeishuSelfMessageResult {
    const checkedAt = new Date(operation.settledAt ?? operation.authorizedAt).toISOString();
    if (operation.status === 'accepted') {
      return {
        status: 'accepted',
        checkedAt,
        message: '飞书已接受这条测试消息。请让收件人在飞书核对；这不证明送达、已读或群消息可用。',
        messageId: operation.externalId,
        code: operation.responseCode,
      };
    }
    if (operation.status === 'rejected') {
      return {
        status: 'rejected',
        checkedAt,
        message: operation.reason ?? '飞书拒绝了测试消息。',
        messageId: null,
        code: operation.responseCode,
      };
    }
    return {
      status: 'unknown',
      checkedAt,
      message: '发送处理中或外部结果未知。请先在飞书核对，不要以新请求重复发送。',
      messageId: null,
      code: operation.responseCode,
    };
  }

  private selfMessageAuditDetails(
    appId: string,
    tenantKey: string,
    requestId: string,
    recipientOpenId: string,
    operationId: string | null,
    result: FeishuSelfMessageResult,
  ): Record<string, unknown> {
    return { appId, tenantKey, requestId, recipientOpenId, operationId, result };
  }

  private async priorMessage(
    actor: Actor,
    requestId: string,
    config: Config,
    tx?: ModuleTransaction,
  ): Promise<FeishuSelfMessageResult | null> {
    const db = tx ?? this.runtime.db;
    const [event] = await db.select({ details: auditEvents.details }).from(auditEvents).where(and(
      eq(auditEvents.id, requestId),
      eq(auditEvents.tenantId, actor.tenantId),
      eq(auditEvents.actorId, actor.personId),
      eq(auditEvents.action, selfMessageAction),
    ));
    if (!event || event.details.appId !== config.appId || (event.details.tenantKey !== undefined && event.details.tenantKey !== config.tenantKey)) return null;
    return feishuSelfMessageResultSchema.parse(event.details.result);
  }

  private async checkDirectory(token: string): Promise<FeishuProbe> {
    const scope = await this.call('/contact/v3/scopes?department_id_type=open_department_id&user_id_type=user_id&page_size=1', token);
    if (scope.probe.status !== 'passed') return scope.probe;
    const departments = scope.data.department_ids;
    const users = scope.data.user_ids;
    if (!Array.isArray(departments) || !Array.isArray(users)) return probe('unknown', '授权范围缺少部门或用户字段；检查通讯录范围和 employee_id 字段权限，不能判断全员覆盖。');
    const departmentId = departments.find((value): value is string => typeof value === 'string' && value.length > 0);
    const userId = users.find((value): value is string => typeof value === 'string' && value.length > 0);
    if (!departmentId && !userId) return probe('unknown', '这一页没有可用于员工读取的部门/人员样本（可能还有分页或用户组）。不能据此认定目录为空，请检查数据范围或运行完整同步。');
    const sample = await this.call(departmentId
      ? `/contact/v3/users/find_by_department?department_id=${encodeURIComponent(departmentId)}&department_id_type=open_department_id&user_id_type=user_id&page_size=1`
      : `/contact/v3/users/${encodeURIComponent(userId!)}?department_id_type=open_department_id&user_id_type=user_id`, token);
    if (sample.probe.status !== 'passed') return sample.probe;
    const records = departmentId ? sample.data.items : [sample.data.user];
    if (!Array.isArray(records) || records.length === 0) return probe('unknown', '授权范围可读，但该样本部门未返回员工，尚不能验证员工字段读取。');
    const person = object(records[0]);
    if (!person.user_id || !person.open_id || !person.name || !Array.isArray(person.department_ids) || !Object.keys(object(person.status)).length) {
      return probe('blocked', '员工样本缺少稳定身份、姓名、部门或任职状态字段；请核对目录字段权限。不能以残缺结果更新人员。');
    }
    return probe('passed', '已读取一个授权员工样本及必要身份/部门/任职状态字段；未返回人员详情、未落库，不代表全员目录覆盖。');
  }

  private listProbe(result: ApiResult, field: string, name: string): FeishuProbe {
    if (result.probe.status !== 'passed') return result.probe;
    if (!Array.isArray(result.data[field])) return probe('unknown', '飞书成功响应缺少预期列表字段，未把它当作空列表或验证成功。');
    const items = result.data[field] as unknown[];
    return probe('passed', `已读取一页${name}，本页 ${items.length} 项${result.data.has_more === true ? '，仍有后续分页' : ''}。仅证明该列表请求可用，不证明其他资源或写入能力。`);
  }

  private async authenticate(config: Config): Promise<{ token: string | null; probe: FeishuProbe }> {
    const result = await this.call('/auth/v3/tenant_access_token/internal', null, {
      method: 'POST', body: JSON.stringify({ app_id: config.appId, app_secret: config.appSecret }),
    });
    const token = result.body.tenant_access_token;
    if (result.probe.status !== 'passed') return { token: null, probe: result.probe };
    if (typeof token !== 'string' || !token) return { token: null, probe: probe('unknown', '飞书未返回有效租户令牌，未将配置标志视为鉴权成功。') };
    return { token, probe: probe('passed', '应用凭据已换取租户令牌；仍需分别检查 scope、可用范围和资源访问权。') };
  }

  private async call(path: string, token: string | null, init: RequestInit = {}): Promise<ApiResult> {
    try {
      const response = await this.fetcher(`https://open.feishu.cn/open-apis${path}`, {
        ...init, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        redirect: 'error', signal: AbortSignal.timeout(10_000),
      });
      const body = object(await response.json().catch(() => null));
      const code = typeof body.code === 'number' ? body.code : undefined;
      const status: FeishuProbe['status'] = response.ok && code === 0 ? 'passed'
        : response.status === 401 || response.status === 403 || code === 99991672 || code === 99991679 ? 'blocked' : 'failed';
      return {
        body, data: object(body.data), probe: {
          ...probe(status, status === 'passed' ? '飞书接口请求成功。' : `飞书请求未通过（HTTP ${response.status}${code !== undefined ? `，code ${code}` : '，响应无法确认'}）。请核对权限发布、机器人能力、可用范围及目标资源授权。`),
          httpStatus: response.status, ...(code === undefined ? {} : { code }),
        },
      };
    } catch {
      return { body: {}, data: {}, probe: probe('unknown', '网络、超时或响应异常，外部结果无法确认；不是权限被拒绝的证据。') };
    }
  }

  private config(tenantKey: string): Config | null {
    const appId = process.env.FEISHU_APP_ID?.trim();
    const appSecret = process.env.FEISHU_APP_SECRET?.trim();
    const configuredTenant = process.env.FEISHU_TENANT_KEY?.trim();
    return appId && appSecret && configuredTenant === tenantKey ? { appId, appSecret, tenantKey } : null;
  }

  private async requireAdmin(actor: Actor, tx?: ModuleTransaction): Promise<string> {
    const db = tx ?? this.runtime.db;
    const [person] = await db.select({ tenantKey: tenants.feishuTenantKey }).from(people)
      .innerJoin(tenants, eq(tenants.id, people.tenantId)).where(and(
        eq(people.tenantId, actor.tenantId), eq(people.id, actor.personId), eq(people.active, true),
        organizationAdminPredicate(actor.tenantId, actor.personId),
      ));
    if (!person) throw new DomainError(403, 'ADMIN_REQUIRED', '飞书接入检测需要当前组织管理员权限');
    return person.tenantKey;
  }
}

const messageRejectionHints: Record<number, string> = {
  230013: '收件人不在应用的可用范围内：到飞书开发者后台「版本管理与发布」把此人（或其部门）加入可用范围并发布新版本。',
  230006: '应用未开启机器人能力：到飞书开发者后台「添加应用能力」开启机器人并发布。',
  99991672: '应用未开通发送消息权限：申请 im:message:send_as_bot 并发布新版本。',
  99992361: '收件人的 open_id 不属于当前应用（可能是其他应用登录时绑定的身份）：让收件人用本应用重新登录，或重新同步通讯录。',
  99991663: '租户访问令牌无效：核对 FEISHU_APP_ID / FEISHU_APP_SECRET。',
  99991661: '缺少访问令牌：核对应用凭据配置。',
};

/** A rejected send reads as what to fix first, then the provider's own words for the record. */
function messageRejectionReason(code: number, providerMessage: unknown, fallback: string): string {
  const hint = messageRejectionHints[code];
  const detail = typeof providerMessage === 'string' && providerMessage.trim() ? `飞书返回 code ${code}：${providerMessage.trim()}` : `飞书返回 code ${code}`;
  return hint ? `${hint}（${detail}）` : `${fallback}（${detail}）`;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function sameSelfMessageResult(left: FeishuSelfMessageResult, right: FeishuSelfMessageResult): boolean {
  return left.status === right.status
    && left.checkedAt === right.checkedAt
    && left.message === right.message
    && left.messageId === right.messageId
    && left.code === right.code;
}
