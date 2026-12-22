import { createContext, useContext, useMemo, useState, type AnchorHTMLAttributes, type ComponentProps, type ReactNode } from "react";
import { IconDownload, IconFile } from "@douyinfe/semi-icons";
import { MarkdownRender } from "@douyinfe/semi-ui";
import { useQuery } from "@tanstack/react-query";
import { extractLinkUrls, parseMarkdownResourceUrl, sameResource, type CodeLinkPreview, type DocumentReferencePreview, type ResourceRef } from "@yfp/contracts";

import { collaborationApi } from "@/lib/collaboration-api";
import { workApi } from "@/lib/work-api";
import { CodeLinkCard, KindIcon, cardTitle, pullStates } from "./agent-chat/code-link-cards";
import { Markdown, type MarkdownComponents } from "./markdown";
import { useOptionalWorkspace } from "./workspace";

import "./markdown-view.css";

export type MarkdownViewSource = ResourceRef;

type MarkdownViewProps = {
  markdown: string;
  source?: MarkdownViewSource;
  onPreviewAttachment?: (id: string) => boolean;
};

type MarkdownAnchorProps = AnchorHTMLAttributes<HTMLAnchorElement>;
type HastNode = { type: string; tagName?: string; value?: string; children?: HastNode[] };
const MarkdownTable = MarkdownRender.defaultComponents.table;
const MarkdownParagraph = MarkdownRender.defaultComponents.p as unknown as (props: Record<string, unknown>) => ReactNode;

/** Code platform cards for the links in the text being rendered, keyed by normalized address. */
const CodeLinks = createContext<ReadonlyMap<string, CodeLinkPreview>>(new Map());
/** True inside a paragraph that holds nothing but one link, which then shows as a full-width card. */
const Standalone = createContext(false);

function safeHttpUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function feishuKind(value: string): DocumentReferencePreview["kind"] | null {
  const url = safeHttpUrl(value);
  if (!url) return null;
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  const isFeishuHost = host === "feishu.cn" || host.endsWith(".feishu.cn") || host === "larksuite.com" || host.endsWith(".larksuite.com");
  const [kind, resourceId] = parsed.pathname.split("/").filter(Boolean);
  if (parsed.protocol !== "https:" || !isFeishuHost || parsed.username || parsed.password || (parsed.port && parsed.port !== "443")) return null;
  if (!resourceId || !/^[A-Za-z0-9_-]{6,200}$/.test(resourceId)) return null;
  if (kind === "docx" || kind === "wiki") return kind;
  if (kind === "sheet" || kind === "sheets") return "sheet";
  if (kind === "base" || kind === "bitable") return "bitable";
  return null;
}

const documentKindLabels: Record<DocumentReferencePreview["kind"], string> = {
  docx: "飞书文档",
  wiki: "飞书知识库",
  sheet: "飞书表格",
  bitable: "飞书多维表格",
  unknown: "飞书链接",
};

const documentStatusHints: Record<DocumentReferencePreview["status"], string | null> = {
  linked: null,
  unverified: "未能确认你的访问权限",
  restricted: "你没有此文档的访问权限",
  reconnect_required: "飞书授权已失效，重新连接后可显示标题",
  unavailable: "暂时读不到文档信息",
  not_found: "文档不存在或已被删除",
};

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return "";
}

function ResourceFallback() {
  return <span className="markdown-view__unresolved-resource">关联资源不可用</span>;
}

/**
 * A Feishu document as a card: its title when the viewer's Feishu access was confirmed, otherwise what kind of
 * document it is and why no title shows. The link always opens the document in Feishu.
 */
export function FeishuDocumentCard({ reference, label, standalone = false, loading = false }: {
  reference: DocumentReferencePreview; label?: string; standalone?: boolean; loading?: boolean;
}) {
  const url = safeHttpUrl(reference.url);
  if (!url) return <ResourceFallback />;
  const title = (reference.sourceAuthorized ? reference.title : null) || label || `${documentKindLabels[reference.kind]}（在飞书中打开）`;
  const hint = loading ? "正在读取文档信息…" : reference.sourceAuthorized ? null : documentStatusHints[reference.status];
  return <a className={`markdown-view__document-card${standalone ? " is-block" : ""}`} href={url} rel="noreferrer noopener" target="_blank" title={url}>
    <span className="markdown-view__document-icon"><IconFile /></span>
    <span className="markdown-view__document-text">
      <span className="markdown-view__document-title">{title}</span>
      <small>{documentKindLabels[reference.kind]}{hint ? ` · ${hint}` : ""}</small>
    </span>
  </a>;
}

