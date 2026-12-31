import { expect, it } from 'vitest';
import { buildTranscriptIndex, findTextInTranscript } from '@/lib/quote-matcher';
import { mergeTranscriptSegmentsIntoSentences } from '@/lib/transcript-sentence-merger';
import { createTranscriptExport } from '@/lib/transcript-export';
import { hydrateTopicsWithTranscript, sameCaptions } from '@/lib/topic-utils';
import { cachedAnalysis } from '@/lib/video-cache';


const lines = ['So this is', 'one long thought', 'that ends here.', 'Then another one', 'starts and ends.'];
const captions = (shown: number) => lines.map((text, i) => ({ text, start: i * 2, duration: shown }));
const seconds = (time: string) => time.replace(',', '.').split(':').reduce((total, part) => total * 60 + Number(part), 0);

it.each([['hand-made', 2], ['automatic, still shown while the next line appears', 4.5]])('ends a clip and a subtitle where the words end: %s', async (_, shown) => {
  const merged = mergeTranscriptSegmentsIntoSentences(captions(shown));
  expect(merged.map(({ start, duration }) => start + duration)).toEqual([6, 6 + 2 + shown]);
  const [topic] = hydrateTopicsWithTranscript([{ id: '1', title: 'Q', duration: 0, segments: [], quote: { timestamp: '[00:00-00:06]', text: merged[0].text } }], merged);
  expect(topic.segments[0].end).toBe(6);
  const srt = await createTranscriptExport(merged, { format: 'srt' }).blob.text();
  const [first, second] = [...srt.matchAll(/(\S+) --> (\S+)/g)].map(([, from, to]) => [seconds(from), seconds(to)]);
  expect(first[1]).toBeLessThanOrEqual(second[0]);
});

it('corrects a video saved with overlapping captions when it is read', () => {
  // Durations were added up, so the first six seconds were saved as 13.5.
  const text = 'So this is one long thought that ends here.';
  const segment = { text, startSegmentIdx: 0, endSegmentIdx: 0, startCharOffset: 0 };
  const row = {
    transcript: [{ text, start: 0, duration: 13.5 }, { text: 'Then another one starts and ends.', start: 6, duration: 9 }],
    topics: [
      { title: 'Whole', segments: [{ ...segment, start: 0, end: 13.5, endCharOffset: text.length }] },
      { title: 'Half', segments: [{ ...segment, start: 0, end: 13.5 * 20 / text.length, endCharOffset: 20 }] },
      { title: 'Second', segments: [{ ...segment, start: 6, end: 15, startSegmentIdx: 1, endSegmentIdx: 1, endCharOffset: 33 }] },
    ],
  };
  const read = (value: unknown) => cachedAnalysis(JSON.parse(JSON.stringify(value)));
  const saved = read(row);
  expect(saved.transcript.map(({ duration }) => duration)).toEqual([6, 9]);
  expect(saved.topics!.map(topic => topic.segments[0].end)).toEqual([6, expect.closeTo(6 * 20 / text.length), 15]);
  // Reading the corrected video again changes nothing.
  expect(sameCaptions(saved.transcript, read(saved).transcript)).toBe(true);
  expect(read(saved).topics).toEqual(saved.topics);
});

const quoted = ['Something before it.', 'More words come first.', "I don't think, honestly, that it works. Next.", 'And words after.'];
it.each([
  "I don't think, honestly, that it works.", "i don't think, honestly, that it works.",
  "I don't think honestly that it works.", 'I don’t think, honestly, that it works.', 'I dont think — honestly — that it works',
])('finds the quote at its own words: %s', quote => {
  const index = buildTranscriptIndex(quoted.map((text, i) => ({ text, start: i * 5, duration: 5 })));
  const match = findTextInTranscript(index, quote, { minSimilarity: 0.8 })!;
  expect(match).toMatchObject({ startSegmentIdx: 2, endSegmentIdx: 2 });
  expect(quoted[2].slice(match.startCharOffset, match.endCharOffset)).toMatch(/^I don't think, honestly, that it works\.?$/);
});
