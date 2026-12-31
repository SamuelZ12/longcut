"use client";

import React, { useEffect, useRef, useState } from "react";
import { Loader2, ArrowUp, Link, Sparkles } from "lucide-react";
import { cn, extractVideoId } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ModeSelector } from "@/components/mode-selector";
import { shouldForceSmartModeOnClient } from "@/lib/ai-providers/provider-config";
import type { TopicGenerationMode } from "@/lib/types";

interface UrlInputProps {
  onSubmit: (url: string, videoId: string) => void;
  mode: TopicGenerationMode;
  onModeChange: (mode: TopicGenerationMode) => void;
  onFeelingLucky?: () => void | Promise<void>;
  isFeelingLucky?: boolean;
}

export function UrlInput({
  onSubmit,
  mode,
  onModeChange,
  onFeelingLucky,
  isFeelingLucky = false,
}: UrlInputProps) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [isFocused, setIsFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const videoId = extractVideoId(url);

  // A link can be pasted into the server-rendered field before this code loads.
  useEffect(() => { setUrl(inputRef.current?.value ?? ""); }, []);

  const lucky = isFeelingLucky
    ? { label: "Feeling lucky...", Icon: Loader2, iconClass: "animate-spin", cursor: "cursor-wait" }
    : { label: "I'm feeling lucky", Icon: Sparkles, iconClass: "", cursor: "" };

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!videoId) return setError(url.trim() ? "Please enter a valid YouTube URL" : "Please enter a YouTube URL");
    setError("");
    onSubmit(url, videoId);
  }

  return (
    <form onSubmit={handleSubmit} className="w-full max-w-[615px]">
      <div className="flex flex-col gap-2">
        <Card
          className={cn(
            "relative flex flex-col items-start gap-6 self-stretch rounded-[22px] border border-[#f0f1f1] bg-white px-6 pt-6 pb-3 shadow-[2px_11px_40.4px_rgba(0,0,0,0.06)] transition-shadow",
            isFocused && "shadow-[2px_11px_40.4px_rgba(0,0,0,0.1)]",
            error && "ring-2 ring-destructive"
          )}
        >
          <div className="flex w-full items-center gap-2.5">
            <div className="w-5 flex items-center justify-end shrink-0">
              <Link className="h-5 w-5 text-[#989999]" strokeWidth={1.8} />
            </div>
            <input
              ref={inputRef}
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onFocus={() => setIsFocused(true)}
              onBlur={() => setIsFocused(false)}
              placeholder="Paste Youtube URL link here..."
              aria-label="YouTube URL"
              aria-invalid={!!error}
              aria-describedby={error ? "url-error" : undefined}
              className="flex-1 border-0 bg-transparent text-[14px] text-[#989999] placeholder:text-[#989999] focus:outline-none"
            />
          </div>

          <div className="flex w-full flex-wrap items-center gap-3">
            {!shouldForceSmartModeOnClient() && <ModeSelector value={mode} onChange={onModeChange} />}
            <div className="ml-auto flex items-center gap-2">
              {onFeelingLucky && (
                <Button
                  type="button"
                  variant="pill"
                  size="sm"
                  disabled={isFeelingLucky}
                  onClick={onFeelingLucky}
                  className={cn(
                    "h-7 rounded-full border border-[#efefef] bg-white px-3 text-[12px] font-semibold text-[#b3b4b4] shadow-none hover:bg-[#f7f7f7] disabled:bg-[#f5f5f5] disabled:text-[#a7a7a7]",
                    lucky.cursor
                  )}
                >
                  <lucky.Icon className={cn("mr-1.5 h-3 w-3", lucky.iconClass)} />
                  {lucky.label}
                </Button>
              )}
              <Button
                type="submit"
                aria-label="Analyze video"
                disabled={!url.trim()}
                size="icon"
                className={cn(
                  "h-7 w-7 shrink-0 rounded-full text-white transition-colors",
                  videoId
                    ? "bg-black hover:bg-black/80"
                    : "bg-[#B3B4B4] hover:bg-[#9d9e9e]",
                  "disabled:bg-[#B3B4B4] disabled:text-white disabled:opacity-100"
                )}
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        </Card>
        {error && (
          <p id="url-error" role="alert" className="text-xs text-destructive px-1">{error}</p>
        )}
      </div>
    </form>
  );
}
