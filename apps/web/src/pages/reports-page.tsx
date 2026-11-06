import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Banner,
  Button,
  Card,
  Checkbox,
  Collapse,
  DatePicker,
  Form,
  Input,
  Modal,
  Pagination,
  Select,
  SideSheet,
  Tag,
  Toast,
  Typography,
} from "@douyinfe/semi-ui";
import { IconEditStroked, IconRefresh } from "@douyinfe/semi-icons";
import type {
  AmendReportInput,
  ReportCalendarCell,
  ReportCalendarView,
  ReportContent,
  ReportContextView,
  ReportDetailView,
  ReportKind,
  ReportListItem,
  ReportNudgeInput,
  ReportPerson,
  ReportPolicyRules,
  ReportReferenceInput,
  ReportRevisionView,
  ReportSections,
  ReportSettingsInput,
  ReportSettingsView,
  TeamReportRow,
  UpdateReportInput,
} from "@yfp/contracts";

import { moduleEpoch, useWorkspace } from "@/components/workspace";
import { usePanelDraft } from "@/components/workspace-panel";
import { EmptyPanel, ErrorPanel, LoadingPanel, PageHeader } from "@/components/states";
import { api, isApiClientError } from "@/lib/api";
import { formatDate, formatDateTime } from "@/lib/format";
import { reportApi as reportsApi } from "@/lib/report-api";
import { workApi } from "@/lib/work-api";
import "@/pages/reports-page.css";

const pageSize = 12;
const modalWidth = "min(600px, calc(100vw - 32px))";
const detailWidth = "min(820px, 100vw)";
const sectionKeys = ["progress", "outcomes", "blockers", "next", "changes"] as const;
const weekdays = [
  { value: 1, label: "周一" }, { value: 2, label: "周二" }, { value: 3, label: "周三" },
  { value: 4, label: "周四" }, { value: 5, label: "周五" }, { value: 6, label: "周六" }, { value: 7, label: "周日" },
] as const;

type ReportMode = "mine" | "team";
type ReportSectionKey = (typeof sectionKeys)[number];
type ReasonAction = { kind: "amend" | "withdraw"; reportsEpoch: number; workAuthorizationEpoch: number } | null;
type DraftEditorState = {
  contentHash: string;
  formEpoch: number;
  projectIds: string[];
  references: ReportReferenceInput[];
  reportsEpoch: number;
  sections: ReportSections;
  version: number;
  workAuthorizationEpoch: number;
};
type SettingsDraft = ReportSettingsInput & { reportsEpoch: number };

const sectionLabels: Record<ReportSectionKey, { daily: string; weekly: string; monthly: string; placeholder: string }> = {
  progress: { daily: "今日推进", weekly: "本周目标与进展", monthly: "阶段目标与进展", placeholder: "说明目标、已推进的工作和当前状态。" },
  outcomes: { daily: "今日产出", weekly: "关键交付与结果", monthly: "关键交付与里程碑", placeholder: "说明可核对的产出、结果或决定。" },
  blockers: { daily: "阻塞与需要协助", weekly: "阻塞与需要协助", monthly: "持续风险与协作诉求", placeholder: "没有阻塞可留空。" },
  next: { daily: "下一步", weekly: "下周计划", monthly: "下月计划", placeholder: "说明下一步、承诺或需要继续跟进的事项。" },
  changes: { daily: "变更与风险", weekly: "目标偏差与原因", monthly: "偏差与改进结果", placeholder: "记录差异、原因以及已采取的改进。" },
};

function normalizeSections(value: Partial<ReportSections>): ReportSections {
  return {
    progress: String(value.progress ?? ""),
    outcomes: String(value.outcomes ?? ""),
    blockers: String(value.blockers ?? ""),
    next: String(value.next ?? ""),
    changes: String(value.changes ?? ""),
  };
}

function cloneEditor(editor: DraftEditorState): DraftEditorState {
  return {
    ...editor,
    projectIds: [...editor.projectIds],
    references: editor.references.map(reference => ({ ...reference })),
    sections: { ...editor.sections },
  };
}

function editorFromDetail(detail: ReportDetailView, epoch: number, reportsEpoch: number, workAuthorizationEpoch: number): DraftEditorState | null {
  if (!detail.draft) return null;
  return {
    contentHash: detail.draft.contentHash,
    formEpoch: epoch,
    projectIds: [...detail.draft.projectIds],
    references: detail.draft.references.map(({ id, kind, title, url, issueId }) => ({ id, kind, title, url, issueId })),
    reportsEpoch,
    sections: { ...detail.draft.sections },
    version: detail.rowVersion,
    workAuthorizationEpoch,
  };
}

function editorInput(editor: DraftEditorState): UpdateReportInput {
  return {
    version: editor.version,
    projectIds: [...editor.projectIds],
    references: editor.references.map(reference => ({ ...reference })),
    sections: normalizeSections(editor.sections),
  };
}

function sameEditor(left: DraftEditorState, right: DraftEditorState): boolean {
  return JSON.stringify(editorInput(left)) === JSON.stringify(editorInput(right));
}

function dateForTimezone(timezone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { day: "2-digit", month: "2-digit", timeZone: timezone, year: "numeric" }).formatToParts(new Date());
    const read = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value ?? "";
    return `${read("year")}-${read("month")}-${read("day")}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function tomorrow(timezone: string): string {
  const date = new Date(`${dateForTimezone(timezone)}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function selectedDate(value: unknown): string | null {
  if (typeof value === "string") return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
  if (Array.isArray(value)) return selectedDate(value[0]);
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  }
  return null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : typeof value === "string" ? [value] : [];
}

function kindLabel(kind: ReportKind): string {
  return kind === "daily" ? "日报" : kind === "weekly" ? "周报" : "月报";
}

const reportStatusLabels: Record<ReportListItem["status"], string> = {
  draft: "草稿",
  submitted: "已提交",
  withdrawn: "已撤回",
};
const calendarStatusLabels: Record<ReportCalendarCell["status"], string> = {
  submitted: "已提交",
  draft: "草稿",
  overdue: "已逾期",
  pending: "待提交",
  not_required: "无需提交",
};
const calendarStatusColors: Record<ReportCalendarCell["status"], "blue" | "green" | "grey" | "orange" | "red"> = {
  submitted: "green",
  draft: "blue",
  overdue: "red",
  pending: "orange",
  not_required: "grey",
};

function reportTitle(report: Pick<ReportListItem, "authorName" | "kind" | "periodEnd" | "periodStart">): string {
  const end = new Date(`${report.periodEnd}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() - 1);
  const range = report.kind === "daily" ? formatDate(report.periodStart) : `${formatDate(report.periodStart)} 至 ${formatDate(end.toISOString().slice(0, 10))}`;
  return `${report.authorName} · ${kindLabel(report.kind)} · ${range}`;
}

function PeriodLabel({ period, showTimezone = true }: { period: Pick<ReportListItem, "kind" | "periodEnd" | "periodStart" | "timezone">; showTimezone?: boolean }) {
  const end = new Date(`${period.periodEnd}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() - 1);
  return <span>{period.kind === "daily" ? formatDate(period.periodStart) : `${formatDate(period.periodStart)} 至 ${formatDate(end.toISOString().slice(0, 10))}`}{showTimezone ? ` · ${period.timezone}` : ""}</span>;
}

function ReportStatus({ report }: { report: Pick<ReportListItem, "currentRevision" | "hasDraft" | "late" | "legacy" | "status"> }) {
  return <span className="report-badges">
    <Tag color={report.status === "submitted" ? "green" : report.status === "withdrawn" ? "red" : "grey"} size="small">{reportStatusLabels[report.status]}</Tag>
    {report.status !== "draft" ? <Tag color="blue" size="small">版本 {report.currentRevision}</Tag> : null}
    {report.late ? <Tag color="orange" size="small">迟交</Tag> : null}
    {report.hasDraft && report.status === "submitted" ? <Tag color="violet" size="small">有修订草稿</Tag> : null}
    {report.legacy ? <Tag color="grey" size="small">历史只读</Tag> : null}
  </span>;
}

function ContentView({ content, compact = false, kind }: { content: ReportContent; compact?: boolean; kind: ReportKind }) {
  const filledSections = sectionKeys.filter(key => content.sections[key].trim());
  const references = content.references.filter(reference => reference.available !== false);
  const sourcesPruned = references.length !== content.references.length;
  return <div className={compact ? "report-content report-content--compact" : "report-content"}>
    {filledSections.length ? <div className="report-section-grid">{filledSections.map(key => <section className="report-section" key={key}><h4>{sectionLabels[key][kind]}</h4><p>{content.sections[key]}</p></section>)}</div> : <p className="report-muted">此报告未填写文字部分。</p>}
    {references.length ? <section className="report-facts"><h4>关联任务与成果</h4><ReferenceList references={references} /></section> : null}
    {sourcesPruned ? <p className="report-muted">部分来源已不再对当前读者可用，因此没有显示其标题或来源卡片；报告正文保持原样。</p> : null}
    {content.notes.length ? <div className="report-notes">{content.notes.map(note => <p key={note}>{note}</p>)}</div> : null}
  </div>;
}

function ReferenceList({ references }: { references: Array<ReportReferenceInput & { available?: boolean; summary?: string | null }> }) {
  return <div className="report-reference-list">{references.map(reference => <article className="report-reference" key={reference.id}>
    <div><Tag color={reference.kind === "task" ? "blue" : "grey"} size="small">{reference.kind === "task" ? "任务" : reference.kind === "attachment" ? "附件链接" : "成果链接"}</Tag><strong>{reference.title}</strong></div>
    {reference.url ? <><a href={reference.url} rel="noreferrer" target="_blank">打开链接</a><span className="report-muted">外部链接未验证，访问仍需来源授权</span></> : null}
    {reference.summary ? <p>{reference.summary}</p> : null}
  </article>)}</div>;
}

function MineList({ items, onOpen }: { items: ReportListItem[]; onOpen: (id: string) => void }) {
  return <div className="report-list" aria-label="历史报告列表">{items.map(item => <article className="report-list-item" key={item.id}>
    <div className="report-list-item__body">
      <Button className="report-list-item__open" onClick={() => onOpen(item.id)} theme="borderless">
        <span className="report-list-item__title"><PeriodLabel period={item} showTimezone={false} /></span>
        <span className="report-list-item__scope">{item.projects.length ? item.projects.map(project => project.name).join("、") : kindLabel(item.kind)}</span>
      </Button>
      <ReportStatus report={item} />
      <span className="report-list-item__updated">更新于 {formatDateTime(item.updatedAt)}</span>
    </div>
  </article>)}</div>;
}

