import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Banner, Button, Input, Select, Switch, Tag, TextArea, Toast } from '@douyinfe/semi-ui';
import { IconRefresh } from '@douyinfe/semi-icons';
import type {
  DecisionCreateInput,
  DecisionDispositionInput,
  DecisionItemDetailView,
  DecisionItemView,
  DecisionStatus,
  ManagementAnalysisStatus,
  ManagementFactsSummary,
  ManagementPolicyUpdateInput,
  ManagementSeverity,
} from '@yfp/contracts';

import { assistantApi } from '@/lib/assistant-api';
import { isApiClientError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { workApi } from '@/lib/work-api';
import { useWorkCommandEpoch, useWorkspace } from '@/components/workspace';

type PolicyFormValues = {
  analysisBudgetUsd: string;
  analysisGranted: boolean;
  cooldownMinutes: string;
  enabled: boolean;
  intervalMinutes: string;
  version: number;
};

type DecisionOperation = DecisionDispositionInput['operation'];
type ManualSourceType = Extract<DecisionCreateInput['objectType'], 'issue' | 'intake' | 'project'>;

type DecisionDraft = {
  operation: DecisionOperation;
  ownerId: string | null;
  nextCheckAt: string;
  proposalId: string | null;
  reason: string;
  scope: string;
};

type ManualDecisionDraft = {
  explanation: string;
  kind: DecisionCreateInput['kind'];
  objectId: string | null;
  objectType: ManualSourceType;
  ownerId: string | null;
  title: string;
};

const decisionStatusConfig: Record<DecisionStatus, { color: 'blue' | 'green' | 'grey' | 'orange' | 'red'; label: string }> = {
  open: { color: 'blue', label: '待处理' },
  awaiting_input: { color: 'orange', label: '等待补充' },
  ready: { color: 'blue', label: '可执行' },
  executing: { color: 'green', label: '执行中' },
  snoozed: { color: 'grey', label: '已暂缓' },
  closed: { color: 'grey', label: '已结案' },
};

const severityConfig: Record<ManagementSeverity, { color: 'blue' | 'green' | 'orange' | 'red'; label: string }> = {
  low: { color: 'blue', label: '低' },
  medium: { color: 'green', label: '中' },
  high: { color: 'orange', label: '高' },
  critical: { color: 'red', label: '严重' },
};

const analysisStatusLabel: Record<ManagementAnalysisStatus, string> = {
  disabled: '未启用',
  not_granted: '未获分析授权',
  ready: '已获分析授权',
  queued: '分析已排队',
  unavailable: '暂不可用',
  completed: '分析已完成',
  failed: '分析失败',
};

const actionKindLabel: Record<DecisionItemView['kind'], string> = {
  overdue: '逾期',
  blocked: '受阻',
  unassigned: '未分配',
  intake: '接单',
  review: '待审核',
  capacity: '容量',
  dependency: '依赖',
  report: '报告',
};

const sourceLabel: Record<DecisionItemView['source'], string> = {
  rule: '规则检查',
  model: '模型发现（需要人工核验）',
  manual: '人工创建（需要人工核验）',
};

const objectTypeLabel: Record<DecisionItemView['objectType'], string> = {
  issue: '工作项',
  intake: '接单',
  report: '报告',
  project: '项目',
};

const operationOptions: Array<{ label: string; value: DecisionOperation }> = [
  { label: '请求补充信息', value: 'clarify' },
  { label: '准备执行', value: 'prepare' },
  { label: '转交处理人', value: 'transfer' },
  { label: '暂缓并跟进', value: 'snooze' },
  { label: '恢复待处理', value: 'resume' },
  { label: '采纳排期提案', value: 'adopt_proposal' },
  { label: '核验当前事实', value: 'verify' },
  { label: '明确拒绝', value: 'reject' },
  { label: '接受风险并安排复查', value: 'accept_risk' },
];

const manualKindsBySource: Record<ManualSourceType, Array<{ label: string; value: DecisionCreateInput['kind'] }>> = {
  issue: [
    { label: '逾期', value: 'overdue' },
    { label: '受阻', value: 'blocked' },
    { label: '未分配', value: 'unassigned' },
    { label: '待审核', value: 'review' },
    { label: '依赖', value: 'dependency' },
  ],
  intake: [{ label: '接单', value: 'intake' }],
  project: [{ label: '容量', value: 'capacity' }],
};

const factCountLabels: { key: keyof ManagementFactsSummary['counts']; label: string }[] = [
  { key: 'openIssues', label: '未完成' },
  { key: 'overdueIssues', label: '逾期' },
  { key: 'blockedIssues', label: '受阻' },
  { key: 'unassignedIssues', label: '未分配' },
  { key: 'openIntakes', label: '待接单' },
  { key: 'reviewIssues', label: '待审核' },
  { key: 'unknownCapacity', label: '容量未知' },
  { key: 'dependencyBlockedIssues', label: '依赖阻塞' },
];

function emptyDecisionDraft(): DecisionDraft {
  return { operation: 'clarify', ownerId: null, nextCheckAt: '', proposalId: null, reason: '', scope: '' };
}

function emptyManualDraft(): ManualDecisionDraft {
  return { explanation: '', kind: 'blocked', objectId: null, objectType: 'issue', ownerId: null, title: '' };
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function currentOwnerName(item: DecisionItemView, detail: DecisionItemDetailView | undefined) {
  if (item.ownerId === null) return '未分配（历史记录）';
  if (!detail) return '打开详情查看处理人';
  return detail?.eligibleOwners.find(owner => owner.id === item.ownerId)?.name ?? '当前处理人已不在可转交名单中';
}

function closureSummary(item: DecisionItemView) {
  const closure = item.closure;
  if (!closure) return null;
  if (closure.kind === 'fact_verified') return { color: 'green' as const, label: '已由事实验证（已解决）' };
  if (closure.kind === 'rejected') return { color: 'orange' as const, label: '已拒绝（未解决）' };
  if (closure.kind === 'risk_accepted') return { color: 'red' as const, label: '风险已接受（未解决）' };
  return { color: 'grey' as const, label: '历史未知结案（未验证）' };
}

function eventTypeLabel(type: string) {
  const labels: Record<string, string> = {
    legacy_migrated: '历史记录已迁移',
    created: '创建决策',
    recurred: '建立新的风险周期',
    observed: '更新风险事实',
    source_refreshed: '更新来源版本，等待人工核验',
    wake_due: '到期恢复处理',
    risk_review_due: '风险接受到期，建立复查周期',
    clarify: '要求补充信息',
    prepare: '准备处理',
    transfer: '转交负责人',
    snooze: '暂缓处理',
    resume: '恢复处理',
    proposal_adopted_pending: '采用待审批提案',
    proposal_adopted_executed: '关联已执行提案',
    fact_verified: '事实已核验',
    rejected: '明确拒绝',
    risk_accepted: '接受风险并安排复查',
  };
  return labels[type] ?? type;
}

function inputToFutureIso(value: string, label: string): { error: string } | { value: string } {
  if (!value) return { error: `请选择${label}。` };
  const date = new Date(value);
  if (Number.isNaN(date.valueOf()) || date.valueOf() <= Date.now()) return { error: `${label}必须晚于当前时间。` };
  return { value: date.toISOString() };
}

function isFollowUpOperation(operation: DecisionOperation) {
  return operation === 'clarify' || operation === 'snooze' || operation === 'accept_risk';
}

export function AgentManagement({ projectId }: { projectId: string }) {
  const { session, workContext } = useWorkspace();
  const workCommand = useWorkCommandEpoch();
  const queryClient = useQueryClient();
  const overviewQuery = useQuery({
    queryKey: ['assistant', 'management', 'overview', projectId],
    queryFn: () => assistantApi.managementOverview(projectId),
  });
  const actionsQuery = useQuery({
    queryKey: ['assistant', 'management', 'actions', projectId],
    queryFn: () => assistantApi.managementActions(projectId),
  });
  const policyQuery = useQuery({
    queryKey: ['assistant', 'management', 'policy', projectId],
    queryFn: () => assistantApi.managementPolicy(projectId),
  });
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [policyForm, setPolicyForm] = useState<PolicyFormValues | null>(null);
  const policy = policyQuery.data ?? overviewQuery.data?.policy;
  const projectName = workContext?.projects.find(project => project.id === projectId)?.name ?? '当前项目';

  useEffect(() => {
    if (!policy) return;
    setPolicyForm(current => current?.version === policy.version ? current : {
      analysisBudgetUsd: policy.analysisBudgetUsd === null ? '' : String(policy.analysisBudgetUsd),
      analysisGranted: policy.analysisGranted,
      cooldownMinutes: String(policy.cooldownMinutes),
      enabled: policy.enabled,
      intervalMinutes: String(policy.intervalMinutes),
      version: policy.version,
    });
  }, [policy]);

  const actions = actionsQuery.data ?? overviewQuery.data?.actions ?? [];
  const orderedActions = useMemo(() => [...actions].sort((left, right) => {
    const severity = { critical: 0, high: 1, medium: 2, low: 3 } as const;
    return severity[left.severity] - severity[right.severity]
      || left.updatedAt.localeCompare(right.updatedAt) * -1
      || left.id.localeCompare(right.id);
  }), [actions]);

  const scan = useMutation({
    mutationFn: () => assistantApi.scanManagement(projectId, session.csrfToken, workCommand.requireCurrent()),
    onSuccess: overview => {
      queryClient.setQueryData(['assistant', 'management', 'overview', projectId], overview);
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'management', 'actions', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'management', 'policy', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'management', 'detail'] });
      Toast.success({ content: `扫描已更新，分析状态：${analysisStatusLabel[overview.analysis.status]}。`, stack: true });
    },
    onError: error => Toast.error({ content: errorMessage(error, '项目扫描失败'), stack: true }),
  });
  const updatePolicy = useMutation({
    mutationFn: (input: ManagementPolicyUpdateInput) => assistantApi.updateManagementPolicy(projectId, session.csrfToken, input, workCommand.requireCurrent()),
    onSuccess: () => {
      setPolicyError(null);
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'management'] });
      Toast.success({ content: '项目管理策略已保存。', stack: true });
    },
    onError: error => setPolicyError(errorMessage(error, '无法保存项目管理策略')),
  });

  function savePolicy() {
    if (!policy || !policyForm) return;
    const intervalMinutes = Number(policyForm.intervalMinutes);
    const cooldownMinutes = Number(policyForm.cooldownMinutes);
    const budgetText = policyForm.analysisBudgetUsd.trim();
    const analysisBudgetUsd = budgetText === '' ? null : Number(budgetText);
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 5 || intervalMinutes > 24 * 60) {
      setPolicyError('扫描间隔必须是 5 至 1440 分钟之间的整数。');
      return;
    }
    if (!Number.isInteger(cooldownMinutes) || cooldownMinutes < 1 || cooldownMinutes > 24 * 60) {
      setPolicyError('冷却时间必须是 1 至 1440 分钟之间的整数。');
      return;
    }
    if (analysisBudgetUsd !== null && (!Number.isFinite(analysisBudgetUsd) || analysisBudgetUsd <= 0 || analysisBudgetUsd > 1_000)) {
      setPolicyError('分析预算应为空，或为 0 到 1000 之间的正数。');
      return;
    }
    if (policyForm.analysisGranted && !policyForm.enabled) {
      setPolicyError('启用模型分析前必须先启用项目管理扫描。');
      return;
    }
    setPolicyError(null);
    updatePolicy.mutate({
      version: policyForm.version,
      enabled: policyForm.enabled,
      analysisGranted: policyForm.analysisGranted,
      intervalMinutes,
      cooldownMinutes,
      analysisBudgetUsd,
    });
  }

  function discardStalePolicyChanges() {
    setPolicyError(null);
    setPolicyForm(null);
    workCommand.captureCurrent();
    void Promise.all([overviewQuery.refetch(), actionsQuery.refetch(), policyQuery.refetch()]);
  }

  if (overviewQuery.isPending && actionsQuery.isPending && policyQuery.isPending) {
    return <p className="agent-assistant-muted" role="status">正在读取项目管理状态…</p>;
  }

  const overview = overviewQuery.data;
  return <section className="agent-management" aria-label="项目管理决策与行动">
    {workCommand.stale ? <Banner bordered closeIcon={null} description={<span>Work 能力已在此管理视图载入后变更。现有决策、证据和历史仍可查看；所有处置及手工创建草稿都会保留且不会提交。策略输入可放弃后重新读取。</span>} fullMode={false} title="项目管理当前只读" type="warning" /> : null}
    <header className="agent-management__header">
      <div>
        <h3>决策与行动</h3>
        <p>基于当前项目已获权事实生成；模型发现和人工记录不会自动证明风险已经解除。</p>
      </div>
      <div className="agent-management__header-actions">
        <Button icon={<IconRefresh />} loading={overviewQuery.isFetching || actionsQuery.isFetching || policyQuery.isFetching} onClick={() => { void Promise.all([overviewQuery.refetch(), actionsQuery.refetch(), policyQuery.refetch()]); void queryClient.invalidateQueries({ queryKey: ['assistant', 'management', 'detail'] }); }} size="small" theme="outline">刷新</Button>
        <Button disabled={workCommand.stale || scan.isPending} loading={scan.isPending} onClick={() => scan.mutate()} size="small" theme="solid">扫描</Button>
      </div>
    </header>
    {overviewQuery.isError ? <Banner bordered description={errorMessage(overviewQuery.error, '无法读取项目管理概览')} fullMode={false} title="概览不可用" type="danger" /> : null}
    {actionsQuery.isError ? <Banner bordered description={errorMessage(actionsQuery.error, '无法读取决策列表')} fullMode={false} title="决策列表不可用" type="danger" /> : null}
    {policyQuery.isError ? <Banner bordered description={errorMessage(policyQuery.error, '无法读取项目管理策略')} fullMode={false} title="策略不可用" type="danger" /> : null}
    {overview ? <section className="agent-management__summary" aria-label="项目管理事实摘要">
      <div className="agent-management__analysis">
        <Tag color={overview.analysis.status === 'completed' ? 'green' : overview.analysis.status === 'failed' ? 'red' : overview.analysis.status === 'queued' ? 'blue' : 'grey'} type="light">{analysisStatusLabel[overview.analysis.status]}</Tag>
        <span>事实更新时间：{formatDateTime(overview.facts.asOf)}</span>
        {overview.analysis.reason ? <p>{overview.analysis.reason}</p> : null}
      </div>
      <dl className="agent-management__facts">
        {factCountLabels.map(({ key, label }) => <div key={key}><dt>{label}</dt><dd>{overview.facts.counts[key]}</dd></div>)}
      </dl>
      <p className="agent-management__coverage">覆盖：任务 {overview.facts.coverage.issues.loaded}/{overview.facts.coverage.issues.total} {overview.facts.coverage.issues.complete ? '完整' : '不完整'} · 接单 {overview.facts.coverage.intakes.loaded}/{overview.facts.coverage.intakes.total} {overview.facts.coverage.intakes.complete ? '完整' : '不完整'} · 审核 {overview.facts.coverage.reviews.loaded}/{overview.facts.coverage.reviews.total} {overview.facts.coverage.reviews.complete ? '完整' : '不完整'} · 报告 {overview.facts.coverage.reports.status === 'known' ? '可用' : overview.facts.coverage.reports.reason ?? '不可用'} · 讨论证据 {overview.facts.externalStatus.discussionEvidence === 'known' ? '可用' : '自动扫描未读取；请打开对应审核操作查看获准证据'}</p>
    </section> : null}
    <section className="agent-management__actions" aria-labelledby="agent-management-actions-heading">
      <div className="agent-management__section-heading"><div><h4 id="agent-management-actions-heading">当前决策</h4><p>打开决策可查看依据、结案类别和不可变处置历史。</p></div><span>{orderedActions.length} 项</span></div>
      {!actionsQuery.isPending && !actionsQuery.isError && orderedActions.length === 0 ? <p className="agent-assistant-muted">当前没有需要处理的决策。</p> : null}
      {orderedActions.map(action => <DecisionItemCard action={action} key={action.id} policyEnabled={Boolean(policy?.enabled)} projectId={projectId} />)}
      <ManualDecisionCreator projectId={projectId} projectName={projectName} />
    </section>
    {policy && policyForm ? <section className="agent-management__policy" aria-labelledby="agent-management-policy-heading">
      <div className="agent-management__section-heading"><div><h4 id="agent-management-policy-heading">项目策略</h4><p>扫描不会自动发通知；只有在此明确授权模型分析后，扫描才可能产生模型费用。</p></div><Tag color={policy.enabled ? 'green' : 'grey'} type="light">{policy.enabled ? '已启用' : '已停用'}</Tag></div>
      <div className="agent-management__policy-switches">
        <label><Switch aria-label="启用项目扫描" checked={policyForm.enabled} disabled={workCommand.stale || updatePolicy.isPending} onChange={checked => setPolicyForm(current => current ? { ...current, enabled: Boolean(checked), analysisGranted: checked ? current.analysisGranted : false } : current)} /><span>启用项目扫描</span></label>
        <label><Switch aria-label="允许模型分析" checked={policyForm.analysisGranted} disabled={workCommand.stale || !policyForm.enabled || updatePolicy.isPending} onChange={checked => setPolicyForm(current => current ? { ...current, analysisGranted: Boolean(checked) } : current)} /><span>允许模型分析</span></label>
      </div>
      <div className="agent-management__policy-fields">
        <label>扫描间隔（分钟）<Input disabled={workCommand.stale || updatePolicy.isPending} maxLength={4} type="number" value={policyForm.intervalMinutes} onChange={value => setPolicyForm(current => current ? { ...current, intervalMinutes: value } : current)} /></label>
        <label>分析冷却（分钟）<Input disabled={workCommand.stale || updatePolicy.isPending} maxLength={4} type="number" value={policyForm.cooldownMinutes} onChange={value => setPolicyForm(current => current ? { ...current, cooldownMinutes: value } : current)} /></label>
        <label>单次分析预算（USD，可空）<Input disabled={workCommand.stale || updatePolicy.isPending || !policyForm.analysisGranted} maxLength={12} type="number" value={policyForm.analysisBudgetUsd} onChange={value => setPolicyForm(current => current ? { ...current, analysisBudgetUsd: value } : current)} /></label>
      </div>
      <p className="agent-management__policy-meta">下次扫描：{formatDateTime(policy.nextScanAt)} · 上次扫描：{formatDateTime(policy.lastScannedAt)} · 上次分析：{formatDateTime(policy.lastAnalysisAt)}（{analysisStatusLabel[policy.lastAnalysisStatus]}）</p>
      {policyError ? <Banner bordered description={policyError} fullMode={false} title="策略未保存" type="danger" /> : null}
      <div className="agent-management__policy-actions"><Button disabled={workCommand.stale} loading={updatePolicy.isPending} onClick={savePolicy} size="small" theme="solid">保存策略</Button>{workCommand.stale ? <Button disabled={updatePolicy.isPending} onClick={discardStalePolicyChanges} size="small" theme="borderless">放弃策略修改并重新载入</Button> : null}</div>
    </section> : null}
  </section>;
}

