import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST as summary } from '@/app/api/generate-summary/route';
import { POST as questions } from '@/app/api/suggested-questions/route';
import { POST as quotes } from '@/app/api/top-quotes/route';
import { POST as preview } from '@/app/api/quick-preview/route';

const generate = vi.hoisted(() => vi.fn());
vi.mock('@/lib/ai-client', () => ({ generateAIResponse: generate }));
vi.mock('@/lib/security-middleware', () => ({ withSecurity: (fn: unknown) => fn, SECURITY_PRESETS: {} }));
vi.mock('@/lib/initial-analysis-spend', () => ({ withInitialAnalysis: (_: string, fn: unknown) => fn }));
vi.mock('@/lib/rate-limiter', () => ({ RATE_LIMITS: {} }));
const request = (transcript: unknown, fields: object = {}) => new NextRequest('http://localhost/api/prompt', {
  method: 'POST', body: JSON.stringify({ transcript, videoInfo: { title: 'Example' }, ...fields }),
});
beforeEach(() => { generate.mockReset(); });

it.each([summary, questions, quotes])('does not send unusable captions to a model', async handler => {
  for (const rows of [[], [{}], [null], [{ start: -1, duration: 1, text: 'text' }], [{ start: 0, duration: 2, text: ' ' }]]) {
    expect((await handler(request(rows))).status).toBe(400);
  }
  expect(generate).not.toHaveBeenCalled();
});

it('validates preview captions and optional fields before use while keeping empty previews local', async () => {
  const row = { start: 0, duration: 1, text: 'Example' };
  expect((await preview(request([null]))).status).toBe(400);
  expect((await preview(request([row], { videoDescription: 1 }))).status).toBe(400);
  expect((await preview(request([row], { tags: 'wrong' }))).status).toBe(400);
  expect((await preview(request([]))).status).toBe(200);
  expect(generate).not.toHaveBeenCalled();
});
