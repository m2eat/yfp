/** What a Feishu notification card says about the object it is about, read when the card goes out. */
export type NotificationBrief = {
  /** The object's name as people know it, e.g. `PAY-12 支付回调重试`. */
  heading: string;
  /**
   * The object's bare title, when the heading adds to it (e.g. a key). A message that opens with it drops it on the
   * card, where the heading already says it; the in-app inbox, which has no heading, keeps the full message.
   */
  title?: string;
  /** Short facts shown under the message, in order, e.g. 项目, 状态, 优先级, 处理人. Empty values are left out. */
  facts: ReadonlyArray<{ label: string; value: string | null }>;
  /** The work is marked 紧急; the card says so whatever its kind. */
  urgent?: boolean;
};

type Tone = 'red' | 'orange' | 'blue' | 'turquoise' | 'indigo' | 'grey';

/**
 * How each kind of notification announces itself: what the card's title says and its colour. Red is for something that
 * went wrong or is urgent, orange for a step waiting on the recipient, blue for people talking to them, grey for news
 * about work they only follow.
 */
const kindHeaders: Record<string, { title: string; tone: Tone }> = {
  assignment_pending: { title: '待你确认的工作', tone: 'orange' },
  issue_review_pending: { title: '待你审核', tone: 'orange' },
  issue_handed_off: { title: '工作移交给你', tone: 'orange' },
  issue_nudge: { title: '同事催办', tone: 'orange' },
  issue_claimable: { title: '等待认领', tone: 'turquoise' },
  issue_returned: { title: '工作被打回', tone: 'red' },
  issue_blocked: { title: '工作被阻塞', tone: 'red' },
  issue_urgent: { title: '工作被标为紧急', tone: 'red' },
  code_checks_failed: { title: '代码检查失败', tone: 'red' },
  mention: { title: '有人提到了你', tone: 'blue' },
  issue_message: { title: '同事发来消息', tone: 'blue' },
  thread_comment: { title: '新的评论', tone: 'blue' },
  thread_reply: { title: '新的回复', tone: 'blue' },
  issue_collaborator_added: { title: '你被加为协作人', tone: 'blue' },
  manual_reminder: { title: '协作提醒', tone: 'blue' },
  issue_watch_status: { title: '关注的工作有变化', tone: 'grey' },
  issue_watch_comment: { title: '关注的工作有新评论', tone: 'grey' },
  issue_moved: { title: '关注的工作换了项目', tone: 'grey' },
  automation_notice: { title: '自动化提醒', tone: 'indigo' },
  automation_admin: { title: '自动化有变动', tone: 'indigo' },
};
const fallbackHeader = { title: '协作提醒', tone: 'blue' } as const;

export function notificationHeader(kind: string | null): { title: string; tone: Tone } {
  return (kind && kindHeaders[kind]) || fallbackHeader;
}

/** Element ids the card's parts carry, so a later redraw can find them. */
export const cardElementIds = {
  /** The button that opens the object, whether it is the card's only button or the last one beside actions. */
  open: 'openDetail',
  /** The "通过，移到「…」" button; its label names where the work goes. */
  pass: 'passHandoff',
  /** The line a redraw adds to say how the clicked action is going. */
  state: 'cardState',
} as const;

/** A button that opens `url`, as the card's main button or as a quiet one beside actions. */
export function openButton(url: string, label: string, primary: boolean): Record<string, unknown> {
  return {
    behaviors: [{ default_url: url, type: 'open_url' }], element_id: cardElementIds.open, tag: 'button',
    text: { content: label, tag: 'plain_text' }, type: primary ? 'primary_filled' : 'default',
  };
}

export type NotificationCardInput = {
  kind: string | null;
  text: string;
  brief: NotificationBrief | null;
  /** Who caused the notification; left out when unknown or when it is the recipient. */
  initiatorName: string | null;
  /** The object's page; clicking anywhere on the card opens it. */
  link: string;
  buttons: Record<string, unknown>[];
};

/** A Feishu card (schema 2.0) for one notification. Everything people wrote is shown as plain text, never markdown. */
export function notificationCard(input: NotificationCardInput): Record<string, unknown> {
  const header = notificationHeader(input.kind);
  const urgent = Boolean(input.brief?.urgent);
  const elements: Record<string, unknown>[] = [];
  const heading = input.brief?.heading.trim();
  if (heading) {
    elements.push({ tag: 'div', text: { tag: 'plain_text', content: clip(heading, 120), text_size: 'heading' } });
  }
  elements.push({ tag: 'div', text: { tag: 'plain_text', content: withoutTitle(input.text, input.brief?.title) } });
  const facts = [
    ...(input.brief?.facts ?? []).filter(fact => fact.value && fact.value.trim()).map(fact => `${fact.label}：${fact.value!.trim()}`),
    ...(input.initiatorName ? [`发起人：${input.initiatorName}`] : []),
  ];
  if (facts.length > 0) elements.push(factRow(facts));
  elements.push(...input.buttons);
  return {
    body: { elements },
    card_link: { url: input.link },
    config: { enable_forward: false, enable_forward_interaction: false, update_multi: true, width_mode: 'fill' },
    header: {
      template: urgent && header.tone !== 'red' ? 'red' : header.tone,
      title: { content: header.title, tag: 'plain_text' },
      ...(urgent ? { text_tag_list: [urgentTag] } : {}),
    },
    schema: '2.0',
  };
}

