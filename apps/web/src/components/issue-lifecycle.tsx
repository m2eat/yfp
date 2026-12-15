import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Form, Modal, Toast } from "@douyinfe/semi-ui";
import { IconAlarm, IconBell, IconBellStroked } from "@douyinfe/semi-icons";

import { issueWatchRoleLabels, type IssueWatchView } from "@yfp/contracts";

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
    return roles && view.choice !== true ? `因你是${roles}而自动关注，状态变化和新评论会通知你。点击取消关注` : "状态变化和新评论会通知你。点击取消关注";
  }
  return roles ? `你是${roles}，已取消关注。点击重新关注` : "关注后收到状态变化和新评论的通知";
}

/** Watch or stop watching the work item; whoever holds a role on it watches until they choose not to. */
export function WatchButton({ item }: { item: WorkItem }) {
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
  return <Button aria-pressed={watching} className="issue-watch-button" disabled={!view} icon={watching ? <IconBell /> : <IconBellStroked />} loading={toggle.isPending}
    onClick={() => toggle.mutate(!watching)} size="small" theme={watching ? "light" : "borderless"} title={title}>
    {watching ? roles ? `已关注（${roles}）` : "已关注" : "关注"}{view && view.watcherCount > 0 ? ` · ${view.watcherCount}` : ""}
  </Button>;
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
