import {
  defaultPriorityColors,
  issuePriorityLabels,
  workAnalysisQuerySchema,
  type Actor,
  type IssueKind,
  type IssueSeverity,
  type IssuePriority,
  type ProjectStatusColor,
  type WorkAnalysisInput,
  type WorkAnalysisIssue,
  type WorkAnalysisLoad,
  type WorkAnalysisPerson,
  type WorkAnalysisProject,
  type WorkAnalysisQuery,
  type WorkAnalysisView,
} from '@yfp/contracts';
import { people, projects, teams, tenants, type Runtime } from '@yfp/database';
import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { DomainError } from './errors.js';
import { moduleReadDatabase, readModuleAvailability, withResultSettlementDatabase, type ModuleTransaction } from './tenant-transaction.js';
import type { WorkService } from './work.js';

type AnalysisDatabase = Runtime['db'] | ModuleTransaction;
type ManagedProject = WorkAnalysisProject & { archived: boolean };
type AnalysisEvent = { id: string; issueId: string; action: string; details: unknown; at: string };
type PageIssue = {
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  kind: IssueKind;
  severity: IssueSeverity | null;
  priority: IssuePriority;
  status: WorkAnalysisIssue['status'];
  statusId: string;
  statusName: string;
  statusColor: ProjectStatusColor;
  priorityLabel: string | null;
  priorityColor: ProjectStatusColor | null;
  assignmentStatus: WorkAnalysisIssue['assignmentStatus'];
  targetDate: string | null;
  committedDueAt: string | null;
  updatedAt: string;
  rowVersion: number;
  estimateHours: number | null;
  actualStartedAt: string | null;
  actualCompletedAt: string | null;
  blockedReason: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  assigneeActive: boolean | null;
  reviewerId: string | null;
  reviewerName: string | null;
  reviewerActive: boolean | null;
  acceptorId: string | null;
  acceptorName: string | null;
  acceptorActive: boolean | null;
};
type SummaryRow = Record<string, unknown>;
type HistorySummaryRow = { reviewSeconds: unknown; reviewUnknown: unknown; blockedSeconds: unknown; blockedUnknown: unknown };
type LoadRow = {
  personId: string;
  personName: string;
  personActive: boolean;
  grossHours: unknown;
  unavailableHours: unknown;
  fixedHours: unknown;
  bufferHours: unknown;
  availableHours: unknown;
  confirmedHours: unknown;
  tentativeHours: unknown;
  otherAuthorizedHours: unknown;
  unestimatedCount: unknown;
  unscheduledCount: unknown;
  reviewCount: unknown;
  hasUnauthorizedOccupancy: boolean;
  capacityUpdatedAt: string | null;
  capacityFresh: boolean | null;
};
type EventDetails = { from?: unknown; to?: unknown };

type Bounds = {
  timezone: string;
  asOf: string;
  start: string;
  endExclusive: string;
  observedEnd: string;
};

const terminalStatuses = ['done', 'cancelled'] as const;
const staleDays = 7;
const capacityStaleDays = 14;
const targetRiskDays = 7;

