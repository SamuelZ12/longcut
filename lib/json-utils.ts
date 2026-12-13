// Repair incomplete model replies without changing anything inside a string.
// A complete key is not a value until its colon and value have arrived.
const token = /"(?:\\.|[^"\\])*"|[{}[\],:]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
const placeholder = /[a-zA-Z_]+\s*,\s*(?=[{"])/y;
const padding = /[\s\u200B-\u200D\uFEFF\x00-\x1F\x7F]*/y;
const closing: Record<string, string> = { '{': '}', '[': ']' };

export function unfencedJson(raw: string) {
  return raw.match(/^[^{"]*?```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? raw;
}

export function repairJson(raw: string) {
  const body = unfencedJson(raw);
  const start = body.search(/[[{]/);
  if (start < 0) return body.trim();

  const stack: string[] = [];
  let text = '', end = 0;
  padding.lastIndex = start;
  while (padding.exec(body)) {
    token.lastIndex = padding.lastIndex;
    const value = token.exec(body)?.[0];
    if (!value) {
      // Skip only a bare, delimited placeholder between complete array objects.
      placeholder.lastIndex = padding.lastIndex;
      if (stack.at(-1) !== ']' || !text.endsWith(',') || !placeholder.test(body)) break;
      padding.lastIndex = placeholder.lastIndex;
      continue;
    }
    padding.lastIndex = token.lastIndex;
    const key = stack.at(-1) === '}' && (text.endsWith('{') || text.endsWith(','));
    if (closing[value]) stack.push(closing[value]);
    if (value === stack.at(-1)) {
      text = text.slice(0, end) + stack.pop();
      end = text.length;
      if (!stack.length) return text;
      continue;
    }
    // A missing comma between complete list objects is unambiguous. Never
    // concatenate adjacent number tokens or edit delimiters inside strings.
    text += value === '{' && text.endsWith('}') ? ',' : ' ';
    text += value.replace(/[\x00-\x1f]/g, char => JSON.stringify(char).slice(1, -1));
    if (!key && value !== ',' && value !== ':') end = text.length;
  }
  return text.slice(0, end) + stack.reverse().join('');
}

export function safeJsonParse<T = unknown>(raw: string): T {
  try {
    return JSON.parse(raw);
  } catch {
    return JSON.parse(repairJson(raw));
  }
}
