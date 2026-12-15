import { useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Button, Tooltip } from "@douyinfe/semi-ui";
import { IconChevronDown, IconChevronUp } from "@douyinfe/semi-icons";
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

const EXPANDED_KEY = "yfp.issue-stage-bar.expanded";
function readExpanded(): boolean {
  try { return localStorage.getItem(EXPANDED_KEY) === "1"; } catch { return false; }
}
function saveExpanded(value: boolean): void {
  try { localStorage.setItem(EXPANDED_KEY, value ? "1" : "0"); } catch { /* The toggle still works for this view. */ }
}

/** Every line a stage is read for, in display order. */
function stageLines(stage: IssueStageTimelineView, timeline: IssueTimelineView, delivered: IssueDeliverableStageCount | undefined): string[] {
  const handler = handlerText(stage.handler);
  const plan = planText(stage);
  const actual = actualText(stage);
  return [
    handler,
    plan,
    actual ? `实际 ${actual}` : null,
    stage.totalSeconds !== null && stage.state !== "current" ? `停留 ${formatStay(stage.totalSeconds)}` : null,
    stage.state === "current" ? `已停留 ${formatStay(timeline.current.seconds)}` : null,
    stage.state === "skipped" ? "未经过" : null,
    delivered ? `交付物 ${delivered.satisfied}/${delivered.total}` : null,
  ].filter((line): line is string => Boolean(line));
}

/**
 * The seven stages as a compact stepper that always fits its container: one mark and name per stage, the full facts of a
 * stage on hover, and the current stage's facts in one line under the track. "阶段详情" opens the full grid (who
 * handles each stage, plan against actual, stays) and the colour legend; the choice is remembered per browser.
 * `gate` shows next to the current stage's facts; `deliverables` adds how many of a stage's deliverables are met.
 */
export function IssueStageBar({ timeline, gate, deliverables }: { timeline: IssueTimelineView; gate?: ReactNode; deliverables?: IssueDeliverableStageCount[] }) {
  const [expanded, setExpanded] = useState(readExpanded);
  const toggle = () => setExpanded(value => { saveExpanded(!value); return !value; });
  const current = timeline.stages.find(stage => stage.state === "current");
  const currentLines = current ? stageLines(current, timeline, deliverables?.find(count => count.stage === current.stage)) : [];
  return <section aria-label="阶段进度" className={`issue-stage-bar${expanded ? " issue-stage-bar--expanded" : ""}`}>
    <ol className="issue-stage-bar__track" style={{ "--stage-count": timeline.stages.length } as CSSProperties}>
      {timeline.stages.map(stage => {
        const delivered = deliverables?.find(count => count.stage === stage.stage);
        const lines = stageLines(stage, timeline, delivered);
        const tip = <div className="issue-stage-bar__tip">
          <strong>{stage.label} · {toneLabels[stage.tone]}</strong>
          {lines.length ? <p>{lines.join(" · ")}</p> : null}
          {stage.visits.length > 0 ? <ul>{stage.visits.map((visit, index) => <li key={index}>第 {index + 1} 次：{visitText(visit)}{visit.statuses.length > 1 ? ` · ${visit.statuses.map(status => status.name).join(" → ")}` : ""}</li>)}</ul> : null}
          {stage.overdue ? <p>超期：{stage.state === "current" ? "已超过计划仍在此阶段" : stage.stage === "done" ? "完成晚于计划" : "离开晚于计划"}</p> : null}
        </div>;
        const body = <div className="issue-stage-bar__body" tabIndex={expanded ? undefined : 0}>
          <span aria-label={toneLabels[stage.tone]} className="issue-stage-bar__mark" role="img" />
          <div className="issue-stage-bar__name">
            <span>{stage.label}</span>
            {stage.visits.length > 1 ? <span className="issue-stage-bar__count">×{stage.visits.length}</span> : null}
          </div>
          {expanded ? lines.map((line, index) => <div className="issue-stage-bar__line" key={index}>{line}</div>) : null}
        </div>;
        return <li aria-current={stage.state === "current" ? "step" : undefined} className="issue-stage-bar__stage" data-state={stage.state} data-tone={stage.tone} key={stage.stage}>
          <Tooltip content={tip} position="bottom">{body}</Tooltip>
        </li>;
      })}
    </ol>
    <div className="issue-stage-bar__summary">
      {current ? <p className="issue-stage-bar__current"><strong>{current.label}</strong>{currentLines.length ? ` · ${currentLines.join(" · ")}` : null}</p> : <p className="issue-stage-bar__current" />}
      {gate ? <div className="issue-stage-bar__gate">{gate}</div> : null}
      <Button aria-expanded={expanded} className="issue-stage-bar__toggle" icon={expanded ? <IconChevronUp /> : <IconChevronDown />} iconPosition="right" onClick={toggle} size="small" theme="borderless" type="tertiary">阶段详情</Button>
    </div>
    {expanded ? <p className="issue-stage-bar__legend">
      {(["on_time", "overdue", "current", "not_started", "muted"] as const).map(tone => <span data-tone={tone} key={tone}><i />{toneLabels[tone]}</span>)}
      <span className="issue-stage-bar__note">超期：离开晚于计划，或仍在该阶段且已过计划。{timeline.historyComplete ? "" : " 部分记录早于状态历史，计为未知。"}</span>
    </p> : null}
  </section>;
}
