import type { ReactNode } from "react";
import { Tooltip } from "@douyinfe/semi-ui";
import type { IssueDeliverableStageCount, IssueStageTimelineView, IssueStageVisitView, IssueTimelineHandler, IssueTimelinePlanSource, IssueTimelineTone, IssueTimelineView } from "@yfp/contracts";

import "./issue-stage-bar.css";

/** "3 天 4 小时", "5 小时", "12 分钟"; null reads as unknown. */
export function formatStay(seconds: number | null): string {
  if (seconds === null) return "未知";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${Math.max(minutes, 1)} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days} 天 ${hours % 24} 小时` : `${days} 天`;
}

const shortDate = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit" });
const shortDateTime = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
/** A calendar date reads as that day; an instant in local time. */
function planDate(value: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? shortDate.format(new Date(`${value}T12:00:00`)) : shortDateTime.format(new Date(value));
}
function moment(value: string | null): string {
  return value ? shortDateTime.format(new Date(value)) : "早于记录";
}

const planSourceLabels: Record<IssueTimelinePlanSource, string> = {
  plannedStart: "计划开始", plannedEnd: "计划结束", committedDueAt: "承诺截止", targetDate: "目标日期",
};
export const toneLabels: Record<IssueTimelineTone, string> = {
  on_time: "按时", overdue: "超期", current: "当前", not_started: "未开始", muted: "跳过或未经过",
};

function handlerText(handler: IssueTimelineHandler): string | null {
  if (!handler.role) return null;
  const person = handler.personName ?? (handler.personId ? "成员" : "待认领");
  return `${handler.roleLabel ?? ""} · ${person}${handler.source === "current" && handler.personId ? "（现任）" : ""}`;
}

function planText(stage: IssueStageTimelineView): string | null {
  const { start, end, endSource } = stage.plan;
  if (!end) return null;
  const finishing = stage.stage === "done" ? "前完成" : "前离开";
  return start && stage.stage === "active" ? `计划 ${planDate(start)} — ${planDate(end)}` : `${endSource ? planSourceLabels[endSource] : "计划"} ${planDate(end)}${finishing}`;
}

function visitText(visit: IssueStageVisitView): string {
  return `${moment(visit.enteredAt)} → ${visit.leftAt ? moment(visit.leftAt) : "至今"}（${formatStay(visit.seconds)}）${visit.sentBack ? " · 被打回" : ""}`;
}

function actualText(stage: IssueStageTimelineView): string | null {
  const first = stage.visits[0];
  if (!first) return stage.state === "unknown" ? "早于记录，未知" : null;
  const last = stage.visits.at(-1)!;
  if (stage.state === "current" && stage.visits.length === 1) return `${moment(first.enteredAt)} 进入`;
  return `${moment(first.enteredAt)} → ${last.leftAt ? moment(last.leftAt) : "至今"}`;
}

/**
 * The seven stages side by side: who handles each, plan against actual entry and exit, and a color for how each reads
 * against its plan. Narrow screens scroll it sideways. `gate` shows under the current stage; `deliverables` adds how
 * many of a stage's deliverables are met, on stages that have any.
 */
export function IssueStageBar({ timeline, gate, deliverables }: { timeline: IssueTimelineView; gate?: ReactNode; deliverables?: IssueDeliverableStageCount[] }) {
  return <section aria-label="阶段进度" className="issue-stage-bar">
    <ol className="issue-stage-bar__track">
      {timeline.stages.map(stage => {
        const handler = handlerText(stage.handler);
        const plan = planText(stage);
        const actual = actualText(stage);
        const delivered = deliverables?.find(count => count.stage === stage.stage);
        const detail = stage.visits.length > 0 ? <div className="issue-stage-bar__tip">
          <strong>{stage.label}</strong>
          <ul>{stage.visits.map((visit, index) => <li key={index}>第 {index + 1} 次：{visitText(visit)}{visit.statuses.length > 1 ? ` · ${visit.statuses.map(status => status.name).join(" → ")}` : ""}</li>)}</ul>
          {stage.overdue ? <p>超期：{stage.state === "current" ? "已超过计划仍在此阶段" : stage.stage === "done" ? "完成晚于计划" : "离开晚于计划"}</p> : null}
        </div> : null;
        const body = <div className="issue-stage-bar__body">
          <div className="issue-stage-bar__name">
            <span>{stage.label}</span>
            {stage.visits.length > 1 ? <span className="issue-stage-bar__count">进入 {stage.visits.length} 次</span> : null}
          </div>
          {handler ? <div className="issue-stage-bar__line">{handler}</div> : null}
          {plan ? <div className="issue-stage-bar__line">{plan}</div> : null}
          {actual ? <div className="issue-stage-bar__line">实际 {actual}</div> : null}
          {stage.totalSeconds !== null && stage.state !== "current" ? <div className="issue-stage-bar__line">停留 {formatStay(stage.totalSeconds)}</div> : null}
          {stage.state === "current" ? <div className="issue-stage-bar__line">已停留 {formatStay(timeline.current.seconds)}</div> : null}
          {stage.state === "skipped" ? <div className="issue-stage-bar__line">未经过</div> : null}
          {delivered ? <div className="issue-stage-bar__line" data-met={delivered.requiredSatisfied === delivered.required || undefined}
            title={delivered.required ? `必填 ${delivered.requiredSatisfied}/${delivered.required} 已满足` : undefined}>交付物 {delivered.satisfied}/{delivered.total}</div> : null}
        </div>;
        return <li aria-current={stage.state === "current" ? "step" : undefined} className="issue-stage-bar__stage" data-state={stage.state} data-tone={stage.tone} key={stage.stage}
          title={detail ? undefined : `${stage.label}：${toneLabels[stage.tone]}`}>
          <span aria-label={toneLabels[stage.tone]} className="issue-stage-bar__mark" role="img" />
          {detail ? <Tooltip content={detail} position="bottom">{body}</Tooltip> : body}
          {stage.state === "current" && gate ? <div className="issue-stage-bar__gate">{gate}</div> : null}
        </li>;
      })}
    </ol>
    <p className="issue-stage-bar__legend">
      {(["on_time", "overdue", "current", "not_started", "muted"] as const).map(tone => <span data-tone={tone} key={tone}><i />{toneLabels[tone]}</span>)}
      <span className="issue-stage-bar__note">超期：离开晚于计划，或仍在该阶段且已过计划。{timeline.historyComplete ? "" : " 部分记录早于状态历史，计为未知。"}</span>
    </p>
  </section>;
}
