import { describe, expect, it } from 'vitest';
import { cardDoneText, cardInState, cardPendingText, notificationCard, openButton } from '../src/notification-card.js';

type Element = { tag: string; element_id?: string; type?: string; text?: { content: string; text_size?: string; text_color?: string }; columns?: Array<{ elements: Element[] }>; behaviors?: Array<{ default_url?: string }> };
type Card = {
  body: { elements: Element[] };
  card_link?: { url: string };
  header: { template: string; title: { content: string }; text_tag_list?: Array<{ text: { content: string }; color: string }> };
};

const link = 'https://applink.feishu.cn/client/web_app/open?appId=cli&path=%2Ftasks%2F1';
const pass = { behaviors: [{ type: 'callback', value: {} }], element_id: 'passHandoff', tag: 'button', text: { content: '通过，移到「待发布」', tag: 'plain_text' }, type: 'primary_filled' };
const sendBack = { behaviors: [{ default_url: `${link}&send-back`, type: 'open_url' }], element_id: 'sendBack', tag: 'button', text: { content: '打回', tag: 'plain_text' }, type: 'default' };

function handoffCard(): Record<string, unknown> {
  return notificationCard({
    kind: 'issue_handed_off',
    text: '支付回调重试 已移交给你（测试中）',
    brief: { heading: 'PAY-12 支付回调重试', title: '支付回调重试', facts: [{ label: '项目', value: '支付' }, { label: '优先级', value: null }, { label: '处理人', value: '李雷' }] },
    initiatorName: '韩梅梅',
    link,
    buttons: [pass, sendBack, openButton(link, '查看详情', false)],
  });
}

const texts = (card: Card) => card.body.elements.map(element => element.text?.content ?? element.columns?.map(column => column.elements[0]!.text!.content).join(' / '));

describe('notification card', () => {
  it('names the kind in its title and shows the work, the message without the repeated title, its facts, then the buttons', () => {
    const card = handoffCard() as Card;
    expect(card.header.title.content).toBe('工作移交给你');
    expect(card.header.template).toBe('orange');
    expect(card.header.text_tag_list).toBeUndefined();
    expect(card.card_link).toEqual({ url: link });
    expect(texts(card)).toEqual([
      'PAY-12 支付回调重试',
      '已移交给你（测试中）',
      '项目：支付 / 处理人：李雷 / 发起人：韩梅梅',
      '通过，移到「待发布」',
      '打回',
      '查看详情',
    ]);
    expect(card.body.elements[0]!.text!.text_size).toBe('heading');
  });

  it('keeps a message that is only the title', () => {
    const card = notificationCard({ kind: null, text: '支付回调重试', brief: { heading: 'PAY-12 支付回调重试', title: '支付回调重试', facts: [] }, initiatorName: null, link, buttons: [] }) as Card;
    expect(texts(card)[1]).toBe('支付回调重试');
  });

  it('turns red and tags urgent work whatever the kind', () => {
    const card = notificationCard({
      kind: 'issue_watch_status', text: '状态变了', brief: { heading: 'PAY-1 x', facts: [], urgent: true }, initiatorName: null, link, buttons: [],
    }) as Card;
    expect(card.header.template).toBe('red');
    expect(card.header.text_tag_list).toHaveLength(1);
  });

  it('falls back to a plain reminder for an unknown kind or a group message without a brief', () => {
    const card = notificationCard({ kind: null, text: '请看一下', brief: null, initiatorName: null, link, buttons: [] }) as Card;
    expect(card.header).toMatchObject({ template: 'blue', title: { content: '协作提醒' } });
    expect(texts(card)).toEqual(['请看一下']);
  });

  it('keeps news about followed work grey', () => {
    expect((notificationCard({ kind: 'issue_watch_comment', text: 't', brief: null, initiatorName: null, link, buttons: [] }) as Card).header.template).toBe('grey');
  });
});

describe('a clicked card', () => {
  it('while the action runs, drops the action buttons for a progress line and keeps the way into the page', () => {
    const sent = handoffCard();
    const card = cardInState(sent, { kind: 'pending', text: cardPendingText('pass_handoff', sent) }) as Card;
    expect(card.header.template).toBe('orange');
    expect(card.header.text_tag_list!.map(tag => [tag.text.content, tag.color])).toEqual([['处理中', 'neutral']]);
    expect(texts(card).slice(-2)).toEqual(['正在把工作移到「待发布」…', '查看详情']);
    expect(card.body.elements.filter(element => element.tag === 'button')).toHaveLength(1);
  });

  it('once done, turns grey with what happened and when', () => {
    const sent = handoffCard();
    const text = cardDoneText('pass_handoff', sent, new Date('2026-12-16T10:32:00Z'), 'Asia/Shanghai');
    expect(text).toBe('✓ 你已通过，工作移到「待发布」 · 12-16 18:32');
    const card = cardInState(cardInState(sent, { kind: 'pending', text: '…' }), { kind: 'done', text }) as Card;
    expect(card.header.template).toBe('grey');
    expect(card.header.text_tag_list!.map(tag => tag.text.content)).toEqual(['已完成']);
    // The progress line is replaced, not stacked.
    expect(card.body.elements.filter(element => element.element_id === 'cardState')).toHaveLength(1);
    expect(texts(card).slice(-2)).toEqual([text, '查看详情']);
  });

  it('when refused, says why and sends the person to the page with the main button', () => {
    const card = cardInState(handoffCard(), { kind: 'failed', text: '没能完成：工作项已更新' }) as Card;
    expect(card.header.text_tag_list!.map(tag => [tag.text.content, tag.color])).toEqual([['未完成', 'red']]);
    const button = card.body.elements.at(-1)!;
    expect(button).toMatchObject({ element_id: 'openDetail', type: 'primary_filled', text: { content: '去详情页处理' } });
    expect(button.behaviors![0]!.default_url).toBe(link);
    expect(card.body.elements.at(-2)!.text).toMatchObject({ content: '没能完成：工作项已更新', text_color: 'red' });
  });

  it('keeps an urgent tag until the work is done', () => {
    const urgent = notificationCard({ kind: 'assignment_pending', text: 't', brief: { heading: 'h', facts: [], urgent: true }, initiatorName: null, link, buttons: [] });
    expect((cardInState(urgent, { kind: 'pending', text: '…' }) as Card).header.text_tag_list!.map(tag => tag.text.content)).toEqual(['紧急', '处理中']);
    expect((cardInState(urgent, { kind: 'done', text: '✓' }) as Card).header.text_tag_list!.map(tag => tag.text.content)).toEqual(['已完成']);
  });
});