function DecisionItemCard({ action, policyEnabled, projectId }: { action: DecisionItemView; policyEnabled: boolean; projectId: string }) {
  const { session } = useWorkspace();
  const workCommand = useWorkCommandEpoch();
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<DecisionDraft>(emptyDecisionDraft);
  const [draftBase, setDraftBase] = useState<DecisionItemView | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [requiresReload, setRequiresReload] = useState(false);
  const detailQuery = useQuery({
    queryKey: ['assistant', 'management', 'detail', action.id],
    queryFn: () => assistantApi.managementAction(action.id),
    enabled: expanded,
  });
  const detail = detailQuery.data;
  const item = detail?.item ?? action;
  const closure = closureSummary(item);

  useEffect(() => {
    if (expanded && detail?.item && draftBase === null) setDraftBase(detail.item);
  }, [detail?.item, draftBase, expanded]);
  useEffect(() => {
    if (workCommand.stale) setRequiresReload(true);
  }, [workCommand.stale]);

  const dispose = useMutation({
    mutationFn: (input: DecisionDispositionInput) => assistantApi.disposeManagementAction(action.id, session.csrfToken, input, workCommand.requireCurrent()),
    onSuccess: updated => {
      setFormError(null);
      setDraft(emptyDecisionDraft());
      setDraftBase(updated);
      setRequiresReload(false);
      queryClient.setQueryData<DecisionItemDetailView>(['assistant', 'management', 'detail', action.id], current => current ? { ...current, item: updated } : current);
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'management', 'actions', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'management', 'overview', projectId] });
      void detailQuery.refetch();
      Toast.success({ content: '决策处置已记录；请查看更新后的当前状态和历史。', stack: true });
    },
    onError: error => {
      if (isApiClientError(error) && (error.code === 'DECISION_ITEM_VERSION_CONFLICT' || error.code === 'DECISION_SOURCE_VERSION_CONFLICT')) {
        setRequiresReload(true);
        setFormError(`版本冲突：${error.message}。草稿已保留；${error.code === 'DECISION_SOURCE_VERSION_CONFLICT' ? '请先扫描当前项目刷新事实，再' : '请'}明确重新读取当前决策后核对再提交。`);
        return;
      }
      if (isApiClientError(error) && (error.code === 'MODULE_EPOCH_CHANGED' || error.code === 'MODULE_NOT_ENABLED')) {
        setRequiresReload(true);
        setFormError(`Work 能力已变更：${error.message}。草稿和版本快照已保留；请明确重新读取后再提交。`);
        return;
      }
      setFormError(errorMessage(error, '无法记录本次处置。草稿已保留。'));
    },
  });

  function reloadCurrentDecision() {
    if (detailQuery.isFetching) return;
    setFormError(null);
    workCommand.captureCurrent();
    void detailQuery.refetch().then(result => {
      if (!result.data) return;
      setDraft(emptyDecisionDraft());
      setDraftBase(result.data.item);
      setRequiresReload(false);
    });
  }

  function submitDisposition(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || !draftBase) {
      setFormError('请先读取该决策的当前详情。');
      return;
    }
    if (!detail.checkEnabled) {
      setFormError('此类型检查已停用；历史保持可读，恢复检查后才能继续处置。');
      return;
    }
    if (workCommand.stale || requiresReload) {
      setFormError('当前草稿需要明确重新读取后才能提交；草稿内容没有丢失。');
      return;
    }
    const reason = draft.reason.trim();
    if (!reason) {
      setFormError('请说明本次处置的原因。');
      return;
    }
    if (isFollowUpOperation(draft.operation) && !policyEnabled) {
      setFormError('项目扫描策略当前已停用，不能建立可持续执行的到期跟进。请先启用策略，或选择不需要到期跟进的处置。');
      return;
    }
    const command = { version: draftBase.rowVersion, objectVersion: draftBase.objectVersion, reason };
    let input: DecisionDispositionInput;
    if (draft.operation === 'clarify' || draft.operation === 'snooze') {
      const nextCheckAt = inputToFutureIso(draft.nextCheckAt, draft.operation === 'clarify' ? '补充信息截止时间' : '下次跟进时间');
      if ('error' in nextCheckAt) {
        setFormError(nextCheckAt.error);
        return;
      }
      input = { ...command, operation: draft.operation, nextCheckAt: nextCheckAt.value };
    } else if (draft.operation === 'transfer') {
      if (!draft.ownerId || !detail.eligibleOwners.some(owner => owner.id === draft.ownerId)) {
        setFormError('请选择当前有资格处理此决策的项目负责人。');
        return;
      }
      input = { ...command, operation: 'transfer', ownerId: draft.ownerId };
    } else if (draft.operation === 'adopt_proposal') {
      const proposal = detail.proposals.find(candidate => candidate.id === draft.proposalId);
      if (!proposal) {
        setFormError('请选择此来源工作项当前可用的排期提案。');
        return;
      }
      input = { ...command, operation: 'adopt_proposal', proposalId: proposal.id, contentHash: proposal.contentHash };
    } else if (draft.operation === 'accept_risk') {
      const nextCheckAt = inputToFutureIso(draft.nextCheckAt, '风险复查时间');
      if ('error' in nextCheckAt) {
        setFormError(nextCheckAt.error);
        return;
      }
      const scope = draft.scope.trim();
      if (!scope) {
        setFormError('请明确记录接受风险的范围。');
        return;
      }
      if (!draft.ownerId || !detail.eligibleOwners.some(owner => owner.id === draft.ownerId)) {
        setFormError('请选择负责风险复查的当前合格负责人。');
        return;
      }
      input = { ...command, operation: 'accept_risk', ownerId: draft.ownerId, scope, nextCheckAt: nextCheckAt.value };
    } else {
      input = { ...command, operation: draft.operation };
    }
    setFormError(null);
    dispose.mutate(input);
  }

  const links = [
    ['issue', '打开任务'],
    ['intake', '处理接单'],
    ['arrangement', '查看安排'],
    ['review', '进入审核'],
    ['report', '查看报告'],
    ['notification', '通知预览'],
  ] as const;
  const formBlocked = dispose.isPending || workCommand.stale || requiresReload || draftBase === null || detail?.checkEnabled === false;
  const showFollowUpWarning = isFollowUpOperation(draft.operation) && !policyEnabled;

  return <article className="agent-management__action" id={`decision-${action.id}`}>
    <header>
      <div>
        <Tag color={severityConfig[item.severity].color} size="small" type="light">{severityConfig[item.severity].label}</Tag>
        <Tag color="grey" size="small" type="ghost">{actionKindLabel[item.kind]}</Tag>
        <Tag color={decisionStatusConfig[item.status].color} size="small" type="light">{decisionStatusConfig[item.status].label}</Tag>
      </div>
      <Button aria-expanded={expanded} aria-controls={`decision-detail-${action.id}`} onClick={() => setExpanded(current => !current)} size="small" theme="outline">{expanded ? '收起详情' : '查看详情与处置'}</Button>
    </header>
    <strong>{item.title}</strong>
    <p><strong>影响与说明：</strong>{item.explanation}</p>
    <dl className="agent-management__action-meta">
      <div><dt>来源</dt><dd>{sourceLabel[item.source]}</dd></div>
      <div><dt>当前处理人</dt><dd>{currentOwnerName(item, detail)}</dd></div>
      <div><dt>记录创建</dt><dd>{formatDateTime(item.createdAt)}</dd></div>
      <div><dt>最后观察</dt><dd>{formatDateTime(item.lastObservedAt)}</dd></div>
      {item.nextCheckAt ? <div><dt>下次跟进</dt><dd>{formatDateTime(item.nextCheckAt)}</dd></div> : null}
      <div><dt>周期</dt><dd>第 {item.cycle} 次</dd></div>
    </dl>
    {closure ? <div className="agent-management__closure"><Tag color={closure.color} type="light">{closure.label}</Tag><span>{item.closedAt ? `结案于 ${formatDateTime(item.closedAt)}` : '结案时间不可用'}</span></div> : null}
    <div className="agent-management__action-links">
      {links.map(([key, label]) => {
        const path = item.actionUrls[key];
        return path?.startsWith('/') ? <Link key={key} to={path}>{label}</Link> : null;
      })}
      {item.previousItemId ? <a href={`#decision-${item.previousItemId}`}>查看上一个周期</a> : null}
    </div>
    {expanded ? <section className="agent-management__detail" id={`decision-detail-${action.id}`} aria-label={`“${item.title}”的决策详情`}>
      {detailQuery.isPending ? <p className="agent-assistant-muted" role="status">正在读取当前决策、可转交负责人和处置历史…</p> : null}
      {detailQuery.isError ? <Banner bordered description={errorMessage(detailQuery.error, '无法读取决策详情')} fullMode={false} title="决策详情不可用" type="danger" /> : null}
      {detail ? <>
        <section className="agent-management__evidence" aria-labelledby={`decision-evidence-${action.id}`}>
          <h5 id={`decision-evidence-${action.id}`}>当前事实与证据</h5>
          <p>关联对象：{objectTypeLabel[item.objectType]}。来源：{sourceLabel[item.source]}。</p>
          {item.evidence.known.length > 0 ? <ul>{item.evidence.known.map(evidence => <li key={evidence}>{evidence}</li>)}</ul> : <p className="agent-assistant-muted">当前没有可显示的已知证据。</p>}
          {item.evidence.unavailable.length > 0 ? <div className="agent-management__unavailable"><strong>不可用或未读取的事实</strong><ul>{item.evidence.unavailable.map(evidence => <li key={evidence}>{evidence}</li>)}</ul></div> : null}
        </section>
        {item.closure ? <ClosureDetail closure={item.closure} /> : null}
        {!detail.checkEnabled ? <Banner bordered description="停用此类型检查不会解除风险。事实和历史仍可查看；恢复检查后才能继续处置。" fullMode={false} title="此类型检查已停用，当前只读" type="warning" /> : null}
        {!policyEnabled ? <Banner bordered description="停用检查不会解决、拒绝或接受此风险。已记录的事实、结案信息和历史仍保持可读；只能在恢复策略后建立需要到期跟进的处置。" fullMode={false} title="自动检查当前已停用" type="warning" /> : null}
        <DecisionHistory events={detail.events} />
        {item.status === 'closed' ? <Banner bordered description="结案记录不可原地重新打开。若同一风险在未来再次出现，系统会建立链接到本项的新周期。" fullMode={false} title="此决策已结案，只读" type="info" /> : <form className="agent-management__disposition-form" onSubmit={submitDisposition}>
          <h5>记录人工处置</h5>
          <p className="agent-management__form-hint">处置不会批准排期提案或替代 Work 的正式命令。草稿基于决策版本 v{draftBase?.rowVersion ?? '—'}，来源版本为 {draftBase?.objectVersion ?? '无'}。</p>
          {workCommand.stale || requiresReload ? <Banner bordered closeIcon={null} description={<span>当前输入和版本快照已保留，绝不会自动重放。<Button disabled={detailQuery.isFetching || dispose.isPending} onClick={reloadCurrentDecision} size="small" theme="borderless">放弃此草稿并重新读取当前版本</Button></span>} fullMode={false} title={workCommand.stale ? 'Work 能力已变更' : '决策版本需要重新读取'} type="warning" /> : null}
          <div className="agent-management__disposition-fields">
            <label htmlFor={`decision-operation-${action.id}`}>处置方式
              <Select aria-describedby={`decision-operation-help-${action.id}`} aria-label="处置方式" disabled={formBlocked} id={`decision-operation-${action.id}`} optionList={operationOptions} value={draft.operation} onChange={value => setDraft(current => ({ ...current, operation: value as DecisionOperation, ownerId: null, nextCheckAt: '', proposalId: null, scope: '' }))} />
            </label>
            <p className="agent-management__form-hint" id={`decision-operation-help-${action.id}`}>{draft.operation === 'verify' ? '将重新核验当前确定性事实；不能用通知已读、待审批提案或模型发现证明风险已消失。' : draft.operation === 'adopt_proposal' ? '仅关联精确提案内容，不会批准或执行该提案。' : draft.operation === 'reject' ? '拒绝会作为“未解决”的结案类别保留原因与历史。' : draft.operation === 'accept_risk' ? '接受风险会作为“未解决”的结案类别建立责任明确的复查。' : '服务端会以当前事实、权限和版本再次校验此处置。'}</p>
            <label htmlFor={`decision-reason-${action.id}`}>处置原因
              <TextArea disabled={formBlocked} id={`decision-reason-${action.id}`} maxLength={6000} onChange={reason => setDraft(current => ({ ...current, reason }))} placeholder="说明已核对的事实、要补充的信息或责任判断。" required rows={3} value={draft.reason} />
            </label>
            {draft.operation === 'clarify' || draft.operation === 'snooze' ? <label htmlFor={`decision-next-check-${action.id}`}>{draft.operation === 'clarify' ? '补充信息截止时间' : '下次跟进时间'}
              <Input disabled={formBlocked} id={`decision-next-check-${action.id}`} onChange={nextCheckAt => setDraft(current => ({ ...current, nextCheckAt }))} required type="datetime-local" value={draft.nextCheckAt} />
            </label> : null}
            {draft.operation === 'transfer' || draft.operation === 'accept_risk' ? <label htmlFor={`decision-owner-${action.id}`}>{draft.operation === 'transfer' ? '转交给' : '风险复查负责人'}
              <Select aria-label={draft.operation === 'transfer' ? '转交给' : '风险复查负责人'} disabled={formBlocked || detail.eligibleOwners.length === 0} filter id={`decision-owner-${action.id}`} optionList={detail.eligibleOwners.map(owner => ({ label: owner.name, value: owner.id }))} placeholder={detail.eligibleOwners.length === 0 ? '没有当前可处理负责人' : '选择当前负责人'} value={draft.ownerId ?? undefined} onChange={value => setDraft(current => ({ ...current, ownerId: String(value) }))} />
            </label> : null}
            {draft.operation === 'adopt_proposal' ? <label htmlFor={`decision-proposal-${action.id}`}>排期提案
              <Select aria-label="排期提案" disabled={formBlocked || detail.proposals.length === 0} filter id={`decision-proposal-${action.id}`} optionList={detail.proposals.map(proposal => ({ label: `${proposal.issueTitle} · ${proposal.status}`, value: proposal.id }))} placeholder={detail.proposals.length === 0 ? '没有此来源工作项可采纳的提案' : '选择精确提案'} value={draft.proposalId ?? undefined} onChange={value => setDraft(current => ({ ...current, proposalId: String(value) }))} />
            </label> : null}
            {draft.operation === 'accept_risk' ? <>
              <label htmlFor={`decision-scope-${action.id}`}>接受风险范围
                <TextArea disabled={formBlocked} id={`decision-scope-${action.id}`} maxLength={2000} onChange={scope => setDraft(current => ({ ...current, scope }))} placeholder="明确接受的边界、影响与不包含的事项。" required rows={3} value={draft.scope} />
              </label>
              <label htmlFor={`decision-review-at-${action.id}`}>风险复查时间
                <Input disabled={formBlocked} id={`decision-review-at-${action.id}`} onChange={nextCheckAt => setDraft(current => ({ ...current, nextCheckAt }))} required type="datetime-local" value={draft.nextCheckAt} />
              </label>
            </> : null}
          </div>
          {showFollowUpWarning ? <Banner bordered description="此处置会创建需要按时执行的后续检查。请先在下方项目策略中启用扫描；停用的策略不能承诺持续跟进。" fullMode={false} title="需要启用项目策略" type="warning" /> : null}
          {formError ? <Banner bordered description={formError} fullMode={false} title="处置未记录" type="danger" /> : null}
          <div className="agent-management__disposition-actions"><Button disabled={formBlocked || showFollowUpWarning} htmlType="submit" loading={dispose.isPending} size="small" theme="solid">记录处置</Button>{(requiresReload || workCommand.stale) ? null : <Button disabled={dispose.isPending} onClick={() => { setDraft(emptyDecisionDraft()); setFormError(null); }} size="small" theme="borderless">清空草稿</Button>}</div>
        </form>}
      </> : null}
    </section> : null}
  </article>;
}

