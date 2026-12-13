import { NextRequest } from 'next/server';
import { withSecurity, SECURITY_PRESETS } from '@/lib/security-middleware';
import { createInitialAnalysisFlow, requestError } from '@/lib/initial-analysis-spend';

async function handler(request: NextRequest) {
  try {
    const body = await request.json();
    return await createInitialAnalysisFlow(body?.videoId, request.signal);
  } catch (error) {
    return requestError(error);
  }
}

export const POST = withSecurity(handler, { ...SECURITY_PRESETS.PAID, csrfProtection: true });
