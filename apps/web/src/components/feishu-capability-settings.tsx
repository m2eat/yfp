import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Banner, Button, Checkbox, Input, Modal, Select, Tag, Toast } from "@douyinfe/semi-ui";
import type { FeishuCapabilityCatalog, FeishuCapabilityId, FeishuCapabilityReport, FeishuProbe, FeishuSelfMessageResult } from "@yfp/contracts";

import { ErrorPanel, LoadingPanel } from "@/components/states";
import { useWorkspace } from "@/components/workspace";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { integrationApi } from "@/lib/integrations-api";
import "@/components/feishu-capability-settings.css";

const statusLabels: Record<FeishuProbe["status"], string> = {
  passed: "样本通过", blocked: "需要授权 / 配置", failed: "请求失败", not_tested: "未实测", unknown: "结果未知",
};
const statusColors = { passed: "green", blocked: "orange", failed: "red", not_tested: "grey", unknown: "orange" } as const;

function ProbeResult({ value }: { value: FeishuProbe }) {
  return <div className="flex flex-col gap-2 text-sm" role="status">
    <div><Tag color={statusColors[value.status]} type="light">{statusLabels[value.status]}</Tag></div>
    <p>{value.message}</p>
    {value.checkedAt ? <p className="text-xs text-muted-foreground">检测于 {formatDateTime(value.checkedAt)}</p> : null}
  </div>;
}

type FeishuSetupStatus = {
  color: "blue" | "green" | "grey" | "orange" | "red";
  description: string;
  label: string;
  nextAction: string;
};

function setupStatus(catalog: FeishuCapabilityCatalog, report: FeishuCapabilityReport | undefined): FeishuSetupStatus {
  if (!catalog.configured) {
    return {
      color: "orange",
      label: "等待部署配置",
      description: catalog.configurationMessage,
      nextAction: "请由部署管理员配置并核对当前组织的飞书应用凭据；页面不会代为申请权限或修改飞书设置。",
    };
  }
  if (!report) {
    return {
      color: "grey",
      label: "尚未验证",
      description: "应用凭据已匹配，但尚未通过真实接口确认鉴权、授权 scope 或任何目标资源。",
      nextAction: "先运行一次只读测试连接；测试不会申请权限、同步人员或发送消息。",
    };
  }
  if (report.authentication.status !== "passed") {
    return {
      color: report.authentication.status === "failed" ? "red" : "orange",
      label: "连接尚未通过",
      description: report.authentication.message,
      nextAction: "核对应用凭据、租户配置和网络后，再手动运行测试连接。",
    };
  }
  if (report.authorization.status !== "passed") {
    return {
      color: "orange",
      label: "授权范围未确认",
      description: report.authorization.message,
      nextAction: "到飞书后台核对权限与发布状态，再手动运行测试连接。",
    };
  }
  return {
    color: "green",
    label: "已取得只读样本",
    description: "已读取应用鉴权和授权 scope 快照；这不证明所有业务资源可访问或消息已送达。",
    nextAction: "按需展开能力诊断，核对具体资源的样本结果；权限或资源变更后需重新测试。",
  };
}

