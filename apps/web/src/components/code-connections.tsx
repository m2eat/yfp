import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconEditStroked, IconPlus, IconRefresh } from "@douyinfe/semi-icons";
import { Banner, Button, Checkbox, Form, Input, Modal, Table, Tag, Toast } from "@douyinfe/semi-ui";
import type { ColumnProps } from "@douyinfe/semi-ui/lib/es/table/interface";
import { checkPublisherSource, gitLabPipelineCheck, normalizeDeliveryBranches, type CodeCheckCandidatesInput, type CodeConnectionView, type CodePlatformDescriptor, type CodePlatformId, type CodePlatformInstanceOption, type CodeProjectRepositoryView, type CodeRequiredCheck, type CreateCodeConnectionInput, type UpdateCodeConnectionInput } from "@yfp/contracts";

import { ErrorPanel, LoadingPanel } from "@/components/states";
import { useWorkspace } from "@/components/workspace";
import { formatDateTime } from "@/lib/format";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import { type ProjectMemberDuty, workApi } from "@/lib/work-api";
import "@/components/code-connections.css";
import { CodeWebhookDialog } from "@/components/code-webhook-dialog";

const modalWidth = "min(680px, calc(100vw - 32px))";
const tableScroll = { x: 900, y: "var(--yfp-table-body-max-height)" };

/** `later`: no checks yet, nothing required until they are picked; `exempt`: deliberately none, with a reason. */
type ChecksMode = "later" | "required" | "exempt";

type ConnectionFormValues = {
  authorized?: boolean;
  checksExemptionReason?: string;
  checksMode?: ChecksMode;
  enabled?: boolean;
  instanceId?: string;
  name?: string;
  readerIds?: string[];
  repository?: string;
  deliveryBranches?: string[];
  token?: string;
};

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function connectionInitialValues(connection: CodeConnectionView | null, currentPersonId: string, defaultInstanceId: string | undefined): ConnectionFormValues {
  if (!connection) {
    return {
      authorized: false,
      checksExemptionReason: "",
      checksMode: "later",
      enabled: true,
      instanceId: defaultInstanceId,
      name: "",
      readerIds: [currentPersonId],
      repository: "",
      deliveryBranches: ["main"],
      token: "",
    };
  }
  return {
    authorized: false,
    checksExemptionReason: connection.checksExemptionReason,
    checksMode: connection.requiredChecks.length > 0 ? "required" : connection.checksExemptionReason ? "exempt" : "later",
    enabled: connection.enabled,
    instanceId: connection.instanceId,
    name: connection.name,
    readerIds: connection.readerIds,
    repository: connection.repository,
    deliveryBranches: connection.deliveryBranches,
    token: "",
  };
}

function instanceLabel(instance: CodePlatformInstanceOption, platforms: CodePlatformDescriptor[]): string {
  return `${instance.name} · ${platforms.find(platform => platform.id === instance.provider)?.name ?? instance.provider}`;
}


const checkStateLabel: Record<string, { label: string; color: "green" | "red" | "blue" | "grey" }> = {
  success: { label: "通过", color: "green" },
  failure: { label: "失败", color: "red" },
  pending: { label: "进行中", color: "blue" },
  unknown: { label: "未知", color: "grey" },
};
const manualHints: Record<CodePlatformId, string> = {
  github: "GitHub Actions 等应用报告的检查填 app:<应用 ID>（GitHub Actions 是 app:15368）；提交状态填 user:<报告账号 ID>。",
  gitlab: "GitLab 合并请求流水线填名称 pipeline、来源 project:<项目 ID>:merge_request_event。",
  gitea: "Gitea 提交状态填 user:<报告账号 ID>。",
};

const sameCheck = (left: CodeRequiredCheck, right: CodeRequiredCheck) => left.name === right.name && left.publisher === right.publisher;

/**
 * Which CI checks a PR must pass before its work can be accepted. Picked from the checks the repository's recent PRs
 * actually reported, so nobody types publisher identities; manual entry stays for checks that have not run yet.
 */
