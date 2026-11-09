import { useQuery } from '@tanstack/react-query';
import { IconDownload, IconExcel, IconFile, IconWord } from '@douyinfe/semi-icons';
import type { AgentFileView } from '@yfp/contracts';
import { assistantApi } from '@/lib/assistant-api';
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
  if (!query.data || query.data.length === 0) return null;
  return <ul aria-label="生成的文件" className="agent-run-files">
    {query.data.map(file => <li key={file.id}>
      <a download={file.name} href={assistantApi.fileUrl(file)}>
        <FileIcon file={file} />
        <span className="agent-run-files__text">
          <span className="agent-run-files__name" title={file.name}>{file.name}</span>
          <small>{formatSize(file.size)} · 仅你可下载，保留 30 天</small>
        </span>
        <IconDownload className="agent-run-files__download" />
      </a>
    </li>)}
  </ul>;
}
