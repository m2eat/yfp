import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconChevronDown, IconChevronUp, IconEditStroked, IconPlus } from "@douyinfe/semi-icons";
import { Banner, Button, Form, Modal, Progress, Tag, Toast, Tooltip } from "@douyinfe/semi-ui";
import type { MilestoneView, ProjectRecordView } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/states";
import { workApi } from "@/lib/work-api";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import { formatDate } from "@/lib/format";

import "./project-milestones.css";

const dialogWidth = "min(560px, calc(100vw - 32px))";
const statusLabels: Record<MilestoneView["status"], string> = { open: "进行中", done: "已达成", cancelled: "已取消" };

type MilestoneValues = { name?: string; description?: string; dueDate?: Date | string; status?: MilestoneView["status"] };

function dateString(value: Date | string | undefined) {
  if (!value) return "";
  if (typeof value === "string") return value.slice(0, 10);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

function MilestoneDialog({ project, milestone }: { project: ProjectRecordView; milestone?: MilestoneView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (values: MilestoneValues) => {
      const input = { name: String(values.name ?? "").trim(), description: String(values.description ?? "").trim(), dueDate: dateString(values.dueDate) };
      return milestone
        ? workApi.updateMilestone(project.id, milestone.id, { ...input, status: values.status ?? milestone.status, version: milestone.rowVersion }, session.csrfToken)
        : workApi.createMilestone(project.id, input, session.csrfToken);
    },
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ["projectMilestones", project.id] });
      setOpen(false);
      Toast.success(milestone ? `已更新里程碑“${saved.name}”` : `已添加里程碑“${saved.name}”`);
    },
    onError: (error) => setFormError(error instanceof Error ? error.message : "保存里程碑失败"),
  });
  return <>
    {milestone
      ? <Button aria-label={`编辑 ${milestone.name}`} icon={<IconEditStroked />} onClick={() => { setFormError(null); setOpen(true); }} size="small" theme="borderless" type="tertiary" />
      : <Button icon={<IconPlus />} onClick={() => { setFormError(null); setOpen(true); }} theme="solid">添加里程碑</Button>}
    <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) setOpen(false); }} title={milestone ? `编辑里程碑 ${milestone.name}` : "添加里程碑"} visible={open} width={dialogWidth}>
      <div className="project-dialog">
        <p className="project-dialog__intro">把工作项关联到里程碑后，进度与风险按其完成情况自动计算；Agent 汇总与风险判断会参考。</p>
        <Form<MilestoneValues>
          autoScrollToError
          className="project-dialog__form"
          initValues={{ name: milestone?.name ?? "", description: milestone?.description ?? "", dueDate: milestone?.dueDate, status: milestone?.status ?? "open" }}
          key={`${milestone?.rowVersion ?? "new"}:${open ? "open" : "closed"}`}
          onSubmit={(values) => { setFormError(null); save.mutate(values); }}
          onSubmitFail={focusFirstInvalidField}
        >
          <div className="grid gap-4 sm:grid-cols-[1fr_180px]">
            <Form.Input field="name" label="名称" maxLength={80} placeholder="如：Beta 发布" rules={[{ required: true, message: "请输入名称。" }]} />
            <Form.DatePicker field="dueDate" format="yyyy-MM-dd" label="截止日期" rules={[{ required: true, message: "请选择截止日期。" }]} />
          </div>
          <Form.TextArea field="description" label="范围说明" maxLength={1000} rows={3} />
          {milestone ? <Form.RadioGroup field="status" label="状态" options={(Object.keys(statusLabels) as MilestoneView["status"][]).map((value) => ({ label: statusLabels[value], value }))} /> : null}
          {formError ? <Banner bordered description={formError} fullMode={false} title="无法保存里程碑" type="danger" /> : null}
          <div className="project-dialog__actions">
            <Button disabled={save.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button>
            <Button disabled={save.isPending} htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
          </div>
        </Form>
      </div>
    </Modal>
  </>;
}


const DAY_MS = 86_400_000;

/** Calendar date at local noon, so day arithmetic is immune to DST shifts. */
function noon(value: string) {
  return new Date(`${value.slice(0, 10)}T12:00:00`);
}

function daysBetween(from: string, to: string) {
  return Math.round((noon(to).getTime() - noon(from).getTime()) / DAY_MS);
}

function addDays(value: string, days: number) {
  const date = noon(value);
  date.setDate(date.getDate() + days);
  return dateString(date);
}

/** Tone shared by tags, diamonds and progress bars: closed milestones read as achieved or cancelled, open ones by risk. */
function milestoneTone(milestone: MilestoneView): "done" | "cancelled" | MilestoneView["risk"] {
  return milestone.status === "open" ? milestone.risk : milestone.status;
}

const toneLabels: Record<ReturnType<typeof milestoneTone>, string> = {
  on_track: "正常", at_risk: "有风险", overdue: "已逾期", closed: "已关闭", done: "已达成", cancelled: "已取消",
};
const toneTagColors: Record<ReturnType<typeof milestoneTone>, "green" | "orange" | "red" | "grey" | "blue"> = {
  on_track: "blue", at_risk: "orange", overdue: "red", closed: "grey", done: "green", cancelled: "grey",
};

