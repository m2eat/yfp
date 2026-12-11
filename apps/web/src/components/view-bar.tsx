import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Checkbox, Dropdown, Input, Modal, Radio, RadioGroup, TextArea, Toast } from "@douyinfe/semi-ui";
import { IconMore, IconBookmark } from "@douyinfe/semi-icons";
import type { SavedViewView } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { viewApi } from "@/lib/work-api";
import { applyViewToState, differsFromView, workStateToViewDisplay, workStateToViewQuery, type WorkUrlState } from "@/lib/work-query";
import "./view-bar.css";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** Saving a view's current query, display and source under a new name. */
export function SaveViewDialog({ open, title, allowProject, onClose, onSave, pending }: {
  open: boolean;
  title: string;
  /** Offer a project view (seen by the project's members) besides a personal one. */
  allowProject: boolean;
  pending: boolean;
  onClose: () => void;
  onSave: (input: { name: string; description: string; scope: "project" | "personal"; pinned: boolean }) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [scope, setScope] = useState<"project" | "personal">("personal");
  const [pinned, setPinned] = useState(true);
  return <Modal okButtonProps={{ disabled: !name.trim(), loading: pending }} okText="保存" onCancel={onClose} onOk={() => onSave({ name: name.trim(), description: description.trim(), scope: allowProject ? scope : "personal", pinned })} title={title} visible={open}>
    <div className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm">视图名称<Input aria-label="视图名称" maxLength={60} onChange={setName} placeholder="如：本迭代的 P0 缺陷" value={name} /></label>
      <label className="flex flex-col gap-1 text-sm">说明（可不填）<TextArea aria-label="视图说明" maxCount={500} onChange={setDescription} rows={2} value={description} /></label>
      {allowProject ? <RadioGroup aria-label="谁能看到" onChange={event => setScope(event.target.value as "project" | "personal")} value={scope}>
        <Radio value="personal">个人视图：只有我能看到</Radio>
        <Radio value="project">项目视图：项目成员都能看到</Radio>
      </RadioGroup> : null}
      <Checkbox checked={pinned} onChange={event => setPinned(Boolean(event.target.checked))}>钉选到视图切换条</Checkbox>
      <p className="text-xs text-muted-foreground">视图只保存条件，不改变谁能看到哪些工作项：每个人打开时只看到自己有权查看的工作项。</p>
    </div>
  </Modal>;
}

/**
 * The work item page's views: built-in, the project's pinned views and the viewer's own. Opening one sets the page's
 * filters; changing them afterwards stays on this page until saved.
 */
export function ViewBar({ projectId, state, onApply, canIncludeDescendants, archived }: {
  projectId: string;
  state: WorkUrlState;
  onApply: (next: WorkUrlState) => void;
  canIncludeDescendants: boolean;
  archived: boolean;
}) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const me = session.person.id;
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const views = useQuery({ queryKey: ["views", projectId], queryFn: () => viewApi.list(projectId), staleTime: 15_000 });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["views"] });
  const all = views.data ?? [];
  const current = state.viewId ? all.find(view => view.id === state.viewId) ?? null : null;
  const dirty = current ? differsFromView(state, current, me, canIncludeDescendants) : false;
  const shown = all.filter(view => view.preset || view.pinned || view.id === state.viewId);
  const more = all.filter(view => !shown.includes(view));
  const sourceFor = (view?: SavedViewView) => ({
    projectIds: view?.source.projectIds ?? [projectId],
    includeChildren: canIncludeDescendants ? state.includeDescendants : view?.source.includeChildren ?? false,
  });

  const saveAs = useMutation({
    mutationFn: (input: { name: string; description: string; scope: "project" | "personal"; pinned: boolean }) => viewApi.save({
      ...input, projectId: input.scope === "project" ? projectId : null,
      source: { projectIds: [projectId], includeChildren: state.includeDescendants },
      query: workStateToViewQuery(state), display: workStateToViewDisplay(state),
    }, session.csrfToken),
    onSuccess: view => {
      setSaveAsOpen(false);
      void refresh();
      onApply({ ...state, viewId: view.id });
      Toast.success(`已保存视图「${view.name}」`);
    },
    onError: error => Toast.error(errorText(error, "无法保存视图")),
  });
  const save = useMutation({
    mutationFn: (view: SavedViewView) => viewApi.update(view.id, {
      version: view.rowVersion, query: workStateToViewQuery(state), display: workStateToViewDisplay(state),
      ...(view.scope === "project" || canIncludeDescendants ? { source: sourceFor(view) } : {}),
    }, session.csrfToken),
    onSuccess: view => { void refresh(); Toast.success(`已更新视图「${view.name}」`); },
    onError: error => Toast.error(errorText(error, "无法保存视图，可能已被他人修改，请刷新后重试")),
  });
  const pin = useMutation({
    mutationFn: (view: SavedViewView) => viewApi.pin(view.id, { version: view.rowVersion, pinned: !view.pinned }, session.csrfToken),
    onSuccess: () => void refresh(),
    onError: error => Toast.error(errorText(error, "无法钉选视图")),
  });
  const remove = useMutation({
    mutationFn: (view: SavedViewView) => viewApi.remove(view.id, view.rowVersion, session.csrfToken),
    onSuccess: (_result, view) => {
      void refresh();
      if (state.viewId === view.id) onApply({ ...state, viewId: null });
      Toast.success(`已删除视图「${view.name}」`);
    },
    onError: error => Toast.error(errorText(error, "无法删除视图")),
  });

  const open = (view: SavedViewView) => onApply(applyViewToState(state, view, me, canIncludeDescendants));
  const menu = (view: SavedViewView) => view.canEdit ? <Dropdown position="bottomLeft" trigger="click" render={<Dropdown.Menu>
    <Dropdown.Item disabled={archived} onClick={() => pin.mutate(view)}>{view.pinned ? "取消钉选" : "钉选"}</Dropdown.Item>
    <Dropdown.Item disabled={archived} onClick={() => Modal.confirm({
      title: `删除视图「${view.name}」？`, content: view.scope === "project" ? "项目成员都将看不到这个视图。工作项本身不受影响。" : "工作项本身不受影响。",
      okText: "删除", okButtonProps: { type: "danger" }, onOk: () => remove.mutateAsync(view),
    })} type="danger">删除</Dropdown.Item>
  </Dropdown.Menu>}><Button aria-label={`管理视图 ${view.name}`} icon={<IconMore />} size="small" theme="borderless" type="tertiary" /></Dropdown> : null;

  return <div className="view-bar" role="region" aria-label="视图">
    <div className="view-bar__tabs" role="group" aria-label="切换视图">
      <Button aria-pressed={!state.viewId} className="view-bar__tab" data-active={!state.viewId || undefined} onClick={() => onApply({ ...state, viewId: null })} size="small" theme="borderless">当前筛选</Button>
      {shown.map(view => <span className="view-bar__item" key={view.id}>
        <Button aria-pressed={view.id === state.viewId} className="view-bar__tab" data-active={view.id === state.viewId || undefined} onClick={() => open(view)} size="small" theme="borderless"
          title={[view.description, view.preset ? "预置视图" : view.scope === "project" ? `项目视图 · ${view.ownerName ?? ""}` : "个人视图"].filter(Boolean).join(" · ")}>
          {!view.preset && view.pinned ? <IconBookmark size="small" /> : null}{view.name}{!view.preset && view.scope === "personal" ? <span className="view-bar__scope">个人</span> : null}
        </Button>
        {view.id === state.viewId ? menu(view) : null}
      </span>)}
      {more.length ? <Dropdown position="bottomLeft" trigger="click" render={<Dropdown.Menu>
        {more.map(view => <Dropdown.Item key={view.id} onClick={() => open(view)}>{view.name}<span className="view-bar__scope">{view.scope === "project" ? "项目" : "个人"}</span></Dropdown.Item>)}
      </Dropdown.Menu>}><Button size="small" theme="borderless" type="tertiary">更多视图 · {more.length}</Button></Dropdown> : null}
      {!state.viewId ? <Button disabled={archived} onClick={() => setSaveAsOpen(true)} size="small" theme="borderless" type="primary">保存为视图</Button> : null}
    </div>
    {current && dirty ? <div className="view-bar__dirty" role="status">
      <span>未保存的改动</span>
      {current.canEdit ? <Button disabled={archived} loading={save.isPending} onClick={() => save.mutate(current)} size="small" theme="solid">保存</Button> : null}
      <Button disabled={archived} onClick={() => setSaveAsOpen(true)} size="small">另存为</Button>
      <Button onClick={() => open(current)} size="small" theme="borderless">重置</Button>
      {!current.canEdit ? <span className="text-xs text-muted-foreground">{current.preset ? "预置视图不能修改，可另存为自己的视图。" : "这些改动只在你的页面上生效。"}</span> : null}
    </div> : null}
    {views.isError ? <span className="text-xs text-muted-foreground">视图列表暂不可用</span> : null}
    {saveAsOpen ? <SaveViewDialog allowProject={!archived} onClose={() => setSaveAsOpen(false)} onSave={input => saveAs.mutate(input)} open pending={saveAs.isPending} title={current ? `另存为新视图（基于「${current.name}」）` : "保存为视图"} /> : null}
  </div>;
}
