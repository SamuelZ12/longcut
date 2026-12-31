"use client";

import { memo, useEffect, useMemo, useRef, useState, useCallback, type CSSProperties, type ReactNode, type ReactElement } from "react";
import { resolveWhileActive } from '@/lib/promise-utils';
import type { TranscriptSegment, Topic, Citation, TranslationRequestHandler, NoteInput, NoteMetadata } from "@/lib/types";
import { cn, topicColors, formatDuration } from "@/lib/utils";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Eye, EyeOff, ChevronDown, Download, Loader2, Search, ChevronUp, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipProvider } from "@/components/ui/tooltip";
import { Badge } from "@/components/ui/badge";
import { SelectionActions, type ExplainSelection } from "@/components/selection-actions";

interface TranscriptViewerProps {
  onExplain: ExplainSelection;
  transcript: TranscriptSegment[];
  selectedTopic: Topic | null;
  onTimestampClick: (seconds: number) => void;
  currentTime?: number;
  topics?: Topic[];
  citationHighlight?: Citation | null;
  visible?: boolean;
  onTakeNoteFromSelection?: (payload: NoteInput) => void;
  videoId?: string;
  selectedLanguage?: string | null;
  onRequestTranslation?: TranslationRequestHandler;
  onRequestExport?: () => void;
  exportButtonState?: {
    tooltip?: string;
    disabled?: boolean;
    badgeLabel?: string;
    isLoading?: boolean;
  };
}

type Match = { index: number; from: number; to: number };

// iPhones type curly quotes and captions use straight ones. The length stays the same, so matches keep their place.
const searchable = (text: string) => text.toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"');

function search(transcript: TranscriptSegment[], query: string) {
  const matches: Match[] = [];
  const rows = new Map<number, Match[]>();
  if (!query.trim()) return { matches, rows };
  const needle = searchable(query);
  transcript.forEach(({ text }, index) => {
    const line = searchable(text);
    for (let from = line.indexOf(needle); from !== -1; from = line.indexOf(needle, from + 1)) {
      const match = { index, from, to: from + needle.length };
      const row = rows.get(index) ?? [];
      row.push(match);
      rows.set(index, row);
      matches.push(match);
    }
  });
  return { matches, rows };
}

function currentCaption(transcript: TranscriptSegment[], time: number) {
  // Overlapping captions prefer the latest start, retaining the first on ties.
  let current = -1;
  if (time === 0) return current;
  transcript.forEach(({ start, duration }, index) => {
    if (start <= time && time < start + duration && (current < 0 || start > transcript[current].start)) current = index;
  });
  return current;
}

const hitStyle = {
  backgroundColor: 'hsl(48, 100%, 80%)', color: 'black', padding: '0 1px', borderRadius: '2px',
};
const activeStyle = { ...hitStyle, backgroundColor: 'hsl(40, 100%, 50%)', color: 'white' };

function highlightStyle(citation: boolean, color: string | null): CSSProperties | undefined {
  if (citation) return {
    backgroundColor: 'hsl(48, 100%, 85%)', padding: '1px 3px', borderRadius: '3px',
    boxShadow: '0 0 0 1px hsl(48, 100%, 50%, 0.3)',
  };
  if (color) return { backgroundColor: `hsl(${color} / 0.2)`, padding: '0 2px', borderRadius: '2px' };
}

type Highlight = { from: number; to: number; style?: CSSProperties };

function searchHighlights(hits: Match[], active?: Match): Highlight[] {
  // A character can belong to two search hits. Give the active one its full
  // range and render each character of the original caption exactly once.
  let cursor = 0;
  return hits.map(hit => {
    const from = Math.max(hit.from, cursor);
    const beforeActive = active?.index === hit.index && hit.from < active.from;
    cursor = beforeActive ? Math.min(hit.to, active.from) : hit.to;
    return { from, to: cursor, style: hit === active ? activeStyle : hitStyle };
  });
}

function mark(text: string, ranges: Highlight[]) {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const { from, to, style } of ranges) {
    if (from > cursor) parts.push(<span key={parts.length} className="">{text.substring(cursor, from)}</span>);
    const fragment = text.substring(from, to);
    if (fragment || !text.length) {
      parts.push(<span key={parts.length} className="text-foreground" style={style}>{fragment}</span>);
    }
    cursor = to;
  }
  if (cursor < text.length) parts.push(<span key={parts.length} className="">{text.substring(cursor)}</span>);
  return parts;
}