function RequiredChecksSection({ checks, disabled, mode, onChange, onModeChange, projectId, provider, source }: {
  checks: CodeRequiredCheck[];
  disabled: boolean;
  mode: ChecksMode;
  onChange: (checks: CodeRequiredCheck[]) => void;
  onModeChange: (mode: ChecksMode) => void;
  projectId: string;
  provider: CodePlatformId | undefined;
  source: CodeCheckCandidatesInput | null;
}) {
  const { session } = useWorkspace();
  const [manual, setManual] = useState({ name: "", publisher: "" });
  const candidates = useMutation({ mutationFn: (input: CodeCheckCandidatesInput) => workApi.codeCheckCandidates(projectId, input, session.csrfToken) });
  const toggle = (check: CodeRequiredCheck, on: boolean) => {
    onChange(on ? [...checks.filter(item => !sameCheck(item, check)), check] : checks.filter(item => !sameCheck(item, check)));
    if (on) onModeChange("required");
  };
  const addManual = () => {
    const check = { name: manual.name.trim(), publisher: manual.publisher.trim() };
    if (!check.name || !check.publisher) return;
    toggle(check, true);
    setManual({ name: "", publisher: "" });
  };
  const sourceLabel = (publisher: string) => provider ? checkPublisherSource(provider, publisher) : publisher;
  const listed = candidates.data?.checks ?? [];
  const extra = checks.filter(check => !listed.some(candidate => sameCheck(candidate, check)));
  return <section aria-labelledby="code-connection-checks-heading" className="code-connection-dialog__checks">
    <header>
      <strong id="code-connection-checks-heading">合并前必须通过的检查</strong>
      <p>严格流程的工作项验收时，关联 PR 最新提交上的这些检查必须全部通过。检查按名称和来源一起核对，别人用同名检查报告的结果不算数。</p>
    </header>
    <Form.RadioGroup
      disabled={disabled}
      field="checksMode"
      noLabel
      options={[{ label: "稍后配置", value: "later" }, { label: "要求通过检查", value: "required" }, { label: "不要求检查", value: "exempt" }]}
      type="button"
    />
    {mode === "later" ? <p className="code-connection-dialog__checks-note">先建立连接；等仓库的 PR 跑过 CI，再编辑连接，从读取到的检查中勾选。配置前，验收不核对检查结果，连接上会显示“尚未配置检查”。</p> : null}
    {mode === "exempt" ? <Form.TextArea disabled={disabled} extraText="例如：仓库没有 CI，由评审人人工核对。" field="checksExemptionReason" label="不要求检查的理由" maxLength={2000} rows={2} rules={[{ message: "请说明不要求检查的理由。", required: true }]} /> : null}
    {mode === "required" ? <div className="code-connection-dialog__check-list">
      <div className="code-connection-dialog__check-actions">
        <Button disabled={disabled || !source} icon={<IconRefresh />} loading={candidates.isPending} onClick={() => source && candidates.mutate(source)} size="small" theme="outline">读取最近 PR 的检查</Button>
        <span className="code-connections__muted">{source ? "读取仓库最近 3 个 PR 上报告过的检查。" : "先填写仓库标识。"}</span>
      </div>
      {candidates.isError ? <Banner bordered description={errorMessage(candidates.error, "读取检查失败")} fullMode={false} type="danger" /> : null}
      {candidates.data && candidates.data.pullNumbers.length === 0 ? <Banner bordered closeIcon={null} description="仓库还没有 PR，读不到检查。可以先改为“稍后配置”，或在下方手动填写。" fullMode={false} type="info" /> : null}
      {candidates.data && candidates.data.pullNumbers.length > 0 && listed.length === 0 ? <Banner bordered closeIcon={null} description={`最近的 PR（${candidates.data.pullNumbers.map(number => `#${number}`).join("、")}）上没有可核对来源的检查。`} fullMode={false} type="info" /> : null}
      {listed.length > 0 || extra.length > 0 ? <ul className="code-connection-dialog__check-options">
        {listed.map(candidate => <li key={`${candidate.name}:${candidate.publisher}`}>
          <Checkbox checked={checks.some(check => sameCheck(check, candidate))} disabled={disabled} onChange={event => toggle(candidate, Boolean(event.target.checked))}>
            <strong>{candidate.name}</strong>
            <span className="code-connections__muted">{candidate.source}</span>
            <Tag color={checkStateLabel[candidate.state]?.color ?? "grey"} size="small" type="light">{`#${candidate.pullNumber} ${checkStateLabel[candidate.state]?.label ?? candidate.state}`}</Tag>
          </Checkbox>
        </li>)}
        {extra.map(check => <li key={`${check.name}:${check.publisher}`}>
          <Checkbox checked disabled={disabled} onChange={() => toggle(check, false)}>
            <strong>{check.name}</strong>
            <span className="code-connections__muted">{sourceLabel(check.publisher)}</span>
          </Checkbox>
        </li>)}
      </ul> : null}
      {candidates.data?.unattributed.length ? <p className="code-connections__muted">平台没有说明来源、不能用于核对的检查：{candidates.data.unattributed.join("、")}。</p> : null}
      <details className="code-connection-dialog__manual">
        <summary>手动填写</summary>
        <p className="code-connections__muted">{provider ? manualHints[provider] : "来源须与平台报告的检查完全一致。"}</p>
        <div className="code-connection-dialog__manual-row">
          <Input aria-label="检查名称" disabled={disabled} onChange={name => setManual(value => ({ ...value, name }))} placeholder="检查名称，如 build" value={manual.name} />
          <Input aria-label="检查来源" disabled={disabled} onChange={publisher => setManual(value => ({ ...value, publisher }))} placeholder="来源，如 app:15368" value={manual.publisher} />
          <Button disabled={disabled || !manual.name.trim() || !manual.publisher.trim()} onClick={addManual} theme="outline">添加</Button>
        </div>
      </details>
    </div> : null}
  </section>;
}

type RepositoryOption = { value: string; label: string; repository?: CodeProjectRepositoryView };

/**
 * The repository to connect. With `browseRepositories` it searches what the organization token sees; otherwise it
 * suggests the repositories the organization admin assigned to the project, and any other name can be typed.
 */
function RepositoryField({ disabled, instance, onPick, projectId, sharedToken }: {
  disabled: boolean;
  instance: CodePlatformInstanceOption | undefined;
  onPick: (repository: CodeProjectRepositoryView) => void;
  projectId: string;
  sharedToken: boolean;
}) {
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(typed.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [typed]);
  const browse = Boolean(instance?.browseRepositories);
  const repositories = useQuery({
    queryKey: ["code-project-repositories", projectId, instance?.id, search],
    queryFn: () => workApi.projectCodeRepositories(projectId, instance!.id, search),
    enabled: browse, retry: false, staleTime: 60_000,
  });
  const listed = repositories.data?.repositories ?? [];
  const options: RepositoryOption[] = browse
    ? listed.map(repository => ({ value: repository.name, label: repository.name, repository }))
    : (instance?.assignedRepositories ?? []).map(name => ({ value: name, label: name }));
  const extraText = browse
    ? repositories.isError
      ? `无法读取组织仓库：${errorMessage(repositories.error, "请求失败")}。仍可直接填写仓库标识。`
      : `输入名称搜索组织令牌可见的仓库${repositories.data && !repositories.data.complete ? "（仓库较多，只显示了前几页，请继续输入名称缩小范围）" : ""}。选择尚未分配给本项目的仓库时，会自动记为分配，组织管理员可在「仓库与项目」中查看和收回。保存后仓库身份会固定。`
    : sharedToken
      ? "可从组织管理员分配给本项目的仓库中选择；使用组织令牌时只能连接已分配的仓库，其他仓库请填写项目自己的令牌。保存后仓库身份会固定。"
      : "按所选平台填写仓库或项目标识；保存后平台、实例和仓库身份会固定。";
  return <Form.AutoComplete
    data={options}
    disabled={disabled}
    emptyContent={browse ? <span className="code-connections__muted">{repositories.isFetching ? "读取中…" : "没有匹配的仓库"}</span> : null}
    extraText={extraText}
    field="repository"
    label="仓库标识"
    loading={browse && repositories.isFetching}
    onSearch={setTyped}
    onSelect={(value) => {
      const picked = listed.find(repository => repository.name === String(value));
      if (picked) onPick(picked);
    }}
    placeholder={browse ? "搜索或填写 owner/repository" : "owner/repository"}
    renderItem={(item) => {
      const option = item as RepositoryOption;
      return <div className="flex items-center gap-2">
        <span>{option.label}</span>
        {option.repository?.connected ? <Tag color="green" size="small" type="light">已连接</Tag> : option.repository?.assigned ? <Tag color="blue" size="small" type="light">已分配</Tag> : null}
        {option.repository?.defaultBranch ? <span className="code-connections__muted">{option.repository.defaultBranch}</span> : null}
      </div>;
    }}
    rules={[{ message: "请输入仓库标识。", required: true }]}
    style={{ width: "100%" }}
  />;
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
  const [requiredChecks, setRequiredChecks] = useState<CodeRequiredCheck[]>([]);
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
    setRequiredChecks(connection ? connection.requiredChecks.map(check => ({ name: check.name, publisher: check.publisher })) : []);
    setFormError(null);
    setFormEpoch(value => value + 1);
    setOpen(true);
  }

  function submit(values: ConnectionFormValues) {
    const instance = values.instanceId ? instanceById.get(values.instanceId) : undefined;
    if (!editing && !instance) return setFormError("请选择组织管理员已登记的代码平台实例。");
    if (!editing && !providerById.has(instance!.provider)) return setFormError("所选代码平台当前未由服务器提供，不能创建虚假的连接。");
    const mode = values.checksMode ?? "later";
    if (mode === "required" && requiredChecks.length === 0) return setFormError("请至少选择一项必须通过的检查，或改为“稍后配置”。");
    const exemptionReason = mode === "exempt" ? String(values.checksExemptionReason ?? "").trim() : "";
    if (mode === "exempt" && !exemptionReason) return setFormError("选择不要求检查时，请说明理由。");
    const readerIds = values.readerIds ?? [];
    if (readerIds.length === 0) return setFormError("至少选择一位可查看代码评审的成员。");
    if (!editing && !readerIds.includes(session.person.id)) return setFormError("创建连接者必须把自己加入可查看代码评审的成员名单。");
    if (readerIds.some(id => !activeIds.has(id))) return setFormError("只能选择当前在职项目成员查看代码评审证据。");
    if (!values.authorized) return setFormError("请确认已获仓库授权并同意服务器代表项目读取该仓库。");
    const token = String(values.token ?? "").trim();
    if (!editing && !token && !instance?.sharedCredential) return setFormError("该实例未共享组织令牌，请提供仅提交给服务器的访问令牌。");
    const common = {
      checksExemptionReason: exemptionReason,
      enabled: Boolean(values.enabled),
      name: String(values.name ?? "").trim(),
      readerIds,
      requiredChecks: mode === "required" ? requiredChecks : [],
      deliveryBranches: normalizeDeliveryBranches(values.deliveryBranches ?? []),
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
          onSubmitFail={focusFirstInvalidField}
        >
          {({ formApi, values }) => {
            const selectedInstance = values.instanceId ? instanceById.get(values.instanceId) : undefined;
            const selectedPlatform = providerById.get(connection?.provider ?? selectedInstance?.provider ?? platforms[0]?.id ?? "github");
            const sharedToken = !editing && Boolean(selectedInstance?.sharedCredential);
            return <>
              <div className="code-connection-dialog__grid">
                <Form.Input disabled={save.isPending} field="name" label="连接名称" maxLength={200} placeholder="例如：产品 API" rules={[{ message: "请输入连接名称。", required: true }]} />
                {editing ? null : <Form.Select disabled={save.isPending} field="instanceId" label="代码平台实例" optionList={instances.map(instance => ({ label: instanceLabel(instance, platforms), value: instance.id }))} rules={[{ message: "请选择代码平台实例。", required: true }]} />}
              </div>
              {editing ? <div className="code-connection-dialog__fixed"><span>平台与仓库身份已固定；如需更换，请创建新连接以保留历史证据引用。</span><Tag size="small" type="light">{platforms.find(platform => platform.id === connection.provider)?.name ?? connection.provider}</Tag><code>{connection.repository}</code></div> : <>
                {selectedInstance ? <div className="code-connection-dialog__fixed"><span>实例地址</span><code>{selectedInstance.instanceUrl}</code>{selectedInstance.webhookConfigured ? <Tag color="green" size="small" type="light">组织已配置统一 Webhook</Tag> : null}</div> : null}
                <RepositoryField
                  disabled={save.isPending}
                  instance={selectedInstance}
                  key={selectedInstance?.id ?? "none"}
                  onPick={(repository) => {
                    if (repository.defaultBranch) formApi.setValue("deliveryBranches", [repository.defaultBranch]);
                    if (!String(formApi.getValue("name") ?? "").trim()) formApi.setValue("name", repository.name.split("/").at(-1) ?? repository.name);
                    // A GitLab project's merge request pipelines are known as soon as its id is: offer them as the check.
                    if (selectedInstance?.provider === "gitlab" && requiredChecks.length === 0) {
                      setRequiredChecks([gitLabPipelineCheck(repository.id)]);
                      formApi.setValue("checksMode", "required");
                    }
                  }}
                  projectId={projectId}
                  sharedToken={sharedToken}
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
              <Form.TagInput
                addOnBlur
                allowDuplicates={false}
                disabled={save.isPending}
                extraText="PR 合并进其中任一分支，才算交付，用于严格流程的验收；可用 * 匹配，如 release/*。留空表示合并进任意分支都算。PR 关联和状态推进不受分支限制。"
                field="deliveryBranches"
                label="算作交付的分支"
                maxTagCount={8}
                placeholder={(values.deliveryBranches ?? []).length ? "" : "任意分支（输入分支名后回车添加）"}
                separator={[",", "，", " "]}
                validate={(value: unknown) => {
                  const branches = Array.isArray(value) ? value.map(String) : [];
                  if (branches.length > 20) return "最多 20 个分支。";
                  return branches.some(branch => !/^[^\s~^:?[\\]+$/.test(branch) || branch.length > 200) ? "分支名称不能包含空格或 ~ ^ : ? [ \\，且不超过 200 字。" : "";
                }}
              />
              <Form.Switch disabled={save.isPending} field="enabled" label="允许读取和新审批" />
              <RequiredChecksSection
                checks={requiredChecks}
                disabled={save.isPending}
                mode={values.checksMode ?? "later"}
                onChange={setRequiredChecks}
                onModeChange={mode => formApi.setValue("checksMode", mode)}
                projectId={projectId}
                provider={connection?.provider ?? selectedInstance?.provider}
                source={connection
                  ? { connectionId: connection.id }
                  : selectedInstance && String(values.repository ?? "").trim()
                    ? { instanceId: selectedInstance.id, repository: String(values.repository).trim(), ...(String(values.token ?? "").trim() ? { token: String(values.token).trim() } : {}) }
                    : null}
              />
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
      title: "仓库与交付分支",
      width: 220,
      render: (repository: string, connection) => <div className="code-connections__repository"><code>{repository}</code><span>→ {connection.deliveryBranches.length ? connection.deliveryBranches.join("、") : "任意分支"}</span>{connection.repositoryInfo ? <a href={connection.repositoryInfo.url} rel="noreferrer" target="_blank">已核验仓库</a> : null}</div>,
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
      render: (_checks: CodeConnectionView["requiredChecks"], connection) => connection.requiredChecks.length > 0
        ? <div className="code-connections__checks">{connection.requiredChecks.map(check => <span key={`${check.name}:${check.publisher}`}>{check.name} <b>·</b> {checkPublisherSource(connection.provider, check.publisher)}</span>)}</div>
        : connection.checksExemptionReason
          ? <span className="code-connections__muted">不要求检查：{connection.checksExemptionReason}</span>
          : <Tag color="orange" size="small" type="light">尚未配置检查</Tag>,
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
        <p>可选的代码平台实例由组织管理员登记。每个连接固定实例和仓库身份；更换身份请创建新连接，既有工作项证据不会被重写。</p>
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
