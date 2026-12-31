// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { chatRequestSchema } from '@/lib/validation';
import { AIChat } from '@/components/ai-chat';
import { useTranslation } from '@/lib/hooks/use-translation';
import { requestAnalysisIntent, storeAnalysisIntent, takeAnalysisIntent } from '@/lib/initial-analysis-client';
import Home from '@/app/page';
import { toast } from 'sonner';

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), search: new URLSearchParams() }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation, useSearchParams: () => navigation.search }));
vi.mock('@/lib/hooks/use-mode-preference', () => ({ useModePreference: () => ({ mode: 'fast', setMode: vi.fn() }) }));
vi.mock('@/components/url-input', () => ({ UrlInput: ({ onSubmit, onFeelingLucky }: any) => <><button onClick={onFeelingLucky}>Sample</button><button onClick={() => onSubmit('https://www.youtube.com/watch?v=abcdefghijk', 'abcdefghijk')}>Submit video</button></> }));
vi.mock('@/components/auth-modal', () => ({ AuthModal: () => null }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

const paid = vi.fn();
const translation = vi.fn();
const requests: string[] = [];
const segments = [{ text: 'Useful insight.', start: 0, duration: 10 }];
function Workspace({ cached }: { cached?: string[] }) {
  const { selectedLanguage } = useTranslation();
  return <AIChat transcript={segments} topics={[]} videoId="abcdefghijk" videoTitle="Video"
    onTimestampClick={() => {}} cachedSuggestedQuestions={cached}
    selectedLanguage={selectedLanguage} onRequestTranslation={translation} />;
}
beforeEach(() => {
  vi.clearAllMocks(); requests.length = 0; sessionStorage.clear(); localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input); requests.push(url);
    if (url === '/api/image-limit') return Response.json({ remaining: 1 });
    if (url === '/api/csrf-token') return Response.json({}, { headers: { 'X-CSRF-Token': 'mock-token' } });
    if (url === '/api/analysis-intents') return Response.json({ flowId: '00000000-0000-4000-8000-000000000001' }, { status: 201 });
    // Any accidental standalone question request remains denied.
    if (url === '/api/suggested-questions') return Response.json({ error: 'Intent required' }, { status: 409 });
    paid(url); return Response.json({ summaryContent: 'Generated summary' });
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([undefined, ['Cached question']])('passive chat mounts make zero paid calls, including translation/images/quotes (cached=%j)', async cached => {
  localStorage.setItem('selectedLanguage', 'es');
  const view = render(<Workspace cached={cached} />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  view.rerender(<Workspace cached={cached} />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(requests.every(url => url === '/api/image-limit')).toBe(true);
  expect(paid).not.toHaveBeenCalled(); expect(translation).not.toHaveBeenCalled();
});

it('translates displayed suggestions, then asks the original question without translating unused fallbacks', async () => {
  const translate = vi.fn(async (text: string) => 'Translated ' + text);
  const paidFetch = vi.fn(async (_url: RequestInfo | URL, _options?: RequestInit) => Response.json({ content: 'Answer.' }));
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={paidFetch}
    selectedLanguage="es" onRequestTranslation={translate} cachedSuggestedQuestions={['First question']}
    onTimestampClick={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Translated First question' }));
  await screen.findByText('Answer.');
  expect(JSON.parse(String(paidFetch.mock.calls[0][1]?.body))).toMatchObject({
    message: 'First question', targetLanguage: 'es',
  });
  expect(translate.mock.calls.map(([text]) => text)).not.toContain('Which statement deserves closer scrutiny?');
  expect(screen.getByText('Translated First question')).toBeTruthy();
});

it('does not pair an old translated button with a newly arrived question', async () => {
  const pending = Promise.withResolvers<string>();
  const translate = async (text: string) => text === 'New prompt?' ? pending.promise : 'Translated ' + text;
  const paidFetch = vi.fn(async (_url: RequestInfo | URL, _options?: RequestInit) => Response.json({ content: 'Answer.' }));
  const chat = (question: string) => (
    <AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={paidFetch}
      selectedLanguage="es" onRequestTranslation={translate} cachedSuggestedQuestions={[question]}
      onTimestampClick={() => {}} />
  );
  const view = render(chat('Old prompt?'));
  await screen.findByRole('button', { name: 'Translated Old prompt?' });
  view.rerender(chat('New prompt?'));
  const obsolete = screen.queryByRole('button', { name: 'Translated Old prompt?' });
  if (obsolete) await act(async () => { fireEvent.click(obsolete); });
  expect(paidFetch).not.toHaveBeenCalled();
  await act(async () => { pending.resolve('Translated New prompt?'); });
  fireEvent.click(await screen.findByRole('button', { name: 'Translated New prompt?' }));
  await screen.findByText('Answer.');
  expect(JSON.parse(String(paidFetch.mock.calls[0][1]?.body)).message).toBe('New prompt?');
});

it.each([
  ['key takeaways', '/api/chat'],
  ['juciest quotes', '/api/top-quotes'],
])('retries a translated %s preset with its original operation', async (label, endpoint) => {
  const paidFetch = vi.fn(async (_url: RequestInfo | URL) => Response.json({
    content: 'Takeaways response', quotesMarkdown: 'Quote response',
  }));
  const { container } = render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={paidFetch}
    selectedLanguage="es" onRequestTranslation={async text => 'Translated ' + text}
    onTimestampClick={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: new RegExp('Translated .*' + label) }));
  await screen.findByText(/^(Quote|Takeaways) response$/);
  fireEvent.click(container.querySelector('.lucide-refresh-cw')!.closest('button')!);
  await waitFor(() => expect(paidFetch).toHaveBeenCalledTimes(2));
  expect(paidFetch.mock.calls.map(([url]) => url)).toEqual([endpoint, endpoint]);
  expect(requests).not.toContain('/api/analysis-intents');
});

function takeawaysChat(readSummary?: () => Promise<string | null>, language?: string) {
  const paidFetch = vi.fn(async (_url: RequestInfo | URL, _options?: RequestInit) => Response.json({ content: 'Chat takeaways.' }));
  const view = render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={paidFetch} readSummary={readSummary}
    selectedLanguage={language} onRequestTranslation={async text => `${language} ${text}`} onTimestampClick={() => {}} />);
  return { paidFetch, view };
}
const askTakeaways = async () => fireEvent.click(await screen.findByRole('button', { name: /What are the key takeaways/ }));

it.each([undefined, 'es'])('answers the takeaways with the page summary and asks no model again (language=%s)', async language => {
  const { paidFetch } = takeawaysChat(async () => 'Page summary', language);
  await askTakeaways();
  await screen.findByText(language ? 'es Page summary' : 'Page summary');
  expect(paidFetch).not.toHaveBeenCalled();
  expect(requests).not.toContain('/api/analysis-intents');
});

it('waits for a summary that is still being written', async () => {
  const writing = Promise.withResolvers<string | null>();
  const { paidFetch } = takeawaysChat(() => writing.promise);
  await askTakeaways();
  await screen.findByText('Thinking...');
  await act(async () => { writing.resolve('Finished summary'); });
  await screen.findByText('Finished summary');
  expect(paidFetch).not.toHaveBeenCalled();
});

it.each([undefined, async () => null])('asks the takeaways as a chat question when the page has no summary', async readSummary => {
  const { paidFetch } = takeawaysChat(readSummary);
  await askTakeaways();
  await screen.findByText('Chat takeaways.');
  expect(paidFetch.mock.calls.map(([url]) => url)).toEqual(['/api/chat']);
  expect(chatRequestSchema.parse(JSON.parse(String(paidFetch.mock.calls[0][1]?.body))).message).toBe('What are the key takeaways?');
  // A used-up allowance refuses this request.
  expect(requests).not.toContain('/api/analysis-intents');
});

it.each([
  ['How can I apply this?', 'What are the limitations?'],
  undefined, null, ['Only one?'], ['Valid?', 42], ['Same?', ' same? '],
].map(followUpQuestions => ({ followUpQuestions })))('explicit chat consumes optional questions or falls back without another paid request ($followUpQuestions)', async ({ followUpQuestions }) => {
  const paidFetch = vi.fn(async () => Response.json({ content: 'An explicit chat answer.', citations: [], followUpQuestions }));
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={paidFetch}
    onTimestampClick={() => {}} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Explain the insight' } });
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', code: 'Enter' });
  await screen.findByText('An explicit chat answer.');
  await waitFor(() => {
    if (Array.isArray(followUpQuestions) && followUpQuestions[0] === 'How can I apply this?') {
      expect(screen.getByRole('button', { name: 'How can I apply this?' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'What are the limitations?' })).toBeTruthy();
    } else {
      expect(screen.getByRole('button', { name: 'What example clarifies the takeaway?' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'How can I apply this idea today?' })).toBeTruthy();
    }
  });
  expect(paidFetch).toHaveBeenCalledTimes(1);
  expect(paidFetch.mock.calls[0]).toEqual(expect.arrayContaining(['/api/chat']));
  expect(requests).not.toContain('/api/suggested-questions');
});

it('a generated follow-up click sends another explicit chat, not a standalone question request', async () => {
  const paidFetch = vi.fn(async () => Response.json({ content: 'Chat answer.',
    followUpQuestions: ['How can I apply this?', 'What are the limitations?'] }));
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={paidFetch}
    onTimestampClick={() => {}} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Explain the insight' } });
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', code: 'Enter' });
  fireEvent.click(await screen.findByRole('button', { name: 'How can I apply this?' }));
  await waitFor(() => expect(paidFetch).toHaveBeenCalledTimes(2));
  expect(paidFetch.mock.calls.every(call => (call as unknown[])[0] === '/api/chat')).toBe(true);
  const second = (paidFetch.mock.calls[1] as unknown[])[1] as RequestInit;
  expect(JSON.parse(String(second.body)).message).toBe('How can I apply this?');
  expect(requests).not.toContain('/api/suggested-questions');
});

it('quotes preset uses local follow-ups and makes only its existing paid request', async () => {
  const paidFetch = vi.fn(async () => Response.json({ quotesMarkdown: 'A memorable quote.' }));
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={paidFetch}
    onTimestampClick={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: /What are the juciest quotes/ }));
  await screen.findByText('A memorable quote.');
  expect(paidFetch).toHaveBeenCalledTimes(1);
  expect(paidFetch.mock.calls[0]).toEqual(expect.arrayContaining(['/api/top-quotes']));
  expect(requests).not.toContain('/api/suggested-questions');
});

it('submission handoff is bound to video and consumed once; failed admission stores no handoff', async () => {
  storeAnalysisIntent('abcdefghijk', await requestAnalysisIntent('abcdefghijk'));
  expect(takeAnalysisIntent('other123456')).toBeNull();
  expect(takeAnalysisIntent('abcdefghijk')).toBe('00000000-0000-4000-8000-000000000001');
  expect(takeAnalysisIntent('abcdefghijk')).toBeNull();
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'Allowance unavailable' }, { status: 403 }));
  await expect(requestAnalysisIntent('abcdefghijk')).rejects.toThrow('Allowance unavailable');
  expect(takeAnalysisIntent('abcdefghijk')).toBeNull();
  expect(paid).not.toHaveBeenCalled();
});

