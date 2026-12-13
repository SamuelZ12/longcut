import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { headers } from 'next/headers';
import { dependencyUnavailable } from '@/lib/dependency-unavailable';

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuidV4(value: unknown): value is string {
  return typeof value === 'string' && uuidV4.test(value);
}

// Only a missing session may be treated as an anonymous viewer for metered work.
export async function requestUser(client: SupabaseClient, access: 'guest-allowed' | 'signed-in' = 'guest-allowed') {
  const { data: { user }, error } = await client.auth.getUser().catch(cause => {
    throw dependencyUnavailable('auth', cause);
  });
  if (!error) return user;
  if (error.name === 'AuthSessionMissingError') return null;
  // Only routes that require sign-in can safely prompt for a new session here.
  if (access === 'signed-in' && ['bad_jwt', 'session_expired', 'refresh_token_not_found'].includes(error.code ?? '')) return null;
  throw dependencyUnavailable('auth', error);
}

export async function ipHash(length: 16 | 32) {
  return createHash('sha256').update(await trustedRequestIp()).digest('hex').slice(0, length);
}

/**
 * Cloudflare's edge sets cf-connecting-ip on every request to a Worker and
 * overwrites any client copy. Never trust client-supplied XFF chains.
 */
export async function trustedRequestIp(): Promise<string> {
  if (globalThis.navigator?.userAgent !== 'Cloudflare-Workers') {
    // Local development has one shared identity; forged headers cannot create budgets.
    if (process.env.NODE_ENV !== 'production') return '127.0.0.1';
    throw dependencyUnavailable('trusted-client-ip');
  }
  const value = (await headers()).get('cf-connecting-ip')?.trim();
  if (!value || value.includes('%') || !isIP(value)) throw dependencyUnavailable('trusted-client-ip');
  if (isIP(value) === 4) return value;
  const normalized = new URL(`http://[${value}]/`).hostname.slice(1, -1);
  // Normalize IPv4-mapped IPv6 to the same identity as IPv4.
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(normalized);
  if (mapped) {
    const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return normalized;
}
