import { createRequire } from 'node:module';
import { inflateRawSync } from 'node:zlib';
import type { TextItem } from 'pdfjs-dist/types/src/display/api.js';
import { DomainError } from './errors.js';

/**
 * Plain-text extraction from Office Open XML (.docx/.xlsx/.pptx), PDF and text files, so a model can
 * read them. Only the ZIP features Office writers produce are supported; archives that would expand
 * past the limits are rejected rather than partially read. PDFs are read with pdf.js, scripting off.
 */

export type ExtractedDocumentKind = 'docx' | 'xlsx' | 'pptx' | 'pdf' | 'text';

export type ExtractedDocument = {
  kind: ExtractedDocumentKind;
  text: string;
  truncated: boolean;
};

const MEBIBYTE = 1024 * 1024;
const MAX_ENTRIES = 5_000;
const MAX_ENTRY_BYTES = 32 * MEBIBYTE;
const MAX_TOTAL_INFLATED_BYTES = 96 * MEBIBYTE;
const MAX_PDF_PAGES = 300;
export const MAX_EXTRACTED_CHARACTERS = 40_000;

const textExtensions = ['.txt', '.md', '.csv', '.tsv', '.json', '.log'];
const officeExtensions: Record<string, ExtractedDocumentKind> = { '.docx': 'docx', '.xlsx': 'xlsx', '.pptx': 'pptx', '.pdf': 'pdf' };
export const extractableDocumentExtensions = [...Object.keys(officeExtensions), ...textExtensions];

function extensionOf(name: string): string {
  const index = name.lastIndexOf('.');
  return index < 0 ? '' : name.slice(index).toLowerCase();
}

export function extractableDocumentKind(name: string): ExtractedDocumentKind | null {
  const extension = extensionOf(name);
  return officeExtensions[extension] ?? (textExtensions.includes(extension) ? 'text' : null);
}

function unreadable(message = '文件内容无法读取，请确认是未加密的 Office 文档'): DomainError {
  return new DomainError(400, 'DOCUMENT_UNREADABLE', message);
}

/** Entries of a ZIP archive by name, inflated on demand within a shared budget. */
class ZipArchive {
  private readonly entries = new Map<string, { method: number; compressedSize: number; size: number; localOffset: number }>();
  private inflated = 0;

