import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconDelete, IconPlus } from "@douyinfe/semi-icons";
import { Banner, Button, Form, Modal, Popconfirm, Switch, Table, Tag, Toast, Typography } from "@douyinfe/semi-ui";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { api, type OutboundWebhookView } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { modalBodyStyle } from "@/lib/form";

/** Event types worth subscribing to; patterns such as `work.*` are accepted too. */
const commonEvents = [
  { value: "*", label: "全部事件" },
  { value: "work.*", label: "工作项（创建、修改、状态、评论、分派等）" },
  { value: "reports.submitted", label: "报告提交" },
  { value: "code.*", label: "代码平台（Webhook 收到、检查失败）" },
];

function CreateDialog() {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (values: { name?: string; url?: string; eventTypes?: string[] }) => api.createOutboundWebhook(session.csrfToken, {
      name: String(values.name ?? "").trim(), url: String(values.url ?? "").trim(), eventTypes: values.eventTypes ?? [], enabled: true,
    }),
    onSuccess: (result) => { setSecret(result.secret); void queryClient.invalidateQueries({ queryKey: ["outboundWebhooks"] }); },
    onError: (failure) => setError(failure instanceof Error ? failure.message : "创建失败"),
  });
  return <>
    <Button icon={<IconPlus />} onClick={() => { setSecret(null); setError(null); setOpen(true); }} theme="solid">添加 Webhook</Button>
    <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={() => setOpen(false)} title="添加出站 Webhook" visible={open} width="min(560px, calc(100vw - 32px))">
      {secret ? <div className="grid gap-3">
        <Banner bordered closeIcon={null} description="请保存签名密钥，它只显示这一次。接收方用它校验请求头 X-YFP-Signature-256（HMAC-SHA256，格式 sha256=…）。" fullMode={false} type="success" />
        <Typography.Text code copyable>{secret}</Typography.Text>
        <div className="flex justify-end"><Button onClick={() => setOpen(false)} theme="solid">完成</Button></div>
      </div> : <Form className="grid gap-1" onSubmit={(values) => { setError(null); create.mutate(values); }}>
        <Form.Input field="name" label="名称" maxLength={60} placeholder="如：CI 流水线、内部 IM" rules={[{ required: true, message: "请输入名称。" }]} />
        <Form.Input extraText="内网 http 地址可用；不能使用链路本地地址。" field="url" label="回调地址" placeholder="https://example.internal/hooks/yfp" rules={[{ required: true, message: "请输入回调地址。" }]} />
        <Form.Select allowCreate extraText="可选常用事件，或输入具体类型（如 work.create_issue）。" field="eventTypes" filter label="订阅事件" multiple optionList={commonEvents} rules={[{ required: true, message: "至少选择一个事件。" }]} style={{ width: "100%" }} />
        {error ? <Banner bordered description={error} fullMode={false} type="danger" /> : null}
        <div className="flex justify-end gap-2"><Button onClick={() => setOpen(false)} theme="borderless">取消</Button><Button htmlType="submit" loading={create.isPending} theme="solid">创建</Button></div>
      </Form>}
    </Modal>
  </>;
}

export function OutboundWebhookSettings() {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const hooks = useQuery({ queryKey: ["outboundWebhooks"], queryFn: api.outboundWebhooks, refetchInterval: 30_000 });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["outboundWebhooks"] });
  const toggle = useMutation({
    mutationFn: (hook: OutboundWebhookView) => api.updateOutboundWebhook(hook.id, session.csrfToken, { name: hook.name, url: hook.url, eventTypes: hook.eventTypes, enabled: !hook.enabled }),
    onSuccess: refresh,
    onError: (failure) => Toast.error(failure instanceof Error ? failure.message : "保存失败"),
  });
  const remove = useMutation({
    mutationFn: (hook: OutboundWebhookView) => api.removeOutboundWebhook(hook.id, session.csrfToken),
    onSuccess: refresh,
  });
  if (hooks.isPending) return <LoadingPanel rows={3} />;
  if (hooks.isError) return <ErrorPanel error={hooks.error} onRetry={() => hooks.refetch()} title="无法加载出站 Webhook" />;
  return <section aria-labelledby="outbound-webhooks-title" className="administration-surface">
    <header className="administration-surface__header">
      <div className="administration-surface__heading">
        <h2 id="outbound-webhooks-title">Webhook 列表</h2>
        <p>把工作项变更、报告提交、代码事件等推送给 CI、内部系统或其他 IM。每个事件以 JSON POST 发送并签名，失败会自动重试（最多 5 次），只推送创建之后发生的事件。</p>
      </div>
      <div className="administration-surface__header-actions"><CreateDialog /></div>
    </header>
    {hooks.data.length === 0 ? <div className="administration-surface__empty"><strong>还没有出站 Webhook</strong><p>添加后即可在外部系统接收事件。</p></div> : <div className="grid gap-4 p-4">
      {hooks.data.map((hook) => <article className="grid gap-2 rounded-lg border p-3" key={hook.id} style={{ borderColor: "var(--semi-color-border)" }}>
        <div className="flex flex-wrap items-center gap-2">
          <strong>{hook.name}</strong>
          <code className="text-xs">{hook.url}</code>
          <span className="flex-1" />
          <Switch checked={hook.enabled} onChange={() => toggle.mutate(hook)} size="small" />
          <Popconfirm content="删除后不再推送，已有投递记录一并删除。" onConfirm={() => remove.mutate(hook)} title="删除该 Webhook？">
            <Button aria-label={`删除 ${hook.name}`} icon={<IconDelete />} size="small" theme="borderless" type="danger" />
          </Popconfirm>
        </div>
        <div className="flex flex-wrap gap-1">{hook.eventTypes.map((type) => <Tag key={type} size="small">{type}</Tag>)}</div>
        {hook.recent.length > 0 ? <Table scroll={{ x: 720 }}
          columns={[
            { dataIndex: "attemptedAt", render: (value: string) => formatDateTime(value), title: "时间", width: 160 },
            { dataIndex: "eventType", title: "事件" },
            { dataIndex: "status", render: (value: string, row: OutboundWebhookView["recent"][number]) => <Tag color={value === "delivered" ? "green" : "red"} size="small">{value === "delivered" ? "成功" : `失败${row.error ? ` · ${row.error}` : ""}`}</Tag>, title: "结果" },
          ]}
          dataSource={hook.recent}
          pagination={false}
          rowKey="eventId"
          size="small"
        /> : <span className="text-xs text-muted-foreground">还没有投递。</span>}
      </article>)}
    </div>}
  </section>;
}
