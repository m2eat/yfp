import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { IconArrowDown, IconArrowUp, IconEditStroked, IconPlus } from "@douyinfe/semi-icons";
import { Banner, Button, Checkbox, Form, Modal, Select, Switch, Tag, Toast } from "@douyinfe/semi-ui";
import {
  appointedIssueRoles,
  dutyLabels,
  handlerScopeLabels,
  handlerScopes,
  type HandlerScope,
  deliverableStages,
  type DeliverableStage,
  type ProjectDeliverableSlotView,
  issueKindLabels,
  issueKinds,
  type Duty,
  type IssueKind,
  type ProjectHandlerRuleView,
  statusRuleTriggerLabels,
  statusRuleTriggers,
  type ProjectStatusRuleView,
  type StatusRuleTrigger,
  defaultHandlerRoles,
  issueRoles,
  projectStatusColors,
  type IssueRole,
  type IssueStatus,
  type ProjectKindView,
  type ProjectPriorityView,
  type ProjectRecordView,
  type ProjectRoleView,
  type ProjectSeverityView,
  type ProjectStageView,
  type StageGates,
  type ProjectStatusColor,
  type ProjectWorkflowStatusView,
  type ProjectWorkflowView,
} from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { workApi } from "@/lib/work-api";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import { useProjectWorkflow } from "@/lib/work-workflow";
import { roleOptions } from "@/lib/role-eligibility";

const dialogWidth = "min(520px, calc(100vw - 32px))";
const colorNames: Record<ProjectStatusColor, string> = {
  grey: "灰", blue: "蓝", cyan: "青", green: "绿", orange: "橙", red: "红", purple: "紫", violet: "紫罗兰", indigo: "靛蓝", teal: "蓝绿", amber: "琥珀", pink: "粉",
};
const colorOptions = projectStatusColors.map(color => ({ value: color, label: <Tag color={color} size="small" type="light">{colorNames[color]}</Tag> }));

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** Saves a workflow change; every change returns the whole workflow, which replaces the cached one. */
function useWorkflowChange<I>(projectId: string, change: (input: I, csrfToken: string) => Promise<ProjectWorkflowView>, success: string) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: I) => change(input, session.csrfToken),
    onSuccess: (view) => {
      queryClient.setQueryData(["projectWorkflow", projectId], view);
      Toast.success(success);
    },
  });
}

type StatusValues = {
  name?: string; color?: ProjectStatusColor; description?: string; handlerRole?: IssueRole | ""; claimable?: boolean; requiresNote?: boolean; entryFields?: string[];
  wipLimit?: string;
};
const appointedRoles: readonly IssueRole[] = appointedIssueRoles;
const closedStages: IssueStatus[] = ["done", "cancelled"];

function roleLabel(roles: ProjectRoleView[], role: IssueRole): string {
  return roles.find(entry => entry.role === role)?.label ?? role;
}

function StatusDialog({ projectId, stage, status, roles, onClose }: {
  projectId: string; stage: ProjectStageView; status?: ProjectWorkflowStatusView; roles: ProjectRoleView[]; onClose: () => void;
}) {
  const closed = closedStages.includes(stage.stage);
  const save = useWorkflowChange<StatusValues>(projectId, (values, csrf) => {
    const input = {
      name: String(values.name ?? "").trim(), color: values.color ?? "grey", description: String(values.description ?? "").trim(),
      ...closed ? {} : { handlerRole: values.handlerRole || null, claimable: Boolean(values.claimable) },
      requiresNote: Boolean(values.requiresNote), entryFields: (values.entryFields ?? []).map(label => label.trim()).filter(Boolean),
      wipLimit: String(values.wipLimit ?? "").trim() ? Number(values.wipLimit) : null,
    };
    return status
      ? workApi.updateStatus(projectId, status.id, { version: status.rowVersion, ...input }, csrf)
      : workApi.createStatus(projectId, { stage: stage.stage, ...input }, csrf);
  }, status ? "已更新状态" : "已添加状态");
  return <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) onClose(); }}
    title={status ? `编辑状态 ${status.name}` : `在「${stage.label}」中添加状态`} visible width={dialogWidth}>
    <div className="project-dialog">
      <p className="project-dialog__intro">状态是阶段内的细分位置，例如进行中阶段下的“开发中”“测试中”。所属阶段决定流转规则和统计口径，创建后不能更改。</p>
      <Form<StatusValues> autoScrollToError className="project-dialog__form" initValues={{ name: status?.name ?? "", color: status?.color ?? "blue", description: status?.description ?? "", handlerRole: (status ? status.handlerRole : defaultHandlerRoles[stage.stage]) ?? "",
          claimable: status ? status.claimable : stage.stage === "review", requiresNote: status?.requiresNote ?? false, entryFields: status?.entryFields ?? [],
          wipLimit: status?.wipLimit ? String(status.wipLimit) : "" }}
        onSubmit={values => save.mutate(values, { onSuccess: onClose })} onSubmitFail={focusFirstInvalidField}>
        <Form.Input field="name" label="名称" maxLength={30} placeholder="如：测试中、测试服部署" rules={[{ required: true, message: "请输入状态名称。" }]} />
        <Form.Select field="color" label="颜色" optionList={colorOptions} style={{ width: "100%" }} />
        <Form.TextArea field="description" label="说明" maxLength={200} rows={2} placeholder="什么样的工作处于这个状态" />
        {closed ? null : <Form.Select extraText="工作进入这个状态时，由该角色的人处理；修改只影响以后进入的工作。" field="handlerRole" label="处理角色" style={{ width: "100%" }}
          optionList={[{ value: "", label: "无（没有特定处理人）" }, ...issueRoles.map(role => ({ value: role, label: roleLabel(roles, role) }))]} />}
        {closed ? null : <Form.Checkbox field="claimable" noLabel>允许待认领：处理角色还没有人时，工作可以先进入，由项目成员认领（按可担任角色限定时只限可担任的成员）；否则移交时必须指定</Form.Checkbox>}
        <Form.Checkbox field="requiresNote" noLabel>移入时必须填写附言</Form.Checkbox>
        {closed ? null : <Form.Input allowEmptyString extraText="状态中未结束的工作超过上限时，看板标出、风险扫描提示，但不阻止移入。留空表示不设上限。" field="wipLimit" label="在制品上限" max={999} min={1} step={1} type="number"
          rules={[{ validator: (_rule: unknown, value: unknown) => value === undefined || value === "" || (Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 999), message: "请输入 1–999 的整数，或留空。" }]} />}
        <Form.TagInput addOnBlur extraText="移入时必须逐项填写，例如“测试说明”“部署版本”；最多 5 项，回车添加。" field="entryFields" label="必填信息" maxLength={30} max={5} separator={["，", ","]} />
        {save.isError ? <Banner bordered description={errorMessage(save.error, "保存失败")} fullMode={false} title="无法保存状态" type="danger" /> : null}
        <div className="project-dialog__actions">
          <Button disabled={save.isPending} onClick={onClose} theme="borderless">取消</Button>
          <Button htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
        </div>
      </Form>
    </div>
  </Modal>;
}

