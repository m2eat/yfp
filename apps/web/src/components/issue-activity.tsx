import { useQuery } from "@tanstack/react-query";
import { Tag } from "@douyinfe/semi-ui";
import { issueCancelReasonLabels, type IssueActivityStatusChange, type StatusChangeVia } from "@yfp/contracts";

import { EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/states";
import { formatDateTime } from "@/lib/format";
import { viaLabel } from "@/lib/via-label";
import { workApi } from "@/lib/work-api";

const viaLabels: Record<StatusChangeVia, string | null> = { ui: null, agent: "由 Agent", automation: "自动化", mcp: "经由 MCP", webhook: "代码平台", system: "系统" };

function StatusChangeEntry({ change }: { change: IssueActivityStatusChange }) {
  const via = viaLabels[change.via];
  const handoff = change.toHandlerName && change.toHandlerName !== change.fromHandlerName ? `交给 ${change.toHandlerName}` : null;
  return <li className="issue-activity__entry">
    <div className="issue-activity__head">
      <time dateTime={change.createdAt}>{formatDateTime(change.createdAt)}</time>
      <span>{change.actorName || "成员"}</span>
      {via ? <Tag size="small" type="light">{via}</Tag> : null}
      {change.sentBack ? <Tag color="orange" size="small" type="light">打回</Tag> : null}
      {change.cancelReason ? <Tag color="grey" size="small" type="light">终止原因：{issueCancelReasonLabels[change.cancelReason]}</Tag> : null}
    </div>
    <div>{change.fromStatusName ? `「${change.fromStatusName}」→「${change.toStatusName}」` : `创建于「${change.toStatusName}」`}{handoff ? ` · ${handoff}` : ""}</div>
    {change.note ? <div className="issue-activity__note">附言：{change.note}</div> : null}
    {change.fields?.length ? <div className="issue-activity__note">{change.fields.map(field => `${field.label}：${field.value}`).join("；")}</div> : null}
  </li>;
}

/** The work item's status history and every recorded operation on it, newest first. */
export function IssueActivityLog({ issueId, version }: { issueId: string; version: number }) {
  const activity = useQuery({ queryKey: ["issue-activity", issueId, version], queryFn: () => workApi.issueActivity(issueId) });
  if (activity.isPending) return <LoadingPanel rows={3} />;
  if (activity.isError) return <ErrorPanel error={activity.error} onRetry={() => activity.refetch()} title="无法加载操作记录" />;
  const { statusChanges, commands } = activity.data;
  if (!statusChanges.length && !commands.length) return <EmptyPanel title="暂无操作记录" description="状态变化和对这个工作项的操作会记在这里。" />;
  return <div className="issue-activity">
    <section aria-label="状态变化">
      <h3>状态变化</h3>
      {statusChanges.length ? <ol className="issue-activity__list">{statusChanges.map(change => <StatusChangeEntry change={change} key={change.id} />)}</ol>
        : <p className="work-detail-empty">没有状态变化记录。</p>}
    </section>
    <section aria-label="操作">
      <h3>操作</h3>
      {commands.length ? <ol className="issue-activity__list">{commands.map(command => <li className="issue-activity__entry" key={command.id}>
        <div className="issue-activity__head">
          <time dateTime={command.createdAt}>{formatDateTime(command.createdAt)}</time>
          <span>{command.actorName || "成员"}</span>
          {command.via === "ui" ? null : <Tag size="small" type="light">{command.via === "agent" ? "由 Agent" : viaLabel(command.via, command.client)}</Tag>}
          {command.undoneAt ? <Tag color="grey" size="small" type="light">已撤销</Tag> : null}
        </div>
        <div>{command.summary}</div>
      </li>)}</ol> : <p className="work-detail-empty">没有操作记录。</p>}
    </section>
  </div>;
}
