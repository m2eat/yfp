import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Form, Popconfirm, Table, Tag, Toast } from "@douyinfe/semi-ui";
import type { AccessTokenAccess, AccessTokenCreatedView, AccessTokenView } from "@yfp/contracts";

import { ErrorPanel, LoadingPanel } from "@/components/states";
import { useWorkspace } from "@/components/workspace";
import { connectionsApi, connectionsQueryKey, mcpEndpoint } from "@/lib/connections-api";
import { formatDateTime } from "@/lib/format";

type TokenFormValues = { name?: string; access?: AccessTokenAccess; expiresInDays?: string };

const lifetimes = [
  { label: "7 天", value: "7" },
  { label: "30 天", value: "30" },
  { label: "90 天", value: "90" },
  { label: "一年", value: "365" },
  { label: "不过期（直到撤销）", value: "never" },
];

const TOKEN_PLACEHOLDER = "<你的令牌>";

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    Toast.success(`已复制${what}`);
  } catch {
    Toast.error("无法访问剪贴板，请手动选中复制");
  }
}

function Snippet({ label, text }: { label: string; text: string }) {
  return <div className="external-agent__snippet">
    <div className="external-agent__snippet-head">
      <span>{label}</span>
      <Button onClick={() => void copy(text, label)} size="small" theme="borderless">复制</Button>
    </div>
    <pre>{text}</pre>
  </div>;
}

function tokenState(token: AccessTokenView): { label: string; color: "green" | "grey" | "orange" } {
  if (token.expiresAt && Date.parse(token.expiresAt) <= Date.now()) return { label: "已过期", color: "grey" };
  return { label: "有效", color: "green" };
}

/**
 * Personal settings › 连接外部 Agent: generate tokens for Claude Code, Codex and other MCP clients, show how to configure
 * them, and list (and revoke) every token and authorized client.
 */