function highlightedLines(
  transcript: TranscriptSegment[], results: ReturnType<typeof search>, active: number,
  segments: Topic['segments'], style?: CSSProperties,
) {
  const indexed = segments.filter(s => s.startSegmentIdx !== undefined && s.endSegmentIdx !== undefined);
  return transcript.map(({ text, start, duration }, index) => {
    const hits = results.rows.get(index);
    if (hits) return mark(text, searchHighlights(hits, results.matches[active]));

    const range = indexed.find(s => s.startSegmentIdx! <= index && index <= s.endSegmentIdx!);
    if (!range) {
      // Older topics have no caption indices. Highlight a majority overlap by time.
      if (indexed.length || !segments.some(s =>
        Math.min(start + duration, s.end) - Math.max(start, s.start) > duration / 2
      )) return text;
    }
    const from = range?.startSegmentIdx === index ? range.startCharOffset ?? 0 : 0;
    const to = range?.endSegmentIdx === index ? range.endCharOffset ?? text.length : text.length;
    return mark(text, [{ from, to, style }]);
  });
}

type CaptionProps = {
  segment: TranscriptSegment;
  index: number;
  content: ReactNode;
  current: boolean;
  language: string | null;
  translate?: TranslationRequestHandler;
  seek: TranscriptViewerProps['onTimestampClick'];
  register: (index: number, element: HTMLDivElement | null) => void;
};

const Caption = memo(function Caption({ segment, index, content, current, language, translate, seek, register }: CaptionProps) {
  const [retry, setRetry] = useState(0);
  const [translation, setTranslation] = useState<{ text: string } | 'failed' | null>(null);
  useEffect(() => {
    if (!language || !translate || !segment.text.trim()) return;
    setTranslation(null);
    const request = translate(segment.text, `transcript:${index}:${language}`, 'transcript');
    return resolveWhileActive(request.then(text => ({ text })), 'failed' as const, setTranslation);
  }, [index, language, segment.text, translate, retry]);

  const pending = translation === null && translate && segment.text.trim();
  const failed = translation === 'failed';
  const emphasis = current ? "text-foreground font-medium" : "text-muted-foreground";
  return (
    <div
      data-segment-index={index}
      ref={element => register(index, element)}
      className={cn(
        "group relative px-2.5 py-1.5 rounded-xl transition-all duration-200 cursor-pointer hover:bg-slate-50",
        language !== null && "space-y-1",
      )}
      onClick={() => { if (!window.getSelection()?.toString()) seek(segment.start); }}
    >
      <p className={cn("text-sm leading-relaxed", emphasis, language !== null && "opacity-90")}>{content}</p>
      {language !== null && (
        <div className="flex items-start gap-2">
          <p className={cn("text-sm leading-relaxed flex-1", emphasis)}>
            {pending ? (
              <span className="text-muted-foreground italic">Translating...</span>
            ) : failed ? (
              <span className="text-red-500/70 italic text-xs">Translation failed</span>
            ) : translation?.text || (
              <span className="text-muted-foreground/50 italic">Translation pending...</span>
            )}
          </p>
          {failed && (
            <button
              onClick={event => { event.stopPropagation(); setRetry(value => value + 1); }}
              className="text-xs text-blue-500 hover:text-blue-600 underline shrink-0"
            >
              Retry
            </button>
          )}
        </div>
      )}
    </div>
  );
});

function Hint({ children, label, className, text = 'text-xs' }: {
  children: ReactElement; label: string; className?: string; text?: string;
}) {
  return <Tooltip side="bottom" className={className} label={<p className={text}>{label}</p>}>{children}</Tooltip>;
}

function Marker({ label, color, className }: { label: string; color: string | null; className?: string }) {
  return (
    <Hint label={label} className={className} text="text-[11px]">
      <div className="h-2.5 w-2.5 rounded-full cursor-help"
        style={{ backgroundColor: color ? `hsl(${color})` : undefined }} />
    </Hint>
  );
}

const directions = [{ step: -1, Icon: ChevronUp }, { step: 1, Icon: ChevronDown }];

