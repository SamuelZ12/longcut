import { z } from 'zod';
import { TOPIC_TITLE_LIMIT, TOPIC_DESCRIPTION_LIMIT, CHAT_HISTORY_LIMIT, citationSchema, QUOTE_TEXT_LIMIT } from '@/lib/schemas';
import { MAX_VIDEO_SECONDS } from '@/lib/topic-utils';
import {
  getEffectiveProviderKey,
  getProviderDefaultModel,
} from '@/lib/ai-providers/provider-config';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const youtubeIdSchema = z.string()
  .regex(/^[a-zA-Z0-9_-]{11}$/, 'Invalid YouTube video ID format')
  .max(11);

const language = z.string().min(2).max(10);
const position = z.number().int().min(0);
const role = z.enum(['user', 'assistant']);

const videoInfoSchema = z.object({
  title: z.string().min(1).max(200).transform(val => val.trim()),
  author: z.string().max(100).transform(val => val.trim()).optional(),
  duration: z.number().int().min(0).max(MAX_VIDEO_SECONDS),
  thumbnail: z.string().url().optional(),
  // Use nullish() to accept both null and undefined (backward compat for old cached videos)
  language: language.nullish().transform(v => v ?? undefined),
  availableLanguages: z.array(language).nullish().transform(v => v ?? undefined)
});

const transcriptSegmentSchema = z.object({
  text: z.string().max(500000),
  start: z.number().min(0),
  duration: z.number().min(0)
});

export type TranscriptSegment = z.infer<typeof transcriptSegmentSchema>;

const maxSegments = 50_000;
export const transcriptSchema = z.array(transcriptSegmentSchema)
  .min(1, 'Transcript must have at least one segment')
  .max(maxSegments, 'Transcript exceeds maximum segments');

export function hasCaptions(value: unknown): value is TranscriptSegment[] {
  return Array.isArray(value) && value.length <= maxSegments &&
    value.every(row => transcriptSegmentSchema.safeParse(row).success) && value.some(row => row.text.trim());
}

const DEFAULT_AI_VALIDATION_MODEL =
  process.env.AI_DEFAULT_MODEL ??
  getProviderDefaultModel(getEffectiveProviderKey());

/** @public Read by validation.test.ts through a cache-busting dynamic import knip can't see. */
export const modelSchema = z
  .string()
  .min(1)
  .max(100)
  .default(DEFAULT_AI_VALIDATION_MODEL);

const topicGenerationModeSchema = z.enum(['smart', 'fast']);
export type TopicGenerationMode = z.infer<typeof topicGenerationModeSchema>;

const candidates = {
  includeCandidatePool: z.boolean().optional(),
  excludeTopicKeys: z.array(z.string().min(1).max(QUOTE_TEXT_LIMIT + '[00:00:00-00:00:00]|'.length)).optional(),
};

export const videoAnalysisRequestSchema = z.object({
  videoId: youtubeIdSchema,
  videoInfo: videoInfoSchema,
  transcript: transcriptSchema,
  model: modelSchema,
  mode: topicGenerationModeSchema.optional(),
  forceRegenerate: z.boolean().default(false),
  theme: z.string().min(1).max(80).optional(),
  ...candidates,
  summary: z.string().nullable().optional(),
  suggestedQuestions: z.array(z.string()).nullable().optional()
});

export const generateTopicsRequestSchema = z.object({
  transcript: transcriptSchema,
  model: modelSchema.optional(),
  mode: topicGenerationModeSchema.optional(),
  ...candidates,
  videoInfo: videoInfoSchema.optional(),
  language: language.optional()
});

export const chatRequestSchema = z.object({
  message: z.string().min(1).max(5000),
  transcript: transcriptSchema,
  topics: z.array(z.object({
    title: z.string().min(1).max(TOPIC_TITLE_LIMIT),
    description: z.string().max(TOPIC_DESCRIPTION_LIMIT).optional(),
  })).optional(),
  chatHistory: z.array(z.object({
    id: z.string().optional(),
    role,
    content: z.string(),
    citations: z.array(citationSchema).optional(),
    timestamp: z.string().or(z.date()).optional()
  })).max(CHAT_HISTORY_LIMIT).optional(),
  targetLanguage: language.optional()
});

export const toggleFavoriteRequestSchema = z.object({
  expectedUserId: z.string().optional(),
  videoId: youtubeIdSchema,
  isFavorite: z.boolean()
});

/** The caption track on screen, when the viewer chose one. */
export const captionLanguageSchema = z.string().regex(/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/).max(40);

const noteSourceSchema = z.enum(['chat', 'takeaways', 'transcript', 'custom']);

const noteMetadataSchema = z.object({
  transcript: z.object({
    start: z.number().min(0),
    end: z.number().min(0).optional(),
    segmentIndex: position.optional(),
    topicId: z.string().optional()
  }).optional(),
  chat: z.object({
    messageId: z.string().min(1),
    role,
    timestamp: z.string().optional()
  }).optional(),
  selectedText: z.string().min(1).max(10000).optional(),
  selectionContext: z.string().optional(),
  timestampLabel: z.string().optional(),
  extra: z.record(z.string(), z.unknown()).optional()
}).passthrough().optional();

export type NoteSource = z.infer<typeof noteSourceSchema>;
export type NoteMetadata = NonNullable<z.infer<typeof noteMetadataSchema>>;

export const noteInsertSchema = z.object({
  expectedUserId: z.string().optional(),
  youtubeId: youtubeIdSchema,
  videoId: z.string().regex(UUID_REGEX, 'Invalid video record ID').optional(),
  captionLanguage: captionLanguageSchema.optional(),
  source: noteSourceSchema,
  sourceId: z.string().optional(),
  text: z.string().min(1).max(5000),
  metadata: noteMetadataSchema
});

export const noteDeleteSchema = z.object({
  noteId: z.string().regex(UUID_REGEX, 'Invalid note ID')
});

export function formatValidationError(error: z.ZodError) {
  return error.issues.map(issue => `${issue.path.join('.') || 'field'}: ${issue.message}`).join(', ');
}
