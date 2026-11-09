import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Actor, AgentFileView } from '@yfp/contracts';
import { agentFiles, runs, type Runtime } from '@yfp/database';
import type { AgentContribution, AgentToolContext } from './agent-contributions.js';
import { safeAttachmentName } from './collaboration-attachments.js';
import { DomainError } from './errors.js';
import { DOCX_MIME, PPTX_MIME, XLSX_MIME, buildPptx, buildXlsx, markdownToDocx } from './office-write.js';
import { moduleReadDatabase, tenantTransaction } from './tenant-transaction.js';

const CONTRACT_VERSION = 1;
// The file tools keep the default `read` risk: a private download changes no business fact.
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_FILES_PER_RUN = 10;
const ALL_SCOPES = ['identity.personal', 'work.project', 'reports.team'];

const fileNameSchema = z.string().trim().min(1).max(120).describe('文件名，不含扩展名也可以');
const wordInputSchema = z.object({
  fileName: fileNameSchema,
  title: z.string().trim().min(1).max(200).describe('文档标题（写入文件属性）'),
  markdown: z.string().trim().min(1).max(100_000).describe('正文 Markdown：支持标题、段落、列表、任务列表、表格、引用、代码块、粗体/斜体与链接'),
}).strict();
const cellSchema = z.union([z.string().max(32_000), z.number(), z.boolean(), z.null()]);
const spreadsheetInputSchema = z.object({
  fileName: fileNameSchema,
  sheets: z.array(z.object({
    name: z.string().trim().min(1).max(31),
    columns: z.array(z.string().max(200)).max(100).describe('表头'),
    rows: z.array(z.array(cellSchema).max(100)).max(10_000).describe('数据行；数字用 number 以便计算，文本中的“=”不会成为公式'),
  }).strict()).min(1).max(20),
}).strict();

const slideText = z.string().trim().min(1).max(300);
const presentationInputSchema = z.object({
  fileName: fileNameSchema,
  title: z.string().trim().min(1).max(120).describe('封面标题'),
  subtitle: z.string().trim().max(200).optional().describe('封面副标题，如日期、团队'),
  slides: z.array(z.object({
    title: z.string().trim().min(1).max(120),
    bullets: z.array(z.union([slideText, z.object({ text: slideText, level: z.number().int().min(0).max(2).optional() }).strict()])).max(12).optional()
      .describe('要点，每页不超过 6–8 条为宜；level 1–2 为子要点；支持 **粗体**'),
    table: z.object({
      columns: z.array(z.string().max(60)).min(1).max(8),
      rows: z.array(z.array(z.string().max(200)).max(8)).max(12),
    }).strict().optional().describe('可选表格，最多 12 行 8 列'),
    notes: z.string().max(4_000).optional().describe('演讲者备注'),
  }).strict()).min(1).max(60).describe('内容页；封面会自动生成'),
}).strict();

function withExtension(name: string, extension: '.docx' | '.xlsx' | '.pptx'): string {
  const base = safeAttachmentName(name).replace(/\.(docx|xlsx|pptx|doc|xls|ppt)$/i, '');
  return `${base.slice(0, 120)}${extension}`;
}

function toView(row: Pick<typeof agentFiles.$inferSelect, 'id' | 'runId' | 'name' | 'mimeType' | 'byteSize' | 'createdAt'>): AgentFileView {
  return {
    id: row.id, runId: row.runId, name: row.name, mimeType: row.mimeType, size: row.byteSize, createdAt: row.createdAt,
    downloadPath: `/assistant/files/${row.id}/download`,
  };
}

/** Files an Agent run made for the person who started it; nobody else can list or download them. */
export class AgentFileService {
  constructor(private readonly runtime: Runtime) {}

  async create(actor: Actor, runId: string, file: { name: string; mimeType: string; content: Buffer }): Promise<AgentFileView> {
    if (file.content.length > MAX_FILE_BYTES) throw new DomainError(400, 'AGENT_FILE_TOO_LARGE', '生成的文件超过 10 MiB');
    return tenantTransaction(this.runtime, actor, 'agent', 'agent.file.create', async tx => {
      const [run] = await tx.select({ actorId: runs.actorId }).from(runs).where(and(eq(runs.tenantId, actor.tenantId), eq(runs.id, runId)));
      if (!run || run.actorId !== actor.personId) throw new DomainError(404, 'run_not_found', 'Agent 任务不存在');
      const existing = await tx.select({ id: agentFiles.id }).from(agentFiles).where(and(eq(agentFiles.tenantId, actor.tenantId), eq(agentFiles.runId, runId)));
      if (existing.length >= MAX_FILES_PER_RUN) throw new DomainError(409, 'AGENT_FILE_LIMIT', `每次回答最多生成 ${MAX_FILES_PER_RUN} 个文件`);
      const [row] = await tx.insert(agentFiles).values({
        tenantId: actor.tenantId, runId, ownerId: actor.personId,
        name: file.name, mimeType: file.mimeType, byteSize: file.content.length, content: file.content,
      }).returning();
      return toView(row!);
    });
  }

