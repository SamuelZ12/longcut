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
        ? Response.json({ error: { message: 'Unsupported value', param: 'temperature' } }, { status: 400 })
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
