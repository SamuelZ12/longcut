// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const state = vi.hoisted(() => ({
  loadingUser: false, mode: 'fast', realTabs: false, fetchNotes: vi.fn(async () => [] as unknown[]), saveNote: vi.fn(), deleteNote: vi.fn(),
  videoId: 'abcdefghijk', seek: vi.fn(), reportError: vi.fn(),
  cacheStatus: 503, limitStatus: 200, paidStatus: 200, cache: null as any,
  failNetwork: false, requests: [] as string[], paid: vi.fn(),
  saveFails: false, transcriptError: null as any,
  persist: null as null | ((options?: RequestInit, url?: string, body?: any) => Promise<Response>),
  search: new URLSearchParams(), user: null as null | { id: string },
}));
vi.mock('sonner', () => ({ toast: { error: state.reportError, success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() } }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ videoId: state.videoId }), useSearchParams: () => state.search,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/contexts/auth-context', () => ({ useAuth: () => ({ user: state.user, loading: state.loadingUser }) }));
vi.mock('@/lib/hooks/use-mode-preference', () => ({ useModePreference: () => ({ mode: state.mode, isLoading: false }) }));
vi.mock('@/lib/hooks/use-translation', () => ({ useTranslation: () => ({ translationCache: new Map(), handleLanguageChange: () => {} }) }));
vi.mock('@/lib/hooks/use-subscription', () => ({ useSubscription: () => ({ fetchSubscriptionStatus: async () => null }) }));
vi.mock('@/lib/hooks/use-transcript-export', () => ({ useTranscriptExport: () => ({}) }));
vi.mock('@/lib/notes-client', () => ({ fetchNotes: state.fetchNotes, saveNote: state.saveNote, deleteNote: state.deleteNote, NoteError: Error }));
vi.mock('@/lib/csrf-client', () => ({ csrfFetch: { post: async (url: string, body: unknown, options?: RequestInit) => {
  if (url === '/api/link-video') return fetch(url, { ...options, method: 'POST', body: JSON.stringify(body) });
  if (url === '/api/analysis-intents') return fetch(url, { ...options, method: 'POST' });
  if (state.persist) return state.persist(options, url, body);
  if (state.saveFails) throw new Error('connection refused');
  return Response.json({});
} } }));
vi.mock('@/components/right-column-tabs', async original => {
  const { RightColumnTabs } = await original<typeof import('@/components/right-column-tabs')>();
  return { RightColumnTabs: (props: React.ComponentProps<typeof RightColumnTabs>) => state.realTabs
    ? <RightColumnTabs {...props} />
    : <div>
      Transcript workspace
      <button onClick={() => props.onLanguageChange?.('en')}>English track</button>
      <button onClick={() => props.onLanguageChange?.('fr')}>French track</button>
      <output data-testid="questions">{props.cachedSuggestedQuestions?.join('|')}</output>
      <button onClick={() => props.onTimestampClick(5)}>Seek</button>
      <span data-testid="cached-language">{props.videoInfo?.language ?? 'unknown'}</span>
      <span data-testid="cached-languages">{(props.availableLanguages ?? []).join(',')}</span>
    </div> };
});
vi.mock('@/components/youtube-player', async () => {
  const { useImperativeHandle } = await import('react');
  return {
    YouTubePlayer: ({ ref, videoId, playbackCommand }: any) => {
      useImperativeHandle(ref, () => ({ seekTo: state.seek }));
      return <output data-testid="player" data-video={videoId}>{playbackCommand?.type}</output>;
    },
  };
});
vi.mock('@/components/highlights-panel', () => ({
  HighlightsPanel: ({ onGenerateHighlights, isGeneratingHighlights, topics, selectedTopic, isLoadingThemeTopics, highlightGenerationError, canGenerateHighlights }: any) => <>
    <button disabled={isGeneratingHighlights} onClick={onGenerateHighlights}>Generate highlights</button>
    <output data-testid="can-generate">{String(canGenerateHighlights)}</output>
    <output data-testid="highlight-error">{highlightGenerationError}</output>
    <output data-testid="reels" data-loading={isLoadingThemeTopics}>{topics.map((topic: { title: string }) => topic.title).join(',')}</output>
    <output data-testid="selected">{selectedTopic?.title}</output>
  </>,
}));
vi.mock('@/components/theme-selector', () => ({ ThemeSelector: ({ onSelect }: any) => <>
  <button onClick={() => onSelect('First theme')}>First theme</button>
  <button onClick={() => onSelect('Second theme')}>Second theme</button>
</> }));
vi.mock('@/components/loading-context', () => ({ LoadingContext: () => null }));
vi.mock('@/components/loading-tips', () => ({ LoadingTips: () => null }));
vi.mock('@/components/video-skeleton', () => ({ VideoSkeleton: () => null }));
vi.mock('@/components/auth-modal', () => ({ AuthModal: ({ open, trigger }: {open: boolean; trigger: string}) => open && <output>{trigger}</output> }));
vi.mock('@/components/transcript-export-dialog', () => ({ TranscriptExportDialog: () => null }));
vi.mock('@/components/transcript-export-upsell', () => ({ TranscriptExportUpsell: () => null }));

import AnalyzePage from '@/app/analyze/[videoId]/page';

const transcript = [{ text: 'First sentence.', start: 0, duration: 5 }, { text: 'Second sentence.', start: 5, duration: 5 }];
const cached = (summary: string | null = 'Existing summary') => ({
  status: 'found', cached: true, transcript, topics: [], summary,
  videoInfo: { title: 'Test video', duration: 10 },
});
beforeEach(() => {
  Object.assign(state, { loadingUser: false, mode: 'fast', realTabs: false, videoId: 'abcdefghijk', cacheStatus: 503, limitStatus: 200, paidStatus: 200,
    cache: null, failNetwork: false, saveFails: false, persist: null, transcriptError: null, requests: [], search: new URLSearchParams(), user: null });
  vi.clearAllMocks();
  sessionStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    state.requests.push(url);
    if (url === '/api/check-video-cache') {
      if (state.failNetwork) throw new Error('connection refused');
      return Response.json(state.cache ?? { status: 'absent', cached: false }, { status: state.cacheStatus });
    }
    if (url === '/api/check-limit') return Response.json({ canGenerate: true }, { status: state.limitStatus });
    if (url === '/api/video-info') return Response.json({ title: 'Test video', duration: 10 });
    if (url === '/api/analysis-intents') return Response.json({ flowId: '00000000-0000-4000-8000-000000000001' });
    state.paid(url);
    if (url === '/api/chat') return Response.json({
      content: 'Quoted [1] then another moment [00:09].',
      citations: [{
        number: 1, text: transcript[0].text, start: 0, end: 5, startSegmentIdx: 0, endSegmentIdx: 0,
        startCharOffset: 0, endCharOffset: transcript[0].text.length,
      }],
    });
    if (url === '/api/transcript' && state.transcriptError) return Response.json(state.transcriptError.body, { status: state.transcriptError.status });
    return Response.json({ transcript, topics: [], summaryContent: 'Summary', receipt: 'receipt', preview: 'Preview' }, { status: url === '/api/suggested-questions' ? 200 : state.paidStatus });
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([402, 403, 500, 503])('cache HTTP %s stops automatic generation; retry is explicit', async status => {
  state.cacheStatus = status;
  const view = render(<AnalyzePage />);
  await screen.findByRole('heading', { name: 'Service temporarily unavailable' });
  expect(state.paid).not.toHaveBeenCalled();
  const cacheCalls = state.requests.filter(url => url === '/api/check-video-cache').length;
  view.rerender(<AnalyzePage />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(state.requests.filter(url => url === '/api/check-video-cache')).toHaveLength(cacheCalls);
  expect(state.paid).not.toHaveBeenCalled();
  state.cacheStatus = 200;
  state.cache = cached();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('Transcript workspace');
  expect(state.paid).not.toHaveBeenCalled();
});

it('network cache failure shows recoverable service state', async () => {
  state.failNetwork = true;
  render(<AnalyzePage />);
  await screen.findByRole('heading', { name: 'Service temporarily unavailable' });
  expect(state.paid).not.toHaveBeenCalled();
});

it.each([false, true])('required preflight failure stops missing content (cached=%s)', async isCached => {
  state.cacheStatus = 200;
  state.cache = isCached ? cached(null) : null;
  state.limitStatus = 503;
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: isCached ? 'Generate missing summary' : 'Analyze video' }));
  await screen.findByRole('heading', { name: 'Service temporarily unavailable' });
  expect(state.paid).not.toHaveBeenCalled();
  expect(Boolean(screen.queryByText('Transcript workspace'))).toBe(isCached);
});

