import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { FormApi } from "@douyinfe/semi-ui/lib/es/form/interface";
import { Banner, Button, Dropdown, Form, Modal, Toast, Tooltip } from "@douyinfe/semi-ui";
import { IconAlertCircle, IconChevronDown, IconTickCircle } from "@douyinfe/semi-icons";
import type { IssueTransitionOption, IssueTransitionsView, WorkScenario } from "@yfp/contracts";
import { useWorkspace } from "@/components/workspace";
import { usePanelDraft } from "@/components/workspace-panel";
import { useBoardMoves } from "@/components/board-moves";
import { TransitionBlockersDialog } from "@/components/transition-blockers";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import { useProjectWorkflow } from "@/lib/work-workflow";
import { type IssueResponseInput, type ProjectMemberDuty, type WorkItem, workApi } from "@/lib/work-api";
import { issueError } from "./shared";

type ReasonValues = { reason?: string };
type SimpleAssignmentValues = { personId?: string; reason?: string };
type DependencyValues = { dependencies?: string };

export const forwardLabels = { start: "开始执行", submit: "提交验收", complete: "验收完成" } as const;

export function optionLabel(option: IssueTransitionOption, simple: boolean): string {
  switch (option.action) {
    case "start":
    case "submit": return option.isDefault ? forwardLabels[option.action] : `${forwardLabels[option.action]}（${option.statusName}）`;
    case "complete": return `${simple ? "完成" : "验收完成"}${option.isDefault ? "" : `（${option.statusName}）`}`;
    case "triage": return option.isDefault ? "完成分诊" : `完成分诊（${option.statusName}）`;
    case "cancel": return option.isDefault ? "终止工作项" : `终止为「${option.statusName}」`;
    case "move": return `移到「${option.statusName}」`;
    default: return option.statusName;
  }
}

/** Conditions about who the user is rather than the work: the step is not theirs to take, so it is not offered. */
export const actorBlockers = new Set(["ISSUE_ACCEPTANCE_REQUIRED", "DESIGNATED_ACCEPTOR_REQUIRED", "WORKFLOW_REVIEW_NOT_SUPPORTED"]);

/** The moves the server says the current user can make now; return and reopen ask for a reason in LifecycleActions. */
export function useIssueTransitions(item: WorkItem) {
  const { session, workAuthorizationEpoch } = useWorkspace();
  return useQuery({
    queryKey: ["issue-transitions", item.id, item.rowVersion, session.person.id, workAuthorizationEpoch],
    queryFn: () => workApi.issueTransitions(item.id),
  });
}

/** The moves offered here (return and reopen ask for a reason elsewhere), the main forward step, and the step waiting on conditions. */
export function nextSteps(item: WorkItem, transitions: IssueTransitionsView | undefined) {
  const options = (transitions?.version === item.rowVersion ? transitions.options : []).filter(option => option.action !== "return" && option.action !== "reopen" && option.action !== null);
  const forward = options.filter(option => option.action === "triage" || option.action === "start" || option.action === "submit" || option.action === "complete");
  const main = forward.find(option => option.available && option.isDefault) ?? forward.find(option => option.available);
  // The next step the user would take but for unmet conditions: it stays on show and lists them when clicked.
  const waiting = main ? undefined : forward.find(option => option.isDefault && option.blockers.length > 0 && !option.blockers.some(blocker => actorBlockers.has(blocker.code)));
  return { options, forward, main, waiting };
}

/** "还差 N 项条件" under the current stage, listing what the next step lacks when clicked. */
export function NextStepGate({ item }: { item: WorkItem }) {
  const transitions = useIssueTransitions(item);
  const [open, setOpen] = useState(false);
  const { waiting } = nextSteps(item, transitions.data);
  if (!waiting) return null;
  const simple = item.workflow.preset === "simple";
  return <>
    <Button onClick={() => setOpen(true)} size="small" theme="borderless" type="warning">还差 {waiting.blockers.length} 项条件</Button>
    {open ? <TransitionBlockersDialog blockers={waiting.blockers} onClose={() => setOpen(false)} title={`「${optionLabel(waiting, simple)}」还差的条件`} /> : null}
  </>;
}

