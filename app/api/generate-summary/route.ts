import { NextRequest, NextResponse } from 'next/server';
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
    if (label && insight && timestamps.length) rows.push({ label, insight, timestamps });
    if (rows.length === 6) break;
  }
  return summaryTakeawaysSchema.parse(rows);
}

function takeaways(raw: string) {
  try {
    const payload = safeJsonParse<Item>(raw);
    return takeawaysFrom(firstArray(payload, payload?.takeaways, payload?.items));
  } catch {
    // A broken middle entry can stop JSON repair before later complete objects.
    // Only recover flat objects and run the same field and count validation.
    const objects = raw.slice(0, 131072).match(/\{(?:[^{}"\\]|"(?:\\.|[^"\\])*")*\}/g);
    return takeawaysFrom(objects ?? []);
  }
}

async function handler(request: NextRequest) {
  try {
    const { transcript, videoInfo, targetLanguage } = await request.json();
    if (!hasCaptions(transcript)) return apiError(400, 'Valid transcript is required');
    if (!videoInfo?.title) return apiError(400, 'Video information is required');

    const language = responseLanguage(targetLanguage, 'label', 'insight');
    const prompt = buildTakeawaysPrompt({ transcript, videoInfo }).replace('</task>', `${language}</task>`);
    const raw = await generateAIResponse(prompt, {
      model: getProviderModelDefaults().proModel, temperature: 0.6, zodSchema: summaryTakeawaysSchema,
    });
    const lines = takeaways(raw).map(({ label, insight, timestamps }) =>
      `- **${label.replace(/\s+/g, ' ')}**: ${insight} ${timestamps.map(t => `[${t}]`).join(', ')}`
    );
    return NextResponse.json({ summaryContent: ['## Key takeaways', ...lines].join('\n') });
  } catch {
    return apiError(500, 'Failed to generate summary');
  }
}

export const POST = withSecurity(withInitialAnalysis('summary', handler), SECURITY_PRESETS.GENERATION);
