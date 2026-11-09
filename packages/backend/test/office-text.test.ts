import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { extractDocumentText } from '../src/office-text.js';

/** A minimal ZIP writer: deflated entries, one central directory, no ZIP64. */
function zip(files: Record<string, string | Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const data = deflateRawSync(raw);
    const nameBytes = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** A one-page PDF using Helvetica, drawing the given text operations as written. */
function pdf(contentStream: string): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(contentStream)} >>\nstream\n${contentStream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(body);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

describe('extractDocumentText', () => {
  it('reads Word paragraphs, headings, lists and tables', async () => {
    const document = `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>验收计划</w:t></w:r></w:p>
      <w:p><w:r><w:t xml:space="preserve">交付 </w:t></w:r><w:r><w:t>A &amp; B</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t>第一项</w:t></w:r></w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>负责人</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>日期</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>张三</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>11-20</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    </w:body></w:document>`;
    const result = await extractDocumentText('plan.docx', zip({ 'word/document.xml': document }));
    expect(result).toEqual({
      kind: 'docx',
      truncated: false,
      text: '# 验收计划\n交付 A & B\n- 第一项\n| 负责人 | 日期 |\n| 张三 | 11-20 |',
    });
  });

  it('reads Excel sheets with shared strings and sparse cells', async () => {
    const result = await extractDocumentText('tasks.xlsx', zip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="任务" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/sharedStrings.xml': '<sst><si><t>标题</t></si><si><r><t>工</t></r><r><t>时</t></r></si><si><t>登录</t></si></sst>',
      'xl/worksheets/sheet1.xml': `<worksheet><sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>
        <row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>8</v></c></row>
      </sheetData></worksheet>`,
    }));
    expect(result.text).toBe('## 工作表：任务\n| 标题 |  | 工时 |\n| --- | --- | --- |\n| 登录 |  | 8 |');
  });

  it('reads PowerPoint slides in numeric order', async () => {
    const slide = (text: string) => `<p:sld><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sld>`;
    const result = await extractDocumentText('deck.pptx', zip({
      'ppt/slides/slide10.xml': slide('结尾'),
      'ppt/slides/slide2.xml': slide('目标'),
      'ppt/slides/slide1.xml': slide('封面'),
    }));
    expect(result.text).toBe('## 第 1 页\n封面\n\n## 第 2 页\n目标\n\n## 第 3 页\n结尾');
  });

  it('truncates long text and keeps the flag', async () => {
    const result = await extractDocumentText('notes.txt', Buffer.from('﻿abcdef'), 4);
    expect(result).toEqual({ kind: 'text', text: 'abcd', truncated: true });
  });

  it('rejects archives that expand past the limit', async () => {
    const bomb = zip({ 'word/document.xml': Buffer.alloc(40 * 1024 * 1024) });
    await expect(extractDocumentText('bomb.docx', bomb)).rejects.toThrow('文档展开后过大');
  });

  it('rejects non-Office bytes and unsupported types', async () => {
    await expect(extractDocumentText('fake.docx', Buffer.from('hello'))).rejects.toThrow('Office 文档');
    await expect(extractDocumentText('image.png', Buffer.from('x'))).rejects.toThrow('仅支持');
  });

  it('reads PDF text in reading order even when runs are drawn out of order', async () => {
    const result = await extractDocumentText('report.pdf', pdf([
      'BT /F1 12 Tf 1 0 0 1 120 700 Tm (World) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Hello) Tj ET',
      'BT /F1 12 Tf 1 0 0 1 72 680 Tm (Second line) Tj ET',
    ].join('\n')));
    expect(result).toEqual({ kind: 'pdf', truncated: false, text: '## 第 1 页\nHello World\nSecond line' });
  });

  it('reads Chinese PDF text without spaces between characters but keeps table column gaps', async () => {
    const result = await extractDocumentText('需求.pdf', readFileSync(new URL('./fixtures/chinese.pdf', import.meta.url)));
    expect(result.text).toBe('## 第 1 页\n登录改版需求\n验收：支持飞书扫码登录，步骤一完成后进入步骤二。\n负责人 状态\n张三 进行中');
  });

  it('explains when a PDF has no extractable text and rejects files that are not PDFs', async () => {
    await expect(extractDocumentText('scan.pdf', pdf('0 0 m 100 100 l S'))).rejects.toMatchObject({ code: 'DOCUMENT_NO_TEXT' });
    await expect(extractDocumentText('fake.pdf', Buffer.from('<html>'))).rejects.toThrow('不是有效的 PDF');
    await expect(extractDocumentText('broken.pdf', Buffer.from('%PDF-1.4\ngarbage'))).rejects.toMatchObject({ code: 'DOCUMENT_UNREADABLE' });
  });
});