  constructor(private readonly bytes: Buffer) {
    const searchFrom = Math.max(0, bytes.length - 22 - 0xffff);
    let end = -1;
    for (let offset = bytes.length - 22; offset >= searchFrom; offset -= 1) {
      if (bytes.readUInt32LE(offset) === 0x06054b50) { end = offset; break; }
    }
    if (end < 0) throw unreadable();
    const count = bytes.readUInt16LE(end + 10);
    let offset = bytes.readUInt32LE(end + 16);
    if (count === 0xffff || offset === 0xffffffff) throw unreadable('暂不支持超大（ZIP64）文档');
    if (count > MAX_ENTRIES) throw unreadable('文档内部文件过多');
    for (let index = 0; index < count; index += 1) {
      if (offset + 46 > bytes.length || bytes.readUInt32LE(offset) !== 0x02014b50) throw unreadable();
      const flags = bytes.readUInt16LE(offset + 8);
      const nameLength = bytes.readUInt16LE(offset + 28);
      const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
      if (flags & 0x1) throw unreadable('文档已加密，无法读取');
      this.entries.set(name, {
        method: bytes.readUInt16LE(offset + 10),
        compressedSize: bytes.readUInt32LE(offset + 20),
        size: bytes.readUInt32LE(offset + 24),
        localOffset: bytes.readUInt32LE(offset + 42),
      });
      offset += 46 + nameLength + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
    }
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  read(name: string): string | null {
    const entry = this.entries.get(name);
    if (!entry) return null;
    const local = entry.localOffset;
    if (local + 30 > this.bytes.length || this.bytes.readUInt32LE(local) !== 0x04034b50) throw unreadable();
    const start = local + 30 + this.bytes.readUInt16LE(local + 26) + this.bytes.readUInt16LE(local + 28);
    const data = this.bytes.subarray(start, start + entry.compressedSize);
    if (data.length !== entry.compressedSize) throw unreadable();
    const budget = Math.min(MAX_ENTRY_BYTES, MAX_TOTAL_INFLATED_BYTES - this.inflated);
    if (entry.size > budget) throw unreadable('文档展开后过大，无法读取');
    let content: Buffer;
    try {
      if (entry.method === 0) content = data;
      else if (entry.method === 8) content = inflateRawSync(data, { maxOutputLength: budget });
      else throw unreadable();
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw unreadable('文档展开后过大或已损坏，无法读取');
    }
    this.inflated += content.length;
    return content.toString('utf8');
  }
}

function decodeXml(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
    if (lower === 'amp') return '&';
    if (lower === 'quot') return '"';
    if (lower === 'apos') return "'";
    const code = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
    return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}

const tokenPattern = /<(\/?)([A-Za-z_][\w.-]*:)?([\w.-]+)([^>]*?)(\/?)>|([^<]+)/g;

type XmlToken = { close: boolean; selfClosing: boolean; name: string; attributes: string } | { text: string };

function* xmlTokens(xml: string): Generator<XmlToken> {
  for (const match of xml.matchAll(tokenPattern)) {
    if (match[6] !== undefined) yield { text: match[6] };
    else yield { close: match[1] === '/', selfClosing: match[5] === '/', name: match[3]!, attributes: match[4] ?? '' };
  }
}

function attribute(attributes: string, name: string): string | null {
  const match = new RegExp(`(?:^|\\s)(?:[\\w.-]+:)?${name}="([^"]*)"`).exec(attributes);
  return match ? decodeXml(match[1]!) : null;
}

function tidy(text: string): string {
  return text.split('\n').map(line => line.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Paragraphs as lines, headings as `#`, list items as `-`, table rows as `| a | b |`. */
function docxText(archive: ZipArchive): string {
  const xml = archive.read('word/document.xml');
  if (xml === null) throw unreadable('不是有效的 Word 文档');
  const lines: string[] = [];
  let paragraph = '';
  let prefix = '';
  let inText = false;
  let cells: string[] | null = null;
  let cell: string[] = [];
  for (const token of xmlTokens(xml)) {
    if ('text' in token) {
      if (inText) paragraph += decodeXml(token.text);
      continue;
    }
    if (token.name === 't') inText = !token.close && !token.selfClosing;
    else if (token.name === 'tab' && !token.close) paragraph += '\t';
    else if ((token.name === 'br' || token.name === 'cr') && !token.close) paragraph += '\n';
    else if (token.name === 'pStyle' && !token.close) {
      const level = /^(?:heading|标题)\s*(\d)$/i.exec(attribute(token.attributes, 'val') ?? '')?.[1];
      if (level) prefix = `${'#'.repeat(Math.min(Number(level), 6))} `;
    } else if (token.name === 'numPr' && !token.close && !prefix) prefix = '- ';
    else if (token.name === 'p' && token.close) {
      const line = paragraph.trim() ? `${prefix}${paragraph.trim()}` : '';
      if (cells) { if (line) cell.push(line); } else lines.push(line);
      paragraph = '';
      prefix = '';
    } else if (token.name === 'tr' && !token.close) cells = [];
    else if (token.name === 'tc' && token.close && cells) { cells.push(cell.join(' ').replace(/\|/g, '\\|')); cell = []; }
    else if (token.name === 'tr' && token.close && cells) { lines.push(`| ${cells.join(' | ')} |`); cells = null; }
    else if (token.name === 'tbl' && token.close) lines.push('');
  }
  return tidy(lines.join('\n'));
}

function slideNumber(name: string): number {
  return Number(/(\d+)\.xml$/.exec(name)?.[1] ?? 0);
}

function pptxText(archive: ZipArchive): string {
  const slides = archive.names().filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name)).sort((a, b) => slideNumber(a) - slideNumber(b));
  if (slides.length === 0) throw unreadable('不是有效的 PowerPoint 文档');
  const sections: string[] = [];
  for (const [index, name] of slides.entries()) {
    const lines: string[] = [];
    let paragraph = '';
    let inText = false;
    for (const token of xmlTokens(archive.read(name) ?? '')) {
      if ('text' in token) { if (inText) paragraph += decodeXml(token.text); continue; }
      if (token.name === 't') inText = !token.close && !token.selfClosing;
      else if (token.name === 'br' && !token.close) paragraph += '\n';
      else if (token.name === 'p' && token.close) { if (paragraph.trim()) lines.push(paragraph.trim()); paragraph = ''; }
    }
    sections.push(`## 第 ${index + 1} 页\n${lines.join('\n')}`);
  }
  return tidy(sections.join('\n\n'));
}

function columnIndex(reference: string): number {
  const letters = /^[A-Z]+/i.exec(reference)?.[0].toUpperCase() ?? '';
  let index = 0;
  for (const letter of letters) index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
}

function stringRuns(xml: string): string[] {
  const values: string[] = [];
  let current: string | null = null;
  let inText = false;
  for (const token of xmlTokens(xml)) {
    if ('text' in token) { if (inText && current !== null) current += decodeXml(token.text); continue; }
    if (token.name === 'si') {
      if (!token.close) current = '';
      else { values.push(current ?? ''); current = null; }
    } else if (token.name === 't') inText = !token.close && !token.selfClosing;
  }
  return values;
}

/** Each sheet as a Markdown table, cells placed by their column reference. */
function xlsxText(archive: ZipArchive): string {
  const workbook = archive.read('xl/workbook.xml');
  if (workbook === null) throw unreadable('不是有效的 Excel 文档');
  const shared = stringRuns(archive.read('xl/sharedStrings.xml') ?? '');
  const targets = new Map<string, string>();
  for (const token of xmlTokens(archive.read('xl/_rels/workbook.xml.rels') ?? '')) {
    if ('text' in token || token.name !== 'Relationship' || token.close) continue;
    const id = attribute(token.attributes, 'Id');
    const target = attribute(token.attributes, 'Target');
    if (id && target) targets.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target}`);
  }
  const sections: string[] = [];
  for (const token of xmlTokens(workbook)) {
    if ('text' in token || token.name !== 'sheet' || token.close) continue;
    const sheetName = attribute(token.attributes, 'name') ?? '工作表';
    const path = targets.get(attribute(token.attributes, 'id') ?? '');
    const xml = path ? archive.read(path) : null;
    if (xml === null) continue;
    const rows: string[][] = [];
    let row: string[] | null = null;
    let cellColumn = 0;
    let cellType = '';
    let value = '';
    let inValue = false;
    for (const item of xmlTokens(xml)) {
      if ('text' in item) { if (inValue) value += decodeXml(item.text); continue; }
      if (item.name === 'row') {
        if (!item.close) row = [];
        if ((item.close || item.selfClosing) && row) { if (row.some(cell => cell)) rows.push(row); row = null; }
      } else if (item.name === 'c' && !item.close) {
        cellColumn = columnIndex(attribute(item.attributes, 'r') ?? '') ;
        if (cellColumn < 0) cellColumn = row?.length ?? 0;
        cellType = attribute(item.attributes, 't') ?? '';
        value = '';
      } else if ((item.name === 'v' || item.name === 't') && !item.selfClosing) inValue = !item.close;
      else if (item.name === 'c' && item.close && row) {
        const text = cellType === 's' ? shared[Number(value)] ?? '' : cellType === 'b' ? (value === '1' ? 'TRUE' : 'FALSE') : value;
        while (row.length < cellColumn) row.push('');
        row[cellColumn] = text.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
      }
    }
    if (rows.length === 0) { sections.push(`## 工作表：${sheetName}\n（空）`); continue; }
    const width = Math.max(...rows.map(cells => cells.length));
    const lines = rows.map(cells => `| ${Array.from({ length: width }, (_, index) => cells[index] ?? '').join(' | ')} |`);
    lines.splice(1, 0, `|${' --- |'.repeat(width)}`);
    sections.push(`## 工作表：${sheetName}\n${lines.join('\n')}`);
  }
  if (sections.length === 0) throw unreadable('Excel 文档中没有可读取的工作表');
  return sections.join('\n\n');
}

