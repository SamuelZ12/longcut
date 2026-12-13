import { trustedRequestIp } from '@/lib/request-identity';
import { createServiceRoleClient } from '@/lib/supabase/admin';
import { checked } from '@/lib/supabase/result';
import { dependencyUnavailable } from '@/lib/dependency-unavailable';
import { createClient } from '@/lib/supabase/server';
import { headers } from 'next/headers';
import type { SupabaseClient } from '@supabase/supabase-js';

type Details = Record<string, unknown>;
type AuditEntry = {
  action: 'SUBSCRIPTION_CREATED' | 'SUBSCRIPTION_UPDATED' | 'SUBSCRIPTION_CANCELED'
    | 'TOPUP_PURCHASED' | 'PAYMENT_FAILED' | 'UNAUTHORIZED_ACCESS' | 'RATE_LIMIT_EXCEEDED';
  resourceType: string;
  resourceId?: string;
  details?: Details;
  userId?: string;
};

function sanitize(details?: Details) {
  // Redact nested fields on the JSON copy without modifying the caller's data.
  return JSON.parse(JSON.stringify(details ?? null), (key, value: unknown) => {
    if (/password|token|secret|key/i.test(key)) return '[REDACTED]';
    if (typeof value === 'string' && value.length > 1000) return value.slice(0, 1000) + '... [TRUNCATED]';
    return value;
  });
}

async function log(entry: AuditEntry, client?: SupabaseClient) {
  try {
    const userId = entry.userId || (await (await createClient()).auth.getUser()).data.user?.id;
    const db = client ?? createServiceRoleClient();
    let request: Headers | undefined;
    try { request = await headers(); }
    catch { /* Webhooks may run without request headers. */ }
    checked(await db.from('audit_logs').insert({
      user_id: userId,
      action: entry.action,
      resource_type: entry.resourceType,
      resource_id: entry.resourceId,
      details: sanitize(entry.details),
      ip_address: await trustedRequestIp().catch(() => 'unknown'),
      user_agent: request?.get('user-agent') || 'unknown',
      created_at: new Date().toISOString(),
    }));
  } catch (error) {
    // A logging failure must not interrupt the operation being recorded.
    dependencyUnavailable('audit', error);
  }
}

export const AuditLogger = {
  log,
  logSecurityEvent(details: Details) {
    return log({
      action: 'UNAUTHORIZED_ACCESS', resourceType: 'SECURITY',
      details: { ...details, timestamp: new Date().toISOString() },
    });
  },
  logRateLimitExceeded(endpoint: string) {
    return log({
      action: 'RATE_LIMIT_EXCEEDED', resourceType: 'API',
      details: { endpoint, identifier: 'api-endpoint', timestamp: new Date().toISOString() },
    });
  },
};
