// pptx-preview ships declarations under dist/ without pointing package.json at them.
declare module 'pptx-preview' {
  export type PptxPreviewOptions = { width?: number; height?: number; mode?: 'list' | 'slide'; renderer?: string };
  export type PptxPreviewer = { preview(file: ArrayBuffer): Promise<unknown>; destroy(): void };
  export function init(dom: HTMLElement, options: PptxPreviewOptions): PptxPreviewer;
}

declare module '@js-preview/excel/lib/index.css';
