import { createHash, randomUUID } from 'node:crypto';
import { clearTestModuleState } from './module-fixtures.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  allocations,
  auditEvents,
  capacityWindows,
  closeRuntime,
  createRuntime,
  externalIdentities,
  issueCommitments,
  issueDependencies,
  issueFeatureHistories,
  issueFeatureHistoryLinks,
  issues,
  memberships,
  notificationDeliveries,
  notifications,
  people,
  roleGrants,
  projects,
  proposals,
  runEvents,
  runs,
  sessions,
  teams,
  tenants,
  workIntakes,
  type Runtime,
} from '@yfp/database';
import type { Actor } from '@yfp/contracts';
import { AdministrationService } from '../src/administration.js';
import { AuthService } from '../src/auth.js';
import { WorkService } from '../src/work.js';
import { CodeAccountStore } from '../src/people-profile.js';
import { resolveRecipients } from '../src/recipients.js';
import { csvCell, DataExportService } from '../src/data-export.js';
import { deliveryPlan, NotificationPreferenceService } from '../src/notification-preferences.js';
import { organizationAdminGrant, projectGrant } from '../../../test/authorization-fixtures.js';
import { createBackend } from '../src/modules.js';
import { workScenarioDefaults } from '@yfp/contracts';

/** These tests exercise strict arrangement; new projects default to simple collaboration. */
const strictScenario = { ...workScenarioDefaults('strict'), version: 1 };

let runtime: Runtime;
let administration: AdministrationService;
let auth: AuthService;
let work: WorkService;
const fixtureTenants = new Set<string>();
const fixturePeople = new Set<string>();

const monday = new Date();
monday.setUTCHours(0, 0, 0, 0);
monday.setUTCDate(monday.getUTCDate() + ((8 - monday.getUTCDay()) % 7 || 7));
const weekStart = monday.toISOString().slice(0, 10);
const dueAt = new Date(monday.getTime() + 4 * 86400000 + 9 * 3600000).toISOString();
const issueInput = {
  title: '可移交的项目任务',
  body: '需要在项目管理闭环中持续可见',
  acceptance: '管理者可以安全维护人员和项目状态',
  priority: 'medium' as const,
  estimateHours: 8,
  targetDate: null,
};

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL || new URL(process.env.TEST_DATABASE_URL).pathname !== '/yfp_test') {
    throw new Error('Run migrations against isolated /yfp_test and set TEST_DATABASE_URL');
  }
  runtime = await createRuntime(process.env.TEST_DATABASE_URL);
  const backend = createBackend(runtime);
  work = backend.get('work');
  administration = backend.get('administration');
  auth = backend.get('auth');
}, 30000);

afterEach(async () => {
  await cleanupFixtures();
});

afterAll(async () => {
  await cleanupFixtures();
  if (runtime) await closeRuntime(runtime);
});

type Fixture = {
  tenantId: string;
  teamId: string;
  projectId: string;
  admin: Actor;
  coAdmin: Actor;
  manager: Actor;
  coManager: Actor;
  member: Actor;
  roleCandidate: Actor;
  otherAdmin: Actor;
};

async function fixture(): Promise<Fixture> {
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const teamId = randomUUID();
  const projectId = randomUUID();
  const admin: Actor = { tenantId, personId: randomUUID() };
  const coAdmin: Actor = { tenantId, personId: randomUUID() };
  const manager: Actor = { tenantId, personId: randomUUID() };
  const coManager: Actor = { tenantId, personId: randomUUID() };
  const member: Actor = { tenantId, personId: randomUUID() };
  const roleCandidate: Actor = { tenantId, personId: randomUUID() };
  const otherAdmin: Actor = { tenantId: otherTenantId, personId: randomUUID() };
  fixtureTenants.add(tenantId);
  fixtureTenants.add(otherTenantId);
  for (const actor of [admin, coAdmin, manager, coManager, member, roleCandidate, otherAdmin]) {
    fixturePeople.add(actor.personId);
  }

  await runtime.db.insert(tenants).values([
    { id: tenantId, name: '管理回归租户', feishuTenantKey: `test_admin_${tenantId}` },
    { id: otherTenantId, name: '隔离租户', feishuTenantKey: `test_admin_${otherTenantId}` },
  ]);
  await runtime.db.insert(teams).values({ id: teamId, tenantId, name: '交付团队' });
  await runtime.db.insert(projects).values({ scenario: strictScenario, id: projectId, tenantId, teamId, name: '受限项目' });
  await runtime.db.insert(people).values([
    { id: admin.personId, tenantId, name: '组织管理员' },
    { id: coAdmin.personId, tenantId, name: '备用管理员' },
    { id: manager.personId, tenantId, name: '项目经理' },
    { id: coManager.personId, tenantId, name: '联合经理' },
    { id: member.personId, tenantId, name: '项目成员', skills: ['TypeScript'] },
    { id: roleCandidate.personId, tenantId, name: '待调整成员' },
    { id: otherAdmin.personId, tenantId: otherTenantId, name: '隔离管理员' },
  ]);
  await runtime.db.insert(memberships).values([
    { tenantId, projectId, personId: manager.personId },
    { tenantId, projectId, personId: coManager.personId },
    { tenantId, projectId, personId: member.personId },
    { tenantId, projectId, personId: roleCandidate.personId },
  ]);
  await runtime.db.insert(roleGrants).values([
    organizationAdminGrant(tenantId, admin.personId),
    organizationAdminGrant(tenantId, coAdmin.personId),
    organizationAdminGrant(otherTenantId, otherAdmin.personId),
    projectGrant(tenantId, manager.personId, projectId, 'manager'),
    projectGrant(tenantId, coManager.personId, projectId, 'manager'),
    projectGrant(tenantId, member.personId, projectId, 'member'),
    projectGrant(tenantId, roleCandidate.personId, projectId, 'member'),
  ]);

  return { tenantId, teamId, projectId, admin, coAdmin, manager, coManager, member, roleCandidate, otherAdmin };
}

function personUpdate(
  person: { rowVersion: number; name: string; jobTitle: string; skills: string[]; responsibilities: string; isAdmin: boolean; active: boolean },
  changes: Partial<{ name: string; jobTitle: string; skills: string[]; responsibilities: string; isAdmin: boolean; active: boolean; acknowledgeOutstanding: boolean }> = {},
) {
  return {
    version: person.rowVersion,
    name: person.name,
    jobTitle: person.jobTitle,
    skills: person.skills,
    responsibilities: person.responsibilities,
    isAdmin: person.isAdmin,
    active: person.active,
    acknowledgeOutstanding: false,
    ...changes,
  };
}
function errorStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object' || !('status' in error) || typeof error.status !== 'number') return null;
  return error.status;
}

async function expectCrossTenantRejection(command: Promise<unknown>): Promise<void> {
  try {
    await command;
    throw new Error('Expected cross-tenant request to be rejected');
  } catch (error) {
    const status = errorStatus(error);
    if (status === null) throw error;
    expect([403, 404]).toContain(status);
  }
}


async function cleanupFixtures(): Promise<void> {
  const tenantIds = [...fixtureTenants];
  const personIds = [...fixturePeople];
  fixtureTenants.clear();
  fixturePeople.clear();
  for (const tenantId of tenantIds) await cleanupTenant(tenantId, personIds);
}

