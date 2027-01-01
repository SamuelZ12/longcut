import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** Every route that asks a model. A new one fails the first test below until it is added to `tasks`. */
const writes = vi.hoisted(() => vi.fn());
vi.mock('@/lib/security-middleware', () => ({
  withSecurity: (handler: unknown) => handler, withUser: (handler: unknown) => handler, SECURITY_PRESETS: {},
}));
vi.mock('@/lib/initial-analysis-spend', () => ({
  withInitialAnalysis: (_name: unknown, handler: unknown) => handler, hasSavedHighlights: (topics: unknown) => !!topics,
  requireInitialAnalysisContext: () => {}, initialAnalysisErrorResponse: () => null, initialThemeDiscovery: (work: () => unknown) => work(),
}));
vi.mock('@/lib/request-identity', () => ({ requestUser: async () => ({ id: 'viewer' }) }));
vi.mock('@/lib/access-control', () => ({ hasUnlimitedVideoAllowance: () => true }));
vi.mock('@/lib/rate-limiter', () => ({ RATE_LIMITS: {}, checkRateLimit: async () => ({ allowed: true }), rateLimitResponse: () => null }));
vi.mock('@/lib/initial-ai-context', async original => ({
  ...await original<typeof import('@/lib/initial-ai-context')>(),
  initialAIContext: { getStore: () => ({ flow: { videoId: 'abcdefghijk' }, attempt: (send: () => unknown) => send(), assertHealthy() {} }) },
}));
vi.mock('@/lib/server-captions', async original => ({
  ...await original<typeof import('@/lib/server-captions')>(),
  serverCaptions: async (_: string, transcript: unknown) => ({ transcript, duration: 600 }),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => database() }));
vi.mock('@/lib/supabase/admin', () => ({ createServiceRoleClient: () => database() }));

const transcript = Array.from({ length: 40 }, (_, i) => ({ text: `Sentence number ${i}.`, start: i * 15, duration: 15 }));
const saved = { id: 'saved', youtube_id: 'abcdefghijk', title: 'Test video', author: 'Channel', transcript, duration: 600,
  topics: [{ title: 'A highlight', segments: [{ startSegmentIdx: 0, endSegmentIdx: 0 }] }], created_at: '2026-12-31T00:00:00Z' };
let row: typeof saved | null = null;
function database() {
  const query = {
    maybeSingle: async () => ({ data: row, error: null }),
    then: (done: (result: unknown) => void) => done({ data: null, error: null }),
  } as Record<string, unknown>;
  for (const name of ['select', 'eq', 'or', 'is']) query[name] = () => query;
  for (const name of ['insert', 'update', 'upsert', 'delete']) query[name] = (values: unknown) => { writes(name, values); return query; };
  return {
    from: () => query,
    rpc: async (name: string, values: unknown) => { writes(name, values); return { data: 'saved', error: null }; },
  };
}

const reel = [{ title: 'The start', quote: { timestamp: '[00:15-00:30]', text: 'Sentence number 1.' } }];
const takeaways = [0, 1, 2, 3].map(i => ({ label: `Point ${i}`, insight: 'Useful', timestamps: ['00:15'] }));
interface Task { body?: object; answer?: unknown; row?: typeof saved; oneProvider?: boolean }
const tasks: Record<string, Task[]> = {
  chat: [{ body: { message: 'Does it work?' }, answer: { answer: 'It works [00:15].' } }],
  'generate-image': [{ body: { videoId: 'abcdefghijk' }, oneProvider: true }],
  'generate-summary': [{ answer: takeaways }],
  'generate-topics': [{ body: { mode: 'smart' }, answer: reel }],
  'notes/enhance': [{ body: { quote: 'I like it, you know, right here.' }, answer: 'I like it right here.' }],
  'quick-preview': [{ answer: { overview: 'A short overview.' } }],
  'suggested-questions': [{ row: saved, answer: ['What is one?', 'What is two?', 'What is three?'] }],
  'top-quotes': [{ answer: [{ title: 'Start', quote: 'Sentence number 1.', timestamp: '00:15' }] }],
  translate: [{ body: { texts: ['Hello'], targetLanguage: 'es' }, answer: '[OUTPUT_0]Hola[/OUTPUT_0]' }],
  'video-analysis': [{ answer: reel }, { row: saved, body: { theme: 'Beginnings' }, answer: reel }],
};

