"use client";

import { useTranslatedLabels } from '@/lib/hooks/use-translated-labels';
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Loader2, Sparkles, X } from "lucide-react";
import { TranscriptSegment, TranslationRequestHandler } from "@/lib/types";
import { imageStyles } from "@/lib/schemas";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const aspectRatios = {
  "9:16": "Portrait 9:16",
  "3:4": "Portrait 3:4",
  "1:1": "Square 1:1",
  "4:3": "Landscape 4:3",
  "16:9": "Widescreen 16:9",
  "21:9": "Cinematic 21:9",
};

interface ImageCheatsheetCardProps {
  paidFetch?: typeof fetch;
  transcript: TranscriptSegment[];
  videoId: string;
  videoTitle?: string;
  videoAuthor?: string;
  isAuthenticated?: boolean;
  onRequestSignIn?: () => void;
  onImageGenerated: (url: string) => void;
  selectedLanguage?: string | null;
  onRequestTranslation?: TranslationRequestHandler;
}

const labelKey = (key: string, language: string) => `ui_cheatsheet:${key}:${language}`;
const DEFAULT_LABELS = {
  generateCheatsheetImage: "Generate cheatsheet image",
  generatingCheatsheet: "Generating cheatsheet...",
  selectAspectRatioStyle: "Select aspect ratio & style",
  limitReached: "Limit reached",
  aspectRatio: "Aspect ratio",
  style: "Style",
  generate: "Generate",
  cancel: "Cancel",
  left: "left",
};

type Stage = "ready" | "checking" | "configuring" | "generating";

export function ImageCheatsheetCard({
  paidFetch = fetch,
  transcript,
  videoId,
  videoTitle,
  videoAuthor,
  isAuthenticated,
  onRequestSignIn,
  onImageGenerated,
  selectedLanguage,
  onRequestTranslation,
}: ImageCheatsheetCardProps) {
  const lifetime = useRef<AbortSignal | null>(null);
  const [stage, setStage] = useState<Stage>("ready");
  const isGenerating = stage === "generating";
  const isConfiguring = stage === "configuring" || isGenerating;
  const [remaining, setRemaining] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aspectRatio, setAspectRatio] = useState<string>("9:16");
  const [style, setStyle] = useState<string>("neo-brutalism");

  const labels = useTranslatedLabels(DEFAULT_LABELS, selectedLanguage, onRequestTranslation, labelKey);
  const limitReached = !!isAuthenticated && remaining !== null && remaining <= 0;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    lifetime.current = signal;
    setStage("checking");
    fetch("/api/image-limit", { signal })
      .then(response => response.ok ? response.json() : null)
      .catch(error => { if (!signal.aborted) console.error("Failed to fetch image limit", error); })
      .then(data => {
        if (signal.aborted) return;
        const balance = typeof data?.remaining === "number" ? data.remaining : null;
        setRemaining(data?.canGenerate === false ? 0 : balance);
        setStage("ready");
      });
    return () => controller.abort();
  }, []);

  async function configure(generate: boolean) {
    if (!isAuthenticated) {
      onRequestSignIn?.();
      setStage("ready");
      return;
    }
    if (!transcript?.length) {
      setError("Transcript is required before generating an image.");
      return;
    }
    setError(null);
    if (!generate) return setStage("configuring");

    const signal = lifetime.current;
    setStage("generating");
    let next: Stage = "configuring";
    try {
      const response = await paidFetch("/api/generate-image", {
        method: "POST", signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId, transcript, videoTitle, videoAuthor, aspectRatio, style }),
      });
      const data = await response.json();
      signal?.throwIfAborted();
      if (!response.ok) {
        if (data?.reason === 'LIMIT_REACHED' || data?.reason === 'SUBSCRIPTION_INACTIVE') {
          setRemaining(0);
          next = "ready";
        }
        const message = [data?.message, data?.error].find(value => typeof value === "string")
          ?? "Failed to generate image.";
        setError(message);
        toast.error(message);
        return;
      }
      if (typeof data.imageUrl !== "string") {
        setError("No image was returned. Please try again.");
        return;
      }
      if (typeof data.remaining === "number" || data.remaining === null) setRemaining(data.remaining);
      onImageGenerated(data.imageUrl);
      toast.success("Cheatsheet image generated");
      next = "ready";
    } catch (error) {
      if (signal?.aborted) return;
      console.error("Error generating image", error);
      setError("Failed to generate image. Please try again.");
      toast.error("Failed to generate image");
    } finally {
      setStage(next);
    }
  }

  const readyLabel = !isAuthenticated || remaining === null
    ? labels.generateCheatsheetImage
    : `${labels.generateCheatsheetImage} (${remaining} ${labels.left})`;
  const trigger = {
    ready: { disabled: limitReached, text: limitReached ? labels.limitReached : readyLabel },
    checking: { disabled: true, text: isAuthenticated ? labels.generatingCheatsheet : readyLabel },
    configuring: { disabled: limitReached, text: labels.selectAspectRatioStyle },
    generating: { disabled: true, text: labels.generatingCheatsheet },
  }[stage];

  const fields = [
    { label: labels.aspectRatio, placeholder: "Choose aspect ratio", options: aspectRatios, value: aspectRatio, set: setAspectRatio },
    { label: labels.style, placeholder: "Choose style", options: imageStyles, value: style, set: setStyle },
  ];

  return (
    <div className="flex w-full flex-col items-end gap-2">
      <Button
        variant="pill"
        size="sm"
        className="self-end w-fit h-auto max-w-full sm:max-w-[80%] justify-start text-left whitespace-normal break-words leading-snug py-2 px-4 transition-colors hover:bg-neutral-100"
        onClick={() => configure(false)}
        disabled={trigger.disabled}
      >
        {isGenerating ? (
          <Loader2 className="h-4 w-4 animate-spin mr-2 flex-shrink-0" />
        ) : (
          <Sparkles className="h-4 w-4 mr-2 flex-shrink-0" />
        )}
        {trigger.text}
      </Button>

      {isConfiguring && (
        <div className="w-full max-w-[80%] self-end rounded-[18px] border border-neutral-200 bg-white p-3 shadow-[0_8px_0_#00000012]">
          <div className="grid gap-3">
            {fields.map(({ label, placeholder, options, value, set }) => (
              <div className="flex flex-col gap-1" key={placeholder}>
                <Label className="text-[11px] text-neutral-600">{label}</Label>
                <Select disabled={isGenerating} value={value} onValueChange={set}>
                  <SelectTrigger className="h-9 text-xs bg-white">
                    <SelectValue placeholder={placeholder} />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(options).map(([code, text]) => (
                      <SelectItem key={code} value={code}>{text}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2 mt-3">
            <Button size="sm" className="h-8 px-3" onClick={() => configure(true)} disabled={isGenerating}>
              {isGenerating && <Loader2 className="h-3.5 w-3.5 animate-spin mr-2" />}
              {labels.generate}
            </Button>
            <Button size="sm" variant="ghost" className="h-8 px-3"
              onClick={() => setStage("ready")} disabled={isGenerating}>
              {labels.cancel}
            </Button>
          </div>
        </div>
      )}

      {error && (
        <div className="w-full max-w-[80%] self-end rounded-lg bg-red-50 px-3 py-2 text-[11px] font-medium text-red-700 flex items-start gap-2">
          <span className="flex-1">{error}</span>
          <button
            onClick={() => setError(null)}
            className="text-red-700 hover:text-red-900"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
    </div>
  );
}
