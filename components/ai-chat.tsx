"use client";

import { stringValue } from '@/lib/fields';
import { toast } from 'sonner';
import { errorMessage } from '@/lib/error-message';
import { useState, useRef, useEffect, useCallback, Fragment, useMemo, useImperativeHandle, type Ref } from "react";
import { z } from "zod";
import { TOPIC_TITLE_LIMIT, TOPIC_DESCRIPTION_LIMIT, CHAT_HISTORY_LIMIT, chatFollowUpQuestionsSchema, citationSchema } from '@/lib/schemas';
import { postJson, type AnalysisFlow } from '@/lib/analysis-dependency-client';
import { requestAnalysisIntent } from '@/lib/initial-analysis-client';
import { AbortManager, AI_GENERATION_TIMEOUT_MS, awaitWithSignal, requestDeadline, resolveWhileActive } from '@/lib/promise-utils';
import { ChatMessage, TranscriptSegment, Topic, Citation, NoteInput, VideoInfo, TranslationRequestHandler } from "@/lib/types";
import { SelectionActions, type ExplainSelection } from "@/components/selection-actions";
import { ChatMessageComponent } from "./chat-message";
import { ImageCheatsheetCard } from "@/components/image-cheatsheet-card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Send, Loader2 } from "lucide-react";
import { buildSuggestedQuestionFallbacks, questionList } from "@/lib/suggested-question-fallback";
import { useTranslatedLabels } from "@/lib/hooks/use-translated-labels";

const presets = {
  keytakeaways: "What are the key takeaways?",
  topquotes: "What are the juciest quotes?",
};
type Preset = keyof typeof presets;
type Question = { prompt: string; display?: string; preset?: Preset };
type Prompt = { question: Question; historyLength: number };
type Message = ChatMessage & { replyTo?: Prompt };
const presetError: Record<Preset, string> = {
  topquotes: 'Failed to generate top quotes.',
  keytakeaways: 'Failed to generate takeaways.',
};
const presetKey = (key: Preset, language: string) => `chat-preset-${key}-${language}`;

function normalizeBracketTimestamps(text: string): string {
  return text.replace(/\((\d{1,4}:\d{2}(?::\d{2})?(?:\s*,\s*\d{1,4}:\d{2}(?::\d{2})?)*)\)/g, (_, group) => {
    const parts = group.split(/\s*,\s*/);
    return parts.map((part: string) => `[${part}]`).join(', ');
  });
}

const chatApiResponseSchema = z.object({
  content: z.string().min(1, "Empty response received"),
  citations: z.array(citationSchema).optional(),
  followUpQuestions: chatFollowUpQuestionsSchema,
});

type Reply = z.infer<typeof chatApiResponseSchema>;

const summaryResponseSchema = z.union([
  z.object({ summaryContent: z.string().min(1) }),
  z.object({ summary: z.string().min(1) }),
]);

interface AIChatProps {
  explainRef?: Ref<ExplainSelection>;
  paidFetch?: typeof fetch;
  transcript: TranscriptSegment[];
  topics: Topic[];
  videoId: string;
  videoTitle?: string;
  videoInfo?: VideoInfo | null;
  onTimestampClick: (seconds: number, citation?: Citation) => void;
  cachedSuggestedQuestions?: string[] | null;
  onSaveNote?: (payload: NoteInput) => Promise<void>;
  onTakeNoteFromSelection?: (payload: NoteInput) => void;
  selectedLanguage?: string | null;
  onRequestTranslation?: TranslationRequestHandler;
  viewerId?: string;
  onRequestSignIn?: () => void;
}

