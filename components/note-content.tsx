import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { memo, type ComponentProps } from 'react';
import type { Note, NoteSource } from '@/lib/types';

export function groupNotes<T extends Note>(notes: T[], key: (note: T) => string) {
  // A valid YouTube ID can be "constructor".
  const groups: Record<string, T[]> = Object.create(null);
  for (const note of notes) (groups[key(note)] ??= []).push(note);
  return Object.entries(groups);
}

export const noteSources = {
  chat: { label: 'AI Message', color: 'bg-blue-100 text-blue-700' },
  takeaways: { label: 'Takeaways', color: 'bg-green-100 text-green-700' },
  transcript: { label: 'Transcript', color: 'bg-purple-100 text-purple-700' },
  custom: { label: 'Custom', color: 'bg-gray-100 text-gray-700' },
} satisfies Record<NoteSource, { label: string; color: string }>;

const components: Components = {
  p: ({ children }) => <p className="mb-2 last:mb-0 whitespace-pre-wrap">{children}</p>,
  ul: ({ children }) => <ul className="list-disc list-inside space-y-1 mb-2 last:mb-0">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal list-inside space-y-1 mb-2 last:mb-0">{children}</ol>,
  li: ({ children }) => <li className="whitespace-pre-wrap">{children}</li>,
  a: ({ children, href, ...props }) => (
    <a href={href} className="text-primary hover:text-primary/80 underline decoration-1 underline-offset-2"
      target="_blank" rel="noopener noreferrer" {...props}>{children}</a>
  ),
  code: ({ inline, className, children, ...props }: ComponentProps<'code'> & { inline?: boolean }) => inline
    ? <code className="bg-background/80 px-1 py-0.5 rounded text-xs" {...props}>{children}</code>
    : <pre className="bg-background/70 p-3 rounded-lg overflow-x-auto text-xs space-y-2">
        <code className={className} {...props}>{children}</code>
      </pre>,
  blockquote: ({ children }) => <blockquote className="border-l-4 border-muted-foreground/30 pl-4 italic">{children}</blockquote>,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  h1: ({ children }) => <h1 className="text-base font-semibold mb-2">{children}</h1>,
  h2: ({ children }) => <h2 className="text-sm font-semibold mb-1">{children}</h2>,
  h3: ({ children }) => <h3 className="text-sm font-medium mb-1">{children}</h3>,
};

export const NoteContent = memo(function NoteContent({ note, bodyClass }: { note: Note; bodyClass: string }) {
  const text = note.text ?? '';
  const selection = note.metadata?.selectedText?.trim();
  const [first, ...rest] = text.split(/\n{2,}/);
  const quote = selection || first;
  const body = selection
    ? (text.startsWith(selection) ? text.slice(selection.length).trimStart() : text)
    : rest.join('\n\n');
  return (
    <>
      {quote && (
        <div className="border-l-2 border-primary/40 pl-3 py-1 rounded-r text-sm text-foreground/90 leading-relaxed">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{quote}</ReactMarkdown>
        </div>
      )}
      {body && (
        <div className={bodyClass}>
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{body}</ReactMarkdown>
        </div>
      )}
    </>
  );
});
