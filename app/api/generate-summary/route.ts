import { NextRequest, NextResponse } from 'next/server';
import { stringValue } from '@/lib/fields';
import { hasCaptions } from '@/lib/validation';
import { apiError } from '@/lib/api-error';
import { withInitialAnalysis } from '@/lib/initial-analysis-spend';
import { SECURITY_PRESETS, withSecurity } from '@/lib/security-middleware';
import { generateAIResponse } from '@/lib/ai-client';
import { getProviderModelDefaults } from '@/lib/ai-providers';
import { summaryTakeawaysSchema } from '@/lib/schemas';
import { normalizeTimestampSources } from '@/lib/timestamp-normalization';
import { buildTakeawaysPrompt, responseLanguage } from '@/lib/prompts/transcript';
import { safeJsonParse } from '@/lib/json-utils';
import { serverMade } from '@/lib/server-made';
import { shareSummary } from '@/lib/shared-analysis';
import { initialAIContext } from '@/lib/initial-ai-context';

type Takeaway = { label: string; insight: string; timestamps: string[] };
const isText = (value: unknown): value is string => typeof value === 'string';
const firstText = (...values: unknown[]) => values.find(isText)?.trim() ?? '';

type Item = Record<string, unknown>;
const firstArray = (...values: unknown[]): unknown[] => values.find(Array.isArray) ?? [];

function decode(value: unknown) {
  if (!isText(value)) return value;
  try { return JSON.parse(value) as unknown; } catch { return; }
}

// Providers return objects, individually encoded strings, or a mixture of the two.
function takeawaysFrom(entries: Iterable<unknown>) {
  const rows: Takeaway[] = [];
  for (const entry of entries) {
    const item = decode(entry) as Item | undefined;
    if (!item || typeof item !== 'object') continue;
    const label = firstText(item.label, item.title);
    const insight = firstText(item.insight, item.summary, item.description);
    const timestamps = normalizeTimestampSources([
      ...firstArray(item.timestamps), ...[item.timestamp, item.time].filter(isText),
    ], { limit: 2 });
    const result = summaryTakeawaysSchema.element.safeParse({ label, insight, timestamps });
    if (result.success) rows.push(result.data);
    if (rows.length === 6) break;
  }
  return summaryTakeawaysSchema.parse(rows);
}

function takeaways(raw: string) {
  const payload = safeJsonParse<Item>(raw);
  return takeawaysFrom(firstArray(payload, payload?.takeaways, payload?.items));
}

async function handler(request: NextRequest) {
  try {
    const body = await request.json();
    const { transcript, videoInfo } = body;
    if (!hasCaptions(transcript)) return apiError(400, 'Valid transcript is required');
    if (!stringValue(videoInfo?.title)) return apiError(400, 'Video information is required');

    // Everything in the prompt must also be in the source below, or a browser could steer a shared summary.
    // Only text counts: a list prints like its text, but does not compare like it.
    const [title, author, targetLanguage] = [videoInfo.title, videoInfo.author, body.targetLanguage].map(stringValue);
    const language = responseLanguage(targetLanguage, 'label', 'insight');
    const prompt = buildTakeawaysPrompt({ transcript, videoInfo: { title, author } }).replace('</task>', `${language}</task>`);
    const raw = await generateAIResponse(prompt, {
      model: getProviderModelDefaults().proModel, temperature: 0.6, zodSchema: summaryTakeawaysSchema,
    });
    const lines = takeaways(raw).map(({ label, insight, timestamps }) =>
      `- **${label.replace(/\s+/g, ' ')}**: ${insight} ${timestamps.map(t => `[${t}]`).join(', ')}`
    );
    const summaryContent = ['## Key takeaways', ...lines].join('\n');
    const videoId = initialAIContext.getStore()?.flow.videoId;
    const receipt = videoId && await shareSummary(videoId, { title, author, language: targetLanguage, captions: transcript }, serverMade({ summary: summaryContent }));
    return NextResponse.json({ summaryContent, receipt });
  } catch (error) {
    console.error('Summary generation failed:', error instanceof Error ? error.name : 'unknown');
    return apiError(500, 'Failed to generate summary');
  }
}

export const POST = withSecurity(withInitialAnalysis('summary', handler), SECURITY_PRESETS.GENERATION);