it.each(['/api/check-video-cache', '/api/analysis-intents'])('home unmount cancels %s without handing off or navigating', async pendingUrl => {
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  let signal: AbortSignal | null | undefined;
  vi.mocked(fetch).mockImplementation((input, options) => {
    if (String(input) === pendingUrl) {
      signal = options?.signal;
      return new Promise(resolve => { finish = resolve; });
    }
    if (String(input) === '/api/check-video-cache') return Promise.resolve(Response.json({ status: 'absent', cached: false }));
    return originalFetch(input, options);
  });
  const view = render(<Home />);
  fireEvent.click(screen.getByRole('button', { name: 'Submit video' }));
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  view.unmount();
  await act(async () => { finish(Response.json(pendingUrl === '/api/check-video-cache' ? { status: 'absent', cached: false } : { flowId: 'flow' })); });
  expect(navigation.push).not.toHaveBeenCalled();
  expect(takeAnalysisIntent('abcdefghijk')).toBeNull();
  expect(signal?.aborted).toBe(true);
  if (pendingUrl === '/api/check-video-cache') expect(requests).not.toContain('/api/analysis-intents');
});

it('asks nothing if the viewer leaves while waiting for the summary', async () => {
  const writing = Promise.withResolvers<string | null>();
  const { paidFetch, view } = takeawaysChat(() => writing.promise);
  await askTakeaways();
  view.unmount();
  await act(async () => { writing.resolve(null); });
  expect(paidFetch).not.toHaveBeenCalled();
});

