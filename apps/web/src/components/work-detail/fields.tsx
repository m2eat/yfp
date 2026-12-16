import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button, DatePicker, Dropdown, Input, Modal, Select, Toast } from "@douyinfe/semi-ui";
import { IconChevronDown, IconChevronRight, IconEditStroked } from "@douyinfe/semi-icons";

import { MarkdownView, type MarkdownViewSource } from "@/components/markdown-view";
import { MarkdownEditorInput } from "@/components/markdown-editor-field";
import { MissingDutyFix } from "@/components/missing-duty-fix";
import { useWorkspace } from "@/components/workspace";
import { usePanelDraft } from "@/components/workspace-panel";
import { type IssueUpdateInput, type WorkItem, workApi } from "@/lib/work-api";

export type FieldChanges = Omit<IssueUpdateInput, "version">;
type Option = { value: string; label: ReactNode };

/**
 * Saves one field at a time against the version on screen. A refusal because the chosen person may not hold the role
 * offers the manager the one-click fix and a retry; anything else says what failed and reloads the item.
 */
export function useFieldSave(item: WorkItem, onSaved: (next: WorkItem) => void) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<{ error: unknown; changes: FieldChanges } | null>(null);
  const save = async (changes: FieldChanges): Promise<boolean> => {
    setSaving(true);
    try {
      onSaved(await workApi.updateIssue(item.id, { version: item.rowVersion, ...changes }, session.csrfToken));
      setRefused(null);
      return true;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "ASSIGNEE_NOT_ELIGIBLE") setRefused({ error, changes });
      else Toast.error(error instanceof Error ? error.message : "没有保存，请刷新后重试");
      void queryClient.invalidateQueries({ queryKey: ["issue", item.id] });
      return false;
    } finally {
      setSaving(false);
    }
  };
  const refusal = refused ? <Modal footer={null} onCancel={() => setRefused(null)} title="这个人还不能担任该角色" visible width="min(480px, calc(100vw - 32px))">
    <p className="work-detail-dialog__hint">{refused.error instanceof Error ? refused.error.message : "所选成员不能担任这个角色。"}</p>
    <MissingDutyFix error={refused.error} manager onFixed={() => void save(refused.changes)} projectId={item.projectId} />
  </Modal> : null;
  return { save, saving, refusal };
}

/**
 * One choice from a list, opened in place of the value as a menu; choosing saves, clicking elsewhere or Escape closes.
 * A filter box narrows long lists (people).
 */
export function SelectEditor({ value, options, onSave, onClose, filter = false, placeholder }: {
  value: string; options: Option[]; onSave: (value: string) => void; onClose: () => void; filter?: boolean; placeholder?: string;
}) {
  const [query, setQuery] = useState("");
  const text = (label: ReactNode) => typeof label === "string" ? label : "";
  const shown = query ? options.filter(option => text(option.label).toLocaleLowerCase().includes(query.toLocaleLowerCase())) : options;
  const current = options.find(option => option.value === value);
  const choose = (next: string) => { onClose(); if (next !== value) onSave(next); };
  return <Dropdown onClickOutSide={onClose} position="bottomLeft" trigger="custom" visible render={<div className="wd-choice" onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
    {filter ? <Input autoFocus className="wd-choice__search" onChange={setQuery} placeholder="搜索" size="small" value={query} /> : null}
    <Dropdown.Menu>
      {shown.length ? shown.map(option => <Dropdown.Item active={option.value === value} key={option.value || "none"} onClick={() => choose(option.value)}>{option.label}</Dropdown.Item>)
        : <Dropdown.Item disabled>没有匹配的选项</Dropdown.Item>}
    </Dropdown.Menu>
  </div>}>
    <span className="wd-choice__current">{current?.label ?? placeholder ?? "未指定"}</span>
  </Dropdown>;
}

/** Several choices; saved once the list closes, if they changed. */
export function MultiSelectEditor({ value, options, onSave, onClose, allowCreate = false, max }: {
  value: string[]; options: Option[]; onSave: (value: string[]) => void; onClose: () => void; allowCreate?: boolean; max?: number;
}) {
  const [draft, setDraft] = useState(value);
  return <Select allowCreate={allowCreate} autoFocus borderless className="wd-editor" defaultOpen filter max={max} multiple onChange={next => setDraft((next as string[]) ?? [])}
    onDropdownVisibleChange={visible => {
      if (visible) return;
      if (draft.length !== value.length || draft.some((entry, index) => entry !== value[index])) onSave(draft);
      onClose();
    }} optionList={options} size="small" style={{ width: "100%" }} value={draft} />;
}

