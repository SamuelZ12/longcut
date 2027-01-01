import { listOrEmpty } from '@/lib/fields';
import type { Topic, TranscriptSegment } from '@/lib/types';
import { buildTranscriptIndex, findTextInTranscript, type TranscriptIndex } from '@/lib/quote-matcher';
import { parseTimestampRange } from '@/lib/timestamp-utils';

type TopicSegment = Topic['segments'][number];
type QuoteMatch = NonNullable<ReturnType<typeof findTextInTranscript>>;

/** The fields sameCaptions and the receipts check, and nothing else a browser may have added. */
export function captionFields(captions: TranscriptSegment[]) {
  return captions.map(({ text, start, duration }) => ({ text, start, duration }));
}

export function sameCaptions(active: TranscriptSegment[], saved: TranscriptSegment[]) {
  return Array.isArray(saved) && saved.length === active.length && active.every(({ text, start, duration }, i) =>
    text === saved[i]?.text && start === Number(saved[i].start) && duration === Number(saved[i].duration));
}

export const MAX_VIDEO_SECONDS = 24 * 60 * 60;

/** The length of the video, or where its last caption ends if no source gave one. */
export function videoLength(seconds: unknown, transcript: TranscriptSegment[]) {
  const known = Math.round(Number(seconds));
  const length = known > 0 ? known
    : Math.ceil(transcript.reduce((end, row) => Math.max(end, Number(row.start) + Number(row.duration) || 0), 0));
  return Math.min(length, MAX_VIDEO_SECONDS);
}

// When no model returned highlights, placeholders were saved instead: "Highlights from 00:05-09:09" until 2026-12-31,
// and "Part 1" or "Full Video" until April 2026. A later video can really have parts.
const firstRealParts = Date.parse('2026-04-02');

export function isFillerTitle(title: unknown, createdAt: string | null | undefined) {
  if (typeof title !== 'string') return false;
  return /^Highlights from \d+:\d{2}-\d+:\d{2}$/.test(title)
    || (/^(?:Part \d+|Full Video)$/.test(title) && Date.parse(createdAt ?? '') < firstRealParts);
}

export function isFiller(topics: unknown, createdAt: string | null | undefined) {
  return Array.isArray(topics) && topics.length > 0 && topics.every(topic => isFillerTitle(topic?.title, createdAt));
}