it('real miss stays passive; deliberate action reaches transcript and AI', async () => {
  state.cacheStatus = 200;
  render(<AnalyzePage />);
  const start = await screen.findByRole('button', { name: 'Analyze video' });
  expect(state.paid).not.toHaveBeenCalled();
  fireEvent.click(start);
  await waitFor(() => expect(state.paid).toHaveBeenCalledWith('/api/generate-summary'));
  expect(state.paid).not.toHaveBeenCalledWith('/api/quick-preview');
  expect(state.paid).toHaveBeenCalledWith('/api/transcript');
});

it('a summary made before highlights is saved once highlights create the row', async () => {
  state.cacheStatus = 200;
  const saved: any[] = [];
  state.persist = async (_options, url, body) => {
    const rowExists = state.requests.includes('/api/video-analysis');
    if (url === '/api/update-video-analysis' && rowExists) saved.push(body);
    return Response.json({}, { status: rowExists ? 200 : 403 });
  };
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Analyze video' }));
  await waitFor(() => expect(state.paid).toHaveBeenCalledWith('/api/generate-summary'));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(saved).toEqual([]);
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  await waitFor(() => expect(saved).toHaveLength(1));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(saved).toEqual([{ videoId: state.videoId, summary: 'Summary', receipt: 'receipt' }]);
});

it('cached missing summary stays public and passive until explicitly requested', async () => {
  state.cacheStatus = 200; state.cache = cached(null);
  render(<AnalyzePage />);
  await screen.findByText('Transcript workspace');
  const start = await screen.findByRole('button', { name: 'Generate missing summary' });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(state.paid).not.toHaveBeenCalled();
  fireEvent.click(start);
  await waitFor(() => expect(state.paid.mock.calls).toEqual([['/api/generate-summary']]));
});

it.each([false, true])('cached visits and reloads reuse language metadata with no transcript request (legacy=%s)', async legacy => {
  state.cacheStatus = 200;
  state.cache = cached();
  if (!legacy) Object.assign(state.cache.videoInfo, { language: 'es', availableLanguages: ['es', 'en'] });
  for (let visit = 0; visit < 2; visit++) {
    const view = render(<AnalyzePage />);
    await screen.findByText('Transcript workspace');
    expect(screen.getByTestId('cached-language').textContent).toBe(legacy ? 'unknown' : 'es');
    expect(screen.getByTestId('cached-languages').textContent).toBe(legacy ? '' : 'es,en');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(state.requests).not.toContain('/api/transcript');
    expect(state.paid).not.toHaveBeenCalled();
    view.unmount();
  }
});

it.each([true, false])('survives a Strict Mode remount with one lookup and no duplicated work (cached=%s)', async hit => {
  state.cacheStatus = 200;
  if (hit) {
    state.search.set('cached', 'true');
    state.cache = cached();
  } else {
    sessionStorage.setItem('analysis-intent:abcdefghijk', '00000000-0000-4000-8000-000000000001');
  }
  render(<StrictMode><AnalyzePage /></StrictMode>);
  await screen.findByText('Transcript workspace');
  expect(state.requests.filter(url => url === '/api/check-video-cache')).toHaveLength(1);
  expect(state.requests).not.toContain('/api/analysis-intents');
  expect(state.requests.filter(url => url === '/api/transcript')).toHaveLength(hit ? 0 : 1);
  if (hit) expect(state.paid).not.toHaveBeenCalled();
  else await waitFor(() => expect(state.requests.filter(url => url === '/api/generate-summary')).toHaveLength(1));
});

it('one-shot server intent from explicit URL submission continues without a second click', async () => {
  state.cacheStatus = 200;
  sessionStorage.setItem('analysis-intent:abcdefghijk', '00000000-0000-4000-8000-000000000001');
  render(<AnalyzePage />);
  await waitFor(() => expect(state.paid).toHaveBeenCalledWith('/api/generate-summary'));
  expect(state.requests).not.toContain('/api/analysis-intents');
  expect(sessionStorage.getItem('analysis-intent:abcdefghijk')).toBeNull();
});

it('forced regeneration still requires preflight', async () => {
  state.search = new URLSearchParams('regen=1');
  state.limitStatus = 503;
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Analyze video' }));
  await screen.findByRole('heading', { name: 'Service temporarily unavailable' });
  expect(state.paid).not.toHaveBeenCalled();
});

it('explicit highlight generation can proceed from a healthy cache hit', async () => {
  state.cacheStatus = 200;
  state.cache = cached();
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  // Cached topic list is empty, so this goes through the real generation path.
  await waitFor(() => expect(state.paid).toHaveBeenCalledWith('/api/video-analysis'));
});

it('revealing existing cached highlights never generates missing questions', async () => {
  state.cacheStatus = 200;
  state.cache = { ...cached(), topics: [{ id: 'cached', title: 'Cached topic', segments: [], duration: 0 }] };
  render(<AnalyzePage />);
  const reveal = await screen.findByRole('button', { name: 'Generate highlights' });
  expect(screen.getByTestId('reels').textContent).toBe('');
  fireEvent.click(reveal);
  expect(screen.getByTestId('reels').textContent).toBe('Cached topic');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(state.paid).not.toHaveBeenCalled();
  expect(state.requests).not.toContain('/api/analysis-intents');
});

it.each([true, false])('a failed background summary leaves the transcript usable (cached=%s)', async isCached => {
  state.cacheStatus = 200;
  state.cache = isCached ? cached(null) : null;
  state.paidStatus = 200;
  const fetchNormally = global.fetch;
  let failed = false;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input !== '/api/generate-summary') return fetchNormally(input, init);
    failed = true;
    return Response.json({ error: 'Could not generate summary' }, { status: 500 });
  }));
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: isCached ? 'Generate missing summary' : 'Analyze video' }));
  await waitFor(() => expect(failed).toBe(true));
  expect(screen.getByText('Transcript workspace')).toBeTruthy();
  expect(screen.queryByText('Could not generate summary')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Generate highlights' }).hasAttribute('disabled')).toBe(false);
});

it('matches the visible workspace height, with a 420px minimum', async () => {
  state.cacheStatus = 200;
  state.cache = cached();
  render(<AnalyzePage />);
  await screen.findByText('Transcript workspace');
  const video = document.getElementById('video-container')!;
  const sidebar = document.getElementById('right-column-container')!;
  expect(sidebar.style.minHeight).toBe('420px');
  for (const height of [720, 100]) {
    Object.defineProperty(video, 'offsetHeight', { value: height, configurable: true });
    fireEvent.resize(window);
    await waitFor(() => expect(sidebar.style.height).toBe(Math.max(420, height) + 'px'));
    expect(sidebar.style.maxHeight).toBe(sidebar.style.height);
  }
});

it('seeks immediately when possible, queues otherwise, and remounts the player for a new video', async () => {
  state.cacheStatus = 200;
  state.cache = cached();
  const view = render(<AnalyzePage />);
  const player = await screen.findByTestId('player');
  document.getElementById('video-container')!.scrollIntoView = vi.fn();
  state.seek.mockReturnValueOnce(true).mockReturnValueOnce(false);
  const button = screen.getByRole('button', { name: 'Seek' });
  fireEvent.click(button);
  expect(state.seek).toHaveBeenCalledWith(5);
  expect(player.textContent).toBe('');
  fireEvent.click(button);
  expect(player.textContent).toBe('SEEK');
  state.seek.mockReturnValueOnce(true);
  fireEvent.click(button);
  expect(player.textContent).toBe('');
  state.videoId = 'mnopqrstuvw';
  view.rerender(<AnalyzePage />);
  await waitFor(() => expect(screen.getByTestId('player').dataset.video).toBe(state.videoId));
  expect(screen.getByTestId('player')).not.toBe(player);
});

