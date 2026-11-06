import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { PersonalWorkFocus } from "@yfp/contracts";

import { AgentAssistant } from "@/components/agent-assistant";
import { useWorkspace } from "@/components/workspace";
import { activityApi, activityQueryKey } from "@/lib/activity-api";
import { personalAssistantScope } from "@/lib/assistant-scope";
import { workApi } from "@/lib/work-api";
import "./agent-home-page.css";

type TodayCount = { label: string; value: number | undefined; focus: PersonalWorkFocus; tone?: "attention" };

/** Agent-first landing: today's state on the side, the conversation as the main surface (ADR 0001). */
export function AgentHomePage() {
  const { session } = useWorkspace();
  const summary = useQuery({ queryKey: ["personal-work-summary", null], queryFn: () => workApi.personalWorkSummary({}) });
  const activities = useQuery({ queryKey: activityQueryKey, queryFn: () => activityApi.list(20) });
  const pendingConfirmations = activities.data?.filter(activity => activity.status === "pending").length ?? 0;
  const counts = summary.data?.counts;
  const items: TodayCount[] = [
    { label: "进行中与待开始", value: counts?.open, focus: "all" },
    { label: "待你确认的安排", value: counts?.pendingConfirmation, focus: "pending", tone: "attention" },
    { label: "待你审核", value: counts?.review, focus: "review", tone: "attention" },
    { label: "安排有冲突", value: counts?.conflicts, focus: "conflict", tone: "attention" },
    { label: "承诺已逾期", value: counts?.overdue, focus: "overdue", tone: "attention" },
  ];
  const today = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "long" }).format(new Date());

  const toolbar = <header className="agent-home__toolbar">
    <h1 id="agent-home-title">和 Agent 一起处理今天的工作</h1>
    <Link className="agent-home__full" to="/agent">完整 Agent 工作台</Link>
  </header>;

  return <section aria-labelledby="agent-home-title" className="agent-home">
    <aside aria-label="今天" className="agent-home__today">
      <div className="agent-home__greeting">
        <p>{session.person.name}，你好</p>
        <span>{today}</span>
      </div>
      {pendingConfirmations > 0 ? <p className="agent-home__pending" role="status">Agent 有 {pendingConfirmations} 项操作等你确认，见对话输入框上方。</p> : null}
      <ul className="agent-home__counts">
        {items.map(item => <li key={item.focus}>
          <Link className={item.tone === "attention" && item.value ? "agent-home__count agent-home__count--attention" : "agent-home__count"} to={`/workbench?focus=${item.focus}`}>
            <span>{item.label}</span>
            <strong>{summary.isPending ? "…" : summary.isError ? "—" : item.value ?? 0}</strong>
          </Link>
        </li>)}
      </ul>
      {summary.isError ? <p className="agent-home__note">工作汇总暂时无法加载，Agent 仍可使用。</p> : null}
      <nav aria-label="常用页面" className="agent-home__links">
        <Link to="/workbench">我的工作</Link>
        <Link to="/projects">项目</Link>
        <Link to="/reports">工作报告</Link>
      </nav>
    </aside>
    <div className="agent-home__assistant">
      <AgentAssistant open presentation="workspace" suggestedScope={{ label: "我的工作", scope: personalAssistantScope() }} workspaceToolbar={toolbar} />
    </div>
  </section>;
}
