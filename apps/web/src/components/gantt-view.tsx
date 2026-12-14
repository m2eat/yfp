import { useState } from "react";
import { Button, Pagination } from "@douyinfe/semi-ui";
import { IconCalendarClock, IconChevronDown, IconChevronUp, IconLink } from "@douyinfe/semi-icons";

import { formatDate } from "@/lib/format";
import type { WorkItem, WorkQueryResult, WorkStatus } from "@/lib/work-api";
import type { GanttScale } from "@/lib/work-query";
import type { MilestoneView } from "@yfp/contracts";

const DAY_MS = 86_400_000;
const statusLabels: Record<WorkStatus, string> = {
  triage: "待分诊",
  backlog: "待规划",
  planned: "已计划",
  active: "进行中",
  review: "待评审",
  done: "已完成",
  cancelled: "已取消",
};

function localDate(value: string): Date {
  return new Date(`${value.slice(0, 10)}T12:00:00`);
}

function dateString(value: Date): string {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

function shiftWindow(start: string, end: string, scale: GanttScale, direction: -1 | 1) {
  const nextStart = localDate(start);
  const nextEnd = localDate(end);
  const shift = scale === "month" ? 31 : 7;
  nextStart.setDate(nextStart.getDate() + shift * direction);
  nextEnd.setDate(nextEnd.getDate() + shift * direction);
  return { start: dateString(nextStart), end: dateString(nextEnd) };
}

function dayDistance(left: Date, right: Date): number {
  return Math.round((right.getTime() - left.getTime()) / DAY_MS);
}

function barColor(item: WorkItem): string {
  if (item.blockedReason) return "var(--semi-color-danger)";
  if (item.status === "done") return "var(--semi-color-success)";
  if (item.status === "review") return "var(--semi-color-warning)";
  return "var(--semi-color-primary)";
}

function ScheduleBar({ item, start, totalDays, onOpenDetail }: {
  item: WorkItem;
  start: Date;
  totalDays: number;
  onOpenDetail: (id: string) => void;
}) {
  if (!item.plannedStart || !item.plannedEnd) return null;
  const startOffset = Math.max(0, dayDistance(start, localDate(item.plannedStart)));
  const endOffset = Math.min(totalDays - 1, Math.max(0, dayDistance(start, localDate(item.plannedEnd))));
  const duration = Math.max(1, endOffset - startOffset + 1);
  return <Button aria-label={`打开 ${item.title}`} title={`${item.title} · ${formatDate(item.plannedStart)} — ${formatDate(item.plannedEnd)}`} className="work-gantt__bar" onClick={() => onOpenDetail(item.id)} style={{ background: barColor(item), left: `${startOffset / totalDays * 100}%`, width: `${duration / totalDays * 100}%` }} theme="borderless">{item.title}</Button>;
}

const GANTT_MIN_DAY_WIDTH = 44;
const GANTT_FLAG_MAX_WIDTH = 160;
const milestoneToneLabels = { on_track: "正常", at_risk: "有风险", overdue: "已逾期", closed: "已关闭", done: "已达成", cancelled: "已取消" } as const;

/** Today line and milestone due-date lines over the timeline; milestones outside the window are left out. */
function TimelineMarkers({ start, totalDays, milestones }: { start: Date; totalDays: number; milestones: MilestoneView[] }) {
  const at = (date: Date) => dayDistance(start, date);
  const left = (offset: number) => `${(offset + 0.5) / totalDays * 100}%`;
  const today = at(localDate(dateString(new Date())));
  const visible = milestones
    .filter(milestone => milestone.status !== "cancelled")
    .map(milestone => ({ milestone, offset: at(localDate(milestone.dueDate)) }))
    .filter(({ offset }) => offset >= 0 && offset < totalDays)
    .sort((a, b) => a.offset - b.offset);
  // Flags close in time would cover each other: stack each into the first row whose previous flag ends before it starts,
  // measured at the narrowest day width the timeline allows.
  const laneEnds: number[] = [];
  const lanes = visible.map(({ milestone, offset }) => {
    const x = (offset + 0.5) * GANTT_MIN_DAY_WIDTH;
    const width = Math.min(GANTT_FLAG_MAX_WIDTH, 24 + milestone.name.length * 11);
    let lane = laneEnds.findIndex(end => end + 4 <= x);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = x + width;
    return lane;
  });
  return <div className="work-gantt__markers">
    {today >= 0 && today < totalDays ? <span className="work-gantt__today" style={{ left: left(today) }} title="今天" /> : null}
    {visible.map(({ milestone, offset }, index) => {
      const tone = milestone.status === "open" ? milestone.risk : milestone.status;
      const progress = milestone.totalIssues ? ` · 完成 ${Math.round(milestone.doneIssues / milestone.totalIssues * 100)}%` : "";
      return <span className={`work-gantt__milestone work-gantt__milestone--${tone}`} key={milestone.id} style={{ left: left(offset) }}>
        <span className="work-gantt__milestone-flag" style={{ top: 2 + lanes[index]! * 20 }} title={`里程碑 ${milestone.name} · ${formatDate(milestone.dueDate)} · ${milestoneToneLabels[tone]}${progress}`}><i aria-hidden="true" />{milestone.name}</span>
      </span>;
    })}
  </div>;
}

export function GanttView({ milestones = [], scheduled, scheduledPage, unscheduled, unscheduledPage, window, scale, earliestPlannedStart, canSchedule, onWindowChange, onToday, onScheduledPageChange, onUnscheduledPageChange, onOpenDetail, onSchedule }: {
  scheduled: WorkQueryResult;
  scheduledPage: number;
  unscheduled: WorkQueryResult;
  unscheduledPage: number;
  window: { start: string; end: string };
  scale: GanttScale;
  earliestPlannedStart: string | null;
  canSchedule: boolean;
  onWindowChange: (start: string, end: string, scale: GanttScale) => void;
  onToday: () => void;
  onScheduledPageChange: (page: number) => void;
  onUnscheduledPageChange: (page: number) => void;
  onOpenDetail: (id: string) => void;
  onSchedule: (item: WorkItem) => void;
  milestones?: MilestoneView[];
}) {
  const [unplannedOpen, setUnplannedOpen] = useState(true);
  const rangeStart = localDate(window.start);
  const rangeEnd = localDate(window.end);
  const totalDays = Math.max(1, dayDistance(rangeStart, rangeEnd) + 1);
  const days = Array.from({ length: totalDays }, (_, index) => {
    const day = new Date(rangeStart);
    day.setDate(day.getDate() + index);
    return day;
  });
  const moveWindow = (direction: -1 | 1) => {
    const next = shiftWindow(window.start, window.end, scale, direction);
    onWindowChange(next.start, next.end, scale);
  };
  const changeScale = (nextScale: GanttScale) => {
    const start = localDate(window.start);
    const end = new Date(start);
    end.setDate(end.getDate() + (nextScale === "month" ? 30 : 13));
    onWindowChange(dateString(start), dateString(end), nextScale);
  };


  return <div className="work-gantt-view">
    <div className="work-gantt-controls">
      <div className="work-gantt-controls__range"><strong>{formatDate(window.start)} — {formatDate(window.end)}</strong><span>已排期 {scheduled.total} 项 · 未排期 {unscheduled.total} 项</span></div>
      <div className="work-gantt-controls__actions">
        <div className="work-gantt-controls__navigation"><Button aria-label="查看上一段排期" onClick={() => moveWindow(-1)} size="small" theme="borderless">上一段</Button><Button onClick={onToday} size="small" theme="outline">今天</Button><Button aria-label="查看下一段排期" onClick={() => moveWindow(1)} size="small" theme="borderless">下一段</Button></div>
        <div className="work-gantt-controls__scale" aria-label="时间轴刻度"><Button aria-pressed={scale === "week"} onClick={() => changeScale("week")} size="small" theme={scale === "week" ? "light" : "borderless"}>周</Button><Button aria-pressed={scale === "month"} onClick={() => changeScale("month")} size="small" theme={scale === "month" ? "light" : "borderless"}>月</Button></div>
      </div>
    </div>
    {scheduled.items.length ? <div className="work-gantt" role="region" aria-label="已排期工作项，可上下滚动工作项、横向滚动时间轴" tabIndex={0}>
      <div className="work-gantt__labels">
        <div className="work-gantt__heading">工作项 / 负责人</div>
        {scheduled.items.map(item => <div className="work-gantt__row work-gantt__label" key={item.id}>
          <Button title={item.title} onClick={() => onOpenDetail(item.id)} theme="borderless">{item.title}</Button>
          <span className="work-gantt__subline">{item.assignee?.name ?? "未分配"} · {item.blockedReason ? "阻塞" : item.statusName}</span>
        </div>)}
      </div>
      <div className="work-gantt__timeline" style={{ minWidth: totalDays * GANTT_MIN_DAY_WIDTH }}>
        <div className="work-gantt__day-columns" aria-hidden="true" style={{ gridTemplateColumns: `repeat(${totalDays}, minmax(0, 1fr))` }}>{days.map(day => <span className={day.getDay() === 0 || day.getDay() === 6 ? "work-gantt__day--weekend" : undefined} key={dateString(day)} />)}</div>
        <TimelineMarkers milestones={milestones} start={rangeStart} totalDays={totalDays} />
        <div className="work-gantt__heading work-gantt__dates" style={{ gridTemplateColumns: `repeat(${totalDays}, minmax(0, 1fr))` }}>{days.map(day => <span className={day.getDay() === 0 || day.getDay() === 6 ? "work-gantt__date--weekend" : undefined} key={dateString(day)}><strong>{day.getMonth() + 1}/{day.getDate()}</strong><small>周{"日一二三四五六"[day.getDay()]}</small></span>)}</div>
        {scheduled.items.map(item => <div className="work-gantt__row work-gantt__bar-row" key={item.id}><ScheduleBar item={item} onOpenDetail={onOpenDetail} start={rangeStart} totalDays={totalDays} />{item.dependencySummaries.length ? <span className="work-gantt__dependency" title={`依赖 ${item.dependencySummaries.length} 项`}><IconLink /> {item.dependencySummaries.length}</span> : null}</div>)}
      </div>
    </div> : <div className="work-empty">{earliestPlannedStart ? <div className="flex flex-col items-center gap-3"><span>当前窗口没有已排期工作项。</span><Button onClick={() => { const earliest = localDate(earliestPlannedStart); const end = new Date(earliest); end.setDate(end.getDate() + (scale === "month" ? 30 : 13)); onWindowChange(dateString(earliest), dateString(end), scale); }} theme="outline">定位首个排期</Button></div> : "当前筛选范围没有已排期工作项。"}</div>}
    {scheduled.total > 50 ? <Pagination currentPage={scheduledPage} onPageChange={onScheduledPageChange} pageSize={50} showQuickJumper showTotal total={scheduled.total} /> : null}
    <section className="work-gantt__unplanned" aria-label="未排期工作项">
      <header><div><strong>待安排 <span>{unscheduled.total}</span></strong><span>尚未设置起止日期的工作项</span></div><Button aria-expanded={unplannedOpen} icon={unplannedOpen ? <IconChevronUp /> : <IconChevronDown />} onClick={() => setUnplannedOpen(open => !open)} size="small" theme="borderless">{unplannedOpen ? "收起" : "展开"}</Button></header>
      {unplannedOpen ? <>{unscheduled.items.length ? <div className="work-gantt__unplanned-list">{unscheduled.items.map(item => <div className="work-gantt__unplanned-item" key={item.id}><div><Button onClick={() => onOpenDetail(item.id)} theme="borderless">{item.title}</Button><p>{item.assignee?.name ?? "未分配"} · {item.workflow.preset === "strict" ? item.estimateHours === null ? "缺少估算" : `${item.estimateHours} 小时` : "简洁协作"} · {item.dependencySummaries.length ? `依赖 ${item.dependencySummaries.length} 项` : "无依赖"}</p></div>{canSchedule && item.workflow.preset === "strict" ? <Button icon={<IconCalendarClock />} onClick={() => onSchedule(item)} size="small" theme="outline">安排</Button> : null}</div>)}</div> : <p>当前筛选范围内没有未排期工作项。</p>}{unscheduled.total > 50 ? <Pagination currentPage={unscheduledPage} onPageChange={onUnscheduledPageChange} pageSize={50} showQuickJumper showTotal total={unscheduled.total} /> : null}</> : null}
    </section>
  </div>;
}
