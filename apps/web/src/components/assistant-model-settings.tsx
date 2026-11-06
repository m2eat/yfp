import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { IconEditStroked, IconPlus } from '@douyinfe/semi-icons';
import { Banner, Button, Form, Modal, Table, Tag, Toast } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table/interface';
import type { AssistantModelAdminView, AssistantModelCheckView, AssistantModelInput } from '@yfp/contracts';
import { assistantApi } from '@/lib/assistant-api';
import { focusFirstInvalidField, modalBodyStyle } from '@/lib/form';
import { useWorkspace } from '@/components/workspace';
import { ErrorPanel, LoadingPanel } from '@/components/states';
import "@/components/assistant-model-settings.css";

type ModelFormValues = {
  apiKey?: string;
  baseUrl?: string;
  compressionThreshold?: string;
  contextStrategy?: AssistantModelInput['contextStrategy'] | '';
  contextWindow?: string;
  enabled?: boolean;
  isDefault?: boolean;
  maxCostUsd?: string;
  maxOutputTokens?: string;
  maxSteps?: string;
  modelId?: string;
  name?: string;
  provider?: AssistantModelInput['provider'];
  reasoning?: AssistantModelInput['reasoning'] | '';
  supportsImages?: boolean;
  timeoutMs?: string;
};

const modalWidth = 'min(640px, calc(100vw - 32px))';
const providerOptions: { label: string; value: AssistantModelInput['provider'] }[] = [
  { label: 'OpenAI API', value: 'openai' },
  { label: 'OpenAI 兼容 API', value: 'openai-compatible' },
  { label: 'Anthropic API', value: 'anthropic' },
  { label: 'Google API', value: 'google' },
];
const apiOptions: { label: string; value: AssistantModelInput['api'] }[] = [
  { label: 'OpenAI Responses', value: 'openai-responses' },
  { label: 'OpenAI Completions', value: 'openai-completions' },
  { label: 'Anthropic Messages', value: 'anthropic-messages' },
  { label: 'Google Generative AI', value: 'google-generative-ai' },
];
const reasoningOptions: { label: string; value: NonNullable<AssistantModelInput['reasoning']> | '' }[] = [
  { label: '使用服务端默认', value: '' },
  { label: '默认', value: 'default' },
  { label: '关闭', value: 'off' },
  { label: '极低', value: 'minimal' },
  { label: '低', value: 'low' },
  { label: '中', value: 'medium' },
  { label: '高', value: 'high' },
  { label: '极高', value: 'xhigh' },
  { label: '最大', value: 'max' },
];
const contextStrategyOptions: { label: string; value: NonNullable<AssistantModelInput['contextStrategy']> | '' }[] = [
  { label: '使用服务端默认', value: '' },
  { label: '总结压缩（保留摘要）', value: 'summary' },
  { label: '截断较早上下文（会省略历史）', value: 'truncate' },
];

function numberOrUndefined(value: unknown) {
  const text = String(value ?? '').trim();
  return text ? Number(text) : undefined;
}

function apiLabel(api: AssistantModelInput['api'] | undefined) {
  return api ? apiOptions.find(option => option.value === api)?.label ?? api : '服务端选择';
}

function advancedInput(values: ModelFormValues) {
  return {
    ...(values.contextWindow === undefined || values.contextWindow === '' ? {} : { contextWindow: numberOrUndefined(values.contextWindow) }),
    ...(values.maxOutputTokens === undefined || values.maxOutputTokens === '' ? {} : { maxOutputTokens: numberOrUndefined(values.maxOutputTokens) }),
    ...(values.reasoning ? { reasoning: values.reasoning } : {}),
    ...(values.maxSteps === undefined || values.maxSteps === '' ? {} : { maxSteps: numberOrUndefined(values.maxSteps) }),
    ...(values.timeoutMs === undefined || values.timeoutMs === '' ? {} : { timeoutMs: numberOrUndefined(values.timeoutMs) }),
    ...(values.contextStrategy ? { contextStrategy: values.contextStrategy } : {}),
    ...(values.compressionThreshold === undefined || values.compressionThreshold === '' ? {} : { compressionThreshold: numberOrUndefined(values.compressionThreshold) }),
    ...(values.maxCostUsd === undefined || values.maxCostUsd === '' ? {} : { maxCostUsd: numberOrUndefined(values.maxCostUsd) }),
  };
}

