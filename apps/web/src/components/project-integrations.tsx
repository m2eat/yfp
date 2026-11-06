import { useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconBell, IconDelete, IconLink, IconPlus, IconRefresh } from "@douyinfe/semi-icons";
import { Banner, Button, Form, Modal, Table, Tag, Toast } from "@douyinfe/semi-ui";
import type { ColumnProps } from "@douyinfe/semi-ui/lib/es/table/interface";
import type {
  ManualNotificationPreviewInput,
  NotificationAction,
  NotificationPreviewView,
  ProjectChatBindingInput,
  ProjectChatBindingView,
  ProjectDeliveryView,
  VisibleChatView,
} from "@yfp/contracts";

import { useWorkCommandEpoch, useWorkspace } from "@/components/workspace";

import { ErrorPanel, LoadingPanel } from "@/components/states";
import { formatDateTime } from "@/lib/format";
import { api } from "@/lib/api";
import { integrationApi } from "@/lib/integrations-api";
import { collaborationApi } from "@/lib/collaboration-api";
import { modalBodyStyle } from "@/lib/form";
import "@/components/project-integrations.css";


const modalWidth = "min(640px, calc(100vw - 32px))";
const tableScroll = { x: 680, y: "var(--yfp-table-body-max-height)" };

type BindingValues = {
  allowedEventKinds?: ProjectChatBindingInput["allowedEventKinds"];
  chatId?: string;
  purpose?: ProjectChatBindingInput["purpose"];
};
type ReminderValues = {
  action?: Exclude<NotificationAction, null>;
  attachmentIds?: string[];
  bindingIds?: string[];
  content?: string;
  personIds?: string[];
};

type ReminderSource = Pick<ManualNotificationPreviewInput, "resource"> & {
  label: string;
};


export type ReminderAttachment = {
  id: string;
  label: string;
};
const deliveryColor = {
  accepted: "green",
  cancelled: "grey",
  expired: "orange",
  failed: "red",
  not_configured: "orange",
  queued: "blue",
  unknown_external: "red",
} as const;

const deliveryLabel: Record<ProjectDeliveryView["status"], string> = {
  accepted: "飞书已接受",
  cancelled: "已取消",
  expired: "已过期",
  failed: "投递失败",
  not_configured: "未配置",
  queued: "等待投递",
  unknown_external: "外部结果未知",
};

