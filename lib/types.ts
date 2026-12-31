import type { Citation, GeneratedTopic } from './schemas';
import type { NoteMetadata, NoteSource } from './validation';
import type { TranslationScenario } from './translation/shared';

export type { Citation, NoteMetadata, NoteSource };
export type { TranscriptSegment, TopicGenerationMode } from './validation';

export type TopicCandidate = Required<GeneratedTopic> & { key: string };

export type Topic = GeneratedTopic & {
  id: string;
  duration: number;
  description?: string;
  segments: {
    start: number; end: number; text: string;
    startSegmentIdx?: number; endSegmentIdx?: number;
    startCharOffset?: number; endCharOffset?: number;
    hasCompleteSentences?: boolean; confidence?: number;
  }[];
  isCitationReel?: boolean;
  autoPlay?: boolean;
};

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: Citation[];
  timestamp: Date;
  imageUrl?: string;
}

export interface Note {
  id: string;
  userId: string;
  videoId: string;
  source: NoteSource;
  sourceId?: string | null;
  text: string;
  metadata?: NoteMetadata | null;
  createdAt: string;
  updatedAt: string;
}

export type NoteInput = Pick<Note, 'text' | 'source' | 'sourceId' | 'metadata'>;

export interface NoteWithVideo extends Note {
  video: {
    youtubeId: string;
    title: string;
    author: string;
    thumbnailUrl: string;
    duration: number;
    slug?: string | null;
  } | null;
}

export interface VideoInfo {
  videoId: string;
  title: string;
  author: string;
  thumbnail: string;
  duration: number | null;
  description?: string;
  tags?: string[];
  language?: string;
  availableLanguages?: string[];
  /** Shows the server that it fetched the captions on screen. */
  captionReceipt?: string;
}

export type PlaybackCommand = { type: 'SEEK'; time: number } | { type: 'PAUSE' };

export type TranslationRequestHandler = (
  text: string,
  cacheKey: string,
  scenario?: TranslationScenario,
  targetLanguage?: string
) => Promise<string>;
