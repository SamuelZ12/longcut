// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ThemeSelector } from '@/components/theme-selector';

afterEach(cleanup);

it('ignores late labels and theme names from the previous language', async () => {
  const late: Array<() => void> = [];
  const props = { themes: ['Origin', 'Next'], selectedTheme: null, onSelect: () => {} };
  const fr = (text: string) => new Promise<string>(resolve => late.push(() => resolve('fr ' + text)));
  const es = async (text: string) => 'es ' + text;
  const view = render(<ThemeSelector {...props} selectedLanguage="fr" onRequestTranslation={fr} />);
  expect(screen.getAllByText('Translating...')).toHaveLength(2);
  view.rerender(<ThemeSelector {...props} selectedLanguage="es" onRequestTranslation={es} />);
  await screen.findByText('es Your Topic');
  await act(async () => { late.forEach(resolve => resolve()); });
  expect(screen.queryAllByText(/^fr /)).toHaveLength(0);
  expect(screen.getAllByText(/^es /)).toHaveLength(4);
});

it('keeps translated choices available while adding another theme', async () => {
  const requests: string[] = [];
  const translate = async (text: string) => {
    requests.push(text);
    return 'fr ' + text;
  };
  render(<ThemeSelector themes={['Origin', 'Next']} selectedTheme={null} onSelect={() => {}}
    selectedLanguage="fr" onRequestTranslation={translate} />);
  await screen.findByText('fr Your Topic');
  fireEvent.click(screen.getByText('fr Your Topic'));
  const input = screen.getByPlaceholderText('Input your topics');
  fireEvent.change(input, { target: { value: 'Later' } });
  fireEvent.submit(input.closest('form')!);
  const pending = screen.getAllByText('Translating...').length;
  await screen.findByText('fr Later');
  expect(pending).toBe(1);
  expect(requests).toEqual(['Your Topic', 'Overall highlights', 'Origin', 'Next', 'Later']);
  expect(screen.getByText('fr Next')).toBeTruthy();
});

it('remeasures translated themes and preserves the editor while choosing a valid topic', () => {
  let measure: (() => void) | undefined;
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { measure = callback; }
    observe = vi.fn();
    disconnect = disconnect;
  });
  try {
    const view = render(<ThemeSelector themes={['Origin']} selectedTheme={null}
      onSelect={() => {}} error="Previous failure" />);
    const trigger = screen.getByText('Your Topic');
    const row = screen.getByText('Origin').parentElement!;
    Object.defineProperty(row, 'scrollWidth', { value: 900 });
    act(() => { measure?.(); });
    expect.soft(screen.queryByRole('button', { name: 'Scroll right' })).toBeTruthy();
    fireEvent.click(trigger);
    expect.soft(trigger.tabIndex).toBe(-1);
    const input = screen.getByPlaceholderText('Input your topics');
    fireEvent.change(input, { target: { value: 'x'.repeat(61) } });
    fireEvent.submit(input.closest('form')!);
    expect.soft(screen.queryByText(/Keep themes under/)).toBeTruthy();
    expect.soft(screen.queryByRole('button', { name: 'Apply theme' })).toBeTruthy();
    view.unmount();
    expect(disconnect).toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
