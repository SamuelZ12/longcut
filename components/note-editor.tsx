"use client";

import { errorMessage } from '@/lib/error-message';
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { NoteInput } from "@/lib/types";
import { enhanceNoteQuote } from "@/lib/notes-client";
import { toast } from "sonner";
import { Send, Sparkles, Loader2, RotateCcw, Check, Clock } from "lucide-react";
import { formatDuration } from "@/lib/utils";

interface NoteEditorProps extends NoteInput {
  currentTime?: number;
  onSave: (note: NoteInput) => Promise<void> | void;
}

export function NoteEditor({ text, source, sourceId, metadata, currentTime, onSave }: NoteEditorProps) {
  const originalQuote = text.trim();
  const [quoteText, setQuoteText] = useState(originalQuote);
  const [pending, setPending] = useState<Promise<void> | void>();
  const saving = !!pending;
  const [additionalText, setAdditionalText] = useState("");
  const [enhancement, setEnhancement] = useState<AbortController | null>(null);
  const isEnhancing = !!enhancement;
  const [hasEnhanced, setHasEnhanced] = useState(false);
  const [capturedTimestamp, setCapturedTimestamp] = useState<number | null>(null);

  useEffect(() => {
    setEnhancement(null);
    setPending(undefined);
    setQuoteText(text.trim());
    setHasEnhanced(false);
    setAdditionalText("");
    setCapturedTimestamp(null);
  }, [text, source, sourceId, metadata]);

  // A cleanup result belongs to the exact text that was submitted.
  useEffect(() => () => enhancement?.abort(), [enhancement]);

  const timestampLabel = capturedTimestamp === null ? metadata?.timestampLabel : formatDuration(capturedTimestamp);

  function handleSave() {
    const snippet = quoteText.trim();
    const noteText = [snippet, additionalText.trim()].filter(Boolean).join("\n\n");
    if (!noteText) return toast.error("Nothing to save yet");

    const details = { ...metadata };
    if (capturedTimestamp !== null) {
      details.transcript = { start: capturedTimestamp };
      details.timestampLabel = timestampLabel;
    }
    details.selectedText = snippet || undefined;
    const request = onSave({ text: noteText, source, sourceId: sourceId ?? metadata?.chat?.messageId, metadata: details });
    setPending(request);
    void request?.catch(() => toast.error("Failed to save note"))
      .finally(() => setPending(current => current === request ? undefined : current));
  }

  async function handleEnhance() {
    const request = new AbortController();
    setEnhancement(request);
    try {
      const cleaned = await enhanceNoteQuote(quoteText.trim(), request.signal);
      request.signal.throwIfAborted();
      setQuoteText(cleaned);
      setHasEnhanced(true);
      toast.success("Selected text cleaned");
    } catch (error) {
      if (!request.signal.aborted) toast.error(errorMessage(error, "Failed to enhance note"));
    } finally {
      setEnhancement(current => current === request ? null : current);
    }
  }

  function handleResetQuote() {
    setEnhancement(null);
    setQuoteText(originalQuote);
    setHasEnhanced(false);
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!saving && !isEnhancing && e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
      e.preventDefault();
      handleSave();
    }
  };

  const hasQuote = originalQuote.length > 0;
  const enhancementDisabled = saving || isEnhancing || !quoteText.trim();

  return (
    <div className="relative rounded-xl bg-neutral-100 border border-[#ebecee] p-4 animate-in fade-in duration-200 w-full max-w-full">
      {hasQuote && (
        <>
          <div className="flex items-center justify-between text-[11px] uppercase tracking-[0.17em] text-muted-foreground/80 mb-1">
            <span>Selected Snippet</span>
            {hasEnhanced && !isEnhancing && (
              <span className="flex items-center gap-1 text-emerald-600 font-medium normal-case tracking-[0.05em]">
                <Check className="w-3 h-3" />
                Cleaned
              </span>
            )}
          </div>

          <div className="border-l-2 border-primary/40 bg-white/60 pl-3 pr-3 py-2 mb-3">
            <Textarea
              disabled={saving}
              value={quoteText}
              onChange={event => { setEnhancement(null); setQuoteText(event.target.value); }}
              onKeyDown={handleKeyDown}
              placeholder="Edit the snippet before saving"
              className="resize-none border-none bg-transparent px-1 py-0 text-sm text-foreground/90 leading-relaxed focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:border-none whitespace-pre-wrap break-words min-h-[72px]"
              aria-label="Selected snippet editor"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleEnhance}
              disabled={enhancementDisabled}
              className="h-7 rounded-full px-3 text-xs border-dashed border-slate-300 bg-white/50 text-slate-600 hover:bg-white hover:text-slate-900"
            >
              {isEnhancing ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                  Enhancing…
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5 mr-1.5" />
                  Enhance with AI
                </>
              )}
            </Button>
            {hasEnhanced ? (
              <button
                type="button"
                disabled={saving}
                onClick={handleResetQuote}
                className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
                Reset to original
              </button>
            ) : (
              <span className="text-[11px] text-muted-foreground">
                Removes filler words & typos
              </span>
            )}
          </div>
          <div className="text-[11px] uppercase tracking-[0.17em] text-muted-foreground/80 mb-1 mt-4">
            Your Note
          </div>
        </>
      )}

      <Textarea
        disabled={saving}
        value={additionalText}
        onChange={(e) => setAdditionalText(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={hasQuote ? "Add context or your own takeaway (optional)" : "Write a note..."}
        className="resize-none text-xs bg-transparent border-none focus-visible:ring-0 focus-visible:ring-offset-0 pr-12 min-h-[90px] px-2 py-2 max-w-full"
        rows={4}
        autoFocus={!hasQuote}
      />

      <div className="flex items-center justify-between mt-2">
         <Button
           type="button"
           variant="ghost"
           size="sm"
           disabled={saving}
           onClick={() => setCapturedTimestamp(currentTime ?? capturedTimestamp)}
           className="text-xs text-muted-foreground hover:text-primary gap-1 px-2 h-7"
         >
            <Clock className="w-3.5 h-3.5" />
            {timestampLabel ? `Timestamp: ${timestampLabel}` : "Capture Timestamp"}
         </Button>

         <Button
            type="button"
            disabled={saving || isEnhancing}
            onClick={handleSave}
            size="icon"
            className="rounded-full h-8 w-8 ml-auto"
         >
            <Send className="w-3.5 h-3.5" />
         </Button>
      </div>
    </div>
  );
}
