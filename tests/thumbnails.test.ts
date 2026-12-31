import { afterEach, expect, it, vi } from 'vitest';
import { GET } from '@/app/thumbnails/[file]/route';

const webp = { headers: { 'Content-Type': 'image/webp' } };
const source = 'https://i.ytimg.com/vi_webp/abcdefghijk/hqdefault.webp';
const get = (file: string) => GET(new Request('https://www.longcut.ai/'), { params: Promise.resolve({ file }) });

afterEach(() => { vi.unstubAllGlobals(); });

it('serves the YouTube thumbnail', async () => {
  const fetch = vi.fn(async () => new Response('image', webp));
  vi.stubGlobal('fetch', fetch);
  const response = await get('abcdefghijk.webp');
  expect(fetch).toHaveBeenCalledWith(source, expect.anything());
  expect(response.headers.get('Content-Type')).toBe('image/webp');
  expect(await response.text()).toBe('image');
});

it.each([
  ['a removed video', async () => new Response(null, { status: 404 })],
  ['an error page', async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } })],
  ['a stalled download', async () => new Response(new ReadableStream({ start: c => c.error(new Error('stalled')) }), webp)],
  ['an outage', async () => { throw new Error('offline'); }],
])('sends the browser to YouTube for %s', async (_name, fetch) => {
  vi.stubGlobal('fetch', vi.fn(fetch));
  const response = await get('abcdefghijk.webp');
  expect([response.status, response.headers.get('Location')]).toEqual([302, source]);
});

it('fetches nothing for other names', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const file of ['abcdefghijk.jpg', '../abcdefghijk.webp', 'short.webp']) expect((await get(file)).status).toBe(404);
  expect(fetch).not.toHaveBeenCalled();
});