const advancedModelFields: Array<keyof ModelFormValues> = [
  'compressionThreshold',
  'contextStrategy',
  'contextWindow',
  'maxCostUsd',
  'maxOutputTokens',
  'maxSteps',
  'reasoning',
  'timeoutMs',
];

function optionalIntegerValidator(min: number, max: number, label: string) {
  return (value: unknown) => {
    const text = String(value ?? '').trim();
    if (!text) return '';
    const number = Number(text);
    return Number.isInteger(number) && number >= min && number <= max ? '' : `${label}需为 ${min.toLocaleString()} 到 ${max.toLocaleString()} 之间的整数。`;
  };
}

function optionalNumberValidator(min: number, max: number, label: string) {
  return (value: unknown) => {
    const text = String(value ?? '').trim();
    if (!text) return '';
    const number = Number(text);
    if (Number.isFinite(number) && number >= min && number <= max) return '';
    return min === Number.MIN_VALUE
      ? `${label}必须大于 0，且不超过 ${max.toLocaleString()}。`
      : `${label}需为 ${min} 到 ${max} 之间的数值。`;
  };
}

function optionalUrlValidator(value: unknown) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  try {
    new URL(text);
    return '';
  } catch {
    return '请输入完整的基础 URL，或留空使用服务商默认端点。';
  }
}

function modelInput(values: ModelFormValues, version?: number): AssistantModelInput {
  const apiKey = String(values.apiKey ?? '').trim();
  return {
    ...(apiKey ? { apiKey } : {}),
    ...advancedInput(values),
    baseUrl: String(values.baseUrl ?? '').trim() || null,
    enabled: values.enabled !== false,
    isDefault: Boolean(values.isDefault),
    modelId: String(values.modelId ?? '').trim(),
    name: String(values.name ?? '').trim(),
    provider: values.provider ?? 'openai',
    supportsImages: Boolean(values.supportsImages),
    ...(version === undefined ? {} : { version }),
  };
}

