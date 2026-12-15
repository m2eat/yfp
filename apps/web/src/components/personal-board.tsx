import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button, Modal, Toast } from "@douyinfe/semi-ui";
import type { IssueStatus, IssueTransitionOption, IssueTransitionsView } from "@yfp/contracts";

import { actionVerbs, MoveMenu, useBoardMoves } from "@/components/board-moves";
import { invalidateWorkData } from "@/components/work-view";
import { modalBodyStyle } from "@/lib/form";
import { workApi, type WorkItem } from "@/lib/work-api";

/** A column of the personal board: several stages, across projects whose workflows name their statuses differently. */
export type PersonalBoardGroup = { key: string; label: string; statuses: IssueStatus[]; tone: string };

type Dragging = { item: WorkItem; groupKey: string; options: IssueTransitionsView | null };

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/**
 * The statuses a drop into `group` may mean, in the workflow's order. Dropping a card on the finished column finishes
 * it; terminating stays in the card's menu, since it asks for a reason and is not what a drop there usually means.
 */
function candidatesFor(options: IssueTransitionsView, item: WorkItem, group: PersonalBoardGroup): IssueTransitionOption[] {
  return options.options.filter(option => option.action !== null && option.action !== "cancel" && option.statusId !== item.statusId && group.statuses.includes(option.stage));
}

/** Why a column does not take the card: the workflow's own reason for its statuses there, or a general one. */
function refusalFor(options: IssueTransitionsView, item: WorkItem, group: PersonalBoardGroup): string {
  const reason = options.options.find(option => option.stage !== "cancelled" && group.statuses.includes(option.stage) && option.reason)?.reason;
  const next = options.options.filter(option => option.action !== null && option.available && option.stage !== "cancelled").map(option => `「${option.statusName}」`);
  return [reason ?? `「${item.title}」不能从「${item.statusName}」移到「${group.label}」`,
    next.length ? `下一步可以移到${next.join("、")}` : null,
    group.statuses.includes("done") ? "要终止请用卡片的“…”菜单" : null].filter(Boolean).join("；");
}

/**
 * Drag and drop between the personal board's columns. A card's moves are read when it is picked up, so columns show
 * whether they take it; the drop runs the same command as the card's "移动到…" menu (gates, handoff forms and undo
 * included), and asks which status when the column holds several the card could go to.
 */
export function usePersonalBoardDrag(groups: PersonalBoardGroup[]) {
  const queryClient = useQueryClient();
  const moves = useBoardMoves((moved: WorkItem) => invalidateWorkData(queryClient, moved.projectId, moved.id));
  const [dragging, setDragging] = useState<Dragging | null>(null);
  const pending = useRef<Promise<IssueTransitionsView> | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<{ item: WorkItem; group: PersonalBoardGroup; options: IssueTransitionOption[] } | null>(null);

  const groupOf = (item: WorkItem) => groups.find(group => group.statuses.includes(item.status))?.key ?? "";
  const start = (item: WorkItem) => {
    const request = workApi.issueTransitions(item.id);
    pending.current = request;
    setDragging({ item, groupKey: groupOf(item), options: null });
    request.then(options => setDragging(current => current?.item.id === item.id ? { ...current, options } : current), () => undefined);
  };
  const end = () => { setDragging(null); setOver(null); pending.current = null; };

  const drop = async (group: PersonalBoardGroup) => {
    const current = dragging;
    const request = pending.current;
    end();
    if (!current || !request || current.groupKey === group.key) return;
    let options: IssueTransitionsView;
    try {
      options = await request;
    } catch (error) {
      Toast.error(errorText(error, "无法读取可移动的状态"));
      return;
    }
    if (options.version !== current.item.rowVersion) {
      Toast.warning("工作项刚被修改过，请刷新后再拖动");
      invalidateWorkData(queryClient, current.item.projectId, current.item.id);
      return;
    }
    const candidates = candidatesFor(options, current.item, group);
    if (candidates.length === 0) Toast.warning(refusalFor(options, current.item, group));
    else if (candidates.length === 1) moves.perform(current.item, candidates[0]!);
    else setChoosing({ item: current.item, group, options: candidates });
  };

  /** How a column looks while a card is dragged: it takes the card, it does not, or the moves are still being read. */
  const dropState = (group: PersonalBoardGroup): "allowed" | "blocked" | "pending" | undefined => {
    if (!dragging || dragging.groupKey === group.key) return undefined;
    if (!dragging.options) return "pending";
    return candidatesFor(dragging.options, dragging.item, group).some(option => option.available || option.blockers.length > 0) ? "allowed" : "blocked";
  };

  const columnProps = (group: PersonalBoardGroup) => ({
    "data-drop": dropState(group),
    "data-drop-over": (over === group.key && dropState(group) !== undefined) || undefined,
    onDragOver: (event: DragEvent) => { if (!dragging) return; event.preventDefault(); setOver(group.key); },
    onDragLeave: (event: DragEvent) => {
      // Moving between the column's own children fires leave on the column too.
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setOver(current => current === group.key ? null : current);
    },
    onDrop: (event: DragEvent) => { event.preventDefault(); void drop(group); },
  });

  /** Wraps a card so it can be picked up; the menu is the keyboard and touch path to the same moves. */
  const card = (item: WorkItem, render: (menu: ReactNode) => ReactNode) => <div className="personal-board__card" data-dragging={dragging?.item.id === item.id || undefined}
    draggable={!moves.saving} key={item.id} onDragEnd={end}
    onDragStart={event => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", item.id); start(item); }}>
    {render(<MoveMenu item={item} onClaim={() => void moves.claim(item)} onPick={option => moves.perform(item, option)} onSendBack={target => moves.sendBack(item, target)} />)}
  </div>;

  const chooser = choosing ? <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={() => setChoosing(null)} title={`把「${choosing.item.title}」移到「${choosing.group.label}」`}
    visible width="min(420px, calc(100vw - 32px))">
    <p className="mb-3 text-sm text-muted-foreground">这一列在该项目的流程里有多个状态，选择要去的那个。</p>
    <div className="flex flex-col gap-2 pb-2">
      {choosing.options.map(option => <Button block disabled={!option.available && option.blockers.length === 0} key={option.statusId} theme="light" onClick={() => { const { item } = choosing; setChoosing(null); moves.perform(item, option); }}>
        <span title={option.reason ?? undefined}>{actionVerbs[option.action!]}「{option.statusName}」</span>
      </Button>)}
    </div>
  </Modal> : null;

  return { columnProps, card, dialogs: <>{chooser}{moves.reasonDialog}</> };
}
