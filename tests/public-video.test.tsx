import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import VideoPage from '@/app/v/[slug]/page';
import sitemap from '@/app/sitemap';

vi.mock('@/app/v/[slug]/video-page-client', () => ({ VideoPageClient: () => null }));

const limit = vi.hoisted(() => vi.fn());
const query = vi.hoisted(() => vi.fn());
const video = vi.hoisted(() => ({
  title: 'A < B', youtube_id: 'abcdefghijk', duration: 73, author: 'Author',
  transcript: [{ start: 0, duration: 73, text: 'Use <p> for paragraphs.' }],
  topics: [], updated_at: '2026-04-13',
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from: () => ({
      select() { return this; },
      order() { return this; },
      eq() { return this; },
      limit(n: number) { limit(n); return this; },
      overrideTypes: () => query() ?? Promise.resolve({ data: [video] }),
      maybeSingle: async () => ({ data: video }),
    }),
  }),
}));

it('lists the shared video without advertising the missing library page', async () => {
  const paths = (await sitemap()).map(item => new URL(item.url).pathname);
  expect(paths).toContain('/v/a-b-abcdefghijk');
  expect(paths).not.toContain('/library');
  expect(limit).toHaveBeenCalledWith(50000 - 2);
});

it('keeps markup in titles and transcripts as text in both structured data records', async () => {
  const html = renderToStaticMarkup(await VideoPage({ params: Promise.resolve({ slug: 'a-b-abcdefghijk' }) }));
  const records = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(match => match[1]);
  expect(records).toHaveLength(2);
  for (const record of records) expect(record).not.toContain('<');
  expect(JSON.parse(records[0]).name).toBe(video.title);
  expect(JSON.parse(records[1]).articleBody).toBe(video.transcript[0].text);
});

it('does not index a missing author or crash on an invalid summary field', async () => {
  const { generateMetadata } = await import('@/app/v/[slug]/page');
  const original = { ...video };
  try {
    Object.assign(video, { author: null, summary: { content: [] } });
    const result = await generateMetadata({ params: Promise.resolve({ slug: 'a-b-abcdefghijk' }) });
    expect(result.description).toContain(video.title);
    expect(result.keywords).not.toContain('null videos');
  } finally {
    Reflect.deleteProperty(video, 'summary');
    Object.assign(video, original);
  }
});

it('does not serve an empty video sitemap on a database outage', async () => {
  const failure = new Error('no connection');
  query.mockResolvedValueOnce({ error: failure, data: null });
  await expect(sitemap()).rejects.toBe(failure);
});
