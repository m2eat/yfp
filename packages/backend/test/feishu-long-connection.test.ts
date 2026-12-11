import { describe, expect, it } from 'vitest';
import { DomainError } from '../src/errors.js';
import { RawEnvelopeDispatcher } from '../src/feishu-long-connection.js';

const card = { schema: '2.0', header: { event_type: 'card.action.trigger', event_id: 'ev_1' }, event: {} };
const message = { schema: '2.0', header: { event_type: 'im.message.receive_v1', event_id: 'ev_2' }, event: {} };

describe('Feishu long connection dispatcher', () => {
  it('passes the raw v2 envelope through and answers the card with its toast', async () => {
    const received: unknown[] = [];
    const dispatcher = new RawEnvelopeDispatcher({
      handleFeishuLongConnectionEvent: async payload => { received.push(payload); return { toast: { type: 'success', content: '已收到' } }; },
    });
    await expect(dispatcher.invoke(card)).resolves.toEqual({ toast: { type: 'success', content: '已收到' } });
    expect(received).toEqual([card]);
  });

  it('acknowledges events without a toast with an empty answer', async () => {
    const dispatcher = new RawEnvelopeDispatcher({ handleFeishuLongConnectionEvent: async () => ({}) });
    await expect(dispatcher.invoke(message)).resolves.toBeUndefined();
  });

  it('answers a refused card action on the card, and fails other refused events so Feishu reports them', async () => {
    const refused = new RawEnvelopeDispatcher({
      handleFeishuLongConnectionEvent: async () => { throw new DomainError(403, 'FEISHU_CALLBACK_REJECTED', '不对应原始工作项版本。'); },
    });
    await expect(refused.invoke(card)).resolves.toEqual({ toast: { type: 'error', content: '不对应原始工作项版本。' } });
    await expect(refused.invoke(message)).rejects.toMatchObject({ code: 'FEISHU_CALLBACK_REJECTED' });
  });
});
