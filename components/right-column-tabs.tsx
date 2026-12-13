"use client";

import { useRef, useState, useEffect, type ComponentProps } from "react";
import type { NoteInput } from '@/lib/types';
import type { ExplainSelection } from './selection-actions';
import { TranscriptViewer } from "@/components/transcript-viewer";
import { AIChat } from "@/components/ai-chat";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { MessageSquare, PenLine } from "lucide-react";
import { NotesPanel } from "@/components/notes-panel";
import { cn } from "@/lib/utils";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LanguageSelector } from "@/components/language-selector";

const showMenu = ["true", "1", "yes", "on"].includes(
  process.env.NEXT_PUBLIC_ENABLE_TRANSLATION_SELECTOR?.toLowerCase() ?? ""
);

type RightColumnTabsProps = Omit<ComponentProps<typeof TranscriptViewer>, 'onExplain' | 'visible'>
  & Omit<ComponentProps<typeof AIChat>, 'explainRef'>
  & Omit<ComponentProps<typeof NotesPanel>, "onSignInClick" | "isAuthenticated" | "onAddNote">
  & Pick<ComponentProps<typeof LanguageSelector>, "onLanguageChange" | "currentSourceLanguage" | "availableLanguages">
  & { showChatTab: boolean; paidWorkUnavailable: boolean; onTakeNoteFromSelection: (note: NoteInput) => void };

const tabs = [
  { id: "chat", label: "Chat", Icon: MessageSquare },
  { id: "notes", label: "Notes", Icon: PenLine },
] as const;

type Tab = ComponentProps<typeof LanguageSelector>["activeTab"];

export function RightColumnTabs(props: RightColumnTabsProps) {
  const { showChatTab, paidWorkUnavailable, selectedLanguage = null } = props;
  const [activeTab, setActiveTab] = useState<Tab>("transcript");
  const explainRef = useRef<ExplainSelection>(null);
  const canChat = showChatTab && !paidWorkUnavailable;
  const isAuthenticated = !!props.viewerId;
  function onTakeNoteFromSelection(note: NoteInput) {
    if (isAuthenticated) setActiveTab("notes");
    props.onTakeNoteFromSelection(note);
  }
  const panels = { ...props, selectedLanguage, isAuthenticated, onTakeNoteFromSelection };

  useEffect(() => {
    if (!canChat && activeTab === "chat") setActiveTab("transcript");
  }, [canChat, activeTab]);

  const explain: ExplainSelection = selection => {
    if (!canChat) return;
    setActiveTab("chat");
    explainRef.current?.(selection);
  };

  function panel(tab: Tab) {
    return cn("absolute inset-0", tab !== activeTab && "hidden");
  }

  return (
    <Card className="h-full flex flex-col overflow-hidden p-0 gap-0 border-0">
      <div className="flex items-center gap-2 p-2 rounded-t-3xl border-b">
        <div className="flex-1">
          <LanguageSelector {...panels} activeTab={activeTab} onTabSwitch={setActiveTab} showMenu={showMenu} />
        </div>
        {tabs.filter(tab => tab.id !== "chat" || canChat).map(({ id, label, Icon }) => (
          <Button
            key={id}
            variant="ghost"
            size="sm"
            onClick={() => setActiveTab(id)}
            className={cn(
              "flex-1 justify-center gap-2 rounded-2xl",
              activeTab === id
                ? "bg-neutral-100 text-foreground"
                : "text-muted-foreground hover:text-foreground hover:bg-white/50",
              id === "notes" && !props.notes?.length && "opacity-75"
            )}
          >
            <Icon className="h-4 w-4" />
            {label}
          </Button>
        ))}
      </div>

      {/* Keep hidden panels mounted so a tab switch preserves the user's place. */}
      <div className="flex-1 overflow-hidden relative">
        <div className={panel("transcript")}>
          <TranscriptViewer {...panels} visible={activeTab === "transcript"} onExplain={explain} />
        </div>
        <div className={cn(panel("chat"), !showChatTab && "hidden")}>
          {!paidWorkUnavailable && <AIChat {...panels} explainRef={explainRef} />}
        </div>
        <div className={panel("notes")}>
          <TooltipProvider>
            <NotesPanel {...panels} onSignInClick={props.onRequestSignIn}
              onAddNote={() => onTakeNoteFromSelection({ text: "", source: "custom" })} />
          </TooltipProvider>
        </div>
      </div>
    </Card>
  );
}