export function StatusActions({ item, onSaved, primary = false }: { item: WorkItem; onSaved: (next: WorkItem) => void; primary?: boolean }) {
  const { session } = useWorkspace();
  const simple = item.workflow.preset === "simple";
  const transitions = useIssueTransitions(item);
  // The same moves as the board: a handoff asks for its handler, note and fields first, and failures show as a toast.
  const moves = useBoardMoves(onSaved);
  const { options, forward, main, waiting } = nextSteps(item, transitions.data);
  const go = (option: IssueTransitionOption) => moves.perform(item, option);
  const failure = moves.reasonDialog;
  if (primary) {
    const claim = transitions.data?.version === item.rowVersion ? transitions.data.claim : null;
    const claimButton = claim?.available ? <Button loading={moves.saving} onClick={() => void moves.claim(item)} theme="solid">认领</Button> : null;
    if (main) return <>{claimButton}<Button loading={moves.saving} onClick={() => go(main)} theme={claimButton ? "outline" : "solid"}>{optionLabel(main, simple)}</Button>{failure}</>;
    // The step the user would take but for unmet conditions stays on show; clicking it lists what it lacks.
    if (waiting) return <>{claimButton}<Button onClick={() => go(waiting)} title={`还差 ${waiting.blockers.length} 项条件`}>{optionLabel(waiting, simple)}</Button>{failure}</>;
    if (claimButton) return <>{claimButton}{failure}</>;
    // An acceptor or manager waiting on the code gate sees why acceptance is not open yet.
    const gated = !simple && item.status === "review" && (item.acceptorId === session.person.id || options.some(option => option.action === "cancel" && option.available))
      ? forward.find(option => option.action === "complete" && option.isDefault && option.reason) : undefined;
    if (!gated) return failure;
    return <><Tooltip content={`${gated.reason} 请在“代码”里关联或刷新实际证据并完成指定评审；满足后再由指定验收人验收。`}><Button disabled>{optionLabel(gated, simple)}</Button></Tooltip>{failure}</>;
  }
  // Cancelling sits in the "···" menu of the detail header.
  const rest = options.filter(option => option.available && option !== main && option.action !== "cancel");
  if (!rest.length) return failure;
  return <div className="flex flex-col gap-2"><Dropdown clickToHide position="bottomLeft" trigger="click" render={<Dropdown.Menu>{rest.map(option => <Dropdown.Item key={option.statusId} onClick={() => go(option)}>{optionLabel(option, simple)}</Dropdown.Item>)}</Dropdown.Menu>}><Button disabled={moves.saving} icon={<IconChevronDown />} theme="outline">变更状态</Button></Dropdown>{failure}</div>;
}


/** A small dialog asking for one reason, the confirmation of steps that must say why. */
function ReasonDialog({ title, description, label, placeholder, submitLabel, pending, error, onSubmit, onClose, draftKey, danger = false, children }: {
  title: string; description?: ReactNode; label: string; placeholder?: string; submitLabel: string; pending: boolean; error: string | null;
  onSubmit: (reason: string) => void; onClose: () => void; draftKey: string; danger?: boolean; children?: ReactNode;
}) {
  const [dirty, setDirty] = useState(false);
  const [missing, setMissing] = useState(false);
  const markClean = usePanelDraft(draftKey, dirty);
  const close = () => { setDirty(false); markClean(); onClose(); };
  return <Modal bodyStyle={modalBodyStyle} footer={null} onCancel={pending ? undefined : close} title={title} visible width="min(480px, calc(100vw - 32px))">
    <Form<ReasonValues> autoScrollToError className="work-detail-dialog" onSubmitFail={focusFirstInvalidField} onValueChange={() => { setDirty(true); setMissing(false); }} onSubmit={values => {
      const reason = String(values.reason ?? "").trim();
      if (!reason) return setMissing(true);
      onSubmit(reason);
    }}>
      {description ? <p className="work-detail-dialog__hint">{description}</p> : null}
      {children}
      <Form.TextArea autoFocus field="reason" label={label} maxLength={2000} placeholder={placeholder} rows={4} rules={[{ required: true, message: `请填写${label}。` }]} />
      {missing ? <Banner bordered closeIcon={null} description={`请填写${label}。`} fullMode={false} type="warning" /> : null}
      {error ? <Banner bordered closeIcon={null} description={error} fullMode={false} title="没有完成" type="danger" /> : null}
      <div className="work-detail-dialog__actions">
        <Button disabled={pending} onClick={close} theme="borderless">取消</Button>
        <Button htmlType="submit" loading={pending} theme="solid" type={danger ? "danger" : "primary"}>{submitLabel}</Button>
      </div>
    </Form>
  </Modal>;
}