/** Grants, source facts, aggregates and rows share one repeatable-read snapshot without business writes. */
export async function queryWorkAnalysis(
  runtime: Runtime,
  work: WorkService,
  actor: Actor,
  input: WorkAnalysisInput,
): Promise<WorkAnalysisView> {
  const query = workAnalysisQuerySchema.parse(input);
  return runtime.db.transaction(tx => withResultSettlementDatabase(runtime, tx, async () => {
    const db = moduleReadDatabase(runtime);
    const availability = await readModuleAvailability(runtime, actor.tenantId, db);
    if (!availability.items.some(item => item.id === 'work' && item.available)) {
      throw new DomainError(409, 'MODULE_NOT_AVAILABLE', '工作模块当前不可用');
    }
    const bounds = await analysisBounds(runtime, actor, query.weekStart);
    const managed = await managedProjects(work, actor);
    const allProjectRows = await db.select({ id: projects.id, parentId: projects.parentId }).from(projects)
      .where(eq(projects.tenantId, actor.tenantId));
    const scopedProjects = resolveScope(query, managed, allProjectRows);
    const scopeIds = scopedProjects.map(project => project.id);
    const allManagedIds = managed.map(project => project.id);

    const teamRows = allManagedIds.length === 0
      ? []
      : await db.select({ id: teams.id, name: teams.name }).from(teams).where(and(
        eq(teams.tenantId, actor.tenantId),
        inArray(teams.id, [...new Set(managed.map(project => project.teamId))]),
      )).orderBy(asc(teams.name), asc(teams.id));

    const optionPeople = scopeIds.length === 0
      ? []
      : await db.select({ id: people.id, name: people.name, active: people.active }).from(people)
        .where(and(
          eq(people.tenantId, actor.tenantId),
          sql`(
            exists (select 1 from memberships m where m.tenant_id = ${actor.tenantId}
              and m.person_id = ${people.id} and m.project_id = any(${sql.param(scopeIds)}::uuid[]))
            or exists (select 1 from issues i where i.tenant_id = ${actor.tenantId}
              and i.project_id = any(${sql.param(scopeIds)}::uuid[])
              and (${people.id} = i.assignee_id or ${people.id} = i.reviewer_id or ${people.id} = i.acceptor_id))
            or exists (select 1 from allocations a inner join issues i on i.tenant_id = a.tenant_id and i.id = a.issue_id
              where a.tenant_id = ${actor.tenantId} and a.person_id = ${people.id}
                and a.week_start = ${query.weekStart}::date and i.project_id = any(${sql.param(scopeIds)}::uuid[]))
          )`,
        )).orderBy(asc(people.name), asc(people.id));
    const peopleById = new Map(optionPeople.map(person => [person.id, person]));
    if (query.personId && !peopleById.has(query.personId)) {
      throw new DomainError(403, 'PERSON_SCOPE_DENIED', '请求的人员范围无效或无权访问');
    }

    if (scopeIds.length === 0) {
      return emptyAnalysis(query, bounds, managed, teamRows, optionPeople);
    }

    const commonWhere = issueWhere(actor, scopeIds, query);
    const metricWhere = metricPredicate('i', query.metric, bounds, actor.tenantId, bounds.timezone);
    const summary = await summaryFor(db, commonWhere, bounds, query.metric, actor.tenantId);
    const byProjectStatus = await projectStatusCountsFor(db, commonWhere);
    const histories = await historySummaryFor(db, commonWhere, bounds, actor.tenantId);
    const page = await pageFor(db, commonWhere, metricWhere, query);
    const events = page.length === 0 ? [] : await eventsFor(db, actor.tenantId, page.map(item => item.id));
    const loadPeople = query.personId ? [query.personId] : optionPeople.map(person => person.id);
    const loads = await loadsFor(db, actor.tenantId, scopeIds, allManagedIds, loadPeople, query.weekStart, bounds.asOf);

    const historyByIssue = historiesForPage(page, events, bounds);
    const total = number(summary.metricTotal);
    const currentReviewUnknownCount = number(summary.currentReviewUnknown);
    const currentBlockedUnknownCount = number(summary.currentBlockedUnknown);
    const periodReviewUnknownCount = number(histories.reviewUnknown);
    const periodBlockedUnknownCount = number(histories.blockedUnknown);
    const currentReviewSeconds = currentReviewUnknownCount > 0 ? null : nullableNumber(summary.currentReviewSeconds);
    const currentBlockedSeconds = currentBlockedUnknownCount > 0 ? null : nullableNumber(summary.currentBlockedSeconds);
    const periodReviewSeconds = periodReviewUnknownCount > 0 ? null : nullableNumber(histories.reviewSeconds);
    const periodBlockedSeconds = periodBlockedUnknownCount > 0 ? null : nullableNumber(histories.blockedSeconds);

    return {
      asOf: bounds.asOf,
      timezone: bounds.timezone,
      window: { start: bounds.start, endExclusive: bounds.endExclusive, weekStart: query.weekStart },
      query,
      scope: {
        projects: scopedProjects.map(toProject),
        coverage: 'authorized_only',
        notice: '仅统计当前具备项目负责人权限且未归档的项目；未获授权项目及其人员、工作项和占用均不会显示。',
      },
      options: {
        projects: managed.map(toProject),
        teams: teamRows,
        people: optionPeople.map(toPerson),
      },
      rules: {
        issueStaleDays: staleDays,
        capacityStaleDays,
        targetRiskDays,
        notes: [
          '指标卡基于共同筛选范围；指标仅进一步缩小下钻列表。',
          '人员负载始终覆盖所选项目范围，不受工作项状态、类型、优先级、搜索或指标下钻筛选影响。',
          '剩余工时仅扣除当前可授权读取的已知占用；未知或未获授权范围的占用会使最终剩余工时未知。',
          '审核和阻塞等待仅根据审计事件计算；缺少开始事件时明确标为未知。',
        ],
      },
      counts: {
        all: number(summary.all),
        open: number(summary.open),
        triage: number(summary.triage),
        overdue: number(summary.overdue),
        targetRisk: number(summary.targetRisk),
        pendingConfirmation: number(summary.pendingConfirmation),
        conflicts: number(summary.conflicts),
        review: number(summary.review),
        blocked: number(summary.blocked),
        stale: number(summary.stale),
        completed: number(summary.completed),
        reopened: number(summary.reopened),
        cancelled: number(summary.cancelled),
      },
      byStatus: {
        triage: number(summary.triageStatus),
        backlog: number(summary.backlogStatus),
        planned: number(summary.plannedStatus),
        active: number(summary.activeStatus),
        review: number(summary.reviewStatus),
        done: number(summary.doneStatus),
        cancelled: number(summary.cancelledStatus),
      },
      byProjectStatus,
      byPriority: {
        urgent: number(summary.urgentPriority),
        high: number(summary.highPriority),
        medium: number(summary.mediumPriority),
        low: number(summary.lowPriority),
        none: number(summary.nonePriority),
      },
      bySeverity: {
        blocker: number(summary.blockerSeverity),
        critical: number(summary.criticalSeverity),
        major: number(summary.majorSeverity),
        minor: number(summary.minorSeverity),
      },
      durations: {
        averageAgeSeconds: nullableNumber(summary.averageAgeSeconds),
        ageKnownCount: number(summary.ageKnownCount),
        ageUnknownCount: number(summary.ageUnknownCount),
        averageCompletionSeconds: nullableNumber(summary.averageCompletionSeconds),
        completionKnownCount: number(summary.completionKnownCount),
        completionUnknownCount: number(summary.completionUnknownCount),
        currentReviewSeconds,
        currentReviewUnknownCount,
        currentBlockedSeconds,
        currentBlockedUnknownCount,
        periodReviewSeconds,
        periodReviewUnknownCount,
        periodBlockedSeconds,
        periodBlockedUnknownCount,
      },
      completeness: {
        missingEstimates: number(summary.missingEstimates),
        staleIssues: number(summary.stale),
        unknownReviewStarts: currentReviewUnknownCount,
        unknownBlockStarts: currentBlockedUnknownCount,
        sourceWatermark: iso(summary.sourceWatermark),
        notes: [
          '“陈旧”仅表示工作项记录超过七日未更新，不推断人员没有进行任何线下活动。',
          '历史等待区间没有可信开始事件时不会用工作项更新时间替代。',
        ],
      },
      loads: loads.map(load => toLoad(load)),
      total,
      items: page.map(issue => toIssue(issue, historyByIssue.get(issue.id), bounds)),
    };
  }), { isolationLevel: 'repeatable read' });
}

async function analysisBounds(runtime: Runtime, actor: Actor, weekStart: string): Promise<Bounds> {
  const db = moduleReadDatabase(runtime);
  const [row] = await db.select({
    timezone: tenants.timezone,
    asOf: sql<string>`now()`,
    start: sql<string>`(${weekStart}::date::timestamp at time zone ${tenants.timezone})`,
    endExclusive: sql<string>`(((${weekStart}::date + interval '7 days')::timestamp) at time zone ${tenants.timezone})`,
  }).from(tenants).where(eq(tenants.id, actor.tenantId));
  if (!row) throw new DomainError(403, 'TENANT_UNAVAILABLE', '当前租户不可用');
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: row.timezone }).format();
  } catch {
    throw new DomainError(409, 'TENANT_TIMEZONE_INVALID', '租户业务时区无效，不能计算分析周期');
  }
  const asOf = toIso(row.asOf);
  const start = toIso(row.start);
  const endExclusive = toIso(row.endExclusive);
  return {
    timezone: row.timezone,
    asOf,
    start,
    endExclusive,
    observedEnd: new Date(Math.min(Date.parse(asOf), Date.parse(endExclusive))).toISOString(),
  };
}

async function managedProjects(work: WorkService, actor: Actor): Promise<ManagedProject[]> {
  const rows = (await work.listManagedProjects(actor)).filter(project => !project.archived);
  const visibleIds = new Set(rows.map(project => project.id));
  return rows.map(project => ({
    id: project.id,
    name: project.name,
    teamId: project.teamId,
    parentId: project.parentId && visibleIds.has(project.parentId) ? project.parentId : null,
    archived: project.archived,
  }));
}

