import { z } from 'zod';
import type { Actor } from '@yfp/contracts';
import { DomainError } from './errors.js';
import type { FeishuDocumentMetadataResolver } from './feishu-document-metadata.js';

const apiOrigin = 'https://open.feishu.cn';
/** Feishu accepts at most this many blocks in one nested-block insert. */
const MAX_BLOCKS_PER_INSERT = 1_000;

const envelopeSchema = z.object({ code: z.number().int(), msg: z.string().optional(), data: z.unknown().optional() }).passthrough();
const createdSchema = z.object({ document: z.object({ document_id: z.string().min(1), title: z.string().optional() }) });
const blockSchema = z.object({ block_id: z.string(), children: z.array(z.string()).optional() }).passthrough();
const convertedSchema = z.object({ first_level_block_ids: z.array(z.string()), blocks: z.array(blockSchema) });
const metasSchema = z.object({ metas: z.array(z.object({ doc_token: z.string(), url: z.string().url().optional() })).optional() });

export type ArchivedFeishuDocument = { documentId: string; title: string; url: string | null };

export type FeishuDocumentArchive = {
  /** Fails unless the person has connected Feishu documents, so a confirmation is not prepared for nothing. */
  requireConnected(actor: Actor): Promise<void>;
  archive(actor: Actor, input: { title: string; markdown: string; folderToken?: string | undefined }): Promise<ArchivedFeishuDocument>;
};

type Block = z.infer<typeof blockSchema>;

function reconnect(): DomainError {
  return new DomainError(409, 'FEISHU_DOCUMENTS_RECONNECT_REQUIRED', '请先连接或重新授权飞书文档（需包含创建文档权限），再让 Agent 存档');
}

/** Creates a Docx in the person's own cloud space with their user token, so ownership and access stay theirs. */
export class FeishuDocumentArchiver implements FeishuDocumentArchive {
  constructor(
    private readonly tokens: Pick<FeishuDocumentMetadataResolver, 'accessToken'>,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async requireConnected(actor: Actor): Promise<void> {
    await this.userToken(actor);
  }

  private async userToken(actor: Actor): Promise<string> {
    const credential = await this.tokens.accessToken(actor);
    if (credential.accessToken !== null) return credential.accessToken;
    if (credential.status === 'reconnect_required') throw reconnect();
    throw new DomainError(503, 'FEISHU_DOCUMENTS_UNAVAILABLE', '飞书文档授权暂不可用，请联系管理员检查飞书配置');
  }

  async archive(actor: Actor, input: { title: string; markdown: string; folderToken?: string | undefined }): Promise<ArchivedFeishuDocument> {
    const token = await this.userToken(actor);
    const converted = convertedSchema.parse(await this.call(token, 'POST', '/open-apis/docx/v1/documents/blocks/convert', {
      content_type: 'markdown', content: input.markdown,
    }));
    const created = createdSchema.parse(await this.call(token, 'POST', '/open-apis/docx/v1/documents', {
      title: input.title, ...(input.folderToken ? { folder_token: input.folderToken } : {}),
    }));
    const documentId = created.document.document_id;
    let index = 0;
    for (const batch of insertBatches(converted.first_level_block_ids, converted.blocks)) {
      await this.call(token, 'POST', `/open-apis/docx/v1/documents/${documentId}/blocks/${documentId}/descendant?document_revision_id=-1`, {
        children_id: batch.childrenIds, index, descendants: batch.descendants,
      });
      index += batch.childrenIds.length;
    }
    return { documentId, title: created.document.title ?? input.title, url: await this.documentUrl(token, documentId) };
  }

  /** The tenant-specific link comes from Drive metadata; without that permission the document is still created. */
  private async documentUrl(token: string, documentId: string): Promise<string | null> {
    try {
      const data = metasSchema.parse(await this.call(token, 'POST', '/open-apis/drive/v1/metas/batch_query', {
        request_docs: [{ doc_token: documentId, doc_type: 'docx' }], with_url: true,
      }));
      const url = data.metas?.find(meta => meta.doc_token === documentId)?.url;
      return url && new URL(url).protocol === 'https:' ? url : null;
    } catch {
      return null;
    }
  }

  private async call(token: string, method: 'POST', path: string, body: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetcher(`${apiOrigin}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8', accept: 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new DomainError(502, 'FEISHU_DOCUMENT_ARCHIVE_FAILED', '无法连接飞书，文档未创建或未写完，请稍后重试');
    }
    const parsed = envelopeSchema.safeParse(await response.json().catch(() => null));
    const code = parsed.success ? parsed.data.code : null;
    if (response.status === 401 || code === 99991679 || code === 20005 || code === 20006 || code === 99991668) throw reconnect();
    if (response.status === 403 || code === 1770032 || code === 1061004) {
      throw new DomainError(403, 'FEISHU_DOCUMENT_ARCHIVE_DENIED', '你在飞书中没有在该位置创建文档的权限');
    }
    if (!parsed.success || !response.ok || code !== 0) {
      throw new DomainError(502, 'FEISHU_DOCUMENT_ARCHIVE_FAILED', `飞书未接受存档请求${parsed.success && parsed.data.msg ? `：${parsed.data.msg}` : ''}`);
    }
    return parsed.data.data;
  }
}

/** Groups top-level blocks with their subtrees into inserts of at most 1000 blocks, keeping document order. */
export function insertBatches(firstLevelIds: string[], blocks: Block[]): Array<{ childrenIds: string[]; descendants: Block[] }> {
  const byId = new Map(blocks.map(block => [block.block_id, block]));
  const subtree = (id: string): Block[] => {
    const block = byId.get(id);
    if (!block) return [];
    return [cleanBlock(block), ...(block.children ?? []).flatMap(subtree)];
  };
  const batches: Array<{ childrenIds: string[]; descendants: Block[] }> = [];
  for (const id of firstLevelIds) {
    const descendants = subtree(id);
    if (descendants.length > MAX_BLOCKS_PER_INSERT) {
      throw new DomainError(400, 'FEISHU_DOCUMENT_TOO_LARGE', '单个段落或表格过大，无法写入飞书文档');
    }
    const last = batches.at(-1);
    if (last && last.descendants.length + descendants.length <= MAX_BLOCKS_PER_INSERT) {
      last.childrenIds.push(id);
      last.descendants.push(...descendants);
    } else {
      batches.push({ childrenIds: [id], descendants });
    }
  }
  return batches;
}

/** Converted tables carry `merge_info`, which the insert API rejects. */
function cleanBlock(block: Block): Block {
  const table = block.table as { property?: Record<string, unknown> } | undefined;
  if (!table?.property || !('merge_info' in table.property)) return block;
  const { merge_info: _mergeInfo, ...property } = table.property;
  return { ...block, table: { ...table, property } };
}
