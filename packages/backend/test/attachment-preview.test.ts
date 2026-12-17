import { describe, expect, it } from 'vitest';
import { attachmentPreviewKind, detectAttachmentMime } from '../src/collaboration-attachments.js';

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
