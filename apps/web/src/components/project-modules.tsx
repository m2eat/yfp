import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconEditStroked, IconPlus } from "@douyinfe/semi-icons";
import { Banner, Button, Form, Modal, Table, Tag, Toast } from "@douyinfe/semi-ui";
import type { ColumnProps } from "@douyinfe/semi-ui/lib/es/table/interface";
import type { ProjectModuleView, ProjectRecordView } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/states";
import { workApi } from "@/lib/work-api";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";

const NONE = "__none__";
const dialogWidth = "min(600px, calc(100vw - 32px))";

type ModuleValues = { name?: string; description?: string; ownerId?: string; reviewerId?: string; repoPaths?: string; archived?: boolean };

function ModuleDialog({ project, module }: { project: ProjectRecordView; module?: ProjectModuleView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const members = useQuery({ queryKey: ["project-member-duties", project.id], queryFn: () => workApi.projectMembers(project.id), enabled: open });
  const save = useMutation({
    mutationFn: (values: ModuleValues) => {
      const input = {
        name: String(values.name ?? "").trim(),
        description: String(values.description ?? "").trim(),
        ownerId: values.ownerId && values.ownerId !== NONE ? values.ownerId : null,
        reviewerId: values.reviewerId && values.reviewerId !== NONE ? values.reviewerId : null,
        repoPaths: String(values.repoPaths ?? "").split(/[\n,，]/).map((path) => path.trim()).filter(Boolean),
      };
      return module
        ? workApi.updateModule(project.id, module.id, { ...input, archived: Boolean(values.archived), version: module.rowVersion }, session.csrfToken)
        : workApi.createModule(project.id, input, session.csrfToken);
    },
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ["projectModules", project.id] });
      setOpen(false);
      Toast.success(module ? `已更新模块“${saved.name}”` : `已添加模块“${saved.name}”`);
    },
    onError: (error) => setFormError(error instanceof Error ? error.message : "保存模块失败"),
  });
  const active = (members.data ?? []).filter((member) => member.active);
  const ownerOptions = [{ label: "未设置", value: NONE }, ...active.map((member) => ({ label: member.name, value: member.id }))];
  const reviewerOptions = [{ label: "未设置", value: NONE }, ...active.filter((member) => project.handlerScope === "open" || member.duties.includes("reviewer")).map((member) => ({ label: member.name, value: member.id }))];
  return <>
    {module
      ? <Button aria-label={`编辑 ${module.name}`} icon={<IconEditStroked />} onClick={() => { setFormError(null); setOpen(true); }} size="small" theme="borderless" type="tertiary" />
      : <Button icon={<IconPlus />} onClick={() => { setFormError(null); setOpen(true); }} theme="solid">添加模块</Button>}
    <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) setOpen(false); }} title={module ? `编辑模块 ${module.name}` : "添加模块"} visible={open} width={dialogWidth}>
      <div className="project-dialog">
        <p className="project-dialog__intro">模块用于派单与评审路由：新建工作项选择模块且未指定评审人时，使用模块默认评审人；Agent 推荐执行人时优先参考模块负责人。</p>
        <Form<ModuleValues>
          autoScrollToError
          className="project-dialog__form"
          initValues={{
            name: module?.name ?? "",
            description: module?.description ?? "",
            ownerId: module?.ownerId ?? NONE,
            reviewerId: module?.reviewerId ?? NONE,
            repoPaths: module?.repoPaths.join("\n") ?? "",
            archived: module?.archived ?? false,
          }}
          key={`${module?.rowVersion ?? "new"}:${open ? "open" : "closed"}`}
          onSubmit={(values) => { setFormError(null); save.mutate(values); }}
          onSubmitFail={focusFirstInvalidField}
        >
          <Form.Input field="name" label="模块名称" maxLength={60} placeholder="如：支付、移动端、数据平台" rules={[{ required: true, message: "请输入模块名称。" }]} />
          <Form.TextArea field="description" label="说明" maxLength={500} rows={2} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Form.Select field="ownerId" filter label="模块负责人" loading={members.isPending} optionList={ownerOptions} />
            <Form.Select extraText={project.handlerScope === "open" ? "可选择项目的任意成员。" : "需设为可担任评审。"} field="reviewerId" filter label="默认评审人" loading={members.isPending} optionList={reviewerOptions} />
          </div>
          <Form.TextArea extraText="每行一个仓库路径前缀，如 services/payment/；后续代码平台集成据此归属 PR。" field="repoPaths" label="关联代码路径" rows={3} />
          {module ? <Form.Switch extraText="停用后不能再选给新的工作项，已关联的工作项保留。" field="archived" label="停用" /> : null}
          {formError ? <Banner bordered description={formError} fullMode={false} title="无法保存模块" type="danger" /> : null}
          <div className="project-dialog__actions">
            <Button disabled={save.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button>
            <Button disabled={save.isPending} htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
          </div>
        </Form>
      </div>
    </Modal>
  </>;
}

/** Modules of a project; managers of an active project can add and edit them. */
export function ProjectModulesPanel({ project, canManage }: { project: ProjectRecordView; canManage: boolean }) {
  const modules = useQuery({ queryKey: ["projectModules", project.id], queryFn: () => workApi.modules(project.id) });
  const columns: ColumnProps<ProjectModuleView>[] = [
    {
      dataIndex: "name",
      render: (_value: unknown, module) => <div className="flex flex-col">
        <span className="flex items-center gap-2 font-medium">{module.name}{module.archived ? <Tag color="grey" size="small" type="ghost">已停用</Tag> : null}</span>
        {module.description ? <span className="text-xs text-muted-foreground">{module.description}</span> : null}
      </div>,
      title: "模块",
    },
    { dataIndex: "ownerName", render: (name: string | null) => name ?? <span className="text-muted-foreground">未设置</span>, title: "负责人", width: 140 },
    { dataIndex: "reviewerName", render: (name: string | null) => name ?? <span className="text-muted-foreground">未设置</span>, title: "默认评审人", width: 140 },
    { dataIndex: "repoPaths", render: (paths: string[]) => paths.length > 0 ? <code className="text-xs">{paths.join(", ")}</code> : <span className="text-muted-foreground">—</span>, title: "代码路径", width: 200 },
    { dataIndex: "openIssueCount", render: (count: number) => `${count} 项`, title: "未完成", width: 90 },
    ...(canManage ? [{ align: "right" as const, render: (_value: unknown, module: ProjectModuleView) => <ModuleDialog module={module} project={project} />, title: "", width: 60 }] : []),
  ];
  if (modules.isPending) return <LoadingPanel rows={3} />;
  if (modules.isError) return <ErrorPanel error={modules.error} onRetry={() => modules.refetch()} title="无法加载模块" />;
  return <section aria-labelledby="project-modules-heading" className="project-manage-section">
    <div className="project-manage-section__header">
      <div className="project-manage-section__copy">
        <h2 id="project-modules-heading">模块</h2>
        <p>按业务或技术边界划分项目，记录负责人、默认评审人与代码路径，用于派单和评审路由。</p>
      </div>
      {canManage ? <ModuleDialog project={project} /> : null}
    </div>
    {modules.data.length === 0
      ? <EmptyPanel description={canManage ? "添加模块后，新建工作项时可以选择模块，并自动带出默认评审人。" : "项目管理员尚未划分模块。"} title="还没有模块" />
      : <Table columns={columns} dataSource={modules.data} pagination={false} rowKey="id" scroll={{ x: 720 }} />}
  </section>;
}
