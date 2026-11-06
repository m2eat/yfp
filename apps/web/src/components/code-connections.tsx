import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconEditStroked, IconPlus, IconRefresh } from "@douyinfe/semi-icons";
import { ArrayField, Banner, Button, Form, Modal, Table, Tag, Toast, useFormApi } from "@douyinfe/semi-ui";
import type { ColumnProps } from "@douyinfe/semi-ui/lib/es/table/interface";
import type { CodeConnectionView, CodePlatformDescriptor, CodePlatformId, CreateCodeConnectionInput, UpdateCodeConnectionInput } from "@yfp/contracts";

import { ErrorPanel, LoadingPanel } from "@/components/states";
import { useWorkCommandEpoch, useWorkspace } from "@/components/workspace";
import { formatDateTime } from "@/lib/format";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import { type ProjectMemberDuty, workApi } from "@/lib/work-api";
import "@/components/code-connections.css";

const modalWidth = "min(680px, calc(100vw - 32px))";
const tableScroll = { x: 900, y: "var(--yfp-table-body-max-height)" };

type RequiredCheckDraft = { name?: string; publisher?: string };
type ChecksMode = "required" | "exempt";

type ConnectionFormValues = {
  authorized?: boolean;
  checksExemptionReason?: string;
  checksMode?: ChecksMode;
  enabled?: boolean;
  instanceUrl?: string;
  name?: string;
  provider?: CodePlatformId;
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


function connectionInitialValues(connection: CodeConnectionView | null, currentPersonId: string, defaultProvider: CodePlatformId): ConnectionFormValues {
  if (!connection) {
    return {
      authorized: false,
      checksExemptionReason: "",
      checksMode: "required",
      enabled: true,
      instanceUrl: "",
      name: "",
      provider: defaultProvider,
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
    instanceUrl: connection.instanceUrl,
    name: connection.name,
    provider: connection.provider,
    readerIds: connection.readerIds,
    repository: connection.repository,
    requiredChecks: connection.requiredChecks.map(check => ({ name: check.name, publisher: check.publisher })),
    targetBranch: connection.targetBranch,
    token: "",
  };
}

function ProviderSelector({ disabled, options }: {
  disabled: boolean;
  options: Array<{ label: string; value: CodePlatformId }>;
}) {
  const formApi = useFormApi();
  return <Form.Select
    disabled={disabled}
    field="provider"
    label="代码平台"
    onChange={() => formApi.setValue("instanceUrl", "")}
    optionList={options}
    rules={[{ message: "请选择服务器当前提供的平台。", required: true }]}
  />;
}


function ConnectionDialog({
  canCreate,
  connection,
  credentialsReady,
  members,
  platforms,
  projectId,
  scopeKey,
}: {
  canCreate: boolean;
  connection: CodeConnectionView | null;
  credentialsReady: boolean;
  members: ProjectMemberDuty[];
  platforms: CodePlatformDescriptor[];
  projectId: string;
  scopeKey: string;
}) {
  const { session } = useWorkspace();
  const workCommand = useWorkCommandEpoch();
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
  const defaultProvider = platforms[0]?.id ?? "github";
  const providerOptions = platforms.map(platform => ({ label: platform.name, value: platform.id }));
  const save = useMutation({
    mutationFn: (input: CreateCodeConnectionInput | UpdateCodeConnectionInput) => connection
      ? workApi.updateCodeConnection(connection.id, input as UpdateCodeConnectionInput, session.csrfToken, workCommand.requireCurrent())
      : workApi.createCodeConnection(projectId, input as CreateCodeConnectionInput, session.csrfToken, workCommand.requireCurrent()),
  });

  function openDialog() {
    workCommand.captureCurrent();
    setChecksOpen(false);
    setFormError(null);
    setFormEpoch(value => value + 1);
    setOpen(true);
  }

  function submit(values: ConnectionFormValues) {
    if (!editing && !providerById.has(values.provider ?? defaultProvider)) return setFormError("所选代码平台当前未由服务器提供，不能创建虚假的连接。");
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
    if (!editing && !token) return setFormError("请提供仅提交给服务器的访问令牌。");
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
        instanceUrl: String(values.instanceUrl ?? "").trim(),
        provider: values.provider ?? "github",
        repository: String(values.repository ?? "").trim(),
        token,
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
    ? <Button data-testid={`code-connection-edit-${connection.id}`} disabled={workCommand.stale || !canCreate || !connection.canManage} icon={<IconEditStroked />} size="small" theme="borderless">编辑</Button>
    : <Button data-testid="code-connection-create" disabled={!canCreate || !credentialsReady || workCommand.stale} icon={<IconPlus />} size="small">添加代码连接</Button>;
  return <>
    <span onClick={() => { if (!save.isPending && !workCommand.stale && (editing ? canCreate && connection.canManage : canCreate && credentialsReady)) openDialog(); }}>{button}</span>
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
        <p className="code-connection-dialog__intro">服务端令牌使用部署密钥加密保存，永不返回到页面或审计记录。连接只允许受部署管理员批准的实例来源；检查会真实请求所选平台，不会模拟成功。</p>
        {workCommand.stale ? <Banner bordered description="Work 能力在表单载入后已变更。当前输入保留但不能提交；关闭后重新打开并重新核对。" fullMode={false} title="连接配置当前只读" type="warning" /> : null}
        {!credentialsReady ? <Banner bordered description="服务器缺少代码平台加密密钥，不能安全保存访问令牌。请由部署管理员配置 CODE_PLATFORM_ENCRYPTION_KEY 后再创建连接。" fullMode={false} title="缺少加密前提" type="danger" /> : null}
        <Form<ConnectionFormValues>
          autoScrollToError
          className="code-connection-dialog__form"
          initValues={connectionInitialValues(connection, session.person.id, defaultProvider)}
          key={`${open ? "open" : "closed"}:${formEpoch}`}
          onSubmit={submit}
          onSubmitFail={(errors, values, event) => {
            if (Object.keys(errors).some(field => field === "checksExemptionReason" || field.startsWith("requiredChecks"))) setChecksOpen(true);
            focusFirstInvalidField(errors, values, event);
          }}
        >
          {({ values }) => {
            const selectedPlatform = providerById.get(values.provider ?? defaultProvider);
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
                <ProviderSelector disabled={editing || save.isPending} options={providerOptions} />
              </div>
              {editing ? <div className="code-connection-dialog__fixed"><span>平台与仓库身份已固定；如需更换，请创建新连接以保留历史证据引用。</span><Tag size="small" type="light">{platforms.find(platform => platform.id === connection.provider)?.name ?? connection.provider}</Tag><code>{connection.repository}</code></div> : <>
                <Form.Input disabled={save.isPending} extraText="服务器只接受部署 allowlist 中的实例来源。" field="instanceUrl" label="实例地址" maxLength={2048} placeholder="https://code.example.com" rules={[{ message: "请输入实例地址。", required: true }]} />
                <Form.Input disabled={save.isPending} extraText="按所选平台填写仓库或项目标识；保存后平台、实例和仓库身份会固定。" field="repository" label="仓库标识" maxLength={500} placeholder="owner/repository" rules={[{ message: "请输入仓库标识。", required: true }]} />
              </>}
              <Form.Input disabled={save.isPending} extraText={editing ? "留空会保留服务端已保存的令牌；从不回显已有令牌。" : "只提交给服务端；不会在页面、查询或日志中返回。"} field="token" label={editing ? "轮换访问令牌（可选）" : "访问令牌"} maxLength={12000} mode="password" placeholder={editing ? "留空保留已有令牌" : "仅服务端可见"} rules={editing ? undefined : [{ message: "请输入访问令牌。", required: true }]} />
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
                <Button disabled={workCommand.stale || save.isPending || !credentialsReady} htmlType="submit" loading={save.isPending} theme="solid">{editing ? "保存连接" : "保存并等待测试"}</Button>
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
  const workCommand = useWorkCommandEpoch();
  const queryClient = useQueryClient();
  const scopeKey = `${session.tenant.id}:${session.person.id}:${workAuthorizationEpoch}:${workCommand.currentEpoch}`;
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;
  const connections = useQuery({
    queryKey: ["code-connections", projectId, session.tenant.id, session.person.id, workAuthorizationEpoch, workCommand.currentEpoch],
    queryFn: () => workApi.listCodeConnections(projectId),
  });
  const members = useQuery({
    queryKey: ["code-connection-members", projectId, session.tenant.id, session.person.id, workAuthorizationEpoch, workCommand.currentEpoch],
    queryFn: () => workApi.projectMembers(projectId),
    enabled: canManage,
  });
  const check = useMutation({
    mutationFn: (connection: CodeConnectionView) => workApi.checkCodeConnection(connection.id, connection.version, session.csrfToken, workCommand.requireCurrent()),
  });

  function checkConnection(connection: CodeConnectionView) {
    workCommand.captureCurrent();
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
      render: (_checkedAt: string | null, connection) => <div className="code-connections__check-state"><Tag color={connection.checkError ? "red" : connection.checkedAt ? "green" : "orange"} size="small" type="light">{connection.checkError ? "测试失败" : connection.checkedAt ? "已测试" : "尚未测试"}</Tag><span>{connection.checkedAt ? formatDateTime(connection.checkedAt) : "尚未测试实际平台"}</span>{connection.checkError ? <span>{connection.checkError}</span> : null}{!connection.credentialConfigured ? <span>未配置服务器凭据</span> : null}</div>,
    },
    {
      dataIndex: "id",
      fixed: "right",
      title: "操作",
      width: 190,
      render: (_id: string, connection) => canManage && connection.canManage ? <div className="code-connections__actions"><Button data-testid={`code-connection-check-${connection.id}`} disabled={workCommand.stale || !connection.enabled || check.isPending} icon={<IconRefresh />} loading={check.isPending && check.variables?.id === connection.id} onClick={() => checkConnection(connection)} size="small" theme="outline">测试连接</Button><ConnectionDialog canCreate={canManage} connection={connection} credentialsReady={connections.data?.credentialsReady ?? false} members={members.data ?? []} platforms={connections.data?.providers ?? []} projectId={projectId} scopeKey={scopeKey} /></div> : <span className="code-connections__muted">只读</span>,
    },
  ], [canManage, check.isPending, check.variables, connections.data?.credentialsReady, connections.data?.providers, memberNames, members.data, projectId, scopeKey, workCommand.stale]);

  if (connections.isPending) return <LoadingPanel rows={4} />;
  if (connections.isError) return <ErrorPanel error={connections.error} onRetry={() => connections.refetch()} title="无法读取代码连接" />;
  const data = connections.data;
  const activeManager = canManage && !workCommand.stale;
  return <section aria-labelledby="code-connections-heading" className="code-connections">
    <header className="code-connections__header">
      <div>
        <h2 id="code-connections-heading">代码平台连接</h2>
        <p>可连接的平台由服务器当前提供。每个连接固定平台、实例和仓库身份；更换身份请创建新连接，既有需求证据不会被重写。</p>
      </div>
      {activeManager ? <ConnectionDialog canCreate={canManage} connection={null} credentialsReady={data.credentialsReady} members={members.data ?? []} platforms={data.providers} projectId={projectId} scopeKey={scopeKey} /> : null}
    </header>
    {!data.credentialsReady ? <Banner bordered description="服务器尚未配置代码平台加密密钥，不能安全保存新令牌或宣称连接可用。部署管理员需要配置 CODE_PLATFORM_ENCRYPTION_KEY；实例来源还必须在 CODE_PLATFORM_ALLOWED_ORIGINS 中获批准。" fullMode={false} title="部署前提未满足" type="danger" /> : null}
    {workCommand.stale ? <Banner bordered description="Work 能力版本已变化。连接事实可查看，但创建、编辑和测试连接已暂停；重新打开项目管理后再操作。" fullMode={false} title="代码连接当前只读" type="warning" /> : null}
    {!canManage ? <Banner bordered description="仅当前项目管理员可维护连接。项目管理员不会自动获得仓库内容读取权；查看代码评审证据仍需列入每个连接的成员名单。" fullMode={false} title="连接配置只读" type="info" /> : null}
    {members.isError ? <Banner bordered description="无法验证当前项目成员，不能安全选择或维护可查看代码评审的成员。请恢复成员资料后再编辑连接。" fullMode={false} title="成员名单不可用" type="warning" /> : null}
    <div className="code-connections__table"><Table columns={columns} dataSource={data.connections} empty={<span>尚未配置代码连接。连接不会从项目成员资格或仓库 URL 自动推断。</span>} pagination={false} rowKey="id" scroll={tableScroll} size="small" /></div>
  </section>;
}
