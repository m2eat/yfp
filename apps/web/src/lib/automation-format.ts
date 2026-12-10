import { automationEventOptions, automationRecipientRoleLabels, describeAutomationAction, describeDueTrigger, describeFieldChangedTrigger, type AutomationAction, type AutomationTrigger, type AutomationView } from "@yfp/contracts";

import { formatDateTime } from "@/lib/format";

export const runStatus: Record<AutomationView["runs"][number]["status"], { label: string; color: "green" | "red" | "blue" | "grey" }> = {
  running: { label: "运行中", color: "blue" }, succeeded: { label: "成功", color: "green" }, failed: { label: "失败", color: "red" },
  cancelled: { label: "已取消", color: "grey" }, skipped: { label: "跳过", color: "grey" },
};
export const weekdayNames = ["", "一", "二", "三", "四", "五", "六", "日"];
export const roleLabels: Record<string, string> = automationRecipientRoleLabels;
export const eventOptions = automationEventOptions.map((option) => ({ ...option }));

export function triggerText(trigger: AutomationTrigger, names: ReadonlyMap<string, string> = new Map()) {
  if (trigger.kind === "due") return describeDueTrigger(trigger, (id) => names.get(id));
  if (trigger.kind === "field_changed") return describeFieldChangedTrigger(trigger.fields);
  if (trigger.kind === "schedule") {
    const days = trigger.weekdays.length === 7 ? "每天" : `每周${trigger.weekdays.map((day) => weekdayNames[day]).join("、")}`;
    return `${days} ${trigger.time}`;
  }
  if (trigger.kind === "monthly") return `每月 ${[...trigger.days].sort((a, b) => a - b).join("、")} 日 ${trigger.time}`;
  if (trigger.kind === "once") return `单次 ${formatDateTime(trigger.at)}`;
  if (trigger.kind === "cron") return `Cron ${trigger.expression}`;
  return `事件：${trigger.types.map((type) => eventOptions.find((option) => option.value === type)?.label ?? type).join("、")}`;
}

/** A rule's actions in plain words, numbered when there are several; `names` turns ids into names where known. */
export function actionsText(actions: AutomationAction[], names: ReadonlyMap<string, string> = new Map()) {
  const described = actions.map((action) => describeAutomationAction(action, (id) => names.get(id)));
  return described.length === 1 ? described[0]! : described.map((text, index) => `${index + 1}. ${text}`).join("；");
}

/** Agent cost in US dollars; small amounts keep enough digits to be told apart. */
export function formatCost(value: number | null): string {
  if (value === null) return "—";
  return value > 0 && value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

/** Runs and cost over the last 30 days, against the rule's cost cap when it has one. */
export function usageText(automation: Pick<AutomationView, "usage30d" | "actions">): { text: string; reached: boolean } {
  const { runs, costUsd } = automation.usage30d;
  const agent = automation.actions.find((action) => action.kind === "agent");
  const budget = agent?.kind === "agent" ? agent.budgetUsd ?? null : null;
  if (budget === null) return { text: `近 30 天 ${runs} 次${costUsd > 0 ? ` · ${formatCost(costUsd)}` : ""}`, reached: false };
  const reached = costUsd >= budget;
  return { text: `近 30 天 ${runs} 次 · ${formatCost(costUsd)} / 上限 ${formatCost(budget)}${reached ? "（已达上限，暂停运行）" : ""}`, reached };
}
