import { stringValue, trimmed } from '@/lib/fields';
import { NextRequest, NextResponse } from 'next/server';
import { hasCaptions } from '@/lib/validation';
import { apiError } from '@/lib/api-error';
import { hasSavedHighlights, withInitialAnalysis } from '@/lib/initial-analysis-spend';
import { transcriptContext, languageRequirement } from '@/lib/prompts/transcript';
import { SECURITY_PRESETS, withSecurity } from '@/lib/security-middleware';
import { RATE_LIMITS } from '@/lib/rate-limiter';
import { generateAIResponse } from '@/lib/ai-client';
import { suggestedQuestionsSchema } from '@/lib/schemas';
import { buildSuggestedQuestionFallbacks, questionList, withoutStockQuestions } from '@/lib/suggested-question-fallback';
import { fillMissing, sharedVideo } from '@/lib/shared-analysis';

async function handler(request: NextRequest) {
  try {
    const body = await request.json();
    const { transcript, count, exclude, lastQuestion, videoId } = body;
    const targetLanguage = stringValue(body.targetLanguage);
    let { topics } = body;
    let [videoTitle, language] = [body.videoTitle, body.language].map(stringValue);
    if (!hasCaptions(transcript)) return apiError(400, 'Valid transcript is required');

    // The first questions about a saved video are kept for every viewer, so they are made from the saved video alone.
    const general = !targetLanguage && !lastQuestion && !questionList(exclude).length && typeof videoId === 'string';
    const saved = general ? await sharedVideo(videoId, transcript).catch(() => null) : null;
    const shared = saved && hasSavedHighlights(saved.topics) ? saved : null;
    if (shared) [topics, videoTitle, language] = [shared.topics, shared.title, shared.language ?? undefined];

    const requestedCount = typeof count === 'number' ? Math.min(5, Math.max(1, Math.round(count))) : 3;
    const uniqueExclude = [...new Set(questionList(exclude))];
    const excludeLower = new Set(uniqueExclude.map(item => item.toLowerCase()));
    const lastViewerQuestion = trimmed(lastQuestion);
    const exclusionsSection = uniqueExclude.map(q => `  <item>${q}</item>`).join('\n') || '  <item>None</item>';
    const topicsContext = Array.isArray(topics) && topics.length
      ? topics.map(t => `${t.title}${t.description ? `: ${t.description}` : ''}`).join('\n')
      : 'None provided';
    const effectiveLanguage = targetLanguage || language;
    const match = targetLanguage ? "(the user's selected language)" : 'to match the transcript language';
    const languageInstruction = languageRequirement(effectiveLanguage, name => `generate all questions in ${name} ${match}.`);

    const prompt = `<task>
<role>You craft grounded follow-up questions for viewers after watching a video.</role>${languageInstruction}
<context>
<videoTitle>${videoTitle || 'Untitled Video'}</videoTitle>
<coveredHighlights>
${topicsContext}
</coveredHighlights>
</context>
<viewerContext>
  <lastViewerQuestion>${lastViewerQuestion || 'None provided'}</lastViewerQuestion>
  <excludedQuestions>
${exclusionsSection}
  </excludedQuestions>
</viewerContext>
<goal>Generate exactly ${requestedCount} fresh, non-overlapping questions that deepen understanding of the transcript.</goal>
<instructions>
  <item>Every question must be fully answerable using the transcript alone.</item>
  <item>Avoid any theme that overlaps the provided highlight reels.</item>
  <item>Keep each question under 12 words and use direct, concrete language.</item>
  <item>Prefer "what", "how", or "why" framing over yes/no or multi-part prompts.</item>
  <item>Skip filler like "Can you explain" or "Could you talk about".</item>
  <item>Do not repeat excluded or previously asked questions verbatim.</item>
  <item>If a last viewer question is provided, build on it with a complementary angle.</item>
  <item>Focus on concrete facts, reasoning, examples, or explanations explicitly stated in the transcript.</item>
</instructions>
<validationChecklist>
  <item>If you cannot point to the exact supporting sentences, discard the question.</item>
  <item>Ensure the questions cover distinct ideas.</item>
</validationChecklist>
<outputFormat>Return strict JSON with exactly ${requestedCount} strings: ["question 1","question 2",...]. No additional text.</outputFormat>
<transcript><![CDATA[
${transcriptContext(transcript)}
]]></transcript>
</task>`;

    let questions: string[] = [];
    try {
      const raw = await generateAIResponse(prompt, { temperature: 0.6, zodSchema: suggestedQuestionsSchema });
      const parsed = suggestedQuestionsSchema.parse(JSON.parse(raw));
      questions = [...new Set(parsed.map(q => q.replace(/\s+/g, ' ').trim()))]
        .filter(q => q && !excludeLower.has(q.toLowerCase()));
    } catch { /* The same fallbacks fill empty and partial replies. */ }

    const own = withoutStockQuestions(questions);
    if (shared && own.length) {
      await fillMissing(shared.id, 'suggested_questions', own).catch(() => console.error('Questions not saved'));
    }

    const missing = requestedCount - questions.length;
    if (missing > 0) questions.push(...buildSuggestedQuestionFallbacks(missing, uniqueExclude, questions));
    return NextResponse.json({ questions: questions.slice(0, requestedCount) });
  } catch {
    return NextResponse.json({ questions: buildSuggestedQuestionFallbacks(3) });
  }
}

export const POST = withSecurity(withInitialAnalysis('questions', handler, { allowCachedAnalysis: true }), {
  ...SECURITY_PRESETS.TRANSCRIPT, rateLimit: RATE_LIMITS.SUGGESTED_QUESTIONS,
});