function ModelForm({
  apiKeyRequired,
  error,
  initialValues,
  pending,
  submitLabel,
  onCancel,
  onSubmit,
}: {
  apiKeyRequired: boolean;
  error: string | null;
  initialValues: ModelFormValues;
  pending: boolean;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: (values: ModelFormValues) => void;
}) {
  const [advancedOpen, setAdvancedOpen] = useState(false);

  return <Form<ModelFormValues>
    autoScrollToError
    className="administration-dialog__form administration-models__form"
    initValues={initialValues}
    onSubmit={onSubmit}
    onSubmitFail={(errors, values, event) => {
      if (advancedModelFields.some(field => Boolean(errors[field]))) setAdvancedOpen(true);
      focusFirstInvalidField(errors, values, event);
    }}
  >
    <section className="administration-models__form-section">
      <div className="administration-models__form-heading">
        <h3>连接信息</h3>
        <p>先填写成员识别名称、服务商协议、模型 ID 与密钥。服务端会按协议选择正确的请求格式。</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Form.Input disabled={pending} field="name" label="配置名称" maxLength={100} placeholder="例如：团队默认模型" rules={[{ message: '请输入配置名称。', required: true }]} />
        <Form.Select disabled={pending} field="provider" label="服务商协议" optionList={providerOptions} rules={[{ message: '请选择服务商协议。', required: true }]} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Form.Input disabled={pending} field="modelId" label="模型 ID" maxLength={200} placeholder="例如：gpt-4.1-mini" rules={[{ message: '请输入模型 ID。', required: true }]} />
        <Form.Input disabled={pending} extraText="兼容端点通常需要填写；留空时使用服务商默认端点。" field="baseUrl" label="基础 URL（可选）" maxLength={500} placeholder="https://api.example.com/v1" validator={optionalUrlValidator} />
      </div>
      <Form.Input disabled={pending} extraText={apiKeyRequired ? "新配置必须提供密钥；密钥只提交给服务端，保存后不会显示。" : "留空会保留服务端已保存的密钥；密钥不会显示或回传。"} field="apiKey" label={apiKeyRequired ? "API 密钥" : "轮换 API 密钥（可选）"} maxLength={2000} mode="password" placeholder={apiKeyRequired ? "仅服务端可见" : "留空保留已有密钥"} rules={apiKeyRequired ? [{ message: '请输入 API 密钥。', required: true }] : undefined} />
    </section>
    <section className="administration-models__form-section">
      <div className="administration-models__form-heading">
        <h3>可用性</h3>
        <p>停用后成员不能新选用此模型。设为默认会替换当前默认配置，不会删除其他配置。</p>
      </div>
      <div className="administration-models__switches">
        <Form.Switch disabled={pending} field="supportsImages" label="支持图片输入" />
        <Form.Switch disabled={pending} field="enabled" label="允许使用" />
        <Form.Switch disabled={pending} field="isDefault" label="设为默认" />
      </div>
    </section>
    <details className="administration-models__advanced" onToggle={event => setAdvancedOpen(event.currentTarget.open)} open={advancedOpen}>
      <summary>高级执行限制（可选）</summary>
      <p>留空时使用服务端安全默认值。截断会省略较早历史；摘要模式会保留摘要。</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Form.Input disabled={pending} extraText="留空使用默认值。" field="contextWindow" label="上下文窗口（tokens）" type="number" validator={optionalIntegerValidator(2_048, 2_000_000, '上下文窗口')} />
        <Form.Input disabled={pending} extraText="留空使用默认值。" field="maxOutputTokens" label="最大输出（tokens）" type="number" validator={optionalIntegerValidator(1, 200_000, '最大输出')} />
        <Form.Select disabled={pending} field="reasoning" label="推理级别" optionList={reasoningOptions} />
        <Form.Input disabled={pending} extraText="每次运行允许的最大步骤。" field="maxSteps" label="最大步骤" type="number" validator={optionalIntegerValidator(1, 100, '最大步骤')} />
        <Form.Input disabled={pending} extraText="总请求超时。" field="timeoutMs" label="超时（毫秒）" type="number" validator={optionalIntegerValidator(1_000, 600_000, '超时')} />
        <Form.Select disabled={pending} extraText="截断会明确省略较早历史。" field="contextStrategy" label="上下文策略" optionList={contextStrategyOptions} />
        <Form.Input disabled={pending} extraText="达到窗口比例时压缩。" field="compressionThreshold" label="压缩阈值" type="number" validator={optionalNumberValidator(0.1, 0.95, '压缩阈值')} />
        <Form.Input disabled={pending} extraText="留空表示不设置单次成本上限（USD）。" field="maxCostUsd" label="单次成本上限" type="number" validator={optionalNumberValidator(Number.MIN_VALUE, 10_000, '单次成本上限')} />
      </div>
    </details>
    {error ? <Banner bordered description={error} fullMode={false} title="无法保存模型配置" type="danger" /> : null}
    <div className="administration-dialog__actions">
      <Button disabled={pending} onClick={onCancel} theme="borderless">取消</Button>
      <Button htmlType="submit" loading={pending} theme="solid">{submitLabel}</Button>
    </div>
  </Form>;
}

function CreateModelDialog() {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (input: AssistantModelInput) => assistantApi.createAdminModel(session.csrfToken, input),
    onSuccess: model => {
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'admin-models'] });
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'models'] });
      setFormError(null);
      setOpen(false);
      Toast.success({ content: `已添加模型配置“${model.name}”。`, stack: true });
    },
    onError: error => setFormError(error instanceof Error ? error.message : '创建模型配置失败'),
  });

  return <>
    <Button icon={<IconPlus />} onClick={() => { setFormError(null); setOpen(true); }}>添加模型</Button>
    <Modal bodyStyle={modalBodyStyle} centered closable={!create.isPending} footer={null} maskClosable={!create.isPending} onCancel={() => { if (!create.isPending) setOpen(false); }} title="添加模型配置" visible={open} width={modalWidth}>
      <div className="administration-dialog administration-dialog--model"><p className="administration-dialog__intro">新配置需要提供密钥。保存后可手动测试连接；高级执行限制可按需展开。</p><ModelForm apiKeyRequired initialValues={{ apiKey: '', baseUrl: '', compressionThreshold: '', contextStrategy: '', contextWindow: '', enabled: true, isDefault: false, maxCostUsd: '', maxOutputTokens: '', maxSteps: '', modelId: '', name: '', provider: 'openai', reasoning: '', supportsImages: false, timeoutMs: '' }} error={formError} key={open ? 'open' : 'closed'} onCancel={() => setOpen(false)} onSubmit={values => { setFormError(null); create.mutate(modelInput(values)); }} pending={create.isPending} submitLabel="添加模型" /></div>
    </Modal>
  </>;
}

