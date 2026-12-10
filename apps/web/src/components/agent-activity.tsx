import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Tag, Toast } from "@douyinfe/semi-ui";
import type { CommandActivityStatus, CommandActivityView } from "@yfp/contracts";

import { ErrorPanel, LoadingPanel } from "@/components/states";
import { activityApi, activityQueryKey } from "@/lib/activity-api";
import { isApiClientError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { viaLabel } from "@/lib/via-label";
import "@/components/agent-activity.css";

type Decision = "confirm" | "reject" | "undo";

const statusTags: Partial<Record<CommandActivityStatus, { label: string; color: "orange" | "grey" | "blue" }>> = {
  pending: { label: "待确认", color: "orange" },
  confirming: { label: "执行中", color: "blue" },
  rejected: { label: "已拒绝", color: "grey" },
  expired: { label: "已过期", color: "grey" },
};

function failure(error: unknown, fallback: string): string {
  return isApiClientError(error) || error instanceof Error ? error.message : fallback;
}

function useActivities() {
  return useQuery({ queryKey: activityQueryKey, queryFn: () => activityApi.list(20) });
}

/** Confirm, reject or undo; each changes (or settles) business facts, so every work view reloads afterwards. */
function useDecision(csrfToken: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ activity, decision }: { activity: CommandActivityView; decision: Decision }) => activityApi[decision](csrfToken, activity.id),
    onSuccess: (activity, { decision }) => {
      if (decision === "confirm") Toast.success(`已执行：${activity.summary}`);
      else if (decision === "reject") Toast.info(`已拒绝：${activity.summary}`);
      else Toast.success(`已撤销：${activity.summary}`);
    },
    onError: error => Toast.error(failure(error, "操作未完成，请稍后重试。")),
    onSettled: () => queryClient.invalidateQueries({ predicate: query => ["assistant", "work", "work-context"].includes(String(query.queryKey[0])) }),
  });
}

function DecisionButtons({ activity, decision }: { activity: CommandActivityView; decision: ReturnType<typeof useDecision> }) {
  const busy = (kind: Decision) => decision.isPending && decision.variables?.activity.id === activity.id && decision.variables.decision === kind;
  if (activity.status === "pending") {
    return <span className="agent-activity__actions">
      <Button disabled={decision.isPending} loading={busy("confirm")} onClick={() => decision.mutate({ activity, decision: "confirm" })} size="small" theme="solid">确认执行</Button>
      <Button disabled={decision.isPending} loading={busy("reject")} onClick={() => decision.mutate({ activity, decision: "reject" })} size="small" theme="borderless">拒绝</Button>
    </span>;
  }
  if (activity.undoable) {
    return <Button disabled={decision.isPending} loading={busy("undo")} onClick={() => decision.mutate({ activity, decision: "undo" })} size="small" theme="borderless">撤销</Button>;
  }
  return null;
}

/** Above the composer: what the Agent is waiting on the user for, and its latest undoable action. */
export function LatestAgentAction({ csrfToken }: { csrfToken: string }) {
  const query = useActivities();
  const decision = useDecision(csrfToken);
  const pending = query.data?.filter(activity => activity.status === "pending") ?? [];
  const latest = query.data?.find(activity => activity.undoable);
  if (pending.length === 0 && !latest) return null;
  return <div className="agent-activity-latest">
    {pending.map(activity => <Banner
      closeIcon={null}
      description={<span className="agent-activity-latest__body"><span>{activity.via === "mcp" ? `${viaLabel(activity.via, activity.client)} 准备` : "Agent 准备"}：{activity.summary}</span><DecisionButtons activity={activity} decision={decision} /></span>}
      fullMode={false}
      key={activity.id}
      type="warning"
    />)}
    {latest ? <Banner
      closeIcon={null}
      description={<span className="agent-activity-latest__body"><span>Agent 刚刚{latest.summary}</span><DecisionButtons activity={latest} decision={decision} /></span>}
      fullMode={false}
      type="info"
    /> : null}
  </div>;
}

/** A document the Agent archived to Feishu links out to it once its link is known. */
function externalHref(activity: CommandActivityView): string | null {
  const { owner, type, id } = activity.subject;
  return owner === "feishu" && type === "document" && activity.status === "executed" && id.startsWith("https://") ? id : null;
}

function subjectHref(activity: CommandActivityView): string | null {
  if (activity.subject.owner === "work" && activity.subject.type === "issue") return `/tasks/${encodeURIComponent(activity.subject.id)}`;
  if (activity.subject.owner === "reports" && activity.subject.type === "team") return "/reports";
  return null;
}

/** Under an answer: what the run changed or prepared, with confirm, reject or undo in place and a link to the item. */
export function RunResults({ csrfToken, runId }: { csrfToken: string; runId: string }) {
  const query = useQuery({ queryKey: [...activityQueryKey, "run", runId], queryFn: () => activityApi.forRun(runId) });
  const decision = useDecision(csrfToken);
  if (!query.data || query.data.length === 0) return null;
  return <ul aria-label="本次操作结果" className="agent-run-results">
    {[...query.data].reverse().map(activity => {
      const tag = statusTags[activity.status];
      const href = subjectHref(activity);
      return <li className={`agent-run-results__item is-${activity.status}`} key={activity.id}>
        <div className="agent-run-results__main">
          <span className={activity.undoneAt ? "agent-activity-list__undone" : undefined}>{activity.summary}</span>
          {tag ? <Tag color={tag.color} size="small">{tag.label}</Tag> : activity.undoneAt ? <Tag size="small">已撤销</Tag> : <Tag color="green" size="small">已完成</Tag>}
        </div>
        <div className="agent-run-results__actions">
          {href && activity.status !== "rejected" ? <Link to={href}>查看</Link> : null}
          {externalHref(activity) ? <a href={externalHref(activity)!} rel="noreferrer noopener" target="_blank">在飞书中打开</a> : null}
          <DecisionButtons activity={activity} decision={decision} />
        </div>
      </li>;
    })}
  </ul>;
}

/** Recent actions of the current user, executed manually or by the Agent on their behalf. */
export function AgentActivityList({ csrfToken }: { csrfToken: string }) {
  const query = useActivities();
  const decision = useDecision(csrfToken);
  if (query.isPending) return <LoadingPanel rows={3} />;
  if (query.isError) return <ErrorPanel error={query.error} onRetry={() => { void query.refetch(); }} title="无法加载最近操作" />;
  return <section aria-labelledby="agent-activity-title" className="agent-activity-list">
    <h3 id="agent-activity-title">最近操作</h3>
    {query.data.length === 0 ? <p className="agent-activity-list__empty">还没有操作记录。</p> : <ul>
      {query.data.map(activity => {
        const tag = statusTags[activity.status];
        return <li key={activity.id}>
          <div className="agent-activity-list__main">
            <Tag color={activity.via === "agent" ? "violet" : activity.via === "mcp" ? "purple" : "grey"} size="small">{viaLabel(activity.via, activity.client, "手动")}</Tag>
            <span className={activity.undoneAt ? "agent-activity-list__undone" : undefined}>{activity.summary}</span>
            {tag ? <Tag color={tag.color} size="small">{tag.label}</Tag> : null}
            {activity.undoneAt ? <Tag size="small">已撤销</Tag> : null}
          </div>
          <div className="agent-activity-list__meta">
            <time dateTime={activity.createdAt}>{formatDateTime(activity.decidedAt ?? activity.createdAt)}</time>
            <DecisionButtons activity={activity} decision={decision} />
          </div>
        </li>;
      })}
    </ul>}
  </section>;
}
