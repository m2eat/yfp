import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, Navigate, useLocation, useSearchParams } from "react-router-dom";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Input, Select, Tag } from "@douyinfe/semi-ui";
import { IconCalendarClock, IconRefresh, IconSearch } from "@douyinfe/semi-icons";
import { personalWorkBucketSchema, type IssueStatus, type PersonalWorkFocus, type PersonalWorkItemView, type PersonalWorkQuery, type PersonalWorkRelation } from "@yfp/contracts";
import { EmptyPanel, IssueKey } from "@/components/states";
import { useWorkContext, useWorkspace } from "@/components/workspace";
import { useWorkspacePanel } from "@/components/workspace-panel";
import { ItemStatusTag, WorkCard } from "@/components/work-view";
import { MyDecisionItems, PersonalBucketList, type BucketFilter } from "@/components/personal-buckets";
import { usePersonalBoardDrag, type PersonalBoardGroup } from "@/components/personal-board";
import { personalWorkBucketsQuery, workApi } from "@/lib/work-api";
import { formatDate, formatDateTime } from "@/lib/format";
import "./workbench-page.css";

const relations: Record<PersonalWorkRelation, string> = {
  all: "与我相关", assigned: "我执行", created: "我发起", reviewing: "我评审", accepting: "我验收", handling: "我处理", collaborating: "我协作",
};
const focusLabels: Record<PersonalWorkFocus, string> = {
  all: "全部工作项", pending: "待我确认的安排", review: "待我审核", conflict: "安排有冲突", overdue: "承诺已逾期",
  handling: "待我处理", claimable: "等待认领",
};
const groups: PersonalBoardGroup[] = [
  { key: "waiting", label: "待开始", statuses: ["triage", "backlog", "planned"], tone: "waiting" },
  { key: "active", label: "进行中", statuses: ["active"], tone: "active" },
  { key: "review", label: "待审核", statuses: ["review"], tone: "review" },
  { key: "finished", label: "已结束", statuses: ["done", "cancelled"], tone: "finished" },
];
const openStatuses: IssueStatus[] = ["triage", "backlog", "planned", "active", "review"];
type WorkbenchView = "buckets" | "board" | "arrangements" | "decisions";
const views: Array<{ key: WorkbenchView; label: string }> = [
  { key: "buckets", label: "按时间" }, { key: "board", label: "工作看板" }, { key: "arrangements", label: "工作安排" }, { key: "decisions", label: "待处理事项" },
];
/** The metric cards on top; each filters the list by time, or to the arrangements waiting on the person's confirmation. */
const metricCards: Array<{ key: BucketFilter; label: string }> = [
  { key: "overdue", label: "已延期" }, { key: "today", label: "今天" }, { key: "this_week", label: "本周" }, { key: "unscheduled", label: "未排期" }, { key: "pending", label: "待我确认" },
];

type CollectionQuery = Omit<PersonalWorkQuery, "page" | "pageSize">;
function usePersonalItems(query: CollectionQuery, enabled: boolean) {
  const result = useInfiniteQuery({
    queryKey: ["personal-work", query],
    queryFn: ({ pageParam }) => workApi.personalWork({ ...query, page: pageParam, pageSize: 20 }),
    initialPageParam: 1,
    getNextPageParam: (last, pages) => last.items.length > 0 && pages.reduce((count, page) => count + page.items.length, 0) < last.total ? last.filters.page + 1 : undefined,
    enabled,
  });
  const items = useMemo(() => [...new Map(result.data?.pages.flatMap(page => page.items).map(item => [item.id, item]) ?? []).values()], [result.data]);
  return { ...result, items, total: result.data?.pages[0]?.total };
}
type PersonalCollection = ReturnType<typeof usePersonalItems>;

