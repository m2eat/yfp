import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Dropdown, Input, Modal, Radio, RadioGroup, Select, Toast } from "@douyinfe/semi-ui";
import { appointedIssueRoles, issueCancelReasonLabels, issueCancelReasons, ISSUE_BATCH_LIMIT, type IssueCancelReason, VIEW_FIXED_ISSUE_LIMIT, type IssueBatchItemInput, type IssueBatchResult, type IssueRole, type IssueStatus, type TransitionBlocker } from "@yfp/contracts";

import { IssueKey } from "@/components/states";
import { TransitionBlockersDialog } from "@/components/transition-blockers";
import { useWorkspace } from "@/components/workspace";
import { modalBodyStyle } from "@/lib/form";
import { kindChoices, priorityChoices, roleName, stageName, useLabelLibrary, useProjectWorkflow } from "@/lib/work-workflow";
import { viewApi, workApi, type WorkItem, type WorkPerson } from "@/lib/work-api";

type BatchAction = "priority" | "kind" | "labels" | "module" | "milestone" | "parent" | "role" | "status" | "transition" | "newView" | "addToView";
type AppointedRole = Extract<IssueRole, "reviewer" | "tester" | "acceptor" | "releaser">;
type TransitionTarget = "backlog" | "active" | "review" | "done" | "cancelled";

const actionTitles: Record<BatchAction, string> = {
  priority: "修改优先级", kind: "修改类型", labels: "加减标签", module: "修改模块", milestone: "修改里程碑", parent: "修改父项",
  role: "修改处理角色人员", status: "修改阶段内状态", transition: "批量流转", newView: "新建固定视图", addToView: "加入固定视图",
};
const transitionTargets: Array<{ value: TransitionTarget; label: string }> = [
  { value: "backlog", label: "完成分诊（进入待规划）" }, { value: "active", label: "开始（进入进行中）" },
  { value: "review", label: "提交验收（进入待验收）" }, { value: "done", label: "完成" }, { value: "cancelled", label: "终止（进入已取消）" },
];
const NONE = "__none__";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** What the person chose in the action's dialog; each action reads its own part. */
type Draft = {
  value: string | null; values: string[]; removeValues: string[]; role: AppointedRole; target: TransitionTarget; note: string; name: string; scope: "personal" | "project"; search: string;
  /** Terminating: why, and the explanation that "other" needs. */
  cancelReason: IssueCancelReason | null; cancelNote: string;
};
const emptyDraft: Draft = { value: null, values: [], removeValues: [], role: "reviewer", target: "active", note: "", name: "", scope: "personal", search: "", cancelReason: null, cancelNote: "" };

/** How a finished batch went, kept with the items' titles as they were when it ran. */
export type BatchOutcome = { title: string; result: IssueBatchResult; items: Map<string, Pick<WorkItem, "key" | "title">> };

/**
 * The bar under a list with chosen work items: changes a field of all of them at once, moves them to another stage
 * (each checked against its own gates), or keeps them in a fixed view. Every item succeeds or fails on its own.
 */
