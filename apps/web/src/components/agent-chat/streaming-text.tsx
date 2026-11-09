import { useEffect, useRef, useState } from 'react';
import type { ComponentProps } from 'react';
import { MarkdownRender } from '@douyinfe/semi-ui';

/**
 * Reveals `text` a few characters per tick so streamed deltas read as typing rather than jumps.
 * The pace follows the backlog: a large delta catches up within about half a second. Ticks are
 * kept coarser than animation frames because every reveal re-renders the Markdown.
 */
function useRevealedText(text: string): string {
  const [shown, setShown] = useState(() => text.length);
  const target = useRef(text.length);
  target.current = text.length;

  useEffect(() => {
    if (shown >= text.length) {
      if (shown > text.length) setShown(text.length);
      return;
    }
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setShown(text.length);
      return;
    }
    const tick = window.setTimeout(() => {
      setShown(current => Math.min(target.current, current + Math.max(3, Math.ceil((target.current - current) / 12))));
    }, 40);
    return () => window.clearTimeout(tick);
  }, [shown, text.length]);

  return text.slice(0, shown);
}

export function StreamingText({ text, markdownProps }: { text: string; markdownProps?: Partial<ComponentProps<typeof MarkdownRender>> }) {
  const revealed = useRevealedText(text);
  return <div className="semi-ai-chat-dialogue-content semi-ai-chat-dialogue-content-no-bubble agent-chat__streaming">
    <MarkdownRender format="md" raw={revealed} {...markdownProps} />
  </div>;
}
