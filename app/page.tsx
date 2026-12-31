"use client";

import { errorMessage } from '@/lib/error-message';
import { Suspense, useEffect, useRef, useState } from "react";
import { authErrorText, pendingVideo, takeSessionValue } from '@/lib/video-session';
import { requestAnalysisIntent, storeAnalysisIntent } from '@/lib/initial-analysis-client';
import { savedProgress } from '@/lib/analysis-dependency-client';
import { awaitWithSignal, requestDeadline } from '@/lib/promise-utils';
import Image from "next/image";
import { useRouter, useSearchParams } from "next/navigation";
import { UrlInput } from "@/components/url-input";
import { Card } from "@/components/ui/card";
import { toast } from "sonner";
import { AuthModal } from "@/components/auth-modal";
import { useModePreference } from "@/lib/hooks/use-mode-preference";

function withQuery(path: string, params: URLSearchParams) {
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

function analysisUrl(id: string, url?: string | null, params?: Record<string, string>) {
  const query = new URLSearchParams(params);
  if (url) query.set("url", url);
  return withQuery(`/analyze/${id}`, query);
}

type Login = { videoId: string | null; trigger?: 'signup' | 'manual' } | null;

// Reading the query makes everything up to its Suspense boundary wait for JavaScript,
// so it stays apart from the page content.
function HomeQuery({ setLogin }: { setLogin: (login: Login) => void }) {
  const router = useRouter();
  const search = useSearchParams();
  const authPromptHandled = useRef(false);

  useEffect(() => {
    const params = new URLSearchParams(search);
    const id = search.get("v");
    if (search.get("auth") === "limit" && !authPromptHandled.current) {
      authPromptHandled.current = true;
      toast.error(takeSessionValue("limitRedirectMessage") || "You've used your free preview. Sign in to keep going.");
      setLogin({ videoId: pendingVideo() });
    }
    params.delete("auth", "limit");

    if (search.get("auth") === "signup") {
      setLogin({ videoId: null, trigger: 'signup' });
      params.delete("auth");
    }

    const error = search.get("auth_error");
    if (search.get("auth_status") === "link_expired") {
      toast.info("Your verification link has expired or was already used. Please try signing in.", { duration: 5000 });
      setLogin({ videoId: pendingVideo() });
      params.delete("auth_status");
    } else if (search.get("auth_status") === "sign_in") {
      toast.info("Please sign in to continue. If you were confirming your email, that part is done.", { duration: 8000 });
      setLogin({ videoId: pendingVideo(), trigger: 'manual' });
      params.delete("auth_status");
    } else if (error) {
      toast.error(authErrorText(error));
      params.delete("auth_error");
    }

    if (id && /^[\w-]{11}$/.test(id)) {
      const cached = search.get("cached") === "true" ? { cached: "true" } : undefined;
      router.replace(analysisUrl(id, search.get("url"), cached), { scroll: false });
    } else if (params.toString() !== search.toString()) {
      router.replace(withQuery("/", params), { scroll: false });
    }
  }, [router, search, setLogin]);

  return null;
}

export default function Home() {
  const router = useRouter();
  const [login, setLogin] = useState<Login>(null);
  const [isFeelingLucky, setIsFeelingLucky] = useState(false);
  const { mode, setMode } = useModePreference();
  const active = useRef<ReturnType<typeof requestDeadline> | null>(null);

  useEffect(() => () => {
    active.current?.close();
    active.current = null;
  }, []);

  async function navigate(resolve: (signal: AbortSignal) => Promise<string>, lucky = false) {
    active.current?.close();
    const job = requestDeadline(10_000, undefined,
      new DOMException('Starting analysis timed out. Please submit the video again.', 'TimeoutError'));
    active.current = job;
    setIsFeelingLucky(lucky);
    try {
      const url = await awaitWithSignal(resolve(job.signal), job.signal);
      job.signal.throwIfAborted();
      router.push(url);
    } catch (error) {
      if (active.current === job) toast.error(job.signal.reason?.message ?? errorMessage(error, 'Unable to start analysis.'));
    } finally {
      job.close();
      if (active.current === job) setIsFeelingLucky(false);
    }
  }

  function handleSubmit(url: string, videoId: string) {
    return navigate(async signal => {
      const progress = await savedProgress(url, signal);
      if (progress !== 'analyzed') {
        const intent = await requestAnalysisIntent(videoId, signal).catch(error => {
          signal.throwIfAborted();
          // Saved captions stay open to everyone, whatever their allowance.
          if (!progress) throw error;
        });
        signal.throwIfAborted();
        if (intent) storeAnalysisIntent(videoId, intent);
      }
      return analysisUrl(videoId, url);
    });
  }

  function handleFeelingLucky() {
    return navigate(async signal => {
      const response = await fetch("/api/random-video", { signal });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) {
        const message = typeof data?.error === "string" && data.error.trim() && data.error;
        throw new Error(message || "Failed to load a sample video. Please try again.");
      }
      if (!data.youtubeId) throw new Error("No sample video is available right now. Please try again.");
      return analysisUrl(data.youtubeId, data.url, { cached: "true", source: "lucky" });
    }, true);
  }

  return (
    <>
      <Suspense fallback={null}>
        <HomeQuery setLogin={setLogin} />
      </Suspense>
      <div className="flex min-h-screen items-center justify-center bg-white">
        <div className="mx-auto flex w-full max-w-[660px] -translate-y-[5vh] transform flex-col items-center gap-9 px-6 py-16 text-center sm:py-24">
          <header className="flex flex-col items-center gap-4">
            <div className="flex items-center gap-3">
              <h1 className="text-[21px] font-bold tracking-tight text-[#787878]">LongCut</h1>
            </div>
            <p className="text-[14px] leading-[15px] text-[#787878]">
              The best way to learn from long videos.
            </p>
          </header>
          <div className="flex w-full flex-col items-center gap-9">
            <UrlInput
              onSubmit={handleSubmit}
              mode={mode}
              onModeChange={setMode}
              onFeelingLucky={handleFeelingLucky}
              isFeelingLucky={isFeelingLucky}
            />

            <Card className="relative flex w-[425px] max-w-full flex-col gap-2.5 overflow-hidden rounded-[22px] border border-[#f0f1f1] bg-white p-6 text-left shadow-[2px_11px_40.4px_rgba(0,0,0,0.06)]">
              <div className="relative z-10 flex flex-col gap-2.5">
                <h3 className="text-[14px] font-medium leading-[15px] text-[#5c5c5c]">
                  Don&apos;t take the shortcut.
                </h3>
                <p className="max-w-[70%] text-[14px] leading-[1.5] text-[#8d8d8d]">
                  LongCut doesn&apos;t summarize. We show you where to look instead. Find the highlights. Take notes. Ask questions.
                </p>
              </div>
              <div className="pointer-events-none absolute right-[10px] top-[-00px] h-[110px] w-[110px]">
                <div className="absolute inset-0 overflow-hidden rounded-full opacity-100 [mask-image:radial-gradient(circle,black_30%,transparent_65%)]">
                  <Image
                    src="/gradient_person.jpg"
                    alt="Gradient silhouette illustration"
                    fill
                    sizes="100px"
                    className="object-cover"
                  />
                </div>
              </div>
            </Card>
          </div>
        </div>
      </div>
      <AuthModal
        open={!!login}
        onOpenChange={open => { if (!open) setLogin(null); }}
        trigger={login?.trigger ?? "generation-limit"}
        currentVideoId={login?.videoId}
        onSuccess={() => { if (login?.videoId) router.push(analysisUrl(login.videoId)); }}
      />
    </>
  );
}
