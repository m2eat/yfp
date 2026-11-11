import type { AutomationAction, AutomationTrigger, AutomationView } from "@yfp/contracts";

import { formatDateTime } from "@/lib/format";

export const runStatus: Record<AutomationView["runs"][number]["status"], { label: string; color: "green" | "red" | "blue" | "grey" }> = {
  running: { label: "运行中", color: "blue" }, succeeded: { label: "成功", color: "green" }, failed: { label: "失败", color: "red" },
  cancelled: { label: "已取消", color: "grey" }, skipped: { label: "跳过", color: "grey" },
};
export const weekdayNames = ["", "一", "二", "三", "四", "五", "六", "日"];
export const roleLabels: Record<string, string> = {
  assignee: "执行人", reviewer: "评审人", tester: "测试人", acceptor: "验收人", releaser: "发布人", creator: "创建人", project_lead: "项目负责人",
  project_managers: "项目管理员", module_owner: "模块负责人", assignee_manager: "执行人的直属上级", actor_manager: "操作人的直属上级",
};
export const eventOptions = [
  { value: "work.issue_blocked", label: "工作项被阻塞" },
  { value: "work.issue_review_pending", label: "工作项提交审核" },
  { value: "work.issue_returned", label: "工作项被退回" },
  { value: "work.assignment_pending", label: "有待确认的安排" },
  { value: "work.create_issue", label: "创建工作项" },
  { value: "work.update_issue", label: "修改工作项" },
  { value: "work.transition_issue", label: "工作项状态变化" },
  { value: "work.move_issue_status", label: "工作项在阶段内换状态" },
  { value: "code.checks_failed", label: "代码检查失败" },
  { value: "reports.submitted", label: "报告提交" },
];

export function triggerText(trigger: AutomationTrigger) {
  if (trigger.kind === "schedule") {
    const days = trigger.weekdays.length === 7 ? "每天" : `每周${trigger.weekdays.map((day) => weekdayNames[day]).join("、")}`;
    return `${days} ${trigger.time}`;
  }
  if (trigger.kind === "monthly") return `每月 ${[...trigger.days].sort((a, b) => a - b).join("、")} 日 ${trigger.time}`;
  if (trigger.kind === "once") return `单次 ${formatDateTime(trigger.at)}`;
  if (trigger.kind === "cron") return `Cron ${trigger.expression}`;
  return `事件：${trigger.types.map((type) => eventOptions.find((option) => option.value === type)?.label ?? type).join("、")}`;
}

export function actionText(action: AutomationAction) {
  return action.kind === "agent" ? `Agent：${action.prompt}` : `通知${action.roles.map((role) => roleLabels[role] ?? role).join("、")}：${action.message}`;
}

/** Agent cost in US dollars; small amounts keep enough digits to be told apart. */
export function formatCost(value: number | null): string {
  if (value === null) return "—";
  return value > 0 && value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

/** Runs and cost over the last 30 days, against the rule's cost cap when it has one. */
export function usageText(automation: Pick<AutomationView, "usage30d" | "action">): { text: string; reached: boolean } {
  const { runs, costUsd } = automation.usage30d;
  const budget = automation.action.kind === "agent" ? automation.action.budgetUsd ?? null : null;
  if (budget === null) return { text: `近 30 天 ${runs} 次${costUsd > 0 ? ` · ${formatCost(costUsd)}` : ""}`, reached: false };
  const reached = costUsd >= budget;
  return { text: `近 30 天 ${runs} 次 · ${formatCost(costUsd)} / 上限 ${formatCost(budget)}${reached ? "（已达上限，暂停运行）" : ""}`, reached };
}