function ArchiveDialog({ projectId, status, siblings, onClose }: { projectId: string; status: ProjectWorkflowStatusView; siblings: ProjectWorkflowStatusView[]; onClose: () => void }) {
  const [target, setTarget] = useState<string | undefined>(siblings[0]?.id);
  const archive = useWorkflowChange<void>(projectId, (_input, csrf) => workApi.archiveStatus(projectId, status.id, {
    version: status.rowVersion, ...(status.issueCount > 0 && target ? { moveToStatusId: target } : {}),
  }, csrf), `已停用状态“${status.name}”`);
  return <Modal centered closable={!archive.isPending} maskClosable={!archive.isPending} okButtonProps={{ disabled: status.issueCount > 0 && !target, loading: archive.isPending }}
    okText="停用" onCancel={() => { if (!archive.isPending) onClose(); }} onOk={() => archive.mutate(undefined, { onSuccess: onClose })} title={`停用状态 ${status.name}`} visible width={dialogWidth}>
    <div className="flex flex-col gap-3">
      {status.issueCount > 0
        ? <>
          <p>还有 {status.issueCount} 项工作处于这个状态，停用前会迁往同阶段的其他状态，每一项都会记入状态历史。</p>
          <Select aria-label="迁往的状态" onChange={value => setTarget(value as string)} optionList={siblings.map(sibling => ({ value: sibling.id, label: sibling.name }))} value={target} />
        </>
        : <p>停用后不能再选择这个状态，可以随时恢复。</p>}
      {archive.isError ? <Banner bordered description={errorMessage(archive.error, "停用失败")} fullMode={false} type="danger" /> : null}
    </div>
  </Modal>;
}

function RoleLabelDialog({ projectId, role, onClose }: { projectId: string; role: ProjectRoleView; onClose: () => void }) {
  const save = useWorkflowChange<{ label?: string }>(projectId, (values, csrf) =>
    workApi.updateRole(projectId, role.role, { label: String(values.label ?? "").trim() || null }, csrf), "已更新角色名称");
  return <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) onClose(); }}
    title={`重命名角色 ${role.label}`} visible width={dialogWidth}>
    <div className="project-dialog">
      <p className="project-dialog__intro">角色的含义固定（默认名“{role.defaultLabel}”），这里只改变显示名称。留空恢复默认名。</p>
      <Form<{ label?: string }> className="project-dialog__form" initValues={{ label: role.label === role.defaultLabel ? "" : role.label }}
        onSubmit={values => save.mutate(values, { onSuccess: onClose })}>
        <Form.Input field="label" label="显示名称" maxLength={10} placeholder={role.defaultLabel} />
        {save.isError ? <Banner bordered description={errorMessage(save.error, "保存失败")} fullMode={false} type="danger" /> : null}
        <div className="project-dialog__actions">
          <Button disabled={save.isPending} onClick={onClose} theme="borderless">取消</Button>
          <Button htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
        </div>
      </Form>
    </div>
  </Modal>;
}

function StageLabelDialog({ projectId, stage, onClose }: { projectId: string; stage: ProjectStageView; onClose: () => void }) {
  const save = useWorkflowChange<{ label?: string }>(projectId, (values, csrf) =>
    workApi.updateStage(projectId, stage.stage, { label: String(values.label ?? "").trim() || null, enabled: stage.enabled }, csrf), "已更新阶段名称");
  return <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) onClose(); }}
    title={`重命名阶段 ${stage.label}`} visible width={dialogWidth}>
    <div className="project-dialog">
      <p className="project-dialog__intro">阶段的含义固定（默认名“{stage.defaultLabel}”），这里只改变显示名称。留空恢复默认名。</p>
      <Form<{ label?: string }> className="project-dialog__form" initValues={{ label: stage.label === stage.defaultLabel ? "" : stage.label }}
        onSubmit={values => save.mutate(values, { onSuccess: onClose })}>
        <Form.Input field="label" label="显示名称" maxLength={20} placeholder={stage.defaultLabel} />
        {save.isError ? <Banner bordered description={errorMessage(save.error, "保存失败")} fullMode={false} type="danger" /> : null}
        <div className="project-dialog__actions">
          <Button disabled={save.isPending} onClick={onClose} theme="borderless">取消</Button>
          <Button htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
        </div>
      </Form>
    </div>
  </Modal>;
}

type PriorityValues = { label?: string; color?: ProjectStatusColor; description?: string };

function PriorityDialog({ projectId, level, onClose }: { projectId: string; level: ProjectPriorityView; onClose: () => void }) {
  const save = useWorkflowChange<PriorityValues>(projectId, (values, csrf) => workApi.updatePriorityLevel(projectId, level.level, {
    label: String(values.label ?? "").trim() || null, color: values.color ?? level.color, description: String(values.description ?? "").trim(), enabled: level.enabled,
  }, csrf), "已更新优先级");
  return <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) onClose(); }}
    title={`编辑优先级 ${level.label}`} visible width={dialogWidth}>
    <div className="project-dialog">
      <p className="project-dialog__intro">五个档位的轻重顺序固定（这一档默认叫“{level.defaultLabel}”），可以改成团队习惯的叫法，如 P0–P3。留空恢复默认名。</p>
      <Form<PriorityValues> className="project-dialog__form" initValues={{ label: level.label === level.defaultLabel ? "" : level.label, color: level.color, description: level.description }}
        onSubmit={values => save.mutate(values, { onSuccess: onClose })}>
        <Form.Input field="label" label="显示名称" maxLength={10} placeholder={level.defaultLabel} />
        <Form.Select field="color" label="颜色" optionList={colorOptions} style={{ width: "100%" }} />
        <Form.TextArea field="description" label="说明" maxLength={200} rows={2} placeholder="如：影响线上，当天处理" />
        {save.isError ? <Banner bordered description={errorMessage(save.error, "保存失败")} fullMode={false} type="danger" /> : null}
        <div className="project-dialog__actions">
          <Button disabled={save.isPending} onClick={onClose} theme="borderless">取消</Button>
          <Button htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
        </div>
      </Form>
    </div>
  </Modal>;
}

function KindDialog({ projectId, type, onClose }: { projectId: string; type: ProjectKindView; onClose: () => void }) {
  const save = useWorkflowChange<{ label?: string; color?: ProjectStatusColor }>(projectId, (values, csrf) => workApi.updateKind(projectId, type.kind, {
    label: String(values.label ?? "").trim() || null, color: values.color ?? type.color, enabled: type.enabled,
  }, csrf), "已更新类型");
  return <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) onClose(); }}
    title={`编辑类型 ${type.label}`} visible width={dialogWidth}>
    <div className="project-dialog">
      <p className="project-dialog__intro">类型的含义固定（默认名“{type.defaultLabel}”），这里只改显示名称和颜色。留空恢复默认名。</p>
      <Form<{ label?: string; color?: ProjectStatusColor }> className="project-dialog__form" initValues={{ label: type.label === type.defaultLabel ? "" : type.label, color: type.color }}
        onSubmit={values => save.mutate(values, { onSuccess: onClose })}>
        <Form.Input field="label" label="显示名称" maxLength={10} placeholder={type.defaultLabel} />
        <Form.Select field="color" label="颜色" optionList={colorOptions} style={{ width: "100%" }} />
        {save.isError ? <Banner bordered description={errorMessage(save.error, "保存失败")} fullMode={false} type="danger" /> : null}
        <div className="project-dialog__actions">
          <Button disabled={save.isPending} onClick={onClose} theme="borderless">取消</Button>
          <Button htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
        </div>
      </Form>
    </div>
  </Modal>;
}