const urgentTag = { tag: 'text_tag', text: { tag: 'plain_text', content: '紧急' }, color: 'red' };

/** The facts as small grey pieces that wrap whole onto the next line, never in the middle of one. */
function factRow(facts: string[]): Record<string, unknown> {
  return {
    tag: 'column_set', flex_mode: 'flow', horizontal_spacing: '12px',
    columns: facts.map(fact => ({
      tag: 'column', width: 'auto',
      elements: [{ tag: 'div', text: { tag: 'plain_text', content: fact, text_size: 'notation', text_color: 'grey' } }],
    })),
  };
}

/** `text` without a leading `title` and the space or punctuation after it; `text` itself when that leaves nothing. */
function withoutTitle(text: string, title: string | undefined): string {
  const bare = title?.trim();
  if (!bare || !text.startsWith(bare)) return text;
  const rest = text.slice(bare.length).replace(/^[\s：:，,]+/, '');
  return rest || text;
}

function clip(value: string, length: number): string {
  return value.length > length ? `${value.slice(0, length)}…` : value;
}

/** Where a clicked action stands: carried out, refused, or not yet known. */
export type CardState = { kind: 'pending' | 'done' | 'failed'; text: string };

const stateLooks = {
  pending: { tag: { content: '处理中', color: 'neutral' }, color: 'blue' },
  done: { tag: { content: '已完成', color: 'green' }, color: 'green' },
  failed: { tag: { content: '未完成', color: 'red' }, color: 'red' },
} as const;

/**
 * The sent `card` redrawn for `state`: the action buttons give way to a line saying how it went, the open button stays
 * (as the main one when the action failed, since what is left to do is on the page), and a finished card turns grey
 * so it no longer reads as waiting on the person.
 */
export function cardInState(card: Record<string, unknown>, state: CardState): Record<string, unknown> {
  const copy = structuredClone(card) as { body?: { elements?: Record<string, unknown>[] }; card_link?: { url?: unknown }; header?: Record<string, unknown> };
  const elements = copy.body?.elements ?? [];
  const opener = elements.find(element => element.tag === 'button' && element.element_id === cardElementIds.open);
  const url = openerUrl(opener) ?? (typeof copy.card_link?.url === 'string' ? copy.card_link.url : null);
  const kept = elements.filter(element => element.tag !== 'button' && element.element_id !== cardElementIds.state);
  const look = stateLooks[state.kind];
  kept.push({ element_id: cardElementIds.state, tag: 'div', text: { tag: 'plain_text', content: state.text, text_color: look.color } });
  if (url) kept.push(state.kind === 'failed' ? openButton(url, '去详情页处理', true) : openButton(url, '查看详情', false));
  copy.body = { ...copy.body, elements: kept };
  const header = copy.header ?? {};
  const urgent = Array.isArray(header.text_tag_list) && header.text_tag_list.some(tag => isUrgentTag(tag));
  copy.header = {
    ...header,
    ...(state.kind === 'done' ? { template: 'grey' } : {}),
    text_tag_list: [...(urgent && state.kind !== 'done' ? [urgentTag] : []), { tag: 'text_tag', text: { tag: 'plain_text', content: look.tag.content }, color: look.tag.color }],
  };
  return copy;
}

function isUrgentTag(tag: unknown): boolean {
  return Boolean(tag && typeof tag === 'object' && (tag as { text?: { content?: unknown } }).text?.content === '紧急');
}

function openerUrl(button: Record<string, unknown> | undefined): string | null {
  const behaviors = Array.isArray(button?.behaviors) ? button.behaviors as Array<{ type?: unknown; default_url?: unknown }> : [];
  const open = behaviors.find(behavior => behavior.type === 'open_url' && typeof behavior.default_url === 'string');
  return open ? open.default_url as string : null;
}

/** Where the card's "通过" button moves the work, read from its label; null on any other card. */
function passTarget(card: Record<string, unknown>): string | null {
  const elements = (card.body as { elements?: Record<string, unknown>[] } | undefined)?.elements ?? [];
  const pass = elements.find(element => element.element_id === cardElementIds.pass);
  const label = (pass?.text as { content?: unknown } | undefined)?.content;
  const match = typeof label === 'string' ? /「(.+)」/.exec(label) : null;
  return match?.[1] ?? null;
}

/** What the card says while the clicked action is being carried out. */
export function cardPendingText(action: string, card: Record<string, unknown>): string {
  if (action === 'pass_handoff') {
    const target = passTarget(card);
    return target ? `正在把工作移到「${target}」…` : '正在把工作推进到下一步…';
  }
  if (action === 'accept_review') return '正在提交验收…';
  if (action === 'accept_assignment') return '正在确认接受…';
  return '正在处理…';
}

/** What the card says once the clicked action is done, with when, in the organization's time zone. */
export function cardDoneText(action: string, card: Record<string, unknown>, at: Date, timeZone: string): string {
  const when = new Intl.DateTimeFormat('zh-CN', { timeZone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(at).replace(/\//g, '-');
  if (action === 'pass_handoff') {
    const target = passTarget(card);
    return `✓ 你已通过，工作移到${target ? `「${target}」` : '下一步'} · ${when}`;
  }
  if (action === 'accept_review') return `✓ 你已验收通过 · ${when}`;
  if (action === 'accept_assignment') return `✓ 你已确认接受这项工作 · ${when}`;
  return `✓ 已完成 · ${when}`;
}
