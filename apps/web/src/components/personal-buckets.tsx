import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Tag, Tooltip } from "@douyinfe/semi-ui";
import { personalWorkBucketLabels, personalWorkBuckets, type DecisionItemView, type ManagementSeverity, type PersonalWorkBucket, type PersonalWorkBucketItem, type PersonalWorkBucketsView, type PersonalWorkItemView } from "@yfp/contracts";

import { IssueKey } from "@/components/states";
import { useWorkspace } from "@/components/workspace";
import { useWorkspacePanel } from "@/components/workspace-panel";
import { ItemStatusTag, invalidateWorkData } from "@/components/work-view";
import { MoveMenu, useBoardMoves } from "@/components/board-moves";
import { NudgeButton, NudgeIssueButton } from "@/components/issue-lifecycle";
import { assistantApi } from "@/lib/assistant-api";
import { formatDate, formatDateTime } from "@/lib/format";
import type { WorkItem } from "@/lib/work-api";

/** A 我的工作 metric card filter: one of the buckets, or the arrangements waiting on the person's confirmation. */
export type BucketFilter = PersonalWorkBucket | "pending";

const relationLabels: Record<PersonalWorkItemView["relations"][number], string> = {
  assigned: "我负责", created: "我发起", reviewing: "我评审", accepting: "我验收", handling: "我处理", collaborating: "我协作",
};

function dueText(item: PersonalWorkBucketItem): string {
  if (!item.dueDate) return "未排期";
  return `${item.bucket === "overdue" ? "应于" : "截止"} ${formatDate(item.dueDate)}`;
}

function BlockedTag({ item }: { item: PersonalWorkBucketItem }) {
  if (!item.blocked) return null;
  const lines = [
    ...item.blockedReason ? [`阻塞原因：${item.blockedReason}`] : [],
    ...item.predecessors.map(predecessor => `等前序 ${predecessor.key} ${predecessor.title}（${predecessor.statusName || "未完成"}${predecessor.handlerName ? `，${predecessor.handlerName}处理` : ""}）`),
    ...item.hiddenPredecessors ? [`另有 ${item.hiddenPredecessors} 项你无权查看的前序未完成`] : [],
  ];
  return <Tooltip content={<div className="flex flex-col gap-1">{lines.map(line => <span key={line}>{line}</span>)}</div>}>
    <Tag color="red" size="small" type="light">被阻塞</Tag>
  </Tooltip>;
}

/** One row: what it is and when it is due, then moving it on, claiming it, or nudging whoever holds it up. */
function BucketRow({ item, projectName, moves }: { item: PersonalWorkBucketItem; projectName: string; moves: ReturnType<typeof useBoardMoves> }) {
  const { session } = useWorkspace();
  const panel = useWorkspacePanel();
  const me = session.person.id;
  // A blocked item is nudged through the first unfinished predecessor someone else handles.
  const predecessor = item.blocked ? item.predecessors.find(candidate => candidate.handlerId && candidate.handlerId !== me) : undefined;
  return <article className="personal-bucket-row" data-bucket={item.bucket}>
    <div className="personal-bucket-row__main">
      <button className="personal-bucket-row__title" onClick={() => panel.openDetail(item.id)} type="button"><IssueKey value={item.key} />{item.title}</button>
      <div className="personal-bucket-row__meta">
        <ItemStatusTag item={item} />
        <span className="personal-bucket-row__due" data-overdue={item.bucket === "overdue" || undefined}>{dueText(item)}</span>
        <BlockedTag item={item} />
        {item.assigneeId === me && item.assignmentStatus === "pending_ack" ? <Tag color="orange" size="small">待我确认</Tag> : null}
        {item.awaitingClaim ? <Tag color="blue" size="small">等待认领</Tag> : null}
        <span className="personal-bucket-row__context">{projectName} · {item.relations.map(relation => relationLabels[relation]).join("、")}{item.handler && item.handler.id !== me ? ` · ${item.handler.name}处理中` : ""}</span>
      </div>
    </div>
    <div className="personal-bucket-row__actions">
      {item.awaitingClaim ? <Button disabled={moves.saving} onClick={() => void moves.claim(item)} size="small" theme="light">认领</Button> : null}
      {predecessor
        ? <NudgeIssueButton issueId={predecessor.id} label="催前序" recipient={{ id: predecessor.handlerId!, name: predecessor.handlerName ?? "处理人" }} subject={`${predecessor.key} ${predecessor.title}`} />
        : !item.blocked && item.handler && item.handler.id !== me ? <NudgeButton item={item} /> : null}
      <MoveMenu item={item} onClaim={() => void moves.claim(item)} onPick={option => moves.perform(item, option)} onSendBack={target => moves.sendBack(item, target)} />
    </div>
  </article>;
}

