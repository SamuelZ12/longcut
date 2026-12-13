import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { initialAIAttempt } from '@/lib/initial-ai-context';
import { withInitialAnalysis } from '@/lib/initial-analysis-spend';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/analysis-rpc', () => ({ analysisRpc: () => rpc }));
vi.mock('@/lib/transcript-spend', () => ({
  transcriptEligibility: async () => ({ allowed: true, tier: 'free', identifiers: ['viewer'] }),
}));
vi.mock('@/lib/guest-usage', () => ({ setGuestCookies: vi.fn() }));

const flow = '00000000-0000-4000-8000-000000000001';
const next = '00000000-0000-4000-8000-000000000002';
function request() {
  return new NextRequest('http://localhost/api/summary', {
    method: 'POST', headers: { 'x-analysis-flow': flow }, body: JSON.stringify({ videoId: 'abcdefghijk' }),
  });
}

beforeEach(() => {
  rpc.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

it.each([true, false])('does not dispatch after another chunk fails to finalize (second admitted=%s)', async allowed => {
  const entered = Promise.withResolvers<void>();
  const failed = Promise.withResolvers<void>();
  const second = vi.fn();
  let reserved = 0;
  rpc.mockImplementation(async (name, args) => {
    if (name === 'reserve_initial_ai_attempt') {
      if (++reserved === 1) return { allowed: true, reservation_id: flow };
      entered.resolve();
      await failed.promise;
      return allowed ? { allowed, reservation_id: next } : { allowed, reason: 'concurrency' };
    }
    return name !== 'finish_initial_ai_attempt' || args.p_id !== flow;
  });
  const handler = withInitialAnalysis('summary', async () => {
    const first = initialAIAttempt(() => entered.promise).finally(failed.resolve);
    await Promise.allSettled([first, initialAIAttempt(second)]);
    return NextResponse.json({});
  });
  expect((await handler(request())).status).toBe(503);
  expect(reserved).toBe(2);
  expect(second).not.toHaveBeenCalled();
  if (allowed) expect(rpc).toHaveBeenCalledWith('finish_initial_ai_attempt', { p_id: next, p_uncertain: false });
});

it.each([null, undefined, 'false', {}, false])('requires an explicit boolean from the flow checks (%j)', async reply => {
  rpc.mockResolvedValue(reply);
  const work = vi.fn(async () => NextResponse.json({}));
  for (const options of [{}, { reuse: vi.fn() }]) {
    const handle = withInitialAnalysis('summary', work, options);
    expect((await handle(request())).status).toBe(reply === false ? 409 : 503);
  }
  expect(work).not.toHaveBeenCalled();
});