function CalendarGrid({ calendar, date, personal = false, onSelect }: { calendar: ReportCalendarView; date: string; personal?: boolean; onSelect: (date: string) => void }) {
  const title = calendar.kind === "daily" ? "近 30 天" : calendar.kind === "weekly" ? "近 12 周" : `${date.slice(0, 4)} 年`;
  return <section className={`report-calendar${personal ? " report-calendar--personal" : ""}`} aria-label="填报日历">
    <div className="report-calendar__heading"><h2>填报日历</h2><span>{title}</span></div>
    <div className={`report-calendar__grid report-calendar__grid--${calendar.kind}`}>
      {calendar.cells.map(cell => {
        const active = date >= cell.periodStart && date < cell.periodEnd;
        const description = `${formatDate(cell.periodStart)} ${calendarStatusLabels[cell.status]}${cell.required ? `，${cell.submitted}/${cell.required} 已提交` : ""}${cell.overdue ? `，${cell.overdue} 人逾期` : ""}`;
        return <Button
          aria-label={description}
          aria-pressed={active}
          className={`report-calendar__cell report-calendar__cell--${cell.status}`}
          key={`${cell.kind}:${cell.periodStart}`}
          onClick={() => onSelect(cell.periodStart)}
          style={cell.overdue ? { backgroundColor: `color-mix(in srgb, var(--semi-color-danger) ${Math.round(8 + cell.overdue / Math.max(1, cell.required) * 22)}%, var(--semi-color-bg-1))` } : undefined}
          theme="borderless"
          title={description}
        >
          <span className="report-calendar__date">{cell.kind === "daily" ? `${Number(cell.periodStart.slice(5, 7))}/${Number(cell.periodStart.slice(8, 10))}` : cell.kind === "weekly" ? `${cell.periodStart.slice(5)} 周` : `${Number(cell.periodStart.slice(5, 7))} 月`}</span>
          {!personal && cell.required ? <span className="report-calendar__count">{cell.submitted}/{cell.required}</span> : <i className={`report-status-dot report-status-dot--${cell.status}`} aria-hidden="true" />}
        </Button>;
      })}
    </div>
    <div className="report-calendar__legend">{(["submitted", "draft", "pending", "overdue", "not_required"] as const).map(status =>
      <span key={status}><i className={`report-status-dot report-status-dot--${status}`} aria-hidden="true" />{calendarStatusLabels[status]}</span>
    )}</div>
  </section>;
}

function ReferenceEditor({ disabled, references, taskCandidates, taskLoading, workReferencesAvailable, onChange }: {
  disabled: boolean;
  references: ReportReferenceInput[];
  taskCandidates: Array<{ id: string; title: string }>;
  taskLoading: boolean;
  workReferencesAvailable: boolean;
  onChange: (references: ReportReferenceInput[]) => void;
}) {
  const selectedTaskIds = new Set(references.filter(reference => reference.kind === "task").map(reference => reference.issueId));
  const availableTasks = taskCandidates.filter(candidate => !selectedTaskIds.has(candidate.id));

  return <section className="report-reference-editor" aria-labelledby="report-references-title">
    <div className="report-reference-editor__heading">
      <div><h3 id="report-references-title">关联任务与成果（可选）</h3><p>{workReferencesAvailable ? "任务引用保存当前可访问的快照，只有显式刷新或新建修订才更新来源；成果、设计、原型、文档和附件使用已有 HTTP(S) 分享链接，不会上传文件。" : "当前部署没有 Work 证据覆盖，不能添加或刷新任务引用；仍可使用已有 HTTP(S) 成果链接，不会上传文件。"} 外部链接未验证，不能据此认定成果已完成或验收。</p></div>
      <div className="report-reference-editor__actions">
        {workReferencesAvailable ? <Select aria-label="添加任务引用" disabled={disabled || taskLoading || availableTasks.length === 0} filter loading={taskLoading} onChange={value => {
          if (typeof value !== "string") return;
          const candidate = taskCandidates.find(item => item.id === value);
          if (!candidate) return;
          onChange([...references, { id: crypto.randomUUID(), kind: "task", title: candidate.title, url: null, issueId: candidate.id }]);
        }} optionList={availableTasks.map(candidate => ({ label: `${candidate.title} · ${candidate.id.slice(0, 8)}`, value: candidate.id }))} placeholder={taskLoading ? "加载任务中" : taskCandidates.length ? "选择任务" : "没有可关联任务"} value={undefined} /> : null}
        <Button disabled={disabled} onClick={() => onChange([...references, { id: crypto.randomUUID(), kind: "link", title: "", url: "", issueId: null }])} theme="outline">添加成果链接</Button>
      </div>
    </div>
    {references.length === 0 ? <p className="report-muted">未关联任务或成果。你仍可保存并提交报告。</p> : <div className="report-reference-editor__rows">{references.map((reference, index) => <article className="report-reference-editor__row" key={reference.id}>
      {reference.kind === "task" ? <div><Tag color="blue" size="small">任务</Tag><strong>{reference.title}</strong></div> : <><Select aria-label="成果类型" disabled={disabled} onChange={value => {
        if (value !== "commit" && value !== "design" && value !== "prototype" && value !== "document" && value !== "link" && value !== "attachment") return;
        onChange(references.map((item, current) => current === index ? { ...item, kind: value } : item));
      }} optionList={[{ value: "commit", label: "提交" }, { value: "design", label: "设计" }, { value: "prototype", label: "原型" }, { value: "document", label: "文档" }, { value: "link", label: "链接" }, { value: "attachment", label: "附件链接" }]} value={reference.kind} /><Input aria-label="成果标题" disabled={disabled} maxLength={300} onChange={value => onChange(references.map((item, current) => current === index ? { ...item, title: value } : item))} placeholder="成果标题" value={reference.title} /><Input aria-label="成果链接" disabled={disabled} maxLength={2048} onChange={value => onChange(references.map((item, current) => current === index ? { ...item, url: value } : item))} placeholder="https://…" value={reference.url ?? ""} /></>}
      <Button disabled={disabled} onClick={() => onChange(references.filter((_, current) => current !== index))} size="small" theme="borderless" type="danger">移除</Button>
    </article>)}</div>}
  </section>;
}

function DraftEditor({ detail, editor, saved, context, conflict, error, stale, onChange, onDiscard, onRefresh, onReload, onSave, onSubmit, saving, refreshing, discarding, submitting }: {
  detail: ReportDetailView;
  editor: DraftEditorState;
  saved: DraftEditorState;
  context?: ReportContextView;
  conflict: boolean;
  error: string | null;
  stale: boolean;
  onChange: (editor: DraftEditorState) => void;
  onDiscard: () => void;
  onRefresh: () => void;
  onReload: () => void;
  onSave: () => void;
  onSubmit: () => void;
  saving: boolean;
  refreshing: boolean;
  discarding: boolean;
  submitting: boolean;
}) {
  const { workContextState } = useWorkspace();
  const reportsEnabled = context?.enabled === true;
  const workReferencesAvailable = context?.workReferencesAvailable === true;
  const dirty = !sameEditor(editor, saved);
  const disabled = stale || !reportsEnabled || !detail.canEdit || detail.legacy || saving || refreshing || discarding || submitting;
  const projectOptions = workReferencesAvailable ? context?.projects.map(project => ({ label: project.name, value: project.id })) ?? [] : [];
  const viewerNames = detail.viewers.map(person => person.name);
  const personalTasks = useQuery({
    queryKey: ["reports", "task-candidates"],
    queryFn: () => workApi.personalWork({ focus: "all", page: 1, pageSize: 100, relation: "all", sort: "updated" }),
    enabled: !stale && reportsEnabled && workReferencesAvailable && detail.canEdit && !detail.legacy && workContextState === "ready",
  });
  const taskCandidateById = new Map<string, { id: string; title: string }>();
  if (workReferencesAvailable) {
    detail.candidates.filter(candidate => candidate.kind === "task" && candidate.issueId).forEach(candidate => taskCandidateById.set(candidate.issueId!, { id: candidate.issueId!, title: candidate.title }));
    (personalTasks.data?.items ?? []).forEach(item => taskCandidateById.set(item.id, { id: item.id, title: item.title }));
  }
  const taskCandidates = [...taskCandidateById.values()];
  return <div className="report-editor">
    <Banner closeIcon={null} description={detail.draft?.reason ? `这是私有修订草稿，修订原因：${detail.draft.reason}。已提交版本保持不变，直至再次提交。` : "草稿仅本人可见。项目和引用都是可选上下文，不会改变任务或项目权限。"} fullMode={false} title={detail.draft?.reason ? "修订草稿" : "个人报告草稿"} type="info" />
    {!reportsEnabled ? <Banner closeIcon={null} description={context ? "工作报告已停用。当前本地输入没有提交，重新启用后也不会自动保存、提交或重放。" : "正在确认工作报告是否可编辑。当前本地输入不会提交，直到服务端状态确认可用。"} fullMode={false} title="报告编辑已停止" type="warning" /> : null}
    {stale ? <Banner closeIcon={null} description={<span>报告能力或 Work 访问范围已在这份表单载入后变更。当前本地输入仍保留且不会提交；选择重新载入会明确放弃本地输入并采用服务器当前版本。<Button onClick={onReload} size="small" theme="borderless">放弃本地输入并重新载入</Button></span>} fullMode={false} title="编辑版本已过期" type="warning" /> : null}
    {detail.legacy ? <Banner closeIcon={null} description="历史报告保留原始内容和哈希，只能查看，不能改写或重新提交。" fullMode={false} title="历史记录为只读" type="warning" /> : null}
    {!detail.canEdit && reportsEnabled ? <Banner closeIcon={null} description="当前权限或状态已变化，不能继续保存或提交；本地输入仍保留在当前页面。" fullMode={false} title="当前不可编辑" type="warning" /> : null}
    {conflict ? <Banner closeIcon={null} description={<span>服务器中的草稿已经变化。你的本地输入未被丢弃；重新载入会明确改用服务器版本。<Button onClick={onReload} size="small" theme="borderless">重新载入</Button></span>} fullMode={false} title="保存版本冲突" type="warning" /> : null}
    {error ? <Banner closeIcon={null} description={error} fullMode={false} title="操作未完成，本地输入已保留" type="danger" /> : null}
    {workReferencesAvailable ? <section className="report-project-context"><label htmlFor="report-project-context">关联项目（可选）</label><Select aria-label="关联项目" disabled={disabled} filter id="report-project-context" maxTagCount={3} multiple onChange={value => onChange({ ...editor, projectIds: stringList(value) })} optionList={projectOptions} placeholder={projectOptions.length ? "选择参与的项目" : "当前没有可选项目"} value={editor.projectIds} /><p>可选择多个项目，报告正文始终只有一份，不会按项目拆分或分别共享。</p></section> : <Banner closeIcon={null} description="当前部署未提供 Work，报告正文仍可编辑，但不会显示项目选择器或任务候选项。" fullMode={false} title="没有 Work 证据覆盖" type="info" />}
    <Form<ReportSections> className="report-editor__form" initValues={editor.sections} key={editor.formEpoch} onValueChange={values => onChange({ ...editor, sections: normalizeSections(values) })}>{sectionKeys.map(key => <Form.TextArea allowEmptyString disabled={disabled} field={key} key={key} label={sectionLabels[key][detail.kind]} maxLength={6000} placeholder={sectionLabels[key].placeholder} rows={key === "blockers" ? 4 : 5} />)}</Form>
    {workReferencesAvailable && workContextState === "error" ? <Banner closeIcon={null} description="工作区访问范围暂时不可用；报告本身不受影响，但不能加载新的任务引用。" fullMode={false} title="任务候选暂不可用" type="warning" /> : workReferencesAvailable && personalTasks.isError ? <Banner closeIcon={null} description={personalTasks.error instanceof Error ? personalTasks.error.message : "无法加载可关联任务。"} fullMode={false} title="任务候选暂不可用" type="warning" /> : null}
    <ReferenceEditor disabled={disabled} onChange={references => onChange({ ...editor, references })} references={editor.references} taskCandidates={taskCandidates} taskLoading={workReferencesAvailable && (workContextState === "loading" || personalTasks.isPending)} workReferencesAvailable={workReferencesAvailable} />
    <div className="report-editor__actions"><Button disabled={disabled || stale || !dirty} loading={saving} onClick={onSave} type="primary">保存草稿</Button><Button disabled={disabled || stale || dirty || !workReferencesAvailable} loading={refreshing} onClick={onRefresh} theme="outline">刷新任务引用</Button><Button disabled={disabled || stale || dirty} loading={submitting} onClick={onSubmit} theme="outline">提交报告</Button><Button disabled={disabled || stale} loading={discarding} onClick={onDiscard} theme="borderless" type="danger">{detail.currentRevision === 0 ? "放弃草稿" : "放弃本次修订"}</Button><span className="report-editor__hint">{dirty ? "请先保存，再提交或刷新引用。" : viewerNames.length ? `提交后可由报告管理员查看：${viewerNames.join("、")}。` : "当前没有配置可查看此报告的报告管理员；提交后仍保留给本人。"}</span></div>
  </div>;
}