function CollectionEnd({ collection, empty }: { collection: PersonalCollection; empty: string }) {
  if (collection.isPending) return <p className="personal-collection-note" role="status">正在加载工作项…</p>;
  if (collection.isError) return <Banner closeIcon={null} fullMode={false} type="danger" description={<div className="personal-query-error"><span>{collection.error instanceof Error ? collection.error.message : "工作项暂时无法加载"}</span><Button size="small" theme="borderless" onClick={() => collection.isFetchNextPageError ? collection.fetchNextPage() : collection.refetch()}>重试</Button></div>} />;
  if (collection.items.length === 0) return <p className="personal-collection-note">{empty}</p>;
  if (collection.hasNextPage) return <Button className="personal-load-more" loading={collection.isFetchingNextPage} onClick={() => collection.fetchNextPage()} theme="borderless" type="tertiary">加载更多 · 已显示 {collection.items.length} / {collection.total}</Button>;
  return null;
}

function TaskContext({ item, projectName }: { item: PersonalWorkItemView; projectName: string }) {
  return <div className="personal-task-context" title={`${projectName} · ${item.relations.map(relation => relations[relation]).join("、")}`}><span>{projectName}</span><span>{item.relations.map(relation => relations[relation]).join("、")}</span></div>;
}

function ArrangementCard({ item, projectName, onOpen }: { item: PersonalWorkItemView; projectName: string; onOpen: (id: string) => void }) {
  const simple = item.workflow.preset === "simple";
  return <article className="personal-arrangement">
    <div className="personal-arrangement__marker"><IconCalendarClock size="large" /></div>
    <div className="personal-arrangement__content">
      <span className="personal-arrangement__project">{projectName}</span>
      <Button className="personal-arrangement__title" theme="borderless" type="tertiary" onClick={() => onOpen(item.id)}><IssueKey value={item.key} />{item.title}</Button>
      <div className="personal-arrangement__state"><ItemStatusTag item={item} />{item.assignmentStatus === "pending_ack" ? <Tag color="orange" size="small">待我确认{simple ? "分派" : "安排"}</Tag> : item.assignmentStatus === "conflict" ? <Tag color="red" size="small">已反馈冲突</Tag> : item.assignmentStatus === "accepted" ? <Tag color="green" size="small">已确认{simple ? "分派" : "安排"}</Tag> : null}</div>
      <dl className="personal-arrangement__dates">
        <div><dt>计划区间</dt><dd>{item.plannedStart || item.plannedEnd ? `${item.plannedStart ? formatDate(item.plannedStart) : "开始待定"} — ${item.plannedEnd ? formatDate(item.plannedEnd) : "结束待定"}` : simple ? "按负责人确认后推进" : "尚未排定"}</dd></div>
        <div><dt>{item.committedDueAt ? "承诺截止" : item.proposedDueAt ? "拟定截止" : "目标日期"}</dt><dd>{item.committedDueAt ? formatDateTime(item.committedDueAt) : item.proposedDueAt ? formatDateTime(item.proposedDueAt) : item.targetDate ? formatDate(item.targetDate) : "尚未设置"}</dd></div>
      </dl>
      {item.assignmentStatus === "pending_ack" ? <p className="personal-arrangement__note">{simple ? "项目管理者已直接分派；确认后即可开始和完成。时间不合适可反馈冲突。" : "确认安排后才形成正式承诺；时间不合适可反馈冲突。"}</p> : item.assignmentStatus === "conflict" && item.responseNote ? <p className="personal-arrangement__note">冲突反馈：{item.responseNote}</p> : null}
    </div>
    <Button className="personal-arrangement__action" theme={item.assignmentStatus === "pending_ack" ? "light" : "borderless"} onClick={() => onOpen(item.id)}>{item.assignmentStatus === "pending_ack" ? simple ? "确认分派" : "确认安排" : "查看安排"}</Button>
  </article>;
}

