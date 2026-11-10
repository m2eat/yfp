import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { IconChevronDown, IconDeleteStroked, IconEditStroked, IconPlus, IconRefresh, IconSearch } from '@douyinfe/semi-icons';
import { Banner, Button, Form, Input, Modal, Popconfirm, Table, Tag, Toast, Tooltip } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table/interface';
import type {
  AssistantModelAdminView, AssistantModelCheckView, AssistantModelInput, AssistantProviderInput, AssistantProviderView,
  DiscoveredModelView, ModelCatalogProviderView,
} from '@yfp/contracts';
import { assistantApi } from '@/lib/assistant-api';
import { focusFirstInvalidField, modalBodyStyle } from '@/lib/form';
import { useWorkspace } from '@/components/workspace';
import { ModelIcon, ProviderIcon } from '@/components/model-icon';
import { ErrorPanel, LoadingPanel } from '@/components/states';
import "@/components/assistant-model-settings.css";

type ModelFormValues = {
  compressionThreshold?: string;
  contextStrategy?: AssistantModelInput['contextStrategy'] | '';
  contextWindow?: string;
  enabled?: boolean;
  isDefault?: boolean;
  maxCostUsd?: string;
  maxInputTokens?: string;
  maxOutputTokens?: string;
  maxSteps?: string;
  mode?: string;
  modelId?: string;
  name?: string;
  reasoning?: AssistantModelInput['reasoning'] | '';
  supportsImages?: boolean;
  timeoutMs?: string;
};

const modalWidth = 'min(640px, calc(100vw - 32px))';
const providerOptions: { label: string; value: AssistantProviderInput['kind'] }[] = [
  { label: 'OpenAI API', value: 'openai' },
  { label: 'OpenAI 兼容 API', value: 'openai-compatible' },
  { label: 'Anthropic API', value: 'anthropic' },
  { label: 'Google API', value: 'google' },
];
const apiOptions: { label: string; value: AssistantModelAdminView['api'] }[] = [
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
  { label: '供应商原生压缩（失败时退回总结压缩）', value: 'native' },
];

function numberOrUndefined(value: unknown) {
  const text = String(value ?? '').trim();
  return text ? Number(text) : undefined;
}

const tokenUnits: Record<string, number> = { '': 1, k: 1_000, m: 1_000_000 };

/** A token count typed as `128K`, `1M`, `1.5m`, `1,000,000` or `400000`; undefined when blank, NaN when unreadable. */
function parseTokens(value: unknown): number | undefined {
  const text = String(value ?? '').replace(/[,_\s]/g, '').toLowerCase();
  if (!text) return undefined;
  const match = /^(\d+(?:\.\d+)?)([km]?)$/.exec(text);
  return match ? Math.round(Number(match[1]) * tokenUnits[match[2]!]!) : Number.NaN;
}

/** A token count in the shortest exact form: `1M`, `384K`, or the plain number. */
function tokenText(value: number | null): string {
  if (value === null) return '';
  if (value % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (value % 1_000 === 0) return `${value / 1_000}K`;
  return String(value);
}

/** Under a token field: the exact count it reads as, then what the field is for. */
function tokenHint(value: unknown, help?: string): string | undefined {
  const tokens = parseTokens(value);
  const exact = tokens !== undefined && Number.isFinite(tokens) && String(value).trim() !== String(tokens) ? `= ${tokens.toLocaleString()} tokens` : '';
  return [exact, help].filter(Boolean).join('；') || undefined;
}

const durationUnits: Record<string, number> = { ms: 1, '毫秒': 1, '': 1_000, s: 1_000, '秒': 1_000, m: 60_000, min: 60_000, '分': 60_000, '分钟': 60_000 };

/** A timeout typed as `90s`, `2m`, `1.5分钟`, `500ms` or `120` (seconds), in milliseconds; undefined when blank, NaN when unreadable. */
function parseDuration(value: unknown): number | undefined {
  const text = String(value ?? '').replace(/[,_\s]/g, '').toLowerCase();
  if (!text) return undefined;
  const match = /^(\d+(?:\.\d+)?)(ms|毫秒|s|秒|min|m|分钟|分)?$/.exec(text);
  return match ? Math.round(Number(match[1]) * durationUnits[match[2] ?? '']!) : Number.NaN;
}

/** Milliseconds in the shortest exact form: `2m`, `90s`, or `1500ms`. */
function durationText(ms: number): string {
  if (ms % 60_000 === 0) return `${ms / 60_000}m`;
  if (ms % 1_000 === 0) return `${ms / 1_000}s`;
  return `${ms}ms`;
}

/** Milliseconds read aloud: `2 分钟`, `1 分 30 秒`, `45 秒`. */
function durationWords(ms: number): string {
  const seconds = ms / 1_000;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round((seconds - minutes * 60) * 1_000) / 1_000;
  return [minutes ? `${minutes} 分${rest ? '' : '钟'}` : '', rest ? `${rest} 秒` : ''].filter(Boolean).join(' ') || '0 秒';
}

function durationHint(value: unknown, help: string): string {
  const ms = parseDuration(value);
  return [ms !== undefined && Number.isFinite(ms) && ms > 0 ? `= ${durationWords(ms)}` : '', help].filter(Boolean).join('；');
}

function optionalDurationValidator(min: number, max: number, label: string) {
  return (value: unknown) => {
    const ms = parseDuration(value);
    if (ms === undefined) return '';
    return Number.isFinite(ms) && ms >= min && ms <= max ? '' : `${label}需在 ${durationWords(min)} 到 ${durationWords(max)} 之间，可写作 90s、2m；不写单位按秒计。`;
  };
}

function optionalTokensValidator(min: number, max: number, label: string) {
  return (value: unknown) => {
    const tokens = parseTokens(value);
    if (tokens === undefined) return '';
    return Number.isFinite(tokens) && tokens >= min && tokens <= max ? '' : `${label}需在 ${tokenText(min)} 到 ${tokenText(max)} 之间，可写作 128K、1M 或 400000。`;
  };
}

function apiLabel(api: AssistantModelAdminView['api'] | undefined) {
  return api ? apiOptions.find(option => option.value === api)?.label ?? api : '服务端选择';
}

function advancedInput(values: ModelFormValues) {
  return {
    ...(values.contextWindow === undefined || values.contextWindow === '' ? {} : { contextWindow: parseTokens(values.contextWindow) }),
    ...(values.maxOutputTokens === undefined || values.maxOutputTokens === '' ? {} : { maxOutputTokens: parseTokens(values.maxOutputTokens) }),
    ...(values.maxInputTokens === undefined ? {} : { maxInputTokens: parseTokens(values.maxInputTokens) ?? null }),
    ...(values.mode === undefined ? {} : { mode: values.mode || null }),
    ...(values.reasoning ? { reasoning: values.reasoning } : {}),
    ...(values.maxSteps === undefined || values.maxSteps === '' ? {} : { maxSteps: numberOrUndefined(values.maxSteps) }),
    ...(values.timeoutMs === undefined || values.timeoutMs === '' ? {} : { timeoutMs: parseDuration(values.timeoutMs) }),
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
  'maxInputTokens',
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


function modelInput(values: ModelFormValues, version: number): AssistantModelInput {
  return {
    ...advancedInput(values),
    enabled: values.enabled !== false,
    isDefault: Boolean(values.isDefault),
    modelId: String(values.modelId ?? '').trim(),
    name: String(values.name ?? '').trim(),
    supportsImages: Boolean(values.supportsImages),
    version,
  };
}

const providersQueryKey = ['assistant', 'admin-providers'] as const;

function useInvalidateModels() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: providersQueryKey });
    void queryClient.invalidateQueries({ queryKey: ['assistant', 'models'] });
  };
}