function ReportHistory({ kind, revisions }: { kind: ReportKind; revisions: ReportRevisionView[] }) {
  if (revisions.length === 0) return null;
  return <Collapse className="report-history"><Collapse.Panel header={`版本历史（${revisions.length}）`} itemKey="history"><div className="report-history__list">{revisions.map(revision => <article className="report-history__item" key={revision.revision}><div className="report-history__heading"><strong>版本 {revision.revision}</strong><span>{formatDateTime(revision.submittedAt)}</span>{revision.late ? <Tag color="orange" size="small">迟交</Tag> : null}</div>{revision.reason ? <p className="report-history__reason">修订原因：{revision.reason}</p> : null}<ContentView compact content={revision} kind={kind} /></article>)}</div></Collapse.Panel></Collapse>;
}

function ReportDetailPanel({ context, reportId, onClose }: { context?: ReportContextView; reportId: string; onClose: () => void }) {
  const { refreshSession, session, workAuthorizationEpoch } = useWorkspace();
  const queryClient = useQueryClient();
  const detailQuery = useQuery({ queryKey: ["reports", "detail", reportId], queryFn: () => reportsApi.report(reportId) });
  const [editor, setEditor] = useState<DraftEditorState | null>(null);
  const [saved, setSaved] = useState<DraftEditorState | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [epochRejected, setEpochRejected] = useState(false);
  const [reasonAction, setReasonAction] = useState<ReasonAction>(null);
  const [reasonText, setReasonText] = useState("");
  const [closeRequested, setCloseRequested] = useState(false);
  const initializedId = useRef<string | null>(null);
  const epoch = useRef(0);
  const reportsEpoch = moduleEpoch(session, "reports");
  const dirty = Boolean(reasonText.trim() || editor && saved && !sameEditor(editor, saved));
  const reportsEnabled = context?.enabled === true;
  const editorStale = Boolean(editor && (epochRejected || editor.reportsEpoch !== reportsEpoch || editor.workAuthorizationEpoch !== workAuthorizationEpoch));
  const reasonActionStale = Boolean(reasonAction && (epochRejected || reasonAction.reportsEpoch !== reportsEpoch));
  const clearUnsaved = usePanelDraft(`report:${reportId}`, dirty);

  function adopt(detail: ReportDetailView, capturedReportsEpoch = reportsEpoch, capturedWorkAuthorizationEpoch = workAuthorizationEpoch) {
    const next = editorFromDetail(detail, ++epoch.current, capturedReportsEpoch, capturedWorkAuthorizationEpoch);
    setEditor(next);
    setSaved(next ? cloneEditor(next) : null);
    setConflict(false);
    setEpochRejected(false);
    setOperationError(null);
  }

  useEffect(() => {
    if (!detailQuery.data || initializedId.current === detailQuery.data.id) return;
    initializedId.current = detailQuery.data.id;
    adopt(detailQuery.data);
  }, [detailQuery.data]);

  const saveDraft = useMutation({ mutationFn: ({ input, reportsEpoch: expectedReportsEpoch }: { input: UpdateReportInput; reportsEpoch: number }) => reportsApi.updateDraft(reportId, input, session.csrfToken, expectedReportsEpoch) });
  const refresh = useMutation({ mutationFn: ({ reportsEpoch: expectedReportsEpoch, version }: { reportsEpoch: number; version: number }) => reportsApi.refreshEvidence(reportId, version, session.csrfToken, expectedReportsEpoch) });
  const discard = useMutation({ mutationFn: ({ reportsEpoch: expectedReportsEpoch, version }: { reportsEpoch: number; version: number }) => reportsApi.discard(reportId, version, session.csrfToken, expectedReportsEpoch) });
  const submit = useMutation({ mutationFn: ({ input, reportsEpoch: expectedReportsEpoch }: { input: { contentHash: string; version: number }; reportsEpoch: number }) => reportsApi.confirm(reportId, { ...input, confirmed: true }, session.csrfToken, expectedReportsEpoch) });
  const amend = useMutation({ mutationFn: ({ input, reportsEpoch: expectedReportsEpoch }: { input: AmendReportInput; reportsEpoch: number }) => reportsApi.amend(reportId, input, session.csrfToken, expectedReportsEpoch) });
  const withdraw = useMutation({ mutationFn: ({ input, reportsEpoch: expectedReportsEpoch }: { input: AmendReportInput; reportsEpoch: number }) => reportsApi.withdraw(reportId, input, session.csrfToken, expectedReportsEpoch) });

  function recordFailure(error: unknown, fallback: string) {
    setOperationError(error instanceof Error ? error.message : fallback);
    if (isApiClientError(error) && error.code === "MODULE_EPOCH_CHANGED") {
      setEpochRejected(true);
      void refreshSession();
      void queryClient.invalidateQueries({ queryKey: ["reports", "context"] });
    }
    if (isApiClientError(error) && (error.code === "REPORT_VERSION_CONFLICT" || error.code === "REPORT_CONFIRMATION_STALE")) setConflict(true);
  }

  function accept(next: ReportDetailView, message?: string, source?: Pick<DraftEditorState, "reportsEpoch" | "workAuthorizationEpoch">) {
    queryClient.setQueryData(["reports", "detail", reportId], next);
    adopt(next, source?.reportsEpoch ?? reportsEpoch, source?.workAuthorizationEpoch ?? workAuthorizationEpoch);
    void queryClient.invalidateQueries({ queryKey: ["reports", "mine"] });
    void queryClient.invalidateQueries({ queryKey: ["reports", "team"] });
    void queryClient.invalidateQueries({ queryKey: ["reports", "calendar"] });
    if (message) Toast.success(message);
  }

  if (detailQuery.isPending) return <SideSheet visible placement="right" width={detailWidth} onCancel={onClose} title="报告详情"><div className="report-sheet"><LoadingPanel rows={8} /></div></SideSheet>;
  if (detailQuery.isError) return <SideSheet visible placement="right" width={detailWidth} onCancel={onClose} title="报告详情"><div className="report-sheet"><ErrorPanel error={detailQuery.error} onRetry={() => void detailQuery.refetch()} title="无法加载报告详情" /></div></SideSheet>;
  const detail = detailQuery.data;
  if (!detail) return null;
  const currentRevision = detail.revisions.find(revision => revision.revision === detail.currentRevision) ?? detail.revisions[0] ?? null;
  const isAuthor = detail.authorId === session.person.id;

  function save() {
    if (!reportsEnabled) {
      setOperationError("工作报告已停用；本地输入未提交，也不会自动重放。");
      return;
    }
    if (!editor || editorStale) {
      setOperationError("这份表单来自已变更的报告能力版本；本地输入仍保留，请明确重新载入后再保存。");
      return;
    }
    setOperationError(null);
    setConflict(false);
    saveDraft.mutate({ input: editorInput(editor), reportsEpoch: editor.reportsEpoch }, { onSuccess: next => accept(next, "草稿已保存。", editor), onError: error => recordFailure(error, "无法保存草稿。") });
  }

  function refreshReferences() {
    if (!reportsEnabled) {
      setOperationError("工作报告已停用；不能刷新任务引用。");
      return;
    }
    if (!editor || editorStale || dirty) return;
    refresh.mutate({ reportsEpoch: editor.reportsEpoch, version: editor.version }, { onSuccess: next => accept(next, "任务引用已按当前权限刷新。", editor), onError: error => recordFailure(error, "无法刷新任务引用。") });
  }

  function submitReport() {
    if (!reportsEnabled) {
      setOperationError("工作报告已停用；本地输入未提交，也不会自动重放。");
      return;
    }
    if (!editor || editorStale || dirty) return;
    setOperationError(null);
    submit.mutate({ input: { contentHash: editor.contentHash, version: editor.version }, reportsEpoch: editor.reportsEpoch }, { onSuccess: next => accept(next, "报告已提交。", editor), onError: error => recordFailure(error, "无法提交报告。") });
  }

  function discardDraft() {
    if (!reportsEnabled) {
      setOperationError("工作报告已停用；不能删除服务器草稿。");
      return;
    }
    if (!editor || editorStale) {
      setOperationError("这份表单来自已变更的报告能力版本；本地输入仍保留，请明确重新载入后再删除服务器草稿。");
      return;
    }
    discard.mutate({ reportsEpoch: editor.reportsEpoch, version: editor.version }, { onSuccess: () => { clearUnsaved(); void queryClient.invalidateQueries({ queryKey: ["reports"] }); onClose(); Toast.success("草稿已放弃。"); }, onError: error => recordFailure(error, "无法放弃草稿。") });
  }

  function submitReason() {
    if (!reportsEnabled) {
      setOperationError("工作报告已停用；不能创建修订或撤回报告。");
      return;
    }
    const reason = reasonText.trim();
    const action = reasonAction;
    if (!reason || !action || reasonActionStale) {
      if (reasonActionStale) setOperationError("这项操作来自已变更的报告能力版本；原因仍保留，请放弃后重新发起操作。");
      return;
    }
    const input = { version: detail.rowVersion, reason };
    if (action.kind === "amend") amend.mutate({ input, reportsEpoch: action.reportsEpoch }, { onSuccess: next => { setReasonAction(null); setReasonText(""); accept(next, "已创建修订草稿。", action); }, onError: error => recordFailure(error, "无法创建修订草稿。") });
    else withdraw.mutate({ input, reportsEpoch: action.reportsEpoch }, { onSuccess: next => { setReasonAction(null); setReasonText(""); accept(next, "报告已撤回。", action); }, onError: error => recordFailure(error, "无法撤回报告。") });
  }

  function requestClose() {
    if (dirty) setCloseRequested(true);
    else onClose();
  }

  return <>
    <SideSheet bodyStyle={{ padding: 0 }} className="report-detail-sheet" closeOnEsc onCancel={requestClose} placement="right" title={<div className="report-detail-sheet__title"><span>报告详情</span><ReportStatus report={detail} /></div>} visible width={detailWidth}>
      <div className="report-sheet"><section className="report-detail" aria-label="报告详情"><Card><div className="report-detail__header"><div><Typography.Title heading={4} style={{ margin: 0 }}>{reportTitle(detail)}</Typography.Title><p className="report-muted"><PeriodLabel period={detail} /></p><p className="report-muted">{detail.projects.length ? `关联项目：${detail.projects.map(project => project.name).join("、")}` : "不关联项目"}</p></div><Button onClick={requestClose} theme="borderless">关闭</Button></div>
        {detail.legacy ? <Banner closeIcon={null} description="这是旧模型的归档报告。原始确认内容和哈希没有被改写；新团队管理员不会因此取得旧内容权限。" fullMode={false} title="历史归档（只读）" type="warning" /> : null}
        {context && !reportsEnabled ? <Banner closeIcon={null} description="工作报告已停用。可继续查看已获授权的历史内容；本地未保存正文不会提交，也不会在重新启用后自动重放。" fullMode={false} title="报告当前只读" type="warning" /> : null}
        {isAuthor && detail.withdrawalReason ? <Banner closeIcon={null} description={`撤回原因：${detail.withdrawalReason}`} fullMode={false} title="该报告已撤回" type="warning" /> : null}
        {isAuthor && editor && saved && detail.draft && !detail.legacy ? <DraftEditor conflict={conflict} context={context} detail={detail} discarding={discard.isPending} editor={editor} error={operationError} onChange={setEditor} onDiscard={discardDraft} onRefresh={refreshReferences} onReload={() => { void detailQuery.refetch().then(result => { if (result.data) adopt(result.data); }); }} onSave={save} onSubmit={submitReport} refreshing={refresh.isPending} saved={saved} saving={saveDraft.isPending} stale={editorStale} submitting={submit.isPending} /> : <>
          {operationError ? <Banner closeIcon={null} description={operationError} fullMode={false} title="操作未完成" type="danger" /> : null}
          {currentRevision ? <><p className="report-version-meta">当前提交版本 {currentRevision.revision} · 内容哈希 {currentRevision.contentHash}</p><ContentView content={currentRevision} kind={detail.kind} /></> : detail.draft ? <ContentView content={detail.draft} kind={detail.kind} /> : <EmptyPanel description="当前没有可展示的提交版本。" title="没有报告内容" />}
          {isAuthor && reportsEnabled && !detail.legacy && detail.canEdit && detail.status === "submitted" ? <div className="report-detail__actions"><Button icon={<IconEditStroked />} onClick={() => { setOperationError(null); setReasonText(""); setReasonAction({ kind: "amend", reportsEpoch, workAuthorizationEpoch }); }} theme="outline">修订报告</Button><Button onClick={() => { setOperationError(null); setReasonText(""); setReasonAction({ kind: "withdraw", reportsEpoch, workAuthorizationEpoch }); }} theme="borderless" type="danger">撤回报告</Button></div> : null}
        </>}
        <ReportHistory kind={detail.kind} revisions={detail.revisions} />
      </Card></section></div>
    </SideSheet>
    <Modal bodyStyle={{ padding: "var(--yfp-modal-body-padding)" }} centered closable={!amend.isPending && !withdraw.isPending} footer={null} maskClosable={!amend.isPending && !withdraw.isPending} onCancel={() => { if (!amend.isPending && !withdraw.isPending) { setReasonAction(null); setReasonText(""); } }} title={reasonAction?.kind === "withdraw" ? "撤回已提交报告" : "创建修订草稿"} visible={reasonAction !== null} width={modalWidth}>
      <Form autoScrollToError className="report-reason-form" initValues={{ reason: reasonText }} key={reasonAction?.kind ?? "closed"} onSubmit={() => submitReason()} onValueChange={values => setReasonText(String(values.reason ?? ""))}><p>{reasonAction?.kind === "withdraw" ? "撤回会从后续团队视图中移除该报告；历史修订不会被篡改。" : "修订会创建只属于你的新草稿；上一个提交版本保持可审计。"}</p>{!reportsEnabled || reasonActionStale ? <Banner closeIcon={null} description={reasonActionStale ? "报告能力已在此操作开始后变更。原因仍保留，但不能提交；请明确取消后重新发起操作。" : "工作报告已停用。原因仍保留，但不能提交或自动重放。"} fullMode={false} title="此操作当前只读" type="warning" /> : null}<Form.TextArea disabled={!reportsEnabled || reasonActionStale || amend.isPending || withdraw.isPending} field="reason" label="原因" maxLength={1000} rows={4} rules={[{ message: "请说明原因。", required: true }]} /><div className="report-modal-actions"><Button disabled={amend.isPending || withdraw.isPending} onClick={() => { setReasonAction(null); setReasonText(""); }} theme="borderless">取消并放弃原因</Button><Button disabled={!reportsEnabled || reasonActionStale} htmlType="submit" loading={amend.isPending || withdraw.isPending} type={reasonAction?.kind === "withdraw" ? "danger" : "primary"}>{reasonAction?.kind === "withdraw" ? "确认撤回" : "创建草稿"}</Button></div></Form>
    </Modal>
    <Modal centered footer={null} maskClosable title="放弃未保存的报告编辑？" visible={closeRequested} width={modalWidth} onCancel={() => setCloseRequested(false)}><div className="report-close-confirm"><p>关闭会丢弃当前未保存的正文、项目、引用或修订/撤回原因。你可以继续编辑，或明确放弃这些本地修改。</p><div className="report-modal-actions"><Button onClick={() => setCloseRequested(false)} theme="borderless">继续编辑</Button><Button onClick={() => { clearUnsaved(); onClose(); }} type="danger">放弃修改并关闭</Button></div></div></Modal>
  </>;
}