it('a late theme reply is cached without overwriting the active theme or issuing a second request', async () => {
  state.cacheStatus = 200;
  const topics = (title: string) => [{ id: title, title, segments: [], duration: 0 }];
  state.cache = { ...cached(), topics: topics('Base'), themes: ['First theme', 'Second theme'] };
  const fetchNormally = global.fetch;
  const pending = new Map<string, (res: Response) => void>();
  const requests: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input !== '/api/video-analysis') return fetchNormally(input, init);
    const { theme } = JSON.parse(String(init?.body));
    requests.push(theme);
    return new Promise<Response>(resolve => pending.set(theme, resolve));
  }));
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  const pick = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  pick('First theme');
  pick('Second theme');
  pick('First theme');
  await act(async () => pending.get('First theme')!(Response.json({ topics: topics('One') })));
  await act(async () => pending.get('Second theme')!(Response.json({ topics: topics('Two') })));
  expect(screen.getByTestId('reels').textContent).toBe('One');
  expect(screen.getByTestId('selected').textContent).toBe('One');
  pick('Second theme');
  expect(screen.getByTestId('reels').textContent).toBe('Two');
  pick('Second theme');
  expect(screen.getByTestId('reels').textContent).toBe('Base');
  expect(requests).toEqual(['First theme', 'Second theme']);
});

it('missing-summary intent does not leak into successive explicit cached theme requests', async () => {
  state.cacheStatus = 200;
  state.cache = { ...cached(null), topics: [{ id: 'cached', title: 'Cached topic', segments: [], duration: 0 }], themes: ['First theme', 'Second theme'] };
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generate missing summary' }));
  await waitFor(() => expect(state.paid).toHaveBeenCalledWith('/api/generate-summary'));
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  for (const theme of ['First theme', 'Second theme']) {
    fireEvent.click(await screen.findByRole('button', { name: theme }));
    await waitFor(() => {
      const request = vi.mocked(fetch).mock.calls.find(([url, options]) => url === '/api/video-analysis' && JSON.parse(String(options?.body)).theme === theme);
      expect(request).toBeTruthy();
      expect(new Headers(request?.[1]?.headers).has('x-analysis-flow')).toBe(false);
      expect(new Headers(request?.[1]?.headers).has('x-analysis-video')).toBe(false);
    });
  }
  expect(state.paid.mock.calls.filter(([url]) => url === '/api/video-analysis')).toHaveLength(2);
});

it('unmount during highlight admission cancels intent and prevents downstream paid calls', async () => {
  state.cacheStatus = 200; state.cache = cached();
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  let finishAdmission!: (response: Response) => void;
  let admissionSignal: AbortSignal | null | undefined;
  vi.mocked(fetch).mockImplementation((input, options) => {
    if (String(input) === '/api/analysis-intents') {
      admissionSignal = options?.signal;
      // Deliberately emulate a response that wins the abort race.
      return new Promise(resolve => { finishAdmission = resolve; });
    }
    return originalFetch(input, options);
  });
  const view = render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  await waitFor(() => expect(finishAdmission).toBeTypeOf('function'));
  view.unmount();
  await act(async () => { finishAdmission(Response.json({ flowId: '00000000-0000-4000-8000-000000000001' })); });
  expect(state.paid).not.toHaveBeenCalled();
  expect(admissionSignal?.aborted).toBe(true);
});

it('pending optional questions do not block highlights; unmount cancels questions and prevents persistence', async () => {
  state.cacheStatus = 200; state.cache = cached();
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  let signal: AbortSignal | null | undefined;
  vi.mocked(fetch).mockImplementation((input, options) => {
    if (String(input) === '/api/suggested-questions') {
      signal = options?.signal;
      return new Promise(resolve => { finish = resolve; });
    }
    return originalFetch(input, options);
  });
  const view = render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  await waitFor(() => expect(state.paid).toHaveBeenCalledWith('/api/video-analysis'));
  view.unmount();
  await act(async () => { finish(Response.json({ questions: [] })); });
  expect(state.paid.mock.calls.filter(([url]) => url === '/api/video-analysis')).toHaveLength(1);
  expect(signal?.aborted).toBe(true);
});

it('first delayed deliberate highlight click renews server-rejected stale intent once', async () => {
  state.cacheStatus = 200;
  sessionStorage.setItem('analysis-intent:abcdefghijk', 'expired-flow');
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  const highlights: string[] = [];
  vi.mocked(fetch).mockImplementation((input, options) => {
    if (String(input) === '/api/video-analysis') {
      const flow = new Headers(options?.headers).get('x-analysis-flow')!;
      highlights.push(flow);
      if (flow === 'expired-flow') return Promise.resolve(Response.json({ code: 'ANALYSIS_INTENT_REQUIRED' }, { status: 409 }));
    }
    return originalFetch(input, options);
  });
  render(<AnalyzePage />);
  await waitFor(() => expect(state.paid).toHaveBeenCalledWith('/api/generate-summary'));
  expect(state.requests).not.toContain('/api/analysis-intents');
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  await waitFor(() => expect(highlights).toEqual(['expired-flow', '00000000-0000-4000-8000-000000000001']));
  expect(state.requests.filter(url => url === '/api/analysis-intents')).toHaveLength(1);
});

it('slow AI generation is awaited past 60 seconds', async () => {
  vi.useFakeTimers(); state.cacheStatus = 200; state.cache = cached(null);
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  const signals: Record<string, AbortSignal> = {};
  vi.mocked(fetch).mockImplementation((input, options) => {
    const url = String(input);
    if (url === '/api/video-analysis' || url === '/api/generate-summary') {
      state.paid(url); signals[url] = options!.signal!; return new Promise(() => {});
    }
    return originalFetch(input, options);
  });
  render(<AnalyzePage />); await act(async () => {});
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate missing summary' })); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate highlights' })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(150000); });
  expect(signals['/api/generate-summary'].aborted).toBe(false);
  expect(signals['/api/video-analysis'].aborted).toBe(false);
});

it('optional questions deadline remains independent after primary highlights complete', async () => {
  vi.useFakeTimers(); state.cacheStatus = 200; state.cache = cached();
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  let questionSignal!: AbortSignal;
  vi.mocked(fetch).mockImplementation((input, options) => {
    if (String(input) === '/api/suggested-questions') {
      questionSignal = options!.signal!; return new Promise(() => {});
    }
    return originalFetch(input, options);
  });
  render(<AnalyzePage />); await act(async () => {});
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate highlights' })); });
  expect(state.paid).toHaveBeenCalledWith('/api/video-analysis');
  expect((screen.getByRole('button', { name: 'Generate highlights' }) as HTMLButtonElement).disabled).toBe(false);
  expect(questionSignal.aborted).toBe(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(questionSignal.aborted).toBe(true);
  expect(screen.queryByRole('heading', { name: 'Service temporarily unavailable' })).toBeNull();
});

it.each([429, 503])('deliberate highlight denial %s never renews intent or retries paid work', async status => {
  state.cacheStatus = 200; state.cache = cached(); state.paidStatus = status;
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  await waitFor(() => expect(state.paid).toHaveBeenCalledWith('/api/video-analysis'));
  await act(async () => {});
  expect(state.requests.filter(url => url === '/api/analysis-intents')).toHaveLength(1);
  expect(state.paid.mock.calls.filter(([url]) => url === '/api/video-analysis')).toHaveLength(1);
});

it('expired capability renewal is bounded to one attempt within the deliberate action', async () => {
  state.cacheStatus = 200;
  sessionStorage.setItem('analysis-intent:abcdefghijk', 'expired-flow');
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  const denied = vi.fn();
  vi.mocked(fetch).mockImplementation((input, options) => {
    if (String(input) === '/api/video-analysis') {
      denied(); return Promise.resolve(Response.json({ code: 'ANALYSIS_INTENT_REQUIRED', error: 'Intent expired' }, { status: 409 }));
    }
    return originalFetch(input, options);
  });
  render(<AnalyzePage />);
  await waitFor(() => expect(state.paid).toHaveBeenCalledWith('/api/generate-summary'));
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  await waitFor(() => expect(denied).toHaveBeenCalledTimes(2));
  await act(async () => {});
  expect(state.requests.filter(url => url === '/api/analysis-intents')).toHaveLength(1);
  expect((screen.getByRole('button', { name: 'Generate highlights' }) as HTMLButtonElement).disabled).toBe(false);
});

it.each([false, true])('unmount during initial admission prevents missing-content dispatch (cached=%s)', async isCached => {
  state.cacheStatus = 200; state.cache = isCached ? cached(null) : null;
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  let signal: AbortSignal | null | undefined;
  vi.mocked(fetch).mockImplementation((input, options) => {
    if (String(input) === '/api/analysis-intents') {
      signal = options?.signal;
      return new Promise(resolve => { finish = resolve; });
    }
    return originalFetch(input, options);
  });
  const view = render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: isCached ? 'Generate missing summary' : 'Analyze video' }));
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  view.unmount();
  await act(async () => { finish(Response.json({ flowId: 'flow' })); });
  expect(state.paid).not.toHaveBeenCalled();
  expect(signal?.aborted).toBe(true);
});

