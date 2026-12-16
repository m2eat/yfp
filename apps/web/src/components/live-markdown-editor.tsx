import { createContext, useContext, useEffect, useImperativeHandle, useRef, type ReactNode, type Ref } from 'react';
import { Node, type Editor, type JSONContent } from '@tiptap/core';
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type NodeViewProps } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import Link from '@tiptap/extension-link';
import { TableKit } from '@tiptap/extension-table';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Placeholder } from '@tiptap/extensions';
import { markdownResourceLink, markdownResourceUrl, parseMarkdownResourceUrl, sameResource, type ResourceRef } from '@yfp/contracts';
import { MarkdownImageContent, MarkdownResourceReference } from '@/components/markdown-view';
import '@/components/live-markdown-editor.css';


export type MentionQuery = { start: number; end: number; query: string };
type Format = 'bold' | 'italic' | 'bulletList' | 'orderedList' | 'blockquote' | 'codeBlock';
export type LiveMarkdownEditorHandle = {
  focus: () => void;
  mention: () => void;
  insertResource: (resource: ResourceRef, label: string, range?: MentionQuery) => void;
  appendResource: (resource: ResourceRef, label: string) => void;
  removeResource: (resource: ResourceRef) => void;
  format: (format: Format) => void;
  setLink: (url: string) => boolean;
  /** Inserts an image at the cursor: an attachment (`resource:` address) or an HTTPS address. */
  insertImage: (src: string, alt: string) => boolean;
};
type Props = {
  ref: Ref<LiveMarkdownEditorHandle>;
  markdown: string;
  disabled: boolean;
  mentionListId?: string;
  activeMentionId?: string;
  /** Accessible name of the editing surface. */
  label?: string;
  placeholder?: string;
  /** Extra class on the wrapper, e.g. to size the surface. */
  className?: string;
  onChange: (markdown: string) => void;
  onMention?: (mention: MentionQuery | null) => void;
  onKeyDown?: (event: KeyboardEvent) => boolean;
  /** Pasted or dropped files; without it they are ignored, never inserted. */
  onFiles?: (files: File[]) => void;
  onFocus?: () => void;
  onBlur?: () => void;
};


/**
 * Lets the editor's owner show some references itself — a comment's attachments still uploading, which the server
 * cannot preview until published. Returning undefined leaves the reference to the usual preview.
 */
export const EditorResourceRenderer = createContext<((resource: ResourceRef, label: string) => ReactNode | undefined) | null>(null);

function ResourceView({ node }: NodeViewProps) {
  const render = useContext(EditorResourceRenderer);
  const resource: ResourceRef = {
    owner: node.attrs.owner,
    type: node.attrs.type,
    contractVersion: node.attrs.contractVersion,
    id: node.attrs.id,
  };
  const label = String(node.attrs.label ?? '');
  return <NodeViewWrapper as="span" className="live-markdown__resource" contentEditable={false}>
    {render?.(resource, label) ?? <MarkdownResourceReference label={label} resource={resource} />}
  </NodeViewWrapper>;
}

const Resource = Node.create({
  name: 'collaborationResource',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => ({
    owner: { default: null },
    type: { default: null },
    contractVersion: { default: null },
    id: { default: null },
    label: { default: '' },
  }),
  parseHTML: () => [{ tag: 'span[data-collaboration-resource]', getAttrs: element => {
    const resource = parseMarkdownResourceUrl(element.getAttribute('data-collaboration-resource') ?? '');
    return resource ? { ...resource, label: element.textContent ?? '' } : false;
  } }],
  renderHTML: ({ node }) => ['span', {
    'data-collaboration-resource': markdownResourceUrl({
      owner: node.attrs.owner,
      type: node.attrs.type,
      contractVersion: node.attrs.contractVersion,
      id: node.attrs.id,
    }),
  }, node.attrs.label],
  addNodeView: () => ReactNodeViewRenderer(ResourceView),
  renderMarkdown: node => markdownResourceLink({
    owner: node.attrs!.owner,
    type: node.attrs!.type,
    contractVersion: node.attrs!.contractVersion,
    id: node.attrs!.id,
  }, node.attrs!.label),
});

// Keep unsupported/raw input as inert text rather than executing it or silently dropping it.
const LiteralHtml = Node.create({
  name: 'literalHtml',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => ({ raw: { default: '' } }),
  parseHTML: () => [],
  renderHTML: ({ node }) => ['code', { class: 'live-markdown__literal' }, node.attrs.raw],
  markdownTokenName: 'html',
  parseMarkdown: token => {
    const literal = { type: 'literalHtml', attrs: { raw: token.raw ?? token.text ?? '' } };
    return token.block ? { type: 'paragraph', content: [literal] } : literal;
  },
  renderMarkdown: node => node.attrs!.raw,
});

