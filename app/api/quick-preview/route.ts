import { NextRequest, NextResponse } from 'next/server';
import { transcriptSchema } from '@/lib/validation';
import { apiError } from '@/lib/api-error';
import { withInitialAnalysis } from '@/lib/initial-analysis-spend';
import { TranscriptSegment } from '@/lib/types';
import { withSecurity, SECURITY_PRESETS } from '@/lib/security-middleware';
import { generateAIResponse } from '@/lib/ai-client';
import { quickPreviewSchema } from '@/lib/schemas';
import { safeJsonParse } from '@/lib/json-utils';
import { getLanguageName } from '@/lib/language-utils';

function fallback({ videoTitle, channelName, videoDescription }: {
  videoTitle?: string; channelName?: string; videoDescription?: string;
}) {
  if (videoDescription && videoDescription.trim()) {
    const excerpt = videoDescription.trim().split(/\s+/).slice(0, 40).join(' ');
    const prefix = videoTitle ? `Preview of "${videoTitle}":` : 'Preview:';
    return `${prefix} ${excerpt}${excerpt.endsWith('.') ? '' : '...'}`;
  }
  if (videoTitle && channelName) return `${channelName} digs into "${videoTitle}". We’re surfacing the key ideas for you...`;
  if (videoTitle) return `Analyzing "${videoTitle}" to capture the standout moments and takeaways...`;
  if (channelName) return `Exploring the latest from ${channelName}. Highlights coming together...`;
  return 'Analyzing this video to surface the big ideas and timestamps...';
}

function excerpt(segments: TranscriptSegment[]) {
  const words: string[] = [];
  const limit = 500;
  for (const { start, text } of segments) {
    if (start - segments[0].start > 30 && words.some(word => word.trim())) break;
    words.push(...text.split(' ', limit - words.length));
    if (words.length === limit) break;
  }
  return words.join(' ').trim();
}

function metadata(label: string, value?: string) {
  return value ? `\n${label}: ${value}` : '';
}

async function handler(request: NextRequest) {
  try {
    const body = await request.json();
    const { transcript, videoTitle, videoDescription, channelName, tags, language } = body;
    if (!Array.isArray(transcript) || (transcript.length && !transcriptSchema.safeParse(transcript).success)) {
      return apiError(400, 'Transcript is required');
    }
    if (![videoTitle, videoDescription, channelName, language].every(value => value == null || typeof value === 'string')
        || (tags != null && (!Array.isArray(tags) || !tags.every(tag => typeof tag === 'string')))) {
      return apiError(400, 'Invalid request');
    }
    const trimmedPreview = excerpt(transcript);
    const backup = fallback(body);
    if (!trimmedPreview) return NextResponse.json({ preview: backup });

    const languageInstruction = language && language !== 'en'
      ? `\n<languageRequirement>IMPORTANT: Generate the overview in ${getLanguageName(language)} to match the video's language.</languageRequirement>`
      : '';

    const prompt = `<task>
<role>You are an expert content editor writing a fast, engaging preview for a video.</role>${languageInstruction}
<context>
<metadata>
Title: ${videoTitle || 'Unknown'}
${metadata('Channel', channelName)}
${tags?.length > 0 ? `\nTags: ${tags.join(', ')}` : ''}
${metadata('Description', videoDescription)}
</metadata>
</context>
<goal>Craft a 3-4 sentence overview that convinces a curious viewer to watch.</goal>
<instructions>
  <item>Highlight the speaker's credibility or background when possible.</item>
  <item>State the central topic or tension clearly in the first sentence.</item>
  <item>Preview the most compelling argument, story, or takeaway without spoiling everything.</item>
  <item>Maintain an energetic but professional tone.</item>
</instructions>
<outputFormat>Return strict JSON object: {"overview":"string"} with no additional text.</outputFormat>
<transcriptExcerpt><![CDATA[
${trimmedPreview}
]]></transcriptExcerpt>
</task>`;

    try {
      const raw = await generateAIResponse(prompt, { temperature: 0.7, zodSchema: quickPreviewSchema });
      const { overview } = quickPreviewSchema.parse(safeJsonParse(raw));
      return NextResponse.json({ preview: overview.trim() || backup });
    } catch {
      return NextResponse.json({ preview: backup });
    }
  } catch {
    return apiError(500, 'Failed to generate preview');
  }
}

export const POST = withSecurity(withInitialAnalysis('preview', handler), SECURITY_PRESETS.PAID);
