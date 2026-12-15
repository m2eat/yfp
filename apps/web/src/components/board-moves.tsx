import { useState } from "react";
import { Button, Dropdown, Form, Modal, Spin, Toast } from "@douyinfe/semi-ui";
import { IconMore } from "@douyinfe/semi-icons";
import { useQuery } from "@tanstack/react-query";
import { issueCancelReasonLabels, issueCancelReasons, type HandoffInput, type IssueCancellationInput, type IssueCancelReason, type IssueTransitionOption, type IssueTransitionsView, type TransitionBlocker } from "@yfp/contracts";

import { formFilledBlockers, TransitionBlockersDialog, transitionBlockers } from "@/components/transition-blockers";
import { useWorkspace } from "@/components/workspace";
import { workApi, type IssueTransitionInput, type WorkItem } from "@/lib/work-api";
import { modalBodyStyle } from "@/lib/form";
import { roleName, useProjectWorkflow } from "@/lib/work-workflow";
import { roleOptions, roleOptionsHint } from "@/lib/role-eligibility";
import { MissingDutyFix, missingDuties } from "@/components/missing-duty-fix";

export const actionVerbs: Record<NonNullable<IssueTransitionOption["action"]>, string> = {
  triage: "完成分诊，移到", start: "开始执行", submit: "提交验收", complete: "完成", cancel: "终止为", return: "退回到", reopen: "重新打开到", move: "移到",
};

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

type MoveExtra = { reason?: string; handoff?: HandoffInput; cascadeChildren?: boolean; cancellation?: IssueCancellationInput };
type SendBackTarget = NonNullable<IssueTransitionsView["sendBack"]>;
type HandoffValues = { reason?: string; handlerId?: string; note?: string; cancelReason?: IssueCancelReason; cancelNote?: string } & Record<`field:${string}`, string | undefined>;

/** The reasons a termination can give, for a select. */
export const cancelReasonOptions = issueCancelReasons.map(reason => ({ value: reason, label: issueCancelReasonLabels[reason] }));

/** A move asks first when it terminates the work (a reason is required), needs a reason, a handler nobody holds yet, a note or entry fields. */
function needsForm(option: IssueTransitionOption): boolean {
  return option.action === "cancel" || option.needsReason || Boolean(option.handoff?.mustChoose) || option.requiresNote || option.entryFields.length > 0;
}

/** The termination reason fields of a form: a reason, and an explanation required for "other". */
export function CancelReasonFields({ reason }: { reason: IssueCancelReason | undefined }) {
  return <>
    <Form.Select field="cancelReason" label="终止原因" optionList={cancelReasonOptions} placeholder="选择原因" rules={[{ required: true, message: "请选择终止原因。" }]} style={{ width: "100%" }} />
    <Form.TextArea field="cancelNote" label="说明" maxLength={500} placeholder={reason === "other" ? "说明为什么终止" : "可选，如重复的是哪一项"} rows={2}
      rules={reason === "other" ? [{ required: true, message: "选择“其他”时请说明原因。" }] : []} />
  </>;
}

/** The termination a form's values describe, or undefined when the reason is missing or "other" lacks an explanation. */
export function cancellationFrom(values: { cancelReason?: IssueCancelReason; cancelNote?: string }): IssueCancellationInput | undefined {
  const note = String(values.cancelNote ?? "").trim();
  if (!values.cancelReason || (values.cancelReason === "other" && !note)) return undefined;
  return { reason: values.cancelReason, ...note ? { note } : {} };
}

