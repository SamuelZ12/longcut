import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/security-middleware', () => ({ withSecurity: (handler: unknown) => handler, SECURITY_PRESETS: {} }));
vi.mock('@/lib/initial-analysis-spend', () => ({ withInitialAnalysis: (_name: unknown, handler: unknown) => handler }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({}) }));
vi.mock('@/lib/request-identity', () => ({ requestUser: async () => ({ id: 'viewer' }) }));
vi.mock('@/lib/rate-limiter', () => ({ RATE_LIMITS: {}, checkRateLimit: async () => ({ allowed: true }), rateLimitResponse: () => null }));

import { POST as chat } from '@/app/api/chat/route';
import { POST as topics } from '@/app/api/generate-topics/route';
import { POST as quotes } from '@/app/api/top-quotes/route';
import { POST as questions } from '@/app/api/suggested-questions/route';
import { POST as translate } from '@/app/api/translate/route';
import { generateThemesFromTranscript, generateTopicsFromTranscript } from '@/lib/ai-processing';
import { initialAIContext, type AnalysisFlow } from '@/lib/initial-ai-context';

const transcript = Array.from({ length: 40 }, (_, i) => ({ text: `Sentence number ${i}.`, start: i * 15, duration: 15 }));
const input = { videoId: 'abcdefghijk', transcript, videoInfo: { title: 'Test video', duration: 600 } };
const send = vi.fn<typeof fetch>();
const hosts = () => send.mock.calls.map(([url]) => new URL(String(url)).host);
let answer: string[];

