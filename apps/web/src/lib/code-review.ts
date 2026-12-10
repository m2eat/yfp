const codeReviewBlockerTexts: Record<string, string> = {
  CODE_CONNECTION_DISABLED: "代码连接已停用，无法读取或审批。",
  CODE_PLATFORM_REQUEST_FAILED: "代码平台请求失败；请修复连接后刷新真实证据。",
  CODE_EVIDENCE_REFRESH_REQUIRED: "需要刷新真实代码证据。",
  CODE_CONNECTION_POLICY_CHANGED: "连接策略已变更，需要重新刷新和技术评审。",
  CODE_TECHNICAL_REVIEW_REQUIRED: "需要当前指定评审人的本地技术批准。",
  CODE_CHANGES_REQUESTED: "当前技术评审要求修改。",
  CODE_REQUIRED_CHECKS_UNKNOWN: "必需检查状态未知或证据不完整。",
  CODE_REQUIRED_CHECKS_UNSATISFIED: "必需检查未全部由指定发布者成功完成。",
  CODE_PULL_NOT_MERGED: "PR/MR 尚未合并。",
  CODE_TARGET_BRANCH_MISMATCH: "PR/MR 合并进的分支不在连接的「算作交付的分支」中。",
  CODE_REPOSITORY_READER_REQUIRED: "当前人员没有此连接明确的仓库读取资格。",
  CODE_REVIEW_DUTY_REQUIRED: "当前人员不具备该工作项的技术评审职责。",
};

export function codeReviewBlockerText(blocker: string): string {
  return codeReviewBlockerTexts[blocker] ?? blocker;
}
