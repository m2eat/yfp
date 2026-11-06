import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Tag, Toast } from "@douyinfe/semi-ui";
import type { CommandActivityView } from "@yfp/contracts";

import { ErrorPanel, LoadingPanel } from "@/components/states";
import { activityApi, activityQueryKey } from "@/lib/activity-api";
import { isApiClientError } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import "@/components/agent-activity.css";

function useUndo(csrfToken: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (activity: CommandActivityView) => activityApi.undo(csrfToken, activity.id),
    onSuccess: activity => Toast.success(`已撤销：${activity.summary}`),
    onError: error => Toast.error(isApiClientError(error) || error instanceof Error ? error.message : "撤销未完成，请稍后重试。"),
    // Undo changes business facts, so every work view must reload.
    onSettled: () => queryClient.invalidateQueries({ predicate: query => ["assistant", "work", "work-context"].includes(String(query.queryKey[0])) }),
  });
}

/** The Agent's latest action, shown above the composer while it can still be undone. */
export function LatestAgentAction({ csrfToken }: { csrfToken: string }) {
  const query = useQuery({ queryKey: activityQueryKey, queryFn: () => activityApi.list(20) });
  const undo = useUndo(csrfToken);
  const latest = query.data?.find(activity => activity.undoable);
  if (!latest) return null;
  return <Banner
    className="agent-activity-latest"
    closeIcon={null}
    description={<span className="agent-activity-latest__body">
      <span>Agent 刚刚{latest.summary}</span>
      <Button loading={undo.isPending} onClick={() => undo.mutate(latest)} size="small" theme="borderless">撤销</Button>
    </span>}
    fullMode={false}
    type="info"
  />;
}

/** Recent actions executed by the current user, through the UI or by the Agent on their behalf. */
export function AgentActivityList({ csrfToken }: { csrfToken: string }) {
  const query = useQuery({ queryKey: activityQueryKey, queryFn: () => activityApi.list(20) });
  const undo = useUndo(csrfToken);
  if (query.isPending) return <LoadingPanel rows={3} />;
  if (query.isError) return <ErrorPanel error={query.error} onRetry={() => { void query.refetch(); }} title="无法加载最近操作" />;
  return <section aria-labelledby="agent-activity-title" className="agent-activity-list">
    <h3 id="agent-activity-title">最近操作</h3>
    {query.data.length === 0 ? <p className="agent-activity-list__empty">还没有操作记录。</p> : <ul>
      {query.data.map(activity => <li key={activity.id}>
        <div className="agent-activity-list__main">
          <Tag color={activity.via === "agent" ? "violet" : "grey"} size="small">{activity.via === "agent" ? "Agent" : "手动"}</Tag>
          <span className={activity.undoneAt ? "agent-activity-list__undone" : undefined}>{activity.summary}</span>
          {activity.undoneAt ? <Tag size="small">已撤销</Tag> : null}
        </div>
        <div className="agent-activity-list__meta">
          <time dateTime={activity.createdAt}>{formatDateTime(activity.createdAt)}</time>
          {activity.undoable ? <Button loading={undo.isPending && undo.variables?.id === activity.id} onClick={() => undo.mutate(activity)} size="small" theme="borderless">撤销</Button> : null}
        </div>
      </li>)}
    </ul>}
  </section>;
}