it.each(['timeout', 'unmount'])('late acquisition response after %s cannot start preview or summary', async cancellation => {
  vi.useFakeTimers();
  state.cacheStatus = 200;
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  let acquisitionSignal: AbortSignal | null | undefined;
  vi.mocked(fetch).mockImplementation((input, options) => {
    if (String(input) === '/api/transcript') {
      acquisitionSignal = options?.signal;
      return new Promise(resolve => { finish = resolve; });
    }
    return originalFetch(input, options);
  });
  const view = render(<AnalyzePage />);
  await act(async () => {});
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Analyze video' })); });
  expect(finish).toBeTypeOf('function');
  if (cancellation === 'timeout') await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  else view.unmount();
  await act(async () => { finish(Response.json({ transcript })); });
  expect(state.paid).not.toHaveBeenCalledWith('/api/quick-preview');
  expect(state.paid).not.toHaveBeenCalledWith('/api/generate-summary');
  expect(acquisitionSignal?.aborted).toBe(true);
  if (cancellation === 'timeout') expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
});

it.each(['/api/check-video-cache', '/api/analysis-intents'])('initialization timeout at %s exposes deliberate retry', async pendingUrl => {
  vi.useFakeTimers(); state.cacheStatus = 200;
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, options) => {
    if (String(input) === pendingUrl) return new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
    });
    return originalFetch(input, options);
  });
  render(<AnalyzePage />);
  await act(async () => {});
  if (pendingUrl === '/api/analysis-intents') await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Analyze video' })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(screen.getByText(/Analysis initialization timed out/)).toBeTruthy();
  const retry = screen.getByRole('button', { name: 'Try again' });
  expect(state.paid).not.toHaveBeenCalled();
  vi.mocked(fetch).mockImplementation(originalFetch);
  await act(async () => { fireEvent.click(retry); });
  expect(state.paid).toHaveBeenCalledWith('/api/generate-summary');
});

it.each(['/api/transcript', '/api/video-info'])('deadline during %s body parsing prevents new AI dispatch', async pendingUrl => {
  vi.useFakeTimers(); state.cacheStatus = 200;
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  let finishBody!: (body: unknown) => void;
  vi.mocked(fetch).mockImplementation((input, options) => {
    if (String(input) === pendingUrl) return Promise.resolve(Object.assign(Response.json({}), {
      json: () => new Promise(resolve => { finishBody = resolve; }),
    }));
    return originalFetch(input, options);
  });
  render(<AnalyzePage />);
  await act(async () => {});
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Analyze video' })); });
  expect(finishBody).toBeTypeOf('function');
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  await act(async () => { finishBody(pendingUrl === '/api/transcript' ? { transcript } : { title: 'Late metadata', duration: 10 }); });
  expect(state.paid).not.toHaveBeenCalledWith('/api/quick-preview');
  expect(state.paid).not.toHaveBeenCalledWith('/api/generate-summary');
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
});

it('persistence failure response suppresses follow-up questions and retry loops', async () => {
  state.cacheStatus = 200;
  state.cache = cached();
  state.paidStatus = 503;
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  await screen.findByRole('heading', { name: 'Service temporarily unavailable' });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(state.paid.mock.calls).toEqual([['/api/video-analysis']]);
});