function percentDone(milestone: Pick<MilestoneView, "doneIssues" | "totalIssues">) {
  return milestone.totalIssues === 0 ? 0 : Math.round(milestone.doneIssues / milestone.totalIssues * 100);
}

function countdown(milestone: MilestoneView, today: string) {
  if (milestone.status === "done") return "已达成";
  if (milestone.status === "cancelled") return "已取消";
  const days = daysBetween(today, milestone.dueDate);
  if (days === 0) return "今天到期";
  return days > 0 ? `还剩 ${days} 天` : `逾期 ${-days} 天`;
}

function MilestoneSummary({ milestones, today }: { milestones: MilestoneView[]; today: string }) {
  const counted = milestones.filter(milestone => milestone.status !== "cancelled");
  const total = counted.reduce((sum, milestone) => sum + milestone.totalIssues, 0);
  const done = counted.reduce((sum, milestone) => sum + milestone.doneIssues, 0);
  const open = milestones.filter(milestone => milestone.status === "open");
  const achieved = milestones.filter(milestone => milestone.status === "done").length;
  const overdue = open.filter(milestone => milestone.risk === "overdue").length;
  const atRisk = open.filter(milestone => milestone.risk === "at_risk").length;
  const next = open.find(milestone => milestone.dueDate >= today) ?? open[0];
  return <div className="milestone-summary" role="list" aria-label="里程碑概况">
    <div className="milestone-summary__item milestone-summary__item--progress" role="listitem">
      <span>整体完成</span>
      <strong>{total === 0 ? "—" : `${percentDone({ doneIssues: done, totalIssues: total })}%`}</strong>
      <small>{total === 0 ? "尚未关联工作项" : `${done} / ${total} 项工作已完成`}</small>
    </div>
    <div className="milestone-summary__item" role="listitem">
      <span>已达成</span>
      <strong>{achieved}<em> / {counted.length}</em></strong>
      <small>{open.length} 个进行中</small>
    </div>
    <div className={`milestone-summary__item${overdue + atRisk ? " milestone-summary__item--alert" : ""}`} role="listitem">
      <span>需要关注</span>
      <strong>{overdue + atRisk}</strong>
      <small>{overdue + atRisk === 0 ? "暂无逾期或风险" : `逾期 ${overdue} · 有风险 ${atRisk}`}</small>
    </div>
    <div className="milestone-summary__item" role="listitem">
      <span>下一个里程碑</span>
      {next ? <>
        <strong className="milestone-summary__name" title={next.name}>{next.name}</strong>
        <small>{formatDate(next.dueDate)} · {countdown(next, today)}</small>
      </> : <><strong>—</strong><small>没有进行中的里程碑</small></>}
    </div>
  </div>;
}