function PersonalPanel({ context, date, kind, onDateChange, onOpen }: { context?: ReportContextView; date: string; kind: ReportKind; onDateChange: (date: string) => void; onOpen: (id: string) => void }) {
  const { session } = useWorkspace();
  const [page, setPage] = useState(1);
  const reportsEpoch = moduleEpoch(session, "reports");
  const reportsEnabled = context?.enabled === true;
  const mine = useQuery({ queryKey: ["reports", "mine", kind, date, page], queryFn: () => reportsApi.listMine({ date, kind, page, pageSize }) });
  const calendar = useQuery({
    queryKey: ["reports", "calendar", "mine", kind, date],
    queryFn: () => reportsApi.calendar({ view: "mine", kind, date }),
    enabled: reportsEnabled,
  });
  const prepare = useMutation({ mutationFn: (expectedReportsEpoch: number) => reportsApi.prepare({ kind, date }, session.csrfToken, expectedReportsEpoch) });
  const existing = mine.data?.items.find(item => item.kind === kind && !item.legacy) ?? null;
  const detail = useQuery({
    queryKey: ["reports", "detail", existing?.id],
    queryFn: () => reportsApi.report(existing!.id),
    enabled: Boolean(existing),
  });
  const content = detail.data?.draft ?? detail.data?.revisions.find(revision => revision.revision === detail.data?.currentRevision);
  const hasContent = content && (sectionKeys.some(key => content.sections[key].trim()) || content.references.length > 0);
  const archived = (reportsEnabled ? mine.data?.items.filter(item => item.id !== existing?.id) : mine.data?.items.filter(item => item.id !== existing?.id && item.status === "submitted")) ?? [];
  const selectedPeriod = calendar.data?.cells.find(cell => date >= cell.periodStart && date < cell.periodEnd);
  const actionLabel = existing ? !reportsEnabled || (existing.status === "submitted" && !existing.hasDraft) ? "查看报告" : "继续填写" : `写${kindLabel(kind)}`;
  useEffect(() => setPage(1), [date, kind]);
  function prepareDraft() {
    if (existing) { onOpen(existing.id); return; }
    if (!reportsEnabled) return;
    prepare.mutate(reportsEpoch, { onSuccess: report => onOpen(report.id), onError: error => Toast.error(error instanceof Error ? error.message : "无法准备报告草稿。") });
  }
  return <div className="report-mode-panel">
    {context?.enabled === false ? <Banner closeIcon={null} description="工作报告已停用。你仍可查看自己有权访问的历史；本地编辑不会提交，也不会在重新启用后自动重放。" fullMode={false} title="报告当前只读" type="warning" /> : !context ? <Banner closeIcon={null} description="正在确认报告能力状态。历史仍会加载；在服务端确认可用前不会创建、保存或提交报告。" fullMode={false} title="报告状态待确认" type="warning" /> : null}
    <div className="report-personal-layout">
      <section className="report-paper" aria-label="当前报告">
        <header className="report-paper__header">
          <div><div className="report-paper__eyebrow">我的{kindLabel(kind)}{existing ? <ReportStatus report={existing} /> : null}</div>
            <h2>{existing ? <PeriodLabel period={existing} showTimezone={false} /> : selectedPeriod ? <PeriodLabel period={selectedPeriod} showTimezone={false} /> : formatDate(date)}</h2>
          </div>
          <Button disabled={mine.isPending || mine.isError || (!existing && !reportsEnabled)} icon={<IconEditStroked />} loading={prepare.isPending} onClick={prepareDraft} theme="solid">{actionLabel}</Button>
        </header>
        {mine.isPending || (existing && detail.isPending) ? <LoadingPanel rows={5} /> : mine.isError ? <ErrorPanel error={mine.error} onRetry={() => void mine.refetch()} title="无法加载报告" /> : detail.isError && existing ? <ErrorPanel error={detail.error} onRetry={() => void detail.refetch()} title="无法加载报告内容" /> : hasContent ? <div className="report-paper__content"><ContentView content={content} kind={kind} /></div> : <div className="report-paper__empty">
          <span className="report-paper__empty-icon"><IconEditStroked size="extra-large" /></span>
          <h3>{existing?.status === "withdrawn" ? "这份报告已撤回" : existing ? "草稿已准备，写下工作进展吧" : `这个周期还没有${kindLabel(kind)}`}</h3>
          <p>记录做了什么、交付了什么，以及接下来的安排。</p>
          <span>项目和成果链接选填，不用重复整理每个项目。</span>
        </div>}
        <footer className="report-paper__footer">
          <span>{existing?.projects.length ? existing.projects.map(project => project.name).join(" · ") : "项目关联选填"}{existing ? ` · 更新于 ${formatDateTime(existing.updatedAt)}` : ""}</span>
          <Button aria-label="刷新当前报告" icon={<IconRefresh />} onClick={() => { void mine.refetch(); if (reportsEnabled) void calendar.refetch(); if (existing) void detail.refetch(); }} size="small" theme="borderless" />
        </footer>
      </section>
      <aside className="report-personal-sidebar">
        {reportsEnabled ? calendar.isPending ? <LoadingPanel rows={4} /> : calendar.isError ? <ErrorPanel error={calendar.error} onRetry={() => void calendar.refetch()} title="无法加载填报日历" /> : calendar.data ? <CalendarGrid calendar={calendar.data} date={date} personal onSelect={onDateChange} /> : null : <Banner closeIcon={null} description="报告停用期间不显示待提交日历；下方仍可打开已获授权的历史报告。" fullMode={false} title="仅显示历史报告" type="info" />}
        <div className="report-sidebar-note"><strong>每个周期，只写一份</strong><p>草稿仅自己可见。提交后，已授权的报告管理员才能查看。</p><span>{context?.timezone ?? session.tenant.timezone}</span></div>
      </aside>
    </div>
    {archived.length ? <section className="report-archive"><h2>此周期的历史记录</h2><MineList items={archived} onOpen={onOpen} /></section> : null}
    {(mine.data?.total ?? 0) > pageSize ? <div className="report-pagination"><Pagination currentPage={page} onPageChange={setPage} pageSize={pageSize} showQuickJumper showTotal total={mine.data?.total ?? 0} /></div> : null}
  </div>;
}

