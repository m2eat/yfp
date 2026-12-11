/** The plan as `identity_plan_org_setup` answers it (OrgSetupPlanView). */
export type Plan = {
  steps: Array<{ action: 'create' | 'update'; entity: string; project: string | null; key: string; changes: Array<{ field: string; from: unknown; to: unknown }> }>;
  unchanged: number;
  problems: Array<{ path: string; message: string }>;
  planHash: string | null;
  summary: string;
};

const ENTITY: Record<string, string> = {
  position: '岗位', grade: '职级', person: '人员', team: '团队', project: '项目', member: '成员',
  label: '标签', label_settings: '标签设置', milestone: '里程碑', module: '模块',
};

/** A readable plan: one line per step (`+` new, `~` changed) with the changed fields, then the problems. */
export function formatPlan(plan: Plan): string {
  const lines = [plan.summary, ''];
  for (const step of plan.steps) {
    const where = step.project ? `${step.project} / ${step.key}` : step.key;
    lines.push(`${step.action === 'create' ? '+' : '~'} ${ENTITY[step.entity] ?? step.entity}  ${where}`);
    for (const change of step.changes) {
      lines.push(step.action === 'create'
        ? `    ${change.field}: ${show(change.to)}`
        : `    ${change.field}: ${show(change.from)} → ${show(change.to)}`);
    }
  }
  if (plan.problems.length > 0) {
    lines.push('', `问题（${plan.problems.length}）：`);
    for (const problem of plan.problems) lines.push(`  ✗ ${problem.path}  ${problem.message}`);
  }
  return `${lines.join('\n')}\n`;
}

function show(value: unknown): string {
  if (value === null || value === undefined || value === '') return '（空）';
  if (Array.isArray(value)) return value.length === 0 ? '（空）' : value.join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}