/** A published attachment's image, shown inline; clicking opens the in-page preview when the caller has one. */
function AttachmentImage({ id, alt, interactive = true, onPreviewAttachment }: {
  id: string; alt: string; interactive?: boolean; onPreviewAttachment?: (id: string) => boolean;
}) {
  const [failed, setFailed] = useState(false);
  const src = collaborationApi.previewUrl(id);
  if (failed) return <span className="markdown-view__blocked-image">图片无法显示：{alt || "附件"}</span>;
  const image = <img alt={alt} className="markdown-view__image" loading="lazy" onError={() => setFailed(true)} src={src} />;
  if (!interactive) return image;
  return <a className="markdown-view__image-link" href={src} onClick={onPreviewAttachment ? event => { if (onPreviewAttachment(id)) event.preventDefault(); } : undefined} rel="noopener" target="_blank" title={alt || undefined}>{image}</a>;
}

/** An image from another site; it loads without a referrer and falls back to a link when it cannot load. */
function ExternalImage({ src, alt, interactive = true }: { src: string; alt: string; interactive?: boolean }) {
  const [failed, setFailed] = useState(false);
  const url = safeHttpUrl(src);
  if (!url || failed || !url.startsWith("https:")) {
    return <a className="markdown-view__blocked-image" href={url ?? undefined} rel="noreferrer noopener" target="_blank">
      {url && !failed && !url.startsWith("https:") ? "图片未显示：只加载 HTTPS 图片" : "图片无法加载"}{alt ? `：${alt}` : ""}
    </a>;
  }
  const image = <img alt={alt} className="markdown-view__image" loading="lazy" onError={() => setFailed(true)} referrerPolicy="no-referrer" src={url} />;
  if (!interactive) return image;
  return <a className="markdown-view__image-link" href={url} rel="noreferrer noopener" target="_blank" title={alt || undefined}>{image}</a>;
}

/** What a Markdown image shows: an attachment of this system inline, an HTTPS image from elsewhere, or a notice. */
export function MarkdownImageContent({ src, alt, interactive = true, onPreviewAttachment }: {
  src: string; alt: string; interactive?: boolean; onPreviewAttachment?: (id: string) => boolean;
}) {
  const resource = parseMarkdownResourceUrl(src);
  if (resource) {
    if (resource.owner === "collaboration" && resource.type === "attachment" && resource.contractVersion === 1) {
      return <AttachmentImage alt={alt} id={resource.id} interactive={interactive} onPreviewAttachment={onPreviewAttachment} />;
    }
    return <MarkdownResourceReference onPreviewAttachment={onPreviewAttachment} resource={resource} />;
  }
  return <ExternalImage alt={alt} interactive={interactive} src={src} />;
}

/** A person mentioned in the text: a coloured `@name` chip; greyed out when the person can no longer be shown. */
function MentionChip({ name, unavailable = false }: { name: string; unavailable?: boolean }) {
  const label = name.replace(/^@+/, "");
  return <span className={`markdown-view__mention${unavailable ? " is-unavailable" : ""}`} title={unavailable ? "此成员已不可见或已离开" : label}>@{label || "成员"}</span>;
}

