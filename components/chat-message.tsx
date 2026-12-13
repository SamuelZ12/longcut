"use client";

import { Fragment, memo, useState, type ReactNode, type MouseEvent } from "react";
import { ChatMessage, Citation, NoteInput } from "@/lib/types";
import { CHAT_CITATION_LIMIT } from '@/lib/schemas';
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Tooltip } from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { CopyButton } from './copy-button';
import { RefreshCw, Bookmark, Download, Play, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatMinutes, parseTimestamp } from "@/lib/timestamp-utils";
import { normalizeTimestampSources } from "@/lib/timestamp-normalization";

interface ChatMessageProps {
  message: ChatMessage;
  onTimestampClick: (seconds: number, citation?: Citation) => void;
  onRetry?: (messageId: string) => void;
  onSaveNote?: (payload: NoteInput) => Promise<void>;
}

function MessageImage({ url }: { url: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3 max-w-sm">
      <Dialog open={open} onOpenChange={setOpen}>
        <button
          onClick={() => setOpen(true)}
          className="group relative overflow-hidden rounded-xl cursor-zoom-in hover:opacity-90 transition-opacity w-full"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={url}
            alt="AI-generated cheatsheet"
            className="w-full h-auto rounded-xl border border-slate-200 shadow-sm"
          />
          <div className="absolute inset-0 bg-black/0 group-hover:bg-black/5 transition-colors rounded-xl" />
        </button>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-auto">
          <DialogHeader>
            <DialogTitle>Generated Cheatsheet</DialogTitle>
          </DialogHeader>
          <div className="flex justify-center items-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={url}
              alt="AI-generated cheatsheet"
              className="w-full h-auto rounded-lg"
            />
          </div>
          <DialogFooter>
            <a
              href={url}
              download="longcut-cheatsheet.png"
              className="inline-flex items-center gap-2 px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors"
            >
              <Download className="h-4 w-4" />
              Download
            </a>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function MessageAction({ icon: Icon, label, onClick }: {
  icon: LucideIcon; label: string; onClick: () => void;
}) {
  return (
    <Tooltip label={<p className="text-xs">{label}</p>}>
      <Button variant="ghost" size="sm" onClick={onClick}
        className="h-7 px-2 text-muted-foreground hover:text-foreground">
        <Icon className="h-4 w-4" />
      </Button>
    </Tooltip>
  );
}

function stopSelection(event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
}

function Timestamp({ timestamp, end, onClick }: {
  timestamp: string; end?: number; onClick: () => void;
}) {
  return (
    <Tooltip delayDuration={0} disableHoverableContent sideOffset={5}
      className="p-2 z-[100] pointer-events-none"
      label={<div className="font-semibold text-xs whitespace-nowrap">
        {timestamp}{end !== undefined && ` - ${formatMinutes(end)}`}
      </div>}>
      <span className="inline-block ml-1 align-baseline">
        <button
          type="button"
          onMouseDown={stopSelection}
          onClick={event => { stopSelection(event); onClick(); }}
          className={cn(
            "inline-flex items-center gap-1 px-2 py-0.5 rounded-full",
            "bg-gray-500/10 hover:bg-gray-500/20 dark:bg-gray-400/10 dark:hover:bg-gray-400/20",
            "text-gray-600 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300",
            "text-xs font-medium transition-all duration-200",
            "cursor-pointer select-none align-baseline",
            "border border-gray-200/50 dark:border-gray-700/50",
            "text-[11px]"
          )}
          style={{ pointerEvents: 'auto', userSelect: 'none' }}
          aria-label={`Jump to ${timestamp}`}
        >
          <Play className="w-3 h-3 fill-current" />
          <span>{timestamp}</span>
        </button>
      </span>
    </Tooltip>
  );
}

function nearestCitation(citations: Citation[], seconds: number) {
  let best: Citation | undefined;
  let distance = Infinity;
  for (const citation of citations) {
    const diff = Math.abs(citation.start - seconds);
    if (diff <= 6 && diff < distance) {
      best = citation;
      distance = diff;
    }
  }
  return best;
}

function replyText({ message: { citations = [] }, onTimestampClick }: ChatMessageProps) {
  const byNumber = new Map(citations.filter(c => c.number).map(c => [c.number, c]));
  const cite = (c: Citation) => (
    <Timestamp timestamp={formatMinutes(c.start)} end={c.end} onClick={() => onTimestampClick(c.start, c)} />
  );

  function numbered(label: string) {
    const numbers = label.split(',').map(n => parseInt(n, 10)).filter(Number.isFinite);
    if (!numbers.length) return null;
    return (
      <span className="inline-block">
        {numbers.map((number, index) => {
          const citation = byNumber.get(number);
          return (
            <Fragment key={index}>
              {index > 0 && <span className="text-xs"> </span>}
              {citation ? cite(citation) : <span className="text-xs text-muted-foreground">[{number}]</span>}
            </Fragment>
          );
        })}
      </span>
    );
  }

  function timestamps(label: string) {
    const buttons: ReactNode[] = [];
    for (const [index, time] of normalizeTimestampSources([label], { limit: CHAT_CITATION_LIMIT }).entries()) {
      const seconds = parseTimestamp(time);
      if (seconds === null) continue;
      const citation = nearestCitation(citations, seconds);
      if (index > 0) {
        buttons.push(<span key={index} className="text-xs text-muted-foreground px-1 align-baseline">,</span>);
      }
      buttons.push(
        <Fragment key={time}>
          {citation ? cite(citation) : <Timestamp timestamp={time} onClick={() => onTimestampClick(seconds)} />}
        </Fragment>
      );
    }
    if (buttons.length < 2) return buttons[0];
    return <span className="inline-flex flex-wrap items-center gap-1 align-baseline">{buttons}</span>;
  }

  function render(text: string) {
    // Replace only innermost citation labels, keeping surrounding prose.
    const parts: ReactNode[] = [];
    let from = 0;
    for (const match of text.matchAll(/\[((?:[\d:hms,\s/;–—-]|and|to)+)\]/gi)) {
      const label = match[1];
      const group = /^[\d,\s]+$/.test(label) ? numbered(label) : timestamps(label);
      if (!group) continue;
      parts.push(text.slice(from, match.index), <Fragment key={match.index}>{group}</Fragment>);
      from = match.index + match[0].length;
    }
    parts.push(text.slice(from));
    return parts;
  }

  return (children: ReactNode) => {
    if (typeof children === 'string') return render(children);
    if (!Array.isArray(children)) return children;
    return children.map((child, i) => typeof child === 'string' ? <span key={i}>{render(child)}</span> : child);
  };
}

// Playback updates the surrounding tabs several times per second. Keep completed
// Markdown answers intact until the message or its actions actually change.
export const ChatMessageComponent = memo(function ChatMessageComponent(props: ChatMessageProps) {
  const { message, onSaveNote, onRetry } = props;
  const { id, content, role, imageUrl, timestamp } = message;
  if (role === 'user') {
    return (
      <div className="py-2 w-fit max-w-[80%] ml-auto mb-8">
        <Card className="p-5 rounded-2xl bg-primary/5 border-0 shadow-none">
          <p className="text-sm whitespace-pre-wrap">{content}</p>
        </Card>
      </div>
    );
  }

  const withCitations = replyText(props);
  return (
    <div className="py-2 w-full">
      <div className="w-full py-1">
        <div className="prose dark:prose-invert max-w-none text-sm [&>*:last-child]:mb-0">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              p: ({ children }) => <p className="mb-2 last:mb-0">{withCitations(children)}</p>,
              ul: ({ children }) => <ul className="list-disc list-inside mb-2 last:mb-0">{children}</ul>,
              ol: ({ children }) => <ol className="list-decimal list-inside mb-2 last:mb-0">{children}</ol>,
              li: ({ children }) => <li className="mb-1 last:mb-0">{withCitations(children)}</li>,
              code: ({ className, children, ...props }) => {
                const match = /language-(\w+)/.exec(className || '');
                return match ? (
                  <pre className="bg-background/50 p-2 rounded overflow-x-auto mb-2">
                    <code className={className} {...props}>
                      {children}
                    </code>
                  </pre>
                ) : (
                  <code className="bg-background/50 px-1 py-0.5 rounded text-xs" {...props}>
                    {children}
                  </code>
                );
              },
              strong: ({ children }) => <strong className="font-semibold">{withCitations(children)}</strong>,
              em: ({ children }) => <em className="italic">{withCitations(children)}</em>,
              blockquote: ({ children }) => (
                <blockquote className="border-l-4 border-muted-foreground/30 pl-4 italic mb-2">
                  {withCitations(children)}
                </blockquote>
              ),
              h1: ({ children }) => <h1 className="text-lg font-bold mb-2">{withCitations(children)}</h1>,
              h2: ({ children }) => <h2 className="text-base font-semibold mb-2">{withCitations(children)}</h2>,
              h3: ({ children }) => <h3 className="text-sm font-semibold mb-2">{withCitations(children)}</h3>,
            }}
          >
            {message.content}
          </ReactMarkdown>
        </div>
        {imageUrl && <MessageImage url={imageUrl} />}
        <div className="flex items-center gap-0 mt-2 mb-3">
          <CopyButton text={content} size="sm" className="h-7 px-2 text-muted-foreground hover:text-foreground" />
          {onSaveNote && (
            <MessageAction icon={Bookmark} label="Save note" onClick={() => onSaveNote({
              text: content, source: 'chat', sourceId: id,
              metadata: { chat: { messageId: id, role, timestamp: timestamp?.toISOString() } },
            })} />
          )}
          {onRetry && <MessageAction icon={RefreshCw} label="Retry" onClick={() => onRetry(id)} />}
        </div>
      </div>
    </div>
  );
});