function KindRow({ projectId, type, canEdit, onDialog }: { projectId: string; type: ProjectKindView; canEdit: boolean; onDialog: (dialog: Dialog) => void }) {
  const toggle = useWorkflowChange<boolean>(projectId, (enabled, csrf) => workApi.updateKind(projectId, type.kind, {
    label: type.label === type.defaultLabel ? null : type.label, color: type.color, enabled,
  }, csrf), "已更新类型");
  return <li>
    <Tag color={type.color} size="small" type="light">{type.label}</Tag>
    {type.label !== type.defaultLabel ? <span className="text-xs text-muted-foreground">默认名：{type.defaultLabel}</span> : null}
    {!type.enabled ? <Tag color="grey" size="small" type="ghost">已停用</Tag> : null}
    {canEdit ? <span className="project-workflow__status-actions">
      {type.required ? <span className="text-xs text-muted-foreground">默认类型</span>
        : <Switch aria-label={`启用类型 ${type.label}`} checked={type.enabled} loading={toggle.isPending} onChange={checked => toggle.mutate(checked)} size="small" />}
      <Button aria-label={`编辑类型 ${type.label}`} icon={<IconEditStroked />} onClick={() => onDialog({ kind: "type", type })} size="small" theme="borderless" type="tertiary" />
    </span> : null}
    {toggle.isError ? <Banner bordered description={errorMessage(toggle.error, "操作失败")} fullMode={false} type="danger" /> : null}
  </li>;
}

function SeverityDialog({ projectId, level, onClose }: { projectId: string; level: ProjectSeverityView; onClose: () => void }) {
  const save = useWorkflowChange<PriorityValues>(projectId, (values, csrf) => workApi.updateSeverityLevel(projectId, level.level, {
    label: String(values.label ?? "").trim() || null, color: values.color ?? level.color, description: String(values.description ?? "").trim(),
  }, csrf), "已更新严重程度");
  return <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) onClose(); }}
    title={`编辑严重程度 ${level.label}`} visible width={dialogWidth}>
    <div className="project-dialog">
      <p className="project-dialog__intro">四档的轻重顺序固定（这一档默认叫“{level.defaultLabel}”），可以改成团队习惯的叫法，如 S1–S4。留空恢复默认名。</p>
      <Form<PriorityValues> className="project-dialog__form" initValues={{ label: level.label === level.defaultLabel ? "" : level.label, color: level.color, description: level.description }}
        onSubmit={values => save.mutate(values, { onSuccess: onClose })}>
        <Form.Input field="label" label="显示名称" maxLength={10} placeholder={level.defaultLabel} />
        <Form.Select field="color" label="颜色" optionList={colorOptions} style={{ width: "100%" }} />
        <Form.TextArea field="description" label="说明" maxLength={200} rows={2} placeholder="如：核心流程不可用，无法绕过" />
        {save.isError ? <Banner bordered description={errorMessage(save.error, "保存失败")} fullMode={false} type="danger" /> : null}
        <div className="project-dialog__actions">
          <Button disabled={save.isPending} onClick={onClose} theme="borderless">取消</Button>
          <Button htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
        </div>
      </Form>
    </div>
  </Modal>;
}

type RuleValues = { trigger?: StatusRuleTrigger; environment?: string; fromStatusIds?: string[]; toStatusId?: string; requireAuthorAssignee?: boolean };

function RuleDialog({ projectId, statuses, rule, onClose }: { projectId: string; statuses: ProjectWorkflowStatusView[]; rule?: ProjectStatusRuleView; onClose: () => void }) {
  const save = useWorkflowChange<RuleValues>(projectId, (values, csrf) => {
    const input = {
      trigger: values.trigger ?? "pr_merged", environment: values.trigger === "deployment_succeeded" ? String(values.environment ?? "").trim() || null : null,
      fromStatusIds: values.fromStatusIds ?? [], toStatusId: values.toStatusId ?? "", requireAuthorAssignee: values.trigger !== "deployment_succeeded" && Boolean(values.requireAuthorAssignee),
    };
    return rule ? workApi.updateStatusRule(projectId, rule.id, { version: rule.rowVersion, ...input }, csrf) : workApi.createStatusRule(projectId, input, csrf);
  }, rule ? "已更新状态规则" : "已添加状态规则");
  const active = statuses.filter(status => !status.archived);
  const statusOption = (status: ProjectWorkflowStatusView) => ({ value: status.id, label: <Tag color={status.color} size="small" type="light">{status.name}</Tag> });
  return <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) onClose(); }}
    title={rule ? "编辑状态规则" : "添加状态规则"} visible width={dialogWidth}>
    <div className="project-dialog">
      <p className="project-dialog__intro">代码平台的事件发生时，把关联的工作推进到指定状态。规则以保存它的项目管理员身份执行，阻塞、依赖等门禁照常检查；不会替人完成或取消工作。</p>
      <Form<RuleValues> autoScrollToError className="project-dialog__form" onSubmit={values => save.mutate(values, { onSuccess: onClose })} onSubmitFail={focusFirstInvalidField}
        initValues={{ trigger: rule?.trigger ?? "pr_merged", environment: rule?.environment ?? "", fromStatusIds: rule?.fromStatusIds ?? [], toStatusId: rule?.toStatusId, requireAuthorAssignee: rule?.requireAuthorAssignee ?? true }}>
        {({ formState }) => <>
          <Form.Select field="trigger" label="触发事件" optionList={statusRuleTriggers.map(trigger => ({ value: trigger, label: statusRuleTriggerLabels[trigger] }))} style={{ width: "100%" }} />
          {formState.values?.trigger === "deployment_succeeded" ? <Form.Input extraText="留空表示任意环境。推进的是关联 PR 已在这次部署前合并到部署分支的工作。需要在代码平台的 Webhook 中开启部署事件（GitHub 的 Deployment statuses、GitLab 的 Deployment events）；Gitea 没有部署事件。" field="environment" label="部署环境" maxLength={100} placeholder="如 production" /> : null}
          <Form.Select extraText="只推进处于这些状态的工作；不选表示不限。" field="fromStatusIds" label="来源状态" multiple optionList={active.map(statusOption)} style={{ width: "100%" }} />
          <Form.Select field="toStatusId" label="推进到" optionList={active.filter(status => status.stage === "active" || status.stage === "review").map(statusOption)}
            rules={[{ required: true, message: "请选择目标状态。" }]} style={{ width: "100%" }} />
          {formState.values?.trigger !== "deployment_succeeded" ? <Form.Checkbox field="requireAuthorAssignee" noLabel>只在 PR 作者是工作负责人时推进</Form.Checkbox> : null}
          {save.isError ? <Banner bordered description={errorMessage(save.error, "保存失败")} fullMode={false} title="无法保存状态规则" type="danger" /> : null}
          <div className="project-dialog__actions">
            <Button disabled={save.isPending} onClick={onClose} theme="borderless">取消</Button>
            <Button htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
          </div>
        </>}
      </Form>
    </div>
  </Modal>;
}