it('rejected post-provider persistence stops additional paid work, preserving transcript', async () => {
  state.cacheStatus = 200;
  state.cache = cached(null);
  state.saveFails = true;
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generate missing summary' }));
  await screen.findByRole('heading', { name: 'Service temporarily unavailable' });
  expect(screen.getByText('Transcript workspace')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Generate highlights' }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(state.paid.mock.calls).toEqual([['/api/generate-summary']]);
});

it.each([
  [429, 'TRANSCRIPT_SPEND_THROTTLED', 'Fresh transcript requests paused'],
  [403, 'TRANSCRIPT_ELIGIBILITY_REQUIRED', 'Video allowance required'],
  [404, 'TRANSCRIPT_UNAVAILABLE', 'Captions unavailable'],
  [502, 'TRANSCRIPT_DEPENDENCY_FAILURE', 'Transcript service unavailable'],
  [504, 'TRANSCRIPT_UNKNOWN_UPSTREAM_ACCEPTANCE', 'Transcript request not confirmed'],
])('distinguishes transcript failure %s and retries only on explicit action', async (status, code, heading) => {
  state.cacheStatus = 200;
  state.transcriptError = { status, body: { code, error: 'Request could not finish.', noCreditsUsed: true,
    ...(status === 429 ? { resetAt: '2030-01-01T00:00:00Z' } : {}) } };
  const view = render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Analyze video' }));
  await screen.findByRole('heading', { name: heading });
  expect(screen.getByText(/didn't use up one of your videos/)).toBeTruthy();
  if (status === 429) expect(screen.getByText(/Try again after/)).toBeTruthy();
  expect(state.paid.mock.calls).toEqual([['/api/transcript']]);
  view.rerender(<AnalyzePage />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(state.paid.mock.calls).toHaveLength(1);
  state.transcriptError = null;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(state.paid).toHaveBeenCalledWith('/api/generate-summary'));
});

it.each([0, 1500])('leaving the viewer cancels linking after %i ms', async elapsed => {
  vi.useFakeTimers();
  Object.assign(state, { user: { id: 'u' }, cacheStatus: 200, cache: cached(), paidStatus: 404 });
  const view = render(<StrictMode><AnalyzePage /></StrictMode>);
  await act(async () => {});
  await act(async () => { await vi.advanceTimersByTimeAsync(elapsed); });
  const links = () => state.requests.filter(url => url === '/api/link-video');
  expect(links()).toHaveLength(elapsed === 0 ? 0 : 1);
  view.unmount();
  const requests = [...state.requests];
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(state.requests).toEqual(requests);
});

it('retries a missing profile and preserves a newer pending video while linking', async () => {
  vi.useFakeTimers();
  Object.assign(state, { user: { id: 'u' }, cacheStatus: 200, cache: cached(), paidStatus: 404 });
  sessionStorage.setItem('pendingVideoId', state.videoId);
  render(<AnalyzePage />);
  await act(async () => {});
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  sessionStorage.setItem('pendingVideoId', 'nextvideoid');
  state.paidStatus = 200;
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  const linked = vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/link-video');
  expect(linked.map(([, options]) => JSON.parse(String(options?.body)).videoId)).toEqual([state.videoId, state.videoId]);
  expect(sessionStorage.getItem('pendingVideoId')).toBe('nextvideoid');
});

it.each([null, { id: 'viewer' }])('opens a saved video when browser storage is blocked (viewer %j)', async user => {
  Object.assign(state, { user, cacheStatus: 200, cache: cached() });
  vi.stubGlobal('sessionStorage', {
    getItem() { throw new DOMException('Storage blocked', 'SecurityError'); },
    setItem() { throw new DOMException('Storage blocked', 'SecurityError'); },
  });
  render(<AnalyzePage />);
  await screen.findByText('Transcript workspace');
  expect(state.paid).not.toHaveBeenCalled();
});

it('clears the prior quote when a later chat timestamp has no matching citation', async () => {
  Object.assign(state, { realTabs: true, cacheStatus: 200, cache: cached() });
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Chat' }));
  const input = screen.getByPlaceholderText('Ask about the video...');
  fireEvent.change(input, { target: { value: 'Which moments?' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('button', { name: 'Jump to 00:00' }));
  expect(state.seek).toHaveBeenLastCalledWith(0);
  expect(screen.getByText('First sentence.').style.backgroundColor).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Jump to 00:09' }));
  expect(state.seek).toHaveBeenLastCalledWith(9);
  fireEvent.click(screen.getByText('Transcript'));
  expect(screen.getByText('First sentence.').style.backgroundColor).toBe('');
});

const savedNote = {
  id: 'local-note', source: 'custom', text: 'My working draft', createdAt: '2026-01-01T00:00:00Z',
};

async function startDraft(cache = cached()) {
  Object.assign(state, { realTabs: true, user: { id: 'viewer' }, cacheStatus: 200, cache });
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Notes' }));
  fireEvent.click(screen.getByText('Add a note'));
  const editor = screen.getByPlaceholderText('Write a note...') as HTMLTextAreaElement;
  fireEvent.change(editor, { target: { value: savedNote.text } });
  return editor;
}

async function takeTranscriptNote(user: { id: string } | null) {
  Object.assign(state, { realTabs: true, user, cacheStatus: 200, cache: cached() });
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  render(<AnalyzePage />);
  const range = document.createRange();
  range.selectNodeContents(await screen.findByText('Second sentence.'));
  range.getBoundingClientRect = () => new DOMRect(50, 50, 90, 20);
  window.getSelection()!.addRange(range);
  fireEvent.mouseUp(document);
  const button = await screen.findByRole('button', { name: 'Take Notes' });
  await act(async () => { fireEvent.click(button); });
}

it('keeps a selected quote in Notes across tab switches and supports deletion after save', async () => {
  await takeTranscriptNote({ id: 'viewer' });
  const editor = screen.getByLabelText('Selected snippet editor');
  expect(editor.closest('.hidden')).toBeNull();
  expect(screen.getByDisplayValue('Second sentence.')).toBe(editor);
  fireEvent.click(screen.getByText('Transcript'));
  expect(editor.closest('.hidden')).toBeTruthy();
  fireEvent.click(screen.getByText('Notes'));
  expect(screen.getByDisplayValue('Second sentence.')).toBe(editor);
  state.saveNote.mockResolvedValueOnce(savedNote);
  fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
  await screen.findByText(savedNote.text);
  expect(state.saveNote).toHaveBeenCalledWith(expect.objectContaining({
    text: 'Second sentence.', source: 'transcript',
    metadata: expect.objectContaining({ transcript: expect.objectContaining({ start: 5 }) }),
  }));
  const remove = document.querySelector('.lucide-trash-2')!.closest('button')!;
  await act(async () => { fireEvent.click(remove); });
  expect(state.deleteNote).toHaveBeenCalledWith(savedNote.id);
  expect(screen.queryByText(savedNote.text)).toBeNull();
});

it('asks guests to sign in without opening the editor or switching the active tab', async () => {
  await takeTranscriptNote(null);
  expect(screen.getByText('save-note')).toBeTruthy();
  expect(screen.getByText('Second sentence.').closest('.hidden')).toBeNull();
  expect(screen.queryByLabelText('Selected snippet editor')).toBeNull();
  expect(state.saveNote).not.toHaveBeenCalled();
});

it('keeps a failed draft editable for retry and closes it only on success', async () => {
  state.saveNote.mockRejectedValueOnce(new Error('Not saved')).mockResolvedValueOnce(savedNote);
  const editor = await startDraft();
  const submit = () => fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
  await act(async () => { submit(); });
  expect(screen.queryByDisplayValue(savedNote.text)).toBe(editor);
  submit();
  await waitFor(() => expect(screen.queryByPlaceholderText('Write a note...')).toBeNull());
  expect(state.saveNote).toHaveBeenCalledTimes(2);
  expect(screen.getByText(savedNote.text)).toBeTruthy();
});

it.each(['save', 'delete'])('does not show a stale %s failure after leaving a video', async action => {
  const pending = Promise.withResolvers<void>();
  if (action === 'save') {
    state.saveNote.mockReturnValueOnce(pending.promise);
    const editor = await startDraft();
    fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
    expect(state.saveNote).toHaveBeenCalledOnce();
  } else {
    state.deleteNote.mockReturnValueOnce(pending.promise);
    state.fetchNotes.mockResolvedValueOnce([savedNote]);
    Object.assign(state, { realTabs: true, user: { id: 'viewer' }, cacheStatus: 200, cache: cached() });
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.scrollTo = vi.fn();
    render(<AnalyzePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Notes' }));
    await screen.findByText(savedNote.text);
    fireEvent.click(document.querySelector('.lucide-trash-2')!.closest('button')!);
    expect(state.deleteNote).toHaveBeenCalledOnce();
  }
  cleanup();
  await act(async () => { pending.reject(new Error('Connection lost')); });
  expect(state.reportError).not.toHaveBeenCalled();
});

it('keeps a just-saved note when the initial list arrives late', async () => {
  let finish!: (notes: unknown[]) => void;
  state.fetchNotes.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  state.saveNote.mockResolvedValueOnce(savedNote);
  const editor = await startDraft();
  fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
  await waitFor(() => expect(screen.queryByPlaceholderText('Write a note...')).toBeNull());
  await act(async () => { finish([{ ...savedNote, id: 'old', text: 'Older note' }]); });
  expect(screen.getByText('Older note')).toBeTruthy();
  expect(screen.queryByText(savedNote.text)).toBeTruthy();
});

it('ignores an earlier account’s notes after switching accounts', async () => {
  let finish!: (notes: unknown[]) => void;
  state.fetchNotes.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  state.fetchNotes.mockResolvedValueOnce([{ ...savedNote, text: 'Current account' }]);
  Object.assign(state, { realTabs: true, user: { id: 'first' }, cacheStatus: 200, cache: cached() });
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  const view = render(<AnalyzePage />);
  await screen.findByRole('button', { name: 'Notes' });
  state.user = { id: 'second' };
  view.rerender(<AnalyzePage />);
  await screen.findByText('Current account');
  await act(async () => { finish([{ ...savedNote, text: 'Previous account' }]); });
  expect(screen.queryByText('Previous account')).toBeNull();
  expect(screen.getByText('Current account')).toBeTruthy();
});

it('can open the viewer when the login error contains a literal percent sign', async () => {
  state.search.set('auth_error', 'Progress: 50% complete');
  Object.assign(state, { cacheStatus: 200, cache: cached() });
  render(<AnalyzePage />);
  await screen.findByText('Transcript workspace');
  expect(state.paid).not.toHaveBeenCalled();
});

it.each([503, 409, 200])('ignores a late %s highlight reply after opening the next video', async status => {
  state.cacheStatus = 200;
  state.cache = cached();
  const replacement = 'mnopqrstuvw';
  const fetchNormally = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  const flowIds: (string | null)[] = [];
  vi.mocked(fetch).mockImplementation((url, init) => {
    if (url === '/api/video-analysis') {
      flowIds.push(new Headers(init?.headers).get('x-analysis-flow'));
      if (flowIds.length === 1) return new Promise(resolve => { finish = resolve; });
    }
    return fetchNormally(url, init);
  });
  const view = render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  await waitFor(() => expect(flowIds).toHaveLength(1));
  sessionStorage.setItem('analysis-intent:' + replacement, 'next-video-flow');
  state.videoId = replacement;
  view.rerender(<AnalyzePage />);
  await waitFor(() => expect(screen.getByTestId('player').dataset.video).toBe(replacement));
  await act(async () => finish(Response.json({ topics: [], code: 'ANALYSIS_INTENT_REQUIRED' }, { status })));
  expect(screen.queryAllByText(/Analysis is temporarily unavailable/)).toHaveLength(0);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate highlights' })); });
  expect(flowIds).toEqual(['00000000-0000-4000-8000-000000000001', 'next-video-flow']);
});

it('keeps notes on the same saved video when a flattened transcript is replaced', async () => {
  const row = {
    ...cached(), videoDbId: '00000000-0000-4000-8000-000000000002',
    videoInfo: { title: 'Saved video', duration: 300 },
    transcript: [{ text: 'word '.repeat(250), start: 0, duration: 300 }],
  };
  sessionStorage.setItem('analysis-intent:abcdefghijk', 'submitted');
  state.saveNote.mockResolvedValueOnce(savedNote);
  const editor = await startDraft(row);
  expect(state.paid).toHaveBeenCalledWith('/api/transcript');
  await act(async () => { fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true }); });
  expect(state.saveNote).toHaveBeenCalledWith(expect.objectContaining({ youtubeId: state.videoId, videoId: row.videoDbId }));
});

it('keeps an authorized analysis when a saved preference arrives after the first request', async () => {
  state.cacheStatus = 200;
  sessionStorage.setItem('analysis-intent:abcdefghijk', '00000000-0000-4000-8000-000000000001');
  const view = render(<AnalyzePage />);
  await screen.findByText('Transcript workspace');
  state.mode = 'smart';
  await act(async () => view.rerender(<AnalyzePage />));
  expect(state.requests.filter(url => url === '/api/check-video-cache')).toHaveLength(1);
  expect(screen.getByText('Transcript workspace')).toBeTruthy();
  expect(state.requests.filter(url => url === '/api/transcript')).toHaveLength(1);
});

it('cancels a pending summary write when its video closes', async () => {
  state.cacheStatus = 200;
  state.cache = cached(null);
  const write = Promise.withResolvers<Response>();
  const started = vi.fn<(options?: RequestInit) => Promise<Response>>().mockReturnValue(write.promise);
  state.persist = started;
  const view = render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generate missing summary' }));
  await waitFor(() => expect(started).toHaveBeenCalledOnce());
  view.unmount();
  expect(started.mock.calls[0][0]?.signal?.aborted).toBe(true);
  await act(async () => write.resolve(Response.json({}, { status: 503 })));
});

it.each([true, false])('only links the active sign-in video, even before the cache is visible (active=%s)', async active => {
  vi.useFakeTimers();
  Object.assign(state, { user: { id: 'u' }, cacheStatus: 200, cache: active ? null : cached(), paidStatus: 404 });
  const pending = active ? state.videoId : 'lmnopqrstuv';
  sessionStorage.setItem('pendingVideoId', pending);
  render(<AnalyzePage />);
  await act(async () => {});
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  state.paidStatus = 200;
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  const saves = vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/link-video');
  expect(saves.map(([, options]) => JSON.parse(String(options?.body)).videoId)).toEqual([state.videoId, state.videoId]);
  expect(sessionStorage.getItem('pendingVideoId')).toBe(active ? null : pending);
  sessionStorage.removeItem('pendingVideoId');
});

it('accepts a draft only once during a pending save and unlocks it on failure', async () => {
  const pending = Promise.withResolvers<void>();
  state.saveNote.mockReturnValueOnce(pending.promise);
  const editor = await startDraft();
  const submit = () => fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
  submit();
  submit();
  expect(state.saveNote).toHaveBeenCalledOnce();
  expect(editor.disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Capture Timestamp' }).hasAttribute('disabled')).toBe(true);
  await act(async () => pending.reject(new Error('Network down')));
  expect(editor.disabled).toBe(false);
  expect(editor.value).toBe(savedNote.text);
});

it('asks for questions once highlights are saved, without the finished flow', async () => {
  state.cacheStatus = 200;
  const questions = Promise.withResolvers<Response>();
  const highlights = Promise.withResolvers<Response>();
  const original = vi.mocked(fetch).getMockImplementation()!;
  let asked: RequestInit | undefined;
  vi.mocked(fetch).mockImplementation((input, init) => {
    // The viewer clicks highlights while the summary is still running.
    if (input === '/api/generate-summary') return new Promise(() => {});
    if (input === '/api/suggested-questions') { asked = init; return questions.promise; }
    if (input === '/api/video-analysis') return highlights.promise;
    return original(input, init);
  });
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Analyze video' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  expect(asked).toBeUndefined();
  await act(async () => highlights.resolve(Response.json({
    cached: false, topics: [{ id: 'topic-0', title: 'Conclusion', duration: 0, segments: [] }], videoDbId: 'saved',
  })));
  expect(new Headers(asked?.headers).has('x-analysis-flow')).toBe(false);
  expect(JSON.parse(String(asked?.body))).toMatchObject({ videoId: state.videoId, topics: [{ title: 'Conclusion' }] });
  await act(async () => questions.resolve(Response.json({ questions: ['What did the speaker conclude?'] })));
  await waitFor(() => expect(screen.getByTestId('questions').textContent).toBe('What did the speaker conclude?|What evidence backs the main claim?|How do the key steps connect?'));
});

it.each([['Late summary', 1], [null, 0]])('the takeaways button waits for the running summary (%s)', async (summaryContent, shown) => {
  Object.assign(state, { cacheStatus: 200, realTabs: true });
  const running = Promise.withResolvers<Response>();
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => input === '/api/generate-summary' ? running.promise : original(input, init));
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Analyze video' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Chat' }));
  fireEvent.click(await screen.findByRole('button', { name: /key takeaways/ }));
  await act(async () => { running.resolve(summaryContent ? Response.json({ summaryContent }) : Response.json({}, { status: 500 })); });
  await screen.findByText(summaryContent ?? /then another moment/);
  expect(state.paid.mock.calls.filter(([url]) => url === '/api/chat')).toHaveLength(1 - shown);
  expect(state.requests.filter(url => url === '/api/analysis-intents')).toHaveLength(1);
});

it('generates the missing summary of a counted video when no allowance is left', async () => {
  state.cacheStatus = 200;
  state.cache = cached(null);
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => input === '/api/check-limit'
    ? Response.json({ canGenerate: false, reason: 'LIMIT_REACHED' }) : original(input, init));
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generate missing summary' }));
  await waitFor(() => expect(state.paid.mock.calls).toEqual([['/api/generate-summary']]));
});

