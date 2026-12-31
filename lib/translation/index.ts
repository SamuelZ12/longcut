import { generateAIResponse } from '@/lib/ai-client';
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

async function translate(
  texts: string[], targetLanguage: string, context?: TranslationContext, signal?: AbortSignal, attempt = 1,
): Promise<(string | null)[]> {
  signal?.throwIfAborted();
  const scenario = context?.scenario ?? 'general';
  try {
    const reply = await generateAIResponse(prompt(texts, targetLanguage, context), {
      signal, temperature, maxOutputTokens: 16384,
      metadata: { operation: 'translation', scenario, targetLanguage, textCount: texts.length, attempt, format: 'indexed' },
    });
    signal?.throwIfAborted();
    const { values, count } = parse(reply, texts.length);
    // Unnumbered text cannot be aligned across a missing or extra line.
    if (count && values.length === texts.length) {
      const missing = values.flatMap((value, index) => value === null && texts[index].trim() ? [index] : []);
      if (attempt < 3 && missing.length) {
        const recovered = await translate(missing.map(i => texts[i]), targetLanguage, context, signal, attempt + 1);
        recovered.forEach((value, i) => { values[missing[i]] = value; });
      }
      // The model may leave out a line of filler words. Keep the original there.
      return values.map((value, i) => value === '' || !texts[i].trim() ? texts[i] : value);
    }
  } catch {
    signal?.throwIfAborted();
    console.error('[LLM Translation] Failed to translate batch', { attempt, textCount: texts.length });
  }
  if (attempt === 3) return texts.map(() => null);
  await new Promise(resolve => setTimeout(resolve, 500 * attempt));
  return translate(texts, targetLanguage, context, signal, attempt + 1);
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
  if (count || /\[\/?OUTPUT_/.test(reply)) return { values, count };

  // Legacy TEXT labels are indices, not decoration: providers can reorder rows.
  const labeled = [...reply.matchAll(/^TEXT (\d+):\r?\n/gm)];
  if (labeled.length) {
    labeled.forEach((label, i) => {
      const index = Number(label[1]);
      if (index >= expected || values[index] !== null) return;
      values[index] = reply.slice(label.index + label[0].length, labeled[i + 1]?.index).trim();
      count++;
    });
    return { values, count };
  }

  // Older replies were separated by delimiters, paragraphs or individual lines.
  const split = (separator: string) => reply.split(separator).map(value => value.trim()).filter(Boolean);
  const formats = [
    split('<<<TRANSLATION>>>'),
    split('\n\n').filter(value => !value.includes('TRANSLATION')),
    split('\n').filter(value => !value.includes('TRANSLATION') && !/^(TEXT |\d+\.?$)/.test(value)),
  ];
  const rows = formats.find(group => group.length === expected) ?? formats[0];
  return { values: rows, count: rows.length };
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