function message(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function ChatBindingDialog({ projectId }: { projectId: string }) {
  const { session } = useWorkspace();
  const workCommand = useWorkCommandEpoch();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const chatsQuery = useQuery({
    queryKey: ["visible-feishu-chats", projectId],
    queryFn: () => integrationApi.visibleChats(projectId),
    enabled: open,
  });
  const bindChat = useMutation({
    mutationFn: (input: ProjectChatBindingInput) => integrationApi.bindChat(projectId, session.csrfToken, input, workCommand.requireCurrent()),
    onSuccess: async (binding) => {
      await queryClient.invalidateQueries({ queryKey: ["project-integrations", projectId] });
      setOpen(false);
      Toast.success(`已绑定机器人可见项目群“${binding.chat.name}”。`);
    },
    onError: (error) => setFormError(message(error, "无法绑定项目群")),
  });

  function submit(values: BindingValues) {
    setFormError(null);
    bindChat.mutate({
      allowedEventKinds: values.allowedEventKinds ?? [],
      chatId: values.chatId ?? "",
      purpose: values.purpose ?? "coordination",
    });
  }

  const options = (chatsQuery.data ?? []).map((chat) => ({ label: `${chat.name}（${formatDateTime(chat.lastVerifiedAt)} 已验证）`, value: chat.chatId }));
  return (
    <>
      <Button disabled={workCommand.stale} icon={<IconPlus />} onClick={() => { setFormError(null); setOpen(true); }} size="small">绑定已验证群</Button>
      <Modal
        bodyStyle={modalBodyStyle}
        centered
        closable={!bindChat.isPending}
        footer={null}
        maskClosable={!bindChat.isPending}
        onCancel={() => { if (!bindChat.isPending) setOpen(false); }}
        title="绑定机器人可见项目群"
        visible={open}
        width={modalWidth}
      >
        <div className="integration-dialog">
          <Banner bordered description="只能从最近同步出的机器人可见群中选择；不会接受手工输入的 chat_id。群消息仅发送最小协作提示和受权限保护的对象链接。" fullMode={false} title="受控群受众" type="info" />
          {workCommand.stale ? <Banner bordered description="Work 能力已在绑定表单载入后变更。当前选择不会保存；关闭后重新打开绑定窗口以重新载入。" fullMode={false} title="群绑定当前只读" type="warning" /> : null}
          {chatsQuery.isError ? <Banner bordered description={message(chatsQuery.error, "无法读取机器人可见群")} fullMode={false} title="群列表不可用" type="danger" /> : null}
          <Form<BindingValues> className="integration-dialog__form" initValues={{ allowedEventKinds: ["manual"], purpose: "coordination" }} key={open ? "open" : "closed"} onSubmit={submit}>
            <Form.Select
              disabled={chatsQuery.isPending || options.length === 0}
              field="chatId"
              label="机器人可见群"
              optionList={options}
              rules={[{ message: "请选择一个已验证群。", required: true }]}
            />
            <Form.Select
              field="purpose"
              label="绑定用途"
              optionList={[{ label: "日常协作", value: "coordination" }, { label: "里程碑", value: "milestone" }, { label: "评审", value: "review" }]}
              rules={[{ message: "请选择用途。", required: true }]}
            />
            <Form.Select
              field="allowedEventKinds"
              label="允许投递的事件"
              multiple
              optionList={[{ label: "手动提醒", value: "manual" }, { label: "里程碑", value: "milestone" }, { label: "请求评审", value: "review_requested" }, { label: "受阻提醒", value: "blocked" }]}
              rules={[{ message: "至少选择一种允许投递的事件。", required: true }]}
            />
            {options.length === 0 && !chatsQuery.isPending ? <Banner bordered description="先同步机器人可见群；缺少机器人权限或应用未发布时服务端会给出可处理状态。" fullMode={false} title="没有可绑定的群" type="warning" /> : null}
            {formError ? <Banner bordered description={formError} fullMode={false} title="无法绑定项目群" type="danger" /> : null}
            <div className="integration-dialog__actions"><Button disabled={bindChat.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button><Button disabled={workCommand.stale || chatsQuery.isPending || options.length === 0} htmlType="submit" loading={bindChat.isPending}>保存绑定</Button></div>
          </Form>
        </div>
      </Modal>
    </>
  );
}

export function ReminderDialog({
  attachments = [],
  projectId,
  source,
  trigger,
}: {
  attachments?: ReminderAttachment[];
  projectId: string;
  source: ReminderSource;
  trigger?: ReactNode;
}) {
  const { session } = useWorkspace();
  const workCommand = useWorkCommandEpoch();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<NotificationPreviewView | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const membersQuery = useQuery({ queryKey: ["project-members", projectId], queryFn: () => api.projectMembers(projectId), enabled: open });
  const integrationQuery = useQuery({ queryKey: ["project-integrations", projectId], queryFn: () => integrationApi.project(projectId), enabled: open });
  const attachmentTimelineQuery = useQuery({
    queryKey: ["reminder-attachments", source.resource.owner, source.resource.type, source.resource.contractVersion, source.resource.id],
    queryFn: () => collaborationApi.forwardableAttachments(source.resource),
    enabled: open,
  });
  const previewReminder = useMutation({
    mutationFn: (input: ManualNotificationPreviewInput) => integrationApi.previewReminder(session.csrfToken, input, workCommand.requireCurrent()),
    onSuccess: (next) => { setPreview(next); setFormError(null); },
    onError: (error) => setFormError(message(error, "无法生成提醒预览")),
  });
  const confirmReminder = useMutation({
    mutationFn: (next: NotificationPreviewView) => integrationApi.confirmReminder(next.id, session.csrfToken, next.confirmationHash, workCommand.requireCurrent()),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["project-integrations", projectId] });
      await queryClient.invalidateQueries({ queryKey: ["notifications"] });
      setOpen(false);
      setPreview(null);
      Toast.success("提醒已确认；每个私聊或群目标的实际投递状态会保留在项目记录中。");
    },
    onError: (error) => setFormError(message(error, "无法确认提醒")),
  });

  function submit(values: ReminderValues) {
    setFormError(null);
    const attachmentIds = values.attachmentIds ?? [];
    if (attachmentIds.length > 0 && (values.bindingIds?.length ?? 0) > 0) {
      setFormError("为避免向未知群受众披露内容，附件只能发送给选定的私聊人员。");
      return;
    }
    previewReminder.mutate({
      action: values.action ?? "open",
      attachmentIds,
      bindingIds: values.bindingIds ?? [],
      content: String(values.content ?? "").trim(),
      personIds: values.personIds ?? [],
      resource: source.resource,
    });
  }

  const canManage = integrationQuery.data?.canManage ?? false;
  const peopleOptions = (membersQuery.data ?? []).map((person) => ({ label: `${person.name}${person.jobTitle ? ` · ${person.jobTitle}` : ""}`, value: person.id }));
  const groupOptions = (integrationQuery.data?.bindings ?? []).filter((binding) => binding.allowedEventKinds.includes("manual")).map((binding) => ({ label: binding.chat.name, value: binding.id }));
  const sourceAttachments = [...attachments, ...(attachmentTimelineQuery.data ?? [])
    .map((attachment) => ({ id: attachment.id, label: attachment.name }))]
    .filter((attachment, index, values) => values.findIndex((candidate) => candidate.id === attachment.id) === index);
  const attachmentOptions = sourceAttachments.map((attachment) => ({ label: attachment.label, value: attachment.id }));
  return (
    <>
      <span onClick={() => { if (!workCommand.stale) { setFormError(null); setPreview(null); setOpen(true); } }}>{trigger ?? <Button disabled={workCommand.stale} icon={<IconBell />}>发送提醒</Button>}</span>
      <Modal
        bodyStyle={modalBodyStyle}
        centered
        closable={!previewReminder.isPending && !confirmReminder.isPending}
        footer={null}
        maskClosable={!previewReminder.isPending && !confirmReminder.isPending}
        onCancel={() => { if (!previewReminder.isPending && !confirmReminder.isPending) { setOpen(false); setPreview(null); } }}
        title="发送受控提醒"
        visible={open}
        width={modalWidth}
      >
        <div className="integration-dialog reminder-dialog">
          {workCommand.stale ? <Banner bordered description="Work 能力已在提醒表单载入后变更。当前内容和收件人选择不会投递；关闭后重新打开以重新载入。" fullMode={false} title="提醒当前只读" type="warning" /> : null}
          {!canManage && !integrationQuery.isPending ? <Banner bordered description="只有当前项目管理员可以选择通知对象并确认外部投递。" fullMode={false} title="没有管理权限" type="warning" /> : null}
          {preview ? (
            <>
              <Banner bordered description={`将发送给：${preview.targets.map((target) => `${target.targetType === "person" ? "私聊" : "项目群"} · ${target.label}`).join("；")}`} fullMode={false} title="确认最终受众" type="info" />
              <section aria-label="私聊内容" className="reminder-preview__content">
                <h3>私聊内容</h3>
                <p>{preview.content}</p>
              </section>
              {preview.groupContent ? <section aria-label="项目群最小内容" className="reminder-preview__content"><h3>项目群最小内容</h3><p>{preview.groupContent}</p></section> : null}
              {preview.attachments.length > 0 ? <section aria-label="明确转发附件" className="reminder-preview__content"><h3>明确转发附件</h3><p>{preview.attachments.map((attachment) => attachment.label).join("；")}</p></section> : null}
              <p className="integration-dialog__hint">确认前服务端会再次核对对象版本、项目成员资格与机器人群可见性。已确认的同一预览不会重复创建投递。</p>
              {formError ? <Banner bordered description={formError} fullMode={false} title="无法确认提醒" type="danger" /> : null}
              <div className="integration-dialog__actions"><Button disabled={confirmReminder.isPending} onClick={() => setPreview(null)} theme="borderless">返回修改</Button><Button disabled={workCommand.stale} loading={confirmReminder.isPending} onClick={() => confirmReminder.mutate(preview)}>确认投递</Button></div>
            </>
          ) : (
            <Form<ReminderValues> className="integration-dialog__form" initValues={{ action: "open", attachmentIds: [], bindingIds: [], content: "", personIds: [] }} key={open ? "open" : "closed"} onSubmit={submit}>
              <p className="integration-dialog__hint">关联对象：{source.label}。只能从当前项目成员和已绑定、机器人可见且允许手动提醒的项目群中选择。附件只会在你明确选择后发给所选私聊人员；项目群始终不会收到附件。</p>
              <Form.TextArea disabled={!canManage} field="content" label="提醒内容" maxLength={2000} rows={5} rules={[{ message: "请输入提醒内容。", required: true }]} />
              <Form.Select disabled={!canManage || membersQuery.isPending} field="personIds" label="私聊收件人" multiple optionList={peopleOptions} />
              <Form.Select disabled={!canManage || integrationQuery.isPending} field="bindingIds" label="项目群收件人" multiple optionList={groupOptions} />
              {sourceAttachments.length > 0 ? <Form.Select disabled={!canManage} field="attachmentIds" label="显式转发附件（仅私聊）" multiple optionList={attachmentOptions} /> : null}
              <Form.Select disabled={!canManage} field="action" label="行动链接" optionList={[{ label: "打开工作项", value: "open" }, { label: "确认任务分派", value: "respond_assignment" }, { label: "提交审核", value: "review" }]} />
              {attachmentTimelineQuery.isError ? <Banner bordered description="附件列表暂不可用；不会转发任何附件。请稍后重新打开提醒。" fullMode={false} title="附件状态不可用" type="warning" /> : null}
              <Banner bordered description="“确认任务分派”只会为当前唯一待确认负责人创建私聊卡；服务端会拒绝群发或不匹配负责人。" fullMode={false} title="动作卡限制" type="info" />
              {formError ? <Banner bordered description={formError} fullMode={false} title="无法生成提醒预览" type="danger" /> : null}
              <div className="integration-dialog__actions"><Button disabled={previewReminder.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button><Button disabled={workCommand.stale || !canManage} htmlType="submit" loading={previewReminder.isPending}>预览最终内容</Button></div>
            </Form>
          )}
        </div>
      </Modal>
    </>
  );
}