function errorText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function kindLabel(kind: AssistantProviderInput['kind']) {
  return providerOptions.find(option => option.value === kind)?.label ?? kind;
}

const modeLabels: Record<string, string> = {
  fast: '快速（fast）',
  priority: '优先（priority）',
  flex: '弹性（flex，更便宜、更慢）',
  pro: '专业（pro）',
  ultrafast: '极速（ultrafast）',
};

function price(input: number | null, output: number | null) {
  return input === null ? '' : `$${input} / $${output ?? '—'}`;
}

/** Mirrors the server: output keeps at most a quarter of the window, then the threshold applies to the input budget. */
function compressionAt(values: ModelFormValues) {
  const contextWindow = parseTokens(values.contextWindow) || 0;
  const maxOutput = parseTokens(values.maxOutputTokens) || 0;
  const maxInput = parseTokens(values.maxInputTokens) || Number.POSITIVE_INFINITY;
  const threshold = Number(values.compressionThreshold) || 0.75;
  const inputLimit = Math.min(maxInput, contextWindow - Math.min(maxOutput, Math.floor(contextWindow / 4)));
  return Math.max(1, Math.floor(inputLimit * threshold));
}

function ModelForm({ error, initialValues, model, pending, onCancel, onSubmit }: {
  error: string | null;
  initialValues: ModelFormValues;
  model: AssistantModelAdminView;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (values: ModelFormValues) => void;
}) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [live, setLive] = useState(initialValues);
  const levels = model.reasoningLevels;
  const nativeCompaction = model.api === 'openai-responses' || model.api === 'anthropic-messages';
  const reasoningChoices = reasoningOptions.filter(option => option.value === 'default' || (option.value !== '' && (!levels || levels.includes(option.value))));
  const modeChoices = [
    { label: `标准${model.costInputPerMtok === null ? '' : `（${price(model.costInputPerMtok, model.costOutputPerMtok)}）`}`, value: '' },
    ...model.modes.map(mode => ({ label: `${modeLabels[mode.name] ?? mode.name}${mode.costInputPerMtok === null ? '' : `（${price(mode.costInputPerMtok, mode.costOutputPerMtok)}）`}`, value: mode.name })),
  ];
  return <Form<ModelFormValues>
    autoScrollToError
    className="administration-dialog__form administration-models__form"
    initValues={initialValues}
    onSubmit={onSubmit}
    onSubmitFail={(errors, values, event) => {
      if (advancedModelFields.some(field => Boolean(errors[field]))) setAdvancedOpen(true);
      focusFirstInvalidField(errors, values, event);
    }}
    onValueChange={values => setLive(values)}
  >
    <section className="administration-models__form-section">
      <div className="grid gap-4 sm:grid-cols-2">
        <Form.Input disabled={pending} field="name" label="显示名称" maxLength={120} rules={[{ message: '请输入显示名称。', required: true }]} />
        <Form.Input disabled={pending} field="modelId" label="模型 ID" maxLength={200} rules={[{ message: '请输入模型 ID。', required: true }]} />
      </div>
      <div className="administration-models__switches">
        <Form.Switch disabled={pending} field="supportsImages" label="支持图片输入" />
        <Form.Switch disabled={pending} field="enabled" label="允许使用" />
        <Form.Switch disabled={pending} field="isDefault" label="设为默认" />
      </div>
    </section>
    <section className="administration-models__form-section">
      <div className="administration-models__form-heading">
        <h3>思考与速度</h3>
        <p>{levels ? '只列出模型支持的思考等级。' : '目录未注明支持的等级，保存时由服务端校验。'}{model.modes.length > 0 ? ' 快速模式按目录价格计费，费用上限会相应收紧。' : ''}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Form.Select disabled={pending} extraText="「默认」不发送思考参数，由模型自行决定。" field="reasoning" label="思考等级" optionList={reasoningChoices} style={{ width: '100%' }} />
        <Form.Select disabled={pending || model.modes.length === 0} extraText={model.modes.length === 0 ? '该模型在目录中没有可选的速度模式。' : '价格为每百万 tokens 输入 / 输出。'} field="mode" label="速度模式" optionList={modeChoices} style={{ width: '100%' }} />
      </div>
    </section>
    <section className="administration-models__form-section">
      <div className="administration-models__form-heading">
        <h3>上下文与压缩</h3>
        <p>当前设置约在 <strong>{formatTokens(compressionAt(live))}</strong> tokens 时压缩较早的对话。输出最多占用窗口的四分之一用于预留。token 数可写作 128K、1M 或 400000。</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Form.Input disabled={pending} extraText={tokenHint(live.contextWindow)} field="contextWindow" label="上下文窗口" placeholder="如 128K、1M" suffix="tokens" validator={optionalTokensValidator(2_048, 2_000_000, '上下文窗口')} />
        <Form.Input disabled={pending} extraText={tokenHint(live.maxInputTokens, '供应商限制输入时填写；留空表示不单独限制。')} field="maxInputTokens" label="最大输入" placeholder="不限制" suffix="tokens" validator={optionalTokensValidator(1_024, 2_000_000, '最大输入')} />
        <Form.Input disabled={pending} extraText={tokenHint(live.maxOutputTokens, '单次回复的上限，不足时自动按剩余上下文收紧。')} field="maxOutputTokens" label="最大输出" placeholder="如 32K" suffix="tokens" validator={optionalTokensValidator(1, 2_000_000, '最大输出')} />
        <Form.Input disabled={pending} extraText="占输入预算的比例，0.1–0.95。" field="compressionThreshold" label="压缩阈值" type="number" validator={optionalNumberValidator(0.1, 0.95, '压缩阈值')} />
        <Form.Select disabled={pending} extraText={nativeCompaction ? '原生压缩由模型供应商生成加密的上下文，只在同一模型上复用。' : undefined} field="contextStrategy" label="压缩方式" optionList={contextStrategyOptions.filter(option => option.value !== '' && (option.value !== 'native' || nativeCompaction))} style={{ width: '100%' }} />
      </div>
    </section>
    <details className="administration-models__advanced" onToggle={event => setAdvancedOpen(event.currentTarget.open)} open={advancedOpen}>
      <summary>运行限制</summary>
      <div className="grid gap-4 sm:grid-cols-2">
        <Form.Input disabled={pending} extraText="每次运行允许的最大步骤。" field="maxSteps" label="最大步骤" type="number" validator={optionalIntegerValidator(1, 100, '最大步骤')} />
        <Form.Input disabled={pending} extraText={durationHint(live.timeoutMs, '总请求超时，可写作 90s、2m；不写单位按秒计。')} field="timeoutMs" label="超时" placeholder="如 2m" validator={optionalDurationValidator(1_000, 600_000, '超时')} />
        <Form.Input disabled={pending} extraText="留空表示不设上限（USD）；每次请求的输出会限制在剩余预算内。" field="maxCostUsd" label="单次运行费用上限" type="number" validator={optionalNumberValidator(Number.MIN_VALUE, 10_000, '单次成本上限')} />
      </div>
    </details>
    {error ? <Banner bordered description={error} fullMode={false} title="无法保存模型配置" type="danger" /> : null}
    <div className="administration-dialog__actions">
      <Button disabled={pending} onClick={onCancel} theme="borderless">取消</Button>
      <Button htmlType="submit" loading={pending} theme="solid">保存更改</Button>
    </div>
  </Form>;
}

