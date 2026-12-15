import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconEditStroked, IconPlus, IconSearch } from "@douyinfe/semi-icons";
import { Banner, Button, Form, Input, Modal, Select, Switch, Tag, Toast } from "@douyinfe/semi-ui";
import { projectStatusColors, type ProjectLabelLibraryView, type ProjectLabelView, type ProjectRecordView, type ProjectStatusColor } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { workApi } from "@/lib/work-api";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";

const dialogWidth = "min(520px, calc(100vw - 32px))";
const colorNames: Record<ProjectStatusColor, string> = {
  grey: "灰", blue: "蓝", cyan: "青", green: "绿", orange: "橙", red: "红", purple: "紫", violet: "紫罗兰", indigo: "靛蓝", teal: "蓝绿", amber: "琥珀", pink: "粉",
};
const colorOptions = projectStatusColors.map(color => ({ value: color, label: <Tag color={color} size="small" type="light">{colorNames[color]}</Tag> }));

type LabelValues = { name?: string; color?: ProjectStatusColor; description?: string; group?: string };
type Dialog = { kind: "edit"; label?: ProjectLabelView } | { kind: "merge"; label: ProjectLabelView };

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** Saves a library change; every change returns the whole library, which replaces the cached one and the label choices. */
function useLibraryChange<I>(projectId: string, change: (input: I, csrfToken: string) => Promise<ProjectLabelLibraryView>, success: string) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: I) => change(input, session.csrfToken),
    onSuccess: (view) => {
      queryClient.setQueryData(["labelLibrary", projectId], view);
      void queryClient.invalidateQueries({ queryKey: ["projectLabels", projectId] });
      Toast.success(success);
    },
  });
}

function LabelDialog({ projectId, label, groups, onClose }: { projectId: string; label?: ProjectLabelView; groups: string[]; onClose: () => void }) {
  const save = useLibraryChange<LabelValues>(projectId, (values, csrf) => {
    const input = {
      name: String(values.name ?? "").trim(), color: values.color ?? "grey", description: String(values.description ?? "").trim(),
      group: String(values.group ?? "").trim() || null,
    };
    return label ? workApi.updateLabel(projectId, label.id, { version: label.rowVersion, ...input }, csrf) : workApi.createLabel(projectId, input, csrf);
  }, label ? "已更新标签" : "已添加标签");
  return <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) onClose(); }}
    title={label ? `编辑标签 ${label.name}` : "添加标签"} visible width={dialogWidth}>
    <div className="project-dialog">
      {label && label.issueCount > 0 ? <p className="project-dialog__intro">改名会同时修改带这个标签的 {label.issueCount} 项工作。</p> : null}
      <Form<LabelValues> autoScrollToError className="project-dialog__form" initValues={{ name: label?.name ?? "", color: label?.color ?? "grey", description: label?.description ?? "", group: label?.group ?? "" }}
        onSubmit={values => save.mutate(values, { onSuccess: onClose })} onSubmitFail={focusFirstInvalidField}>
        <Form.Input field="name" label="名称" maxLength={30} rules={[{ required: true, message: "请输入标签名称。" }]} />
        <Form.Select field="color" label="颜色" optionList={colorOptions} style={{ width: "100%" }} />
        <Form.TextArea field="description" label="说明" maxLength={200} rows={2} placeholder="什么样的工作用这个标签" />
        <Form.AutoComplete data={groups} extraText="同一组的标签互斥，一项工作在每组最多带一个，如“端：iOS / Android / Web”。留空表示不分组。" field="group" label="标签组" placeholder="不分组" rules={[{ max: 20, message: "标签组名称最多 20 字。" }]} style={{ width: "100%" }} />
        {save.isError ? <Banner bordered description={errorMessage(save.error, "保存失败")} fullMode={false} title="无法保存标签" type="danger" /> : null}
        <div className="project-dialog__actions">
          <Button disabled={save.isPending} onClick={onClose} theme="borderless">取消</Button>
          <Button htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
        </div>
      </Form>
    </div>
  </Modal>;
}

function MergeDialog({ projectId, label, targets, onClose }: { projectId: string; label: ProjectLabelView; targets: ProjectLabelView[]; onClose: () => void }) {
  const [target, setTarget] = useState<string | undefined>();
  const merge = useLibraryChange<string>(projectId, (intoLabelId, csrf) => workApi.mergeLabel(projectId, label.id, { version: label.rowVersion, intoLabelId }, csrf), "已合并标签");
  return <Modal centered closable={!merge.isPending} maskClosable={!merge.isPending} okButtonProps={{ disabled: !target, loading: merge.isPending }} okText="合并"
    onCancel={() => { if (!merge.isPending) onClose(); }} onOk={() => { if (target) merge.mutate(target, { onSuccess: onClose }); }} title={`合并标签 ${label.name}`} visible width={dialogWidth}>
    <div className="flex flex-col gap-3">
      <p>带「{label.name}」的 {label.issueCount} 项工作会改为带所选标签，之后「{label.name}」从标签库中移除。</p>
      <Select aria-label="合并到" onChange={value => setTarget(value as string)} optionList={targets.map(entry => ({ value: entry.id, label: entry.name }))} placeholder="合并到…" value={target} />
      {merge.isError ? <Banner bordered description={errorMessage(merge.error, "合并失败")} fullMode={false} type="danger" /> : null}
    </div>
  </Modal>;
}

const LABEL_SEARCH_THRESHOLD = 12;