function ImageView({ node }: NodeViewProps) {
  return <NodeViewWrapper as="span" className="live-markdown__image" contentEditable={false}>
    <MarkdownImageContent alt={String(node.attrs.alt ?? '')} interactive={false} src={String(node.attrs.src ?? '')} />
  </NodeViewWrapper>;
}

const SafeImage = Node.create({
  name: 'image',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => ({ src: { default: '' }, alt: { default: '' }, title: { default: null } }),
  parseHTML: () => [],
  renderHTML: ({ node }) => ['span', { class: 'live-markdown__blocked-image' }, `图片：${node.attrs.alt || node.attrs.src}`],
  addNodeView: () => ReactNodeViewRenderer(ImageView),
  parseMarkdown: token => ({ type: 'image', attrs: { src: token.href, alt: token.text, title: token.title ?? null } }),
  renderMarkdown: node => `![${String(node.attrs!.alt).replace(/[\\[\]]/g, '\\$&')}](<${String(node.attrs!.src).replace(/>/g, '%3E')}>${node.attrs!.title ? ` "${String(node.attrs!.title).replace(/[\\"]/g, '\\$&')}"` : ''})`,
});

function safeLink(value: string): boolean {
  try { return ['https:', 'http:'].includes(new URL(value).protocol); } catch { return false; }
}

const SafeLink = Link.extend({
  parseMarkdown: (token, helpers) => {
    const content = helpers.parseInline(token.tokens ?? []);
    const resource = parseMarkdownResourceUrl(String(token.href ?? ''));
    if (resource) return resourceNode(resource, content.map(node => node.text ?? '').join(''));
    // Preserve invalid destinations as inert literal Markdown, never a clickable URI.
    if (!safeLink(String(token.href))) return { type: 'text', text: token.raw ?? token.text ?? '' };
    return helpers.applyMark('link', content, { href: token.href, title: token.title ?? null });
  },
}).configure({ openOnClick: false, defaultProtocol: 'https', isAllowedUri: safeLink });

