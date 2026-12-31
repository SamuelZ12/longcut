'use client';

import { useEffect, useState, useMemo } from 'react';
import { useAuth } from '@/contexts/auth-context';
import { resolveWhileActive } from '@/lib/promise-utils';
import { useRouter } from 'next/navigation';
import { NoteWithVideo, NoteSource } from '@/lib/types';
import { fetchAllNotes, deleteNote } from '@/lib/notes-client';
import { CopyButton } from '@/components/copy-button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipProvider } from '@/components/ui/tooltip';
import { Search, Trash2, Video, NotebookPen, Loader2, ArrowUpDown } from 'lucide-react';
import { buildVideoSlug, workspacePath, formatCount, formatDuration, formatShortDate } from '@/lib/utils';
import Image from 'next/image';
import Link from 'next/link';
import { groupNotes, NoteContent, noteSources } from '@/components/note-content';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

const filters = [
  { source: 'all', label: 'All', active: 'bg-primary text-primary-foreground shadow-sm',
    inactive: 'bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground' },
  { source: 'chat', label: 'Chat', active: 'bg-blue-500 text-white shadow-sm',
    inactive: 'bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-950 dark:text-blue-300 dark:hover:bg-blue-900' },
  { source: 'transcript', label: 'Transcript', active: 'bg-purple-500 text-white shadow-sm',
    inactive: 'bg-purple-50 text-purple-700 hover:bg-purple-100 dark:bg-purple-950 dark:text-purple-300 dark:hover:bg-purple-900' },
  { source: 'takeaways', label: 'Takeaways', active: 'bg-green-500 text-white shadow-sm',
    inactive: 'bg-green-50 text-green-700 hover:bg-green-100 dark:bg-green-950 dark:text-green-300 dark:hover:bg-green-900' },
] as const;

const byDate = (a: NoteWithVideo, b: NoteWithVideo) => Date.parse(a.createdAt) - Date.parse(b.createdAt);
const sorts = [
  { label: 'Most Recent', compare: (a, b) => byDate(b, a) },
  { label: 'Oldest First', compare: byDate },
  { label: 'By Video', compare: (a, b) => (a.video?.title || '').localeCompare(b.video?.title || '') },
] satisfies { label: string; compare: typeof byDate }[];

export default function AllNotesPage() {
  const { user, loading } = useAuth();
  return <AccountNotes key={user?.id} waitingForSession={loading} />;
}

async function loadNotes() {
  try {
    return await fetchAllNotes();
  } catch (error) {
    if (error instanceof Error && error.cause === 401) return 'signed-out' as const;
    console.error('Error loading notes:', error);
    return 'error' as const;
  }
}

