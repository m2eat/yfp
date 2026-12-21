import { crc32, deflateRawSync } from 'node:zlib';
import { DomainError } from './errors.js';

/**
 * Minimal Office Open XML writers for files the Agent hands to a person: Word from Markdown, Excel from
 * tabular data, PowerPoint from an outline. Cell text is always stored as text, so nothing the model
 * writes becomes a formula.
 */

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

export type SheetCell = string | number | boolean | null;
export type SheetInput = { name: string; columns: string[]; rows: SheetCell[][] };

/** Deflated entries with one central directory; sizes here stay far below ZIP64 limits. */
export function zip(files: Array<[name: string, content: string | Buffer]>): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const data = deflateRawSync(raw);
    const nameBytes = Buffer.from(name, 'utf8');
    const checksum = crc32(raw);
    const header = (size: number) => {
      const buffer = Buffer.alloc(size);
      buffer.writeUInt16LE(0x0800, size === 30 ? 6 : 8); // UTF-8 names
      buffer.writeUInt16LE(8, size === 30 ? 8 : 10);
      buffer.writeUInt32LE(checksum, size === 30 ? 14 : 16);
      buffer.writeUInt32LE(data.length, size === 30 ? 18 : 20);
      buffer.writeUInt32LE(raw.length, size === 30 ? 22 : 24);
      buffer.writeUInt16LE(nameBytes.length, size === 30 ? 26 : 28);
      return buffer;
    };
    const local = header(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    const central = header(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(offset, 42);
    parts.push(local, nameBytes, data);
    directory.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralDirectory = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralDirectory, end]);
}

function xml(value: string): string {
  // XML 1.0 cannot carry most control characters even when escaped.
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

function corePart(title: string): string {
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  return `${XML_HEADER}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(title)}</dc:title><dc:creator>YFP Agent</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`;
}

function packageRels(officeDocument: string): string {
  return `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${officeDocument}"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;
}

// ---- Word ----

type Inline = { text: string; bold?: boolean; italic?: boolean; code?: boolean; strike?: boolean; link?: string };

const inlinePattern = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|~~[^~]+~~|\[[^\]]+\]\([^)\s]+\)|\*[^*\s][^*]*\*)/g;

function parseInline(text: string): Inline[] {
  const runs: Inline[] = [];
  let last = 0;
  for (const match of text.matchAll(inlinePattern)) {
    if (match.index > last) runs.push({ text: text.slice(last, match.index) });
    const token = match[0];
    if (token.startsWith('**') || token.startsWith('__')) runs.push({ text: token.slice(2, -2), bold: true });
    else if (token.startsWith('`')) runs.push({ text: token.slice(1, -1), code: true });
    else if (token.startsWith('~~')) runs.push({ text: token.slice(2, -2), strike: true });
    else if (token.startsWith('[')) {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token)!;
      runs.push({ text: link[1]!, ...(/^https?:\/\//i.test(link[2]!) ? { link: link[2]! } : {}) });
    } else runs.push({ text: token.slice(1, -1), italic: true });
    last = match.index + token.length;
  }
  if (last < text.length) runs.push({ text: text.slice(last) });
  return runs.filter(run => run.text);
}

class DocxBuilder {
  readonly body: string[] = [];
  readonly links: string[] = [];
  /** Ordered lists each get their own numbering instance so they restart at 1. */
  readonly orderedLists: number[] = [];

  runs(text: string, base: Pick<Inline, 'bold' | 'code'> = {}): string {
    return parseInline(text).map(run => {
      const props = [
        run.bold || base.bold ? '<w:b/>' : '',
        run.italic ? '<w:i/>' : '',
        run.strike ? '<w:strike/>' : '',
        run.code || base.code ? '<w:rStyle w:val="CodeChar"/>' : '',
        run.link ? '<w:rStyle w:val="Hyperlink"/>' : '',
      ].join('');
      const lines = run.text.split('\n').map(line => `<w:t xml:space="preserve">${xml(line)}</w:t>`).join('<w:br/>');
      const element = `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${lines}</w:r>`;
      if (!run.link) return element;
      this.links.push(run.link);
      return `<w:hyperlink r:id="rIdLink${this.links.length}">${element}</w:hyperlink>`;
    }).join('');
  }

  paragraph(text: string, properties = '', base: Pick<Inline, 'bold' | 'code'> = {}): void {
    this.body.push(`<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}${this.runs(text, base)}</w:p>`);
  }

  table(rows: string[][]): void {
    const width = Math.max(...rows.map(row => row.length));
    const grid = Array.from({ length: width }, () => '<w:gridCol/>').join('');
    const body = rows.map((row, index) => `<w:tr>${index === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${Array.from({ length: width }, (_, column) => {
      const shade = index === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="F2F3F5"/>' : '';
      return `<w:tc><w:tcPr>${shade}</w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${this.runs(row[column] ?? '', { bold: index === 0 })}</w:p></w:tc>`;
    }).join('')}</w:tr>`).join('');
    this.body.push(`<w:tbl><w:tblPr><w:tblStyle w:val="Table"/><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${body}</w:tbl>`);
    this.body.push('<w:p/>');
  }
}

function tableCells(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, '|'));
}

