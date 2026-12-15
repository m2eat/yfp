import { useRef, useState } from "react";
import { IconBold, IconCode, IconExpand, IconImage, IconItalic, IconLink, IconList, IconOrderedList, IconQuote } from "@douyinfe/semi-icons";
import { Button, Input, Modal, Popover, Spin, Toast, Tooltip, withField } from "@douyinfe/semi-ui";
import { markdownResourceUrl, type ResourceRef } from "@yfp/contracts";

import { LiveMarkdownEditor, type LiveMarkdownEditorHandle } from "@/components/live-markdown-editor";
import { useOptionalWorkspace } from "@/components/workspace";
import { collaborationApi } from "@/lib/collaboration-api";
import "@/components/markdown-editor-field.css";

const imageTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const imageAccept = ".png,.jpg,.jpeg,.gif,.webp";

type Format = Parameters<LiveMarkdownEditorHandle["format"]>[0];
const formats: Array<{ format: Format; label: string; icon: React.ReactNode }> = [
  { format: "bold", label: "加粗", icon: <IconBold /> },
  { format: "italic", label: "斜体", icon: <IconItalic /> },
  { format: "bulletList", label: "无序列表", icon: <IconList /> },
  { format: "orderedList", label: "有序列表", icon: <IconOrderedList /> },
  { format: "blockquote", label: "引用", icon: <IconQuote /> },
  { format: "codeBlock", label: "代码块", icon: <IconCode /> },
];

function LinkButton({ disabled, editor }: { disabled: boolean; editor: React.RefObject<LiveMarkdownEditorHandle | null> }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [invalid, setInvalid] = useState(false);
  const apply = () => {
    if (editor.current?.setLink(url.trim())) { setUrl(""); setInvalid(false); setOpen(false); } else setInvalid(true);
  };
  return <Popover
    content={<div className="markdown-editor-field__link">
      <Input aria-label="链接地址" autoFocus onChange={value => { setUrl(value); setInvalid(false); }} onEnterPress={apply} placeholder="https://" validateStatus={invalid ? "error" : "default"} value={url} />
      <Button onClick={apply} size="small" theme="solid">插入</Button>
    </div>}
    onClickOutSide={() => setOpen(false)}
    position="bottomLeft"
    trigger="custom"
    visible={open}
  >
    <span><Tooltip content="链接"><Button aria-label="链接" disabled={disabled} icon={<IconLink />} onClick={() => setOpen(value => !value)} onMouseDown={event => event.preventDefault()} size="small" theme="borderless" type="tertiary" /></Tooltip></span>
  </Popover>;
}

/**
 * Uploads pasted, dropped or chosen images as the resource's own private attachments and inserts each into the
 * editor once it passed the safety check. Without a target (a work item not created yet) nothing is uploaded.
 */
function useImageUpload(target: ResourceRef | undefined, editor: React.RefObject<LiveMarkdownEditorHandle | null>) {
  const csrfToken = useOptionalWorkspace()?.session.csrfToken;
  const [uploading, setUploading] = useState(0);
  const available = Boolean(target && csrfToken);
  const upload = async (files: File[]) => {
    if (!target || !csrfToken) {
      Toast.info("保存工作项后即可插入图片；也可以粘贴 HTTPS 图片地址的 Markdown。");
      return;
    }
    const images = files.filter(file => imageTypes.includes(file.type) || /\.(png|jpe?g|gif|webp)$/i.test(file.name));
    if (images.length < files.length) Toast.warning("这里只能插入 PNG、JPG、GIF 或 WebP 图片，其他文件请作为评论附件上传。");
    for (const file of images) {
      setUploading(count => count + 1);
      try {
        const started = await collaborationApi.startAttachment(target, csrfToken, { name: file.name || "image.png", size: file.size, mimeType: file.type || null, purpose: "content" });
        const uploaded = await collaborationApi.uploadAttachment(started.attachment.id, csrfToken, file);
        if (uploaded.attachment.state !== "ready") throw new Error(uploaded.attachment.failureReason ?? "图片未通过安全检查");
        editor.current?.insertImage(markdownResourceUrl({ owner: "collaboration", type: "attachment", contractVersion: 1, id: uploaded.attachment.id }), file.name.replace(/\.[^.]+$/, ""));
      } catch (error) {
        Toast.error(`${file.name || "图片"}上传失败：${error instanceof Error ? error.message : "请重试"}`);
      } finally {
        setUploading(count => count - 1);
      }
    }
  };
  return { available, uploading, upload };
}

function ImageButton({ disabled, uploads }: { disabled: boolean; uploads: ReturnType<typeof useImageUpload> }) {
  const input = useRef<HTMLInputElement>(null);
  const hint = uploads.available ? "插入图片（也可直接粘贴或拖入）" : "保存工作项后即可插入图片";
  return <>
    <Tooltip content={uploads.uploading > 0 ? `正在上传 ${uploads.uploading} 张图片` : hint}>
      <Button aria-label="插入图片" disabled={disabled || !uploads.available} icon={uploads.uploading > 0 ? <Spin size="small" /> : <IconImage />} onClick={() => input.current?.click()} onMouseDown={event => event.preventDefault()} size="small" theme="borderless" type="tertiary" />
    </Tooltip>
    <input accept={imageAccept} hidden multiple onChange={event => { const files = [...(event.target.files ?? [])]; event.target.value = ""; void uploads.upload(files); }} ref={input} type="file" />
  </>;
}

