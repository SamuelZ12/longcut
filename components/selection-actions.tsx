"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { NoteInput, NoteMetadata, NoteSource } from "@/lib/types";
import { cn } from "@/lib/utils";

export type ExplainSelection = (selection: NoteInput) => void;

interface SelectionActionsProps {
  containerRef: React.RefObject<HTMLElement | null>;
  onExplain: ExplainSelection;
  onTakeNote?: (payload: NoteInput) => void;
  getMetadata?: (range: Range) => NoteMetadata | undefined | null;
  source: NoteSource;
}

function readSelection({ containerRef, getMetadata, source }: Pick<SelectionActionsProps, "containerRef" | "getMetadata" | "source">) {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!containerRef.current?.contains(range.commonAncestorContainer)) return null;
  const text = selection.toString().trim();
  const rect = range.getBoundingClientRect();
  if (!text || !rect || (!rect.width && !rect.height)) return null;

  const metadata = { ...getMetadata?.(range), selectedText: text };
  return { rect, payload: { text, metadata, source } };
}

export function SelectionActions({
  onExplain, onTakeNote, getMetadata, containerRef, source,
}: SelectionActionsProps) {
  const [selection, setSelection] = useState<ReturnType<typeof readSelection>>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  function clear() {
    setSelection(null);
    window.getSelection()?.removeAllRanges();
  }

  useEffect(() => {
    let frame: number;
    function inspect() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setSelection(readSelection({ containerRef, getMetadata, source })));
    }
    function keyUp(event: KeyboardEvent) {
      if (!["Shift", "Meta", "Control"].includes(event.key)) inspect();
    }
    function scroll() {
      if (selection) clear();
    }

    document.addEventListener("mouseup", inspect);
    document.addEventListener("keyup", keyUp);
    document.addEventListener("touchend", inspect);
    document.addEventListener("scroll", scroll, true);
    document.addEventListener("mousedown", clear);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("mouseup", inspect);
      document.removeEventListener("keyup", keyUp);
      document.removeEventListener("touchend", inspect);
      document.removeEventListener("scroll", scroll, true);
      document.removeEventListener("mousedown", clear);
    };
  }, [containerRef, getMetadata, source, selection]);

  if (!selection) return null;
  const { rect, payload } = selection;

  function action(label: string, run: (detail: NoteInput) => void) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="h-7 px-2.5 text-sm font-normal rounded-lg transition-all duration-200 hover:bg-primary/10 hover:scale-105 hover:text-foreground"
        disabled={isProcessing}
        onClick={async () => {
          setIsProcessing(true);
          try { await run(payload); }
          finally {
            setIsProcessing(false);
            clear();
          }
        }}
      >
        {label}
      </Button>
    );
  }

  // Both the fixed portal and the range use viewport coordinates.
  const top = rect.top - 48;
  const left = rect.left + rect.width / 2;

  return createPortal(
    <Card
      className={cn(
        "fixed z-[9999] flex flex-row items-center gap-1 rounded-xl border border-border/40 bg-primary/5 backdrop-blur-md shadow-lg",
        "transition-opacity animate-in fade-in",
        "px-3 py-1.5",
      )}
      style={{
        top: Math.max(top, 12),
        left,
        transform: "translateX(-50%)",
      }}
      onMouseDown={(event) => event.stopPropagation()}
    >
      {action("Explain", onExplain)}
      {onTakeNote && (
        <>
          <div className="h-6 w-px bg-border/60" />
          {action("Take Notes", onTakeNote)}
        </>
      )}
    </Card>,
    document.body
  );
}