it('home deadline reports actionable timeout and allows a new deliberate submission', async () => {
  vi.useFakeTimers();
  vi.mocked(fetch).mockImplementation((_input, options) => new Promise((_resolve, reject) => {
    options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
  }));
  render(<Home />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Submit video' })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(toast.error).toHaveBeenCalledWith('Starting analysis timed out. Please submit the video again.');
  expect(navigation.push).not.toHaveBeenCalled();
  vi.mocked(fetch).mockResolvedValue(Response.json({ status: 'found', cached: true }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Submit video' })); });
  expect(navigation.push).toHaveBeenCalledTimes(1);
});

it('home supersession remains silent and late obsolete responses cannot navigate', async () => {
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<Home />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Submit video' })); });
  vi.mocked(fetch).mockResolvedValue(Response.json({ status: 'found', cached: true }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Submit video' })); });
  await act(async () => { finish(Response.json({ status: 'found', cached: true })); });
  expect(navigation.push).toHaveBeenCalledTimes(1);
  expect(toast.error).not.toHaveBeenCalled();
});

it.each([true, false])('drops a pending cheatsheet when the viewer changes (ok=%s)', async ok => {
  const pending = Promise.withResolvers<Response>();
  const paidFetch = vi.fn((_url: RequestInfo | URL, _options?: RequestInit) => pending.promise);
  const chat = (viewerId: string) => <AIChat transcript={segments} topics={[]} videoId="abcdefghijk"
    viewerId={viewerId} paidFetch={paidFetch} onTimestampClick={() => {}} />;
  const view = render(chat('first'));
  fireEvent.click(await screen.findByRole('button', { name: /Generate cheatsheet image \(1 left\)/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
  view.rerender(chat('second'));
  await act(async () => {
    pending.resolve(ok ? Response.json({ imageUrl: 'data:image/png;base64,AA==' }) :
      Response.json({ error: 'Previous viewer error' }, { status: 500 }));
  });
  expect(screen.queryByText(/Your cheatsheet is ready/)).toBeNull();
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
  expect(paidFetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
});

it('keeps the image in the chat without sending its data again on every question', async () => {
  const imageUrl = 'data:image/png;base64,AA==';
  const paidFetch = vi.fn(async (url: RequestInfo | URL, _options?: RequestInit) =>
    Response.json(String(url) === '/api/generate-image' ? { imageUrl, remaining: 0 } : { content: 'An answer' })
  );
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={paidFetch}
    viewerId="reader" onTimestampClick={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: /Generate cheatsheet image \(1 left\)/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
  await screen.findByText(/Your cheatsheet is ready/);
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'What is next?' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByText('An answer');
  const body = String(paidFetch.mock.calls[1][1]?.body);
  expect(body).not.toContain(imageUrl);
  expect(JSON.parse(body).chatHistory[0].content).toContain('Your cheatsheet is ready');
  expect(screen.getByAltText('AI-generated cheatsheet').getAttribute('src')).toBe(imageUrl);
  expect(document.querySelectorAll('.lucide-refresh-cw')).toHaveLength(1);
});

it('sends the most recent history allowed by the server and keeps older messages visible', async () => {
  let count = 0;
  const paidFetch = vi.fn(async (_url: RequestInfo | URL, _options?: RequestInit) =>
    Response.json({ content: 'Answer ' + ++count })
  );
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={paidFetch}
    onTimestampClick={() => {}} />);
  const input = screen.getByRole('textbox');
  for (let n = 1; n <= 27; n++) {
    fireEvent.change(input, { target: { value: 'Question ' + n } });
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
  }
  const request = JSON.parse(String(paidFetch.mock.calls.at(-1)?.[1]?.body));
  expect(request.message).toBe('Question 27');
  expect(chatRequestSchema.safeParse(request).success).toBe(true);
  expect(request.chatHistory[0].content).toBe('Question 2');
  expect(request.chatHistory.at(-1).content).toBe('Answer 26');
  expect(screen.getByText('Question 1')).toBeTruthy();
  expect(screen.getByText('Answer 27')).toBeTruthy();
});

it('shows an OAuth error containing a literal percent sign without breaking the home page', () => {
  navigation.search.set('auth_error', 'Profile 50% complete');
  try {
    render(<Home />);
    expect(toast.error).toHaveBeenCalledWith('Authentication failed: Profile 50% complete');
    expect(navigation.replace).toHaveBeenCalledWith('/', { scroll: false });
  } finally {
    navigation.search.delete('auth_error');
  }
});

it('does not use a paid analysis handoff if the browser cannot consume it', () => {
  vi.stubGlobal('sessionStorage', {
    getItem: () => 'unconsumed-flow',
    removeItem() { throw new DOMException('Storage blocked', 'SecurityError'); },
  });
  expect(takeAnalysisIntent('abcdefghijk')).toBeNull();
});

async function ask(text: string) {
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: text } });
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
}

function retryReply(index: number) {
  const button = document.querySelectorAll('.lucide-refresh-cw')[index].closest('button')!;
  return act(async () => { fireEvent.click(button); });
}

it.each(['before', 'after'])('releases chat if the answer stalls %s headers without resubmitting', async timing => {
  vi.useFakeTimers();
  const paidFetch = vi.fn(async (_url: RequestInfo | URL, _options?: RequestInit) =>
    timing === 'before' ? new Promise<Response>(() => {}) : new Response(new ReadableStream<Uint8Array>())
  );
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={paidFetch}
    onTimestampClick={() => {}} />);
  await ask('Stalled answer');
  const input = screen.getByRole('textbox') as HTMLTextAreaElement;
  expect(input.disabled).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(35_000); });
  expect(input.disabled).toBe(false);
  expect(screen.getByText(/request took too long/i)).toBeTruthy();
  expect(paidFetch).toHaveBeenCalledOnce();
  expect(paidFetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
});

it('retries an earlier reply in place with only the original preceding history', async () => {
  let count = 0;
  const paidFetch = vi.fn(async (_url: RequestInfo | URL, _options?: RequestInit) =>
    Response.json({ content: 'Reply ' + ++count })
  );
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={paidFetch}
    onTimestampClick={() => {}} />);
  for (const text of ['First question', 'Second question', 'Third question']) await ask(text);
  await retryReply(1);
  const lastRequest = () => JSON.parse(String(paidFetch.mock.calls.at(-1)?.[1]?.body));
  expect(lastRequest().message).toBe('Second question');
  expect(lastRequest().chatHistory).toEqual([
    { role: 'user', content: 'First question' }, { role: 'assistant', content: 'Reply 1' },
  ]);
  expect(screen.queryByText('Reply 2')).toBeNull();
  const replacement = screen.getByText('Reply 4');
  expect(replacement.compareDocumentPosition(screen.getByText('Third question')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await retryReply(1);
  expect(lastRequest().message).toBe('Second question');
  expect(screen.getByText('Reply 5')).toBeTruthy();
});

it('does not erase an existing answer when Retry is clicked during another request', async () => {
  let finish!: (response: Response) => void;
  const paidFetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ content: 'Previous reply' }))
    .mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={paidFetch}
    onTimestampClick={() => {}} />);
  await ask('First question');
  await ask('Next question');
  await retryReply(0);
  await act(async () => finish(Response.json({ content: 'Latest reply' })));
  expect(screen.queryByText('Previous reply')).toBeTruthy();
  expect(screen.getByText('Latest reply')).toBeTruthy();
  expect(paidFetch).toHaveBeenCalledTimes(2);
});

it('sends no scheduled chat retries after the workspace closes', async () => {
  vi.useFakeTimers();
  const paidFetch = vi.fn(async () => new Response(null, { status: 429 }));
  const view = render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={paidFetch}
    onTimestampClick={() => {}} />);
  await ask('Question');
  expect(paidFetch).toHaveBeenCalledOnce();
  view.unmount();
  await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
  expect(paidFetch).toHaveBeenCalledOnce();
});