const root = resolve(import.meta.dirname, '..');
function asksModel(file: string, seen = new Set<string>()): boolean {
  if (seen.has(file)) return false;
  seen.add(file);
  const source = readFileSync(file, 'utf8');
  if (file.endsWith('lib/ai-client.ts') || /https:\/\/[\w.]*(?:googleapis|openai|minimax|x\.ai)\b/.test(source) && file.endsWith('route.ts')) return true;
  return [...source.matchAll(/from ['"]((?:@\/|\.)[^'"]+)['"]/g)].some(([, name]) => {
    const base = name.startsWith('@/') ? join(root, name.slice(2)) : join(dirname(file), name);
    const found = ['.ts', '.tsx', '/index.ts'].map(end => base + end).find(path => statSync(path, { throwIfNoEntry: false }));
    return !!found && asksModel(found, seen);
  });
}

it('lists every route that asks a model', () => {
  const api = join(root, 'app/api');
  const routes = readdirSync(api, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('/route.ts'));
  const found = routes.filter(name => asksModel(join(api, name))).map(name => name.replace('/route.ts', ''));
  expect(found.sort(), 'Add the route to `tasks` in this file: a body that reaches the model, and a good answer').toEqual(Object.keys(tasks).sort());
});

const send = vi.fn<typeof fetch>();
const cases = Object.entries(tasks).flatMap(([route, list]) => list.map(task => [route + (task.body && 'theme' in task.body ? ' (theme)' : ''), route, task] as const));

beforeEach(() => {
  row = null;
  writes.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  for (const key of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'MINIMAX_API_KEY']) vi.stubEnv(key, 'mock');
  for (const key of ['XAI_API_KEY', 'OPENAI_BASE_URL', 'MINIMAX_API_BASE_URL', 'AI_DEFAULT_MODEL', 'AI_FAST_MODEL', 'AI_PRO_MODEL']) vi.stubEnv(key, undefined);
  vi.stubGlobal('fetch', send.mockReset());
  vi.stubGlobal('setTimeout', (work: () => void) => { queueMicrotask(work); return 0; });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function ask(route: string, task: Task) {
  row = task.row ?? null;
  const { POST } = await import(/* @vite-ignore */ join(root, 'app/api', route, 'route.ts'));
  const body = { videoId: 'abcdefghijk', transcript, videoInfo: { title: 'Test video', duration: 600 }, ...task.body };
  return POST(new NextRequest('http://localhost/api/test', { method: 'POST', body: JSON.stringify(body) })) as Promise<Response>;
}
const isModel = (url: unknown) => !String(url).includes('youtube.com');

it.each(cases)('%s says it failed, and saves nothing, when no model answers', async (_, route, task) => {
  vi.stubEnv('AI_PROVIDER', 'openai');
  send.mockImplementation(async url => isModel(url)
    ? Response.json({ error: { message: 'down' } }, { status: 500 }) : Response.json({ title: 'Test video' }));
  const response = await ask(route, task);
  expect(send.mock.calls.some(([url]) => isModel(url)), `never reached a model, so this proves nothing: ${response.status} ${await response.clone().text()}`).toBe(true);
  const admitted = !response.ok || response.headers.has('X-Chat-Fallback');
  expect(admitted, `answered ${response.status} ${await response.text()}. Return apiError(502, …): a stand-in would be shown and saved as real`).toBe(true);
  expect(writes).not.toHaveBeenCalled();
});

for (const [provider, host, refusal] of [
  ['openai', 'openai', { code: 'unsupported_country_region_territory', message: 'Country, region, or territory not supported' }],
  ['gemini', 'google', { message: 'User location is not supported for the API use.' }],
] as const) {
  it.each(cases)(`%s works from Hong Kong, which ${provider} refuses`, async (_, route, task) => {
    vi.stubEnv('AI_PROVIDER', provider);
    send.mockImplementation(async url => {
      if (!isModel(url)) return Response.json({ title: 'Test video' });
      if (String(url).includes('openai') || String(url).includes('google')) {
        return Response.json({ error: refusal }, { status: provider === 'openai' ? 403 : 400 });
      }
      const content = typeof task.answer === 'string' ? task.answer : JSON.stringify(task.answer);
      return Response.json({ choices: [{ message: { content } }] });
    });
    const response = await ask(route, task);
    // Only Gemini makes pictures, so the most this can do is say so.
    if (task.oneProvider) return expect(response.ok).toBe(false);
    const hosts = send.mock.calls.map(([url]) => String(url)).filter(isModel);
    expect(hosts[0]).toContain(host);
    expect(hosts.at(-1)).toContain('minimax');
    expect(response.ok, `answered ${response.status} ${await response.clone().text()}`).toBe(true);
    expect(response.headers.has('X-Chat-Fallback')).toBe(false);
  });
}
