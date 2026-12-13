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

async function check(response: Response, fallback: string) {
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || fallback);
  }
}

export async function saveNote(payload: NoteInput & { youtubeId: string; videoId?: string; expectedUserId?: string }): Promise<Note> {
  const response = await csrfFetch.post('/api/notes', {
    ...payload, sourceId: payload.sourceId ?? undefined, metadata: payload.metadata ?? undefined,
  });
  await check(response, 'Failed to save note');
  return (await response.json()).note;
}

export async function enhanceNoteQuote(quote: string, signal?: AbortSignal): Promise<string> {
  const response = await csrfFetch.post('/api/notes/enhance', { quote }, { signal });
  await check(response, 'Failed to enhance note');
  const data = await response.json().catch(() => ({}));
  const text = trimmed(data?.cleanedText);
  if (!text) throw new Error('Enhancement returned no text');
  return text;
}

export async function deleteNote(noteId: string) {
  const response = await csrfFetch.delete('/api/notes', {
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ noteId }),
  });
  await check(response, 'Failed to delete note');
}
