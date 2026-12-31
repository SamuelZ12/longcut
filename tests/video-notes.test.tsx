// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { useVideoNotes } from '@/lib/hooks/use-video-notes';

const post = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/csrf-client', () => ({ csrfFetch: { post } }));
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