function EditModelDialog({ model }: { model: AssistantModelAdminView }) {
  const { session } = useWorkspace();
  const invalidate = useInvalidateModels();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const update = useMutation({
    mutationFn: (input: AssistantModelInput) => assistantApi.updateAdminModel(model.id, session.csrfToken, input),
    onSuccess: updated => {
      invalidate();
      setOpen(false);
      Toast.success({ content: `已更新模型“${updated.name}”。`, stack: true });
    },
    onError: error => setFormError(errorText(error, '更新模型配置失败')),
  });
  const sync = useMutation({
    mutationFn: () => assistantApi.syncModelCatalog(model.id, session.csrfToken),
    onSuccess: updated => {
      invalidate();
      setFormError(null);
      Toast.success({ content: `已按 models.dev 更新“${updated.name}”的参数。`, stack: true });
    },
    onError: error => setFormError(errorText(error, '同步参数失败')),
  });
  return <>
    <Button icon={<IconEditStroked />} onClick={() => { setFormError(null); setOpen(true); }} size="small" theme="borderless">参数</Button>
    <Modal bodyStyle={modalBodyStyle} centered closable={!update.isPending} footer={null} maskClosable={!update.isPending} onCancel={() => { if (!update.isPending) setOpen(false); }} title={`${model.name} · 参数`} visible={open} width={modalWidth}>
      <div className="administration-dialog administration-dialog--model">
        <div className="administration-models__catalog-sync">
          <span>{model.catalogModelId ? `参数来自 models.dev：${model.catalogModelId}` : '未匹配 models.dev 目录，参数为默认值'}</span>
          <Button icon={<IconRefresh />} loading={sync.isPending} onClick={() => sync.mutate()} size="small" theme="borderless">从目录同步参数</Button>
        </div>
        <ModelForm model={model} initialValues={{ compressionThreshold: String(model.compressionThreshold), contextStrategy: model.contextStrategy, contextWindow: tokenText(model.contextWindow), enabled: model.enabled, isDefault: model.isDefault, maxCostUsd: model.maxCostUsd === null ? '' : String(model.maxCostUsd), maxInputTokens: tokenText(model.maxInputTokens), maxOutputTokens: tokenText(model.maxOutputTokens), maxSteps: String(model.maxSteps), mode: model.mode ?? '', modelId: model.modelId, name: model.name, reasoning: model.reasoning, supportsImages: model.supportsImages, timeoutMs: durationText(model.timeoutMs) }} error={formError} key={`${model.id}:${model.version}:${open}`} onCancel={() => setOpen(false)} onSubmit={values => { setFormError(null); update.mutate(modelInput(values, model.version)); }} pending={update.isPending} />
      </div>
    </Modal>
  </>;
}

