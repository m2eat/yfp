import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Mention from '@tiptap/extension-mention';
import type { Editor } from '@tiptap/core';
import type { SuggestionKeyDownProps, SuggestionProps } from '@tiptap/suggestion';
import { IconFolder, IconGit, IconGithubLogo, IconGitlabLogo, IconListView, IconUser } from '@douyinfe/semi-icons';
import type { AssistantMentionGroup, AssistantMentionView, AssistantScope, AssistantScopeInput } from '@yfp/contracts';
import { assistantApi } from '@/lib/assistant-api';
import './mentions.css';

/** Something the person can reference with `@`; `type` is the resource kind, e.g. `work.issue`. */
export type MentionItem = AssistantMentionView;

const groupTitles: Record<AssistantMentionGroup, string> = {
  people: '成员',
  projects: '项目',
  issues: '工作项',
  repositories: '代码仓库',
};

function itemIcon(item: MentionItem): ReactNode {
  if (item.group === 'people') return <IconUser />;
  if (item.group === 'projects') return <IconFolder />;
  if (item.group === 'repositories') {
    const detail = item.detail?.toLowerCase() ?? '';
    if (detail.startsWith('github')) return <IconGithubLogo />;
    if (detail.startsWith('gitlab')) return <IconGitlabLogo />;
    return <IconGit />;
  }
  return <IconListView />;
}

/**
 * Searches `@` candidates on the server, which checks access per resource owner. New kinds of resources
 * (Feishu documents, attachments, MCP resources) arrive as new groups without changes here.
 */
export function useMentionSearch(scope: AssistantScope | AssistantScopeInput | null, csrfToken: string) {
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  return useMemo(() => async (query: string): Promise<MentionItem[]> => {
    const current = scopeRef.current;
    if (!current) return [];
    return assistantApi.mentions(csrfToken, { query, scope: current });
  }, [csrfToken]);
}

type MenuState = {
  items: MentionItem[];
  selected: number;
  rect: DOMRect | null;
  command: ((item: { id: string; label: string }) => void) | null;
  loading: boolean;
} | null;


/** Bridges the editor's suggestion plugin and the React menu without re-creating the editor. */
class MentionMenuStore {
  private state: MenuState = null;
  private listeners = new Set<() => void>();
  /** The chat input's editor, whose Enter-to-send runs before the suggestion plugin sees the key. */
  private editor: Editor | null = null;
  attach(editor: Editor) { this.editor = editor; }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  get = () => this.state;
  set(next: MenuState) {
    this.state = next;
    // While the menu offers something to pick, Enter picks it (like a click) instead of sending the message.
    const status = (this.editor?.storage as Record<string, { allowHotKeySend?: boolean } | undefined> | undefined)?.SemiAIChatInput;
    if (status) status.allowHotKeySend = !(next && next.items.length > 0 && next.command);
    for (const listener of this.listeners) listener();
  }
  move(delta: number) {
    if (!this.state || this.state.items.length === 0) return;
    const count = this.state.items.length;
    this.set({ ...this.state, selected: (this.state.selected + delta + count) % count });
  }
  choose(index = this.state?.selected ?? 0): boolean {
    const item = this.state?.items[index];
    if (!item || !this.state?.command) return false;
    this.state.command({ id: `${item.type}/${item.id}`, label: item.label });
    return true;
  }
}


/**
 * A tiptap mention node driven by `sources`. Returns the extension, a Semi content transformer and the menu to
 * render next to the input.
 */
export function useMentionExtension(search: (query: string) => Promise<MentionItem[]>) {
  const searchRef = useRef(search);
  searchRef.current = search;
  const store = useMemo(() => new MentionMenuStore(), []);
  const extension = useMemo(() => Mention.configure({
    HTMLAttributes: { class: 'agent-mention' },
    renderText: ({ node }) => `@${node.attrs.label ?? ''}`,
    renderHTML: ({ node }) => ['span', { class: 'agent-mention', 'data-mention': node.attrs.id }, `@${node.attrs.label ?? ''}`],
    suggestion: {
      char: '@',
      allowSpaces: false,
      items: async ({ query }) => {
        try {
          return await searchRef.current(query);
        } catch {
          return [];
        }
      },
      render: () => ({
        onBeforeStart: (props: SuggestionProps<MentionItem>) => { store.attach(props.editor); store.set({ items: [], selected: 0, rect: null, command: null, loading: true }); },
        onStart: (props: SuggestionProps<MentionItem>) => { store.attach(props.editor); store.set({
          items: props.items, selected: 0, rect: props.clientRect?.() ?? null, command: props.command, loading: false,
        }); },
        onUpdate: (props: SuggestionProps<MentionItem>) => store.set({
          items: props.items, selected: 0, rect: props.clientRect?.() ?? null, command: props.command, loading: false,
        }),
        onKeyDown: ({ event }: SuggestionKeyDownProps) => {
          if (!store.get()) return false;
          if (event.key === 'ArrowDown') { store.move(1); return true; }
          if (event.key === 'ArrowUp') { store.move(-1); return true; }
          if (event.key === 'Enter' || event.key === 'Tab') return store.choose();
          if (event.key === 'Escape') { store.set(null); return true; }
          return false;
        },
        onExit: () => store.set(null),
      }),
    },
  }), [store]);
  const transformer = useMemo(() => new Map<string, (object: { attrs?: Record<string, unknown> }) => unknown>([
    ['mention', object => ({ type: 'mention', id: object.attrs?.id, label: object.attrs?.label })],
  ]), []);
  return { extension, transformer, menu: <MentionMenu store={store} /> };
}

function MentionMenu({ store }: { store: MentionMenuStore }) {
  const state = useSyncExternalStore(store.subscribe, store.get);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [state?.selected]);
  if (!state || !state.rect) return null;
  const top = Math.min(state.rect.bottom + 6, window.innerHeight - 16);
  const placeAbove = top > window.innerHeight - 280;
  const style = {
    left: Math.max(8, Math.min(state.rect.left, window.innerWidth - 376)),
    ...(placeAbove ? { bottom: window.innerHeight - state.rect.top + 6 } : { top }),
  };
  let lastSource: string | null = null;
  return createPortal(<div className="agent-mention-menu" ref={listRef} role="listbox" style={style} aria-label="引用对象">
    {state.items.length === 0
      ? <div className="agent-mention-menu__empty">{state.loading ? '正在查找…' : '没有匹配的对象'}</div>
      : state.items.map((item, index) => {
        const heading = item.group !== lastSource ? groupTitles[item.group] ?? item.group : null;
        lastSource = item.group;
        return <div key={`${item.type}:${item.id}`}>
          {heading ? <div className="agent-mention-menu__group">{heading}</div> : null}
          <div
            aria-selected={index === state.selected}
            className="agent-mention-menu__item"
            onMouseDown={event => { event.preventDefault(); store.choose(index); }}
            onMouseEnter={() => store.set({ ...state, selected: index })}
            role="option"
          >
            <span className="agent-mention-menu__icon">{itemIcon(item)}</span>
            <span className="agent-mention-menu__label">{item.label}</span>
            {item.detail ? <span className="agent-mention-menu__detail">{item.detail}</span> : null}
          </div>
        </div>;
      })}
  </div>, document.body);
}
