import { expect, it } from 'vitest';
import { repairJson, safeJsonParse } from '@/lib/json-utils';

it.each(['See [1] in context', '👩‍💻', 'می‌روم', 'Use [a, ] and "}", then [b, ]', 'An inline ```json [1] ``` example'])(
  'leaves valid model text intact in JSON and while repairing a trailing comma for %s', overview => {
    const json = JSON.stringify({ overview });
    expect(safeJsonParse(json)).toEqual({ overview });
    expect(safeJsonParse(json.slice(0, -1) + ',}')).toEqual({ overview });
  },
);

it('closes a truncated nested response in the original order', () => {
  const nested = [{ text: 'Use [a, ] or "}", then {', timestamps: ['0:10'] }];
  expect(JSON.parse(repairJson(JSON.stringify(nested).slice(0, -3)))).toEqual(nested);
});

it('extracts the whole object when it contains arrays inside fences or prose', () => {
  const body = { overview: 'See [1]', items: [2] };
  const json = JSON.stringify(body);
  for (const raw of ['```json\n' + json + '\n```', 'Answer: ' + json + '.']) {
    expect(safeJsonParse(raw)).toEqual(body);
  }
});

it.each(['"timestamps"', '"timestamps": ', '"timestamps": "unfinished', '"title": "untouched \\'])(
  'keeps finished fields when the last field ends in %s', tail => {
    const raw = 'Intro:\n```json\n[{"label":"Earlier"},{"label":"Second",' + tail + '\n``` extra [/20]';
    expect(safeJsonParse(raw)).toEqual([{ label: 'Earlier' }, { label: 'Second' }]);
  },
);

it('prefers a fenced object over a reference in the introduction', () => {
  const block = 'Here is source [1].\n' + '\x60\x60\x60json\n{"answer":"See [1]"}\n\x60\x60\x60';
  expect(safeJsonParse(block)).toEqual({ answer: 'See [1]' });
});

it('keeps control characters and adjacent object boundaries inside model answers', () => {
  expect(safeJsonParse('{"overview":"start\u0007end"}')).toEqual({ overview: 'start\u0007end' });
  expect(safeJsonParse('[{"text":"}{"}\n{"text":"ok"}]')).toEqual([{ text: '}{' }, { text: 'ok' }]);
});

it('never combines two numbers separated by whitespace into one', () => {
  expect(() => safeJsonParse('[12 34]')).toThrow();
});

it('recovers complete array entries on both sides of a malformed model placeholder', () => {
  expect(safeJsonParse('[{"id":1}, unexpected, {"id":2}]')).toEqual([{ id: 1 }, { id: 2 }]);
});
