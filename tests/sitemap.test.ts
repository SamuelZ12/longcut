import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import robots from '@/app/robots';

const index = 'https://www.longcut.ai/sitemap.xml';
const updated_at = '2026-01-01T12:00:00Z';

let GET: typeof import('@/app/sitemap.xml/route').GET;

beforeEach(async () => {
  vi.resetModules();
  ({ GET } = await import('@/app/sitemap.xml/route'));
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://localhost:39487');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'fixture');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function locations(url: string) {
  const response = await GET(new Request(url));
  expect(response.headers.get('content-type')).toContain('application/xml');
  return [...(await response.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
}

it('covers skewed ID ranges exactly once, even when all timestamps tie', async () => {
  const rows = Array.from({ length: 2001 }, (_, i) => ({
    id: (BigInt(i) * BigInt(2) ** BigInt(114)).toString(16).padStart(32, '0'),
    youtube_id: String(i).padStart(11, '0'), title: 'Video', updated_at,
  }));
  rows.push({ ...rows[0], id: 'f'.repeat(32), youtube_id: 'abcdefghijk' });
  vi.stubGlobal('fetch', async (input: string) => {
    const params = new URL(input).searchParams;
    const [first, last] = params.getAll('id').map(filter => filter.slice(4));
    const matches = rows.filter(row => row.id >= first && row.id <= last);
    if (params.get('select') === 'id') {
      return Response.json(matches.slice(0, 1), { headers: { 'content-range': `*/${matches.length}` } });
    }
    return Response.json(matches.slice(0, 1000), { headers: { 'content-range': `0-999/${matches.length}` } });
  });

  expect(robots().sitemap).toBe(index);
  const chunks = await locations(index);
  const urls: string[] = [];
  for (const chunk of chunks) {
    const pages = await locations(chunk);
    expect(pages.length).toBeGreaterThan(0);
    expect(pages.length).toBeLessThanOrEqual(1000);
    urls.push(...pages);
  }
  expect(urls.sort()).toEqual([
    'https://www.longcut.ai/', 'https://www.longcut.ai/pricing',
    ...rows.map(row => `https://www.longcut.ai/v/video-${row.youtube_id}`),
  ].sort());
});

const chunk = `${index}?chunk=${'0'.repeat(32)}-${'0'.repeat(31)}f`;

it('retains matching legacy slugs, rebuilds stale ones and skips missing paths', async () => {
  vi.stubGlobal('fetch', async () => Response.json([
    { title: 'New', youtube_id: 'abcdefghijk', slug: 'old-abcdefghijk', updated_at },
    { title: 'A < B', youtube_id: '12345678901', slug: 'wrong', updated_at },
    { title: 'Missing', youtube_id: '', slug: null, updated_at },
  ], { headers: { 'content-range': '0-2/3' } }));
  expect(await locations(chunk)).toEqual([
    'https://www.longcut.ai/v/old-abcdefghijk',
    'https://www.longcut.ai/v/a-b-12345678901',
  ]);
});

it('rejects malformed ranges before querying the database', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  expect((await GET(new Request(`${index}?chunk=bad`))).status).toBe(404);
  const entireTable = `${index}?chunk=${'0'.repeat(32)}-${'f'.repeat(32)}`;
  expect((await GET(new Request(entireTable))).status).toBe(404);
  expect(fetch).not.toHaveBeenCalled();
});

it('does not publish an empty sitemap on a database outage', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ code: '57014' }, { status: 400 }));
  await expect(GET(new Request(index))).rejects.toBeDefined();
  await expect(GET(new Request(chunk))).rejects.toMatchObject({ code: '57014' });
});

it('does not publish partial or empty chunks after the index changes', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json(Array(1000).fill({}), { headers: { 'content-range': '0-999/1001' } }))
    .mockResolvedValueOnce(Response.json([], { headers: { 'content-range': '*/0' } })));
  const overflow = await GET(new Request(chunk));
  expect(overflow.status).toBe(503);
  expect(overflow.headers.get('cache-control')).toBe('no-store');
  expect((await GET(new Request(chunk))).status).toBe(404);
});

it('keeps cacheable sitemap responses independent of the visitor session', async () => {
  const { middleware } = await import('@/middleware');
  const session = await import('@/lib/supabase/middleware');
  const update = vi.spyOn(session, 'updateSession');
  const response = await middleware(new NextRequest(chunk));
  expect(update).not.toHaveBeenCalled();
  expect(response.headers.has('set-cookie')).toBe(false);
});

it('drops a deleted range and ignores rows without a video ID or slug', async () => {
  let deleted = false;
  vi.stubGlobal('fetch', async (input: string) => {
    const params = new URL(input).searchParams;
    const hasPath = params.get('or') === '(youtube_id.neq."",slug.neq."")';
    const first = params.get('id') === `gte.${'0'.repeat(32)}`;
    const count = first && !deleted ? 1 : hasPath ? 0 : 1;
    return Response.json([], { headers: { 'content-range': `*/${count}` } });
  });
  const chunks = await locations(index);
  expect(chunks).toHaveLength(2);
  deleted = true;
  expect((await GET(new Request(chunks[1]))).status).toBe(404);
  expect(await locations(index)).toEqual([`${index}?chunk=pages`]);
});