// What each provider sends when it refuses the location, as in #88 and #110.
const refusals = {
  openai: () => Response.json({ error: {
    code: 'unsupported_country_region_territory', message: 'Country, region, or territory not supported', param: null,
  } }, { status: 403 }),
  gemini: () => Response.json({ error: { message: 'User location is not supported for the API use.' } }, { status: 400 }),
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  for (const key of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'MINIMAX_API_KEY']) vi.stubEnv(key, 'mock');
  for (const key of ['XAI_API_KEY', 'OPENAI_BASE_URL', 'MINIMAX_API_BASE_URL', 'AI_DEFAULT_MODEL', 'AI_FAST_MODEL', 'AI_PRO_MODEL']) vi.stubEnv(key, undefined);
  vi.stubGlobal('fetch', send.mockReset().mockImplementation(async url => {
    if (String(url).includes('openai')) return refusals.openai();
    if (String(url).includes('google')) return refusals.gemini();
    const content = answer.length > 1 ? answer.shift() : answer[0];
    return Response.json({ choices: [{ message: { content } }] });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function ask(route: (request: NextRequest) => Promise<Response>, body = {}) {
  const response = await route(new NextRequest('http://localhost/api/test', { method: 'POST', body: JSON.stringify({ ...input, ...body }) }));
  return { status: response.status, data: await response.json() };
}

const styles = {
  plain: (json: string) => json,
  'after reasoning': (json: string) => `<think>Let me plan [1].</think>\n${json}`,
  fenced: (json: string) => `Here is the result:\n\`\`\`json\n${json}\n\`\`\``,
};

for (const [first, host] of [['openai', 'api.openai.com'], ['gemini', 'generativelanguage.googleapis.com']] as const) {
  for (const [style, wrap] of Object.entries(styles)) {
    it(`gets chat, quotes, questions and highlights from MiniMax when ${first} refuses the location (${style})`, async () => {
      vi.stubEnv('AI_PROVIDER', first);
      const backup = [host, 'api.minimax.io'];

      answer = [wrap(JSON.stringify({ answer: 'It works [00:15].', timestamps: ['00:15'], followUpQuestions: ['Why?', 'How?'] }))];
      expect((await ask(chat, { message: 'Does it work?' })).data).toMatchObject({
        content: 'It works [00:15].', citations: [{ start: 15 }], followUpQuestions: ['Why?', 'How?'],
      });
      expect(hosts()).toEqual(backup);

      send.mockClear();
      answer = [wrap(JSON.stringify([{ title: 'Start', quote: 'Sentence number 1.', timestamp: '00:15' }]))];
      expect((await ask(quotes)).data.quotesMarkdown).toContain('"Sentence number 1."');
      expect(hosts()).toEqual(backup);

      send.mockClear();
      answer = [wrap(JSON.stringify(['What is one?', 'What is two?', 'What is three?']))];
      expect((await ask(questions)).data.questions).toEqual(['What is one?', 'What is two?', 'What is three?']);
      expect(hosts()).toEqual(backup);

      send.mockClear();
      const reel = { title: 'The start', quote: { timestamp: '[00:15-00:30]', text: 'Sentence number 1.' } };
      answer = [wrap(JSON.stringify([reel]))];
      expect((await ask(topics, { mode: 'smart' })).data.topics).toMatchObject([{ title: 'The start', segments: [{ start: 15 }] }]);
      expect(hosts()).toEqual(backup);
    });
  }

  it(`stays within the six highlight attempts when ${first} refuses the location and MiniMax needs parts`, async () => {
    vi.stubEnv('AI_PROVIDER', first);
    const reel = (i: number) => styles.fenced(JSON.stringify([{ title: `Part ${i}`, quote: { timestamp: '[00:15-00:30]', text: `Sentence number ${i}.` } }]));
    const pick = (title: string) => styles.fenced(JSON.stringify([{ candidateIndex: 1, title }]));
    // The full pass finds nothing. MiniMax then reads two parts and chooses from each.
    answer = [styles.fenced('[]'), reel(1), reel(20), pick('Early'), pick('Late')];
    const attempt = vi.fn(<T,>(dispatch: () => Promise<T>) => dispatch());
    const flow = { signal: new AbortController().signal } as AnalysisFlow;
    const { topics } = await initialAIContext.run({ flow, attempt, assertHealthy() {} } as Parameters<typeof initialAIContext.run>[0],
      () => generateTopicsFromTranscript(transcript.slice(0, 28), { mode: 'smart' }));
    expect(topics.map(topic => topic.title)).toEqual(['Early', 'Late']);
    expect(attempt).toHaveBeenCalledTimes(6);
    expect(hosts().filter(name => name === host)).toHaveLength(1);
  });

  it(`fails only the line MiniMax refuses when ${first} refuses the location`, async () => {
    vi.stubEnv('AI_PROVIDER', first);
    send.mockImplementation(async (url, init) => {
      if (String(url).includes('openai')) return refusals.openai();
      if (String(url).includes('google')) return refusals.gemini();
      const prompt = String(JSON.parse(String(init?.body)).messages.at(-1).content);
      if (prompt.includes('line 20')) return Response.json({ base_resp: { status_code: 1026, status_msg: 'input new_sensitive' } });
      const rows = [...prompt.matchAll(/\[INPUT_(\d+)\]\n(.*)\n\[\/INPUT_\1\]/g)];
      return Response.json({ choices: [{ message: { content: rows.map(([, i, text]) => `[OUTPUT_${i}]es ${text}[/OUTPUT_${i}]`).join('') } }] });
    });
    const texts = Array.from({ length: 35 }, (_, i) => `line ${i}`);
    const { data } = await ask(translate, { texts, targetLanguage: 'es' });
    expect(data.translations).toEqual(texts.map((text, i) => i === 20 ? null : `es ${text}`));
  });

  it(`gets translations and themes from MiniMax when ${first} refuses the location`, async () => {
    vi.stubEnv('AI_PROVIDER', first);
    answer = ['<think>Two lines.</think>\n[OUTPUT_0]\nHola\n[/OUTPUT_0]\n[OUTPUT_1]\nAdiós\n[/OUTPUT_1]'];
    expect(await ask(translate, { texts: ['Hello', 'Bye'], targetLanguage: 'es' })).toEqual({ status: 200, data: { translations: ['Hola', 'Adiós'] } });
    expect(hosts()).toEqual([host, 'api.minimax.io']);
    answer = ['- Sleep\n- Memory'];
    expect(await generateThemesFromTranscript(transcript)).toEqual(['Sleep', 'Memory']);
  });
}
