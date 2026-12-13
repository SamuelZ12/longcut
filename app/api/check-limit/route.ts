import { NextRequest, NextResponse } from 'next/server';
import { requestUser } from '@/lib/request-identity';
import { createClient } from '@/lib/supabase/server';
import { withSecurity, SECURITY_PRESETS } from '@/lib/security-middleware';
import { hasUnlimitedVideoAllowance } from '@/lib/access-control';
import { canGenerateVideo } from '@/lib/subscription-manager';
import { getGuestAccessState, setGuestCookies } from '@/lib/guest-usage';
import { unavailableResponse } from '@/lib/api-error';
import { dependencyUnavailable } from '@/lib/dependency-unavailable';

async function handler(_request: NextRequest) {
  try {
    const supabase = await createClient();

    const user = await requestUser(supabase);
    if (!user) {
      const guest = await getGuestAccessState();
      const remaining = Number(!guest.used);
      const response = NextResponse.json({
        canGenerate: !guest.used, isAuthenticated: false, tier: 'anonymous', status: null,
        reason: guest.used ? 'AUTH_REQUIRED' : null, warning: null, unlimited: false,
        requiresAuth: guest.used, resetAt: null, requiresTopup: false, willConsumeTopup: false,
        usage: {
          counted: null, cached: null, baseLimit: 1, baseRemaining: remaining,
          topupRemaining: 0, totalRemaining: remaining,
        },
      });
      setGuestCookies(response, guest);
      return response;
    }

    if (hasUnlimitedVideoAllowance(user)) {
      return NextResponse.json({
        canGenerate: true, isAuthenticated: true, unlimited: true, tier: 'pro', status: 'active',
        reason: null, warning: null,
        usage: {
          counted: null, cached: null, baseLimit: null, baseRemaining: null,
          topupRemaining: null, totalRemaining: null,
        },
        resetAt: null, requiresTopup: false, willConsumeTopup: false,
      });
    }

    const decision = await canGenerateVideo(user.id, { client: supabase });
    const { tier, status } = decision.subscription;
    const { counted, cached, baseLimit, baseRemaining, topupRemaining, totalRemaining, resetAt } = decision.stats;
    return NextResponse.json({
      canGenerate: decision.allowed,
      isAuthenticated: true,
      unlimited: false,
      tier, status,
      reason: decision.allowed ? null : decision.reason,
      warning: decision.warning ?? null,
      resetAt,
      requiresTopup: decision.reason === 'LIMIT_REACHED' && decision.requiresTopupPurchase,
      willConsumeTopup: decision.allowed && decision.willConsumeTopup,
      usage: { counted, cached, baseLimit, baseRemaining, topupRemaining, totalRemaining },
    });
  } catch (error) {
    dependencyUnavailable('spending-eligibility', error);
    return unavailableResponse();
  }
}

export const GET = withSecurity(handler, SECURITY_PRESETS.PUBLIC);
