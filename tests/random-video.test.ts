import { createClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';

const sample = { youtube_id: 'zn2JNbZwf00', title: 'Sample Title', author: 'Channel Name', language: null, highlight: null };
const filler = { ...sample, youtube_id: 'filler00000', title: 'Real title', language: 'en', highlight: 'Highlights from 00:00-05:00' };
const oldest = { ...filler, highlight: 'Part 1', created_at: '2025-11-01T00:00:00Z' };
const real = { ...sample, youtube_id: '9jK-NcRmVcw', title: 'The Final Countdown', author: 'Europe', language: 'en', highlight: 'A strong opening' };
const videos = [sample, filler, oldest, real, filler].map((video, id) => ({ ...video, id: `${id}` }));

const transport: typeof fetch = async (input, init) => {
  const params = new URL(String(input)).searchParams;
  const hidden = params.get('title')?.replace(/^neq\./, '');
  const rows = videos.filter(({ title }) => title !== hidden);
  if (init?.method === 'HEAD') return new Response(null, { headers: { 'content-range': `*/${rows.length}` } });
  const readsHighlights = params.get('select')?.includes('topics');
  // Sorting opens the highlights of every saved video, which runs past the database's time limit.
  if (readsHighlights && params.has('order')) return Response.json({ code: '57014', message: 'statement timeout' }, { status: 500 });
  if (readsHighlights) return Response.json(rows.filter(({ id }) => params.get('id')?.includes(id)).map(({ id, highlight }) => ({ id, title: highlight })));
  const start = Number(params.get('offset') ?? 0);
  return Response.json(rows.slice(start, start + Number(params.get('limit') ?? rows.length)));
};
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => createClient('http://127.0.0.1:39487', 'local-fixture', {
  global: { fetch: transport }, auth: { persistSession: false, autoRefreshToken: false },
}) }));
vi.mock('@/lib/security-middleware', () => ({ SECURITY_PRESETS: {}, withSecurity: (handler: unknown) => handler }));

import { GET } from '@/app/api/random-video/route';

it.each([0, 0.3, 0.5, 0.99])('never picks a placeholder video (random %s)', async random => {
  vi.spyOn(Math, 'random').mockReturnValue(random);
  const response = await GET(new NextRequest('http://localhost/api/random-video'));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ youtubeId: real.youtube_id });
});