type PanelProps = {
  disabled: boolean;
  expanded?: boolean;
  label: string;
  maxLength: number;
  onChange: (markdown: string) => void;
  onExpand?: () => void;
  placeholder?: string;
  rows: number;
  /** The resource whose images these are; images can be inserted only when set. */
  uploadTarget?: ResourceRef;
  value: string;
};

/** Toolbar and rich editing surface over one Markdown value. */
function MarkdownEditorPanel({ disabled, expanded = false, label, maxLength, onChange, onExpand, placeholder, rows, uploadTarget, value }: PanelProps) {
  const editor = useRef<LiveMarkdownEditorHandle>(null);
  const uploads = useImageUpload(uploadTarget, editor);
  const [focused, setFocused] = useState(false);
  const over = value.length > maxLength;
  const minHeight = expanded ? "min(56dvh, 520px)" : `${Math.max(rows, 2) * 24 + 16}px`;
  return <div
    className={`markdown-editor-field${focused ? " is-focused" : ""}${disabled ? " is-disabled" : ""}${over ? " is-over" : ""}${expanded ? " is-expanded" : ""}`}
    onClick={event => { if (event.target === event.currentTarget) editor.current?.focus(); }}
    style={{ "--live-markdown-min-height": minHeight, "--live-markdown-max-height": expanded ? "min(64dvh, 640px)" : "min(360px, 40dvh)" } as React.CSSProperties}
  >
    <div className="markdown-editor-field__toolbar" role="toolbar" aria-label={`${label}格式`}>
      {formats.map(item => <Tooltip content={item.label} key={item.format}>
        <Button aria-label={item.label} disabled={disabled} icon={item.icon} onClick={() => editor.current?.format(item.format)} onMouseDown={event => event.preventDefault()} size="small" theme="borderless" type="tertiary" />
      </Tooltip>)}
      <LinkButton disabled={disabled} editor={editor} />
      <ImageButton disabled={disabled} uploads={uploads} />
      <span className="markdown-editor-field__spacer" />
      <span className={`markdown-editor-field__count${over ? " is-over" : ""}`}>{value.length} / {maxLength}</span>
      {onExpand ? <Tooltip content="展开编辑"><Button aria-label="展开编辑" disabled={disabled} icon={<IconExpand />} onClick={onExpand} size="small" theme="borderless" type="tertiary" /></Tooltip> : null}
    </div>
    <LiveMarkdownEditor
      className="markdown-editor-field__editor"
      disabled={disabled}
      label={label}
      markdown={value}
      onBlur={() => setFocused(false)}
      onChange={onChange}
      onFiles={disabled ? undefined : files => void uploads.upload(files)}
      onFocus={() => setFocused(true)}
      placeholder={placeholder}
      ref={editor}
    />
  </div>;
}

type InputProps = {
  disabled?: boolean;
  /** Names the editor and its dialog; the Form field's own `label` is consumed by the field. */
  editorLabel: string;
  maxLength: number;
  onChange?: (markdown: string) => void;
  placeholder?: string;
  rows?: number;
  uploadTarget?: ResourceRef;
  value?: string;
};

/**
 * What-you-see-is-what-you-get editing of a Markdown value; it is still stored as Markdown source. Opens a larger
 * dialog editing the same value for longer text.
 */
export function MarkdownEditorInput({ disabled = false, editorLabel: label, maxLength, onChange, placeholder, rows = 4, uploadTarget, value }: InputProps) {
  const [expanded, setExpanded] = useState(false);
  const markdown = value ?? "";
  const change = (next: string) => onChange?.(next);
  return <>
    <MarkdownEditorPanel disabled={disabled} label={label} maxLength={maxLength} onChange={change} onExpand={() => setExpanded(true)} placeholder={placeholder} rows={rows} uploadTarget={uploadTarget} value={markdown} />
    <Modal
      centered
      footer={<Button onClick={() => setExpanded(false)} theme="solid">完成</Button>}
      onCancel={() => setExpanded(false)}
      title={label}
      visible={expanded}
      width="min(960px, calc(100vw - 32px))"
    >
      {expanded ? <MarkdownEditorPanel disabled={disabled} expanded label={label} maxLength={maxLength} onChange={change} placeholder={placeholder} rows={rows} uploadTarget={uploadTarget} value={markdown} /> : null}
    </Modal>
  </>;
}

const MarkdownEditorFormField = withField(MarkdownEditorInput, { valueKey: "value", onKeyChangeFnName: "onChange" });

type FieldProps = {
  disabled?: boolean;
  extraText?: React.ReactNode;
  field: string;
  label: string;
  maxLength: number;
  placeholder?: string;
  rows?: number;
  uploadTarget?: ResourceRef;
};

/** A Form field holding Markdown, edited as formatted text. */
export function MarkdownEditorField({ disabled, extraText, field, label, maxLength, placeholder, rows, uploadTarget }: FieldProps) {
  return <MarkdownEditorFormField
    disabled={disabled}
    extraText={extraText}
    editorLabel={label}
    field={field}
    label={label}
    maxLength={maxLength}
    placeholder={placeholder}
    rows={rows}
    uploadTarget={uploadTarget}
    validate={(value: unknown) => String(value ?? "").length > maxLength ? `${label}最多 ${maxLength} 字，当前 ${String(value ?? "").length} 字。` : ""}
  />;
}
