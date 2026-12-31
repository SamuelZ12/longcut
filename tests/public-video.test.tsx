// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import VideoPage from '@/app/v/[slug]/page';

const replace = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', async original => ({
  ...await original<typeof import('next/navigation')>(), useRouter: () => ({ replace }),
}));
vi.mock('@/app/v/[slug]/restore-workspace', () => ({ RestoreWorkspace: () => null }));

const video = vi.hoisted(() => ({
  title: 'A < B', youtube_id: 'abcdefghijk', duration: 73, author: 'Author',
  transcript: [{ start: 0, duration: 73, text: 'Use <p> for paragraphs.' }],
  topics: [], updated_at: '2026-04-13',
}));
const from = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from: () => from() ?? ({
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

it('shows summary links as plain text', async () => {
  Object.assign(video, { summary: 'See [this offer](https://spam.example) ![x](https://spam.example/x.png)' });
  try {
    const html = renderToStaticMarkup(await VideoPage({ params: Promise.resolve({ slug: 'a-b-abcdefghijk' }) }));
    const page = html.replace(/<script[\s\S]*?<\/script>/g, '');
    expect(page).toContain('See this offer');
    expect(page).not.toContain('spam.example');
  } finally { Reflect.deleteProperty(video, 'summary'); }
});

it.each([[{ workspace: 'abcdefghijk' }, 1], [{ workspace: 'other123456' }, 0], [null, 0]])('reopens the workspace only from its own history entry (%j)', async (entry, times) => {
  const { RestoreWorkspace } = await vi.importActual<typeof import('@/app/v/[slug]/restore-workspace')>('@/app/v/[slug]/restore-workspace');
  window.history.replaceState(entry, '');
  replace.mockClear();
  render(<RestoreWorkspace videoId="abcdefghijk" path="/analyze/abcdefghijk" />);
  expect(replace).toHaveBeenCalledTimes(times);
  window.history.replaceState(null, '');
});

it.each(['t-1%20AND%201%3D1', "t-x'; SELECT pg_sleep(5);--"])('answers not found to an injection probe without a query (%s)', async slug => {
  from.mockClear();
  const error = await VideoPage({ params: Promise.resolve({ slug }) }).catch(e => e);
  expect(error.digest).toBe('NEXT_HTTP_ERROR_FALLBACK;404');
  expect(from).not.toHaveBeenCalled();
});
