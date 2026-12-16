import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Input, Select, Toast } from "@douyinfe/semi-ui";
import { IconPlus } from "@douyinfe/semi-icons";
import type { IssueKind } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { useWorkspacePanel } from "@/components/workspace-panel";
import { ItemStatusTag, invalidateWorkData } from "@/components/work-view";
import { ErrorPanel, IssueKey, LoadingPanel } from "@/components/states";
import { formatHours } from "@/lib/format";
import { kindChoices, useProjectWorkflow } from "@/lib/work-workflow";
import { workApi, type WorkItem } from "@/lib/work-api";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/**
 * The "子项" tab: the item's children, a title box that creates one child per Enter and stays ready for the next,
 * and for managers a picker that puts an existing item under this one.
 */
export function IssueChildren({ item, canCreate, canManage, scenarioVersion, compact = false }: {
  item: WorkItem;
  /** Project members and managers may create children; the server applies the same rules as any new item. */
  canCreate: boolean;
  /** In the detail document: the add controls stay folded until asked for, and the count shows in the heading. */
  compact?: boolean;
  /** Attaching and detaching is editing the child, so it is the manager's. */
  canManage: boolean;
  scenarioVersion: number | null;
}) {
  const { session } = useWorkspace();
  const panel = useWorkspacePanel();
  const queryClient = useQueryClient();
  const workflow = useProjectWorkflow(item.projectId);
  const children = useQuery({ queryKey: ["issue-children", item.id], queryFn: () => workApi.issueChildren(item.id) });
  const createRow = useRef<HTMLDivElement>(null);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<IssueKind | null>(null);
  const [createdCount, setCreatedCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const kinds = kindChoices(workflow.data);
  const chosenKind = kind ?? (kinds.find(choice => choice.value === "task")?.value ?? kinds[0]?.value ?? "task");
  const candidates = useQuery({
    queryKey: ["issue-parent-candidates", item.projectId, search],
    queryFn: () => workApi.workItems({
      projectId: item.projectId, mode: "project", includeDescendants: false, status: [], assigneeId: null, assignmentStatus: null,
      overdue: false, priority: null, kind: null, search, schedule: "all", page: 1, pageSize: 20,
    }),
    enabled: canManage,
  });

  const refresh = (childId?: string) => {
    void queryClient.invalidateQueries({ queryKey: ["issue-children", item.id] });
    void queryClient.invalidateQueries({ queryKey: ["issue-parent-candidates", item.projectId] });
    if (childId) void queryClient.invalidateQueries({ queryKey: ["issue", childId] });
    invalidateWorkData(queryClient, item.projectId, item.id);
  };
  const create = useMutation({
    mutationFn: (text: string) => workApi.createIssue(item.projectId, { title: text, kind: chosenKind, parentId: item.id, scenarioVersion: scenarioVersion! }, session.csrfToken),
    onSuccess: created => {
      setTitle("");
      setError(null);
      setCreatedCount(count => count + 1);
      refresh(created.id);
      requestAnimationFrame(() => createRow.current?.querySelector("input")?.focus());
    },
    onError: failure => setError(errorText(failure, "没有创建成功，标题已保留。")),
  });
  const attach = useMutation({
    mutationFn: (child: WorkItem) => workApi.setIssueParent(child.id, { version: child.rowVersion, parentId: item.id }, session.csrfToken),
    onSuccess: moved => { setSearch(""); Toast.success(`已把「${moved.title}」挂到这一项下`); refresh(moved.id); },
    onError: failure => Toast.error(errorText(failure, "没有挂上，请刷新后重试")),
  });
  const detach = useMutation({
    mutationFn: (child: WorkItem) => workApi.setIssueParent(child.id, { version: child.rowVersion, parentId: null }, session.csrfToken),
    onSuccess: moved => { Toast.success(`「${moved.title}」已移出，不再是子项`); refresh(moved.id); },
    onError: failure => Toast.error(errorText(failure, "没有移出，请刷新后重试")),
  });

  const submit = () => {
    const text = title.trim();
    if (!text || create.isPending) return;
    if (!scenarioVersion) return setError("项目协作配置尚未就绪，请稍后再试。");
    create.mutate(text.slice(0, 200));
  };
  const childIds = new Set((children.data ?? []).map(child => child.id));
  const attachable = (candidates.data?.items ?? []).filter(candidate => candidate.id !== item.id && candidate.id !== item.parentId && !childIds.has(candidate.id));

  const [adding, setAdding] = useState(!compact);
  const showAdd = adding || createdCount > 0;
  return <section aria-label="子项" className={`work-detail-stack work-children${compact ? " work-children--compact" : ""}`}>
    {compact && item.children.total === 0 ? null : <p className="work-children__summary">
      {item.children.total === 0 ? "还没有子项。" : `已结束 ${item.children.closed}/${item.children.total}${item.children.estimateHours > 0 ? ` · 子项估算合计 ${formatHours(item.children.estimateHours)}` : ""}`}
    </p>}
    {children.isPending ? <LoadingPanel rows={2} /> : children.isError ? <ErrorPanel error={children.error} onRetry={() => children.refetch()} title="无法加载子项" /> : children.data.length ? <ul className="work-children__list">
      {children.data.map(child => <li key={child.id}>
        <Button className="work-title-button" onClick={() => panel.openDetail(child.id)} theme="borderless" type="tertiary"><span className="work-title-button__text"><IssueKey value={child.key} />{child.title}</span></Button>
        <span className="work-children__meta">
          <ItemStatusTag item={child} />
          {child.children.total ? <span>子项 {child.children.closed}/{child.children.total}</span> : null}
          <span>{child.assignee?.name ?? "未分配"}</span>
          {canManage ? <Button loading={detach.isPending && detach.variables?.id === child.id} onClick={() => detach.mutate(child)} size="small" theme="borderless" type="tertiary">移出</Button> : null}
        </span>
      </li>)}
    </ul> : null}
    {compact && !showAdd && (canCreate || canManage) ? <Button className="work-children__add" icon={<IconPlus />} onClick={() => setAdding(true)} size="small" theme="borderless">添加子项</Button> : null}
    {canCreate && showAdd ? <div className="work-children__create">
      <div className="work-children__row" ref={createRow}>
        <Select aria-label="子项类型" onChange={value => setKind(value as IssueKind)} optionList={kinds} size="default" style={{ flex: "none", width: 96 }} value={chosenKind} />
        <Input aria-label="新子项标题" disabled={!scenarioVersion} maxLength={200} onChange={value => setTitle(value)} onEnterPress={submit} placeholder="输入标题，回车创建，接着输入下一条" value={title} />
        <Button disabled={!title.trim()} loading={create.isPending} onClick={submit}>创建</Button>
      </div>
      {createdCount > 0 ? <p className="work-children__hint">本次已创建 {createdCount} 个子项。</p> : null}
      {error ? <Banner bordered closeIcon={null} description={error} fullMode={false} type="danger" /> : null}
    </div> : null}
    {canManage && showAdd ? <div className="work-children__row">
      <Select aria-label="挂入已有工作项" emptyContent={candidates.isFetching ? "正在查找…" : "没有可挂入的工作项"} filter={false} loading={candidates.isFetching || attach.isPending}
        onChange={value => { const chosen = attachable.find(candidate => candidate.id === String(value ?? "")); if (chosen) attach.mutate(chosen); }}
        onSearch={value => setSearch(value)} optionList={attachable.map(candidate => ({ value: candidate.id, label: `${candidate.key} ${candidate.title}` }))}
        placeholder="把已有工作项挂进来：按编号或标题查找" remote style={{ width: "100%" }} value={null as string | null} />
    </div> : null}
  </section>;
}