  async listForRun(actor: Actor, runId: string): Promise<AgentFileView[]> {
    const rows = await moduleReadDatabase(this.runtime).select({
      id: agentFiles.id, runId: agentFiles.runId, name: agentFiles.name, mimeType: agentFiles.mimeType, byteSize: agentFiles.byteSize, createdAt: agentFiles.createdAt,
    }).from(agentFiles).where(and(
      eq(agentFiles.tenantId, actor.tenantId), eq(agentFiles.runId, runId), eq(agentFiles.ownerId, actor.personId),
    )).orderBy(asc(agentFiles.createdAt));
    return rows.map(toView);
  }

  async download(actor: Actor, fileId: string): Promise<{ name: string; mimeType: string; content: Buffer }> {
    const [row] = await moduleReadDatabase(this.runtime).select().from(agentFiles).where(and(
      eq(agentFiles.tenantId, actor.tenantId), eq(agentFiles.id, fileId), eq(agentFiles.ownerId, actor.personId),
    ));
    if (!row) throw new DomainError(404, 'AGENT_FILE_NOT_FOUND', '文件不存在或已过期清理');
    return { name: row.name, mimeType: row.mimeType, content: row.content };
  }
}

async function created(context: AgentToolContext, view: AgentFileView) {
  await context.emit('file_created', { fileId: view.id, name: view.name, size: view.size });
  return {
    fileId: view.id, name: view.name, size: view.size,
    note: '文件已生成，用户可在本条回答下方下载。不要自行编写下载链接；如需修改，重新生成一个新文件。',
  };
}

export function createAgentFileContribution(files: AgentFileService): AgentContribution {
  return {
    owner: 'agent',
    scopes: [],
    skills: [],
    tools: [
      {
        name: 'agent_create_word_document',
        contractVersion: CONTRACT_VERSION,
        action: 'create_word_document',
        scopes: ALL_SCOPES,
        description: '把整理好的内容生成为 Word（.docx）文件供用户下载，例如周报、纪要、方案、验收清单。文件只对当前用户可见，不改变任何业务数据。',
        inputSchema: wordInputSchema,
        available: async () => true,
        execute: async (context, input) => {
          const parsed = wordInputSchema.parse(input);
          await context.checkpoint();
          return created(context, await files.create(context.actor, context.run.id, {
            name: withExtension(parsed.fileName, '.docx'), mimeType: DOCX_MIME, content: markdownToDocx(parsed.title, parsed.markdown),
          }));
        },
      },
      {
        name: 'agent_create_presentation',
        contractVersion: CONTRACT_VERSION,
        action: 'create_presentation',
        scopes: ALL_SCOPES,
        description: '把内容生成为 PowerPoint（.pptx，16:9）演示文稿供用户下载，例如周报汇报、项目复盘、方案评审；自动生成封面，每页一个标题加要点，可附表格与演讲者备注。文件只对当前用户可见，不改变任何业务数据。',
        inputSchema: presentationInputSchema,
        available: async () => true,
        execute: async (context, input) => {
          const parsed = presentationInputSchema.parse(input);
          await context.checkpoint();
          return created(context, await files.create(context.actor, context.run.id, {
            name: withExtension(parsed.fileName, '.pptx'), mimeType: PPTX_MIME,
            content: buildPptx({ title: parsed.title, ...(parsed.subtitle ? { subtitle: parsed.subtitle } : {}), slides: parsed.slides }),
          }));
        },
      },
      {
        name: 'agent_create_spreadsheet',
        contractVersion: CONTRACT_VERSION,
        action: 'create_spreadsheet',
        scopes: ALL_SCOPES,
        description: '把表格数据生成为 Excel（.xlsx）文件供用户下载，例如任务清单、排期表、工时统计；每个工作表一行表头，可多个工作表。文件只对当前用户可见，不改变任何业务数据。',
        inputSchema: spreadsheetInputSchema,
        available: async () => true,
        execute: async (context, input) => {
          const parsed = spreadsheetInputSchema.parse(input);
          await context.checkpoint();
          const fileName = withExtension(parsed.fileName, '.xlsx');
          return created(context, await files.create(context.actor, context.run.id, {
            name: fileName, mimeType: XLSX_MIME, content: buildXlsx(fileName.replace(/\.xlsx$/, ''), parsed.sheets),
          }));
        },
      },
    ],
  };
}
