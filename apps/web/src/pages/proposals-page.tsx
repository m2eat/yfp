import { useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  IconCalendarClock,
  IconClose,
  IconFile,
  IconPlus,
  IconSearch,
  IconTickCircle,
} from "@douyinfe/semi-icons";
import { Banner, Button, Card, Divider, Input, Modal, Pagination, Radio, RadioGroup, Select, Tag, TextArea, Toast } from "@douyinfe/semi-ui";
import type { ApproveInput, ProposalInput, ProposalView, ProjectView } from "@yfp/contracts";

import { api } from "@/lib/api";
import { dueAtInWeek, formatDateTime, formatHours, mondayFor, toShanghaiIso } from "@/lib/format";
import { projectHref, useWorkspace } from "@/components/workspace";
import { EmptyPanel, ErrorPanel, LoadingPanel, PageHeader } from "@/components/states";
import { workApi } from "@/lib/work-api";
import { invalidateWorkData } from "@/components/work-view";
import { modalBodyStyle } from "@/lib/form";
import "./proposals-page.css";


function proposalStatusLabel(proposal: ProposalView): string {
  if (proposal.status === "pending") {
    return "待审批";
  }
  if (proposal.status === "applied") {
    return "已应用";
  }
  return "已拒绝";
}


function ManualProposalDialog({ project }: { project: ProjectView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [issueId, setIssueId] = useState<string | null>(null);
  const [personId, setPersonId] = useState<string | null>(null);
  const [weekStart, setWeekStart] = useState(mondayFor());
  const [hours, setHours] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [rationale, setRationale] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const issuesQuery = useQuery({
    queryKey: ["work-items", project.id, "proposal-candidates"],
    queryFn: () => workApi.workItems({ projectId: project.id, mode: "project", includeDescendants: false, status: ["backlog", "planned", "active", "review"], assigneeId: null, assignmentStatus: null, overdue: false, priority: null, kind: null, search: "", schedule: "all", page: 1, pageSize: 100 }),
    enabled: open,
  });
  const peopleQuery = useQuery({ queryKey: ["project-members", project.id], queryFn: () => workApi.projectMembers(project.id), enabled: open });
  const weekIsMonday = new Date(`${weekStart}T00:00:00`).getDay() === 1;
  const capacityQuery = useQuery({
    queryKey: ["capacity", project.id, weekStart],
    queryFn: () => api.capacity(project.id, weekStart),
    enabled: open && weekIsMonday,
  });
  const createProposal = useMutation({
    mutationFn: (input: ProposalInput) => api.createProposal(project.id, session.csrfToken, input),
    onSuccess: (proposal) => {
      queryClient.invalidateQueries({ queryKey: ["proposals", project.id] });
      setOpen(false);
      setIssueId(null);
      setPersonId(null);
      setHours("");
      setDueAt("");
      setRationale("");
      Toast.success({ content: `已创建不可变提案 ${proposal.id.slice(0, 8)}`, stack: true });
    },
    onError: (error) => setFormError(error instanceof Error ? error.message : "创建提案失败"),
  });
  const availableIssues = issuesQuery.data?.items.filter((issue) => issue.workflow.preset === "strict" && issue.status !== "done" && issue.status !== "cancelled") ?? [];
  const availablePeople = peopleQuery.data?.filter((person) => person.active && person.acceptingWork) ?? [];
  const selectedCapacity = capacityQuery.data?.find((capacity) => capacity.person.id === personId);
  const inputStatus = formError ? "error" : "default";

  function close() {
    if (!createProposal.isPending) {
      setOpen(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const numericHours = Number(hours);
    if (!issueId || !personId || !dueAt) {
      setFormError("请选择工作项、成员和承诺截止时间。");
      return;
    }
    if (!availableIssues.some(issue => issue.id === issueId)) {
      setFormError("只有固定为严格安排流程的工作项可以创建容量提案。请刷新候选工作项后重新选择。");
      return;
    }
    if (!weekIsMonday) {
      setFormError("容量周必须选择周一。");
      return;
    }
    if (!Number.isFinite(numericHours) || numericHours <= 0) {
      setFormError("分配工时必须是大于 0 的有限数字。");
      return;
    }
    if (!dueAtInWeek(dueAt, weekStart)) {
      setFormError("承诺截止时间必须落在所选的 Asia/Shanghai 容量周内。");
      return;
    }
    createProposal.mutate({
      issueId,
      personId,
      weekStart,
      hours: numericHours,
      dueAt: toShanghaiIso(dueAt),
      plannedStart: null,
      plannedEnd: null,
      rationale: rationale.trim(),
    });
  }

  return (
    <>
      <Button icon={<IconPlus />} onClick={() => setOpen(true)} theme="solid">手动创建提案</Button>
      <Modal
        bodyStyle={modalBodyStyle}
        cancelButtonProps={{ disabled: createProposal.isPending }}
        closable={!createProposal.isPending}
        footer={null}
        maskClosable={!createProposal.isPending}
        onCancel={close}
        title="创建排期提案"
        visible={open}
        width="min(684px, calc(100vw - 32px))"
      >
        <p className="proposals-page__dialog-intro">仅固定为严格安排流程的工作项可创建容量提案。提案内容在创建后不可修改；批准时会用记录的版本和容量快照重新校验。</p>
        <form className="proposals-page__form" onSubmit={submit}>
          <div className="proposals-page__form-fields">
            <div className="proposals-page__field">
              <label id="proposal-issue-label">待分配工作项</label>
              <Select
                aria-labelledby="proposal-issue-label"
                disabled={issuesQuery.isPending}
                optionList={availableIssues.map((issue) => ({ label: issue.title, value: issue.id }))}
                onChange={(value) => setIssueId(typeof value === "string" ? value : null)}
                placeholder="选择待规划工作项"
                validateStatus={inputStatus}
                value={issueId ?? undefined}
              />
              <span className="proposals-page__field-hint">仅显示当前授权范围内固定为严格安排、未完成的工作。简洁协作由项目管理者直接分派，不创建容量提案。</span>
            </div>
            <div className="proposals-page__field">
              <label id="proposal-person-label">候选成员</label>
              <Select
                aria-labelledby="proposal-person-label"
                disabled={peopleQuery.isPending}
                optionList={availablePeople.map((person) => ({
                  label: `${person.name}${person.jobTitle ? ` · ${person.jobTitle}` : ""}`,
                  value: person.id,
                }))}
                onChange={(value) => setPersonId(typeof value === "string" ? value : null)}
                placeholder="选择活跃成员"
                validateStatus={inputStatus}
                value={personId ?? undefined}
              />
            </div>
            <div className="proposals-page__schedule-fields">
              <div className="proposals-page__field">
                <label htmlFor="proposal-week">容量周（周一）</label>
                <Input
                  id="proposal-week"
                  onChange={setWeekStart}
                  type="date"
                  validateStatus={inputStatus}
                  value={weekStart}
                />
              </div>
              <div className="proposals-page__field">
                <label htmlFor="proposal-hours">分配工时</label>
                <Input
                  id="proposal-hours"
                  inputMode="decimal"
                  min="0"
                  onChange={setHours}
                  step="0.5"
                  type="number"
                  validateStatus={inputStatus}
                  value={hours}
                />
              </div>
              <div className="proposals-page__field">
                <label htmlFor="proposal-due">承诺截止（上海）</label>
                <Input
                  id="proposal-due"
                  onChange={setDueAt}
                  type="datetime-local"
                  validateStatus={inputStatus}
                  value={dueAt}
                />
              </div>
            </div>
            <div className="proposals-page__field">
              <label htmlFor="proposal-rationale">分配理由</label>
              <TextArea
                id="proposal-rationale"
                maxLength={4000}
                onChange={setRationale}
                placeholder="说明技能匹配、容量和交付风险。"
                required
                rows={4}
                validateStatus={inputStatus}
                value={rationale}
              />
            </div>
          </div>
          {selectedCapacity ? (
            <Banner
              bordered
              className="proposals-page__capacity-preview"
              description={(
                <>
                  当前：{selectedCapacity.known ? `剩余 ${formatHours(selectedCapacity.remainingHours)}` : `未填写或已过期，按每周 ${formatHours(selectedCapacity.defaultGrossHours)} 估算`}；
                  提案后：{Number.isFinite(Number(hours)) ? formatHours((selectedCapacity.known && selectedCapacity.remainingHours !== null ? selectedCapacity.remainingHours : selectedCapacity.defaultGrossHours - selectedCapacity.allocatedHours) - Number(hours)) : "无法计算"}。
                  容量只作参考：超出也可以提交和批准，审批人会看到提示。
                </>
              )}
              fullMode={false}
              icon={<IconCalendarClock />}
              title="容量预览"
              type="info"
            />
          ) : null}
          {issuesQuery.isSuccess && availableIssues.length === 0 ? <Banner bordered closeIcon={null} description="当前项目没有固定为严格安排流程的未完成工作项。简洁协作工作项应在详情中由项目管理者直接分派。" fullMode={false} title="没有可创建提案的工作项" type="info" /> : null}
          {issuesQuery.isError || peopleQuery.isError ? <Banner bordered description={issuesQuery.isError ? (issuesQuery.error instanceof Error ? issuesQuery.error.message : "无法读取候选工作") : peopleQuery.error instanceof Error ? peopleQuery.error.message : "无法读取候选成员"} fullMode={false} title="无法准备提案" type="danger" /> : null}
          {formError ? <Banner bordered description={formError} fullMode={false} title="无法创建提案" type="danger" /> : null}
          <div className="proposals-page__form-actions">
            <Button disabled={createProposal.isPending} onClick={close} theme="borderless">取消</Button>
            <Button
              disabled={issuesQuery.isPending || peopleQuery.isPending || issuesQuery.isError || peopleQuery.isError || (issuesQuery.isSuccess && availableIssues.length === 0)}
              htmlType="submit"
              icon={<IconFile />}
              loading={createProposal.isPending}
              theme="solid"
            >
              创建待审批提案
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}

function ProposalActions({ proposal, project }: { proposal: ProposalView; project: ProjectView }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [confirmation, setConfirmation] = useState<"approve" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const approve = useMutation({
    mutationFn: (input: ApproveInput) => api.approveProposal(proposal.id, session.csrfToken, input),
    onSuccess: () => {
      invalidateWorkData(queryClient, project.id, proposal.content.issueId);
      queryClient.invalidateQueries({ queryKey: ["capacity", project.id] });
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      setConfirmation(null);
      Toast.success({ content: "提案已应用，并已生成成员确认通知", stack: true });
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "批准提案失败"),
  });
  const reject = useMutation({
    mutationFn: (input: ApproveInput) => api.rejectProposal(proposal.id, session.csrfToken, input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["proposals", project.id] });
      setConfirmation(null);
      Toast.success({ content: "提案已拒绝，原内容保持不可变", stack: true });
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "拒绝提案失败"),
  });
  const input = { version: proposal.version, contentHash: proposal.contentHash };
  const mutation = confirmation === "approve" ? approve : reject;

  if (project.archived || proposal.status !== "pending") {
    return null;
  }

  return (
    <>
      <div className="proposals-page__card-actions">
        <Button
          disabled={approve.isPending || reject.isPending}
          icon={<IconTickCircle />}
          onClick={() => { setError(null); setConfirmation("approve"); }}
          theme="solid"
        >
          批准并分配
        </Button>
        <Button
          disabled={approve.isPending || reject.isPending}
          icon={<IconClose />}
          onClick={() => { setError(null); setConfirmation("reject"); }}
          theme="outline"
          type="danger"
        >
          拒绝
        </Button>
      </div>
      {error ? <Banner bordered description={error} fullMode={false} title="无法处理提案" type="danger" /> : null}
      <Modal
        cancelButtonProps={{ disabled: mutation.isPending }}
        closable={!mutation.isPending}
        confirmLoading={mutation.isPending}
        maskClosable={!mutation.isPending}
        okText={confirmation === "approve" ? "确认批准" : "确认拒绝"}
        okType={confirmation === "approve" ? "primary" : "danger"}
        onCancel={() => setConfirmation(null)}
        onOk={() => {
          if (confirmation === "approve") {
            approve.mutate(input);
          } else if (confirmation === "reject") {
            reject.mutate(input);
          }
        }}
        title={confirmation === "approve" ? "应用此不可变提案？" : "拒绝此提案？"}
        visible={confirmation !== null}
        width="min(520px, calc(100vw - 32px))"
      >
        {confirmation === "approve"
          ? "服务端会用内容哈希、工作项版本和容量版本重新校验。只有校验通过才会创建暂定占用和待成员确认的工作项。"
          : "拒绝不会改写提案内容。若需要新的安排，请创建一份新的提案。"}
      </Modal>
    </>
  );
}

function ProposalCard({ proposal, project }: { proposal: ProposalView; project: ProjectView }) {
  const expired = proposal.status === "pending" && new Date(proposal.expiresAt).getTime() < Date.now();
  const content = proposal.content;
  const statusColor = proposal.status === "rejected" ? "red" : proposal.status === "applied" ? "green" : "blue";

  return (
    <Card
      className="proposals-page__card"
      headerExtraContent={(
        <div className="proposals-page__card-status">
          <Tag color={statusColor} type="light">{proposalStatusLabel(proposal)}</Tag>
          {expired ? <Tag color="red" type="light">已过期</Tag> : null}
        </div>
      )}
      title={(
        <div className="proposals-page__card-title">
          <strong>{content.issueTitle}</strong>
          <span className="proposals-page__card-subtitle">{content.personName} · 容量周 {content.weekStart}</span>
        </div>
      )}
    >
      <div className="proposals-page__card-content">
        <dl className="proposals-page__facts">
          <div><dt>分配工时</dt><dd>{formatHours(content.hours)}</dd></div>
          <div><dt>承诺截止</dt><dd>{formatDateTime(content.dueAt)}</dd></div>
          <div><dt>记录的容量占用</dt><dd>{formatHours(content.capacityUsed)}</dd></div>
          <div><dt>记录的剩余容量</dt><dd>{formatHours(content.capacityRemaining)}{content.capacityKnown === false ? "（按默认工时估算）" : ""}</dd></div>
          {content.overCapacityHours ? <div><dt>超出容量</dt><dd className="text-[var(--semi-color-warning)]">{formatHours(content.overCapacityHours)}</dd></div> : null}
        </dl>
        <Divider style={{ margin: 0 }} />
        <div><span className="proposals-page__rationale-label">分配理由</span><p className="proposals-page__rationale">{content.rationale}</p></div>
        <details className="proposals-page__audit">
          <summary>查看校验快照与记录信息</summary>
          <div>
            <span>工作项版本快照：{content.issueVersion}</span>
            <span>容量版本快照：{content.capacityVersion ?? "无（按默认工时估算）"}</span>
            <span>提案版本：{proposal.version}</span>
            <span className="proposals-page__audit-hash">内容哈希：{proposal.contentHash}</span>
            <span className="proposals-page__audit-hash">创建于 {formatDateTime(proposal.createdAt)} · 过期于 {formatDateTime(proposal.expiresAt)}{proposal.runId ? " · 由 Agent 运行创建" : " · 手动创建"}</span>
          </div>
        </details>
        <ProposalActions proposal={proposal} project={project} />
      </div>
    </Card>
  );
}

const PROPOSALS_PER_PAGE = 10;
function proposalSearchText(proposal: ProposalView): string {
  return `${proposal.content.issueTitle} ${proposal.content.personName}`.toLowerCase();
}

/** Proposals open on the ones awaiting approval; history is a status away, searchable and paged. */
export function ProposalsPage() {
  const { project, projectId } = useWorkspace();
  // Null follows the default: pending ones when any wait for approval, otherwise everything.
  const [chosenStatus, setStatus] = useState<"all" | ProposalView["status"] | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const proposalsQuery = useQuery({
    queryKey: ["proposals", projectId],
    queryFn: () => api.proposals(projectId as string),
    enabled: Boolean(projectId),
  });

  if (!project || !projectId) {
    return null;
  }
  if (proposalsQuery.isPending) {
    return <LoadingPanel rows={4} />;
  }
  if (proposalsQuery.isError) {
    return <ErrorPanel error={proposalsQuery.error} onRetry={() => proposalsQuery.refetch()} />;
  }

  const proposals = [...proposalsQuery.data].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const status = chosenStatus ?? (proposals.some(proposal => proposal.status === "pending") ? "pending" : "all");
  const needle = query.trim().toLowerCase();
  const filtered = proposals.filter(proposal => (status === "all" || proposal.status === status)
    && (!needle || proposalSearchText(proposal).includes(needle)));
  const pageCount = Math.max(1, Math.ceil(filtered.length / PROPOSALS_PER_PAGE));
  const currentPage = Math.min(page, pageCount);
  const visible = filtered.slice((currentPage - 1) * PROPOSALS_PER_PAGE, currentPage * PROPOSALS_PER_PAGE);
  const counts = { all: proposals.length, pending: 0, applied: 0, rejected: 0 };
  for (const proposal of proposals) counts[proposal.status] += 1;

  return (
    <div className="page-layout proposals-page">
      <PageHeader actions={!project.archived ? <ManualProposalDialog project={project} /> : undefined} description="提案是严格安排工作项的不可变容量快照。批准前会重新校验容量和版本；简洁协作由项目管理者直接分派，任何 Agent 输出都不会自动分配。" title="排期提案" />
      <nav aria-label="审核分类" className="proposals-page__review-nav">
        <Link to={projectHref("/review", projectId)}>工作项验收</Link>
        <span aria-current="page">分配提案</span>
      </nav>
      {proposals.length === 0 ? <EmptyPanel action={!project.archived ? <ManualProposalDialog project={project} /> : undefined} description="没有待审批或历史提案。只有固定为严格安排的工作项可先补齐估算和验收标准，再选择成员和容量周；简洁协作不创建容量提案。" title="还没有提案" /> : <>
        <div className="proposals-page__toolbar">
          <RadioGroup aria-label="提案状态" onChange={event => { setStatus(event.target.value as typeof status); setPage(1); }} type="button" value={status}>
            <Radio value="pending">待审批 {counts.pending}</Radio>
            <Radio value="applied">已应用 {counts.applied}</Radio>
            <Radio value="rejected">已拒绝 {counts.rejected}</Radio>
            <Radio value="all">全部 {counts.all}</Radio>
          </RadioGroup>
          <Input aria-label="搜索提案" className="proposals-page__search" onChange={value => { setQuery(value); setPage(1); }} placeholder="搜索工作项或成员" prefix={<IconSearch />} showClear value={query} />
        </div>
        {visible.length === 0 ? <p className="proposals-page__none">没有符合条件的提案。</p> : <div className="proposals-page__list">{visible.map((proposal) => <ProposalCard key={proposal.id} project={project} proposal={proposal} />)}</div>}
        {filtered.length > PROPOSALS_PER_PAGE ? <Pagination className="proposals-page__pagination" currentPage={currentPage} onPageChange={setPage} pageSize={PROPOSALS_PER_PAGE} showTotal total={filtered.length} /> : null}
      </>}
    </div>
  );
}
