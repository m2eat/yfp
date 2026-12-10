import { z } from 'zod';
import type { ResourceRef } from '@yfp/contracts';
import type { AgentContribution } from './agent-contributions.js';
import type { CommandDefinition } from './commands.js';
import type { FeishuDocumentArchive } from './feishu-document-archive.js';

const CONTRACT_VERSION = 1;

const archiveInput = z.object({
  title: z.string().trim().min(1).max(200),
  markdown: z.string().trim().min(1).max(100_000),
  folderToken: z.string().trim().regex(/^[A-Za-z0-9_-]{6,200}$/).optional()
    .describe('目标云空间文件夹 token（来自文件夹链接 /drive/folder/<token>）；省略时存入用户“我的空间”根目录'),
}).strict();

/** Archiving runs with the person's own Feishu authorization after they confirm the prepared title and content. */
export function createFeishuCommands(archive: FeishuDocumentArchive): CommandDefinition[] {
  const archiveDocument: CommandDefinition<z.infer<typeof archiveInput>, { documentId: string; url: string | null }> = {
    name: 'feishu.archive_document',
    owner: 'feishu',
    risk: 'confirm',
    irreversible: '飞书文档已经创建，不会撤回',
    input: archiveInput,
    tool: {
      name: 'feishu_archive_document',
      action: 'archive_document',
      scopes: ['identity.personal', 'work.project', 'reports.team'],
      description: '把整理好的内容（如会议纪要、周报、分析结论、计划）以 Markdown 存档为用户本人飞书云空间中的新文档；准备后需用户确认才创建。只写入你在 markdown 中给出的内容，标题应简洁明确。',
      available: async () => Boolean(process.env.FEISHU_APP_ID?.trim()),
      pending: { note: '尚未创建；需用户在界面确认后才会写入飞书。请告知用户去确认，不要声称已经存档。' },
    },
    async preview(actor, input) {
      await archive.requireConnected(actor);
      return {
        subject: personRef(actor.personId),
        summary: `在你的飞书云空间${input.folderToken ? '指定文件夹' : ''}创建文档「${input.title}」（约 ${input.markdown.length} 字）`,
      };
    },
    async execute(actor, input) {
      const document = await archive.archive(actor, input);
      return {
        result: { documentId: document.documentId, url: document.url },
        subject: { owner: 'feishu', type: 'document', id: document.url ?? document.documentId, contractVersion: CONTRACT_VERSION },
        summary: `已在飞书创建文档「${document.title}」${document.url ? '' : `（文档 ID：${document.documentId}）`}`,
      };
    },
  };
  return [archiveDocument];
}

/** Feishu's Agent contribution; its archiving tool is generated from feishu.archive_document. */
export function createFeishuAgentContribution(): AgentContribution {
  return { owner: 'feishu', scopes: [], skills: [], tools: [] };
}

function personRef(personId: string): ResourceRef {
  return { owner: 'identity', type: 'person', id: personId, contractVersion: 1 };
}
