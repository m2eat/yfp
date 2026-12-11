import * as lark from '@larksuiteoapi/node-sdk';
import { DomainError } from './errors.js';
import { longConnectionConfig } from './feishu-callback-auth.js';
import type { IntegrationService } from './integrations.js';

type LongConnectionEvents = Pick<IntegrationService, 'handleFeishuLongConnectionEvent'>;

/**
 * Hands every frame to the integration service as the raw v2 envelope (`schema`, `header`, `event`) instead of the
 * SDK's flattened handler data, so pushed and long-connection events go through the same checks.
 */
export class RawEnvelopeDispatcher extends lark.EventDispatcher {
  constructor(private readonly events: LongConnectionEvents) {
    super({});
  }

  override async invoke(data: unknown): Promise<unknown> {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
    const header = (data as { header?: { event_type?: unknown; event_id?: unknown } }).header;
    try {
      const result = await this.events.handleFeishuLongConnectionEvent(data as Record<string, unknown>);
      return result.toast ? result : undefined;
    } catch (error) {
      log('warn', 'feishu_long_connection_event_rejected', {
        eventType: typeof header?.event_type === 'string' ? header.event_type : null,
        eventId: typeof header?.event_id === 'string' ? header.event_id : null,
        code: error instanceof DomainError ? error.code : error instanceof Error ? error.name : 'unknown',
      });
      // A refused card action still answers the card; anything else is reported to Feishu as a failed delivery.
      if (error instanceof DomainError && header?.event_type === 'card.action.trigger') {
        return { toast: { type: 'error', content: error.message } };
      }
      throw error;
    }
  }
}

/**
 * The outbound WebSocket that receives Feishu events and card callbacks when FEISHU_EVENT_TRANSPORT=long_connection,
 * for deployments Feishu's servers cannot reach. Runs in the Worker; Feishu delivers each event to one connection.
 */
export class FeishuLongConnection {
  private client?: lark.WSClient;

  constructor(private readonly events: LongConnectionEvents) {}

  /** Opens the connection when the deployment chose it; returns whether it did. Reconnects on its own afterwards. */
  start(): boolean {
    const config = longConnectionConfig();
    if (!config || this.client) return Boolean(this.client);
    const client = new lark.WSClient({
      appId: config.appId,
      appSecret: config.appSecret,
      domain: lark.Domain.Feishu,
      loggerLevel: lark.LoggerLevel.warn,
      autoReconnect: true,
      onReady: () => log('info', 'feishu_long_connection_ready', { appId: config.appId }),
      onReconnecting: () => log('warn', 'feishu_long_connection_reconnecting', { appId: config.appId }),
      onReconnected: () => log('info', 'feishu_long_connection_reconnected', { appId: config.appId }),
      onError: error => log('error', 'feishu_long_connection_failed', { appId: config.appId, kind: error.name }),
    });
    this.client = client;
    void client.start({ eventDispatcher: new RawEnvelopeDispatcher(this.events) });
    return true;
  }

  stop(): void {
    this.client?.close({ force: true });
    this.client = undefined;
  }
}

function log(level: 'info' | 'warn' | 'error', event: string, fields: Record<string, unknown>): void {
  const line = JSON.stringify({ level, event, ...fields });
  if (level === 'info') console.log(line);
  else console.error(line);
}
