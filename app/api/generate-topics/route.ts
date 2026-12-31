import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { withInitialAnalysis } from '@/lib/initial-analysis-spend';
import { generateTopicsRequestSchema, formatValidationError } from '@/lib/validation';
import { SECURITY_PRESETS, withSecurity } from '@/lib/security-middleware';
import { generateTopicsFromTranscript } from '@/lib/ai-processing';

async function handler(request: NextRequest) {
  try {
    const parsed = generateTopicsRequestSchema.safeParse(await request.json());
    if (!parsed.success) return apiError(400, 'Validation failed', formatValidationError(parsed.error));
    const { transcript, includeCandidatePool, excludeTopicKeys, videoInfo, mode, language } = parsed.data;
    const { topics, candidates } = await generateTopicsFromTranscript(transcript, {
      videoInfo, includeCandidatePool, excludeTopicKeys: new Set(excludeTopicKeys), mode, language,
    });
    if (!topics.length) return apiError(502, "We couldn't create highlight reels for this video. Wait a few minutes, then try again.");
    return NextResponse.json({ topics, topicCandidates: includeCandidatePool ? candidates ?? [] : undefined });
  } catch (error) {
    console.error('Error generating topics:', error);
    return apiError(500, 'An error occurred while processing your request');
  }
}

export const POST = withSecurity(withInitialAnalysis('highlights', handler), SECURITY_PRESETS.TRANSCRIPT);
