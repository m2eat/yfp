import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconCheckCircleStroked, IconExternalOpen, IconRefresh } from "@douyinfe/semi-icons";
import { Button } from "@douyinfe/semi-ui";
import type { NotificationDeliveryStatus, NotificationView } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { EmptyPanel, ErrorPanel, LoadingPanel, PageHeader } from "@/components/states";
import { formatDateTime } from "@/lib/format";
import { api } from "@/lib/api";
import { integrationApi } from "@/lib/integrations-api";
import "./notifications-page.css";

const deliveryColor = {
  accepted: "green",
  cancelled: "grey",
  expired: "orange",
  failed: "red",
  not_configured: "orange",
  queued: "blue",
  unknown_external: "red",
} as const satisfies Record<NotificationDeliveryStatus, "blue" | "green" | "grey" | "orange" | "red">;

const deliveryLabel: Record<NotificationDeliveryStatus, string> = {
  accepted: "飞书已接受",
  cancelled: "已取消",
  expired: "已过期",
  failed: "投递失败",
  not_configured: "未配置",
  queued: "等待投递",
  unknown_external: "外部结果未知",
};



function NotificationCard({ notification }: { notification: NotificationView }) {
  const { session } = useWorkspace();
  const workSubject = notification.source.resource.owner === "work";
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const markRead = useMutation({
    mutationFn: () => integrationApi.markNotificationRead(notification.id, session.csrfToken),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["notifications"] }),
  });
  const deliveryErrors = notification.deliveries.filter((delivery) => delivery.error).map((delivery) => delivery.error).filter((error): error is string => Boolean(error));
  const title = notification.kind === "manual_reminder" ? "协作提醒" : "通知";
  const objectPath = notification.objectPath?.startsWith("/") && !notification.objectPath.startsWith("//") ? notification.objectPath : null;


  async function openObject() {
    if (!objectPath) return;
    try {
      if (!notification.readAt) await markRead.mutateAsync();
      navigate(objectPath);
    } catch {
      // The mutation exposes the actionable error next to this notification.
    }
  }

  const notes = [
    ...deliveryErrors,
    ...(notification.deliveries.some((delivery) => delivery.status === "unknown_external") ? ["飞书请求可能已被平台接受但结果未能安全确认；为避免重复打扰，系统不会自动重发。"] : []),
    ...(!objectPath ? ["关联资源当前不可用；系统不会猜测或跳转到无关页面。"] : []),
  ];

  return (
    <article className={`notification-item${notification.readAt ? "" : " notification-item--unread"}`}>
      <span className="notification-item__dot" aria-hidden="true" />
      <div className="notification-item__body">
        <p className="notification-item__message">{notification.message}</p>
        <div className="notification-item__meta">
          <span>{title}</span>
          <time dateTime={notification.createdAt}>{formatDateTime(notification.createdAt)}</time>
          {notification.deliveries.length > 0
            ? notification.deliveries.map((delivery, index) => <span className={`notification-item__delivery notification-item__delivery--${deliveryColor[delivery.status]}`} key={`${delivery.deliveryPart}:${delivery.targetType}:${delivery.updatedAt}:${index}`}>{delivery.deliveryPart === "attachment" ? `附件 · ${deliveryLabel[delivery.status]}` : deliveryLabel[delivery.status]}</span>)
            : <span>仅应用内通知</span>}
          {notification.readAt ? null : <span className="sr-only">未读</span>}
        </div>
        {notes.map((note) => <p className="notification-item__note" key={note}>{note}</p>)}
        {markRead.isError ? <p className="notification-item__note notification-item__note--error" role="alert">{markRead.error instanceof Error ? markRead.error.message : "无法标记为已读"}</p> : null}
      </div>
      <div className="notification-item__actions">
        {objectPath ? <Button icon={<IconExternalOpen />} loading={markRead.isPending} onClick={() => void openObject()} size="small" theme="borderless">打开</Button> : null}
        {!notification.readAt ? <Button aria-label="标记已读" icon={<IconCheckCircleStroked />} loading={markRead.isPending} onClick={() => markRead.mutate()} size="small" theme="borderless" type="tertiary">已读</Button> : null}
      </div>
    </article>
  );
}

export function NotificationsPage() {
  const [unreadOnly, setUnreadOnly] = useState(false);
  const notificationsQuery = useQuery({ queryKey: ["notifications"], queryFn: api.notifications });

  if (notificationsQuery.isPending) return <LoadingPanel rows={4} />;
  if (notificationsQuery.isError) return <ErrorPanel error={notificationsQuery.error} onRetry={() => notificationsQuery.refetch()} title="无法读取通知" />;

  const notifications = [...notificationsQuery.data].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const unreadCount = notifications.filter(notification => !notification.readAt).length;
  const visible = unreadOnly ? notifications.filter(notification => !notification.readAt) : notifications;
  return (
    <div className="page-layout page-layout--narrow notifications-page">
      <PageHeader description="查看协作动态、工作安排与报告提醒。" title="通知收件箱" actions={<Button icon={<IconRefresh />} loading={notificationsQuery.isFetching} theme="borderless" onClick={() => notificationsQuery.refetch()}>刷新</Button>} />
      <div className="notification-filters" role="group" aria-label="通知阅读状态">
        <Button aria-pressed={!unreadOnly} theme="borderless" onClick={() => setUnreadOnly(false)}>全部 <span>{notifications.length}</span></Button>
        <Button aria-pressed={unreadOnly} theme="borderless" onClick={() => setUnreadOnly(true)}>未读 <span>{unreadCount}</span></Button>
      </div>
      {visible.length === 0 ? <EmptyPanel description={unreadOnly && notifications.length > 0 ? "所有通知都已读，可切换到全部查看历史消息。" : "收到工作安排、协作提醒或报告动态后，会显示在这里。"} title={unreadOnly ? "没有未读通知" : "收件箱为空"} /> : <section className="notification-list" aria-label={unreadOnly ? "未读通知" : "全部通知"}>{visible.map(notification => <NotificationCard key={notification.id} notification={notification} />)}</section>}
    </div>
  );
}