export function ExternalAgentSettings({ csrfToken }: { csrfToken: string }) {
  const { session } = useWorkspace();
  const canExport = session.capabilities.includes("data.export");
  const queryClient = useQueryClient();
  const tokens = useQuery({ queryKey: connectionsQueryKey, queryFn: connectionsApi.tokens });
  const [created, setCreated] = useState<AccessTokenCreatedView | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const url = mcpEndpoint();

  const create = useMutation({
    mutationFn: (values: TokenFormValues) => connectionsApi.createToken(csrfToken, {
      name: String(values.name ?? "").trim(),
      access: values.access ?? "read",
      expiresInDays: values.expiresInDays === "never" ? null : Number(values.expiresInDays ?? 90) as 7 | 30 | 90 | 365,
    }),
    onSuccess: result => {
      setCreated(result);
      setFormError(null);
      void queryClient.invalidateQueries({ queryKey: connectionsQueryKey });
    },
    onError: error => setFormError(error instanceof Error ? error.message : "生成令牌失败"),
  });
  const revoke = useMutation({
    mutationFn: (token: AccessTokenView) => connectionsApi.revokeToken(csrfToken, token.id),
    onSuccess: token => {
      Toast.success(`已撤销「${token.name}」，使用它的连接立即失效`);
      if (created?.token.id === token.id) setCreated(null);
      void queryClient.invalidateQueries({ queryKey: connectionsQueryKey });
    },
    onError: error => Toast.error(error instanceof Error ? error.message : "撤销失败"),
  });

  const secret = created?.secret ?? TOKEN_PLACEHOLDER;
  const claudeToken = `claude mcp add --transport http yfp ${url} --header "Authorization: Bearer ${secret}"`;
  const claudeOAuth = `claude mcp add --transport http yfp ${url}\n# 然后在 Claude Code 中输入 /mcp，选择 yfp 并在浏览器中授权`;
  const codex = `# ~/.codex/config.toml\n[mcp_servers.yfp]\nurl = "${url}"\nbearer_token_env_var = "YFP_TOKEN"\n\n# 在启动 Codex 的终端中：\nexport YFP_TOKEN="${secret}"`;

  return <div className="external-agent">
    <p className="external-agent__intro">
      外部 Agent 以你的身份、按你当前的权限工作，不会多出任何权限。分派给他人、批量修改等操作只会生成待确认项，需要你在网页上确认后才生效。
      地址：<code>{url}</code> <Button onClick={() => void copy(url, "地址")} size="small" theme="borderless">复制</Button>
    </p>
    {canExport ? null : <Banner closeIcon={null} fullMode={false} type="info"
      description="你的角色没有“导出数据”能力，外部 Agent 不能使用分页批量读取的工具（列出项目工作项、运行视图、读取团队容量）；逐项查看不受影响。需要时请联系组织管理员。" />}

    <Form<TokenFormValues> className="settings-page__form" initValues={{ access: "read", expiresInDays: "90" }} onSubmit={values => create.mutate(values)}>
      <div className="settings-page__field-grid">
        <Form.Input field="name" id="access-token-name" label="令牌名称" maxLength={60} placeholder="例如：我的 Claude Code" rules={[{ message: "请填写名称，便于以后辨认。", required: true }]} />
        <Form.Select field="expiresInDays" id="access-token-lifetime" label="有效期" optionList={lifetimes} />
      </div>
      <Form.RadioGroup field="access" id="access-token-access" label="权限" options={[
        { label: "只读：查看工作、规则与统计", value: "read" },
        { label: "读写：还可以创建、修改、流转工作项", value: "write" },
      ]} />
      {formError ? <Banner description={formError} fullMode={false} title="令牌未生成" type="danger" /> : null}
      <div className="settings-page__form-actions"><Button htmlType="submit" loading={create.isPending} theme="solid">生成令牌</Button></div>
    </Form>

    {created ? <Banner
      closeIcon={null}
      description={<div className="external-agent__secret">
        <code>{created.secret}</code>
        <Button onClick={() => void copy(created.secret, "令牌")} size="small" theme="solid">复制令牌</Button>
      </div>}
      fullMode={false}
      title={`令牌「${created.token.name}」已生成，只显示这一次，请立即复制保存`}
      type="warning"
    /> : null}

    <div className="external-agent__snippets">
      <Snippet label="Claude Code（使用令牌）" text={claudeToken} />
      <Snippet label="Claude Code（浏览器授权，无需令牌）" text={claudeOAuth} />
      <Snippet label="Codex（config.toml）" text={codex} />
    </div>

    <div>
      <h3 className="external-agent__list-title">已授权的客户端与令牌</h3>
      {tokens.isPending ? <LoadingPanel rows={2} />
        : tokens.isError ? <ErrorPanel error={tokens.error} onRetry={() => void tokens.refetch()} title="无法加载令牌" />
          : <Table scroll={{ x: 720 }}
            columns={[
              { dataIndex: "name", title: "名称", render: (_: unknown, token: AccessTokenView) => <span>{token.name} <code className="external-agent__prefix">{token.prefix}…</code></span> },
              { dataIndex: "kind", title: "来源", width: 110, render: (_: unknown, token: AccessTokenView) => token.kind === "oauth" ? "浏览器授权" : "个人令牌" },
              { dataIndex: "access", title: "权限", width: 70, render: (_: unknown, token: AccessTokenView) => token.access === "write" ? "读写" : "只读" },
              { dataIndex: "lastUsedAt", title: "最近使用", width: 150, render: (_: unknown, token: AccessTokenView) => token.lastUsedAt ? formatDateTime(token.lastUsedAt) : "从未使用" },
              { dataIndex: "expiresAt", title: "过期时间", width: 150, render: (_: unknown, token: AccessTokenView) => token.expiresAt ? formatDateTime(token.expiresAt) : "不过期" },
              { dataIndex: "state", title: "状态", width: 80, render: (_: unknown, token: AccessTokenView) => { const state = tokenState(token); return <Tag color={state.color} size="small">{state.label}</Tag>; } },
              {
                dataIndex: "actions", title: "", width: 80, render: (_: unknown, token: AccessTokenView) => <Popconfirm
                  content="撤销后，使用这个令牌的外部 Agent 会立即断开，无法恢复。"
                  onConfirm={() => revoke.mutate(token)}
                  title={`撤销「${token.name}」？`}
                >
                  <Button loading={revoke.isPending && revoke.variables?.id === token.id} size="small" theme="borderless" type="danger">撤销</Button>
                </Popconfirm>,
              },
            ]}
            dataSource={tokens.data}
            empty="还没有令牌或授权的客户端。"
            pagination={false}
            rowKey="id"
            size="small"
          />}
    </div>
  </div>;
}