function EditModelDialog({ model }: { model: AssistantModelAdminView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const update = useMutation({
    mutationFn: (input: AssistantModelInput) => assistantApi.updateAdminModel(model.id, session.csrfToken, input),
    onSuccess: updated => {
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'admin-models'] });
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'models'] });
      setFormError(null);
      setOpen(false);
      Toast.success({ content: `已更新模型配置“${updated.name}”。`, stack: true });
    },
    onError: error => setFormError(error instanceof Error ? error.message : '更新模型配置失败'),
  });

  return <>
    <Button icon={<IconEditStroked />} onClick={() => { setFormError(null); setOpen(true); }} size="small" theme="outline">编辑</Button>
    <Modal bodyStyle={modalBodyStyle} centered closable={!update.isPending} footer={null} maskClosable={!update.isPending} onCancel={() => { if (!update.isPending) setOpen(false); }} title={`编辑 ${model.name}`} visible={open} width={modalWidth}>
      <div className="administration-dialog administration-dialog--model"><p className="administration-dialog__intro">已保存的密钥不会显示；留空即可继续使用当前密钥。服务端会再次校验协议与服务商是否匹配。</p><ModelForm apiKeyRequired={false} initialValues={{ apiKey: '', baseUrl: model.baseUrl ?? '', compressionThreshold: String(model.compressionThreshold), contextStrategy: model.contextStrategy, contextWindow: String(model.contextWindow), enabled: model.enabled, isDefault: model.isDefault, maxCostUsd: model.maxCostUsd === null ? '' : String(model.maxCostUsd), maxOutputTokens: String(model.maxOutputTokens), maxSteps: String(model.maxSteps), modelId: model.modelId, name: model.name, provider: model.provider, reasoning: model.reasoning, supportsImages: model.supportsImages, timeoutMs: String(model.timeoutMs) }} error={formError} key={`${model.id}:${model.version}:${open ? 'open' : 'closed'}`} onCancel={() => setOpen(false)} onSubmit={values => { setFormError(null); update.mutate(modelInput(values, model.version)); }} pending={update.isPending} submitLabel="保存更改" /></div>
    </Modal>
  </>;
}

function ModelStatus({ model }: { model: AssistantModelAdminView }) {
  return <div className="flex flex-wrap gap-1">
    <Tag color={model.enabled ? 'green' : 'grey'} size="small" type={model.enabled ? 'light' : 'ghost'}>{model.enabled ? '已启用' : '已停用'}</Tag>
    {model.isDefault ? <Tag color="blue" size="small" type="light">默认</Tag> : null}
    {model.supportsImages ? <Tag color="violet" size="small" type="light">图片输入</Tag> : null}
    <Tag color={model.hasApiKey ? 'green' : 'red'} size="small" type={model.hasApiKey ? 'light' : 'ghost'}>{model.hasApiKey ? '密钥已保存' : '缺少密钥'}</Tag>
    <Tag color="grey" size="small" type="ghost">{apiLabel(model.api)}</Tag>
  </div>;
}

function ModelCheck({ model }: { model: AssistantModelAdminView }) {
  const { session } = useWorkspace();
  const [result, setResult] = useState<AssistantModelCheckView | null>(null);
  const check = useMutation({
    mutationFn: () => assistantApi.checkAdminModel(model.id, session.csrfToken),
    onSuccess: response => setResult(response),
  });
  return <div className="administration-models__check">
    <Button disabled={!model.hasApiKey} loading={check.isPending} onClick={() => check.mutate()} size="small" theme="outline">测试连接</Button>
    {!model.hasApiKey ? <span>需先保存密钥</span> : null}
    {check.isError ? <Banner bordered description={check.error instanceof Error ? check.error.message : '模型连接测试失败'} fullMode={false} title="测试未完成" type="danger" /> : null}
    {result ? <div className="administration-models__check-result"><Tag color={result.ok ? 'green' : 'red'} size="small" type="light">{result.ok ? '连接正常' : '连接失败'}</Tag><span>{result.message}</span><span>{result.provider} · {result.modelId} · {result.latencyMs} ms</span></div> : null}
  </div>;
}

