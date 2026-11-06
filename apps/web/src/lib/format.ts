import type {
  AssignmentStatus,
  CapacityView,
  IssueStatus,
  IssueView,
  RunStatus,
} from "@yfp/contracts";

const dateFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "short",
  day: "numeric",
});

const dateTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function formatDate(value: string | null): string {
  if (!value) {
    return "未设定";
  }
  return dateFormatter.format(new Date(`${value.slice(0, 10)}T12:00:00`));
}

export function formatDateTime(value: string | null): string {
  if (!value) {
    return "未设定";
  }
  return dateTimeFormatter.format(new Date(value));
}

export function formatHours(value: number | null): string {
  if (value === null) {
    return "未知";
  }
  return `${Number.isInteger(value) ? value : value.toFixed(1)} 小时`;
}

export function mondayFor(date = new Date()): string {
  const monday = new Date(date);
  monday.setHours(12, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}

export function issueStatusLabel(status: IssueStatus): string {
  const labels: Record<IssueStatus, string> = {
    triage: "待分诊",
    backlog: "待规划",
    planned: "已计划",
    active: "进行中",
    review: "待评审",
    done: "已完成",
    cancelled: "已取消",
  };
  return labels[status];
}

export function assignmentStatusLabel(status: AssignmentStatus | null): string | null {
  if (!status) {
    return null;
  }
  const labels: Record<AssignmentStatus, string> = {
    pending_ack: "待成员确认",
    accepted: "已承诺",
    conflict: "存在冲突",
  };
  return labels[status];
}

export function runStatusLabel(status: RunStatus): string {
  const labels: Record<RunStatus, string> = {
    queued: "排队中",
    running: "运行中",
    succeeded: "已完成",
    failed: "失败",
    cancelled: "已取消",
  };
  return labels[status];
}


export function isOverdue(issue: IssueView, now = new Date()): boolean {
  if (issue.status === "done" || issue.status === "cancelled") {
    return false;
  }
  const dueAt = issue.committedDueAt ?? issue.targetDate;
  return dueAt !== null && new Date(dueAt).getTime() < now.getTime();
}

export function capacitySummary(capacity: CapacityView): string {
  if (!capacity.known) {
    return "容量未知或已过期";
  }
  return `可用 ${formatHours(capacity.availableHours)} · 已占用（含暂定/确认） ${formatHours(capacity.allocatedHours)} · 剩余 ${formatHours(capacity.remainingHours)}`;
}

export function dueAtInWeek(dueAt: string, weekStart: string): boolean {
  const date = dueAt.slice(0, 10);
  const start = new Date(`${weekStart}T00:00:00+08:00`);
  const end = new Date(start);
  end.setDate(start.getDate() + 7);
  const candidate = new Date(`${date}T00:00:00+08:00`);
  return candidate >= start && candidate < end;
}

export function toShanghaiIso(localDateTime: string): string {
  return `${localDateTime.length === 16 ? `${localDateTime}:00` : localDateTime}+08:00`;
}
