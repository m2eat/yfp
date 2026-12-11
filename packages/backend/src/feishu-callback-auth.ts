import { createHash, timingSafeEqual } from 'node:crypto';
import * as lark from '@larksuiteoapi/node-sdk';
import { DomainError } from './errors.js';

/** The Feishu application and tenant whose events this deployment accepts, however they arrive. */
export type FeishuCallbackConfig = {
  appId: string;
  tenantKey: string;
};
/** Events pushed to `/api/v1/integrations/feishu/callback` are also signed and encrypted with these. */
export type FeishuWebhookConfig = FeishuCallbackConfig & {
  encryptKey: string;
  verificationToken: string;
};
export type FeishuCallbackHeaderValue = string | string[] | undefined;
/**
 * How Feishu events and card callbacks reach this deployment: `webhook` (default) pushes them to the public callback
 * URL; `long_connection` has the Worker open the SDK's outbound WebSocket, for deployments Feishu cannot reach.
 * The Feishu console subscribes one way or the other, so only one ingress is accepted at a time.
 */
export type FeishuEventTransport = 'webhook' | 'long_connection';

export function feishuEventTransport(): FeishuEventTransport {
  const value = process.env.FEISHU_EVENT_TRANSPORT?.trim() || 'webhook';
  if (value !== 'webhook' && value !== 'long_connection') {
    throw new Error('FEISHU_EVENT_TRANSPORT must be webhook or long_connection');
  }
  return value;
}

/** The application and tenant events are accepted for, or null while the chosen transport is not fully configured. */
export function callbackConfig(): FeishuCallbackConfig | null {
  if (feishuEventTransport() === 'webhook') return webhookConfig();
  const config = longConnectionConfig();
  return config && { appId: config.appId, tenantKey: config.tenantKey };
}

export function webhookConfig(): FeishuWebhookConfig | null {
  if (feishuEventTransport() !== 'webhook') return null;
  const appId = process.env.FEISHU_APP_ID?.trim();
  const encryptKey = process.env.FEISHU_ENCRYPT_KEY?.trim();
  const tenantKey = process.env.FEISHU_TENANT_KEY?.trim();
  const verificationToken = process.env.FEISHU_VERIFICATION_TOKEN?.trim();
  if (!appId || !encryptKey || !tenantKey || !verificationToken) return null;
  return { appId, encryptKey, tenantKey, verificationToken };
}

export function longConnectionConfig(): (FeishuCallbackConfig & { appSecret: string }) | null {
  if (feishuEventTransport() !== 'long_connection') return null;
  const appId = process.env.FEISHU_APP_ID?.trim();
  const appSecret = process.env.FEISHU_APP_SECRET?.trim();
  const tenantKey = process.env.FEISHU_TENANT_KEY?.trim();
  if (!appId || !appSecret || !tenantKey) return null;
  return { appId, appSecret, tenantKey };
}

export function parseCallbackEnvelope(rawBody: Buffer): Record<string, unknown> {
  return parseObject(rawBody.toString('utf8'), '飞书卡片回调不是有效 JSON。');
}

export function verifiedChallenge(payload: Record<string, unknown>, config: FeishuWebhookConfig): { challenge: string } {
  const token = stringField(payload.token);
  const challenge = stringField(payload.challenge);
  if (!token || !challenge || !sameSecret(token, config.verificationToken)) {
    throw new DomainError(403, 'FEISHU_CALLBACK_REJECTED', '飞书 URL 验证令牌无效。');
  }
  return { challenge };
}

export function decryptVerifiedCallbackPayload(
  rawBody: Buffer,
  headers: Record<string, FeishuCallbackHeaderValue>,
  envelope: Record<string, unknown>,
  config: FeishuWebhookConfig,
): Record<string, unknown> {
  verifySignature(rawBody, headers, config.encryptKey);
  const encrypted = stringField(envelope.encrypt);
  if (!encrypted) {
    throw new DomainError(400, 'FEISHU_CALLBACK_INVALID', '飞书卡片动作未提供经加密密钥验证的加密负载。');
  }
  try {
    return parseObject(new lark.AESCipher(config.encryptKey).decrypt(encrypted), '飞书卡片加密负载无效。');
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError(403, 'FEISHU_CALLBACK_REJECTED', '飞书卡片加密负载无法解密。');
  }
}

/** A pushed event also carries the verification token; the long connection is already authenticated by the app secret. */
export function verifyCallbackEventHeader(header: Record<string, unknown>, config: FeishuWebhookConfig): void {
  if (!sameSecret(stringField(header.token) ?? '', config.verificationToken)) {
    throw new DomainError(403, 'FEISHU_CALLBACK_REJECTED', '飞书卡片回调的应用、租户或验证令牌不匹配。');
  }
  verifyCallbackEventSource(header, config);
}

export function verifyCallbackEventSource(header: Record<string, unknown>, config: FeishuCallbackConfig): void {
  if (stringField(header.app_id) !== config.appId || stringField(header.tenant_key) !== config.tenantKey) {
    throw new DomainError(403, 'FEISHU_CALLBACK_REJECTED', '飞书卡片回调的应用、租户或验证令牌不匹配。');
  }
}

export function objectField(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function stringField(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function verifySignature(rawBody: Buffer, headers: Record<string, FeishuCallbackHeaderValue>, encryptKey: string): void {
  const timestamp = headerValue(headers, 'x-lark-request-timestamp');
  const nonce = headerValue(headers, 'x-lark-request-nonce');
  const signature = headerValue(headers, 'x-lark-signature');
  if (!timestamp || !nonce || !signature || !/^[a-f0-9]{64}$/.test(signature)) {
    throw new DomainError(403, 'FEISHU_CALLBACK_REJECTED', '飞书卡片回调缺少有效的 v2 签名头。');
  }
  const parsedTimestamp = Number(timestamp);
  const timestampMs = timestamp.length <= 10 ? parsedTimestamp * 1_000 : parsedTimestamp;
  if (!Number.isFinite(timestampMs) || Math.abs(Date.now() - timestampMs) > 5 * 60 * 1_000) {
    throw new DomainError(403, 'FEISHU_CALLBACK_REJECTED', '飞书卡片回调时间戳无效或已过期。');
  }
  const expected = createHash('sha256')
    .update(timestamp, 'utf8')
    .update(nonce, 'utf8')
    .update(encryptKey, 'utf8')
    .update(rawBody)
    .digest('hex');
  if (!sameSecret(expected, signature)) {
    throw new DomainError(403, 'FEISHU_CALLBACK_REJECTED', '飞书卡片回调签名无效。');
  }
}

function headerValue(headers: Record<string, FeishuCallbackHeaderValue>, name: string): string | null {
  const value = headers[name] ?? headers[name.toLowerCase()] ?? headers[name.toUpperCase()];
  if (Array.isArray(value)) return value[0] ?? null;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function parseObject(value: string, message: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid');
    return parsed as Record<string, unknown>;
  } catch {
    throw new DomainError(400, 'FEISHU_CALLBACK_INVALID', message);
  }
}

function sameSecret(left: string, right: string): boolean {
  const leftValue = Buffer.from(left);
  const rightValue = Buffer.from(right);
  return leftValue.length === rightValue.length && timingSafeEqual(leftValue, rightValue);
}