function mentionAtSelection(editor: Editor): MentionQuery | null {
  const { empty, from, $from } = editor.state.selection;
  if (!empty || $from.parent.type.spec.code || editor.isActive('code')) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
  const match = /(?:^|[\s(])@([^\s@()[\]\ufffc]*)$/.exec(before);
  return match ? { start: from - match[1].length - 1, end: from, query: match[1] } : null;
}

function resourceNode(resource: ResourceRef, label: string): JSONContent {
  return { type: 'collaborationResource', attrs: { ...resource, label } };
}

export function LiveMarkdownEditor(props: Props) {
  const latest = useRef(props);
  latest.current = props;
  const emitted = useRef(props.markdown);
  const editorRef = useRef<Editor | null>(null);
  const editor = useEditor({
    extensions: [StarterKit.configure({ link: false, underline: false }), SafeLink, Resource, LiteralHtml, SafeImage,
      TableKit.configure({ table: { resizable: false } }), TaskList, TaskItem.configure({ nested: true }),
      Placeholder.configure({ placeholder: () => latest.current.placeholder ?? '写下探讨，输入 @ 提及成员…' }), Markdown.configure({ markedOptions: { gfm: true } })],
    content: props.markdown,
    contentType: 'markdown',
    editable: !props.disabled,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { class: 'live-markdown__surface', role: 'textbox', 'aria-label': props.label ?? '评论编辑器', 'aria-multiline': 'true', 'aria-autocomplete': 'list' },
      handleKeyDown: (_, event) => !event.isComposing && (latest.current.onKeyDown?.(event) ?? false),
      handlePaste: (view, event) => {
        const files = [...(event.clipboardData?.files ?? [])];
        if (files.length) { latest.current.onFiles?.(files); return true; }
        const text = event.clipboardData?.getData('text/plain');
        if (!text) return false;
        const current = editorRef.current;
        if (!current) return false;
        if (current.isActive('codeBlock') || current.isActive('code')) {
          view.dispatch(view.state.tr.insertText(text));
        } else if (!view.state.selection.empty && safeLink(text.trim())) {
          current.chain().setLink({ href: text.trim() }).run();
        } else {
          current.commands.insertContent(text, { contentType: 'markdown' });
        }
        return true;
      },
      handleDrop: (_, event) => {
        const files = [...(event.dataTransfer?.files ?? [])];
        if (!files.length) return false;
        latest.current.onFiles?.(files);
        return true;
      },
      clipboardTextSerializer: slice => editorRef.current?.markdown?.serialize({ type: 'doc', content: slice.content.toJSON() }) ?? '',
    },
    onUpdate: ({ editor: current }) => {
      const value = current.getMarkdown();
      emitted.current = value;
      latest.current.onChange(value);
      latest.current.onMention?.(mentionAtSelection(current));
    },
    onSelectionUpdate: ({ editor: current }) => latest.current.onMention?.(mentionAtSelection(current)),
    onFocus: () => latest.current.onFocus?.(),
    onBlur: () => { latest.current.onMention?.(null); latest.current.onBlur?.(); },
  });
  editorRef.current = editor;

  useEffect(() => {
    if (!editor || props.markdown === emitted.current) return;
    emitted.current = props.markdown;
    editor.commands.setContent(props.markdown, { contentType: 'markdown', emitUpdate: false });
  }, [editor, props.markdown]);
  useEffect(() => { editor?.setEditable(!props.disabled, false); }, [editor, props.disabled]);
  useEffect(() => {
    if (!editor) return;
    editor.setOptions({ editorProps: { attributes: {
      class: 'live-markdown__surface', role: 'textbox', 'aria-label': props.label ?? '评论编辑器', 'aria-multiline': 'true', 'aria-autocomplete': 'list',
      'aria-expanded': String(Boolean(props.mentionListId)),
      ...(props.mentionListId ? { 'aria-controls': props.mentionListId } : {}),
      ...(props.activeMentionId ? { 'aria-activedescendant': props.activeMentionId } : {}),
    } } });
  }, [editor, props.label, props.mentionListId, props.activeMentionId]);

  useImperativeHandle(props.ref, () => ({
    focus: () => { editor?.commands.focus(); },
    mention: () => { editor?.chain().focus().insertContent({ type: 'text', text: '@' }).run(); },
    insertResource: (resource, label, range) => {
      if (!editor) return;
      editor.chain().focus().insertContentAt(range ? { from: range.start, to: range.end } : editor.state.selection,
        [resourceNode(resource, label), { type: 'text', text: ' ' }]).run();
    },
    appendResource: (resource, label) => {
      if (!editor) return;
      const position = editor.state.doc.content.size;
      editor.commands.insertContentAt(position, { type: 'paragraph', content: [resourceNode(resource, label)] }, { updateSelection: false });
    },
    removeResource: resource => {
      if (!editor) return;
      const transaction = editor.state.tr;
      editor.state.doc.descendants((node, position) => {
        if (node.type.name === 'collaborationResource' && sameResource({
          owner: node.attrs.owner,
          type: node.attrs.type,
          contractVersion: node.attrs.contractVersion,
          id: node.attrs.id,
        }, resource)) {
          transaction.delete(transaction.mapping.map(position), transaction.mapping.map(position + node.nodeSize));
        }
      });
      editor.view.dispatch(transaction);
    },
    format: format => {
      if (!editor?.isEditable) return;
      const chain = editor.chain().focus();
      switch (format) {
        case 'bold': chain.toggleBold().run(); break;
        case 'italic': chain.toggleItalic().run(); break;
        case 'bulletList': chain.toggleBulletList().run(); break;
        case 'orderedList': chain.toggleOrderedList().run(); break;
        case 'blockquote': chain.toggleBlockquote().run(); break;
        case 'codeBlock': chain.toggleCodeBlock().run(); break;
      }
    },
    insertImage: (src, alt) => {
      if (!editor?.isEditable || !(parseMarkdownResourceUrl(src) || /^https:\/\//i.test(src))) return false;
      const image = { type: 'image', attrs: { src, alt, title: null } };
      // Where the person is typing, at the cursor; chosen with the button before typing, as a paragraph at the end.
      if (editor.isFocused) editor.chain().focus().insertContent([image, { type: 'text', text: ' ' }]).run();
      else editor.chain().insertContentAt(editor.state.doc.content.size, { type: 'paragraph', content: [image] }).focus('end').run();
      return true;
    },
    setLink: url => {
      if (!editor?.isEditable || !safeLink(url)) return false;
      if (editor.state.selection.empty) editor.chain().focus().insertContent({ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] }).run();
      else editor.chain().focus().setLink({ href: url }).run();
      return true;
    },
  }), [editor]);

  return <EditorContent className={props.className ? `live-markdown ${props.className}` : 'live-markdown'} editor={editor} />;
}