function TeamReportList({ reportsEnabled, team, onNudge, onOpen }: { reportsEnabled: boolean; team: { rows: TeamReportRow[] }; onNudge: (person: ReportPerson) => void; onOpen: (reportId: string) => void }) {
  if (team.rows.length === 0) return <EmptyPanel description="当前筛选条件下没有应提交或已提交的人员。" title="没有团队报告" />;
  return <div className="report-team-list">{team.rows.map(row => <article className={`report-team-card${row.report ? "" : " report-team-card--waiting"}`} key={row.person.id}>
    <div className="report-team-card__header">
      <div><span className="report-person-avatar" aria-hidden="true">{row.person.name.slice(0, 1)}</span><strong>{row.person.name}</strong><Tag color={calendarStatusColors[row.status]} size="small">{calendarStatusLabels[row.status]}</Tag></div>
      {row.report ? <Button onClick={() => { if (row.report) onOpen(row.report.id); }} size="small" theme="borderless">查看详情</Button> : row.required && (row.status === "pending" || row.status === "overdue") ? <Button disabled={!reportsEnabled} onClick={() => onNudge(row.person)} size="small" theme="outline">提醒提交</Button> : null}
    </div>
    {row.report ? <ContentView compact content={row.report.content} kind={row.report.kind} /> : <p className="report-team-card__waiting">{row.status === "not_required" ? "此周期无需提交" : row.status === "overdue" ? "已过截止时间，尚未提交" : "等待提交"}{row.deadlineAt ? ` · 截止 ${formatDateTime(row.deadlineAt)}` : ""}</p>}
  </article>)}</div>;
}

function PeopleSelector({ disabled, initialPeople, label, selectedIds, onChange }: { disabled?: boolean; initialPeople: ReportPerson[]; label: string; selectedIds: string[]; onChange: (ids: string[]) => void }) {
  const { session } = useWorkspace();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [knownPeople, setKnownPeople] = useState<Array<ReportPerson & { jobTitle?: string }>>(initialPeople);
  const directory = useQuery({ queryKey: ["adminPeople", session.tenant.id, session.person.id, label, page, search], queryFn: () => api.adminPeople(page, search), enabled: !disabled });

  useEffect(() => {
    setKnownPeople(current => {
      const merged = new Map<string, ReportPerson & { jobTitle?: string }>();
      current.forEach(person => merged.set(person.id, person));
      initialPeople.forEach(person => merged.set(person.id, person));
      (directory.data?.items ?? []).filter(person => person.active).forEach(person => merged.set(person.id, person));
      return [...merged.values()];
    });
  }, [directory.data?.items, initialPeople]);

  return <section className="report-people-selector"><label>{label}</label><p>使用组织目录中的在职人员；搜索和翻页不会清除已选人员。</p><Input aria-label={`搜索${label}`} disabled={disabled} onChange={value => { setSearch(value); setPage(1); }} placeholder="按姓名、职位或技能搜索" value={search} />{directory.isError ? <Banner bordered description={directory.error instanceof Error ? directory.error.message : "无法搜索人员目录"} fullMode={false} title="人员目录不可用" type="danger" /> : <><Select aria-label={label} disabled={disabled} filter loading={directory.isFetching} maxTagCount={3} multiple onChange={value => onChange(stringList(value))} optionList={knownPeople.map(person => ({ label: `${person.name}${person.jobTitle ? ` · ${person.jobTitle}` : ""}`, value: person.id }))} placeholder="选择在职人员" value={selectedIds} /><div className="report-people-selector__pager"><Button disabled={disabled || page === 1 || directory.isFetching} onClick={() => setPage(value => value - 1)} size="small" theme="outline">上一页</Button><span>第 {page} 页 · 共 {directory.data?.total ?? 0} 人</span><Button disabled={disabled || directory.isFetching || page * 25 >= (directory.data?.total ?? 0)} onClick={() => setPage(value => value + 1)} size="small" theme="outline">下一页</Button></div></>}</section>;
}

function CycleSettings({ children, disabled, label, rule, onChange }: { children?: ReactNode; disabled: boolean; label: string; rule: { deadlineTime: string; enabled: boolean; reminderMinutes: number | null }; onChange: (next: { deadlineTime: string; enabled: boolean; reminderMinutes: number | null }) => void }) {
  return <section className="report-cycle-settings"><div className="report-cycle-settings__heading"><Checkbox checked={rule.enabled} disabled={disabled} onChange={event => onChange({ ...rule, enabled: event.target.checked === true })}>{label}</Checkbox>{children}</div><div className="report-cycle-settings__fields"><label>截止时间<Input disabled={disabled || !rule.enabled} onChange={value => onChange({ ...rule, deadlineTime: value })} type="time" value={rule.deadlineTime} /></label><label><Checkbox checked={rule.reminderMinutes !== null} disabled={disabled || !rule.enabled} onChange={event => onChange({ ...rule, reminderMinutes: event.target.checked ? rule.reminderMinutes ?? 60 : null })}>提前提醒</Checkbox><Input disabled={disabled || !rule.enabled || rule.reminderMinutes === null} onChange={value => onChange({ ...rule, reminderMinutes: Math.max(0, Math.min(1440, Number(value) || 0)) })} suffix="分钟" type="number" value={rule.reminderMinutes ?? ""} /></label></div></section>;
}

function DateListEditor({ dates, disabled, label, onChange }: { dates: string[]; disabled: boolean; label: string; onChange: (dates: string[]) => void }) {
  const [value, setValue] = useState("");
  return <section className="report-date-list"><label>{label}</label><div><Input disabled={disabled} onChange={setValue} placeholder="YYYY-MM-DD" value={value} /><Button disabled={disabled || !/^\d{4}-\d{2}-\d{2}$/.test(value) || dates.includes(value)} onClick={() => { onChange([...dates, value].sort()); setValue(""); }} theme="outline">添加日期</Button></div>{dates.length ? <div className="report-date-list__tags">{dates.map(date => <Tag closable={!disabled} key={date} onClose={() => onChange(dates.filter(item => item !== date))}>{date}</Tag>)}</div> : <p>未设置。</p>}</section>;
}

function settingsDraft(settings: ReportSettingsView, timezone: string, reportsEpoch: number): SettingsDraft {
  return {
    version: settings.version,
    effectiveFrom: settings.version > 0 ? tomorrow(timezone) : dateForTimezone(timezone),
    memberIds: settings.members.map(person => person.id),
    managerIds: settings.managers.map(person => person.id),
    reportsEpoch,
    rules: {
      ...settings.rules,
      workdays: [...settings.rules.workdays],
      skipDates: [...settings.rules.skipDates],
      extraDates: [...settings.rules.extraDates],
      daily: { ...settings.rules.daily },
      weekly: { ...settings.rules.weekly },
      monthly: { ...settings.rules.monthly },
      exemptions: settings.rules.exemptions.map(exemption => ({ ...exemption })),
    },
  };
}


function DeliveryList({ teamId }: { teamId: string }) {
  const deliveries = useQuery({ queryKey: ["reports", "deliveries", teamId], queryFn: () => reportsApi.deliveries(teamId) });
  if (deliveries.isPending) return <LoadingPanel rows={3} />;
  if (deliveries.isError) return <ErrorPanel error={deliveries.error} onRetry={() => void deliveries.refetch()} title="无法读取报告投递记录" />;
  if (deliveries.data.length === 0) return <EmptyPanel description="还没有报告提醒、催交或摘要的实际投递记录。" title="没有投递记录" />;
  return <div className="report-deliveries">{deliveries.data.map(delivery => <article className="report-delivery" key={delivery.id}><div><strong>{delivery.person.name}</strong><Tag color={delivery.status === "accepted" ? "green" : delivery.status === "failed" || delivery.status === "unknown_external" ? "red" : delivery.status === "queued" ? "blue" : "orange"} size="small">{delivery.status}</Tag><span>{delivery.kind}</span></div><p>{delivery.message}</p><span>{formatDateTime(delivery.updatedAt)}</span>{delivery.error ? <Banner bordered description={delivery.error} fullMode={false} title="投递失败详情" type="warning" /> : null}</article>)}</div>;
}

