import {
  projectOverviewDecisionLimit,
  projectOverviewFlowWeeks,
  projectOverviewMilestoneDays,
  projectOverviewRecentDays,
  type Actor,
  type DecisionItemView,
  type ManagementActionKind,
  type ProjectOverviewView,
} from '@yfp/contracts';
import { issueStatusChanges, issues, tenants, type Runtime } from '@yfp/database';
import { and, desc, eq, sql } from 'drizzle-orm';
import { recentMergedPulls } from './code-review.js';
import { addDays, localDate } from './personal-work-buckets.js';
import { moduleReadDatabase } from './tenant-transaction.js';
import type { WorkService } from './work.js';

/** Reads a project's decision items as the management module shows them; only project managers may. */
export type ProjectOverviewDecisionReader = {
  listActions(actor: Actor, projectId: string): Promise<DecisionItemView[]>;
};

const completedItemLimit = 20;
const severityRank = { critical: 0, high: 1, medium: 2, low: 3 } as const;

/** The Monday of the week holding `date`. */
function weekStartOf(date: string): string {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((weekday + 6) % 7));
}

/**
 * A project at a glance, built from the same reads its own pages use (the work list's counts, flow metrics, milestones,
 * decision items, capacity), so each number matches the page it links to. Any project member may read it; decision
 * items and capacity stay with project managers, and merged PRs show only to repository readers.
 */
