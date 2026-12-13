// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useModePreference } from '@/lib/hooks/use-mode-preference';

const state = vi.hoisted(() => ({ user: { id: 'first' }, load: vi.fn(), write: vi.fn() }));
vi.mock('@/contexts/auth-context', () => ({ useAuth: () => state }));
vi.hoisted(() => vi.stubEnv('NEXT_PUBLIC_AI_PROVIDER', 'gemini'));
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({ from: () => ({
    select: () => ({ eq: () => ({ single: state.load }) }),
    update: (value: unknown) => ({ eq: () => state.write(value) }),
  }) }),
}));

function pendingProfile() {
  let finish!: (mode: string) => void;
  state.load.mockReturnValueOnce(new Promise(resolve => {
    finish = mode => resolve({ data: { topic_generation_mode: mode } });
  }));
  return (mode: string) => act(async () => finish(mode));
}

beforeEach(() => {
  state.user = { id: 'first' };
  vi.resetAllMocks();
  state.write.mockResolvedValue({ error: null });
});
afterEach(() => { cleanup(); localStorage.clear(); });

it('keeps a new selection when an older profile read finishes', async () => {
  const finish = pendingProfile();
  const { result } = renderHook(useModePreference);
  await act(async () => result.current.setMode('smart'));
  await finish('fast');
  expect(result.current.mode).toBe('smart');
  expect(result.current.isLoading).toBe(false);
  expect(state.write).toHaveBeenCalledWith(expect.objectContaining({ topic_generation_mode: 'smart' }));
});

it('discards the previous account’s read when the viewer changes accounts', async () => {
  const first = pendingProfile();
  const second = pendingProfile();
  const { result, rerender } = renderHook(useModePreference);
  state.user = { id: 'second' };
  rerender();
  await second('smart');
  await first('fast');
  expect(result.current.mode).toBe('smart');
});

it('writes consecutive selections in order even if the first save is slow', async () => {
  state.load.mockResolvedValue({ data: null });
  let saved!: () => void;
  state.write.mockReturnValueOnce(new Promise(resolve => { saved = () => resolve({ error: null }); }));
  const { result } = renderHook(useModePreference);
  await act(async () => { void result.current.setMode('smart'); });
  await act(async () => { void result.current.setMode('fast'); });
  expect(localStorage.getItem('tldw-mode-preference')).toBe('fast');
  expect(state.write).toHaveBeenCalledTimes(1);
  await act(async () => saved());
  expect(state.write).toHaveBeenLastCalledWith(expect.objectContaining({ topic_generation_mode: 'fast' }));
  expect(localStorage.getItem('tldw-mode-preference')).toBe('fast');
  expect(result.current.mode).toBe('fast');
});

it('uses the browser setting when a profile read resolves with an error', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    localStorage.setItem('tldw-mode-preference', 'smart');
    state.load.mockResolvedValue({ data: null, error: { code: '57014' } });
    const { result } = renderHook(useModePreference);
    await act(async () => {});
    expect(result.current.mode).toBe('smart');
    expect(log).toHaveBeenCalledOnce();
  } finally {
    log.mockRestore();
  }
});

it('refreshing the same account cannot replace a newer preference with the unsaved value', async () => {
  state.load.mockResolvedValue({ data: { topic_generation_mode: 'fast' } });
  const write = Promise.withResolvers<{ error: null }>();
  state.write.mockReturnValue(write.promise);
  const { result, rerender } = renderHook(useModePreference);
  await act(async () => {});
  await act(async () => { void result.current.setMode('smart'); });
  state.user = { id: 'first' };
  await act(async () => rerender());
  await act(async () => write.resolve({ error: null }));
  expect(state.load).toHaveBeenCalledTimes(1);
  expect(result.current.mode).toBe('smart');
});
