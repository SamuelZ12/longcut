import { trimmed } from '@/lib/fields';
import { csrfFetch } from '@/lib/csrf-client';
import type { Note, NoteInput, NoteWithVideo } from '@/lib/types';

async function list<T>(url: string, message: string): Promise<T[]> {
  const response = await csrfFetch.get(url);
  if (!response.ok) throw new Error(message, { cause: response.status });
  return (await response.json()).notes || [];
}

export function fetchNotes({ youtubeId }: { youtubeId: string }) {
  return list<Note>(`/api/notes?${new URLSearchParams({ youtubeId })}`, 'Failed to fetch notes');
}

export function fetchAllNotes() {
  return list<NoteWithVideo>('/api/notes/all', 'Failed to fetch all notes');
}

/** A refusal whose message tells the viewer why. */
export class NoteError extends Error {}

const refusals: Record<number, string> = {
  400: 'A note can have up to 5,000 characters.', 401: 'Sign in again first.', 409: 'You have switched to another account.',
};

async function check(response: Response, fallback = 'Something went wrong. Please try again.') {
  if (response.ok) return;
  const body = await response.json().catch(() => null);
  const explained = [429, 502].includes(response.status) && (body?.message || body?.error);
  throw new NoteError(refusals[response.status] ?? (explained || fallback));
}

export async function saveNote(payload: NoteInput & { youtubeId: string; videoId?: string; expectedUserId?: string; captionLanguage?: string }): Promise<Note> {
  const response = await csrfFetch.post('/api/notes', {
    ...payload, sourceId: payload.sourceId ?? undefined, metadata: payload.metadata ?? undefined,
  });
  await check(response);
  return (await response.json()).note;
}

export async function enhanceNoteQuote(quote: string, signal?: AbortSignal): Promise<string> {
  const response = await csrfFetch.post('/api/notes/enhance', { quote }, { signal });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error || 'Failed to enhance note');
  const text = trimmed(data?.cleanedText);
  if (!text) throw new Error('Enhancement returned no text');
  return text;
}

export async function deleteNote(noteId: string) {
  const response = await csrfFetch.delete('/api/notes', {
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ noteId }),
  });
  await check(response);
}