const separatorRow = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** Headings, paragraphs, lists, quotes, code blocks, tables, rules and inline emphasis/links. */
export function markdownToDocx(title: string, markdown: string): Buffer {
  const builder = new DocxBuilder();
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) builder.paragraph(paragraph.join('\n'));
    paragraph = [];
  };
  let listOrdered: boolean | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      flush();
      listOrdered = null;
      const code: string[] = [];
      for (index += 1; index < lines.length && !lines[index]!.trimStart().startsWith(fence[1]!); index += 1) code.push(lines[index]!);
      for (const codeLine of code.length > 0 ? code : ['']) {
        builder.body.push(`<w:p><w:pPr><w:pStyle w:val="Code"/></w:pPr><w:r><w:t xml:space="preserve">${xml(codeLine)}</w:t></w:r></w:p>`);
      }
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      flush();
      listOrdered = null;
      builder.paragraph(heading[2]!, `<w:pStyle w:val="Heading${Math.min(heading[1]!.length, 4)}"/>`);
      continue;
    }
    if (line.trim().startsWith('|') && separatorRow.test(lines[index + 1] ?? '')) {
      flush();
      listOrdered = null;
      const rows = [tableCells(line)];
      for (index += 2; index < lines.length && lines[index]!.trim().startsWith('|'); index += 1) rows.push(tableCells(lines[index]!));
      index -= 1;
      builder.table(rows);
      continue;
    }
    const list = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (list) {
      flush();
      const ordered = /\d/.test(list[2]!);
      if (ordered && listOrdered !== true) builder.orderedLists.push(builder.orderedLists.length + 2);
      listOrdered = ordered;
      const level = Math.min(Math.floor(list[1]!.replace(/\t/g, '    ').length / 2), 4);
      const numId = ordered ? builder.orderedLists.at(-1)! : 1;
      const task = /^\[([ xX])\]\s+(.*)$/.exec(list[3]!);
      builder.paragraph(task ? `${task[1] === ' ' ? '☐' : '☑'} ${task[2]}` : list[3]!, `<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr>`);
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      listOrdered = null;
      builder.paragraph(line.replace(/^\s*>\s?/, ''), '<w:pStyle w:val="Quote"/>');
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      listOrdered = null;
      builder.body.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="C9CDD4"/></w:pBdr></w:pPr></w:p>');
      continue;
    }
    if (!line.trim()) {
      flush();
      listOrdered = null;
      continue;
    }
    paragraph.push(line.trim());
  }
  flush();

  const sectionProperties = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
  const document = `${XML_HEADER}<w:document ${W_NS}><w:body>${builder.body.join('')}${sectionProperties}</w:body></w:document>`;
  const relationships = `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>${builder.links.map((link, index) => `<Relationship Id="rIdLink${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xml(link)}" TargetMode="External"/>`).join('')}</Relationships>`;
  return zip([
    ['[Content_Types].xml', `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`],
    ['_rels/.rels', packageRels('word/document.xml')],
    ['docProps/core.xml', corePart(title)],
    ['word/document.xml', document],
    ['word/_rels/document.xml.rels', relationships],
    ['word/styles.xml', docxStyles()],
    ['word/numbering.xml', docxNumbering(builder.orderedLists)],
  ]);
}

