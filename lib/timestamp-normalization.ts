import { formatClock, timestampSource } from './timestamp-utils';

const modelClock = new RegExp(String.raw`^(${timestampSource})\d*$`);

function clock(seconds: number) {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return formatClock(total);
}

function sanitizeTimestamp(value: string): string | null {
  const time = value.match(/\b\d+(?::\d+)+/)?.[0] ??
    value.match(/\b(?:\d+h\s*)?\d+m\s*\d+s/i)?.[0].replace(/[hm]\s*/gi, ':').slice(0, -1);
  const label = time?.match(modelClock)?.[1];
  if (!label) return null;
  // Models use overflow labels such as 02:76 for 03:16. Normalize before playback validation.
  const seconds = label.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  return seconds < 86400 ? formatClock(seconds) : null;
}

function candidates(source: unknown, depth = 0): string[] {
  if (depth > 3 || source == null) return [];
  if (typeof source === 'string') return source.replace(/(\d[hm])\s+(?=\d)/gi, '$1').split(/[,/;]|and|\s+(?=\d)/i);
  if (typeof source === 'number' && Number.isFinite(source)) return [clock(source)];
  if (Array.isArray(source)) return source.flatMap(item => candidates(item, depth + 1));
  if (typeof source !== 'object') return [];

  const { time, timestamp, start } = source as Record<string, unknown>;
  const values = [time, timestamp].filter((v): v is string => typeof v === 'string');
  if (typeof start === 'number') values.push(clock(start));
  return values;
}

export function normalizeTimestampSources(sources: unknown[], { limit = Infinity } = {}) {
  const timestamps = sources.flatMap(source => candidates(source)).map(sanitizeTimestamp).filter(t => t !== null);
  return [...new Set(timestamps)].slice(0, limit);
}
