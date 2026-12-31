// @vitest-environment jsdom
import { act } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import Home from '@/app/page';
import { UrlInput } from '@/components/url-input';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  // Static pages cannot read the query, so Next leaves that boundary to the browser.
  useSearchParams: () => { throw new Error('No query on a static page'); },
}));
vi.mock('@/contexts/auth-context', () => ({ useAuth: () => ({ user: null, loading: true }) }));

afterEach(() => { document.body.innerHTML = ''; });

it('sends the homepage content before any JavaScript runs', () => {
  const html = renderToString(<Home />);
  expect(html).toContain('The best way to learn from long videos.');
  expect(html).toContain('aria-label="YouTube URL"');
});

it('accepts a link pasted before the page became interactive', async () => {
  const submit = vi.fn();
  const form = <UrlInput onSubmit={submit} mode="smart" onModeChange={() => {}} />;
  const container = document.body.appendChild(document.createElement('div'));
  container.innerHTML = renderToString(form);
  container.querySelector('input')!.value = 'https://youtu.be/abcdefghijk';
  const root = await act(async () => hydrateRoot(container, form));
  await act(async () => container.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
  expect(submit).toHaveBeenCalledWith('https://youtu.be/abcdefghijk', 'abcdefghijk');
  await act(async () => root.unmount());
});
