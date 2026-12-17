import { useEffect, useRef, useState } from 'react';
import { Banner, Spin } from '@douyinfe/semi-ui';
import type { OfficeKind, OfficeRendering } from './office-renderers';
import './office-preview.css';

export type { OfficeKind } from './office-renderers';

const officeExtensions: Record<string, OfficeKind> = { '.docx': 'docx', '.xlsx': 'xlsx', '.pptx': 'pptx' };

/** The Office kind a file name claims; only for files not yet checked by the server, such as a draft's own upload. */
export function officeKindOfName(name: string): OfficeKind | null {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? null : officeExtensions[name.slice(dot).toLowerCase()] ?? null;
}

export function isOfficeKind(value: string | null | undefined): value is OfficeKind {
  return value === 'docx' || value === 'xlsx' || value === 'pptx';
}

type State = { status: 'loading' } | { status: 'ready' } | { status: 'failed'; message: string };

/**
 * A Word, Excel or PowerPoint file drawn in the page from its bytes, read-only. The renderer for the kind loads only
 * when a file of that kind is opened. Layout is close to Office, not identical; the download stays the faithful copy.
 */
export function OfficePreview({ kind, source }: { kind: OfficeKind; source: string | Blob }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const abort = new AbortController();
    let rendering: OfficeRendering | null = null;
    setState({ status: 'loading' });
    void (async () => {
      try {
        const [bytes, renderers] = await Promise.all([readBytes(source, abort.signal), import('./office-renderers')]);
        if (abort.signal.aborted) return;
        rendering = await renderers.renderOffice(kind, bytes, container);
        if (abort.signal.aborted) {
          rendering.destroy();
          return;
        }
        setState({ status: 'ready' });
      } catch (error) {
        if (abort.signal.aborted) return;
        setState({ status: 'failed', message: error instanceof PreviewFetchError ? error.message : '文件内容无法解析，可能已损坏或使用了不支持的格式。' });
      }
    })();
    return () => {
      abort.abort();
      rendering?.destroy();
      container.replaceChildren();
    };
  }, [kind, source]);

  return <div className={`office-preview is-${kind}`}>
    {state.status === 'loading' ? <div className="office-preview__status"><Spin tip="正在打开文件…" /></div> : null}
    {state.status === 'failed' ? <Banner className="office-preview__error" closeIcon={null} description={`${state.message}请下载后用 Office 打开。`} title="无法预览" type="warning" /> : null}
    <div aria-busy={state.status === 'loading'} className="office-preview__canvas" hidden={state.status === 'failed'} ref={containerRef} />
  </div>;
}

class PreviewFetchError extends Error {}

async function readBytes(source: string | Blob, signal: AbortSignal): Promise<ArrayBuffer> {
  if (typeof source !== 'string') return source.arrayBuffer();
  const response = await fetch(source, { credentials: 'same-origin', signal });
  if (!response.ok) throw new PreviewFetchError(response.status === 404 ? '文件当前不可用。' : `文件读取失败（${response.status}）。`);
  return response.arrayBuffer();
}