function dateString(value: Date): string {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

export function DateEditor({ value, onSave, onClose }: { value: string | null; onSave: (value: string | null) => void; onClose: () => void }) {
  return <DatePicker autoFocus className="wd-editor" defaultOpen density="compact" onChange={next => { onSave(next instanceof Date ? dateString(next) : null); onClose(); }}
    onOpenChange={open => { if (!open) onClose(); }} showClear size="small" type="date" value={value ?? undefined} />;
}

/** Hours as a number; Enter or leaving saves, Escape cancels, empty clears it. */
export function HoursEditor({ value, onSave, onClose }: { value: number | null; onSave: (value: number | null) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(value === null ? "" : String(value));
  const commit = () => {
    const text = draft.trim();
    const hours = text === "" ? null : Number(text);
    if (hours !== null && (!Number.isFinite(hours) || hours <= 0)) { Toast.warning("工时须为大于 0 的数字，或留空"); return; }
    if (hours !== value) onSave(hours);
    onClose();
  };
  return <Input autoFocus borderless className="wd-editor" inputMode="decimal" onBlur={commit} onChange={setDraft}
    onKeyDown={event => { if (event.key === "Enter") commit(); if (event.key === "Escape") onClose(); }} placeholder="小时" size="small" suffix="小时" value={draft} />;
}

/**
 * A Markdown section — description or acceptance criteria — read as formatted text and edited in place by whoever may
 * edit the item. Images pasted while editing become the item's own attachments.
 */
const FOLD_HEIGHT = 360;

export function MarkdownSection({ title, value, empty, canEdit, maxLength, source, onSave, draftKey }: {
  title: string; value: string; empty: string; canEdit: boolean; maxLength: number; source: MarkdownViewSource;
  onSave: (value: string) => Promise<boolean>; draftKey: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const markClean = usePanelDraft(draftKey, draft !== null && draft !== value);
  const stop = () => { setDraft(null); markClean(); };
  const save = async () => {
    if (draft === null) return;
    if (draft.trim() === value.trim()) return stop();
    if (draft.length > maxLength) { Toast.warning(`${title}最多 ${maxLength} 字`); return; }
    setSaving(true);
    const done = await onSave(draft.trim());
    setSaving(false);
    if (done) stop();
  };
  // Long text (often with screenshots) folds to a readable height; the heading folds the whole section away.
  const [hidden, setHidden] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [tall, setTall] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const measure = () => setTall(body.scrollHeight > FOLD_HEIGHT + 80);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    for (const child of [...body.children]) observer.observe(child);
    return () => observer.disconnect();
  }, [value, hidden, draft]);
  const folded = tall && !expanded;
  return <section className={`wd-section${draft !== null ? " is-editing" : ""}${hidden ? " is-hidden" : ""}`} aria-label={title}>
    <h2 className="wd-section__title">
      <button aria-expanded={!hidden} className="wd-section__toggle" onClick={() => setHidden(value => !value)} title={hidden ? `展开${title}` : `收起${title}`} type="button">
        {hidden ? <IconChevronRight size="small" /> : <IconChevronDown size="small" />}{title}
      </button>
      {canEdit && draft === null && !hidden ? <button className="wd-section__edit" onClick={() => setDraft(value)} type="button"><IconEditStroked size="small" />编辑</button> : null}
    </h2>
    {hidden ? null : <>
    {draft !== null ? <>
      <MarkdownEditorInput editorLabel={title} maxLength={maxLength} onChange={setDraft} rows={6} uploadTarget={source} value={draft} />
      <div className="wd-section__actions">
        <Button disabled={saving} onClick={stop} size="small" theme="borderless">取消</Button>
        <Button loading={saving} onClick={() => void save()} size="small" theme="solid">保存</Button>
      </div>
    </> : value
      ? <>
        <div className={`wd-section__body${canEdit ? " is-editable" : ""}${folded ? " is-folded" : ""}`} onDoubleClick={canEdit ? () => setDraft(value) : undefined} ref={bodyRef} style={folded ? { maxHeight: FOLD_HEIGHT } : undefined}><MarkdownView markdown={value} source={source} /></div>
        {tall ? <button className="wd-section__fold" onClick={() => setExpanded(value => !value)} type="button">{expanded ? "收起" : "展开全文"}</button> : null}
      </>
      : canEdit ? <button className="wd-empty wd-empty--action" onClick={() => setDraft("")} type="button">{empty}，点击补充</button> : <p className="wd-empty">{empty}</p>}
    </>}
  </section>;
}
