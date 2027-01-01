import { listOrEmpty } from './fields';
import type { TranscriptSegment, Topic, TopicCandidate, VideoInfo, TopicGenerationMode } from '@/lib/types';
import { quoteKey, normalizeForMatching, buildTranscriptIndex, findTextInTranscript, type TranscriptIndex } from '@/lib/quote-matcher';
import { askOneProvider, generateAIResponse } from '@/lib/ai-client';
import { initialAIContext } from '@/lib/initial-ai-context';
import {
  availableProviders, backupProvider, getProviderBehavior, getEffectiveProviderKey,
  getProviderModelDefaults, LocationRefusedError, type ProviderKey,
} from '@/lib/ai-providers';
import { topicGenerationSchema } from '@/lib/schemas';
import { serverMade, type ServerMade } from '@/lib/server-made';
import { formatMinutes, parseTimestampRange } from '@/lib/timestamp-utils';
import { formatTranscriptWithTimestamps, languageRequirement } from './prompts/transcript';
import { getLanguageName } from '@/lib/language-utils';
import { safeJsonParse } from '@/lib/json-utils';
import { z } from 'zod';

type Highlight = Pick<TopicCandidate, 'title' | 'quote'>;
type Candidate = Highlight & { chunkStart: number; chunkEnd: number };
type Chunk = { start: number; end: number; segments: TranscriptSegment[] };

interface GenerateTopicsOptions {
  signal?: AbortSignal;
  videoInfo?: Partial<VideoInfo>;
  chunkDurationSeconds?: number;
  chunkOverlapSeconds?: number;
  fastModel?: string;
  maxTopics?: number;
  theme?: string;
  excludeTopicKeys?: Set<string>;
  includeCandidatePool?: boolean;
  mode?: TopicGenerationMode;
  provider?: ProviderKey;
  proModel?: string;
  language?: string;
}

// onMiss reports a request that brought back nothing usable, which is not the same as finding nothing.
type Search = GenerateTopicsOptions & { onMiss?: () => void };

const CHUNK_MAX_CANDIDATES = 2;
const CHUNK_CONCURRENCY = 4;

function endOf(segment: TranscriptSegment) {
  return segment.start + segment.duration;
}

function durationOf(transcript: TranscriptSegment[]) {
  return transcript.length ? endOf(transcript[transcript.length - 1]) : 0;
}

function chunkTranscript(transcript: TranscriptSegment[], options: GenerateTopicsOptions, maxChunks: number) {
  const duration = Math.max(180, options.chunkDurationSeconds ?? 300);
  const overlap = Math.min(Math.max(options.chunkOverlapSeconds ?? 45, 0), Math.floor(duration / 2));
  const total = durationOf(transcript);
  const chunks: Chunk[] = [];
  let start = transcript[0]?.start;
  let first = 0, covered = -1;

  while (start < total && chunks.length < maxChunks) {
    while (first <= covered && endOf(transcript[first]) <= start) first++;
    if (first === transcript.length) break;

    const target = Math.max(start, transcript[first].start) + duration;
    let last = first;
    while (endOf(transcript[last]) < target && transcript[last + 1]?.start <= target) last++;
    covered = Math.max(covered, last);
    const segments = transcript.slice(first, last + 1);
    const chunkStart = segments[0].start;
    chunks.push({ start: chunkStart, end: endOf(transcript[last]), segments });
    // Overlapping captions can share a start. Don't copy the same suffix repeatedly.
    if (last === transcript.length - 1 && transcript[first + 1]?.start === chunkStart) break;
    start = Math.max(start, chunkStart) + (duration - overlap);
    first++; // A caption longer than the step must not anchor the next window again.
  }

  // A gap in the captions can put the final window past the end of the video.
  const tail = chunks.at(-1);
  if (tail && total - tail.end > 5) {
    const from = Math.max(transcript[0].start, total - duration);
    const segments = transcript.filter(segment => endOf(segment) >= from);
    chunks.push({ start: segments[0].start, end: total, segments });
  }
  return chunks;
}

function windowLabel(start: number, end: number) {
  return `[${formatMinutes(start)}-${formatMinutes(end)}]`;
}

function clipLength(seconds: number) {
  if (!(seconds > 0 && seconds <= 75)) return 'standard';
  return seconds < 45 ? 'brief' : 'short';
}

