import type { ComponentType } from "react";
import { MarkdownRender } from "@douyinfe/semi-ui";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

export type MarkdownComponents = Components;

type SyntaxNode = { type: string; children?: SyntaxNode[] };

/** Raw HTML in the source shows as the text it is; nothing in it is rendered or run. */
function htmlAsText() {
  const visit = (node: SyntaxNode) => {
    if (node.type === "html") node.type = "text";
    node.children?.forEach(visit);
  };
  return (tree: SyntaxNode) => visit(tree);
}

// Semi's typography for headings, paragraphs, links, images, tables and code, without the `node` prop react-markdown adds.
const semiComponents: Components = Object.fromEntries(Object.entries(MarkdownRender.defaultComponents).map(([tag, Component]) => {
  const Semi = Component as ComponentType<Record<string, unknown>>;
  return [tag, ({ node: _node, ...props }: Record<string, unknown>) => <Semi {...props} />];
}));

/**
 * Markdown with GitHub tables, task lists and strikethrough, styled like Semi's MarkdownRender. Semi's renderer compiles
 * the text to JavaScript and evaluates it, which the production Content-Security-Policy forbids; this one never runs code.
 */
export function Markdown({ text, components, className }: { text: string; components?: Components; className?: string }) {
  return <div className={className ? `semi-markdown-render ${className}` : "semi-markdown-render"}>
    <ReactMarkdown components={{ ...semiComponents, ...components }} remarkPlugins={[remarkGfm, htmlAsText]}>{text}</ReactMarkdown>
  </div>;
}
