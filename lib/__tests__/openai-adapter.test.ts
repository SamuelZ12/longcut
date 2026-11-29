import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';

import { createOpenAIAdapter } from '../ai-providers/openai-adapter';

type Handler = (body: any, url: string) => Response;

async function withOpenAI<T>(handler: Handler, run: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-key';
  globalThis.fetch = (async (input: any, init?: RequestInit) =>
    handler(JSON.parse(String(init?.body)), String(input))) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalKey;
  }
}

const reply = (content: string) => Response.json({ model: 'm', choices: [{ message: { content } }] });

test('OpenAI adapter returns an array when the schema is an array', async () => {
  await withOpenAI(
    (body, url) => {
      assert.equal(url, 'https://api.openai.com/v1/chat/completions');
      assert.equal(body.response_format.json_schema.schema.type, 'object');
      assert.equal(body.max_completion_tokens, 50);
      return reply('{"items":["a","b"]}');
    },
    async () => {
      const result = await createOpenAIAdapter().generate({
        prompt: 'list', zodSchema: z.array(z.string()), maxOutputTokens: 50,
      });
      assert.deepEqual(JSON.parse(result.content), ['a', 'b']);
      assert.equal(result.provider, 'openai');
    }
  );
});

test('OpenAI adapter returns an object schema reply unchanged', async () => {
  await withOpenAI(
    () => reply('{"items":1,"answer":"x"}'),
    async () => {
      const result = await createOpenAIAdapter().generate({
        prompt: 'q', zodSchema: z.object({ items: z.number(), answer: z.string() }),
      });
      assert.deepEqual(JSON.parse(result.content), { items: 1, answer: 'x' });
    }
  );
});

test('OpenAI adapter resends without sampling parameters when the model rejects them', async () => {
  const sent: any[] = [];
  await withOpenAI(
    (body) => {
      sent.push(body);
      return 'temperature' in body
        ? Response.json({ error: { message: 'Unsupported value', param: 'temperature', code: 'unsupported_value' } }, { status: 400 })
        : reply('ok');
    },
    async () => {
      const result = await createOpenAIAdapter().generate({ prompt: 'q', temperature: 0.2, topP: 0.9 });
      assert.equal(result.content, 'ok');
      assert.equal(sent.length, 2);
      assert.equal('top_p' in sent[1], false);
    }
  );
});

test('OpenAI adapter surfaces other API errors with their status', async () => {
  await withOpenAI(
    () => Response.json({ error: { message: 'Rate limit reached' } }, { status: 429 }),
    async () => {
      await assert.rejects(
        createOpenAIAdapter().generate({ prompt: 'q' }),
        /OpenAI API error \(429\): Rate limit reached/
      );
    }
  );
});

test('OpenAI adapter does not hide an invalid sampling value', async () => {
  let calls = 0;
  await withOpenAI(
    () => {
      calls++;
      return Response.json({ error: { message: 'Invalid top_p', param: 'top_p', code: 'invalid_value' } }, { status: 400 });
    },
    async () => {
      await assert.rejects(createOpenAIAdapter().generate({ prompt: 'q', topP: 5 }), /Invalid top_p/);
      assert.equal(calls, 1);
    }
  );
});

test('OpenAI adapter uses AI_DEFAULT_MODEL only when OpenAI is the configured provider', async () => {
  const saved = { p: process.env.AI_PROVIDER, m: process.env.AI_DEFAULT_MODEL, n: process.env.NEXT_PUBLIC_AI_PROVIDER };
  const models: string[] = [];
  process.env.AI_DEFAULT_MODEL = 'my-local-model';
  delete process.env.NEXT_PUBLIC_AI_PROVIDER;
  try {
    await withOpenAI(
      (body) => { models.push(body.model); return reply('ok'); },
      async () => {
        process.env.AI_PROVIDER = 'openai';
        await createOpenAIAdapter().generate({ prompt: 'q' });
        process.env.AI_PROVIDER = 'minimax';
        await createOpenAIAdapter().generate({ prompt: 'q' });
      }
    );
  } finally {
    for (const [k, v] of [['AI_PROVIDER', saved.p], ['AI_DEFAULT_MODEL', saved.m], ['NEXT_PUBLIC_AI_PROVIDER', saved.n]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
  assert.deepEqual(models, ['my-local-model', 'gpt-5-mini']);
});
