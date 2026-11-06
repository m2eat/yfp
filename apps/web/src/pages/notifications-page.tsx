import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconCheckCircleStroked, IconExternalOpen, IconRefresh } from "@douyinfe/semi-icons";
import { Banner, Button, Tag } from "@douyinfe/semi-ui";
import type { NotificationDeliveryStatus, NotificationView } from "@yfp/contracts";

import { useWorkCommandEpoch, useWorkspace } from "@/components/workspace";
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
  const workCommand = useWorkCommandEpoch();
  const workSubject = notification.source.resource.owner === "work";
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const markRead = useMutation({
    mutationFn: () => integrationApi.markNotificationRead(notification.id, session.csrfToken, workSubject ? workCommand.requireCurrent() : undefined),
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

  return (
    <article className={`notification-item${notification.readAt ? "" : " notification-item--unread"}`}>
      <header className="notification-item__heading">
        <div><h2>{title}</h2>{notification.readAt ? <span className="notification-item__read">已读</span> : <Tag color="blue" size="small">未读</Tag>}</div>
        <time dateTime={notification.createdAt}>{formatDateTime(notification.createdAt)}</time>
      </header>
      <p className="notification-item__message">{notification.message}</p>
      <div className="notification-item__metadata">
        {notification.deliveries.length > 0 ? <div className="flex flex-wrap gap-2">{notification.deliveries.map((delivery, index) => <Tag color={deliveryColor[delivery.status]} key={`${delivery.deliveryPart}:${delivery.targetType}:${delivery.updatedAt}:${index}`} size="small" type="light">{delivery.deliveryPart === "attachment" ? `附件 · ${deliveryLabel[delivery.status]}` : deliveryLabel[delivery.status]}</Tag>)}</div> : <Tag color="grey" size="small" type="ghost">仅应用内通知</Tag>}
        {deliveryErrors.map((error) => <Banner bordered description={error} fullMode={false} key={error} title="外部投递详情" type="warning" />)}
        {notification.deliveries.some((delivery) => delivery.status === "unknown_external") ? <Banner bordered description="飞书请求可能已被平台接受但结果未能安全确认。为避免重复打扰，系统不会自动重发。" fullMode={false} title="外部结果未知" type="warning" /> : null}
        {workSubject && workCommand.stale ? <Banner bordered description="Work 能力已在此通知载入后变更。该 Work 通知仍可查看，但不会标记为已读或跳转执行 Work 操作；重新打开通知页后可重新确认。" fullMode={false} title="Work 通知当前只读" type="warning" /> : null}
        {!objectPath ? <Banner bordered description="关联资源当前不可用；系统不会猜测或跳转到无关页面。" fullMode={false} title="关联资源不可用" type="warning" /> : null}
        {markRead.isError ? <Banner bordered description={markRead.error instanceof Error ? markRead.error.message : "无法标记为已读"} fullMode={false} title="状态未更新" type="danger" /> : null}
        <div className="notification-item__actions">
          {objectPath ? <Button disabled={workSubject && workCommand.stale} icon={<IconExternalOpen />} loading={markRead.isPending} onClick={() => void openObject()} theme="outline">打开关联资源</Button> : null}
          {!notification.readAt ? <Button disabled={workSubject && workCommand.stale} icon={<IconCheckCircleStroked />} loading={markRead.isPending} onClick={() => markRead.mutate()} theme="borderless">标记已读</Button> : null}
        </div>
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
