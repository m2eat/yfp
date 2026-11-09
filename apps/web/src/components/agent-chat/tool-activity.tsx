import { useEffect, useState } from 'react';
import { IconAlertCircle, IconChevronDown, IconEditStroked, IconSearch, IconSpin, IconTickCircle } from '@douyinfe/semi-icons';
import type { AssistantRunStepView } from '@yfp/contracts';
import './tool-activity.css';

/** Display names for the built-in tools; tools added later (MCP, custom skills) fall back to their own name. */
const toolLabels: Record<string, string> = {
  identity_get_person_profile: '读取人员资料',
  identity_get_reporting_chain: '查看汇报链',
  identity_list_people: '查找人员',
  management_compare_arrangements: '比较安排方案',
  management_create_intake_draft: '创建分诊草稿',
  management_create_notification_preview: '预览通知',
  management_list_decision_items: '列出待决事项',
  management_prepare_intake: '准备分诊输入',
  management_report_to_actions: '报告转为行动项',
  management_review_assistance: '评审辅助',
  reports_get_context: '读取报告上下文',
  reports_get_team_context: '读取团队报告上下文',
  reports_list_my_reports: '列出我的报告',
  reports_list_team_reports: '列出团队报告',
  reports_nudge_missing: '准备催交周报',
  reports_prepare_draft: '准备报告草稿',
  reports_read_my_report: '读取我的报告',
  reports_read_team_report: '读取团队报告',
  reports_write_draft: '保存报告草稿',
  work_assign_simple_issue: '分派工作项',
  work_batch_update_issues: '批量更新工作项',
  work_comment_issue: '发表评论',
  work_create_issue: '创建工作项',
  work_get_assignment_context: '读取派单上下文',
  work_get_personal_summary: '读取个人工作汇总',
  work_get_scenario: '读取项目场景',
  work_get_scoped_resource: '读取当前对象',
  work_list_assignment_projects: '列出可派单项目',
  work_list_capacity: '查看成员容量',
  work_list_issues: '查询工作项',
  work_list_modules: '查看项目模块',
  work_list_milestones: '查看里程碑',
  work_get_code_review: '查看代码评审',
  work_set_dependencies: '准备设置依赖',
  work_message_people: '准备发送消息',
  feishu_archive_document: '准备存档到飞书',
  agent_create_word_document: '生成 Word 文件',
  agent_create_spreadsheet: '生成 Excel 文件',
  agent_create_presentation: '生成 PPT 文件',
  work_list_attachments: '查看附件',
  work_read_attachment: '读取附件',
  work_analyze: '统计工作情况',
  work_list_people: '查询项目成员',
  work_list_personal_work: '查询我的工作',
  work_list_project_candidates: '查询候选执行人',
  work_save_proposal: '保存派单提案',
  work_update_issue: '更新工作项',
  work_update_own_issue: '更新我的工作项',
};

const writeTool = /_(create|update|comment|assign|batch|save|write|set|message|archive)_/;

export function toolLabel(name: string): string {
  return toolLabels[name] ?? name.replace(/^[a-z]+_/, '').replaceAll('_', ' ');
}

export function isWriteTool(name: string): boolean {
  return !isFileTool(name) && writeTool.test(`${name}_`);
}

/** Tools that hand the person a generated file rather than change business data. */
export function isFileTool(name: string): boolean {
  return name.startsWith('agent_create_');
}

function duration(ms: number | null): string | null {
  if (ms === null) return null;
  return ms < 1_000 ? `${ms} ms` : `${(ms / 1_000).toFixed(1)} s`;
}

function summary(steps: AssistantRunStepView[], live: boolean): string {
  const running = steps.find(step => step.status === 'running');
  if (live && running) return `正在${toolLabel(running.toolName)}…`;
  const labels = [...new Set(steps.map(step => toolLabel(step.toolName)))];
  const shown = labels.slice(0, 3).join('、') + (labels.length > 3 ? ` 等 ${labels.length} 项` : '');
  return `已完成 ${steps.length} 步：${shown}`;
}

/** The tools a run called, shown above the answer: open while running, a one-line summary afterwards. */
export function ToolActivity({ steps, live }: { steps: AssistantRunStepView[]; live: boolean }) {
  const [open, setOpen] = useState(live);
  useEffect(() => {
    if (live) setOpen(true);
  }, [live]);
  if (steps.length === 0) return null;
  const failed = steps.filter(step => step.status === 'failed').length;
  const running = live && steps.some(step => step.status === 'running');
  return <section className={`agent-tools${open ? ' is-open' : ''}`} aria-label="Agent 工具调用">
    <button aria-expanded={open} className="agent-tools__summary" onClick={() => setOpen(value => !value)} type="button">
      <span className={`agent-tools__state${running ? ' is-running' : failed > 0 ? ' is-failed' : ''}`}>
        {running ? <IconSpin spin /> : failed > 0 ? <IconAlertCircle /> : <IconTickCircle />}
      </span>
      <span className="agent-tools__title">{summary(steps, live)}</span>
      {failed > 0 ? <span className="agent-tools__failed">{failed} 步失败</span> : null}
      <IconChevronDown className="agent-tools__chevron" />
    </button>
    {open ? <ol className="agent-tools__steps">
      {steps.map(step => <li className={`agent-tools__step is-${step.status}`} key={step.toolCallId}>
        <span className={`agent-tools__icon${isWriteTool(step.toolName) ? ' is-write' : ''}`} title={isWriteTool(step.toolName) ? '写入操作' : '只读查询'}>
          {isWriteTool(step.toolName) ? <IconEditStroked /> : <IconSearch />}
        </span>
        <div className="agent-tools__body">
          <div className="agent-tools__line">
            <span className="agent-tools__name">{toolLabel(step.toolName)}</span>
            <span className="agent-tools__meta">
              {step.status === 'running' ? <IconSpin spin /> : step.status === 'failed' ? <span className="agent-tools__error">失败</span> : duration(step.durationMs)}
            </span>
          </div>
          {step.args ? <code className="agent-tools__args" title={step.args}>{step.args}</code> : null}
        </div>
      </li>)}
    </ol> : null}
  </section>;
}