const require = createRequire(import.meta.url);
/** Character maps for CJK fonts and the 14 standard fonts, read from the installed package. */
const pdfjsRoot = require.resolve('pdfjs-dist/package.json').replace(/package\.json$/, '');

const cjk = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/;

/**
 * Rebuilds reading order from glyph positions: items are grouped into lines by baseline and sorted
 * left to right, since many PDFs draw text runs out of order. pdf.js's own whitespace items are
 * dropped and spacing comes from the gaps: a small gap separates Latin words, while CJK text only
 * gets a space across a wide gap such as between table columns.
 */
function pageText(items: TextItem[]): string {
  type Line = { y: number; height: number; items: TextItem[] };
  const lines: Line[] = [];
  for (const item of items) {
    if (!item.str.trim()) continue;
    const y = item.transform[5]!;
    const height = Math.abs(item.height) || Math.abs(item.transform[3]!) || 10;
    const line = lines.find(candidate => Math.abs(candidate.y - y) < Math.min(candidate.height, height) * 0.5);
    if (line) line.items.push(item);
    else lines.push({ y, height, items: [item] });
  }
  lines.sort((a, b) => b.y - a.y);
  return lines.map(line => {
    line.items.sort((a, b) => a.transform[4]! - b.transform[4]!);
    let text = '';
    let end = Number.NEGATIVE_INFINITY;
    for (const item of line.items) {
      const x = item.transform[4]!;
      const gap = x - end;
      const previous = text.at(-1) ?? '';
      const wide = cjk.test(previous) || cjk.test(item.str[0]!) ? 1 : 0.25;
      if (text && gap > line.height * wide && !/\s/.test(previous)) text += ' ';
      text += item.str;
      end = Math.max(end, x + item.width);
    }
    return text.trim();
  }).filter(Boolean).join('\n');
}

