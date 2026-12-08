import { useRef, useState } from "react";
import { IconBold, IconCode, IconExpand, IconItalic, IconLink, IconList, IconOrderedList, IconQuote } from "@douyinfe/semi-icons";
import { Button, Input, Modal, Popover, Tooltip, withField } from "@douyinfe/semi-ui";

import { LiveMarkdownEditor, type LiveMarkdownEditorHandle } from "@/components/live-markdown-editor";
import "@/components/markdown-editor-field.css";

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

type PanelProps = {
  disabled: boolean;
  expanded?: boolean;
  label: string;
  maxLength: number;
  onChange: (markdown: string) => void;
  onExpand?: () => void;
  placeholder?: string;
  rows: number;
  value: string;
};

/** Toolbar and rich editing surface over one Markdown value. */
function MarkdownEditorPanel({ disabled, expanded = false, label, maxLength, onChange, onExpand, placeholder, rows, value }: PanelProps) {
  const editor = useRef<LiveMarkdownEditorHandle>(null);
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
  value?: string;
};

/**
 * What-you-see-is-what-you-get editing of a Markdown value; it is still stored as Markdown source. Opens a larger
 * dialog editing the same value for longer text.
 */
export function MarkdownEditorInput({ disabled = false, editorLabel: label, maxLength, onChange, placeholder, rows = 4, value }: InputProps) {
  const [expanded, setExpanded] = useState(false);
  const markdown = value ?? "";
  const change = (next: string) => onChange?.(next);
  return <>
    <MarkdownEditorPanel disabled={disabled} label={label} maxLength={maxLength} onChange={change} onExpand={() => setExpanded(true)} placeholder={placeholder} rows={rows} value={markdown} />
    <Modal
      centered
      footer={<Button onClick={() => setExpanded(false)} theme="solid">完成</Button>}
      onCancel={() => setExpanded(false)}
      title={label}
      visible={expanded}
      width="min(960px, calc(100vw - 32px))"
    >
      {expanded ? <MarkdownEditorPanel disabled={disabled} expanded label={label} maxLength={maxLength} onChange={change} placeholder={placeholder} rows={rows} value={markdown} /> : null}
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
};

/** A Form field holding Markdown, edited as formatted text. */
export function MarkdownEditorField({ disabled, extraText, field, label, maxLength, placeholder, rows }: FieldProps) {
  return <MarkdownEditorFormField
    disabled={disabled}
    extraText={extraText}
    editorLabel={label}
    field={field}
    label={label}
    maxLength={maxLength}
    placeholder={placeholder}
    rows={rows}
    validate={(value: unknown) => String(value ?? "").length > maxLength ? `${label}最多 ${maxLength} 字，当前 ${String(value ?? "").length} 字。` : ""}
  />;
}