function useTranslatedQuestions(
  questions: string[], prefix: string, language: AIChatProps['selectedLanguage'], translate: AIChatProps['onRequestTranslation'],
) {
  const [translated, setTranslated] = useState<{ source: string[]; language: string; labels: string[] }>();
  useEffect(() => {
    if (!language || !translate || !questions.length) return;
    const requests = questions.map(text =>
      translate(text, `${prefix}-${language}-${text}`).catch(() => text)
    );
    return resolveWhileActive(Promise.all(requests), questions, labels =>
      setTranslated({ source: questions, language, labels }));
  }, [questions, prefix, language, translate]);
  if (!language || !translate) return questions;
  // The index passed by a button must still refer to its own prompt.
  return translated?.source === questions && translated.language === language ? translated.labels : [];
}

function followUps(exclude: string[], generated: string[] = []) {
  const seen = new Set(exclude.map(text => text.trim().toLowerCase()));
  const fresh = generated.filter(text => !seen.has(text.toLowerCase()));
  return [...fresh, ...buildSuggestedQuestionFallbacks(2, seen, fresh)].slice(0, 2);
}

async function parseChat(response: Response) {
  const text = await response.text();
  if (response.status === 429 || response.status === 503) throw new Error('Service temporarily unavailable');
  if (!text && response.ok) throw new Error('Empty response received from chat service.');
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    if (response.ok) throw new Error('Received malformed data from chat service.');
  }
  if (!response.ok || (data && typeof data === 'object' && 'error' in data)) {
    const fallback = response.ok ? 'Chat service returned an error.' : `Failed to get response (${response.status})`;
    const field = (value: unknown) => response.ok || typeof value === 'string' ? value : '';
    const message = [field(data?.error) || field(data?.message), field(data?.details)].filter(Boolean).join(': ').trim();
    throw new Error(message || fallback);
  }
  if (response.headers.has('X-Chat-Fallback')) throw new Error(data.content);
  return chatApiResponseSchema.parse(data);
}

const timeoutMessage = 'The request took too long to process. Please try again with a simpler question.';
const retryMessages = [
  ['temporarily unavailable', 'The AI service is temporarily unavailable. Please try again in a moment.'],
  ['Empty response', "I couldn't generate a proper response. Please try rephrasing your question."],
] as const;

async function chatReply(paidFetch: typeof fetch, body: string, attempt: number, signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted();
    const { signal: deadline, close } = requestDeadline(30_000, signal);
    try {
      const response = await awaitWithSignal(paidFetch('/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: deadline,
      }), deadline);
      // A server cooldown takes precedence over the short automatic retry loop.
      if (response.headers.has('Retry-After')) attempt = 2;
      const { content, citations = [], followUpQuestions } = await awaitWithSignal(parseChat(response), deadline);
      return { content: normalizeBracketTimestamps(content), citations, followUpQuestions };
    } catch (error) {
      signal.throwIfAborted();
      // A timeout cannot establish whether the server already started generating the answer.
      if (deadline.aborted) throw new Error(timeoutMessage);
      const message = errorMessage(error, '');
      const retryMessage = error instanceof Error && error.name === 'AbortError'
        ? timeoutMessage : retryMessages.find(([phrase]) => message.includes(phrase))?.[1];
      if (!retryMessage) throw new Error(message || 'Sorry, I encountered an error processing your request.');
      if (attempt >= 2) throw new Error(retryMessage);
    } finally {
      close();
    }
    attempt++;
    await new Promise(resolve => setTimeout(resolve, 1500 * attempt));
  }
}

export function AIChat(props: AIChatProps) {
  // A guest keeps their draft when signing in. Leaving a signed-in account clears everything.
  const [owner, setOwner] = useState({ id: props.viewerId, session: 0 });
  if (props.viewerId !== owner.id) {
    setOwner({ id: props.viewerId, session: owner.id ? owner.session + 1 : owner.session });
  }
  return <Conversation key={`${props.videoId}:${owner.session}`} {...props} />;
}

