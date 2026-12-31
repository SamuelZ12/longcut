// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useTranscriptExport } from '@/lib/hooks/use-transcript-export';
import { TranscriptExportDialog } from '@/components/transcript-export-dialog';
import { useSubscription } from '@/lib/hooks/use-subscription';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
const { error, warning, getSession } = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), getSession: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error, warning, success: vi.fn() } }));
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth: { getSession } }) }));

const plan = { tier: 'pro', status: 'active', usage: { totalRemaining: 3 } };
const props = { user: { id: 'one' }, onAuthRequired: vi.fn() };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn());
  vi.resetAllMocks();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('limits an unauthorized lookup to a single session retry', async () => {
  vi.mocked(fetch).mockImplementation(async () => new Response(null, { status: 401 }));
  // Cap the mock to make a recursive implementation terminate too.
  let attempts = 0;
  getSession.mockImplementation(async () => ({ data: { session: ++attempts <= 4 ? {} : null } }));
  const { result } = renderHook(() => useSubscription(props));
  await act(async () => { expect(await result.current.fetchSubscriptionStatus()).toBeNull(); });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(getSession).toHaveBeenCalledOnce();
  expect(props.onAuthRequired).toHaveBeenCalledOnce();
  expect(result.current.isCheckingSubscription).toBe(false);
  await act(async () => { await result.current.fetchSubscriptionStatus(); });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('reuses a renewed session and refreshes after one minute or on a forced lookup', async () => {
  vi.mocked(fetch)
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockImplementation(async () => Response.json(plan));
  getSession.mockResolvedValue({ data: { session: {} } });
  const { result } = renderHook(() => useSubscription(props));
  const lookup = (force = false) => act(async () => {
    expect(await result.current.fetchSubscriptionStatus({ force })).toEqual(plan);
  });
  await lookup();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(result.current.subscriptionStatus).toEqual(plan);
  vi.advanceTimersByTime(59999);
  await lookup();
  expect(fetch).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(1);
  await lookup();
  await lookup(true);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(props.onAuthRequired).not.toHaveBeenCalled();
});

it('keeps a failing lookup quiet during cooldown and throttles error messages', async () => {
  vi.mocked(fetch).mockImplementation(async () => Response.json({ error: 'Unavailable' }, { status: 503 }));
  const { result } = renderHook(() => useSubscription(props));
  const lookup = (force = false) => act(async () => {
    expect(await result.current.fetchSubscriptionStatus({ force })).toBeNull();
  });
  await lookup();
  await lookup();
  await lookup(true);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(error).toHaveBeenCalledExactlyOnceWith('Unavailable');
  vi.advanceTimersByTime(60001);
  await lookup();
  expect(error).toHaveBeenCalledTimes(2);
});

it('discards a late plan response after switching accounts', async () => {
  let release!: (response: Response) => void;
  const delayed = new Promise<Response>(resolve => { release = resolve; });
  vi.mocked(fetch).mockReturnValueOnce(delayed);
  const { result, rerender } = renderHook(user => useSubscription({ user }), { initialProps: props.user });
  let lookup!: ReturnType<typeof result.current.fetchSubscriptionStatus>;
  act(() => { lookup = result.current.fetchSubscriptionStatus(); });
  expect(result.current.isCheckingSubscription).toBe(true);
  rerender({ id: 'two' });
  await act(async () => {
    release(Response.json(plan));
    expect(await lookup).toBeNull();
  });
  expect(result.current.subscriptionStatus).toBeNull();
  expect(result.current.isCheckingSubscription).toBe(false);
  const free = { ...plan, tier: 'free', status: null };
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(free));
  await act(async () => { expect(await result.current.fetchSubscriptionStatus()).toEqual(free); });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('refreshes a plan fetched in the background after a minute away', async () => {
  vi.mocked(fetch).mockImplementation(async () => Response.json(plan));
  const { result } = renderHook(() => useSubscription(props));
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  vi.advanceTimersByTime(45000);
  await act(async () => { await result.current.fetchSubscriptionStatus(); });
  vi.advanceTimersByTime(16000);
  visibility.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  await act(async () => { await result.current.fetchSubscriptionStatus(); });
  expect(fetch).toHaveBeenCalledTimes(2);
  visibility.mockRestore();
});

it.each([401, 503])('does not reuse a stale Pro plan after a refresh returns %s', async status => {
  vi.mocked(fetch)
    .mockResolvedValueOnce(Response.json(plan))
    .mockResolvedValueOnce(Response.json({ error: 'Unavailable' }, { status }));
  getSession.mockResolvedValue({ data: { session: null } });
  const { result } = renderHook(() => useSubscription(props));
  await act(async () => { expect(await result.current.fetchSubscriptionStatus()).toEqual(plan); });
  await act(async () => { expect(await result.current.fetchSubscriptionStatus({ force: true })).toBeNull(); });
  await act(async () => { expect(await result.current.fetchSubscriptionStatus()).toBeNull(); });
  expect(result.current.subscriptionStatus).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('prevents an older success from undoing an unsuccessful refresh', async () => {
  let finish!: (value: Response) => void;
  vi.mocked(fetch)
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  const { result } = renderHook(() => useSubscription(props));
  let first!: ReturnType<typeof result.current.fetchSubscriptionStatus>;
  act(() => { first = result.current.fetchSubscriptionStatus(); });
  await act(async () => { expect(await result.current.fetchSubscriptionStatus({ force: true })).toBeNull(); });
  await act(async () => {
    finish(Response.json(plan));
    expect(await first).toBeNull();
  });
  expect(result.current.subscriptionStatus).toBeNull();
});

it('shares a pending plan lookup between readers', async () => {
  vi.mocked(fetch).mockImplementation(async () => Response.json(plan));
  const { result } = renderHook(() => useSubscription(props));
  await act(async () => {
    const results = await Promise.all([result.current.fetchSubscriptionStatus(), result.current.fetchSubscriptionStatus()]);
    expect(results).toEqual([plan, plan]);
  });
  expect(fetch).toHaveBeenCalledOnce();
});

it('keeps a pending lookup when a token refresh replaces the same viewer object', async () => {
  let release!: (response: Response) => void;
  vi.mocked(fetch).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const { result, rerender } = renderHook(user => useSubscription({ user }), { initialProps: props.user });
  let lookup!: ReturnType<typeof result.current.fetchSubscriptionStatus>;
  act(() => { lookup = result.current.fetchSubscriptionStatus(); });
  rerender({ ...props.user });
  await act(async () => {
    release(Response.json(plan));
    expect(await lookup).toEqual(plan);
  });
  expect(result.current.subscriptionStatus).toEqual(plan);
  expect(fetch).toHaveBeenCalledOnce();
});

it('rechecks a cached failure on an explicit export request', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json(plan));
  const { result } = renderHook(() => {
    const account = useSubscription(props);
    return {
      account,
      exporter: useTranscriptExport({
        ...account, ...props, videoId: 'abcdefghijk', videoInfo: null, topics: [],
        transcript: [{ start: 0, duration: 1, text: 'Text' }], translateTranscript: vi.fn(),
      }),
    };
  });
  await act(async () => { expect(await result.current.account.fetchSubscriptionStatus()).toBeNull(); });
  await act(async () => { await result.current.exporter.handleRequestExport(); });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(result.current.exporter.dialog.open).toBe(true);
});

it('owns a single export through access checks and drops it when the video changes', async () => {
  const access = Promise.withResolvers<typeof plan>();
  const translation = Promise.withResolvers<string[]>();
  const translateTranscript = vi.fn(() => translation.promise);
  const fetchSubscriptionStatus = vi.fn().mockReturnValue(access.promise);
  const createObjectURL = vi.fn(() => 'blob:old');
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() });
  const { result, rerender } = renderHook((videoId: string) => useTranscriptExport({
    ...props, videoId, videoInfo: null, topics: [], isCheckingSubscription: false, subscriptionStatus: null,
    transcript: [{ text: 'Text', start: 0, duration: 1 }], translateTranscript, fetchSubscriptionStatus,
  }), { initialProps: 'abcdefghijk' });
  act(() => { result.current.dialog.onExportModeChange('translated'); });
  let done!: Promise<void[]>;
  act(() => { done = Promise.all([result.current.dialog.onConfirm(), result.current.dialog.onConfirm()]); });
  await act(async () => { access.resolve(plan); });
  rerender('abcdefghijl');
  await act(async () => { translation.resolve(['Texto']); await done; });
  expect.soft(createObjectURL).not.toHaveBeenCalled();
  expect.soft(translateTranscript).toHaveBeenCalledOnce();
  expect.soft(fetchSubscriptionStatus).toHaveBeenCalledOnce();
  expect(result.current.dialog.isExporting).toBe(false);
  fetchSubscriptionStatus.mockResolvedValue(null);
  await act(async () => { await result.current.dialog.onConfirm(); });
  expect(result.current.dialog.isExporting).toBe(false);
  expect(result.current.dialog.error).toMatch(/verify your subscription/);
});

it('drops access responses, panels and progress that belong to an old export', async () => {
  const access = Promise.withResolvers<typeof plan>();
  const fetchSubscriptionStatus = vi.fn().mockResolvedValue(plan).mockReturnValueOnce(access.promise);
  const translateTranscript = vi.fn(async (_lang, _info, progress, signal) => {
    progress(1, 3);
    expect(signal.aborted).toBe(false);
    throw new Error('Offline');
  });
  const { result, rerender } = renderHook((id: string) => useTranscriptExport({
    ...props, user: { id }, videoId: 'abcdefghijk', videoInfo: null, topics: [], isCheckingSubscription: false,
    subscriptionStatus: null, transcript: [{ text: 'Text', start: 0, duration: 1 }],
    translateTranscript, fetchSubscriptionStatus,
  }), { initialProps: 'one' });
  let opening!: Promise<void>;
  act(() => { opening = result.current.handleRequestExport(); });
  rerender('two');
  await act(async () => { access.resolve(plan); await opening; });
  expect.soft(result.current.dialog.open).toBe(false);
  await act(async () => { await result.current.handleRequestExport(); });
  act(() => { result.current.dialog.onExportModeChange('translated'); });
  await act(async () => { await result.current.dialog.onConfirm(); });
  expect.soft(result.current.dialog.translationProgress).toBeNull();
  expect.soft(translateTranscript.mock.calls[0][3].aborted).toBe(true);
  rerender('three');
  expect(result.current.dialog.open).toBe(false);
  expect(result.current.dialog.error).toBeNull();
});

it.each([0, 5])('exports for Pro with every video used, without claiming a credit (top-ups: %s)', async topups => {
  const createObjectURL = vi.fn(() => 'blob:file');
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const status = { tier: 'pro', status: 'active', willConsumeTopup: topups > 0, usage: { baseRemaining: 0, totalRemaining: topups } } as any;
  const { result } = renderHook(() => useTranscriptExport({
    ...props, videoId: 'abcdefghijk', videoInfo: null, topics: [], isCheckingSubscription: false, subscriptionStatus: status,
    transcript: [{ text: 'Text', start: 0, duration: 1 }], translateTranscript: vi.fn(), fetchSubscriptionStatus: async () => status,
  }));
  expect(result.current.exportButtonState.tooltip).toBe('Export transcript');
  await act(async () => { await result.current.handleRequestExport(); });
  render(<TranscriptExportDialog {...result.current.dialog} />);
  expect(document.body.textContent).toContain('Export');
  expect(document.body.textContent).not.toMatch(/top-up|export limit/i);
  await act(async () => { await result.current.dialog.onConfirm(); });
  expect(createObjectURL).toHaveBeenCalledOnce();
});

it('says how many exported lines were not translated', async () => {
  const createObjectURL = vi.fn((_file: Blob) => 'blob:file');
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() });
  const translateTranscript = vi.fn(async (_language, _info, progress) => { progress(0, 1); return ['Hola', '[Not translated] Bye']; });
  const { result } = renderHook(() => useTranscriptExport({
    ...props, videoId: 'abcdefghijk', videoInfo: null, topics: [], isCheckingSubscription: false, subscriptionStatus: plan as any,
    transcript: ['Hi', 'Bye'].map((text, start) => ({ text, start, duration: 1 })), translateTranscript, fetchSubscriptionStatus: async () => plan as any,
  }));
  act(() => { result.current.dialog.onExportModeChange('translated'); });
  await act(async () => { await result.current.dialog.onConfirm(); });
  const reader = new FileReader();
  vi.useRealTimers();
  await new Promise(resolve => { reader.onload = resolve; reader.readAsText(createObjectURL.mock.calls[0][0]); });
  expect(reader.result).toContain('[Not translated] Bye');
  expect(warning).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ description: expect.stringContaining('1 of 2 lines') }));
});