function ReportSettingsPanel({ canRead, date, feishuAvailable, kind, reportsEnabled, teamId, timezone }: { canRead: boolean; date: string; feishuAvailable: boolean; kind: ReportKind; reportsEnabled: boolean; teamId: string; timezone: string }) {
  const { refreshSession, session } = useWorkspace();
  const reportsEpoch = moduleEpoch(session, "reports");
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({ queryKey: ["reports", "settings", teamId], queryFn: () => reportsApi.settings(teamId) });
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [epochRejected, setEpochRejected] = useState(false);
  const [confirmTestOpen, setConfirmTestOpen] = useState<{ reportsEpoch: number } | null>(null);
  const [nudgePeople, setNudgePeople] = useState<string[]>([]);
  const [settingsTab, setSettingsTab] = useState<"people" | "rules" | "deliveries">("people");
  const initialized = useRef<string | null>(null);
  useEffect(() => {
    if (!settingsQuery.data) return;
    const key = `${settingsQuery.data.teamId}:${settingsQuery.data.version}`;
    if (initialized.current === key) return;
    initialized.current = key;
    setDraft(settingsDraft(settingsQuery.data, timezone, reportsEpoch));
    setNudgePeople([]);
    setSettingsError(null);
  }, [reportsEpoch, settingsQuery.data, timezone]);
  const save = useMutation({ mutationFn: ({ input, reportsEpoch: expectedReportsEpoch }: { input: ReportSettingsInput; reportsEpoch: number }) => reportsApi.saveSettings(teamId, input, session.csrfToken, expectedReportsEpoch) });
  const testFeishu = useMutation({ mutationFn: (expectedReportsEpoch: number) => reportsApi.testFeishu(teamId, session.csrfToken, expectedReportsEpoch) });
  const nudge = useMutation({ mutationFn: ({ input, reportsEpoch: expectedReportsEpoch }: { input: ReportNudgeInput; reportsEpoch: number }) => reportsApi.nudge(teamId, input, session.csrfToken, expectedReportsEpoch) });
  if (settingsQuery.isPending) return <LoadingPanel rows={8} />;
  if (settingsQuery.isError) return <ErrorPanel error={settingsQuery.error} onRetry={() => void settingsQuery.refetch()} title="无法读取团队报告设置" />;
  const settings = settingsQuery.data;
  if (!settings || !draft) return null;
  const settingsDraftValue = draft;
  const settingsStale = epochRejected || draft.reportsEpoch !== reportsEpoch;
  const testActionStale = Boolean(confirmTestOpen && (epochRejected || confirmTestOpen.reportsEpoch !== reportsEpoch));
  const disabled = settingsStale || !reportsEnabled || !settings.canEdit || save.isPending;
  const updateRules = (update: (rules: ReportPolicyRules) => ReportPolicyRules) => setDraft(current => current ? { ...current, rules: update(current.rules) } : current);
  const roster = [...settings.members, ...settings.managers].filter((person, index, people) => people.findIndex(candidate => candidate.id === person.id) === index);
  function recordSettingsFailure(error: unknown, fallback: string) {
    setSettingsError(error instanceof Error ? error.message : fallback);
    if (isApiClientError(error) && error.code === "MODULE_EPOCH_CHANGED") {
      setEpochRejected(true);
      void refreshSession();
      void queryClient.invalidateQueries({ queryKey: ["reports", "context"] });
    }
  }
  function reloadSettings() {
    void settingsQuery.refetch().then(result => {
      if (!result.data) return;
      initialized.current = `${result.data.teamId}:${result.data.version}`;
      setDraft(settingsDraft(result.data, timezone, reportsEpoch));
      setNudgePeople([]);
      setEpochRejected(false);
      setSettingsError(null);
    });
  }
  function saveSettings() {
    if (!reportsEnabled) {
      setSettingsError("工作报告已停用；当前设置草稿没有保存，也不会自动重放。");
      return;
    }
    if (settingsStale) {
      setSettingsError("设置草稿来自已变更的报告能力版本；当前输入仍保留，请明确重新载入后再保存。");
      return;
    }
    const { reportsEpoch: expectedReportsEpoch, ...input } = settingsDraftValue;
    setSettingsError(null);
    save.mutate({ input, reportsEpoch: expectedReportsEpoch }, {
      onSuccess: next => {
        queryClient.setQueryData(["reports", "settings", teamId], next);
        initialized.current = `${next.teamId}:${next.version}`;
        setDraft(settingsDraft(next, timezone, expectedReportsEpoch));
        void queryClient.invalidateQueries({ queryKey: ["reports", "context"] });
        void queryClient.invalidateQueries({ queryKey: ["authorization", session.tenant.id, session.person.id] });
        Toast.success(`报告设置已保存，将于 ${settingsDraftValue.effectiveFrom} 起生效。`);
      },
      onError: error => recordSettingsFailure(error, "无法保存报告设置。"),
    });
  }
  function startNudge() {
    if (!reportsEnabled) {
      setSettingsError("工作报告已停用；不能请求提醒。");
      return;
    }
    if (settingsStale) {
      setSettingsError("提醒操作来自已变更的报告能力版本；所选人员仍保留，请明确重新载入后再请求提醒。");
      return;
    }
    if (nudgePeople.length === 0) return;
    nudge.mutate({ input: { kind, date, personIds: nudgePeople }, reportsEpoch: settingsDraftValue.reportsEpoch }, { onSuccess: result => { Toast.success(`已提醒 ${result.queued} 人，跳过 ${result.skipped} 人；飞书是否发送以渠道设置与投递记录为准。`); setNudgePeople([]); void queryClient.invalidateQueries({ queryKey: ["reports", "deliveries", teamId] }); }, onError: error => recordSettingsFailure(error, "无法请求提醒。") });
  }
  return <div className="report-settings">
    <div className="report-settings__navigation" role="group" aria-label="报告设置分类">
      <Button aria-pressed={settingsTab === "people"} onClick={() => setSettingsTab("people")} theme="borderless">成员与权限</Button>
      <Button aria-pressed={settingsTab === "rules"} onClick={() => setSettingsTab("rules")} theme="borderless">周期与提醒</Button>
      <Button aria-pressed={settingsTab === "deliveries"} onClick={() => setSettingsTab("deliveries")} theme="borderless">投递记录</Button>
    </div>
    <p className="report-muted">报告权限独立于项目。保存后创建新策略版本，不追溯更改历史周期。</p>
    {!reportsEnabled ? <Banner closeIcon={null} description="工作报告已停用。可查看当前策略和投递记录，但不能修改设置、测试飞书或请求提醒；本地设置草稿不会自动保存或重放。" fullMode={false} title="报告设置当前只读" type="warning" /> : settingsStale ? <Banner closeIcon={null} description={<span>报告能力已在设置草稿载入后变更。当前输入仍保留且不会提交；选择重新载入会明确放弃本地设置和提醒选择。<Button onClick={reloadSettings} size="small" theme="borderless">放弃本地设置并重新载入</Button></span>} fullMode={false} title="设置版本已过期" type="warning" /> : !settings.canEdit ? <Banner closeIcon={null} description="你可以查看当前设置，但只有组织管理员可以修改成员、报告管理员和规则。" fullMode={false} title="只读设置" type="warning" /> : null}
    {settingsError ? <Banner closeIcon={null} description={settingsError} fullMode={false} title="设置未保存" type="danger" /> : null}
      <div className="report-settings__effective"><label>生效日期<Input disabled={disabled} onChange={value => setDraft(current => current ? { ...current, effectiveFrom: value } : current)} type="date" value={draft.effectiveFrom} /></label><p>更改已有策略默认从明天开始；服务端会拒绝过去日期，保留当前版本的历史周期。</p></div>
    <div className="report-settings__body" hidden={settingsTab !== "people"}>
      <PeopleSelector disabled={disabled} initialPeople={settings.members} label="应提交成员" onChange={memberIds => setDraft(current => current ? { ...current, memberIds } : current)} selectedIds={draft.memberIds} />
      <PeopleSelector disabled={disabled} initialPeople={settings.managers} label="报告管理员（可查看团队报告）" onChange={managerIds => setDraft(current => current ? { ...current, managerIds } : current)} selectedIds={draft.managerIds} />
    </div>
    <div className="report-settings__body" hidden={settingsTab !== "rules"}>
      <section className="report-schedules"><h3>提交周期与提醒</h3><CycleSettings disabled={disabled} label="日报" onChange={daily => updateRules(rules => ({ ...rules, daily }))} rule={draft.rules.daily} /><CycleSettings disabled={disabled} label="周报" onChange={weekly => updateRules(rules => ({ ...rules, weekly: { ...rules.weekly, ...weekly } }))} rule={draft.rules.weekly}><label>截止日<Select disabled={disabled || !draft.rules.weekly.enabled} onChange={value => { if (typeof value === "number") updateRules(rules => ({ ...rules, weekly: { ...rules.weekly, weekday: value } })); }} optionList={weekdays.map(day => ({ ...day }))} value={draft.rules.weekly.weekday} /></label></CycleSettings><CycleSettings disabled={disabled} label="月报" onChange={monthly => updateRules(rules => ({ ...rules, monthly: { ...rules.monthly, ...monthly } }))} rule={draft.rules.monthly}><label>截止日<Select<ReportPolicyRules["monthly"]["day"]> disabled={disabled || !draft.rules.monthly.enabled} onChange={value => { if (value === "last_workday" || value === "last_day" || typeof value === "number") updateRules(rules => ({ ...rules, monthly: { ...rules.monthly, day: value } })); }} optionList={[{ label: "最后一个工作日", value: "last_workday" }, { label: "自然月最后一天", value: "last_day" }, ...Array.from({ length: 28 }, (_, index) => ({ label: `${index + 1} 日`, value: index + 1 }))]} value={draft.rules.monthly.day} /></label></CycleSettings></section>
      <section className="report-workdays"><h3>工作日和例外</h3><p>节假日、调休和免填均由这套团队规则决定，不依赖外部节假日服务。</p><div className="report-weekdays">{weekdays.map(day => <Checkbox checked={draft.rules.workdays.includes(day.value)} disabled={disabled} key={day.value} onChange={event => updateRules(rules => ({ ...rules, workdays: event.target.checked ? [...rules.workdays, day.value].sort() : rules.workdays.filter(value => value !== day.value) }))}>{day.label}</Checkbox>)}</div><DateListEditor dates={draft.rules.skipDates} disabled={disabled} label="跳过日期（例如法定假日）" onChange={skipDates => updateRules(rules => ({ ...rules, skipDates }))} /><DateListEditor dates={draft.rules.extraDates} disabled={disabled} label="额外工作日（例如调休）" onChange={extraDates => updateRules(rules => ({ ...rules, extraDates }))} /></section>
      <section className="report-exemptions"><h3>免填时段</h3><p>免填只对指定成员和日期范围生效，不会改写过去周期的应提交人数。</p>{draft.rules.exemptions.map((exemption, index) => <article key={`${exemption.personId}:${index}`}><Select aria-label="免填成员" disabled={disabled} onChange={value => { if (typeof value === "string") updateRules(rules => ({ ...rules, exemptions: rules.exemptions.map((item, current) => current === index ? { ...item, personId: value } : item) })); }} optionList={roster.map(person => ({ label: person.name, value: person.id }))} value={exemption.personId} /><Input aria-label="免填开始日期" disabled={disabled} onChange={value => updateRules(rules => ({ ...rules, exemptions: rules.exemptions.map((item, current) => current === index ? { ...item, startDate: value } : item) }))} type="date" value={exemption.startDate} /><Input aria-label="免填结束日期" disabled={disabled} onChange={value => updateRules(rules => ({ ...rules, exemptions: rules.exemptions.map((item, current) => current === index ? { ...item, endDate: value } : item) }))} type="date" value={exemption.endDate} /><Button disabled={disabled} onClick={() => updateRules(rules => ({ ...rules, exemptions: rules.exemptions.filter((_, current) => current !== index) }))} size="small" theme="borderless" type="danger">移除</Button></article>)}<Button disabled={disabled || draft.memberIds.length === 0} onClick={() => updateRules(rules => ({ ...rules, exemptions: [...rules.exemptions, { personId: draft.memberIds[0], startDate: dateForTimezone(timezone), endDate: dateForTimezone(timezone) }] }))} theme="outline">添加免填时段</Button>{draft.memberIds.length === 0 ? <p className="report-muted">先选择应提交成员，才能配置免填时段。</p> : null}</section>
      <section className="report-channels"><h3>提交通知与飞书</h3><Checkbox checked={draft.rules.notifyOnSubmit} disabled={disabled} onChange={event => updateRules(rules => ({ ...rules, notifyOnSubmit: event.target.checked === true }))}>提交时写入应用内通知</Checkbox><Checkbox checked={draft.rules.managerDigest} disabled={disabled} onChange={event => updateRules(rules => ({ ...rules, managerDigest: event.target.checked === true }))}>截止时发送报告管理员摘要</Checkbox><Checkbox checked={draft.rules.feishuEnabled} disabled={disabled || !feishuAvailable || !settings.feishuReady} onChange={event => updateRules(rules => ({ ...rules, feishuEnabled: event.target.checked === true }))}>启用飞书个人提醒与摘要</Checkbox><p>{!feishuAvailable ? "当前部署未提供飞书能力，不能测试或启用飞书提醒。" : settings.feishuReady ? `飞书验证通过${settings.feishuTestedAt ? `：${formatDateTime(settings.feishuTestedAt)}` : ""}。` : "尚未完成飞书测试，不能启用飞书提醒。"}</p><Button disabled={disabled || !feishuAvailable || testFeishu.isPending} loading={testFeishu.isPending} onClick={() => setConfirmTestOpen({ reportsEpoch })} theme="outline">测试飞书</Button></section>
    </div>
    <div className="report-settings__body" hidden={settingsTab !== "deliveries"}>
    {canRead ? <Card title="手动提醒"><div className="report-settings__body"><p className="report-muted">针对当前选择的{kindLabel(kind)}周期（{date}）请求提醒。实际投递仍受当前策略、一小时冷却、提交状态与飞书验证限制。</p><Select aria-label="选择需要提醒的成员" disabled={disabled} maxTagCount={3} multiple onChange={value => setNudgePeople(stringList(value))} optionList={settings.members.map(person => ({ label: person.name, value: person.id }))} placeholder="选择成员" value={nudgePeople} /><Button disabled={disabled || nudgePeople.length === 0 || nudge.isPending} loading={nudge.isPending} onClick={startNudge} theme="outline">请求提醒</Button></div></Card> : null}
    <Card title="最近投递状态"><p className="report-muted">显示最近 50 条真实投递结果；等待、失败和外部结果未知不会被伪装为成功。</p><DeliveryList teamId={teamId} /></Card>
    </div>
    <div className="report-settings__actions"><span>更改将于 {draft.effectiveFrom} 起生效</span><Button disabled={disabled} loading={save.isPending} onClick={saveSettings} theme="solid">保存报告设置</Button></div>
    <Modal centered confirmLoading={testFeishu.isPending} maskClosable={!testFeishu.isPending} onCancel={() => { if (!testFeishu.isPending) setConfirmTestOpen(null); }} onOk={() => {
      if (!confirmTestOpen || !reportsEnabled || !feishuAvailable || testActionStale) {
        setSettingsError(testActionStale ? "飞书测试操作来自已变更的报告能力版本；没有发送测试消息。请取消后重新发起测试。" : "当前报告或飞书能力不可用；没有发送测试消息。");
        return;
      }
      testFeishu.mutate(confirmTestOpen.reportsEpoch, {
        onSuccess: result => {
          setConfirmTestOpen(null);
          if (result.status === "accepted") Toast.success("飞书已接受测试消息；验证状态已刷新。");
          else setSettingsError(`${result.status === "unknown" ? "外部结果未知，不会自动重发" : "飞书未接受测试"}：${result.message}`);
          void settingsQuery.refetch();
        },
        onError: error => recordSettingsFailure(error, "飞书测试失败。"),
      });
    }} okText="确认发送测试" title="确认向自己发送飞书报告测试" visible={confirmTestOpen !== null} width={modalWidth}><div className="report-confirm">{!reportsEnabled || !feishuAvailable || testActionStale ? <Banner closeIcon={null} description={testActionStale ? "报告能力已在此测试操作开始后变更。不会发送测试消息；请取消后重新发起测试。" : "当前报告或飞书能力不可用。不会发送测试消息。"} fullMode={false} title="测试当前只读" type="warning" /> : null}<p>将向当前管理员本人发送一条真实测试消息，并记录验证结果。系统不会在未确认时发送飞书消息。</p><p>收件人：{session.person.name}</p></div></Modal>
  </div>;
}