export function WorkBatchBar({ projectId, items, people, onClear, onDone }: {
  projectId: string;
  items: WorkItem[];
  people: WorkPerson[];
  onClear: () => void;
  /** After a batch ran: keeps the items that failed chosen, and reports how it went. */
  onDone: (outcome: BatchOutcome, failedIds: string[]) => void;
}) {
  const { session, workContext } = useWorkspace();
  const queryClient = useQueryClient();
  const [action, setAction] = useState<BatchAction | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const workflow = useProjectWorkflow(projectId);
  const labels = useLabelLibrary(action === "labels" ? projectId : null);
  const modules = useQuery({ queryKey: ["projectModules", projectId], queryFn: () => workApi.modules(projectId), enabled: action === "module", staleTime: 30_000 });
  const milestones = useQuery({ queryKey: ["projectMilestones", projectId], queryFn: () => workApi.milestones(projectId), enabled: action === "milestone", staleTime: 30_000 });
  const views = useQuery({ queryKey: ["views", projectId], queryFn: () => viewApi.list(projectId), enabled: action === "addToView" });
  const candidates = useQuery({
    queryKey: ["issue-parent-candidates", projectId, draft.search],
    queryFn: () => workApi.workItems({
      projectId, mode: "project", includeDescendants: false, status: [], assigneeId: null, assignmentStatus: null,
      overdue: false, priority: null, kind: null, search: draft.search, schedule: "all", page: 1, pageSize: 20,
    }),
    enabled: action === "parent",
  });
  const projectIds = useMemo(() => [...new Set(items.map(item => item.projectId))], [items]);
  // Field changes are the project manager's; anyone else may only move the work they handle.
  const manages = projectIds.every(id => workContext?.projects.find(project => project.id === id)?.role === "manager");
  const chosenIds = useMemo(() => new Set(items.map(item => item.id)), [items]);
  const set = (patch: Partial<Draft>) => setDraft(current => ({ ...current, ...patch }));
  const open = (next: BatchAction) => { setDraft({ ...emptyDraft, name: next === "newView" ? `选中的 ${items.length} 项` : "" }); setAction(next); };
  const close = () => setAction(null);

  const run = useMutation({
    mutationFn: async (input: { title: string; build: (item: WorkItem) => Omit<IssueBatchItemInput, "issueId" | "version"> }) => {
      const result = await workApi.batchUpdateIssues({ items: items.map(item => ({ issueId: item.id, version: item.rowVersion, ...input.build(item) })) }, session.csrfToken);
      return { title: input.title, result };
    },
    onSuccess: ({ title, result }) => {
      close();
      onDone({ title, result, items: new Map(items.map(item => [item.id, { key: item.key, title: item.title }])) },
        result.items.flatMap(entry => entry.ok ? [] : [entry.issueId]));
    },
    onError: error => Toast.error(errorText(error, "批量操作没有执行，请刷新后重试")),
  });
  const saveView = useMutation({
    mutationFn: async () => {
      const ids = items.map(item => item.id);
      if (action === "newView") {
        const scope = draft.scope === "project" && projectIds.length === 1 && projectIds[0] === projectId ? "project" : "personal";
        return viewApi.save({
          scope, projectId: scope === "project" ? projectId : null, name: draft.name.trim(), kind: "fixed",
          source: { projectIds, includeChildren: false }, fixedIssueIds: ids,
        }, session.csrfToken);
      }
      const view = (views.data ?? []).find(candidate => candidate.id === draft.value);
      if (!view) throw new Error("请选择一个固定视图");
      const merged = [...new Set([...view.fixedIssueIds, ...ids])];
      if (merged.length > VIEW_FIXED_ISSUE_LIMIT) throw new Error(`固定视图最多 ${VIEW_FIXED_ISSUE_LIMIT} 项，加入后会超出`);
      const source = { ...view.source, projectIds: [...new Set([...view.source.projectIds, ...projectIds])] };
      return viewApi.update(view.id, { version: view.rowVersion, fixedIssueIds: merged, ...(view.scope === "personal" ? { source } : {}) }, session.csrfToken);
    },
    onSuccess: view => {
      close();
      void queryClient.invalidateQueries({ queryKey: ["views"] });
      Toast.success(action === "newView" ? `已新建固定视图「${view.name}」` : `已加入固定视图「${view.name}」`);
    },
    onError: error => Toast.error(errorText(error, "没有保存固定视图")),
  });

  const statuses = (workflow.data?.statuses ?? []).filter(status => !status.archived);
  const stageLabel = (stage: IssueStatus) => stageName(workflow.data, stage) ?? stage;
  const nullable = (value: string | null) => value === NONE ? null : value;

  function submit() {
    if (action && ["priority", "kind", "module", "milestone", "parent", "role", "status"].includes(action) && !draft.value) return Toast.warning("请先选择要改成的值");
    switch (action) {
      case "priority": return draft.value && run.mutate({ title: "修改优先级", build: () => ({ changes: { priority: draft.value as never } }) });
      case "kind": return draft.value && run.mutate({ title: "修改类型", build: () => ({ changes: { kind: draft.value as never } }) });
      case "labels": {
        if (draft.values.length === 0 && draft.removeValues.length === 0) return Toast.warning("请选择要加上或去掉的标签");
        return run.mutate({ title: "加减标签", build: () => ({ ...(draft.values.length ? { addLabels: draft.values } : {}), ...(draft.removeValues.length ? { removeLabels: draft.removeValues } : {}) }) });
      }
      case "module": return draft.value && run.mutate({ title: "修改模块", build: () => ({ changes: { moduleId: nullable(draft.value) } }) });
      case "milestone": return draft.value && run.mutate({ title: "修改里程碑", build: () => ({ changes: { milestoneId: nullable(draft.value) } }) });
      case "parent": return draft.value && run.mutate({ title: "修改父项", build: () => ({ parentId: nullable(draft.value) }) });
      case "role": return draft.value && run.mutate({ title: `修改${roleName(workflow.data, draft.role)}`, build: () => ({ changes: { [`${draft.role}Id`]: nullable(draft.value) } }) });
      case "status": return draft.value && run.mutate({ title: "修改阶段内状态", build: () => ({ statusId: draft.value! }) });
      case "transition": {
        const cancelling = draft.target === "cancelled";
        if (cancelling && !draft.cancelReason) return Toast.warning("请选择终止原因");
        if (cancelling && draft.cancelReason === "other" && !draft.cancelNote.trim()) return Toast.warning("选择“其他”时请说明原因");
        const cancellation = cancelling ? { reason: draft.cancelReason!, ...(draft.cancelNote.trim() ? { note: draft.cancelNote.trim() } : {}) } : undefined;
        return run.mutate({
          title: cancelling ? "批量终止" : "批量流转",
          build: () => ({ transition: {
            status: draft.target, ...(draft.value ? { statusId: draft.value } : {}), ...(draft.note.trim() ? { handoff: { note: draft.note.trim() } } : {}),
            ...(cancellation ? { cancellation } : {}),
          } }),
        });
      }
      case "newView": return draft.name.trim() ? saveView.mutate() : Toast.warning("请填写视图名称");
      case "addToView": return draft.value ? saveView.mutate() : Toast.warning("请选择一个固定视图");
      default: return undefined;
    }
  }

  function body() {
    switch (action) {
      case "priority": return <Select aria-label="优先级" onChange={value => set({ value: String(value) })} optionList={priorityChoices(workflow.data)} placeholder="选择优先级" style={{ width: "100%" }} value={draft.value ?? undefined} />;
      case "kind": return <Select aria-label="类型" onChange={value => set({ value: String(value) })} optionList={kindChoices(workflow.data)} placeholder="选择类型" style={{ width: "100%" }} value={draft.value ?? undefined} />;
      case "labels": {
        const library = (labels.data?.labels ?? []).filter(label => !label.archived).map(label => ({ value: label.name, label: label.group ? `${label.group} / ${label.name}` : label.name }));
        return <div className="work-batch__fields">
          <label>加上<Select allowCreate={labels.data?.freeLabels ?? false} aria-label="加上的标签" filter maxTagCount={4} multiple onChange={value => set({ values: (value as string[]).map(String) })} optionList={library} placeholder="选择或输入标签" style={{ width: "100%" }} value={draft.values} /></label>
          <label>去掉<Select allowCreate aria-label="去掉的标签" filter maxTagCount={4} multiple onChange={value => set({ removeValues: (value as string[]).map(String) })} optionList={library} placeholder="选择要去掉的标签" style={{ width: "100%" }} value={draft.removeValues} /></label>
          <p className="work-batch__hint">只加上或去掉这些标签，工作项上的其他标签保持不变。</p>
        </div>;
      }
      case "module": return <Select aria-label="模块" loading={modules.isPending} onChange={value => set({ value: String(value) })} optionList={[{ value: NONE, label: "不属于任何模块" }, ...(modules.data ?? []).filter(module => !module.archived).map(module => ({ value: module.id, label: module.name }))]} placeholder="选择模块" style={{ width: "100%" }} value={draft.value ?? undefined} />;
      case "milestone": return <Select aria-label="里程碑" loading={milestones.isPending} onChange={value => set({ value: String(value) })} optionList={[{ value: NONE, label: "不属于任何里程碑" }, ...(milestones.data ?? []).filter(milestone => milestone.status === "open").map(milestone => ({ value: milestone.id, label: `${milestone.name}（${milestone.dueDate}）` }))]} placeholder="选择未关闭的里程碑" style={{ width: "100%" }} value={draft.value ?? undefined} />;
      case "parent": {
        const options = (candidates.data?.items ?? []).filter(candidate => !chosenIds.has(candidate.id)).map(candidate => ({ value: candidate.id, label: `${candidate.key} ${candidate.title}` }));
        return <div className="work-batch__fields">
          <Select aria-label="父项" emptyContent={candidates.isFetching ? "正在查找…" : "没有找到工作项"} filter={false} loading={candidates.isFetching}
            onChange={value => set({ value: String(value) })} onSearch={value => set({ search: value })} optionList={[{ value: NONE, label: "从父项下移出" }, ...options]}
            placeholder="按编号或标题查找父项" remote style={{ width: "100%" }} value={draft.value ?? undefined} />
          <p className="work-batch__hint">父项须是同一项目的工作项，层级最多三层。</p>
        </div>;
      }
      case "role": return <div className="work-batch__fields">
        <Select aria-label="角色" onChange={value => set({ role: value as AppointedRole })} optionList={appointedIssueRoles.map(role => ({ value: role, label: roleName(workflow.data, role) }))} style={{ width: "100%" }} value={draft.role} />
        <Select aria-label="人员" filter onChange={value => set({ value: String(value) })} optionList={[{ value: NONE, label: "清空" }, ...people.filter(person => person.active).map(person => ({ value: person.id, label: person.name }))]} placeholder="选择人员" style={{ width: "100%" }} value={draft.value ?? undefined} />
        <p className="work-batch__hint">人员须能担任该角色（项目按可担任角色限定时须设为可担任），不符合的项会单独列出原因。</p>
      </div>;
      case "status": return <div className="work-batch__fields">
        <Select aria-label="状态" filter onChange={value => set({ value: String(value) })} optionList={statuses.map(status => ({ value: status.id, label: `${stageLabel(status.stage)} / ${status.name}` }))} placeholder="选择状态" style={{ width: "100%" }} value={draft.value ?? undefined} />
        <p className="work-batch__hint">只在同一阶段内移动；不在该阶段的工作项会保持原状。跨阶段请用“批量流转”。</p>
      </div>;
      case "transition": return <div className="work-batch__fields">
        <Select aria-label="目标" onChange={value => set({ target: value as TransitionTarget, value: null })} optionList={transitionTargets} style={{ width: "100%" }} value={draft.target} />
        <Select aria-label="目标状态" onChange={value => set({ value: value ? String(value) : null })} optionList={[{ value: "", label: "该阶段的第一个状态" }, ...statuses.filter(status => status.stage === draft.target).map(status => ({ value: status.id, label: status.name }))]} style={{ width: "100%" }} value={draft.value ?? ""} />
        {draft.target === "cancelled" ? <>
          <Select aria-label="终止原因" onChange={value => set({ cancelReason: value as IssueCancelReason })} optionList={issueCancelReasons.map(reason => ({ value: reason, label: issueCancelReasonLabels[reason] }))} placeholder="选择终止原因（必填）" style={{ width: "100%" }} value={draft.cancelReason ?? undefined} />
          <Input aria-label="终止说明" maxLength={500} onChange={value => set({ cancelNote: value })} placeholder={draft.cancelReason === "other" ? "说明为什么终止（必填）" : "说明（可选）"} value={draft.cancelNote} />
        </> : null}
        <Input aria-label="附言" maxLength={2000} onChange={value => set({ note: value })} placeholder="附言（目标状态要求附言时填写）" value={draft.note} />
        <p className="work-batch__hint">每一项分别检查流转条件；条件不满足或无权操作的项保持原状，并在结果中列出原因。</p>
      </div>;
      case "newView": return <div className="work-batch__fields">
        <Input aria-label="视图名称" maxLength={60} onChange={value => set({ name: value })} placeholder="视图名称" value={draft.name} />
        {projectIds.length === 1 && projectIds[0] === projectId ? <RadioGroup onChange={event => set({ scope: event.target.value as Draft["scope"] })} value={draft.scope}>
          <Radio value="personal">个人视图（只有我能看到）</Radio>
          <Radio value="project">项目视图（项目成员都能看到）</Radio>
        </RadioGroup> : <p className="work-batch__hint">选中的工作项来自多个项目，将保存为个人视图。</p>}
      </div>;
      case "addToView": {
        const fixed = (views.data ?? []).filter(view => view.kind === "fixed" && view.canEdit);
        return <div className="work-batch__fields">
          <Select aria-label="固定视图" emptyContent={views.isPending ? "正在加载…" : "还没有可加入的固定视图"} loading={views.isPending} onChange={value => set({ value: String(value) })} optionList={fixed.map(view => ({ value: view.id, label: `${view.name}（${view.fixedIssueIds.length} 项）` }))} placeholder="选择固定视图" style={{ width: "100%" }} value={draft.value ?? undefined} />
          <p className="work-batch__hint">已在视图中的工作项不会重复加入。</p>
        </div>;
      }
      default: return null;
    }
  }

  // The bar stays at the bottom of the window, centred on the list it acts on even when a side panel narrows it;
  // the dock keeps the room it covers free at the end of the list.
  const dock = useRef<HTMLDivElement>(null);
  const [center, setCenter] = useState<number | null>(null);
  useEffect(() => {
    const element = dock.current;
    if (!element) return;
    const update = () => { const rect = element.getBoundingClientRect(); setCenter(rect.left + rect.width / 2); };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener("resize", update);
    return () => { observer.disconnect(); window.removeEventListener("resize", update); };
  }, []);
  const over = items.length > ISSUE_BATCH_LIMIT;
  const menu = (entries: BatchAction[]) => <Dropdown.Menu>{entries.map(entry => <Dropdown.Item disabled={over && entry !== "newView" && entry !== "addToView"} key={entry} onClick={() => open(entry)}>{actionTitles[entry].replace(/^修改/, "")}</Dropdown.Item>)}</Dropdown.Menu>;
  return <div className="work-batch-dock" ref={dock} style={{ "--work-batch-center": center === null ? "50%" : `${center}px` } as CSSProperties}>
    <div aria-label="批量操作" className="work-batch" role="toolbar">
      <span className="work-batch__count">已选 {items.length} 项{over ? `（每次最多 ${ISSUE_BATCH_LIMIT} 项）` : ""}</span>
      {manages ? <Dropdown position="top" render={menu(["priority", "kind", "labels", "module", "milestone", "parent", "role", "status"])} trigger="click">
        <Button disabled={over} size="small" theme="solid">修改</Button>
      </Dropdown> : <Button disabled={over} onClick={() => open("status")} size="small" theme="solid">改状态</Button>}
      <Button disabled={over} onClick={() => open("transition")} size="small">流转</Button>
      <Dropdown position="top" render={<Dropdown.Menu><Dropdown.Item onClick={() => open("newView")}>新建固定视图</Dropdown.Item><Dropdown.Item onClick={() => open("addToView")}>加入固定视图</Dropdown.Item></Dropdown.Menu>} trigger="click">
        <Button size="small">固定视图</Button>
      </Dropdown>
      <Button onClick={onClear} size="small" theme="borderless">取消选择</Button>
    </div>
    {action ? <Modal bodyStyle={modalBodyStyle} centered okButtonProps={{ loading: run.isPending || saveView.isPending }} okText="确定" onCancel={close} onOk={() => { submit(); }}
      title={`${actionTitles[action]}（${items.length} 项）`} visible width="min(480px, calc(100vw - 32px))">
      {body()}
    </Modal> : null}
  </div>;
}

