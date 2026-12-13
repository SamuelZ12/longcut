import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuditLogger } from '@/lib/audit-logger';

const audit = vi.hoisted(() => ({ session: vi.fn(), write: vi.fn() }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({
  'x-forwarded-for': '192.0.2.2', 'cf-connecting-ip': '192.0.2.3', 'user-agent': 'fixture',
}) }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'actor' } } }) },
    from: () => ({ insert: audit.session }),
  }),
}));
vi.mock('@/lib/supabase/admin', () => ({
  createServiceRoleClient: () => ({ from: () => ({ insert: audit.write }) }),
}));

beforeEach(() => {
  audit.write.mockResolvedValue({ error: null });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

it('looks up the actor in the session but writes the server event with the authorized client', async () => {
  await AuditLogger.logSecurityEvent({ endpoint: '/api/notes' });
  expect(audit.session).not.toHaveBeenCalled();
  expect(audit.write).toHaveBeenCalledWith(expect.objectContaining({ user_id: 'actor', action: 'UNAUTHORIZED_ACCESS' }));
});

it('reports a refused insert without interrupting the request or printing the full record', async () => {
  audit.write.mockResolvedValueOnce({ error: { message: 'sensitive test metadata', code: '42501' } });
  await AuditLogger.logRateLimitExceeded('/api/notes');
  expect(console.error).toHaveBeenCalledOnce();
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('sensitive test metadata');
});

it('uses the same edge address as admission for security logs', async () => {
  vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });
  await AuditLogger.logRateLimitExceeded('/api/notes');
  expect(audit.write).toHaveBeenCalledWith(expect.objectContaining({ ip_address: '192.0.2.3' }));
});

it('production only shares credentials with the configured origin', async () => {
  const { NextRequest, NextResponse } = await import('next/server');
  const { withSecurity } = await import('@/lib/security-middleware');
  const handler = withSecurity(async () => NextResponse.json({ ok: true }));
  const read = async (origin: string) => {
    const response = await handler(new NextRequest('http://localhost/api', { headers: { origin } }));
    return response.headers.get('Access-Control-Allow-Origin');
  };
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://example.invalid');
  try {
    expect(await read('http://localhost:3001')).toBeNull();
    expect(await read('https://example.invalid')).toBe('https://example.invalid');
    vi.stubEnv('NODE_ENV', 'development');
    expect(await read('http://localhost:3001')).toBe('http://localhost:3001');
  } finally {
    vi.unstubAllEnvs();
  }
});
