import { expect, it } from 'vitest';
import { createTranscriptExport } from '@/lib/transcript-export';
import { ensureMergedFormat, mergeTranscriptSegmentsIntoSentences } from '@/lib/transcript-sentence-merger';
import { chatResponseSchema, topicGenerationSchema } from '@/lib/schemas';
import { extractTimestamps, formatMinutes, parseTimestamp, parseTimestampRange } from '@/lib/timestamp-utils';
import { normalizeTimestampSources } from '@/lib/timestamp-normalization';
import { hydrateTopicsWithTranscript } from '@/lib/topic-utils';

const captions = ['Dr. Smith says', 'we should go.', 'A second thought', 'from the group!']
  .map((text, i) => ({ text, start: i * 3, duration: 2 }));

it('merges legacy captions at sentence boundaries without counting gaps as speech', () => {
  expect(ensureMergedFormat(captions)).toEqual([
    { text: 'Dr. Smith says we should go.', start: 0, duration: 4 },
    { text: 'A second thought from the group!', start: 6, duration: 4 },
  ]);
});

it('locates a quoted excerpt that starts and ends inside different captions', () => {
  const quote = { timestamp: '[00:00-00:03]', text: 'Smith says we should' };
  const [topic] = hydrateTopicsWithTranscript([
    { id: 'one', title: 'One', duration: 0, segments: [], quote },
  ], captions);
  expect(topic.duration).toBe(4);
  expect(topic.segments).toEqual([{
    text: quote.text, startSegmentIdx: 0, endSegmentIdx: 1,
    startCharOffset: 4, endCharOffset: 9, hasCompleteSentences: true,
    start: 4 / 7, end: 3 + 18 / 13,
  }]);
});

const transcript = [
  { text: '  First,  point! ', start: 0.125, duration: 1.5, speaker: 'Ada' },
  { text: ' ', start: 2, duration: 0.2 },
  { text: 'Second "point".', start: 3599.9996, duration: 2, speaker_label: 'Lin' },
];

