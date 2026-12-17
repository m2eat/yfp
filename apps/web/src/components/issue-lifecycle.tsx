import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Form, Modal, Select, Spin, Toast } from "@douyinfe/semi-ui";
import { IconAlarm, IconBell, IconBellStroked, IconMute, IconMuteStroked } from "@douyinfe/semi-icons";

import {
  issueKindLabels, issueRoleLabels, issueStageLabels, issueWatchReasonLabels, issueWatchRoleLabels,
  type IssueKind, type IssueMoveOptions, type IssueMovePreview, type IssueStatus, type IssueWatchView,
} from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { useWorkspacePanel } from "@/components/workspace-panel";
import { invalidateWorkData } from "@/components/work-view";
import { formatDateTime } from "@/lib/format";
import { modalBodyStyle } from "@/lib/form";
import { workApi, type WorkItem } from "@/lib/work-api";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

const dialogWidth = "min(480px, calc(100vw - 32px))";

/** Why the viewer watches, or could watch again, in a line for the button's hint. */
function watchHint(view: IssueWatchView | undefined): string {
  if (!view) return "";
  const roles = view.implicit.map(role => issueWatchRoleLabels[role]).join("、");
  if (view.watching) {
    if (roles && view.choice !== true) return `因你是${roles}而自动关注，状态变化和新评论会通知你。点击取消关注`;
    if (view.reason) return `因你${issueWatchReasonLabels[view.reason]}而自动关注，状态变化和新评论会通知你。点击取消关注`;
    return "状态变化和新评论会通知你。点击取消关注";
  }
  return roles ? `你是${roles}，已取消关注。点击重新关注` : "关注后收到状态变化和新评论的通知";
}

/** Watch or stop watching the work item; whoever holds a role on it watches until they choose not to. */
export function WatchButton({ item, compact = false }: { item: WorkItem; compact?: boolean }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const watch = useQuery({ queryKey: ["issue-watch", item.id, item.rowVersion], queryFn: () => workApi.issueWatch(item.id), placeholderData: previous => previous });
  const toggle = useMutation({
    mutationFn: (watching: boolean) => workApi.setIssueWatch(item.id, watching, session.csrfToken),
    onSuccess: view => {
      queryClient.setQueryData(["issue-watch", item.id, item.rowVersion], view);
      Toast.success(view.watching ? "已关注，状态变化和新评论会通知你" : view.implicit.length ? "已取消关注，之后不再通知你，可随时重新关注" : "已取消关注");
    },
    onError: error => Toast.error(errorText(error, "操作没有成功，请稍后重试")),
  });
  const view = watch.data?.issueId === item.id ? watch.data : undefined;
  const watching = view?.watching ?? false;
  const title = watchHint(view);
  // Why one watches shows on the button itself, so it can be read without hovering (on a touch screen too).
  const roles = view && view.choice !== true ? view.implicit.map(role => issueWatchRoleLabels[role]).join("、") : "";
  // Compact: why one watches moves into the hover text, so the header keeps to one line.
  return <Button aria-pressed={watching} className="issue-watch-button" disabled={!view} icon={watching ? <IconBell /> : <IconBellStroked />} loading={toggle.isPending}
    onClick={() => toggle.mutate(!watching)} size="small" theme={watching ? "light" : "borderless"} title={compact && roles ? `${title}（${roles}）` : title}>
    {watching ? roles && !compact ? `已关注（${roles}）` : "已关注" : "关注"}{view && view.watcherCount > 0 ? ` · ${view.watcherCount}` : ""}
  </Button>;
}

