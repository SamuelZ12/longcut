import { NextRequest, NextResponse } from "next/server";
import { apiError } from '@/lib/api-error';
import { withUser } from "@/lib/security-middleware";
import { generateAIResponse } from "@/lib/ai-client";
import { z } from "zod";

const enhancePayloadSchema = z.object({
  quote: z
    .string().max(2000, "Quote must be under 2,000 characters")
    .trim().min(12, "Quote is too short to enhance"),
});

const fillerPattern = /\b(?:uh|um|er|ah|you\s+know|i\s+mean|like|kinda|kind\s+of|sort\s+of|you\s+see|right|okay|ok|yeah|so\s+yeah|mmm|hmm|y'know)\b/gi;

function wrapInCdata(text: string): string {
  return `<![CDATA[${text.replace(/]]>/g, "]]]]><![CDATA[>")}]]>`;
}

function tidyWhitespace(text: string): string {
  return text
    .replace(/```(?:json)?/gi, "")
    .trim()
    .replace(/^["“”]+|["“”]+$/g, "")
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[^\S\r\n]{2,}/g, " ")
    .trim();
}

function fallbackClean(text: string): string {
  return text.split(/\n+/)
    .map(line => line.replace(fillerPattern, "").replace(/\s+/g, " ").trim())
    .filter(Boolean).join("\n") || text;
}

async function handler(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const parsed = enhancePayloadSchema.safeParse(body);

  if (!parsed.success) return apiError(400, parsed.error.issues[0]?.message || "Invalid request");

  const { quote } = parsed.data;

  const prompt = `<task>
<role>You are a meticulous transcript editor tasked with polishing noisy speech.</role>
<goal>Rewrite the snippet so it reads like clean prose while preserving meaning.</goal>
<instructions>
  <item>Keep the speaker's intent and tense the same.</item>
  <item>Remove filler words (uh, um, like, you know, I mean, etc.).</item>
  <item>Fix obvious transcription mistakes and punctuation.</item>
  <item>Break into short sentences if needed, but avoid adding new ideas.</item>
  <item>Return plain text only—no quotes, bullets, markdown, or commentary.</item>
</instructions>
<transcript>${wrapInCdata(quote)}</transcript>
</task>`;

  if (req.signal.aborted) return apiError(499, 'Request cancelled');
  const result = await generateAIResponse(prompt, {
    signal: req.signal,
    temperature: 0.2, topP: 0.8, maxOutputTokens: 512, timeoutMs: 15000,
  }).then(text => tidyWhitespace(text ?? "")).catch(error => {
    if (!req.signal.aborted) console.error("AI enhancement failed:", error);
  });
  return NextResponse.json({ cleanedText: result || fallbackClean(quote) });
}

export const POST = withUser(handler, {
  paidWork: true,
  rateLimit: {
    windowMs: 60 * 1000,
    maxRequests: 20,
  },
  maxBodySize: 32 * 1024,
  allowedMethods: ["POST"],
  csrfProtection: true,
});
