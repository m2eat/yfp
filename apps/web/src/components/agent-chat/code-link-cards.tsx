import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { IconBranch, IconClose, IconCode, IconFile, IconGit, IconGithubLogo, IconGitlabLogo, IconIssueStroked } from '@douyinfe/semi-icons';
import type { CodeLinkPreview, CodePlatformId } from '@yfp/contracts';
import { extractLinkUrls } from '@yfp/contracts';
import { workApi } from '@/lib/work-api';
import { formatDate } from '@/lib/format';
import './code-link-cards.css';

/** What resolving a link needs from the surrounding assistant: the session's CSRF token and the project in scope, if any. */
export const CodeLinkContext = createContext<{ csrfToken: string; projectId: string | null } | null>(null);

export const platformNames: Record<CodePlatformId, string> = { github: 'GitHub', gitlab: 'GitLab', gitea: 'Gitea' };
export const pullStates = {
  open: { label: '打开', tone: 'is-open' },
  merged: { label: '已合并', tone: 'is-merged' },
  closed: { label: '已关闭', tone: 'is-closed' },
} as const;

export function PlatformIcon({ provider }: { provider: CodePlatformId }) {
  if (provider === 'github') return <IconGithubLogo />;
  if (provider === 'gitlab') return <IconGitlabLogo />;
  return <IconGit />;
}

export function KindIcon({ preview }: { preview: CodeLinkPreview }) {
  if (preview.kind === 'pull') return <IconGit />;
  if (preview.kind === 'commit') return <IconCode />;
  if (preview.kind === 'issue') return <IconIssueStroked />;
  if (preview.kind === 'file') return <IconFile />;
  return <PlatformIcon provider={preview.provider} />;
}

function pullWord(provider: CodePlatformId) {
  return provider === 'gitlab' ? '合并请求' : '拉取请求';
}

export function cardTitle(preview: CodeLinkPreview): string {
  if (preview.kind === 'pull') return preview.pull?.title || `${pullWord(preview.provider)} ${preview.provider === 'gitlab' ? '!' : '#'}${preview.number}`;
  if (preview.kind === 'commit') return preview.commit?.summary || `提交 ${preview.ref?.slice(0, 10)}`;
  if (preview.kind === 'issue') return `Issue #${preview.number}`;
  if (preview.kind === 'file') return preview.path || preview.ref || preview.repository;
  return preview.repository;
}

function CardBody({ preview }: { preview: CodeLinkPreview }): ReactNode {
  const meta: ReactNode[] = [];
  if (preview.kind === 'pull' && preview.pull) {
    const state = preview.pull.draft && preview.pull.state === 'open' ? { label: '草稿', tone: 'is-draft' } : pullStates[preview.pull.state];
    meta.push(<span className={`code-link-card__state ${state.tone}`} key="state">{state.label}</span>);
    meta.push(<span key="number">{preview.provider === 'gitlab' ? '!' : '#'}{preview.number}</span>);
    if (preview.pull.author) meta.push(<span key="author">{preview.pull.author}</span>);
    if (preview.pull.headBranch) {
      meta.push(<span className="code-link-card__branch" key="branch" title={`${preview.pull.headBranch} → ${preview.pull.targetBranch}`}>
        <IconBranch size="small" />{preview.pull.headBranch} → {preview.pull.targetBranch}
      </span>);
    }
    const at = preview.pull.mergedAt ?? preview.pull.closedAt ?? preview.pull.openedAt;
    if (at) meta.push(<span key="at">{preview.pull.mergedAt ? '合并于' : preview.pull.closedAt ? '关闭于' : '打开于'} {formatDate(at)}</span>);
  } else if (preview.kind === 'commit') {
    meta.push(<code key="sha">{(preview.commit?.sha ?? preview.ref ?? '').slice(0, 10)}</code>);
    if (preview.commit?.author) meta.push(<span key="author">{preview.commit.author}</span>);
    if (preview.commit?.committedAt) meta.push(<span key="at">{formatDate(preview.commit.committedAt)}</span>);
  } else if (preview.kind === 'file') {
    if (preview.ref) meta.push(<span className="code-link-card__branch" key="ref"><IconBranch size="small" />{preview.ref}</span>);
  } else if (preview.kind === 'repository' && preview.defaultBranch) {
    meta.push(<span className="code-link-card__branch" key="branch"><IconBranch size="small" />{preview.defaultBranch}</span>);
  }
  return <>
    {meta.length > 0 ? <span className="code-link-card__meta">{meta}</span> : null}
    {preview.issues.length > 0 ? <span className="code-link-card__issues">
      关联工作项：{preview.issues.map(issue => <span key={issue.id} title={issue.title}>{issue.key} {issue.title}</span>)}
    </span> : null}
    {preview.error ? <span className="code-link-card__error">{preview.error}</span> : null}
  </>;
}