it.each(['video', 'viewer'])('keeps chat history and late replies out of the next %s', async change => {
  let finish!: (response: Response) => void;
  const paidFetch = vi.fn()
    .mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(Response.json({ content: 'New answer' }));
  const video = (id: string) => <AIChat transcript={segments} topics={[]} videoId={change === 'video' ? id : 'abcdefghijk'}
    viewerId={change === 'viewer' ? id : 'reader'} paidFetch={paidFetch} onTimestampClick={() => {}} />;
  const view = render(video('abcdefghijk'));
  await ask('Old question');
  view.rerender(video('lmnopqrstuv'));
  await act(async () => finish(Response.json({ content: 'Old answer' })));
  expect(screen.queryByText('Old question')).toBeNull();
  expect(screen.queryByText('Old answer')).toBeNull();
  await ask('New question');
  const body = JSON.parse(paidFetch.mock.calls[1][1].body);
  expect(body).toMatchObject({ videoId: change === 'video' ? 'lmnopqrstuv' : 'abcdefghijk', chatHistory: [] });
  expect(screen.getByText('New answer')).toBeTruthy();
});

it('refreshes the image allowance when the viewer changes without losing the chat draft', async () => {
  const lookup = vi.fn()
    .mockResolvedValueOnce(Response.json({ remaining: 0 }))
    .mockResolvedValueOnce(Response.json({ remaining: 1 }))
    .mockResolvedValueOnce(Response.json({ remaining: 8 }));
  vi.stubGlobal('fetch', lookup);
  const chat = (viewerId?: string) => (
    <AIChat transcript={segments} topics={[]} videoId="abcdefghijk"
      onTimestampClick={() => {}} viewerId={viewerId} />
  );
  const view = render(chat());
  await act(async () => {});
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'My draft' } });
  await act(async () => view.rerender(chat('reader')));
  expect(screen.getByRole('button', { name: 'Generate cheatsheet image (1 left)' })).toBeTruthy();
  expect(screen.getByDisplayValue('My draft')).toBeTruthy();
  await act(async () => view.rerender(chat('other')));
  expect(screen.getByRole('button', { name: 'Generate cheatsheet image (8 left)' })).toBeTruthy();
  expect(lookup).toHaveBeenCalledTimes(3);
  expect(screen.queryByDisplayValue('My draft')).toBeNull();
});