async function cleanupTenant(tenantId: string, personIds: string[]): Promise<void> {
  await clearTestModuleState(runtime.db, tenantId);
  const knownTables: Record<string, true> = {
    allocations: true,
    audit_events: true,
    capacity_windows: true,
    external_identities: true,
    issue_commitments: true,
    issue_dependencies: true,
    issue_feature_histories: true,
    issue_feature_history_links: true,
    // Removed by cascade with their issues and projects.
    issue_status_changes: true,
    issues: true,
    memberships: true,
    role_grants: true,
    notification_deliveries: true,
    notifications: true,
    people: true,
    projects: true,
    project_statuses: true,
    proposals: true,
    run_events: true,
    runs: true,
    sessions: true,
    teams: true,
    tenants: true,
    work_intakes: true,
  };
  const { rows } = await runtime.pool.query<{ table_name: string; has_tenant_id: boolean; has_person_id: boolean }>(`
    select
      table_name,
      bool_or(column_name = 'tenant_id') as has_tenant_id,
      bool_or(column_name = 'person_id') as has_person_id
    from information_schema.columns
    where table_schema = 'public' and column_name in ('tenant_id', 'person_id')
    group by table_name
  `);
  await runtime.pool.query(
    'update people set position_id = null, grade_id = null, manager_id = null, department_id = null where tenant_id = $1',
    [tenantId],
  );
  await runtime.pool.query('update projects set lead_id = null where tenant_id = $1', [tenantId]);
  await runtime.pool.query('delete from project_key_aliases where tenant_id = $1', [tenantId]);
  await runtime.pool.query('update issues set module_id = null, milestone_id = null where tenant_id = $1', [tenantId]);
  await runtime.pool.query('delete from milestones where tenant_id = $1', [tenantId]);
  await runtime.pool.query('delete from project_modules where tenant_id = $1', [tenantId]);
  await runtime.pool.query('update teams set leader_id = null, department_id = null where tenant_id = $1', [tenantId]);
  for (const { table_name: tableName, has_tenant_id: hasTenantId, has_person_id: hasPersonId } of rows) {
    if (knownTables[tableName] || !/^[a-z_]+$/.test(tableName)) continue;
    if (hasTenantId) {
      await runtime.pool.query(`delete from "${tableName}" where tenant_id = $1`, [tenantId]);
    } else if (hasPersonId && personIds.length > 0) {
      await runtime.pool.query(`delete from "${tableName}" where person_id = any($1::uuid[])`, [personIds]);
    }
  }
  await runtime.db.transaction(async tx => {
    await tx.delete(notificationDeliveries).where(eq(notificationDeliveries.tenantId, tenantId));
    await tx.delete(notifications).where(eq(notifications.tenantId, tenantId));
    await tx.delete(auditEvents).where(eq(auditEvents.tenantId, tenantId));
    await tx.delete(runEvents).where(eq(runEvents.tenantId, tenantId));
    await tx.delete(proposals).where(eq(proposals.tenantId, tenantId));
    await tx.delete(workIntakes).where(eq(workIntakes.tenantId, tenantId));
    await tx.delete(issueDependencies).where(eq(issueDependencies.tenantId, tenantId));
    await tx.delete(issueFeatureHistoryLinks).where(eq(issueFeatureHistoryLinks.tenantId, tenantId));
    await tx.delete(issueFeatureHistories).where(eq(issueFeatureHistories.tenantId, tenantId));
    await tx.delete(issueCommitments).where(eq(issueCommitments.tenantId, tenantId));
    await tx.delete(allocations).where(eq(allocations.tenantId, tenantId));
    await tx.delete(issues).where(eq(issues.tenantId, tenantId));
    await tx.delete(runs).where(eq(runs.tenantId, tenantId));
    await tx.delete(capacityWindows).where(eq(capacityWindows.tenantId, tenantId));
    await tx.delete(sessions).where(eq(sessions.tenantId, tenantId));
    await tx.delete(externalIdentities).where(eq(externalIdentities.tenantId, tenantId));
    await tx.delete(roleGrants).where(eq(roleGrants.tenantId, tenantId));
    await tx.delete(memberships).where(eq(memberships.tenantId, tenantId));
    await tx.delete(projects).where(eq(projects.tenantId, tenantId));
    await tx.delete(people).where(eq(people.tenantId, tenantId));
    await tx.delete(teams).where(eq(teams.tenantId, tenantId));
    await tx.delete(tenants).where(eq(tenants.id, tenantId));
  });
}