function StatusRulesSection({ view, projectId, onDialog }: { view: ProjectWorkflowView; projectId: string; onDialog: (dialog: Dialog) => void }) {
  const name = (id: string) => view.statuses.find(status => status.id === id)?.name ?? "已删除的状态";
  const reorder = useWorkflowChange<string[]>(projectId, (ruleIds, csrf) => workApi.reorderStatusRules(projectId, { ruleIds }, csrf), "已调整规则顺序");
  const remove = useWorkflowChange<ProjectStatusRuleView>(projectId, (rule, csrf) => workApi.deleteStatusRule(projectId, rule.id, { version: rule.rowVersion }, csrf), "已删除状态规则");
  const move = (index: number, offset: number) => {
    const ids = view.statusRules.map(rule => rule.id);
    [ids[index], ids[index + offset]] = [ids[index + offset]!, ids[index]!];
    reorder.mutate(ids);
  };
  const failure = reorder.error ?? remove.error;
  return <section aria-labelledby="project-status-rules-heading" className="project-manage-section">
    <div className="project-manage-section__header">
      <div className="project-manage-section__copy">
        <h2 id="project-status-rules-heading">状态规则</h2>
        <p>代码连接开启“按状态规则推进工作项”后，PR 打开、就绪、合并或部署成功时按这里的规则推进关联的工作。同一事件从上到下只执行第一条匹配的规则；执行结果记在代码平台的投递记录里。</p>
      </div>
      {view.canEdit ? <Button icon={<IconPlus />} onClick={() => onDialog({ kind: "rule" })} theme="solid">添加规则</Button> : null}
    </div>
    {view.statusRules.length === 0 ? <p className="text-sm text-muted-foreground">还没有状态规则。</p> : <ol className="project-workflow__statuses">
      {view.statusRules.map((rule, index) => <li key={rule.id}>
        <strong className="text-sm">{statusRuleTriggerLabels[rule.trigger]}{rule.environment ? `（${rule.environment}）` : ""}</strong>
        <span className="text-sm">{rule.fromStatusIds.length ? `${rule.fromStatusIds.map(name).join("、")} → ` : "→ "}{name(rule.toStatusId)}</span>
        <span className="text-xs text-muted-foreground">{rule.requireAuthorAssignee ? "仅负责人的 PR · " : ""}以 {rule.savedByName} 的身份执行</span>
        {view.canEdit ? <span className="project-workflow__status-actions">
          <Button aria-label="上移规则" disabled={index === 0 || reorder.isPending} icon={<IconArrowUp />} onClick={() => move(index, -1)} size="small" theme="borderless" type="tertiary" />
          <Button aria-label="下移规则" disabled={index === view.statusRules.length - 1 || reorder.isPending} icon={<IconArrowDown />} onClick={() => move(index, 1)} size="small" theme="borderless" type="tertiary" />
          <Button aria-label="编辑规则" icon={<IconEditStroked />} onClick={() => onDialog({ kind: "rule", rule })} size="small" theme="borderless" type="tertiary" />
          <Button loading={remove.isPending && remove.variables?.id === rule.id} onClick={() => remove.mutate(rule)} size="small" theme="borderless" type="danger">删除</Button>
        </span> : null}
      </li>)}
    </ol>}
    {failure ? <Banner bordered description={errorMessage(failure, "操作失败")} fullMode={false} type="danger" /> : null}
  </section>;
}

type HandlerRuleValues = { moduleId?: string; kind?: IssueKind | ""; label?: string; personId?: string };

/** The default handler rules of one status, shown under it: conditions → person, tried in order. */
function HandlerRules({ projectId, status, rules, canEdit, onDialog }: {
  projectId: string; status: ProjectWorkflowStatusView; rules: ProjectHandlerRuleView[]; canEdit: boolean; onDialog: (dialog: Dialog) => void;
}) {
  const modules = useQuery({ queryKey: ["projectModules", projectId], queryFn: () => workApi.modules(projectId), staleTime: 30_000, enabled: rules.length > 0 });
  const remove = useWorkflowChange<ProjectHandlerRuleView>(projectId, (rule, csrf) => workApi.deleteHandlerRule(projectId, rule.id, { version: rule.rowVersion }, csrf), "已删除默认处理人规则");
  const condition = (rule: ProjectHandlerRuleView) => [
    rule.moduleId ? `模块 ${modules.data?.find(module => module.id === rule.moduleId)?.name ?? "…"}` : null,
    rule.kind ? issueKindLabels[rule.kind] : null, rule.label ? `标签 ${rule.label}` : null,
  ].filter(Boolean).join(" · ") || "其余工作";
  return <div className="project-workflow__handler-rules">
    <span className="text-xs text-muted-foreground">默认处理人：</span>
    {rules.length === 0 ? <span className="text-xs text-muted-foreground">未设置，移入时须指定{status.claimable ? "或进入待认领" : ""}。</span> : rules.map(rule => <span className="inline-flex items-center gap-1 text-xs" key={rule.id}>
      {condition(rule)} → {rule.personName}
      {canEdit ? <>
        <Button aria-label="编辑默认处理人规则" icon={<IconEditStroked />} onClick={() => onDialog({ kind: "handler", status, rule })} size="small" theme="borderless" type="tertiary" />
        <Button loading={remove.isPending && remove.variables?.id === rule.id} onClick={() => remove.mutate(rule)} size="small" theme="borderless" type="danger">删除</Button>
      </> : null}
    </span>)}
    {canEdit ? <Button icon={<IconPlus />} onClick={() => onDialog({ kind: "handler", status })} size="small" theme="borderless">添加</Button> : null}
    {remove.isError ? <Banner bordered description={errorMessage(remove.error, "删除失败")} fullMode={false} type="danger" /> : null}
  </div>;
}