/** "8 项成功，2 项未满足门禁", with each item that failed and why, the gates of a refused move listed as on a single move. */
export function WorkBatchOutcome({ outcome, onClose }: { outcome: BatchOutcome; onClose: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const [showing, setShowing] = useState<{ title: string; blockers: TransitionBlocker[] } | null>(null);
  const failures = outcome.result.items.flatMap(entry => entry.ok ? [] : [entry]);
  const gated = failures.filter(entry => entry.error.code === "TRANSITION_BLOCKED").length;
  const parts = [`${outcome.result.succeeded} 项成功`, ...(gated ? [`${gated} 项未满足门禁`] : []), ...(failures.length - gated ? [`${failures.length - gated} 项未成功`] : [])];
  return <div className="work-batch-outcome" data-failed={failures.length > 0 || undefined} role="status">
    <div className="work-batch-outcome__head">
      <span>{outcome.title}：{parts.join("，")}</span>
      {failures.length ? <Button onClick={() => setExpanded(value => !value)} size="small" theme="borderless">{expanded ? "收起原因" : "查看原因"}</Button> : null}
      <Button aria-label="关闭结果" onClick={onClose} size="small" theme="borderless" type="tertiary">关闭</Button>
    </div>
    {expanded ? <ul className="work-batch-outcome__list">
      {failures.map(entry => {
        const item = outcome.items.get(entry.issueId);
        return <li key={entry.issueId}>
          {item ? <><IssueKey value={item.key} /><span className="work-batch-outcome__title">{item.title}</span></> : null}
          <span className="work-batch-outcome__reason">{entry.error.message}{entry.error.code !== "TRANSITION_BLOCKED" && entry.error.blockers?.length ? `；另外还有 ${entry.error.blockers.length} 项条件未满足` : ""}</span>
          {entry.error.blockers?.length ? <Button onClick={() => setShowing({ title: `「${item?.title ?? "工作项"}」还不能流转`, blockers: entry.error.blockers! })} size="small" theme="borderless">查看条件</Button> : null}
        </li>;
      })}
    </ul> : null}
    {showing ? <TransitionBlockersDialog blockers={showing.blockers} onClose={() => setShowing(null)} title={showing.title} /> : null}
  </div>;
}
