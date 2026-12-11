import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Checkbox, Tag, Toast } from "@douyinfe/semi-ui";
import type { AccessTokenAccess, CommandActivityView } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel, PageHeader } from "@/components/states";
import { activityApi } from "@/lib/activity-api";
import { connectionsApi } from "@/lib/connections-api";
import { formatDateTime } from "@/lib/format";
import { viaLabel } from "@/lib/via-label";
import "@/pages/connect-pages.css";

const statusText: Record<CommandActivityView["status"], string> = {
  pending: "等待你确认",
  confirming: "正在执行",
  executed: "已执行",
  rejected: "已拒绝",
  expired: "已过期，未执行",
};

function subjectHref(activity: CommandActivityView): string | null {
  if (activity.subject.owner === "work" && activity.subject.type === "issue") return `/tasks/${encodeURIComponent(activity.subject.id)}`;
  return null;
}

/**
 * `/confirm/:activityId`: where an external Agent (or anyone) sends the person to confirm or reject one operation it
 * prepared. Nothing changes until the person confirms here.
 */
export function ConfirmActivityPage() {
  const { activityId = "" } = useParams();
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ["assistant", "activity", activityId], queryFn: () => connectionsApi.activity(activityId) });
  const decide = useMutation({
    mutationFn: (decision: "confirm" | "reject") => activityApi[decision](session.csrfToken, activityId),
    onSuccess: (activity, decision) => {
      queryClient.setQueryData(["assistant", "activity", activityId], activity);
      if (decision === "confirm") Toast.success(`已执行：${activity.summary}`);
      else Toast.info(`已拒绝：${activity.summary}`);
    },
    onError: error => Toast.error(error instanceof Error ? error.message : "操作未完成，请稍后重试。"),
    onSettled: () => queryClient.invalidateQueries({ predicate: q => ["assistant", "work", "work-context"].includes(String(q.queryKey[0])) }),
  });

  if (query.isPending) return <div className="page-layout page-layout--narrow"><LoadingPanel rows={3} /></div>;
  if (query.isError) return <div className="page-layout page-layout--narrow"><ErrorPanel error={query.error} onRetry={() => void query.refetch()} title="找不到这项待确认操作" /></div>;
  const activity = query.data;
  const href = subjectHref(activity);
  const expired = activity.status === "expired";
  return <div className="page-layout page-layout--narrow connect-page">
    <PageHeader description="外部 Agent 或内置 Agent 准备的操作，在你确认之前不会改变任何数据。" title="确认操作" />
    <section className="connect-page__card" aria-label="待确认操作">
      <div className="connect-page__meta">
        <Tag color={activity.via === "mcp" ? "purple" : "violet"} size="small">{viaLabel(activity.via, activity.client)}</Tag>
        <Tag color={activity.status === "pending" ? "orange" : activity.status === "executed" ? "green" : "grey"} size="small">{statusText[activity.status]}</Tag>
      </div>
      <p className="connect-page__summary">{activity.summary}</p>
      <dl className="connect-page__facts">
        <dt>准备时间</dt><dd>{formatDateTime(activity.createdAt)}</dd>
        {activity.expiresAt ? <><dt>过期时间</dt><dd>{formatDateTime(activity.expiresAt)}</dd></> : null}
        {activity.decidedAt ? <><dt>处理时间</dt><dd>{formatDateTime(activity.decidedAt)}</dd></> : null}
      </dl>
      {expired ? <Banner closeIcon={null} description="请让 Agent 重新准备这项操作。" fullMode={false} title="已过期，没有执行" type="warning" /> : null}
      <div className="connect-page__actions">
        {href && activity.status !== "rejected" ? <Link to={href}>查看工作项</Link> : null}
        {activity.status === "pending" ? <>
          <Button disabled={decide.isPending} onClick={() => decide.mutate("reject")} theme="borderless">拒绝</Button>
          <Button loading={decide.isPending && decide.variables === "confirm"} disabled={decide.isPending} onClick={() => decide.mutate("confirm")} theme="solid">确认执行</Button>
        </> : null}
      </div>
    </section>
  </div>;
}

/**
 * `/oauth/authorize`: the OAuth consent page. An external Agent sends the person here (signing in first if needed);
 * the person sees which client asks, chooses read or read-and-write, and is sent back to the client.
 */
export function OAuthAuthorizePage() {
  const { session } = useWorkspace();
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const request = useMemo(() => Object.fromEntries(params.entries()), [params]);
  const preview = useQuery({ queryKey: ["oauth-authorize", params.toString()], queryFn: () => connectionsApi.authorizePreview(params), retry: false });
  const [write, setWrite] = useState<boolean | null>(null);
  const decide = useMutation({
    mutationFn: (access: AccessTokenAccess | null) => connectionsApi.authorize(session.csrfToken, { request: request as never, access }),
    onSuccess: result => window.location.assign(result.redirectTo),
    onError: error => Toast.error(error instanceof Error ? error.message : "授权未完成，请重试"),
  });

  if (preview.isPending) return <div className="page-layout page-layout--narrow"><LoadingPanel rows={3} /></div>;
  if (preview.isError) return <div className="page-layout page-layout--narrow"><ErrorPanel error={preview.error} title="无法完成授权" /></div>;
  const granted = write ?? preview.data.requestedAccess === "write";
  const redirectHost = (() => { try { return new URL(preview.data.redirectUri).host; } catch { return preview.data.redirectUri; } })();
  return <div className="page-layout page-layout--narrow connect-page">
    <PageHeader description="外部 Agent 将以你的身份、按你当前的权限工作。之后可在“个人设置 › 连接外部 Agent”中随时撤销。" title="授权外部 Agent" />
    <section className="connect-page__card" aria-label="授权请求">
      <p className="connect-page__summary"><strong>{preview.data.clientName}</strong> 请求访问你在 {session.tenant.name} 的工作。</p>
      <p className="connect-page__hint">登录身份：{session.person.name}。授权完成后会回到 {redirectHost}。</p>
      <div className="connect-page__scopes">
        <Checkbox checked disabled>读取：查看工作项、规则、统计与报告{session.capabilities.includes("data.export") ? "" : "（批量分页读取需要“导出数据”能力）"}</Checkbox>
        <Checkbox checked={granted} onChange={event => setWrite(Boolean(event.target.checked))}>
          写入：创建、修改、流转工作项（分派给他人等仍需你在网页确认）
        </Checkbox>
      </div>
      <div className="connect-page__actions">
        <Button disabled={decide.isPending} onClick={() => decide.mutate(null)} theme="borderless">拒绝</Button>
        <Button loading={decide.isPending} onClick={() => decide.mutate(granted ? "write" : "read")} theme="solid">允许</Button>
      </div>
    </section>
  </div>;
}
