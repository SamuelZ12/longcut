import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { serverMade } from '@/lib/server-made';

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
  serverCaptions: async (_: string, transcript: object[]) => serverMade({ transcript, duration: 600 }),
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
/** `shows` is the part of the answer that must reach the caller. `empty` is a reply with nothing in it, when that isn't plain nonsense. */
interface Task { body?: object; answer?: unknown; shows?: string; empty?: unknown; row?: typeof saved; oneProvider?: boolean }
const tasks: Record<string, [Task, ...Task[]]> = {
  chat: [{ body: { message: 'Does it work?' }, answer: { answer: 'It works [00:15].' }, shows: 'It works [00:15].' }],
  'generate-image': [{ body: { videoId: 'abcdefghijk' }, oneProvider: true }],
  'generate-summary': [
    { answer: takeaways, shows: 'Point 3' },
    { row: saved, body: { videoInfo: { title: saved.title, author: saved.author } }, answer: takeaways, shows: 'Point 3' },
  ],
  'generate-topics': [{ body: { mode: 'smart' }, answer: reel, shows: 'The start' }],
  'notes/enhance': [{ body: { quote: 'I like it, you know, right here.' }, answer: 'I like it right here.', shows: 'I like it right here.', empty: '""' }],
  'quick-preview': [{ answer: { overview: 'A short overview.' }, shows: 'A short overview.', empty: { overview: '  ' } }],
  'suggested-questions': [{ row: saved, answer: ['What is one?', 'What is two?', 'What is three?'], shows: 'What is two?' },
    { row: saved, answer: ['What is one?'], shows: 'What is one?', empty: [' '] }],
  'top-quotes': [{ answer: [{ title: 'Start', quote: 'Sentence number 1.', timestamp: '00:15' }], shows: 'Sentence number 1.' }],
  translate: [{ body: { texts: ['Hello'], targetLanguage: 'es' }, answer: '[OUTPUT_0]Hola[/OUTPUT_0]', shows: 'Hola' }],
  'video-analysis': [{ answer: reel, shows: 'The start' }, { row: saved, body: { theme: 'Beginnings' }, answer: reel, shows: 'The start' }],
};

const root = resolve(import.meta.dirname, '..');
function asksModel(file: string, seen = new Set<string>()): boolean {
  if (seen.has(file)) return false;
  seen.add(file);
  const source = readFileSync(file, 'utf8');
  // A model is reached through its SDK or by a request to its address.
  if (/@google\/generative-ai/.test(source) || /fetch\(/.test(source) && /https:\/\/[\w.]*(?:generativelanguage\.googleapis|openai|minimax|x\.ai)\b/.test(source)) return true;
  return [...source.matchAll(/(?:from |import\()['"]((?:@\/|\.)[^'"]+)['"]/g)].some(([, name]) => {
    const base = name.startsWith('@/') ? join(root, name.slice(2)) : join(dirname(file), name);
    const found = ['.ts', '.tsx', '/index.ts'].map(end => base + end).find(path => statSync(path, { throwIfNoEntry: false }));
    return !!found && asksModel(found, seen);
  });
}

it('lists every route that asks a model', () => {
  const api = join(root, 'app/api');
  const routes = readdirSync(api, { recursive: true, encoding: 'utf8' }).filter(name => basename(name) === 'route.ts');
  const found = routes.filter(name => asksModel(join(api, name))).map(name => dirname(name).replaceAll('\\', '/'));
  expect(found.sort(), 'Add the route to `tasks` in this file: a body that reaches the model, and a good answer').toEqual(Object.keys(tasks).sort());
});

const send = vi.fn<typeof fetch>();
const cases = Object.entries(tasks).flatMap(([route, list]) => list.map(task => [route + (task.row ? ' (saved video)' : ''), route, task] as const));

beforeEach(() => {
  row = null;
  writes.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  for (const key of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'MINIMAX_API_KEY']) vi.stubEnv(key, 'mock');
  for (const key of ['XAI_API_KEY', 'OPENAI_BASE_URL', 'MINIMAX_API_BASE_URL', 'AI_DEFAULT_MODEL', 'AI_FAST_MODEL', 'AI_PRO_MODEL']) vi.stubEnv(key, undefined);
  vi.stubGlobal('fetch', send.mockReset());
  // Retries need not wait. Real deadlines keep their length.
  const wait = setTimeout;
  vi.stubGlobal('setTimeout', (work: () => void, ms = 0) => wait(work, ms < 5_000 ? 0 : ms));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function ask(route: string, task: Task) {
  row = task.row ?? null;
  const { POST } = await import(/* @vite-ignore */ join(root, 'app/api', route, 'route.ts'));
  const body = { videoId: 'abcdefghijk', transcript, videoInfo: { title: 'Test video', duration: 600 }, ...task.body };
  return POST(new NextRequest('http://localhost/api/test', { method: 'POST', body: JSON.stringify(body) })) as Promise<Response>;
}
const isModel = (url: unknown) => !String(url).includes('youtube.com');

const reply = (answer: unknown) => Response.json({ choices: [{ message: { content: typeof answer === 'string' ? answer : JSON.stringify(answer) } }] });

it.each(cases.flatMap(([name, ...rest]) => (['down', 'useless'] as const).map(kind => [name, kind, ...rest] as const)))(
  '%s says it failed, and saves nothing, when every model is %s', async (_, kind, route, task) => {
  vi.stubEnv('AI_PROVIDER', 'openai');
  send.mockImplementation(async url => {
    if (!isModel(url)) return Response.json({ title: 'Test video' });
    return kind === 'down' ? Response.json({ error: { message: 'down' } }, { status: 500 }) : reply(task.empty ?? 'Sorry, no.');
  });
  const response = await ask(route, task);
  expect(send.mock.calls.some(([url]) => isModel(url)), `never reached a model, so this proves nothing: ${response.status} ${await response.clone().text()}`).toBe(true);
  const admitted = route === 'chat' ? response.headers.has('X-Chat-Fallback') : response.status >= 500;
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
      return reply(task.answer);
    });
    const response = await ask(route, task);
    // Only Gemini makes pictures, so the most this can do is say so.
    if (task.oneProvider) return expect(response.ok).toBe(false);
    const hosts = send.mock.calls.map(([url]) => String(url)).filter(isModel);
    expect(hosts[0]).toContain(host);
    expect(hosts.at(-1)).toContain('minimax');
    expect(response.status).toBe(200);
    expect(JSON.stringify(await response.json())).toContain(task.shows);
    // A saved video keeps what was made for it, so the checks above for "saves nothing" mean something.
    if (task.row && route !== 'video-analysis') expect(writes).toHaveBeenCalled();
  });
}
