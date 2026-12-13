import { requestUser } from '@/lib/request-identity';
import { rethrowUnavailable } from '@/lib/dependency-unavailable';
import { errorMessage } from '@/lib/error-message';
import { NextRequest, NextResponse } from 'next/server';
import type { TranscriptSegment } from '@/lib/types';
import { apiError, requestFields } from '@/lib/api-error';
import { normalizeTimestampSources } from '@/lib/timestamp-normalization';
import { extractTimestamps, parseTimestamp } from '@/lib/timestamp-utils';
import { chatRequestSchema, formatValidationError } from '@/lib/validation';
import { checkRateLimit, RATE_LIMITS, rateLimitResponse } from '@/lib/rate-limiter';
import { createClient } from '@/lib/supabase/server';
import { SECURITY_PRESETS, withSecurity } from '@/lib/security-middleware';
import { generateAIResponse } from '@/lib/ai-client';
import { unfencedJson } from '@/lib/json-utils';
import { CHAT_CITATION_LIMIT, chatResponseSchema } from '@/lib/schemas';
import { responseLanguage, transcriptContext } from '@/lib/prompts/transcript';

const fallback = (content: string) => NextResponse.json(
  { content, citations: [] }, { headers: { 'X-Chat-Fallback': '1' } },
);

// Preserve the priority of overlapping provider errors and their case-sensitive codes.
const failures = [
  [/429|quota|503/, /rate limit|service unavailable/i,
    "The AI service is currently at capacity. Please wait a moment and try again."],
  [/API_KEY|required|401/, /authentication|unauthorized/i,
    "There's a configuration issue with the AI service. Please try again later."],
  [/convert/, /schema/i, "I had trouble formatting my response. Please try rephrasing your question."],
  [/timed out/, /timeout/i, "The request took too long. Please try again with a shorter question."],
] as const;

function modelFailure(error?: unknown) {
  const message = errorMessage(error, '');
  const match = failures.find(([code, description]) => code.test(message) || description.test(message));
  return fallback(match?.[2] ?? "I apologize, but I'm having trouble processing your request right now. Please try again in a moment.");
}

function parseReply(raw: string) {
  const text = unfencedJson(raw);
  try {
    const reply = JSON.parse(text);
    if (Array.isArray(reply?.timestamps) && reply.timestamps.every((item: unknown) => typeof item === 'string')) {
      reply.timestamps = normalizeTimestampSources(reply.timestamps, { limit: CHAT_CITATION_LIMIT });
    }
    return chatResponseSchema.parse(reply);
  } catch {
    // Recover only a complete JSON string, including escaped quotes.
    const answer = text.match(/"answer"\s*:\s*("(?:[^"\\]|\\.)*")/)?.[1];
    const labels = text.match(/\b\d{1,4}:\d{1,2}(?::\d{1,2})?\b/g) ?? [];
    const timestamps = [...new Set(labels.filter(label => parseTimestamp(label) !== null))].slice(0, CHAT_CITATION_LIMIT);
    try { return chatResponseSchema.parse({ answer: JSON.parse(answer ?? 'null'), timestamps }); }
    catch { return null; }
  }
}

function citations(transcript: TranscriptSegment[], answer: string, timestamps: string[] = []) {
  let times = normalizeTimestampSources(timestamps, { limit: CHAT_CITATION_LIMIT });
  if (!times.length) {
    times = normalizeTimestampSources(extractTimestamps(answer).map(item => item.text), { limit: CHAT_CITATION_LIMIT });
  }
  return times.map(parseTimestamp).filter(time => time !== null).sort((a, b) => a - b).map((time, i) => {
    const index = transcript.reduce((best, row, j) =>
      Math.abs(row.start - time) < Math.abs(transcript[best].start - time) ? j : best, 0);
    const { text, start, duration } = transcript[index];
    return {
      number: i + 1, text, start, end: start + duration,
      startSegmentIdx: index, endSegmentIdx: index, startCharOffset: 0, endCharOffset: text.length,
    };
  });
}

