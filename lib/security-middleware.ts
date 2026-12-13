import type { User } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { apiError, unavailableResponse } from '@/lib/api-error';
import { checkRateLimit, RATE_LIMITS, rateLimitResponse } from '@/lib/rate-limiter';
import { AuditLogger } from '@/lib/audit-logger';
import { createClient } from '@/lib/supabase/server';
import { requestUser } from '@/lib/request-identity';
import { DependencyUnavailableError } from '@/lib/dependency-unavailable';
import { assertPaidDependencies } from '@/lib/paid-work';
import { validateCSRF, injectCSRFToken, getCSRFTokenFromCookie, validateCSRFToken } from '@/lib/csrf-protection';

interface SecurityConfig {
  rateLimit?: { windowMs: number; maxRequests: number };
  maxBodySize?: number;
  allowedMethods?: string[];
  csrfProtection?: boolean;
  paidWork?: boolean;
}

const localOrigins = new Set(['http://localhost:3000', 'http://localhost:3001', 'http://localhost:3002']);
const MB = 1024 * 1024;
const transcriptPost = { paidWork: true, maxBodySize: 10 * MB, allowedMethods: ['POST'] };
export const SECURITY_PRESETS = {
  TRANSCRIPT: transcriptPost,
  GENERATION: { ...transcriptPost, rateLimit: RATE_LIMITS.AUTH_GENERATION },
  PAID: { paidWork: true, rateLimit: RATE_LIMITS.API_GENERAL, maxBodySize: MB, allowedMethods: ['POST'] },
  PUBLIC: { rateLimit: RATE_LIMITS.API_GENERAL, maxBodySize: MB, allowedMethods: ['GET', 'POST'] },
  READ_ONLY: { csrfProtection: false, rateLimit: RATE_LIMITS.READ_ONLY, maxBodySize: MB, allowedMethods: ['GET'] },
  BILLING: { maxBodySize: 1024, allowedMethods: ['POST'] },
  VIDEO: { maxBodySize: MB, allowedMethods: ['POST'] },
};
const signedIn = {
  rateLimit: RATE_LIMITS.AUTH_GENERATION, maxBodySize: 5 * MB,
  allowedMethods: ['GET', 'POST', 'PUT', 'DELETE'], csrfProtection: true,
};

export type Viewer = { user: User; supabase: Awaited<ReturnType<typeof createClient>> };
type Handler = (req: NextRequest) => Promise<NextResponse>;
type AuthenticatedHandler = (req: NextRequest, viewer: Viewer) => Promise<NextResponse>;

export function withSecurity(handle: Handler, config: SecurityConfig = {}) {
  return secure({ handle }, config);
}

export function withUser(authenticated: AuthenticatedHandler, config: SecurityConfig = {}) {
  return secure({ authenticated }, { ...signedIn, ...config });
}

// A streaming request need not declare its length. Measure a clone so the
// handler can still read the original after the bounded check.
async function tooLarge(req: NextRequest, limit: number) {
  if (Number(req.headers.get('content-length')) > limit) return true;
  const reader = req.clone().body?.getReader();
  if (!reader) return false;
  let bytes = 0;
  while (bytes <= limit) {
    const { value, done } = await reader.read();
    if (done) return false;
    bytes += value.byteLength;
  }
  void reader.cancel().catch(() => {});
  return true;
}

function secure(route: { handle: Handler } | { authenticated: AuthenticatedHandler }, config: SecurityConfig): Handler {
  return async req => {
    try {
      if (config.allowedMethods && !config.allowedMethods.includes(req.method)) {
        return apiError(405, 'Method not allowed');
      }

      const path = new URL(req.url).pathname;
      let identifier: string | undefined;
      let run: () => Promise<NextResponse>;
      if ('authenticated' in route) {
        const supabase = await createClient();
        const user = await requestUser(supabase, 'signed-in');
        if (!user) {
          await AuditLogger.logSecurityEvent({ endpoint: path });
          return apiError(401, 'Authentication required');
        }
        identifier = `user:${user.id}`;
        run = () => route.authenticated(req, { supabase, user });
      } else {
        run = () => route.handle(req);
      }

      const rateLimit = config.rateLimit ?? (config.paidWork && RATE_LIMITS.API_GENERAL);
      if (rateLimit) {
        const limit = await checkRateLimit(path, { ...rateLimit, identifier, failClosed: config.paidWork });
        const denied = rateLimitResponse(limit);
        if (denied) {
          await AuditLogger.logRateLimitExceeded(path);
          return denied;
        }
      }

      const write = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
      if (write && config.maxBodySize && await tooLarge(req, config.maxBodySize)) {
        return apiError(413, 'Request body too large');
      }
      if (config.csrfProtection && write) {
        const csrf = await validateCSRF(req);
        if (!csrf.valid) {
          await AuditLogger.logSecurityEvent({
            endpoint: path, reason: 'CSRF validation failed', error: csrf.error,
          });
          return apiError(403, csrf.error || 'CSRF validation failed');
        }
      }

      if (config.paidWork) await assertPaidDependencies();

      const response = await run();
      response.headers.set('X-Content-Type-Options', 'nosniff');
      response.headers.set('X-Frame-Options', 'DENY');
      response.headers.set('X-XSS-Protection', '1; mode=block');
      response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
      response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
      const origin = req.headers.get('origin');
      if (origin && (origin === process.env.NEXT_PUBLIC_BASE_URL ||
          (process.env.NODE_ENV !== 'production' && localOrigins.has(origin)))) {
        response.headers.set('Access-Control-Allow-Origin', origin);
        response.headers.set('Access-Control-Allow-Credentials', 'true');
      }
      if (config.csrfProtection) {
        const token = getCSRFTokenFromCookie(req);
        if (!validateCSRFToken(token, token)) return injectCSRFToken(response).response;
      }
      return response;
    } catch (error) {
      if (error instanceof DependencyUnavailableError) return unavailableResponse();
      console.error('Security middleware error:', error);
      return apiError(500, 'Internal server error');
    }
  };
}
