import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Modal, Table, Tag, Toast } from "@douyinfe/semi-ui";

import { issuePriorityLabels, type IssuePriority } from "@yfp/contracts";

import { api, type IssueImportResult } from "@/lib/api";
import { modalBodyStyle } from "@/lib/form";

const template = "﻿编号,父项编号,标题,描述,验收标准,类型,优先级,标签,估算工时,目标日期,模块,里程碑\r\nA-1,,示例：支付对账,,,需求,高,支付、后端,8,2026-12-01,,\r\n,A-1,示例：对账接口,,,任务,中,后端,4,,,\r\n";

/** Import work items from a CSV with the export's columns: preview every row first, then create them all at once. */
export function IssueImportDialog({ csrfToken, disabled, projectId }: { csrfToken: string; disabled?: boolean; projectId: string }) {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<{ name: string; csv: string } | null>(null);
  const [preview, setPreview] = useState<IssueImportResult | null>(null);
  const run = useMutation({
    mutationFn: ({ csv, dryRun }: { csv: string; dryRun: boolean }) => api.importIssues(projectId, csrfToken, { csv, dryRun }),
    onSuccess: (result, { dryRun }) => {
      setPreview(result);
      if (!dryRun && result.created > 0) {
        void queryClient.invalidateQueries({ predicate: query => ["work", "work-context"].includes(String(query.queryKey[0])) });
        Toast.success(`已导入 ${result.created} 个工作项`);
        setOpen(false);
      }
    },
    onError: (failure) => Toast.error(failure instanceof Error ? failure.message : "导入失败"),
  });
  const choose = async (chosen: File | undefined) => {
    if (!chosen) return;
    const csv = await chosen.text();
    setFile({ name: chosen.name, csv });
    run.mutate({ csv, dryRun: true });
  };
  const templateHref = `data:text/csv;charset=utf-8,${encodeURIComponent(template)}`;
  return <>
    <Button disabled={disabled} onClick={() => { setFile(null); setPreview(null); setOpen(true); }} theme="outline" type="tertiary">导入 CSV</Button>
    <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={() => setOpen(false)} title="导入工作项" visible={open} width="min(860px, calc(100vw - 32px))">
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          第一行为表头，至少包含“标题”；可选列：描述、验收标准、类型（需求/缺陷）、优先级（高/中/低）、标签（用顿号分隔）、估算工时、目标日期（YYYY-MM-DD）、模块、里程碑（须已存在）、父项编号。父项编号可以写本文件中另一行的“编号”，也可以写项目里已有工作项的编号；父子最多 3 层。导出的文件可直接导入，父子关系照原样建立，状态等列会被忽略。一次最多 500 行，任一行有误则不导入。
          {" "}<a download="工作项导入模板.csv" href={templateHref}>下载模板</a>
        </p>
        <input accept=".csv,text/csv" className="hidden" onChange={(event) => { void choose(event.target.files?.[0]); event.target.value = ""; }} ref={input} type="file" />
        <div className="flex items-center gap-2">
          <Button loading={run.isPending && run.variables?.dryRun} onClick={() => input.current?.click()}>选择文件</Button>
          {file ? <span className="text-sm">{file.name}</span> : null}
        </div>
        {preview ? <>
          {preview.invalid > 0
            ? <Banner bordered closeIcon={null} description={`${preview.invalid} 行有误，请修改文件后重新选择。`} fullMode={false} type="danger" />
            : <Banner bordered closeIcon={null} description={`共 ${preview.valid} 行，校验通过。${preview.ignoredColumns.length ? `已忽略列：${preview.ignoredColumns.join("、")}。` : ""}`} fullMode={false} type="success" />}
          <Table scroll={{ x: 720 }}
            columns={[
              { dataIndex: "line", title: "行", width: 56 },
              { dataIndex: "title", title: "标题" },
              { dataIndex: "kind", render: (value: string) => value === "issue" ? "缺陷" : "需求", title: "类型", width: 64 },
              { dataIndex: "priority", render: (value: IssuePriority) => issuePriorityLabels[value], title: "优先级", width: 64 },
              { dataIndex: "moduleName", render: (value: string | null) => value ?? "", title: "模块", width: 100 },
              { dataIndex: "parentKey", render: (value: string | null) => value ?? "", title: "父项", width: 90 },
              { dataIndex: "errors", render: (errors: string[]) => errors.length ? <span className="text-xs text-[var(--semi-color-danger)]">{errors.join("；")}</span> : <Tag color="green" size="small">可导入</Tag>, title: "校验" },
            ]}
            dataSource={preview.rows}
            pagination={{ pageSize: 10 }}
            rowKey="line"
            size="small"
          />
        </> : null}
        <div className="flex justify-end gap-2">
          <Button onClick={() => setOpen(false)} theme="borderless">取消</Button>
          <Button disabled={!file || !preview || preview.invalid > 0 || preview.valid === 0} loading={run.isPending && run.variables?.dryRun === false} onClick={() => file && run.mutate({ csv: file.csv, dryRun: false })} theme="solid">
            导入 {preview && preview.invalid === 0 ? preview.valid : ""} 项
          </Button>
        </div>
      </div>
    </Modal>
  </>;
}
