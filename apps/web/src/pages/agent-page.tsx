import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Banner, Button, Select } from "@douyinfe/semi-ui";
import { IconArrowLeft } from "@douyinfe/semi-icons";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { reportsAssistantScopeDataSchema } from "@yfp/contracts";

import { AgentAssistant, type AgentSuggestedScope } from "@/components/agent-assistant";
import { useWorkspace } from "@/components/workspace";
import { useWorkspacePanel } from "@/components/workspace-panel";
import { workApi } from "@/lib/work-api";
import { personalAssistantScope, reportsTeamAssistantScope, workProjectAssistantScope } from "@/lib/assistant-scope";
import "./agent-page.css";

export function AgentPage() {
  const { session, workAvailable, workContext } = useWorkspace();
  const projects = workContext?.projects ?? [];
  const { returnFromAgent } = useWorkspacePanel();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedProjectId = searchParams.get("project");
  const requestedReports = searchParams.has("reportTeam");
  const reportScope = reportsAssistantScopeDataSchema.safeParse({
    teamId: searchParams.get("reportTeam"), reportKind: searchParams.get("reportKind"),
    date: searchParams.get("reportDate"), personId: searchParams.get("reportPerson"),
  });
  const reportsScopeKey = reportScope.success ? JSON.stringify(reportScope.data) : "";
  const selectedProject = !workAvailable || requestedProjectId === null
    ? null
    : projects.find(project => project.id === requestedProjectId && !project.archived) ?? null;
  const projectUnavailable = requestedProjectId !== null && (!workAvailable || !selectedProject);
  const requestedIssueId = searchParams.get("issue");
  const issueId = selectedProject ? requestedIssueId : null;
  const issueQuery = useQuery({
    queryKey: ["agent-work-context", "issue", issueId],
    queryFn: () => workApi.issue(issueId as string),
    enabled: workAvailable && Boolean(issueId),
  });
  const issueMatchesProject = Boolean(issueQuery.data && selectedProject && issueQuery.data.projectId === selectedProject.id);
  const issueUnavailable = Boolean(issueId && !issueQuery.isPending && (issueQuery.isError || !issueMatchesProject));
  const suggestedScope = useMemo<AgentSuggestedScope | null>(() => {
    if (requestedReports) {
      if (!reportScope.success) return null;
      const kindLabel = { daily: "日报", weekly: "周报", monthly: "月报" }[reportScope.data.reportKind];
      return { label: `团队${kindLabel} · ${reportScope.data.date}`, scope: reportsTeamAssistantScope(reportScope.data) };
    }
    if (projectUnavailable) return null;
    if (!selectedProject) return { label: "我的工作", scope: personalAssistantScope() };
    if (issueId) {
      if (!issueMatchesProject || !issueQuery.data) return issueQuery.isPending ? null : { label: `项目：${selectedProject.name}`, scope: workProjectAssistantScope(selectedProject.id) };
      return {
        label: `工作项：${issueQuery.data.title}`,
        scope: workProjectAssistantScope(selectedProject.id, issueQuery.data.id),
      };
    }
    return { label: `项目：${selectedProject.name}`, scope: workProjectAssistantScope(selectedProject.id) };
  }, [issueId, issueMatchesProject, issueQuery.data, issueQuery.isPending, projectUnavailable, reportScope.success, reportsScopeKey, requestedReports, selectedProject, workAvailable]);
  const projectScopeAllowed = session.agent.scopes.includes("project");
  const projectOptions = useMemo(() => [
    { value: "", label: "我的工作" },
    ...(requestedReports ? [{ value: "__reports__", label: suggestedScope?.label ?? "报告范围无效" }] : []),
    // Project scopes only when the person's Agent policy allows them.
    ...projects
      .filter(project => !project.archived && projectScopeAllowed)
      .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
      .map(project => ({ value: project.id, label: project.name })),
    ...(projectUnavailable && requestedProjectId !== null ? [{ value: requestedProjectId, label: "项目不可用", disabled: true }] : []),
  ], [projectScopeAllowed, projectUnavailable, requestedProjectId, projects, requestedReports, suggestedScope?.label]);

  const selectScope = (value: unknown) => {
    const nextProjectId = typeof value === "string" ? value : "";
    if (nextProjectId === "__reports__") return;
    setSearchParams(current => {
      const next = new URLSearchParams(current);
      if (nextProjectId) next.set("project", nextProjectId);
      else next.delete("project");
      next.delete("issue");
      for (const key of ["reportTeam", "reportKind", "reportDate", "reportPerson"]) next.delete(key);
      return next;
    }, { replace: true, state: location.state });
  };

  const toolbar = <header className="agent-page__toolbar">
      <div className="agent-page__heading">
        <Button aria-label="返回原页面" title="返回" icon={<IconArrowLeft />} onClick={returnFromAgent} theme="borderless" type="tertiary" />
        <h1 id="agent-page-title">Agent 工作台</h1>
        <Link className="agent-page__automations" to="/automations">自动化</Link>
      </div>
      {workAvailable ? <div className="agent-page__scope">
        <span id="agent-page-scope-label">工作范围</span>
        <Select
          aria-labelledby="agent-page-scope-label"
          optionList={projectOptions}
          size="small"
          value={requestedReports ? "__reports__" : requestedProjectId ?? ""}
          onChange={selectScope}
        />
      </div> : <div className="agent-page__scope"><span>{requestedReports ? suggestedScope?.label ?? "报告范围无效" : suggestedScope?.label ?? "当前部署未提供 Work 范围"}</span></div>}
    </header>;

  return <section className="agent-page" aria-labelledby="agent-page-title">
    {requestedReports && !reportScope.success ? <div className="agent-page__notice"><Banner closeIcon={null} description="报告分析需要有效的团队、类型和日期。请从团队报告重新进入；不会自动扩大到其他范围。" fullMode={false} title="报告范围无效" type="warning" /></div> : null}
    {!workAvailable ? <div className="agent-page__notice"><Banner closeIcon={null} description={requestedProjectId ? "此链接请求的项目范围无法使用：当前部署没有 Work 模块。不会改用其他项目或“我的工作”范围。" : "当前部署没有 Work 模块，因此不显示项目和工作项范围选择器。个人 Agent 范围仍可用；也可从团队报告打开固定的报告分析范围。"} fullMode={false} title="项目协作范围不可用" type="warning" /></div> : null}
    {workAvailable && projectUnavailable ? <div className="agent-page__notice"><Banner closeIcon={null} description="当前链接中的项目不存在、已归档，或你已不再拥有成员资格。请选择“我的工作”或其他可访问项目。" fullMode={false} title="项目范围不可用" type="warning" /></div> : null}
    {workAvailable && !projectUnavailable && requestedIssueId && !selectedProject ? <div className="agent-page__notice"><Banner closeIcon={null} description="工作项上下文只能与获授权项目一起使用。当前会话会保持在“我的工作”范围内。" fullMode={false} title="未使用工作项范围" type="warning" /></div> : null}
    {workAvailable && !projectUnavailable && issueId && issueQuery.isPending ? <div className="agent-page__notice"><Banner closeIcon={null} description="确认工作项存在且仍属于当前获授权项目后，才会将它带入新对话。" fullMode={false} title="正在验证工作项范围" type="info" /></div> : null}
    {workAvailable && !projectUnavailable && issueUnavailable ? <div className="agent-page__notice"><Banner closeIcon={null} description={<span>该工作项不存在、无权访问，或不属于当前项目；新对话将使用当前项目范围。<Button onClick={() => void issueQuery.refetch()} size="small" theme="borderless" type="tertiary">重试</Button></span>} fullMode={false} title="工作项范围不可用" type="warning" /></div> : null}
    <div className="agent-page__assistant"><AgentAssistant open presentation="workspace" workspaceToolbar={toolbar} suggestedScope={suggestedScope} initialSessionId={searchParams.get("session")} initialContextTab={searchParams.get("panel") === "management" ? "management" : undefined} initialMention={searchParams.get("mention") === "issue" && issueMatchesProject && issueQuery.data ? { id: `work.issue/${issueQuery.data.id}`, label: issueQuery.data.title } : null} /></div>
  </section>;
}