export function TranscriptViewer({
  transcript,
  selectedTopic,
  onTimestampClick,
  currentTime = 0,
  topics = [],
  citationHighlight,
  visible = true,
  onExplain,
  onTakeNoteFromSelection,
  videoId,
  selectedLanguage = null,
  onRequestTranslation,
  onRequestExport,
  exportButtonState,
}: TranscriptViewerProps) {
  const scrollViewportRef = useRef<HTMLDivElement>(null);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const register = useCallback((index: number, node: HTMLDivElement | null) => { rows.current[index] = node; }, []);
  const [scroll, setScroll] = useState<'auto' | 'manual' | 'paused'>('auto');
  const autoScroll = scroll === 'auto';
  const ignoreScrollUntil = useRef(0);

  const [searchQuery, setSearchQuery] = useState<string | null>(null);
  const [currentResultIndex, setCurrentResultIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const isSearchOpen = searchQuery !== null;
  const results = useMemo(() => search(transcript, searchQuery ?? ''), [transcript, searchQuery]);
  const searchResults = results.matches;

  const colorFor = useMemo(() => topicColors(videoId), [videoId]);
  const selectedTopicIndex = topics.findIndex(topic => topic.id === selectedTopic?.id);
  const selectedTopicColor = selectedTopicIndex >= 0 ? colorFor(selectedTopicIndex) : null;
  const isCitation = !!citationHighlight || !!selectedTopic?.isCitationReel;
  const lines = useMemo(() => highlightedLines(
    transcript, results, currentResultIndex,
    citationHighlight ? [citationHighlight] : selectedTopic?.segments ?? [],
    highlightStyle(isCitation, selectedTopicColor),
  ), [transcript, results, currentResultIndex, citationHighlight, selectedTopic, selectedTopicColor, isCitation]);
  const current = currentCaption(transcript, currentTime);
  const lastActive = useRef(-1);

  const scrollTo = useCallback((index: number) => {
    const viewport = scrollViewportRef.current;
    const row = rows.current[index];
    if (!viewport || !row) return;
    const bounds = viewport.getBoundingClientRect();
    const top = row.getBoundingClientRect().top - bounds.top + viewport.scrollTop - bounds.height / 3;
    ignoreScrollUntil.current = Date.now() + 800;
    requestAnimationFrame(() => viewport.scrollTo({ top: Math.max(0, top), behavior: 'smooth' }));
  }, []);

  useEffect(() => {
    const viewport = scrollViewportRef.current;
    if (!viewport || !autoScroll) return;
    const pause = () => { if (Date.now() > ignoreScrollUntil.current) setScroll('paused'); };
    viewport.addEventListener('scroll', pause);
    return () => viewport.removeEventListener('scroll', pause);
  }, [autoScroll]);

  const lastJump = useRef<typeof citationHighlight>(undefined);
  useEffect(() => {
    // Remember spoken lines while hidden, but measure only a visible panel.
    if (current >= 0) lastActive.current = current;
    const viewport = scrollViewportRef.current;
    if (!visible || !viewport) return;
    const changed = (lastJump.current ?? null) !== (citationHighlight ?? null);
    const target = changed && citationHighlight && rows.current[citationHighlight.startSegmentIdx];
    lastJump.current = citationHighlight;
    if (target) {
      ignoreScrollUntil.current = Date.now() + 800;
      viewport.scrollTo({ top: target.offsetTop - viewport.clientHeight / 3, behavior: 'smooth' });
      return;
    }
    const row = rows.current[lastActive.current];
    if (changed || !autoScroll || !row || currentTime <= 0) return;
    const bounds = viewport.getBoundingClientRect();
    const { top } = row.getBoundingClientRect();
    if (top < bounds.top + bounds.height * 0.25 || top > bounds.top + bounds.height * 0.4) scrollTo(lastActive.current);
  }, [currentTime, current, autoScroll, scrollTo, citationHighlight, visible]);

  function jumpToCurrent() {
    setScroll('auto');
    scrollTo(lastActive.current);
  }

  useEffect(() => {
    if (!isSearchOpen) return;
    const timer = setTimeout(() => searchInputRef.current?.focus(), 100);
    return () => clearTimeout(timer);
  }, [isSearchOpen]);

  useEffect(() => {
    setCurrentResultIndex(0);
    if (searchResults.length) scrollTo(searchResults[0].index);
  }, [searchResults, scrollTo]);

  function navigateSearch(step: number) {
    const count = searchResults.length;
    if (!count) return;
    const next = (currentResultIndex + step + count) % count;
    setCurrentResultIndex(next);
    scrollTo(searchResults[next].index);
  }

  const selectionMetadata = useCallback((range: Range) => {
    const metadata: NoteMetadata = {};
    const row = range.startContainer.parentElement?.closest<HTMLElement>('[data-segment-index]');
    const index = Number(row?.dataset.segmentIndex);
    const segment = transcript[index];
    if (segment) {
      const { start, duration } = segment;
      const end = start + duration;
      metadata.transcript = { start, end, segmentIndex: index, topicId: selectedTopic?.id };
      metadata.timestampLabel = `${formatDuration(start)} - ${formatDuration(end)}`;
    }
    if (selectedTopic?.title) metadata.selectionContext = selectedTopic.title;
    return metadata;
  }, [transcript, selectedTopic]);

  const toggle = autoScroll
    ? { variant: 'default' as const, Icon: Eye, label: 'Auto', click: () => setScroll('manual') }
    : { variant: 'outline' as const, Icon: EyeOff, label: 'Manual', click: jumpToCurrent };

  return (
    <TooltipProvider delayDuration={300}>
      <div className="h-full max-h-full flex flex-col overflow-hidden">
        <div className="px-5 py-1.5 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60 shadow-[0_4px_6px_-1px_rgba(0,0,0,0.03)] h-11 flex items-center">
          <div className="flex items-center justify-between gap-3 w-full">
            {isSearchOpen ? (
              <div className="flex items-center gap-2 w-full animate-in fade-in slide-in-from-right-5 duration-200">
                <Search className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                <Input
                  ref={searchInputRef}
                  placeholder="Search transcript..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                    if (e.key === 'Enter') navigateSearch(1);
                    if (e.key === 'Escape') setSearchQuery(null);
                  }}
                  className="h-7 text-xs border-0 bg-transparent focus-visible:ring-0 px-1 shadow-none"
                />
                <div className="flex items-center gap-1 shrink-0">
                  <span className="text-[10px] text-muted-foreground mr-1 whitespace-nowrap">
                     {searchResults.length > 0 ? `${currentResultIndex + 1}/${searchResults.length}` : '0/0'}
                  </span>
                  {directions.map(({ step, Icon }) => (
                    <Button key={step} variant="ghost" size="icon" className="h-6 w-6"
                      onClick={() => navigateSearch(step)} disabled={!searchResults.length}>
                      <Icon className="h-3.5 w-3.5" />
                    </Button>
                  ))}
                  <Button variant="ghost" size="icon" className="h-6 w-6 hover:bg-red-50 hover:text-red-600"
                    onClick={() => setSearchQuery(null)}>
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-1.5">
                  {selectedTopic && !selectedTopic.isCitationReel && (
                    <Marker label={selectedTopic.title} color={selectedTopicColor} className="max-w-[180px]" />
                  )}
                  {isCitation && (
                    <Marker label={selectedTopic?.isCitationReel ? 'Cited Clips' : 'AI Chat Citation'} color="48, 100%, 50%" />
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Hint label="Search transcript">
                    <Button variant="ghost" size="sm" onClick={() => setSearchQuery("")}
                      className="h-6 w-6 p-0 rounded-full hover:bg-slate-100">
                      <Search className="h-3.5 w-3.5 text-slate-500" />
                    </Button>
                  </Hint>
                  <Button variant={toggle.variant} size="sm" onClick={toggle.click} className="text-[11px] h-6 shadow-none">
                    <toggle.Icon className="w-2.5 h-2.5 mr-1" />
                    {toggle.label}
                  </Button>
                  {onRequestExport && (
                    <Hint label={exportButtonState?.tooltip ?? "Export transcript"}>
                      <Button variant="outline" size="sm" onClick={onRequestExport} disabled={exportButtonState?.disabled}
                        className="h-6 gap-1.5 rounded-full border-slate-200 text-[11px] shadow-none transition hover:border-slate-300 hover:bg-white/80">
                        {exportButtonState?.isLoading
                          ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          : <Download className="h-3.5 w-3.5" />}
                        <span>Export</span>
                        {exportButtonState?.badgeLabel && (
                          <Badge variant="outline"
                            className="ml-0.5 rounded-full border-blue-200 bg-blue-50 px-1.5 py-0 text-[9px] font-semibold uppercase tracking-wide text-blue-700">
                            {exportButtonState.badgeLabel}
                          </Badge>
                        )}
                      </Button>
                    </Hint>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {scroll === 'paused' && currentTime > 0 && (
          <div className="absolute top-14 left-1/2 -translate-x-1/2 z-10 animate-in fade-in slide-in-from-top-2 duration-300">
            <Button
              size="sm"
              onClick={jumpToCurrent}
              className="shadow-lg bg-primary/95 hover:bg-primary text-[11px]"
            >
              <ChevronDown className="w-3.5 h-3.5 mr-1 animate-bounce" />
              Jump to Current
            </Button>
          </div>
        )}

        <ScrollArea className="flex-1 min-h-0" viewportRef={scrollViewportRef}>
          <div className="p-6 space-y-1">
            <SelectionActions
              containerRef={scrollViewportRef}
              onExplain={onExplain}
              onTakeNote={onTakeNoteFromSelection}
              getMetadata={selectionMetadata}
              source="transcript"
            />
            {transcript.length === 0 && (
              <div className="text-center py-8 text-muted-foreground text-sm">No transcript available</div>
            )}
            {transcript.map((segment, index) => (
              <Caption
                key={index}
                segment={segment}
                index={index}
                content={lines[index]}
                current={index === current}
                language={selectedLanguage}
                translate={onRequestTranslation}
                seek={onTimestampClick}
                register={register}
              />
            ))}
          </div>
        </ScrollArea>
      </div>
    </TooltipProvider>
  );
}
