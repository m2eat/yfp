import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconBranch, IconEditStroked, IconLink, IconPlus, IconRefresh, IconSearch } from "@douyinfe/semi-icons";
import { Banner, Button, Form, Input, Modal, Select, Table, Tag, Toast, Typography } from "@douyinfe/semi-ui";
import type { CodeInstanceRepositoryList, CodePlatformConnectionSummary, CodePlatformId, CodePlatformInstanceView, CodePlatformSettingsView, CodeWebhookDeliveryView } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { modalBodyStyle } from "@/lib/form";

const queryKey = ["codePlatforms"];
const repositoryPageSize = 20;
const modalWidth = "min(600px, calc(100vw - 32px))";

/** Where to add one webhook covering every repository of an organization, group or instance. */
const webhookHints: Record<CodePlatformId, string> = {
  github: "在 GitHub 组织 Settings → Webhooks 中添加（也可在单个仓库添加）：Payload URL 填回调地址，Content type 选 application/json，Secret 填密钥，事件选 Pull requests、Check suites 与 Pushes。",
  gitlab: "在 GitLab 群组 Settings → Webhooks 中添加（群组 Webhook 需相应版本；也可在各项目添加）：URL 填回调地址，Secret token 填密钥，触发事件选 Merge request events、Pipeline events 与 Push events。",
  gitea: "在 Gitea 组织 设置 → Web 钩子中添加 Gitea 类型（站点管理员也可在 站点管理 → 系统 Web 钩子 中配置全站）：内容类型 application/json，密钥填下方密钥，事件选合并请求与推送。",
};
const deliveryStatus: Record<string, { label: string; color: "green" | "grey" | "red" | "blue" }> = {
  processed: { label: "已处理", color: "green" },
  ignored: { label: "已忽略", color: "grey" },
  failed: { label: "失败", color: "red" },
  received: { label: "待处理", color: "blue" },
};

