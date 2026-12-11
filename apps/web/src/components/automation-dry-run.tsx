import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Banner, Button, Select, Tag } from "@douyinfe/semi-ui";
import type { AutomationDryRunStep, AutomationDryRunView, AutomationInput, AutomationRunStep } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { RunSteps } from "@/components/automation-runs-dialog";
import { api } from "@/lib/api";
import { workApi } from "@/lib/work-api";
import "@/components/automation-steps.css";

const verdictBanner: Record<AutomationDryRunView["verdict"], { type: "success" | "danger" | "warning"; title: string }> = {
  run: { type: "success", title: "会运行" }, fail: { type: "danger", title: "会运行但中途失败" }, skip: { type: "warning", title: "不会运行" },
};

/** What a dry-run step would change, who it would reach, where it would post and what it would ask the Agent. */
function StepDetails({ step }: { step: AutomationDryRunStep }) {
  return <>
    {step.changes.length > 0 ? <ul className="automation-steps__changes">
      {step.changes.map((change) => <li key={change.label}>
        {change.label}：<del>{change.from ?? "空"}</del> → <ins>{change.to ?? "空"}</ins>
      </li>)}
    </ul> : null}
    {step.recipients && step.recipients.length > 0 ? <p className="automation-steps__reason">
      收件人：{step.recipients.map((person) => person.reachable ? person.name : `${person.name}（无权查看，将跳过）`).join("、")}
    </p> : null}
    {step.webhook ? <p className="automation-steps__reason">目标：{step.webhook.name}{step.webhook.host ? `（${step.webhook.host}）` : ""}</p> : null}
    {step.prompt ? <p className="automation-steps__reason">提示词：{step.prompt}</p> : null}
  </>;
}

/** A dry run's outcome: the verdict, the trigger, each condition, then each action as it would go. */
export function DryRunResult({ result }: { result: AutomationDryRunView }) {
  const banner = verdictBanner[result.verdict];
  const byIndex = new Map(result.steps.map((step) => [step.index, step]));
  return <div className="automation-dry-run">
    <Banner bordered closeIcon={null} description={result.summary} fullMode={false} title={`${banner.title}${result.issue ? `：${result.issue.key} ${result.issue.title}` : ""}`} type={banner.type} />
    <section className="automation-dry-run__section">
      <h4>触发</h4>
      <ul className="automation-dry-run__checks">
        <li><Tag color={result.trigger.applies ? "green" : "orange"} size="small">{result.trigger.applies ? "适用" : "不适用"}</Tag><span>{result.trigger.detail}</span></li>
        <li><Tag color={result.eligibility.ok ? "green" : "red"} size="small">{result.eligibility.ok ? "可运行" : "不能运行"}</Tag>
          <span>以所有者 {result.owner.name} 的身份{result.eligibility.reason ? `：${result.eligibility.reason}` : "运行"}</span></li>
        {result.limits.map((limit) => <li key={limit}><Tag color="orange" size="small">暂不运行</Tag><span>{limit}</span></li>)}
      </ul>
    </section>
    {result.conditions.length > 0 ? <section className="automation-dry-run__section">
      <h4>条件</h4>
      <ul className="automation-dry-run__checks">
        {result.conditions.map((check) => <li key={check.label}>
          <Tag color={check.met ? "green" : "red"} size="small">{check.met ? "满足" : "不满足"}</Tag><span>{check.label}</span>
          <span className="text-xs text-muted-foreground">{check.detail}</span>
        </li>)}
      </ul>
    </section> : null}
    <section className="automation-dry-run__section">
      <h4>动作（按顺序，某一步失败后其余不执行）</h4>
      <RunSteps extra={(step: AutomationRunStep) => <>
        <p className="automation-steps__reason text-muted-foreground">{byIndex.get(step.index)?.description}</p>
        {byIndex.get(step.index) ? <StepDetails step={byIndex.get(step.index)!} /> : null}
      </>} steps={result.steps} />
    </section>
    <p className="text-xs text-muted-foreground">试运行不会修改数据、不发通知、不调用 Webhook、不运行 Agent。连锁触发的其他规则不在试运行范围内。</p>
  </div>;
}

/**
 * Picks a work item and dry-runs the rule being edited on it. `buildInput` returns the rule as filled in so far, or
 * throws why it cannot be tried yet; `automationId` names the saved rule being edited.
 */
export function AutomationDryRunPanel({ automationId, projectId, timed, buildInput }: {
  automationId?: string; projectId: string | null; timed: boolean; buildInput: () => AutomationInput;
}) {
  const { session, workContext } = useWorkspace();
  const projects = (workContext?.projects ?? []).filter((project) => !project.archived);
  const [chosenProject, setChosenProject] = useState<string | null>(null);
  const searchProject = projectId ?? chosenProject ?? projects[0]?.id ?? null;
  const [search, setSearch] = useState("");
  const [issueId, setIssueId] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const candidates = useQuery({
    queryKey: ["automation-dry-run-issues", searchProject, search],
    queryFn: () => workApi.workItems({
      projectId: searchProject!, mode: "project", includeDescendants: false, status: [], assigneeId: null, assignmentStatus: null,
      overdue: false, priority: null, kind: null, search, schedule: "all", page: 1, pageSize: 20,
    }),
    enabled: Boolean(searchProject) && !timed,
  });
  const run = useMutation({
    mutationFn: (input: AutomationInput) => api.dryRunAutomation(automationId ?? null, session.csrfToken, { issueId: timed ? null : issueId, automation: input }),
  });
  const start = () => {
    setProblem(null);
    if (!timed && !issueId) {
      setProblem("请先选择一条工作项。");
      return;
    }
    try {
      run.mutate(buildInput());
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "规则还没填完整。");
    }
  };
  const items = candidates.data?.items ?? [];
  return <div className="automation-dry-run">
    {timed ? <p className="text-xs text-muted-foreground">定时规则不针对具体工作项，直接试运行即可。</p> : <>
      {!projectId && projects.length > 0 ? <Select aria-label="从哪个项目选工作项" onChange={(value) => { setChosenProject(String(value)); setIssueId(null); }}
        optionList={projects.map((project) => ({ value: project.id, label: project.name }))} size="small" style={{ width: "100%" }} value={searchProject ?? undefined} /> : null}
    </>}
    <div className="automation-dry-run__picker">
      {timed ? <span /> : <Select aria-label="选择一条工作项试运行" emptyContent={candidates.isFetching ? "正在查找…" : "没有找到工作项"} filter={false} loading={candidates.isFetching}
        onChange={(value) => setIssueId(value ? String(value) : null)} onSearch={setSearch}
        optionList={items.map((item) => ({ value: item.id, label: `${item.key} ${item.title}` }))} placeholder="选择一条工作项试运行：按编号或标题查找"
        remote showClear style={{ width: "100%" }} value={issueId ?? undefined} />}
      <Button loading={run.isPending} onClick={start}>试运行</Button>
    </div>
    {problem ? <Banner bordered closeIcon={null} description={problem} fullMode={false} type="warning" /> : null}
    {run.isError ? <Banner bordered closeIcon={null} description={run.error instanceof Error ? run.error.message : "试运行失败"} fullMode={false} type="danger" /> : null}
    {run.data ? <DryRunResult result={run.data} /> : null}
  </div>;
}
