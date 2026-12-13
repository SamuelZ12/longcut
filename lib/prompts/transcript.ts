import { formatClock, formatMinutes } from '@/lib/timestamp-utils';
import { getLanguageName } from '@/lib/language-utils';
import type { TranscriptSegment, VideoInfo } from '@/lib/types';

export function transcriptContext(segments: TranscriptSegment[]) {
  return segments.map(({ start, text }) => `[${formatMinutes(start)}] ${text}`).join('\n');
}

export function formatTranscriptWithTimestamps(segments: TranscriptSegment[], clock = formatClock) {
  return segments.map(({ start, duration, text }) =>
    `[${clock(start)}-${clock(start + duration)}] ${text}`
  ).join('\n');
}

export function formatVideoInfoBlock({ title, author, description }: Partial<VideoInfo> = {}) {
  return [
    `Title: ${title ?? 'Untitled video'}`,
    author && `Channel: ${author}`,
    description && `Description: ${description}`,
  ].filter(Boolean).join('\n');
}

export function languageRequirement(language: string | undefined, instruction: (name: string) => string) {
  if (!language) return '';
  return `\n<languageRequirement>IMPORTANT: You MUST ${instruction(getLanguageName(language))}</languageRequirement>\n`;
}

export function responseLanguage(language: string | undefined, field: string, secondField: string) {
  return languageRequirement(language,
    name => `respond in ${name}. All text in the "${field}" and "${secondField}" fields must be in ${name}.`);
}

export function buildTakeawaysPrompt({ transcript, videoInfo }: {
  transcript: TranscriptSegment[]; videoInfo?: Partial<VideoInfo>;
}) {
  const transcriptWithTimestamps = formatTranscriptWithTimestamps(transcript);
  const videoInfoBlock = formatVideoInfoBlock(videoInfo);

  return `<task>
<role>You are an expert editorial analyst distilling a video's most potent insights for time-pressed viewers.</role>
<context>
${videoInfoBlock}
</context>
<goal>Produce 4-6 high-signal takeaways that help a viewer retain the video's core ideas.</goal>
<instructions>
  <item>Only use information stated explicitly in the transcript. Never speculate.</item>
  <item>Make each label specific, punchy, and no longer than 10 words.</item>
  <item>Write each insight as 1-2 sentences that preserve the speaker's framing.</item>
  <item>Attach 1-2 zero-padded timestamps (MM:SS or HH:MM:SS) that point to the supporting moments.</item>
  <item>Favor contrarian viewpoints, concrete examples, data, or memorable stories over generic advice.</item>
  <item>Avoid overlapping takeaways. Each one should stand alone.</item>
</instructions>
<qualityControl>
  <item>Verify every claim is grounded in transcript lines you can cite verbatim.</item>
  <item>Ensure timestamps map to the lines that justify the insight.</item>
  <item>If the transcript lacks enough high-quality insights, still return at least four by choosing the strongest available.</item>
</qualityControl>
<outputFormat>Return strict JSON with 4-6 objects: [{"label":"string","insight":"string","timestamps":["MM:SS"]}]. Do not include markdown or commentary.</outputFormat>
<transcript><![CDATA[
${transcriptWithTimestamps}
]]></transcript>
</task>`;
}
