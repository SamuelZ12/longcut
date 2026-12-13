import { z } from 'zod';
import { parseTimestamp, timestampSource } from './timestamp-utils';

const timestamp = z.string().regex(new RegExp(`^${timestampSource}$`));
const timestampRangePattern = new RegExp(String.raw`^\[${timestampSource}-${timestampSource}\]$`);

export const TOPIC_TITLE_LIMIT = 2000;
export const TOPIC_DESCRIPTION_LIMIT = 500;
export const QUOTE_TEXT_LIMIT = 20_000;
const topicQuoteSchema = z.object({
  // Enforce a strict bracketed timestamp range to improve provider compliance
  timestamp: z.string().regex(timestampRangePattern).refine(range =>
    range.slice(1, -1).split('-').every(label => parseTimestamp(label) !== null)),
  text: z.string().max(QUOTE_TEXT_LIMIT)
});

export const topicGenerationSchema = z.array(
  z.object({
    title: z.string().max(TOPIC_TITLE_LIMIT),
    quote: topicQuoteSchema.optional()
  })
);

export type GeneratedTopic = z.infer<typeof topicGenerationSchema>[number];

export const suggestedQuestionsSchema = z.array(z.string());

export const CHAT_HISTORY_LIMIT = 50;
export const CHAT_CITATION_LIMIT = 5;

export const citationSchema = z.object({
  number: z.number(),
  text: z.string(),
  start: z.number(),
  end: z.number(),
  startSegmentIdx: z.number(),
  endSegmentIdx: z.number(),
  startCharOffset: z.number(),
  endCharOffset: z.number(),
});

export type Citation = z.infer<typeof citationSchema>;

// Optional enrichment must never invalidate an otherwise usable chat answer,
// including in adapters that validate structured output before returning it.
export const chatFollowUpQuestionsSchema = z.array(z.string().trim().min(1).max(300))
  .length(2)
  .refine(questions => new Set(questions.map(question => question.toLowerCase())).size === 2)
  .optional()
  .catch(undefined);

export const chatResponseSchema = z.object({
  answer: z.string().max(100000),
  timestamps: z.array(timestamp.refine(label => parseTimestamp(label) !== null)).max(CHAT_CITATION_LIMIT).optional(),
  followUpQuestions: chatFollowUpQuestionsSchema,
});

const summaryTakeawaySchema = z.object({
  label: z.string().min(1).max(2000),
  insight: z.string().min(1).max(10000),
  timestamps: z.array(timestamp).min(1).max(2)
});

export const summaryTakeawaysSchema = z.array(summaryTakeawaySchema).min(4).max(6);

export const quickPreviewSchema = z.object({
  overview: z.string().min(1).max(30000)
});

const topQuoteSchema = z.object({
  title: z.string().min(1),
  quote: z.string().min(1).max(20000),
  timestamp
});

export const topQuotesSchema = z.array(topQuoteSchema).min(1).max(5);

export const imageStyles = {
  'neo-brutalism': 'Neo-Brutalism',
  glass: 'Glass',
  'vintage-revival-editorial': 'Vintage-Revival Editorial',
  'dark-mode-botanical': 'Dark Mode Botanical',
} as const;