function formatVideoInfoForPrompt({ title, author, description }: Partial<VideoInfo> = {}) {
  return [
    title && `Title: ${title}`,
    author && `Speaker: ${author}`,
    description && `Description: ${description}`,
  ].filter(Boolean).join('\n') || 'Unknown video title and speaker';
}

function buildChunkPrompt(chunk: Chunk, { videoInfo, theme, language }: GenerateTopicsOptions) {
  const transcript = formatTranscriptWithTimestamps(chunk.segments, formatMinutes);
  const chunkWindow = windowLabel(chunk.start, chunk.end);
  const videoInfoBlock = formatVideoInfoForPrompt(videoInfo);
  const themeInstruction = theme
    ? `  <item>Focus exclusively on material that clearly expresses the theme "${theme}". Skip anything unrelated.</item>\n`
    : '';

  const languageInstruction = languageRequirement(language,
    name => `generate all content in ${name}. All titles and quotes must be in ${name} to match the transcript language.`);

  const seconds = Math.round(chunk.end - chunk.start);
  const length = {
    standard: 'lasting roughly 45-75 seconds.',
    brief: `that fits within this ${seconds}s chunk. It's OK if the quote is shorter than 45s; pick the single best self-contained passage (the entire chunk is acceptable).`,
    short: `up to ${seconds}s that stands alone.`,
  }[clipLength(seconds)];
  const durationInstruction = `  <item>Each highlight must include a punchy, specific title (max 10 words) and a contiguous quote ${length}</item>`;

  return `<task>
<role>You are an expert content strategist reviewing a portion of a video transcript.</role>${languageInstruction}
<context>
${videoInfoBlock}
Chunk window: ${chunkWindow}
</context>
<goal>Identify up to ${CHUNK_MAX_CANDIDATES} compelling highlight reel ideas that originate entirely within this transcript slice.</goal>
<instructions>
  <item>Only use content from this chunk. If nothing stands out, return an empty list.</item>
${durationInstruction}
  <item>Write titles as concise statements (avoid question marks unless the quote itself is a question).</item>
  <item>Quote text must match the transcript exactly—no paraphrasing, ellipses, or stitching from multiple places.</item>
  <item>Use absolute timestamps in [MM:SS-MM:SS] format that match the transcript lines.</item>
  <item>Focus on contrarian insights, vivid stories, or data-backed arguments that could stand alone.</item>
${themeInstruction}</instructions>
<outputFormat>Return strict JSON with at most ${CHUNK_MAX_CANDIDATES} entries matching this schema: [{"title":"string","quote":{"timestamp":"[MM:SS-MM:SS]","text":"exact transcript text"}}]</outputFormat>
<transcriptChunk><![CDATA[
${transcript}
]]></transcriptChunk>
</task>`;
}

function buildReducePrompt(
  candidates: Candidate[], maxTopics: number, minTopics: number, segmentLabel: string,
  { videoInfo, language }: GenerateTopicsOptions,
) {
  const videoInfoBlock = formatVideoInfoForPrompt(videoInfo);
  const segmentContext = `Focus: ${segmentLabel} of the video.`;
  const selectionGuidance =
    minTopics > 0
      ? `Return between ${minTopics} and ${maxTopics} standout highlights. If fewer than ${minTopics} candidates truly meet the quality bar, respond with only the clips that do—even if that's less. Never exceed ${maxTopics}.`
      : `Return up to ${maxTopics} standout highlights that maximize diversity, insight, and narrative punch while reusing the provided quotes. It's acceptable to send back a single clip if only one deserves the spotlight.`;
  const languageInstruction = languageRequirement(language,
    name => `generate all titles in ${name} to match the transcript language. Keep quote text and timestamps unchanged.`);

  const candidateBlock = candidates
    .map((candidate, idx) => {
      const { timestamp, text: quoteText } = candidate.quote;
      const chunkWindow = windowLabel(candidate.chunkStart, candidate.chunkEnd);
      return `Candidate ${idx + 1}
Chunk window: ${chunkWindow}
Original title: ${candidate.title}
Quote timestamp: ${timestamp}
Quote text: ${quoteText}`;
    })
    .join('\n\n');

  return `<task>
<role>You are a senior editorial strategist assembling the final highlight reel lineup.</role>${languageInstruction}
<context>
${videoInfoBlock}
You have ${candidates.length} candidate quotes extracted from the transcript.
${segmentContext}
</context>
<goal>Choose the strongest highlights for this segment of the video.</goal>
<instructions>
  <item>${selectionGuidance}</item>
  <item>Review the candidates and choose the strongest, most distinct ideas within this segment.</item>
  <item>If two candidates overlap, keep the better one.</item>
  <item>You may rewrite titles for clarity, but you must keep the quote text and timestamp as provided.</item>
  <item>Respond with strict JSON: [{"candidateIndex":number,"title":"string"}]. Indices are 1-based and reference the numbered candidates below.</item>
</instructions>
<candidates><![CDATA[
${candidateBlock}
]]></candidates>
</task>`;
}