describe('真实隔离数据库中的管理闭环', () => {
  it('岗位与职级由组织管理员维护，停用后不能新选但已用者保留', async () => {
    const f = await fixture();
    const frontend = await administration.createPosition(f.admin, {
      name: '前端工程师', description: '负责 Web 前端', defaultDuties: ['executor'], skills: ['React'], sortOrder: 1,
    });
    await expect(administration.createPosition(f.admin, { name: '前端工程师', description: '', defaultDuties: [], skills: [], sortOrder: 2 }))
      .rejects.toMatchObject({ code: 'POSITION_NAME_TAKEN' });
    await expect(administration.createPosition(f.member, { name: '测试工程师', description: '', defaultDuties: [], skills: [], sortOrder: 2 }))
      .rejects.toMatchObject({ code: 'ORG_ADMIN_REQUIRED' });
    const p6 = await administration.createGrade(f.admin, { name: 'P6', rank: 6, description: '' });
    const p7 = await administration.createGrade(f.admin, { name: 'P7', rank: 7, description: '' });
    await expect(administration.createGrade(f.admin, { name: 'P6+', rank: 6, description: '' }))
      .rejects.toMatchObject({ code: 'GRADE_RANK_TAKEN' });
    expect((await administration.listGrades(f.member)).map(grade => grade.name)).toEqual(['P7', 'P6']);

    const [member] = (await administration.listPeople(f.admin, 1)).items.filter(person => person.id === f.member.personId);
    const assigned = await administration.updatePerson(f.admin, f.member.personId, {
      ...personUpdate(member!), positionId: frontend.id, gradeId: p6.id,
    });
    expect(assigned).toMatchObject({ positionName: '前端工程师', gradeName: 'P6' });
    expect((await administration.listPositions(f.member))[0]).toMatchObject({ name: '前端工程师', memberCount: 1, defaultDuties: ['executor'] });

    const archived = await administration.updatePosition(f.admin, frontend.id, {
      name: frontend.name, description: frontend.description, defaultDuties: frontend.defaultDuties,
      skills: frontend.skills, sortOrder: frontend.sortOrder, version: frontend.rowVersion, archived: true,
    });
    await expect(administration.updatePosition(f.admin, frontend.id, {
      name: '旧名称', description: '', defaultDuties: [], skills: [], sortOrder: 0, version: frontend.rowVersion, archived: false,
    })).rejects.toMatchObject({ code: 'CATALOG_VERSION_CONFLICT' });
    const kept = await administration.updatePerson(f.admin, f.member.personId, { ...personUpdate(assigned), gradeId: p7.id });
    expect(kept).toMatchObject({ positionName: '前端工程师', gradeName: 'P7' });

    const [other] = (await administration.listPeople(f.admin, 1)).items.filter(person => person.id === f.coManager.personId);
    await expect(administration.updatePerson(f.admin, f.coManager.personId, { ...personUpdate(other!), positionId: archived.id }))
      .rejects.toMatchObject({ code: 'CATALOG_ENTRY_ARCHIVED' });
  });

  it('技能熟练度只保留所列技能，个人工时覆盖组织默认值并用于容量预填', async () => {
    const f = await fixture();
    const [member] = (await administration.listPeople(f.admin, 1)).items.filter(person => person.id === f.member.personId);
    const updated = await administration.updatePerson(f.admin, f.member.personId, {
      ...personUpdate(member!, { skills: ['TypeScript', 'React'] }), skillLevels: { TypeScript: 3, Go: 1 },
    });
    expect(updated.skillLevels).toEqual({ TypeScript: 3 });
    const renamed = await administration.updatePerson(f.admin, f.member.personId, personUpdate(updated, { skills: ['React'] }));
    expect(renamed.skillLevels).toEqual({});

    await expect(administration.updateWorkCalendar(f.member, { defaultWeeklyHours: 30 })).rejects.toMatchObject({ code: 'ORG_ADMIN_REQUIRED' });
    expect(await administration.updateWorkCalendar(f.admin, { defaultWeeklyHours: 32 })).toEqual({ defaultWeeklyHours: 32 });
    await administration.updatePerson(f.admin, f.member.personId, { ...personUpdate(renamed), weeklyHours: 20 });
    const capacity = await work.listCapacity(f.manager, f.projectId, weekStart);
    expect(capacity.find(row => row.person.id === f.member.personId)?.defaultGrossHours).toBe(20);
    expect(capacity.find(row => row.person.id === f.manager.personId)?.defaultGrossHours).toBe(32);
  });

  it('系统名称只能由组织管理员修改，登录前后都显示它，清空后恢复默认', async () => {
    const f = await fixture();
    const previousTenantKey = process.env.FEISHU_TENANT_KEY;
    process.env.FEISHU_TENANT_KEY = `test_admin_${f.tenantId}`;
    try {
      expect(await auth.site()).toEqual({ name: '项目管理', custom: false });
      await expect(administration.updateSite(f.member, { siteName: '交付中心' })).rejects.toMatchObject({ code: 'ORG_ADMIN_REQUIRED' });
      await expect(administration.updateSite(f.admin, { siteName: '   ' })).rejects.toThrow();

      expect(await administration.updateSite(f.admin, { siteName: '  交付中心 ' })).toEqual({ name: '交付中心', custom: true });
      expect(await auth.site()).toEqual({ name: '交付中心', custom: true });
      expect((await auth.session(f.member, 'csrf-for-site-check')).site).toEqual({ name: '交付中心', custom: true });

      expect(await administration.updateSite(f.admin, { siteName: null })).toEqual({ name: '项目管理', custom: false });
      expect((await auth.session(f.member, 'csrf-for-site-check')).site).toEqual({ name: '项目管理', custom: false });
    } finally {
      if (previousTenantKey === undefined) delete process.env.FEISHU_TENANT_KEY;
      else process.env.FEISHU_TENANT_KEY = previousTenantKey;
    }
  });

  it('代码平台账号由本人或组织管理员绑定，同一账号只能属于一人', async () => {
    const f = await fixture();
    const own = await administration.addCodeAccount(f.member, f.member.personId, { platform: 'github', host: '', username: 'Octo-Dev' });
    expect(own).toMatchObject({ platform: 'github', host: 'github.com', username: 'Octo-Dev' });
    await administration.addCodeAccount(f.admin, f.manager.personId, { platform: 'gitea', host: 'https://Git.Example.com:8443/org', username: 'lead' });
    expect((await administration.listCodeAccounts(f.manager, f.manager.personId))[0]).toMatchObject({ host: 'git.example.com:8443' });

    await expect(administration.addCodeAccount(f.member, f.manager.personId, { platform: 'github', host: 'github.com', username: 'x' }))
      .rejects.toMatchObject({ code: 'ORG_ADMIN_REQUIRED' });
    await expect(administration.addCodeAccount(f.manager, f.manager.personId, { platform: 'github', host: 'github.com', username: 'octo-dev' }))
      .rejects.toMatchObject({ code: 'CODE_ACCOUNT_TAKEN' });
    await expect(administration.addCodeAccount(f.member, f.member.personId, { platform: 'gitea', host: 'user:pw@git.example.com', username: 'y' }))
      .rejects.toMatchObject({ code: 'INVALID_CODE_HOST' });

    const store = new CodeAccountStore(runtime);
    expect(await store.personFor(f.tenantId, 'github', 'https://github.com', 'OCTO-DEV')).toBe(f.member.personId);
    expect(await store.personFor(f.tenantId, 'gitlab', 'gitlab.com', 'octo-dev')).toBeNull();

    await administration.removeCodeAccount(f.member, f.member.personId, own.id);
    expect(await administration.listCodeAccounts(f.member, f.member.personId)).toEqual([]);
  });

  it('团队可设置在职负责人，名称更新时保留负责人', async () => {
    const f = await fixture();
    const team = (await administration.listTeams(f.admin)).find(item => item.id === f.teamId)!;
    expect(team).toMatchObject({ leaderId: null, departmentId: null });
    const led = await administration.updateTeam(f.admin, f.teamId, { name: team.name, version: team.rowVersion, leaderId: f.manager.personId });
    expect(led).toMatchObject({ leaderName: '项目经理' });
    const renamed = await administration.updateTeam(f.admin, f.teamId, { name: '平台团队', version: led.rowVersion });
    expect(renamed).toMatchObject({ name: '平台团队', leaderName: '项目经理' });
    await expect(administration.updateTeam(f.admin, f.teamId, { name: '平台团队', version: renamed.rowVersion, departmentId: randomUUID() }))
      .rejects.toMatchObject({ code: 'INVALID_TEAM_DEPARTMENT' });
    await runtime.db.update(people).set({ active: false }).where(eq(people.id, f.coManager.personId));
    await expect(administration.createTeam(f.admin, { name: '新团队', leaderId: f.coManager.personId }))
      .rejects.toMatchObject({ code: 'INVALID_TEAM_LEADER' });
  });

  it('人员资料只在汇报线、同项目成员与组织管理员范围内可见', async () => {
    const f = await fixture();
    await runtime.db.update(people).set({ managerId: f.admin.personId, managerSource: 'manual', skillLevels: { TypeScript: 3 } })
      .where(eq(people.id, f.member.personId));
    const visible = (await administration.directoryPeople(f.member, {})).map(person => person.name).sort();
    expect(visible).toEqual(['组织管理员', '联合经理', '项目成员', '项目经理', '待调整成员'].sort());
    expect((await administration.directoryPeople(f.admin, { limit: 200 })).map(person => person.name)).toContain('备用管理员');
    expect((await administration.directoryPeople(f.manager, {})).map(person => person.name)).not.toContain('组织管理员');

    expect((await administration.directoryPeople(f.manager, { skill: 'typescript', minSkillLevel: 3 })).map(person => person.id))
      .toEqual([f.member.personId]);
    const chain = await administration.reportingChain(f.member, f.member.personId);
    expect(chain.managers.map(person => person.name)).toEqual(['组织管理员']);
    expect((await administration.reportingChain(f.admin, f.admin.personId)).directReports.map(person => person.name)).toEqual(['项目成员']);
    await expect(administration.reportingChain(f.manager, f.coAdmin.personId)).rejects.toMatchObject({ code: 'PERSON_NOT_VISIBLE' });
    // The manager sees the member but not the member's manager, so the chain stops there.
    expect((await administration.reportingChain(f.manager, f.member.personId)).managers).toEqual([]);
  });

  it('项目记录状态、负责人、周期与目标，归档仍表示已结项', async () => {
    const f = await fixture();
    const current = await administration.getProject(f.manager, f.projectId);
    expect(current).toMatchObject({ status: 'active', leadId: null, goal: '' });
    const updated = await administration.updateProject(f.manager, f.projectId, {
      version: current.rowVersion, name: current.name, description: current.description, archived: false,
      status: 'paused', leadId: f.manager.personId, startDate: '2026-11-01', endDate: '2026-12-31', goal: '完成支付改造',
    });
    expect(updated).toMatchObject({ status: 'paused', leadName: '项目经理', startDate: '2026-11-01', endDate: '2026-12-31', goal: '完成支付改造' });
    const renamed = await administration.updateProject(f.manager, f.projectId, {
      version: updated.rowVersion, name: '支付二期', description: '', archived: false,
    });
    expect(renamed).toMatchObject({ name: '支付二期', status: 'paused', leadName: '项目经理', endDate: '2026-12-31' });
    await expect(administration.updateProject(f.manager, f.projectId, {
      version: renamed.rowVersion, name: '支付二期', description: '', archived: false, startDate: '2027-01-15',
    })).rejects.toMatchObject({ code: 'INVALID_PROJECT_DATES' });
    await runtime.db.update(people).set({ active: false }).where(eq(people.id, f.coManager.personId));
    await expect(administration.updateProject(f.manager, f.projectId, {
      version: renamed.rowVersion, name: '支付二期', description: '', archived: false, leadId: f.coManager.personId,
    })).rejects.toMatchObject({ code: 'INVALID_PROJECT_LEAD' });
    expect((await work.listProjects(f.manager)).find(project => project.id === f.projectId)).toMatchObject({ status: 'paused', leadName: '项目经理' });
  });

  it('工作项按项目自动编号，改前缀后旧编号仍可检索', async () => {
    const f = await fixture();
    const project = await administration.getProject(f.manager, f.projectId);
    expect(project.key).toMatch(/^P\d+$/);
    await runtime.db.insert(issues).values([
      { tenantId: f.tenantId, projectId: f.projectId, teamId: f.teamId, title: '第一项' },
      { tenantId: f.tenantId, projectId: f.projectId, teamId: f.teamId, title: '第二项' },
    ]);
    const before = await work.listIssues(f.manager, f.projectId);
    expect(before.map(issue => issue.key).sort()).toEqual([`${project.key}-1`, `${project.key}-2`]);

    const rekeyed = await administration.updateProject(f.manager, f.projectId, {
      version: project.rowVersion, name: project.name, description: project.description, archived: false, key: 'pay',
    });
    expect(rekeyed.key).toBe('PAY');
    const second = (await work.listIssues(f.manager, f.projectId)).find(issue => issue.title === '第二项')!;
    expect(second).toMatchObject({ number: 2, key: 'PAY-2' });
    const byNew = await work.queryIssues(f.manager, f.projectId, { search: 'PAY-2' });
    const byOld = await work.queryIssues(f.manager, f.projectId, { search: `${project.key}-2` });
    expect(byNew.items.map(issue => issue.id)).toEqual([second.id]);
    expect(byOld.items.map(issue => issue.id)).toEqual([second.id]);

    await runtime.db.insert(issues).values({ tenantId: f.tenantId, projectId: f.projectId, teamId: f.teamId, title: '第三项' });
    expect((await work.listIssues(f.manager, f.projectId)).find(issue => issue.title === '第三项')?.key).toBe('PAY-3');
    await expect(administration.createProject(f.admin, { teamId: f.teamId, parentId: null, name: '另一个', description: '', key: project.key }))
      .rejects.toMatchObject({ code: 'PROJECT_KEY_TAKEN' });
  });

  it('项目模块记录负责人与默认评审人，新建工作项沿用模块评审人', async () => {
    const f = await fixture();
    await runtime.db.update(memberships).set({ duties: ['executor', 'reviewer'] }).where(eq(memberships.personId, f.coManager.personId));
    await expect(work.createModule(f.member, f.projectId, { name: '支付', ownerId: f.member.personId }))
      .rejects.toMatchObject({ status: 403 });
    await work.updateHandlerScope(f.manager, f.projectId, { handlerScope: 'duty' });
    await expect(work.createModule(f.manager, f.projectId, { name: '支付', reviewerId: f.member.personId }))
      .rejects.toMatchObject({ status: 409 });
    await expect(work.createModule(f.manager, f.projectId, { name: '支付', reviewerId: f.roleCandidate.personId }))
      .rejects.toMatchObject({ status: 409 });
    const payment = await work.createModule(f.manager, f.projectId, {
      name: '支付', ownerId: f.member.personId, reviewerId: f.coManager.personId, repoPaths: ['services/payment/'],
    });
    expect(payment).toMatchObject({ ownerName: '项目成员', reviewerName: '联合经理', openIssueCount: 0 });
    await expect(work.createModule(f.manager, f.projectId, { name: '支付' })).rejects.toMatchObject({ code: 'MODULE_NAME_TAKEN' });

    const issue = await work.createIssue(f.manager, f.projectId, { ...issueInput, moduleId: payment.id });
    expect(issue).toMatchObject({ moduleId: payment.id, reviewerId: f.coManager.personId });
    expect((await work.listModules(f.member, f.projectId))[0]).toMatchObject({ openIssueCount: 1 });

    const archived = await work.updateModule(f.manager, f.projectId, payment.id, {
      name: '支付', ownerId: f.member.personId, reviewerId: null, repoPaths: [], version: payment.rowVersion, archived: true,
    });
    expect(archived.archived).toBe(true);
    await expect(work.createIssue(f.manager, f.projectId, { ...issueInput, moduleId: payment.id }))
      .rejects.toMatchObject({ code: 'MODULE_UNAVAILABLE' });
  });

  it('里程碑按关联工作项计算进度与风险，关闭后不能再关联', async () => {
    const f = await fixture();
    const inThreeDays = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const lastWeek = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
    const beta = await work.createMilestone(f.manager, f.projectId, { name: 'Beta', dueDate: inThreeDays });
    const alpha = await work.createMilestone(f.manager, f.projectId, { name: 'Alpha', dueDate: lastWeek });
    await expect(work.createMilestone(f.member, f.projectId, { name: 'X', dueDate: inThreeDays })).rejects.toMatchObject({ status: 403 });
    const first = await work.createIssue(f.manager, f.projectId, { ...issueInput, milestoneId: beta.id });
    await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '第二项', milestoneId: alpha.id });
    expect(first.milestoneId).toBe(beta.id);
    const views = await work.listMilestones(f.member, f.projectId);
    expect(views.map(view => [view.name, view.risk, view.openIssues])).toEqual([['Alpha', 'overdue', 1], ['Beta', 'at_risk', 1]]);

    await work.updateMilestone(f.manager, f.projectId, alpha.id, { name: 'Alpha', dueDate: lastWeek, version: alpha.rowVersion, status: 'done' });
    expect((await work.listMilestones(f.member, f.projectId))[0]?.risk).toBe('closed');
    await expect(work.updateIssue(f.manager, first.id, { version: first.rowVersion, milestoneId: alpha.id }))
      .rejects.toMatchObject({ code: 'MILESTONE_UNAVAILABLE' });
  });

  it('工作项标签去重保存，可按标签筛选并汇总项目标签', async () => {
    const f = await fixture();
    const first = await work.createIssue(f.manager, f.projectId, { ...issueInput, labels: ['后端', '后端', ' 支付 '] });
    expect(first.labels).toEqual(['后端', '支付']);
    await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '前端页面', labels: ['前端', '支付'] });
    const backend = await work.queryIssues(f.manager, f.projectId, { label: '后端' });
    expect(backend.items.map(issue => issue.id)).toEqual([first.id]);
    expect((await work.listLabels(f.member, f.projectId)).map(({ label, count }) => ({ label, count }))).toEqual([
      { label: '支付', count: 2 }, { label: '前端', count: 1 }, { label: '后端', count: 1 },
    ]);
    const relabeled = await work.updateIssue(f.manager, first.id, { version: first.rowVersion, labels: [] });
    expect(relabeled.labels).toEqual([]);
  });

  it('派单候选人按模块负责、技能熟练度、容量与负载排序并给出理由', async () => {
    const f = await fixture();
    await runtime.db.update(people).set({ skills: ['TypeScript', 'React'], skillLevels: { React: 3 } }).where(eq(people.id, f.member.personId));
    await runtime.db.update(people).set({ skills: ['Go'] }).where(eq(people.id, f.roleCandidate.personId));
    const payment = await work.createModule(f.manager, f.projectId, { name: '支付', ownerId: f.roleCandidate.personId });
    const issue = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '用 React 重写结算页', labels: ['前端'] });
    const ranked = await work.listProjectCandidates(f.manager, f.projectId, { issueId: issue.id });
    const member = ranked.find(candidate => candidate.person.id === f.member.personId)!;
    expect(member.fit.reasons).toContain('技能 React（精通）与工作相关');
    expect(ranked.indexOf(member)).toBeLessThan(ranked.findIndex(candidate => candidate.person.id === f.roleCandidate.personId));

    const inModule = await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '对账', moduleId: payment.id });
    const byModule = await work.listProjectCandidates(f.manager, f.projectId, { issueId: inModule.id });
    expect(byModule[0]?.person.id).toBe(f.roleCandidate.personId);
    expect(byModule[0]?.fit.reasons[0]).toBe('负责模块「支付」');
  });

  it('按角色解析收件人：执行人、模块负责人、项目管理员、管理员与上级', async () => {
    const f = await fixture();
    await runtime.db.update(people).set({ managerId: f.admin.personId }).where(eq(people.id, f.member.personId));
    const module = await work.createModule(f.manager, f.projectId, { name: '支付', ownerId: f.roleCandidate.personId });
    const issue = await work.createIssue(f.manager, f.projectId, { ...issueInput, moduleId: module.id });
    await runtime.db.update(issues).set({ assigneeId: f.member.personId, assignmentStatus: 'accepted' }).where(eq(issues.id, issue.id));
    await runtime.db.update(projects).set({ leadId: f.coManager.personId }).where(eq(projects.id, f.projectId));
    const resolve = (roles: Parameters<typeof resolveRecipients>[2]) => resolveRecipients(runtime.db, { tenantId: f.tenantId, issueId: issue.id, actorId: f.member.personId }, roles);
    expect(await resolve(['assignee', 'assignee_manager'])).toEqual([f.member.personId, f.admin.personId].sort());
    expect(await resolve(['module_owner', 'project_lead'])).toEqual([f.roleCandidate.personId, f.coManager.personId].sort());
    expect(await resolve(['project_managers'])).toEqual([f.manager.personId, f.coManager.personId].sort());
    expect(await resolve(['reviewer'])).toEqual([]);
    await runtime.db.update(people).set({ active: false }).where(eq(people.id, f.admin.personId));
    expect(await resolve(['actor_manager'])).toEqual([]);
  });

  it('通知设置：关闭飞书或屏蔽类型时不发飞书，免打扰期间推迟到结束', async () => {
    const f = await fixture();
    const preferences = new NotificationPreferenceService(runtime);
    expect(await deliveryPlan(runtime.db, f.tenantId, f.member.personId, 'issue_blocked')).toEqual({ send: true });
    const saved = await preferences.update(f.member, { version: 0, feishuEnabled: true, quietHours: { start: '22:00', end: '08:00' }, mutedKinds: ['issue_blocked'] });
    expect(saved).toMatchObject({ version: 1, timezone: 'Asia/Shanghai', quietHours: { start: '22:00', end: '08:00' } });
    await expect(preferences.update(f.member, { version: 0, feishuEnabled: false, quietHours: null, mutedKinds: [] }))
      .rejects.toMatchObject({ code: 'PREFERENCES_VERSION_CONFLICT' });
    expect(await deliveryPlan(runtime.db, f.tenantId, f.member.personId, 'issue_blocked')).toEqual({ send: false });
    // 23:30 in Shanghai is inside the window; the message waits until 08:00 local (00:00 UTC).
    expect(await deliveryPlan(runtime.db, f.tenantId, f.member.personId, 'assignment_pending', new Date('2026-11-07T15:30:00Z')))
      .toEqual({ send: true, notBefore: new Date('2026-11-08T00:00:00Z') });
    expect(await deliveryPlan(runtime.db, f.tenantId, f.member.personId, 'assignment_pending', new Date('2026-11-07T03:30:00Z')))
      .toEqual({ send: true });
    await preferences.update(f.member, { version: 1, feishuEnabled: false, quietHours: null, mutedKinds: [] });
    expect(await deliveryPlan(runtime.db, f.tenantId, f.member.personId, 'assignment_pending')).toEqual({ send: false });
  });

  it('导出工作项 CSV 需要导出能力，并防止表格公式注入', async () => {
    const f = await fixture();
    const exporter = new DataExportService(work, createBackend(runtime).get('access'));
    await work.createIssue(f.manager, f.projectId, { ...issueInput, title: '=HYPERLINK("x")', labels: ['支付'] });
    await expect(exporter.projectIssuesCsv(f.member, f.projectId)).rejects.toMatchObject({ code: 'CAPABILITY_REQUIRED' });
    const { csv, filename } = await exporter.projectIssuesCsv(f.manager, f.projectId);
    expect(filename).toContain('受限项目-工作项-');
    const lines = csv.replace('\uFEFF', '').trim().split('\r\n');
    expect(lines[0]).toBe('编号,父项编号,标题,类型,严重程度,状态,优先级,执行人,模块,里程碑,标签,估算工时,目标日期,承诺完成,创建时间,完成时间');
    expect(lines[1]).toMatch(/^P\d+-1,,"'=HYPERLINK\(""x""\)",需求,,待规划,中,,,,支付,8,/);
    // The project's own names for the status and the priority level.
    const workflow = await work.getWorkflow(f.manager, f.projectId);
    const backlog = workflow.statuses.find(status => status.stage === 'backlog')!;
    await work.updateStatus(f.manager, f.projectId, backlog.id, { version: backlog.rowVersion, name: '需求池' });
    await work.updatePriorityLevel(f.manager, f.projectId, 'medium', { label: 'P2', color: 'blue', description: '', enabled: true });
    const renamed = (await exporter.projectIssuesCsv(f.manager, f.projectId)).csv.replace('\uFEFF', '').trim().split('\r\n');
    expect(renamed[1]).toMatch(/,需求,,需求池,P2,/);
    expect(csvCell('a,b')).toBe('"a,b"');
  });

  it('导入工作项 CSV：先预览校验，全部有效才一次性创建，导出的文件可原样导入', async () => {
    const f = await fixture();
    const backend = createBackend(runtime);
    const importer = backend.get('issueImport');
    await work.createModule(f.manager, f.projectId, { name: '支付' });
    const csv = '\uFEFF标题,类型,优先级,标签,估算工时,目标日期,模块,备注\r\n"对账, 二期",缺陷,高,支付、后端,6,2026-12-01,支付,x\r\n"\'=SUM(1)",需求,,,,,,\r\n';
    await expect(importer.importIssues(f.member, f.projectId, { csv })).rejects.toMatchObject({ status: 403 });
    const preview = await importer.importIssues(f.manager, f.projectId, { csv });
    expect(preview).toMatchObject({ valid: 2, invalid: 0, created: 0, ignoredColumns: ['备注'] });
    expect(preview.rows[0]).toMatchObject({ line: 2, title: '对账, 二期', kind: 'bug', priority: 'high', labels: ['支付', '后端'], estimateHours: 6, moduleName: '支付' });
    expect(preview.rows[1]!.title).toBe('=SUM(1)');
    expect(await work.listIssues(f.manager, f.projectId)).toEqual([]);

    const broken = await importer.importIssues(f.manager, f.projectId, { csv: '标题,优先级,模块\n好的,高,\n,急,不存在\n', dryRun: false });
    expect(broken).toMatchObject({ valid: 1, invalid: 1, created: 0 });
    expect(broken.rows[1]!.errors).toEqual(['标题为空', '优先级“急”应为紧急、高、中、低或无', '模块“不存在”不存在']);
    // Five levels by name, and the three-level `普通` written before them.
    const levels = await importer.importIssues(f.manager, f.projectId, { csv: '标题,优先级\n甲,普通\n乙,紧急\n丙,无\n丁,normal\n' });
    expect(levels.rows.map(row => row.priority)).toEqual(['medium', 'urgent', 'none', 'medium']);
    expect(await work.listIssues(f.manager, f.projectId)).toEqual([]);

    expect(await importer.importIssues(f.manager, f.projectId, { csv, dryRun: false })).toMatchObject({ created: 2 });
    const created = await work.listIssues(f.manager, f.projectId);
    expect(created.map(issue => issue.title).sort()).toEqual(['=SUM(1)', '对账, 二期']);
    const exported = await new DataExportService(work, backend.get('access')).projectIssuesCsv(f.manager, f.projectId);
    expect(await importer.importIssues(f.manager, f.projectId, { csv: exported.csv })).toMatchObject({ valid: 2, invalid: 0 });
  });

  it('CSV 的父项编号列：导出写出父项编号，导入可指向本文件中的行或项目中已有的工作项，并检查层数和循环', async () => {
    const f = await fixture();
    const backend = createBackend(runtime);
    const importer = backend.get('issueImport');
    const exporter = new DataExportService(work, backend.get('access'));
    const top = await work.createIssue(f.manager, f.projectId, { title: '已有父项' });
    const middle = await work.createIssue(f.manager, f.projectId, { title: '已有子项', parentId: top.id });

    const exported = (await exporter.projectIssuesCsv(f.manager, f.projectId)).csv.replace('\uFEFF', '').trim().split('\r\n');
    expect(exported.find(line => line.includes('已有子项'))).toMatch(new RegExp(`^${middle.key},${top.key},已有子项,`));
    expect(exported.find(line => line.includes('已有父项'))).toMatch(new RegExp(`^${top.key},,已有父项,`));

    // A file tree two levels deep, hung under an existing item; rows may come before their parent.
    const csv = `编号,父项编号,标题\r\nX-2,X-1,文件里的子项\r\nX-1,${top.key.toLowerCase()},文件里的父项\r\nX-3,,独立一项\r\n`;
    expect(await importer.importIssues(f.manager, f.projectId, { csv })).toMatchObject({ valid: 3, invalid: 0 });
    expect(await importer.importIssues(f.manager, f.projectId, { csv, dryRun: false })).toMatchObject({ created: 3 });
    const all = await work.queryIssues(f.manager, f.projectId, { mode: 'project' });
    const byTitle = new Map(all.items.map(issue => [issue.title, issue]));
    expect(byTitle.get('文件里的父项')).toMatchObject({ parentId: top.id, children: { total: 1 } });
    expect(byTitle.get('文件里的子项')).toMatchObject({ parentId: byTitle.get('文件里的父项')!.id });
    expect(byTitle.get('独立一项')).toMatchObject({ parentId: null });

    const wrong = await importer.importIssues(f.manager, f.projectId, {
      csv: `编号,父项编号,标题\r\n,${middle.key},第三层\r\nY-1,Y-2,甲\r\nY-2,Y-1,乙\r\nZ-1,${middle.key},第三层父项\r\n,Z-1,第四层\r\n,NOPE-9,找不到父项\r\n`,
    });
    expect(wrong).toMatchObject({ valid: 2, invalid: 4 });
    expect(wrong.rows.map(row => row.errors)).toEqual([
      [], ['父项编号形成了循环'], ['父项编号形成了循环'], [], ['父子最多 3 层，这一行会在第 4 层'], ['父项“NOPE-9”不在本文件中，也不是该项目已有的工作项'],
    ]);
  });

  it('审计检索需要查看审计能力，按人员和关键字筛选', async () => {
    const f = await fixture();
    const audit = createBackend(runtime).get('auditSearch');
    await work.createModule(f.manager, f.projectId, { name: '支付' });
    await administration.createPosition(f.admin, { name: '测试工程师', description: '', defaultDuties: [], skills: [], sortOrder: 0 });
    await expect(audit.search(f.manager, {})).rejects.toMatchObject({ code: 'CAPABILITY_REQUIRED' });
    const byManager = await audit.search(f.admin, { personId: f.manager.personId });
    expect(byManager.map(entry => entry.action)).toContain('module.created');
    expect(byManager.every(entry => entry.actorName === '项目经理')).toBe(true);
    const positions = await audit.search(f.admin, { keyword: 'position' });
    expect(positions.map(entry => entry.action)).toEqual(['position.created']);
  });

  it('审计记录按游标逐页读取，与一次读取的结果一致且不重不漏', async () => {
    const f = await fixture();
    const audit = createBackend(runtime).get('auditSearch');
    for (const name of ['甲', '乙', '丙']) await administration.createPosition(f.admin, { name: `岗位${name}`, description: '', defaultDuties: [], skills: [], sortOrder: 0 });
    for (const name of ['一', '二']) await work.createModule(f.manager, f.projectId, { name: `模块${name}` });
    const all = await audit.search(f.admin, { limit: 200 });
    expect(all.length).toBeGreaterThanOrEqual(5);
    const paged: string[] = [];
    let cursor: { beforeAt: string; beforeId: string } | undefined;
    for (let guard = 0; guard < 100; guard += 1) {
      const page = await audit.search(f.admin, { limit: 2, ...cursor });
      paged.push(...page.map(entry => entry.id));
      if (page.length < 2) break;
      const last = page.at(-1)!;
      cursor = { beforeAt: last.at, beforeId: last.id };
    }
    expect(paged).toEqual(all.map(entry => entry.id));
    await expect(audit.search(f.admin, { beforeAt: all[0]!.at })).rejects.toThrow();
  });

  it('项目管理员不能委派更广的后代范围或超过自己有效期的授权', async () => {
    const f = await fixture();
    const expiry = new Date(Date.now() + 3600000).toISOString();
    await administration.setMember(f.admin, f.projectId, {
      personId: f.manager.personId, role: 'manager', expectedVersion: 1,
      includeDescendants: false, validUntil: expiry,
    });

    await expect(administration.setMember(f.manager, f.projectId, {
      personId: f.roleCandidate.personId, role: 'manager', expectedVersion: 1,
      includeDescendants: true, validUntil: expiry,
    })).rejects.toMatchObject({ status: 403 });
    await expect(administration.setMember(f.manager, f.projectId, {
      personId: f.roleCandidate.personId, role: 'manager', expectedVersion: 1,
      includeDescendants: false, validUntil: null,
    })).rejects.toMatchObject({ status: 403 });
    await expect(administration.setMember(f.manager, f.projectId, {
      personId: f.manager.personId, role: 'manager', expectedVersion: 2,
      includeDescendants: true, validUntil: expiry,
    })).rejects.toMatchObject({ status: 403 });
    expect((await administration.listMembers(f.admin, f.projectId))
      .find(person => person.id === f.roleCandidate.personId)?.role).toBe('member');
  });

  it('组织管理员只能查看未加入项目的管理元数据，不能读取项目内容', async () => {
    const f = await fixture();

    const listed = await administration.listProjects(f.admin);
    expect(listed).toContainEqual(expect.objectContaining({ id: f.projectId, name: '受限项目', role: null }));
    expect(await administration.getProject(f.admin, f.projectId)).toMatchObject({ id: f.projectId, role: null });
    await expect(work.listIssues(f.admin, f.projectId)).rejects.toMatchObject({ status: 403 });
  });

  it('仅向子项目成员公开祖先导航元数据，不授予祖先角色或业务访问', async () => {
    const f = await fixture();
    const parentId = randomUUID();
    await runtime.db.insert(projects).values({
      scenario: strictScenario,
      id: parentId,
      tenantId: f.tenantId,
      teamId: f.teamId,
      name: '只读祖先项目',
      description: '用于返回导航链，不授予项目成员资格',
      archived: true,
    });
    await runtime.db.update(projects).set({ parentId }).where(and(
      eq(projects.tenantId, f.tenantId),
      eq(projects.id, f.projectId),
    ));

    const context = await work.context(f.member);
    expect(context.projects).toEqual([
      expect.objectContaining({ id: f.projectId, role: 'member' }),
    ]);
    expect(context.projectAncestors).toEqual([
      { id: parentId, parentId: null, name: '只读祖先项目', archived: true },
    ]);
    expect(await administration.getProject(f.member, parentId)).toMatchObject({ id: parentId, role: null });
    expect(await administration.listProjects(f.member)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: f.projectId, role: 'member' }),
      expect.objectContaining({ id: parentId, role: null }),
    ]));
    expect(await administration.listProjectTree(f.member)).toEqual([
      expect.objectContaining({
        id: parentId,
        role: null,
        children: [expect.objectContaining({ id: f.projectId, role: 'member' })],
      }),
    ]);
    await expect(work.listIssues(f.member, parentId)).rejects.toMatchObject({ status: 403 });
  });

  it('普通成员不能创建或维护项目、团队和项目成员', async () => {
    const f = await fixture();
    const project = await administration.getProject(f.manager, f.projectId);
    const candidate = (await administration.listMembers(f.manager, f.projectId))
      .find(person => person.id === f.roleCandidate.personId)!;

    await expect(administration.createProject(f.member, {
      teamId: f.teamId,
      name: '未经授权的项目',
      description: '普通成员不应能创建项目',
    })).rejects.toMatchObject({ status: 403 });
    await expect(administration.updateProject(f.member, f.projectId, {
      version: project.rowVersion,
      name: '越权修改',
      description: project.description,
      archived: false,
    })).rejects.toMatchObject({ status: 403 });
    await expect(administration.setMember(f.member, f.projectId, {
      personId: candidate.id,
      role: 'manager',
      expectedVersion: candidate.membershipVersion,
    })).rejects.toMatchObject({ status: 403 });
    await expect(administration.createTeam(f.member, { name: '越权团队' })).rejects.toMatchObject({ status: 403 });
  });

  it('跨租户身份不能读取或改变另一租户的管理数据', async () => {
    const f = await fixture();

    await expectCrossTenantRejection(administration.getProject(f.otherAdmin, f.projectId));
    await expectCrossTenantRejection(administration.listMembers(f.otherAdmin, f.projectId));
    await expectCrossTenantRejection(work.listIssues(f.otherAdmin, f.projectId));
  });

  it('项目、个人资料和默认页面会持久化，旧版本不能覆盖新状态', async () => {
    const f = await fixture();
    const team = await administration.createTeam(f.admin, { name: '新建团队' });
    const created = await administration.createProject(f.admin, {
      teamId: team.id,
      name: '新建项目',
      description: '创建后由管理员负责管理',
    });
    expect(created).toMatchObject({ teamId: team.id, name: '新建项目', description: '创建后由管理员负责管理', archived: false, role: 'manager' });
    // New projects start with the review and done gates on.
    expect((await work.getWorkflow(f.admin, created.id)).stages.filter(stage => stage.gates).map(stage => [stage.stage, stage.gates])).toEqual([
      ['review', { childrenClosed: true, linkedBugsClosed: true }], ['done', { childrenClosed: true, linkedBugsClosed: true }],
    ]);
    // They start in simple collaboration, without triage or review; work created there is simple too.
    expect(await work.getScenario(f.admin, created.id)).toMatchObject({ ...workScenarioDefaults('simple'), version: 1 });
    expect((await work.getWorkflow(f.admin, created.id)).stages.filter(stage => !stage.enabled).map(stage => stage.stage)).toEqual(['triage', 'review']);
    expect(await work.createIssue(f.admin, created.id, { title: '新项目里的第一项', scenarioVersion: 1 }))
      .toMatchObject({ status: 'backlog', workflow: { preset: 'simple', scenarioVersion: 1 } });

    const updated = await administration.updateProject(f.admin, created.id, {
      version: created.rowVersion,
      name: '已更新项目',
      description: '描述已通过真实服务持久化',
      archived: false,
    });
    expect(await administration.getProject(f.admin, created.id)).toMatchObject({
      id: created.id,
      name: '已更新项目',
      description: '描述已通过真实服务持久化',
      rowVersion: updated.rowVersion,
    });
    await expect(administration.updateProject(f.admin, created.id, {
      version: created.rowVersion,
      name: '陈旧项目修改',
      description: '不应覆盖新描述',
      archived: false,
    })).rejects.toMatchObject({ status: 409 });

    const profile = await administration.getProfile(f.member);
    expect(profile.workBadge).toBe(true);
    const savedProfile = await administration.updateProfile(f.member, {
      version: profile.rowVersion,
      name: '已保存的成员资料',
      jobTitle: '后端工程师',
      skills: ['PostgreSQL', 'TypeScript'],
      responsibilities: '维护项目交付闭环',
      defaultPage: 'projects',
      workBadge: false,
    });
    expect(await administration.getProfile(f.member)).toMatchObject({
      person: { id: f.member.personId, name: '已保存的成员资料', jobTitle: '后端工程师' },
      defaultPage: 'projects',
      workBadge: false,
      rowVersion: savedProfile.rowVersion,
    });
    expect(await auth.session(f.member, 'csrf-for-profile-check')).toMatchObject({
      person: { id: f.member.personId, name: '已保存的成员资料' },
      preferences: { defaultPage: 'projects', workBadge: false },
    });
    await expect(administration.updateProfile(f.member, {
      version: profile.rowVersion,
      name: '陈旧资料修改',
      jobTitle: profile.person.jobTitle,
      skills: profile.person.skills,
      responsibilities: profile.person.responsibilities,
      defaultPage: 'home',
    })).rejects.toMatchObject({ status: 409 });
  });

  it('子项目仅继承显式的负责人范围，层级移动拒绝形成环且不授予无关项目内容', async () => {
    const f = await fixture();
    const parent = await administration.createProject(f.admin, {
      teamId: f.teamId,
      name: '分解父项目',
      description: '管理者可明确授权子项目范围',
    });
    const child = await administration.createProject(f.admin, {
      teamId: f.teamId,
      parentId: parent.id,
      name: '分解子项目',
      description: '实际执行范围',
    });
    const unrelated = await administration.createProject(f.admin, {
      teamId: f.teamId,
      name: '无关项目',
      description: '不应因层级管理得到访问权',
    });
    const granted = await administration.setMember(f.admin, parent.id, {
      personId: f.manager.personId,
      role: 'manager',
      includeDescendants: true,
      expectedVersion: null,
    });
    expect(granted.includeDescendants).toBe(true);
    expect(await work.createIssue(f.manager, child.id, issueInput)).toMatchObject({ projectId: child.id });
    await expect(work.listIssues(f.manager, unrelated.id)).rejects.toMatchObject({ status: 403 });
    await expect(administration.updateProject(f.admin, parent.id, {
      version: parent.rowVersion,
      name: parent.name,
      description: parent.description,
      archived: false,
      parentId: child.id,
    })).rejects.toMatchObject({ status: 409 });
    const node = (await administration.listProjectTree(f.manager)).find(project => project.id === parent.id);
    expect(node?.children.map(project => project.id)).toEqual([child.id]);
  });

  it('并发降级两个项目管理员后仍保留一名负责人', async () => {
    const f = await fixture();
    const members = await administration.listMembers(f.admin, f.projectId);
    const firstManager = members.find(person => person.id === f.manager.personId)!;
    const secondManager = members.find(person => person.id === f.coManager.personId)!;

    const results = await Promise.allSettled([
      administration.setMember(f.manager, f.projectId, {
        personId: f.manager.personId,
        role: 'member',
        expectedVersion: firstManager.membershipVersion,
      }),
      administration.setMember(f.coManager, f.projectId, {
        personId: f.coManager.personId,
        role: 'member',
        expectedVersion: secondManager.membershipVersion,
      }),
    ]);

    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect((await administration.listMembers(f.admin, f.projectId)).filter(person => person.role === 'manager')).toHaveLength(1);
  });

  it('并发取消两个组织管理员后仍保留一名在职管理员', async () => {
    const f = await fixture();
    const page = await administration.listPeople(f.admin, 1, '');
    const firstAdmin = page.items.find(person => person.id === f.admin.personId)!;
    const secondAdmin = page.items.find(person => person.id === f.coAdmin.personId)!;

    const results = await Promise.allSettled([
      administration.updatePerson(f.admin, f.admin.personId, personUpdate(firstAdmin, { isAdmin: false })),
      administration.updatePerson(f.coAdmin, f.coAdmin.personId, personUpdate(secondAdmin, { isAdmin: false })),
    ]);

    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    const directory = await administration.listPeople(f.admin, 1, '').catch(() => administration.listPeople(f.coAdmin, 1, ''));
    expect(directory.items.filter(person => person.active && person.isAdmin)).toHaveLength(1);
  });

  it('停用立即注销会话，旧身份不能继续写入，并且恢复后旧会话仍无效', async () => {
    const f = await fixture();
    const sessionToken = randomUUID();
    await runtime.db.insert(sessions).values({
      tokenHash: createHash('sha256').update(sessionToken).digest('hex'),
      tenantId: f.tenantId,
      personId: f.member.personId,
      csrfToken: 'csrf-before-deactivation',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    });
    expect(await auth.authenticate({ headers: { cookie: `yfp_session=${sessionToken}` } })).toMatchObject({ actor: f.member });

    const member = (await administration.listPeople(f.admin, 1, '')).items.find(person => person.id === f.member.personId)!;
    const deactivated = await administration.updatePerson(
      f.admin,
      f.member.personId,
      personUpdate(member, { active: false }),
    );
    expect(await auth.authenticate({ headers: { cookie: `yfp_session=${sessionToken}` } })).toBeNull();
    await expect(work.setCapacity(f.member, f.projectId, {
      personId: f.member.personId,
      weekStart,
      grossHours: 32,
      unavailableHours: 0,
      fixedHours: 4,
      bufferHours: 4,
      expectedVersion: null,
    })).rejects.toMatchObject({ status: 403 });

    await administration.updatePerson(
      f.admin,
      f.member.personId,
      personUpdate(deactivated, { active: true }),
    );
    expect(await auth.authenticate({ headers: { cookie: `yfp_session=${sessionToken}` } })).toBeNull();
  });

  it('有未完成任务的项目不能归档，归档后读取保留而业务写入被拒绝', async () => {
    const f = await fixture();
    const project = await administration.getProject(f.manager, f.projectId);
    const unfinished = await work.createIssue(f.manager, f.projectId, issueInput);

    await expect(administration.updateProject(f.manager, f.projectId, {
      version: project.rowVersion,
      name: project.name,
      description: project.description,
      archived: true,
    })).rejects.toMatchObject({ status: 409 });

    await work.transitionIssue(f.manager, unfinished.id, { version: unfinished.rowVersion, status: 'cancelled', cancellation: { reason: 'wont_do' } });
    const archived = await administration.updateProject(f.manager, f.projectId, {
      version: project.rowVersion,
      name: project.name,
      description: project.description,
      archived: true,
    });
    expect(archived.archived).toBe(true);
    expect(await work.listIssues(f.manager, f.projectId)).toContainEqual(expect.objectContaining({ id: unfinished.id, status: 'cancelled' }));
    await expect(work.createIssue(f.manager, f.projectId, issueInput)).rejects.toMatchObject({ status: 409 });
    await expect(work.setCapacity(f.manager, f.projectId, {
      personId: f.member.personId,
      weekStart,
      grossHours: 32,
      unavailableHours: 0,
      fixedHours: 4,
      bufferHours: 4,
      expectedVersion: null,
    })).rejects.toMatchObject({ status: 409 });
  });

  it('维护成员角色时拒绝陈旧版本，并在存在待确认工作时拒绝移除成员', async () => {
    const f = await fixture();
    const before = await administration.listMembers(f.admin, f.projectId);
    const roleCandidate = before.find(person => person.id === f.roleCandidate.personId)!;
    const promoted = await administration.setMember(f.admin, f.projectId, {
      personId: f.roleCandidate.personId,
      role: 'manager',
      expectedVersion: roleCandidate.membershipVersion,
    });
    expect(promoted).toMatchObject({ id: f.roleCandidate.personId, role: 'manager' });
    await expect(administration.setMember(f.admin, f.projectId, {
      personId: f.roleCandidate.personId,
      role: 'member',
      expectedVersion: roleCandidate.membershipVersion,
    })).rejects.toMatchObject({ status: 409 });
    expect(await administration.setMember(f.admin, f.projectId, {
      personId: f.roleCandidate.personId,
      role: 'member',
      expectedVersion: promoted.membershipVersion,
    })).toMatchObject({ id: f.roleCandidate.personId, role: 'member' });

    await work.setCapacity(f.manager, f.projectId, {
      personId: f.member.personId,
      weekStart,
      grossHours: 32,
      unavailableHours: 0,
      fixedHours: 4,
      bufferHours: 4,
      expectedVersion: null,
    });
    const issue = await work.createIssue(f.manager, f.projectId, issueInput);
    const proposal = await work.createProposal(f.manager, f.projectId, {
      issueId: issue.id,
      personId: f.member.personId,
      weekStart,
      hours: 8,
      dueAt,
      rationale: '人员有足够容量，等待本人确认安排',
    });
    await work.approveProposal(f.manager, proposal.id, { version: proposal.version, contentHash: proposal.contentHash });

    const assignedMember = (await administration.listMembers(f.admin, f.projectId))
      .find(person => person.id === f.member.personId)!;
    await expect(administration.removeMember(f.admin, f.projectId, f.member.personId, assignedMember.membershipVersion))
      .rejects.toMatchObject({ status: 409 });
  });
  it('工作台按权限计数且在截断前筛选，目标或拟定日期不冒充承诺逾期', async () => {
    const f = await fixture();
    const overdueId = randomUUID();
    const pendingId = randomUUID();
    const conflictId = randomUUID();
    const reviewId = randomUUID();
    const base = { tenantId: f.tenantId, teamId: f.teamId, projectId: f.projectId, title: '工作台边界任务' };
    const past = new Date(Date.now() - 86400000).toISOString();
    const future = new Date(Date.now() + 86400000).toISOString();
    await runtime.db.insert(issues).values([
      ...Array.from({ length: 13 }, () => ({ ...base, targetDate: past.slice(0, 10) })),
      { ...base, id: overdueId, assigneeId: f.member.personId, status: 'active', assignmentStatus: 'accepted', committedDueAt: past },
      { ...base, id: pendingId, assigneeId: f.member.personId, status: 'planned', assignmentStatus: 'pending_ack', proposedDueAt: past },
      { ...base, id: conflictId, assigneeId: f.member.personId, status: 'planned', assignmentStatus: 'conflict', proposedDueAt: past },
      { ...base, id: reviewId, assigneeId: f.coManager.personId, status: 'review', assignmentStatus: 'accepted', committedDueAt: future },
      { ...base, assigneeId: f.member.personId, status: 'done', assignmentStatus: 'accepted', committedDueAt: past },
    ]);
    const projectQueue = await work.workbench(f.manager, f.projectId);
    expect(projectQueue.counts).toEqual({ open: 17, pendingConfirmation: 1, conflicts: 1, review: 1, overdue: 1 });
    expect(projectQueue.issues).toHaveLength(12);
    const filtered = await work.workbench(f.manager, f.projectId, 'review');
    expect(filtered.issues.map(issue => issue.id)).toEqual([reviewId]);
    expect(filtered.counts).toEqual(projectQueue.counts);
    const personalQueue = await work.workbench(f.member, f.projectId);
    expect(personalQueue.scope).toBe('personal');
    expect(personalQueue.counts).toEqual({ open: 3, pendingConfirmation: 1, conflicts: 1, review: 0, overdue: 1 });
    expect(personalQueue.issues.map(issue => issue.id).sort()).toEqual([overdueId, pendingId, conflictId].sort());
    expect((await work.workbench(f.member, f.projectId, 'overdue')).issues.map(issue => issue.id)).toEqual([overdueId]);
    await expect(work.workbench(f.admin, f.projectId)).rejects.toMatchObject({ status: 403 });
  });
});
