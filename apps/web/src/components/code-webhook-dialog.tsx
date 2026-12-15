import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconLink } from "@douyinfe/semi-icons";
import { Banner, Button, Modal, Switch, Table, Tag, Toast, Typography } from "@douyinfe/semi-ui";

import { useWorkspace } from "@/components/workspace";
import { workApi, type CodeWebhookView } from "@/lib/work-api";
import { formatDateTime } from "@/lib/format";
import { modalBodyStyle } from "@/lib/form";

const statusTags: Record<string, { label: string; color: "green" | "grey" | "red" | "blue" }> = {
  processed: { label: "已处理", color: "green" },
  ignored: { label: "已忽略", color: "grey" },
  failed: { label: "失败", color: "red" },
  received: { label: "待处理", color: "blue" },
};
const providerHints: Record<string, string> = {
  github: "在仓库 Settings → Webhooks 中添加：Content type 选 application/json，事件选 Pull requests、Check suites 与 Pushes。",
  gitlab: "在项目 Settings → Webhooks 中添加：Secret token 填下方密钥，触发事件选 Merge request events、Pipeline events 与 Push events。",
  gitea: "在仓库 设置 → Web 钩子 中添加 Gitea 类型：内容类型 application/json，密钥填下方密钥，事件选合并请求与推送。",
};

/** Webhook URL, secret and recent deliveries of one code connection, for project managers. */
export function CodeWebhookDialog({ connectionId, provider }: { connectionId: string; provider: string }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const key = ["codeWebhook", connectionId];
  const webhook = useQuery({ queryKey: key, queryFn: () => workApi.codeWebhook(connectionId), enabled: open, refetchInterval: open ? 15_000 : false });
  const rotate = useMutation({
    mutationFn: () => workApi.rotateCodeWebhookSecret(connectionId, session.csrfToken),
    onSuccess: (result) => { setSecret(result.secret); queryClient.setQueryData(key, result.view); },
    onError: (error) => Toast.error(error instanceof Error ? error.message : "生成密钥失败"),
  });
  const autoAdvance = useMutation({
    mutationFn: (enabled: boolean) => workApi.setCodeWebhookAutoAdvance(connectionId, enabled, session.csrfToken),
    onSuccess: (view: CodeWebhookView) => queryClient.setQueryData(key, view),
    onError: (error) => Toast.error(error instanceof Error ? error.message : "保存失败"),
  });
  const view = webhook.data;
  const url = view ? `${window.location.origin}${view.path}` : "";
  return <>
    <Button icon={<IconLink />} onClick={() => { setSecret(null); setOpen(true); }} size="small" theme="borderless">Webhook</Button>
    <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={() => setOpen(false)} title="Webhook 自动同步" visible={open} width="min(720px, calc(100vw - 32px))">
      <div className="grid gap-4">
        <p className="text-sm text-muted-foreground">代码平台推送拉取请求事件后：标题、描述或分支名中写有工作项编号（如 PAY-12）的 PR 会自动关联，并刷新已关联工作项的代码证据；推送的提交信息里写有工作项编号的，会记到该工作项下。内网平台可直接回调；公网平台无法访问内网部署时，可继续使用手动刷新。</p>
        {view?.instanceWebhookConfigured
          ? <Banner bordered closeIcon={null} description="组织管理员已在该代码平台实例上配置统一 Webhook，此仓库的事件会自动送达，无需再单独配置。下方开关和投递记录仍按此连接生效。" fullMode={false} type="success" />
          : <Banner bordered closeIcon={null} description={providerHints[provider] ?? ""} fullMode={false} type="info" />}
        {view ? <>
          <div className="grid gap-1">
            <Typography.Text strong>回调地址</Typography.Text>
            <Typography.Text code copyable>{url}</Typography.Text>
          </div>
          <div className="grid gap-1">
            <Typography.Text strong>密钥</Typography.Text>
            {secret
              ? <><Typography.Text code copyable>{secret}</Typography.Text><span className="text-xs text-muted-foreground">仅显示这一次，请立即填入代码平台。</span></>
              : <span className="text-sm text-muted-foreground">{view.configured ? "已设置（不可再次查看）。重新生成后需同步修改代码平台中的密钥。" : "尚未设置，生成后即可启用。"}</span>}
            <div><Button loading={rotate.isPending} onClick={() => rotate.mutate()} size="small" theme="outline">{view.configured ? "重新生成密钥" : "生成密钥"}</Button></div>
          </div>
          <div className="flex items-start gap-3">
            <Switch checked={view.autoAdvance} loading={autoAdvance.isPending} onChange={(checked) => autoAdvance.mutate(checked)} />
            <div className="grid gap-1">
              <Typography.Text strong>按状态规则推进工作项</Typography.Text>
              <span className="text-xs text-muted-foreground">PR 打开、转为可评审或合并时，按项目“流程”页签中的状态规则推进关联的工作项。严格安排的项目还没有规则时，开启后会建立默认规则：负责人自己的 PR 打开、就绪或合并时提交验收。验收仍由验收人完成。</span>
            </div>
          </div>
          <div className="grid gap-2">
            <Typography.Text strong>最近投递</Typography.Text>
            {view.deliveries.length === 0 ? <span className="text-sm text-muted-foreground">还没有收到投递。</span> : <Table scroll={{ x: 720 }}
              columns={[
                { dataIndex: "receivedAt", render: (value: string) => formatDateTime(value), title: "时间", width: 150 },
                { dataIndex: "event", render: (event: string, row: CodeWebhookView["deliveries"][number]) => `${event}${row.action ? ` · ${row.action}` : ""}${row.pullNumber ? ` #${row.pullNumber}` : ""}`, title: "事件" },
                { dataIndex: "status", render: (status: string) => <Tag color={statusTags[status]?.color ?? "grey"} size="small">{statusTags[status]?.label ?? status}</Tag>, title: "状态", width: 90 },
                { dataIndex: "result", render: (result: string | null) => <span className="text-xs">{result ?? "—"}</span>, title: "结果" },
              ]}
              dataSource={view.deliveries}
              pagination={false}
              rowKey="id"
              size="small"
            />}
          </div>
        </> : null}
      </div>
    </Modal>
  </>;
}