export function MarkdownResourceReference({ resource, label, onPreviewAttachment, inlineImage = true }: {
  resource: ResourceRef;
  /** The text the reference was written with; shown while it resolves and when it cannot be shown. */
  label?: string;
  /** Image attachments show as the image itself rather than their file name. */
  inlineImage?: boolean;
} & Pick<MarkdownViewProps, "onPreviewAttachment">) {
  const preview = useQuery({
    queryKey: ["resource-preview", resource.owner, resource.type, resource.contractVersion, resource.id],
    queryFn: () => collaborationApi.resourcePreview(resource),
  });
  const person = resource.owner === "identity" && resource.type === "person";
  const resolved = !preview.isPending && !preview.isError && preview.data && sameResource(resource, preview.data.resource);
  if (person) return <MentionChip name={resolved ? preview.data!.label : label ?? ""} unavailable={!resolved && !preview.isPending} />;
  if (!resolved || !preview.data) return <ResourceFallback />;
  if (preview.data.href === null) return <span>{preview.data.label}</span>;
  const attachment = resource.owner === "collaboration" && resource.type === "attachment" && resource.contractVersion === 1;
  if (attachment && inlineImage && preview.data.previewable === "image") {
    return <AttachmentImage alt={preview.data.label} id={resource.id} onPreviewAttachment={onPreviewAttachment} />;
  }
  const href = attachment ? collaborationApi.downloadUrl(resource.id)
    : preview.data.href.startsWith("/") && !preview.data.href.startsWith("//") ? preview.data.href : safeHttpUrl(preview.data.href);
  if (!href) return <ResourceFallback />;
  if (attachment) {
    const previewable = Boolean(preview.data.previewable);
    const extension = /\.([a-z0-9]{1,8})$/i.exec(preview.data.label)?.[1]?.toUpperCase();
    return <a className="markdown-view__attachment" href={href} title={previewable ? `预览 ${preview.data.label}` : `下载 ${preview.data.label}`}
      download={previewable ? undefined : preview.data.label}
      onClick={previewable && onPreviewAttachment ? event => { if (onPreviewAttachment(resource.id)) event.preventDefault(); } : undefined}>
      <span className="markdown-view__attachment-icon"><IconFile /></span>
      <span className="markdown-view__attachment-text">
        <span className="markdown-view__attachment-name">{preview.data.label}</span>
        <small>{extension ? `${extension} 文件 · ` : "附件 · "}{previewable ? "点击预览" : "点击下载"}</small>
      </span>
      <span aria-hidden className="markdown-view__attachment-action"><IconDownload /></span>
    </a>;
  }
  return <a href={href} rel={href.startsWith("https:") ? "noreferrer noopener" : undefined} target={href.startsWith("https:") ? "_blank" : undefined}
    onClick={attachment && onPreviewAttachment ? event => { if (onPreviewAttachment(resource.id)) event.preventDefault(); } : undefined}>{preview.data.label}</a>;
}

function SafeHttpLink({ children, href, ...props }: MarkdownAnchorProps) {
  const url = safeHttpUrl(href);
  if (!url) return <span className="markdown-view__unsafe-link">{children}</span>;
  return <a {...props} href={url} rel="noreferrer noopener" target="_blank">{children}</a>;
}

function FeishuDocumentLink({ url, kind, label, source }: { url: string; kind: DocumentReferencePreview["kind"]; label?: string } & Pick<MarkdownViewProps, "source">) {
  const standalone = useContext(Standalone);
  const preview = useQuery({
    queryKey: ["document-preview", source?.owner, source?.type, source?.contractVersion, source?.id, url],
    queryFn: () => collaborationApi.documentPreview(source!, url),
    enabled: Boolean(source),
    retry: false,
    staleTime: 60_000,
  });
  const reference: DocumentReferencePreview = preview.data ?? { kind, url, title: null, sourceAuthorized: false, status: preview.isError || !source ? "unverified" : "linked" };
  return <FeishuDocumentCard label={label} loading={Boolean(source) && preview.isPending} reference={reference} standalone={standalone} />;
}

/** A code platform link inside a sentence: platform icon, repository and number, title and state on one line. */
function CodeLinkChip({ preview }: { preview: CodeLinkPreview }) {
  const state = preview.kind === "pull" && preview.pull
    ? preview.pull.draft && preview.pull.state === "open" ? { label: "草稿", tone: "is-draft" } : pullStates[preview.pull.state]
    : null;
  const marker = preview.number ? `${preview.kind === "pull" && preview.provider === "gitlab" ? "!" : "#"}${preview.number}` : "";
  const title = cardTitle(preview);
  return <a className="markdown-view__code-chip" href={preview.url} rel="noreferrer noopener" target="_blank" title={`${preview.repository}${marker} · ${title}`}>
    <span className={`markdown-view__code-chip-icon code-link-card__icon is-${preview.kind}`}><KindIcon preview={preview} /></span>
    <span className="markdown-view__code-chip-repo">{preview.repository}{marker}</span>
    {title !== preview.repository ? <span className="markdown-view__code-chip-title">{title}</span> : null}
    {state ? <span className={`code-link-card__state ${state.tone}`}>{state.label}</span> : null}
  </a>;
}

