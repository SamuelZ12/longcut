import { z } from 'zod';
import { apiError } from '@/lib/api-error';
import { RATE_LIMITS } from '@/lib/rate-limiter';
import { withUser } from '@/lib/security-middleware';
import { formatValidationError } from '@/lib/validation';
import type { Note } from '@/lib/types';

export interface NoteRow {
  id: string;
  user_id: string;
  video_id: string;
  source: Note['source'];
  source_id: string | null;
  note_text: string;
  metadata: Note['metadata'];
  created_at: string;
  updated_at: string;
}

export function mapNote(row: NoteRow): Note {
  return {
    id: row.id, userId: row.user_id, videoId: row.video_id,
    source: row.source, sourceId: row.source_id, text: row.note_text, metadata: row.metadata,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

export function noteRoute(action: string, handler: Parameters<typeof withUser>[0]) {
  return withUser(async (req, viewer) => {
    try {
      return await handler(req, viewer);
    } catch (error) {
      if (error instanceof z.ZodError) return apiError(400, 'Validation failed', formatValidationError(error));
      const message = `Failed to ${action}`;
      console.error(message, error);
      return apiError(500, message);
    }
  }, { rateLimit: RATE_LIMITS.API_GENERAL });
}
