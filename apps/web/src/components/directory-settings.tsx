import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconRefresh } from "@douyinfe/semi-icons";
import { Banner, Button, Tag, Toast } from "@douyinfe/semi-ui";
import type { DirectorySyncStatus } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { formatDateTime } from "@/lib/format";
import { integrationApi } from "@/lib/integrations-api";
import "./directory-settings.css";

const statusColor = {
  never: "grey",
  queued: "blue",
  running: "blue",
  succeeded: "green",
  incomplete: "orange",
  failed: "red",
  not_configured: "orange",
} as const satisfies Record<DirectorySyncStatus, "blue" | "green" | "grey" | "orange" | "red">;

const statusLabel: Record<DirectorySyncStatus, string> = {
  never: "未同步",
  queued: "已排队",
  running: "同步中",
  succeeded: "已同步",
  incomplete: "同步不完整",
  failed: "同步失败",
  not_configured: "未配置",
};

export function DirectorySettings({ onOpenSettings }: { onOpenSettings?: () => void }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const statusKey = ["directory-sync", session.tenant.id] as const;
  const statusQuery = useQuery({
    queryKey: statusKey,
    queryFn: integrationApi.directoryStatus,
    enabled: session.isAdmin,
    refetchInterval: query => query.state.data?.status === "queued" || query.state.data?.status === "running" ? 1500 : false,
  });
  const lastSuccessAt = statusQuery.data?.lastSuccessAt;
  useEffect(() => {
    if (!lastSuccessAt) return;
    for (const key of ["adminPeople", "profile", "projectMembers", "project-members", "project-member-duties", "thread-members", "session"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  }, [lastSuccessAt, queryClient]);
  const syncDirectory = useMutation({
    mutationFn: () => integrationApi.requestDirectorySync(session.csrfToken),
    onSuccess: status => {
      queryClient.setQueryData(statusKey, status);
      if (status.status === "not_configured") {
        Toast.warning("同步未启动，请先检查飞书应用配置与租户。");
      } else {
        Toast.info("已提交同步请求，完成后人员目录会自动刷新。");
      }
    },
  });

  if (!session.isAdmin) {
    return null;
  }
  if (statusQuery.isPending) {
    return <LoadingPanel rows={3} />;
  }
  if (statusQuery.isError) {
    return <ErrorPanel error={statusQuery.error} onRetry={() => statusQuery.refetch()} title="无法读取飞书目录同步状态" />;
  }

  const status = statusQuery.data;
  const busy = syncDirectory.isPending || status.status === "queued" || status.status === "running";
  return (
    <section aria-labelledby="directory-sync-title" className="directory-sync">
      <header className="directory-sync__header">
        <div className="directory-sync__heading">
          <div className="directory-sync__title-row">
            <h2 id="directory-sync-title">飞书人员同步</h2>
            <Tag color={statusColor[status.status]} type="light">{statusLabel[status.status]}</Tag>
          </div>
          <p>{status.status === "queued" ? "同步请求已排队，等待后台执行。" : status.status === "running" ? "正在读取飞书授权目录，状态会自动更新。" : status.status === "succeeded" ? "已同步应用获准访问的成员，不代表全企业或所有成员都能使用应用。" : status.status === "incomplete" ? "最近一次读取不完整，成员资料未更新。" : status.status === "failed" ? "最近一次成员同步失败。" : status.status === "not_configured" ? "完成飞书通讯录配置后即可同步成员。" : "尚未从飞书同步成员。"}</p>
        </div>
        <div className="directory-sync__actions">
          {onOpenSettings ? <Button onClick={onOpenSettings} theme="borderless">配置飞书</Button> : null}
          <Button disabled={statusQuery.isFetching} onClick={() => void statusQuery.refetch()} theme="outline">刷新状态</Button>
          <Button disabled={busy || !status.configured} icon={<IconRefresh />} loading={busy} onClick={() => syncDirectory.mutate()} theme="solid">
            {status.status === "queued" ? "等待同步" : status.status === "running" ? "同步中" : "从飞书同步人员"}
          </Button>
        </div>
      </header>
      <div className="directory-sync__body">
        {!status.configured ? <Banner bordered closeIcon={null} description="请先完成飞书应用凭据、租户与通讯录权限配置，再同步人员。" fullMode={false} title="尚未配置飞书" type="warning" /> : null}
        {status.error ? <Banner bordered closeIcon={null} description={status.error} fullMode={false} title="同步需要处理" type={status.status === "failed" ? "danger" : "warning"} /> : null}
        {status.status === "incomplete" ? <Banner bordered closeIcon={null} description="此次读取未覆盖完整授权范围，未应用此次结果。请检查通讯录数据权限与分页错误后重试。" fullMode={false} title="未采用不完整目录结果" type="warning" /> : null}
        <p className="directory-sync__risk">同步会更新已有资料；仅在完整读取成功且飞书明确标记离职时才会停用人员。</p>
        <dl aria-label="目录同步概览" className="directory-sync__summary">
          <div><dt>最近请求</dt><dd>{status.lastAttemptAt ? formatDateTime(status.lastAttemptAt) : "从未请求"}</dd></div>
          <div><dt>最近成功</dt><dd>{status.lastSuccessAt ? formatDateTime(status.lastSuccessAt) : "尚未成功同步"}</dd></div>
          <div><dt>已同步范围</dt><dd>{status.lastSuccessAt ? `${status.observedDepartments} 个部门 · ${status.observedUsers} 人` : "尚无同步结果"}</dd></div>
        </dl>
        {syncDirectory.isError ? <Banner bordered description={syncDirectory.error instanceof Error ? syncDirectory.error.message : "无法请求目录同步"} fullMode={false} title="同步请求失败" type="danger" /> : null}
        <details className="directory-sync__details">
          <summary>查看同步范围、记录与离职处理</summary>
          <div className="directory-sync__details-content">
            <p>同步应用通讯录授权范围内的成员姓名、职位和飞书身份。新成员默认为普通成员，不自动加入项目；技能、职责和管理员角色在成员列表中维护。</p>
            <p>只有完整读取成功后才更新资料；未出现在授权范围内的成员不会因此被停用。通讯录授权范围与飞书应用可用范围分别配置，同步成功不等于成员已获准登录或接收通知。</p>
          </div>
        </details>
      </div>
    </section>
  );
}
