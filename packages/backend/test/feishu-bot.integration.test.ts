import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  assistantModelProviders, assistantModels, closeRuntime, createRuntime, encryptAssistantModelApiKey, externalIdentities, feishuBotMessages, people, tenants, type Runtime,
} from '@yfp/database';
import { createBackend, type BackendAssembly } from '../src/modules.js';
import { FeishuBotService } from '../src/feishu-bot.js';
import { NotificationService } from '../src/notifications.js';
import { encryptedFeishuCallback } from './feishu-callback-fixtures.js';
import { FeishuProtocolServer } from './feishu-protocol-server.js';
import { LocalCompletionProvider } from './local-completion-provider.js';
import { runModuleJobForTest } from './module-job-fixtures.js';
import { clearTestModuleState } from './module-fixtures.js';

const appId = 'cli_feishu_bot_p3';
const encryptKey = 'feishu-bot-encrypt-key';
const verificationToken = 'feishu-bot-token';
const environmentNames = ['APP_ORIGIN', 'ASSISTANT_MODEL_ENCRYPTION_KEY', 'FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_ENCRYPT_KEY', 'FEISHU_TENANT_KEY', 'FEISHU_VERIFICATION_TOKEN'] as const;
const originalEnvironment: Partial<Record<(typeof environmentNames)[number], string>> = {};
const cleanupTables = [
  'feishu_bot_messages', 'agent_transcript_entries', 'agent_session_compactions', 'agent_messages', 'agent_run_inputs', 'agent_run_links',
  'run_events', 'runs', 'agent_sessions', 'assistant_settings', 'assistant_models', 'assistant_model_providers', 'external_identities', 'people',
];

let runtime: Runtime;
let backend: BackendAssembly;
let protocol: FeishuProtocolServer;
let provider: LocalCompletionProvider;
let replier: FeishuBotService;
const fixtureTenants = new Set<string>();

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') throw new Error('Use isolated /yfp_test');
  for (const name of environmentNames) originalEnvironment[name] = process.env[name];
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  protocol = await FeishuProtocolServer.start();
  provider = new LocalCompletionProvider();
  await provider.start();
  process.env.APP_ORIGIN = 'https://bot.test';
  process.env.ASSISTANT_MODEL_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64url');
  process.env.FEISHU_APP_ID = appId;
  process.env.FEISHU_APP_SECRET = 'feishu-bot-secret';
  process.env.FEISHU_ENCRYPT_KEY = encryptKey;
  process.env.FEISHU_VERIFICATION_TOKEN = verificationToken;
  backend = createBackend(runtime);
  // Replies go to the loopback Feishu protocol server instead of the real API.
  replier = new FeishuBotService(runtime, backend.get('agent'), new NotificationService(runtime, { httpInstance: protocol.httpInstance() }));
}, 30_000);

afterEach(async () => {
  for (const tenantId of fixtureTenants) {
    await clearTestModuleState(runtime.db, tenantId);
    await runtime.pool.query('delete from external_operation_receipts where tenant_id=$1', [tenantId]);
    for (const table of cleanupTables) await runtime.pool.query(`delete from ${table} where tenant_id=$1`, [tenantId]);
    await runtime.pool.query('delete from tenants where id=$1', [tenantId]);
  }
  fixtureTenants.clear();
  protocol.requests.length = 0;
});