export function WorkbenchPage() {
  const { session } = useWorkspace();
  const { projectAncestors, projects: workProjects } = useWorkContext();
  const panel = useWorkspacePanel();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const projectId = params.get("project") || undefined;
  const rawRelation = params.get("relation");
  const relation: PersonalWorkRelation = rawRelation && Object.hasOwn(relations, rawRelation) ? rawRelation as PersonalWorkRelation : "all";
  const rawFocus = params.get("focus");
  const focus: PersonalWorkFocus = rawFocus && Object.hasOwn(focusLabels, rawFocus) ? rawFocus as PersonalWorkFocus : "all";
  const rawView = params.get("view");
  // Links that only carry a focus (from the Agent home page) keep opening the board they were made for.
  const view: WorkbenchView = views.some(entry => entry.key === rawView) ? rawView as WorkbenchView : focus !== "all" ? "board" : "buckets";
  const rawBucket = params.get("bucket");
  const bucketFilter: BucketFilter | null = rawBucket === "pending" ? "pending" : personalWorkBucketSchema.safeParse(rawBucket).success ? rawBucket as BucketFilter : null;
  const search = (params.get("q") ?? "").trim().slice(0, 200);
  const [searchDraft, setSearchDraft] = useState(search);
  const [mobileGroup, setMobileGroup] = useState("waiting");
  const update = useCallback((patch: Record<string, string | null>) => {
    setParams(current => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(patch)) {
        if (value) next.set(key, value); else next.delete(key);
      }
      return next;
    }, { replace: true });
  }, [setParams]);
  useEffect(() => setSearchDraft(search), [search]);
  useEffect(() => {
    const timer = window.setTimeout(() => { if (searchDraft.trim() !== search) update({ q: searchDraft.trim() || null }); }, 300);
    return () => window.clearTimeout(timer);
  }, [searchDraft, search, update]);

  const base = { projectId, relation, focus, search: search || undefined, sort: "updated" as const };
  const waiting = usePersonalItems({ ...base, status: groups[0].statuses }, view === "board");
  const active = usePersonalItems({ ...base, status: groups[1].statuses }, view === "board");
  const review = usePersonalItems({ ...base, status: groups[2].statuses }, view === "board");
  const finished = usePersonalItems({ ...base, status: groups[3].statuses }, view === "board");
  const arrangements = usePersonalItems({ ...base, relation: "assigned", sort: "schedule", status: openStatuses }, view === "arrangements");
  const summary = useQuery({ queryKey: ["personal-work-summary", projectId ?? null], queryFn: () => workApi.personalWorkSummary({ projectId }) });
  const buckets = useQuery({
    ...personalWorkBucketsQuery(projectId, search),
    placeholderData: previous => previous,
  });
  const loadedItems = useMemo<PersonalWorkItemView[]>(() => view === "arrangements" ? arrangements.items : view === "board" ? [...waiting.items, ...active.items, ...review.items, ...finished.items] : view === "buckets" ? buckets.data?.items ?? [] : [],
    [view, arrangements.items, waiting.items, active.items, review.items, finished.items, buckets.data]);
  useEffect(() => { panel.setLoadedItems(loadedItems); }, [loadedItems, panel.setLoadedItems]);
  useEffect(() => () => panel.setLoadedItems([]), [panel.setLoadedItems]);
  const projectNames = useMemo(() => {
    const nodes = new Map([...projectAncestors, ...workProjects].map(project => [project.id, project]));
    return new Map(workProjects.map(project => {
      const parts: string[] = [];
      const seen = new Set<string>();
      let current = nodes.get(project.id);
      while (current && !seen.has(current.id)) {
        seen.add(current.id); parts.unshift(current.name); current = current.parentId ? nodes.get(current.parentId) : undefined;
      }
      return [project.id, parts.join(" / ")];
    }));
  }, [workProjects, projectAncestors]);
  const projects = workProjects.filter(project => !project.archived);
  const managesProject = projects.some(project => project.role === "manager");
  const collections = [waiting, active, review, finished];
  const counts = summary.data?.counts;
  const attention: Array<{ key: PersonalWorkFocus; label: string; count: number }> = counts ? [
    { key: "handling", label: "项工作待我处理", count: counts.handling },
    { key: "claimable", label: "项工作等待认领", count: counts.claimable },
    { key: "pending", label: "项安排待确认", count: counts.pendingConfirmation },
    { key: "review", label: "项工作待我审核", count: counts.review },
    { key: "conflict", label: "项安排存在冲突", count: counts.conflicts },
    ...view === "buckets" ? [] : [{ key: "overdue" as const, label: "项承诺已逾期", count: counts.overdue }],
  ].filter(item => item.count > 0) as Array<{ key: PersonalWorkFocus; label: string; count: number }> : [];
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["personal-work"] });
    void queryClient.invalidateQueries({ queryKey: ["personal-work-summary"] });
    void queryClient.invalidateQueries({ queryKey: ["assistant", "management", "mine"] });
  };
  const bucketCounts = buckets.data?.counts;
  const metricCount = (key: BucketFilter) => !bucketCounts ? undefined : key === "pending" ? bucketCounts.pendingConfirmation : bucketCounts[key];
  const openDetail = (id: string) => panel.openDetail(id);
  const drag = usePersonalBoardDrag(groups);

  return <div className="personal-workspace">
    <header className="personal-workspace__heading">
      <div><h1>我的工作</h1><p className="personal-workspace__description">与你相关的未结束工作，按截止时间排好</p></div>
      <div className="personal-workspace__today"><span>{new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "long" }).format(new Date())}</span><Button aria-label="刷新我的工作" icon={<IconRefresh />} theme="borderless" type="tertiary" onClick={refresh} /></div>
    </header>
    {projects.length > 0 ? <section className="personal-metrics" aria-label="按时间统计">
      {metricCards.map(card => <button aria-pressed={view === "buckets" && bucketFilter === card.key} className="personal-metric" data-tone={card.key} key={card.key} type="button"
        onClick={() => update({ view: null, focus: null, relation: null, bucket: view === "buckets" && bucketFilter === card.key ? null : card.key })}>
        <strong>{metricCount(card.key) ?? "—"}</strong><span>{card.label}</span>
      </button>)}
    </section> : null}
    {view === "decisions" ? null : summary.isError ? <Banner fullMode={false} closeIcon={null} type="warning" description={<span>待办提醒暂时无法加载，仍可浏览工作项。<Button size="small" theme="borderless" onClick={() => summary.refetch()}>重试</Button></span>} /> : attention.length > 0 ? <section className="personal-attention" aria-label="需要我处理"><span className="personal-attention__label">需要你处理</span>{attention.map(item => <Button key={item.key} data-tone={item.key} aria-pressed={focus === item.key} theme="borderless" onClick={() => { setMobileGroup(item.key === "review" ? "review" : item.key === "handling" || item.key === "claimable" ? "active" : "waiting"); update({ focus: focus === item.key ? null : item.key, relation: null, q: null, bucket: null, view: item.key === "pending" || item.key === "conflict" ? "arrangements" : "board" }); }}><strong>{item.count}</strong> {item.label}</Button>)}</section> : null}
    <div className="personal-workspace__toolbar">
      <div className="personal-view-switch" role="group" aria-label="我的工作视图">{views.filter(entry => entry.key !== "decisions" || managesProject).map(entry => <Button aria-pressed={view === entry.key} key={entry.key} onClick={() => update({ view: entry.key === "buckets" ? null : entry.key, focus: null, bucket: null })} theme="borderless">{entry.label}</Button>)}</div>
      <div className="personal-workspace__filters"><Input aria-label="搜索我的工作项" className="personal-workspace__search" prefix={<IconSearch />} placeholder="搜索我的工作项" value={searchDraft} onChange={setSearchDraft} maxLength={200} showClear /><Select className="personal-workspace__project" aria-label="筛选工作项所属项目" filter value={projectId ?? ""} onChange={value => update({ project: value ? String(value) : null })} optionList={[{ value: "", label: "全部项目" }, ...projects.map(project => ({ value: project.id, label: projectNames.get(project.id) ?? project.name }))]} /></div>
    </div>
    <div className="personal-workspace__scope">
      {view === "buckets" ? <p>{bucketFilter ? `只看${metricCards.find(card => card.key === bucketFilter)?.label}的工作。` : "未结束的工作按承诺截止或目标日期（取较早的）分组，日期按团队时区计算。"}{buckets.data?.counts.blocked ? ` 其中 ${buckets.data.counts.blocked} 项被阻塞，可以催前序处理人。` : ""}</p>
        : view === "decisions" ? <p>你负责处置的风险扫描结果。</p>
        : view === "board" ? <div className="personal-relations" role="group" aria-label="工作项与我的关系">{Object.entries(relations).map(([value, label]) => <Button key={value} size="small" theme="borderless" type="tertiary" aria-pressed={relation === value} onClick={() => update({ relation: value === "all" ? null : value, focus: null })}>{label}</Button>)}</div> : <p>只看分配给我的未结束工作项，按计划和截止时间查看安排。</p>}
      {focus !== "all" && view !== "buckets" ? <Tag closable color="blue" onClose={() => update({ focus: null })}>{focusLabels[focus]}</Tag> : null}
      {bucketFilter && view === "buckets" ? <Tag closable color="blue" onClose={() => update({ bucket: null })}>{metricCards.find(card => card.key === bucketFilter)?.label}</Tag> : null}
    </div>
    {projects.length === 0 ? <EmptyPanel title="还没有可参与的项目" description="获得项目资格后，与你相关的工作项和工作安排会显示在这里。" action={<Link to="/projects">查看项目</Link>} />
      : view === "buckets" ? <PersonalBucketList error={buckets.isError ? buckets.error : null} filter={bucketFilter} isPending={buckets.isPending} onRetry={() => void buckets.refetch()} projectNames={projectNames} view={buckets.data} />
      : view === "decisions" ? <MyDecisionItems projectNames={projectNames} />
      : view === "board" ? <>
      <Select className="personal-mobile-group" aria-label="选择工作项状态分组" value={mobileGroup} onChange={value => setMobileGroup(String(value))} optionList={groups.map((group, index) => ({ value: group.key, label: `${group.label}${collections[index].total === undefined ? "" : ` · ${collections[index].total}`}` }))} />
      <div className="personal-board" role="region" aria-label="与我相关的工作看板">{groups.map((group, index) => {
        const collection = collections[index];
        return <section className="personal-board__column" data-tone={group.tone} data-mobile-active={mobileGroup === group.key} key={group.key} aria-label={group.label} {...drag.columnProps(group)}>
          <header><h2><span aria-hidden="true" />{group.label}</h2><span className="personal-board__count">{collection.total === undefined ? "—" : collection.total}</span></header>
          <div className="personal-board__cards">{collection.items.map(item => drag.card(item, menu => <WorkCard item={item} onOpenDetail={openDetail} context={<TaskContext item={item} projectName={projectNames.get(item.projectId) ?? "当前项目"} />} action={<span className="inline-flex items-center gap-1">{item.assigneeId === session.person.id && item.assignmentStatus === "pending_ack" ? <Button size="small" theme="borderless" onClick={() => openDetail(item.id)}>{item.workflow.preset === "simple" ? "确认分派" : "确认安排"}</Button> : item.status === "review" && (item.reviewerId === session.person.id || item.acceptorId === session.person.id) ? <Button size="small" theme="borderless" onClick={() => openDetail(item.id)}>去审核</Button> : null}{menu}</span>} />))}</div>
          <CollectionEnd collection={collection} empty={search || focus !== "all" ? "没有符合条件的工作项" : group.key === "finished" ? "完成的工作会留在这里" : "暂无工作项"} />
        </section>;
      })}</div>
      {drag.dialogs}
    </> : <section className="personal-arrangements" aria-label="我的工作安排"><div className="personal-arrangements__heading"><h2>我的安排</h2>{arrangements.total !== undefined ? <span>{arrangements.total} 项</span> : null}</div>{arrangements.items.map(item => <ArrangementCard key={item.id} item={item} projectName={projectNames.get(item.projectId) ?? "当前项目"} onOpen={openDetail} />)}<CollectionEnd collection={arrangements} empty={search || focus !== "all" ? "没有符合条件的工作安排" : "目前没有分配给你的未结束工作项。收到安排后，可以在这里确认或反馈冲突。"} /></section>}
  </div>;
}

export function ReviewPage() {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  params.delete("requirement");
  if (!params.has("view")) params.set("view", "table");
  params.set("status", "review");
  return <Navigate replace to={`/tasks?${params.toString()}${location.hash}`} />;
}