function DeleteModelButton({ model }: { model: AssistantModelAdminView }) {
  const { session } = useWorkspace();
  const invalidate = useInvalidateModels();
  const remove = useMutation({
    mutationFn: () => assistantApi.deleteModel(model.id, session.csrfToken),
    onSuccess: () => {
      invalidate();
      Toast.success({ content: `已删除模型“${model.name}”。`, stack: true });
    },
    onError: error => Toast.error({ content: errorText(error, '删除模型失败'), stack: true }),
  });
  return <Popconfirm
    content={model.isDefault ? '它是默认模型，删除后默认模型会改为另一个已启用模型。使用它的会话将改用默认模型。' : '使用它的会话将改用默认模型，历史运行记录保留。'}
    okButtonProps={{ type: 'danger' }}
    okText="删除"
    onConfirm={() => remove.mutate()}
    title={`删除“${model.name}”？`}
  >
    <Button aria-label={`删除 ${model.name}`} icon={<IconDeleteStroked />} loading={remove.isPending} size="small" theme="borderless" type="danger" />
  </Popconfirm>;
}

function DeleteProviderButton({ provider }: { provider: AssistantProviderView }) {
  const { session } = useWorkspace();
  const invalidate = useInvalidateModels();
  const remove = useMutation({
    mutationFn: () => assistantApi.deleteProvider(provider.id, session.csrfToken),
    onSuccess: () => {
      invalidate();
      Toast.success({ content: `已删除供应商“${provider.name}”。`, stack: true });
    },
    onError: error => Toast.error({ content: errorText(error, '删除供应商失败'), stack: true }),
  });
  return <Popconfirm
    content={provider.models.length > 0 ? `将一并删除它的 ${provider.models.length} 个模型和保存的密钥。使用这些模型的会话将改用默认模型。` : '将删除保存的密钥。'}
    okButtonProps={{ type: 'danger' }}
    okText="删除"
    onConfirm={() => remove.mutate()}
    title={`删除供应商“${provider.name}”？`}
  >
    <Button icon={<IconDeleteStroked />} loading={remove.isPending} size="small" theme="borderless" type="danger">删除</Button>
  </Popconfirm>;
}

function ModelCheck({ model }: { model: AssistantModelAdminView }) {
  const { session } = useWorkspace();
  const [result, setResult] = useState<AssistantModelCheckView | null>(null);
  const check = useMutation({
    mutationFn: () => assistantApi.checkAdminModel(model.id, session.csrfToken),
    onSuccess: response => setResult(response),
  });
  const failed = check.isError || (result !== null && !result.ok);
  const detail = check.isError ? errorText(check.error, '测试未完成') : result?.message ?? '';
  return <span className="administration-models__check">
    <Button loading={check.isPending} onClick={() => check.mutate()} size="small" theme="borderless">测试</Button>
    {result || check.isError
      ? <Tooltip content={failed ? detail : `${result!.provider} · ${result!.modelId}`}>
        <span className={`administration-models__check-result${failed ? ' is-failed' : ''}`}>{failed ? '失败' : `${result!.latencyMs} ms`}</span>
      </Tooltip>
      : null}
  </span>;
}