/** Open work grouped by bucket, in bucket order; a filter shows only its own group (or the arrangements to confirm). */
export function PersonalBucketList({ view, filter, projectNames, isPending, error, onRetry }: {
  view: PersonalWorkBucketsView | undefined; filter: BucketFilter | null; projectNames: Map<string, string>;
  isPending: boolean; error: unknown; onRetry: () => void;
}) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const moves = useBoardMoves((moved: WorkItem) => invalidateWorkData(queryClient, moved.projectId, moved.id));
  if (isPending) return <p className="personal-collection-note" role="status">正在加载你的工作…</p>;
  if (error) return <Banner closeIcon={null} fullMode={false} type="danger" description={<div className="personal-query-error"><span>{error instanceof Error ? error.message : "工作暂时无法加载"}</span><Button size="small" theme="borderless" onClick={onRetry}>重试</Button></div>} />;
  if (!view) return null;
  const items = filter === "pending"
    ? view.items.filter(item => item.assigneeId === session.person.id && item.assignmentStatus === "pending_ack")
    : view.items;
  const groups = personalWorkBuckets
    .filter(bucket => filter === null || filter === "pending" || filter === bucket)
    .map(bucket => ({ bucket, items: items.filter(item => item.bucket === bucket) }))
    .filter(group => group.items.length > 0 || (filter !== null && filter !== "pending"));
  return <section className="personal-buckets" aria-label="按时间分组的工作">
    {groups.length === 0 ? <p className="personal-collection-note">{filter === "pending" ? "没有待你确认的安排" : "没有未结束的工作。新的安排、评审和需要你处理的工作会出现在这里。"}</p> : null}
    {groups.map(group => <section className="personal-bucket" data-bucket={group.bucket} key={group.bucket} aria-label={personalWorkBucketLabels[group.bucket]}>
      <header><h2><span aria-hidden="true" />{personalWorkBucketLabels[group.bucket]}</h2><span>{filter === "pending" ? group.items.length : view.counts[group.bucket]}</span></header>
      {group.items.length === 0 ? <p className="personal-collection-note">这一组没有工作</p> : group.items.map(item => <BucketRow item={item} key={item.id} moves={moves} projectName={projectNames.get(item.projectId) ?? "当前项目"} />)}
    </section>)}
    {view.truncated ? <p className="personal-collection-note">只显示了前 {view.items.length} 项。可以按项目或关键词缩小范围，或在“工作看板”里查看全部。</p> : null}
    {moves.reasonDialog}
  </section>;
}

const severityLabels: Record<ManagementSeverity, { label: string; color: "red" | "orange" | "green" | "blue" }> = {
  critical: { label: "严重", color: "red" }, high: { label: "高", color: "orange" }, medium: { label: "中", color: "green" }, low: { label: "低", color: "blue" },
};

/**
 * The open decision items (findings of the project risk scans) the person owns now. Read only: each opens its work item,
 * and is disposed of in the Agent's “管理” tab for its project, where the evidence and the dispositions live.
 */
export function MyDecisionItems({ projectNames }: { projectNames: Map<string, string> }) {
  const panel = useWorkspacePanel();
  const { session } = useWorkspace();
  const items = useQuery({ queryKey: ["assistant", "management", "mine"], queryFn: assistantApi.myManagementActions });
  if (items.isPending) return <p className="personal-collection-note" role="status">正在读取待处理事项…</p>;
  if (items.isError) return <Banner closeIcon={null} fullMode={false} type="warning" description={<span>待处理事项暂时无法加载。<Button size="small" theme="borderless" onClick={() => items.refetch()}>重试</Button></span>} />;
  if (items.data.length === 0) return <p className="personal-collection-note">没有等你处置的待处理事项。项目风险扫描发现需要你判断或协调的情况时，会出现在这里。</p>;
  return <section className="personal-buckets" aria-label="待处理事项">
    <p className="personal-decisions__note">项目风险扫描发现、需要你判断或协调的事项。{session.agent.enabled ? "查看证据和处置在 Agent 的“管理”页签进行。" : "处置需要开通 Agent 后在“管理”页签进行。"}</p>
    {items.data.map((item: DecisionItemView) => <article className="personal-bucket-row" key={item.id}>
      <div className="personal-bucket-row__main">
        <span className="personal-bucket-row__title">{item.title}</span>
        <div className="personal-bucket-row__meta">
          <Tag color={severityLabels[item.severity].color} size="small" type="light">{severityLabels[item.severity].label}</Tag>
          <span className="personal-bucket-row__context">{projectNames.get(item.projectId) ?? "项目"} · 发现于 {formatDateTime(item.createdAt)}{item.nextCheckAt ? ` · 下次跟进 ${formatDateTime(item.nextCheckAt)}` : ""}</span>
        </div>
        <p className="personal-decisions__explanation">{item.explanation}</p>
      </div>
      <div className="personal-bucket-row__actions">
        {item.objectType === "issue" ? <Button onClick={() => panel.openDetail(item.objectId)} size="small" theme="borderless">打开工作项</Button> : null}
        {session.agent.enabled ? <Link className="personal-decisions__link" to={`/agent?project=${encodeURIComponent(item.projectId)}&panel=management`}>去处置</Link> : null}
      </div>
    </article>)}
  </section>;
}
