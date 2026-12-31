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

it.each([['2026-04-01T12:00:00Z', 0], ['2026-04-02T00:00:00Z', 1]])('reads a "Part 1" title by the age of the video (%s)', async (created_at, count) => {
  const video = { ...saved.video, created_at, topics: [{ title: 'Part 1' }] };
  expect((await libraryVideos(client([{ ...saved, video }]), 'viewer'))[0].topicCount).toBe(count);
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

it('never asks for the creator column as a client, and still recognises the creator', async () => {
  const queries: { role: string; select: string | null }[] = [];
  const row = { id: 'saved', youtube_id: 'abcdefghijk', title: 'Title', duration: 10, transcript: [], topics: [], language: 'en' };
  const database = (role: string, creator?: string) => createClient('http://127.0.0.1:39487', 'local-fixture', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => {
      const { pathname, searchParams } = new URL(String(input));
      if (pathname.endsWith('/user_videos')) return new Response(null, { status: 201 });
      if (!pathname.endsWith('/video_analyses')) return Response.json([]);
      queries.push({ role, select: searchParams.get('select') });
      // What Postgres does once clients hold no grant on created_by.
      const hidden = /\*|created_by/.test(searchParams.get('select') ?? '') || searchParams.has('created_by');
      if (role === 'client' && hidden) return Response.json({ code: '42501', message: 'permission denied' }, { status: 403 });
      const asked = searchParams.get('created_by');
      return Response.json(asked && asked !== `eq.${creator}` ? [] : [row]);
    } },
  });
  vi.resetModules();
  let creator = 'viewer';
  vi.doMock('@/lib/supabase/admin', () => ({ createServiceRoleClient: () => database('server', creator) }));
  vi.doMock('@/lib/supabase/server', () => ({ createClient: async () => {
    const client = database('client');
    vi.spyOn(client.auth, 'getUser').mockResolvedValue({ data: { user: { id: 'viewer' } }, error: null } as any);
    return client;
  } }));
  vi.doMock('@/lib/security-middleware', () => ({ SECURITY_PRESETS: {}, withSecurity: (handler: unknown) => handler }));
  const { POST } = await import('@/app/api/check-video-cache/route');
  const { NextRequest } = await import('next/server');
  const read = async () => (await POST(new NextRequest('http://localhost/api/check-video-cache', {
    method: 'POST', body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=abcdefghijk' }),
  }))).json();
  expect(await read()).toMatchObject({ status: 'found', ownedByCurrentUser: true, videoInfo: { title: 'Title', language: 'en' } });
  creator = 'someone-else';
  const other = await read();
  expect(other).toMatchObject({ status: 'found', ownedByCurrentUser: false });
  expect(JSON.stringify(other)).not.toContain('someone-else');
  expect(queries.filter(query => query.role === 'client')).toHaveLength(2);
});