it.each(['not JSON', 'null', '{"cached":false,"status":"found"}'])('a malformed cache reply never grants generation (%s)', async body => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response(body));
  render(<Home />);
  fireEvent.click(await screen.findByRole('button', { name: 'Submit video' }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Unable to check this video. Please try again.'));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(navigation.push).not.toHaveBeenCalled();
});

it('chat sends only prompt fields even when a valid highlight contains a long quote', async () => {
  const title = 'A'.repeat(120);
  const quote = { timestamp: '[00:01-00:20]', text: 'X'.repeat(15_000) };
  const topics = [{ id: 'id', title, description: 'The point', quote, duration: 20,
    segments: [{ text: quote.text, start: 0, end: 20 }] }];
  const paidFetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => Response.json({ content: 'Done' }));
  render(<AIChat transcript={segments} topics={topics} videoId="abcdefghijk" paidFetch={paidFetch}
    cachedSuggestedQuestions={['Tell me more?']} onTimestampClick={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Tell me more?' }));
  await screen.findByText('Done');
  const body = String(paidFetch.mock.calls[0][1]?.body);
  const parsed = JSON.parse(body);
  expect(chatRequestSchema.safeParse(parsed).success).toBe(true);
  expect(parsed.topics).toEqual([{ title, description: 'The point' }]);
  expect(body.length).toBeLessThan(500);
});

it.each([[], [null, '', '  '], [42]].map(values => ({ values })))('missing usable saved questions still shows local suggestions ($values)', async ({ values }) => {
  render(<Workspace cached={values as string[]} />);
  await screen.findByRole('button', { name: 'What evidence backs the main claim?' });
  expect(paid).not.toHaveBeenCalled();
});

it('a damaged optional question cannot add an error below a valid answer', async () => {
  const send = vi.fn(async () => Response.json({ content: 'Answer.' }));
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={send}
    cachedSuggestedQuestions={['First?', null] as string[]} onTimestampClick={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: 'First?' }));
  await screen.findByText('Answer.');
  await screen.findByRole('button', { name: 'What evidence backs the main claim?' });
  expect(send).toHaveBeenCalledTimes(1);
});