afterAll(async () => {
  await provider?.close();
  await protocol?.close();
  if (runtime) await closeRuntime(runtime);
  for (const name of environmentNames) {
    const value = originalEnvironment[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

async function fixture(options: { model?: boolean } = {}) {
  const tenantId = randomUUID(), personId = randomUUID(), tenantKey = `bot_${tenantId}`, openId = `ou_${randomUUID().replaceAll('-', '')}`;
  fixtureTenants.add(tenantId);
  process.env.FEISHU_TENANT_KEY = tenantKey;
  await runtime.db.insert(tenants).values({ id: tenantId, name: '机器人租户', feishuTenantKey: tenantKey });
  await runtime.db.insert(people).values({ id: personId, tenantId, name: '飞书用户' });
  await runtime.db.insert(externalIdentities).values({ tenantId, personId, providerTenantKey: tenantKey, appId, openId });
  if (options.model !== false) {
    const providerId = randomUUID();
    await runtime.db.insert(assistantModelProviders).values({
      id: providerId, tenantId, name: 'Fixture provider', kind: 'openai-compatible', baseUrl: provider.baseUrl, apiKeyEncrypted: encryptAssistantModelApiKey('fixture-key'),
    });
    await runtime.db.insert(assistantModels).values({
      tenantId, providerId, name: '本地模型', api: 'openai-completions', modelId: 'fixture-model', supportsImages: false,
      contextWindow: 16_384, maxOutputTokens: 64, reasoning: 'off', maxSteps: 4, timeoutMs: 15_000,
      contextStrategy: 'summary', compressionThreshold: 0.75, enabled: true, isDefault: true,
    });
  }
  return { tenantId, personId, tenantKey, openId };
}

function messageEvent(f: { tenantKey: string; openId: string }, text: string, options: { messageId?: string; chatType?: string } = {}) {
  return encryptedFeishuCallback({
    schema: '2.0',
    header: { app_id: appId, event_id: randomUUID(), event_type: 'im.message.receive_v1', tenant_key: f.tenantKey, token: verificationToken },
    event: {
      sender: { sender_id: { open_id: f.openId }, sender_type: 'user', tenant_key: f.tenantKey },
      message: {
        message_id: options.messageId ?? `om_${randomUUID()}`, chat_id: 'oc_p2p', chat_type: options.chatType ?? 'p2p',
        message_type: 'text', content: JSON.stringify({ text }),
      },
    },
  }, encryptKey);
}

async function deliver(event: ReturnType<typeof messageEvent>) {
  return backend.get('integrations').handleFeishuCallback(event.body, event.headers);
}

async function botMessages(tenantId: string) {
  return runtime.db.select().from(feishuBotMessages).where(eq(feishuBotMessages.tenantId, tenantId));
}

async function runReply(botMessageId: string) {
  await runModuleJobForTest(runtime, 'feishu-bot-reply', { botMessageId }, () => replier.processReply(), backend);
}

function sentMessages() {
  return protocol.requests.filter(request => request.method === 'POST' && request.path === '/open-apis/im/v1/messages')
    .map(request => JSON.parse(request.body.toString('utf8')) as { receive_id: string; content: string; uuid: string });
}

describe('Feishu bot direct messages', () => {
  it('runs the sender\'s agent conversation and replies once to the same person, ignoring redelivery', async () => {
    const f = await fixture();
    provider.queueText('你今天有 0 个逾期任务。');
    const messageId = `om_${randomUUID()}`;
    await expect(deliver(messageEvent(f, '@_user_1 我今天有逾期吗？', { messageId }))).resolves.toEqual({});
    await deliver(messageEvent(f, '@_user_1 我今天有逾期吗？', { messageId }));

    const [received] = await botMessages(f.tenantId);
    expect(received).toMatchObject({ status: 'running', personId: f.personId, text: '我今天有逾期吗？' });
    expect(await botMessages(f.tenantId)).toHaveLength(1);
    const session = await backend.get('agent').getSession({ tenantId: f.tenantId, personId: f.personId }, received!.sessionId!);
    expect(session).toMatchObject({ title: '飞书对话', scope: { owner: 'identity', type: 'personal' } });

    await runModuleJobForTest(runtime, 'agent-run', { runId: received!.runId }, undefined, backend);
    const [replying] = await botMessages(f.tenantId);
    expect(replying).toMatchObject({ status: 'replying', replyText: '你今天有 0 个逾期任务。' });

    protocol.plan('POST', '/open-apis/im/v1/messages', { body: { code: 0, data: { message_id: 'om_reply' } } });
    await runReply(replying!.id);
    expect(sentMessages()).toEqual([expect.objectContaining({ receive_id: f.openId, uuid: replying!.id, content: JSON.stringify({ text: '你今天有 0 个逾期任务。' }) })]);
    expect((await botMessages(f.tenantId))[0]).toMatchObject({ status: 'replied', replyOperationId: expect.any(String) });
  });

  it('continues the same conversation for the next message', async () => {
    const f = await fixture();
    provider.queueText('第一条回复');
    await deliver(messageEvent(f, '第一条'));
    provider.queueText('第二条回复');
    await deliver(messageEvent(f, '第二条'));
    const rows = await botMessages(f.tenantId);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map(row => row.sessionId)).size).toBe(1);
    expect(new Set(rows.map(row => row.runId)).size).toBe(2);
  });

  it('replies with the reason when the agent cannot start, without calling a model', async () => {
    const f = await fixture({ model: false });
    await deliver(messageEvent(f, '帮我看看任务'));
    const [row] = await botMessages(f.tenantId);
    expect(row).toMatchObject({ status: 'replying', runId: null, replyText: expect.stringMatching(/^暂时无法处理：/) });
    protocol.plan('POST', '/open-apis/im/v1/messages', { body: { code: 0, data: { message_id: 'om_reason' } } });
    await runReply(row!.id);
    expect(sentMessages()).toHaveLength(1);
    expect((await botMessages(f.tenantId))[0]!.status).toBe('replied');
  });

  it('ignores group messages and senders that are not mapped people', async () => {
    const f = await fixture();
    await deliver(messageEvent(f, '群里的消息', { chatType: 'group' }));
    await deliver(messageEvent({ tenantKey: f.tenantKey, openId: 'ou_unknown_sender' }, '陌生人'));
    expect(await botMessages(f.tenantId)).toEqual([]);
  });
});
