import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { IconDownload, IconExcel, IconFile, IconWord } from '@douyinfe/semi-icons';
import { Modal } from '@douyinfe/semi-ui';
import type { AgentFileView } from '@yfp/contracts';
import { assistantApi } from '@/lib/assistant-api';
import { modalBodyStyle } from '@/lib/form';
import { OfficePreview, officeKindOfName } from '@/components/office-preview';
import './run-files.css';

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function FileIcon({ file }: { file: AgentFileView }) {
  if (file.name.endsWith('.docx')) return <IconWord className="agent-run-files__icon is-word" size="extra-large" />;
  if (file.name.endsWith('.xlsx')) return <IconExcel className="agent-run-files__icon is-excel" size="extra-large" />;
  if (file.name.endsWith('.pptx')) return <IconFile className="agent-run-files__icon is-ppt" size="extra-large" />;
  return <IconFile className="agent-run-files__icon" size="extra-large" />;
}

/** Under an answer: the Word, Excel and PowerPoint files the run generated, private to the person who asked. */
export function RunFiles({ runId }: { runId: string }) {
  const query = useQuery({ queryKey: ['assistant', 'run-files', runId], queryFn: () => assistantApi.runFiles(runId) });
  const [previewing, setPreviewing] = useState<AgentFileView | null>(null);
  if (!query.data || query.data.length === 0) return null;
  // The run wrote these files itself, so the name's extension is the file's kind.
  const previewKind = previewing ? officeKindOfName(previewing.name) : null;
  return <>
    <ul aria-label="生成的文件" className="agent-run-files">
      {query.data.map(file => {
        const text = <>
          <FileIcon file={file} />
          <span className="agent-run-files__text">
            <span className="agent-run-files__name" title={file.name}>{file.name}</span>
            <small>{formatSize(file.size)} · 仅你可下载，保留 30 天</small>
          </span>
        </>;
        return <li key={file.id}>
          {officeKindOfName(file.name)
            ? <button aria-label={`预览 ${file.name}`} className="agent-run-files__open" onClick={() => setPreviewing(file)} type="button">{text}</button>
            : <span className="agent-run-files__open">{text}</span>}
          <a aria-label={`下载 ${file.name}`} className="agent-run-files__download" download={file.name} href={assistantApi.fileUrl(file)} title="下载">
            <IconDownload />
          </a>
        </li>;
      })}
    </ul>
    <Modal bodyStyle={modalBodyStyle} footer={previewing ? <a className="agent-run-files__modal-download" download={previewing.name} href={assistantApi.fileUrl(previewing)}>下载文件</a> : null}
      onCancel={() => setPreviewing(null)} title={previewing?.name ?? '文件预览'} visible={Boolean(previewing)} width="min(1100px, calc(100vw - 32px))">
      {previewing && previewKind ? <OfficePreview kind={previewKind} source={assistantApi.fileUrl(previewing)} /> : null}
    </Modal>
  </>;
}
