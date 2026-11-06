import { describe, expect, it } from 'vitest';
import type { ResourceRef } from '../src/resources.js';
import {
  markdownPlainText,
  markdownResourceLink,
  markdownResourceUrl,
  markdownResources,
  parseMarkdownResourceUrl,
  removeMarkdownResource,
} from '../src/markdown.js';

const mentionId = '11111111-1111-4111-8111-111111111111';
const attachmentId = '22222222-2222-4222-8222-222222222222';
const documentId = '33333333-3333-4333-8333-333333333333';
const person: ResourceRef = { owner: 'identity', type: 'person', contractVersion: 1, id: mentionId };
const attachment: ResourceRef = { owner: 'collaboration', type: 'attachment', contractVersion: 1, id: attachmentId };
const document: ResourceRef = { owner: 'collaboration', type: 'document', contractVersion: 1, id: documentId };

describe('Markdown resource references', () => {
  it('maps historical links deterministically and extracts only rendered Markdown links', () => {
    const markdown = [
      `请处理 [**研发成员**](mention:${mentionId}) 和 [设计稿][asset]。`,
      '',
      `[asset]: attachment:${attachmentId}`,
      '',
      `\`[内联代码](mention:${mentionId})\``,
      '',
      '```md',
      `[代码块](attachment:${attachmentId})`,
      '```',
      '',
      `<a href="document:${documentId}">原始 HTML</a>`,
    ].join('\n');

    const resources = markdownResources(markdown);

    expect(resources).toEqual([
      expect.objectContaining({ resource: person, label: '研发成员' }),
      expect.objectContaining({ resource: attachment, label: '设计稿' }),
    ]);
    expect(resources.map(resource => markdown.slice(resource.start, resource.end))).toEqual([
      `[**研发成员**](mention:${mentionId})`,
      '[设计稿][asset]',
    ]);
    expect(parseMarkdownResourceUrl(`document:${documentId}`)).toEqual(document);
  });

  it('writes qualified canonical links while reading legacy links unchanged', () => {
    const mention = markdownResourceLink(person, '研发 [成员]');
    const markdown = `${mention}\n\n\`[代码](mention:${mentionId})\``;

    expect(markdownResourceUrl({ owner: 'work', type: 'issue', contractVersion: 1, id: 'release/1' }))
      .toBe('resource:work:issue:1:release%2F1');
    expect(parseMarkdownResourceUrl(`resource:work:issue:1:release%2F1`))
      .toEqual({ owner: 'work', type: 'issue', contractVersion: 1, id: 'release/1' });
    expect(parseMarkdownResourceUrl(`mention:${mentionId}`)).toEqual(person);
    expect(markdownPlainText(markdown)).toBe(`@研发 [成员]\n\n[代码](mention:${mentionId})`);
    expect(markdownResourceLink(person, '@@研发成员')).toBe(`[@研发成员](resource:identity:person:1:${mentionId})`);
    expect(removeMarkdownResource(markdown, person)).toBe(`\n\n\`[代码](mention:${mentionId})\``);
  });

  it('rejects malformed resource URLs and ignores unsafe destinations', () => {
    expect(parseMarkdownResourceUrl('resource:work:issue:1:release/1')).toBeNull();
    expect(parseMarkdownResourceUrl('resource:work:issue:1:release%2f1')).toBeNull();
    expect(parseMarkdownResourceUrl('resource:work:issue:0:release')).toBeNull();
    expect(parseMarkdownResourceUrl('resource:work:issue:1:%E0%A4%A')).toBeNull();
    expect(parseMarkdownResourceUrl('mention:not-a-uuid')).toBeNull();
    expect(markdownResources('[恶意链接](javascript:alert(1))')).toEqual([]);
    expect(markdownResources(`<a href="${markdownResourceUrl(document)}">不可信 HTML</a>`)).toEqual([]);
  });
});
