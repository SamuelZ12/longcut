import { useMemo } from "react";
import { groupNotes, NoteContent, noteSources } from "./note-content";
import type { Note, NoteSource, NoteInput } from "@/lib/types";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { Trash2, Clock, Plus } from "lucide-react";
import { NoteEditor } from "@/components/note-editor";
import { cn, formatShortDate } from "@/lib/utils";

interface NotesPanelProps {
  notes?: Note[];
  /** Why the saved notes could not be loaded. They still exist. */
  notesLoadError?: string;
  onReloadNotes?: () => void;
  onDeleteNote: (noteId: string) => Promise<void>;
  editingNote?: NoteInput | null;
  onSaveEditingNote: (note: NoteInput) => Promise<void> | void;
  isAuthenticated?: boolean;
  onSignInClick?: () => void;
  currentTime?: number;
  onTimestampClick: (seconds: number) => void;
  onAddNote: () => void;
}

export function NotesPanel({
  notes = [],
  notesLoadError,
  onReloadNotes,
  onDeleteNote,
  editingNote,
  onSaveEditingNote,
  isAuthenticated = true,
  onSignInClick,
  currentTime,
  onTimestampClick,
  onAddNote
}: NotesPanelProps) {
  const groupedNotes = useMemo(() => groupNotes(notes, note => note.source), [notes]);

  if (!isAuthenticated) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="space-y-1.5">
          <h3 className="text-sm font-semibold text-foreground">Sign in to save notes</h3>
          <p className="text-xs text-muted-foreground">
            Highlight transcript moments and keep your takeaways in one place.
          </p>
        </div>
        <Button
          size="sm"
          className="rounded-full px-4"
          onClick={onSignInClick}
        >
          Sign in to save notes
        </Button>
      </div>
    );
  }

  const loadError = notesLoadError && (
    <div role="alert" className="flex flex-col items-center gap-3 rounded-xl bg-muted/60 p-4 text-center text-sm text-muted-foreground">
      <p>Couldn&apos;t load your saved notes. {notesLoadError}</p>
      <Button size="sm" variant="outline" onClick={onReloadNotes}>Try again</Button>
    </div>
  );

  if (!notes.length && !editingNote && !loadError) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-sm text-muted-foreground px-6 text-center gap-4">
        <p>Your saved notes will appear here. Highlight transcript or chat text to take a note.</p>
        <Button
          onClick={onAddNote}
          variant="outline"
          className="gap-2 rounded-xl border-dashed border-slate-300 bg-white/50 text-slate-600 hover:bg-white hover:text-slate-900"
        >
          <Plus className="h-3.5 w-3.5" />
          Add a note
        </Button>
      </div>
    );
  }

  return (
    <ScrollArea className="h-full">
      <div className="p-4 space-y-5 w-full max-w-full overflow-hidden">
        {!editingNote && (
          <Button
            onClick={onAddNote}
            className="w-full gap-2 rounded-xl border border-dashed border-slate-300 bg-white/50 text-slate-600 shadow-sm hover:bg-white hover:text-slate-900 h-9 text-xs font-medium"
            variant="outline"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Note
          </Button>
        )}

        {editingNote && (
          <NoteEditor {...editingNote} currentTime={currentTime} onSave={onSaveEditingNote} />
        )}

        {loadError}

        {/* Saved Notes - grouped by source */}
        {groupedNotes.map(([source, sourceNotes]) => (
          <div key={source} className="space-y-3">
            <div className="px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {(noteSources[source as NoteSource] ?? noteSources.custom).label}
            </div>
            <div className="space-y-2.5">
              {sourceNotes.map((note) => {
                const info = note.source === 'transcript' ? null : note.metadata;
                const { start, segmentIndex } = info?.transcript ?? {};
                const seek = typeof start === 'number' ? () => onTimestampClick(start) : undefined;
                return (
                  <Card key={note.id} className="group p-3.5 bg-white hover:bg-neutral-50/60 border-none shadow-none transition-colors">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex-1 space-y-2">
                        <NoteContent note={note} bodyClass="text-sm leading-relaxed text-foreground" />
                        <div className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                          <div className="flex flex-wrap items-center gap-3">
                            {info?.selectionContext && (
                              <span className="truncate" title={info.selectionContext}>{info.selectionContext}</span>
                            )}
                            {info?.timestampLabel && (
                              <span className={cn('flex items-center gap-1', seek && 'cursor-pointer hover:text-primary transition-colors hover:underline')}
                                onClick={seek}>
                                <Clock className="w-3 h-3" />
                                {info.timestampLabel}
                              </span>
                            )}
                            <span>{formatShortDate(new Date(note.createdAt))}</span>
                          </div>
                          {segmentIndex !== undefined && (
                            <span className="text-muted-foreground/80">
                              Segment #{segmentIndex + 1}
                            </span>
                          )}
                        </div>
                      </div>
                      <Tooltip label={<span className="text-xs">Delete note</span>}>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => onDeleteNote(note.id)}
                          className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive opacity-0 group-hover:opacity-100 transition-opacity"
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </Tooltip>
                    </div>
                  </Card>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </ScrollArea>
  );
}
