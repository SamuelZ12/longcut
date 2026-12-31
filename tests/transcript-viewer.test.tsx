// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TranscriptViewer } from '@/components/transcript-viewer';

const transcript = [
  { text: 'The first line', start: 0, duration: 6 },
  { text: 'A banana', start: 4, duration: 5 },
  { text: 'One last line', start: 10, duration: 2 },
];
const options = { transcript, onExplain: vi.fn(), selectedTopic: null, onTimestampClick: vi.fn() };

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollTo = vi.fn();
});
afterEach(() => { vi.useRealTimers(); cleanup(); vi.unstubAllGlobals(); });

it('scrolls to each newly selected citation, including after a previous citation', () => {
  const view = render(<TranscriptViewer {...options} />);
  const viewport = view.container.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]')!;
  Object.defineProperty(viewport, 'clientHeight', { value: 300 });
  const scroll = vi.fn();
  viewport.scrollTo = scroll;
  for (const [index, top] of [[1, 270], [2, 530]]) {
    const row = view.container.querySelector('[data-segment-index="' + index + '"]')!;
    Object.defineProperty(row, 'offsetTop', { value: top });
    const { start, duration, text } = transcript[index];
    const citation = {
      text, number: 1, start, end: start + duration, startSegmentIdx: index, endSegmentIdx: index,
      startCharOffset: 0, endCharOffset: text.length,
    };
    view.rerender(<TranscriptViewer {...options} citationHighlight={citation} />);
    expect(scroll).toHaveBeenLastCalledWith({ top: top - 100, behavior: 'smooth' });
  }
});

it('tracks overlapping search results and the most recent active caption independently', () => {
  const view = render(<TranscriptViewer {...options} currentTime={4.5} />);
  expect(screen.getByText('A banana').classList.contains('font-medium')).toBe(true);
  fireEvent.click(view.container.querySelector('.lucide-search')!.closest('button')!);
  const field = screen.getByPlaceholderText('Search transcript...');
  fireEvent.change(field, { target: { value: 'ANA' } });
  expect(screen.getByText('1/2')).toBeTruthy();
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(screen.getByText('2/2')).toBeTruthy();
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(screen.getByText('1/2')).toBeTruthy();
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(screen.getByText('A banana')).toBeTruthy();
});

it('translates each caption once per language and ignores late replies from the previous language', async () => {
  const late: (() => void)[] = [];
  const translate = vi.fn(async (text: string, key: string) => {
    if (key.endsWith(':fr')) await new Promise<void>(resolve => late.push(resolve));
    return key.slice(-2) + ' ' + text;
  });
  const props = { ...options, onRequestTranslation: translate };
  const view = render(<TranscriptViewer {...props} selectedLanguage="fr" />);
  view.rerender(<TranscriptViewer {...props} selectedLanguage="es" />);
  await screen.findByText('es A banana');
  await act(async () => { late.forEach(resolve => resolve()); });
  expect(screen.queryByText('fr A banana')).toBeNull();
  expect(screen.getByText('es A banana')).toBeTruthy();
  expect(translate).toHaveBeenCalledTimes(transcript.length * 2);
});

it('anchors the selection actions above the chosen words after the page scrolls', async () => {
  vi.stubGlobal('scrollY', 750);
  vi.stubGlobal('scrollX', 12);
  const takeNote = vi.fn();
  render(<TranscriptViewer {...options} onTakeNoteFromSelection={takeNote} />);
  const range = document.createRange();
  range.selectNodeContents(screen.getByText('A banana'));
  range.getBoundingClientRect = () => new DOMRect(60, 200, 80, 20);
  window.getSelection()!.addRange(range);
  fireEvent.mouseUp(document);
  const button = await screen.findByRole('button', { name: 'Take Notes' });
  const position = button.parentElement!.style;
  expect(parseFloat(position.top)).toBeLessThan(200);
  expect(position.left).toBe('100px');
  await act(async () => { fireEvent.click(button); });
  expect(takeNote).toHaveBeenCalledWith({
    text: 'A banana', source: 'transcript',
    metadata: expect.objectContaining({ transcript: expect.objectContaining({ start: 4, end: 9 }) }),
  });
});