/** What a move into a status must carry, asked for in one small form; cancelling leaves the card where it was. */
function HandoffDialog({ item, option, saving, onSubmit, onCancel }: {
  item: WorkItem; option: IssueTransitionOption; saving: boolean; onSubmit: (extra: MoveExtra) => void; onCancel: () => void;
}) {
  const workflow = useProjectWorkflow(item.projectId);
  const role = option.handoff?.role;
  const members = useQuery({ queryKey: ["project-members", item.projectId], queryFn: () => workApi.projectMembers(item.projectId), enabled: Boolean(role) });
  const manager = Boolean(workflow.data?.canEdit);
  const scope = workflow.data?.handlerScope;
  const candidates = roleOptions(members.data, role, scope, { manager });
  const roleLabel = role ? roleName(workflow.data, role) : "";
  // The reason of a return or reopen is its note.
  const asksNote = !option.needsReason && (option.requiresNote || Boolean(option.handoff));
  const cancelling = option.action === "cancel";
  const [cancelReason, setCancelReason] = useState<IssueCancelReason | undefined>(undefined);
  return <Modal bodyStyle={modalBodyStyle} centered closable={!saving} footer={null} maskClosable={!saving} onCancel={onCancel}
    title={`${actionVerbs[option.action!]}「${option.statusName}」`} visible width="min(480px, calc(100vw - 32px))">
    <Form<HandoffValues> initValues={{ handlerId: option.handoff?.personId ?? undefined }} onValueChange={values => setCancelReason(values.cancelReason)} onSubmit={values => {
      const reason = String(values.reason ?? "").trim();
      if (option.needsReason && !reason) return;
      const cancellation = cancelling ? cancellationFrom(values) : undefined;
      if (cancelling && !cancellation) return;
      const note = String(values.note ?? "").trim();
      const fields = Object.fromEntries(option.entryFields.map(label => [label, String(values[`field:${label}`] ?? "").trim()]));
      const handlerId = values.handlerId && values.handlerId !== option.handoff?.personId ? values.handlerId : undefined;
      const handoff: HandoffInput = { ...handlerId ? { handlerId } : {}, ...note ? { note } : {}, ...option.entryFields.length ? { fields } : {} };
      onSubmit({ ...reason ? { reason } : {}, ...Object.keys(handoff).length ? { handoff } : {}, ...cancellation ? { cancellation } : {} });
    }}>
      {cancelling ? <CancelReasonFields reason={cancelReason} /> : null}
      {option.needsReason ? <Form.TextArea field="reason" label="原因" maxLength={2000} rows={3} rules={[{ required: true, message: "请填写原因。" }]} /> : null}
      {role ? <Form.Select extraText={option.handoff?.claimable && !option.handoff.personId
        ? `不指定时进入待认领，${scope === "open" ? "项目成员都可以认领" : `由设为可担任「${roleLabel}」的成员认领`}。`
        : roleOptionsHint(roleLabel, scope, manager)}
        field="handlerId" filter label={roleLabel} loading={members.isPending} optionList={candidates}
        placeholder={`选择${roleLabel}`} rules={option.handoff?.mustChoose ? [{ required: true, message: `请指定${roleLabel}。` }] : []} style={{ width: "100%" }} /> : null}
      {asksNote ? <Form.TextArea field="note" label="附言" maxLength={2000} rows={2} placeholder="交接时需要知道的事"
        rules={option.requiresNote ? [{ required: true, message: "请填写附言。" }] : []} /> : null}
      {option.entryFields.map(label => <Form.Input field={`field:${label}`} key={label} label={label} maxLength={500} rules={[{ required: true, message: `请填写${label}。` }]} />)}
      <div className="flex justify-end gap-2">
        <Button disabled={saving} onClick={onCancel} theme="borderless">取消</Button>
        <Button htmlType="submit" loading={saving} theme="solid">确认</Button>
      </div>
    </Form>
  </Modal>;
}

/**
 * Moves board cards with the same commands as the detail page: the server's options say which statuses accept the card,
 * moves that need a reason or a handoff ask first, and a move within a stage can be undone right after.
 */
