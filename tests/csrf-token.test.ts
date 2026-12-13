import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({
  auth: { getUser: async () => ({ data: { user: null }, error: Object.assign(new Error('Auth session missing!'), { name: 'AuthSessionMissingError' }) }) },
}) }));
vi.mock('@/lib/audit-logger', () => ({
  AuditLogger: { logSecurityEvent: vi.fn(), logRateLimitExceeded: vi.fn() },
}));

import { GET } from '@/app/api/csrf-token/route';
import { validateCSRF, validateCSRFToken } from '@/lib/csrf-protection';

describe('/api/csrf-token', () => {
  it('gives a guest a token that passes CSRF validation', async () => {
    const response = await GET(new NextRequest('https://www.longcut.ai/api/csrf-token'));
    expect(response.status).toBe(200);

    const token = response.headers.get('X-CSRF-Token');
    expect(response.cookies.get('csrf-token')?.value).toBe(token);

    const post = new NextRequest('https://www.longcut.ai/api/analysis-intents', {
      method: 'POST',
      headers: { 'X-CSRF-Token': token!, cookie: `csrf-token=${token}` },
    });
    expect(await validateCSRF(post)).toEqual({ valid: true });
  });
});

it('requires both token copies with exactly 64 equal characters', () => {
  const good = 'a'.repeat(64);
  for (const left of [null, '', 'a', good, good + 'a']) {
    for (const right of [null, '', 'a', good, good + 'a', 'b'.repeat(64)]) {
      expect(validateCSRFToken(left, right)).toBe(left === good && right === good);
    }
  }
});
