import { generateAIResponse } from '@/lib/ai-client';
import { errorMessage } from '@/lib/error-message';
import { getLanguageName } from '@/lib/language-utils';
import { chunks, type TranslationContext } from './shared';

let temperature: number | undefined;

// A null marks a text that was not translated. Never pass off the original as its translation.
export async function translateBatch(texts: string[], language: string, context?: TranslationContext, signal?: AbortSignal) {
  temperature ??= process.env.TRANSLATION_LLM_TEMPERATURE ? parseFloat(process.env.TRANSLATION_LLM_TEMPERATURE) : 0.3;
  // Each of the route's six workers should have only one model call in flight.
  const results: (string | null)[] = [];
  for (const group of chunks(texts, 35)) results.push(...await translate(group, language, context, signal));
  return results;
}

// Finding one refused line among 35 takes about 13 requests.
const MAX_REQUESTS = 16;

function refused(error: unknown) {
  const status = (error as { status?: number } | null)?.status;
  return status === 400 || status === 422 || /sensitive|empty response/i.test(errorMessage(error, ''));
}

async function translate(texts: string[], targetLanguage: string, context?: TranslationContext, signal?: AbortSignal) {
  const scenario = context?.scenario ?? 'general';
  const results = texts.map(text => text.trim() ? null : text);
  let requests = 0;

  async function ask(rows: number[], attempt = 1): Promise<void> {
    signal?.throwIfAborted();
    if (requests >= MAX_REQUESTS) return;
    requests++;
    try {
      const reply = await generateAIResponse(prompt(rows.map(i => texts[i]), targetLanguage, context), {
        signal, temperature, maxOutputTokens: 16384,
        metadata: { operation: 'translation', scenario, targetLanguage, textCount: rows.length, attempt: requests, format: 'indexed' },
      });
      signal?.throwIfAborted();
      const { values, numbered } = parse(reply, rows.length);
      // Unnumbered text cannot be aligned across a missing or extra line, and for a single line it can be a refusal.
      if (numbered || (values.length === rows.length && rows.length > 1 && requests === 1)) {
        // The model may leave out a line of filler words. Keep the original there.
        rows.forEach((row, i) => { if (values[i] !== null) results[row] ??= values[i] || texts[row]; });
      }
    } catch (error) {
      signal?.throwIfAborted();
      console.error('[LLM Translation] Failed to translate batch', { attempt, textCount: rows.length });
      if (!refused(error)) {
        // The provider is failing, so smaller groups would fail too.
        if (attempt === 3) { requests = MAX_REQUESTS; return; }
        await new Promise(resolve => setTimeout(resolve, 500 * attempt));
        return ask(rows, attempt + 1);
      }
    }
    const missing = rows.filter(row => results[row] === null);
    if (!missing.length) return;
    if (missing.length < rows.length) return ask(missing);
    // One refused line can spoil its whole group. Halve it until only that line fails.
    if (rows.length > 1) {
      const half = Math.ceil(rows.length / 2);
      await ask(rows.slice(0, half));
      return ask(rows.slice(half));
    }
    if (texts.length === 1 && attempt < 3) return ask(rows, attempt + 1);
  }

  const rows = texts.flatMap((_, i) => results[i] === null ? [i] : []);
  if (rows.length) await ask(rows);
  return results;
}