function TeamPanel({ context, date, initialTeamId, kind, onDateChange, onOpen, onSettingsClose, onTeamChange, settingsRequested }: {
  context: ReportContextView;
  date: string;
  initialTeamId: string | null;
  kind: ReportKind;
  onDateChange: (date: string) => void;
  onOpen: (id: string) => void;
  onSettingsClose: () => void;
  onTeamChange: (teamId: string) => void;
  settingsRequested: boolean;
}) {
  const { refreshSession, session } = useWorkspace();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const reportsEpoch = moduleEpoch(session, "reports");
  const usableTeams = context.teams.filter(team => context.canConfigure || team.canRead || team.canConfigure);
  const usableTeamIds = usableTeams.map(team => team.id).join(",");
  const [teamId, setTeamId] = useState(initialTeamId && usableTeams.some(team => team.id === initialTeamId) ? initialTeamId : usableTeams[0]?.id ?? "");
  const [personId, setPersonId] = useState<string | undefined>();
  const [status, setStatus] = useState<"submitted" | "pending" | "overdue" | "not_required" | undefined>();
  const [page, setPage] = useState(1);
  const [nudgeEpoch, setNudgeEpoch] = useState<number | null>(null);
  const [nudgeRejected, setNudgeRejected] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(settingsRequested);
  const team = usableTeams.find(candidate => candidate.id === teamId) ?? null;
  const reportsEnabled = context.enabled;
  const historyStatus = reportsEnabled ? status : undefined;

  useEffect(() => {
    const nextTeamId = initialTeamId && usableTeams.some(candidate => candidate.id === initialTeamId) ? initialTeamId : usableTeams[0]?.id ?? "";
    if (teamId !== nextTeamId) setTeamId(nextTeamId);
  }, [initialTeamId, teamId, usableTeamIds]);
  useEffect(() => { setPage(1); setPersonId(undefined); setStatus(undefined); }, [teamId, kind, date]);
  useEffect(() => { if (!reportsEnabled) setStatus(undefined); }, [reportsEnabled]);
  useEffect(() => { if (settingsRequested) setSettingsOpen(true); }, [settingsRequested, teamId]);

  const reports = useQuery({
    queryKey: ["reports", "team", teamId, kind, date, personId, historyStatus, page],
    queryFn: () => reportsApi.team({ teamId, kind, date, personId, status: historyStatus, page, pageSize }),
    enabled: Boolean(team?.canRead && teamId),
  });
  const calendar = useQuery({
    queryKey: ["reports", "calendar", "team", teamId, kind, date],
    queryFn: () => reportsApi.calendar({ view: "team", teamId, kind, date }),
    enabled: reportsEnabled && Boolean(team?.canRead && teamId),
  });
  const teamSettings = useQuery({
    queryKey: ["reports", "settings", teamId],
    queryFn: () => reportsApi.settings(teamId),
    enabled: Boolean(team?.canRead),
  });
  const nudge = useMutation({
    mutationFn: ({ person, reportsEpoch: expectedReportsEpoch }: { person: ReportPerson; reportsEpoch: number }) => reportsApi.nudge(teamId, { kind, date, personIds: [person.id] }, session.csrfToken, expectedReportsEpoch),
  });
  useEffect(() => {
    if (reports.data) {
      setNudgeEpoch(reportsEpoch);
      setNudgeRejected(false);
    }
  }, [reports.dataUpdatedAt]);

  if (!usableTeams.length) return <EmptyPanel description={context.canConfigure ? "先在管理后台创建团队；随后可回到这里配置报告成员和管理员。" : "你当前没有可查看或可配置的团队报告范围。报告查看权由团队报告管理员单独授予。"} title="没有团队报告范围" />;
  if (!team) return null;
  const canConfigure = team.canConfigure || context.canConfigure;
  const people = [...new Map([...(teamSettings.data?.members ?? []), ...(reports.data?.rows.map(row => row.person) ?? [])].map(person => [person.id, person])).values()];
  const historyReports = reports.data && !reportsEnabled ? { ...reports.data, rows: reports.data.rows.filter(row => row.report?.status === "submitted") } : reports.data;
  const nudgeStale = nudgeRejected || nudgeEpoch === null || nudgeEpoch !== reportsEpoch;

  return <div className="report-mode-panel">
    <div className="report-team-controls">
      <div className="report-team-controls__fields">
        <label>团队<Select aria-label="团队" onChange={value => {
          if (typeof value !== "string") return;
          setTeamId(value);
          onTeamChange(value);
        }} optionList={usableTeams.map(candidate => ({ label: candidate.name, value: candidate.id }))} value={teamId} /></label>
        <label>人员<Select aria-label="按人员筛选" disabled={!team.canRead} filter onChange={value => { setPersonId(typeof value === "string" ? value : undefined); setPage(1); }} optionList={people.map(person => ({ label: person.name, value: person.id }))} placeholder="全部人员" showClear value={personId} /></label>
        <label>状态<Select aria-label="按状态筛选" disabled={!team.canRead || !reportsEnabled} filter onChange={value => { setStatus(value === "submitted" || value === "pending" || value === "overdue" || value === "not_required" ? value : undefined); setPage(1); }} optionList={[{ label: "已提交", value: "submitted" }, { label: "待提交", value: "pending" }, { label: "已逾期", value: "overdue" }, { label: "无需提交", value: "not_required" }]} placeholder="全部状态" showClear value={reportsEnabled ? status : undefined} /></label>
      </div>
      <div className="report-team-controls__actions">
        {canConfigure || team.canRead ? <Button onClick={() => setSettingsOpen(true)} theme="borderless">{canConfigure ? "报告设置" : "查看设置"}</Button> : null}
        {team.canRead ? <Button disabled={!reportsEnabled || !reports.data} onClick={() => {
          if (!reports.data) return;
          const parameters = new URLSearchParams({ reportDate: reports.data.periodStart, reportKind: kind, reportTeam: teamId });
          if (personId) parameters.set("reportPerson", personId);
          navigate(`/agent?${parameters.toString()}`);
        }} theme="light">Agent 分析</Button> : null}
        {team.canRead ? <Button icon={<IconRefresh />} onClick={() => { void reports.refetch(); if (reportsEnabled) void calendar.refetch(); }} size="small" theme="borderless">刷新</Button> : null}
      </div>
    </div>
    {(canConfigure || team.canRead) && settingsOpen ? <SideSheet bodyStyle={{ padding: 20 }} onCancel={() => { setSettingsOpen(false); onSettingsClose(); }} placement="right" title="报告设置" visible width={detailWidth}><ReportSettingsPanel canRead={team.canRead} date={date} feishuAvailable={context.feishuAvailable} kind={kind} reportsEnabled={reportsEnabled} teamId={teamId} timezone={context.timezone} /></SideSheet> : null}
    {!team.canRead ? <Banner closeIcon={null} description={canConfigure ? "你可配置成员、报告管理员和提醒，但尚未获授团队报告阅读权限，因此不会加载任何人员状态或报告内容。" : "你没有该团队的报告阅读权限。"} fullMode={false} title="团队报告不可读" type="warning" /> : <>
      {reportsEnabled ? calendar.isPending ? <LoadingPanel rows={3} /> : calendar.isError ? <ErrorPanel error={calendar.error} onRetry={() => void calendar.refetch()} title="无法加载团队填报日历" /> : calendar.data ? <CalendarGrid calendar={calendar.data} date={date} onSelect={onDateChange} /> : null : <Banner closeIcon={null} description="报告停用期间不显示待提交日历；下方仍显示你有权查看的已提交历史。" fullMode={false} title="仅显示历史报告" type="info" />}
      {reports.isPending ? <LoadingPanel rows={6} /> : reports.isError ? <ErrorPanel error={reports.error} onRetry={() => void reports.refetch()} title="无法加载团队报告" /> : historyReports ? <>
        {reportsEnabled ? <div className="report-team-summary"><div><h2><PeriodLabel period={historyReports} showTimezone={false} /></h2><span>{kindLabel(kind)} · {historyReports.total} 位成员</span></div><dl><div><dt>应提交</dt><dd>{historyReports.required}</dd></div><div className="report-metric--submitted"><dt>已提交</dt><dd>{historyReports.submitted}</dd></div><div><dt>待提交</dt><dd>{historyReports.pending}</dd></div><div className="report-metric--overdue"><dt>逾期</dt><dd>{historyReports.overdue}</dd></div></dl></div> : <div className="report-team-summary"><div><h2><PeriodLabel period={historyReports} showTimezone={false} /></h2><span>{kindLabel(kind)} · 停用期间的已提交历史</span></div></div>}
        <TeamReportList reportsEnabled={reportsEnabled && !nudgeStale} onNudge={person => {
          if (!reportsEnabled || nudgeEpoch === null || nudgeEpoch !== reportsEpoch) return;
          nudge.mutate({ person, reportsEpoch: nudgeEpoch }, {
            onSuccess: result => {
              Toast.success(`已提醒 ${result.queued} 人，跳过 ${result.skipped} 人；飞书是否发送以渠道设置与投递记录为准。`);
              void queryClient.invalidateQueries({ queryKey: ["reports", "deliveries", teamId] });
            },
            onError: error => {
              if (isApiClientError(error) && error.code === "MODULE_EPOCH_CHANGED") {
                setNudgeRejected(true);
                void refreshSession();
              }
              Toast.error(error instanceof Error ? error.message : "无法请求提醒。");
            },
          });
        }} onOpen={onOpen} team={historyReports} />
        {reportsEnabled && historyReports.total > pageSize ? <div className="report-pagination"><Pagination currentPage={page} onPageChange={setPage} pageSize={pageSize} showQuickJumper showTotal total={historyReports.total} /></div> : null}
      </> : null}
    </>}
  </div>;
}