/** A handoff refused because the person may not take the role yet; a project manager can let them and retry. */
function DutyRefusalDialog({ item, error, onClose, onFixed }: { item: WorkItem; error: unknown; onClose: () => void; onFixed: () => void }) {
  const workflow = useProjectWorkflow(item.projectId);
  return <Modal centered footer={null} onCancel={onClose} title={`「${item.title}」未能移交`} visible width="min(480px, calc(100vw - 32px))">
    <p className="mb-4 text-sm">{errorText(error, "此人不能担任该角色")}</p>
    <div className="flex flex-wrap justify-end gap-2">
      <Button onClick={onClose} theme="borderless">关闭</Button>
      <MissingDutyFix error={error} manager={Boolean(workflow.data?.canEdit)} onFixed={onFixed} projectId={item.projectId} />
    </div>
  </Modal>;
}

export function useBoardMoves(onMoved: (item: WorkItem) => void) {
  const { session } = useWorkspace();
  const [asking, setAsking] = useState<{ item: WorkItem; option: IssueTransitionOption; cascadeChildren?: boolean } | null>(null);
  const [cascading, setCascading] = useState<{ item: WorkItem; option: IssueTransitionOption } | null>(null);
  const [sendingBack, setSendingBack] = useState<{ item: WorkItem; target: SendBackTarget } | null>(null);
  const [blocked, setBlocked] = useState<{ title: string; blockers: TransitionBlocker[] } | null>(null);
  const [saving, setSaving] = useState(false);
  const [dutyRefusal, setDutyRefusal] = useState<{ item: WorkItem; option: IssueTransitionOption; extra: MoveExtra; error: unknown } | null>(null);

  const send = (item: WorkItem, option: IssueTransitionOption, extra: MoveExtra): Promise<WorkItem> => {
    const version = item.rowVersion;
    const handoff = extra.handoff;
    switch (option.action) {
      case "move": return workApi.moveIssueStatus(item.id, { version, statusId: option.statusId, ...handoff ? { handoff } : {} }, session.csrfToken);
      case "return": return workApi.returnIssue(item.id, { version, reason: extra.reason!, statusId: option.statusId, ...handoff ? { handoff: { handlerId: handoff.handlerId, fields: handoff.fields } } : {} }, session.csrfToken);
      case "reopen": return workApi.reopenIssue(item.id, { version, reason: extra.reason!, statusId: option.statusId }, session.csrfToken);
      default: return workApi.transitionIssue(item.id, {
        version, status: option.stage as IssueTransitionInput["status"], statusId: option.statusId, ...handoff ? { handoff } : {},
        ...extra.cascadeChildren ? { cascadeChildren: true } : {}, ...extra.cancellation ? { cancellation: extra.cancellation } : {},
      }, session.csrfToken);
    }
  };

  const run = async (item: WorkItem, option: IssueTransitionOption, extra: MoveExtra = {}) => {
    setSaving(true);
    try {
      const moved = await send(item, option, extra);
      onMoved(moved);
      // After a handoff the work is someone else's to move, so only a move that kept the handler can be taken back.
      const undo = option.action === "move" && moved.handlerId === item.handlerId ? async () => {
        try {
          onMoved(await workApi.moveIssueStatus(moved.id, { version: moved.rowVersion, statusId: item.statusId }, session.csrfToken));
        } catch (error) {
          Toast.error(errorText(error, "撤销失败，工作项可能已被修改"));
        }
      } : null;
      Toast.success({
        // Long enough to reach the undo button.
        duration: undo ? 8 : 3,
        content: <span className="inline-flex items-center gap-2">「{moved.title}」已到「{moved.statusName}」{undo ? <Button onClick={() => void undo()} size="small" theme="borderless">撤销</Button> : null}</span>,
      });
    } catch (error) {
      onMoved(item);
      const blockers = transitionBlockers(error);
      if (blockers) setBlocked({ title: `「${item.title}」暂不能${actionVerbs[option.action!]}「${option.statusName}」`, blockers });
      else if (missingDuties(error).size > 0) setDutyRefusal({ item, option, extra, error });
      else Toast.error(errorText(error, "无法变更状态，请刷新后重试"));
    } finally {
      setSaving(false);
    }
  };

  const perform = async (item: WorkItem, option: IssueTransitionOption) => {
    const title = `「${item.title}」暂不能${option.action ? actionVerbs[option.action] : "移到"}「${option.statusName}」`;
    if (!option.available) {
      if (option.blockers?.length) setBlocked({ title, blockers: option.blockers });
      else Toast.warning(option.reason ?? "不能移到这个状态");
      return;
    }
    // Checked again just before moving: what the listing showed may be out of date. The move's form covers note and fields.
    const check = await workApi.checkTransition(item.id, { statusId: option.statusId }).catch(() => null);
    const missing = check?.version === item.rowVersion ? check.blockers.filter(blocker => !formFilledBlockers.has(blocker.code)) : [];
    if (missing.length > 0) {
      onMoved(item);
      setBlocked({ title, blockers: missing });
      return;
    }
    // Cancelling an item with unfinished children asks whether they go too.
    if (option.action === "cancel" && item.children.total > item.children.closed) setCascading({ item, option });
    else proceed(item, option);
  };

  const proceed = (item: WorkItem, option: IssueTransitionOption, cascadeChildren?: boolean) => {
    if (needsForm(option)) setAsking({ item, option, cascadeChildren });
    else void run(item, option, cascadeChildren ? { cascadeChildren } : {});
  };

  const cascadeDialog = cascading ? <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={() => setCascading(null)} title={`终止「${cascading.item.title}」`} visible width="min(480px, calc(100vw - 32px))">
    <p className="mb-4 text-sm">它还有 {cascading.item.children.total - cascading.item.children.closed} 个未结束的子项。要一并终止吗？已完成的子项不受影响。</p>
    <div className="flex flex-wrap justify-end gap-2">
      <Button onClick={() => setCascading(null)} theme="borderless">返回</Button>
      <Button onClick={() => { const { item, option } = cascading; setCascading(null); proceed(item, option, false); }} theme="outline">只终止这一项</Button>
      <Button onClick={() => { const { item, option } = cascading; setCascading(null); proceed(item, option, true); }} theme="solid" type="danger">一并终止子项</Button>
    </div>
  </Modal> : null;

  const claim = async (item: WorkItem) => {
    setSaving(true);
    try {
      const claimed = await workApi.claimIssue(item.id, { version: item.rowVersion }, session.csrfToken);
      onMoved(claimed);
      Toast.success(`已认领「${claimed.title}」`);
    } catch (error) {
      onMoved(item);
      Toast.error(errorText(error, "无法认领，请刷新后重试"));
    } finally {
      setSaving(false);
    }
  };

  const sendBack = (item: WorkItem, target: SendBackTarget) => {
    if (!target.available) Toast.warning(target.reason ?? "不能打回");
    else setSendingBack({ item, target });
  };

  const sendBackNow = async (reason: string) => {
    const { item } = sendingBack!;
    setSaving(true);
    try {
      const sent = await workApi.sendBackIssue(item.id, { version: item.rowVersion, reason }, session.csrfToken);
      onMoved(sent);
      Toast.success(`「${sent.title}」已打回到「${sent.statusName}」`);
    } catch (error) {
      onMoved(item);
      Toast.error(errorText(error, "无法打回，请刷新后重试"));
    } finally {
      setSaving(false);
      setSendingBack(null);
    }
  };

  const reasonDialog = asking ? <HandoffDialog item={asking.item} onCancel={() => { if (!saving) setAsking(null); }}
    onSubmit={extra => { const { item, option, cascadeChildren } = asking; void run(item, option, { ...extra, ...cascadeChildren ? { cascadeChildren } : {} }).then(() => setAsking(null)); }}
    option={asking.option} saving={saving} />
    : sendingBack ? <Modal bodyStyle={modalBodyStyle} centered closable={!saving} footer={null} maskClosable={!saving}
      onCancel={() => { if (!saving) setSendingBack(null); }} title={`打回到「${sendingBack.target.statusName}」`} visible width="min(480px, calc(100vw - 32px))">
      <Form<{ reason?: string }> onSubmit={values => { const reason = String(values.reason ?? "").trim(); if (reason) void sendBackNow(reason); }}>
        <p className="mb-2 text-sm text-muted-foreground">工作项回到上一位处理人手中，并计入打回次数。</p>
        <Form.TextArea field="reason" label="原因" maxLength={2000} rows={3} rules={[{ required: true, message: "请填写打回原因。" }]} />
        <div className="flex justify-end gap-2">
          <Button disabled={saving} onClick={() => setSendingBack(null)} theme="borderless">取消</Button>
          <Button htmlType="submit" loading={saving} theme="solid" type="danger">打回</Button>
        </div>
      </Form>
    </Modal> : cascadeDialog;
  const dutyDialog = dutyRefusal ? <DutyRefusalDialog error={dutyRefusal.error} item={dutyRefusal.item} onClose={() => setDutyRefusal(null)}
    onFixed={() => { const { item, option, extra } = dutyRefusal; setDutyRefusal(null); void run(item, option, extra); }} /> : null;
  const dialogs = <>{reasonDialog}{dutyDialog}{blocked ? <TransitionBlockersDialog blockers={blocked.blockers} onClose={() => setBlocked(null)} title={blocked.title} /> : null}</>;

  return { perform: (item: WorkItem, option: IssueTransitionOption) => void perform(item, option), claim, sendBack, reasonDialog: dialogs, saving };
}