function normalizedUrl(value: string): string {
  return safeHttpUrl(value) ?? value;
}

function MarkdownLink({ href, children, source, onPreviewAttachment, ...props }: MarkdownAnchorProps & Pick<MarkdownViewProps, "source" | "onPreviewAttachment">) {
  const codeLinks = useContext(CodeLinks);
  const standalone = useContext(Standalone);
  const resource = parseMarkdownResourceUrl(href ?? "");
  if (resource) return <MarkdownResourceReference label={textOf(children)} resource={resource} onPreviewAttachment={onPreviewAttachment} />;
  const url = safeHttpUrl(href);
  if (!url) return <SafeHttpLink {...props} href={href}>{children}</SafeHttpLink>;
  const text = textOf(children).trim();
  const label = text && normalizedUrl(text) !== url ? text : undefined;
  const kind = feishuKind(url);
  if (kind) return <FeishuDocumentLink kind={kind} label={label} source={source} url={url} />;
  const code = codeLinks.get(url);
  if (code) return standalone ? <CodeLinkCard preview={code} /> : <CodeLinkChip preview={code} />;
  return <SafeHttpLink {...props} href={url}>{children}</SafeHttpLink>;
}

/** A paragraph that is nothing but one link (a pasted address on its own line). */
function soleLink(node: HastNode | undefined): boolean {
  const children = (node?.children ?? []).filter(child => !(child.type === "text" && !(child.value ?? "").trim()));
  return children.length === 1 && children[0]!.type === "element" && children[0]!.tagName === "a";
}

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}

/** Cards for the code platform links in `markdown`; links to repositories the viewer cannot read get none. */
function useCodeLinkMap(markdown: string): ReadonlyMap<string, CodeLinkPreview> {
  const workspace = useOptionalWorkspace();
  const csrfToken = workspace?.session.csrfToken;
  const projectId = workspace?.projectId ?? null;
  const urls = useMemo(() => extractLinkUrls(markdown, 24).filter(url => !feishuKind(url)), [markdown]);
  const query = useQuery({
    queryKey: ["code-links", projectId, urls],
    queryFn: async () => (await Promise.all(chunks(urls, 8).map(batch => workApi.codeLinkPreviews({ urls: batch, projectId }, csrfToken!)))).flat(),
    enabled: Boolean(csrfToken) && urls.length > 0,
    staleTime: 60_000,
    retry: false,
  });
  return useMemo(() => new Map((query.data ?? []).map(preview => [normalizedUrl(preview.url), preview])), [query.data]);
}

export function MarkdownView({ markdown, source, onPreviewAttachment }: MarkdownViewProps) {
  const codeLinks = useCodeLinkMap(markdown);
  const components = useMemo<MarkdownComponents>(() => ({
    a: ({ node: _node, ...props }) => <MarkdownLink {...props} source={source} onPreviewAttachment={onPreviewAttachment} />,
    img: ({ node: _node, src, alt }) => <MarkdownImageContent alt={alt ?? ""} onPreviewAttachment={onPreviewAttachment} src={typeof src === "string" ? src : ""} />,
    p: ({ node, ...props }) => soleLink(node as HastNode | undefined)
      ? <div className="markdown-view__embed"><Standalone.Provider value>{props.children}</Standalone.Provider></div>
      : <MarkdownParagraph {...props} />,
    table: ({ node: _node, ...props }) => <MarkdownTable {...(props as ComponentProps<typeof MarkdownTable>)} pagination={false} size="small" />,
  }), [source, onPreviewAttachment]);

  return <CodeLinks.Provider value={codeLinks}>
    <Markdown className="markdown-view" components={components} resourceUrls text={markdown} />
  </CodeLinks.Provider>;
}