it.each([
  ['txt', 'My test!\nby Talks\n\n[00:00:00] Ada: First, point!\n           Premier point.\n\n[00:59:59] Lin: Second "point".\n           Second "point".\n'],
  ['srt', '1\n00:00:00,125 --> 00:00:01,625\nAda: First, point!\nPremier point.\n\n3\n01:00:00,000 --> 01:00:02,000\nLin: Second "point".\nSecond "point".'],
  ['csv', 'start_time,end_time,speaker,text,translated_text,topic\n00:00:00,00:00:01,Ada,"First, point!",Premier point.,"A, B"\n00:59:59,01:00:01,Lin,"Second ""point"".","Second ""point"".",'],
] as const)('exports bilingual %s with missing translations and empty captions', async (format, content) => {
  const { filename, blob } = createTranscriptExport(transcript, {
    format, includeSpeakers: true, includeTimestamps: true, exportMode: 'bilingual',
    videoTitle: 'My test!', videoAuthor: 'Talks', translatedTranscript: ['Premier point.'],
    topics: [{ id: 'one', title: 'A, B', duration: 1, segments: [{ start: 0, end: 1, text: 'First' }] }],
  });
  expect(filename).toBe('longcut-transcript-my-test-bilingual.' + format);
  expect(blob.type).toBe(format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8');
  expect(await blob.text()).toBe(content);
});

it('keeps the character offset when a quote ends on a caption separator', () => {
  const quote = { timestamp: '[00:00-00:03]', text: 'Smith says ' };
  const [topic] = hydrateTopicsWithTranscript([
    { id: 'one', title: 'One', duration: 0, segments: [], quote },
  ], captions);
  expect(topic.segments[0]).toMatchObject({ endSegmentIdx: 0, endCharOffset: 14, end: 2 });
});

it('deduplicates timestamp sources before applying the display limit', () => {
  expect(normalizeTimestampSources(['0:4, 00:04', { start: 65.2 }, ['1h2m3s', 87]], { limit: 3 }))
    .toEqual(['00:04', '01:05', '01:02:03']);
});

it('keeps names with commas or quotes in one CSV speaker column', async () => {
  const rows = [{ text: 'Hello', start: 0, duration: 1, speaker: 'Doe, "Chris"' }];
  const { blob } = createTranscriptExport(rows, { format: 'csv', includeSpeakers: true });
  expect(await blob.text()).toBe('speaker,text\n"Doe, ""Chris""",Hello');
});

it.each(['\r', '\r\n', '\n'])('keeps %j inside CSV metadata from starting a new record', async newline => {
  const rows = [{ text: 'Hello', start: 0, duration: 1, speaker: 'Dr' + newline + 'Lee' }];
  const { blob } = createTranscriptExport(rows, {
    format: 'csv', includeSpeakers: true,
    topics: [{ id: 'one', title: 'First' + newline + 'step', duration: 1, segments: [{ text: 'Hello', start: 0, end: 1 }] }],
  });
  expect(await blob.text()).toBe('speaker,text,topic\nDr Lee,Hello,First step');
});

it.each([
  [['We are', 'done. Next up', 'is music.']],
  [['Entire sentence. Tail']],
  [['First', 'part. Next', 'line. Last', 'part.']],
  [['Today', 'is done. And the next one', 'begins after lunch.']],
])('keeps the words and timing of a caption that crosses a sentence boundary exactly once (%j)', words => {
  const input = words.map((text, i) => ({ text, start: 3 * i, duration: 3 }));
  const result = mergeTranscriptSegmentsIntoSentences(input);
  expect(result.map(row => row.text).join(' ')).toBe(words.join(' '));
  expect(result.reduce((seconds, row) => seconds + row.duration, 0)).toBe(3 * words.length);
});

it.each([3600, 3905, 6012, 36001, 86399])('round-trips %i seconds through the minute labels sent to AI', seconds => {
  const label = formatMinutes(seconds);
  expect(parseTimestamp(label)).toBe(seconds);
  expect(chatResponseSchema.safeParse({ answer: 'Yes', timestamps: [label] }).success).toBe(true);
  const quote = { timestamp: `[00:03-${label}]`, text: 'Source' };
  expect(topicGenerationSchema.safeParse([{ title: 'Part', quote }]).success).toBe(true);
  expect(parseTimestampRange(`[00:03-${label}]`)).toEqual({ start: 3, end: seconds });
  expect(extractTimestamps(`Source [${label}]`)[0]?.seconds).toBe(seconds);
  expect(parseTimestamp(normalizeTimestampSources([label])[0])).toBe(seconds);
});

it('does not accept overflow in clock components or videos beyond one day', () => {
  for (const bad of ['1:60:12', '24:00:00', '45:60', '1440:01']) expect(parseTimestamp(bad)).toBeNull();
});

it('preserves the hours and minutes of spaced unit labels', () => {
  expect(normalizeTimestampSources(['1h 2m 3s', '1h 2m3s', '4m 5s'])).toEqual(['01:02:03', '04:05']);
});

it.each(['(00:10,00:20)', '00:10 00:20', '[00:10][00:20]'])('finds adjacent timestamps in %s', label => {
  expect(extractTimestamps(label).map(time => time.seconds)).toEqual([10, 20]);
});

it('skips the transcript entirely when there are no topics to hydrate', () => {
  const unread = new Proxy(captions, { get() { throw new Error('read captions'); } });
  expect(hydrateTopicsWithTranscript([], unread)).toEqual([]);
});

it.each(['txt', 'srt'] as const)('keeps a multiline speaker in the same %s cue', async format => {
  const rows = [{ ...captions[0], speaker: '  Dr\r\n\n Lee ' }];
  const { blob } = createTranscriptExport(rows, { format, includeSpeakers: true });
  expect(await blob.text()).toContain('Dr Lee: Dr. Smith says');
});

it.each(['1:0005:30', '1:120:05', '100:60', '1440:00', '9999:59', '24:01:01'])('rejects the entire invalid timestamp %s', label => {
  expect(parseTimestamp(label)).toBeNull();
  expect(chatResponseSchema.safeParse({ answer: 'Yes', timestamps: [label] }).success).toBe(false);
  const quote = { timestamp: `[00:01-${label}]`, text: 'Source' };
  expect(topicGenerationSchema.safeParse([{ title: 'Part', quote }]).success).toBe(false);
});

it('normalizes overflow and reads the first two seconds digits in model replies', () => {
  expect(normalizeTimestampSources(['100:60', '00:010'])).toEqual(['01:41:00', '00:01']);
  expect(normalizeTimestampSources(['1:0005:30', '1:120:05', '1440:00', '9999:59', '24:01:01'])).toEqual([]);
});

it('preserves all minute digits in long unit labels', () => {
  expect(normalizeTimestampSources(['123m 45s', '1439m59s', '1440m01s'])).toEqual(['02:03:45', '23:59:59']);
});

it('uses the trimmed offset for a short tail after a sentence', () => {
  const group = (first: string) => mergeTranscriptSegmentsIntoSentences(
    [first, 'will', 'return.'].map((text, start) => ({ text, start, duration: 1 })));
  expect(group(' Done. I')).toEqual(group('Done. I'));
});

it('ignores malformed unindexed rows before sampling legacy captions', () => {
  const broken = [null, { text: 7 }, ...captions] as typeof captions;
  expect(ensureMergedFormat(broken)).toEqual(ensureMergedFormat(captions));
});