function resolveScope(
  query: WorkAnalysisQuery,
  managed: ManagedProject[],
  graph: Array<{ id: string; parentId: string | null }>,
): ManagedProject[] {
  if (query.scope === 'managed') return managed;
  if (query.scope === 'team') {
    const scoped = managed.filter(project => project.teamId === query.teamId);
    if (scoped.length === 0) throw new DomainError(403, 'TEAM_SCOPE_DENIED', '请求的团队范围无效或无权访问');
    return scoped;
  }
  const root = managed.find(project => project.id === query.projectId);
  if (!root) throw new DomainError(403, 'PROJECT_SCOPE_DENIED', '请求的项目范围无效或无权访问');
  if (!query.includeDescendants) return [root];
  const parents = new Map(graph.map(project => [project.id, project.parentId]));
  return managed.filter(project => belongsToProjectTree(project.id, root.id, parents));
}

function belongsToProjectTree(candidateId: string, rootId: string, parents: Map<string, string | null>): boolean {
  let current: string | null | undefined = candidateId;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    if (current === rootId) return true;
    seen.add(current);
    current = parents.get(current);
  }
  return false;
}

function issueWhere(actor: Actor, projectIds: string[], query: WorkAnalysisQuery): SQL {
  const clauses: SQL[] = [
    sql`i.tenant_id = ${actor.tenantId}`,
    sql`i.project_id = any(${sql.param(projectIds)}::uuid[])`,
  ];
  if (query.personId) clauses.push(sql`(i.assignee_id = ${query.personId} or i.reviewer_id = ${query.personId} or i.acceptor_id = ${query.personId})`);
  if (query.kind) clauses.push(sql`i.kind = ${query.kind}`);
  if (query.priority) clauses.push(sql`i.priority = ${query.priority}`);
  if (query.severity) clauses.push(sql`i.severity = ${query.severity}`);
  if (query.status) clauses.push(sql`i.status = ${query.status}`);
  if (query.search) {
    const pattern = `%${escapeLike(query.search)}%`;
    clauses.push(sql`(i.title ilike ${pattern} escape '\\' or i.body ilike ${pattern} escape '\\')`);
  }
  return sql.join(clauses, sql` and `);
}

function metricPredicate(alias: 'i' | 'b', metric: WorkAnalysisQuery['metric'], bounds: Bounds, tenantId: string, timezone: string): SQL {
  const column = (name: string) => sql.raw(`${alias}.${name}`);
  const nonterminal = sql`${column('status')} not in ('done', 'cancelled')`;
  const lifecycle = (kind: 'done' | 'cancelled' | 'reopened') => {
    const condition = kind === 'reopened'
      ? sql`e.action = 'issue.reopened'`
      : sql`e.action = 'issue.transitioned' and e.details->>'to' = ${kind}`;
    return sql`exists (
      select 1 from audit_events e
      where e.tenant_id = ${tenantId} and e.entity_id = ${column('id')}
        and e.created_at >= ${bounds.start}::timestamptz and e.created_at < ${bounds.observedEnd}::timestamptz
        and ${condition}
    )`;
  };
  switch (metric) {
    case 'all': return sql`true`;
    case 'open': return sql`${nonterminal} and ${column('status')} <> 'triage'`;
    case 'triage': return sql`${column('status')} = 'triage'`;
    case 'overdue': return sql`${nonterminal} and ${column('committed_due_at')} is not null and ${column('committed_due_at')} < ${bounds.asOf}::timestamptz`;
    case 'targetRisk': return sql`${nonterminal} and ${column('target_date')} is not null and ${column('target_date')} <= ((${bounds.asOf}::timestamptz at time zone ${timezone})::date + ${targetRiskDays}::integer)`;
    case 'pendingConfirmation': return sql`${nonterminal} and ${column('assignment_status')} = 'pending_ack'`;
    case 'conflicts': return sql`${nonterminal} and ${column('assignment_status')} = 'conflict'`;
    case 'review': return sql`${column('status')} = 'review'`;
    case 'blocked': return sql`${nonterminal} and ${column('blocked_reason')} is not null`;
    case 'stale': return sql`${nonterminal} and ${column('updated_at')} < ${bounds.asOf}::timestamptz - interval '${sql.raw(String(staleDays))} days'`;
    case 'completed': return lifecycle('done');
    case 'reopened': return lifecycle('reopened');
    case 'cancelled': return lifecycle('cancelled');
  }
}