function ProviderForm({ catalog, error, initialValues, kindLocked, keyRequired, pending, submitLabel, onCancel, onSubmit }: {
  catalog: ModelCatalogProviderView[] | null;
  error: string | null;
  initialValues: ProviderFormValues;
  kindLocked: boolean;
  keyRequired: boolean;
  pending: boolean;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: (values: ProviderFormValues) => void;
}) {
  const [formApi, setFormApi] = useState<{ setValue: (field: keyof ProviderFormValues, value: unknown) => void } | null>(null);
  const catalogOptions = useMemo(() => [
    { label: '自定义（OpenAI 兼容接口）', value: '' },
    ...(catalog ?? []).map(entry => ({ label: `${entry.name}（${entry.modelCount} 个模型）`, value: entry.id })),
  ], [catalog]);
  return <Form<ProviderFormValues>
    className="administration-dialog__form"
    getFormApi={api => setFormApi(api as never)}
    initValues={initialValues}
    onSubmit={onSubmit}
    onSubmitFail={focusFirstInvalidField}
  >
    {catalog ? <Form.Select
      disabled={pending}
      extraText="从 models.dev 目录选择后会自动填入名称、接口协议与基础地址。"
      field="catalogId"
      filter
      label="模型目录"
      onChange={value => {
        const entry = catalog.find(candidate => candidate.id === value);
        if (!entry || !formApi) return;
        formApi.setValue('name', entry.name);
        formApi.setValue('kind', entry.kind);
        formApi.setValue('baseUrl', entry.baseUrl ?? '');
      }}
      optionList={catalogOptions}
      style={{ width: '100%' }}
    /> : null}
    <div className="grid gap-4 sm:grid-cols-2">
      <Form.Input disabled={pending} field="name" label="供应商名称" maxLength={80} rules={[{ message: '请输入供应商名称。', required: true }]} />
      <Form.Select disabled={pending || kindLocked} extraText={kindLocked ? '已有模型，不能更改协议。' : undefined} field="kind" label="接口协议" optionList={providerOptions} rules={[{ message: '请选择接口协议。', required: true }]} style={{ width: '100%' }} />
    </div>
    <Form.Input disabled={pending} extraText="OpenAI 兼容接口必须填写，内网服务可用 http 与端口；官方 OpenAI、Anthropic、Google 可留空使用默认端点。" field="baseUrl" label="基础地址" maxLength={500} placeholder="https://api.example.com/v1 或 http://10.0.0.8:8000/v1" />
    <Form.Input disabled={pending} extraText={keyRequired ? '密钥只保存在服务端，保存后不再显示。' : '留空保留已保存的密钥。'} field="apiKey" label={keyRequired ? 'API 密钥' : '轮换 API 密钥（可选）'} maxLength={4000} mode="password" rules={keyRequired ? [{ message: '请输入 API 密钥。', required: true }] : undefined} />
    {error ? <Banner bordered description={error} fullMode={false} title="无法保存供应商" type="danger" /> : null}
    <div className="administration-dialog__actions">
      <Button disabled={pending} onClick={onCancel} theme="borderless">取消</Button>
      <Button htmlType="submit" loading={pending} theme="solid">{submitLabel}</Button>
    </div>
  </Form>;
}

type ProviderFormValues = { catalogId?: string; name?: string; kind?: AssistantProviderInput['kind']; baseUrl?: string; apiKey?: string };

function providerInput(values: ProviderFormValues, version?: number): AssistantProviderInput {
  const apiKey = String(values.apiKey ?? '').trim();
  return {
    name: String(values.name ?? '').trim(),
    kind: values.kind ?? 'openai-compatible',
    catalogId: values.catalogId || null,
    baseUrl: String(values.baseUrl ?? '').trim() || null,
    ...(apiKey ? { apiKey } : {}),
    ...(version === undefined ? {} : { version }),
  };
}

function AddProviderDialog({ onCreated }: { onCreated: (provider: AssistantProviderView) => void }) {
  const { session } = useWorkspace();
  const invalidate = useInvalidateModels();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const catalogQuery = useQuery({ queryKey: ['assistant', 'model-catalog'], queryFn: assistantApi.catalogProviders, enabled: open, staleTime: 60 * 60_000 });
  const create = useMutation({
    mutationFn: (input: AssistantProviderInput) => assistantApi.createProvider(session.csrfToken, input),
    onSuccess: provider => {
      invalidate();
      setOpen(false);
      onCreated(provider);
    },
    onError: error => setFormError(errorText(error, '添加供应商失败')),
  });
  return <>
    <Button icon={<IconPlus />} onClick={() => { setFormError(null); setOpen(true); }} theme="solid">添加供应商</Button>
    <Modal bodyStyle={modalBodyStyle} centered closable={!create.isPending} footer={null} maskClosable={!create.isPending} onCancel={() => { if (!create.isPending) setOpen(false); }} title="添加模型供应商" visible={open} width={modalWidth}>
      <div className="administration-dialog">
        {catalogQuery.isError ? <Banner bordered description={<span>暂时无法读取 models.dev 目录，可手动填写 OpenAI 兼容供应商，或 <Button onClick={() => void catalogQuery.refetch()} size="small" theme="borderless">重试</Button></span>} fullMode={false} type="warning" /> : null}
        {catalogQuery.isPending ? <LoadingPanel rows={2} /> : <ProviderForm catalog={catalogQuery.data ?? null} error={formError} initialValues={{ catalogId: '', kind: 'openai-compatible', name: '', baseUrl: '', apiKey: '' }} key={open ? 'open' : 'closed'} keyRequired kindLocked={false} onCancel={() => setOpen(false)} onSubmit={values => { setFormError(null); create.mutate(providerInput(values)); }} pending={create.isPending} submitLabel="添加并同步模型" />}
      </div>
    </Modal>
  </>;
}

function EditProviderDialog({ provider }: { provider: AssistantProviderView }) {
  const { session } = useWorkspace();
  const invalidate = useInvalidateModels();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const update = useMutation({
    mutationFn: (input: AssistantProviderInput) => assistantApi.updateProvider(provider.id, session.csrfToken, input),
    onSuccess: updated => {
      invalidate();
      setOpen(false);
      Toast.success({ content: `已更新供应商“${updated.name}”。`, stack: true });
    },
    onError: error => setFormError(errorText(error, '更新供应商失败')),
  });
  return <>
    <Button icon={<IconEditStroked />} onClick={() => { setFormError(null); setOpen(true); }} size="small" theme="borderless">编辑</Button>
    <Modal bodyStyle={modalBodyStyle} centered closable={!update.isPending} footer={null} maskClosable={!update.isPending} onCancel={() => { if (!update.isPending) setOpen(false); }} title={`编辑 ${provider.name}`} visible={open} width={modalWidth}>
      <div className="administration-dialog"><ProviderForm catalog={null} error={formError} initialValues={{ catalogId: provider.catalogId ?? '', kind: provider.kind, name: provider.name, baseUrl: provider.baseUrl ?? '', apiKey: '' }} key={`${provider.id}:${provider.version}:${open}`} keyRequired={false} kindLocked={provider.models.length > 0} onCancel={() => setOpen(false)} onSubmit={values => { setFormError(null); update.mutate(providerInput({ ...values, catalogId: provider.catalogId ?? '' }, provider.version)); }} pending={update.isPending} submitLabel="保存更改" /></div>
    </Modal>
  </>;
}