/** The assignee's answer to a pending assignment: accept, or report a conflict with a reason. */
export function AssignmentResponse({ item, onSaved }: { item: WorkItem; onSaved: (next: WorkItem) => void }) {
  const { session } = useWorkspace();
  const [params] = useSearchParams();
  const pending = item.assigneeId === session.person.id && item.assignmentStatus === "pending_ack";
  // A Feishu card's "反馈冲突" opens the page here with the dialog already open, once.
  const [conflict, setConflict] = useState(() => pending && params.get("intent") === "report-conflict" && Number(params.get("version")) === item.rowVersion);
  const [error, setError] = useState<string | null>(null);
  const respond = useMutation({ mutationFn: (input: IssueResponseInput) => workApi.respondToIssue(item.id, input, session.csrfToken) });
  if (!pending) return null;
  const answer = (input: IssueResponseInput) => {
    setError(null);
    respond.mutate(input, { onSuccess: updated => { setConflict(false); onSaved(updated); }, onError: reason => setError(issueError(reason, "无法处理安排反馈")) });
  };
  return <>
    <Button icon={<IconTickCircle />} loading={respond.isPending && !conflict} onClick={() => answer({ version: item.rowVersion, response: "accept", note: "" })} theme="solid">接受安排</Button>
    <Button icon={<IconAlertCircle />} onClick={() => { setError(null); setConflict(true); }}>反馈冲突</Button>
    {error && !conflict ? <span className="work-detail-next__error">{error}</span> : null}
    {conflict ? <ReasonDialog description="说明哪里冲突（时间、容量、依赖……），项目管理员会据此重新安排。" draftKey={`assignment:${item.id}`} error={error} label="冲突原因"
      onClose={() => setConflict(false)} onSubmit={note => answer({ version: item.rowVersion, response: "conflict", note })} pending={respond.isPending} submitLabel="提交冲突" title="反馈安排冲突" /> : null}
  </>;
}

