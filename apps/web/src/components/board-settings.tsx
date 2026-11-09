import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Checkbox, Modal, Radio, RadioGroup, Switch, Tag, Toast } from "@douyinfe/semi-ui";
import { cardFieldLabels, cardFields, type BoardPreferencesView, type CardField, type ProjectWorkflowView } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { workApi } from "@/lib/work-api";
import { modalBodyStyle } from "@/lib/form";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** Card fields and board columns; personal choices affect only the viewer, managers can also set the project default. */
export function BoardSettingsDialog({ projectId, preferences, workflow, onClose }: {
  projectId: string; preferences: BoardPreferencesView; workflow: ProjectWorkflowView; onClose: () => void;
}) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [own, setOwn] = useState(preferences.personalFields !== null);
  const [fields, setFields] = useState<CardField[]>(preferences.fields);
  const [hidden, setHidden] = useState(new Set(preferences.hiddenStatusIds));
  const [collapsed, setCollapsed] = useState(new Set(preferences.collapsedStatusIds));
  const saved = (view: BoardPreferencesView) => queryClient.setQueryData(["boardPreferences", projectId], view);
  const savePersonal = useMutation({
    mutationFn: () => workApi.updateBoardPreferences(projectId, { fields: own ? fields : null, hiddenStatusIds: [...hidden], collapsedStatusIds: [...collapsed] }, session.csrfToken),
    onSuccess: view => { saved(view); Toast.success("已保存看板设置"); onClose(); },
  });
  const saveProject = useMutation({
    mutationFn: () => workApi.updateProjectCardFields(projectId, { fields }, session.csrfToken),
    onSuccess: view => { saved(view); Toast.success("已设为项目默认卡片字段"); },
  });
  const toggle = (set: Set<string>, id: string, on: boolean) => { const next = new Set(set); if (on) next.add(id); else next.delete(id); return next; };
  const shownFields = own ? fields : preferences.projectFields;
  const statuses = workflow.statuses.filter(status => !status.archived);
  const stageLabel = (stage: string) => workflow.stages.find(entry => entry.stage === stage)?.label ?? stage;
  const failure = savePersonal.error ?? saveProject.error;
  return <Modal bodyStyle={modalBodyStyle} centered okButtonProps={{ loading: savePersonal.isPending }} okText="保存" onCancel={onClose} onOk={() => savePersonal.mutate()} title="卡片配置" visible width="min(560px, calc(100vw - 32px))">
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">卡片显示的字段</h3>
        <RadioGroup onChange={event => { const next = event.target.value === "own"; setOwn(next); if (next) setFields(preferences.fields); }} value={own ? "own" : "project"}>
          <Radio value="project">跟随项目默认</Radio>
          <Radio value="own">只为我自定义</Radio>
        </RadioGroup>
        <div className="flex flex-wrap gap-3">
          {cardFields.map(field => <Checkbox checked={shownFields.includes(field)} key={field}
            onChange={event => {
              // Changing a field makes it the viewer's own set, starting from what is shown now.
              setFields(event.target.checked ? cardFields.filter(entry => entry === field || shownFields.includes(entry)) : shownFields.filter(entry => entry !== field));
              setOwn(true);
            }}>{cardFieldLabels[field]}</Checkbox>)}
        </div>
        {preferences.canEditProject ? <div>
          <Button disabled={!own} loading={saveProject.isPending} onClick={() => saveProject.mutate()} size="small" theme="light">将当前勾选设为项目默认</Button>
          <p className="mt-1 text-xs text-muted-foreground">项目默认对没有自定义的成员生效。</p>
        </div> : null}
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">看板的列</h3>
        <p className="text-xs text-muted-foreground">只影响你自己的看板。折叠的列只显示名称和数量。</p>
        <ul className="flex flex-col gap-1">{statuses.map(status => <li className="flex flex-wrap items-center gap-3" key={status.id}>
          <span className="w-20 text-xs text-muted-foreground">{stageLabel(status.stage)}</span>
          <Tag color={status.color} size="small" type="light">{status.name}</Tag>
          <span className="ml-auto inline-flex items-center gap-2 text-xs">显示<Switch checked={!hidden.has(status.id)} onChange={on => setHidden(current => toggle(current, status.id, !on))} size="small" /></span>
          <span className="inline-flex items-center gap-2 text-xs">折叠<Switch checked={collapsed.has(status.id)} disabled={hidden.has(status.id)} onChange={on => setCollapsed(current => toggle(current, status.id, on))} size="small" /></span>
        </li>)}</ul>
      </section>
      {failure ? <Banner bordered description={errorText(failure, "保存失败")} fullMode={false} type="danger" /> : null}
    </div>
  </Modal>;
}
