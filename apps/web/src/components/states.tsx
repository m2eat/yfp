import type { ReactNode } from "react";
import { Banner, Button, Card, Empty, Skeleton, Typography } from "@douyinfe/semi-ui";
import { IconInbox, IconRefresh } from "@douyinfe/semi-icons";

export function PageHeader({ title, description, actions }: {
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <div className="page-header">
      <div className="page-header__copy">
        <Typography.Title className="page-header__title" heading={3} style={{ margin: 0, overflowWrap: "anywhere" }}>{title}</Typography.Title>
        <Typography.Paragraph className="page-header__description" type="tertiary" style={{ marginBottom: 0 }}>{description}</Typography.Paragraph>
      </div>
      {actions ? <div className="page-header__actions">{actions}</div> : null}
    </div>
  );
}

export function LoadingPanel({ rows = 3 }: { rows?: number }) {
  return (
    <Card style={{ width: "100%" }}>
      <div role="status" aria-label="正在加载">
        <Skeleton active placeholder={<Skeleton.Paragraph rows={rows} />} />
      </div>
    </Card>
  );
}

export function ErrorPanel({ title = "无法加载此内容", error, onRetry }: {
  title?: string;
  error: unknown;
  onRetry?: () => void;
}) {
  const description = error instanceof Error ? error.message : "请检查网络连接或稍后重试。";
  return (
    <div role="alert">
      <Banner
        type="danger"
        fullMode={false}
        closeIcon={null}
        title={title}
        description={<div className="flex flex-col items-start gap-3">
          <span>{description}</span>
          {onRetry ? <Button icon={<IconRefresh />} onClick={onRetry} size="small" theme="outline">重试</Button> : null}
        </div>}
      />
    </div>
  );
}

export function EmptyPanel({ title, description, action }: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <Card style={{ width: "100%" }}>
      <Empty
        image={<IconInbox size="extra-large" style={{ color: "var(--semi-color-text-2)" }} />}
        title={title}
        description={description}
        style={{ padding: "24px 0" }}
      >
        {action ? <div className="mt-4">{action}</div> : null}
      </Empty>
    </Card>
  );
}

/** A work item's display key, e.g. `PAY-12`, shown before its title. */
export function IssueKey({ value }: { value: string }) {
  return value ? <span className="issue-key">{value}</span> : null;
}