it.each([
  [['Saved question?'], 'Saved question?|What evidence backs the main claim?|How do the key steps connect?'],
  [['One?', 'Two?', 'Three?', 'Four?'], 'One?|Two?|Three?|Four?'],
])('reuses questions another viewer already saved: %j', async (suggestedQuestions, shown) => {
  state.cacheStatus = 200;
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => input === '/api/video-analysis'
    ? Response.json({ cached: true, transcript, topics: [{ id: 'topic-0', title: 'Conclusion', duration: 0, segments: [] }],
      videoDbId: 'saved', suggestedQuestions })
    : original(input, init));
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Analyze video' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  await waitFor(() => expect(screen.getByTestId('questions').textContent).toBe(shown));
  expect(state.paid).not.toHaveBeenCalledWith('/api/suggested-questions');
});

it.each([['en', 'English'], ['fr', 'French']])('goes back to the video when the %s track cannot be fetched, and can ask again', async (code, name) => {
  state.cacheStatus = 200;
  state.cache = { ...cached(), videoInfo: { ...cached().videoInfo, language: 'es', availableLanguages: ['es', 'en', 'fr'] } };
  state.transcriptError = { status: 404, body: { code: 'TRANSCRIPT_UNAVAILABLE' } };
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    // Slow enough for the page to redraw while it waits.
    if (input === '/api/transcript') await new Promise(resolve => setTimeout(resolve, 20));
    return original(input, init);
  });
  render(<AnalyzePage />);
  const workspace = await screen.findByText('Transcript workspace');
  fireEvent.click(await screen.findByRole('button', { name: name + ' track' }));
  await waitFor(() => expect(state.reportError).toHaveBeenCalledWith(`Couldn't switch to ${name}`, expect.anything()));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  // The same element: the chat inside it was never cleared.
  expect(workspace.isConnected).toBe(true);
  expect(screen.getByTestId('cached-language').textContent).toBe('es');
  state.transcriptError = null;
  fireEvent.click(screen.getByRole('button', { name: name + ' track' }));
  await waitFor(() => expect(state.requests.filter(path => path === '/api/transcript')).toHaveLength(2));
  await screen.findByText('Transcript workspace');
  const attempts = vi.mocked(fetch).mock.calls.filter(([path]) => path === '/api/transcript');
  expect(attempts.map(([, init]) => JSON.parse(String(init?.body)).lang)).toEqual([code, code]);
});

