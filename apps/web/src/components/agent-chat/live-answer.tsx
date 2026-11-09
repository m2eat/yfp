import { useEffect, useRef, useState } from 'react';
import type { ComponentProps } from 'react';
import { MarkdownRender } from '@douyinfe/semi-ui';
import { IconBulb, IconChevronDown } from '@douyinfe/semi-icons';
import type { AssistantRunStepView } from '@yfp/contracts';
import { StreamingText } from './streaming-text';
import { toolLabel, ToolActivity } from './tool-activity';
import './live-answer.css';

/** One piece of a streamed answer, in the order the model produced it. */
export type StreamPart =
  | { kind: 'thinking'; text: string; startedAt: number; endedAt: number | null }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; step: AssistantRunStepView };

type MarkdownProps = Partial<ComponentProps<typeof MarkdownRender>>;

/** Seconds since `since`, ticking once a second while `active`. */
function useElapsed(since: number, until: number | null, active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return Math.max(0, Math.round(((until ?? now) - since) / 1_000));
}

/** The model's reasoning: open while it thinks, folded to "已思考 N 秒" once it moves on. */
export function ThinkingBlock({ text, startedAt, endedAt, active }: { text: string; startedAt: number; endedAt: number | null; active: boolean }) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? active;
  const seconds = useElapsed(startedAt, endedAt, active);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active && open && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [active, open, text]);
  return <section className={`agent-thinking${open ? ' is-open' : ''}${active ? ' is-active' : ''}`} aria-label="Agent 思考过程">
    <button aria-expanded={open} className="agent-thinking__summary" onClick={() => setChoice(!open)} type="button">
      <IconBulb className="agent-thinking__icon" />
      <span className={active ? 'agent-shimmer' : undefined}>{active ? '思考中' : '已思考'}</span>
      <span className="agent-thinking__time">{seconds > 0 ? `${seconds} 秒` : active ? '' : '不到 1 秒'}</span>
      <IconChevronDown className="agent-thinking__chevron" />
    </button>
    {open && text ? <div className="agent-thinking__body" ref={body}><MarkdownRender format="md" raw={text} /></div> : null}
  </section>;
}

/** The status line under a running answer: always visible, naming what the Agent is doing right now. */
export function GeneratingIndicator({ label }: { label: string }) {
  return <div className="agent-generating" role="status">
    <span className="agent-generating__dots" aria-hidden="true"><i /><i /><i /></span>
    <span className="agent-shimmer">{label}</span>
  </div>;
}

function phaseLabel(parts: StreamPart[], queued: boolean): string {
  if (queued) return '正在排队…';
  const last = parts.at(-1);
  const running = parts.findLast(part => part.kind === 'tool' && part.step.status === 'running');
  if (running?.kind === 'tool') return `正在${toolLabel(running.step.toolName)}…`;
  if (!last) return '正在准备…';
  if (last.kind === 'thinking') return '正在思考…';
  if (last.kind === 'tool') return '正在整理结果…';
  return '正在生成中…';
}

type Group = { kind: 'thinking' | 'text'; index: number; part: StreamPart } | { kind: 'tools'; index: number; steps: AssistantRunStepView[] };

/** Consecutive tool calls read as one block, like a single step of the answer. */
function groupParts(parts: StreamPart[]): Group[] {
  const groups: Group[] = [];
  parts.forEach((part, index) => {
    const previous = groups.at(-1);
    if (part.kind === 'tool') {
      if (previous?.kind === 'tools') previous.steps.push(part.step);
      else groups.push({ kind: 'tools', index, steps: [part.step] });
    } else groups.push({ kind: part.kind, index, part });
  });
  return groups;
}

/** A running answer: thinking, tool calls and text interleaved as they stream, with a status line beneath. */
export function LiveAnswer({ parts, queued, markdownProps }: { parts: StreamPart[]; queued: boolean; markdownProps?: MarkdownProps }) {
  const groups = groupParts(parts);
  return <div className="agent-live">
    {groups.map((group, position) => {
      const latest = position === groups.length - 1;
      if (group.kind === 'tools') return <ToolActivity key={group.index} live steps={group.steps} />;
      const part = group.part;
      if (part.kind === 'thinking') return <ThinkingBlock active={latest} endedAt={part.endedAt} key={group.index} startedAt={part.startedAt} text={part.text} />;
      if (part.kind === 'text') return <StreamingText key={group.index} markdownProps={markdownProps} text={part.text} />;
      return null;
    })}
    <GeneratingIndicator label={phaseLabel(parts, queued)} />
  </div>;
}