async function handler(request: NextRequest) {
  try {
    const result = chatRequestSchema.safeParse(await requestFields(request));
    if (!result.success) return apiError(400, 'Validation failed', formatValidationError(result.error));
    const { message, transcript, topics, chatHistory, targetLanguage } = result.data;
    const supabase = await createClient();
    const user = await requestUser(supabase);
    const limit = await checkRateLimit('chat', user ? RATE_LIMITS.AUTH_CHAT : RATE_LIMITS.ANON_CHAT);
    const denied = rateLimitResponse(limit);
    if (denied) return denied;

    const topicsContext = topics?.map(t => `- ${t.title}: ${t.description || ''}`).join('\n');
    const chatHistoryContext = chatHistory?.map(msg =>
      `${msg.role === 'user' ? 'User' : 'Assistant'}: ${msg.content}`
    ).join('\n\n');
    const languageInstruction = responseLanguage(targetLanguage, 'answer', 'followUpQuestions');
    const prompt = `<task>
<role>You are an expert AI assistant for video transcripts. Prefer the provided transcript when the user asks about the video, but answer general knowledge questions directly.</role>${languageInstruction}
<context>
<videoTopics>
${topicsContext || 'None provided'}
</videoTopics>
<conversationHistory><![CDATA[
${chatHistoryContext || 'No prior conversation'}
]]></conversationHistory>
</context>
<goal>Deliver concise, factual answers. Use the transcript when it is relevant to the question; otherwise respond with your best general knowledge.</goal>
<instructions>
  <step name="Assess Intent">
    <item>Decide whether the user's question requires information from the transcript.</item>
    <item>If the question is general knowledge or unrelated to the video, answer directly without forcing transcript references.</item>
    <item>If the transcript lacks the requested information, clearly state that and return an empty timestamps array.</item>
  </step>
  <step name="Using The Transcript">
    <item>When referencing the video, rely exclusively on the transcript.</item>
    <item>Whenever you make a factual claim based on the transcript, append the exact supporting timestamp in brackets like [MM:SS] or [HH:MM:SS]. Never use numeric citation markers like [1].</item>
    <item>List the same timestamps in the timestamps array, zero-padded and in the order they appear. Provide no more than five unique timestamps.</item>
  </step>
  <step name="AnswerFormatting">
    <item>Respond in concise, complete sentences that mirror the transcript's language when applicable.</item>
    <item>If the transcript lacks the requested information or was unnecessary, state that clearly and return an empty timestamps array.</item>
  </step>
  <step name="FollowUpQuestions">
    <item>Include two distinct, concise follow-up questions the user could ask next, relevant to this answer and conversation. Avoid repeating questions already asked. Each question must be at most 300 characters.</item>
    <item>Questions are optional enrichment: prioritize completing the answer and its citations, then include followUpQuestions last.</item>
  </step>
</instructions>
<validationChecklist>
  <item>If you cited the transcript, does every factual statement have a supporting timestamp in brackets?</item>
  <item>Are all timestamps valid moments within the transcript?</item>
  <item>If the transcript was unnecessary or lacked the answer, did you state that and keep the timestamps array empty?</item>
</validationChecklist>
<outputFormat>Return strict JSON object: {"answer":"string","timestamps":["MM:SS"],"followUpQuestions":["First question?","Second question?"]}. No extra commentary.</outputFormat>
<transcript><![CDATA[
${transcriptContext(transcript)}
]]></transcript>
<userQuestion><![CDATA[
${message}
]]></userQuestion>
</task>`;

    let response;
    try {
      response = await generateAIResponse(prompt, {
        signal: request.signal, temperature: 0.6, maxOutputTokens: 1280, zodSchema: chatResponseSchema,
      });
    } catch (error) {
      return modelFailure(error);
    }
    if (response == null) return modelFailure();
    if (!response) return fallback("I couldn't generate a response. Please try rephrasing your question.");

    const reply = parseReply(response);
    if (!reply) return fallback("I couldn't generate a valid response. Please try again.");
    if (!reply.answer.trim()) return fallback("I found some information, but couldn't format it correctly.");
    return NextResponse.json({
      content: reply.answer.trim(),
      citations: citations(transcript, reply.answer, reply.timestamps),
      followUpQuestions: reply.followUpQuestions,
    });
  } catch (error) {
    rethrowUnavailable(error);
    return apiError(500, 'Failed to generate response');
  }
}

export const POST = withSecurity(handler, SECURITY_PRESETS.TRANSCRIPT);