function Conversation({
  explainRef,
  paidFetch = fetch,
  transcript,
  topics,
  videoId,
  videoTitle,
  videoInfo,
  onTimestampClick,
  cachedSuggestedQuestions,
  onSaveNote,
  onTakeNoteFromSelection,
  selectedLanguage,
  onRequestTranslation,
  viewerId,
  onRequestSignIn
}: AIChatProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const lastId = useRef(0);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [suggestedQuestions, setSuggestedQuestions] = useState<string[]>([]);
  const [followUp, setFollowUp] = useState({ anchor: '', questions: [] as string[] });
  const [asked, setAsked] = useState(new Set<Preset>());
  const dismissed = useRef(new Set<string>());
  const [requests] = useState(() => new AbortManager());
  const chatMessagesContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  const isComposingRef = useRef(false);
  const compositionTimeoutRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const chatTopics = useMemo(() => topics.filter(topic => stringValue(topic?.title)).map(({ title, description }) => ({
    title: title.slice(0, TOPIC_TITLE_LIMIT), description: stringValue(description)?.slice(0, TOPIC_DESCRIPTION_LIMIT),
  })), [topics]);

  useEffect(() => () => requests.cleanup(), [requests]);

  useEffect(() => {
    const viewport = scrollViewportRef.current;
    if (!viewport) return;
    if (messages.length <= 1) viewport.scrollTop = viewport.scrollHeight;
    else viewport.scrollTo({ top: viewport.scrollHeight, behavior: 'smooth' });
  }, [messages.length]);

  const cached = useMemo(() => questionList(cachedSuggestedQuestions), [cachedSuggestedQuestions]);
  useEffect(() => {
    if (cached.length) setSuggestedQuestions(cached);
  }, [cached]);

  useEffect(() => {
    if (transcript.length && !suggestedQuestions.length && !cached.length) {
      setSuggestedQuestions(buildSuggestedQuestionFallbacks(3, dismissed.current));
    }
  }, [transcript, cached, suggestedQuestions.length]);

  const labels = useTranslatedLabels(presets, selectedLanguage, onRequestTranslation, presetKey);
  const displayedSuggestedQuestions = useTranslatedQuestions(
    suggestedQuestions, `chat-suggested-question-${videoId}`, selectedLanguage, onRequestTranslation,
  );
  const displayedFollowUpQuestions = useTranslatedQuestions(
    followUp.questions, `chat-followup-${videoId}`, selectedLanguage, onRequestTranslation,
  );

  const presetReply = useCallback(async (name: Preset, signal: AbortSignal) => {
    const video = {
      title: videoInfo?.title ?? videoTitle ?? 'Untitled video',
      author: videoInfo?.author, description: videoInfo?.description,
    };
    const language = selectedLanguage && { targetLanguage: selectedLanguage };
    async function request(url: string, flow?: AnalysisFlow) {
      const response = await paidFetch(url, postJson({
        transcript, videoInfo: video, ...(flow && { videoId }), ...language,
      }, signal, flow));
      if (response.ok) return response.json();
      const data = await response.json().catch(() => ({}));
      throw new Error(stringValue(data.error) ?? presetError[name]);
    }

    if (name === 'topquotes') {
      const { quotesMarkdown } = await request('/api/top-quotes');
      if (typeof quotesMarkdown !== 'string' || !quotesMarkdown.trim()) {
        throw new Error('No quotes were returned. Please try again.');
      }
      return quotesMarkdown;
    }

    const flowId = await requestAnalysisIntent(videoId, signal);
    signal.throwIfAborted();
    const data = summaryResponseSchema.parse(await request('/api/generate-summary', { videoId, flowId }));
    return normalizeBracketTimestamps('summaryContent' in data ? data.summaryContent : data.summary);
  }, [paidFetch, selectedLanguage, transcript, videoId, videoInfo, videoTitle]);

  const send = useCallback(async (question: Question, retry?: { index: number; historyLength: number }) => {
    const { prompt, display = prompt, preset } = question;
    if (isLoading || !prompt) return;
    if (preset && (!transcript.length || (!retry && asked.has(preset)))) return;
    const historyLength = retry?.historyLength ?? messages.length;
    function nextId() {
      lastId.current = Math.max(Date.now(), lastId.current + 1);
      return String(lastId.current);
    }
    function reply(content: string, citations?: Citation[]) {
      const message: Message = {
        id: nextId(), role: 'assistant', content, citations, timestamp: new Date(),
        replyTo: { question, historyLength },
      };
      setMessages(previous => {
        const next = previous.slice();
        next.splice(retry?.index ?? next.length, 1, message);
        return next;
      });
      return message.id;
    }

    if (preset) setAsked(previous => new Set(previous).add(preset));
    if (!retry) {
      const message: Message = { id: nextId(), role: 'user', content: display, timestamp: new Date() };
      setMessages(previous => [...previous, message]);
      if (!preset) setInput('');
    }
    setIsLoading(true);
    const request = requests.createController('reply', preset && AI_GENERATION_TIMEOUT_MS, new Error(timeoutMessage));
    try {
      const answer: Reply = preset
        ? { content: await awaitWithSignal(presetReply(preset, request.signal), request.signal) }
        : await chatReply(paidFetch, JSON.stringify({
            message: prompt, transcript, topics: chatTopics, videoId,
            chatHistory: messages.slice(Math.max(0, historyLength - CHAT_HISTORY_LIMIT), historyLength)
              .map(({ role, content }) => ({ role, content })),
            ...(selectedLanguage && { targetLanguage: selectedLanguage }),
          }), retry ? 1 : 0, request.signal);
      const id = reply(answer.content, answer.citations);
      if (!retry || retry.index === messages.length - 1 || messages[retry.index].id === followUp.anchor) {
        const exclude = [...dismissed.current, ...suggestedQuestions, ...followUp.questions, prompt];
        setFollowUp({ anchor: id, questions: followUps(exclude, answer.followUpQuestions) });
      }
    } catch (error) {
      if (request.signal.reason?.name === 'AbortError') return;
      setAsked(asked);
      const fallback = presetError[preset ?? 'keytakeaways'];
      const content = errorMessage(error, `${fallback} Please try again.`);
      if (retry) toast.error(content);
      else reply(content);
    } finally {
      request.abort();
      setIsLoading(false);
    }
  }, [requests, isLoading, transcript, asked, presetReply, paidFetch, chatTopics, videoId, messages,
    selectedLanguage, suggestedQuestions, followUp]);

  const explain: ExplainSelection = ({ text }) => {
    void send({ prompt: `Explain "${text}"` });
  };
  useImperativeHandle(explainRef, () => explain);

  function questionButtons(prompts: string[], labels: string[], update: (remaining: string[]) => void) {
    if (!labels.length) return null;
    function choose(display: string, index: number) {
      const prompt = prompts[index];
      if (prompt) {
        dismissed.current.add(prompt);
        update(prompts.filter((_, i) => i !== index));
      }
      void send({ prompt: prompt || display, display });
    }
    return (
      <div className="flex w-full flex-col items-end gap-2">
        {labels.map((label, index) => (
          <Button key={`${label}-${index}`} variant="pill" size="sm"
            className="self-end w-fit h-auto max-w-full sm:max-w-[80%] justify-start text-left whitespace-normal break-words leading-snug py-2 px-4 transition-colors hover:bg-neutral-100"
            onClick={() => choose(label, index)} disabled={isLoading}>
            {label}
          </Button>
        ))}
      </div>
    );
  }

  function handleKeyDown(event: React.KeyboardEvent) {
    if (event.key !== 'Enter' || event.shiftKey || isComposingRef.current ||
        event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    event.preventDefault();
    void send({ prompt: input.trim() });
  }

  const handleRetry = useCallback((messageId: string) => {
    const index = messages.findIndex(message => message.id === messageId);
    const original = messages[index]?.replyTo;
    if (original) void send(original.question, { index, historyLength: original.historyLength });
  }, [messages, send]);

  function handleImageGenerated(imageUrl: string) {
    setMessages(previous => [...previous, {
      id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`,
      role: 'assistant',
      content: '✨ Your cheatsheet is ready!',
      imageUrl,
      timestamp: new Date(),
    }]);
    setTimeout(() => messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 100);
  }

  return (
    <TooltipProvider skipDelayDuration={0} disableHoverableContent={false}>
      <div className="w-full h-full flex flex-col">
        <ScrollArea className="flex-1 px-6" viewportRef={scrollViewportRef}>
          <div className="space-y-3.5 pt-3">
            <div className="flex w-full flex-col items-end gap-2">
              <ImageCheatsheetCard
                key={viewerId}
                paidFetch={paidFetch}
                transcript={transcript}
                videoId={videoId}
                videoTitle={videoTitle}
                videoAuthor={videoInfo?.author}
                isAuthenticated={!!viewerId}
                onRequestSignIn={onRequestSignIn}
                onImageGenerated={handleImageGenerated}
                selectedLanguage={selectedLanguage}
                onRequestTranslation={onRequestTranslation}
              />
              {(Object.keys(presets) as Preset[]).filter(name => !asked.has(name)).map(name => (
                <Button
                  key={name}
                  variant="pill"
                  size="sm"
                  onClick={() => send({ prompt: presets[name], display: labels[name], preset: name })}
                  disabled={isLoading || !transcript.length}
                  className="self-end w-fit max-w-full sm:max-w-[80%] h-auto justify-start text-left whitespace-normal break-words leading-snug py-2 px-4 transition-colors hover:bg-neutral-100"
                >
                  {labels[name]}
                </Button>
              ))}
              {questionButtons(suggestedQuestions, displayedSuggestedQuestions, setSuggestedQuestions)}
            </div>
            <div ref={chatMessagesContainerRef}>
              <SelectionActions
                containerRef={chatMessagesContainerRef}
                onExplain={explain}
                onTakeNote={onTakeNoteFromSelection}
                source="chat"
              />
              {messages.map((message) => {
                const showFollowUps = followUp.questions.length > 0 && message.id === followUp.anchor;
                return (
                  <Fragment key={message.id}>
                    <ChatMessageComponent
                      message={message}
                      onTimestampClick={onTimestampClick}
                      onRetry={message.replyTo && handleRetry}
                      onSaveNote={onSaveNote}
                    />
                    {showFollowUps && (
                      <div className="mt-3">
                        {questionButtons(followUp.questions, displayedFollowUpQuestions, questions =>
                          setFollowUp({ ...followUp, questions }))}
                      </div>
                    )}
                  </Fragment>
                );
              })}
            </div>
            {isLoading && (
              <div className="flex items-center gap-2 mb-3">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-muted-foreground" />
                <p className="text-xs text-muted-foreground">Thinking...</p>
              </div>
            )}
            <div ref={messagesEndRef} className="pb-24" />
          </div>
        </ScrollArea>
        <div className="px-6 pt-[18px] pb-6">
          <div className="relative">
            <Textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              onCompositionStart={() => {
                clearTimeout(compositionTimeoutRef.current);
                isComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                // Some IMEs confirm the selection before dispatching the same Enter key.
                compositionTimeoutRef.current = setTimeout(() => { isComposingRef.current = false; }, 0);
              }}
              placeholder="Ask about the video..."
              className="resize-none rounded-[20px] text-xs bg-neutral-100 border-[#ebecee] pr-11"
              rows={2}
              disabled={isLoading}
            />
            <Button
              onClick={() => send({ prompt: input.trim() })}
              disabled={!input.trim() || isLoading}
              size="icon"
              className="absolute right-2 bottom-2 rounded-full h-8 w-8"
            >
              {isLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
            </Button>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}
