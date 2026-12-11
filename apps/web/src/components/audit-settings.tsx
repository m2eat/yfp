import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, DatePicker, Input, Select, Table, Tag } from "@douyinfe/semi-ui";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { api, type AuditEntryView } from "@/lib/api";
import { auditActionLabel, auditDetailNote } from "@/lib/audit-labels";
import { formatDateTime } from "@/lib/format";
import { viaLabel } from "@/lib/via-label";

/** Who did what: the audit log and executed commands (including Agent actions), newest first. */
export function AuditSettings() {
  const { session } = useWorkspace();
  const [keyword, setKeyword] = useState("");
  const [personQuery, setPersonQuery] = useState("");
  const [personId, setPersonId] = useState<string | null>(null);
  const [range, setRange] = useState<[Date, Date] | null>(null);
  const [filters, setFilters] = useState<{ keyword: string; personId: string | null; range: [Date, Date] | null }>({ keyword: "", personId: null, range: null });
  const people = useQuery({ queryKey: ["adminPeopleAudit", personQuery], queryFn: () => api.adminPeople(1, personQuery), enabled: session.isAdmin });
  const entries = useQuery({
    queryKey: ["audit", filters],
    queryFn: () => api.audit({
      ...(filters.keyword ? { keyword: filters.keyword } : {}),
      ...(filters.personId ? { personId: filters.personId } : {}),
      ...(filters.range ? { from: filters.range[0].toISOString(), to: new Date(filters.range[1].getTime() + 86_399_000).toISOString() } : {}),
      limit: 200,
    }),
  });
  if (!session.capabilities.includes("audit.read")) return <ErrorPanel error={new Error("需要“查看审计记录”能力")} title="无权查看审计记录" />;
  return <section aria-labelledby="audit-title" className="administration-surface">
    <header className="administration-surface__header">
      <div className="administration-surface__heading">
        <h2 id="audit-title">检索记录</h2>
        <p>检索组织内的管理操作与业务命令；经由 Agent 执行的操作会标注 Agent 及其运行。最多显示最近 200 条匹配记录。</p>
      </div>
    </header>
    <div className="audit-filters">
      <Select filter onChange={(value) => setPersonId(typeof value === "string" ? value : null)} onSearch={setPersonQuery} optionList={(people.data?.items ?? []).map((person) => ({ value: person.id, label: person.name }))} placeholder="人员" showClear style={{ width: 160 }} value={personId ?? undefined} />
      <Input onChange={setKeyword} placeholder="操作关键字，如 issue、position" showClear style={{ width: 220 }} value={keyword} />
      <DatePicker onChange={(value) => setRange(Array.isArray(value) && value.length === 2 ? [new Date(value[0] as Date), new Date(value[1] as Date)] : null)} type="dateRange" />
      <Button onClick={() => setFilters({ keyword: keyword.trim(), personId, range })} theme="solid">查询</Button>
    </div>
    {entries.isPending ? <LoadingPanel rows={4} /> : entries.isError ? <ErrorPanel error={entries.error} onRetry={() => entries.refetch()} title="无法检索审计记录" /> : <Table
      columns={[
        { dataIndex: "at", render: (value: string) => formatDateTime(value), title: "时间", width: 160 },
        { dataIndex: "actorName", title: "人员", width: 110 },
        { dataIndex: "source", render: (_value: string, row: AuditEntryView) => row.source === "command" ? <Tag color={row.via === "agent" ? "violet" : row.via === "automation" ? "cyan" : row.via === "mcp" ? "purple" : "blue"} size="small">{viaLabel(row.via ?? "ui", row.client)}</Tag> : <Tag size="small">管理</Tag>, title: "经由", width: 140 },
        { dataIndex: "summary", render: (value: string, row: AuditEntryView) => {
          const note = row.source === "audit" ? auditDetailNote(row.action, row.details) : null;
          return <div className="audit-entry">
            <span>{row.source === "audit" ? auditActionLabel(row.action) : value}</span>
            {note ? <small className={`audit-entry__note${note.warning ? " is-warning" : ""}`}>{note.text}</small> : null}
            <code>{row.action}</code>
          </div>;
        }, title: "操作" },
      ]}
      dataSource={entries.data}
      pagination={{ pageSize: 20 }}
      rowKey="id"
      size="small"
    />}
  </section>;
}
