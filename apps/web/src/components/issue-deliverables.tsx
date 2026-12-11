import { Banner, Tag } from "@douyinfe/semi-ui";
import { Link } from "react-router-dom";
import { deliverableKindLabels, deliverableStages, type IssueDeliverablesView, type ProjectStageView } from "@yfp/contracts";

import { ErrorPanel, LoadingPanel } from "@/components/states";

const mergedAt = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * The work item's deliverables by stage and whether each is met. PR deliverables are met by code signals; the PRs
 * behind them show only to readers of the repository, everyone else sees only whether they are met.
 */
export function IssueDeliverables({ view, stages, projectId, error, pending, onRetry }: {
  view: IssueDeliverablesView | undefined; stages: ProjectStageView[] | undefined; projectId: string; error: unknown; pending: boolean; onRetry: () => void;
}) {
  if (pending) return <LoadingPanel rows={2} />;
  if (error || !view) return <ErrorPanel error={error} onRetry={onRetry} title="无法加载交付物" />;
  if (view.items.length === 0) return <p className="work-detail-empty">项目还没有为这类工作项设置交付物。项目负责人可以在项目的“流程”里按阶段设置。</p>;
  const label = (stage: string) => stages?.find(entry => entry.stage === stage)?.label ?? stage;
  const unconnected = !view.codeConnected && view.items.some(item => item.kind === "pull_request" && !item.satisfied);
  return <div className="flex flex-col gap-4">
    {unconnected ? <Banner closeIcon={null} fullMode={false} type="warning" title="项目还没有连接代码仓库" description={<span>
      PR 交付物要靠关联并合并的 PR 来满足，没有连接仓库就无法满足，必填的 PR 交付物会让工作项一直停在所在阶段。请项目负责人在
      <Link to={`/projects/${encodeURIComponent(projectId)}/manage?tab=integrations`}>“成员与设置 → 集成”</Link>中连接代码仓库，或在项目“流程”里把它改为选填。
    </span>} /> : null}
    <p className="text-sm text-muted-foreground">PR 交付物不需要手动提交：关联的 PR 合并到交付分支、且必需检查都通过后自动满足；检查失败、或代码信息还没更新时会变回未满足（代码信息会自动更新，请稍后再看）。必填交付物未满足时，工作项不能向后离开所在阶段。</p>
    {deliverableStages.filter(stage => view.items.some(item => item.stage === stage)).map(stage => {
      const items = view.items.filter(item => item.stage === stage);
      const count = view.stages.find(entry => entry.stage === stage);
      return <section aria-label={`${label(stage)}的交付物`} className="work-detail-stack" key={stage}>
        <h2>{label(stage)} <span className="text-xs font-normal text-muted-foreground">{count ? `${count.satisfied}/${count.total} 已满足` : ""}</span></h2>
        <ul className="flex flex-col gap-3">
          {items.map(item => <li className="flex flex-col gap-1" key={item.slotId}>
            <div className="flex flex-wrap items-center gap-2">
              <Tag color="violet" size="small" type="light">{deliverableKindLabels[item.kind]}</Tag>
              <strong className="text-sm">{item.name}</strong>
              <span className="text-xs text-muted-foreground">{item.required ? "必填" : "选填"}</span>
              {item.satisfied
                ? <Tag color="green" size="small">已满足 · 由代码信号满足</Tag>
                : <Tag color={item.required ? "orange" : "grey"} size="small">未满足</Tag>}
            </div>
            {item.description ? <span className="text-xs text-muted-foreground">{item.description}</span> : null}
            {item.pulls.length ? <ul className="flex flex-col gap-1 text-sm">
              {item.pulls.map(pull => <li key={`${pull.connectionName}:${pull.number}`}>
                <a className="text-primary underline-offset-2 hover:underline" href={pull.url} rel="noreferrer" target="_blank">{pull.connectionName} #{pull.number} {pull.title}</a>
                {pull.mergedAt ? <span className="ml-2 text-xs text-muted-foreground">{mergedAt.format(new Date(pull.mergedAt))} 合并</span> : null}
              </li>)}
            </ul> : null}
            {!item.satisfied && item.detail ? <span className="text-xs text-muted-foreground">{item.detail}。下一步：{view.codeConnected ? "关联并合并 PR，等待必需检查通过" : "先连接代码仓库，再关联并合并 PR"}。</span> : null}
            {item.restricted ? <span className="text-xs text-muted-foreground">你不是关联仓库的读者，只能看到是否满足，看不到 PR 内容。</span> : null}
          </li>)}
        </ul>
      </section>;
    })}
  </div>;
}