async function summaryFor(
  db: AnalysisDatabase,
  where: SQL,
  bounds: Bounds,
  metric: WorkAnalysisQuery['metric'],
  tenantId: string,
): Promise<SummaryRow> {
  const metricWhere = metricPredicate('b', metric, bounds, tenantId, bounds.timezone);
  const result = await db.execute(sql`
    with base as (
      select i.* from issues i where ${where}
    ), period_lifecycle as (
      select e.entity_id as issue_id,
        bool_or(e.action = 'issue.transitioned' and e.details->>'to' = 'done') as completed,
        bool_or(e.action = 'issue.reopened') as reopened,
        bool_or(e.action = 'issue.transitioned' and e.details->>'to' = 'cancelled') as cancelled
      from audit_events e
      inner join base b on b.id = e.entity_id
      where e.tenant_id = ${tenantId}
        and e.created_at >= ${bounds.start}::timestamptz and e.created_at < ${bounds.observedEnd}::timestamptz
        and (e.action = 'issue.reopened' or (e.action = 'issue.transitioned' and e.details->>'to' in ('done', 'cancelled')))
      group by e.entity_id
    ), current_review as (
      select b.id as issue_id, source.id as source_id, source.created_at as started_at
      from base b
      left join lateral (
        select e.id, e.created_at from audit_events e
        where e.tenant_id = ${tenantId} and e.entity_id = b.id
          and e.action = 'issue.transitioned' and e.details->>'to' = 'review'
          and not exists (
            select 1 from audit_events exit_event
            where exit_event.tenant_id = e.tenant_id and exit_event.entity_id = e.entity_id
              and (exit_event.action = 'issue.returned' or (exit_event.action = 'issue.transitioned'
                and exit_event.details->>'from' = 'review' and exit_event.details->>'to' <> 'review'))
              and (exit_event.created_at, exit_event.id) > (e.created_at, e.id)
          )
        order by e.created_at asc, e.id asc limit 1
      ) source on true
      where b.status = 'review'
    ), current_block as (
      select b.id as issue_id, source.id as source_id, source.created_at as started_at
      from base b
      left join lateral (
        select e.id, e.created_at from audit_events e
        where e.tenant_id = ${tenantId} and e.entity_id = b.id and e.action = 'issue.blocked'
          and not exists (
            select 1 from audit_events exit_event
            where exit_event.tenant_id = e.tenant_id and exit_event.entity_id = e.entity_id
              and (exit_event.action in ('issue.unblocked', 'issue.reopened')
                or (exit_event.action = 'issue.transitioned' and exit_event.details->>'to' in ('done', 'cancelled')))
              and (exit_event.created_at, exit_event.id) > (e.created_at, e.id)
          )
        order by e.created_at asc, e.id asc limit 1
      ) source on true
      where b.blocked_reason is not null and b.status not in ('done', 'cancelled')
    ), source_watermark as (
      select max(e.created_at) as at from audit_events e inner join base b on b.id = e.entity_id
      where e.tenant_id = ${tenantId}
    )
    select
      count(*) as all,
      count(*) filter (where ${metricWhere}) as "metricTotal",
      count(*) filter (where b.status not in ('done', 'cancelled', 'triage')) as open,
      count(*) filter (where b.status = 'triage') as triage,
      count(*) filter (where b.status not in ('done', 'cancelled') and b.committed_due_at is not null and b.committed_due_at < ${bounds.asOf}::timestamptz) as overdue,
      count(*) filter (where b.status not in ('done', 'cancelled') and b.target_date is not null and b.target_date <= ((${bounds.asOf}::timestamptz at time zone ${bounds.timezone})::date + ${targetRiskDays}::integer)) as "targetRisk",
      count(*) filter (where b.status not in ('done', 'cancelled') and b.assignment_status = 'pending_ack') as "pendingConfirmation",
      count(*) filter (where b.status not in ('done', 'cancelled') and b.assignment_status = 'conflict') as conflicts,
      count(*) filter (where b.status = 'review') as review,
      count(*) filter (where b.blocked_reason is not null and b.status not in ('done', 'cancelled')) as blocked,
      count(*) filter (where b.status not in ('done', 'cancelled') and b.updated_at < ${bounds.asOf}::timestamptz - interval '${sql.raw(String(staleDays))} days') as stale,
      count(*) filter (where coalesce(period_lifecycle.completed, false)) as completed,
      count(*) filter (where coalesce(period_lifecycle.reopened, false)) as reopened,
      count(*) filter (where coalesce(period_lifecycle.cancelled, false)) as cancelled,
      count(*) filter (where b.status = 'triage') as "triageStatus",
      count(*) filter (where b.status = 'backlog') as "backlogStatus",
      count(*) filter (where b.status = 'planned') as "plannedStatus",
      count(*) filter (where b.status = 'active') as "activeStatus",
      count(*) filter (where b.status = 'review') as "reviewStatus",
      count(*) filter (where b.status = 'done') as "doneStatus",
      count(*) filter (where b.status = 'cancelled') as "cancelledStatus",
      count(*) filter (where b.priority = 'urgent') as "urgentPriority",
      count(*) filter (where b.priority = 'high') as "highPriority",
      count(*) filter (where b.priority = 'medium') as "mediumPriority",
      count(*) filter (where b.priority = 'low') as "lowPriority",
      count(*) filter (where b.priority = 'none') as "nonePriority",
      count(*) filter (where b.severity = 'blocker') as "blockerSeverity",
      count(*) filter (where b.severity = 'critical') as "criticalSeverity",
      count(*) filter (where b.severity = 'major') as "majorSeverity",
      count(*) filter (where b.severity = 'minor') as "minorSeverity",
      avg(extract(epoch from (${bounds.asOf}::timestamptz - b.actual_started_at))) filter (where b.status not in ('done', 'cancelled') and b.actual_started_at is not null) as "averageAgeSeconds",
      count(*) filter (where b.status not in ('done', 'cancelled') and b.actual_started_at is not null) as "ageKnownCount",
      count(*) filter (where b.status not in ('done', 'cancelled') and b.actual_started_at is null) as "ageUnknownCount",
      avg(extract(epoch from (b.actual_completed_at - b.actual_started_at))) filter (where b.status = 'done' and b.actual_started_at is not null and b.actual_completed_at is not null and b.actual_completed_at >= b.actual_started_at) as "averageCompletionSeconds",
      count(*) filter (where b.status = 'done' and b.actual_started_at is not null and b.actual_completed_at is not null and b.actual_completed_at >= b.actual_started_at) as "completionKnownCount",
      count(*) filter (where b.status = 'done' and (b.actual_started_at is null or b.actual_completed_at is null or b.actual_completed_at < b.actual_started_at)) as "completionUnknownCount",
      coalesce(sum(greatest(0, floor(extract(epoch from (${bounds.asOf}::timestamptz - current_review.started_at))))) filter (where current_review.started_at is not null), 0) as "currentReviewSeconds",
      count(*) filter (where current_review.issue_id is not null and current_review.started_at is null) as "currentReviewUnknown",
      coalesce(sum(greatest(0, floor(extract(epoch from (${bounds.asOf}::timestamptz - current_block.started_at))))) filter (where current_block.started_at is not null), 0) as "currentBlockedSeconds",
      count(*) filter (where current_block.issue_id is not null and current_block.started_at is null) as "currentBlockedUnknown",
      count(*) filter (where b.status not in ('done', 'cancelled') and b.estimate_hours is null) as "missingEstimates",
      (select at from source_watermark) as "sourceWatermark"
    from base b
    left join period_lifecycle on period_lifecycle.issue_id = b.id
    left join current_review on current_review.issue_id = b.id
    left join current_block on current_block.issue_id = b.id
  `);
  return result.rows[0] as SummaryRow ?? {};
}