function HandlerRuleDialog({ projectId, status, rule, roles, onClose }: {
  projectId: string; status: ProjectWorkflowStatusView; rule?: ProjectHandlerRuleView; roles: ProjectRoleView[]; onClose: () => void;
}) {
  const role = status.handlerRole as IssueRole;
  const modules = useQuery({ queryKey: ["projectModules", projectId], queryFn: () => workApi.modules(projectId), staleTime: 30_000 });
  const members = useQuery({ queryKey: ["project-members", projectId], queryFn: () => workApi.projectMembers(projectId) });
  const labels = useQuery({ queryKey: ["labelLibrary", projectId], queryFn: () => workApi.labelLibrary(projectId), staleTime: 30_000 });
  const save = useWorkflowChange<HandlerRuleValues>(projectId, (values, csrf) => {
    const input = { moduleId: values.moduleId || null, kind: values.kind || null, label: values.label || null, personId: values.personId ?? "" };
    return rule ? workApi.updateHandlerRule(projectId, rule.id, { version: rule.rowVersion, ...input }, csrf) : workApi.createHandlerRule(projectId, { statusId: status.id, ...input }, csrf);
  }, rule ? "已更新默认处理人规则" : "已添加默认处理人规则");
  const workflow = useProjectWorkflow(projectId);
  const candidates = roleOptions(members.data, role as Duty, workflow.data?.handlerScope, { manager: true, purpose: "rule" });
  return <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) onClose(); }}
    title={`「${status.name}」的默认${roleLabel(roles, role)}`} visible width={dialogWidth}>
    <div className="project-dialog">
      <p className="project-dialog__intro">工作移入「{status.name}」而{roleLabel(roles, role)}还没有人、移交时也没指定时，按条件带出这里的人；条件都留空表示其余工作。按添加顺序取第一条符合的规则。</p>
      <Form<HandlerRuleValues> autoScrollToError className="project-dialog__form" onSubmit={values => save.mutate(values, { onSuccess: onClose })} onSubmitFail={focusFirstInvalidField}
        initValues={{ moduleId: rule?.moduleId ?? "", kind: rule?.kind ?? "", label: rule?.label ?? "", personId: rule?.personId }}>
        <Form.Select field="moduleId" label="模块" optionList={[{ value: "", label: "不限" }, ...(modules.data ?? []).filter(module => !module.archived).map(module => ({ value: module.id, label: module.name }))]} style={{ width: "100%" }} />
        <Form.Select field="kind" label="类型" optionList={[{ value: "", label: "不限" }, ...issueKinds.map(kind => ({ value: kind, label: issueKindLabels[kind] }))]} style={{ width: "100%" }} />
        <Form.Select field="label" label="标签" optionList={[{ value: "", label: "不限" }, ...(labels.data?.labels ?? []).filter(label => !label.archived).map(label => ({ value: label.name, label: label.name }))]} style={{ width: "100%" }} />
        <Form.Select extraText={`${workflow.data?.handlerScope === "open" ? "可选择项目的任意成员" : `只能选择设为可担任「${roleLabel(roles, role)}」的成员`}；暂停接单期间不会带出此人。`} field="personId" filter label={roleLabel(roles, role)} loading={members.isPending}
          optionList={candidates} rules={[{ required: true, message: "请选择人员。" }]} style={{ width: "100%" }} />
        {save.isError ? <Banner bordered description={errorMessage(save.error, "保存失败")} fullMode={false} title="无法保存规则" type="danger" /> : null}
        <div className="project-dialog__actions">
          <Button disabled={save.isPending} onClick={onClose} theme="borderless">取消</Button>
          <Button htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
        </div>
      </Form>
    </div>
  </Modal>;
}

type SlotValues = { name?: string; required?: boolean; description?: string; issueKinds?: IssueKind[] };

function DeliverableSlotDialog({ projectId, stage, slot, onClose }: { projectId: string; stage: ProjectStageView; slot?: ProjectDeliverableSlotView; onClose: () => void }) {
  const save = useWorkflowChange<SlotValues>(projectId, (values, csrf) => {
    const input = {
      name: String(values.name ?? "").trim(), required: Boolean(values.required), description: String(values.description ?? "").trim(),
      issueKinds: values.issueKinds?.length ? values.issueKinds : null,
    };
    return slot
      ? workApi.updateDeliverableSlot(projectId, slot.id, { version: slot.rowVersion, ...input }, csrf)
      : workApi.createDeliverableSlot(projectId, { stage: stage.stage as DeliverableStage, kind: "pull_request", ...input }, csrf);
  }, slot ? "已更新交付物" : "已添加交付物");
  // A PR deliverable is met only through a linked PR, which needs a switched-on code connection in the project.
  const connections = useQuery({ queryKey: ["code-connections", projectId, "deliverable-slot"], queryFn: () => workApi.listCodeConnections(projectId) });
  const unconnected = connections.isSuccess && !connections.data.connections.some(connection => connection.enabled);
  return <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) onClose(); }}
    title={slot ? `编辑交付物 ${slot.name}` : `在「${stage.label}」中添加交付物`} visible width={dialogWidth}>
    <div className="project-dialog">
      <p className="project-dialog__intro">目前只支持 PR 交付物：工作项有关联的 PR 合并到交付分支、且必需检查都通过时自动满足，不需要手动提交；检查失败、或代码信息还没更新时会变回未满足（代码信息会自动更新，请稍后再看）。必填的交付物未满足时，工作项不能向后离开「{stage.label}」。</p>
      {unconnected ? <Banner closeIcon={null} description={<span>项目还没有连接代码仓库，PR 交付物将无法满足；设为必填会让工作项停在「{stage.label}」。请先在<Link to={`/projects/${encodeURIComponent(projectId)}/manage?tab=integrations`}>“成员与设置 → 集成”</Link>中连接仓库。</span>} fullMode={false} type="warning" /> : null}
      <Form<SlotValues> autoScrollToError className="project-dialog__form" onSubmit={values => save.mutate(values, { onSuccess: onClose })} onSubmitFail={focusFirstInvalidField}
        initValues={{ name: slot?.name ?? "代码合并", required: slot?.required ?? false, description: slot?.description ?? "", issueKinds: slot?.issueKinds ?? [] }}>
        <Form.Input field="name" label="名称" maxLength={30} placeholder="如：代码合并" rules={[{ required: true, message: "请输入交付物名称。" }]} />
        <Form.Checkbox field="required" noLabel>必填：未满足时不能离开这个阶段</Form.Checkbox>
        <Form.Select extraText="不选表示所有类型都需要。" field="issueKinds" label="适用类型" multiple optionList={issueKinds.map(kind => ({ value: kind, label: issueKindLabels[kind] }))} style={{ width: "100%" }} />
        <Form.TextArea field="description" label="说明" maxLength={200} rows={2} placeholder="如：功能代码合并到 main，CI 通过" />
        {save.isError ? <Banner bordered description={errorMessage(save.error, "保存失败")} fullMode={false} title="无法保存交付物" type="danger" /> : null}
        <div className="project-dialog__actions">
          <Button disabled={save.isPending} onClick={onClose} theme="borderless">取消</Button>
          <Button htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
        </div>
      </Form>
    </div>
  </Modal>;
}