export function FeishuProjectIntegrations({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const { session } = useWorkspace();
  const workCommand = useWorkCommandEpoch();
  const queryClient = useQueryClient();
  const integrationQuery = useQuery({ queryKey: ["project-integrations", projectId], queryFn: () => integrationApi.project(projectId) });
  const requestChatSync = useMutation({
    mutationFn: () => integrationApi.requestChatSync(projectId, session.csrfToken, workCommand.requireCurrent()),
    onSuccess: async (next) => {
      await queryClient.invalidateQueries({ queryKey: ["project-integrations", projectId] });
      await queryClient.invalidateQueries({ queryKey: ["visible-feishu-chats", projectId] });
      Toast.success(next.chatSync.status === "not_configured" ? "群同步未启动：请先完成机器人应用配置。" : "机器人可见群同步已排队。");
    },
  });
  const unbindChat = useMutation({
    mutationFn: (bindingId: string) => integrationApi.unbindChat(projectId, bindingId, session.csrfToken, workCommand.requireCurrent()),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["project-integrations", projectId] });
      Toast.success("已解除项目群绑定；历史投递记录仍保留供核对。");
    },
  });

  const bindingColumns = useMemo<ColumnProps<ProjectChatBindingView>[]>(() => [
    { dataIndex: "chat", title: "机器人可见群", width: 210, render: (chat: ProjectChatBindingView["chat"]) => chat.name },
    { dataIndex: "purpose", title: "用途", width: 110, render: (value: ProjectChatBindingView["purpose"]) => ({ coordination: "协作", milestone: "里程碑", review: "评审" })[value] },
    { dataIndex: "allowedEventKinds", title: "允许事件", width: 220, render: (value: ProjectChatBindingView["allowedEventKinds"]) => <div className="flex flex-wrap gap-1">{value.map((kind) => <Tag key={kind} size="small" type="light">{({ manual: "手动提醒", milestone: "里程碑", review_requested: "请求评审", blocked: "受阻" })[kind]}</Tag>)}</div> },
    { dataIndex: "createdAt", title: "绑定时间", width: 170, render: (value: string) => formatDateTime(value) },
    { dataIndex: "id", title: "", width: 100, fixed: "right", render: (bindingId: string) => <Button disabled={workCommand.stale} icon={<IconDelete />} loading={unbindChat.isPending && unbindChat.variables === bindingId} onClick={() => unbindChat.mutate(bindingId)} size="small" theme="borderless" type="danger">解除</Button> },
  ], [unbindChat, workCommand.stale]);
  const deliveryColumns = useMemo<ColumnProps<ProjectDeliveryView>[]>(() => [
    { dataIndex: "targetLabel", title: "投递目标", width: 190, render: (value: string, row: ProjectDeliveryView) => <span>{row.targetType === "person" ? "私聊 · " : "项目群 · "}{value}{row.deliveryPart === "attachment" ? " · 附件" : ""}</span> },
    { dataIndex: "status", title: "外部结果", width: 140, render: (value: ProjectDeliveryView["status"]) => <Tag color={deliveryColor[value]} size="small" type="light">{deliveryLabel[value]}</Tag> },
    { dataIndex: "error", title: "详情", width: 280, render: (value: string | null) => value ?? "—" },
    { dataIndex: "updatedAt", title: "更新时间", width: 170, render: (value: string) => formatDateTime(value) },
  ], []);

  if (integrationQuery.isPending) return <div className="project-integrations"><LoadingPanel rows={4} /></div>;
  if (integrationQuery.isError) return <div className="project-integrations"><ErrorPanel error={integrationQuery.error} onRetry={() => integrationQuery.refetch()} title="无法读取项目飞书集成" /></div>;
  const integration = integrationQuery.data;
  const manager = canManage && integration.canManage;
  return (
    <div className="project-integrations">
      {workCommand.stale ? <Banner bordered description="Work 能力已在此项目集成视图载入后变更。现有绑定和投递记录仍可查看；同步、绑定或解除不会执行。重新打开项目设置后才可重新操作。" fullMode={false} title="项目集成当前只读" type="warning" /> : null}
      <section aria-labelledby="project-chat-integrations" className="project-integrations__section">
        <header className="project-integrations__header">
          <div className="project-integrations__heading">
            <span aria-hidden className="project-integrations__icon"><IconLink /></span>
            <div>
              <h2 id="project-chat-integrations">项目群集成</h2>
              <p>项目群必须由机器人在最近同步中实际可见后才能绑定。绑定不扩大项目访问权限；每次投递仍会检查当前绑定和群可见性。</p>
            </div>
          </div>
          <div className="project-integrations__header-actions">
            <Tag color={integration.chatSync.configured ? "green" : "orange"} size="small" type="light">{integration.chatSync.configured ? "机器人已配置" : "机器人未配置"}</Tag>
            {manager ? <Button disabled={workCommand.stale || requestChatSync.isPending || integration.chatSync.status === "running"} icon={<IconRefresh />} loading={requestChatSync.isPending} onClick={() => requestChatSync.mutate()} size="small" theme="outline">同步可见群</Button> : null}
          </div>
        </header>
        {integration.chatSync.error ? <Banner bordered description={integration.chatSync.error} fullMode={false} title="群同步状态" type={integration.chatSync.status === "failed" ? "danger" : "warning"} /> : null}
        <div className="project-integrations__meta">
          <span>最近请求：{integration.chatSync.lastAttemptAt ? formatDateTime(integration.chatSync.lastAttemptAt) : "从未"}</span>
          <span>最近成功：{integration.chatSync.lastSuccessAt ? formatDateTime(integration.chatSync.lastSuccessAt) : "尚无"}</span>
        </div>
        {manager ? <div className="project-integrations__table-action"><ChatBindingDialog projectId={projectId} /></div> : <Banner bordered description="只有项目管理员可以同步和绑定项目群。" fullMode={false} title="只读" type="info" />}
        <div className="project-integrations__table"><Table columns={manager ? bindingColumns : bindingColumns.filter((column) => column.dataIndex !== "id")} dataSource={integration.bindings} empty={<span>当前没有绑定项目群。</span>} pagination={false} rowKey="id" scroll={tableScroll} size="small" /></div>
      </section>

      {manager ? <section aria-labelledby="project-delivery-history" className="project-integrations__section">
        <header className="project-integrations__header">
          <div className="project-integrations__heading">
            <span aria-hidden className="project-integrations__icon"><IconBell /></span>
            <div>
              <h2 id="project-delivery-history">飞书投递记录</h2>
              <p>每个私聊人员或绑定项目群都有独立、持久的实际投递状态。外部结果未知时系统不会自动重发，避免造成重复通知。</p>
            </div>
          </div>
          <Tag color={integration.recentDeliveries.some((delivery) => delivery.status === "unknown_external") ? "red" : "blue"} size="small" type="light">按目标保留</Tag>
        </header>
        <div className="project-integrations__table"><Table columns={deliveryColumns} dataSource={integration.recentDeliveries} empty={<span>尚无外部投递记录。</span>} pagination={false} rowKey="id" scroll={tableScroll} size="small" /></div>
      </section> : null}
    </div>
  );
}
