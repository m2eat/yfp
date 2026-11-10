import { useEffect, useMemo, useState, type AnchorHTMLAttributes, type ComponentProps, type ImgHTMLAttributes } from "react";
import { Form, MarkdownRender } from "@douyinfe/semi-ui";
import { useQuery } from "@tanstack/react-query";
import { parseMarkdownResourceUrl, sameResource, type DocumentReferencePreview, type ResourceRef } from "@yfp/contracts";

import { collaborationApi } from "@/lib/collaboration-api";
import { Markdown, type MarkdownComponents } from "./markdown";

import "./markdown-view.css";

export type MarkdownViewSource = ResourceRef;

type MarkdownViewProps = {
  markdown: string;
  source?: MarkdownViewSource;
  onPreviewAttachment?: (id: string) => boolean;
};

type MarkdownAnchorProps = AnchorHTMLAttributes<HTMLAnchorElement>;
type MarkdownImageProps = ImgHTMLAttributes<HTMLImageElement>;
const MarkdownTable = MarkdownRender.defaultComponents.table;

function safeHttpUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}


function isFeishuDocumentUrl(value: string): boolean {
  const url = safeHttpUrl(value);
  if (!url) return false;
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  const isFeishuHost = host === "feishu.cn" || host.endsWith(".feishu.cn") || host === "larksuite.com" || host.endsWith(".larksuite.com");
  const [kind, resourceId] = parsed.pathname.split("/").filter(Boolean);
  return parsed.protocol === "https:"
    && isFeishuHost
    && !parsed.username
    && !parsed.password
    && (!parsed.port || parsed.port === "443")
    && ["docx", "wiki", "sheet", "sheets", "base", "bitable"].includes(kind ?? "")
    && Boolean(resourceId && /^[A-Za-z0-9_-]{6,200}$/.test(resourceId));
}

const documentKindLabels: Record<DocumentReferencePreview["kind"], string> = {
  docx: "飞书文档",
  wiki: "飞书知识库",
  sheet: "飞书表格",
  bitable: "飞书多维表格",
  unknown: "飞书链接",
};

function ResourceFallback() {
  return <span className="markdown-view__unresolved-resource">关联资源不可用</span>;
}

export function FeishuDocumentCard({ reference }: { reference: DocumentReferencePreview }) {
  const url = safeHttpUrl(reference.url);
  if (!url || !reference.sourceAuthorized) return <ResourceFallback />;

  return <span className="markdown-view__document-reference">
    <a href={url} rel="noreferrer noopener" target="_blank">{reference.title ?? `${documentKindLabels[reference.kind]}（在飞书中打开）`}</a>
    <small>已确认源文档访问权限</small>
  </span>;
}

export function MarkdownResourceReference({ resource, onPreviewAttachment }: { resource: ResourceRef } & Pick<MarkdownViewProps, "onPreviewAttachment">) {
  const preview = useQuery({
    queryKey: ["resource-preview", resource.owner, resource.type, resource.contractVersion, resource.id],
    queryFn: () => collaborationApi.resourcePreview(resource),
  });
  if (preview.isPending || preview.isError || !preview.data || !sameResource(resource, preview.data.resource)) return <ResourceFallback />;
  if (preview.data.href === null) return <span>{preview.data.label}</span>;
  const attachment = resource.owner === "collaboration" && resource.type === "attachment" && resource.contractVersion === 1;
  const href = attachment ? collaborationApi.downloadUrl(resource.id)
    : preview.data.href.startsWith("/") && !preview.data.href.startsWith("//") ? preview.data.href : safeHttpUrl(preview.data.href);
  if (!href) return <ResourceFallback />;
  return <a href={href} rel={href.startsWith("https:") ? "noreferrer noopener" : undefined} target={href.startsWith("https:") ? "_blank" : undefined}
    onClick={attachment && onPreviewAttachment ? event => { if (onPreviewAttachment(resource.id)) event.preventDefault(); } : undefined}>{preview.data.label}</a>;
}

