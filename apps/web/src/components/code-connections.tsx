import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconEditStroked, IconPlus, IconRefresh } from "@douyinfe/semi-icons";
import { ArrayField, Banner, Button, Form, Modal, Table, Tag, Toast } from "@douyinfe/semi-ui";
import type { ColumnProps } from "@douyinfe/semi-ui/lib/es/table/interface";
import type { CodeConnectionView, CodePlatformDescriptor, CodePlatformInstanceOption, CreateCodeConnectionInput, UpdateCodeConnectionInput } from "@yfp/contracts";

import { ErrorPanel, LoadingPanel } from "@/components/states";
import { useWorkspace } from "@/components/workspace";
import { formatDateTime } from "@/lib/format";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import { type ProjectMemberDuty, workApi } from "@/lib/work-api";
import "@/components/code-connections.css";
import { CodeWebhookDialog } from "@/components/code-webhook-dialog";

const modalWidth = "min(680px, calc(100vw - 32px))";
const tableScroll = { x: 900, y: "var(--yfp-table-body-max-height)" };

type RequiredCheckDraft = { name?: string; publisher?: string };
type ChecksMode = "required" | "exempt";

type ConnectionFormValues = {
  authorized?: boolean;
  checksExemptionReason?: string;
  checksMode?: ChecksMode;
  enabled?: boolean;
  instanceId?: string;
  name?: string;
  readerIds?: string[];
  repository?: string;
  requiredChecks?: RequiredCheckDraft[];
  targetBranch?: string;
  token?: string;
};

type ParsedChecks = { checks: Array<{ name: string; publisher: string }>; error: string | null };

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}


function parseChecks(input: RequiredCheckDraft[] | undefined, mode: ChecksMode | undefined): ParsedChecks {
  if (mode === "exempt") return { checks: [], error: null };
  const rows = input ?? [];
  if (rows.length === 0) return { checks: [], error: "请至少配置一项必需检查，或选择“暂不要求检查”并说明理由。" };
  const checks: Array<{ name: string; publisher: string }> = [];
  for (const [index, row] of rows.entries()) {
    const name = String(row.name ?? "").trim();
    const publisher = String(row.publisher ?? "").trim();
    if (!name || !publisher) return { checks: [], error: `请完整填写第 ${index + 1} 项检查的名称和发布者身份。` };
    checks.push({ name, publisher });
  }
  return { checks, error: null };
}


function connectionInitialValues(connection: CodeConnectionView | null, currentPersonId: string, defaultInstanceId: string | undefined): ConnectionFormValues {
  if (!connection) {
    return {
      authorized: false,
      checksExemptionReason: "",
      checksMode: "required",
      enabled: true,
      instanceId: defaultInstanceId,
      name: "",
      readerIds: [currentPersonId],
      repository: "",
      requiredChecks: [{ name: "", publisher: "" }],
      targetBranch: "main",
      token: "",
    };
  }
  return {
    authorized: false,
    checksExemptionReason: connection.checksExemptionReason,
    checksMode: connection.requiredChecks.length > 0 ? "required" : "exempt",
    enabled: connection.enabled,
    instanceId: connection.instanceId,
    name: connection.name,
    readerIds: connection.readerIds,
    repository: connection.repository,
    requiredChecks: connection.requiredChecks.map(check => ({ name: check.name, publisher: check.publisher })),
    targetBranch: connection.targetBranch,
    token: "",
  };
}

function instanceLabel(instance: CodePlatformInstanceOption, platforms: CodePlatformDescriptor[]): string {
  return `${instance.name} · ${platforms.find(platform => platform.id === instance.provider)?.name ?? instance.provider}`;
}


