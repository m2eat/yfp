import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Select } from "@douyinfe/semi-ui";
import { Link } from "react-router-dom";
import type { PersonalWorkFocus } from "@yfp/contracts";

import { AgentAssistant } from "@/components/agent-assistant";
import { useWorkspace } from "@/components/workspace";
import { activityApi, activityQueryKey } from "@/lib/activity-api";
import { personalAssistantScope, workProjectAssistantScope } from "@/lib/assistant-scope";
import { personalWorkBucketsQuery, workApi } from "@/lib/work-api";
import "./agent-home-page.css";

type Attention = { label: string; value: number; key: string; href: string };

/**
 * Agent-first landing (ADR 0001): the conversation is the page; today's items that need the user sit in the
 * toolbar. Totals and recent work stay in the assistant's own work context column.
 */
export function AgentHomePage() {
  const { session, workAvailable, workContext } = useWorkspace();
  // “我的工作” reads across projects; making or changing work happens in one project's range. Switching starts a new
  // conversation there, carrying the request the person made (see AgentAssistant's `onSwitchToProject`).
  const [range, setRange] = useState<{ projectId: string | null; request: string; epoch: number }>({ projectId: null, request: "", epoch: 0 });
  const projects = (workContext?.projects ?? []).filter(project => !project.archived && workAvailable && session.agent.scopes.includes("project"))
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  const project = projects.find(entry => entry.id === range.projectId) ?? null;
  const switchTo = (projectId: string | null, request = "") => setRange(current => ({ projectId, request, epoch: current.epoch + 1 }));
  const summary = useQuery({ queryKey: ["personal-work-summary", null], queryFn: () => workApi.personalWorkSummary({}) });
  const activities = useQuery({ queryKey: activityQueryKey, queryFn: () => activityApi.list(20) });
  const pendingConfirmations = activities.data?.filter(activity => activity.status === "pending").length ?? 0;
  // “已延期” is 我的工作's own bucket count (by due date in the organization's time zone), read from the same query.
  const buckets = useQuery(personalWorkBucketsQuery(undefined, ""));
  const counts = summary.data?.counts;
  const focusItem = (label: string, value: number, focus: PersonalWorkFocus): Attention => ({ label, value, key: focus, href: `/workbench?focus=${focus}` });
  const attention: Attention[] = counts ? [
    focusItem("待你处理", counts.handling, "handling"),
    focusItem("等待你认领", counts.claimable, "claimable"),
    focusItem("待你确认的安排", counts.pendingConfirmation, "pending"),
    focusItem("待你审核", counts.review, "review"),
    focusItem("安排有冲突", counts.conflicts, "conflict"),
    ...buckets.data ? [{ label: "已延期", value: buckets.data.counts.overdue, key: "bucket-overdue", href: "/workbench?bucket=overdue" }] : [],
  ].filter(item => item.value > 0) : [];
  const today = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "long" }).format(new Date());

  const toolbar = <header className="agent-home__toolbar">
    <div className="agent-home__greeting">
      <h1 id="agent-home-title">{session.person.name}，你好</h1>
      <span>{today}</span>
    </div>
    <ul aria-label="今天需要你处理" className="agent-home__attention">
      {pendingConfirmations > 0 ? <li className="agent-home__attention-agent">Agent 有 {pendingConfirmations} 项操作待你确认</li> : null}
      {attention.map(item => <li key={item.key}><Link to={item.href}>{item.label} <strong>{item.value}</strong></Link></li>)}
      {summary.isSuccess && attention.length === 0 && pendingConfirmations === 0 ? <li className="agent-home__attention-clear">今天没有待你处理的事项</li> : null}
    </ul>
    {projects.length > 0 ? <div className="agent-home__scope">
      <span id="agent-home-scope-label">工作范围</span>
      <Select aria-labelledby="agent-home-scope-label" filter onChange={value => switchTo(typeof value === "string" && value ? value : null)}
        optionList={[{ value: "", label: "我的工作（只读）" }, ...projects.map(entry => ({ value: entry.id, label: entry.name }))]} size="small" value={project?.id ?? ""} />
    </div> : null}
  </header>;

  return <section aria-labelledby="agent-home-title" className="agent-home">
    <AgentAssistant initialPrompt={range.request} key={range.epoch} onSwitchToProject={projects.length > 0 ? (target, request) => switchTo(target.id, request) : undefined} open presentation="workspace"
      suggestedScope={project ? { label: `项目：${project.name}`, scope: workProjectAssistantScope(project.id) } : { label: "我的工作", scope: personalAssistantScope() }} workspaceToolbar={toolbar} />
  </section>;
}