/** Simple collaboration: the manager names who does the work, with a reason; they confirm before starting. */
export function SimpleAssignButton({ item, people, onSaved }: { item: WorkItem; people: ProjectMemberDuty[]; onSaved: (next: WorkItem) => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button onClick={() => setOpen(true)} theme="solid">{item.assigneeId ? "重新分派" : "直接分派"}</Button>
    {open ? <SimpleAssignDialog item={item} onClose={() => setOpen(false)} onSaved={onSaved} people={people} /> : null}
  </>;
}

function SimpleAssignDialog({ item, people, onSaved, onClose }: { item: WorkItem; people: ProjectMemberDuty[]; onSaved: (next: WorkItem) => void; onClose: () => void }) {
  const { session } = useWorkspace();
  const scope = useProjectWorkflow(item.projectId).data?.handlerScope;
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const markClean = usePanelDraft(`simple-assignment:${item.id}`, dirty);
  const assign = useMutation({ mutationFn: (input: { personId: string; reason: string }) => workApi.assignSimpleIssue(item.id, { version: item.rowVersion, ...input }, session.csrfToken) });
  const peopleOptions = people
    .filter(person => person.active && (scope === "open" || person.duties.includes("executor")))
    .map(person => ({ value: person.id, label: `${person.jobTitle ? `${person.name} · ${person.jobTitle}` : person.name}${person.acceptingWork ? "" : "（暂停接单）"}` }));
  const formApi = useRef<FormApi<SimpleAssignmentValues> | null>(null);
  const recommendations = useQuery({ queryKey: ["candidates", item.id, item.rowVersion], queryFn: () => workApi.candidates(item.projectId, item.id), staleTime: 30_000 });
  const top = (recommendations.data ?? []).filter(candidate => candidate.eligible).slice(0, 3);
  const close = () => { setDirty(false); markClean(); onClose(); };
  return <Modal bodyStyle={modalBodyStyle} footer={null} onCancel={assign.isPending ? undefined : close} title={item.assigneeId ? "重新分派" : "直接分派"} visible width="min(560px, calc(100vw - 32px))">
    <Form<SimpleAssignmentValues> autoScrollToError className="work-detail-dialog" getFormApi={api => { formApi.current = api; }} onSubmitFail={focusFirstInvalidField} initValues={{ personId: item.assigneeId ?? "", reason: "" }} onValueChange={() => setDirty(true)} onSubmit={values => {
      const personId = String(values.personId ?? "");
      const reason = String(values.reason ?? "").trim();
      if (!personId || !reason) return setError("请选择实际负责人并填写分派原因。");
      setError(null);
      assign.mutate({ personId, reason }, { onSuccess: updated => { close(); onSaved(updated); }, onError: failure => setError(issueError(failure, "无法分派；请核对工作项状态、成员资格和最新版本。")) });
    }}>
      <p className="work-detail-dialog__hint">简洁协作不会创建工时、容量或审核记录。实际负责人会收到确认通知，确认后才可开始并完成。</p>
      {top.length > 0 ? <div className="assignment-recommendations" aria-label="推荐人选">
        <span className="assignment-recommendations__title">推荐</span>
        {top.map(candidate => <button className="assignment-recommendations__item" key={candidate.person.id} onClick={() => {
          formApi.current?.setValue("personId", candidate.person.id);
          if (!formApi.current?.getValue("reason")) formApi.current?.setValue("reason", candidate.fit.reasons.slice(0, 2).join("；"));
          setDirty(true);
        }} type="button">
          <strong>{candidate.person.name}</strong>
          <span>{[candidate.profile.positionName, candidate.profile.gradeName].filter(Boolean).join(" · ")}</span>
          <small>{candidate.fit.reasons.slice(0, 2).join("；") || "暂无匹配信息"}</small>
        </button>)}
      </div> : null}
      <Form.Select field="personId" filter label="实际负责人" optionList={peopleOptions} rules={[{ required: true, message: "请选择实际负责人。" }]} style={{ width: "100%" }} />
      <Form.TextArea field="reason" label="分派原因" maxLength={2000} rows={3} rules={[{ required: true, message: "请填写分派原因。" }]} />
      {error ? <Banner bordered closeIcon={null} description={error} fullMode={false} title="无法分派" type="danger" /> : null}
      <div className="work-detail-dialog__actions"><Button disabled={assign.isPending} onClick={close} theme="borderless">取消</Button><Button htmlType="submit" loading={assign.isPending} theme="solid">发送确认</Button></div>
    </Form>
  </Modal>;
}

export function needsWorkflowMigration(item: WorkItem, scenario: WorkScenario): boolean {
  return item.workflow.preset !== scenario.preset || item.workflow.scenarioVersion !== scenario.version;
}

export function WorkflowMigrationDialog({ item, scenario, onSaved, onClose }: { item: WorkItem; scenario: WorkScenario; onSaved: (next: WorkItem) => void; onClose: () => void }) {
  const { session } = useWorkspace();
  const [error, setError] = useState<string | null>(null);
  const [target] = useState({ version: item.rowVersion, scenarioVersion: scenario.version });
  const migrate = useMutation({ mutationFn: (reason: string) => workApi.migrateIssueWorkflow(item.id, { ...target, reason }, session.csrfToken) });
  return <ReasonDialog description={`改用当前${scenario.preset === "simple" ? "简洁协作" : "严格安排"}配置 v${target.scenarioVersion}。只有尚未分派、承诺或开始的待分诊、待规划工作项可以迁移，其余会被拒绝并保留原有记录。`}
    draftKey={`workflow-migration:${item.id}`} error={error} label="迁移原因" onClose={onClose} pending={migrate.isPending} submitLabel="确认迁移" title="迁移至当前流程"
    onSubmit={reason => { setError(null); migrate.mutate(reason, { onSuccess: updated => { onClose(); onSaved(updated); }, onError: failure => setError(issueError(failure, "无法迁移流程")) }); }} />;
}

export function BlockDialog({ item, onSaved, onClose }: { item: WorkItem; onSaved: (next: WorkItem) => void; onClose: () => void }) {
  const { session } = useWorkspace();
  const [error, setError] = useState<string | null>(null);
  const [version] = useState(item.rowVersion);
  const save = useMutation({ mutationFn: (reason: string) => workApi.setIssueBlocked(item.id, { version, reason }, session.csrfToken) });
  return <ReasonDialog description="说明卡在哪里、需要谁帮忙。工作项会显示“已阻塞”，直到解除。" draftKey={`block:${item.id}`} error={error} label="阻塞原因"
    onClose={onClose} pending={save.isPending} placeholder="例如：等运维开通推流端口 1935" submitLabel="记录阻塞" title="记录阻塞"
    onSubmit={reason => { setError(null); save.mutate(reason, { onSuccess: updated => { onClose(); onSaved(updated); }, onError: failure => setError(issueError(failure, "无法记录阻塞")) }); }} />;
}

export function UnblockButton({ item, onSaved }: { item: WorkItem; onSaved: (next: WorkItem) => void }) {
  const { session } = useWorkspace();
  const save = useMutation({ mutationFn: () => workApi.setIssueBlocked(item.id, { version: item.rowVersion, reason: null }, session.csrfToken) });
  return <Button loading={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onSaved, onError: reason => Toast.error(issueError(reason, "无法解除阻塞")) })} size="small">解除阻塞</Button>;
}