function ConnectionDialog({
  canCreate,
  connection,
  credentialsReady,
  instances,
  members,
  platforms,
  projectId,
  scopeKey,
}: {
  canCreate: boolean;
  connection: CodeConnectionView | null;
  credentialsReady: boolean;
  instances: CodePlatformInstanceOption[];
  members: ProjectMemberDuty[];
  platforms: CodePlatformDescriptor[];
  projectId: string;
  scopeKey: string;
}) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formEpoch, setFormEpoch] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);
  const [checksOpen, setChecksOpen] = useState(false);
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;
  const editing = connection !== null;
  const activeMembers = members.filter(member => member.active);
  const activeIds = new Set(activeMembers.map(member => member.id));
  const providerById = new Map(platforms.map(platform => [platform.id, platform]));
  const instanceById = new Map(instances.map(instance => [instance.id, instance]));
  const defaultInstanceId = instances[0]?.id;
  const save = useMutation({
    mutationFn: (input: CreateCodeConnectionInput | UpdateCodeConnectionInput) => connection
      ? workApi.updateCodeConnection(connection.id, input as UpdateCodeConnectionInput, session.csrfToken)
      : workApi.createCodeConnection(projectId, input as CreateCodeConnectionInput, session.csrfToken),
  });

  function openDialog() {
    setChecksOpen(false);
    setFormError(null);
    setFormEpoch(value => value + 1);
    setOpen(true);
  }

  function submit(values: ConnectionFormValues) {
    const instance = values.instanceId ? instanceById.get(values.instanceId) : undefined;
    if (!editing && !instance) return setFormError("请选择组织管理员已登记的代码平台实例。");
    if (!editing && !providerById.has(instance!.provider)) return setFormError("所选代码平台当前未由服务器提供，不能创建虚假的连接。");
    const parsed = parseChecks(values.requiredChecks, values.checksMode);
    if (parsed.error) return setFormError(parsed.error);
    const readerIds = values.readerIds ?? [];
    if (readerIds.length === 0) return setFormError("至少选择一位可查看代码评审的成员。");
    if (!editing && !readerIds.includes(session.person.id)) return setFormError("创建连接者必须把自己加入可查看代码评审的成员名单。");
    if (readerIds.some(id => !activeIds.has(id))) return setFormError("只能选择当前在职项目成员查看代码评审证据。");
    if (parsed.checks.length === 0 && !String(values.checksExemptionReason ?? "").trim()) {
      return setFormError("未要求检查时，必须记录明确的免检理由。");
    }
    if (!values.authorized) return setFormError("请确认已获仓库授权并同意服务器代表项目读取该仓库。");
    const token = String(values.token ?? "").trim();
    if (!editing && !token && !instance?.sharedCredential) return setFormError("该实例未共享组织令牌，请提供仅提交给服务器的访问令牌。");
    const common = {
      checksExemptionReason: parsed.checks.length === 0 ? String(values.checksExemptionReason ?? "").trim() : "",
      enabled: Boolean(values.enabled),
      name: String(values.name ?? "").trim(),
      readerIds,
      requiredChecks: parsed.checks,
      targetBranch: String(values.targetBranch ?? "").trim(),
    };
    setFormError(null);
    const input: CreateCodeConnectionInput | UpdateCodeConnectionInput = connection
      ? { ...common, authorized: true, ...(token ? { token } : {}), version: connection.version }
      : {
        ...common,
        authorized: true,
        instanceId: instance!.id,
        repository: String(values.repository ?? "").trim(),
        ...(token ? { token } : {}),
      };
    save.mutate(input, {
      onSuccess: async () => {
        if (scopeRef.current !== scopeKey) return;
        await queryClient.invalidateQueries({ queryKey: ["code-connections", projectId] });
        setOpen(false);
        Toast.success(editing ? "代码连接已更新；令牌仍不会回显。" : "代码连接已保存；请手动测试连接。" );
      },
      onError: error => {
        if (scopeRef.current !== scopeKey) return;
        setFormError(errorMessage(error, editing ? "无法更新代码连接；输入已保留，请核对最新版本。" : "无法创建代码连接；输入已保留。"));
      },
    });
  }

  const button = editing
    ? <Button data-testid={`code-connection-edit-${connection.id}`} disabled={!canCreate || !connection.canManage} icon={<IconEditStroked />} size="small" theme="borderless">编辑</Button>
    : <Button data-testid="code-connection-create" disabled={!canCreate || !credentialsReady || instances.length === 0} icon={<IconPlus />} size="small">添加代码连接</Button>;
  return <>
    <span onClick={() => { if (!save.isPending && (editing ? canCreate && connection.canManage : canCreate && credentialsReady && instances.length > 0)) openDialog(); }}>{button}</span>
    <Modal
      bodyStyle={modalBodyStyle}
      centered
      closable={!save.isPending}
      footer={null}
      maskClosable={!save.isPending}
      onCancel={() => { if (!save.isPending) setOpen(false); }}
      title={editing ? `编辑代码连接：${connection.name}` : "添加代码连接"}
      visible={open}
      width={modalWidth}
    >
      <div className="code-connection-dialog">
        <p className="code-connection-dialog__intro">服务端令牌使用部署密钥加密保存，永不返回到页面或审计记录。可选实例由组织管理员在「管理 → 代码平台」中登记；检查会真实请求所选平台，不会模拟成功。</p>
        {!credentialsReady ? <Banner bordered description="服务器缺少代码平台加密密钥，不能安全保存访问令牌。请由部署管理员配置 CODE_PLATFORM_ENCRYPTION_KEY 后再创建连接。" fullMode={false} title="缺少加密前提" type="danger" /> : null}
        <Form<ConnectionFormValues>
          autoScrollToError
          className="code-connection-dialog__form"
          initValues={connectionInitialValues(connection, session.person.id, defaultInstanceId)}
          key={`${open ? "open" : "closed"}:${formEpoch}`}
          onSubmit={submit}
          onSubmitFail={(errors, values, event) => {
            if (Object.keys(errors).some(field => field === "checksExemptionReason" || field.startsWith("requiredChecks"))) setChecksOpen(true);
            focusFirstInvalidField(errors, values, event);
          }}
        >
          {({ values }) => {
            const selectedInstance = values.instanceId ? instanceById.get(values.instanceId) : undefined;
            const selectedPlatform = providerById.get(connection?.provider ?? selectedInstance?.provider ?? platforms[0]?.id ?? "github");
            const sharedToken = !editing && Boolean(selectedInstance?.sharedCredential);
            const checkEvidence = selectedPlatform?.capabilities.checks.length
              ? `服务器报告 ${selectedPlatform.name} 可提供：${selectedPlatform.capabilities.checks.join("、")}。`
              : selectedPlatform ? `服务器未报告 ${selectedPlatform.name} 的可用检查证据。` : "请选择服务器当前提供的平台。";
            const publisherHint = selectedPlatform?.id === "github"
              ? "GitHub Check Run 使用 app:<数字 ID>；commit status 使用 user:<数字 ID>。"
              : selectedPlatform?.id === "gitlab"
                ? "GitLab pipeline 使用 project:<项目 ID>:merge_request_event；仅当前 MR Head 的目标项目流水线可作为证据，普通 push、fork 和合并结果流水线不等价。"
                : selectedPlatform?.id === "gitea"
                  ? "Gitea commit status 使用 user:<数字 ID>。"
                  : "发布者身份必须与平台返回的检查证据完全匹配。";
            return <>
              <div className="code-connection-dialog__grid">
                <Form.Input disabled={save.isPending} field="name" label="连接名称" maxLength={200} placeholder="例如：产品 API" rules={[{ message: "请输入连接名称。", required: true }]} />
                {editing ? null : <Form.Select disabled={save.isPending} field="instanceId" label="代码平台实例" optionList={instances.map(instance => ({ label: instanceLabel(instance, platforms), value: instance.id }))} rules={[{ message: "请选择代码平台实例。", required: true }]} />}
              </div>
              {editing ? <div className="code-connection-dialog__fixed"><span>平台与仓库身份已固定；如需更换，请创建新连接以保留历史证据引用。</span><Tag size="small" type="light">{platforms.find(platform => platform.id === connection.provider)?.name ?? connection.provider}</Tag><code>{connection.repository}</code></div> : <>
                {selectedInstance ? <div className="code-connection-dialog__fixed"><span>实例地址</span><code>{selectedInstance.instanceUrl}</code>{selectedInstance.webhookConfigured ? <Tag color="green" size="small" type="light">组织已配置统一 Webhook</Tag> : null}</div> : null}
                <Form.AutoComplete
                  data={selectedInstance?.assignedRepositories ?? []}
                  disabled={save.isPending}
                  extraText={sharedToken
                    ? "可从组织管理员分配给本项目的仓库中选择；使用组织令牌时只能连接已分配的仓库，其他仓库请填写项目自己的令牌。保存后仓库身份会固定。"
                    : "按所选平台填写仓库或项目标识；保存后平台、实例和仓库身份会固定。"}
                  field="repository"
                  label="仓库标识"
                  placeholder="owner/repository"
                  rules={[{ message: "请输入仓库标识。", required: true }]}
                  style={{ width: "100%" }}
                />
              </>}
              <Form.Input
                disabled={save.isPending}
                extraText={editing
                  ? connection.usesSharedCredential ? "当前使用组织令牌；填写后改用此连接自己的令牌。" : "留空会保留服务端已保存的令牌；从不回显已有令牌。"
                  : sharedToken ? "留空则使用组织管理员共享的组织令牌；填写则改用此连接自己的令牌。" : "只提交给服务端；不会在页面、查询或日志中返回。"}
                field="token"
                label={editing ? "轮换访问令牌（可选）" : sharedToken ? "访问令牌（可选）" : "访问令牌"}
                maxLength={12000}
                mode="password"
                placeholder={editing ? "留空保留已有令牌" : sharedToken ? "留空使用组织令牌" : "仅服务端可见"}
                rules={editing || sharedToken ? undefined : [{ message: "请输入访问令牌。", required: true }]}
              />
              <Form.Select disabled={save.isPending || activeMembers.length === 0} extraText="项目成员资格不会自动授予仓库读取权。仅此处列出的在职成员可查看代码评审证据；创建者必须包含自己。" field="readerIds" filter label="可查看代码评审的成员" multiple optionList={activeMembers.map(member => ({ label: `${member.name}${member.jobTitle ? ` · ${member.jobTitle}` : ""}`, value: member.id }))} rules={[{ message: "请选择至少一位成员。", required: true }]} />
              <div className="code-connection-dialog__grid">
                <Form.Input disabled={save.isPending} field="targetBranch" label="目标分支" maxLength={500} placeholder="main" rules={[{ message: "请输入目标分支。", required: true }]} />
                <Form.Switch disabled={save.isPending} field="enabled" label="允许读取和新审批" />
              </div>
              <details className="code-connection-dialog__checks" onToggle={event => setChecksOpen(event.currentTarget.open)} open={checksOpen}>
                <summary>检查策略与免检理由</summary>
                <p>连接测试会读取真实平台。代码准入只使用名称和发布者身份都匹配的检查，不会因空策略自动放行。</p>
                <Form.Select disabled={save.isPending} field="checksMode" label="检查要求" onChange={() => setChecksOpen(true)} optionList={[{ label: "要求通过指定检查", value: "required" }, { label: "暂不要求检查（必须说明理由）", value: "exempt" }]} rules={[{ message: "请选择检查要求。", required: true }]} />
                {values.checksMode === "exempt" ? <Form.TextArea disabled={save.isPending} extraText="说明为何当前连接不要求检查；空检查策略不会自动放行。" field="checksExemptionReason" label="暂不要求检查的理由" maxLength={2000} rows={3} rules={[{ message: "请说明暂不要求检查的理由。", required: true }]} /> : <div className="code-connection-dialog__check-list">
                  <p>{checkEvidence} {publisherHint}</p>
                  <ArrayField field="requiredChecks">
                    {({ addWithInitValue, arrayFields }) => <div className="code-connection-dialog__check-fields">
                      {arrayFields.map(item => <div className="code-connection-dialog__check-row" key={item.key}>
                        <Form.Input disabled={save.isPending} field={`${item.field}.name`} label="检查名称" maxLength={300} placeholder="例如：build" rules={[{ message: "请输入检查名称。", required: true }]} />
                        <Form.Input disabled={save.isPending} field={`${item.field}.publisher`} label="发布者身份" maxLength={300} placeholder="例如：app:12345" rules={[{ message: "请输入发布者身份。", required: true }]} />
                        {arrayFields.length > 1 ? <Button disabled={save.isPending} htmlType="button" onClick={item.remove} theme="borderless">移除</Button> : null}
                      </div>)}
                      <Button disabled={save.isPending} htmlType="button" onClick={() => addWithInitValue({ name: "", publisher: "" })} theme="outline">添加检查</Button>
                    </div>}
                  </ArrayField>
                </div>}
              </details>
              <Form.Checkbox disabled={save.isPending} field="authorized" noLabel>我确认已获得此仓库授权，并同意服务器按明确读取者和当前项目资格读取证据；不会执行写入、评论、合并或运行仓库代码。</Form.Checkbox>
              {formError ? <Banner bordered description={formError} fullMode={false} title={editing ? "连接未更新" : "连接未创建"} type="danger" /> : null}
              <div className="code-connection-dialog__actions">
                <Button disabled={save.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button>
                <Button disabled={save.isPending || !credentialsReady} htmlType="submit" loading={save.isPending} theme="solid">{editing ? "保存连接" : "保存并等待测试"}</Button>
              </div>
            </>;
          }}
        </Form>
      </div>
    </Modal>
  </>;
}

