import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Banner, Select, Switch, Tag, Toast } from "@douyinfe/semi-ui";
import type { ScheduledJobHealth, ScheduledJobView } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

const healthLabels: Record<ScheduledJobHealth, { label: string; color: "green" | "red" | "orange" | "grey" }> = {
  ok: { label: "正常", color: "green" },
  failing: { label: "最近一次失败", color: "red" },
  stale: { label: "可能已停止", color: "orange" },
  never: { label: "尚未运行", color: "grey" },
  off: { label: "已关闭", color: "grey" },
};

const hourOptions = [6, 7, 8, 9, 10, 11].map((hour) => ({ value: hour, label: `${hour}:00` }));

function DigestSettings({ job }: { job: ScheduledJobView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (next: { enabled: boolean; hour: number }) => api.updateScheduledJobSettings(job.key, session.csrfToken, { version: job.settings!.version, ...next }),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ["scheduledJobs"] }); Toast.success("已保存"); },
    onError: (failure) => Toast.error(failure instanceof Error ? failure.message : "保存失败"),
  });
  const settings = job.settings!;
  return <div className="flex flex-wrap items-center gap-3 text-sm">
    <label className="flex items-center gap-2">
      <Switch aria-label="开启晨间摘要" checked={settings.enabled} loading={save.isPending} onChange={(enabled) => save.mutate({ enabled, hour: settings.hour })} size="small" />
      {settings.enabled ? "已开启" : "已关闭"}
    </label>
    <label className="flex items-center gap-2">
      发送时间
      <Select disabled={!settings.enabled || save.isPending} onChange={(hour) => save.mutate({ enabled: settings.enabled, hour: Number(hour) })} optionList={hourOptions} size="small" style={{ width: 100 }} value={settings.hour} />
      <span className="text-xs text-muted-foreground">起两小时内，按组织时区</span>
    </label>
  </div>;
}

function JobCard({ job }: { job: ScheduledJobView }) {
  const health = healthLabels[job.health];
  return <article className="grid gap-2 rounded-lg border p-3" style={{ borderColor: "var(--semi-color-border)" }}>
    <div className="flex flex-wrap items-center gap-2">
      <strong>{job.name}</strong>
      <Tag color={health.color} size="small">{health.label}</Tag>
      <span className="text-xs text-muted-foreground">{job.cadence}</span>
    </div>
    <p className="text-sm text-muted-foreground">{job.description}</p>
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
      <span>上次运行 {job.lastRunAt ? formatDateTime(job.lastRunAt) : "—"}</span>
      <span>下次运行 {job.nextRunAt ? formatDateTime(job.nextRunAt) : "—"}</span>
      {job.health === "stale" && job.lastSucceededAt ? <span>上次成功 {formatDateTime(job.lastSucceededAt)}</span> : null}
      {job.failedJobs24h > 0 ? <span style={{ color: "var(--semi-color-danger)" }}>24 小时内本组织失败 {job.failedJobs24h} 次</span> : null}
    </div>
    {job.summary ? <p className="text-sm">{job.summary}</p> : null}
    {job.health === "failing" && job.lastDetail
      ? <Banner bordered closeIcon={null} description={`${job.consecutiveFailures > 1 ? `已连续失败 ${job.consecutiveFailures} 次：` : ""}${job.lastDetail}`} fullMode={false} type="danger" />
      : job.health === "stale"
        ? <Banner bordered closeIcon={null} description="已超过三个周期没有运行，请检查后台 Worker 是否在运行。" fullMode={false} type="warning" />
        : job.lastDetail ? <span className="text-xs text-muted-foreground">上次结果：{job.lastDetail}</span> : null}
    {job.settings ? <DigestSettings job={job} /> : null}
    {job.configureAt ? <Link className="text-sm" to={job.configureAt.href}>{job.configureAt.label}</Link> : null}
  </article>;
}

/** Built-in scheduled jobs: whether each runs on time, what it does for this organization, and its settings. */
export function ScheduledJobSettings() {
  const jobs = useQuery({ queryKey: ["scheduledJobs"], queryFn: api.scheduledJobs, refetchInterval: 60_000 });
  if (jobs.isPending) return <LoadingPanel rows={4} />;
  if (jobs.isError) return <ErrorPanel error={jobs.error} onRetry={() => jobs.refetch()} title="无法加载定时任务" />;
  const groups = [
    { id: "business", title: "业务任务", jobs: jobs.data.filter((job) => job.group === "business") },
    { id: "system", title: "系统任务", jobs: jobs.data.filter((job) => job.group === "system") },
  ];
  const unhealthy = jobs.data.filter((job) => job.health === "failing" || job.health === "stale");
  return <section aria-labelledby="scheduled-jobs-title" className="administration-surface">
    <header className="administration-surface__header">
      <div className="administration-surface__heading">
        <h2 id="scheduled-jobs-title">内置定时任务</h2>
        <p>由后台 Worker 按时唤醒。运行时间与结果为整个部署共用；“本组织失败”只统计本组织的作业。成员创建的自动化在「自动化」页签管理。</p>
      </div>
    </header>
    {unhealthy.length > 0 ? <div className="px-4 pt-4"><Banner bordered closeIcon={null} description={`${unhealthy.map((job) => job.name).join("、")} 运行异常。`} fullMode={false} type="warning" /></div> : null}
    {groups.map((group) => <div className="grid gap-3 p-4" key={group.id}>
      <h3 className="text-sm font-semibold">{group.title}</h3>
      {group.jobs.map((job) => <JobCard job={job} key={job.key} />)}
    </div>)}
  </section>;
}