it.each(['text', 'time', 'length'])('rejects cached highlights from other captions without saving over them (%s)', async field => {
  Object.assign(state, { cacheStatus: 200, user: { id: 'viewer' } });
  sessionStorage.setItem('analysis-intent:abcdefghijk', 'authorized');
  const write = vi.fn(async () => Response.json({ success: true }));
  state.persist = write;
  const original = vi.mocked(fetch).getMockImplementation()!;
  const other = transcript.map(row => ({ ...row }));
  if (field === 'text') other[0].text = 'Una frase.';
  if (field === 'time') other[0].duration += 1;
  if (field === 'length') other.pop();
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (input === '/api/video-analysis') return Response.json({
      ...cached(), transcript: other, topics: [{ id: 'wrong', title: 'Stale', segments: [], duration: 10 }],
    });
    return original(input, init);
  });
  render(<AnalyzePage />);
  const button = await screen.findByRole('button', { name: 'Generate highlights' });
  await act(async () => { fireEvent.click(button); });
  expect(screen.getByTestId('reels').textContent).toBe('');
  expect(write).not.toHaveBeenCalled();
  expect(screen.getByText('Transcript workspace')).toBeTruthy();
});

it('shares the video that actually opened when the requested URL overrides the route', async () => {
  state.cacheStatus = 200;
  state.cache = cached();
  state.search.set('url', 'https://youtu.be/lmnopqrstuv');
  state.search.set('slug', 'wrong-abcdefghijk');
  render(<AnalyzePage />);
  await screen.findByText('Transcript workspace');
  expect(screen.getByTestId('player').dataset.video).toBe('lmnopqrstuv');
  expect(location.pathname).toBe('/v/test-video-lmnopqrstuv');
});

it('shows the existing error panel for an invalid URL instead of an empty workspace', async () => {
  state.search.set('url', 'not a link');
  render(<AnalyzePage />);
  await screen.findByRole('heading', { name: "We couldn't finish analyzing this video" });
  expect(screen.getByText('Invalid YouTube URL')).toBeTruthy();
  expect(state.paid).not.toHaveBeenCalled();
});

it('an empty cached transcript needs explicit intent before acquisition', async () => {
  state.cacheStatus = 200;
  state.cache = { ...cached(), transcript: [] };
  render(<AnalyzePage />);
  await screen.findByRole('button', { name: 'Analyze video' });
  expect(state.paid).not.toHaveBeenCalled();
});

it('validates the same fallback video data for summary and highlights if metadata fails', async () => {
  state.cacheStatus = 200;
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (input === '/api/video-info') return Response.json({ error: 'Failed' }, { status: 500 });
    if (input === '/api/transcript') return Response.json({ transcript, language: 'es' });
    return original(input, init);
  });
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Analyze video' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  await waitFor(() => expect(state.paid).toHaveBeenCalledWith('/api/video-analysis'));
  const sent = (path: string) => JSON.parse(String(vi.mocked(fetch).mock.calls.find(([url]) => url === path)?.[1]?.body));
  const { videoAnalysisRequestSchema } = await import('@/lib/validation');
  const input = sent('/api/video-analysis');
  expect(input.videoInfo).toMatchObject({ language: 'es', duration: 10, title: 'YouTube Video' });
  expect(videoAnalysisRequestSchema.safeParse(input).success).toBe(true);
  expect(sent('/api/generate-summary').videoInfo).toEqual(input.videoInfo);
});

it('shows how to continue when highlights are refused at the limit', async () => {
  Object.assign(state, { cacheStatus: 200, cache: cached(), user: { id: 'viewer' } });
  const normal = fetch;
  vi.stubGlobal('fetch', (url: RequestInfo, init?: RequestInit) => url === '/api/video-analysis'
    ? Response.json({ error: 'Monthly limit reached', message: 'Upgrade to Pro or wait until May 2.' }, { status: 429 })
    : normal(url, init));
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByText('Generate highlights'));
  await screen.findByText('Upgrade to Pro or wait until May 2.');
});

it('does not send an authenticated denial to the guest prompt', async () => {
  state.cacheStatus = 200;
  state.cache = cached();
  state.user = { id: 'viewer' };
  const normal = fetch;
  vi.stubGlobal('fetch', (url: RequestInfo, init?: RequestInit) => url === '/api/video-analysis'
    ? Response.json({ error: 'Allowances exhausted', requiresAuth: false }, { status: 403 })
    : normal(url, init));
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByText('Generate highlights'));
  await screen.findByText('Allowances exhausted');
  expect(sessionStorage.getItem('limitRedirectMessage')).toBeNull();
});

it('releases a loading theme on a simultaneous paid dependency outage', async () => {
  state.cacheStatus = 200;
  state.cache = { ...cached(), topics: [{ id: 'base', title: 'Base', segments: [], duration: 0 }], themes: ['First theme', 'Second theme'] };
  const normal = fetch;
  const pending = Promise.withResolvers<Response>();
  vi.stubGlobal('fetch', (url: RequestInfo, init?: RequestInit) => {
    if (url !== '/api/video-analysis') return normal(url, init);
    return JSON.parse(String(init?.body)).theme === 'First theme' ? pending.promise : new Promise(() => {});
  });
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByText('Generate highlights'));
  fireEvent.click(await screen.findByText('First theme'));
  fireEvent.click(screen.getByText('Second theme'));
  expect(screen.getByTestId('reels').dataset.loading).toBe('true');
  await act(async () => { pending.resolve(Response.json({}, { status: 503 })); });
  expect(screen.getByTestId('reels').dataset.loading).not.toBe('true');
});

it('shows a retryable highlight error after its deadline', async () => {
  state.cacheStatus = 200;
  state.cache = cached();
  const normal = fetch;
  vi.stubGlobal('fetch', (url: RequestInfo, init?: RequestInit) => url === '/api/video-analysis'
    ? new Promise(() => {}) : normal(url, init));
  render(<AnalyzePage />);
  const generate = await screen.findByText('Generate highlights');
  vi.useFakeTimers();
  await act(async () => { fireEvent.click(generate); });
  await act(async () => { await vi.advanceTimersByTimeAsync(301000); });
  expect(screen.getByTestId('highlight-error').textContent).toMatch(/try again/i);
  expect(generate.hasAttribute('disabled')).toBe(false);
});

it('reuses a newly saved non-English track on a second try', async () => {
  state.cacheStatus = 200;
  const track = (language: string) => ({ ...cached(), videoInfo: { ...cached().videoInfo, language, availableLanguages: ['es', 'fr'] } });
  state.cache = track('es');
  state.transcriptError = { status: 404, body: { code: 'TRANSCRIPT_UNAVAILABLE' } };
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'French track' }));
  await waitFor(() => expect(state.reportError).toHaveBeenCalled());
  state.cache = track('fr');
  fireEvent.click(await screen.findByRole('button', { name: 'French track' }));
  await waitFor(() => expect(screen.getByTestId('cached-language').textContent).toBe('fr'));
  expect(state.requests.filter(path => path === '/api/transcript')).toHaveLength(1);
});

it.each([[754, 754], [undefined, 10]])('uses the length found with the captions, else the last caption (%s)', async (videoDuration, expected) => {
  state.cacheStatus = 200;
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (input === '/api/video-info') return Response.json({ title: 'Test video', duration: 0 });
    if (input === '/api/transcript') return Response.json({ transcript, language: 'en', videoDuration });
    return original(input, init);
  });
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Analyze video' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  await waitFor(() => expect(state.paid).toHaveBeenCalledWith('/api/video-analysis'));
  const request = vi.mocked(fetch).mock.calls.find(([url]) => url === '/api/video-analysis')!;
  expect(JSON.parse(String(request[1]?.body)).videoInfo.duration).toBe(expected);
});

