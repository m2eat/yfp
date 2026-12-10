import { Button, Modal } from "@douyinfe/semi-ui";
import { Link } from "react-router-dom";
import type { TransitionBlocker } from "@yfp/contracts";

import { ApiClientError } from "@/lib/api";
import { modalBodyStyle } from "@/lib/form";

/** What a move's own form asks for (note, entry fields, handler); the form, not the list, takes care of them. */
export const formFilledBlockers = new Set(["HANDOFF_NOTE_REQUIRED", "HANDOFF_FIELDS_REQUIRED", "HANDLER_REQUIRED"]);

/** The unmet conditions a refused transition came back with, or null for any other failure. */
export function transitionBlockers(error: unknown): TransitionBlocker[] | null {
  if (!(error instanceof ApiClientError) || error.code !== "TRANSITION_BLOCKED") return null;
  const blockers = error.details?.blockers;
  return Array.isArray(blockers) && blockers.length > 0 ? blockers as TransitionBlocker[] : null;
}

/** Every condition a move still lacks, each with the work items it is about (they open on click) and what would meet it. */
export function TransitionBlockersDialog({ title, blockers, onClose }: { title: string; blockers: TransitionBlocker[]; onClose: () => void }) {
  return <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={onClose} title={title} visible width="min(520px, calc(100vw - 32px))">
    <p className="mb-3 text-sm text-muted-foreground">还差 {blockers.length} 项条件，满足后再流转。工作项保持原状。</p>
    <ol className="mb-4 flex list-decimal flex-col gap-3 pl-5 text-sm">
      {blockers.map((blocker, index) => <li key={`${blocker.code}:${index}`}>
        <div className="font-medium">{blocker.message}</div>
        {blocker.resolution ? <div className="text-muted-foreground">下一步：{blocker.resolution}</div> : null}
        {blocker.items?.length ? <ul className="mt-1 flex flex-col gap-1">
          {blocker.items.map(item => <li className="flex flex-wrap items-baseline gap-2" key={item.id}>
            {item.key
              ? <Link className="text-primary underline-offset-2 hover:underline" onClick={onClose} to={`/tasks/${encodeURIComponent(item.id)}`}>{item.key} {item.title}</Link>
              : <span className="text-muted-foreground">{item.title}</span>}
            <span className="text-xs text-muted-foreground">{item.state}</span>
          </li>)}
        </ul> : null}
      </li>)}
    </ol>
    <div className="flex justify-end"><Button onClick={onClose} theme="solid">知道了</Button></div>
  </Modal>;
}
