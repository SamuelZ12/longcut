// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RightColumnTabs } from '@/components/right-column-tabs';

const paidFetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => Response.json({ content: 'Answer from chat' }));
const props = {
  videoId: 'abcdefghijk', transcript: [{ text: 'These words', start: 20, duration: 4 }],
  selectedTopic: null, topics: [], onTimestampClick: vi.fn(),
  onTakeNoteFromSelection: vi.fn(), onSaveEditingNote: vi.fn(), onDeleteNote: vi.fn(),
  paidFetch, showChatTab: true, paidWorkUnavailable: false,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ remaining: 1 })));
  Element.prototype.scrollTo = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { window.getSelection()?.removeAllRanges(); vi.useRealTimers(); cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

async function select(action: string) {
  const range = document.createRange();
  range.selectNodeContents(screen.getByText('These words'));
  range.getBoundingClientRect = () => new DOMRect(50, 50, 90, 20);
  window.getSelection()!.addRange(range);
  fireEvent.mouseUp(document);
  await act(async () => { vi.advanceTimersToNextFrame(); });
  const button = screen.getByRole('button', { name: action });
  await act(async () => { fireEvent.click(button); });
}

it('opens chat and sends only the selected text once', async () => {
  render(<RightColumnTabs {...props} />);
  await select('Explain');
  expect(paidFetch).toHaveBeenCalledOnce();
  const [url, init] = paidFetch.mock.calls[0];
  expect(url).toBe('/api/chat');
  expect(JSON.parse(String(init?.body)).message).toBe('Explain "These words"');
  expect(screen.getByText('Answer from chat').closest('.hidden')).toBeNull();
});

it('does not start an invisible paid chat before the tab is available', async () => {
  render(<RightColumnTabs {...props} showChatTab={false} />);
  await select('Explain');
  expect(paidFetch).not.toHaveBeenCalled();
  expect(screen.getByText('These words').closest('.hidden')).toBeNull();
});

it('cancels selection work queued for an unmounted workspace', () => {
  const view = render(<RightColumnTabs {...props} />);
  const selection = vi.spyOn(window, 'getSelection');
  fireEvent.mouseUp(document);
  view.unmount();
  selection.mockClear();
  vi.advanceTimersToNextFrame();
  expect(selection).not.toHaveBeenCalled();
  selection.mockRestore();
});
