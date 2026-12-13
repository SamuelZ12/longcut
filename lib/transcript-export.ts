import { formatClock } from './timestamp-utils';
import type { TranscriptSegment, Topic } from '@/lib/types';
import { normalizeWhitespace } from './quote-matcher';

export type TranscriptExportFormat = 'txt' | 'srt' | 'csv';
export type TranscriptExportMode = 'original' | 'translated' | 'bilingual';

interface TranscriptExportOptions {
  format: TranscriptExportFormat;
  exportMode?: TranscriptExportMode;
  translatedTranscript?: string[];
  includeSpeakers?: boolean;
  includeTimestamps?: boolean;
  videoTitle?: string;
  videoAuthor?: string;
  topics?: Topic[];
}

type Caption = TranscriptSegment & { speaker?: unknown; speaker_label?: unknown };

function speakerName(segment: Caption): string {
  const name = [segment?.speaker, segment?.speaker_label]
    .find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
  return name?.trim() ?? '';
}

export function hasSpeakerMetadata(transcript: Caption[]) {
  return transcript.some(segment => speakerName(segment) !== '');
}

function clock(seconds: number) {
  return formatClock(Math.max(0, seconds), true);
}

function subtitleClock(seconds: number) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  return clock(ms / 1000) + ',' + String(ms % 1000).padStart(3, '0');
}

function topicTitle({ start, duration }: Caption, topics: Topic[]) {
  return topics.find(topic => topic.segments.some(range => {
    const overlap = Math.min(start + duration, range.end) - Math.max(start, range.start);
    return overlap > Math.min(duration, range.end - range.start) * 0.3;
  }))?.title;
}

function csv(value: string) {
  const text = value.replace(/\r\n?|\n/g, ' ').trim();
  return /[",]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

type Row = { number: number; caption: Caption; speaker: string; text: string; translation: string };
type Column = { name: string; enabled?: boolean; read: (row: Row) => string };
type Writer = { lines: string[]; separator: string; type: string; write: (row: Row) => string };
const plain = 'text/plain;charset=utf-8';

function writer(options: TranscriptExportOptions, speakers: boolean): Writer {
  const { format, includeTimestamps, videoTitle, videoAuthor } = options;
  const bilingual = options.exportMode === 'bilingual';
  if (format === 'csv') {
    const topics = options.topics ?? [];
    // The same columns determine both the header and each caption's values.
    const columns: Column[] = [
      { name: 'start_time', enabled: includeTimestamps, read: row => clock(row.caption.start) },
      { name: 'end_time', enabled: includeTimestamps, read: row => clock(row.caption.start + row.caption.duration) },
      { name: 'speaker', enabled: speakers, read: row => row.speaker },
      { name: 'text', enabled: true, read: row => row.text },
      { name: 'translated_text', enabled: bilingual, read: row => row.translation },
      { name: 'topic', enabled: topics.length > 0, read: row => topicTitle(row.caption, topics) ?? '' },
    ];
    const fields = columns.filter(column => column.enabled);
    return {
      type: 'text/csv;charset=utf-8', separator: '\n', lines: [fields.map(field => field.name).join(',')],
      write: row => fields.map(field => csv(field.read(row))).join(','),
    };
  }

  const content = ({ speaker, text }: Row) => (speaker && speaker.replace(/[\r\n]\s*/g, ' ') + ': ') + text;
  if (format === 'srt') {
    return {
      type: plain, separator: '\n\n', lines: [],
      write(row) {
        const { start, duration } = row.caption;
        const timing = subtitleClock(start) + ' --> ' + subtitleClock(start + duration);
        const block = [String(row.number), timing, content(row)];
        if (bilingual) block.push(row.translation);
        return block.join('\n');
      },
    };
  }

  const lines: string[] = [];
  if (videoTitle) lines.push(videoTitle.trim());
  if (videoAuthor) lines.push('by ' + videoAuthor.trim());
  if (lines.length) lines.push('');
  const prefix = includeTimestamps ? (time: number) => '[' + clock(time) + '] ' : () => '';
  const indent = ' '.repeat(prefix(0).length);
  return {
    type: plain, separator: '\n', lines,
    write(row) {
      const line = prefix(row.caption.start) + content(row);
      return bilingual ? [line, indent + row.translation, ''].join('\n') : line;
    },
  };
}

export function createTranscriptExport(transcript: Caption[], options: TranscriptExportOptions) {
  if (!Array.isArray(transcript) || !transcript.length) throw new Error('Transcript is empty.');
  const { format, videoTitle, translatedTranscript } = options;
  const mode = options.exportMode || 'original';
  const speakers = !!options.includeSpeakers && hasSpeakerMetadata(transcript);
  const { lines, separator, type, write } = writer(options, speakers);
  transcript.forEach((caption, i) => {
    const original = normalizeWhitespace(caption.text ?? '');
    if (!original) return;
    const translation = normalizeWhitespace(translatedTranscript?.[i] || original);
    const text = mode === 'translated' ? translation : original;
    const speaker = speakers ? speakerName(caption) : '';
    lines.push(write({ number: i + 1, caption, speaker, text, translation }));
  });

  const parts = ['longcut-transcript'];
  if (videoTitle) parts.push(videoTitle.toLowerCase().replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, ''));
  if (mode !== 'original') parts.push(mode);
  const body = lines.join(separator);
  return { blob: new Blob([body], { type }), filename: parts.join('-') + '.' + format };
}
