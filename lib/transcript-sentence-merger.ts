import { normalizeTranscript } from './topic-utils';
import type { TranscriptSegment } from './types';
import { normalizeWhitespace } from './quote-matcher';

const extension = /^(?:com|org|net|edu|gov|co|io|ai|dev|txt|pdf|jpg|png|gif|doc|zip|html|js|ts)(?:[\s,;!?]|$)/i;
const abbreviation = /(?:dr|mr|mrs|ms|vs|etc|inc|ltd|jr|sr)$/i;

function internalPeriod(text: string, i: number) {
  return (/\d/.test(text.charAt(i - 1)) && /\d/.test(text.charAt(i + 1))) ||
    extension.test(text.slice(i + 1)) || abbreviation.test(text.slice(0, i));
}

// Only the fragments before the first and after the last break can carry over.
function sentenceBounds(text: string) {
  let first = text.length, last = 0;
  for (const match of text.matchAll(/[.!?。！？‼⁇⁈]/g)) {
    const i = match.index;
    if (match[0] === '.' && internalPeriod(text, i)) continue;
    first = Math.min(first, i);
    last = i + 1;
  }
  return { first, last };
}

function wordCount(text: string) {
  return text.match(/\S+/g)?.length ?? 0;
}

// Keep each timed caption intact, even when it contains the end of one sentence
// and the start of the next. There is no timestamp for the break inside a caption.
function sentenceGroups(captions: TranscriptSegment[]) {
  const groups: TranscriptSegment[][] = [];
  let start: number | undefined;
  let prefix = '';
  captions.forEach((caption, i) => {
    const text = (prefix + (caption.text || '')).trim();
    prefix = '';
    if (!text) return;

    start ??= i;
    const { first, last } = sentenceBounds(text);
    if (!last) return;
    const finishesPrevious = start < i && wordCount(text.slice(0, first)) <= 2;
    if (finishesPrevious || wordCount(text.slice(last)) <= 2) {
      groups.push(captions.slice(start, i + 1));
      start = undefined;
      // A short tail can inform the next boundary. Its words already belong to this caption.
      if (!finishesPrevious && last < text.length) prefix = text.slice(last).trim() + ' ';
    }
  });
  if (start !== undefined) groups.push(captions.slice(start));
  return groups;
}

// Bound unpunctuated captions so a single click never selects a whole talk.
function splitLongSentence(group: TranscriptSegment[]) {
  const result: TranscriptSegment[] = [];
  let parts: string[] = [];
  let words = 0;
  let duration = 0;
  let elapsed = 0;

  function flush(end: number) {
    result.push({ text: normalizeWhitespace(parts.join(' ')), start: group[end - parts.length].start, duration });
    parts = [];
    words = duration = elapsed = 0;
  }

  group.forEach((segment, i) => {
    const count = wordCount(segment.text || '');
    const seconds = Math.max(segment.duration || 0, 0);
    if (parts.length && (elapsed + seconds > 24 || words + count > 80 || parts.length >= 20)) {
      flush(i);
    }
    parts.push(segment.text);
    words += count;
    elapsed += seconds;
    duration += segment.duration;
  });
  flush(group.length);
  return result;
}

// Automatic captions stay on screen while the next line appears. Their own words end where it starts.
export function withoutOverlaps(captions: TranscriptSegment[]) {
  const rows = captions.slice();
  let next: number | undefined;
  for (let i = rows.length - 1; i >= 0; i--) {
    const { start, duration } = rows[i];
    // Lines that start together share the end of the last one.
    if (rows[i + 1]?.start > start) next = rows[i + 1].start;
    if (next !== undefined && next > start && start + duration > next) rows[i] = { ...rows[i], duration: next - start };
  }
  return rows;
}

export function mergeTranscriptSegmentsIntoSentences(captions: TranscriptSegment[]) {
  const sentences = sentenceGroups(withoutOverlaps(captions ?? [])).flatMap(splitLongSentence);
  // Adding up durations can leave a rounding error, and the same video must always give the same captions.
  return withoutOverlaps(sentences);
}

export function ensureMergedFormat(transcript: TranscriptSegment[]) {
  if (!Array.isArray(transcript)) return [];
  transcript = transcript.filter(row => typeof row?.text === 'string');
  if (!transcript.length) return transcript;
  const sample = transcript.slice(0, 100);
  const ratio = sample.filter(segment => /[.!?。！？‼⁇⁈]$/.test(segment.text?.trim() || '')).length / sample.length;
  const average = sample.reduce((sum, segment) => sum + (segment.text?.length || 0), 0) / sample.length;
  if (ratio > 0.8 || (ratio >= 0.15 && average > 40)) {
    // Some old rows hold their times as text.
    return withoutOverlaps(transcript.map(row => ({ ...row, start: Number(row.start), duration: Number(row.duration) })));
  }
  return mergeTranscriptSegmentsIntoSentences(normalizeTranscript(transcript));
}
