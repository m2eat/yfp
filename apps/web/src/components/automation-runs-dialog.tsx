import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Button, Modal, Select, Tag } from "@douyinfe/semi-ui";
import { automationRunStatuses, type AutomationRunView } from "@yfp/contracts";

import { ErrorPanel, LoadingPanel } from "@/components/states";
import { api } from "@/lib/api";
import { formatCost, runStatus } from "@/lib/automation-format";
import { formatDateTime } from "@/lib/format";
import { modalBodyStyle } from "@/lib/form";

const triggerLabels: Record<AutomationRunView["trigger"], string> = { schedule: "定时", event: "事件", manual: "手动" };

function RunList({ automationId, status }: { automationId: string; status: string }) {
  const runs = useInfiniteQuery({
    queryKey: ["automationRuns", automationId, status],
    queryFn: ({ pageParam }) => api.automationRuns(automationId, { status: status === "all" ? undefined : status, cursor: pageParam ?? undefined }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });
  if (runs.isPending) return <LoadingPanel rows={4} />;
  if (runs.isError) return <ErrorPanel error={runs.error} onRetry={() => runs.refetch()} title="无法加载运行记录" />;
  const items = runs.data.pages.flatMap((page) => page.items);
  if (items.length === 0) return <p className="text-sm text-muted-foreground">没有符合条件的运行记录。</p>;
  return <div className="grid gap-2">
    <ul className="grid gap-2">
      {items.map((run) => <li className="grid gap-1 rounded-md border p-2 text-sm" key={run.id} style={{ borderColor: "var(--semi-color-border)" }}>
        <div className="flex flex-wrap items-center gap-2">
          <Tag color={runStatus[run.status].color} size="small">{runStatus[run.status].label}</Tag>
          <span>{formatDateTime(run.startedAt)}</span>
          <span className="text-xs text-muted-foreground">{triggerLabels[run.trigger]}</span>
          {run.costUsd !== null ? <span className="text-xs text-muted-foreground">费用 {formatCost(run.costUsd)}</span> : null}
        </div>
        {run.detail ? <p className="text-xs text-muted-foreground" style={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>{run.detail}</p> : null}
      </li>)}
    </ul>
    {runs.hasNextPage ? <Button loading={runs.isFetchingNextPage} onClick={() => void runs.fetchNextPage()} theme="borderless">加载更多</Button> : null}
  </div>;
}

/** Every run of one automation, newest first, filterable by outcome; records older than 90 days are cleaned up. */
export function AutomationRunsDialog({ automationId, name }: { automationId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("all");
  return <>
    <Button onClick={() => setOpen(true)} size="small" theme="borderless">全部记录</Button>
    <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={() => setOpen(false)} title={`「${name}」运行记录`} visible={open} width="min(640px, calc(100vw - 32px))">
      <div className="grid gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select onChange={(value) => setStatus(String(value))} optionList={[{ value: "all", label: "全部结果" }, ...automationRunStatuses.map((value) => ({ value, label: runStatus[value].label }))]} size="small" style={{ width: 140 }} value={status} />
          <span className="text-xs text-muted-foreground">保留最近 90 天</span>
        </div>
        {open ? <RunList automationId={automationId} status={status} /> : null}
      </div>
    </Modal>
  </>;
}
