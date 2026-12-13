import { rethrowUnavailable } from '@/lib/dependency-unavailable';
import { requestUser } from '@/lib/request-identity';
import { NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { createClient } from '@/lib/supabase/server';
import { withSecurity, SECURITY_PRESETS } from '@/lib/security-middleware';
import { hasUnlimitedVideoAllowance } from '@/lib/access-control';
import {
  canGenerateImage,
  IMAGE_TIER_LIMITS,
} from '@/lib/subscription-manager';

async function handler() {
  try {
    const supabase = await createClient();
    const user = await requestUser(supabase);
    if (!user) {
      return NextResponse.json({
        canGenerate: false, isAuthenticated: false, requiresAuth: true, tier: 'anonymous',
        reason: 'AUTH_REQUIRED', remaining: 0, limit: IMAGE_TIER_LIMITS.free, resetAt: null, unlimited: false,
      });
    }
    if (hasUnlimitedVideoAllowance(user)) {
      return NextResponse.json({
        canGenerate: true, isAuthenticated: true, unlimited: true, tier: 'pro',
        reason: null, remaining: null, limit: null, resetAt: null,
      });
    }

    const { allowed, reason, stats } = await canGenerateImage(user.id, { client: supabase });
    const { tier, resetAt, baseRemaining, baseLimit } = stats;
    return NextResponse.json({
      canGenerate: allowed, isAuthenticated: true, unlimited: false, tier,
      reason: allowed ? null : reason, remaining: baseRemaining, limit: baseLimit, resetAt,
    });
  } catch (error) {
    rethrowUnavailable(error);
    console.error('Error checking image limit:', error);
    return apiError(500, 'Failed to check image limits');
  }
}

export const GET = withSecurity(handler, SECURITY_PRESETS.PUBLIC);