function formatTokens(value: number) {
  return value >= 1_000_000 ? `${(value / 1_000_000).toFixed(value % 1_000_000 ? 1 : 0)}M` : value >= 1_000 ? `${Math.round(value / 1_000)}K` : String(value);
}

/** What models.dev knows about a model, in one line. */
function catalogSummary(model: DiscoveredModelView): string {
  if (!model.catalogModelId) return `未匹配 models.dev，将使用默认参数（上下文 ${formatTokens(model.contextWindow)} / 输出 ${formatTokens(model.maxOutputTokens)}），添加后可调整`;
  return [
    `已匹配 models.dev：${model.catalogModelId}`, `上下文 ${formatTokens(model.contextWindow)} / 输出 ${formatTokens(model.maxOutputTokens)}`,
    ...(model.supportsImages ? ['图片'] : []), ...(model.reasoning ? ['推理'] : []), ...(model.toolCall === false ? ['不支持工具调用'] : []),
  ].join(' · ');
}

/**
 * A model id typed by hand, for providers that cannot list their models: parameters are matched from models.dev as you
 * type, and similar catalog models can be picked instead.
 */
function ManualModelInput({ providerId, onAdd }: { providerId: string; onAdd: (model: DiscoveredModelView) => void }) {
  const { session } = useWorkspace();
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(draft.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [draft]);
  const lookup = useQuery({
    queryKey: ['assistant', 'model-lookup', providerId, query],
    queryFn: () => assistantApi.lookupModel(providerId, session.csrfToken, query),
    enabled: query.length > 0,
    staleTime: 60_000,
  });
  const current = lookup.data && query === draft.trim() ? lookup.data : null;
  const add = () => {
    if (!current || current.model.added) return;
    onAdd(current.model);
    setDraft('');
  };
  return <section aria-label="手动添加模型" className="administration-models__manual">
    <div className="administration-models__manual-row">
      <Input onChange={setDraft} onEnterPress={add} placeholder="手动输入供应商使用的模型 ID，如 gpt-5.5" showClear value={draft} />
      <Button disabled={!current || current.model.added} icon={<IconPlus />} loading={lookup.isFetching} onClick={add} theme="light">加入</Button>
    </div>
    {current ? <p className="administration-models__manual-match">{current.model.added ? '这个模型已添加。' : current.catalogAvailable ? catalogSummary(current.model) : 'models.dev 目录暂不可用，将使用默认参数，添加后可调整'}</p> : null}
    {current && current.suggestions.length > 0 ? <div className="administration-models__manual-suggestions">
      <span>models.dev 中相近的模型：</span>
      {current.suggestions.map(model => <Tag className="administration-models__suggestion" color={model.added ? 'green' : 'white'} key={model.modelId} onClick={() => setDraft(model.modelId)} size="small" type="light">{model.modelId}</Tag>)}
    </div> : null}
    {lookup.isError ? <p className="administration-models__manual-match">{errorText(lookup.error, '无法查询 models.dev')}</p> : null}
  </section>;
}