/** One link as a card: platform, repository and project, then what the link points at. */
export function CodeLinkCard({ preview, onDismiss }: { preview: CodeLinkPreview; onDismiss?: () => void }) {
  return <div className="code-link-card">
    <a className="code-link-card__link" href={preview.url} rel="noreferrer" target="_blank">
      <span className={`code-link-card__icon is-${preview.kind}`}><KindIcon preview={preview} /></span>
      <span className="code-link-card__text">
        <span className="code-link-card__source">
          <PlatformIcon provider={preview.provider} />
          {platformNames[preview.provider]} · {preview.repository}
          {preview.projectName ? <span className="code-link-card__project"> · {preview.projectName}</span> : null}
        </span>
        <span className="code-link-card__title" title={cardTitle(preview)}>{cardTitle(preview)}</span>
        <CardBody preview={preview} />
      </span>
    </a>
    {onDismiss ? <button aria-label="不显示此卡片" className="code-link-card__dismiss" onClick={onDismiss} type="button"><IconClose size="small" /></button> : null}
  </div>;
}

type CodeLinkOptions = { dismissed?: ReadonlySet<string>; debounceMs?: number };

/** Previews for the code platform links in `text`; links that match no readable repository connection get none. */
export function useCodeLinkPreviews(
  text: string, context: { csrfToken: string; projectId: string | null } | null, { dismissed, debounceMs = 0 }: CodeLinkOptions = {},
): CodeLinkPreview[] {
  const urls = extractLinkUrls(text).filter(url => !dismissed?.has(url));
  const key = urls.join('\n');
  const [settled, setSettled] = useState(key);
  useEffect(() => {
    if (debounceMs <= 0) { setSettled(key); return; }
    const timer = setTimeout(() => setSettled(key), debounceMs);
    return () => clearTimeout(timer);
  }, [key, debounceMs]);
  const settledUrls = debounceMs <= 0 ? urls : settled ? settled.split('\n') : [];
  const query = useQuery({
    queryKey: ['code-links', context?.projectId ?? null, settledUrls],
    queryFn: () => workApi.codeLinkPreviews({ urls: settledUrls, projectId: context?.projectId ?? null }, context!.csrfToken),
    enabled: Boolean(context) && settledUrls.length > 0,
    staleTime: 60_000,
    retry: false,
    placeholderData: keepPreviousData,
  });
  return urls.length === 0 ? [] : (query.data ?? []).filter(preview => urls.includes(preview.url));
}

export function CodeLinkCardList({ previews, onDismiss, className }: {
  previews: CodeLinkPreview[]; onDismiss?: (url: string) => void; className?: string;
}) {
  if (previews.length === 0) return null;
  return <div aria-label="链接卡片" className={`code-link-cards${className ? ` ${className}` : ''}`} role="list">
    {previews.map(preview => <div key={preview.url} role="listitem">
      <CodeLinkCard onDismiss={onDismiss ? () => onDismiss(preview.url) : undefined} preview={preview} />
    </div>)}
  </div>;
}

/** Cards for the code platform links in a sent message, resolved with the surrounding assistant's context. */
export function CodeLinkCards({ text, className }: { text: string; className?: string }) {
  const previews = useCodeLinkPreviews(text, useContext(CodeLinkContext));
  return <CodeLinkCardList className={className} previews={previews} />;
}
