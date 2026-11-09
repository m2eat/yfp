import { useState } from "react";
import { Button, Dropdown, Form, Modal, Spin, Toast } from "@douyinfe/semi-ui";
import { IconMore } from "@douyinfe/semi-icons";
import type { IssueTransitionOption, IssueTransitionsView } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { workApi, type IssueTransitionInput, type WorkItem } from "@/lib/work-api";
import { modalBodyStyle } from "@/lib/form";

const actionVerbs: Record<NonNullable<IssueTransitionOption["action"]>, string> = {
  start: "开始执行", submit: "提交审核", complete: "完成", cancel: "取消为", return: "退回到", reopen: "重新打开到", move: "移到",
};

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/**
 * Moves board cards with the same commands as the detail page: the server's options say which statuses accept the card,
 * return and reopen ask for a reason first, and a move within a stage can be undone right after.
 */
export function useBoardMoves(onMoved: (item: WorkItem) => void) {
  const { session } = useWorkspace();
  const [asking, setAsking] = useState<{ item: WorkItem; option: IssueTransitionOption } | null>(null);
  const [saving, setSaving] = useState(false);

  const send = (item: WorkItem, option: IssueTransitionOption, reason?: string): Promise<WorkItem> => {
    const version = item.rowVersion;
    switch (option.action) {
      case "move": return workApi.moveIssueStatus(item.id, { version, statusId: option.statusId }, session.csrfToken);
      case "return": return workApi.returnIssue(item.id, { version, reason: reason!, statusId: option.statusId }, session.csrfToken);
      case "reopen": return workApi.reopenIssue(item.id, { version, reason: reason!, statusId: option.statusId }, session.csrfToken);
      default: return workApi.transitionIssue(item.id, { version, status: option.stage as IssueTransitionInput["status"], statusId: option.statusId }, session.csrfToken);
    }
  };

  const run = async (item: WorkItem, option: IssueTransitionOption, reason?: string) => {
    setSaving(true);
    try {
      const moved = await send(item, option, reason);
      onMoved(moved);
      const undo = option.action === "move" ? async () => {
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
      Toast.error(errorText(error, "无法变更状态，请刷新后重试"));
    } finally {
      setSaving(false);
    }
  };

  const perform = (item: WorkItem, option: IssueTransitionOption) => {
    if (!option.available) {
      Toast.warning(option.reason ?? "不能移到这个状态");
      return;
    }
    if (option.needsReason) setAsking({ item, option });
    else void run(item, option);
  };

  const reasonDialog = asking ? <Modal bodyStyle={modalBodyStyle} centered closable={!saving} footer={null} maskClosable={!saving}
    onCancel={() => { if (!saving) setAsking(null); }} title={`${actionVerbs[asking.option.action!]}「${asking.option.statusName}」`} visible width="min(480px, calc(100vw - 32px))">
    <Form<{ reason?: string }> onSubmit={values => {
      const reason = String(values.reason ?? "").trim();
      if (!reason) return;
      const { item, option } = asking;
      void run(item, option, reason).then(() => setAsking(null));
    }}>
      <Form.TextArea field="reason" label="原因" maxLength={2000} rows={3} rules={[{ required: true, message: "请填写原因。" }]} />
      <div className="flex justify-end gap-2">
        <Button disabled={saving} onClick={() => setAsking(null)} theme="borderless">取消</Button>
        <Button htmlType="submit" loading={saving} theme="solid">确认</Button>
      </div>
    </Form>
  </Modal> : null;

  return { perform, reasonDialog, saving };
}

/** "移动到…" on a card: the keyboard and touch path to the same moves as dragging. */
export function MoveMenu({ item, onPick }: { item: WorkItem; onPick: (option: IssueTransitionOption) => void }) {
  const [options, setOptions] = useState<IssueTransitionsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = (visible: boolean) => {
    if (!visible) return;
    setError(null);
    workApi.issueTransitions(item.id).then(setOptions, failure => setError(errorText(failure, "无法读取可移动的状态")));
  };
  const reachable = (options?.version === item.rowVersion ? options.options : []).filter(option => option.action !== null);
  return <Dropdown clickToHide onVisibleChange={load} position="bottomRight" trigger="click" render={<Dropdown.Menu>
    {error ? <Dropdown.Item disabled>{error}</Dropdown.Item>
      : !options ? <Dropdown.Item disabled><Spin size="small" /> 正在读取…</Dropdown.Item>
        : reachable.length === 0 ? <Dropdown.Item disabled>没有可移动的状态</Dropdown.Item>
          : reachable.map(option => <Dropdown.Item disabled={!option.available} key={option.statusId} onClick={() => onPick(option)}>
            <span title={option.reason ?? undefined}>{actionVerbs[option.action!]}「{option.statusName}」</span>
          </Dropdown.Item>)}
  </Dropdown.Menu>}>
    <Button aria-label={`移动「${item.title}」到…`} icon={<IconMore />} size="small" theme="borderless" type="tertiary" />
  </Dropdown>;
}