/** The PR slots of one stage: what work must deliver before it leaves the stage. */
function StageDeliverables({ projectId, stage, slots, canEdit, onDialog }: {
  projectId: string; stage: ProjectStageView; slots: ProjectDeliverableSlotView[]; canEdit: boolean; onDialog: (dialog: Dialog) => void;
}) {
  const reorder = useWorkflowChange<string[]>(projectId, (slotIds, csrf) => workApi.reorderDeliverableSlots(projectId, { stage: stage.stage as DeliverableStage, slotIds }, csrf), "已调整顺序");
  const toggle = useWorkflowChange<ProjectDeliverableSlotView>(projectId, (slot, csrf) => workApi.updateDeliverableSlot(projectId, slot.id, { version: slot.rowVersion, archived: !slot.archived }, csrf), "已更新交付物");
  const remove = useWorkflowChange<ProjectDeliverableSlotView>(projectId, (slot, csrf) => workApi.deleteDeliverableSlot(projectId, slot.id, { version: slot.rowVersion }, csrf), "已删除交付物");
  const move = (index: number, offset: number) => {
    const ids = slots.map(slot => slot.id);
    [ids[index], ids[index + offset]] = [ids[index + offset]!, ids[index]!];
    reorder.mutate(ids);
  };
  const failure = reorder.error ?? toggle.error ?? remove.error;
  if (slots.length === 0 && !canEdit) return null;
  return <div className="project-workflow__handler-rules">
    <span className="text-xs text-muted-foreground">离开前须交付：</span>
    {slots.length === 0 ? <span className="text-xs text-muted-foreground">未设置。</span> : <ol className="project-workflow__statuses">
      {slots.map((slot, index) => <li key={slot.id}>
        <Tag color={slot.archived ? "grey" : "violet"} size="small" type={slot.archived ? "ghost" : "light"}>PR</Tag>
        <span className="text-sm">{slot.name}</span>
        <span className="text-xs text-muted-foreground">{slot.required ? "必填" : "选填"}{slot.issueKinds ? ` · 仅${slot.issueKinds.map(kind => issueKindLabels[kind]).join("、")}` : ""} · 由代码信号满足</span>
        {slot.archived ? <Tag color="grey" size="small" type="ghost">已停用</Tag> : null}
        <span className="project-workflow__description">{slot.description}</span>
        {canEdit ? <span className="project-workflow__status-actions">
          <Button aria-label={`上移交付物 ${slot.name}`} disabled={index === 0 || reorder.isPending} icon={<IconArrowUp />} onClick={() => move(index, -1)} size="small" theme="borderless" type="tertiary" />
          <Button aria-label={`下移交付物 ${slot.name}`} disabled={index === slots.length - 1 || reorder.isPending} icon={<IconArrowDown />} onClick={() => move(index, 1)} size="small" theme="borderless" type="tertiary" />
          <Switch aria-label={`启用交付物 ${slot.name}`} checked={!slot.archived} loading={toggle.isPending && toggle.variables?.id === slot.id} onChange={() => toggle.mutate(slot)} size="small" />
          <Button aria-label={`编辑交付物 ${slot.name}`} icon={<IconEditStroked />} onClick={() => onDialog({ kind: "deliverable", stage, slot })} size="small" theme="borderless" type="tertiary" />
          <Button loading={remove.isPending && remove.variables?.id === slot.id} onClick={() => remove.mutate(slot)} size="small" theme="borderless" type="danger">删除</Button>
        </span> : null}
      </li>)}
    </ol>}
    {canEdit ? <Button icon={<IconPlus />} onClick={() => onDialog({ kind: "deliverable", stage })} size="small" theme="borderless">添加 PR 交付物</Button> : null}
    {failure ? <Banner bordered description={errorMessage(failure, "操作失败")} fullMode={false} type="danger" /> : null}
  </div>;
}

type Dialog =
  | { kind: "deliverable"; stage: ProjectStageView; slot?: ProjectDeliverableSlotView }
  | { kind: "handler"; status: ProjectWorkflowStatusView; rule?: ProjectHandlerRuleView }
  | { kind: "rule"; rule?: ProjectStatusRuleView }
  | { kind: "severity"; level: ProjectSeverityView }
  | { kind: "type"; type: ProjectKindView }
  | { kind: "status"; stage: ProjectStageView; status?: ProjectWorkflowStatusView }
  | { kind: "archive"; status: ProjectWorkflowStatusView }
  | { kind: "stage"; stage: ProjectStageView }
  | { kind: "priority"; level: ProjectPriorityView }
  | { kind: "role"; role: ProjectRoleView };

/** The switchable gates on entering review and done. */
const gateLabels: Array<[keyof StageGates, string]> = [["childrenClosed", "子项全部结束"], ["linkedBugsClosed", "关联缺陷全部结束"]];

function StageBlock({ projectId, stage, statuses, roles, handlerRules, slots, canEdit, onDialog }: {
  projectId: string; stage: ProjectStageView; statuses: ProjectWorkflowStatusView[]; roles: ProjectRoleView[]; handlerRules: ProjectHandlerRuleView[];
  slots: ProjectDeliverableSlotView[]; canEdit: boolean; onDialog: (dialog: Dialog) => void;
}) {
  const active = statuses.filter(status => !status.archived);
  const archived = statuses.filter(status => status.archived);
  const toggle = useWorkflowChange<boolean>(projectId, (enabled, csrf) => workApi.updateStage(projectId, stage.stage, {
    label: stage.label === stage.defaultLabel ? null : stage.label, enabled,
  }, csrf), "已更新阶段");
  const reorder = useWorkflowChange<string[]>(projectId, (statusIds, csrf) => workApi.reorderStatuses(projectId, { stage: stage.stage, statusIds }, csrf), "已调整顺序");
  const restore = useWorkflowChange<ProjectWorkflowStatusView>(projectId, (status, csrf) => workApi.restoreStatus(projectId, status.id, { version: status.rowVersion }, csrf), "已恢复状态");
  const move = (index: number, offset: number) => {
    const ids = active.map(status => status.id);
    [ids[index], ids[index + offset]] = [ids[index + offset]!, ids[index]!];
    reorder.mutate(ids);
  };
  const gate = useWorkflowChange<StageGates>(projectId, (gates, csrf) => workApi.updateStage(projectId, stage.stage, {
    label: stage.label === stage.defaultLabel ? null : stage.label, enabled: stage.enabled, gates,
  }, csrf), "已更新门禁");
  const failure = toggle.error ?? reorder.error ?? restore.error ?? gate.error;
  return <section className="project-workflow__stage" data-disabled={!stage.enabled || undefined}>
    <header className="project-workflow__stage-header">
      <div className="project-workflow__stage-title">
        <strong>{stage.label}</strong>
        {stage.label !== stage.defaultLabel ? <span className="text-xs text-muted-foreground">默认名：{stage.defaultLabel}</span> : null}
        <span className="text-xs text-muted-foreground">{stage.issueCount} 项</span>
        {!stage.enabled ? <Tag color="grey" size="small" type="ghost">已停用</Tag> : null}
      </div>
      {canEdit ? <div className="project-workflow__stage-actions">
        {stage.optional ? <Switch aria-label={`启用阶段 ${stage.label}`} checked={stage.enabled} loading={toggle.isPending} onChange={checked => toggle.mutate(checked)} size="small" /> : null}
        <Button aria-label={`重命名阶段 ${stage.label}`} icon={<IconEditStroked />} onClick={() => onDialog({ kind: "stage", stage })} size="small" theme="borderless" type="tertiary" />
        <Button icon={<IconPlus />} onClick={() => onDialog({ kind: "status", stage })} size="small" theme="borderless">添加状态</Button>
      </div> : null}
    </header>
    {stage.gates ? <div className="project-workflow__gates">
      <span className="text-xs text-muted-foreground">进入前须满足：</span>
      {gateLabels.map(([key, label]) => <label className="project-workflow__gate" key={key}>
        <Switch aria-label={`进入「${stage.label}」前${label}`} checked={stage.gates![key]} disabled={!canEdit} loading={gate.isPending && gate.variables?.[key] !== stage.gates![key]}
          onChange={checked => gate.mutate({ ...stage.gates!, [key]: checked })} size="small" />
        <span className="text-xs">{label}</span>
      </label>)}
    </div> : null}
    <ol className="project-workflow__statuses">
      {active.map((status, index) => <li key={status.id}>
        <Tag color={status.color} size="small" type="light">{status.name}</Tag>
        {index === 0 && active.length > 1 ? <span className="text-xs text-muted-foreground">默认</span> : null}
        {status.handlerRole ? <span className="text-xs text-muted-foreground">处理：{roleLabel(roles, status.handlerRole)}{status.claimable && appointedRoles.includes(status.handlerRole) ? "（可认领）" : ""}</span> : null}
        {status.requiresNote || status.entryFields.length > 0 ? <span className="text-xs text-muted-foreground">
          移入需填：{[...status.requiresNote ? ["附言"] : [], ...status.entryFields].join("、")}
        </span> : null}
        {status.wipLimit ? <span className="text-xs text-muted-foreground">上限 {status.wipLimit}</span> : null}
        <span className="project-workflow__description">{status.description}</span>
        <span className="text-xs text-muted-foreground">{status.issueCount} 项</span>
        {canEdit ? <span className="project-workflow__status-actions">
          <Button aria-label={`上移 ${status.name}`} disabled={index === 0 || reorder.isPending} icon={<IconArrowUp />} onClick={() => move(index, -1)} size="small" theme="borderless" type="tertiary" />
          <Button aria-label={`下移 ${status.name}`} disabled={index === active.length - 1 || reorder.isPending} icon={<IconArrowDown />} onClick={() => move(index, 1)} size="small" theme="borderless" type="tertiary" />
          <Button aria-label={`编辑 ${status.name}`} icon={<IconEditStroked />} onClick={() => onDialog({ kind: "status", stage, status })} size="small" theme="borderless" type="tertiary" />
          <Button disabled={active.length <= 1} onClick={() => onDialog({ kind: "archive", status })} size="small" theme="borderless" type="danger">停用</Button>
        </span> : null}
        {status.handlerRole && appointedRoles.includes(status.handlerRole)
          ? <HandlerRules canEdit={canEdit} onDialog={onDialog} projectId={projectId} rules={handlerRules.filter(rule => rule.statusId === status.id)} status={status} /> : null}
      </li>)}
    </ol>
    {(deliverableStages as readonly IssueStatus[]).includes(stage.stage)
      ? <StageDeliverables canEdit={canEdit} onDialog={onDialog} projectId={projectId} slots={slots} stage={stage} /> : null}
    {archived.length > 0 ? <div className="project-workflow__archived">
      <span className="text-xs text-muted-foreground">已停用：</span>
      {archived.map(status => <span className="project-workflow__archived-item" key={status.id}>
        <Tag color="grey" size="small" type="ghost">{status.name}</Tag>
        {canEdit ? <Button loading={restore.isPending && restore.variables?.id === status.id} onClick={() => restore.mutate(status)} size="small" theme="borderless">恢复</Button> : null}
      </span>)}
    </div> : null}
    {failure ? <Banner bordered description={errorMessage(failure, "操作失败")} fullMode={false} type="danger" /> : null}
  </section>;
}

