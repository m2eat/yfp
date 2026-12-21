import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { extractDocumentText } from '../src/office-text.js';
import { buildPptx, buildXlsx, markdownToDocx } from '../src/office-write.js';

/** Reads one entry back out of a generated archive (local headers carry the sizes). */
function entry(archive: Buffer, name: string): string {
  let offset = 0;
  while (archive.readUInt32LE(offset) === 0x04034b50) {
    const size = archive.readUInt32LE(offset + 18);
    const nameLength = archive.readUInt16LE(offset + 26);
    const entryName = archive.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
    const start = offset + 30 + nameLength + archive.readUInt16LE(offset + 28);
    if (entryName === name) return inflateRawSync(archive.subarray(start, start + size)).toString('utf8');
    offset = start + size;
  }
  throw new Error(`missing ${name}`);
}

describe('markdownToDocx', () => {
  it('produces a Word document whose text reads back with structure', async () => {
    const docx = markdownToDocx('周报', [
      '# 项目周报', '', '本周完成 **登录改版**，见 [需求](https://example.com/a?b=1&c=2)。', '',
      '- 第一项', '  - 子项', '1. 步骤一', '2. 步骤二', '',
      '| 负责人 | 状态 |', '| --- | --- |', '| 张三 | 进行中 |', '', '> 注意 <风险> & 依赖',
    ].join('\n'));

    expect((await extractDocumentText('out.docx', docx)).text).toBe([
      '# 项目周报', '本周完成 登录改版，见 需求。', '- 第一项', '- 子项', '- 步骤一', '- 步骤二',
      '| 负责人 | 状态 |', '| 张三 | 进行中 |', '', '注意 <风险> & 依赖',
    ].join('\n'));
    expect(entry(docx, 'word/_rels/document.xml.rels')).toContain('Target="https://example.com/a?b=1&amp;c=2" TargetMode="External"');
    expect(entry(docx, 'docProps/core.xml')).toContain('<dc:title>周报</dc:title>');
  });

  it('restarts numbering for each separate ordered list', async () => {
    const numbering = entry(markdownToDocx('t', '1. a\n2. b\n\n文字\n\n1. c'), 'word/numbering.xml');
    expect(numbering.match(/<w:startOverride w:val="1"\/>/g)).toHaveLength(2);
  });
});

describe('buildXlsx', () => {
  it('writes typed cells, keeps formula-like text as text and dedupes sheet names', async () => {
    const xlsx = buildXlsx('任务', [
      { name: '任务/清单', columns: ['标题', '工时', '完成'], rows: [['登录', 8, true], ['=HYPERLINK("x")', 2.5, null]] },
      { name: '任务/清单', columns: ['空'], rows: [] },
    ]);
    const sheet = entry(xlsx, 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('<c r="B2"><v>8</v></c>');
    expect(sheet).toContain('<c r="C2" t="b"><v>1</v></c>');
    expect(sheet).toContain('<c r="A3" t="inlineStr"><is><t xml:space="preserve">=HYPERLINK(&quot;x&quot;)</t></is></c>');
    expect(sheet).not.toContain('<f>');
    expect(entry(xlsx, 'xl/workbook.xml')).toContain('<sheet name="任务 清单" sheetId="1" r:id="rId1"/><sheet name="任务 清单_2" sheetId="2" r:id="rId2"/>');
    expect((await extractDocumentText('out.xlsx', xlsx)).text).toContain('## 工作表：任务 清单\n| 标题 | 工时 | 完成 |');
  });

  it('wraps text that has line breaks', () => {
    const xlsx = buildXlsx('t', [{ name: 'S', columns: ['正文'], rows: [['第一行\n第二行'], ['单行']] }]);
    const sheet = entry(xlsx, 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('<c r="A2" s="2" t="inlineStr">');
    expect(sheet).toContain('<c r="A3" t="inlineStr">');
    expect(entry(xlsx, 'xl/styles.xml')).toContain('<alignment vertical="top" wrapText="1"/>');
  });

  it('refuses workbooks past the cell limit', async () => {
    const rows = Array.from({ length: 100_001 }, () => ['a', 'b']);
    expect(() => buildXlsx('big', [{ name: 'S', columns: ['x', 'y'], rows }])).toThrow('单元格');
  });
});

describe('buildPptx', () => {
  const deck = {
    title: '项目周报', subtitle: '第 45 周',
    slides: [
      { title: '本周进展', bullets: ['完成 **扫码登录**', { text: '回调签名校验', level: 1 }], notes: '先讲扫码登录' },
      { title: '风险', table: { columns: ['风险', '负责人'], rows: [['环境依赖', '李四']] } },
    ],
  };

  it('writes a cover and one slide per entry whose text reads back in order', async () => {
    expect((await extractDocumentText('deck.pptx', buildPptx(deck))).text).toBe([
      '## 第 1 页', '项目周报', '第 45 周', '', '## 第 2 页', '本周进展', '2', '完成 扫码登录', '回调签名校验', '',
      '## 第 3 页', '风险', '3', '风险', '负责人', '环境依赖', '李四',
    ].join('\n'));
  });

  it('links speaker notes through a notes master only when a slide has notes', () => {
    const withNotes = buildPptx(deck);
    expect(entry(withNotes, 'ppt/notesSlides/notesSlide2.xml')).toContain('<a:t>先讲扫码登录</a:t>');
    expect(entry(withNotes, 'ppt/slides/_rels/slide2.xml.rels')).toContain('Target="../notesSlides/notesSlide2.xml"');
    expect(entry(withNotes, 'ppt/presentation.xml')).toContain('<p:notesMasterIdLst>');
    const withoutNotes = buildPptx({ ...deck, slides: deck.slides.map(({ notes: _notes, ...slide }) => slide) });
    expect(entry(withoutNotes, '[Content_Types].xml')).not.toContain('notesMaster');
    expect(() => entry(withoutNotes, 'ppt/notesMasters/notesMaster1.xml')).toThrow('missing');
  });

  it('refuses an empty deck', () => {
    expect(() => buildPptx({ title: 'x', slides: [] })).toThrow('幻灯片数量');
  });
});
