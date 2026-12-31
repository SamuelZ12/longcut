import { NextRequest, NextResponse } from 'next/server';
import { stringValue } from '@/lib/fields';
import { hasCaptions } from '@/lib/validation';
import { apiError } from '@/lib/api-error';
import { TranscriptSegment, VideoInfo } from '@/lib/types';
import { SECURITY_PRESETS, withSecurity } from '@/lib/security-middleware';
import { generateAIResponse } from '@/lib/ai-client';
import { topQuotesSchema } from '@/lib/schemas';
import { formatTranscriptWithTimestamps, formatVideoInfoBlock, responseLanguage } from '@/lib/prompts/transcript';

function buildTopQuotesPrompt(transcript: TranscriptSegment[], videoInfo: Partial<VideoInfo> | undefined) {
  const transcriptBlock = formatTranscriptWithTimestamps(transcript);
  const infoBlock = formatVideoInfoBlock(videoInfo);

  return `<task>
<role>You are extracting the most quotable, high-impact lines from a video transcript.</role>
<context>
${infoBlock}
</context>
<goal>Return up to five of the most compelling quotes that convey the video's main message.</goal>
<instructions>
  <item>Only use direct quotes that appear verbatim in the transcript.</item>
  <item>Each quote must highlight memorable language, strong emotion, or critical insights.</item>
  <item>Provide a short, descriptive title (max 12 words) explaining the quote's significance.</item>
  <item>Include exactly one supporting timestamp per quote, zero-padded in MM:SS or HH:MM:SS format, pointing to where the quote begins.</item>
  <item>Order the quotes from most to least impactful.</item>
</instructions>
<qualityControl>
  <item>Do not fabricate quotes or timestamps.</item>
  <item>If fewer than five strong quotes exist, return the best available and respect schema limits.</item>
</qualityControl>
<outputFormat>Return strict JSON matching the schema: [{"title":"string","quote":"string","timestamp":"MM:SS"}]</outputFormat>
<transcript><![CDATA[
${transcriptBlock}
]]></transcript>
</task>`;
}

async function handler(request: NextRequest) {
  try {
    const body = await request.json();
    const { transcript, videoInfo } = body;
    if (!hasCaptions(transcript)) return apiError(400, 'Valid transcript is required');
    if (!videoInfo || typeof videoInfo !== 'object') return apiError(400, 'Video information is required');

    const [title, author, description] = [videoInfo.title, videoInfo.author, videoInfo.description].map(stringValue);
    const language = responseLanguage(stringValue(body.targetLanguage), 'title', 'quote');
    const prompt = buildTopQuotesPrompt(transcript, { title, author, description }).replace('</task>', `${language}</task>`);
    const response = await generateAIResponse(prompt, { signal: request.signal, zodSchema: topQuotesSchema, temperature: 0.4 });
    const quotes = topQuotesSchema.parse(JSON.parse(response));
    const quotesMarkdown = quotes.map(({ title, quote, timestamp }, index) =>
      `${index + 1}. **${title}** [${timestamp}]\n   > "${quote}"`
    ).join('\n');
    return NextResponse.json({ quotesMarkdown, quotes });
  } catch {
    return apiError(500, 'Failed to generate top quotes');
  }
}

export const POST = withSecurity(handler, SECURITY_PRESETS.GENERATION);
