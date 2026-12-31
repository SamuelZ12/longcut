// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { NotesPanel } from '@/components/notes-panel';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useVideoNotes } from '@/lib/hooks/use-video-notes';

const post = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/csrf-client', () => ({ csrfFetch: { post, get: (url: string) => fetch(url) } }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ notes: [] })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const notes = () => {
  const onVideoSaved = vi.fn();
  const { result } = renderHook(() => useVideoNotes({ videoId: 'abcdefghijk', userId: 'viewer', requestSignIn: vi.fn(), onVideoSaved }));
  return { result, onVideoSaved };
};
const draft = { text: 'A thought', source: 'custom' as const };

it.each([
  [502, { error: "LongCut couldn't save this video." }, "LongCut couldn't save this video."],
  [429, { error: 'Rate limit exceeded', message: 'Too many requests. Please try again in 8 seconds.' }, 'Please try again in 8 seconds.'],
  [500, { error: 'Failed to save note' }, 'Something went wrong. Please try again.'],
  [0, null, 'Check your connection and try again.'],
])('says why a note was not saved and keeps its text (%s)', async (status, body, reason) => {
  if (status) post.mockResolvedValue(Response.json(body, { status }));
  else post.mockRejectedValue(new TypeError('Failed to fetch'));
  const { result, onVideoSaved } = notes();
  act(() => result.current.onTakeNoteFromSelection(draft));
  await act(() => result.current.onSaveEditingNote(draft));
  expect(toast.error).toHaveBeenCalledWith('Failed to save note', { description: expect.stringContaining(reason) });
  expect(vi.mocked(toast.error).mock.calls[0][1]?.description).toContain('Your text is still here.');
  expect(result.current.editingNote).toEqual(draft);
  expect(onVideoSaved).not.toHaveBeenCalled();
});
it('tells the page which video its first note saved', async () => {
  post.mockResolvedValue(Response.json({ note: { ...draft, id: 'note', videoId: 'row' } }, { status: 201 }));
  const { result, onVideoSaved } = notes();
  await act(() => result.current.onSaveNote(draft));
  expect(onVideoSaved).toHaveBeenCalledWith('row');
  expect(result.current.notes).toHaveLength(1);
});
it('says that saved notes could not be loaded, and loads them on request', async () => {
  const saved = { ...draft, id: 'saved', createdAt: '2026-12-01T00:00:00Z' };
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ message: 'Too many requests. Please try again in 8 seconds.' }, { status: 429 }))
    .mockResolvedValue(Response.json({ notes: [saved] }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  function Panel() {
    const notes = useVideoNotes({ videoId: 'abcdefghijk', userId: 'viewer', requestSignIn: vi.fn() });
    return <TooltipProvider><NotesPanel {...notes} onTimestampClick={vi.fn()} onAddNote={vi.fn()} /></TooltipProvider>;
  }
  render(<Panel />);
  expect((await screen.findByRole('alert')).textContent).toMatch(/Couldn't load your saved notes.*8 seconds/);
  expect(screen.queryByText(/Your saved notes will appear here/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Add Note' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('A thought');
  expect(screen.queryByRole('alert')).toBeNull();
});