export function DependencyDialog({ item, onSaved, onClose }: { item: WorkItem; onSaved: (next: WorkItem) => void; onClose: () => void }) {
  const { session } = useWorkspace();
  const [version] = useState(item.rowVersion);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const markClean = usePanelDraft(`issue-dependencies:${item.id}`, dirty);
  const save = useMutation({ mutationFn: (dependencies: Array<{ dependsOnIssueId: string; kind: "blocks" | "relates" }>) => workApi.setIssueDependencies(item.id, { version, dependencies }, session.csrfToken) });
  const close = () => { setDirty(false); markClean(); onClose(); };
  function submit(values: DependencyValues) {
    const uniqueIds = new Set<string>();
    const dependencies: Array<{ dependsOnIssueId: string; kind: "blocks" | "relates" }> = [];
    for (const line of String(values.dependencies ?? "").split("\n")) {
      const entry = line.trim();
      if (!entry) continue;
      const [dependsOnIssueId, relationship] = entry.split(/\s+/);
      if (!dependsOnIssueId || (relationship !== "blocks" && relationship !== "relates")) return setError("每行请输入“工作项 ID blocks”或“工作项 ID relates”。");
      if (dependsOnIssueId === item.id || uniqueIds.has(dependsOnIssueId)) return setError("依赖不能指向自身，且每个工作项只能出现一次。");
      uniqueIds.add(dependsOnIssueId);
      dependencies.push({ dependsOnIssueId, kind: relationship });
    }
    setError(null);
    save.mutate(dependencies, { onSuccess: updated => { close(); onSaved(updated); }, onError: reason => setError(issueError(reason, "无法更新依赖；请核对工作项 ID 和访问范围。")) });
  }
  return <Modal bodyStyle={modalBodyStyle} footer={null} onCancel={save.isPending ? undefined : close} title="调整依赖" visible width="min(560px, calc(100vw - 32px))">
    <Form<DependencyValues> autoScrollToError className="work-detail-dialog" initValues={{ dependencies: item.dependencySummaries.map(dependency => `${dependency.id} ${dependency.kind}`).join("\n") }} onSubmitFail={focusFirstInvalidField} onValueChange={() => setDirty(true)} onSubmit={submit}>
      <p className="work-detail-dialog__hint">每行一个：工作项 ID 加 blocks（它阻塞本项）或 relates（相关）。</p>
      <Form.TextArea field="dependencies" label="依赖工作项" maxLength={8000} placeholder={"工作项 ID blocks\n工作项 ID relates"} rows={Math.max(4, item.dependencySummaries.length + 2)} />
      {error ? <Banner bordered closeIcon={null} description={error} fullMode={false} title="未保存依赖" type="danger" /> : null}
      <div className="work-detail-dialog__actions"><Button disabled={save.isPending} onClick={close} theme="borderless">取消</Button><Button htmlType="submit" loading={save.isPending} theme="solid">保存依赖</Button></div>
    </Form>
  </Modal>;
}

