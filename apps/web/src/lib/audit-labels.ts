/** Readable names for audit-log action codes; unknown codes fall back to the code itself. */
const auditActionLabels: Record<string, string> = {
  "access_role.created": "新建角色",
  "access_token.issued": "签发外部 Agent 令牌",
  "access_token.revoked": "撤销外部 Agent 令牌",
  "access_role.member_added": "角色添加成员",
  "access_role.member_removed": "角色移除成员",
  "access_role.updated": "更新角色",
  "agent_policy.organization_switched": "切换全组织 Agent",
  "agent_policy.reset": "重置 Agent 策略",
  "agent_policy.updated": "更新 Agent 策略",
  "assignment.responded": "回应工作安排",
  "assistant_model.create": "添加模型",
  "assistant_model.delete": "删除模型",
  "assistant_model.sync_catalog": "同步模型目录",
  "assistant_model.update": "更新模型参数",
  "assistant_provider.create": "添加模型供应商",
  "assistant_provider.delete": "删除模型供应商",
  "assistant_provider.update": "更新模型供应商",
  "automation.admin_remove": "管理员删除自动化",
  "automation.admin_stop": "管理员停用自动化",
  "automation.admin_transfer": "管理员转交自动化",
  "automation.admin_unlock": "管理员解除自动化停用",
  "authorization.organization_admin_changed": "变更组织管理员",
  "scheduled_job.settings_updated": "修改定时任务设置",
  "baseline.approved": "批准计划基线",
  "capacity.updated": "更新容量",
  "code_connection.checked": "检查代码连接",
  "code_connection.created": "新建代码连接",
  "code_connection.updated": "更新代码连接",
  "code_platform_instance.created": "添加代码平台实例",
  "code_platform_instance.updated": "更新代码平台实例",
  "code_platform_instance.webhook_secret_rotated": "重新生成代码平台 Webhook 密钥",
  "code_repository.assignments_changed": "调整仓库分配",
  "code_review.accepted": "接受代码评审",
  "code_review.decided": "代码评审决定",
  "code_review.linked": "关联代码评审",
  "code_review.unlinked": "取消关联代码评审",
  "external.operation.reconcile": "核对外部请求",
  "feishu.message.create": "发送飞书消息",
  "feishu.message.update": "更新飞书卡片",
  "grade.created": "新建职级",
  "grade.updated": "更新职级",
  "intake.accepted": "接受需求",
  "intake.agent_draft_created": "Agent 起草需求",
  "intake.created": "提交需求",
  "intake.rejected": "拒绝需求",
  "issue.created": "创建工作项",
  "issue.dependencies_updated": "更新工作项依赖",
  "issue.project_changed": "移动工作项到其他项目",
  "issue.reopened": "重新打开工作项",
  "issue.returned": "退回工作项",
  "issue.simple_assigned": "分派工作项",
  "issue.transitioned": "变更工作项状态",
  "issue.updated": "更新工作项",
  "issue.workflow_migrated": "迁移工作项流程",
  "management.decision_created": "生成管理决策",
  "management.decision_disposed": "处理管理决策",
  "management.policy_updated": "更新管理策略",
  "management.policy_admin_stopped": "管理员关闭项目管理检查",
  "milestone.created": "新建里程碑",
  "milestone.updated": "更新里程碑",
  "module.created": "新建模块",
  "module.updated": "更新模块",
  "person.provisioned": "预置成员",
  "person.updated": "更新成员资料",
  "position.created": "新建岗位",
  "position.updated": "更新岗位",
  "profile.updated": "更新个人资料",
  "project.created": "创建项目",
  "project.member_added": "添加项目成员",
  "project.member_removed": "移除项目成员",
  "project.member_updated": "更新项目成员",
  "project.scenario_changed": "变更项目场景方案",
  "proposal.approved": "批准安排提案",
  "proposal.created": "创建安排提案",
  "proposal.rejected": "拒绝安排提案",
  "report.amendment_started": "开始修订报告",
  "report.draft_discarded": "放弃报告草稿",
  "report.draft_prepared": "创建报告草稿",
  "report.draft_updated": "更新报告草稿",
  "report.feishu_test_accepted": "报告飞书测试通过",
  "report.policy_saved": "保存报告策略",
  "report.references_refreshed": "刷新报告引用",
  "report.revision_confirmed": "提交报告",
  "report.withdrawn": "撤回报告",
  "team.created": "新建团队",
  "team.updated": "更新团队",
  "work_calendar.updated": "更新工作日历",
  "site.updated": "更新系统名称",
};

export function auditActionLabel(action: string): string {
  return auditActionLabels[action] ?? action;
}

/** A detail worth seeing without opening the record: an admin's self-grant and its reason, or which way a switch went. */
export function auditDetailNote(action: string, details: Record<string, unknown>): { text: string; warning: boolean } | null {
  if (details.selfGrant === true) {
    const reason = typeof details.selfGrantReason === "string" && details.selfGrantReason ? `：${details.selfGrantReason}` : "";
    return { text: `组织管理员给自己授权${reason}`, warning: true };
  }
  if (action === "agent_policy.organization_switched") {
    return details.enabled === false ? { text: "已暂停", warning: true } : { text: "已开启", warning: false };
  }
  return null;
}

const resourceTypeLabels: Record<string, string> = {
  "identity.organization": "组织",
  "work.project": "项目",
  "reports.team-policy": "报告策略",
};

export function resourceTypeLabel(resourceType: string): string {
  return resourceTypeLabels[resourceType] ?? resourceType;
}
