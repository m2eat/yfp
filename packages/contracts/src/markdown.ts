import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import { z } from 'zod';
import { resourceRefSchema, sameResource, type ResourceRef } from './resources.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const legacyResourceKinds = {
  mention: { owner: 'identity', type: 'person' },
  attachment: { owner: 'collaboration', type: 'attachment' },
  document: { owner: 'collaboration', type: 'document' },
  issue: { owner: 'work', type: 'issue' },
} as const;
export type MarkdownResourceMatch = { resource: ResourceRef; label: string; start: number; end: number };

export const markdownContentSchema = z.object({
  version: z.literal(2),
  markdown: z.string(),
}).strict().superRefine((value, context) => {
  const tree = markdownTree(value.markdown);
  const text = plainText(tree).trim();
  if (text.length > 32_000) {
    context.addIssue({ code: 'custom', message: '评论文字或代码不能超过 32000 个字符' });
  }
  if (text.length === 0 && markdownResourcesFromTree(tree).length === 0) {
    context.addIssue({ code: 'custom', message: '评论不能只包含空白内容' });
  }
});

export type MarkdownContent = z.infer<typeof markdownContentSchema>;

type MarkdownNode = {
  type: string;
  value?: string;
  url?: string;
  identifier?: string;
  alt?: string | null;
  children?: MarkdownNode[];
  position?: { start?: { offset?: number }; end?: { offset?: number } };
};

function markdownTree(markdown: string): MarkdownNode {
  const tree = fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: gfmFromMarkdown() });
  return tree as unknown as MarkdownNode;
}

function normalizedIdentifier(identifier: string): string {
  return identifier.trim().replace(/[\t\n\r ]+/g, ' ').toLowerCase();
}

function plainText(node: MarkdownNode): string {
  if (node.type === 'html' || node.type === 'definition') return '';
  if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code') return node.value ?? '';
  if (node.type === 'break') return '\n';
  if (node.type === 'image') return node.alt ?? '';
  const children = node.children ?? [];
  const separator = node.type === 'root'
    ? '\n\n'
    : node.type === 'blockquote' || node.type === 'list' || node.type === 'listItem' || node.type === 'tableRow'
      ? '\n'
      : '';
  return children.map(plainText).join(separator);
}

function collectDefinitions(node: MarkdownNode, definitions: Map<string, string>): void {
  if (node.type === 'definition' && node.identifier && node.url && !definitions.has(normalizedIdentifier(node.identifier))) {
    definitions.set(normalizedIdentifier(node.identifier), node.url);
  }
  if (node.type === 'code' || node.type === 'inlineCode' || node.type === 'html') return;
  for (const child of node.children ?? []) collectDefinitions(child, definitions);
}

export function markdownResourceUrl(resource: ResourceRef): string {
  const parsed = resourceRefSchema.parse(resource);
  return `resource:${parsed.owner}:${parsed.type}:${parsed.contractVersion}:${encodeURIComponent(parsed.id)}`;
}

export function parseMarkdownResourceUrl(value: string): ResourceRef | null {
  const canonical = /^resource:([a-z][a-z0-9-]*):([a-z][a-z0-9-]*):([1-9][0-9]*):([^:]+)$/.exec(value);
  if (canonical) {
    const [, owner, type, version, encodedId] = canonical;
    let id: string;
    try {
      id = decodeURIComponent(encodedId);
    } catch {
      return null;
    }
    if (encodeURIComponent(id) !== encodedId) return null;
    const resource = resourceRefSchema.safeParse({ owner, type, contractVersion: Number(version), id });
    return resource.success ? resource.data : null;
  }

  const separator = value.indexOf(':');
  if (separator <= 0) return null;
  const kind = value.slice(0, separator).toLowerCase() as keyof typeof legacyResourceKinds;
  const id = value.slice(separator + 1);
  if (!(kind in legacyResourceKinds) || !uuidPattern.test(id)) return null;
  return { ...legacyResourceKinds[kind], contractVersion: 1, id };
}

function markdownResourcesFromTree(tree: MarkdownNode): MarkdownResourceMatch[] {
  const definitions = new Map<string, string>();
  collectDefinitions(tree, definitions);
  const resources: MarkdownResourceMatch[] = [];
  const collect = (node: MarkdownNode): void => {
    if (node.type === 'code' || node.type === 'inlineCode' || node.type === 'html') return;
    const destination = node.type === 'link'
      ? node.url
      : node.type === 'linkReference' && node.identifier
        ? definitions.get(normalizedIdentifier(node.identifier))
        : undefined;
    if (destination) {
      const resource = parseMarkdownResourceUrl(destination);
      const start = node.position?.start?.offset;
      const end = node.position?.end?.offset;
      if (resource && start !== undefined && end !== undefined) {
        resources.push({ resource, label: (node.children ?? []).map(plainText).join(''), start, end });
      }
      return;
    }
    for (const child of node.children ?? []) collect(child);
  };
  collect(tree);
  return resources;
}
export function markdownResources(markdown: string): MarkdownResourceMatch[] {
  return markdownResourcesFromTree(markdownTree(markdown));
}


export function removeMarkdownResource(markdown: string, resource: ResourceRef): string {
  const target = resourceRefSchema.parse(resource);
  const matches = markdownResources(markdown)
    .filter(candidate => sameResource(candidate.resource, target))
    .sort((left, right) => right.start - left.start);
  let result = markdown;
  for (const match of matches) result = `${result.slice(0, match.start)}${result.slice(match.end)}`;
  return result;
}

export function markdownPlainText(markdown: string): string {
  return plainText(markdownTree(markdown));
}

export function markdownResourceLink(resource: ResourceRef, label: string): string {
  const parsed = resourceRefSchema.parse(resource);
  const displayLabel = parsed.owner === 'identity' && parsed.type === 'person' ? `@${label.replace(/^@+/, '')}` : label;
  const escapedLabel = displayLabel.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
  return `[${escapedLabel}](${markdownResourceUrl(parsed)})`;
}
