import { createClient } from '@/lib/supabase/server';
import { ipHash, requestUser } from '@/lib/request-identity';
import { NextResponse } from 'next/server';
import { limiterDecision } from '@/lib/limiter-store';
import { dependencyUnavailable } from '@/lib/dependency-unavailable';

interface RateLimitConfig {
  windowMs: number;
  maxRequests: number;
  identifier?: string;
  failClosed?: boolean;
}

interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: Date;
  retryAfter?: number;
}

async function viewerIdentifier() {
  const user = await requestUser(await createClient());
  return user ? `user:${user.id}` : `anon:${await ipHash(16)}`;
}

export async function checkRateLimit(key: string, config: RateLimitConfig): Promise<RateLimitResult> {
  try {
    const identifier = config.identifier || await viewerIdentifier();
    return await limiterDecision(`ratelimit:${key}:${identifier}`, identifier, config.windowMs, config.maxRequests, true);
  } catch (error) {
    // Only non-spending/read-only controls may degrade when persistence is unavailable.
    if (config.failClosed) throw dependencyUnavailable('required-rate-limit', error);
    return { allowed: true, remaining: config.maxRequests, resetAt: new Date(Date.now() + config.windowMs) };
  }
}

export const RATE_LIMITS = {
  ANON_CHAT: { windowMs: 60 * 1000, maxRequests: 10, failClosed: true },
  AUTH_GENERATION: { windowMs: 60 * 60 * 1000, maxRequests: 20 },
  AUTH_CHAT: { windowMs: 60 * 1000, maxRequests: 30, failClosed: true },
  SUGGESTED_QUESTIONS: { windowMs: 60 * 1000, maxRequests: 20 },
  API_GENERAL: { windowMs: 60 * 1000, maxRequests: 60 },
  AUTH_TRANSLATION: { windowMs: 60 * 1000, maxRequests: 500, failClosed: true },
  READ_ONLY: { windowMs: 60 * 1000, maxRequests: 100 }
};

export function rateLimitResponse(result: RateLimitResult): NextResponse | null {
  if (result.allowed) return null;
  const retryAfter = Math.max(1, result.retryAfter ?? 60);
  return NextResponse.json({
    error: 'Rate limit exceeded',
    message: `Too many requests. Please try again in ${retryAfter} seconds.`,
    retryAfter, resetAt: result.resetAt,
  }, { status: 429, headers: {
    'Retry-After': String(retryAfter),
    'X-RateLimit-Remaining': String(result.remaining),
    'X-RateLimit-Reset': result.resetAt.toISOString(),
  } });
}