/** Silence the work item on Feishu: only mentions still reach you there, the inbox keeps everything. */
export function FeishuMuteButton({ item }: { item: WorkItem }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const key = ["issue-watch", item.id, item.rowVersion];
  const watch = useQuery({ queryKey: key, queryFn: () => workApi.issueWatch(item.id), placeholderData: previous => previous });
  const toggle = useMutation({
    mutationFn: (muted: boolean) => workApi.setIssueFeishuMute(item.id, muted, session.csrfToken),
    onSuccess: view => {
      queryClient.setQueryData(key, view);
      Toast.success(view.feishuMuted ? "已在飞书静音，除了提到你的消息都只在站内通知" : "已取消静音，飞书会照常通知你");
    },
    onError: error => Toast.error(errorText(error, "操作没有成功，请稍后重试")),
  });
  const view = watch.data?.issueId === item.id ? watch.data : undefined;
  const muted = view?.feishuMuted ?? false;
  const title = muted ? "已在飞书静音：只有提到你的消息会推到飞书，其余都在站内。点击取消静音" : "在飞书静音这个工作项：只有提到你的消息会推到飞书，其余只在站内通知";
  return <Button aria-label={muted ? "取消飞书静音" : "飞书静音"} aria-pressed={muted} disabled={!view} icon={muted ? <IconMute /> : <IconMuteStroked />} loading={toggle.isPending}
    onClick={() => toggle.mutate(!muted)} size="small" theme={muted ? "light" : "borderless"} title={title} />;
}

/** Nudge whoever handles the work item now, with a line of your own; once in 24 hours for each item. */
export function NudgeButton({ item }: { item: WorkItem }) {
  const recipient = item.handler ?? item.assignee;
  if (item.status === "done" || item.status === "cancelled") return null;
  return <NudgeIssueButton issueId={item.id} recipient={recipient} />;
}

/**
 * Nudge the handler of a given open work item, such as the unfinished predecessor that blocks one's own work. `label`
 * names the button when it is not about the item in front of the person.
 */
