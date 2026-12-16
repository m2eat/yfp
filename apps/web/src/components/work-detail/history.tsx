import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Banner, Tag } from "@douyinfe/semi-ui";
import { MarkdownView } from "@/components/markdown-view";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { formatDate, formatDateTime, formatHours } from "@/lib/format";
import { type Commitment, type WorkItem, type WorkPerson, workApi } from "@/lib/work-api";
import { issueResource } from "./shared";

export function WorkItemHistory({ item }: { item: WorkItem }) {
  const [params] = useSearchParams();
  const selectedVersion = params.get("intent") ? null : params.get("version");
  const history = useQuery({ queryKey: ["issue-versions", item.id], queryFn: () => workApi.issueVersions(item.id) });
  useEffect(() => {
    if (!history.isSuccess || !selectedVersion || params.get("comment") || window.location.hash.startsWith("#comment-")) return;
    const frame = requestAnimationFrame(() => document.getElementById(`version-${selectedVersion}`)?.scrollIntoView({ block: "center" }));
    return () => cancelAnimationFrame(frame);
  }, [history.isSuccess, params, selectedVersion]);
  if (history.isPending) return <LoadingPanel rows={1} />;
  if (history.isError) return <ErrorPanel error={history.error} onRetry={() => history.refetch()} title="无法加载历史版本" />;
  if (!history.data.length && !selectedVersion) return null;
  return <section aria-label="历史版本" className="work-detail-history">
    <p className="work-detail-history__intro">历史版本只读显示，不替代当前字段。</p>
    {selectedVersion && !history.data.some(version => version.id === selectedVersion) ? <Banner closeIcon={null} description="链接指定的历史版本不存在或不在当前访问范围内。" fullMode={false} type="warning" /> : null}
    <div className="work-detail-history__entries">{history.data.map(version => <details className="work-detail-history__entry" id={`version-${version.id}`} key={version.id} open={selectedVersion === version.id}>
      <summary>{version.issueId === item.id ? "当前需求历史" : "关联需求历史"} · v{version.version} · {formatDateTime(version.createdAt)}</summary>
      <section className="work-detail-stack"><h3>需求说明</h3>{version.body ? <MarkdownView markdown={version.body} source={issueResource(version.issueId)} /> : <p className="work-detail-empty">未填写</p>}<h3>验收标准</h3>{version.acceptance ? <MarkdownView markdown={version.acceptance} source={issueResource(version.issueId)} /> : <p className="work-detail-empty">未填写</p>}</section>
    </details>)}</div>
  </section>;
}

export function CommitmentHistory({ commitments, people }: { commitments: Commitment[]; people: WorkPerson[] }) {
  const personName = (id: string) => people.find(person => person.id === id)?.name ?? id;
  return <section aria-label={`承诺记录 ${commitments.length} 条`} className="work-detail-commitments">
    <p className="work-detail-history__intro">批准、接受、冲突、替代和取消均来自实际承诺记录。</p>
    {commitments.length ? <ul className="work-relation-list">{commitments.map(commitment => <li key={commitment.id}><div className="flex flex-wrap gap-2"><Tag color={commitment.state === "committed" ? "green" : commitment.state === "conflicted" ? "red" : "grey"} size="small">{commitment.state === "committed" ? "已承诺" : commitment.state === "pending_ack" ? "待确认" : commitment.state === "conflicted" ? "冲突" : commitment.state === "superseded" ? "已替代" : "已取消"}</Tag><span>{personName(commitment.personId)}</span><span>{formatHours(commitment.hours)}</span></div><p className="work-detail-history__intro">计划 {formatDate(commitment.plannedStart)} — {formatDate(commitment.plannedEnd)} · 到期 {formatDateTime(commitment.dueAt)}{commitment.reason ? ` · ${commitment.reason}` : ""}</p></li>)}</ul> : <p className="work-detail-empty">尚无承诺记录。</p>}
  </section>;
}

