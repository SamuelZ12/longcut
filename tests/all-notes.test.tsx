// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import AllNotesPage from '@/app/all-notes/page';

const session = vi.hoisted(() => ({ user: { id: 'first' } as { id: string } | null, loading: false }));
vi.mock('@/contexts/auth-context', () => ({ useAuth: () => session }));
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

async function loadNotes(youtubeId = 'abcdefghijk') {
  const notes = ['Selected', 'Other'].map((text, id) => ({
    id: String(id), source: 'custom', text, createdAt: '2025-01-01',
    video: { youtubeId, title: 'Video' },
  }));
  vi.stubGlobal('fetch', async () => Response.json({ notes }));
  const view = render(<AllNotesPage />);
  await screen.findByText('My Notes');
  return view.container;
}

afterEach(() => {
  cleanup();
  session.user = { id: 'first' };
  session.loading = false;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('only marks the copied note and renews the two-second confirmation on repeat', async () => {
  const writeText = vi.fn();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const page = await loadNotes();
  vi.useFakeTimers();
  const copy = page.querySelector('.lucide-copy')!.closest('button')!;
  await act(async () => { fireEvent.click(copy); });
  expect(writeText).toHaveBeenCalledWith('Selected');
  expect(page.querySelectorAll('.lucide-check')).toHaveLength(1);
  act(() => vi.advanceTimersByTime(1500));
  await act(async () => { fireEvent.click(copy); });
  act(() => vi.advanceTimersByTime(500));
  expect(copy.querySelector('.lucide-check')).toBeTruthy();
  act(() => vi.advanceTimersByTime(1500));
  expect(copy.querySelector('.lucide-copy')).toBeTruthy();
});

it('groups notes even when the video ID is an inherited object key', async () => {
  await loadNotes('constructor');
  expect(screen.getByText('2 notes')).toBeTruthy();
});

it('sends signed-out readers home on 401 and lets them retry an outage', async () => {
  const fetchNotes = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal('fetch', fetchNotes);
  render(<AllNotesPage />);
  const retry = await screen.findByRole('button', { name: 'Try Again' });
  expect(router.push).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(retry); });
  expect(router.push).toHaveBeenCalledWith('/');
});

const privateNote = (name: string) => Response.json({ notes: [{
  text: name, id: name, userId: name, source: 'custom', createdAt: '2025-01-01',
  video: { youtubeId: 'abcdefghijk', title: 'Video' },
}] });

it('hides the previous account’s notes and filters as soon as the session changes', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(privateNote('First account'))
    .mockResolvedValueOnce(privateNote('Second account')));
  const view = render(<AllNotesPage />);
  await screen.findByText('First account');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'First' } });
  session.user = { id: 'second' };
  view.rerender(<AllNotesPage />);
  expect(screen.queryByText('First account')).toBeNull();
  await screen.findByText('Second account');
  expect(screen.queryByDisplayValue('First')).toBeNull();
});

it('ignores a late unauthorized reply once the new session has loaded', async () => {
  const pending = Promise.withResolvers<Response>();
  vi.stubGlobal('fetch', vi.fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(privateNote('Current account')));
  const view = render(<AllNotesPage />);
  session.user = { id: 'second' };
  view.rerender(<AllNotesPage />);
  await act(async () => { pending.resolve(new Response(null, { status: 401 })); });
  expect(router.push).not.toHaveBeenCalled();
  await screen.findByText('Current account');
});

it('waits for the initial session and clears the list on sign-out', async () => {
  session.loading = true;
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(privateNote('My private text'))
    .mockResolvedValueOnce(new Response(null, { status: 401 })));
  const view = render(<AllNotesPage />);
  expect(fetch).not.toHaveBeenCalled();
  session.loading = false;
  view.rerender(<AllNotesPage />);
  await screen.findByText('My private text');
  session.user = null;
  await act(async () => { view.rerender(<AllNotesPage />); });
  expect(screen.queryByText('My private text')).toBeNull();
  expect(router.push).toHaveBeenCalledWith('/');
});