function ClosureDetail({ closure }: { closure: NonNullable<DecisionItemView['closure']> }) {
  const summary = closure.kind === 'fact_verified' ? '已由当前事实验证（已解决）' : closure.kind === 'rejected' ? '已拒绝（未解决）' : closure.kind === 'risk_accepted' ? '风险已接受（未解决）' : '历史未知结案（未验证）';
  return <section className="agent-management__closure-detail" aria-label="结案记录">
    <h5>结案记录</h5>
    <p><strong>{summary}</strong></p>
    <p>原因：{closure.reason}</p>
    <dl>
      <div><dt>核验或结案时间</dt><dd>{formatDateTime(closure.verifiedAt)}</dd></div>
      <div><dt>来源版本</dt><dd>{closure.objectVersion ?? '无可用版本'}</dd></div>
      {closure.riskScope ? <div><dt>接受范围</dt><dd>{closure.riskScope}</dd></div> : null}
      {closure.reviewAt ? <div><dt>复查时间</dt><dd>{formatDateTime(closure.reviewAt)}</dd></div> : null}
    </dl>
    {closure.sourceRefs.length > 0 ? <p>事实引用：{closure.sourceRefs.join('；')}</p> : null}
  </section>;
}

function DecisionHistory({ events }: { events: DecisionItemDetailView['events'] }) {
  return <section className="agent-management__history" aria-label="不可变处置历史">
    <h5>不可变处置历史</h5>
    {events.length === 0 ? <p className="agent-assistant-muted">当前没有可显示的历史事件。</p> : <ol>{events.map(event => <li key={event.id}>
      <div><strong>{eventTypeLabel(event.type)}</strong><span>{formatDateTime(event.createdAt)}</span></div>
      <p>{event.fromStatus ? `${decisionStatusConfig[event.fromStatus].label} → ${decisionStatusConfig[event.toStatus].label}` : `进入${decisionStatusConfig[event.toStatus].label}`}</p>
      <p>{event.reason}</p>
    </li>)}</ol>}
  </section>;
}