function buildTranscriptPrompt(transcript: TranscriptSegment[], { theme, language }: GenerateTopicsOptions) {
  const transcriptWithTimestamps = formatTranscriptWithTimestamps(transcript, formatMinutes);
  const totalDuration = durationOf(transcript);

  const themeGuidance = theme
    ? `<themeAlignment>
  <criterion name="ThemeRelevance">Every highlight must directly reinforce the theme "${theme}". Discard compelling ideas if they are off-theme.</criterion>
  <criterion name="ThemeDiscipline">If only one passage perfectly embodies "${theme}", return just that one.</criterion>
</themeAlignment>`
    : '';

  const durationGuidance = {
    brief: '<criterion name="Duration">The video is shorter than 45 seconds; choose the best contiguous passage within the available window (it may be <45s, and using the entire video is acceptable).</criterion>',
    short: `<criterion name="Duration">Choose a contiguous passage up to ${Math.round(totalDuration)} seconds that stands alone.</criterion>`,
    standard: '<criterion name="Duration" targetSeconds="60">Choose a contiguous passage around 60 seconds long (aim for 45-75 seconds) so the highlight provides full context.</criterion>',
  }[clipLength(totalDuration)];

  const languageInstruction = languageRequirement(language,
    name => `generate all content in ${name}. All titles, quotes, and themes must be in ${name} to match the transcript language.`);

  return `<task>
<role>You are an expert content strategist.</role>${languageInstruction}
<goal>Analyze the provided video transcript and description to create between one and five distinct highlight reels that let a busy, intelligent viewer absorb the video's most valuable insights in minutes.</goal>
<audience>The audience is forward-thinking and curious. They have a short attention span and expect contrarian insights, actionable mental models, and bold predictions rather than generic advice.</audience>
<instructions>
  <step name="IdentifyThemes">
    <description>Analyze the entire transcript to surface no more than five high-value, thought-provoking themes. Return fewer if only one or two moments truly earn inclusion.</description>
    <themeCriteria>
      <criterion name="Insightful">Challenge a common assumption or reframe a known concept.</criterion>
      <criterion name="Specific">Avoid vague or catch-all wording.</criterion>
      <criterion name="Format">Write each title as a crisp statement. Only use a question if the quoted passage is literally a question.</criterion>
      <criterion name="LengthLimit">Keep titles to a maximum of 10 words.</criterion>
      <criterion name="Synthesized">Connect ideas that span multiple moments in the talk.</criterion>
      <criterion name="TemporalDistribution">Ensure topics are distributed throughout the video timeline. Explicitly consider content from the beginning, middle, and end sections. Avoid clustering all topics in the opening portion—scan the entire duration for valuable insights.</criterion>
    </themeCriteria>
  </step>
  <step name="SelectPassage">
    <description>For each theme, pick the single most representative passage that powerfully illustrates the core idea.</description>
    <passageCriteria>
      <criterion name="DirectQuotes">Return verbatim transcript sentences only—no summaries, paraphrasing, or ellipses.</criterion>
      <criterion name="SelfContained">Ensure the passage stands alone. If earlier context is required, expand the selection to include it.</criterion>
      <criterion name="HighSignal">Prefer memorable stories, bold predictions, data points, specific examples, or contrarian thinking.</criterion>
      <criterion name="NoFluff">Exclude unrelated tangents or filler.</criterion>
      ${durationGuidance}
      <criterion name="MostImpactful">Select the single quote that best encapsulates the entire theme by itself.</criterion>
    </passageCriteria>
  </step>
</instructions>
<qualityControl>
  <distinctThemes>Each highlight reel title must represent a clearly distinct idea.</distinctThemes>
  <valueOverQuantity>If only one or two themes meet the quality bar, return that smaller number rather than adding filler.</valueOverQuantity>
  <completenessCheck>Verify each passage contains a complete thought that can stand alone; extend the timestamp range if necessary.</completenessCheck>
</qualityControl>
${themeGuidance}
<outputFormat>Respond with strict JSON that matches this schema: [{"title":"string","quote":{"timestamp":"[MM:SS-MM:SS]","text":"exact quoted text"}}]. Do not include XML, markdown, or commentary outside the JSON.</outputFormat>
<quoteRequirements>The "text" field must match the transcript exactly with original wording.</quoteRequirements>
<transcript><![CDATA[
${transcriptWithTimestamps}
]]></transcript>
</task>`;
}