/** Horizontal roadmap: one diamond per milestone on a date axis with month ticks and a today line. */
function MilestoneRoadmap({ milestones, today }: { milestones: MilestoneView[]; today: string }) {
  const shown = milestones.filter(milestone => milestone.status !== "cancelled");
  if (shown.length === 0) return null;
  const dates = [today, ...shown.map(milestone => milestone.dueDate)].sort();
  const start = addDays(dates[0]!, -10);
  const end = addDays(dates[dates.length - 1]!, 10);
  const span = Math.max(1, daysBetween(start, end));
  const position = (date: string) => `${daysBetween(start, date) / span * 100}%`;
  const months: { key: string; label: string; at: string }[] = [];
  const cursor = noon(start);
  cursor.setDate(1);
  cursor.setMonth(cursor.getMonth() + 1);
  while (dateString(cursor) <= end) {
    months.push({ key: dateString(cursor), label: cursor.getMonth() === 0 ? `${cursor.getFullYear()}年1月` : `${cursor.getMonth() + 1}月`, at: dateString(cursor) });
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return <section className="milestone-roadmap" aria-label="里程碑路线图">
    <header><h3>路线图</h3><div className="milestone-roadmap__legend" aria-hidden="true">
      {(["on_track", "at_risk", "overdue", "done"] as const).map(tone => <span key={tone}><i className={`milestone-diamond milestone-diamond--${tone}`} />{toneLabels[tone]}</span>)}
    </div></header>
    <div className="milestone-roadmap__scroll" tabIndex={0} aria-label="可横向滚动查看完整时间轴">
      <div className="milestone-roadmap__canvas" style={{ minWidth: Math.max(640, span * 8) }}>
        {months.map(month => <span className="milestone-roadmap__month" key={month.key} style={{ left: position(month.at) }}>{month.label}</span>)}
        <div className="milestone-roadmap__axis" />
        <span className="milestone-roadmap__today" style={{ left: position(today) }}><b>今天</b></span>
        {shown.map((milestone, index) => {
          const tone = milestoneTone(milestone);
          return <Tooltip content={<div className="milestone-roadmap__tip"><strong>{milestone.name}</strong><span>{formatDate(milestone.dueDate)} · {countdown(milestone, today)}</span><span>{milestone.totalIssues ? `完成 ${percentDone(milestone)}%（${milestone.doneIssues}/${milestone.totalIssues}）` : "未关联工作项"}</span></div>} key={milestone.id}>
            <div className={`milestone-roadmap__marker milestone-roadmap__marker--${index % 2 ? "below" : "above"}`} style={{ left: position(milestone.dueDate) }} tabIndex={0} aria-label={`${milestone.name}，${formatDate(milestone.dueDate)}，${toneLabels[tone]}`}>
              <i className={`milestone-diamond milestone-diamond--${tone}`} />
              <span className="milestone-roadmap__label"><strong>{milestone.name}</strong><small>{milestone.dueDate.slice(5).replace("-", "/")} · {milestone.status === "open" && milestone.totalIssues ? `${percentDone(milestone)}%` : toneLabels[tone]}</small></span>
            </div>
          </Tooltip>;
        })}
      </div>
    </div>
  </section>;
}

function MilestoneCard({ milestone, project, canManage, today }: { milestone: MilestoneView; project: ProjectRecordView; canManage: boolean; today: string }) {
  const tone = milestoneTone(milestone);
  const percent = percentDone(milestone);
  return <article className={`milestone-card milestone-card--${tone}`}>
    <header>
      <div className="milestone-card__title">
        <i className={`milestone-diamond milestone-diamond--${tone}`} aria-hidden="true" />
        <h3>{milestone.name}</h3>
        <Tag color={toneTagColors[tone]} size="small">{toneLabels[tone]}</Tag>
      </div>
      {canManage ? <MilestoneDialog milestone={milestone} project={project} /> : null}
    </header>
    <p className="milestone-card__date"><span>截止 {formatDate(milestone.dueDate)}</span><strong>{countdown(milestone, today)}</strong></p>
    {milestone.totalIssues === 0
      ? <p className="milestone-card__empty">尚未关联工作项，无法计算进度。</p>
      : <div className="milestone-card__progress">
        <div><strong>{percent}%</strong><span>已完成 {milestone.doneIssues} / {milestone.totalIssues}{milestone.openIssues ? ` · 剩余 ${milestone.openIssues} 项` : ""}</span></div>
        <Progress aria-label={`${milestone.name} 完成 ${percent}%`} percent={percent} showInfo={false} stroke="var(--milestone-tone)" />
      </div>}
    {milestone.description ? <p className="milestone-card__description" title={milestone.description}>{milestone.description}</p> : null}
  </article>;
}

/** Milestones of a project as an overview for leads: summary, roadmap and cards; managers of an active project can add and edit them. */
export function ProjectMilestonesPanel({ project, canManage }: { project: ProjectRecordView; canManage: boolean }) {
  const milestones = useQuery({ queryKey: ["projectMilestones", project.id], queryFn: () => workApi.milestones(project.id) });
  const [closedOpen, setClosedOpen] = useState(false);
  const today = dateString(new Date());
  if (milestones.isPending) return <LoadingPanel rows={3} />;
  if (milestones.isError) return <ErrorPanel error={milestones.error} onRetry={() => milestones.refetch()} title="无法加载里程碑" />;
  const open = milestones.data.filter(milestone => milestone.status === "open");
  const closed = milestones.data.filter(milestone => milestone.status !== "open");
  return <section aria-labelledby="project-milestones-heading" className="project-manage-section project-milestones">
    <div className="project-manage-section__header">
      <div className="project-manage-section__copy">
        <h2 id="project-milestones-heading">里程碑</h2>
        <p>进度按关联工作项的完成情况自动计算；已逾期仍有未完成项、或七天内到期且完成不足八成时标为风险。</p>
      </div>
      {canManage ? <MilestoneDialog project={project} /> : null}
    </div>
    {milestones.data.length === 0
      ? <EmptyPanel description={canManage ? "添加里程碑后，可在工作项中选择所属里程碑。" : "项目负责人尚未设置里程碑。"} title="还没有里程碑" />
      : <>
        <MilestoneSummary milestones={milestones.data} today={today} />
        <MilestoneRoadmap milestones={milestones.data} today={today} />
        {open.length ? <div className="milestone-cards">{open.map(milestone => <MilestoneCard canManage={canManage} key={milestone.id} milestone={milestone} project={project} today={today} />)}</div> : <p className="milestone-cards__none">没有进行中的里程碑。</p>}
        {closed.length ? <section className="milestone-closed" aria-label="已关闭的里程碑">
          <Button aria-expanded={closedOpen} icon={closedOpen ? <IconChevronUp /> : <IconChevronDown />} iconPosition="right" onClick={() => setClosedOpen(value => !value)} size="small" theme="borderless" type="tertiary">已关闭 {closed.length} 个</Button>
          {closedOpen ? <div className="milestone-cards">{closed.map(milestone => <MilestoneCard canManage={canManage} key={milestone.id} milestone={milestone} project={project} today={today} />)}</div> : null}
        </section> : null}
      </>}
  </section>;
}
