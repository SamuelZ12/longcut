import { errorMessage } from '@/lib/error-message';
import { NextRequest, NextResponse } from 'next/server';
import { apiError, requestFields } from '@/lib/api-error';
import { rethrowUnavailable } from '@/lib/dependency-unavailable';
import { withSecurity } from '@/lib/security-middleware';
import { RATE_LIMITS, checkRateLimit, rateLimitResponse } from '@/lib/rate-limiter';
import { translateBatch } from '@/lib/translation';
import { createClient } from '@/lib/supabase/server';
import { z } from 'zod';
import { requestUser } from '@/lib/request-identity';
import { mapTranslationBatches, MAX_TRANSLATION_TEXTS, type TranslationContext } from '@/lib/translation/shared';

const translationContextSchema = z.object({
  scenario: z.enum(['transcript', 'chat', 'topic', 'general']).optional(),
  videoTitle: z.string().optional(),
  topicKeywords: z.array(z.string()).optional(),
  preserveFormatting: z.boolean().optional(),
}).optional() satisfies z.ZodType<TranslationContext | undefined>;

const translateBatchRequestSchema = z.object({
  texts: z.array(z.string()),
  targetLanguage: z.string().default('zh-CN'),
  context: translationContextSchema
});

async function handler(request: NextRequest) {
  try {
    const body = await requestFields(request);
    const user = await requestUser(await createClient());
    if (!user) return apiError(401, 'Authentication required');

    const headers: Record<string, string> = {};
    if (process.env.TRANSLATION_RATE_LIMIT_ENABLED === 'true') {
      const limit = await checkRateLimit('translation', RATE_LIMITS.AUTH_TRANSLATION);
      const denied = rateLimitResponse(limit);
      if (denied) return denied;
      headers['X-RateLimit-Remaining'] = String(limit.remaining);
      headers['X-RateLimit-Reset'] = limit.resetAt.toISOString();
    }

    const parsed = translateBatchRequestSchema.safeParse(body);
    if (!parsed.success) return apiError(400, 'Invalid request format', parsed.error.flatten());
    const { texts, targetLanguage, context } = parsed.data;
    if (!texts.length) return NextResponse.json({ translations: [] });
    if (texts.length > MAX_TRANSLATION_TEXTS) return apiError(400, `Batch size too large. Maximum ${MAX_TRANSLATION_TEXTS} texts allowed.`);
    const results = await mapTranslationBatches(texts, batch => translateBatch(batch, targetLanguage, context, request.signal), true);
    const translations = results.flat();
    if (translations.every(text => text === null)) return apiError(500, 'Translation failed');
    // Null rows failed. The page keeps the others and asks for those again.
    return NextResponse.json({ translations }, { headers });
  } catch (error) {
    rethrowUnavailable(error);
    const message = errorMessage(error, '');
    if (message.includes('API key')) {
      return apiError(500, 'Translation service configuration error');
    }
    if (/quota|limit/.test(message)) {
      return apiError(429, 'Translation service quota exceeded');
    }
    return apiError(500, 'Translation failed');
  }
}

export const POST = withSecurity(handler, {
  paidWork: true, maxBodySize: 3 * 1024 * 1024, allowedMethods: ['POST'],
});
