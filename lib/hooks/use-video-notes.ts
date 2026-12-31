import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { fetchNotes, saveNote, deleteNote, NoteError } from '@/lib/notes-client';
import type { Note, NoteInput } from '@/lib/types';

export function useVideoNotes({ videoId, videoDbId, userId, captionLanguage, requestSignIn, onVideoSaved }: {
  videoId: string | null; videoDbId?: string | null; userId?: string;
  captionLanguage?: string; requestSignIn: () => void;
  /** The first note on a new video also saves the video. */
  onVideoSaved?: (videoDbId: string) => void;
}) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [loadError, setLoadError] = useState<string>();
  const [editingNote, setEditingNote] = useState<NoteInput | null>(null);

  // Reset before another account can see the previous viewer's notes. Only
  // merge untouched rows if a save or delete finished during the initial read.
  const noteChanges = useRef<Set<string> | null>(null);
  const loadNotes = useCallback(async (youtubeId: string) => {
    const changed = noteChanges.current;
    setLoadError(undefined);
    try {
      const rows = await fetchNotes({ youtubeId });
      if (!changed || noteChanges.current !== changed) return;
      const untouched = rows.filter(note => !changed.has(note.id));
      setNotes(local => [...local.filter(note => changed.has(note.id)), ...untouched]);
    } catch (error) {
      if (noteChanges.current !== changed) return;
      console.error('Failed to load notes', error);
      setLoadError(error instanceof NoteError ? error.message : 'Check your connection and try again.');
    }
  }, []);
  useLayoutEffect(() => {
    setNotes([]);
    setLoadError(undefined);
    setEditingNote(null);
    if (!videoId || !userId) return;
    noteChanges.current = new Set<string>();
    void loadNotes(videoId);
    return () => { noteChanges.current = null; };
  }, [videoId, userId, loadNotes]);

  const changeNote = useCallback(async <T>(
    action: 'save' | 'delete', request: Promise<T>, apply: (value: T, changes: Set<string>) => void,
  ) => {
    const changes = noteChanges.current;
    try {
      const result = await request;
      if (changes && changes === noteChanges.current) apply(result, changes);
    } catch (error) {
      if (changes !== noteChanges.current) return;
      const message = `Failed to ${action} note`;
      console.error(message, error);
      const reason = error instanceof NoteError ? error.message : 'Check your connection and try again.';
      toast.error(message, { description: action === 'save' ? `${reason} Your text is still here.` : reason });
    }
  }, []);

  const onSaveNote = useCallback(async (note: NoteInput, onSaved?: () => void) => {
    if (!videoId || !userId) return requestSignIn();
    const request = saveNote({
      ...note, expectedUserId: userId, youtubeId: videoId, videoId: videoDbId ?? undefined, captionLanguage,
    });
    return changeNote('save', request, (note, changes) => {
      changes.add(note.id);
      setNotes(previous => [note, ...previous.filter(row => row.id !== note.id)]);
      onVideoSaved?.(note.videoId);
      onSaved?.();
      toast.success('Note saved');
    });
  }, [videoId, videoDbId, userId, captionLanguage, requestSignIn, onVideoSaved, changeNote]);

  function onDeleteNote(id: string) {
    return changeNote('delete', deleteNote(id), (_, changes) => {
      changes.add(id);
      setNotes(previous => previous.filter(note => note.id !== id));
      toast.success('Note deleted');
    });
  }

  return {
    notes, notesLoadError: loadError, onReloadNotes: () => { if (videoId) void loadNotes(videoId); },
    editingNote, onSaveNote, onDeleteNote,
    onTakeNoteFromSelection: userId ? setEditingNote : requestSignIn,
    onSaveEditingNote: (note: NoteInput) =>
      onSaveNote(note, () => setEditingNote(current => current === editingNote ? null : current)),
  };
}
