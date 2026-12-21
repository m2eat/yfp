import { describe, expect, it } from 'vitest';
import { attachmentPreviewKind, detectAttachmentMime, requireAllowedAttachmentName } from '../src/collaboration-attachments.js';

const zipSignature = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);

describe('attachment preview kind', () => {
  it('shows images and PDFs natively and Word, Excel and PowerPoint files in the page', () => {
    expect(attachmentPreviewKind('image/png')).toBe('image');
    expect(attachmentPreviewKind('application/pdf')).toBe('pdf');
    expect(attachmentPreviewKind(detectAttachmentMime(zipSignature, '周报.docx'))).toBe('docx');
    expect(attachmentPreviewKind(detectAttachmentMime(zipSignature, '排期.XLSX'))).toBe('xlsx');
    expect(attachmentPreviewKind(detectAttachmentMime(zipSignature, '复盘.pptx'))).toBe('pptx');
  });

  it('offers no preview for archives, text, or a file whose type was not detected', () => {
    expect(attachmentPreviewKind(detectAttachmentMime(zipSignature, 'logs.zip'))).toBeNull();
    expect(attachmentPreviewKind('text/plain')).toBeNull();
    expect(attachmentPreviewKind(null)).toBeNull();
    // A .docx name on something that is not a ZIP archive is never detected as Word.
    expect(attachmentPreviewKind(detectAttachmentMime(Buffer.from('plain text'), 'fake.docx'))).toBeNull();
  });
});

describe('script and config attachments', () => {
  it('accepts scripts, source and config files as plain text that is only downloaded', () => {
    for (const name of ['deploy.sh', 'fix.PY', 'seed.sql', 'compose.yaml', 'README.md', 'build.ps1', 'run.bat', 'app.ts']) {
      expect(requireAllowedAttachmentName(name)).toBe(name);
      expect(detectAttachmentMime(Buffer.from('echo "hello"\n'), name)).toBe('text/plain');
    }
    expect(attachmentPreviewKind(detectAttachmentMime(Buffer.from('print(1)\n'), 'a.py'))).toBeNull();
  });

  it('still rejects executables, binaries posing as scripts, and markup posing as text', () => {
    for (const name of ['setup.exe', 'lib.dll', 'page.html', 'icon.svg', 'noext']) {
      expect(() => requireAllowedAttachmentName(name)).toThrow(expect.objectContaining({ code: 'ATTACHMENT_TYPE_REJECTED' }));
    }
    expect(detectAttachmentMime(Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]), 'tool.sh')).toBeNull();
    expect(detectAttachmentMime(Buffer.from('<html><script>alert(1)</script>'), 'notes.md')).toBeNull();
    expect(detectAttachmentMime(Buffer.from('<svg onload="alert(1)">'), 'icon.xml')).toBeNull();
  });
});
