import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Checkbox, DatePicker, Input, Modal, Pagination, Select, Tag, TextArea, Toast } from "@douyinfe/semi-ui";
import { IconBookmark, IconPlus } from "@douyinfe/semi-icons";
import {
  issueKindLabels, issueKinds, issuePriorities, issuePriorityLabels, issueSeverities, issueSeverityLabels, issueStageLabels, viewColumnLabels, viewColumns,
  viewDateFieldLabels, viewDateFields, viewGroupLabels, viewGroups, viewQuerySchema, viewSortLabels, viewSorts,
  type SavedViewView, type ViewColumn, type ViewDateField, type ViewMode, type ViewQuery, type ViewRunResult,
} from "@yfp/contracts";

import { GanttView } from "@/components/gantt-view";
import { EmptyPanel, ErrorPanel, LoadingPanel, PageHeader } from "@/components/states";
import { WorkCard, WorkTable } from "@/components/work-view";
import { useWorkspace } from "@/components/workspace";
import { useWorkspacePanel } from "@/components/workspace-panel";
import { defaultGanttWindow, workStatuses, type GanttScale } from "@/lib/work-query";
import { viewApi, type WorkQueryResult } from "@/lib/work-api";
import "./views-page.css";

const modeLabels: Record<ViewMode, string> = { list: "列表", board: "看板", gantt: "甘特" };

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function dateText(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

type Draft = {
  name: string; description: string; projectIds: string[]; includeChildren: boolean; mode: ViewMode; nested: boolean;
  columns: ViewColumn[]; pinned: boolean; query: ViewQuery;
};

function draftFrom(view: SavedViewView | null, projectIds: string[]): Draft {
  return {
    name: view && !view.preset ? view.name : view ? `${view.name}（副本）` : "",
    description: view?.description ?? "",
    projectIds: view && !view.preset ? view.source.projectIds : projectIds,
    includeChildren: view?.source.includeChildren ?? false,
    mode: view?.display.mode ?? "list",
    nested: view?.display.nested ?? false,
    columns: view && !view.preset ? view.display.columns : ["project", "kind", "status", "assignee", "due", "priority"],
    pinned: view && !view.preset ? view.pinned : true,
    query: view?.query ?? viewQuerySchema.parse({ stages: ["triage", "backlog", "planned", "active", "review"] }),
  };
}

/** Creating or changing a personal view over one or more projects. */
function ViewEditor({ view, onClose, onSaved }: { view: SavedViewView | null; onClose: () => void; onSaved: (view: SavedViewView) => void }) {
  const { session, workContext } = useWorkspace();
  const projects = (workContext?.projects ?? []).filter(project => !project.archived);
  const editing = Boolean(view && !view.preset && view.canEdit);
  const [draft, setDraft] = useState<Draft>(() => draftFrom(view, projects.slice(0, 1).map(project => project.id)));
  const query = draft.query;
  const setQuery = (patch: Partial<ViewQuery>) => setDraft(current => ({ ...current, query: { ...current.query, ...patch } }));
  const save = useMutation({
    mutationFn: () => {
      const source = { projectIds: draft.projectIds, includeChildren: draft.includeChildren };
      const display = { mode: draft.mode, nested: draft.nested, columns: draft.columns, swimlane: view?.display.swimlane ?? null };
      return editing && view
        ? viewApi.update(view.id, { version: view.rowVersion, name: draft.name.trim(), description: draft.description.trim(), source, query, display }, session.csrfToken)
        : viewApi.save({ scope: "personal", projectId: null, name: draft.name.trim(), description: draft.description.trim(), source, query, display, pinned: draft.pinned }, session.csrfToken);
    },
    onSuccess: saved => { Toast.success(`已保存视图「${saved.name}」`); onSaved(saved); },
    onError: error => Toast.error(errorText(error, "无法保存视图")),
  });
  const valid = draft.name.trim().length > 0 && draft.projectIds.length > 0;
  return <Modal okButtonProps={{ disabled: !valid, loading: save.isPending }} okText="保存" onCancel={onClose} onOk={() => save.mutate()} size="large" title={editing ? `编辑视图「${view?.name}」` : "新建视图"} visible>
    <div className="views-editor">
      <label>名称<Input aria-label="视图名称" maxLength={60} onChange={name => setDraft({ ...draft, name })} placeholder="如：各项目逾期的 P0 缺陷" value={draft.name} /></label>
      <label>说明<TextArea aria-label="视图说明" maxCount={500} onChange={description => setDraft({ ...draft, description })} rows={2} value={draft.description} /></label>
      <label>项目<Select aria-label="视图包含的项目" filter max={50} multiple onChange={next => setDraft({ ...draft, projectIds: Array.isArray(next) ? next.map(String) : [] })}
        optionList={projects.map(project => ({ value: project.id, label: project.name }))} placeholder="选择一个或多个项目" value={draft.projectIds} /></label>
      <Checkbox checked={draft.includeChildren} onChange={event => setDraft({ ...draft, includeChildren: Boolean(event.target.checked) })}>包含这些项目的子项目（只读取你有权查看的）</Checkbox>
      <div className="views-editor__grid">
        <label>阶段<Select aria-label="阶段" multiple maxTagCount={2} onChange={next => setQuery({ stages: (Array.isArray(next) ? next : []) as ViewQuery["stages"] })}
          optionList={workStatuses.map(stage => ({ value: stage, label: issueStageLabels[stage] }))} placeholder="全部阶段" value={query.stages} /></label>
        <label>类型<Select aria-label="类型" onChange={next => setQuery({ kind: next ? next as ViewQuery["kind"] : null })} optionList={[{ value: "", label: "全部类型" }, ...issueKinds.map(kind => ({ value: kind, label: issueKindLabels[kind] }))]} value={query.kind ?? ""} /></label>
        <label>优先级<Select aria-label="优先级" onChange={next => setQuery({ priority: next ? next as ViewQuery["priority"] : null })} optionList={[{ value: "", label: "全部优先级" }, ...issuePriorities.map(level => ({ value: level, label: issuePriorityLabels[level] }))]} value={query.priority ?? ""} /></label>
        <label>严重程度<Select aria-label="严重程度" onChange={next => setQuery({ severity: next ? next as ViewQuery["severity"] : null })} optionList={[{ value: "", label: "全部严重程度" }, ...issueSeverities.map(level => ({ value: level, label: issueSeverityLabels[level] }))]} value={query.severity ?? ""} /></label>
        <label>日期<Select aria-label="日期字段" onChange={next => setQuery({ date: next ? { field: next as ViewDateField, from: query.date?.from ?? null, to: query.date?.to ?? null } : null })}
          optionList={[{ value: "", label: "不限日期" }, ...viewDateFields.map(field => ({ value: field, label: viewDateFieldLabels[field] }))]} value={query.date?.field ?? ""} /></label>
        {query.date ? <label>日期范围<DatePicker aria-label="日期范围" type="dateRange" value={[query.date.from ?? "", query.date.to ?? ""].filter(Boolean) as string[]}
          onChange={next => { const [from, to] = Array.isArray(next) ? next : []; setQuery({ date: { field: query.date!.field, from: dateText(from), to: dateText(to) } }); }} /></label> : null}
        <label>关键词<Input aria-label="关键词" maxLength={200} onChange={search => setQuery({ search })} placeholder="标题、说明或编号" value={query.search} /></label>
        <label>排序<Select aria-label="排序" onChange={next => setQuery({ sort: next as ViewQuery["sort"] })} optionList={viewSorts.map(sort => ({ value: sort, label: viewSortLabels[sort] }))} value={query.sort} /></label>
        <label>分组<Select aria-label="分组" onChange={next => setQuery({ groupBy: next as ViewQuery["groupBy"] })} optionList={viewGroups.map(group => ({ value: group, label: viewGroupLabels[group] }))} value={query.groupBy} /></label>
        <label>默认显示<Select aria-label="默认显示" onChange={next => setDraft({ ...draft, mode: next as ViewMode })} optionList={(Object.keys(modeLabels) as ViewMode[]).map(mode => ({ value: mode, label: modeLabels[mode] }))} value={draft.mode} /></label>
      </div>
      <div className="views-editor__checks">
        <Checkbox checked={query.assigneeId === "me"} onChange={event => setQuery({ assigneeId: event.target.checked ? "me" : null })}>只看我负责的</Checkbox>
        <Checkbox checked={query.handlerId === "me"} onChange={event => setQuery({ handlerId: event.target.checked ? "me" : null })}>只看待我处理的</Checkbox>
        <Checkbox checked={query.creatorId === "me"} onChange={event => setQuery({ creatorId: event.target.checked ? "me" : null })}>只看我创建的</Checkbox>
        <Checkbox checked={query.overdue} onChange={event => setQuery({ overdue: Boolean(event.target.checked) })}>仅承诺逾期</Checkbox>
        <Checkbox checked={query.hasChildren === true} onChange={event => setQuery({ hasChildren: event.target.checked ? true : null })}>只看有子项的</Checkbox>
        <Checkbox checked={draft.nested} onChange={event => setDraft({ ...draft, nested: Boolean(event.target.checked) })}>列表按父子缩进</Checkbox>
        {!editing ? <Checkbox checked={draft.pinned} onChange={event => setDraft({ ...draft, pinned: Boolean(event.target.checked) })}>钉选</Checkbox> : null}
      </div>
      <label>列表列<Select aria-label="列表列" multiple maxTagCount={4} onChange={next => setDraft({ ...draft, columns: (Array.isArray(next) ? next : []) as ViewColumn[] })}
        optionList={viewColumns.map(column => ({ value: column, label: viewColumnLabels[column] }))} value={draft.columns} /></label>
      {query.statusIds.length || query.moduleId || query.milestoneId || query.label || query.labelGroup || (query.assigneeId && query.assigneeId !== "me") || query.parentId
        ? <p className="text-xs text-muted-foreground">这个视图还带有在项目工作项页设置的条件（状态、模块、里程碑、标签或指定人员），会一并保留。</p> : null}
      <p className="text-xs text-muted-foreground">视图只保存条件。打开视图时，读取你当时所在项目的全部工作项；已不在的项目会被略过并提示。</p>
    </div>
  </Modal>;
}

function asQueryResult(result: ViewRunResult): WorkQueryResult {
  return { asOf: result.asOf, scope: { projectId: "", includeDescendants: false, mode: "project" }, filters: {} as WorkQueryResult["filters"], total: result.total, items: result.items };
}

/** A view's result as a list, a board by stage or a timeline. */
function ViewResults({ view, mode }: { view: SavedViewView; mode: ViewMode }) {
  const { session, workContext } = useWorkspace();
  const panel = useWorkspacePanel();
  const [page, setPage] = useState(1);
  const [unscheduledPage, setUnscheduledPage] = useState(1);
  const [window, setWindow] = useState(() => defaultGanttWindow());
  const [scale, setScale] = useState<GanttScale>("week");
  const run = (input: Record<string, unknown>) => viewApi.run({ viewId: view.id, ...input }, session.csrfToken);
  const base = ["view-run", view.id, view.rowVersion];
  const list = useQuery({ queryKey: [...base, "list", page], queryFn: () => run({ page, pageSize: 50 }), enabled: mode === "list" });
  const board = useQuery({ queryKey: [...base, "board"], queryFn: () => run({ page: 1, pageSize: 100 }), enabled: mode === "board" });
  const scheduled = useQuery({ queryKey: [...base, "scheduled", page, window.start, window.end], queryFn: () => run({ page, pageSize: 50, schedule: "scheduled", windowStart: window.start, windowEnd: window.end }), enabled: mode === "gantt" });
  const unscheduled = useQuery({ queryKey: [...base, "unscheduled", unscheduledPage], queryFn: () => run({ page: unscheduledPage, pageSize: 50, schedule: "unscheduled" }), enabled: mode === "gantt" });
  const current = mode === "list" ? list : mode === "board" ? board : scheduled;
  const projectNames = useMemo(() => new Map((workContext?.projects ?? []).map(project => [project.id, project.name])), [workContext?.projects]);
  const openDetail = (id: string) => panel.openDetail(id);
  const columns: ViewColumn[] = view.display.columns.includes("project") || view.source.projectIds.length < 2 && !view.source.includeChildren
    ? view.display.columns : ["project", ...view.display.columns];

  if (current.isPending) return <LoadingPanel rows={5} />;
  if (current.isError) return <ErrorPanel error={current.error} onRetry={() => current.refetch()} title="无法运行视图" />;
  const result = current.data;
  const skipped = result.skippedProjects;
  return <div className="views-results" data-mode={mode}>
    {skipped.length ? <Banner closeIcon={null} fullMode={false} type="warning" title={`${skipped.length} 个项目因你当前无权查看已略过`}
      description={skipped.map(project => project.name ?? "子项目").join("、")} /> : null}
    {mode === "list" ? result.items.length === 0 ? <EmptyPanel description="没有符合这个视图条件的工作项。" title="暂无工作项" /> : <>
      <div className="views-results__scroll" role="region" aria-label="视图工作项列表" tabIndex={0}><WorkTable canSchedule={false} columns={columns} groupBy={view.query.groupBy} includeDescendants={false} items={result.items} names={{ projects: projectNames }} nested={view.display.nested} onOpenDetail={openDetail} onSchedule={item => openDetail(item.id)} visibleFields={["priority", "targetDate"]} /></div>
      {result.total > 50 ? <Pagination currentPage={page} onPageChange={setPage} pageSize={50} showTotal total={result.total} /> : null}
    </> : null}
    {mode === "board" ? <>
      {result.total > result.items.length ? <p className="text-xs text-muted-foreground">看板显示前 {result.items.length} 项，共 {result.total} 项；完整结果请用列表查看。</p> : null}
      <div className="views-board" role="region" aria-label="按阶段分列的看板">
        {workStatuses.filter(stage => view.query.stages.length === 0 || view.query.stages.includes(stage)).map(stage => {
          const items = result.items.filter(item => item.status === stage);
          return <section className="views-board__column" key={stage}>
            <header><strong>{issueStageLabels[stage]}</strong><span>{items.length} 项</span></header>
            <div className="views-board__cards">
              {items.map(item => <WorkCard context={<span className="text-xs text-muted-foreground">{projectNames.get(item.projectId) ?? ""}</span>} item={item} key={item.id} onOpenDetail={openDetail} />)}
            </div>
          </section>;
        })}
      </div>
    </> : null}
    {mode === "gantt" ? unscheduled.isPending ? <LoadingPanel rows={3} /> : unscheduled.isError ? <ErrorPanel error={unscheduled.error} onRetry={() => unscheduled.refetch()} title="无法读取未排期工作项" /> : <div className="views-results__scroll views-results__scroll--plain"><GanttView
      canSchedule={false} earliestPlannedStart={null} onOpenDetail={openDetail} onSchedule={item => openDetail(item.id)}
      onScheduledPageChange={setPage} onToday={() => setWindow(defaultGanttWindow())} onUnscheduledPageChange={setUnscheduledPage}
      onWindowChange={(start, end, nextScale) => { setWindow({ start, end }); setScale(nextScale); setPage(1); }}
      scale={scale} scheduled={asQueryResult(result)} scheduledPage={page} unscheduled={asQueryResult(unscheduled.data)} unscheduledPage={unscheduledPage} window={window} /></div> : null}
  </div>;
}

/** The person's views across projects: built-in ones and their own, shown as a list, board or timeline. */
export function ViewsPage() {
  const { session, workContext } = useWorkspace();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [editor, setEditor] = useState<{ view: SavedViewView | null } | null>(null);
  const views = useQuery({ queryKey: ["views", "personal"], queryFn: () => viewApi.list() });
  const all = views.data ?? [];
  const selectedId = params.get("view") ?? "preset:open";
  const selected = all.find(view => view.id === selectedId) ?? all[0] ?? null;
  const requestedMode = params.get("mode");
  const mode: ViewMode = requestedMode === "board" || requestedMode === "gantt" || requestedMode === "list" ? requestedMode : selected?.display.mode ?? "list";
  const choose = (view: SavedViewView, nextMode?: ViewMode) => setParams(nextMode ? { view: view.id, mode: nextMode } : { view: view.id });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["views"] });
    void queryClient.invalidateQueries({ queryKey: ["view-run"] });
  };
  const pin = useMutation({
    mutationFn: (view: SavedViewView) => viewApi.pin(view.id, { version: view.rowVersion, pinned: !view.pinned }, session.csrfToken),
    onSuccess: refresh,
    onError: error => Toast.error(errorText(error, "无法钉选视图")),
  });
  const remove = useMutation({
    mutationFn: (view: SavedViewView) => viewApi.remove(view.id, view.rowVersion, session.csrfToken),
    onSuccess: (_result, view) => { refresh(); setParams({}); Toast.success(`已删除视图「${view.name}」`); },
    onError: error => Toast.error(errorText(error, "无法删除视图")),
  });
  const projectNames = new Map((workContext?.projects ?? []).map(project => [project.id, project.name]));
  const presets = all.filter(view => view.preset);
  const own = all.filter(view => !view.preset);

  return <div className="page-layout views-page">
    <PageHeader actions={<Button icon={<IconPlus />} onClick={() => setEditor({ view: null })} theme="solid">新建视图</Button>}
      description="跨项目查看工作项：预置视图和你自己保存的视图。每个项目按你当前的权限读取。" title="视图" />
    {views.isError ? <ErrorPanel error={views.error} onRetry={() => views.refetch()} title="无法加载视图" /> : null}
    {views.isPending ? <LoadingPanel rows={4} /> : <div className="views-page__body">
      <nav aria-label="视图列表" className="views-page__list">
        <h3>预置</h3>
        {presets.map(view => <Button className="views-page__item" data-active={view.id === selected?.id || undefined} key={view.id} onClick={() => choose(view)} theme="borderless">{view.name}</Button>)}
        <h3>我的视图</h3>
        {own.length === 0 ? <p className="text-xs text-muted-foreground">还没有自己的视图。可以在项目工作项页设置筛选后“保存为视图”，或在这里新建跨项目视图。</p> : null}
        {own.map(view => <Button className="views-page__item" data-active={view.id === selected?.id || undefined} key={view.id} onClick={() => choose(view)} theme="borderless">
          {view.pinned ? <IconBookmark aria-label="已固定" size="small" style={{ marginRight: 4 }} /> : null}{view.name}
        </Button>)}
      </nav>
      <section className="views-page__main">
        {selected ? <>
          <header className="views-page__heading">
            <div>
              <h2>{selected.name}</h2>
              {selected.description ? <p className="text-sm text-muted-foreground">{selected.description}</p> : null}
              <div className="views-page__sources">
                {selected.preset ? <Tag size="small">全部可查看的项目</Tag> : selected.source.projectIds.map(id => <Tag key={id} size="small">{projectNames.get(id) ?? "无权查看的项目"}</Tag>)}
                {selected.source.includeChildren ? <Tag size="small" type="light">含子项目</Tag> : null}
              </div>
            </div>
            <div className="views-page__actions">
              <div className="work-view-tabs" role="group" aria-label="显示方式">
                {(Object.keys(modeLabels) as ViewMode[]).map(option => <Button aria-pressed={mode === option} className="work-view-tab" data-active={mode === option || undefined} key={option} onClick={() => choose(selected, option)} size="small" theme="borderless">{modeLabels[option]}</Button>)}
              </div>
              {selected.canEdit ? <>
                <Button onClick={() => setEditor({ view: selected })} size="small">编辑</Button>
                <Button loading={pin.isPending} onClick={() => pin.mutate(selected)} size="small" theme="borderless">{selected.pinned ? "取消钉选" : "钉选"}</Button>
                <Button onClick={() => Modal.confirm({ title: `删除视图「${selected.name}」？`, content: "工作项本身不受影响。", okText: "删除", okButtonProps: { type: "danger" }, onOk: () => remove.mutateAsync(selected) })} size="small" theme="borderless" type="danger">删除</Button>
              </> : <Button onClick={() => setEditor({ view: selected })} size="small">另存为我的视图</Button>}
            </div>
          </header>
          <ViewResults key={`${selected.id}:${selected.rowVersion}:${mode}`} mode={mode} view={selected} />
        </> : <EmptyPanel description="选择左侧的视图，或新建一个。" title="未选择视图" />}
      </section>
    </div>}
    {editor ? <ViewEditor onClose={() => setEditor(null)} onSaved={view => { setEditor(null); refresh(); choose(view); }} view={editor.view} /> : null}
  </div>;
}
