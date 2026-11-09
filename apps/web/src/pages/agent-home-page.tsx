import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { PersonalWorkFocus } from "@yfp/contracts";

import { AgentAssistant } from "@/components/agent-assistant";
import { useWorkspace } from "@/components/workspace";
import { activityApi, activityQueryKey } from "@/lib/activity-api";
import { personalAssistantScope } from "@/lib/assistant-scope";
import { workApi } from "@/lib/work-api";
import "./agent-home-page.css";

type Attention = { label: string; value: number; focus: PersonalWorkFocus };

/**
 * Agent-first landing (ADR 0001): the conversation is the page; today's items that need the user sit in the
 * toolbar. Totals and recent work stay in the assistant's own work context column.
 */
export function AgentHomePage() {
  const { session } = useWorkspace();
  const summary = useQuery({ queryKey: ["personal-work-summary", null], queryFn: () => workApi.personalWorkSummary({}) });
  const activities = useQuery({ queryKey: activityQueryKey, queryFn: () => activityApi.list(20) });
  const pendingConfirmations = activities.data?.filter(activity => activity.status === "pending").length ?? 0;
  const counts = summary.data?.counts;
  const attention: Attention[] = counts ? ([
    { label: "待你处理", value: counts.handling, focus: "handling" },
    { label: "等待你认领", value: counts.claimable, focus: "claimable" },
    { label: "待你确认的安排", value: counts.pendingConfirmation, focus: "pending" },
    { label: "待你审核", value: counts.review, focus: "review" },
    { label: "安排有冲突", value: counts.conflicts, focus: "conflict" },
    { label: "承诺已逾期", value: counts.overdue, focus: "overdue" },
  ] satisfies Attention[]).filter(item => item.value > 0) : [];
  const today = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "long" }).format(new Date());

  const toolbar = <header className="agent-home__toolbar">
    <div className="agent-home__greeting">
      <h1 id="agent-home-title">{session.person.name}，你好</h1>
      <span>{today}</span>
    </div>
    <ul aria-label="今天需要你处理" className="agent-home__attention">
      {pendingConfirmations > 0 ? <li className="agent-home__attention-agent">Agent 有 {pendingConfirmations} 项操作待你确认</li> : null}
      {attention.map(item => <li key={item.focus}><Link to={`/workbench?focus=${item.focus}`}>{item.label} <strong>{item.value}</strong></Link></li>)}
      {summary.isSuccess && attention.length === 0 && pendingConfirmations === 0 ? <li className="agent-home__attention-clear">今天没有待你处理的事项</li> : null}
    </ul>
  </header>;

  return <section aria-labelledby="agent-home-title" className="agent-home">
    <AgentAssistant open presentation="workspace" suggestedScope={{ label: "我的工作", scope: personalAssistantScope() }} workspaceToolbar={toolbar} />
  </section>;
}