export function NudgeIssueButton({ issueId, recipient, label = "催办", subject }: {
  issueId: string; recipient: { id: string; name: string } | null; label?: string; subject?: string;
}) {
  const { session } = useWorkspace();
  const [open, setOpen] = useState(false);
  const status = useQuery({ queryKey: ["issue-nudge", issueId], queryFn: () => workApi.nudgeStatus(issueId), enabled: Boolean(recipient) && recipient?.id !== session.person.id });
  const nudge = useMutation({ mutationFn: (message: string) => workApi.nudgeHandler(issueId, { message }, session.csrfToken) });
  if (!recipient || recipient.id === session.person.id) return null;
  const nextAllowedAt = status.data?.issueId === issueId ? status.data.nextAllowedAt : null;
  return <>
    <Button disabled={Boolean(nextAllowedAt)} icon={<IconAlarm />} onClick={() => setOpen(true)} size="small" theme="borderless"
      title={nextAllowedAt ? `已催办过，${formatDateTime(nextAllowedAt)} 之后可以再催` : `提醒${recipient.name}处理${subject ? `「${subject}」` : ""}`}>{label}</Button>
    {open ? <Modal bodyStyle={modalBodyStyle} centered closable={!nudge.isPending} footer={null} maskClosable={!nudge.isPending} onCancel={() => setOpen(false)}
      title={`催办${recipient.name}`} visible width={dialogWidth}>
      <Form<{ message?: string }> onSubmit={values => nudge.mutate(String(values.message ?? "").trim(), {
        onSuccess: result => { setOpen(false); void status.refetch(); Toast.success(`已提醒${result.recipientName}`); },
        onError: error => Toast.error(errorText(error, "催办没有发出，请稍后重试")),
      })}>
        <p className="mb-2 text-sm text-muted-foreground">{subject ? `为「${subject}」提醒` : ""}{recipient.name}会在站内和飞书收到提醒，看到是你发的。同一工作项 24 小时内只能催办一次。</p>
        <Form.TextArea field="message" label="附言（可选）" maxLength={200} placeholder="例如：今天下班前能给个进展吗？" rows={2} />
        <div className="flex justify-end gap-2">
          <Button disabled={nudge.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button>
          <Button htmlType="submit" loading={nudge.isPending} theme="solid">发送</Button>
        </div>
      </Form>
    </Modal> : null}
  </>;
}

/** Ask for the reason, then freeze the work item. */
export function FreezeDialog({ item, onSaved, onClose }: { item: WorkItem; onSaved: (next: WorkItem) => void; onClose: () => void }) {
  const { session } = useWorkspace();
  const freeze = useMutation({ mutationFn: (reason: string) => workApi.freezeIssue(item.id, { version: item.rowVersion, reason }, session.csrfToken) });
  return <Modal bodyStyle={modalBodyStyle} centered closable={!freeze.isPending} footer={null} maskClosable={!freeze.isPending} onCancel={onClose}
    title={`冻结「${item.title}」`} visible width={dialogWidth}>
    <Form<{ reason?: string }> onSubmit={values => {
      const reason = String(values.reason ?? "").trim();
      if (!reason) return;
      freeze.mutate(reason, {
        onSuccess: frozen => { onSaved(frozen); onClose(); Toast.success("已冻结"); },
        onError: error => Toast.error(errorText(error, "冻结没有成功，请刷新后重试")),
      });
    }}>
      <p className="mb-2 text-sm text-muted-foreground">冻结后仍然可以查看和评论，其他修改（包括流转、编辑、拆分、依赖）都会被拒绝，直到解冻。</p>
      <Form.TextArea field="reason" label="原因" maxLength={500} rows={2} rules={[{ required: true, message: "请填写冻结原因。" }]} />
      <div className="flex justify-end gap-2">
        <Button disabled={freeze.isPending} onClick={onClose} theme="borderless">取消</Button>
        <Button htmlType="submit" loading={freeze.isPending} theme="solid" type="warning">冻结</Button>
      </div>
    </Form>
  </Modal>;
}

/** The notice on a frozen work item, with unfreezing for project managers. */
export function FrozenBanner({ item, canManage, onSaved }: { item: WorkItem; canManage: boolean; onSaved: (next: WorkItem) => void }) {
  const { session } = useWorkspace();
  const unfreeze = useMutation({ mutationFn: () => workApi.unfreezeIssue(item.id, { version: item.rowVersion }, session.csrfToken) });
  if (!item.frozen) return null;
  return <Banner bordered closeIcon={null} fullMode={false} type="warning" title="已冻结，解冻前只能评论"
    description={<span>{item.frozen.reason}（{item.frozen.byName || "项目管理员"}，{formatDateTime(item.frozen.at)}）
      {canManage ? <Button loading={unfreeze.isPending} onClick={() => unfreeze.mutate(undefined, {
        onSuccess: next => { onSaved(next); Toast.success("已解冻"); },
        onError: error => Toast.error(errorText(error, "解冻没有成功，请刷新后重试")),
      })} size="small" theme="borderless">解冻</Button> : null}</span>} />;
}

/** Copy the work item, optionally with its children, and open the copy. */
export function CopyDialog({ item, onClose }: { item: WorkItem; onClose: () => void }) {
  const { session } = useWorkspace();
  const panel = useWorkspacePanel();
  const queryClient = useQueryClient();
  const copy = useMutation({ mutationFn: (values: { title: string; includeChildren: boolean }) => workApi.copyIssue(item.id, values, session.csrfToken) });
  const hasChildren = item.children.total > 0;
  return <Modal bodyStyle={modalBodyStyle} centered closable={!copy.isPending} footer={null} maskClosable={!copy.isPending} onCancel={onClose}
    title={`复制「${item.title}」`} visible width={dialogWidth}>
    <Form<{ title?: string; includeChildren?: boolean }> initValues={{ title: `${item.title}（副本）`.slice(0, 200), includeChildren: false }} onSubmit={values => {
      const title = String(values.title ?? "").trim();
      if (!title) return;
      copy.mutate({ title, includeChildren: Boolean(values.includeChildren) }, {
        onSuccess: result => {
          invalidateWorkData(queryClient, item.projectId, item.id);
          onClose();
          Toast.success(`已复制为 ${result.key}${result.childCount ? `，连同 ${result.childCount} 个子项` : ""}`);
          panel.openDetail(result.issueId);
        },
        onError: error => Toast.error(errorText(error, "复制没有成功，请稍后重试")),
      });
    }}>
      <p className="mb-2 text-sm text-muted-foreground">复制标题、描述、验收标准、类型、优先级、标签和模块；不复制负责人等人员、日期和历史。</p>
      <Form.Input field="title" label="标题" maxLength={200} rules={[{ required: true, message: "请填写标题。" }]} />
      {hasChildren ? <Form.Checkbox field="includeChildren" noLabel>同时复制未取消的子项（保持层级）</Form.Checkbox> : null}
      <div className="flex justify-end gap-2">
        <Button disabled={copy.isPending} onClick={onClose} theme="borderless">取消</Button>
        <Button htmlType="submit" loading={copy.isPending} theme="solid">复制</Button>
      </div>
    </Form>
  </Modal>;
}

type MoveChoices = Omit<IssueMoveOptions, "targetProjectId">;

/** What the move changes beyond the project, one line each; empty when nothing is lost or changed. */
function moveChanges(preview: IssueMovePreview): string[] {
  const lines: string[] = [];
  if (preview.detachFrom) lines.push(`将脱离父项 ${preview.detachFrom.key}「${preview.detachFrom.title}」（父项和子项必须在同一项目）`);
  for (const entry of preview.dropped.labels) lines.push(`${entry.key} 去掉目标项目没有的标签：${entry.labels.join("、")}`);
  for (const entry of preview.dropped.modules) lines.push(`${entry.key} 清空模块「${entry.name}」`);
  for (const entry of preview.dropped.milestones) lines.push(`${entry.key} 清空里程碑「${entry.name}」`);
  for (const entry of preview.removedPeople) {
    const role = entry.role === "collaborator" ? "协作人" : issueRoleLabels[entry.role];
    lines.push(`${entry.key} 的${role}「${entry.name}」将被移除：${entry.reason}`);
  }
  if (preview.losingAccess.length) lines.push(`${preview.losingAccess.map(person => person.name).join("、")} 不是目标项目成员，移动后将看不到它`);
  return lines;
}

/**
 * Move the work item, with every item under it, to another project: pick the project, check what changes (the new key,
 * where it lands, labels, people and parent it loses, who stops seeing it), adjust the type, status, module and
 * milestone, and move. Anything that stops the move is listed at once.
 */
export function MoveDialog({ item, onClose, onMoved }: { item: WorkItem; onClose: () => void; onMoved: (next: WorkItem) => void }) {
  const { session, workContext } = useWorkspace();
  const queryClient = useQueryClient();
  const [targetProjectId, setTargetProjectId] = useState<string | undefined>();
  const [choices, setChoices] = useState<MoveChoices>({});
  const targets = (workContext?.projects ?? []).filter(project => project.id !== item.projectId && !project.archived)
    .sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
  const options: IssueMoveOptions | null = targetProjectId ? { targetProjectId, ...choices } : null;
  const preview = useQuery({
    queryKey: ["issue-move-preview", item.id, item.rowVersion, options],
    queryFn: () => workApi.previewIssueMove(item.id, options!, session.csrfToken),
    enabled: options !== null, retry: false, placeholderData: previous => previous,
  });
  const move = useMutation({
    mutationFn: (checked: IssueMovePreview) => workApi.moveIssue(item.id, { ...options!, version: checked.version, previewHash: checked.previewHash }, session.csrfToken),
  });
  const checked = preview.data && options && preview.data.target.id === options.targetProjectId ? preview.data : undefined;
  const root = checked?.items[0];
  const changes = checked ? moveChanges(checked) : [];
  const stageText = (stage: string) => issueStageLabels[stage as IssueStatus] ?? stage;
  const submit = () => {
    if (!checked || checked.blockers.length) return;
    move.mutate(checked, {
      onSuccess: result => {
        invalidateWorkData(queryClient, item.projectId, item.id);
        invalidateWorkData(queryClient, result.target.id, item.id);
        void queryClient.invalidateQueries({ queryKey: ["issue-parent-candidates"] });
        onMoved(result.issue);
        onClose();
        Toast.success(`已移到「${result.target.name}」，新编号 ${result.key}${result.movedCount > 1 ? `，连同 ${result.movedCount - 1} 个子项` : ""}`);
      },
      onError: error => {
        Toast.error(errorText(error, "移动没有成功，请稍后重试"));
        void preview.refetch();
      },
    });
  };
  return <Modal bodyStyle={modalBodyStyle} centered closable={!move.isPending} footer={null} maskClosable={!move.isPending} onCancel={onClose}
    title={`移动「${item.title}」到其他项目`} visible width="min(560px, calc(100vw - 32px))">
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">连同全部子项一起移动，讨论、附件和历史都会保留；换成目标项目的新编号，旧编号仍能搜到它，移回原项目时恢复原编号。目前只能移动待分诊、待规划或已取消、尚未分派和安排的工作项。</p>
      <label className="flex flex-col gap-1 text-sm">目标项目
        <Select aria-label="目标项目" emptyContent="没有可移入的项目" filter onChange={value => { setTargetProjectId(value as string); setChoices({}); }}
          optionList={targets.map(project => ({ value: project.id, label: `${project.name}（${project.key}）` }))} placeholder="选择要移入的项目" value={targetProjectId} />
      </label>
      {options && preview.isError ? <Banner bordered closeIcon={null} description={errorText(preview.error, "无法核对这次移动")} fullMode={false} title="无法移动到这个项目" type="danger" /> : null}
      {options && !checked && preview.isFetching ? <Spin /> : null}
      {checked && root ? <>
        {checked.blockers.length ? <Banner bordered closeIcon={null} fullMode={false} title="暂时不能移动" type="danger" description={<ul className="m-0 pl-4">
          {checked.blockers.map(blocker => <li key={`${blocker.issueId}:${blocker.code}`}>{blocker.key}「{blocker.title}」：{blocker.message}</li>)}
        </ul>} /> : null}
        <dl className="work-plan-dates">
          <div><dt>新编号</dt><dd>{checked.expectedKey}{checked.items.length > 1 ? `，连同 ${checked.items.length - 1} 个子项` : ""}</dd></div>
          <div><dt>移入后</dt><dd>{stageText(root.toStage)} · {root.toStatusName || "无可用状态"}{!checked.target.manager && root.toStage === "triage" ? `，由「${checked.target.name}」的项目管理员接收` : ""}</dd></div>
        </dl>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm">类型
            <Select aria-label="类型" onChange={value => setChoices(current => ({ ...current, kind: value as IssueKind }))}
              optionList={checked.kind.enabled.map(kind => ({ value: kind, label: issueKindLabels[kind] }))} value={checked.kind.next} />
          </label>
          <label className="flex flex-col gap-1 text-sm">状态
            <Select aria-label="状态" onChange={value => setChoices(current => ({ ...current, statusId: value as string }))}
              optionList={checked.statusOptions.filter(status => status.stage === root.toStage).map(status => ({ value: status.id, label: status.name }))} value={root.toStatusId || undefined} />
          </label>
          <label className="flex flex-col gap-1 text-sm">模块
            <Select aria-label="模块" emptyContent="目标项目没有启用的模块" onChange={value => setChoices(current => ({ ...current, moduleId: (value as string | undefined) ?? null }))} onClear={() => setChoices(current => ({ ...current, moduleId: null }))}
              optionList={checked.modules.map(module => ({ value: module.id, label: module.name }))} placeholder="不设置" showClear value={choices.moduleId ?? undefined} />
          </label>
          <label className="flex flex-col gap-1 text-sm">里程碑
            <Select aria-label="里程碑" emptyContent="目标项目没有未结束的里程碑" onChange={value => setChoices(current => ({ ...current, milestoneId: (value as string | undefined) ?? null }))} onClear={() => setChoices(current => ({ ...current, milestoneId: null }))}
              optionList={checked.milestones.map(milestone => ({ value: milestone.id, label: milestone.name }))} placeholder="不设置" showClear value={choices.milestoneId ?? undefined} />
          </label>
        </div>
        {changes.length ? <Banner bordered closeIcon={null} fullMode={false} title="移动时会发生这些变化" type="warning" description={<ul className="m-0 pl-4">
          {changes.map(line => <li key={line}>{line}</li>)}
        </ul>} /> : null}
      </> : null}
      <div className="flex justify-end gap-2">
        <Button disabled={move.isPending} onClick={onClose} theme="borderless">取消</Button>
        <Button disabled={!checked || checked.blockers.length > 0 || preview.isFetching} loading={move.isPending} onClick={submit} theme="solid">移动</Button>
      </div>
    </div>
  </Modal>;
}