function SafeHttpLink({ children, href, ...props }: MarkdownAnchorProps) {
  const url = safeHttpUrl(href);
  if (!url) return <span className="markdown-view__unsafe-link">{children}</span>;
  return <a {...props} href={url} rel="noreferrer noopener" target="_blank">{children}</a>;
}

function FeishuDocumentLink({ href, source }: MarkdownAnchorProps & Pick<MarkdownViewProps, "source">) {
  const url = safeHttpUrl(href);
  const preview = useQuery({
    queryKey: ["document-preview", source?.owner, source?.type, source?.contractVersion, source?.id, url],
    queryFn: () => collaborationApi.documentPreview(source!, url!),
    enabled: Boolean(source && url),
  });

  if (!url || !source || preview.isPending || preview.isError || !preview.data) return <ResourceFallback />;
  return <FeishuDocumentCard reference={preview.data} />;
}

function MarkdownLink({ href, source, onPreviewAttachment, ...props }: MarkdownAnchorProps & Pick<MarkdownViewProps, "source" | "onPreviewAttachment">) {
  const resource = parseMarkdownResourceUrl(href ?? "");
  if (resource) return <MarkdownResourceReference resource={resource} onPreviewAttachment={onPreviewAttachment} />;
  if (href && isFeishuDocumentUrl(href)) return <FeishuDocumentLink href={href} source={source} />;
  return <SafeHttpLink {...props} href={href} />;
}

function MarkdownImage({ src, onPreviewAttachment }: MarkdownImageProps & Pick<MarkdownViewProps, "onPreviewAttachment">) {
  const resource = parseMarkdownResourceUrl(typeof src === "string" ? src : "");
  if (resource) return <MarkdownResourceReference resource={resource} onPreviewAttachment={onPreviewAttachment} />;
  return <span className="markdown-view__blocked-image">图片未显示：仅支持关联的私有附件</span>;
}

export function MarkdownView({ markdown, source, onPreviewAttachment }: MarkdownViewProps) {
  const components = useMemo<MarkdownComponents>(() => ({
    a: ({ node: _node, ...props }) => <MarkdownLink {...props} source={source} onPreviewAttachment={onPreviewAttachment} />,
    img: ({ node: _node, ...props }) => <MarkdownImage {...props} onPreviewAttachment={onPreviewAttachment} />,
    table: ({ node: _node, ...props }) => <MarkdownTable {...(props as ComponentProps<typeof MarkdownTable>)} pagination={false} size="small" />,
  }), [source, onPreviewAttachment]);

  return <Markdown className="markdown-view" components={components} text={markdown} />;
}

type MarkdownSourceFieldProps = {
  disabled?: boolean;
  field: string;
  label: string;
  markdown?: string;
  placeholder?: string;
  maxLength: number;
  rows: number;
  source?: MarkdownViewSource;
};

export function MarkdownSourceField({ disabled = false, field, label, markdown, placeholder, maxLength, rows, source }: MarkdownSourceFieldProps) {
  const [previewMarkdown, setPreviewMarkdown] = useState(markdown ?? "");
  useEffect(() => setPreviewMarkdown(markdown ?? ""), [markdown]);

  return <div className="markdown-source-field">
    <Form.TextArea
      disabled={disabled}
      extraText="以 Markdown 源码保存；预览不会执行脚本、HTML 或 JSX。"
      field={field}
      label={`${label}（Markdown）`}
      maxLength={maxLength}
      onChange={value => setPreviewMarkdown(String(value ?? ""))}
      placeholder={placeholder}
      rows={rows}
    />
    <section aria-label={`${label}预览`} className="markdown-source-field__preview">
      <header>预览</header>
      {previewMarkdown.trim() ? <MarkdownView markdown={previewMarkdown} source={source} /> : <p>输入 Markdown 后在这里预览。</p>}
    </section>
  </div>;
}
