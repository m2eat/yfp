import { useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Button, DatePicker, Input, Select, Table, Tag } from "@douyinfe/semi-ui";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { api, type AuditEntryView } from "@/lib/api";
import { auditActionLabel, auditDetailNote } from "@/lib/audit-labels";
import { formatDateTime } from "@/lib/format";
import { viaLabel } from "@/lib/via-label";

const AUDIT_BATCH = 100;

function AuditVia({ row }: { row: AuditEntryView }) {
  return row.source === "command" ? <Tag color={row.via === "agent" ? "violet" : row.via === "automation" ? "cyan" : row.via === "mcp" ? "purple" : "blue"} size="small">{viaLabel(row.via ?? "ui", row.client)}</Tag> : <Tag size="small">管理</Tag>;
}

function AuditOperation({ row }: { row: AuditEntryView }) {
  const note = row.source === "audit" ? auditDetailNote(row.action, row.details) : null;
  return <div className="audit-entry">
    <span>{row.source === "audit" ? auditActionLabel(row.action) : row.summary}</span>
    {note ? <small className={`audit-entry__note${note.warning ? " is-warning" : ""}`}>{note.text}</small> : null}
    <code>{row.action}</code>
  </div>;
}

/** Who did what: the audit log and executed commands (including Agent actions), newest first. */
export function AuditSettings() {
  const { session } = useWorkspace();
  const [keyword, setKeyword] = useState("");
  const [personQuery, setPersonQuery] = useState("");
  const [personId, setPersonId] = useState<string | null>(null);
  const [range, setRange] = useState<[Date, Date] | null>(null);
  const [mobileShown, setMobileShown] = useState(20);
  const [filters, setFilters] = useState<{ keyword: string; personId: string | null; range: [Date, Date] | null }>({ keyword: "", personId: null, range: null });
  const people = useQuery({ queryKey: ["adminPeopleAudit", personQuery], queryFn: () => api.adminPeople(1, personQuery), enabled: session.isAdmin });
  const entries = useInfiniteQuery({
    queryKey: ["audit", filters],
    initialPageParam: null as { beforeAt: string; beforeId: string } | null,
    queryFn: ({ pageParam }) => api.audit({
      ...(filters.keyword ? { keyword: filters.keyword } : {}),
      ...(filters.personId ? { personId: filters.personId } : {}),
      ...(filters.range ? { from: filters.range[0].toISOString(), to: new Date(filters.range[1].getTime() + 86_399_000).toISOString() } : {}),
      ...(pageParam ?? {}),
      limit: AUDIT_BATCH,
    }),
    // A short batch means the log ran out; otherwise the next batch continues after the oldest entry shown.
    getNextPageParam: (last) => last.length < AUDIT_BATCH ? null : { beforeAt: last.at(-1)!.at, beforeId: last.at(-1)!.id },
  });
  const rows = entries.data?.pages.flat() ?? [];
  if (!session.capabilities.includes("audit.read")) return <ErrorPanel error={new Error("需要“查看审计记录”能力")} title="无权查看审计记录" />;
  return <section aria-labelledby="audit-title" className="administration-surface">
    <header className="administration-surface__header">
      <div className="administration-surface__heading">
        <h2 id="audit-title">检索记录</h2>
        <p>检索组织内的管理操作与业务命令；经由 Agent 执行的操作会标注 Agent 及其运行。按时间从新到旧，每次加载 {AUDIT_BATCH} 条，可继续加载更早的记录。</p>
      </div>
    </header>
    <div className="audit-filters">
      <Select filter onChange={(value) => setPersonId(typeof value === "string" ? value : null)} onSearch={setPersonQuery} optionList={(people.data?.items ?? []).map((person) => ({ value: person.id, label: person.name }))} placeholder="人员" showClear style={{ width: 160 }} value={personId ?? undefined} />
      <Input onChange={setKeyword} placeholder="操作关键字，如 issue、position" showClear style={{ width: 220 }} value={keyword} />
      <DatePicker onChange={(value) => setRange(Array.isArray(value) && value.length === 2 ? [new Date(value[0] as Date), new Date(value[1] as Date)] : null)} type="dateRange" />
      <Button onClick={() => { setFilters({ keyword: keyword.trim(), personId, range }); setMobileShown(20); }} theme="solid">查询</Button>
    </div>
    {entries.isPending ? <LoadingPanel rows={4} /> : entries.isError ? <ErrorPanel error={entries.error} onRetry={() => entries.refetch()} title="无法检索审计记录" /> : <><div className="hidden md:block"><Table scroll={{ x: 720 }}
      columns={[
        { dataIndex: "at", render: (value: string) => formatDateTime(value), title: "时间", width: 160 },
        { dataIndex: "actorName", title: "人员", width: 110 },
        { dataIndex: "source", render: (_value: string, row: AuditEntryView) => <AuditVia row={row} />, title: "经由", width: 140 },
        { dataIndex: "summary", render: (_value: string, row: AuditEntryView) => <AuditOperation row={row} />, title: "操作" },
      ]}
      dataSource={rows}
      pagination={{ pageSize: 20 }}
      rowKey="id"
      size="small"
    /></div>
    <ul className="audit-cards md:hidden">{rows.slice(0, mobileShown).map(row => <li key={row.id}>
      <AuditOperation row={row} />
      <p className="audit-cards__meta"><span>{formatDateTime(row.at)}</span><span>{row.actorName}</span><AuditVia row={row} /></p>
    </li>)}</ul>
    {rows.length === 0 ? <p className="audit-more">没有符合条件的记录。</p> : <div className="audit-more">
      <span>已加载 {rows.length} 条{entries.hasNextPage ? "" : "，已到最早的记录"}</span>
      {mobileShown < rows.length ? <Button className="md:hidden" onClick={() => setMobileShown(count => count + 20)} size="small" theme="borderless">显示更多</Button> : null}
      {entries.hasNextPage ? <Button loading={entries.isFetchingNextPage} onClick={() => void entries.fetchNextPage()} size="small">加载更早的记录</Button> : null}
    </div>}
    </>}
  </section>;
}