function PriorityRow({ projectId, level, canEdit, onDialog }: { projectId: string; level: ProjectPriorityView; canEdit: boolean; onDialog: (dialog: Dialog) => void }) {
  const toggle = useWorkflowChange<boolean>(projectId, (enabled, csrf) => workApi.updatePriorityLevel(projectId, level.level, {
    label: level.label === level.defaultLabel ? null : level.label, color: level.color, description: level.description, enabled,
  }, csrf), "已更新优先级");
  return <li>
    <Tag color={level.color} size="small" type="light">{level.label}</Tag>
    {level.label !== level.defaultLabel ? <span className="text-xs text-muted-foreground">默认名：{level.defaultLabel}</span> : null}
    <span className="project-workflow__description">{level.description}</span>
    {!level.enabled ? <Tag color="grey" size="small" type="ghost">已停用</Tag> : null}
    {canEdit ? <span className="project-workflow__status-actions">
      {level.required ? <span className="text-xs text-muted-foreground">默认档位</span>
        : <Switch aria-label={`启用优先级 ${level.label}`} checked={level.enabled} loading={toggle.isPending} onChange={checked => toggle.mutate(checked)} size="small" />}
      <Button aria-label={`编辑优先级 ${level.label}`} icon={<IconEditStroked />} onClick={() => onDialog({ kind: "priority", level })} size="small" theme="borderless" type="tertiary" />
    </span> : null}
    {toggle.isError ? <Banner bordered description={errorMessage(toggle.error, "操作失败")} fullMode={false} type="danger" /> : null}
  </li>;
}

/** Stages, statuses, priority levels and role names of a project; managers of an active project change them. */
/** Who may hold the project's roles; switching to the strict mode lists, and can fill, the duties current holders lack. */
function HandlerScopeSetting({ projectId, scope, canEdit }: { projectId: string; scope: HandlerScope; canEdit: boolean }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [grant, setGrant] = useState(true);
  const gaps = useQuery({ queryKey: ["handlerScope", projectId], queryFn: () => workApi.handlerScope(projectId), enabled: confirming });
  const save = useMutation({
    mutationFn: (input: { handlerScope: HandlerScope; grantMissingDuties?: boolean }) => workApi.updateHandlerScope(projectId, input, session.csrfToken),
    onSuccess: (result) => {
      setConfirming(false);
      void queryClient.invalidateQueries({ queryKey: ["projectWorkflow", projectId] });
      void queryClient.invalidateQueries({ queryKey: ["project-member-duties", projectId] });
      void queryClient.invalidateQueries({ queryKey: ["project-members", projectId] });
      Toast.success(result.handlerScope === "open" ? "项目成员现在都可以担任任意角色" : "现在只有设为可担任的成员才能担任对应角色");
    },
  });
  const change = (next: HandlerScope) => {
    if (next === scope) return;
    if (next === "duty") { setGrant(true); setConfirming(true); return; }
    save.mutate({ handlerScope: "open" });
  };
  return <div className="project-workflow__handler-scope">
    <div className="flex flex-wrap items-center gap-3">
      <span className="font-medium">谁能担任角色</span>
      <Select aria-label="谁能担任角色" disabled={!canEdit || save.isPending} onChange={value => change(value as HandlerScope)}
        optionList={handlerScopes.map(value => ({ value, label: handlerScopeLabels[value] }))} value={scope} />
    </div>
    <p className="text-sm text-muted-foreground">{scope === "open"
      ? "项目的任意成员都能担任负责人、评审、测试、验收、发布；“可担任”只用于推荐人选和决定待认领提醒发给谁。"
      : "成员只能担任设为“可担任”的角色，在成员设置中修改。"}</p>
    {save.isError && !confirming ? <Banner bordered description={errorMessage(save.error, "修改失败")} fullMode={false} type="danger" /> : null}
    {confirming ? <Modal centered closable={!save.isPending} maskClosable={!save.isPending} okButtonProps={{ loading: save.isPending, disabled: gaps.isPending }}
      okText="改为按可担任角色限定" onCancel={() => { if (!save.isPending) setConfirming(false); }} onOk={() => save.mutate({ handlerScope: "duty", grantMissingDuties: grant })}
      title="按可担任角色限定" visible width={dialogWidth}>
      <div className="flex flex-col gap-3">
        <p>之后指派、认领和默认带出都只考虑设为可担任对应角色的成员。已经在角色上的人保留不变。</p>
        {gaps.isPending ? <LoadingPanel rows={2} /> : gaps.isError ? <ErrorPanel error={gaps.error} onRetry={() => gaps.refetch()} title="无法读取当前角色人员" /> : gaps.data.gaps.length > 0 ? <>
          <p>以下成员正担任未设为可担任的角色：</p>
          <ul className="list-disc pl-5 text-sm">
            {gaps.data.gaps.map(gap => <li key={gap.personId}>{gap.name}：{gap.duties.map(duty => dutyLabels[duty]).join("、")}</li>)}
          </ul>
          <Checkbox checked={grant} onChange={event => setGrant(Boolean(event.target.checked))}>同时把这些角色设为他们可担任</Checkbox>
        </> : <p className="text-sm text-muted-foreground">当前没有人担任未设为可担任的角色。</p>}
        {save.isError ? <Banner bordered description={errorMessage(save.error, "修改失败")} fullMode={false} type="danger" /> : null}
      </div>
    </Modal> : null}
  </div>;
}