function docxStyles(): string {
  const heading = (level: number, size: number) => `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${level === 1 ? 360 : 240}" w:after="120"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:color w:val="1F2329"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`;
  return `${XML_HEADER}<w:styles ${W_NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft YaHei" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
    + heading(1, 32) + heading(2, 28) + heading(3, 24) + heading(4, 22)
    + '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60"/></w:pPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="C9CDD4"/></w:pBdr><w:ind w:left="240"/></w:pPr><w:rPr><w:color w:val="646A73"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F5F6F7"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/></w:rPr></w:style>'
    + '<w:style w:type="character" w:styleId="CodeChar"><w:name w:val="Code Char"/><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="F2F3F5"/></w:rPr></w:style>'
    + '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="3370FF"/><w:u w:val="single"/></w:rPr></w:style>'
    + '<w:style w:type="table" w:styleId="Table"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:color="DEE0E3"/><w:left w:val="single" w:sz="4" w:color="DEE0E3"/><w:bottom w:val="single" w:sz="4" w:color="DEE0E3"/><w:right w:val="single" w:sz="4" w:color="DEE0E3"/><w:insideH w:val="single" w:sz="4" w:color="DEE0E3"/><w:insideV w:val="single" w:sz="4" w:color="DEE0E3"/></w:tblBorders><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
    + '</w:styles>';
}

function docxNumbering(orderedNumIds: number[]): string {
  const levels = (ordered: boolean) => Array.from({ length: 5 }, (_, level) => ordered
    ? `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="${level % 2 === 0 ? 'decimal' : 'lowerLetter'}"/><w:lvlText w:val="%${level + 1}."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${420 * (level + 1)}" w:hanging="420"/></w:pPr></w:lvl>`
    : `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${['•', '◦', '▪'][level % 3]}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${420 * (level + 1)}" w:hanging="420"/></w:pPr></w:lvl>`).join('');
  return `${XML_HEADER}<w:numbering ${W_NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${levels(false)}</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${levels(true)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${orderedNumIds.map(numId => `<w:num w:numId="${numId}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`).join('')}</w:numbering>`;
}

// ---- Excel ----

const MAX_SHEETS = 20;
const MAX_CELLS = 200_000;

function columnName(index: number): string {
  let name = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) name = String.fromCharCode(65 + (value - 1) % 26) + name;
  return name;
}

function sheetNames(sheets: SheetInput[]): string[] {
  const used = new Set<string>();
  return sheets.map((sheet, index) => {
    const base = sheet.name.replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || `Sheet${index + 1}`;
    let name = base;
    for (let suffix = 2; used.has(name.toLowerCase()); suffix += 1) name = `${base.slice(0, 31 - String(suffix).length - 1)}_${suffix}`;
    used.add(name.toLowerCase());
    return name;
  });
}

/** Display width in Excel character units: CJK characters take about two. */
function textWidth(value: string): number {
  let width = 0;
  for (const character of value) width += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(character) ? 2 : 1;
  return width;
}