/** Sending back, returning for rework and reopening: what the server offers the current user now. */
export function useLifecycleSteps(item: WorkItem, onSaved: (next: WorkItem) => void, sendBackRequested: boolean) {
  const transitions = useIssueTransitions(item);
  const moves = useBoardMoves(onSaved);
  const current = transitions.data?.version === item.rowVersion ? transitions.data : null;
  const offered = current?.options ?? [];
  const back = current?.sendBack?.available ? current.sendBack : null;
  // The Feishu card's "打回" opens the page here; ask for the reason straight away, once.
  const [askedFromLink, setAskedFromLink] = useState(false);
  useEffect(() => {
    if (sendBackRequested && back && !askedFromLink) {
      setAskedFromLink(true);
      moves.sendBack(item, back);
    }
  }, [sendBackRequested, back, askedFromLink, moves, item]);
  // Sending back from review to where the work came from covers a return.
  const returnable = !(back && back.stage === "active") && offered.some(option => option.action === "return" && option.available);
  // A terminated item is restored by the main action, with its own reason dialog.
  const reopenable = item.status !== "cancelled" && offered.some(option => option.action === "reopen" && option.available);
  return { back, returnable, reopenable, sendBack: () => back && moves.sendBack(item, back), dialogs: moves.reasonDialog };
}

export function ReturnOrReopenDialog({ item, kind, onSaved, onClose }: { item: WorkItem; kind: "return" | "reopen"; onSaved: (next: WorkItem) => void; onClose: () => void }) {
  const { session } = useWorkspace();
  const [error, setError] = useState<string | null>(null);
  const [version] = useState(item.rowVersion);
  const mutation = useMutation({ mutationFn: (reason: string) => kind === "return"
    ? workApi.returnIssue(item.id, { version, reason }, session.csrfToken)
    : workApi.reopenIssue(item.id, { version, reason }, session.csrfToken) });
  return <ReasonDialog danger={kind === "return"} description={kind === "return" ? "工作项会回到执行中，由负责人返工。" : "工作项会重新打开，回到流程中。"} draftKey={`lifecycle:${item.id}`} error={error} label="原因"
    onClose={onClose} pending={mutation.isPending} submitLabel={kind === "return" ? "确认退回" : "确认重新打开"} title={kind === "return" ? "退回返工" : "重新打开"}
    onSubmit={reason => { setError(null); mutation.mutate(reason, { onSuccess: updated => { onClose(); onSaved(updated); }, onError: failure => setError(issueError(failure, "无法执行该操作")) }); }} />;
}