/** "移动到…" on a card: the keyboard and touch path to the same moves as dragging. */
export function MoveMenu({ item, onPick, onClaim, onSendBack }: {
  item: WorkItem; onPick: (option: IssueTransitionOption) => void; onClaim: () => void; onSendBack: (target: SendBackTarget) => void;
}) {
  const [options, setOptions] = useState<IssueTransitionsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = (visible: boolean) => {
    if (!visible) return;
    setError(null);
    workApi.issueTransitions(item.id).then(setOptions, failure => setError(errorText(failure, "无法读取可移动的状态")));
  };
  const current = options?.version === item.rowVersion ? options : null;
  const reachable = (current?.options ?? []).filter(option => option.action !== null);
  const claim = current?.claim;
  const back = current?.sendBack;
  return <Dropdown clickToHide onVisibleChange={load} position="bottomRight" trigger="click" render={<Dropdown.Menu>
    {error ? <Dropdown.Item disabled>{error}</Dropdown.Item>
      : !options ? <Dropdown.Item disabled><Spin size="small" /> 正在读取…</Dropdown.Item>
        : <>
          {claim ? <Dropdown.Item disabled={!claim.available} onClick={onClaim}><span title={claim.reason ?? undefined}>认领</span></Dropdown.Item> : null}
          {back ? <Dropdown.Item disabled={!back.available} onClick={() => onSendBack(back)}><span title={back.reason ?? undefined}>打回到「{back.statusName}」</span></Dropdown.Item> : null}
          {claim || back ? <Dropdown.Divider /> : null}
          {reachable.length === 0 ? <Dropdown.Item disabled>没有可移动的状态</Dropdown.Item>
            : reachable.map(option => <Dropdown.Item disabled={!option.available && !option.blockers.length} key={option.statusId} onClick={() => onPick(option)}>
              <span title={option.reason ?? undefined}>{actionVerbs[option.action!]}「{option.statusName}」</span>
            </Dropdown.Item>)}
        </>}
  </Dropdown.Menu>}>
    <Button aria-label={`移动「${item.title}」到…`} icon={<IconMore />} size="small" theme="borderless" type="tertiary" />
  </Dropdown>;
}