/** Styles: 0 plain, 1 header, 2 wrapped (text with line breaks). */
function cell(reference: string, value: SheetCell, style: number): string {
  if (value === null || value === '') return '';
  if (style === 0 && typeof value === 'string' && value.includes('\n')) style = 2;
  const styleAttribute = style ? ` s="${style}"` : '';
  if (typeof value === 'number') return Number.isFinite(value) ? `<c r="${reference}"${styleAttribute}><v>${value}</v></c>` : '';
  if (typeof value === 'boolean') return `<c r="${reference}"${styleAttribute} t="b"><v>${value ? 1 : 0}</v></c>`;
  return `<c r="${reference}"${styleAttribute} t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
}

/** One header row per sheet (bold, frozen, filterable) above the data rows. */
export function buildXlsx(title: string, sheets: SheetInput[]): Buffer {
  if (sheets.length === 0 || sheets.length > MAX_SHEETS) throw new DomainError(400, 'SPREADSHEET_INVALID', `工作表数量须在 1–${MAX_SHEETS} 之间`);
  const cells = sheets.reduce((total, sheet) => total + (sheet.rows.length + 1) * Math.max(sheet.columns.length, 1), 0);
  if (cells > MAX_CELLS) throw new DomainError(400, 'SPREADSHEET_TOO_LARGE', `单个表格文件最多 ${MAX_CELLS} 个单元格`);
  const names = sheetNames(sheets);
  const worksheets = sheets.map(sheet => {
    const width = Math.max(sheet.columns.length, ...sheet.rows.map(row => row.length), 1);
    const widths = Array.from({ length: width }, (_, column) => Math.min(60, Math.max(8, ...[sheet.columns[column] ?? '', ...sheet.rows.slice(0, 500).map(row => row[column])]
      .map(value => textWidth(value === null || value === undefined ? '' : String(value)) + 2))));
    const rows = [sheet.columns, ...sheet.rows].map((row, rowIndex) => {
      const values = Array.from({ length: width }, (_, column) => cell(`${columnName(column)}${rowIndex + 1}`, row[column] ?? null, rowIndex === 0 ? 1 : 0)).join('');
      return `<row r="${rowIndex + 1}">${values}</row>`;
    }).join('');
    const last = `${columnName(width - 1)}${sheet.rows.length + 1}`;
    return `${XML_HEADER}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
      + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
      + `<cols>${widths.map((value, column) => `<col min="${column + 1}" max="${column + 1}" width="${value}" customWidth="1"/>`).join('')}</cols>`
      + `<sheetData>${rows}</sheetData>${sheet.columns.length > 0 ? `<autoFilter ref="A1:${last}"/>` : ''}</worksheet>`;
  });
  const workbook = `${XML_HEADER}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((name, index) => `<sheet name="${xml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')}</sheets></workbook>`;
  const workbookRels = `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_name, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('')}<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const styles = `${XML_HEADER}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Microsoft YaHei"/></font><font><b/><sz val="11"/><name val="Microsoft YaHei"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF2F3F5"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  return zip([
    ['[Content_Types].xml', `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${names.map((_name, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`],
    ['_rels/.rels', packageRels('xl/workbook.xml')],
    ['docProps/core.xml', corePart(title)],
    ['xl/workbook.xml', workbook],
    ['xl/_rels/workbook.xml.rels', workbookRels],
    ['xl/styles.xml', styles],
    ...worksheets.map((sheet, index) => [`xl/worksheets/sheet${index + 1}.xml`, sheet] as [string, string]),
  ]);
}

// ---- PowerPoint ----

export type SlideBullet = string | { text: string; level?: number };
export type SlideInput = {
  title: string;
  bullets?: SlideBullet[];
  table?: { columns: string[]; rows: string[][] };
  notes?: string;
};
export type DeckInput = { title: string; subtitle?: string; slides: SlideInput[] };

const MAX_SLIDES = 60;
const P_NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const SLIDE_WIDTH = 12_192_000;
const SLIDE_HEIGHT = 6_858_000;
const MARGIN = 640_000;
const ACCENT = '3370FF';
const TEXT = '1F2329';
const MUTED = '646A73';

/** Latin and East Asian fonts for a run, so Chinese text does not fall back to a serif face. */
function runProperties(size: number, options: { bold?: boolean; color?: string } = {}): string {
  return `<a:rPr lang="zh-CN" altLang="en-US" sz="${size * 100}"${options.bold ? ' b="1"' : ''} dirty="0"><a:solidFill><a:srgbClr val="${options.color ?? TEXT}"/></a:solidFill><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/></a:rPr>`;
}

function textRuns(text: string, size: number, options: { bold?: boolean; color?: string } = {}): string {
  return parseInline(text).map(run => `<a:r>${runProperties(size, { ...options, bold: options.bold || run.bold })}<a:t>${xml(run.text)}</a:t></a:r>`).join('');
}

