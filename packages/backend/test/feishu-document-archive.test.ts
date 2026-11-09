import { describe, expect, it } from 'vitest';
import type { Actor } from '@yfp/contracts';
import { FeishuDocumentArchiver, insertBatches } from '../src/feishu-document-archive.js';

const actor = { tenantId: 't', personId: 'p' } as Actor;
const connected = { accessToken: async () => ({ accessToken: 'user-token', status: null }) as const };

type Call = { path: string; body: Record<string, unknown>; authorization: string | null };

function feishu(responses: Record<string, unknown>) {
  const calls: Call[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({
      path: url.pathname,
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      authorization: new Headers(init?.headers).get('authorization'),
    });
    const key = Object.keys(responses).find(prefix => url.pathname.endsWith(prefix));
    return new Response(JSON.stringify(key ? responses[key] : { code: 0, data: {} }), { status: 200 });
  }) as typeof fetch;
  return { calls, fetcher };
}

describe('FeishuDocumentArchiver', () => {
  it('converts Markdown, creates the document as the user, inserts blocks in order and returns its link', async () => {
    const { calls, fetcher } = feishu({
      '/blocks/convert': { code: 0, data: {
        first_level_block_ids: ['h', 't'],
        blocks: [
          { block_id: 'h', block_type: 3, heading1: {} },
          { block_id: 't', block_type: 31, children: ['c'], table: { property: { row_size: 1, column_size: 1, merge_info: [{}] } } },
          { block_id: 'c', block_type: 32 },
        ],
      } },
      '/docx/v1/documents': { code: 0, data: { document: { document_id: 'doxcn123', title: '周报' } } },
      '/metas/batch_query': { code: 0, data: { metas: [{ doc_token: 'doxcn123', url: 'https://acme.feishu.cn/docx/doxcn123' }] } },
    });

    const result = await new FeishuDocumentArchiver(connected, fetcher).archive(actor, { title: '周报', markdown: '# 周报', folderToken: 'fldcnABC123' });

    expect(result).toEqual({ documentId: 'doxcn123', title: '周报', url: 'https://acme.feishu.cn/docx/doxcn123' });
    expect(calls.map(call => call.path)).toEqual([
      '/open-apis/docx/v1/documents/blocks/convert',
      '/open-apis/docx/v1/documents',
      '/open-apis/docx/v1/documents/doxcn123/blocks/doxcn123/descendant',
      '/open-apis/drive/v1/metas/batch_query',
    ]);
    expect(calls.every(call => call.authorization === 'Bearer user-token')).toBe(true);
    expect(calls[1]!.body).toEqual({ title: '周报', folder_token: 'fldcnABC123' });
    expect(calls[2]!.body).toEqual({
      children_id: ['h', 't'],
      index: 0,
      descendants: [
        { block_id: 'h', block_type: 3, heading1: {} },
        { block_id: 't', block_type: 31, children: ['c'], table: { property: { row_size: 1, column_size: 1 } } },
        { block_id: 'c', block_type: 32 },
      ],
    });
  });

  it('still reports the created document when its link cannot be read', async () => {
    const { fetcher } = feishu({
      '/blocks/convert': { code: 0, data: { first_level_block_ids: [], blocks: [] } },
      '/docx/v1/documents': { code: 0, data: { document: { document_id: 'doxcn9' } } },
      '/metas/batch_query': { code: 99991672, msg: 'no permission' },
    });
    await expect(new FeishuDocumentArchiver(connected, fetcher).archive(actor, { title: '纪要', markdown: '内容' }))
      .resolves.toEqual({ documentId: 'doxcn9', title: '纪要', url: null });
  });

  it('asks the person to reconnect when the token lacks the scope or is missing', async () => {
    const { fetcher } = feishu({ '/blocks/convert': { code: 99991679, msg: 'user scope missing' } });
    await expect(new FeishuDocumentArchiver(connected, fetcher).archive(actor, { title: 'x', markdown: 'y' }))
      .rejects.toMatchObject({ code: 'FEISHU_DOCUMENTS_RECONNECT_REQUIRED' });
    const disconnected = { accessToken: async () => ({ accessToken: null, status: 'reconnect_required' }) as const };
    await expect(new FeishuDocumentArchiver(disconnected, fetcher).requireConnected(actor))
      .rejects.toMatchObject({ status: 409, code: 'FEISHU_DOCUMENTS_RECONNECT_REQUIRED' });
  });
});

describe('insertBatches', () => {
  it('keeps each top-level subtree whole and splits at 1000 blocks', () => {
    const blocks = Array.from({ length: 1500 }, (_, index) => ({ block_id: `b${index}` }));
    const batches = insertBatches(blocks.map(block => block.block_id), blocks);
    expect(batches.map(batch => batch.childrenIds.length)).toEqual([1000, 500]);
    expect(batches[1]!.childrenIds[0]).toBe('b1000');
  });
});