function finiteNumber(value: unknown) {
  if (typeof value === 'string' && value.trim()) value = Number(value);
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

// Older cached rows can store times as strings. Keep only rows with both
// endpoints (or a start and duration) and preserve their original order.
function timedRows<Row extends { start: number }, Result>(
  rows: Row[] | null | undefined, field: keyof Row, convert: (row: Row, start: number, value: number) => Result,
): Result[] {
  return listOrEmpty(rows).flatMap(row => {
    const start = finiteNumber(row?.start);
    const value = finiteNumber(row?.[field]);
    if (start === undefined || value === undefined) return [];
    return [convert(row, start, value)];
  });
}

export function normalizeTranscript(transcript: TranscriptSegment[] | null | undefined): TranscriptSegment[] {
  return timedRows(transcript, 'duration', (row, start, duration) => ({ text: String(row.text ?? ''), start, duration }));
}

function normalizeSegments(segments: TopicSegment[]): TopicSegment[] {
  return timedRows(segments, 'end', (row, start, end) => ({
    ...row, start, end,
    startSegmentIdx: finiteNumber(row.startSegmentIdx),
    endSegmentIdx: finiteNumber(row.endSegmentIdx),
    startCharOffset: finiteNumber(row.startCharOffset),
    endCharOffset: finiteNumber(row.endCharOffset),
  }));
}

// Highlights saved before captions ended at the next line run past their quote. Move each saved clip edge
// by as much as its caption shrank.
export function clipsWithinCaptions(topics: Topic[], saved: TranscriptSegment[], captions: TranscriptSegment[]): Topic[] {
  function moved(time: number, index?: number, offset?: number) {
    const before = saved[index ?? -1];
    const after = captions[index ?? -1];
    const place = before && time - before.start;
    if (!before || !after || before.duration <= after.duration || place < 0 || place > before.duration + 0.01) return time;
    // An offset inside the caption was turned into a time by its share of the text.
    const inside = !!offset && offset < after.text.length;
    return after.start + (inside ? place * after.duration / before.duration : Math.min(place, after.duration));
  }
  return topics.map(topic => Array.isArray(topic.segments) ? {
    ...topic, segments: topic.segments.map(segment => {
      if (!segment) return segment;
      const start = moved(Number(segment.start), segment.startSegmentIdx, segment.startCharOffset);
      const end = moved(Number(segment.end), segment.endSegmentIdx, segment.endCharOffset);
      return end > start ? { ...segment, start, end } : segment;
    }),
  } : topic);
}

function timeAt({ text, start, duration }: TranscriptSegment, offset: number) {
  if (!text || duration <= 0) return start;
  return start + duration * (Math.max(0, Math.min(offset, text.length)) / text.length);
}

function matchedSegment(transcript: TranscriptSegment[], match: QuoteMatch, text: string): TopicSegment {
  const { startSegmentIdx, endSegmentIdx, startCharOffset, endCharOffset } = match;
  const last = transcript[endSegmentIdx];
  const start = timeAt(transcript[startSegmentIdx], startCharOffset);
  let end = timeAt(last, endCharOffset);
  if (!Number.isFinite(end) || end <= start) end = last.start + last.duration;
  if (end <= start) end = start + Math.max(5, last.duration);
  return {
    start, end, text: text.trim(), startSegmentIdx, endSegmentIdx, startCharOffset, endCharOffset,
    hasCompleteSentences: match.matchStrategy !== 'fuzzy-ngram',
  };
}

function indexAt(transcript: TranscriptSegment[], time: number) {
  for (const [i, segment] of transcript.entries()) {
    if (time < segment.start) return Math.max(0, i - 1);
    if (time <= segment.start + segment.duration) return i;
  }
  return transcript.length - 1;
}

function segmentForRange(transcript: TranscriptSegment[], quote: Topic['quote']): TopicSegment {
  const range = typeof quote?.timestamp === 'string' && parseTimestampRange(quote.timestamp);
  let first = 0;
  let last = 0;
  let start = transcript[0].start;
  let end: number;
  if (range) {
    first = indexAt(transcript, range.start);
    last = Math.max(first, indexAt(transcript, range.end));
    const a = transcript[first];
    const b = transcript[last];
    start = Math.max(a.start, Math.min(range.start, a.start + a.duration));
    const minEnd = start + Math.max(5, b.duration);
    end = Math.min(b.start + b.duration, Math.max(range.end, minEnd));
    if (end <= start) end = minEnd;
  } else {
    // Legacy topics without a usable quote or timestamp play the first minute.
    while (last < transcript.length - 1 && transcript[last].start + transcript[last].duration - start < 60) last++;
    end = transcript[last].start + transcript[last].duration;
  }
  const text = (range && quote?.text) || transcript.slice(first, last + 1).map(segment => segment.text).join(' ');
  return {
    start, end, text: text.trim(), startSegmentIdx: first, endSegmentIdx: last,
    startCharOffset: 0, endCharOffset: transcript[last].text.length, hasCompleteSentences: false,
  };
}

export function hydrateTopicsWithTranscript(
  topics: Topic[] | null | undefined,
  transcript: TranscriptSegment[] | null | undefined,
): Topic[] {
  if (!Array.isArray(topics) || !topics.length) return [];
  const captions = normalizeTranscript(transcript);
  let index: TranscriptIndex | undefined;

  function recover(quote: Topic['quote']) {
    if (quote?.text) {
      index ??= buildTranscriptIndex(captions);
      const match = findTextInTranscript(index, quote.text, { minSimilarity: 0.75 });
      if (match) return matchedSegment(captions, match, quote.text);
    }
    return segmentForRange(captions, quote);
  }

  return topics.map(topic => {
    const segments = normalizeSegments(topic?.segments);
    if (captions.length && !segments.length) segments.push(recover(topic.quote));
    const seconds = segments.reduce((sum, segment) => sum + Math.max(0, segment.end - segment.start), 0);
    const duration = seconds > 0 ? Math.round(seconds) : topic.duration ?? 0;
    return { ...topic, segments, duration };
  });
}