export function ProjectWorkflowPanel({ project }: { project: ProjectRecordView }) {
  const workflow = useQuery({ queryKey: ["projectWorkflow", project.id], queryFn: () => workApi.workflow(project.id) });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  if (workflow.isPending) return <LoadingPanel rows={4} />;
  if (workflow.isError) return <ErrorPanel error={workflow.error} onRetry={() => workflow.refetch()} title="无法加载流程配置" />;
  const view = workflow.data;
  const statusesOf = (stage: IssueStatus) => view.statuses.filter(status => status.stage === stage);
  const close = () => setDialog(null);
  return <div className="flex flex-col gap-4">
    <section aria-labelledby="project-workflow-heading" className="project-manage-section">
      <div className="project-manage-section__header">
        <div className="project-manage-section__copy">
          <h2 id="project-workflow-heading">阶段与状态</h2>
          <p>七个阶段的含义与流转规则固定，可以改显示名称；每个阶段下可以细分多个状态，例如进行中阶段下的“开发中”“测试中”“测试服部署”。工作进入阶段而未指定状态时，落在排第一的状态。待规划到待验收的阶段还可以设置交付物：必填的交付物满足后，工作才能向后离开该阶段。</p>
        </div>
      </div>
      <div className="project-workflow__stages">
        {view.stages.map(stage => <StageBlock canEdit={view.canEdit} handlerRules={view.handlerRules} key={stage.stage} slots={view.deliverableSlots.filter(slot => slot.stage === stage.stage)} onDialog={setDialog} projectId={project.id} roles={view.roles} stage={stage} statuses={statusesOf(stage.stage)} />)}
      </div>
    </section>
    <StatusRulesSection onDialog={setDialog} projectId={project.id} view={view} />
    <section aria-labelledby="project-kind-heading" className="project-manage-section">
      <div className="project-manage-section__header">
        <div className="project-manage-section__copy">
          <h2 id="project-kind-heading">类型</h2>
          <p>需求、任务、缺陷三种类型的含义固定，只有缺陷有严重程度。可以改名称和颜色，也可以停用不用的类型：停用后不能再选，已有的工作项保留原值。</p>
        </div>
      </div>
      <ol className="project-workflow__statuses">
        {view.kinds.map(type => <KindRow canEdit={view.canEdit} key={type.kind} onDialog={setDialog} projectId={project.id} type={type} />)}
      </ol>
    </section>
    <section aria-labelledby="project-severity-heading" className="project-manage-section">
      <div className="project-manage-section__header">
        <div className="project-manage-section__copy">
          <h2 id="project-severity-heading">严重程度</h2>
          <p>只有缺陷有严重程度，描述缺陷的影响，与决定处理先后的优先级相互独立。四档从致命到轻微依次降低，可以改名称、颜色和说明；新缺陷默认“一般”。</p>
        </div>
      </div>
      <ol className="project-workflow__statuses">
        {view.severities.map(level => <li key={level.level}>
          <Tag color={level.color} size="small" type="light">{level.label}</Tag>
          {level.label !== level.defaultLabel ? <span className="text-xs text-muted-foreground">默认名：{level.defaultLabel}</span> : null}
          <span className="project-workflow__description">{level.description}</span>
          {view.canEdit ? <span className="project-workflow__status-actions">
            <Button aria-label={`编辑严重程度 ${level.label}`} icon={<IconEditStroked />} onClick={() => setDialog({ kind: "severity", level })} size="small" theme="borderless" type="tertiary" />
          </span> : null}
        </li>)}
      </ol>
    </section>
    <section aria-labelledby="project-priority-heading" className="project-manage-section">
      <div className="project-manage-section__header">
        <div className="project-manage-section__copy">
          <h2 id="project-priority-heading">优先级</h2>
          <p>五个档位从紧急到无依次降低，顺序固定。可以改名称、颜色和说明，也可以停用不用的档位：停用后不能再选，已经选了的工作项保留原值。</p>
        </div>
      </div>
      <ol className="project-workflow__statuses">
        {view.priorities.map(level => <PriorityRow canEdit={view.canEdit} key={level.level} level={level} onDialog={setDialog} projectId={project.id} />)}
      </ol>
    </section>
    <section aria-labelledby="project-role-heading" className="project-manage-section">
      <div className="project-manage-section__header">
        <div className="project-manage-section__copy">
          <h2 id="project-role-heading">角色</h2>
          <p>每个工作项有六个固定角色，名称可以按团队习惯修改。</p>
        </div>
      </div>
      <HandlerScopeSetting canEdit={view.canEdit} projectId={project.id} scope={view.handlerScope} />
      <ol className="project-workflow__statuses">
        {view.roles.map(role => <li key={role.role}>
          <span>{role.label}</span>
          {role.label !== role.defaultLabel ? <span className="text-xs text-muted-foreground">默认名：{role.defaultLabel}</span> : null}
          {view.canEdit ? <span className="project-workflow__status-actions">
            <Button aria-label={`重命名角色 ${role.label}`} icon={<IconEditStroked />} onClick={() => setDialog({ kind: "role", role })} size="small" theme="borderless" type="tertiary" />
          </span> : null}
        </li>)}
      </ol>
    </section>
    {dialog?.kind === "deliverable" ? <DeliverableSlotDialog onClose={close} projectId={project.id} slot={dialog.slot} stage={dialog.stage} /> : null}
    {dialog?.kind === "handler" ? <HandlerRuleDialog onClose={close} projectId={project.id} roles={view.roles} rule={dialog.rule} status={dialog.status} /> : null}
    {dialog?.kind === "rule" ? <RuleDialog onClose={close} projectId={project.id} rule={dialog.rule} statuses={view.statuses} /> : null}
    {dialog?.kind === "severity" ? <SeverityDialog level={dialog.level} onClose={close} projectId={project.id} /> : null}
    {dialog?.kind === "type" ? <KindDialog onClose={close} projectId={project.id} type={dialog.type} /> : null}
    {dialog?.kind === "role" ? <RoleLabelDialog onClose={close} projectId={project.id} role={dialog.role} /> : null}
    {dialog?.kind === "status" ? <StatusDialog onClose={close} projectId={project.id} roles={view.roles} stage={dialog.stage} status={dialog.status} /> : null}
    {dialog?.kind === "archive" ? <ArchiveDialog onClose={close} projectId={project.id} siblings={statusesOf(dialog.status.stage).filter(status => !status.archived && status.id !== dialog.status.id)} status={dialog.status} /> : null}
    {dialog?.kind === "stage" ? <StageLabelDialog onClose={close} projectId={project.id} stage={dialog.stage} /> : null}
    {dialog?.kind === "priority" ? <PriorityDialog level={dialog.level} onClose={close} projectId={project.id} /> : null}
  </div>;
}