async function historySummaryFor(
  db: AnalysisDatabase,
  where: SQL,
  bounds: Bounds,
  tenantId: string,
): Promise<HistorySummaryRow> {
  const result = await db.execute(sql`
    with base as (
      select i.* from issues i where ${where}
    ), range as (
      select ${bounds.start}::timestamptz as start_at, ${bounds.observedEnd}::timestamptz as end_at, ${bounds.asOf}::timestamptz as as_of
    ), review_events as (
      select e.entity_id as issue_id, e.id, e.created_at,
        case
          when e.action = 'issue.transitioned' and e.details->>'to' = 'review' then 'start'
          when e.action = 'issue.returned' then 'end'
          when e.action = 'issue.transitioned' and e.details->>'from' = 'review' and e.details->>'to' <> 'review' then 'end'
        end as kind
      from audit_events e inner join base b on b.id = e.entity_id
      where e.tenant_id = ${tenantId}
        and (e.action = 'issue.returned' or (e.action = 'issue.transitioned' and (e.details->>'to' = 'review' or e.details->>'from' = 'review')))
    ), review_sequence as (
      select *, lag(kind) over (partition by issue_id order by created_at, id) as previous_kind from review_events
    ), review_starts as (
      select * from review_sequence where kind = 'start' and previous_kind is distinct from 'start'
    ), review_intervals as (
      select s.issue_id, s.id, s.created_at as started_at,
        (select min(e2.created_at) from review_sequence e2 where e2.issue_id = s.issue_id and e2.kind = 'end' and (e2.created_at, e2.id) > (s.created_at, s.id)) as ended_at,
        b.status as current_status
      from review_starts s inner join base b on b.id = s.issue_id
    ), review_known as (
      select greatest(intervals.started_at, range.start_at) as started_at,
        least(coalesce(intervals.ended_at, range.as_of), range.as_of, range.end_at) as ended_at
      from review_intervals intervals cross join range
      where intervals.started_at < range.end_at
        and (intervals.ended_at is not null or intervals.current_status = 'review')
        and coalesce(intervals.ended_at, range.as_of) > range.start_at
    ), review_unknown as (
      select distinct b.id as issue_id from base b cross join range
      where range.start_at < range.end_at and (
        (b.status = 'review' and not exists (select 1 from review_intervals intervals where intervals.issue_id = b.id and intervals.ended_at is null))
        or exists (
          select 1 from review_intervals intervals
          where intervals.issue_id = b.id and intervals.ended_at is null and intervals.current_status <> 'review'
            and intervals.started_at < range.end_at and range.as_of > range.start_at
        )
        or exists (
          select 1 from review_sequence e
          where e.issue_id = b.id and e.kind = 'end' and e.previous_kind is distinct from 'start'
            and e.created_at >= range.start_at and e.created_at < range.end_at
        )
      )
    ), block_events as (
      select e.entity_id as issue_id, e.id, e.created_at, e.action,
        case when e.action = 'issue.blocked' then 'start' else 'end' end as kind
      from audit_events e inner join base b on b.id = e.entity_id
      where e.tenant_id = ${tenantId} and (e.action in ('issue.blocked', 'issue.unblocked', 'issue.reopened')
        or (e.action = 'issue.transitioned' and e.details->>'to' in ('done', 'cancelled')))
    ), block_sequence as (
      select *, lag(kind) over (partition by issue_id order by created_at, id) as previous_kind from block_events
    ), block_starts as (
      select * from block_sequence where kind = 'start' and previous_kind is distinct from 'start'
    ), block_intervals as (
      select s.issue_id, s.id, s.created_at as started_at,
        (select min(e2.created_at) from block_sequence e2 where e2.issue_id = s.issue_id and e2.kind = 'end' and (e2.created_at, e2.id) > (s.created_at, s.id)) as ended_at,
        (b.blocked_reason is not null and b.status not in ('done', 'cancelled')) as currently_blocked
      from block_starts s inner join base b on b.id = s.issue_id
    ), block_known as (
      select greatest(intervals.started_at, range.start_at) as started_at,
        least(coalesce(intervals.ended_at, range.as_of), range.as_of, range.end_at) as ended_at
      from block_intervals intervals cross join range
      where intervals.started_at < range.end_at
        and (intervals.ended_at is not null or intervals.currently_blocked)
        and coalesce(intervals.ended_at, range.as_of) > range.start_at
    ), current_block_source as (
      select b.id as issue_id, source.id as source_id
      from base b
      left join lateral (
        select e.id from audit_events e
        where e.tenant_id = ${tenantId} and e.entity_id = b.id and e.action = 'issue.blocked'
          and not exists (
            select 1 from audit_events exit_event
            where exit_event.tenant_id = e.tenant_id and exit_event.entity_id = e.entity_id
              and (exit_event.action in ('issue.unblocked', 'issue.reopened')
                or (exit_event.action = 'issue.transitioned' and exit_event.details->>'to' in ('done', 'cancelled')))
              and (exit_event.created_at, exit_event.id) > (e.created_at, e.id)
          )
        order by e.created_at asc, e.id asc limit 1
      ) source on true
      where b.blocked_reason is not null and b.status not in ('done', 'cancelled')
    ), block_unknown as (
      select distinct b.id as issue_id from base b cross join range
      where range.start_at < range.end_at and (
        exists (select 1 from current_block_source source where source.issue_id = b.id and source.source_id is null)
        or exists (
          select 1 from block_intervals intervals
          where intervals.issue_id = b.id and intervals.ended_at is null and not intervals.currently_blocked
            and intervals.started_at < range.end_at and range.as_of > range.start_at
        )
        or exists (
          select 1 from block_sequence e
          where e.issue_id = b.id and e.action = 'issue.unblocked' and e.previous_kind is distinct from 'start'
            and e.created_at >= range.start_at and e.created_at < range.end_at
        )
      )
    )
    select
      coalesce((select sum(greatest(0, floor(extract(epoch from (ended_at - started_at))))) from review_known), 0) as "reviewSeconds",
      (select count(*) from review_unknown) as "reviewUnknown",
      coalesce((select sum(greatest(0, floor(extract(epoch from (ended_at - started_at))))) from block_known), 0) as "blockedSeconds",
      (select count(*) from block_unknown) as "blockedUnknown"
  `);
  return result.rows[0] as HistorySummaryRow ?? { reviewSeconds: 0, reviewUnknown: 0, blockedSeconds: 0, blockedUnknown: 0 };
}

async function projectStatusCountsFor(db: AnalysisDatabase, where: SQL): Promise<WorkAnalysisView['byProjectStatus']> {
  const result = await db.execute(sql`
    select status.project_id as "projectId", status.id as "statusId", status.name, status.stage, status.color, count(*)::int as count
    from issues i inner join project_statuses status on status.tenant_id = i.tenant_id and status.id = i.status_id
    where ${where}
    group by status.project_id, status.id, status.name, status.stage, status.color, status.position
    order by status.project_id, array_position(array['triage','backlog','planned','active','review','done','cancelled'], status.stage), status.position
  `);
  return (result.rows as WorkAnalysisView['byProjectStatus']).map(row => ({ ...row, count: Number(row.count) }));
}