it('respects an inactive image plan even with credits remaining', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ canGenerate: false, remaining: 1, reason: 'SUBSCRIPTION_INACTIVE' }));
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" viewerId="viewer" onTimestampClick={vi.fn()} />);
  expect((await screen.findByRole('button', { name: 'Limit reached' })).hasAttribute('disabled')).toBe(true);
});

it('locks the chosen image options while working and honors a concurrent quota denial', async () => {
  const pending = Promise.withResolvers<Response>();
  const submit = vi.fn(() => pending.promise);
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk"
    viewerId="viewer" paidFetch={submit} onTimestampClick={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: /Generate cheatsheet image \(1 left\)/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
  expect(screen.getAllByRole('combobox').every(element => element.hasAttribute('disabled'))).toBe(true);
  await act(async () => {
    pending.resolve(Response.json({ reason: 'LIMIT_REACHED', remaining: 0 }, { status: 429 }));
  });
  expect(screen.getByRole('button', { name: 'Limit reached' }).hasAttribute('disabled')).toBe(true);
  expect(screen.queryByRole('button', { name: 'Generate' })).toBeNull();
});

it('keeps the original answer in place when a retry fails', async () => {
  const retry = Promise.withResolvers<Response>();
  const send = vi.fn().mockResolvedValueOnce(Response.json({ content: 'Original reply' })).mockReturnValueOnce(retry.promise);
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={send} onTimestampClick={vi.fn()} />);
  await ask('Question');
  await retryReply(0);
  expect(screen.getByText('Original reply')).toBeTruthy();
  await act(async () => { retry.resolve(Response.json({ error: 'Try again later' }, { status: 400 })); });
  expect(screen.getByText('Original reply')).toBeTruthy();
  expect(toast.error).toHaveBeenCalledWith('Try again later');
});

