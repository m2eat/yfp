import { describe, expect, it } from 'vitest';
import {
  issueFiltersFromViewQuery,
  viewQueryFromSearchParams,
  viewQueryKey,
  viewQuerySchema,
  viewQueryToSearchParams,
  viewSaveInputSchema,
} from '../src/views.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('view query and the work item page URL', () => {
  it('round-trips every filter, the grouping, the sort and the display', () => {
    const query = viewQuerySchema.parse({
      stages: ['review', 'active'], statusIds: [id(1)], kind: 'bug', priority: 'urgent', severity: 'critical',
      assigneeId: 'me', handlerId: id(2), creatorId: id(3), assignmentStatus: 'pending_ack', label: '前端', labelGroup: '平台',
      moduleId: id(4), milestoneId: id(5), parentId: id(6), hasChildren: false,
      date: { field: 'committed', from: '2026-10-01', to: '2026-12-31' }, search: '超时', overdue: true, groupBy: 'assignee', sort: 'priority',
    });
    const display = { mode: 'board' as const, nested: true, swimlane: 'priority' as const, columns: ['kind' as const, 'project' as const] };
    const params = viewQueryToSearchParams(query, display);
    expect(params.get('status')).toBe('active,review');
    expect(params.get('view')).toBe('board');
    const parsed = viewQueryFromSearchParams(params);
    expect(parsed.invalid).toEqual([]);
    expect(parsed.query).toEqual({ ...query, stages: ['active', 'review'] });
    expect(parsed.display).toEqual(display);
    expect(viewQueryKey(parsed.query)).toBe(viewQueryKey(query));
  });

  it('keeps the default query short, reads open and all stages, and an open-ended date range', () => {
    const empty = viewQueryToSearchParams(viewQuerySchema.parse({}));
    expect([...empty.keys()]).toEqual(['status']);
    expect(empty.get('status')).toBe('all');
    expect(viewQueryFromSearchParams(new URLSearchParams('status=open')).query.stages).toEqual(['triage', 'backlog', 'planned', 'active', 'review']);
    const range = viewQueryFromSearchParams(new URLSearchParams('date=target:..2026-11-30'));
    expect(range.query.date).toEqual({ field: 'target', from: null, to: '2026-11-30' });
    expect(viewQueryFromSearchParams(viewQueryToSearchParams(range.query)).query).toEqual(range.query);
  });

  it('leaves other URL parameters alone and names the values it does not understand', () => {
    const base = new URLSearchParams('mode=project&page=3&priority=high&view=gantt');
    const next = viewQueryToSearchParams(viewQuerySchema.parse({ kind: 'task' }), undefined, base);
    expect(next.get('mode')).toBe('project');
    expect(next.get('page')).toBe('3');
    expect(next.get('view')).toBe('gantt');
    expect(next.get('priority')).toBeNull();
    const bad = viewQueryFromSearchParams(new URLSearchParams('kind=epic&assignee=someone&date=created:2026-12-31..2026-01-01&children=2&status=done,later'));
    expect(bad.invalid.sort()).toEqual(['assignee', 'children', 'date', 'kind', 'status']);
    expect(bad.query).toEqual(viewQuerySchema.parse({}));
  });

  it('turns a query into list filters with `me` read as the viewer', () => {
    const filters = issueFiltersFromViewQuery(viewQuerySchema.parse({ assigneeId: 'me', creatorId: id(7), date: { field: 'created', from: '2026-12-01' } }), id(9));
    expect(filters).toEqual({ status: [], statusId: [], assigneeId: id(9), creatorId: id(7), dateField: 'created', dateFrom: '2026-12-01', sort: 'created' });
  });

  it('keeps a project view to its own project', () => {
    const base = { name: '视图', source: { projectIds: [id(1)] } };
    expect(viewSaveInputSchema.safeParse({ ...base, scope: 'project', projectId: id(1) }).success).toBe(true);
    expect(viewSaveInputSchema.safeParse({ ...base, scope: 'project', projectId: id(2) }).success).toBe(false);
    expect(viewSaveInputSchema.safeParse({ ...base, scope: 'personal', projectId: id(1) }).success).toBe(false);
    expect(viewSaveInputSchema.safeParse({ ...base, scope: 'personal', fixedIssueIds: [id(3)] }).success).toBe(false);
  });
});