async function pageFor(
  db: AnalysisDatabase,
  where: SQL,
  metricWhere: SQL,
  query: WorkAnalysisQuery,
): Promise<PageIssue[]> {
  const offset = (query.page - 1) * query.pageSize;
  const result = await db.execute(sql`
    select
      i.id, i.project_id as "projectId", project.name as "projectName", i.title, i.kind, i.severity, i.priority, i.status,
      i.status_id as "statusId", status.name as "statusName", status.color as "statusColor",
      priority_setting.label as "priorityLabel", priority_setting.color as "priorityColor",
      i.assignment_status as "assignmentStatus", i.target_date as "targetDate", i.committed_due_at as "committedDueAt",
      i.updated_at as "updatedAt", i.row_version as "rowVersion", i.estimate_hours as "estimateHours",
      i.actual_started_at as "actualStartedAt", i.actual_completed_at as "actualCompletedAt", i.blocked_reason as "blockedReason",
      assignee.id as "assigneeId", assignee.name as "assigneeName", assignee.active as "assigneeActive",
      reviewer.id as "reviewerId", reviewer.name as "reviewerName", reviewer.active as "reviewerActive",
      acceptor.id as "acceptorId", acceptor.name as "acceptorName", acceptor.active as "acceptorActive"
    from issues i
    inner join projects project on project.tenant_id = i.tenant_id and project.id = i.project_id
    inner join project_statuses status on status.tenant_id = i.tenant_id and status.id = i.status_id
    left join project_priority_settings priority_setting on priority_setting.tenant_id = i.tenant_id
      and priority_setting.project_id = i.project_id and priority_setting.level = i.priority
    left join people assignee on assignee.tenant_id = i.tenant_id and assignee.id = i.assignee_id
    left join people reviewer on reviewer.tenant_id = i.tenant_id and reviewer.id = i.reviewer_id
    left join people acceptor on acceptor.tenant_id = i.tenant_id and acceptor.id = i.acceptor_id
    where ${where} and ${metricWhere}
    order by i.updated_at desc, i.id desc
    limit ${query.pageSize} offset ${offset}
  `);
  return result.rows as PageIssue[];
}

async function eventsFor(
  db: AnalysisDatabase,
  tenantId: string,
  issueIds: string[],
): Promise<AnalysisEvent[]> {
  const result = await db.execute(sql`
    select e.id, e.entity_id as "issueId", e.action, e.details, e.created_at as at
    from audit_events e
    where e.tenant_id = ${tenantId} and e.entity_id = any(${sql.param(issueIds)}::uuid[])
      and e.action in ('issue.transitioned', 'issue.returned', 'issue.reopened', 'issue.blocked', 'issue.unblocked')
    order by e.entity_id asc, e.created_at asc, e.id asc
  `);
  return (result.rows as AnalysisEvent[]).map(event => ({ ...event, at: toIso(event.at) }));
}

async function loadsFor(
  db: AnalysisDatabase,
  tenantId: string,
  scopeIds: string[],
  allManagedIds: string[],
  personIds: string[],
  weekStart: string,
  asOf: string,
): Promise<LoadRow[]> {
  const result = await db.execute(sql`
    with selected as (
      select distinct p.id, p.name, p.active
      from people p
      where p.tenant_id = ${tenantId} and p.id = any(${sql.param(personIds)}::uuid[])
    ), scoped_allocations as (
      select a.person_id,
        coalesce(sum(a.hours) filter (where a.state = 'confirmed'), 0) as confirmed_hours,
        coalesce(sum(a.hours) filter (where a.state = 'tentative'), 0) as tentative_hours
      from allocations a inner join issues i on i.tenant_id = a.tenant_id and i.id = a.issue_id
      where a.tenant_id = ${tenantId} and a.week_start = ${weekStart}::date and i.project_id = any(${sql.param(scopeIds)}::uuid[])
      group by a.person_id
    ), other_authorized as (
      select a.person_id, coalesce(sum(a.hours), 0) as hours
      from allocations a inner join issues i on i.tenant_id = a.tenant_id and i.id = a.issue_id
      where a.tenant_id = ${tenantId} and a.week_start = ${weekStart}::date
        and i.project_id = any(${sql.param(allManagedIds)}::uuid[]) and not (i.project_id = any(${sql.param(scopeIds)}::uuid[]))
      group by a.person_id
    ), restricted_occupancy as (
      select distinct a.person_id
      from allocations a inner join issues i on i.tenant_id = a.tenant_id and i.id = a.issue_id
      where a.tenant_id = ${tenantId} and a.week_start = ${weekStart}::date
        and not (i.project_id = any(${sql.param(allManagedIds)}::uuid[]))
    ), assigned_work as (
      select i.assignee_id as person_id,
        count(*) filter (where i.status not in ('done', 'cancelled') and i.estimate_hours is null) as unestimated_count,
        count(*) filter (where i.status not in ('done', 'cancelled') and (i.planned_start is null or i.planned_end is null)) as unscheduled_count
      from issues i
      where i.tenant_id = ${tenantId} and i.project_id = any(${sql.param(scopeIds)}::uuid[]) and i.assignee_id is not null
      group by i.assignee_id
    ), current_reviews as (
      select selected.id as person_id, count(distinct i.id) as review_count
      from selected left join issues i on i.tenant_id = ${tenantId} and i.project_id = any(${sql.param(scopeIds)}::uuid[])
        and i.status = 'review' and (i.reviewer_id = selected.id or i.acceptor_id = selected.id)
      group by selected.id
    )
    select
      selected.id as "personId", selected.name as "personName", selected.active as "personActive",
      capacity.gross_hours as "grossHours", capacity.unavailable_hours as "unavailableHours",
      capacity.fixed_hours as "fixedHours", capacity.buffer_hours as "bufferHours",
      case when capacity.person_id is null then null else capacity.gross_hours - capacity.unavailable_hours - capacity.fixed_hours - capacity.buffer_hours end as "availableHours",
      coalesce(scoped_allocations.confirmed_hours, 0) as "confirmedHours",
      coalesce(scoped_allocations.tentative_hours, 0) as "tentativeHours",
      coalesce(other_authorized.hours, 0) as "otherAuthorizedHours",
      coalesce(assigned_work.unestimated_count, 0) as "unestimatedCount",
      coalesce(assigned_work.unscheduled_count, 0) as "unscheduledCount",
      coalesce(current_reviews.review_count, 0) as "reviewCount",
      (restricted_occupancy.person_id is not null) as "hasUnauthorizedOccupancy",
      capacity.updated_at as "capacityUpdatedAt",
      case when capacity.person_id is null then null else capacity.updated_at >= ${asOf}::timestamptz - interval '${sql.raw(String(capacityStaleDays))} days' end as "capacityFresh"
    from selected
    left join capacity_windows capacity on capacity.tenant_id = ${tenantId} and capacity.person_id = selected.id and capacity.week_start = ${weekStart}::date
    left join scoped_allocations on scoped_allocations.person_id = selected.id
    left join other_authorized on other_authorized.person_id = selected.id
    left join restricted_occupancy on restricted_occupancy.person_id = selected.id
    left join assigned_work on assigned_work.person_id = selected.id
    left join current_reviews on current_reviews.person_id = selected.id
    order by selected.name asc, selected.id asc
  `);
  return result.rows as LoadRow[];
}