it('keeps suggestions attached to the latest turn after retrying a previous turn', async () => {
  let calls = 0;
  const send = vi.fn(async () => Response.json({ content: 'Answer ' + ++calls, followUpQuestions: ['Next ' + calls, 'More ' + calls] }));
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={send} onTimestampClick={vi.fn()} />);
  await ask('One');
  await ask('Two');
  await retryReply(0);
  expect(screen.getByText('Answer 3')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Next 2' })).toBeTruthy();
  expect(screen.queryByText('Next 3')).toBeNull();
});

it('never dispatches an early automatic retry against a server cooldown', async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => Response.json({ error: 'throttled' }, { status: 429, headers: { 'Retry-After': '120' } }));
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={send} onTimestampClick={vi.fn()} />);
  await ask('Question');
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(send).toHaveBeenCalledOnce();
  expect(screen.getByText(/temporarily unavailable/)).toBeTruthy();
});

it('releases a stalled top quotes request without another generation', async () => {
  vi.useFakeTimers();
  const send = vi.fn(() => new Promise<Response>(() => {}));
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={send} onTimestampClick={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /juciest quotes/ }));
  await act(async () => { await vi.advanceTimersByTimeAsync(305000); });
  expect(send).toHaveBeenCalledOnce();
  expect(screen.getByRole('textbox').hasAttribute('disabled')).toBe(false);
  expect(screen.getByText(/took too long/)).toBeTruthy();
});

it('keeps bracketed prose around a nested time link', async () => {
  const { ChatMessageComponent } = await import('@/components/chat-message');
  const jump = vi.fn();
  const message = {
    role: 'assistant' as const, id: 'one', timestamp: new Date(),
    content: 'See [the example [02:15]] and [this is text at 01:00]. See [01:20 — 01:45].',
  };
  const { TooltipProvider } = await import('@/components/ui/tooltip');
  const view = render(<TooltipProvider><ChatMessageComponent message={message} onTimestampClick={jump} /></TooltipProvider>);
  expect(view.container.textContent).toContain('See [the example ');
  expect(view.container.textContent).toContain('[this is text at 01:00]');
  fireEvent.click(screen.getByText('02:15'));
  expect(jump).toHaveBeenCalledWith(135);
  fireEvent.click(screen.getByText('01:20'));
  expect(jump).toHaveBeenCalledWith(80);
  expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
});