function shape(id: number, name: string, box: [x: number, y: number, width: number, height: number], body: string, bodyProperties = '<a:bodyPr wrap="square" lIns="0" rIns="0" tIns="0" bIns="0" anchor="t"><a:normAutofit/></a:bodyPr>'): string {
  const [x, y, width, height] = box;
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xml(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${width}" cy="${height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody>${bodyProperties}<a:lstStyle/>${body}</p:txBody></p:sp>`;
}

function accentBar(id: number, box: [number, number, number, number]): string {
  const [x, y, width, height] = box;
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Accent"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${width}" cy="${height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${ACCENT}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>`;
}

/** Body text shrinks a step as bullets accumulate, since viewers do not all apply autofit on open. */
function bulletSize(bullets: SlideBullet[], hasTable: boolean): number {
  const lines = bullets.reduce((total, bullet) => total + Math.ceil(textWidth(typeof bullet === 'string' ? bullet : bullet.text) / 60), 0);
  if (hasTable) return lines > 3 ? 14 : 16;
  return lines > 11 ? 14 : lines > 8 ? 16 : lines > 5 ? 18 : 20;
}

function bulletParagraphs(bullets: SlideBullet[], size: number): string {
  return bullets.map(bullet => {
    const { text, level = 0 } = typeof bullet === 'string' ? { text: bullet } : bullet;
    const depth = Math.min(Math.max(Math.trunc(level), 0), 2);
    const indent = 285_750;
    return `<a:p><a:pPr marL="${indent * (depth + 1)}" indent="-${indent}"><a:spcBef><a:spcPts val="${depth === 0 ? 900 : 300}"/></a:spcBef><a:buClr><a:srgbClr val="${depth === 0 ? ACCENT : MUTED}"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="${['•', '–', '·'][depth]}"/></a:pPr>${textRuns(text, depth === 0 ? size : size - 2, { color: depth === 0 ? TEXT : MUTED })}</a:p>`;
  }).join('');
}

function tableFrame(id: number, box: [number, number, number, number], table: NonNullable<SlideInput['table']>): string {
  const [x, y, width] = box;
  const columns = Math.max(table.columns.length, ...table.rows.map(row => row.length), 1);
  const columnWidth = Math.floor(width / columns);
  const rowHeight = 370_840;
  const cell = (text: string, header: boolean) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${text ? textRuns(text, 12, { bold: header }) : `<a:endParaRPr lang="zh-CN" sz="1200"/>`}</a:p></a:txBody><a:tcPr marL="91440" marR="91440" marT="45720" marB="45720">${['lnL', 'lnR', 'lnT', 'lnB'].map(line => `<a:${line} w="9525"><a:solidFill><a:srgbClr val="DEE0E3"/></a:solidFill></a:${line}>`).join('')}<a:solidFill><a:srgbClr val="${header ? 'F2F3F5' : 'FFFFFF'}"/></a:solidFill></a:tcPr></a:tc>`;
  const rows = [table.columns, ...table.rows].map((row, index) => `<a:tr h="${rowHeight}">${Array.from({ length: columns }, (_, column) => cell(row[column] ?? '', index === 0)).join('')}</a:tr>`).join('');
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${columnWidth * columns}" cy="${rowHeight * (table.rows.length + 1)}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${Array.from({ length: columns }, () => `<a:gridCol w="${columnWidth}"/>`).join('')}</a:tblGrid>${rows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

function slidePart(shapes: string): string {
  return `${XML_HEADER}<p:sld ${P_NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

function coverSlide(deck: DeckInput): string {
  const width = SLIDE_WIDTH - MARGIN * 2;
  return slidePart([
    accentBar(2, [MARGIN, 2_560_000, 900_000, 60_000]),
    shape(3, 'Title', [MARGIN, 2_740_000, width, 1_000_000], `<a:p>${textRuns(deck.title, 40, { bold: true })}</a:p>`, '<a:bodyPr wrap="square" lIns="0" rIns="0" tIns="0" bIns="0" anchor="t"><a:normAutofit/></a:bodyPr>'),
    deck.subtitle ? shape(4, 'Subtitle', [MARGIN, 3_800_000, width, 700_000], `<a:p>${textRuns(deck.subtitle, 20, { color: MUTED })}</a:p>`) : '',
  ].join(''));
}

function contentSlide(slide: SlideInput, number: number): string {
  const width = SLIDE_WIDTH - MARGIN * 2;
  const bodyTop = 1_500_000;
  const bodyHeight = SLIDE_HEIGHT - bodyTop - 520_000;
  const bullets = slide.bullets ?? [];
  const shapes = [
    shape(2, 'Title', [MARGIN, 520_000, width, 760_000], `<a:p>${textRuns(slide.title, 28, { bold: true })}</a:p>`, '<a:bodyPr wrap="square" lIns="0" rIns="0" tIns="0" bIns="0" anchor="b"><a:normAutofit/></a:bodyPr>'),
    accentBar(3, [MARGIN, 1_330_000, 560_000, 38_100]),
    shape(4, 'Slide Number', [SLIDE_WIDTH - MARGIN - 800_000, SLIDE_HEIGHT - 420_000, 800_000, 260_000], `<a:p><a:pPr algn="r"/>${textRuns(String(number), 10, { color: MUTED })}</a:p>`),
  ];
  const bulletHeight = slide.table ? (bullets.length > 0 ? Math.min(1_400_000, bullets.length * 420_000) : 0) : bodyHeight;
  if (bullets.length > 0) shapes.push(shape(5, 'Content', [MARGIN, bodyTop, width, bulletHeight], bulletParagraphs(bullets, bulletSize(bullets, Boolean(slide.table)))));
  if (slide.table) shapes.push(tableFrame(6, [MARGIN, bodyTop + bulletHeight + (bullets.length > 0 ? 160_000 : 0), width, 0], slide.table));
  return slidePart(shapes.join(''));
}

function notesPart(notes: string): string {
  const paragraphs = notes.split(/\n+/).map(line => `<a:p>${textRuns(line, 12)}</a:p>`).join('');
  return `${XML_HEADER}<p:notes ${P_NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
}

const CLR_MAP = '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';
const EMPTY_TREE = '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>';

function themePart(): string {
  const colors = [['dk1', '<a:srgbClr val="1F2329"/>'], ['lt1', '<a:srgbClr val="FFFFFF"/>'], ['dk2', '<a:srgbClr val="1F2329"/>'], ['lt2', '<a:srgbClr val="F2F3F5"/>'],
    ['accent1', `<a:srgbClr val="${ACCENT}"/>`], ['accent2', '<a:srgbClr val="00B42A"/>'], ['accent3', '<a:srgbClr val="FF7D00"/>'], ['accent4', '<a:srgbClr val="F53F3F"/>'],
    ['accent5', '<a:srgbClr val="722ED1"/>'], ['accent6', '<a:srgbClr val="14C9C9"/>'], ['hlink', `<a:srgbClr val="${ACCENT}"/>`], ['folHlink', '<a:srgbClr val="722ED1"/>']]
    .map(([name, value]) => `<a:${name}>${value}</a:${name}>`).join('');
  const font = '<a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface=""/>';
  const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const line = (width: number) => `<a:ln w="${width}" cap="flat" cmpd="sng" algn="ctr">${solid}<a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>`;
  return `${XML_HEADER}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="YFP"><a:themeElements><a:clrScheme name="YFP">${colors}</a:clrScheme><a:fontScheme name="YFP"><a:majorFont>${font}</a:majorFont><a:minorFont>${font}</a:minorFont></a:fontScheme><a:fmtScheme name="YFP"><a:fillStyleLst>${solid}${solid}${solid}</a:fillStyleLst><a:lnStyleLst>${line(6350)}${line(12700)}${line(19050)}</a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst>${solid}${solid}${solid}</a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
}

function relationships(entries: Array<[id: string, type: string, target: string]>): string {
  return `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join('')}</Relationships>`;
}

/** A 16:9 deck: a cover slide, then one slide per outline entry with bullets, an optional table and speaker notes. */
export function buildPptx(deck: DeckInput): Buffer {
  if (deck.slides.length === 0 || deck.slides.length > MAX_SLIDES) throw new DomainError(400, 'PRESENTATION_INVALID', `幻灯片数量须在 1–${MAX_SLIDES} 之间`);
  const slides = [coverSlide(deck), ...deck.slides.map((slide, index) => contentSlide(slide, index + 2))];
  const notes = [undefined, ...deck.slides.map(slide => slide.notes?.trim() || undefined)];
  const hasNotes = notes.some(Boolean);
  const files: Array<[string, string]> = [];
  const overrides: string[] = [];
  const override = (part: string, type: string) => overrides.push(`<Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`);

  slides.forEach((slide, index) => {
    const number = index + 1;
    files.push([`ppt/slides/slide${number}.xml`, slide]);
    override(`ppt/slides/slide${number}.xml`, 'presentationml.slide');
    const slideRels: Array<[string, string, string]> = [['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']];
    const note = notes[index];
    if (note) {
      slideRels.push(['rId2', 'notesSlide', `../notesSlides/notesSlide${number}.xml`]);
      files.push([`ppt/notesSlides/notesSlide${number}.xml`, notesPart(note)]);
      files.push([`ppt/notesSlides/_rels/notesSlide${number}.xml.rels`, relationships([['rId1', 'notesMaster', '../notesMasters/notesMaster1.xml'], ['rId2', 'slide', `../slides/slide${number}.xml`]])]);
      override(`ppt/notesSlides/notesSlide${number}.xml`, 'presentationml.notesSlide');
    }
    files.push([`ppt/slides/_rels/slide${number}.xml.rels`, relationships(slideRels)]);
  });

  const presentationRels: Array<[string, string, string]> = [
    ['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'],
    ['rId2', 'theme', 'theme/theme1.xml'],
    ...slides.map((_slide, index) => [`rId${index + 10}`, 'slide', `slides/slide${index + 1}.xml`] as [string, string, string]),
  ];
  if (hasNotes) presentationRels.push(['rId3', 'notesMaster', 'notesMasters/notesMaster1.xml']);
  const presentation = `${XML_HEADER}<p:presentation ${P_NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>${hasNotes ? '<p:notesMasterIdLst><p:notesMasterId r:id="rId3"/></p:notesMasterIdLst>' : ''}<p:sldIdLst>${slides.map((_slide, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 10}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${SLIDE_WIDTH}" cy="${SLIDE_HEIGHT}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle/></p:presentation>`;
  const master = `${XML_HEADER}<p:sldMaster ${P_NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>${CLR_MAP}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>`;
  const layout = `${XML_HEADER}<p:sldLayout ${P_NS} type="blank" preserve="1"><p:cSld name="Blank">${EMPTY_TREE.slice('<p:cSld>'.length)}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
  files.push(
    ['ppt/presentation.xml', presentation],
    ['ppt/_rels/presentation.xml.rels', relationships(presentationRels)],
    ['ppt/slideMasters/slideMaster1.xml', master],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', relationships([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']])],
    ['ppt/slideLayouts/slideLayout1.xml', layout],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', relationships([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']])],
    ['ppt/theme/theme1.xml', themePart()],
  );
  override('ppt/presentation.xml', 'presentationml.presentation.main');
  override('ppt/slideMasters/slideMaster1.xml', 'presentationml.slideMaster');
  override('ppt/slideLayouts/slideLayout1.xml', 'presentationml.slideLayout');
  override('ppt/theme/theme1.xml', 'theme');
  if (hasNotes) {
    // The notes master keeps its own theme part, as PowerPoint expects.
    files.push(
      ['ppt/notesMasters/notesMaster1.xml', `${XML_HEADER}<p:notesMaster ${P_NS}>${EMPTY_TREE}${CLR_MAP}</p:notesMaster>`],
      ['ppt/notesMasters/_rels/notesMaster1.xml.rels', relationships([['rId1', 'theme', '../theme/theme2.xml']])],
      ['ppt/theme/theme2.xml', themePart()],
    );
    override('ppt/notesMasters/notesMaster1.xml', 'presentationml.notesMaster');
    override('ppt/theme/theme2.xml', 'theme');
  }
  return zip([
    ['[Content_Types].xml', `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`],
    ['_rels/.rels', packageRels('ppt/presentation.xml')],
    ['docProps/core.xml', corePart(deck.title)],
    ...files,
  ]);
}