function SyncModelsDialog({ provider, open, onClose }: { provider: AssistantProviderView; open: boolean; onClose: () => void }) {
  const { session } = useWorkspace();
  const invalidate = useInvalidateModels();
  const [selected, setSelected] = useState<string[]>([]);
  const [manual, setManual] = useState<DiscoveredModelView[]>([]);
  const [search, setSearch] = useState('');
  const discover = useQuery({
    queryKey: ['assistant', 'provider-discovery', provider.id],
    queryFn: () => assistantApi.discoverModels(provider.id, session.csrfToken),
    enabled: open,
    staleTime: 0,
  });
  const add = useMutation({
    mutationFn: () => assistantApi.addProviderModels(provider.id, session.csrfToken, {
      models: selected.map(modelId => ({ modelId, name: candidates.find(model => model.modelId === modelId)?.name })),
    }),
    onSuccess: () => {
      invalidate();
      Toast.success({ content: `已添加 ${selected.length} 个模型。`, stack: true });
      setSelected([]);
      setManual([]);
      onClose();
    },
  });
  // Models typed by hand come first and start selected.
  const candidates = useMemo(() => [
    ...manual, ...(discover.data?.models ?? []).filter(model => !manual.some(entry => entry.modelId === model.modelId)),
  ], [discover.data, manual]);
  const addManual = (model: DiscoveredModelView) => {
    setManual(current => current.some(entry => entry.modelId === model.modelId) ? current : [model, ...current]);
    setSelected(current => current.includes(model.modelId) ? current : [...current, model.modelId]);
  };
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return candidates.filter(model => !query || model.modelId.toLowerCase().includes(query) || model.name.toLowerCase().includes(query));
  }, [candidates, search]);
  const columns = useMemo<ColumnProps<DiscoveredModelView>[]>(() => [
    { title: '模型', dataIndex: 'modelId', render: (_value: unknown, model: DiscoveredModelView) => <div className="flex items-center gap-2"><ModelIcon modelId={model.modelId} provider={provider} size={20} /><div className="flex min-w-0 flex-col"><span className="font-medium">{model.name}</span><span className="text-xs text-muted-foreground break-all">{model.modelId}</span></div></div> },
    { title: '上下文 / 输出', dataIndex: 'contextWindow', width: 120, render: (_value: unknown, model: DiscoveredModelView) => `${formatTokens(model.contextWindow)} / ${formatTokens(model.maxOutputTokens)}` },
    {
      title: '能力', dataIndex: 'reasoning', width: 210, render: (_value: unknown, model: DiscoveredModelView) => <div className="flex flex-wrap gap-1">
        {model.added ? <Tag color="green" size="small">已添加</Tag> : null}
        {model.source === 'manual' ? <Tag color="cyan" size="small">手动添加</Tag> : null}
        {model.catalogModelId ? null : <Tag color="orange" size="small">未匹配目录，使用默认参数</Tag>}
        {model.supportsImages ? <Tag color="violet" size="small">图片</Tag> : null}
        {model.reasoning ? <Tag color="blue" size="small">推理</Tag> : null}
        {model.modes.map(mode => <Tag color="orange" key={mode} size="small">{mode}</Tag>)}
        {model.toolCall === false ? <Tag color="red" size="small">不支持工具调用</Tag> : null}
      </div>,
    },
    { title: '价格（$/百万 tokens）', dataIndex: 'costInputPerMtok', width: 130, render: (_value: unknown, model: DiscoveredModelView) => model.costInputPerMtok === null ? '—' : `${model.costInputPerMtok} / ${model.costOutputPerMtok ?? '—'}` },
  ], [provider]);
  return <Modal bodyStyle={{ ...modalBodyStyle, maxHeight: 'min(72svh, 720px)' }} centered footer={null} onCancel={() => { if (!add.isPending) onClose(); }} title={`${provider.name} · 添加模型`} visible={open} width="min(860px, calc(100vw - 32px))">
    <div className="administration-dialog administration-models__sync">
      {discover.isPending ? <LoadingPanel rows={4} /> : discover.isError ? <ErrorPanel error={discover.error} onRetry={() => void discover.refetch()} title="无法读取模型列表" /> : <>
        <ManualModelInput onAdd={addManual} providerId={provider.id} />
        {discover.data.providerError ? <Banner bordered description={discover.data.models.length > 0
          ? `${discover.data.providerError}。下方为 models.dev 目录中该供应商的模型，实际可用性以供应商为准；也可以在上方手动输入模型 ID。`
          : `${discover.data.providerError}。请在上方手动输入供应商使用的模型 ID。`} fullMode={false} title="未能读取供应商的模型列表" type="warning" /> : null}
        {!discover.data.catalogAvailable ? <Banner bordered description="models.dev 目录暂不可用，参数将使用默认值，可在添加后调整。" fullMode={false} type="warning" /> : null}
        <div className="administration-models__sync-toolbar">
          <Input onChange={setSearch} placeholder="搜索模型" prefix={<IconSearch />} showClear value={search} />
          <span>共 {candidates.length} 个，已选 {selected.length} 个</span>
        </div>
        <Table
          columns={columns}
          dataSource={rows}
          pagination={rows.length > 50 ? { pageSize: 50 } : false}
          rowKey="modelId"
          rowSelection={{
            selectedRowKeys: selected,
            getCheckboxProps: (model: DiscoveredModelView) => ({ disabled: model.added }),
            onChange: keys => setSelected((keys ?? []).map(String)),
          }}
          scroll={{ y: 'min(36svh, 340px)' }}
          size="small"
        />
        {add.isError ? <Banner bordered description={errorText(add.error, '添加模型失败')} fullMode={false} title="未能添加" type="danger" /> : null}
        <div className="administration-dialog__actions">
          <Button disabled={add.isPending} onClick={onClose} theme="borderless">关闭</Button>
          <Button disabled={selected.length === 0} loading={add.isPending} onClick={() => add.mutate()} theme="solid">添加所选（{selected.length}）</Button>
        </div>
      </>}
    </div>
  </Modal>;
}

const collapsedStorageKey = 'yfp.admin.model-providers.collapsed';

function readCollapsed(): Set<string> | null {
  try {
    const raw = window.localStorage.getItem(collapsedStorageKey);
    return raw ? new Set(JSON.parse(raw) as string[]) : null;
  } catch {
    return null;
  }
}

function writeCollapsed(ids: Set<string>) {
  try {
    window.localStorage.setItem(collapsedStorageKey, JSON.stringify([...ids]));
  } catch {
    // Remembering the layout is a convenience only.
  }
}

function ModelRow({ model, provider }: { model: AssistantModelAdminView; provider: AssistantProviderView }) {
  const reasoning = model.reasoning === 'off' ? null : model.reasoning === 'default' ? '思考' : `思考 · ${reasoningOptions.find(option => option.value === model.reasoning)?.label ?? model.reasoning}`;
  return <li className={`administration-models__model${model.enabled ? '' : ' is-disabled'}`}>
    <div className="administration-models__model-name">
      <ModelIcon className="administration-models__model-icon" modelId={model.modelId} provider={provider} size={20} />
      <span title={model.name}>{model.name}</span>
      <small title={model.modelId}>{model.modelId}</small>
    </div>
    <span className="administration-models__model-limits" title="上下文窗口 / 最大输出">{formatTokens(model.contextWindow)} / {formatTokens(model.maxOutputTokens)}</span>
    <div className="administration-models__model-tags">
      {model.isDefault ? <Tag color="blue" size="small" type="light">默认</Tag> : null}
      {model.enabled ? null : <Tag color="grey" size="small" type="ghost">已停用</Tag>}
      {model.supportsImages ? <Tag color="violet" size="small" type="light">图片</Tag> : null}
      {reasoning ? <Tag color="cyan" size="small" type="light">{reasoning}</Tag> : null}
      {model.mode ? <Tag color="orange" size="small" type="light">{modeLabels[model.mode] ?? model.mode}</Tag> : null}
      {model.contextStrategy === 'native' ? <Tag color="grey" size="small" type="light">原生压缩</Tag> : null}
    </div>
    <div className="administration-models__model-actions">
      <ModelCheck key={model.version} model={model} />
      <EditModelDialog model={model} />
      <DeleteModelButton model={model} />
    </div>
  </li>;
}