it('does not let a late sample override a subsequent submission', async () => {
  const pending = Promise.withResolvers<Response>();
  const lookup = vi.mocked(fetch).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(Response.json({ status: 'found', cached: true }));
  render(<Home />);
  fireEvent.click(screen.getByText('Sample'));
  await act(async () => { fireEvent.click(screen.getByText('Submit video')); });
  await act(async () => { pending.resolve(Response.json({ youtubeId: '12345678901' })); });
  expect(lookup.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(navigation.push).toHaveBeenCalledOnce();
  expect(navigation.push.mock.calls[0][0]).toContain('abcdefghijk');
});

it('does not route an invalid legacy video identifier', () => {
  navigation.search.set('v', '../settings');
  try {
    render(<Home />);
    expect(navigation.replace).not.toHaveBeenCalled();
  } finally { navigation.search.delete('v'); }
});

it('removes all handled login parameters in one navigation', () => {
  navigation.search = new URLSearchParams('auth=limit&auth_error=expired&keep=1');
  try {
    render(<StrictMode><Home /></StrictMode>);
    expect(navigation.replace).toHaveBeenCalled();
    for (const [url] of navigation.replace.mock.calls) expect(url).toBe('/?keep=1');
  } finally { navigation.search = new URLSearchParams(); }
});

it('drops damaged topic fields instead of crashing the chat tab', async () => {
  const topics = [{ title: 3 }, null, { title: 'One', description: 99 }] as unknown as React.ComponentProps<typeof AIChat>['topics'];
  const send = vi.fn().mockResolvedValue(Response.json({ content: 'Reply' }));
  render(<AIChat transcript={segments} topics={topics} videoId="abcdefghijk" paidFetch={send} onTimestampClick={() => {}} />);
  await ask('Question');
  expect(JSON.parse(send.mock.calls[0][1].body).topics).toEqual([{ title: 'One' }]);
});

it('keeps a good answer if the model returns a fallback on Retry', async () => {
  const send = vi.fn().mockResolvedValueOnce(Response.json({ content: 'First reply' }))
    .mockResolvedValueOnce(Response.json({ content: 'Unable to reply.', citations: [] }, { headers: { 'X-Chat-Fallback': '1' } }));
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={send} onTimestampClick={vi.fn()} />);
  await ask('Question');
  await retryReply(0);
  expect(screen.getByText('First reply')).toBeTruthy();
  expect(toast.error).toHaveBeenCalledWith('Unable to reply.');
  expect(send).toHaveBeenCalledTimes(2);
});

it('leaves a successful preset used when its retry fails', async () => {
  const send = vi.fn().mockResolvedValueOnce(Response.json({ quotesMarkdown: 'Original quote.' }))
    .mockResolvedValueOnce(Response.json({ error: 'Busy' }, { status: 400 }));
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={send} onTimestampClick={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /juciest quotes/ }));
  await screen.findByText('Original quote.');
  await retryReply(0);
  expect(screen.queryByRole('button', { name: /juciest quotes/ })).toBeNull();
  expect(screen.getByText('Original quote.')).toBeTruthy();
});

it('does not report a canceled retry to the next account', async () => {
  const send = vi.fn().mockResolvedValueOnce(Response.json({ content: 'Answer A' })).mockReturnValue(new Promise(() => {}));
  const chat = (viewerId: string) => <AIChat transcript={segments} topics={[]} videoId="abcdefghijk"
    viewerId={viewerId} paidFetch={send} onTimestampClick={vi.fn()} />;
  const view = render(chat('a'));
  await ask('One');
  await retryReply(0);
  await act(async () => view.rerender(chat('b')));
  expect(toast.error).not.toHaveBeenCalled();
});

it('keeps follow-ups on the latest answer when an image follows it', async () => {
  const send = vi.fn().mockResolvedValueOnce(Response.json({ content: 'Old reply' }))
    .mockResolvedValueOnce(Response.json({ imageUrl: 'data:image/png;base64,AA==', remaining: 0 }))
    .mockResolvedValueOnce(Response.json({ content: 'New reply', followUpQuestions: ['Latest?', 'Really?'] }));
  render(<AIChat transcript={segments} topics={[]} videoId="abcdefghijk" paidFetch={send} viewerId="reader" onTimestampClick={vi.fn()} />);
  await ask('One');
  fireEvent.click(await screen.findByRole('button', { name: /Generate cheatsheet image \(1 left\)/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
  await screen.findByText(/Your cheatsheet is ready/);
  await retryReply(0);
  expect(screen.getByText('New reply')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Latest?' })).toBeTruthy();
});
