// @vitest-environment jsdom
import { createClient } from '@supabase/supabase-js';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { monthlyUpdate } from '@/lib/email/templates/monthly-update';
import { POST } from '@/app/api/newsletter/unsubscribe/route';
import UnsubscribePage from '@/app/unsubscribe/page';

const id = '11111111-1111-4111-8111-111111111111';
const token = '22222222-2222-4222-8222-222222222222';
const state = vi.hoisted(() => ({ viewer: null as string | null, search: '', client: null as any }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(state.search), useRouter: () => ({ refresh() {} }) }));
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth: {
  signInWithPassword: async () => { state.viewer = '11111111-1111-4111-8111-111111111111'; return { data: {}, error: null }; },
} }) }));
vi.mock('@/lib/supabase/admin', () => ({ createServiceRoleClient: () => state.client }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: {
  getUser: async () => state.viewer
    ? { data: { user: { id: state.viewer } }, error: null }
    : { data: { user: null }, error: { name: 'AuthSessionMissingError' } },
} }) }));

let subscribed: boolean;
beforeEach(() => {
  subscribed = true;
  state.viewer = null;
  state.client = createClient('http://127.0.0.1:39487', 'local-fixture', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const params = new URL(String(input)).searchParams;
      const row: Record<string, string> = { id, unsubscribe_token: token };
      const filters = [...params].filter(([name]) => name in row);
      const found = filters.length > 0 && filters.every(([name, value]) => value === `eq.${row[name]}`);
      if (found) subscribed = JSON.parse(String(init?.body)).newsletter_subscribed;
      return new Response(null, { status: 204, headers: { 'content-range': `*/${found ? 1 : 0}` } });
    } },
  });
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => POST(new Request(`http://localhost${input}`, init)));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function open(link: string) {
  state.search = new URL(link).search;
  render(<UnsubscribePage />);
}

it('unsubscribes from the link in a newsletter without a sign-in, and puts no account ID in it', async () => {
  const { html } = monthlyUpdate({ id, email: 'reader@example.invalid', unsubscribe_token: token } as Parameters<typeof monthlyUpdate>[0]);
  expect(html).not.toContain(id);
  open(/href="([^"]+\/unsubscribe[^"]+)"/.exec(html)![1]);
  expect(await screen.findByText('Unsubscribed Successfully')).toBeTruthy();
  expect(subscribed).toBe(false);
});

it.each([null, '33333333-3333-4333-8333-333333333333'])('an account ID alone unsubscribes nobody (viewer %s)', async viewer => {
  state.viewer = viewer;
  open(`https://longcut.ai/unsubscribe?uid=${id}`);
  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy();
  expect(subscribed).toBe(true);
});

it('an older link still works for the signed-in account that received it', async () => {
  state.viewer = id;
  open(`https://longcut.ai/unsubscribe?uid=${id}`);
  expect(await screen.findByText('Unsubscribed Successfully')).toBeTruthy();
  expect(subscribed).toBe(false);
});

it('an older link unsubscribes as soon as its account signs in', async () => {
  open(`https://longcut.ai/unsubscribe?uid=${id}`);
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'reader@example.invalid' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
  expect(await screen.findByText('Unsubscribed Successfully')).toBeTruthy();
  expect(subscribed).toBe(false);
});

it.each([id, 'not-a-token'])('does not claim success for an unknown token %s', async unknown => {
  open(`https://longcut.ai/unsubscribe?token=${unknown}`);
  expect(await screen.findByText('Something went wrong')).toBeTruthy();
  expect(subscribed).toBe(true);
});