async function askForList<T>(
  prompt: string, provider: ProviderKey, model: string, temperature: number, zodSchema: z.ZodArray<z.ZodType<T>>,
  { signal, onMiss }: Search,
): Promise<T[]> {
  try {
    signal?.throwIfAborted();
    const response = await askOneProvider(provider, prompt, { model, temperature, zodSchema, signal });
    const parsed = response && safeJsonParse(response);
    // A damaged final row should not discard earlier, complete selections.
    const rows = (parsed as { items?: unknown })?.items ?? parsed;
    const usable = listOrEmpty(rows).map(row => zodSchema.element.safeParse(row))
      .filter(result => result.success).map(result => result.data);
    // Only a complete empty list says there is nothing to find. A cut-off reply is repaired into one.
    if (!usable.length && !/^\s*(?:```\w*)?\s*(?:\[\s*\]|\{\s*"items"\s*:\s*\[\s*\]\s*\})/.test(response)) onMiss?.();
    return usable;
  } catch (error) {
    signal?.throwIfAborted();
    // Asking again with other prompts would only use up the attempts that a backup needs.
    if (error instanceof LocationRefusedError) throw error;
    console.error('Highlight generation failed:', error);
    onMiss?.();
    return [];
  }
}

// Preserve the first occurrence and its position across overlapping chunks.
function uniqueBy<T, K>(items: T[], keyOf: (item: T) => K) {
  const seen = new Set<K>();
  return items.filter(item => {
    const key = keyOf(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const byQuote = (item: Highlight) => quoteKey(item.quote);

function allowed(options: GenerateTopicsOptions) {
  return (item: z.infer<typeof topicGenerationSchema>[number]): item is Highlight =>
    !!item?.quote?.timestamp && !!item.quote.text && !options.excludeTopicKeys?.has(quoteKey(item.quote));
}

async function highlightsFromChunks(
  chunks: Chunk[], duration: number, options: Search,
  provider: ProviderKey, model: string, limit: number,
) {
  async function collect(chunk: Chunk) {
    const prompt = buildChunkPrompt(chunk, options);
    const topics = await askForList(prompt, provider, model, 0.6, topicGenerationSchema, options);
    return topics.slice(0, CHUNK_MAX_CANDIDATES).filter(allowed(options)).map(({ title, quote }) => ({
      title, quote, chunkStart: chunk.start, chunkEnd: chunk.end,
    }));
  }
  const results: Candidate[][] = [];
  let next = 0;
  async function worker() {
    while (next < chunks.length) {
      options.signal?.throwIfAborted();
      const index = next++;
      results[index] = await collect(chunks[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CHUNK_CONCURRENCY, chunks.length) }, worker));
  const candidates = uniqueBy(results.flat(), byQuote);

  async function select(group: Candidate[], label: string, min: number, max: number): Promise<Highlight[]> {
    const count = Math.min(max, group.length);
    if (!count) return [];
    const prompt = buildReducePrompt(group, count, min, label, options);
    const schema = z.array(z.object({
      candidateIndex: z.number().int().min(1),
      title: z.string().min(1).max(120),
    })).max(count);
    const selections = await askForList(prompt, provider, model, 0.4, schema, options);
    const selected = uniqueBy(selections, row => row.candidateIndex)
      .filter(row => group[row.candidateIndex - 1]).slice(0, count)
      .map(({ candidateIndex, title }) => {
        const source = group[candidateIndex - 1];
        return { title: title.trim() || source.title, quote: source.quote };
      });
    return selected.length ? selected : group.slice(0, min);
  }

  // Keep the original chunk order. Reserve up to two spots for the final 40%.
  const boundary = duration * 0.6;
  let early = candidates.filter(c => c.chunkStart < boundary);
  let late = candidates.filter(c => c.chunkStart >= boundary);
  if (!early.length) {
    const middle = Math.ceil(candidates.length / 2);
    early = candidates.slice(0, middle);
    late = candidates.slice(middle);
  }
  const firstCount = Math.min(3, limit);
  const groups = await Promise.all([
    select(early, 'first 3/5 of the video', 1, firstCount),
    select(late, 'final 2/5 of the video', 0, limit - firstCount),
  ]);
  return { topics: groups.flat(), candidates };
}

export function getProviderBackedTopicModel(
  { provider, mode, fastModel, proModel }: GenerateTopicsOptions & { provider: ProviderKey },
) {
  const defaults = getProviderModelDefaults(provider);
  return mode === 'fast' ? fastModel ?? defaults.fastModel : proModel ?? defaults.proModel;
}

export async function retryProviderBackedTopicGeneration<T>({
  primaryProvider, availableProviderKeys, run, isUsableResult,
}: {
  primaryProvider: ProviderKey;
  availableProviderKeys?: ProviderKey[];
  run: (provider: ProviderKey) => Promise<T | undefined>;
  isUsableResult: (result: T | undefined) => boolean;
}) {
  async function attempt(providerUsed: ProviderKey) {
    try {
      return { result: await run(providerUsed), providerUsed };
    } catch (error) {
      console.warn(`Highlight generation failed with ${providerUsed}`, error);
      return { result: undefined, providerUsed, error };
    }
  }
  const first = await attempt(primaryProvider);
  if (isUsableResult(first.result)) return first;
  const fallback = backupProvider(primaryProvider, first.error, availableProviderKeys);
  return fallback ? attempt(fallback) : first;
}

async function generateHighlights(
  transcript: TranscriptSegment[], options: Search, provider: ProviderKey, limit: number,
) {
  const model = getProviderBackedTopicModel({ ...options, provider });
  const fullOnly = getProviderBehavior(provider).forceFullTranscriptTopicGeneration;
  const fast = options.fastModel ?? getProviderModelDefaults(provider).fastModel;
  async function fullTranscript() {
    const prompt = buildTranscriptPrompt(transcript, options);
    const topics = await askForList(prompt, provider, model, 0.7, topicGenerationSchema, options);
    return uniqueBy(topics.filter(allowed(options)), byQuote);
  }

  const duration = durationOf(transcript);
  const startFull = fullOnly || options.mode !== 'fast' || (transcript.length && duration <= 30 * 60);
  const first = startFull ? await fullTranscript() : undefined;
  if (first && (fullOnly || first.length)) return { topics: first, candidates: [], model };

  // Two concurrent chunks fit the initial budget. A third proves that this
  // transcript needs a single full pass, so stop collecting windows there.
  const initial = initialAIContext.getStore();
  const chunks = chunkTranscript(transcript, options, initial ? 3 : Infinity);
  if (initial && chunks.length > 2) return { topics: first ?? await fullTranscript(), candidates: [], model };

  const { topics, candidates } = await highlightsFromChunks(chunks, duration, options, provider, fast, limit);
  if (topics.length) return { topics, candidates, model: fast };
  return { topics: await fullTranscript(), candidates, model };
}

function segmentForQuote(transcript: TranscriptSegment[], index: TranscriptIndex, quote: Highlight['quote']) {
  const range = parseTimestampRange(quote.timestamp);
  const text = quote.text.trim();
  if (!range || !text) return null;

  const overlaps = (s: TranscriptSegment) => s.start < range.end && (s.start === range.start || endOf(s) > range.start);
  const first = transcript.findIndex(overlaps);
  const last = transcript.findLastIndex(overlaps);
  const from = Math.max(0, first);
  let match = index.exact(text, from, last)
    ?? findTextInTranscript(index, text, { minSimilarity: 0.8, maxSegmentWindow: 20 });
  if (match && (match.startSegmentIdx < first || match.startSegmentIdx > last)) {
    match = index.normalized(normalizeForMatching(text), from, last) ?? match;
  }
  if (!match) {
    if (first < 0) return null;
    match = findTextInTranscript(index, text, {
      startIdx: Math.max(0, first - 2),
      minSimilarity: 0.75,
      maxSegmentWindow: Math.min(20, last - first + 5),
    });
    if (!match || match.startSegmentIdx > last + 2) {
      return {
        start: transcript[first].start, end: endOf(transcript[last]),
        text: transcript.slice(first, last + 1).filter(overlaps).map(s => s.text).join(' '),
        startSegmentIdx: first, endSegmentIdx: last,
        startCharOffset: 0, endCharOffset: transcript[last].text.length,
        hasCompleteSentences: false, confidence: 0.5,
      };
    }
  }

  const { startSegmentIdx, endSegmentIdx, startCharOffset, endCharOffset, confidence } = match;
  return {
    start: transcript[startSegmentIdx].start, end: endOf(transcript[endSegmentIdx]), text,
    startSegmentIdx, endSegmentIdx, startCharOffset, endCharOffset,
    hasCompleteSentences: match.matchStrategy !== 'fuzzy-ngram', confidence,
  };
}

function startTime({ segments, quote }: Highlight & Pick<Topic, 'segments'>) {
  if (segments.length) return segments[0].start;
  // Keep unmatched quotes in transcript order, tolerating the older range formats.
  const first = quote.timestamp.replace(/[\[\]]/g, '').trim().split(/-|–|—| to /i)[0].trim();
  const parts = first.split(':').map(Number);
  if (!first || parts.length > 3 || !parts.every(Number.isFinite)) return Infinity;
  return parts.reduce((seconds, part) => seconds * 60 + part, 0);
}

export async function generateTopicsFromTranscript(
  transcript: TranscriptSegment[], options: GenerateTopicsOptions = {},
): Promise<{ topics: ServerMade<Topic[]>; candidates?: TopicCandidate[]; modelUsed: string; failed: boolean }> {
  const limit = Math.max(1, Math.min(options.maxTopics ?? 5, 5));
  const primaryProvider = getEffectiveProviderKey(options.provider);
  const settings = (provider: ProviderKey) => provider === primaryProvider
    ? options : { ...options, fastModel: undefined, proModel: undefined };
  // Whether one provider read the whole video without a missing or unusable reply.
  let searched = false;
  const { result, providerUsed } = await retryProviderBackedTopicGeneration({
    primaryProvider,
    availableProviderKeys: availableProviders(),
    run: async provider => {
      let missed = false;
      const found = await generateHighlights(transcript, { ...settings(provider), onMiss: () => { missed = true; } }, provider, limit);
      searched ||= !missed;
      return found;
    },
    isUsableResult: value => !!value?.topics.length,
  });
  options.signal?.throwIfAborted();
  const modelUsed = result?.model ?? getProviderBackedTopicModel({ ...settings(providerUsed), provider: providerUsed });
  // Callers report an empty result. Equal slices of the video must never pass for highlights.
  const highlights = result?.topics ?? [];
  let index: TranscriptIndex | undefined;
  const topics = highlights.slice(0, limit).map(({ title, quote }, i) => {
    index ??= buildTranscriptIndex(transcript);
    const segment = segmentForQuote(transcript, index, quote);
    const valid = segment && Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end >= segment.start;
    const playback = valid
      ? { duration: Math.round(segment.end - segment.start), segments: [segment] }
      : { duration: 0, segments: [] };
    return { id: `topic-${i}`, title, ...playback, quote };
  }).sort((a, b) => startTime(a) - startTime(b));

  let candidates: TopicCandidate[] | undefined;
  if (options.includeCandidatePool) {
    const all = topics.length ? [...(result?.candidates ?? []), ...topics] : [];
    candidates = uniqueBy(all, byQuote).map(item => ({
      key: quoteKey(item.quote), title: item.title, quote: { timestamp: item.quote.timestamp, text: item.quote.text },
    }));
  }
  return { topics: serverMade(topics), candidates, modelUsed, failed: !topics.length && !searched };
}

const THEME_STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'for', 'nor', 'with', 'without', 'of', 'on', 'in',
  'into', 'onto', 'to', 'from', 'by', 'about', 'over', 'under', 'across', 'between', 'vs', 'versus', 'per', 'via',
]);

function themeTokens(theme: string) {
  const tokens = theme.toLowerCase().split(/[^a-z0-9]+/)
    .map(token => token.length > 3 && token.endsWith('s') ? token.slice(0, -1) : token)
    .filter(token => token && !THEME_STOP_WORDS.has(token));
  return { words: new Set(tokens), last: tokens.at(-1) ?? '' };
}

function similar(a: ReturnType<typeof themeTokens>, b: ReturnType<typeof themeTokens>) {
  const overlap = [...a.words].filter(word => b.words.has(word)).length;
  const smaller = Math.min(a.words.size, b.words.size);
  const union = a.words.size + b.words.size - overlap;
  return overlap / smaller >= 0.75 || overlap / union >= 0.6 || (a.last === b.last && a.last.length > 3);
}

function parseThemes(response: string) {
  const lines = response.split('\n').map(line => line.trim());
  const bullets = lines.filter(line => /^[-*•]/.test(line));
  const seen = new Set<string>();
  const primary: string[] = [];
  const remaining: string[] = [];
  for (const line of bullets.length ? bullets : lines) {
    const theme = line.replace(/^[-*•]\s*/, '').trim();
    const key = theme.toLowerCase();
    if (!theme || seen.has(key) || theme.split(/\s+/).length > 3) continue;
    seen.add(key);
    const tokens = themeTokens(theme);
    if (primary.length < 3 && !primary.some(item => similar(themeTokens(item), tokens))) primary.push(theme);
    else remaining.push(theme);
  }
  return [...primary, ...remaining].slice(0, 10);
}

export async function generateThemesFromTranscript(
  transcript: TranscriptSegment[],
  videoInfo?: Partial<VideoInfo>,
  model: string = getProviderModelDefaults().fastModel,
  language?: string
): Promise<string[]> {
  if (!transcript?.length) return [];

  const transcriptWithTimestamps = formatTranscriptWithTimestamps(transcript, formatMinutes);
  const videoInfoBlock = formatVideoInfoForPrompt(videoInfo);

  const languageInstruction = language
    ? `\n\n**IMPORTANT:** You MUST generate all keywords in ${getLanguageName(language)} to match the transcript language.\n`
    : '';

  const prompt = `## Persona
You are an expert content analyst and a specialist in semantic keyword extraction. Your goal is to distill complex information into its most essential conceptual components for easy discovery.${languageInstruction}

## Objective
Analyze the provided video transcript to identify and extract its core concepts. Generate a list of 5-7 keywords or short key phrases that precisely capture the main topics discussed without overlapping. These keywords will be used to help potential viewers quickly understand the video's specific focus and determine its relevance to their interests.

## Strict Constraints
1.  **Quantity:** Provide between 5 and 7 keywords/phrases.
2.  **Length:** Each keyword/phrase must be strictly between 1 and 3 words.
3.  **Format:** Output must be a simple, unnumbered bulleted list. Do not add any introductory or concluding sentences.
4.  **Distinctness:** Each keyword must capture a meaningfully different angle, stakeholder, problem, method, or takeaway. Do not repeat the same head noun or near-synonym across items.

## Guiding Principles
* **Specificity over Generality:** Keywords must be specific, tangible concepts.
* **Focus on 'What', not 'About':** The keywords should be the *concepts themselves*, not descriptions *about* the concepts.
* **Identify Nouns and Noun Phrases:** Prioritize key terms, techniques, arguments, or recurring ideas that form the backbone of the content.

## Distinctness Guardrails
* Cover different facets of the discussion (e.g., challenges, solutions, frameworks, stakeholders, outcomes).
* Avoid re-using the same head noun (e.g., "strategy") unless it refers to a substantively different domain.
* Skip synonyms or simple adjective swaps of earlier keywords; each entry should stand on its own.

## Examples of Good vs. Bad Keywords
* **Good:** \`Student motivation\` (Specific, concise concept)
* **Good:** \`Onboarding flow optimization\` (Specific, concise concept)
* **Bad:** \`Future of education\` (Too vague and generic)
* **Bad:** \`Selection effects and scalability issues in private education\` (Too long; violates the 3-word limit)

## Task
Now, apply these rules to the following video transcript.

${videoInfoBlock}\n\n${transcriptWithTimestamps}`;

  try {
    const response = await generateAIResponse(prompt, {
      model, temperature: 0.3,
    });
    return parseThemes(response);
  } catch (error) {
    console.error('Theme generation failed:', error);
    return [];
  }
}
