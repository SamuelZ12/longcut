import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GET } from '@/app/sitemap.xml/route';
import robots from '@/app/robots';

const index = 'https://www.longcut.ai/sitemap.xml';
const updated_at = '2026-01-01T12:00:00Z';

beforeEach(() => {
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
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const params = new URL(input).searchParams;
    const [first, last] = params.getAll('id').map(filter => filter.slice(4));
    const matches = rows.filter(row => row.id >= first && row.id <= last);
    if (init.method === 'HEAD') {
      return new Response(null, { headers: { 'content-range': `*/${matches.length}` } });
    }
    return Response.json(matches.slice(0, 1000));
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
  ]));
  expect(await locations(chunk)).toEqual([
    'https://www.longcut.ai/v/old-abcdefghijk',
    'https://www.longcut.ai/v/a-b-12345678901',
  ]);
});

it('rejects malformed ranges before querying the database', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  expect((await GET(new Request(`${index}?chunk=bad`))).status).toBe(404);
  expect(fetch).not.toHaveBeenCalled();
});

it('does not publish an empty sitemap on a database outage', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ code: '57014' }, { status: 400 }));
  await expect(GET(new Request(index))).rejects.toBeDefined();
  await expect(GET(new Request(chunk))).rejects.toMatchObject({ code: '57014' });
});