/** The project's label library: names, colors and descriptions, and whether new names may be typed on work items. */
export function ProjectLabelsPanel({ project }: { project: ProjectRecordView }) {
  const library = useQuery({ queryKey: ["labelLibrary", project.id], queryFn: () => workApi.labelLibrary(project.id) });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [labelQuery, setLabelQuery] = useState("");
  const settings = useLibraryChange<boolean>(project.id, (freeLabels, csrf) => workApi.updateLabelSettings(project.id, { freeLabels }, csrf), "已更新标签规则");
  const archive = useLibraryChange<ProjectLabelView>(project.id, (label, csrf) => label.archived
    ? workApi.restoreLabel(project.id, label.id, { version: label.rowVersion }, csrf)
    : workApi.archiveLabel(project.id, label.id, { version: label.rowVersion }, csrf), "已更新标签");
  if (library.isPending) return <LoadingPanel rows={4} />;
  if (library.isError) return <ErrorPanel error={library.error} onRetry={() => library.refetch()} title="无法加载标签库" />;
  const view = library.data;
  // Grouped labels first, by group, so a group's members sit together.
  const active = view.labels.filter(label => !label.archived)
    .sort((left, right) => (left.group ?? "\uffff").localeCompare(right.group ?? "\uffff") || left.name.localeCompare(right.name));
  const groups = [...new Set(active.map(label => label.group).filter((group): group is string => group !== null))];
  const archived = view.labels.filter(label => label.archived);
  const labelNeedle = labelQuery.trim().toLowerCase();
  const labelGroups = [...active
    .filter(label => !labelNeedle || [label.name, label.group ?? "", label.description].some(text => text.toLowerCase().includes(labelNeedle)))
    .reduce((groups, label) => groups.set(label.group, [...(groups.get(label.group) ?? []), label]), new Map<string | null, typeof active>())]
    .sort(([a], [b]) => a === null ? 1 : b === null ? -1 : a.localeCompare(b, "zh-CN"));
  const close = () => setDialog(null);
  const failure = settings.error ?? archive.error;
  return <section aria-labelledby="project-labels-heading" className="project-manage-section">
    <div className="project-manage-section__header">
      <div className="project-manage-section__copy">
        <h2 id="project-labels-heading">标签库</h2>
        <p>工作项上的标签取自这里。改名与合并会同时修改所有带这个标签的工作项；停用后不能再选，已有的工作项保留。同一标签组的标签互斥。</p>
      </div>
      {view.canEdit ? <Button icon={<IconPlus />} onClick={() => setDialog({ kind: "edit" })} theme="solid">添加标签</Button> : null}
    </div>
    <div className="flex items-center gap-2 py-2">
      <Switch aria-label="允许随手新增标签" checked={view.freeLabels} disabled={!view.canEdit} loading={settings.isPending} onChange={checked => settings.mutate(checked)} size="small" />
      <span className="text-sm">允许在工作项上随手新增标签</span>
      <span className="text-xs text-muted-foreground">{view.freeLabels ? "输入的新名称会自动加入标签库。" : "只能选择标签库中启用的标签。"}</span>
    </div>
    {active.length > LABEL_SEARCH_THRESHOLD ? <Input aria-label="搜索标签" className="project-labels__search" onChange={setLabelQuery} placeholder="搜索标签名、组或说明" prefix={<IconSearch />} showClear value={labelQuery} /> : null}
    {active.length === 0 ? <p className="text-sm text-muted-foreground">还没有标签。</p> : labelGroups.length === 0 ? <p className="text-sm text-muted-foreground">没有匹配的标签。</p> : <div className="project-labels__groups">
      {/* Labels sit under their group, since a group's labels are mutually exclusive on one work item. */}
      {labelGroups.map(([group, labels]) => <section className="project-labels__group" key={group ?? ""}>
        <h3>{group ?? "未分组"}<span>{labels.length}</span>{group ? <small>同组互斥</small> : null}</h3>
        <ol className="project-workflow__statuses">
      {labels.map(label => <li key={label.id}>
        <Tag color={label.color} size="small" type="light">{label.name}</Tag>
        <span className="project-workflow__description">{label.description}</span>
        <span className="text-xs text-muted-foreground">{label.issueCount} 项</span>
        {view.canEdit ? <span className="project-workflow__status-actions">
          <Button aria-label={`编辑标签 ${label.name}`} icon={<IconEditStroked />} onClick={() => setDialog({ kind: "edit", label })} size="small" theme="borderless" type="tertiary" />
          <Button disabled={active.length < 2} onClick={() => setDialog({ kind: "merge", label })} size="small" theme="borderless">合并</Button>
          <Button loading={archive.isPending && archive.variables?.id === label.id} onClick={() => archive.mutate(label)} size="small" theme="borderless" type="danger">停用</Button>
        </span> : null}
      </li>)}
        </ol>
      </section>)}
    </div>}
    {archived.length > 0 ? <div className="project-workflow__archived">
      <span className="text-xs text-muted-foreground">已停用：</span>
      {archived.map(label => <span className="project-workflow__archived-item" key={label.id}>
        <Tag color="grey" size="small" type="ghost">{label.name}</Tag>
        {view.canEdit ? <Button loading={archive.isPending && archive.variables?.id === label.id} onClick={() => archive.mutate(label)} size="small" theme="borderless">恢复</Button> : null}
      </span>)}
    </div> : null}
    {failure ? <Banner bordered description={errorMessage(failure, "操作失败")} fullMode={false} type="danger" /> : null}
    {dialog?.kind === "edit" ? <LabelDialog groups={groups} label={dialog.label} onClose={close} projectId={project.id} /> : null}
    {dialog?.kind === "merge" ? <MergeDialog label={dialog.label} onClose={close} projectId={project.id} targets={active.filter(label => label.id !== dialog.label.id)} /> : null}
  </section>;
}
