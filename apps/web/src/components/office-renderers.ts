/**
 * The Office renderers behind OfficePreview, split out so the page loads them only when a file is opened. Each library
 * is loaded for its own kind alone; PowerPoint in particular brings its chart engine.
 */

export type OfficeKind = 'docx' | 'xlsx' | 'pptx';
export type OfficeRendering = { destroy(): void };

export function renderOffice(kind: OfficeKind, bytes: ArrayBuffer, container: HTMLElement): Promise<OfficeRendering> {
  if (kind === 'docx') return renderDocx(bytes, container);
  if (kind === 'xlsx') return renderXlsx(bytes, container);
  return renderPptx(bytes, container);
}

/** Word pages are drawn in a shadow root, so the document's own styles neither reach the app nor take its styles. */
async function renderDocx(bytes: ArrayBuffer, container: HTMLElement): Promise<OfficeRendering> {
  const { renderAsync } = await import('docx-preview');
  const host = document.createElement('div');
  host.className = 'office-preview__docx-host';
  container.append(host);
  const root = host.attachShadow({ mode: 'open' });
  const frame = document.createElement('style');
  frame.textContent = docxFrameStyle;
  const styles = document.createElement('div');
  const body = document.createElement('div');
  root.append(frame, styles, body);
  await renderAsync(bytes, body, styles, {
    className: 'docx',
    inWrapper: true,
    breakPages: true,
    // Embedded fonts would load from blob: URLs, which the page's font policy refuses; the system's CJK fonts stand in.
    ignoreFonts: true,
    renderHeaders: true,
    renderFooters: true,
    renderFootnotes: true,
    renderEndnotes: true,
    renderComments: false,
    renderChanges: false,
    useBase64URL: false,
  });
  neutraliseLinks(root);
  const fit = () => fitPagesToWidth(host, root, container);
  fit();
  const resizes = new ResizeObserver(fit);
  resizes.observe(container);
  return { destroy: () => { resizes.disconnect(); host.remove(); } };
}

/** Pages keep their paper width; on a box narrower than a page, such as a phone, they are scaled down to fit. */
function fitPagesToWidth(host: HTMLElement, root: ShadowRoot, container: HTMLElement) {
  const page = root.querySelector<HTMLElement>('section.docx');
  if (!page) return;
  const pageWidth = page.offsetWidth + 2 * DOCX_GUTTER;
  const scale = Math.min(1, container.clientWidth / pageWidth);
  host.style.zoom = scale < 1 ? String(scale) : '';
}

/** Links in a document open in a new tab, and only for web and mail addresses; anything else stays plain text. */
function neutraliseLinks(root: ParentNode) {
  for (const link of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = link.getAttribute('href') ?? '';
    if (href.startsWith('#')) continue;
    let protocol = '';
    try {
      protocol = new URL(href, window.location.href).protocol;
    } catch {
      // An unparsable address is treated like any other unsafe one.
    }
    if (protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:') {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    } else {
      link.removeAttribute('href');
    }
  }
}

const DOCX_GUTTER = 16;
const docxFrameStyle = `
:host { display: block; }
:host .docx-wrapper { background: var(--semi-color-fill-0, #f4f5f5); padding: ${DOCX_GUTTER}px; align-items: safe center; }
:host .docx-wrapper > section.docx { box-shadow: 0 1px 4px rgb(0 0 0 / 12%); margin-bottom: 16px; }
.docx { font-family: "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif; }
`;

async function renderXlsx(bytes: ArrayBuffer, container: HTMLElement): Promise<OfficeRendering> {
  const [{ default: excel }] = await Promise.all([import('@js-preview/excel'), import('@js-preview/excel/lib/index.css')]);
  const viewer = excel.init(container, { showContextmenu: false, minColLength: 10, minRowLength: 30 });
  try {
    await viewer.preview(bytes);
  } catch (error) {
    viewer.destroy();
    throw error;
  }
  return { destroy: () => viewer.destroy() };
}

const PPTX_GUTTER = 16;

async function renderPptx(bytes: ArrayBuffer, container: HTMLElement): Promise<OfficeRendering> {
  const { init } = await import('pptx-preview');
  // Slides are drawn at this width; the viewer's own box is unfolded in CSS so the preview box does the scrolling.
  const width = Math.max(240, Math.floor(container.clientWidth) - 2 * PPTX_GUTTER);
  const viewer = init(container, { width, height: Math.round(width * 9 / 16), mode: 'list' });
  try {
    await viewer.preview(bytes);
  } catch (error) {
    viewer.destroy();
    throw error;
  }
  return { destroy: () => viewer.destroy() };
}