export function CodeConnections({ canManage, projectId }: { canManage: boolean; projectId: string }) {
  const { session, workAuthorizationEpoch } = useWorkspace();
  const queryClient = useQueryClient();
  const scopeKey = `${session.tenant.id}:${session.person.id}:${workAuthorizationEpoch}`;
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;
  const connections = useQuery({
    queryKey: ["code-connections", projectId, session.tenant.id, session.person.id, workAuthorizationEpoch],
    queryFn: () => workApi.listCodeConnections(projectId),
  });
  const members = useQuery({
    queryKey: ["code-connection-members", projectId, session.tenant.id, session.person.id, workAuthorizationEpoch],
    queryFn: () => workApi.projectMembers(projectId),
    enabled: canManage,
  });
  const check = useMutation({
    mutationFn: (connection: CodeConnectionView) => workApi.checkCodeConnection(connection.id, connection.version, session.csrfToken),
  });

  function checkConnection(connection: CodeConnectionView) {
    check.mutate(connection, {
      onSuccess: async () => {
        if (scopeRef.current !== scopeKey) return;
        await queryClient.invalidateQueries({ queryKey: ["code-connections", projectId] });
        Toast.success("已完成测试连接；结果已记录在此连接上。");
      },
      onError: async error => {
        if (scopeRef.current !== scopeKey) return;
        await queryClient.invalidateQueries({ queryKey: ["code-connections", projectId] });
        Toast.error(errorMessage(error, "测试连接失败；未将连接标记为成功。"));
      },
    });
  }

  const memberNames = useMemo(() => new Map((members.data ?? []).map(member => [member.id, member.name])), [members.data]);
  const columns = useMemo<ColumnProps<CodeConnectionView>[]>(() => [
    {
      dataIndex: "name",
      title: "连接",
      width: 210,
      render: (_value: string, connection) => <div className="code-connections__connection"><div><Tag color="blue" size="small" type="light">{(connections.data?.providers ?? []).find(platform => platform.id === connection.provider)?.name ?? connection.provider}</Tag><strong>{connection.name}</strong></div><span>{connection.instanceUrl}</span></div>,
    },
    {
      dataIndex: "repository",
      title: "仓库与目标分支",
      width: 220,
      render: (repository: string, connection) => <div className="code-connections__repository"><code>{repository}</code><span>→ {connection.targetBranch}</span>{connection.repositoryInfo ? <a href={connection.repositoryInfo.url} rel="noreferrer" target="_blank">已核验仓库</a> : null}</div>,
    },
    {
      dataIndex: "readerIds",
      title: "可查看代码评审的成员",
      width: 220,
      render: (readerIds: string[]) => <div className="code-connections__readers">{readerIds.map(id => <Tag key={id} size="small" type="light">{memberNames.get(id) ?? id}</Tag>)}</div>,
    },
    {
      dataIndex: "requiredChecks",
      title: "检查策略",
      width: 250,
      render: (_checks: CodeConnectionView["requiredChecks"], connection) => connection.requiredChecks.length > 0 ? <div className="code-connections__checks">{connection.requiredChecks.map(check => <span key={`${check.name}:${check.publisher}`}>{check.name} <b>·</b> {check.publisher}</span>)}</div> : <span className="code-connections__muted">暂不要求检查：{connection.checksExemptionReason}</span>,
    },
    {
      dataIndex: "checkedAt",
      title: "测试连接",
      width: 210,
      render: (_checkedAt: string | null, connection) => <div className="code-connections__check-state"><Tag color={connection.checkError ? "red" : connection.checkedAt ? "green" : "orange"} size="small" type="light">{connection.checkError ? "测试失败" : connection.checkedAt ? "已测试" : "尚未测试"}</Tag><span>{connection.checkedAt ? formatDateTime(connection.checkedAt) : "尚未测试实际平台"}</span>{connection.checkError ? <span>{connection.checkError}</span> : null}{connection.usesSharedCredential ? <span>使用组织令牌</span> : null}</div>,
    },
    {
      dataIndex: "id",
      fixed: "right",
      title: "操作",
      width: 190,
      render: (_id: string, connection) => canManage && connection.canManage ? <div className="code-connections__actions"><Button data-testid={`code-connection-check-${connection.id}`} disabled={!connection.enabled || check.isPending} icon={<IconRefresh />} loading={check.isPending && check.variables?.id === connection.id} onClick={() => checkConnection(connection)} size="small" theme="outline">测试连接</Button><CodeWebhookDialog connectionId={connection.id} provider={connection.provider} /><ConnectionDialog canCreate={canManage} connection={connection} credentialsReady={connections.data?.credentialsReady ?? false} instances={connections.data?.instances ?? []} members={members.data ?? []} platforms={connections.data?.providers ?? []} projectId={projectId} scopeKey={scopeKey} /></div> : <span className="code-connections__muted">只读</span>,
    },
  ], [canManage, check.isPending, check.variables, connections.data?.credentialsReady, connections.data?.instances, connections.data?.providers, memberNames, members.data, projectId, scopeKey]);

  if (connections.isPending) return <LoadingPanel rows={4} />;
  if (connections.isError) return <ErrorPanel error={connections.error} onRetry={() => connections.refetch()} title="无法读取代码连接" />;
  const data = connections.data;
  const activeManager = canManage;
  return <section aria-labelledby="code-connections-heading" className="code-connections">
    <header className="code-connections__header">
      <div>
        <h2 id="code-connections-heading">代码平台连接</h2>
        <p>可选的代码平台实例由组织管理员登记。每个连接固定实例和仓库身份；更换身份请创建新连接，既有需求证据不会被重写。</p>
      </div>
      {activeManager ? <ConnectionDialog canCreate={canManage} connection={null} credentialsReady={data.credentialsReady} instances={data.instances} members={members.data ?? []} platforms={data.providers} projectId={projectId} scopeKey={scopeKey} /> : null}
    </header>
    {!data.credentialsReady ? <Banner bordered description="服务器尚未配置代码平台加密密钥，不能安全保存新令牌或宣称连接可用。部署管理员需要配置 CODE_PLATFORM_ENCRYPTION_KEY；实例来源还必须在 CODE_PLATFORM_ALLOWED_ORIGINS 中获批准。" fullMode={false} title="部署前提未满足" type="danger" /> : null}
    {canManage && data.credentialsReady && data.instances.length === 0 ? <Banner bordered description="组织管理员尚未在「管理 → 代码平台」中登记可用的代码平台实例，暂时不能添加连接。" fullMode={false} title="没有可用的代码平台实例" type="warning" /> : null}
    {!canManage ? <Banner bordered description="仅当前项目管理员可维护连接。项目管理员不会自动获得仓库内容读取权；查看代码评审证据仍需列入每个连接的成员名单。" fullMode={false} title="连接配置只读" type="info" /> : null}
    {members.isError ? <Banner bordered description="无法验证当前项目成员，不能安全选择或维护可查看代码评审的成员。请恢复成员资料后再编辑连接。" fullMode={false} title="成员名单不可用" type="warning" /> : null}
    <div className="code-connections__table"><Table columns={columns} dataSource={data.connections} empty={<span>尚未配置代码连接。连接不会从项目成员资格或仓库 URL 自动推断。</span>} pagination={false} rowKey="id" scroll={tableScroll} size="small" /></div>
  </section>;
}