export function FeishuCapabilitySettings() {
  const { session } = useWorkspace();
  const [selected, setSelected] = useState<FeishuCapabilityId[]>(["messages", "chats", "documents", "directory"]);
  const [documentUrl, setDocumentUrl] = useState("");
  const [jsonOpen, setJsonOpen] = useState(false);
  const [folderToken, setFolderToken] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [recipientQuery, setRecipientQuery] = useState("");
  const [recipient, setRecipient] = useState<{ id: string; name: string } | null>(null);
  const [note, setNote] = useState("");
  // One request id per intended send: an unknown outcome keeps it so a retry can never post twice.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [sendHistory, setSendHistory] = useState<Array<{ requestId: string; recipientName: string; result: FeishuSelfMessageResult }>>([]);
  const recipients = useQuery({
    queryKey: ["feishu-test-recipients", recipientQuery], queryFn: () => api.adminPeople(1, recipientQuery), enabled: session.isAdmin,
  });
  const catalogQuery = useQuery({
    queryKey: ["feishu-capabilities", session.tenant.id], queryFn: integrationApi.feishuCapabilities, enabled: session.isAdmin,
  });
  const check = useMutation({
    mutationFn: () => integrationApi.checkFeishuCapabilities(session.csrfToken, {
      ...(documentUrl.trim() ? { documentUrl: documentUrl.trim() } : {}),
      ...(folderToken.trim() ? { folderToken: folderToken.trim() } : {}),
    }),
    retry: false,
  });
  const target = recipient ?? { id: session.person.id, name: session.person.name };
  const toSelf = target.id === session.person.id;
  const send = useMutation({
    mutationFn: () => integrationApi.sendFeishuSelfMessage(session.csrfToken, {
      requestId, confirmed: true,
      ...(toSelf ? {} : { recipientPersonId: target.id }),
      ...(note.trim() ? { note: note.trim() } : {}),
    }),
    onSuccess: (result) => {
      setConfirmOpen(false);
      setSendHistory(current => [{ requestId, recipientName: target.name, result }, ...current.filter(item => item.requestId !== requestId)].slice(0, 10));
      if (result.status === "accepted") Toast.success(`飞书已接受发给「${target.name}」的测试消息`);
      else if (result.status === "rejected") Toast.error(`发给「${target.name}」的测试消息被飞书拒绝`);
      else Toast.warning("外部结果未知，请先到飞书核对");
      if (result.status !== "unknown") setRequestId(crypto.randomUUID());
    },
    onError: () => setConfirmOpen(false),
    retry: false,
  });
  const pendingUnknown = sendHistory[0]?.requestId === requestId && sendHistory[0].result.status === "unknown";
  function changeRecipient(next: { id: string; name: string } | null) {
    setRecipient(next);
    setRequestId(crypto.randomUUID());
    send.reset();
  }

  if (!session.isAdmin) return null;
  if (catalogQuery.isPending) return <LoadingPanel rows={4} />;
  if (catalogQuery.isError) return <ErrorPanel error={catalogQuery.error} onRetry={() => catalogQuery.refetch()} title="无法读取飞书接入配置" />;
  const catalog = catalogQuery.data;
  const report = check.data;
  const currentStatus = setupStatus(catalog, report);
  const selectedDefinitions = catalog.capabilities.filter(item => selected.includes(item.id));
  const scopes = { tenant: new Set<string>(), user: new Set<string>() };
  for (const definition of selectedDefinitions) {
    const target = definition.userAuthorization ? scopes.user : scopes.tenant;
    for (const [recommended] of definition.scopeGroups) {
      if (recommended) target.add(recommended);
    }
  }
  const permissionsJson = JSON.stringify({
    scopes: { tenant: [...scopes.tenant].sort(), user: [...scopes.user].sort() },
  }, null, 2);
  const applicationText = [
    `YFP 飞书权限申请 · ${session.tenant.name}`,
    `应用 App ID：${catalog.appId ?? "待配置"}`,
    "用途：团队工作协作、授权工作事实查询、员工确认的工作报告；不采集私人聊天，不自动评定绩效。",
    "审批范围：先仅测试成员、测试群及测试文档；验证后按需扩大。通讯录范围、应用可用范围、文档资源权限分别配置。",
    ...selectedDefinitions.flatMap(item => [
      "", `${item.title}：${item.description}`,
      `身份：${item.userAuthorization ? "用户授权（另需用户 OAuth 同意）" : "应用身份"}`,
      `建议 scope（按最小权限选取，不要同时申请所有替代项）：${item.scopeGroups.map(group => group[0]).join("、")}`,
      `资源与验收：${item.resourceHint}`, `官方说明：${item.documentationUrl}`,
    ]),
    "", "审批步骤：开发者后台选择应用 → 权限管理申请 → 配置数据/可用范围及机器人 → 创建版本并提交管理员审批 → 发布生效 → 回本页重新检测。",
    "本申请单不是飞书批量导入 JSON，也不会替管理员批准授权。",
  ].join("\n");

  async function copyApplication() {
    try {
      await navigator.clipboard.writeText(applicationText);
      Toast.success("权限申请单已复制，交给飞书应用管理员审核。");
    } catch {
      Toast.error("无法访问剪贴板，请展开申请单后手动复制。");
    }
  }

  async function copyPermissionsJson() {
    try {
      await navigator.clipboard.writeText(permissionsJson);
      Toast.success("权限规划 JSON 已复制；请在飞书后台按当前支持的方式逐项确认。");
    } catch {
      setJsonOpen(true);
      Toast.error("无法访问剪贴板，已展开权限规划 JSON，请手动复制。");
    }
  }

  return <div className="administration-feishu">
    <Banner bordered fullMode={false} type="info" title="配置、授权、资源访问和消息送达需要分别确认"
      description="页面不会自动申请权限、修改飞书设置、读取私人聊天或发送消息。任何 scope 快照都不替代实际业务操作时的权限校验。" />

    <section aria-labelledby="feishu-status-title" className="administration-feishu__status">
      <div className="administration-feishu__status-heading">
        <div>
          <span className="administration-feishu__step">接入状态</span>
          <h2 id="feishu-status-title">{currentStatus.label}</h2>
          <p>{currentStatus.description}</p>
        </div>
        <Tag color={currentStatus.color} type="light">{currentStatus.label}</Tag>
      </div>
      <div className="administration-feishu__next-action">
        <div><strong>下一步</strong><p>{currentStatus.nextAction}</p></div>
        <Button disabled={!catalog.configured || check.isPending} loading={check.isPending} onClick={() => check.mutate()} theme="solid">{report ? "重新测试连接" : "测试连接"}</Button>
      </div>
      {check.isError ? <Banner fullMode={false} type="danger" title="测试未完成" description={check.error.message} /> : null}
      {report ? <>
        <span className="administration-feishu__snapshot">样本快照：{formatDateTime(report.checkedAt)}</span>
        <div className="administration-feishu__probe-summary">
          <div><h3>应用鉴权</h3><ProbeResult value={report.authentication} /></div>
          <div><h3>授权 scope 快照</h3><ProbeResult value={report.authorization} /></div>
        </div>
      </> : null}
    </section>

    <details className="administration-feishu__section">
      <summary>使用指定资源补充只读测试（可选）</summary>
      <div className="administration-feishu__probe-body">
        <p className="administration-feishu__hint">基础测试读取应用 scope、机器人群列表和一个授权员工样本。填写资源后才会验证该资源；未填写不代表无权限。</p>
        <div className="administration-feishu__probe-fields">
          <div><label htmlFor="feishu-document-probe">文档链接（可选，使用你的身份）</label>
            <Input id="feishu-document-probe" aria-label="文档链接" value={documentUrl} disabled={check.isPending} onChange={value => { setDocumentUrl(value); check.reset(); }} placeholder="https://企业.feishu.cn/docx/…" />
            <a className="administration-feishu__field-link" href="/api/v1/auth/feishu/start?documents=1" rel="noreferrer noopener" target="_blank">连接 / 重新授权我的飞书文档</a>
          </div>
          <div><label htmlFor="feishu-folder-probe">云空间文件夹 token（可选，使用应用身份）</label>
            <Input id="feishu-folder-probe" aria-label="云空间文件夹 token" value={folderToken} disabled={check.isPending} onChange={value => { setFolderToken(value); check.reset(); }} placeholder="已共享给应用的文件夹 token" />
            <p>从飞书文件夹链接 /drive/folder/ 后取得 token；只读取一页文件，不扫描整个云空间。</p>
          </div>
        </div>
        <div className="administration-feishu__probe-actions"><Button theme="outline" disabled={!catalog.configured || check.isPending} loading={check.isPending} onClick={() => check.mutate()}>测试指定资源</Button>
          <span>只读测试不会申请权限、同步人员或发送消息；文档令牌过期时可能按现有授权轮换并加密保存。</span>
        </div>
      </div>
    </details>

    <details className="administration-feishu__section">
      <summary>规划最小权限与生成申请材料（可选）</summary>
      <div className="administration-feishu__access-grid">
        <fieldset className="administration-feishu__capability-picker">
          <legend>本次申请的能力</legend>
          <p>按应用身份和用户身份分组；每组替代 scope 仅选择推荐项。此选择不会修改飞书应用。</p>
          <div className="administration-feishu__capability-options">
            {catalog.capabilities.map(item => <Checkbox key={item.id} checked={selected.includes(item.id)} onChange={event => setSelected(current => event.target.checked ? [...current, item.id] : current.filter(id => id !== item.id))}>{item.title}</Checkbox>)}
          </div>
        </fieldset>
        <aside className="administration-feishu__access-actions">
          <p className="administration-feishu__configuration">{catalog.configurationMessage} App ID：<code>{catalog.appId ?? "未配置"}</code>。密钥和访问令牌只保留在服务端。</p>
          <div className="administration-feishu__button-row">
            <Button theme="solid" disabled={!selectedDefinitions.length} onClick={() => void copyPermissionsJson()}>复制权限规划 JSON</Button>
            <Button theme="outline" disabled={!selectedDefinitions.length} onClick={() => void copyApplication()}>复制权限申请单</Button>
          </div>
          <div className="administration-feishu__external-links">
            <a href={catalog.consoleUrl} rel="noreferrer noopener" target="_blank">飞书开发者后台</a>
            <a href="https://open.feishu.cn/api-explorer" rel="noreferrer noopener" target="_blank">官方 API 调试台</a>
          </div>
          <p className="administration-feishu__hint">仍需在飞书后台配置数据范围、提交版本审批并发布；user 权限还需要用户 OAuth 授权。<a href="https://open.feishu.cn/document/server-docs/application-scope/introduction" rel="noreferrer noopener" target="_blank">查看官方说明</a></p>
        </aside>
      </div>
      <div className="administration-feishu__evidence">
        <details className="administration-feishu__details" open={jsonOpen} onToggle={event => setJsonOpen(event.currentTarget.open)}>
          <summary>查看权限规划 JSON（应用 {scopes.tenant.size} 项 / 用户 {scopes.user.size} 项）</summary>
          <pre aria-label="飞书权限规划 JSON" className="administration-feishu__code" tabIndex={0}>{permissionsJson}</pre>
        </details>
        <details className="administration-feishu__details"><summary>查看申请单与发布步骤</summary><pre className="administration-feishu__code">{applicationText}</pre></details>
      </div>
    </details>

    <details className="administration-feishu__section">
      <summary>查看能力诊断与证据（可选）</summary>
      <div className="administration-feishu__capability-grid">
        {catalog.capabilities.map(item => {
          const result = report?.checks.find(value => value.id === item.id);
          const permission = result?.permissionState ?? "unknown";
          return <article className="administration-feishu__capability" key={item.id}>
            <header><h3>{item.title}</h3><Tag color={permission === "granted" ? "green" : permission === "missing" ? "orange" : "grey"} size="small" type="light">
              {permission === "granted" ? "应用 scope 已授权" : permission === "missing" ? "存在未授权 scope" : "应用 scope 未确认"}
            </Tag></header>
            <p>{item.description}</p>
            <p className="administration-feishu__resource-hint">{item.resourceHint}</p>
            {item.userAuthorization ? <p className="administration-feishu__authorization-note">应用 scope 状态不代表你的 OAuth 授权；资源测试才使用当前用户身份。</p> : null}
            <details className="administration-feishu__details"><summary>权限依据与资源范围</summary>
              <p className="administration-feishu__scope-explanation">各行之间为 AND；同一行内为 OR，优先申请第一项。范围与资源授权需另行配置。</p>
              <ul>{item.scopeGroups.map((group, i) => <li key={i}>{group.join(" OR ")}</li>)}</ul>
              <a href={item.documentationUrl} rel="noreferrer noopener" target="_blank">飞书官方文档</a>
            </details>
            <div className="administration-feishu__probe-result"><ProbeResult value={result?.probe ?? { status: "not_tested", message: "尚未执行样本验证。", checkedAt: null }} /></div>
          </article>;
        })}
      </div>
    </details>

    <section aria-labelledby="feishu-self-message-title" className="administration-feishu__section administration-feishu__section--send">
      <header className="administration-feishu__section-header">
        <div>
          <span className="administration-feishu__step">实际发送</span>
          <h2 id="feishu-self-message-title">发送测试消息</h2>
          <p>以应用机器人身份给指定人员发一条固定文本，用来确认飞书消息能真正发出；此操作会调用飞书，不是模拟。</p>
        </div>
      </header>
      <div className="administration-feishu__send-body">
        <div className="administration-feishu__send-fields">
          <div>
            <label htmlFor="feishu-test-recipient">收件人</label>
            <Select id="feishu-test-recipient" aria-label="测试消息收件人" filter remote onSearch={setRecipientQuery} showClear
              placeholder={`默认发给我（${session.person.name}）`}
              value={recipient?.id}
              onChange={(value) => {
                const person = recipients.data?.items.find(item => item.id === value);
                changeRecipient(person ? { id: person.id, name: person.name } : null);
              }}
              optionList={(recipients.data?.items ?? []).map(person => ({
                value: person.id,
                disabled: !person.active || !person.openId,
                label: `${person.name}${person.id === session.person.id ? "（我）" : ""}${!person.active ? "（已停用）" : !person.openId ? "（未绑定飞书）" : ""}`,
              }))}
              style={{ width: "100%" }} />
          </div>
          <div>
            <label htmlFor="feishu-test-note">备注（可选）</label>
            <Input id="feishu-test-note" aria-label="测试消息备注" maxLength={200} value={note} onChange={(value) => { setNote(value); if (!pendingUnknown) setRequestId(crypto.randomUUID()); }} placeholder="例如：排查 12 月 15 日提醒未收到" />
          </div>
        </div>
        <blockquote>{toSelf ? catalog.selfMessageText : `YFP 飞书接入测试：这是组织管理员「${session.person.name}」在管理页确认发送给你的测试消息，无需回复。`}{note.trim() ? <><br />备注：{note.trim()}</> : null}</blockquote>
        <div><Button disabled={!catalog.configured || send.isPending} onClick={() => setConfirmOpen(true)}>{pendingUnknown ? "重试同一条（不会重复发送）…" : `发送给「${target.name}」…`}</Button></div>
        {!catalog.configured ? <p className="administration-feishu__hint">飞书应用凭据未配置，无法发送。</p> : null}
        {send.isError ? <Banner fullMode={false} type="danger" title="未发送" description={send.error.message} /> : null}
        {sendHistory.length ? <ul className="administration-feishu__send-history" aria-label="本次打开页面后的发送结果">
          {sendHistory.map(item => <li key={item.requestId}>
            <Tag color={item.result.status === "accepted" ? "green" : item.result.status === "rejected" ? "red" : "orange"} type="light">
              {item.result.status === "accepted" ? "飞书已接受" : item.result.status === "rejected" ? "发送失败" : "结果未知"}
            </Tag>
            <div>
              <strong>{item.recipientName}</strong> · <span className="text-muted-foreground">{formatDateTime(item.result.checkedAt)}</span>
              <p>{item.result.message}{item.result.messageId ? ` 消息 ID：${item.result.messageId}` : ""}</p>
            </div>
          </li>)}
        </ul> : null}
        <Banner bordered fullMode={false} type="warning" title="回调与接收事件需要单独验收"
          description={catalog.callbackTransport === "long_connection"
            ? `事件经 Worker 的长连接接收，无需公网地址。${catalog.callbackConfigured ? "应用凭据已配置" : "应用凭据尚未配置完整"}，不代表连接已建立、事件已订阅或卡片回调成功。到飞书后台把事件与回调的订阅方式设为长连接，添加 card.action.trigger 等事件，并用真实测试卡片验证；本页不监听全企业消息。`
            : `${catalog.callbackConfigured ? "回调验签变量已配置" : "回调验签变量尚未配置完整"}，不代表公网 URL 可达、事件已订阅或卡片回调成功。到飞书后台配置 card.action.trigger，并用真实测试卡片验证；本页不监听全企业消息。`} />
      </div>
    </section>
    <section className="administration-feishu__section" aria-label="通讯录同步入口">
      <header className="administration-feishu__section-header"><div><h2>通讯录同步</h2><p>完整同步与人员状态维护集中在人员目录，检测通过不会自动同步。</p></div><Link to="/admin?tab=people">打开人员目录与同步</Link></header>
    </section>

    <Modal title="确认发送飞书测试消息" visible={confirmOpen} onCancel={() => { if (!send.isPending) setConfirmOpen(false); }} onOk={() => send.mutate()} confirmLoading={send.isPending} okText="确认发送" cancelText="取消" width="min(520px, calc(100vw - 32px))">
      <div className="flex flex-col gap-3 text-sm"><p>收件人：{target.name}{toSelf ? "（我）" : ""}</p><p className="text-muted-foreground">这是实际发送，不是模拟。收件人会在飞书收到机器人消息；发送与结果会记录审计，同一请求不会重复发送。</p></div>
    </Modal>
  </div>;
}