type InstanceFormValues = {
  clearToken?: boolean;
  enabled?: boolean;
  instanceUrl?: string;
  name?: string;
  provider?: CodePlatformId;
  shareCredential?: boolean;
  token?: string;
};

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function InstanceDialog({ instance, settings }: { instance?: CodePlatformInstanceView; settings: CodePlatformSettingsView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editing = Boolean(instance);
  const save = useMutation({
    mutationFn: (values: InstanceFormValues) => {
      const token = String(values.token ?? "").trim();
      const common = {
        name: String(values.name ?? "").trim(), shareCredential: Boolean(values.shareCredential), enabled: values.enabled !== false,
        ...(token ? { token } : {}),
      };
      return instance
        ? api.updateCodePlatformInstance(instance.id, session.csrfToken, { ...common, clearToken: !token && Boolean(values.clearToken), version: instance.version })
        : api.createCodePlatformInstance(session.csrfToken, { ...common, provider: values.provider!, instanceUrl: String(values.instanceUrl ?? "").trim() });
    },
    onSuccess: () => {
      Toast.success(editing ? "代码平台实例已更新" : "代码平台实例已添加");
      setOpen(false);
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (failure) => setError(errorMessage(failure, "保存失败")),
  });
  const initValues: InstanceFormValues = instance
    ? { name: instance.name, shareCredential: instance.shareCredential, enabled: instance.enabled, token: "", clearToken: false }
    : { provider: settings.providers[0]?.id, instanceUrl: "", name: "", shareCredential: false, enabled: true, token: "" };
  return <>
    {instance
      ? <Button icon={<IconEditStroked />} onClick={() => { setError(null); setOpen(true); }} size="small" theme="borderless">编辑</Button>
      : <Button disabled={!settings.credentialsReady} icon={<IconPlus />} onClick={() => { setError(null); setOpen(true); }} theme="solid">添加实例</Button>}
    <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={() => setOpen(false)} title={instance ? `编辑代码平台实例：${instance.name}` : "添加代码平台实例"} visible={open} width={modalWidth}>
      <Form<InstanceFormValues> className="grid gap-1" initValues={initValues} onSubmit={(values) => { setError(null); save.mutate(values); }}>
        {({ values }) => <>
          {instance ? <Banner bordered closeIcon={null} description={`${instance.instanceUrl} · 平台和地址保存后固定；更换地址请添加新实例。`} fullMode={false} type="info" /> : <>
            <Form.Select field="provider" label="代码平台" optionList={settings.providers.map(provider => ({ label: provider.name, value: provider.id }))} rules={[{ required: true, message: "请选择代码平台。" }]} style={{ width: "100%" }} />
            <Form.AutoComplete data={settings.allowedOrigins} extraText={settings.anyOrigin ? "当前部署允许任意 HTTPS 实例地址。" : "只能使用部署允许名单中的地址；新增自建实例需部署管理员在 CODE_PLATFORM_ALLOWED_ORIGINS 中加入该地址，或设为 * 允许任意 HTTPS 实例。"} field="instanceUrl" label="实例地址" placeholder="https://code.example.com" rules={[{ required: true, message: "请输入实例地址。" }]} style={{ width: "100%" }} />
          </>}
          <Form.Input field="name" label="显示名称" maxLength={200} placeholder="例如：公司 GitLab" rules={[{ required: true, message: "请输入显示名称。" }]} />
          <Form.Input autoComplete="off" extraText={instance?.credentialConfigured ? "留空保留已保存的令牌；从不回显。" : "可选。用于测试连接，开启共享后也供项目读取仓库。只提交给服务端。"} field="token" label={instance?.credentialConfigured ? "轮换组织令牌（可选）" : "组织令牌（可选）"} maxLength={12000} mode="password" placeholder="仅服务端可见" />
          {instance?.credentialConfigured && !values.token ? <Form.Checkbox disabled={values.shareCredential} field="clearToken" noLabel>清除已保存的组织令牌</Form.Checkbox> : null}
          <Form.Switch extraText="开启后，项目管理员连接仓库时可不填令牌，直接使用组织令牌读取。项目仍需确认已获仓库授权，并指定可查看代码评审的成员。" field="shareCredential" label="允许项目使用组织令牌" />
          <Form.Switch extraText="停用后，项目不能再选用此实例，已有连接也暂停读取和 Webhook 同步。" field="enabled" label="启用" />
          {error ? <Banner bordered description={error} fullMode={false} title={instance ? "实例未更新" : "实例未添加"} type="danger" /> : null}
          <div className="flex justify-end gap-2"><Button onClick={() => setOpen(false)} theme="borderless">取消</Button><Button htmlType="submit" loading={save.isPending} theme="solid">{instance ? "保存" : "添加"}</Button></div>
        </>}
      </Form>
    </Modal>
  </>;
}

function InstanceWebhookDialog({ instance }: { instance: CodePlatformInstanceView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const deliveries = useQuery({
    queryKey: ["codePlatformDeliveries", instance.id], queryFn: () => api.codePlatformDeliveries(instance.id), enabled: open, refetchInterval: open ? 15_000 : false,
  });
  const rotate = useMutation({
    mutationFn: () => api.rotateCodePlatformWebhookSecret(instance.id, session.csrfToken),
    onSuccess: (result) => { setSecret(result.secret); void queryClient.invalidateQueries({ queryKey }); },
    onError: (failure) => Toast.error(errorMessage(failure, "生成密钥失败")),
  });
  return <>
    <Button icon={<IconLink />} onClick={() => { setSecret(null); setOpen(true); }} size="small" theme="borderless">Webhook</Button>
    <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={() => setOpen(false)} title={`统一 Webhook：${instance.name}`} visible={open} width="min(760px, calc(100vw - 32px))">
      <div className="grid gap-4">
        <p className="text-sm text-muted-foreground">在代码平台的组织或群组上配置一次，就能覆盖该实例上所有仓库。事件按仓库标识分发给已连接该仓库的项目，没有项目连接的仓库只留记录、不做处理。</p>
        <Banner bordered closeIcon={null} description={webhookHints[instance.provider]} fullMode={false} type="info" />
        <div className="grid gap-1">
          <Typography.Text strong>回调地址</Typography.Text>
          <Typography.Text code copyable>{`${window.location.origin}${instance.webhookPath}`}</Typography.Text>
        </div>
        <div className="grid gap-1">
          <Typography.Text strong>密钥</Typography.Text>
          {secret
            ? <><Typography.Text code copyable>{secret}</Typography.Text><span className="text-xs text-muted-foreground">仅显示这一次，请立即填入代码平台。</span></>
            : <span className="text-sm text-muted-foreground">{instance.webhookConfigured ? "已设置（不可再次查看）。重新生成后需同步修改代码平台中的密钥。" : "尚未设置，生成后即可启用。"}</span>}
          <div><Button loading={rotate.isPending} onClick={() => rotate.mutate()} size="small" theme="outline">{instance.webhookConfigured ? "重新生成密钥" : "生成密钥"}</Button></div>
        </div>
        <div className="grid gap-2">
          <Typography.Text strong>最近投递</Typography.Text>
          {deliveries.isError ? <span className="text-sm text-muted-foreground">无法读取投递记录。</span>
            : (deliveries.data ?? []).length === 0 ? <span className="text-sm text-muted-foreground">{deliveries.isPending ? "读取中…" : "还没有收到投递。"}</span> : <Table scroll={{ x: 720 }}
              columns={[
                { dataIndex: "receivedAt", render: (value: string) => formatDateTime(value), title: "时间", width: 150 },
                { dataIndex: "event", render: (event: string, row: CodeWebhookDeliveryView) => `${event}${row.action ? ` · ${row.action}` : ""}${row.pullNumber ? ` #${row.pullNumber}` : ""}`, title: "事件" },
                { dataIndex: "status", render: (status: string) => <Tag color={deliveryStatus[status]?.color ?? "grey"} size="small">{deliveryStatus[status]?.label ?? status}</Tag>, title: "状态", width: 90 },
                { dataIndex: "result", render: (result: string | null) => <span className="text-xs">{result ?? "—"}</span>, title: "结果" },
              ]}
              dataSource={deliveries.data}
              pagination={false}
              rowKey="id"
              size="small"
            />}
        </div>
      </div>
    </Modal>
  </>;
}

type RepositoryRow = { name: string; url: string | null; defaultBranch: string | null; projectIds: string[]; visible: boolean };

/** Repositories the organization token sees, and which projects may read each with that token. */
function RepositoryAssignmentDialog({ instance, settings }: { instance: CodePlatformInstanceView; settings: CodePlatformSettingsView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  // Controlled, so saving an assignment keeps the page; it changes only by paging or a new filter.
  const [page, setPage] = useState(1);
  const listKey = ["codePlatformRepositories", instance.id, search];
  const repositories = useQuery({
    queryKey: listKey, queryFn: () => api.codePlatformRepositories(instance.id, search), enabled: open && instance.credentialConfigured, retry: false,
  });
  const assign = useMutation({
    mutationFn: (input: { repository: string; projectIds: string[] }) => api.setCodeRepositoryAssignments(instance.id, session.csrfToken, input),
    onSuccess: (_assignments, input) => {
      // Other filters read the platform again when shown; this one is updated in place instead of listing every page again.
      void queryClient.invalidateQueries({ queryKey: ["codePlatformRepositories", instance.id], refetchType: "none" });
      queryClient.setQueryData<CodeInstanceRepositoryList>(listKey, current => current && {
        ...current,
        repositories: current.repositories.map(repository => repository.name === input.repository ? { ...repository, projectIds: input.projectIds } : repository),
      });
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (failure) => Toast.error(errorMessage(failure, "保存分配失败")),
  });
  const assignedHere = settings.assignments.filter(row => row.instanceId === instance.id);
  const rows: RepositoryRow[] = (repositories.data?.repositories ?? []).map(repository => ({
    name: repository.name, url: repository.url, defaultBranch: repository.defaultBranch, projectIds: repository.projectIds, visible: true,
  }));
  const listed = new Set(rows.map(row => row.name.toLowerCase()));
  for (const row of assignedHere) {
    if (listed.has(row.repository.toLowerCase()) || (search && !row.repository.toLowerCase().includes(search.toLowerCase()))) continue;
    const existing = rows.find(candidate => !candidate.visible && candidate.name.toLowerCase() === row.repository.toLowerCase());
    if (existing) existing.projectIds.push(row.projectId);
    else rows.push({ name: row.repository, url: null, defaultBranch: null, projectIds: [row.projectId], visible: false });
  }
  const projectOptions = settings.projects.map(project => ({ label: `${project.name}${project.key ? ` · ${project.key}` : ""}`, value: project.id }));
  const assignedCount = new Set(assignedHere.map(row => row.repository.toLowerCase())).size;
  const currentPage = Math.min(page, Math.max(1, Math.ceil(rows.length / repositoryPageSize)));
  return <>
    <Button icon={<IconBranch />} onClick={() => { setPage(1); setOpen(true); }} size="small" theme="borderless">仓库与项目{assignedCount > 0 ? ` · ${assignedCount}` : ""}</Button>
    <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={() => setOpen(false)} title={`仓库与项目：${instance.name}`} visible={open} width="min(880px, calc(100vw - 32px))">
      <div className="grid gap-3">
        <p className="text-sm text-muted-foreground">把仓库分配给项目后，该项目管理员可直接用组织令牌连接它。角色具有「连接组织仓库」能力的项目管理员（默认项目管理员，在「访问授权」中调整）也可以自己选择仓库连接，连接时自动记为分配，并显示在这里；其余情况下，未分配的仓库只能由项目提供自己的令牌连接。可查看代码评审的成员、目标分支和检查要求仍由项目管理员在项目「集成」中设置。</p>
        {!instance.credentialConfigured ? <Banner bordered closeIcon={null} description="该实例还没有组织令牌，无法读取仓库列表。可先在「编辑」中填写令牌；已分配的仓库仍列在下方。" fullMode={false} type="warning" /> : null}
        {instance.credentialConfigured && !instance.shareCredential ? <Banner bordered closeIcon={null} description="该实例尚未开启「允许项目使用组织令牌」，分配会先保存，开启共享后才生效。" fullMode={false} type="info" /> : null}
        <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); setSearch(draft.trim()); setPage(1); }}>
          <Input onChange={setDraft} placeholder="按仓库名称筛选" prefix={<IconSearch />} showClear value={draft} />
          <Button htmlType="submit" theme="outline">筛选</Button>
        </form>
        {repositories.isError ? <Banner bordered description={errorMessage(repositories.error, "读取仓库列表失败")} fullMode={false} type="danger" /> : null}
        {repositories.data && !repositories.data.complete ? <Banner bordered closeIcon={null} description="仓库较多，只显示了前几页，请用名称筛选。" fullMode={false} type="warning" /> : null}
        <Table scroll={{ x: 720 }}
          columns={[
            {
              dataIndex: "name", title: "仓库",
              render: (name: string, row: RepositoryRow) => <div className="grid">
                {row.url ? <a href={row.url} rel="noreferrer" target="_blank">{name}</a> : <strong>{name}</strong>}
                <span className="text-xs text-muted-foreground">{row.visible ? row.defaultBranch ? `默认分支 ${row.defaultBranch}` : "无默认分支" : "组织令牌当前不可见"}</span>
              </div>,
            },
            {
              dataIndex: "projectIds", title: "分配给项目", width: 420,
              render: (projectIds: string[], row: RepositoryRow) => <Select
                aria-label={`${row.name} 分配给项目`}
                disabled={assign.isPending && assign.variables?.repository === row.name}
                filter
                maxTagCount={3}
                multiple
                onChange={(value) => assign.mutate({ repository: row.name, projectIds: (value as string[]) ?? [] })}
                optionList={projectOptions}
                placeholder="未分配"
                style={{ width: "100%" }}
                value={projectIds}
              />,
            },
          ]}
          dataSource={rows}
          empty={<span>{repositories.isFetching ? "读取中…" : "没有可显示的仓库。"}</span>}
          loading={repositories.isFetching}
          pagination={rows.length > repositoryPageSize ? { currentPage, onPageChange: setPage, pageSize: repositoryPageSize } : false}
          rowKey="name"
          size="small"
        />
      </div>
    </Modal>
  </>;
}

function InstanceCard({ instance, settings }: { instance: CodePlatformInstanceView; settings: CodePlatformSettingsView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const check = useMutation({
    mutationFn: () => api.checkCodePlatformInstance(instance.id, session.csrfToken),
    onSuccess: (result) => {
      if (result.checkError) Toast.error(result.checkError);
      else Toast.success(result.checkedAccount ? `令牌可用：${result.checkedAccount}` : "令牌可用（仅授权读取仓库，未读取账号）");
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (failure) => Toast.error(errorMessage(failure, "测试失败")),
  });
  const provider = settings.providers.find(item => item.id === instance.provider)?.name ?? instance.provider;
  return <article className="grid gap-2 rounded-lg border p-3" style={{ borderColor: "var(--semi-color-border)" }}>
    <div className="flex flex-wrap items-center gap-2">
      <Tag color="blue" size="small" type="light">{provider}</Tag>
      <strong>{instance.name}</strong>
      <code className="text-xs">{instance.instanceUrl}</code>
      {instance.enabled ? null : <Tag color="grey" size="small">已停用</Tag>}
      <span className="flex-1" />
      <Button disabled={!instance.credentialConfigured} icon={<IconRefresh />} loading={check.isPending} onClick={() => check.mutate()} size="small" theme="borderless">测试令牌</Button>
      <RepositoryAssignmentDialog instance={instance} settings={settings} />
      <InstanceWebhookDialog instance={instance} />
      <InstanceDialog instance={instance} settings={settings} />
    </div>
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <Tag color={instance.credentialConfigured ? "green" : "grey"} size="small">{instance.credentialConfigured ? instance.shareCredential ? "组织令牌 · 共享给项目" : "组织令牌 · 仅测试" : "无组织令牌"}</Tag>
      <Tag color={instance.webhookConfigured ? "green" : "grey"} size="small">{instance.webhookConfigured ? "统一 Webhook 已启用" : "未配置统一 Webhook"}</Tag>
      <span>{instance.connectionCount} 个项目连接</span>
      {instance.checkedAt ? <span>{instance.checkError ? `测试失败：${instance.checkError}` : instance.checkedAccount ? `令牌账号 ${instance.checkedAccount}` : "令牌可用"} · {formatDateTime(instance.checkedAt)}</span> : null}
    </div>
  </article>;
}

export function CodePlatformSettings() {
  const settings = useQuery({ queryKey, queryFn: api.codePlatforms });
  if (settings.isPending) return <LoadingPanel rows={3} />;
  if (settings.isError) return <ErrorPanel error={settings.error} onRetry={() => settings.refetch()} title="无法加载代码平台设置" />;
  const data = settings.data;
  const instanceNames = new Map(data.instances.map(instance => [instance.id, instance.name]));
  return <div className="grid gap-4">
    <section aria-labelledby="code-platform-instances-title" className="administration-surface">
      <header className="administration-surface__header">
        <div className="administration-surface__heading">
          <h2 id="code-platform-instances-title">代码平台实例</h2>
          <p>登记组织使用的 GitHub、GitLab 或 Gitea 实例。项目连接仓库时从这里选择实例；可配置组织令牌供项目共用，并在组织或群组上配置一次 Webhook 覆盖全部仓库。</p>
        </div>
        <div className="administration-surface__header-actions"><InstanceDialog settings={data} /></div>
      </header>
      <div className="grid gap-3 p-4">
        {!data.credentialsReady ? <Banner bordered description="服务器尚未配置 CODE_PLATFORM_ENCRYPTION_KEY，不能安全保存令牌和 Webhook 密钥。请由部署管理员配置后再添加实例。" fullMode={false} title="缺少加密密钥" type="danger" /> : null}
        <Banner bordered closeIcon={null} description={data.anyOrigin
          ? <>部署允许任意 HTTPS 实例来源（含内网地址）{data.loopbackAllowed ? "，以及本机地址" : ""}。</>
          : <>部署允许的实例来源：{data.allowedOrigins.map(origin => <code className="mx-1 text-xs" key={origin}>{origin}</code>)}{data.loopbackAllowed ? "，以及本机地址" : ""}。新增来源需部署管理员在 CODE_PLATFORM_ALLOWED_ORIGINS 中加入，或设为 * 允许任意 HTTPS 实例。</>} fullMode={false} type="info" />
        {data.instances.length === 0
          ? <div className="administration-surface__empty"><strong>还没有代码平台实例</strong><p>添加实例后，项目管理员即可在项目的「集成」中连接仓库。</p></div>
          : data.instances.map(instance => <InstanceCard instance={instance} key={instance.id} settings={data} />)}
      </div>
    </section>
    <section aria-labelledby="code-platform-connections-title" className="administration-surface">
      <header className="administration-surface__header">
        <div className="administration-surface__heading">
          <h2 id="code-platform-connections-title">项目连接总览</h2>
          <p>全组织的仓库连接及最近一次测试结果。仓库分配在各实例的「仓库与项目」中维护；可查看成员、目标分支和检查要求由各项目管理员在项目「集成」中维护。</p>
        </div>
      </header>
      {data.connections.length === 0 ? <div className="administration-surface__empty"><strong>还没有项目连接仓库</strong></div> : <Table
        columns={[
          { dataIndex: "projectName", title: "项目", width: 160 },
          { dataIndex: "name", render: (name: string, row: CodePlatformConnectionSummary) => <div className="grid"><strong>{name}</strong><span className="text-xs text-muted-foreground">{row.repository}</span></div>, title: "连接与仓库" },
          { dataIndex: "instanceId", render: (id: string) => instanceNames.get(id) ?? "—", title: "实例", width: 140 },
          { dataIndex: "usesSharedCredential", render: (shared: boolean) => shared ? "组织令牌" : "项目令牌", title: "令牌来源", width: 100 },
          {
            dataIndex: "checkError", title: "状态", width: 220,
            render: (checkError: string | null, row: CodePlatformConnectionSummary) => !row.enabled ? <Tag color="grey" size="small">已停用</Tag>
              : checkError ? <Tag color="red" size="small">{checkError}</Tag>
                : row.checkedAt ? <Tag color="green" size="small">{`测试通过 · ${formatDateTime(row.checkedAt)}`}</Tag> : <Tag size="small">未测试</Tag>,
          },
        ]}
        dataSource={data.connections}
        pagination={false}
        rowKey="id"
        scroll={{ x: 760 }}
        size="small"
      />}
    </section>
  </div>;
}