it('keeps captions and the summary when a guest signs in before making highlights', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const updates: any[] = [];
  Object.assign(state, { cacheStatus: 200, persist: async (_options: unknown, _url: string, body: any) => { updates.push(body); return Response.json({}); } });
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, options) => input === '/api/link-video'
    ? Response.json({ success: true, videoDbId: 'row' }) : original(input, options));
  const view = render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Analyze video' }));
  await screen.findByText('Transcript workspace');
  state.user = { id: 'viewer' };
  view.rerender(<AnalyzePage />);
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(screen.getByText('Transcript workspace')).toBeTruthy();
  const summary = { videoId: state.videoId, summary: 'Summary', receipt: 'receipt' };
  expect(updates).toEqual([summary]);

  // Google leaves the page. The saved video then opens with the same summary, without another AI request.
  cleanup();
  vi.useRealTimers();
  state.paid.mockClear();
  updates.length = 0;
  state.cache = { ...cached(null), topics: null };
  render(<AnalyzePage />);
  await screen.findByText('Transcript workspace');
  await waitFor(() => expect(updates).toEqual([summary]));
  expect(state.paid).not.toHaveBeenCalledWith('/api/generate-summary');
});

it('keeps the video, captions and chat on screen when a caption language is refused', async () => {
  Object.assign(state, { cacheStatus: 200, realTabs: false });
  state.cache = { ...cached(), videoInfo: { ...cached().videoInfo, language: 'es', availableLanguages: ['es', 'fr'] } };
  render(<AnalyzePage />);
  const workspace = await screen.findByText('Transcript workspace');
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, options) => input === '/api/analysis-intents'
    ? Response.json({ error: 'You have used all 3 videos.' }, { status: 403 }) : original(input, options));
  fireEvent.click(screen.getByRole('button', { name: 'French track' }));
  await waitFor(() => expect(state.reportError).toHaveBeenCalledWith("Couldn't switch to French", { description: 'You have used all 3 videos.' }));
  // The same element: nothing was cleared, even for a moment.
  expect(workspace.isConnected).toBe(true);
  expect(state.paid).not.toHaveBeenCalled();
  // Captions that are already saved need no allowance.
  state.cache = { ...state.cache, videoInfo: { ...state.cache.videoInfo, language: 'fr' } };
  fireEvent.click(screen.getByRole('button', { name: 'French track' }));
  await waitFor(() => expect(screen.getByTestId('cached-language').textContent).toBe('fr'));
});

it('offers no retry for highlights that need other captions', async () => {
  Object.assign(state, { cacheStatus: 200, cache: cached() });
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, options) => input === '/api/video-analysis'
    ? Response.json({ code: 'CAPTIONS_DIFFER', error: 'Switch back to Spanish.' }, { status: 409 }) : original(input, options));
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  await waitFor(() => expect(screen.getByTestId('highlight-error').textContent).toContain('Switch back to Spanish.'));
  expect(screen.getByTestId('can-generate').textContent).toBe('false');
});

it('keeps the conversation through one 503, and Try again lets it go on', async () => {
  Object.assign(state, { cacheStatus: 200, cache: cached(), realTabs: true });
  Element.prototype.scrollTo = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  const original = vi.mocked(fetch).getMockImplementation()!;
  let status = 200;
  vi.mocked(fetch).mockImplementation(async (input, options) => input === '/api/chat'
    ? Response.json(status === 200 ? { content: 'An answer' } : { error: 'x' }, { status }) : original(input, options));
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Chat' }));
  const ask = (question: string) => {
    const box = screen.getByPlaceholderText('Ask about the video...');
    fireEvent.change(box, { target: { value: question } });
    fireEvent.keyDown(box, { key: 'Enter' });
  };
  ask('First question');
  await screen.findByText('An answer');
  status = 503;
  ask('Second question');
  await screen.findByRole('heading', { name: 'Service temporarily unavailable' });
  expect(screen.getByText('First question')).toBeTruthy();
  expect(screen.getByText('An answer')).toBeTruthy();
  status = 200;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Service temporarily unavailable' })).toBeNull());
  expect(screen.getByText('First question')).toBeTruthy();
  // Chat was already trying the second question again.
  await waitFor(() => expect(screen.getAllByText('An answer')).toHaveLength(2), { timeout: 6000 });
});

it.each([['fr', 0], ['en', 1]])('shows a kept summary only with captions in its language (video opens in %s)', async (language, shown) => {
  sessionStorage.setItem('analysis-intent:abcdefghijk', 'authorized');
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, options) => input === '/api/transcript'
    ? Response.json({ transcript, language: 'en' }) : original(input, options));
  Object.assign(state, { cacheStatus: 200 });
  render(<AnalyzePage />);
  await waitFor(() => expect(state.paid).toHaveBeenCalledWith('/api/generate-summary'));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  cleanup();
  // Sign-in left the page. The video it saved opens now.
  const updates: any[] = [];
  Object.assign(state, { persist: async (_options: unknown, _url: string, body: any) => { updates.push(body); return Response.json({}); },
    cache: { ...cached(null), topics: null, videoInfo: { ...cached().videoInfo, language } } });
  render(<AnalyzePage />);
  await screen.findByText('Transcript workspace');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(updates).toHaveLength(shown);
  expect(screen.queryAllByRole('button', { name: 'Generate missing summary' })).toHaveLength(1 - shown);
});

it('says why captions in another language get no summary', async () => {
  Object.assign(state, { cacheStatus: 200, cache: { ...cached(), videoInfo: { ...cached().videoInfo, language: 'es', availableLanguages: ['es', 'fr'] } } });
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, options) => input === '/api/generate-summary'
    ? Response.json({ error: 'It counts as a new one.' }, { status: 403 }) : original(input, options));
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'French track' }));
  await waitFor(() => expect(state.reportError).toHaveBeenCalledWith('No summary for these captions', { description: 'It counts as a new one.' }));
  expect(screen.getByText('Transcript workspace')).toBeTruthy();
});

it('sends the caption receipt with the summary and highlight requests', async () => {
  state.cacheStatus = 200;
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => input === '/api/transcript'
    ? Response.json({ transcript, language: 'en', captionReceipt: 'signed' }) : original(input, init));
  render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Analyze video' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  await waitFor(() => expect(state.paid).toHaveBeenCalledWith('/api/video-analysis'));
  for (const path of ['/api/generate-summary', '/api/video-analysis']) {
    const [, init] = vi.mocked(fetch).mock.calls.find(([url]) => url === path)!;
    expect(JSON.parse(String(init?.body)).videoInfo.captionReceipt).toBe('signed');
  }
});

it('saves a kept summary only after highlights being written, which a failed save would stop', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const updates: unknown[] = [];
  Object.assign(state, { cacheStatus: 200, persist: async (_options: unknown, _url: string, body: unknown) => { updates.push(body); return Response.json({}, { status: 500 }); } });
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finish!: () => void;
  let highlights: AbortSignal | null | undefined;
  vi.mocked(fetch).mockImplementation(async (input, options) => {
    if (input === '/api/link-video') return Response.json({ success: true, videoDbId: 'row' });
    if (input === '/api/video-analysis') {
      highlights = options?.signal;
      await new Promise<void>(resolve => { finish = resolve; });
    }
    return original(input, options);
  });
  const view = render(<AnalyzePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Analyze video' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Generate highlights' }));
  state.user = { id: 'viewer' };
  view.rerender(<AnalyzePage />);
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(highlights?.aborted).toBe(false);
  expect(updates).toEqual([]);
  await act(async () => { finish(); await vi.advanceTimersByTimeAsync(100); });
  expect(updates).toHaveLength(1);
  vi.useRealTimers();
});

it.each([['a session that was still loading', true, 0], ['a guest who signs in', false, 1]])('saves an opened video only for a sign-in: %s', async (_, loadingUser, saves) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.assign(state, { cacheStatus: 200, loadingUser });
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, options) => input === '/api/link-video'
    ? (state.requests.push('/api/link-video'), Response.json({ success: true, videoDbId: 'row' })) : original(input, options));
  const view = render(<AnalyzePage />);
  await screen.findByRole('button', { name: 'Analyze video' });
  Object.assign(state, { loadingUser: false, user: { id: 'viewer' } });
  view.rerender(<AnalyzePage />);
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(state.requests.filter(path => path === '/api/link-video')).toHaveLength(saves);
  vi.useRealTimers();
});
