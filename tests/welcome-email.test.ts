import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getWelcomeHtmlBody } from '@/lib/email/templates/welcome';
import { POST } from '@/app/api/email/send-welcome/route';

const db = vi.hoisted(() => ({ find: vi.fn(), cancel: vi.fn(), send: vi.fn() }));
vi.mock('@/lib/email/send', () => ({ sendEmail: db.send }));
vi.mock('@/lib/supabase/admin', () => ({
  createServiceRoleClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: db.find }) }),
      update: (data: unknown) => ({ eq: () => db.cancel(data) }),
    }),
  }),
}));

const job = {
  userId: '11111111-1111-4111-8111-111111111111',
  emailId: '22222222-2222-4222-8222-222222222222',
  email: 'person@example.invalid',
};
function processJob() {
  return POST(new NextRequest('http://localhost/api/email/send-welcome', {
    method: 'POST', body: JSON.stringify(job), headers: { 'X-Internal-API-Key': 'test' },
  }));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('INTERNAL_API_KEY', 'test');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); });

it('leaves a failed profile lookup for the queue to retry', async () => {
  db.find.mockResolvedValue({ error: { code: 'TIMEOUT' }, data: null });
  expect((await processJob()).status).toBe(500);
  expect(db.send).not.toHaveBeenCalled();
  expect(db.cancel).not.toHaveBeenCalled();
});

it('cancels a job for a missing profile without sending email', async () => {
  db.find.mockResolvedValue({ error: null, data: null });
  db.cancel.mockResolvedValue({ error: null });
  const response = await processJob();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ success: false, reason: 'user_not_found' });
  expect(db.send).not.toHaveBeenCalled();
  expect(db.cancel).toHaveBeenCalledWith(expect.objectContaining({ status: 'cancelled' }));
});

it('does not acknowledge a cancellation that failed to save', async () => {
  db.find.mockResolvedValue({ error: null, data: null });
  db.cancel.mockResolvedValue({ error: { code: 'TIMEOUT' } });
  expect((await processJob()).status).toBe(500);
  expect(db.send).not.toHaveBeenCalled();
});

it.each(['other@example.invalid', null])('cancels a job for a stale email (profile email %s)', async email => {
  db.find.mockResolvedValue({ error: null, data: { id: job.userId, email } });
  db.cancel.mockResolvedValue({ error: null });
  expect((await processJob()).status).toBe(200);
  expect(db.send).not.toHaveBeenCalled();
  expect(db.cancel).toHaveBeenCalledWith(expect.objectContaining({ status: 'cancelled' }));
});

it('treats a profile name as literal text in the greeting', () => {
  expect(getWelcomeHtmlBody('Anne & <B>')).toContain('<p>Hey Anne &amp; &lt;B&gt;,</p>');
  expect(getWelcomeHtmlBody(null)).toContain('<p>Hey,</p>');
});

it('reuses a single delivery key when retrying the same queue entry', async () => {
  db.find.mockResolvedValue({ error: null, data: { id: job.userId, email: job.email } });
  db.send.mockRejectedValueOnce(new Error('lost response')).mockResolvedValueOnce({ id: 'sent' });
  const rejected = await processJob();
  expect(rejected.status).toBe(500);
  expect(await rejected.json()).toEqual({ error: 'Failed to send email' });
  expect((await processJob()).status).toBe(200);
  expect(db.send.mock.calls.map(([message]) => message.idempotencyKey)).toEqual(Array(2).fill('welcome/' + job.emailId));
});