function parse(reply: string, expected: number) {
  const values = Array<string | null>(expected).fill(null);
  let count = 0;
  for (const [, index, text] of reply.matchAll(/\[OUTPUT_(\d+)\]([\s\S]*?)\[\/OUTPUT_\1\]/g)) {
    const i = Number(index);
    if (i >= expected) continue;
    values[i] = text.trim();
    count++;
  }
  if (count || /\[\/?OUTPUT_/.test(reply)) return { values, numbered: true };

  // Legacy TEXT labels are indices, not decoration: providers can reorder rows.
  const labeled = [...reply.matchAll(/^TEXT (\d+):\r?\n/gm)];
  if (labeled.length) {
    labeled.forEach((label, i) => {
      const index = Number(label[1]);
      if (index >= expected || values[index] !== null) return;
      values[index] = reply.slice(label.index + label[0].length, labeled[i + 1]?.index).trim();
    });
    return { values, numbered: true };
  }

  // Older replies were separated by delimiters, paragraphs or individual lines.
  const split = (separator: string) => reply.split(separator).map(value => value.trim()).filter(Boolean);
  const formats = [
    split('<<<TRANSLATION>>>'),
    split('\n\n').filter(value => !value.includes('TRANSLATION')),
    split('\n').filter(value => !value.includes('TRANSLATION') && !/^(TEXT |\d+\.?$)/.test(value)),
  ];
  const rows = formats.find(group => group.length === expected) ?? formats[0];
  return { values: rows, numbered: false };
}

function prompt(texts: string[], language: string, context?: TranslationContext) {
  const languageName = getLanguageName(language);
  const textsList = texts.map((text, i) => `[INPUT_${i}]\n${text}\n[/INPUT_${i}]`).join('\n\n');
  const title = context?.videoTitle ? `VIDEO TITLE: "${context.videoTitle}"\n` : '';
  const instructions = {
    transcript: `SCENARIO: Video Transcript Translation
${title}
GUIDELINES:
- **Natural Flow:** Make the translation sound like a native speaker talking naturally. Rephrase sentences if needed to fit target language grammar and flow.
- **Filler Words:** Remove filler words (um, uh, like, you know) and false starts to improve readability and flow.
- **Mistranscriptions:** Use context to correct obvious speech-to-text errors.
- **Technical Terms:** Translate technical terms into their standard local equivalents. Only keep English if it is the strict industry standard in the target language.
- **Structure:** Preserve paragraph breaks and speaker changes.

EXAMPLE:
Input: "So, um, what we're doing here with React hooks is..."
Output (zh-CN): "我们在这里使用 React hooks 做的是..."`,
    chat: `SCENARIO: Chat Message Translation
${title}
GUIDELINES:
- Maintain conversational tone and personality
- Preserve markdown formatting (bold, italic, code blocks, links)
- Keep citations and references intact (e.g., [1:23], @mention)
- Handle informal language and emojis appropriately
- Preserve code snippets without translation
- Keep URLs and technical identifiers unchanged
- Use video context to understand domain-specific terms

EXAMPLE:
Input: "Great question! You can use \`useState\` hook for this. See [0:45] for details."
Output (zh-CN): "很好的问题！你可以使用 \`useState\` hook 来实现。详情请看 [0:45]。"`,
    topic: `SCENARIO: Topic/Highlight Translation
${title}${context?.topicKeywords?.length ? `TOPIC KEYWORDS: ${context.topicKeywords.join(', ')}\n` : ''}
GUIDELINES:
- Translate topic titles to be concise and engaging
- Preserve technical keywords and terminology
- Keep quotes authentic to the original speaker's intent
- Maintain the educational and informative tone
- Preserve any special formatting in descriptions
- Use video context to understand domain-specific terms

EXAMPLE:
Input (title): "Advanced React Patterns: Compound Components"
Input (description): "Learn how to build flexible, reusable components..."
Output (zh-CN):
Title: "高级 React 模式：复合组件"
Description: "学习如何构建灵活、可复用的组件..."`,
    general: `SCENARIO: General Translation
GUIDELINES:
- Provide accurate, natural translation
- Preserve any technical terms and proper nouns
- Maintain original formatting and structure
- Keep the tone and style consistent with the source`,
  };

  return `You are an expert linguist and translator specializing in converting spoken content into natural, native-sounding text.

CORE PRINCIPLES:
- Translate the *meaning* and *intent*, not just the words
- Use natural, fluent, and idiomatic language in the target language
- Avoid robotic, literal, or stiff phrasing
- Preserve code snippets, URLs, and specific proper nouns (names of people/places) exactly as is
- Keep formatting (markdown, line breaks, bullets) intact

${instructions[context?.scenario ?? 'general']}

TARGET LANGUAGE: ${languageName}

TRANSLATE EXACTLY ${texts.length} TEXTS BELOW.

${textsList}

OUTPUT FORMAT REQUIREMENTS:
1. For each input, output: [OUTPUT_N] then the translation, then [/OUTPUT_N]
2. N must match the input index (0 to ${texts.length - 1})
3. Output ALL ${texts.length} translations in numerical order
4. Do NOT add explanations, labels, or extra content
5. For empty inputs, output empty content between tags

EXAMPLE OUTPUT FORMAT:
[OUTPUT_0]
First translated text here
[/OUTPUT_0]
[OUTPUT_1]
Second translated text here
[/OUTPUT_1]

NOW OUTPUT ALL ${texts.length} TRANSLATIONS:`;
}