function AccountNotes({ waitingForSession }: { waitingForSession: boolean }) {
  const router = useRouter();
  const [notes, setNotes] = useState<NoteWithVideo[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [searchQuery, setSearchQuery] = useState('');
  const [filterSource, setFilterSource] = useState<NoteSource | 'all'>('all');
  const [sort, setSort] = useState(sorts[0]);

  useEffect(() => {
    if (waitingForSession || status !== 'loading') return;
    return resolveWhileActive(loadNotes(), 'error' as const, result => {
      if (result === 'signed-out') return router.push('/');
      if (result === 'error') return setStatus('error');
      setNotes(result);
      setStatus('ready');
    });
  }, [waitingForSession, status, router]);

  async function handleDeleteNote(noteId: string) {
    try {
      await deleteNote(noteId);
      setNotes(prev => prev.filter(note => note.id !== noteId));
    } catch (err) {
      console.error('Error deleting note:', err);
      alert('Failed to delete note. Please try again.');
    }
  }

  const groupedNotes = useMemo(() => {
    const query = searchQuery.toLowerCase();
    const filtered = notes.filter(note =>
      (filterSource === 'all' || note.source === filterSource) &&
      (!query.trim() || [note.text, note.video?.title, note.video?.author].some(value => value?.toLowerCase().includes(query)))
    );
    filtered.sort(sort.compare);
    return groupNotes(filtered, note => note.video?.youtubeId || 'unknown');
  }, [notes, searchQuery, filterSource, sort]);

  if (status === 'loading') {
    return (
      <div className="container mx-auto px-4 py-8 max-w-7xl">
        <div className="flex items-center justify-center h-64">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
        </div>
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="container mx-auto px-4 py-8 max-w-7xl">
        <div className="text-center py-12">
          <p className="text-lg text-destructive mb-4">Failed to load notes. Please try again.</p>
          <Button onClick={() => setStatus('loading')}>Try Again</Button>
        </div>
      </div>
    );
  }

  const totalNotes = notes.length;

  return (
    <TooltipProvider>
      <div className="container mx-auto px-4 py-8 max-w-6xl">
        <div className="mb-8">
          <h1 className="text-3xl font-bold mb-2">My Notes</h1>
          <p className="text-muted-foreground">
            {totalNotes === 0 ? 'No notes yet' : `${formatCount(totalNotes, 'note')} saved from your videos`}
          </p>
        </div>

        {totalNotes > 0 && (
          <div className="mb-6 space-y-4">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input type="text" placeholder="Search notes or videos..." value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-10 h-11 bg-background border-border/60 focus-visible:border-primary/50"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted-foreground font-medium mr-1">Filter:</span>
                {filters.map(({ source, label, active, inactive }) => (
                  <button key={source} onClick={() => setFilterSource(source)}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all ${filterSource === source ? active : inactive}`}>
                    {label}
                  </button>
                ))}
              </div>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-2 h-9">
                    <ArrowUpDown className="w-3.5 h-3.5" />
                    <span className="text-xs">{sort.label}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-40">
                  {sorts.map(option => (
                    <DropdownMenuItem key={option.label} onClick={() => setSort(option)}>{option.label}</DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        )}

        {totalNotes === 0 ? (
          <div className="text-center py-16">
            <div className="inline-flex p-4 rounded-full bg-muted/50 mb-4">
              <NotebookPen className="w-12 h-12 text-muted-foreground/50" />
            </div>
            <p className="text-lg font-medium text-foreground mb-2">No notes yet</p>
            <p className="text-sm text-muted-foreground mb-6 max-w-md mx-auto">
              Highlight text from transcripts or chat messages to create notes while analyzing videos.
            </p>
            <Link href="/">
              <Button className="gap-2">
                <Video className="w-4 h-4" />
                Analyze a Video
              </Button>
            </Link>
          </div>
        ) : groupedNotes.length === 0 ? (
          <div className="text-center py-16">
            <div className="inline-flex p-4 rounded-full bg-muted/50 mb-4">
              <Search className="w-12 h-12 text-muted-foreground/50" />
            </div>
            <p className="text-lg font-medium text-foreground mb-2">No results found</p>
            <p className="text-sm text-muted-foreground">Try adjusting your search or filters</p>
          </div>
        ) : (
          <div className="px-1 pb-4">
            <div className="space-y-6">
              {groupedNotes.map(([id, group]) => (
                <VideoNotes key={id} videoId={id} notes={group} onDelete={handleDeleteNote} />
              ))}
            </div>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}

type DeleteNote = (noteId: string) => Promise<void>;

function VideoNotes({ videoId, notes, onDelete }: {
  videoId: string; notes: NoteWithVideo[]; onDelete: DeleteNote;
}) {
  const { video } = notes[0];
  const slug = buildVideoSlug(video?.title, video?.youtubeId, video?.slug);
  const href = video?.youtubeId ? workspacePath(video.youtubeId, slug) : `/analyze/${videoId}`;
  return (
    <Card className="overflow-hidden gap-0 border-border/60 shadow-none hover:shadow-lg transition-shadow duration-200">
      <Link href={href} className="block group">
        <div className="flex gap-4 p-4 hover:bg-muted/10 transition-colors">
          {video?.thumbnailUrl && (
            <div className="relative w-28 h-[70px] flex-shrink-0 rounded-md overflow-hidden bg-muted shadow-sm">
              <Image src={video.thumbnailUrl} alt={video.title} fill className="object-cover" sizes="112px" />
            </div>
          )}
          <div className="flex-1 min-w-0">
            <h3 className="font-semibold text-base line-clamp-1 mb-1 group-hover:text-primary transition-colors">
              {video?.title || 'Unknown Video'}
            </h3>
            <p className="text-sm text-muted-foreground line-clamp-1 mb-2">
              {video?.author || 'Unknown Author'}
            </p>
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              {video?.duration && (
                <span className="flex items-center gap-1">
                  <Video className="w-3 h-3" />
                  {formatDuration(video.duration)}
                </span>
              )}
              <span className="flex items-center gap-1">
                <NotebookPen className="w-3 h-3" />
                {formatCount(notes.length, 'note')}
              </span>
            </div>
          </div>
        </div>
      </Link>
      <div className="mt-5 border-t border-border/50" />
      <div className="divide-y divide-border/40">
        {notes.map(note => <NoteRow key={note.id} note={note} onDelete={onDelete} />)}
      </div>
    </Card>
  );
}

function NoteRow({ note, onDelete }: { note: NoteWithVideo; onDelete: DeleteNote }) {
  const source = noteSources[note.source] ?? noteSources.custom;
  return (
    <div className="group relative p-4 last:pb-0 hover:bg-accent/20 transition-colors">
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0 space-y-2.5">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`text-[10px] font-semibold px-2.5 py-1 rounded-full uppercase tracking-wider ${source.color}`}>
              {source.label}
            </span>
            {note.metadata?.timestampLabel && (
              <span className="text-[10px] font-medium text-muted-foreground bg-muted/50 px-2 py-1 rounded">
                {note.metadata.timestampLabel}
              </span>
            )}
          </div>

          <NoteContent note={note} bodyClass="text-sm leading-relaxed text-foreground/95 pt-1" />

          <div className="text-[11px] text-muted-foreground/80 font-medium pt-1">
            {formatShortDate(new Date(note.createdAt), { hour: 'numeric', minute: '2-digit' })}
          </div>
        </div>
      </div>

      <div className="absolute top-3 right-3 flex items-center gap-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
        <CopyButton text={note.text} size="icon"
          className="h-8 w-8 text-muted-foreground hover:text-foreground opacity-0 group-hover:opacity-100 transition-all" />

        <Tooltip label={<span className="text-xs">Delete note</span>}>
          <Button variant="ghost" size="icon"
            onClick={(e) => {
              e.preventDefault();
              onDelete(note.id);
            }}
            className="h-8 w-8 text-muted-foreground hover:text-destructive hover:bg-destructive/10 opacity-0 group-hover:opacity-100 transition-all"
            aria-label="Delete note"
          >
            <Trash2 className="w-4 h-4" />
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}
