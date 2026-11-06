import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Mention from '@tiptap/extension-mention';
import type { SuggestionKeyDownProps, SuggestionProps } from '@tiptap/suggestion';
import { IconFolder, IconListView, IconUser } from '@douyinfe/semi-icons';
import type { AssistantScope, AssistantScopeInput } from '@yfp/contracts';
import { api } from '@/lib/api';
import { workApi } from '@/lib/work-api';
import { workProjectScopeData } from '@/lib/assistant-scope';
import './mentions.css';

/** Something the person can reference with `@`; `type` is the resource kind, e.g. `work.issue`. */
export type MentionItem = { id: string; type: string; label: string; detail?: string };

/**
 * A source of `@` candidates. Built-in sources cover projects, work items and people; further sources
 * (Feishu documents and attachments, MCP resources) plug in through the same shape.
 */
export type MentionSource = {
  key: string;
  title: string;
  icon: ReactNode;
  search: (query: string, signal: AbortSignal) => Promise<MentionItem[]>;
};

type MenuState = {
  items: Array<MentionItem & { source: MentionSource }>;
  selected: number;
  rect: DOMRect | null;
  command: ((item: { id: string; label: string }) => void) | null;
  loading: boolean;
} | null;

const PER_SOURCE = 5;

/** Bridges the editor's suggestion plugin and the React menu without re-creating the editor. */
class MentionMenuStore {
  private state: MenuState = null;
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  get = () => this.state;
  set(next: MenuState) {
    this.state = next;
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

function matches(text: string, query: string) {
  return text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
}

/** The built-in `@` sources for a scope: projects everywhere, plus the project's work items and people. */
export function useMentionSources(scope: AssistantScope | AssistantScopeInput | null, projects: Array<{ id: string; name: string; archived?: boolean }>): MentionSource[] {
  const projectId = workProjectScopeData(scope)?.projectId ?? null;
  return useMemo(() => {
    const sources: MentionSource[] = [{
      key: 'projects',
      title: '项目',
      icon: <IconFolder />,
      search: async query => projects.filter(project => !project.archived && matches(project.name, query))
        .map(project => ({ id: project.id, type: 'work.project', label: project.name })),
    }];
    if (projectId) {
      sources.push({
        key: 'issues',
        title: '工作项',
        icon: <IconListView />,
        search: async query => (await workApi.workItems({
          projectId, mode: 'project', includeDescendants: true, status: [], assigneeId: null, assignmentStatus: null,
          overdue: false, priority: null, kind: null, search: query, schedule: 'all', page: 1, pageSize: PER_SOURCE,
        })).items.map(item => ({ id: item.id, type: 'work.issue', label: item.title, detail: item.assignee?.name })),
      }, {
        key: 'people',
        title: '成员',
        icon: <IconUser />,
        search: async query => (await api.people(projectId)).filter(person => matches(person.name, query))
          .map(person => ({ id: person.id, type: 'identity.person', label: person.name })),
      });
    } else {
      sources.push({
        key: 'my-work',
        title: '我的工作',
        icon: <IconListView />,
        search: async query => (await workApi.personalWork({})).items.filter(item => matches(item.title, query))
          .map(item => ({ id: item.id, type: 'work.issue', label: item.title, detail: projects.find(project => project.id === item.projectId)?.name })),
      });
    }
    return sources;
  }, [projectId, projects]);
}

/**
 * A tiptap mention node driven by `sources`. Returns the extension, a Semi content transformer and the menu to
 * render next to the input.
 */
export function useMentionExtension(sources: MentionSource[]) {
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const store = useMemo(() => new MentionMenuStore(), []);
  const extension = useMemo(() => Mention.configure({
    HTMLAttributes: { class: 'agent-mention' },
    renderText: ({ node }) => `@${node.attrs.label ?? ''}`,
    renderHTML: ({ node }) => ['span', { class: 'agent-mention', 'data-mention': node.attrs.id }, `@${node.attrs.label ?? ''}`],
    suggestion: {
      char: '@',
      allowSpaces: false,
      items: async ({ query, signal }) => {
        const results = await Promise.all(sourcesRef.current.map(async source => {
          try {
            return (await source.search(query, signal)).slice(0, PER_SOURCE).map(item => ({ ...item, source }));
          } catch {
            return [];
          }
        }));
        return results.flat();
      },
      render: () => ({
        onBeforeStart: () => store.set({ items: [], selected: 0, rect: null, command: null, loading: true }),
        onStart: (props: SuggestionProps<MentionItem & { source: MentionSource }>) => store.set({
          items: props.items, selected: 0, rect: props.clientRect?.() ?? null, command: props.command, loading: false,
        }),
        onUpdate: (props: SuggestionProps<MentionItem & { source: MentionSource }>) => store.set({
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
    left: Math.max(8, Math.min(state.rect.left, window.innerWidth - 328)),
    ...(placeAbove ? { bottom: window.innerHeight - state.rect.top + 6 } : { top }),
  };
  let lastSource: string | null = null;
  return createPortal(<div className="agent-mention-menu" ref={listRef} role="listbox" style={style} aria-label="引用对象">
    {state.items.length === 0
      ? <div className="agent-mention-menu__empty">{state.loading ? '正在查找…' : '没有匹配的对象'}</div>
      : state.items.map((item, index) => {
        const heading = item.source.key !== lastSource ? item.source.title : null;
        lastSource = item.source.key;
        return <div key={`${item.type}:${item.id}`}>
          {heading ? <div className="agent-mention-menu__group">{heading}</div> : null}
          <div
            aria-selected={index === state.selected}
            className="agent-mention-menu__item"
            onMouseDown={event => { event.preventDefault(); store.choose(index); }}
            onMouseEnter={() => store.set({ ...state, selected: index })}
            role="option"
          >
            <span className="agent-mention-menu__icon">{item.source.icon}</span>
            <span className="agent-mention-menu__label">{item.label}</span>
            {item.detail ? <span className="agent-mention-menu__detail">{item.detail}</span> : null}
          </div>
        </div>;
      })}
  </div>, document.body);
}
