import { z } from 'zod';
import { orgSetupApplyInputSchema, orgSetupManifestSchema, type Actor, type ResourceRef } from '@yfp/contracts';
import type { CommandDefinition } from './commands.js';
import { DomainError } from './errors.js';
import { describeStep, type OrgSetupService } from './org-setup.js';

/**
 * Organization setup manifests as commands (F1.6a), offered to organization administrators in their personal scope:
 * export and plan are reads; apply is a confirm command, so through the Agent or MCP it only prepares one pending
 * confirmation for the whole manifest, which the administrator confirms once on the Web. It cannot be undone as a
 * whole; the steps it ran are each recorded and audited by the services that ran them.
 */

const SCOPES = ['identity.personal'] as const;
const PREVIEW_STEPS = 30;

const planInputSchema = z.object({ manifest: orgSetupManifestSchema.describe('组织初始化清单') }).strict();

const MANIFEST_HELP = [
  '清单结构：positions[{name,description,defaultDuties,skills,sortOrder}]、grades[{name,rank,description}]、',
  'people[{person,name,jobTitle,skills,responsibilities,position,grade,manager,weeklyHours}]、teams[{name,leader,department}]、',
  'projects[{key,name,description,team,parent,status,lead,startDate,endDate,goal,members[{person,role,duties,responsibleModules,acceptingWork,includeDescendants}],freeLabels,labels[{name,color,description,group}],milestones[{name,dueDate,description}],modules[{name,description,owner,reviewer,repoPaths}]}]。',
  '引用用自然键：岗位/职级/团队/部门写名称，项目写编号前缀 key，人员写 open_id（ou_ 开头）或唯一姓名；manager 可写 directory 表示跟随飞书上级。',
  '未写的字段保持现状；清单只新建和修改，不删除、不停用。',
].join('');

function subject(actor: Actor): ResourceRef {
  return { owner: 'identity', type: 'person', id: actor.personId, contractVersion: 1 };
}

export function createOrgSetupCommands(setup: OrgSetupService): CommandDefinition[] {
  const available = (actor: Actor) => setup.available(actor);
  const exported: CommandDefinition<Record<string, never>, Awaited<ReturnType<OrgSetupService['export']>>> = {
    name: 'identity.export_org_setup',
    owner: 'identity',
    risk: 'read',
    input: z.object({}).strict(),
    execute: actor => setup.export(actor),
    tool: {
      name: 'identity_export_org_setup',
      scopes: SCOPES,
      description: `导出当前组织为初始化清单（仅组织管理员）：岗位、职级、在职人员、团队、项目树与成员，以及本人可访问项目的标签、里程碑、模块。可作为编写或修改清单的起点。${MANIFEST_HELP}`,
      available,
    },
  };
  const plan: CommandDefinition<z.output<typeof planInputSchema>, Awaited<ReturnType<OrgSetupService['plan']>>> = {
    name: 'identity.plan_org_setup',
    owner: 'identity',
    risk: 'read',
    input: planInputSchema,
    execute: (actor, input) => setup.plan(actor, input.manifest),
    tool: {
      name: 'identity_plan_org_setup',
      scopes: SCOPES,
      description: `对比组织初始化清单与现状（仅组织管理员），不修改任何数据：逐条列出将新建或修改的对象与字段、不变的数量和全部问题，并返回 planHash。有问题时 planHash 为空，需先修正清单。${MANIFEST_HELP}`,
      available,
    },
  };
  const apply: CommandDefinition<z.output<typeof orgSetupApplyInputSchema>, Awaited<ReturnType<OrgSetupService['apply']>>> = {
    name: 'identity.apply_org_setup',
    owner: 'identity',
    risk: 'confirm',
    input: orgSetupApplyInputSchema,
    irreversible: '组织初始化清单按步执行，不能整体撤销；请在对应页面逐项调整。',
    // Creating projects and members changes authorization between steps.
    stepwise: true,
    async preview(actor, input) {
      const plan = await setup.plan(actor, input.manifest);
      if (plan.problems.length > 0) throw new DomainError(400, 'ORG_SETUP_INVALID', `清单有 ${plan.problems.length} 个问题，不能执行`, { problems: plan.problems });
      if (plan.planHash !== input.planHash) throw new DomainError(409, 'ORG_SETUP_PLAN_STALE', '组织现状或清单已与计划不同，请重新生成计划');
      if (plan.steps.length === 0) throw new DomainError(409, 'ORG_SETUP_NOTHING_TO_DO', '组织已与清单一致，无需执行');
      const lines = plan.steps.slice(0, PREVIEW_STEPS).map(step => `· ${describeStep(step)}`);
      if (plan.steps.length > PREVIEW_STEPS) lines.push(`…另有 ${plan.steps.length - PREVIEW_STEPS} 步`);
      return { subject: subject(actor), summary: `执行组织初始化清单：${plan.summary}\n${lines.join('\n')}` };
    },
    async execute(actor, input) {
      const result = await setup.apply(actor, input);
      return { result, subject: subject(actor), summary: `组织初始化清单：${result.summary}` };
    },
    tool: {
      name: 'identity_apply_org_setup',
      scopes: SCOPES,
      description: '按已审阅的计划执行组织初始化清单（仅组织管理员）。先用 identity_plan_org_setup 生成计划并给用户过目，再带上同一份 manifest 与 planHash 调用。调用只生成一条待确认操作，用户在网页上确认后整批执行；现状在此期间改变会被拒绝。执行中某步失败会停止并报告已完成的步数，修正后重新生成计划即可继续。',
      available,
    },
  };
  return [exported, plan, apply];
}