function ManualDecisionCreator({ projectId, projectName }: { projectId: string; projectName: string }) {
  const { session } = useWorkspace();
  const workCommand = useWorkCommandEpoch();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ManualDecisionDraft>(emptyManualDraft);
  const [formError, setFormError] = useState<string | null>(null);
  const [requiresReload, setRequiresReload] = useState(false);
  const [sourceSearch, setSourceSearch] = useState('');
  const [sourcePage, setSourcePage] = useState(1);
  const issuesQuery = useQuery({
    queryKey: ['assistant', 'management', 'manual-issues', projectId, sourceSearch, sourcePage],
    queryFn: () => workApi.workItems({ projectId, mode: 'project', includeDescendants: false, status: [], assigneeId: null, assignmentStatus: null, overdue: false, priority: null, kind: null, search: sourceSearch, schedule: 'all', page: sourcePage, pageSize: 50 }),
    enabled: open && draft.objectType === 'issue',
  });
  const intakesQuery = useQuery({
    queryKey: ['assistant', 'management', 'manual-intakes', projectId],
    queryFn: () => workApi.intakes(projectId),
    enabled: open && draft.objectType === 'intake',
  });
  const ownersQuery = useQuery({
    queryKey: ['assistant', 'management', 'manual-owners', projectId],
    queryFn: () => workApi.projectMembers(projectId),
    enabled: open,
  });

  useEffect(() => {
    if (workCommand.stale) setRequiresReload(true);
  }, [workCommand.stale]);

  const ownerOptions = useMemo(() => (ownersQuery.data ?? [])
    .filter(member => member.active && member.role === 'manager' && (member.validUntil === null || new Date(member.validUntil).valueOf() > Date.now()))
    .map(member => ({ label: member.name, value: member.id })), [ownersQuery.data]);
  const sourceOptions = useMemo(() => {
    if (draft.objectType === 'issue') return (issuesQuery.data?.items ?? []).map(issue => ({ label: `${issue.title} · ${issue.status}`, value: issue.id }));
    if (draft.objectType === 'intake') return (intakesQuery.data ?? []).map(intake => ({ label: `${intake.title} · ${intake.status}`, value: intake.id }));
    return [{ label: projectName, value: projectId }];
  }, [draft.objectType, intakesQuery.data, issuesQuery.data?.items, projectId, projectName]);
  const sourceLoading = draft.objectType === 'issue' ? issuesQuery.isPending : draft.objectType === 'intake' ? intakesQuery.isPending : false;
  const sourceError = draft.objectType === 'issue' ? issuesQuery.error : draft.objectType === 'intake' ? intakesQuery.error : null;
  const create = useMutation({
    mutationFn: (input: DecisionCreateInput) => assistantApi.createManagementAction(projectId, session.csrfToken, input, workCommand.requireCurrent()),
    onSuccess: () => {
      setFormError(null);
      setDraft(emptyManualDraft());
      setOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'management', 'actions', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['assistant', 'management', 'overview', projectId] });
      Toast.success({ content: '人工决策已创建；它仍需后续事实核验，不能自动证明风险解除。', stack: true });
    },
    onError: error => {
      if (isApiClientError(error) && (error.code === 'MODULE_EPOCH_CHANGED' || error.code === 'MODULE_NOT_ENABLED')) {
        setRequiresReload(true);
      }
      setFormError(errorMessage(error, '无法创建人工决策。当前草稿已保留。'));
    },
  });

  function reloadSources() {
    setFormError(null);
    workCommand.captureCurrent();
    void Promise.all([issuesQuery.refetch(), intakesQuery.refetch(), ownersQuery.refetch()]).then(() => setRequiresReload(false));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (workCommand.stale || requiresReload) {
      setFormError('当前草稿需要明确重新读取候选项后才能提交；输入内容没有丢失。');
      return;
    }
    if (!draft.objectId || !sourceOptions.some(option => option.value === draft.objectId)) {
      setFormError('请从当前已获权的 Work 对象中选择来源。');
      return;
    }
    if (!draft.ownerId || !ownerOptions.some(option => option.value === draft.ownerId)) {
      setFormError('请选择当前有资格处理该决策的项目负责人。');
      return;
    }
    const title = draft.title.trim();
    const explanation = draft.explanation.trim();
    if (!title || !explanation) {
      setFormError('请填写决策标题和需要处理的事实说明。');
      return;
    }
    setFormError(null);
    create.mutate({ kind: draft.kind, objectType: draft.objectType, objectId: draft.objectId, ownerId: draft.ownerId, title, explanation });
  }

  return <section className="agent-management__manual" aria-labelledby="manual-decision-heading">
    <div className="agent-management__section-heading"><div><h4 id="manual-decision-heading">手工创建决策</h4><p>只能选择当前项目中已获权的 Work 工作项、接单或项目本身；不能手填对象 ID 或绕过 Reports 权限。</p></div><Button aria-expanded={open} onClick={() => { setFormError(null); setOpen(current => !current); }} size="small" theme="outline">{open ? '收起创建表单' : '手工创建决策'}</Button></div>
    {open ? <form className="agent-management__manual-form" onSubmit={submit}>
      {workCommand.stale || requiresReload ? <Banner bordered closeIcon={null} description={<span>候选对象、负责人和输入草稿已保留；不会自动提交或重放。<Button disabled={issuesQuery.isFetching || intakesQuery.isFetching || ownersQuery.isFetching || create.isPending} onClick={reloadSources} size="small" theme="borderless">重新读取候选项并保留草稿</Button></span>} fullMode={false} title={workCommand.stale ? 'Work 能力已变更' : '候选项需要重新读取'} type="warning" /> : null}
      {sourceError ? <Banner bordered description={errorMessage(sourceError, '无法读取来源对象')} fullMode={false} title="来源对象不可用" type="danger" /> : null}
      {ownersQuery.isError ? <Banner bordered description={errorMessage(ownersQuery.error, '无法读取负责人')} fullMode={false} title="负责人不可用" type="danger" /> : null}
      <div className="agent-management__manual-fields">
        <label htmlFor="manual-decision-source-type">来源类型
          <Select aria-label="来源类型" disabled={create.isPending || workCommand.stale || requiresReload} id="manual-decision-source-type" optionList={[{ label: 'Work 工作项', value: 'issue' }, { label: 'Work 接单', value: 'intake' }, { label: '当前项目（容量）', value: 'project' }]} value={draft.objectType} onChange={value => {
            const objectType = value as ManualSourceType;
            setDraft(current => ({ ...current, objectType, kind: manualKindsBySource[objectType][0].value, objectId: null }));
          }} />
        </label>
        {draft.objectType === 'issue' ? <label htmlFor="manual-decision-source-search">搜索工作项
          <Input disabled={create.isPending || workCommand.stale || requiresReload} id="manual-decision-source-search" onChange={value => { setSourceSearch(value); setSourcePage(1); setDraft(current => ({ ...current, objectId: null })); }} placeholder="按标题搜索全部已获权工作项" value={sourceSearch} />
        </label> : null}
        <label htmlFor="manual-decision-source">来源对象
          <Select aria-label="来源对象" disabled={create.isPending || workCommand.stale || requiresReload || sourceLoading} filter id="manual-decision-source" loading={sourceLoading} optionList={sourceOptions} placeholder={sourceLoading ? '正在读取对象' : '选择当前来源对象'} value={draft.objectId ?? undefined} onChange={value => setDraft(current => ({ ...current, objectId: String(value) }))} />
        </label>
        {draft.objectType === 'issue' && issuesQuery.data ? <div className="agent-management__disposition-actions">
          <span>共 {issuesQuery.data.total} 项 · 第 {sourcePage} 页</span>
          <Button disabled={sourcePage <= 1 || issuesQuery.isFetching || create.isPending} onClick={() => { setSourcePage(current => current - 1); setDraft(current => ({ ...current, objectId: null })); }} size="small">上一页</Button>
          <Button disabled={sourcePage * 50 >= issuesQuery.data.total || issuesQuery.isFetching || create.isPending} onClick={() => { setSourcePage(current => current + 1); setDraft(current => ({ ...current, objectId: null })); }} size="small">下一页</Button>
        </div> : null}
        <label htmlFor="manual-decision-kind">决策类型
          <Select aria-label="决策类型" disabled={create.isPending || workCommand.stale || requiresReload} id="manual-decision-kind" optionList={manualKindsBySource[draft.objectType]} value={draft.kind} onChange={value => setDraft(current => ({ ...current, kind: value as DecisionCreateInput['kind'] }))} />
        </label>
        <label htmlFor="manual-decision-owner">当前处理负责人
          <Select aria-label="当前处理负责人" disabled={create.isPending || workCommand.stale || requiresReload || ownersQuery.isPending || ownerOptions.length === 0} filter id="manual-decision-owner" loading={ownersQuery.isPending} optionList={ownerOptions} placeholder={ownerOptions.length === 0 ? '没有当前合格负责人' : '选择当前负责人'} value={draft.ownerId ?? undefined} onChange={value => setDraft(current => ({ ...current, ownerId: String(value) }))} />
        </label>
      </div>
      <div className="agent-management__manual-fields agent-management__manual-fields--wide">
        <label htmlFor="manual-decision-title">决策标题
          <Input disabled={create.isPending || workCommand.stale || requiresReload} id="manual-decision-title" maxLength={300} onChange={title => setDraft(current => ({ ...current, title }))} placeholder="简要描述需要判断或处理的风险" required value={draft.title} />
        </label>
        <label htmlFor="manual-decision-explanation">事实说明
          <TextArea disabled={create.isPending || workCommand.stale || requiresReload} id="manual-decision-explanation" maxLength={6000} onChange={explanation => setDraft(current => ({ ...current, explanation }))} placeholder="说明已知事实、影响和为什么需要人工决策。手工记录不是风险已解除的证据。" required rows={4} value={draft.explanation} />
        </label>
      </div>
      {formError ? <Banner bordered description={formError} fullMode={false} title="人工决策未创建" type="danger" /> : null}
      <div className="agent-management__disposition-actions"><Button disabled={create.isPending || workCommand.stale || requiresReload || sourceLoading || ownersQuery.isPending} htmlType="submit" loading={create.isPending} size="small" theme="solid">创建人工决策</Button><Button disabled={create.isPending} onClick={() => { setDraft(emptyManualDraft()); setFormError(null); }} size="small" theme="borderless">清空草稿</Button></div>
    </form> : null}
  </section>;
}