export async function queryProjectOverview(
  runtime: Runtime, work: WorkService, decisions: ProjectOverviewDecisionReader | null, actor: Actor, projectId: string, now = new Date(),
): Promise<ProjectOverviewView> {
  const authorization = await work.requireProject(actor, projectId);
  const manager = authorization.membership.role === 'manager';
  const db = moduleReadDatabase(runtime);
  const [tenant] = await db.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, actor.tenantId));
  const timeZone = tenant?.timezone ?? 'Asia/Shanghai';
  const today = localDate(now, timeZone);
  const until = addDays(today, projectOverviewMilestoneDays);
  const since = new Date(now.getTime() - projectOverviewRecentDays * 86_400_000).toISOString();
  const restrictions: string[] = [];

  const [summary, flow, milestones, statuses, pulls, completed, children] = await Promise.all([
    work.summarizeIssues(actor, projectId, { mode: 'project', includeDescendants: false }),
    work.flowMetrics(actor, projectId, { weeks: projectOverviewFlowWeeks }),
    work.listMilestones(actor, projectId),
    work.listStatuses(actor, projectId),
    recentMergedPulls(runtime, actor, projectId, since),
    recentlyCompleted(runtime, actor, projectId, since),
    work.listProjects(actor).then(projects => projects.filter(project => project.parentId === projectId)),
  ]);

  // Open milestones due by the end of the window, including those already past due.
  const upcoming = milestones.filter(milestone => milestone.status === 'open' && milestone.dueDate <= until);
  const lateRows = upcoming.length === 0 ? [] : await db.execute<{ milestoneId: string; late: number }>(sql`
    select i.milestone_id as "milestoneId", count(*)::int as late
    from issues i join milestones m on m.tenant_id = i.tenant_id and m.id = i.milestone_id
    where i.tenant_id = ${actor.tenantId} and i.project_id = ${projectId}
      and i.milestone_id = any(${sql.param(upcoming.map(milestone => milestone.id))}::uuid[])
      and i.status not in ('done', 'cancelled') and i.planned_end is not null and i.planned_end > m.due_date
    group by i.milestone_id
  `).then(result => result.rows);
  const lateByMilestone = new Map(lateRows.map(row => [row.milestoneId, Number(row.late)]));

  const wip = statuses.filter(status => !status.archived && status.wipLimit !== null && status.stage !== 'done' && status.stage !== 'cancelled')
    .map(status => ({ statusId: status.id, name: status.name, stage: status.stage, color: status.color, limit: status.wipLimit!, open: summary.byStatusId[status.id] ?? 0 }))
    .filter(status => status.open > status.limit);

  let decisionSection: ProjectOverviewView['decisions'] = null;
  let capacity: ProjectOverviewView['capacity'] = null;
  if (manager) {
    if (decisions) {
      const open = (await decisions.listActions(actor, projectId)).filter(item => item.closedAt === null);
      const byKind: Partial<Record<ManagementActionKind, number>> = {};
      for (const item of open) byKind[item.kind] = (byKind[item.kind] ?? 0) + 1;
      const top = [...open].sort((left, right) => severityRank[left.severity] - severityRank[right.severity] || right.updatedAt.localeCompare(left.updatedAt))
        .slice(0, projectOverviewDecisionLimit);
      decisionSection = { total: open.length, byKind, top };
    } else {
      restrictions.push('待处理事项暂不可用。');
    }
    const weekStart = weekStartOf(today);
    const people = await work.listCapacity(actor, projectId, weekStart);
    const known = people.filter(entry => entry.known && entry.availableHours !== null);
    capacity = {
      weekStart,
      withCapacity: known.length,
      overloaded: known.filter(entry => entry.allocatedHours > entry.availableHours!).map(entry => ({
        personId: entry.person.id, name: entry.person.name, availableHours: entry.availableHours!, allocatedHours: entry.allocatedHours,
        overHours: entry.allocatedHours - entry.availableHours!,
      })).sort((left, right) => right.overHours - left.overHours),
    };
  } else {
    restrictions.push('待处理事项和人员负载只对项目负责人显示。');
  }
  if (pulls.restricted > 0) restrictions.push(`有 ${pulls.restricted} 个合并的 PR 来自你没有读取权限的仓库，只计数不显示内容。`);

  const subprojectCounts = children.length === 0 ? [] : (await work.projectWorkSummaries(actor, children.map(child => child.id))).items;
  const countsOf = new Map(subprojectCounts.map(item => [item.projectId, item]));
  const byStage = summary.byStatus;
  return {
    projectId, projectName: authorization.project.name, asOf: now.toISOString(), today, timeZone,
    viewer: { manager },
    stages: {
      byStage, total: summary.total,
      open: byStage.triage + byStage.backlog + byStage.planned + byStage.active + byStage.review,
      overdue: summary.overdue,
    },
    flow: {
      weeks: flow.weeks, from: flow.from, to: flow.to, throughput: flow.throughput,
      done: flow.throughput.reduce((sum, week) => sum + week.done, 0), cycle: flow.cycle,
    },
    milestones: {
      until,
      items: upcoming.map(milestone => {
        const lateIssues = lateByMilestone.get(milestone.id) ?? 0;
        return { ...milestone, lateIssues, deviation: milestone.dueDate < today ? 'past_due' as const : lateIssues > 0 ? 'late_work' as const : null };
      }),
    },
    decisions: decisionSection,
    wip,
    capacity,
    recent: { since, pulls, completed },
    subprojects: children.map(child => ({
      id: child.id, name: child.name, archived: child.archived,
      open: countsOf.get(child.id)?.open ?? 0, active: countsOf.get(child.id)?.active ?? 0, overdue: countsOf.get(child.id)?.overdue ?? 0,
    })),
    restrictions,
  };
}

/** Work that entered done since `since` and is still done, by its latest entry into done. */
async function recentlyCompleted(runtime: Runtime, actor: Actor, projectId: string, since: string): Promise<ProjectOverviewView['recent']['completed']> {
  const db = moduleReadDatabase(runtime);
  const completedAt = sql<string>`max(${issueStatusChanges.createdAt})`;
  const rows = await db.select({ id: issues.id, key: issues.key, title: issues.title, completedAt }).from(issueStatusChanges)
    .innerJoin(issues, and(eq(issues.tenantId, issueStatusChanges.tenantId), eq(issues.id, issueStatusChanges.issueId)))
    .where(and(
      eq(issueStatusChanges.tenantId, actor.tenantId), eq(issues.projectId, projectId), eq(issues.status, 'done'),
      eq(issueStatusChanges.toStage, 'done'), sql`${issueStatusChanges.fromStage} is distinct from 'done'`,
      sql`${issueStatusChanges.createdAt} >= ${since}::timestamptz`,
    ))
    .groupBy(issues.id, issues.key, issues.title)
    .orderBy(desc(completedAt));
  return {
    total: rows.length,
    items: rows.slice(0, completedItemLimit).map(row => ({ id: row.id, key: row.key, title: row.title, completedAt: new Date(row.completedAt).toISOString() })),
  };
}
