import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconEditStroked, IconPlus } from "@douyinfe/semi-icons";
import { Banner, Button, Form, Modal, Progress, Table, Tag, Toast } from "@douyinfe/semi-ui";
import type { ColumnProps } from "@douyinfe/semi-ui/lib/es/table/interface";
import type { MilestoneView, ProjectRecordView } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/states";
import { workApi } from "@/lib/work-api";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";

const dialogWidth = "min(560px, calc(100vw - 32px))";
const statusLabels: Record<MilestoneView["status"], string> = { open: "进行中", done: "已达成", cancelled: "已取消" };
const riskTags: Record<MilestoneView["risk"], { label: string; color: "green" | "orange" | "red" | "grey" }> = {
  on_track: { label: "正常", color: "green" },
  at_risk: { label: "有风险", color: "orange" },
  overdue: { label: "已逾期", color: "red" },
  closed: { label: "已关闭", color: "grey" },
};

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

/** Milestones of a project with progress and risk; managers of an active project can add and edit them. */
export function ProjectMilestonesPanel({ project, canManage }: { project: ProjectRecordView; canManage: boolean }) {
  const milestones = useQuery({ queryKey: ["projectMilestones", project.id], queryFn: () => workApi.milestones(project.id) });
  const columns: ColumnProps<MilestoneView>[] = [
    {
      dataIndex: "name",
      render: (_value: unknown, milestone) => <div className="flex flex-col">
        <span className="font-medium">{milestone.name}</span>
        {milestone.description ? <span className="text-xs text-muted-foreground">{milestone.description}</span> : null}
      </div>,
      title: "里程碑",
    },
    { dataIndex: "dueDate", title: "截止", width: 120 },
    {
      render: (_value: unknown, milestone) => milestone.totalIssues === 0
        ? <span className="text-muted-foreground">未关联工作项</span>
        : <div className="flex items-center gap-2"><Progress percent={Math.round(milestone.doneIssues / milestone.totalIssues * 100)} showInfo={false} size="small" style={{ width: 96 }} /><span className="text-xs">{milestone.doneIssues}/{milestone.totalIssues}</span></div>,
      title: "进度",
      width: 180,
    },
    { dataIndex: "risk", render: (risk: MilestoneView["risk"], milestone) => <Tag color={riskTags[risk].color} size="small">{milestone.status === "open" ? riskTags[risk].label : statusLabels[milestone.status]}</Tag>, title: "状态", width: 100 },
    ...(canManage ? [{ align: "right" as const, render: (_value: unknown, milestone: MilestoneView) => <MilestoneDialog milestone={milestone} project={project} />, title: "", width: 60 }] : []),
  ];
  if (milestones.isPending) return <LoadingPanel rows={3} />;
  if (milestones.isError) return <ErrorPanel error={milestones.error} onRetry={() => milestones.refetch()} title="无法加载里程碑" />;
  return <section aria-labelledby="project-milestones-heading" className="project-manage-section">
    <div className="project-manage-section__header">
      <div className="project-manage-section__copy">
        <h2 id="project-milestones-heading">里程碑</h2>
        <p>按截止日期排列；已逾期仍有未完成项、或七天内到期且完成不足八成时标为风险。</p>
      </div>
      {canManage ? <MilestoneDialog project={project} /> : null}
    </div>
    {milestones.data.length === 0
      ? <EmptyPanel description={canManage ? "添加里程碑后，可在工作项中选择所属里程碑。" : "项目负责人尚未设置里程碑。"} title="还没有里程碑" />
      : <Table columns={columns} dataSource={milestones.data} pagination={false} rowKey="id" scroll={{ x: 640 }} />}
  </section>;
}