it.each([
  ['banana', 'ana', 2], ['aaaaaa', 'aaa', 4], ['哈哈哈哈', '哈哈', 3], ['AbababA', 'aba', 3],
] as const)('never duplicates text when stepping through overlapping matches in %s', (text, query, count) => {
  const row = { text, start: 1, duration: 7 };
  const view = render(<TranscriptViewer {...options} transcript={[row]} />);
  fireEvent.click(view.container.querySelector('.lucide-search')!.closest('button')!);
  const field = screen.getByPlaceholderText('Search transcript...');
  fireEvent.change(field, { target: { value: query } });
  const content = view.container.querySelector('[data-segment-index] p')!;
  for (let n = 1; n <= count; n++) {
    expect(screen.getByText(n + '/' + count)).toBeTruthy();
    expect(content.textContent).toBe(text);
    const active = Array.from(content.querySelectorAll('span')).filter(element => element.style.color === 'white');
    expect(active.map(element => element.textContent?.toLowerCase())).toEqual([query]);
    fireEvent.keyDown(field, { key: 'Enter' });
  }
});

it('keeps Jump to Current on the spoken line even when a different topic is highlighted', () => {
  vi.useFakeTimers();
  const topic = { id: 'one', title: 'First', duration: 2,
    segments: [{ start: 0, end: 2, text: 'The first', startSegmentIdx: 0, endSegmentIdx: 0 }] };
  const view = render(<TranscriptViewer {...options} currentTime={11} selectedTopic={topic} />);
  const viewport = view.container.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]')!;
  const scroll = vi.fn();
  viewport.scrollTo = scroll;
  viewport.getBoundingClientRect = () => new DOMRect(0, 0, 500, 300);
  view.container.querySelector('[data-segment-index="2"]')!.getBoundingClientRect = () => new DOMRect(0, 500, 100, 40);
  fireEvent.scroll(viewport);
  fireEvent.click(screen.getByText('Jump to Current'));
  act(() => vi.advanceTimersByTime(250));
  expect(scroll).toHaveBeenLastCalledWith({ top: 400, behavior: 'smooth' });
});

it('positions a chat citation when the hidden transcript becomes visible', () => {
  const view = render(<TranscriptViewer {...options} />);
  const viewport = view.container.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]')!;
  viewport.scrollTo = vi.fn();
  Object.defineProperty(viewport, 'clientHeight', { value: 300 });
  Object.defineProperty(view.container.querySelector('[data-segment-index="1"]'), 'offsetTop', { value: 500 });
  const citation = { number: 1, text: transcript[1].text, start: 4, end: 9, startSegmentIdx: 1, endSegmentIdx: 1,
    startCharOffset: 0, endCharOffset: 8 };
  const viewer = (visible: boolean) => <TranscriptViewer {...options} visible={visible} citationHighlight={citation} />;
  view.rerender(viewer(false));
  expect(viewport.scrollTo).not.toHaveBeenCalled();
  view.rerender(viewer(true));
  expect(viewport.scrollTo).toHaveBeenCalledWith({ top: 400, behavior: 'smooth' });
  view.rerender(viewer(false));
  view.rerender(viewer(true));
  expect(viewport.scrollTo).toHaveBeenCalledOnce();
});

it('does not continually scroll or ignore the reader when a tall caption is already aligned', () => {
  vi.useFakeTimers();
  const view = render(<TranscriptViewer {...options} />);
  const viewport = view.container.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]')!;
  viewport.scrollTo = vi.fn();
  viewport.getBoundingClientRect = () => new DOMRect(0, 0, 500, 300);
  view.container.querySelector('[data-segment-index="2"]')!.getBoundingClientRect = () => new DOMRect(0, 100, 200, 95);
  for (const currentTime of [10, 10.5, 11]) {
    view.rerender(<TranscriptViewer {...options} currentTime={currentTime} />);
    act(() => vi.advanceTimersByTime(500));
  }
  fireEvent.scroll(viewport);
  expect(viewport.scrollTo).not.toHaveBeenCalled();
  expect(screen.getByText('Jump to Current')).toBeTruthy();
});

it.each(["don't", 'don’t', '“know”'])('finds %s whichever quotes the captions use', query => {
  const view = render(<TranscriptViewer {...options} transcript={[{ text: `I don't "know"`, start: 0, duration: 6 }]} />);
  fireEvent.click(view.container.querySelector('.lucide-search')!.closest('button')!);
  fireEvent.change(screen.getByPlaceholderText('Search transcript...'), { target: { value: query } });
  expect(screen.getByText('1/1')).toBeTruthy();
});
