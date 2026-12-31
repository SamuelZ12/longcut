import { createClient } from '@supabase/supabase-js';
import { expect, it, vi } from 'vitest';
import { libraryVideos } from '@/lib/video-cache';

function client(rows: unknown[], errorCode?: string) {
  const fetcher = vi.fn(async (url: RequestInfo | URL) => {
    const { searchParams } = new URL(String(url));
    expect(searchParams.get('user_id')).toBe('eq.viewer');
    expect(searchParams.get('order')).toBe('accessed_at.desc');
    expect(searchParams.get('select')).not.toMatch(/\*|transcript|summary|note/);
    if (errorCode && searchParams.get('select')?.includes('slug')) {
      return Response.json({ code: errorCode, message: 'query failed' }, { status: 400 });
    }
    return Response.json(rows);
  });
  return createClient('http://127.0.0.1:39487', 'local-fixture', {
    global: { fetch: fetcher },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

const saved = {
  id: 'entry', accessed_at: '2026-03-04', is_favorite: true,
  video: {
    youtube_id: 'abcdefghijk', title: 'Example', author: 'Author', duration: 100, thumbnail_url: 'thumbnail',
    topics: [{ title: 'topic', segments: [{ text: 'full quote' }] }], slug: 'older-abcdefghijk',
  },
};

it('passes the grid only card fields and retains valid saved slugs', async () => {
  const rows = await libraryVideos(client([saved]), 'viewer');
  expect(rows).toEqual([{
    id: 'entry', accessedAt: '2026-03-04', favorite: true, topicCount: 1,
    title: 'Example', author: 'Author', duration: 100, thumbnail: 'thumbnail',
    youtubeId: 'abcdefghijk', href: '/analyze/abcdefghijk?cached=true&slug=older-abcdefghijk',
  }]);
});

it('counts saved filler as no highlights', async () => {
  const video = { ...saved.video, topics: [{ title: 'Highlights from 00:00-05:00' }, { title: 'Highlights from 05:00-10:00' }] };
  expect((await libraryVideos(client([{ ...saved, video }]), 'viewer'))[0].topicCount).toBe(0);
});

it('handles two saves of the same video when both lookups saw a missing link', async () => {
  const links = new Set<string>();
  let lookups = 0;
  let release!: () => void;
  const bothRead = new Promise<void>(resolve => { release = resolve; });
  const transport: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/video_analyses')) return Response.json({ id: 'video' });
    if (url.pathname.endsWith('/profiles')) return Response.json({ id: 'viewer' });
    if (options?.method === 'GET') {
      const exists = links.has('viewer/video');
      if (++lookups === 2) release();
      await bothRead;
      if (exists) return Response.json({ id: 'entry' });
      return Response.json([]);
    }
    const row = JSON.parse(String(options?.body));
    const key = [row.user_id, row.video_id].join('/');
    if (links.has(key)) return Response.json({ code: '23505' }, { status: 409 });
    links.add(key);
    return Response.json({});
  };
  const supabase = createClient('http://127.0.0.1:39487', 'local-fixture', {
    global: { fetch: transport },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  vi.doMock('@/lib/security-middleware', () => ({
    SECURITY_PRESETS: {},
    withUser: (handler: (req: Request, viewer: unknown) => Promise<Response>) => (request: Request) => handler(request, { user: { id: 'viewer' }, supabase }),
  }));
  const { POST } = await import('@/app/api/link-video/route');
  const { NextRequest } = await import('next/server');
  const save = () => POST(new NextRequest('http://localhost/api/link-video', {
    method: 'POST', body: JSON.stringify({ videoId: 'abcdefghijk' }),
  }));
  const responses = await Promise.all([save(), save()]);
  expect(responses.map(response => response.status)).toEqual([200, 200]);
  const bodies = await Promise.all(responses.map(response => response.json()));
  expect(bodies.map(body => body.alreadyLinked).sort()).toEqual([false, true]);
  expect([...links]).toEqual(['viewer/video']);
});

it('can load saved videos from the checked-in schema without a slug column', async () => {
  const legacy = { ...saved, video: { ...saved.video, slug: undefined } };
  expect(await libraryVideos(client([legacy], '42703'), 'viewer')).toEqual([
    expect.objectContaining({ id: 'entry', href: '/analyze/abcdefghijk?cached=true&slug=example-abcdefghijk' }),
  ]);
});

it('distinguishes an empty library from a failed lookup', async () => {
  expect(await libraryVideos(client([]), 'viewer')).toEqual([]);
  await expect(libraryVideos(client([], '57014'), 'viewer')).rejects.toMatchObject({ code: '57014' });
});

it('treats a missing legacy slug column as a miss only for the slug lookup', async () => {
  const { findAnalysis } = await import('@/lib/video-cache');
  const read = vi.fn(async (url: RequestInfo | URL) => {
    const params = new URL(String(url)).searchParams;
    if (params.get('select')?.includes('slug') || params.has('slug') || params.has('youtube_id')) {
      return Response.json({ code: '42703', message: 'Missing column' }, { status: 400 });
    }
    return Response.json([{ title: 'Example', youtube_id: 'abcdefghijk', updated_at: '2026-01-01' }], { headers: { 'content-range': '0-0/1' } });
  });
  const supabase = createClient('http://127.0.0.1:39487', 'local-fixture', {
    global: { fetch: read }, auth: { persistSession: false, autoRefreshToken: false },
  });
  expect(await findAnalysis(supabase, 'example-abcdefghijk', 'slug')).toBeNull();
  await expect(findAnalysis(supabase, 'abcdefghijk')).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  const { videoUrls } = await import('@/lib/sitemap');
  const pages = await videoUrls(supabase, '0'.repeat(32), 'f'.repeat(32));
  expect(pages?.map(page => page.url)).toContain('https://www.longcut.ai/v/example-abcdefghijk');
});