export function AssistantModelSettings() {
  const modelsQuery = useQuery({
    queryKey: ['assistant', 'admin-models'],
    queryFn: assistantApi.adminModels,
  });
  const columns = useMemo<ColumnProps<AssistantModelAdminView>[]>(() => [
    {
      dataIndex: 'name',
      render: (_value: unknown, model: AssistantModelAdminView) => <div className="flex flex-col"><span className="font-medium">{model.name}</span><span className="text-xs text-muted-foreground">{model.modelId}</span></div>,
      title: '模型',
      width: 220,
    },
    {
      dataIndex: 'provider',
      render: (provider: AssistantModelAdminView['provider'], model: AssistantModelAdminView) => <div className="flex flex-col"><span>{providerOptions.find(option => option.value === provider)?.label ?? provider}</span><span className="text-xs text-muted-foreground break-all">{model.baseUrl ?? '使用服务商默认端点'}</span></div>,
      title: '协议与端点',
      width: 280,
    },
    {
      dataIndex: 'contextWindow',
      render: (_value: unknown, model: AssistantModelAdminView) => <div className="flex flex-col"><span>{model.contextWindow.toLocaleString()} 上下文 · 最多 {model.maxOutputTokens.toLocaleString()} 输出</span><span className="text-xs text-muted-foreground">{model.contextStrategy === 'truncate' ? '会省略较早历史' : '保留摘要'} · 最多 {model.maxSteps} 步 · {model.timeoutMs.toLocaleString()} ms{model.maxCostUsd === null ? '' : ` · 单次最多 $${model.maxCostUsd}`}</span></div>,
      title: '运行限制',
      width: 310,
    },
    { dataIndex: 'enabled', render: (_value: unknown, model: AssistantModelAdminView) => <ModelStatus model={model} />, title: '状态', width: 220 },
    { align: 'right', fixed: 'right', render: (_value: unknown, model: AssistantModelAdminView) => <div className="administration-models__row-actions"><ModelCheck key={model.version} model={model} /><EditModelDialog model={model} /></div>, title: '操作', width: 240 },
  ], []);

  if (modelsQuery.isPending) return <LoadingPanel rows={3} />;
  if (modelsQuery.isError) return <ErrorPanel error={modelsQuery.error} onRetry={() => void modelsQuery.refetch()} title="无法加载模型配置" />;

  const models = modelsQuery.data;
  const usableModels = models.filter(model => model.enabled && model.hasApiKey);
  return <section aria-labelledby="assistant-models-title" className="administration-surface administration-models">
    <header className="administration-surface__header">
      <div className="administration-surface__heading">
        <h2 id="assistant-models-title">助手模型</h2>
        <p>每个租户可配置多个模型。停用会立即从助手的可选模型中移除，已有会话仍保留审计记录。</p>
      </div>
      <div className="administration-surface__header-actions">
        <Tag color={usableModels.length > 0 ? 'green' : 'orange'} type="light">{models.length === 0 ? '等待配置' : `${usableModels.length} 个可用`}</Tag>
        <CreateModelDialog />
      </div>
    </header>
    {models.length === 0 ? <div className="administration-surface__empty"><strong>尚未配置模型</strong><p>使用右上角的「添加模型」创建并启用带密钥的配置，成员才能开始助手会话。</p></div> : <>
      {usableModels.length === 0 ? <Banner bordered description="当前没有同时启用且已保存密钥的模型，成员无法发起新的助手会话。" fullMode={false} title="助手暂无可用模型" type="warning" /> : null}
      <div className="administration-models__table hidden md:block"><Table columns={columns} dataSource={models} pagination={false} rowKey="id" scroll={{ x: 1270, y: "var(--yfp-table-body-max-height)" }} /></div>
      <div className="administration-models__mobile-list grid gap-3 md:hidden">{models.map(model => <article className="administration-models__mobile-item" key={model.id}>
        <div className="administration-models__mobile-heading"><div><h3>{model.name}</h3><p>{model.modelId}</p></div><EditModelDialog model={model} /></div>
        <dl className="administration-models__mobile-details"><div><dt>协议</dt><dd>{providerOptions.find(option => option.value === model.provider)?.label ?? model.provider}</dd></div><div><dt>端点</dt><dd>{model.baseUrl ?? '使用服务商默认端点'}</dd></div><div><dt>请求协议</dt><dd>{apiLabel(model.api)}</dd></div><div><dt>上下文窗口</dt><dd>{model.contextWindow.toLocaleString()} tokens</dd></div></dl>
        <ModelStatus model={model} />
        <ModelCheck key={model.version} model={model} />
      </article>)}</div>
    </>}
  </section>;
}
