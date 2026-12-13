import { rethrowUnavailable } from '@/lib/dependency-unavailable';
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { withUser, type Viewer, SECURITY_PRESETS } from '@/lib/security-middleware';
import { getSubscriptionSummary } from '@/lib/subscription-manager';

async function handler(_req: NextRequest, { user, supabase }: Viewer) {
  try {
    const { summary } = await getSubscriptionSummary(user.id, { client: supabase });
    return NextResponse.json(summary, {
      headers: {
        // Allow caching for 30 seconds to reduce database load during polling
        'Cache-Control': 'private, max-age=30, must-revalidate',
      },
    });
  } catch (error) {
    rethrowUnavailable(error);
    console.error('Error in subscription status API:', error);
    return apiError(500, 'Failed to fetch subscription status');
  }
}

export const GET = withUser(handler, SECURITY_PRESETS.READ_ONLY);
