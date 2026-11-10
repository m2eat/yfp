import type { FlowDurations, FlowMetricsView, FlowStatusMetrics, IssueStatus, ProjectStatusColor } from '@yfp/contracts';

const WEEK_MS = 7 * 86_400_000;

export type FlowChange = {
  issueId: string; fromStatusId: string | null; toStatusId: string; fromStage: IssueStatus | null; toStage: IssueStatus;
  fromHandlerId: string | null; toHandlerId: string | null; sentBack: boolean; at: string;
};
export type FlowStatus = { id: string; name: string; stage: IssueStatus; color: ProjectStatusColor; archived: boolean };
/** Where a work item is now, whether or not its history records how it got there. */
export type FlowPlacement = { issueId: string; statusId: string };

/** The value below which `share` of the sorted values fall, by nearest rank. */
function percentile(sorted: number[], share: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)]!;
}

function durations(values: number[]): FlowDurations {
  const sorted = [...values].sort((left, right) => left - right);
  return { count: sorted.length, medianSeconds: percentile(sorted, 0.5), p85Seconds: percentile(sorted, 0.85) };
}

/** Monday 00:00 UTC of the week holding `time`. */
function weekStartOf(time: number): number {
  const day = new Date(time);
  day.setUTCHours(0, 0, 0, 0);
  return day.getTime() - ((day.getUTCDay() + 6) % 7) * 86_400_000;
}

/**
 * Flow over the `weeks` weeks ending at `now`, from the full status history of a project's work. Each change opens a
 * stay in its target status that the issue's next change closes. Current work comes from `placements`: its age is
 * known only when the issue's last change put it where it is now.
 */
export function computeFlowMetrics(
  projectId: string, statuses: FlowStatus[], changes: FlowChange[], placements: FlowPlacement[], now: Date, weeks: number,
): FlowMetricsView {
  const to = now.getTime();
  const from = weekStartOf(to) - (weeks - 1) * WEEK_MS;
  const inWindow = (time: number) => time >= from && time <= to;
  const seconds = (start: number, end: number) => Math.round((end - start) / 1000);
  const byIssue = new Map<string, FlowChange[]>();
  for (const change of [...changes].sort((left, right) => Date.parse(left.at) - Date.parse(right.at))) {
    byIssue.set(change.issueId, [...byIssue.get(change.issueId) ?? [], change]);
  }
  type Tally = { stays: number[]; current: number; unknown: number; oldest: number | null; entries: number; sentBack: number; waits: number[] };
  const tally = new Map<string, Tally>(statuses.map(status => [status.id, { stays: [], current: 0, unknown: 0, oldest: null, entries: 0, sentBack: 0, waits: [] }]));
  const allWaits: number[] = [];
  const cycles: number[] = [];
  let unknownCycles = 0;
  const throughput = new Map<number, number>();
  for (let week = from; week <= to; week += WEEK_MS) throughput.set(week, 0);

  for (const history of byIssue.values()) {
    let firstActive: number | null = null;
    history.forEach((change, index) => {
      const start = Date.parse(change.at);
      const next = history[index + 1];
      const end = next ? Date.parse(next.at) : null;
      const status = tally.get(change.toStatusId);
      if (change.toStage === 'active' && firstActive === null) firstActive = start;
      if (status) {
        if (end !== null && inWindow(end)) status.stays.push(seconds(start, end));
        if (inWindow(start)) {
          status.entries += 1;
          if (next?.sentBack) status.sentBack += 1;
          const handedOff = change.toHandlerId !== null && change.toHandlerId !== change.fromHandlerId && change.fromStatusId !== null;
          if (handedOff && end !== null) {
            status.waits.push(seconds(start, end));
            allWaits.push(seconds(start, end));
          }
        }
      }
      if (change.toStage === 'done' && change.fromStage !== 'done' && inWindow(start)) {
        const week = weekStartOf(start);
        throughput.set(week, (throughput.get(week) ?? 0) + 1);
        if (firstActive === null) unknownCycles += 1;
        else cycles.push(seconds(firstActive, start));
      }
    });
  }
  for (const { issueId, statusId } of placements) {
    const status = tally.get(statusId);
    if (!status) continue;
    status.current += 1;
    const last = byIssue.get(issueId)?.at(-1);
    if (last?.toStatusId === statusId) status.oldest = Math.max(status.oldest ?? 0, seconds(Date.parse(last.at), to));
    else status.unknown += 1;
  }

  const metrics: FlowStatusMetrics[] = statuses.filter(status => !status.archived || (tally.get(status.id)?.current ?? 0) > 0).map(status => {
    const entry = tally.get(status.id)!;
    return {
      statusId: status.id, name: status.name, stage: status.stage, color: status.color,
      stay: durations(entry.stays), current: entry.current, currentUnknown: entry.unknown, oldestCurrentSeconds: entry.oldest,
      entries: entry.entries, sentBack: entry.sentBack, sendBackRate: entry.entries > 0 ? entry.sentBack / entry.entries : null,
      handoffWait: durations(entry.waits),
    };
  });
  const firstChange = changes.reduce<number | null>((earliest, change) => {
    const time = Date.parse(change.at);
    return earliest === null || time < earliest ? time : earliest;
  }, null);
  return {
    projectId, from: new Date(from).toISOString(), to: now.toISOString(), weeks,
    historySince: firstChange === null ? null : new Date(firstChange).toISOString(),
    statuses: metrics,
    throughput: [...throughput.entries()].map(([week, done]) => ({ weekStart: new Date(week).toISOString().slice(0, 10), done })),
    cycle: { ...durations(cycles), unknown: unknownCycles },
    handoffWait: durations(allWaits),
  };
}