async function pdfText(bytes: Buffer, maxCharacters: number): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loading = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: `${pdfjsRoot}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${pdfjsRoot}standard_fonts/`,
    // Fonts are only measured, never rendered or loaded from the system.
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    verbosity: 0,
  });
  let document;
  try {
    document = await loading.promise;
  } catch (error) {
    await loading.destroy().catch(() => undefined);
    throw unreadable(error instanceof Error && error.name === 'PasswordException' ? 'PDF 已加密，无法读取' : '文件不是有效的 PDF，或已损坏');
  }
  try {
    const sections: string[] = [];
    let length = 0;
    const pages = Math.min(document.numPages, MAX_PDF_PAGES);
    for (let number = 1; number <= pages && length <= maxCharacters; number += 1) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      const text = pageText(content.items.filter((item): item is TextItem => 'str' in item));
      page.cleanup();
      const section = `## 第 ${number} 页\n${text}`;
      sections.push(section);
      length += section.length + 2;
    }
    const joined = sections.join('\n\n');
    if (!sections.some(section => section.replace(/^## 第 \d+ 页\n/, '').trim())) {
      throw new DomainError(400, 'DOCUMENT_NO_TEXT', 'PDF 中没有可提取的文字（可能是扫描件或图片），暂不支持识别图片中的文字');
    }
    return document.numPages > pages ? `${joined}\n\n（共 ${document.numPages} 页，只读取了前 ${pages} 页）` : joined;
  } finally {
    await loading.destroy();
  }
}

function plainText(bytes: Buffer): string {
  const sample = bytes.subarray(0, 4096);
  if (sample.includes(0)) throw unreadable('文件不是文本格式');
  return new TextDecoder('utf-8').decode(bytes).replace(/^﻿/, '').replace(/\r\n/g, '\n');
}

export async function extractDocumentText(name: string, bytes: Buffer, maxCharacters = MAX_EXTRACTED_CHARACTERS): Promise<ExtractedDocument> {
  const kind = extractableDocumentKind(name);
  if (!kind) throw new DomainError(400, 'DOCUMENT_TYPE_UNSUPPORTED', '仅支持 Word、Excel、PowerPoint（.docx/.xlsx/.pptx）、PDF 和文本文件');
  let text: string;
  if (kind === 'text') text = plainText(bytes);
  else if (kind === 'pdf') {
    if (bytes.subarray(0, 1024).indexOf('%PDF-') < 0) throw unreadable('文件不是有效的 PDF，或已损坏');
    text = await pdfText(bytes, maxCharacters);
  } else {
    if (bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50) throw unreadable();
    const archive = new ZipArchive(bytes);
    text = kind === 'docx' ? docxText(archive) : kind === 'xlsx' ? xlsxText(archive) : pptxText(archive);
  }
  const truncated = text.length > maxCharacters;
  return { kind, text: truncated ? text.slice(0, maxCharacters) : text, truncated };
}
