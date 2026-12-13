// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NoteEditor } from '@/components/note-editor';

const mocks = vi.hoisted(() => ({ enhance: vi.fn(), success: vi.fn() }));
vi.mock('@/lib/notes-client', () => ({ enhanceNoteQuote: mocks.enhance }));
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: vi.fn() } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it.each(['edit', 'selection'])('protects a new %s from an old cleanup response', async change => {
  let finish!: (text: string) => void;
  mocks.enhance.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
  const save = vi.fn();
  const editor = (text: string) => <NoteEditor text={text} source="transcript" onSave={save} />;
  const view = render(editor('Original snippet'));
  fireEvent.click(screen.getByText('Enhance with AI'));
  const snippet = () => screen.getByLabelText('Selected snippet editor');
  if (change === 'edit') fireEvent.change(snippet(), { target: { value: 'New wording' } });
  else view.rerender(editor('New wording'));
  await act(async () => { finish('Old result'); });
  fireEvent.keyDown(snippet(), { key: 'Enter', ctrlKey: true });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ text: 'New wording' }));
  expect(mocks.success).not.toHaveBeenCalled();
});

it.each(['', '    '])('does not save a snippet the reader cleared to %j', cleared => {
  const save = vi.fn();
  const text = 'A quotation to remove';
  render(<NoteEditor text={text} source="transcript" metadata={{ selectedText: text, timestampLabel: '1:03' }} onSave={save} />);
  fireEvent.change(screen.getByLabelText('Selected snippet editor'), { target: { value: cleared } });
  expect(screen.getByLabelText('Selected snippet editor')).toBeTruthy();
  const field = screen.getAllByRole('textbox').at(-1)!;
  fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: 'Keep only this thought' } });
  fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
  expect(save).toHaveBeenCalledWith({
    source: 'transcript', text: 'Keep only this thought', metadata: { timestampLabel: '1:03' },
  });
});

it('keeps a draft through playback but resets it for the same text at another point', () => {
  const first = { transcript: { start: 1 } };
  const editor = (metadata: typeof first, currentTime: number) =>
    <NoteEditor text="The same passage" source="transcript" onSave={vi.fn()} metadata={metadata} currentTime={currentTime} />;
  const view = render(editor(first, 1));
  fireEvent.change(screen.getByLabelText('Selected snippet editor'), { target: { value: 'Edited first quote' } });
  fireEvent.click(screen.getByText('Capture Timestamp'));
  view.rerender(editor(first, 2));
  expect(screen.getByDisplayValue('Edited first quote')).toBeTruthy();
  view.rerender(editor({ transcript: { start: 9 } }, 9));
  expect(screen.getByDisplayValue('The same passage')).toBeTruthy();
  expect(screen.getByText('Capture Timestamp')).toBeTruthy();
});

it('retains an explicit source ID when editing a selection', () => {
  const save = vi.fn();
  render(<NoteEditor text="A transcript passage" source="transcript" sourceId="caption-10" onSave={save} />);
  fireEvent.keyDown(screen.getByLabelText('Selected snippet editor'), { key: 'Enter', ctrlKey: true });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 'caption-10' }));
});

it('records a new playback time without the previous selection’s end and row', () => {
  const save = vi.fn();
  render(<NoteEditor text="A quote" source="transcript" currentTime={60} onSave={save}
    metadata={{ transcript: { start: 5, end: 10, segmentIndex: 1 } }} />);
  fireEvent.click(screen.getByText('Capture Timestamp'));
  fireEvent.keyDown(screen.getByLabelText('Selected snippet editor'), { key: 'Enter', ctrlKey: true });
  expect(save.mock.calls[0][0].metadata.transcript).toEqual({ start: 60 });
});

it('keeps the lock with its own selection even for repeated captions', async () => {
  const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>();
  const save = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const editor = (id: string) => <NoteEditor text="Repeated" source="transcript" sourceId={id} onSave={save} />;
  const view = render(editor('row-1'));
  const snippet = () => screen.getByLabelText<HTMLTextAreaElement>('Selected snippet editor');
  fireEvent.change(snippet(), { target: { value: 'First edit' } });
  fireEvent.keyDown(snippet(), { key: 'Enter', ctrlKey: true });
  expect(snippet().disabled).toBe(true);
  view.rerender(editor('row-2'));
  expect(snippet().value).toBe('Repeated');
  expect(snippet().disabled).toBe(false);
  fireEvent.keyDown(snippet(), { key: 'Enter', ctrlKey: true });
  await act(async () => first.resolve());
  expect(snippet().disabled).toBe(true);
  await act(async () => second.reject(new Error('Save failed')));
  expect(snippet().disabled).toBe(false);
});

it('waits for a pending enhancement before saving via button or shortcut', async () => {
  const work = Promise.withResolvers<string>();
  mocks.enhance.mockReturnValueOnce(work.promise);
  const save = vi.fn();
  render(<NoteEditor text="Original" source="transcript" onSave={save} />);
  fireEvent.click(screen.getByText('Enhance with AI'));
  const submit = screen.getAllByRole('button').at(-1)!;
  fireEvent.click(submit);
  fireEvent.keyDown(screen.getByLabelText('Selected snippet editor'), { key: 'Enter', metaKey: true });
  expect(save).not.toHaveBeenCalled();
  await act(async () => work.resolve('Updated'));
  fireEvent.click(submit);
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ text: 'Updated' }));
});