function historiesForPage(page: PageIssue[], events: AnalysisEvent[], bounds: Bounds): Map<string, IssueHistory> {
  const byIssue = new Map<string, AnalysisEvent[]>();
  for (const event of events) {
    const issueEvents = byIssue.get(event.issueId) ?? [];
    issueEvents.push(event);
    byIssue.set(event.issueId, issueEvents);
  }
  const result = new Map<string, IssueHistory>();
  for (const issue of page) result.set(issue.id, historyForIssue(issue, byIssue.get(issue.id) ?? [], bounds));
  return result;
}

type Wait = { since: string | null; seconds: number | null; sourceEventId: string | null };
type IssueHistory = {
  reviewWait: Wait | null;
  blockedWait: Wait | null;
  periodReviewSeconds: number | null;
  periodBlockedSeconds: number | null;
  periodEvents: Array<{ id: string; action: string; at: string }>;
};

function historyForIssue(issue: PageIssue, events: AnalysisEvent[], bounds: Bounds): IssueHistory {
  const review = waitHistory(
    events,
    event => event.action === 'issue.transitioned' && details(event).to === 'review',
    event => event.action === 'issue.returned' || (event.action === 'issue.transitioned' && details(event).from === 'review' && details(event).to !== 'review'),
    issue.status === 'review',
    bounds,
  );
  const currentlyBlocked = issue.blockedReason !== null && !terminalStatuses.includes(issue.status as typeof terminalStatuses[number]);
  const blocked = waitHistory(
    events,
    event => event.action === 'issue.blocked',
    event => event.action === 'issue.unblocked' || event.action === 'issue.reopened'
      || (event.action === 'issue.transitioned' && (details(event).to === 'done' || details(event).to === 'cancelled')),
    currentlyBlocked,
    bounds,
    event => event.action === 'issue.unblocked',
  );
  return {
    reviewWait: issue.status === 'review' ? review.current : null,
    blockedWait: currentlyBlocked ? blocked.current : null,
    periodReviewSeconds: review.unknown ? null : review.seconds,
    periodBlockedSeconds: blocked.unknown ? null : blocked.seconds,
    periodEvents: events.filter(event => inPeriod(event.at, bounds)).map(event => ({ id: event.id, action: event.action, at: event.at })),
  };
}

function waitHistory(
  events: AnalysisEvent[],
  starts: (event: AnalysisEvent) => boolean,
  ends: (event: AnalysisEvent) => boolean,
  currentState: boolean,
  bounds: Bounds,
  provesMissingStart: (event: AnalysisEvent) => boolean = () => true,
): { current: Wait; seconds: number; unknown: boolean } {
  let started: AnalysisEvent | null = null;
  let seconds = 0;
  let unknown = false;
  for (const event of events) {
    if (starts(event)) {
      if (!started) started = event;
      continue;
    }
    if (!ends(event)) continue;
    if (!started) {
      if (provesMissingStart(event) && inPeriod(event.at, bounds)) unknown = true;
      continue;
    }
    seconds += clippedSeconds(started.at, event.at, bounds);
    started = null;
  }
  let current: Wait = { since: null, seconds: null, sourceEventId: null };
  if (started) {
    if (currentState) {
      seconds += clippedSeconds(started.at, bounds.observedEnd, bounds);
      current = {
        since: started.at,
        seconds: secondsBetween(started.at, bounds.asOf),
        sourceEventId: started.id,
      };
    } else if (intervalTouchesPeriod(started.at, bounds.asOf, bounds)) {
      unknown = true;
    }
  } else if (currentState) {
    unknown = true;
  }
  if (currentState && !started) current = { since: null, seconds: null, sourceEventId: null };
  return { current, seconds, unknown };
}

function toIssue(issue: PageIssue, history: IssueHistory | undefined, bounds: Bounds): WorkAnalysisIssue {
  const ageSeconds = !terminalStatuses.includes(issue.status as typeof terminalStatuses[number]) && issue.actualStartedAt
    ? secondsBetween(issue.actualStartedAt, bounds.asOf)
    : null;
  const completionSeconds = issue.status === 'done' && issue.actualStartedAt && issue.actualCompletedAt
    && Date.parse(issue.actualCompletedAt) >= Date.parse(issue.actualStartedAt)
    ? secondsBetween(issue.actualStartedAt, issue.actualCompletedAt)
    : null;
  return {
    id: issue.id,
    projectId: issue.projectId,
    projectName: issue.projectName,
    title: issue.title,
    kind: issue.kind,
    severity: issue.severity,
    priority: issue.priority,
    status: issue.status,
    statusId: issue.statusId,
    statusName: issue.statusName,
    statusColor: issue.statusColor,
    priorityLabel: issue.priorityLabel ?? issuePriorityLabels[issue.priority],
    priorityColor: issue.priorityColor ?? defaultPriorityColors[issue.priority],
    assignmentStatus: issue.assignmentStatus,
    assignee: personFromPage(issue.assigneeId, issue.assigneeName, issue.assigneeActive),
    reviewer: personFromPage(issue.reviewerId, issue.reviewerName, issue.reviewerActive),
    acceptor: personFromPage(issue.acceptorId, issue.acceptorName, issue.acceptorActive),
    targetDate: issue.targetDate,
    committedDueAt: iso(issue.committedDueAt),
    updatedAt: toIso(issue.updatedAt),
    rowVersion: Number(issue.rowVersion),
    estimateHours: nullableNumber(issue.estimateHours),
    ageSeconds,
    completionSeconds,
    reviewWait: history?.reviewWait ?? null,
    blockedWait: history?.blockedWait ?? null,
    periodReviewSeconds: history?.periodReviewSeconds ?? null,
    periodBlockedSeconds: history?.periodBlockedSeconds ?? null,
    periodEvents: history?.periodEvents ?? [],
    nextAction: nextAction(issue),
  };
}

