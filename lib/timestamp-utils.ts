const pad = (value: number) => Math.floor(value).toString().padStart(2, '0');

// Prompts omit the leading zero hour. Downloads use a fixed-width clock.
export function formatClock(seconds: number, includeHours = false) {
  const parts = [pad((seconds % 3600) / 60), pad(seconds % 60)];
  if (includeHours || seconds >= 3600) parts.unshift(pad(seconds / 3600));
  return parts.join(':');
}

// Chat and highlight ranges use minutes even for videos longer than an hour.
export function formatMinutes(seconds: number) {
  return `${pad(seconds / 60)}:${pad(seconds % 60)}`;
}

// Both minute labels and three-part clocks occur in stored quotes and model output.
export const timestampSource = String.raw`(?:\d{1,2}:\d{1,2}|\d{1,4}):\d{1,2}`;
// A comma or space can end one label and start the next.
const TIMESTAMP_REGEX = new RegExp(String.raw`(?:^|\s|[\[(,])(${timestampSource})(?=([\]),]|\s|$))`, 'g');
const timestampPattern = new RegExp(`^${timestampSource}$`);
const STRICT_TIMESTAMP_RANGE_REGEX = new RegExp(String.raw`^\[?(${timestampSource})-(${timestampSource})\]?$`);

export function parseTimestamp(timestamp: string): number | null {
  if (!timestampPattern.test(timestamp)) return null;
  const [seconds, minutes, hours] = timestamp.split(':').map(Number).reverse();
  // Minute labels can span a day. Clocks with hours roll over at 60 minutes.
  if (hours >= 24 || minutes >= 1440 || (hours !== undefined && minutes >= 60) || seconds >= 60) return null;
  return (hours ?? 0) * 3600 + minutes * 60 + seconds;
}

export function extractTimestamps(text: string) {
  const timestamps = [];
  for (const match of text.matchAll(TIMESTAMP_REGEX)) {
    const seconds = parseTimestamp(match[1]);
    if (seconds !== null) timestamps.push({ text: match[0] + match[2], seconds, index: match.index });
  }
  return timestamps;
}

export function parseTimestampRange(range: string) {
  const match = range && range.trim().match(STRICT_TIMESTAMP_RANGE_REGEX);
  if (!match) return null;
  const start = parseTimestamp(match[1]);
  const end = parseTimestamp(match[2]);
  if (start === null || end === null || end <= start) return null;
  return { start, end };
}
