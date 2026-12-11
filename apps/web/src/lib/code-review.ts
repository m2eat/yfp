const codeReviewBlockerTexts: Record<string, string> = {
  CODE_CONNECTION_DISABLED: "代码连接已停用，无法读取 PR 或记录评审。",
  CODE_PLATFORM_REQUEST_FAILED: "读取代码平台失败；请修复连接后刷新。",
  CODE_EVIDENCE_REFRESH_REQUIRED: "PR 信息需要刷新。",
  CODE_CONNECTION_POLICY_CHANGED: "代码连接的配置变了，需要重新刷新并重新做技术评审。",
  CODE_TECHNICAL_REVIEW_REQUIRED: "需要指定的技术评审人在本页记录“通过”。",
  CODE_CHANGES_REQUESTED: "当前技术评审要求修改。",
  CODE_REQUIRED_CHECKS_UNKNOWN: "必需检查的结果还不知道或不完整。",
  CODE_REQUIRED_CHECKS_UNSATISFIED: "必需检查没有全部通过。",
  CODE_PULL_NOT_MERGED: "PR/MR 尚未合并。",
  CODE_TARGET_BRANCH_MISMATCH: "PR/MR 合并进的分支不在连接的「算作交付的分支」中。",
  CODE_REPOSITORY_READER_REQUIRED: "你不在这个代码连接的读者名单里。",
  CODE_REVIEW_DUTY_REQUIRED: "你不是这个工作项的技术评审人。",
};

export function codeReviewBlockerText(blocker: string): string {
  return codeReviewBlockerTexts[blocker] ?? blocker;
}