function toLoad(row: LoadRow): WorkAnalysisLoad {
  const grossHours = nullableNumber(row.grossHours);
  const unavailableHours = nullableNumber(row.unavailableHours);
  const fixedHours = nullableNumber(row.fixedHours);
  const bufferHours = nullableNumber(row.bufferHours);
  const availableHours = nullableNumber(row.availableHours);
  const confirmedHours = number(row.confirmedHours);
  const tentativeHours = number(row.tentativeHours);
  const otherAuthorizedHours = number(row.otherAuthorizedHours);
  const unestimatedCount = number(row.unestimatedCount);
  const unscheduledCount = number(row.unscheduledCount);
  const reviewCount = number(row.reviewCount);
  const capacityState = grossHours === null ? 'missing' : row.capacityFresh ? 'fresh' : 'stale';
  const remainingAfterKnownHours = availableHours === null ? null : availableHours - confirmedHours - tentativeHours - otherAuthorizedHours;
  const unknownReasons: string[] = [];
  if (capacityState === 'missing') unknownReasons.push('缺少所选统计周的容量窗口。');
  if (capacityState === 'stale') unknownReasons.push(`容量窗口超过 ${capacityStaleDays} 天未更新。`);
  if (unestimatedCount > 0) unknownReasons.push('存在未估算的当前工作项。');
  if (unscheduledCount > 0) unknownReasons.push('存在未排期的当前工作项。');
  if (reviewCount > 0) unknownReasons.push('当前审核工作没有独立记录的工时。');
  if (row.hasUnauthorizedOccupancy) unknownReasons.push('存在未获授权项目的占用，未披露其项目或工时。');
  return {
    person: { id: row.personId, name: row.personName, active: row.personActive },
    grossHours,
    unavailableHours,
    fixedHours,
    bufferHours,
    availableHours,
    confirmedHours,
    tentativeHours,
    otherAuthorizedHours,
    remainingAfterKnownHours,
    remainingHours: unknownReasons.length === 0 ? remainingAfterKnownHours : null,
    reviewCount,
    reviewHours: reviewCount > 0 ? null : 0,
    unestimatedCount,
    unscheduledCount,
    capacityUpdatedAt: iso(row.capacityUpdatedAt),
    capacityState,
    unknownReasons,
  };
}

function nextAction(issue: PageIssue): string {
  if (issue.status === 'done' || issue.status === 'cancelled') return '工作项已结束';
  if (issue.blockedReason) return '等待解除阻塞';
  if (issue.status === 'triage') return '等待负责人分流';
  if (issue.status === 'review') {
    if (issue.reviewerId && issue.acceptorId) return '等待审核人与验收人处理';
    if (issue.reviewerId) return '等待审核人处理';
    if (issue.acceptorId) return '等待验收人处理';
    return '等待负责人处理审核';
  }
  if (!issue.assigneeId) return '等待负责人安排';
  if (issue.assignmentStatus === 'pending_ack') return '等待被安排人确认安排';
  if (issue.assignmentStatus === 'conflict') return '等待负责人处理安排冲突';
  if (issue.status === 'planned') return '等待实际负责人开始';
  return '等待实际负责人继续执行';
}

function emptyAnalysis(
  query: WorkAnalysisQuery,
  bounds: Bounds,
  managed: ManagedProject[],
  teamsForActor: Array<{ id: string; name: string }>,
  optionPeople: Array<{ id: string; name: string; active: boolean }>,
): WorkAnalysisView {
  const zeroMetrics = {
    all: 0, open: 0, triage: 0, overdue: 0, targetRisk: 0, pendingConfirmation: 0,
    conflicts: 0, review: 0, blocked: 0, stale: 0, completed: 0, reopened: 0, cancelled: 0,
  };
  return {
    asOf: bounds.asOf,
    timezone: bounds.timezone,
    window: { start: bounds.start, endExclusive: bounds.endExclusive, weekStart: query.weekStart },
    query,
    scope: { projects: [], coverage: 'authorized_only', notice: '当前没有可管理且未归档的项目。' },
    options: { projects: managed.map(toProject), teams: teamsForActor, people: optionPeople.map(toPerson) },
    rules: {
      issueStaleDays: staleDays,
      capacityStaleDays,
      targetRiskDays,
      notes: ['人员负载仅基于当前获授权读取的项目；没有获授权项目时不返回任何占用。'],
    },
    counts: zeroMetrics,
    byStatus: { triage: 0, backlog: 0, planned: 0, active: 0, review: 0, done: 0, cancelled: 0 },
    byPriority: { urgent: 0, high: 0, medium: 0, low: 0, none: 0 },
    bySeverity: { blocker: 0, critical: 0, major: 0, minor: 0 },
    byProjectStatus: [],
    durations: {
      averageAgeSeconds: null, ageKnownCount: 0, ageUnknownCount: 0,
      averageCompletionSeconds: null, completionKnownCount: 0, completionUnknownCount: 0,
      currentReviewSeconds: 0, currentReviewUnknownCount: 0,
      currentBlockedSeconds: 0, currentBlockedUnknownCount: 0,
      periodReviewSeconds: 0, periodReviewUnknownCount: 0,
      periodBlockedSeconds: 0, periodBlockedUnknownCount: 0,
    },
    completeness: { missingEstimates: 0, staleIssues: 0, unknownReviewStarts: 0, unknownBlockStarts: 0, sourceWatermark: null, notes: [] },
    loads: [],
    total: 0,
    items: [],
  };
}

function details(event: AnalysisEvent): EventDetails {
  if (!event.details || typeof event.details !== 'object' || Array.isArray(event.details)) return {};
  return event.details as EventDetails;
}

function personFromPage(id: string | null, name: string | null, active: boolean | null): WorkAnalysisPerson | null {
  return id && name !== null && active !== null ? { id, name, active } : null;
}

function toProject(project: ManagedProject): WorkAnalysisProject {
  return { id: project.id, name: project.name, teamId: project.teamId, parentId: project.parentId };
}

function toPerson(person: { id: string; name: string; active: boolean }): WorkAnalysisPerson {
  return { id: person.id, name: person.name, active: person.active };
}

function inPeriod(value: string, bounds: Bounds): boolean {
  const time = Date.parse(value);
  return time >= Date.parse(bounds.start) && time < Date.parse(bounds.observedEnd);
}

function intervalTouchesPeriod(start: string, end: string, bounds: Bounds): boolean {
  return Date.parse(start) < Date.parse(bounds.observedEnd) && Date.parse(end) > Date.parse(bounds.start);
}

function clippedSeconds(start: string, end: string, bounds: Bounds): number {
  const clippedStart = Math.max(Date.parse(start), Date.parse(bounds.start));
  const clippedEnd = Math.min(Date.parse(end), Date.parse(bounds.observedEnd));
  return Math.max(0, Math.floor((clippedEnd - clippedStart) / 1000));
}

function secondsBetween(start: string, end: string): number {
  return Math.max(0, Math.floor((Date.parse(end) - Date.parse(start)) / 1000));
}

function toIso(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new DomainError(409, 'ANALYSIS_SOURCE_TIME_INVALID', '分析数据包含无效时间戳');
  return date.toISOString();
}

function iso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || value instanceof Date) return toIso(value);
  throw new DomainError(409, 'ANALYSIS_SOURCE_TIME_INVALID', '分析数据包含无效时间戳');
}

function number(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Number(value);
  if (typeof value === 'bigint') return Number(value);
  if (value === null || value === undefined) return 0;
  return Number(value);
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}
