import { NextRequest, NextResponse } from 'next/server';
import { requestFields, apiError } from '@/lib/api-error';
import { SECURITY_PRESETS, withSecurity } from '@/lib/security-middleware';
import { redeemSummary } from '@/lib/shared-analysis';
import { z } from 'zod';

const body = z.object({
  videoId: z.string().regex(/^[\w-]{11}$/), summary: z.string().min(1), receipt: z.string().min(1),
});

// Everyone reads the saved text, so the receipt decides what may be saved, not who is asking.
async function handler(req: NextRequest) {
  const result = body.safeParse(await requestFields(req));
  if (!result.success) return apiError(400, 'Validation failed');
  const { videoId, summary, receipt } = result.data;
  const outcome = await redeemSummary(videoId, summary, receipt);
  if (outcome === 'missing') return apiError(404, 'Video not found');
  if (outcome === 'refused') return apiError(403, 'This summary was not made from the saved video');
  return NextResponse.json({ success: true });
}

export const POST = withSecurity(handler, { ...SECURITY_PRESETS.PUBLIC, allowedMethods: ['POST'], csrfProtection: true });