export function ReportsPage() {
  const { session } = useWorkspace();
  const [searchParams, setSearchParams] = useSearchParams();
  const [kind, setKind] = useState<ReportKind>(() => searchParams.get("kind") === "weekly" ? "weekly" : searchParams.get("kind") === "monthly" ? "monthly" : "daily");
  const [date, setDate] = useState(() => searchParams.get("date") ?? dateForTimezone(session.tenant.timezone));
  const [mode, setMode] = useState<ReportMode>(() => searchParams.get("view") === "team" || searchParams.get("mode") === "team" ? "team" : "mine");
  const context = useQuery({ queryKey: ["reports", "context"], queryFn: reportsApi.context });
  const selectedReportId = searchParams.get("report");
  const modeStorageKey = `yfp:reports-mode:${session.tenant.id}:${session.person.id}`;
  useEffect(() => {
    if (!context.data) return;
    const requested = searchParams.get("view") ?? searchParams.get("mode");
    const remembered = window.localStorage.getItem(modeStorageKey);
    const preferred = requested === "team" || requested === "mine" ? requested : remembered === "team" ? "team" : "mine";
    const teamAvailable = context.data.canConfigure || context.data.teams.some(team => team.canRead || team.canConfigure);
    setMode(preferred === "team" && !teamAvailable ? "mine" : preferred);
  }, [context.data, modeStorageKey, searchParams]);
  function updateSearch(next: { date?: string; kind?: ReportKind; mode?: ReportMode; report?: string | null; settings?: boolean; team?: string | null }) {
    const parameters = new URLSearchParams(searchParams);
    if (next.date) parameters.set("date", next.date);
    if (next.kind) parameters.set("kind", next.kind);
    if (next.mode) {
      parameters.set("view", next.mode);
      parameters.delete("mode");
    }
    if (next.team === null) parameters.delete("team");
    else if (next.team) parameters.set("team", next.team);
    if (next.report === null) parameters.delete("report");
    else if (next.report) parameters.set("report", next.report);
    if (next.settings === true) parameters.set("settings", "1");
    else if (next.settings === false) parameters.delete("settings");
    setSearchParams(parameters);
  }
  function changeMode(next: ReportMode) {
    if (next === "team" && context.data && !context.data.canConfigure && !context.data.teams.some(team => team.canRead || team.canConfigure)) { Toast.warning("当前没有可查看或可配置的团队报告范围。"); return; }
    setMode(next);
    window.localStorage.setItem(modeStorageKey, next);
    updateSearch({ mode: next });
  }
  function changeKind(value: unknown) {
    if (value !== "daily" && value !== "weekly" && value !== "monthly") return;
    setKind(value);
    updateSearch({ kind: value });
  }
  function changeDate(value: unknown) {
    const next = selectedDate(value);
    if (!next) return;
    setDate(next);
    updateSearch({ date: next });
  }
  const teamAvailable = context.data?.canConfigure || context.data?.teams.some(team => team.canRead || team.canConfigure) || false;
  return <div className="report-page"><PageHeader description={context.data?.enabled === false ? "报告当前停用；仅显示你仍获授权的历史内容。" : "个人工作记录与团队进展。"} title="工作报告" />
    <div className="report-toolbar">
      <div className="report-mode-selector" aria-label="报告视图">
        <Button aria-pressed={mode === "mine"} onClick={() => changeMode("mine")} theme="borderless">我的报告</Button>
        <Button aria-pressed={mode === "team"} disabled={context.isPending || !teamAvailable} onClick={() => changeMode("team")} theme="borderless">团队报告</Button>
      </div>
      <div className="report-toolbar__filters">
        <div className="report-kind-selector" aria-label="报告类型">{(["daily", "weekly", "monthly"] as const).map(value => <Button aria-pressed={kind === value} key={value} onClick={() => changeKind(value)} size="small" theme="borderless">{kindLabel(value)}</Button>)}</div>
        <DatePicker aria-label="报告周期日期" format="yyyy-MM-dd" onChange={(_, value) => changeDate(value)} value={new Date(`${date}T12:00:00`)} weekStartsOn={1} />
      </div>
    </div>
    {context.data?.enabled === false ? <Banner closeIcon={null} description="服务端已停止工作报告写入。你可以查看仍获授权的历史和投递记录；所有保存、提交、提醒、设置、飞书测试与报告 Agent 执行都会保持停止。未提交的本地内容不会自动重放。" fullMode={false} title="工作报告已停用" type="warning" /> : null}
    {context.data && !context.data.workReferencesAvailable ? <Banner closeIcon={null} description="当前部署没有 Work 模块。报告正文、团队策略、历史和通知投递记录仍可使用，但不会显示项目/任务选择器，也不会查询任务候选项或刷新任务引用。" fullMode={false} title="没有 Work 证据覆盖" type="info" /> : null}
    {context.isError ? <Banner closeIcon={null} description={<span>团队范围和可选上下文暂不可用；已有报告历史仍可读取。服务端确认状态前不会启用任何写入。<Button onClick={() => void context.refetch()} size="small" theme="borderless">重试加载上下文</Button></span>} fullMode={false} title="部分报告上下文不可用" type="warning" /> : null}
    {mode === "mine" ? <PersonalPanel context={context.data} date={date} kind={kind} onDateChange={changeDate} onOpen={report => updateSearch({ report })} /> : context.isPending ? <LoadingPanel rows={6} /> : context.data ? <TeamPanel context={context.data} date={date} initialTeamId={searchParams.get("team")} kind={kind} onDateChange={changeDate} onOpen={report => updateSearch({ report })} onSettingsClose={() => updateSearch({ settings: false })} onTeamChange={team => updateSearch({ team })} settingsRequested={searchParams.get("settings") === "1"} /> : null}
    {selectedReportId ? <ReportDetailPanel context={context.data} key={selectedReportId} onClose={() => updateSearch({ report: null })} reportId={selectedReportId} /> : null}
  </div>;
}