function ProviderCard({ collapsed, provider, syncOpen, onSync, onSyncClose, onToggle }: {
  collapsed: boolean;
  provider: AssistantProviderView;
  syncOpen: boolean;
  onSync: () => void;
  onSyncClose: () => void;
  onToggle: () => void;
}) {
  const defaultModel = provider.models.find(model => model.isDefault);
  const enabled = provider.models.filter(model => model.enabled).length;
  const bodyId = `provider-${provider.id}-models`;
  return <article className={`administration-models__provider${collapsed ? ' is-collapsed' : ''}`}>
    <header className="administration-models__provider-header">
      <button aria-controls={bodyId} aria-expanded={!collapsed} className="administration-models__provider-toggle" onClick={onToggle} type="button">
        <IconChevronDown className="administration-models__provider-chevron" />
        <span className="administration-models__provider-icon"><ProviderIcon provider={provider} size={20} /></span>
        <span className="administration-models__provider-title">
          <span className="administration-models__provider-name">{provider.name}</span>
          <span className="administration-models__provider-meta">{kindLabel(provider.kind)} · {provider.baseUrl ?? '默认端点'}</span>
        </span>
        <span className="administration-models__provider-summary">
          {provider.hasApiKey ? null : <Tag color="red" size="small" type="light">缺少密钥</Tag>}
          {defaultModel ? <Tag color="blue" size="small" type="light">默认：{defaultModel.name}</Tag> : null}
          <span>{provider.models.length === 0 ? '暂无模型' : `${enabled}/${provider.models.length} 个启用`}</span>
        </span>
      </button>
      <div className="administration-models__provider-actions">
        <Button icon={<IconRefresh />} onClick={onSync} size="small" theme="light" type="primary">添加模型</Button>
        <EditProviderDialog provider={provider} />
        <DeleteProviderButton provider={provider} />
      </div>
    </header>
    {collapsed ? null : <div id={bodyId}>
      {provider.models.length === 0
        ? <p className="administration-models__provider-empty">还没有模型。点击「添加模型」，从供应商的模型列表中选择，或手动输入模型 ID。</p>
        : <ul className="administration-models__model-list">{provider.models.map(model => <ModelRow key={model.id} model={model} provider={provider} />)}</ul>}
    </div>}
    <SyncModelsDialog onClose={onSyncClose} open={syncOpen} provider={provider} />
  </article>;
}

export function AssistantModelSettings() {
  const providersQuery = useQuery({ queryKey: providersQueryKey, queryFn: assistantApi.providers });
  const [syncProviderId, setSyncProviderId] = useState<string | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<Set<string> | null>(readCollapsed);
  if (providersQuery.isPending) return <LoadingPanel rows={3} />;
  if (providersQuery.isError) return <ErrorPanel error={providersQuery.error} onRetry={() => void providersQuery.refetch()} title="无法加载模型配置" />;
  const providers = providersQuery.data;
  const usable = providers.flatMap(provider => provider.hasApiKey ? provider.models.filter(model => model.enabled) : []);
  // Without a remembered layout, only the provider holding the default model starts expanded once there are several.
  const collapsed = collapsedIds ?? new Set(providers.length > 1 ? providers.filter(provider => !provider.models.some(model => model.isDefault)).map(provider => provider.id) : []);
  const update = (next: Set<string>) => {
    setCollapsedIds(next);
    writeCollapsed(next);
  };
  const toggle = (id: string) => {
    const next = new Set(collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    update(next);
  };
  const allCollapsed = providers.length > 0 && providers.every(provider => collapsed.has(provider.id));
  return <section aria-label="AI 模型" className="administration-models">
    <div className="administration-models__toolbar">
      <span className="administration-models__toolbar-summary">
        {providers.length} 个供应商 · <strong className={usable.length > 0 ? undefined : 'is-warning'}>{usable.length > 0 ? `${usable.length} 个可用模型` : '暂无可用模型'}</strong>
      </span>
      <div className="administration-models__toolbar-actions">
        {providers.length > 1 ? <Button onClick={() => update(allCollapsed ? new Set() : new Set(providers.map(provider => provider.id)))} size="small" theme="borderless">{allCollapsed ? '全部展开' : '全部折叠'}</Button> : null}
        <AddProviderDialog onCreated={provider => {
          if (collapsed.has(provider.id)) toggle(provider.id);
          setSyncProviderId(provider.id);
        }} />
      </div>
    </div>
    {providers.length === 0
      ? <div className="administration-surface__empty"><strong>尚未添加供应商</strong><p>点击「添加供应商」，从 models.dev 目录选择（如 OpenAI、Anthropic、DeepSeek、通义、Kimi），填入 API 密钥后添加模型。</p></div>
      : <>
        {usable.length === 0 ? <Banner bordered description="当前没有可用模型，成员无法发起助手会话。请同步并添加模型。" fullMode={false} title="助手暂无可用模型" type="warning" /> : null}
        <div className="administration-models__providers">{providers.map(provider => <ProviderCard
          collapsed={collapsed.has(provider.id)}
          key={provider.id}
          onSync={() => {
            if (collapsed.has(provider.id)) toggle(provider.id);
            setSyncProviderId(provider.id);
          }}
          onSyncClose={() => setSyncProviderId(null)}
          onToggle={() => toggle(provider.id)}
          provider={provider}
          syncOpen={syncProviderId === provider.id}
        />)}</div>
      </>}
  </section>;
}
