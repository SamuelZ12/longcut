import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import VideoPage from '@/app/v/[slug]/page';

vi.mock('@/app/v/[slug]/restore-workspace', () => ({ RestoreWorkspace: () => null }));

const video = vi.hoisted(() => ({
  title: 'A < B', youtube_id: 'abcdefghijk', duration: 73, author: 'Author',
  transcript: [{ start: 0, duration: 73, text: 'Use <p> for paragraphs.' }],
  topics: [], updated_at: '2026-04-13',
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from: () => ({
      select() { return this; },
      eq() { return this; },
      maybeSingle: async () => ({ data: video }),
    }),
  }),
}));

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

it('permanently redirects an outdated slug so Google keeps the stored one as canonical', async () => {
  const error = await VideoPage({ params: Promise.resolve({ slug: 'old-title-abcdefghijk' }) }).catch(e => e);
  expect(error.digest).toBe('NEXT_REDIRECT;replace;/v/a-b-abcdefghijk;308;');
});

it('groups captions into minute paragraphs and leaves out empty sections', async () => {
  const original = video.transcript;
  video.transcript = [0, 30, 61].map(start => ({ start, duration: 30, text: `At ${start}.` }));
  try {
    const html = renderToStaticMarkup(await VideoPage({ params: Promise.resolve({ slug: 'a-b-abcdefghijk' }) }));
    expect(html).toContain('>At 0. At 30.</p>');
    expect(html).toContain('>At 61.</p>');
    expect(html).not.toMatch(/>(Summary|Highlights)</);
    expect(html).toContain('href="/analyze/abcdefghijk?cached=true&amp;slug=a-b-abcdefghijk"');
  } finally { video.transcript = original; }
});

it.each([['reload', true], ['back_forward', true], ['navigate', false]])('restores the workspace once after %s: %s', async (type, expected) => {
  vi.resetModules();
  const store = new Map<string, string>();
  vi.stubGlobal('sessionStorage', { setItem: (k: string, v: string) => store.set(k, v), getItem: (k: string) => store.get(k) ?? null });
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type }] as never);
  const { rememberWorkspace, shouldRestoreWorkspace } = await import('@/lib/video-session');
  rememberWorkspace('abcdefghijk');
  expect(shouldRestoreWorkspace('abcdefghijk')).toBe(expected);
  // Going back from the workspace must reach the public page.
  expect(shouldRestoreWorkspace('abcdefghijk')).toBe(false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
